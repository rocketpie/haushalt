'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { afterEach, test } = require('node:test');

const { createApp } = require('../src/app');
const { createAssistant } = require('../src/assistant');
const { buildConfig } = require('../src/config');
const { Store } = require('../src/db');
const { createLogStore } = require('../src/logging');

const silent = { info() {}, warn() {}, error() {} };
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

function createJar() {
  const jar = new Map();
  return {
    header() {
      return [...jar.entries()].map(([name, value]) => `${name}=${value}`).join('; ');
    },
    update(response) {
      const cookies = response.headers.getSetCookie
        ? response.headers.getSetCookie()
        : [response.headers.get('set-cookie')].filter(Boolean);
      for (const cookie of cookies) {
        const [pair] = cookie.split(';');
        const index = pair.indexOf('=');
        jar.set(pair.slice(0, index).trim(), pair.slice(index + 1).trim());
      }
    },
  };
}

async function setup({ env = {}, assistantFactory = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'haushalt-log-test-'));
  const config = buildConfig({
    NODE_ENV: 'test',
    DATA_DIR: dir,
    BASE_URL: '',
    ADMIN_EMAIL: 'admin@example.com',
    HOUSEHOLD_TIMEZONE: 'Europe/Berlin',
    REMINDER_HOUR: '8',
    ...env,
  });
  const store = new Store({ dbPath: config.dbPath, adminEmail: config.adminEmail, logger: silent });
  const logStore = createLogStore({ dataDir: dir, logger: silent });

  const sentEmails = [];
  const mailer = {
    configured: false,
    async sendLoginEmail(message) {
      sentEmails.push(message);
      return { sent: false, configured: false };
    },
  };
  const pushService = {
    publicKey: 'test-public-key',
    async sendToAll() {
      return { sent: 0, failed: 0, total: 0 };
    },
    async sendToEmail() {
      return { sent: 0, failed: 0, total: 0 };
    },
  };
  const assistant = assistantFactory ? assistantFactory({ config, store }) : undefined;
  const app = createApp({
    store,
    config,
    mailer,
    pushService,
    assistant,
    logStore,
    logger: silent,
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  function client() {
    const cookies = createJar();
    async function request(target, { method = 'GET', body, headers = {} } = {}) {
      const requestHeaders = { ...headers };
      if (cookies.header()) requestHeaders.cookie = cookies.header();
      if (body !== undefined && !(body instanceof Buffer)) {
        requestHeaders['content-type'] = 'application/json';
      }
      const url = target.startsWith('http') ? target : `${baseUrl}${target}`;
      const response = await fetch(url, {
        method,
        headers: requestHeaders,
        body:
          body === undefined
            ? undefined
            : body instanceof Buffer
              ? body
              : JSON.stringify(body),
        redirect: 'manual',
      });
      cookies.update(response);
      const type = response.headers.get('content-type') || '';
      const data = type.includes('application/json')
        ? await response.json()
        : await response.arrayBuffer();
      return { response, data };
    }
    return { request };
  }

  async function login(email) {
    const api = client();
    const request = await api.request('/api/auth/request', {
      method: 'POST',
      body: { email },
    });
    assert.equal(request.response.status, 200);
    const mail = sentEmails.findLast((message) => message.to === email);
    assert.ok(mail, `expected a magic link for ${email}`);
    const confirm = await api.request(mail.url);
    assert.equal(confirm.response.status, 303);
    return api;
  }

  async function close() {
    await new Promise((resolve) => server.close(resolve));
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }

  return { dir, config, store, logStore, client, login, close };
}

const setups = [];
afterEach(async () => {
  while (setups.length) await setups.pop().close();
});

async function start(options) {
  const instance = await setup(options);
  setups.push(instance);
  return instance;
}

function jsonResponse(body, status = 200) {
  const text = JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ 'content-type': 'application/json' }),
    text: async () => text,
  };
}

