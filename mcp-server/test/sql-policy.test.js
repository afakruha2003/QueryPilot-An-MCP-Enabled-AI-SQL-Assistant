import test from 'node:test'
import assert from 'node:assert/strict'
import { validateReadOnlySql } from '../src/sql-policy.js'

const approvedMapping = {
  datasetId: 'fixture',
  version: '1',
  approvalStatus: 'approved',
  defaultSchema: 'reviewed_projection',
  approvedObjects: [{ schema: 'reviewed_projection', name: 'browse_v1', columns: ['invoice_code', 'product_name'] }],
}

const allowed = (sql) => validateReadOnlySql(sql, approvedMapping)
const rejected = (sql) => assert.throws(() => validateReadOnlySql(sql, approvedMapping))

test('allows select, joins, aggregation, subqueries, unions, and read-only CTEs', () => {
  assert.equal(allowed('SELECT invoice_code FROM browse_v1').statementType, 'select')
  assert.equal(allowed('SELECT count(*) FROM reviewed_projection.browse_v1').statementType, 'select')
  assert.equal(allowed('SELECT invoice_code::text FROM browse_v1; -- trailing comment').statementType, 'select')
  assert.equal(allowed('SELECT b.invoice_code FROM browse_v1 b JOIN browse_v1 x ON b.invoice_code = x.invoice_code').statementType, 'select')
  assert.equal(allowed('SELECT * FROM (SELECT invoice_code FROM browse_v1) AS q').statementType, 'select')
  assert.equal(allowed('SELECT invoice_code FROM browse_v1 WHERE EXISTS (SELECT 1 FROM browse_v1)').statementType, 'select')
  assert.equal(allowed('WITH q AS (SELECT invoice_code FROM browse_v1) SELECT * FROM q').statementType, 'with')
  assert.equal(allowed('SELECT invoice_code FROM browse_v1 UNION SELECT product_name FROM browse_v1').statementType, 'union')
})

test('rejects writes and schema or privilege changes', () => {
  rejected('INSERT INTO reviewed_projection.browse_v1 VALUES (1)')
  rejected('UPDATE reviewed_projection.browse_v1 SET invoice_code = \'x\'')
  rejected('DELETE FROM reviewed_projection.browse_v1')
  rejected('DROP TABLE reviewed_projection.browse_v1')
  rejected('CREATE TABLE x (id integer)')
  rejected('ALTER TABLE reviewed_projection.browse_v1 ADD COLUMN x integer')
  rejected('GRANT SELECT ON reviewed_projection.browse_v1 TO public')
  rejected('TRUNCATE reviewed_projection.browse_v1')
})

test('rejects data-modifying CTEs, multiple statements, locking, and SELECT INTO', () => {
  rejected('WITH changed AS (DELETE FROM reviewed_projection.browse_v1 RETURNING *) SELECT * FROM changed')
  rejected('SELECT 1; SELECT 2')
  rejected('SELECT * FROM reviewed_projection.browse_v1 FOR UPDATE')
  rejected('SELECT * INTO new_table FROM reviewed_projection.browse_v1')
})

test('rejects unapproved objects and side-effecting or unapproved functions', () => {
  rejected('SELECT * FROM app.accounts')
  rejected('SELECT * FROM public.browse_v1')
  rejected('SELECT * FROM "REVIEWED_PROJECTION"."BROWSE_V1"')
  rejected('SELECT pg_catalog.pg_sleep(1)')
  rejected("SELECT nextval('some_sequence')")
  rejected('SELECT set_config(\'search_path\', \'public\', false)')
  rejected('SELECT * FROM generate_series(1, 1000000)')
  rejected('SELECT current_user')
  rejected('SELECT x OPERATOR(public.+) y FROM browse_v1 x JOIN browse_v1 y ON x.invoice_code = y.invoice_code')
  rejected("SELECT 'reviewed_projection.browse_v1'::regclass")
  rejected("SELECT invoice_code::public.custom_type FROM browse_v1")
})

test('rejects malformed and oversized input and unapproved mappings', () => {
  rejected('SELECT FROM')
  rejected(' '.repeat(20_001))
  assert.throws(() => validateReadOnlySql('SELECT * FROM browse_v1', { ...approvedMapping, approvalStatus: 'draft' }))
})
