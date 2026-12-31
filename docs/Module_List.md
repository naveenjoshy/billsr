# Module List: Billsr Daily Collection Management System

This list describes the modules each user type can use, based on the current web screens, Android app, and backend endpoints. Endpoints are in [openapi.json](../backend/docs/openapi.json). Web screens are in `frontend/src/pages/` and `frontend/src/components/`; the native Android agent app is in `AndroidApp/`.

## Overview

| User type | Stored role | How they sign in | Main screens |
| :--- | :--- | :--- | :--- |
| Super Admin (platform developer) | `Superadmin` | Email or user ID and password | `SuperAdminHomePage` |
| Bank Admin | `Bank` | Email or user ID and password | `BankHomePage` and the bank pages below |
| Collection Agent | `Agent` | Email or user ID and password, or biometric fingerprint on an approved Android phone | `AndroidApp` (`Home`, `Customers`, `Transact`, `RoutesLedger`, `Handover`, `Onboard`, `Profile`); web `AgentHomePage` |
| Customer | None (`Customer` record) | Email + 6-digit OTP at `/customer` | `CustomerPortalPage` |

**Shared modules** (staff roles) are listed in Section 5.

**Customers do not have staff `User` accounts.** Once a customer's email is OTP-verified and their enrollment is approved by the bank, they can sign in to the Customer Portal (`/customer`) to view their accounts and statements.

---

## 1. Super Admin Modules

The Super Admin is the platform developer. The role has global scope across all banks.

### SA-1. Bank Management
**Purpose:** onboard and control participating banks.
**Screen:** Super Admin home, "Banks" view (`admin-nav-item`).
**Features:**
* The server emails a renewal reminder automatically at 15, 7 and 1 days before expiry.
* List all banks with status filters: All, Active, On Grace, Suspended, with counts.
* Onboard a new bank: name, address, phone, CEO, designation, licence expiry, initial account status, grace period end, and the Bank Admin login (user ID, email, temporary password).
* View each bank's agent count, licence expiry, days left, and compliance status.
* Extend a bank's licence by days or to a custom date. A justification is required.
* Send a licence renewal reminder email to a bank.
* Suspend or reactivate a bank. A justification is required.

**Endpoints:** `GET /api/admin/banks`, `POST /api/admin/banks`, `POST /api/admin/banks/:id/extend`, `POST /api/admin/banks/:id/renewal-reminder`, `POST /api/admin/banks/:id/suspension`.

**Access rule:** a suspended bank, or an expired licence with no current grace period, blocks the bank and its agents.

### SA-2. Agent and Customer Directory (cross-bank)
**Purpose:** view agents and customers across all banks.
**Endpoints:** `GET /api/admin/agents`, `GET /api/admin/customers` (filter by `bankId`).

### SA-3. Security and Audit Logs
**Purpose:** monitor changes and security events across the system.
**Screen:** Super Admin home, "Security" view (`#security`). Uses `GlobalSecurityLogs` and `AuditEventLog` components.
**Features:**
* Filter audit events by bank, agent, customer, date range, event type, and free-text search.
* Review previous and new values for each change, with the user who made it.

**Endpoints:** `GET /api/admin/audit-logs`.

### SA-4. Record Status
**Purpose:** inspect and override the status of individual records across banks (including inactive or cancelled ones).
**Screen:** Super Admin home, "Records" view (`#records`). Uses `AdminRecordStatus` component.
**Features:**
* Search and list up to 100 recent records by kind: receipts (`A`, `P`, `C`), customers (`A`, `I`), agents (`Active`, `Suspended`), and handovers (`Verified`, `Pending`).
* Filter by status and date range.
* Update a record's status directly (e.g., activate/deactivate, verify/unverify, or change receipt status).

**Endpoints:** `GET /api/admin/records`, `PATCH /api/admin/records/:kind/:id/status`.

---

## 2. Bank Admin Modules

The Bank Admin manages one bank. Every screen is limited to that bank's records. Navigation is grouped as "Daily Operations" and "Governance".

### BA-1. Dashboard
**Purpose:** daily overview of the bank's collections and risks.
**Screen:** Bank home (`BankHomePage`), "Dashboard" view.
**Features:**
* Bank name, designation, licence expiry, days left, and compliance status.
* Today's collection totals, pending cancellations, pending customer approvals, and agents over their cash-holding limits.
* Live Socket.IO updates and debounced refresh for transactions, pending counts, and handover alerts (`BankShell`, `BankHomePage`).
* Date selection for the day shown.

