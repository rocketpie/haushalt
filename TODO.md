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
- No server/API change. `/api/shopping` already returns `suggestions` (history, frequency/recency) and per-user `favorites`; merge them in the client.
- No native `<datalist>`. Show our own compact popover with max 3 suggestions.
- Personal favourites rank higher. Ranking and presentation are client-side so they stay easy to tune: prefix before contains, favourites before history within the same match class, otherwise keep the server's history order.
- Keep everything in the existing per-user `/api/shopping` cache. No extra endpoint, response field or cache key.
- Suggestions are name-only and ignore quantity syntax completely: no parsing, preserving or displaying quantities. The add flow keeps handling quantity as it does today.
- Hide items that are already open on the list, hide an exact match, and select through the normal add path (online API or offline queue), then clear and hide.

Plan:
1. Client suggestion source and ranking.
   - Derive the list from `state.shopping.suggestions` plus `state.shopping.favorites`; dedupe by `nameKey` and keep the favourite casing.
   - Exclude names already open in `state.shopping.entries` (case-insensitive), including pending offline items.
   - Rank prefix matches before contains matches; within each class, favourites before history; within each source, keep its existing order. Cap at 3.
   - Hide an exact normalized match so typing the full name does not suggest that same name.
   - Recomputed whenever input, favourites, entries or suggestions change (favourite toggle, load, sync).
   - Put matching and ranking in one pure helper so the rules are easy to change and test.
2. Composer UI and interaction.
   - Remove `<datalist id="shopping-suggestions">`, the `list="shopping-suggestions"` attribute, and the datalist population in `renderShopping` (otherwise it dereferences a removed element).
   - Add `autocomplete="off"` to the input itself (the form already has it, but browsers may ignore form-level).
   - Render the popover above the fixed composer; handle short viewports and avoid overlapping the assistant proposal. Hide when the assistant is asked, on submit, on empty input, and when leaving the page.
   - Suggestions only deal with names. Quantity is out of scope: match the typed text as-is (case-insensitive normalized substring, no `parseShoppingInput`, no stripping of `5x`, no preservation, no display).
   - Selection adds the chosen plain name directly through the existing online/offline add path (single call, no fill-then-submit double send or visible flash), and never adds the raw multi-item text.
   - Tap/touch: select on `pointerdown` with `preventDefault()`, or defer the blur hide, so the input blur cannot remove the option before the tap lands. Options must not submit the form (`type="button"` if implemented as buttons).
   - Keyboard: ArrowUp/Down only while open, Enter selects the active option with `preventDefault()` (no form submit), Escape closes without clearing the input, focus stays in the input.
   - Ignore all of this when the composer is in todo mode.
3. Accessibility and layout.
   - Use combobox/listbox semantics: `role="combobox"`, `aria-expanded`, `aria-controls`, `aria-autocomplete="list"`, `aria-activedescendant`, `role="listbox"`, `role="option"`, `aria-selected`.
   - Keep options out of the focus order; announce the open state/count if needed.
   - Anchor the popover inside the composer (position fixed, safe-area), flip or scroll it on short screens; keep z-index below the assistant proposal but above list content.
4. Offline and cache.
   - History suggestions and favourites are already cached in `/api/shopping`; the 409 sync path restores cached suggestions, so verify it still does.
   - Because the merged list is derived client-side, a favourite toggle updates the ranking immediately instead of waiting for the next 45 s refresh.
5. Docs and tests.
   - Update `docs/offline.md` (cached fields, suggestion source/ranking), `docs/data-model.md` (history + favourites are combined client-side, not stored), and `README.md` ("Autocomplete aus Historie und Favoriten").
   - Existing API tests for history suggestions stay; no new server tests are needed while the merge stays client-side.
   - Unit-test the pure helper: dedupe, favourite casing/ranking, prefix vs contains, open-item filter, exact-match hiding, cap at 3.
   - Manual checklist: online and offline/relaunch; favourites-only ranking; open item hidden; quantity text is not special-cased; keyboard and tap selection; exact match hidden; todo composer unaffected; short viewport; assistant proposal interaction.
   - Bump `ASSET_VERSION` and the service worker cache version because the app shell changes.


