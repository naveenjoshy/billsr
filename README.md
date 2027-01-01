# Billsr — Daily Collection Management System

Billsr is a financial operations platform engineered for banks, co-operative credit societies, and micro-finance institutions. It automates and streamlines daily field collections (Pigmy / Daily Deposit schemes), manages collection agents, flags agents who go over their cash-in-hand limits (the bank and the agent are alerted; collections are still accepted), and provides real-time transaction reconciliation with thermal receipt printing.

---

## Key Capabilities

### 1. Multi-Tenant Role-Based Access Control (RBAC)
- **Super Admin (Developer)**: Centralized institution onboarding, license expiration tracking, renewal grace period grants, and automated or manual bank suspensions.
- **Bank Admin**: Branch & field agent onboarding, collection schemes configuration, thermal receipt template design, transaction ledger monitoring, cash limit thresholds, and cancellation request dispute resolution.
- **Collection Agent (Field User)**: Field collection portal, real-time customer deposits and withdrawals, cash-in-hand settlement tracking, and Bluetooth thermal receipt generation.
- **Customer**: Multi-scheme account mapping, KYC verification (photo and ID verification), and verified collection receipts.

### 2. Scheme & Receipt Configuration
- Supports multi-scheme mappings (e.g., Daily Pigmy, Recurring Deposits, Loan collections).
- Scheme-level Bluetooth thermal receipt formatting via customizable JSON payloads.

### 3. Financial Transaction Forensics & Ledger
- Dual-directional transaction processing (deposits and withdrawals).
- Granular transaction audit trail tracking state changes, cancellation requests, and approvals.

---

## Tech Stack

| Layer | Technologies |
| :--- | :--- |
| **Frontend** | React 19, Vite, Vanilla CSS Design System, Responsive Modals |
| **Backend** | Node.js (ES Modules), Express 5, Mongoose 9, Morgan, CORS |
| **Database** | MongoDB (Local or MongoDB Atlas) |
| **Security** | JWT (Access Tokens + httpOnly Refresh Cookies), bcryptjs, express-rate-limit |
| **Monorepo** | npm Workspaces, Concurrently |

---

## Project Structure

```text
.
├── backend/
│   ├── config/             # Database connection & runtime configurations
│   ├── constants/          # HTTP status codes & constants
│   ├── controllers/        # Request handlers (auth, admin, bank, agent)
│   ├── middleware/         # RBAC, JWT verification, payload validators
│   ├── models/             # Mongoose schemas (User, Bank, Agent, Scheme, Transaction, AuditLog)
│   ├── routes/             # Express API routing modules
│   ├── scripts/            # Database maintenance utilities
│   ├── server.js           # Express app definition, server bootstrap, and graceful shutdown
│   └── .env.example        # Environment variables template
├── docs/                   # Engineering specifications, PRD, TRD, and schemas
│   ├── Bank_Collection_PRD.md
│   ├── technical_requirements_document_trd.md
│   ├── mongodb_er_schema_design.md
│   ├── schema.dbml
│   └── er-diagram.md
├── frontend/
│   ├── public/             # Static assets & SVG icons
│   ├── src/                # React pages, components, services, and styles
│   ├── index.html          # Vite HTML entry point
│   ├── vite.config.js      # Vite config with API proxy
│   └── package.json
├── eslint.config.js        # Workspace linter configuration
└── package.json            # Monorepo workspaces & concurrent scripts
```

---

## Getting Started

### Prerequisites

- **Node.js**: v20.19.0 or higher (22 recommended)
- **npm**: v9.0.0 or higher
- **MongoDB**: MongoDB 5.2 or later (the agent list uses `$topN`). A running local MongoDB instance or MongoDB Atlas connection URI
  - Money writes use multi-document transactions, which only work on a **replica set**. A local server must be started with a replica set name (for example `mongod --replSet rs0`, then run `rs.initiate()` once in `mongosh`). Atlas clusters are already replica sets.

### 1. Installation

