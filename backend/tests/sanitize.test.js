import assert from 'node:assert/strict'
import { requireStrictBody } from '../middleware/strictBody.js'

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

  it('keeps a lone < or > in typed text, while still removing full tags', () => {
    const middleware = requireStrictBody({ name: { type: 'string', required: true } })
    const req = { body: { name: 'Tea<Coffee <b>Shop</b> 3>2' } }
    middleware(req, createMockRes(), () => {})
    assert.equal(req.body.name, 'Tea<Coffee Shop 3>2')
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
})
