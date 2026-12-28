import { describe, it, beforeAll, afterEach } from '@jest/globals'
import assert from 'node:assert/strict'

let createApp
beforeAll(async () => {
  ;({ createApp } = await import('../app.js'))
})

describe('trust proxy hop count', () => {
  const original = process.env.TRUST_PROXY_HOPS
  afterEach(() => {
    if (original === undefined) delete process.env.TRUST_PROXY_HOPS
    else process.env.TRUST_PROXY_HOPS = original
  })

  it('defaults to one proxy hop, as before', () => {
    delete process.env.TRUST_PROXY_HOPS
    assert.equal(createApp().get('trust proxy'), 1)
  })

  it('uses the configured number of hops, for example Cloudflare then Nginx', () => {
    process.env.TRUST_PROXY_HOPS = '2'
    assert.equal(createApp().get('trust proxy'), 2)
  })
})
