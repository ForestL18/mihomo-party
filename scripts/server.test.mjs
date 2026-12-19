/* eslint-disable @typescript-eslint/explicit-function-return-type */
/* global globalThis */
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { registerHooks } from 'node:module'
import { createServer, Server } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

// Exercise real HTTP, filesystem and Worker streams without loading Electron.
const dir = await mkdtemp(join(tmpdir(), 'party-server-'))
const log = join(dir, 'worker.log')
const mocks = {
  '../config': `
    export const getAppConfig = async () => ({sysProxy: {mode: 'auto', host: '127.0.0.1'}})
    export const getControledMihomoConfig = async () => ({'mixed-port': 1234})
  `,
  '../utils/dirs': `
    export const resourcesFilesDir = () => ${JSON.stringify(dir)}, exePath = resourcesFilesDir
    export const mihomoWorkDir = resourcesFilesDir, subStoreDir = resourcesFilesDir
    export const substoreLogPath = () => ${JSON.stringify(log)}
  `,
  '../../../resources/subStoreIcon.png?asset': "export default ''",
  electron: `
    export const nativeImage = { createFromPath: () => ({ toDataURL: () => '' }) }
    export const net = { isOnline: () => globalThis.proxyFixture.online }
  `,
  '@mihomo-party/sysproxy':
    'export const triggerManualProxy = () => {}, triggerAutoProxy = () => {}',
  child_process: `
    export const execFileSync = () => {}
    export const execFile = (_file, args, done) => globalThis.proxyFixture.exec(args, done)
  `,
  '@electron-toolkit/utils': 'export const is = {}',
  express: 'export default {}',
  axios: 'export default {}',
  'adm-zip': 'export default {}'
}
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (
      context.parentURL?.endsWith('/resolve/server.ts') ||
      context.parentURL?.endsWith('/sys/sysproxy.ts')
    ) {
      if (specifier === '../utils/log-stream' || specifier === '../resolve/server')
        return next(specifier + '.ts', context)
      if (specifier === 'child_process' && context.parentURL.endsWith('/resolve/server.ts'))
        return next(specifier, context)
      if (Object.hasOwn(mocks, specifier))
        return {
          shortCircuit: true,
          url: 'data:text/javascript,' + encodeURIComponent(mocks[specifier])
        }
    }
    return next(specifier, context)
  }
})
const server = await import('../src/main/resolve/server.ts')
const { triggerSysProxy } = await import('../src/main/sys/sysproxy.ts')
hooks.deregister()
after(async () => {
  await server.stopPacServer()
  await server.stopSubStoreBackendServer()
  await rm(dir, { recursive: true, force: true, maxRetries: 5 })
})

test('PAC rejects bind failures without publishing a dead URL', async (t) => {
  t.mock.method(Server.prototype, 'listen', function () {
    process.nextTick(() =>
      this.emit('error', Object.assign(new Error(), { code: 'EADDRNOTAVAIL' }))
    )
    return this
  })
  await assert.rejects(server.startPacServer(), { code: 'EADDRNOTAVAIL' })
  assert.equal(server.pacPort, 0)
})

test('PAC starts on a free port and serializes a pending start with stop', async (t) => {
  const busy = createServer()
  t.after(() => busy.close())
  busy.listen(10000, '127.0.0.1')
  try {
    await once(busy, 'listening')
  } catch (error) {
    if (error.code !== 'EADDRINUSE' && error.code !== 'EACCES') throw error
  }
  await server.startPacServer()
  assert(server.pacPort > 0 && server.pacPort !== 10000)
  const response = await fetch(`http://127.0.0.1:${server.pacPort}/pac`)
  assert.match(await response.text(), /PROXY 127\.0\.0\.1:1234/)
  await Promise.all([server.startPacServer(), server.stopPacServer()])
  assert.equal(server.pacPort, 0)
})

function proxyFixture(t) {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
  t.after(async () => {
    Object.defineProperty(process, 'platform', platform)
    delete globalThis.proxyFixture
    await server.stopPacServer()
  })
  const state = { online: true, calls: [] }
  state.exec = ([command, value], done) => {
    const finish = () => {
      state.calls.push(command)
      state.url = command === 'pac' ? value : undefined
      done(null, '')
    }
    if (state.delay === command) {
      state.delay = undefined
      state.entered.resolve(finish)
    } else finish()
  }
  globalThis.proxyFixture = state
  return state
}

for (const step of ['set', 'pac']) {
  test('a later disable wins even when sysproxy delays ' + step, async (t) => {
    const state = proxyFixture(t)
    state.entered = Promise.withResolvers()
    state.delay = step
    const enabling = triggerSysProxy(true)
    const finish = await state.entered.promise
    const disabling = triggerSysProxy(false)
    await new Promise((resolve) => setImmediate(resolve))
    finish()
    await Promise.all([enabling, disabling])
    assert.deepEqual(state.calls, ['set', 'pac', 'set'])
    assert.equal(state.url, undefined)
    assert.equal(server.pacPort, 0)
  })
}

test('an offline retry cannot undo a newer disable', async (t) => {
  const state = proxyFixture(t)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  state.online = false
  await triggerSysProxy(true)
  await triggerSysProxy(false)
  state.online = true
  t.mock.timers.tick(6000)
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(state.calls, ['set'])
  assert.equal(server.pacPort, 0)
})

test('a failed PAC bind does not poison the next proxy change', async (t) => {
  const state = proxyFixture(t)
  const listen = t.mock.method(Server.prototype, 'listen', function () {
    process.nextTick(() => this.emit('error', new Error('bind failed')))
    return this
  })
  await assert.rejects(triggerSysProxy(true), /bind failed/)
  listen.mock.restore()
  await triggerSysProxy(true)
  assert.equal(state.url, `http://127.0.0.1:${server.pacPort}/pac`)
  assert(server.pacPort > 0)
  await triggerSysProxy(false)
})

test('Sub-Store logs go to the file only, including worker stderr', async (t) => {
  await writeFile(
    join(dir, 'sub-store.bundle.js'),
    `
      console.log('worker-marker-out')
      console.error('worker-marker-err')
      require('node:net').createServer(s => s.end())
        .listen(Number(process.env.SUB_STORE_BACKEND_API_PORT), '127.0.0.1')
    `
  )
  const streams = [process.stdout, process.stderr].map((stream) => t.mock.method(stream, 'write'))
  await server.startSubStoreBackendServer()
  await t.waitFor(async () => {
    const output = await readFile(log, 'utf8')
    assert.match(output, /worker-marker-out/)
    assert.match(output, /worker-marker-err/)
  })
  await server.stopSubStoreBackendServer()
  for (const stream of streams) {
    assert(!stream.mock.calls.some((call) => String(call.arguments[0]).includes('worker-marker-')))
  }
})
