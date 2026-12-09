# MongoDB Schema Design: Daily Collection Management System (v7.0)

This document describes the current MongoDB (Mongoose 9) schema for Billsr. It matches the models in `backend/models/`. The machine-readable diagram source is [schema.dbml](schema.dbml). Paste that file into dbdiagram.io to view the ER diagram.

**Conventions**
- `_id` is a MongoDB ObjectId unless noted.
- `Decimal128` is used for money. `Number` is a double. `Mixed` / `json` fields hold variable-shape data.
- `audit_trail` is an embedded object recording who created and last changed a record (`created_by`, `modified_by`, and their timestamps).
- Collections that use Mongoose timestamps have `created_at` / `updated_at` (Routes use `createdAt` / `updatedAt`).
- Status codes are single letters unless noted.

---

## 1. Collection Overview

| # | Collection | Purpose |
| :-- | :--- | :--- |
| 1 | `users` | Login accounts for all roles. |
| 2 | `sessions` | Server-side login sessions with inactivity expiry. |
| 3 | `banks` | Bank profile, license expiry, and compliance status. |
| 4 | `agents` | Field agent profile, KYC, cash-holding limits, pending profile changes. |
| 5 | `schemes` | Savings or collection schemes defined by a bank, with receipt layout. |
| 6 | `customers` | Shop owners and vendors served by agents, with location and approval state. |
| 7 | `customer_schemes` | A customer's enrollment in a scheme. |
| 8 | `routes` | An agent's ordered list of customers for a collection round. |
| 9 | `transactions` | Deposits and withdrawals, with balance snapshots and cancellation info. |
| 10 | `handovers` | Immutable record of an agent's cash handover to the bank. |
| 11 | `audit_logs` | Central audit trail of changes across the system. |
| 12 | `otp_challenges` | Hashed one-time codes for email verification and resets. |
| 13 | `tx_locks` | Short-lived distributed locks that serialize balance changes. |

---

## 2. Collections

### 2.1 `users`
Login accounts for every role. Each bank and agent has one linked user.

**Purpose:** authentication, role assignment, and suspension (`is_active`).

| Field | Type | Required | Default | Description |
| :--- | :--- | :---: | :--- | :--- |
| `_id` | ObjectId | yes | | Primary key. |
| `userID` | String | yes | | Unique login identifier (custom alphanumeric code). |
| `name` | String | yes | | Display name. |
| `email` | String | yes | | Unique, lowercased. |
| `email_verified` | Boolean | | `false` | Whether the email has been verified. |
| `email_verified_at` | Date | | `null` | When the email was verified. |
| `password_hash` | String | yes | | bcrypt hash. |
| `role` | String | yes | | `Superadmin`, `Bank`, or `Agent`. |
| `is_active` | Boolean | | `true` | Source of truth for suspension. A `false` value blocks sign-in. |
| `first_login_at` | Date | | `null` | First successful login. |
| `last_login_at` | Date | | `null` | Most recent login. |
| `audit_trail.created_at` | Date | | now | |
| `audit_trail.modified_at` | Date | | now | |

**Indexes:** unique on `userID`; unique on `email`.

---

### 2.2 `sessions`
Server-side login sessions. Used with the access and refresh tokens to track inactivity.

**Purpose:** enforce the 10-minute inactivity timeout and allow server-side logout.

| Field | Type | Required | Default | Description |
| :--- | :--- | :---: | :--- | :--- |
| `_id` | ObjectId | yes | | Primary key. |
| `session_id` | String | yes | | Unique session identifier stored in the token. |
| `user_id` | ObjectId → `users` | yes | | The signed-in user. |
| `last_activity_at` | Date | yes | now | Updated on each authenticated request. |
| `expires_at` | Date | yes | | Hard expiry. Removed by a TTL index. |

**Indexes:** unique on `session_id`; TTL on `expires_at` (expires at that time); index on `user_id`.

---

### 2.3 `banks`
A participating financial institution, created by the Super Admin.

**Purpose:** bank identity, license tracking, and compliance status that gates all bank operations.

