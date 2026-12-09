# API Documentation: Billsr Daily Collection Management System (v2.0)

This document covers every HTTP endpoint in the backend (`backend/server.js` and `backend/routes/*.js`). It reflects the code as it is now, not the planned design.

---

## 1. Overview

**Base URL:** `https://<host>/api`
Replace `<host>` with your deployed backend host. The backend has no `/v1` prefix.

**Health check (outside `/api`):** `GET /health` returns `{ status, database, timestamp }`. No authentication.

**Content type:** `application/json` for all requests, except `POST /api/uploads` which uses `multipart/form-data`.

**Versioning:** none. Breaking changes must be coordinated with the frontend.

### 1.1 Authentication

Login issues two httpOnly cookies, `accessToken` and `refreshToken`. The frontend uses these cookies automatically with `credentials: include`.

For non-browser clients, send the access token as a header:

```
Authorization: Bearer <accessToken>
```

The middleware reads the cookie first, then the header.

Sessions are server-side. A session expires after **10 minutes of inactivity**. Each authenticated request refreshes `last_activity_at`. Logging in again replaces the previous session.

### 1.2 Roles

| Role | Stored as | Who |
| :--- | :--- | :--- |
| Super Admin | `Superadmin` | Platform developer. Manages banks, sees global audit logs and agents/customers across banks. |
| Bank Admin | `Bank` | Manages one bank's agents, customers, schemes, transactions, handovers, and reports. |
| Agent | `Agent` | Field collection agent. Records transactions, onboards customers, manages routes, confirms handovers. |

### 1.3 Pending-password users

A user created with a temporary password has `mustChangePassword: true` until they call `POST /api/auth/first-login-password`. While pending, the only usable endpoints are `GET /api/auth/me` and `POST /api/auth/first-login-password`. All others return `401`.

### 1.4 Errors

Every error response is a JSON object with a `message` field:

```json
{ "message": "Invalid Email or Password" }
```

Validation errors on some endpoints also include an `errors` object keyed by field name. Example from `PATCH /api/auth/profile`:

```json
{ "message": "Please correct the highlighted fields", "errors": { "email": "..." } }
```

Unknown server errors return `500` with `"Internal server error"`. Malformed JSON returns `400` with `"Invalid JSON payload"`. Unknown paths return `404` with `"Resource not found"`.

### 1.5 Status codes

| Code | Meaning |
| :--- | :--- |
| `200` | Success. |
| `201` | Resource created. |
| `204` | Success with no body (logout). |
| `400` | Validation error, invalid ID, or business rule violation. |
| `401` | Missing or invalid token, or inactive/pending user. |
| `403` | Role not allowed for this route. |
| `404` | Resource not found, or not owned by the caller's bank or agent. |
| `409` | Conflict: duplicate value, or the record is in the wrong state. |
| `429` | Rate limit reached (login, password reset, OTP). |
| `500` | Server error. |

### 1.6 Money and dates

* Amounts are JSON numbers with up to 2 decimals (for example `500.00`).
* Dates are ISO-8601 strings. Date-only parameters use `YYYY-MM-DD`.
* Transaction dates for agents may be backdated by at most **1 day**. Future dates are rejected.

### 1.7 Endpoint index

