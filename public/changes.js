'use strict';

(() => {
  const listEl = document.getElementById('change-list');
  if (!listEl) return;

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
    return new Intl.DateTimeFormat('de-DE', {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(new Date(value));
  }

  function detailList(label, values, className) {
    if (!values || values.length === 0) return null;
    const block = el('div', `change-detail ${className}`);
    block.append(el('span', 'change-detail-label', label));
    block.append(el('span', '', values.join(', ')));
    return block;
  }

  function renderChange(change) {
    const card = el('article', 'card change-card');
    const header = el('div', 'change-head');

    const who = el('div', 'change-who');
    who.append(el('strong', '', change.actorName || change.actor));
    if (change.source === 'ai') {
      who.append(el('span', 'source-badge source-badge--ai', 'KI'));
    }
    who.append(
      el(
        'span',
        'change-time',
        change.count > 1
          ? `${change.count} Änderungen · ${formatDateTime(change.lastAt)}`
          : formatDateTime(change.at),
      ),
    );
    header.append(who);
    card.append(header);

    card.append(el('p', 'change-summary', change.diff.summary));

    const details = el('div', 'change-details');
    for (const block of [
      detailList('Hinzugefügt', change.diff.added, 'change-detail--add'),
      detailList('Entfernt', change.diff.removed, 'change-detail--remove'),
      detailList('Abschnitte +', change.diff.sectionsAdded, 'change-detail--add'),
      detailList('Abschnitte −', change.diff.sectionsRemoved, 'change-detail--remove'),
      detailList('Abgehakt', change.diff.checked, 'change-detail--check'),
      detailList('Wieder offen', change.diff.unchecked, 'change-detail--uncheck'),
    ]) {
      if (block) details.append(block);
    }
    if (details.children.length > 0) card.append(details);

    const restore = el('button', 'btn btn-ghost btn-small', 'Wiederherstellen');
    restore.type = 'button';
    restore.addEventListener('click', async () => {
      if (
        !window.confirm(
          'Diese Änderung zurücknehmen? Der aktuelle Stand wird vorher gesichert.',
        )
      ) {
        return;
      }
      restore.disabled = true;
      try {
        await api(`/api/changes/${change.id}/restore`, { method: 'POST' });
        await loadChanges();
        toast('Änderung zurückgenommen.', 'success');
      } catch (error) {
        restore.disabled = false;
        toast(error.message, 'error');
      }
    });
    card.append(restore);

    return card;
  }

  async function loadChanges() {
    try {
      const data = await api('/api/changes');
      listEl.replaceChildren();
      if (data.changes.length === 0) {
        listEl.append(
          el(
            'p',
            'empty-state',
            'Noch keine Änderungen. Nach dem nächsten Einkauf beginnt ein neuer Verlauf.',
          ),
        );
        return;
      }
      for (const change of data.changes) listEl.append(renderChange(change));
    } catch (error) {
      listEl.replaceChildren(el('p', 'empty-state', error.message));
    }
  }

  loadChanges();
})();
