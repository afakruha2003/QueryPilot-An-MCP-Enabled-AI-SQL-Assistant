import { readFormRecord, readRetailAudit } from '../models/retail-forms.js'
import { badForm, notFound, optionsFor, save } from '../services/retail-forms.js'

function formFor(req, active) {
  const form = active.forms.get(req.params.form)
  if (!form) throw notFound()
  return form
}

export function catalog(_req, res, active, dataset) {
  res.json({
    dataset, forms: Array.from(active.forms.values(), ({ id, label }) => ({ id, label })),
  })
}

export async function fields(req, res, active) {
  const form = formFor(req, active)
  const fields = await Promise.all(form.fields.map(async ({ name, label, type, required, maxLength, ...field }) => ({
    name, label, type, required, maxLength, options: await optionsFor(active.pool, { ...field, type }),
  })))
  res.json({ fields })
}

export async function record(req, res, active) {
  const form = formFor(req, active)
  const record = await readFormRecord(active.pool, form, req.params.id)
  if (!record) throw notFound()
  res.json({ record })
}

export async function createRecord(req, res, active, dataset) {
  res.status(201).json({ record: await save(active.pool, dataset, formFor(req, active), req.account, req.body) })
}

export async function updateRecord(req, res, active, dataset) {
  res.json({ record: await save(active.pool, dataset, formFor(req, active), req.account, req.body, req.params.id) })
}

export async function audit(req, res, active, dataset) {
  const before = req.query.before ?? null
  if (before !== null && (typeof before !== 'string' || !/^[1-9][0-9]{0,18}$/.test(before) ||
      BigInt(before) > 9223372036854775807n)) throw badForm('Invalid audit cursor.')
  const rows = await readRetailAudit(active.pool, dataset.id, before)
  res.json({ events: rows.slice(0, 50), nextCursor: rows.length > 50 ? rows[49].id : null })
}
