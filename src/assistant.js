'use strict';

const {
  formatTimeString,
  isValidDateString,
  localDate,
  nameKey,
  normalizeName,
  sha256,
  truncate,
} = require('./util');

const PROVIDERS = new Set(['mock', 'openai', 'none']);
const MAX_SHOPPING = 12;
const MAX_NEW_SHOPPING = 6;
const MAX_TODOS = 5;
const HISTORY_LIMIT = 200;

// Deliberately broad: the real model does the semantic part, the mock only
// needs to be a useful, deterministic demo of the same flow.
const BREAKFAST_HINTS = [
  'brot',
  'brötchen',
  'broetchen',
  'baguette',
  'croissant',
  'toast',
  'butter',
  'marmelade',
  'honig',
  'nutella',
  'aufstrich',
  'käse',
  'kaese',
  'quark',
  'joghurt',
  'milch',
  'hafer',
  'müsli',
  'muesli',
  'cornflakes',
  'eier',
  'schinken',
  'wurst',
  'kaffee',
  'tee',
  'kakao',
  'saft',
  'banane',
  'apfel',
  'orange',
  'beere',
  'avocado',
  'tomate',
];

const SYSTEM_PROMPT = `Du bist der Assistent einer gemeinsamen Haushalts-App mit Einkaufsliste und To-dos.
Der Nutzer schreibt meistens Deutsch. Antworte in der Sprache der Anfrage und NUR mit einem JSON-Objekt, ohne Text davor oder danach:
{
  "reply": "kurze Antwort in der Sprache der Anfrage",
  "shopping": [{"name": "Artikel", "source": "history" oder "new", "reason": "kurz"}],
  "todos": [{"title": "To-do", "due_date": "YYYY-MM-DD" oder null}]
}

Regeln:
- "Üblich", "wie immer" oder "Frühstück" heißt: Wähle Artikel aus dem Kaufverlauf, die häufig und regelmäßig gekauft wurden und inhaltlich passen. Nutze Anzahl und letztes Kaufdatum als Beleg.
- Erfinde keine Artikel. Neue Artikel nur, wenn der Nutzer sie nennt oder sie für den Wunsch offensichtlich nötig sind; setze dann source="new". Höchstens 3 neue Artikel.
- Keine Artikel vorschlagen, die schon offen auf der Liste stehen.
- Höchstens 12 Einkaufsartikel und 3 To-dos.
- due_date nur setzen, wenn ein Datum erkennbar ist; sonst null. Das heutige Datum steht im Kontext.
- Wenn der Wunsch unklar ist, frage in "reply" nach und liefere leere Listen.`;

const ORGANIZE_PROMPT = `Du sortierst eine Einkaufsliste für einen Supermarkt.
Antworte in der Sprache der Artikel und NUR mit einem JSON-Objekt, ohne Text davor oder danach:
{
  "sections": [
    {"name": "Obst & Gemüse", "items": ["Apfel", "Banane"]}
  ]
}

Regeln:
- Ordne JEDEN Artikel genau einem Bereich zu.
- Bereiche in sinnvoller Laufreihenfolge im Supermarkt: Obst & Gemüse, Backwaren, Milchprodukte, Fleisch & Wurst, Konserven, Saucen & Gewürze, Süßes, Getränke, Tiefkühl, Reinigungsmittel, Sonstiges.
- Verwende deutsche Bereichsnamen. Lasse leere Bereiche weg.
- Erfinde keine Artikel und ändere keine Artikelnamen.`;

