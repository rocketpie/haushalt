'use strict';

const { localHour, formatGermanDate } = require('./util');

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

const icons = {
  logo: `<svg viewBox="0 0 32 32" aria-hidden="true" fill="none"><path d="M4.8 14.7 16 4.8l11.2 9.9" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/><path d="M7.6 13.2V27h16.8V13.2" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/><path d="M12.8 27v-6.4h6.4V27" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  cart: `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none"><path d="M3 4h2l2.3 10.5h10.9L20.5 7H6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><circle cx="9" cy="19" r="1.3" fill="currentColor"/><circle cx="17.5" cy="19" r="1.3" fill="currentColor"/></svg>`,
  list: `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none"><path d="M9 6h11M9 12h11M9 18h11" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><path d="m3.5 6 1.3 1.3L7 5.1M3.5 12l1.3 1.3L7 11.1M3.5 18l1.3 1.3L7 17.1" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  bell: `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none"><path d="M18 9a6 6 0 1 0-12 0c0 6-2.2 7-2.2 7h16.4S18 15 18 9Z" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><path d="M10 20h4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>`,
  calendar: `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none"><rect x="3" y="5" width="18" height="16" rx="2" stroke="currentColor" stroke-width="1.8"/><path d="M8 3v4M16 3v4M3 10h18" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>`,
  users: `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none"><circle cx="9" cy="8" r="3.2" stroke="currentColor" stroke-width="1.8"/><path d="M3 20c0-3.2 2.7-5.5 6-5.5s6 2.3 6 5.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><path d="M15.5 5.3a3.2 3.2 0 0 1 0 5.9M17 14.8c2.4.5 4 2.4 4 5.2" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>`,
  shield: `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none"><path d="M12 3 5 6v5.5c0 4.4 2.9 7.8 7 9.5 4.1-1.7 7-5.1 7-9.5V6l-7-3Z" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="m9 12 2 2 4-4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  mail: `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none"><rect x="3" y="5" width="18" height="14" rx="2" stroke="currentColor" stroke-width="1.8"/><path d="m4 7 8 6 8-6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  plus: `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none"><path d="M12 5v14M5 12h14" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>`,
  trash: `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none"><path d="M4 7h16M9 7V4h6v3M6.5 7l.8 13h9.4l.8-13M10 11v5M14 11v5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  lock: `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none"><rect x="4.5" y="10" width="15" height="10.5" rx="2" stroke="currentColor" stroke-width="1.8"/><path d="M8 10V7.5a4 4 0 0 1 8 0V10" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>`,
  clock: `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none"><circle cx="12" cy="12" r="8.5" stroke="currentColor" stroke-width="1.8"/><path d="M12 7.5V12l3.2 2" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  device: `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none"><rect x="3" y="5" width="13" height="10" rx="1.8" stroke="currentColor" stroke-width="1.8"/><path d="M7 19h6M10 15v4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><rect x="17" y="9" width="4" height="9" rx="1.2" stroke="currentColor" stroke-width="1.6"/></svg>`,
  settings: `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none"><circle cx="12" cy="12" r="3.1" stroke="currentColor" stroke-width="1.8"/><path d="M12 3.5v2.2M12 18.3v2.2M4.6 7.8l1.9 1.1M17.5 15.1l1.9 1.1M4.6 16.2l1.9-1.1M17.5 8.9l1.9-1.1" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>`,
  sparkles: `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none"><path d="m12 3 1.7 5.3L19 10l-5.3 1.7L12 17l-1.7-5.3L5 10l5.3-1.7L12 3Z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="m18.5 15 .6 1.9 1.9.6-1.9.6-.6 1.9-.6-1.9-1.9-.6 1.9-.6.6-1.9Z" fill="currentColor"/></svg>`,
};

function brand() {
  return `<a class="brand" href="/" aria-label="Haushalt Startseite"><span class="brand-mark">${icons.logo}</span><span class="brand-name">Haushalt</span></a>`;
}

