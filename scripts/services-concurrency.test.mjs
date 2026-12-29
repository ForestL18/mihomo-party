/* global globalThis */
/* eslint-disable @typescript-eslint/explicit-function-return-type */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import AdmZip from 'adm-zip'

const dir = await mkdtemp(join(tmpdir(), 'party-services-'))
const themesDir = join(dir, 'themes')
const homeDir = join(dir, 'home')
await mkdir(themesDir, { recursive: true })
await mkdir(homeDir, { recursive: true })
await writeFile(join(dir, 'config.yaml'), 'language: en-US\n')
await writeFile(join(dir, 'mihomo.yaml'), 'mode: rule\n')
await writeFile(join(dir, 'profile.yaml'), 'items: []\n')
await writeFile(join(dir, 'override.yaml'), 'items: []\n')
await writeFile(join(themesDir, 'a.css'), '/* A */\nbody { color: red; }\n')
await writeFile(join(themesDir, 'b.css'), '/* B */\nbody { color: blue; }\n')

const state = {
  events: [],
  appConfig: {
    webdavUrl: 'https://dav.invalid',
    webdavUsername: 'u',
    webdavPassword: 'p',
    webdavDir: 'mihomo-party',
    githubToken: 'tok',
    pauseSSID: ['CorpWiFi']
  },
  controled: { 'mixed-port': 7890, mode: 'rule' },
  webdavClient: {
    createDirectory: async () => {},
    putFileContents: async () => true,
    getFileContents: async () => Buffer.alloc(0)
  },
  ssidStdout: '',
  applyCoreConfigPatch: async () => {},
  runtimeConfigStr: 'v1',
  gists: [],
  gistAxios: null,
  mainWindow: null,
  floatingWindow: null,
  runtimeRevision: 1,
  runtimeGroups: [{ name: 'Proxy', url: 'https://test.invalid' }],
  mihomoApiGet: null
}
globalThis.servicesTestState = state

const dirsStub = `
  import { join } from 'node:path'
  const root = ${JSON.stringify(dir)}
  export const dataDir = () => root
  export const appConfigPath = () => join(root, 'config.yaml')
  export const controledMihomoConfigPath = () => join(root, 'mihomo.yaml')
  export const profileConfigPath = () => join(root, 'profile.yaml')
  export const overrideConfigPath = () => join(root, 'override.yaml')
  export const themesDir = () => join(root, 'themes')
  export const profilesDir = () => join(root, 'profiles')
  export const overrideDir = () => join(root, 'override')
  export const subStoreDir = () => join(root, 'substore')
  export const homeDir = ${JSON.stringify(homeDir)}
  export const taskDir = () => join(root, 'task')
  export const exePath = () => join(root, 'mihomo-party')
`

const configStub = `
  const s = () => globalThis.servicesTestState
  export const getAppConfig = async () => s().appConfig
  export const getControledMihomoConfig = async () => s().controled
  export const patchControledMihomoConfig = async (patch) => { Object.assign(s().controled, patch) }
  export const flushAppConfig = async () => { s().events.push('flush-app') }
  export const flushControledMihomoConfig = async () => { s().events.push('flush-controled') }
  export const flushProfileConfig = async () => { s().events.push('flush-profile') }
  export const flushOverrideConfig = async () => { s().events.push('flush-override') }
  export const resetAppConfigCache = async () => { s().events.push('reset-app') }
  export const resetControledMihomoConfigCache = async () => { s().events.push('reset-controled') }
  export const resetProfileConfigCache = async () => { s().events.push('reset-profile') }
  export const resetOverrideConfigCache = async () => { s().events.push('reset-override') }
  export const withAppConfigLock = async (fn) => { s().events.push('lock-app'); try { return await fn() } finally { s().events.push('reset-app') } }
  export const withControledMihomoConfigLock = async (fn) => { s().events.push('lock-controled'); try { return await fn() } finally { s().events.push('reset-controled') } }
  export const withOverrideConfigLock = async (fn) => { s().events.push('lock-override'); try { return await fn() } finally { s().events.push('reset-override') } }
  export const withProfileConfigLock = async (fn) => { s().events.push('lock-profile'); try { return await fn() } finally { s().events.push('reset-profile') } }
`

