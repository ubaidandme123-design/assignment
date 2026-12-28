const { z } = require('zod');
const { SHIPMENT_STATUSES } = require('../utils/statusTransitions');

const contactSchema = z.object({
  name: z.string().trim().min(2, 'Name must be at least 2 characters').max(100),
  phone: z.string().trim().min(7, 'Valid phone number is required').max(25),
  city: z.string().trim().min(2, 'City is required').max(80),
  address: z.string().trim().min(5, 'Address must be at least 5 characters').max(250),
});

const createShipmentSchema = z.object({
  sender: contactSchema,
  receiver: contactSchema,
  packageDetails: z.object({
    category: z.string().trim().min(2, 'Category is required').max(80),
    weightKg: z.coerce
      .number()
      .positive('weightKg must be greater than 0')
      .max(1000, 'weightKg cannot exceed 1000 kg'),
    deliveryType: z.enum(['Standard', 'Express']),
  }),
  paymentMethod: z.enum(['Prepaid', 'COD']).optional().default('Prepaid'),
  codAmount: z.coerce.number().min(0, 'codAmount cannot be negative').max(10000000).optional(),
});

const myShipmentsQuerySchema = z.object({
  status: z.enum(SHIPMENT_STATUSES).optional(),
  page: z.coerce.number().int().min(1).optional().default(1),
  limit: z.coerce.number().int().min(1).max(100).optional().default(20),
});

const cancelShipmentSchema = z.object({
  reason: z.string().trim().max(250).optional(),
});

module.exports = {
  createShipmentSchema,
  myShipmentsQuerySchema,
  cancelShipmentSchema,
};