| Field | Type | Required | Default | Description |
| :--- | :--- | :---: | :--- | :--- |
| `_id` | ObjectId | yes | | Primary key. |
| `user_id` | ObjectId → `users` | yes | | The Bank Admin login. One bank per user (unique). |
| `bank_name` | String | yes | | Trimmed. |
| `address` | String | yes | | |
| `phone` | String | yes | | |
| `name_ceo` | String | | | Name of the CEO or head. |
| `designation` | String | | | Designation of the contact person. |
| `license_expiry` | Date | yes | | Operational license end date. |
| `compliance_status.account_status` | String | yes | `Active` | `Active`, `Grace`, or `Suspended`. |
| `compliance_status.grace_period_end` | Date | | | End of a grace period. Required when status is `Grace`. |
| `compliance_status.last_renewal_reminder_sent` | Date | | | Last renewal reminder. |
| `audit_trail.*` | | | | Created and modified metadata. |

**Indexes:** unique on `user_id`.

---

### 2.4 `agents`
A field collection agent employed by a bank.

**Purpose:** agent profile, KYC, cash-holding limits, and pending profile changes awaiting bank approval.

| Field | Type | Required | Default | Description |
| :--- | :--- | :---: | :--- | :--- |
| `_id` | ObjectId | yes | | Primary key. |
| `user_id` | ObjectId → `users` | yes | | Login account. One agent per user (unique). |
| `bank_id` | ObjectId → `banks` | yes | | Employing bank. |
| `address` | String | yes | | |
| `phone_no` | String | yes | | |
| `agent_photo_url` | String | | | Photo in object storage. |
| `agent_id_url` | String | | | Uploaded ID document. |
| `agent_id_number` | String | | | ID number. |
| `agent_id_type` | String | | | ID type. |
| `password_reset_flag` | Boolean | | `true` | Forces a password change on next login. |
| `last_password_change_date` | Date | | | |
| `status` | String | | `Active` | **Deprecated.** Use `users.is_active`. Values `Active` / `Suspended`. Drop after migration. |
| `cash_holding_limit` | Decimal128 | yes | | Maximum cash the agent may hold. Exceeding it raises an alert but does not block collections. |
| `cash_holding_days` | Number | yes | | Maximum days cash may be held before an alert. |
| `last_handover_date` | Date | | `null` | End of the most recent confirmed handover window. |
| `pending_update.name` | String | | | Proposed name change. |
| `pending_update.email` | String | | | Proposed email change. |
| `pending_update.phone_no` | String | | | Proposed phone change. |
| `pending_update.address` | String | | | Proposed address change. |
| `pending_update.agent_id_type` | String | | | Proposed ID type change. |
| `pending_update.agent_id_number` | String | | | Proposed ID number change. |
| `pending_update.requested_at` | Date | | | When the change was requested. |
| `audit_trail.*` | | | | Created and modified metadata. |

**Indexes:** unique on `user_id`; index on `(bank_id, status)`.

---

### 2.5 `schemes`
A savings or collection scheme defined by a bank (for example, Daily Pigmy or Recurring Deposit).

**Purpose:** scheme rules, default monthly target, monthly opening-balance reset, and the thermal receipt layout.

| Field | Type | Required | Default | Description |
| :--- | :--- | :---: | :--- | :--- |
| `_id` | ObjectId | yes | | Primary key. |
| `bank_id` | ObjectId → `banks` | yes | | Owning bank. |
| `scheme_name` | String | yes | | Trimmed. |
| `scheme_description` | String | | | |
| `default_monthly_target` | Decimal128 | | `15000` | Default target used when enrolling a customer. |
| `status` | String | yes | `A` | `A` Active or `S` Suspended. |
| `permitted_operation` | String | yes | `A` | `A` Allowed or `S` Suspended. |
| `reset_opening_monthly` | Boolean | | `false` | If `true`, the opening balance starts at 0 on the 1st of each month. |
| `receipt_config.fields[]` | Array of embedded docs | | | Receipt layout. Each item: `field_name` (String), `data_type` (String), `is_mandatory` (Boolean), `print_order` (Number). |
| `created_at` / `updated_at` | Date | | | Timestamps. |

**Indexes:** index on `(bank_id, status)`.

---

### 2.6 `customers`
A shop owner or vendor served by an agent.

**Purpose:** customer identity, geo-location, and approval workflow (enrollment and updates).

