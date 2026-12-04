import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { sniffImageMime } from '../utils/s3.js'

describe('sniffImageMime', () => {
  it('detects real image bytes', () => {
    assert.equal(sniffImageMime(Buffer.from('89504e470d0a1a0a0000', 'hex')), 'image/png')
    assert.equal(sniffImageMime(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), 'image/jpeg')
    assert.equal(sniffImageMime(Buffer.from('GIF89a', 'latin1')), 'image/gif')
    assert.equal(sniffImageMime(Buffer.from('RIFF0000WEBPVP8 ', 'latin1')), 'image/webp')
  })

  it('returns null for non-image content, even when renamed to an image', () => {
    assert.equal(sniffImageMime(Buffer.from('<html><script>alert(1)</script>')), null)
    assert.equal(sniffImageMime(Buffer.from('%PDF-1.4')), null)
    assert.equal(sniffImageMime(Buffer.from('RIFF0000WAVEfmt ', 'latin1')), null)
    assert.equal(sniffImageMime(Buffer.alloc(0)), null)
  })
})
