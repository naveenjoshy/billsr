import { useCallback, useEffect } from 'react'
import { useDispatch, useSelector } from 'react-redux'
import {
  checkSession,
  loggedOut,
  setAccessMessage,
  setCurrentUser,
} from './store/authSlice'
import { resetBankNavigation, setBankNavigation } from './store/uiSlice'
import LoginPage from './pages/LoginPage'
import SuperAdminHomePage from './pages/SuperAdminHomePage'
import BankHomePage from './pages/BankHomePage'
import BankAgentManagementPage from './pages/BankAgentManagementPage'
import BankTransactionLedgerPage from './pages/BankTransactionLedgerPage'
import BankSchemesReceiptsPage from './pages/BankSchemesReceiptsPage'
import BankHandoverSummaryPage from './pages/BankHandoverSummaryPage'
import BankCustomersPage from './pages/BankCustomersPage'
import AgentHomePage from './pages/AgentHomePage'
import { UserUpdateContext } from './context/UserUpdateContext'
import './App.css'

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
    dispatch(checkSession())
  }, [dispatch])

  const handleLoggedOut = useCallback(() => {
    dispatch(resetBankNavigation())
    dispatch(loggedOut())
  }, [dispatch])

  if (isCheckingSession) {
    return (
      <main className="login-page">
        <p role="status">Checking administrator session...</p>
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
