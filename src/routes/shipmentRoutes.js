const express = require('express');
const {
  trackShipment,
  createShipment,
  getMyShipments,
  getShipmentOtp,
  cancelShipment,
} = require('../controllers/shipmentController');
const { protect } = require('../middleware/authMiddleware');
const validate = require('../middleware/validate');
const {
  createShipmentSchema,
  myShipmentsQuerySchema,
  cancelShipmentSchema,
} = require('../validators/shipmentValidator');

const router = express.Router();

// Public tracking route (must come before /:id routes)
router.get('/track/:trackingId', trackShipment);

// Private customer routes
router.get('/my-shipments', protect, validate(myShipmentsQuerySchema, 'query'), getMyShipments);
router.post('/', protect, validate(createShipmentSchema), createShipment);
router.get('/:id/otp', protect, getShipmentOtp);
router.patch('/:id/cancel', protect, validate(cancelShipmentSchema), cancelShipment);

module.exports = router;
