import { CARRIERS, getCarrier } from './carriers.js';
import { centimetres, escapeHtml, errorText, formatWhen, kilograms, stateLabel } from './format.js';
import { safeImageUrl } from './http.js';
import { HOLD_KINDS, isUnpaidHold } from './workflow.js';

const NOTICES = {
  photo: 'Parcel photo saved.',
  tracking: 'Tracking saved.',
  flagged: 'Flagged for attention.',
  cleared: 'Flag cleared. The order is back in its pick state.',
  saved: 'Order updated.',
  lodged: 'Manifest marked lodged.',
  local: 'Recorded as dispatched on this board. Shopify was not updated.',
  settings: 'Settings saved.',
  sync: 'Order list refreshed.',
  role: 'Signed in to Dispatch Manager.',
  hold: 'Hold saved.',
  serial: 'Serial saved.',
  release: 'Unpaid order released for packing.',
  return: 'Return logged.',
  manifest: 'Manifest created. Print it, then mark the batch lodged.',
};

function doc({ title, body, klass = '' }) {
  return `<!doctype html>
<html lang="en-AU">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex, nofollow">
<meta name="theme-color" content="#0B0B0C">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="black">
<meta name="apple-mobile-web-app-title" content="REM Dispatch">
<title>${escapeHtml(title)}</title>
<link rel="manifest" href="/manifest.json">
<link rel="icon" href="/favicon.png" type="image/png">
<link rel="apple-touch-icon" href="/icons/icon-192.png">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Montserrat:wght@500;600;700&family=Oswald:wght@600;700&display=swap">
<link rel="stylesheet" href="/assets/app.css">
</head>
<body class="${klass}">
${body}
<script src="/assets/app.js" defer></script>
</body>
</html>`;
}

function logo(className = 'logo') {
  return `<img class="${className}" src="/logo.webp" alt="Race E-Moto">`;
}

function banners({ notice, error, settings }) {
  const parts = [];
  if (error) parts.push(`<p class="err" role="alert">${escapeHtml(errorText(error))}</p>`);
  if (notice && NOTICES[notice]) parts.push(`<p class="ok" role="status">${escapeHtml(NOTICES[notice])}</p>`);
  if (settings?.sync_error) parts.push(`<p class="err" role="alert">${escapeHtml(settings.sync_error)}</p>`);
  if (settings?.mode === 'demo') {
    parts.push('<p class="note">Demo catalogue. These are sample Race E-Moto orders until a Shopify admin token or Dev Dashboard client credentials are connected.</p>');
  } else if (settings?.mode === 'shopify') {
    parts.push('<p class="note">Live unfulfilled orders from Shopify.</p>');
  }
  return parts.join('');
}

function net() {
  return '<p id="net" class="net" hidden>No signal. Move back into Wi-Fi range. This page retries every 5 seconds.</p>';
}

function badge(state) {
  return `<span class="badge badge-${escapeHtml(state)}">${escapeHtml(stateLabel(state))}</span>`;
}

function thumb(line) {
  const initial = (line.title || '?').trim().charAt(0).toUpperCase() || '#';
  const src = safeImageUrl(line.image_url);
  return `<span class="thumb-wrap" data-initial="${escapeHtml(initial)}">${src ? `<img class="thumb" alt="" src="${escapeHtml(src)}" width="72" height="72">` : ''}</span>`;
}

function progress(lines) {
  const done = lines.filter((line) => line.picked).length;
  return `${done}/${lines.length} picked`;
}

function summary(lines) {
  if (!lines?.length) return 'No items';
  const extra = lines.length - 1;
  return extra ? `${lines[0].title} + ${extra} more` : lines[0].title;
}

function carrierSelect(name, selected) {
  return `<select name="${escapeHtml(name)}">${CARRIERS.map((carrier) => `<option value="${carrier.id}"${carrier.id === selected ? ' selected' : ''}>${escapeHtml(carrier.label)}</option>`).join('')}</select>`;
}

function returnsLink(returnsUrl) {
  if (returnsUrl) return `<a class="textlink" href="${escapeHtml(returnsUrl)}" target="_blank" rel="noopener">Returns</a>`;
  return '<a class="textlink" href="/returns">Returns</a>';
}

function statusMarks(order) {
  const marks = [];
  if (order.express) marks.push('<span class="badge badge-express">Express</span>');
  marks.push(badge(order.state));
  if (isUnpaidHold(order)) marks.push('<span class="badge badge-unpaid">Unpaid — Manager release required</span>');
  if (order.hold_kind && HOLD_KINDS[order.hold_kind]) {
    marks.push(`<span class="badge badge-${escapeHtml(order.hold_kind)}">${escapeHtml(HOLD_KINDS[order.hold_kind])}</span>`);
  }
  return `<span class="marks">${marks.join('')}</span>`;
}

