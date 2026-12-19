import { pool } from '../config/database.js'

export async function health(_req, res) {
  await pool.query('SELECT 1 FROM app.accounts LIMIT 1')
  res.json({ status: 'ok' })
}
