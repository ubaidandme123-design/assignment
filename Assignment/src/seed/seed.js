require('dotenv').config();

const { connectDB, disconnectDB } = require('../config/db');
const User = require('../models/User');
const Rider = require('../models/Rider');

const SAMPLE_RIDERS = [
  {
    name: 'Bilal Ahmed',
    phone: '+923001112201',
    vehicleType: 'Bike',
    vehicleNumber: 'LHR-4521',
    city: 'Lahore',
    status: 'Available',
  },
  {
    name: 'Usman Tariq',
    phone: '+923001112202',
    vehicleType: 'Van',
    vehicleNumber: 'KHI-8834',
    city: 'Karachi',
    status: 'Available',
  },
  {
    name: 'Hamza Raza',
    phone: '+923001112203',
    vehicleType: 'Bike',
    vehicleNumber: 'ISB-2219',
    city: 'Islamabad',
    status: 'Available',
  },
];

const upsertDemoUser = async ({ name, email, password, phone, role }) => {
  if (!email || !password) {
    throw new Error(`Missing required seed environment variables for ${role} account`);
  }

  let user = await User.findOne({ email: email.toLowerCase() }).select('+password');
  if (!user) {
    user = await User.create({ name, email, password, phone, role });
    console.log(`Created demo ${role}: ${user.email}`);
  } else {
    user.name = name || user.name;
    user.phone = phone || user.phone;
    user.role = role;
    user.password = password;
    await user.save();
    console.log(`Updated demo ${role}: ${user.email}`);
  }
  return user;
};

const runSeed = async () => {
  await connectDB();
  console.log('Connected to MongoDB for seeding...');

  await upsertDemoUser({
    name: process.env.SEED_ADMIN_NAME || 'Admin User',
    email: process.env.SEED_ADMIN_EMAIL,
    password: process.env.SEED_ADMIN_PASSWORD,
    phone: process.env.SEED_ADMIN_PHONE || '+923000000001',
    role: 'admin',
  });

  await upsertDemoUser({
    name: process.env.SEED_CUSTOMER_NAME || 'Demo Customer',
    email: process.env.SEED_CUSTOMER_EMAIL,
    password: process.env.SEED_CUSTOMER_PASSWORD,
    phone: process.env.SEED_CUSTOMER_PHONE || '+923000000002',
    role: 'customer',
  });

  for (const riderData of SAMPLE_RIDERS) {
    const existing = await Rider.findOne({ phone: riderData.phone });
    if (!existing) {
      await Rider.create(riderData);
      console.log(`Created sample rider: ${riderData.name} (${riderData.city})`);
    } else {
      console.log(`Sample rider already exists: ${riderData.name} (${riderData.city})`);
    }
  }

  console.log('Seed completed successfully.');
};

runSeed()
  .catch((err) => {
    console.error('Seed failed:', err.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    await disconnectDB();
  });