function holdNote(order) {
  const text = order.hold_reason || order.attention_note;
  if (!text) return '';
  const until = order.hold_until ? ` Until ${String(order.hold_until).slice(0, 10)}.` : '';
  return `<p class="hold-note">${escapeHtml(text.replace(/\.$/, ''))}${escapeHtml(until)}</p>`;
}

function touched(order) {
  const who = order.updated_by || order.hold_by;
  if (!who) return '';
  const when = formatWhen(order.updated_at || order.hold_at);
  return `<span class="meta">Last touched by ${escapeHtml(who)}${when ? ` · ${escapeHtml(when)}` : ''}</span>`;
}

function phoneBar(session, returnsUrl = '') {
  const managerLink = session.manager_unlocked
    ? '<a class="textlink" href="/dispatch">Dispatch</a>'
    : `<details class="pin-pop"><summary>Manager</summary>
        <form method="post" action="/session/role">
          <input type="hidden" name="role" value="manager">
          <input type="hidden" name="next" value="/dispatch">
          <label for="header-pin">Manager PIN</label>
          <input id="header-pin" name="pin" type="password" inputmode="numeric" autocomplete="off" maxlength="12">
          <button class="btn" type="submit">Unlock</button>
        </form>
      </details>`;
  return `<header class="top">
    <a class="brand" href="/pack">${logo()}<span>Dispatch</span></a>
    <div class="top-actions">
      <span class="signed-in">${escapeHtml(session.name)}</span>
      ${returnsLink(returnsUrl)}
      ${managerLink}
      <form method="post" action="/logout"><button class="textbtn" type="submit">Sign out</button></form>
    </div>
  </header>`;
}

function rail(session, active, queueCount, returnsUrl = '') {
  const item = (href, id, label) => `<a href="${href}"${active === id ? ' aria-current="page"' : ''}>${label}</a>`;
  return `<aside class="rail">
    <a class="brand" href="/dispatch">${logo()}<span>Dispatch</span></a>
    <p class="rail-role">Dispatch manager</p>
    <p class="rail-name">${escapeHtml(session.name)}</p>
    <nav>
      ${item('/dispatch', 'overview', 'Overview')}
      ${item('/dispatch/print', 'print', `Print queue${queueCount ? ` (${queueCount})` : ''}`)}
      ${item('/dispatch/manifests', 'manifests', 'Manifests')}
      ${item('/dispatch/settings', 'settings', 'Team & carriers')}
      ${item('/pack', 'pack', 'Pick n Pack')}
      ${returnsUrl
        ? `<a href="${escapeHtml(returnsUrl)}" target="_blank" rel="noopener">Returns</a>`
        : item('/returns', 'returns', 'Returns')}
    </nav>
    <form method="post" action="/session/role" class="rail-form">
      <input type="hidden" name="role" value="packer">
      <input type="hidden" name="next" value="/pack">
      <button class="textbtn" type="submit">Switch to Pick n Pack</button>
    </form>
    <form method="post" action="/logout"><button class="textbtn" type="submit">Sign out</button></form>
  </aside>`;
}

function desk({ session, active, queueCount, title, main, returnsUrl = '' }) {
  return doc({
    title,
    klass: 'desk',
    body: `<div class="app">${rail(session, active, queueCount, returnsUrl)}<div class="main">${net()}${main}</div></div>`,
  });
}

export function renderSignIn({ message = '', name = '', role = 'packer' } = {}) {
  return doc({
    title: 'Sign in · Race E-Moto Dispatch',
    klass: 'signin-body',
    body: `<header class="top"><a class="brand" href="/">${logo()}<span>Dispatch</span></a></header>
    <main class="signin">
      <h1>Dispatch</h1>
      <p class="lead">Pack, label and send Race E-Moto orders.</p>
      ${message ? `<p class="err" role="alert">${escapeHtml(message)}</p>` : ''}
      ${net()}
      <form method="post" action="/login">
        <label for="name">Your name</label>
        <input id="name" name="name" autocomplete="name" maxlength="60" required placeholder="Type your name" value="${escapeHtml(name)}">
        <label for="password">Team password</label>
        <input id="password" name="password" type="password" autocomplete="current-password" required>
        <div class="roles"><p class="legend">Sign in as</p>
          <label class="role"><input type="radio" name="role" value="packer"${role !== 'manager' ? ' checked' : ''}><span><b>Pick n pack</b><small>On your phone: pick, pack, photo and label orders.</small></span></label>
          <label class="role"><input type="radio" name="role" value="manager" id="r-m"${role === 'manager' ? ' checked' : ''}><span><b>Dispatch manager</b><small>Review and fix orders, print queue, lodging and manifests.</small></span></label>
        </div>
        <div class="pin"><label for="pin">Manager PIN</label><input id="pin" name="pin" type="password" inputmode="numeric" autocomplete="off" maxlength="12"></div>
        <button class="btn" type="submit">Sign in</button>
      </form>
    </main>`,
  });
}

