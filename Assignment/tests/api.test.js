const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

// Configure isolated test environment BEFORE requiring app
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test_jwt_secret_minimum_32_characters_long_12345';
process.env.OTP_SECRET = 'test_otp_secret_minimum_32_characters_long_67890';
process.env.OTP_EXPIRES_MINUTES = '60';
process.env.OTP_MAX_ATTEMPTS = '3';

const app = require('../src/app');
const { connectDB, disconnectDB } = require('../src/config/db');
const User = require('../src/models/User');
const Shipment = require('../src/models/Shipment');
const Rider = require('../src/models/Rider');
const { calculatePrice } = require('../src/utils/priceCalculator');
const { generateTrackingId } = require('../src/utils/generateTrackingId');

let mongoServer;
let adminToken;
let customerToken;
let otherCustomerToken;
let riderId;
let pendingShipmentId;
let codShipmentId;
let codTrackingId;
let prepaidShipmentId;
let currentOtp;

const makeShipmentPayload = (overrides = {}) => ({
  sender: {
    name: 'Ali Khan',
    phone: '+923001234567',
    city: 'Lahore',
    address: '12 Mall Road, Gulberg',
  },
  receiver: {
    name: 'Sara Ahmed',
    phone: '+923217654321',
    city: 'Karachi',
    address: '45 Clifton Block 4',
  },
  packageDetails: {
    category: 'Electronics',
    weightKg: 2,
    deliveryType: 'Standard',
  },
  ...overrides,
});

before(async () => {
  if (process.env.TEST_MONGODB_URI) {
    // Safety check: refuse to use main MONGODB_URI as test DB
    if (process.env.MONGODB_URI && process.env.TEST_MONGODB_URI === process.env.MONGODB_URI) {
      throw new Error('TEST_MONGODB_URI must be separate from MONGODB_URI');
    }
    await connectDB(process.env.TEST_MONGODB_URI);
    await mongoose.connection.dropDatabase();
  } else {
    mongoServer = await MongoMemoryServer.create({
      binary: { version: process.env.MONGOMS_VERSION || '7.0.14' },
    });
    await connectDB(mongoServer.getUri());
  }

  // Create test admin directly in DB (public registration cannot set role)
  await User.create({
    name: 'Test Admin',
    email: 'admin-test@swiftdrop.local',
    password: 'AdminPassword123!',
    phone: '+923000000001',
    role: 'admin',
  });
});

after(async () => {
  if (mongoose.connection.readyState === 1) {
    await mongoose.connection.dropDatabase();
  }
  await disconnectDB();
  if (mongoServer) {
    await mongoServer.stop();
  }
});