const backupDepsStub = `
  const s = () => globalThis.servicesTestState
  export const clearProfileUpdaters = () => { s().events.push('clear-updaters') }
  export const initProfileUpdater = async () => { s().events.push('init-updaters') }
  export const stopCore = async () => { s().events.push('stop-core') }
  export const beginRestoreSuspend = async () => {
    s().events.push('begin-suspend')
    if (s().failSuspend) throw new Error('suspend failed')
  }
  export const endRestoreSuspend = () => { s().events.push('end-suspend') }
  export const isCoreClosing = () => Boolean(s().coreClosing)
  export const isCoreBusyOrStopping = () => Boolean(s().coreClosing || s().coreBusy)
  export const startOrResumeCore = async () => { s().events.push('resume-core'); await s().onResumeCore?.() }
  export const restartCore = async (opts) => { await opts?.beforeRestart?.() }
  export const quitWithoutCore = async () => {}
  export const stopSSIDCheck = () => { s().events.push('stop-ssid') }
  export const startSSIDCheck = async () => { s().events.push('start-ssid') }
  export const stopSubStoreBackendServer = async () => { s().events.push('stop-substore-be') }
  export const stopSubStoreFrontendServer = async () => { s().events.push('stop-substore-fe') }
  export const startSubStoreBackendServer = async () => { s().events.push('start-substore-be') }
  export const startSubStoreFrontendServer = async () => { s().events.push('start-substore-fe') }
  export const applyCoreConfigPatch = async (patch) => await s().applyCoreConfigPatch(patch)
  export const getDefaultDevice = async () => 'en0'
  export const toggleSysProxy = async () => true
  export const syncSysProxyAutoRun = async (enabled) => { s().events.push('sync-autorun:' + enabled) }
  export const mihomoIpcPath = '/tmp/mock.sock'
`

const webdavStub = `
  export const createClient = () => globalThis.servicesTestState.webdavClient
`

const electronStub = `
  const s = () => globalThis.servicesTestState
  export const app = {
    relaunch: () => s().events.push('app:relaunch'),
    quit: () => s().events.push('app:quit')
  }
  export const dialog = { showErrorBox: (_title, msg) => s().events.push('dialog:' + msg) }
  export const ipcMain = { emit: (ev) => s().events.push('ipc:' + ev) }
  export const net = { isOnline: () => true }
  export class Notification { show() {} }
  export const globalShortcut = {
    register: (acc, cb) => s().shortcuts.register(acc, cb),
    unregister: (acc) => s().shortcuts.unregister(acc),
    isRegistered: (acc) => s().shortcuts.isRegistered(acc)
  }
`

const indexStub = `
  export const triggerMainWindow = () => {}
  export let mainWindow = {
    isDestroyed: () => globalThis.servicesTestState.mainWindow?.isDestroyed?.() ?? false,
    webContents: {
      send: (ch) => globalThis.servicesTestState.events.push('send:' + ch),
      insertCSS: (css) => globalThis.servicesTestState.mainWindow.webContents.insertCSS(css),
      removeInsertedCSS: (k) => globalThis.servicesTestState.mainWindow.webContents.removeInsertedCSS(k)
    }
  }
`

const floatingStub = `
  export const triggerFloatingWindow = async () => {}
  export let floatingWindow = {
    isDestroyed: () => globalThis.servicesTestState.floatingWindow?.isDestroyed?.() ?? true,
    webContents: {
      send: (ch) => globalThis.servicesTestState.events.push('floating:' + ch),
      insertCSS: (css) => globalThis.servicesTestState.floatingWindow.webContents.insertCSS(css),
      removeInsertedCSS: (k) => globalThis.servicesTestState.floatingWindow.webContents.removeInsertedCSS(k)
    }
  }
`

const factoryStub = `
  export let runtimeRevision = 1
  export let runtimeGroups = [{ name: 'Proxy', url: 'https://test.invalid' }]
  export const getRuntimeConfigStr = async () => globalThis.servicesTestState.runtimeConfigStr
  export const __setRuntime = (rev, groups) => {
    runtimeRevision = rev
    runtimeGroups = groups
  }
`

const axiosStub = `
  const s = () => globalThis.servicesTestState
  export const AxiosInstance = undefined
  export default {
    get: (...args) => s().gistAxios.get(...args),
    post: (...args) => s().gistAxios.post(...args),
    patch: (...args) => s().gistAxios.patch(...args),
    create: () => ({
      interceptors: { response: { use: () => {} } },
      get: (...args) => s().mihomoApiGet(...args)
    })
  }
`

const childProcessStub = `
  export const exec = (_cmd, cb) => {
    const out = globalThis.servicesTestState.ssidStdout
    if (typeof out === 'function') return out(cb)
    cb(null, { stdout: out, stderr: '' })
  }
`

