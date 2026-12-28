const Shipment = require('../models/Shipment');
const Rider = require('../models/Rider');
const AppError = require('../utils/AppError');
const { isValidTransition, escapeRegex } = require('../utils/statusTransitions');
const { buildOtpData, verifyOtpHash } = require('../utils/otp');

const releaseRiderIfIdle = async (riderId, excludeShipmentId = null) => {
  if (!riderId) return;
  const query = {
    rider: riderId,
    status: { $in: ['Pending', 'Picked Up', 'In Transit', 'Out for Delivery'] },
  };
  if (excludeShipmentId) {
    query._id = { $ne: excludeShipmentId };
  }
  const activeCount = await Shipment.countDocuments(query);
  if (activeCount === 0) {
    await Rider.findByIdAndUpdate(riderId, { status: 'Available' });
  }
};

// GET /api/admin/stats
const getStats = async (_req, res, next) => {
  try {
    const [shipmentFacetResult, riderCounts] = await Promise.all([
      Shipment.aggregate([
        {
          $facet: {
            totals: [{ $count: 'count' }],
            byStatus: [
              {
                $group: {
                  _id: '$status',
                  count: { $sum: 1 },
                },
              },
            ],
            revenue: [
              { $match: { status: 'Delivered' } },
              {
                $group: {
                  _id: null,
                  totalRevenue: { $sum: '$price' },
                },
              },
            ],
            cod: [
              { $match: { paymentMethod: 'COD' } },
              {
                $group: {
                  _id: null,
                  totalOrders: { $sum: 1 },
                  totalCodAmount: { $sum: '$codAmount' },
                  pendingAmount: {
                    $sum: {
                      $cond: [{ $eq: ['$codStatus', 'Pending'] }, '$codAmount', 0],
                    },
                  },
                  collectedAmount: {
                    $sum: {
                      $cond: [{ $eq: ['$codStatus', 'Collected'] }, '$codAmount', 0],
                    },
                  },
                  settledAmount: {
                    $sum: {
                      $cond: [{ $eq: ['$codStatus', 'Settled'] }, '$codAmount', 0],
                    },
                  },
                  pendingCount: {
                    $sum: { $cond: [{ $eq: ['$codStatus', 'Pending'] }, 1, 0] },
                  },
                  collectedCount: {
                    $sum: { $cond: [{ $eq: ['$codStatus', 'Collected'] }, 1, 0] },
                  },
                  settledCount: {
                    $sum: { $cond: [{ $eq: ['$codStatus', 'Settled'] }, 1, 0] },
                  },
                },
              },
            ],
          },
        },
      ]),
      Rider.aggregate([
        {
          $group: {
            _id: '$status',
            count: { $sum: 1 },
          },
        },
      ]),
    ]);

    const facet = shipmentFacetResult[0] || {};
    const statusMap = {};
    for (const item of facet.byStatus || []) {
      statusMap[item._id] = item.count;
    }

    const codSummary = (facet.cod && facet.cod[0]) || {
      totalOrders: 0,
      totalCodAmount: 0,
      pendingAmount: 0,
      collectedAmount: 0,
      settledAmount: 0,
      pendingCount: 0,
      collectedCount: 0,
      settledCount: 0,
    };

    const riderMap = {};
    let totalRiders = 0;
    for (const item of riderCounts) {
      riderMap[item._id] = item.count;
      totalRiders += item.count;
    }

    return res.status(200).json({
      success: true,
      stats: {
        total: (facet.totals && facet.totals[0]?.count) || 0,
        pending: statusMap.Pending || 0,
        pickedUp: statusMap['Picked Up'] || 0,
        inTransit: statusMap['In Transit'] || 0,
        outForDelivery: statusMap['Out for Delivery'] || 0,
        delivered: statusMap.Delivered || 0,
        cancelled: statusMap.Cancelled || 0,
        revenue: (facet.revenue && facet.revenue[0]?.totalRevenue) || 0,
        cod: {
          totalOrders: codSummary.totalOrders,
          totalCodAmount: codSummary.totalCodAmount,
          pendingAmount: codSummary.pendingAmount,
          collectedAmount: codSummary.collectedAmount,
          settledAmount: codSummary.settledAmount,
          pendingCount: codSummary.pendingCount,
          collectedCount: codSummary.collectedCount,
          settledCount: codSummary.settledCount,
        },
        riders: {
          total: totalRiders,
          available: riderMap.Available || 0,
          onDelivery: riderMap['On Delivery'] || 0,
          inactive: riderMap.Inactive || 0,
        },
      },
    });
  } catch (err) {
    return next(err);
  }
};

