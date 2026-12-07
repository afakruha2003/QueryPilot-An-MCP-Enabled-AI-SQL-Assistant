import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { validateMapping } from '../mcp-server/src/mapping.js'

const directory = resolve(fileURLToPath(new URL('.', import.meta.url)))
const sourcePath = resolve(directory, 'mappings/online-retail-v1.2.0-rule-candidate.json')
const mappingPath = resolve(directory, 'mappings/online-retail-v1.2.1-rule-candidate.json')
if (await readFile(mappingPath, 'utf8').then(() => true, () => false)) {
  throw new Error('The versioned mapping already exists; refusing to overwrite it.')
}

const mapping = JSON.parse(await readFile(sourcePath, 'utf8'))
mapping.version = '1.2.1-rule-candidate'
mapping.productLabels.version = mapping.version
mapping.dashboardAdapter.view = 'analytics_v1_2_1_dev'
mapping.dashboardAdapter.productLabelView = 'product_labels_v1_2_1_dev'
mapping.dashboardAdapter.separateProductLabelProjection = true
mapping.approvedObjects = mapping.approvedObjects.filter(({ name }) =>
  !['analytics_v1_2_0_dev', 'product_labels_v1_2_0_dev'].includes(name))
mapping.approvedObjects.push({
  schema: 'retail_data', name: 'analytics_v1_2_1_dev',
  description: 'Versioned development metrics projection. Preserves all source lines and overall metrics; merchandise eligibility is separate from overall sales eligibility.',
  columns: ['line_id', 'gross', 'sale_id', 'returns', 'return_id', 'date', 'country', 'product', 'sale_units', 'product_identifier', 'merchandise_ranking_eligible', 'merchandise_units'],
}, {
  schema: 'retail_data', name: 'product_labels_v1_2_1_dev',
  description: 'One dataset-specific deterministic display-label candidate per StockCode. Labels are separate from product identity and from the analytics row projection; review status is exposed.',
  columns: ['product_identifier', 'display_label', 'review_status', 'classification', 'merchandise_ranking_eligible'],
})
mapping.notes = mapping.notes.map((note) => note.includes('Dashboard adapter configuration')
  ? 'The Dashboard analytics view retains its existing contract without joining the label candidate view on each transaction. MCP can query the separate versioned product label view; the current Dashboard cannot consume that separate label field without Backend/Frontend contract work.'
  : note)
mapping.notes.push('Version 1.2.1 keeps the product-label mapping as a separate one-row-per-StockCode view so analytics aggregation never joins descriptions onto every source transaction row.')
validateMapping(mapping)
await writeFile(mappingPath, JSON.stringify(mapping, null, 2) + '\n', { flag: 'wx' })
console.log(`Created immutable ${mapping.version} mapping with ${mapping.productLabels.entries.length} product labels; the 1.2.0 mapping remains available for rollback.`)
