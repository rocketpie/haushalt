-- Frozen schema version 3 with representative data. Compatibility tests create
-- a temporary database from this file and migrate it with the current Store.
-- Do not update this file when the live schema advances; it is the past.

PRAGMA foreign_keys = ON;

CREATE TABLE meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE users (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  email      TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name       TEXT,
  is_admin   INTEGER NOT NULL DEFAULT 0 CHECK (is_admin IN (0, 1)),
  created_at TEXT NOT NULL
);

CREATE TABLE user_settings (
  email           TEXT PRIMARY KEY COLLATE NOCASE,
  reminder_hour   INTEGER NOT NULL CHECK (reminder_hour BETWEEN 0 AND 23),
  reminder_minute INTEGER NOT NULL DEFAULT 0 CHECK (reminder_minute BETWEEN 0 AND 59),
  updated_at      TEXT NOT NULL
);

CREATE TABLE login_tokens (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  token_hash    TEXT NOT NULL UNIQUE,
  email         TEXT NOT NULL COLLATE NOCASE,
  status        TEXT NOT NULL DEFAULT 'pending'
                CHECK (status IN ('pending', 'authorized', 'revoked')),
  created_at    TEXT NOT NULL,
  expires_at    TEXT NOT NULL,
  authorized_at TEXT,
  last_seen_at  TEXT,
  user_agent    TEXT,
  ip            TEXT
);
CREATE INDEX login_tokens_email_idx ON login_tokens (email);
CREATE INDEX login_tokens_expiry_idx ON login_tokens (expires_at);

CREATE TABLE login_confirmations (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  login_token_id  INTEGER NOT NULL REFERENCES login_tokens (id) ON DELETE CASCADE,
  code_hash       TEXT NOT NULL UNIQUE,
  created_at      TEXT NOT NULL,
  expires_at      TEXT NOT NULL,
  used_at         TEXT
);
CREATE INDEX login_confirmations_token_idx
  ON login_confirmations (login_token_id);

CREATE TABLE list_entries (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  type       TEXT NOT NULL DEFAULT 'item' CHECK (type IN ('item', 'delimiter')),
  name       TEXT NOT NULL,
  position   REAL NOT NULL,
  checked_at TEXT
);
CREATE INDEX list_entries_position_idx ON list_entries (position, id);

CREATE TABLE purchases (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  purchased_on      TEXT NOT NULL,
  market            TEXT NOT NULL,
  total_price_cents INTEGER
);
CREATE INDEX purchases_date_idx ON purchases (purchased_on, id);

