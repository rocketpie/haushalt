'use strict';

const nodemailer = require('nodemailer');

function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

function siteNameFromUrl(value) {
  try {
    return new URL(value).host;
  } catch {
    return 'Haushalt';
  }
}

function createMailer(config, logger = console) {
  const { mail } = config;
  const configured = Boolean(mail.host);
  let transport = null;

  if (configured) {
    transport = nodemailer.createTransport({
      host: mail.host,
      port: mail.port,
      secure: mail.secure,
      auth: mail.user ? { user: mail.user, pass: mail.pass } : undefined,
    });
  } else {
    logger.warn?.(
      config.logMagicLink
        ? '[mail] Kein SMTP konfiguriert (SMTP_HOST). Anmelde-Links werden nur im Log ausgegeben.'
        : '[mail] Kein SMTP konfiguriert (SMTP_HOST). E-Mail-Anmeldung ist deaktiviert.',
    );
  }

  async function sendLoginEmail({ to, url, expiresMinutes }) {
    const siteHost = siteNameFromUrl(url);
    const subject = 'Dein Anmelde-Link für Haushalt';
    const text = [
      'Hallo,',
      '',
      `hier ist dein Anmelde-Link für ${siteHost}:`,
      '',
      url,
      '',
      `Der Link ist ${expiresMinutes} Minuten gültig und kann nur einmal verwendet werden.`,
      'Wenn du diesen Link nicht angefordert hast, kannst du diese E-Mail ignorieren.',
      '',
      'Viele Grüße',
      'Haushalt',
    ].join('\n');

    const html = `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; background:#f6f3ea; padding:32px 16px;">
        <div style="max-width:520px; margin:0 auto; background:#fffdf8; border-radius:18px; padding:32px; color:#1f2a24;">
          <p style="margin:0 0 8px; font-size:13px; letter-spacing:.08em; text-transform:uppercase; color:#6b756e;">Haushalt</p>
          <h1 style="margin:0 0 16px; font-size:24px;">Dein Anmelde-Link</h1>
          <p style="margin:0 0 24px; line-height:1.6; color:#44504a;">
            Klicke auf den Button, um dich bei <strong>${escapeHtml(siteHost)}</strong> anzumelden.
          </p>
          <p style="margin:0 0 24px;">
            <a href="${escapeHtml(url)}" style="display:inline-block; background:#2f6b4f; color:#fff; text-decoration:none; padding:13px 22px; border-radius:10px; font-weight:600;">
              Jetzt anmelden
            </a>
          </p>
          <p style="margin:0 0 8px; font-size:13px; color:#6b756e; line-height:1.6;">
            Der Link ist ${expiresMinutes} Minuten gültig. Falls der Button nicht funktioniert,
            kopiere diese Adresse in deinen Browser:
          </p>
          <p style="margin:0; font-size:12px; color:#6b756e; word-break:break-all;">${escapeHtml(url)}</p>
          <hr style="border:none; border-top:1px solid #e6e0d2; margin:24px 0;">
          <p style="margin:0; font-size:12px; color:#8a938c; line-height:1.6;">
            Du hast diesen Link nicht angefordert? Dann ignoriere diese E-Mail einfach.
          </p>
        </div>
      </div>
    `;

    if (!transport) {
      if (config.logMagicLink) {
        logger.info?.(`[mail] Magic link für ${to}: ${url}`);
      }
      return { sent: false, configured: false };
    }

    try {
      await transport.sendMail({
        from: mail.from,
        to,
        subject,
        text,
        html,
      });
      logger.info?.(`[mail] Anmelde-Link an ${to} gesendet.`);
      return { sent: true, configured: true };
    } catch (error) {
      logger.error?.(`[mail] Versand an ${to} fehlgeschlagen: ${error.message}`);
      if (config.logMagicLink) {
        logger.info?.(`[mail] Magic link für ${to}: ${url}`);
      }
      return { sent: false, configured: true, error: error.message };
    }
  }

  async function sendTestEmail({ to, siteUrl = '' }) {
    if (!transport) {
      logger.error?.('[mail] Kein SMTP-Transport konfiguriert.');
      return { sent: false, configured: false };
    }

    const siteHost = siteNameFromUrl(siteUrl || config.baseUrl);
    const subject = 'Haushalt · Test-E-Mail';
    const text = [
      'Hallo,',
      '',
      `wenn du diese E-Mail siehst, funktioniert der SMTP-Versand für ${siteHost}.`,
      '',
      'Viele Grüße',
      'Haushalt',
    ].join('\n');
    const html = `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; background:#f6f3ea; padding:32px 16px;">
        <div style="max-width:520px; margin:0 auto; background:#fffdf8; border-radius:18px; padding:32px; color:#1f2a24;">
          <p style="margin:0 0 8px; font-size:13px; letter-spacing:.08em; text-transform:uppercase; color:#6b756e;">Haushalt</p>
          <h1 style="margin:0 0 16px; font-size:24px;">SMTP funktioniert</h1>
          <p style="margin:0; line-height:1.6; color:#44504a;">
            Diese Test-E-Mail wurde von <strong>${escapeHtml(siteHost)}</strong> versendet.
            Anmelde-Links können jetzt zugestellt werden.
          </p>
        </div>
      </div>
    `;

    try {
      await transport.sendMail({
        from: mail.from,
        to,
        subject,
        text,
        html,
      });
      logger.info?.(`[mail] Test-E-Mail an ${to} gesendet.`);
      return { sent: true, configured: true };
    } catch (error) {
      logger.error?.(`[mail] Test-E-Mail an ${to} fehlgeschlagen: ${error.message}`);
      return { sent: false, configured: true, error: error.message };
    }
  }

  return { configured, sendLoginEmail, sendTestEmail, transport };
}

module.exports = { createMailer };
