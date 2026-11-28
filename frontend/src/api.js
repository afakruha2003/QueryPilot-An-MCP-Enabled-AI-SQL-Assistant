export async function api(path, { method = 'GET', body, signal, format } = {}) {
  const response = await fetch('/api' + path, {
    method,
    credentials: 'same-origin',
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  })
  if (response.status === 204) return
  if (response.ok && format === 'blob') return response.blob()
  const data = await response.json()
  if (!response.ok) {
    const error = new Error(data.error?.message || 'The request failed. Try again.')
    error.code = data.error?.code
    error.referenceId = data.error?.referenceId
    if (error.code === 'SESSION_REQUIRED') window.dispatchEvent(new Event('querypilot:session-ended'))
    throw error
  }
  return data
}
