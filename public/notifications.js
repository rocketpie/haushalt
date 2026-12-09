'use strict';

// Troubleshooting UI for Web Push. All capability decisions come from
// push-client.js; this file only turns the detected state into copy, next steps
// and actions (activate, copy link, reset, send a test notification).

(() => {
  const P = window.HaushaltPush;
  if (!P) return;

  const $ = (selector) => document.querySelector(selector);

  const ICONS = {
    bell: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none"><path d="M18 9a6 6 0 1 0-12 0c0 6-2.2 7-2.2 7h16.4S18 15 18 9Z" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><path d="M10 20h4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
    check: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none"><path d="M20 6.5 9.4 17.1 4 11.7" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    alert: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none"><path d="M12 4 2.8 20h18.4L12 4Z" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M12 10v4.2M12 17.2h.01" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/></svg>',
  };

  const els = {
    card: $('#status-card'),
    icon: $('#status-icon'),
    kicker: $('#status-kicker'),
    title: $('#status-title'),
    text: $('#status-text'),
    enable: $('#btn-enable'),
    copy: $('#btn-copy'),
    refresh: $('#btn-refresh'),
    hint: $('#action-hint'),
    testCard: $('#test-card'),
    testButton: $('#btn-test'),
    testStatus: $('#test-status'),
    guide: $('#guide'),
    guideSubtitle: $('#guide-subtitle'),
    diagList: $('#diag-list'),
    reset: $('#btn-reset'),
    toast: $('#toast'),
  };

  const STATUS = {
    'can-ask': {
      tone: 'normal',
      icon: 'bell',
      kicker: 'Bereit',
      title: 'Benachrichtigungen aktivieren',
      text: 'Dieses Gerät unterstützt Push. Erlaube die Benachrichtigungen, damit Erinnerungen ankommen.',
    },
    'granted-no-sub': {
      tone: 'warn',
      icon: 'bell',
      kicker: 'Fast fertig',
      title: 'Erlaubt, aber noch nicht abonniert',
      text: 'Die Berechtigung ist da, das Geräte-Abo fehlt noch. Stelle es mit einem Klick her.',
    },
    active: {
      tone: 'active',
      icon: 'check',
      kicker: 'Aktiv',
      title: 'Benachrichtigungen sind aktiv',
      text: 'Dieses Gerät ist beim Server registriert und darf Erinnerungen empfangen.',
    },
    blocked: {
      tone: 'danger',
      icon: 'alert',
      kicker: 'Blockiert',
      title: 'Benachrichtigungen sind blockiert',
      text: 'Die Berechtigung wurde abgelehnt. Das lässt sich nur in den Einstellungen wieder ändern.',
    },
    'ios-add-to-home': {
      tone: 'warn',
      icon: 'alert',
      kicker: 'iPhone / iPad',
      title: 'Zuerst zum Home-Bildschirm',
      text: 'iOS erlaubt Push nur für Web-Apps auf dem Home-Bildschirm. Ein normaler Safari-Tab kann keine Benachrichtigungen empfangen.',
    },
    'ios-wrong-browser': {
      tone: 'warn',
      icon: 'alert',
      kicker: 'iPhone / iPad',
      title: 'Dieser Browser kann es nicht',
      text: 'Auf dem iPhone funktionieren Push-Benachrichtigungen nur in Safari. Firefox, Opera, Chrome und Edge können die Funktion dort nicht anbieten.',
    },
    'ios-too-old': {
      tone: 'danger',
      icon: 'alert',
      kicker: 'iOS zu alt',
      title: 'iOS 16.4 oder neuer nötig',
      text: 'Bitte aktualisiere dein Gerät unter Einstellungen → Allgemein → Softwareupdate.',
    },
    insecure: {
      tone: 'danger',
      icon: 'alert',
      kicker: 'Verbindung',
      title: 'HTTPS erforderlich',
      text: 'Push funktioniert nur über eine sichere Verbindung.',
    },
    unsupported: {
      tone: 'danger',
      icon: 'alert',
      kicker: 'Nicht unterstützt',
      title: 'Dieser Browser kann kein Web-Push',
      text: 'Es fehlt die Push- oder Service-Worker-Unterstützung. Nutze einen aktuellen Browser.',
    },
    error: {
      tone: 'danger',
      icon: 'alert',
      kicker: 'Fehler',
      title: 'Prüfung fehlgeschlagen',
      text: 'Der Status konnte nicht ermittelt werden. Lade die Seite neu oder versuche es erneut.',
    },
  };

  const GUIDES = {
    active: `
      <ol class="steps">
        <li>Benachrichtigungen sind auf diesem Gerät <strong>erlaubt</strong> und beim Server registriert.</li>
        <li>Sende über den Button oben eine <strong>Testnachricht</strong>.</li>
        <li>Kommt sie nicht an, arbeite die Liste „Wenn nichts ankommt“ ab.</li>
      </ol>`,
    'can-ask': `
      <ol class="steps">
        <li>Tippe auf <strong>„Benachrichtigungen aktivieren“</strong>.</li>
        <li>Bestätige die Nachfrage des Systems mit <strong>„Erlauben“</strong>.</li>
        <li>Sende anschließend eine Testnachricht.</li>
      </ol>
      <p class="guide-note">Der Systemdialog erscheint nur nach einem echten Klick – deshalb gibt es kein automatisches Popup beim Laden.</p>`,
    'granted-no-sub': `
      <ol class="steps">
        <li>Tippe auf <strong>„Abo herstellen“</strong>.</li>
        <li>Die Berechtigung ist bereits erteilt, es wird nur noch das Geräte-Abo angelegt.</li>
        <li>Sende anschließend eine Testnachricht.</li>
      </ol>`,
    blocked: `
      <ol class="steps">
        <li>Öffne <strong>Einstellungen → Mitteilungen → Haushalt</strong>.</li>
        <li>Schalte <strong>„Mitteilungen erlauben“</strong> ein.</li>
        <li>Tippe hier auf <strong>„Erneut prüfen“</strong>.</li>
      </ol>
      <p class="guide-note">„Haushalt“ erscheint in den Einstellungen erst, wenn die Seite als Web-App auf dem Home-Bildschirm liegt und mindestens einmal geöffnet wurde.</p>`,
    'ios-add-to-home': `
      <ol class="steps">
        <li>Tippe in Safari auf <strong>Teilen</strong> (Symbol mit Pfeil nach oben).</li>
        <li>Wähle <strong>„Zum Home-Bildschirm“</strong>.</li>
        <li>Lass <strong>„Als Web-App öffnen“</strong> eingeschaltet und tippe auf <strong>„Hinzufügen“</strong>.</li>
        <li>Öffne Haushalt über das <strong>neue Icon</strong> – nicht im Safari-Tab.</li>
        <li>Tippe dort auf <strong>„Benachrichtigungen aktivieren“</strong> und erlaube sie.</li>
      </ol>
      <p class="guide-note">Du bleibst angemeldet: Die Web-App teilt sich die Anmeldung mit Safari.</p>`,
    'ios-wrong-browser': `
      <ol class="steps">
        <li>Tippe auf <strong>„Link kopieren“</strong>.</li>
        <li>Öffne <strong>Safari</strong> und rufe die Adresse auf.</li>
        <li>Melde dich dort an, falls nötig.</li>
        <li>Teilen → <strong>„Zum Home-Bildschirm“</strong> → „Als Web-App öffnen“.</li>
        <li>Öffne die Web-App über das Icon und aktiviere Benachrichtigungen.</li>
      </ol>
      <p class="guide-note">Ein Browserwechsel ist auf dem iPhone leider nötig: Nur Safari erhält Zugriff auf Apples Push-System. Deine Listen und To-dos bleiben erhalten.</p>
      <details class="explain">
        <summary>Warum funktionieren Firefox und Opera auf dem iPhone nicht?</summary>
        <p>Auf iOS müssen alle Browser Apples WebKit-Engine nutzen. Apple gibt die Push-Schnittstelle aber nur an Safari und an Web-Apps auf dem Home-Bildschirm weiter. Firefox, Opera, Chrome und Edge können Web-Push dort deshalb gar nicht anbieten – unabhängig von den Einstellungen.</p>
      </details>`,
    'ios-too-old': `
      <ol class="steps">
        <li>Öffne <strong>Einstellungen → Allgemein → Softwareupdate</strong>.</li>
        <li>Installiere iOS 16.4 oder neuer.</li>
        <li>Öffne Haushalt erneut und prüfe den Status.</li>
      </ol>`,
    insecure: `
      <ol class="steps">
        <li>Rufe die Seite über <strong>https://</strong> auf.</li>
        <li>Prüfe, ob das Zertifikat gültig ist.</li>
        <li>Tippe auf „Erneut prüfen“.</li>
      </ol>`,
    unsupported: `
      <ol class="steps">
        <li>Nutze einen aktuellen Browser: Safari, Chrome, Edge oder Firefox (Desktop bzw. Android).</li>
        <li>Auf dem iPhone ist zusätzlich der Home-Bildschirm nötig.</li>
        <li>In-App-Browser (Instagram, Facebook, Messenger) unterstützen Push nicht – öffne die Seite im echten Browser.</li>
      </ol>
      <p class="guide-note">Auf dem Desktop muss der Browser laufen, damit Benachrichtigungen ankommen. Ein installierter Browser bzw. eine installierte Web-App darf nicht vollständig beendet sein.</p>`,
    error: `
      <ol class="steps">
        <li>Lade die Seite neu.</li>
        <li>Tippe auf „Erneut prüfen“.</li>
        <li>Bleibt der Fehler, prüfe die technischen Details unten.</li>
      </ol>`,
  };

  const CHECKLIST = [
    'Sind Mitteilungen für <strong>Haushalt</strong> in den Systemeinstellungen erlaubt?',
    'Ist ein Fokus- oder Nicht-stören-Modus aktiv, der die App stummschaltet?',
    'Verzögert „Mitteilungen bündeln“ die Zustellung? Für wichtige Apps auf „Sofort“ stellen.',
    'Wurde die Seite wirklich über das Home-Bildschirm-Icon geöffnet (nicht im Safari-Tab)?',
    (host) =>
      `Wird immer dieselbe Adresse verwendet? <code>${host}</code> und <code>www.${host}</code> sind verschiedene Ursprünge.`,
    'Läuft der Browser auf dem Desktop noch? Beendete Browser erhalten keine Push-Nachrichten.',
    'Nach einem iOS-Update: Web-App einmal öffnen und den Status erneut prüfen.',
  ];

  let current = {
    env: P.detect(),
    state: 'can-ask',
    subscription: null,
    server: null,
    swRegistered: false,
  };
  let busy = false;
  let toastTimer = null;

  async function api(path, { method = 'GET', body } = {}) {
    const response = await fetch(path, {
      method,
      headers: {
        Accept: 'application/json',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: 'no-store',
    });

    const data = await response.json().catch(() => ({}));
    if (response.status === 401) {
      window.location.assign('/login');
      throw new Error('Bitte melde dich erneut an.');
    }
    if (!response.ok) {
      throw new Error(data.error || 'Die Anfrage ist fehlgeschlagen.');
    }
    return data;
  }

  function toast(message, tone = 'info') {
    if (!els.toast) return;
    els.toast.textContent = message;
    els.toast.className = `toast toast--${tone}`;
    els.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      els.toast.hidden = true;
    }, 4200);
  }

  function hint(message, tone = 'info') {
    if (!els.hint) return;
    els.hint.textContent = message;
    els.hint.hidden = !message;
    els.hint.dataset.tone = tone;
  }

  function permissionLabel(permission) {
    if (permission === 'granted') return 'erlaubt';
    if (permission === 'denied') return 'blockiert';
    if (permission === 'default') return 'noch nicht gefragt';
    return 'nicht verfügbar';
  }

  function endpointHost(endpoint) {
    try {
      return new URL(endpoint).host;
    } catch {
      return 'unbekannter Dienst';
    }
  }

  function paint() {
    const { env, state, subscription, server } = current;
    const status = STATUS[state] || STATUS.error;
    const knownState = STATUS[state] ? state : 'error';

    if (els.card) {
      els.card.className = `status-card status-card--${status.tone}`;
    }
    if (els.icon) els.icon.innerHTML = ICONS[status.icon] || ICONS.bell;
    if (els.kicker) els.kicker.textContent = status.kicker;
    if (els.title) els.title.textContent = status.title;
    if (els.text) els.text.textContent = status.text;
    if (els.guide) els.guide.innerHTML = GUIDES[knownState] || GUIDES.error;
    if (els.guideSubtitle) {
      els.guideSubtitle.textContent = env.ios
        ? 'Anleitung für iPhone und iPad'
        : 'Anleitung für dieses Gerät';
    }

    const canEnable = knownState === 'can-ask' || knownState === 'granted-no-sub';
    if (els.enable) {
      els.enable.hidden = !canEnable;
      els.enable.textContent =
        knownState === 'granted-no-sub' ? 'Abo herstellen' : 'Benachrichtigungen aktivieren';
    }
    if (els.copy) {
      els.copy.hidden = !(knownState === 'ios-wrong-browser' || knownState === 'ios-add-to-home');
    }
    if (els.testCard) els.testCard.hidden = knownState !== 'active';
    if (els.reset) els.reset.hidden = !subscription;
    if (els.testStatus && knownState !== 'active') {
      els.testStatus.textContent = '';
    }

    // Diagnostic detail that is only known after checking the server.
    if (els.text && knownState === 'active' && server) {
      const count = server.subscriptionCount;
      els.text.textContent = `Dieses Gerät ist registriert. Für dein Konto sind ${count} ${
        count === 1 ? 'Gerät' : 'Geräte'
      } beim Server hinterlegt.`;
    }

    renderDiagnostics();
  }

  function renderDiagnostics() {
    if (!els.diagList) return;
    const { env, subscription, server, swRegistered } = current;

    const device = env.ios
      ? `${env.ipados ? 'iPad' : 'iPhone'}${env.iosVersion ? ` · iOS ${env.iosVersion}` : ''}`
      : 'Desktop / Android';
    const mode = env.standalone ? (env.ios ? 'Web-App' : 'installiert') : 'Tab';

    const rows = [
      ['Gerät', device],
      ['Browser', `${env.browserLabel} · ${mode}`],
      ['Verbindung', env.secureContext ? 'HTTPS' : 'Nicht sicher (HTTP)'],
      ['Push-API', env.pushAvailable ? 'verfügbar' : 'nicht verfügbar'],
      [
        'Service Worker',
        env.workerAvailable ? (swRegistered ? 'registriert' : 'verfügbar') : 'nicht verfügbar',
      ],
      ['Berechtigung', permissionLabel(env.permission)],
      [
        'Abo auf diesem Gerät',
        subscription ? `aktiv · ${endpointHost(subscription.endpoint)}` : 'nicht vorhanden',
      ],
      ['Abos am Server', server ? String(server.subscriptionCount) : 'unbekannt'],
    ];

    if (server) {
      const reminderTime = server.reminderTime || `${server.reminderHour}:00`;
      rows.push(['Erinnerungen', `ab ${reminderTime} Uhr (${server.timezone})`]);
    }

    els.diagList.replaceChildren(
      ...rows.map(([label, value]) => {
        const row = document.createElement('div');
        row.className = 'diag-row';
        const dt = document.createElement('dt');
        dt.textContent = label;
        const dd = document.createElement('dd');
        dd.textContent = value;
        row.append(dt, dd);
        return row;
      }),
    );
  }

  function renderChecklist() {
    const list = $('#checklist');
    if (!list) return;
    const host = String(window.location.host || '');
    const escapedHost = host.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
    list.innerHTML = CHECKLIST.map((item) =>
      `<li>${typeof item === 'function' ? item(escapedHost) : item}</li>`,
    ).join('');
  }

  async function refresh() {
    const env = P.detect();
    let state = P.guideState(env);
    let subscription = null;
    let swRegistered = false;

    if (state === 'granted' || state === 'can-ask' || state === 'blocked') {
      try {
        const registration = await P.register();
        swRegistered = true;
        subscription = await registration.pushManager.getSubscription();
      } catch (error) {
        console.warn('[notifications] Service Worker:', error);
      }
    }

    if (state === 'granted') state = subscription ? 'active' : 'granted-no-sub';

    let server = null;
    try {
      server = await api('/api/push/status');
    } catch (error) {
      console.warn('[notifications] Status:', error);
    }

    current = { env, state, subscription, server, swRegistered };
    paint();
  }

  function setBusy(value) {
    busy = value;
    for (const button of [els.enable, els.copy, els.refresh, els.testButton, els.reset]) {
      if (!button) continue;
      button.disabled = value;
      button.classList.toggle('is-busy', value);
    }
  }

  async function enablePush() {
    if (busy) return;
    setBusy(true);
    hint('');
    try {
      // Permission prompts must be the result of a user gesture.
      let permission = Notification.permission;
      if (permission === 'default') {
        permission = await Notification.requestPermission();
      }
      if (permission !== 'granted') {
        hint('Die Berechtigung wurde nicht erteilt. Ändere das in den Einstellungen und prüfe erneut.', 'warn');
        await refresh();
        return;
      }

      const config = await api('/api/push/config');
      const registration = await P.register();
      let subscription = await registration.pushManager.getSubscription();
      if (!subscription) {
        subscription = await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: P.urlBase64ToUint8Array(config.publicKey),
        });
      }
      await api('/api/push/subscribe', {
        method: 'POST',
        body: { subscription: subscription.toJSON() },
      });
      await refresh();
      toast('Benachrichtigungen aktiviert.', 'success');
    } catch (error) {
      hint(error.message, 'error');
      toast(error.message, 'error');
    } finally {
      setBusy(false);
    }
  }

  async function resetSubscription() {
    if (busy) return;
    const ok = window.confirm(
      'Abo auf diesem Gerät zurücksetzen? Danach kannst du Benachrichtigungen neu aktivieren.',
    );
    if (!ok) return;

    setBusy(true);
    try {
      const registration = await P.register();
      const subscription = await registration.pushManager.getSubscription();
      if (subscription) {
        try {
          await api('/api/push/unsubscribe', {
            method: 'POST',
            body: { endpoint: subscription.endpoint },
          });
        } catch {
          // The local unsubscribe below is the important part.
        }
        await subscription.unsubscribe();
      }
      await refresh();
      toast('Abo zurückgesetzt.', 'success');
    } catch (error) {
      toast(error.message, 'error');
    } finally {
      setBusy(false);
    }
  }

  async function sendTest() {
    if (busy) return;
    setBusy(true);
    if (els.testStatus) {
      els.testStatus.textContent = 'Wird gesendet …';
      els.testStatus.className = 'test-status';
    }
    try {
      const result = await api('/api/push/test', { method: 'POST' });
      const sent = Number(result.sent) || 0;
      const total = Number(result.total) || 0;
      const failed = Number(result.failed) || 0;

      if (sent > 0) {
        if (els.testStatus) {
          els.testStatus.textContent = `An ${sent} von ${total} ${
            total === 1 ? 'Gerät' : 'Geräten'
          } gesendet.`;
          els.testStatus.className = 'test-status test-status--ok';
        }
        toast('Testbenachrichtigung gesendet.', 'success');
      } else {
        if (els.testStatus) {
          els.testStatus.textContent = `Zustellung fehlgeschlagen (${failed} von ${total}). Prüfe die Einstellungen unten.`;
          els.testStatus.className = 'test-status test-status--error';
        }
        toast('Die Testnachricht konnte nicht zugestellt werden.', 'error');
      }
    } catch (error) {
      if (els.testStatus) {
        els.testStatus.textContent = error.message;
        els.testStatus.className = 'test-status test-status--error';
      }
      toast(error.message, 'error');
    } finally {
      setBusy(false);
    }
  }

  async function copyLink() {
    const url = `${window.location.origin}/`;
    try {
      await navigator.clipboard.writeText(url);
      hint(`Link kopiert: ${url}`, 'success');
    } catch {
      window.prompt('Link kopieren:', url);
    }
  }

  els.enable?.addEventListener('click', enablePush);
  els.testButton?.addEventListener('click', sendTest);
  els.reset?.addEventListener('click', resetSubscription);
  els.copy?.addEventListener('click', copyLink);
  els.refresh?.addEventListener('click', async () => {
    setBusy(true);
    hint('');
    try {
      await refresh();
      hint('Status aktualisiert.', 'success');
    } catch (error) {
      current = { ...current, state: 'error' };
      paint();
      hint(error.message, 'error');
    } finally {
      setBusy(false);
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    refresh().catch((error) => console.warn('[notifications]', error));
  });

  P.onDisplayModeChange(() => {
    refresh().catch((error) => console.warn('[notifications]', error));
  });

  renderChecklist();
  refresh().catch((error) => {
    console.warn('[notifications]', error);
    current = { ...current, state: 'error' };
    paint();
  });
})();
