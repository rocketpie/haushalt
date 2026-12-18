'use strict';

const { formatGermanDate } = require('./util');
const { readAppVersion } = require('./config');

// Every packed image carries its CI version from ci/version.txt. Using it in
// the asset URL invalidates browser and service-worker caches on each deploy
// without a manually maintained asset version.
const ASSET_VERSION = readAppVersion();

function assetUrl(src) {
  const separator = src.includes('?') ? '&' : '?';
  return `${src}${separator}v=${ASSET_VERSION}`;
}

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
  checks: `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none"><rect x="3" y="3.3" width="7.2" height="7.2" rx="1.6" stroke="currentColor" stroke-width="1.8"/><path d="m4.8 6.7 1.5 1.5 2.3-2.3" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><rect x="3" y="13.5" width="7.2" height="7.2" rx="1.6" stroke="currentColor" stroke-width="1.8"/><path d="M14 7h7M14 17h7" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>`,
  book: `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none"><path d="M12 6.5C10 4.8 7.5 4 4 4v14c3.5 0 6 .8 8 2.5 2-1.7 4.5-2.5 8-2.5V4c-3.5 0-6 .8-8 2.5Z" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M12 6.5V20" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>`,
  history: `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none"><path d="M4.2 12a7.8 7.8 0 1 0 2.2-5.4L4 9" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><path d="M4 4v5h5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><path d="M12 8v4.2l2.8 1.7" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  bell: `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none"><path d="M18 9a6 6 0 1 0-12 0c0 6-2.2 7-2.2 7h16.4S18 15 18 9Z" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><path d="M10 20h4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>`,
  calendar: `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none"><rect x="3" y="5" width="18" height="16" rx="2" stroke="currentColor" stroke-width="1.8"/><path d="M8 3v4M16 3v4M3 10h18" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>`,
  users: `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none"><circle cx="9" cy="8" r="3.2" stroke="currentColor" stroke-width="1.8"/><path d="M3 20c0-3.2 2.7-5.5 6-5.5s6 2.3 6 5.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><path d="M15.5 5.3a3.2 3.2 0 0 1 0 5.9M17 14.8c2.4.5 4 2.4 4 5.2" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>`,
  shield: `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none"><path d="M12 3 5 6v5.5c0 4.4 2.9 7.8 7 9.5 4.1-1.7 7-5.1 7-9.5V6l-7-3Z" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="m9 12 2 2 4-4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  star: `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none"><path class="star-shape" d="m14.5 3.5 1.35 2.75 3.03.44-2.19 2.13.52 3.02-2.71-1.43-2.71 1.43.52-3.02-2.19-2.13 3.03-.44L14.5 3.5Z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="M3.5 20.5 9 15M6 12.5 8.5 10M11.5 18 13 16.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>`,
  mail: `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none"><rect x="3" y="5" width="18" height="14" rx="2" stroke="currentColor" stroke-width="1.8"/><path d="m4 7 8 6 8-6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  plus: `<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none"><path d="M12 5v14M5 12h14" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>`,
  trash: `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none"><path d="M4 7h16M9 7V4h6v3M6.5 7l.8 13h9.4l.8-13M10 11v5M14 11v5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  lock: `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none"><rect x="4.5" y="10" width="15" height="10.5" rx="2" stroke="currentColor" stroke-width="1.8"/><path d="M8 10V7.5a4 4 0 0 1 8 0V10" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>`,
  clock: `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none"><circle cx="12" cy="12" r="8.5" stroke="currentColor" stroke-width="1.8"/><path d="M12 7.5V12l3.2 2" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  device: `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none"><rect x="3" y="5" width="13" height="10" rx="1.8" stroke="currentColor" stroke-width="1.8"/><path d="M7 19h6M10 15v4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><rect x="17" y="9" width="4" height="9" rx="1.2" stroke="currentColor" stroke-width="1.6"/></svg>`,
  settings: `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none"><circle cx="12" cy="12" r="3" stroke="currentColor" stroke-width="1.8"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  sparkles: `<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none"><path d="m12 3 1.7 5.3L19 10l-5.3 1.7L12 17l-1.7-5.3L5 10l5.3-1.7L12 3Z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="m18.5 15 .6 1.9 1.9.6-1.9.6-.6 1.9-.6-1.9-1.9-.6 1.9-.6.6-1.9Z" fill="currentColor"/></svg>`,
};

