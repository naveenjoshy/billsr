# Product Requirements Document (PRD) v7.0

## Billsr: Daily Collection Management System

## 1. Executive Summary

Billsr is a daily collection management platform for banks, co-operative credit societies, and micro-finance institutions. It automates field collections (daily deposit and recurring savings schemes) for three groups: the platform developer (Super Admin), each participating bank (Bank Admin), and the field collection agents who work for them. Customers (shop owners and vendors) are enrolled in schemes and make deposits and withdrawals through agents.

Version 7.0 aligns this document with the current build:
- The database is MongoDB (Mongoose). The SQL-style tables and JSON schema from v6.0 have been removed. The source of truth is `docs/schema.dbml`.
- Agent cash-in-hand is governed by a holding limit and a holding period. Breaches are flagged, but collections are still accepted.
- Agent cash settlement is handled through formal handovers that the bank verifies.
- Customer changes and agent profile changes go through approval workflows.
- Transactions can be cancelled through a request, review, and approval process.
- Every state change is written to a central audit log.

## 2. Stakeholders & System Modules

* **Module 1: Super Admin (Developer).** Onboards banks, provisions Bank Admin accounts, tracks each bank's license expiry, grants renewal extensions and grace periods, and suspends or reactivates banks. Oversees system-wide audit events and security logs.
* **Module 2: Bank Admin.** Manages agents, schemes, and customers. Sets cash-holding limits, approves customer and agent changes, reviews transaction cancellations, verifies agent handovers, and views dashboards and monthly reports. The bank's license expiry and compliance status are shown on the dashboards.
* **Module 3: Collection Agent (Field User).** Uses the mobile-friendly agent portal to onboard customers (KYC: ID type, ID number, photos, location), record deposits and withdrawals, request cancellations, manage routes, confirm cash handovers, and print thermal receipts. Bound by a cash-in-hand limit and a holding period.
* **Module 4: Customer (End User).** Shop owners or vendors enrolled in one or more schemes. Each enrollment defines an opening amount, a monthly target, and a remittance periodicity. Identified on site with a QR pass, photo, and geo-location. Receives e-receipts and statements.

## 3. Core Functional Requirements

### 3.1 Authentication & Access Control

* **Role-based access.** Three roles: `Superadmin`, `Bank`, `Agent`. All roles sign in on one login screen with email and password.
* **Sessions.** Login issues a short-lived access token and an httpOnly refresh cookie. Sessions are stored server-side and expire after 10 minutes of inactivity. An open page renews its session; it signs itself out after 10 minutes without use (8 hours for agents, who work where the signal drops).
* **Brute-force protection.** Login attempts are rate-limited in memory with periodic cleanup of expired entries.
* **First login and resets.** Newly provisioned agents must set a password on first login (`password_reset_flag`). Password reset uses an email OTP.
* **Account suspension.** `users.is_active` is the source of truth for whether a user can sign in. Suspending an agent sets this flag and records a reason. Suspending a bank changes its compliance status and does not by itself block sign-in (see 3.2).
* **Email verification.** Users and customers can verify their email address with a one-time code. OTP purposes: customer onboarding, customer email change, bank onboarding, agent onboarding, user email change, password reset. Codes are stored as hashes, expire, have a retry limit, and have a resend cooldown.

### 3.2 Bank Compliance & License Tracking

* Each bank has a license expiry date and a compliance status: `Active`, `Grace`, or `Suspended`.
* A `Grace` status requires a grace period end date. Grace end dates must be in the future and are only allowed when the status is `Grace`.
* The Super Admin can extend a license by a number of days. Extending a suspended bank restores it to `Active` and clears any grace period.
* The Super Admin can suspend or reactivate a bank. Suspension sets the compliance status; it does not currently block the bank's users.
* The dashboards show each bank's days left on its license and its current compliance status.
* Renewal reminders are tracked with `last_renewal_reminder_sent`.

### 3.3 Agent Management

