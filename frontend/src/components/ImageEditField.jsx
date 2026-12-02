/**
 * Image field for edit modals: displays the previously uploaded image (or a
 * newly selected preview), lets the user upload a replacement, and optionally
 * lets them revert back to the previous image before saving.
 */
export default function ImageEditField({
  id,
  label,
  existingUrl,
  previewUrl,
  hasReplacement,
  uploading = false,
  disabled = false,
  accept,
  onChange,
  onRevert,
  alt = 'Uploaded image',
  emptyText = 'No image uploaded yet',
}) {
  const displayUrl = previewUrl || existingUrl
  const statusText = uploading
    ? 'Uploading…'
    : hasReplacement
      ? 'New image uploaded — will replace current one on save'
      : existingUrl
        ? 'Current image loaded — choose a file to change it'
        : emptyText

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <label htmlFor={id}>{label}</label>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        {displayUrl ? (
          <img
            src={displayUrl}
            alt={hasReplacement ? `New ${alt}` : `Current ${alt}`}
            style={{
              width: 68,
              height: 68,
              objectFit: 'cover',
              borderRadius: 8,
              border: '1px solid rgba(148, 163, 184, 0.35)',
              flexShrink: 0,
            }}
          />
        ) : (
          <div
            aria-hidden="true"
            style={{
              width: 68,
              height: 68,
              borderRadius: 8,
              border: '1px dashed rgba(148, 163, 184, 0.45)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: 11,
              color: '#94a3b8',
              flexShrink: 0,
              textAlign: 'center',
              padding: 4,
            }}
          >
            No image
          </div>
        )}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, flex: 1, minWidth: 180 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <input
              id={id}
              type="file"
              accept={accept}
              disabled={disabled || uploading}
              onChange={onChange}
              style={{ maxWidth: '100%' }}
            />
            {hasReplacement && onRevert && (
              <button
                type="button"
                onClick={onRevert}
                disabled={disabled || uploading}
                style={{
                  padding: '4px 10px',
                  fontSize: 12,
                  borderRadius: 6,
                  border: '1px solid rgba(148, 163, 184, 0.4)',
                  background: 'transparent',
                  color: 'inherit',
                  cursor: 'pointer',
                }}
              >
                Keep Previous
              </button>
            )}
          </div>
          <small style={{ color: '#94a3b8', fontSize: 12 }}>{statusText}</small>
        </div>
      </div>
    </div>
  )
}
