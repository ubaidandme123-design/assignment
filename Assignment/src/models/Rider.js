const mongoose = require('mongoose');

const riderSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, 'Rider name is required'],
      trim: true,
      maxlength: [100, 'Rider name cannot exceed 100 characters'],
    },
    phone: {
      type: String,
      required: [true, 'Rider phone is required'],
      trim: true,
      unique: true,
    },
    vehicleType: {
      type: String,
      enum: ['Bike', 'Van', 'Truck'],
      default: 'Bike',
    },
    vehicleNumber: {
      type: String,
      required: [true, 'Vehicle number is required'],
      trim: true,
      uppercase: true,
    },
    city: {
      type: String,
      required: [true, 'City is required'],
      trim: true,
    },
    status: {
      type: String,
      enum: ['Available', 'On Delivery', 'Inactive'],
      default: 'Available',
      index: true,
    },
  },
  {
    timestamps: true,
  }
);

riderSchema.set('toJSON', {
  transform: (_doc, ret) => {
    delete ret.__v;
    return ret;
  },
});

module.exports = mongoose.model('Rider', riderSchema);
