'use strict';

(() => {
  const $ = (selector) => document.querySelector(selector);
  const TRASH_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none"><path d="M4 7h16M9 7V4h6v3M6.5 7l.8 13h9.4l.8-13M10 11v5M14 11v5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  const DRAG_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none"><path d="M8 7h.01M8 12h.01M8 17h.01M16 7h.01M16 12h.01M16 17h.01" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/></svg>`;
  const STAR_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none"><path class="star-shape" d="m14.5 3.5 1.35 2.75 3.03.44-2.19 2.13.52 3.02-2.71-1.43-2.71 1.43.52-3.02-2.19-2.13 3.03-.44L14.5 3.5Z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="M3.5 20.5 9 15M6 12.5 8.5 10M11.5 18 13 16.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>`;

  const state = {
    shopping: null,
    todos: null,
  };

  // Offline state is per user so two accounts in one browser never share a
  // queue or a cached list.
  const userKey = encodeURIComponent(document.body.dataset.email || 'guest');
  const cacheKey = `haushalt:offline:${userKey}`;
  const queueKey = `haushalt:offline:${userKey}:queue`;

  function readStoredJson(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  function writeStoredJson(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      // A full or blocked localStorage must not break online use.
    }
  }

  function readQueue() {
    const queue = readStoredJson(queueKey, []);
    return Array.isArray(queue) ? queue : [];
  }

  function saveQueue(queue) {
    writeStoredJson(queueKey, queue);
  }

  function saveShoppingCache() {
    if (state.shopping) writeStoredJson(cacheKey, state.shopping);
  }

  function readShoppingCache() {
    return readStoredJson(cacheKey, null);
  }

  function nameKey(value) {
    return String(value || '')
      .trim()
      .replace(/\s+/g, ' ')
      .toLowerCase();
  }

  function newClientId() {
    if (window.crypto?.randomUUID) return window.crypto.randomUUID();
    return `c-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  }

  const hasShopping = Boolean($('#einkauf'));
  const hasTodos = Boolean($('#todos'));

  const toastEl = $('#toast');
  let toastTimer = null;
  let offlineNoticeShown = false;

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
    if (!response.ok) {
      const error = new Error(data.error || 'Die Anfrage ist fehlgeschlagen.');
      error.status = response.status;
      error.data = data;
      throw error;
    }
    return data;
  }

  function el(tag, className = '', text = '') {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== '') node.textContent = text;
    return node;
  }

  function parseDateOnly(value) {
    const [year, month, day] = value.split('-').map(Number);
    return Date.UTC(year, month - 1, day);
  }

  function formatDate(value) {
    if (!value) return '';
    const [year, month, day] = value.split('-').map(Number);
    const date = new Date(year, month - 1, day);
    const options =
      year === new Date().getFullYear()
        ? { weekday: 'short', day: '2-digit', month: 'short' }
        : { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' };
    return new Intl.DateTimeFormat('de-DE', options).format(date);
  }

  function dueInfo(value, today) {
    if (!value) return null;
    if (!today) return { label: formatDate(value), tone: 'normal' };
    const diff = Math.round((parseDateOnly(value) - parseDateOnly(today)) / 86_400_000);
    if (diff < 0) return { label: `Überfällig · ${formatDate(value)}`, tone: 'danger' };
    if (diff === 0) return { label: 'Heute', tone: 'today' };
    if (diff === 1) return { label: 'Morgen', tone: 'soon' };
    if (diff <= 7) return { label: formatDate(value), tone: 'soon' };
    return { label: formatDate(value), tone: 'normal' };
  }

  function iconButton(label, html, handler, className = 'icon-btn') {
    const button = el('button', className);
    button.type = 'button';
    button.title = label;
    button.setAttribute('aria-label', label);
    button.innerHTML = html;
    button.addEventListener('click', handler);
    return button;
  }

  function deleteButton(label, handler) {
    return iconButton(label, TRASH_ICON, handler);
  }

  function dragHandle() {
    return iconButton('Verschieben', DRAG_ICON, () => {}, 'icon-btn drag-handle');
  }

  // Pointer-based so the same handle works with a mouse and with a finger. The
  // handle owns touch-action: none, the surrounding page keeps scrolling.
  function makeSortable(container, onReorder) {
    if (!container) return;

    container.addEventListener('pointerdown', (event) => {
      const handle = event.target.closest('.drag-handle');
      if (!handle) return;
      const row = handle.closest('.item');
      if (!row || row.parentElement !== container) return;

      event.preventDefault();
      const startOrder = [...container.querySelectorAll('.item')].map((node) => node.dataset.id);
      row.classList.add('is-dragging');

      const move = (moveEvent) => {
        const target = document
          .elementFromPoint(moveEvent.clientX, moveEvent.clientY)
          ?.closest('.item');
        if (!target || target.parentElement !== container || target === row) return;
        const rect = target.getBoundingClientRect();
        if (moveEvent.clientY > rect.top + rect.height / 2) target.after(row);
        else target.before(row);
      };

      const end = () => {
        document.removeEventListener('pointermove', move);
        document.removeEventListener('pointerup', end);
        document.removeEventListener('pointercancel', end);
        row.classList.remove('is-dragging');
        const ids = [...container.querySelectorAll('.item')].map((node) => Number(node.dataset.id));
        if (ids.join(',') !== startOrder.join(',')) onReorder(ids);
      };

      document.addEventListener('pointermove', move);
      document.addEventListener('pointerup', end);
      document.addEventListener('pointercancel', end);
    });
  }

  // ------------------------------------------------------------- shopping

  function openModal({ title, text, content, actions }) {
    const backdrop = el('div', 'modal-backdrop');
    const modal = el('div', 'modal modal--form');
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-label', title);
    modal.append(el('h2', '', title));
    if (text) modal.append(el('p', 'muted', text));
    if (content) modal.append(content);
    const actionRow = el('div', 'modal-actions');
    for (const action of actions) actionRow.append(action);
    modal.append(actionRow);
    backdrop.append(modal);

    const close = () => {
      backdrop.remove();
      document.body.classList.remove('modal-open');
      document.removeEventListener('keydown', onKey);
    };
    const onKey = (event) => {
      if (event.key === 'Escape') close();
    };
    backdrop.addEventListener('click', (event) => {
      if (event.target === backdrop) close();
    });
    document.addEventListener('keydown', onKey);
    document.body.classList.add('modal-open');
    document.body.append(backdrop);
    return { modal, close };
  }

  function renderShopping() {
    const data = state.shopping;
    const activeEl = $('#shopping-active');
    if (!data || !activeEl) return;

    const emptyEl = $('#shopping-empty');
    const countEl = $('#shopping-count');
    const suggestionsEl = $('#shopping-suggestions');
    const favorites = new Set((data.favorites || []).map(nameKey));

    activeEl.replaceChildren();
    const entries = data.entries || [];
    const openCount = entries.filter(
      (entry) => entry.type === 'item' && !entry.checked_at,
    ).length;
    countEl.textContent = String(openCount);

    for (const entry of entries) {
      const delimiter = entry.type === 'delimiter';
      const checked = Boolean(entry.checked_at);
      const row = el(
        'div',
        `item${delimiter ? ' item--delimiter' : ''}${checked ? ' item--done' : ''}`,
      );
      const pending = Boolean(entry.pending);
      row.dataset.id = pending ? `local:${entry.client_id}` : String(entry.id);
      if (!pending) row.append(dragHandle());

      if (!delimiter) {
        const label = el('label', 'check');
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.checked = checked;
        checkbox.setAttribute(
          'aria-label',
          checked ? `${entry.name} wieder öffnen` : `${entry.name} abhaken`,
        );
        checkbox.addEventListener('change', () => {
          toggleChecked(entry, checkbox.checked, checkbox);
        });
        label.append(checkbox);
        row.append(label);
      }

      row.append(el('span', 'item-name', entry.name));

      if (!delimiter) {
        const favorited = favorites.has(nameKey(entry.name));
        const star = el('button', `favorite-btn${favorited ? ' is-active' : ''}`);
        star.innerHTML = STAR_ICON;
        star.type = 'button';
        star.title = favorited ? 'Favorit entfernen' : 'Als Favorit markieren';
        star.setAttribute('aria-label', star.title);
        star.setAttribute('aria-pressed', favorited ? 'true' : 'false');
        star.addEventListener('click', async () => {
          star.disabled = true;
          try {
            const result = await api('/api/favorites/toggle', {
              method: 'POST',
              body: { name: entry.name },
            });
            state.shopping.favorites = result.favorites;
            saveShoppingCache();
            renderShopping();
            toast(
              result.favorited ? `„${entry.name}“ ist jetzt ein Favorit.` : 'Favorit entfernt.',
              'success',
            );
          } catch (error) {
            star.disabled = false;
            toast(error.message, 'error');
          }
        });
        row.append(star);
      }

      if (!pending) {
        const toggle = el(
          'button',
          `item-toggle${delimiter ? ' is-active' : ''}`,
          '#',
        );
        toggle.type = 'button';
        toggle.title = delimiter ? 'Als Artikel' : 'Als Abschnitt';
        toggle.setAttribute(
          'aria-label',
          delimiter ? `„${entry.name}“ als Artikel` : `„${entry.name}“ als Abschnitt`,
        );
        toggle.addEventListener('click', async () => {
          toggle.disabled = true;
          try {
            await api(`/api/shopping/${entry.id}`, {
              method: 'PATCH',
              body: { type: delimiter ? 'item' : 'delimiter' },
            });
            await loadShopping();
          } catch (error) {
            toggle.disabled = false;
            toast(error.message, 'error');
          }
        });
        row.append(toggle);

        row.append(
          deleteButton(`„${entry.name}“ löschen`, async () => {
            if (!window.confirm(`„${entry.name}“ löschen?`)) return;
            try {
              await api(`/api/shopping/${entry.id}`, { method: 'DELETE' });
              await loadShopping();
              toast('Eintrag gelöscht.', 'success');
            } catch (error) {
              toast(error.message, 'error');
            }
          }),
        );
      }

      activeEl.append(row);
    }

    emptyEl.hidden = entries.length !== 0;

    suggestionsEl.replaceChildren();
    for (const name of data.suggestions || []) {
      const option = document.createElement('option');
      option.value = name;
      suggestionsEl.append(option);
    }
  }

  async function loadShopping() {
    state.shopping = await api('/api/shopping');
    offlineNoticeShown = false;
    saveShoppingCache();
    renderShopping();
  }

  function applyOfflineCheck(entry, checked, previousCheckedAt) {
    entry.checked_at = checked ? previousCheckedAt || new Date().toISOString() : null;
    const queue = readQueue();
    const existing = queue.findIndex(
      (operation) => operation.op === 'check' && operation.id === entry.id,
    );
    const operation = { op: 'check', id: entry.id, checked };
    if (existing >= 0) queue[existing] = operation;
    else queue.push(operation);
    saveQueue(queue);
    saveShoppingCache();
    renderShopping();
    toast('Offline gespeichert. Wird übertragen, sobald du wieder online bist.', 'info');
  }

  async function toggleChecked(entry, checked, checkbox) {
    const previousCheckedAt = entry.checked_at;

    // A locally added item is still part of its queued add operation. Toggling
    // it updates that operation instead of queuing a check with no server id.
    if (entry.pending) {
      entry.checked_at = checked ? new Date().toISOString() : null;
      const queue = readQueue();
      const operation = queue.find(
        (candidate) => candidate.op === 'add' && candidate.client_id === entry.client_id,
      );
      if (operation) {
        operation.checked = checked;
        saveQueue(queue);
      }
      saveShoppingCache();
      renderShopping();
      if (navigator.onLine) syncShopping();
      return;
    }

    if (!navigator.onLine) {
      applyOfflineCheck(entry, checked, previousCheckedAt);
      return;
    }

    checkbox.disabled = true;
    try {
      await api(`/api/shopping/${entry.id}`, {
        method: 'PATCH',
        body: { checked },
      });
      await loadShopping();
      toast(checked ? `„${entry.name}“ abgehakt.` : `„${entry.name}“ ist wieder offen.`, 'success');
    } catch (error) {
      checkbox.disabled = false;
      if (error.status) {
        checkbox.checked = Boolean(previousCheckedAt);
        toast(error.message, 'error');
        return;
      }
      // The request never reached the server. Keep the local state and retry.
      checkbox.checked = checked;
      applyOfflineCheck(entry, checked, previousCheckedAt);
    }
  }

  function addOfflineItem(name) {
    const data = state.shopping;
    if (!data) return false;
    if (!Array.isArray(data.entries)) data.entries = [];
    const duplicate = data.entries.some(
      (entry) =>
        entry.type === 'item' && !entry.checked_at && nameKey(entry.name) === nameKey(name),
    );
    if (duplicate) return false;

    const clientId = newClientId();
    const maxPosition = data.entries.reduce(
      (max, entry) => Math.max(max, Number(entry.position) || 0),
      -1,
    );
    data.entries.push({
      id: null,
      type: 'item',
      name,
      position: maxPosition + 1,
      checked_at: null,
      client_id: clientId,
      pending: true,
    });
    const queue = readQueue();
    queue.push({ op: 'add', client_id: clientId, name, checked: false });
    saveQueue(queue);
    saveShoppingCache();
    renderShopping();
    return true;
  }

  async function syncShopping() {
    const queue = readQueue();
    if (queue.length === 0) return false;
    const cached = readShoppingCache();

    let response;
    try {
      response = await fetch('/api/shopping/sync', {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          base_version: cached?.version ?? null,
          operations: queue,
        }),
        cache: 'no-store',
      });
    } catch {
      return false;
    }

    if (response.status === 401) {
      window.location.assign('/login');
      return true;
    }

    const data = await response.json().catch(() => ({}));
    if (response.status === 409) {
      // Deliberately simple conflict handling: drop the queue and show the
      // server's list. The alternative is a merge UI that the household does
      // not need.
      saveQueue([]);
      state.shopping = {
        ...(cached || {}),
        entries: data.entries || [],
        version: data.version,
        suggestions: cached?.suggestions || [],
        markets: cached?.markets || [],
        favorites: cached?.favorites || [],
        today: cached?.today || '',
      };
      saveShoppingCache();
      renderShopping();
      toast(
        'Die Liste wurde inzwischen an anderer Stelle geändert. Deine Offline-Änderungen wurden verworfen.',
        'error',
      );
      return true;
    }
    if (!response.ok) {
      toast(data.error || 'Die Synchronisierung ist fehlgeschlagen.', 'error');
      return true;
    }

    saveQueue([]);
    await loadShopping();
    toast('Offline-Änderungen übertragen.', 'success');
    return true;
  }

  async function refreshShopping() {
    if (readQueue().length > 0) {
      const synced = await syncShopping();
      if (synced) return;
    }

    try {
      await loadShopping();
    } catch (error) {
      const cached = readShoppingCache();
      if (cached) {
        state.shopping = cached;
        renderShopping();
        if (!offlineNoticeShown) {
          offlineNoticeShown = true;
          toast('Offline – du siehst den zuletzt gespeicherten Stand.', 'info');
        }
      } else {
        toast(error.message, 'error');
      }
    }
  }

  async function reorderShopping(ids) {
    if (readQueue().some((operation) => operation.op === 'add')) {
      toast('Sortieren ist erst nach dem Abgleich der Offline-Artikel möglich.', 'info');
      await refreshShopping();
      return;
    }
    try {
      const result = await api('/api/shopping/reorder', { method: 'POST', body: { ids } });
      state.shopping = { ...state.shopping, entries: result.entries };
      renderShopping();
    } catch (error) {
      toast(error.message, 'error');
      await loadShopping();
    }
  }

  function openCompleteShopping() {
    const data = state.shopping;
    if (!data) return;
    const checked = data.entries.filter(
      (entry) => entry.type === 'item' && entry.checked_at,
    );
    if (checked.length === 0) {
      toast('Hake zuerst die gekauften Artikel ab.', 'info');
      return;
    }

    const form = document.createElement('form');
    form.className = 'modal-form';
    form.id = 'complete-form';

    const dateLabel = el('label', 'field');
    dateLabel.append(el('span', '', 'Datum'));
    const dateInput = document.createElement('input');
    dateInput.type = 'date';
    dateInput.name = 'purchased_on';
    dateInput.value = data.today;
    dateInput.required = true;
    dateLabel.append(dateInput);
    form.append(dateLabel);

    const marketField = el('fieldset', 'market-field');
    marketField.append(el('legend', '', 'Markt'));
    const markets = [...new Set([...data.markets, 'woanders'])];
    const radioName = `market-${Date.now()}`;
    let otherInput = null;

    for (const market of markets) {
      const option = el('label', 'market-option');
      const radio = document.createElement('input');
      radio.type = 'radio';
      radio.name = radioName;
      radio.value = market;
      radio.checked = market === markets[0];
      option.append(radio, el('span', '', market === 'woanders' ? 'woanders' : market));
      marketField.append(option);

      if (market === 'woanders') {
        otherInput = document.createElement('input');
        otherInput.type = 'text';
        otherInput.name = 'market_other';
        otherInput.placeholder = 'Welcher Markt?';
        otherInput.hidden = !radio.checked;
        otherInput.maxLength = 120;
        marketField.append(otherInput);
        radio.addEventListener('change', () => {
          otherInput.hidden = !radio.checked;
          if (radio.checked) otherInput.focus();
        });
      } else {
        radio.addEventListener('change', () => {
          if (otherInput) otherInput.hidden = true;
        });
      }
    }
    form.append(marketField);

    const priceLabel = el('label', 'field');
    priceLabel.append(el('span', '', 'Gesamtpreis (optional)'));
    const priceInput = document.createElement('input');
    priceInput.type = 'text';
    priceInput.name = 'total_price';
    priceInput.inputMode = 'decimal';
    priceInput.placeholder = 'z. B. 42,80';
    priceLabel.append(priceInput);
    form.append(priceLabel);

    const cancel = el('button', 'btn btn-ghost', 'Abbrechen');
    cancel.type = 'button';
    const submit = el('button', 'btn btn-primary', 'Einkauf abschließen');
    submit.type = 'submit';
    submit.setAttribute('form', form.id);

    const { close } = openModal({
      title: 'Einkauf erledigt',
      text: `${checked.length} abgehakte Artikel wandern in die Einkäufe.`,
      content: form,
      actions: [cancel, submit],
    });
    cancel.addEventListener('click', close);

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const selected = form.querySelector(`input[name="${radioName}"]:checked`)?.value;
      const market =
        selected === 'woanders' ? otherInput?.value.trim() : selected;
      if (!market) {
        toast('Bitte gib einen Markt an.', 'error');
        otherInput?.focus();
        return;
      }

      const rawPrice = priceInput.value.trim();
      const cents = rawPrice ? Math.round(Number(rawPrice.replace(',', '.')) * 100) : null;
      if (cents !== null && (!Number.isInteger(cents) || cents < 0)) {
        toast('Bitte gib einen gültigen Preis an.', 'error');
        return;
      }

      submit.disabled = true;
      try {
        await api('/api/shopping/complete', {
          method: 'POST',
          body: {
            purchased_on: dateInput.value,
            market,
            total_price_cents: cents,
          },
        });
        close();
        await loadShopping();
        toast('Einkauf gespeichert.', 'success');
      } catch (error) {
        submit.disabled = false;
        toast(error.message, 'error');
      }
    });
  }

  function openPrepareShopping() {
    if (!state.shopping) return;

    const loading = el('p', 'assistant-reply', 'Fällige Artikel werden geprüft …');
    const { modal, close } = openModal({
      title: 'Einkauf vorbereiten',
      text: 'Schritt 1: Was ist nach eurem Verlauf wieder fällig?',
      content: loading,
      actions: [],
    });
    modal.querySelector('.modal-actions')?.remove();

    async function applySections(names, trigger) {
      if (trigger) {
        trigger.disabled = true;
        trigger.textContent = 'Sortiere …';
      }
      try {
        const applied = await api('/api/shopping/prepare/apply', {
          method: 'POST',
          body: { names },
        });
        close();
        await loadShopping();
        toast(
          applied.sections?.length
            ? `In ${applied.sections.length} Bereiche sortiert.`
            : 'Einkauf vorbereitet.',
          'success',
        );
      } catch (error) {
        if (trigger) {
          trigger.disabled = false;
          trigger.textContent = 'Weiter';
        }
        throw error;
      }
    }

    api('/api/shopping/prepare', { method: 'POST' })
      .then((result) => {
        loading.remove();
        const items = result.items || [];
        if (items.length === 0) {
          // Nothing is due, but sorting the current list by market area is still
          // useful. Skip step 1 without a dead end.
          const intro = modal.querySelector('p.muted');
          if (intro) intro.textContent = 'Schritt 2: Die Liste wird nach Bereichen sortiert …';
          const note = el('p', 'assistant-reply', 'Einen Moment …');
          modal.append(note);

          applySections([], null).catch((error) => {
            note.textContent = error.message;
            const ok = el('button', 'btn btn-primary', 'Schließen');
            ok.type = 'button';
            ok.addEventListener('click', close);
            const actions = el('div', 'modal-actions');
            actions.append(ok);
            modal.append(actions);
          });
          return;
        }

        const list = el('div', 'proposal-list');
        const controls = [];
        for (const item of items) {
          const row = el('label', 'proposal-item');
          const checkbox = document.createElement('input');
          checkbox.type = 'checkbox';
          checkbox.checked = true;
          row.append(
            checkbox,
            el('span', 'proposal-name', item.name),
            el(
              'span',
              'proposal-meta',
              `alle ~${item.averageIntervalDays} Tage · zuletzt ${formatDate(item.lastPurchasedOn)}`,
            ),
          );
          list.append(row);
          controls.push({ item, checkbox });
        }
        modal.append(list);

        const cancel = el('button', 'btn btn-ghost', 'Abbrechen');
        cancel.type = 'button';
        cancel.addEventListener('click', close);
        const next = el('button', 'btn btn-primary', 'Weiter');
        next.type = 'button';
        const actions = el('div', 'modal-actions');
        actions.append(cancel, next);
        modal.append(actions);

        next.addEventListener('click', () => {
          const names = controls
            .filter((control) => control.checkbox.checked)
            .map((control) => control.item.name);
          applySections(names, next).catch((error) => toast(error.message, 'error'));
        });
      })
      .catch((error) => {
        loading.textContent = error.message;
        const ok = el('button', 'btn btn-primary', 'Schließen');
        ok.type = 'button';
        ok.addEventListener('click', close);
        const actions = el('div', 'modal-actions');
        actions.append(ok);
        modal.append(actions);
      });
  }

  // ----------------------------------------------------------------- todos

  function renderTodos() {
    const data = state.todos;
    if (!data || !$('#todo-active')) return;

    const activeEl = $('#todo-active');
    const doneEl = $('#todo-done');
    const doneWrap = $('#todo-done-wrap');
    const emptyEl = $('#todo-empty');
    const countEl = $('#todo-count');

    activeEl.replaceChildren();
    doneEl.replaceChildren();
    countEl.textContent = String(data.open.length);

    const renderRow = (todo, completed) => {
      const row = el('div', `item todo-item${completed ? ' item--done' : ''}`);
      row.dataset.id = String(todo.id);
      if (!completed) row.append(dragHandle());

      const label = el('label', 'check');
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.checked = completed;
      checkbox.setAttribute(
        'aria-label',
        completed ? `${todo.title} wieder öffnen` : `${todo.title} erledigen`,
      );
      checkbox.addEventListener('change', async () => {
        checkbox.disabled = true;
        try {
          await api(`/api/todos/${todo.id}`, {
            method: 'PATCH',
            body: { completed: checkbox.checked },
          });
          await loadTodos();
          toast(checkbox.checked ? 'To-do erledigt.' : 'To-do wieder geöffnet.', 'success');
        } catch (error) {
          checkbox.checked = completed;
          checkbox.disabled = false;
          toast(error.message, 'error');
        }
      });
      label.append(checkbox);

      const main = el('div', 'todo-main');
      main.append(el('span', 'item-name', todo.title));

      const meta = el('div', 'todo-meta');
      if (completed) {
        if (todo.due_date) meta.append(el('span', 'due-text', formatDate(todo.due_date)));
        if (todo.completed_at) {
          const doneDate = new Date(todo.completed_at);
          meta.append(
            el(
              'span',
              'done-text',
              `erledigt ${new Intl.DateTimeFormat('de-DE', {
                day: '2-digit',
                month: 'short',
              }).format(doneDate)}`,
            ),
          );
        }
      } else {
        const info = dueInfo(todo.due_date, data.today);
        const badge = el(
          'button',
          `due-badge${info ? ` due-badge--${info.tone}` : ' due-badge--none'}`,
          info ? info.label : 'Datum setzen',
        );
        badge.type = 'button';
        badge.title = 'Fälligkeitsdatum ändern';

        const editor = document.createElement('input');
        editor.type = 'date';
        editor.className = 'date-editor';
        editor.value = todo.due_date || '';
        editor.hidden = true;
        editor.setAttribute('aria-label', `Fälligkeitsdatum für ${todo.title}`);

        badge.addEventListener('click', () => {
          editor.hidden = !editor.hidden;
          if (!editor.hidden) editor.focus();
        });
        editor.addEventListener('change', async () => {
          editor.disabled = true;
          try {
            await api(`/api/todos/${todo.id}`, {
              method: 'PATCH',
              body: { due_date: editor.value || null },
            });
            await loadTodos();
            toast(
              editor.value ? `Datum gesetzt: ${formatDate(editor.value)}` : 'Datum entfernt.',
              'success',
            );
          } catch (error) {
            editor.disabled = false;
            toast(error.message, 'error');
          }
        });

        meta.append(badge, editor);
      }
      main.append(meta);

      row.append(
        label,
        main,
        deleteButton(`„${todo.title}“ löschen`, async () => {
          if (!window.confirm(`„${todo.title}“ löschen?`)) return;
          try {
            await api(`/api/todos/${todo.id}`, { method: 'DELETE' });
            await loadTodos();
            toast('To-do gelöscht.', 'success');
          } catch (error) {
            toast(error.message, 'error');
          }
        }),
      );
      return row;
    };

    for (const todo of data.open) activeEl.append(renderRow(todo, false));
    emptyEl.hidden = data.open.length !== 0;

    if (data.completed.length > 0) {
      doneWrap.hidden = false;
      $('#todo-done-count').textContent = `(${data.completed.length})`;
      for (const todo of data.completed) doneEl.append(renderRow(todo, true));
    } else {
      doneWrap.hidden = true;
    }
  }

  async function loadTodos() {
    state.todos = await api('/api/todos');
    renderTodos();
  }

  async function reorderTodos(ids) {
    try {
      const result = await api('/api/todos/reorder', { method: 'POST', body: { ids } });
      state.todos = {
        ...state.todos,
        open: result.todos.filter((todo) => todo.completed_at === null),
        completed: result.todos.filter((todo) => todo.completed_at !== null),
      };
      renderTodos();
    } catch (error) {
      toast(error.message, 'error');
      await loadTodos();
    }
  }

  async function loadAll() {
    const jobs = [];
    if (hasShopping) jobs.push(refreshShopping());
    if (hasTodos) jobs.push(loadTodos());
    await Promise.all(jobs);
  }

  // ---------------------------------------------------------------- actions

  $('#shopping-complete')?.addEventListener('click', openCompleteShopping);
  $('#shopping-prepare')?.addEventListener('click', openPrepareShopping);

  $('#clear-todos')?.addEventListener('click', async () => {
    if (!window.confirm('Erledigte To-dos entfernen? Der Verlauf bleibt erhalten.')) return;
    try {
      await api('/api/todos/clear', { method: 'POST' });
      await loadTodos();
      toast('To-dos aufgeräumt.', 'success');
    } catch (error) {
      toast(error.message, 'error');
    }
  });

  // --------------------------------------------------------------- composer

  const composerForm = $('#composer-form');
  const composerText = $('#composer-text');
  const composerAsk = $('#composer-ask');
  const composerAdd = $('#composer-add');
  const assistantProposal = $('#assistant-proposal');
  const composerKind = composerForm?.dataset.kind || 'shopping';

  function setComposerBusy(busy) {
    for (const button of [composerAsk, composerAdd]) {
      if (button) button.disabled = busy;
    }
  }

  function renderAssistantResult(result) {
    if (!assistantProposal) return;
    assistantProposal.replaceChildren();
    assistantProposal.hidden = false;
    assistantProposal.append(el('p', 'assistant-reply', result.reply || 'Erledigt.'));

    const actions = el('div', 'assistant-actions');
    const changes = el('a', 'btn btn-secondary btn-small', 'Änderungen ansehen');
    changes.href = '/aenderungen';
    const dismiss = el('button', 'btn btn-ghost btn-small', 'Schließen');
    dismiss.type = 'button';
    dismiss.addEventListener('click', () => {
      assistantProposal.hidden = true;
      assistantProposal.replaceChildren();
    });
    actions.append(changes, dismiss);
    assistantProposal.append(actions);
  }

  async function askAssistant() {
    const text = composerText?.value.trim() || '';
    if (!text || !assistantProposal) return;

    setComposerBusy(true);
    assistantProposal.hidden = false;
    assistantProposal.replaceChildren(el('p', 'assistant-reply', 'Einen Moment …'));

    try {
      const result = await api('/api/assistant', { method: 'POST', body: { text } });
      await loadAll();
      renderAssistantResult(result);
      if (composerText) composerText.value = '';
    } catch (error) {
      assistantProposal.hidden = true;
      assistantProposal.replaceChildren();
      toast(error.message, 'error');
    } finally {
      setComposerBusy(false);
    }
  }

  async function addDirect() {
    const text = composerText?.value.trim() || '';
    if (!text) return;

    if (assistantProposal) {
      assistantProposal.hidden = true;
      assistantProposal.replaceChildren();
    }

    setComposerBusy(true);
    try {
      if (composerKind === 'todos') {
        await api('/api/todos', { method: 'POST', body: { title: text } });
        toast('To-do hinzugefügt.', 'success');
      } else {
        let queuedOffline = false;
        if (navigator.onLine) {
          try {
            const result = await api('/api/shopping', { method: 'POST', body: { name: text } });
            toast(
              result.created ? 'Artikel hinzugefügt.' : 'Steht schon auf der Liste.',
              'success',
            );
          } catch (error) {
            if (error.status) throw error;
            queuedOffline = addOfflineItem(text);
            toast(
              queuedOffline
                ? 'Offline gespeichert. Wird übertragen, sobald du wieder online bist.'
                : 'Steht schon auf der Liste.',
              queuedOffline ? 'success' : 'info',
            );
          }
        } else {
          queuedOffline = addOfflineItem(text);
          toast(
            queuedOffline
              ? 'Offline gespeichert. Wird übertragen, sobald du wieder online bist.'
              : 'Steht schon auf der Liste.',
            queuedOffline ? 'success' : 'info',
          );
        }
        if (queuedOffline && navigator.onLine) await syncShopping();
      }
      composerText.value = '';
      if (readQueue().length === 0) await loadAll();
      composerText.focus();
    } catch (error) {
      toast(error.message, 'error');
    } finally {
      setComposerBusy(false);
    }
  }

  if (composerForm) {
    composerForm.addEventListener('submit', (event) => {
      event.preventDefault();
      addDirect();
    });
    composerAsk?.addEventListener('click', askAssistant);
  }

  // ------------------------------------------------------------------ start

  const params = new URLSearchParams(window.location.search);
  if (params.get('welcome') === '1') {
    toast('Du bist angemeldet.', 'success');
    window.history.replaceState(null, '', `${window.location.pathname}${window.location.hash}`);
  }

  // Register the service worker for offline/PWA support. Notification
  // permission is handled on the settings page.
  if (window.HaushaltPush) {
    window.HaushaltPush.register().catch(() => {});
  }

  if (hasShopping) makeSortable($('#shopping-active'), reorderShopping);
  if (hasTodos) makeSortable($('#todo-active'), reorderTodos);

  // iOS has no Background Sync, so the app retries on these explicit events.
  window.addEventListener('online', () => {
    loadAll().catch(() => {});
  });

  loadAll().catch((error) => toast(error.message, 'error'));

  // Keep the shared list reasonably fresh without interrupting an active form.
  setInterval(() => {
    if (document.hidden) return;
    const active = document.activeElement;
    if (active && ['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON'].includes(active.tagName)) return;
    if (document.querySelector('.date-editor:not([hidden])')) return;
    if (document.querySelector('.modal-backdrop')) return;
    loadAll().catch(() => {});
  }, 45_000);

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) loadAll().catch(() => {});
  });
})();
