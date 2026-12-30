import { lazy } from 'react'
import App from './App.jsx'
import { CUSTOMER_PORTAL_PATH } from './utils/customerPortal'

// Customers have their own page and login; it skips the staff app and its session check.
const CustomerPortalPage = lazy(() => import('./pages/CustomerPortalPage'))

const isCustomerPortal = window.location.pathname.replace(/\/+$/, '') === CUSTOMER_PORTAL_PATH
// The PWA is for staff only: the customer page offers no install and registers no service worker.
if (isCustomerPortal) {
  document
    .querySelectorAll('link[rel="manifest"], meta[name$="web-app-capable"], meta[name^="apple-mobile-web-app"]')
    .forEach((el) => el.remove())
} else if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js', { scope: '/' }))
}

export default function Root() {
  return isCustomerPortal ? <CustomerPortalPage /> : <App />
}
