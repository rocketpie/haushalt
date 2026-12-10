'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');

const {
  buildContext,
  chatCompletionsUrl,
  createAssistant,
  formatContext,
  mockPlan,
  mockSections,
  normalizePlan,
  normalizeSections,
  parsePlan,
} = require('../src/assistant');
const { buildConfig } = require('../src/config');

function fakeStore({ stats = [], active = [], todos = [] } = {}) {
  return {
    shoppingPurchaseStats: () => stats,
    listShoppingItems: () => active,
    listTodos: () => todos,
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
  assert.equal(plan.shopping[0].source, 'history');
  assert.equal(plan.shopping[1].source, 'new');
  assert.equal(plan.todos.length, 1);
  assert.equal(plan.todos[0].title, 'Steuer');
  assert.equal(plan.todos[0].due_date, null);
  assert.ok(plan.skipped.some((entry) => entry.reason === 'active'));
});

test('assistant context always contains the user name and reminder time', () => {
  const config = testConfig();
  const store = {
    ...fakeStore(),
    findUserByEmail: () => ({ name: 'Lars' }),
    getUserSettings: () => ({ reminder_hour: 7, reminder_minute: 30 }),
  };
  const context = buildContext(store, config, new Date('2026-12-06T10:00:00Z'), 'lars@example.org');
  const text = formatContext(context);

  assert.match(text, /Name des Nutzers: Lars/);
  assert.match(text, /Eigene Erinnerungszeit: 07:30/);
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
        last_quantity: 1,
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
  assert.equal(shopping.shopping[0].source, 'new');

  const todo = mockPlan({ text: 'Morgen Müll rausbringen', context });
  assert.equal(todo.shopping.length, 0);
  assert.equal(todo.todos[0].title, 'Müll rausbringen');
  assert.equal(todo.todos[0].due_date, '2026-12-07');
});

test('the OpenAI adapter retries without response_format and parses the plan', async () => {
  const config = testConfig({
    ASSISTANT_PROVIDER: 'openai',
    ASSISTANT_BASE_URL: 'https://llm.test',
    ASSISTANT_API_KEY: 'test-key',
    ASSISTANT_MODEL: 'cheap-model',
  });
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
  });

  const calls = [];
  const fetchImpl = async (url, options) => {
    const body = JSON.parse(options.body);
    calls.push({ url, headers: options.headers, body });
    if (calls.length === 1) {
      return {
        ok: false,
        status: 400,
        text: async () => 'response_format is not supported',
      };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({
        choices: [
          {
            message: {
              content:
                '```json\n{"reply":"ok","shopping":[{"name":"Hafermilch"}],"todos":[]}\n```',
            },
          },
        ],
      }),
    };
  };

  const assistant = createAssistant({ config, store, fetchImpl });
  assert.equal(assistant.enabled, true);
  const result = await assistant.propose({
    text: 'Frühstück',
    email: 'member@example.org',
  });

  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, 'https://llm.test/openai/v1/chat/completions');
  assert.equal(calls[0].headers.authorization, 'Bearer test-key');
  assert.equal(calls[0].headers['x-opencode-session'].startsWith('haushalt-'), true);
  assert.equal(calls[0].body.response_format.type, 'json_object');
  assert.equal(calls[1].body.response_format, undefined);
  assert.equal(result.provider, 'openai');
  assert.deepEqual(
    result.shopping.map((item) => item.name),
    ['Hafermilch'],
  );
  assert.equal(result.shopping[0].source, 'history');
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