function simpleHeader() {
  return `<header class="site-header site-header--simple"><div class="header-inner">${brand()}</div></header>`;
}

function appHeader(auth, active) {
  const navLink = (href, label, key) =>
    `<a href="${href}" class="nav-link${active === key ? ' is-active' : ''}"${active === key ? ' aria-current="page"' : ''}>${label}</a>`;
  return `
    <header class="site-header">
      <div class="header-inner">
        ${brand()}
        <nav class="main-nav" aria-label="Hauptnavigation">
          ${navLink('/einkauf', 'Einkauf', 'shopping')}
          ${navLink('/todos', 'To-dos', 'todos')}
          ${navLink('/benachrichtigungen', 'Mitteilungen', 'notifications')}
          ${navLink('/einstellungen', 'Einstellungen', 'settings')}
          ${auth.isAdmin ? navLink('/admin/users', 'Benutzer', 'users') : ''}
          ${auth.isAdmin ? navLink('/admin/sessions', 'Sitzungen', 'sessions') : ''}
        </nav>
        <div class="account">
          <span class="account-email" title="${escapeHtml(auth.email)}">${escapeHtml(auth.email)}</span>
          <form method="post" action="/logout" class="inline-form">
            <button type="submit" class="btn btn-ghost btn-small">Abmelden</button>
          </form>
        </div>
      </div>
    </header>`;
}

function layout({ title = 'Haushalt', bodyClass = '', auth = null, active = '', content, scripts = [] }) {
  const isAuthed = Boolean(auth && auth.status === 'authorized');
  const scriptTags = scripts
    .map((src) => `<script src="${escapeHtml(src)}" defer></script>`)
    .join('');
  return `<!doctype html>
<html lang="de">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="theme-color" content="#2f6b4f">
  <meta name="description" content="Einkaufsliste, To-dos und Erinnerungen für den Haushalt.">
  <title>${escapeHtml(title)}</title>
  <link rel="manifest" href="/manifest.webmanifest">
  <link rel="icon" href="/icons/icon.svg" type="image/svg+xml">
  <link rel="apple-touch-icon" href="/icons/apple-touch-icon.png">
  <meta name="apple-mobile-web-app-capable" content="yes">
  <meta name="apple-mobile-web-app-title" content="Haushalt">
  <link rel="stylesheet" href="/styles.css">
  ${scriptTags}
</head>
<body class="${escapeHtml(bodyClass)}"
      data-email="${escapeHtml(auth?.email || '')}"
      data-admin="${isAuthed && auth.isAdmin ? '1' : '0'}">
  ${isAuthed ? appHeader(auth, active) : simpleHeader()}
  <noscript>
    <div class="noscript-bar">Haushalt benötigt JavaScript für Anmeldung und Listen.</div>
  </noscript>
  ${content}
  <div id="toast" class="toast" role="status" aria-live="polite" hidden></div>
</body>
</html>`;
}

