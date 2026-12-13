import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/server.js';
import { buildMyPostCsv } from '../src/carriers.js';
import { redactShopifyOrder } from '../src/shopify.js';
import { renderLabels } from '../src/views.js';

// Ambient Shopify credentials must not flip this suite out of demo mode.
for (const key of ['SHOPIFY_ADMIN_TOKEN', 'SHOPIFY_CLIENT_ID', 'SHOPIFY_CLIENT_SECRET']) {
  delete process.env[key];
}

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

function multipart(file) {
  const boundary = '----remtest';
  const chunks = [
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="photo"; filename="${file.filename}"\r\nContent-Type: ${file.type}\r\n\r\n`,
    ),
    file.buffer,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ];
  return { body: Buffer.concat(chunks), type: `multipart/form-data; boundary=${boundary}` };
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
  assert.ok(list[0], 'expected a session cookie');
  assert.match(list[0], /HttpOnly/i);
  assert.doesNotMatch(list[0], /2468|racepack/);
  return list[0].split(';')[0];
}

async function login(base, body) {
  const response = await fetch(`${base}/api/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(body),
  });
  const json = await response.json();
  return { response, json };
}

describe('Race E-Moto dispatch', { concurrency: false }, () => {
  let base;
  let server;
  let dir;
  let packer;
  let manager;

  before(async () => {
    dir = await mkdtemp(join(tmpdir(), 'rem-dispatch-'));
    const app = await createApp({
      databasePath: join(dir, 'dispatch.sqlite'),
      dataDir: dir,
      teamPassword: 'racepack',
      managerPin: '2468',
      sessionSecret: 'test-secret',
      staffNames: ['Lincoln', 'Alex'],
      enableFulfillment: false,
      shopifyToken: '',
      shopifyClientId: '',
      shopifyClientSecret: '',
      returnAddress: '',
      senderName: 'Race E-Moto',
    });
    ({ server, base } = await listen(app));
    packer = cookieFrom((await login(base, { name: 'Alex', password: 'racepack', role: 'packer' })).response);
    const managerLogin = await login(base, { name: 'Lincoln', password: 'racepack', role: 'manager', pin: '2468' });
    assert.equal(managerLogin.response.status, 200);
    assert.equal(managerLogin.json.role, 'manager');
    assert.equal(JSON.stringify(managerLogin.json).includes('2468'), false);
    manager = cookieFrom(managerLogin.response);
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  test('blocks crawlers on every kind of response', async () => {
    const paths = ['/', '/health', '/robots.txt', '/sw.js', '/assets/app.css', '/no-such-page'];
    for (const path of paths) {
      const response = await fetch(`${base}${path}`, { redirect: 'manual' });
      assert.equal(response.headers.get('x-robots-tag'), 'noindex, nofollow', path);
    }
    const robots = await (await fetch(`${base}/robots.txt`)).text();
    assert.match(robots, /Disallow:\s*\//);
    const home = await (await fetch(`${base}/`)).text();
    assert.match(home, /name="robots" content="noindex, nofollow"/);
    assert.match(home, /Your name/);
    assert.match(home, /name="name"/);
    assert.equal(home.includes('value="Lincoln"'), false);
    assert.equal(home.includes('racepack'), false);
    assert.equal(home.includes('2468'), false);
    assert.equal(/Bonogin|Gold Coast|Burleigh/i.test(home), false);
  });

  test('team sign-in and manager PIN gate', async () => {
    const wrong = await login(base, { name: 'Alex', password: 'nope', role: 'packer' });
    assert.equal(wrong.response.status, 401);
    const blank = await login(base, { name: '   ', password: 'racepack', role: 'packer' });
    assert.equal(blank.response.status, 400);
    const tooLong = await login(base, { name: 'A'.repeat(61), password: 'racepack', role: 'packer' });
    assert.equal(tooLong.response.status, 400);
    const anyone = await login(base, { name: '  Sam Taylor  ', password: 'racepack', role: 'packer' });
    assert.equal(anyone.response.status, 200);
    assert.equal(anyone.json.name, 'Sam Taylor');

    const missingPin = await login(base, { name: 'Lincoln', password: 'racepack', role: 'manager' });
    assert.equal(missingPin.response.status, 403);
    assert.match(missingPin.json.error, /PIN/);
    assert.equal(JSON.stringify(missingPin.json).includes('2468'), false);

    const badPin = await login(base, { name: 'Lincoln', password: 'racepack', role: 'manager', pin: '0000' });
    assert.equal(badPin.response.status, 403);

    const dispatch = await fetch(`${base}/dispatch`, { headers: { cookie: packer }, redirect: 'manual' });
    assert.equal(dispatch.status, 403);
    assert.equal(dispatch.headers.get('x-robots-tag'), 'noindex, nofollow');

    const api = await fetch(`${base}/api/dispatch/orders`, { headers: { cookie: packer, accept: 'application/json' } });
    assert.equal(api.status, 403);

    const manifests = await fetch(`${base}/api/manifests`, {
      method: 'POST',
      headers: { cookie: packer, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ orderIds: ['demo-1845'] }),
    });
    assert.equal(manifests.status, 403);

    const board = await fetch(`${base}/dispatch`, { headers: { cookie: manager } });
    assert.equal(board.status, 200);
    const html = await board.text();
    assert.match(html, /Needs Attention/);
    assert.match(html, /name="robots" content="noindex, nofollow"/);
    assert.equal(/Bonogin|Gold Coast/i.test(html), false);
  });

  test('pick ticks persist across requests', async () => {
    const before = await fetch(`${base}/api/orders/demo-1842`, { headers: { cookie: packer, accept: 'application/json' } });
    const beforeBody = await before.json();
    const line = beforeBody.order.lines.find((item) => item.id === 'li-1842-1');
    assert.equal(line.picked, false);
    assert.match(line.title, /Sirris F43/);
    assert.equal(line.sku, 'SQ1541472');

    const picked = await fetch(`${base}/api/orders/demo-1842/lines/li-1842-1`, {
      method: 'POST',
      headers: { cookie: packer, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ picked: true }),
    });
    assert.equal(picked.status, 200);
    const again = await fetch(`${base}/api/orders/demo-1842`, { headers: { cookie: packer, accept: 'application/json' } });
    const againBody = await again.json();
    assert.equal(againBody.order.lines.find((item) => item.id === 'li-1842-1').picked, true);
    assert.equal(againBody.order.lines.find((item) => item.id === 'li-1842-1').picked_by, 'Alex');
    assert.equal(againBody.order.updated_by, 'Alex');
    assert.equal(againBody.order.lines.find((item) => item.id === 'li-1842-2').picked, false);
    assert.equal(againBody.order.state, 'picking');

    const cleared = await fetch(`${base}/api/orders/demo-1842/lines/li-1842-1`, {
      method: 'POST',
      headers: { cookie: packer, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ picked: false }),
    });
    assert.equal(cleared.status, 200);
    const after = await (await fetch(`${base}/api/orders/demo-1842`, { headers: { cookie: packer, accept: 'application/json' } })).json();
    assert.equal(after.order.lines.find((item) => item.id === 'li-1842-1').picked, false);
    assert.equal(JSON.stringify(after).includes('address'), false);
  });

  test('parcel photo upload accepts images and rejects other files', async () => {
    const badFile = multipart({ filename: 'note.txt', type: 'text/plain', buffer: Buffer.from('hello from a text file') });
    const bad = await fetch(`${base}/api/orders/demo-1848/photo`, {
      method: 'POST',
      headers: { cookie: packer, 'content-type': badFile.type, accept: 'application/json' },
      body: badFile.body,
    });
    assert.equal(bad.status, 400);
    const badBody = await bad.json();
    assert.match(badBody.error, /JPEG|photo/i);

    const goodFile = multipart({ filename: 'parcel.png', type: 'image/png', buffer: TINY_PNG });
    const good = await fetch(`${base}/api/orders/demo-1848/photo`, {
      method: 'POST',
      headers: { cookie: packer, 'content-type': goodFile.type, accept: 'application/json' },
      body: goodFile.body,
    });
    assert.equal(good.status, 200);
    const saved = await good.json();
    assert.equal(saved.order.has_photo, true);

    const photo = await fetch(`${base}/orders/demo-1848/photo`, { headers: { cookie: packer } });
    assert.equal(photo.status, 200);
    assert.match(photo.headers.get('content-type'), /image\/png/);
    const bytes = Buffer.from(await photo.arrayBuffer());
    assert.equal(bytes.subarray(0, 4).toString('hex'), '89504e47');
  });

  test('print queue and manifests group by carrier', async () => {
    const patched = await fetch(`${base}/api/orders/demo-1844`, {
      method: 'PATCH',
      headers: { cookie: manager, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ carrier: 'sendle' }),
    });
    assert.equal(patched.status, 200);

    const queued = await fetch(`${base}/api/orders/demo-1844/label`, {
      method: 'POST',
      headers: { cookie: manager, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(queued.status, 200);
    const queuedBody = await queued.json();
    assert.equal(queuedBody.order.state, 'label_ready');
    assert.equal(queuedBody.order.carrier, 'sendle');

    const queue = await (await fetch(`${base}/api/print-queue`, { headers: { cookie: manager, accept: 'application/json' } })).json();
    const ids = queue.orders.map((order) => order.id);
    assert.ok(ids.includes('demo-1844'));
    assert.ok(ids.includes('demo-1845'));

    const created = await fetch(`${base}/api/manifests`, {
      method: 'POST',
      headers: { cookie: manager, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ orderIds: ['demo-1844', 'demo-1845'] }),
    });
    assert.equal(created.status, 200);
    const body = await created.json();
    assert.equal(body.manifests.length, 2);
    const carriers = body.manifests.map((manifest) => manifest.carrier).sort();
    assert.deepEqual(carriers, ['auspost', 'sendle']);

    const auspost = body.manifests.find((manifest) => manifest.carrier === 'auspost');
    const printed = await fetch(`${base}/manifests/${auspost.id}/print`, { headers: { cookie: manager } });
    assert.equal(printed.status, 200);
    const html = await printed.text();
    assert.match(html, /Dispatch manifest/);
    assert.match(html, /Australia Post/);
    assert.match(html, /#1845/);
    assert.match(html, /name="robots" content="noindex, nofollow"/);
    assert.equal(/Bonogin|Gold Coast|Burleigh/i.test(html), false);
    assert.equal(html.includes('Return'), false);

    const label = await fetch(`${base}/labels/print?ids=demo-1845`, { headers: { cookie: packer } });
    const labelHtml = await label.text();
    assert.match(labelHtml, /Race E-Moto/);
    assert.match(labelHtml, /@page \{ size: 4in 6in; margin: 0; \}/);
    assert.match(labelHtml, /class="sheet label thermal"/);
    assert.match(labelHtml, /AP123456789AU/);
    assert.match(labelHtml, /SQ4545341/);
    assert.equal(labelHtml.includes('Return'), false);
    assert.equal(/Bonogin|Gold Coast/i.test(labelHtml), false);

    const lodged = await fetch(`${base}/api/manifests/${auspost.id}/lodge`, {
      method: 'POST',
      headers: { cookie: manager, accept: 'application/json' },
    });
    const lodgedBody = await lodged.json();
    assert.equal(lodged.status, 200);
    assert.equal(lodgedBody.alreadyLodged, false);
    assert.ok(lodgedBody.manifest.lodged_at);
    assert.equal(lodgedBody.adapter.mode, 'csv');
    assert.equal(lodgedBody.adapter.adapter, 'mypost-business');

    const again = await fetch(`${base}/api/manifests/${auspost.id}/lodge`, {
      method: 'POST',
      headers: { cookie: manager, accept: 'application/json' },
    });
    const againBody = await again.json();
    assert.equal(againBody.alreadyLodged, true);
    assert.equal(againBody.manifest.lodged_at, lodgedBody.manifest.lodged_at);
  });

  test('Shopify fulfillment stays a dry-run and does not double-send', async () => {
    const missing = await fetch(`${base}/api/orders/demo-1842/fulfill`, {
      method: 'POST',
      headers: { cookie: manager, accept: 'application/json' },
    });
    assert.equal(missing.status, 400);

    const packerTry = await fetch(`${base}/api/orders/demo-1845/fulfill`, {
      method: 'POST',
      headers: { cookie: packer, accept: 'application/json' },
    });
    assert.equal(packerTry.status, 403);

    const first = await fetch(`${base}/api/orders/demo-1845/fulfill`, {
      method: 'POST',
      headers: { cookie: manager, accept: 'application/json' },
    });
    assert.equal(first.status, 200);
    const firstBody = await first.json();
    assert.equal(firstBody.dryRun, true);
    assert.equal(firstBody.shopifyWrite, false);
    assert.equal(firstBody.alreadyFulfilled, false);
    assert.equal(firstBody.payload.fulfillment.notify_customer, true);
    assert.equal(firstBody.payload.fulfillment.tracking_info.number, 'AP123456789AU');
    assert.equal(firstBody.payload.fulfillment.tracking_info.company, 'Australia Post');
    assert.equal(
      firstBody.payload.fulfillment.line_items_by_fulfillment_order[0].fulfillment_order_id,
      'gid://shopify/FulfillmentOrder/demo-1845',
    );

    const second = await fetch(`${base}/api/orders/demo-1845/fulfill`, {
      method: 'POST',
      headers: { cookie: manager, accept: 'application/json' },
    });
    const secondBody = await second.json();
    assert.deepEqual(secondBody.payload, firstBody.payload);
    assert.equal(secondBody.dryRun, true);

    const order = await (await fetch(`${base}/api/orders/demo-1845`, { headers: { cookie: manager, accept: 'application/json' } })).json();
    assert.equal(order.order.state, 'label_ready');
    assert.equal(order.order.shopify_fulfillment_id, null);

    const settings = await (await fetch(`${base}/api/settings`, { headers: { cookie: manager, accept: 'application/json' } })).json();
    const blob = JSON.stringify(settings);
    assert.equal(settings.settings.fulfillment_enabled, false);
    assert.equal(settings.settings.return_address_set, false);
    assert.equal(settings.settings.shop_connected, false);
    assert.equal(blob.includes('racepack'), false);
    assert.equal(blob.includes('2468'), false);
    assert.equal(blob.includes('SHOPIFY_ADMIN_TOKEN'), false);
  });

  test('MyPost Business CSV uses the domestic columns and leaves the sender address blank', async () => {
    const response = await fetch(`${base}/api/mypost/export`, {
      method: 'POST',
      headers: { cookie: manager, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ orderIds: ['demo-1845'], service: 'EXP' }),
    });
    assert.equal(response.status, 200);
    const { csv } = await response.json();
    for (const header of [
      'Deliver To Name',
      'Deliver To Address Line 1',
      'Deliver To Suburb',
      'Deliver To State',
      'Deliver To Postcode',
      'Deliver To Email Address',
      'Deliver To Phone Number',
      'Item Delivery Service',
      'Item weight',
      'Item length',
      'Additional Label Information 1',
    ]) {
      assert.match(csv, new RegExp(header));
    }
    assert.match(csv, /Race E-Moto/);
    assert.match(csv, /#1845/);
    assert.match(csv, /,EXP,/);
    assert.match(csv, /,3\.2,/);
    assert.equal(/Bonogin|Gold Coast/i.test(csv), false);
    const [headerLine, dataLine] = csv.trim().split(/\r\n/);
    const headers = headerLine.split(',');
    const values = dataLine.split(',');
    assert.equal(values[headers.indexOf('Send From Name')], 'Race E-Moto');
    assert.equal(values[headers.indexOf('Send From Address Line 1')], '');
    assert.equal(values[headers.indexOf('Send From Suburb')], '');
    assert.equal(values[headers.indexOf('Send From Postcode')], '');
    const denied = await fetch(`${base}/api/mypost/export`, {
      method: 'POST',
      headers: { cookie: packer, 'content-type': 'application/json', accept: 'application/json' },
      body: '{}',
    });
    assert.equal(denied.status, 403);
  });

  test('holds and backorders persist and preview the Shopify tag payload', async () => {
    const held = await fetch(`${base}/api/orders/demo-1843/hold`, {
      method: 'POST',
      headers: { cookie: packer, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ kind: 'backordered', reason: 'Fork seal is on backorder', until: '2026-12-20' }),
    });
    assert.equal(held.status, 200);
    const heldBody = await held.json();
    assert.equal(heldBody.order.hold_kind, 'backordered');
    assert.equal(heldBody.order.hold_reason, 'Fork seal is on backorder');
    assert.equal(heldBody.order.hold_until, '2026-12-20');
    assert.equal(heldBody.shopify.dryRun, true);
    assert.equal(heldBody.shopify.shopifyWrite, false);
    assert.match(heldBody.shopify.payload.order.tags, /backorder/);
    assert.match(heldBody.shopify.payload.order.note, /Fork seal is on backorder/);
    assert.equal(/Bonogin|Gold Coast/i.test(JSON.stringify(heldBody)), false);

    const line = await fetch(`${base}/api/orders/demo-1843/lines/li-1843-2/hold`, {
      method: 'POST',
      headers: { cookie: packer, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ kind: 'held', reason: 'Harness needs a second look', until: '2026-12-22' }),
    });
    assert.equal(line.status, 200);
    const lineBody = await line.json();
    const harness = lineBody.order.lines.find((item) => item.id === 'li-1843-2');
    assert.equal(harness.hold_kind, 'held');
    assert.match(lineBody.shopify.payload.order.note, /Harness needs a second look/);

    const blocked = await fetch(`${base}/api/orders/demo-1843/label`, {
      method: 'POST',
      headers: { cookie: packer, accept: 'application/json' },
    });
    assert.equal(blocked.status, 409);
  });

  test('unpaid orders stay held until a dispatch manager releases them', async () => {
    const queue = await (await fetch(`${base}/pack`, { headers: { cookie: packer } })).text();
    assert.match(queue, /Unpaid — Manager release required/);
    const blocked = await fetch(`${base}/api/orders/demo-1849/label`, {
      method: 'POST',
      headers: { cookie: packer, accept: 'application/json' },
    });
    assert.equal(blocked.status, 409);
    const blockedBody = await blocked.json();
    assert.match(blockedBody.error, /Unpaid — Manager release required/);

    const packerRelease = await fetch(`${base}/api/orders/demo-1849/release`, {
      method: 'POST',
      headers: { cookie: packer, accept: 'application/json' },
    });
    assert.equal(packerRelease.status, 403);

    const released = await fetch(`${base}/api/orders/demo-1849/release`, {
      method: 'POST',
      headers: { cookie: manager, accept: 'application/json' },
    });
    assert.equal(released.status, 200);
    const releasedBody = await released.json();
    assert.ok(releasedBody.order.payment_released_at);
    assert.equal(releasedBody.order.payment_released_by, 'Lincoln');

    const after = await fetch(`${base}/api/orders/demo-1849/label`, {
      method: 'POST',
      headers: { cookie: manager, accept: 'application/json' },
    });
    assert.notEqual(after.status, 409);
  });

  test('serial numbers are stamped into the Shopify note and tags in dry-run', async () => {
    const saved = await fetch(`${base}/api/orders/demo-1845/lines/li-1845-1/serial`, {
      method: 'POST',
      headers: { cookie: packer, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ serial: 'EBMX-9000-1845' }),
    });
    assert.equal(saved.status, 200);
    const savedBody = await saved.json();
    assert.equal(savedBody.order.lines[0].serial_number, 'EBMX-9000-1845');
    assert.equal(savedBody.order.updated_by, 'Alex');

    const fulfill = await fetch(`${base}/api/orders/demo-1845/fulfill`, {
      method: 'POST',
      headers: { cookie: manager, accept: 'application/json' },
    });
    assert.equal(fulfill.status, 200);
    const body = await fulfill.json();
    assert.equal(body.dryRun, true);
    assert.match(body.orderUpdate.note, /EBMX-9000-1845/);
    assert.deepEqual(body.orderUpdate.tags, ['serial:EBMX-9000-1845']);
  });

  test('express orders sort to the top of the pick queue', async () => {
    const response = await fetch(`${base}/api/orders`, { headers: { cookie: packer, accept: 'application/json' } });
    const body = await response.json();
    assert.equal(body.orders[0].id, 'demo-1842');
    assert.equal(body.orders[0].express, true);
    const page = await (await fetch(`${base}/pack`, { headers: { cookie: packer } })).text();
    assert.match(page, /badge-express/);
    const expressOnly = await (await fetch(`${base}/pack?express=1`, { headers: { cookie: packer } })).text();
    assert.match(expressOnly, /#1842/);
    assert.equal(expressOnly.includes('#1848'), false);
  });

  test('manifest.json installs the dispatch board as an app', async () => {
    const response = await fetch(`${base}/manifest.json`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('x-robots-tag'), 'noindex, nofollow');
    const manifest = await response.json();
    assert.equal(manifest.name, 'Race E-Moto Dispatch');
    assert.equal(manifest.short_name, 'REM Dispatch');
    assert.equal(manifest.display, 'standalone');
    assert.equal(manifest.theme_color, '#0B0B0C');
    assert.equal(manifest.background_color, '#F3F5F6');
    assert.equal(manifest.icons[0].sizes, '192x192');
    assert.equal(manifest.icons[1].sizes, '512x512');
    const small = await fetch(`${base}${manifest.icons[0].src}`);
    const large = await fetch(`${base}${manifest.icons[1].src}`);
    assert.equal(small.status, 200);
    assert.match(small.headers.get('content-type'), /image\/png/);
    assert.equal(large.status, 200);
    const home = await (await fetch(`${base}/`)).text();
    assert.match(home, /rel="manifest" href="\/manifest.json"/);
    assert.match(home, /apple-mobile-web-app-capable/);
  });

  test('healthz reports the service is up', async () => {
    const response = await fetch(`${base}/healthz`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('x-robots-tag'), 'noindex, nofollow');
    const body = await response.json();
    assert.equal(body.ok, true);
    assert.equal(body.service, 'race-emoto-dispatch');
    assert.equal(body.version, '1.1.0');
  });

  test('MyPost CSV escapes commas and warns when postcode or weight is missing', async () => {
    const exported = await fetch(`${base}/api/mypost/export`, {
      method: 'POST',
      headers: { cookie: manager, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ orderIds: ['demo-1845'], service: 'PP' }),
    });
    const payload = await exported.json();
    assert.ok(payload.warnings.some((warning) => warning.includes('#1845') && warning.includes('postcode')));
    assert.equal(payload.warnings.some((warning) => warning.includes('weight')), false);

    const tricky = buildMyPostCsv([{
      id: 'demo-quote',
      name: '#100',
      customer_name: 'Lee, "Sam"',
      ship_business: 'Acme, Parts',
      ship_postcode: '9999',
      weight_grams: 500,
      delivery_instructions: 'Leave at the side gate',
    }], { senderName: 'Race E-Moto', returnAddress: '', senderBusiness: 'New System Developments Pty Ltd' }, 'PP');
    assert.deepEqual(tricky.warnings, []);
    assert.match(tricky.csv, /"Lee, ""Sam"""/);
    assert.match(tricky.csv, /"Acme, Parts"/);
    assert.match(tricky.csv, /Deliver To Business Name/);
    assert.match(tricky.csv, /Delivery Instructions/);
    assert.match(tricky.csv, /Leave at the side gate/);
    assert.equal(tricky.csv.includes('Bonogin'), false);
    assert.equal(tricky.csv.includes('Gold Coast'), false);

    const light = buildMyPostCsv([{ name: '#101', customer_name: 'Pat' }], { senderName: 'Race E-Moto', returnAddress: '' }, 'EXP');
    assert.equal(light.warnings.length, 2);
    assert.match(light.warnings.join(' '), /postcode/);
    assert.match(light.warnings.join(' '), /weight/);
  });

  test('go-live status shows demo Shopify, dry-run fulfillment, and CSV MyPost mode', async () => {
    const denied = await fetch(`${base}/api/go-live`, { headers: { cookie: packer, accept: 'application/json' } });
    assert.equal(denied.status, 403);

    const response = await fetch(`${base}/api/go-live`, { headers: { cookie: manager, accept: 'application/json' } });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('x-robots-tag'), 'noindex, nofollow');
    const body = await response.json();
    const blob = JSON.stringify(body);
    assert.equal(body.go_live.version, '1.1.0');
    assert.equal(body.go_live.entity.legal_name, 'New System Developments Pty Ltd');
    assert.equal(body.go_live.entity.abn, '86 167 195 119');
    assert.equal(body.go_live.shopify.expected_shop, 'khaxtt-hz.myshopify.com');
    assert.equal(body.go_live.shopify.connected, false);
    assert.equal(body.go_live.shopify.mode, 'demo');
    assert.equal(body.go_live.shopify.auth_mode, 'none');
    assert.equal(body.go_live.shopify.fulfillment, 'dry-run');
    assert.equal(body.go_live.mypost.mode, 'csv');
    assert.equal(body.go_live.sender.return_address_set, false);
    assert.deepEqual(body.go_live.shopify.scopes, [
      'read_orders',
      'write_orders',
      'write_assigned_fulfillment_orders',
      'write_merchant_managed_fulfillment_orders',
      'read_products',
    ]);
    assert.equal(blob.includes('racepack'), false);
    assert.equal(blob.includes('2468'), false);
    assert.equal(blob.includes('SHOPIFY_ADMIN_TOKEN'), false);
    assert.equal(/Bonogin|Gold Coast/i.test(blob), false);

    const page = await (await fetch(`${base}/dispatch/settings`, { headers: { cookie: manager } })).text();
    assert.match(page, /Go-live checklist/);
    assert.match(page, /read_orders/);
    assert.match(page, /Dry-run/);
    assert.match(page, /No admin token or client credentials/);
    assert.match(page, /Dev Dashboard client credentials are connected/);
    assert.match(page, /ABN 86 167 195 119/);
    assert.equal(page.includes('SHOPIFY_CLIENT_SECRET'), false);
  });
});

