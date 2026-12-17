/* global globalThis */
// Run with Node 24: node --test scripts/memory.test.mjs
import { EventEmitter } from 'node:events'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Recent } from '../src/shared/recent.ts'
import { trackConnections } from '../src/renderer/src/utils/connection-tracker.ts'

test('log ring wraps, snapshots are stable and clear releases all entries', () => {
  const logs = new Recent(500)
  for (let i = 0; i < 1501; i++) logs.push(i)
  const snapshot = logs.snapshot()
  logs.clear()
  assert.deepEqual(logs.snapshot(), [])
  assert.deepEqual(
    snapshot,
    Array.from({ length: 500 }, (_, i) => i + 1001)
  )
  logs.push(1)
  assert.deepEqual(logs.snapshot(), [1])
})

test('connection history is capped on the first update after 2999 disconnects', () => {
  const history = new Recent(200)
  const rows = Array.from({ length: 3000 }, (_, i) => ({ id: String(i), download: 10, upload: 3 }))
  const first = trackConnections(rows, new Map(), history)
  assert.equal(first.changed, false)
  const active = { id: '0', download: 20, upload: 7 }
  const next = trackConnections([active], first.incoming, history)
  assert.equal(next.changed, true)
  assert.equal(active.downloadSpeed, 10)
  assert.equal(active.uploadSpeed, 4)
  assert.equal(next.incoming.size, 1)
  assert.equal(history.snapshot().length, 200)
  assert.equal(history.snapshot()[0].id, '2800')
  assert.equal(rows[2999].isActive, true)
  assert.equal(history.snapshot().at(-1).isActive, false)
  const empty = trackConnections([], next.incoming, history)
  assert.equal(history.snapshot().at(-1).id, '0')
  assert.equal(history.snapshot().length, 200)
  assert.equal(trackConnections([], empty.incoming, history).changed, false)
})

import { registerHooks } from 'node:module'
import {
  canDeferSubStore,
  memoryEnvironment,
  needsBackgroundServices
} from '../src/main/utils/memory-policy.ts'

test('soft memory budget is opt-in and accepts only the available presets', () => {
  for (const invalid of [undefined, 0, -1, '128', 4097, NaN]) {
    assert.deepEqual(memoryEnvironment(invalid), {})
  }
  assert.deepEqual(memoryEnvironment(256), { GOMEMLIMIT: '256MiB' })
})

test('scheduled jobs, LAN serving and PAC remain available', () => {
  assert.equal(canDeferSubStore({}), false)
  assert.equal(canDeferSubStore({ deferSubStore: true }), true)
  for (const option of [
    { subStoreHost: '0.0.0.0' },
    { subStoreBackendDownloadCron: '0 * * * *' },
    { subStoreBackendUploadCron: '0 * * * *' },
    { subStoreBackendSyncCron: '0 * * * *' }
  ]) {
    const config = { ...option, useSubStore: true, deferSubStore: true }
    assert.equal(canDeferSubStore(config), false)
    assert.equal(needsBackgroundServices(config), true)
  }
  assert.equal(needsBackgroundServices({ sysProxy: { enable: true, mode: 'auto' } }), true)
  assert.equal(needsBackgroundServices({ sysProxy: { enable: true, mode: 'manual' } }), false)
})

test('visible window collects both streams without mounted detail pages', async (t) => {
  const ipcRenderer = new EventEmitter()
  globalThis.window = { electron: { ipcRenderer } }
  globalThis.document = new EventTarget()
  const hooks = registerHooks({
    resolve(path, ctx, next) {
      if (ctx.parentURL?.endsWith('/live-history.ts') && path.startsWith('.'))
        return next(path + '.ts', ctx)
      return next(path, ctx)
    }
  })
  t.after(() => {
    hooks.deregister()
    delete globalThis.window
    delete globalThis.document
  })
  const { logStore, connectionStore, clearClosed, clearLogs } = await import(
    '../src/renderer/src/utils/live-history.ts'
  )
  assert.equal(ipcRenderer.listenerCount('mihomoLogs'), 1)
  assert.equal(ipcRenderer.listenerCount('mihomoConnections'), 1)
  const log = ipcRenderer.emit.bind(ipcRenderer, 'mihomoLogs', null)
  const tick = ipcRenderer.emit.bind(ipcRenderer, 'mihomoConnections', null)
  let updates = 0
  const off = logStore.subscribe(() => updates++)
  log([{ payload: 'first', receivedAt: Date.now() }])
  off()
  log([{ payload: 'while away', receivedAt: Date.now() }])
  assert.equal(updates, 1)
  const row = { id: 'test', upload: 3, download: 5 }
  tick({ connections: [{ ...row }], uploadTotal: 50, downloadTotal: 60 })
  tick({ connections: [{ ...row, download: 15 }], uploadTotal: 50, downloadTotal: 60 })
  assert.equal(connectionStore.read().activeConnections[0].downloadSpeed, 10)
  tick({ connections: [], uploadTotal: 50, downloadTotal: 60 })
  assert.equal(connectionStore.read().closedConnections[0].id, 'test')
  assert.deepEqual(
    logStore.read().map((l) => l.payload),
    ['first', 'while away']
  )
  clearClosed('test')
  clearLogs()
  assert.deepEqual(connectionStore.read().closedConnections, [])
  assert.deepEqual(logStore.read(), [])
  tick({ connections: [{ ...row }], uploadTotal: 50, downloadTotal: 60 })
  document.hidden = true
  document.dispatchEvent(new Event('visibilitychange'))
  assert.equal(connectionStore.read().activeConnections.length, 1)
  tick({ connections: [{ ...row, download: 25 }], uploadTotal: 50, downloadTotal: 60 })
  assert.equal(connectionStore.read().activeConnections[0].downloadSpeed, 20)
  log([{ receivedAt: Date.now() + 1, payload: 'minimized' }])
  assert.equal(logStore.read().at(-1).payload, 'minimized')
  ipcRenderer.emit('collectionPaused')
  assert.equal(connectionStore.read().activeConnections.length, 0)
  assert.equal(connectionStore.read().closedConnections.length, 0)
})
