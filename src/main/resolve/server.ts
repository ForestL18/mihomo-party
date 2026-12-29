import { getAppConfig, getControledMihomoConfig } from '../config'
import { Worker } from 'worker_threads'
import { once } from 'node:events'
import { pipeToLog } from '../utils/log-stream'
import { mihomoWorkDir, resourcesFilesDir, subStoreDir, substoreLogPath } from '../utils/dirs'
import subStoreIcon from '../../../resources/subStoreIcon.png?asset'
import { existsSync, mkdirSync } from 'fs'
import { writeFile, rm, cp, mkdtemp } from 'fs/promises'
import http from 'http'
import net from 'net'
import os from 'os'
import path from 'path'
import { nativeImage } from 'electron'
import express from 'express'
import axios from 'axios'
import AdmZip from 'adm-zip'
import { promisify } from 'util'
import { execFile } from 'child_process'
import { platform } from 'os'
import { is } from '@electron-toolkit/utils'

export let pacPort = 0
export let subStorePort = 0
export let subStoreFrontendPort = 0
let subStoreFrontendServer: http.Server | undefined
let subStoreBackendWorker: Worker | undefined
let backendPending = Promise.resolve()
let frontendPending = Promise.resolve()
let activeSubStoreDownload: Promise<void> | undefined

function queueBackend<T>(action: () => Promise<T>): Promise<T> {
  const result = backendPending.then(action)
  backendPending = result.then(
    () => {},
    () => {}
  )
  return result
}

function queueFrontend<T>(action: () => Promise<T>): Promise<T> {
  const result = frontendPending.then(action)
  frontendPending = result.then(
    () => {},
    () => {}
  )
  return result
}

// Concurrent page loads, settings changes and scheduled profile refreshes share one queue.
export function ensureBackendPort(): Promise<number> {
  return queueBackend(async () => {
    const { useSubStore = true, useCustomSubStore } = await getAppConfig()
    if (!useSubStore || useCustomSubStore) return 0
    if (!subStoreBackendWorker) {
      await startSubStoreBackendInternal()
    }
    return subStoreBackendWorker ? subStorePort : 0
  })
}

export function ensureFrontendPort(): Promise<number> {
  return queueFrontend(async () => {
    const { useSubStore = true } = await getAppConfig()
    if (!useSubStore) return 0
    if (!subStoreFrontendServer?.listening) {
      await startSubStoreFrontendInternal()
    }
    return subStoreFrontendServer?.listening ? subStoreFrontendPort : 0
  })
}

