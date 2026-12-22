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
  export const flushAppConfig = async () => { s().events.push('flush-app') }
  export const flushControledMihomoConfig = async () => { s().events.push('flush-controled') }
  export const flushProfileConfig = async () => { s().events.push('flush-profile') }
  export const flushOverrideConfig = async () => { s().events.push('flush-override') }
  export const resetAppConfigCache = async () => { s().events.push('reset-app') }
  export const resetControledMihomoConfigCache = async () => { s().events.push('reset-controled') }
  export const resetProfileConfigCache = async () => { s().events.push('reset-profile') }
  export const resetOverrideConfigCache = async () => { s().events.push('reset-override') }
`

const backupDepsStub = `
  const s = () => globalThis.servicesTestState
  export const clearProfileUpdaters = () => { s().events.push('clear-updaters') }
  export const stopCore = async () => { s().events.push('stop-core') }
  export const stopSSIDCheck = () => { s().events.push('stop-ssid') }
  export const stopSubStoreBackendServer = async () => { s().events.push('stop-substore-be') }
  export const stopSubStoreFrontendServer = async () => { s().events.push('stop-substore-fe') }
  export const applyCoreConfigPatch = async (patch) => await s().applyCoreConfigPatch(patch)
  export const getDefaultDevice = async () => 'en0'
  export const mihomoIpcPath = '/tmp/mock.sock'
`

const webdavStub = `
  export const createClient = () => globalThis.servicesTestState.webdavClient
`

const electronStub = `
  export const ipcMain = { emit: (ev) => globalThis.servicesTestState.events.push('ipc:' + ev) }
  export const net = { isOnline: () => true }
`

const indexStub = `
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
      parent.endsWith('/sys/autoRun.ts') ||
      parent.endsWith('/core/mihomoApi.ts')
    ) {
      if (specifier === '../utils/dirs')
        return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(dirsStub) }
      if (specifier === '../config')
        return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(configStub) }
      if (
        specifier === '../core/profileUpdater' ||
        specifier === '../core/manager' ||
        specifier === './manager' ||
        specifier === '../sys/ssid' ||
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
      if (specifier === 'i18next')
        return {
          shortCircuit: true,
          url: 'data:text/javascript,' + encodeURIComponent('export const t = (k) => k')
        }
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

test('webdavRestore quiesces services, flushes & invalidates caches, rejects zip traversal, and serializes with backup', async () => {
  // 1. Unsafe zip entry path traversal is rejected before stopping core or writing files.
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
  assert.equal(state.events.includes('stop-core'), false)
  assert.equal(existsSync(join(dir, '..', 'escaped.txt')), false)

  // 2. Valid restore quiesces background services, flushes configs, extracts, and resets caches.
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
  assert.ok(state.events.includes('clear-updaters'))
  assert.ok(state.events.includes('stop-ssid'))
  assert.ok(state.events.includes('stop-core'))
  assert.ok(state.events.includes('stop-substore-be'))
  assert.ok(state.events.includes('stop-substore-fe'))
  assert.ok(resetIdx !== -1 && putIdx > resetIdx)
})

test('ssid.ts retries after applyCoreConfigPatch failure and stopSSIDCheck aborts in-flight checks', async (t) => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')
  Object.defineProperty(process, 'platform', { value: 'linux', configurable: true })
  t.after(() => {
    Object.defineProperty(process, 'platform', platform)
    ssid.stopSSIDCheck()
  })

  // First attempt fails -> lastSSID must not be recorded so second attempt retries.
  let attempts = 0
  state.ssidStdout = 'CorpWiFi\n'
  state.applyCoreConfigPatch = async (patch) => {
    attempts++
    assert.equal(patch.mode, 'direct')
    if (attempts === 1) throw new Error('core busy')
  }

  await ssid.startSSIDCheck()
  assert.equal(attempts, 1)
  await ssid.checkSSID()
  assert.equal(attempts, 2)
  // Third attempt with same SSID is now skipped because lastSSID succeeded.
  await ssid.checkSSID()
  assert.equal(attempts, 2)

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
  assert.equal(attempts, 2)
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

test('theme.ts serializes concurrent applyTheme calls without leaking CSS keys', async () => {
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
  Object.defineProperty(process, 'platform', { value: 'linux', configurable: true })
  t.after(() => Object.defineProperty(process, 'platform', platform))

  // Provide a fake .desktop template in the temp dir? On Linux enableAutoRun reads /usr/share/applications/mihomo-party.desktop
  // and falls back to generated desktop content when absent, writing to homeDir/.config/autostart/mihomo-party.desktop.
  await Promise.all([
    autoRun.enableAutoRun(),
    autoRun.disableAutoRun(),
    autoRun.disableAutoRun(),
    autoRun.enableAutoRun()
  ])
  assert.equal(await autoRun.checkAutoRun(), true)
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
    return Buffer.from(JSON.stringify({ providers: {} }))
  }

  const snap = await mihomoApi.groupSnapshot()
  assert.equal(fetchCount, 2)
  const proxyGroup = snap.groups.find((g) => g.name === 'Proxy')
  assert.equal(proxyGroup.testUrl, 'https://b.invalid')
  assert.deepEqual(
    proxyGroup.all.map((p) => p.name),
    ['NodeA']
  )
  const globalGroup = snap.groups.find((g) => g.name === 'GLOBAL')
  assert.deepEqual(
    globalGroup.all.map((p) => p.name),
    ['Proxy']
  )
})