describe('SwiftDrop Logistics REST API — End-to-End', () => {
  it('GET /health returns 200 and connected DB status', async () => {
    const res = await request(app).get('/health');
    assert.equal(res.status, 200);
    assert.equal(res.body.success, true);
    assert.equal(res.body.status, 'ok');
    assert.equal(res.body.database, 'connected');
  });

  it('returns 404 without stack outside development mode', async () => {
    const res = await request(app).get('/api/does-not-exist');
    assert.equal(res.status, 404);
    assert.equal(res.body.success, false);
    assert.equal(res.body.stack, undefined);
  });

  it('includes stack in global error handler only when NODE_ENV=development', async () => {
    const prev = process.env.NODE_ENV;
    process.env.NODE_ENV = 'development';
    try {
      const res = await request(app).get('/api/does-not-exist');
      assert.equal(res.status, 404);
      assert.equal(typeof res.body.stack, 'string');
    } finally {
      process.env.NODE_ENV = prev;
    }
  });

  it('unit: calculatePrice computes Standard and Express accurately', () => {
    assert.equal(calculatePrice(2, 'Standard'), 490); // 250 + 2*120
    assert.equal(calculatePrice(1.5, 'Express'), 750); // 450 + 1.5*200
  });

  it('unit: generateTrackingId retries on collision', async () => {
    let calls = 0;
    const mockModel = {
      exists: async () => {
        calls += 1;
        return calls < 3; // collide twice, succeed on 3rd attempt
      },
    };
    const id = await generateTrackingId(mockModel);
    assert.match(id, /^TRK-\d{6}$/);
    assert.equal(calls, 3);
  });

  it('POST /api/auth/register creates customer, ignores role override, hides password', async () => {
    const res = await request(app).post('/api/auth/register').send({
      name: 'Customer One',
      email: 'cust1@swiftdrop.local',
      password: 'Password123!',
      phone: '+923001110001',
      role: 'admin', // MUST be ignored
    });

    assert.equal(res.status, 201);
    assert.equal(res.body.success, true);
    assert.equal(typeof res.body.token, 'string');
    assert.equal(res.body.user.role, 'customer');
    assert.equal(res.body.user.password, undefined);
    customerToken = res.body.token;

    // Duplicate email rejected
    const dup = await request(app).post('/api/auth/register').send({
      name: 'Duplicate',
      email: 'cust1@swiftdrop.local',
      password: 'Password123!',
      phone: '+923001110099',
    });
    assert.equal(dup.status, 409);

    // Register second customer for ownership isolation checks
    const other = await request(app).post('/api/auth/register').send({
      name: 'Customer Two',
      email: 'cust2@swiftdrop.local',
      password: 'Password123!',
      phone: '+923001110002',
    });
    assert.equal(other.status, 201);
    otherCustomerToken = other.body.token;
  });

  it('POST /api/auth/login logs in admin and rejects bad credentials', async () => {
    const bad = await request(app).post('/api/auth/login').send({
      email: 'admin-test@swiftdrop.local',
      password: 'WrongPassword',
    });
    assert.equal(bad.status, 401);

    const res = await request(app).post('/api/auth/login').send({
      email: 'admin-test@swiftdrop.local',
      password: 'AdminPassword123!',
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.user.role, 'admin');
    assert.equal(res.body.user.password, undefined);
    adminToken = res.body.token;
  });

  it('GET /api/auth/me enforces protect middleware (401 on missing or wrong token)', async () => {
    const noToken = await request(app).get('/api/auth/me');
    assert.equal(noToken.status, 401);

    const wrongToken = await request(app)
      .get('/api/auth/me')
      .set('Authorization', 'Bearer invalid.jwt.token');
    assert.equal(wrongToken.status, 401);

    const ok = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${customerToken}`);
    assert.equal(ok.status, 200);
    assert.equal(ok.body.user.email, 'cust1@swiftdrop.local');
    assert.equal(ok.body.user.password, undefined);
  });

  it('authorize middleware returns 403 when customer hits admin routes', async () => {
    const statsRes = await request(app)
      .get('/api/admin/stats')
      .set('Authorization', `Bearer ${customerToken}`);
    assert.equal(statsRes.status, 403);

    const listRes = await request(app)
      .get('/api/admin/shipments')
      .set('Authorization', `Bearer ${customerToken}`);
    assert.equal(listRes.status, 403);

    const riderRes = await request(app)
      .get('/api/admin/riders')
      .set('Authorization', `Bearer ${customerToken}`);
    assert.equal(riderRes.status, 403);
  });

  it('POST /api/shipments calculates price server-side, creates trackingId and booking history', async () => {
    // 1. Prepaid shipment with forged client fields
    const prepaidRes = await request(app)
      .post('/api/shipments')
      .set('Authorization', `Bearer ${customerToken}`)
      .send(
        makeShipmentPayload({
          price: 1,
          status: 'Delivered',
          trackingId: 'FAKE-999999',
          paymentMethod: 'Prepaid',
        })
      );
    assert.equal(prepaidRes.status, 201);
    assert.match(prepaidRes.body.shipment.trackingId, /^TRK-\d{6}$/);
    assert.equal(prepaidRes.body.shipment.price, 490);
    assert.equal(prepaidRes.body.shipment.status, 'Pending');
    assert.equal(prepaidRes.body.shipment.codAmount, 0);
    assert.equal(prepaidRes.body.shipment.history[0].note, 'Booking confirmed');
    prepaidShipmentId = prepaidRes.body.shipment._id;

    // 2. COD shipment with explicit codAmount
    const codRes = await request(app)
      .post('/api/shipments')
      .set('Authorization', `Bearer ${customerToken}`)
      .send(
        makeShipmentPayload({
          packageDetails: {
            category: 'Shoes',
            weightKg: 1.5,
            deliveryType: 'Express',
          },
          paymentMethod: 'COD',
          codAmount: 2500,
        })
      );
    assert.equal(codRes.status, 201);
    assert.equal(codRes.body.shipment.price, 750);
    assert.equal(codRes.body.shipment.paymentMethod, 'COD');
    assert.equal(codRes.body.shipment.codAmount, 2500);
    assert.equal(codRes.body.shipment.codStatus, 'Pending');
    codShipmentId = codRes.body.shipment._id;
    codTrackingId = codRes.body.shipment.trackingId;

    // 3. Pending shipment to test customer cancel
    const pendingRes = await request(app)
      .post('/api/shipments')
      .set('Authorization', `Bearer ${customerToken}`)
      .send(makeShipmentPayload());
    assert.equal(pendingRes.status, 201);
    pendingShipmentId = pendingRes.body.shipment._id;
  });

  it('POST /api/shipments rejects invalid payload with Zod (400)', async () => {
    const res = await request(app)
      .post('/api/shipments')
      .set('Authorization', `Bearer ${customerToken}`)
      .send({ packageDetails: { weightKg: -5, deliveryType: 'Teleport' } });
    assert.equal(res.status, 400);
    assert.equal(res.body.success, false);
  });

  it('GET /api/shipments/track/:trackingId is public and hides phone/email/address/OTP', async () => {
    const res = await request(app).get(`/api/shipments/track/${codTrackingId.toLowerCase()}`);
    assert.equal(res.status, 200);
    assert.equal(res.body.shipment.trackingId, codTrackingId);
    assert.equal(res.body.shipment.sender.phone, undefined);
    assert.equal(res.body.shipment.sender.address, undefined);
    assert.equal(res.body.shipment.receiver.phone, undefined);
    assert.equal(res.body.shipment.receiver.address, undefined);
    assert.equal(res.body.shipment.user, undefined);
    assert.equal(res.body.shipment.deliveryOtp, undefined);

    const missing = await request(app).get('/api/shipments/track/TRK-000000');
    assert.equal(missing.status, 404);
  });

  it('GET /api/shipments/my-shipments returns only own shipments and supports ?status=', async () => {
    const allOwn = await request(app)
      .get('/api/shipments/my-shipments?status=Pending')
      .set('Authorization', `Bearer ${customerToken}`);
    assert.equal(allOwn.status, 200);
    assert.equal(allOwn.body.total, 3);

    const otherOwn = await request(app)
      .get('/api/shipments/my-shipments')
      .set('Authorization', `Bearer ${otherCustomerToken}`);
    assert.equal(otherOwn.status, 200);
    assert.equal(otherOwn.body.total, 0);
  });

  it('PATCH /api/shipments/:id/cancel enforces ownership and Pending-only rule', async () => {
    // Another customer cannot cancel
    const forbidden = await request(app)
      .patch(`/api/shipments/${pendingShipmentId}/cancel`)
      .set('Authorization', `Bearer ${otherCustomerToken}`)
      .send({ reason: 'Not mine' });
    assert.equal(forbidden.status, 403);

    // Owner cancels Pending shipment
    const cancelled = await request(app)
      .patch(`/api/shipments/${pendingShipmentId}/cancel`)
      .set('Authorization', `Bearer ${customerToken}`)
      .send({ reason: 'Changed my mind' });
    assert.equal(cancelled.status, 200);
    assert.equal(cancelled.body.shipment.status, 'Cancelled');
    assert.equal(cancelled.body.shipment.history.at(-1).note, 'Changed my mind');

    // Move prepaidShipment to Picked Up, then verify customer cannot cancel non-Pending
    const picked = await request(app)
      .patch(`/api/admin/shipments/${prepaidShipmentId}/status`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'Picked Up', note: 'Picked from Lahore hub' });
    assert.equal(picked.status, 200);

    const failCancel = await request(app)
      .patch(`/api/shipments/${prepaidShipmentId}/cancel`)
      .set('Authorization', `Bearer ${customerToken}`)
      .send({});
    assert.equal(failCancel.status, 400);
  });

  it('Admin riders: create, list, assign to shipment, block duplicate phone', async () => {
    const createRes = await request(app)
      .post('/api/admin/riders')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Bilal Ahmed',
        phone: '+923009998877',
        vehicleType: 'Bike',
        vehicleNumber: 'khi-1234',
        city: 'Karachi',
      });
    assert.equal(createRes.status, 201);
    assert.equal(createRes.body.rider.vehicleNumber, 'KHI-1234');
    riderId = createRes.body.rider._id;

    const dup = await request(app)
      .post('/api/admin/riders')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Clone Rider',
        phone: '+923009998877',
        vehicleType: 'Bike',
        vehicleNumber: 'KHI-9999',
        city: 'Karachi',
      });
    assert.equal(dup.status, 409);

    const listRes = await request(app)
      .get('/api/admin/riders?city=Karachi')
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(listRes.status, 200);
    assert.equal(listRes.body.total, 1);

    const assignRes = await request(app)
      .patch(`/api/admin/shipments/${codShipmentId}/assign-rider`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ riderId });
    assert.equal(assignRes.status, 200);
    assert.equal(assignRes.body.shipment.rider._id, riderId);
    assert.equal(assignRes.body.shipment.rider.status, 'On Delivery');

    // Cannot delete rider while assigned to active shipment
    const delActive = await request(app)
      .delete(`/api/admin/riders/${riderId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(delActive.status, 400);
  });

  it('Admin status transitions & OTP flow (hashed storage, owner-only view, attempt limit, expiry)', async () => {
    // Invalid jump Pending -> In Transit
    const invalidJump = await request(app)
      .patch(`/api/admin/shipments/${codShipmentId}/status`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'In Transit' });
    assert.equal(invalidJump.status, 400);

    // Move COD shipment: Pending -> Picked Up -> In Transit
    let res = await request(app)
      .patch(`/api/admin/shipments/${codShipmentId}/status`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'Picked Up', note: 'Picked up by Bilal' });
    assert.equal(res.status, 200);

    res = await request(app)
      .patch(`/api/admin/shipments/${codShipmentId}/status`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'In Transit', note: 'Dispatched to Karachi sorting center' });
    assert.equal(res.status, 200);

    // Direct Delivered blocked
    const directDelivered = await request(app)
      .patch(`/api/admin/shipments/${codShipmentId}/status`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'Delivered' });
    assert.equal(directDelivered.status, 400);

    // Move to Out for Delivery -> OTP generated, NOT returned to admin!
    res = await request(app)
      .patch(`/api/admin/shipments/${codShipmentId}/status`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'Out for Delivery' });
    assert.equal(res.status, 200);
    assert.equal(res.body.otpGenerated, true);
    assert.equal(res.body.shipment.deliveryOtpCode, undefined);
    assert.equal(res.body.shipment.deliveryOtp.hash, undefined);
    assert.equal(res.body.shipment.deliveryOtp.encryptedCode, undefined);

    // Owning customer retrieves OTP
    const ownerOtpRes = await request(app)
      .get(`/api/shipments/${codShipmentId}/otp`)
      .set('Authorization', `Bearer ${customerToken}`);
    assert.equal(ownerOtpRes.status, 200);
    assert.match(ownerOtpRes.body.otp, /^\d{6}$/);
    currentOtp = ownerOtpRes.body.otp;

    // Raw DB document stores HASHED OTP (never plaintext)
    const rawDoc = await Shipment.findById(codShipmentId).select(
      '+deliveryOtp.hash +deliveryOtp.encryptedCode'
    );
    assert.notEqual(rawDoc.deliveryOtp.hash, currentOtp);
    assert.notEqual(rawDoc.deliveryOtp.encryptedCode, currentOtp);
    assert.ok(rawDoc.deliveryOtp.hash.startsWith('$2'));

    // Owning customer also sees OTP in /my-shipments
    const myShipments = await request(app)
      .get('/api/shipments/my-shipments?status=Out%20for%20Delivery')
      .set('Authorization', `Bearer ${customerToken}`);
    assert.equal(myShipments.status, 200);
    assert.equal(myShipments.body.shipments[0].deliveryOtpCode, currentOtp);
    assert.equal(myShipments.body.shipments[0].deliveryOtp.hash, undefined);

    // Another customer gets 403
    const otherOtp = await request(app)
      .get(`/api/shipments/${codShipmentId}/otp`)
      .set('Authorization', `Bearer ${otherCustomerToken}`);
    assert.equal(otherOtp.status, 403);

    // Admin list never leaks OTP
    const adminList = await request(app)
      .get('/api/admin/shipments')
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(adminList.status, 200);
    const matched = adminList.body.shipments.find((s) => s._id === codShipmentId);
    assert.equal(matched.deliveryOtpCode, undefined);
    assert.equal(matched.deliveryOtp.hash, undefined);
    assert.equal(matched.deliveryOtp.encryptedCode, undefined);

    // Wrong OTP decrements attempts and locks out at maxAttempts (3)
    const wrongOtp = currentOtp === '000000' ? '111111' : '000000';
    const w1 = await request(app)
      .post(`/api/admin/shipments/${codShipmentId}/verify-delivery-otp`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ otp: wrongOtp });
    assert.equal(w1.status, 400);

    const w2 = await request(app)
      .post(`/api/admin/shipments/${codShipmentId}/verify-delivery-otp`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ otp: wrongOtp });
    assert.equal(w2.status, 400);

    const w3 = await request(app)
      .post(`/api/admin/shipments/${codShipmentId}/verify-delivery-otp`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ otp: wrongOtp });
    assert.equal(w3.status, 429);

    // Regenerate OTP resets attempts
    const regen = await request(app)
      .post(`/api/admin/shipments/${codShipmentId}/resend-otp`)
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(regen.status, 200);
    assert.equal(regen.body.otp, undefined);

    // Test expiry rejection
    await Shipment.findByIdAndUpdate(codShipmentId, {
      'deliveryOtp.expiresAt': new Date(Date.now() - 60_000),
    });
    const refreshedOtpRes = await request(app)
      .get(`/api/shipments/${codShipmentId}/otp`)
      .set('Authorization', `Bearer ${customerToken}`);
    assert.equal(refreshedOtpRes.status, 400);

    // Restore valid expiry, fetch new OTP, verify delivery
    await Shipment.findByIdAndUpdate(codShipmentId, {
      'deliveryOtp.expiresAt': new Date(Date.now() + 60 * 60_000),
    });
    const freshOtp = (
      await request(app)
        .get(`/api/shipments/${codShipmentId}/otp`)
        .set('Authorization', `Bearer ${customerToken}`)
    ).body.otp;

    // Cannot settle COD before delivery
    const settleEarly = await request(app)
      .patch(`/api/admin/shipments/${codShipmentId}/cod-settle`)
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(settleEarly.status, 400);

    // Verify correct OTP -> Delivered, COD Collected, Rider freed to Available
    const verifyOk = await request(app)
      .post(`/api/admin/shipments/${codShipmentId}/verify-delivery-otp`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ otp: freshOtp });
    assert.equal(verifyOk.status, 200);
    assert.equal(verifyOk.body.shipment.status, 'Delivered');
    assert.equal(verifyOk.body.shipment.codStatus, 'Collected');
    assert.equal(verifyOk.body.shipment.rider.status, 'Available');
  });

  it('COD settlement endpoint settles collected COD once and blocks invalid cases', async () => {
    // Prepaid cannot be settled
    const settlePrepaid = await request(app)
      .patch(`/api/admin/shipments/${prepaidShipmentId}/cod-settle`)
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(settlePrepaid.status, 400);

    // Collected COD settles cleanly
    const settled = await request(app)
      .patch(`/api/admin/shipments/${codShipmentId}/cod-settle`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ note: 'Bank transfer ref #TXN-77' });
    assert.equal(settled.status, 200);
    assert.equal(settled.body.shipment.codStatus, 'Settled');
    assert.ok(settled.body.shipment.codSettledAt);

    // Double settle blocked
    const doubleSettle = await request(app)
      .patch(`/api/admin/shipments/${codShipmentId}/cod-settle`)
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(doubleSettle.status, 400);
  });

  it('GET /api/admin/stats returns aggregation totals including revenue and COD', async () => {
    const res = await request(app)
      .get('/api/admin/stats')
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(res.status, 200);
    assert.equal(res.body.stats.total, 3);
    assert.equal(res.body.stats.pickedUp, 1);
    assert.equal(res.body.stats.delivered, 1);
    assert.equal(res.body.stats.cancelled, 1);
    assert.equal(res.body.stats.revenue, 750); // ONLY Delivered shipment price
    assert.equal(res.body.stats.cod.totalOrders, 1);
    assert.equal(res.body.stats.cod.totalCodAmount, 2500);
    assert.equal(res.body.stats.cod.settledAmount, 2500);
    assert.equal(res.body.stats.cod.pendingAmount, 0);
    assert.equal(res.body.stats.cod.collectedAmount, 0);
    assert.equal(res.body.stats.riders.total, 1);
    assert.equal(res.body.stats.riders.available, 1);
  });

  it('GET /api/admin/shipments escapes regex in ?search= and paginates properly', async () => {
    const regexAttack = await request(app)
      .get('/api/admin/shipments')
      .query({ search: '.*+?[()]^$\\' })
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(regexAttack.status, 200);
    assert.equal(regexAttack.body.total, 0);

    const paged = await request(app)
      .get('/api/admin/shipments?page=1&limit=2')
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(paged.status, 200);
    assert.equal(paged.body.total, 3);
    assert.equal(paged.body.shipments.length, 2);
    assert.equal(paged.body.pages, 2);
  });

  it('DELETE /api/admin/shipments/:id deletes record and returns 404/400 on bad IDs', async () => {
    const badId = await request(app)
      .delete('/api/admin/shipments/not-an-object-id')
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(badId.status, 400);

    const delOk = await request(app)
      .delete(`/api/admin/shipments/${pendingShipmentId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(delOk.status, 200);

    const delAgain = await request(app)
      .delete(`/api/admin/shipments/${pendingShipmentId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(delAgain.status, 404);

    // Rider can now be deleted because shipment is delivered
    const delRider = await request(app)
      .delete(`/api/admin/riders/${riderId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(delRider.status, 200);
  });
});
