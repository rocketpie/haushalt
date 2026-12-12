'use strict';

const path = require('node:path');
const express = require('express');

const {
  addDays,
  addMinutes,
  formatTimeString,
  isValidDateString,
  isValidEmail,
  localDate,
  nameKey,
  normalizeEmail,
  normalizeName,
  normalizeQuantity,
  nowIso,
  parseTimeString,
  randomToken,
  sha256,
  truncate,
} = require('./util');
const {
  escapeHtml,
  renderAdmin,
  renderAdminIssues,
  renderAdminSessions,
  renderApp,
  renderChanges,
  renderConfirmError,
  renderForbidden,
  renderLogin,
  renderMessagePage,
  renderPurchases,
  renderSettings,
} = require('./views');
const { AssistantError, createAssistant } = require('./assistant');
const { createLogStore } = require('./logging');

const DAY_MS = 86_400_000;
const MAX_PRICE_CENTS = 100_000_000;

function parsePriceCents(value) {
  if (value === undefined || value === null || value === '') return null;
  const cents = Number(value);
  if (!Number.isInteger(cents) || cents < 0 || cents > MAX_PRICE_CENTS) return undefined;
  return cents;
}

function entryDiffKey(entry) {
  return `${entry.type}:${nameKey(entry.name)}`;
}

function diffShoppingStates(before, after) {
  const beforeByKey = new Map(before.map((entry) => [entryDiffKey(entry), entry]));
  const afterByKey = new Map(after.map((entry) => [entryDiffKey(entry), entry]));

  const added = [];
  const removed = [];
  const sectionsAdded = [];
  const sectionsRemoved = [];
  const checked = [];
  const unchecked = [];
  const quantityChanged = [];

  for (const entry of after) {
    if (!beforeByKey.has(entryDiffKey(entry))) {
      if (entry.type === 'item') added.push(entry.name);
      else sectionsAdded.push(entry.name);
    }
  }
  for (const entry of before) {
    if (!afterByKey.has(entryDiffKey(entry))) {
      if (entry.type === 'item') removed.push(entry.name);
      else sectionsRemoved.push(entry.name);
    }
  }
  for (const entry of after) {
    if (entry.type !== 'item') continue;
    const previous = beforeByKey.get(entryDiffKey(entry));
    if (!previous) continue;
    if (previous.checked_at === null && entry.checked_at !== null) checked.push(entry.name);
    if (previous.checked_at !== null && entry.checked_at === null) unchecked.push(entry.name);
    const beforeQty = Number(previous.quantity) || 1;
    const afterQty = Number(entry.quantity) || 1;
    if (beforeQty !== afterQty) {
      quantityChanged.push(`${entry.name} ${beforeQty}× → ${afterQty}×`);
    }
  }

  const commonKeys = new Set(
    [...beforeByKey.keys()].filter((key) => afterByKey.has(key)),
  );
  const beforeOrder = before
    .map(entryDiffKey)
    .filter((key) => commonKeys.has(key))
    .join('|');
  const afterOrder = after
    .map(entryDiffKey)
    .filter((key) => commonKeys.has(key))
    .join('|');
  const reordered = beforeOrder !== afterOrder;

  const summary = [];
  if (added.length) summary.push(`+ ${added.join(', ')}`);
  if (removed.length) summary.push(`− ${removed.join(', ')}`);
  if (sectionsAdded.length) summary.push(`Abschnitt + ${sectionsAdded.join(', ')}`);
  if (sectionsRemoved.length) summary.push(`Abschnitt − ${sectionsRemoved.join(', ')}`);
  if (checked.length) summary.push(`abgehakt: ${checked.join(', ')}`);
  if (unchecked.length) summary.push(`wieder offen: ${unchecked.join(', ')}`);
  if (quantityChanged.length) summary.push(`Menge: ${quantityChanged.join(', ')}`);
  if (reordered) summary.push('Sortierung angepasst');

  return {
    added,
    removed,
    sectionsAdded,
    sectionsRemoved,
    checked,
    unchecked,
    quantityChanged,
    reordered,
    summary: summary.join('; ') || 'Keine sichtbaren Änderungen',
  };
}

function hasVisibleDiff(diff) {
  return (
    diff.added.length > 0 ||
    diff.removed.length > 0 ||
    diff.sectionsAdded.length > 0 ||
    diff.sectionsRemoved.length > 0 ||
    diff.checked.length > 0 ||
    diff.unchecked.length > 0 ||
    diff.quantityChanged.length > 0 ||
    diff.reordered
  );
}

function buildShoppingChanges(store) {
  const snapshots = store.listShoppingSnapshots();
  const current = store.listShoppingEntries();
  const groups = [];

  snapshots.forEach((snapshot, index) => {
    const after = index + 1 < snapshots.length ? snapshots[index + 1].state : current;
    const diff = diffShoppingStates(snapshot.state, after);
    if (!hasVisibleDiff(diff)) return;

    const last = groups.at(-1);
    if (last && last.actor === snapshot.actor && last.source === snapshot.source) {
      const combined = diffShoppingStates(last.before, after);
      // A restore that exactly undoes the same actor's previous edit should stay
      // a separate step, otherwise redo would disappear from the page.
      if (hasVisibleDiff(combined)) {
        last.lastAt = snapshot.snapshotted_at;
        last.count += 1;
        last.diff = combined;
        return;
      }
    }

    // The before state is kept only while grouping. It makes the restore
    // target explicit: the group restores to the state before its first change.
    groups.push({
      id: snapshot.id,
      actor: snapshot.actor,
      actorName: store.getUserName(snapshot.actor),
      source: snapshot.source,
      at: snapshot.snapshotted_at,
      lastAt: snapshot.snapshotted_at,
      count: 1,
      before: snapshot.state,
      diff,
    });
  });

  return groups.map(({ before, ...group }) => group).reverse();
}

function parseCookies(header) {
  const cookies = {};
  if (!header) return cookies;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    const name = part.slice(0, index).trim();
    if (!name) continue;
    let value = part.slice(index + 1).trim();
    try {
      value = decodeURIComponent(value);
    } catch {
      // Keep the raw value if it is not valid percent encoding.
    }
    cookies[name] = value;
  }
  return cookies;
}

function setSessionCookie(res, config, rawToken) {
  res.cookie(config.cookieName, rawToken, {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.cookieSecure,
    path: '/',
    maxAge: config.sessionDays * DAY_MS,
  });
}

function clearSessionCookie(res, config) {
  res.clearCookie(config.cookieName, {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.cookieSecure,
    path: '/',
  });
}

function publicBaseUrl(req, config) {
  if (config.baseUrl) return config.baseUrl;
  const host = req.get('host');
  return host ? `${req.protocol}://${host}` : `http://localhost:${config.port}`;
}

function safeHost(url) {
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
}

