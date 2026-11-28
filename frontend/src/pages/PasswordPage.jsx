import { useState } from 'react'
import { api } from '../api.js'

export default function PasswordPage({ onPasswordChanged }) {
  const [message, setMessage] = useState('')
  const [pending, setPending] = useState(false)

  async function submit(event) {
    event.preventDefault()
    const values = Object.fromEntries(new FormData(event.currentTarget))
    setPending(true)
    setMessage('')
    try {
      await api('/auth/password', { method: 'POST', body: values })
      onPasswordChanged()
    } catch (error) {
      setMessage(error.message)
    } finally {
      setPending(false)
    }
  }

  return (
    <section className="panel management-panel">
      <h2>Change password</h2>
      <form className="inline-create-form" onSubmit={submit}>
        <label>
          <span className="field-label">Current password</span>
          <input name="currentPassword" type="password" autoComplete="current-password" required />
        </label>
        <label>
          <span className="field-label">New password</span>
          <input name="newPassword" type="password" autoComplete="new-password" minLength={12} required />
        </label>
        <button className="button button-primary" disabled={pending}>Change password</button>
      </form>
      {message && <p role="status">{message}</p>}
    </section>
  )
}