export function renderPack({ session, orders, notice, error, settings }) {
  const cards = orders.length ? orders.map((order) => `<a class="card${order.express ? ' express' : ''}" href="/orders/${escapeHtml(order.id)}">
      <span class="card-top"><span class="ord">${escapeHtml(order.name)}</span>${statusMarks(order)}</span>
      <span class="cust">${escapeHtml(order.customer_name)}</span>
      <span class="thumbs">${order.lines.slice(0, 4).map(thumb).join('')}</span>
      <span class="meta">${escapeHtml(summary(order.lines))}</span>
      <span class="meta">${progress(order.lines)} · ${order.lines.reduce((sum, line) => sum + line.quantity, 0)} units</span>
      ${holdNote(order)}
      ${touched(order)}
    </a>`).join('') : '<p class="empty">No orders waiting to pack.</p>';
  return doc({
    title: 'Pick n Pack · Race E-Moto Dispatch',
    body: `${phoneBar(session, settings.returns_url)}<main class="phone">
      ${net()}
      <div class="page-head"><h1>Pick n Pack</h1>
        <div class="head-actions">
          <a class="textlink" href="/pack?express=1">Express</a>
          <a class="textlink" href="/pack">All</a>
          <form method="post" action="/sync"><input type="hidden" name="next" value="/pack"><button class="textbtn" type="submit">Refresh</button></form>
        </div>
      </div>
      ${banners({ notice, error, settings })}
      <div class="cards">${cards}</div>
    </main>`,
  });
}

