import crypto from 'node:crypto'
import { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand } from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'

export const UPLOAD_PURPOSES = ['agent_photo', 'agent_id', 'customer_photo', 'shop_photo']
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024
const SIGNED_URL_TTL_SECONDS = 60 * 60

const EXTENSIONS = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp' }

// Storage key shape: "<purpose>/<uuid>.<ext>". Each photo field accepts only its own purpose.
export const imageKeyPattern = (purpose) => new RegExp(`^${purpose}/[0-9a-f-]{36}\\.(jpg|png|gif|webp)$`)

// Empty means "no photo"; anything else must be a key uploaded for this purpose.
export const isPhotoKeyOrEmpty = (purpose, value) =>
  value == null || value === '' || (typeof value === 'string' && imageKeyPattern(purpose).test(value))

let client
const getClient = () => {
  if (!client) {
    client = new S3Client({
      region: process.env.AWS_REGION,
      // Set AWS_ENDPOINT for S3-compatible storage such as Cloudflare R2; unset means AWS.
      endpoint: process.env.AWS_ENDPOINT || undefined,
      credentials: {
        accessKeyId: process.env.AWS_ACCESS_KEY_ID,
        secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
      },
    })
  }
  return client
}

const bucket = () => process.env.AWS_BUCKET_NAME

// Checks the file's leading bytes so a renamed non-image cannot pass as an image.
export function sniffImageMime(buffer) {
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg'
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png'
  if (buffer.length >= 6 && ['GIF87a', 'GIF89a'].includes(buffer.subarray(0, 6).toString('ascii'))) return 'image/gif'
  if (buffer.length >= 12 && buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp'
  return null
}

// Returns the stored key, or null when the bytes are not a supported image.
export async function uploadImage(purpose, buffer) {
  const mime = sniffImageMime(buffer)
  if (!mime) return null
  const key = `${purpose}/${crypto.randomUUID()}.${EXTENSIONS[mime]}`
  await getClient().send(new PutObjectCommand({
    Bucket: bucket(), Key: key, Body: buffer, ContentType: mime,
  }))
  return key
}

// Returns a short-lived read URL for a stored key, or null when there is no image.
async function getImageUrl(key) {
  if (!key) return null
  return getSignedUrl(getClient(), new GetObjectCommand({ Bucket: bucket(), Key: key }), {
    expiresIn: SIGNED_URL_TTL_SECONDS,
  })
}

// Presigned URL only for a valid key of this purpose; legacy non-key values (e.g. old external links) yield null.
export async function getPhotoUrl(purpose, value) {
  if (typeof value !== 'string' || !imageKeyPattern(purpose).test(value)) return null
  return getImageUrl(value)
}

async function deleteImage(key) {
  if (!key || !bucket()) return
  try {
    await getClient().send(new DeleteObjectCommand({ Bucket: bucket(), Key: key }))
  } catch (err) {
    console.error('S3 delete error:', key, err?.message || err)
  }
}

export async function deletePhotoIfReplaced(purpose, previousKey, nextKey) {
  if (
    typeof previousKey === 'string' &&
    previousKey !== nextKey &&
    imageKeyPattern(purpose).test(previousKey)
  ) {
    await deleteImage(previousKey)
  }
}
