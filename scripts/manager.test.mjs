/* global globalThis */
/* eslint-disable @typescript-eslint/explicit-function-return-type */
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

const services = `
  const state=()=>globalThis.managerFixture
  export const hasNativeHelper=()=>state().hasHelper ?? true
  export const launchLightTray=async()=>{
    state().tray++
    await state().handoff?.()
    state().armed=true
  }
  export const releaseLightTray=async()=>{
    if(!state().armed) return
    if(state().denyRelease) throw new Error('release refused')
    state().armed=false
  }
  export const exited=(pid)=>state().exited ? state().exited(pid) : false
  export const isOwnedCoreAlive=async(core)=>state().isOwnedCoreAlive ? state().isOwnedCoreAlive(core) : !exited(core.pid)
  export const takeOverCore=async prepare=>{
    if(state().resume){
      await prepare(state().resume.controllerId)
      return state().resume
    }
  }
  export const stopAttachedCore=async()=>{
    if(state().armed) throw new Error('Helper still watching')
    if(state().denyStop) throw new Error('stop refused')
    state().stopped++
  }
  export const forgetCore=async()=>state().forgotten++
  export const reserveIndependentCore=async()=>state().reserve?.()
  export const recordIndependentCore=async(pid,controllerId)=>state().recordCore ? await state().recordCore(pid,controllerId) : ({pid,controllerId,stamp:'a'.repeat(16)})
  export const saveProcessRecord=async()=>{}
  export const stopRecordedProcess=async()=>{}
  export const stopOrphanedCoreProcess=async(match)=>{
    state().orphanChecks.push(match)
    state().events.push('stop-orphan')
    return state().stopOrphan ? await state().stopOrphan(match) : 0
  }
  export const dataDir=()=>state().dir
  export const logPath=()=>dataDir()+'/test.log'
  export const mihomoCoreDir=()=>'.', mihomoCorePath=dataDir, mihomoTestDir=dataDir,
    mihomoProfileWorkDir=dataDir, mihomoWorkConfigPath=dataDir, mihomoWorkDir=dataDir,
    sysProxyBinPath=dataDir
  export const generateProfile=async()=>{
    state().generated++
    await state().generate?.()
  }
  export let runtimeRevision = 0
  export const stageProfile=async()=>{
    await state().generate?.()
    return {
      temp: dataDir() + '/staged.yaml',
      target: dataDir() + '/config.yaml',
      profile: {},
      current: 'default',
      diffWorkDir: false,
      workDir: dataDir(),
      logLevel: 'info',
      tun: state().controled?.tun,
      baseRevision: runtimeRevision
    }
  }
  export const discardStagedProfile=async()=>{ state().discarded++ }
  export const withRuntimePublish=async(staged, op)=>{
    state().published++
    const effective = state().onPublish ? await state().onPublish(staged) : staged
    return await op(effective)
  }
  export const restoreRuntimeConfig=async()=>{}
  export const getAppConfig=async()=>state().config
  export const getControledMihomoConfig=async()=>state().controled ?? {}
  export const getProfileConfig=async()=>({})
  export const patchAppConfig=async(patch)=>{
    Object.assign(state().config, patch)
  }
  export const patchControledMihomoConfig=async(patch)=>{
    state().controledPatches.push(patch)
    Object.assign(state().controled, patch)
  }
  export const flushAppConfig=async()=>{ await state().flush?.('app') }
  export const flushControledMihomoConfig=async()=>{ await state().flush?.('controled') }
  export const flushOverrideConfig=async()=>{ await state().flush?.('override') }
  export const flushProfileConfig=async()=>{ await state().flush?.('profile') }
  export const flushSysProxy=async()=>{ await state().flush?.('sysproxy') }
  export const app={isPackaged:true, exit:()=>state().quits++}
  export const dialog={showErrorBox:(_,message)=>state().dialogs.push(message)}
  export const ipcMain={emit(){}}
  export const net={isOnline:()=>state().online ?? true}
  export const getAxios=async()=>({get:async()=>({version:'1'})})
  export const mihomoVersion=async()=>({version: state().coreVersion ?? 'v1.19.34'})
  export const setStreamCore=()=>{}
  export const patchMihomoConfig=async(patch)=>{
    if(state().patchRuntime) return await state().patchRuntime(patch)
    state().runtimePatches.push(patch)
  }
  export const prepareCoreUpgrade=async(opts)=>{
    state().upgradePrepares.push(opts)
    if(state().prepareUpgrade) return await state().prepareUpgrade(opts)
    return { core: opts.core, version: 'v1.19.35', tempDir: dataDir() + '/up', binaryPath: dataDir() + '/up/mihomo' }
  }
  export const installCoreBinary=async(stagedPath, corePath)=>{
    state().events.push('install')
    if(state().installBinary) return await state().installBinary(stagedPath, corePath)
    return { corePath, backupPath: corePath + '.bak', usedElevation: false }
  }
  export const rollbackCoreBinary=async(backup)=>{
    state().events.push('rollback')
    state().rollbacks.push(backup)
  }
  export const cleanupCoreBackup=async(backup)=>{
    state().events.push('cleanup-backup')
    state().cleanedBackups.push(backup)
  }
  export const cleanupStagedCore=async(staged)=>{
    state().events.push('cleanup-staged')
    state().cleanedStaged.push(staged)
  }
  export const uploadRuntimeConfig=async()=>{},startMonitor=async(detached=false)=>{state().monitorStarts?.push(detached); return state().monitor?.(detached)}
  export const stopMonitor=async()=>state().monitorStopped=true
  export const mainWindow={webContents:{send:(ch)=>state().ipcSent.push(ch)}}
  export default {
    t:key=>key,
    watch:()=>{
      const api = {
        on:(event, handler)=>{
          globalThis.managerWatchers?.[event]?.push(handler)
          return api
        },
        close:async()=>{
          const s = state()
          if (s) s.watcherClosed = (s.watcherClosed ?? 0) + 1
        }
      }
      return api
    }
  }
`
const childProcess = `
  import {EventEmitter} from 'node:events'
  export class ChildProcess extends EventEmitter {}
  export const exec=(cmd, cb)=>{
    const s = globalThis.managerFixture
    if(s?.exec) return s.exec(cmd, cb)
    cb(null, { stdout: '', stderr: '' })
  }
  export const execFile=(_exe,args,_opts,cb)=>{
    const s = globalThis.managerFixture
    if(s?.checkProfile) return s.checkProfile(args, cb)
    cb(null,'')
  }
  export const spawn=(_exe,args,opts)=>{
    const s = globalThis.managerFixture
    s.events.push('spawn')
    const proc=Object.assign(new ChildProcess(),{
      pid:process.pid, exitCode:null, signalCode:null, args,opts, unref(){},
      kill(sig){
        s.events.push('kill')
        if(s.onKill) return s.onKill(this, sig)
        setImmediate(()=>{this.exitCode=0;this.emit('exit',0,null)})
      }
    })
    s.children.push(proc)
    return proc
  }
`
const readiness = `
  export * from '${new URL('../src/main/core/readiness.ts', import.meta.url)}'
  import { ControllerBusyError, TunPermissionError, waitForController as realWait } from '${new URL('../src/main/core/readiness.ts', import.meta.url)}'
  export const assertControllerFree=async(endpoint)=>{
    const fn = globalThis.managerFixture?.assertFree
    if(fn) return await fn(endpoint, ControllerBusyError)
  }
  export const waitForController=async(proc, probe, timeout)=>{
    const fn = globalThis.managerFixture?.waitForController
    if(fn) return await fn(proc, probe, timeout, { TunPermissionError, ControllerBusyError })
    return await realWait(proc, probe, timeout)
  }
`
const hooks = registerHooks({
  resolve(specifier, ctx, next) {
    if (!ctx.parentURL?.includes('/core/manager.ts?')) return next(specifier, ctx)
    if (['../utils/log-stream', '../utils/memory-policy'].includes(specifier))
      return next(specifier + '.ts', ctx)
    let source
    if (specifier === 'child_process') source = childProcess
    else if (specifier === 'os') source = 'export default {setPriority(){},constants:{priority:{}}}'
    else if (specifier === './readiness') source = readiness
    else if (specifier.startsWith('.') || ['electron', 'chokidar'].includes(specifier))
      source = services
    else return next(specifier, ctx)
    return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(source) }
  }
})
after(() => hooks.deregister())
let manager
let instance = 0

