import assert from 'node:assert/strict'
import request from 'supertest'
import { createApp } from '../app.js'

it('refuses other languages and emoji anywhere in a request body', async () => {
  const app = createApp()
  const send = (path, body) => request(app).post(path).send(body)
  for (const body of [{ name: '\u0D30\u0D3E\u0D27' }, { user: { name: 'Ravi \u{1F600}' } }, { fields: [{ field_name: 'Jos\u00e9' }] }]) {
    const res = await send('/api/anything', body)
    assert.equal(res.status, 400)
    assert.match(res.body.message, /English only/)
  }
  // Plain English goes on to routing, as does an existing password being typed to sign in.
  assert.equal((await send('/api/anything', { address: "12, St. John's Rd #4\nKochi" })).status, 404)
  assert.doesNotMatch((await send('/api/auth/login', { password: '\u0D30' })).body.message, /English only/)
})
