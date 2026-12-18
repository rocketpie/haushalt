# Offline shopping

## Goal

Tick items, change quantities, add new ones and reorder the list in a
supermarket without reception. Everything else (delete, rename, completion)
stays online-only, because those actions are rare during a shop and their
conflict handling would complicate the client.

## What the client keeps

Per user, in `localStorage`:

- the last list response (`entries`, suggestions, markets, favourites),
- an ordered queue of pending operations.

Suggestions are derived, not cached separately: the last `suggestions`
(purchase history) and `favorites` from `/api/shopping` are merged in the
browser when the composer ranks hints. Prefix matches come first, favourites
before history within the same match class, otherwise the server's history
order is kept. That keeps the popover working offline with the last known
names, and a favourite toggle re-ranks immediately without waiting for the
next refresh.

The key includes the e-mail address, so two accounts in one browser never share
state. Nothing is copied to the server beyond the existing list tables.

## One path for online and offline changes

Abhaken, quantity changes, adds and reordering always follow the same steps,
regardless of `navigator.onLine`:

1. update the local list immediately,
2. persist an operation in the queue,
3. trigger a transfer in the background.

The UI never waits for the network and never disables controls while a request
is pending. If the network is unavailable, the operation simply stays in the
queue and is retried later.

Queue entries have their own stable `op_id`:

```json
[
  { "op_id": "…", "op": "add", "client_id": "3f2c…", "name": "Milch", "quantity": 2, "checked": false },
  { "op_id": "…", "op": "check", "id": 42, "checked": true },
  { "op_id": "…", "op": "set_quantity", "id": 42, "quantity": 5 },
  { "op_id": "…", "op": "move", "id": 42, "order": 1073741823.5 }
]
```

A locally added item is rendered immediately with `pending: true`. Changes to
that item before the add is confirmed are queued as follow-up operations with
`client_id` instead of a numeric id; they resolve once the add response maps
the `client_id` to the server row. The queued add itself is immutable once
created. Older queues without `op_id` are migrated when read.

The transfer is serial: one operation at a time, one active drain at a time.
Each successful operation is removed by `op_id`; operations added during the
transfer stay queued. Operations that are not currently being sent are
coalesced per item and field, so quick repeated toggles do not grow the queue.
Each request has a timeout.

## Replaying through the existing endpoints

There is no separate sync endpoint. Queued operations replay through the same
API calls an online client uses:

- `check` → `PATCH /api/shopping/:id` with `{ checked }`
- `set_quantity` → `PATCH /api/shopping/:id` with `{ quantity }`
- `move` → `PATCH /api/shopping/:id` with `{ order }`
- `add` → `POST /api/shopping` with `{ name, quantity, checked, client_id }`

Every operation is repeatable:

- setting a check state, a quantity or an absolute order has the same result
  when repeated,
- a `POST` with an existing `client_id` returns the existing entry instead of
  creating another row, so a retry after a lost response is safe,
- adding the same open name again does not create a duplicate and leaves its
  quantity unchanged; a checked entry does not count as an open duplicate.

On success only that operation is removed and the local entry is reconciled
with the server response. Network errors, timeouts and 5xx responses keep the
operation for the next trigger. A definitive 4xx rejection removes that one
operation and reports the server error; a 404 for a deleted item is dropped
silently.

While any operation is queued, the local list stays authoritative and a server
list response never overwrites it. `refreshShopping()` first drains the queue
and only loads the server list when the queue is empty. Online-only actions
(rename, delete, completion, preparing a shop, the assistant) require an empty
queue and trigger a drain first.

## Ordering positions

Both `list_entries.position` and `todos.position` are `REAL`. Ordering uses
fractional positions and dynamic virtual neighbours rather than fixed bounds:

- appending uses `currentMax + 1`,
- moving to the end places the item between `currentMax` and `currentMax + 1`,
- moving to the start places it between `currentMin - 1` and `currentMin`,
- moving between two items places it in the middle half of their gap.

Reordering a shopping item is a `PATCH /api/shopping/:id` with `{ order }` and
is a queued `move` operation. The client computes the absolute target order
from its current local neighbours and the dragged item's stable id (`client_id`
for a pending add). The whole list is never sent.

## When syncing happens

- immediately after a local change,
- on app start,
- on the browser `online` event,
- when the page becomes visible again (`visibilitychange`),
- during the regular 45-second refresh while the page is visible.

iOS has no Background Sync, so these explicit events are the whole strategy.

## Multiple devices

Two people shopping at the same time each send only their own operations; a
device that did not touch an item sends nothing for it and therefore cannot
revert it from a stale cache. Operations touch independent fields where
possible (`checked_at` versus `quantity`). If two operations really conflict,
the last one to reach the server wins for that item/field. There is no 409
conflict response and no wholesale discard of a queue. Add retries are
idempotent via `client_id` and the open-name duplicate rule.

If one device completes a purchase while another still has queued changes for
the removed rows, those follow-up operations receive 404 and are dropped; the
next refresh shows the completed list. Concurrent moves are applied in arrival
order; the last absolute order wins, and same-gap inserts from different
devices use the deterministic id hash rather than arrival order.

## Service worker

The service worker caches the app shell (scripts, styles, icons, manifest) and
the `/einkauf` HTML response. The list itself is not in the cached HTML; it is
loaded from the API or, when offline, from `localStorage`. That keeps caching
per-user data out of the shared service-worker cache. The server substitutes
the CI version (the same value used for asset URLs) into the cache name in
`sw.js`, so every deploy creates a fresh cache and removes the old one.

## Learnings from the earlier offline implementation

The first implementation used online direct writes plus a batch sync endpoint
with `base_version` and a `409` on a stale revision. Several failures led to
the simpler model above, and these points should not be reintroduced:

- `navigator.onLine` only reports a network interface, not whether the server
  is reachable. In a supermarket it is often true while requests hang or fail.
  Never branch on it to decide whether to use the local queue.
- Mixing direct online writes with versioned offline batches produced stale
  cached revisions. An online write bumped the server revision without always
  refreshing the browser cache, so the next sync was rejected.
- Rejecting a stale batch with `409` and clearing the whole queue destroyed all
  local changes, which looked like "all checkmarks suddenly disappeared".
- Clearing the queue wholesale after a successful transfer also lost
  operations that had been added while the request was in flight.
- A refresh that overwrites local state while operations are queued reverts
  checkmarks. Only load the server list when nothing is pending.
- Requests without a timeout left checkboxes disabled and the composer stuck.
  Optimistic local updates plus timeouts keep the UI responsive.
- Idempotent single operations make conflict handling unnecessary; a 409
  revision protocol and merge UI cost more than last-write-wins on a
  household list.

## Deliberate limits

- No mutation queue for delete, rename or completion. Those controls require a
  drained queue.
- No automatic merge UI. Conflicting changes on the same item/field resolve by
  arrival order at the server; stale absolute orders after a redistribution are
  not translated into the new gaps.
- No IndexedDB. The queue and one cached list are small enough for
  `localStorage`.
- No offline completion of a purchase. "Einkauf erledigt" stays online-only.