* Bank Admins onboard agents with personal details, address, phone, ID type and number, and photos. Photos are uploaded to object storage through presigned URLs.
* Each agent has a **cash holding limit** (maximum cash held) and a **holding period** in days. The limit and holding period must be set on onboarding and can be changed later with a reason.
* **Cash-holding breach.** An agent is flagged when held cash exceeds the limit, or when cash is held longer than the holding period. Both the bank and the agent see the alert. **Collections are still accepted.** A breach is a warning, not a block.
* **Profile updates.** Agent profile changes (name, email, phone, address, ID type, ID number) are submitted as pending updates and must be approved or rejected by the bank.
* **Suspension.** A bank can suspend or reactivate an agent, with a reason.
* **Customer reallocation.** Customers can be moved from one agent to another, individually or in bulk.

### 3.4 Customer Onboarding & Approval

* Agents enroll customers with name, type, address, phone, email, shop name, photos, location (GeoJSON point), and an account number.
* **Account numbers.** Each account number is 1 to 20 letters, digits, or hyphens, and must be unique within a bank.
* **Enrollment approval.** New customers start as `PENDING_ENROLLMENT`. The bank approves or rejects them.
* **Update approval.** Changes to an approved customer are stored as a pending update (`PENDING_UPDATE`) until the bank approves or rejects them.
* **Status codes.** `A` Active, `P` Pending approval, `I` Inactive or deactivated, `R` Rejected.
* **Location.** Customer location is stored as a GeoJSON point with a spatial index, for map-based search.

### 3.5 Schemes & Enrollment

* Banks define schemes (for example, Daily Pigmy, Recurring Deposits) with a name, description, default monthly target, status (`A` Active, `S` Suspended), and permitted operation (`A` or `S`).
* **Monthly reset.** A scheme can be set to reset its opening balance to zero on the first day of each month. This is used for schemes that run on a monthly cycle.
* **Receipt layout.** Each scheme defines its own thermal receipt fields (name, data type, mandatory flag, print order).
* **Enrollment.** A customer is enrolled in a scheme with an opening amount, an optional monthly target, a status (`A` Active, `I` Inactive, `C` Closed), and a remittance periodicity (`D` Daily, `W` Weekly, `A`, `M` Monthly, `N`). A customer cannot be enrolled in the same scheme twice.

### 3.6 Transactions & Ledger

* **Recording.** Agents record deposits (`D`) and withdrawals (`W`) in cash (`C`) or by transfer (`T`). Each receipt has a unique receipt number.
* **Balance snapshot.** Each transaction stores the opening balance and new balance for its customer and scheme. A withdrawal cannot take the balance below zero.
* **Idempotency.** Each agent can send a client transaction ID. A repeated submission with the same ID is not recorded twice.
* **Concurrency.** Balance changes for a customer and scheme are serialized with a distributed lock, so concurrent requests cannot both read the same balance.
* **Cancellation.**
  * An agent can request cancellation with a reason.
  * The bank approves or rejects the request. An agent can withdraw a request.
  * Approving a cancellation recalculates all later balances for that customer and scheme.
  * A transaction that is already included in a confirmed handover cannot be cancelled.
  * A pending cancellation blocks the agent's handover until the bank decides.
* **Ledger and reports.** Agents and banks can view transactions, a customer's transaction history, and a ledger. Banks can generate customer statements and a monthly consolidated report, printable on A3 paper.

### 3.7 Cash Handover

* An agent confirms a cash handover for a date window. The system calculates collected cash and transfers, payouts, cash in hand, and transaction count for that window.
* A confirmed handover is an immutable record. Confirming the same window again returns the existing record.
* The bank verifies each handover and can add a comment (up to 500 characters).
* Transactions dated inside a confirmed handover window cannot be added or changed.
* The agent's last handover date is stored on the agent record.
* Handover receipts can be printed.

### 3.8 Audit & Monitoring

