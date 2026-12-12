export const STATE_LABELS = {
  unfulfilled: 'Unfulfilled',
  picking: 'Picking',
  packed: 'Packed',
  label_ready: 'Label Ready',
  dispatched: 'Dispatched',
  needs_attention: 'Needs Attention',
};

export const STATE_ORDER = [
  'needs_attention',
  'picking',
  'unfulfilled',
  'packed',
  'label_ready',
  'dispatched',
];

export const ERROR_TEXT = {
  pick: 'Tick every line on the pick list first.',
  photo: 'Add a photo of the packed parcel first.',
  image: 'Upload a JPEG, PNG, or WebP photo of the packed parcel.',
  heic: 'This photo is HEIC. Retake it, or set the phone camera to Most Compatible so it sends a JPEG.',
  tracking: 'Add a tracking number before fulfilling.',
  note: 'Add a short note so the packer knows what to fix.',
  carrier: 'Choose a carrier.',
  state: 'That order is not ready for this step.',
  pin: 'Manager PIN is required.',
  name: 'Enter your name.',
  unpaid: 'Unpaid — Manager release required',
  hold: 'This order is on hold. Clear it before labelling or fulfilling.',
  password: 'That team password is not right.',
  select: 'Select at least one label-ready order.',
  generic: 'That could not be saved.',
};

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[char]));
}

export function formatWhen(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  try {
    return new Intl.DateTimeFormat('en-AU', {
      timeZone: 'Australia/Brisbane',
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    }).format(date);
  } catch {
    return iso.slice(0, 16).replace('T', ' ');
  }
}

export function stateLabel(state) {
  return STATE_LABELS[state] || state;
}

export function errorText(code) {
  return ERROR_TEXT[code] || ERROR_TEXT.generic;
}

export function kilograms(grams) {
  if (grams == null || grams === '') return '';
  return `${(Number(grams) / 1000).toFixed(1)} kg`;
}

export function centimetres(mm) {
  if (mm == null || mm === '') return '';
  const value = Number(mm) / 10;
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}
