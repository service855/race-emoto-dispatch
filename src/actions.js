import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { CARRIERS, getCarrier, lodgeWithCarrier } from './carriers.js';
import {
  createSession,
  deleteSession,
  getManifest,
  getOrder,
  getSetting,
  listStaff,
  recordActor,
  nowIso,
  recomputeState,
  replaceStaff,
  safePhotoPath,
  setSetting,
  upsertShopifyOrder,
} from './db.js';
import { shopifyConfigured } from './config.js';
import { goLiveStatus } from './go-live.js';
import { buildFulfillmentPayload } from './shopify.js';
import { assertCanShip, shopifySerialPayload } from './workflow.js';
import {
  assertLoginRate,
  cleanName,
  newSessionId,
  noteLoginFailure,
  safeEqual,
} from './auth.js';
import { HttpError, isHeic, sniffImage } from './http.js';

export function presentOrder(order) {
  return {
    id: order.id,
    name: order.name,
    customer_name: order.customer_name,
    state: order.state,
    carrier: order.carrier,
    tracking_number: order.tracking_number,
    weight_grams: order.weight_grams,
    length_mm: order.length_mm,
    width_mm: order.width_mm,
    height_mm: order.height_mm,
    has_photo: Boolean(order.parcel_photo_path),
    attention_note: order.attention_note,
    label_queued_at: order.label_queued_at,
    manifest_id: order.manifest_id,
    lodged_at: order.lodged_at,
    fulfilled_at: order.fulfilled_at,
    shopify_fulfillment_id: order.shopify_fulfillment_id,
    source: order.source,
    created_at: order.created_at,
    updated_at: order.updated_at,
    updated_by: order.updated_by || null,
    express: Boolean(order.express),
    payment_status: order.payment_status || 'paid',
    payment_released_at: order.payment_released_at || null,
    payment_released_by: order.payment_released_by || null,
    hold_kind: order.hold_kind || null,
    hold_reason: order.hold_reason || null,
    hold_until: order.hold_until || null,
    hold_by: order.hold_by || null,
    hold_at: order.hold_at || null,
    lines: (order.lines || []).map((line) => ({
      id: line.id,
      title: line.title,
      sku: line.sku,
      variant: line.variant,
      quantity: line.quantity,
      image_url: line.image_url,
      picked: Boolean(line.picked),
      picked_by: line.picked_by || null,
      serial_number: line.serial_number || null,
      has_serial_photo: Boolean(line.serial_photo_path),
      hold_kind: line.hold_kind || null,
      hold_reason: line.hold_reason || null,
      hold_until: line.hold_until || null,
      hold_by: line.hold_by || null,
    })),
  };
}

export function readSettings(db, config) {
  return {
    staff: listStaff(db),
    default_carrier: getSetting(db, 'default_carrier', 'auspost'),
    label_format: getSetting(db, 'label_format', '4x6'),
    scan_enabled: getSetting(db, 'scan_enabled', '1') !== '0',
    fulfillment_enabled: Boolean(config.enableFulfillment),
    mode: getSetting(db, 'mode', 'demo'),
    sync_error: getSetting(db, 'sync_error', ''),
    sender_name: config.senderName,
    return_address_set: Boolean(String(config.returnAddress || '').trim()),
    shop_connected: shopifyConfigured(config),
    returns_url: config.returnsUrl || '',
    go_live: checklist(config),
  };
}

function shopifyConnectionDetail(status) {
  if (status.shopify.auth_mode === 'client_credentials') {
    return 'Dev Dashboard client credentials. Live orders.';
  }
  if (status.shopify.auth_mode === 'static') return 'Admin token is set. Live orders.';
  return 'No admin token or client credentials. Demo catalogue.';
}

