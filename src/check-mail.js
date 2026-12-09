'use strict';

const fs = require('node:fs');
const path = require('node:path');

const envFile = path.join(__dirname, '..', '.env');
if (fs.existsSync(envFile)) {
  try {
    process.loadEnvFile(envFile);
  } catch (error) {
    console.warn(`[env] .env konnte nicht gelesen werden: ${error.message}`);
  }
}

const { buildConfig } = require('./config');
const { createMailer } = require('./mailer');

const config = buildConfig(process.env);
const mailer = createMailer(config, console);
const to = process.argv[2] || config.adminEmail;

(async () => {
  if (!to) {
    console.error('Empfänger fehlt. Übergib eine Adresse oder setze ADMIN_EMAIL.');
    process.exit(1);
  }
  if (!mailer.configured) {
    console.error(
      'SMTP ist nicht konfiguriert. Setze SMTP_HOST, SMTP_PORT, SMTP_SECURE, SMTP_USER, SMTP_PASS und MAIL_FROM.',
    );
    process.exit(1);
  }

  const result = await mailer.sendTestEmail({ to, siteUrl: config.baseUrl });
  if (!result.sent) {
    console.error(`Test-E-Mail an ${to} konnte nicht gesendet werden.`);
    process.exit(1);
  }
  console.log(`Test-E-Mail an ${to} gesendet.`);
})();