Install all dependencies across the workspace from the project root:

```sh
npm install
```

*(Alternatively, you can install individually: `npm --prefix backend install` and `npm --prefix frontend install`)*

### 2. Environment Configuration

Create a `.env` (or `.env.local`) file inside the `backend/` directory:

```sh
cp backend/.env.example backend/.env
```

Configure your environment variables:

```env
# Server Configuration
PORT=3000
NODE_ENV=development
CLIENT_URL=http://localhost:5173

# Database Configuration
MONGODB_URI=mongodb://127.0.0.1:27017/billsr
MONGODB_DB=billsr

# Authentication & Security
JWT_SECRET=your_super_secret_jwt_key_here
JWT_REFRESH_SECRET=your_super_secret_refresh_jwt_key_here
OTP_SECRET=your_separate_secret_for_email_otp_here
```

> **Note:** Keep `NODE_ENV=development` for local work. The API docs at `/api/docs` and request logs are off unless it is set, and `JWT_REFRESH_SECRET` is required when `NODE_ENV=production`.

> **Note:** The Vite frontend development server proxies `/api` requests to `http://localhost:3000` by default (defined in `vite.config.js`).

### 3. Running the Application

From the root directory, start both the backend API and frontend development server concurrently:

```sh
npm run dev
```

You can also start them independently in separate terminal windows:

- **Start Backend API only**:
  ```sh
  npm run server
  # or: npm run dev:api
  ```
- **Start Frontend only**:
  ```sh
  npm run client
  ```

Access the applications in your browser:
- **Frontend App**: `http://localhost:5173`
- **Backend API & Health Check**: `http://localhost:3000/health`

---

## Build & Production Deployment

To generate an optimized production build of the frontend:

```sh
npm run build
```

To run code quality and linting checks:

```sh
npm run lint
```

To launch the production server:

```sh
npm start
```

---

## Core API Endpoints