| # | Method | Path | Role | Section |
| :-- | :-- | :-- | :-- | :-- |
| 1 | GET | `/api/auth/check-userid` | Superadmin, Bank | 2.1 |
| 2 | POST | `/api/auth/login` | Public | 2.2 |
| 3 | POST | `/api/auth/refresh` | Cookie | 2.3 |
| 4 | POST | `/api/auth/password-reset/send-otp` | Public | 2.4 |
| 5 | POST | `/api/auth/password-reset` | Public | 2.5 |
| 6 | POST | `/api/auth/logout` | Any | 2.6 |
| 7 | GET | `/api/auth/me` | Any signed-in user | 2.7 |
| 8 | POST | `/api/auth/first-login-password` | Pending user | 2.8 |
| 9 | PATCH | `/api/auth/profile` | Any signed-in user | 2.9 |
| 10 | GET | `/api/admin/banks` | Superadmin | 3.1 |
| 11 | POST | `/api/admin/banks` | Superadmin | 3.2 |
| 12 | POST | `/api/admin/banks/:id/extend` | Superadmin | 3.3 |
| 13 | POST | `/api/admin/banks/:id/suspension` | Superadmin | 3.4 |
| 14 | GET | `/api/admin/audit-logs` | Superadmin | 3.5 |
| 15 | GET | `/api/admin/agents` | Superadmin | 3.6 |
| 16 | GET | `/api/admin/customers` | Superadmin | 3.7 |
| 17 | GET | `/api/bank/dashboard` | Bank | 4.1 |
| 18 | GET | `/api/bank/audit-events` | Bank | 4.2 |
| 19 | GET | `/api/bank/agents` | Bank | 4.3 |
| 20 | POST | `/api/bank/agents` | Bank | 4.4 |
| 21 | PUT | `/api/bank/agents/:id` | Bank | 4.5 |
| 22 | PUT | `/api/bank/agents/:id/limit` | Bank | 4.6 |
| 23 | POST | `/api/bank/agents/:id/approve-update` | Bank | 4.7 |
| 24 | POST | `/api/bank/agents/:id/reject-update` | Bank | 4.8 |
| 25 | PUT | `/api/bank/agents/:id/status` | Bank | 4.9 |
| 26 | POST | `/api/bank/agents/:id/suspension` | Bank | 4.10 |
| 27 | GET | `/api/bank/agents/:id/customers` | Bank | 4.11 |
| 28 | POST | `/api/bank/agents/reallocate-customers` | Bank | 4.12 |
| 29 | GET | `/api/bank/transactions` | Bank | 4.13 |
| 30 | GET | `/api/bank/transactions/monthly-report` | Bank | 4.14 |
| 31 | POST | `/api/bank/handovers/:id/verify` | Bank | 4.15 |
| 32 | GET | `/api/bank/cancellations/pending-count` | Bank | 4.16 |
| 33 | POST | `/api/bank/transactions/:id/approve` | Bank | 4.17 |
| 34 | POST | `/api/bank/transactions/:id/cancel` | Bank | 4.18 |
| 35 | POST | `/api/bank/transactions/:id/reject-cancellation` | Bank | 4.19 |
| 36 | GET | `/api/bank/customers/pending-approvals-count` | Bank | 4.20 |
| 37 | GET | `/api/bank/customers` | Bank | 4.21 |
| 38 | PUT | `/api/bank/customers/:id` | Bank | 4.22 |
| 39 | PUT | `/api/bank/customers/:id/status` | Bank | 4.23 |
| 40 | POST | `/api/bank/customers/:id/approve-enrollment` | Bank | 4.24 |
| 41 | POST | `/api/bank/customers/:id/reject-enrollment` | Bank | 4.25 |
| 42 | POST | `/api/bank/customers/:id/approve-update` | Bank | 4.26 |
| 43 | POST | `/api/bank/customers/:id/reject-update` | Bank | 4.27 |
| 44 | PUT | `/api/bank/customers/:id/reallocate` | Bank | 4.28 |
| 45 | GET | `/api/bank/customers/:id/transactions` | Bank | 4.29 |
| 46 | GET | `/api/bank/schemes` | Bank | 4.30 |
| 47 | POST | `/api/bank/schemes` | Bank | 4.31 |
| 48 | PUT | `/api/bank/schemes/:id` | Bank | 4.32 |
| 49 | DELETE | `/api/bank/schemes/:id` | Bank | 4.33 |
| 50 | GET | `/api/agent/home` | Agent | 5.1 |
| 51 | GET | `/api/agent/ledger` | Agent | 5.2 |
| 52 | GET | `/api/agent/customers` | Agent | 5.3 |
| 53 | POST | `/api/agent/routes` | Agent | 5.4 |
| 54 | PUT | `/api/agent/routes/:id/customers` | Agent | 5.5 |
| 55 | PUT | `/api/agent/customers/:id` | Agent | 5.6 |
| 56 | GET | `/api/agent/customers/:id/transactions` | Agent | 5.7 |
| 57 | GET | `/api/agent/transactions/:id` | Agent | 5.8 |
| 58 | POST | `/api/agent/transact` | Agent | 5.9 |
| 59 | POST | `/api/agent/customers` | Agent | 5.10 |
| 60 | POST | `/api/agent/transactions/:id/cancel-request` | Agent | 5.11 |
| 61 | POST | `/api/agent/transactions/:id/withdraw-cancel` | Agent | 5.12 |
| 62 | GET | `/api/agent/handover/summary` | Agent | 5.13 |
| 63 | POST | `/api/agent/handover/confirm` | Agent | 5.14 |
| 64 | POST | `/api/otp/email/send` | Superadmin, Bank, Agent | 6.1 |
| 65 | POST | `/api/otp/email/verify` | Superadmin, Bank, Agent | 6.2 |
| 66 | POST | `/api/uploads` | Bank, Agent | 7.1 |

**Rate limits:**
* `POST /api/auth/login`: 10 requests per 15 minutes per IP. In addition, 10 failed attempts for the same IP and identifier lock that pair (response `429`: "Too many failed login attempts. Please try again later.").
* `POST /api/auth/password-reset/send-otp` and `POST /api/auth/password-reset`: 10 requests per 15 minutes per IP.
* `/api/otp/*`: 30 requests per 15 minutes per IP.

---

## 2. Authentication (`/api/auth`)

### 2.1 Check user ID availability
`GET /api/auth/check-userid?userID=<value>`
**Auth:** `Superadmin` or `Bank`.
**Query:** `userID` (or `username`).
**200:** `{ "available": true, "message": "Username is available" }` or `{ "available": false, "message": "Username is not available" }`.
**400:** missing value.

### 2.2 Login
`POST /api/auth/login`
**Auth:** none.
**Body:**
```json
{ "email": "agent@bank.com", "password": "secret123" }
```
`email` may also be a `userID`, sent as `email` or `username`.

**200:** `{ "user": { ... } }`. The response sets the `accessToken` and `refreshToken` cookies. For a user who must change their password (`first_login_at` is empty), `user.mustChangePassword` is `true` and the client must call `POST /api/auth/first-login-password`.
**400:** email or password missing.
**401:** `Invalid Email or Password`. Also returned for inactive users.
**429:** too many failed attempts, see Section 1.6 rate limits.