function renderLogin({ auth = null, pendingEmail = '', ttlMinutes = 15 }) {
  const hasPending = Boolean(pendingEmail);
  const content = `
    <main class="login-shell">
      <section class="login-hero">
        <div class="hero-mark">${icons.logo}</div>
        <p class="eyebrow">Euer Haushalt, organisiert</p>
        <h1>Nichts mehr doppelt kaufen.</h1>
        <p class="hero-copy">
          Eine gemeinsame Einkaufsliste, To-dos mit Datum und sanfte Erinnerungen,
          wenn es Zeit wird. Alles an einem Ort, für alle im Haushalt.
        </p>
        <ul class="feature-list">
          <li><span class="feature-icon">${icons.cart}</span><span><strong>Einkaufsliste</strong><br>Abhaken, Verlauf sammeln, Vorschläge bekommen.</span></li>
          <li><span class="feature-icon">${icons.calendar}</span><span><strong>To-dos mit Datum</strong><br>Am richtigen Tag eine Benachrichtigung erhalten.</span></li>
          <li><span class="feature-icon">${icons.users}</span><span><strong>Für den ganzen Haushalt</strong><br>Gemeinsam gepflegt, ohne Passwörter.</span></li>
        </ul>
      </section>

      <section class="login-panel">
        <div class="login-card">
          <p class="eyebrow">Anmelden</p>
          <h2>${hasPending ? 'Fast geschafft' : 'Willkommen zurück'}</h2>
          ${
            hasPending
              ? `<div class="notice notice-info login-pending" role="status">
                   <span class="notice-icon">${icons.mail}</span>
                   <div><strong>Prüfe dein Postfach.</strong><br>
                   Wir haben einen Anmelde-Link an <span class="nowrap">${escapeHtml(pendingEmail)}</span> geschickt.
                   Diese Seite meldet dich automatisch an, sobald der Link geöffnet wurde.</div>
                 </div>`
              : `<p class="muted login-intro">Gib deine E-Mail-Adresse ein. Wenn sie freigeschaltet ist,
                 schicken wir dir einen Link – kein Passwort nötig.</p>`
          }

          <form id="login-form" class="login-form" novalidate>
            <label class="field">
              <span>E-Mail-Adresse</span>
              <input type="email" id="login-email" name="email" inputmode="email"
                     autocomplete="email" placeholder="name@beispiel.de"
                     value="${escapeHtml(pendingEmail)}" required>
            </label>
            <button type="submit" class="btn btn-primary btn-block" id="login-submit">
              ${hasPending ? 'Link erneut senden' : 'Anmelde-Link senden'}
            </button>
            <div id="login-result" class="notice" role="status" aria-live="polite" hidden></div>
          </form>

          <p class="fineprint">Nur freigeschaltete Adressen erhalten einen Link. Er ist
            ${ttlMinutes} Minuten gültig.</p>
        </div>
        <p class="login-footer">${icons.lock}<span>Kein Passwort. Nur ein Link in deinem Postfach.</span></p>
      </section>
    </main>`;

  return layout({
    title: 'Anmelden · Haushalt',
    bodyClass: 'login-page',
    auth,
    content,
    scripts: ['/login.js'],
  });
}

function shoppingCard() {
  return `
    <section class="card list-card" id="einkauf" aria-labelledby="shopping-title">
      <div class="card-head">
        <span class="card-icon card-icon--green">${icons.cart}</span>
        <div class="card-title">
          <h2 id="shopping-title">Einkaufsliste</h2>
          <p>Alles, was mit muss.</p>
        </div>
        <span class="count-badge" id="shopping-count" aria-label="Offene Artikel">–</span>
      </div>

      <form id="shopping-form" class="add-form" autocomplete="off">
        <label class="sr-only" for="shopping-name">Artikel hinzufügen</label>
        <input id="shopping-name" name="name" list="shopping-suggestions"
               placeholder="z. B. Hafermilch" maxlength="200" required>
        <datalist id="shopping-suggestions"></datalist>
        <button type="submit" class="btn btn-primary btn-add">${icons.plus}<span>Hinzufügen</span></button>
      </form>

      <div id="shopping-active" class="item-list" aria-live="polite"></div>
      <p id="shopping-empty" class="empty-state" hidden>Die Liste ist leer. Was fehlt?</p>

      <div id="shopping-done-wrap" class="done-block" hidden>
        <div class="section-label">
          <span>Erledigt <span id="shopping-done-count"></span></span>
          <button type="button" id="clear-shopping" class="btn btn-ghost btn-small">Aufräumen</button>
        </div>
        <div id="shopping-done" class="item-list item-list--done"></div>
      </div>

      <details class="history" id="shopping-history-wrap" hidden>
        <summary>Zuletzt gekauft</summary>
        <ul id="shopping-history" class="history-list"></ul>
      </details>
    </section>`;
}

