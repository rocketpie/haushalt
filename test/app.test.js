'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { afterEach, test } = require('node:test');

const { createApp } = require('../src/app');
const { buildConfig, readAppVersion } = require('../src/config');
const { Store } = require('../src/db');
const { createReminderService } = require('../src/reminders');
const { localDate } = require('../src/util');

const silent = { info() {}, warn() {}, error() {} };

function createJar() {
  const jar = new Map();
  return {
    jar,
    header() {
      return [...jar.entries()].map(([name, value]) => `${name}=${value}`).join('; ');
    },
    update(response) {
      const setCookies = response.headers.getSetCookie
        ? response.headers.getSetCookie()
        : response.headers.get('set-cookie')
          ? [response.headers.get('set-cookie')]
          : [];
      for (const cookie of setCookies) {
        const [pair, ...attributes] = cookie.split(';');
        const index = pair.indexOf('=');
        const name = pair.slice(0, index).trim();
        const value = pair.slice(index + 1).trim();
        const expired = attributes.some((attribute) => {
          const [key, attrValue] = attribute.trim().split('=');
          return key.toLowerCase() === 'max-age' && attrValue === '0';
        });
        if (expired) jar.delete(name);
        else jar.set(name, value);
      }
    },
  };
}

async function setup(env = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'haushalt-test-'));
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

  const sentEmails = [];
  const mailer = {
    configured: false,
    async sendLoginEmail(message) {
      sentEmails.push(message);
      return { sent: false, configured: false };
    },
  };

  const pushCalls = [];
  const pushService = {
    publicKey: 'test-public-key',
    async sendToAll(payload) {
      pushCalls.push({ payload });
      return { sent: 1, failed: 0, total: 1 };
    },
    async sendToEmail(email, payload) {
      pushCalls.push({ email, payload });
      return { sent: 1, failed: 0, total: 1 };
    },
  };

  const app = createApp({ store, config, mailer, pushService, logger: silent });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  function client() {
    const cookies = createJar();
    async function request(target, { method = 'GET', body, headers = {} } = {}) {
      const url = target.startsWith('http') ? target : `${baseUrl}${target}`;
      const requestHeaders = { ...headers };
      if (cookies.jar.size > 0) requestHeaders.cookie = cookies.header();
      if (body !== undefined) requestHeaders['content-type'] = 'application/json';

      const response = await fetch(url, {
        method,
        headers: requestHeaders,
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: 'manual',
      });
      cookies.update(response);

      const contentType = response.headers.get('content-type') || '';
      const data = contentType.includes('application/json')
        ? await response.json()
        : await response.text();
      return { response, data, url };
    }
    return { request, cookies };
  }

  function lastEmailFor(email) {
    return sentEmails.findLast((message) => message.to === email);
  }

  async function loginAs(apiClient, email) {
    const request = await apiClient.request('/api/auth/request', {
      method: 'POST',
      body: { email },
    });
    assert.equal(request.response.status, 200);
    const mail = lastEmailFor(email);
    assert.ok(mail, `expected a magic link for ${email}`);
    const confirm = await apiClient.request(mail.url);
    assert.equal(confirm.response.status, 303);
    return apiClient.request('/api/session');
  }

  async function close() {
    await new Promise((resolve) => server.close(resolve));
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }

  return { dir, config, store, mailer, sentEmails, pushService, pushCalls, baseUrl, client, loginAs, close };
}

const setups = [];
afterEach(async () => {
  while (setups.length) await setups.pop().close();
});

async function makeSetup(env) {
  const context = await setup(env);
  setups.push(context);
  return context;
}

test('a new database contains exactly the seeded admin', async () => {
  const { store } = await makeSetup();
  const users = store.listUsers();
  assert.equal(users.length, 1);
  assert.equal(users[0].email, 'admin@example.com');
  assert.equal(users[0].is_admin, true);
  assert.equal(store.getMeta('schema_version'), '5');
});

test('magic link authorizes the browser token and logs the admin in', async () => {
  const { store, client, sentEmails } = await makeSetup();
  const api = client();

  const unauth = await api.request('/api/shopping');
  assert.equal(unauth.response.status, 401);

  const request = await api.request('/api/auth/request', {
    method: 'POST',
    body: { email: 'admin@example.com' },
  });
  assert.equal(request.response.status, 200);
  assert.match(request.response.headers.get('set-cookie') || '', /haushalt_session=/);
  assert.equal(request.data.devLink !== undefined, true);

  const pending = await api.request('/api/auth/status');
  assert.equal(pending.data.status, 'pending');

  const link = sentEmails.at(-1).url;
  const confirm = await api.request(link);
  assert.equal(confirm.response.status, 303);
  assert.equal(confirm.response.headers.get('location'), '/?welcome=1');

  const session = await api.request('/api/session');
  assert.equal(session.response.status, 200);
  assert.equal(session.data.email, 'admin@example.com');
  assert.equal(session.data.isAdmin, true);

  const token = store.getSession(api.cookies.jar.get('haushalt_session'));
  assert.equal(token.status, 'authorized');

  const confirmAgain = await api.request(link);
  assert.equal(confirmAgain.response.status, 303);
  assert.equal(confirmAgain.response.headers.get('location'), '/?welcome=1');

  const logout = await api.request('/api/auth/logout', { method: 'POST' });
  assert.equal(logout.response.status, 200);
  const afterLogout = await api.request('/api/session');
  assert.equal(afterLogout.response.status, 401);
});

test('a link opened in another browser authorizes the requesting browser token', async () => {
  const { client, sentEmails } = await makeSetup();
  const requestingBrowser = client();
  const mailBrowser = client();

  const request = await requestingBrowser.request('/api/auth/request', {
    method: 'POST',
    body: { email: 'admin@example.com' },
  });
  assert.equal(request.response.status, 200);

  const pending = await requestingBrowser.request('/api/auth/status');
  assert.equal(pending.data.status, 'pending');

  const link = sentEmails.at(-1).url;
  const confirm = await mailBrowser.request(link);
  assert.equal(confirm.response.status, 200);
  assert.match(confirm.data, /Anmeldung bestätigt/);

  const authorized = await requestingBrowser.request('/api/auth/status');
  assert.equal(authorized.data.status, 'authorized');

  const session = await requestingBrowser.request('/api/session');
  assert.equal(session.response.status, 200);

  const otherBrowserSession = await mailBrowser.request('/api/session');
  assert.equal(otherBrowserSession.response.status, 401);
});

test('unknown e-mail addresses get a generic answer and no mail', async () => {
  const { client, sentEmails } = await makeSetup();
  const api = client();

  const before = sentEmails.length;
  const request = await api.request('/api/auth/request', {
    method: 'POST',
    body: { email: 'nobody@example.org' },
  });
  assert.equal(request.response.status, 200);
  assert.equal(request.data.ok, true);
  assert.equal(request.data.devLink, undefined);
  assert.equal(sentEmails.length, before);

  const status = await api.request('/api/auth/status');
  assert.equal(status.data.status, 'pending');
});