// GET /api/admin/shipments
const getAllShipments = async (req, res, next) => {
  try {
    const {
      status,
      search,
      paymentMethod,
      codStatus,
      page = 1,
      limit = 10,
    } = req.validatedQuery || {};

    const filter = {};
    if (status) filter.status = status;
    if (paymentMethod) filter.paymentMethod = paymentMethod;
    if (codStatus) filter.codStatus = codStatus;

    if (search) {
      const escaped = escapeRegex(search);
      const regex = new RegExp(escaped, 'i');
      filter.$or = [
        { trackingId: regex },
        { 'sender.name': regex },
        { 'sender.city': regex },
        { 'receiver.name': regex },
        { 'receiver.city': regex },
      ];
    }

    const skip = (page - 1) * limit;

    const [shipments, total] = await Promise.all([
      Shipment.find(filter)
        .populate('user', 'name email phone')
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
      shipments: shipments.map((s) => s.toJSON()),
    });
  } catch (err) {
    return next(err);
  }
};

// PATCH /api/admin/shipments/:id/status
const updateShipmentStatus = async (req, res, next) => {
  try {
    const { status, note, riderId } = req.body;

    const shipment = await Shipment.findById(req.params.id);
    if (!shipment) {
      return next(new AppError('Shipment not found', 404));
    }

    if (status === 'Delivered') {
      return next(
        new AppError(
          'Delivered status can only be set through POST /api/admin/shipments/:id/verify-delivery-otp using the customer OTP',
          400
        )
      );
    }

    if (!isValidTransition(shipment.status, status)) {
      return next(
        new AppError(
          `Invalid status transition from '${shipment.status}' to '${status}'`,
          400
        )
      );
    }

    if (riderId) {
      const rider = await Rider.findById(riderId);
      if (!rider) {
        return next(new AppError('Rider not found', 404));
      }
      if (rider.status === 'Inactive') {
        return next(new AppError('Cannot assign an inactive rider', 400));
      }
      shipment.rider = rider._id;
      rider.status = 'On Delivery';
      await rider.save();
    }

    const previousStatus = shipment.status;
    shipment.status = status;

    let otpMetadata = null;
    if (status === 'Out for Delivery') {
      const { otpDocument } = await buildOtpData();
      shipment.deliveryOtp = otpDocument;
      otpMetadata = {
        otpGenerated: true,
        otpExpiresAt: otpDocument.expiresAt,
      };
    } else if (previousStatus === 'Out for Delivery' && status === 'In Transit') {
      shipment.deliveryOtp = {
        hash: null,
        encryptedCode: null,
        expiresAt: null,
        attempts: 0,
        maxAttempts: Number(process.env.OTP_MAX_ATTEMPTS) || 5,
        verifiedAt: null,
      };
    }

    if (status === 'Cancelled' && shipment.rider) {
      await releaseRiderIfIdle(shipment.rider, shipment._id);
    }

    shipment.history.push({
      status,
      note:
        note ||
        (status === 'Out for Delivery'
          ? 'Parcel is out for delivery. OTP sent to customer.'
          : `Status updated to ${status}`),
      timestamp: new Date(),
    });

    await shipment.save();
    await shipment.populate('rider', 'name phone vehicleType vehicleNumber city status');

    return res.status(200).json({
      success: true,
      shipment: shipment.toJSON(),
      ...(otpMetadata || {}),
    });
  } catch (err) {
    return next(err);
  }
};