CREATE TABLE purchase_items (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  purchase_id INTEGER NOT NULL REFERENCES purchases (id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  price_cents INTEGER
);
CREATE INDEX purchase_items_purchase_idx ON purchase_items (purchase_id);
CREATE INDEX purchase_items_name_idx ON purchase_items (name COLLATE NOCASE);

CREATE TABLE list_snapshots (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  snapshotted_at TEXT NOT NULL,
  actor          TEXT NOT NULL,
  source         TEXT NOT NULL CHECK (source IN ('user', 'ai')),
  state_json     TEXT NOT NULL
);
CREATE INDEX list_snapshots_time_idx ON list_snapshots (id);

CREATE TABLE todos (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  title        TEXT NOT NULL,
  due_date     TEXT,
  position     REAL NOT NULL DEFAULT 0,
  created_by   TEXT NOT NULL,
  created_at   TEXT NOT NULL,
  completed_at TEXT,
  completed_by TEXT,
  reminded_at  TEXT
);
CREATE INDEX todos_open_idx ON todos (completed_at, due_date);
CREATE INDEX todos_reminder_idx ON todos (due_date, reminded_at);

CREATE TABLE todo_reminders (
  todo_id INTEGER NOT NULL REFERENCES todos (id) ON DELETE CASCADE,
  email   TEXT NOT NULL COLLATE NOCASE,
  sent_at TEXT NOT NULL,
  PRIMARY KEY (todo_id, email)
);
CREATE INDEX todo_reminders_email_idx ON todo_reminders (email);

CREATE TABLE todo_history (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  todo_id      INTEGER REFERENCES todos (id) ON DELETE SET NULL,
  title        TEXT NOT NULL,
  completed_on TEXT NOT NULL,
  completed_at TEXT NOT NULL,
  completed_by TEXT NOT NULL
);
CREATE INDEX todo_history_date_idx ON todo_history (completed_on);

CREATE TABLE push_subscriptions (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  endpoint   TEXT NOT NULL UNIQUE,
  p256dh     TEXT NOT NULL,
  auth       TEXT NOT NULL,
  email      TEXT NOT NULL COLLATE NOCASE,
  user_agent TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX push_subscriptions_email_idx
  ON push_subscriptions (email);

INSERT INTO meta (key, value) VALUES
  ('schema_version', '3'),
  ('created_at', '2026-11-01T08:00:00.000Z'),
  ('todos_positioned_v3', '1'),
  ('shopping_migrated_v3', '1');

INSERT INTO users (email, name, is_admin, created_at) VALUES
  ('admin@example.com', 'Alice', 1, '2026-11-01T08:00:00.000Z'),
  ('member@example.com', 'Bob', 0, '2026-11-02T09:30:00.000Z');

INSERT INTO user_settings (email, reminder_hour, reminder_minute, updated_at) VALUES
  ('member@example.com', 18, 15, '2026-11-02T09:35:00.000Z');

INSERT INTO login_tokens
  (token_hash, email, status, created_at, expires_at, authorized_at, last_seen_at, user_agent)
VALUES
  ('fixture-session-hash', 'admin@example.com', 'authorized',
   '2026-11-01T08:05:00.000Z', '2027-11-01T08:05:00.000Z',
   '2026-11-01T08:05:00.000Z', '2026-11-30T19:00:00.000Z', 'Fixture Browser');

INSERT INTO list_entries (type, name, position, checked_at) VALUES
  ('delimiter', 'Obst & Gemüse', 0, NULL),
  ('item', 'Apfel', 1, NULL),
  ('item', 'Milch', 2, '2026-12-01T17:45:00.000Z'),
  ('delimiter', 'Vorrat', 3, NULL),
  ('item', 'Reis', 4, NULL);

INSERT INTO purchases (purchased_on, market, total_price_cents) VALUES
  ('2026-11-20', 'Rewe', 4280),
  ('2026-11-27', 'Edeka', 1935);

INSERT INTO purchase_items (purchase_id, name, price_cents) VALUES
  (1, 'Hafermilch', NULL),
  (1, 'Brot', NULL),
  (2, 'Eier', NULL);

INSERT INTO todos
  (title, due_date, position, created_by, created_at, completed_at, completed_by, reminded_at)
VALUES
  ('Regal aufhängen', '2026-12-20', 0, 'admin@example.com',
   '2026-11-25T10:00:00.000Z', NULL, NULL, NULL),
  ('Filter wechseln', '2026-11-30', 1, 'member@example.com',
   '2026-11-20T10:00:00.000Z', NULL, NULL, NULL),
  ('Altpapier', NULL, 2, 'admin@example.com',
   '2026-11-10T10:00:00.000Z', '2026-11-11T08:00:00.000Z', 'admin@example.com', NULL);

INSERT INTO todo_history
  (todo_id, title, completed_on, completed_at, completed_by)
VALUES
  (3, 'Altpapier', '2026-11-11', '2026-11-11T08:00:00.000Z', 'admin@example.com');

INSERT INTO push_subscriptions
  (endpoint, p256dh, auth, email, user_agent, created_at)
VALUES
  ('https://push.example.org/fixture-1', 'fixture-p256dh', 'fixture-auth',
   'admin@example.com', 'Fixture Browser', '2026-11-01T08:10:00.000Z');