// The mock has to behave like a useful default, not like a real model. This
// keyword map is therefore deliberately small and easy to correct.
const MOCK_SECTIONS = [
  {
    name: 'Obst & Gemüse',
    hints: ['apfel', 'banane', 'orange', 'zitrone', 'beere', 'traube', 'tomate', 'gurke', 'salat', 'kartoffel', 'zwiebel', 'karotte', 'möhre', 'zucchini', 'paprika', 'avocado', 'pilz'],
  },
  {
    name: 'Backwaren',
    hints: ['brot', 'brötchen', 'broetchen', 'baguette', 'croissant', 'toast', 'kuchen', 'gebäck', 'geback'],
  },
  {
    name: 'Milchprodukte',
    hints: ['milch', 'butter', 'käse', 'kaese', 'quark', 'joghurt', 'sahne', 'schmand', 'eier'],
  },
  {
    name: 'Fleisch & Wurst',
    hints: ['fleisch', 'wurst', 'schinken', 'salami', 'hähnchen', 'haehnchen', 'hack', 'steak', 'fisch', 'lachs'],
  },
  {
    name: 'Konserven',
    hints: ['dose', 'konserve', 'mais', 'bohnen', 'erbsen', 'oliven', 'thunfisch'],
  },
  {
    name: 'Saucen & Gewürze',
    hints: ['sauce', 'soße', 'sosse', 'ketchup', 'mayonnaise', 'senf', 'essig', 'öl', 'oel', 'gewürz', 'gewuerz', 'salz', 'pfeffer'],
  },
  {
    name: 'Süßes',
    hints: ['schokolade', 'keks', 'süß', 'suess', 'bonbon', 'gummibär', 'gummibaer', 'marmelade', 'honig', 'nutella', 'eis'],
  },
  {
    name: 'Getränke',
    hints: ['wasser', 'saft', 'limo', 'cola', 'bier', 'wein', 'kaffee', 'tee', 'kakao'],
  },
  {
    name: 'Tiefkühl',
    hints: ['tiefkühl', 'tiefkuehl', 'tk-', 'pizza', 'pommes', 'gemüse-mix', 'gemuese-mix'],
  },
  {
    name: 'Reinigungsmittel',
    hints: ['spülmittel', 'spuelmittel', 'waschmittel', 'reiniger', 'seife', 'shampoo', 'zahnpasta', 'papier', 'müllbeutel', 'muellbeutel'],
  },
  {
    name: 'Sonstiges',
    hints: [],
  },
];

class AssistantError extends Error {
  constructor(message, { status = 502, detail = '' } = {}) {
    super(message);
    this.name = 'AssistantError';
    this.status = status;
    this.detail = detail;
  }
}

function keyOf(value) {
  return nameKey(value);
}

function cleanName(value, max) {
  return truncate(normalizeName(value), max);
}

function purchaseCount(row) {
  return row.purchase_count ?? row.count ?? 0;
}

function chatCompletionsUrl(baseUrl) {
  const base = String(baseUrl || '').replace(/\/+$/, '');
  if (!base) return '';
  if (/\/chat\/completions$/.test(base)) return base;
  if (/\/v1$/.test(base)) return `${base}/chat/completions`;
  return `${base}/openai/v1/chat/completions`;
}

function buildContext(store, config, now = new Date(), email = null) {
  const today = localDate(config.timezone, now);
  const stats = store.shoppingPurchaseStats(HISTORY_LIMIT, { today });
  const entries =
    typeof store.listShoppingEntries === 'function'
      ? store.listShoppingEntries()
      : store.listShoppingItems().map((item) => ({ ...item, type: 'item' }));
  const active = entries.filter((entry) => entry.type === 'item' && !entry.checked_at);
  const openTodos = store.listTodos().filter((todo) => todo.completed_at === null);

  let userName = '';
  let reminderHour = config.reminderHour;
  let reminderMinute = 0;
  if (email && typeof store.findUserByEmail === 'function') {
    userName = store.findUserByEmail(email)?.name || '';
  }
  if (email && typeof store.getUserSettings === 'function') {
    const settings = store.getUserSettings(email);
    if (settings) {
      reminderHour = settings.reminder_hour;
      reminderMinute = settings.reminder_minute;
    }
  }

  return {
    today,
    timezone: config.timezone,
    userName,
    reminderTime: formatTimeString(reminderHour, reminderMinute),
    stats,
    active: active.map((entry) => entry.name),
    openTodos: openTodos.map((todo) => todo.title),
    activeNames: new Set(active.map((entry) => keyOf(entry.name))),
    openTodoKeys: new Set(openTodos.map((todo) => keyOf(todo.title))),
  };
}

