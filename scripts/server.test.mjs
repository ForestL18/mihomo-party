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
    export const getAppConfig = async () => globalThis.serverAppConfig ?? ({sysProxy: {mode: 'auto', host: '127.0.0.1'}})
    export const patchAppConfig = async (patch) => {
      if (globalThis.serverPatchAppConfig) return await globalThis.serverPatchAppConfig(patch)
      if (globalThis.serverAppConfig) Object.assign(globalThis.serverAppConfig, patch)
    }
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
  '@mihomo-party/sysproxy': `
    export const triggerManualProxy = () => {}
    export const triggerAutoProxy = () => {
      if (globalThis.proxyFixture?.failNative) throw new Error(globalThis.proxyFixture.failNative)
    }
  `,
  child_process: `
    export const execFileSync = (...args) => globalThis.proxyFixture?.execSync?.(...args)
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
  globalThis.serverAppConfig = { sysProxy: { enable: true, mode: 'auto', host: '192.168.1.10' } }
  t.after(() => {
    delete globalThis.serverAppConfig
  })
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

test('setSysProxyEnabled and toggleSysProxy serialize OS changes with appConfig.sysProxy.enable', async (t) => {
  const sysproxy = await import('../src/main/sys/sysproxy.ts')
  const state = proxyFixture(t)
  globalThis.serverAppConfig = { sysProxy: { enable: false, mode: 'auto', host: '127.0.0.1' } }
  t.after(() => {
    delete globalThis.serverAppConfig
    delete globalThis.serverPatchAppConfig
  })
  const patchOrder = []
  globalThis.serverPatchAppConfig = async (patch) => {
    if (patch.sysProxy) {
      globalThis.serverAppConfig.sysProxy = {
        ...globalThis.serverAppConfig.sysProxy,
        ...patch.sysProxy
      }
      patchOrder.push(globalThis.serverAppConfig.sysProxy.enable)
    }
  }

  state.entered = Promise.withResolvers()
  state.delay = 'pac'
  const first = sysproxy.setSysProxyEnabled(true)
  const finish = await state.entered.promise
  const second = sysproxy.toggleSysProxy()
  finish()
  const [res1, res2] = await Promise.all([first, second])
  assert.equal(res1, true)
  assert.equal(res2, false)
  assert.deepEqual(patchOrder, [true, false])
  assert.equal(globalThis.serverAppConfig.sysProxy.enable, false)
  assert.equal(server.pacPort, 0)
})

test('pauseSysProxyRetry cancels pending offline retries during shutdown', async (t) => {
  const sysproxy = await import('../src/main/sys/sysproxy.ts')
  const state = proxyFixture(t)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  globalThis.serverAppConfig = { sysProxy: { enable: true, mode: 'auto', host: '192.168.1.10' } }
  t.after(() => {
    sysproxy.pauseSysProxyRetry(false)
    delete globalThis.serverAppConfig
  })

  state.online = false
  await triggerSysProxy(true)
  sysproxy.pauseSysProxyRetry(true)
  state.online = true
  t.mock.timers.tick(10_000)
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(state.calls, [])
  assert.equal(server.pacPort, 0)
})

test('startPacServer stops PAC cleanly when OS sysproxy enable fails', async (t) => {
  const state = proxyFixture(t)
  state.failNative = 'native auto proxy failed'
  state.exec = ([command], done) => {
    state.calls.push(command)
    if (command === 'pac') return done(new Error('sysproxy.exe failed'))
    done(null, '')
  }
  await assert.rejects(triggerSysProxy(true), /native auto proxy failed/)
  assert.equal(server.pacPort, 0)
})

test('Sub-Store ports reset to 0 on stop and ensureFrontendPort returns 0 when disabled', async (t) => {
  globalThis.serverAppConfig = { useSubStore: false, sysProxy: { mode: 'auto', host: '127.0.0.1' } }
  t.after(() => {
    delete globalThis.serverAppConfig
  })
  assert.equal(await server.ensureBackendPort(), 0)
  assert.equal(await server.ensureFrontendPort(), 0)
  await server.stopSubStoreBackendServer()
  assert.equal(server.subStorePort, 0)
  await server.stopSubStoreFrontendServer()
  assert.equal(server.subStoreFrontendPort, 0)
})

test('refreshSysProxyIfEnabled does not re-enable proxy after concurrent disable', async (t) => {
  const sysproxy = await import('../src/main/sys/sysproxy.ts')
  const state = proxyFixture(t)
  globalThis.serverAppConfig = { sysProxy: { enable: true, mode: 'auto', host: '127.0.0.1' } }
  t.after(() => {
    delete globalThis.serverAppConfig
    delete globalThis.serverPatchAppConfig
  })
  globalThis.serverPatchAppConfig = async (patch) => {
    if (patch.sysProxy) {
      globalThis.serverAppConfig.sysProxy = {
        ...globalThis.serverAppConfig.sysProxy,
        ...patch.sysProxy
      }
    }
  }

  state.entered = Promise.withResolvers()
  state.delay = 'set'
  const disabling = sysproxy.setSysProxyEnabled(false)
  const finish = await state.entered.promise
  const refreshing = sysproxy.refreshSysProxyIfEnabled()
  finish()
  await Promise.all([disabling, refreshing])
  assert.equal(globalThis.serverAppConfig.sysProxy.enable, false)
  assert.equal(state.url, undefined)
  assert.equal(server.pacPort, 0)

  // When enabled, refreshSysProxyIfEnabled re-applies OS proxy.
  await sysproxy.setSysProxyEnabled(true)
  state.calls.length = 0
  await sysproxy.refreshSysProxyIfEnabled()
  assert.deepEqual(state.calls, ['set', 'pac'])
  assert.ok(server.pacPort > 0)
  await sysproxy.setSysProxyEnabled(false)
})

test('stopPacServer closes open HTTP keep-alive connections without stalling', async () => {
  const http = await import('node:http')
  await server.startPacServer()
  const port = server.pacPort
  assert.ok(port > 0)
  const agent = new http.Agent({ keepAlive: true })
  await new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/pac', agent }, (res) => {
      res.resume()
      res.on('end', resolve)
    })
    req.on('error', reject)
  })
  const start = Date.now()
  await server.stopPacServer()
  const elapsed = Date.now() - start
  agent.destroy()
  assert.equal(server.pacPort, 0)
  assert.ok(elapsed < 1000, `stopPacServer stalled for ${elapsed}ms with keep-alive socket`)
})

test('offline 5s retry timer does not re-enable proxy if appConfig.sysProxy.enable flipped false', async (t) => {
  const sysproxy = await import('../src/main/sys/sysproxy.ts')
  const state = proxyFixture(t)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  globalThis.serverAppConfig = { sysProxy: { enable: true, mode: 'auto', host: '192.168.1.10' } }
  t.after(() => {
    sysproxy.pauseSysProxyRetry(false)
    delete globalThis.serverAppConfig
    delete globalThis.serverPatchAppConfig
  })
  globalThis.serverPatchAppConfig = async (patch) => {
    if (patch.sysProxy) {
      globalThis.serverAppConfig.sysProxy = {
        ...globalThis.serverAppConfig.sysProxy,
        ...patch.sysProxy
      }
    }
  }

  state.online = false
  await triggerSysProxy(true)
  // Simulate persisted state turning false before the 5s retry timer fires (without clearing timer directly).
  globalThis.serverAppConfig.sysProxy.enable = false
  state.online = true
  t.mock.timers.tick(6000)
  await new Promise((resolve) => setImmediate(resolve))
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(state.calls, [])
  assert.equal(server.pacPort, 0)
})

test('setSysProxyEnabled(true) resets appConfig.sysProxy.enable to false when enable fails after disabling previous proxy', async (t) => {
  const sysproxy = await import('../src/main/sys/sysproxy.ts')
  const state = proxyFixture(t)
  state.failNative = 'native auto proxy failed'
  state.exec = ([command], done) => {
    state.calls.push(command)
    if (command === 'pac') return done(new Error('sysproxy.exe failed'))
    done(null, '')
  }
  globalThis.serverAppConfig = { sysProxy: { enable: true, mode: 'auto', host: '127.0.0.1' } }
  t.after(() => {
    delete globalThis.serverAppConfig
    delete globalThis.serverPatchAppConfig
  })
  globalThis.serverPatchAppConfig = async (patch) => {
    if (patch.sysProxy) {
      globalThis.serverAppConfig.sysProxy = {
        ...globalThis.serverAppConfig.sysProxy,
        ...patch.sysProxy
      }
    }
  }

  await assert.rejects(sysproxy.setSysProxyEnabled(true), /native auto proxy failed/)
  assert.equal(globalThis.serverAppConfig.sysProxy.enable, false)
  assert.equal(server.pacPort, 0)
})

test('Windows loopback system proxy applies immediately even when net.isOnline() is false', async (t) => {
  const state = proxyFixture(t)
  globalThis.serverAppConfig = { sysProxy: { enable: true, mode: 'manual', host: '127.0.0.1' } }
  t.after(() => {
    delete globalThis.serverAppConfig
  })
  state.online = false
  await triggerSysProxy(true)
  assert.deepEqual(state.calls, ['set', 'global'])
})

test('scheduleWinSysProxyVerify re-enables Windows proxy if clobbered by RunOnce, or syncs UI off on failure', async (t) => {
  const sysproxy = await import('../src/main/sys/sysproxy.ts')
  const state = proxyFixture(t)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  globalThis.serverAppConfig = { sysProxy: { enable: true, mode: 'manual', host: '127.0.0.1' } }
  let notifyCount = 0
  t.after(() => {
    sysproxy.pauseSysProxyRetry(false)
    delete globalThis.serverAppConfig
    delete globalThis.serverPatchAppConfig
  })
  globalThis.serverPatchAppConfig = async (patch) => {
    if (patch.sysProxy) {
      globalThis.serverAppConfig.sysProxy = {
        ...globalThis.serverAppConfig.sysProxy,
        ...patch.sysProxy
      }
    }
  }

  let regProxyEnable = '0x0'
  state.execSync = (cmd, args) => {
    if (cmd === 'reg' && args[0] === 'query') {
      return `\r\n    ProxyEnable    REG_DWORD    ${regProxyEnable}\r\n`
    }
    return ''
  }

  sysproxy.scheduleWinSysProxyVerify(() => {
    notifyCount++
  })
  t.mock.timers.tick(3000)
  await new Promise((resolve) => setImmediate(resolve))
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(state.calls, ['set', 'global'])
  assert.equal(globalThis.serverAppConfig.sysProxy.enable, true)
  assert.equal(notifyCount, 0)

  // Once active, later verify ticks do not re-apply sysproxy.exe, and after all
  // startup verify timers finish, syncWinSysProxyState syncs UI off if externally disabled.
  regProxyEnable = '0x1'
  state.calls.length = 0
  t.mock.timers.tick(30_000)
  await new Promise((resolve) => setImmediate(resolve))
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(state.calls, [])

  regProxyEnable = '0x0'
  await sysproxy.syncWinSysProxyState(() => {
    notifyCount++
  })
  assert.equal(globalThis.serverAppConfig.sysProxy.enable, false)
  assert.equal(notifyCount, 1)
})
