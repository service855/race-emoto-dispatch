import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { HttpError, parseCookies } from './http.js';

const failures = new Map();

export function safeEqual(left, right) {
  const a = Buffer.from(String(left ?? ''));
  const b = Buffer.from(String(right ?? ''));
  if (a.length !== b.length) {
    timingSafeEqual(a, a);
    return false;
  }
  return timingSafeEqual(a, b);
}

export function assertLoginRate(ip) {
  const now = Date.now();
  const recent = (failures.get(ip) || []).filter((stamp) => now - stamp < 60_000);
  failures.set(ip, recent);
  if (recent.length >= 20) throw new HttpError(429, 'Too many sign-in attempts. Wait a minute.');
}

export function noteLoginFailure(ip) {
  const now = Date.now();
  const recent = (failures.get(ip) || []).filter((stamp) => now - stamp < 60_000);
  recent.push(now);
  failures.set(ip, recent);
}

export function newSessionId() {
  return randomBytes(24).toString('hex');
}

export function sealSession(id, secret) {
  const sig = createHmac('sha256', secret).update(id).digest('base64url');
  return `${id}.${sig}`;
}

export function openSessionCookie(header, secret) {
  const raw = parseCookies(header).rem_session;
  if (!raw) return null;
  const dot = raw.lastIndexOf('.');
  if (dot < 0) return null;
  const id = raw.slice(0, dot);
  const sig = raw.slice(dot + 1);
  if (!/^[a-f0-9]{48}$/.test(id)) return null;
  const expected = createHmac('sha256', secret).update(id).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  return id;
}

export function cookieIsSecure(req, config) {
  if (config.cookieSecure) return true;
  if (!config.trustProxy || !req) return false;
  const forwarded = String(req.headers?.['x-forwarded-proto'] || '');
  return forwarded.split(',')[0].trim().toLowerCase() === 'https';
}

export function sessionCookie(token, config, maxAge = 60 * 60 * 12, req) {
  const parts = [`rem_session=${token}`, 'HttpOnly', 'SameSite=Lax', 'Path=/', `Max-Age=${maxAge}`];
  if (cookieIsSecure(req, config)) parts.push('Secure');
  return parts.join('; ');
}

export function clearCookie(config, req) {
  const parts = ['rem_session=', 'HttpOnly', 'SameSite=Lax', 'Path=/', 'Max-Age=0'];
  if (cookieIsSecure(req, config)) parts.push('Secure');
  return parts.join('; ');
}

export function cleanName(raw) {
  const name = String(raw || '').replace(/[\u0000-\u001F\u007F]/g, '').trim().replace(/\s+/g, ' ');
  if (name.length < 1 || name.length > 60) return null;
  return name;
}
