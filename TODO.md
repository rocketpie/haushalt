# On-Hold

- Layout-/iPhone-Rendering für den Coding-Agent prüfbar machen.
  Erst sinnvoll mit Playwright und Device-Emulation. Bis dahin nicht einplanen.

- Assistant-Tool-Calling: Favoriten, Kaufhistorie und ggf. To-dos als Tools
  statt als Vorab-Kontext. Voraussetzung für die Favoriten-Abfrage durch den
  Agenten. Mock-Provider und Tests berücksichtigen.
  Die dafür vorbereitete, bisher ungenutzte `Store.queryShoppingHistory`
  (letzte Käufe plus Kennzahlen) als Historie-Tool anbinden.

# TODO

## Autocomplete (Einkauf)

Problem:
- Native `<datalist>` autocomplete is unreliable on mobile and can look like it only works after typing/adding.
- Browser autofill can mix into the composer input because the input itself has no `autocomplete="off"`.
- "Known items" currently come only from completed purchase history, so a fresh household (or before first completed purchase) gets no suggestions.
- Offline should work, but there is no explicit coverage for the suggestion path.

Decision:
- No native `<datalist>`. Show our own "Meintest du …?" UI with max 3 suggestions.
- Source = purchase history + favourites (case-insensitive dedupe). No extra endpoint and no extra cache key.
- Selecting a suggestion fills and immediately adds the item through the normal add path.
- Keep suggestions in the existing per-user shopping list cache (`/api/shopping` response in `localStorage`).

Plan:
1. Server: build `suggestions` from favourites + purchase history.
   - Merge favourites (all, stable alphabetical) and purchase-history names (frequency/recency, existing query).
   - Dedupe by normalised name key, preserve first-seen order, cap at 100.
   - Keep response shape (`suggestions`) so the existing cache/sync code stays simple.
2. Client UI: replace datalist with a small custom suggestion popover.
   - Remove `<datalist id="shopping-suggestions">` and `list="shopping-suggestions"`.
   - Add `autocomplete="off"` to the composer input.
   - Render up to 3 matches above the composer when input has >= 1 non-space char.
   - Match: case-insensitive normalised substring; prefix matches before contains; keep server order within a class.
   - Keyboard: ArrowUp/Down moves active option, Enter selects, Escape closes. Click/tap selects.
   - Selection triggers the existing shopping add flow (online API, offline queue fallback), then clears input and hides suggestions.
   - Hide on blur/empty/submit; ignore when composer is in todo mode.
3. Offline/cache: reuse existing list cache.
   - Suggestions are already part of the cached `/api/shopping` payload and restored on offline start; verify no code path drops them.
   - Bump service worker cache version because the app shell changes.
4. Docs/tests:
   - Update `docs/offline.md` and `docs/data-model.md` wording (known-item suggestions source/cache).
   - Add/adjust API tests for favourites-only suggestions, dedupe, and cap.
   - Manual check: load shopping online, go offline/relaunch, type a known item, confirm top-3 suggestions appear and can be added.

