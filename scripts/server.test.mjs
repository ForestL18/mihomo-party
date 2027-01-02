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
      if (globalThis.serverAppConfig) {
        if (patch.sysProxy) {
          globalThis.serverAppConfig.sysProxy = {
            ...globalThis.serverAppConfig.sysProxy,
            ...patch.sysProxy
          }
        } else {
          Object.assign(globalThis.serverAppConfig, patch)
        }
      }
    }
    export const getControledMihomoConfig = async () => ({'mixed-port': 1234})
  `,
  '../utils/dirs': `
    export const resourcesFilesDir = () => ${JSON.stringify(dir)}, exePath = resourcesFilesDir
    export const mihomoWorkDir = resourcesFilesDir, subStoreDir = resourcesFilesDir
    export const substoreLogPath = () => ${JSON.stringify(log)}
    export const sysProxyBinPath = () => ${JSON.stringify(join(dir, 'sysproxy'))}
    export const sysProxyStatePath = () => ${JSON.stringify(join(dir, 'sysproxy-state.json'))}
    export const sysProxyLockPath = () => ${JSON.stringify(join(dir, 'sysproxy.lock'))}
  `,
  '../../../resources/subStoreIcon.png?asset': "export default ''",
  electron: `
    export const nativeImage = { createFromPath: () => ({ toDataURL: () => '' }) }
    export const net = { isOnline: () => globalThis.proxyFixture.online }
  `,
  child_process: `
    export const execFileSync = (...args) => globalThis.proxyFixture?.execSync?.(...args)
    export const execFile = (_file, args, optionsOrCb, maybeCb) => {
      const done = typeof optionsOrCb === 'function' ? optionsOrCb : maybeCb
      return globalThis.proxyFixture.exec(args, done)
    }
    execFile[Symbol.for('nodejs.util.promisify.custom')] = (_file, args) =>
      new Promise((resolve, reject) => {
        globalThis.proxyFixture.exec(args, (err, stdout = '', stderr = '') => {
          if (err) reject(err)
          else resolve({ stdout, stderr })
        })
      })
  `,
  '../core/manager': `
    export const hasRunningCore = () => globalThis.proxyFixture?.coreRunning ?? true
    export const isCoreBusyOrStopping = () => globalThis.proxyFixture?.coreBusy ?? false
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
const sysproxy = await import('../src/main/sys/sysproxy.ts')
const { triggerSysProxy } = sysproxy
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

function proxyFixture(t, platformValue = 'win32') {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')
  Object.defineProperty(process, 'platform', { value: platformValue, configurable: true })
  t.after(async () => {
    Object.defineProperty(process, 'platform', platform)
    delete globalThis.proxyFixture
    sysproxy.pauseSysProxyRetry(false)
    sysproxy.resetSysProxyShutdownDisabled()
    await server.stopPacServer()
  })
  const state = { online: true, calls: [], rawArgs: [], statusOutput: null }
  state.exec = (args, done) => {
    const command = args[0]
    const urlIdx = args.indexOf('--url')
    const value = urlIdx >= 0 ? args[urlIdx + 1] : args[1]
    const finish = () => {
      state.calls.push(command)
      state.rawArgs.push([...args])
      if (command === 'pac') state.url = value
      else if (command === 'disable') state.url = undefined
      if (command === 'status') {
        done(
          null,
          state.statusOutput ??
            JSON.stringify({ proxy: { enable: false }, pac: { enable: false } }),
          ''
        )
        return
      }
      done(null, '', '')
    }
    if (state.delay === command) {
      state.delay = undefined
      state.entered.resolve(finish)
    } else finish()
  }
  globalThis.proxyFixture = state
  return state
}

