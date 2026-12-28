# SwiftDrop — Logistics Startup REST API

A production-style REST API for a modern logistics and delivery startup built with **Node.js, Express 5, MongoDB/Mongoose, JWT, bcryptjs, and Zod**.

## Product Vision

Traditional couriers often suffer from opaque tracking, disputed "delivered" claims, and slow manual Cash on Delivery (COD) reconciliation. **SwiftDrop** addresses these pain points with:

1. **Privacy-safe public tracking** (status timeline and city-to-city route without leaking personal phone numbers, addresses, emails, or delivery codes).
2. **Strict server-side integrity** (shipping prices are computed strictly on the server from `weightKg` + `deliveryType`, public signup can never escalate roles, tracking IDs are collision-safe, and status transitions follow a strict state machine).
3. **Verifiable last-mile delivery & transparent COD accounting** through two custom backend features inspired by real logistics platforms like TCS and DHL.

---

## Unique Backend Features

### 1. Rider Dispatch & OTP-Verified Proof of Delivery
- Dedicated **`riders`** collection managed by admins (`name`, `phone`, `vehicleType`, `vehicleNumber`, `city`, `status`: `Available` | `On Delivery` | `Inactive`).
- Assigning a rider updates their availability automatically and logs the dispatch event in shipment `history`.
- When an admin moves a shipment to **`Out for Delivery`**:
  - A 6-digit OTP is generated server-side with configurable expiry (`OTP_EXPIRES_MINUTES`) and attempt limit (`OTP_MAX_ATTEMPTS`).
  - The OTP is stored **bcrypt-hashed** in MongoDB (`deliveryOtp.hash`, `select: false`) for verification, alongside an AES-256-GCM encrypted copy (`deliveryOtp.encryptedCode`, `select: false`) used solely so the **owning customer** can read it via `GET /api/shipments/:id/otp` or `GET /api/shipments/my-shipments`.
  - The OTP is **never** returned in public tracking, admin list responses, or the status update response.
- **`Delivered` status cannot be set via `PATCH /api/admin/shipments/:id/status`.** It is possible only via `POST /api/admin/shipments/:id/verify-delivery-otp`.
- Wrong OTP attempts increment a counter and lock out verification after `OTP_MAX_ATTEMPTS` (returning `429`), requiring `POST /api/admin/shipments/:id/resend-otp` to regenerate.
- Successful verification marks the shipment `Delivered`, clears stored OTP secrets, releases the rider back to `Available` if idle, and auto-collects pending COD.

### 2. Cash on Delivery (COD) Tracking & Settlement
- Shipments support `paymentMethod`: `Prepaid` | `COD`.
- For `COD` shipments:
  - `codAmount` stores the amount to collect (defaults to server-calculated `price` when omitted).
  - `codStatus` follows `Pending` → `Collected` → `Settled`.
  - OTP-verified delivery automatically transitions `Pending` → `Collected` and stamps `codCollectedAt`.
  - Admins remit collected funds via `PATCH /api/admin/shipments/:id/cod-settle` (`Collected` → `Settled`, stamping `codSettledAt`).
- `GET /api/admin/stats` uses a MongoDB `$facet` aggregation pipeline to compute shipment counts, **Revenue** (sum of `price` of `Delivered` shipments), full COD monetary totals (`pendingAmount`, `collectedAmount`, `settledAmount`, `totalCodAmount`), and rider availability counts in one database round trip.

---

## Database Design & Folder Structure

### Collections & Relationships
- **`users`** → referenced by `shipments.user` (`1:N`)
- **`riders`** → referenced by `shipments.rider` (`1:N`, nullable)

#### `users` ([`src/models/User.js`](src/models/User.js))
| Field | Type | Constraints / Notes |
|---|---|---|
| `name` | `String` | required, trimmed, max 100 |
| `email` | `String` | required, **unique**, lowercase, trimmed |
| `password` | `String` | required, min 6, bcrypt-hashed in `pre('save')`, **`select: false`**, stripped in `toJSON` |
| `phone` | `String` | required, trimmed |
| `role` | `String` | enum `["customer", "admin"]`, default `"customer"` |
| `createdAt` / `updatedAt` | `Date` | `timestamps: true` |