function securityHeaders(config) {
  return (req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader(
      'Permissions-Policy',
      'notifications=(self), geolocation=(), camera=(), microphone=()',
    );
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader(
      'Content-Security-Policy',
      [
        "default-src 'self'",
        "script-src 'self'",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data:",
        "connect-src 'self'",
        "manifest-src 'self'",
        "worker-src 'self'",
        "frame-ancestors 'none'",
        "base-uri 'none'",
        "form-action 'self'",
      ].join('; '),
    );
    if (config.cookieSecure) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
  };
}

function attachSession(store, config) {
  return (req, res, next) => {
    const cookies = parseCookies(req.headers.cookie);
    const rawToken = cookies[config.cookieName];
    req.sessionRawToken = null;
    req.auth = null;

    if (rawToken) {
      const session = store.getSession(rawToken);
      if (session) {
        req.auth = session;
        req.sessionRawToken = rawToken;

        // Keep "last active" useful without writing on every API poll.
        const lastSeen = session.lastSeenAt ? Date.parse(session.lastSeenAt) : 0;
        if (session.status === 'authorized' && Date.now() - lastSeen > 15 * 60_000) {
          store.touchLoginToken(session.id);
          session.lastSeenAt = nowIso();
        }
      } else {
        clearSessionCookie(res, config);
      }
    }
    next();
  };
}

function sameOrigin(config) {
  return (req, res, next) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();

    if (req.get('sec-fetch-site') === 'cross-site') {
      return res.status(403).json({ error: 'Ungültige Anfrage.' });
    }

    const origin = req.get('origin');
    if (!origin) return next();

    let originHost;
    try {
      originHost = new URL(origin).host;
    } catch {
      return res.status(403).json({ error: 'Ungültige Anfrage.' });
    }

    const allowedHosts = new Set();
    if (req.get('host')) allowedHosts.add(req.get('host'));
    if (config.baseUrl) {
      try {
        allowedHosts.add(new URL(config.baseUrl).host);
      } catch {
        // Ignore a malformed BASE_URL here; startup validation is separate.
      }
    }
    if (!allowedHosts.has(originHost)) {
      return res.status(403).json({ error: 'Ungültige Anfrage.' });
    }
    next();
  };
}

function createRateLimiter() {
  const buckets = new Map();

  function hit(key, limit, windowMs) {
    const now = Date.now();
    const bucket = buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      buckets.set(key, { count: 1, resetAt: now + windowMs });
      return { allowed: true, retryAfter: 0 };
    }
    if (bucket.count >= limit) {
      return { allowed: false, retryAfter: Math.ceil((bucket.resetAt - now) / 1000) };
    }
    bucket.count += 1;
    return { allowed: true, retryAfter: 0 };
  }

  const cleanup = setInterval(() => {
    const now = Date.now();
    for (const [key, bucket] of buckets) {
      if (bucket.resetAt <= now) buckets.delete(key);
    }
  }, 10 * 60_000);
  cleanup.unref?.();

  return { hit };
}

function requireApiAuth(req, res, next) {
  if (!req.auth || req.auth.status !== 'authorized') {
    return res.status(401).json({ error: 'Bitte melde dich an.' });
  }
  next();
}

function requireApiAdmin(req, res, next) {
  if (!req.auth || req.auth.status !== 'authorized') {
    return res.status(401).json({ error: 'Bitte melde dich an.' });
  }
  if (!req.auth.isAdmin) {
    return res.status(403).json({ error: 'Nur Admins dürfen das.' });
  }
  next();
}