| Field | Type | Required | Default | Description |
| :--- | :--- | :---: | :--- | :--- |
| `_id` | ObjectId | yes | | Primary key. |
| `agent_id` | ObjectId → `agents` | yes | | Agent who manages this customer. |
| `bank_id` | ObjectId → `banks` | yes | | Bank that owns the customer. |
| `account_no` | String | yes | | Customer account number (1–20 letters, digits, or hyphens). Unique across customers. |
| `type` | String | | | Customer category. |
| `name` | String | yes | | Trimmed. |
| `address` | String | | | |
| `customer_photo_url` | String | | | |
| `phone` | String | yes | | |
| `email` | String | | | |
| `email_verified` | Boolean | | `false` | |
| `email_verified_at` | Date | | `null` | |
| `shop_name` | String | | | |
| `location.type` | String | | | GeoJSON type. Only `Point`. |
| `location.coordinates` | [Number] | | | `[longitude, latitude]`. |
| `shop_photo_url` | String | | | |
| `status` | String | | `P` | `A` Active, `P` Pending approval, `I` Inactive or deactivated, `R` Rejected. |
| `approval_status` | String | | `PENDING_ENROLLMENT` | `PENDING_ENROLLMENT`, `PENDING_UPDATE`, `APPROVED`, or `REJECTED`. |
| `is_approved` | Boolean | | `false` | |
| `approved_by` | ObjectId → `users` | | | Bank user who approved. |
| `approved_at` | Date | | | |
| `rejection_reason` | String | | | |
| `deactivation_reason` | String | | | |
| `pending_update` | Mixed | | `null` | Proposed changes awaiting bank approval. |
| `created_at` / `updated_at` | Date | | | Timestamps. |
| `audit_trail.*` | | | | Created and modified metadata. |

**Indexes:**
- 2dsphere on `location`, for map-based search.
- `(agent_id, status)` and `(bank_id, status)`.
- `approval_status`, `phone`.
- Text index on `name` and `shop_name`.
- Unique on `account_no`, applied only to documents where `account_no` is a string. This lets legacy rows exist until the backfill script runs.

---

### 2.7 `customer_schemes`
A customer's enrollment in one scheme.

**Purpose:** opening amount, monthly target, and remittance periodicity for each customer-scheme pair.

| Field | Type | Required | Default | Description |
| :--- | :--- | :---: | :--- | :--- |
| `_id` | ObjectId | yes | | Primary key. |
| `customer_id` | ObjectId → `customers` | yes | | |
| `scheme_id` | ObjectId → `schemes` | yes | | |
| `scheme_opening_amount` | Decimal128 | yes | | Opening balance for this enrollment. |
| `monthly_target` | Decimal128 | | | Target collection per month. |
| `status` | String | | `A` | `A` Active, `I` Inactive, `C` Closed. |
| `remittance_periodicity` | String | yes | | `D` Daily, `W` Weekly, `A`, `M` Monthly, `N`. |
| `created_at` / `updated_at` | Date | | | Timestamps. |
| `audit_trail.*` | | | | Created and modified metadata. |

**Indexes:** unique on `(customer_id, scheme_id)`, so a customer cannot be enrolled in the same scheme twice; index on `scheme_id`.

---

### 2.8 `routes`
An agent's named collection round: an ordered list of customers.

**Purpose:** lets an agent group customers and keep the collection order they set.

| Field | Type | Required | Default | Description |
| :--- | :--- | :---: | :--- | :--- |
| `_id` | ObjectId | yes | | Primary key. |
| `agent_id` | ObjectId → `agents` | yes | | Owning agent. |
| `bank_id` | ObjectId → `banks` | yes | | |
| `name` | String | yes | | Trimmed. |
| `description` | String | | `""` | Trimmed. |
| `customer_ids` | [ObjectId → `customers`] | | `[]` | Ordered. Order is the collection order the agent set. |
| `createdAt` / `updatedAt` | Date | | | Timestamps. |

**Indexes:** index on `agent_id`. No `versionKey`.

---

### 2.9 `transactions`
A single deposit or withdrawal.

**Purpose:** the ledger. Stores the amount, the balance before and after, the cancellation workflow, and the link to the handover that settled it.

