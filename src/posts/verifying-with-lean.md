---
title: "Verifying Maryk with Lean"
topic: Verification
published: "2026-12-22T11:10:01Z"
description: "Translate a Lean algorithm into Kotlin and test what happens when rows move, disappear or turn up twice."
---

When a list in an app goes blank for a moment and then fills up again, I usually blame the connection. When I'm working on the database behind that list, I have a less comfortable question. Did we tell the app to do that?

In [Maryk 0.15.0](../maryk-0-15/) we started using a language called Lean to help answer questions about how data changes. I worked with an LLM agent to improve the implementation. One thing I wanted from that collaboration was a way to check a proposed change independently. A convincing explanation of why a change works is easy to get. I find it much more useful to have a tiny input that would show me if it didn’t.

## How do we know the software works?

Imagine opening a list of the ten most recent messages. While you're offline, someone deletes the first one. When you reconnect, how many messages should you see?

You might say nine. But if there were older messages waiting just outside that window, you'd expect the next one to move up. You should still see ten.

Working out which answer makes sense to the person using the app is part of **validation**. We can write a perfectly good test for nine and spend years checking the wrong behavior. Once we agree on the rule, we can ask a more precise question. Does the algorithm follow it?

I'd start with a test that deletes the newest of eleven messages. Then I'd try an empty inbox, two messages with identical timestamps and a deletion while another message arrives. A property-based test can generate many such combinations and compare the result with a fresh query. When one fails we have a concrete input to investigate.

A proof lets us go further for a carefully defined part of the problem. If we already know which rows belong on the screen, can we always reconstruct that list from the one the client has?

## A first look at Lean

