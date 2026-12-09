'use strict';

(() => {
  const form = document.getElementById('reminder-form');
  if (!form) return;

  const timeInput = document.getElementById('reminder-time');
  const saveButton = document.getElementById('reminder-save');
  const resetButton = document.getElementById('reminder-reset');
  const hint = document.getElementById('reminder-hint');
  const nameForm = document.getElementById('name-form');
  const nameInput = document.getElementById('name-input');
  const nameSave = document.getElementById('name-save');
  const sessionList = document.getElementById('session-list');
  const favoriteList = document.getElementById('favorite-list');
  const toastEl = document.getElementById('toast');
  let toastTimer = null;

  function toast(message, tone = 'info') {
    if (!toastEl) return;
    toastEl.textContent = message;
    toastEl.className = `toast toast--${tone}`;
    toastEl.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastEl.hidden = true;
    }, 3800);
  }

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
    if (!response.ok) throw new Error(data.error || 'Die Anfrage ist fehlgeschlagen.');
    return data;
  }

  function el(tag, className = '', text = '') {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== '') node.textContent = text;
    return node;
  }

  function formatDateTime(value) {
    if (!value) return '';
    try {
      return new Intl.DateTimeFormat('de-DE', {
        dateStyle: 'medium',
        timeStyle: 'short',
      }).format(new Date(value));
    } catch {
      return value;
    }
  }

  function describeDevice(userAgent) {
    if (!userAgent) return 'Unbekanntes Gerät';
    const os = /iPhone/i.test(userAgent)
      ? 'iPhone'
      : /iPad/i.test(userAgent)
        ? 'iPad'
        : /Android/i.test(userAgent)
          ? 'Android'
          : /Windows/i.test(userAgent)
            ? 'Windows'
            : /Mac OS X|Macintosh/i.test(userAgent)
              ? 'Mac'
              : /Linux/i.test(userAgent)
                ? 'Linux'
                : 'Gerät';
    const browser = /Edg\//i.test(userAgent)
      ? 'Edge'
      : /Firefox\//i.test(userAgent)
        ? 'Firefox'
        : /Chrome\/|CriOS\//i.test(userAgent)
          ? 'Chrome'
          : /Safari\//i.test(userAgent)
            ? 'Safari'
            : 'Browser';
    return `${browser} · ${os}`;
  }

  function renderSessions(sessions, currentSessionId) {
    sessionList.replaceChildren();

    if (sessions.length === 0) {
      sessionList.append(el('p', 'session-empty', 'Keine aktiven Sitzungen.'));
      return;
    }

    for (const session of sessions) {
      const current = session.id === currentSessionId;
      const row = el('div', `session-row${current ? ' is-current' : ''}`);

      const main = el('div', 'session-main');
      const title = el('div', 'session-title');
      title.append(el('span', 'session-device', describeDevice(session.user_agent)));
      if (current) title.append(el('span', 'role-badge role-badge--admin', 'Dieses Gerät'));

      const details = el('div', 'session-meta');
      details.append(
        el('span', '', `Angemeldet: ${formatDateTime(session.authorized_at || session.created_at)}`),
        el('span', '', `Zuletzt aktiv: ${formatDateTime(session.last_seen_at) || '–'}`),
        el('span', '', `Läuft ab: ${formatDateTime(session.expires_at)}`),
      );
      main.append(title, details);
      if (session.user_agent) main.title = session.user_agent;

      const button = el('button', 'btn btn-ghost btn-small', current ? 'Abmelden' : 'Beenden');
      button.type = 'button';
      button.addEventListener('click', async () => {
        const message = current
          ? 'Diese Sitzung beenden? Du wirst auf diesem Gerät abgemeldet.'
          : 'Diese Sitzung wirklich beenden?';
        if (!window.confirm(message)) return;

        button.disabled = true;
        try {
          const result = await api(`/api/sessions/${session.id}`, { method: 'DELETE' });
          if (result.current) {
            window.location.assign('/login');
            return;
          }
          await loadSessions();
          toast('Sitzung beendet.', 'success');
        } catch (error) {
          button.disabled = false;
          toast(error.message, 'error');
        }
      });

      row.append(main, button);
      sessionList.append(row);
    }
  }

  async function loadSessions() {
    try {
      const data = await api('/api/sessions');
      renderSessions(data.sessions, data.currentSessionId);
    } catch (error) {
      sessionList.replaceChildren(el('p', 'session-empty', error.message));
    }
  }

  function renderFavorites(favorites) {
    if (!favoriteList) return;
    favoriteList.replaceChildren();
    if (favorites.length === 0) {
      favoriteList.append(
        el('p', 'session-empty', 'Noch keine Favoriten. Tippe auf der Einkaufsliste auf den Stern.'),
      );
      return;
    }

    for (const name of favorites) {
      const row = el('div', 'favorite-row');
      row.append(el('span', 'favorite-name', name));
      const remove = el('button', 'btn btn-ghost btn-small', 'Entfernen');
      remove.type = 'button';
      remove.addEventListener('click', async () => {
        remove.disabled = true;
        try {
          const data = await api('/api/favorites', {
            method: 'DELETE',
            body: { name },
          });
          renderFavorites(data.favorites);
          toast('Favorit entfernt.', 'success');
        } catch (error) {
          remove.disabled = false;
          toast(error.message, 'error');
        }
      });
      row.append(remove);
      favoriteList.append(row);
    }
  }

  async function loadFavorites() {
    if (!favoriteList) return;
    try {
      const data = await api('/api/favorites');
      renderFavorites(data.favorites);
    } catch (error) {
      favoriteList.replaceChildren(el('p', 'session-empty', error.message));
    }
  }

  function showSettings(settings) {
    if (nameInput) nameInput.value = settings.name || '';
    timeInput.value = settings.reminderTime;
    if (hint) {
      hint.textContent = settings.customReminderTime
        ? `Deine Erinnerungen kommen um ${settings.reminderTime} Uhr (${settings.timezone}).`
        : `Standard: ${settings.defaultReminderTime} Uhr (${settings.timezone}). Du kannst eine eigene Uhrzeit speichern.`;
    }
  }

  async function loadSettings() {
    try {
      showSettings(await api('/api/settings'));
    } catch (error) {
      toast(error.message, 'error');
    }
  }

  nameForm?.addEventListener('submit', async (event) => {
    event.preventDefault();
    nameSave.disabled = true;
    try {
      const settings = await api('/api/settings', {
        method: 'PATCH',
        body: { name: nameInput.value.trim() },
      });
      showSettings(settings);
      toast('Name gespeichert.', 'success');
    } catch (error) {
      toast(error.message, 'error');
    } finally {
      nameSave.disabled = false;
    }
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!timeInput.value) {
      toast('Bitte wähle eine Uhrzeit.', 'error');
      return;
    }

    saveButton.disabled = true;
    try {
      const settings = await api('/api/settings', {
        method: 'PATCH',
        body: { reminder_time: timeInput.value },
      });
      showSettings(settings);
      toast('Erinnerungszeit gespeichert.', 'success');
    } catch (error) {
      toast(error.message, 'error');
    } finally {
      saveButton.disabled = false;
    }
  });

  resetButton?.addEventListener('click', async () => {
    resetButton.disabled = true;
    try {
      const settings = await api('/api/settings', {
        method: 'PATCH',
        body: { reminder_time: null },
      });
      showSettings(settings);
      toast('Standard-Erinnerungszeit aktiv.', 'success');
    } catch (error) {
      toast(error.message, 'error');
    } finally {
      resetButton.disabled = false;
    }
  });

  loadSettings();
  loadSessions();
  loadFavorites();
})();
