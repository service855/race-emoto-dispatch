import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { demoOrders } from './demo.js';
import { HttpError } from './http.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export function nowIso() {
  return new Date().toISOString();
}

export function openDatabase(config) {
  mkdirSync(dirname(config.databasePath), { recursive: true });
  mkdirSync(join(config.dataDir, 'photos'), { recursive: true });
  const db = new DatabaseSync(config.databasePath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 3000;
    CREATE TABLE IF NOT EXISTS staff (
      name TEXT PRIMARY KEY,
      position INTEGER NOT NULL DEFAULT 0,
      active INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      role TEXT NOT NULL,
      manager_unlocked INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      customer_name TEXT NOT NULL,
      state TEXT NOT NULL,
      carrier TEXT,
      tracking_number TEXT,
      weight_grams INTEGER,
      length_mm INTEGER,
      width_mm INTEGER,
      height_mm INTEGER,
      parcel_photo_path TEXT,
      photo_mime TEXT,
      attention_note TEXT,
      label_queued_at TEXT,
      manifest_id TEXT,
      lodged_at TEXT,
      fulfilled_at TEXT,
      shopify_fulfillment_id TEXT,
      shopify_fulfillment_order_id TEXT,
      fulfillment_payload_json TEXT,
      fulfillment_claim TEXT,
      source TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS line_items (
      id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL,
      title TEXT NOT NULL,
      sku TEXT,
      variant TEXT,
      quantity INTEGER NOT NULL,
      image_url TEXT,
      picked INTEGER NOT NULL DEFAULT 0,
      position INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS print_jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id TEXT NOT NULL,
      format TEXT NOT NULL,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS manifests (
      id TEXT PRIMARY KEY,
      carrier TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      lodged_at TEXT
    );
    CREATE TABLE IF NOT EXISTS manifest_orders (
      manifest_id TEXT NOT NULL,
      order_id TEXT NOT NULL,
      PRIMARY KEY (manifest_id, order_id)
    );
  `);
  ensureColumns(db);
  seedStaffAndSettings(db, config);
  return db;
}

function ensureColumns(db) {
  const add = (table, column, type) => {
    const columns = db.prepare(`PRAGMA table_info(${table})`).all();
    if (!columns.some((item) => item.name === column)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
    }
  };
  add('orders', 'updated_by', 'TEXT');
  add('orders', 'ship_address1', 'TEXT');
  add('orders', 'ship_address2', 'TEXT');
  add('orders', 'ship_suburb', 'TEXT');
  add('orders', 'ship_state', 'TEXT');
  add('orders', 'ship_postcode', 'TEXT');
  add('orders', 'ship_email', 'TEXT');
  add('orders', 'ship_phone', 'TEXT');
  add('orders', 'express', 'INTEGER');
  add('orders', 'payment_status', 'TEXT');
  add('orders', 'payment_released_at', 'TEXT');
  add('orders', 'payment_released_by', 'TEXT');
  add('orders', 'hold_kind', 'TEXT');
  add('orders', 'hold_reason', 'TEXT');
  add('orders', 'hold_until', 'TEXT');
  add('orders', 'hold_by', 'TEXT');
  add('orders', 'hold_at', 'TEXT');
  add('line_items', 'picked_by', 'TEXT');
  add('line_items', 'hold_kind', 'TEXT');
  add('line_items', 'hold_reason', 'TEXT');
  add('line_items', 'hold_until', 'TEXT');
  add('line_items', 'hold_by', 'TEXT');
  add('line_items', 'hold_at', 'TEXT');
  add('line_items', 'serial_number', 'TEXT');
  add('line_items', 'serial_photo_path', 'TEXT');
  db.exec(`CREATE TABLE IF NOT EXISTS returns (
    id TEXT PRIMARY KEY,
    order_name TEXT,
    customer_name TEXT,
    reason TEXT NOT NULL,
    status TEXT NOT NULL,
    created_by TEXT,
    created_at TEXT NOT NULL
  )`);
}

export function recordActor(db, orderId, name) {
  if (!orderId || !name) return;
  db.prepare('UPDATE orders SET updated_by = ?, updated_at = ? WHERE id = ?').run(String(name).slice(0, 60), nowIso(), orderId);
}

function seedStaffAndSettings(db, config) {
  const staffCount = db.prepare('SELECT COUNT(*) AS n FROM staff').get().n;
  if (staffCount === 0) {
    const insert = db.prepare('INSERT INTO staff (name, position, active) VALUES (?, ?, 1)');
    config.staffNames.forEach((name, index) => insert.run(name, index));
  }
  const defaults = {
    default_carrier: 'auspost',
    label_format: '4x6',
    scan_enabled: '1',
    mode: 'demo',
    sync_error: '',
  };
  const insert = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
  for (const [key, value] of Object.entries(defaults)) insert.run(key, value);
}

export function seedDemo(db, config) {
  if (db.prepare('SELECT COUNT(*) AS n FROM orders').get().n > 0) return;
  const insertOrder = db.prepare(`INSERT INTO orders (
    id, name, customer_name, state, carrier, tracking_number, weight_grams, length_mm, width_mm, height_mm,
    parcel_photo_path, photo_mime, attention_note, label_queued_at, manifest_id, lodged_at, fulfilled_at,
    shopify_fulfillment_id, shopify_fulfillment_order_id, fulfillment_payload_json, fulfillment_claim,
    source, created_at, updated_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, NULL, ?, NULL, NULL, 'demo', ?, ?)`);
  const insertLine = db.prepare(`INSERT INTO line_items (
    id, order_id, title, sku, variant, quantity, image_url, picked, position
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const insertJob = db.prepare(`INSERT INTO print_jobs (order_id, format, status, created_at) VALUES (?, '4x6', 'queued', ?)`);
  db.exec('BEGIN');
  try {
    for (const order of demoOrders()) {
      const photo = copyDemoPhoto(config, order.id, order.photo);
      insertOrder.run(
        order.id,
        order.name,
        order.customer_name,
        order.state,
        order.carrier,
        order.tracking_number,
        order.weight_grams,
        order.length_mm,
        order.width_mm,
        order.height_mm,
        photo?.path || null,
        photo?.mime || null,
        order.attention_note,
        order.label_queued_at,
        order.fulfilled_at,
        `gid://shopify/FulfillmentOrder/${order.id}`,
        order.created_at,
        order.created_at,
      );
      order.lines.forEach((item, index) => {
        insertLine.run(item.id, order.id, item.title, item.sku, item.variant, item.quantity, item.image, item.picked, index);
      });
      if (order.queued) insertJob.run(order.id, order.label_queued_at || order.created_at);
      if (order.express || order.payment_status || order.hold_kind) {
        db.prepare(`UPDATE orders SET express = ?, payment_status = ?, hold_kind = ?, hold_reason = ?, hold_until = ?, hold_by = ?, hold_at = ?, updated_by = ? WHERE id = ?`)
          .run(order.express ? 1 : 0, order.payment_status || 'paid', order.hold_kind || null, order.hold_reason || null, order.hold_until || null, order.hold_by || null, order.hold_at || null, order.hold_by || null, order.id);
      }
    }
    db.exec('COMMIT');
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* already closed */ }
    throw err;
  }
}

function copyDemoPhoto(config, orderId, sourceName) {
  if (!sourceName) return null;
  const source = join(root, 'public', 'demo', sourceName);
  const filename = `${orderId}.jpg`;
  const dest = safePhotoPath(config, filename);
  if (!existsSync(source)) return null;
  copyFileSync(source, dest);
  return { path: filename, mime: 'image/jpeg' };
}

export function safePhotoPath(config, filename) {
  const folder = resolve(config.dataDir, 'photos');
  mkdirSync(folder, { recursive: true });
  const file = resolve(folder, basename(String(filename || '')));
  if (!file.startsWith(folder + sep)) throw new HttpError(400, 'Invalid photo.');
  return file;
}

export function getSetting(db, key, fallback = '') {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : fallback;
}

export function setSetting(db, key, value) {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, String(value ?? ''));
}

export function listStaff(db) {
  return db.prepare('SELECT name FROM staff WHERE active = 1 ORDER BY position ASC, name COLLATE NOCASE ASC').all().map((row) => row.name);
}

export function replaceStaff(db, names) {
  db.exec('BEGIN');
  try {
    db.prepare('DELETE FROM staff').run();
    const insert = db.prepare('INSERT INTO staff (name, position, active) VALUES (?, ?, 1)');
    names.forEach((name, index) => insert.run(name, index));
    db.exec('COMMIT');
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* ignore */ }
    throw err;
  }
}

export function createSession(db, session) {
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(nowIso());
  db.prepare(`INSERT INTO sessions (id, name, role, manager_unlocked, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)`)
    .run(session.id, session.name, session.role, session.managerUnlocked ? 1 : 0, session.createdAt, session.expiresAt);
}

export function getSession(db, id) {
  if (!id) return null;
  const row = db.prepare('SELECT * FROM sessions WHERE id = ?').get(id);
  if (!row) return null;
  if (row.expires_at < nowIso()) {
    db.prepare('DELETE FROM sessions WHERE id = ?').run(id);
    return null;
  }
  return row;
}

export function deleteSession(db, id) {
  db.prepare('DELETE FROM sessions WHERE id = ?').run(id);
}

export function countOrders(db) {
  return db.prepare('SELECT COUNT(*) AS n FROM orders').get().n;
}

function attachLines(db, orders) {
  if (!orders.length) return orders;
  const lines = db.prepare('SELECT * FROM line_items ORDER BY position ASC, id ASC').all();
  const byOrder = new Map();
  for (const line of lines) {
    if (!byOrder.has(line.order_id)) byOrder.set(line.order_id, []);
    byOrder.get(line.order_id).push(line);
  }
  for (const order of orders) order.lines = byOrder.get(order.id) || [];
  return orders;
}

export function getOrder(db, id) {
  const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
  if (!order) return null;
  attachLines(db, [order]);
  return order;
}

export function listOrders(db) {
  const orders = db.prepare('SELECT * FROM orders').all();
  return attachLines(db, orders);
}

export function recomputeState(db, id) {
  const order = getOrder(db, id);
  if (!order) return null;
  if (order.state === 'dispatched' || order.state === 'needs_attention') return order;
  const any = order.lines.some((line) => line.picked);
  const all = order.lines.length > 0 && order.lines.every((line) => line.picked);
  let state = 'unfulfilled';
  if (order.label_queued_at && all && order.parcel_photo_path) state = 'label_ready';
  else if (all && order.parcel_photo_path) state = 'packed';
  else if (any) state = 'picking';
  if (state !== order.state) {
    db.prepare('UPDATE orders SET state = ?, updated_at = ? WHERE id = ?').run(state, nowIso(), id);
  }
  return getOrder(db, id);
}

export function upsertShopifyOrder(db, order) {
  const existing = db.prepare('SELECT id FROM orders WHERE id = ?').get(order.id);
  const stamp = nowIso();
  if (!existing) {
    db.prepare(`INSERT INTO orders (
      id, name, customer_name, state, source, created_at, updated_at, shopify_fulfillment_order_id
    ) VALUES (?, ?, ?, 'unfulfilled', 'shopify', ?, ?, NULL)`).run(
      order.id,
      order.name,
      order.customerName,
      order.createdAt || stamp,
      stamp,
    );
  } else {
    db.prepare('UPDATE orders SET name = ?, customer_name = ?, updated_at = ? WHERE id = ?')
      .run(order.name, order.customerName, stamp, order.id);
  }
  if (order.shipping) {
    db.prepare(`UPDATE orders SET ship_address1 = ?, ship_address2 = ?, ship_suburb = ?, ship_state = ?, ship_postcode = ?, ship_email = ?, ship_phone = ? WHERE id = ?`)
      .run(
        order.shipping.address1 || null,
        order.shipping.address2 || null,
        order.shipping.suburb || null,
        order.shipping.state || null,
        order.shipping.postcode || null,
        order.shipping.email || null,
        order.shipping.phone || null,
        order.id,
      );
  }
  order.lines.forEach((line, index) => {
    const have = db.prepare('SELECT id FROM line_items WHERE id = ?').get(line.id);
    if (!have) {
      db.prepare(`INSERT INTO line_items (id, order_id, title, sku, variant, quantity, image_url, picked, position)
        VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)`).run(
        line.id, order.id, line.title, line.sku || '', line.variant || '', line.quantity || 1, line.imageUrl || '', index,
      );
    } else {
      db.prepare(`UPDATE line_items SET title = ?, sku = ?, variant = ?, quantity = ?,
        image_url = CASE WHEN ? != '' THEN ? ELSE image_url END WHERE id = ?`).run(
        line.title, line.sku || '', line.variant || '', line.quantity || 1, line.imageUrl || '', line.imageUrl || '', line.id,
      );
    }
  });
}

export function listPrintQueue(db) {
  const rows = db.prepare(`SELECT order_id, format, created_at FROM print_jobs WHERE status = 'queued' ORDER BY created_at ASC`).all();
  return rows.map((row) => {
    const order = getOrder(db, row.order_id);
    return order ? { ...order, print_format: row.format, print_queued_at: row.created_at } : null;
  }).filter(Boolean);
}

export function getManifest(db, id) {
  const manifest = db.prepare('SELECT * FROM manifests WHERE id = ?').get(id);
  if (!manifest) return null;
  const links = db.prepare('SELECT order_id FROM manifest_orders WHERE manifest_id = ?').all(id);
  manifest.orders = links.map((link) => getOrder(db, link.order_id)).filter(Boolean);
  return manifest;
}

export function listReturns(db) {
  return db.prepare('SELECT * FROM returns ORDER BY created_at DESC').all();
}

export function addReturn(db, fields, actor) {
  const reason = String(fields.reason || '').trim().slice(0, 500);
  if (!reason) {
    const error = new HttpError(400, 'Add a reason note.', 'note');
    throw error;
  }
  const id = `ret-${Date.now().toString(36)}`;
  const stamp = nowIso();
  db.prepare(`INSERT INTO returns (id, order_name, customer_name, reason, status, created_by, created_at) VALUES (?, ?, ?, ?, 'open', ?, ?)`)
    .run(id, String(fields.order_name || fields.orderName || '').trim().slice(0, 40), String(fields.customer_name || fields.customerName || '').trim().slice(0, 80), reason, actor || null, stamp);
  return listReturns(db);
}

export function listManifests(db) {
  const manifests = db.prepare('SELECT * FROM manifests ORDER BY created_at DESC').all();
  return manifests.map((manifest) => getManifest(db, manifest.id));
}
