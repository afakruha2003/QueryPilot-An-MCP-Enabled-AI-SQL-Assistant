/** Atomic in-process profile swaps with leases for requests already in flight. */
export function createProfileRuntime(initialSnapshot, buildSnapshot) {
  let active = initialSnapshot
  let previousProfile = null
  let closed = false
  const seenVersions = new Set([identity(initialSnapshot.profile)])

  function acquire() {
    if (closed) throw new Error('MCP runtime is shutting down.')
    const snapshot = active
    snapshot.references = (snapshot.references || 0) + 1
    let released = false
    return {
      snapshot,
      release() {
        if (released) return
        released = true
        snapshot.references -= 1
        if (snapshot.retiring && snapshot.references === 0) void dispose(snapshot)
      },
    }
  }

  async function dispose(snapshot) {
    if (snapshot.disposed) return
    snapshot.disposed = true
    await Promise.resolve(snapshot.database?.pool.end?.()).catch(() => {})
  }

  function retire(snapshot) {
    snapshot.retiring = true
    if ((snapshot.references || 0) === 0) void dispose(snapshot)
  }

  async function swap(profile, allowPreviouslyUsed = false) {
    const key = identity(profile)
    if (!allowPreviouslyUsed && seenVersions.has(key)) {
      throw new Error('Dataset version already used. Choose a new immutable version or use rollback.')
    }
    const candidate = await buildSnapshot(profile)
    if (identity(candidate.profile) !== key) {
      await dispose(candidate)
      throw new Error('Validated snapshot identity does not match the requested profile.')
    }
    const old = active
    active = candidate
    previousProfile = old.profile
    seenVersions.add(key)
    retire(old)
    return { datasetId: candidate.profile.datasetId, version: candidate.profile.version }
  }

  return {
    acquire,
    current: () => active.profile,
    async activate(profile) {
      if (closed) throw new Error('MCP runtime is shutting down.')
      return swap(profile)
    },
    async rollback() {
      if (closed) throw new Error('MCP runtime is shutting down.')
      if (!previousProfile) throw new Error('No previously active mapping is available for rollback.')
      return swap(previousProfile, true)
    },
    async close() {
      closed = true
      const snapshot = active
      active = { profile: {}, references: 0 }
      retire(snapshot)
    },
  }
}

function identity(profile) {
  if (!profile || typeof profile.datasetId !== 'string' || typeof profile.version !== 'string') {
    throw new Error('Profile must define a datasetId and version.')
  }
  return JSON.stringify([profile.datasetId, profile.version])
}
