const crypto = require('crypto');

const MAX_ATTEMPTS = 10;

const createCandidateId = () => {
  const num = crypto.randomInt(100000, 1000000);
  return `TRK-${num}`;
};

/**
 * Generate a unique tracking ID (e.g., TRK-482910), retrying on DB collision.
 * Callers should also retry creation if MongoDB raises a duplicate key error (11000).
 *
 * @param {import('mongoose').Model} ShipmentModel
 * @returns {Promise<string>}
 */
const generateTrackingId = async (ShipmentModel) => {
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const candidate = createCandidateId();
    const exists = await ShipmentModel.exists({ trackingId: candidate });
    if (!exists) {
      return candidate;
    }
  }
  throw new Error('Failed to generate a unique tracking ID after multiple attempts');
};

module.exports = { generateTrackingId, createCandidateId };
