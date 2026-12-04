import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { hasImageSignature } from '../middleware/upload.js'

describe('hasImageSignature', () => {
  it('accepts real image bytes for the declared type', () => {
    assert.equal(hasImageSignature('image/png', Buffer.from('89504e470d0a1a0a0000', 'hex')), true)
    assert.equal(hasImageSignature('image/jpeg', Buffer.from([0xff, 0xd8, 0xff, 0xe0])), true)
    assert.equal(hasImageSignature('image/gif', Buffer.from('GIF89a', 'latin1')), true)
    assert.equal(hasImageSignature('image/webp', Buffer.from('RIFF0000WEBPVP8 ', 'latin1')), true)
  })

  it('rejects non-image content that declares an image mimetype', () => {
    assert.equal(hasImageSignature('image/png', Buffer.from('<html><script>alert(1)</script>')), false)
    assert.equal(hasImageSignature('image/jpeg', Buffer.from('%PDF-1.4')), false)
    assert.equal(hasImageSignature('image/webp', Buffer.from('RIFF0000WAVEfmt ', 'latin1')), false)
  })

  it('rejects an unknown mimetype and an empty buffer', () => {
    assert.equal(hasImageSignature('text/html', Buffer.from('<html>')), false)
    assert.equal(hasImageSignature('image/png', Buffer.alloc(0)), false)
  })
})
