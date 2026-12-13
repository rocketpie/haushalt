'use strict';

const fs = require('node:fs');
const path = require('node:path');

const MARKER_FILE = '.seed-applied';
const BACKUP_DIRECTORY = 'backups';

function readSeed(seedPath) {
  try {
    const sql = fs.readFileSync(seedPath, 'utf8');
    return sql.trim() ? sql : null;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

function readMarker(markerPath) {
  try {
    return fs.readFileSync(markerPath, 'utf8').trim() || null;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

function writeMarker(markerPath, deployRevision) {
  const temporaryPath = `${markerPath}.tmp`;
  fs.writeFileSync(temporaryPath, `${deployRevision}\n`, { mode: 0o600 });
  fs.renameSync(temporaryPath, markerPath);
}

function createBackupPath(dataDir) {
  const directory = path.join(dataDir, BACKUP_DIRECTORY);
  fs.mkdirSync(directory, { recursive: true });

  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  let targetPath = path.join(directory, `pre-seed-${timestamp}.sqlite`);
  let collision = 1;
  while (fs.existsSync(targetPath)) {
    targetPath = path.join(directory, `pre-seed-${timestamp}-${collision}.sqlite`);
    collision += 1;
  }
  return targetPath;
}

function applySeedIfNeeded({
  db,
  dataDir,
  deployRevision,
  seedPath,
  databaseExisted = true,
  logger = console,
}) {
  if (!deployRevision) {
    return { applied: false, reason: 'no deploy revision' };
  }

  const seedSql = readSeed(seedPath);
  if (!seedSql) {
    return { applied: false, reason: 'no seed' };
  }

  const markerPath = path.join(dataDir, MARKER_FILE);
  const appliedRevision = readMarker(markerPath);
  // A matching marker prevents container restarts from restoring the seed
  // again. A missing database ignores the marker: the old seed was already
  // applied, but the data it applies to is gone.
  if (databaseExisted && appliedRevision === deployRevision) {
    logger.info?.(`[db] Seed für Revision ${deployRevision} bereits angewendet.`);
    return { applied: false, reason: 'already applied' };
  }

  const backupPath = createBackupPath(dataDir);
  // VACUUM INTO writes a consistent copy without needing a second process or
  // an app shutdown. The backup is created before the seed touches any row.
  db.prepare('VACUUM INTO ?').run(backupPath);
  logger.info?.(`[db] Sicherung vor Seed: ${backupPath}`);

  db.exec('PRAGMA foreign_keys = OFF');
  try {
    db.exec('BEGIN IMMEDIATE');
    db.exec(seedSql);
    const foreignKeyProblems = db.prepare('PRAGMA foreign_key_check').all();
    if (foreignKeyProblems.length > 0) {
      throw new Error(
        `seed violates ${foreignKeyProblems.length} foreign key constraint(s)`,
      );
    }
    db.exec('COMMIT');
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // The original error is more useful than a failed rollback.
    }
    throw error;
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }

  // The marker lives next to the database instead of in it: a snapshot that is
  // restored later must not carry a marker for the very seed it represents.
  try {
    writeMarker(markerPath, deployRevision);
  } catch (error) {
    throw new Error(`seed applied but marker could not be written: ${error.message}`);
  }

  logger.info?.(`[db] Seed für Revision ${deployRevision} angewendet.`);
  return { applied: true, backupPath };
}

module.exports = { applySeedIfNeeded };