function formatContext(context) {
  const lines = [
    `Heute ist ${context.today} (${context.timezone}).`,
    `Name des Nutzers: ${context.userName || 'unbekannt'}`,
    `Eigene Erinnerungszeit: ${context.reminderTime} (${context.timezone})`,
    `Offene Einkaufsliste: ${context.active.length ? context.active.join(', ') : '(leer)'}`,
  ];
  if (context.openTodos.length) {
    lines.push(`Offene To-dos: ${context.openTodos.join('; ')}`);
  }
  lines.push('', 'Kaufverlauf (Name | Käufe | Menge gesamt | zuletzt gekauft | letzte Menge):');
  if (!context.stats.length) lines.push('(noch kein Kaufverlauf)');
  for (const row of context.stats) {
    lines.push(
      `${truncate(row.name, 120)} | ${purchaseCount(row)} | ${row.total_quantity ?? 0} | ${row.last_purchased_on || '-'} | ${row.last_quantity ?? 1}`,
    );
  }
  return lines.join('\n');
}

function parsePlan(text) {
  const raw = String(text || '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/```$/i, '')
    .trim();
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) {
    throw new AssistantError('Der Assistent hat keine gültige Antwort geliefert.');
  }
  try {
    return JSON.parse(raw.slice(start, end + 1));
  } catch {
    throw new AssistantError('Der Assistent hat keine gültige Antwort geliefert.');
  }
}

function parseSections(text) {
  const raw = String(text || '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/```$/i, '')
    .trim();
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) {
    throw new AssistantError('Der Assistent hat keine gültige Sortierung geliefert.');
  }
  try {
    return JSON.parse(raw.slice(start, end + 1));
  } catch {
    throw new AssistantError('Der Assistent hat keine gültige Sortierung geliefert.');
  }
}

function mockSections(items) {
  const remaining = new Set(items.map((item) => keyOf(item)));
  const sections = [];

  for (const section of MOCK_SECTIONS) {
    const matched = [];
    for (const item of items) {
      if (!remaining.has(keyOf(item))) continue;
      if (section.hints.length === 0) continue;
      if (section.hints.some((hint) => keyOf(item).includes(hint))) {
        matched.push(item);
        remaining.delete(keyOf(item));
      }
    }
    if (matched.length > 0) sections.push({ name: section.name, items: matched });
  }

  const leftovers = items.filter((item) => remaining.has(keyOf(item)));
  if (leftovers.length > 0) sections.push({ name: 'Sonstiges', items: leftovers });
  return sections;
}

function normalizeSections(rawSections, items) {
  const remaining = new Map();
  for (const item of items) {
    const name = cleanName(item, 200);
    if (name && !remaining.has(keyOf(name))) remaining.set(keyOf(name), name);
  }

  const sections = [];
  const input = Array.isArray(rawSections) ? rawSections : [];
  for (const entry of input) {
    const sectionName = cleanName(entry?.name, 60);
    if (!sectionName) continue;
    const sectionItems = [];
    for (const value of Array.isArray(entry?.items) ? entry.items : []) {
      const key = keyOf(value);
      const name = remaining.get(key);
      if (!name) continue;
      sectionItems.push(name);
      remaining.delete(key);
    }
    if (sectionItems.length > 0) {
      sections.push({ name: sectionName, items: sectionItems });
    }
  }

  const leftovers = [...remaining.values()];
  if (leftovers.length > 0) {
    sections.push({ name: 'Sonstiges', items: leftovers });
  }
  return sections;
}

function defaultReply(shopping, todos) {
  if (shopping.length && todos.length) {
    return `${shopping.length} Artikel und ${todos.length} To-do${todos.length === 1 ? '' : 's'} gefunden.`;
  }
  if (shopping.length) return `${shopping.length} Artikel gefunden.`;
  if (todos.length) return `${todos.length} To-do${todos.length === 1 ? '' : 's'} gefunden.`;
  return 'Ich habe nichts Passendes gefunden. Sag mir die Artikel oder das To-do direkt.';
}