export function renderOrder({ session, order, notice, error, settings }) {
  const locked = order.state === 'dispatched' || order.state === 'needs_attention';
  const allPicked = order.lines.length > 0 && order.lines.every((line) => line.picked);
  const ready = allPicked && order.parcel_photo_path && order.state !== 'dispatched' && order.state !== 'needs_attention';
  const lines = order.lines.map((line) => {
    const body = `${thumb(line)}
      <span class="line-copy"><span class="line-title">${escapeHtml(line.title)}</span><span class="line-meta">SKU ${escapeHtml(line.sku || '—')}${line.variant ? ` · ${escapeHtml(line.variant)}` : ''}</span></span>
      <span class="qty">×${line.quantity}</span>`;
    const pick = locked
      ? `<div class="line static"><span class="tick ${line.picked ? 'on' : ''}" aria-hidden="true"><span class="box"></span></span>${body}</div>`
      : `<form class="line" method="post" action="/orders/${escapeHtml(order.id)}/lines/${escapeHtml(line.id)}">
      <button class="tick${line.picked ? ' on' : ''}" name="picked" value="${line.picked ? '0' : '1'}" aria-pressed="${line.picked ? 'true' : 'false'}" aria-label="${line.picked ? 'Mark not picked' : 'Mark picked'}: ${escapeHtml(line.title)}"><span class="box" aria-hidden="true"></span></button>
      ${body}
    </form>`;
    const lineHold = line.hold_kind && HOLD_KINDS[line.hold_kind]
      ? `<p class="hold-note">${escapeHtml(HOLD_KINDS[line.hold_kind])}: ${escapeHtml(line.hold_reason || '')}</p>`
      : '';
    return `<div class="line-block">${pick}${lineHold}
      <form class="serial" method="post" action="/orders/${escapeHtml(order.id)}/lines/${escapeHtml(line.id)}/serial" enctype="multipart/form-data">
        <label for="serial-${escapeHtml(line.id)}">Serial / VIN</label>
        <input id="serial-${escapeHtml(line.id)}" name="serial" maxlength="64" value="${escapeHtml(line.serial_number || '')}" placeholder="Serial or VIN" autocomplete="off">
        <input type="file" name="serial_photo" accept="image/*" capture="environment">
        <button class="btn ghost" type="submit">Save serial</button>
      </form>
    </div>`;
  }).join('');
  const scan = settings.scan_enabled ? `<button class="btn ghost" type="button" data-scan>Scan label</button>
        <video data-scan-video hidden playsinline></video>
        <p class="hint" data-scan-note></p>` : '';
  return doc({
    title: `${order.name} · Race E-Moto Dispatch`,
    body: `${phoneBar(session, settings.returns_url)}<main class="phone" data-has-photo="${order.parcel_photo_path ? 'true' : 'false'}">
      ${net()}
      <p class="back"><a href="/pack">All orders</a></p>
      <div class="page-head"><div><p class="kicker">${escapeHtml(order.customer_name)}</p><h1>${escapeHtml(order.name)}</h1></div>${statusMarks(order)}</div>
      <p class="meta" data-progress>${progress(order.lines)}</p>
      ${banners({ notice, error, settings: { ...settings, mode: '' } })}
      ${holdNote(order)}
      ${touched(order)}
      <section><h2>Pick list</h2><div class="lines">${lines}</div></section>
      <section><h2>Hold or backorder</h2>
        <form method="post" action="/orders/${escapeHtml(order.id)}/hold" class="stack">
          <label for="hold-kind">Status</label>
          <select id="hold-kind" name="kind">
            <option value="">Clear hold</option>
            ${Object.entries(HOLD_KINDS).map(([id, label]) => `<option value="${id}"${order.hold_kind === id ? ' selected' : ''}>${label}</option>`).join('')}
          </select>
          <label for="hold-reason">Reason note</label>
          <textarea id="hold-reason" name="reason" maxlength="500">${escapeHtml(order.hold_reason || '')}</textarea>
          <label for="hold-until">Hold until</label>
          <input id="hold-until" name="until" type="date" value="${escapeHtml(order.hold_until ? String(order.hold_until).slice(0, 10) : '')}">
          <button class="btn ghost" type="submit">Save hold</button>
        </form>
        ${session.manager_unlocked && isUnpaidHold(order) ? `<form method="post" action="/orders/${escapeHtml(order.id)}/release"><button class="btn" type="submit">Release unpaid order</button></form>` : ''}
      </section>
      <section><h2>Parcel photo</h2>
        ${order.parcel_photo_path ? `<img class="parcel" src="/orders/${escapeHtml(order.id)}/photo" alt="Packed parcel">` : '<p class="hint">No photo yet.</p>'}
        ${order.state === 'dispatched' ? '' : `<form method="post" action="/orders/${escapeHtml(order.id)}/photo" enctype="multipart/form-data">
          <input type="file" name="photo" accept="image/*" capture="environment" required>
          <button class="btn ghost" type="submit">${order.parcel_photo_path ? 'Replace photo' : 'Save parcel photo'}</button>
        </form>`}
      </section>
      <section><h2>Tracking</h2>
        <form method="post" action="/orders/${escapeHtml(order.id)}/tracking">
          <label for="carrier">Carrier</label>
          ${carrierSelect('carrier', order.carrier || settings.default_carrier)}
          <label for="tracking">Tracking number</label>
          <input id="tracking" name="tracking" value="${escapeHtml(order.tracking_number || '')}" autocomplete="off" maxlength="64" placeholder="Scan or type">
          ${scan}
          <button class="btn ghost" type="submit">Save tracking</button>
        </form>
      </section>
      <section><h2>Label</h2>
        <form method="post" action="/orders/${escapeHtml(order.id)}/label">
          <button class="btn" id="queue-label" type="submit"${ready ? '' : ' disabled'}>Generate / queue label</button>
        </form>
        <p class="hint">${ready ? 'Queues a 4×6 label and packing slip for the dispatch manager.' : 'Tick every line and add a parcel photo before queueing a label.'}</p>
        ${order.label_queued_at ? `<p><a class="textlink" href="/labels/print?ids=${escapeHtml(order.id)}">Open label preview</a></p>` : ''}
      </section>
    </main>`,
  });
}

export function renderDispatch({ session, orders, state, notice, error, settings, queueCount }) {
  const counts = {};
  for (const order of orders) counts[order.state] = (counts[order.state] || 0) + 1;
  const filtered = state ? orders.filter((order) => order.state === state) : orders;
  const stats = [['', 'All', orders.length], ...Object.entries({
    needs_attention: 'Needs Attention',
    unfulfilled: 'Unfulfilled',
    picking: 'Picking',
    packed: 'Packed',
    label_ready: 'Label Ready',
    dispatched: 'Dispatched',
  }).map(([id, label]) => [id, label, counts[id] || 0])];
  const rows = filtered.length ? filtered.map((order) => `<a class="board-row${order.express ? ' express' : ''}" href="/dispatch/orders/${escapeHtml(order.id)}">
      <span class="ord">${escapeHtml(order.name)}</span>
      <span>${escapeHtml(order.customer_name)}</span>
      <span class="clip">${escapeHtml(summary(order.lines))}${order.hold_reason ? ` — ${escapeHtml(order.hold_reason)}` : ''}</span>
      <span>${escapeHtml(order.carrier ? getCarrier(order.carrier).label : '—')}</span>
      <span class="mono">${escapeHtml(order.tracking_number || '—')}</span>
      <span>${statusMarks(order)}</span>
    </a>`).join('') : '<p class="empty">Nothing in this state.</p>';
  return desk({
    session,
    active: 'overview',
    queueCount,
    title: 'Dispatch · Race E-Moto Dispatch',
    main: `<div class="page-head">
        <div><h1>Orders</h1><p class="hint">Australia Post MyPost Business · 4×6 thermal labels</p></div>
        <div class="head-actions">
          <a class="textlink" href="/dispatch?express=1">Express</a>
          <form method="post" action="/dispatch/mypost.csv"><button class="btn compact" type="submit">MyPost Business CSV</button></form>
          <form method="post" action="/sync"><input type="hidden" name="next" value="/dispatch"><button class="textbtn" type="submit">Refresh</button></form>
        </div>
      </div>
      ${banners({ notice, error, settings })}
      <div class="stats">${stats.map(([id, label, count]) => `<a class="stat${(state || '') === id ? ' on' : ''}" href="${id ? `/dispatch?state=${id}` : '/dispatch'}"><b>${count}</b><span>${escapeHtml(label)}</span></a>`).join('')}</div>
      <div class="board">
        <div class="board-row head"><span>Order</span><span>Customer</span><span>Items</span><span>Carrier</span><span>Tracking</span><span>Status</span></div>
        ${rows}
      </div>`,
  });
}

