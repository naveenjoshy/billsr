import { useState } from 'react'
import { googleMapsDirectionsUrl } from '../utils/maps'

/**
 * Displays a customer's saved shop GPS coordinates (with an OpenStreetMap
 * preview when available) and lets the user capture/update coordinates.
 */
export default function LocationEditField({
  latitude,
  longitude,
  onChange,
  disabled = false,
  onError,
}) {
  const [locating, setLocating] = useState(false)

  const hasCoords = Number.isFinite(latitude) && Number.isFinite(longitude)
  const mapsUrl = hasCoords ? googleMapsDirectionsUrl({ lat: latitude, lng: longitude }) : null

  const handleCaptureGps = () => {
    if (typeof navigator === 'undefined' || !('geolocation' in navigator)) {
      onError?.('Geolocation is not supported on this device.')
      return
    }
    setLocating(true)
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating(false)
        onChange(
          Number(pos.coords.latitude.toFixed(6)),
          Number(pos.coords.longitude.toFixed(6)),
        )
      },
      (err) => {
        setLocating(false)
        onError?.(`Unable to read GPS${err?.message ? `: ${err.message}` : ''}. Enable location access and retry.`)
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 },
    )
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
        <label style={{ margin: 0 }}>Shop GPS Location</label>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {mapsUrl && (
            <a
              href={mapsUrl}
              target="_blank"
              rel="noopener noreferrer"
              style={{
                fontSize: 12,
                fontWeight: 600,
                color: '#38bdf8',
                textDecoration: 'none',
              }}
            >
              Open in Maps ↗
            </a>
          )}
          <button
            type="button"
            onClick={handleCaptureGps}
            disabled={disabled || locating}
            style={{
              padding: '5px 10px',
              fontSize: 12,
              fontWeight: 600,
              borderRadius: 6,
              border: '1px solid rgba(148, 163, 184, 0.4)',
              background: 'transparent',
              color: 'inherit',
              cursor: disabled || locating ? 'not-allowed' : 'pointer',
            }}
          >
            {locating ? 'Locating…' : hasCoords ? 'Update GPS' : 'Capture GPS'}
          </button>
        </div>
      </div>

      {hasCoords ? (
        <>
          <div
            style={{
              borderRadius: 8,
              overflow: 'hidden',
              border: '1px solid rgba(148, 163, 184, 0.35)',
              height: 140,
            }}
          >
            <iframe
              title="Saved Shop GPS Location"
              src={`https://www.openstreetmap.org/export/embed.html?bbox=${longitude - 0.004},${latitude - 0.004},${longitude + 0.004},${latitude + 0.004}&layer=mapnik&marker=${latitude},${longitude}`}
              loading="lazy"
              style={{ width: '100%', height: '100%', border: 0 }}
            />
          </div>
          <small style={{ color: '#94a3b8', fontSize: 12 }}>
            📍 {Math.abs(latitude).toFixed(4)}° {latitude >= 0 ? 'N' : 'S'}, {Math.abs(longitude).toFixed(4)}° {longitude >= 0 ? 'E' : 'W'}
          </small>
        </>
      ) : (
        <small style={{ color: '#94a3b8', fontSize: 12 }}>
          No GPS location saved yet. Tap &ldquo;Capture GPS&rdquo; at the shop to save coordinates.
        </small>
      )}
    </div>
  )
}
