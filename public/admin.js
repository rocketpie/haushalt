'use strict';

(() => {
  const rows = document.getElementById('user-rows');
  if (!rows) return;

  const form = document.getElementById('user-form');
  const emailInput = document.getElementById('user-email');
  const adminInput = document.getElementById('user-admin');
  const toastEl = document.getElementById('toast');
  const currentEmail = document.body.dataset.email || '';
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

  function formatCreated(value) {
    try {
      return new Intl.DateTimeFormat('de-DE', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
      }).format(new Date(value));
    } catch {
      return value;
    }
  }

  function render(users) {
    rows.replaceChildren();

    for (const user of users) {
      const tr = document.createElement('tr');

      const emailCell = document.createElement('td');
      emailCell.append(el('span', 'user-email', user.email));

      const roleCell = document.createElement('td');
      roleCell.append(
        el(
          'span',
          `role-badge role-badge--${user.is_admin ? 'admin' : 'member'}`,
          user.is_admin ? 'Admin' : 'Mitglied',
        ),
      );

      const createdCell = document.createElement('td');
      createdCell.append(el('span', 'user-created', formatCreated(user.created_at)));

      const actionsCell = document.createElement('td');
      const actions = el('div', 'user-actions');

      const roleButton = el(
        'button',
        'role-toggle',
        user.is_admin ? 'Admin entziehen' : 'Zum Admin machen',
      );
      roleButton.type = 'button';
      roleButton.addEventListener('click', async () => {
        roleButton.disabled = true;
        try {
          await api(`/api/admin/users/${user.id}`, {
            method: 'PATCH',
            body: { is_admin: !user.is_admin },
          });
          await load();
          toast(user.is_admin ? 'Admin-Rechte entzogen.' : 'Zum Admin gemacht.', 'success');
        } catch (error) {
          roleButton.disabled = false;
          toast(error.message, 'error');
        }
      });

      const deleteButton = el('button', 'icon-btn');
      deleteButton.type = 'button';
      deleteButton.title = 'Freigabe entfernen';
      deleteButton.setAttribute('aria-label', `Freigabe für ${user.email} entfernen`);
      deleteButton.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none"><path d="M4 7h16M9 7V4h6v3M6.5 7l.8 13h9.4l.8-13M10 11v5M14 11v5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
      deleteButton.addEventListener('click', async () => {
        if (!window.confirm(`Freigabe für „${user.email}“ wirklich entfernen?`)) return;
        deleteButton.disabled = true;
        try {
          await api(`/api/admin/users/${user.id}`, { method: 'DELETE' });
          if (user.email.toLowerCase() === currentEmail.toLowerCase()) {
            window.location.assign('/login');
            return;
          }
          await load();
          toast('Freigabe entfernt.', 'success');
        } catch (error) {
          deleteButton.disabled = false;
          toast(error.message, 'error');
        }
      });

      actions.append(roleButton, deleteButton);
      actionsCell.append(actions);
      tr.append(emailCell, roleCell, createdCell, actionsCell);
      rows.append(tr);
    }

    if (users.length === 0) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 4;
      td.className = 'table-loading';
      td.textContent = 'Keine Benutzer freigeschaltet.';
      tr.append(td);
      rows.append(tr);
    }
  }

  async function load() {
    try {
      const data = await api('/api/admin/users');
      render(data.users);
    } catch (error) {
      toast(error.message, 'error');
      rows.replaceChildren();
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 4;
      td.className = 'table-loading';
      td.textContent = 'Benutzer konnten nicht geladen werden.';
      tr.append(td);
      rows.append(tr);
    }
  }

  form?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const email = emailInput.value.trim();
    if (!email) return;

    const button = form.querySelector('button[type="submit"]');
    button.disabled = true;
    try {
      await api('/api/admin/users', {
        method: 'POST',
        body: { email, is_admin: adminInput.checked },
      });
      emailInput.value = '';
      adminInput.checked = false;
      await load();
      toast('E-Mail-Adresse freigeschaltet.', 'success');
      emailInput.focus();
    } catch (error) {
      toast(error.message, 'error');
    } finally {
      button.disabled = false;
    }
  });

  load();
})();
