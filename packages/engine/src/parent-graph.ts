interface ParentLink {
  requestId: string
  parentRequestId?: string
}

export function analyzeParents(records: readonly ParentLink[]) {
  const byId = new Map(records.map(record => [record.requestId, record]))
  const roots = new Map<string, string | null>()
  const cyclic = new Set<string>()
  for (const record of records) {
    let current = record.requestId
    if (roots.has(current)) continue
    const path = new Map<string, number>()
    let root: string | null
    while (true) {
      const knownRoot = roots.get(current)
      if (knownRoot !== undefined) {
        root = knownRoot
        break
      }
      const cycleStart = path.get(current)
      if (cycleStart !== undefined) {
        for (const [id, position] of path) {
          if (position >= cycleStart) cyclic.add(id)
        }
        root = null
        break
      }
      path.set(current, path.size)
      const parent = byId.get(current)?.parentRequestId
      if (parent === undefined) {
        root = current
        break
      }
      current = parent
    }
    for (const id of path.keys()) roots.set(id, root)
  }
  return { byId, roots, cyclic }
}
