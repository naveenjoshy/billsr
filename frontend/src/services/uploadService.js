import { request } from './apiClient'

export const MAX_UPLOAD_BYTES = 2 * 1024 * 1024
export const ALLOWED_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp']

// Client-side pre-check only; the server re-validates type and size.
export function validateImageFile(file) {
  if (!file) return 'Image is required'
  if (!ALLOWED_IMAGE_TYPES.includes(file.type)) return 'Only JPG, PNG, GIF or WEBP images are allowed'
  if (file.size > MAX_UPLOAD_BYTES) return 'Image must be 2 MB or smaller'
  return null
}

// Uploads one image for a purpose ('agent_photo' | 'agent_id' | 'customer_photo' | 'shop_photo').
// Resolves to the stored storage key, to be saved in the matching photo field.
export async function uploadPhoto(purpose, file) {
  const error = validateImageFile(file)
  if (error) throw new Error(error)
  const form = new FormData()
  form.append('purpose', purpose)
  form.append('file', file)
  const data = await request('/api/uploads', { method: 'POST', body: form })
  return data.key
}
