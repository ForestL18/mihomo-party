import type { ChildProcess } from 'node:child_process'
import { createConnection } from 'node:net'

export class TunPermissionError extends Error {}
export class ControllerBusyError extends Error {}

// A stale Unix socket may exist without a listener. Only a refused or missing
// endpoint proves that it is safe to start a new controller on the same path.
export function assertControllerFree(endpoint: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(endpoint)
    socket.once('connect', () => {
      socket.destroy()
      reject(new ControllerBusyError('Mihomo controller already in use'))
    })
    socket.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT' || error.code === 'ECONNREFUSED') resolve()
      else reject(error)
    })
    socket.setTimeout(1500, () => socket.destroy(new Error('Controller check timed out')))
  })
}

export function running(proc: ChildProcess): boolean {
  return !!proc.pid && proc.exitCode === null && proc.signalCode === null
}

// Controller availability, not a particular log level or stdout chunk boundary,
// determines readiness. Keep a bounded tail for the two actionable diagnostics.
export function waitForController(
  proc: ChildProcess,
  probe: () => Promise<unknown>,
  timeout = 30_000
): Promise<void> {
  return new Promise((resolve, reject) => {
    const stdout = diagnosticReader()
    const stderr = diagnosticReader()
    let done = false
    let retry: NodeJS.Timeout | undefined
    const deadline = setTimeout(() => finish(new Error('Mihomo controller timed out')), timeout)
    function finish(error?: Error): void {
      if (done) return
      done = true
      clearTimeout(deadline)
      clearTimeout(retry)
      proc.off('error', finish)
      proc.off('exit', onExit)
      proc.stdout?.off('data', stdout)
      proc.stderr?.off('data', stderr)
      if (error) reject(error)
      else resolve()
    }
    function onExit(): void {
      finish(new Error('Mihomo exited during startup'))
    }
    function diagnosticReader(): (data: Buffer) => void {
      // The other stream may log in the middle of a split error message.
      let tail = ''
      return (data) => {
        const text = tail + data.toString()
        if (text.includes('configure tun interface: operation not permitted'))
          finish(new TunPermissionError())
        else if (/External controller (unix|pipe) listen error/.test(text))
          finish(new ControllerBusyError())
        tail = text.slice(-128)
      }
    }
    async function check(): Promise<void> {
      try {
        await probe()
        if (running(proc)) finish()
        else onExit()
      } catch {
        if (!done) retry = setTimeout(check, 150)
      }
    }
    proc.once('error', finish)
    proc.once('exit', onExit)
    proc.stdout?.on('data', stdout)
    proc.stderr?.on('data', stderr)
    if (!running(proc)) onExit()
    else void check()
  })
}