test('admins can edit the whitelist, normal users cannot, last admin is protected', async () => {
  const { client, loginAs, store } = await makeSetup();
  const admin = client();
  await loginAs(admin, 'admin@example.com');

  const added = await admin.request('/api/admin/users', {
    method: 'POST',
    body: { email: 'member@example.org' },
  });
  assert.equal(added.response.status, 201);
  assert.equal(added.data.user.is_admin, false);

  const member = client();
  const memberSession = await loginAs(member, 'member@example.org');
  assert.equal(memberSession.data.isAdmin, false);

  const memberApi = await member.request('/api/admin/users');
  assert.equal(memberApi.response.status, 403);
  const memberPage = await member.request('/admin/users');
  assert.equal(memberPage.response.status, 403);

  const seededAdmin = store.findUserByEmail('admin@example.com');
  const demote = await admin.request(`/api/admin/users/${seededAdmin.id}`, {
    method: 'PATCH',
    body: { is_admin: false },
  });
  assert.equal(demote.response.status, 409);

  const remove = await admin.request(`/api/admin/users/${seededAdmin.id}`, { method: 'DELETE' });
  assert.equal(remove.response.status, 409);

  const promote = await admin.request(`/api/admin/users/${added.data.user.id}`, {
    method: 'PATCH',
    body: { is_admin: true },
  });
  assert.equal(promote.response.status, 200);
  assert.equal(promote.data.user.is_admin, true);
});

test('shopping entries stay in the list until the purchase is completed', async () => {
  const { client, loginAs } = await makeSetup();
  const api = client();
  await loginAs(api, 'admin@example.com');

  const added = await api.request('/api/shopping', {
    method: 'POST',
    body: { name: '  Hafer  milch ' },
  });
  assert.equal(added.response.status, 201);
  assert.equal(added.data.entry.name, 'Hafer milch');
  assert.equal(added.data.entry.type, 'item');
  assert.equal(added.data.entry.quantity, 1);

  const duplicate = await api.request('/api/shopping', {
    method: 'POST',
    body: { name: 'hafer MILCH', quantity: 5 },
  });
  assert.equal(duplicate.response.status, 200);
  assert.equal(duplicate.data.created, false);
  assert.equal(duplicate.data.entry.quantity, 1);

  const checked = await api.request(`/api/shopping/${added.data.entry.id}`, {
    method: 'PATCH',
    body: { checked: true },
  });
  assert.equal(checked.response.status, 200);
  assert.ok(checked.data.entry.checked_at);

  const beforeComplete = await api.request('/api/shopping');
  assert.equal(beforeComplete.data.entries.length, 1);
  assert.ok(beforeComplete.data.entries[0].checked_at);
  assert.equal(beforeComplete.data.suggestions.length, 0);

  const completed = await api.request('/api/shopping/complete', {
    method: 'POST',
    body: {
      purchased_on: '2026-12-08',
      market: 'Rewe',
      total_price_cents: 4280,
    },
  });
  assert.equal(completed.response.status, 200);
  assert.equal(completed.data.purchase.market, 'Rewe');
  assert.equal(completed.data.purchase.total_price_cents, 4280);
  assert.deepEqual(
    completed.data.purchase.items.map((item) => item.name),
    ['Hafer milch'],
  );

  const afterComplete = await api.request('/api/shopping');
  assert.equal(afterComplete.data.entries.length, 0);
  assert.ok(afterComplete.data.suggestions.includes('Hafer milch'));
  assert.ok(afterComplete.data.markets.includes('Rewe'));

  const purchases = await api.request('/api/purchases');
  assert.equal(purchases.data.purchases.length, 1);
  assert.equal(purchases.data.purchases[0].items[0].name, 'Hafer milch');
  assert.equal(purchases.data.purchases[0].items[0].quantity, 1);

  const edited = await api.request(`/api/purchases/${completed.data.purchase.id}`, {
    method: 'PATCH',
    body: { market: 'Edeka', total_price_cents: 3999 },
  });
  assert.equal(edited.response.status, 200);
  assert.equal(edited.data.purchase.market, 'Edeka');
  assert.equal(edited.data.purchase.total_price_cents, 3999);
});

test('quantities are validated on add and patch', async () => {
  const { client, loginAs } = await makeSetup();
  const api = client();
  await loginAs(api, 'admin@example.com');

  for (const body of [
    { name: 'Reis', quantity: '2x' },
    { name: 'Reis', quantity: true },
    { name: 'Reis', quantity: 100 },
    { name: 'Reis', quantity: 0 },
    { name: 'Reis', checked: 'ja' },
    { name: 'Reis', client_id: '' },
  ]) {
    const invalid = await api.request('/api/shopping', { method: 'POST', body });
    assert.equal(invalid.response.status, 400);
  }

  const added = await api.request('/api/shopping', {
    method: 'POST',
    body: { name: 'Reis', quantity: 3 },
  });
  assert.equal(added.response.status, 201);
  assert.equal(added.data.entry.quantity, 3);
  const id = added.data.entry.id;

  const duplicate = await api.request('/api/shopping', {
    method: 'POST',
    body: { name: 'reis', quantity: 9 },
  });
  assert.equal(duplicate.response.status, 200);
  assert.equal(duplicate.data.created, false);
  assert.equal(duplicate.data.entry.quantity, 3);

  const patched = await api.request(`/api/shopping/${id}`, {
    method: 'PATCH',
    body: { quantity: 5 },
  });
  assert.equal(patched.response.status, 200);
  assert.equal(patched.data.entry.quantity, 5);

  const invalidPatch = await api.request(`/api/shopping/${id}`, {
    method: 'PATCH',
    body: { quantity: 'viele' },
  });
  assert.equal(invalidPatch.response.status, 400);

  const changed = await api.request(`/api/shopping/${id}`, {
    method: 'PATCH',
    body: { quantity: 7 },
  });
  assert.equal(changed.response.status, 200);
  assert.equal(changed.data.entry.quantity, 7);

  const list = await api.request('/api/shopping');
  assert.equal(list.data.entries.find((entry) => entry.id === id).quantity, 7);

  const section = await api.request('/api/shopping', {
    method: 'POST',
    body: { name: 'Vorrat' },
  });
  const sectionId = section.data.entry.id;
  const delimiter = await api.request(`/api/shopping/${sectionId}`, {
    method: 'PATCH',
    body: { type: 'delimiter', quantity: 9 },
  });
  assert.equal(delimiter.response.status, 200);
  assert.equal(delimiter.data.entry.type, 'delimiter');
  assert.equal(delimiter.data.entry.quantity, 1);

  const ignored = await api.request(`/api/shopping/${sectionId}`, {
    method: 'PATCH',
    body: { quantity: 9 },
  });
  assert.equal(ignored.response.status, 200);
  assert.equal(ignored.data.entry.quantity, 1);

  const asItem = await api.request(`/api/shopping/${sectionId}`, {
    method: 'PATCH',
    body: { type: 'item', quantity: 4 },
  });
  assert.equal(asItem.response.status, 200);
  assert.equal(asItem.data.entry.type, 'item');
  assert.equal(asItem.data.entry.quantity, 4);
});

