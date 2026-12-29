import { lazy } from 'react'
import App from './App.jsx'
import { CUSTOMER_PORTAL_PATH } from './utils/customerPortal'

// Customers have their own page and login; it skips the staff app and its session check.
const CustomerPortalPage = lazy(() => import('./pages/CustomerPortalPage'))

const isCustomerPortal = window.location.pathname.replace(/\/+$/, '') === CUSTOMER_PORTAL_PATH
// Installing from the customer page must open that page, not the staff login, so it has its own manifest.
if (isCustomerPortal) document.querySelector('link[rel="manifest"]')?.setAttribute('href', '/customer.webmanifest')

export default function Root() {
  return isCustomerPortal ? <CustomerPortalPage /> : <App />
}
