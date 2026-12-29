import { describe, it, expect, vi } from 'vitest'
import axios from 'axios'

vi.mock('./socketClient', () => ({ connectSocket: vi.fn() }))

import { api, request, LOGIN_EXPIRED_EVENT } from './apiClient'

const refuse = (config) => Promise.reject(Object.assign(new Error('401'), { config, response: { status: 401, data: {} } }))

describe('apiClient', () => {
  it('announces an ended login and keeps the 401 on every waiting request', async () => {
    const dispatchEvent = vi.fn()
    vi.stubGlobal('window', { dispatchEvent })
    api.defaults.adapter = refuse
    vi.spyOn(axios, 'post').mockImplementation(() => refuse({ url: '/api/auth/refresh' }))

    const results = await Promise.allSettled([request('/api/agent/home'), request('/api/agent/transact', { method: 'POST' })])

    expect(results.map((r) => r.reason.status)).toEqual([401, 401])
    expect(dispatchEvent.mock.calls.map(([event]) => event.type)).toEqual([LOGIN_EXPIRED_EVENT])
    vi.unstubAllGlobals()
  })
})