async function waitForBackend(worker: Worker, port: number): Promise<void> {
  const timeout = Date.now() + 15000
  while (worker === subStoreBackendWorker && Date.now() < timeout) {
    const listening = await new Promise<boolean>((resolve) => {
      const socket = net.connect(port, '127.0.0.1')
      socket.once('connect', () => {
        socket.destroy()
        resolve(true)
      })
      socket.once('error', () => resolve(false))
    })
    if (listening) return
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  if (worker === subStoreBackendWorker) await stopSubStoreBackendInternal()
  throw new Error('Sub-Store backend did not start')
}

const defaultPacScript = `
function FindProxyForURL(url, host) {
  return "PROXY 127.0.0.1:%mixed-port%; SOCKS5 127.0.0.1:%mixed-port%; DIRECT;";
}
`

async function listenAvailable(server: net.Server, port: number, host: string): Promise<number> {
  for (;;) {
    try {
      server.listen(port, host)
      await once(server, 'listening')
      return (server.address() as net.AddressInfo).port
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException
      if (code === 'EADDRINUSE' && port > 0 && port < 65535) port++
      // Windows can reserve whole port ranges. Let the OS pick a free port once.
      else if (code === 'EACCES' && port > 0) port = 0
      else throw error
    }
  }
}

export async function findAvailablePort(startPort: number, host = '127.0.0.1'): Promise<number> {
  const server = net.createServer()
  const port = await listenAvailable(server, startPort, host)
  await new Promise<void>((resolve) => server.close(() => resolve()))
  return port
}

let pacServer: http.Server | undefined
let pacPending = Promise.resolve()

// Serialize start/stop so a late DNS lookup cannot leave an orphan PAC listener.
function setPacServer(enabled: boolean, sysProxySnapshot?: ISysProxyConfig): Promise<void> {
  const update = pacPending.then(() => configurePacServer(enabled, sysProxySnapshot))
  pacPending = update.catch(() => {})
  return update
}

export function startPacServer(sysProxySnapshot?: ISysProxyConfig): Promise<void> {
  return setPacServer(true, sysProxySnapshot)
}

export function stopPacServer(): Promise<void> {
  return setPacServer(false)
}

async function configurePacServer(
  enabled: boolean,
  sysProxySnapshot?: ISysProxyConfig
): Promise<void> {
  const prev = pacServer
  pacServer = undefined
  pacPort = 0
  if (prev?.listening) {
    const closed = new Promise<void>((resolve) => prev.close(() => resolve()))
    prev.closeAllConnections?.()
    await closed
  } else {
    prev?.close()
  }
  if (!enabled) return
  const sysProxy = sysProxySnapshot ?? (await getAppConfig()).sysProxy
  const { mode = 'manual', host: cHost, pacScript } = sysProxy
  if (mode !== 'auto') {
    return
  }
  const host = cHost || '127.0.0.1'
  let script = pacScript || defaultPacScript
  const { 'mixed-port': port = 7890 } = await getControledMihomoConfig()
  script = script.replaceAll('%mixed-port%', port.toString())
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/x-ns-proxy-autoconfig' })
    res.end(script)
  })
  pacPort = await listenAvailable(server, 10000, host)
  pacServer = server
}

export function startSubStoreFrontendServer(): Promise<void> {
  return queueFrontend(startSubStoreFrontendInternal)
}

async function startSubStoreFrontendInternal(): Promise<void> {
  const { useSubStore = true, subStoreHost = '127.0.0.1' } = await getAppConfig()
  if (!useSubStore) return
  await stopSubStoreFrontendInternal()
  const app = express()
  app.use(express.static(path.join(resourcesFilesDir(), 'sub-store-frontend')))
  const server = http.createServer(app)
  try {
    subStoreFrontendPort = await listenAvailable(server, 14122, subStoreHost)
  } catch (error) {
    server.close()
    subStoreFrontendPort = 0
    throw error
  }
  subStoreFrontendServer = server
}

export function stopSubStoreFrontendServer(): Promise<void> {
  return queueFrontend(stopSubStoreFrontendInternal)
}

async function stopSubStoreFrontendInternal(): Promise<void> {
  const server = subStoreFrontendServer
  subStoreFrontendServer = undefined
  subStoreFrontendPort = 0
  if (server?.listening) {
    const closed = new Promise<void>((resolve) => server.close(() => resolve()))
    server.closeAllConnections?.()
    await closed
  }
}

export function startSubStoreBackendServer(): Promise<void> {
  return queueBackend(startSubStoreBackendInternal)
}