function todoCard() {
  return `
    <section class="card list-card" id="todos" aria-labelledby="todos-title">
      <div class="card-head">
        <span class="card-icon card-icon--amber">${icons.list}</span>
        <div class="card-title">
          <h2 id="todos-title">To-dos</h2>
          <p>Was wann dran ist.</p>
        </div>
        <span class="count-badge" id="todo-count" aria-label="Offene To-dos">–</span>
      </div>

      <form id="todo-form" class="add-form add-form--todo" autocomplete="off">
        <label class="sr-only" for="todo-title">To-do hinzufügen</label>
        <input id="todo-title" name="title" placeholder="z. B. Regal aufhängen" maxlength="300" required>
        <label class="date-field">
          <span class="sr-only">Fällig am</span>
          <input type="date" id="todo-due" name="due_date">
        </label>
        <button type="submit" class="btn btn-primary btn-add">${icons.plus}<span>Hinzufügen</span></button>
      </form>
      <p class="form-hint form-hint--todo">Das Datum ist optional. Am Fälligkeitstag gibt es eine Erinnerung.</p>

      <div id="todo-active" class="item-list" aria-live="polite"></div>
      <p id="todo-empty" class="empty-state" hidden>Nichts offen. Sehr gut.</p>

      <div id="todo-done-wrap" class="done-block" hidden>
        <div class="section-label">
          <span>Erledigt <span id="todo-done-count"></span></span>
          <button type="button" id="clear-todos" class="btn btn-ghost btn-small">Aufräumen</button>
        </div>
        <div id="todo-done" class="item-list item-list--done"></div>
      </div>
    </section>`;
}

function pushCard() {
  return `
    <section class="push-card" id="push-card" aria-labelledby="push-title">
      <span class="push-icon" id="push-icon">${icons.bell}</span>
      <div class="push-copy">
        <strong id="push-title">Erinnerungen</strong>
        <p id="push-status">Benachrichtigungen werden geprüft …</p>
      </div>
      <div class="push-actions">
        <button type="button" class="btn btn-secondary btn-small" id="push-enable" hidden>Benachrichtigungen aktivieren</button>
        <button type="button" class="btn btn-ghost btn-small" id="push-test" hidden>Test senden</button>
        <a class="btn btn-ghost btn-small" href="/benachrichtigungen">Hilfe</a>
      </div>
    </section>`;
}

function assistantCard(assistant) {
  if (!assistant?.enabled) return '';
  const badge =
    assistant.provider === 'mock'
      ? '<span class="assistant-badge" title="Lokaler Demo-Modus ohne Netzwerk">Demo</span>'
      : '';

  return `
    <section class="card assistant-card" id="assistant" aria-labelledby="assistant-title">
      <div class="card-head">
        <span class="card-icon card-icon--assistant">${icons.sparkles}</span>
        <div class="card-title">
          <h2 id="assistant-title">Assistent</h2>
          <p>Sag einfach, was du brauchst.</p>
        </div>
        ${badge}
      </div>

      <form id="assistant-form" class="add-form" autocomplete="off">
        <label class="sr-only" for="assistant-text">Was möchtest du hinzufügen?</label>
        <input id="assistant-text" name="text" type="text" maxlength="500" required
               placeholder="z. B. Unser übliches Frühstück">
        <button type="submit" class="btn btn-primary btn-add">${icons.sparkles}<span>Fragen</span></button>
      </form>
      <p class="form-hint">Auch: „Morgen Müll rausbringen“ oder „Milch und Eier“.</p>

      <div id="assistant-proposal" class="assistant-proposal" aria-live="polite" hidden></div>
    </section>`;
}

