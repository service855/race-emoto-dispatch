import { getCarrier } from './carriers.js';
import { HttpError, safeImageUrl } from './http.js';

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

export function createShopifyClient(config, fetchImpl = globalThis.fetch) {
  const root = `https://${config.shop}/admin/api/${config.shopifyApiVersion}`;
  async function api(path, options = {}) {
    const response = await fetchImpl(`${root}${path}`, {
      ...options,
      headers: {
        'X-Shopify-Access-Token': config.shopifyToken,
        'Content-Type': 'application/json',
        Accept: 'application/json',
        ...(options.headers || {}),
      },
    });
    const text = await response.text();
    let data = {};
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = {};
    }
    if (!response.ok) {
      throw new HttpError(502, `Shopify request failed (${response.status}).`);
    }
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
