# Data model

## Live list versus history

`list_entries` is disposable live state. `purchases` and `purchase_items` are
append-only history. History does not reference the live list, so restoring or
rebuilding the list can never break a history link.

## History is name-keyed

There is no product catalog. `purchase_items.name` is the series key, with the
name snapshotted at purchase time. Renaming a product therefore starts a new
series.

Names are normalised on write: trimmed and internal whitespace collapsed.
Comparison is case-insensitive, while the displayed form keeps the typed
capitalisation. Autocomplete from `purchase_items` is the main defence against
spelling variants (`Milch`, `milch`, `Milch `) splitting a series, which would
degrade the average-interval prediction.

Prices are integer cents. `purchase_items.price_cents` stays nullable for now,
because the completion form only records a total.

## Favourites

`favorites(email, name, created_at)` is per user and only meaningful for the
live shopping list. A favourite stores the name as a snapshot:

- renaming the list entry leaves the favourite under its old name,
- deleting the entry removes nothing from `favorites`.

That keeps the feature small: no foreign key to `list_entries`, no transfer of
favourites when a purchase is completed, and no cascade surprises. The settings
page is the place to remove stale favourites.

## Offline list revision

`meta.list_revision` is a monotonically increasing counter for the live list. It
is bumped in the same transaction as every real list write (add, check, rename,
delete, reorder, assistant apply, restore and completion). Read-only requests do
not bump it.

An offline client sends its last seen revision as `base_version` with a batch of
changes. If the server's revision has moved on, the whole batch is rejected with
`409` and the client discards its queue. This is deliberate: a merge UI costs
far more than the rare conflict in a household list.

`list_entries.client_id` is a client-generated UUID for items added offline. A
partial unique index makes add retries idempotent and lets the sync response map
`client_id` to the canonical integer id. The primary key stays the SQLite
integer id; there is no UUID migration.

A checked state is allowed on an add operation, so an item added offline can be
ticked immediately without a second request.

## Rejected

- **NoSQL.** At household size it buys nothing. The queries needed for
  prediction and totals (last purchase, average interval, sums) are aggregations
  SQL does natively. A second store would add backup and consistency work.
- **File plus git.** The list would become a text substrate with merge and
  locking problems, and a second source of truth next to SQLite.
- **A separate `shop_items` catalog and `shopitem_history` table.** They
  duplicate `purchase_items` and add a catalog the product does not use yet.
- **UUID primary keys.** Every existing route, snapshot and history reference
  uses integer ids. A client id only needs to make one add retry idempotent.
- **Automatic merge on revision conflict.** Dropping the local queue and
  showing the server state is the honest, simple behaviour.
