import { useState, useRef, useEffect } from 'react'
import { logoutUser } from '../services/authService'
import { useTheme } from '../context/ThemeContext'
import { useToast } from '../context/ToastContext'
import './AgentHeader.css'

/**
 * Unified Agent Page Header
 * Adopts the exact high-fidelity brand & profile header from Home Page
 * and standardizes it across all Agent screens.
 */
export default function AgentHeader({
  subtitle = 'Dashboard',
  user,
  agent,
  onNavigateHome,
  onNavigateBack,
  onLoggedOut,
  rightAction,
}) {
  const [menuOpen, setMenuOpen] = useState(false)
  const menuRef = useRef(null)
  const { theme, toggleTheme } = useTheme()
  const { toast } = useToast()

  const agentDisplayName = agent?.name || user?.name || 'Collection Agent'
  const agentId = agent?.userID || user?.userID || 'AGT-1021'
  const bankName = agent?.bankName || user?.bankName || 'Devicolam Taluk Agrl & Rural Development Bank'
  const userEmail = user?.email || 'agent@dvlmbank.com'

  const initials =
    agentDisplayName
      .split(' ')
      .filter(Boolean)
      .map((w) => w[0])
      .slice(0, 2)
      .join('')
      .toUpperCase() || 'CA'

  // Close dropdown menu on click outside or escape key
  useEffect(() => {
    if (!menuOpen) return undefined
    const handleClose = (e) => {
      if (e.type === 'keydown' ? e.key === 'Escape' : !menuRef.current?.contains(e.target)) {
        setMenuOpen(false)
      }
    }
    document.addEventListener('mousedown', handleClose)
    document.addEventListener('keydown', handleClose)
    return () => {
      document.removeEventListener('mousedown', handleClose)
      document.removeEventListener('keydown', handleClose)
    }
  }, [menuOpen])

  const handleLogout = async () => {
    try {
      await logoutUser()
      if (onLoggedOut) {
        onLoggedOut()
      } else {
        window.location.href = '/'
      }
    } catch {
      if (onLoggedOut) {
        onLoggedOut()
      } else {
        window.location.href = '/'
      }
    }
  }

  const handleBack = onNavigateBack || onNavigateHome

  return (
    <header className="agent-unified-header" aria-label="Agent Page Header">
      <div className="agent-unified-header-row">
        {/* Left Side: Back action (if secondary page) + Brand Identity */}
        <div className="agent-unified-header-left">
          {handleBack && (
            <button
              type="button"
              className="agent-unified-back-btn"
              onClick={handleBack}
              aria-label="Back to Home Dashboard"
              title="Return to Home Dashboard"
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="15 18 9 12 15 6" />
              </svg>
            </button>
          )}

          <div className="agent-unified-brand">
            <div className="agent-unified-brand-mark">
              <span className="agent-unified-brand-letter">B</span>
            </div>
            <div className="agent-unified-brand-text">
              <div className="agent-unified-brand-title-wrap">
                <span className="agent-unified-brand-name">Billsr</span>
                <span className="agent-unified-role-pill">AGENT</span>
              </div>
              <span className="agent-unified-brand-sub">{subtitle}</span>
            </div>
          </div>
        </div>

        {/* Right Side: Optional Action + Profile Menu (Exact Home Style) */}
        <div className="agent-unified-header-right">
          {rightAction}

          <div className="agent-unified-profile-section" ref={menuRef}>
            <button
              type="button"
              className="agent-unified-profile-btn"
              onClick={() => setMenuOpen((prev) => !prev)}
              aria-expanded={menuOpen}
              aria-label="Agent options menu"
            >
              <span className="agent-unified-profile-name">{agentDisplayName}</span>
              <div className="agent-unified-avatar-wrap">
                <div className="agent-unified-avatar">
                  <span>{initials}</span>
                </div>
                <span className="agent-unified-online-dot" />
              </div>
            </button>

            {menuOpen && (
              <div className="agent-unified-dropdown-menu" role="menu">
                <div className="agent-unified-dropdown-head">
                  <strong>{agentDisplayName}</strong>
                  <span>{userEmail}</span>
                  <small>Agent ID: {agentId} • {bankName}</small>
                </div>
                <button
                  type="button"
                  className="agent-unified-dropdown-item"
                  onClick={() => {
                    toggleTheme()
                    toast.info(
                      `Theme set to ${theme === 'dark' ? 'Light' : 'Dark'} Mode`,
                      'Theme Updated',
                      2000,
                    )
                  }}
                  role="menuitem"
                >
                  <span>{theme === 'dark' ? '☀️ Light Mode' : '🌙 Dark Mode'}</span>
                  <span className="agent-unified-theme-state">
                    {theme === 'dark' ? 'Dark' : 'Light'}
                  </span>
                </button>
                <button
                  type="button"
                  className="agent-unified-dropdown-item agent-unified-logout-btn"
                  onClick={handleLogout}
                  role="menuitem"
                >
                  Log out
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </header>
  )
}
