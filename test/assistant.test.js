'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');

const {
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
  runTool,
} = require('../src/assistant');
const { buildConfig } = require('../src/config');

function fakeStore({
  stats = [],
  active = [],
  todos = [],
  favorites = [],
  history = { stats: [], list: [] },
} = {}) {
  return {
    shoppingPurchaseStats: () => stats,
    listShoppingItems: () => active,
    listTodos: () => todos,
    listFavorites: () => favorites,
    queryShoppingHistory: () => history,
  };
}

function chatResponse(message) {
  return {
    ok: true,
    status: 200,
    json: async () => ({ choices: [{ message }] }),
  };
}

function testConfig(env = {}) {
  return buildConfig({
    NODE_ENV: 'test',
    DATA_DIR: '/tmp/haushalt-assistant-test',
    HOUSEHOLD_TIMEZONE: 'Europe/Berlin',
    ...env,
  });
}

function openAIConfig() {
  return testConfig({
    ASSISTANT_PROVIDER: 'openai',
    ASSISTANT_BASE_URL: 'https://llm.test',
    ASSISTANT_API_KEY: 'test-key',
    ASSISTANT_MODEL: 'cheap-model',
  });
}

function fixedNow() {
  return new Date('2026-12-06T10:00:00Z');
}

test('chat completions URL supports OpenCode Go and plain OpenAI bases', () => {
  assert.equal(
    chatCompletionsUrl('https://opencode.ai/inference/go'),
    'https://opencode.ai/inference/go/openai/v1/chat/completions',
  );
  assert.equal(
    chatCompletionsUrl('https://api.openai.com/v1'),
    'https://api.openai.com/v1/chat/completions',
  );
  assert.equal(
    chatCompletionsUrl('https://example.test/v1/chat/completions/'),
    'https://example.test/v1/chat/completions',
  );
});

test('parsePlan accepts fenced JSON and surrounding text', () => {
  const plan = parsePlan('Hier ist es:\n```json\n{"reply":"ok","shopping":[],"todos":[]}\n```');
  assert.equal(plan.reply, 'ok');
  assert.deepEqual(plan.shopping, []);
});

test('normalizePlan drops active items, duplicates and invalid dates', () => {
  const config = testConfig();
  const store = fakeStore({
    stats: [
      {
        name: 'Hafermilch',
        purchase_count: 4,
        total_quantity: 4,
        last_quantity: 1,
        last_purchased_on: '2026-12-01',
      },
    ],
    active: [{ name: 'Brot', purchased_at: null }],
    todos: [{ title: 'Müll rausbringen', completed_at: null }],
  });
  const context = buildContext(store, config, new Date('2026-12-06T10:00:00Z'));

  const plan = normalizePlan(
    {
      reply: 'ok',
      shopping: [
        { name: 'Hafermilch' },
        { name: 'Brot' },
        { name: 'Hafermilch' },
        { name: 'Croissants' },
      ],
      todos: [
        { title: 'Müll rausbringen' },
        { title: 'Steuer', due_date: '2026-13-01' },
        { title: 'Steuer', due_date: '2026-12-20' },
      ],
    },
    context,
  );

  assert.deepEqual(
    plan.shopping.map((item) => item.name),
    ['Hafermilch', 'Croissants'],
  );
  assert.equal(plan.todos.length, 1);
  assert.equal(plan.todos[0].title, 'Steuer');
  assert.equal(plan.todos[0].due_date, null);
  assert.ok(plan.skipped.some((entry) => entry.reason === 'active'));
});

test('normalizePlan clamps assistant quantities to 1-99', () => {
  const context = buildContext(fakeStore(), testConfig(), fixedNow());
  const plan = normalizePlan(
    {
      reply: 'ok',
      shopping: [
        { name: 'Milch', quantity: 3 },
        { name: 'Eier', quantity: '2' },
        { name: 'Brot', quantity: 0 },
        { name: 'Butter', quantity: 100 },
        { name: 'Käse', quantity: 2.5 },
      ],
      todos: [],
    },
    context,
  );

  assert.deepEqual(
    plan.shopping.map((item) => [item.name, item.quantity]),
    [
      ['Milch', 3],
      ['Eier', 2],
      ['Brot', 1],
      ['Butter', 1],
      ['Käse', 1],
    ],
  );
});