function renderApp({ auth, timezone, view = 'shopping', assistant = null }) {
  const shopping = view !== 'todos';
  const hour = localHour(timezone);
  const greeting = hour < 11 ? 'Guten Morgen' : hour < 18 ? 'Guten Tag' : 'Guten Abend';
  const dateText = new Intl.DateTimeFormat('de-DE', {
    timeZone: timezone,
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  }).format(new Date());

  const content = `
    <main class="container app-main">
      <section class="page-intro">
        <div>
          <p class="eyebrow">${escapeHtml(dateText)}</p>
          <h1>${shopping ? 'Einkaufsliste' : 'To-dos'}</h1>
          <p class="muted">${greeting}. ${
            shopping ? 'Was fehlt im Haushalt?' : 'Was steht als Nächstes an?'
          }</p>
        </div>
      </section>

      ${assistantCard(assistant)}

      ${pushCard()}

      <div class="list-page">
        ${shopping ? shoppingCard() : todoCard()}
      </div>

      <footer class="app-footer">
        <span>${icons.lock} Eure Daten liegen in einer SQLite-Datei.</span>
        <a href="https://haushalt.co3d.eu">haushalt.co3d.eu</a>
      </footer>
    </main>

    <div class="modal-backdrop" id="push-modal" hidden>
      <div class="modal" role="dialog" aria-modal="true" aria-labelledby="push-modal-title">
        <span class="modal-icon">${icons.bell}</span>
        <h2 id="push-modal-title">Benachrichtigungen aktivieren?</h2>
        <p>Darf <strong>haushalt.co3d.eu</strong> dir eine Erinnerung schicken, wenn ein To-do fällig ist?</p>
        <p class="modal-note">Du kannst das jederzeit in den Browser-Einstellungen wieder ändern.</p>
        <div class="modal-actions">
          <button type="button" class="btn btn-ghost" id="push-modal-later">Später</button>
          <button type="button" class="btn btn-primary" id="push-modal-enable">Erlauben</button>
        </div>
      </div>
    </div>`;

  return layout({
    title: shopping ? 'Einkauf · Haushalt' : 'To-dos · Haushalt',
    bodyClass: 'app-page',
    auth,
    active: shopping ? 'shopping' : 'todos',
    content,
    scripts: ['/push-client.js', '/app.js'],
  });
}

function renderSettings({ auth }) {
  const content = `
    <main class="container narrow app-main settings-main">
      <section class="page-intro">
        <div>
          <p class="eyebrow">Dein Konto</p>
          <h1>Einstellungen</h1>
          <p class="muted">Erinnerungszeit und angemeldete Geräte für ${escapeHtml(auth.email)}.</p>
        </div>
      </section>

      <section class="card">
        <div class="card-head card-head--plain">
          <span class="card-icon card-icon--amber">${icons.clock}</span>
          <div class="card-title">
            <h2>Erinnerungen</h2>
            <p>Wann To-dos an deinen Geräten gemeldet werden.</p>
          </div>
        </div>

        <form id="reminder-form" class="settings-form">
          <label class="field field--time" for="reminder-time">
            <span>Meine Erinnerungszeit</span>
            <input type="time" id="reminder-time" name="reminder_time" step="60" required>
          </label>
          <div class="settings-actions">
            <button type="submit" class="btn btn-primary" id="reminder-save">Speichern</button>
            <button type="button" class="btn btn-ghost" id="reminder-reset">Standard verwenden</button>
          </div>
        </form>
        <p class="form-hint" id="reminder-hint">Erinnerungen gelten nur für dein Konto. Fällige To-dos werden zu deiner gewählten Uhrzeit verschickt.</p>
      </section>

      <section class="card">
        <div class="card-head card-head--plain">
          <span class="card-icon card-icon--green">${icons.device}</span>
          <div class="card-title">
            <h2>Meine Sitzungen</h2>
            <p>Geräte, die aktuell bei Haushalt angemeldet sind.</p>
          </div>
        </div>

        <div id="session-list" class="session-list" aria-live="polite">
          <p class="session-empty">Sitzungen werden geladen …</p>
        </div>
      </section>

      <div class="admin-note">
        <span>${icons.bell}</span>
        <p>Benachrichtigungen richtest du pro Gerät unter
        <a href="/benachrichtigungen">Mitteilungen</a> ein. Die Erinnerungszeit hier gilt für alle deine Geräte.</p>
      </div>
    </main>`;

  return layout({
    title: 'Einstellungen · Haushalt',
    bodyClass: 'app-page settings-page',
    auth,
    active: 'settings',
    content,
    scripts: ['/settings.js'],
  });
}