// POST /api/admin/shipments/:id/verify-delivery-otp
const verifyDeliveryOtp = async (req, res, next) => {
  try {
    const { otp, note } = req.body;

    const shipment = await Shipment.findById(req.params.id).select(
      '+deliveryOtp.hash +deliveryOtp.encryptedCode'
    );
    if (!shipment) {
      return next(new AppError('Shipment not found', 404));
    }

    if (shipment.status !== 'Out for Delivery') {
      return next(
        new AppError(
          `Cannot verify delivery OTP when shipment status is '${shipment.status}'. Expected 'Out for Delivery'.`,
          400
        )
      );
    }

    const otpData = shipment.deliveryOtp;
    if (!otpData || !otpData.hash || otpData.verifiedAt) {
      return next(new AppError('No active delivery OTP found for this shipment', 400));
    }

    if (!otpData.expiresAt || new Date(otpData.expiresAt).getTime() <= Date.now()) {
      return next(new AppError('Delivery OTP has expired. Please regenerate OTP.', 400));
    }

    if (otpData.attempts >= otpData.maxAttempts) {
      return next(
        new AppError('Maximum OTP verification attempts exceeded. Please regenerate OTP.', 429)
      );
    }

    const isMatch = await verifyOtpHash(otp, otpData.hash);
    if (!isMatch) {
      shipment.deliveryOtp.attempts += 1;
      await shipment.save();

      const remaining = Math.max(0, otpData.maxAttempts - shipment.deliveryOtp.attempts);
      if (remaining === 0) {
        return next(
          new AppError(
            'Invalid OTP. Maximum attempts exceeded. Please regenerate OTP.',
            429
          )
        );
      }

      return next(
        new AppError(`Invalid OTP. ${remaining} attempt(s) remaining.`, 400)
      );
    }

    shipment.status = 'Delivered';
    shipment.deliveryOtp.verifiedAt = new Date();
    shipment.deliveryOtp.hash = null;
    shipment.deliveryOtp.encryptedCode = null;

    if (shipment.paymentMethod === 'COD' && shipment.codStatus === 'Pending') {
      shipment.codStatus = 'Collected';
      shipment.codCollectedAt = new Date();
    }

    shipment.history.push({
      status: 'Delivered',
      note: note || 'Delivered (verified via customer OTP)',
      timestamp: new Date(),
    });

    await shipment.save();

    if (shipment.rider) {
      await releaseRiderIfIdle(shipment.rider, shipment._id);
    }

    await shipment.populate('rider', 'name phone vehicleType vehicleNumber city status');

    return res.status(200).json({
      success: true,
      message: 'Delivery OTP verified and shipment marked as Delivered',
      shipment: shipment.toJSON(),
    });
  } catch (err) {
    return next(err);
  }
};

// POST /api/admin/shipments/:id/resend-otp
const resendDeliveryOtp = async (req, res, next) => {
  try {
    const shipment = await Shipment.findById(req.params.id);
    if (!shipment) {
      return next(new AppError('Shipment not found', 404));
    }

    if (shipment.status !== 'Out for Delivery') {
      return next(
        new AppError('Delivery OTP can only be regenerated for Out for Delivery shipments', 400)
      );
    }

    const { otpDocument } = await buildOtpData();
    shipment.deliveryOtp = otpDocument;
    shipment.history.push({
      status: 'Out for Delivery',
      note: 'Delivery OTP regenerated for customer verification',
      timestamp: new Date(),
    });

    await shipment.save();

    return res.status(200).json({
      success: true,
      message: 'Delivery OTP regenerated successfully',
      otpExpiresAt: otpDocument.expiresAt,
      maxAttempts: otpDocument.maxAttempts,
    });
  } catch (err) {
    return next(err);
  }
};

// PATCH /api/admin/shipments/:id/assign-rider
const assignRider = async (req, res, next) => {
  try {
    const { riderId, note } = req.body;

    const [shipment, rider] = await Promise.all([
      Shipment.findById(req.params.id),
      Rider.findById(riderId),
    ]);

    if (!shipment) {
      return next(new AppError('Shipment not found', 404));
    }
    if (!rider) {
      return next(new AppError('Rider not found', 404));
    }
    if (['Delivered', 'Cancelled'].includes(shipment.status)) {
      return next(new AppError(`Cannot assign rider to a '${shipment.status}' shipment`, 400));
    }
    if (rider.status === 'Inactive') {
      return next(new AppError('Cannot assign an inactive rider', 400));
    }

    const previousRiderId = shipment.rider;
    shipment.rider = rider._id;
    shipment.history.push({
      status: shipment.status,
      note: note || `Rider assigned: ${rider.name} (${rider.vehicleType} - ${rider.vehicleNumber})`,
      timestamp: new Date(),
    });

    rider.status = 'On Delivery';
    await Promise.all([shipment.save(), rider.save()]);

    if (previousRiderId && previousRiderId.toString() !== rider._id.toString()) {
      await releaseRiderIfIdle(previousRiderId, shipment._id);
    }

    await shipment.populate('rider', 'name phone vehicleType vehicleNumber city status');

    return res.status(200).json({
      success: true,
      shipment: shipment.toJSON(),
    });
  } catch (err) {
    return next(err);
  }
};