const hooks = registerHooks({
  resolve(specifier, context, next) {
    const parent = context.parentURL || ''
    if (
      parent.endsWith('/resolve/backup.ts') ||
      parent.endsWith('/sys/ssid.ts') ||
      parent.endsWith('/resolve/gistApi.ts') ||
      parent.endsWith('/resolve/theme.ts') ||
      parent.endsWith('/resolve/shortcut.ts') ||
      parent.endsWith('/sys/autoRun.ts') ||
      parent.endsWith('/core/mihomoApi.ts')
    ) {
      if (specifier === '../utils/dirs')
        return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(dirsStub) }
      if (specifier === '../utils/memory-policy') return next('../utils/memory-policy.ts', context)
      if (specifier === '../config')
        return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(configStub) }
      if (
        specifier === '../core/profileUpdater' ||
        specifier === '../core/manager' ||
        specifier === './manager' ||
        specifier === '../sys/ssid' ||
        specifier === '../sys/sysproxy' ||
        specifier === './sysproxy' ||
        specifier === './server'
      ) {
        return {
          shortCircuit: true,
          url: 'data:text/javascript,' + encodeURIComponent(backupDepsStub)
        }
      }
      if (specifier === 'webdav/dist/node/index.js')
        return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(webdavStub) }
      if (specifier === 'electron')
        return {
          shortCircuit: true,
          url: 'data:text/javascript,' + encodeURIComponent(electronStub)
        }
      if (specifier === '..')
        return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(indexStub) }
      if (specifier === './floatingWindow' || specifier === '../resolve/floatingWindow')
        return {
          shortCircuit: true,
          url: 'data:text/javascript,' + encodeURIComponent(floatingStub)
        }
      if (specifier === '../core/factory' || specifier === './factory')
        return {
          shortCircuit: true,
          url: 'data:text/javascript,' + encodeURIComponent(factoryStub)
        }
      if (specifier === 'axios')
        return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(axiosStub) }
      if (specifier === 'child_process' && parent.endsWith('/sys/ssid.ts'))
        return {
          shortCircuit: true,
          url: 'data:text/javascript,' + encodeURIComponent(childProcessStub)
        }
      if (specifier === 'i18next' || specifier === '../../shared/i18n')
        return {
          shortCircuit: true,
          url:
            'data:text/javascript,' +
            encodeURIComponent('export const t = (k) => k; export default { t }')
        }
      if (specifier === '../utils/quit-actions') return next('../utils/quit-actions.ts', context)
      if (specifier === '../resolve/tray')
        return {
          shortCircuit: true,
          url: 'data:text/javascript,' + encodeURIComponent('export const tray = null')
        }
      if (specifier === '../utils/calc')
        return {
          shortCircuit: true,
          url: 'data:text/javascript,' + encodeURIComponent('export const calcTraffic = () => ""')
        }
      if (specifier === '../../shared/recent') return next('../../shared/recent.ts', context)
    }
    return next(specifier, context)
  }
})

const backup = await import('../src/main/resolve/backup.ts')
const ssid = await import('../src/main/sys/ssid.ts')
const gistApi = await import('../src/main/resolve/gistApi.ts')
const theme = await import('../src/main/resolve/theme.ts')
const shortcut = await import('../src/main/resolve/shortcut.ts')
const autoRun = await import('../src/main/sys/autoRun.ts')
const quitActions = await import('../src/main/utils/quit-actions.ts')
const mihomoApi = await import('../src/main/core/mihomoApi.ts')
// Retrieve the exact mocked factory instance bound to mihomoApi
const factoryUrl = 'data:text/javascript,' + encodeURIComponent(factoryStub)
const factoryMock = await import(factoryUrl)

after(async () => {
  ssid.stopSSIDCheck()
  hooks.deregister()
  delete globalThis.servicesTestState
  await rm(dir, { recursive: true, force: true, maxRetries: 5 })
})