test('Shopify mapping drops street, suburb, and city', () => {
  const mapped = redactShopifyOrder({
    id: 99,
    name: '#1999',
    created_at: '2026-12-11T00:00:00Z',
    customer: { first_name: 'Jamie', last_name: 'Nguyen' },
    shipping_address: {
      address1: '12 Secret Street',
      address2: 'Unit 4',
      city: 'Exampleville',
      province: 'Queensland',
      zip: '9999',
      country: 'Australia',
    },
    line_items: [{ id: 5, title: 'Pegs', sku: 'SQ1', variant_title: 'RED', quantity: 1 }],
  });
  const blob = JSON.stringify(mapped);
  assert.equal(blob.includes('Secret'), false);
  assert.equal(blob.includes('Exampleville'), false);
  assert.equal(blob.includes('Queensland'), false);
  assert.equal(blob.includes('9999'), false);
  assert.equal(blob.includes('Unit 4'), false);
  assert.equal(mapped.customerName, 'Jamie N.');
  assert.deepEqual(Object.keys(mapped).sort(), ['createdAt', 'customerName', 'id', 'lines', 'name']);
});

test('a return address is printed only when the server setting has one', () => {
  const order = {
    id: 'demo-1',
    name: '#1001',
    customer_name: 'Jamie N.',
    carrier: 'auspost',
    tracking_number: 'AP1',
    created_at: '2026-12-11T00:00:00.000Z',
    parcel_photo_path: '',
    weight_grams: 1000,
    length_mm: null,
    width_mm: null,
    height_mm: null,
    lines: [{ title: 'Pegs', sku: 'SQ1', variant: 'RED', quantity: 1 }],
  };
  const blank = renderLabels([order], { senderName: 'Race E-Moto', returnAddress: '' });
  assert.equal(blank.includes('RETURNS-DEPT'), false);
  assert.match(blank, /Sender/);
  const set = renderLabels([order], { senderName: 'Race E-Moto', returnAddress: 'RETURNS-DEPT' });
  assert.match(set, /RETURNS-DEPT/);
});