test('apply passes assistant quantities to the shopping store', () => {
  const received = [];
  const store = {
    ...fakeStore(),
    addShoppingEntries: ({ names }) => {
      received.push(...names);
      return names.map((item) => ({ name: item.name, quantity: item.quantity }));
    },
  };
  const assistant = createAssistant({ config: testConfig(), store, now: fixedNow });

  const result = assistant.apply({
    plan: {
      reply: 'ok',
      shopping: [{ name: 'Milch', quantity: 4 }],
      todos: [],
    },
    email: 'member@example.org',
  });

  assert.deepEqual(received, [{ name: 'Milch', quantity: 4 }]);
  assert.deepEqual(result.applied.shopping, [
    { name: 'Milch', quantity: 4, created: true },
  ]);
});

test('assistant context always contains the user name and reminder time', () => {
  const config = testConfig();
  const store = {
    ...fakeStore(),
    findUserByEmail: () => ({ name: 'jens' }),
    getUserSettings: () => ({ reminder_hour: 7, reminder_minute: 30 }),
  };
  const context = buildContext(store, config, new Date('2026-12-06T10:00:00Z'), 'jens@example.org');
  const text = formatContext(context);

  assert.match(text, /User name: jens/);
  assert.match(text, /user reminder time: 07:30/);
});

test('assistant history stats use the household local date', () => {
  const config = testConfig();
  let receivedToday = null;
  const store = {
    ...fakeStore(),
    shoppingPurchaseStats: (_limit, options) => {
      receivedToday = options?.today ?? null;
      return [];
    },
  };
  const context = buildContext(store, config, new Date('2026-12-06T23:30:00Z'));

  assert.equal(context.today, '2026-12-07');
  assert.equal(receivedToday, '2026-12-07');
});

test('market sections keep known products grouped and collect the rest', () => {
  const sections = normalizeSections(
    mockSections(['Milch', 'Apfel', 'Spülmittel', 'Unbekanntes']),
    ['Milch', 'Apfel', 'Spülmittel', 'Unbekanntes'],
  );

  assert.deepEqual(
    sections.map((section) => section.name),
    ['Obst & Gemüse', 'Milchprodukte', 'Reinigungsmittel', 'Sonstiges'],
  );
  assert.deepEqual(
    sections.flatMap((section) => section.items),
    ['Apfel', 'Milch', 'Spülmittel', 'Unbekanntes'],
  );
});

test('the mock selects breakfast-like items from the purchase history', () => {
  const config = testConfig();
  const store = fakeStore({
    stats: [
      {
        name: 'Hafermilch',
        purchase_count: 14,
        total_quantity: 14,
        last_quantity: 2,
        last_purchased_on: '2026-11-28',
      },
      {
        name: 'Spülmittel',
        purchase_count: 9,
        total_quantity: 9,
        last_quantity: 1,
        last_purchased_on: '2026-11-30',
      },
      {
        name: 'Brot',
        purchase_count: 11,
        total_quantity: 11,
        last_quantity: 1,
        last_purchased_on: '2026-12-01',
      },
      {
        name: 'Eier',
        purchase_count: 9,
        total_quantity: 9,
        last_quantity: 1,
        last_purchased_on: '2026-11-24',
      },
    ],
  });
  const context = buildContext(store, config, new Date('2026-12-06T10:00:00Z'));
  const plan = mockPlan({ text: 'Unser übliches Frühstück', context });

  assert.deepEqual(
    plan.shopping.map((item) => item.name),
    ['Hafermilch', 'Brot', 'Eier'],
  );
  assert.equal(plan.shopping[0].quantity, 2);
  assert.equal(plan.shopping[0].reason, '14× gekauft');
  assert.ok(!plan.shopping.some((item) => item.name === 'Spülmittel'));
});

test('the mock handles explicit item lists and simple todos', () => {
  const config = testConfig();
  const context = buildContext(fakeStore(), config, new Date('2026-12-06T10:00:00Z'));

  const shopping = mockPlan({ text: 'Milch und Eier', context });
  assert.deepEqual(
    shopping.shopping.map((item) => item.name),
    ['Milch', 'Eier'],
  );
  assert.deepEqual(
    shopping.shopping.map((item) => item.quantity),
    [1, 1],
  );

  const withQuantities = mockPlan({ text: '2x Milch und Eier x3', context });
  assert.deepEqual(
    withQuantities.shopping.map((item) => [item.name, item.quantity]),
    [
      ['Milch', 2],
      ['Eier', 3],
    ],
  );

  const todo = mockPlan({ text: 'Morgen Müll rausbringen', context });
  assert.equal(todo.shopping.length, 0);
  assert.equal(todo.todos[0].title, 'Müll rausbringen');
  assert.equal(todo.todos[0].due_date, '2026-12-07');
});

