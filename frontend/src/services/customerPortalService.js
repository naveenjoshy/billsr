import { get, post } from './apiClient'

export const sendCustomerCode = (email) => post('/api/customer/otp/send', { email })
export const verifyCustomerCode = (email, code) => post('/api/customer/otp/verify', { email, code })
export const getCustomerProfile = () => get('/api/customer/me')
export const getCustomerStatement = (accountId, params) =>
  get(`/api/customer/accounts/${accountId}/statement?${new URLSearchParams(params)}`)
export const logoutCustomer = () => post('/api/customer/logout', {})