* Every create, update, status change, and approval writes an entry to the central audit log. Each entry records the bank, the collection, the changed field, the previous and new values, the time, and the user responsible.
* Audit entries are available to Super Admins for all banks and to Bank Admins for their own bank.
* Dashboards show pending customer approvals, pending cancellations, today's volume, cancelled volume, and agents over their holding limits.

### 3.9 Notifications & Receipts

* Transactions can be shared with a customer as an SMS message or e-receipt. Customer QR pass details can also be shared.
* Customer statements are available as messages.
* Email is sent through a configured SMTP mailer for OTPs and onboarding confirmations.
* Thermal receipts, ledger slips, handover reports, and customer statement slips are generated for Bluetooth thermal printers.

## 4. Database Design

The database is MongoDB, accessed through Mongoose 9. The full schema, with fields, types, indexes, and references, is in [schema.dbml](schema.dbml). Paste that file into dbdiagram.io to view the diagram.

### 4.1 Collections

| Collection | Purpose |
| :--- | :--- |
| `users` | Login accounts for all roles. Holds `is_active` (suspension flag). |
| `sessions` | Server-side login sessions with inactivity expiry (TTL). |
| `banks` | Bank profile, license expiry, and compliance status. |
| `agents` | Agent profile, KYC details, cash-holding limit and period, pending profile updates, last handover date. |
| `schemes` | Bank-defined schemes, with receipt layout fields embedded. |
| `customers` | Customer profile, location, approval status, pending updates. |
| `customer_schemes` | Customer enrollment in a scheme (opening amount, target, periodicity). |
| `routes` | Ordered customer lists defined by an agent for collection rounds. |
| `transactions` | Deposits and withdrawals with balance snapshots, cancellation info, and handover link. |
| `handovers` | Immutable cash handover snapshots, with bank verification. |
| `audit_logs` | Central audit trail of all changes. |
| `otp_challenges` | Hashed one-time codes with expiry (TTL), attempt count, and purpose. |
| `tx_locks` | Short-lived distributed locks that serialize balance changes (TTL). |

### 4.2 Key Relationships

* A bank has many agents, schemes, customers, and transactions.
* A user has at most one bank or agent profile.
* An agent has many customers, routes, transactions, and handovers.
* A customer has many scheme enrollments. Each enrollment is unique per customer and scheme.
* A transaction belongs to one customer, one scheme, and one agent. It may link to one handover.
* A route holds an ordered list of customer IDs.

### 4.3 Retired Items

* **`Agent.status`** is deprecated. `users.is_active` is the source of truth for suspension. The field is to be dropped after the data migration.
* The v6.0 SQL-style table definitions and JSON schema are removed. They used different names (for example, `customer`, `transact`, `customerscheme`) and did not match the code.

## 5. Non-Functional Requirements

* **Stack.** Backend: Node.js (ES modules), Express 5, Mongoose 9. Frontend: React 19 with Vite. Storage: MongoDB Atlas or a local MongoDB instance.
* **Security.** Passwords are hashed with bcrypt. Tokens are JWTs; the refresh token is an httpOnly, SameSite=strict cookie. Request bodies are validated and sanitized. Login is rate-limited.
* **Data integrity.** Money fields use decimal types. Balances are serialized with a lock. Handovers and receipt numbers are unique.
* **Compliance.** License expiry and compliance status are tracked and displayed. They do not currently block bank or agent requests; enforcement is a planned change. Changes are audited.
* **Offline printing.** Receipts and reports are generated for Bluetooth thermal printers and standard A4/A3 printers.

## 6. Change Log

| Version | Change |
| :--- | :--- |
| 6.0 | Original SQL-style design: `tbl_mt_*` tables and JSON schema. |
| 7.0 | Rebased on the MongoDB schema. Added cash-holding limits and breach alerts, handovers, approval workflows for customers and agents, cancellation workflow, OTP and session security, customer location, route management, and monthly reports. Removed stale SQL tables and JSON schema. |