test('completed quantities are stored in purchase history and stats', async () => {
  const { client, loginAs, store } = await makeSetup();
  const api = client();
  await loginAs(api, 'admin@example.com');

  const added = await api.request('/api/shopping', {
    method: 'POST',
    body: { name: 'Nudeln', quantity: 5 },
  });
  const id = added.data.entry.id;
  await api.request(`/api/shopping/${id}`, { method: 'PATCH', body: { checked: true } });

  const completed = await api.request('/api/shopping/complete', {
    method: 'POST',
    body: { purchased_on: '2026-12-08', market: 'Rewe', total_price_cents: null },
  });
  assert.equal(completed.response.status, 200);

  const purchases = await api.request('/api/purchases');
  assert.equal(purchases.data.purchases[0].items[0].name, 'Nudeln');
  assert.equal(purchases.data.purchases[0].items[0].quantity, 5);

  const stats = store.shoppingPurchaseStats(10, { today: '2026-12-10' });
  const noodles = stats.find((row) => row.name === 'Nudeln');
  assert.ok(noodles);
  assert.equal(noodles.purchase_count, 1);
  assert.equal(noodles.total_quantity, 5);
  assert.equal(noodles.last_quantity, 5);
  assert.equal(noodles.first_purchased_on, '2026-12-08');
  assert.equal(noodles.last_purchased_on, '2026-12-08');

  const history = store.queryShoppingHistory({ today: '2026-12-10' });
  assert.equal(history.list[0].name, 'Nudeln');
  assert.equal(history.list[0].market, 'Rewe');
});

test('purchase stats and due candidates derive the interval from the first purchase', async () => {
  const { store } = await makeSetup();

  for (const [purchasedOn, quantity] of [
    ['2026-11-01', 2],
    ['2026-11-10', 1],
    ['2026-11-19', 2],
  ]) {
    const { entry } = store.addShoppingEntry({
      name: 'Milch',
      quantity,
      email: 'admin@example.com',
    });
    store.updateShoppingEntry({
      id: entry.id,
      checked: true,
      email: 'admin@example.com',
    });
    store.completeShopping({
      purchasedOn,
      market: 'Rewe',
      totalPriceCents: null,
      email: 'admin@example.com',
    });
  }

  const stats = store.shoppingPurchaseStats(10, { today: '2026-12-10' });
  const milk = stats.find((row) => row.name === 'Milch');
  assert.ok(milk);
  assert.equal(milk.purchase_count, 3);
  assert.equal(milk.total_quantity, 5);
  assert.equal(milk.last_quantity, 2);
  assert.equal(milk.first_purchased_on, '2026-11-01');
  assert.equal(milk.last_purchased_on, '2026-11-19');
  assert.equal(milk.days_since_last, 21);

  const due = store.shoppingDueCandidates('2026-12-10', 12);
  const candidate = due.find((row) => row.name === 'Milch');
  assert.ok(candidate);
  // Today (2026-12-10) minus the first purchase (2026-11-01) is 39 days.
  // Three purchases leave two intervals: 39 / 2 = 19.5, rounded to 20.
  assert.equal(candidate.averageIntervalDays, 20);
  assert.equal(candidate.daysSinceLast, 21);
  assert.equal(candidate.totalQuantity, 5);
  assert.equal(candidate.lastQuantity, 2);
});

