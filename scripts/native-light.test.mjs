/* eslint-disable @typescript-eslint/explicit-function-return-type */
/* global globalThis */
import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

const dependencies = `
  const state = () => globalThis.nativeFixture
  export const app = {isPackaged:true, getPath:()=>state().dir}
  export const safeStorage = {
    isAsyncEncryptionAvailable: async()=>true,
    encryptStringAsync: async value=>{
      if(state().delay) {
        state().saving.resolve()
        await state().delay.promise
      }
      return Buffer.from(value)
    },
    decryptStringAsync: async bytes=>{
      if(state().decrypt) await state().decrypt()
      return {result:bytes.toString()}
    }
  }
  export const t = key => key
  export const dataDir = () => state().dir
  export const resourcesFilesDir = dataDir
  export const mihomoCorePath = name=>'C:/Party/sidecar/'+name+'.exe'
  export const inspectCore = async (_helper,pid) => ({pid,stamp:state().stamp})
  export const stopCoreProcess = async () => {
    if (state().error) throw Object.assign(new Error('stop failed'),{code:state().error})
  }
  export const control = async (_session,command) => {
    state().calls.push(command)
    if(state().offline) throw new Error('unreachable')
  }
  export class HandoffUncertainError extends Error {}
  export const handoff = async (_helper,core,appId,_tray,persist) => {
    const session = { core, appId, helperPid:process.pid, sessionId:'a'.repeat(32) }
    await persist(session,new AbortController().signal)
    if (state().uncertain) throw new HandoffUncertainError('unconfirmed stop')
    if (state().failCommit) throw new Error('lost commit')
  }
  export const execFile = (exe,_args,_options,callback) =>
    callback(null,{stdout:exe.endsWith('tasklist.exe') ? state().tasks : state().processes})
  export { validateSession } from '${new URL('../src/main/resolve/helperProtocol.ts', import.meta.url)}'
`

const hooks = registerHooks({
  resolve(specifier, ctx, next) {
    if (
      ctx.parentURL?.endsWith('/resolve/nativeLight.ts') &&
      ['electron', 'i18next', '../utils/dirs', './helperProtocol', 'node:child_process'].includes(
        specifier
      )
    )
      return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(dependencies) }
    return next(specifier, ctx)
  }
})
const light = await import('../src/main/resolve/nativeLight.ts')
hooks.deregister()

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'party-session-'))
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
  t.after(async () => {
    Object.defineProperty(process, 'platform', platform)
    delete globalThis.nativeFixture
    await rm(dir, { force: true, recursive: true })
  })
  const state = (globalThis.nativeFixture = {
    dir,
    stamp: 'b'.repeat(16),
    calls: [],
    tasks: '"System","4"'
  })
  const owner = await light.recordIndependentCore(process.pid, '1'.repeat(32))
  const file = join(dir, (await readdir(dir))[0])
  return { state, owner, file, read: async () => JSON.parse(await readFile(file, 'utf8')) }
}

test('the independent core is recoverable before handoff and again after release', async (t) => {
  const { state, owner, read } = await fixture(t)
  const prepare = async (id) => state.calls.push(id)
  assert.deepEqual(await light.takeOverCore(prepare), owner)
  assert.deepEqual(state.calls, [owner.controllerId])
  await light.launchLightTray(owner, 'en-US')
  assert((await read()).sessionId)
  await assert.rejects(
    light.takeOverCore(async () => {
      throw new Error('not ready')
    }),
    light.NativeSessionError
  )
  assert((await read()).sessionId)
  assert.deepEqual(await light.takeOverCore(prepare), owner)
  assert.deepEqual(state.calls, [
    owner.controllerId,
    'status',
    'status',
    owner.controllerId,
    'release'
  ])
  assert.equal((await read()).sessionId, undefined)
  assert.deepEqual(await light.takeOverCore(prepare), owner)
  await light.forgetCore()
  assert.equal(await light.takeOverCore(prepare), undefined)
})

test('commit failure restores the GUI owner and PID reuse invalidates stale records', async (t) => {
  const { state, owner, read } = await fixture(t)
  state.failCommit = true
  await assert.rejects(light.launchLightTray(owner, 'en-US'), /lost commit/)
  assert.equal((await read()).sessionId, undefined)
  assert.deepEqual(await light.takeOverCore(async () => {}), owner)
  state.stamp = 'c'.repeat(16)
  assert.equal(await light.takeOverCore(assert.fail), undefined)
  await assert.rejects(read(), { code: 'ENOENT' })
})

test('failed stops keep ownership unless the Helper verified that the core exited', async (t) => {
  const { state, owner } = await fixture(t)
  for (const code of [3, 4, 5, 'ENOENT']) {
    state.error = code
    await assert.rejects(light.stopAttachedCore(owner), { code })
  }
  state.error = 7
  await light.stopAttachedCore(owner)
})

test('an uncertain commit keeps credentials for shutdown and prevents a second handoff', async (t) => {
  const { state, owner, read } = await fixture(t)
  state.uncertain = true
  state.offline = true
  state.tasks = '"mihomo-helper.exe","' + process.pid + '"'
  await assert.rejects(light.launchLightTray(owner, 'en-US'), /unconfirmed stop/)
  const saved = await read()
  assert(saved.sessionId)
  await assert.rejects(light.releaseLightTray(owner), /unreachable/)
  await assert.rejects(light.launchLightTray(owner, 'en-US'), /unreachable/)
  await assert.rejects(light.takeOverCore(assert.fail), light.NativeSessionError)
  assert.deepEqual(await read(), saved)
  state.offline = false
  await light.releaseLightTray(owner)
  assert.deepEqual(state.calls, ['release', 'release', 'status', 'release'])
})