function renderAdminSessions({ auth }) {
  const content = `
    <main class="container narrow app-main">
      <section class="page-intro">
        <div>
          <p class="eyebrow">Administration</p>
          <h1>Sitzungen & Anfragen</h1>
          <p class="muted">Alle aktiven Anmeldungen und offenen Anmeldeanfragen im Haushalt.</p>
        </div>
      </section>

      <section class="card">
        <div class="card-head card-head--plain">
          <span class="card-icon card-icon--amber">${icons.clock}</span>
          <div class="card-title">
            <h2>Offene Anmeldeanfragen</h2>
            <p>Adressen, die gerade einen Anmelde-Link angefordert haben.</p>
          </div>
        </div>

        <div id="pending-list" class="session-list" aria-live="polite">
          <p class="session-empty">Anfragen werden geladen …</p>
        </div>
      </section>

      <section class="card">
        <div class="card-head card-head--plain">
          <span class="card-icon card-icon--green">${icons.device}</span>
          <div class="card-title">
            <h2>Alle Sitzungen</h2>
            <p>Angemeldete Geräte aller Haushaltsmitglieder.</p>
          </div>
        </div>

        <div id="session-list" class="session-list" aria-live="polite">
          <p class="session-empty">Sitzungen werden geladen …</p>
        </div>
      </section>

      <div class="admin-note">
        <span>${icons.shield}</span>
        <p>Eine Anmeldeanfrage freizugeben meldet das anfragende Gerät sofort an.
        Sitzungen laufen nach einem Jahr ab und können jederzeit beendet werden.</p>
      </div>
    </main>`;

  return layout({
    title: 'Sitzungen · Haushalt',
    bodyClass: 'admin-page',
    auth,
    active: 'sessions',
    content,
    scripts: ['/admin-sessions.js'],
  });
}

function renderNotifications({ auth }) {
  const content = `
    <main class="container narrow app-main notifications-main">
      <section class="page-intro">
        <div>
          <p class="eyebrow">Benachrichtigungen</p>
          <h1>Erinnerungen einrichten</h1>
          <p class="muted">Prüfe den Status, behebe Blockaden und schicke eine Testnachricht.</p>
        </div>
      </section>

      <section class="status-card status-card--normal" id="status-card" aria-live="polite">
        <span class="status-icon" id="status-icon">${icons.bell}</span>
        <div class="status-body">
          <p class="status-kicker" id="status-kicker">Status</p>
          <h2 id="status-title">Benachrichtigungen werden geprüft …</h2>
          <p class="status-text" id="status-text">Einen Moment bitte.</p>
        </div>
      </section>

      <div class="status-actions" id="status-actions">
        <button type="button" class="btn btn-primary" id="btn-enable" hidden>Benachrichtigungen aktivieren</button>
        <button type="button" class="btn btn-secondary" id="btn-copy" hidden>Link kopieren</button>
        <button type="button" class="btn btn-ghost" id="btn-refresh">Erneut prüfen</button>
      </div>
      <p class="action-hint" id="action-hint" role="status" aria-live="polite" hidden></p>

      <section class="card test-card" id="test-card" hidden>
        <div class="test-copy">
          <h2>Test senden</h2>
          <p>Wir schicken eine Nachricht an alle Geräte, die für dein Konto registriert sind.</p>
          <p class="test-status" id="test-status" role="status" aria-live="polite"></p>
        </div>
        <button type="button" class="btn btn-primary" id="btn-test">Test senden</button>
      </section>

      <section class="card guide-card" id="guide-card">
        <div class="card-head card-head--plain">
          <span class="card-icon card-icon--green">${icons.list}</span>
          <div class="card-title">
            <h2>Der nächste Schritt</h2>
            <p id="guide-subtitle">Passt sich an dein Gerät an.</p>
          </div>
        </div>
        <div id="guide"></div>
      </section>

      <section class="card details-card">
        <details class="diag">
          <summary>Technische Details</summary>
          <dl class="diag-list" id="diag-list"></dl>
          <div class="diag-actions">
            <button type="button" class="btn btn-ghost btn-small" id="btn-reset" hidden>Abo auf diesem Gerät zurücksetzen</button>
          </div>
        </details>
      </section>

      <section class="card checklist-card">
        <h2>Wenn nichts ankommt</h2>
        <ul class="check-list" id="checklist"></ul>
      </section>
    </main>`;

  return layout({
    title: 'Benachrichtigungen · Haushalt',
    bodyClass: 'app-page notifications-page',
    auth,
    active: 'notifications',
    content,
    scripts: ['/push-client.js', '/notifications.js'],
  });
}

