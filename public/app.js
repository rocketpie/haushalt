'use strict';

(() => {
  const $ = (selector) => document.querySelector(selector);
  const TRASH_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none"><path d="M4 7h16M9 7V4h6v3M6.5 7l.8 13h9.4l.8-13M10 11v5M14 11v5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

  const state = {
    shopping: null,
    todos: null,
  };

  const hasShopping = Boolean($('#einkauf'));
  const hasTodos = Boolean($('#todos'));

  const toastEl = $('#toast');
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
    if (!response.ok) {
      throw new Error(data.error || 'Die Anfrage ist fehlgeschlagen.');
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

  function deleteButton(label, handler) {
    const button = el('button', 'icon-btn');
    button.type = 'button';
    button.title = label;
    button.setAttribute('aria-label', label);
    button.innerHTML = TRASH_ICON;
    button.addEventListener('click', handler);
    return button;
  }

  // ------------------------------------------------------------- shopping

  function renderShopping() {
    const data = state.shopping;
    if (!data || !$('#shopping-active')) return;

    const activeEl = $('#shopping-active');
    const doneEl = $('#shopping-done');
    const doneWrap = $('#shopping-done-wrap');
    const emptyEl = $('#shopping-empty');
    const countEl = $('#shopping-count');
    const suggestionsEl = $('#shopping-suggestions');
    const historyWrap = $('#shopping-history-wrap');
    const historyEl = $('#shopping-history');

    activeEl.replaceChildren();
    doneEl.replaceChildren();
    countEl.textContent = String(data.active.length);

    for (const item of data.active) {
      const row = el('div', 'item');
      const label = el('label', 'check');
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.setAttribute('aria-label', `${item.name} abhaken`);
      checkbox.addEventListener('change', async () => {
        checkbox.disabled = true;
        try {
          await api(`/api/shopping/${item.id}`, { method: 'PATCH', body: { purchased: true } });
          await loadShopping();
          toast(`„${item.name}“ abgehakt.`, 'success');
        } catch (error) {
          checkbox.checked = false;
          checkbox.disabled = false;
          toast(error.message, 'error');
        }
      });
      label.append(checkbox);
      row.append(label, el('span', 'item-name', item.name));
      row.append(
        deleteButton(`„${item.name}“ löschen`, async () => {
          if (!window.confirm(`„${item.name}“ löschen?`)) return;
          try {
            await api(`/api/shopping/${item.id}`, { method: 'DELETE' });
            await loadShopping();
            toast('Artikel gelöscht.', 'success');
          } catch (error) {
            toast(error.message, 'error');
          }
        }),
      );
      activeEl.append(row);
    }

    emptyEl.hidden = data.active.length !== 0;

    if (data.completed.length > 0) {
      doneWrap.hidden = false;
      $('#shopping-done-count').textContent = `(${data.completed.length})`;
      for (const item of data.completed) {
        const row = el('div', 'item item--done');
        const label = el('label', 'check');
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.checked = true;
        checkbox.setAttribute('aria-label', `${item.name} wieder auf die Liste setzen`);
        checkbox.addEventListener('change', async () => {
          checkbox.disabled = true;
          try {
            await api(`/api/shopping/${item.id}`, { method: 'PATCH', body: { purchased: false } });
            await loadShopping();
            toast(`„${item.name}“ ist wieder offen.`, 'success');
          } catch (error) {
            checkbox.checked = true;
            checkbox.disabled = false;
            toast(error.message, 'error');
          }
        });
        label.append(checkbox);
        row.append(label, el('span', 'item-name', item.name));
        if (item.purchased_on) row.append(el('span', 'item-date', formatDate(item.purchased_on)));
        row.append(
          deleteButton(`„${item.name}“ löschen`, async () => {
            if (!window.confirm(`„${item.name}“ löschen?`)) return;
            try {
              await api(`/api/shopping/${item.id}`, { method: 'DELETE' });
              await loadShopping();
              toast('Artikel gelöscht.', 'success');
            } catch (error) {
              toast(error.message, 'error');
            }
          }),
        );
        doneEl.append(row);
      }
    } else {
      doneWrap.hidden = true;
    }

    suggestionsEl.replaceChildren();
    for (const name of data.suggestions) {
      const option = document.createElement('option');
      option.value = name;
      suggestionsEl.append(option);
    }

    if (data.history.length > 0) {
      historyWrap.hidden = false;
      historyEl.replaceChildren();
      for (const entry of data.history) {
        const row = document.createElement('li');
        row.append(el('span', '', entry.name), el('time', '', formatDate(entry.purchased_on)));
        historyEl.append(row);
      }
    } else {
      historyWrap.hidden = true;
    }
  }

  async function loadShopping() {
    state.shopping = await api('/api/shopping');
    renderShopping();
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

  async function loadAll() {
    const jobs = [];
    if (hasShopping) jobs.push(loadShopping());
    if (hasTodos) jobs.push(loadTodos());
    await Promise.all(jobs);
  }

  // ---------------------------------------------------------------- actions

  $('#clear-shopping')?.addEventListener('click', async () => {
    if (!window.confirm('Erledigte Artikel von der Liste entfernen? Der Kaufverlauf bleibt erhalten.')) {
      return;
    }
    try {
      await api('/api/shopping/clear', { method: 'POST' });
      await loadShopping();
      toast('Einkaufsliste aufgeräumt.', 'success');
    } catch (error) {
      toast(error.message, 'error');
    }
  });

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

  function renderAssistantProposal(proposal) {
    if (!assistantProposal) return;
    assistantProposal.replaceChildren();
    if (!proposal) {
      assistantProposal.hidden = true;
      return;
    }
    assistantProposal.hidden = false;

    if (proposal.reply) {
      assistantProposal.append(el('p', 'assistant-reply', proposal.reply));
    }

    const controls = [];
    const list = el('div', 'proposal-list');

    for (const item of proposal.shopping || []) {
      const row = el('label', 'proposal-item');
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.checked = true;
      checkbox.setAttribute('aria-label', `${item.name} übernehmen`);
      row.append(checkbox, el('span', 'proposal-name', item.name));
      row.append(
        el(
          'span',
          `proposal-meta proposal-meta--${item.source === 'history' ? 'history' : 'new'}`,
          item.source === 'history' ? `${item.count}× gekauft` : 'neu',
        ),
      );
      list.append(row);
      controls.push({ kind: 'shopping', item, checkbox });
    }

    for (const todo of proposal.todos || []) {
      const row = el('label', 'proposal-item');
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.checked = true;
      checkbox.setAttribute('aria-label', `${todo.title} übernehmen`);
      row.append(checkbox, el('span', 'proposal-name', todo.title));
      row.append(
        el('span', 'proposal-meta', todo.due_date ? formatDate(todo.due_date) : 'To-do'),
      );
      list.append(row);
      controls.push({ kind: 'todo', item: todo, checkbox });
    }

    if (controls.length > 0) assistantProposal.append(list);

    const actions = el('div', 'assistant-actions');

    if (controls.length > 0) {
      const apply = el('button', 'btn btn-primary btn-small', 'Übernehmen');
      apply.type = 'button';
      apply.addEventListener('click', async () => {
        const shopping = controls
          .filter((control) => control.kind === 'shopping' && control.checkbox.checked)
          .map((control) => ({ name: control.item.name, source: control.item.source }));
        const todos = controls
          .filter((control) => control.kind === 'todo' && control.checkbox.checked)
          .map((control) => ({
            title: control.item.title,
            due_date: control.item.due_date,
          }));

        if (shopping.length === 0 && todos.length === 0) {
          toast('Nichts ausgewählt.', 'info');
          return;
        }

        apply.disabled = true;
        try {
          const result = await api('/api/assistant/apply', {
            method: 'POST',
            body: { shopping, todos },
          });
          await loadAll();
          const applied =
            (result.applied?.shopping?.length || 0) + (result.applied?.todos?.length || 0);
          toast(
            applied > 0 ? `${applied} übernommen.` : 'Nichts Neues hinzugefügt.',
            applied > 0 ? 'success' : 'info',
          );
          assistantProposal.hidden = true;
          assistantProposal.replaceChildren();
          if (composerText) {
            composerText.value = '';
            composerText.focus();
          }
        } catch (error) {
          apply.disabled = false;
          toast(error.message, 'error');
        }
      });
      actions.append(apply);
    }

    const dismiss = el('button', 'btn btn-ghost btn-small', 'Verwerfen');
    dismiss.type = 'button';
    dismiss.addEventListener('click', () => {
      assistantProposal.hidden = true;
      assistantProposal.replaceChildren();
    });
    actions.append(dismiss);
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
      renderAssistantProposal(result.proposal);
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
        const result = await api('/api/shopping', { method: 'POST', body: { name: text } });
        toast(
          result.created ? 'Artikel hinzugefügt.' : 'Steht schon auf der Liste.',
          'success',
        );
      }
      composerText.value = '';
      await loadAll();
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
  // permission is handled on the dedicated /benachrichtigungen page.
  if (window.HaushaltPush) {
    window.HaushaltPush.register().catch(() => {});
  }

  loadAll().catch((error) => toast(error.message, 'error'));

  // Keep the shared list reasonably fresh without interrupting an active form.
  setInterval(() => {
    if (document.hidden) return;
    const active = document.activeElement;
    if (active && ['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON'].includes(active.tagName)) return;
    if (document.querySelector('.date-editor:not([hidden])')) return;
    loadAll().catch(() => {});
  }, 45_000);

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) loadAll().catch(() => {});
  });
})();
