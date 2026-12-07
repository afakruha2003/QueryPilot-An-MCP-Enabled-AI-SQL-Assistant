import test from 'node:test'
import assert from 'node:assert/strict'
import { createProfileRuntime } from '../src/runtime.js'

function snapshot(datasetId, version, onEnd = () => {}) {
  return {
    profile: { datasetId, version },
    mapping: { datasetId, version },
    database: { pool: { end: onEnd } },
  }
}

test('activation is atomic, in-flight leases keep their snapshot, and rollback revalidates', async () => {
  let oldClosed = 0
  let builds = 0
  const initial = snapshot('retail-a', '1', () => { oldClosed += 1 })
  const runtime = createProfileRuntime(initial, async (profile) => {
    builds += 1
    if (profile.version === 'bad') throw new Error('candidate invalid')
    return snapshot(profile.datasetId, profile.version)
  })

  const inFlight = runtime.acquire()
  await runtime.activate({ datasetId: 'retail-a', version: '2' })
  assert.equal(runtime.current().version, '2')
  assert.equal(inFlight.snapshot.mapping.version, '1')
  assert.equal(oldClosed, 0)
  inFlight.release()
  inFlight.release()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(oldClosed, 1)

  await assert.rejects(runtime.activate({ datasetId: 'retail-a', version: 'bad' }), /candidate invalid/)
  assert.equal(runtime.current().version, '2')
  const restored = await runtime.rollback()
  assert.deepEqual(restored, { datasetId: 'retail-a', version: '1' })
  assert.equal(runtime.current().version, '1')
  assert.equal(builds, 3)
  await runtime.close()
})

test('activation rejects a reused version without replacing the active snapshot', async () => {
  const runtime = createProfileRuntime(snapshot('retail-a', '1'), async (profile) => snapshot(profile.datasetId, profile.version))
  await assert.rejects(runtime.activate({ datasetId: 'retail-a', version: '1' }), /already used/)
  assert.equal(runtime.current().version, '1')
  await assert.rejects(runtime.rollback(), /No previously active mapping/)
  await runtime.close()
})
