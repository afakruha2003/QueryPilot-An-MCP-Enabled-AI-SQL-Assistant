import { useEffect, useState } from 'react'
import { api } from '../api.js'

export default function EmployeeManagementPage({ user }) {
  const [employees, setEmployees] = useState([])
  const [form, setForm] = useState(null)
  const [query, setQuery] = useState('')
  const [message, setMessage] = useState('')
  const [loading, setLoading] = useState(Boolean(user))
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!user) return
    const controller = new AbortController()
    api('/employees', { signal: controller.signal })
      .then(({ employees: records }) => setEmployees(records))
      .catch((error) => {
        if (!controller.signal.aborted) setMessage(error.message)
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [user])

  const search = query.trim().toLowerCase()
  const matches = employees.filter(({ fullName, username }) =>
    fullName.toLowerCase().includes(search) || username.includes(search),
  )

  async function submit(event) {
    event.preventDefault()
    const body = Object.fromEntries(new FormData(event.currentTarget))
    setSaving(true)
    setMessage('')
    try {
      if (form.action === 'create') {
        const { employee } = await api('/employees', { method: 'POST', body })
        setEmployees((records) => [...records, employee].sort((a, b) => a.username.localeCompare(b.username)))
        setMessage('Employee account created.')
      } else if (form.action === 'reset') {
        await api('/employees/' + form.employee.id + '/password', { method: 'POST', body })
        setMessage('Password reset and sessions revoked.')
      } else {
        await api('/employees/' + form.employee.id, { method: 'DELETE' })
        setEmployees((records) => records.filter(({ id }) => id !== form.employee.id))
        setMessage('Employee account deleted.')
      }
      setForm(null)
    } catch (error) {
      setMessage(error.message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <section className="panel management-panel">
      <div className="section-heading">
        <div>
          <p className="eyebrow">ACCESS ADMINISTRATION</p>
          <h2>Employee management</h2>
          <p className="muted">Provision employees, reset passwords, and revoke accounts.</p>
        </div>
        <button className="button button-primary" disabled={!user || loading || saving}
          onClick={() => setForm({ action: 'create' })}>
          ＋ Add employee
        </button>
      </div>

      {form && (
        <form key={form.action + (form.employee?.id || '')} className="inline-create-form" onSubmit={submit}>
          <h3>{form.action === 'create' ? 'Create employee account' :
            form.action === 'reset' ? 'Reset password' : 'Delete employee account'}</h3>
          {form.employee && <p>{form.employee.fullName} ({form.employee.username})</p>}
          {form.action === 'delete' && <p>This permanently deletes the account and revokes its sessions.</p>}
          <div className="field-grid">
            {form.action === 'create' && (
              <>
                <label><span className="field-label">Full name</span>
                  <input name="fullName" maxLength={120} required />
                </label>
                <label><span className="field-label">Username</span>
                  <input name="username" minLength={3} maxLength={64} required />
                </label>
              </>
            )}
            {form.action !== 'delete' && (
              <label><span className="field-label">{form.action === 'reset' ? 'New password' : 'Initial password'}</span>
                <input name="password" type="password" autoComplete="new-password" minLength={12} required />
              </label>
            )}
          </div>
          <div className="form-actions">
            <button type="button" className="button button-secondary" disabled={saving}
              onClick={() => setForm(null)}>Cancel</button>
            <button className="button button-primary" disabled={saving}>Confirm</button>
          </div>
        </form>
      )}
      {message && <div className="form-message" role="status">{message}</div>}
      <div className="data-toolbar employee-toolbar">
        <label className="search-box">
          <span aria-hidden="true">⌕</span>
          <input value={query} onChange={(event) => setQuery(event.target.value)}
            aria-label="Search employees" placeholder="Search by name or username…" />
        </label>
      </div>
      <div className="table-wrap">
        <table>
          <thead><tr><th>Employee</th><th>Username</th><th>Role</th><th>Last sign-in</th><th>Actions</th></tr></thead>
          <tbody>
            {matches.map((employee) => (
              <tr key={employee.id}>
                <td>{employee.fullName}</td><td>{employee.username}</td><td>Employee</td>
                <td>{employee.lastSignIn ? new Date(employee.lastSignIn).toLocaleString() : 'Never'}</td>
                <td>
                  <button className="button button-secondary" disabled={saving}
                    onClick={() => setForm({ action: 'reset', employee })}>Reset password</button>
                  <button className="button button-secondary" disabled={saving}
                    onClick={() => setForm({ action: 'delete', employee })}>Delete</button>
                </td>
              </tr>
            ))}
            {!matches.length && <tr><td colSpan="5">
              {loading ? 'Loading employees…' : user ? 'No matching employees.' : 'Account data is unavailable in preview mode.'}
            </td></tr>}
          </tbody>
        </table>
      </div>
      <div className="table-footer"><span>{matches.length} employee accounts</span></div>
    </section>
  )
}
