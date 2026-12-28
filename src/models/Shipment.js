const mongoose = require('mongoose');
const { SHIPMENT_STATUSES } = require('../utils/statusTransitions');

const contactSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    phone: { type: String, required: true, trim: true },
    city: { type: String, required: true, trim: true },
    address: { type: String, required: true, trim: true },
  },
  { _id: false }
);

const historySchema = new mongoose.Schema(
  {
    status: { type: String, enum: SHIPMENT_STATUSES, required: true },
    note: { type: String, default: '', trim: true },
    timestamp: { type: Date, default: Date.now },
  },
  { _id: false }
);

const deliveryOtpSchema = new mongoose.Schema(
  {
    hash: { type: String, select: false, default: null },
    encryptedCode: { type: String, select: false, default: null },
    expiresAt: { type: Date, default: null },
    attempts: { type: Number, default: 0 },
    maxAttempts: { type: Number, default: 5 },
    verifiedAt: { type: Date, default: null },
  },
  { _id: false }
);

const shipmentSchema = new mongoose.Schema(
  {
    trackingId: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      uppercase: true,
      index: true,
    },
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    sender: {
      type: contactSchema,
      required: true,
    },
    receiver: {
      type: contactSchema,
      required: true,
    },
    packageDetails: {
      category: { type: String, required: true, trim: true },
      weightKg: {
        type: Number,
        required: true,
        min: [0.1, 'weightKg must be at least 0.1 kg'],
      },
      deliveryType: {
        type: String,
        enum: ['Standard', 'Express'],
        required: true,
      },
    },
    price: {
      type: Number,
      required: true,
      min: 0,
    },
    status: {
      type: String,
      enum: SHIPMENT_STATUSES,
      default: 'Pending',
      index: true,
    },
    history: {
      type: [historySchema],
      default: [],
    },
    // Unique Feature 1: Rider assignment & Delivery OTP
    rider: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Rider',
      default: null,
    },
    deliveryOtp: {
      type: deliveryOtpSchema,
      default: () => ({}),
    },
    // Unique Feature 2: Cash on Delivery (COD) tracking & settlement
    paymentMethod: {
      type: String,
      enum: ['Prepaid', 'COD'],
      default: 'Prepaid',
      index: true,
    },
    codAmount: {
      type: Number,
      default: 0,
      min: 0,
    },
    codStatus: {
      type: String,
      enum: ['Pending', 'Collected', 'Settled'],
      index: true,
    },
    codCollectedAt: {
      type: Date,
      default: null,
    },
    codSettledAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

shipmentSchema.set('toJSON', {
  transform: (_doc, ret) => {
    delete ret.__v;
    if (ret.deliveryOtp) {
      delete ret.deliveryOtp.hash;
      delete ret.deliveryOtp.encryptedCode;
    }
    return ret;
  },
});

module.exports = mongoose.model('Shipment', shipmentSchema);
