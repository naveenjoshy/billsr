import assert from 'node:assert/strict'
import express from 'express'
import { uploadRateLimiter } from '../routes/upload.routes.js'

// Mounts only the limiter; the user comes from a header so each test user is separate.
function startApp() {
  const app = express()
  app.use((req, res, next) => { req.auth = { sub: req.headers['x-user'] }; next() })
  app.post('/upload', uploadRateLimiter, (req, res) => res.json({ ok: true }))
  return new Promise((resolve) => {
    const server = app.listen(0, () => resolve(server))
  })
}

describe('photo upload rate limit', () => {
  it('blocks the 21st upload from one user, but not a different user', async () => {
    const server = await startApp()
    const url = `http://localhost:${server.address().port}/upload`
    try {
      const codes = []
      for (let i = 0; i < 21; i++) {
        codes.push((await fetch(url, { method: 'POST', headers: { 'x-user': 'agent-1' } })).status)
      }
      assert.deepEqual(codes.slice(0, 20), Array(20).fill(200))
      assert.equal(codes[20], 429)

      const other = await fetch(url, { method: 'POST', headers: { 'x-user': 'agent-2' } })
      assert.equal(other.status, 200)
    } finally {
      server.close()
    }
  })
})
