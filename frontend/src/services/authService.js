import { api, get, patch, post } from './apiClient'

export async function loginUser(emailOrUsername, password) {
  const data = await post('/api/auth/login', {
    email: emailOrUsername,
    username: emailOrUsername,
    password,
  })
  if (!data?.user) throw new Error('Invalid response from server')
  return data.notice ? { ...data.user, notice: data.notice } : data.user
}

export async function getCurrentUser() {
  try {
    const { data } = await api.get('/api/auth/me')
    if (!data?.user) throw new Error('Invalid response from server')
    return data.user
  } catch (err) {
    if (err?.response?.status === 401) {
      try {
        await api.post('/api/auth/refresh', {})
        const { data: retryData } = await api.get('/api/auth/me')
        return retryData?.user || null
      } catch (refreshErr) {
        if (refreshErr?.response?.status === 401) return null
        if (refreshErr?.response?.data?.message) {
          throw new Error(refreshErr.response.data.message, { cause: refreshErr })
        }
        throw new Error('Unable to verify the current session. Please sign in.', { cause: refreshErr })
      }
    }
    if (err?.response?.data?.message) {
      throw new Error(err.response.data.message, { cause: err })
    }
    if (err instanceof Error && err.message === 'Invalid response from server') {
      throw err
    }
    throw new Error('Unable to verify the current session. Please sign in.', { cause: err })
  }
}

export const sendPasswordResetOtp = (email) =>
  post('/api/auth/password-reset/send-otp', { email })

export const resetPassword = (email, otp, newPassword, confirmPassword) =>
  post('/api/auth/password-reset', { email, otp, newPassword, confirmPassword })

export const logoutUser = () => post('/api/auth/logout', {})

export async function updateProfile(payload) {
  return patch('/api/auth/profile', payload)
}

export async function setFirstPassword(newPassword, confirmPassword) {
  const data = await post('/api/auth/first-login-password', { newPassword, confirmPassword })
  return data.user
}

export async function checkUserIdAvailability(userID) {
  const query = new URLSearchParams({ userID }).toString()
  return get(`/api/auth/check-userid?${query}`)
}