test('webdavRestore quiesces services, locks & invalidates caches, rejects zip traversal, recovers on failure, and serializes with backup', async () => {
  // 1. Unsafe zip entry path traversal is rejected before suspending core or writing files.
  const evilZip = new AdmZip()
  evilZip.addFile('xx/escaped.txt', Buffer.from('pwned'))
  const evilBuf = Buffer.from(evilZip.toBuffer())
  for (
    let offset = evilBuf.indexOf('xx/escaped.txt');
    offset !== -1;
    offset = evilBuf.indexOf('xx/escaped.txt', offset + 1)
  ) {
    evilBuf.write('../escaped.txt', offset, 'utf8')
  }
  state.events.length = 0
  state.webdavClient.getFileContents = async () => evilBuf
  await assert.rejects(backup.webdavRestore('evil.zip'), /Unsafe backup entry path/)
  assert.equal(state.events.includes('begin-suspend'), false)
  assert.equal(existsSync(join(dir, '..', 'escaped.txt')), false)

  // 2. Valid restore quiesces background services, suspends core, extracts under all 4 config locks, and resets caches.
  const goodZip = new AdmZip()
  goodZip.addFile('config.yaml', Buffer.from('language: zh-CN\n'))
  state.events.length = 0
  const started = Promise.withResolvers()
  const release = Promise.withResolvers()
  state.webdavClient.getFileContents = async () => {
    started.resolve()
    await release.promise
    return goodZip.toBuffer()
  }
  const uploaded = []
  state.webdavClient.putFileContents = async (name) => {
    uploaded.push(name)
    state.events.push('backup-put')
    return true
  }

  const restoring = backup.webdavRestore('good.zip')
  await started.promise
  const backingUp = backup.webdavBackup()
  release.resolve()
  await Promise.all([restoring, backingUp])

  assert.equal(await readFile(join(dir, 'config.yaml'), 'utf8'), 'language: zh-CN\n')
  assert.equal(uploaded.length, 1)
  // Restore must finish resetting caches before queued backup runs.
  const resetIdx = state.events.indexOf('reset-app')
  const putIdx = state.events.indexOf('backup-put')
  const lockProfileIdx = state.events.indexOf('lock-profile')
  const lockControledIdx = state.events.indexOf('lock-controled')
  const lockOverrideIdx = state.events.indexOf('lock-override')
  const lockAppIdx = state.events.indexOf('lock-app')
  assert.ok(state.events.includes('clear-updaters'))
  assert.ok(state.events.includes('stop-ssid'))
  assert.ok(state.events.includes('begin-suspend'))
  assert.ok(
    lockProfileIdx !== -1 &&
      lockProfileIdx < lockControledIdx &&
      lockControledIdx < lockOverrideIdx &&
      lockOverrideIdx < lockAppIdx,
    `Expected P→C→O→A lock order, got: ${state.events.join(',')}`
  )
  assert.ok(state.events.includes('stop-substore-be'))
  assert.ok(state.events.includes('stop-substore-fe'))
  assert.ok(resetIdx !== -1 && putIdx > resetIdx)

  // 3. Failure during beginRestoreSuspend recovers core, updaters, SSID, and Sub-Store.
  state.events.length = 0
  state.failSuspend = true
  state.coreClosing = false
  state.webdavClient.getFileContents = async () => goodZip.toBuffer()
  await assert.rejects(backup.webdavRestore('good.zip'), /suspend failed/)
  state.failSuspend = false
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(state.events.includes('end-suspend'), false)
  assert.ok(state.events.includes('resume-core'))
  assert.ok(state.events.includes('init-updaters'))
  assert.ok(state.events.includes('start-ssid'))
  assert.ok(state.events.includes('start-substore-fe'))
  assert.ok(state.events.includes('start-substore-be'))

  // 4. If isCoreClosing() flips true during startOrResumeCore(), background services are NOT re-armed.
  state.events.length = 0
  state.failSuspend = true
  state.coreClosing = false
  state.onResumeCore = () => {
    state.coreClosing = true
  }
  await assert.rejects(backup.webdavRestore('good.zip'), /suspend failed/)
  state.failSuspend = false
  state.coreClosing = false
  state.onResumeCore = undefined
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(state.events.includes('init-updaters'), false)
  assert.equal(state.events.includes('start-ssid'), false)
  assert.equal(state.events.includes('start-substore-fe'), false)
  assert.equal(state.events.includes('start-substore-be'), false)

  // 5. listWebdavBackups and webdavDelete flush appConfig before reading WebDAV credentials.
  state.events.length = 0
  state.webdavClient.getDirectoryContents = async () => [{ basename: 'a.zip' }]
  state.webdavClient.deleteFile = async () => {}
  assert.deepEqual(await backup.listWebdavBackups(), ['a.zip'])
  assert.ok(state.events.includes('flush-app'))
  state.events.length = 0
  await backup.webdavDelete('a.zip')
  assert.ok(state.events.includes('flush-app'))
})

test('ssid.ts retries after failure, reacts to pauseSSID edits, preserves manual mode changes, and aborts on stop', async (t) => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')
  Object.defineProperty(process, 'platform', { value: 'linux', configurable: true })
  t.after(() => {
    Object.defineProperty(process, 'platform', platform)
    ssid.stopSSIDCheck()
  })

  // First attempt fails -> lastSSID must not be recorded so second attempt retries.
  let attempts = 0
  state.appConfig.pauseSSID = ['CorpWiFi']
  state.controled.mode = 'rule'
  state.ssidStdout = 'CorpWiFi\n'
  state.applyCoreConfigPatch = async (patch) => {
    attempts++
    state.controled.mode = patch.mode
    if (attempts === 1) throw new Error('core busy')
  }

  await ssid.startSSIDCheck()
  assert.equal(attempts, 1)
  await ssid.checkSSID()
  assert.equal(attempts, 2)
  assert.equal(state.controled.mode, 'direct')
  // Third attempt with same SSID & same pauseSSID is skipped.
  await ssid.checkSSID()
  assert.equal(attempts, 2)

  // Editing pauseSSID while still on CorpWiFi must trigger re-evaluation -> back to 'rule'.
  state.appConfig.pauseSSID = ['OtherWiFi']
  await ssid.checkSSID()
  assert.equal(attempts, 3)
  assert.equal(state.controled.mode, 'rule')

  // Manual mode change during in-flight getCurrentSSID() must NOT be clobbered.
  const modeRaceEntered = Promise.withResolvers()
  const modeRaceRelease = Promise.withResolvers()
  state.ssidStdout = (cb) => {
    modeRaceEntered.resolve()
    modeRaceRelease.promise.then(() => cb(null, { stdout: 'OtherWiFi\n' }))
  }
  const raceCheck = ssid.checkSSID()
  await modeRaceEntered.promise
  state.controled.mode = 'global'
  modeRaceRelease.resolve()
  await raceCheck
  assert.equal(attempts, 3)
  assert.equal(state.controled.mode, 'global')

  // In-flight check aborted by stopSSIDCheck must not call applyCoreConfigPatch.
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  state.ssidStdout = (cb) => {
    entered.resolve()
    release.promise.then(() => cb(null, { stdout: 'HomeWiFi\n' }))
  }
  const pending = ssid.checkSSID()
  await entered.promise
  ssid.stopSSIDCheck()
  release.resolve()
  await pending
  assert.equal(attempts, 3)

  // stopSSIDCheck() followed immediately by startSSIDCheck() must still invalidate old-epoch in-flight check.
  const oldEntered = Promise.withResolvers()
  const oldRelease = Promise.withResolvers()
  let callIdx = 0
  state.ssidStdout = (cb) => {
    callIdx++
    if (callIdx === 1) {
      oldEntered.resolve()
      oldRelease.promise.then(() => cb(null, { stdout: 'OtherWiFi\n' }))
    } else {
      cb(null, { stdout: 'HomeWiFi\n' })
    }
  }
  state.controled.mode = 'rule'
  const firstStart = ssid.startSSIDCheck()
  await oldEntered.promise
  ssid.stopSSIDCheck()
  // Restart immediately with a new epoch while old getCurrentSSID() is still pending.
  const secondStart = ssid.startSSIDCheck()
  oldRelease.resolve()
  await Promise.all([firstStart, secondStart])
  assert.equal(attempts, 3)
  assert.equal(state.controled.mode, 'rule')
})

