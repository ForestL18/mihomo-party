import { Recent } from '../../../shared/recent'
import { trackConnections } from './connection-tracker'

// Page changes must not interrupt collection. Build a snapshot only when a
// mounted consumer asks for it, keeping React work off other routes.
function store<T>(read: () => T): {
  subscribe: (listener: () => void) => () => void
  read: () => T
  changed: () => void
} {
  const listeners = new Set<() => void>()
  let snapshot: T | undefined
  return {
    subscribe(listener: () => void): () => void {
      listeners.add(listener)
      return (): void => {
        listeners.delete(listener)
      }
    },
    read: () => (snapshot ??= read()),
    changed(): void {
      snapshot = undefined
      listeners.forEach((listener) => listener())
    }
  }
}

type LogEntry = IMihomoLogInfo & { receivedAt: number }
const logs = new Recent<LogEntry>(500)
const closed = new Recent<IMihomoConnectionDetail>(200)
let previous = new Map<string, IMihomoConnectionDetail>()
let active: IMihomoConnectionDetail[] = []
let totals = { uploadTotal: 0, downloadTotal: 0 }
let clearedAt = 0
export const logStore = store(() => logs.snapshot())
export const connectionStore = store(() => ({
  activeConnections: active,
  closedConnections: closed.snapshot(),
  connectionsInfo: totals
}))

export function clearLogs(): void {
  clearedAt = Date.now()
  logs.clear()
  logStore.changed()
}

export function clearClosed(id?: string): void {
  const remaining = id ? closed.snapshot().filter((row) => row.id !== id) : []
  closed.clear()
  remaining.forEach((row) => closed.push(row))
  connectionStore.changed()
}

const ipc = window.electron.ipcRenderer
const offLogs = ipc.on('mihomoLogs', (_event, batch: LogEntry[]) => {
  for (const log of batch) {
    if (log.receivedAt > clearedAt) logs.push(log)
  }
  logStore.changed()
})
const offConnections = ipc.on('mihomoConnections', (_event, info: IMihomoConnectionsInfo) => {
  totals = { uploadTotal: info.uploadTotal, downloadTotal: info.downloadTotal }
  active = info.connections ?? []
  previous = trackConnections(active, previous, closed).incoming
  connectionStore.changed()
})
const offPause = ipc.on('collectionPaused', () => {
  previous.clear()
  active = []
  connectionStore.changed()
})
if (import.meta.hot)
  import.meta.hot.dispose(() => {
    offLogs()
    offConnections()
    offPause()
  })
