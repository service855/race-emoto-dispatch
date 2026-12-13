import { createServer } from 'node:http';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createManifests,
  flagOrder,
  fulfillOrder,
  login,
  logout,
  presentOrder,
  queueLabel,
  readSettings,
  recordLocalDispatch,
  saveParcelPhoto,
  saveSettings,
  saveTracking,
  setPicked,
  switchRole,
  syncOrders,
  unflagOrder,
  updateOrder,
  lodgeManifest,
} from './actions.js';
import { clearCookie, openSessionCookie, sealSession, sessionCookie } from './auth.js';
import { loadConfig, shopifyConfigured } from './config.js';
import {
  countOrders,
  getManifest,
  getOrder,
  getSession,
  listManifests,
  listOrders,
  listPrintQueue,
  listReturns,
  addReturn,
  openDatabase,
  recordActor,
  safePhotoPath,
  seedDemo,
  setSetting,
} from './db.js';
import { STATE_ORDER } from './format.js';
import { HttpError, asBool, idList, readRequest, sniffImage, wantsJson } from './http.js';
import { buildMyPostCsv } from './carriers.js';
import { goLiveStatus } from './go-live.js';
import { createShopifyClient } from './shopify.js';
import {
  renderDispatch,
  renderError,
  renderLabels,
  renderManifestPrint,
  renderManifests,
  renderOrder,
  renderPack,
  renderPrintQueue,
  renderReview,
  renderReturns,
  renderSettings,
  renderSignIn,
} from './views.js';
import {
  releasePayment,
  saveSerial,
  saveSerialPhoto,
  setLineHold,
  setOrderHold,
  syncOrderToShopify,
} from './workflow.js';

const publicDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');
const assetCache = new Map();

function asset(name) {
  if (!assetCache.has(name)) assetCache.set(name, readFileSync(join(publicDir, name)));
  return assetCache.get(name);
}

const FILES = {
  '/favicon.png': ['favicon.png', 'image/png'],
  '/favicon.ico': ['favicon.png', 'image/png'],
  '/icons/icon-192.png': ['icons/icon-192.png', 'image/png'],
  '/icons/icon-512.png': ['icons/icon-512.png', 'image/png'],
  '/logo.webp': ['logo.webp', 'image/webp'],
  '/assets/app.css': ['app.css', 'text/css; charset=utf-8'],
  '/assets/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/sw.js': ['sw.js', 'text/javascript; charset=utf-8'],
};

function send(res, response) {
  const headers = {
    'X-Robots-Tag': 'noindex, nofollow',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "frame-ancestors 'none'",
    'Cache-Control': 'no-store',
    ...(response.headers || {}),
  };
  if (response.type) headers['Content-Type'] = response.type;
  if (response.cookies) headers['Set-Cookie'] = response.cookies;
  res.writeHead(response.status || 200, headers);
  res.end(response.body ?? '');
}

function html(body, status = 200, cookies) {
  return { status, body, type: 'text/html; charset=utf-8', cookies };
}

function json(body, status = 200, cookies) {
  return { status, body: JSON.stringify(body), type: 'application/json; charset=utf-8', cookies };
}

function redirect(location, cookies) {
  return { status: 303, body: '', headers: { Location: location }, cookies };
}

function requireUser(session) {
  if (!session) throw new HttpError(401, 'Sign in required.');
}

function requireManager(session) {
  requireUser(session);
  if (!session.manager_unlocked) throw new HttpError(403, 'Manager PIN is required.', 'pin');
}

function nextPath(value, fallback) {
  const allowed = new Set(['/pack', '/dispatch', '/dispatch/print', '/dispatch/manifests', '/dispatch/settings', '/returns']);
  return allowed.has(value) ? value : fallback;
}

function sorted(orders) {
  return [...orders].sort((a, b) => {
    const express = Number(Boolean(b.express)) - Number(Boolean(a.express));
    if (express) return express;
    const rank = STATE_ORDER.indexOf(a.state) - STATE_ORDER.indexOf(b.state);
    if (rank) return rank;
    return String(b.created_at).localeCompare(String(a.created_at));
  });
}

