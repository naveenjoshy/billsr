import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { requireStrictBody, sanitizeQueryMiddleware } from '../middleware/strictBody.js'

function createMockRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code
      return this
    },
    json(payload) {
      this.body = payload
      return this
    },
  }
}

describe('input sanitization middleware', () => {
  it('strips HTML markup and control characters from req.body while preserving passwords', () => {
    const middleware = requireStrictBody({
      name: { type: 'string', required: true },
      password: { type: 'string', required: true },
      meta: { type: 'object' },
    })

    const req = {
      body: {
        name: '  <b>Alice</b>\u0000 Smith  ',
        password: 'P@ss<123> ',
        meta: { note: '<script>alert(1)</script>ok', $bad: 'drop' },
      },
    }
    const res = createMockRes()
    let nextCalled = false

    middleware(req, res, () => {
      nextCalled = true
    })

    assert.equal(nextCalled, true)
    assert.equal(req.body.name, 'Alice Smith')
    assert.equal(req.body.password, 'P@ss<123> ')
    assert.deepEqual(req.body.meta, { note: 'alert(1)ok' })
  })

  it('rejects required string fields that become empty after sanitization', () => {
    const middleware = requireStrictBody({
      reason: { type: 'string', required: true },
    })

    const req = { body: { reason: '<script></script>   ' } }
    const res = createMockRes()
    let nextCalled = false

    middleware(req, res, () => {
      nextCalled = true
    })

    assert.equal(nextCalled, false)
    assert.equal(res.statusCode, 400)
  })

  it('sanitizes req.query strings and strips Mongo operator keys', () => {
    const req = {
      query: {
        search: ' <img src=x> test\u0007 ',
        $where: 'malicious',
      },
    }
    let nextCalled = false

    sanitizeQueryMiddleware(req, {}, () => {
      nextCalled = true
    })

    assert.equal(nextCalled, true)
    assert.equal(req.query.search, 'test')
    assert.equal('$where' in req.query, false)
  })
})