test('rolling files are daily, private, and cleaned after seven days', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'haushalt-log-files-'));
  const logStore = createLogStore({ dataDir: dir, logger: silent });

  logStore.appendRolling({
    created_at: '2026-12-01T10:00:00.000Z',
    event: 'old',
    message: 'old entry',
  });
  const current = logStore.appendRolling({
    created_at: '2026-12-12T10:00:00.000Z',
    event: 'current',
    message: 'current entry',
  });
  const manual = logStore.appendManual('issue-1', {
    event: 'feedback',
    message: 'keep me',
  });

  assert.equal(manual.retention, 'manual');
  assert.equal(logStore.readManual('issue-1').events.length, 1);
  assert.equal(logStore.listRolling().length, 2);
  assert.equal(current.request_id, null);

  const dayDir = path.join(dir, 'log', 'rolling', '2026-12-12');
  const file = path.join(dayDir, 'events.jsonl');
  assert.equal(fs.statSync(dayDir).mode & 0o777, 0o700);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);

  assert.equal(logStore.cleanup(new Date('2026-12-12T12:00:00.000Z')), 1);
  assert.equal(fs.existsSync(path.join(dir, 'log', 'rolling', '2026-12-01')), false);
  assert.equal(fs.existsSync(dayDir), true);
  assert.equal(logStore.readManual('issue-1').events.length, 1);

  fs.rmSync(dir, { recursive: true, force: true });
});

test('a request log moves to manual on failure but only fills rolling on success', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'haushalt-log-buffer-'));
  const logStore = createLogStore({ dataDir: dir, logger: silent });

  const success = logStore.createRequestLog({ requestId: 'success-1', email: 'a@example.com' });
  success.start({ text: 'hello' });
  success.record({ event: 'assistant.chat_attempt', message: 'one' });
  assert.deepEqual(success.flush(), { failed: false, requestId: 'success-1' });
  assert.equal(logStore.listManual().length, 0);
  assert.equal(logStore.listRolling().some((event) => event.event === 'assistant.chat_attempt'), true);

  const failure = logStore.createRequestLog({ requestId: 'failure-1', email: 'a@example.com' });
  failure.start({ text: 'hello' });
  failure.record({ event: 'assistant.chat_attempt', message: 'one' });
  failure.markFailure('parse_error');
  assert.deepEqual(failure.flush(), { failed: true, requestId: 'failure-1' });
  const manual = logStore.readManual('failure-1');
  assert.equal(manual.count, 3);
  assert.equal(manual.events.some((event) => event.event === 'assistant.request_started'), true);
  assert.equal(manual.events.at(-1).event, 'assistant.request_failed');

  fs.rmSync(dir, { recursive: true, force: true });
});

test('assistant responses return a request id and unknown tools become manual entries', async () => {
  const configEnv = {
    ASSISTANT_PROVIDER: 'openai',
    ASSISTANT_BASE_URL: 'https://llm.test',
    ASSISTANT_API_KEY: 'super-secret-key',
    ASSISTANT_MODEL: 'tool-model',
  };
  let calls = 0;
  const instance = await start({
    env: configEnv,
    assistantFactory: ({ config, store }) =>
      createAssistant({
        config,
        store,
        now: () => new Date('2026-12-12T10:00:00Z'),
        fetchImpl: async () => {
          calls += 1;
          if (calls === 1) {
            return jsonResponse({
              choices: [
                {
                  message: {
                    role: 'assistant',
                    content: null,
                    tool_calls: [
                      {
                        id: 'call_1',
                        type: 'function',
                        function: { name: 'unknown_tool', arguments: '{}' },
                      },
                    ],
                  },
                },
              ],
            });
          }
          return jsonResponse({
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: '{"reply":"ok","shopping":[],"todos":[]}',
                },
              },
            ],
          });
        },
      }),
  });

  const api = await instance.login('admin@example.com');
  const result = await api.request('/api/assistant', {
    method: 'POST',
    body: { text: 'Hallo', path: '/todos' },
  });

  assert.equal(result.response.status, 200);
  assert.equal(result.data.requestId, result.response.headers.get('x-request-id'));
  assert.ok(result.data.requestId);

  const manual = instance.logStore.readManual(result.data.requestId);
  assert.ok(manual, 'unknown tool should create a manual entry');
  assert.equal(manual.events.some((event) => event.event === 'assistant.tool_error'), true);
  assert.equal(manual.events.at(-1).event, 'assistant.request_failed');

  const rolling = instance.logStore.listRolling();
  assert.equal(rolling.some((event) => event.event === 'assistant.request_started'), true);
  assert.equal(JSON.stringify(rolling).includes('super-secret-key'), false);
  assert.equal(JSON.stringify(manual).includes('super-secret-key'), false);
  assert.equal(JSON.stringify(manual).includes('[redacted]'), true);
});

