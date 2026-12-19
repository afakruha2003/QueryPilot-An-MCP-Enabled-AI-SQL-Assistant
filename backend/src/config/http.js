const production = process.env.NODE_ENV === 'production'
export const origin = new URL(process.env.FRONTEND_ORIGIN || 'http://localhost:5173').origin
if (!process.env.DATABASE_URL || (production && !origin.startsWith('https://'))) {
  throw new Error('Configure DATABASE_URL and an HTTPS frontend origin for production.')
}
export const cookieName = production ? '__Host-querypilot_session' : 'querypilot_session'
export const cookieOptions = { httpOnly: true, secure: production, sameSite: 'lax', path: '/' }
