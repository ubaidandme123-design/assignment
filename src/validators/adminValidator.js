const { z } = require('zod');
const { SHIPMENT_STATUSES } = require('../utils/statusTransitions');

const objectIdRegex = /^[0-9a-fA-F]{24}$/;

const adminShipmentsQuerySchema = z.object({
  status: z.enum(SHIPMENT_STATUSES).optional(),
  search: z.string().trim().max(100).optional(),
  paymentMethod: z.enum(['Prepaid', 'COD']).optional(),
  codStatus: z.enum(['Pending', 'Collected', 'Settled']).optional(),
  page: z.coerce.number().int().min(1).optional().default(1),
  limit: z.coerce.number().int().min(1).max(100).optional().default(10),
});

const updateStatusSchema = z.object({
  status: z.enum(SHIPMENT_STATUSES),
  note: z.string().trim().max(300).optional(),
  riderId: z.string().regex(objectIdRegex, 'Invalid riderId').optional(),
});

const verifyOtpSchema = z.object({
  otp: z.string().trim().regex(/^\d{6}$/, 'OTP must be a 6-digit number'),
  note: z.string().trim().max(300).optional(),
});

const assignRiderSchema = z.object({
  riderId: z.string().regex(objectIdRegex, 'Invalid riderId'),
  note: z.string().trim().max(300).optional(),
});

const settleCodSchema = z.object({
  note: z.string().trim().max(300).optional(),
});

const createRiderSchema = z.object({
  name: z.string().trim().min(2, 'Name must be at least 2 characters').max(100),
  phone: z.string().trim().min(7, 'Valid phone number is required').max(25),
  vehicleType: z.enum(['Bike', 'Van', 'Truck']).optional().default('Bike'),
  vehicleNumber: z.string().trim().min(2, 'Vehicle number is required').max(30),
  city: z.string().trim().min(2, 'City is required').max(80),
  status: z.enum(['Available', 'On Delivery', 'Inactive']).optional().default('Available'),
});

const updateRiderSchema = z.object({
  name: z.string().trim().min(2).max(100).optional(),
  phone: z.string().trim().min(7).max(25).optional(),
  vehicleType: z.enum(['Bike', 'Van', 'Truck']).optional(),
  vehicleNumber: z.string().trim().min(2).max(30).optional(),
  city: z.string().trim().min(2).max(80).optional(),
  status: z.enum(['Available', 'On Delivery', 'Inactive']).optional(),
});

const listRidersQuerySchema = z.object({
  status: z.enum(['Available', 'On Delivery', 'Inactive']).optional(),
  city: z.string().trim().max(80).optional(),
});

module.exports = {
  adminShipmentsQuerySchema,
  updateStatusSchema,
  verifyOtpSchema,
  assignRiderSchema,
  settleCodSchema,
  createRiderSchema,
  updateRiderSchema,
  listRidersQuerySchema,
};