test('shortcut.ts preserves old shortcut on failed register, handles duplicate confirm, avoids leaking old keys, and enforces cross-action ownership', async () => {
  const registered = new Map()
  const conflictKey = 'Ctrl+Conflict'
  state.shortcuts = {
    register: (acc, cb) => {
      if (acc === conflictKey || registered.has(acc)) return false
      registered.set(acc, cb)
      return true
    },
    unregister: (acc) => {
      registered.delete(acc)
    },
    isRegistered: (acc) => registered.has(acc)
  }

  // Register Ctrl+1 cleanly.
  assert.equal(await shortcut.registerShortcut('', 'Ctrl+1', 'showWindowShortcut'), true)
  assert.deepEqual([...registered.keys()], ['Ctrl+1'])

  // Failed registration of conflicting key MUST keep Ctrl+1 active.
  assert.equal(await shortcut.registerShortcut('Ctrl+1', conflictKey, 'showWindowShortcut'), false)
  assert.deepEqual([...registered.keys()], ['Ctrl+1'])

  // Duplicate Confirm with stale oldShortcut succeeds idempotently.
  assert.equal(await shortcut.registerShortcut('', 'Ctrl+1', 'showWindowShortcut'), true)
  assert.deepEqual([...registered.keys()], ['Ctrl+1'])

  // Rapid Ctrl+1 -> Ctrl+2 -> Ctrl+3 with stale oldShortcut='Ctrl+1' must NOT leak Ctrl+2.
  const [ok2, ok3] = await Promise.all([
    shortcut.registerShortcut('Ctrl+1', 'Ctrl+2', 'showWindowShortcut'),
    shortcut.registerShortcut('Ctrl+1', 'Ctrl+3', 'showWindowShortcut')
  ])
  assert.equal(ok2, true)
  assert.equal(ok3, true)
  assert.deepEqual([...registered.keys()], ['Ctrl+3'])

  // Cross-action conflict: action B cannot steal action A's live Ctrl+3 shortcut.
  assert.equal(await shortcut.registerShortcut('', 'Ctrl+3', 'ruleModeShortcut'), false)
  assert.equal(registered.has('Ctrl+3'), true)

  // Action A clears Ctrl+3, action B claims Ctrl+3, then A uses stale oldShortcut='Ctrl+3' on clear & rebind.
  assert.equal(await shortcut.registerShortcut('Ctrl+3', '', 'showWindowShortcut'), true)
  assert.equal(await shortcut.registerShortcut('', 'Ctrl+3', 'ruleModeShortcut'), true)
  assert.equal(await shortcut.registerShortcut('Ctrl+3', '', 'showWindowShortcut'), true)
  assert.equal(registered.has('Ctrl+3'), true)
  assert.equal(await shortcut.registerShortcut('Ctrl+3', 'Ctrl+4', 'showWindowShortcut'), true)
  assert.equal(registered.has('Ctrl+3'), true)
  assert.equal(registered.has('Ctrl+4'), true)
})

test('gistApi.ts serializes getGistUrl and coalesces concurrent uploadRuntimeConfig without duplicate Gists', async () => {
  state.gists = []
  state.runtimeConfigStr = 'v1'
  let creates = 0
  let updates = []
  const firstPostStarted = Promise.withResolvers()
  const releaseFirstPost = Promise.withResolvers()

  state.gistAxios = {
    get: async () => ({ data: [...state.gists] }),
    post: async (_url, body) => {
      creates++
      firstPostStarted.resolve()
      await releaseFirstPost.promise
      const created = {
        id: 'gist-' + creates,
        description: body.description,
        html_url: 'https://gist.github.com/u/gist-' + creates,
        content: body.files['mihomo-party.yaml'].content
      }
      state.gists.push(created)
      return { data: created }
    },
    patch: async (_url, body) => {
      updates.push(body.files['mihomo-party.yaml'].content)
      return { data: {} }
    }
  }

  const first = gistApi.uploadRuntimeConfig()
  await firstPostStarted.promise
  // Queue multiple concurrent uploads + getGistUrl while first create is in flight.
  state.runtimeConfigStr = 'v2'
  const second = gistApi.uploadRuntimeConfig()
  state.runtimeConfigStr = 'v3'
  const third = gistApi.uploadRuntimeConfig()
  const urlPromise = gistApi.getGistUrl()

  releaseFirstPost.resolve()
  const [, , , url] = await Promise.all([first, second, third, urlPromise])

  // Only ONE gist created, and coalesced follow-up uploaded latest 'v3' via PATCH.
  assert.equal(creates, 1)
  assert.deepEqual(updates, ['v3'])
  assert.equal(url, 'https://gist.github.com/u/gist-1')
})

