export class HttpError extends Error {
  constructor(status, message, code = '') {
    super(message);
    this.status = status;
    this.code = code;
    this.expose = status < 500;
  }
}

export function sniffImage(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.toString('ascii', 0, 6) === 'GIF87a' || buf.toString('ascii', 0, 6) === 'GIF89a') return 'image/gif';
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

export function isHeic(buf) {
  return Boolean(buf && buf.length >= 12 && buf.toString('ascii', 4, 8) === 'ftyp');
}

export async function readBody(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, 'That upload is too large. Use a photo under 8 MB.', 'image');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export function parseCookies(header = '') {
  const out = {};
  for (const part of String(header).split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    const key = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (key) out[key] = value;
  }
  return out;
}

export function wantsJson(req, url) {
  if (url.pathname.startsWith('/api/')) return true;
  const accept = req.headers.accept || '';
  return accept.includes('application/json') && !accept.includes('text/html');
}

function headerValue(header, name) {
  const match = new RegExp(`${name}="([^"]*)"`, 'i').exec(header);
  return match ? match[1] : '';
}

export function parseMultipart(buf, contentType) {
  const match = /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentType || '');
  if (!match) throw new HttpError(400, 'Choose a photo first.', 'photo');
  const boundary = Buffer.from(`--${match[1] || match[2]}`);
  const fields = {};
  let file = null;
  let start = buf.indexOf(boundary);
  if (start < 0) throw new HttpError(400, 'The upload could not be read.', 'image');
  while (start >= 0) {
    const after = start + boundary.length;
    if (buf[after] === 45 && buf[after + 1] === 45) break;
    let contentStart = after;
    if (buf[contentStart] === 13 && buf[contentStart + 1] === 10) contentStart += 2;
    const next = buf.indexOf(boundary, contentStart);
    if (next < 0) break;
    let contentEnd = next;
    if (buf[contentEnd - 2] === 13 && buf[contentEnd - 1] === 10) contentEnd -= 2;
    const part = buf.subarray(contentStart, contentEnd);
    const sep = part.indexOf('\r\n\r\n');
    if (sep >= 0) {
      const header = part.subarray(0, sep).toString('utf8');
      const body = part.subarray(sep + 4);
      const name = headerValue(header, 'name');
      if (name) {
        const filename = headerValue(header, 'filename');
        if (filename || /filename=/i.test(header)) {
          const typeMatch = /content-type:\s*([^\r\n]+)/i.exec(header);
          file = {
            field: name,
            filename,
            type: typeMatch ? typeMatch[1].trim() : '',
            buffer: body,
          };
        } else {
          fields[name] = body.toString('utf8');
        }
      }
    }
    start = next;
  }
  return { fields, file };
}

export async function readRequest(req) {
  const method = req.method || 'GET';
  if (method === 'GET' || method === 'HEAD') return { fields: {}, file: null };
  const type = req.headers['content-type'] || '';
  const limit = type.includes('multipart/form-data') ? 8 * 1024 * 1024 : 256 * 1024;
  const buf = await readBody(req, limit);
  if (!buf.length) return { fields: {}, file: null };
  if (type.includes('application/json')) {
    try {
      const data = JSON.parse(buf.toString('utf8'));
      if (!data || typeof data !== 'object' || Array.isArray(data)) {
        throw new HttpError(400, 'Expected a JSON object.');
      }
      return { fields: data, file: null };
    } catch (err) {
      if (err instanceof HttpError) throw err;
      throw new HttpError(400, 'That request was not valid JSON.');
    }
  }
  if (type.includes('multipart/form-data')) return parseMultipart(buf, type);
  const params = new URLSearchParams(buf.toString('utf8'));
  const fields = {};
  for (const key of new Set(params.keys())) {
    const all = params.getAll(key);
    fields[key] = all.length > 1 ? all : all[0];
  }
  return { fields, file: null };
}

export function idList(fields) {
  const raw = fields.orderIds ?? fields.order_ids ?? fields.order_id ?? [];
  const list = Array.isArray(raw) ? raw : String(raw).split(',');
  return [...new Set(list.map((item) => String(item).trim()).filter(Boolean))];
}

export function asBool(value) {
  return value === true || value === 1 || value === '1' || value === 'true' || value === 'on';
}

export function safeImageUrl(url) {
  if (!url) return '';
  try {
    const parsed = new URL(String(url));
    if (parsed.protocol !== 'https:' || parsed.hostname !== 'cdn.shopify.com') return '';
    return parsed.toString();
  } catch {
    return '';
  }
}
