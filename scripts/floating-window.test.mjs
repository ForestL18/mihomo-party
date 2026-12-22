/* global globalThis */
/* eslint-disable @typescript-eslint/explicit-function-return-type */
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { registerHooks } from 'node:module'
import { after, test } from 'node:test'

const state = {
  appConfig: { showFloatingWindow: false, customTheme: 'default.css' },
  events: [],
  windows: [],
  patchHook: null
}
globalThis.floatingTestState = state

class MockBrowserWindow extends EventEmitter {
  constructor() {
    super()
    this.destroyed = false
    this.visible = false
    this.webContents = {
      send: (ch) => state.events.push('win-send:' + ch)
    }
    state.windows.push(this)
  }
  isDestroyed() {
    return this.destroyed
  }
  isVisible() {
    return this.visible
  }
  show() {
    this.visible = true
    state.events.push('show')
    this.emit('show')
  }
  setAlwaysOnTop() {
    // noop
  }
  loadURL() {
    // noop
  }
  loadFile() {
    // noop
  }
  destroy() {
    if (this.destroyed) return
    this.destroyed = true
    this.visible = false
    state.events.push('destroy')
    this.emit('closed')
  }
}
globalThis.MockBrowserWindow = MockBrowserWindow

const mocks = {
  '../core/mihomoApi': `export const syncStreams = () => globalThis.floatingTestState.events.push('syncStreams')`,
  '@electron-toolkit/utils': `export const is = { dev: false }`,
  electron: `
    export const BrowserWindow = globalThis.MockBrowserWindow
    export const ipcMain = {
      on: () => {},
      off: () => {},
      emit: (ev) => globalThis.floatingTestState.events.push('ipc:' + ev)
    }
  `,
  'electron-window-state': `export default () => ({ x: 0, y: 0, manage: () => {}, saveState: () => {} })`,
  '../config': `
    const s = () => globalThis.floatingTestState
    export const getAppConfig = async () => s().appConfig
    export const patchAppConfig = async (patch) => {
      if (s().patchHook) await s().patchHook(patch)
      Object.assign(s().appConfig, patch)
    }
  `,
  './theme': `
    export const applyTheme = async () => {}
    export const resetFloatingThemeKey = () => globalThis.floatingTestState.events.push('resetTheme')
  `,
  './tray': `
    export const buildContextMenu = async () => ({ popup: () => {} })
    export const showTrayIcon = async () => globalThis.floatingTestState.events.push('showTray')
  `,
  '..': `
    export const mainWindow = {
      webContents: { send: (ch) => globalThis.floatingTestState.events.push('main:' + ch) }
    }
  `
}

const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (
      context.parentURL?.endsWith('/resolve/floatingWindow.ts') &&
      Object.hasOwn(mocks, specifier)
    ) {
      return {
        shortCircuit: true,
        url: 'data:text/javascript,' + encodeURIComponent(mocks[specifier])
      }
    }
    return next(specifier, context)
  }
})

globalThis.__dirname = '/mock'
const fw = await import('../src/main/resolve/floatingWindow.ts')
hooks.deregister()

after(() => {
  delete globalThis.__dirname
  delete globalThis.floatingTestState
  delete globalThis.MockBrowserWindow
})

test('floatingWindow serializes trigger/show/close interleavings and resets desired state on closed', async () => {
  state.windows.length = 0
  state.events.length = 0
  state.patchHook = null

  // 1. trigger (open) followed by show while patchAppConfig is in flight must end OPEN.
  const patchStarted = Promise.withResolvers()
  const releasePatch = Promise.withResolvers()
  state.patchHook = async () => {
    patchStarted.resolve()
    await releasePatch.promise
    state.patchHook = null
  }
  const t1 = fw.triggerFloatingWindow()
  await patchStarted.promise
  const s1 = fw.showFloatingWindow()
  releasePatch.resolve()
  await Promise.all([t1, s1])
  assert.ok(fw.floatingWindow && !fw.floatingWindow.isDestroyed())
  assert.ok(state.events.includes('main:appConfigUpdated'))
  assert.ok(state.events.includes('ipc:updateTrayMenu'))

  // Simulate ready-to-show and confirm updateTrayMenu fires after win.show() (Linux label sync).
  state.events.length = 0
  fw.floatingWindow.emit('ready-to-show')
  await new Promise((resolve) => setImmediate(resolve))
  await new Promise((resolve) => setImmediate(resolve))
  const showIdx = state.events.indexOf('show')
  const trayIdx = state.events.indexOf('ipc:updateTrayMenu')
  assert.ok(showIdx !== -1 && trayIdx > showIdx)

  // 2. show -> trigger (close) -> close must end CLOSED.
  state.events.length = 0
  const s2 = fw.showFloatingWindow()
  const t2 = fw.triggerFloatingWindow()
  const c2 = fw.closeFloatingWindow()
  await Promise.all([s2, t2, c2])
  assert.equal(fw.floatingWindow, null)
  assert.ok(state.events.includes('destroy'))
  assert.ok(state.events.includes('ipc:updateTrayMenu'))

  // 3. trigger (open) -> external closed event resets floatingDesired so next trigger OPENS cleanly.
  state.events.length = 0
  await fw.triggerFloatingWindow()
  const win = fw.floatingWindow
  assert.ok(win)
  win.destroy()
  assert.equal(fw.floatingWindow, null)

  state.events.length = 0
  await fw.triggerFloatingWindow()
  assert.ok(fw.floatingWindow && !fw.floatingWindow.isDestroyed())
  state.events.length = 0
  await fw.closeFloatingWindow()
  assert.equal(fw.floatingWindow, null)
  assert.ok(state.events.includes('ipc:updateTrayMenu'))
})
