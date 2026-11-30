// Convert a stored GeoJSON Point ({ coordinates: [lng, lat] }) to { lat, lng } for API responses.
export function toLatLng(location) {
  const coords = location?.coordinates
  if (!Array.isArray(coords) || coords.length < 2) return null
  const lng = Number(coords[0])
  const lat = Number(coords[1])
  return Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null
}