test('the OpenAI adapter fetches history through a tool round and then asks for the plan', async () => {
  const config = openAIConfig();
  const history = {
    stats: [
      {
        name: 'Hafermilch',
        purchase_count: 7,
        total_quantity: 9,
        last_quantity: 2,
        first_purchased_on: '2026-11-01',
        last_purchased_on: '2026-12-01',
        days_since_last: 5,
      },
      {
        name: 'Spülmittel',
        purchase_count: 3,
        total_quantity: 3,
        last_quantity: 1,
        first_purchased_on: '2026-10-01',
        last_purchased_on: '2026-11-20',
        days_since_last: 16,
      },
    ],
    list: [
      { name: 'Hafermilch', purchased_on: '2026-12-01', market: 'Familia', quantity: 2 },
      { name: 'Spülmittel', purchased_on: '2026-11-20', market: 'Rewe', quantity: 1 },
    ],
  };
  const historyRequests = [];
  const store = {
    ...fakeStore({
      stats: [history.stats[0]],
      favorites: ['Brot'],
    }),
    queryShoppingHistory: (options) => {
      historyRequests.push(options);
      return history;
    },
  };

  const calls = [];
  const fetchImpl = async (url, options) => {
    const body = JSON.parse(options.body);
    calls.push({ url, headers: options.headers, body });
    if (calls.length === 1) {
      return chatResponse({
        role: 'assistant',
        content: null,
        tool_calls: [
          {
            id: 'call_1',
            type: 'function',
            function: { name: 'query_shopping_history', arguments: '{"name":"Hafer"}' },
          },
        ],
      });
    }
    return chatResponse({
      role: 'assistant',
      content: '{"reply":"ok","shopping":[{"name":"Hafermilch","quantity":3}],"todos":[]}',
    });
  };

  const assistant = createAssistant({ config, store, fetchImpl, now: fixedNow });
  const result = await assistant.propose({
    text: 'Was kaufen wir immer?',
    email: 'member@example.org',
    page: '/todos',
  });

  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0].body.tools, TOOL_DEFINITIONS);
  assert.equal(calls[0].body.response_format, undefined);
  assert.doesNotMatch(calls[0].body.messages[1].content, /Purchase history/);
  assert.match(calls[0].body.messages[1].content, /current app page: to-dos/);
  assert.match(calls[0].body.messages[1].content, /user favorites: Brot/);
  assert.equal(calls[0].headers['x-opencode-session'].startsWith('haushalt-'), true);

  assert.equal(calls[1].body.tools, undefined);
  assert.equal(calls[1].body.response_format.type, 'json_object');
  assert.deepEqual(calls[1].headers, calls[0].headers);
  const assistantMessage = calls[1].body.messages.at(-2);
  assert.equal(assistantMessage.role, 'assistant');
  assert.equal(assistantMessage.tool_calls[0].id, 'call_1');
  const toolMessage = calls[1].body.messages.at(-1);
  assert.equal(toolMessage.role, 'tool');
  assert.equal(toolMessage.tool_call_id, 'call_1');
  const toolResult = JSON.parse(toolMessage.content);
  assert.equal(toolResult.filter, 'Hafer');
  assert.deepEqual(toolResult.stats.map((row) => row.name), ['Hafermilch']);
  assert.deepEqual(toolResult.recent.map((row) => row.name), ['Hafermilch']);
  assert.equal(toolResult.stats[0].last_quantity, 2);
  assert.equal(toolResult.stats[0].days_since_last, 5);
  assert.equal(toolResult.recent[0].market, 'Familia');

  assert.deepEqual(historyRequests, [
    { limit: 500, topM: 500, today: '2026-12-06', name: 'Hafer' },
  ]);
  assert.equal(result.provider, 'openai');
  assert.deepEqual(
    result.shopping.map((item) => item.name),
    ['Hafermilch'],
  );
  assert.equal(result.shopping[0].quantity, 3);
});

test('the OpenAI adapter answers directly without a tool round', async () => {
  const config = openAIConfig();
  const store = fakeStore();
  const calls = [];
  const fetchImpl = async (url, options) => {
    const body = JSON.parse(options.body);
    calls.push({ url, headers: options.headers, body });
    return chatResponse({
      role: 'assistant',
      content: '{"reply":"ok","shopping":[],"todos":[]}',
    });
  };

  const assistant = createAssistant({ config, store, fetchImpl, now: fixedNow });
  await assistant.propose({ text: 'Hallo', email: 'member@example.org' });

  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].body.tools, TOOL_DEFINITIONS);
  assert.equal(calls[0].body.response_format, undefined);
  assert.doesNotMatch(calls[0].body.messages[1].content, /Purchase history/);
});