#### `riders` ([`src/models/Rider.js`](src/models/Rider.js))
| Field | Type | Constraints / Notes |
|---|---|---|
| `name` | `String` | required, trimmed, max 100 |
| `phone` | `String` | required, trimmed, **unique** |
| `vehicleType` | `String` | enum `["Bike", "Van", "Truck"]`, default `"Bike"` |
| `vehicleNumber` | `String` | required, trimmed, uppercase |
| `city` | `String` | required, trimmed |
| `status` | `String` | enum `["Available", "On Delivery", "Inactive"]`, default `"Available"`, indexed |
| `createdAt` / `updatedAt` | `Date` | `timestamps: true` |

#### `shipments` ([`src/models/Shipment.js`](src/models/Shipment.js))
| Field | Type | Constraints / Notes |
|---|---|---|
| `trackingId` | `String` | required, **unique**, uppercase, indexed (e.g., `TRK-482910`) |
| `user` | `ObjectId` | ref `"User"`, required, indexed |
| `sender` | `Object` | `{ name, phone, city, address }` (all required, trimmed) |
| `receiver` | `Object` | `{ name, phone, city, address }` (all required, trimmed) |
| `packageDetails` | `Object` | `{ category, weightKg (min 0.1), deliveryType: ["Standard", "Express"] }` |
| `price` | `Number` | required, min 0, always computed server-side |
| `status` | `String` | enum `["Pending", "Picked Up", "In Transit", "Out for Delivery", "Delivered", "Cancelled"]`, default `"Pending"`, indexed |
| `history` | `Array` | `[{ status, note, timestamp }]` |
| `rider` | `ObjectId` | ref `"Rider"`, default `null` |
| `deliveryOtp` | `Object` | `{ hash (select: false), encryptedCode (select: false), expiresAt, attempts, maxAttempts, verifiedAt }` — `hash` & `encryptedCode` stripped in `toJSON` |
| `paymentMethod` | `String` | enum `["Prepaid", "COD"]`, default `"Prepaid"`, indexed |
| `codAmount` | `Number` | default `0`, min `0` |
| `codStatus` | `String` | enum `["Pending", "Collected", "Settled"]`, indexed (set for COD orders) |
| `codCollectedAt` / `codSettledAt` | `Date` | default `null` |
| `createdAt` / `updatedAt` | `Date` | `timestamps: true` |

### Folder Structure

```text
src/
├── config/
│   └── db.js                   # Mongoose connect/disconnect helpers
├── controllers/
│   ├── authController.js       # register, login, me, logout
│   ├── shipmentController.js   # track, create, my-shipments, otp, cancel
│   └── adminController.js      # stats, shipments CRUD, status, OTP, riders, COD
├── middleware/
│   ├── authMiddleware.js       # protect (JWT header/cookie) & authorize (roles)
│   ├── errorMiddleware.js      # 404 & global JSON error handler
│   └── validate.js             # Zod validation (never mutates read-only req.query in Express 5)
├── models/
│   ├── User.js                 # name, email, password (select:false, bcrypt), phone, role
│   ├── Shipment.js             # trackingId, user, sender, receiver, packageDetails, price, status, history, rider, deliveryOtp, COD fields
│   └── Rider.js                # name, phone, vehicleType, vehicleNumber, city, status
├── routes/
│   ├── authRoutes.js
│   ├── shipmentRoutes.js
│   └── adminRoutes.js
├── seed/
│   └── seed.js                 # Demo admin, customer (from .env), and sample riders
├── utils/
│   ├── AppError.js
│   ├── generateTrackingId.js   # TRK-XXXXXX with collision retry
│   ├── otp.js                  # OTP generation, bcrypt hashing, AES-256-GCM owner retrieval
│   ├── priceCalculator.js      # Standard (250 + 120/kg) & Express (450 + 200/kg)
│   └── statusTransitions.js    # State machine + regex escaping helper
├── validators/
│   ├── authValidator.js
│   ├── shipmentValidator.js
│   └── adminValidator.js
├── app.js                      # Express 5 app, Helmet, CORS, rate limiting, /health, routes
└── server.js                   # Entry point & graceful shutdown
```

