import { useState, useEffect, useMemo } from 'react'
import { TRANSACTION_CHANGE_EVENTS, useSocketEvent } from '../hooks/useSocketEvent'
import { getAgentHome, createAgentRoute, setAgentRouteCustomers } from '../services/agentService'
import { useToast } from '../context/ToastContext'
import { usePersistedRouteId } from '../hooks/usePersistedRouteId'
import AgentBottomNav from '../components/AgentBottomNav'
import AgentHeader from '../components/AgentHeader'
import routesIcon from '../assets/Agents/Images/nav-routes.svg'
import './AgentCollectionRoutePage.css'
import { Loader } from '../components/Loader'

export default function AgentCollectionRoutePage({
  user,
  onNavigateHome,
  onNavigateTransact,
  onNavigateCustomers,
  onNavigateLedger,
}) {
  const { toast } = useToast()
  const [data, setData] = useState(null)
  const [isLoading, setIsLoading] = useState(true)
  const [isBusy, setIsBusy] = useState(false)
  const [selectedRouteId, setSelectedRouteId] = usePersistedRouteId(user)
  const [createModalOpen, setCreateModalOpen] = useState(false)
  const [newName, setNewName] = useState('')
  const [newDescription, setNewDescription] = useState('')

  const reload = () => getAgentHome().then(setData)

  // Raised by the Retry button to load again.
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    reload()
      .catch((err) => toast.error(err instanceof Error ? err.message : 'Unable to load routes.', 'Load Error'))
      .finally(() => setIsLoading(false))
  }, [toast, attempt])

  const routes = useMemo(() => data?.routes || [], [data])
  const selectedRoute = routes.find((r) => r._id === selectedRouteId) || routes[0] || null

  const customerById = useMemo(
    () => new Map((data?.customers || []).map((c) => [String(c._id), c])),
    [data],
  )
  // Route order; ids of customers no longer assigned to this agent are skipped
  const orderedCustomers = (selectedRoute?.customerIds || [])
    .map((id) => customerById.get(id))
    .filter(Boolean)
  const orderedIds = orderedCustomers.map((c) => String(c._id))

  const routeNameByCustomer = useMemo(() => {
    const map = new Map()
    routes.forEach((r) => r.customerIds.forEach((id) => map.set(id, r.name)))
    return map
  }, [routes])

  const availableCustomers = (data?.customers || [])
    .filter((c) => !orderedIds.includes(String(c._id)))
    .sort((a, b) => (a.name || '').localeCompare(b.name || '', undefined, { sensitivity: 'base' }))

  const saveOrder = async (nextIds) => {
    if (!selectedRoute) return
    setIsBusy(true)
    try {
      await setAgentRouteCustomers(selectedRoute._id, nextIds)
      await reload()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to save route.', 'Route Error')
    } finally {
      setIsBusy(false)
    }
  }

  const moveCustomer = (index, step) => {
    const next = [...orderedIds]
    const target = index + step
    if (target < 0 || target >= next.length) return
      ;[next[index], next[target]] = [next[target], next[index]]
    saveOrder(next)
  }

  const handleCreateRoute = async (e) => {
    e.preventDefault()
    const name = newName.trim()
    if (!name) {
      toast.error('Enter a route name.', 'Route Name Required')
      return
    }
    setIsBusy(true)
    try {
      const res = await createAgentRoute({ name, description: newDescription.trim() })
      setNewName('')
      setNewDescription('')
      setSelectedRouteId(res.route._id)
      setCreateModalOpen(false)
      await reload()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to create route.', 'Route Error')
    } finally {
      setIsBusy(false)
    }
  }

  // Totals and balances on this page depend on receipts, so reload when a receipt's status changes.
  useSocketEvent(
    TRANSACTION_CHANGE_EVENTS,
    () => {
      reload()
    },
    { debounceMs: 300 },
  )

  return (
    <div className="route-shell">
      <div className="route-container">
        <AgentHeader subtitle="Collection Routes" user={user} agent={data?.agent} onNavigateHome={onNavigateHome} />

        <main className="route-main">
          {isLoading ? (
            <Loader />
          ) : (
            <>
              {!data ? (
                <section className="route-card route-empty-state">
                  <h2 className="route-card-title">Couldn&apos;t load routes</h2>
                  <p className="route-empty">Check your connection and try again.</p>
                  <button
                    type="button"
                    className="route-primary-btn"
                    onClick={() => {
                      setIsLoading(true)
                      setAttempt((n) => n + 1)
                    }}
                  >
                    Retry
                  </button>
                </section>
              ) : routes.length === 0 ? (
                <section className="route-card route-empty-state">
                  <img src={routesIcon} alt="" width="32" height="32" />
                  <h2 className="route-card-title">No routes yet</h2>
                  <p className="route-empty">Create a route to set the order you collect from your customers.</p>
                  <button type="button" className="route-primary-btn" onClick={() => setCreateModalOpen(true)}>
                    + Create Route
                  </button>
                </section>
              ) : (
                <section className="route-card">
                  <div className="route-head-row">
                    <h2 className="route-card-title">My Routes</h2>
                    <button
                      type="button"
                      className="route-primary-btn route-new-btn"
                      onClick={() => setCreateModalOpen(true)}
                    >
                      + Create Route
                    </button>
                  </div>
                  <select
                    className="route-select"
                    value={selectedRoute?._id || ''}
                    onChange={(e) => setSelectedRouteId(e.target.value)}
                    aria-label="Select route"
                  >
                    {routes.map((r) => (
                      <option key={r._id} value={r._id}>
                        {r.name} ({r.customerIds.length})
                      </option>
                    ))}
                  </select>
                </section>
              )}

              {selectedRoute && (
                <>
                  <section className="route-card">
                    <h2 className="route-card-title">{selectedRoute.name}</h2>
                    {selectedRoute.description && <p className="route-description">{selectedRoute.description}</p>}
                    <h3 className="route-subtitle">Collection order ({orderedCustomers.length})</h3>
                    {orderedCustomers.length === 0 ? (
                      <p className="route-empty">No customers added yet. Add customers below.</p>
                    ) : (
                      <ol className="route-order-list">
                        {orderedCustomers.map((c, index) => (
                          <li key={c._id} className="route-order-item">
                            <span className="route-serial">{index + 1}</span>
                            <div className="route-customer-info">
                              <strong>{c.name}</strong>
                              {c.shopName && <small>{c.shopName}</small>}
                            </div>
                            <div className="route-order-actions">
                              <button
                                type="button"
                                aria-label={`Move ${c.name} up`}
                                disabled={isBusy || index === 0}
                                onClick={() => moveCustomer(index, -1)}
                              >
                                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7" /></svg>
                              </button>
                              <button
                                type="button"
                                aria-label={`Move ${c.name} down`}
                                disabled={isBusy || index === orderedCustomers.length - 1}
                                onClick={() => moveCustomer(index, 1)}
                              >
                                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 5v14M19 12l-7 7-7-7" /></svg>
                              </button>
                              <button
                                type="button"
                                className="route-remove-btn"
                                aria-label={`Remove ${c.name} from route`}
                                disabled={isBusy}
                                onClick={() => saveOrder(orderedIds.filter((id) => id !== String(c._id)))}
                              >
                                ✕
                              </button>
                            </div>
                          </li>
                        ))}
                      </ol>
                    )}
                  </section>

                  <section className="route-card">
                    <h3 className="route-subtitle">Add Customers</h3>
                    {availableCustomers.length === 0 ? (
                      <p className="route-empty">All your customers are on this route.</p>
                    ) : (
                      <ul className="route-add-list">
                        {availableCustomers.map((c) => {
                          const otherRoute = routeNameByCustomer.get(String(c._id))
                          return (
                            <li key={c._id} className="route-add-item">
                              <div className="route-customer-info">
                                <strong>{c.name}</strong>
                                {c.shopName && <small>{c.shopName}</small>}
                                {otherRoute && <small className="route-moving">On {otherRoute}, moves here</small>}
                              </div>
                              <button
                                type="button"
                                className="route-primary-btn"
                                disabled={isBusy}
                                onClick={() => saveOrder([...orderedIds, String(c._id)])}
                              >
                                Add
                              </button>
                            </li>
                          )
                        })}
                      </ul>
                    )}
                  </section>
                </>
              )}
            </>
          )}
        </main>

        <AgentBottomNav
          activeTab="routes"
          onNavigateHome={onNavigateHome}
          onNavigateTransact={onNavigateTransact}
          onNavigateCustomers={onNavigateCustomers}
          onNavigateRoutes={() => { }}
          onNavigateLedger={onNavigateLedger}
        />

        {createModalOpen && (
          <div
            className="route-modal-backdrop"
            onClick={() => {
              if (!isBusy) setCreateModalOpen(false)
            }}
          >
            <div
              className="route-modal-card"
              role="dialog"
              aria-modal="true"
              aria-labelledby="create-route-title"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="route-modal-header">
                <h3 id="create-route-title">Create Route</h3>
                <button
                  type="button"
                  className="route-modal-close"
                  aria-label="Close create route modal"
                  disabled={isBusy}
                  onClick={() => setCreateModalOpen(false)}
                >
                  ✕
                </button>
              </div>
              <form className="route-form" onSubmit={handleCreateRoute}>
                <label className="route-modal-label" htmlFor="new-route-name">Route Name</label>
                <input
                  id="new-route-name"
                  type="text"
                  placeholder="Enter route name"
                  value={newName}
                  maxLength={80}
                  onChange={(e) => setNewName(e.target.value)}
                  required
                />
                <label className="route-modal-label" htmlFor="new-route-desc">Description</label>
                <input
                  id="new-route-desc"
                  type="text"
                  placeholder="Description (optional)"
                  value={newDescription}
                  maxLength={200}
                  onChange={(e) => setNewDescription(e.target.value)}
                />
                <div className="route-modal-actions">
                  <button
                    type="button"
                    className="route-secondary-btn"
                    disabled={isBusy}
                    onClick={() => setCreateModalOpen(false)}
                  >
                    Cancel
                  </button>
                  <button type="submit" className="route-primary-btn" disabled={isBusy}>
                    {isBusy ? 'Saving…' : 'Save'}
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
