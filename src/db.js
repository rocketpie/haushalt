'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const {
  nowIso,
  sha256,
  normalizeEmail,
  localDate,
} = require('./util');

const SCHEMA_VERSION = 2;
const schemaSql = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');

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

    // The schema is idempotent so it can also repair a partially initialised
    // database before a future migration is added.
    this.db.exec(schemaSql);
    this.#ensureColumn('login_tokens', 'user_agent', 'TEXT');
    this.#ensureColumn('login_tokens', 'ip', 'TEXT');

    if (isNew) {
      const { count } = this.db.prepare('SELECT COUNT(*) AS count FROM users').get();
      if (count === 0) {
        this.db
          .prepare('INSERT INTO users (email, is_admin, created_at) VALUES (?, 1, ?)')
          .run(normalizeEmail(adminEmail), now);
        logger.info?.(
          `[db] Neue Datenbank angelegt. Admin freigeschaltet: ${normalizeEmail(adminEmail)}`,
        );
      }
    }

    this.setMeta('schema_version', String(SCHEMA_VERSION));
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

  // ---------------------------------------------------------------- users

  listUsers() {
    return this.db
      .prepare('SELECT id, email, is_admin, created_at FROM users ORDER BY is_admin DESC, email ASC')
      .all()
      .map((row) => ({ ...row, is_admin: Boolean(row.is_admin) }));
  }

  getUserById(id) {
    const row = this.db
      .prepare('SELECT id, email, is_admin, created_at FROM users WHERE id = ?')
      .get(id);
    return row ? { ...row, is_admin: Boolean(row.is_admin) } : null;
  }

  findUserByEmail(email) {
    const row = this.db
      .prepare('SELECT id, email, is_admin, created_at FROM users WHERE email = ? COLLATE NOCASE')
      .get(normalizeEmail(email));
    return row ? { ...row, is_admin: Boolean(row.is_admin) } : null;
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
        `SELECT t.id, t.email, t.created_at, t.expires_at, t.user_agent
         FROM login_tokens t
         JOIN users u ON u.email = t.email COLLATE NOCASE
         WHERE t.status = 'pending'
           AND t.expires_at > ?
         ORDER BY t.created_at DESC`,
      )
      .all(now);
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

  listShoppingItems() {
    return this.db
      .prepare(
        `SELECT id, name, created_by, created_at, purchased_at, purchased_by, purchased_on
         FROM shopping_items
         ORDER BY (purchased_at IS NOT NULL) ASC, created_at DESC`,
      )
      .all();
  }

  getShoppingItem(id) {
    return (
      this.db
        .prepare(
          `SELECT id, name, created_by, created_at, purchased_at, purchased_by, purchased_on
           FROM shopping_items WHERE id = ?`,
        )
        .get(id) || null
    );
  }

  findActiveShoppingItemByName(name) {
    return (
      this.db
        .prepare(
          `SELECT id, name, created_by, created_at, purchased_at, purchased_by, purchased_on
           FROM shopping_items
           WHERE purchased_at IS NULL AND name = ? COLLATE NOCASE
           LIMIT 1`,
        )
        .get(String(name)) || null
    );
  }

  addShoppingItem({ name, email }) {
    const existing = this.findActiveShoppingItemByName(name);
    if (existing) return { item: existing, created: false };

    const result = this.db
      .prepare(
        `INSERT INTO shopping_items (name, created_by, created_at)
         VALUES (?, ?, ?)`,
      )
      .run(name, normalizeEmail(email), nowIso());
    return { item: this.getShoppingItem(Number(result.lastInsertRowid)), created: true };
  }

  setShoppingPurchased({ id, purchased, email, timezone }) {
    return this.#tx(() => {
      const item = this.getShoppingItem(id);
      if (!item) return null;

      if (purchased && item.purchased_at === null) {
        const now = new Date();
        const stamp = nowIso(now);
        const day = localDate(timezone, now);
        this.db
          .prepare(
            `UPDATE shopping_items
             SET purchased_at = ?, purchased_by = ?, purchased_on = ?
             WHERE id = ?`,
          )
          .run(stamp, normalizeEmail(email), day, id);
        this.db
          .prepare(
            `INSERT INTO shopping_history (item_id, name, purchased_on, purchased_at, purchased_by)
             VALUES (?, ?, ?, ?, ?)`,
          )
          .run(id, item.name, day, stamp, normalizeEmail(email));
      } else if (!purchased && item.purchased_at !== null) {
        this.db
          .prepare(
            `UPDATE shopping_items
             SET purchased_at = NULL, purchased_by = NULL, purchased_on = NULL
             WHERE id = ?`,
          )
          .run(id);
        // Remove the event for the current purchase cycle. Older history rows
        // have item_id = NULL after a cleanup and are kept for analytics.
        this.db.prepare('DELETE FROM shopping_history WHERE item_id = ?').run(id);
      }

      return this.getShoppingItem(id);
    });
  }

  deleteShoppingItem(id) {
    return this.db.prepare('DELETE FROM shopping_items WHERE id = ?').run(id).changes > 0;
  }

  clearPurchasedShoppingItems() {
    return this.db
      .prepare('DELETE FROM shopping_items WHERE purchased_at IS NOT NULL')
      .run().changes;
  }

  shoppingHistory(limit = 20) {
    return this.db
      .prepare(
        `SELECT id, item_id, name, purchased_on, purchased_at, purchased_by
         FROM shopping_history
         ORDER BY purchased_at DESC
         LIMIT ?`,
      )
      .all(limit);
  }

  shoppingSuggestions(limit = 100) {
    return this.db
      .prepare(
        `SELECT name
         FROM shopping_history
         GROUP BY name COLLATE NOCASE
         ORDER BY MAX(purchased_at) DESC
         LIMIT ?`,
      )
      .all(limit)
      .map((row) => row.name);
  }

  shoppingPurchaseStats(limit = 200) {
    return this.db
      .prepare(
        `SELECT name,
                COUNT(*) AS count,
                MAX(purchased_on) AS last_purchased_on,
                MAX(purchased_at) AS last_purchased_at
         FROM shopping_history
         GROUP BY name COLLATE NOCASE
         ORDER BY count DESC, last_purchased_at DESC
         LIMIT ?`,
      )
      .all(limit);
  }

  // -------------------------------------------------------------------- todos

  listTodos() {
    return this.db
      .prepare(
        `SELECT id, title, due_date, created_by, created_at,
                completed_at, completed_by, reminded_at
         FROM todos
         ORDER BY (completed_at IS NOT NULL) ASC,
                  (due_date IS NULL) ASC,
                  due_date ASC,
                  created_at DESC`,
      )
      .all();
  }

  getTodo(id) {
    return (
      this.db
        .prepare(
          `SELECT id, title, due_date, created_by, created_at,
                  completed_at, completed_by, reminded_at
           FROM todos WHERE id = ?`,
        )
        .get(id) || null
    );
  }

  addTodo({ title, dueDate, email }) {
    const result = this.db
      .prepare(
        `INSERT INTO todos (title, due_date, created_by, created_at)
         VALUES (?, ?, ?, ?)`,
      )
      .run(title, dueDate || null, normalizeEmail(email), nowIso());
    return this.getTodo(Number(result.lastInsertRowid));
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
