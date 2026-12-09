# Technical Requirements Document (TRD)
## Billsr: Daily Collection Management System (v2.0, as-built status)

### 1. Introduction

#### 1.1 Purpose
This TRD describes the technical design of Billsr as it is built today, and records the status of each requirement: implemented, partial, or not yet implemented. It is the reference for developers, DevOps, and QA. It supersedes v1.0, which was written before the build and contained planned items that do not match the code.

Companion documents:
* [Bank_Collection_PRD.md](Bank_Collection_PRD.md): product requirements (v7.0).
* [../backend/docs/openapi.json](../backend/docs/openapi.json): endpoint reference (OpenAPI, the single source).
* [schema.dbml](schema.dbml) and [mongodb_er_schema_design.md](mongodb_er_schema_design.md): database design.
* Postman: import `backend/docs/openapi.json` into Postman to get every endpoint.

#### 1.2 System Overview
Billsr is a web platform for banks and micro-finance institutions to run daily field collections. Three roles use it: Super Admin (platform developer), Bank Admin, and Collection Agent. Agents record customer deposits and withdrawals, confirm cash handovers, and print receipts. Bank Admins approve customers and transactions, verify handovers, and review reports.

---

### 2. System Architecture

The system is a two-tier web application in one repository (`/backend` and `/frontend`), with npm workspaces.

* **Client:** a React single-page application (`frontend/`, Vite PWA). It serves all roles with optimistic UI updates and Socket.IO real-time synchronization (`useSocketEvent`). The agent experience is a responsive web layout, not a native mobile app.
* **API & Real-Time:** a Node.js (ES modules) Express 5 application (`backend/server.js`) sharing an HTTP server with Socket.IO (`backend/realtime/socket.js`) for tenant-scoped live updates (`user:<id>`, `bank:<id>`, `agent:<id>`, `role:Superadmin`). All REST routes are under `/api`.
* **Data:** MongoDB (Atlas or local) through Mongoose 9.
* **Object storage:** Amazon S3 for photos and ID images, accessed with presigned URLs.
* **Email:** SMTP through nodemailer, used for OTP codes.

Requests flow: browser → Express (CORS, cookie parser, JSON parser) → route → `requireAuth` + `requireRole` → request validator (`requireStrictBody`, `validate*`) → controller → Mongoose model. Controllers write audit entries explicitly (see Section 8).

---

### 3. Technology Stack (as built)

| Layer | Technology | Version (from `package.json`) |
| :--- | :--- | :--- |
| Runtime | Node.js, ES modules | |
| Backend framework | Express | 5.1 |
| Real-time | Socket.IO (`socket.io`, `socket.io-client`) | 4.8.4 |
| ODM | Mongoose | 9.13 |
| Auth | jsonwebtoken, bcryptjs, cookie-parser | |
| Rate limiting | express-rate-limit | |
| Uploads | multer (memory storage), @aws-sdk/client-s3, @aws-sdk/s3-request-presigner | |
| Email | nodemailer | 10.6 |
| Logging | morgan (development only) | |
| Frontend | React | 19.2 |
| Frontend build | Vite | 8.3 |
| QR codes | qrcode.react | 4.2 |
| Database | MongoDB Atlas or local | |

Not used (differs from v1.0): GraphQL, FastAPI, Flutter or React Native, Tailwind CSS, Docker-based microservices, CloudWatch.

---

### 4. Database

MongoDB with Mongoose schemas enforced in the application. The authoritative design is [schema.dbml](schema.dbml).

**Collections (13):** `users`, `sessions`, `banks`, `agents`, `schemes`, `customers`, `customer_schemes`, `routes`, `transactions`, `handovers`, `audit_logs`, `otp_challenges`, `tx_locks`.

