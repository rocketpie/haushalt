'use strict';

(() => {
  const sessionList = document.getElementById('session-list');
  const pendingList = document.getElementById('pending-list');
  if (!sessionList || !pendingList) return;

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

  function sessionRow({ title, meta, actions, current = false }) {
    const row = el('div', `session-row${current ? ' is-current' : ''}`);
    const main = el('div', 'session-main');
    const titleRow = el('div', 'session-title');
    titleRow.append(el('span', 'session-device session-device--email', title));
    if (current) titleRow.append(el('span', 'role-badge role-badge--admin', 'Deine Sitzung'));

    const details = el('div', 'session-meta');
    for (const entry of meta) details.append(el('span', '', entry));
    main.append(titleRow, details);

    const actionBox = el('div', 'session-actions');
    actionBox.append(...actions);
    row.append(main, actionBox);
    return row;
  }

  function emptyRow(text) {
    return el('p', 'session-empty', text);
  }

  function renderPending(pending) {
    pendingList.replaceChildren();
    if (pending.length === 0) {
      pendingList.append(emptyRow('Keine offenen Anmeldeanfragen.'));
      return;
    }

    for (const request of pending) {
      const approve = el('button', 'btn btn-primary btn-small', 'Freigeben');
      approve.type = 'button';
      approve.addEventListener('click', async () => {
        approve.disabled = true;
        try {
          await api('/api/admin/sessions/approve', {
            method: 'POST',
            body: { email: request.email },
          });
          await load();
          toast(`Anfrage von ${request.email} freigegeben.`, 'success');
        } catch (error) {
          approve.disabled = false;
          toast(error.message, 'error');
        }
      });

      const remove = el('button', 'btn btn-ghost btn-small', 'Verwerfen');
      remove.type = 'button';
      remove.addEventListener('click', async () => {
        if (!window.confirm(`Anmeldeanfrage von „${request.email}“ verwerfen?`)) return;
        remove.disabled = true;
        try {
          for (const tokenId of request.tokenIds) {
            await api(`/api/admin/sessions/${tokenId}`, { method: 'DELETE' });
          }
          await load();
          toast('Anmeldeanfrage verworfen.', 'success');
        } catch (error) {
          remove.disabled = false;
          toast(error.message, 'error');
        }
      });

      pendingList.append(
        sessionRow({
          title: request.email,
          meta: [
            request.registration ? 'Neue Adresse · Registrierung' : 'Neue Anmeldung',
            `Angefragt: ${formatDateTime(request.createdAt)}`,
            `Läuft ab: ${formatDateTime(request.expiresAt)}`,
            describeDevice(request.userAgent),
          ],
          actions: [approve, remove],
        }),
      );
    }
  }

  function renderSessions(sessions, currentSessionId) {
    sessionList.replaceChildren();
    if (sessions.length === 0) {
      sessionList.append(emptyRow('Keine aktiven Sitzungen.'));
      return;
    }

    for (const session of sessions) {
      const current = session.id === currentSessionId;
      const remove = el('button', 'btn btn-ghost btn-small', current ? 'Abmelden' : 'Beenden');
      remove.type = 'button';
      remove.addEventListener('click', async () => {
        const message = current
          ? 'Deine eigene Sitzung beenden? Du wirst auf diesem Gerät abgemeldet.'
          : `Sitzung von „${session.email}“ wirklich beenden?`;
        if (!window.confirm(message)) return;

        remove.disabled = true;
        try {
          const result = await api(`/api/admin/sessions/${session.id}`, { method: 'DELETE' });
          if (result.current) {
            window.location.assign('/login');
            return;
          }
          await load();
          toast('Sitzung beendet.', 'success');
        } catch (error) {
          remove.disabled = false;
          toast(error.message, 'error');
        }
      });

      sessionList.append(
        sessionRow({
          title: session.email,
          current,
          meta: [
            describeDevice(session.user_agent),
            `Angemeldet: ${formatDateTime(session.authorized_at || session.created_at)}`,
            `Zuletzt aktiv: ${formatDateTime(session.last_seen_at) || '–'}`,
            `Läuft ab: ${formatDateTime(session.expires_at)}`,
          ],
          actions: [remove],
        }),
      );
    }
  }

  async function load() {
    try {
      const data = await api('/api/admin/sessions');
      renderPending(data.pending);
      renderSessions(data.sessions, data.currentSessionId);
    } catch (error) {
      sessionList.replaceChildren(emptyRow(error.message));
      pendingList.replaceChildren(emptyRow(error.message));
    }
  }

  load();
})();