function normalizePlan(raw, context) {
  const plan = raw && typeof raw === 'object' ? raw : {};
  const shopping = [];
  const skipped = [];
  const seen = new Set(context.activeNames);
  let newCount = 0;

  const shoppingInput = Array.isArray(plan.shopping) ? plan.shopping : [];
  for (const entry of shoppingInput) {
    if (shopping.length >= MAX_SHOPPING) break;
    const name = cleanName(entry?.name, 200);
    if (!name) continue;

    const key = keyOf(name);
    if (seen.has(key)) {
      skipped.push({
        kind: 'shopping',
        name,
        reason: context.activeNames.has(key) ? 'active' : 'duplicate',
      });
      continue;
    }

    const stat = context.stats.find((row) => keyOf(row.name) === key);
    if (!stat && newCount >= MAX_NEW_SHOPPING) {
      skipped.push({ kind: 'shopping', name, reason: 'new-limit' });
      continue;
    }

    seen.add(key);
    if (!stat) newCount += 1;
    shopping.push({
      name: stat ? stat.name : name,
      source: stat ? 'history' : 'new',
      count: stat ? purchaseCount(stat) : 0,
      last_purchased_on: stat ? stat.last_purchased_on : null,
      reason: truncate(entry?.reason, 160) || null,
    });
  }

  const todos = [];
  const seenTodos = new Set(context.openTodoKeys);
  const todoInput = Array.isArray(plan.todos) ? plan.todos : [];
  for (const entry of todoInput) {
    if (todos.length >= MAX_TODOS) break;
    const title = cleanName(entry?.title, 300);
    if (!title) continue;

    const key = keyOf(title);
    if (seenTodos.has(key)) {
      skipped.push({ kind: 'todo', title, reason: 'active' });
      continue;
    }
    seenTodos.add(key);
    todos.push({
      title,
      due_date:
        typeof entry?.due_date === 'string' && isValidDateString(entry.due_date)
          ? entry.due_date
          : null,
    });
  }

  return {
    reply: truncate(plan.reply, 600) || defaultReply(shopping, todos),
    shopping,
    todos,
    skipped,
  };
}

function shiftDate(dateString, days) {
  const [year, month, day] = String(dateString).split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day + days));
  return date.toISOString().slice(0, 10);
}

function extractItems(text) {
  const cleaned = String(text || '')
    .replace(/^(bitte\s+)?(füge|fuege|add|nimm|packe|setze|kaufe?)\s+/i, '')
    .replace(/^(wir|ich)\s+(brauchen|benötigen|benoetigen)\s+/i, '')
    .replace(/\b(bitte\s+)?(zur|auf die|auf den)\s+(einkaufsliste|liste)\b/gi, '')
    .replace(/\b(hinzu|hinzufügen|hinzufuegen|dazu)\b/gi, '')
    .replace(/[.!?]+$/g, '')
    .trim();

  return cleaned
    .split(/\s*(?:,|;|\bund\b|\bsowie\b)\s*/i)
    .map((part) => part.trim())
    .filter(Boolean)
    .slice(0, MAX_SHOPPING);
}

function mockTodo(text, context) {
  const lower = String(text || '').toLowerCase();
  let title = String(text || '')
    .replace(/^(bitte\s+)?(erinnere mich( bitte)?( an)?|todo|to-do|aufgabe)\s*:?\s*/i, '')
    .replace(/^an\s+/i, '')
    .replace(/\b(bitte|mal)\b/gi, '')
    .trim();

  let days = null;
  if (/übermorgen|uebermorgen/.test(lower)) days = 2;
  else if (/\bmorgen\b/.test(lower)) days = 1;
  else if (/\bheute\b/.test(lower)) days = 0;

  if (days !== null) {
    title = title.replace(/\b(heute|morgen|übermorgen|uebermorgen)\b/gi, '');
  }

  title = cleanName(title, 300) || 'To-do';
  return { title, due_date: days === null ? null : shiftDate(context.today, days) };
}