test('a new database requires ADMIN_EMAIL but can still be created afterwards', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'haushalt-admin-'));
  try {
    const dbPath = path.join(dir, 'empty.sqlite');
    assert.throws(
      () => new Store({ dbPath, adminEmail: '', logger: silent }),
      /ADMIN_EMAIL/,
    );

    const store = new Store({
      dbPath,
      adminEmail: 'admin@example.com',
      logger: silent,
    });
    try {
      assert.equal(store.listUsers().length, 1);
      assert.equal(store.listUsers()[0].email, 'admin@example.com');
    } finally {
      store.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('unknown addresses become grouped registration requests that an admin approves', async () => {
  const { client, loginAs, store, pushCalls } = await makeSetup();
  const firstBrowser = client();
  const secondBrowser = client();

  for (const browser of [firstBrowser, secondBrowser]) {
    const request = await browser.request('/api/auth/request', {
      method: 'POST',
      body: { email: 'new@example.org' },
    });
    assert.equal(request.response.status, 200);
    assert.equal(request.data.devLink, undefined);
    const pending = await browser.request('/api/auth/status');
    assert.equal(pending.data.status, 'pending');
  }

  assert.equal(store.findUserByEmail('new@example.org'), null);
  const registrationPushes = pushCalls.filter(
    (call) => call.payload.tag === 'registration-new@example.org',
  );
  assert.equal(registrationPushes.length, 1);

  const admin = client();
  await loginAs(admin, 'admin@example.com');

  const pending = await admin.request('/api/admin/sessions');
  assert.equal(pending.data.pending.length, 1);
  const group = pending.data.pending[0];
  assert.equal(group.email, 'new@example.org');
  assert.equal(group.registration, true);
  assert.equal(group.tokenIds.length, 2);

  const token = store.getLoginTokenById(group.tokenIds[0]);
  const hours = (Date.parse(token.expires_at) - Date.parse(token.created_at)) / 3_600_000;
  assert.ok(hours > 23 && hours <= 24, `expected a 24 hour request, got ${hours} hours`);

  const approved = await admin.request('/api/admin/sessions/approve', {
    method: 'POST',
    body: { email: 'new@example.org' },
  });
  assert.equal(approved.response.status, 200);
  assert.equal(approved.data.createdUser, true);

  const user = store.findUserByEmail('new@example.org');
  assert.ok(user);
  assert.equal(user.is_admin, false);

  for (const browser of [firstBrowser, secondBrowser]) {
    const session = await browser.request('/api/session');
    assert.equal(session.response.status, 200);
    assert.equal(session.data.email, 'new@example.org');
  }

  const afterApprove = await admin.request('/api/admin/sessions');
  assert.equal(afterApprove.data.pending.length, 0);
});

test('favorites are per user and survive deleting or renaming the entry', async () => {
  const { client, loginAs } = await makeSetup();
  const admin = client();
  await loginAs(admin, 'admin@example.com');

  const milk = await admin.request('/api/shopping', {
    method: 'POST',
    body: { name: 'Milch' },
  });
  const bread = await admin.request('/api/shopping', {
    method: 'POST',
    body: { name: 'Brot' },
  });

  const first = await admin.request('/api/favorites/toggle', {
    method: 'POST',
    body: { name: 'Milch' },
  });
  assert.equal(first.response.status, 200);
  assert.equal(first.data.favorited, true);
  assert.deepEqual(first.data.favorites, ['Milch']);

  const beforeSecondToggle = await admin.request('/api/shopping');
  await admin.request('/api/favorites/toggle', { method: 'POST', body: { name: 'Brot' } });
  const afterSecondToggle = await admin.request('/api/shopping');
  assert.deepEqual(afterSecondToggle.data.entries, beforeSecondToggle.data.entries);

  const shopping = await admin.request('/api/shopping');
  assert.deepEqual(shopping.data.favorites, ['Brot', 'Milch']);

  await admin.request(`/api/shopping/${milk.data.entry.id}`, { method: 'DELETE' });
  await admin.request(`/api/shopping/${bread.data.entry.id}`, {
    method: 'PATCH',
    body: { name: 'Vollkornbrot' },
  });

  const after = await admin.request('/api/favorites');
  assert.deepEqual(after.data.favorites, ['Brot', 'Milch']);

  const page = await admin.request('/einstellungen');
  assert.match(page.data, /id="favorite-list"/);
  assert.match(page.data, /Version \d+\.\d+\.\d+/);

  const removed = await admin.request('/api/favorites', {
    method: 'DELETE',
    body: { name: 'Milch' },
  });
  assert.deepEqual(removed.data.favorites, ['Brot']);

  const member = client();
  await admin.request('/api/admin/users', {
    method: 'POST',
    body: { email: 'member@example.org' },
  });
  await loginAs(member, 'member@example.org');
  const memberFavorites = await member.request('/api/favorites');
  assert.deepEqual(memberFavorites.data.favorites, []);
});

test('offline add retries with the same client id stay idempotent', async () => {
  const { client, loginAs } = await makeSetup();
  const api = client();
  await loginAs(api, 'admin@example.com');

  const added = await api.request('/api/shopping', {
    method: 'POST',
    body: {
      name: 'Nudeln',
      quantity: 2,
      checked: true,
      client_id: 'client-nudeln',
    },
  });
  assert.equal(added.response.status, 201);
  assert.equal(added.data.created, true);
  assert.equal(added.data.entry.client_id, 'client-nudeln');
  assert.equal(added.data.entry.quantity, 2);
  assert.ok(added.data.entry.checked_at);
  const id = added.data.entry.id;

  const retry = await api.request('/api/shopping', {
    method: 'POST',
    body: {
      name: 'Nudeln',
      quantity: 2,
      checked: true,
      client_id: 'client-nudeln',
    },
  });
  assert.equal(retry.response.status, 200);
  assert.equal(retry.data.created, false);
  assert.equal(retry.data.entry.id, id);

  const open = await api.request('/api/shopping', {
    method: 'POST',
    body: { name: 'Brot', quantity: 2, client_id: 'client-brot' },
  });
  const duplicate = await api.request('/api/shopping', {
    method: 'POST',
    body: { name: 'brot', quantity: 9, client_id: 'client-other' },
  });
  assert.equal(duplicate.response.status, 200);
  assert.equal(duplicate.data.created, false);
  assert.equal(duplicate.data.entry.id, open.data.entry.id);
  assert.equal(duplicate.data.entry.quantity, 2);

  const list = await api.request('/api/shopping');
  assert.equal(list.data.entries.filter((entry) => entry.name === 'Nudeln').length, 1);
  assert.equal(list.data.entries.filter((entry) => entry.name === 'Brot').length, 1);
});

test('concurrent offline changes apply independently and the last toggle wins', async () => {
  const { client, loginAs } = await makeSetup();
  const api = client();
  await loginAs(api, 'admin@example.com');

  const add = (name) =>
    api.request('/api/shopping', { method: 'POST', body: { name } }).then((result) => result.data.entry);
  const reis = await add('Reis');
  const milch = await add('Milch');

  // Two devices come back online with different items checked: both survive.
  const firstDevice = await api.request(`/api/shopping/${reis.id}`, {
    method: 'PATCH',
    body: { checked: true },
  });
  const secondDevice = await api.request(`/api/shopping/${milch.id}`, {
    method: 'PATCH',
    body: { checked: true },
  });
  assert.equal(firstDevice.response.status, 200);
  assert.equal(secondDevice.response.status, 200);

  let list = await api.request('/api/shopping');
  assert.ok(list.data.entries.find((entry) => entry.id === reis.id).checked_at);
  assert.ok(list.data.entries.find((entry) => entry.id === milch.id).checked_at);

  // Check and quantity on the same item touch independent fields.
  await api.request(`/api/shopping/${reis.id}`, {
    method: 'PATCH',
    body: { quantity: 3 },
  });
  await api.request(`/api/shopping/${reis.id}`, {
    method: 'PATCH',
    body: { checked: false },
  });
  await api.request(`/api/shopping/${reis.id}`, {
    method: 'PATCH',
    body: { checked: true },
  });
  list = await api.request('/api/shopping');
  let reisRow = list.data.entries.find((entry) => entry.id === reis.id);
  assert.equal(reisRow.quantity, 3);
  assert.ok(reisRow.checked_at);

  // A later untick from another device wins without touching other items.
  await api.request(`/api/shopping/${reis.id}`, {
    method: 'PATCH',
    body: { checked: false },
  });
  list = await api.request('/api/shopping');
  reisRow = list.data.entries.find((entry) => entry.id === reis.id);
  assert.equal(reisRow.checked_at, null);
  assert.ok(list.data.entries.find((entry) => entry.id === milch.id).checked_at);
});

test('changes for an entry deleted on another device are rejected cleanly', async () => {
  const { client, loginAs } = await makeSetup();
  const api = client();
  await loginAs(api, 'admin@example.com');

  const added = await api.request('/api/shopping', {
    method: 'POST',
    body: { name: 'Butter' },
  });
  const id = added.data.entry.id;
  await api.request(`/api/shopping/${id}`, { method: 'DELETE' });
  const staleCheck = await api.request(`/api/shopping/${id}`, {
    method: 'PATCH',
    body: { checked: true },
  });
  assert.equal(staleCheck.response.status, 404);
});

test('shopping items are moved by PATCH order and rebalanced by prepare and complete', async () => {
  const { client, loginAs } = await makeSetup();
  const api = client();
  await loginAs(api, 'admin@example.com');
  const maxPosition = 2 ** 31 - 1;

  async function add(name) {
    const response = await api.request('/api/shopping', { method: 'POST', body: { name } });
    return response.data.entry;
  }
  const apple = await add('Apfel');
  const milk = await add('Milch');
  const bread = await add('Brot');
  assert.ok(apple.position < milk.position && milk.position < bread.position);

  const mixed = await api.request(`/api/shopping/${bread.id}`, {
    method: 'PATCH',
    body: { order: 0.5, checked: true },
  });
  assert.equal(mixed.response.status, 400);
  const invalid = await api.request(`/api/shopping/${bread.id}`, {
    method: 'PATCH',
    body: { order: 'vorn' },
  });
  assert.equal(invalid.response.status, 400);

  const between = await api.request(`/api/shopping/${bread.id}`, {
    method: 'PATCH',
    body: { order: 0.5 },
  });
  assert.equal(between.response.status, 200);
  let list = await api.request('/api/shopping');
  assert.deepEqual(list.data.entries.map((entry) => entry.name), ['Apfel', 'Brot', 'Milch']);

  const movedToTop = await api.request(`/api/shopping/${milk.id}`, {
    method: 'PATCH',
    body: { order: -0.5 },
  });
  assert.equal(movedToTop.response.status, 200);
  assert.equal(movedToTop.data.entry.position, -0.5);
  list = await api.request('/api/shopping');
  assert.deepEqual(list.data.entries.map((entry) => entry.name), ['Milch', 'Apfel', 'Brot']);

  const prepared = await api.request('/api/shopping/prepare/apply', {
    method: 'POST',
    body: { names: [] },
  });
  assert.equal(prepared.response.status, 200);
  const preparedPositions = prepared.data.entries.map((entry) => entry.position);
  preparedPositions.forEach((position, index) => {
    const expected = ((index + 1) * maxPosition) / (preparedPositions.length + 1);
    assert.ok(Math.abs(position - expected) < 1e-3);
  });

  const appleEntry = prepared.data.entries.find((entry) => entry.name === 'Apfel');
  await api.request(`/api/shopping/${appleEntry.id}`, {
    method: 'PATCH',
    body: { checked: true },
  });
  const completed = await api.request('/api/shopping/complete', {
    method: 'POST',
    body: { purchased_on: '2026-12-18', market: 'Rewe', total_price_cents: null },
  });
  assert.equal(completed.response.status, 200);

  list = await api.request('/api/shopping');
  list.data.entries.forEach((entry, index) => {
    const expected = ((index + 1) * maxPosition) / (list.data.entries.length + 1);
    assert.ok(Math.abs(entry.position - expected) < 1e-3);
  });
});

test('delimiters are list entries, survive completion with items and vanish when empty', async () => {
  const { client, loginAs } = await makeSetup();
  const api = client();
  await loginAs(api, 'admin@example.com');

  async function add(name) {
    const response = await api.request('/api/shopping', { method: 'POST', body: { name } });
    return response.data.entry;
  }

  const emptyDelimiter = await add('Leer');
  await api.request(`/api/shopping/${emptyDelimiter.id}`, {
    method: 'PATCH',
    body: { type: 'delimiter' },
  });

  const usedDelimiter = await add('Obst & Gemüse');
  await api.request(`/api/shopping/${usedDelimiter.id}`, {
    method: 'PATCH',
    body: { type: 'delimiter' },
  });

  const apple = await add('Apfel');
  const pear = await add('Birne');
  await api.request(`/api/shopping/${apple.id}`, {
    method: 'PATCH',
    body: { checked: true },
  });

  const beforeComplete = await api.request('/api/shopping');
  assert.deepEqual(
    beforeComplete.data.entries.map((entry) => `${entry.type}:${entry.name}`),
    ['delimiter:Leer', 'delimiter:Obst & Gemüse', 'item:Apfel', 'item:Birne'],
  );

  const completed = await api.request('/api/shopping/complete', {
    method: 'POST',
    body: { purchased_on: '2026-12-08', market: 'Rewe', total_price_cents: null },
  });
  assert.equal(completed.response.status, 200);

  const afterComplete = await api.request('/api/shopping');
  assert.deepEqual(
    afterComplete.data.entries.map((entry) => `${entry.type}:${entry.name}`),
    ['delimiter:Obst & Gemüse', 'item:Birne'],
  );
  assert.ok(afterComplete.data.entries.every((entry) => entry.checked_at === null));
  assert.equal(afterComplete.data.entries[1].id, pear.id);

  const changes = await api.request('/api/changes');
  assert.equal(changes.data.changes.length, 0);
});

test('changes are grouped by actor and can be restored transactionally', async () => {
  const { client, loginAs } = await makeSetup();
  const api = client();
  await loginAs(api, 'admin@example.com');

  await api.request('/api/settings', {
    method: 'PATCH',
    body: { name: 'jens' },
  });

  const apple = await api.request('/api/shopping', {
    method: 'POST',
    body: { name: 'Äpfel' },
  });
  await api.request('/api/shopping', {
    method: 'POST',
    body: { name: 'Bananen' },
  });
  await api.request(`/api/shopping/${apple.data.entry.id}`, {
    method: 'PATCH',
    body: { checked: true },
  });

  const changes = await api.request('/api/changes');
  assert.equal(changes.response.status, 200);
  assert.equal(changes.data.changes.length, 1);
  const group = changes.data.changes[0];
  assert.equal(group.actorName, 'jens');
  assert.equal(group.source, 'user');
  assert.match(group.diff.summary, /Äpfel/);
  assert.match(group.diff.summary, /Bananen/);

  const restored = await api.request(`/api/changes/${group.id}/restore`, { method: 'POST' });
  assert.equal(restored.response.status, 200);
  assert.equal(restored.data.entries.length, 0);

  const afterRestore = await api.request('/api/shopping');
  assert.equal(afterRestore.data.entries.length, 0);

  const afterChanges = await api.request('/api/changes');
  assert.equal(afterChanges.data.changes.length, 2);
  assert.match(afterChanges.data.changes[0].diff.summary, /Äpfel, Bananen/);
});

test('todos can be reordered by position', async () => {
  const { client, loginAs } = await makeSetup();
  const api = client();
  await loginAs(api, 'admin@example.com');

  const first = await api.request('/api/todos', { method: 'POST', body: { title: 'Erstens' } });
  const second = await api.request('/api/todos', { method: 'POST', body: { title: 'Zweitens' } });
  const third = await api.request('/api/todos', { method: 'POST', body: { title: 'Drittens' } });

  const reordered = await api.request('/api/todos/reorder', {
    method: 'POST',
    body: { ids: [third.data.todo.id, first.data.todo.id, second.data.todo.id] },
  });
  assert.equal(reordered.response.status, 200);

  const list = await api.request('/api/todos');
  assert.deepEqual(
    list.data.open.map((todo) => todo.title),
    ['Drittens', 'Erstens', 'Zweitens'],
  );
  const maxPosition = 2 ** 31 - 1;
  list.data.open.forEach((todo, index) => {
    const expected = ((index + 1) * maxPosition) / (list.data.open.length + 1);
    assert.ok(Math.abs(todo.position - expected) < 1e-3);
  });
});

test('settings store the display name for the assistant and changes page', async () => {
  const { client, loginAs } = await makeSetup();
  const api = client();
  await loginAs(api, 'admin@example.com');

  const saved = await api.request('/api/settings', {
    method: 'PATCH',
    body: { name: '  jens   petersen  ' },
  });
  assert.equal(saved.response.status, 200);
  assert.equal(saved.data.name, 'jens petersen');

  const loaded = await api.request('/api/settings');
  assert.equal(loaded.data.name, 'jens petersen');
});

test('preparing a purchase suggests due products and groups the list by market areas', async () => {
  const { store, client, loginAs } = await makeSetup();
  const api = client();
  await loginAs(api, 'admin@example.com');

  for (const day of ['2026-11-01', '2026-11-10', '2026-11-19']) {
    const { entry } = store.addShoppingEntry({
      name: 'Milch',
      email: 'admin@example.com',
    });
    store.updateShoppingEntry({
      id: entry.id,
      checked: true,
      email: 'admin@example.com',
    });
    store.completeShopping({
      purchasedOn: day,
      market: 'Rewe',
      totalPriceCents: null,
      email: 'admin@example.com',
    });
  }

  const prepared = await api.request('/api/shopping/prepare', { method: 'POST' });
  assert.equal(prepared.response.status, 200);
  assert.ok(prepared.data.items.some((item) => item.name === 'Milch'));

  const applied = await api.request('/api/shopping/prepare/apply', {
    method: 'POST',
    body: { names: ['Milch', 'Apfel'] },
  });
  assert.equal(applied.response.status, 200);
  assert.ok(applied.data.sections.some((section) => section.name === 'Milchprodukte'));
  assert.ok(applied.data.sections.some((section) => section.name === 'Obst & Gemüse'));

  const types = applied.data.entries.map((entry) => entry.type);
  assert.ok(types.includes('delimiter'));
  const names = applied.data.entries.map((entry) => entry.name);
  assert.ok(names.includes('Milch'));
  assert.ok(names.includes('Apfel'));

  const changes = await api.request('/api/changes');
  assert.equal(changes.data.changes[0].source, 'ai');
});

test('step 2 prepares the current list even when step 1 has no due products', async () => {
  const { client, loginAs } = await makeSetup();
  const api = client();
  await loginAs(api, 'admin@example.com');

  await api.request('/api/shopping', { method: 'POST', body: { name: 'Apfel' } });
  await api.request('/api/shopping', { method: 'POST', body: { name: 'Spülmittel' } });

  const prepared = await api.request('/api/shopping/prepare', { method: 'POST' });
  assert.equal(prepared.response.status, 200);
  assert.deepEqual(prepared.data.items, []);

  const applied = await api.request('/api/shopping/prepare/apply', {
    method: 'POST',
    body: { names: [] },
  });
  assert.equal(applied.response.status, 200);
  assert.deepEqual(
    applied.data.entries.map((entry) => entry.name),
    ['Obst & Gemüse', 'Apfel', 'Reinigungsmittel', 'Spülmittel'],
  );
});

test('shopping and todos live on separate pages', async () => {
  const { client, loginAs } = await makeSetup();
  const api = client();
  await loginAs(api, 'admin@example.com');

  const shopping = await api.request('/einkauf');
  assert.equal(shopping.response.status, 200);
  assert.ok(shopping.data.includes(`/app.js?v=${readAppVersion()}`));
  const serviceWorker = await api.request('/sw.js');
  assert.equal(serviceWorker.response.status, 200);
  assert.ok(serviceWorker.data.includes(`haushalt-static-${readAppVersion()}`));
  assert.ok(!serviceWorker.data.includes('__APP_VERSION__'));
  assert.match(shopping.data, /id="einkauf"/);
  assert.doesNotMatch(shopping.data, /id="todos"/);
  assert.match(shopping.data, /data-kind="shopping"/);
  assert.match(shopping.data, /href="\/todos"/);

  const todos = await api.request('/todos');
  assert.equal(todos.response.status, 200);
  assert.match(todos.data, /id="todos"/);
  assert.doesNotMatch(todos.data, /id="einkauf"/);
  assert.match(todos.data, /data-kind="todos"/);

  const home = await api.request('/');
  assert.equal(home.response.status, 200);
  assert.match(home.data, /id="einkauf"/);
  assert.doesNotMatch(home.data, /id="todos"/);

  const anonymous = client();
  const redirect = await anonymous.request('/todos');
  assert.equal(redirect.response.status, 302);
  assert.equal(redirect.response.headers.get('location'), '/login');
});

test('todos accept dates and keep completion history', async () => {
  const { client, loginAs } = await makeSetup();
  const api = client();
  await loginAs(api, 'admin@example.com');

  const invalid = await api.request('/api/todos', {
    method: 'POST',
    body: { title: 'Kaputt', due_date: '2026-02-31' },
  });
  assert.equal(invalid.response.status, 400);

  const added = await api.request('/api/todos', {
    method: 'POST',
    body: { title: 'Regal aufhängen', due_date: '2026-12-20' },
  });
  assert.equal(added.response.status, 201);
  assert.equal(added.data.todo.due_date, '2026-12-20');

  const completed = await api.request(`/api/todos/${added.data.todo.id}`, {
    method: 'PATCH',
    body: { completed: true },
  });
  assert.equal(completed.response.status, 200);
  assert.ok(completed.data.todo.completed_at);

  const list = await api.request('/api/todos');
  assert.equal(list.data.open.length, 0);
  assert.equal(list.data.completed.length, 1);
  assert.equal(list.data.history.length, 1);

  const reopened = await api.request(`/api/todos/${added.data.todo.id}`, {
    method: 'PATCH',
    body: { completed: false },
  });
  assert.equal(reopened.response.status, 200);
  assert.equal(reopened.data.todo.completed_at, null);

  const afterReopen = await api.request('/api/todos');
  assert.equal(afterReopen.data.history.length, 0);

  const changedDate = await api.request(`/api/todos/${added.data.todo.id}`, {
    method: 'PATCH',
    body: { due_date: null },
  });
  assert.equal(changedDate.response.status, 200);
  assert.equal(changedDate.data.todo.due_date, null);
});

test('due todos produce exactly one reminder at the configured hour', async () => {
  const { store, config, pushService, pushCalls } = await makeSetup();
  const reminders = createReminderService({ store, pushService, config, logger: silent });

  const noon = new Date('2026-12-05T12:00:00Z');
  const today = localDate('Europe/Berlin', noon);

  const overdue = store.addTodo({
    title: 'Überfällig',
    dueDate: '2026-12-04',
    email: 'admin@example.com',
  });
  const future = store.addTodo({
    title: 'Zukunft',
    dueDate: '2026-12-06',
    email: 'admin@example.com',
  });

  const first = await reminders.checkNow(noon);
  assert.equal(first.checked, 1);
  assert.equal(pushCalls.length, 1);
  assert.match(pushCalls[0].payload.body, /Überfällig/);
  assert.ok(store.getTodo(overdue.id).reminded_at);
  assert.equal(store.getTodo(future.id).reminded_at, null);

  const second = await reminders.checkNow(noon);
  assert.equal(second.checked, 0);
  assert.equal(pushCalls.length, 1);

  const early = new Date('2026-12-05T05:30:00Z'); // 06:30 in Berlin
  const dueToday = store.addTodo({
    title: 'Heute',
    dueDate: localDate('Europe/Berlin', early),
    email: 'admin@example.com',
  });
  const beforeEight = await reminders.checkNow(early);
  assert.equal(beforeEight.checked, 0);
  assert.equal(store.getTodo(dueToday.id).reminded_at, null);

  const afterEight = new Date('2026-12-05T07:30:00Z'); // 08:30 in Berlin
  const atEight = await reminders.checkNow(afterEight);
  assert.equal(atEight.checked, 1);
  assert.equal(pushCalls.length, 2);
  assert.ok(store.getTodo(dueToday.id).reminded_at);
});

test('each household member gets reminders at their own configured time', async () => {
  const { store, config, pushService, pushCalls } = await makeSetup();
  const reminders = createReminderService({ store, pushService, config, logger: silent });

  const member = store.addUser('member@example.org');
  store.setUserReminderTime(member.email, 18, 15);

  const noon = new Date('2026-12-05T12:00:00Z');
  const today = localDate('Europe/Berlin', noon);
  const todo = store.addTodo({
    title: 'Heute fällig',
    dueDate: today,
    email: 'admin@example.com',
  });

  const beforeMember = await reminders.checkNow(new Date('2026-12-05T16:00:00Z')); // 17:00 Berlin
  assert.equal(beforeMember.checked, 1);
  assert.equal(beforeMember.sent, 1);
  assert.equal(pushCalls.filter((call) => call.email === 'admin@example.com').length, 1);
  assert.equal(pushCalls.filter((call) => call.email === 'member@example.org').length, 0);

  const stillBeforeMember = await reminders.checkNow(new Date('2026-12-05T17:10:00Z')); // 18:10 Berlin
  assert.equal(stillBeforeMember.checked, 0);
  assert.equal(pushCalls.filter((call) => call.email === 'member@example.org').length, 0);

  const memberTime = await reminders.checkNow(new Date('2026-12-05T17:20:00Z')); // 18:20 Berlin
  assert.equal(memberTime.checked, 1);
  assert.equal(memberTime.sent, 1);
  assert.equal(pushCalls.filter((call) => call.email === 'member@example.org').length, 1);
  assert.ok(store.getTodo(todo.id).reminded_at);

  const repeated = await reminders.checkNow(new Date('2026-12-05T17:30:00Z'));
  assert.equal(repeated.checked, 0);
  assert.equal(pushCalls.length, 2);
});

test('push subscriptions are stored and test notifications use them', async () => {
  const { client, loginAs, store, pushCalls } = await makeSetup();
  const api = client();
  await loginAs(api, 'admin@example.com');

  const config = await api.request('/api/push/config');
  assert.equal(config.response.status, 200);
  assert.equal(config.data.publicKey, 'test-public-key');

  const subscribe = await api.request('/api/push/subscribe', {
    method: 'POST',
    body: {
      subscription: {
        endpoint: 'https://push.example.org/subscription/1',
        keys: { p256dh: 'key', auth: 'secret' },
      },
    },
  });
  assert.equal(subscribe.response.status, 200);
  assert.equal(store.listPushSubscriptions().length, 1);

  const testPush = await api.request('/api/push/test', { method: 'POST' });
  assert.equal(testPush.response.status, 200);
  assert.equal(testPush.data.sent, 1);
  assert.equal(pushCalls.length, 1);

  const unsubscribe = await api.request('/api/push/unsubscribe', {
    method: 'POST',
    body: { endpoint: 'https://push.example.org/subscription/1' },
  });
  assert.equal(unsubscribe.response.status, 200);
  assert.equal(store.listPushSubscriptions().length, 0);
});

test('notification troubleshooting is a section on the settings page', async () => {
  const { client, loginAs } = await makeSetup();

  const anonymous = client();
  const blocked = await anonymous.request('/einstellungen');
  assert.equal(blocked.response.status, 302);
  assert.equal(blocked.response.headers.get('location'), '/login');

  const api = client();
  await loginAs(api, 'admin@example.com');

  const redirect = await api.request('/benachrichtigungen');
  assert.equal(redirect.response.status, 302);
  assert.equal(redirect.response.headers.get('location'), '/einstellungen#mitteilungen');

  const page = await api.request('/einstellungen');
  assert.equal(page.response.status, 200);
  assert.match(page.data, /id="mitteilungen"/);
  assert.match(page.data, /id="status-card"/);
  assert.match(page.data, /id="btn-enable"/);
  assert.match(page.data, /id="btn-test"/);
  assert.match(page.data, /\/push-client\.js/);
  assert.match(page.data, /\/notifications\.js/);
  assert.doesNotMatch(page.data, /href="\/benachrichtigungen"/);
});

test('push status reports server-side subscriptions without exposing endpoints', async () => {
  const { client, loginAs } = await makeSetup();

  const anonymous = client();
  const unauthorized = await anonymous.request('/api/push/status');
  assert.equal(unauthorized.response.status, 401);

  const api = client();
  await loginAs(api, 'admin@example.com');

  const empty = await api.request('/api/push/status');
  assert.equal(empty.response.status, 200);
  assert.equal(empty.data.subscriptionCount, 0);
  assert.deepEqual(empty.data.devices, []);
  assert.equal(empty.data.reminderHour, 8);
  assert.equal(empty.data.timezone, 'Europe/Berlin');

  await api.request('/api/push/subscribe', {
    method: 'POST',
    body: {
      subscription: {
        endpoint: 'https://push.example.org/subscription/secret-token',
        keys: { p256dh: 'key', auth: 'secret' },
      },
    },
  });

  const filled = await api.request('/api/push/status');
  assert.equal(filled.data.subscriptionCount, 1);
  assert.equal(filled.data.devices.length, 1);
  assert.equal(filled.data.devices[0].endpointHost, 'push.example.org');
  assert.equal(JSON.stringify(filled.data).includes('secret-token'), false);
});

test('users can configure an individual reminder time on the settings page', async () => {
  const { client, loginAs, store } = await makeSetup();
  const api = client();
  await loginAs(api, 'admin@example.com');

  const page = await api.request('/einstellungen');
  assert.equal(page.response.status, 200);
  assert.match(page.data, /id="reminder-form"/);
  assert.match(page.data, /id="session-list"/);
  assert.match(page.data, /\/settings\.js/);

  const initial = await api.request('/api/settings');
  assert.equal(initial.response.status, 200);
  assert.equal(initial.data.reminderTime, '08:00');
  assert.equal(initial.data.defaultReminderTime, '08:00');
  assert.equal(initial.data.customReminderTime, false);

  const invalid = await api.request('/api/settings', {
    method: 'PATCH',
    body: { reminder_time: '25:00' },
  });
  assert.equal(invalid.response.status, 400);

  const saved = await api.request('/api/settings', {
    method: 'PATCH',
    body: { reminder_time: '07:30' },
  });
  assert.equal(saved.response.status, 200);
  assert.equal(saved.data.reminderTime, '07:30');
  assert.equal(saved.data.customReminderTime, true);
  assert.equal(store.getUserSettings('admin@example.com').reminder_minute, 30);

  const pushStatus = await api.request('/api/push/status');
  assert.equal(pushStatus.data.reminderHour, 7);
  assert.equal(pushStatus.data.reminderMinute, 30);
  assert.equal(pushStatus.data.reminderTime, '07:30');

  const reset = await api.request('/api/settings', {
    method: 'PATCH',
    body: { reminder_time: null },
  });
  assert.equal(reset.response.status, 200);
  assert.equal(reset.data.reminderTime, '08:00');
  assert.equal(reset.data.customReminderTime, false);
});

test('sessions last a year, are listed, and can be revoked by their owner', async () => {
  const { client, loginAs, store } = await makeSetup();
  const first = client();
  await loginAs(first, 'admin@example.com');

  const listed = await first.request('/api/sessions');
  assert.equal(listed.response.status, 200);
  assert.equal(listed.data.sessions.length, 1);
  const firstSession = listed.data.sessions[0];
  assert.equal(firstSession.id, listed.data.currentSessionId);

  const token = store.getLoginTokenById(firstSession.id);
  const days = (Date.parse(token.expires_at) - Date.parse(token.authorized_at)) / 86_400_000;
  assert.ok(days > 364 && days <= 366, `expected a one-year session, got ${days} days`);

  const second = client();
  await loginAs(second, 'admin@example.com');

  const both = await first.request('/api/sessions');
  assert.equal(both.data.sessions.length, 2);
  const other = both.data.sessions.find((session) => session.id !== both.data.currentSessionId);

  const removedOther = await first.request(`/api/sessions/${other.id}`, { method: 'DELETE' });
  assert.equal(removedOther.response.status, 200);
  assert.equal(removedOther.data.current, false);
  const secondAfter = await second.request('/api/session');
  assert.equal(secondAfter.response.status, 401);

  const removedSelf = await first.request(`/api/sessions/${firstSession.id}`, { method: 'DELETE' });
  assert.equal(removedSelf.response.status, 200);
  assert.equal(removedSelf.data.current, true);
  const firstAfter = await first.request('/api/session');
  assert.equal(firstAfter.response.status, 401);
});

test('admins can list sessions and pending requests, then approve or remove them', async () => {
  const { client, loginAs } = await makeSetup();
  const admin = client();
  await loginAs(admin, 'admin@example.com');

  await admin.request('/api/admin/users', {
    method: 'POST',
    body: { email: 'member@example.org' },
  });

  const member = client();
  const request = await member.request('/api/auth/request', {
    method: 'POST',
    body: { email: 'member@example.org' },
  });
  assert.equal(request.response.status, 200);

  const page = await admin.request('/admin/sessions');
  assert.equal(page.response.status, 200);
  assert.match(page.data, /id="pending-list"/);
  assert.match(page.data, /id="session-list"/);
  assert.match(page.data, /\/admin-sessions\.js/);

  const before = await admin.request('/api/admin/sessions');
  assert.equal(before.response.status, 200);
  assert.equal(before.data.pending.length, 1);
  assert.equal(before.data.sessions.length, 1);
  assert.equal(before.data.pending[0].email, 'member@example.org');
  assert.equal(before.data.pending[0].registration, false);
  const pendingId = before.data.pending[0].tokenIds[0];

  const stillPending = await member.request('/api/session');
  assert.equal(stillPending.response.status, 401);

  const approved = await admin.request(`/api/admin/sessions/${pendingId}/approve`, {
    method: 'POST',
  });
  assert.equal(approved.response.status, 200);

  const memberSession = await member.request('/api/session');
  assert.equal(memberSession.response.status, 200);
  assert.equal(memberSession.data.email, 'member@example.org');

  const afterApprove = await admin.request('/api/admin/sessions');
  assert.equal(afterApprove.data.pending.length, 0);
  assert.equal(afterApprove.data.sessions.length, 2);

  const forbidden = await member.request('/api/admin/sessions');
  assert.equal(forbidden.response.status, 403);

  const memberToken = afterApprove.data.sessions.find(
    (session) => session.email === 'member@example.org',
  );
  const adminToken = afterApprove.data.sessions.find(
    (session) => session.email === 'admin@example.com',
  );

  const forbiddenDelete = await member.request(`/api/admin/sessions/${adminToken.id}`, {
    method: 'DELETE',
  });
  assert.equal(forbiddenDelete.response.status, 403);

  const removed = await admin.request(`/api/admin/sessions/${memberToken.id}`, {
    method: 'DELETE',
  });
  assert.equal(removed.response.status, 200);
  assert.equal(removed.data.current, false);
  const memberAfter = await member.request('/api/session');
  assert.equal(memberAfter.response.status, 401);

  const secondMember = client();
  await secondMember.request('/api/auth/request', {
    method: 'POST',
    body: { email: 'member@example.org' },
  });
  const pendingAgain = await admin.request('/api/admin/sessions');
  assert.equal(pendingAgain.data.pending.length, 1);
  const discarded = await admin.request(
    `/api/admin/sessions/${pendingAgain.data.pending[0].tokenIds[0]}`,
    {
      method: 'DELETE',
    },
  );
  assert.equal(discarded.response.status, 200);
  const discardedStatus = await secondMember.request('/api/auth/status');
  assert.equal(discardedStatus.data.status, 'none');
});

test('health reports mail configuration and SMTP_PASS_B64 decodes', async () => {
  const { client } = await makeSetup();
  const health = await client().request('/healthz');
  assert.equal(health.response.status, 200);
  assert.equal(health.data.ok, true);
  assert.equal(health.data.mail, false);
  assert.equal(health.data.revision, null);

  const config = buildConfig({
    NODE_ENV: 'test',
    SMTP_PASS_B64: Buffer.from('p@ss word').toString('base64'),
  });
  assert.equal(config.mail.pass, 'p@ss word');
});

test('mutating requests with a foreign origin are rejected', async () => {
  const { client, loginAs } = await makeSetup();
  const api = client();
  await loginAs(api, 'admin@example.com');

  const rejected = await api.request('/api/shopping', {
    method: 'POST',
    body: { name: 'Test' },
    headers: { origin: 'https://evil.example.org' },
  });
  assert.equal(rejected.response.status, 403);
});

test('assistant applies breakfast suggestions from purchase history directly', async () => {
  const { store, client, loginAs } = await makeSetup();
  const api = client();
  await loginAs(api, 'admin@example.com');
  store.setUserName('admin@example.com', 'jens');

  let day = 1;
  for (const [name, times] of [
    ['Hafermilch', 3],
    ['Brot', 2],
    ['Spülmittel', 2],
    ['Eier', 1],
  ]) {
    for (let index = 0; index < times; index += 1) {
      const { entry } = store.addShoppingEntry({
        name,
        email: 'admin@example.com',
      });
      store.updateShoppingEntry({
        id: entry.id,
        checked: true,
        email: 'admin@example.com',
      });
      store.completeShopping({
        purchasedOn: `2026-11-${String(day).padStart(2, '0')}`,
        market: 'Rewe',
        totalPriceCents: null,
        email: 'admin@example.com',
      });
      day += 1;
    }
  }

  const response = await api.request('/api/assistant', {
    method: 'POST',
    body: { text: 'Unser übliches Frühstück' },
  });
  assert.equal(response.response.status, 200);
  assert.equal(response.data.proposal.provider, 'mock');

  const names = response.data.proposal.shopping.map((item) => item.name);
  assert.ok(names.includes('Hafermilch'));
  assert.ok(names.includes('Brot'));
  assert.ok(names.includes('Eier'));
  assert.ok(!names.includes('Spülmittel'));

  const active = store
    .listShoppingEntries()
    .filter((entry) => entry.type === 'item')
    .map((entry) => entry.name);
  assert.ok(active.includes('Hafermilch'));
  assert.ok(active.includes('Brot'));
  assert.ok(active.includes('Eier'));
  assert.ok(!active.includes('Spülmittel'));

  const changes = await api.request('/api/changes');
  assert.equal(changes.data.changes.length, 1);
  assert.equal(changes.data.changes[0].source, 'ai');
  assert.equal(changes.data.changes[0].actorName, 'jens');
});

test('assistant endpoints require authorization', async () => {
  const { client } = await makeSetup();
  const response = await client().request('/api/assistant', {
    method: 'POST',
    body: { text: 'Frühstück' },
  });
  assert.equal(response.response.status, 401);
});

test('assistant can be disabled while the add composer remains', async () => {
  const { client, loginAs } = await makeSetup({ ASSISTANT_PROVIDER: 'none' });
  const api = client();
  await loginAs(api, 'admin@example.com');

  const response = await api.request('/api/assistant', {
    method: 'POST',
    body: { text: 'Frühstück' },
  });
  assert.equal(response.response.status, 503);

  const page = await api.request('/einkauf');
  assert.equal(page.response.status, 200);
  assert.ok(page.data.includes('composer-form'));
  assert.ok(page.data.includes('composer-add'));
  assert.ok(!page.data.includes('composer-ask'));
  assert.ok(!page.data.includes('assistant-proposal'));
});