### 2.3 Refresh session
`POST /api/auth/refresh`
**Auth:** `refreshToken` cookie. No body allowed.
**200:** `{ "ok": true, "user": { ... } }`. Issues new cookies.
**401:** `Refresh token is required` or `Invalid or expired refresh token`.

### 2.4 Send password reset OTP
`POST /api/auth/password-reset/send-otp`
**Auth:** none.
**Body:** `{ "email": "user@bank.com" }`
**200:** always returns the same message, so it does not reveal which emails exist:
```json
{
  "message": "If an active account exists for that email, a verification OTP has been sent.",
  "expiresInSeconds": 600,
  "cooldownSeconds": 60
}
```
**400:** invalid email format.

### 2.5 Reset password
`POST /api/auth/password-reset`
**Auth:** none.
**Body:**
```json
{
  "email": "user@bank.com",
  "otp": "123456",
  "newPassword": "NewStrong#1",
  "confirmPassword": "NewStrong#1"
}
```
**200:** `{ "message": "Password has been reset successfully" }`
**400:** invalid email, passwords do not match, or password rule failed (at least 8 characters and at most 72 UTF-8 bytes, plus the strength rules in `passwordStrengthError`). Also returned for a wrong or expired OTP.

### 2.6 Logout
`POST /api/auth/logout`
**Auth:** optional. Clears the cookies and deletes the server session if one exists.
**204:** no body.

### 2.7 Current user
`GET /api/auth/me`
**Auth:** signed-in user. Allowed while the password change is pending.
**200:** `{ "user": { ... } }`. The object includes the role-specific details (for example bank or agent name). `mustChangePassword` is `true` while pending.
**401:** inactive or unknown user.

### 2.8 Set first password
`POST /api/auth/first-login-password`
**Auth:** pending-password user.
**Body:**
```json
{ "newPassword": "NewStrong#1", "confirmPassword": "NewStrong#1" }
```
**200:** `{ "user": { ... } }`. Issues fresh cookies.
**400:** missing fields, mismatch, password rule failed, password equal to the temporary password, or password already set.

### 2.9 Update own profile
`PATCH /api/auth/profile`
**Auth:** signed-in user.
**Body:**
```json
{
  "name": "Ravi Kumar",
  "email": "ravi@bank.com",
  "phone": "9876543210",
  "address": "12 MG Road",
  "agentIdType": "Aadhaar",
  "agentIdNumber": "1234-5678-9012",
  "currentPassword": "old",
  "emailVerificationToken": "<token from POST /api/otp/email/verify>"
}
```
`name` and `email` are required. `emailVerificationToken` is required and must come from a verified OTP for the new email.

**200:** profile updated immediately.
**202-style response:** when the change needs bank approval (`pendingApproval: true`), the response is `200` with `pendingApproval: true`, the message "Your details change has been submitted for bank approval.", and the current `user`. The change is stored as a pending update.
**400:** validation errors with the `errors` object.

---

## 3. Super Admin (`/api/admin`)

All routes need a `Superadmin` token.

### 3.1 List banks
`GET /api/admin/banks`
**200:**
```json
{
  "banks": [ { "...serialized bank...": "...", "agentCount": 12, "status": "active" } ],
  "summary": { "...counts by status...": 0 }
}
```
Status values come from `licenseState`: `active`, `expiring` (15 days or less left), `grace`, or `suspended`.

### 3.2 Onboard bank
`POST /api/admin/banks`
**Body:** fields from the bank onboarding form, validated by `validateOnboardBank`. Includes bank name, address, phone, CEO name, designation, `license_expiry` (future date), `account_status` (`Active`, `Grace`, or `Suspended`), and `grace_period_end` (required and future when status is `Grace`, rejected otherwise). It also creates the Bank Admin login (`userID`, `email`, and a temporary password).
**201:** `{ "bank": { ... } }`
**400:** validation errors. Also returned when the email or user ID is already in use, with the field named in the message.

### 3.3 Extend license
`POST /api/admin/banks/:id/extend`
**Body:**
```json
{ "justification": "Renewal payment received", "days": 365 }
```
or
```json
{ "justification": "Renewal payment received", "expiryDate": "2027-12-31" }
```
Provide `days` or `expiryDate`. `justification` is required. A new expiry is computed from the later of the current expiry and today when using `days`.
**200:** `{ "bank": { ... } }`. Sets the account status back to `Active` and clears the grace period.
**400:** missing justification, missing days/date, or date not in the future.
**404:** bank not found.
**409:** bank is suspended. Reactivate it first.

### 3.4 Suspend or reactivate bank
`POST /api/admin/banks/:id/suspension`
**Body:**
```json
{ "justification": "Non-payment of licence fee", "suspend": true }
```
`suspend` must be a boolean.
**200:** `{ "bank": { ... } }`. Setting `suspend: false` sets the status to `Active` and clears the grace period.
**400:** `suspend` is not a boolean.

### 3.5 Global audit logs
`GET /api/admin/audit-logs`
**Query (all optional):** `bankId`, `agentId`, `customerId`, `startDate`, `endDate` (ISO dates), `type`, `search`.
**200:**
```json
{
  "events": [ { "...audit event...": "..." } ],
  "totalCount": 120,
  "filtersApplied": { "bankId": null, "agentId": null, "customerId": null }
}
```