function brand() {
  return `<a class="brand" href="/" aria-label="Haushalt Startseite"><span class="brand-mark">${icons.logo}</span><span class="brand-name">Haushalt</span></a>`;
}

function simpleHeader() {
  return `<header class="site-header site-header--simple"><div class="header-inner">${brand()}</div></header>`;
}

function appHeader(auth, active) {
  const navLink = (href, label, key, icon = '', iconOnly = false) =>
    `<a href="${href}" class="nav-link${active === key ? ' is-active' : ''}${
      iconOnly ? ' nav-link--icon' : ''
    }"${active === key ? ' aria-current="page"' : ''}${
      iconOnly ? ` aria-label="${label}" title="${label}"` : ''
    }>${icon ? `<span class="nav-icon">${icon}</span>` : ''}${
      iconOnly ? '' : `<span>${label}</span>`
    }</a>`;
  return `
    <header class="site-header">
      <div class="header-inner">
        ${brand()}
        <nav class="main-nav" aria-label="Hauptnavigation">
          ${navLink('/einkauf', 'Einkauf', 'shopping', icons.cart, true)}
          ${navLink('/todos', 'To-dos', 'todos', icons.checks, true)}
          ${navLink('/einkaeufe', 'Einkäufe', 'purchases', icons.book, true)}
          ${navLink('/aenderungen', 'Änderungen', 'changes', icons.history, true)}
          ${auth.isAdmin ? navLink('/admin/users', 'Admin', 'admin', icons.shield) : ''}
        </nav>
        <div class="account">
          <button type="button" id="feedback-open" class="nav-link nav-link--icon feedback-open"
                  aria-label="Problem melden" title="Problem melden">
            <span class="feedback-mark" aria-hidden="true">?!</span>
          </button>
          <a href="/einstellungen"
             class="nav-link nav-link--icon account-settings${active === 'settings' ? ' is-active' : ''}"
             aria-label="Einstellungen" title="Einstellungen"
             ${active === 'settings' ? 'aria-current="page"' : ''}><span class="nav-icon">${icons.settings}</span></a>
        </div>
      </div>
    </header>`;
}

function feedbackDialog() {
  return `
    <div id="feedback-modal" class="modal-backdrop" hidden>
      <form id="feedback-form" class="modal modal--form feedback-dialog" role="dialog"
            aria-modal="true" aria-labelledby="feedback-title">
        <h2 id="feedback-title">Problem melden</h2>
        <p>Was ist umständlich, kaputt oder soll anders funktionieren?</p>
        <div class="modal-form">
          <label class="field">
            <span>Beschreibung</span>
            <textarea id="feedback-text" name="text" rows="5" maxlength="5000" required
                      placeholder="Was ist umständlich / Fehler / wie soll es stattdessen sein?"></textarea>
          </label>
          <label class="field">
            <span>Screenshot (optional, PNG/JPEG/WebP, max. 5 MB)</span>
            <input type="file" id="feedback-screenshot" name="screenshot"
                   accept="image/png,image/jpeg,image/webp">
          </label>
          <label class="field">
            <span>Request-ID (optional)</span>
            <input type="text" id="feedback-request-id" name="request_id" maxlength="200"
                   placeholder="Aus der letzten Assistant-Fehlermeldung">
          </label>
          <p class="muted feedback-path">Aktueller Pfad: <span id="feedback-path"></span></p>
          <p id="feedback-status" class="notice" role="status" aria-live="polite" hidden></p>
        </div>
        <div class="modal-actions">
          <button type="button" class="btn btn-ghost" id="feedback-cancel">Abbrechen</button>
          <button type="submit" class="btn btn-primary" id="feedback-submit">Senden</button>
        </div>
      </form>
    </div>`;
}