export function renderReview({ session, order, notice, error, settings, queueCount, fulfill }) {
  const lines = order.lines.map((line) => `<div class="line static"><span class="tick ${line.picked ? 'on' : ''}"><span class="box"></span></span>${thumb(line)}<span class="line-copy"><span class="line-title">${escapeHtml(line.title)}</span><span class="line-meta">SKU ${escapeHtml(line.sku || '—')}${line.variant ? ` · ${escapeHtml(line.variant)}` : ''}</span></span><span class="qty">×${line.quantity}</span></div>`).join('');
  const payload = fulfill ? `<pre class="payload">${escapeHtml(JSON.stringify(fulfill.payload, null, 2))}</pre>
      <p class="hint">${fulfill.alreadyFulfilled ? 'Already fulfilled in Shopify. Nothing was sent again.' : fulfill.dryRun ? 'Safety switch is off (ENABLE_SHOPIFY_FULFILLMENT=false). Shopify was not updated.' : 'Marked fulfilled in Shopify.'}</p>` : '<pre class="payload" data-payload hidden></pre>';
  return desk({
    session,
    active: 'overview',
    queueCount,
    title: `${order.name} · Dispatch`,
    main: `<p class="back"><a href="/dispatch">All orders</a></p>
      <div class="page-head"><div><p class="kicker">${escapeHtml(order.customer_name)} · ${escapeHtml(order.source === 'shopify' ? 'Shopify' : 'Demo')}</p><h1>${escapeHtml(order.name)}</h1></div>${badge(order.state)}</div>
      ${banners({ notice, error, settings: { ...settings, mode: '' } })}
      ${order.attention_note ? `<p class="err">${escapeHtml(order.attention_note)}</p>` : ''}
      <div class="split">
        <section><h2>Packed parcel</h2>
          ${order.parcel_photo_path ? `<img class="parcel" src="/orders/${escapeHtml(order.id)}/photo" alt="Packed parcel">` : '<p class="hint">No parcel photo yet.</p>'}
          <p><a class="textlink" href="/orders/${escapeHtml(order.id)}">Open pick list</a></p>
          <div class="lines">${lines}</div>
        </section>
        <section><h2>Check and fix</h2>
          <form method="post" action="/dispatch/orders/${escapeHtml(order.id)}">
            <label>Carrier</label>${carrierSelect('carrier', order.carrier || settings.default_carrier)}
            <label for="tracking">Tracking number</label>
            <input id="tracking" name="tracking" value="${escapeHtml(order.tracking_number || '')}" maxlength="64">
            <div class="dims">
              <label>Weight (g)<input name="weight_grams" inputmode="numeric" value="${order.weight_grams ?? ''}"></label>
              <label>L (mm)<input name="length_mm" inputmode="numeric" value="${order.length_mm ?? ''}"></label>
              <label>W (mm)<input name="width_mm" inputmode="numeric" value="${order.width_mm ?? ''}"></label>
              <label>H (mm)<input name="height_mm" inputmode="numeric" value="${order.height_mm ?? ''}"></label>
            </div>
            <button class="btn" type="submit">Save corrections</button>
          </form>
          ${order.state === 'needs_attention'
            ? `<form method="post" action="/dispatch/orders/${escapeHtml(order.id)}/unflag"><button class="btn ghost" type="submit">Clear flag</button></form>`
            : order.state === 'dispatched' ? '' : `<form method="post" action="/dispatch/orders/${escapeHtml(order.id)}/flag"><label for="note">Flag for attention</label><textarea id="note" name="note" maxlength="500" placeholder="What should the packer fix?"></textarea><button class="btn danger" type="submit">Flag order</button></form>`}
        </section>
      </div>
      <section><h2>Shopify fulfillment</h2>
        <p class="hint">${settings.fulfillment_enabled ? 'The safety switch is on. This will write a fulfillment to Shopify.' : 'The safety switch is off. You will see the exact payload and Shopify will not be changed.'}</p>
        <form method="post" action="/dispatch/orders/${escapeHtml(order.id)}/fulfill" data-fulfill data-api="/api/orders/${escapeHtml(order.id)}/fulfill">
          <button class="btn" type="submit">${order.shopify_fulfillment_id ? 'Show fulfillment' : 'Mark fulfilled in Shopify'}</button>
        </form>
        <p class="hint" data-fulfill-note></p>
        ${payload}
        ${order.state === 'dispatched' ? '' : `<form method="post" action="/dispatch/orders/${escapeHtml(order.id)}/local"><button class="btn ghost" type="submit">Record dispatched locally</button></form>`}
        <p><a class="textlink" href="/labels/print?ids=${escapeHtml(order.id)}">Label and packing slip</a></p>
      </section>`,
  });
}

