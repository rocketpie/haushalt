'use strict';

(() => {
  const listEl = document.getElementById('purchase-list');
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

  function formatDate(value) {
    if (!value) return '';
    const [year, month, day] = value.split('-').map(Number);
    return new Intl.DateTimeFormat('de-DE', {
      weekday: 'short',
      day: '2-digit',
      month: 'long',
      year: 'numeric',
    }).format(new Date(year, month - 1, day));
  }

  function formatPrice(cents) {
    if (cents === null || cents === undefined) return 'Preis offen';
    return new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' }).format(
      cents / 100,
    );
  }

  function renderPurchase(purchase) {
    const card = el('article', 'card purchase-card');
    const header = el('div', 'purchase-head');

    const title = el('div', 'purchase-title');
    title.append(el('h2', '', purchase.market || 'Unbekannter Markt'));
    title.append(el('p', 'muted', formatDate(purchase.purchased_on)));
    header.append(title);

    const summary = el('div', 'purchase-summary');
    summary.append(el('strong', '', formatPrice(purchase.total_price_cents)));
    summary.append(el('span', 'muted', `${purchase.items.length} Artikel`));
    header.append(summary);
    card.append(header);

    const items = el('ul', 'purchase-items');
    for (const item of purchase.items) {
      const qty = Number(item.quantity) > 1 ? `${Number(item.quantity)}× ` : '';
      items.append(el('li', '', `${qty}${item.name}`));
    }
    card.append(items);

    const edit = el('button', 'btn btn-ghost btn-small', 'Markt und Preis ändern');
    edit.type = 'button';
    card.append(edit);

    const form = el('form', 'purchase-edit');
    form.hidden = true;

    const marketLabel = el('label', 'field');
    marketLabel.append(el('span', '', 'Markt'));
    const marketInput = document.createElement('input');
    marketInput.type = 'text';
    marketInput.name = 'market';
    marketInput.value = purchase.market || '';
    marketInput.maxLength = 120;
    marketInput.required = true;
    marketLabel.append(marketInput);
    form.append(marketLabel);

    const priceLabel = el('label', 'field');
    priceLabel.append(el('span', '', 'Gesamtpreis (optional)'));
    const priceInput = document.createElement('input');
    priceInput.type = 'text';
    priceInput.name = 'total_price';
    priceInput.inputMode = 'decimal';
    priceInput.value =
      purchase.total_price_cents === null || purchase.total_price_cents === undefined
        ? ''
        : (purchase.total_price_cents / 100).toFixed(2);
    priceLabel.append(priceInput);
    form.append(priceLabel);

    const actions = el('div', 'purchase-edit-actions');
    const cancel = el('button', 'btn btn-ghost btn-small', 'Abbrechen');
    cancel.type = 'button';
    const save = el('button', 'btn btn-primary btn-small', 'Speichern');
    save.type = 'submit';
    actions.append(cancel, save);
    form.append(actions);
    card.append(form);

    edit.addEventListener('click', () => {
      form.hidden = !form.hidden;
      edit.hidden = !form.hidden;
      if (!form.hidden) marketInput.focus();
    });
    cancel.addEventListener('click', () => {
      form.hidden = true;
      edit.hidden = false;
      marketInput.value = purchase.market || '';
      priceInput.value =
        purchase.total_price_cents === null || purchase.total_price_cents === undefined
          ? ''
          : (purchase.total_price_cents / 100).toFixed(2);
    });

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const rawPrice = priceInput.value.trim();
      const cents = rawPrice ? Math.round(Number(rawPrice.replace(',', '.')) * 100) : null;
      if (cents !== null && (!Number.isInteger(cents) || cents < 0)) {
        toast('Bitte gib einen gültigen Preis an.', 'error');
        return;
      }

      save.disabled = true;
      try {
        await api(`/api/purchases/${purchase.id}`, {
          method: 'PATCH',
          body: { market: marketInput.value.trim(), total_price_cents: cents },
        });
        await loadPurchases();
        toast('Einkauf aktualisiert.', 'success');
      } catch (error) {
        save.disabled = false;
        toast(error.message, 'error');
      }
    });

    return card;
  }

  async function loadPurchases() {
    try {
      const data = await api('/api/purchases');
      listEl.replaceChildren();
      if (data.purchases.length === 0) {
        listEl.append(el('p', 'empty-state', 'Noch keine Einkäufe abgeschlossen.'));
        return;
      }
      for (const purchase of data.purchases) listEl.append(renderPurchase(purchase));
    } catch (error) {
      listEl.replaceChildren(el('p', 'empty-state', error.message));
    }
  }

  loadPurchases();
})();
