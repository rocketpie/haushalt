'use strict';

(() => {
  const listEl = document.getElementById('issue-list');
  const detailEl = document.getElementById('issue-detail');
  if (!listEl || !detailEl) return;

  const tabs = [...document.querySelectorAll('.issue-tab')];
  const toastEl = document.getElementById('toast');
  let retention = 'manual';
  let selectedId = null;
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

  async function api(path, { method = 'GET' } = {}) {
    const response = await fetch(path, {
      method,
      headers: { Accept: 'application/json' },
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
    try {
      return new Intl.DateTimeFormat('de-DE', {
        dateStyle: 'medium',
        timeStyle: 'short',
      }).format(new Date(value));
    } catch {
      return value || '';
    }
  }

  function preview(issue) {
    const event = issue.events.at(-1) || {};
    const text = event.message || event.event || event.kind || 'Eintrag';
    return text.length > 90 ? `${text.slice(0, 90)}…` : text;
  }

  function renderList(issues) {
    listEl.replaceChildren();
    if (issues.length === 0) {
      listEl.append(el('p', 'session-empty', retention === 'manual' ? 'Keine gespeicherten Meldungen.' : 'Keine Rolling-Einträge.'));
      return;
    }

    for (const issue of issues) {
      const button = el('button', 'issue-item');
      button.type = 'button';
      if (issue.id === selectedId) button.classList.add('is-active');
      button.append(
        el('span', 'issue-item-title', preview(issue)),
        el(
          'span',
          'issue-item-meta',
          `${formatDateTime(issue.updated_at)} · ${issue.count} Eintrag${issue.count === 1 ? '' : 'e'}`,
        ),
      );
      button.addEventListener('click', () => {
        selectedId = issue.id;
        renderList(issues);
        showDetail(issue);
      });
      listEl.append(button);
    }
  }

  function showDetail(issue) {
    detailEl.replaceChildren();
    detailEl.append(el('h2', '', retention === 'manual' ? 'Gespeicherte Meldung' : 'Rolling-Eintrag'));
    detailEl.append(
      el(
        'p',
        'muted',
        `${formatDateTime(issue.created_at)} · ${issue.count} Eintrag${issue.count === 1 ? '' : 'e'}${
          issue.request_id ? ` · Request-ID ${issue.request_id}` : ''
        }`,
      ),
    );

    if (issue.has_screenshot) {
      const image = el('img', 'issue-screenshot');
      image.alt = 'Screenshot zur Meldung';
      image.src = `/api/admin/issues/${encodeURIComponent(issue.id)}/screenshot`;
      detailEl.append(image);
    }

    for (const event of issue.events) {
      const details = el('details', 'issue-event');
      details.open = true;
      const summary = el(
        'summary',
        '',
        `${formatDateTime(event.created_at)} · ${event.level} · ${event.kind}${
          event.event ? ` · ${event.event}` : ''
        }`,
      );
      const pre = el('pre', 'issue-json', JSON.stringify(event, null, 2));
      details.append(summary, pre);
      detailEl.append(details);
    }

    if (retention === 'manual') {
      const actions = el('div', 'modal-actions issue-actions');
      const remove = el('button', 'btn btn-ghost', 'Eintrag löschen');
      remove.type = 'button';
      remove.addEventListener('click', async () => {
        if (!window.confirm('Diesen Eintrag und den Screenshot wirklich löschen?')) return;
        remove.disabled = true;
        try {
          await api(`/api/admin/issues/${encodeURIComponent(issue.id)}`, { method: 'DELETE' });
          selectedId = null;
          detailEl.replaceChildren(el('p', 'muted', 'Eintrag gelöscht.'));
          await load();
          toast('Eintrag gelöscht.', 'success');
        } catch (error) {
          remove.disabled = false;
          toast(error.message, 'error');
        }
      });
      actions.append(remove);
      detailEl.append(actions);
    }
  }

  async function load() {
    listEl.replaceChildren(el('p', 'session-empty', 'Meldungen werden geladen …'));
    try {
      const { issues } = await api(`/api/admin/issues?retention=${retention}`);
      const selected = issues.find((issue) => issue.id === selectedId);
      renderList(issues);
      if (selected) showDetail(selected);
      else if (issues.length > 0) {
        selectedId = issues[0].id;
        renderList(issues);
        showDetail(issues[0]);
      } else {
        detailEl.replaceChildren(el('p', 'muted', 'Wähle links einen Eintrag.'));
      }
    } catch (error) {
      listEl.replaceChildren(el('p', 'session-empty', error.message));
    }
  }

  for (const tab of tabs) {
    tab.addEventListener('click', () => {
      retention = tab.dataset.retention === 'rolling' ? 'rolling' : 'manual';
      selectedId = null;
      for (const candidate of tabs) {
        const active = candidate === tab;
        candidate.classList.toggle('is-active', active);
        candidate.setAttribute('aria-selected', active ? 'true' : 'false');
      }
      load();
    });
  }

  load();
})();