### 3.6 List agents across banks
`GET /api/admin/agents`
**Query:** `bankId` (optional), `agentId` (optional).
**200:** `{ "agents": [ ... ] }`

### 3.7 List customers across banks
`GET /api/admin/customers`
**Query:** `bankId` (optional).
**200:** `{ "customers": [ ... ] }`

---

## 4. Bank Admin (`/api/bank`)

All routes need a `Bank` token. The bank is determined from the signed-in user. A bank can only see its own records. Records belonging to another bank return `404`.

### 4.1 Dashboard
`GET /api/bank/dashboard?date=YYYY-MM-DD`
**Query:** `date` (optional, default today).
**200:** `{ "user": { name, designation }, "bank": { name, licenseExpiry, graceEnd, daysLeft, status }, ... }`. Includes today's totals, agents over their holding limit, and pending items.

### 4.2 Audit events
`GET /api/bank/audit-events?startDate=&endDate=&type=`
**Query:** `startDate`, `endDate` (ISO dates), `type` (optional).
**200:** `{ "events": [ ... ] }`

### 4.3 List agents
`GET /api/bank/agents?date=YYYY-MM-DD`
**Query:** `date` (optional).
**200:**
```json
{
  "bank": { "name": "...", "licenseExpiry": "...", "daysLeft": 120, "status": "active" },
  "summary": { "totalAgents": 10, "verifiedAgents": 8, "cashInField": 250000, "dailyTarget": 300000 },
  "agents": [ ... ]
}
```
Each agent includes the cash held, limit, holding days, and whether they are over their limit.

### 4.4 Create agent
`POST /api/bank/agents`
**Body:** `multipart`-free JSON. Validated by `validateAddAgent`. Fields include name, phone, email, address, `cash_holding_limit`, `cash_holding_days`, `agent_id_type`, `agent_id_number`, and photo keys (`agent_photo_url`, `agent_id_url`) returned by `POST /api/uploads`.
**201:** `{ "agent": { "_id": "...", "userID": "...", "name": "..." } }`
**400:** validation errors, duplicate email or user ID (the message names the field).

The agent's login is created with a temporary password. The agent must change it on first login.

### 4.5 Update agent
`PUT /api/bank/agents/:id`
**Body:** any subset of the fields from 4.4 except the holding limits. Validated by `validateUpdateAgent`. Only the fields present are applied.
**200:** `{ "message": "Agent updated successfully", "agent": { ... } }`
**404:** `Agent not found`.

### 4.6 Update holding limit
`PUT /api/bank/agents/:id/limit`
**Body:**
```json
{ "limit": 50000, "holdingDays": 3 }
```
Both must be finite numbers. `holdingDays` is stored with a minimum of 1.
**200:** `{ "message": "Agent limit updated successfully", "agent": { ... } }`
**404:** agent not found.

### 4.7 Approve agent profile update
`POST /api/bank/agents/:id/approve-update`
**Body:** none.
**200:** `{ "message": "Approved profile update for <name>." }`
**400:** invalid ID.

### 4.8 Reject agent profile update
`POST /api/bank/agents/:id/reject-update`
**Body (optional):** `{ "reason": "Document unclear" }`
**200:** `{ "message": "Rejected profile update for <name>." }`

### 4.9 Suspend or reactivate agent (status)
`PUT /api/bank/agents/:id/status`
**Body:**
```json
{ "suspend": true, "reason": "Cash shortage under investigation" }
```
**200:** message and updated agent. Same handler as 4.10.

### 4.10 Suspend or reactivate agent
`POST /api/bank/agents/:id/suspension`
**Body:** same as 4.9.
**200:**
```json
{
  "message": "Agent <name> has been suspended successfully.",
  "agent": { "_id": "...", "name": "...", "agentCode": "...", "isActive": false }
}
```
**400:** `suspend` is not a boolean, or `reason` is missing (a reason is required for both suspend and reactivate).

Suspending sets the agent's login `is_active` to `false`, so the agent cannot sign in.

### 4.11 List an agent's customers
`GET /api/bank/agents/:id/customers`
**200:** `{ "agent": { "_id", "name", "agentCode" }, "customers": [ ... ] }`

### 4.12 Reallocate customers between agents
`POST /api/bank/agents/reallocate-customers`
**Body:**
```json
{
  "sourceAgentId": "...",
  "targetAgentId": "...",
  "customerIds": ["...", "..."],
  "reason": "Agent on leave"
}
```
`customerIds` is optional. If omitted, all of the source agent's customers move.
**200:**
```json
{
  "message": "Successfully reallocated 5 customer(s) to <name>.",
  "reallocatedCount": 5,
  "sourceAgent": { "_id": "...", "remainingCustomers": 0 },
  "targetAgent": { "_id": "...", "totalCustomers": 25 }
}
```
**400:** source or target ID missing or invalid.

### 4.13 List transactions
`GET /api/bank/transactions`
**Query (all optional):**
| Name | Values | Notes |
| :--- | :--- | :--- |
| `page` | integer | Default `1`. |
| `pageSize` (or `limit`) | integer | Default `10`, max `100`. |
| `search` | text | Up to 80 characters. |
| `status` | `P`, `A`, `C` | Pending, Approved, Cancelled. |
| `type` | `D`, `W` | Deposit or Withdrawal. |
| `mode` | `C`, `T` | Cash or Transfer. |
| `scheme` | scheme ObjectId | |
| `agent` | agent ObjectId | |
| `startDate`, `endDate` | `YYYY-MM-DD` | |
| `dateRange` | string | Preset range. |

