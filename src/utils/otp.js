const crypto = require('crypto');
const bcrypt = require('bcryptjs');

const BCRYPT_ROUNDS = 10;
const ALGORITHM = 'aes-256-gcm';

const getEncryptionKey = () => {
  const secret = process.env.OTP_SECRET || process.env.JWT_SECRET;
  if (!secret) {
    throw new Error('OTP_SECRET or JWT_SECRET must be configured');
  }
  return crypto.createHash('sha256').update(secret).digest();
};

const generateOtpCode = () => String(crypto.randomInt(100000, 1000000));

const hashOtp = async (code) => bcrypt.hash(String(code), BCRYPT_ROUNDS);

const verifyOtpHash = async (code, hash) => {
  if (!code || !hash) return false;
  return bcrypt.compare(String(code), hash);
};

/**
 * Encrypts the OTP solely so the owning customer can retrieve it while
 * the shipment is "Out for Delivery". Verification always uses the bcrypt hash.
 */
const encryptOtpForOwner = (code) => {
  const key = getEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  const encrypted = Buffer.concat([cipher.update(String(code), 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`;
};

const decryptOtpForOwner = (payload) => {
  if (!payload || typeof payload !== 'string') return null;
  const parts = payload.split(':');
  if (parts.length !== 3) return null;

  try {
    const [ivHex, authTagHex, dataHex] = parts;
    const key = getEncryptionKey();
    const iv = Buffer.from(ivHex, 'hex');
    const authTag = Buffer.from(authTagHex, 'hex');
    const encrypted = Buffer.from(dataHex, 'hex');
    const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
    return decrypted.toString('utf8');
  } catch {
    return null;
  }
};

const buildOtpData = async () => {
  const code = generateOtpCode();
  const hash = await hashOtp(code);
  const encryptedCode = encryptOtpForOwner(code);
  const expiresMinutes = Number(process.env.OTP_EXPIRES_MINUTES) || 60;
  const maxAttempts = Number(process.env.OTP_MAX_ATTEMPTS) || 5;
  const expiresAt = new Date(Date.now() + expiresMinutes * 60 * 1000);

  return {
    code,
    otpDocument: {
      hash,
      encryptedCode,
      expiresAt,
      attempts: 0,
      maxAttempts,
      verifiedAt: null,
    },
  };
};

module.exports = {
  generateOtpCode,
  hashOtp,
  verifyOtpHash,
  encryptOtpForOwner,
  decryptOtpForOwner,
  buildOtpData,
};