**Endpoints:** `GET /api/bank/dashboard`, `GET /api/bank/customers/pending-approvals-count`, `GET /api/bank/cancellations/pending-count`.

### BA-2. Agent Management
**Purpose:** onboard and maintain field agents.
**Screen:** `BankAgentManagementPage` ("Agent Management" view).
**Features:**
* List agents with status (verified or pending password reset, active or suspended), cash in field, holding limit, holding days, and daily target.
* Summary counts: total agents, verified agents, cash in field, daily target.
* Add an agent: name, phone, email, address, ID type and number, ID and agent photos (uploaded to S3), cash-holding limit, and holding days. A temporary password is created for first login.
* Edit agent details.
* Change an agent's cash-holding limit and holding days, with a reason logged in the audit trail.
* Approve or reject an agent's profile change request.
* Suspend or reactivate an agent. A reason is required.
* Approve, reject, or remove an agent's registered Android phone using its device code.
* View an agent's customers.
* Reallocate all or selected customers from one agent to another.

**Endpoints:** `GET /api/bank/agents`, `POST /api/bank/agents`, `PUT /api/bank/agents/:id`, `PUT /api/bank/agents/:id/limit`, `POST /api/bank/agents/:id/approve-update`, `POST /api/bank/agents/:id/reject-update`, `PUT /api/bank/agents/:id/status`, `POST /api/bank/agents/:id/suspension`, `POST /api/bank/agents/:id/device`, `GET /api/bank/agents/:id/customers`, `POST /api/bank/agents/reallocate-customers`, `POST /api/uploads`.

### BA-3. Customer Management
**Purpose:** approve, maintain, and control customer records.
**Screen:** `BankCustomersPage` ("Customer Management" view, with a pending-approval badge).
**Features:**
* Search and filter customers by status (Active, Pending, Inactive, Rejected), approval state (Pending enrollment, Pending update, Approved, Rejected), and agent.
* Counts: total, active, pending enrollment, pending update.
* Approve or reject a new customer enrollment. A reason is recorded on rejection.
* Approve or reject a customer's pending profile update.
* Edit a customer's details: account number (unique), category, name, shop name, phone, email, address, schemes and targets, location, and photos.
* Activate or deactivate a customer. A reason is required to deactivate.
* Reallocate a single customer to another agent.
* View a customer's transaction statement for a date range or preset range, filtered by scheme.

**Endpoints:** `GET /api/bank/customers`, `GET /api/bank/customers/pending-approvals-count`, `PUT /api/bank/customers/:id`, `PUT /api/bank/customers/:id/status`, `POST /api/bank/customers/:id/approve-enrollment`, `POST /api/bank/customers/:id/reject-enrollment`, `POST /api/bank/customers/:id/approve-update`, `POST /api/bank/customers/:id/reject-update`, `PUT /api/bank/customers/:id/reallocate`, `GET /api/bank/customers/:id/transactions`.

### BA-4. Transactions and Ledger
**Purpose:** review all transactions and act on cancellation requests.
**Screen:** `BankTransactionLedgerPage` ("Transactions" view, with a pending-cancellation badge).
**Features:**
* Paged transaction list with search and filters: status (Pending, Approved, Cancelled), type (Deposit or Withdrawal), mode (Cash or Transfer), scheme, agent, and date range.
* Approve a pending transaction (with optimistic UI update and rollback on error).
* Approve a cancellation request (with optimistic UI update). The transaction is cancelled and later balances are recalculated.
* Reject a cancellation request (with optimistic UI update). The transaction stays in effect.
* Monthly consolidated report for a chosen month, optionally filtered by agent or scheme, printable on A3 paper.

**Endpoints:** `GET /api/bank/transactions`, `GET /api/bank/transactions/monthly-report`, `POST /api/bank/transactions/:id/cancel`, `POST /api/bank/transactions/:id/reject-cancellation`, `GET /api/bank/cancellations/pending-count`.

### BA-5. Cash Handovers
**Purpose:** verify agents' cash handovers.
**Screen:** `BankHandoverSummaryPage` ("Cash Handovers" view).
**Features:**
* List handovers by agent and window: collected cash and transfers, payouts, cash in hand, transaction count.
* Verify a handover with an optional comment (up to 500 characters, with optimistic UI update and live Socket.IO notification to the agent). A verified handover is marked as bank-verified with the verifier and time.

