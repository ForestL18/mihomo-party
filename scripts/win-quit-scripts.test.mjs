/* global globalThis */
/* eslint-disable @typescript-eslint/explicit-function-return-type */
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { after, test } from 'node:test'

const quitActions = []
const spawned = []

globalThis.winQuitFixture = {
  quitActions,
  spawned,
  portable: false
}

const electronStub = `
  export const app = {
    getVersion: () => '1.7.3',
    getAppPath: () => '/app',
    getPath: () => '/data',
    quit: () => {},
    exit: () => {},
    relaunch: () => {}
  }
  export const shell = { openPath: async () => '' }
  export const dialog = { showErrorBox: () => {} }
  export const nativeTheme = { themeSource: 'system' }
`

const childProcessStub = `
  export const spawn = (cmd, args, opts) => {
    globalThis.winQuitFixture.spawned.push({ cmd, args, opts })
    return { unref() {} }
  }
  export const exec = (_cmd, cb) => cb(null, { stdout: '', stderr: '' })
  export const execFile = (_cmd, _args, _opts, cb) => cb(null, { stdout: '', stderr: '' })
  export const execSync = () => ''
  export const execFileSync = () => Buffer.from('')
`

const dirsStub = `
  export const dataDir = () => 'C:\\\\PartyData'
  export const exeDir = () => 'C:\\\\Party'
  export const exePath = () => 'C:\\\\Party\\\\Mihomo Party.exe'
  export const resourcesDir = () => 'C:\\\\Party\\\\resources'
  export const resourcesFilesDir = () => 'C:\\\\Party\\\\resources\\\\files'
  export const taskDir = () => 'C:\\\\PartyData\\\\tasks'
  export const mihomoCoreDir = () => 'C:\\\\Party\\\\sidecar'
  export const mihomoCorePath = () => 'C:\\\\Party\\\\sidecar\\\\mihomo.exe'
  export const overridePath = () => 'C:\\\\PartyData\\\\override'
  export const profilePath = () => 'C:\\\\PartyData\\\\profile'
  export const isPortable = () => globalThis.winQuitFixture.portable
`

const quitActionsStub = `
  export const setQuitAction = (fn) => globalThis.winQuitFixture.quitActions.push(fn)
`

const configStub = `
  export const getAppConfig = async () => ({})
  export const getControledMihomoConfig = async () => ({ 'mixed-port': 0 })
`

const fsPromisesStub = `
  export const copyFile = async () => {}
  export const readFile = async () => ''
  export const rename = async () => {}
  export const rm = async () => {}
  export const writeFile = async () => {}
`

const fsStub = `
  export const copyFileSync = () => {}
  export const existsSync = () => true
  export const mkdirSync = () => {}
  export const writeFileSync = () => {}
  export const rmSync = () => {}
`

const axiosStub = `
  export default {
    get: async () => ({ data: Buffer.from('payload') })
  }
`

const osStub = `
  export default {
    release: () => '10.0.19045'
  }
`

const hooks = registerHooks({
  resolve(specifier, ctx, next) {
    if (
      !ctx.parentURL?.endsWith('/resolve/autoUpdater.ts') &&
      !ctx.parentURL?.endsWith('/sys/misc.ts')
    ) {
      return next(specifier, ctx)
    }
    let source
    if (specifier === 'electron') source = electronStub
    else if (specifier === 'child_process') source = childProcessStub
    else if (specifier === '../utils/dirs') source = dirsStub
    else if (specifier === '../utils/quit-actions') source = quitActionsStub
    else if (specifier === '../config') source = configStub
    else if (specifier === 'fs/promises') source = fsPromisesStub
    else if (specifier === 'fs') source = fsStub
    else if (specifier === 'axios') source = axiosStub
    else if (specifier === 'os') source = osStub
    else if (specifier === '../utils/init') source = 'export const startCore = async () => {}'
    else if (specifier === '..') source = 'export const mainWindow = null'
    else if (specifier === '../core/manager')
      source = 'export const getDefaultDevice = async () => ""'
    else return next(specifier, ctx)
    return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(source) }
  }
})

const autoUpdater = await import('../src/main/resolve/autoUpdater.ts')
const misc = await import('../src/main/sys/misc.ts')
hooks.deregister()

after(() => {
  delete globalThis.winQuitFixture
})

test('Windows autoUpdater (.exe and .7z) and resetAppConfig force Wait-Process exit 0 and chain with &', async (t) => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')
  const arch = Object.getOwnPropertyDescriptor(process, 'arch')
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
  Object.defineProperty(process, 'arch', { value: 'x64', configurable: true })
  t.after(() => {
    Object.defineProperty(process, 'platform', platform)
    Object.defineProperty(process, 'arch', arch)
  })

  const runLast = () => {
    const fn = quitActions.pop()
    assert.ok(fn)
    fn()
    return spawned.at(-1)
  }

  // .exe setup installer
  globalThis.winQuitFixture.portable = false
  await autoUpdater.downloadAndInstallUpdate('1.7.4')
  const exeSpawn = runLast()
  assert.match(
    exeSpawn.args[1],
    /Wait-Process -Id \d+ -ErrorAction SilentlyContinue; exit 0 & ".*-setup\.exe" \/S --force-run/
  )
  assert.doesNotMatch(exeSpawn.args[1], /SilentlyContinue &&/)

  // .7z portable updater
  globalThis.winQuitFixture.portable = true
  await autoUpdater.downloadAndInstallUpdate('1.7.4')
  const portableSpawn = runLast()
  assert.match(
    portableSpawn.args[1],
    /Wait-Process -Id \d+ -ErrorAction SilentlyContinue; exit 0 & ".*7za\.exe" x -o/
  )
  assert.doesNotMatch(portableSpawn.args[1], /SilentlyContinue &&/)

  // resetAppConfig
  misc.resetAppConfig()
  const resetSpawn = runLast()
  assert.match(
    resetSpawn.args[1],
    /Wait-Process -Id \d+ -ErrorAction SilentlyContinue; exit 0 & rmdir \/s \/q/
  )
  assert.doesNotMatch(resetSpawn.args[1], /SilentlyContinue &&/)
})
