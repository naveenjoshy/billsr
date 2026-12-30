import './AgentBottomNav.css'
import navHomeIcon from '../assets/Agents/Images/nav-home.svg'
import navTransactIcon from '../assets/Agents/Images/nav-transact.svg'
import navCustomersIcon from '../assets/Agents/Images/nav-customers.svg'
import navRoutesIcon from '../assets/Agents/Images/nav-routes.svg'
import navLedgerIcon from '../assets/Agents/Images/nav-ledger.svg'

/**
 * Unified Agent Bottom Navigation Bar
 * Ensures 100% identical styling, icons, spacing, and interaction states
 * across all Agent screens (Home, Transact, Customers, Routes, Ledger).
 */
export default function AgentBottomNav({
  activeTab = 'home',
  onNavigateHome,
  onNavigateTransact,
  onNavigateCustomers,
  onNavigateRoutes,
  onNavigateLedger,
}) {
  const navItems = [
    {
      id: 'home',
      label: 'Home',
      icon: navHomeIcon,
      onClick: onNavigateHome,
    },
    {
      id: 'transact',
      label: 'Transact',
      icon: navTransactIcon,
      onClick: onNavigateTransact,
    },
    {
      id: 'customers',
      label: 'Customers',
      icon: navCustomersIcon,
      onClick: onNavigateCustomers,
    },
    {
      id: 'routes',
      label: 'Routes',
      icon: navRoutesIcon,
      onClick: onNavigateRoutes,
    },
    {
      id: 'ledger',
      label: 'Ledger',
      icon: navLedgerIcon,
      onClick: onNavigateLedger,
    },
  ]

  return (
    <nav className="agent-unified-bottom-nav" aria-label="Agent Navigation">
      {navItems.map((item) => {
        const isActive = activeTab === item.id

        return (
          <button
            key={item.id}
            type="button"
            className={`agent-unified-nav-btn ${isActive ? 'is-active' : ''}`}
            // Handlers take optional values such as a customer ID, so the click event must not reach them.
            onClick={() => item.onClick?.()}
            aria-current={isActive ? 'page' : undefined}
          >
            <div className="agent-unified-nav-icon-wrap">
              <img
                src={item.icon}
                alt=""
                className="agent-unified-nav-icon"
                width="20"
                height="20"
              />
            </div>
            <span className="agent-unified-nav-label">{item.label}</span>
          </button>
        )
      })}
    </nav>
  )
}
