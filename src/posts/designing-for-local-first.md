---
title: "A shopping list that works offline"
topic: App design
published: "2026-12-22T11:10:00Z"
description: "How to build a local-first app with Maryk, from ticking off the milk to sorting out two people’s edits."
---

You’re at the back of the supermarket. You put a carton of milk in your cart, tap the little box next to Milk on your phone and watch a spinner go round.

You tap again. Still spinning.

I don’t know about you, but at this point I’m starting to miss the scrap of paper I left on the kitchen table.

A **local-first** shopping list works much like that piece of paper. Your phone has its own copy. You can read it, cross things off and add something you forgot, all without a connection. When the phone is online again, it can share those changes with the other people who use the list.

That last part is where it gets interesting. Let’s build up to it, one small decision at a time.

## Start with one phone

Here’s the first test I’d try on a real device.

1. Add milk, bread and apples to the list.
2. Turn on airplane mode and tick off the milk.
3. Close the app completely.
4. Open it again, still in airplane mode.

I want to see three items, with Milk still ticked. It’s easy to make the checkmark appear immediately by updating the screen. Step four tells us whether we actually saved anything.

The screen reads from a database on the device. Tapping the box changes the local record. Once that succeeds, the app can show a checkmark even if it won’t reach the server for another hour. If the device runs out of storage and the write fails, we need to tell the shopper that their change didn’t stick.

In Maryk I’d try the list logic with the Memory store first. For the close-and-reopen test I’d use IndexedDB in a browser or RocksDB in an embedded app on a supported platform. They share the same request API. Only the persistent stores get us through that fourth step.

## Now someone else adds bread

Let’s rewind a little. You and Sam both open a list with just milk and apples on it. You go shopping. Sam stays home and checks the cupboard.

- **You** put the milk in your cart and tick it off.
- **Sam** notices there’s no bread and adds a loaf.

Your phone reconnects. What should the list look like?

It should have milk ticked, apples still to buy and a new line for bread. But imagine that each phone sends its entire copy of the list and the server keeps whichever copy arrives last. Either the bread disappears or the milk comes back unticked.

That’s a good reason to give each line an identity of its own. Your phone can send “mark item 42 as bought” and Sam’s can send “add item 73, bread”. Neither change needs to replace the rest of the list.

## How I’d model the list in Maryk

Let’s use Kotlin and Maryk 0.15.0. We have one shopping list, so each item needs only a name and a checkbox. A second model records changes we still need to send.

```kotlin
object Item : RootDataModel<Item>() {
    val label by string(index = 1u)
    val bought by boolean(index = 2u, default = false)
}

object Pending : RootDataModel<Pending>() {
    val item by reference(index = 1u, dataModel = { Item })
    val bought by boolean(index = 2u)
    val operation by string(index = 3u)
}
```

A `RootDataModel` describes records you can look up and change independently. Here that means you can update the milk without touching the apples.

Those little numbers like `2u` identify properties in stored data. Every item uses property 2 for its checkbox. The record key tells us *which* item. That’s handy when Sam changes “Milk” to “Oat milk”. It’s still the same line, and we can still find it by its key.

Here’s how I’d read a small list from RocksDB in a suspending function. Suppose we already have a dozen items, including exactly one called Milk.

```kotlin
val store = RocksDBDataStore.open(
    relativePath = "data",
    dataModelsById = mapOf(1u to Item, 2u to Pending)
)
try {
    val rows = store.execute(
        Item.scan(limit = 100u, allowTableScan = true)
    ).values
    val row = rows.single { it.values { label } == "Milk" }
    println(row.values { bought })
} finally {
    store.close()
}
```

The numbers in `dataModelsById` identify whole models. Keep them stable when you reopen the database. This scan reads only the first 100 items. Looking up Milk by name works for our small list. In a UI I’d keep the key right on the list item so a tap doesn’t need a scan.