async function fixture(t) {
  globalThis.managerWatchers = { addDir: [], unlinkDir: [] }
  // A successful shutdown is terminal. Each test represents a new Electron process.
  manager = await import('../src/main/core/manager.ts?' + ++instance)
  const dir = await mkdtemp(join(tmpdir(), 'party-manager-'))
  const s = (globalThis.managerFixture = {
    dir,
    config: { nativeLightMode: true },
    controled: {},
    controledPatches: [],
    runtimePatches: [],
    upgradePrepares: [],
    rollbacks: [],
    cleanedBackups: [],
    cleanedStaged: [],
    orphanChecks: [],
    ipcSent: [],
    watchers: globalThis.managerWatchers,
    events: [],
    tray: 0,
    quits: 0,
    dialogs: [],
    children: [],
    stopped: 0,
    forgotten: 0,
    generated: 0,
    published: 0,
    discarded: 0
  })
  t.after(async () => {
    s.denyStop = false
    s.denyRelease = false
    s.onKill = undefined
    s.online = true
    await manager.stopCore().catch(() => {})
    await rm(dir, { recursive: true, force: true, maxRetries: 5 })
    delete globalThis.managerFixture
    delete globalThis.managerWatchers
  })
  return s
}

test('active PAC blocks both light modes before a core or tray is touched', async (t) => {
  const state = await fixture(t)
  state.config.sysProxy = { mode: 'auto', enable: true }
  for (const native of [false, true]) {
    state.config.nativeLightMode = native
    await manager.quitWithoutCore()
  }
  assert.deepEqual(state.dialogs, [
    'Error: settings.lightDependencies',
    'Error: settings.lightDependencies'
  ])
  assert.equal(state.quits + state.children.length + state.tray, 0)
})

test('a failed attached stop retains ownership and a retry recovers without a second launch', async (t) => {
  const state = await fixture(t)
  state.resume = { pid: 1234, controllerId: 'b'.repeat(32) }
  assert.equal(await manager.startOrResumeCore(), true)
  assert(manager.mihomoIpcPath.endsWith(state.resume.controllerId))
  state.denyStop = true
  await assert.rejects(manager.restartCore({ throwOnError: true }), /stop refused/)
  await assert.rejects(manager.stopCore(), /stop refused/)
  assert(manager.hasRunningCore())
  assert.equal(state.children.length + state.forgotten, 0)
  state.denyStop = false
  await manager.stopCore()
  assert.equal(state.stopped, 1)
  assert.equal(state.forgotten, 1)
  assert(!manager.hasRunningCore())
})

test('serialized restarts retire each old child and bind the probe to a fresh endpoint', async (t) => {
  const state = await fixture(t)
  assert.equal(await manager.startOrResumeCore(), false)
  await Promise.all([manager.restartCore(), manager.restartCore()])
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(state.children.length, 3)
  assert.equal(new Set(state.children.map((p) => p.args.at(-1))).size, 3)
  assert(state.children.every((p) => p.opts.detached))
  assert.deepEqual(
    state.children.map((p) => p.exitCode),
    [0, 0, null]
  )
  assert.equal(manager.mihomoIpcPath, state.children.at(-1).args.at(-1))
  assert.deepEqual(state.dialogs, [])
})