test('theme.ts serializes concurrent applyTheme without leaking CSS keys and slow fetchThemes does not block applyTheme', async () => {
  const activeKeys = new Set()
  let seq = 0
  const firstInsertStarted = Promise.withResolvers()
  const releaseFirstInsert = Promise.withResolvers()

  state.mainWindow = {
    isDestroyed: () => false,
    webContents: {
      insertCSS: async (css) => {
        const key = 'key-' + ++seq
        if (seq === 1) {
          firstInsertStarted.resolve()
          await releaseFirstInsert.promise
        }
        activeKeys.add(key + ':' + css.trim().split('\n')[0])
        return key
      },
      removeInsertedCSS: async (key) => {
        for (const entry of [...activeKeys]) {
          if (entry.startsWith(key + ':')) activeKeys.delete(entry)
        }
      }
    }
  }
  state.floatingWindow = { isDestroyed: () => true }

  const p1 = theme.applyTheme('a.css')
  await firstInsertStarted.promise
  const p2 = theme.applyTheme('b.css')
  releaseFirstInsert.resolve()
  await Promise.all([p1, p2])

  // Only the second theme's CSS key remains active; key-1 was cleanly removed before key-2 was inserted.
  assert.deepEqual([...activeKeys], ['key-2:/* B */'])

  // Slow network download in fetchThemes() must NOT block applyTheme().
  const fetchStarted = Promise.withResolvers()
  const releaseFetch = Promise.withResolvers()
  const themeZip = new AdmZip()
  themeZip.addFile('c.css', Buffer.from('/* C */\nbody { color: green; }\n'))
  state.gistAxios = {
    get: async () => {
      fetchStarted.resolve()
      await releaseFetch.promise
      return { data: themeZip.toBuffer() }
    }
  }
  const fetching = theme.fetchThemes()
  await fetchStarted.promise
  // applyTheme completes while fetchThemes network request is still pending!
  await theme.applyTheme('a.css')
  assert.deepEqual([...activeKeys], ['key-3:/* A */'])
  releaseFetch.resolve()
  await fetching

  // Resetting main theme key after window recreate skips stale removeInsertedCSS.
  theme.resetMainThemeKey()
  let removed = 0
  state.mainWindow.webContents.removeInsertedCSS = async () => {
    removed++
  }
  await theme.applyTheme('a.css')
  assert.equal(removed, 0)
})

test('autoRun.ts serializes concurrent enable and disable cleanly on Linux without ENOENT', async (t) => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')
  const origXdg = process.env.XDG_CONFIG_HOME
  Object.defineProperty(process, 'platform', { value: 'linux', configurable: true })
  delete process.env.XDG_CONFIG_HOME
  t.after(() => {
    Object.defineProperty(process, 'platform', platform)
    if (origXdg === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = origXdg
  })
  globalThis.servicesTestState.events = []

  // Default path without XDG_CONFIG_HOME writes to homeDir/.config/autostart/mihomo-party.desktop.
  await Promise.all([
    autoRun.enableAutoRun(),
    autoRun.disableAutoRun(),
    autoRun.disableAutoRun(),
    autoRun.enableAutoRun()
  ])
  assert.equal(await autoRun.checkAutoRun(), true)
  assert.equal(existsSync(join(homeDir, '.config', 'autostart', 'mihomo-party.desktop')), true)
  assert.deepEqual(globalThis.servicesTestState.events, [
    'sync-autorun:true',
    'sync-autorun:false',
    'sync-autorun:false',
    'sync-autorun:true'
  ])
  await autoRun.disableAutoRun()
  assert.equal(await autoRun.checkAutoRun(), false)
  assert.equal(globalThis.servicesTestState.events.at(-1), 'sync-autorun:false')

  // Custom XDG_CONFIG_HOME is respected on Linux.
  const customXdg = join(dir, 'xdg-config')
  process.env.XDG_CONFIG_HOME = customXdg
  await autoRun.enableAutoRun()
  assert.equal(await autoRun.checkAutoRun(), true)
  assert.equal(existsSync(join(customXdg, 'autostart', 'mihomo-party.desktop')), true)
  await autoRun.disableAutoRun()
  assert.equal(await autoRun.checkAutoRun(), false)
})

