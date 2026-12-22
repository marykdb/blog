---
title: "Maryk 0.15.0"
topic: Release
published: "2026-12-09T18:26:19Z"
description: "How to check an uncertain commit, verify a RocksDB backup and upgrade a Kotlin app without losing its place."
---

Maryk 0.15.0 is [available on Maven Central](https://central.sonatype.com/artifact/io.maryk/maryk-core/0.15.0). This release focuses on recovery. A Remote client can now check the outcome of a transaction after the server restarts, migrations can resume from checkpoints, and RocksDB can verify a backup through a temporary restore.

We also added formal proofs for a set of datastore algorithms and an executable Lean model that runs alongside Kotlin in our tests.

If you're new to Maryk, it's a Kotlin Multiplatform library for data modeling and storage. You define a model in Kotlin and use it for validation, serialization, queries and updates. The same request API works across Memory, IndexedDB, RocksDB, FoundationDB and Remote stores.

## Which changes affect my app?

If you use Maryk as a library, start with the module you ship. Keep your Maryk dependencies on the same version. For example, a JVM app with embedded RocksDB can use the following Gradle Kotlin DSL.

```kotlin
dependencies {
    implementation("io.maryk:maryk-core:0.15.0")
    implementation("io.maryk:maryk-rocksdb:0.15.0")
}
```

For a Kotlin Multiplatform app, put core in the shared source set and the store dependency in a source set that supports it. A browser app would use `maryk-indexeddb` on JS or WasmJS. A client connecting to an existing server would use `maryk-remote` on a supported platform.

Here’s where I’d spend the first half hour after updating.

- **Remote.** Find the code that handles a timeout after Save. Check whether it still has the original transaction.
- **RocksDB.** Add a restore check to the job that creates your backups. The new `verifyBackup(id)` API does the heavy lifting.
- **IndexedDB or FoundationDB.** Try a busy list screen with real data. IndexedDB now batches snapshot and history reads. FoundationDB reads ahead within a bounded budget. Existing queries pick up those changes without a new flag.
- **Generated Proto3 models.** Regenerate a small schema and check an absent optional number alongside an explicitly supplied zero. Those two values can have different meanings to a caller.

If the app already stores data, read [the upgrade steps](#upgrading-an-existing-store) before opening the original database.

## Resolving an uncertain commit

A server can commit a transaction and lose the connection before its reply reaches the client. A timeout alone gives the client too little information to decide whether to repeat the write.

When a commit is uncertain, call `resolveCommit()` on the **same transaction**. While the client is still talking to the original server instance, it can retry the exact commit. In 0.15.0, a client that reconnects after a server restart can also look up the original commit receipt without applying the writes again.

<img src="../maryk-0-15.svg" width="600" height="300" alt="The store commits a write and records its receipt. The reply is lost. After a server restart the client looks up the receipt."/>

The lookup checks the advertised schema, capabilities and store identity. It can only confirm a receipt from the server generation that accepted the commit. If the receipt is missing or can't be verified, the outcome stays **unknown**. This distinction matters after a restore, since a backup can predate a successful write.

The important detail in Kotlin is which object you keep. A scoped transaction gives you a `TransactionResult`. Its callback value can contain provisional data, so check the commit response before reporting success. Here’s a small helper you can use after `store.transaction { … }`.

```kotlin
import maryk.core.query.responses.TransactionResponse
import maryk.core.query.responses.TransactionStatus
import maryk.datastore.shared.TransactionResult

suspend fun resolveOnce(result: TransactionResult<*>): TransactionResponse =
    if (result.commit.status == TransactionStatus.OutcomeUnknown) {
        result.transaction.resolveCommit()
    } else {
        result.commit
    }
```

Only `Committed` confirms the save. If the result is still `OutcomeUnknown`, keep the handle and show a pending state. If it’s `Aborted`, inspect the failure before deciding whether to read fresh data and try again. A transport failure during the lookup can also leave you without an answer.

The helper uses the existing transaction API. What changed in 0.15.0 is the server’s ability to confirm the original receipt **after a restart**. You can test that path by interrupting the reply after a successful server commit, restarting the server against the same store and resolving from the still-running client. Check that the record changed only once. Starting the client again is a different test, since an in-memory transaction handle won’t survive that.

The [Remote client guide](https://github.com/marykdb/maryk/blob/0.15.0/store/remote/docs/client.md) describes the retry and lookup paths.

## What a write can reveal

A client may have permission to change a record while only being allowed to read some of its fields. Consider a service that can update a delivery status but has no reason to see the customer's address. Returning a complete record as part of the update response could expose the address even if a separate read would hide it.

Remote now applies read permissions to information returned by writes. It also limits the work a request can trigger during decoding and aggregation. For stores with sensitive models, new durable receipts are encrypted. The store checks field protection when opening, so a configuration that puts sensitive values on an unsupported storage path can fail before the first request.

## Resuming a migration

Migrations now save checkpoints so interrupted work can resume. Normalized indexes use pinned Unicode 17.0 data, keeping normalization consistent across runtimes. Some indexes need to be rebuilt during the upgrade.

In RocksDB, migrations progress through four phases. Expand prepares the new structure, Backfill populates it from existing records, Verify checks the result and Contract finishes the transition. Maryk records progress as it goes. If a migration has already processed a large part of a table, the next run can use the saved position.

Order matters when one model depends on another. Imagine rebuilding an index of tasks by project. The project migration finishes its own index work, version updates and schema publication before the dependent task migration starts. Maryk rejects circular migration dependencies before executing them. The [RocksDB migration guide](https://github.com/marykdb/maryk/blob/0.15.0/store/rocksdb/documentation/migrations.md) describes the phases and recovery rules.

## What a verified backup covers

With RocksDB, `verifyBackup(id)` restores a temporary database inside the backup repository, opens it read-only and checks the checksums of the data files. The source store can be offline. Leave enough free space for one restored database on the repository filesystem.

Here’s the backup path I’d put in a small app. Run it in a suspending function with an open `RocksDBDataStore` named `store`. Create the writable backup directory outside the database first.

```kotlin
import maryk.datastore.rocksdb.RocksDBBackupRepository

val backups = RocksDBBackupRepository.open("/data/backups")
try {
    val backup = backups.createBackup(store)
    backups.verifyBackup(backup.id)
    println("Verified backup ${backup.id}")
} finally {
    backups.close()
}
```

If verification throws, keep the previous recovery points and investigate. For an existing repository you can also check `backups.unreadableBackupIds()` for unreadable Maryk metadata and `backups.corruptedBackupIds()` for structural corruption already known to the engine. An empty list doesn’t tell you whether every data file passes its checksum.

There are three different recovery goals worth separating.

- **Recover the RocksDB database.** Keep the complete native backup repository together, including files shared between recovery points. Keep a copy off the device as well.
- **Move current records to another backend.** A portable state backup carries the data you would see now.
- **Keep earlier revisions available.** A portable history backup carries retained versions. This matters if users need to reopen a record as it looked last week.

Portable backup and replay now process data in bounded batches. This limits how much data the operation has to hold at once as the archive grows.

One less visible change affects incrementing maps. Suppose a map issued IDs 1, 2 and 3, then someone deleted entry 3. Restoring only the remaining entries would leave the next ID ambiguous. History archive format 4 preserves the IDs already issued, including deleted entries, so the restored map can continue at 4. Format 3 remains readable for models without incrementing maps.

See the [backup and restore guide](https://github.com/marykdb/maryk/blob/0.15.0/store/shared/docs/backup-restore.md) for the differences between physical backups and portable archives.

## Checking algorithms with Lean

The new Lean models cover properties of ordered query reconstruction, pagination and transaction retries. For example, one proof establishes that a particular edit plan reconstructs the target list for any initial list. The guarantee depends on the model's assumptions, including how rows are compared.

To check how the Kotlin implementation behaves, we also run an executable Lean reference against generated sequences of events. For ordered queries, the tests compare intermediate steps as well as the final result. That catches cases where the client temporarily shows the wrong rows before arriving at the right answer.

The [verification project](https://github.com/marykdb/maryk/tree/0.15.0/verification/lean) includes the proofs, their assumptions and instructions for reproducing the comparisons.

## Working with historical data

Suppose you run a SQL query to total the outstanding orders at the end of Monday. On Tuesday someone marks an order as paid. If you open today's record while investigating Monday's total, the two views appear to disagree.

In the desktop browser you can now choose a historical cutoff once and use it across browsing, SQL and export. With the relevant history retained, you can open the Monday version of the order and export the records behind that total. The new store-management window keeps connection management separate from the data you're inspecting.

The CLI addresses a related problem for live data. A record can change while you are editing the version shown in a scan. Saving now checks the displayed revision, so a concurrent edit can be detected. Both tools also preserve record identity when transferring data.

## Read paths and serialization

- **Querying.** Fixes cover historical scans, SQL ordering and snapshot behavior, floating-point aggregates and histogram boundaries. If you have reporting tests, include values exactly on a bucket boundary and run the same query against a fixed historical version.
- **Serialization.** YAML preserves Unicode and numeric values across document boundaries. Proto3 generation preserves optional scalars and recursive or empty nested collections. The generator validates complete schema documents before publishing output.

## Upgrading an existing store

Maryk 0.15.0 opens storage format 2 directly. RocksDB and IndexedDB also support opening the released unversioned layout from 0.13.0. FoundationDB migrates the clock layout of 0.14.0 format 2 stores on open. For a Remote client, the underlying server store determines the upgrade path.

1. Stop writers and keep a recoverable copy with the original schemas and encryption keys. If an upgrade is already backfilling data, finish it with the original runtime or restart from the source copy.
2. Upgrade a copy before switching traffic. Keep the original conversion inputs and checkpoint metadata together. Allow time for affected indexes to rebuild. A change to the bytes of a primary key requires an explicit migration of keys and references.
3. Check current records, retained revisions and index results. Restart saved cursors and subscriptions from a fresh snapshot.

Review the [storage upgrade guide](https://maryk.io/stores/shared/storage-format-upgrades/) before opening an existing store. Opening now rejects sensitive fields on storage paths the engine cannot protect.

Remote SSH forwarding uses private Unix sockets. Custom tunnel factories need to implement `SshUnixSocketTunnelFactory`. The published Kotlin/Native targets drop Intel macOS and 32-bit watchOS. Intel macOS JVM RocksDB uses the Kotlin comparator.

This release updates Kotlin to 2.5.0, Ktor to 3.6.2, Compose to 1.13.0, RocksDB to 11.14.0 and FoundationDB to 8.0.1. See the [release notes and installers](https://github.com/marykdb/maryk/releases/tag/0.15.0) or [compare all changes since 0.14.0](https://github.com/marykdb/maryk/compare/0.14.0...0.15.0).
