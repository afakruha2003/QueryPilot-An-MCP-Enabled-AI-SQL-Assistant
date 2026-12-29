import { audit, catalog, createRecord, fields, record, updateRecord } from '../controllers/retail-forms.js'
import { loadForms, unavailable } from '../services/retail-forms.js'

export async function registerRetailForms(app, { dataset, route, requireSession, requireAdmin, profile, onSaved = () => {} }) {
  const active = await loadForms(dataset, profile)
  const guard = [requireSession, requireAdmin, (_req, _res, next) => active ? next() : next(unavailable())]
  app.get('/api/retail/forms', ...guard, (req, res) => catalog(req, res, active, dataset))
  app.get('/api/retail/forms/:form', ...guard, route((req, res) => fields(req, res, active)))
  app.get('/api/retail/forms/:form/records/:id', ...guard, route((req, res) => record(req, res, active)))
  app.post('/api/retail/forms/:form/records', ...guard, route(async (req, res) => {
    await createRecord(req, res, active, dataset)
    onSaved()
  }))
  app.put('/api/retail/forms/:form/records/:id', ...guard, route(async (req, res) => {
    await updateRecord(req, res, active, dataset)
    onSaved()
  }))
  app.get('/api/retail/audit', ...guard, route((req, res) => audit(req, res, active, dataset)))
  return active
}
