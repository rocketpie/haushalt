'use strict';

const {
  formatTimeString,
  isValidDateString,
  localDate,
  nameKey,
  normalizeName,
  normalizeQuantity,
  sha256,
  truncate,
} = require('./util');

const PROVIDERS = new Set(['mock', 'openai', 'none']);
const MAX_SHOPPING = 12;
const MAX_NEW_SHOPPING = 15;
const MAX_TODOS = 5;
const HISTORY_LIMIT = 200;
const TOOL_HISTORY_QUERY_LIMIT = 500;
const TOOL_HISTORY_RESULT_LIMIT = 500;
const TOOL_NAME_MAX = 100;

const PAGE_LABELS = {
  shopping: 'shopping list',
  todos: 'to-dos',
};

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

const SYSTEM_PROMPT = `You are the assistant of a shared household app with a shopping list and to-dos.
The user mostly writes German. Answer in the language of the request and respond ONLY with a JSON object, without text before or after:
{
  "reply": "short answer in the language of the request",
  "shopping": [{"name": "item", "quantity": 1, "reason": "short"}],
  "todos": [{"title": "to-do", "due_date": "YYYY-MM-DD" or null}]
}

Rules:
- do not invent items or purchases. Only add items when the user names them or they are obviously necessary for the request.
- to see the users purchase history, call the query_shopping_history tool. Use the results as evidence.
- "Usual", "as always" or "breakfast" means: choose items from the users favorites or purchase history which fit the request.
- set "quantity" to the user requested amount or 1 by default.
- ignore items already open on the list.
- Only set due_date when a date is recognizable; otherwise null. Today's date is in the context.
- The app only displays "reply" as a notice. the user cannot answer it. Never ask a question or wait for a response. 
- If the request is unclear or crucial information is missing, state briefly what you could not determine and return empty lists.
- If you do not need a tool call, answer directly with the JSON object.`;

const ORGANIZE_PROMPT = `You sort a shopping list for a supermarket.
Answer in the language of the items and respond ONLY with a JSON object, without text before or after:
{
  "sections": [
    {"name": "Obst & Gemüse", "items": ["Apfel", "Banane"]}
  ]
}

Rules:
- Assign EVERY item to exactly one section.
- Sections in a sensible walking order through the supermarket: Obst & Gemüse, Backwaren, Fleisch & Wurst, Milchprodukte, Konserven, Saucen & Gewürze, Süßes, Getränke, Tiefkühl, Reinigungsmittel, Sonstiges.
- Omit empty sections.
- Do not invent items or change item names.`;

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