**200:**
```json
{
  "bank": { "name": "...", "licenseExpiry": "...", "daysLeft": 120, "status": "active" },
  "summary": { },
  "transactions": [ ],
  "filterOptions": { },
  "total": 240,
  "page": 1,
  "pageSize": 10,
  "totalPages": 24
}
```

### 4.14 Monthly consolidated report
`GET /api/bank/transactions/monthly-report?month=YYYY-MM&agentId=&schemeId=`
**Query:**
* `month` in `YYYY-MM` format. Defaults to the current month.
* `agentId` (optional). Limits the report to one agent.
* `schemeId` (optional). Limits the report to one scheme.

**200:** consolidated report data, including daily collection breakdown, used by the A3 print layout.
**400:** invalid `month`. The message describes the expected format.
**500:** `Unable to generate monthly consolidated report.`

### 4.15 Verify agent handover
`POST /api/bank/handovers/:id/verify`
**Body:** `{ "bankComment": "Cash counted and matched" }` (optional, max 500 characters).
**200:**
```json
{
  "message": "Handover verified and approved.",
  "handover": { "_id": "...", "bankVerified": true, "bankVerifiedAt": "...", "bankComment": "..." }
}
```
**400:** invalid handover ID.

### 4.16 Pending cancellations count
`GET /api/bank/cancellations/pending-count`
**200:** `{ "count": 3, "pendingCount": 3 }`

### 4.17 Approve pending transaction
`POST /api/bank/transactions/:id/approve`
**Body:** none.
Moves a transaction from `P` (Pending) to `A` (Approved).
**200:** `{ "id": "...", "status": "A" }`
**400:** invalid ID.
**409:** `Transaction not found or no longer pending`.

### 4.18 Approve a cancellation request
`POST /api/bank/transactions/:id/cancel`
**Body (optional):** `{ "reason": "Duplicate entry" }`
Approves the agent's cancellation request. The transaction becomes `C` (Cancelled). Later transactions for the same customer and scheme are recalculated.
**200:**
```json
{
  "id": "...",
  "status": "C",
  "receiptNo": "REC-998234",
  "message": "Cancellation approved for receipt REC-998234. Funds reversed."
}
```
**400:** invalid ID.
**409:** `Transaction not found or is no longer pending cancellation`.

### 4.19 Reject a cancellation request
`POST /api/bank/transactions/:id/reject-cancellation`
**Body (optional):** `{ "reason": "Customer confirmed the payment" }`
The transaction is kept and the pending cancellation request is cleared.
**200:** message confirming the transaction was accepted.
**409:** the transaction is not pending cancellation.

### 4.20 Pending customer approvals count
`GET /api/bank/customers/pending-approvals-count`
**200:** `{ "count": 4 }`

### 4.21 List customers
`GET /api/bank/customers`
**Query (all optional):**
| Name | Values | Default |
| :--- | :--- | :--- |
| `search` | text | |
| `status` | `A`, `P`, `I`, `R`, or `all` | `all` |
| `approval` | approval status or `all` | `all` |
| `agentId` | agent ObjectId or `all` | `all` |
| `page` | integer | `1` |
| `pageSize` | integer | `15` |

**200:** `{ "customers": [ ... ], "counts": { "total", "active", "pendingEnrollment", "pendingUpdate", ... }, ... }`

### 4.22 Update customer
`PUT /api/bank/customers/:id`
**Body:** any subset of: `accountNo`, `category`, `name`, `shopName`, `phone`, `email`, `emailVerificationToken`, `address`, `enrolledSchemeIds` (array), `schemeTargets` (object), `agentId`, `latitude`, `longitude`, `customerPhotoUrl`, `shopPhotoUrl`.
**200:** `{ "message": "Customer details updated successfully.", "customer": { ... } }`
**400:** invalid ID.
**409:** `This account number is already used by another customer.`

### 4.23 Activate or deactivate customer
`PUT /api/bank/customers/:id/status`
**Body:** `{ "status": "I", "reason": "Closed shop" }`. `status` is `A` (activate) or `I` (deactivate). `reason` is required when deactivating.
**200:** `{ "message": "Customer has been deactivated.", "customer": { ... } }`

### 4.24 Approve customer enrollment
`POST /api/bank/customers/:id/approve-enrollment`
**Body:** none.
Sets the customer to `APPROVED` and status `A`. Transactions are enabled after this.
**200:** `{ "message": "Customer \"<name>\" enrollment has been approved. Account is now active.", "customer": { ... } }`

### 4.25 Reject customer enrollment
`POST /api/bank/customers/:id/reject-enrollment`
**Body (optional):** `{ "reason": "Duplicate customer" }`
**200:** `{ "message": "Customer enrollment rejected.", "customer": { ... } }`

### 4.26 Approve customer update
`POST /api/bank/customers/:id/approve-update`
**Body:** none. Commits the pending update.
**200:** `{ "message": "Customer profile updates approved and committed.", "customer": { ... } }`
**409:** duplicate account number.