function checklist(config) {
  const status = goLiveStatus(config);
  return {
    scopes: status.shopify.scopes,
    items: [
      {
        label: 'Shopify shop',
        ok: status.shopify.shop_matches,
        detail: status.shopify.shop_matches
          ? `${status.shopify.shop} matches khaxtt-hz.`
          : `Expected khaxtt-hz.myshopify.com. Current shop is ${status.shopify.shop || 'unset'}.`,
      },
      {
        label: 'Shopify connection',
        ok: status.shopify.connected,
        detail: shopifyConnectionDetail(status),
      },
      {
        label: 'Shopify fulfillment',
        ok: status.shopify.fulfillment === 'dry-run' || status.shopify.fulfillment === 'live',
        detail: status.shopify.fulfillment === 'live'
          ? 'Live writes are on. Fulfilled orders are sent to Shopify.'
          : 'Dry-run. Mark fulfilled shows the payload and does not write.',
      },
      {
        label: 'MyPost Business',
        ok: true,
        detail: status.mypost.mode === 'api'
          ? 'API credentials are saved.'
          : 'CSV / demo. Export the batch file until the MyPost account is connected.',
      },
      {
        label: 'Sender address',
        ok: !status.sender.return_address_set,
        detail: status.sender.return_address_set
          ? 'RETURN_ADDRESS is set and will be the first sender line on labels and the CSV.'
          : 'RETURN_ADDRESS is blank. Labels and the CSV use the sender name only.',
      },
    ],
  };
}

export function login(db, config, fields, ip) {
  assertLoginRate(ip);
  const password = String(fields.password || '');
  if (!safeEqual(password, config.teamPassword)) {
    noteLoginFailure(ip);
    throw new HttpError(401, 'That team password is not right.', 'password');
  }
  const name = cleanName(fields.name);
  if (!name) throw new HttpError(400, 'Enter your name.', 'name');
  const role = fields.role === 'manager' ? 'manager' : fields.role === 'packer' || !fields.role ? 'packer' : null;
  if (!role) throw new HttpError(400, 'Choose Pick n Pack or Dispatch Manager.');
  let managerUnlocked = 0;
  if (role === 'manager') {
    if (!safeEqual(String(fields.pin || ''), String(config.managerPin))) {
      noteLoginFailure(ip);
      throw new HttpError(403, 'Manager PIN is required.', 'pin');
    }
    managerUnlocked = 1;
  }
  const id = newSessionId();
  const createdAt = nowIso();
  const expiresAt = new Date(Date.now() + 12 * 60 * 60 * 1000).toISOString();
  createSession(db, { id, name, role, managerUnlocked, createdAt, expiresAt });
  return { id, name, role, managerUnlocked: Boolean(managerUnlocked) };
}

export function switchRole(db, config, session, fields) {
  const role = fields.role === 'manager' ? 'manager' : 'packer';
  if (role === 'packer') {
    db.prepare('UPDATE sessions SET role = ? WHERE id = ?').run('packer', session.id);
    return { role: 'packer' };
  }
  if (!session.manager_unlocked && !safeEqual(String(fields.pin || ''), String(config.managerPin))) {
    throw new HttpError(403, 'Manager PIN is required.', 'pin');
  }
  db.prepare('UPDATE sessions SET role = ?, manager_unlocked = 1 WHERE id = ?').run('manager', session.id);
  return { role: 'manager' };
}

export function logout(db, session) {
  if (session) deleteSession(db, session.id);
}

export function setPicked(db, orderId, lineId, picked, actor = null) {
  const order = mustOrder(db, orderId);
  assertOpen(order);
  if (order.state === 'needs_attention') {
    throw new HttpError(409, 'Clear the attention flag before changing the pick list.', 'state');
  }
  const line = order.lines.find((item) => item.id === lineId);
  if (!line) throw new HttpError(404, 'That line is not on this order.');
  db.prepare('UPDATE line_items SET picked = ?, picked_by = ? WHERE id = ? AND order_id = ?')
    .run(picked ? 1 : 0, picked ? (actor || null) : null, lineId, orderId);
  if (actor) recordActor(db, orderId, actor);
  const next = getOrder(db, orderId);
  const all = next.lines.length > 0 && next.lines.every((item) => item.picked);
  if (!all && next.label_queued_at) {
    db.prepare('UPDATE orders SET label_queued_at = NULL WHERE id = ?').run(orderId);
    db.prepare(`UPDATE print_jobs SET status = 'cancelled' WHERE order_id = ? AND status = 'queued'`).run(orderId);
  }
  return recomputeState(db, orderId);
}

