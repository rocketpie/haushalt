# Offline shopping

## Goal

Tick items and add new ones in a supermarket without reception. Everything else
(delete, rename, reorder, completion) stays online-only, because those actions
are rare during a shop and their conflict handling would complicate the client.

## What the client keeps

Per user, in `localStorage`:

- the last list response (`entries`, `version`, suggestions, markets, favourites),
- a queue of pending operations.

The key includes the e-mail address, so two accounts in one browser never share
state. Nothing is copied to the server beyond the existing list tables.

Queue shape:

```json
[
  { "op": "check", "id": 42, "checked": true },
  { "op": "add", "client_id": "3f2c…", "name": "Milch", "checked": false }
]
```

A locally added item is rendered immediately. Ticking it updates the `checked`
flag of its queued add instead of creating a separate check operation, because
it has no server id yet.

## Sync protocol

`POST /api/shopping/sync` with:

```json
{
  "base_version": 7,
  "operations": [ … ]
}
```

- `base_version` is the `version` from the last successful list response.
- The server compares it with `meta.list_revision`.
- Mismatch → `409` with the current entries and version. The client clears its
  queue and shows "Die Liste wurde inzwischen an anderer Stelle geändert."
- Match → operations are applied in one transaction and the response contains
  the new `version`, the resulting `entries`, and `mapping` entries
  `{ client_id, id }` for offline adds.

Add operations are idempotent through `list_entries.client_id`: a retry after a
lost response finds the existing row instead of creating a duplicate. A name
that already exists as an open item is not inserted twice.

## When syncing happens

- on app start,
- on the browser `online` event,
- when the page becomes visible again (`visibilitychange`).

iOS has no Background Sync, so these explicit events are the whole strategy.
The page also refreshes every 45 seconds while it is visible and idle.

## Service worker

The service worker caches the app shell (scripts, styles, icons, manifest) and
the `/einkauf` HTML response. The list itself is not in the cached HTML; it is
loaded from the API or, when offline, from `localStorage`. That keeps caching
per-user data out of the shared service-worker cache.

## Deliberate limits

- No mutation queue for delete, rename or reorder. Those controls require a
  working connection.
- No automatic merge of divergent revisions. The server list wins.
- No IndexedDB. The queue and one cached list are small enough for
  `localStorage`.
- No offline completion of a purchase. "Einkauf erledigt" stays online-only.