function createApp({
  store,
  config,
  mailer,
  pushService,
  assistant,
  logStore,
  logger = console,
}) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);

  const issueLogStore = logStore || createLogStore({ dataDir: config.dataDir, logger });
  const limiter = createRateLimiter();
  const assistantService = assistant || createAssistant({ config, store, logger });
  const assistantInfo = {
    enabled: assistantService.enabled,
    provider: assistantService.provider,
  };

  function notifyAdminsAboutRegistration(email) {
    if (!pushService?.sendToEmail) return;
    const payload = {
      title: 'Haushalt · Neue Registrierung',
      body: `${email} möchte sich anmelden. Bestätige die Anfrage in den Sitzungen.`,
      url: '/admin/sessions',
      tag: `registration-${email}`,
    };
    for (const admin of store.listAdmins()) {
      Promise.resolve(pushService.sendToEmail(admin.email, payload)).catch((error) =>
        logger.warn?.(`[push] Registrierungshinweis fehlgeschlagen: ${error.message}`),
      );
    }
  }

  app.use(securityHeaders(config));
  app.use(
    express.static(path.join(config.root, 'public'), {
      etag: true,
      maxAge: config.isProduction ? '1h' : 0,
      setHeaders(res, filePath) {
        if (filePath.endsWith('sw.js') || filePath.endsWith('manifest.webmanifest')) {
          res.setHeader('Cache-Control', 'no-cache');
        }
      },
    }),
  );
  app.use(express.json({ limit: '64kb' }));
  app.use(express.urlencoded({ extended: false, limit: '32kb' }));
  app.use((req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  app.use(attachSession(store, config));
  app.use(sameOrigin(config));

  app.get('/healthz', (req, res) => {
    res.json({
      ok: true,
      time: nowIso(),
      mail: Boolean(mailer.configured),
      revision: config.deployRevision || null,
    });
  });

  // ---------------------------------------------------------------- pages

  function loginPage(req, res) {
    return res.send(
      renderLogin({
        auth: req.auth,
        pendingEmail: req.auth?.status === 'pending' ? req.auth.email : '',
        ttlMinutes: config.loginTtlMinutes,
      }),
    );
  }

  function appPage(view) {
    return (req, res) => {
      if (req.auth?.status !== 'authorized') return res.redirect('/login');
      res.send(
        renderApp({
          auth: req.auth,
          view,
          assistant: assistantInfo,
        }),
      );
    };
  }

  app.get('/', (req, res) => {
    if (req.auth?.status === 'authorized') {
      return res.send(
        renderApp({
          auth: req.auth,
          view: 'shopping',
          assistant: assistantInfo,
        }),
      );
    }
    loginPage(req, res);
  });

  app.get('/einkauf', appPage('shopping'));
  app.get('/todos', appPage('todos'));

  app.get('/einkaeufe', (req, res) => {
    if (req.auth?.status !== 'authorized') return res.redirect('/login');
    res.send(renderPurchases({ auth: req.auth }));
  });

  app.get('/aenderungen', (req, res) => {
    if (req.auth?.status !== 'authorized') return res.redirect('/login');
    res.send(renderChanges({ auth: req.auth }));
  });

  app.get('/einstellungen', (req, res) => {
    if (!req.auth || req.auth.status !== 'authorized') return res.redirect('/login');
    res.send(
      renderSettings({
        auth: req.auth,
        baseUrl: publicBaseUrl(req, config),
        version: config.version,
      }),
    );
  });

  app.get('/login', (req, res) => {
    if (req.auth?.status === 'authorized') return res.redirect('/');
    res.send(
      renderLogin({
        auth: req.auth,
        pendingEmail: req.auth?.status === 'pending' ? req.auth.email : '',
        ttlMinutes: config.loginTtlMinutes,
      }),
    );
  });

  app.post('/logout', (req, res) => {
    if (req.auth) store.deleteLoginToken(req.auth.id);
    clearSessionCookie(res, config);
    res.redirect(303, '/login');
  });

  app.get('/admin/users', (req, res) => {
    if (!req.auth || req.auth.status !== 'authorized') return res.redirect('/login');
    if (!req.auth.isAdmin) return res.status(403).send(renderForbidden());
    res.send(
      renderAdmin({
        auth: req.auth,
        adminEmail: config.adminEmail,
        baseUrl: publicBaseUrl(req, config),
      }),
    );
  });

  app.get('/admin/sessions', (req, res) => {
    if (!req.auth || req.auth.status !== 'authorized') return res.redirect('/login');
    if (!req.auth.isAdmin) return res.status(403).send(renderForbidden());
    res.send(renderAdminSessions({ auth: req.auth }));
  });

  app.get('/admin/issues', (req, res) => {
    if (!req.auth || req.auth.status !== 'authorized') return res.redirect('/login');
    if (!req.auth.isAdmin) return res.status(403).send(renderForbidden());
    res.send(renderAdminIssues({ auth: req.auth }));
  });

  app.get('/benachrichtigungen', (req, res) => {
    if (!req.auth || req.auth.status !== 'authorized') return res.redirect('/login');
    res.redirect(302, '/einstellungen#mitteilungen');
  });

  app.get('/auth/confirm', (req, res) => {
    const code = typeof req.query.c === 'string' ? req.query.c : '';
    if (!code || code.length > 200) {
      return res.status(400).send(renderConfirmError('Der Bestätigungscode fehlt.'));
    }

    const confirmation = store.findConfirmation(sha256(code));
    if (!confirmation) {
      return res.status(400).send(renderConfirmError('Dieser Anmelde-Link ist unbekannt.'));
    }

    const now = new Date();
    const stamp = nowIso(now);
    if (confirmation.confirmation_expires_at <= stamp || confirmation.token_expires_at <= stamp) {
      return res
        .status(400)
        .send(renderConfirmError('Dieser Anmelde-Link ist abgelaufen. Bitte fordere einen neuen an.'));
    }

    const user = store.findUserByEmail(confirmation.token_email);
    if (!user) {
      store.deleteLoginToken(confirmation.token_id);
      return res
        .status(403)
        .send(renderConfirmError('Diese E-Mail-Adresse ist nicht mehr freigeschaltet.'));
    }

    const isSameBrowser = Boolean(req.auth && req.auth.id === confirmation.token_id);

    if (confirmation.used_at) {
      if (isSameBrowser && confirmation.token_status === 'authorized') {
        setSessionCookie(res, config, req.sessionRawToken);
        return res.redirect(303, '/?welcome=1');
      }
      return res.status(409).send(
        renderMessagePage({
          title: 'Link bereits verwendet',
          heading: 'Dieser Link wurde schon verwendet',
          message: `Die Anmeldung wurde bereits bestätigt. Öffne <strong>${escapeHtml(
            safeHost(publicBaseUrl(req, config)) || 'die App',
          )}</strong> in dem Browser, in dem du den Link angefordert hast – dort bist du angemeldet. Falls nicht, fordere einen neuen Link an.`,
          linkHref: '/login',
          linkLabel: 'Neuen Link anfordern',
        }),
      );
    }

    if (confirmation.token_status === 'revoked') {
      return res
        .status(403)
        .send(renderConfirmError('Diese Anmeldung wurde widerrufen. Bitte fordere einen neuen Link an.'));
    }

    store.markConfirmationUsed(confirmation.confirmation_id);
    store.authorizeLoginToken(
      confirmation.token_id,
      nowIso(addDays(now, config.sessionDays)),
    );

    if (isSameBrowser) {
      setSessionCookie(res, config, req.sessionRawToken);
      return res.redirect(303, '/?welcome=1');
    }

    // The token belongs to the browser that requested the link. The browser
    // that opens the e-mail may be a different one; it must not silently
    // receive the session.
    return res.status(200).send(
      renderMessagePage({
        title: 'Bestätigt',
        heading: 'Anmeldung bestätigt',
        message:
          'Der Browser, in dem du den Link angefordert hast, ist jetzt angemeldet. Du kannst zu ihm zurückkehren. Diese Ansicht stammt aus einem anderen Browser.',
        linkHref: '/',
        linkLabel: 'Zu Haushalt',
      }),
    );
  });

  // ------------------------------------------------------------------ auth API

  app.get('/api/auth/status', (req, res) => {
    if (req.auth?.status === 'authorized') {
      return res.json({ status: 'authorized', email: req.auth.email, isAdmin: req.auth.isAdmin });
    }
    if (req.auth?.status === 'pending') {
      return res.json({ status: 'pending', email: req.auth.email });
    }
    res.json({ status: 'none' });
  });

  app.get('/api/session', (req, res) => {
    if (!req.auth || req.auth.status !== 'authorized') {
      return res.status(401).json({ error: 'Nicht angemeldet.' });
    }
    res.json({ email: req.auth.email, isAdmin: req.auth.isAdmin });
  });

  app.post('/api/auth/request', async (req, res) => {
    const email = normalizeEmail(req.body?.email);
    if (!isValidEmail(email)) {
      return res.status(400).json({ error: 'Bitte gib eine gültige E-Mail-Adresse ein.' });
    }

    if (req.auth?.status === 'authorized') {
      return res.json({
        ok: true,
        alreadyAuthenticated: true,
        message: 'Du bist bereits angemeldet.',
      });
    }

    const ip = req.ip || req.socket?.remoteAddress || 'unknown';
    const perEmail = limiter.hit(`email:${ip}:${email}`, 5, 15 * 60_000);
    const perIp = limiter.hit(`ip:${ip}`, 30, 15 * 60_000);
    if (!perEmail.allowed || !perIp.allowed) {
      const retryAfter = Math.max(perEmail.retryAfter, perIp.retryAfter, 60);
      res.setHeader('Retry-After', String(retryAfter));
      return res.status(429).json({
        error: 'Zu viele Anfragen. Bitte warte einen Moment und versuche es dann erneut.',
      });
    }

    const now = new Date();
    const user = store.findUserByEmail(email);
    // Unknown addresses are registration requests that an admin approves. They
    // stay open for a day; a registered address gets the usual short magic link.
    const ttlMinutes = user ? config.loginTtlMinutes : 24 * 60;
    const expiresAt = nowIso(addMinutes(now, ttlMinutes));
    // Count before deleting the browser's previous token, so a retry is not a
    // new registration request and does not ping the admins again.
    const hadOpenRequest = store.countOpenPendingRequests(email) > 0;
    if (req.auth?.status === 'pending') {
      store.deleteLoginToken(req.auth.id);
    }
    const rawToken = randomToken(32);
    const tokenId = store.createLoginToken({
      tokenHash: sha256(rawToken),
      email,
      expiresAt,
      userAgent: req.get('user-agent'),
      ip: req.ip,
    });
    setSessionCookie(res, config, rawToken);

    let devLink = null;
    if (user) {
      const code = randomToken(32);
      store.createConfirmation({
        loginTokenId: tokenId,
        codeHash: sha256(code),
        expiresAt,
      });
      const url = `${publicBaseUrl(req, config)}/auth/confirm?c=${encodeURIComponent(code)}`;
      const delivery = mailer.sendLoginEmail({
        to: user.email,
        url,
        expiresMinutes: config.loginTtlMinutes,
      });
      if (config.exposeMagicLink) {
        await delivery;
        devLink = url;
      } else {
        // Do not make the response timing depend on SMTP latency (and thus on
        // whether the address is whitelisted).
        delivery.catch((error) => logger.error?.(`[mail] ${error.message}`));
      }
    } else if (!hadOpenRequest) {
      notifyAdminsAboutRegistration(email);
    }

    store.cleanupExpired();

    res.json({
      ok: true,
      pending: true,
      message: 'Wenn die Adresse freigeschaltet ist, ist der Anmelde-Link unterwegs.',
      ...(devLink ? { devLink } : {}),
    });
  });

  app.post('/api/auth/logout', (req, res) => {
    if (req.auth) store.deleteLoginToken(req.auth.id);
    clearSessionCookie(res, config);
    res.json({ ok: true });
  });

  // -------------------------------------------------------------- settings API

  function settingsPayload(email) {
    const settings = store.getUserSettings(email);
    const user = store.findUserByEmail(email);
    const hour = settings ? settings.reminder_hour : config.reminderHour;
    const minute = settings ? settings.reminder_minute : 0;
    return {
      email,
      name: user?.name || '',
      reminderTime: formatTimeString(hour, minute),
      defaultReminderTime: formatTimeString(config.reminderHour),
      customReminderTime: Boolean(settings),
      timezone: config.timezone,
    };
  }

  app.get('/api/settings', requireApiAuth, (req, res) => {
    res.json(settingsPayload(req.auth.email));
  });

  app.patch('/api/settings', requireApiAuth, (req, res) => {
    let changed = false;

    if (req.body?.name !== undefined) {
      const name = truncate(normalizeName(req.body.name), 120);
      store.setUserName(req.auth.email, name);
      changed = true;
    }

    if (req.body?.reminder_time !== undefined) {
      const raw = req.body.reminder_time;
      if (raw === null || raw === '') {
        store.deleteUserSettings(req.auth.email);
      } else {
        const time = parseTimeString(raw);
        if (!time) {
          return res.status(400).json({ error: 'Bitte gib eine gültige Uhrzeit an.' });
        }
        store.setUserReminderTime(req.auth.email, time.hour, time.minute);
      }
      changed = true;
    }

    if (!changed) {
      return res.status(400).json({ error: 'Keine Änderungen angegeben.' });
    }
    res.json(settingsPayload(req.auth.email));
  });

  // -------------------------------------------------------------- sessions API

  app.get('/api/sessions', requireApiAuth, (req, res) => {
    res.json({
      sessions: store.listSessionsForEmail(req.auth.email),
      currentSessionId: req.auth.id,
    });
  });

  app.delete('/api/sessions/:id', requireApiAuth, (req, res) => {
    const id = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(id) || id < 1) {
      return res.status(400).json({ error: 'Ungültige Sitzung.' });
    }

    const token = store.getLoginTokenById(id);
    if (!token || normalizeEmail(token.email) !== normalizeEmail(req.auth.email)) {
      return res.status(404).json({ error: 'Sitzung nicht gefunden.' });
    }

    const current = id === req.auth.id;
    store.deleteLoginToken(id);
    if (current) clearSessionCookie(res, config);
    res.json({ ok: true, current });
  });

  // -------------------------------------------------------------- feedback API

  app.post('/api/feedback', requireApiAuth, (req, res) => {
    const limit = limiter.hit(`feedback:${req.auth.email}`, 10, 60_000);
    if (!limit.allowed) {
      res.setHeader('Retry-After', String(limit.retryAfter || 60));
      return res.status(429).json({ error: 'Zu viele Rückmeldungen. Bitte kurz warten.' });
    }

    const text = truncate(req.body?.text, 5_000);
    if (!text) return res.status(400).json({ error: 'Bitte beschreibe das Problem.' });

    const path = truncate(req.body?.path, 500);
    const requestId = truncate(req.body?.request_id, 200) || null;
    const issueId = randomToken(12);

    const event = issueLogStore.appendManual(issueId, {
      level: 'info',
      kind: 'feedback',
      retention: 'manual',
      request_id: requestId,
      email: req.auth.email,
      route: '/api/feedback',
      event: 'feedback',
      message: text,
      data: {
        path: path || null,
        request_id: requestId,
        user_agent: req.get('user-agent') || null,
      },
    });
    if (!event) return res.status(500).json({ error: 'Rückmeldung konnte nicht gespeichert werden.' });

    const copied = requestId ? issueLogStore.copyRollingToManual(requestId, issueId) : 0;
    res.status(201).json({ ok: true, id: issueId, requestId, copied });
  });

  app.put(
    '/api/feedback/:id/screenshot',
    requireApiAuth,
    express.raw({
      type: ['image/png', 'image/jpeg', 'image/webp'],
      limit: '5mb',
    }),
    (req, res) => {
      const issueId = req.params.id;
      if (!issueLogStore.readManual(issueId)) {
        return res.status(404).json({ error: 'Rückmeldung nicht gefunden.' });
      }
      if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
        return res.status(400).json({ error: 'Bitte sende ein Bild (PNG, JPEG oder WebP).' });
      }
      if (!issueLogStore.saveManualScreenshot(issueId, req.body)) {
        return res.status(400).json({ error: 'Ungültiges Bild. Erlaubt sind PNG, JPEG und WebP.' });
      }
      const issue = issueLogStore.readManual(issueId);
      issueLogStore.appendManual(issueId, {
        request_id: issue?.events.find((event) => event.request_id)?.request_id || null,
        level: 'info',
        kind: 'feedback',
        event: 'feedback.screenshot',
        message: 'Screenshot attached.',
        data: { file: `${issueId}.png` },
        screenshot: `${issueId}.png`,
      });
      res.json({ ok: true });
    },
  );

  // -------------------------------------------------------------- assistant API

  app.post('/api/assistant', requireApiAuth, async (req, res) => {
    const requestId = randomToken(12);
    res.setHeader('X-Request-Id', requestId);

    if (!assistantService.enabled) {
      return res
        .status(503)
        .json({ error: 'Der Assistent ist nicht konfiguriert.', requestId });
    }

    const text = truncate(req.body?.text, 500);
    if (!text) {
      return res
        .status(400)
        .json({ error: 'Bitte gib ein, was du hinzufügen möchtest.', requestId });
    }

    const limit = limiter.hit(`assistant:${req.auth.email}`, 20, 60_000);
    if (!limit.allowed) {
      res.setHeader('Retry-After', String(limit.retryAfter || 60));
      return res.status(429).json({ error: 'Zu viele Anfragen. Bitte kurz warten.', requestId });
    }

    const requestLog = issueLogStore.createRequestLog({
      requestId,
      email: req.auth.email,
      route: '/api/assistant',
      page: req.body?.path,
    });
    requestLog.start({ text });

    try {
      const proposal = await assistantService.propose({
        text,
        email: req.auth.email,
        page: req.body?.path,
        log: requestLog,
      });
      // The changes page is the safety net now; the assistant writes directly
      // instead of making every proposal a confirmation dialog.
      const result = assistantService.apply({ plan: proposal, email: req.auth.email });
      const response = { reply: proposal.reply, proposal, ...result };
      requestLog.record({
        kind: 'assistant',
        event: 'assistant.request_completed',
        level: 'info',
        message: 'Assistant request completed.',
        data: {
          request: { text, path: req.body?.path || null },
          response,
        },
      });
      requestLog.flush();
      res.json({ ...response, requestId });
    } catch (error) {
      const status = error instanceof AssistantError ? error.status : 502;
      const message =
        error instanceof AssistantError
          ? error.message
          : 'Der Assistent ist gerade nicht erreichbar.';
      requestLog.record({
        kind: 'assistant_error',
        event: 'assistant.request_error',
        level: 'error',
        message: error?.message || 'unknown error',
        data: {
          status,
          detail: error?.detail || null,
          stack: error?.stack || null,
        },
      });
      requestLog.markFailure(error?.detail || error?.message || 'unknown error');
      requestLog.flush();
      logger.warn?.(`[assistant] ${error?.detail || error?.message || 'unknown error'}`, {
        requestId,
        email: req.auth.email,
        route: '/api/assistant',
      });
      res.status(status).json({ error: message, requestId });
    }
  });

  app.post('/api/shopping/prepare', requireApiAuth, (req, res) => {
    if (!assistantService.enabled) {
      return res.status(503).json({ error: 'Der Assistent ist nicht konfiguriert.' });
    }
    res.json({
      items: assistantService.dueSuggestions(),
      today: localDate(config.timezone),
    });
  });

  app.post('/api/shopping/prepare/apply', requireApiAuth, async (req, res) => {
    const requestId = randomToken(12);
    res.setHeader('X-Request-Id', requestId);

    if (!assistantService.enabled) {
      return res
        .status(503)
        .json({ error: 'Der Assistent ist nicht konfiguriert.', requestId });
    }

    const limit = limiter.hit(`prepare:${req.auth.email}`, 10, 60_000);
    if (!limit.allowed) {
      res.setHeader('Retry-After', String(limit.retryAfter || 60));
      return res.status(429).json({ error: 'Zu viele Anfragen. Bitte kurz warten.', requestId });
    }

    const names = (Array.isArray(req.body?.names) ? req.body.names : [])
      .map((value) => truncate(normalizeName(value), 200))
      .filter(Boolean)
      .slice(0, 100);

    const requestLog = issueLogStore.createRequestLog({
      requestId,
      email: req.auth.email,
      route: '/api/shopping/prepare/apply',
    });
    requestLog.start({ names });

    try {
      const { sections } = await assistantService.organizeForMarket({
        names,
        email: req.auth.email,
        log: requestLog,
      });
      const entries = assistantService.applyMarketLayout({ sections, email: req.auth.email });
      const response = { ok: true, sections, entries };
      requestLog.record({
        kind: 'assistant',
        event: 'assistant.prepare_completed',
        level: 'info',
        message: 'Shopping list prepared.',
        data: { request: { names }, response },
      });
      requestLog.flush();
      res.json({ ...response, requestId });
    } catch (error) {
      const status = error instanceof AssistantError ? error.status : 502;
      const message =
        error instanceof AssistantError
          ? error.message
          : 'Die Einkaufsliste konnte nicht sortiert werden.';
      requestLog.record({
        kind: 'assistant_error',
        event: 'assistant.prepare_error',
        level: 'error',
        message: error?.message || 'unknown error',
        data: {
          status,
          detail: error?.detail || null,
          stack: error?.stack || null,
        },
      });
      requestLog.markFailure(error?.detail || error?.message || 'unknown error');
      requestLog.flush();
      logger.warn?.(`[assistant] prepare: ${error?.detail || error?.message || 'unknown error'}`, {
        requestId,
        email: req.auth.email,
        route: '/api/shopping/prepare/apply',
      });
      res.status(status).json({ error: message, requestId });
    }
  });

  // --------------------------------------------------------------- shopping API

  app.get('/api/shopping', requireApiAuth, (req, res) => {
    res.json({
      entries: store.listShoppingEntries(),
      suggestions: store.shoppingSuggestions(100),
      markets: store.shoppingMarkets(),
      favorites: store.listFavorites(req.auth.email),
      version: store.getListRevision(),
      today: localDate(config.timezone),
    });
  });

  app.post('/api/shopping/sync', requireApiAuth, (req, res) => {
    if (!Array.isArray(req.body?.operations)) {
      return res.status(400).json({ error: 'Ungültige Synchronisierung.' });
    }
    const operations = req.body.operations.slice(0, 200).map((operation) => {
      if (operation?.op === 'add') {
        const quantity = normalizeQuantity(operation.quantity, { min: 1, max: 99, fallback: 1 });
        if (quantity === null) return null;
        return {
          op: 'add',
          name: truncate(normalizeName(operation.name), 200),
          quantity,
          checked: operation.checked === true,
          client_id:
            typeof operation.client_id === 'string' ? operation.client_id.slice(0, 100) : null,
        };
      }
      if (operation?.op === 'check') {
        return {
          op: 'check',
          id: Number(operation.id),
          checked: operation.checked === true,
        };
      }
      if (operation?.op === 'set_quantity') {
        const quantity = normalizeQuantity(operation.quantity, { min: 1, max: 99, fallback: null });
        if (quantity === null) return null;
        return {
          op: 'set_quantity',
          id: Number(operation.id),
          quantity,
        };
      }
      return null;
    });
    if (operations.some((operation) => operation === null)) {
      return res.status(400).json({ error: 'Ungültige Synchronisierung.' });
    }

    const result = store.applyShoppingSync({
      baseVersion: req.body?.base_version,
      operations,
      email: req.auth.email,
    });
    if (result.conflict) {
      return res.status(409).json({
        error: 'Die Liste wurde inzwischen an anderer Stelle geändert.',
        version: result.version,
        entries: result.entries,
      });
    }
    res.json({
      ok: true,
      version: result.version,
      entries: result.entries,
      mapping: result.mapping,
    });
  });

  app.post('/api/shopping', requireApiAuth, (req, res) => {
    const name = truncate(normalizeName(req.body?.name), 200);
    if (!name) return res.status(400).json({ error: 'Bitte gib einen Artikel ein.' });
    const quantity = normalizeQuantity(req.body?.quantity, { min: 1, max: 99, fallback: 1 });
    if (quantity === null) return res.status(400).json({ error: 'Ungültige Menge.' });

    const { entry, created, error } = store.addShoppingEntry({
      name,
      quantity,
      email: req.auth.email,
    });
    if (error === 'invalid_quantity') return res.status(400).json({ error: 'Ungültige Menge.' });
    res.status(created ? 201 : 200).json({ entry, created });
  });

  app.patch('/api/shopping/:id', requireApiAuth, (req, res) => {
    const id = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(id) || id < 1) {
      return res.status(400).json({ error: 'Ungültiger Artikel.' });
    }

    const patch = {};
    if (req.body?.name !== undefined) {
      const name = truncate(normalizeName(req.body.name), 200);
      if (!name) return res.status(400).json({ error: 'Der Name darf nicht leer sein.' });
      patch.name = name;
    }
    if (req.body?.type !== undefined) {
      if (req.body.type !== 'item' && req.body.type !== 'delimiter') {
        return res.status(400).json({ error: 'Ungültiger Eintragstyp.' });
      }
      patch.type = req.body.type;
    }
    if (req.body?.checked !== undefined) {
      if (typeof req.body.checked !== 'boolean') {
        return res.status(400).json({ error: 'Ungültiger Status.' });
      }
      patch.checked = req.body.checked;
    }
    if (req.body?.quantity !== undefined) {
      const quantity = normalizeQuantity(req.body.quantity, { min: 1, max: 99, fallback: null });
      if (quantity === null) return res.status(400).json({ error: 'Ungültige Menge.' });
      patch.quantity = quantity;
    }
    if (Object.keys(patch).length === 0) {
      return res.status(400).json({ error: 'Keine Änderungen angegeben.' });
    }

    const result = store.updateShoppingEntry({
      id,
      ...patch,
      email: req.auth.email,
    });
    if (!result) return res.status(404).json({ error: 'Artikel nicht gefunden.' });
    res.json({ entry: result.entry, version: store.getListRevision() });
  });

  app.delete('/api/shopping/:id', requireApiAuth, (req, res) => {
    const id = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(id) || id < 1) {
      return res.status(400).json({ error: 'Ungültiger Artikel.' });
    }
    if (!store.deleteShoppingEntry({ id, email: req.auth.email })) {
      return res.status(404).json({ error: 'Artikel nicht gefunden.' });
    }
    res.json({ ok: true });
  });

  app.post('/api/shopping/reorder', requireApiAuth, (req, res) => {
    if (!Array.isArray(req.body?.ids)) {
      return res.status(400).json({ error: 'Ungültige Reihenfolge.' });
    }
    const ids = req.body.ids.map((id) => Number(id));
    if (ids.some((id) => !Number.isInteger(id) || id < 1)) {
      return res.status(400).json({ error: 'Ungültige Reihenfolge.' });
    }

    const entries = store.reorderShoppingEntries({ ids, email: req.auth.email });
    if (!entries) return res.status(400).json({ error: 'Ungültige Reihenfolge.' });
    res.json({ entries });
  });

  // -------------------------------------------------------------- favourites

  app.get('/api/favorites', requireApiAuth, (req, res) => {
    res.json({ favorites: store.listFavorites(req.auth.email) });
  });

  app.post('/api/favorites/toggle', requireApiAuth, (req, res) => {
    const name = truncate(normalizeName(req.body?.name), 200);
    if (!name) return res.status(400).json({ error: 'Bitte gib einen Artikel ein.' });
    const favorites = store.listFavorites(req.auth.email);
    const isFavorite = favorites.some((entry) => nameKey(entry) === nameKey(name));
    const next = isFavorite
      ? store.removeFavorite(req.auth.email, name)
      : store.addFavorite(req.auth.email, name);
    res.json({ favorited: !isFavorite, favorites: next });
  });

  app.delete('/api/favorites', requireApiAuth, (req, res) => {
    const name = truncate(normalizeName(req.body?.name), 200);
    if (!name) return res.status(400).json({ error: 'Bitte gib einen Artikel ein.' });
    res.json({ favorites: store.removeFavorite(req.auth.email, name) });
  });

  app.post('/api/shopping/complete', requireApiAuth, (req, res) => {
    const purchasedOn = req.body?.purchased_on;
    if (!isValidDateString(purchasedOn)) {
      return res.status(400).json({ error: 'Bitte gib ein gültiges Datum an.' });
    }

    const market = truncate(normalizeName(req.body?.market), 120);
    if (!market) {
      return res.status(400).json({ error: 'Bitte wähle einen Markt.' });
    }

    const totalPriceCents = parsePriceCents(req.body?.total_price_cents);
    if (totalPriceCents === undefined) {
      return res.status(400).json({ error: 'Bitte gib einen gültigen Gesamtpreis an.' });
    }

    const purchase = store.completeShopping({
      purchasedOn,
      market,
      totalPriceCents,
      email: req.auth.email,
    });
    if (!purchase) {
      return res.status(409).json({ error: 'Es sind keine Artikel abgehakt.' });
    }
    res.json({ purchase });
  });

  // -------------------------------------------------------------- purchases API

  app.get('/api/purchases', requireApiAuth, (req, res) => {
    res.json({ purchases: store.listPurchases() });
  });

  app.patch('/api/purchases/:id', requireApiAuth, (req, res) => {
    const id = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(id) || id < 1) {
      return res.status(400).json({ error: 'Ungültiger Einkauf.' });
    }

    const patch = {};
    if (req.body?.market !== undefined) {
      const market = truncate(normalizeName(req.body.market), 120);
      if (!market) return res.status(400).json({ error: 'Bitte gib einen Markt an.' });
      patch.market = market;
    }
    if (req.body?.total_price_cents !== undefined) {
      const cents = parsePriceCents(req.body.total_price_cents);
      if (cents === undefined) {
        return res.status(400).json({ error: 'Bitte gib einen gültigen Gesamtpreis an.' });
      }
      patch.totalPriceCents = cents;
    }
    if (Object.keys(patch).length === 0) {
      return res.status(400).json({ error: 'Keine Änderungen angegeben.' });
    }

    const purchase = store.updatePurchase({ id, ...patch });
    if (!purchase) return res.status(404).json({ error: 'Einkauf nicht gefunden.' });
    res.json({ purchase });
  });

  // ---------------------------------------------------------------- changes API

  app.get('/api/changes', requireApiAuth, (req, res) => {
    res.json({ changes: buildShoppingChanges(store) });
  });

  app.post('/api/changes/:id/restore', requireApiAuth, (req, res) => {
    const id = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(id) || id < 1) {
      return res.status(400).json({ error: 'Ungültige Änderung.' });
    }

    const entries = store.restoreShoppingSnapshot({ id, email: req.auth.email });
    if (!entries) return res.status(404).json({ error: 'Änderung nicht gefunden.' });
    res.json({ ok: true, entries });
  });

  // ------------------------------------------------------------------ todo API

  app.get('/api/todos', requireApiAuth, (req, res) => {
    const todos = store.listTodos();
    res.json({
      open: todos.filter((todo) => todo.completed_at === null),
      completed: todos.filter((todo) => todo.completed_at !== null),
      history: store.todoHistory(20),
      today: localDate(config.timezone),
    });
  });

  app.post('/api/todos', requireApiAuth, (req, res) => {
    const title = truncate(req.body?.title, 300);
    if (!title) return res.status(400).json({ error: 'Bitte gib ein To-do ein.' });

    let dueDate = req.body?.due_date;
    if (dueDate === undefined || dueDate === null || dueDate === '') {
      dueDate = null;
    } else if (!isValidDateString(dueDate)) {
      return res.status(400).json({ error: 'Bitte gib ein gültiges Datum an.' });
    }

    const todo = store.addTodo({ title, dueDate, email: req.auth.email });
    res.status(201).json({ todo });
  });

  app.post('/api/todos/reorder', requireApiAuth, (req, res) => {
    if (!Array.isArray(req.body?.ids)) {
      return res.status(400).json({ error: 'Ungültige Reihenfolge.' });
    }
    const ids = req.body.ids.map((id) => Number(id));
    if (ids.some((id) => !Number.isInteger(id) || id < 1)) {
      return res.status(400).json({ error: 'Ungültige Reihenfolge.' });
    }

    const todos = store.reorderTodos(ids);
    if (!todos) return res.status(400).json({ error: 'Ungültige Reihenfolge.' });
    res.json({ todos });
  });

  app.patch('/api/todos/:id', requireApiAuth, (req, res) => {
    const id = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(id) || id < 1) {
      return res.status(400).json({ error: 'Ungültiges To-do.' });
    }

    const patch = {};
    if (req.body?.completed !== undefined) {
      if (typeof req.body.completed !== 'boolean') {
        return res.status(400).json({ error: 'Ungültiger Status.' });
      }
      patch.completed = req.body.completed;
    }
    if (req.body?.title !== undefined) {
      const title = truncate(req.body.title, 300);
      if (!title) return res.status(400).json({ error: 'Der Titel darf nicht leer sein.' });
      patch.title = title;
    }
    if (req.body?.due_date !== undefined) {
      if (req.body.due_date === null || req.body.due_date === '') {
        patch.dueDate = null;
      } else if (!isValidDateString(req.body.due_date)) {
        return res.status(400).json({ error: 'Bitte gib ein gültiges Datum an.' });
      } else {
        patch.dueDate = req.body.due_date;
      }
    }

    if (Object.keys(patch).length === 0) {
      return res.status(400).json({ error: 'Keine Änderungen angegeben.' });
    }

    const todo = store.updateTodo({
      id,
      title: patch.title,
      dueDate: patch.dueDate,
      completed: patch.completed,
      email: req.auth.email,
      timezone: config.timezone,
    });
    if (!todo) return res.status(404).json({ error: 'To-do nicht gefunden.' });
    res.json({ todo });
  });

  app.delete('/api/todos/:id', requireApiAuth, (req, res) => {
    const id = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(id) || id < 1) {
      return res.status(400).json({ error: 'Ungültiges To-do.' });
    }
    if (!store.deleteTodo(id)) return res.status(404).json({ error: 'To-do nicht gefunden.' });
    res.json({ ok: true });
  });

  app.post('/api/todos/clear', requireApiAuth, (req, res) => {
    res.json({ ok: true, removed: store.clearCompletedTodos() });
  });

  // ------------------------------------------------------------------ push API

  app.get('/api/push/config', requireApiAuth, (req, res) => {
    res.json({ enabled: true, publicKey: pushService.publicKey });
  });

  app.get('/api/push/status', requireApiAuth, (req, res) => {
    const subscriptions = store.listPushSubscriptionsForEmail(req.auth.email);
    const settings = store.getUserSettings(req.auth.email);
    const reminderHour = settings ? settings.reminder_hour : config.reminderHour;
    const reminderMinute = settings ? settings.reminder_minute : 0;
    res.json({
      subscriptionCount: subscriptions.length,
      // Only the push service host is exposed, never the capability URL.
      devices: subscriptions.map((subscription) => ({
        endpointHost: safeHost(subscription.endpoint),
        userAgent: subscription.user_agent,
        createdAt: subscription.created_at,
      })),
      reminderHour,
      reminderMinute,
      reminderTime: formatTimeString(reminderHour, reminderMinute),
      timezone: config.timezone,
      now: nowIso(),
    });
  });

  app.post('/api/push/subscribe', requireApiAuth, (req, res) => {
    const subscription = req.body?.subscription || req.body;
    const endpoint = subscription?.endpoint;
    const p256dh = subscription?.keys?.p256dh;
    const auth = subscription?.keys?.auth;

    if (
      typeof endpoint !== 'string' ||
      !endpoint.startsWith('https://') ||
      endpoint.length > 2048 ||
      typeof p256dh !== 'string' ||
      typeof auth !== 'string'
    ) {
      return res.status(400).json({ error: 'Ungültiges Push-Abonnement.' });
    }

    store.upsertPushSubscription({
      endpoint,
      p256dh,
      auth,
      email: req.auth.email,
      userAgent: req.get('user-agent'),
    });
    res.json({ ok: true });
  });

  app.post('/api/push/unsubscribe', requireApiAuth, (req, res) => {
    const endpoint = req.body?.endpoint;
    if (typeof endpoint !== 'string' || !endpoint) {
      return res.status(400).json({ error: 'Ungültiges Push-Abonnement.' });
    }
    store.deletePushSubscriptionByEndpoint(endpoint, req.auth.email);
    res.json({ ok: true });
  });

  app.post('/api/push/test', requireApiAuth, async (req, res) => {
    const result = await pushService.sendToEmail(req.auth.email, {
      title: 'Haushalt · Test',
      body: 'Benachrichtigungen funktionieren. Bis zur nächsten Erinnerung!',
      url: '/',
      tag: 'haushalt-test',
    });
    if (result.total === 0) {
      return res.status(409).json({ error: 'Für dieses Konto ist noch kein Push-Abonnement aktiv.' });
    }
    res.json({ ok: true, ...result });
  });

  // ----------------------------------------------------------------- admin API

  app.get('/api/admin/users', requireApiAdmin, (req, res) => {
    res.json({ users: store.listUsers() });
  });

  app.post('/api/admin/users', requireApiAdmin, (req, res) => {
    const email = normalizeEmail(req.body?.email);
    if (!isValidEmail(email)) {
      return res.status(400).json({ error: 'Bitte gib eine gültige E-Mail-Adresse ein.' });
    }
    if (store.findUserByEmail(email)) {
      return res.status(409).json({ error: 'Diese Adresse ist bereits freigeschaltet.' });
    }
    const user = store.addUser(email, req.body?.is_admin === true);
    res.status(201).json({ user });
  });

  app.patch('/api/admin/users/:id', requireApiAdmin, (req, res) => {
    const id = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(id) || id < 1) {
      return res.status(400).json({ error: 'Ungültiger Benutzer.' });
    }
    if (typeof req.body?.is_admin !== 'boolean') {
      return res.status(400).json({ error: 'Ungültige Rolle.' });
    }

    const user = store.getUserById(id);
    if (!user) return res.status(404).json({ error: 'Benutzer nicht gefunden.' });
    if (user.is_admin && req.body.is_admin === false && store.countAdmins() <= 1) {
      return res.status(409).json({ error: 'Mindestens ein Admin muss bestehen bleiben.' });
    }

    res.json({ user: store.setUserAdmin(id, req.body.is_admin) });
  });

  app.delete('/api/admin/users/:id', requireApiAdmin, (req, res) => {
    const id = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(id) || id < 1) {
      return res.status(400).json({ error: 'Ungültiger Benutzer.' });
    }
    const user = store.getUserById(id);
    if (!user) return res.status(404).json({ error: 'Benutzer nicht gefunden.' });
    if (user.is_admin && store.countAdmins() <= 1) {
      return res.status(409).json({ error: 'Der letzte Admin kann nicht entfernt werden.' });
    }

    store.removeUser(id);
    res.json({ ok: true });
  });

  app.get('/api/admin/sessions', requireApiAdmin, (req, res) => {
    res.json({
      sessions: store.listAllSessions(),
      pending: store.listPendingRequestGroups(),
      currentSessionId: req.auth.id,
    });
  });

  function approvePendingEmail(rawEmail) {
    const email = normalizeEmail(rawEmail);
    if (!isValidEmail(email)) return null;
    if (store.countOpenPendingRequests(email) === 0) return null;
    return store.approvePendingEmail({
      email,
      sessionExpiresAt: nowIso(addDays(new Date(), config.sessionDays)),
    });
  }

  app.post('/api/admin/sessions/approve', requireApiAdmin, (req, res) => {
    const result = approvePendingEmail(req.body?.email);
    if (!result) {
      return res.status(404).json({ error: 'Keine offene Anmeldeanfrage für diese Adresse.' });
    }
    res.json({ ok: true, createdUser: result.createdUser, email: result.user.email });
  });

  app.post('/api/admin/sessions/:id/approve', requireApiAdmin, (req, res) => {
    const id = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(id) || id < 1) {
      return res.status(400).json({ error: 'Ungültige Anmeldeanfrage.' });
    }

    const token = store.getLoginTokenById(id);
    if (!token) return res.status(404).json({ error: 'Anmeldeanfrage nicht gefunden.' });
    if (token.status !== 'pending') {
      return res.status(409).json({ error: 'Diese Anmeldeanfrage ist nicht mehr offen.' });
    }
    if (token.expires_at <= nowIso()) {
      return res.status(409).json({ error: 'Diese Anmeldeanfrage ist abgelaufen.' });
    }

    const result = approvePendingEmail(token.email);
    if (!result) {
      return res.status(409).json({ error: 'Diese Anmeldeanfrage ist nicht mehr offen.' });
    }
    res.json({ ok: true, createdUser: result.createdUser, email: result.user.email });
  });

  app.delete('/api/admin/sessions/:id', requireApiAdmin, (req, res) => {
    const id = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(id) || id < 1) {
      return res.status(400).json({ error: 'Ungültige Sitzung.' });
    }
    if (!store.getLoginTokenById(id)) {
      return res.status(404).json({ error: 'Sitzung nicht gefunden.' });
    }

    const current = id === req.auth.id;
    store.deleteLoginToken(id);
    if (current) clearSessionCookie(res, config);
    res.json({ ok: true, current });
  });

  // ------------------------------------------------------------- issues API

  function rollingIssues() {
    return issueLogStore.listRolling().map((event) => ({
      id: event.id,
      request_id: event.request_id,
      created_at: event.created_at,
      updated_at: event.created_at,
      count: 1,
      events: [event],
      has_screenshot: false,
    }));
  }

  app.get('/api/admin/issues', requireApiAdmin, (req, res) => {
    const retention = req.query.retention === 'rolling' ? 'rolling' : 'manual';
    res.json({
      retention,
      issues: retention === 'rolling' ? rollingIssues() : issueLogStore.listManual(),
    });
  });

  app.get('/api/admin/issues/:id', requireApiAdmin, (req, res) => {
    const retention = req.query.retention === 'rolling' ? 'rolling' : 'manual';
    if (retention === 'rolling') {
      const event = issueLogStore.listRolling().find((entry) => entry.id === req.params.id);
      if (!event) return res.status(404).json({ error: 'Eintrag nicht gefunden.' });
      return res.json({
        retention,
        issue: {
          id: event.id,
          request_id: event.request_id,
          created_at: event.created_at,
          updated_at: event.created_at,
          count: 1,
          events: [event],
          has_screenshot: false,
        },
      });
    }
    const issue = issueLogStore.readManual(req.params.id);
    if (!issue) return res.status(404).json({ error: 'Eintrag nicht gefunden.' });
    res.json({ retention, issue });
  });

  app.delete('/api/admin/issues/:id', requireApiAdmin, (req, res) => {
    if (!issueLogStore.deleteManual(req.params.id)) {
      return res.status(404).json({ error: 'Eintrag nicht gefunden.' });
    }
    res.json({ ok: true });
  });

  app.get('/api/admin/issues/:id/screenshot', requireApiAdmin, (req, res) => {
    const image = issueLogStore.readManualScreenshot(req.params.id);
    if (!image) return res.status(404).json({ error: 'Screenshot nicht gefunden.' });
    res.setHeader('Content-Type', image.mime);
    res.setHeader('Cache-Control', 'no-store');
    res.send(image.buffer);
  });

  // ---------------------------------------------------------------- fallbacks

  app.use((req, res) => {
    if (req.path.startsWith('/api/')) {
      return res.status(404).json({ error: 'Nicht gefunden.' });
    }
    res.status(404).send(
      renderMessagePage({
        title: 'Nicht gefunden',
        heading: 'Seite nicht gefunden',
        message: 'Diese Seite gibt es nicht.',
        linkHref: '/',
        linkLabel: 'Zur Startseite',
      }),
    );
  });

  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    if (error?.type === 'entity.parse.failed' || error?.type === 'entity.too.large') {
      if (req.path.startsWith('/api/')) {
        return res.status(400).json({ error: 'Ungültige Anfrage.' });
      }
      return res.status(400).send(
        renderMessagePage({
          title: 'Ungültige Anfrage',
          heading: 'Ungültige Anfrage',
          message: 'Die Anfrage konnte nicht verarbeitet werden.',
          linkHref: '/',
          linkLabel: 'Zur Startseite',
        }),
      );
    }

    logger.error?.(`[app] ${error?.stack || error}`);
    if (req.path.startsWith('/api/')) {
      return res.status(500).json({ error: 'Interner Fehler.' });
    }
    res.status(500).send(
      renderMessagePage({
        title: 'Fehler',
        heading: 'Da ist etwas schiefgelaufen',
        message: 'Bitte versuche es später noch einmal.',
        linkHref: '/',
        linkLabel: 'Zur Startseite',
      }),
    );
  });

  return app;
}

module.exports = {
  createApp,
  parseCookies,
  publicBaseUrl,
  setSessionCookie,
  clearSessionCookie,
};