function mockPlan({ text, context }) {
  const lower = String(text || '').toLowerCase();
  const breakfast = /frühstück|fruehstueck|breakfast/.test(lower);
  const usual = /üblich|ueblich|usual|wie immer|standard/.test(lower);
  const todoIntent = /todo|to-do|aufgabe|erinner|fällig|faellig/.test(lower);
  const shoppingIntent = /einkauf|liste|hinzufügen|hinzufuegen|add|füge|fuege|kaufen|brauchen/.test(
    lower,
  );
  const dateWord = /\b(morgen|heute|übermorgen|uebermorgen)\b/.test(lower);

  const wantsTodo = todoIntent || (!shoppingIntent && dateWord);
  let wantsShopping =
    breakfast ||
    usual ||
    (!todoIntent && shoppingIntent) ||
    (todoIntent && /einkauf|liste/.test(lower));
  if (!wantsTodo && !wantsShopping) {
    const looksLikeItems = /,|\bund\b|\bsowie\b/.test(lower);
    const mentionsHistory = context.stats.some((row) => lower.includes(keyOf(row.name)));
    wantsShopping = looksLikeItems || mentionsHistory;
  }

  const shopping = [];
  if (wantsShopping) {
    if (breakfast) {
      for (const row of context.stats) {
        if (BREAKFAST_HINTS.some((hint) => keyOf(row.name).includes(hint))) {
          shopping.push({
            name: row.name,
            source: 'history',
            reason: `${purchaseCount(row)}× gekauft`,
          });
        }
        if (shopping.length >= 8) break;
      }
    } else if (usual) {
      const recurring = context.stats.filter((row) => purchaseCount(row) >= 2);
      const rows = recurring.length ? recurring : context.stats.slice(0, 5);
      for (const row of rows.slice(0, 8)) {
        shopping.push({ name: row.name, source: 'history', reason: `${purchaseCount(row)}× gekauft` });
      }
    } else {
      for (const name of extractItems(text)) {
        const stat = context.stats.find((row) => keyOf(row.name) === keyOf(name));
        shopping.push({
          name: stat ? stat.name : name,
          source: stat ? 'history' : 'new',
          reason: stat ? `${purchaseCount(stat)}× gekauft` : 'neu',
        });
      }
    }
  }

  const todos = wantsTodo ? [mockTodo(text, context)] : [];

  const parts = [];
  if (shopping.length) {
    parts.push(
      breakfast
        ? `Frühstücks-Vorschlag aus eurem Verlauf: ${shopping.map((item) => item.name).join(', ')}`
        : `${shopping.length} Artikel aus eurem Verlauf`,
    );
  }
  if (todos.length) parts.push('1 To-do');

  return {
    reply: parts.length
      ? `${parts.join(' und ')}.`
      : 'Ich habe nichts Passendes im Kaufverlauf gefunden. Sag mir die Artikel direkt.',
    shopping,
    todos,
  };
}

async function callChat({ messages, settings, email, today, fetchImpl }) {
  const url = chatCompletionsUrl(settings.baseUrl);
  if (!url) {
    throw new AssistantError('Der Assistent ist nicht konfiguriert.', { status: 503 });
  }

  const payload = {
    model: settings.model,
    messages,
    response_format: { type: 'json_object' },
    max_tokens: 800,
    stream: false,
  };
  const headers = {
    'content-type': 'application/json',
    authorization: `Bearer ${settings.apiKey}`,
    'user-agent': 'haushalt/1.0',
    'x-opencode-session': `haushalt-${sha256(email).slice(0, 16)}-${today}`,
  };

  async function send(body) {
    try {
      return await fetchImpl(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(settings.timeoutMs),
      });
    } catch (error) {
      throw new AssistantError('Der Assistent hat zu lange gebraucht.', {
        status: 504,
        detail: error?.message || 'request failed',
      });
    }
  }

  let response = await send(payload);
  // Compatible gateways differ on response_format and on the token field name.
  // Retry once with the parameter they are most likely to accept.
  if (response.status === 400) {
    const detail = await response.text().catch(() => '');
    const fallback = { ...payload };
    if (/max_tokens|max_completion_tokens/i.test(detail)) {
      delete fallback.max_tokens;
      fallback.max_completion_tokens = 800;
    } else {
      delete fallback.response_format;
    }
    response = await send(fallback);
  }

  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    throw new AssistantError('Der Assistent ist gerade nicht erreichbar.', {
      status: 502,
      detail: `HTTP ${response.status}: ${truncate(detail, 300)}`,
    });
  }

  const data = await response.json().catch(() => null);
  let content = data?.choices?.[0]?.message?.content;
  if (Array.isArray(content)) {
    content = content.map((part) => part?.text || '').join('');
  }
  if (typeof content !== 'string') {
    throw new AssistantError('Der Assistent hat keine Antwort geliefert.');
  }
  return content;
}

async function callOpenAI({ text, context, settings, email, fetchImpl }) {
  const content = await callChat({
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: `${formatContext(context)}\n\nAnfrage: ${text}` },
    ],
    settings,
    email,
    today: context.today,
    fetchImpl,
  });
  return parsePlan(content);
}

async function callOpenAISections({ items, settings, email, today, fetchImpl }) {
  const content = await callChat({
    messages: [
      { role: 'system', content: ORGANIZE_PROMPT },
      { role: 'user', content: `Artikel:\n${items.join('\n')}` },
    ],
    settings,
    email,
    today,
    fetchImpl,
  });
  return parseSections(content);
}