### Pricing Formula (Server-Side)
- **Standard**: `250 + (120 × weightKg)`
- **Express**: `450 + (200 × weightKg)`

### Valid Status Transitions
| From | Allowed Next Status |
|---|---|
| `Pending` | `Picked Up`, `Cancelled` |
| `Picked Up` | `In Transit`, `Cancelled` |
| `In Transit` | `Out for Delivery` |
| `Out for Delivery` | `In Transit` (`Delivered` **only** via OTP endpoint) |
| `Delivered` | *(Terminal)* |
| `Cancelled` | *(Terminal)* |

---

## Setup & Installation

```bash
npm install
cp .env.example .env
# Fill in your real MongoDB URI, JWT_SECRET, OTP_SECRET, and seed credentials in .env
npm run seed
npm run dev
```

### Environment Variables (`.env`)
See [`.env.example`](.env.example) for the complete list:
- `NODE_ENV` — `development` | `production` | `test`
- `PORT` — HTTP port (Render injects this automatically)
- `CORS_ORIGIN` — Comma-separated allowed origins (or `*`)
- `MONGODB_URI` — Main MongoDB connection string (never commit!)
- `TEST_MONGODB_URI` — Optional separate test database URI (if unset, `npm test` uses `mongodb-memory-server`)
- `JWT_SECRET`, `JWT_EXPIRES_IN` — JWT signing secret and expiry
- `OTP_SECRET`, `OTP_EXPIRES_MINUTES`, `OTP_MAX_ATTEMPTS` — Delivery OTP encryption & policy
- `RATE_LIMIT_WINDOW_MS`, `RATE_LIMIT_MAX`, `AUTH_RATE_LIMIT_MAX`, `OTP_RATE_LIMIT_MAX` — Rate limit settings
- `SEED_ADMIN_*`, `SEED_CUSTOMER_*` — Demo accounts created by `npm run seed`

### Running Tests
```bash
npm test
```
Tests run against `TEST_MONGODB_URI` (refusing to match `MONGODB_URI`) or an isolated `mongodb-memory-server` instance — the main database is never wiped.

### Demo Credentials
Demo accounts are created by `npm run seed` directly from your `.env` values:
- **Admin**: `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD` (defaults in `.env.example`: `admin@example.com`)
- **Customer**: `SEED_CUSTOMER_EMAIL` / `SEED_CUSTOMER_PASSWORD` (defaults in `.env.example`: `customer@example.com`)

Sample riders seeded automatically: Bilal Ahmed (Lahore, Bike), Usman Tariq (Karachi, Van), Hamza Raza (Islamabad, Bike).

---

## API Endpoints

### System

#### `GET /` (Public)
Response (`200`):
```json
{
  "success": true,
  "name": "SwiftDrop Logistics Startup REST API",
  "version": "1.0.0",
  "health": "/health",
  "docs": {
    "auth": "/api/auth",
    "shipments": "/api/shipments",
    "admin": "/api/admin"
  }
}
```

#### `GET /health` (Public)
Response (`200`):
```json
{
  "success": true,
  "status": "ok",
  "environment": "development",
  "database": "connected",
  "uptimeSeconds": 12,
  "timestamp": "2026-12-29T00:00:00.000Z"
}
```

### Auth (`/api/auth`)

