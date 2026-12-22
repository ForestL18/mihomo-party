/* eslint-disable @typescript-eslint/explicit-function-return-type */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  saveProcessRecord,
  stopOrphanedCoreProcess,
  stopRecordedProcess
} from '../src/main/utils/process-record.ts'

const allowed = [process.execPath]
const unrelated = fileURLToPath(import.meta.url)

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'party-process-'))
  const file = join(dir, 'core.pid')
  const child = spawn(process.execPath, ['-e', "console.log('ready'); setInterval(()=>{}, 60000)"])
  const exited = once(child, 'exit')
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await exited
    await rm(dir, { force: true, recursive: true, maxRetries: 5 })
  })
  await once(child.stdout, 'data')
  const record = async () => JSON.parse(await readFile(file, 'utf8'))
  return { file, child, exited, record }
}

test('stops only an identified process and cleans its record', async (t) => {
  const { file, child, exited, record } = await fixture(t)
  await saveProcessRecord(file, child.pid, process.execPath)
  const saved = await record()
  assert.equal(saved.pid, child.pid)
  assert.equal(saved.executable, await realpath(process.execPath))
  assert.ok(saved.stamp)
  await stopRecordedProcess(file, allowed)
  await exited
  assert.equal(existsSync(file), false)
  await stopRecordedProcess(file, allowed)
})

test('PID reuse at the same path and legacy PID-only records block a duplicate without signaling', async (t) => {
  const { file, child, record } = await fixture(t)
  await saveProcessRecord(file, child.pid, process.execPath)
  const stale = { ...(await record()), stamp: 'wrong-start-time' }
  for (const value of [stale, child.pid, { ...stale, executable: unrelated }]) {
    await writeFile(file, JSON.stringify(value))
    await assert.rejects(stopRecordedProcess(file, allowed), /Close /)
    assert.deepEqual(await record(), value)
    assert.equal(process.kill(child.pid, 0), true)
  }
})

test('a disallowed process survives even when its stamp matches', async (t) => {
  const { file, child } = await fixture(t)
  await assert.rejects(saveProcessRecord(file, child.pid, unrelated), /Cannot verify/)
  assert.equal(existsSync(file), false)
  await saveProcessRecord(file, child.pid, process.execPath)
  await stopRecordedProcess(file, [unrelated])
  assert.equal(existsSync(file), false)
  assert.equal(process.kill(child.pid, 0), true)
})

test('absent, exited and damaged records do not prevent recovery', async (t) => {
  const { file, child, exited } = await fixture(t)
  await saveProcessRecord(file, child.pid, process.execPath)
  child.kill('SIGKILL')
  await exited
  await stopRecordedProcess(file, allowed)
  assert.equal(existsSync(file), false)
  for (const data of ['', '{', '12x', 'null', '0', '-1', String(process.pid)]) {
    await writeFile(file, data)
    await stopRecordedProcess(file, allowed)
    assert.equal(existsSync(file), false)
  }
})

test('stopOrphanedCoreProcess is a no-op on non-Windows and safely ignores empty endpoints', async () => {
  if (process.platform !== 'win32') {
    const count = await stopOrphanedCoreProcess({
      endpoint: '/tmp/mihomo-party.sock',
      allowedPaths: allowed
    })
    assert.equal(count, 0)
  }
  assert.equal(
    await stopOrphanedCoreProcess({
      endpoint: '',
      allowedPaths: allowed
    }),
    0
  )
})
