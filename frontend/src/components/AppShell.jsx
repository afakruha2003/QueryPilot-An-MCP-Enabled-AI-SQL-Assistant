import { useState } from 'react'
import SiteFooter from './SiteFooter.jsx'

const groups = [
  {
    label: 'Workspace',
    pages: ['Dashboard', 'Retail data', 'AI assistant'],
  },
  {
    label: 'Business admin',
    pages: [
      'Retail record forms',
      'Employee management',
      'Business audit records',
    ],
  },
]

const icons = {
  'Change password': '⚿',
  Dashboard: '▦',
  'Retail data': '▤',
  'AI assistant': '✳',
  'Retail record forms': '☷',
  'Employee management': '♙',
  'Business audit records': '◉',
}

const descriptions = {
  'Change password': 'Update your account password.',
  Dashboard:
    'Live business intelligence and sales transaction KPIs across approved PostgreSQL retail tables.',
  'Retail data': 'Explore permitted retail transactions and records.',
  'AI assistant': 'Ask questions about approved retail data in plain language.',
  'Retail record forms': 'Add or update records through approved business forms.',
  'Employee management': 'Provision employees, reset credentials, and manage access.',
  'Business audit records': 'Review authorized business changes and account actions.',
}

const pageTitles = {
  'Change password': 'Change Password',
  Dashboard: 'Retail Performance Dashboard',
  'Retail data': 'Retail Data Browsing',
  'AI assistant': 'AI Assistant',
  'Retail record forms': 'Retail Record Management',
  'Employee management': 'Employee Management',
  'Business audit records': 'Business Audit Records',
}