**Endpoints:** `POST /api/bank/handovers/:id/verify`. Handover data is also read through the agent handover endpoints (Section 3, AG-6).

### BA-6. Schemes and Receipts
**Purpose:** define collection schemes and their receipt layouts.
**Screen:** `BankSchemesReceiptsPage` ("Schemes & Receipts" view).
**Features:**
* List schemes with status and permitted operation.
* Create a scheme: name, description, status (Active or Suspended), permitted operation (Allowed or Suspended), monthly opening reset flag, and receipt layout fields (name, data type, mandatory flag, print order).
* Edit a scheme.
* Delete a scheme. Deletion is blocked when customers or transactions use it; the message suggests suspending it instead.

**Endpoints:** `GET /api/bank/schemes`, `POST /api/bank/schemes`, `PUT /api/bank/schemes/:id`, `DELETE /api/bank/schemes/:id`.

### BA-7. Audit Events
**Purpose:** review changes made within the bank.
**Screen:** `AuditEventLog` component, used from the bank pages.
**Features:** list events for the bank, filter by date range and type.

**Endpoints:** `GET /api/bank/audit-events`.

### BA-8. Reports and Statements
**Purpose:** print statements and consolidated reports.
**Screens:** statement slips and reports on the customer and transaction pages.
**Features:**
* Customer statement for a date range (thermal slip layout).
* Monthly consolidated report (A3 layout).

**Endpoints:** `GET /api/bank/customers/:id/transactions`, `GET /api/bank/transactions/monthly-report`.

### BA-9. Governance
**Screen:** `BankGovernancePage` ("Compliance & Params" and "Settings & License" views).
**Features:**
* **Compliance & Params:** set the default cash holding limit and holding days that fill the Add Agent form. Existing agents keep their own values. Changes are audited.
* **Settings & License:** licence status, expiry, days left, grace period and bank details (read only).

**Endpoints:** `GET /api/bank/settings`, `PUT /api/bank/agent-defaults`.

---

## 3. Collection Agent Modules

The agent works in the field using the native Android app (`AndroidApp/`, Kotlin + Jetpack Compose). The app signs agents in only from a bank-approved Android phone. For now the website also accepts an agent's password. Web agent screens also exist in `frontend/src/pages/Agent*.jsx`. Only the agent's own customers, routes, and transactions are visible.

### AG-1. Home
**Purpose:** start-of-day and at-a-glance status.
**Screen:** `AgentHomePage`, "home" tab, and `AgentHeader` / `AgentBottomNav`.
**Features:**
* Agent profile: name, user ID, phone, photo, bank name.
* Today's totals and cash held against the holding limit and holding days. An alert shows when the agent is over either limit. Collections continue to be accepted.
* Quick actions to record a transaction, onboard a customer, open routes, the ledger, and customers.

**Endpoints:** `GET /api/agent/home`.

### AG-2. Customers
**Purpose:** find customers and manage their details.
**Screen:** `AgentCustomersPage` ("customers" tab).
**Features:**
* Search and list assigned customers with their enrolled schemes, approval state, and today's collection status.
* Open a customer to see details and submit an update. Updates are reviewed by the bank (AG-7 and BA-3).
* Customer QR pass card and share message (`CustomerQrPassCard`, `buildQrPassShareMessage`).
* View a customer's transaction statement by date range or preset.
* Email change needs OTP verification (see Section 4, SH-5).

**Endpoints:** `GET /api/agent/customers`, `PUT /api/agent/customers/:id`, `GET /api/agent/customers/:id/transactions`.

### AG-3. Customer Onboarding
**Purpose:** register a new customer.
**Screen:** `AgentCustomerOnboardingPage` ("onboard" tab).
**Features:**
* Capture name, account number, phone, email (optionally OTP-verified), shop name, address, category, GPS location, customer and shop photos, and route.
* Select one or more schemes, each with a monthly target, and an optional initial deposit.
* The customer starts as pending bank approval. Transactions are blocked until the bank approves.

**Endpoints:** `POST /api/agent/customers`, `POST /api/uploads`, `POST /api/otp/email/send`, `POST /api/otp/email/verify`.