export function saveParcelPhoto(db, config, orderId, buffer) {
  const order = mustOrder(db, orderId);
  assertCanShip(order);
  if (order.state === 'dispatched') throw new HttpError(409, 'This order is already dispatched.', 'state');
  if (!buffer || !buffer.length) throw new HttpError(400, 'Choose a photo first.', 'photo');
  const mime = sniffImage(buffer);
  if (!mime) {
    if (isHeic(buffer)) throw new HttpError(400, 'This photo is HEIC. Retake it, or set the phone camera to Most Compatible so it sends a JPEG.', 'heic');
    throw new HttpError(400, 'Upload a JPEG, PNG, or WebP photo of the packed parcel.', 'image');
  }
  const ext = mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : mime === 'image/gif' ? 'gif' : 'jpg';
  const filename = `${orderId}.${ext}`;
  writeFileSync(safePhotoPath(config, filename), buffer);
  db.prepare('UPDATE orders SET parcel_photo_path = ?, photo_mime = ?, updated_at = ? WHERE id = ?')
    .run(filename, mime, nowIso(), orderId);
  if (order.state === 'needs_attention') return getOrder(db, orderId);
  return recomputeState(db, orderId);
}

export function saveTracking(db, orderId, fields) {
  const order = mustOrder(db, orderId);
  if (order.state === 'dispatched') throw new HttpError(409, 'This order is already dispatched.', 'state');
  const tracking = String(fields.tracking_number ?? fields.tracking ?? '').trim();
  if (tracking.length > 64) throw new HttpError(400, 'Tracking number is too long.');
  const carrier = String(fields.carrier || order.carrier || getSetting(db, 'default_carrier', 'auspost'));
  assertCarrier(carrier);
  db.prepare('UPDATE orders SET tracking_number = ?, carrier = ?, updated_at = ? WHERE id = ?')
    .run(tracking || null, carrier, nowIso(), orderId);
  return getOrder(db, orderId);
}

export function queueLabel(db, orderId, fields) {
  const order = mustOrder(db, orderId);
  assertCanShip(order);
  assertOpen(order);
  if (order.state === 'needs_attention') throw new HttpError(409, 'Clear the attention flag before queueing a label.', 'state');
  const all = order.lines.length > 0 && order.lines.every((line) => line.picked);
  if (!all) throw new HttpError(400, 'Tick every line on the pick list first.', 'pick');
  if (!order.parcel_photo_path) throw new HttpError(400, 'Add a photo of the packed parcel first.', 'photo');
  const carrier = String(fields.carrier || order.carrier || getSetting(db, 'default_carrier', 'auspost'));
  assertCarrier(carrier);
  const stamp = nowIso();
  const format = fields.format === 'a4' || fields.label_format === 'a4' ? 'a4' : getSetting(db, 'label_format', '4x6');
  db.prepare(`UPDATE orders SET carrier = ?, label_queued_at = COALESCE(label_queued_at, ?), state = 'label_ready', updated_at = ? WHERE id = ?`)
    .run(carrier, stamp, stamp, orderId);
  const existing = db.prepare(`SELECT id FROM print_jobs WHERE order_id = ? AND status = 'queued'`).get(orderId);
  if (!existing) {
    db.prepare(`INSERT INTO print_jobs (order_id, format, status, created_at) VALUES (?, ?, 'queued', ?)`).run(orderId, format, stamp);
  }
  return getOrder(db, orderId);
}

