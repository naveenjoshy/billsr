import { describe, it, beforeAll, expect } from '@jest/globals'
import request from 'supertest'

// Routes that do not need a database: the app is built without connecting to MongoDB.
let createApp
let app

beforeAll(async () => {
  process.env.JWT_SECRET ??= 'test-jwt-secret'
  process.env.OTP_SECRET ??= 'test-otp-secret'
  process.env.NODE_ENV = 'development'
  ;({ createApp } = await import('../app.js'))
  app = createApp()
})

describe('health and docs', () => {
  it('GET /health reports healthy with the database disconnected', async () => {
    const res = await request(app).get('/health')
    expect(res.status).toBe(200)
    expect(res.body.status).toBe('healthy')
    expect(res.body.database).toBe('disconnected')
  })

  it('keeps the Swagger UI off when NODE_ENV is not set to development', async () => {
    const saved = process.env.NODE_ENV
    delete process.env.NODE_ENV
    try {
      const res = await request(createApp()).get('/api/docs/')
      expect(res.status).toBe(404)
    } finally {
      process.env.NODE_ENV = saved
    }
  })

  it('GET /api/docs serves the Swagger UI page', async () => {
    const res = await request(app).get('/api/docs/')
    expect(res.status).toBe(200)
    expect(res.text).toContain('Billsr API')
  })
})

describe('error handling', () => {
  it('returns 404 with a JSON message for an unknown path', async () => {
    const res = await request(app).get('/api/does-not-exist')
    expect(res.status).toBe(404)
    expect(res.body).toEqual({ message: 'Resource not found' })
  })

  it('returns 400 with a safe message for malformed JSON', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .set('Content-Type', 'application/json')
      .send('{"username": ')
    expect(res.status).toBe(400)
    expect(res.body).toEqual({ message: 'Invalid JSON payload' })
  })
})

describe('authentication guard', () => {
  it('rejects a protected bank route with no token', async () => {
    const res = await request(app).get('/api/bank/dashboard')
    expect(res.status).toBe(401)
  })

  it('rejects a protected route with a malformed bearer token', async () => {
    const res = await request(app)
      .get('/api/bank/dashboard')
      .set('Authorization', 'Bearer not-a-real-token')
    expect(res.status).toBe(401)
  })
})