export function renderPrintQueue({ session, orders, notice, error, settings, queueCount }) {
  const rows = orders.length ? orders.map((order) => `<label class="queue-row">
      <input type="checkbox" name="order_id" value="${escapeHtml(order.id)}">
      <span class="ord">${escapeHtml(order.name)}</span>
      <span>${escapeHtml(order.customer_name)}</span>
      <span>${escapeHtml(order.carrier ? getCarrier(order.carrier).label : '—')}</span>
      <span class="mono">${escapeHtml(order.tracking_number || 'Pending')}</span>
      <span>${badge(order.state)}</span>
    </label>`).join('') : '<p class="empty">No labels waiting. Queue one from Pick n Pack.</p>';
  return desk({
    session,
    active: 'print',
    queueCount,
    title: 'Print queue · Race E-Moto Dispatch',
    main: `<div class="page-head"><h1>Print queue</h1></div>
      ${banners({ notice, error, settings: { ...settings, mode: '' } })}
      <form method="post" action="/dispatch/manifests">
        <label class="check"><input type="checkbox" data-select-all> Select all</label>
        <div class="queue">${rows}</div>
        <div class="actions">
          <button class="btn" type="submit" formaction="/labels/print" formmethod="get" formtarget="_blank" name="format" value="${escapeHtml(settings.label_format || '4x6')}">Print labels</button>
          <button class="btn ghost" type="submit" formaction="/labels/print" formmethod="get" formtarget="_blank" name="format" value="a4">Print A4</button>
          <button class="btn ghost" type="submit" formaction="/dispatch/mypost.csv" formmethod="post">MyPost Business CSV</button>
          <button class="btn ghost" type="submit">Manifest selected</button>
        </div>
      </form>`,
  });
}

export function renderManifests({ session, manifests, notice, error, settings, queueCount }) {
  const cards = manifests.length ? manifests.map((manifest) => `<article class="card static">
      <span class="card-top"><span class="ord">${escapeHtml(getCarrier(manifest.carrier).label)}</span><span class="tag">${manifest.lodged_at ? 'Lodged' : 'Open'}</span></span>
      <span class="meta">${manifest.orders.length} orders · ${escapeHtml(manifest.created_by)} · ${escapeHtml(formatWhen(manifest.created_at))}</span>
      <span class="meta">${manifest.orders.map((order) => escapeHtml(order.name)).join(', ')}</span>
      <span class="actions">
        <a class="textlink" href="/manifests/${escapeHtml(manifest.id)}/print">Open manifest</a>
        ${manifest.lodged_at ? '' : `<form method="post" action="/dispatch/manifests/${escapeHtml(manifest.id)}/lodge"><button class="btn" type="submit">Mark lodged</button></form>`}
      </span>
    </article>`).join('') : '<p class="empty">No manifests yet. Select label-ready orders from the print queue.</p>';
  return desk({
    session,
    active: 'manifests',
    queueCount,
    title: 'Manifests · Race E-Moto Dispatch',
    main: `<div class="page-head"><h1>Manifests</h1></div>
      ${banners({ notice, error, settings: { ...settings, mode: '' } })}
      <div class="cards">${cards}</div>`,
  });
}

