import { execFile, spawn } from 'node:child_process'
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { once } from 'node:events'
import { createConnection } from 'node:net'
import type { Readable } from 'node:stream'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'

const run = promisify(execFile)
const version = 1
const randomId = (): string => randomBytes(16).toString('hex')
const frame = (data: object): string => JSON.stringify(data) + '\n'

export interface CoreIdentity {
  pid: number
  stamp: string
}
export interface Session {
  appId: string
  sessionId: string
  helperPid: number
  core: CoreIdentity
}

interface Tray {
  hidden: boolean
  tooltip: string
  menu: { id: string; label: string; args: string[] }[]
  doubleClick: string
  onCoreExit: string
}

function validPid(pid: number): boolean {
  return Number.isSafeInteger(pid) && pid > 0 && pid <= 0xffffffff
}

export function validateSession(s: Session, appId: string): void {
  if (
    s?.appId !== appId ||
    !/^[A-Za-z0-9._-]{1,64}$/.test(appId) ||
    typeof s.sessionId !== 'string' ||
    !/^[0-9a-f]{32}$/.test(s.sessionId) ||
    !validPid(s.helperPid) ||
    !validPid(s.core?.pid) ||
    typeof s.core.stamp !== 'string' ||
    !/^[0-9a-f]{16}$/.test(s.core.stamp)
  )
    throw new Error('Invalid native tray session')
}

export async function inspectCore(helper: string, pid: number): Promise<CoreIdentity> {
  if (!validPid(pid)) throw new Error('Invalid core PID')
  const { stdout } = await run(helper, ['inspect', String(pid)], {
    windowsHide: true,
    timeout: 5000
  })
  const stamp = stdout.trim()
  if (!/^[0-9a-f]{16}$/.test(stamp)) throw new Error('Invalid process creation time')
  return { pid, stamp }
}

export async function stopCoreProcess(helper: string, { pid, stamp }: CoreIdentity): Promise<void> {
  await run(helper, ['stop-core', String(pid), stamp], { windowsHide: true, timeout: 7000 })
}

// Read bounded JSON lines across arbitrary stream chunk boundaries. Never log
// a malformed message: stdout carries the session secret.
function reader(stream: Readable): () => Promise<Record<string, unknown>> {
  stream.setEncoding('utf8')
  const chunks = stream[Symbol.asyncIterator]()
  let buffer = ''
  return async () => {
    while (!buffer.includes('\n')) {
      const chunk = await chunks.next()
      if (chunk.done) throw new Error('Helper connection closed')
      buffer += chunk.value
      if (buffer.length > 8192) throw new Error('Oversized helper frame')
    }
    const end = buffer.indexOf('\n')
    const line = buffer.slice(0, end)
    buffer = buffer.slice(end + 1)
    try {
      return JSON.parse(line)
    } catch {
      throw new Error('Invalid helper frame')
    }
  }
}

function verify(reply: Record<string, unknown>, session: Session, type: string): void {
  const core = reply?.core as CoreIdentity | undefined
  if (
    reply?.version !== version ||
    reply.type !== type ||
    reply.appId !== session.appId ||
    reply.helperPid !== session.helperPid ||
    core?.pid !== session.core.pid ||
    core.stamp !== session.core.stamp
  )
    throw new Error('Unexpected native tray response')
}

type Command = 'status' | 'release'

