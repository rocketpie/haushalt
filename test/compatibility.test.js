'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync, backup } = require('node:sqlite');
const { test } = require('node:test');

const { Store } = require('../src/db');

const ROOT = path.resolve(__dirname, '..');
const CI_DATABASE = path.join(ROOT, 'ci', 'test.sqlite');
const FIXTURE = path.join(__dirname, 'fixtures', 'v3.sql');
const silent = { info() {}, warn() {}, error() {} };

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

async function copyDatabase(sourcePath, targetPath) {
  // backup() includes data that is still only in the WAL, so a copied
  // production database is consistent. The source is opened read-only.
  const source = new DatabaseSync(sourcePath, { readOnly: true });
  try {
    await backup(source, targetPath);
  } finally {
    source.close();
  }
}

function createFromFixture(targetPath) {
  const database = new DatabaseSync(targetPath);
  try {
    database.exec(fs.readFileSync(FIXTURE, 'utf8'));
  } finally {
    database.close();
  }
}

function countRows(database, tables) {
  return Object.fromEntries(
    tables.map((table) => [table, database.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get().count]),
  );
}

test('a database snapshot reaches the current schema without data loss', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'haushalt-compat-'));
  const targetPath = path.join(directory, 'compatibility.sqlite');
  const usingProductionCopy = fs.existsSync(CI_DATABASE);
  const sourceHashBefore = usingProductionCopy ? sha256File(CI_DATABASE) : null;

  try {
    if (usingProductionCopy) {
      await copyDatabase(CI_DATABASE, targetPath);
      assert.equal(sha256File(CI_DATABASE), sourceHashBefore, 'ci/test.sqlite must stay unchanged');
    } else {
      createFromFixture(targetPath);
    }

    const coreTables = ['users', 'list_entries', 'purchases', 'purchase_items', 'todos', 'todo_history'];
    const before = new DatabaseSync(targetPath);
    const beforeCounts = countRows(before, coreTables);
    const oldColumns = before.prepare('PRAGMA table_info(list_entries)').all().map((row) => row.name);
    before.close();

    // A production snapshot may already be on the current schema, in which
    // case the migration is a no-op. The v3 fixture always exercises the real
    // upgrade, and the client_id check after opening covers both cases.

    const store = new Store({
      dbPath: targetPath,
      adminEmail: 'admin@example.com',
      logger: silent,
    });

    try {
      const integrity = store.db.prepare('PRAGMA integrity_check').all();
      assert.deepEqual(
        integrity.map((row) => row.integrity_check),
        ['ok'],
      );

      assert.equal(store.getMeta('schema_version'), '5');
      assert.ok(store.getListRevision() >= 1);

      const tables = new Set(
        store.db
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
          .all()
          .map((row) => row.name),
      );
      for (const table of [
        'meta',
        'users',
        'user_settings',
        'login_tokens',
        'login_confirmations',
        'list_entries',
        'favorites',
        'purchases',
        'purchase_items',
        'list_snapshots',
        'todos',
        'todo_reminders',
        'todo_history',
        'push_subscriptions',
      ]) {
        assert.ok(tables.has(table), `missing table ${table}`);
      }

      const listColumns = store.db
        .prepare('PRAGMA table_info(list_entries)')
        .all()
        .map((row) => row.name);
      assert.ok(listColumns.includes('client_id'));
      const favoriteColumns = store.db
        .prepare('PRAGMA table_info(favorites)')
        .all()
        .map((row) => row.name);
      assert.deepEqual(favoriteColumns, ['email', 'name', 'created_at']);

      const afterCounts = countRows(store.db, coreTables);
      assert.deepEqual(afterCounts, beforeCounts);

      const uniqueClientIdIndex = store.db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = ?")
        .get('list_entries_client_id_idx');
      assert.ok(uniqueClientIdIndex);

      if (!usingProductionCopy) {
        assert.deepEqual(beforeCounts, {
          users: 2,
          list_entries: 5,
          purchases: 2,
          purchase_items: 3,
          todos: 3,
          todo_history: 1,
        });
        assert.deepEqual(store.listFavorites('admin@example.com'), []);
        assert.equal(store.findUserByEmail('member@example.com').name, 'Bob');
        assert.deepEqual(
          store.listShoppingEntries().map((entry) => entry.name),
          ['Obst & Gemüse', 'Apfel', 'Milch', 'Vorrat', 'Reis'],
        );
        assert.equal(store.listPurchases()[1].market, 'Rewe');
        assert.equal(store.todoHistory(5)[0].title, 'Altpapier');
      }

      store.db
        .prepare(
          `INSERT INTO list_entries (type, name, position, client_id)
           VALUES ('item', 'Kopie A', 90, 'same-client-id')`,
        )
        .run();
      assert.throws(() =>
        store.db
          .prepare(
            `INSERT INTO list_entries (type, name, position, client_id)
             VALUES ('item', 'Kopie B', 91, 'same-client-id')`,
          )
          .run(),
      );
    } finally {
      store.close();
    }
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