export function updateOrder(db, orderId, fields) {
  const order = mustOrder(db, orderId);
  if (order.state === 'dispatched') throw new HttpError(409, 'This order is already dispatched.', 'state');
  const carrier = fields.carrier == null || fields.carrier === ''
    ? order.carrier
    : String(fields.carrier);
  if (carrier) assertCarrier(carrier);
  const tracking = fields.tracking_number != null || fields.tracking != null
    ? String(fields.tracking_number ?? fields.tracking ?? '').trim()
    : order.tracking_number;
  if (tracking && tracking.length > 64) throw new HttpError(400, 'Tracking number is too long.');
  const weight = numberField(fields.weight_grams, order.weight_grams, 1, 50000, 'Weight');
  const length = numberField(fields.length_mm, order.length_mm, 1, 3000, 'Length');
  const width = numberField(fields.width_mm, order.width_mm, 1, 3000, 'Width');
  const height = numberField(fields.height_mm, order.height_mm, 1, 3000, 'Height');
  db.prepare(`UPDATE orders SET carrier = ?, tracking_number = ?, weight_grams = ?, length_mm = ?, width_mm = ?, height_mm = ?, updated_at = ? WHERE id = ?`)
    .run(carrier || null, tracking || null, weight, length, width, height, nowIso(), orderId);
  return getOrder(db, orderId);
}

export function flagOrder(db, orderId, note) {
  const order = mustOrder(db, orderId);
  if (order.state === 'dispatched') throw new HttpError(409, 'Dispatched orders stay in the fulfilled list.', 'state');
  const text = String(note || '').trim().slice(0, 500);
  if (!text) throw new HttpError(400, 'Add a short note so the packer knows what to fix.', 'note');
  db.prepare(`UPDATE orders SET state = 'needs_attention', attention_note = ?, updated_at = ? WHERE id = ?`)
    .run(text, nowIso(), orderId);
  return getOrder(db, orderId);
}

export function unflagOrder(db, orderId) {
  const order = mustOrder(db, orderId);
  if (order.state !== 'needs_attention') return order;
  db.prepare(`UPDATE orders SET state = 'unfulfilled', attention_note = NULL, updated_at = ? WHERE id = ?`).run(nowIso(), orderId);
  return recomputeState(db, orderId);
}

export function recordLocalDispatch(db, orderId) {
  const order = mustOrder(db, orderId);
  if (order.state === 'needs_attention') throw new HttpError(409, 'Clear the attention flag first.', 'state');
  if (!String(order.tracking_number || '').trim()) throw new HttpError(400, 'Add a tracking number before fulfilling.', 'tracking');
  if (order.state === 'dispatched') return order;
  const stamp = nowIso();
  db.prepare(`UPDATE orders SET state = 'dispatched', fulfilled_at = COALESCE(fulfilled_at, ?), updated_at = ? WHERE id = ?`)
    .run(stamp, stamp, orderId);
  return getOrder(db, orderId);
}

export function createManifests(db, session, orderIds, config = {}) {
  if (!orderIds.length) throw new HttpError(400, 'Select at least one label-ready order.', 'select');
  const orders = orderIds.map((id) => {
    const order = mustOrder(db, id);
    if (order.state !== 'label_ready') throw new HttpError(400, `${order.name} is not label ready.`, 'state');
    if (!order.carrier) throw new HttpError(400, `${order.name} has no carrier.`, 'carrier');
    if (order.manifest_id) {
      const existing = db.prepare('SELECT lodged_at FROM manifests WHERE id = ?').get(order.manifest_id);
      if (existing && !existing.lodged_at) throw new HttpError(409, `${order.name} is already on an open manifest.`, 'state');
    }
    return order;
  });
  const groups = new Map();
  for (const order of orders) {
    if (!groups.has(order.carrier)) groups.set(order.carrier, []);
    groups.get(order.carrier).push(order);
  }
  const created = [];
  const stamp = nowIso();
  const insertManifest = db.prepare('INSERT INTO manifests (id, carrier, created_by, created_at, lodged_at) VALUES (?, ?, ?, ?, NULL)');
  const link = db.prepare('INSERT INTO manifest_orders (manifest_id, order_id) VALUES (?, ?)');
  const mark = db.prepare('UPDATE orders SET manifest_id = ?, updated_at = ? WHERE id = ?');
  for (const [carrier, group] of groups) {
    const id = `m${Date.now().toString(36)}${randomBytes(3).toString('hex')}`;
    insertManifest.run(id, carrier, session.name, stamp);
    for (const order of group) {
      link.run(id, order.id);
      mark.run(id, stamp, order.id);
    }
    created.push({
      id,
      carrier,
      count: group.length,
      adapter: lodgeWithCarrier(carrier, group, config),
    });
  }
  return created;
}

