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

## Rejected

- **NoSQL.** At household size it buys nothing. The queries needed for
  prediction and totals (last purchase, average interval, sums) are aggregations
  SQL does natively. A second store would add backup and consistency work.
- **File plus git.** The list would become a text substrate with merge and
  locking problems, and a second source of truth next to SQLite.
- **A separate `shop_items` catalog and `shopitem_history` table.** They
  duplicate `purchase_items` and add a catalog the product does not use yet.
