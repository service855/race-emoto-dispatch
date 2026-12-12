import { HttpError } from './http.js';
import { getOrder, nowIso, recordActor } from './db.js';

export const HOLD_KINDS = {
  checked: 'Checked',
  paused: 'Paused',
  backordered: 'Backordered',
  held: 'Held',
};

export function isUnpaidHold(order) {
  const status = String(order?.payment_status || 'paid').toLowerCase();
  const blocked = status === 'unpaid' || status === 'pending' || status === 'draft';
  return blocked && !order?.payment_released_at;
}

export function activeHoldKind(order) {
  if (order?.hold_kind && HOLD_KINDS[order.hold_kind]) return order.hold_kind;
  const line = (order?.lines || []).find((item) => item.hold_kind && HOLD_KINDS[item.hold_kind]);
  return line ? line.hold_kind : null;
}

export function assertCanShip(order) {
  if (isUnpaidHold(order)) {
    throw new HttpError(409, 'Unpaid — Manager release required', 'unpaid');
  }
  const kind = activeHoldKind(order);
  if (kind) {
    throw new HttpError(409, `This order is ${HOLD_KINDS[kind].toLowerCase()}. Clear the hold before labelling or fulfilling.`, 'hold');
  }
}

export function shopifyHoldPayload(order) {
  const tags = [];
  const notes = [];
  if (order.hold_kind && HOLD_KINDS[order.hold_kind]) {
    tags.push(order.hold_kind === 'backordered' ? 'backorder' : order.hold_kind);
    notes.push(`${HOLD_KINDS[order.hold_kind]}: ${order.hold_reason || 'No reason given'}`);
    if (order.hold_until) notes.push(`Hold until ${String(order.hold_until).slice(0, 10)}`);
  }
  for (const line of order.lines || []) {
    if (!line.hold_kind || !HOLD_KINDS[line.hold_kind]) continue;
    tags.push(`line-${line.hold_kind}`);
    notes.push(`${line.sku || line.title}: ${HOLD_KINDS[line.hold_kind]} — ${line.hold_reason || 'No reason given'}`);
    if (line.hold_until) notes.push(`Hold until ${String(line.hold_until).slice(0, 10)}`);
  }
  if (isUnpaidHold(order)) {
    tags.push('unpaid');
    notes.push('Unpaid — Manager release required');
  }
  return { tags: [...new Set(tags)], note: notes.filter(Boolean).join('\n') };
}

export function shopifySerialPayload(order) {
  const lines = (order.lines || []).filter((line) => String(line.serial_number || '').trim());
  const note = lines.length
    ? `Serial numbers:\n${lines.map((line) => `${line.sku || line.title}: ${String(line.serial_number).trim()}`).join('\n')}`
    : '';
  const tags = lines.map((line) => `serial:${String(line.serial_number).trim().replace(/\s+/g, '')}`);
  return { note, tags };
}

export function shopifyOrderUpdate(order) {
  const hold = shopifyHoldPayload(order);
  const serials = shopifySerialPayload(order);
  const note = [hold.note, serials.note].filter(Boolean).join('\n\n');
  const tags = [...new Set([...hold.tags, ...serials.tags])];
  return {
    order: {
      id: order.id,
      note,
      tags: tags.join(', '),
    },
  };
}

function cleanKind(kind) {
  if (kind == null || kind === '' || kind === 'none') return null;
  if (!HOLD_KINDS[kind]) throw new HttpError(400, 'Choose Checked, Paused, Backordered, or Held.', 'hold');
  return kind;
}

function cleanUntil(value) {
  if (value == null || value === '') return null;
  const date = String(value).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new HttpError(400, 'Hold until must be a date.', 'hold');
  return date;
}

