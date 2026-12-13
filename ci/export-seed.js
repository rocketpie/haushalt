'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync, backup } = require('node:sqlite');

const { Store } = require('../src/db');
const { sha256 } = require('../src/util');

const ROOT = path.resolve(__dirname, '..');
const SCHEMA_PATH = path.join(ROOT, 'src', 'schema.sql');
const silentLogger = { info() {}, warn() {}, error() {} };

function quoteIdentifier(name) {
  return `"${String(name).replace(/"/g, '""')}"`;
}

function quoteString(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

function formatSqlValue(value) {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'string') return quoteString(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new Error(`cannot export non-finite SQLite number: ${value}`);
    }
    return String(value);
  }
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'boolean') return value ? '1' : '0';
  if (value instanceof Uint8Array) return `X'${Buffer.from(value).toString('hex')}'`;
  throw new Error(`cannot export unsupported SQLite value type: ${typeof value}`);
}

function readSchemaTables(database) {
  return database
    .prepare(
      `SELECT name FROM sqlite_master
       WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
       ORDER BY name`,
    )
    .all()
    .map((row) => row.name);
}

function readSchema() {
  const database = new DatabaseSync(':memory:');
  try {
    database.exec(fs.readFileSync(SCHEMA_PATH, 'utf8'));
    return readSchemaTables(database).map((name) => ({
      name,
      columns: database
        .prepare(`PRAGMA table_info(${quoteIdentifier(name)})`)
        .all()
        .map((column) => column.name),
    }));
  } finally {
    database.close();
  }
}

async function copyDatabase(sourcePath, targetPath) {
  const source = new DatabaseSync(sourcePath, { readOnly: true });
  try {
    const integrity = source
      .prepare('PRAGMA integrity_check')
      .all()
      .map((row) => row.integrity_check);
    if (integrity.length !== 1 || integrity[0] !== 'ok') {
      throw new Error(`integrity_check failed: ${integrity.join(', ')}`);
    }
    // The backup API includes pages that are still in the WAL, so a production
    // snapshot is consistent even if it was copied while the app was running.
    await backup(source, targetPath);
  } finally {
    source.close();
  }
}

function assertSeedHasUsers(database) {
  const usersTable = database
    .prepare(
      `SELECT 1 AS found FROM sqlite_master
       WHERE type = 'table' AND name = 'users'`,
    )
    .get();
  if (!usersTable) {
    throw new Error('source database has no users table; refusing to export a seed');
  }
  const { count } = database.prepare('SELECT COUNT(*) AS count FROM users').get();
  if (count === 0) {
    throw new Error('source database contains no users; refusing to export an empty seed');
  }
}

function dumpDatabase(database, tables) {
  const lines = [];
  const hasSequence = database
    .prepare(
      `SELECT 1 AS found FROM sqlite_master
       WHERE type = 'table' AND name = 'sqlite_sequence'`,
    )
    .get();
  if (hasSequence) lines.push('DELETE FROM sqlite_sequence;');

  for (const table of tables) {
    const exists = database
      .prepare(
        `SELECT 1 AS found FROM sqlite_master
         WHERE type = 'table' AND name = ?`,
      )
      .get(table.name);
    if (!exists) {
      throw new Error(`source database is missing table ${table.name}`);
    }

    const sourceColumns = new Set(
      database
        .prepare(`PRAGMA table_info(${quoteIdentifier(table.name)})`)
        .all()
        .map((column) => column.name),
    );
    for (const column of table.columns) {
      if (!sourceColumns.has(column)) {
        throw new Error(`source table ${table.name} is missing column ${column}`);
      }
    }

    const columnList = table.columns.map(quoteIdentifier).join(', ');
    lines.push(`DELETE FROM ${quoteIdentifier(table.name)};`);
    const rows = database
      .prepare(`SELECT ${columnList} FROM ${quoteIdentifier(table.name)} ORDER BY rowid`)
      .all();
    for (const row of rows) {
      const values = table.columns.map((column) => formatSqlValue(row[column])).join(', ');
      lines.push(
        `INSERT INTO ${quoteIdentifier(table.name)} (${columnList}) VALUES (${values});`,
      );
    }
  }

  return `${lines.join('\n')}\n`;
}

async function exportSeed({ sourcePath, targetPath }) {
  if (!fs.existsSync(sourcePath)) {
    throw new Error(`source database not found: ${sourcePath}`);
  }

  const temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'haushalt-seed-'));
  const workingPath = path.join(temporaryDirectory, 'source.sqlite');
  try {
    await copyDatabase(sourcePath, workingPath);
    const check = new DatabaseSync(workingPath, { readOnly: true });
    try {
      assertSeedHasUsers(check);
    } finally {
      check.close();
    }

    const store = new Store({
      dbPath: workingPath,
      adminEmail: 'seed@example.invalid',
      logger: silentLogger,
    });
    try {
      // Opening the copy through Store runs the normal migrations, so the seed
      // matches the schema of the code that will apply it.
      const tables = readSchema();
      const seedSql = dumpDatabase(store.db, tables);
      const sourceHash = sha256(fs.readFileSync(sourcePath));
      const header = [
        '-- Generated by ci/export-seed.js. Do not edit.',
        `-- source-sha256: ${sourceHash}`,
        '',
      ].join('\n');

      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
      fs.writeFileSync(targetPath, header + seedSql, 'utf8');
      return {
        targetPath,
        tables: tables.length,
        bytes: fs.statSync(targetPath).size,
      };
    } finally {
      store.close();
    }
  } finally {
    fs.rmSync(temporaryDirectory, { recursive: true, force: true });
  }
}

async function main() {
  const [sourceArg, targetArg] = process.argv.slice(2);
  if (!sourceArg || !targetArg) {
    console.error('usage: node ci/export-seed.js <source.sqlite> <target.sql>');
    process.exitCode = 2;
    return;
  }

  const result = await exportSeed({
    sourcePath: path.resolve(sourceArg),
    targetPath: path.resolve(targetArg),
  });
  console.log(
    `seed: ${result.targetPath} (${result.tables} tables, ${result.bytes} bytes)`,
  );
}

if (require.main === module) {
  main().catch((error) => {
    console.error(`seed export failed: ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = { exportSeed };