| Field | Type | Required | Default | Description |
| :--- | :--- | :---: | :--- | :--- |
| `_id` | ObjectId | yes | | Primary key. |
| `receipt_no` | String | yes | | Unique receipt number. |
| `bank_id` | ObjectId → `banks` | yes | | |
| `customer_id` | ObjectId → `customers` | yes | | |
| `agent_id` | ObjectId → `agents` | yes | | Agent who recorded it. |
| `scheme_id` | ObjectId → `schemes` | yes | | |
| `transact_amt` | Decimal128 | yes | | Transaction amount. |
| `transact_type` | String | yes | | `D` Deposit or `W` Withdrawal. |
| `transaction_status` | String | yes | `P` | `A` Approved, `C` Cancelled, `P` Pending. |
| `transact_mode` | String | yes | `C` | `C` Cash or `T` Transfer. |
| `balance_snapshot.opening_bal` | Decimal128 | yes | | Balance before this entry. |
| `balance_snapshot.new_balance` | Decimal128 | yes | | Balance after this entry. |
| `cancellation_info.cancellation_reason` | String | | | Reason given for the cancellation request. |
| `cancellation_info.requested_at` | Date | | | When cancellation was requested. |
| `cancellation_info.reviewed_by` | ObjectId → `users` | | | Bank user who decided. |
| `cancellation_info.reviewed_at` | Date | | | When it was decided. |
| `collect_date` | Date | yes | now | Business date of the collection. |
| `handover_status` | String | yes | `pending` | `pending` or `handed_over`. |
| `handover_id` | ObjectId → `handovers` | | `null` | Handover that included this entry. |
| `client_tx_id` | String | | | Client-generated ID for idempotent submission. Unique per agent when present. |
| `created_at` / `updated_at` | Date | | | Timestamps. |

**Indexes:**
- `(agent_id, collect_date)`, `(customer_id, collect_date)`, `(bank_id, collect_date)`, `(bank_id, transaction_status, collect_date)`.
- `(agent_id, transaction_status)`, `(agent_id, handover_status, collect_date)`.
- `scheme_id`, `transact_mode`.
- Unique sparse on `(agent_id, client_tx_id)`.

---

### 2.10 `handovers`
An agent's cash handover to the bank for a date window. Written once and not edited.

**Purpose:** settlement record. Snapshots totals for a period and tracks bank verification.

| Field | Type | Required | Default | Description |
| :--- | :--- | :---: | :--- | :--- |
| `_id` | ObjectId | yes | | Primary key. |
| `agent_id` | ObjectId → `agents` | yes | | |
| `bank_id` | ObjectId → `banks` | yes | | |
| `from_date` | Date | yes | | Start of the window. |
| `to_date` | Date | yes | | End of the window. |
| `requested_to_date` | Date | | | End date the agent asked for, if different. |
| `collected.cash` | Number | yes | `0` | Cash collected in the window. |
| `collected.transfer` | Number | yes | `0` | Transfers collected in the window. |
| `payouts.cash` | Number | yes | `0` | Cash withdrawn in the window. |
| `payouts.transfer` | Number | yes | `0` | Transfers withdrawn in the window. |
| `cash_in_hand` | Number | yes | `0` | Cash the agent is handing over. |
| `transaction_count` | Number | yes | `0` | Number of transactions included. |
| `confirmed_by` | ObjectId → `users` | yes | | Agent user who confirmed. |
| `confirmed_at` | Date | yes | now | |
| `bank_verified` | Boolean | | `false` | Whether the bank verified it. |
| `bank_verified_by` | ObjectId → `users` | | `null` | Bank user who verified. |
| `bank_verified_at` | Date | | `null` | |
| `bank_comment` | String | | `""` | Bank comment. Max 500 characters. |

**Indexes:**
- Unique on `(agent_id, to_date)`. Confirming the same window again returns the existing record.
- `(agent_id, requested_to_date)`.

---

### 2.11 `audit_logs`
Central, append-only record of changes.

**Purpose:** compliance trail. Records what changed, from what value, to what value, and by whom.

| Field | Type | Required | Default | Description |
| :--- | :--- | :---: | :--- | :--- |
| `_id` | ObjectId | yes | | Primary key. |
| `bank_id` | ObjectId → `banks` | | | Bank the change belongs to. Empty for system-level changes. |
| `collection_name` | String | yes | | Collection that changed (for example `customers`). |
| `document_id` | ObjectId | yes | | ID of the changed document. |
| `description` | String | yes | | Human-readable summary. |
| `changed_field` | String | | | Field that changed. |
| `previous_value` | Mixed | | | Value before. |
| `new_value` | Mixed | | | Value after. |
| `updated_date` | Date | | now | When the change happened. |
| `updated_by` | ObjectId → `users` | yes | | User who made the change. |

