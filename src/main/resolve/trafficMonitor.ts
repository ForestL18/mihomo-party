import { ChildProcess, spawn } from 'child_process'
import { once } from 'node:events'
import { getAppConfig } from '../config'
import { dataDir, resourcesFilesDir } from '../utils/dirs'
import { saveProcessRecord, stopRecordedProcess } from '../utils/process-record'
import path from 'path'

let child: ChildProcess | undefined
let pending = Promise.resolve()
let monitorClosed = false
let monitorHandedOff = false

// A settings change can overlap the transition to light mode or final shutdown.
export function startMonitor(detached = false): Promise<void> {
  return queueMonitor(detached ? 'detached' : 'attached')
}

export function stopMonitor(final = false): Promise<void> {
  if (final) monitorClosed = true
  return queueMonitor('stop')
}

type MonitorMode = 'detached' | 'attached' | 'stop'

function queueMonitor(mode: MonitorMode): Promise<void> {
  const result = pending.then(() => replaceMonitor(mode))
  pending = result.catch(() => {})
  return result
}

async function replaceMonitor(mode: MonitorMode): Promise<void> {
  if (process.platform !== 'win32') return
  if (mode === 'attached' && (monitorClosed || monitorHandedOff)) return
  if (mode === 'detached' && monitorClosed) return
  const file = path.join(dataDir(), 'monitor.pid')
  const exe = path.join(resourcesFilesDir(), 'TrafficMonitor/TrafficMonitor.exe')
  await stopRecordedProcess(file, [exe])
  if (child?.pid && child.exitCode === null && child.signalCode === null) {
    child.kill('SIGINT')
    await once(child, 'exit', { signal: AbortSignal.timeout(5000) })
  }

  if (mode === 'stop') {
    monitorHandedOff = false
    return
  }
  const detached = mode === 'detached'
  const { showTraffic = false } = await getAppConfig()
  if (!showTraffic || monitorClosed) return
  if (!detached && monitorHandedOff) return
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
      monitorHandedOff = true
    } catch (error) {
      monitor.kill('SIGINT')
      throw error
    }
  }
}