### AG-4. Transactions
**Purpose:** record a deposit or withdrawal in the field.
**Screen:** `AgentTransactionPage` ("transact" tab) and `AgentTransactionConfirmationPage`.
**Features:**
* Pick a customer and scheme. Enter amount, type (Deposit or Withdrawal), and mode (Cash or Transfer).
* Optional backdating by up to 7 days, and a client transaction ID so a retry cannot post twice. After a bank block lifts, older collections from the blocked period are accepted for 7 days.
* Confirmation page shows the receipt with opening and new balances.
* Print the thermal receipt (`ThermalReceiptSlip`) and send an e-receipt or SMS (`buildTransactionEReceiptMessage`, `buildTransactionSmsMessage`).
* Request cancellation of a transaction with a reason, or withdraw the request.

**Endpoints:** `POST /api/agent/transact`, `GET /api/agent/transactions/:id`, `POST /api/agent/transactions/:id/cancel-request`, `POST /api/agent/transactions/:id/withdraw-cancel`.

**Rule:** a withdrawal is blocked when the scheme is deposit-only, and when the customer is not enrolled in the chosen scheme. A customer still pending approval or deactivated cannot transact.

### AG-5. Routes
**Purpose:** group customers into collection rounds.
**Screen:** `AgentCollectionRoutePage` ("routes" tab).
**Features:**
* Create a named route with a description.
* Set the ordered customer list for a route. The order is the collection order and is saved on the server.

**Endpoints:** `POST /api/agent/routes`, `PUT /api/agent/routes/:id/customers`.

### AG-6. Ledger and Handover
**Purpose:** view the day's ledger and settle cash with the bank.
**Screens:** `AgentLedgerPage` ("ledger" tab), `AgentHandoverPage` ("handover" tab), `ThermalLedgerSlip`, `ThermalHandoverReport`.
**Features:**
* Ledger for a chosen date: transactions, totals by type and mode, and a printable ledger slip.
* Handover summary for a date window: collected and payout totals, cash in hand, daily breakdown, last handover date.
* Confirm a handover for a window. A confirmed handover is final. Confirming the same window again returns the existing record.
* Blocked while cancellation requests are pending the bank's decision.
* Printable handover report.

**Endpoints:** `GET /api/agent/ledger`, `GET /api/agent/handover/summary`, `POST /api/agent/handover/confirm`.

### AG-7. Profile Updates
**Purpose:** change the agent's own details.
**Screen:** profile edit in the Android app (`Profile.kt`) and web (`updateProfile` flow, see SH-4).
**Features:** changes to name, email, phone, address, ID type, and ID number go to the bank for approval.
**Endpoints:** `PATCH /api/auth/profile`. Bank approval is in BA-2.

### AG-8. Device Approval, Biometric Sign-In & Offline Mode
**Purpose:** secure field sign-in and uninterrupted collections without network connectivity.
**Screens:** `Auth.kt`, `BiometricLogin.kt`, `Store.kt` in `AndroidApp/` (plus `offlineCollections.js` in `frontend/src/utils/`).
**Features:**
* **Phone approval:** first sign-in generates a device code that the Bank Admin must approve in BA-2 before the agent can use the app.
* **Biometric sign-in:** after a password login, the agent can enrol the phone for fingerprint sign-in; the server issues a device token stored encrypted via Android Keystore (expires after 30 days of inactivity, password change, or suspension).
* **Offline collection queue:** collections recorded without network connectivity are saved locally on the phone and uploaded in order when connectivity returns, using `clientTransactionId` to prevent duplicates.

**Endpoints:** `POST /api/auth/device`, `DELETE /api/auth/device`, `POST /api/auth/device/login`.

---

## 4. Customer Portal

### CU-1. Customer Portal
**Purpose:** allow approved customers with a verified email to view their accounts and statements.
**Screen:** `CustomerPortalPage` (`/customer`).
**Features:**
* Sign in with email and a 6-digit OTP (subject to per-email hourly code limits and daily login limits).
* View all approved customer accounts linked to that email across banks, including agent contact details and enrolled scheme balances.
* View and filter transaction statements by preset range (`today`, `week`, `month`, `financialYear`) or `custom` date range.

**Endpoints:** `POST /api/customer/otp/send`, `POST /api/customer/otp/verify`, `POST /api/customer/logout`, `GET /api/customer/me`, `GET /api/customer/accounts/:id/statement`.

---

## 5. Shared Modules (staff roles)

