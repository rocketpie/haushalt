'use strict';

const fs = require('node:fs');
const path = require('node:path');

const { buildConfig } = require('./config');
const { Store } = require('./db');
const { createMailer } = require('./mailer');
const { createPushService } = require('./push');
const { createReminderService } = require('./reminders');
const { createApp } = require('./app');

const envFile = path.join(__dirname, '..', '.env');
if (fs.existsSync(envFile)) {
  try {
    process.loadEnvFile(envFile);
  } catch (error) {
    console.warn(`[env] .env konnte nicht gelesen werden: ${error.message}`);
  }
}

const config = buildConfig(process.env);
const logger = {
  info: (message) => console.log(`${new Date().toISOString()} ${message}`),
  warn: (message) => console.warn(`${new Date().toISOString()} ${message}`),
  error: (message) => console.error(`${new Date().toISOString()} ${message}`),
};

const store = new Store({
  dbPath: config.dbPath,
  adminEmail: config.adminEmail,
  logger,
});
const mailer = createMailer(config, logger);
const pushService = createPushService({ store, config, logger });
const reminders = createReminderService({ store, pushService, config, logger });
const app = createApp({ store, config, mailer, pushService, logger });

const server = app.listen(config.port, process.env.HOST || '0.0.0.0', () => {
  logger.info(`[http] Haushalt läuft auf http://localhost:${config.port}`);
  logger.info(`[db] SQLite: ${config.dbPath}`);
  logger.info(`[mail] SMTP: ${mailer.configured ? 'konfiguriert' : 'nicht konfiguriert'}`);
});

reminders.start();

const cleanup = setInterval(() => store.cleanupExpired(), 60 * 60_000);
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
