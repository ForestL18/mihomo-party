/* eslint-disable @typescript-eslint/explicit-function-return-type */
import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'
import {
  assertControllerFree,
  ControllerBusyError,
  TunPermissionError,
  waitForController
} from '../src/main/core/readiness.ts'

function fixture() {
  return Object.assign(new EventEmitter(), {
    pid: 1234,
    exitCode: null,
    signalCode: null,
    stdout: new PassThrough(),
    stderr: new PassThrough()
  })
}

test('controller success settles startup independently of log chunk boundaries', async () => {
  const controller = 'RESTful API pipe listening at'
  const provider = 'Start initial Compatible provider default'
  for (const chunks of [
    [],
    ['REST', controller.slice(4), provider],
    [controller + '\n' + provider]
  ]) {
    const proc = fixture()
    let calls = 0
    const ready = waitForController(
      proc,
      async () => {
        if (++calls === 1) throw new Error('not ready')
      },
      2000
    )
    for (const chunk of chunks) proc.stdout.write(chunk)
    await ready
    assert.equal(calls, 2)
    assert.equal(proc.stdout.listenerCount('data'), 0)
    assert.equal(proc.listenerCount('exit'), 0)
  }
})

test('startup rejects on early error, exit, or an unresponsive controller', async () => {
  for (const event of ['exit', 'error', 'timeout']) {
    const proc = fixture()
    const ready = waitForController(proc, () => new Promise(() => {}), 50)
    if (event !== 'timeout') proc.emit(event, new Error('spawn failed'))
    await assert.rejects(ready, /exited|spawn failed|timed out/)
    assert.equal(proc.listenerCount('exit'), 0)
    assert.equal(proc.listenerCount('error'), 0)
  }
})

test('split permission and controller diagnostics are preserved', async () => {
  for (const [message, type] of [
    ['configure tun interface: operation not permitted', TunPermissionError],
    ['External controller unix listen error', ControllerBusyError],
    ['External controller pipe listen error', ControllerBusyError]
  ]) {
    const proc = fixture()
    const ready = waitForController(proc, () => new Promise(() => {}), 500)
    proc.stdout.write(message.slice(0, 14))
    proc.stderr.write('unrelated diagnostic\n')
    proc.stdout.write(message.slice(14))
    await assert.rejects(ready, type)
    assert.equal(proc.stderr.listenerCount('data'), 0)
  }
})

test('a live controller cannot satisfy a second core launch', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'party-probe-'))
  const endpoint =
    process.platform === 'win32'
      ? '\\\\.\\pipe\\party-probe-' + process.pid
      : join(dir, 'core.sock')
  const server = createServer((socket) => socket.end())
  t.after(async () => {
    server.close()
    await rm(dir, { recursive: true, force: true })
  })
  await assertControllerFree(endpoint)
  server.listen(endpoint)
  await once(server, 'listening')
  await assert.rejects(assertControllerFree(endpoint), ControllerBusyError)
})