function createAssistant({
  config,
  store,
  fetchImpl = globalThis.fetch,
  now = () => new Date(),
}) {
  const settings = {
    provider: 'mock',
    baseUrl: '',
    apiKey: '',
    model: '',
    timeoutMs: 15_000,
    ...config.assistant,
  };
  const provider = PROVIDERS.has(settings.provider) ? settings.provider : 'none';
  const enabled =
    provider === 'mock' ||
    (provider === 'openai' &&
      Boolean(settings.baseUrl && settings.apiKey && settings.model));

  async function propose({ text, email }) {
    if (!enabled) {
      throw new AssistantError('Der Assistent ist nicht konfiguriert.', { status: 503 });
    }
    const context = buildContext(store, config, now(), email);
    const raw =
      provider === 'mock'
        ? mockPlan({ text, context })
        : await callOpenAI({ text, context, settings, email, fetchImpl });
    return { ...normalizePlan(raw, context), provider };
  }

  function apply({ plan, email }) {
    if (!enabled) {
      throw new AssistantError('Der Assistent ist nicht konfiguriert.', { status: 503 });
    }
    const context = buildContext(store, config, now(), email);
    const normalized = normalizePlan(plan, context);

    const names = normalized.shopping.map((entry) => entry.name);
    const shopping =
      typeof store.addShoppingEntries === 'function'
        ? store
            .addShoppingEntries({ names, email, source: 'ai' })
            .map((entry) => ({ name: entry.name, created: true }))
        : names.map((name) => {
            const result = store.addShoppingItem({ name, email });
            return { name: result.item.name, created: result.created };
          });

    const todos = normalized.todos.map((entry) => {
      const todo = store.addTodo({
        title: entry.title,
        dueDate: entry.due_date,
        email,
      });
      return { id: todo.id, title: todo.title, due_date: todo.due_date };
    });

    return { applied: { shopping, todos }, skipped: normalized.skipped };
  }

  function dueSuggestions() {
    if (typeof store.shoppingDueCandidates !== 'function') return [];
    const open = new Set(
      store
        .listShoppingEntries()
        .filter((entry) => entry.type === 'item' && !entry.checked_at)
        .map((entry) => keyOf(entry.name)),
    );
    return store
      .shoppingDueCandidates(localDate(config.timezone, now()), 24)
      .filter((item) => !open.has(keyOf(item.name)))
      .slice(0, 12);
  }

  async function organizeForMarket({ names = [], email }) {
    if (!enabled) {
      throw new AssistantError('Der Assistent ist nicht konfiguriert.', { status: 503 });
    }
    const context = buildContext(store, config, now(), email);
    const existing =
      typeof store.listShoppingEntries === 'function'
        ? store
            .listShoppingEntries()
            .filter((entry) => entry.type === 'item')
            .map((entry) => entry.name)
        : context.active;

    const seen = new Set();
    const items = [];
    for (const value of [...existing, ...names]) {
      const name = cleanName(value, 200);
      if (!name || seen.has(keyOf(name))) continue;
      seen.add(keyOf(name));
      items.push(name);
    }
    if (items.length === 0) return { sections: [] };

    const raw =
      provider === 'mock'
        ? mockSections(items)
        : await callOpenAISections({
            items,
            settings,
            email,
            today: context.today,
            fetchImpl,
          });
    return { sections: normalizeSections(raw.sections || raw, items) };
  }

  function applyMarketLayout({ sections, email }) {
    if (typeof store.applyShoppingSections !== 'function') {
      throw new AssistantError('Die Einkaufsliste kann nicht sortiert werden.', { status: 503 });
    }
    return store.applyShoppingSections({ sections, email, source: 'ai' });
  }

  return {
    enabled,
    provider,
    propose,
    apply,
    dueSuggestions,
    organizeForMarket,
    applyMarketLayout,
  };
}

module.exports = {
  AssistantError,
  SYSTEM_PROMPT,
  buildContext,
  chatCompletionsUrl,
  createAssistant,
  formatContext,
  mockPlan,
  mockSections,
  normalizePlan,
  normalizeSections,
  parsePlan,
  parseSections,
};