| Method | Endpoint | Access Role | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/health` | Public | Server and MongoDB connection status |
| `POST` | `/api/auth/login` | Public | Authenticates credentials and returns JWT session |
| `POST` | `/api/auth/refresh` | Public | Refreshes access token via httpOnly cookie |
| `GET` | `/api/auth/me` | Authenticated | Fetches profile of current session user |
| `POST` | `/api/auth/logout` | Authenticated | Clears authentication tokens |
| `POST` | `/api/auth/password-reset/send-otp` | Public | Emails a password reset code |
| `POST` | `/api/auth/password-reset` | Public | Sets a new password with the emailed code |
| `GET` | `/api/admin/banks` | Superadmin | Lists all onboarded financial institutions |
| `POST` | `/api/admin/banks` | Superadmin | Onboards a new bank & provisions Bank Admin |
| `POST` | `/api/admin/banks/:id/extend` | Superadmin | Extends software license validity |
| `POST` | `/api/admin/banks/:id/suspension` | Superadmin | Toggles bank operational suspension status |
| `POST` | `/api/admin/banks/:id/renewal-reminder` | Superadmin | Emails the bank a license renewal reminder |
| `GET` | `/api/bank/dashboard` | Bank Admin | Bank overview metrics and collection status |
| `GET` | `/api/bank/agents` | Bank Admin | Lists all bank agents and cash limits |
| `POST` | `/api/bank/agents` | Bank Admin | Creates and provisions a new collection agent |
| `GET` | `/api/bank/schemes` | Bank Admin | Lists deposit schemes and receipt configs |
| `POST` | `/api/bank/schemes` | Bank Admin | Registers a new collection scheme |
| `GET` | `/api/bank/transactions` | Bank Admin | Transaction forensic ledger and history |
| `POST` | `/api/bank/transactions/:id/cancel` | Bank Admin | Approves or submits transaction cancellation |
| `GET` | `/api/agent/home` | Agent | Agent field dashboard and collection summary |
| `POST` | `/api/agent/transact` | Agent | Records a customer deposit or withdrawal |
| `GET` | `/api/agent/ledger` | Agent | Agent's transaction ledger |
| `POST` | `/api/customer/otp/send` | Public | Emails a customer a sign-in code |
| `POST` | `/api/customer/otp/verify` | Public | Signs the customer in |
| `GET` | `/api/customer/me` | Customer | Customer profile and accounts |
| `GET` | `/api/customer/accounts/:id/statement` | Customer | Collection statement for one account |

For exhaustive schema definitions and request/response contracts, consult the OpenAPI spec at [backend/docs/openapi.json](backend/docs/openapi.json) (Swagger UI at `/api/docs` in development).

---

## Architecture & Specifications

For comprehensive product specifications and engineering diagrams, explore the `docs/` directory:
- [Product Requirements Document (PRD)](docs/Bank_Collection_PRD.md)
- [Technical Requirements Document (TRD)](docs/technical_requirements_document_trd.md)
- [OpenAPI spec](backend/docs/openapi.json)
- [MongoDB ER & Schema Design](docs/mongodb_er_schema_design.md)
- [Entity-Relationship Diagram](docs/er-diagram.md)

---

## Deployment & Scaling Notes

- **Single Backend Process Required:** Run **only one** Node.js backend process (e.g., `pm2 start server.js --name billsr-api` in `fork` mode with `instances: 1`; do **not** use PM2 `cluster` mode or multiple horizontal backend replicas).
- **Why:** The login and OTP rate limiters (`backend/routes/auth.routes.js`, `backend/routes/otp.routes.js`) keep their counts in memory, so each process would count separately.
- **Login lockout trade-off:** After 5 wrong passwords from one IP for one username, that pair is locked for 15 minutes. After 20 wrong passwords for one username from any IPs, the username is locked for 15 minutes, even for the right password. This stops guessing spread over many addresses, but a stranger can lock a real user out for 15 minutes. Admins can wait it out or ask the user to retry later.
- **Live updates:** Socket.IO connections and their rooms (`backend/realtime/socket.js`) are also kept in memory. An event sent by one process never reaches a client connected to another, so the same rule applies.
- **Transaction lock:** `withTxLock` in `backend/utils/txLock.js` serializes agent entries (per agent handover and per customer and scheme), handover confirmations and cancellation requests. It is stored in the database (`TxLock` collection) and works across processes. A small in-process queue sits in front of it to reduce database polling.
- **Index before deploy:** This release adds an index on `transactions` (`customer_id`, `scheme_id`, `collect_date`, `_id`). On a large database, build it by hand before starting the new code, so startup does not wait for it:

  ```javascript
  db.transactions.createIndex({ customer_id: 1, scheme_id: 1, collect_date: -1, _id: -1 })
  ```

- **Account numbers are unique per bank:** The new index is built on `customers` (`bank_id`, `account_no`), and startup drops the old all-banks index `account_no_1`. Once two banks share a number, going back to older code needs one of them changed.
- **Future Horizontal Scaling:** Before running multiple backend instances, move the rate limiters to a shared store (for example Redis). The transaction lock needs no change.

---

## Running tests

Backend tests use Jest for unit tests and Supertest for HTTP-level API tests. Run them from the `backend` folder:

```bash
cd backend
npm test              # run all suites once
npm run test:watch    # re-run on file changes
npm run test:coverage # run with a coverage report in backend/coverage
```

- Unit tests mock the Mongoose models, so no database is needed.
- `tests/realDb.test.js` runs against a real MongoDB replica set started by `mongodb-memory-server`. The first run downloads a `mongod` binary. To use a local one instead, set `MONGOMS_SYSTEM_BINARY=/path/to/mongod`.
- `tests/api.supertest.test.js` builds the app with `createApp()` from `backend/app.js` and calls it with Supertest. It needs no running server or database.
- Swagger UI for the API is at `/api/docs` only when `NODE_ENV=development`.

## License

ISC License © [Naveen Joshy](https://github.com/naveenjoshy)
