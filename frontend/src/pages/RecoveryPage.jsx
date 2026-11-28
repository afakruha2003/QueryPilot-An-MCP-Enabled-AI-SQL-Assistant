import { useState } from 'react'
import { api } from '../api.js'

export default function RecoveryPage({ token, onBack }) {
  const [message, setMessage] = useState('')
  const [pending, setPending] = useState(false)

  async function submit(event) {
    event.preventDefault()
    const fields = Object.fromEntries(new FormData(event.currentTarget))
    setPending(true)
    setMessage('')
    try {
      if (token) {
        await api('/auth/recovery/reset', { method: 'POST', body: { token, password: fields.password } })
        onBack('Password reset. Sign in with your new password.')
      } else {
        const result = await api('/auth/recovery', { method: 'POST', body: fields })
        setMessage(result.message)
      }
    } catch (error) {
      setMessage(error.message)
    } finally {
      setPending(false)
    }
  }

  return (
    <main className="login-page">
      <div className="login-center">
        <section className="login-card">
          <h1>{token ? 'Reset administrator password' : 'Recover administrator access'}</h1>
          <form onSubmit={submit}>
            {token ? (
              <label className="field-label">New password
                <input name="password" type="password" autoComplete="new-password" minLength={12} required />
              </label>
            ) : (
              <label className="field-label">Registered recovery email
                <input name="email" type="email" autoComplete="email" maxLength={254} required />
              </label>
            )}
            <button className="button button-primary sign-in-button" disabled={pending}>
              {token ? 'Reset password' : 'Send recovery link'}
            </button>
          </form>
          {message && <div className="form-message" role="status">{message}</div>}
          <button className="preview-link" disabled={pending} onClick={() => onBack()}>Back to sign in</button>
        </section>
      </div>
    </main>
  )
}