### 4.27 Reject customer update
`POST /api/bank/customers/:id/reject-update`
**Body (optional):** `{ "reason": "..." }`
**200:** `{ "message": "Customer changes rejected.", "customer": { ... } }`

### 4.28 Reallocate a customer
`PUT /api/bank/customers/:id/reallocate`
**Body:** `{ "targetAgentId": "...", "reason": "..." }`
**200:** `{ "message": "Customer \"<name>\" successfully reallocated to <agent>.", "customer": { "_id", "name", "agentId" } }`

### 4.29 Customer transaction report
`GET /api/bank/customers/:id/transactions`
**Query:**
* `range`: `today` (default) or a named range.
* `startDate`, `endDate`: `YYYY-MM-DD`, used with a custom range.
* `schemeId` (optional).

**200:** statement data for the customer: bank and agent details, the customer, balances per scheme, and the transaction list.
**400:** invalid ID.
**404:** `Customer not found in your bank`.

### 4.30 List schemes
`GET /api/bank/schemes`
**200:** `{ "schemes": [ ... ] }`

### 4.31 Create scheme
`POST /api/bank/schemes`
**Body:**
```json
{
  "scheme_name": "Daily Pigmy",
  "scheme_description": "Daily deposit scheme",
  "status": "A",
  "permitted_operation": "A",
  "reset_opening_monthly": false,
  "receipt_config": { "fields": [ { "field_name": "Receipt No", "data_type": "string", "is_mandatory": true, "print_order": 1 } ] }
}
```
`scheme_name` is required.
**201:** `{ "message": "Scheme \"Daily Pigmy\" created successfully.", "scheme": { ... } }` (the scheme body is returned as created).
**400:** `Scheme name is required.`

### 4.32 Update scheme
`PUT /api/bank/schemes/:id`
**Body:** any subset of the fields in 4.31.
**200:** `{ "message": "Scheme \"...\" updated successfully.", ... }`
**400:** invalid ID. **404:** `Scheme not found.`

### 4.33 Delete scheme
`DELETE /api/bank/schemes/:id`
**Body:** none.
**200:** `{ "message": "Scheme \"...\" deleted successfully." }`
**409:** `Cannot delete "<name>". It is bound to active customer accounts or transactions. Suspend it instead.`
**400:** invalid ID. **404:** `Scheme not found.`

---

## 5. Agent (`/api/agent`)

All routes need an `Agent` token. An agent only sees customers, routes, and transactions assigned to them.

### 5.1 Agent home
`GET /api/agent/home`
**200:**
```json
{
  "agent": { "name", "userID", "phone", "photoUrl", "bankName" },
  "...": "today's totals, cash held, cash-holding limit, holding days, and alerts"
}
```
The response includes an alert flag when the agent is over their cash-holding limit or holding days. The agent can still collect cash.

### 5.2 Ledger for a date
`GET /api/agent/ledger?date=YYYY-MM-DD`
**Query:** `date` (optional, default today).
**200:** `{ "date", "bank": { "name" }, "agent": { "name" }, ... }` plus the day's transactions and totals.
**404:** no agent profile.

### 5.3 Customer list
`GET /api/agent/customers`
**200:** `{ "customers": [ ... ], "availableSchemes": [ { "_id", "name", "description", "permittedOperation", "receipt_config" } ], "routes": [ ... ] }`

Customers are listed with their enrolled schemes, approval state, and today's collection status.

### 5.4 Create route
`POST /api/agent/routes`
**Body:** `{ "name": "Market Road", "description": "Morning round" }`. `name` is required.
**201:** `{ "route": { "_id", "name", "description", "customerIds": [] } }`

### 5.5 Set route customers
`PUT /api/agent/routes/:id/customers`
**Body:** `{ "customerIds": ["...", "..."] }`. The array is the full, ordered list. It replaces the existing list.
**200:** `{ "route": { ... } }`
**400:** invalid route or customer ID, or a customer not assigned to the agent.
**404:** `Route not found.`

### 5.6 Update customer
`PUT /api/agent/customers/:id`
**Body:** any subset of the fields in 4.22 except `agentId`.
**200:**
```json
{
  "message": "Customer changes submitted successfully. Awaiting bank review and authorization.",
  "isPendingApproval": true,
  "customer": { "_id", "name", "shopName", ... }
}
```
Changes are not live until the bank approves them. If the email changed, a verified `emailVerificationToken` is required: `"Please verify the new email address with OTP before saving."`
**400:** invalid ID or validation error.
**404:** `Customer not found or not assigned to you.`

### 5.7 Customer transaction report
`GET /api/agent/customers/:id/transactions`
**Query:** `range` (`today` default), `startDate`, `endDate` (`YYYY-MM-DD`), `schemeId` (optional).
**200:** statement for the customer, same shape as 4.29.
**404:** `Customer not found or not assigned to you.`

### 5.8 Transaction detail
`GET /api/agent/transactions/:id`
**200:** `{ "transaction": { "_id", "customerId", "customer", "shopName", "accountNo", ... } }`
**404:** `Transaction not found or not authorized for this agent.`

