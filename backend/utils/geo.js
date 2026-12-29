// Convert a stored GeoJSON Point ({ coordinates: [lng, lat] }) to { lat, lng } for API responses.
export function toLatLng(location) {
  const coords = location?.coordinates
  if (!Array.isArray(coords) || coords.length < 2) return null
  const lng = Number(coords[0])
  const lat = Number(coords[1])
  return Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null
}

const toFiniteNumber = (v) => (typeof v === 'number' || (typeof v === 'string' && v.trim() !== '') ? Number(v) : NaN)
const isGiven = (v) => v !== undefined && v !== null && String(v).trim() !== ''

// Reads a latitude/longitude pair from a request. Neither given: {}. Otherwise { location } or { error }.
export function parseLocation(latitude, longitude) {
  if (!isGiven(latitude) && !isGiven(longitude)) return {}
  const lat = toFiniteNumber(latitude)
  const lng = toFiniteNumber(longitude)
  if (!Number.isFinite(lat) || lat < -90 || lat > 90) return { error: 'Valid GPS latitude is required.' }
  if (!Number.isFinite(lng) || lng < -180 || lng > 180) return { error: 'Valid GPS longitude is required.' }
  return { location: { type: 'Point', coordinates: [lng, lat] } }
}
