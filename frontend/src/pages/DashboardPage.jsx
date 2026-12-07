import { useEffect, useState } from 'react'
import { api } from '../api.js'

const metrics = [
  ['grossSales', 'Gross sales', 'Eligible sale-line totals'],
  ['returns', 'Returns', 'Positive return magnitude'],
  ['netSales', 'Net sales', 'Gross sales minus returns'],
  ['totalOrders', 'Total orders', 'Distinct eligible sale invoices'],
  ['returnTransactions', 'Return transactions', 'Distinct eligible return transactions'],
  ['averageOrderValue', 'Average order value', 'Gross sales divided by total orders'],
]
const empty = { from: '', to: '', country: '', product: '' }
const productRankingLabels = { gross_sales: 'Revenue', paid_quantity: 'Quantity' }

function Bars({ rows, format, labelFor = (row) => row.label }) {
  if (!rows?.length) return <p className="empty-row">{rows ? 'No matching results.' : 'Unavailable for this mapping.'}</p>
  const maximum = Math.max(1, ...rows.map(({ value }) => Math.abs(Number(value))))
  return <ul className="dashboard-bars">
    {rows.map((row) => {
      const label = labelFor(row)
      return <li key={row.productId ?? row.label}>
        <span>{label}</span><strong>{format(row.value)}</strong>
        {row.value != null && <progress value={Math.abs(Number(row.value))} max={maximum} aria-label={label} />}
      </li>
    })}
  </ul>
}

function Trend({ rows, format }) {
  if (!rows?.length) return <p className="empty-row">{rows ? 'No matching results.' : 'Date mapping unavailable.'}</p>
  const maximum = Math.max(1, ...rows.flatMap((row) => [Number(row.gross), Number(row.returns)]))
  const x = (index) => 16 + 568 * index / Math.max(1, rows.length - 1)
  const y = (value) => 148 - 134 * Number(value) / maximum
  return <>
    <svg viewBox="0 0 600 160" className="dashboard-trend" role="img" aria-label="Monthly gross sales and returns. Values are listed below.">
      <path d="M16 148 H584" stroke="currentColor" opacity="0.3" />
      {['gross', 'returns'].map((series) => {
        const color = series === 'gross' ? '#2186ba' : '#d66b38'
        return <g key={series} fill={color} stroke={color}>
          {rows.map((row, index) => row[series] == null ? null : <g key={row.period}>
            {index > 0 && rows[index - 1][series] != null && (
              <line x1={x(index - 1)} y1={y(rows[index - 1][series])} x2={x(index)} y2={y(row[series])} strokeWidth="2" />
            )}
            <circle cx={x(index)} cy={y(row[series])} r="3"><title>{row.period} {series} {format(row[series])}</title></circle>
          </g>)}
        </g>
      })}
    </svg>
    <details>
      <summary>Monthly values</summary>
      <div className="table-wrap"><table>
        <thead><tr><th>Month</th><th>Gross sales</th><th>Returns</th></tr></thead>
        <tbody>{rows.map((row) => <tr key={row.period}><td>{row.period}</td><td>{format(row.gross)}</td><td>{format(row.returns)}</td></tr>)}</tbody>
      </table></div>
    </details>
  </>
}

