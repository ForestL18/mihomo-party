import assert from 'node:assert/strict'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough, Readable } from 'node:stream'
import { test } from 'node:test'
import { pipeToLog } from '../src/main/utils/log-stream.ts'

test('logging appends without taking ownership of other data listeners', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'party-logs-'))
  t.after(() => rm(dir, { force: true, recursive: true, maxRetries: 5 }))
  const file = join(dir, 'core.log')
  await writeFile(file, 'old\n')
  const source = new PassThrough()
  let seen = ''
  pipeToLog(source, file)
  source.on('data', (chunk) => (seen += chunk))
  source.end('new\n')
  await t.waitFor(async () => assert.equal(await readFile(file, 'utf8'), 'old\nnew\n'))
  assert.equal(seen, 'new\n')
})

for (const [name, path] of [
  ['open failure', tmpdir()],
  ['full disk', '/dev/full']
]) {
  test(
    `a ${name} drains output past the stream high water mark`,
    { timeout: 5000, skip: !existsSync(path) },
    async () => {
      const chunk = Buffer.alloc(128 * 1024)
      const source = Readable.from(Array(32).fill(chunk), { objectMode: false })
      pipeToLog(source, path)
      await once(source, 'end')
    }
  )
}