test('quit-actions.ts runs deferred action once and clearQuitAction cancels it on failed quit', () => {
  let runs = 0
  quitActions.setQuitAction(() => {
    runs++
  })
  quitActions.clearQuitAction()
  quitActions.runQuitAction()
  assert.equal(runs, 0)

  quitActions.setQuitAction(() => {
    runs++
  })
  quitActions.runQuitAction()
  quitActions.runQuitAction()
  assert.equal(runs, 1)
})

test('mihomoApi.groupSnapshot retries on mid-fetch runtimeRevision change and filters missing proxies', async () => {
  let fetchCount = 0
  factoryMock.__setRuntime(1, [{ name: 'Proxy', url: 'https://a.invalid' }])

  state.mihomoApiGet = async (url) => {
    if (url === '/proxies') {
      fetchCount++
      if (fetchCount === 1) {
        // Simulate generateProfile bumping runtimeRevision mid-fetch.
        factoryMock.__setRuntime(2, [{ name: 'Proxy', url: 'https://b.invalid' }])
      }
      return Buffer.from(
        JSON.stringify({
          proxies: {
            Proxy: {
              name: 'Proxy',
              type: 'Selector',
              now: 'NodeA',
              all: ['NodeA', 'RemovedNode']
            },
            NodeA: { name: 'NodeA', type: 'Shadowsocks', history: [] },
            GLOBAL: { name: 'GLOBAL', type: 'Selector', now: 'Proxy', all: ['Proxy', 'Ghost'] }
          }
        })
      )
    }
    return Buffer.from(
      JSON.stringify({
        providers: {
          sub1: {
            name: 'sub1',
            vehicleType: 'HTTP',
            proxies: [{ name: 'NodeA', type: 'Shadowsocks', history: [] }]
          }
        }
      })
    )
  }

  const snap = await mihomoApi.groupSnapshot()
  assert.equal(fetchCount, 2)
  const proxyGroup = snap.groups.find((g) => g.name === 'Proxy')
  assert.equal(proxyGroup.testUrl, 'https://b.invalid')
  assert.deepEqual(
    proxyGroup.all.map((p) => p.name),
    ['NodeA']
  )
  assert.equal(proxyGroup.all[0]['provider-name'], 'sub1')
  const globalGroup = snap.groups.find((g) => g.name === 'GLOBAL')
  assert.deepEqual(
    globalGroup.all.map((p) => p.name),
    ['Proxy']
  )
})

test('ssid.ts does not clobber global mode on undefined SSID startup, non-paused Wi-Fi, or unrelated pauseSSID edits', async (t) => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')
  Object.defineProperty(process, 'platform', { value: 'linux', configurable: true })
  t.after(() => {
    Object.defineProperty(process, 'platform', platform)
    ssid.stopSSIDCheck()
  })

  let patchCalls = 0
  state.appConfig.pauseSSID = ['OfficeWiFi']
  state.controled.mode = 'global'
  state.ssidStdout = ''
  state.applyCoreConfigPatch = async (patch) => {
    patchCalls++
    state.controled.mode = patch.mode
  }

  // Startup with undefined SSID must not overwrite global -> rule.
  await ssid.startSSIDCheck()
  assert.equal(patchCalls, 0)
  assert.equal(state.controled.mode, 'global')

  // Editing pauseSSID while still disconnected (undefined SSID) must not overwrite global -> rule.
  state.appConfig.pauseSSID = ['OfficeWiFi', 'CafeWiFi']
  await ssid.checkSSID()
  assert.equal(patchCalls, 0)
  assert.equal(state.controled.mode, 'global')

  // Connecting to a non-matching Wi-Fi preserves global mode.
  state.ssidStdout = 'HomeWiFi\n'
  await ssid.checkSSID()
  assert.equal(patchCalls, 0)
  assert.equal(state.controled.mode, 'global')

  // Adding another unrelated SSID must not flip global -> rule.
  state.appConfig.pauseSSID = ['OfficeWiFi', 'CafeWiFi', 'OtherWiFi']
  await ssid.checkSSID()
  assert.equal(patchCalls, 0)
  assert.equal(state.controled.mode, 'global')

  // Pausing on OfficeWiFi switches to direct, and leaving back to HomeWiFi restores global.
  state.ssidStdout = 'OfficeWiFi\n'
  await ssid.checkSSID()
  assert.equal(patchCalls, 1)
  assert.equal(state.controled.mode, 'direct')

  state.ssidStdout = 'HomeWiFi\n'
  await ssid.checkSSID()
  assert.equal(patchCalls, 2)
  assert.equal(state.controled.mode, 'global')
})

