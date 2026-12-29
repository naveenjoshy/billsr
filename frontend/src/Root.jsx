import { lazy } from 'react'
import App from './App.jsx'
import { CUSTOMER_PORTAL_PATH } from './utils/customerPortal'

// Customers have their own page and login; it skips the staff app and its session check.
const CustomerPortalPage = lazy(() => import('./pages/CustomerPortalPage'))

export default function Root() {
  const isCustomerPortal = window.location.pathname.replace(/\/+$/, '') === CUSTOMER_PORTAL_PATH
  return isCustomerPortal ? <CustomerPortalPage /> : <App />
}
