import { ChildProcess, spawn } from 'child_process'
import { once } from 'node:events'
import { getAppConfig } from '../config'
import { dataDir, resourcesFilesDir } from '../utils/dirs'
import { saveProcessRecord, stopRecordedProcess } from '../utils/process-record'
import path from 'path'

let child: ChildProcess | undefined
let pending = Promise.resolve()

// A settings change can overlap the transition to light mode.
export function startMonitor(detached = false): Promise<void> {
  const result = pending.then(() => replaceMonitor(detached))
  pending = result.catch(() => {})
  return result
}

async function replaceMonitor(detached: boolean): Promise<void> {
  if (process.platform !== 'win32') return
  const file = path.join(dataDir(), 'monitor.pid')
  const exe = path.join(resourcesFilesDir(), 'TrafficMonitor/TrafficMonitor.exe')
  await stopRecordedProcess(file, [exe])
  if (child?.pid && child.exitCode === null && child.signalCode === null) {
    child.kill('SIGINT')
    await once(child, 'exit', { signal: AbortSignal.timeout(5000) })
  }

  const { showTraffic = false } = await getAppConfig()
  if (!showTraffic) return
  const monitor = spawn(exe, [], { cwd: path.dirname(exe), detached, stdio: 'ignore' })
  child = monitor
  monitor.once('close', () => {
    if (child === monitor) child = undefined
  })
  await once(monitor, 'spawn')
  if (detached && monitor.pid) {
    try {
      await saveProcessRecord(file, monitor.pid, exe)
      monitor.unref()
    } catch (error) {
      monitor.kill('SIGINT')
      throw error
    }
  }
}