Key design points:
* `developers` (v1.0) is removed. Super Admins are `users` rows with role `Superadmin`.
* Money fields use `Decimal128` (agents' limits, scheme amounts, transactions). Handover totals use `Number`.
* Unique indexes enforce business keys: `users.userID`, `users.email`, `transactions.receipt_no`, `customer_schemes(customer_id, scheme_id)`, `handovers(agent_id, to_date)`, and `customers.account_no` (partial, for legacy rows).
* Idempotent transaction posting: unique sparse index on `transactions(agent_id, client_tx_id)`.
* TTL indexes remove expired `sessions`, `otp_challenges`, and `tx_locks`.
* Customer location is GeoJSON with a 2dsphere index.
* Balance changes are serialized by `tx_locks`, a MongoDB lease with an owner token and a 15-second TTL, renewed while work runs. An in-process queue sits in front of it.
* MongoDB does not enforce foreign keys. References are maintained by the application.

Scripts in `backend/scripts/`:
* `listCancelledTransaction.js`: read-only report. It prints every cancelled transaction (receipt, customer, scheme, amount, reason) to the console.
* The one-time backfill scripts were deleted after their run; their history is in git.

---

### 5. Security and Access Control

#### 5.1 Authentication
* **Login:** `POST /api/auth/login` accepts an email or user ID and a password. Passwords are checked with bcrypt. A dummy hash is compared on unknown users to keep timing uniform.
* **Tokens:** a short-lived access token and a refresh token, both JWTs signed with `JWT_SECRET` (refresh uses `JWT_REFRESH_SECRET` when set). Both are sent as httpOnly, SameSite=strict cookies. Bearer headers are also accepted for non-browser clients.
* **Sessions:** each login creates a server-side `sessions` row. The session expires after 10 minutes of inactivity and is refreshed on each request. Logging in again replaces the previous session.
* **Brute-force protection:** `POST /api/auth/login` allows 10 requests per 15 minutes per IP. Failed attempts per IP and identifier are tracked in memory. The limiter state is not shared between processes or restarts.
* **Password reset and first login:** password reset uses an email OTP (`/api/auth/password-reset/send-otp`, then `/password-reset`). New users with a temporary password must set their own before using other endpoints.
* **Password rules:** 8 to 72 UTF-8 bytes, plus the strength check in `passwordStrengthError`.

#### 5.2 Authorization (RBAC)
* `requireAuth` validates the token and session. `requireAuthAllowPending` also admits users who must change their password. `requireRole(...)` checks the role (`Superadmin`, `Bank`, `Agent`).
* Each route file applies `requireAuth` and `requireRole` to its whole router.
* Bank-scoped queries filter by the caller's `bank_id`, so a bank cannot read another bank's records. Agent-scoped queries filter by the caller's agent ID.

#### 5.3 Input handling
* `requireStrictBody` validates each route's body schema (`middleware/requestSchemas.js`).
* `sanitizeDeep` removes keys starting with `$` or containing `.`, and sanitizes strings (password fields excluded). This blocks NoSQL operator injection.
* Upload validation checks size (10 MB), file type, and the actual image bytes.
* Malformed JSON returns `400`. Unknown routes return `404`. Unhandled errors return `500` with a generic message.

#### 5.4 Configuration and secrets
The server refuses to start without `JWT_SECRET` and `OTP_SECRET`. Environment variables are read from `.env.local` (or `backend/.env.local`) and then `.env`. `CLIENT_URL` sets the allowed CORS origin (default `http://localhost:5173`). The server trusts one reverse proxy (`trust proxy: 1`) so rate limits see the client IP.

#### 5.5 Business access rules
* Agents and banks can only act on their own records.
* An agent with a pending password change cannot use the agent API.
* A user with `is_active: false` cannot sign in.

---

### 6. API

All endpoints are under `/api`. There is no `/v1` prefix and no GraphQL. The complete list (bodies, responses, and error messages) is in [openapi.json](../backend/docs/openapi.json). A health check is at `GET /health`.

| Area | Prefix | Endpoints |
| :--- | :--- | :---: |
| Auth | `/api/auth` | 9 |
| Super Admin | `/api/admin` | 7 |
| Bank Admin | `/api/bank` | 33 |
| Agent | `/api/agent` | 14 |
| Email OTP | `/api/otp` | 2 |
| Uploads | `/api/uploads` | 1 |

---

### 7. External Integrations

* **Amazon S3:** photo and ID images are uploaded to the server (multer memory storage) and written to S3 under `<purpose>/<uuid>.<ext>`, where purpose is `agent_photo`, `agent_id`, `customer_photo`, or `shop_photo`. Read URLs are presigned and expire after one hour. Stored values are keys, not public URLs.
* **Email (SMTP):** OTP codes for customer onboarding, customer email change, bank and agent onboarding, user email change, and password reset. Codes are stored only as hashes, expire, have an attempt limit, and have a resend cooldown.
* **Receipts and printing:** receipts, ledger slips, handover reports, and customer statement slips are rendered as printable React components (thermal and A3 layouts). The web app has code that references Bluetooth printing, but a verified end-to-end ESC/POS print path is not in this repository. Treat Bluetooth printing as **partial**.
* **Messaging:** SMS and e-receipt message text is built by helper functions in `frontend/src/components/messages/`. The app hands the text to the device's share or messaging path. No SMS gateway is integrated.

---

### 8. Audit Logging

Audit entries are written **explicitly by controllers**, not by a global middleware or database trigger. Each create, update, approval, status change, and cancellation calls the audit writer (about 28 call sites in the bank, agent, and customer controllers). Each entry records `collection_name`, `document_id`, `description`, `changed_field`, `previous_value`, `new_value`, `updated_date`, `updated_by`, and `bank_id`.

Gap: any write path that does not call the audit writer is not logged. The v1.0 plan for a generic middleware is not implemented. Adding a middleware or reviewing all write routes is an open item (Section 10).

Read access: Super Admin through `GET /api/admin/audit-logs`; Bank Admin through `GET /api/bank/audit-events`.

---

### 9. Non-Functional Requirements and Status

| Area | Requirement | Status |
| :--- | :--- | :--- |
| Availability | Stateless API, health endpoint, runs on Node.js | Implemented |
| Concurrency | Serialized balance changes, idempotent posting | Implemented (lease lock with TTL, sparse unique index) |
| Rate limiting | Login, password reset, OTP | Implemented in memory; not shared across instances (Partial) |
| Session timeout | 10 minutes of inactivity | Implemented |
| Security headers | Standard hardening headers | Not verified in this review |
| Logging | Request logs in development | Implemented (morgan, development only). No production log shipping to CloudWatch. |
| Data retention | Automatic removal of expired sessions, OTPs, locks | Implemented (TTL indexes) |
| Backup | Database backup | Operational. Not defined in this repository. |

---

### 10. Feature Status Against v1.0 Plan

| Requirement from v1.0 | Status | Notes |
| :--- | :--- | :--- |
| Unified login by email and password, role-based routing | **Implemented** | Login returns the user; the client routes by role. |
| Bank license tracking, grace periods, Super Admin extension and suspension | **Partial** | Expiry, grace, and status are stored, extended, and shown on dashboards. They do not block bank or agent requests. |
| Daily CRON job to suspend expired banks and send reminders | **Not implemented** | No scheduler exists in the code. `last_renewal_reminder_sent` is stored but nothing sends reminders. |
| Agent cash-holding limit enforcement (403 lockout) | **Not implemented as a block** | Limits and holding days are enforced as alerts. Collections are accepted. This was a deliberate product change (see README). |
| Customer KYC with photos and ID, stored in S3 | **Implemented** | Presigned read URLs. |
| Customer geo-location (GeoJSON) and map search | **Implemented** | GeoJSON storage with 2dsphere index. Map search UI not verified. |
| Multi-scheme customer enrollment | **Implemented** | `customer_schemes`, unique per customer and scheme. |
| Scheme receipt layout (JSON) | **Implemented** | Stored on the scheme and used by receipt components. |
| Deposit and withdrawal with pre-transaction balance check | **Implemented** | Balance snapshot, no negative balance, withdrawal limits by scheme type. |
| Cancellation request, bank review, balance recalculation | **Implemented** | Later balances recalculated on approval. |
| Cash handover with bank verification | **Implemented** | Immutable handover records. Handover blocks cancellation of covered transactions. |
| Approval workflows for customer and agent changes | **Implemented** | Pending updates approved or rejected by the bank. |
| Global and bank audit trail | **Implemented, with gap** | Controller-written. See Section 8. |
| Bluetooth ESC/POS printing from a native mobile app | **Not implemented** | There is no native mobile app in this repository. Printing is partial (Section 7). |
| Offline-capable agent app | **Not implemented** | The web app requires a connection. |
| Docker containers, AWS EC2 deployment | **Not in repository** | Deployment is outside this repository. |

---

### 11. Testing and Quality

* **Backend tests:** `npm test` in `backend/` runs Jest (`15` test suites, `74` tests passing). Coverage includes accounts, agents, bank actions, money math, ownership checks, OTP, routes, sanitization, sessions, scheme opening balances, Socket.IO auth/rooms, the transaction lock, and uploads.
* **Frontend:** `npm run build` (Vite), `npm run lint`, `npm test` (`node --test` utils), and `npm run test:services` (Vitest).
* **Lint:** `eslint.config.js` is present at the root and in the frontend.
* **Manual testing:** import `backend/docs/openapi.json` into Postman to test the endpoints by hand.

---

### 12. Deployment and Operations

* **Run:** `npm run dev` (watch mode) or `npm start` in `backend/`.
* **Required environment:** `JWT_SECRET`, `OTP_SECRET`, MongoDB connection settings, S3 bucket and credentials, SMTP settings, `CLIENT_URL` for CORS. Optional: `JWT_REFRESH_SECRET`, `NODE_ENV`.
* **Health:** `GET /health` returns database connection state.
* **Process model:** single process. The rate limiter, Socket.IO rooms, and the in-process queue are per process. Running several instances needs a shared rate-limit store, `@socket.io/redis-adapter` (or sticky sessions) for Socket.IO, and the lease lock already in MongoDB (which works across instances). Reverse proxies must forward `Upgrade` and `Connection: upgrade` headers for `/socket.io/`.

---

### 13. Open Items

1. **Enforce bank licence and suspension.** Add middleware that checks `license_expiry` and `compliance_status.account_status` on bank and agent requests, and returns `403`. Decide the grace-period rule first.
2. **Scheduled jobs.** Add a daily job to move expired banks to `Grace` or `Suspended` and to send renewal reminders. Needs a scheduler (for example node-cron or an external cron calling an internal endpoint).
3. **Audit coverage.** Review every write route and confirm it calls the audit writer, or move audit writing into shared middleware.
4. **Shared rate-limit store** if the API runs on more than one instance.
5. **Bluetooth printing.** Decide whether printing stays in the browser (print dialog) or moves to a native or Bluetooth module. Then build and test the ESC/POS path.
6. **Frontend tests.** Add component and end-to-end tests for the agent and bank flows.
7. **Remove `Agent.status`** after the migration that moves suspension to `users.is_active`.
8. **Security headers.** Verify whether a hardening middleware is needed.

---

### 14. Change Log

| Version | Change |
| :--- | :--- |
| 1.0 | Planned design based on PRD v6.0: MongoDB collections incl. `developers`, planned CRON jobs, planned 403 cash lockout, native mobile app with Bluetooth printing, generic audit middleware. |
| 2.0 | Rewritten to match the build. Status recorded for each requirement (Section 10). Stack, API, security, storage, and audit descriptions updated. Open items added. |
| 2.1 | Added Socket.IO real-time updates (`backend/realtime/socket.js`, `frontend/src/hooks/useSocketEvent.js`), optimistic UI with rollback on Bank and Agent mutations, query parallelization/N+1 fixes, and `transactions(bank_id, transaction_status, collect_date)` compound index. |