async function exchange(session: Session, type: Command): Promise<void> {
  const pipe = createConnection('\\\\.\\pipe\\mihomo-helper-v1-' + session.appId)
  const timeout = setTimeout(() => pipe.destroy(new Error('Native tray control timeout')), 3000)
  const mac = (text: string): Buffer =>
    createHmac('sha256', session.sessionId).update(text).digest()
  try {
    await once(pipe, 'connect')
    const read = reader(pipe)
    const greeting = await read()
    const challenge = greeting.challenge
    if (
      greeting.version !== version ||
      typeof challenge !== 'string' ||
      !/^[a-f0-9]{32}$/.test(challenge)
    )
      throw new Error('Invalid native tray challenge')
    const nonce = randomId()
    const proof = mac(`v1:req:${challenge}:${nonce}:${type}`).toString('hex')
    pipe.write(frame({ version, type, nonce, proof }))
    const response = await read()
    const data = response.data
    if (
      typeof data !== 'string' ||
      typeof response.proof !== 'string' ||
      !/^[a-f0-9]{64}$/.test(response.proof) ||
      !timingSafeEqual(
        mac(`v1:res:${challenge}:${nonce}:${data}`),
        Buffer.from(response.proof, 'hex')
      )
    )
      throw new Error('Native tray authentication failed')
    const reply = JSON.parse(data)
    verify(reply, session, type === 'status' ? 'active' : 'released')
  } finally {
    clearTimeout(timeout)
    pipe.destroy()
  }
}

export async function control(session: Session, type: Command): Promise<void> {
  // One request per connection. The previous caller may still be disconnecting.
  for (let attempt = 0; ; attempt++) {
    try {
      return await exchange(session, type)
    } catch (error) {
      if (attempt >= 2) throw error
      await delay(100 * (attempt + 1))
    }
  }
}

// After COMMIT a still-running helper may already own the tray. Callers must
// retain its credentials until release or a confirmed exit.
export class HandoffUncertainError extends Error {}

export async function handoff(
  helper: string,
  core: CoreIdentity,
  appId: string,
  tray: Tray,
  persist: (session: Session, signal: AbortSignal) => Promise<void>
): Promise<void> {
  const sessionId = randomId()
  const child = spawn(helper, ['serve'], {
    detached: true,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'ignore']
  })
  const session = { core, appId, sessionId, helperPid: child.pid! }
  const read = reader(child.stdout)
  const save = new AbortController()
  let committed = false
  let timer: NodeJS.Timeout | undefined
  let saveTimer: NodeJS.Timeout | undefined
  const failure = new Promise<never>((_, reject) => {
    child.once('error', reject)
    child.stdin.on('error', reject)
    child.once('exit', (code) => reject(new Error(`Native tray exited (${code})`)))
    timer = setTimeout(() => reject(new Error('Native tray handshake timeout')), 8000)
  })
  async function expect(type: string): Promise<void> {
    const message = await Promise.race([read(), failure])
    verify(message, session, type)
    if (message.sessionId !== sessionId) throw new Error('Native tray session mismatch')
  }
  try {
    child.stdin.write(frame({ version, type: 'hello', sessionId, appId, core, tray }))
    await expect('ready')
    // Helper allows five seconds from READY to COMMIT. Leave time for the
    // commit write, and keep observing the total deadline and early exits.
    const saveTimeout = new Promise<never>((_, reject) => {
      saveTimer = setTimeout(() => reject(new Error('Native tray session save timeout')), 4000)
    })
    await Promise.race([persist(session, save.signal), failure, saveTimeout])
    clearTimeout(saveTimer)
    committed = true
    child.stdin.end(frame({ version, type: 'commit', sessionId }))
    await expect('active')
  } catch (error) {
    if (!committed) {
      // A delayed encrypt/write must never publish a stale session after a retry.
      save.abort(error)
    } else {
      // COMMIT may have succeeded even if the final stdout frame was lost.
      try {
        await control(session, 'status')
        return
      } catch {
        // Roll back only the helper we spawned. Electron still owns the core.
      }
    }
    child.stdin.destroy()
    try {
      if (child.kill('SIGKILL')) {
        await once(child, 'exit', { signal: AbortSignal.timeout(1000) })
      }
    } catch {
      // A failed kill or timed-out wait is not evidence that the helper exited.
    }
    if (committed && child.exitCode === null && child.signalCode === null)
      throw new HandoffUncertainError('Cannot confirm native tray shutdown')
    throw error
  } finally {
    clearTimeout(timer)
    clearTimeout(saveTimer)
    child.stdin.destroy()
    child.stdout.destroy()
    child.unref()
  }
}