export default function AppShell({ activePage, onNavigate, onSignOut, user, preview, message, darkMode, onToggleTheme, children }) {
  const [menuOpen, setMenuOpen] = useState(false)

  const navigateTo = (page) => {
    onNavigate(page)
    setMenuOpen(false)
  }

  return (
    <div className="app-shell">
      {menuOpen && (
        <button
          className="drawer-backdrop"
          onClick={() => setMenuOpen(false)}
          aria-label="Close navigation menu"
        />
      )}

      <aside className={`sidebar ${menuOpen ? 'is-open' : ''}`}>
        <a
          className="brand"
          href="#dashboard"
          onClick={(event) => {
            event.preventDefault()
            navigateTo('Dashboard')
          }}
          aria-label="QueryPilot dashboard"
        >
          <span className="brand-mark">SQL</span>
          <span>
            <strong>Sql Assistant</strong>
            <small>Retail Intelligence</small>
          </span>
        </a>
        <button
          className="mobile-nav-close"
          onClick={() => setMenuOpen(false)}
          aria-label="Close navigation menu"
        >
          ×
        </button>
        <nav className="main-nav" id="main-navigation" aria-label="Main navigation">
          {groups.filter((group) => group.label !== 'Business admin' || user?.role === 'admin').map((group) => (
            <div className="nav-group" key={group.label}>
              <p className="nav-caption">{group.label}</p>
              {group.pages.map((page) => (
                <button
                  className={`nav-item ${activePage === page ? 'active' : ''}`}
                  key={page}
                  onClick={() => navigateTo(page)}
                  aria-current={activePage === page ? 'page' : undefined}
                >
                  <span className="nav-icon" aria-hidden="true">
                    {icons[page]}
                  </span>
                  <span>{page}</span>
                  {page === 'AI assistant' && (
                    <span className="mcp-badge">MCP</span>
                  )}
                </button>
              ))}
            </div>
          ))}
          {user && <button className="nav-item" onClick={() => navigateTo('Change password')}
            aria-current={activePage === 'Change password' ? 'page' : undefined}>Change password</button>}
        </nav>
        <div className="profile-card">
          <span className="avatar">{user?.fullName[0] || "P"}</span>
          <span>
            <strong>{user?.fullName || "UI Preview"}</strong>
            <small>{user ? (user.role === "admin" ? "Business Admin" : "Employee") : "Preview mode"}</small>
          </span>
          <button
            className="sign-out"
            onClick={onSignOut}
            aria-label="Return to sign-in page"
          >
            ↪
          </button>
        </div>
        <div className="mapping-status">
          <span className="status-dot" /> No active retail mapping
        </div>
      </aside>
      <main
        className={`main-content ${activePage === 'AI assistant' ? 'assistant-mode' : ''} ${activePage === 'Dashboard' ? 'dashboard-mode' : ''}`}
      >
        <div className="mobile-app-bar">
          <a
            className="brand"
            href="#dashboard"
            onClick={(event) => {
              event.preventDefault()
              navigateTo('Dashboard')
            }}
            aria-label="QueryPilot dashboard"
          >
            <span className="brand-mark">SQL</span>
            <span>
              <strong>Sql Assistant</strong>
              <small>Retail Intelligence</small>
            </span>
          </a>
          <div className="mobile-app-actions">
            <button
              className="theme-toggle"
              type="button"
              onClick={onToggleTheme}
              aria-label={`Switch to ${darkMode ? 'light' : 'dark'} mode`}
              aria-pressed={darkMode}
              title={`Switch to ${darkMode ? 'light' : 'dark'} mode`}
            >
              <svg aria-hidden="true" viewBox="0 0 24 24" fill="none">
                {darkMode ? (
                  <>
                    <circle cx="12" cy="12" r="4" />
                    <path d="M12 2v2m0 16v2M4.93 4.93l1.42 1.42m11.3 11.3 1.42 1.42M2 12h2m16 0h2M4.93 19.07l1.42-1.42m11.3-11.3 1.42-1.42" />
                  </>
                ) : (
                  <path d="M20.2 15.2A8.5 8.5 0 0 1 8.8 3.8 8.5 8.5 0 1 0 20.2 15.2Z" />
                )}
              </svg>
            </button>
            <button
              className="mobile-nav-toggle"
              onClick={() => setMenuOpen(true)}
              aria-label="Open navigation menu"
              aria-expanded={menuOpen}
              aria-controls="main-navigation"
            >
              <span />
              <span />
              <span />
            </button>
          </div>
        </div>
        <header className="page-header">
          <div>
            <p className="eyebrow">QUERY PILOT / {activePage.toUpperCase()}</p>
            <h1>{pageTitles[activePage]}</h1>
            <p className="muted">{descriptions[activePage]}</p>
          </div>
          <div className="header-actions">
            <button
              className="theme-toggle"
              type="button"
              onClick={onToggleTheme}
              aria-label={`Switch to ${darkMode ? 'light' : 'dark'} mode`}
              aria-pressed={darkMode}
              title={`Switch to ${darkMode ? 'light' : 'dark'} mode`}
            >
              <svg aria-hidden="true" viewBox="0 0 24 24" fill="none">
                {darkMode ? (
                  <>
                    <circle cx="12" cy="12" r="4" />
                    <path d="M12 2v2m0 16v2M4.93 4.93l1.42 1.42m11.3 11.3 1.42 1.42M2 12h2m16 0h2M4.93 19.07l1.42-1.42m11.3-11.3 1.42-1.42" />
                  </>
                ) : (
                  <path d="M20.2 15.2A8.5 8.5 0 0 1 8.8 3.8 8.5 8.5 0 1 0 20.2 15.2Z" />
                )}
              </svg>
            </button>
            {activePage === 'Dashboard' && (
              <>
                <button
                  className="button button-secondary"
                  onClick={() => navigateTo('AI assistant')}
                >
                  ▤ &nbsp; Ask AI Assistant
                </button>
              </>
            )}
          </div>
        </header>
        {preview && <div className="preview-banner" role="status">
          <strong>Local UI demo</strong>
          <span>This preview has no signed-in account, admin access, or live database connection.</span>
        </div>}
        {message && <p role="status">{message}</p>}
        {children}
        <SiteFooter />
      </main>
    </div>
  )
}