[Lean](https://lean-lang.org/) is a functional programming language and a proof assistant. You can define a function, run it on some data and then make a claim about what it does. Lean checks the reasoning you supply for that claim.

Here's a tiny example you can read without knowing any Lean.

```lean
def duplicate (n : Nat) : List Nat := [n, n]

#eval duplicate 7

example (n : Nat) : (duplicate n).length = 2 := by
  rfl
```

The first line defines a function taking a natural number and returning a list. The next line evaluates it for 7 and gives us `[7, 7]`.

The last two lines say that for **any** natural number the result has length two. The little word `rfl` asks Lean to check that the two sides reduce to the same thing. Unfold the function and count the two list entries. The actual value of `n` never matters.

Try changing the function to return `[n, n, n]`. The example no longer checks. Now try `[0, 0]`. The proof still works! We only asked about length. We forgot to say anything about the values. That's a surprisingly useful lesson to take into a database.

## Where do you put a row that can’t move yet?

Here's a small puzzle. You have a list on screen, sorted by some field that people can edit. You lose your connection for a bit. When you reconnect, the server knows what the list should look like.

```text
On screen     1   2   3   4
Wanted        4   3   5   1
```

The numbers are record IDs. You can remove a row, move one or insert one. What changes would you send to the screen?

Take a moment. It's quite easy to do by hand. I find it much harder to write down a rule I'd trust for every possible pair of lists.

### The fourth slot is missing

Let's remove 2. It's gone from the result, so that seems a safe place to start. We're left with `[1, 3, 4]`.

Row 1 belongs at the end, in slot four. To move it, take it out first. Now we have `[3, 4]`. There are only three places to insert something. Before 3, between 3 and 4, or after 4.

Where exactly is slot four?

<img src="../verifying-with-lean.svg" width="600" height="300" alt="After removing 1 from the list only 3 and 4 remain. Three insertion gaps are available. The desired fourth gap is missing until row 5 arrives."/>

Of course you can insert 5 first. The tricky bit is making sure the decision about *when* to move a row works for other combinations of arrivals, departures and changes in order.

This particular example lives in [OrderedCatchUp.lean](https://github.com/marykdb/maryk/blob/0.15.0/verification/lean/Maryk/Replay/OrderedCatchUp.lean). Here's the line that checks the failed move, using a zero-based index.

```lean
example : applyMove [1, 3, 4] 1 3 = none := by decide
```

If you haven't read Lean before, `none` means the move couldn't be applied. For these concrete inputs Lean can work out the answer itself. That little line is pretty close to a unit test.

## A plan that always has room

The model has a very simple way to reconstruct a list. Keep the longest stretch at the beginning where the two lists agree. Trim everything after it. Append the remaining rows from the desired list in order.

For our puzzle, even the first row differs. We keep nothing and append all four. A bit disappointing if you were hoping for a clever animation.

Try another pair, though. If the screen has `[4, 3, 7]` and we want `[4, 3, 5, 1]`, we can keep 4 and 3, trim 7 and append 5 and 1. Every append has a valid place to go. An empty target works too. We just trim everything.

I like having a simple answer to compare other ideas with. We can ask whether it's correct separately from asking how many bytes to send or which animations would look nicest.

## What the proof actually says

Here's the central claim, taken from the same file. I've left out the proof steps.

```lean
theorem exact_reconstruction {RowT : Type} [DecidableEq RowT]
    (cache target : List RowT) :
    replay cache (plan cache target) = some target := by
    -- proof steps omitted
```

Read the last line of the claim from the inside out. Make a plan from the cached list and the target. Replay that plan on the cache. You get a successful result containing exactly the target.

The lovely bit is the two words `cache target`. We haven't supplied any examples there. The proof has to work for **any two finite lists** whose rows we can compare for equality. Even repeated rows are allowed. A request asking for the same key twice can make that matter.

The proof establishes that the retained prefix fits in both lists and is equal in both. After the trim we therefore have exactly the beginning we need. Appending the rest reconstructs the target. Lean checks the reasoning, including the awkward boundary cases where the common prefix is empty or consumes a whole list.

There's quite a lot outside that sentence. Did the server choose the right target? Did it read a consistent snapshot? Did a Kotlin decoder lose a field? You can reconstruct the wrong target perfectly.

## Translate the operations first

Let’s put the proof aside for a minute and write some Kotlin. This is a small teaching implementation of the algorithm above. Maryk’s production code also has to deal with record versions, transport and interrupted streams.

I start with the things a function can return. Lean gives us two kinds of edit.

```lean
inductive Edit (RowT : Type)
  | trim (length : Nat)
  | insert (index : Nat) (row : RowT)
```

In Kotlin I’d reach for a sealed interface. That gives the compiler a chance to warn me if I forget a case in a `when`.

```kotlin
sealed interface Edit<out T> {
    data class Trim(val length: Int) : Edit<Nothing>
    data class Insert<T>(val index: Int, val row: T) : Edit<T>
}
```

Why `Nothing`? Trimming a list never supplies a row. The same trim works for a list of strings or a list of invoices. The `out` lets us use it in either list of edits.

There's already a difference to deal with. Lean's `Nat` starts at zero and has no fixed upper bound. Kotlin's `Int` can be negative. I use it because Kotlin list indices are integers, and check every index before touching the list. Our comparison is limited to lists that fit in memory and Kotlin's index range.

## From recursion to a loop

Here’s the part of the Lean model that decides what to keep.

```lean
def sharedPrefixLength {RowT : Type} [DecidableEq RowT] :
    List RowT → List RowT → Nat
  | a :: as, b :: bs =>
      if a = b then 1 + sharedPrefixLength as bs else 0
  | _, _ => 0
```

Read `a :: as` as “the first row and all the remaining rows”. If both lists have a first row and the two rows agree, we’ve found one we can keep. Try again with the two tails. Stop at a mismatch or when either list is empty.

In Kotlin I’d keep a cursor. That avoids recursion and repeatedly copying the tails with `drop(1)`. The rest of the function turns the cursor position into edits.

```kotlin
fun <T> plan(cache: List<T>, target: List<T>): List<Edit<T>> {
    var keep = 0
    while (keep < minOf(cache.size, target.size) &&
        cache[keep] == target[keep]) keep++
    return buildList {
        add(Edit.Trim(keep))
        for (i in keep until target.size) add(Edit.Insert(i, target[i]))
    }
}
```

For `[4, 3, 7]` and `[4, 3, 5, 1]`, the cursor stops at 2. The plan is `Trim(2)`, `Insert(2, 5)`, `Insert(3, 1)`.

<img src="../replay-steps.svg" width="600" height="300" alt="Starting with 4, 3, 7, trim to two rows. Insert 5 at index 2, then 1 at index 3. The first two rows stay in place throughout."/>

One subtle bit is the equality check. Lean requires a way to decide whether two rows are equal. Kotlin uses `==`. If your Kotlin row compares only IDs, a changed title can slip through as an unchanged row. Try two rows with the same ID and different titles before trusting this with real data. A data class with the relevant fields in its primary constructor is a good starting point.

## Keep the failure case

Lean’s `replay` returns `Option (List RowT)`. A successful replay can yield an empty list. An invalid edit yields `none`. Those are different answers, so I use a nullable list in Kotlin.

```kotlin
fun <T> replay(cache: List<T>, edits: List<Edit<T>>): List<T>? {
    val rows = cache.toMutableList()
    for (edit in edits) when (edit) {
        is Edit.Trim -> {
            if (edit.length !in 0..rows.size) return null
            rows.subList(edit.length, rows.size).clear()
        }
        is Edit.Insert -> {
            if (edit.index !in 0..rows.size) return null
            rows.add(edit.index, edit.row)
        }
    }
    return rows.toList()
}
```

I’ve used a mutable copy so a bad edit halfway through leaves the caller’s list alone. Notice the inclusive upper bound. Inserting at `rows.size` is exactly how you append. Change it to `rows.indices` and you can no longer insert the first row into an empty list.

## Test the Kotlin translation

Let’s try a case where the same row appears twice. We start with `[1, 2]` and want `[1, 1, 2]`. The first 1 can stay. The second 1 needs a place of its own.

Put this function alongside `Edit`, `plan` and `replay` from above. It uses only the Kotlin standard library.

```kotlin
fun main() {
    val cache = listOf(1, 2)
    val target = listOf(1, 1, 2)
    val edits = plan(cache, target)

    check(replay(cache, edits) == target)
    check(edits == listOf(
        Edit.Trim(1),
        Edit.Insert(1, 1),
        Edit.Insert(2, 2)
    ))
    check(replay(cache, listOf(Edit.Trim(3))) == null)
}
```

The first check translates the claim in `exact_reconstruction` for one pair of lists. The second records a separate expectation about the edits. The third asks what happens when an edit tries to keep three rows from a list of two.

Try replacing the loop that counts matching rows with `val keep = 0`. The first check still passes. You can always throw everything away and rebuild the list. The second fails because you discarded a row that could have stayed on screen.

Now restore the loop. We can cover a surprising number of cases with two row IDs. Add this inside `main`.

```kotlin
var lists = listOf(emptyList<Int>())
repeat(3) {
    lists = listOf(emptyList<Int>()) + lists.flatMap { tail ->
        listOf(listOf(1) + tail, listOf(2) + tail)
    }
}
for (before in lists) {
    for (after in lists) {
        check(replay(before, plan(before, after)) == after) {
            "Failed to reconstruct $before -> $after"
        }
    }
}
```

That gives us every list of up to three rows made from 1 and 2. There are 15 lists, so we check 225 pairs. That includes starting empty, ending empty and keeping two identical rows side by side.

There’s still a way for this test to fool us. If the planner and the replay function both count positions from one instead of zero, they might agree with each other while disagreeing with a client. That’s why I like to check an actual edit sequence by hand and compare the running code with an independent implementation.

## How Maryk checks the running code

For ordered replay, Kotlin generates sequences of inputs and sends them to a small executable Lean program. Think of it as a second implementation you can ask for an expected answer. The test compares what happens along the way.

- When opening a view, it checks the events and the client list after each event. That includes positions, revisions, payloads and which lifetime of a record we're looking at.
- When reconnecting, it checks emitted frames, rejection and completion after every incoming frame.

Why bother checking halfway through? A client that shows a row twice and quietly fixes it on the next update can pass a final-screen assertion. Someone looking at the screen will still see the list jump.

These comparisons exercise particular traces. They give us evidence about the running code. The general proof belongs to the model, with the assumptions written down there.

You can see how the two sides fit together in [Maryk’s verification project](https://github.com/marykdb/maryk/tree/0.15.0/verification/lean). If you try this in your own app, start with one rule that’s easy to state and surprisingly easy to break. For a live list, I’d start with what the user sees after the very first edit.