#### `POST /api/auth/register` (Public)
Request:
```json
{
  "name": "Ayesha Khan",
  "email": "ayesha@example.com",
  "password": "StrongPassword123!",
  "phone": "+923001234567"
}
```
Response (`201`):
```json
{
  "success": true,
  "token": "<jwt>",
  "user": {
    "_id": "676f1234567890abcdef0001",
    "name": "Ayesha Khan",
    "email": "ayesha@example.com",
    "phone": "+923001234567",
    "role": "customer",
    "createdAt": "2026-12-29T00:00:00.000Z",
    "updatedAt": "2026-12-29T00:00:00.000Z"
  }
}
```
*(Any client-supplied `role` field is ignored.)*

#### `POST /api/auth/login` (Public)
Request:
```json
{
  "email": "ayesha@example.com",
  "password": "StrongPassword123!"
}
```
Response (`200`):
```json
{
  "success": true,
  "token": "<jwt>",
  "user": {
    "_id": "676f1234567890abcdef0001",
    "name": "Ayesha Khan",
    "email": "ayesha@example.com",
    "phone": "+923001234567",
    "role": "customer",
    "createdAt": "2026-12-29T00:00:00.000Z",
    "updatedAt": "2026-12-29T00:00:00.000Z"
  }
}
```

#### `GET /api/auth/me` (Private)
Headers: `Authorization: Bearer <token>` (or HTTP-only `token` cookie)

Response (`200`):
```json
{
  "success": true,
  "user": {
    "_id": "676f1234567890abcdef0001",
    "name": "Ayesha Khan",
    "email": "ayesha@example.com",
    "phone": "+923001234567",
    "role": "customer",
    "createdAt": "2026-12-29T00:00:00.000Z",
    "updatedAt": "2026-12-29T00:00:00.000Z"
  }
}
```

#### `POST /api/auth/logout` (Public)
Clears the HTTP-only auth cookie.

Response (`200`):
```json
{
  "success": true,
  "message": "Logged out successfully"
}
```

---

### Shipments (`/api/shipments`)

#### `GET /api/shipments/track/:trackingId` (Public)
Hides phone numbers, street addresses, email, user ID, and delivery OTP.

Response (`200`):
```json
{
  "success": true,
  "shipment": {
    "trackingId": "TRK-482910",
    "status": "In Transit",
    "sender": { "name": "Ali Raza", "city": "Lahore" },
    "receiver": { "name": "Sara Ahmed", "city": "Karachi" },
    "packageDetails": { "category": "Electronics", "weightKg": 2.5, "deliveryType": "Express" },
    "price": 950,
    "paymentMethod": "COD",
    "codAmount": 3500,
    "codStatus": "Pending",
    "rider": { "name": "Usman Tariq", "vehicleType": "Van" },
    "history": [
      { "status": "Pending", "note": "Booking confirmed", "timestamp": "2026-12-29T00:00:00.000Z" }
    ],
    "createdAt": "2026-12-29T00:00:00.000Z",
    "updatedAt": "2026-12-29T00:10:00.000Z"
  }
}
```

#### `POST /api/shipments` (Private)
Request:
```json
{
  "sender": { "name": "Ali Raza", "phone": "+923001112233", "city": "Lahore", "address": "12 Mall Road" },
  "receiver": { "name": "Sara Ahmed", "phone": "+923217778899", "city": "Karachi", "address": "45 Clifton Block 4" },
  "packageDetails": { "category": "Electronics", "weightKg": 2.5, "deliveryType": "Express" },
  "paymentMethod": "COD",
  "codAmount": 3500
}
```
Response (`201`):
```json
{
  "success": true,
  "shipment": {
    "_id": "676f1234567890abcdef0101",
    "trackingId": "TRK-482910",
    "user": "676f1234567890abcdef0001",
    "sender": { "name": "Ali Raza", "phone": "+923001112233", "city": "Lahore", "address": "12 Mall Road" },
    "receiver": { "name": "Sara Ahmed", "phone": "+923217778899", "city": "Karachi", "address": "45 Clifton Block 4" },
    "packageDetails": { "category": "Electronics", "weightKg": 2.5, "deliveryType": "Express" },
    "price": 950,
    "status": "Pending",
    "history": [
      { "status": "Pending", "note": "Booking confirmed", "timestamp": "2026-12-29T00:00:00.000Z" }
    ],
    "rider": null,
    "deliveryOtp": { "expiresAt": null, "attempts": 0, "maxAttempts": 5, "verifiedAt": null },
    "paymentMethod": "COD",
    "codAmount": 3500,
    "codStatus": "Pending",
    "codCollectedAt": null,
    "codSettledAt": null,
    "createdAt": "2026-12-29T00:00:00.000Z",
    "updatedAt": "2026-12-29T00:00:00.000Z"
  }
}
```

