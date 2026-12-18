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

  const sendingOperationIds = new Set();
  let queueDrainPromise = null;

  function readQueue() {
    const stored = readStoredJson(queueKey, []);
    if (!Array.isArray(stored)) return [];
    let migrated = false;
    const queue = [];
    for (const operation of stored) {
      if (!operation || !['add', 'check', 'set_quantity', 'move'].includes(operation.op)) continue;
      let next = operation;
      // Earlier builds stored operations without their own id. Keep an
      // existing queue usable after an update instead of dropping it.
      if (typeof operation.op_id !== 'string' || !operation.op_id) {
        next = { ...operation, op_id: newClientId() };
        migrated = true;
      }
      queue.push(next);
    }
    if (migrated) writeStoredJson(queueKey, queue);
    return queue;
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

  function normalizeQty(value) {
    const n = Number(value);
    if (!Number.isInteger(n) || n < 1) return 1;
    return Math.min(99, n);
  }

  const POSITION_STEP = 1;
  const POSITION_HASH_BITS = 24;

  function hashPositionKey(value) {
    let hash = 2166136261;
    for (const character of String(value)) {
      hash ^= character.codePointAt(0);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 8) & 0xffffff;
  }

  // Absolute order between the two neighbours in the current local list.
  // The hash keeps independent inserts between the same neighbours apart and
  // deterministic; it loses bits as the gap shrinks so it never spills past a
  // neighbour or below the representable double resolution.
  function shoppingMoveOrder(entry, previousEntry, nextEntry) {
    let lower;
    let upper;
    if (previousEntry && nextEntry) {
      lower = Number(previousEntry.position);
      upper = Number(nextEntry.position);
    } else if (previousEntry) {
      lower = Number(previousEntry.position);
      upper = lower + POSITION_STEP;
    } else if (nextEntry) {
      upper = Number(nextEntry.position);
      lower = upper - POSITION_STEP;
    } else {
      return null;
    }
    if (!Number.isFinite(lower) || !Number.isFinite(upper) || upper <= lower) return null;

    const gap = upper - lower;
    const resolution = Math.max(Math.abs(lower), Math.abs(upper), 1) * Number.EPSILON;
    const availableBits = Math.floor(Math.log2(gap / resolution));
    if (!Number.isFinite(availableBits)) return null;
    const jitterBits = Math.max(0, Math.min(POSITION_HASH_BITS, availableBits - 2));

    let fraction = 0.5;
    if (jitterBits > 0) {
      const hash = hashPositionKey(entry.id ?? entry.client_id);
      const bins = 2 ** jitterBits;
      const bin = hash >>> (POSITION_HASH_BITS - jitterBits);
      fraction = 0.25 + 0.5 * ((bin + 0.5) / bins);
    }
    const order = lower + gap * fraction;
    if (!Number.isFinite(order) || !(order > lower && order < upper)) return null;
    return order;
  }

  const QTY_STEPS = (() => {
    const steps = [];
    for (let i = 1; i <= 19; i += 1) steps.push(i);
    for (let i = 20; i <= 50; i += 5) steps.push(i);
    return steps;
  })();

  function nearestQtyStep(value) {
    const n = normalizeQty(value);
    let best = QTY_STEPS[0];
    let bestDist = Math.abs(n - best);
    for (const step of QTY_STEPS) {
      const dist = Math.abs(n - step);
      if (dist < bestDist) {
        best = step;
        bestDist = dist;
      }
    }
    return best;
  }

  function parseShoppingInput(raw) {
    const text = String(raw || '').trim().replace(/\s+/g, ' ');
    const patterns = [
      /^(\d{1,2})\s*[x×]\s+(.+)$/i,
      /^(.+?)\s+[x×]\s*(\d{1,2})$/i,
    ];
    for (const pattern of patterns) {
      const match = text.match(pattern);
      if (!match) continue;
      const qtyFirst = pattern === patterns[0];
      const quantity = normalizeQty(qtyFirst ? match[1] : match[2]);
      const name = String(qtyFirst ? match[2] : match[1]).trim();
      if (name) return { name, quantity };
    }
    return { name: text, quantity: 1 };
  }

  function entryDomId(entry) {
    return entry?.pending ? `local:${entry.client_id}` : String(entry?.id);
  }

  function findShoppingEntry(entryId) {
    const entries = state.shopping?.entries || [];
    return entries.find((entry) => entryDomId(entry) === String(entryId)) || null;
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

  async function api(path, { method = 'GET', body, timeoutMs = 15_000 } = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let response;
    let data;
    try {
      response = await fetch(path, {
        method,
        headers: {
          Accept: 'application/json',
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        cache: 'no-store',
        signal: controller.signal,
      });
      data = await response.json().catch(() => ({}));
    } catch (error) {
      if (error?.name === 'AbortError') {
        throw new Error('Die Anfrage hat zu lange gedauert.');
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
    if (response.status === 401) {
      window.location.assign('/login');
      throw new Error('Bitte melde dich erneut an.');
    }
    if (!response.ok) {
      if (data.requestId) {
        try {
          sessionStorage.setItem('haushalt:lastRequestId', data.requestId);
        } catch {
          // Private mode may disable storage; the feedback form stays optional.
        }
      }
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
      if (!row || row.parentElement !== container || row.dataset.editing === '1') return;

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
        const nodes = [...container.querySelectorAll('.item')];
        const currentDomOrder = nodes.map((node) => node.dataset.id);
        if (currentDomOrder.join(',') === startOrder.join(',')) return;
        const movedIndex = nodes.indexOf(row);
        const movedId = Number(row.dataset.id);
        const previousId =
          movedIndex > 0 ? Number(nodes[movedIndex - 1].dataset.id) : null;
        const nextId =
          movedIndex >= 0 && movedIndex < nodes.length - 1
            ? Number(nodes[movedIndex + 1].dataset.id)
            : null;
        onReorder(
          nodes.map((node) => Number(node.dataset.id)),
          {
            domIds: currentDomOrder,
            movedDomId: row.dataset.id,
            movedId,
            previousId,
            nextId,
          },
        );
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

  let editingShoppingId = null;

  function focusShoppingEditor() {
    const input = $('#shopping-active')?.querySelector('.item.is-editing .item-edit-name');
    if (!input) return;
    input.focus({ preventScroll: true });
    input.select();
  }

  function setQuantityLocal(entry, quantity) {
    const q = normalizeQty(quantity);
    if (normalizeQty(entry.quantity) === q) return false;
    entry.quantity = q;
    queueQuantity(entry, q);
    saveShoppingCache();
    void drainShoppingQueue();
    return true;
  }

  function attachQtyGesture(button, entry) {
    let pointerId = null;
    let startY = 0;
    let startQty = 1;
    let activeQty = 1;
    let timer = null;
    let dragging = false;

    const cleanup = () => {
      clearTimeout(timer);
      timer = null;
      dragging = false;
      pointerId = null;
      button.classList.remove('is-qty-dragging');
    };

    const startDrag = (event) => {
      dragging = true;
      startQty = nearestQtyStep(entry.quantity || 1);
      activeQty = startQty;
      button.classList.add('is-qty-dragging');
      button.setPointerCapture?.(event.pointerId);
    };

    button.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      if (entry.type === 'delimiter') return;
      pointerId = event.pointerId;
      startY = event.clientY;
      startQty = nearestQtyStep(entry.quantity || 1);
      activeQty = startQty;
      timer = setTimeout(() => startDrag(event), 180);
    });

    button.addEventListener('pointermove', (event) => {
      if (event.pointerId !== pointerId) return;
      const dy = event.clientY - startY;
      if (!dragging) {
        if (Math.abs(dy) < 10) return;
        clearTimeout(timer);
        startDrag(event);
      }
      event.preventDefault();
      const stepHeight = 20;
      // Dragging up increases quantity (matching ArrowUp)
      const indexDelta = Math.round(-dy / stepHeight);
      const startIndex = Math.max(0, QTY_STEPS.indexOf(startQty));
      const nextIndex = Math.max(0, Math.min(QTY_STEPS.length - 1, startIndex + indexDelta));
      activeQty = QTY_STEPS[nextIndex];
      button.textContent = `${activeQty}×`;
    });

    const finish = (event) => {
      if (event.pointerId !== pointerId) return;
      const wasDragging = dragging;
      clearTimeout(timer);
      cleanup();
      if (wasDragging) {
        if (activeQty !== normalizeQty(entry.quantity)) {
          setQuantityLocal(entry, activeQty);
          renderShopping();
        } else {
          button.textContent = `${normalizeQty(entry.quantity)}×`;
        }
      }
    };

    button.addEventListener('pointerup', finish);
    button.addEventListener('pointercancel', finish);
    button.addEventListener('lostpointercapture', cleanup);
    button.addEventListener('keydown', (event) => {
      if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
      event.preventDefault();
      const dir = event.key === 'ArrowUp' ? 1 : -1;
      const current = nearestQtyStep(entry.quantity || 1);
      const idx = Math.max(0, QTY_STEPS.indexOf(current));
      const next = QTY_STEPS[Math.max(0, Math.min(QTY_STEPS.length - 1, idx + dir))];
      if (setQuantityLocal(entry, next)) renderShopping();
    });
  }

  function renderShopping() {
    const data = state.shopping;
    const activeEl = $('#shopping-active');
    if (!data || !activeEl) return;

    const emptyEl = $('#shopping-empty');
    const countEl = $('#shopping-count');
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
      const domId = entryDomId(entry);
      row.dataset.id = domId;
      const editing = editingShoppingId === domId;
      if (editing) row.classList.add('is-editing');
      row.dataset.editing = editing ? '1' : '0';
      if (!editing) row.append(dragHandle());

      if (!delimiter && !editing) {
        const label = el('label', 'check');
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.checked = checked;
        checkbox.setAttribute(
          'aria-label',
          checked ? `${entry.name} wieder öffnen` : `${entry.name} abhaken`,
        );
        checkbox.addEventListener('change', () => {
          toggleChecked(entry, checkbox.checked);
        });
        label.append(checkbox);
        row.append(label);

        const qty = normalizeQty(entry.quantity);
        const qtyBtn = el('button', `qty-pill${qty > 1 ? '' : ' is-one'}`, `${qty}×`);
        qtyBtn.type = 'button';
        qtyBtn.title = 'Menge ändern: halten und ziehen';
        qtyBtn.setAttribute('aria-label', `Menge ${qty}. Halten und nach oben oder unten ziehen`);
        attachQtyGesture(qtyBtn, entry);
        row.append(qtyBtn);
      }

      const nameEl = el('span', 'item-name', entry.name);
      row.append(nameEl);

      if (editing) {
        const nameInput = document.createElement('input');
        nameInput.type = 'text';
        nameInput.className = 'item-edit-name';
        nameInput.value = entry.name;
        nameInput.maxLength = 200;
        nameInput.setAttribute('aria-label', 'Name bearbeiten');
        row.replaceChild(nameInput, nameEl);

        let cancelled = false;
        let savePromise = null;

        const saveName = () => {
          if (savePromise) return savePromise;
          const nextName = nameInput.value.trim();
          if (cancelled || !nextName || nextName === entry.name) {
            nameInput.value = entry.name;
            return Promise.resolve(false);
          }
          savePromise = api(`/api/shopping/${entry.id}`, {
            method: 'PATCH',
            body: { name: nextName },
          })
            .then((result) => {
              entry.name = result.entry?.name || nextName;
              saveShoppingCache();
              if (editingShoppingId === domId) {
                const currentInput = $('#shopping-active')?.querySelector(
                  '.item.is-editing .item-edit-name',
                );
                if (currentInput) currentInput.value = entry.name;
              } else {
                renderShopping();
              }
              return true;
            })
            .catch((error) => {
              if (findShoppingEntry(domId)) {
                toast(error.message, 'error');
                nameInput.value = entry.name;
              }
              return false;
            })
            .finally(() => {
              savePromise = null;
            });
          return savePromise;
        };

        nameInput.addEventListener('blur', () => {
          saveName();
        });
        nameInput.addEventListener('keydown', (event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            saveName().finally(() => {
              if (editingShoppingId === domId) {
                editingShoppingId = null;
                renderShopping();
              }
            });
          } else if (event.key === 'Escape') {
            event.preventDefault();
            cancelled = true;
            editingShoppingId = null;
            renderShopping();
          }
        });
      }

      if (!delimiter && !editing) {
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
        if (editing) {
          const toggle = el('button', `item-toggle${delimiter ? ' is-active' : ''}`, '#');
          toggle.type = 'button';
          toggle.title = delimiter ? 'Als Artikel' : 'Als Abschnitt';
          toggle.setAttribute(
            'aria-label',
            delimiter ? `„${entry.name}“ als Artikel` : `„${entry.name}“ als Abschnitt`,
          );
          toggle.addEventListener('click', async () => {
            if (!(await ensureShoppingQueueEmpty())) return;
            toggle.disabled = true;
            try {
              await api(`/api/shopping/${entry.id}`, {
                method: 'PATCH',
                body: { type: delimiter ? 'item' : 'delimiter' },
              });
              editingShoppingId = null;
              await loadShopping();
            } catch (error) {
              toggle.disabled = false;
              toast(error.message, 'error');
            }
          });
          row.append(toggle);

          row.append(
            deleteButton(`„${entry.name}“ löschen`, async () => {
              if (!(await ensureShoppingQueueEmpty())) return;
              try {
                await api(`/api/shopping/${entry.id}`, { method: 'DELETE' });
                editingShoppingId = null;
                await loadShopping();
                toast('Eintrag gelöscht.', 'success');
              } catch (error) {
                toast(error.message, 'error');
              }
            }),
          );
        }

        const editBtn = el('button', `icon-btn edit-toggle${editing ? ' is-active' : ''}`);
        editBtn.type = 'button';
        editBtn.title = editing ? 'Bearbeiten beenden' : 'Bearbeiten';
        editBtn.setAttribute('aria-label', editBtn.title);
        editBtn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none"><path d="M4 20h4l10.2-10.2a1 1 0 0 0 0-1.4L15.6 5.8a1 1 0 0 0-1.4 0L4 16v4Z" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="m12.8 7.2 4 4" stroke="currentColor" stroke-width="1.8"/></svg>';
        editBtn.addEventListener('click', () => {
          if (!editing && readQueue().length > 0) {
            void ensureShoppingQueueEmpty();
            return;
          }
          const nextEditing = !editing;
          editingShoppingId = nextEditing ? domId : null;
          renderShopping();
          if (nextEditing) focusShoppingEditor();
        });
        row.append(editBtn);
      }

      activeEl.append(row);
    }

    emptyEl.hidden = entries.length !== 0;

    // Favourites, entries and history all change here, which is exactly when
    // the composer's suggestion ranking needs a refresh.
    renderComposerSuggestions();
  }

  async function loadShopping() {
    const data = await api('/api/shopping');
    // A local change may have been queued while the request was in flight.
    // Never replace the optimistic list in that case.
    if (readQueue().length > 0) return;
    state.shopping = data;
    offlineNoticeShown = false;
    saveShoppingCache();
    renderShopping();
  }

  // The queue is the single place where local changes wait for the server.
  // Operations are immutable once sending starts; coalescing only touches
  // operations that have not been sent yet.
  function latestUnsentOperation(queue, predicate) {
    for (let index = queue.length - 1; index >= 0; index -= 1) {
      const operation = queue[index];
      if (!predicate(operation)) continue;
      if (sendingOperationIds.has(operation.op_id)) return null;
      return operation;
    }
    return null;
  }

  function queueCheck(entry, checked) {
    const queue = readQueue();
    if (entry.pending) {
      // The add stays immutable. A tick before the add is confirmed becomes a
      // follow-up that resolves through client_id once the server id is known.
      const waiting = latestUnsentOperation(
        queue,
        (operation) => operation.op === 'check' && operation.client_id === entry.client_id,
      );
      if (waiting) waiting.checked = checked;
      else {
        queue.push({
          op_id: newClientId(),
          op: 'check',
          client_id: entry.client_id,
          checked,
        });
      }
      saveQueue(queue);
      return;
    }

    const waiting = latestUnsentOperation(
      queue,
      (operation) =>
        operation.op === 'check' && Number(operation.id) === Number(entry.id) && !operation.client_id,
    );
    if (waiting) waiting.checked = checked;
    else queue.push({ op_id: newClientId(), op: 'check', id: entry.id, checked });
    saveQueue(queue);
  }

  function queueQuantity(entry, quantity) {
    const queue = readQueue();
    if (entry.pending) {
      const waiting = latestUnsentOperation(
        queue,
        (operation) =>
          operation.op === 'set_quantity' && operation.client_id === entry.client_id,
      );
      if (waiting) waiting.quantity = quantity;
      else {
        queue.push({
          op_id: newClientId(),
          op: 'set_quantity',
          client_id: entry.client_id,
          quantity,
        });
      }
      saveQueue(queue);
      return;
    }

    const waiting = latestUnsentOperation(
      queue,
      (operation) =>
        operation.op === 'set_quantity' &&
        Number(operation.id) === Number(entry.id) &&
        !operation.client_id,
    );
    if (waiting) waiting.quantity = quantity;
    else queue.push({ op_id: newClientId(), op: 'set_quantity', id: entry.id, quantity });
    saveQueue(queue);
  }

  function queueMove(entry, order) {
    const queue = readQueue();
    const waiting = latestUnsentOperation(
      queue,
      (operation) => {
        if (operation.op !== 'move') return false;
        if (
          entry.client_id &&
          operation.client_id &&
          operation.client_id === entry.client_id
        ) {
          return true;
        }
        return (
          entry.id !== null &&
          operation.id !== undefined &&
          operation.id !== null &&
          Number(operation.id) === Number(entry.id)
        );
      },
    );
    if (waiting) waiting.order = order;
    else if (entry.pending) {
      queue.push({
        op_id: newClientId(),
        op: 'move',
        client_id: entry.client_id,
        order,
      });
    } else {
      queue.push({ op_id: newClientId(), op: 'move', id: entry.id, order });
    }
    saveQueue(queue);
  }

  function findOperationEntry(operation) {
    const entries = state.shopping?.entries || [];
    if (operation.id !== undefined && operation.id !== null) {
      const byId = entries.find((entry) => Number(entry.id) === Number(operation.id));
      if (byId) return byId;
    }
    if (operation.client_id) {
      return entries.find((entry) => entry.client_id === operation.client_id) || null;
    }
    return null;
  }

  function hasQueuedChangesFor(entry) {
    return readQueue().some((operation) => {
      if (operation.client_id && entry.client_id) {
        if (operation.client_id === entry.client_id) return true;
      }
      return (
        operation.id !== undefined &&
        operation.id !== null &&
        entry.id !== null &&
        Number(operation.id) === Number(entry.id)
      );
    });
  }

  function removeQueueOperation(opId) {
    saveQueue(readQueue().filter((operation) => operation.op_id !== opId));
  }

  function applyOperationResult(operation, result) {
    if (operation.op === 'move') {
      const entry = findOperationEntry(operation);
      if (
        entry &&
        result.entry &&
        Number.isFinite(Number(result.entry.position)) &&
        !hasQueuedChangesFor(entry)
      ) {
        entry.position = Number(result.entry.position);
      }
      return;
    }

    if (operation.op === 'add') {
      const entry = findOperationEntry(operation);
      const serverEntry = result.entry;
      if (!entry || !serverEntry) return;
      entry.id = serverEntry.id;
      entry.type = serverEntry.type;
      entry.name = serverEntry.name;
      // Keep the local id so follow-up operations still find it.
      entry.client_id = operation.client_id;
      entry.pending = false;
      if (!hasQueuedChangesFor(entry)) {
        entry.position = serverEntry.position;
        entry.quantity = normalizeQty(serverEntry.quantity);
        entry.checked_at = serverEntry.checked_at || null;
      }
      return;
    }

    const entry = findOperationEntry(operation);
    if (!entry || !result.entry) return;
    if (!hasQueuedChangesFor(entry)) {
      entry.quantity = normalizeQty(result.entry.quantity);
      entry.checked_at = result.entry.checked_at || null;
    }
  }

  async function sendQueuedOperation(operation) {
    if (operation.op === 'add') {
      return api('/api/shopping', {
        method: 'POST',
        body: {
          name: operation.name,
          quantity: operation.quantity,
          checked: operation.checked === true,
          client_id: operation.client_id,
        },
        timeoutMs: 10_000,
      });
    }

    const entry = findOperationEntry(operation);
    const id =
      operation.id !== undefined && operation.id !== null ? operation.id : entry?.id;
    if (!Number.isInteger(Number(id)) || Number(id) < 1) {
      // A follow-up for a pending add whose add response was rejected or
      // lost without a server row can no longer be applied.
      return null;
    }
    if (operation.op === 'check') {
      return api(`/api/shopping/${Number(id)}`, {
        method: 'PATCH',
        body: { checked: operation.checked === true },
        timeoutMs: 10_000,
      });
    }
    if (operation.op === 'move') {
      return api(`/api/shopping/${Number(id)}`, {
        method: 'PATCH',
        body: { order: operation.order },
        timeoutMs: 10_000,
      });
    }
    return api(`/api/shopping/${Number(id)}`, {
      method: 'PATCH',
      body: { quantity: normalizeQty(operation.quantity) },
      timeoutMs: 10_000,
    });
  }

  function drainShoppingQueue() {
    if (queueDrainPromise) return queueDrainPromise;
    queueDrainPromise = (async () => {
      try {
        while (true) {
          const operation = readQueue()[0];
          if (!operation) return true;
          sendingOperationIds.add(operation.op_id);
          try {
            const result = await sendQueuedOperation(operation);
            removeQueueOperation(operation.op_id);
            if (result) applyOperationResult(operation, result);
            saveShoppingCache();
            renderShopping();
          } catch (error) {
            if (error?.status === 401) {
              window.location.assign('/login');
              return false;
            }
            if (error?.status === 404) {
              removeQueueOperation(operation.op_id);
              continue;
            }
            if (error?.status && error.status < 500) {
              removeQueueOperation(operation.op_id);
              toast(error.message || 'Änderung wurde abgelehnt.', 'error');
              continue;
            }
            // Unreachable, timed out or server error: keep the operation and
            // retry on the next trigger. The local list stays as it is.
            return false;
          } finally {
            sendingOperationIds.delete(operation.op_id);
          }
        }
      } finally {
        queueDrainPromise = null;
      }
    })();
    return queueDrainPromise;
  }

  async function ensureShoppingQueueEmpty() {
    if (readQueue().length === 0) return true;
    await drainShoppingQueue();
    if (readQueue().length === 0) return true;
    toast('Bitte warte, bis die Änderungen übertragen sind.', 'info');
    return false;
  }

  function toggleChecked(entry, checked) {
    entry.checked_at = checked ? new Date().toISOString() : null;
    queueCheck(entry, checked);
    saveShoppingCache();
    renderShopping();
    toast(checked ? `„${entry.name}“ abgehakt.` : `„${entry.name}“ ist wieder offen.`, 'success');
    void drainShoppingQueue();
  }

  function addLocalItem(name, quantity = 1) {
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
      quantity: normalizeQty(quantity),
      position: maxPosition + 1,
      checked_at: null,
      client_id: clientId,
      pending: true,
    });
    const queue = readQueue();
    queue.push({
      op_id: newClientId(),
      op: 'add',
      client_id: clientId,
      name,
      quantity: normalizeQty(quantity),
      checked: false,
    });
    saveQueue(queue);
    saveShoppingCache();
    renderShopping();
    return true;
  }

  async function refreshShopping() {
    // Offline reloads need the cached list before queued follow-up operations
    // can resolve their local item ids.
    if (!state.shopping) {
      const cached = readShoppingCache();
      if (cached) {
        state.shopping = cached;
        renderShopping();
      }
    }
    if (readQueue().length > 0) await drainShoppingQueue();
    // Never overwrite local pending changes with an older server list.
    if (readQueue().length > 0) return;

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

  function reorderShopping(ids, move) {
    const entries = state.shopping?.entries || [];
    if (!move || typeof move.movedDomId !== 'string' || !Array.isArray(move.domIds)) {
      renderShopping();
      return;
    }

    const entriesByDomId = new Map(entries.map((entry) => [entryDomId(entry), entry]));
    const ordered = move.domIds.map((domId) => entriesByDomId.get(domId)).filter(Boolean);
    if (ordered.length !== entries.length) {
      renderShopping();
      return;
    }
    const index = ordered.findIndex((entry) => entryDomId(entry) === move.movedDomId);
    if (index < 0) {
      renderShopping();
      return;
    }
    const movedEntry = ordered[index];
    const previousEntry = index > 0 ? ordered[index - 1] : null;
    const nextEntry = index < ordered.length - 1 ? ordered[index + 1] : null;
    const order = shoppingMoveOrder(movedEntry, previousEntry, nextEntry);
    if (order === null) {
      renderShopping();
      toast('Die Reihenfolge ist zu eng geworden. Bitte Einkauf vorbereiten oder abschließen.', 'info');
      return;
    }

    state.shopping.entries = ordered;
    movedEntry.position = order;
    queueMove(movedEntry, order);
    saveShoppingCache();
    renderShopping();
    void drainShoppingQueue();
  }

  async function openCompleteShopping() {
    const data = state.shopping;
    if (!data) return;
    if (!(await ensureShoppingQueueEmpty())) return;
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

  async function openPrepareShopping() {
    if (!state.shopping) return;
    if (!(await ensureShoppingQueueEmpty())) return;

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
  const composerSuggestions = $('#composer-suggestions');
  const composerKind = composerForm?.dataset.kind || 'shopping';

  let visibleSuggestionNames = [];
  let activeSuggestionIndex = -1;

  function setComposerBusy(busy) {
    for (const button of [composerAsk, composerAdd]) {
      if (button) button.disabled = busy;
    }
  }

  // ------------------------------------------------------- suggestions

  function suggestionOptionDomId(index) {
    return `composer-suggestion-${index}`;
  }

  function suggestionNamesForCurrentShoppingInput() {
    const suggestionBuilder = window.HaushaltSuggestions;
    const shopping = state.shopping;
    if (composerKind !== 'shopping' || !suggestionBuilder || !shopping) return [];

    const openItemNames = (shopping.entries || [])
      .filter((entry) => entry.type === 'item' && !entry.checked_at)
      .map((entry) => entry.name);

    return suggestionBuilder.buildShoppingSuggestions({
      typedText: composerText?.value || '',
      favoriteNames: shopping.favorites || [],
      historyNames: shopping.suggestions || [],
      openItemNames,
      maximumCount: 3,
    });
  }

  function syncComposerSuggestionAria() {
    if (!composerText) return;
    const isOpen = Boolean(composerSuggestions && !composerSuggestions.hidden);
    composerText.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
    if (isOpen && activeSuggestionIndex >= 0) {
      composerText.setAttribute(
        'aria-activedescendant',
        suggestionOptionDomId(activeSuggestionIndex),
      );
    } else {
      composerText.removeAttribute('aria-activedescendant');
    }
  }

  function hideComposerSuggestions() {
    visibleSuggestionNames = [];
    activeSuggestionIndex = -1;
    if (composerSuggestions) {
      composerSuggestions.hidden = true;
      composerSuggestions.replaceChildren();
    }
    syncComposerSuggestionAria();
  }

  function setActiveSuggestion(nextIndex) {
    const count = visibleSuggestionNames.length;
    if (count === 0) return;
    activeSuggestionIndex = ((nextIndex % count) + count) % count;
    if (!composerSuggestions) return;

    for (const [index, option] of [...composerSuggestions.children].entries()) {
      const isActive = index === activeSuggestionIndex;
      option.classList.toggle('is-active', isActive);
      option.setAttribute('aria-selected', String(isActive));
    }
    syncComposerSuggestionAria();
    composerSuggestions.children[activeSuggestionIndex]?.scrollIntoView({ block: 'nearest' });
  }

  function renderComposerSuggestions() {
    if (!composerSuggestions) return;
    // Background refreshes call this too; only show the popover while the
    // composer actually has focus.
    if (document.activeElement !== composerText) {
      hideComposerSuggestions();
      return;
    }

    const names = suggestionNamesForCurrentShoppingInput();
    visibleSuggestionNames = names;
    activeSuggestionIndex = -1;
    composerSuggestions.replaceChildren();

    names.forEach((name, index) => {
      const option = document.createElement('div');
      option.className = 'composer-suggestion';
      option.id = suggestionOptionDomId(index);
      option.setAttribute('role', 'option');
      option.setAttribute('aria-selected', 'false');
      option.textContent = name;
      // pointerdown runs before the input's blur, so a tap cannot remove the
      // option before the selection lands.
      option.addEventListener('pointerdown', (event) => {
        event.preventDefault();
        selectComposerSuggestion(name);
      });
      composerSuggestions.append(option);
    });

    composerSuggestions.hidden = names.length === 0;
    syncComposerSuggestionAria();
  }

  function addShoppingItem(name, quantity) {
    const added = addLocalItem(name, quantity);
    toast(
      added ? 'Artikel hinzugefügt.' : 'Steht schon auf der Liste.',
      added ? 'success' : 'info',
    );
    if (added) void drainShoppingQueue();
  }

  async function selectComposerSuggestion(name) {
    if (!name || composerKind !== 'shopping') return;

    // Clearing before the request prevents a load/render in between from
    // reopening the popover for the same typed text.
    hideComposerSuggestions();
    if (composerText) composerText.value = '';
    if (assistantProposal) {
      assistantProposal.hidden = true;
      assistantProposal.replaceChildren();
    }

    setComposerBusy(true);
    try {
      addShoppingItem(name, 1);
      composerText?.focus();
    } catch (error) {
      toast(error.message, 'error');
    } finally {
      setComposerBusy(false);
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

    hideComposerSuggestions();
    setComposerBusy(true);
    assistantProposal.hidden = false;
    assistantProposal.replaceChildren(el('p', 'assistant-reply', 'Einen Moment …'));

    try {
      if (!(await ensureShoppingQueueEmpty())) {
        assistantProposal.hidden = true;
        assistantProposal.replaceChildren();
        return;
      }
      const result = await api('/api/assistant', {
        method: 'POST',
        body: { text, path: window.location.pathname },
      });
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
    const raw = composerText?.value.trim() || '';
    if (!raw) return;
    const { name, quantity } = composerKind === 'todos' ? { name: raw, quantity: 1 } : parseShoppingInput(raw);
    if (!name) return;

    hideComposerSuggestions();
    if (assistantProposal) {
      assistantProposal.hidden = true;
      assistantProposal.replaceChildren();
    }

    setComposerBusy(true);
    try {
      if (composerKind === 'todos') {
        await api('/api/todos', { method: 'POST', body: { title: name } });
        toast('To-do hinzugefügt.', 'success');
      } else {
        addShoppingItem(name, quantity);
      }
      composerText.value = '';
      if (composerKind === 'todos') await loadTodos();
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

  if (composerText && composerSuggestions) {
    composerText.addEventListener('input', renderComposerSuggestions);
    composerText.addEventListener('focus', renderComposerSuggestions);
    composerText.addEventListener('blur', hideComposerSuggestions);
    composerText.addEventListener('keydown', (event) => {
      const suggestionsOpen =
        !composerSuggestions.hidden && visibleSuggestionNames.length > 0;

      if (event.key === 'ArrowDown' && suggestionsOpen) {
        event.preventDefault();
        setActiveSuggestion(activeSuggestionIndex + 1);
        return;
      }
      if (event.key === 'ArrowUp' && suggestionsOpen) {
        event.preventDefault();
        setActiveSuggestion(activeSuggestionIndex - 1);
        return;
      }
      if (event.key === 'Escape' && suggestionsOpen) {
        event.preventDefault();
        hideComposerSuggestions();
        return;
      }
      if (event.key === 'Enter' && suggestionsOpen && activeSuggestionIndex >= 0) {
        event.preventDefault();
        selectComposerSuggestion(visibleSuggestionNames[activeSuggestionIndex]);
      }
    });
  }

  window.addEventListener('pagehide', hideComposerSuggestions);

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
