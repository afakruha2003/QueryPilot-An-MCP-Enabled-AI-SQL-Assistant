import { useEffect, useState } from 'react'
import { api } from './api.js'
import PasswordPage from './pages/PasswordPage.jsx'
import RecoveryPage from './pages/RecoveryPage.jsx'
import AppShell from './components/AppShell.jsx'
import LoginPage from './pages/LoginPage.jsx'
import DashboardPage from './pages/DashboardPage.jsx'
import RetailDataPage from './pages/RetailDataPage.jsx'
import AssistantPage from './pages/AssistantPage.jsx'
import AdminFormsPage from './pages/AdminFormsPage.jsx'
import EmployeeManagementPage from './pages/EmployeeManagementPage.jsx'
import AuditRecordsPage from './pages/AuditRecordsPage.jsx'

const pages = {
  Dashboard: DashboardPage,
  'Change password': PasswordPage,
  'Retail data': RetailDataPage,
  'AI assistant': AssistantPage,
  'Retail record forms': AdminFormsPage,
  'Employee management': EmployeeManagementPage,
  'Business audit records': AuditRecordsPage,
}
const adminPages = new Set(['Retail record forms', 'Employee management', 'Business audit records'])

export default function App() {
  const [darkMode, setDarkMode] = useState(() => {
    try {
      return window.localStorage.getItem('querypilot-theme') === 'dark'
    } catch {
      return false
    }
  })
  const [user, setUser] = useState(null)
  const [retailGeneration, setRetailGeneration] = useState(null)
  const [recoveryToken, setRecoveryToken] = useState(() =>
    new URLSearchParams(window.location.hash.slice(1)).get('reset-password'),
  )
  const [recovering, setRecovering] = useState(false)
  const [preview, setPreview] = useState(false)
  const [busy, setBusy] = useState(true)
  const authenticated = Boolean(user || preview)
  const [activePage, setActivePage] = useState('Dashboard')
  const [loginMessage, setLoginMessage] = useState('')
  const currentPage = adminPages.has(activePage) && user?.role !== 'admin' ? 'Dashboard' : activePage
  const Page = pages[currentPage]

  function navigateTo(page) {
    setActivePage(adminPages.has(page) && user?.role !== 'admin' ? 'Dashboard' : page)
  }

  useEffect(() => {
    const root = document.documentElement
    root.dataset.theme = darkMode ? 'dark' : 'light'
    root.classList.add('theme-changing')
    const transitionTimer = window.setTimeout(() => {
      root.classList.remove('theme-changing')
    }, 520)
    try {
      window.localStorage.setItem('querypilot-theme', darkMode ? 'dark' : 'light')
    } catch {
      // Theme still works for this session when storage is unavailable.
    }
    return () => window.clearTimeout(transitionTimer)
  }, [darkMode])

  useEffect(() => {
    window.scrollTo(0, 0)
  }, [currentPage, authenticated])

  function endSession(message = '') {
    setUser(null)
    setPreview(false)
    setActivePage('Dashboard')
    setLoginMessage(message)
  }

  useEffect(() => {
    const controller = new AbortController()
    function expired() {
      endSession('Please sign in again. Your session may have expired.')
    }
    // Restore a session on reload without polling and extending its idle window.
    api('/auth/me', { signal: controller.signal })
      .then(({ user: account }) => setUser(account))
      .catch(() => {})
      .finally(() => {
        if (!controller.signal.aborted) {
          setBusy(false)
          window.addEventListener('querypilot:session-ended', expired)
        }
      })
    return () => {
      controller.abort()
      window.removeEventListener('querypilot:session-ended', expired)
    }
  }, [])

  useEffect(() => {
    if (!user) return
    let seen
    let timer
    const controller = new AbortController()

    async function checkGeneration() {
      try {
        const { generation } = await api('/retail/generation', { signal: controller.signal })
        if (controller.signal.aborted) return
        if (seen && seen !== generation) {
          setRetailGeneration(generation)
          setLoginMessage('The active retail configuration changed. Retail views were refreshed.')
        }
        seen = generation
      } catch {
        // Leave current views in place until the generation endpoint can be reached.
      } finally {
        if (!controller.signal.aborted) timer = window.setTimeout(checkGeneration, 3000)
      }
    }
    checkGeneration()
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [user])

  async function signIn(body) {
    setBusy(true)
    setLoginMessage('')
    try {
      const { user: account } = await api('/auth/login', { method: 'POST', body })
      setUser(account)
    } catch (error) {
      setLoginMessage(error.message)
    } finally {
      setBusy(false)
    }
  }

  async function signOut() {
    if (preview) {
      endSession()
      return
    }
    try {
      await api('/auth/logout', { method: 'POST' })
      endSession()
    } catch (error) {
      setLoginMessage(error.message)
    }
  }

  if (recovering || recoveryToken) {
    return <RecoveryPage token={recoveryToken} onBack={(message) => {
      if (recoveryToken) window.history.replaceState(null, '', window.location.pathname + window.location.search)
      setRecoveryToken(null)
      setRecovering(false)
      if (message) endSession(message)
    }} />
  }

  if (!authenticated) {
    return (
      <LoginPage
        darkMode={darkMode}
        onToggleTheme={() => setDarkMode((current) => !current)}
        onPreview={() => {
          setLoginMessage('')
          setPreview(true)
        }}
        message={loginMessage}
        onSignIn={signIn}
        onRecover={() => setRecovering(true)}
        busy={busy}
      />
    )
  }

  return (
    <AppShell
      activePage={currentPage}
      onNavigate={navigateTo}
      onSignOut={signOut}
      user={user}
      preview={preview}
      message={loginMessage}
      darkMode={darkMode}
      onToggleTheme={() => setDarkMode((current) => !current)}
    >
      <Page
        key={retailGeneration}
        onNavigate={navigateTo}
        user={user}
        onPasswordChanged={() => endSession('Password changed. Sign in with your new password.')}
        darkMode={darkMode}
        onToggleTheme={() => setDarkMode((current) => !current)}
      />
    </AppShell>
  )
}
