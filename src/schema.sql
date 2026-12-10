PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  email      TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name       TEXT,
  is_admin   INTEGER NOT NULL DEFAULT 0 CHECK (is_admin IN (0, 1)),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS user_settings (
  email           TEXT PRIMARY KEY COLLATE NOCASE,
  reminder_hour   INTEGER NOT NULL CHECK (reminder_hour BETWEEN 0 AND 23),
  reminder_minute INTEGER NOT NULL DEFAULT 0 CHECK (reminder_minute BETWEEN 0 AND 59),
  updated_at      TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS login_tokens (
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
CREATE INDEX IF NOT EXISTS login_tokens_email_idx ON login_tokens (email);
CREATE INDEX IF NOT EXISTS login_tokens_expiry_idx ON login_tokens (expires_at);

CREATE TABLE IF NOT EXISTS login_confirmations (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  login_token_id  INTEGER NOT NULL REFERENCES login_tokens (id) ON DELETE CASCADE,
  code_hash       TEXT NOT NULL UNIQUE,
  created_at      TEXT NOT NULL,
  expires_at      TEXT NOT NULL,
  used_at         TEXT
);
CREATE INDEX IF NOT EXISTS login_confirmations_token_idx
  ON login_confirmations (login_token_id);

CREATE TABLE IF NOT EXISTS list_entries (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  type       TEXT NOT NULL DEFAULT 'item' CHECK (type IN ('item', 'delimiter')),
  name       TEXT NOT NULL,
  quantity   INTEGER NOT NULL DEFAULT 1 CHECK (quantity >= 1),
  position   REAL NOT NULL,
  checked_at TEXT,
  client_id  TEXT
);
CREATE INDEX IF NOT EXISTS list_entries_position_idx ON list_entries (position, id);

-- Per-user favourites. The name is a snapshot: renaming or deleting the live
-- entry must not remove the favourite.
CREATE TABLE IF NOT EXISTS favorites (
  email      TEXT NOT NULL COLLATE NOCASE,
  name       TEXT NOT NULL COLLATE NOCASE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (email, name)
);
CREATE INDEX IF NOT EXISTS favorites_email_idx ON favorites (email);

CREATE TABLE IF NOT EXISTS purchases (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  purchased_on      TEXT NOT NULL,
  market            TEXT NOT NULL,
  total_price_cents INTEGER
);
CREATE INDEX IF NOT EXISTS purchases_date_idx ON purchases (purchased_on, id);

CREATE TABLE IF NOT EXISTS purchase_items (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  purchase_id INTEGER NOT NULL REFERENCES purchases (id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  quantity    INTEGER NOT NULL DEFAULT 1 CHECK (quantity >= 1),
  price_cents INTEGER
);
CREATE INDEX IF NOT EXISTS purchase_items_purchase_idx ON purchase_items (purchase_id);
CREATE INDEX IF NOT EXISTS purchase_items_name_idx ON purchase_items (name COLLATE NOCASE);

CREATE TABLE IF NOT EXISTS list_snapshots (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  snapshotted_at TEXT NOT NULL,
  actor          TEXT NOT NULL,
  source         TEXT NOT NULL CHECK (source IN ('user', 'ai')),
  state_json     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS list_snapshots_time_idx ON list_snapshots (id);

CREATE TABLE IF NOT EXISTS todos (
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
CREATE INDEX IF NOT EXISTS todos_open_idx ON todos (completed_at, due_date);
CREATE INDEX IF NOT EXISTS todos_reminder_idx ON todos (due_date, reminded_at);

CREATE TABLE IF NOT EXISTS todo_reminders (
  todo_id INTEGER NOT NULL REFERENCES todos (id) ON DELETE CASCADE,
  email   TEXT NOT NULL COLLATE NOCASE,
  sent_at TEXT NOT NULL,
  PRIMARY KEY (todo_id, email)
);
CREATE INDEX IF NOT EXISTS todo_reminders_email_idx ON todo_reminders (email);

CREATE TABLE IF NOT EXISTS todo_history (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  todo_id      INTEGER REFERENCES todos (id) ON DELETE SET NULL,
  title        TEXT NOT NULL,
  completed_on TEXT NOT NULL,
  completed_at TEXT NOT NULL,
  completed_by TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS todo_history_date_idx ON todo_history (completed_on);

CREATE TABLE IF NOT EXISTS push_subscriptions (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  endpoint   TEXT NOT NULL UNIQUE,
  p256dh     TEXT NOT NULL,
  auth       TEXT NOT NULL,
  email      TEXT NOT NULL COLLATE NOCASE,
  user_agent TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS push_subscriptions_email_idx
  ON push_subscriptions (email);