export function setOrderHold(db, orderId, fields, actor) {
  const order = must(db, orderId);
  if (order.state === 'dispatched') throw new HttpError(409, 'This order is already dispatched.', 'state');
  const kind = cleanKind(fields.kind || fields.hold_kind);
  const reason = String(fields.reason || fields.note || '').trim().slice(0, 500);
  if (kind && !reason) throw new HttpError(400, 'Add a reason note.', 'note');
  const until = cleanUntil(fields.until || fields.hold_until);
  const stamp = nowIso();
  db.prepare(`UPDATE orders SET hold_kind = ?, hold_reason = ?, hold_until = ?, hold_by = ?, hold_at = ?, updated_by = ?, updated_at = ? WHERE id = ?`)
    .run(kind, kind ? reason : null, kind ? until : null, kind ? actor : null, kind ? stamp : null, actor || null, stamp, orderId);
  return getOrder(db, orderId);
}

export function setLineHold(db, orderId, lineId, fields, actor) {
  const order = must(db, orderId);
  if (order.state === 'dispatched') throw new HttpError(409, 'This order is already dispatched.', 'state');
  const line = order.lines.find((item) => item.id === lineId);
  if (!line) throw new HttpError(404, 'That line is not on this order.');
  const kind = cleanKind(fields.kind || fields.hold_kind);
  const reason = String(fields.reason || fields.note || '').trim().slice(0, 500);
  if (kind && !reason) throw new HttpError(400, 'Add a reason note.', 'note');
  const until = cleanUntil(fields.until || fields.hold_until);
  const stamp = nowIso();
  db.prepare(`UPDATE line_items SET hold_kind = ?, hold_reason = ?, hold_until = ?, hold_by = ?, hold_at = ? WHERE id = ? AND order_id = ?`)
    .run(kind, kind ? reason : null, kind ? until : null, kind ? actor : null, kind ? stamp : null, lineId, orderId);
  recordActor(db, orderId, actor);
  return getOrder(db, orderId);
}

export function saveSerial(db, orderId, lineId, serial, actor) {
  const order = must(db, orderId);
  const line = order.lines.find((item) => item.id === lineId);
  if (!line) throw new HttpError(404, 'That line is not on this order.');
  const value = String(serial || '').trim().slice(0, 64);
  db.prepare('UPDATE line_items SET serial_number = ? WHERE id = ? AND order_id = ?').run(value || null, lineId, orderId);
  recordActor(db, orderId, actor);
  return getOrder(db, orderId);
}

export function saveSerialPhoto(db, orderId, lineId, filename) {
  const order = must(db, orderId);
  const line = order.lines.find((item) => item.id === lineId);
  if (!line) throw new HttpError(404, 'That line is not on this order.');
  db.prepare('UPDATE line_items SET serial_photo_path = ? WHERE id = ? AND order_id = ?').run(filename, lineId, orderId);
  return getOrder(db, orderId);
}

export function releasePayment(db, orderId, actor) {
  const order = must(db, orderId);
  if (!isUnpaidHold(order) && order.payment_released_at) return order;
  const stamp = nowIso();
  db.prepare(`UPDATE orders SET payment_released_at = ?, payment_released_by = ?, updated_by = ?, updated_at = ? WHERE id = ?`)
    .run(stamp, actor, actor, stamp, orderId);
  return getOrder(db, orderId);
}

export async function syncOrderToShopify(db, config, shopify, orderId) {
  const order = must(db, orderId);
  const payload = shopifyOrderUpdate(order);
  const live = Boolean(config.enableFulfillment) && order.source !== 'demo';
  if (!live) return { dryRun: true, shopifyWrite: false, payload };
  if (!shopify?.updateOrder) {
    throw new HttpError(409, 'Shopify fulfillment is turned on, but this board has no shop connection.', 'state');
  }
  await shopify.updateOrder(order.id, payload.order);
  return { dryRun: false, shopifyWrite: true, payload };
}

function must(db, id) {
  const order = getOrder(db, id);
  if (!order) throw new HttpError(404, 'Order not found.');
  return order;
}
