'use strict';

const fs = require('node:fs');
const path = require('node:path');

const { buildConfig } = require('./config');
const { Store } = require('./db');
const { createMailer } = require('./mailer');
const { createPushService } = require('./push');
const { createReminderService } = require('./reminders');
const { createApp } = require('./app');
const { createLogStore, createLogger } = require('./logging');
const { applySeedIfNeeded } = require('./seed');

const envFile = path.join(__dirname, '..', '.env');
if (fs.existsSync(envFile)) {
  try {
    process.loadEnvFile(envFile);
  } catch (error) {
    console.warn(`[env] .env konnte nicht gelesen werden: ${error.message}`);
  }
}

const config = buildConfig(process.env);
const logStore = createLogStore({ dataDir: config.dataDir });
const logger = createLogger({ logStore });

const seedPath = path.join(__dirname, 'seed.sql');
const databaseExisted = fs.existsSync(config.dbPath);
const store = new Store({
  dbPath: config.dbPath,
  adminEmail: config.adminEmail,
  logger,
});

if (fs.existsSync(seedPath)) {
  if (config.isProduction && config.deployRevision) {
    try {
      applySeedIfNeeded({
        db: store.db,
        dataDir: config.dataDir,
        deployRevision: config.deployRevision,
        seedPath,
        databaseExisted,
        logger,
      });
    } catch (error) {
      logger.error(`[db] Seed konnte nicht angewendet werden: ${error?.stack || error}`);
      store.close();
      process.exit(1);
    }
  } else {
    logger.warn(
      '[db] src/seed.sql gefunden, aber kein Produktions-Deploy; Seed wird ignoriert.',
    );
  }
}

const mailer = createMailer(config, logger);
const pushService = createPushService({ store, config, logger });
const reminders = createReminderService({ store, pushService, config, logger });
const app = createApp({ store, config, mailer, pushService, logStore, logger });

const server = app.listen(config.port, process.env.HOST || '0.0.0.0', () => {
  logger.info(`[http] Haushalt läuft auf http://localhost:${config.port}`);
  logger.info(`[db] SQLite: ${config.dbPath}`);
  logger.info(`[mail] SMTP: ${mailer.configured ? 'konfiguriert' : 'nicht konfiguriert'}`);
});

reminders.start();
logStore.cleanup();

const cleanup = setInterval(() => {
  store.cleanupExpired();
  logStore.cleanup();
}, 60 * 60_000);
cleanup.unref?.();

let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info(`[app] ${signal} empfangen, beende …`);
  reminders.stop();
  clearInterval(cleanup);
  server.close(() => {
    store.close();
    process.exit(0);
  });
  setTimeout(() => {
    store.close();
    process.exit(0);
  }, 5_000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('unhandledRejection', (error) => {
  logger.error(`[app] Unhandled rejection: ${error?.stack || error}`);
});

module.exports = { app, server, store, config };