async function startSubStoreBackendInternal(): Promise<void> {
  const {
    useSubStore = true,
    useCustomSubStore = false,
    useProxyInSubStore = false,
    subStoreHost = '127.0.0.1',
    subStoreBackendSyncCron = '',
    subStoreBackendDownloadCron = '',
    subStoreBackendUploadCron = ''
  } = await getAppConfig()
  const { 'mixed-port': port = 7890 } = await getControledMihomoConfig()
  if (!useSubStore || useCustomSubStore) {
    await stopSubStoreBackendInternal()
    return
  }
  await stopSubStoreBackendInternal()
  const icon = nativeImage.createFromPath(subStoreIcon)
  let nextPort = 38324
  let lastError: unknown
  for (let attempt = 0; attempt < 3; attempt++) {
    subStorePort = await findAvailablePort(nextPort, subStoreHost)
    nextPort = subStorePort + 1
    const env = {
      SUB_STORE_BACKEND_API_PORT: subStorePort.toString(),
      SUB_STORE_BACKEND_API_HOST: subStoreHost,
      SUB_STORE_DATA_BASE_PATH: subStoreDir(),
      SUB_STORE_BACKEND_CUSTOM_ICON: icon.toDataURL(),
      SUB_STORE_BACKEND_CUSTOM_NAME: 'Mihomo Party',
      SUB_STORE_BACKEND_SYNC_CRON: subStoreBackendSyncCron,
      SUB_STORE_BACKEND_DOWNLOAD_CRON: subStoreBackendDownloadCron,
      SUB_STORE_BACKEND_UPLOAD_CRON: subStoreBackendUploadCron,
      SUB_STORE_MMDB_COUNTRY_PATH: path.join(mihomoWorkDir(), 'country.mmdb'),
      SUB_STORE_MMDB_ASN_PATH: path.join(mihomoWorkDir(), 'ASN.mmdb')
    }
    subStoreBackendWorker = new Worker(path.join(resourcesFilesDir(), 'sub-store.bundle.js'), {
      // Node would otherwise also pipe both worker streams to the host's stdio.
      stdout: true,
      stderr: true,
      env: useProxyInSubStore
        ? {
            ...env,
            HTTP_PROXY: `http://127.0.0.1:${port}`,
            HTTPS_PROXY: `http://127.0.0.1:${port}`,
            ALL_PROXY: `http://127.0.0.1:${port}`
          }
        : env
    })
    const worker = subStoreBackendWorker
    const log = substoreLogPath()
    pipeToLog(worker.stdout, log)
    pipeToLog(worker.stderr, log)
    worker.once('error', (error) => {
      void writeFile(log, `Sub-Store worker failed: ${error.message}\n`, { flag: 'a' }).catch(
        () => {}
      )
    })
    worker.once('exit', () => {
      if (subStoreBackendWorker === worker) {
        subStoreBackendWorker = undefined
        subStorePort = 0
      }
    })
    try {
      await waitForBackend(worker, subStorePort)
      return
    } catch (error) {
      lastError = error
      await stopSubStoreBackendInternal()
    }
  }
  throw lastError
}

export function stopSubStoreBackendServer(): Promise<void> {
  return queueBackend(stopSubStoreBackendInternal)
}

async function stopSubStoreBackendInternal(): Promise<void> {
  const worker = subStoreBackendWorker
  subStoreBackendWorker = undefined
  subStorePort = 0
  if (worker) {
    await worker.terminate()
  }
}

export function restartSubStoreBackendIfRunning(): Promise<void> {
  return queueBackend(async () => {
    if (!subStoreBackendWorker) return
    await startSubStoreBackendInternal()
  })
}

function assertSafeZipEntries(zip: AdmZip, destRoot: string): void {
  const resolvedRoot = path.resolve(destRoot)
  for (const entry of zip.getEntries()) {
    const resolvedTarget = path.resolve(resolvedRoot, entry.entryName)
    if (resolvedTarget !== resolvedRoot && !resolvedTarget.startsWith(resolvedRoot + path.sep)) {
      throw new Error(`Unsafe Sub-Store archive entry path: ${entry.entryName}`)
    }
  }
}

async function fetchSubStoreBuffer(url: string, mixedPort: number): Promise<ArrayBuffer> {
  if (mixedPort > 0) {
    try {
      const res = await axios.get<ArrayBuffer>(url, {
        responseType: 'arraybuffer',
        timeout: 60_000,
        headers: { 'Content-Type': 'application/octet-stream' },
        proxy: {
          protocol: 'http',
          host: '127.0.0.1',
          port: mixedPort
        }
      })
      return res.data
    } catch {
      // Fall back to direct connection when local proxy is unavailable.
    }
  }
  const res = await axios.get<ArrayBuffer>(url, {
    responseType: 'arraybuffer',
    timeout: 60_000,
    headers: { 'Content-Type': 'application/octet-stream' },
    proxy: false
  })
  return res.data
}