test('a queued restart cannot spawn a detached process during final shutdown', async (t) => {
  const state = await fixture(t)
  await manager.startOrResumeCore()
  await Promise.all([manager.stopCore(), manager.restartCore()])
  assert.equal(state.children.length, 1)
  assert(!manager.hasRunningCore())
  assert.deepEqual(state.dialogs, [])
})

function pauseAt(state, step) {
  const entered = Promise.withResolvers()
  const resume = Promise.withResolvers()
  state[step] = () => {
    entered.resolve()
    return resume.promise
  }
  return { entered: entered.promise, resume: resume.resolve }
}

test('delayed initialization cannot reopen a closed manager', async (t) => {
  const state = await fixture(t)
  await manager.stopCore()
  await manager.startOrResumeCore()
  assert.equal(state.children.length, 0)
})

test('an early restart cannot skip the startup ownership check', async (t) => {
  const state = await fixture(t)
  await assert.rejects(manager.restartCore({ throwOnError: true }), /ownership/)
  assert.equal(state.children.length, 0)
  await manager.startOrResumeCore()
  assert.equal(state.children.length, 1)
})

for (const step of ['generate', 'reserve']) {
  test('shutdown cancels an in-flight restart during ' + step, async (t) => {
    const state = await fixture(t)
    await manager.startOrResumeCore()
    const pause = pauseAt(state, step)
    const restart = manager.restartCore()
    await pause.entered
    const stop = manager.stopCore()
    pause.resume()
    await Promise.all([stop, restart])
    assert.equal(state.children.length, 1)
    assert.equal(state.forgotten, step === 'reserve' ? 2 : 1)
    assert(!manager.hasRunningCore())
    assert.deepEqual(state.dialogs, [])
  })
}

test('shutdown during detached startup skips both spawn and fallback', async (t) => {
  const state = await fixture(t)
  await manager.startOrResumeCore()
  state.config.nativeLightMode = false
  const pause = pauseAt(state, 'generate')
  const light = manager.quitWithoutCore()
  await pause.entered
  const stop = manager.stopCore()
  pause.resume()
  await Promise.all([light, stop])
  assert.equal(state.children.length, 1)
  assert.equal(state.quits, 0)
  assert(!manager.hasRunningCore())
})

for (const step of ['handoff', 'monitor']) {
  test('full shutdown wins during native ' + step + ' and disarms the tray first', async (t) => {
    const state = await fixture(t)
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    t.after(() => Object.defineProperty(process, 'platform', platform))
    state.resume = { pid: 1234, controllerId: 'a'.repeat(32) }
    await manager.startOrResumeCore()
    const pause = pauseAt(state, step)
    const light = manager.quitWithoutCore()
    await pause.entered
    state.denyRelease = step === 'handoff'
    const stop = manager.stopCore()
    pause.resume()
    await light
    if (state.denyRelease) {
      await assert.rejects(stop, /release refused/)
      assert.equal(state.forgotten + state.stopped, 0)
      state.denyRelease = false
      await manager.stopCore()
    } else {
      await stop
      assert(state.monitorStopped)
    }
    assert.equal(state.quits, 0)
    assert.equal(state.stopped, 1)
    assert.equal(state.forgotten, 1)
    assert(!state.armed)
  })
}

test('upgradeCore downloads while running, deduplicates concurrent calls, then stops, replaces, and starts cleanly', async (t) => {
  const state = await fixture(t)
  await assert.rejects(manager.upgradeCore(), /ownership/)
  await manager.startOrResumeCore()
  state.events.length = 0

  const entered = Promise.withResolvers()
  const releaseDownload = Promise.withResolvers()
  state.prepareUpgrade = async (opts) => {
    entered.resolve(opts)
    await releaseDownload.promise
    return {
      core: opts.core,
      version: 'v1.19.35',
      tempDir: state.dir + '/up',
      binaryPath: state.dir + '/up/mihomo'
    }
  }

  const u1 = manager.upgradeCore()
  const u2 = manager.upgradeCore()
  const opts = await entered.promise
  assert.equal(opts.useProxy, true)
  assert.equal(opts.currentVersion, 'v1.19.34')
  // Core stays alive during download and duplicate upgrade calls share one download.
  assert.equal(state.children.length, 1)
  assert.equal(state.children[0].exitCode, null)
  assert.equal(state.upgradePrepares.length, 1)

  releaseDownload.resolve()
  await Promise.all([u1, u2])
  assert.deepEqual(state.events, ['kill', 'install', 'spawn', 'cleanup-backup', 'cleanup-staged'])
  assert.equal(state.children.length, 2)
  assert.equal(state.children[0].exitCode, 0)
  assert.equal(state.children[1].exitCode, null)
})

test('upgradeCore leaves running core untouched when already latest version', async (t) => {
  const state = await fixture(t)
  await manager.startOrResumeCore()
  state.events.length = 0
  state.prepareUpgrade = async () => {
    throw new Error('already using latest version')
  }
  await assert.rejects(manager.upgradeCore(), /already using latest version/)
  assert.deepEqual(state.events, [])
  assert.equal(state.children.length, 1)
  assert.equal(state.children[0].exitCode, null)
})

test('stopCore aborts an in-flight upgrade download without installing or restarting', async (t) => {
  const state = await fixture(t)
  await manager.startOrResumeCore()
  state.events.length = 0
  const entered = Promise.withResolvers()
  state.prepareUpgrade = async ({ signal }) => {
    entered.resolve()
    await new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    })
  }
  const upgrading = manager.upgradeCore()
  await entered.promise
  const stopping = manager.stopCore()
  await assert.rejects(upgrading, /Core is shutting down/)
  await stopping
  assert.deepEqual(state.events, ['kill'])
  assert.equal(state.children.length, 1)
  assert(!manager.hasRunningCore())
})