function layout({ title = 'Haushalt', bodyClass = '', auth = null, active = '', content, scripts = [] }) {
  const isAuthed = Boolean(auth && auth.status === 'authorized');
  const allScripts = isAuthed && !scripts.includes('/feedback.js')
    ? [...scripts, '/feedback.js']
    : scripts;
  const scriptTags = allScripts
    .map((src) => `<script src="${escapeHtml(assetUrl(src))}" defer></script>`)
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
  <link rel="stylesheet" href="${escapeHtml(assetUrl('/styles.css'))}">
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
  ${isAuthed ? feedbackDialog() : ''}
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
                   <div><strong>Anmeldung angefragt.</strong><br>
                   Wir haben eine Anmeldung für <span class="nowrap">${escapeHtml(pendingEmail)}</span> angefragt.
                   Diese Seite meldet dich automatisch an, sobald die Anmeldung bestätigt wurde.</div>
                 </div>`
              : `<p class="muted login-intro">Gib deine E-Mail-Adresse ein. Registrierte Adressen
                 bekommen einen Link. Neue Adressen werden nach einer Anfrage freigegeben – kein Passwort nötig.</p>`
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

          <p class="fineprint">Neue Adressen werden vom Admin freigegeben. Ein Link ist
            ${ttlMinutes} Minuten gültig; eine offene Anfrage 24 Stunden.</p>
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

function shoppingSection() {
  return `
    <section class="list-section" id="einkauf" aria-label="Einkaufsliste">
      <div id="shopping-active" class="item-list" aria-live="polite"></div>
      <p id="shopping-empty" class="empty-state" hidden>Die Liste ist leer. Was fehlt?</p>
    </section>`;
}

function todoSection() {
  return `
    <section class="list-section" id="todos" aria-label="To-dos">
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

function composer(assistant, shopping) {
  const enabled = Boolean(assistant?.enabled);
  const demo = enabled && assistant.provider === 'mock';
  const kind = shopping ? 'shopping' : 'todos';
  const noun = shopping ? 'Artikel' : 'To-do';
  const placeholder = enabled
    ? `${noun} hinzufügen oder Assistent fragen …`
    : `${noun} hinzufügen …`;
  const suggestionList = shopping
    ? '<div id="composer-suggestions" class="composer-suggestions" role="listbox" hidden></div>'
    : '';
  const comboboxAttributes = shopping
    ? ' role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="composer-suggestions"'
    : '';

  return `
    <section class="composer" id="composer" aria-label="Neuer Eintrag">
      ${enabled ? '<div id="assistant-proposal" class="composer-proposal" aria-live="polite" hidden></div>' : ''}
      ${suggestionList}
      <form id="composer-form" class="composer-form" data-kind="${kind}" autocomplete="off">
        ${
          enabled
            ? `<button type="button" class="composer-icon" id="composer-ask" aria-label="Assistent fragen" title="${demo ? 'Assistent (Demo)' : 'Assistent'}">${icons.sparkles}</button>`
            : ''
        }
        <label class="sr-only" for="composer-text">${noun} hinzufügen${
          enabled ? ' oder Assistent fragen' : ''
        }</label>
        <input id="composer-text" name="text" type="text" maxlength="500"
               autocomplete="off"${comboboxAttributes} required
               placeholder="${placeholder}">
        <button type="submit" class="composer-send" id="composer-add" aria-label="${noun} hinzufügen" title="${noun} hinzufügen">${icons.plus}</button>
      </form>
    </section>`;
}

function renderApp({ auth, view = 'shopping', assistant = null }) {
  const shopping = view !== 'todos';
  const title = shopping ? 'Einkaufsliste' : 'To-dos';
  const countId = shopping ? 'shopping-count' : 'todo-count';
  const countLabel = shopping ? 'Offene Artikel' : 'Offene To-dos';

  const content = `
    <main class="container app-main app-main--list app-main--composer">
      <header class="page-title">
        <h1>${title}</h1>
        <span class="count-badge" id="${countId}" aria-label="${countLabel}">–</span>
      </header>

      ${
        shopping
          ? `<div class="list-actions">
               ${assistant?.enabled ? `<button type="button" class="btn btn-secondary btn-small" id="shopping-prepare">${icons.sparkles}<span>Einkauf vorbereiten</span></button>` : ''}
               <button type="button" class="btn btn-ghost btn-small" id="shopping-complete">Einkauf erledigt</button>
             </div>`
          : ''
      }

      <div class="list-page">
        ${shopping ? shoppingSection() : todoSection()}
      </div>
    </main>

    ${composer(assistant, shopping)}`;

  return layout({
    title: shopping ? 'Einkauf · Haushalt' : 'To-dos · Haushalt',
    bodyClass: 'app-page',
    auth,
    active: shopping ? 'shopping' : 'todos',
    content,
    scripts: ['/suggestions.js', '/push-client.js', '/app.js'],
  });
}

function siteHost(value) {
  try {
    return new URL(value).host;
  } catch {
    return '';
  }
}

function renderSettings({ auth, baseUrl = '', version = 'dev' }) {
  const host = siteHost(baseUrl);
  const content = `
    <main class="container narrow app-main settings-main">
      <section class="page-intro">
        <div>
          <p class="eyebrow">Dein Konto</p>
          <h1>Einstellungen</h1>
          <p class="muted">Profil, Erinnerungen, Geräte und Mitteilungen für ${escapeHtml(auth.email)}.</p>
        </div>
      </section>

      <section class="card">
        <div class="card-head card-head--plain">
          <span class="card-icon card-icon--green">${icons.users}</span>
          <div class="card-title">
            <h2>Name</h2>
            <p>So spricht dich der Assistent an und so erscheinst du in den Änderungen.</p>
          </div>
        </div>

        <form id="name-form" class="settings-form">
          <label class="field field--name" for="name-input">
            <span>Dein Name</span>
            <input type="text" id="name-input" name="name" maxlength="120" autocomplete="given-name">
          </label>
          <div class="settings-actions">
            <button type="submit" class="btn btn-primary" id="name-save">Speichern</button>
          </div>
        </form>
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
          <span class="card-icon card-icon--amber">${icons.star}</span>
          <div class="card-title">
            <h2>Favoriten</h2>
            <p>Artikel, die du auf der Einkaufsliste mit einem Stern markiert hast.</p>
          </div>
        </div>

        <div id="favorite-list" class="favorite-list" aria-live="polite">
          <p class="session-empty">Favoriten werden geladen …</p>
        </div>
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

      ${notificationsSection()}

      <section class="card account-actions">
        <div class="card-head card-head--plain">
          <span class="card-icon card-icon--amber">${icons.lock}</span>
          <div class="card-title">
            <h2>Konto</h2>
            <p>Abmelden gilt nur für dieses Gerät.</p>
          </div>
        </div>
        <form method="post" action="/logout">
          <button type="submit" class="btn btn-ghost">Abmelden</button>
        </form>
      </section>

      <footer class="app-footer settings-footer">
        <span>${icons.lock} Eure Daten liegen in einer SQLite-Datei.</span>
        <span>Version ${escapeHtml(version)}</span>
        ${host ? `<a href="${escapeHtml(baseUrl)}">${escapeHtml(host)}</a>` : ''}
      </footer>
    </main>`;

  return layout({
    title: 'Einstellungen · Haushalt',
    bodyClass: 'app-page settings-page',
    auth,
    active: 'settings',
    content,
    scripts: ['/push-client.js', '/notifications.js', '/settings.js'],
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
        <div class="admin-nav-actions">
          <a class="btn btn-secondary" href="/admin/users">Benutzer</a>
          <a class="btn btn-secondary" href="/admin/issues">Meldungen</a>
        </div>
      </section>

      <section class="card">
        <div class="card-head card-head--plain">
          <span class="card-icon card-icon--amber">${icons.clock}</span>
          <div class="card-title">
            <h2>Offene Anmeldeanfragen</h2>
            <p>Pro Adresse gruppiert. Neue Adressen werden beim Freigeben angelegt.</p>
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
        <p>Eine Anmeldeanfrage freizugeben meldet alle offenen Browser dieser Adresse
        sofort an; unbekannte Adressen werden dabei als Nutzer angelegt. Sitzungen
        laufen nach einem Jahr ab und können jederzeit beendet werden.</p>
      </div>
    </main>`;

  return layout({
    title: 'Sitzungen · Haushalt',
    bodyClass: 'admin-page',
    auth,
    active: 'admin',
    content,
    scripts: ['/admin-sessions.js'],
  });
}

function renderAdminIssues({ auth }) {
  const content = `
    <main class="container narrow app-main issues-main">
      <section class="page-intro">
        <div>
          <p class="eyebrow">Administration</p>
          <h1>Meldungen & Logs</h1>
          <p class="muted">Rolling-Einträge verschwinden nach 7 Tagen. Gespeicherte Meldungen bleiben bis zum Löschen.</p>
        </div>
        <div class="admin-nav-actions">
          <a class="btn btn-secondary" href="/admin/users">Benutzer</a>
          <a class="btn btn-secondary" href="/admin/sessions">Sitzungen</a>
        </div>
      </section>

      <div class="issue-tabs" role="tablist" aria-label="Log-Art">
        <button type="button" class="issue-tab is-active" data-retention="manual" role="tab"
                aria-selected="true">Zur Prüfung</button>
        <button type="button" class="issue-tab" data-retention="rolling" role="tab"
                aria-selected="false">Rolling (7 Tage)</button>
      </div>

      <div class="issue-layout">
        <div id="issue-list" class="issue-list" aria-live="polite">
          <p class="session-empty">Meldungen werden geladen …</p>
        </div>
        <div id="issue-detail" class="card issue-detail" aria-live="polite">
          <p class="muted">Wähle links einen Eintrag.</p>
        </div>
      </div>
    </main>`;

  return layout({
    title: 'Meldungen · Haushalt',
    bodyClass: 'admin-page',
    auth,
    active: 'admin',
    content,
    scripts: ['/admin-issues.js'],
  });
}

function notificationsSection() {
  return `
    <section class="settings-section" id="mitteilungen" aria-label="Mitteilungen">
      <div class="page-intro settings-subhead">
        <div>
          <p class="eyebrow">Mitteilungen</p>
          <h2>Benachrichtigungen</h2>
          <p class="muted">Prüfe den Status, behebe Blockaden und schicke eine Testnachricht.</p>
        </div>
      </div>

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
    </section>`;
}

function renderPurchases({ auth }) {
  const content = `
    <main class="container narrow app-main">
      <section class="page-intro">
        <div>
          <p class="eyebrow">Geschichte</p>
          <h1>Einkäufe</h1>
          <p class="muted">Alle abgeschlossenen Einkäufe mit Markt, Preis und Artikeln.</p>
        </div>
      </section>

      <div id="purchase-list" class="purchase-list" aria-live="polite">
        <p class="empty-state">Einkäufe werden geladen …</p>
      </div>
    </main>`;

  return layout({
    title: 'Einkäufe · Haushalt',
    bodyClass: 'app-page purchases-page',
    auth,
    active: 'purchases',
    content,
    scripts: ['/purchases.js'],
  });
}

function renderChanges({ auth }) {
  const content = `
    <main class="container narrow app-main">
      <section class="page-intro">
        <div>
          <p class="eyebrow">Einkaufsliste</p>
          <h1>Änderungen</h1>
          <p class="muted">Wer wann was geändert hat. Jede Änderung lässt sich zurücknehmen.</p>
        </div>
      </section>

      <div id="change-list" class="change-list" aria-live="polite">
        <p class="empty-state">Änderungen werden geladen …</p>
      </div>
    </main>`;

  return layout({
    title: 'Änderungen · Haushalt',
    bodyClass: 'app-page changes-page',
    auth,
    active: 'changes',
    content,
    scripts: ['/changes.js'],
  });
}

function renderAdmin({ auth, adminEmail = '' }) {
  const content = `
    <main class="container narrow app-main">
      <section class="page-intro">
        <div>
          <p class="eyebrow">Administration</p>
          <h1>Benutzer & Freigaben</h1>
          <p class="muted">Nur Adressen auf dieser Liste können sich anmelden.</p>
        </div>
        <div class="admin-nav-actions">
          <a class="btn btn-secondary" href="/admin/sessions">Sitzungen</a>
          <a class="btn btn-secondary" href="/admin/issues">Meldungen</a>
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
        <p>Der erste Admin wird beim Anlegen der Datenbank automatisch eingetragen${
          adminEmail ? `: <strong>${escapeHtml(adminEmail)}</strong>` : ' (ADMIN_EMAIL)'
        }.</p>
      </div>
    </main>`;

  return layout({
    title: 'Benutzer · Haushalt',
    bodyClass: 'admin-page',
    auth,
    active: 'admin',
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
  renderPurchases,
  renderChanges,
  renderAdmin,
  renderAdminIssues,
  renderAdminSessions,
  renderSettings,
  renderForbidden,
  renderConfirmError,
  renderMessagePage,
  formatGermanDate,
};
