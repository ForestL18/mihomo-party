/* eslint-disable @typescript-eslint/explicit-function-return-type */
import assert from 'node:assert/strict'
import { ChildProcess } from 'node:child_process'
import { createHmac, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  control,
  handoff,
  HandoffUncertainError,
  validateSession
} from '../src/main/resolve/helperProtocol.ts'

const appId = 'party-test-' + process.pid
const core = { pid: 1234, stamp: '01dc0123456789ab' }
const session = { appId, core, helperPid: 5678, sessionId: randomBytes(16).toString('hex') }

test('reject invalid or cross-installation sessions', () => {
  validateSession(session, appId)
  for (const invalid of [
    { appId: 'other' },
    { core: { ...core, stamp: '1' } },
    { helperPid: -1 },
    { sessionId: 'not-a-key' }
  ]) {
    assert.throws(() => validateSession({ ...session, ...invalid }, appId))
  }
})

async function fakeHelper(t) {
  // Node acts as the helper, executing a file named "serve" in a private directory.
  const cwd = process.cwd()
  const dir = await mkdtemp(join(tmpdir(), 'party-test-'))
  process.chdir(dir)
  t.after(async () => {
    process.chdir(cwd)
    await rm(dir, { recursive: true, force: true, maxRetries: 5 })
  })
  await writeFile(
    'serve',
    `
    const lines = require('node:readline').createInterface({ input: process.stdin })
    let hello
    lines.on('line', line => {
      const msg = JSON.parse(line)
      if (msg.type === 'hello') {
        hello = msg
        if (hello.tray.tooltip === 'legacy') return console.log('ready')
        if (hello.tray.tooltip === 'stale') hello.core.pid++
        if (hello.tray.tooltip === 'forged') hello.sessionId = '0'.repeat(32)
        if (hello.tray.tooltip === 'exit') {
          setInterval(() => {
            if (require('node:fs').existsSync('saving')) process.exit(6)
          }, 10)
        }
        return console.log(JSON.stringify({ ...hello, helperPid: process.pid, type: 'ready' }))
      }
      if (msg.type !== 'commit' || msg.sessionId !== hello.sessionId ||
          !require('node:fs').existsSync('saved')) process.exit(1)
      if (hello.tray.tooltip === 'lost-active') {
        setTimeout(() => process.exit(9), 10000)
        return process.stdout.end()
      }
      console.log(JSON.stringify({ ...hello, helperPid: process.pid, type: 'active' }))
    })
  `
  )
  return (tooltip, save) => handoff(process.execPath, core, appId, { tooltip }, save)
}

test('a matching ready and durable session are required before commit', async (t) => {
  const start = await fakeHelper(t)
  let saved = false
  for (const kind of ['legacy', 'stale', 'forged']) {
    await assert.rejects(
      start(kind, async () => {
        saved = true
      })
    )
  }
  assert.equal(saved, false)
  await assert.rejects(
    start('ok', async () => {
      throw new Error('disk full')
    }),
    /disk full/
  )
  await start('ok', async (s) => {
    validateSession(s, appId)
    await writeFile('saved', '')
  })
})

test(
  'a stalled save expires before the commit deadline and cannot overwrite a retry',
  {
    timeout: 7000
  },
  async (t) => {
    const start = await fakeHelper(t)
    const saving = Promise.withResolvers()
    const unblock = Promise.withResolvers()
    let lateWrite
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const attempt = start('ok', (_session, signal) => {
      saving.resolve(signal)
      lateWrite = unblock.promise.then(() => {
        signal.throwIfAborted()
        return writeFile('saved', 'stale')
      })
      return lateWrite
    })
    const signal = await saving.promise
    const failed = assert.rejects(attempt, /session save timeout/)
    t.mock.timers.tick(4500)
    await failed
    t.mock.timers.reset()
    assert(signal.aborted)
    await start('ok', () => writeFile('saved', 'retry'))
    unblock.resolve()
    await assert.rejects(lateWrite, /session save timeout/)
    assert.equal(await readFile('saved', 'utf8'), 'retry')
  }
)

