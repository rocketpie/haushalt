'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

function readAppVersion() {
  try {
    return fs.readFileSync(path.join(ROOT, 'ci', 'version.txt'), 'utf8').trim() || 'dev';
  } catch {
    return 'dev';
  }
}

function envString(env, name, fallback = '') {
  const value = env[name];
  return value === undefined || value === null ? fallback : String(value).trim();
}

function envRaw(env, name, fallback = '') {
  const value = env[name];
  return value === undefined || value === null ? fallback : String(value);
}

function envInt(env, name, fallback) {
  const raw = envString(env, name, '');
  if (!raw) return fallback;
  const value = Number.parseInt(raw, 10);
  return Number.isFinite(value) ? value : fallback;
}

function envBool(env, name, fallback = false) {
  const raw = envString(env, name, '').toLowerCase();
  if (!raw) return fallback;
  return ['1', 'true', 'yes', 'on'].includes(raw);
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function resolveFromRoot(value) {
  return path.isAbsolute(value) ? value : path.resolve(ROOT, value);
}

function buildConfig(env = process.env) {
  const nodeEnv = envString(env, 'NODE_ENV', 'development');
  const isProduction = nodeEnv === 'production';

  const dataDir = resolveFromRoot(envString(env, 'DATA_DIR', 'data'));
  const dbPath = envString(env, 'DB_PATH', '')
    ? resolveFromRoot(envString(env, 'DB_PATH'))
    : path.join(dataDir, 'haushalt.sqlite');

  const baseUrl = envString(env, 'BASE_URL', '').replace(/\/+$/, '');
  const smtpPort = envInt(env, 'SMTP_PORT', 587);
  const smtpSecure = envBool(env, 'SMTP_SECURE', smtpPort === 465);
  const adminEmail = envString(env, 'ADMIN_EMAIL', '').toLowerCase();
  const mailFrom = envString(
    env,
    'MAIL_FROM',
    adminEmail ? `Haushalt <${adminEmail}>` : 'Haushalt <noreply@example.com>',
  );
  const smtpPassB64 = envString(env, 'SMTP_PASS_B64', '');
  const smtpPass = smtpPassB64
    ? Buffer.from(smtpPassB64, 'base64').toString('utf8')
    : envRaw(env, 'SMTP_PASS', '');

  const trustProxyRaw = envString(env, 'TRUST_PROXY', '');
  const trustProxy = trustProxyRaw
    ? (/^\d+$/.test(trustProxyRaw) ? Number.parseInt(trustProxyRaw, 10) : envBool(env, 'TRUST_PROXY', false))
    : isProduction;

  const cookieSecure = envString(env, 'COOKIE_SECURE', '')
    ? envBool(env, 'COOKIE_SECURE', false)
    : isProduction || baseUrl.startsWith('https://');

  const assistantProvider = envString(env, 'ASSISTANT_PROVIDER', 'mock').toLowerCase();

  return {
    root: ROOT,
    env: nodeEnv,
    isProduction,
    version: readAppVersion(),
    deployRevision: envString(env, 'DEPLOY_REVISION', ''),
    port: envInt(env, 'PORT', 3000),
    dataDir,
    dbPath,
    baseUrl,
    trustProxy,
    cookieSecure,
    cookieName: 'haushalt_session',
    adminEmail,
    timezone: envString(env, 'HOUSEHOLD_TIMEZONE', 'Europe/Berlin'),
    reminderHour: clamp(envInt(env, 'REMINDER_HOUR', 8), 0, 23),
    loginTtlMinutes: clamp(envInt(env, 'LOGIN_TTL_MINUTES', 15), 1, 120),
    sessionDays: clamp(envInt(env, 'SESSION_DAYS', 365), 1, 365),
    logMagicLink: envBool(env, 'LOG_MAGIC_LINK', !isProduction),
    exposeMagicLink: envBool(env, 'EXPOSE_MAGIC_LINK', !isProduction),
    assistant: {
      provider: ['mock', 'openai', 'none'].includes(assistantProvider)
        ? assistantProvider
        : 'none',
      baseUrl: envString(env, 'ASSISTANT_BASE_URL', 'https://opencode.ai/inference/go').replace(
        /\/+$/,
        '',
      ),
      apiKey: envRaw(env, 'ASSISTANT_API_KEY', ''),
      model: envString(env, 'ASSISTANT_MODEL', 'gpt-6-luna'),
      timeoutMs: clamp(envInt(env, 'ASSISTANT_TIMEOUT_MS', 15_000), 1_000, 60_000),
    },
    vapid: {
      subject: envString(
        env,
        'VAPID_SUBJECT',
        adminEmail ? `mailto:${adminEmail}` : 'mailto:noreply@example.com',
      ),
      publicKey: envString(env, 'VAPID_PUBLIC_KEY', ''),
      privateKey: envString(env, 'VAPID_PRIVATE_KEY', ''),
    },
    mail: {
      host: envString(env, 'SMTP_HOST', ''),
      port: smtpPort,
      secure: smtpSecure,
      user: envString(env, 'SMTP_USER', ''),
      // Passwords may legitimately start or end with whitespace. SMTP_PASS_B64
      // is the deploy-friendly form (base64 avoids env-file quoting issues).
      pass: smtpPass,
      from: mailFrom,
    },
  };
}

module.exports = { buildConfig, ROOT, readAppVersion };