#### `GET /api/shipments/my-shipments?status=Pending&page=1&limit=20` (Private)
Returns only the logged-in customer's shipments. Active `Out for Delivery` shipments include `deliveryOtpCode`, `deliveryOtpExpiresAt`, and `deliveryOtpAttemptsRemaining`.

Response (`200`):
```json
{
  "success": true,
  "total": 1,
  "page": 1,
  "limit": 20,
  "pages": 1,
  "shipments": [
    {
      "_id": "676f1234567890abcdef0101",
      "trackingId": "TRK-482910",
      "status": "Out for Delivery",
      "price": 950,
      "paymentMethod": "COD",
      "codAmount": 3500,
      "codStatus": "Pending",
      "rider": {
        "_id": "676f1234567890abcdef0201",
        "name": "Usman Tariq",
        "phone": "+923001112202",
        "vehicleType": "Van",
        "vehicleNumber": "KHI-8834",
        "city": "Karachi",
        "status": "On Delivery"
      },
      "deliveryOtpCode": "483920",
      "deliveryOtpExpiresAt": "2026-12-29T01:00:00.000Z",
      "deliveryOtpAttemptsRemaining": 5
    }
  ]
}
```

#### `GET /api/shipments/:id/otp` (Private — Owning Customer Only)
Response (`200`):
```json
{
  "success": true,
  "trackingId": "TRK-482910",
  "otp": "483920",
  "expiresAt": "2026-12-29T01:00:00.000Z",
  "attemptsRemaining": 5
}
```

#### `PATCH /api/shipments/:id/cancel` (Private — Own `Pending` Only)
Request:
```json
{
  "reason": "Changed delivery date"
}
```
Response (`200`):
```json
{
  "success": true,
  "shipment": {
    "_id": "676f1234567890abcdef0101",
    "trackingId": "TRK-482910",
    "status": "Cancelled",
    "history": [
      { "status": "Pending", "note": "Booking confirmed", "timestamp": "2026-12-29T00:00:00.000Z" },
      { "status": "Cancelled", "note": "Changed delivery date", "timestamp": "2026-12-29T00:05:00.000Z" }
    ]
  }
}
```

---

### Admin (`/api/admin` — requires `admin` role)

#### `GET /api/admin/stats`
Response (`200`):
```json
{
  "success": true,
  "stats": {
    "total": 12,
    "pending": 3,
    "pickedUp": 2,
    "inTransit": 2,
    "outForDelivery": 1,
    "delivered": 3,
    "cancelled": 1,
    "revenue": 2450,
    "cod": {
      "totalOrders": 4,
      "totalCodAmount": 9500,
      "pendingAmount": 3500,
      "collectedAmount": 2500,
      "settledAmount": 3500,
      "pendingCount": 2,
      "collectedCount": 1,
      "settledCount": 1
    },
    "riders": { "total": 3, "available": 2, "onDelivery": 1, "inactive": 0 }
  }
}
```

#### `GET /api/admin/shipments?status=&search=&paymentMethod=&codStatus=&page=1&limit=10`
Searches `trackingId`, sender/receiver `name` and `city` with safely escaped regex.

