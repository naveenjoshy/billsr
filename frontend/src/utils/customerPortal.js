// Page where customers sign in to see their statements. It carries no login, so it is safe to share.
export const CUSTOMER_PORTAL_PATH = '/customer'
export const customerPortalUrl = () => `${globalThis.location?.origin ?? ''}${CUSTOMER_PORTAL_PATH}`
