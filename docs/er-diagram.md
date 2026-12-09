# ER Diagram Specification (DBML Format)

This file is the ER diagram for the current MongoDB schema (Mongoose models in `backend/models/`). It matches [schema.dbml](schema.dbml). Paste either file into dbdiagram.io.

Notes:
* MongoDB does not enforce foreign keys. Every `Ref:` below is maintained by the application.
* Nested objects are flattened with underscores (for example `compliance_status_account_status`).
* `customers.location` is stored as GeoJSON. In this diagram it is split into `location_type` and `location_coordinates`. The 2dsphere index is on the GeoJSON object.

```dbml
// ===== Users & Roles =====
Table users {
  _id objectid [pk]
  userID string [unique, not null]
  name string [not null]
  email string [unique, not null, note: 'lowercased']
  email_verified bool [default: false]
  email_verified_at date
  password_hash string [not null]
  role string [not null, note: 'Superadmin | Bank | Agent']
  is_active bool [default: true, note: 'Source of truth for suspension']
  first_login_at date
  last_login_at date
  audit_trail_created_at date
  audit_trail_modified_at date
}

Table sessions {
  _id objectid [pk]
  session_id string [unique, not null]
  user_id objectid [not null]
  last_activity_at date [not null]
  expires_at date [not null, note: 'TTL index (expireAfterSeconds: 0)']

  indexes {
    user_id
  }
}

// ===== Bank =====
Table banks {
  _id objectid [pk]
  user_id objectid [unique, not null]
  bank_name string [not null]
  address string [not null]
  phone string [not null]
  name_ceo string
  designation string
  license_expiry date [not null]
  compliance_status_account_status string [not null, note: 'Active | Grace | Suspended']
  compliance_status_grace_period_end date
  compliance_status_last_renewal_reminder_sent date
  audit_trail_created_at date
  audit_trail_created_by objectid
  audit_trail_modified_at date
  audit_trail_modified_by objectid
}

// ===== Agent =====
Table agents {
  _id objectid [pk]
  user_id objectid [unique, not null]
  bank_id objectid [not null]
  address string [not null]
  phone_no string [not null]
  agent_photo_url string
  agent_id_url string
  agent_id_number string
  agent_id_type string
  password_reset_flag bool [default: true]
  last_password_change_date date
  status string [note: 'DEPRECATED: use users.is_active. Enum: Active | Suspended']
  cash_holding_limit decimal [not null]
  cash_holding_days int [not null]
  last_handover_date date [default: null]
  pending_update_name string
  pending_update_email string
  pending_update_phone_no string
  pending_update_address string
  pending_update_agent_id_type string
  pending_update_agent_id_number string
  pending_update_requested_at date
  audit_trail_created_at date
  audit_trail_created_by objectid
  audit_trail_modified_at date
  audit_trail_modified_by objectid

  indexes {
    (bank_id, status)
  }
}

// ===== Scheme =====
Table schemes {
  _id objectid [pk]
  bank_id objectid [not null]
  scheme_name string [not null]
  scheme_description string
  default_monthly_target decimal [default: 15000]
  status string [not null, note: "'A'ctive | 'S'uspended"]
  permitted_operation string [not null, note: "'A' | 'S'"]
  reset_opening_monthly bool [default: false, note: 'true: opening balance resets to 0 on the 1st of each month']
  receipt_config_fields json [note: 'Embedded array: [{field_name, data_type, is_mandatory, print_order}]']
  created_at date
  updated_at date

  indexes {
    (bank_id, status)
  }
}

// ===== Customer =====
Table customers {
  _id objectid [pk]
  agent_id objectid [not null]
  bank_id objectid [not null]
  account_no string [not null, note: 'Unique within collection via partial index; legacy rows may lack it until backfill']
  type string
  name string [not null]
  address string
  customer_photo_url string
  phone string [not null]
  email string
  email_verified bool [default: false]
  email_verified_at date [default: null]
  shop_name string
  location_type string [note: "GeoJSON: enum ['Point']"]
  location_coordinates double[] [note: '[longitude, latitude]']
  shop_photo_url string
  status string [default: 'P', note: "'A'ctive | 'P'ending approval | 'I'nactive | 'R'ejected"]
  approval_status string [default: 'PENDING_ENROLLMENT', note: 'PENDING_ENROLLMENT | PENDING_UPDATE | APPROVED | REJECTED']
  is_approved bool [default: false]
  approved_by objectid
  approved_at date
  rejection_reason string
  deactivation_reason string
  pending_update json [note: 'Proposed changes awaiting bank authorization']
  created_at date
  updated_at date
  audit_trail_created_at date
  audit_trail_created_by objectid
  audit_trail_modified_at date
  audit_trail_modified_by objectid

  indexes {
    location_coordinates [type: 2dsphere, note: 'Mongo index is on the GeoJSON "location" object']
    (agent_id, status)
    (bank_id, status)
    approval_status
    phone
    name [note: 'Mongo text index on name + shop_name']
    account_no [unique, note: 'partialFilterExpression: account_no is string']
  }
}

// ===== Customer <-> Scheme enrollment =====
Table customer_schemes {
  _id objectid [pk]
  customer_id objectid [not null]
  scheme_id objectid [not null]
  scheme_opening_amount decimal [not null]
  monthly_target decimal
  status string [default: 'A', note: "'A'ctive | 'I'nactive | 'C'losed"]
  remittance_periodicity string [not null, note: "'D'aily | 'W'eekly | 'A' | 'M'onthly | 'N'"]
  created_at date
  updated_at date
  audit_trail_created_at date
  audit_trail_created_by objectid
  audit_trail_modified_at date
  audit_trail_modified_by objectid

  indexes {
    (customer_id, scheme_id) [unique]
    scheme_id
  }
}

// ===== Route =====
Table routes {
  _id objectid [pk]
  agent_id objectid [not null]
  bank_id objectid [not null]
  name string [not null]
  description string [default: '']
  customer_ids objectid[] [note: 'Ordered: collection order set by agent']
  createdAt date
  updatedAt date

  indexes {
    agent_id
  }
}

// ===== Transactions & Ledger =====
Table transactions {
  _id objectid [pk]
  receipt_no string [unique, not null]
  bank_id objectid [not null]
  customer_id objectid [not null]
  agent_id objectid [not null]
  scheme_id objectid [not null]
  transact_amt decimal [not null]
  transact_type string [not null, note: "'D'eposit | 'W'ithdrawal"]
  transaction_status string [not null, default: 'P', note: "'A'pproved | 'C'ancelled | 'P'ending"]
  transact_mode string [not null, default: 'C', note: "'C'ash | 'T'ransfer"]
  balance_snapshot_opening_bal decimal [not null]
  balance_snapshot_new_balance decimal [not null]
  cancellation_info_cancellation_reason string
  cancellation_info_requested_at date
  cancellation_info_reviewed_by objectid
  cancellation_info_reviewed_at date
  collect_date date [not null]
  handover_status string [not null, default: 'pending', note: 'pending | handed_over']
  handover_id objectid [default: null]
  client_tx_id string
  created_at date
  updated_at date

  indexes {
    (agent_id, collect_date)
    (customer_id, collect_date)
    (bank_id, collect_date)
    (agent_id, transaction_status)
    scheme_id
    transact_mode
    (agent_id, handover_status, collect_date)
    (agent_id, client_tx_id) [unique, note: 'sparse']
  }
}

Table handovers {
  _id objectid [pk]
  agent_id objectid [not null]
  bank_id objectid [not null]
  from_date date [not null]
  to_date date [not null]
  requested_to_date date
  collected_cash number [not null, default: 0]
  collected_transfer number [not null, default: 0]
  payouts_cash number [not null, default: 0]
  payouts_transfer number [not null, default: 0]
  cash_in_hand number [not null, default: 0]
  transaction_count number [not null, default: 0]
  confirmed_by objectid [not null]
  confirmed_at date [not null]
  bank_verified bool [default: false]
  bank_verified_by objectid [default: null]
  bank_verified_at date [default: null]
  bank_comment string [default: '', note: 'max 500 chars']

  indexes {
    (agent_id, to_date) [unique, note: 'One record per agent per to_date']
    (agent_id, requested_to_date)
  }
}

// ===== Audit & Security =====
Table audit_logs {
  _id objectid [pk]
  bank_id objectid
  collection_name string [not null]
  document_id objectid [not null]
  description string [not null]
  changed_field string
  previous_value json
  new_value json
  updated_date date [default: `now()`]
  updated_by objectid [not null]

  indexes {
    (bank_id, collection_name, updated_date) [note: 'updated_date desc']
  }
}

Table otp_challenges {
  _id objectid [pk]
  channel string [not null, default: 'email', note: "enum ['email']"]
  target string [not null, note: 'lowercased']
  purpose string [not null, note: 'customer_onboard | customer_email_change | bank_onboard | agent_onboard | user_email_change | password_reset']
  code_hash string [not null]
  attempts int [default: 0]
  requested_by objectid [not null]
  created_at date [default: `now()`]
  expires_at date [not null, note: 'TTL index (expireAfterSeconds: 0)']

  indexes {
    (requested_by, target, purpose, created_at) [note: 'created_at desc']
  }
}

Table tx_locks {
  _id string [pk, note: 'Lock key']
  owner string [not null]
  expires_at date [not null, note: 'TTL index (expireAfterSeconds: 0)']
}

// ===== References: one-to-one =====
Ref: agents.user_id - users._id
Ref: banks.user_id - users._id

// ===== References: many-to-one =====
Ref: sessions.user_id > users._id

Ref: agents.bank_id > banks._id
Ref: schemes.bank_id > banks._id

Ref: customers.agent_id > agents._id
Ref: customers.bank_id > banks._id
Ref: customers.approved_by > users._id

Ref: customer_schemes.customer_id > customers._id
Ref: customer_schemes.scheme_id > schemes._id

Ref: routes.agent_id > agents._id
Ref: routes.bank_id > banks._id
Ref: routes.customer_ids > customers._id

Ref: transactions.bank_id > banks._id
Ref: transactions.customer_id > customers._id
Ref: transactions.agent_id > agents._id
Ref: transactions.scheme_id > schemes._id
Ref: transactions.cancellation_info_reviewed_by > users._id
Ref: transactions.handover_id > handovers._id

Ref: handovers.agent_id > agents._id
Ref: handovers.bank_id > banks._id
Ref: handovers.confirmed_by > users._id
Ref: handovers.bank_verified_by > users._id

Ref: audit_logs.bank_id > banks._id
Ref: audit_logs.updated_by > users._id

Ref: otp_challenges.requested_by > users._id

// ===== References: audit_trail created_by / modified_by (all to users) =====
Ref: banks.audit_trail_created_by > users._id
Ref: banks.audit_trail_modified_by > users._id
Ref: agents.audit_trail_created_by > users._id
Ref: agents.audit_trail_modified_by > users._id
Ref: customers.audit_trail_created_by > users._id
Ref: customers.audit_trail_modified_by > users._id
Ref: customer_schemes.audit_trail_created_by > users._id
Ref: customer_schemes.audit_trail_modified_by > users._id
```
