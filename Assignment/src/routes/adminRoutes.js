const express = require('express');
const rateLimit = require('express-rate-limit');
const {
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
} = require('../controllers/adminController');
const { protect, authorize } = require('../middleware/authMiddleware');
const validate = require('../middleware/validate');
const {
  adminShipmentsQuerySchema,
  updateStatusSchema,
  verifyOtpSchema,
  assignRiderSchema,
  settleCodSchema,
  createRiderSchema,
  updateRiderSchema,
  listRidersQuerySchema,
} = require('../validators/adminValidator');

const router = express.Router();

const otpLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: Number(process.env.OTP_RATE_LIMIT_MAX) || 20,
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => process.env.NODE_ENV === 'test',
  message: {
    success: false,
    message: 'Too many OTP verification requests. Please try again later.',
  },
});

// Protect all admin routes
router.use(protect, authorize('admin'));

// Analytics & stats
router.get('/stats', getStats);

// Shipments management
router.get('/shipments', validate(adminShipmentsQuerySchema, 'query'), getAllShipments);
router.patch('/shipments/:id/status', validate(updateStatusSchema), updateShipmentStatus);
router.post(
  '/shipments/:id/verify-delivery-otp',
  otpLimiter,
  validate(verifyOtpSchema),
  verifyDeliveryOtp
);
router.post('/shipments/:id/resend-otp', resendDeliveryOtp);
router.patch('/shipments/:id/assign-rider', validate(assignRiderSchema), assignRider);
router.patch('/shipments/:id/cod-settle', validate(settleCodSchema), settleCod);
router.delete('/shipments/:id', deleteShipment);

// Riders management (Unique Feature 1)
router.get('/riders', validate(listRidersQuerySchema, 'query'), getRiders);
router.post('/riders', validate(createRiderSchema), createRider);
router.patch('/riders/:id', validate(updateRiderSchema), updateRider);
router.delete('/riders/:id', deleteRider);

module.exports = router;
