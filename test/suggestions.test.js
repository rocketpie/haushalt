'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');

const { buildShoppingSuggestions, itemNameKey, normalizeItemName } = require('../public/suggestions');

function build(overrides) {
  return buildShoppingSuggestions({
    typedText: '',
    favoriteNames: [],
    historyNames: [],
    openItemNames: [],
    maximumCount: 3,
    ...overrides,
  });
}

test('name helpers trim, collapse whitespace and compare case-insensitively', () => {
  assert.equal(normalizeItemName('  Hafer   milch '), 'Hafer milch');
  assert.equal(itemNameKey('  Hafer   MILCH '), 'hafer milch');
  assert.equal(itemNameKey(null), '');
});

test('empty or whitespace-only input yields no suggestions', () => {
  assert.deepEqual(build({ typedText: '', historyNames: ['Milch'] }), []);
  assert.deepEqual(build({ typedText: '   ', historyNames: ['Milch'] }), []);
});

test('favourites and history dedupe case-insensitively and keep the favourite casing', () => {
  const suggestions = build({
    typedText: 'mil',
    favoriteNames: ['Milch'],
    historyNames: ['milch', 'MILCH', 'Milchreis'],
  });

  assert.deepEqual(suggestions, ['Milch', 'Milchreis']);
});

test('favourites rank before history within the same match class', () => {
  const suggestions = build({
    typedText: 'mil',
    favoriteNames: ['Milch'],
    historyNames: ['Milchreis', 'Milchshake'],
  });

  assert.deepEqual(suggestions, ['Milch', 'Milchreis', 'Milchshake']);
});

test('prefix matches rank before contains matches', () => {
  const suggestions = build({
    typedText: 'mil',
    favoriteNames: ['Bio Milch'],
    historyNames: ['Milchreis', 'Milchshake'],
  });

  assert.deepEqual(suggestions, ['Milchreis', 'Milchshake', 'Bio Milch']);
});

test('history order survives inside a match class', () => {
  const suggestions = build({
    typedText: 'mil',
    historyNames: ['Milchshake', 'Milch', 'Milchreis'],
  });

  assert.deepEqual(suggestions, ['Milchshake', 'Milch', 'Milchreis']);
});

test('matches are case-insensitive substrings, not prefixes only', () => {
  const suggestions = build({
    typedText: 'rei',
    historyNames: ['Milchreis', 'Reis', 'Reiswaffeln'],
  });

  assert.deepEqual(suggestions, ['Reis', 'Reiswaffeln', 'Milchreis']);
});

test('items already open on the list are hidden, including pending ones', () => {
  const suggestions = build({
    typedText: 'mil',
    favoriteNames: ['Milch'],
    historyNames: ['Milchreis'],
    openItemNames: [' milch '],
  });

  assert.deepEqual(suggestions, ['Milchreis']);
});

test('an exact normalized match is not suggested again', () => {
  const suggestions = build({
    typedText: '  MILCH ',
    favoriteNames: ['Milch'],
    historyNames: ['Milchreis'],
  });

  assert.deepEqual(suggestions, ['Milchreis']);
});

test('at most three suggestions are returned', () => {
  const suggestions = build({
    typedText: 'a',
    historyNames: ['Apfel', 'Aprikose', 'Ananas', 'Aubergine'],
  });

  assert.deepEqual(suggestions, ['Apfel', 'Aprikose', 'Ananas']);
});

test('quantity text is matched literally and is not parsed away', () => {
  assert.deepEqual(
    build({ typedText: '5x Milch', historyNames: ['Milch', 'Milchreis'] }),
    [],
  );
});

test('names are normalized before they are returned', () => {
  const suggestions = build({
    typedText: 'hafer',
    favoriteNames: ['  Hafer   milch '],
  });

  assert.deepEqual(suggestions, ['Hafer milch']);
});
