import assert from 'node:assert/strict'
import { invalidateDashboardCache, queryDashboard } from '../backend/src/services/dashboard.js'

let readCount = 0
let releaseFirst
let markStarted
const started = new Promise((resolve) => { markStarted = resolve })
const firstRead = new Promise((resolve) => { releaseFirst = resolve })
const dashboard = {
  dataset: { id: 'cache-test', version: 'v1', label: 'Cache test' },
  currency: 'CAD', fields: { gross: 'gross', saleId: 'sale_id' }, nullPolicies: {},
  projection: 'gross, sale_id AS "saleId"', analyticsRelation: 'test.sales',
  productRankings: [],
  retailPool: { async connect() {
    return { async query(statement) {
      if (!statement.startsWith('WITH filtered AS')) return { rows: [] }
      const call = ++readCount
      if (call === 1) markStarted()
      if (call === 1) await firstRead
      const gross = call === 1 ? '10.00' : '20.00'
      return { rows: [{ grossSales: gross, returns: null, netSales: null, totalOrders: '1',
        returnTransactions: null, averageOrderValue: gross }] }
    }, release() {} }
  } },
}

const beforeSave = queryDashboard(dashboard, {})
await started
assert.equal(readCount, 1)
invalidateDashboardCache(dashboard)
const afterSave = await queryDashboard(dashboard, {})
assert.equal(afterSave.kpis.grossSales, '20.00')
releaseFirst()
assert.equal((await beforeSave).kpis.grossSales, '10.00')
assert.equal((await queryDashboard(dashboard, {})).kpis.grossSales, '20.00')
assert.equal(readCount, 2, 'old in-flight result must not repopulate cache or remove newer inflight work')
console.log('PASS Dashboard cache invalidation prevents stale in-flight writes from repopulating cache')

let releaseBurst
const burstGate = new Promise((resolve) => { releaseBurst = resolve })
const burstDashboard = {
  dataset: { id: 'cache-burst-test', version: 'v1', label: 'Cache burst test' },
  currency: 'CAD', fields: { gross: 'gross', saleId: 'sale_id', country: 'country' }, nullPolicies: {},
  projection: 'gross, sale_id AS "saleId", country', analyticsRelation: 'test.sales', productRankings: [],
  retailPool: { async connect() {
    return { async query(statement) {
      if (!statement.startsWith('WITH filtered AS')) return { rows: [] }
      await burstGate
      return { rows: [{ grossSales: '1.00', returns: null, netSales: null, totalOrders: '1',
        returnTransactions: null, averageOrderValue: '1.00' }] }
    }, release() {} }
  } },
}
const distinct = Array.from({ length: 64 }, (_item, index) => queryDashboard(burstDashboard, { country: `country-${index}` }))
await assert.rejects(queryDashboard(burstDashboard, { country: 'country-64' }),
  (error) => error.status === 503 && error.code === 'DASHBOARD_BUSY')
releaseBurst()
await Promise.all(distinct)
console.log('PASS Dashboard rejects distinct-key overload at the bounded in-flight limit')