test('switching core channel during download aborts swap without overwriting the other binary', async (t) => {
  const state = await fixture(t)
  state.config.core = 'mihomo'
  await manager.startOrResumeCore()
  state.events.length = 0
  const entered = Promise.withResolvers()
  const releaseDownload = Promise.withResolvers()
  state.prepareUpgrade = async (opts) => {
    entered.resolve()
    await releaseDownload.promise
    return {
      core: opts.core,
      version: 'v1.19.35',
      tempDir: state.dir + '/up',
      binaryPath: state.dir + '/up/mihomo'
    }
  }
  const upgrading = manager.upgradeCore()
  await entered.promise
  state.config.core = 'mihomo-alpha'
  releaseDownload.resolve()
  await assert.rejects(upgrading, /Core selection changed during upgrade/)
  assert.deepEqual(state.events, ['cleanup-staged'])
  assert.equal(state.children.length, 1)
  assert.equal(state.children[0].exitCode, null)
})

test('upgradeCore rolls back binary and restores previous core if new core fails to start', async (t) => {
  const state = await fixture(t)
  await manager.startOrResumeCore()
  state.events.length = 0
  let failOnce = true
  state.checkProfile = (_args, cb) => {
    if (failOnce) {
      failOnce = false
      return cb(new Error('new core broken'))
    }
    cb(null, '')
  }
  await assert.rejects(manager.upgradeCore(), /new core broken/)
  assert.deepEqual(state.events, ['kill', 'install', 'rollback', 'spawn', 'cleanup-staged'])
  assert.equal(state.rollbacks.length, 1)
  assert.equal(state.cleanedBackups.length, 0)
  assert.equal(state.children.length, 2)
  assert.equal(state.children[1].exitCode, null)
})

test('upgradeCore keeps upgraded binary and retries without TUN when startCore hits TunPermissionError', async (t) => {
  const state = await fixture(t)
  state.controled.tun = { enable: true }
  await manager.startOrResumeCore()
  state.events.length = 0
  let firstAttempt = true
  state.waitForController = async (_proc, _probe, _timeout, { TunPermissionError }) => {
    if (firstAttempt) {
      firstAttempt = false
      throw new TunPermissionError('tun denied')
    }
  }

  await manager.upgradeCore()
  assert.equal(state.rollbacks.length, 0)
  assert.equal(state.cleanedBackups.length, 1)
  assert.equal(state.controled.tun.enable, false)
  assert.equal(state.children.at(-1).exitCode, null)
  assert.equal(state.events.includes('rollback'), false)
  assert.equal(state.events.includes('cleanup-backup'), true)
})

test('upgradeCore rolls back upgraded binary if retry startCore after TunPermissionError also fails', async (t) => {
  const state = await fixture(t)
  state.controled.tun = { enable: true }
  await manager.startOrResumeCore()
  state.events.length = 0
  let attempt = 0
  state.waitForController = async (_proc, _probe, _timeout, { TunPermissionError }) => {
    attempt++
    if (attempt === 1) throw new TunPermissionError('tun denied')
    if (attempt === 2) throw new Error('retry failed')
  }

  await assert.rejects(manager.upgradeCore(), /retry failed/)
  assert.equal(state.rollbacks.length, 1)
  assert.equal(state.cleanedBackups.length, 0)
  assert.equal(state.controled.tun.enable, true)
  assert.equal(state.events.includes('rollback'), true)
})

test('upgradeCore restarts previous core if installCoreBinary fails after stopping live core', async (t) => {
  const state = await fixture(t)
  await manager.startOrResumeCore()
  state.events.length = 0
  state.installBinary = async () => {
    throw new Error('pkexec cancelled')
  }

  await assert.rejects(manager.upgradeCore(), /pkexec cancelled/)
  assert.equal(state.rollbacks.length, 0)
  assert.equal(state.cleanedBackups.length, 0)
  assert.equal(state.children.length, 2)
  assert.equal(state.children[1].exitCode, null)
  assert.deepEqual(state.events, ['kill', 'install', 'spawn', 'cleanup-staged'])
})

test('upgradeCore rolls back immediately without retrying on TunPermissionError on win32', async (t) => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
  t.after(() => Object.defineProperty(process, 'platform', platform))

  const state = await fixture(t)
  state.controled.tun = { enable: true }
  await manager.startOrResumeCore()
  state.events.length = 0
  let firstAttempt = true
  state.waitForController = async (_proc, _probe, _timeout, { TunPermissionError }) => {
    if (firstAttempt) {
      firstAttempt = false
      throw new TunPermissionError('tun denied')
    }
  }

  await assert.rejects(manager.upgradeCore(), /tun\.error\.tunPermissionDenied/)
  assert.equal(state.rollbacks.length, 1)
  assert.equal(state.cleanedBackups.length, 0)
  assert.equal(state.events.includes('rollback'), true)
})

test('applyCoreConfigPatch serializes hot patches in FIFO order and behind restartCore', async (t) => {
  const state = await fixture(t)
  await manager.startOrResumeCore()
  const order = []
  const pause = pauseAt(state, 'generate')
  const restarting = manager.restartCore()
  await pause.entered
  state.patchRuntime = async (patch) => {
    order.push('start:' + patch.mode)
    await new Promise((resolve) => setTimeout(resolve, patch.mode === 'direct' ? 20 : 5))
    order.push('end:' + patch.mode)
  }
  const p1 = manager.applyCoreConfigPatch({ mode: 'direct' })
  const p2 = manager.applyCoreConfigPatch({ mode: 'rule' })
  pause.resume()
  await Promise.all([restarting, p1, p2])
  assert.deepEqual(order, ['start:direct', 'end:direct', 'start:rule', 'end:rule'])
  assert.equal(state.controled.mode, 'rule')
})

