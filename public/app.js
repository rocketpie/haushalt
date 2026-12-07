'use strict';

(() => {
  const $ = (selector) => document.querySelector(selector);
  const TRASH_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none"><path d="M4 7h16M9 7V4h6v3M6.5 7l.8 13h9.4l.8-13M10 11v5M14 11v5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

  const state = {
    shopping: null,
    todos: null,
  };

  const hasShopping = Boolean($('#shopping-form'));
  const hasTodos = Boolean($('#todo-form'));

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

  // ------------------------------------------------------------------ forms

  const shoppingForm = $('#shopping-form');
  const shoppingInput = $('#shopping-name');
  if (shoppingForm) {
    shoppingForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      const name = shoppingInput.value.trim();
      if (!name) return;
      const button = shoppingForm.querySelector('button[type="submit"]');
      button.disabled = true;
      try {
        const result = await api('/api/shopping', { method: 'POST', body: { name } });
        shoppingInput.value = '';
        await loadShopping();
        shoppingInput.focus();
        toast(result.created ? 'Artikel hinzugefügt.' : 'Steht schon auf der Liste.', 'success');
      } catch (error) {
        toast(error.message, 'error');
      } finally {
        button.disabled = false;
      }
    });
  }

  const todoForm = $('#todo-form');
  const todoTitle = $('#todo-title');
  const todoDue = $('#todo-due');
  if (todoForm) {
    todoForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      const title = todoTitle.value.trim();
      if (!title) return;
      const button = todoForm.querySelector('button[type="submit"]');
      button.disabled = true;
      try {
        await api('/api/todos', {
          method: 'POST',
          body: { title, due_date: todoDue.value || null },
        });
        todoTitle.value = '';
        todoDue.value = '';
        await loadTodos();
        todoTitle.focus();
        toast('To-do hinzugefügt.', 'success');
      } catch (error) {
        toast(error.message, 'error');
      } finally {
        button.disabled = false;
      }
    });
  }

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

  // -------------------------------------------------------------- assistant

  const assistantForm = $('#assistant-form');
  const assistantText = $('#assistant-text');
  const assistantProposal = $('#assistant-proposal');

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
          if (assistantText) {
            assistantText.value = '';
            assistantText.focus();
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

  if (assistantForm) {
    assistantForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      const text = assistantText.value.trim();
      if (!text) return;

      const button = assistantForm.querySelector('button[type="submit"]');
      button.disabled = true;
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
        button.disabled = false;
      }
    });
  }

  // ------------------------------------------------------------- web push

  const pushStatus = $('#push-status');
  const pushEnable = $('#push-enable');
  const pushTest = $('#push-test');
  const pushModal = $('#push-modal');
  const pushEnv = window.HaushaltPush
    ? window.HaushaltPush.detect()
    : { ios: false, standalone: true, supported: false };
  const isIOS = pushEnv.ios;
  const isStandalone = pushEnv.standalone;

  let swRegistration = null;
  let pushInitialised = false;

  function pushSupported() {
    return pushEnv.supported;
  }

  function setPushUi(message, tone = 'normal', { enable = false, test = false } = {}) {
    if (pushStatus) pushStatus.textContent = message;
    const card = $('#push-card');
    if (card) {
      card.classList.remove('push-card--active', 'push-card--warn');
      if (tone === 'active') card.classList.add('push-card--active');
      if (tone === 'warn') card.classList.add('push-card--warn');
    }
    if (pushEnable) pushEnable.hidden = !enable;
    if (pushTest) pushTest.hidden = !test;
  }

  async function getRegistration() {
    if (!swRegistration) {
      swRegistration = await window.HaushaltPush.register();
    }
    return swRegistration;
  }

  async function saveSubscription(subscription) {
    await api('/api/push/subscribe', {
      method: 'POST',
      body: { subscription: subscription.toJSON() },
    });
  }

  async function refreshPushUi() {
    const env = window.HaushaltPush.detect();
    const state = window.HaushaltPush.guideState(env);

    if (state === 'ios-wrong-browser') {
      setPushUi(
        'Auf dem iPhone geht Push nur in Safari (als Web-App). Firefox, Opera, Chrome und Edge können es dort nicht. Details unter „Hilfe“.',
        'warn',
      );
      return;
    }

    if (state === 'ios-add-to-home') {
      setPushUi(
        'Füge Haushalt über „Teilen → Zum Home-Bildschirm“ hinzu und öffne es über das neue Icon. Danach kannst du Benachrichtigungen aktivieren.',
        'warn',
      );
      return;
    }

    if (state === 'ios-too-old') {
      setPushUi('Benachrichtigungen brauchen iOS 16.4 oder neuer.', 'warn');
      return;
    }

    if (state === 'insecure') {
      setPushUi('Benachrichtigungen brauchen eine HTTPS-Verbindung.', 'warn');
      return;
    }

    if (state === 'unsupported') {
      setPushUi(
        'Dieser Browser kann keine Push-Benachrichtigungen empfangen. Details unter „Hilfe“.',
        'normal',
      );
      return;
    }

    if (state === 'blocked') {
      setPushUi(
        env.ios
          ? 'Benachrichtigungen sind in den iOS-Einstellungen blockiert. Details unter „Hilfe“.'
          : 'Benachrichtigungen sind im Browser blockiert. Erlaube sie in den Website-Einstellungen.',
        'warn',
      );
      return;
    }

    const registration = await getRegistration();
    const subscription = await registration.pushManager.getSubscription();

    if (subscription) {
      setPushUi('Aktiv. Du bekommst eine Erinnerung, wenn ein To-do fällig ist.', 'active', {
        test: true,
      });
      try {
        await saveSubscription(subscription);
      } catch {
        // The subscription still works locally; the next request can retry.
      }
      return;
    }

    if (env.permission === 'granted') {
      setPushUi('Erlaubt, aber noch nicht abonniert. Schließe die Aktivierung ab.', 'warn', {
        enable: true,
      });
      return;
    }

    setPushUi(
      'Noch nicht aktiviert. Erlaube Benachrichtigungen, damit Erinnerungen ankommen.',
      'normal',
      { enable: true },
    );
  }

  async function enablePush() {
    if (!pushSupported()) {
      toast('Dieser Browser unterstützt keine Push-Benachrichtigungen.', 'error');
      return;
    }
    hidePushModal();

    try {
      let permission = Notification.permission;
      if (permission === 'default') {
        permission = await Notification.requestPermission();
      }
      if (permission !== 'granted') {
        setPushUi(
          'Benachrichtigungen wurden nicht erlaubt. Du kannst sie später in den Browser-Einstellungen aktivieren.',
          'warn',
        );
        localStorage.setItem('haushalt.pushPromptDismissed', String(Date.now()));
        toast('Benachrichtigungen nicht aktiviert.', 'info');
        return;
      }

      const config = await api('/api/push/config');
      const registration = await getRegistration();
      let subscription = await registration.pushManager.getSubscription();
      if (!subscription) {
        subscription = await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: window.HaushaltPush.urlBase64ToUint8Array(config.publicKey),
        });
      }
      await saveSubscription(subscription);
      await refreshPushUi();
      toast('Benachrichtigungen aktiviert.', 'success');
    } catch (error) {
      toast(error.message || 'Benachrichtigungen konnten nicht aktiviert werden.', 'error');
    }
  }

  function showPushModal() {
    if (!pushModal || !pushSupported() || Notification.permission !== 'default') return;
    if (isIOS && !isStandalone) return;
    pushModal.hidden = false;
    document.body.classList.add('modal-open');
    $('#push-modal-enable')?.focus();
  }

  function hidePushModal() {
    if (!pushModal) return;
    pushModal.hidden = true;
    document.body.classList.remove('modal-open');
  }

  pushEnable?.addEventListener('click', enablePush);
  $('#push-modal-enable')?.addEventListener('click', enablePush);
  $('#push-modal-later')?.addEventListener('click', () => {
    localStorage.setItem('haushalt.pushPromptDismissed', String(Date.now()));
    hidePushModal();
  });
  pushModal?.addEventListener('click', (event) => {
    if (event.target === pushModal) {
      localStorage.setItem('haushalt.pushPromptDismissed', String(Date.now()));
      hidePushModal();
    }
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && pushModal && !pushModal.hidden) hidePushModal();
  });

  pushTest?.addEventListener('click', async () => {
    pushTest.disabled = true;
    try {
      await api('/api/push/test', { method: 'POST' });
      toast('Testbenachrichtigung gesendet.', 'success');
    } catch (error) {
      toast(error.message, 'error');
    } finally {
      pushTest.disabled = false;
    }
  });

  async function initPush() {
    if (pushInitialised) return;
    pushInitialised = true;
    try {
      await refreshPushUi();
    } catch (error) {
      setPushUi('Benachrichtigungen konnten nicht geprüft werden.', 'warn');
      console.warn(error);
      return;
    }

    if (
      pushSupported() &&
      !isIOS &&
      Notification.permission === 'default' &&
      !(isIOS && !isStandalone)
    ) {
      const dismissed = Number(localStorage.getItem('haushalt.pushPromptDismissed') || 0);
      if (Date.now() - dismissed > 7 * 86_400_000) {
        setTimeout(showPushModal, 1400);
      }
    }
  }

  // ------------------------------------------------------------------ start

  const params = new URLSearchParams(window.location.search);
  if (params.get('welcome') === '1') {
    toast('Du bist angemeldet.', 'success');
    window.history.replaceState(null, '', `${window.location.pathname}${window.location.hash}`);
  }

  loadAll().catch((error) => toast(error.message, 'error'));
  initPush();

  // Keep the shared list reasonably fresh without interrupting an active form.
  setInterval(() => {
    if (document.hidden) return;
    if (pushModal && !pushModal.hidden) return;
    const active = document.activeElement;
    if (active && ['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON'].includes(active.tagName)) return;
    if (document.querySelector('.date-editor:not([hidden])')) return;
    loadAll().catch(() => {});
  }, 45_000);

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) loadAll().catch(() => {});
  });
})();
