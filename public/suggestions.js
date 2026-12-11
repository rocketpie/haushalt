'use strict';

// Pure matching and ranking for the shopping composer. Kept in its own file
// so the rules can be unit-tested without a DOM and tuned independently of
// the rendering code.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.HaushaltSuggestions = api;
})(typeof globalThis === 'object' ? globalThis : this, function () {
  function normalizeItemName(value) {
    return String(value || '')
      .trim()
      .replace(/\s+/g, ' ');
  }

  function itemNameKey(value) {
    return normalizeItemName(value).toLowerCase();
  }

  function mergeNamedSources(favoriteNames, historyNames) {
    const merged = [];
    const seenKeys = new Set();

    const add = (name, favorite) => {
      const displayName = normalizeItemName(name);
      const key = displayName.toLowerCase();
      if (!key || seenKeys.has(key)) return;
      seenKeys.add(key);
      merged.push({ displayName, key, favorite });
    };

    for (const name of favoriteNames || []) add(name, true);
    for (const name of historyNames || []) add(name, false);
    return merged;
  }

  function buildShoppingSuggestions({
    typedText,
    favoriteNames = [],
    historyNames = [],
    openItemNames = [],
    maximumCount = 3,
  }) {
    const typedKey = itemNameKey(typedText);
    if (!typedKey) return [];

    const openKeys = new Set((openItemNames || []).map(itemNameKey));
    const matches = [];

    for (const candidate of mergeNamedSources(favoriteNames, historyNames)) {
      if (openKeys.has(candidate.key)) continue;
      // A full match needs no hint; Enter already adds exactly this name.
      if (candidate.key === typedKey) continue;
      if (!candidate.key.includes(typedKey)) continue;

      matches.push({
        name: candidate.displayName,
        prefixMatch: candidate.key.startsWith(typedKey),
        favorite: candidate.favorite,
      });
    }

    // Stable sort, so the server's history order survives inside each group.
    matches.sort(
      (left, right) =>
        Number(right.prefixMatch) - Number(left.prefixMatch) ||
        Number(right.favorite) - Number(left.favorite),
    );

    return matches.slice(0, maximumCount).map((match) => match.name);
  }

  return { buildShoppingSuggestions, itemNameKey, normalizeItemName };
});