### SH-1. Sign-In
**Screen:** `LoginPage` (web for Super Admin and Bank Admin) and `Auth.kt` (Android app for Agents).
**Features:** sign in with email or user ID and password (or biometric device token for agents). Routes to the role's home screen. Shows a message after too many failed attempts.
**Endpoints:** `POST /api/auth/login`, `POST /api/auth/device/login`, `POST /api/auth/refresh`, `POST /api/auth/logout`, `GET /api/auth/me`.

### SH-2. First Login and Password Change
**Features:** a new user with a temporary password must set their own before using the app. Password rules: 8 to 72 bytes plus strength checks.
**Endpoints:** `POST /api/auth/first-login-password`.

### SH-3. Forgot Password
**Limit:** an agent or bank login can reset its password once in 24 hours.
**Features:** request a one-time code by email, then set a new password. The request response does not reveal whether the email exists.
**Endpoints:** `POST /api/auth/password-reset/send-otp`, `POST /api/auth/password-reset`.

### SH-4. Profile
**Features:** view and edit name, email, phone, address, and ID details. Changes to some fields are sent for bank approval.
**Endpoints:** `GET /api/auth/me`, `PATCH /api/auth/profile`.

### SH-5. Email Verification (OTP)
**Features:** send a 6-digit code to a new email address, then verify it. Used for customer onboarding, customer email change, bank and agent onboarding, user email change, and password reset. Codes expire, have an attempt limit, and have a resend cooldown.
**Endpoints:** `POST /api/otp/email/send`, `POST /api/otp/email/verify`.

### SH-6. Photo Upload
**Features:** upload a single image (JPEG, PNG, GIF, WEBP, up to 10 MB) for an agent photo, agent ID, customer photo, or shop photo. The image is stored in S3.
**Endpoints:** `POST /api/uploads`.

### SH-7. Printing and Messages
**Features:** thermal and A4/A3 printouts for receipts, ledgers, statements, handover reports, and QR pass cards, plus Android system print dialog support in `AndroidApp`. SMS, WhatsApp, and e-receipt message text is built for sharing (including the Customer Portal link). The Android app can also send receipts, ledger, statement and handover slips straight to a paired Bluetooth receipt printer, chosen under Profile.

---

## 6. Module-to-Role Access Matrix

| Module                                    | Super Admin   | Bank Admin    | Agent | Customer |
| :--- | :--- | :--- | :--- | :--- |
| SA-1 Bank Management                      | Yes           | No            | No    | No |
| SA-2 Cross-bank directory                 | Yes           | No            | No    | No |
| SA-3 Security and Audit Logs              | Yes           | No            | No    | No |
| SA-4 Record Status                        | Yes           | No            | No    | No |
| BA-1 Dashboard                            | No            | Yes           | No    | No |
| BA-2 Agent Management                     | No            | Yes           | No    | No |
| BA-3 Customer Management                  | No            | Yes           | No    | No |
| BA-4 Transactions and Ledger              | No            | Yes           | No    | No |
| BA-5 Cash Handovers                       | No            | Yes           | No    | No |
| BA-6 Schemes and Receipts                 | No            | Yes           | No    | No |
| BA-7 Audit Events                         | No            | Yes           | No    | No |
| BA-8 Reports and Statements               | No            | Yes           | No    | No |
| BA-9 Governance                           | No            | Yes           | No    | No |
| AG-1 Home                                 | No            | No            | Yes   | No |
| AG-2 Customers                            | No            | No            | Yes   | No |
| AG-3 Customer Onboarding                  | No            | No            | Yes   | No |
| AG-4 Transactions                         | No            | No            | Yes   | No |
| AG-5 Routes                               | No            | No            | Yes   | No |
| AG-6 Ledger and Handover                  | No            | No            | Yes   | No |
| AG-7 Profile Updates                      | No            | No            | Yes   | No |
| AG-8 Device, Biometric & Offline          | No            | No            | Yes   | No |
| CU-1 Customer Portal                      | No            | No            | No    | Yes |
| SH-1 to SH-7 Shared                       | Yes           | Yes           | Yes   | No |

Note: `GET /api/auth/check-userid` is limited to Super Admin and Bank Admin roles. It checks whether a user ID is free.

---

## 7. Modules Not Yet Built

None of the items previously listed here remain. Bluetooth printing has not yet been tried on a physical printer, and characters outside basic English (for example Malayalam names) print through the Android print dialog instead.
