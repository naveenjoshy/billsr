import axios from 'axios'
import { HTTP_STATUS } from '../constants/httpConstants'
import { connectSocket } from './socketClient'
import { isSessionGone } from '../utils/loginRenewal'

// Fired when a request finds the login gone and it cannot be renewed, so the app can show the sign-in screen.
export const LOGIN_EXPIRED_EVENT = 'billsr:login-expired'

export const api = axios.create({
  withCredentials: true,
})

let isRefreshing = false
let refreshSubscribers = []

function onRefreshed() {
  refreshSubscribers.forEach((cb) => cb(null))
  refreshSubscribers = []
}

function onRefreshFailed(err) {
  refreshSubscribers.forEach((cb) => cb(err))
  refreshSubscribers = []
}

const SKIP_REFRESH_PATHS = new Set([
  '/api/auth/login',
  '/api/auth/refresh',
  '/api/auth/me',
  '/api/auth/logout',
])

api.interceptors.response.use(
  (response) => response,
  async (error) => {
    const originalRequest = error?.config
    const status = error?.response?.status
    const url = originalRequest?.url || ''

    if (
      status === HTTP_STATUS.UNAUTHORIZED &&
      originalRequest &&
      !originalRequest._retry &&
      !SKIP_REFRESH_PATHS.has(url) &&
      // Customer logins are separate, so a 401 there never renews a staff session.
      !url.startsWith('/api/customer/')
    ) {
      originalRequest._retry = true

      if (!isRefreshing) {
        isRefreshing = true
        try {
          await axios.post('/api/auth/refresh', {}, { withCredentials: true })
          isRefreshing = false
          // A refresh replaces the session, so the live connection must reconnect with the new cookie.
          connectSocket()
          onRefreshed()
          return api(originalRequest)
        } catch (refreshErr) {
          isRefreshing = false
          onRefreshFailed(refreshErr)
          if (isSessionGone(refreshErr)) window.dispatchEvent(new Event(LOGIN_EXPIRED_EVENT))
          return Promise.reject(refreshErr)
        }
      }

      return new Promise((resolve, reject) => {
        refreshSubscribers.push((err) => {
          if (err) reject(err)
          else api(originalRequest).then(resolve).catch(reject)
        })
      })
    }

    return Promise.reject(error)
  },
)

export async function request(path, options = {}) {
  const { body, headers: customHeaders, method = 'GET', ...rest } = options
  const isFormData = typeof FormData !== 'undefined' && body instanceof FormData

  let dataPayload = body
  if (typeof body === 'string' && !isFormData) {
    try {
      dataPayload = JSON.parse(body)
    } catch {
      dataPayload = body
    }
  }

  const headers = {
    ...(isFormData ? {} : { 'Content-Type': 'application/json' }),
    ...(customHeaders || {}),
  }

  try {
    const response = await api.request({
      url: path,
      method,
      data: dataPayload,
      headers,
      ...rest,
    })
    return response.data ?? null
  } catch (err) {
    if (!err?.response) {
      throw new Error('Server unreachable', { cause: err })
    }
    const data = err.response.data
    const error = new Error(data?.message || 'Request failed', { cause: err })
    error.fieldErrors = data?.errors ?? {}
    error.status = err.response.status
    throw error
  }
}

export const get = (path, options = {}) =>
  request(path, {
    method: 'GET',
    ...options,
  })

export const post = (path, body, options = {}) =>
  request(path, {
    method: 'POST',
    body,
    ...options,
  })

export const patch = (path, body, options = {}) =>
  request(path, {
    method: 'PATCH',
    body,
    ...options,
  })

export const put = (path, body, options = {}) =>
  request(path, {
    method: 'PUT',
    body,
    ...options,
  })

