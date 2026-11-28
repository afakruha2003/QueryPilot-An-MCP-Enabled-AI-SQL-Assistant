import { useEffect, useState } from 'react'
import { api } from '../api.js'

const emptyFilters = { search: '', country: '', status: '' }

export default function RetailDataPage({ user }) {
  const [filters, setFilters] = useState(emptyFilters)
  const [page, setPage] = useState(1)
  const [size, setSize] = useState(50)
  const [result, setResult] = useState(null)
  const [message, setMessage] = useState('')
  const [exportMessage, setExportMessage] = useState('')
  const [loading, setLoading] = useState(Boolean(user))

  const filterQuery = new URLSearchParams(filters).toString()
  const dataset = result?.dataset

  useEffect(() => {
    if (!user) return
    const controller = new AbortController()
    setLoading(true)
    setMessage('')
    setExportMessage('')
    api('/retail/records?' + filterQuery + '&page=' + page + '&size=' + size, { signal: controller.signal })
      .then(setResult)
      .catch((error) => {
        if (controller.signal.aborted) return
        setResult(null)
        setMessage(error.code === 'RETAIL_UNAVAILABLE' ? error.message : 'Retail records could not be loaded.')
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [user, filterQuery, page, size])

  function applyFilters(event) {
    event.preventDefault()
    const next = Object.fromEntries(new FormData(event.currentTarget))
    setFilters({ ...emptyFilters, ...next })
    setPage(1)
  }

  async function exportCsv() {
    setExportMessage('Preparing export…')
    const query = new URLSearchParams({ ...result.filters, dataset: dataset.id, version: dataset.version })
    try {
      const file = await api('/retail/records.csv?' + query, { format: 'blob' })
      const url = URL.createObjectURL(file)
      const link = document.createElement('a')
      link.href = url
      link.download = 'retail-' + dataset.id + '.csv'
      link.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
      setExportMessage('CSV downloaded.')
    } catch (error) {
      setExportMessage(error.message)
    }
  }

  const columns = result?.columns ?? []
  const hasColumn = (field) => columns.some((column) => column.field === field)

  return (
    <>
      <section className="dataset-strip">
        <span className={dataset ? 'status-dot' : 'status-dot status-muted'} />
        <div>
          <strong>{dataset?.label || 'Active configuration unavailable'}</strong>
          <small>{dataset ? dataset.id + ' · Version ' + dataset.version :
            'Retail data becomes available after the technical team activates an approved dataset.'}</small>
        </div>
      </section>
      <section className="panel data-panel">
        <form className="data-toolbar" onSubmit={applyFilters}>
          <label className="search-box"><span aria-hidden="true">⌕</span>
            <input name="search" aria-label="Search invoice or product" maxLength={120}
              placeholder="Search invoice or product…" disabled={!dataset} />
          </label>
          {hasColumn('status') && <input name="status" aria-label="Filter by status" placeholder="Status" maxLength={120} />}
          {hasColumn('country') && <input name="country" aria-label="Filter by country" placeholder="Country" maxLength={120} />}
          <button className="button button-secondary" disabled={!dataset || loading}>Apply filters</button>
          <button className="button button-secondary" type="button" onClick={exportCsv}
            disabled={!dataset || loading || exportMessage === 'Preparing export…'}>Export tabular data (CSV)</button>
        </form>
        <div className="filter-chips">
          <span>View size</span>
          {[50, 100, 250].map((value) => (
            <button key={value} className={'chip' + (size === value ? ' selected' : '')} aria-pressed={size === value}
              disabled={!dataset || loading} onClick={() => { setSize(value); setPage(1) }}>{value}</button>
          ))}
        </div>
        {result && Object.keys(result.filters).length > 0 && <p className="muted">
          Applied filters: {Object.entries(result.filters).map(([key, value]) => key + ' = ' + value).join(' · ')}
        </p>}
        {exportMessage && <p role="status">{exportMessage}</p>}
        {message && <p role="status">{message}</p>}
        {!loading && result?.rows.length > 0 && (
          <div className="table-wrap">
            <table>
              <thead><tr>{columns.map(({ field, label }) => <th key={field}>{label}</th>)}</tr></thead>
              <tbody>{result.rows.map((row, index) => (
                <tr key={index}>{columns.map(({ field }) => <td key={field}>{row[field] ?? '—'}</td>)}</tr>
              ))}</tbody>
            </table>
          </div>
        )}
        {!message && (!result?.rows.length || loading) && <div className="table-empty" role="status">
          {loading ? 'Loading retail records…' : dataset ? 'No records match the filters.' : 'No retail records available.'}
        </div>}
        <div className="table-footer">
          <span>{dataset ? 'Page ' + result.page : 'Dataset unavailable'}</span>
          <div>
            <button className="button button-secondary" disabled={!dataset || page <= 1 || loading}
              onClick={() => setPage(page - 1)}>Previous</button>
            <button className="button button-secondary" disabled={!result?.hasNext || loading}
              onClick={() => setPage(page + 1)}>Next</button>
          </div>
        </div>
      </section>
    </>
  )
}