export function lodgeManifest(db, manifestId, config = {}) {
  const manifest = getManifest(db, manifestId);
  if (!manifest) throw new HttpError(404, 'Manifest not found.');
  if (manifest.lodged_at) {
    return { manifest, alreadyLodged: true, adapter: lodgeWithCarrier(manifest.carrier, manifest.orders, config) };
  }
  const stamp = nowIso();
  db.prepare('UPDATE manifests SET lodged_at = ? WHERE id = ? AND lodged_at IS NULL').run(stamp, manifestId);
  db.prepare('UPDATE orders SET lodged_at = ? WHERE manifest_id = ?').run(stamp, manifestId);
  const next = getManifest(db, manifestId);
  return { manifest: next, alreadyLodged: false, adapter: lodgeWithCarrier(next.carrier, next.orders, config) };
}

export async function fulfillOrder(db, config, shopify, orderId) {
  const order = mustOrder(db, orderId);
  assertCanShip(order);
  if (order.state === 'needs_attention') throw new HttpError(409, 'Clear the attention flag before fulfilling.', 'state');
  const orderUpdate = shopifySerialPayload(order);
  const payload = buildFulfillmentPayload({
    ...order,
    shopify_fulfillment_order_id: order.shopify_fulfillment_order_id || `gid://shopify/FulfillmentOrder/${order.id}`,
  });
  if (order.shopify_fulfillment_id) {
    const stored = order.fulfillment_payload_json ? JSON.parse(order.fulfillment_payload_json) : payload;
    return {
      ok: true,
      dryRun: false,
      shopifyWrite: false,
      alreadyFulfilled: true,
      fulfillmentId: order.shopify_fulfillment_id,
      orderState: order.state,
      payload: stored,
      orderUpdate,
    };
  }
  if (!config.enableFulfillment) {
    return {
      ok: true,
      dryRun: true,
      shopifyWrite: false,
      alreadyFulfilled: false,
      fulfillmentId: null,
      orderState: order.state,
      payload,
      orderUpdate,
    };
  }
  if (order.source !== 'demo' && !order.shopify_fulfillment_order_id && shopify?.getFulfillmentOrders) {
    const list = await shopify.getFulfillmentOrders(order.id);
    const open = (list || []).find((item) => item.status === 'open' || item.status === 'in_progress') || (list || [])[0];
    if (!open) throw new HttpError(409, 'Shopify has no fulfillment order for this order yet.', 'state');
    db.prepare('UPDATE orders SET shopify_fulfillment_order_id = ? WHERE id = ?').run(String(open.id), order.id);
    payload.fulfillment.line_items_by_fulfillment_order[0].fulfillment_order_id = String(open.id);
  }
  const claim = randomBytes(8).toString('hex');
  const claimed = db.prepare(`UPDATE orders SET fulfillment_claim = ? WHERE id = ? AND shopify_fulfillment_id IS NULL AND fulfillment_claim IS NULL`)
    .run(claim, orderId);
  if (claimed.changes === 0) {
    const again = getOrder(db, orderId);
    if (again?.shopify_fulfillment_id) {
      const stored = again.fulfillment_payload_json ? JSON.parse(again.fulfillment_payload_json) : payload;
      return {
        ok: true,
        dryRun: false,
        shopifyWrite: false,
        alreadyFulfilled: true,
        fulfillmentId: again.shopify_fulfillment_id,
        orderState: again.state,
        payload: stored,
      };
    }
    throw new HttpError(409, 'A fulfillment for this order is already in progress.', 'state');
  }
  try {
    if (!shopify?.createFulfillment) {
      throw new HttpError(409, 'Shopify fulfillment is turned on, but this board has no shop connection.', 'state');
    }
    if (shopify.updateOrder && (orderUpdate.note || orderUpdate.tags.length)) {
      await shopify.updateOrder(order.id, { note: orderUpdate.note, tags: orderUpdate.tags.join(', ') });
    }
    const result = await shopify.createFulfillment(payload);
    const fulfillmentId = String(result?.fulfillment?.id || '');
    if (!fulfillmentId) throw new HttpError(502, 'Shopify did not return a fulfillment id.');
    const stamp = nowIso();
    db.prepare(`UPDATE orders SET shopify_fulfillment_id = ?, state = 'dispatched', fulfilled_at = ?, fulfillment_payload_json = ?, fulfillment_claim = NULL, updated_at = ? WHERE id = ? AND fulfillment_claim = ?`)
      .run(fulfillmentId, stamp, JSON.stringify(payload), stamp, orderId, claim);
    return {
      ok: true,
      dryRun: false,
      shopifyWrite: true,
      alreadyFulfilled: false,
      fulfillmentId,
      orderState: 'dispatched',
      payload,
      orderUpdate,
    };
  } catch (err) {
    db.prepare('UPDATE orders SET fulfillment_claim = NULL WHERE id = ? AND fulfillment_claim = ?').run(orderId, claim);
    throw err;
  }
}