test('failed checkProfile discards staged file without publishing and rolls back before queued restarts', async (t) => {
  const state = await fixture(t)
  await manager.startOrResumeCore()
  assert.equal(state.published, 1)
  let selected = 'good'
  const seen = []
  state.checkProfile = (_args, cb) => {
    seen.push(selected)
    if (selected === 'bad') return cb(new Error('invalid config'))
    cb(null, '')
  }
  const failedSwitch = manager.restartCore({
    throwOnError: true,
    beforeRestart: async () => {
      selected = 'bad'
    },
    rollback: async () => {
      selected = 'good'
    }
  })
  const queuedRestart = manager.restartCore({ throwOnError: true })
  await assert.rejects(failedSwitch, /invalid config/)
  await queuedRestart
  assert.deepEqual(seen, ['bad', 'good'])
  assert.equal(state.discarded, 1)
  assert.equal(state.published, 2)
})

test('a delayed exit after a stopCurrent timeout cannot resurrect the core', async (t) => {
  const state = await fixture(t)
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
  t.after(() => Object.defineProperty(process, 'platform', platform))
  t.mock.method(AbortSignal, 'timeout', () => {
    const controller = new AbortController()
    setTimeout(() => controller.abort(new Error('stop timeout')), 20)
    return controller.signal
  })

  await manager.startOrResumeCore()
  const proc = state.children[0]
  state.onKill = () => {
    // Ignore SIGINT initially; exit arrives after the timeout expires.
  }
  await assert.rejects(manager.stopCore())
  proc.exitCode = 0
  proc.emit('exit', 0, null)
  await new Promise((resolve) => setTimeout(resolve, 30))
  assert.equal(state.children.length, 1)
})

test('overlapping stopCore calls keep closing set if the first stop fails', async (t) => {
  const state = await fixture(t)
  state.resume = { pid: 1234, controllerId: 'c'.repeat(32) }
  await manager.startOrResumeCore()
  const pause = pauseAt(state, 'generate')
  const firstRestart = manager.restartCore()
  await pause.entered
  state.denyStop = true
  const stop1 = manager.stopCore()
  const blockedRestart = manager.restartCore({ throwOnError: true })
  const stop2 = manager.stopCore()
  pause.resume()
  await firstRestart
  await assert.rejects(stop1, /stop refused/)
  await assert.rejects(blockedRestart, /Core is shutting down/)
  await assert.rejects(stop2, /stop refused/)
  assert.equal(state.children.length, 0)
})

test('quitWithoutCore does not abort an earlier queued restart when light mode is blocked and flushes pending writes', async (t) => {
  const state = await fixture(t)
  await manager.startOrResumeCore()
  state.config.sysProxy = { mode: 'auto', enable: true }
  const pause = pauseAt(state, 'generate')
  const queued = manager.restartCore({ throwOnError: true })
  await pause.entered
  const light = manager.quitWithoutCore()
  pause.resume()
  await Promise.all([queued, light])
  assert.equal(state.children.length, 2)
  assert.equal(state.quits, 0)
  assert.deepEqual(state.dialogs, ['Error: settings.lightDependencies'])

  // When allowed, quitWithoutCore flushes pending config and sysproxy queues before exiting.
  state.config.sysProxy = { mode: 'manual', enable: false }
  state.config.nativeLightMode = false
  const flushed = []
  state.flush = async (name) => {
    flushed.push(name)
  }
  await manager.quitWithoutCore()
  assert.deepEqual(flushed, ['app', 'controled', 'override', 'sysproxy', 'profile'])
  assert.equal(state.quits, 1)
})

test('watchdog recovers a resumed core when PID is reused with a different stamp', async (t) => {
  const state = await fixture(t)
  t.mock.timers.enable({ apis: ['setInterval'] })
  state.resume = { pid: 1234, stamp: 'a'.repeat(16), controllerId: 'd'.repeat(32) }
  let alive = true
  state.isOwnedCoreAlive = async () => alive
  await manager.startOrResumeCore()
  assert.equal(state.children.length, 0)
  t.mock.timers.tick(5000)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(state.children.length, 0)
  alive = false
  t.mock.timers.tick(5000)
  await new Promise((resolve) => setTimeout(resolve, 30))
  assert.equal(state.children.length, 1)
})

test('macOS offline DNS timers cancel each other across stop and restart', async (t) => {
  const state = await fixture(t)
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')
  Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
  t.after(() => Object.defineProperty(process, 'platform', platform))
  t.mock.timers.enable({ apis: ['setTimeout'] })

  const commands = []
  state.exec = (cmd, cb) => {
    commands.push(cmd)
    if (cmd.includes('route -n')) return cb(null, { stdout: 'interface: en0\n' })
    if (cmd.includes('-listnetworkserviceorder'))
      return cb(null, { stdout: '(1) Wi-Fi\n(Hardware Port: Wi-Fi, Device: en0)\n' })
    if (cmd.includes('-getdnsservers')) return cb(null, { stdout: '1.1.1.1\n' })
    cb(null, { stdout: '' })
  }

  state.online = false
  state.controled = { tun: { enable: true } }
  await manager.startOrResumeCore()
  // Stop core before going online: pending setPublicDNSTimer must be cancelled.
  await manager.stopCore()
  state.online = true
  t.mock.timers.tick(6000)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(
    commands.some((cmd) => cmd.includes('223.5.5.5')),
    false
  )
})

