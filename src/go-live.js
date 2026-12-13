import { shopifyAuthMode, shopifyConfigured, shopifyShopHost } from './config.js';

export const APP_VERSION = '1.1.0';

export const SHOPIFY_SCOPES = [
  'read_orders',
  'write_orders',
  'write_assigned_fulfillment_orders',
  'write_merchant_managed_fulfillment_orders',
  'read_products',
];

export function goLiveStatus(config) {
  const shop = shopifyShopHost(config.shop);
  const connected = shopifyConfigured(config);
  const mypostReady = Boolean(config.mypostApiKey && config.mypostAccount);
  return {
    version: APP_VERSION,
    entity: {
      legal_name: 'New System Developments Pty Ltd',
      trading_name: 'Race E-Moto',
      abn: '86 167 195 119',
      website: 'https://www.race-emoto.com.au',
      email: 'bdm@race-emoto.com.au',
      phone: '0490 805 069',
    },
    shopify: {
      shop,
      expected_shop: 'khaxtt-hz.myshopify.com',
      shop_matches: shop === 'khaxtt-hz.myshopify.com',
      connected,
      mode: connected ? 'live' : 'demo',
      auth_mode: shopifyAuthMode(config),
      fulfillment: config.enableFulfillment ? 'live' : 'dry-run',
      scopes: SHOPIFY_SCOPES,
    },
    mypost: {
      mode: mypostReady ? 'api' : 'csv',
      account_set: Boolean(config.mypostAccount),
      key_set: Boolean(config.mypostApiKey),
    },
    sender: {
      name: config.senderName || 'Race E-Moto',
      return_address_set: Boolean(String(config.returnAddress || '').trim()),
    },
  };
}