import { lazy, useCallback, useEffect } from 'react'
import { useDispatch, useSelector } from 'react-redux'
import {
  checkSession,
  loggedOut,
  setAccessMessage,
  setCurrentUser,
} from './store/authSlice'
import { resetBankNavigation, setBankNavigation } from './store/uiSlice'
import LoginPage from './pages/LoginPage'
// Role screens load on demand so the login page does not download the whole app.
const SuperAdminHomePage = lazy(() => import('./pages/SuperAdminHomePage'))
const BankHomePage = lazy(() => import('./pages/BankHomePage'))
const BankAgentManagementPage = lazy(() => import('./pages/BankAgentManagementPage'))
const BankTransactionLedgerPage = lazy(() => import('./pages/BankTransactionLedgerPage'))
const BankSchemesReceiptsPage = lazy(() => import('./pages/BankSchemesReceiptsPage'))
const BankHandoverSummaryPage = lazy(() => import('./pages/BankHandoverSummaryPage'))
const BankCustomersPage = lazy(() => import('./pages/BankCustomersPage'))
const BankGovernancePage = lazy(() => import('./pages/BankGovernancePage'))
const AgentHomePage = lazy(() => import('./pages/AgentHomePage'))
import { UserUpdateContext } from './context/UserUpdateContext'
import { clearAgentSnapshots, isSignedOutResult } from './utils/offlineCollections'
import { AGENT_IDLE_LIMIT_MS, IDLE_LIMIT_MS, startIdleWatch } from './utils/idleWatch'
import { LOGIN_EXPIRED_EVENT } from './services/apiClient'
import { connectSocket, disconnectSocket, signOutIdle, IDLE_LOGOUT_EVENT } from './services/socketClient'
import { useSocketEvent } from './hooks/useSocketEvent'
import './App.css'
import { Loader } from './components/Loader'

function App() {
  const dispatch = useDispatch()
  const { currentUser, isCheckingSession, accessMessage } = useSelector((state) => state.auth)
  const { bankView, ledgerFilters } = useSelector((state) => state.ui)

  const handleBankNavigate = useCallback(
    (view, params = null) => {
      dispatch(setBankNavigation({ view, params }))
    },
    [dispatch],
  )

  const handleUserUpdated = useCallback(
    (user) => {
      dispatch(setCurrentUser(user))
    },
    [dispatch],
  )

  useEffect(() => {
    // Only a server "not signed in" answer clears the offline copy. A network error leaves it alone.
    dispatch(checkSession()).then((action) => {
      if (isSignedOutResult(action)) clearAgentSnapshots()
    })
  }, [dispatch])

  const handleLoggedOut = useCallback(() => {
    disconnectSocket()
    clearAgentSnapshots()
    dispatch(resetBankNavigation())
    dispatch(loggedOut())
  }, [dispatch])

  const isAuthenticated = Boolean(currentUser && !currentUser.mustChangePassword)

  useEffect(() => {
    if (isAuthenticated) {
      connectSocket()
    } else {
      disconnectSocket()
    }
    return () => disconnectSocket()
  }, [isAuthenticated])

  const idleLimitMs = currentUser?.role === 'Agent' ? AGENT_IDLE_LIMIT_MS : IDLE_LIMIT_MS
  useEffect(() => {
    if (!isAuthenticated) return undefined
    return startIdleWatch(signOutIdle, { limitMs: idleLimitMs })
  }, [isAuthenticated, idleLimitMs])

  useEffect(() => {
    const onIdle = () => {
      handleLoggedOut()
      dispatch(setAccessMessage('Signed out because the app was not used. Please sign in again.'))
    }
    window.addEventListener(IDLE_LOGOUT_EVENT, onIdle)
    return () => window.removeEventListener(IDLE_LOGOUT_EVENT, onIdle)
  }, [dispatch, handleLoggedOut])

  // The saved customer list is kept, unlike a sign-out.
  useEffect(() => {
    const onExpired = () => {
      disconnectSocket()
      dispatch(resetBankNavigation())
      dispatch(loggedOut())
      dispatch(setAccessMessage('Your sign-in ended. Please sign in again.'))
    }
    window.addEventListener(LOGIN_EXPIRED_EVENT, onExpired)
    return () => window.removeEventListener(LOGIN_EXPIRED_EVENT, onExpired)
  }, [dispatch])

  useSocketEvent('session:revoked', (payload) => {
    handleLoggedOut()
    if (payload?.reason) {
      dispatch(setAccessMessage(payload.reason))
    }
  })

  if (isCheckingSession) {
    return (
      <main className="login-page">
        <Loader />
      </main>
    )
  }

  const session = currentUser?.mustChangePassword ? null : currentUser

  if (session?.role === 'Superadmin') {
    return (
      <SuperAdminHomePage
        onLoggedOut={handleLoggedOut}
        onUserUpdated={handleUserUpdated}
        user={currentUser}
      />
    )
  }

  if (session?.role === 'Bank') {
    if (bankView === 'agents') {
      return (
        <BankAgentManagementPage
          onNavigate={handleBankNavigate}
          onLoggedOut={handleLoggedOut}
          onUserUpdated={handleUserUpdated}
          user={currentUser}
        />
      )
    }

    if (bankView === 'ledger' || bankView === 'cancellations') {
      return (
        <BankTransactionLedgerPage
          key={`${bankView}-${ledgerFilters?.agent || 'all'}`}
          activeView={bankView}
          initialFilters={ledgerFilters}
          onNavigate={handleBankNavigate}
          onLoggedOut={handleLoggedOut}
          onUserUpdated={handleUserUpdated}
          user={currentUser}
        />
      )
    }

    if (bankView === 'customers') {
      return (
        <BankCustomersPage
          onNavigate={handleBankNavigate}
          onLoggedOut={handleLoggedOut}
          onUserUpdated={handleUserUpdated}
          user={currentUser}
        />
      )
    }

    if (bankView === 'schemes') {
      return (
        <BankSchemesReceiptsPage
          onNavigate={handleBankNavigate}
          onLoggedOut={handleLoggedOut}
          onUserUpdated={handleUserUpdated}
          user={currentUser}
        />
      )
    }

    if (bankView === 'compliance' || bankView === 'settings') {
      return (
        <BankGovernancePage
          key={bankView}
          activeView={bankView}
          onNavigate={handleBankNavigate}
          onLoggedOut={handleLoggedOut}
          onUserUpdated={handleUserUpdated}
          user={currentUser}
        />
      )
    }

    if (bankView === 'handovers') {
      return (
        <BankHandoverSummaryPage
          onNavigate={handleBankNavigate}
          onLoggedOut={handleLoggedOut}
          onUserUpdated={handleUserUpdated}
          user={currentUser}
        />
      )
    }

    return (
      <BankHomePage
        onNavigate={handleBankNavigate}
        onLoggedOut={handleLoggedOut}
        onUserUpdated={handleUserUpdated}
        user={currentUser}
      />
    )
  }

  if (session?.role === 'Agent') {
    return (
      <UserUpdateContext.Provider value={handleUserUpdated}>
        <AgentHomePage
          onLoggedOut={handleLoggedOut}
          user={currentUser}
        />
      </UserUpdateContext.Provider>
    )
  }

  return (
    <LoginPage
      accessMessage={accessMessage}
      pendingUser={currentUser?.mustChangePassword ? currentUser : null}
      onAuthenticated={(user) => {
        dispatch(setAccessMessage(''))
        dispatch(setCurrentUser(user))
      }}
    />
  )
}

export default App
