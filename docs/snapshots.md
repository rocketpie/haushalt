# Temporary list snapshots

## Why

The assistant changes the shopping list directly instead of asking for
confirmation on every change. That is only safe if a change can be reviewed and
undone afterwards. The goal is "user can review", even (a little) later instead of "must review" before apply.

Snapshots are therefore not an audit log. They are a small state stack for the
live shopping list.

## Scope

- Only the shopping list: add, remove, rename, reorder, check, toggle separator.
- Purchases are append-only and are not undone this way.
- To-dos and settings are out of scope.

## Shape

`list_snapshots(id, snapshotted_at, actor, source, state_json)`

- The state *before* each list write is stored in the same transaction.
- Grouping by actor happens when the page is rendered, not when the snapshot is
  written. This avoids editor tracking and idle timers.
- The diff between two snapshots is a set and order comparison. It also produces
  the summary, e.g. "+ Äpfel, Bananen; Sortierung angepasst".
- Restoring overwrites the list in one transaction and snapshots the current
  state first, so a restore is itself reversible.
- `actor` and `source` (`user` / `ai`) are set by the server, never by the client.
- Keep roughly the last 50 snapshots and prune in the same transaction.

## Retention

"Einkauf erledigt" clears the stack, even if items remain open. The stack exists
to correct editing and preparation, not to support undo during the shop.
Completion is the commit point.

## Rejected

- **A generic change log or per-row audit.** The history tables are append-only,
  so most data needs no undo at all. A snapshot stack covers the one mutable
  surface with far less code.
- **SQLite transaction log or CDC.** There is no queryable transaction log; the
  WAL is physical and gets checkpointed. It cannot drive a restore UI.
- **Files plus `git diff --no-index`.** The snapshot would have to be both
  lossless and diff-friendly, which are different formats. It also adds a second
  source of truth, write races, and a git dependency that the slim image does not
  have.