// Only known pages reach the prompt. The client sends a path, never prompt
// text, so a crafted value cannot smuggle instructions into the system context.
function pageForPath(value) {
  const pathname = String(value || '')
    .split(/[?#]/)[0]
    .replace(/\/+$/, '') || '/';
  if (pathname === '/' || pathname === '/einkauf') return 'shopping';
  if (pathname === '/todos') return 'todos';
  return null;
}

function buildContext(store, config, now = new Date(), email = null, page = null) {
  const today = localDate(config.timezone, now);
  const stats = store.shoppingPurchaseStats(HISTORY_LIMIT, { today });
  const entries =
    typeof store.listShoppingEntries === 'function'
      ? store.listShoppingEntries()
      : store.listShoppingItems().map((item) => ({ ...item, type: 'item' }));
  const active = entries.filter((entry) => entry.type === 'item' && !entry.checked_at);
  const openTodos = store.listTodos().filter((todo) => todo.completed_at === null);
  const favorites =
    email && typeof store.listFavorites === 'function' ? store.listFavorites(email) : [];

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
    page: Object.hasOwn(PAGE_LABELS, page) ? page : null,
    stats,
    active: active.map((entry) => entry.name),
    openTodos: openTodos.map((todo) => todo.title),
    favorites,
    activeNames: new Set(active.map((entry) => keyOf(entry.name))),
    openTodoKeys: new Set(openTodos.map((todo) => keyOf(todo.title))),
  };
}

function formatContext(context) {
  const lines = [
    `today is ${context.today} (${context.timezone}).`,
    `User name: ${context.userName || 'unknown'}`,
    `user reminder time: ${context.reminderTime} (${context.timezone})`,
    `current shopping list: ${context.active.length ? context.active.join(', ') : '(empty)'}`,
  ];
  if (context.page) {
    lines.push(`current app page: ${PAGE_LABELS[context.page]}`);
  }
  if (context.favorites?.length) {
    lines.push(`user favorites: ${context.favorites.join(', ')}`);
  }
  if (context.openTodos.length) {
    lines.push(`current to-dos: ${context.openTodos.join('; ')}`);
  }
  return lines.join('\n');
}

// One small read-only tool. Each schema costs tokens on every request, so this
// list stays deliberately short; history is the only context part big enough
// to be worth a round trip.
const TOOL_DEFINITIONS = [
  {
    type: 'function',
    function: {
      name: 'query_shopping_history',
      description:
        'Read the purchase history: per-item statistics and recent purchases. Optionally filter by part of an item name.',
      parameters: {
        type: 'object',
        properties: {
          name: {
            type: 'string',
            description: 'Optional substring of an item name, e.g. "milk".',
          },
        },
        additionalProperties: false,
      },
    },
  },
];

function parseToolArguments(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  if (typeof value !== 'string') return null;
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function toolError(message) {
  return JSON.stringify({ error: message });
}

function runTool(toolName, rawArguments, { store, email, today } = {}) {
  if (toolName !== 'query_shopping_history') {
    return toolError('Unknown tool.');
  }

  const args = parseToolArguments(rawArguments);
  if (!args) return toolError('Invalid arguments: JSON object expected.');

  const unknownArguments = Object.keys(args).filter((key) => key !== 'name');
  if (unknownArguments.length > 0) {
    return toolError(`Unknown arguments: ${unknownArguments.join(', ')}.`);
  }

  let filter = '';
  if (args.name !== undefined && args.name !== null) {
    if (typeof args.name !== 'string') {
      return toolError('The "name" argument must be a string.');
    }
    filter = truncate(normalizeName(args.name), TOOL_NAME_MAX);
  }

  if (typeof store?.queryShoppingHistory !== 'function') {
    return toolError('Purchase history is not available.');
  }

  let history;
  try {
    history = store.queryShoppingHistory({
      limit: TOOL_HISTORY_QUERY_LIMIT,
      topM: TOOL_HISTORY_QUERY_LIMIT,
      today,
      ...(filter ? { name: filter } : {}),
    });
  } catch {
    return toolError('Purchase history could not be read.');
  }

  const filterKey = keyOf(filter);
  const matches = (name) => !filterKey || keyOf(name).includes(filterKey);
  const allStats = (Array.isArray(history?.stats) ? history.stats : []).filter(
    (row) => row?.name && matches(row.name),
  );
  const allRecent = (Array.isArray(history?.list) ? history.list : []).filter(
    (row) => row?.name && matches(row.name),
  );

  return JSON.stringify({
    filter: filter || null,
    stats: allStats.slice(0, TOOL_HISTORY_RESULT_LIMIT).map((row) => ({
      name: truncate(row.name, 120),
      purchase_count: row.purchase_count ?? 0,
      total_quantity: row.total_quantity ?? 0,
      last_quantity: row.last_quantity ?? 1,
      first_purchased_on: row.first_purchased_on || null,
      last_purchased_on: row.last_purchased_on || null,
      days_since_last: row.days_since_last ?? null,
    })),
    recent: allRecent.slice(0, TOOL_HISTORY_RESULT_LIMIT).map((row) => ({
      name: truncate(row.name, 120),
      purchased_on: row.purchased_on || null,
      market: truncate(row.market || '', 120) || null,
      quantity: row.quantity ?? 1,
    })),
    truncated:
      allStats.length > TOOL_HISTORY_RESULT_LIMIT ||
      allRecent.length > TOOL_HISTORY_RESULT_LIMIT,
  });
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
    const quantity =
      normalizeQuantity(entry?.quantity, { min: 1, max: 99, fallback: 1 }) ?? 1;
    shopping.push({
      name: stat ? stat.name : name,
      quantity,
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

const ITEM_QUANTITY_PATTERNS = [
  /^(\d{1,2})\s*[x×]\s+(.+)$/i,
  /^(.+?)\s+[x×]\s*(\d{1,2})$/i,
];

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
    .map((part) => {
      const value = part.trim();
      for (const [index, pattern] of ITEM_QUANTITY_PATTERNS.entries()) {
        const match = value.match(pattern);
        if (!match) continue;
        const quantity =
          normalizeQuantity(index === 0 ? match[1] : match[2], {
            min: 1,
            max: 99,
            fallback: 1,
          }) ?? 1;
        const name = String(index === 0 ? match[2] : match[1]).trim();
        if (name) return { name, quantity };
      }
      return { name: value, quantity: 1 };
    })
    .filter((item) => item.name)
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
            quantity: row.last_quantity ?? 1,
            reason: `${purchaseCount(row)}× gekauft`,
          });
        }
        if (shopping.length >= 8) break;
      }
    } else if (usual) {
      const recurring = context.stats.filter((row) => purchaseCount(row) >= 2);
      const rows = recurring.length ? recurring : context.stats.slice(0, 5);
      for (const row of rows.slice(0, 8)) {
        shopping.push({
          name: row.name,
          quantity: row.last_quantity ?? 1,
          reason: `${purchaseCount(row)}× gekauft`,
        });
      }
    } else {
      for (const item of extractItems(text)) {
        const stat = context.stats.find((row) => keyOf(row.name) === keyOf(item.name));
        shopping.push({
          name: stat ? stat.name : item.name,
          quantity: item.quantity,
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

function toolSupportError(detail, model) {
  return new AssistantError(
    `Das Modell${model ? ` "${model}"` : ''} unterstützt keine Tool-Aufrufe. Bitte ein Modell mit Tool-Unterstützung konfigurieren.`,
    {
      status: 502,
      detail: `HTTP 400: ${truncate(detail, 300)}`,
    },
  );
}

async function callChat({
  messages,
  settings,
  email,
  today,
  fetchImpl,
  jsonMode = true,
  tools = null,
}) {
  const url = chatCompletionsUrl(settings.baseUrl);
  if (!url) {
    throw new AssistantError('Der Assistent ist nicht konfiguriert.', { status: 503 });
  }

  const payload = {
    model: settings.model,
    messages,
    ...(jsonMode ? { response_format: { type: 'json_object' } } : {}),
    ...(Array.isArray(tools) && tools.length > 0 ? { tools } : {}),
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
  let errorDetail = '';
  // Compatible gateways differ on response_format and the token field name.
  // Retry once with the parameter they are most likely to accept. Tools are
  // required for the assistant, so a gateway or model that rejects them is a
  // configuration error rather than a reason to fall back to another prompt.
  if (response.status === 400) {
    errorDetail = await response.text().catch(() => '');
    const fallback = { ...payload };
    let retry = false;
    if (/max_tokens|max_completion_tokens/i.test(errorDetail) && payload.max_tokens !== undefined) {
      delete fallback.max_tokens;
      fallback.max_completion_tokens = 800;
      retry = true;
    } else if (payload.tools) {
      throw toolSupportError(errorDetail, settings.model);
    } else if (payload.response_format) {
      delete fallback.response_format;
      retry = true;
    }
    if (retry) {
      response = await send(fallback);
      if (response.status === 400) {
        errorDetail = await response.text().catch(() => '');
        if (fallback.tools) throw toolSupportError(errorDetail, settings.model);
      } else {
        errorDetail = '';
      }
    }
  }

  if (!response.ok) {
    if (!errorDetail) errorDetail = await response.text().catch(() => '');
    throw new AssistantError('Der Assistent ist gerade nicht erreichbar.', {
      status: 502,
      detail: `HTTP ${response.status}: ${truncate(errorDetail, 300)}`,
    });
  }

  const data = await response.json().catch(() => null);
  const message = data?.choices?.[0]?.message;
  let content = message?.content;
  if (Array.isArray(content)) {
    content = content.map((part) => part?.text || '').join('');
  }
  const toolCalls = Array.isArray(message?.tool_calls) ? message.tool_calls : [];
  if (typeof content !== 'string' && toolCalls.length === 0) {
    throw new AssistantError('Der Assistent hat keine Antwort geliefert.');
  }
  return { content: typeof content === 'string' ? content : '', toolCalls };
}

async function callOpenAIWithTools({ text, context, settings, email, fetchImpl, store }) {
  const messages = [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: `${formatContext(context)}\n\nAnfrage: ${text}` },
  ];
  const first = await callChat({
    messages,
    settings,
    email,
    today: context.today,
    fetchImpl,
    jsonMode: false,
    tools: TOOL_DEFINITIONS,
  });
  if (first.toolCalls.length === 0) return parsePlan(first.content);

  const toolMessages = first.toolCalls.map((toolCall, index) => ({
    role: 'tool',
    tool_call_id: toolCall?.id || `tool-${index + 1}`,
    content: runTool(toolCall?.function?.name, toolCall?.function?.arguments, {
      store,
      email,
      today: context.today,
    }),
  }));
  const second = await callChat({
    messages: [
      ...messages,
      { role: 'assistant', content: first.content || null, tool_calls: first.toolCalls },
      ...toolMessages,
    ],
    settings,
    email,
    today: context.today,
    fetchImpl,
    jsonMode: true,
  });
  return parsePlan(second.content);
}

async function callOpenAISections({ items, settings, email, today, fetchImpl }) {
  const response = await callChat({
    messages: [
      { role: 'system', content: ORGANIZE_PROMPT },
      { role: 'user', content: `Artikel:\n${items.join('\n')}` },
    ],
    settings,
    email,
    today,
    fetchImpl,
  });
  return parseSections(response.content);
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
  async function propose({ text, email, page = null }) {
    if (!enabled) {
      throw new AssistantError('Der Assistent ist nicht konfiguriert.', { status: 503 });
    }
    const contextPage = Object.hasOwn(PAGE_LABELS, page) ? page : pageForPath(page);
    const context = buildContext(store, config, now(), email, contextPage);
    const raw =
      provider === 'mock'
        ? mockPlan({ text, context })
        : await callOpenAIWithTools({
            text,
            context,
            settings,
            email,
            fetchImpl,
            store,
          });
    return { ...normalizePlan(raw, context), provider };
  }

  function apply({ plan, email }) {
    if (!enabled) {
      throw new AssistantError('Der Assistent ist nicht konfiguriert.', { status: 503 });
    }
    const context = buildContext(store, config, now(), email);
    const normalized = normalizePlan(plan, context);

    const items = normalized.shopping.map((entry) => ({
      name: entry.name,
      quantity: entry.quantity,
    }));
    const shopping =
      typeof store.addShoppingEntries === 'function'
        ? store
            .addShoppingEntries({ names: items, email, source: 'ai' })
            .map((entry) => ({ name: entry.name, quantity: entry.quantity, created: true }))
        : items.map((item) => {
            const result = store.addShoppingItem({ ...item, email });
            return {
              name: result.item.name,
              quantity: result.item.quantity,
              created: result.created,
            };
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
  TOOL_DEFINITIONS,
  buildContext,
  chatCompletionsUrl,
  createAssistant,
  formatContext,
  mockPlan,
  mockSections,
  normalizePlan,
  normalizeSections,
  pageForPath,
  parsePlan,
  parseSections,
  runTool,
};
