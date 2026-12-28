import { describe, it, expect } from '@jest/globals'
import request from 'supertest'
import { createApp } from '../app.js'

describe('security headers', () => {
  it('sends helmet headers on API responses', async () => {
    const res = await request(createApp()).get('/health')
    expect(res.status).toBe(200)
    expect(res.headers['x-content-type-options']).toBe('nosniff')
    expect(res.headers['x-frame-options']).toBeDefined()
    expect(res.headers['strict-transport-security']).toBeDefined()
  })
})
