import { describe, it } from '@jest/globals'
import assert from 'node:assert/strict'
import { uploadPhoto } from '../controllers/upload.controller.js'
import { UPLOAD_PURPOSES } from '../utils/s3.js'
import { createMockRes } from './helpers.js'

// Only the rejected paths: they return before anything reaches S3.
describe('uploadPhoto input checks', () => {
  it('rejects an unknown upload purpose', async () => {
    const res = createMockRes()
    await uploadPhoto({ body: { purpose: 'not-a-purpose' }, file: { buffer: Buffer.from('x') } }, res)
    assert.equal(res.statusCode, 400)
    assert.equal(res.body.message, 'Invalid upload purpose')
  })

  it('rejects a request with no file', async () => {
    const res = createMockRes()
    await uploadPhoto({ body: { purpose: UPLOAD_PURPOSES[0] } }, res)
    assert.equal(res.statusCode, 400)
    assert.equal(res.body.message, 'Image file is required')
  })
})