export function renderSettings({ session, settings, notice, error, queueCount }) {
  return desk({
    session,
    active: 'settings',
    queueCount,
    title: 'Settings · Race E-Moto Dispatch',
    main: `<div class="page-head"><h1>Team & carriers</h1></div>
      ${banners({ notice, error, settings: { ...settings, mode: settings.mode } })}
      <form method="post" action="/dispatch/settings" class="stack">
        <label>Default carrier</label>
        ${carrierSelect('default_carrier', settings.default_carrier)}
        <label for="label_format">Default label</label>
        <select id="label_format" name="label_format">
          <option value="4x6"${settings.label_format !== 'a4' ? ' selected' : ''}>4×6 thermal</option>
          <option value="a4"${settings.label_format === 'a4' ? ' selected' : ''}>A4</option>
        </select>
        <input type="hidden" name="scan_enabled" value="0">
        <label class="check"><input type="checkbox" name="scan_enabled" value="1"${settings.scan_enabled ? ' checked' : ''}> Show the camera scan button on Pick n Pack</label>
        <button class="btn" type="submit">Save settings</button>
      </form>
      <section class="checklist">
        <h2>Go-live checklist</h2>
        <p class="hint">New System Developments Pty Ltd trading as Race E-Moto. ABN 86 167 195 119.</p>
        <p class="hint"><a href="https://www.race-emoto.com.au">www.race-emoto.com.au</a> · bdm@race-emoto.com.au · 0490 805 069</p>
        <ul class="checks">
          ${(settings.go_live?.items || []).map((item) => `<li class="${item.ok ? 'ok-item' : 'wait-item'}"><b>${escapeHtml(item.label)}</b> ${escapeHtml(item.detail)}</li>`).join('')}
        </ul>
        <p class="hint">Shopify custom app scopes: ${(settings.go_live?.scopes || []).map((scope) => `<code>${escapeHtml(scope)}</code>`).join(', ')}</p>
      </section>`,
  });
}

function returnBlock(returnAddress) {
  const text = String(returnAddress || '').trim();
  if (!text) return '';
  return `<p class="ship"><b>Return</b><br>${escapeHtml(text).replace(/\n/g, '<br>')}</p>`;
}

export function renderLabels(orders, { format = '4x6', senderName = 'Race E-Moto', returnAddress = '' } = {}) {
  const sheets = orders.map((order) => {
    const carrier = getCarrier(order.carrier);
    const size = [order.length_mm, order.width_mm, order.height_mm].every((value) => value)
      ? `${centimetres(order.length_mm)} × ${centimetres(order.width_mm)} × ${centimetres(order.height_mm)} cm`
      : '';
    const parcel = [kilograms(order.weight_grams), size].filter(Boolean).join(' · ');
    return `<article class="sheet label ${format === 'a4' ? 'a4' : 'thermal'}">
        <p class="sender">Sender</p>
        <h1>${escapeHtml(senderName)}</h1>
        ${returnBlock(returnAddress)}
        <p class="big-order">${escapeHtml(order.name)}</p>
        <p class="ship"><b>Ship to</b><br>${escapeHtml(order.customer_name)}<br>Australia</p>
        <p class="fine">Delivery details stay in Shopify and are not stored on this label.</p>
        <p class="carrier">${escapeHtml(carrier.label)}</p>
        <p class="tracking">${escapeHtml(order.tracking_number || 'TRACKING PENDING')}</p>
        ${parcel ? `<p class="fine">${escapeHtml(parcel)}</p>` : ''}
        <p class="fine">${order.lines.length} line${order.lines.length === 1 ? '' : 's'} · ${order.lines.reduce((sum, line) => sum + line.quantity, 0)} units</p>
      </article>
      <article class="sheet slip">
        <p class="sender">${escapeHtml(senderName)} packing slip</p>
        <h1>${escapeHtml(order.name)}</h1>
        <p>${escapeHtml(order.customer_name)} · ${escapeHtml(formatWhen(order.created_at))}</p>
        <table>
          <thead><tr><th>Qty</th><th>SKU</th><th>Item</th><th>Variant</th></tr></thead>
          <tbody>${order.lines.map((line) => `<tr><td>${line.quantity}</td><td>${escapeHtml(line.sku || '')}</td><td>${escapeHtml(line.title)}</td><td>${escapeHtml(line.variant || '')}</td></tr>`).join('')}</tbody>
        </table>
        <p class="fine">${order.parcel_photo_path ? 'A parcel photo is saved on the order.' : 'No parcel photo saved.'}</p>
      </article>`;
  }).join('');
  return doc({
    title: 'Labels · Race E-Moto Dispatch',
    klass: `print-body fmt-${format === 'a4' ? 'a4' : '4x6'}`,
    body: `<style>@page { size: ${format === 'a4' ? 'A4' : '4in 6in'}; margin: ${format === 'a4' ? '12mm' : '0'}; }</style>
      <header class="top no-print"><a class="brand" href="/pack">${logo()}<span>Dispatch</span></a></header>
      <div class="no-print printbar"><a href="/dispatch/print">Back to print queue</a><button type="button" class="btn" data-print>Print</button></div>
      ${sheets}`,
  });
}

