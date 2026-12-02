import { useContext } from 'react'
import UserMenu from './UserMenu'
import { UserUpdateContext } from '../context/UserUpdateContext'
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
  onLoggedOut,
  rightAction,
}) {
  const onUserUpdated = useContext(UserUpdateContext)

  const agentDisplayName = agent?.name || user?.name || ''
  const bankName = agent?.bankName || user?.bankName || ''

  return (
    <header className="agent-unified-header" aria-label="Agent Page Header">
      <div className="agent-unified-header-row">
        {/* Left Side: Brand Identity */}
        <div className="agent-unified-header-left">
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

        {/* Right Side: Optional Action + the same user card used on bank and super admin pages */}
        <div className="agent-unified-header-right">
          {rightAction}
          <UserMenu
            onLoggedOut={onLoggedOut ?? (() => { window.location.href = '/' })}
            onUserUpdated={onUserUpdated}
            subtitle={bankName}
            title={agentDisplayName}
            user={user ?? {}}
          />
        </div>
      </div>
    </header>
  )
}
