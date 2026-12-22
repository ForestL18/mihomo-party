import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFile, readlink, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { basename, isAbsolute, join, relative } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { promisify } from 'node:util'

const run = promisify(execFile)
interface Identity {
  executable: string
  stamp: string
}

function validPid(pid: number): boolean {
  return Number.isSafeInteger(pid) && pid > 1 && pid <= 0x7fffffff && pid !== process.pid
}

// Hold the Windows process handle across inspection, termination and wait.
// Pass all variable values as data, never as part of the PowerShell program.
const windowsProcess = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
try {
  $p = [Diagnostics.Process]::GetProcessById([int]$env:PARTY_PROCESS_ID)
} catch [ArgumentException] { exit 0 }
# A stale PID may have been reused by a protected system process. Reject
# unrelated names before requesting any access to the process itself.
try {
  if ((ConvertFrom-Json $env:PARTY_PROCESS_NAMES) -notcontains $p.ProcessName) { exit 0 }
  $null = $p.Handle
  if ($p.HasExited) { exit 0 }
  $exe = $p.MainModule.FileName
  $stamp = $p.StartTime.ToFileTimeUtc().ToString()
} catch {
  try { if ($p.HasExited) { exit 0 } } catch { exit 0 }
  throw
}
if (!$exe) { throw 'Cannot identify process' }
if ($stamp -ceq $env:PARTY_PROCESS_STAMP -and
    [string]::Equals($exe, $env:PARTY_PROCESS_PATH, [StringComparison]::OrdinalIgnoreCase)) {
  try {
    $p.Kill()
  } catch {
    try { if ($p.HasExited) { exit 0 } } catch { exit 0 }
    throw
  }
  if (!$p.WaitForExit(4000)) { throw 'Process did not exit' }
} else {
  @{ executable = $exe; stamp = $stamp } | ConvertTo-Json -Compress
}
`

async function inspectUnix(pid: number): Promise<Identity | undefined> {
  if (process.platform === 'linux') {
    const dir = `/proc/${pid}`
    try {
      const [executable, stat, boot] = await Promise.all([
        readlink(join(dir, 'exe')),
        readFile(join(dir, 'stat'), 'utf8'),
        readFile('/proc/sys/kernel/random/boot_id', 'utf8')
      ])
      // Field 2 (comm) can contain whitespace and closing parentheses.
      const ticks = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]
      if (!/^\d+$/.test(ticks)) throw new Error('Cannot read process start time')
      return { executable, stamp: boot.trim() + ':' + ticks }
    } catch (error) {
      if (['ENOENT', 'ESRCH'].includes((error as NodeJS.ErrnoException).code ?? '')) return
      throw error
    }
  }
  const { stdout } = await run('/bin/ps', ['-ww', '-p', String(pid), '-o', 'lstart=,comm='], {
    env: { ...process.env, LC_ALL: 'C' },
    timeout: 2000
  }).catch((error) => {
    if (error.code === 1 && !error.stderr) return { stdout: '' }
    throw error
  })
  if (!stdout.trim()) return
  const match = stdout.trim().match(/^(.+?\d{2}:\d{2}:\d{2}\s+\d{4})\s+(\/.+)$/)
  if (!match) throw new Error('Cannot identify process')
  return { executable: match[2], stamp: match[1] }
}

async function inspectOrStop(
  pid: number,
  allowed: string[],
  stop?: Identity
): Promise<Identity | undefined> {
  if (process.platform === 'win32') {
    const shell = join(
      process.env.SystemRoot || 'C:\\Windows',
      'System32/WindowsPowerShell/v1.0/powershell.exe'
    )
    const { stdout } = await run(
      shell,
      ['-NoProfile', '-NonInteractive', '-Command', windowsProcess],
      {
        env: {
          ...process.env,
          PARTY_PROCESS_ID: String(pid),
          PARTY_PROCESS_NAMES: JSON.stringify(
            allowed.map((exe) => basename(exe).replace(/\.exe$/i, ''))
          ),
          PARTY_PROCESS_PATH: stop?.executable ?? '',
          PARTY_PROCESS_STAMP: stop?.stamp ?? ''
        },
        windowsHide: true,
        timeout: 7000
      }
    )
    return stdout.trim() ? JSON.parse(stdout) : undefined
  }
  const current = await inspectUnix(pid)
  if (!stop || !current || stop.executable !== current.executable || stop.stamp !== current.stamp)
    return current

  try {
    process.kill(pid, 'SIGINT')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return
    throw error
  }
  const deadline = Date.now() + 4000
  do {
    await sleep(50)
    if ((await inspectUnix(pid))?.stamp !== current.stamp) return
  } while (Date.now() < deadline)
  throw new Error('Process did not exit')
}

export async function saveProcessRecord(
  file: string,
  pid: number,
  executable: string
): Promise<void> {
  if (!validPid(pid)) throw new Error('Invalid process ID')
  const expected = await realpath(executable)
  const current = await inspectOrStop(pid, [expected])
  if (!current || relative(expected, current.executable) !== '')
    throw new Error('Cannot verify detached process')
  const temp = file + '.' + randomUUID()
  try {
    await writeFile(temp, JSON.stringify({ pid, ...current }), { flag: 'wx', mode: 0o600 })
    await rename(temp, file)
  } finally {
    await rm(temp, { force: true })
  }
}

export async function stopRecordedProcess(file: string, allowedPaths: string[]): Promise<void> {
  const text = await readFile(file, 'utf8').catch((error) => {
    if (error.code === 'ENOENT') return
    throw error
  })
  if (text === undefined) return
  let saved
  try {
    saved = JSON.parse(text)
  } catch {
    // A damaged record is not authority to signal any process.
    await rm(file, { force: true })
    return
  }
  const pid = typeof saved === 'number' ? saved : saved?.pid
  if (validPid(pid)) {
    const allowed = await Promise.all(allowedPaths.map((path) => realpath(path).catch(() => path)))
    const matches = (path: string): boolean => allowed.some((exe) => relative(exe, path) === '')
    const verified =
      typeof saved.executable === 'string' &&
      isAbsolute(saved.executable) &&
      matches(saved.executable) &&
      typeof saved.stamp === 'string' &&
      !!saved.stamp
    const current = await inspectOrStop(pid, allowed, verified ? saved : undefined)
    // An old PID-only record or a different process with the same path must
    // neither authorize a kill nor let the caller start a duplicate.
    if (current && matches(current.executable))
      throw new Error(`Close ${current.executable} before restarting Mihomo Party.`)
  }
  await rm(file, { force: true })
}
