import assert from 'node:assert/strict'
import { isRealImage } from '../middleware/upload.js'

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d])
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10])
const GIF = Buffer.from('GIF89a\x01\x00\x01\x00', 'latin1')
const WEBP = Buffer.from('RIFF\x24\x00\x00\x00WEBPVP8 ', 'latin1')
const TEXT = Buffer.from('<html><script>alert(1)</script></html>')

describe('isRealImage checks the bytes, not only the label', () => {
  it('accepts each image type when the bytes match its label', () => {
    assert.equal(isRealImage(PNG, 'image/png'), true)
    assert.equal(isRealImage(JPEG, 'image/jpeg'), true)
    assert.equal(isRealImage(GIF, 'image/gif'), true)
    assert.equal(isRealImage(WEBP, 'image/webp'), true)
  })

  it('rejects a text file labelled as an image', () => {
    assert.equal(isRealImage(TEXT, 'image/jpeg'), false)
    assert.equal(isRealImage(TEXT, 'image/png'), false)
  })

  it('rejects an image whose bytes are a different type than its label', () => {
    assert.equal(isRealImage(PNG, 'image/jpeg'), false)
    assert.equal(isRealImage(JPEG, 'image/png'), false)
  })

  it('rejects a label that is not an allowed image type', () => {
    assert.equal(isRealImage(PNG, 'image/svg+xml'), false)
    assert.equal(isRealImage(PNG, undefined), false)
  })
})
