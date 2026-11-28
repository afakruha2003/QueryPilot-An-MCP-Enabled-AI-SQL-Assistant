import { useEffect, useState } from 'react'
import { api } from '../api.js'

const columns = ['Timestamp (UTC)', 'Actor', 'Action type', 'Target record', 'Permitted old values', 'Permitted new values']

function values(snapshot) {
  if (!snapshot) return '—'
  return Object.entries(snapshot).map(([key, value]) => key + ': ' + (value ?? '—')).join(' · ')
}

export default function AuditRecordsPage({ user }) {
  const [source, setSource] = useState('accounts')
  const [cursors, setCursors] = useState([null])
  const [result, setResult] = useState({ events: [], nextCursor: null })
  const [message, setMessage] = useState('')
  const [loading, setLoading] = useState(Boolean(user))
  const cursor = cursors.at(-1)

  useEffect(() => {
    if (!user) return
    const controller = new AbortController()
    setLoading(true)
    setMessage('')
    const endpoint = source === 'retail' ? '/retail/audit' : '/audit'
    const path = cursor ? endpoint + '?before=' + encodeURIComponent(cursor) : endpoint
    api(path, { signal: controller.signal })
      .then(setResult)
      .catch((error) => {
        if (controller.signal.aborted) return
        setResult({ events: [], nextCursor: null })
        setMessage(error.message)
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [user, cursor, source])

  return (
    <section className="panel audit-panel">
      <div className="section-heading">
        <div>
          <p className="eyebrow">GOVERNANCE</p>
          <h2>Business audit records</h2>
          <p className="muted">Authorized account events and approved field changes.</p>
        </div>
        <span className="permission-pill">Admin view</span>
      </div>
      {user && <label className="field-label">Audit source
        <select value={source} onChange={(event) => {
          setLoading(true)
          setCursors([null])
          setSource(event.target.value)
        }}>
          <option value="accounts">Accounts</option>
          <option value="retail">Retail forms</option>
        </select>
      </label>}
      {message && <div className="form-message" role="status">{message}</div>}
      <div className="table-wrap">
        <table>
          <thead><tr>{columns.map((column) => <th key={column}>{column}</th>)}</tr></thead>
          <tbody>
            {!loading && result.events.map((event) => (
              <tr key={event.id}>
                <td>{new Date(event.occurredAt).toISOString()}</td>
                <td>{event.actorUsername}</td><td>{event.action}</td>
                <td>{event.targetType} {event.targetId}</td>
                <td>{values(event.oldValues)}</td><td>{values(event.newValues)}</td>
              </tr>
            ))}
            {(loading || !result.events.length) && <tr><td colSpan={columns.length}>
              {loading ? 'Loading audit events…' : user ? 'No audit events to display.' : 'Audit data is unavailable in preview mode.'}
            </td></tr>}
          </tbody>
        </table>
      </div>
      <div className="table-footer">
        <span>Page {cursors.length}</span>
        <div>
          <button className="button button-secondary" disabled={loading || cursors.length < 2}
            onClick={() => setCursors(cursors.slice(0, -1))}>Previous</button>
          <button className="button button-secondary" disabled={loading || !result.nextCursor}
            onClick={() => setCursors([...cursors, result.nextCursor])}>Next</button>
        </div>
      </div>
    </section>
  )
}
