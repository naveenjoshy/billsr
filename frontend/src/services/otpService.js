import { post } from './apiClient'

export const sendEmailOtp = (email, purpose) =>
  post('/api/otp/email/send', { email, purpose })

export const verifyEmailOtp = (email, purpose, code) =>
  post('/api/otp/email/verify', { email, purpose, code })