test('external /upgrade via meta-update restarts once, reclaims orphans, refreshes UI, and ignores duplicate or early events', async (t) => {
  const state = await fixture(t)
  // Early events before ownershipChecked must be ignored.
  state.watchers.addDir[0]()
  state.watchers.unlinkDir[0]()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(state.children.length, 0)
  assert.deepEqual(state.dialogs, [])

  await manager.startOrResumeCore()
  const firstEndpoint = manager.mihomoIpcPath
  state.events.length = 0
  state.orphanChecks.length = 0
  state.ipcSent.length = 0

  // External dashboard triggers POST /upgrade: meta-update created then removed (fired twice).
  state.watchers.addDir[0]()
  state.watchers.unlinkDir[0]()
  state.watchers.unlinkDir[0]()
  await new Promise((resolve) => setTimeout(resolve, 30))

  assert.equal(state.children.length, 2)
  assert.equal(state.children[0].exitCode, 0)
  assert.equal(state.children[1].exitCode, null)
  assert.equal(state.orphanChecks.length, 1)
  assert.equal(state.orphanChecks[0].endpoint, firstEndpoint)
  assert.equal(state.ipcSent.includes('coreUpdated'), true)
  assert.deepEqual(state.dialogs, [])
})

test('external /upgrade where orphan exit beats chokidar recovers once and ignores late unlinkDir', async (t) => {
  const state = await fixture(t)
  await manager.startOrResumeCore()
  const first = state.children[0]
  const firstEndpoint = manager.mihomoIpcPath
  state.orphanChecks.length = 0

  // Windows mihomo spawns replacement orphan and exits before chokidar delivers unlinkDir.
  let orphanAlive = true
  state.stopOrphan = async (match) => {
    assert.equal(match.endpoint, firstEndpoint)
    if (!orphanAlive) return 0
    orphanAlive = false
    return 1
  }
  state.assertFree = async (endpoint, ControllerBusyError) => {
    if (orphanAlive && endpoint === firstEndpoint) throw new ControllerBusyError('busy')
  }

  first.exitCode = 0
  first.emit('exit', 0, null)
  // Late unlinkDir for the same upgrade arrives right after exit queued recovery.
  state.watchers.unlinkDir[0]()
  await new Promise((resolve) => setTimeout(resolve, 30))

  assert.equal(orphanAlive, false)
  assert.equal(state.children.length, 2)
  assert.equal(state.children[1].exitCode, null)
  assert.deepEqual(state.dialogs, [])
})

test('startCore reclaims an orphan on ControllerBusyError only after owning a core, never on cold startup', async (t) => {
  const state = await fixture(t)
  // Cold startup with a busy foreign controller must fail closed without calling stopOrphanedCoreProcess.
  state.assertFree = async (_endpoint, ControllerBusyError) => {
    throw new ControllerBusyError('foreign controller')
  }
  await assert.rejects(manager.startOrResumeCore(), /externalControllerListenError/)
  assert.equal(state.orphanChecks.length, 0)

  // Once Party owns a core, a subsequent restart that hits a self-restarted orphan cleans it up and succeeds.
  let busyOnce = false
  state.assertFree = async (endpoint, ControllerBusyError) => {
    if (busyOnce && endpoint === manager.mihomoIpcPath) throw new ControllerBusyError('orphan')
  }
  state.stopOrphan = async () => {
    busyOnce = false
    return 1
  }
  await manager.startOrResumeCore()
  busyOnce = true
  await manager.restartCore({ throwOnError: true })
  assert.equal(busyOnce, false)
  assert.equal(state.orphanChecks.length, 1)
  assert.equal(state.children.length, 2)
})

test('external /upgrade overlapping Party upgradeCore cleans orphans before binary install without competing restart', async (t) => {
  const state = await fixture(t)
  await manager.startOrResumeCore()
  state.events.length = 0
  state.orphanChecks.length = 0

  const entered = Promise.withResolvers()
  const releaseDownload = Promise.withResolvers()
  state.prepareUpgrade = async (opts) => {
    entered.resolve()
    await releaseDownload.promise
    return {
      core: opts.core,
      version: 'v1.19.35',
      tempDir: state.dir + '/up',
      binaryPath: state.dir + '/up/mihomo'
    }
  }

  const upgrading = manager.upgradeCore()
  await entered.promise
  // External dashboard triggers /upgrade while Party is downloading.
  state.watchers.addDir[0]()
  state.watchers.unlinkDir[0]()
  await new Promise((resolve) => setTimeout(resolve, 15))
  // No competing restart was triggered while activeUpgrade is running.
  assert.equal(state.children.length, 1)

  releaseDownload.resolve()
  await upgrading
  assert.deepEqual(state.events, [
    'kill',
    'stop-orphan',
    'install',
    'spawn',
    'cleanup-backup',
    'cleanup-staged'
  ])
  assert.equal(state.orphanChecks.length, 1)
  assert.equal(state.children.length, 2)
})

test('stopCore cleans up external-upgrade orphans and blocks late unlinkDir', async (t) => {
  const state = await fixture(t)
  await manager.startOrResumeCore()
  state.orphanChecks.length = 0
  state.watchers.addDir[0]()
  await manager.stopCore()
  state.watchers.unlinkDir[0]()
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(state.orphanChecks.length, 1)
  assert.equal(state.children.length, 1)
  assert(!manager.hasRunningCore())
})

test('external /upgrade addDir alone during upgradeCore download still triggers orphan cleanup before install', async (t) => {
  const state = await fixture(t)
  await manager.startOrResumeCore()
  state.events.length = 0
  state.orphanChecks.length = 0

  const entered = Promise.withResolvers()
  const releaseDownload = Promise.withResolvers()
  state.prepareUpgrade = async (opts) => {
    entered.resolve()
    await releaseDownload.promise
    return {
      core: opts.core,
      version: 'v1.19.35',
      tempDir: state.dir + '/up',
      binaryPath: state.dir + '/up/mihomo'
    }
  }

  const upgrading = manager.upgradeCore()
  await entered.promise
  // Only addDir arrives before download finishes (external /upgrade still in progress).
  state.watchers.addDir[0]()
  releaseDownload.resolve()
  await upgrading

  assert.equal(state.orphanChecks.length, 1)
  assert.equal(state.events.indexOf('stop-orphan') < state.events.indexOf('install'), true)
})