test('ssid.ts restores previous mode when clearing the last pauseSSID entry while paused', async (t) => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')
  Object.defineProperty(process, 'platform', { value: 'linux', configurable: true })
  t.after(() => {
    Object.defineProperty(process, 'platform', platform)
    ssid.stopSSIDCheck()
  })

  let patchCalls = 0
  let failNext = false
  state.appConfig.pauseSSID = ['CorpWiFi']
  state.controled.mode = 'rule'
  state.ssidStdout = 'CorpWiFi\n'
  state.applyCoreConfigPatch = async (patch) => {
    patchCalls++
    if (failNext) {
      failNext = false
      throw new Error('transient failure')
    }
    state.controled.mode = patch.mode
  }

  await ssid.startSSIDCheck()
  assert.equal(state.controled.mode, 'direct')
  assert.equal(patchCalls, 1)

  // Clearing the last pauseSSID entry while paused should restore rule mode;
  // a transient failure must keep lastPaused=true so the next tick retries.
  state.events.length = 0
  failNext = true
  state.appConfig.pauseSSID = []
  await ssid.checkSSID()
  assert.equal(patchCalls, 2)
  assert.equal(state.controled.mode, 'direct')
  assert.equal(state.events.length, 0)

  await ssid.checkSSID()
  assert.equal(patchCalls, 3)
  assert.equal(state.controled.mode, 'rule')
  assert.ok(state.events.includes('send:controledMihomoConfigUpdated'))
  assert.ok(state.events.includes('send:groupsUpdated'))
  assert.ok(state.events.includes('ipc:updateTrayMenu'))

  // Once restored, subsequent ticks with empty pauseSSID do nothing.
  await ssid.checkSSID()
  assert.equal(patchCalls, 3)

  // If the user manually switched away from direct while paused, clearing pauseSSID must not clobber it.
  state.appConfig.pauseSSID = ['CorpWiFi']
  await ssid.checkSSID()
  assert.equal(state.controled.mode, 'direct')
  assert.equal(patchCalls, 4)
  state.controled.mode = 'global'
  state.appConfig.pauseSSID = []
  await ssid.checkSSID()
  assert.equal(patchCalls, 4)
  assert.equal(state.controled.mode, 'global')

  // Clearing pauseSSID mid-flight during getCurrentSSID() restores the pre-pause mode (global).
  state.appConfig.pauseSSID = ['CorpWiFi']
  await ssid.checkSSID()
  assert.equal(state.controled.mode, 'direct')
  assert.equal(patchCalls, 5)
  state.appConfig.pauseSSID = ['CorpWiFi', 'CafeWiFi']
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  state.ssidStdout = (cb) => {
    entered.resolve()
    release.promise.then(() => cb(null, { stdout: 'CorpWiFi\n' }))
  }
  const pending = ssid.checkSSID()
  await entered.promise
  state.appConfig.pauseSSID = []
  release.resolve()
  await pending
  assert.equal(patchCalls, 6)
  assert.equal(state.controled.mode, 'global')
})

test('gistApi.ts propagates rejection to all coalesced uploadRuntimeConfig callers', async () => {
  state.gists = []
  state.runtimeConfigStr = 'v1'
  let postCalls = 0
  const firstStarted = Promise.withResolvers()
  const releaseFirst = Promise.withResolvers()
  state.gistAxios = {
    get: async () => {
      if (postCalls === 1) throw new Error('network down')
      return { data: [] }
    },
    post: async (_url, body) => {
      postCalls++
      firstStarted.resolve()
      await releaseFirst.promise
      return { data: { id: 'gist-1', description: body.description, html_url: 'https://x' } }
    },
    patch: async () => ({ data: {} })
  }

  const first = gistApi.uploadRuntimeConfig()
  await firstStarted.promise
  const second = gistApi.uploadRuntimeConfig()
  const third = gistApi.uploadRuntimeConfig()
  assert.equal(second, third)

  releaseFirst.resolve()
  await first
  await assert.rejects(second, /network down/)
  await assert.rejects(third, /network down/)
})

test('webdavRestore ends suspend when relaunch is false and calls app.quit() without end-suspend when relaunch is true', async () => {
  const goodZip = new AdmZip()
  goodZip.addFile('config.yaml', Buffer.from('language: en-US\n'))
  state.webdavClient.getFileContents = async () => goodZip.toBuffer()

  state.events.length = 0
  await backup.webdavRestore('good.zip')
  assert.ok(state.events.includes('end-suspend'))
  assert.equal(state.events.includes('app:quit'), false)

  state.events.length = 0
  await backup.webdavRestore('good.zip', { relaunch: true })
  assert.equal(state.events.includes('end-suspend'), false)
  assert.ok(state.events.includes('app:quit'))
  quitActions.clearQuitAction()
})

test('theme.ts rejects path traversal in readTheme/writeTheme and Zip-Slip in fetchThemes', async () => {
  await assert.rejects(theme.readTheme('../config.yaml'), /Invalid theme path/)
  await assert.rejects(theme.writeTheme('../escaped.css', 'body{}'), /Invalid theme path/)

  const evilZip = new AdmZip()
  evilZip.addFile('xx/evil.css', Buffer.from('body{}'))
  const evilBuf = Buffer.from(evilZip.toBuffer())
  for (
    let offset = evilBuf.indexOf('xx/evil.css');
    offset !== -1;
    offset = evilBuf.indexOf('xx/evil.css', offset + 1)
  ) {
    evilBuf.write('../evil.css', offset, 'utf8')
  }
  state.gistAxios = {
    get: async () => ({ data: evilBuf })
  }
  await assert.rejects(theme.fetchThemes(), /Unsafe theme archive entry path/)
})
