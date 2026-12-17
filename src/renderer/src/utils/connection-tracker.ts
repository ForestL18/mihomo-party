import type { Recent } from '../../../shared/recent'

// IPC owns a fresh snapshot each tick, so decorate those rows in place.
// Keep old rows immutable: a detail modal may still reference one of them.
export function trackConnections(
  rows: IMihomoConnectionDetail[],
  previous: Map<string, IMihomoConnectionDetail>,
  history: Recent<IMihomoConnectionDetail>
): { incoming: Map<string, IMihomoConnectionDetail>; changed: boolean } {
  const incoming = new Map<string, IMihomoConnectionDetail>()
  for (const row of rows) {
    const last = previous.get(row.id)
    row.isActive = true
    row.downloadSpeed = last ? row.download - last.download : 0
    row.uploadSpeed = last ? row.upload - last.upload : 0
    incoming.set(row.id, row)
    previous.delete(row.id)
  }
  const changed = previous.size > 0
  // A burst of thousands of disconnects should only allocate history rows
  // for the connections that fit in the ring.
  let skip = previous.size - history.capacity
  for (const row of previous.values()) {
    if (skip-- > 0) continue
    history.push({ ...row, isActive: false, downloadSpeed: 0, uploadSpeed: 0 })
  }
  return { incoming, changed }
}
