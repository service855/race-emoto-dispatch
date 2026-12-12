export const CARRIERS = [
  { id: 'auspost', label: 'Australia Post MyPost Business', company: 'Australia Post' },
  { id: 'sendle', label: 'Sendle', company: 'Sendle' },
  { id: 'starshipit', label: 'Starshipit', company: 'Starshipit' },
  { id: 'manual', label: 'Manual / other', company: 'Other' },
];

export const MYPOST_SERVICES = {
  PP: 'Parcel Post',
  EXP: 'Express Post',
};

/** Domestic MyPost Business bulk-import columns. Header text matches Australia Post's template. */
export const MYPOST_CSV_HEADERS = [
  'Send From Name',
  'Send From Business Name',
  'Send From Address Line 1',
  'Send From Suburb',
  'Send From State',
  'Send From Postcode',
  'Send From Phone Number',
  'Send from Email Address',
  'Deliver To Name',
  'Deliver To Business Name',
  'Deliver To Address Line 1',
  'Deliver to Address Line 2',
  'Deliver To Suburb',
  'Deliver To State',
  'Deliver To Postcode',
  'Deliver To Email Address',
  'Deliver To Phone Number',
  'Item Packaging Type',
  'Item Delivery Service',
  'Item weight',
  'Item length',
  'Item width',
  'Item height',
  'Delivery Instructions',
  'Additional Label Information 1',
  'Signature on Delivery',
  'Item Dangerous Goods Flag',
  'Schedule 8 or medicinal cannabis',
];

export function getCarrier(id) {
  return CARRIERS.find((carrier) => carrier.id === id) || CARRIERS.find((carrier) => carrier.id === 'manual');
}

/**
 * Carrier adapters. Australia Post MyPost Business is the dispatch carrier.
 * Credentials stay empty until the account exists. Until then, lodge locally
 * and upload the CSV export in MyPost Business.
 */
export const adapters = {
  auspost: {
    id: 'auspost',
    lodge(orders, config = {}) {
      const ready = Boolean(config.mypostApiKey && config.mypostAccount);
      return {
        adapter: 'mypost-business',
        mode: ready ? 'account-ready' : 'csv',
        reference: null,
        message: ready
          ? 'MyPost Business credentials are saved. This preview still does not call Australia Post. Upload the CSV in MyPost Business to lodge the batch.'
          : 'MyPost Business account is not connected yet. Export the CSV and upload it in MyPost Business.',
        orderIds: orders.map((order) => order.id),
      };
    },
  },
  sendle: {
    id: 'sendle',
    lodge(orders) {
      return localLodge('sendle', orders);
    },
  },
  starshipit: {
    id: 'starshipit',
    lodge(orders) {
      return localLodge('starshipit', orders);
    },
  },
  manual: {
    id: 'manual',
    lodge(orders) {
      return localLodge('manual', orders);
    },
  },
};

function localLodge(id, orders) {
  const carrier = getCarrier(id);
  return {
    adapter: carrier.id,
    mode: 'local',
    reference: null,
    message: `${carrier.label} is not connected for electronic lodging. This manifest is the handover sheet. Add credentials in the ${carrier.label} adapter when the carrier is chosen.`,
    orderIds: orders.map((order) => order.id),
  };
}

export function lodgeWithCarrier(carrierId, orders, config = {}) {
  const adapter = adapters[carrierId] || adapters.manual;
  return adapter.lodge(orders, config);
}

function csvCell(value) {
  const text = String(value ?? '');
  if (/[",\n\r]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

function kilos(grams) {
  if (grams == null || grams === '') return '';
  const value = Number(grams) / 1000;
  if (!Number.isFinite(value) || value <= 0) return '';
  return value.toFixed(3).replace(/\.?0+$/, '');
}

function centimetres(mm) {
  if (mm == null || mm === '') return '';
  const value = Number(mm) / 10;
  if (!Number.isFinite(value) || value <= 0) return '';
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

export function mypostRowWarnings(order) {
  const label = order.name || order.id || 'Order';
  const warnings = [];
  const postcode = String(order.ship_postcode || '').trim();
  if (!/^\d{4}$/.test(postcode)) warnings.push(`Order ${label} is missing a postcode.`);
  if (!kilos(order.weight_grams)) warnings.push(`Order ${label} is missing a weight.`);
  return warnings;
}

function clip(value, max) {
  return String(value ?? '').trim().slice(0, max);
}

/**
 * MyPost Business domestic CSV.
 * Sender street, suburb, state, and postcode stay blank unless RETURN_ADDRESS
 * is set, and that value is only copied into the first sender address line.
 * Item Delivery Service is PP (Parcel Post) or EXP (Express Post).
 */
export function buildMyPostCsv(orders, config = {}, service = 'PP') {
  const code = service === 'EXP' ? 'EXP' : 'PP';
  const sender = clip(config.senderName || 'Race E-Moto', 35);
  const business = clip(config.senderBusiness || 'New System Developments Pty Ltd', 40);
  const fromLine = String(config.returnAddress || '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean)[0] || '';
  const senderPhone = String(config.senderPhone || '0490805069').replace(/\D/g, '').slice(0, 10);
  const senderEmail = clip(config.senderEmail || 'bdm@race-emoto.com.au', 50);
  const warnings = orders.flatMap(mypostRowWarnings);
  const rows = orders.map((order) => [
    sender,
    business,
    fromLine.slice(0, 40),
    '',
    '',
    '',
    senderPhone,
    senderEmail,
    clip(order.customer_name, 35),
    clip(order.ship_business, 40),
    clip(order.ship_address1, 40),
    clip(order.ship_address2, 40),
    clip(order.ship_suburb, 40),
    clip(order.ship_state, 40),
    clip(order.ship_postcode, 4),
    clip(order.ship_email, 50),
    clip(order.ship_phone, 20),
    'OWN_PACKAGING',
    code,
    kilos(order.weight_grams),
    centimetres(order.length_mm),
    centimetres(order.width_mm),
    centimetres(order.height_mm),
    clip(order.delivery_instructions, 128),
    clip(order.name || order.id, 50),
    'NO',
    'NO',
    'NO',
  ]);
  const csv = [MYPOST_CSV_HEADERS, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
  return { csv, warnings };
}
