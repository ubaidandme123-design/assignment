const Shipment = require('../models/Shipment');
const AppError = require('../utils/AppError');
const { calculatePrice } = require('../utils/priceCalculator');
const { generateTrackingId } = require('../utils/generateTrackingId');
const { decryptOtpForOwner } = require('../utils/otp');

const MAX_TRACKING_CREATE_RETRIES = 5;

const serializeShipmentForOwner = (doc) => {
  const data = doc.toJSON();
  const otp = doc.deliveryOtp;

  if (
    doc.status === 'Out for Delivery' &&
    otp &&
    otp.encryptedCode &&
    !otp.verifiedAt &&
    otp.expiresAt &&
    new Date(otp.expiresAt).getTime() > Date.now() &&
    otp.attempts < otp.maxAttempts
  ) {
    const code = decryptOtpForOwner(otp.encryptedCode);
    if (code) {
      data.deliveryOtpCode = code;
      data.deliveryOtpExpiresAt = otp.expiresAt;
      data.deliveryOtpAttemptsRemaining = Math.max(0, otp.maxAttempts - otp.attempts);
    }
  }

  return data;
};

// GET /api/shipments/track/:trackingId (Public — never expose phone, email, address, user, or OTP)
const trackShipment = async (req, res, next) => {
  try {
    const trackingId = String(req.params.trackingId || '').trim().toUpperCase();
    if (!trackingId) {
      return next(new AppError('Tracking ID is required', 400));
    }

    const shipment = await Shipment.findOne({ trackingId })
      .populate('rider', 'name vehicleType')
      .select(
        'trackingId status sender.name sender.city receiver.name receiver.city packageDetails price paymentMethod codAmount codStatus rider history createdAt updatedAt'
      );

    if (!shipment) {
      return next(new AppError('Shipment not found', 404));
    }

    res.status(200).json({
      success: true,
      shipment: {
        trackingId: shipment.trackingId,
        status: shipment.status,
        sender: {
          name: shipment.sender.name,
          city: shipment.sender.city,
        },
        receiver: {
          name: shipment.receiver.name,
          city: shipment.receiver.city,
        },
        packageDetails: shipment.packageDetails,
        price: shipment.price,
        paymentMethod: shipment.paymentMethod,
        ...(shipment.paymentMethod === 'COD'
          ? { codAmount: shipment.codAmount, codStatus: shipment.codStatus }
          : {}),
        rider: shipment.rider
          ? {
              name: shipment.rider.name,
              vehicleType: shipment.rider.vehicleType,
            }
          : null,
        history: shipment.history,
        createdAt: shipment.createdAt,
        updatedAt: shipment.updatedAt,
      },
    });
  } catch (err) {
    return next(err);
  }
};

// POST /api/shipments (Private)
const createShipment = async (req, res, next) => {
  try {
    const { sender, receiver, packageDetails, paymentMethod, codAmount } = req.body;

    // Server-side price calculation (never trust client price)
    const price = calculatePrice(packageDetails.weightKg, packageDetails.deliveryType);

    const isCod = paymentMethod === 'COD';
    const finalCodAmount = isCod
      ? typeof codAmount === 'number' && codAmount > 0
        ? Math.round(codAmount * 100) / 100
        : price
      : 0;

    let shipment = null;
    for (let attempt = 0; attempt < MAX_TRACKING_CREATE_RETRIES; attempt += 1) {
      const trackingId = await generateTrackingId(Shipment);
      try {
        shipment = await Shipment.create({
          trackingId,
          user: req.user._id,
          sender,
          receiver,
          packageDetails,
          price,
          status: 'Pending',
          paymentMethod: isCod ? 'COD' : 'Prepaid',
          codAmount: finalCodAmount,
          ...(isCod ? { codStatus: 'Pending' } : {}),
          history: [
            {
              status: 'Pending',
              note: 'Booking confirmed',
              timestamp: new Date(),
            },
          ],
        });
        break;
      } catch (err) {
        if (err.code === 11000 && err.keyPattern && err.keyPattern.trackingId) {
          if (attempt === MAX_TRACKING_CREATE_RETRIES - 1) {
            return next(new AppError('Could not generate a unique tracking ID. Please retry.', 500));
          }
          continue;
        }
        throw err;
      }
    }

    return res.status(201).json({
      success: true,
      shipment: shipment.toJSON(),
    });
  } catch (err) {
    return next(err);
  }
};