### 5.9 Record a transaction (deposit or withdrawal)
`POST /api/agent/transact`
**Body:**
```json
{
  "customerId": "6650b7...",
  "schemeId": "6650a1...",
  "amount": 500,
  "type": "D",
  "mode": "C",
  "transactTime": "2026-12-09T10:30:00+05:30",
  "clientTxId": "agent-device-7f3a-000123"
}
```
| Field | Required | Values |
| :--- | :---: | :--- |
| `customerId` | yes | Customer ObjectId. |
| `schemeId` | no | Scheme ObjectId. Must be one of the customer's enrolled schemes. |
| `amount` | yes | Positive number. |
| `type` | no | `D` (deposit, default) or `W` (withdrawal). |
| `mode` | no | `C` (cash, default) or `T` (transfer). |
| `transactTime` (or `transactionTime`, `time`) | no | ISO date. Must not be in the future and at most 1 day in the past. Must not fall in a confirmed handover period. |
| `clientTxId` | no | Client-generated ID for idempotency. Same value and same payload returns the original transaction. |

**201:**
```json
{
  "message": "Transaction successfully processed and recorded.",
  "transaction": {
    "_id": "...",
    "receiptNo": "REC-998234",
    "statusCode": "P",
    "type": "D",
    "amount": 500,
    "openingBalance": 1000,
    "newBalance": 1500,
    "collectDate": "2026-12-09T05:00:00.000Z",
    "customer": { },
    "scheme": { }
  }
}
```
**200:** same transaction was already recorded (replay of `clientTxId`). Response has `"idempotent": true`.
**400:**
* `Valid customer ID is required.`, `Valid scheme ID is required.`, `Transaction type must be D (Deposit) or W (Withdrawal).`, `Transaction mode must be C (Cash) or T (Transfer).`, `Valid positive amount is required.`
* `Transaction date cannot be in the future.`, `Transactions can only be backdated up to 1 day.`
* `Transaction date falls within an already confirmed handover period.`
* `Selected scheme does not exist or is inactive.`
* `Customer is not enrolled in scheme '<name>'.`
* `Withdrawals are not permitted for scheme '<name>' (Deposit Only).`
* `Invalid client transaction ID.`
**403:** not returned for limits or licence status. See Section 9.
**404:** `Customer not found or not assigned to you.`
**409:** `clientTxId` reused with different data.
**Customer status errors (400):**
* Enrollment pending: `Customer "<name>" enrollment is pending bank approval. Transactions are enabled once approved by the bank.`
* Deactivated: `Customer "<name>" is currently deactivated. Please contact the branch to reactivate account.`
* Rejected: `Customer "<name>" enrollment was rejected by the bank.`

### 5.10 Onboard customer
`POST /api/agent/customers`
**Body:**
```json
{
  "name": "Sri Traders",
  "accountNo": "CUST-1054",
  "routeId": "6650c9...",
  "phone": "9876543210",
  "email": "shop@example.com",
  "emailVerificationToken": "<token>",
  "shopName": "Sri Traders",
  "address": "Shop 4, Market Road",
  "category": "Vendor",
  "schemeIds": ["6650a1...", "6650a2..."],
  "schemeTargets": { "6650a1...": 15000 },
  "latitude": 12.9716,
  "longitude": 77.5946,
  "customerPhotoUrl": "customer_photo/<uuid>.jpg",
  "shopPhotoUrl": "customer_photo/<uuid>.png",
  "initialDeposit": 0,
  "monthlyTarget": 15000
}
```
Required: `name`, `accountNo`, `phone`, `shopName`, `address`, `category`. At least one scheme is required (`schemeId` or `schemeIds`, or `schemes`). A monthly target is required for every selected scheme. Photos are keys returned by `POST /api/uploads`.

**201:**
```json
{
  "message": "Customer successfully onboarded. Pending bank approval before transactions.",
  "customer": { "_id", "name", "shopName", "phone", "..." }
}
```
The customer starts in `PENDING_ENROLLMENT`. The bank approves it (4.24) before transactions are allowed.
**400:** `Customer full name is required.`, `Valid contact phone number is required.`, `Business or trade name is required.`, `Customer address cannot be null or empty.`, `Email must be a string.`, `Please enter a valid email address.`, `Valid GPS latitude is required.`, `Valid GPS longitude is required.`, `Customer category is required.`, `Photos must be uploaded images.`, `Account number is required: 1-20 letters, digits or hyphens.`, `Invalid route selected.`, `Selected route was not found.`, `At least one scheme is required.`, `A valid monthly target is required for every selected scheme.`
**409:** `This account number is already used by another customer.`

### 5.11 Request transaction cancellation
`POST /api/agent/transactions/:id/cancel-request`
**Body:** `{ "reason": "Entered twice" }`. `reason` is required.
Marks the transaction as pending cancellation. The bank decides (4.18 or 4.19).
**200:**
```json
{
  "message": "Cancellation requested for Receipt #REC-998234. Awaiting bank authorization.",
  "transaction": { "_id", "receiptNo", "status": "Pending Cancellation", "statusCode": "P" }
}
```
**400:** invalid ID, missing reason, `This transaction has already been cancelled.`, `Cancellation request is already pending review.`, `Transactions included in a handover cannot be requested for cancellation.`
**404:** `Transaction not found or not authorized for this agent.`