Response (`200`):
```json
{
  "success": true,
  "total": 1,
  "page": 1,
  "limit": 10,
  "pages": 1,
  "shipments": [
    {
      "_id": "676f1234567890abcdef0101",
      "trackingId": "TRK-482910",
      "user": { "_id": "676f1234567890abcdef0001", "name": "Ayesha Khan", "email": "ayesha@example.com", "phone": "+923001234567" },
      "sender": { "name": "Ali Raza", "phone": "+923001112233", "city": "Lahore", "address": "12 Mall Road" },
      "receiver": { "name": "Sara Ahmed", "phone": "+923217778899", "city": "Karachi", "address": "45 Clifton Block 4" },
      "packageDetails": { "category": "Electronics", "weightKg": 2.5, "deliveryType": "Express" },
      "price": 950,
      "status": "In Transit",
      "paymentMethod": "COD",
      "codAmount": 3500,
      "codStatus": "Pending",
      "rider": { "_id": "676f1234567890abcdef0201", "name": "Usman Tariq", "phone": "+923001112202", "vehicleType": "Van", "vehicleNumber": "KHI-8834", "city": "Karachi", "status": "On Delivery" }
    }
  ]
}
```
*(OTP hash, encrypted copy, and plaintext code are never returned to admin.)*

#### `PATCH /api/admin/shipments/:id/status`
Request:
```json
{
  "status": "Out for Delivery",
  "note": "Dispatched with rider",
  "riderId": "676f1234567890abcdef0201"
}
```
*(`riderId` is optional. Moving to `Delivered` directly is blocked with `400`.)*

Response (`200`):
```json
{
  "success": true,
  "shipment": {
    "_id": "676f1234567890abcdef0101",
    "trackingId": "TRK-482910",
    "status": "Out for Delivery",
    "history": [
      { "status": "Out for Delivery", "note": "Dispatched with rider", "timestamp": "2026-12-29T00:15:00.000Z" }
    ]
  },
  "otpGenerated": true,
  "otpExpiresAt": "2026-12-29T01:15:00.000Z"
}
```
*(OTP code is never returned to admin.)*

#### `PATCH /api/admin/shipments/:id/assign-rider`
Request:
```json
{
  "riderId": "676f1234567890abcdef0201",
  "note": "Assigned for last-mile delivery"
}
```
Response (`200`):
```json
{
  "success": true,
  "shipment": {
    "_id": "676f1234567890abcdef0101",
    "trackingId": "TRK-482910",
    "status": "In Transit",
    "rider": {
      "_id": "676f1234567890abcdef0201",
      "name": "Usman Tariq",
      "phone": "+923001112202",
      "vehicleType": "Van",
      "vehicleNumber": "KHI-8834",
      "city": "Karachi",
      "status": "On Delivery"
    }
  }
}
```

#### `POST /api/admin/shipments/:id/verify-delivery-otp`
Request:
```json
{
  "otp": "483920",
  "note": "Received by customer"
}
```
Response (`200`):
```json
{
  "success": true,
  "message": "Delivery OTP verified and shipment marked as Delivered",
  "shipment": {
    "_id": "676f1234567890abcdef0101",
    "trackingId": "TRK-482910",
    "status": "Delivered",
    "paymentMethod": "COD",
    "codAmount": 3500,
    "codStatus": "Collected",
    "codCollectedAt": "2026-12-29T00:30:00.000Z",
    "rider": {
      "_id": "676f1234567890abcdef0201",
      "name": "Usman Tariq",
      "status": "Available"
    }
  }
}
```

#### `POST /api/admin/shipments/:id/resend-otp`
Regenerates OTP and resets attempts for an `Out for Delivery` shipment. No request body required.

Response (`200`):
```json
{
  "success": true,
  "message": "Delivery OTP regenerated successfully",
  "otpExpiresAt": "2026-12-29T01:40:00.000Z",
  "maxAttempts": 5
}
```

#### `PATCH /api/admin/shipments/:id/cod-settle`
Request:
```json
{
  "note": "Bank settlement ref #TXN-77"
}
```
Response (`200`):
```json
{
  "success": true,
  "shipment": {
    "_id": "676f1234567890abcdef0101",
    "trackingId": "TRK-482910",
    "paymentMethod": "COD",
    "codAmount": 3500,
    "codStatus": "Settled",
    "codSettledAt": "2026-12-29T02:00:00.000Z"
  }
}
```

