import { Customer } from '../models/Customer.js'

const PHOTO_FIELDS = ['customer_photo_url', 'shop_photo_url', 'pending_update.customer_photo_url', 'pending_update.shop_photo_url']

// A stored photo belongs to one customer. Replacing or rejecting it deletes the file, so no other record may point at it.
export async function isPhotoUsedByAnother(keys, customerId = null) {
  const used = keys.filter(Boolean)
  if (!used.length) return false
  return Boolean(await Customer.exists({
    ...(customerId && { _id: { $ne: customerId } }),
    $or: PHOTO_FIELDS.map((field) => ({ [field]: { $in: used } })),
  }))
}

export const PHOTO_IN_USE_MESSAGE = 'This photo already belongs to another customer. Please upload a new one.'