### 5.12 Withdraw cancellation request
`POST /api/agent/transactions/:id/withdraw-cancel`
**Body:** none.
**200:**
```json
{
  "message": "Cancellation request for Receipt #REC-998234 has been cancelled/withdrawn.",
  "transaction": { "_id", "receiptNo", "status": "Completed", "statusCode": "A" }
}
```
**400:** `This transaction does not have an active pending cancellation request.` or invalid ID.
**404:** not found or not authorized.

### 5.13 Handover summary
`GET /api/agent/handover/summary?fromDate=YYYY-MM-DD&toDate=YYYY-MM-DD`
**Query:** `fromDate`, `toDate` (both required).
**200:**
```json
{
  "fromDate": "2026-12-01",
  "toDate": "2026-12-08",
  "lastHandoverDate": "2026-11-30T23:59:59.999Z",
  "agentName": "...",
  "agentCode": "...",
  "bankName": "...",
  "...": "collected and payout totals by mode, cash in hand, daily breakdown"
}
```
**400:** dates missing, wrong format, or `Invalid date range.`

### 5.14 Confirm handover
`POST /api/agent/handover/confirm`
**Body:** `{ "fromDate": "2026-12-01", "toDate": "2026-12-08" }`
Creates an immutable handover record. Confirming the same `toDate` again returns the existing record.
**200:**
```json
{
  "message": "Handover confirmed.",
  "lastHandoverDate": "2026-12-08T23:59:59.999Z",
  "handover": { }
}
```
`message` is `Handover already confirmed.` for a repeat.
**400:**
* `Valid fromDate and toDate (YYYY-MM-DD) are required.`, `Invalid date range.`
* `Handover cannot be requested while <n> transaction(s) are pending cancellation approval from the bank.`
* `This date range overlaps an existing handover.`

---

## 6. Email OTP (`/api/otp`)

Rate limit: 30 requests per 15 minutes per IP. Requires a signed-in `Superadmin`, `Bank`, or `Agent`.

### 6.1 Send email OTP
`POST /api/otp/email/send`
**Body:** `{ "email": "new@example.com", "purpose": "customer_onboard" }`
**Purposes:** `customer_onboard`, `customer_email_change`, `bank_onboard`, `agent_onboard`, `user_email_change`, `password_reset`.
**200:** message, plus `expiresInSeconds` and `cooldownSeconds`. The code is sent by email and stored only as a hash.
**400:** invalid email, or `Invalid OTP verification purpose.`
**429:** resend cooldown active or too many requests.

### 6.2 Verify email OTP
`POST /api/otp/email/verify`
**Body:** `{ "email": "new@example.com", "purpose": "customer_onboard", "code": "123456" }`
**200:** `{ "emailVerificationToken": "..." }`. Pass this token as `emailVerificationToken` when creating or updating a customer, or updating a profile.
**400:** `Enter the 6-digit verification code.`, `OTP expired or not found. Please request a new code.`, or a wrong code. Too many wrong attempts lock the code.

---

## 7. Uploads (`/api/uploads`)

### 7.1 Upload photo
`POST /api/uploads`
**Auth:** `Bank` or `Agent`.
**Content type:** `multipart/form-data`.
**Fields:**
* `file` (required): one image.
* `purpose` (required): `agent_photo`, `agent_id`, `customer_photo`, or `shop_photo`.

**Limits:** 2 MB. One file. Types: JPEG, PNG, GIF, WEBP. The actual bytes are checked, so renamed non-images are rejected.

**201:** `{ "key": "customer_photo/<uuid>.jpg" }`. Store the key and send it in the matching field of a create or update request. The image is stored in S3. Read URLs are presigned and expire after one hour.

**400:**
* `Image must be 2 MB or smaller`
* `Only image files (JPEG, PNG, GIF, WEBP) are allowed`
* `Invalid upload purpose`
* `Image file is required`
* `File is not a supported image`

---

## 8. Audit logging

The system records changes to the `audit_logs` collection. Controllers write the entry for each create, update, approval, status change, and cancellation. Entries include the bank, the collection, the changed field, previous and new values, and the user who made the change. Clients cannot write or delete audit entries.

Read access:
* Super Admin: `GET /api/admin/audit-logs`
* Bank Admin: `GET /api/bank/audit-events`

---

## 9. Business rules that do not return an error

These rules affect data and display but do not block requests:

* **Cash-holding limit.** An agent who holds more cash than `cash_holding_limit`, or holds it longer than `cash_holding_days`, is flagged on the dashboard and agent list. Transactions are still accepted.
* **Bank license and compliance status.** `license_expiry` and `compliance_status.account_status` are used to compute the status shown in the API responses. They do not block sign-in or other requests. A bank whose license has expired continues to work until its status is changed manually.
* **Suspended users.** A user with `is_active: false` cannot sign in. This is the only suspension that blocks access.

---

## 10. Change log

| Version | Change |
| :--- | :--- |
| 1.0 | Initial draft with `/api/v1`, `/developer/*`, `/bank/transactions/:id/cancel` (PUT), and a 403 cash-limit lockout. Did not match the code. |
| 2.0 | Rewritten to match the code: `/api` prefix (no version), all 66 endpoints, cookie-based auth, real request and response shapes, and the actual rules for cash limits and licence status. |