test('enabled fulfillment writes once and then stays idempotent', async () => {
  let calls = 0;
  const dir = await mkdtemp(join(tmpdir(), 'rem-live-'));
  const app = await createApp({
    databasePath: join(dir, 'dispatch.sqlite'),
    dataDir: dir,
    teamPassword: 'racepack',
    managerPin: '2468',
    sessionSecret: 'test-secret-live',
    enableFulfillment: true,
    shopifyToken: '',
    shopifyClientId: '',
    shopifyClientSecret: '',
    shopifyClient: {
      async createFulfillment() {
        calls += 1;
        return { fulfillment: { id: 'gid://shopify/Fulfillment/9', status: 'success' } };
      },
    },
  });
  const started = await listen(app);
  try {
    const signedIn = await login(started.base, { name: 'Lincoln', password: 'racepack', role: 'manager', pin: '2468' });
    const cookie = cookieFrom(signedIn.response);
    const first = await fetch(`${started.base}/api/orders/demo-1845/fulfill`, {
      method: 'POST',
      headers: { cookie, accept: 'application/json' },
    });
    const firstBody = await first.json();
    assert.equal(first.status, 200, JSON.stringify(firstBody));
    assert.equal(firstBody.shopifyWrite, true);
    assert.equal(firstBody.fulfillmentId, 'gid://shopify/Fulfillment/9');
    assert.equal(firstBody.orderState, 'dispatched');
    assert.equal(calls, 1);

    const second = await fetch(`${started.base}/api/orders/demo-1845/fulfill`, {
      method: 'POST',
      headers: { cookie, accept: 'application/json' },
    });
    const secondBody = await second.json();
    assert.equal(second.status, 200);
    assert.equal(secondBody.alreadyFulfilled, true);
    assert.equal(secondBody.shopifyWrite, false);
    assert.equal(calls, 1);
    assert.deepEqual(secondBody.payload, firstBody.payload);
  } finally {
    await new Promise((resolve) => started.server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
});