// PATCH /api/admin/shipments/:id/cod-settle
const settleCod = async (req, res, next) => {
  try {
    const shipment = await Shipment.findById(req.params.id);
    if (!shipment) {
      return next(new AppError('Shipment not found', 404));
    }

    if (shipment.paymentMethod !== 'COD') {
      return next(new AppError('This shipment is not a Cash on Delivery (COD) order', 400));
    }

    if (shipment.codStatus === 'Settled') {
      return next(new AppError('COD amount has already been settled', 400));
    }

    if (shipment.codStatus !== 'Collected') {
      return next(
        new AppError('COD amount must be Collected (shipment delivered) before it can be settled', 400)
      );
    }

    shipment.codStatus = 'Settled';
    shipment.codSettledAt = new Date();
    shipment.history.push({
      status: shipment.status,
      note: req.body?.note || `COD amount of ${shipment.codAmount} settled`,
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

// DELETE /api/admin/shipments/:id
const deleteShipment = async (req, res, next) => {
  try {
    const shipment = await Shipment.findByIdAndDelete(req.params.id);
    if (!shipment) {
      return next(new AppError('Shipment not found', 404));
    }

    if (shipment.rider) {
      await releaseRiderIfIdle(shipment.rider, shipment._id);
    }

    return res.status(200).json({
      success: true,
      message: 'Shipment deleted successfully',
    });
  } catch (err) {
    return next(err);
  }
};

// Rider Management
// POST /api/admin/riders
const createRider = async (req, res, next) => {
  try {
    const rider = await Rider.create(req.body);
    return res.status(201).json({
      success: true,
      rider: rider.toJSON(),
    });
  } catch (err) {
    return next(err);
  }
};

// GET /api/admin/riders
const getRiders = async (req, res, next) => {
  try {
    const { status, city } = req.validatedQuery || {};
    const filter = {};
    if (status) filter.status = status;
    if (city) filter.city = new RegExp(`^${escapeRegex(city)}$`, 'i');

    const riders = await Rider.find(filter).sort({ createdAt: -1 });
    return res.status(200).json({
      success: true,
      total: riders.length,
      riders: riders.map((r) => r.toJSON()),
    });
  } catch (err) {
    return next(err);
  }
};

// PATCH /api/admin/riders/:id
const updateRider = async (req, res, next) => {
  try {
    const rider = await Rider.findByIdAndUpdate(req.params.id, req.body, {
      new: true,
      runValidators: true,
    });
    if (!rider) {
      return next(new AppError('Rider not found', 404));
    }

    return res.status(200).json({
      success: true,
      rider: rider.toJSON(),
    });
  } catch (err) {
    return next(err);
  }
};

// DELETE /api/admin/riders/:id
const deleteRider = async (req, res, next) => {
  try {
    const activeShipments = await Shipment.countDocuments({
      rider: req.params.id,
      status: { $in: ['Pending', 'Picked Up', 'In Transit', 'Out for Delivery'] },
    });

    if (activeShipments > 0) {
      return next(
        new AppError('Cannot delete rider while assigned to active shipments', 400)
      );
    }

    const rider = await Rider.findByIdAndDelete(req.params.id);
    if (!rider) {
      return next(new AppError('Rider not found', 404));
    }

    return res.status(200).json({
      success: true,
      message: 'Rider deleted successfully',
    });
  } catch (err) {
    return next(err);
  }
};

module.exports = {
  getStats,
  getAllShipments,
  updateShipmentStatus,
  verifyDeliveryOtp,
  resendDeliveryOtp,
  assignRider,
  settleCod,
  deleteShipment,
  createRider,
  getRiders,
  updateRider,
  deleteRider,
};
