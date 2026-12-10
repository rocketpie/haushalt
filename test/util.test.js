'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');

const { normalizeQuantity } = require('../src/util');

test('normalizeQuantity accepts only integers within the configured range', () => {
  assert.equal(normalizeQuantity(5), 5);
  assert.equal(normalizeQuantity('5'), 5);
  assert.equal(normalizeQuantity(' 05 '), 5);

  assert.equal(normalizeQuantity(undefined), 1);
  assert.equal(normalizeQuantity(null), 1);
  assert.equal(normalizeQuantity(undefined, { fallback: null }), null);
  assert.equal(normalizeQuantity(null, { fallback: null }), null);

  assert.equal(normalizeQuantity(''), null);
  assert.equal(normalizeQuantity('5x'), null);
  assert.equal(normalizeQuantity('5.0'), null);
  assert.equal(normalizeQuantity(true), null);
  assert.equal(normalizeQuantity([5]), null);
  assert.equal(normalizeQuantity(1.5), null);
  assert.equal(normalizeQuantity(0), null);
  assert.equal(normalizeQuantity(-1), null);
  assert.equal(normalizeQuantity(100), null);

  assert.equal(normalizeQuantity(5, { min: 2, max: 4 }), null);
  assert.equal(normalizeQuantity(5, { min: 2, max: 10 }), 5);
});