export async function syncOrders(db, config, shopify) {
  if (!shopifyConfigured(config) || !shopify?.listUnfulfilled) {
    return { mode: 'demo', upserts: 0 };
  }
  try {
    const remote = await shopify.listUnfulfilled();
    for (const order of remote) upsertShopifyOrder(db, order);
    setSetting(db, 'mode', 'shopify');
    setSetting(db, 'sync_error', '');
    return { mode: 'shopify', upserts: remote.length };
  } catch {
    setSetting(db, 'sync_error', 'Shopify could not be reached. Saved orders are still on this board.');
    throw new HttpError(502, 'Shopify could not be reached. Saved orders are still on this board.');
  }
}

export function saveSettings(db, fields) {
  const carrier = String(fields.default_carrier || 'auspost');
  assertCarrier(carrier);
  const format = fields.label_format === 'a4' ? 'a4' : '4x6';
  setSetting(db, 'default_carrier', carrier);
  setSetting(db, 'label_format', format);
  if (fields.scan_enabled != null) setSetting(db, 'scan_enabled', flagOn(fields.scan_enabled) ? '1' : '0');
  if (fields.staff != null) {
    const names = String(fields.staff).split(/\n|,/).map((item) => item.trim()).filter(Boolean);
    const clean = [];
    for (const name of names) {
      const ok = cleanName(name);
      if (!ok) throw new HttpError(400, 'Team names are first names only.', 'name');
      if (!clean.some((item) => item.toLowerCase() === ok.toLowerCase())) clean.push(ok);
    }
    if (!clean.length) throw new HttpError(400, 'Keep at least one name on the team list.', 'name');
    replaceStaff(db, clean);
  }
}

export { recordActor };

function mustOrder(db, id) {
  const order = getOrder(db, id);
  if (!order) throw new HttpError(404, 'Order not found.');
  return order;
}

function assertOpen(order) {
  if (order.state === 'dispatched') throw new HttpError(409, 'This order is already dispatched.', 'state');
}

function numberField(value, current, min, max, label) {
  if (value == null || value === '') return current == null ? null : current;
  const n = Number(value);
  if (!Number.isFinite(n)) throw new HttpError(400, `${label} must be a number.`);
  const int = Math.round(n);
  if (int < min || int > max) throw new HttpError(400, `${label} must be between ${min} and ${max}.`);
  return int;
}

function assertCarrier(id) {
  if (!CARRIERS.some((carrier) => carrier.id === id)) throw new HttpError(400, 'Choose a carrier.', 'carrier');
}

export function carrierChoices() {
  return CARRIERS;
}

export function companyFor(id) {
  return getCarrier(id).company;
}

function flagOn(value) {
  if (Array.isArray(value)) return value.some((item) => item === '1' || item === 'on' || item === 'true' || item === true);
  return value === true || value === 1 || value === '1' || value === 'true' || value === 'on';
}