test('manualGrantCorePermition rejects while upgradeCore is active and serializes with lifecycle operations', async (t) => {
  const state = await fixture(t)
  await manager.startOrResumeCore()

  const entered = Promise.withResolvers()
  const releaseDownload = Promise.withResolvers()
  state.prepareUpgrade = async (opts) => {
    entered.resolve()
    await releaseDownload.promise
    return {
      core: opts.core,
      version: 'v1.19.35',
      tempDir: state.dir + '/up',
      binaryPath: state.dir + '/up/mihomo'
    }
  }

  const upgrading = manager.upgradeCore()
  await entered.promise
  await assert.rejects(manager.manualGrantCorePermition(), /Core upgrade in progress/i)
  releaseDownload.resolve()
  await upgrading
})

test('patchControledAndRestart serializes config patch and restart atomically inside exclusive queue', async (t) => {
  const state = await fixture(t)
  await manager.startOrResumeCore()
  state.controledPatches.length = 0

  await Promise.all([
    manager.patchControledAndRestart({ tun: { enable: true } }),
    manager.patchControledAndRestart({ dns: { enable: true } })
  ])

  assert.equal(state.controledPatches.length, 2)
  assert.equal(state.controled.tun.enable, true)
  assert.equal(state.controled.dns.enable, true)
  assert.equal(state.children.length, 3)
  assert.equal(state.children[2].exitCode, null)
})

test('stopCore skips macOS recoverDNS when no core was ever running and DNS was never altered', async (t) => {
  const state = await fixture(t)
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')
  Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
  t.after(() => Object.defineProperty(process, 'platform', platform))

  const commands = []
  state.exec = (cmd, cb) => {
    commands.push(cmd)
    cb(null, { stdout: '' })
  }

  await manager.stopCore()
  assert.deepEqual(commands, [])
})

test('quitWithoutCore does not AB-BA deadlock when profile commit awaits restartCore during handoff', async (t) => {
  const state = await fixture(t)
  state.config.sysProxy = { mode: 'manual', enable: false }
  state.config.nativeLightMode = false
  await manager.startOrResumeCore()

  // Simulate profile.ts commit() holding profilePending while awaiting restartCore() during handoff.
  const monitorStarted = Promise.withResolvers()
  let profilePending = Promise.resolve()
  state.monitor = async () => {
    monitorStarted.resolve()
    // Queue a profile commit that calls restartCore() while quitWithoutCore holds exclusive().
    profilePending = manager.restartCore({ throwOnError: true }).catch((err) => {
      assert.match(String(err), /shutting down/i)
    })
    await new Promise((resolve) => setImmediate(resolve))
  }
  state.flush = async (name) => {
    if (name === 'profile') await profilePending
  }

  await manager.quitWithoutCore()
  await monitorStarted.promise
  await profilePending
  assert.equal(state.quits, 1)
})

test('quitWithoutCore honors shouldAbort when user reopens mainWindow before handoff commits', async (t) => {
  const state = await fixture(t)
  state.config.sysProxy = { mode: 'manual', enable: false }
  state.config.nativeLightMode = false
  await manager.startOrResumeCore()

  await manager.quitWithoutCore({ shouldAbort: () => true })
  assert.equal(state.quits, 0)
  assert.equal(manager.hasRunningCore(), true)
})

test('beginRestoreSuspend stops core and blocks restart/upgrade/quitWithoutCore until endRestoreSuspend', async (t) => {
  const state = await fixture(t)
  state.config.sysProxy = { mode: 'manual', enable: false }
  state.config.nativeLightMode = false
  await manager.startOrResumeCore()
  assert.equal(manager.hasRunningCore(), true)

  // Queue an upgrade whose download finishes after beginRestoreSuspend() begins.
  const prepareEntered = Promise.withResolvers()
  const releasePrepare = Promise.withResolvers()
  state.prepareUpgrade = async (opts) => {
    prepareEntered.resolve()
    await releasePrepare.promise
    return {
      core: opts.core,
      version: 'v1.19.35',
      tempDir: state.dir + '/up',
      binaryPath: state.dir + '/up/mihomo'
    }
  }
  const upgradePromise = manager.upgradeCore()
  await prepareEntered.promise

  await manager.beginRestoreSuspend()
  t.after(() => manager.endRestoreSuspend())
  assert.equal(manager.hasRunningCore(), false)

  // Finished download queued onto exclusive() must abort instead of restarting core.
  releasePrepare.resolve()
  await assert.rejects(upgradePromise, /restoring backup/i)
  assert.equal(manager.hasRunningCore(), false)
  assert.equal(state.events.includes('install'), false)

  // restartCore and quitWithoutCore must stay blocked during restore.
  await assert.rejects(manager.restartCore({ throwOnError: true }), /restoring backup/i)
  await manager.quitWithoutCore()
  assert.equal(state.quits, 0)
  assert.equal(manager.hasRunningCore(), false)

  // After endRestoreSuspend(), recovery restart succeeds cleanly.
  manager.endRestoreSuspend()
  await manager.startOrResumeCore()
  assert.equal(manager.hasRunningCore(), true)
})

test('quitWithoutCore paused at flushProfileConfig does not call app.exit if concurrent stopCore fails', async (t) => {
  const state = await fixture(t)
  state.config.sysProxy = { mode: 'manual', enable: false }
  state.config.nativeLightMode = false
  await manager.startOrResumeCore()

  const flushEntered = Promise.withResolvers()
  const releaseFlush = Promise.withResolvers()
  state.flush = async (name) => {
    if (name === 'profile') {
      flushEntered.resolve()
      await releaseFlush.promise
    }
  }

  const quitPromise = manager.quitWithoutCore()
  await flushEntered.promise

  state.onKill = () => {
    throw new Error('stop refused')
  }
  await assert.rejects(manager.stopCore(), /stop refused/)
  state.onKill = undefined

  releaseFlush.resolve()
  await quitPromise
  assert.equal(state.quits, 0)
  assert.equal(state.monitorStopped, true)
})