// GET /api/shipments/my-shipments (Private)
const getMyShipments = async (req, res, next) => {
  try {
    const { status, page = 1, limit = 20 } = req.validatedQuery || {};
    const filter = { user: req.user._id };
    if (status) {
      filter.status = status;
    }

    const skip = (page - 1) * limit;

    const [shipments, total] = await Promise.all([
      Shipment.find(filter)
        .select('+deliveryOtp.encryptedCode')
        .populate('rider', 'name phone vehicleType vehicleNumber city status')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit),
      Shipment.countDocuments(filter),
    ]);

    return res.status(200).json({
      success: true,
      total,
      page,
      limit,
      pages: Math.ceil(total / limit) || 1,
      shipments: shipments.map(serializeShipmentForOwner),
    });
  } catch (err) {
    return next(err);
  }
};

// GET /api/shipments/:id/otp (Private — owning customer ONLY)
const getShipmentOtp = async (req, res, next) => {
  try {
    const shipment = await Shipment.findById(req.params.id).select('+deliveryOtp.encryptedCode');
    if (!shipment) {
      return next(new AppError('Shipment not found', 404));
    }

    if (shipment.user.toString() !== req.user._id.toString()) {
      return next(new AppError('Forbidden: only the owning customer can view the delivery OTP', 403));
    }

    if (shipment.status !== 'Out for Delivery') {
      return next(new AppError('Delivery OTP is only available when status is Out for Delivery', 400));
    }

    const otp = shipment.deliveryOtp;
    if (!otp || !otp.encryptedCode || otp.verifiedAt) {
      return next(new AppError('No active delivery OTP found for this shipment', 404));
    }

    if (new Date(otp.expiresAt).getTime() <= Date.now()) {
      return next(new AppError('Delivery OTP has expired. Contact support to regenerate it.', 400));
    }

    if (otp.attempts >= otp.maxAttempts) {
      return next(new AppError('Maximum OTP attempts reached. Contact support to regenerate it.', 429));
    }

    const code = decryptOtpForOwner(otp.encryptedCode);
    if (!code) {
      return next(new AppError('Unable to retrieve delivery OTP. Please contact support.', 500));
    }

    return res.status(200).json({
      success: true,
      trackingId: shipment.trackingId,
      otp: code,
      expiresAt: otp.expiresAt,
      attemptsRemaining: Math.max(0, otp.maxAttempts - otp.attempts),
    });
  } catch (err) {
    return next(err);
  }
};

// PATCH /api/shipments/:id/cancel (Private — own shipment only if Pending)
const cancelShipment = async (req, res, next) => {
  try {
    const shipment = await Shipment.findById(req.params.id);
    if (!shipment) {
      return next(new AppError('Shipment not found', 404));
    }

    if (shipment.user.toString() !== req.user._id.toString()) {
      return next(new AppError('Forbidden: you can only cancel your own shipments', 403));
    }

    if (shipment.status !== 'Pending') {
      return next(
        new AppError(
          `Cannot cancel shipment in '${shipment.status}' status. Only Pending shipments can be cancelled.`,
          400
        )
      );
    }

    const reason = req.body?.reason || 'Cancelled by customer';
    shipment.status = 'Cancelled';
    shipment.history.push({
      status: 'Cancelled',
      note: reason,
      timestamp: new Date(),
    });

    await shipment.save();

    return res.status(200).json({
      success: true,
      shipment: shipment.toJSON(),
    });
  } catch (err) {
    return next(err);
  }
};

module.exports = {
  trackShipment,
  createShipment,
  getMyShipments,
  getShipmentOtp,
  cancelShipment,
};