function FilterSelect({ field, label, value, onChange, disabled, dataset }) {
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [options, setOptions] = useState([])
  const [hasMore, setHasMore] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!open) return
    const controller = new AbortController()
    setLoading(true)
    setError('')
    const query = new URLSearchParams({ field, search, dataset: dataset.id, version: dataset.version })
    api('/retail/dashboard/options?' + query, { signal: controller.signal })
      .then((result) => {
        setOptions(result.labeledOptions || result.options.map((option) => ({ value: option, label: option })))
        setHasMore(result.hasMore)
      })
      .catch((requestError) => {
        if (!controller.signal.aborted) setError(requestError.message)
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [dataset, field, open, search])

  return <div className="dashboard-filter-field dashboard-filter-select">
    <button className="dashboard-filter-select-trigger" type="button" aria-label={label}
      aria-expanded={open} disabled={disabled} onClick={() => { setOpen(!open); setSearch('') }}>
      <span className={value ? '' : 'dashboard-filter-select-placeholder'}>
        {value ? options.find((option) => option.value === value)?.label || value : label}
      </span>
      <svg aria-hidden="true" viewBox="0 0 16 16"><path d="m4 6 4 4 4-4" /></svg>
    </button>
    {open && <div className="dashboard-filter-menu">
      <input className="dashboard-filter-search" type="search" autoFocus
        aria-label={'Search ' + label.toLowerCase()} placeholder={'Search ' + label.toLowerCase() + '…'}
        value={search} onChange={(event) => setSearch(event.target.value)} />
      <div className="dashboard-filter-options" role="listbox" aria-label={label}>
        <button type="button" role="option" aria-selected={!value}
          className={!value ? 'selected' : ''} onClick={() => { onChange(''); setOpen(false) }}>
          {label === 'Country' ? 'All countries' : 'All products'}
        </button>
        {options.map((option) => <button type="button" role="option" aria-selected={value === option.value}
          className={value === option.value ? 'selected' : ''} key={option.value}
          onClick={() => { onChange(option.value); setOpen(false) }}>{option.label}</button>)}
        {loading && <p role="status">Loading options…</p>}
        {!loading && !error && options.length === 0 && <p>No matches found.</p>}
        {hasMore && <p>Type to narrow the list.</p>}
        {error && <p role="status">{error}</p>}
      </div>
    </div>}
  </div>
}

