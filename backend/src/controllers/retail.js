import { exportRecords, listRecords } from '../services/retail.js'

export async function records(req, res, retail) {
  res.json(await listRecords(retail, req.query))
}

export async function recordsCsv(req, res, retail) {
  const csv = await exportRecords(retail, req.query)
  res.attachment('retail-' + retail.dataset.id + '.csv').type('text/csv; charset=utf-8').send(csv)
}