test('a successful assistant call stays in rolling and includes full request and response', async () => {
  const instance = await start({
    env: {
      ASSISTANT_PROVIDER: 'openai',
      ASSISTANT_BASE_URL: 'https://llm.test',
      ASSISTANT_API_KEY: 'super-secret-key',
      ASSISTANT_MODEL: 'tool-model',
    },
    assistantFactory: ({ config, store }) =>
      createAssistant({
        config,
        store,
        now: () => new Date('2026-12-12T10:00:00Z'),
        fetchImpl: async () =>
          jsonResponse({
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: '{"reply":"ok","shopping":[],"todos":[]}',
                },
              },
            ],
          }),
      }),
  });

  const api = await instance.login('admin@example.com');
  const result = await api.request('/api/assistant', {
    method: 'POST',
    body: { text: 'Hallo', path: '/einkauf' },
  });
  assert.equal(result.response.status, 200);

  assert.equal(instance.logStore.listManual().length, 0);
  const rolling = instance.logStore.listRolling();
  const attempt = rolling.find((event) => event.event === 'assistant.chat_attempt');
  assert.ok(attempt);
  assert.equal(attempt.data.request.messages[1].content.includes('Hallo'), true);
  assert.equal(attempt.data.response_body.includes('reply'), true);
  assert.equal(attempt.data.response_body.includes('ok'), true);
  assert.equal(attempt.data.headers.authorization, '[redacted]');
  assert.equal(rolling.some((event) => event.event === 'assistant.request_completed'), true);
});

test('feedback, screenshots, admin detail and deletion are authenticated and validated', async () => {
  const instance = await start();
  const anonymous = instance.client();
  const feedback = await anonymous.request('/api/feedback', {
    method: 'POST',
    body: { text: 'secret' },
  });
  assert.equal(feedback.response.status, 401);
  assert.equal((await anonymous.request('/api/admin/issues')).response.status, 401);

  instance.store.addUser('member@example.com');
  const member = await instance.login('member@example.com');
  assert.equal((await member.request('/api/admin/issues')).response.status, 403);
  assert.equal((await member.request('/admin/issues')).response.status, 403);

  const admin = await instance.login('admin@example.com');
  const created = await admin.request('/api/feedback', {
    method: 'POST',
    body: { text: 'Der Knopf ist zu klein.', path: '/todos', request_id: null },
  });
  assert.equal(created.response.status, 201);
  const issueId = created.data.id;

  const invalid = await admin.request(`/api/feedback/${issueId}/screenshot`, {
    method: 'PUT',
    body: Buffer.from('not an image'),
    headers: { 'content-type': 'image/png' },
  });
  assert.equal(invalid.response.status, 400);

  const uploaded = await admin.request(`/api/feedback/${issueId}/screenshot`, {
    method: 'PUT',
    body: PNG,
    headers: { 'content-type': 'image/png' },
  });
  assert.equal(uploaded.response.status, 200);

  const list = await admin.request('/api/admin/issues?retention=manual');
  assert.equal(list.data.issues[0].has_screenshot, true);
  const detail = await admin.request(`/api/admin/issues/${issueId}?retention=manual`);
  assert.equal(detail.data.issue.events[0].message, 'Der Knopf ist zu klein.');

  const screenshot = await admin.request(`/api/admin/issues/${issueId}/screenshot`);
  assert.equal(screenshot.response.status, 200);
  assert.deepEqual(Buffer.from(screenshot.data), PNG);

  const removed = await admin.request(`/api/admin/issues/${issueId}`, { method: 'DELETE' });
  assert.equal(removed.response.status, 200);
  assert.equal(instance.logStore.readManual(issueId), null);
  assert.equal(fs.existsSync(path.join(instance.dir, 'log', 'manual', `${issueId}.png`)), false);

  instance.logStore.appendRolling({
    request_id: 'request-context-1',
    event: 'assistant.chat_attempt',
    message: 'context before cleanup',
  });
  const withContext = await admin.request('/api/feedback', {
    method: 'POST',
    body: { text: 'Kontext bitte behalten', request_id: 'request-context-1' },
  });
  assert.equal(withContext.response.status, 201);
  assert.equal(withContext.data.copied, 1);
  const copied = instance.logStore.readManual(withContext.data.id);
  assert.equal(copied.events.some((event) => event.request_id === 'request-context-1'), true);
});
