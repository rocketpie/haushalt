'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const {
  nowIso,
  sha256,
  normalizeEmail,
  normalizeName,
  nameKey,
  localDate,
  normalizeQuantity,
} = require('./util');

const SCHEMA_VERSION = 5;
const SNAPSHOT_LIMIT = 50;
const DAY_MS = 86_400_000;
const schemaSql = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');

function daysBetweenDateStrings(fromDate, toDate) {
  const from = Date.parse(`${fromDate}T00:00:00Z`);
  const to = Date.parse(`${toDate}T00:00:00Z`);
  if (!Number.isFinite(from) || !Number.isFinite(to)) return null;
  return Math.round((to - from) / DAY_MS);
}

class Store {
  constructor({ dbPath, adminEmail, logger = console }) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });

    this.db = new DatabaseSync(dbPath);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 5000;
    `);

    this.#migrate(adminEmail, logger);
  }

  #migrate(adminEmail, logger) {
    const metaTable = this.db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'meta'")
      .get();
    const isNew = !metaTable;
    const now = nowIso();

    // Fail before writing any schema, otherwise a missing ADMIN_EMAIL would
    // leave an empty database whose next start no longer looks new.
    if (isNew && !adminEmail) {
      const usersTable = this.db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'users'")
        .get();
      const existingUsers = usersTable
        ? this.db.prepare('SELECT COUNT(*) AS count FROM users').get().count
        : 0;
      if (existingUsers === 0) {
        throw new Error(
          'ADMIN_EMAIL muss gesetzt sein, wenn eine neue Datenbank angelegt wird.',
        );
      }
    }

    // The schema is idempotent so it can also repair a partially initialised
    // database before a future migration is added.
    this.db.exec(schemaSql);
    this.#ensureColumn('login_tokens', 'user_agent', 'TEXT');
    this.#ensureColumn('login_tokens', 'ip', 'TEXT');
    this.#ensureColumn('users', 'name', 'TEXT');
    this.#ensureColumn('todos', 'position', 'REAL NOT NULL DEFAULT 0');
    this.#ensureColumn('list_entries', 'client_id', 'TEXT');
    this.#ensureColumn('list_entries', 'quantity', 'INTEGER NOT NULL DEFAULT 1');
    this.#ensureColumn('purchase_items', 'quantity', 'INTEGER NOT NULL DEFAULT 1');
    // Partial index: existing rows have no client id, but a value must be
    // unique once set so an offline add retry maps to the same row.
    this.db.exec(
      `CREATE UNIQUE INDEX IF NOT EXISTS list_entries_client_id_idx
       ON list_entries (client_id) WHERE client_id IS NOT NULL`,
    );
    this.db.exec(
      `UPDATE list_entries SET quantity = 1 WHERE quantity IS NULL OR quantity < 1`,
    );
    this.db.exec(
      `UPDATE purchase_items SET quantity = 1 WHERE quantity IS NULL OR quantity < 1`,
    );

    this.#positionExistingTodos();
    this.#migrateLegacyShopping(logger);

    if (isNew) {
      const { count } = this.db.prepare('SELECT COUNT(*) AS count FROM users').get();
      if (count === 0) {
        if (!adminEmail) {
          throw new Error(
            'ADMIN_EMAIL muss gesetzt sein, wenn eine neue Datenbank angelegt wird.',
          );
        }
        this.db
          .prepare('INSERT INTO users (email, is_admin, created_at) VALUES (?, 1, ?)')
          .run(normalizeEmail(adminEmail), now);
        logger.info?.(
          `[db] Neue Datenbank angelegt. Admin freigeschaltet: ${normalizeEmail(adminEmail)}`,
        );
      }
    }

    this.setMeta('schema_version', String(SCHEMA_VERSION));
    if (!this.getMeta('list_revision')) this.setMeta('list_revision', '1');
    if (!this.getMeta('created_at')) this.setMeta('created_at', now);
  }

  close() {
    this.db.close();
  }

  #tx(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // Ignore rollback failures; the original error is more useful.
      }
      throw error;
    }
  }

  #ensureColumn(table, column, definition) {
    const columns = this.db.prepare(`PRAGMA table_info(${table})`).all();
    if (!columns.some((entry) => entry.name === column)) {
      this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
  }

  #positionExistingTodos() {
    if (this.getMeta('todos_positioned_v3') === '1') return;
    const rows = this.db
      .prepare(
        `SELECT id FROM todos
         ORDER BY (completed_at IS NOT NULL) ASC,
                  (due_date IS NULL) ASC,
                  due_date ASC,
                  created_at DESC,
                  id ASC`,
      )
      .all();
    const update = this.db.prepare('UPDATE todos SET position = ? WHERE id = ?');
    this.#tx(() => {
      rows.forEach((row, index) => update.run(index, row.id));
      this.setMeta('todos_positioned_v3', '1');
    });
  }

  #migrateLegacyShopping(logger) {
    if (this.getMeta('shopping_migrated_v3') === '1') return;

    const hasOldItems = Boolean(
      this.db
        .prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = 'shopping_items'")
        .get(),
    );
    const hasOldHistory = Boolean(
      this.db
        .prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = 'shopping_history'")
        .get(),
    );

    this.#tx(() => {
      const listCount = this.db.prepare('SELECT COUNT(*) AS count FROM list_entries').get().count;
      if (hasOldItems && listCount === 0) {
        // Purchased rows from the old list already exist (or do not) in the
        // history. They must not also become checked live entries, otherwise
        // the next "Einkauf erledigt" would record them a second time.
        const rows = this.db
          .prepare(
            `SELECT name
             FROM shopping_items
             WHERE purchased_at IS NULL
             ORDER BY created_at DESC, id DESC`,
          )
          .all();
        const insert = this.db.prepare(
          `INSERT INTO list_entries (type, name, position, checked_at)
           VALUES ('item', ?, ?, NULL)`,
        );
        rows.forEach((row, index) => {
          insert.run(normalizeName(row.name) || row.name, index);
        });
      }

      const purchaseCount = this.db.prepare('SELECT COUNT(*) AS count FROM purchases').get().count;
      if (hasOldHistory && purchaseCount === 0) {
        const rows = this.db
          .prepare(
            `SELECT name, purchased_on
             FROM shopping_history
             WHERE purchased_on IS NOT NULL
             ORDER BY purchased_on ASC, purchased_at ASC, id ASC`,
          )
          .all();
        const byDay = new Map();
        for (const row of rows) {
          const name = normalizeName(row.name);
          if (!name) continue;
          if (!byDay.has(row.purchased_on)) byDay.set(row.purchased_on, []);
          byDay.get(row.purchased_on).push(name);
        }

        const insertPurchase = this.db.prepare(
          'INSERT INTO purchases (purchased_on, market, total_price_cents) VALUES (?, ?, NULL)',
        );
        const insertItem = this.db.prepare(
          'INSERT INTO purchase_items (purchase_id, name, price_cents) VALUES (?, ?, NULL)',
        );
        for (const [day, names] of byDay) {
          const purchaseId = Number(insertPurchase.run(day, '').lastInsertRowid);
          for (const name of names) insertItem.run(purchaseId, name);
        }
      }

      this.setMeta('shopping_migrated_v3', '1');
    });

    if (hasOldItems || hasOldHistory) {
      logger.info?.('[db] Einkaufsdaten auf Listen-Einträge und Einkäufe migriert.');
    }
  }

  getMeta(key) {
    const row = this.db.prepare('SELECT value FROM meta WHERE key = ?').get(key);
    return row ? row.value : null;
  }

  setMeta(key, value) {
    this.db
      .prepare(
        `INSERT INTO meta (key, value) VALUES (?, ?)
         ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
      )
      .run(key, value);
  }

  getListRevision() {
    return Number.parseInt(this.getMeta('list_revision') || '0', 10) || 0;
  }

  #bumpListRevision() {
    this.setMeta('list_revision', String(this.getListRevision() + 1));
  }

  // ---------------------------------------------------------------- users

  listUsers() {
    return this.db
      .prepare(
        'SELECT id, email, name, is_admin, created_at FROM users ORDER BY is_admin DESC, email ASC',
      )
      .all()
      .map((row) => ({ ...row, is_admin: Boolean(row.is_admin) }));
  }

  getUserById(id) {
    const row = this.db
      .prepare('SELECT id, email, name, is_admin, created_at FROM users WHERE id = ?')
      .get(id);
    return row ? { ...row, is_admin: Boolean(row.is_admin) } : null;
  }

  findUserByEmail(email) {
    const row = this.db
      .prepare(
        'SELECT id, email, name, is_admin, created_at FROM users WHERE email = ? COLLATE NOCASE',
      )
      .get(normalizeEmail(email));
    return row ? { ...row, is_admin: Boolean(row.is_admin) } : null;
  }

  setUserName(email, name) {
    const cleaned = normalizeName(name);
    this.db
      .prepare('UPDATE users SET name = ? WHERE email = ? COLLATE NOCASE')
      .run(cleaned || null, normalizeEmail(email));
    return this.findUserByEmail(email);
  }

  getUserName(email) {
    const user = this.findUserByEmail(email);
    return user?.name || normalizeEmail(email);
  }

  countAdmins() {
    return this.db.prepare('SELECT COUNT(*) AS count FROM users WHERE is_admin = 1').get().count;
  }

  addUser(email, isAdmin = false) {
    const normalized = normalizeEmail(email);
    const now = nowIso();
    const result = this.db
      .prepare('INSERT INTO users (email, is_admin, created_at) VALUES (?, ?, ?)')
      .run(normalized, isAdmin ? 1 : 0, now);
    return this.getUserById(Number(result.lastInsertRowid));
  }

  setUserAdmin(id, isAdmin) {
    this.db.prepare('UPDATE users SET is_admin = ? WHERE id = ?').run(isAdmin ? 1 : 0, id);
    return this.getUserById(id);
  }

  removeUser(id) {
    return this.#tx(() => {
      const user = this.getUserById(id);
      if (!user) return null;

      this.db.prepare('DELETE FROM push_subscriptions WHERE email = ? COLLATE NOCASE').run(user.email);
      this.db.prepare('DELETE FROM user_settings WHERE email = ? COLLATE NOCASE').run(user.email);
      this.db.prepare('DELETE FROM todo_reminders WHERE email = ? COLLATE NOCASE').run(user.email);
      this.db.prepare('DELETE FROM favorites WHERE email = ? COLLATE NOCASE').run(user.email);
      const tokens = this.db
        .prepare('SELECT id FROM login_tokens WHERE email = ? COLLATE NOCASE')
        .all(user.email);
      const deleteToken = this.db.prepare('DELETE FROM login_tokens WHERE id = ?');
      for (const token of tokens) deleteToken.run(token.id);
      this.db.prepare('DELETE FROM users WHERE id = ?').run(id);
      return user;
    });
  }

  getUserSettings(email) {
    const row = this.db
      .prepare(
        `SELECT email, reminder_hour, reminder_minute, updated_at
         FROM user_settings WHERE email = ? COLLATE NOCASE`,
      )
      .get(normalizeEmail(email));
    return row || null;
  }

  setUserReminderTime(email, hour, minute) {
    const normalized = normalizeEmail(email);
    const now = nowIso();
    this.db
      .prepare(
        `INSERT INTO user_settings (email, reminder_hour, reminder_minute, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT (email) DO UPDATE SET
           reminder_hour = excluded.reminder_hour,
           reminder_minute = excluded.reminder_minute,
           updated_at = excluded.updated_at`,
      )
      .run(normalized, hour, minute, now);
    return this.getUserSettings(normalized);
  }

  deleteUserSettings(email) {
    this.db
      .prepare('DELETE FROM user_settings WHERE email = ? COLLATE NOCASE')
      .run(normalizeEmail(email));
  }

  // ------------------------------------------------------------ login tokens

  createLoginToken({ tokenHash, email, expiresAt, userAgent = null, ip = null }) {
    const now = nowIso();
    const result = this.db
      .prepare(
        `INSERT INTO login_tokens
           (token_hash, email, status, created_at, expires_at, user_agent, ip)
         VALUES (?, ?, 'pending', ?, ?, ?, ?)`,
      )
      .run(tokenHash, normalizeEmail(email), now, expiresAt, userAgent || null, ip || null);
    return Number(result.lastInsertRowid);
  }

  getSession(rawToken) {
    if (!rawToken || typeof rawToken !== 'string' || rawToken.length > 200) return null;
    const row = this.db
      .prepare(
        `SELECT t.id, t.email, t.status, t.created_at, t.expires_at, t.authorized_at,
                t.last_seen_at, u.id AS user_id, u.is_admin
         FROM login_tokens t
         LEFT JOIN users u ON u.email = t.email COLLATE NOCASE
         WHERE t.token_hash = ?
           AND t.status IN ('pending', 'authorized')
           AND t.expires_at > ?
           AND (t.status = 'pending' OR u.id IS NOT NULL)`,
      )
      .get(sha256(rawToken), nowIso());
    if (!row) return null;
    return {
      id: row.id,
      userId: row.user_id,
      email: row.email,
      status: row.status,
      createdAt: row.created_at,
      expiresAt: row.expires_at,
      authorizedAt: row.authorized_at,
      lastSeenAt: row.last_seen_at,
      isAdmin: Boolean(row.is_admin),
    };
  }

  getLoginTokenById(id) {
    return this.db.prepare('SELECT * FROM login_tokens WHERE id = ?').get(id) || null;
  }

  deleteLoginToken(id) {
    this.db.prepare('DELETE FROM login_tokens WHERE id = ?').run(id);
  }

  listSessionsForEmail(email, now = nowIso()) {
    return this.db
      .prepare(
        `SELECT id, email, created_at, authorized_at, expires_at, last_seen_at,
                user_agent
         FROM login_tokens
         WHERE email = ? COLLATE NOCASE
           AND status = 'authorized'
           AND expires_at > ?
         ORDER BY COALESCE(last_seen_at, authorized_at, created_at) DESC`,
      )
      .all(normalizeEmail(email), now);
  }

  listAllSessions(now = nowIso()) {
    return this.db
      .prepare(
        `SELECT t.id, t.email, t.created_at, t.authorized_at, t.expires_at,
                t.last_seen_at, t.user_agent
         FROM login_tokens t
         JOIN users u ON u.email = t.email COLLATE NOCASE
         WHERE t.status = 'authorized'
           AND t.expires_at > ?
         ORDER BY COALESCE(t.last_seen_at, t.authorized_at, t.created_at) DESC`,
      )
      .all(now);
  }

  listPendingRequests(now = nowIso()) {
    return this.db
      .prepare(
        `SELECT t.id, t.email, t.created_at, t.expires_at, t.user_agent,
                (u.id IS NULL) AS registration
         FROM login_tokens t
         LEFT JOIN users u ON u.email = t.email COLLATE NOCASE
         WHERE t.status = 'pending'
           AND t.expires_at > ?
         ORDER BY t.created_at DESC`,
      )
      .all(now)
      .map((row) => ({ ...row, registration: Boolean(row.registration) }));
  }

  // The admin page approves per e-mail, not per browser token. One approval
  // authorises every open request for that address.
  listPendingRequestGroups(now = nowIso()) {
    const groups = new Map();
    for (const request of this.listPendingRequests(now)) {
      const key = normalizeEmail(request.email);
      const group = groups.get(key);
      if (!group) {
        groups.set(key, {
          email: key,
          tokenIds: [request.id],
          registration: request.registration,
          createdAt: request.created_at,
          expiresAt: request.expires_at,
          userAgent: request.user_agent || null,
        });
        continue;
      }
      group.tokenIds.push(request.id);
      if (request.created_at > group.createdAt) group.createdAt = request.created_at;
      if (request.expires_at > group.expiresAt) group.expiresAt = request.expires_at;
      if (request.user_agent) group.userAgent = request.user_agent;
    }
    return [...groups.values()].sort((left, right) =>
      right.createdAt.localeCompare(left.createdAt),
    );
  }

  countOpenPendingRequests(email, now = nowIso()) {
    return this.db
      .prepare(
        `SELECT COUNT(*) AS count FROM login_tokens
         WHERE email = ? COLLATE NOCASE AND status = 'pending' AND expires_at > ?`,
      )
      .get(normalizeEmail(email), now).count;
  }

  approvePendingEmail({ email, sessionExpiresAt }) {
    const normalized = normalizeEmail(email);
    return this.#tx(() => {
      let user = this.findUserByEmail(normalized);
      const createdUser = !user;
      if (!user) user = this.addUser(normalized, false);

      const result = this.db
        .prepare(
          `UPDATE login_tokens
           SET status = 'authorized', authorized_at = ?, expires_at = ?
           WHERE email = ? COLLATE NOCASE AND status = 'pending' AND expires_at > ?`,
        )
        .run(nowIso(), sessionExpiresAt, normalized, nowIso());
      return { user, createdUser, authorized: result.changes };
    });
  }

  listAdmins() {
    return this.listUsers().filter((user) => user.is_admin);
  }

  authorizeLoginToken(id, expiresAt) {
    this.db
      .prepare(
        `UPDATE login_tokens
         SET status = 'authorized', authorized_at = ?, expires_at = ?
         WHERE id = ?`,
      )
      .run(nowIso(), expiresAt, id);
  }

  touchLoginToken(id) {
    this.db.prepare('UPDATE login_tokens SET last_seen_at = ? WHERE id = ?').run(nowIso(), id);
  }

  createConfirmation({ loginTokenId, codeHash, expiresAt }) {
    const result = this.db
      .prepare(
        `INSERT INTO login_confirmations (login_token_id, code_hash, created_at, expires_at)
         VALUES (?, ?, ?, ?)`,
      )
      .run(loginTokenId, codeHash, nowIso(), expiresAt);
    return Number(result.lastInsertRowid);
  }

  findConfirmation(codeHash) {
    return (
      this.db
        .prepare(
          `SELECT c.id AS confirmation_id, c.used_at,
                  c.expires_at AS confirmation_expires_at,
                  t.id AS token_id, t.email AS token_email, t.status AS token_status,
                  t.expires_at AS token_expires_at
           FROM login_confirmations c
           JOIN login_tokens t ON t.id = c.login_token_id
           WHERE c.code_hash = ?`,
        )
        .get(codeHash) || null
    );
  }

  markConfirmationUsed(id) {
    this.db
      .prepare('UPDATE login_confirmations SET used_at = ? WHERE id = ? AND used_at IS NULL')
      .run(nowIso(), id);
  }

  cleanupExpired(now = new Date()) {
    const stamp = nowIso(now);
    this.db.prepare('DELETE FROM login_tokens WHERE expires_at <= ?').run(stamp);
  }

  // ---------------------------------------------------------------- shopping

  #normalizeShoppingQuantity(value, fallback = 1) {
    return normalizeQuantity(value, { min: 1, max: 99, fallback });
  }

  #listShoppingEntriesUnlocked() {
    return this.db
      .prepare(
        `SELECT id, type, name, quantity, position, checked_at, client_id
         FROM list_entries
         ORDER BY position ASC, id ASC`,
      )
      .all()
      .map((entry) => ({ ...entry, quantity: this.#normalizeShoppingQuantity(entry.quantity, 1) || 1 }));
  }

  #insertShoppingEntryUnlocked(name, position, clientId = null, quantity = 1) {
    const qty = this.#normalizeShoppingQuantity(quantity, 1) || 1;
    const result = this.db
      .prepare(
        `INSERT INTO list_entries (type, name, quantity, position, client_id)
         VALUES ('item', ?, ?, ?, ?)`,
      )
      .run(name, qty, position, clientId || null);
    return Number(result.lastInsertRowid);
  }

  // Every list write stores the state before that write. This is a small undo
  // stack, not an audit log, so pruning here keeps the write and its snapshot
  // in one transaction.
  #snapshotShopping(actor, source) {
    const state = JSON.stringify(this.#listShoppingEntriesUnlocked());
    this.db
      .prepare(
        `INSERT INTO list_snapshots (snapshotted_at, actor, source, state_json)
         VALUES (?, ?, ?, ?)`,
      )
      .run(nowIso(), normalizeEmail(actor), source === 'ai' ? 'ai' : 'user', state);
    this.db
      .prepare(
        `DELETE FROM list_snapshots
         WHERE id NOT IN (
           SELECT id FROM list_snapshots ORDER BY id DESC LIMIT ?
         )`,
      )
      .run(SNAPSHOT_LIMIT);
    // Every real list write advances the revision. It is bumped here so all
    // write paths (user, assistant, restore, completion) stay in sync, and it
    // rolls back with the surrounding transaction.
    this.#bumpListRevision();
  }

  #writeShopping(actor, source, callback) {
    return this.#tx(() => {
      this.#snapshotShopping(actor, source);
      return callback();
    });
  }

  #removeEmptyDelimitersUnlocked() {
    const rows = this.#listShoppingEntriesUnlocked();
    const kept = [];
    const remove = this.db.prepare('DELETE FROM list_entries WHERE id = ?');
    const reposition = this.db.prepare('UPDATE list_entries SET position = ? WHERE id = ?');

    for (let index = 0; index < rows.length; index += 1) {
      const row = rows[index];
      if (row.type === 'delimiter') {
        let hasItem = false;
        for (let lookahead = index + 1; lookahead < rows.length; lookahead += 1) {
          if (rows[lookahead].type === 'delimiter') break;
          if (rows[lookahead].type === 'item') {
            hasItem = true;
            break;
          }
        }
        if (!hasItem) {
          remove.run(row.id);
          continue;
        }
      }
      kept.push(row);
    }

    kept.forEach((row, index) => reposition.run(index, row.id));
  }

  listShoppingEntries() {
    return this.#listShoppingEntriesUnlocked();
  }

  getShoppingEntry(id) {
    const entry = this.db
      .prepare(
        `SELECT id, type, name, quantity, position, checked_at, client_id
         FROM list_entries WHERE id = ?`,
      )
      .get(id);
    if (!entry) return null;
    return { ...entry, quantity: this.#normalizeShoppingQuantity(entry.quantity, 1) || 1 };
  }

  // ------------------------------------------------------------- favourites

  listFavorites(email) {
    return this.db
      .prepare(
        `SELECT name FROM favorites
         WHERE email = ? COLLATE NOCASE
         ORDER BY name COLLATE NOCASE ASC`,
      )
      .all(normalizeEmail(email))
      .map((row) => row.name);
  }

  addFavorite(email, name) {
    const cleaned = normalizeName(name);
    if (!cleaned) return this.listFavorites(email);
    this.db
      .prepare(
        `INSERT INTO favorites (email, name, created_at) VALUES (?, ?, ?)
         ON CONFLICT (email, name) DO NOTHING`,
      )
      .run(normalizeEmail(email), cleaned, nowIso());
    return this.listFavorites(email);
  }

  removeFavorite(email, name) {
    const cleaned = normalizeName(name);
    if (cleaned) {
      this.db
        .prepare('DELETE FROM favorites WHERE email = ? COLLATE NOCASE AND name = ? COLLATE NOCASE')
        .run(normalizeEmail(email), cleaned);
    }
    return this.listFavorites(email);
  }

  addShoppingEntry({ name, quantity, email, source = 'user' }) {
    const cleaned = normalizeName(name);
    if (!cleaned) return { entry: null, created: false };
    const qty = this.#normalizeShoppingQuantity(quantity, 1);
    if (qty === null) return { entry: null, created: false, error: 'invalid_quantity' };

    // A checked entry still occupies its place in the list. Only an open entry
    // counts as a duplicate, matching the old "two open rows would be noise"
    // rule while keeping a second purchase of the same name possible.
    // Dedupe is intentionally ignore-only: adding the same open name again does
    // not increase quantity.
    const existing = this.db
      .prepare(
        `SELECT id, type, name, quantity, position, checked_at, client_id
         FROM list_entries
         WHERE type = 'item' AND checked_at IS NULL AND name = ? COLLATE NOCASE
         LIMIT 1`,
      )
      .get(cleaned);
    if (existing) {
      return {
        entry: { ...existing, quantity: this.#normalizeShoppingQuantity(existing.quantity, 1) || 1 },
        created: false,
      };
    }

    return this.#writeShopping(email, source, () => {
      const { max } = this.db
        .prepare('SELECT COALESCE(MAX(position), -1) AS max FROM list_entries')
        .get();
      const id = this.#insertShoppingEntryUnlocked(cleaned, Number(max) + 1, null, qty);
      return { entry: this.getShoppingEntry(id), created: true };
    });
  }

  addShoppingEntries({ names, email, source = 'user' }) {
    const open = new Set(
      this.db
        .prepare(
          `SELECT name FROM list_entries
           WHERE type = 'item' AND checked_at IS NULL`,
        )
        .all()
        .map((row) => nameKey(row.name)),
    );

    const cleaned = [];
    const seen = new Set();
    for (const value of names || []) {
      const raw = typeof value === 'string' ? { name: value } : value || {};
      const name = normalizeName(raw.name);
      const key = nameKey(name);
      if (!name || seen.has(key) || open.has(key)) continue;
      const quantity = this.#normalizeShoppingQuantity(raw.quantity, 1);
      if (quantity === null) continue;
      seen.add(key);
      cleaned.push({ name, quantity });
    }
    if (cleaned.length === 0) return [];

    return this.#writeShopping(email, source, () => {
      const { max } = this.db
        .prepare('SELECT COALESCE(MAX(position), -1) AS max FROM list_entries')
        .get();
      let position = Number(max) + 1;
      const entries = [];
      for (const item of cleaned) {
        const id = this.#insertShoppingEntryUnlocked(item.name, position, null, item.quantity);
        position += 1;
        entries.push(this.getShoppingEntry(id));
      }
      return entries;
    });
  }

  // Offline batch: the client sends every queued change with the revision it
  // last saw. A stale revision is rejected wholesale instead of merged.
  applyShoppingSync({ baseVersion, operations, email }) {
    const base = Number(baseVersion);
    const current = this.getListRevision();
    if (!Number.isInteger(base) || base !== current) {
      return {
        conflict: true,
        version: current,
        entries: this.#listShoppingEntriesUnlocked(),
        mapping: [],
      };
    }
    if (!Array.isArray(operations) || operations.length === 0) {
      return {
        conflict: false,
        version: current,
        entries: this.#listShoppingEntriesUnlocked(),
        mapping: [],
      };
    }

    return this.#tx(() => {
      this.#snapshotShopping(email, 'user');
      const findClient = this.db.prepare('SELECT id FROM list_entries WHERE client_id = ?');
      const findOpenByName = this.db.prepare(
        `SELECT id FROM list_entries
         WHERE type = 'item' AND checked_at IS NULL AND name = ? COLLATE NOCASE
         LIMIT 1`,
      );
      const setCheckedAt = this.db.prepare('UPDATE list_entries SET checked_at = ? WHERE id = ?');
      const setQuantity = this.db.prepare('UPDATE list_entries SET quantity = ? WHERE id = ?');
      const mapping = [];

      for (const operation of operations) {
        if (operation?.op === 'add') {
          const clientId =
            typeof operation.client_id === 'string' && operation.client_id.length <= 100
              ? operation.client_id
              : null;
          if (clientId) {
            const existing = findClient.get(clientId);
            if (existing) {
              mapping.push({ client_id: clientId, id: existing.id });
              continue;
            }
          }

          const name = normalizeName(operation.name);
          if (!name) continue;
          const quantity = this.#normalizeShoppingQuantity(operation.quantity, 1);
          if (quantity === null) continue;

          const duplicate = findOpenByName.get(name);
          if (duplicate) {
            if (clientId) mapping.push({ client_id: clientId, id: duplicate.id });
            continue;
          }

          const { max } = this.db
            .prepare('SELECT COALESCE(MAX(position), -1) AS max FROM list_entries')
            .get();
          const id = this.#insertShoppingEntryUnlocked(name, Number(max) + 1, clientId, quantity);
          if (operation.checked === true) setCheckedAt.run(nowIso(), id);
          if (clientId) mapping.push({ client_id: clientId, id });
          continue;
        }

        if (operation?.op === 'check') {
          const id = Number(operation.id);
          if (!Number.isInteger(id) || id < 1) continue;
          const entry = this.getShoppingEntry(id);
          if (!entry || entry.type !== 'item') continue;
          const nextCheckedAt = operation.checked ? entry.checked_at || nowIso() : null;
          if ((entry.checked_at || null) !== nextCheckedAt) setCheckedAt.run(nextCheckedAt, id);
          continue;
        }

        if (operation?.op === 'set_quantity') {
          const id = Number(operation.id);
          if (!Number.isInteger(id) || id < 1) continue;
          const entry = this.getShoppingEntry(id);
          if (!entry || entry.type !== 'item') continue;
          const quantity = this.#normalizeShoppingQuantity(operation.quantity, null);
          if (quantity === null || quantity === entry.quantity) continue;
          setQuantity.run(quantity, id);
        }
      }

      return {
        conflict: false,
        version: this.getListRevision(),
        entries: this.#listShoppingEntriesUnlocked(),
        mapping,
      };
    });
  }

  updateShoppingEntry({ id, name, checked, type, quantity, email, source = 'user' }) {
    return this.#tx(() => {
      const entry = this.getShoppingEntry(id);
      if (!entry) return null;

      const fields = [];
      const values = [];

      if (name !== undefined) {
        const cleaned = normalizeName(name);
        if (!cleaned) return null;
        if (cleaned !== entry.name) {
          fields.push('name = ?');
          values.push(cleaned);
        }
      }

      let nextType = entry.type;
      if (type !== undefined) {
        if (type !== 'item' && type !== 'delimiter') return null;
        if (type !== entry.type) {
          fields.push('type = ?');
          values.push(type);
          nextType = type;
        }
      }
      if (nextType === 'delimiter' && entry.checked_at !== null) {
        fields.push('checked_at = NULL');
      }
      if (nextType === 'delimiter' && entry.quantity !== 1) {
        fields.push('quantity = 1');
      }

      if (quantity !== undefined && nextType !== 'delimiter') {
        const normalized = this.#normalizeShoppingQuantity(quantity, null);
        if (normalized === null) return null;
        if (normalized !== entry.quantity) {
          fields.push('quantity = ?');
          values.push(normalized);
        }
      }

      if (checked !== undefined) {
        if (nextType === 'delimiter' && checked) return null;
        const nextCheckedAt = checked ? entry.checked_at || nowIso() : null;
        if ((entry.checked_at || null) !== nextCheckedAt) {
          fields.push('checked_at = ?');
          values.push(nextCheckedAt);
        }
      }

      if (fields.length === 0) return { entry, changed: false };
      this.#snapshotShopping(email, source);
      this.db
        .prepare(`UPDATE list_entries SET ${fields.join(', ')} WHERE id = ?`)
        .run(...values, id);
      return { entry: this.getShoppingEntry(id), changed: true };
    });
  }

  deleteShoppingEntry({ id, email, source = 'user' }) {
    return this.#tx(() => {
      if (!this.getShoppingEntry(id)) return false;
      this.#snapshotShopping(email, source);
      this.db.prepare('DELETE FROM list_entries WHERE id = ?').run(id);
      return true;
    });
  }

  reorderShoppingEntries({ ids, email, source = 'user' }) {
    const current = this.#listShoppingEntriesUnlocked();
    const currentIds = current.map((entry) => entry.id);
    const desired = ids.map((id) => Number(id));
    const desiredSet = new Set(desired);

    if (
      desired.length !== currentIds.length ||
      desiredSet.size !== desired.length ||
      !currentIds.every((id) => desiredSet.has(id))
    ) {
      return null;
    }
    if (currentIds.every((id, index) => id === desired[index])) return current;

    return this.#writeShopping(email, source, () => {
      const update = this.db.prepare('UPDATE list_entries SET position = ? WHERE id = ?');
      desired.forEach((id, index) => update.run(index, id));
      return this.#listShoppingEntriesUnlocked();
    });
  }

  applyShoppingSections({ sections, email, source = 'ai' }) {
    return this.#writeShopping(email, source, () => {
      const pending = new Map();
      for (const entry of this.#listShoppingEntriesUnlocked()) {
        if (entry.type !== 'item') continue;
        const key = nameKey(entry.name);
        if (!pending.has(key)) pending.set(key, []);
        pending.get(key).push(entry);
      }

      const ordered = [];
      const pushSection = (sectionName, names) => {
        const name = normalizeName(sectionName);
        if (!name) return;
        const items = [];
        for (const itemName of names) {
          const key = nameKey(itemName);
          const existing = pending.get(key)?.shift();
          if (existing) {
            items.push(existing);
          } else if (normalizeName(itemName)) {
            items.push({
              id: null,
              type: 'item',
              name: normalizeName(itemName),
              quantity: 1,
              checked_at: null,
            });
          }
        }
        if (items.length === 0) return;
        ordered.push({ id: null, type: 'delimiter', name, quantity: 1, checked_at: null });
        ordered.push(...items);
      };

      for (const section of sections) {
        pushSection(section.name, section.items || []);
      }

      const leftovers = [...pending.values()].flat();
      if (leftovers.length > 0) {
        ordered.push({ id: null, type: 'delimiter', name: 'Sonstiges', quantity: 1, checked_at: null });
        ordered.push(...leftovers);
      }

      this.db.prepare('DELETE FROM list_entries').run();
      const insert = this.db.prepare(
        `INSERT INTO list_entries (id, type, name, quantity, position, checked_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      );
      ordered.forEach((entry, index) => {
        insert.run(
          entry.id ?? null,
          entry.type,
          entry.name,
          this.#normalizeShoppingQuantity(entry.quantity, 1) || 1,
          index,
          entry.checked_at ?? null,
        );
      });
      return this.#listShoppingEntriesUnlocked();
    });
  }

  completeShopping({ purchasedOn, market, totalPriceCents, email }) {
    return this.#tx(() => {
      const checked = this.db
        .prepare(
          `SELECT id, name, quantity FROM list_entries
           WHERE type = 'item' AND checked_at IS NOT NULL
           ORDER BY position ASC, id ASC`,
        )
        .all();
      if (checked.length === 0) return null;

      this.#snapshotShopping(email, 'user');

      const purchase = this.db
        .prepare(
          `INSERT INTO purchases (purchased_on, market, total_price_cents)
           VALUES (?, ?, ?)`,
        )
        .run(purchasedOn, normalizeName(market), totalPriceCents ?? null);
      const purchaseId = Number(purchase.lastInsertRowid);

      const insertItem = this.db.prepare(
        `INSERT INTO purchase_items (purchase_id, name, quantity, price_cents)
         VALUES (?, ?, ?, NULL)`,
      );
      const remove = this.db.prepare('DELETE FROM list_entries WHERE id = ?');
      for (const entry of checked) {
        insertItem.run(purchaseId, entry.name, this.#normalizeShoppingQuantity(entry.quantity, 1) || 1);
        remove.run(entry.id);
      }

      this.#removeEmptyDelimitersUnlocked();
      // Completion is the commit point; changes before the shop are no longer
      // interesting and the stack starts fresh for the next one.
      this.db.prepare('DELETE FROM list_snapshots').run();
      return this.getPurchase(purchaseId);
    });
  }

  #listPurchaseItems() {
    return this.db
      .prepare(
        `SELECT id, purchase_id, name, quantity, price_cents
         FROM purchase_items
         ORDER BY id ASC`,
      )
      .all()
      .map((item) => ({ ...item, quantity: this.#normalizeShoppingQuantity(item.quantity, 1) || 1 }));
  }

  listPurchases() {
    const purchases = this.db
      .prepare(
        `SELECT id, purchased_on, market, total_price_cents
         FROM purchases
         ORDER BY purchased_on DESC, id DESC`,
      )
      .all();
    const byPurchase = new Map();
    for (const item of this.#listPurchaseItems()) {
      if (!byPurchase.has(item.purchase_id)) byPurchase.set(item.purchase_id, []);
      byPurchase.get(item.purchase_id).push(item);
    }
    return purchases.map((purchase) => ({
      ...purchase,
      items: byPurchase.get(purchase.id) || [],
    }));
  }

  getPurchase(id) {
    return this.listPurchases().find((purchase) => purchase.id === id) || null;
  }

  updatePurchase({ id, market, totalPriceCents }) {
    const fields = [];
    const values = [];
    if (market !== undefined) {
      fields.push('market = ?');
      values.push(normalizeName(market));
    }
    if (totalPriceCents !== undefined) {
      fields.push('total_price_cents = ?');
      values.push(totalPriceCents);
    }
    if (fields.length === 0) return this.getPurchase(id);

    this.db
      .prepare(`UPDATE purchases SET ${fields.join(', ')} WHERE id = ?`)
      .run(...values, id);
    return this.getPurchase(id);
  }

  shoppingMarkets() {
    return this.db
      .prepare(
        `SELECT market
         FROM purchases
         WHERE market <> ''
         GROUP BY market COLLATE NOCASE
         ORDER BY COUNT(*) DESC, MAX(purchased_on) DESC, market ASC`,
      )
      .all()
      .map((row) => row.market);
  }

  shoppingSuggestions(limit = 100) {
    return this.db
      .prepare(
        `SELECT pi.name
         FROM purchase_items pi
         JOIN purchases p ON p.id = pi.purchase_id
         GROUP BY pi.name COLLATE NOCASE
         ORDER BY COUNT(*) DESC, MAX(p.purchased_on) DESC, pi.name ASC
         LIMIT ?`,
      )
      .all(limit)
      .map((row) => row.name);
  }

  shoppingPurchaseStats(limit = 200, { today = localDate('UTC'), name = '' } = {}) {
    const filter = normalizeName(name);
    const nameFilter = filter ? 'WHERE instr(lower(pi.name), lower(?)) > 0' : '';
    return this.db
      .prepare(
        `SELECT
           stats.name,
           stats.purchase_count,
           stats.total_quantity,
           stats.first_purchased_on,
           stats.last_purchased_on,
           stats.last_quantity,
           CASE
             WHEN stats.days_since_first > 0
               THEN ROUND(CAST(stats.total_quantity AS REAL) / stats.days_since_first, 4)
             ELSE NULL
           END AS avg_quantity_per_day,
           stats.days_since_last
         FROM (
           SELECT
             pi.name AS name,
             COUNT(*) AS purchase_count,
             SUM(COALESCE(pi.quantity, 1)) AS total_quantity,
             MIN(p.purchased_on) AS first_purchased_on,
             MAX(p.purchased_on) AS last_purchased_on,
             CAST(julianday(?) - julianday(MIN(p.purchased_on)) AS INTEGER) AS days_since_first,
             CAST(julianday(?) - julianday(MAX(p.purchased_on)) AS INTEGER) AS days_since_last,
             COALESCE((
               SELECT COALESCE(pi2.quantity, 1)
               FROM purchase_items pi2
               JOIN purchases p2 ON p2.id = pi2.purchase_id
               WHERE pi2.name = pi.name COLLATE NOCASE
               ORDER BY p2.purchased_on DESC, p2.id DESC, pi2.id DESC
               LIMIT 1
             ), 1) AS last_quantity
           FROM purchase_items pi
           JOIN purchases p ON p.id = pi.purchase_id
           ${nameFilter}
           GROUP BY pi.name COLLATE NOCASE
         ) AS stats
         ORDER BY stats.purchase_count DESC, stats.last_purchased_on DESC, stats.name ASC
         LIMIT ?`,
      )
      .all(...(filter ? [today, today, filter, limit] : [today, today, limit]));
  }

  queryShoppingHistory({ limit = 20, topM = 20, today = localDate('UTC'), name = '' } = {}) {
    const n = Number.isInteger(limit) && limit > 0 ? Math.min(limit, 500) : 20;
    const m = Number.isInteger(topM) && topM > 0 ? Math.min(topM, 500) : 20;
    const filter = normalizeName(name);
    const nameFilter = filter ? 'WHERE instr(lower(pi.name), lower(?)) > 0' : '';
    const list = this.db
      .prepare(
        `SELECT pi.name, p.purchased_on, p.market, COALESCE(pi.quantity, 1) AS quantity
         FROM purchase_items pi
         JOIN purchases p ON p.id = pi.purchase_id
         ${nameFilter}
         ORDER BY p.purchased_on DESC, p.id DESC, pi.id DESC
         LIMIT ?`,
      )
      .all(...(filter ? [filter, n] : [n]));
    const stats = this.shoppingPurchaseStats(m, { today, name: filter }).map((row) => ({
      name: row.name,
      purchase_count: row.purchase_count,
      total_quantity: row.total_quantity,
      first_purchased_on: row.first_purchased_on,
      last_purchased_on: row.last_purchased_on,
      last_quantity: row.last_quantity,
      days_since_last: row.days_since_last,
      avg_quantity_per_day: row.avg_quantity_per_day,
    }));
    return { stats, list };
  }

  shoppingDueCandidates(today, limit = 12) {
    // Simple metric-based candidates (no prediction engine): provide facts for
    // the assistant/UI and prefer items that were bought repeatedly and not
    // recently. The assistant decides what is "due".
    return this.shoppingPurchaseStats(limit * 4, { today })
      .filter((row) => row.purchase_count >= 2)
      .map((row) => {
        const daysSinceFirst = daysBetweenDateStrings(row.first_purchased_on, today);
        const averageIntervalDays =
          row.purchase_count > 1 && daysSinceFirst !== null
            ? Math.round(daysSinceFirst / (row.purchase_count - 1))
            : null;
        return {
          name: row.name,
          count: row.purchase_count,
          totalQuantity: row.total_quantity,
          averageIntervalDays,
          daysSinceLast: row.days_since_last,
          lastPurchasedOn: row.last_purchased_on,
          lastQuantity: row.last_quantity,
          avgQuantityPerDay: row.avg_quantity_per_day,
        };
      })
      .sort((left, right) => {
        const leftScore = (left.daysSinceLast || 0) - (left.averageIntervalDays || 0);
        const rightScore = (right.daysSinceLast || 0) - (right.averageIntervalDays || 0);
        return rightScore - leftScore || right.count - left.count;
      })
      .slice(0, limit);
  }

  listShoppingSnapshots() {
    return this.db
      .prepare(
        `SELECT id, snapshotted_at, actor, source, state_json
         FROM list_snapshots
         ORDER BY id ASC`,
      )
      .all()
      .map((row) => ({
        id: row.id,
        snapshotted_at: row.snapshotted_at,
        actor: row.actor,
        source: row.source,
        state: JSON.parse(row.state_json),
      }));
  }

  getShoppingSnapshot(id) {
    return this.listShoppingSnapshots().find((snapshot) => snapshot.id === id) || null;
  }

  restoreShoppingSnapshot({ id, email }) {
    return this.#tx(() => {
      const snapshot = this.getShoppingSnapshot(id);
      if (!snapshot) return null;

      this.#snapshotShopping(email, 'user');
      this.db.prepare('DELETE FROM list_entries').run();
      const insert = this.db.prepare(
        `INSERT INTO list_entries (id, type, name, quantity, position, checked_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      );
      snapshot.state.forEach((entry, index) => {
        insert.run(
          entry.id ?? null,
          entry.type === 'delimiter' ? 'delimiter' : 'item',
          normalizeName(entry.name) || entry.name,
          this.#normalizeShoppingQuantity(entry.quantity, 1) || 1,
          Number.isFinite(entry.position) ? entry.position : index,
          entry.checked_at ?? null,
        );
      });
      return this.#listShoppingEntriesUnlocked();
    });
  }

  // -------------------------------------------------------------------- todos

  listTodos() {
    return this.db
      .prepare(
        `SELECT id, title, due_date, position, created_by, created_at,
                completed_at, completed_by, reminded_at
         FROM todos
         ORDER BY (completed_at IS NOT NULL) ASC,
                  position ASC,
                  id ASC`,
      )
      .all();
  }

  getTodo(id) {
    return (
      this.db
        .prepare(
          `SELECT id, title, due_date, position, created_by, created_at,
                  completed_at, completed_by, reminded_at
           FROM todos WHERE id = ?`,
        )
        .get(id) || null
    );
  }

  addTodo({ title, dueDate, email }) {
    const { max } = this.db.prepare('SELECT COALESCE(MAX(position), -1) AS max FROM todos').get();
    const result = this.db
      .prepare(
        `INSERT INTO todos (title, due_date, position, created_by, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(title, dueDate || null, Number(max) + 1, normalizeEmail(email), nowIso());
    return this.getTodo(Number(result.lastInsertRowid));
  }

  reorderTodos(ids) {
    const desired = ids.map((id) => Number(id));
    if (new Set(desired).size !== desired.length) return null;

    const existing = new Set(
      this.db
        .prepare('SELECT id FROM todos')
        .all()
        .map((row) => row.id),
    );
    if (!desired.every((id) => existing.has(id))) return null;

    this.#tx(() => {
      const update = this.db.prepare('UPDATE todos SET position = ? WHERE id = ?');
      desired.forEach((id, index) => update.run(index, id));
    });
    return this.listTodos();
  }

  updateTodo({ id, title, dueDate, completed, email, timezone }) {
    return this.#tx(() => {
      const todo = this.getTodo(id);
      if (!todo) return null;

      const fields = [];
      const values = [];
      const now = new Date();
      const stamp = nowIso(now);
      const day = localDate(timezone, now);

      if (title !== undefined) {
        fields.push('title = ?');
        values.push(title);
      }
      if (dueDate !== undefined) {
        fields.push('due_date = ?');
        values.push(dueDate || null);
        if ((todo.due_date || null) !== (dueDate || null)) {
          fields.push('reminded_at = NULL');
          this.db.prepare('DELETE FROM todo_reminders WHERE todo_id = ?').run(id);
        }
      }
      if (completed === true && todo.completed_at === null) {
        fields.push('completed_at = ?', 'completed_by = ?');
        values.push(stamp, normalizeEmail(email));
        this.db
          .prepare(
            `INSERT INTO todo_history (todo_id, title, completed_on, completed_at, completed_by)
             VALUES (?, ?, ?, ?, ?)`,
          )
          .run(id, title !== undefined ? title : todo.title, day, stamp, normalizeEmail(email));
      } else if (completed === false && todo.completed_at !== null) {
        fields.push('completed_at = NULL', 'completed_by = NULL');
        this.db.prepare('DELETE FROM todo_history WHERE todo_id = ?').run(id);
      }

      if (fields.length > 0) {
        this.db
          .prepare(`UPDATE todos SET ${fields.join(', ')} WHERE id = ?`)
          .run(...values, id);
      }
      return this.getTodo(id);
    });
  }

  deleteTodo(id) {
    return this.db.prepare('DELETE FROM todos WHERE id = ?').run(id).changes > 0;
  }

  clearCompletedTodos() {
    return this.db.prepare('DELETE FROM todos WHERE completed_at IS NOT NULL').run().changes;
  }

  listDueReminders(today) {
    return this.db
      .prepare(
        `SELECT id, title, due_date
         FROM todos
         WHERE completed_at IS NULL
           AND due_date IS NOT NULL
           AND due_date <= ?
         ORDER BY due_date ASC, id ASC`,
      )
      .all(today);
  }

  listReminderTargets(todoId) {
    return this.db
      .prepare(
        `SELECT u.email, s.reminder_hour, s.reminder_minute
         FROM users u
         LEFT JOIN user_settings s ON s.email = u.email COLLATE NOCASE
         WHERE NOT EXISTS (
           SELECT 1 FROM todo_reminders r
           WHERE r.todo_id = ? AND r.email = u.email COLLATE NOCASE
         )
         ORDER BY u.email ASC`,
      )
      .all(todoId);
  }

  claimTodoReminderForUser(todoId, email) {
    return (
      this.db
        .prepare(
          `INSERT OR IGNORE INTO todo_reminders (todo_id, email, sent_at)
           VALUES (?, ?, ?)`,
        )
        .run(todoId, normalizeEmail(email), nowIso()).changes > 0
    );
  }

  markTodoReminded(id) {
    this.db
      .prepare('UPDATE todos SET reminded_at = ? WHERE id = ? AND reminded_at IS NULL')
      .run(nowIso(), id);
  }

  todoHistory(limit = 20) {
    return this.db
      .prepare(
        `SELECT id, todo_id, title, completed_on, completed_at, completed_by
         FROM todo_history
         ORDER BY completed_at DESC
         LIMIT ?`,
      )
      .all(limit);
  }

  // -------------------------------------------------------- push subscriptions

  upsertPushSubscription({ endpoint, p256dh, auth, email, userAgent }) {
    this.db
      .prepare(
        `INSERT INTO push_subscriptions
           (endpoint, p256dh, auth, email, user_agent, created_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (endpoint) DO UPDATE SET
           p256dh = excluded.p256dh,
           auth = excluded.auth,
           email = excluded.email,
           user_agent = excluded.user_agent`,
      )
      .run(endpoint, p256dh, auth, normalizeEmail(email), userAgent || null, nowIso());
  }

  listPushSubscriptions() {
    return this.db
      .prepare(
        `SELECT id, endpoint, p256dh, auth, email, user_agent, created_at
         FROM push_subscriptions ORDER BY created_at ASC`,
      )
      .all();
  }

  listPushSubscriptionsForEmail(email) {
    return this.db
      .prepare(
        `SELECT id, endpoint, p256dh, auth, email, user_agent, created_at
         FROM push_subscriptions WHERE email = ? COLLATE NOCASE ORDER BY created_at ASC`,
      )
      .all(normalizeEmail(email));
  }

  deletePushSubscriptionByEndpoint(endpoint, email = null) {
    if (email) {
      return (
        this.db
          .prepare('DELETE FROM push_subscriptions WHERE endpoint = ? AND email = ? COLLATE NOCASE')
          .run(endpoint, normalizeEmail(email)).changes > 0
      );
    }
    return this.db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').run(endpoint).changes > 0;
  }

  deletePushSubscriptionById(id) {
    this.db.prepare('DELETE FROM push_subscriptions WHERE id = ?').run(id);
  }
}

module.exports = { Store, SCHEMA_VERSION };