**Indexes:** `(bank_id, collection_name, updated_date desc)`.

---

### 2.12 `otp_challenges`
A one-time code sent by email, stored only as a hash.

**Purpose:** verify email addresses and authorize sensitive actions (onboarding, email change, password reset).

| Field | Type | Required | Default | Description |
| :--- | :--- | :---: | :--- | :--- |
| `_id` | ObjectId | yes | | Primary key. |
| `channel` | String | yes | `email` | Only `email`. |
| `target` | String | yes | | Email address the code was sent to. Lowercased. |
| `purpose` | String | yes | | `customer_onboard`, `customer_email_change`, `bank_onboard`, `agent_onboard`, `user_email_change`, or `password_reset`. |
| `code_hash` | String | yes | | Hash of the code. The plain code is never stored. |
| `attempts` | Number | | `0` | Failed verification attempts. |
| `requested_by` | ObjectId → `users` | yes | | User who requested the code. |
| `created_at` | Date | | now | |
| `expires_at` | Date | yes | | Expiry time. Removed by a TTL index. |

**Indexes:** TTL on `expires_at`; `(requested_by, target, purpose, created_at desc)` for cooldown and attempt checks.

---

### 2.13 `tx_locks`
A short-lived lease that serializes balance changes across backend processes.

**Purpose:** prevents two concurrent requests from reading and changing the same balance at the same time. Used by customer-scheme transactions and agent handover confirmation.

| Field | Type | Required | Default | Description |
| :--- | :--- | :---: | :--- | :--- |
| `_id` | String | yes | | The lock key. For example `<customerId>_<schemeId>` or `handover_<agentId>`. |
| `owner` | String | yes | | Random token of the process holding the lease. Only the owner can renew or release it. |
| `expires_at` | Date | yes | | Lease expiry (15 seconds by default, renewed while work runs). Removed by a TTL index if the holder crashes. |

**Indexes:** TTL on `expires_at`.

---

## 3. Relationships

| From | To | Type | Field |
| :--- | :--- | :--- | :--- |
| `banks.user_id` | `users._id` | one-to-one | |
| `agents.user_id` | `users._id` | one-to-one | |
| `sessions.user_id` | `users._id` | many-to-one | |
| `agents.bank_id` | `banks._id` | many-to-one | |
| `schemes.bank_id` | `banks._id` | many-to-one | |
| `customers.agent_id` | `agents._id` | many-to-one | |
| `customers.bank_id` | `banks._id` | many-to-one | |
| `customer_schemes.customer_id` | `customers._id` | many-to-one | |
| `customer_schemes.scheme_id` | `schemes._id` | many-to-one | |
| `routes.agent_id` | `agents._id` | many-to-one | |
| `routes.bank_id` | `banks._id` | many-to-one | |
| `routes.customer_ids[]` | `customers._id` | many-to-many | |
| `transactions.customer_id` | `customers._id` | many-to-one | |
| `transactions.agent_id` | `agents._id` | many-to-one | |
| `transactions.scheme_id` | `schemes._id` | many-to-one | |
| `transactions.bank_id` | `banks._id` | many-to-one | |
| `transactions.handover_id` | `handovers._id` | many-to-one | |
| `handovers.agent_id` | `agents._id` | many-to-one | |
| `handovers.bank_id` | `banks._id` | many-to-one | |
| `audit_logs.bank_id` | `banks._id` | many-to-one | |
| `otp_challenges.requested_by` | `users._id` | many-to-one | |

Fields that reference users for auditing (`audit_trail.created_by`, `audit_trail.modified_by`, `approved_by`, `reviewed_by`, `confirmed_by`, `bank_verified_by`, `updated_by`) are omitted from this table for brevity. They all point to `users._id`.

**Note:** MongoDB does not enforce foreign keys. These references are maintained by the application.

---

## 4. Change Log

| Version | Change |
| :--- | :--- |
| 6.0 | Initial MongoDB design with `developers` collection, audit logs, and customer-scheme linkage. |
| 7.0 | Matched to the current Mongoose models. Removed `developers` (the Super Admin is a `users` row with role `Superadmin`). Added `sessions`, `handovers`, `otp_challenges`, and `tx_locks`. Added `routes`, cash-holding fields, pending profile updates, customer approval workflow, and transaction cancellation and handover linkage. Added per-collection descriptions. |