test('the OpenAI adapter fails clearly when the model rejects tools', async () => {
  const config = openAIConfig();
  const store = fakeStore();
  const calls = [];
  const fetchImpl = async (url, options) => {
    const body = JSON.parse(options.body);
    calls.push(body);
    return {
      ok: false,
      status: 400,
      text: async () => 'tools are not supported',
    };
  };

  const assistant = createAssistant({ config, store, fetchImpl, now: fixedNow });
  await assert.rejects(
    assistant.propose({ text: 'Frühstück', email: 'member@example.org' }),
    (error) => {
      assert.equal(error.status, 502);
      assert.match(error.message, /cheap-model/);
      assert.match(error.message, /Tool-Unterstützung/);
      assert.match(error.detail, /HTTP 400/);
      return true;
    },
  );

  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].tools, TOOL_DEFINITIONS);
});

test('runTool rejects unknown tools and invalid arguments without touching the store', () => {
  let storeCalls = 0;
  const store = {
    queryShoppingHistory: () => {
      storeCalls += 1;
      return { stats: [], list: [] };
    },
  };

  assert.match(JSON.parse(runTool('add_shopping_item', {}, { store })).error, /Unknown tool/);
  assert.match(
    JSON.parse(runTool('query_shopping_history', '{not json', { store })).error,
    /Invalid/,
  );
  assert.match(
    JSON.parse(runTool('query_shopping_history', { limit: 5 }, { store })).error,
    /Unknown arguments/,
  );
  assert.match(
    JSON.parse(runTool('query_shopping_history', { name: 42 }, { store })).error,
    /"name"/,
  );
  assert.equal(storeCalls, 0);
});

test('runTool filters, limits and trims the shopping history', () => {
  const stats = Array.from({ length: 505 }, (_, index) => ({
    name: index === 0 ? 'Hafermilch' : `Artikel ${index}`,
    purchase_count: index + 1,
    total_quantity: index + 1,
    last_quantity: 1,
    first_purchased_on: '2026-11-01',
    last_purchased_on: '2026-12-01',
    days_since_last: index,
  }));
  const list = Array.from({ length: 505 }, (_, index) => ({
    name: index === 0 ? 'Hafermilch' : `Artikel ${index}`,
    purchased_on: '2026-12-01',
    market: index === 0 ? 'Familia' : 'Rewe',
    quantity: 1,
  }));
  let receivedOptions = null;
  const store = {
    queryShoppingHistory: (options) => {
      receivedOptions = options;
      return { stats, list };
    },
  };

  const filtered = JSON.parse(
    runTool('query_shopping_history', { name: '  hafer  ' }, { store }),
  );
  assert.equal(receivedOptions.name, 'hafer');
  assert.deepEqual(filtered.stats.map((row) => row.name), ['Hafermilch']);
  assert.deepEqual(filtered.recent.map((row) => row.name), ['Hafermilch']);
  assert.equal(filtered.recent[0].market, 'Familia');
  assert.equal(filtered.truncated, false);

  const limited = JSON.parse(runTool('query_shopping_history', {}, { store }));
  assert.equal(limited.stats.length, 500);
  assert.equal(limited.recent.length, 500);
  assert.equal(limited.truncated, true);
});

test('page paths map to known pages and the compact context omits history', () => {
  assert.equal(pageForPath('/'), 'shopping');
  assert.equal(pageForPath('/einkauf'), 'shopping');
  assert.equal(pageForPath('/todos?x=1'), 'todos');
  assert.equal(pageForPath('/aenderungen'), null);

  const config = testConfig();
  const store = fakeStore({
    stats: [
      {
        name: 'Hafermilch',
        purchase_count: 6,
        total_quantity: 6,
        last_quantity: 1,
        last_purchased_on: '2026-12-01',
      },
    ],
    favorites: ['Hafermilch'],
  });
  const context = buildContext(store, config, fixedNow(), 'member@example.org', 'todos');
  const compact = formatContext(context);

  assert.match(compact, /current app page: to-dos/);
  assert.match(compact, /user favorites: Hafermilch/);
  assert.doesNotMatch(compact, /Purchase history/);
});

test('openai without a key is disabled and the default is the mock provider', async () => {
  const defaults = testConfig();
  assert.equal(defaults.assistant.provider, 'mock');
  assert.equal(defaults.assistant.baseUrl, 'https://opencode.ai/inference/go');
  assert.equal(defaults.assistant.model, 'gpt-6-luna');

  const assistant = createAssistant({
    config: testConfig({ ASSISTANT_PROVIDER: 'openai' }),
    store: fakeStore(),
  });
  assert.equal(assistant.enabled, false);
  await assert.rejects(
    assistant.propose({ text: 'Frühstück', email: 'member@example.org' }),
    /nicht konfiguriert/,
  );
});