test('a later disable wins even when sysproxy delays pac', async (t) => {
  const state = proxyFixture(t)
  state.entered = Promise.withResolvers()
  state.delay = 'pac'
  const enabling = triggerSysProxy(true)
  const finish = await state.entered.promise
  const disabling = triggerSysProxy(false)
  await new Promise((resolve) => setImmediate(resolve))
  finish()
  await Promise.all([enabling, disabling])
  assert.deepEqual(state.calls, ['pac', 'disable'])
  assert.equal(state.url, undefined)
  assert.equal(server.pacPort, 0)
})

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
  assert.deepEqual(state.calls, ['disable'])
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
  const state = proxyFixture(t)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  globalThis.serverAppConfig = { sysProxy: { enable: true, mode: 'auto', host: '192.168.1.10' } }
  t.after(() => {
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

test('startPacServer stops PAC cleanly when sysproxy CLI fails', async (t) => {
  const state = proxyFixture(t)
  state.exec = ([command], done) => {
    state.calls.push(command)
    if (command === 'pac') return done(new Error('sysproxy failed'))
    done(null, '', '')
  }
  await assert.rejects(triggerSysProxy(true), /sysproxy failed/)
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
  const state = proxyFixture(t)
  globalThis.serverAppConfig = { sysProxy: { enable: true, mode: 'auto', host: '127.0.0.1' } }
  t.after(() => {
    delete globalThis.serverAppConfig
  })

  state.entered = Promise.withResolvers()
  state.delay = 'disable'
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
  assert.deepEqual(state.calls, ['pac'])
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
  const state = proxyFixture(t)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  globalThis.serverAppConfig = { sysProxy: { enable: true, mode: 'auto', host: '192.168.1.10' } }
  t.after(() => {
    delete globalThis.serverAppConfig
  })

  state.online = false
  await triggerSysProxy(true)
  globalThis.serverAppConfig.sysProxy.enable = false
  state.online = true
  t.mock.timers.tick(6000)
  await new Promise((resolve) => setImmediate(resolve))
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(state.calls, [])
  assert.equal(server.pacPort, 0)
})

test('setSysProxyEnabled(true) resets appConfig.sysProxy.enable to false when enable fails', async (t) => {
  const state = proxyFixture(t)
  state.exec = ([command], done) => {
    state.calls.push(command)
    if (command === 'pac') return done(new Error('sysproxy failed'))
    done(null, '', '')
  }
  globalThis.serverAppConfig = { sysProxy: { enable: true, mode: 'auto', host: '127.0.0.1' } }
  t.after(() => {
    delete globalThis.serverAppConfig
  })

  await assert.rejects(sysproxy.setSysProxyEnabled(true), /sysproxy failed/)
  assert.equal(globalThis.serverAppConfig.sysProxy.enable, false)
  assert.equal(server.pacPort, 0)
})

test('loopback system proxy applies immediately on all platforms even when net.isOnline() is false', async (t) => {
  for (const plat of ['win32', 'darwin', 'linux']) {
    const state = proxyFixture(t, plat)
    globalThis.serverAppConfig = {
      sysProxy: { enable: true, mode: 'manual', host: '127.0.0.1', bypass: ['localhost', '10.*'] }
    }
    state.online = false
    await triggerSysProxy(true)
    assert.deepEqual(state.calls, ['proxy'])
    const args = state.rawArgs[0]
    const bypassIdx = args.indexOf('--bypass')
    assert.ok(bypassIdx >= 0)
    assert.equal(args[bypassIdx + 1], plat === 'win32' ? 'localhost;10.*' : 'localhost,10.*')
    assert.ok(args.includes('--state-file'))
    assert.ok(args.includes('--lock-file'))
    delete globalThis.serverAppConfig
  }
})

test('explicit empty bypass array passes --bypass "" so OS bypass can be cleared', async (t) => {
  const state = proxyFixture(t, 'win32')
  globalThis.serverAppConfig = {
    sysProxy: { enable: true, mode: 'manual', host: '127.0.0.1', bypass: [] }
  }
  t.after(() => {
    delete globalThis.serverAppConfig
  })
  await triggerSysProxy(true)
  const args = state.rawArgs[0]
  const bypassIdx = args.indexOf('--bypass')
  assert.ok(bypassIdx >= 0)
  assert.equal(args[bypassIdx + 1], '')
})

test('claimSysProxySession and syncSysProxyAutoRun invoke sysproxy CLI with state and lock files', async (t) => {
  const state = proxyFixture(t, 'linux')
  await sysproxy.claimSysProxySession(true)
  await sysproxy.syncSysProxyAutoRun(false)
  assert.deepEqual(state.calls, ['claim', 'set-autorun'])
  assert.ok(state.rawArgs[0].includes('--autorun'))
  assert.equal(state.rawArgs[0][state.rawArgs[0].indexOf('--autorun') + 1], 'true')
  assert.ok(state.rawArgs[1].includes('--enabled'))
  assert.equal(state.rawArgs[1][state.rawArgs[1].indexOf('--enabled') + 1], 'false')
  assert.ok(state.rawArgs[1].includes('--guard-wait'))
})

test('syncSysProxyState syncs appConfig off when OS proxy is externally disabled, respects throttle and offline retry', async (t) => {
  const state = proxyFixture(t, 'darwin')
  globalThis.serverAppConfig = { sysProxy: { enable: true, mode: 'manual', host: '127.0.0.1' } }
  t.after(() => {
    delete globalThis.serverAppConfig
  })

  let notifyCount = 0
  // Active proxy -> no-op
  state.statusOutput = JSON.stringify({ proxy: { enable: true }, pac: { enable: false } })
  await sysproxy.syncSysProxyState(() => notifyCount++, { force: true })
  assert.equal(globalThis.serverAppConfig.sysProxy.enable, true)
  assert.equal(notifyCount, 0)

  // Active PAC -> no-op
  state.statusOutput = JSON.stringify({ proxy: { enable: false }, pac: { enable: true } })
  await sysproxy.syncSysProxyState(() => notifyCount++, { force: true })
  assert.equal(globalThis.serverAppConfig.sysProxy.enable, true)
  assert.equal(notifyCount, 0)

  // Throttled call without force right after previous call is skipped
  state.statusOutput = JSON.stringify({ proxy: { enable: false }, pac: { enable: false } })
  await sysproxy.syncSysProxyState(() => notifyCount++)
  assert.equal(globalThis.serverAppConfig.sysProxy.enable, true)
  assert.equal(notifyCount, 0)

  // Forced call sees both proxy and pac disabled -> runs disable + flips config false + notifies
  await sysproxy.syncSysProxyState(() => notifyCount++, { force: true })
  assert.equal(globalThis.serverAppConfig.sysProxy.enable, false)
  assert.equal(notifyCount, 1)
  assert.ok(state.calls.includes('disable'))
})

test('syncSysProxyState does not flip enable false while offline 5s retry timer is pending', async (t) => {
  const state = proxyFixture(t, 'win32')
  t.mock.timers.enable({ apis: ['setTimeout'] })
  globalThis.serverAppConfig = { sysProxy: { enable: true, mode: 'manual', host: '192.168.1.50' } }
  t.after(() => {
    delete globalThis.serverAppConfig
  })

  state.online = false
  await triggerSysProxy(true)
  state.statusOutput = JSON.stringify({ proxy: { enable: false }, pac: { enable: false } })
  let notifyCount = 0
  await sysproxy.syncSysProxyState(() => notifyCount++, { force: true })
  assert.equal(globalThis.serverAppConfig.sysProxy.enable, true)
  assert.equal(notifyCount, 0)
  sysproxy.pauseSysProxyRetry(true)
})

test('saveAndEnableSysProxy atomically updates config and enables OS proxy', async (t) => {
  const state = proxyFixture(t, 'linux')
  globalThis.serverAppConfig = { sysProxy: { enable: false, mode: 'manual', host: '127.0.0.1' } }
  t.after(() => {
    delete globalThis.serverAppConfig
  })

  const res = await sysproxy.saveAndEnableSysProxy({ mode: 'auto', host: '127.0.0.1' })
  assert.equal(res, true)
  assert.equal(globalThis.serverAppConfig.sysProxy.mode, 'auto')
  assert.equal(globalThis.serverAppConfig.sysProxy.enable, true)
  assert.deepEqual(state.calls, ['pac'])
})

test('disableSysProxySync works across platforms including darwin and returns success boolean', async (t) => {
  for (const plat of ['win32', 'darwin', 'linux']) {
    const state = proxyFixture(t, plat)
    const syncCalls = []
    state.execSync = (_bin, args) => {
      syncCalls.push(args)
      return ''
    }
    assert.equal(sysproxy.disableSysProxySync(), true)
    assert.equal(sysproxy.isSysProxyShutdownDisabled(), true)
    assert.equal(syncCalls.length, 1)
    assert.equal(syncCalls[0][0], 'disable')

    // Failing execSync returns false and does not mark disabled.
    sysproxy.resetSysProxyShutdownDisabled()
    state.execSync = () => {
      throw new Error('cli failed')
    }
    assert.equal(sysproxy.disableSysProxySync(), false)
    assert.equal(sysproxy.isSysProxyShutdownDisabled(), false)
  }
})

test('syncSysProxyState syncs OFF -> ON when OS manual proxy points to Party endpoint', async (t) => {
  for (const serverStr of [
    '127.0.0.1:1234',
    'localhost:1234',
    'http=127.0.0.1:1234;https=127.0.0.1:1234'
  ]) {
    const state = proxyFixture(t, 'win32')
    globalThis.serverAppConfig = { sysProxy: { enable: false, mode: 'manual', host: '127.0.0.1' } }
    state.statusOutput = JSON.stringify({
      proxy: { enable: true, servers: { http_server: serverStr } },
      pac: { enable: false }
    })
    let notifyCount = 0
    await sysproxy.syncSysProxyState(() => notifyCount++, { force: true })
    assert.equal(globalThis.serverAppConfig.sysProxy.enable, true)
    assert.equal(globalThis.serverAppConfig.sysProxy.mode, 'manual')
    assert.equal(notifyCount, 1)
    assert.deepEqual(state.calls, ['status', 'proxy'])
    assert.ok(state.rawArgs[1].includes('--state-file'))
    assert.ok(state.rawArgs[1].includes('--lock-file'))
    delete globalThis.serverAppConfig
  }
})

test('syncSysProxyState syncs OFF -> ON and switches mode to auto when OS PAC points to Party', async (t) => {
  const state = proxyFixture(t, 'win32')
  globalThis.serverAppConfig = { sysProxy: { enable: false, mode: 'manual', host: '127.0.0.1' } }
  t.after(() => {
    delete globalThis.serverAppConfig
  })
  // Establish Party's own PAC port first, then disable before testing OFF -> ON sync.
  await sysproxy.saveAndEnableSysProxy({ mode: 'auto', host: '127.0.0.1' })
  const partyPort = server.pacPort
  assert.ok(partyPort > 0)
  await sysproxy.setSysProxyEnabled(false)
  globalThis.serverAppConfig.sysProxy.mode = 'manual'
  state.calls.length = 0

  state.statusOutput = JSON.stringify({
    proxy: { enable: false },
    pac: { enable: true, url: `http://127.0.0.1:${partyPort}/pac` }
  })
  let notifyCount = 0
  await sysproxy.syncSysProxyState(() => notifyCount++, { force: true })
  assert.equal(globalThis.serverAppConfig.sysProxy.enable, true)
  assert.equal(globalThis.serverAppConfig.sysProxy.mode, 'auto')
  assert.equal(notifyCount, 1)
  assert.deepEqual(state.calls, ['status', 'pac'])
  assert.ok(server.pacPort > 0)
})

test('syncSysProxyState ignores unrelated third-party OS manual proxy or PAC URL', async (t) => {
  const state = proxyFixture(t, 'win32')
  globalThis.serverAppConfig = { sysProxy: { enable: false, mode: 'manual', host: '127.0.0.1' } }
  t.after(() => {
    delete globalThis.serverAppConfig
  })
  let notifyCount = 0

  state.statusOutput = JSON.stringify({
    proxy: { enable: true, servers: { http_server: '127.0.0.1:8888' } },
    pac: { enable: false }
  })
  await sysproxy.syncSysProxyState(() => notifyCount++, { force: true })
  assert.equal(globalThis.serverAppConfig.sysProxy.enable, false)
  assert.equal(notifyCount, 0)
  assert.deepEqual(state.calls, ['status'])

  state.calls.length = 0
  state.statusOutput = JSON.stringify({
    proxy: { enable: false },
    pac: { enable: true, url: 'http://corp.example/wpad.dat' }
  })
  await sysproxy.syncSysProxyState(() => notifyCount++, { force: true })
  assert.equal(globalThis.serverAppConfig.sysProxy.enable, false)
  assert.equal(notifyCount, 0)
  assert.deepEqual(state.calls, ['status'])

  // Foreign localhost /pac port must also be rejected.
  state.calls.length = 0
  state.statusOutput = JSON.stringify({
    proxy: { enable: false },
    pac: { enable: true, url: 'http://127.0.0.1:19999/pac' }
  })
  await sysproxy.syncSysProxyState(() => notifyCount++, { force: true })
  assert.equal(globalThis.serverAppConfig.sysProxy.enable, false)
  assert.equal(notifyCount, 0)
  assert.deepEqual(state.calls, ['status'])
})

test('syncSysProxyState rolls back mode and keeps enable false if enableSysProxy fails during OFF -> ON sync', async (t) => {
  const state = proxyFixture(t, 'win32')
  globalThis.serverAppConfig = { sysProxy: { enable: false, mode: 'manual', host: '127.0.0.1' } }
  t.after(() => {
    delete globalThis.serverAppConfig
  })
  await sysproxy.saveAndEnableSysProxy({ mode: 'auto', host: '127.0.0.1' })
  const partyPort = server.pacPort
  await sysproxy.setSysProxyEnabled(false)
  globalThis.serverAppConfig.sysProxy.mode = 'manual'
  state.calls.length = 0

  state.exec = (args, done) => {
    const command = args[0]
    state.calls.push(command)
    if (command === 'status') {
      done(
        null,
        JSON.stringify({
          proxy: { enable: false },
          pac: { enable: true, url: `http://127.0.0.1:${partyPort}/pac` }
        }),
        ''
      )
      return
    }
    if (command === 'pac') {
      done(new Error('pac failed'))
      return
    }
    done(null, '', '')
  }

  let notifyCount = 0
  await sysproxy.syncSysProxyState(() => notifyCount++, { force: true })
  assert.equal(globalThis.serverAppConfig.sysProxy.enable, false)
  assert.equal(globalThis.serverAppConfig.sysProxy.mode, 'manual')
  assert.equal(notifyCount, 0)
  assert.equal(server.pacPort, 0)
})

test('beginSysProxyShutdown and disableSysProxySync(true) block re-enabling while disableSysProxySync(false) does not', async (t) => {
  const state = proxyFixture(t, 'linux')
  globalThis.serverAppConfig = { sysProxy: { enable: true, mode: 'manual', host: '127.0.0.1' } }
  t.after(() => {
    delete globalThis.serverAppConfig
  })

  // Non-shutdown sync disable leaves normal operation unblocked.
  state.execSync = () => ''
  assert.equal(sysproxy.disableSysProxySync(false), true)
  assert.equal(sysproxy.isSysProxyShutdownDisabled(), false)
  await triggerSysProxy(true)
  assert.deepEqual(state.calls, ['proxy'])

  // Shutdown sync disable latches shutdown gate and blocks triggerSysProxy(true) & syncSysProxyState.
  state.calls.length = 0
  assert.equal(sysproxy.disableSysProxySync(true), true)
  assert.equal(sysproxy.isSysProxyShutdownDisabled(), true)
  await triggerSysProxy(true)
  await sysproxy.syncSysProxyState(() => {}, { force: true })
  assert.deepEqual(state.calls, [])
})

test('syncSysProxyState skips OFF -> ON when core is stopped or busy and preserves concurrent bypass patches', async (t) => {
  const state = proxyFixture(t, 'win32')
  globalThis.serverAppConfig = {
    sysProxy: { enable: false, mode: 'manual', host: '127.0.0.1', bypass: ['old.local'] }
  }
  t.after(() => {
    delete globalThis.serverAppConfig
  })
  state.statusOutput = JSON.stringify({
    proxy: { enable: true, servers: { http_server: '127.0.0.1:1234' } },
    pac: { enable: false }
  })

  // Core stopped -> skip OFF -> ON
  state.coreRunning = false
  await sysproxy.syncSysProxyState(() => {}, { force: true })
  assert.equal(globalThis.serverAppConfig.sysProxy.enable, false)
  assert.deepEqual(state.calls, ['status'])

  // Core busy -> skip OFF -> ON
  state.calls.length = 0
  state.coreRunning = true
  state.coreBusy = true
  await sysproxy.syncSysProxyState(() => {}, { force: true })
  assert.equal(globalThis.serverAppConfig.sysProxy.enable, false)
  assert.deepEqual(state.calls, ['status'])

  // Core running -> OFF -> ON uses minimal partial patch without overwriting concurrent bypass edits
  state.calls.length = 0
  state.coreBusy = false
  const patchedPayloads = []
  globalThis.serverPatchAppConfig = async (patch) => {
    patchedPayloads.push(patch)
    if (patch.sysProxy) {
      globalThis.serverAppConfig.sysProxy = {
        ...globalThis.serverAppConfig.sysProxy,
        ...patch.sysProxy
      }
    }
  }
  t.after(() => {
    delete globalThis.serverPatchAppConfig
  })
  await sysproxy.syncSysProxyState(() => {}, { force: true })
  assert.equal(globalThis.serverAppConfig.sysProxy.enable, true)
  assert.ok(patchedPayloads.every((p) => !('bypass' in (p.sysProxy ?? {}))))
})

test('toggleSysProxy rolls back enable to false on failure, formats IPv6 hosts, and disableSysProxyIfOwned checks state file', async (t) => {
  const state = proxyFixture(t, 'linux')
  globalThis.serverAppConfig = { sysProxy: { enable: false, mode: 'manual', host: '::1' } }
  t.after(() => {
    delete globalThis.serverAppConfig
  })

  // IPv6 manual proxy formats host with brackets.
  await triggerSysProxy(true)
  const serverIdx = state.rawArgs[0].indexOf('--server')
  assert.equal(state.rawArgs[0][serverIdx + 1], '[::1]:1234')

  // IPv6 PAC proxy formats URL with brackets.
  state.calls.length = 0
  state.rawArgs.length = 0
  globalThis.serverAppConfig.sysProxy.mode = 'auto'
  await triggerSysProxy(true)
  const urlIdx = state.rawArgs[0].indexOf('--url')
  assert.match(state.rawArgs[0][urlIdx + 1], /^http:\/\/\[::1\]:\d+\/pac$/)

  // toggleSysProxy rolls back enable to false if enabling fails.
  globalThis.serverAppConfig.sysProxy.enable = false
  state.exec = ([command], done) => {
    state.calls.push(command)
    if (command === 'pac') return done(new Error('pac toggle failed'))
    done(null, '', '')
  }
  await assert.rejects(sysproxy.toggleSysProxy(), /pac toggle failed/)
  assert.equal(globalThis.serverAppConfig.sysProxy.enable, false)

  // disableSysProxyIfOwned only invokes disable when state file has proxy_enabled: true.
  state.exec = ([command], done) => {
    state.calls.push(command)
    done(null, '', '')
  }
  state.calls.length = 0
  await sysproxy.disableSysProxyIfOwned()
  assert.deepEqual(state.calls, [])

  await writeFile(join(dir, 'sysproxy-state.json'), JSON.stringify({ proxy_enabled: false }))
  await sysproxy.disableSysProxyIfOwned()
  assert.deepEqual(state.calls, [])

  await writeFile(join(dir, 'sysproxy-state.json'), JSON.stringify({ proxy_enabled: true }))
  await sysproxy.disableSysProxyIfOwned()
  assert.deepEqual(state.calls, ['disable'])
})

function createMockSessionGuardWindow() {
  const listeners = new Map()
  const hooks = new Map()
  return {
    on(event, listener) {
      const list = listeners.get(event) ?? []
      list.push(listener)
      listeners.set(event, list)
    },
    hookWindowMessage(message, callback) {
      hooks.set(message, callback)
    },
    emit(event) {
      for (const listener of listeners.get(event) ?? []) {
        listener()
      }
    },
    emitHook(message, wParam, lParam = Buffer.alloc(4)) {
      hooks.get(message)?.(wParam, lParam)
    }
  }
}

test('Windows RunOnce re-arm fires once after 35s when autorun is false and cancels on disable/autorun/non-Windows', async (t) => {
  const state = proxyFixture(t, 'win32')
  t.mock.timers.enable({ apis: ['setTimeout'] })
  globalThis.serverAppConfig = { sysProxy: { enable: true, mode: 'manual', host: '127.0.0.1' } }
  t.after(async () => {
    delete globalThis.serverAppConfig
    await triggerSysProxy(false).catch(() => {})
  })

  // win32 + autorun=false -> triggers ensure-guard exactly once after 35s.
  await sysproxy.syncSysProxyAutoRun(false)
  state.calls.length = 0
  state.rawArgs.length = 0
  await triggerSysProxy(true)
  assert.deepEqual(state.calls, ['proxy'])

  t.mock.timers.tick(34_999)
  await sysproxy.flushSysProxy()
  assert.deepEqual(state.calls, ['proxy'])

  t.mock.timers.tick(1)
  await new Promise((resolve) => setImmediate(resolve))
  await sysproxy.flushSysProxy()
  assert.deepEqual(state.calls, ['proxy', 'ensure-guard'])
  assert.ok(state.rawArgs[1].includes('--state-file'))
  assert.ok(state.rawArgs[1].includes('--lock-file'))
  assert.ok(state.rawArgs[1].includes('--guard-wait'))

  // Re-enabling after already re-armed does not schedule a second ensure-guard.
  state.calls.length = 0
  await triggerSysProxy(true)
  t.mock.timers.tick(40_000)
  await new Promise((resolve) => setImmediate(resolve))
  await sysproxy.flushSysProxy()
  assert.deepEqual(state.calls, ['proxy'])

  // Disabling before 35s cancels pending ensure-guard.
  sysproxy.resetSysProxyShutdownDisabled()
  await sysproxy.syncSysProxyAutoRun(false)
  state.calls.length = 0
  await triggerSysProxy(true)
  t.mock.timers.tick(10_000)
  await triggerSysProxy(false)
  t.mock.timers.tick(30_000)
  await new Promise((resolve) => setImmediate(resolve))
  await sysproxy.flushSysProxy()
  assert.deepEqual(state.calls, ['proxy', 'disable'])

  // Enabling autorun before 35s cancels pending ensure-guard.
  sysproxy.resetSysProxyShutdownDisabled()
  await sysproxy.syncSysProxyAutoRun(false)
  state.calls.length = 0
  await triggerSysProxy(true)
  t.mock.timers.tick(10_000)
  await sysproxy.syncSysProxyAutoRun(true)
  t.mock.timers.tick(30_000)
  await new Promise((resolve) => setImmediate(resolve))
  await sysproxy.flushSysProxy()
  assert.deepEqual(state.calls, ['proxy', 'set-autorun'])

  // win32 + autorun=true does not schedule ensure-guard.
  sysproxy.resetSysProxyShutdownDisabled()
  state.calls.length = 0
  await triggerSysProxy(true)
  t.mock.timers.tick(40_000)
  await new Promise((resolve) => setImmediate(resolve))
  await sysproxy.flushSysProxy()
  assert.deepEqual(state.calls, ['proxy'])

  // Non-Windows platforms (linux/darwin) never schedule ensure-guard.
  for (const plat of ['linux', 'darwin']) {
    Object.defineProperty(process, 'platform', { value: plat, configurable: true })
    sysproxy.resetSysProxyShutdownDisabled()
    await sysproxy.syncSysProxyAutoRun(false)
    state.calls.length = 0
    await triggerSysProxy(true)
    t.mock.timers.tick(40_000)
    await new Promise((resolve) => setImmediate(resolve))
    await sysproxy.flushSysProxy()
    assert.deepEqual(state.calls, ['proxy'])
  }
})

test('disableSysProxySyncIfOwned skips spawning CLI when unowned and disables when owned by state file or memory', async (t) => {
  const state = proxyFixture(t, 'win32')
  globalThis.serverAppConfig = { sysProxy: { enable: false, mode: 'manual', host: '127.0.0.1' } }
  t.after(async () => {
    delete globalThis.serverAppConfig
    await rm(join(dir, 'sysproxy-state.json'), { force: true })
  })

  // Reset in-memory active state and remove state file.
  await triggerSysProxy(false)
  await rm(join(dir, 'sysproxy-state.json'), { force: true })

  const syncCalls = []
  state.execSync = (_bin, args) => {
    syncCalls.push(args)
    return ''
  }

  // Unowned (no state file, inactive in memory) -> 0ms no-op, marks shutdown disabled.
  assert.equal(sysproxy.isSysProxyOwnedSync(), false)
  assert.equal(sysproxy.disableSysProxySyncIfOwned(true), true)
  assert.equal(syncCalls.length, 0)
  assert.equal(sysproxy.isSysProxyShutdownDisabled(), true)

  // State file proxy_enabled: false -> still unowned.
  sysproxy.resetSysProxyShutdownDisabled()
  sysproxy.pauseSysProxyRetry(false)
  await writeFile(join(dir, 'sysproxy-state.json'), JSON.stringify({ proxy_enabled: false }))
  assert.equal(sysproxy.isSysProxyOwnedSync(), false)
  assert.equal(sysproxy.disableSysProxySyncIfOwned(true), true)
  assert.equal(syncCalls.length, 0)

  // State file proxy_enabled: true -> invokes disable synchronously.
  sysproxy.resetSysProxyShutdownDisabled()
  sysproxy.pauseSysProxyRetry(false)
  await writeFile(join(dir, 'sysproxy-state.json'), JSON.stringify({ proxy_enabled: true }))
  assert.equal(sysproxy.isSysProxyOwnedSync(), true)
  assert.equal(sysproxy.disableSysProxySyncIfOwned(true), true)
  assert.equal(syncCalls.length, 1)
  assert.equal(syncCalls[0][0], 'disable')
  assert.equal(sysproxy.isSysProxyShutdownDisabled(), true)

  // Owned in memory even without state file -> invokes disable synchronously and clears memory flag.
  await rm(join(dir, 'sysproxy-state.json'), { force: true })
  sysproxy.resetSysProxyShutdownDisabled()
  sysproxy.pauseSysProxyRetry(false)
  globalThis.serverAppConfig.sysProxy.enable = true
  await triggerSysProxy(true)
  assert.equal(sysproxy.isSysProxyOwnedSync(), true)
  syncCalls.length = 0
  assert.equal(sysproxy.disableSysProxySyncIfOwned(true), true)
  assert.equal(syncCalls.length, 1)
  assert.equal(syncCalls[0][0], 'disable')
  assert.equal(sysproxy.isSysProxyOwnedSync(), false)
})

test('attachWindowsSessionGuard handles normal shutdown, cancelled shutdown recovery, retry on failure, unowned no-op, and quitting guard', async (t) => {
  const state = proxyFixture(t, 'win32')
  globalThis.serverAppConfig = { sysProxy: { enable: true, mode: 'manual', host: '127.0.0.1' } }
  t.after(async () => {
    delete globalThis.serverAppConfig
    await rm(join(dir, 'sysproxy-state.json'), { force: true })
  })

  const WM_ENDSESSION = 0x0016
  await rm(join(dir, 'sysproxy-state.json'), { force: true })

  // 1. Normal shutdown: query-session-end disables once, session-end confirms without duplicate disable.
  const syncCalls = []
  state.execSync = (_bin, args) => {
    syncCalls.push(args)
    return ''
  }
  await triggerSysProxy(true)
  let confirmed = 0
  let quitting = false
  let win = createMockSessionGuardWindow()
  sysproxy.attachWindowsSessionGuard(win, {
    isQuitting: () => quitting,
    onConfirmedSessionEnd: () => {
      confirmed++
    }
  })

  win.emit('query-session-end')
  assert.equal(syncCalls.length, 1)
  assert.equal(syncCalls[0][0], 'disable')
  assert.equal(sysproxy.isSysProxyShutdownDisabled(), true)
  assert.equal(confirmed, 0)

  win.emitHook(WM_ENDSESSION, Buffer.from([1, 0, 0, 0]))
  win.emit('session-end')
  assert.equal(syncCalls.length, 1)
  assert.equal(confirmed, 1)

  // 2. Cancelled shutdown (4-byte and 8-byte zero wParam): unlocks shutdown gate, refreshes proxy, and allows subsequent shutdown.
  for (const zeroBuf of [Buffer.alloc(4), Buffer.alloc(8)]) {
    sysproxy.resetSysProxyShutdownDisabled()
    sysproxy.pauseSysProxyRetry(false)
    globalThis.serverAppConfig.sysProxy.enable = true
    await triggerSysProxy(true)
    state.calls.length = 0
    syncCalls.length = 0
    confirmed = 0
    quitting = false
    win = createMockSessionGuardWindow()
    sysproxy.attachWindowsSessionGuard(win, {
      isQuitting: () => quitting,
      onConfirmedSessionEnd: () => {
        confirmed++
      }
    })

    win.emit('query-session-end')
    assert.equal(syncCalls.length, 1)
    assert.equal(sysproxy.isSysProxyShutdownDisabled(), true)
    assert.equal(confirmed, 0)

    win.emitHook(WM_ENDSESSION, zeroBuf)
    await sysproxy.flushSysProxy()
    assert.equal(sysproxy.isSysProxyShutdownDisabled(), false)
    assert.equal(confirmed, 0)
    assert.deepEqual(state.calls, ['proxy'])
    assert.equal(sysproxy.isSysProxyOwnedSync(), true)

    // Subsequent real shutdown still disables cleanly.
    win.emit('query-session-end')
    assert.equal(syncCalls.length, 2)
    win.emit('session-end')
    assert.equal(syncCalls.length, 2)
    assert.equal(confirmed, 1)
  }

  // 3. Failure in query-session-end is retried in session-end.
  sysproxy.resetSysProxyShutdownDisabled()
  sysproxy.pauseSysProxyRetry(false)
  await triggerSysProxy(true)
  syncCalls.length = 0
  confirmed = 0
  let failOnce = true
  state.execSync = (_bin, args) => {
    syncCalls.push(args)
    if (failOnce) {
      failOnce = false
      throw new Error('transient failure')
    }
    return ''
  }
  win = createMockSessionGuardWindow()
  sysproxy.attachWindowsSessionGuard(win, {
    isQuitting: () => false,
    onConfirmedSessionEnd: () => {
      confirmed++
    }
  })

  win.emit('query-session-end')
  assert.equal(syncCalls.length, 1)
  assert.equal(sysproxy.isSysProxyShutdownDisabled(), false)
  win.emit('session-end')
  assert.equal(syncCalls.length, 2)
  assert.equal(sysproxy.isSysProxyShutdownDisabled(), true)
  assert.equal(confirmed, 1)

  // 4. Unowned proxy: neither query-session-end nor session-end spawns sysproxy CLI.
  sysproxy.resetSysProxyShutdownDisabled()
  sysproxy.pauseSysProxyRetry(false)
  globalThis.serverAppConfig.sysProxy.enable = false
  await triggerSysProxy(false)
  await rm(join(dir, 'sysproxy-state.json'), { force: true })
  syncCalls.length = 0
  confirmed = 0
  state.execSync = (_bin, args) => {
    syncCalls.push(args)
    return ''
  }
  win = createMockSessionGuardWindow()
  sysproxy.attachWindowsSessionGuard(win, {
    isQuitting: () => false,
    onConfirmedSessionEnd: () => {
      confirmed++
    }
  })

  win.emit('query-session-end')
  assert.equal(syncCalls.length, 0)
  assert.equal(sysproxy.isSysProxyShutdownDisabled(), true)
  win.emit('session-end')
  assert.equal(syncCalls.length, 0)
  assert.equal(confirmed, 1)

  // 5. When isQuitting() is true, query-session-end and WM_ENDSESSION(0) are safely ignored.
  sysproxy.resetSysProxyShutdownDisabled()
  sysproxy.pauseSysProxyRetry(false)
  globalThis.serverAppConfig.sysProxy.enable = true
  await triggerSysProxy(true)
  state.calls.length = 0
  syncCalls.length = 0
  quitting = true
  win = createMockSessionGuardWindow()
  sysproxy.attachWindowsSessionGuard(win, {
    isQuitting: () => quitting,
    onConfirmedSessionEnd: () => {
      confirmed++
    }
  })

  win.emit('query-session-end')
  assert.equal(syncCalls.length, 0)
  assert.equal(sysproxy.isSysProxyShutdownDisabled(), false)

  // If prepared before quitting started, WM_ENDSESSION(0) after quitting starts does not recover.
  quitting = false
  win.emit('query-session-end')
  assert.equal(syncCalls.length, 1)
  assert.equal(sysproxy.isSysProxyShutdownDisabled(), true)
  quitting = true
  win.emitHook(WM_ENDSESSION, Buffer.alloc(8))
  await sysproxy.flushSysProxy()
  assert.equal(sysproxy.isSysProxyShutdownDisabled(), true)
  assert.deepEqual(state.calls, [])
})
