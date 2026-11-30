// Google Maps directions link for a shop location ({ lat, lng }); null when no coordinates were captured.
export function googleMapsDirectionsUrl(location) {
  if (!location || !Number.isFinite(location.lat) || !Number.isFinite(location.lng)) return null
  return `https://www.google.com/maps/dir/?api=1&destination=${location.lat},${location.lng}`
}