function renderAdmin({ auth }) {
  const content = `
    <main class="container narrow app-main">
      <section class="page-intro">
        <div>
          <p class="eyebrow">Administration</p>
          <h1>Benutzer & Freigaben</h1>
          <p class="muted">Nur Adressen auf dieser Liste können sich anmelden.</p>
        </div>
      </section>

      <section class="card">
        <div class="card-head card-head--plain">
          <span class="card-icon card-icon--green">${icons.users}</span>
          <div class="card-title">
            <h2>Freigeschaltete E-Mail-Adressen</h2>
            <p>Mindestens ein Admin muss bestehen bleiben.</p>
          </div>
        </div>

        <form id="user-form" class="add-form" autocomplete="off">
          <label class="sr-only" for="user-email">E-Mail-Adresse</label>
          <input type="email" id="user-email" name="email" placeholder="name@beispiel.de" required>
          <label class="checkbox-label">
            <input type="checkbox" id="user-admin">
            <span>Admin</span>
          </label>
          <button type="submit" class="btn btn-primary btn-add">${icons.plus}<span>Hinzufügen</span></button>
        </form>

        <div class="table-wrap">
          <table class="user-table">
            <thead>
              <tr><th>E-Mail</th><th>Rolle</th><th>Hinzugefügt</th><th><span class="sr-only">Aktionen</span></th></tr>
            </thead>
            <tbody id="user-rows">
              <tr><td colspan="4" class="table-loading">Lade Benutzer …</td></tr>
            </tbody>
          </table>
        </div>
      </section>

      <div class="admin-note">
        <span>${icons.shield}</span>
        <p>Der erste Admin wird beim Anlegen der Datenbank automatisch als
        <strong>haushalt-admin@co3d.eu</strong> eingetragen.</p>
      </div>
    </main>`;

  return layout({
    title: 'Benutzer · Haushalt',
    bodyClass: 'admin-page',
    auth,
    active: 'users',
    content,
    scripts: ['/admin.js'],
  });
}

function renderMessagePage({ title, heading, message, linkHref = '/login', linkLabel = 'Zur Anmeldung' }) {
  const content = `
    <main class="container narrow message-main">
      <section class="card message-card">
        <span class="message-icon">${icons.lock}</span>
        <p class="eyebrow">Haushalt</p>
        <h1>${escapeHtml(heading)}</h1>
        <p class="muted">${message}</p>
        <a class="btn btn-primary" href="${escapeHtml(linkHref)}">${escapeHtml(linkLabel)}</a>
      </section>
    </main>`;
  return layout({ title: `${title} · Haushalt`, bodyClass: 'message-page', content });
}

function renderForbidden() {
  return renderMessagePage({
    title: 'Kein Zugriff',
    heading: 'Kein Zugriff',
    message: 'Diese Seite ist nur für Admins freigeschaltet.',
    linkHref: '/',
    linkLabel: 'Zur Startseite',
  });
}

function renderConfirmError(message) {
  return renderMessagePage({
    title: 'Link ungültig',
    heading: 'Link ungültig oder abgelaufen',
    message: escapeHtml(message),
    linkHref: '/login',
    linkLabel: 'Neuen Link anfordern',
  });
}

module.exports = {
  escapeHtml,
  icons,
  renderLogin,
  renderApp,
  renderNotifications,
  renderAdmin,
  renderAdminSessions,
  renderSettings,
  renderForbidden,
  renderConfirmError,
  renderMessagePage,
  formatGermanDate,
};
