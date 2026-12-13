import { getCarrier } from './carriers.js';
import { shopifyAuthMode, shopifyShopHost } from './config.js';
import { HttpError, safeImageUrl } from './http.js';

const TOKEN_REFRESH_SKEW_MS = 5 * 60 * 1000;

function shopifyHttpError(kind, status) {
  const suffix = Number.isInteger(status) ? ` (${status})` : '';
  return new HttpError(502, `Shopify ${kind} failed${suffix}.`);
}

async function readJson(response) {
  let text = '';
  try {
    text = await response.text();
  } catch {
    return {};
  }
  if (!text) return {};
  try {
    const data = JSON.parse(text);
    return data && typeof data === 'object' ? data : {};
  } catch {
    return {};
  }
}

/**
 * The dispatch screens only receive this reduced order.
 * Recipient delivery fields for the MyPost CSV are extracted separately
 * and are not included here.
 */
export function redactShopifyOrder(order) {
  const customer = order.customer || {};
  const first = String(customer.first_name || 'Customer').trim() || 'Customer';
  const last = String(customer.last_name || '').trim();
  const customerName = (last ? `${first} ${last.slice(0, 1)}.` : first).slice(0, 80);
  return {
    id: String(order.id),
    name: order.name || `#${order.order_number || order.id}`,
    customerName,
    createdAt: order.created_at || null,
    lines: (order.line_items || []).map((line, index) => ({
      id: String(line.id),
      title: line.title || 'Item',
      sku: line.sku || '',
      variant: line.variant_title && line.variant_title !== 'Default Title' ? line.variant_title : '',
      quantity: Number(line.quantity) || 1,
      imageUrl: safeImageUrl(line.image?.src || ''),
      position: index,
    })),
  };
}

const STATE_CODES = {
  ACT: 'ACT',
  NSW: 'NSW',
  NT: 'NT',
  QLD: 'QLD',
  SA: 'SA',
  TAS: 'TAS',
  VIC: 'VIC',
  WA: 'WA',
  'AUSTRALIAN CAPITAL TERRITORY': 'ACT',
  'NEW SOUTH WALES': 'NSW',
  'NORTHERN TERRITORY': 'NT',
  QUEENSLAND: 'QLD',
  'SOUTH AUSTRALIA': 'SA',
  TASMANIA: 'TAS',
  VICTORIA: 'VIC',
  'WESTERN AUSTRALIA': 'WA',
};

export function shippingFromShopify(order) {
  const address = order.shipping_address || {};
  const rawState = String(address.province_code || address.province || '').trim().toUpperCase();
  return {
    address1: String(address.address1 || '').trim(),
    address2: String(address.address2 || '').trim(),
    suburb: String(address.city || '').trim(),
    state: STATE_CODES[rawState] || '',
    postcode: String(address.zip || '').trim(),
    email: String(order.email || order.customer?.email || '').trim(),
    phone: String(address.phone || order.phone || order.customer?.phone || '').trim(),
  };
}

export function buildFulfillmentPayload(order) {
  const carrier = getCarrier(order.carrier);
  const number = String(order.tracking_number || '').trim();
  if (!number) throw new HttpError(400, 'Add a tracking number before fulfilling.', 'tracking');
  const fulfillmentOrderId = order.shopify_fulfillment_order_id || `gid://shopify/FulfillmentOrder/${order.id}`;
  return {
    fulfillment: {
      notify_customer: true,
      tracking_info: {
        number,
        company: carrier.company,
      },
      line_items_by_fulfillment_order: [
        { fulfillment_order_id: fulfillmentOrderId },
      ],
    },
  };
}

export function createShopifyClient(config, fetchImpl = globalThis.fetch, options = {}) {
  const now = typeof options.now === 'function' ? options.now : Date.now;
  const mode = shopifyAuthMode(config);
  const host = shopifyShopHost(config.shop);
  const root = `https://${host}/admin/api/${config.shopifyApiVersion || '2025-01'}`;
  let cached = null;
  let generation = 0;
  let pending = null;

  function tokenIsFresh(entry) {
    return Boolean(entry) && entry.expiresAt - now() > TOKEN_REFRESH_SKEW_MS;
  }

  function invalidate() {
    cached = null;
    generation += 1;
  }

  async function exchange() {
    const body = new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: String(config.shopifyClientId || '').trim(),
      client_secret: String(config.shopifyClientSecret || '').trim(),
    });
    let response;
    try {
      response = await fetchImpl(`https://${host}/admin/oauth/access_token`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
        },
        body: body.toString(),
      });
    } catch {
      // Drop the underlying error. Fetch failures can echo request details.
      throw shopifyHttpError('token request');
    }
    const data = await readJson(response);
    const accessToken = typeof data.access_token === 'string' ? data.access_token : '';
    const expiresIn = Number(data.expires_in);
    const expiresAt = now() + expiresIn * 1000;
    if (!response.ok || !accessToken || !Number.isFinite(expiresIn) || expiresIn <= 0 || !Number.isFinite(expiresAt)) {
      throw shopifyHttpError('token request', response.status);
    }
    return { accessToken, expiresAt };
  }

  function accessToken() {
    if (mode === 'static') return String(config.shopifyToken || '').trim();
    if (mode !== 'client_credentials') return Promise.reject(shopifyHttpError('request'));
    if (tokenIsFresh(cached)) return cached.accessToken;
    if (pending && pending.gen === generation) return pending.promise;
    const gen = generation;
    const promise = exchange().then((next) => {
      if (gen === generation) cached = next;
      return next.accessToken;
    }).finally(() => {
      if (pending && pending.gen === gen) pending = null;
    });
    pending = { gen, promise };
    return promise;
  }

  async function api(path, requestOptions = {}, retry = true) {
    const token = await accessToken();
    let response;
    try {
      response = await fetchImpl(`${root}${path}`, {
        ...requestOptions,
        headers: {
          'X-Shopify-Access-Token': token,
          'Content-Type': 'application/json',
          Accept: 'application/json',
          ...(requestOptions.headers || {}),
        },
      });
    } catch {
      throw shopifyHttpError('request');
    }
    const data = await readJson(response);
    if (response.status === 401 && mode === 'client_credentials' && retry) {
      invalidate();
      return api(path, requestOptions, false);
    }
    if (!response.ok) throw shopifyHttpError('request', response.status);
    return data;
  }

  return {
    async listUnfulfilled() {
      const data = await api('/orders.json?status=open&fulfillment_status=unfulfilled&limit=50');
      return (data.orders || []).map((order) => ({
        ...redactShopifyOrder(order),
        shipping: shippingFromShopify(order),
      }));
    },
    async getFulfillmentOrders(orderId) {
      const data = await api(`/orders/${encodeURIComponent(orderId)}/fulfillment_orders.json`);
      return data.fulfillment_orders || [];
    },
    async createFulfillment(payload) {
      return api('/fulfillments.json', { method: 'POST', body: JSON.stringify(payload) });
    },
    async updateOrder(orderId, order) {
      return api(`/orders/${encodeURIComponent(orderId)}.json`, {
        method: 'PUT',
        body: JSON.stringify({ order: { id: orderId, ...order } }),
      });
    },
  };
}