test('beginRestoreSuspend rejects and startOrResumeCore no-ops after quitWithoutCore commits handingOff', async (t) => {
  const state = await fixture(t)
  state.config.sysProxy = { mode: 'manual', enable: false }
  state.config.nativeLightMode = false
  await manager.startOrResumeCore()

  const flushEntered = Promise.withResolvers()
  const releaseFlush = Promise.withResolvers()
  state.flush = async (name) => {
    if (name === 'profile') {
      flushEntered.resolve()
      await releaseFlush.promise
    }
  }

  const quitPromise = manager.quitWithoutCore()
  await flushEntered.promise
  assert.equal(manager.isCoreClosing(), true)
  const childrenBefore = state.children.length
  await assert.rejects(manager.beginRestoreSuspend(), /shutting down/i)
  assert.equal(await manager.startOrResumeCore(), false)
  assert.equal(state.children.length, childrenBefore)
  releaseFlush.resolve()
  await quitPromise
  assert.equal(state.quits, 1)
})

test('quitWithoutCore recovers managed core and attached traffic monitor when shouldAbort flips true during flushProfileConfig', async (t) => {
  const state = await fixture(t)
  state.config.sysProxy = { mode: 'manual', enable: false }
  state.config.nativeLightMode = false
  state.monitorStarts = []
  await manager.startOrResumeCore()
  const initialChildren = state.children.length

  let aborted = false
  state.flush = async (name) => {
    if (name === 'profile') aborted = true
  }

  await manager.quitWithoutCore({ shouldAbort: () => aborted })
  assert.equal(state.quits, 0)
  assert.equal(state.monitorStopped, true)
  assert.equal(manager.hasRunningCore(), true)
  assert.ok(state.children.length > initialChildren)
  assert.deepEqual(state.monitorStarts, [true, false])
})

test('macOS startCore calls recoverDNS if withRuntimePublish drift disables TUN', async (t) => {
  const state = await fixture(t)
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')
  Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
  t.after(() => Object.defineProperty(process, 'platform', platform))

  state.config.autoSetDNS = true
  state.controled = { tun: { enable: true } }
  const commands = []
  state.exec = (cmd, cb) => {
    commands.push(cmd)
    if (cmd.includes('route -n')) return cb(null, { stdout: 'interface: en0\n' })
    if (cmd.includes('-listnetworkserviceorder'))
      return cb(null, { stdout: '(1) Wi-Fi\n(Hardware Port: Wi-Fi, Device: en0)\n' })
    if (cmd.includes('-getdnsservers')) return cb(null, { stdout: '8.8.4.4\n' })
    cb(null, { stdout: '' })
  }
  state.onPublish = (staged) => ({ ...staged, tun: { enable: false } })

  await manager.startOrResumeCore()
  assert.equal(
    commands.some((cmd) => cmd.includes('-setdnsservers') && cmd.includes('8.8.4.4')),
    true
  )
  assert.equal(state.config.originDNS, undefined)
})

test('stopCore still recovers macOS DNS when originDNS was persisted from a prior session', async (t) => {
  const state = await fixture(t)
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')
  Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
  t.after(() => Object.defineProperty(process, 'platform', platform))

  state.config.originDNS = '1.1.1.1'
  const commands = []
  state.exec = (cmd, cb) => {
    commands.push(cmd)
    if (cmd.includes('route -n')) return cb(null, { stdout: 'interface: en0\n' })
    if (cmd.includes('-listnetworkserviceorder'))
      return cb(null, { stdout: '(1) Wi-Fi\n(Hardware Port: Wi-Fi, Device: en0)\n' })
    cb(null, { stdout: '' })
  }

  await manager.stopCore()
  assert.equal(
    commands.some((cmd) => cmd.includes('-setdnsservers') && cmd.includes('1.1.1.1')),
    true
  )
  assert.equal(state.config.originDNS, undefined)
})

test('external /upgrade on a resumed native-light core stops attached core, cleans orphans, and starts a managed replacement', async (t) => {
  const state = await fixture(t)
  state.resume = { pid: 4321, stamp: 'b'.repeat(16), controllerId: 'e'.repeat(32) }
  await manager.startOrResumeCore()
  const resumedEndpoint = manager.mihomoIpcPath
  state.orphanChecks.length = 0

  state.watchers.unlinkDir[0]()
  await new Promise((resolve) => setTimeout(resolve, 30))
  assert.equal(state.stopped, 1)
  assert.equal(state.orphanChecks.length, 1)
  assert.equal(state.orphanChecks[0].endpoint, resumedEndpoint)
  assert.equal(state.children.length, 1)
  assert.equal(state.children[0].exitCode, null)
})

test('TunPermissionError takes precedence over recordIndependentCore failure during detached start', async (t) => {
  const state = await fixture(t)
  state.controled = { tun: { enable: true } }
  state.recordCore = async () => {
    throw new Error('record failed')
  }
  state.waitForController = async (_proc, _probe, _timeout, { TunPermissionError }) => {
    throw new TunPermissionError('tun permission denied')
  }
  await assert.rejects(manager.startOrResumeCore(), /tun\.error\.tunPermissionDenied/)
  assert.equal(state.controled.tun.enable, false)
})

test('applyCoreConfigPatch does not persist mihomo.yaml when patchMihomoConfig fails', async (t) => {
  const state = await fixture(t)
  state.patchRuntime = async () => {
    throw new Error('core api rejected')
  }
  await assert.rejects(manager.applyCoreConfigPatch({ mode: 'direct' }), /core api rejected/)
  assert.deepEqual(state.controledPatches, [])
})

test('closeMetaUpdateWatcher closes the underlying chokidar watcher', async (t) => {
  const state = await fixture(t)
  await manager.closeMetaUpdateWatcher()
  assert.equal(state.watcherClosed, 1)
})
