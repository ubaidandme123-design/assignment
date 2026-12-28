const SHIPMENT_STATUSES = [
  'Pending',
  'Picked Up',
  'In Transit',
  'Out for Delivery',
  'Delivered',
  'Cancelled',
];

const ALLOWED_TRANSITIONS = {
  Pending: ['Picked Up', 'Cancelled'],
  'Picked Up': ['In Transit', 'Cancelled'],
  'In Transit': ['Out for Delivery'],
  'Out for Delivery': ['In Transit'], // "Delivered" is allowed ONLY via OTP verification endpoint
  Delivered: [],
  Cancelled: [],
};

const isValidTransition = (fromStatus, toStatus) => {
  const allowed = ALLOWED_TRANSITIONS[fromStatus] || [];
  return allowed.includes(toStatus);
};

const escapeRegex = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

module.exports = {
  SHIPMENT_STATUSES,
  ALLOWED_TRANSITIONS,
  isValidTransition,
  escapeRegex,
};
