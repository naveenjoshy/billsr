# Web app functionality check, 30 December 2026

**How it was checked:** in the built-in browser against a throwaway local database with test users. No real database, email or file storage
was used; one-time codes were read from the server log. The checks cover the uncommitted working tree of that day.
Each page was tried on its main path only.

## Bugs and problems found

| # | Severity | Where | Problem |
|---|----------|-------|---------|
| 1 | High for a new install | `backend/utils/receipt.js`, `dropLegacyReceiptIndex` | The server exits at startup on an empty database (`ns does not exist: ...transactions`). The account-number version of the same cleanup handles this; this one does not. Worked around by creating the collection by hand. |
| 2 | Medium | Bank menu: **Compliance & Params**, **Settings & License** | Clicking does nothing. No page exists behind either item (`BankShell.jsx`). |
| 3 | Medium | Bank > Transactions | "A/C:" shows a fragment of the internal customer ID, not the account number. "Device P25" and "All clearing runs at 17:00 IST" are hard-coded. |
| 4 | Medium | Bank > Agent Management | An agent with no address-based branch is shown as "Central Market", and "Route #CM-.." is built from the last two letters of the agent ID. Neither is a real branch or route. |
| 5 | Low | Agent > Edit user details | Phone, address and ID fields are blank right after login. They appear after a page reload. |
| 6 | Low | Bank > Onboard agent | A user ID with digits is rejected, but the login box suggests `AGT-1008`. |
| 7 | Low | Superadmin > License Authority | The panel stays open after "Confirm & Extend". |
| 8 | Low | Agent > Transact | Typos: "Costomers", double space in "Select a  Customer". |

On the Vite **dev server** only, the first tap on an agent tab could fall back to Home. It did not happen in a production build.

## Per page

| Page | Result | Checked | Not checked |
|------|--------|---------|-------------|
| Login, first password, logout | Works | All three roles; wrong password | Lockout, idle sign-out |
| Forgot password | Works | Code, new password | Signing in again with the new password in the browser (the API sign-in with it worked) |
| Superadmin > Banks & Licenses | Works (see 7) | Onboard bank, grace extension | Suspend, custom date, grace state, filters, search |
| Superadmin > Global Security Logs | Works | List, Inspect | Filters, CSV export, print |
| Superadmin > Record Status | Works | All four lists; changed a handover status | Saving receipt, customer or agent changes |
| Bank > Dashboard | Works | Totals after deposit, withdrawal, cancellation | Other dates, "Keep receipt" |
| Bank > Agent Management | Works (see 4, 6) | Onboard, audit log, approve profile change, suspend, reactivate, view ledger | Edit agent, custom limit, reallocate, reject, export |
| Bank > Customer Management | Works | Approve new customer, statement; edit and reallocate forms open | Saving an edit or reallocation, reject, deactivate |
| Bank > Transactions and cancellations | Works (see 3) | Queue, approve a cancellation, consolidated monthly report, agent filter | Reject, detailed report, CSV, print, other filters |
| Bank > Cash Handovers | Works | Verify and approve | |
| Bank > Schemes & Receipts | Works | Create a scheme | Edit, suspend, slip preview |
| Bank > Compliance & Params, Settings & License | **Broken** (see 2) | | |
| Bank > Edit user details | Not checked | | |
| Agent > Home | Works | Totals, cash hold, transaction details, cancellation request | Withdrawing a request in the browser (API worked), duplicate slip, QR scan, WhatsApp/SMS |
| Agent > Customers, Onboarding | Works | Onboard, QR pass shown, pending state | GPS, photos, email code, edit, agent statement (API worked for edit and statement) |
| Agent > Transact | Works (see 8) | Deposit, withdrawal, receipt | QR scan, transfer mode, offline queue, printing |
| Agent > Routes | Works | Create a route | Reorder, remove |
| Agent > Ledger | Works | Today's ledger | Other dates, print |
| Agent > Handover | Works | Blocked while a cancellation is pending, confirm, overlap warning | Printed layout, history duplicate |
| Agent > Edit user details | Works (see 5) | Submit change, bank approves | Email change |
| Customer page `/customer` | Works | Email code sign-in, statement for this month | Other periods, sign out |

## Not covered at all

Photo and document uploads (no storage configured), real email delivery, camera and GPS, paper printing, live updates between two
devices, offline use and PWA install, dark/light switching, narrow-screen layout of the bank and admin pages.