function compile(pattern) {
  const keys = [];
  const rx = new RegExp(`^${pattern.replace(/:([A-Za-z]+)/g, (_, key) => {
    keys.push(key);
    return '([^/]+)';
  })}$`);
  return (pathname) => {
    const match = rx.exec(pathname);
    if (!match) return null;
    const params = {};
    keys.forEach((key, index) => { params[key] = decodeURIComponent(match[index + 1]); });
    return params;
  };
}

export async function createApp(options = {}) {
  const overrides = { ...options };
  const shopifyOverride = overrides.shopifyClient || null;
  delete overrides.shopifyClient;
  const config = { ...loadConfig(), ...overrides };
  if (!config.teamPassword || !config.managerPin || !config.sessionSecret) {
    throw new Error('TEAM_PASSWORD, MANAGER_PIN, and SESSION_SECRET are required');
  }
  const db = openDatabase(config);
  const shopify = shopifyOverride || (shopifyConfigured(config) ? createShopifyClient(config) : null);
  if (shopifyConfigured(config) && shopify?.listUnfulfilled) {
    try {
      const result = await syncOrders(db, config, shopify);
      if (result.upserts === 0 && countOrders(db) === 0) {
        setSetting(db, 'sync_error', 'Shopify returned no unfulfilled orders.');
      }
    } catch {
      if (countOrders(db) === 0) {
        seedDemo(db, config);
        setSetting(db, 'mode', 'demo');
      }
    }
  } else if (countOrders(db) === 0) {
    seedDemo(db, config);
    setSetting(db, 'mode', 'demo');
  }

  const routes = [
    ['GET', '/robots.txt', robots],
    ['GET', '/health', health],
    ['GET', '/healthz', healthz],
    ['GET', '/manifest.json', manifest],
    ['GET', '/', home],
    ['POST', '/login', signIn],
    ['POST', '/api/login', signIn],
    ['POST', '/logout', signOut],
    ['POST', '/session/role', changeRole],
    ['GET', '/pack', pack],
    ['GET', '/returns', returnsPage],
    ['POST', '/returns', returnsSave],
    ['GET', '/orders/:id', orderPage],
    ['POST', '/orders/:id/lines/:lineId/serial', serial],
    ['POST', '/api/orders/:id/lines/:lineId/serial', serial],
    ['POST', '/orders/:id/lines/:lineId/hold', lineHold],
    ['POST', '/api/orders/:id/lines/:lineId/hold', lineHold],
    ['POST', '/orders/:id/lines/:lineId', pick],
    ['POST', '/api/orders/:id/lines/:lineId', pick],
    ['POST', '/orders/:id/photo', photo],
    ['POST', '/api/orders/:id/photo', photo],
    ['GET', '/orders/:id/photo', photoFile],
    ['POST', '/orders/:id/tracking', tracking],
    ['POST', '/api/orders/:id/tracking', tracking],
    ['POST', '/orders/:id/hold', orderHold],
    ['POST', '/api/orders/:id/hold', orderHold],
    ['POST', '/orders/:id/release', release],
    ['POST', '/api/orders/:id/release', release],
    ['POST', '/api/orders/:id/sync', syncHold],
    ['POST', '/orders/:id/label', label],
    ['POST', '/api/orders/:id/label', label],
    ['GET', '/labels/print', labels],
    ['GET', '/dispatch', dispatch],
    ['GET', '/dispatch/orders/:id', review],
    ['POST', '/dispatch/orders/:id', correct],
    ['PATCH', '/api/orders/:id', correct],
    ['POST', '/api/orders/:id', correct],
    ['POST', '/dispatch/orders/:id/flag', flag],
    ['POST', '/api/orders/:id/flag', flag],
    ['POST', '/dispatch/orders/:id/unflag', unflag],
    ['POST', '/api/orders/:id/unflag', unflag],
    ['POST', '/dispatch/orders/:id/local', localDispatch],
    ['POST', '/dispatch/orders/:id/fulfill', fulfill],
    ['POST', '/api/orders/:id/fulfill', fulfill],
    ['GET', '/dispatch/print', printQueue],
    ['GET', '/dispatch/manifests', manifests],
    ['GET', '/dispatch/settings', settingsPage],
    ['POST', '/dispatch/settings', saveSettingsPage],
    ['POST', '/dispatch/manifests', makeManifests],
    ['POST', '/dispatch/mypost.csv', mypostCsv],
    ['POST', '/api/mypost/export', mypostCsv],
    ['POST', '/api/manifests', makeManifests],
    ['POST', '/dispatch/manifests/:id/lodge', lodge],
    ['POST', '/api/manifests/:id/lodge', lodge],
    ['GET', '/manifests/:id/print', manifestPrint],
    ['POST', '/sync', sync],
    ['POST', '/api/sync', sync],
    ['GET', '/api/me', me],
    ['GET', '/api/orders', ordersApi],
    ['GET', '/api/orders/:id', orderApi],
    ['GET', '/api/dispatch/orders', dispatchApi],
    ['GET', '/api/print-queue', printApi],
    ['GET', '/api/manifests', manifestsApi],
    ['GET', '/api/settings', settingsApi],
    ['GET', '/api/go-live', goLiveApi],
    ['PUT', '/api/settings', saveSettingsPage],
  ].map(([method, pattern, handler]) => ({ method, match: compile(pattern), handler }));

  async function handle(req, res) {
    const url = new URL(req.url || '/', 'http://localhost');
    const method = req.method || 'GET';
    if (method === 'GET' && FILES[url.pathname]) {
      const [name, fallbackType] = FILES[url.pathname];
      const body = asset(name);
      const sniffed = sniffImage(body);
      send(res, { status: 200, body, type: sniffed || fallbackType });
      return;
    }
    const hit = routes.find((route) => route.method === method && route.match(url.pathname));
    if (!hit) throw new HttpError(404, 'That page is not on this board.');
    const params = hit.match(url.pathname);
    const session = getSession(db, openSessionCookie(req.headers.cookie || '', config.sessionSecret));
    const { fields, file } = await readRequest(req);
    const response = await hit.handler({ req, url, params, session, fields, file });
    send(res, response);
  }

  function pageQuery(url) {
    const state = url.searchParams.get('state') || '';
    return {
      notice: url.searchParams.get('notice') || '',
      error: url.searchParams.get('error') || '',
      state: STATE_ORDER.includes(state) ? state : '',
    };
  }

  function queueCount() {
    return listPrintQueue(db).length;
  }

  function robots() {
    return { status: 200, body: 'User-agent: *\nDisallow: /\n', type: 'text/plain; charset=utf-8' };
  }

  function health() {
    return json({ ok: true });
  }

  function healthz() {
    return json({ ok: true, service: 'race-emoto-dispatch', version: '1.1.0' });
  }

  function home({ session }) {
    if (!session) return html(renderSignIn());
    return redirect(session.role === 'manager' ? '/dispatch' : '/pack');
  }

  async function signIn({ req, url, fields }) {
    const ip = req.socket?.remoteAddress || 'local';
    try {
      const result = login(db, config, fields, ip);
      const dest = result.role === 'manager' ? '/dispatch' : '/pack';
      const cookie = sessionCookie(sealSession(result.id, config.sessionSecret), config, undefined, req);
      if (wantsJson(req, url)) return json({ ok: true, name: result.name, role: result.role, redirect: dest }, 200, cookie);
      return redirect(dest, cookie);
    } catch (err) {
      if (wantsJson(req, url) || !err.expose) throw err;
      return html(renderSignIn({
        message: err.message,
        name: fields.name,
        role: fields.role,
      }), err.status);
    }
  }

  function signOut({ req, session }) {
    logout(db, session);
    return redirect('/', clearCookie(config, req));
  }

  function changeRole({ req, url, session, fields }) {
    requireUser(session);
    return guard(req, url, nextPath(fields.next, '/pack'), () => {
      const result = switchRole(db, config, session, fields);
      const dest = nextPath(fields.next, result.role === 'manager' ? '/dispatch' : '/pack');
      return redirect(`${dest}${dest.includes('?') ? '&' : '?'}notice=role`);
    });
  }

  function manifest() {
    return json({
      name: 'Race E-Moto Dispatch',
      short_name: 'REM Dispatch',
      display: 'standalone',
      start_url: '/',
      scope: '/',
      theme_color: '#0B0B0C',
      background_color: '#F3F5F6',
      icons: [
        { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
        { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      ],
    });
  }

  function pack({ url, session }) {
    requireUser(session);
    const { notice, error } = pageQuery(url);
    let orders = sorted(listOrders(db)).filter((order) => order.state !== 'dispatched');
    if (url.searchParams.get('express') === '1') orders = orders.filter((order) => order.express);
    return html(renderPack({ session, orders, notice, error, settings: readSettings(db, config) }));
  }

  function orderPage({ url, params, session }) {
    requireUser(session);
    const order = mustGet(params.id);
    const { notice, error } = pageQuery(url);
    return html(renderOrder({ session, order, notice, error, settings: readSettings(db, config) }));
  }

  function orderHold({ req, url, params, session, fields }) {
    requireUser(session);
    return guard(req, url, `/orders/${params.id}`, async () => {
      const order = setOrderHold(db, params.id, fields, session.name);
      const shopifySync = await syncOrderToShopify(db, config, shopify, params.id);
      if (wantsJson(req, url)) return json({ ok: true, order: presentOrder(order), shopify: shopifySync });
      return redirect(`/orders/${params.id}?notice=hold`);
    });
  }

  function lineHold({ req, url, params, session, fields }) {
    requireUser(session);
    return guard(req, url, `/orders/${params.id}`, async () => {
      const order = setLineHold(db, params.id, params.lineId, fields, session.name);
      const shopifySync = await syncOrderToShopify(db, config, shopify, params.id);
      if (wantsJson(req, url)) return json({ ok: true, order: presentOrder(order), shopify: shopifySync });
      return redirect(`/orders/${params.id}?notice=hold`);
    });
  }

  function serial({ req, url, params, session, fields, file }) {
    requireUser(session);
    return guard(req, url, `/orders/${params.id}`, () => {
      let order = saveSerial(db, params.id, params.lineId, fields.serial, session.name);
      if (file && file.field === 'serial_photo' && file.buffer?.length) {
        const mime = sniffImage(file.buffer);
        if (!mime) throw new HttpError(400, 'Upload a JPEG, PNG, or WebP photo of the serial.', 'image');
        const ext = mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : mime === 'image/gif' ? 'gif' : 'jpg';
        const filename = `serial-${params.lineId}.${ext}`;
        writeFileSync(safePhotoPath(config, filename), file.buffer);
        order = saveSerialPhoto(db, params.id, params.lineId, filename);
      }
      if (wantsJson(req, url)) return json({ ok: true, order: presentOrder(order) });
      return redirect(`/orders/${params.id}?notice=serial`);
    });
  }

  function release({ req, url, params, session }) {
    requireManager(session);
    return guard(req, url, `/orders/${params.id}`, () => {
      const order = releasePayment(db, params.id, session.name);
      if (wantsJson(req, url)) return json({ ok: true, order: presentOrder(order) });
      return redirect(`/orders/${params.id}?notice=release`);
    });
  }

  async function syncHold({ req, url, params, session }) {
    requireUser(session);
    const shopifySync = await syncOrderToShopify(db, config, shopify, params.id);
    if (wantsJson(req, url)) return json({ ok: true, ...shopifySync });
    return redirect(`/orders/${params.id}?notice=hold`);
  }

  function returnsPage({ url, session }) {
    requireUser(session);
    const { notice, error } = pageQuery(url);
    return html(renderReturns({
      session,
      returns: listReturns(db),
      notice,
      error,
      settings: readSettings(db, config),
    }));
  }

  function returnsSave({ req, url, session, fields }) {
    requireUser(session);
    return guard(req, url, '/returns', () => {
      addReturn(db, fields, session.name);
      if (wantsJson(req, url)) return json({ ok: true, returns: listReturns(db) });
      return redirect('/returns?notice=return');
    });
  }

  function pick({ req, url, params, session, fields }) {
    requireUser(session);
    return guard(req, url, `/orders/${params.id}`, () => {
      const order = setPicked(db, params.id, params.lineId, asBool(fields.picked), session.name);
      if (wantsJson(req, url)) return json({ ok: true, order: presentOrder(order) });
      return redirect(`/orders/${params.id}`);
    });
  }

  function photo({ req, url, params, session, file }) {
    requireUser(session);
    return guard(req, url, `/orders/${params.id}`, () => {
      if (!file || file.field !== 'photo') throw new HttpError(400, 'Choose a photo first.', 'photo');
      saveParcelPhoto(db, config, params.id, file.buffer);
      recordActor(db, params.id, session.name);
      if (wantsJson(req, url)) return json({ ok: true, order: presentOrder(mustGet(params.id)) });
      return redirect(`/orders/${params.id}?notice=photo`);
    });
  }

  function photoFile({ params, session }) {
    requireUser(session);
    const order = mustGet(params.id);
    if (!order.parcel_photo_path) throw new HttpError(404, 'No parcel photo yet.');
    const body = readFileSync(safePhotoPath(config, order.parcel_photo_path));
    return { status: 200, body, type: order.photo_mime || sniffImage(body) || 'application/octet-stream' };
  }

  function tracking({ req, url, params, session, fields }) {
    requireUser(session);
    return guard(req, url, `/orders/${params.id}`, () => {
      const order = saveTracking(db, params.id, fields);
      recordActor(db, params.id, session.name);
      if (wantsJson(req, url)) return json({ ok: true, order: presentOrder(order) });
      return redirect(`/orders/${params.id}?notice=tracking`);
    });
  }

  function label({ req, url, params, session, fields }) {
    requireUser(session);
    return guard(req, url, `/orders/${params.id}`, () => {
      const order = queueLabel(db, params.id, fields);
      recordActor(db, params.id, session.name);
      if (wantsJson(req, url)) return json({ ok: true, order: presentOrder(order), printUrl: `/labels/print?ids=${order.id}` });
      return redirect(`/labels/print?ids=${encodeURIComponent(order.id)}`);
    });
  }

  function labels({ url, session }) {
    requireUser(session);
    const ids = queryIds(url);
    if (!ids.length) throw new HttpError(400, 'Choose an order to print.');
    const orders = ids.map(mustGet);
    const format = url.searchParams.get('format') === 'a4' ? 'a4' : '4x6';
    return html(renderLabels(orders, { format, senderName: config.senderName, returnAddress: config.returnAddress }));
  }

  function dispatch({ url, session }) {
    requireManager(session);
    const { notice, error, state } = pageQuery(url);
    let orders = sorted(listOrders(db));
    if (url.searchParams.get('express') === '1') orders = orders.filter((order) => order.express);
    return html(renderDispatch({
      session,
      orders,
      state,
      notice,
      error,
      settings: readSettings(db, config),
      queueCount: queueCount(),
    }));
  }

  function review({ url, params, session }) {
    requireManager(session);
    const { notice, error } = pageQuery(url);
    return html(renderReview({
      session,
      order: mustGet(params.id),
      notice,
      error,
      settings: readSettings(db, config),
      queueCount: queueCount(),
    }));
  }

  function correct({ req, url, params, session, fields }) {
    requireManager(session);
    return guard(req, url, `/dispatch/orders/${params.id}`, () => {
      const order = updateOrder(db, params.id, fields);
      recordActor(db, params.id, session.name);
      if (wantsJson(req, url)) return json({ ok: true, order: presentOrder(order) });
      return redirect(`/dispatch/orders/${params.id}?notice=saved`);
    });
  }

  function flag({ req, url, params, session, fields }) {
    requireManager(session);
    return guard(req, url, `/dispatch/orders/${params.id}`, () => {
      const order = flagOrder(db, params.id, fields.note || fields.attention_note);
      recordActor(db, params.id, session.name);
      if (wantsJson(req, url)) return json({ ok: true, order: presentOrder(order) });
      return redirect(`/dispatch/orders/${params.id}?notice=flagged`);
    });
  }

  function unflag({ req, url, params, session }) {
    requireManager(session);
    return guard(req, url, `/dispatch/orders/${params.id}`, () => {
      const order = unflagOrder(db, params.id);
      recordActor(db, params.id, session.name);
      if (wantsJson(req, url)) return json({ ok: true, order: presentOrder(order) });
      return redirect(`/dispatch/orders/${params.id}?notice=cleared`);
    });
  }

  function localDispatch({ req, url, params, session }) {
    requireManager(session);
    return guard(req, url, `/dispatch/orders/${params.id}`, () => {
      recordLocalDispatch(db, params.id);
      recordActor(db, params.id, session.name);
      if (wantsJson(req, url)) return json({ ok: true, order: presentOrder(mustGet(params.id)), shopifyWrite: false });
      return redirect(`/dispatch/orders/${params.id}?notice=local`);
    });
  }

  async function fulfill({ req, url, params, session }) {
    requireManager(session);
    const result = await fulfillOrder(db, config, shopify, params.id);
    recordActor(db, params.id, session.name);
    if (wantsJson(req, url)) return json(result);
    const { notice, error } = pageQuery(url);
    return html(renderReview({
      session,
      order: mustGet(params.id),
      notice,
      error,
      settings: readSettings(db, config),
      queueCount: queueCount(),
      fulfill: result,
    }));
  }

  function printQueue({ url, session }) {
    requireManager(session);
    const { notice, error } = pageQuery(url);
    return html(renderPrintQueue({
      session,
      orders: listPrintQueue(db),
      notice,
      error,
      settings: readSettings(db, config),
      queueCount: queueCount(),
    }));
  }

  function manifests({ url, session }) {
    requireManager(session);
    const { notice, error } = pageQuery(url);
    return html(renderManifests({
      session,
      manifests: listManifests(db),
      notice,
      error,
      settings: readSettings(db, config),
      queueCount: queueCount(),
    }));
  }

  function settingsPage({ url, session }) {
    requireManager(session);
    const { notice, error } = pageQuery(url);
    return html(renderSettings({
      session,
      settings: readSettings(db, config),
      notice,
      error,
      queueCount: queueCount(),
    }));
  }

  function saveSettingsPage({ req, url, session, fields }) {
    requireManager(session);
    return guard(req, url, '/dispatch/settings', () => {
      saveSettings(db, fields);
      if (wantsJson(req, url)) return json({ ok: true, settings: readSettings(db, config) });
      return redirect('/dispatch/settings?notice=settings');
    });
  }

  function mypostCsv({ req, url, session, fields }) {
    requireManager(session);
    const requested = idList(fields);
    const orders = requested.length
      ? requested.map(mustGet)
      : listOrders(db).filter((order) => order.state === 'label_ready' && (!order.carrier || order.carrier === 'auspost'));
    const service = fields.service === 'EXP' || url.searchParams.get('service') === 'EXP' ? 'EXP' : (config.mypostService || 'PP');
    const { csv, warnings } = buildMyPostCsv(orders, config, service);
    if (wantsJson(req, url)) return json({ ok: true, rows: orders.length, service, csv, warnings });
    return {
      status: 200,
      body: csv,
      type: 'text/csv; charset=utf-8',
      headers: { 'Content-Disposition': 'attachment; filename="mypost-business.csv"' },
    };
  }

  function makeManifests({ req, url, session, fields }) {
    requireManager(session);
    return guard(req, url, '/dispatch/print', () => {
      const manifests = createManifests(db, session, idList(fields), config);
      if (wantsJson(req, url)) return json({ ok: true, manifests });
      const first = manifests[0]?.id;
      return redirect(first ? `/dispatch/manifests?notice=manifest` : '/dispatch/manifests');
    });
  }

  function lodge({ req, url, params, session }) {
    requireManager(session);
    return guard(req, url, '/dispatch/manifests', () => {
      const result = lodgeManifest(db, params.id, config);
      if (wantsJson(req, url)) {
        return json({
          ok: true,
          alreadyLodged: result.alreadyLodged,
          manifest: {
            id: result.manifest.id,
            carrier: result.manifest.carrier,
            lodged_at: result.manifest.lodged_at,
            order_ids: result.manifest.orders.map((order) => order.id),
          },
          adapter: result.adapter,
        });
      }
      return redirect('/dispatch/manifests?notice=lodged');
    });
  }

  function manifestPrint({ params, session }) {
    requireManager(session);
    const manifest = getManifest(db, params.id);
    if (!manifest) throw new HttpError(404, 'Manifest not found.');
    return html(renderManifestPrint(manifest, { senderName: config.senderName }));
  }

  async function sync({ req, url, session, fields }) {
    requireUser(session);
    const dest = nextPath(fields.next, '/pack');
    try {
      const result = await syncOrders(db, config, shopify);
      if (wantsJson(req, url)) return json({ ok: true, ...result });
      return redirect(`${dest}?notice=sync`);
    } catch (err) {
      if (wantsJson(req, url) || !err.expose) throw err;
      return redirect(`${dest}?error=generic`);
    }
  }

  function me({ session }) {
    requireUser(session);
    return json({
      name: session.name,
      role: session.role,
      managerUnlocked: Boolean(session.manager_unlocked),
    });
  }

  function ordersApi({ session }) {
    requireUser(session);
    return json({ orders: sorted(listOrders(db)).filter((order) => order.state !== 'dispatched').map(presentOrder) });
  }

  function orderApi({ params, session }) {
    requireUser(session);
    return json({ order: presentOrder(mustGet(params.id)) });
  }

  function dispatchApi({ session }) {
    requireManager(session);
    return json({ orders: sorted(listOrders(db)).map(presentOrder) });
  }

  function printApi({ session }) {
    requireManager(session);
    return json({ orders: listPrintQueue(db).map(presentOrder) });
  }

  function manifestsApi({ session }) {
    requireManager(session);
    return json({
      manifests: listManifests(db).map((manifest) => ({
        id: manifest.id,
        carrier: manifest.carrier,
        created_by: manifest.created_by,
        created_at: manifest.created_at,
        lodged_at: manifest.lodged_at,
        order_ids: manifest.orders.map((order) => order.id),
      })),
    });
  }

  function settingsApi({ session }) {
    requireManager(session);
    return json({ settings: readSettings(db, config) });
  }

  function goLiveApi({ session }) {
    requireManager(session);
    return json({ go_live: goLiveStatus(config) });
  }

  function mustGet(id) {
    const order = getOrder(db, id);
    if (!order) throw new HttpError(404, 'Order not found.');
    return order;
  }

  function queryIds(url) {
    const many = [...url.searchParams.getAll('order_id'), ...url.searchParams.getAll('ids')];
    const split = many.flatMap((value) => String(value).split(','));
    return [...new Set(split.map((value) => value.trim()).filter(Boolean))];
  }

  async function guard(req, url, fallback, fn) {
    try {
      return await fn();
    } catch (err) {
      if (wantsJson(req, url) || !err.status || err.status >= 500) throw err;
      const joiner = fallback.includes('?') ? '&' : '?';
      return redirect(`${fallback}${joiner}error=${encodeURIComponent(err.code || 'generic')}`);
    }
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((err) => {
      if (res.headersSent) {
        res.end();
        return;
      }
      const status = err.status >= 400 && err.status < 600 ? err.status : 500;
      if (status === 500) console.error(err);
      const message = status === 500 || !err.expose ? 'Something went wrong.' : err.message;
      const url = new URL(req.url || '/', 'http://localhost');
      const accept = req.headers.accept || '';
      if (url.pathname.startsWith('/api/') || (accept.includes('application/json') && !accept.includes('text/html'))) {
        send(res, json({ error: message }, status));
        return;
      }
      send(res, html(renderError({ status, message, showPin: status === 403 }), status));
    });
  });
  server.appConfig = config;
  return server;
}