#### `DELETE /api/admin/shipments/:id`
Deletes a shipment record and releases its rider if idle.

Response (`200`):
```json
{
  "success": true,
  "message": "Shipment deleted successfully"
}
```

---

### Admin — Riders (`/api/admin/riders` — requires `admin` role)

#### `GET /api/admin/riders?status=Available&city=Karachi`
Response (`200`):
```json
{
  "success": true,
  "total": 1,
  "riders": [
    {
      "_id": "676f1234567890abcdef0201",
      "name": "Usman Tariq",
      "phone": "+923001112202",
      "vehicleType": "Van",
      "vehicleNumber": "KHI-8834",
      "city": "Karachi",
      "status": "Available",
      "createdAt": "2026-12-29T00:00:00.000Z",
      "updatedAt": "2026-12-29T00:00:00.000Z"
    }
  ]
}
```

#### `POST /api/admin/riders`
Request:
```json
{
  "name": "Kamran Malik",
  "phone": "+923005556677",
  "vehicleType": "Bike",
  "vehicleNumber": "KHI-9012",
  "city": "Karachi"
}
```
Response (`201`):
```json
{
  "success": true,
  "rider": {
    "_id": "676f1234567890abcdef0202",
    "name": "Kamran Malik",
    "phone": "+923005556677",
    "vehicleType": "Bike",
    "vehicleNumber": "KHI-9012",
    "city": "Karachi",
    "status": "Available",
    "createdAt": "2026-12-29T00:00:00.000Z",
    "updatedAt": "2026-12-29T00:00:00.000Z"
  }
}
```

#### `PATCH /api/admin/riders/:id`
Request:
```json
{
  "status": "Inactive",
  "city": "Lahore"
}
```
Response (`200`):
```json
{
  "success": true,
  "rider": {
    "_id": "676f1234567890abcdef0202",
    "name": "Kamran Malik",
    "phone": "+923005556677",
    "vehicleType": "Bike",
    "vehicleNumber": "KHI-9012",
    "city": "Lahore",
    "status": "Inactive",
    "createdAt": "2026-12-29T00:00:00.000Z",
    "updatedAt": "2026-12-29T00:10:00.000Z"
  }
}
```

#### `DELETE /api/admin/riders/:id`
Blocked with `400` if the rider is assigned to any active (`Pending`, `Picked Up`, `In Transit`, `Out for Delivery`) shipment.

Response (`200`):
```json
{
  "success": true,
  "message": "Rider deleted successfully"
}
```

---

## Error Format

All errors return a consistent JSON shape (`stack` is included **only** when `NODE_ENV=development`):
```json
{
  "success": false,
  "message": "Invalid status transition from 'Pending' to 'In Transit'"
}
```

---

## Deploying to Render

1. Push the repository to GitHub (confirm `.env` is ignored by `.gitignore`).
2. In the **Render Dashboard**, click **New + → Web Service** and connect your GitHub repo.
3. Configure:
   - **Runtime**: `Node`
   - **Build Command**: `npm install`
   - **Start Command**: `npm start`
   - **Health Check Path**: `/health`
4. Add Environment Variables from `.env.example`:
   - `NODE_ENV=production`
   - `MONGODB_URI` (MongoDB Atlas connection string with Render egress allowed)
   - `JWT_SECRET` (random 32+ char string)
   - `OTP_SECRET` (separate random 32+ char string)
   - `CORS_ORIGIN` (your frontend origin or `*`)
   - `SEED_ADMIN_*` / `SEED_CUSTOMER_*` (if running seed from Render Shell)
5. Deploy! `src/server.js` automatically binds to `process.env.PORT` on `0.0.0.0`, and `app.set('trust proxy', 1)` ensures `express-rate-limit` reads client IPs correctly behind Render's proxy.
6. Run `npm run seed` once via Render Shell to create the initial admin, customer, and sample riders.
