const QUEUE_KEY = 'rem-pending-picks';

function readQueue() {
  try { return JSON.parse(localStorage.getItem(QUEUE_KEY) || '[]'); }
  catch { return []; }
}

function writeQueue(items) {
  localStorage.setItem(QUEUE_KEY, JSON.stringify(items));
}

async function flushQueue() {
  const items = readQueue();
  if (!items.length) return;
  const left = [];
  for (const item of items) {
    try {
      const res = await fetch(item.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ picked: item.picked }),
      });
      if (!res.ok) throw new Error('not ok');
    } catch {
      left.push(item);
    }
  }
  writeQueue(left);
}

function setOffline(offline, message) {
  const banner = document.querySelector('#net');
  if (!banner) return;
  banner.hidden = !offline;
  if (offline && message) banner.textContent = message;
}

async function ping() {
  try {
    const res = await fetch('/health', { cache: 'no-store' });
    setOffline(!res.ok);
    if (res.ok) flushQueue();
  } catch {
    setOffline(true, 'No signal. Move back into Wi-Fi range. This page retries every 5 seconds.');
  }
}

function refreshProgress() {
  const ticks = document.querySelectorAll('form.line button.tick');
  const on = document.querySelectorAll('form.line button.tick.on').length;
  const el = document.querySelector('[data-progress]');
  if (el && ticks.length) el.textContent = `${on}/${ticks.length} picked`;
  const button = document.querySelector('#queue-label');
  const page = document.querySelector('main.phone');
  if (button && page) {
    const ready = ticks.length > 0 && on === ticks.length && page.dataset.hasPhoto === 'true';
    button.disabled = !ready;
  }
}

document.querySelectorAll('form.line').forEach((form) => {
  form.addEventListener('click', (event) => {
    if (event.target.closest('button, a, input, select, textarea')) return;
    form.querySelector('button')?.click();
  });
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = form.querySelector('button');
    const next = button.value === '1';
    const previous = !next;
    button.setAttribute('aria-pressed', next ? 'true' : 'false');
    button.classList.toggle('on', next);
    button.value = next ? '0' : '1';
    refreshProgress();
    const url = form.getAttribute('action');
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ picked: next }),
      });
      if (!res.ok) {
        button.setAttribute('aria-pressed', previous ? 'true' : 'false');
        button.classList.toggle('on', previous);
        button.value = previous ? '0' : '1';
        refreshProgress();
      }
    } catch {
      const items = readQueue().filter((item) => item.url !== url);
      items.push({ url, picked: next });
      writeQueue(items);
      setOffline(true, 'No signal. The tick is saved on this phone and will sync when Wi-Fi returns.');
    }
  });
});

document.querySelector('[data-scan]')?.addEventListener('click', async () => {
  const note = document.querySelector('[data-scan-note]');
  const video = document.querySelector('[data-scan-video]');
  if (!('BarcodeDetector' in window) || !navigator.mediaDevices?.getUserMedia) {
    if (note) note.textContent = 'Camera scanning is not available in this browser. Type the tracking number instead.';
    return;
  }
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
    if (video) {
      video.hidden = false;
      video.srcObject = stream;
      await video.play();
    }
    const detector = new BarcodeDetector({ formats: ['code128', 'code39', 'qr_code', 'ean_13', 'ean_8', 'upc_a'] });
    const started = Date.now();
    let found = '';
    while (Date.now() - started < 12000 && video) {
      const codes = await detector.detect(video);
      if (codes[0]?.rawValue) {
        found = codes[0].rawValue;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
    const input = document.querySelector('[name="tracking"]');
    if (found && input) {
      input.value = found;
      if (note) note.textContent = 'Tracking number captured from the label. Save it before you queue the label.';
    } else if (note) {
      note.textContent = 'No barcode found. Type the tracking number instead.';
    }
  } catch {
    if (note) note.textContent = 'The camera could not be used. Type the tracking number instead.';
  } finally {
    stream?.getTracks().forEach((track) => track.stop());
    if (video) {
      video.hidden = true;
      video.srcObject = null;
    }
  }
});

document.querySelector('[data-fulfill]')?.addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const note = document.querySelector('[data-fulfill-note]');
  const pre = document.querySelector('[data-payload]');
  if (note) note.textContent = 'Checking Shopify…';
  try {
    const res = await fetch(form.dataset.api, {
      method: 'POST',
      headers: { accept: 'application/json' },
      credentials: 'same-origin',
    });
    const data = await res.json();
    if (pre) {
      pre.hidden = false;
      pre.textContent = JSON.stringify(data.payload || data, null, 2);
    }
    if (!res.ok) {
      if (note) note.textContent = data.error || 'Fulfillment did not run.';
      return;
    }
    if (note) {
      if (data.alreadyFulfilled) note.textContent = 'Already fulfilled in Shopify. Nothing was sent again.';
      else if (data.dryRun) note.textContent = 'Safety switch is off. Shopify was not updated. This is the payload that would be sent.';
      else note.textContent = 'Marked fulfilled in Shopify.';
    }
  } catch {
    if (note) note.textContent = 'Could not reach the dispatch board. Try again when the signal is back.';
  }
});

document.querySelector('[data-select-all]')?.addEventListener('change', (event) => {
  document.querySelectorAll('input[name="order_id"]').forEach((box) => {
    box.checked = event.target.checked;
  });
});

document.querySelectorAll('img.thumb, img.parcel').forEach((img) => {
  img.addEventListener('error', () => { img.style.visibility = 'hidden'; });
});

document.querySelector('[data-print]')?.addEventListener('click', () => window.print());

const nameInput = document.querySelector('#name');
if (nameInput && !nameInput.value) {
  const saved = localStorage.getItem('rem-last-name');
  if (saved) nameInput.value = saved;
}
nameInput?.form?.addEventListener('submit', () => {
  const value = nameInput.value.trim();
  if (value) localStorage.setItem('rem-last-name', value.slice(0, 60));
});

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}

setInterval(ping, 5000);
window.addEventListener('online', ping);
window.addEventListener('offline', () => setOffline(true));
ping();