test('a reused helper PID cannot block recovery of the verified core', async (t) => {
  const { state, owner, read } = await fixture(t)
  await light.launchLightTray(owner, 'en-US')
  state.offline = true
  state.tasks = '"other.exe","' + process.pid + '"'
  const result = await light.takeOverCore(async (id) => state.calls.push(id))
  assert.deepEqual(result, owner)
  assert.deepEqual(state.calls, ['status', owner.controllerId])
  assert.equal((await read()).sessionId, undefined)
})

test('a stalled decrypt times out without quarantining or consuming the session', async (t) => {
  const { state, owner, read } = await fixture(t)
  await light.launchLightTray(owner, 'en-US')
  const saved = await read()
  const entered = Promise.withResolvers()
  const resume = Promise.withResolvers()
  state.decrypt = () => {
    entered.resolve()
    return resume.promise
  }
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const failed = assert.rejects(light.takeOverCore(assert.fail), light.NativeSessionError)
  await entered.promise
  t.mock.timers.tick(5100)
  await failed
  t.mock.timers.reset()
  assert.deepEqual(await read(), saved)
  state.decrypt = undefined
  assert.deepEqual(await light.takeOverCore(async () => {}), owner)
  resume.resolve()
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(state.calls, ['status', 'release'])
  assert.equal((await read()).sessionId, undefined)
})

test('corrupt sessions are quarantined only if no potential owner is running', async (t) => {
  const { state, file } = await fixture(t)
  await writeFile(file, 'broken')
  for (const tasks of ['', '"mihomo-alpha.exe","544"', '"mihomo-helper.exe","536"']) {
    state.tasks = tasks
    await assert.rejects(light.takeOverCore(assert.fail), light.NativeSessionError)
    assert.equal(await readFile(file, 'utf8'), 'broken')
  }
  state.tasks = '"System","4"'
  assert.equal(await light.takeOverCore(assert.fail), undefined)
  assert.match((await readdir(state.dir))[0], /\.invalid-/)
})

test('startup save timeout cannot publish a stale core after another save', async (t) => {
  const { state, read } = await fixture(t)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  state.saving = Promise.withResolvers()
  const delayed = (state.delay = Promise.withResolvers())
  const pending = light.recordIndependentCore(process.pid, 'c'.repeat(32))
  await state.saving.promise
  const failed = assert.rejects(pending, /timed out/)
  t.mock.timers.tick(5100)
  await failed
  t.mock.timers.reset()
  state.delay = undefined
  const current = await light.recordIndependentCore(process.pid, 'd'.repeat(32))
  delayed.resolve()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal((await read()).controllerId, current.controllerId)
})

test('an interrupted spawn is not overwritten while a possible owner is alive', async (t) => {
  const { state } = await fixture(t)
  await light.forgetCore()
  await light.reserveIndependentCore()
  state.tasks = '"mihomo.exe","42"'
  await assert.rejects(light.takeOverCore(assert.fail), light.NativeSessionError)
  await assert.rejects(light.reserveIndependentCore(), { code: 'EEXIST' })
  state.tasks = '"System","4"'
  assert.equal(await light.takeOverCore(assert.fail), undefined)
  await light.reserveIndependentCore()
})

test('missing session blocks an orphan on a private pipe without affecting other installs', async (t) => {
  const { state, file } = await fixture(t)
  await light.forgetCore()
  state.tasks = '"mihomo-alpha.exe","544"'
  const exe = 'c:\\PARTY\\sidecar\\mihomo-alpha.exe'
  const pipe = '\\\\.\\pipe\\MihomoParty\\mihomo'
  const args =
    '"mihomo-alpha.exe" -d "C:\\Party Data" -ext-ctl-pipe "' + pipe + '-' + 'a'.repeat(32) + '"'
  const processList = (ExecutablePath, CommandLine) =>
    JSON.stringify([{ ExecutablePath, CommandLine }])
  for (const result of [
    processList(exe, args),
    processList(exe, null),
    processList(null, args),
    ''
  ]) {
    state.processes = result
    await assert.rejects(light.takeOverCore(assert.fail), /nativeLightUntrackedCore/)
    await assert.rejects(readFile(file), { code: 'ENOENT' })
  }
  for (const result of [
    processList('C:/Another/sidecar/mihomo-alpha.exe', args),
    processList(exe, 'mihomo-alpha.exe -ext-ctl-pipe ' + pipe),
    processList(exe, 'mihomo-alpha.exe -t -f test.yaml'),
    '[]'
  ]) {
    state.processes = result
    assert.equal(await light.takeOverCore(assert.fail), undefined)
  }
  assert.deepEqual(state.calls, [])
})

test('isOwnedCoreAlive detects PID reuse when the process creation stamp changes', async (t) => {
  const { state, owner } = await fixture(t)
  await writeFile(join(state.dir, 'mihomo-helper.exe'), '')
  assert.equal(await light.isOwnedCoreAlive(owner), true)
  state.stamp = 'f'.repeat(16)
  assert.equal(await light.isOwnedCoreAlive(owner), false)
  state.inspectError = Object.assign(new Error('missing'), { code: 7 })
  assert.equal(await light.isOwnedCoreAlive(owner), false)
})
