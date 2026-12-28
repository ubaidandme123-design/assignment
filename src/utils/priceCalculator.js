const PRICING_RATES = {
  Standard: { baseFee: 250, perKgRate: 120 },
  Express: { baseFee: 450, perKgRate: 200 },
};

/**
 * Calculate shipping price server-side based on weight (kg) and delivery type.
 * Never trusts any price supplied by the client.
 *
 * @param {number} weightKg
 * @param {'Standard' | 'Express'} deliveryType
 * @returns {number}
 */
const calculatePrice = (weightKg, deliveryType) => {
  const rate = PRICING_RATES[deliveryType];
  if (!rate) {
    throw new Error(`Invalid delivery type: ${deliveryType}`);
  }

  const numericWeight = Number(weightKg);
  if (!Number.isFinite(numericWeight) || numericWeight <= 0) {
    throw new Error('weightKg must be a positive number');
  }

  const total = rate.baseFee + numericWeight * rate.perKgRate;
  return Math.round(total * 100) / 100;
};

module.exports = { calculatePrice, PRICING_RATES };