export function renderManifestPrint(manifest, { senderName = 'Race E-Moto' } = {}) {
  const carrier = getCarrier(manifest.carrier);
  const rows = manifest.orders.map((order) => `<tr>
      <td>${escapeHtml(order.name)}</td>
      <td>${escapeHtml(order.customer_name)}</td>
      <td>${escapeHtml(order.tracking_number || 'Pending')}</td>
      <td>${escapeHtml(kilograms(order.weight_grams) || '—')}</td>
      <td>${order.lines.reduce((sum, line) => sum + line.quantity, 0)}</td>
    </tr>`).join('');
  return doc({
    title: `Manifest · ${carrier.label}`,
    klass: 'print-body fmt-a4',
    body: `<style>@page { size: A4; margin: 12mm; }</style>
      <header class="top no-print"><a class="brand" href="/dispatch">${logo()}<span>Dispatch</span></a></header>
      <div class="no-print printbar"><a href="/dispatch/manifests">Back to manifests</a><button type="button" class="btn" data-print>Print</button></div>
      <article class="sheet slip">
        <p class="sender">${escapeHtml(senderName)}</p>
        <h1>Dispatch manifest</h1>
        <p>${escapeHtml(carrier.label)} · ${manifest.orders.length} parcel${manifest.orders.length === 1 ? '' : 's'}</p>
        <p>${escapeHtml(manifest.created_by)} · ${escapeHtml(formatWhen(manifest.created_at))}${manifest.lodged_at ? ` · Lodged ${escapeHtml(formatWhen(manifest.lodged_at))}` : ' · Not lodged yet'}</p>
        <table>
          <thead><tr><th>Order</th><th>Customer</th><th>Tracking</th><th>Weight</th><th>Units</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
        <p class="fine">Electronic lodging is not connected. This sheet is the carrier handover.</p>
        <div class="signoff"><p>Handed over by</p><p>Carrier pickup</p></div>
      </article>`,
  });
}

export function renderReturns({ session, returns, notice, error, settings }) {
  const rows = returns.length ? returns.map((item) => `<article class="card static">
      <span class="card-top"><span class="ord">${escapeHtml(item.order_name || 'Return')}</span><span class="tag">${escapeHtml(item.status)}</span></span>
      <span class="cust">${escapeHtml(item.customer_name || 'Customer')}</span>
      <p class="hold-note">${escapeHtml(item.reason)}</p>
      <span class="meta">${escapeHtml(item.created_by || '')}${item.created_at ? ` · ${escapeHtml(formatWhen(item.created_at))}` : ''}</span>
    </article>`).join('') : '<p class="empty">No returns logged yet.</p>';
  const shop = settings.returns_url
    ? `<p><a class="textlink" href="${escapeHtml(settings.returns_url)}" target="_blank" rel="noopener">Open Shopify returns</a></p>`
    : '';
  return doc({
    title: 'Returns · Race E-Moto Dispatch',
    body: `${phoneBar(session, settings.returns_url)}<main class="phone">
      ${net()}
      <div class="page-head"><h1>Returns</h1></div>
      ${shop}
      ${banners({ notice, error, settings: { ...settings, mode: '' } })}
      <form method="post" action="/returns" class="stack">
        <label for="return-order">Order</label>
        <input id="return-order" name="order_name" maxlength="40" placeholder="#1842">
        <label for="return-customer">Customer</label>
        <input id="return-customer" name="customer_name" maxlength="80">
        <label for="return-reason">Reason</label>
        <textarea id="return-reason" name="reason" maxlength="500" required></textarea>
        <button class="btn" type="submit">Log return</button>
      </form>
      <div class="cards">${rows}</div>
    </main>`,
  });
}

export function renderError({ status, message, showPin = false }) {
  const pin = showPin ? `<form method="post" action="/session/role" class="stack">
      <input type="hidden" name="role" value="manager">
      <input type="hidden" name="next" value="/dispatch">
      <label for="pin">Manager PIN</label>
      <input id="pin" name="pin" type="password" inputmode="numeric" autocomplete="off" maxlength="12">
      <button class="btn" type="submit">Unlock</button>
    </form>` : '';
  return doc({
    title: `${status} · Race E-Moto Dispatch`,
    klass: 'signin-body',
    body: `<header class="top"><a class="brand" href="/">${logo()}<span>Dispatch</span></a></header>
    <main class="signin"><h1>${status === 403 ? 'Manager PIN required' : status === 401 ? 'Sign in required' : 'Something went wrong'}</h1>
      <p class="lead">${escapeHtml(message)}</p>
      ${pin}
      <p><a class="textlink" href="${status === 401 ? '/' : '/pack'}">${status === 401 ? 'Sign in' : 'Back to Pick n Pack'}</a></p>
    </main>`,
  });
}