export default function DashboardPage({ user }) {
  const [draft, setDraft] = useState(empty)
  const [applied, setApplied] = useState(empty)
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(Boolean(user))
  const [exporting, setExporting] = useState(false)
  const [exportMessage, setExportMessage] = useState('')
  const [productRankingChoice, setProductRankingChoice] = useState('')
  const query = new URLSearchParams({ ...applied, ...(productRankingChoice ? { ranking: productRankingChoice } : {}) }).toString()

  useEffect(() => {
    if (!user) return
    const request = new AbortController()
    setLoading(true)
    setError('')
    setExportMessage('')
    api('/retail/dashboard?' + query, { signal: request.signal })
      .then(setData)
      .catch((error) => {
        if (request.signal.aborted) return
        setError(error.message)
      })
      .finally(() => { if (!request.signal.aborted) setLoading(false) })
    return () => request.abort()
  }, [user, query])

  async function downloadReport() {
    setExporting(true)
    setExportMessage('')
    try {
      const params = new URLSearchParams({ ...data.filters, dataset: data.dataset.id, version: data.dataset.version })
      if (data.productRankingId) params.set('ranking', data.productRankingId)
      const report = await api('/retail/dashboard.pdf?' + params, { format: 'blob' })
      const url = URL.createObjectURL(report)
      const link = document.createElement('a')
      link.href = url
      link.download = 'dashboard-' + data.dataset.id + '.pdf'
      link.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
      setExportMessage('PDF downloaded.')
    } catch (error) {
      setExportMessage(error.message)
    } finally {
      setExporting(false)
    }
  }

  const format = (value, money = true) => value == null ? 'Unavailable' :
    new Intl.NumberFormat(undefined, money ? { style: 'currency', currency: data.currency } : {}).format(value)
  const dateField = (name, label, supported) => <label
    className="dashboard-filter-field dashboard-date-field" data-disabled={!supported || loading}>
    <span className="dashboard-date-label">{label}</span>
    <span className="dashboard-date-input-wrap">
      <input name={name} aria-label={label} lang="en-GB" data-empty={!draft[name]} type="date" value={draft[name]}
        disabled={!supported || loading}
        onChange={(event) => setDraft({ ...draft, [name]: event.target.value })} />
      {!draft[name] && <span className="dashboard-date-placeholder" aria-hidden="true">DD MM YYYY</span>}
    </span>
  </label>

  return <>
    <form className="filter-bar dashboard-filter-form" onSubmit={(event) => { event.preventDefault(); setApplied(draft) }}>
      {dateField('from', 'From', data?.capabilities.date)}
      {dateField('to', 'To', data?.capabilities.date)}
      <FilterSelect field="country" label="Country" value={draft.country} dataset={data?.dataset}
        disabled={!data?.capabilities.country || loading}
        onChange={(country) => setDraft({ ...draft, country })} />
      <FilterSelect field="product" label="Product" value={draft.product} dataset={data?.dataset}
        disabled={!data?.capabilities.product || loading}
        onChange={(product) => setDraft({ ...draft, product })} />
      <button className="button button-secondary" disabled={!data || loading}>Apply filters</button>
      <button className="text-button" type="button" disabled={loading}
        onClick={() => { setApplied(empty); setDraft(empty) }}>Reset filters</button>
      <button className="button button-primary dashboard-export-button" type="button" onClick={downloadReport}
        disabled={!data || Boolean(error) || loading || exporting}>Export Report (PDF)</button>
    </form>
    <div className="section-heading">
      <div>
        <h2>Key performance indicators</h2>
        <p className="muted">{data ? data.dataset.label + ' · Version ' + data.dataset.version : 'No active analytics dataset'}</p>
        {data && Object.keys(data.filters).length > 0 && <p className="muted">
          Applied filters: {Object.entries(data.filters).map(([key, value]) => key + ' = ' + value).join(' · ')}
        </p>}
      </div>
      {data && <span className="timestamp">{new Date(data.generatedAt).toLocaleString()}</span>}
    </div>
    {loading && <p role="status">Loading dashboard…</p>}
    {error && <p role="status">{error}</p>}
    {exportMessage && <p role="status">{exportMessage}</p>}
    {!loading && !error && <>
      <section className="metric-grid" aria-label="Key performance indicators">
        {metrics.map(([id, name, note]) => <article className="metric-card" key={id}>
          <p className="metric-label">{name}</p>
          <p className={'metric-value' + (data?.kpis[id] == null ? ' unavailable' : '')}>
            {format(data?.kpis[id], !['totalOrders', 'returnTransactions'].includes(id))}
          </p>
          <p className="metric-foot">{note}</p>
        </article>)}
      </section>
      <section className="dashboard-grid">
        <article className="panel dashboard-chart-panel">
          <h3>{data?.limits.monthly ? 'Monthly sales trends (latest 36 periods)' : 'Monthly sales trends'}</h3>
          <p className="muted">Gross sales (blue) and returns (orange)</p>
          <Trend rows={data?.monthly} format={format} />
        </article>
        <article className="panel dashboard-chart-panel">
          <h3>{data?.limits.countries ? 'Gross sales by country (top 20)' : 'Gross sales by country'}</h3>
          <Bars rows={data?.countries} format={format} />
        </article>
      </section>
      <article className="panel products-panel dashboard-chart-panel">
        <h3>Top-selling products</h3>
        <div className="dashboard-product-ranking-control">
          <p className="muted">{data?.productRanking === 'saleUnits' ? 'Ranked by eligible paid quantity' : 'Ranked by gross sales'}</p>
          {data?.productRankings?.length > 1 && <label>
            Rank by{' '}
            <select aria-label="Product ranking" className="button button-secondary"
              value={productRankingChoice || data.productRankingId}
              onChange={(event) => setProductRankingChoice(event.target.value)}>
              {data.productRankings.map((ranking) => <option value={ranking} key={ranking}>
                {productRankingLabels[ranking] || ranking}
              </option>)}
            </select>
          </label>}
        </div>
        <Bars rows={data?.products} labelFor={(row) => row.displayLabel || row.label}
          format={(value) => format(value, data?.productRanking === 'gross')} />
      </article>
    </>}
  </>
}
