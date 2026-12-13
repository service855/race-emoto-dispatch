import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  loadConfig,
  shopifyAuthMode,
  shopifyConfigured,
  shopifyStartupLabel,
} from '../src/config.js';
import { goLiveStatus } from '../src/go-live.js';
import { createShopifyClient } from '../src/shopify.js';
import { createApp } from '../src/server.js';

const CLIENT_ID = 'rem-client-id';
const CLIENT_SECRET = 'rem-client-secret-do-not-leak';
const ACCESS_TOKEN = 'shpat_do_not_leak';
const SKEW_MS = 5 * 60 * 1000;
const EXPIRES_IN = 86399;

function clientConfig(extra = {}) {
  return {
    shop: 'https://khaxtt-hz.myshopify.com/',
    shopifyToken: '',
    shopifyClientId: CLIENT_ID,
    shopifyClientSecret: CLIENT_SECRET,
    shopifyApiVersion: '2025-01',
    ...extra,
  };
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function tokenPayload(accessToken = ACCESS_TOKEN, expiresIn = EXPIRES_IN) {
  return { access_token: accessToken, scope: 'read_orders,write_orders', expires_in: expiresIn };
}

function assertRedacted(value, secrets = [CLIENT_SECRET, ACCESS_TOKEN]) {
  const blob = [
    value && value.message,
    value && value.stack,
    String(value),
    (() => {
      try { return JSON.stringify(value); } catch { return ''; }
    })(),
  ].join('\n');
  for (const secret of secrets) {
    assert.equal(blob.includes(secret), false);
  }
  return blob;
}

function spyConsole() {
  const lines = [];
  const methods = ['log', 'info', 'warn', 'error', 'debug'];
  const saved = {};
  for (const method of methods) {
    saved[method] = console[method];
    console[method] = (...args) => {
      lines.push(args.map((arg) => {
        if (typeof arg === 'string') return arg;
        try { return JSON.stringify(arg); } catch { return String(arg); }
      }).join(' '));
    };
  }
  return {
    lines,
    restore() {
      for (const method of methods) console[method] = saved[method];
    },
  };
}

function appOptions(dir, extra = {}) {
  return {
    databasePath: join(dir, 'dispatch.sqlite'),
    dataDir: dir,
    teamPassword: 'racepack',
    managerPin: '2468',
    sessionSecret: `test-secret-${dir}`,
    enableFulfillment: false,
    returnAddress: '',
    senderName: 'Race E-Moto',
    shop: 'khaxtt-hz.myshopify.com',
    shopifyToken: '',
    shopifyClientId: '',
    shopifyClientSecret: '',
    ...extra,
  };
}

async function listen(app) {
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}

function cookieFrom(response) {
  const list = typeof response.headers.getSetCookie === 'function'
    ? response.headers.getSetCookie()
    : [response.headers.get('set-cookie')];
  return list[0].split(';')[0];
}

async function withEnv(vars, fn) {
  const saved = new Map();
  for (const key of Object.keys(vars)) saved.set(key, process.env[key]);
  for (const [key, value] of Object.entries(vars)) {
    if (value == null) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    return await fn();
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

describe('Shopify client credentials', { concurrency: false }, () => {
  test('exchanges client_credentials and sends only the access token to the Admin API', async () => {
    const requests = [];
    const fetchImpl = async (url, options = {}) => {
      requests.push({
        url: String(url),
        method: options.method || 'GET',
        headers: { ...(options.headers || {}) },
        body: typeof options.body === 'string' ? options.body : '',
      });
      if (String(url).includes('/admin/oauth/access_token')) return jsonResponse(tokenPayload());
      return jsonResponse({ orders: [{ id: 11, name: '#11', line_items: [] }] });
    };
    const logs = spyConsole();
    try {
      const client = createShopifyClient(clientConfig(), fetchImpl);
      const orders = await client.listUnfulfilled();
      assert.equal(orders.length, 1);
      assert.equal(orders[0].name, '#11');
    } finally {
      logs.restore();
    }

    assert.equal(requests.length, 2);
    const tokenRequest = requests[0];
    assert.equal(tokenRequest.method, 'POST');
    assert.equal(tokenRequest.url, 'https://khaxtt-hz.myshopify.com/admin/oauth/access_token');
    assert.equal(tokenRequest.headers['Content-Type'], 'application/x-www-form-urlencoded');
    const params = new URLSearchParams(tokenRequest.body);
    assert.equal(params.get('grant_type'), 'client_credentials');
    assert.equal(params.get('client_id'), CLIENT_ID);
    assert.equal(params.get('client_secret'), CLIENT_SECRET);

    const admin = requests[1];
    assert.equal(admin.method, 'GET');
    assert.equal(
      admin.url,
      'https://khaxtt-hz.myshopify.com/admin/api/2025-01/orders.json?status=open&fulfillment_status=unfulfilled&limit=50',
    );
    assert.equal(admin.headers['X-Shopify-Access-Token'], ACCESS_TOKEN);
    assert.equal(admin.url.includes(CLIENT_SECRET), false);
    assert.equal(admin.url.includes(ACCESS_TOKEN), false);
    assert.equal(JSON.stringify(admin.headers).includes(CLIENT_SECRET), false);
    assert.equal(logs.lines.join('\n').includes(CLIENT_SECRET), false);
    assert.equal(logs.lines.join('\n').includes(ACCESS_TOKEN), false);
  });

  test('caches the access token until it is within 5 minutes of expiry', async () => {
    let clock = 1_000_000;
    let tokenCalls = 0;
    const fetchImpl = async (url) => {
      if (String(url).includes('/admin/oauth/access_token')) {
        tokenCalls += 1;
        return jsonResponse(tokenPayload(ACCESS_TOKEN, EXPIRES_IN));
      }
      return jsonResponse({ orders: [] });
    };
    const client = createShopifyClient(clientConfig(), fetchImpl, { now: () => clock });
    await client.listUnfulfilled();
    await client.listUnfulfilled();
    clock += 12 * 60 * 60 * 1000;
    await client.listUnfulfilled();
    assert.equal(tokenCalls, 1);

    const expiresAt = 1_000_000 + EXPIRES_IN * 1000;
    clock = expiresAt - SKEW_MS - 1;
    await client.listUnfulfilled();
    assert.equal(tokenCalls, 1);

    clock = expiresAt - SKEW_MS;
    await client.listUnfulfilled();
    assert.equal(tokenCalls, 2);
  });

  test('deduplicates concurrent refreshes, including one triggered near expiry', async () => {
    let clock = 0;
    let tokenCalls = 0;
    let tokenGate = null;
    const fetchImpl = async (url) => {
      if (String(url).includes('/admin/oauth/access_token')) {
        tokenCalls += 1;
        if (tokenGate) await tokenGate;
        return jsonResponse(tokenPayload(`shpat_token_${tokenCalls}`, EXPIRES_IN));
      }
      return jsonResponse({ orders: [] });
    };
    const client = createShopifyClient(clientConfig(), fetchImpl, { now: () => clock });

    let release;
    tokenGate = new Promise((resolve) => { release = resolve; });
    const firstWave = Promise.all(Array.from({ length: 8 }, () => client.listUnfulfilled()));
    assert.equal(tokenCalls, 1);
    release();
    await firstWave;
    assert.equal(tokenCalls, 1);

    clock = EXPIRES_IN * 1000 - SKEW_MS;
    let releaseRefresh;
    tokenGate = new Promise((resolve) => { releaseRefresh = resolve; });
    const refreshWave = Promise.all([client.listUnfulfilled(), client.listUnfulfilled()]);
    assert.equal(tokenCalls, 2);
    releaseRefresh();
    await refreshWave;
    assert.equal(tokenCalls, 2);

    await client.listUnfulfilled();
    assert.equal(tokenCalls, 2);
  });

  test('drops a cached client-credentials token after 401 and retries once', async () => {
    const issued = ['shpat_old_do_not_leak', 'shpat_new_do_not_leak'];
    let tokenCalls = 0;
    let adminCalls = 0;
    const used = [];
    const bodies = [];
    const fetchImpl = async (url, options = {}) => {
      if (String(url).includes('/admin/oauth/access_token')) {
        const accessToken = issued[tokenCalls] || 'shpat_extra_do_not_leak';
        tokenCalls += 1;
        return jsonResponse(tokenPayload(accessToken));
      }
      adminCalls += 1;
      used.push(options.headers['X-Shopify-Access-Token']);
      bodies.push(options.body);
      if (adminCalls === 1) {
        return jsonResponse({
          errors: 'Unauthorized',
          access_token: options.headers['X-Shopify-Access-Token'],
          client_secret: CLIENT_SECRET,
        }, 401);
      }
      return jsonResponse({ fulfillment: { id: 44, status: 'success' } });
    };
    const client = createShopifyClient(clientConfig(), fetchImpl);
    const payload = { fulfillment: { notify_customer: true } };
    const logs = spyConsole();
    let result;
    try {
      result = await client.createFulfillment(payload);
      await client.listUnfulfilled();
    } finally {
      logs.restore();
    }
    assert.equal(result.fulfillment.id, 44);
    assert.deepEqual(used.slice(0, 2), issued);
    assert.deepEqual(bodies.slice(0, 2), [JSON.stringify(payload), JSON.stringify(payload)]);
    assert.equal(tokenCalls, 2);
    assert.equal(adminCalls, 3);
    assert.equal(used[2], issued[1]);
    const blob = logs.lines.join('\n');
    assert.equal(blob.includes(CLIENT_SECRET), false);
    assert.equal(blob.includes(issued[0]), false);
    assert.equal(blob.includes(issued[1]), false);
  });

  test('does not retry a second 401 or a static admin token', async () => {
    let tokenCalls = 0;
    let adminCalls = 0;
    const fetchImpl = async (url, options = {}) => {
      if (String(url).includes('/admin/oauth/access_token')) {
        tokenCalls += 1;
        return jsonResponse(tokenPayload(`shpat_try_${tokenCalls}`));
      }
      adminCalls += 1;
      return jsonResponse({
        errors: 'Unauthorized',
        access_token: options.headers?.['X-Shopify-Access-Token'] || ACCESS_TOKEN,
        client_secret: CLIENT_SECRET,
      }, 401);
    };

    const client = createShopifyClient(clientConfig(), fetchImpl);
    const logs = spyConsole();
    try {
      await assert.rejects(client.listUnfulfilled(), (err) => {
        assert.equal(err.message, 'Shopify request failed (401).');
        assertRedacted(err, [CLIENT_SECRET, 'shpat_try_1', 'shpat_try_2', ACCESS_TOKEN]);
        return true;
      });
    } finally {
      logs.restore();
    }
    assert.equal(tokenCalls, 2);
    assert.equal(adminCalls, 2);
    assert.equal(logs.lines.join('\n').includes(CLIENT_SECRET), false);

    const staticToken = 'shpat_static_do_not_leak';
    tokenCalls = 0;
    adminCalls = 0;
    const seen = [];
    const staticFetch = async (url, options = {}) => {
      if (String(url).includes('/admin/oauth/access_token')) {
        tokenCalls += 1;
        return jsonResponse(tokenPayload());
      }
      adminCalls += 1;
      seen.push(options.headers['X-Shopify-Access-Token']);
      return jsonResponse({ errors: 'Unauthorized', access_token: staticToken, client_secret: CLIENT_SECRET }, 401);
    };
    const staticClient = createShopifyClient(clientConfig({
      shopifyToken: staticToken,
      shopifyClientId: CLIENT_ID,
      shopifyClientSecret: CLIENT_SECRET,
    }), staticFetch);
    await assert.rejects(staticClient.listUnfulfilled(), (err) => {
      assert.equal(err.message, 'Shopify request failed (401).');
      assertRedacted(err, [CLIENT_SECRET, staticToken, ACCESS_TOKEN]);
      return true;
    });
    assert.equal(tokenCalls, 0);
    assert.equal(adminCalls, 1);
    assert.deepEqual(seen, [staticToken]);
  });

  test('redacts the client secret and access token from token and network failures', async () => {
    const cases = [
      {
        name: 'token endpoint status',
        fetchImpl: async () => jsonResponse({
          error: 'invalid_client',
          client_secret: CLIENT_SECRET,
          access_token: ACCESS_TOKEN,
        }, 401),
        message: 'Shopify token request failed (401).',
      },
      {
        name: 'token endpoint body without expiry',
        fetchImpl: async () => jsonResponse({
          access_token: ACCESS_TOKEN,
          scope: 'read_orders',
          client_secret: CLIENT_SECRET,
        }),
        message: 'Shopify token request failed (200).',
      },
      {
        name: 'token endpoint throw',
        fetchImpl: async () => {
          throw new Error(`connect failed ${CLIENT_SECRET} ${ACCESS_TOKEN}`);
        },
        message: 'Shopify token request failed.',
      },
      {
        name: 'admin failure after a token',
        fetchImpl: async (url) => {
          if (String(url).includes('/admin/oauth/access_token')) return jsonResponse(tokenPayload());
          return new Response(`nope ${CLIENT_SECRET} ${ACCESS_TOKEN}`, { status: 500 });
        },
        message: 'Shopify request failed (500).',
      },
      {
        name: 'admin transport throw',
        fetchImpl: async (url) => {
          if (String(url).includes('/admin/oauth/access_token')) return jsonResponse(tokenPayload());
          throw new Error(`socket hang up ${CLIENT_SECRET} ${ACCESS_TOKEN}`);
        },
        message: 'Shopify request failed.',
      },
    ];

    for (const item of cases) {
      const client = createShopifyClient(clientConfig(), item.fetchImpl);
      const logs = spyConsole();
      try {
        await assert.rejects(client.listUnfulfilled(), (err) => {
          assert.equal(err.message, item.message, item.name);
          assertRedacted(err);
          return true;
        }, item.name);
      } finally {
        logs.restore();
      }
      const blob = logs.lines.join('\n');
      assert.equal(blob.includes(CLIENT_SECRET), false, item.name);
      assert.equal(blob.includes(ACCESS_TOKEN), false, item.name);
    }
  });

  test('does not cache a failed token exchange', async () => {
    let fail = true;
    let tokenCalls = 0;
    const fetchImpl = async (url) => {
      if (String(url).includes('/admin/oauth/access_token')) {
        tokenCalls += 1;
        if (fail) {
          return jsonResponse({ error: 'invalid_client', client_secret: CLIENT_SECRET }, 400);
        }
        return jsonResponse(tokenPayload());
      }
      return jsonResponse({ orders: [] });
    };
    const client = createShopifyClient(clientConfig(), fetchImpl);
    await assert.rejects(client.listUnfulfilled(), (err) => {
      assert.equal(err.message, 'Shopify token request failed (400).');
      assertRedacted(err);
      return true;
    });
    fail = false;
    await client.listUnfulfilled();
    await client.listUnfulfilled();
    assert.equal(tokenCalls, 2);
  });

  test('static token wins over client credentials in config, status, and startup label', () => {
    const secret = CLIENT_SECRET;
    const config = loadConfig({
      SHOPIFY_SHOP: 'https://khaxtt-hz.myshopify.com/admin',
      SHOPIFY_ADMIN_TOKEN: ' shpat_static ',
      SHOPIFY_CLIENT_ID: ' cid ',
      SHOPIFY_CLIENT_SECRET: ` ${secret} `,
    });
    assert.equal(config.shop, 'khaxtt-hz.myshopify.com');
    assert.equal(config.shopifyToken, 'shpat_static');
    assert.equal(config.shopifyClientId, 'cid');
    assert.equal(config.shopifyClientSecret, secret);
    assert.equal(shopifyAuthMode(config), 'static');
    assert.equal(shopifyConfigured(config), true);
    assert.equal(shopifyStartupLabel(config), 'Shopify orders (admin token)');

    const credentialsOnly = loadConfig({
      SHOPIFY_SHOP: 'khaxtt-hz.myshopify.com',
      SHOPIFY_ADMIN_TOKEN: '   ',
      SHOPIFY_CLIENT_ID: 'cid',
      SHOPIFY_CLIENT_SECRET: secret,
    });
    assert.equal(credentialsOnly.shopifyToken, '');
    assert.equal(shopifyAuthMode(credentialsOnly), 'client_credentials');
    assert.equal(shopifyStartupLabel(credentialsOnly), 'Shopify orders (client credentials)');

    const incomplete = loadConfig({
      SHOPIFY_SHOP: 'khaxtt-hz.myshopify.com',
      SHOPIFY_CLIENT_ID: 'cid',
    });
    assert.equal(shopifyAuthMode(incomplete), 'none');
    assert.equal(shopifyConfigured({ shop: '', shopifyToken: 'shpat_static' }), false);
    assert.equal(shopifyStartupLabel({}), 'demo orders');

    const live = goLiveStatus(credentialsOnly);
    assert.equal(live.shopify.connected, true);
    assert.equal(live.shopify.mode, 'live');
    assert.equal(live.shopify.auth_mode, 'client_credentials');
    assert.equal(live.shopify.shop, 'khaxtt-hz.myshopify.com');
    assertRedacted(live, [secret, 'shpat_static', 'cid']);

    const staticStatus = goLiveStatus(config);
    assert.equal(staticStatus.shopify.auth_mode, 'static');
    assert.equal(staticStatus.shopify.mode, 'live');
    assertRedacted(staticStatus, [secret, 'shpat_static']);

    const demo = goLiveStatus(loadConfig({}));
    assert.equal(demo.shopify.connected, false);
    assert.equal(demo.shopify.mode, 'demo');
    assert.equal(demo.shopify.auth_mode, 'none');
  });

  test('startup sync and go-live follow the active auth mode', async () => {
    const secret = CLIENT_SECRET;
    const dir = await mkdtemp(join(tmpdir(), 'rem-shopify-auth-'));
    let listed = 0;
    const app = await createApp(appOptions(dir, {
      shopifyToken: '',
      shopifyClientId: CLIENT_ID,
      shopifyClientSecret: secret,
      shopifyClient: {
        async listUnfulfilled() {
          listed += 1;
          return [{
            id: '9001',
            name: '#9001',
            customerName: 'Jamie N.',
            createdAt: '2026-12-11T00:00:00Z',
            lines: [],
            shipping: {},
          }];
        },
      },
    }));
    const started = await listen(app);
    try {
      assert.equal(listed, 1);
      const signedIn = await fetch(`${started.base}/api/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ name: 'Lincoln', password: 'racepack', role: 'manager', pin: '2468' }),
      });
      const cookie = cookieFrom(signedIn);
      const live = await fetch(`${started.base}/api/go-live`, { headers: { cookie, accept: 'application/json' } });
      const body = await live.json();
      assert.equal(body.go_live.shopify.connected, true);
      assert.equal(body.go_live.shopify.mode, 'live');
      assert.equal(body.go_live.shopify.auth_mode, 'client_credentials');
      assertRedacted(body, [secret, CLIENT_ID]);

      const settings = await fetch(`${started.base}/api/settings`, { headers: { cookie, accept: 'application/json' } });
      const settingsBody = await settings.json();
      assert.equal(settingsBody.settings.shop_connected, true);
      assert.equal(settingsBody.settings.mode, 'shopify');
      const connection = settingsBody.settings.go_live.items.find((item) => item.label === 'Shopify connection');
      assert.equal(connection.ok, true);
      assert.equal(connection.detail, 'Dev Dashboard client credentials. Live orders.');
      assertRedacted(settingsBody, [secret]);

      const packer = await fetch(`${started.base}/api/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ name: 'Alex', password: 'racepack', role: 'packer' }),
      });
      const pack = await (await fetch(`${started.base}/pack`, { headers: { cookie: cookieFrom(packer) } })).text();
      assert.match(pack, /Live unfulfilled orders from Shopify/);
      assert.equal(pack.includes('Demo catalogue'), false);
      assert.equal(pack.includes(secret), false);

      const page = await (await fetch(`${started.base}/dispatch/settings`, { headers: { cookie } })).text();
      assert.match(page, /Dev Dashboard client credentials/);
      assert.equal(page.includes(secret), false);
      assert.equal(page.includes('Demo catalogue'), false);
    } finally {
      await new Promise((resolve) => started.server.close(resolve));
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('a static token still syncs when client credentials are also present', async () => {
    const staticToken = 'shpat_static_do_not_leak';
    const dir = await mkdtemp(join(tmpdir(), 'rem-shopify-static-'));
    let listed = 0;
    const app = await createApp(appOptions(dir, {
      shopifyToken: staticToken,
      shopifyClientId: CLIENT_ID,
      shopifyClientSecret: CLIENT_SECRET,
      shopifyClient: {
        async listUnfulfilled() {
          listed += 1;
          return [];
        },
      },
    }));
    const started = await listen(app);
    try {
      assert.equal(listed, 1);
      const signedIn = await fetch(`${started.base}/api/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ name: 'Lincoln', password: 'racepack', role: 'manager', pin: '2468' }),
      });
      const body = await (await fetch(`${started.base}/api/go-live`, {
        headers: { cookie: cookieFrom(signedIn), accept: 'application/json' },
      })).json();
      assert.equal(body.go_live.shopify.auth_mode, 'static');
      assert.equal(body.go_live.shopify.connected, true);
      assert.equal(body.go_live.shopify.mode, 'live');
      assertRedacted(body, [staticToken, CLIENT_SECRET]);
      const page = await (await fetch(`${started.base}/dispatch/settings`, {
        headers: { cookie: cookieFrom(signedIn) },
      })).text();
      assert.match(page, /Admin token is set/);
      assert.equal(page.includes(staticToken), false);
      assert.equal(page.includes(CLIENT_SECRET), false);
    } finally {
      await new Promise((resolve) => started.server.close(resolve));
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('client id without a secret stays on the demo catalogue', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'rem-shopify-partial-'));
    let listed = 0;
    const app = await createApp(appOptions(dir, {
      shopifyClientId: CLIENT_ID,
      shopifyClientSecret: '',
      shopifyClient: {
        async listUnfulfilled() {
          listed += 1;
          return [];
        },
      },
    }));
    const started = await listen(app);
    try {
      assert.equal(listed, 0);
      const signedIn = await fetch(`${started.base}/api/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ name: 'Alex', password: 'racepack', role: 'packer' }),
      });
      const pack = await (await fetch(`${started.base}/pack`, { headers: { cookie: cookieFrom(signedIn) } })).text();
      assert.match(pack, /Demo catalogue/);
      assert.match(pack, /Dev Dashboard client credentials are connected/);
    } finally {
      await new Promise((resolve) => started.server.close(resolve));
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('explicit empty overrides keep demo mode when ambient Shopify env vars are set', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'rem-shopify-ambient-'));
    await withEnv({
      SHOPIFY_ADMIN_TOKEN: 'shpat_ambient_do_not_leak',
      SHOPIFY_CLIENT_ID: CLIENT_ID,
      SHOPIFY_CLIENT_SECRET: CLIENT_SECRET,
      SHOPIFY_SHOP: 'khaxtt-hz.myshopify.com',
    }, async () => {
      const fromEnv = loadConfig();
      assert.equal(shopifyAuthMode(fromEnv), 'static');
      assert.equal(shopifyStartupLabel(fromEnv), 'Shopify orders (admin token)');

      let listed = 0;
      const app = await createApp(appOptions(dir, {
        shopifyToken: '',
        shopifyClientId: '',
        shopifyClientSecret: '',
        shopifyClient: {
          async listUnfulfilled() {
            listed += 1;
            return [];
          },
        },
      }));
      const started = await listen(app);
      try {
        assert.equal(listed, 0);
        const signedIn = await fetch(`${started.base}/api/login`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify({ name: 'Lincoln', password: 'racepack', role: 'manager', pin: '2468' }),
        });
        const body = await (await fetch(`${started.base}/api/go-live`, {
          headers: { cookie: cookieFrom(signedIn), accept: 'application/json' },
        })).json();
        assert.equal(body.go_live.shopify.connected, false);
        assert.equal(body.go_live.shopify.mode, 'demo');
        assert.equal(body.go_live.shopify.auth_mode, 'none');
        assertRedacted(body, [CLIENT_SECRET, 'shpat_ambient_do_not_leak']);
      } finally {
        await new Promise((resolve) => started.server.close(resolve));
      }
    });
    await rm(dir, { recursive: true, force: true });
  });

  test('ambient client credentials connect when no static token is set', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'rem-shopify-env-cc-'));
    await withEnv({
      SHOPIFY_ADMIN_TOKEN: null,
      SHOPIFY_CLIENT_ID: CLIENT_ID,
      SHOPIFY_CLIENT_SECRET: CLIENT_SECRET,
      SHOPIFY_SHOP: 'khaxtt-hz.myshopify.com',
    }, async () => {
      assert.equal(shopifyAuthMode(loadConfig()), 'client_credentials');
      const options = appOptions(dir, {
        shopifyClient: {
          async listUnfulfilled() {
            return [];
          },
        },
      });
      delete options.shopifyToken;
      delete options.shopifyClientId;
      delete options.shopifyClientSecret;
      const app = await createApp(options);
      const started = await listen(app);
      try {
        const signedIn = await fetch(`${started.base}/api/login`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify({ name: 'Lincoln', password: 'racepack', role: 'manager', pin: '2468' }),
        });
        const body = await (await fetch(`${started.base}/api/go-live`, {
          headers: { cookie: cookieFrom(signedIn), accept: 'application/json' },
        })).json();
        assert.equal(body.go_live.shopify.connected, true);
        assert.equal(body.go_live.shopify.auth_mode, 'client_credentials');
        assertRedacted(body, [CLIENT_SECRET, CLIENT_ID]);
      } finally {
        await new Promise((resolve) => started.server.close(resolve));
      }
    });
    await rm(dir, { recursive: true, force: true });
  });
});
