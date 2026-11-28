import { useEffect, useState } from 'react'
import { api } from '../api.js'

export default function AdminFormsPage({ user }) {
  const [catalog, setCatalog] = useState(null)
  const [form, setForm] = useState('')
  const [fields, setFields] = useState([])
  const [lookupId, setLookupId] = useState('')
  const [record, setRecord] = useState(null)
  const [values, setValues] = useState({})
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!user) return
    const request = new AbortController()
    api('/retail/forms', { signal: request.signal }).then(setCatalog).catch((error) => {
      if (!request.signal.aborted) setMessage(error.message)
    })
    return () => request.abort()
  }, [user])

  useEffect(() => {
    if (!form) return
    const request = new AbortController()
    api('/retail/forms/' + encodeURIComponent(form), { signal: request.signal })
      .then((data) => setFields(data.fields))
      .catch((error) => { if (!request.signal.aborted) setMessage(error.message) })
    return () => request.abort()
  }, [form])

  function clear() {
    setRecord(null)
    setValues({})
    setMessage('')
  }

  function selectForm(event) {
    setForm(event.target.value)
    setFields([])
    setLookupId('')
    clear()
  }

  const base = '/retail/forms/' + encodeURIComponent(form) + '/records'

  async function loadRecord(event) {
    event.preventDefault()
    setBusy(true)
    setMessage('')
    try {
      const { record: existing } = await api(base + '/' + encodeURIComponent(lookupId.trim()))
      setRecord(existing)
      setValues(existing.values)
    } catch (error) {
      setMessage(error.message)
    } finally {
      setBusy(false)
    }
  }

  async function save(event) {
    event.preventDefault()
    setBusy(true)
    setMessage('')
    try {
      const { record: saved } = await api(record ? base + '/' + encodeURIComponent(record.id) : base, {
        method: record ? 'PUT' : 'POST',
        body: {
          dataset: catalog.dataset.id, configurationVersion: catalog.dataset.version,
          recordVersion: record?.version, values,
        },
      })
      setRecord(saved)
      setLookupId(saved.id)
      setValues(saved.values)
      setMessage('Saved record ' + saved.id + '.')
    } catch (error) {
      setMessage(error.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="panel form-page-panel">
      <div className="section-heading">
        <div>
          <h2>Approved record forms</h2>
          <p className="muted">{catalog ? catalog.dataset.label + ' · Version ' + catalog.dataset.version :
            'Approved configuration required.'}</p>
        </div>
        <span className="permission-pill">Admin workflow</span>
      </div>
      <label className="field-label" htmlFor="record-type">Record type</label>
      <select id="record-type" value={form} onChange={selectForm} disabled={!catalog || busy}>
        <option value="">{catalog ? 'Select a record type' : 'No approved record types available'}</option>
        {catalog?.forms.map(({ id, label }) => <option value={id} key={id}>{label}</option>)}
      </select>
      {fields.length > 0 && <>
        <form className="data-toolbar" onSubmit={loadRecord}>
          <label>Record ID
            <input value={lookupId} onChange={(event) => setLookupId(event.target.value)} maxLength={120} required />
          </label>
          <button className="button button-secondary" disabled={busy}>Open existing record</button>
          <button type="button" className="button button-secondary" disabled={busy} onClick={clear}>Start a new record</button>
        </form>
        <form className="record-form" onSubmit={save}>
          <h3>{record ? 'Edit record ' + record.id : 'Add a record'}</h3>
          <div className="field-grid">
            {fields.map(({ name, label, type, required, options, maxLength }) => {
              const props = {
                value: values[name] ?? '', required, disabled: busy,
                onChange: (event) => setValues({ ...values, [name]: event.target.value }),
              }
              return <label key={name}>
                <span className="field-label">{label}</span>
                {options ? <select {...props}>
                  <option value="">Select {label}</option>
                  {options.map((option) => typeof option === 'string'
                    ? <option key={option}>{option}</option>
                    : <option key={option.value} value={option.value}>{option.label}</option>)}
                </select> : <input {...props} maxLength={maxLength} type={type === 'integer' ? 'number' : 'text'}
                  min={type === 'integer' ? -2147483648 : undefined} max={type === 'integer' ? 2147483647 : undefined} />}
              </label>
            })}
          </div>
          <button className="button button-primary" disabled={busy}>Save record changes</button>
        </form>
      </>}
      {message && <div className="form-message" role="status">{message}</div>}
    </section>
  )
}