For a bigger app I’d also think about how to fetch one household’s items without scanning everybody’s shopping. The [Maryk local-first guide](https://maryk.io/guides/model-a-local-first-app/) shows how to group records by putting the parent’s key first. If you often move items between lists, a separate index on the list reference may be a better fit.

## Remember what still needs sending

You’ve ticked Milk. The app closes. Tomorrow it opens with a connection again. How does it know what to send?

It could look for checked boxes. Except that five minutes later you put the milk back because the carton was leaking, and you *unticked* it. That change needs sending too.

I’d give the app a small to-do list of its own. Developers often call it an **outbox**. Each entry describes a change the phone still needs to share.

<img src="../designing-for-local-first.svg" width="600" height="300" alt="The phone saves the checked Milk item and an outgoing change together. After the server confirms the change, the phone can clear that entry."/>

For the first tap, the phone saves two things together.

- On your shopping list, item 42 now has `bought = true`.
- In the outbox, change A says “set item 42 to bought”. For sync I’d also record the last version received from the server. The local revision used below only tells us whether the record changed on this device.

Maryk can store both writes in one **atomic request**. Either both succeed or neither does. If you need to read the item before deciding what to write, use a transaction. The point is to avoid a crash leaving a tick on the screen with no record that Sam still needs to hear about it.

Here’s the code for ticking the box. It goes inside the `try` block above, after we’ve found `row`. We give the edit an ID so we can recognize the reply later.

```kotlin
val id = Uuid.random().toString()
val request = atomicRequest(changeSetId = id) {
    change(Item, row.key.change(
        Change(Item.ref { bought } with true),
        lastVersion = row.lastVersion
    ))
    add(Pending, Pending.create {
        item with row.key
        bought with true
        operation with id
    })
}
val result = store.executeAtomic(request)
check(result.status == AtomicStatus.Committed)
```

Here’s a useful test. Start with Milk unchecked and an empty outbox. Run the write twice with the **same row** and a fresh ID each time. The first write changes the row’s version. The second still expects the old version, so Maryk rejects it. In the test, replace the final `check` with assertions on the two results, then count the pending records.

```kotlin
val queued = store.execute(
    Pending.scan(limit = 2u, allowTableScan = true)
).values
check(queued.single().values { item } == row.key)
```

Why ask for two? If we asked for just one, a second entry could slip through the test unnoticed.

## When an undo beats the reply

You put the milk back while the first change is on its way to the server. Your phone has already saved a second change, B, that unticks the box. Then the server confirms A.

<img src="../shopping-outbox.svg" width="600" height="300" alt="Tick Milk and queue A. Undo it and queue B behind A. When the server confirms A, Milk stays unchecked and B remains queued."/>

If we clear every pending edit for Milk, Sam’s phone will still show it as bought. Instead, match the reply to its operation ID and remove only A. Leave the local checkbox alone. Now we can send B using the shared version the server returned for A.

## What if you both tick Milk?

Sam catches up with you in the shop, sees the carton in your cart and ticks Milk too. Both phones started with an empty box.

If each sends “toggle the box”, two toggles leave it empty again. If each sends “set bought to true”, you both get the answer you expected. It’s a tiny difference in the words we use to describe an edit.

## What if only one field matters?

Sam spots “Tomatos” on the list and corrects it to “Tomatoes” just as you put them in your cart. Should you have to tick the box again because Sam fixed the spelling?

With `lastVersion`, even a spelling correction changes the record’s version. If Sam’s edit has already reached the store you’re writing to, your write against the old version will fail.

If all you care about is whether the box is still empty, Maryk lets you say exactly that. Import `maryk.core.query.changes.Check` and replace the `change` block in the atomic request above. Keep the outbox entry as it is.

```kotlin
change(Item, row.key.change(
    Check(Item.ref { bought } with false),
    Change(Item.ref { bought } with true)
))
```

Maryk checks that `bought` is still `false` and sets it to `true` in the same atomic request. Sam’s corrected spelling stays. If the box is already ticked, the check fails and no extra outbox entry is added.

Here’s how I choose between the two.

- **`lastVersion`** asks whether anything in the record has changed since I read it.
- **`Check`** asks whether the field has the value I expect right now.

Suppose Sam ticks the box and then unticks it. We’re back to `false`, so the field check passes. The version has moved on, so the original version check would fail.

One detail matters offline. A check on your phone can only see your phone’s copy. If the same rule needs to hold on the shared store, check it there when the edit arrives.

## When you need to ask the shopper

Sometimes the database can tell you that two edits disagree, but only the people doing the shopping know what they meant.

**You disagree about a quantity.** You change one carton to two. Sam changes one to three. Should we buy two, three or five? I’d show “You chose 2. Sam chose 3.” and let you choose. Adding them up would make sense if you’d each pressed “add one”. Here you both entered a new total.

**Someone deletes the item.** Sam removes coffee because there’s a whole bag at home. Your offline phone marks it bought. I’d show “Sam removed coffee. Add it back?” and keep the pending edit available until you decide.

Those are product decisions. Maryk gives us records, version checks and optional history. The app still has to decide what an edit means, when to send it and how to settle a disagreement.

## One last test at the checkout

Try switching the connection off just after the server saves a change, before the phone receives the reply. The phone still has an entry in its outbox. Did the server get it?

This is easy to miss with a checkbox. Try it with “add a loaf of bread” and you’ll spot a duplicate straight away. Keep a stable identity for the operation across retries. With Maryk Remote, [commit receipts](../maryk-0-15/) can help resolve an uncertain transaction. If the app itself restarts, it also needs enough saved information to recover its pending operations.

For a shopping list I’d keep the current items, unconfirmed edits and a saved position recording how far the phone got through incoming updates. Save that position together with the updates. If the phone has been offline too long for the server to replay them, fetch a fresh copy and reconcile the edits still waiting on the phone.

A shared photo album has the same problem on a larger scale. You can save the caption and a reference to the photo locally, then upload the image when the connection returns. A notes app can save a draft on the train and show both versions if you edited the same paragraph on your laptop. Each app needs its own answer to a conflict.

For the shopping list, my favorite acceptance test is still the first one. Stand in the aisle, turn off the network, tick Milk and reopen the app. If that works, we’ve at least caught up with the piece of paper.
