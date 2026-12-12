import { readFileSync } from 'node:fs';

export function loadEnvFile(file = '.env') {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return;
  }
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq < 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

export function loadConfig(env = process.env) {
  const staff = String(env.STAFF_NAMES || 'Lincoln,Alex')
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);
  return {
    port: Number(env.PORT || 8787),
    host: env.HOST || '0.0.0.0',
    sessionSecret: env.SESSION_SECRET || 'dev-only-race-emoto-session-secret',
    teamPassword: env.TEAM_PASSWORD || 'racepack',
    managerPin: String(env.MANAGER_PIN || '2468'),
    staffNames: staff.length ? staff : ['Lincoln', 'Alex'],
    shop: String(env.SHOPIFY_SHOP || 'khaxtt-hz.myshopify.com').replace(/^https?:\/\//, '').replace(/\/$/, ''),
    shopifyToken: env.SHOPIFY_ADMIN_TOKEN || '',
    shopifyApiVersion: env.SHOPIFY_API_VERSION || '2025-01',
    enableFulfillment: String(env.ENABLE_SHOPIFY_FULFILLMENT || 'false').toLowerCase() === 'true',
    returnAddress: env.RETURN_ADDRESS || '',
    senderName: env.SENDER_NAME || 'Race E-Moto',
    databasePath: env.DATABASE_PATH || './data/dispatch.sqlite',
    dataDir: env.DATA_DIR || './data',
    cookieSecure: String(env.COOKIE_SECURE || 'false').toLowerCase() === 'true',
    trustProxy: String(env.TRUST_PROXY || '').toLowerCase() === 'true' || env.NODE_ENV === 'production',
    mypostApiKey: env.MYPOST_API_KEY || '',
    mypostAccount: env.MYPOST_ACCOUNT_NUMBER || '',
    mypostService: env.MYPOST_DEFAULT_SERVICE === 'EXP' ? 'EXP' : 'PP',
    returnsUrl: env.SHOPIFY_RETURNS_URL || '',
    senderBusiness: env.SENDER_BUSINESS_NAME || 'New System Developments Pty Ltd',
    senderEmail: env.SENDER_EMAIL || 'bdm@race-emoto.com.au',
    senderPhone: env.SENDER_PHONE || '0490805069',
  };
}