export function downloadSubStore(): Promise<void> {
  if (activeSubStoreDownload) return activeSubStoreDownload
  const run = downloadSubStoreInternal().finally(() => {
    if (activeSubStoreDownload === run) activeSubStoreDownload = undefined
  })
  activeSubStoreDownload = run
  return run
}

async function downloadSubStoreInternal(): Promise<void> {
  const { 'mixed-port': mixedPort = 7890 } = await getControledMihomoConfig()
  const frontendDir = path.join(resourcesFilesDir(), 'sub-store-frontend')
  const backendPath = path.join(resourcesFilesDir(), 'sub-store.bundle.js')
  const tempDir = await mkdtemp(path.join(os.tmpdir(), 'mihomo-party-substore-'))
  const execFilePromise = promisify(execFile)

  try {
    // 下载后端文件
    const tempBackendPath = path.join(tempDir, 'sub-store.bundle.js')
    const backendData = await fetchSubStoreBuffer(
      'https://github.com/sub-store-org/Sub-Store/releases/latest/download/sub-store.bundle.js',
      mixedPort
    )
    await writeFile(tempBackendPath, Buffer.from(backendData))
    // 下载前端文件
    const tempFrontendDir = path.join(tempDir, 'dist')
    const frontendData = await fetchSubStoreBuffer(
      'https://github.com/sub-store-org/Sub-Store-Front-End/releases/latest/download/dist.zip',
      mixedPort
    )
    // 先校验并解压到独立临时目录
    const zip = new AdmZip(Buffer.from(frontendData))
    assertSafeZipEntries(zip, tempDir)
    zip.extractAllTo(tempDir, true)

    // Serialize file swap with both backend and frontend lifecycle queues so
    // no worker or static server reads half-replaced files.
    await queueBackend(() =>
      queueFrontend(async () => {
        const wasBackendRunning = Boolean(subStoreBackendWorker)
        const wasFrontendRunning = Boolean(subStoreFrontendServer?.listening)
        await stopSubStoreBackendInternal()
        await stopSubStoreFrontendInternal()
        try {
          if (platform() === 'linux' && !is.dev) {
            const bashCmd = [
              'set -eu',
              'tmp_be="$2.new.$$"',
              'tmp_fe="$3.new.$$"',
              'old_fe="$3.old.$$"',
              'trap \'rm -f "$tmp_be"; rm -rf "$tmp_fe"\' EXIT',
              'cp "$1" "$tmp_be"',
              'mv -f "$tmp_be" "$2"',
              'mkdir -p "$tmp_fe"',
              'cp -r "$4"/. "$tmp_fe/"',
              'if [ -e "$3" ]; then mv "$3" "$old_fe"; fi',
              'if ! mv "$tmp_fe" "$3"; then if [ -e "$old_fe" ]; then mv "$old_fe" "$3"; fi; exit 1; fi',
              'rm -rf "$old_fe"'
            ].join('\n')
            await execFilePromise('pkexec', [
              'bash',
              '-c',
              bashCmd,
              '_',
              tempBackendPath,
              backendPath,
              frontendDir,
              tempFrontendDir
            ])
          } else {
            await cp(tempBackendPath, backendPath)
            if (existsSync(frontendDir)) {
              await rm(frontendDir, { recursive: true, force: true })
            }
            mkdirSync(frontendDir, { recursive: true })
            await cp(tempFrontendDir, frontendDir, { recursive: true })
          }
        } catch (swapError) {
          if (wasBackendRunning) {
            await startSubStoreBackendInternal().catch(() => {})
          }
          if (wasFrontendRunning) {
            await startSubStoreFrontendInternal().catch(() => {})
          }
          throw swapError
        }
      })
    )
  } catch (error) {
    console.error('substore.downloadFailed:', error)
    throw error
  } finally {
    await rm(tempDir, { recursive: true, force: true }).catch(() => {})
  }
}
