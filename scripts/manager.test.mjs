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
  export const hasNativeHelper=()=>true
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
  export const exited=()=>false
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
  export const recordIndependentCore=async(pid,controllerId)=>({pid,controllerId,stamp:'a'.repeat(16)})
  export const saveProcessRecord=async()=>{}
  export const stopRecordedProcess=async()=>{}
  export const dataDir=()=>state().dir
  export const logPath=()=>dataDir()+'/test.log'
  export const mihomoCoreDir=()=>'.', mihomoCorePath=dataDir, mihomoTestDir=dataDir,
    mihomoProfileWorkDir=dataDir, mihomoWorkConfigPath=dataDir, mihomoWorkDir=dataDir
  export const generateProfile=async()=>state().generate?.(), restoreRuntimeConfig=async()=>{}
  export const getAppConfig=async()=>state().config
  export const getControledMihomoConfig=async()=>({})
  export const getProfileConfig=async()=>({})
  export const patchAppConfig=async()=>{}, patchControledMihomoConfig=async()=>{}
  export const app={isPackaged:true, exit:()=>state().quits++}
  export const dialog={showErrorBox:(_,message)=>state().dialogs.push(message)},ipcMain={},net={}
  export const getAxios=async()=>({get:async()=>({version:'1'})})
  export const setStreamCore=()=>{},patchMihomoConfig=async()=>{}
  export const uploadRuntimeConfig=async()=>{},startMonitor=async()=>state().monitor?.()
  export const stopMonitor=async()=>state().monitorStopped=true
  export const mainWindow=null
  export default {t:key=>key, watch:()=>({on:()=>{}})}
`
const childProcess = `
  import {EventEmitter} from 'node:events'
  export class ChildProcess extends EventEmitter {}
  export const exec=()=>{}
  export const execFile=(_exe,_args,_opts,cb)=>cb(null,'')
  export const spawn=(_exe,args,opts)=>{
    const proc=Object.assign(new ChildProcess(),{
      pid:process.pid, exitCode:null, signalCode:null, args,opts, unref(){},
      kill(){setImmediate(()=>{this.exitCode=0;this.emit('exit',0,null)})}
    })
    globalThis.managerFixture.children.push(proc)
    return proc
  }
`
const readiness = `
  export * from '${new URL('../src/main/core/readiness.ts', import.meta.url)}'
  export const assertControllerFree=async()=>{}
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
  // A successful shutdown is terminal. Each test represents a new Electron process.
  manager = await import('../src/main/core/manager.ts?' + ++instance)
  const dir = await mkdtemp(join(tmpdir(), 'party-manager-'))
  const s = (globalThis.managerFixture = {
    dir,
    config: { nativeLightMode: true },
    tray: 0,
    quits: 0,
    dialogs: [],
    children: [],
    stopped: 0,
    forgotten: 0
  })
  t.after(async () => {
    s.denyStop = false
    s.denyRelease = false
    await manager.stopCore()
    await rm(dir, { recursive: true, force: true, maxRetries: 5 })
    delete globalThis.managerFixture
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
