import { createWriteStream } from 'node:fs'

export function pipeToLog(source: NodeJS.ReadableStream | null | undefined, file: string): void {
  if (!source) return
  const log = createWriteStream(file, { flags: 'a' })
  log.on('error', () => {
    // A failed disk must not block the child or stop its startup listeners.
    source.unpipe(log)
    source.resume()
  })
  const close = (): void => {
    source.unpipe(log)
    if (!log.writableEnded) log.end()
  }
  source.once('error', close)
  source.once('close', close)
  source.pipe(log)
}
