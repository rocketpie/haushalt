'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { test } = require('node:test');

const { exportSeed } = require('../ci/export-seed');
const { Store } = require('../src/db');
const { applySeedIfNeeded } = require('../src/seed');

const silent = { info() {}, warn() {}, error() {} };

function createStore(dbPath) {
  return new Store({ dbPath, adminEmail: 'admin@example.com', logger: silent });
}

function listNames(db) {
  return db
    .prepare('SELECT name FROM list_entries ORDER BY position, id')
    .all()
    .map((row) => row.name);
}

test('a snapshot is exported and applied once per deploy revision', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'haushalt-seed-test-'));
  try {
    const sourcePath = path.join(directory, 'source.sqlite');
    const source = createStore(sourcePath);
    try {
      source.db
        .prepare(
          'INSERT INTO list_entries (type, name, quantity, position) VALUES (?, ?, ?, ?)',
        )
        .run('item', 'Milch', 2, 1);
      source.db
        .prepare('INSERT INTO favorites (email, name, created_at) VALUES (?, ?, ?)')
        .run('admin@example.com', 'Milch', '2026-01-01T00:00:00.000Z');
    } finally {
      source.close();
    }

    const seedPath = path.join(directory, 'seed.sql');
    const exported = await exportSeed({ sourcePath, targetPath: seedPath });
    assert.ok(exported.tables > 0);
    assert.match(fs.readFileSync(seedPath, 'utf8'), /INSERT INTO "list_entries"/);

    const targetPath = path.join(directory, 'target.sqlite');
    const target = createStore(targetPath);
    try {
      target.db
        .prepare('INSERT INTO list_entries (type, name, position) VALUES (?, ?, ?)')
        .run('item', 'Alt', 0);

      const first = applySeedIfNeeded({
        db: target.db,
        dataDir: directory,
        deployRevision: 'rev-1',
        seedPath,
        logger: silent,
      });
      assert.equal(first.applied, true);
      assert.ok(fs.existsSync(first.backupPath));
      assert.deepEqual(listNames(target.db), ['Milch']);
      assert.equal(
        fs.readFileSync(path.join(directory, '.seed-applied'), 'utf8').trim(),
        'rev-1',
      );

      const backup = new DatabaseSync(first.backupPath, { readOnly: true });
      try {
        assert.deepEqual(listNames(backup), ['Alt']);
      } finally {
        backup.close();
      }

      const second = applySeedIfNeeded({
        db: target.db,
        dataDir: directory,
        deployRevision: 'rev-1',
        seedPath,
        logger: silent,
      });
      assert.equal(second.applied, false);

      target.db
        .prepare('INSERT INTO list_entries (type, name, position) VALUES (?, ?, ?)')
        .run('item', 'Neu', 2);
      assert.deepEqual(listNames(target.db), ['Milch', 'Neu']);

      const third = applySeedIfNeeded({
        db: target.db,
        dataDir: directory,
        deployRevision: 'rev-2',
        seedPath,
        logger: silent,
      });
      assert.equal(third.applied, true);
      assert.deepEqual(listNames(target.db), ['Milch']);
    } finally {
      target.close();
    }
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('a broken seed rolls back and leaves no marker', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'haushalt-seed-broken-'));
  const store = createStore(path.join(directory, 'target.sqlite'));
  try {
    store.db
      .prepare('INSERT INTO list_entries (type, name, position) VALUES (?, ?, ?)')
      .run('item', 'Behalten', 0);

    const seedPath = path.join(directory, 'broken.sql');
    fs.writeFileSync(
      seedPath,
      'DELETE FROM "list_entries";\nINSERT INTO "does_not_exist" (x) VALUES (1);\n',
    );

    assert.throws(
      () =>
        applySeedIfNeeded({
          db: store.db,
          dataDir: directory,
          deployRevision: 'rev-broken',
          seedPath,
          logger: silent,
        }),
      /does_not_exist|no such table/,
    );

    assert.deepEqual(listNames(store.db), ['Behalten']);
    assert.equal(fs.existsSync(path.join(directory, '.seed-applied')), false);
    assert.equal(store.db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);
    assert.ok(
      fs
        .readdirSync(path.join(directory, 'backups'))
        .some((name) => name.startsWith('pre-seed-')),
    );
  } finally {
    store.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