test('an early helper exit cancels pending persistence', { timeout: 3000 }, async (t) => {
  const start = await fakeHelper(t)
  let saving
  await assert.rejects(
    start('exit', async (_session, signal) => {
      saving = signal
      await writeFile('saving', '')
      await new Promise(() => {})
    }),
    /Native tray exited \(6\)/
  )
  assert(saving.aborted)
})

for (const killResult of [false, true]) {
  test(`a lost ACTIVE with an unconfirmed helper exit is uncertain (kill=${killResult})`, async (t) => {
    const start = await fakeHelper(t)
    let attempts = 0
    const server = createServer((socket) => {
      const challenge = randomBytes(16).toString('hex')
      socket.write(JSON.stringify({ version: 1, challenge }) + '\n')
      let request = ''
      socket.on('data', (chunk) => {
        request += chunk
        if (!request.includes('\n')) return
        assert.equal(JSON.parse(request).type, 'status')
        attempts++
        socket.end()
      })
    })
    server.listen('\\\\.\\pipe\\mihomo-helper-v1-' + appId)
    await once(server, 'listening')

    // Retain the real child handle for cleanup even if handoff never attempts a kill.
    const spawn = t.mock.method(ChildProcess.prototype, 'spawn')
    const kill = ChildProcess.prototype.kill
    const attempt = t.mock.method(ChildProcess.prototype, 'kill', () => killResult)
    try {
      await assert.rejects(
        start('lost-active', () => writeFile('saved', '')),
        HandoffUncertainError
      )
      assert.equal(attempts, 3)
      assert.equal(attempt.mock.callCount(), 1)
      const helper = spawn.mock.calls[0].this
      assert.equal(helper.exitCode, null)
      assert.equal(helper.signalCode, null)
    } finally {
      server.close()
      const helper = spawn.mock.calls[0]?.this
      if (helper?.pid && helper.exitCode === null && helper.signalCode === null) {
        helper.ref()
        const stopped = once(helper, 'exit')
        kill.call(helper, 'SIGKILL')
        await stopped
      }
    }
  })
}

test('pipe requests use fresh proofs and verify the signed response and core', async (t) => {
  const nonces = new Set()
  const mac = (input) => createHmac('sha256', session.sessionId).update(input).digest('hex')
  let mode = 'ok'
  const server = createServer((socket) => {
    const challenge = randomBytes(16).toString('hex')
    socket.write(JSON.stringify({ version: 1, challenge }) + '\n')
    let request = ''
    socket.on('data', (chunk) => {
      request += chunk
      if (!request.includes('\n')) return
      assert(!request.includes(session.sessionId))
      const { nonce, proof, type } = JSON.parse(request)
      assert(!nonces.has(nonce))
      nonces.add(nonce)
      assert.equal(proof, mac(`v1:req:${challenge}:${nonce}:${type}`))
      const data = JSON.stringify({
        version: 1,
        type: type === 'release' ? 'released' : 'active',
        appId,
        helperPid: session.helperPid,
        core: mode === 'stale' ? { ...core, pid: 42 } : core
      })
      const signature =
        mode === 'invalid' ? '0'.repeat(64) : mac(`v1:res:${challenge}:${nonce}:${data}`)
      socket.end(JSON.stringify({ data, proof: signature }) + '\n')
    })
  })
  t.after(() => server.close())
  server.listen('\\\\.\\pipe\\mihomo-helper-v1-' + appId)
  await once(server, 'listening')
  await control(session, 'status')
  mode = 'invalid'
  await assert.rejects(control(session, 'release'), /authentication/)
  mode = 'stale'
  await assert.rejects(control(session, 'status'), /Unexpected/)
  mode = 'ok'
  await control(session, 'release')
})
