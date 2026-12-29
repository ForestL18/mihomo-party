import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { chmod, copyFile, mkdir, mkdtemp, rename, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { promisify } from 'node:util'
import { gunzip } from 'node:zlib'
import AdmZip from 'adm-zip'
import axios, { type AxiosRequestConfig } from 'axios'

const execFileAsync = promisify(execFile)
const gunzipAsync = promisify(gunzip)

export type CoreChannel = 'mihomo' | 'mihomo-alpha'

export interface CoreReleaseSpec {
  core: CoreChannel
  versionUrl: string
  checksumsUrl?: string
  assetUrl: (version: string, assetName: string) => string
}

export interface StagedCoreBinary {
  core: CoreChannel
  version: string
  tempDir: string
  binaryPath: string
}

export interface CoreBackup {
  corePath: string
  backupPath?: string
  usedElevation: boolean
  backupNeedsElevation?: boolean
}

export interface PrepareCoreUpgradeOptions {
  core: CoreChannel
  corePath: string
  currentVersion?: string
  mixedPort?: number
  httpPort?: number
  authentication?: string[]
  tempParentDir?: string
  useProxy?: boolean
  signal?: AbortSignal
  platform?: NodeJS.Platform
  arch?: string
}

const CORE_BINARY_MAP: Record<string, string> = {
  'win32-x64': 'mihomo-windows-amd64-v3',
  'win32-ia32': 'mihomo-windows-386',
  'win32-arm64': 'mihomo-windows-arm64',
  'darwin-x64': 'mihomo-darwin-amd64-v3',
  'darwin-arm64': 'mihomo-darwin-arm64',
  'linux-x64': 'mihomo-linux-amd64-v3',
  'linux-arm64': 'mihomo-linux-arm64'
}

const RELEASE_SPECS: Record<CoreChannel, CoreReleaseSpec> = {
  mihomo: {
    core: 'mihomo',
    versionUrl: 'https://github.com/MetaCubeX/mihomo/releases/latest/download/version.txt',
    assetUrl: (version, assetName) =>
      `https://github.com/MetaCubeX/mihomo/releases/download/${version}/${assetName}`
  },
  'mihomo-alpha': {
    core: 'mihomo-alpha',
    versionUrl: 'https://github.com/ForestL18/mihomo/releases/download/Prerelease-beta/version.txt',
    checksumsUrl:
      'https://github.com/ForestL18/mihomo/releases/download/Prerelease-beta/checksums.txt',
    assetUrl: (_version, assetName) =>
      `https://github.com/ForestL18/mihomo/releases/download/Prerelease-beta/${assetName}`
  }
}

export function resolveCoreBinaryBase(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch
): string {
  const base = CORE_BINARY_MAP[`${platform}-${arch}`]
  if (!base) {
    throw new Error(`Unsupported platform for core upgrade: ${platform}-${arch}`)
  }
  return base
}

export function parseChecksum(checksumsText: string, assetName: string): string | undefined {
  for (const rawLine of checksumsText.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    const match = line.match(/^([a-fA-F0-9]{64})\s+\*?(.+)$/)
    if (!match) continue
    const [, hash, file] = match
    if (path.posix.basename(file.trim().replaceAll('\\', '/')) === assetName) {
      return hash.toLowerCase()
    }
  }
  return undefined
}

export function parseCoreVersionOutput(stdout: string): string | undefined {
  const match = stdout.match(
    /(?:^|\s)((?:v\d+\.\d+\.\d+[A-Za-z0-9._-]*|(?:alpha|beta)-[A-Za-z0-9._-]+))/
  )
  return match?.[1]
}

function parseProxyAuth(
  authentication?: string[]
): { username: string; password: string } | undefined {
  if (!Array.isArray(authentication)) return undefined
  for (const entry of authentication) {
    if (typeof entry !== 'string') continue
    const idx = entry.indexOf(':')
    if (idx > 0) {
      return { username: entry.slice(0, idx), password: entry.slice(idx + 1) }
    }
  }
  return undefined
}

async function fetchWithFallback<T>(
  url: string,
  config: AxiosRequestConfig,
  proxyPorts: number[],
  useProxy: boolean,
  signal?: AbortSignal,
  proxyAuth?: { username: string; password: string }
): Promise<T> {
  if (useProxy) {
    for (const port of proxyPorts) {
      try {
        const res = await axios.get<T>(url, {
          ...config,
          signal,
          proxy: {
            protocol: 'http',
            host: '127.0.0.1',
            port,
            ...(proxyAuth ? { auth: proxyAuth } : {})
          }
        })
        return res.data
      } catch (error) {
        if (signal?.aborted) throw error
      }
    }
  }
  const res = await axios.get<T>(url, {
    ...config,
    signal,
    proxy: false
  })
  return res.data
}

export async function getInstalledCoreVersion(
  corePath: string,
  apiVersion?: string
): Promise<string | undefined> {
  if (apiVersion?.trim()) return apiVersion.trim()
  if (!existsSync(corePath)) return undefined
  try {
    const { stdout } = await execFileAsync(corePath, ['-v'], {
      timeout: 10_000,
      windowsHide: true
    })
    return parseCoreVersionOutput(stdout)
  } catch {
    return undefined
  }
}

function extractZipBinary(archiveBuffer: Buffer, expectedExeName: string): Buffer {
  const zip = new AdmZip(archiveBuffer)
  const entries = zip.getEntries().filter((entry) => !entry.isDirectory)
  const exact = entries.find(
    (entry) => path.posix.basename(entry.entryName.replaceAll('\\', '/')) === expectedExeName
  )
  if (exact) return exact.getData()
  const exeEntries = entries.filter((entry) => entry.entryName.toLowerCase().endsWith('.exe'))
  if (exeEntries.length === 1) return exeEntries[0].getData()
  throw new Error(`Expected binary ${expectedExeName} not found in archive`)
}

export async function prepareCoreUpgrade(
  options: PrepareCoreUpgradeOptions
): Promise<StagedCoreBinary> {
  const {
    core,
    corePath,
    currentVersion,
    mixedPort = 7890,
    httpPort = 0,
    authentication,
    tempParentDir,
    useProxy = false,
    signal,
    platform = process.platform,
    arch = process.arch
  } = options
  const spec = RELEASE_SPECS[core]
  if (!spec) throw new Error(`Unsupported core channel: ${core}`)

  const proxyPorts = [...new Set([mixedPort, httpPort].filter((p) => p > 0))]
  const proxyAuth = parseProxyAuth(authentication)
  const binaryBase = resolveCoreBinaryBase(platform, arch)
  const isWin = platform === 'win32'
  const ext = isWin ? 'zip' : 'gz'

  const rawVersion = await fetchWithFallback<string>(
    spec.versionUrl,
    { responseType: 'text', timeout: 15_000 },
    proxyPorts,
    useProxy,
    signal,
    proxyAuth
  )
  const latestVersion = String(rawVersion).trim()
  if (!/^[A-Za-z0-9._-]+$/.test(latestVersion)) {
    throw new Error(`Invalid core version response: ${latestVersion.slice(0, 64)}`)
  }

  const installedVersion = await getInstalledCoreVersion(corePath, currentVersion)
  if (installedVersion && installedVersion === latestVersion) {
    throw new Error('already using latest version')
  }

  const assetName = `${binaryBase}-${latestVersion}.${ext}`
  const downloadUrl = spec.assetUrl(latestVersion, assetName)

  const archivePromise = fetchWithFallback<ArrayBuffer>(
    downloadUrl,
    {
      responseType: 'arraybuffer',
      timeout: 120_000,
      headers: { 'Content-Type': 'application/octet-stream' }
    },
    proxyPorts,
    useProxy,
    signal,
    proxyAuth
  )
  const checksumsPromise = spec.checksumsUrl
    ? fetchWithFallback<string>(
        spec.checksumsUrl,
        { responseType: 'text', timeout: 15_000 },
        proxyPorts,
        useProxy,
        signal,
        proxyAuth
      )
    : Promise.resolve(undefined)

  const [archiveData, checksumsText] = await Promise.all([archivePromise, checksumsPromise])
  const archiveBuffer = Buffer.from(archiveData)
  if (archiveBuffer.length === 0) {
    throw new Error('Downloaded core archive is empty')
  }

  if (spec.checksumsUrl) {
    const expectedHash = checksumsText ? parseChecksum(checksumsText, assetName) : undefined
    if (!expectedHash) {
      throw new Error(`Core archive checksum entry not found for ${assetName}`)
    }
    const actualHash = createHash('sha256').update(archiveBuffer).digest('hex')
    if (actualHash !== expectedHash) {
      throw new Error(
        `Core archive checksum mismatch for ${assetName}: expected ${expectedHash}, got ${actualHash}`
      )
    }
  }

  const parentDir = tempParentDir || os.tmpdir()
  await mkdir(parentDir, { recursive: true })
  const tempDir = await mkdtemp(path.join(parentDir, 'mihomo-party-upgrade-'))
  const binaryPath = path.join(tempDir, `${core}${isWin ? '.exe' : ''}`)
  try {
    signal?.throwIfAborted()
    const binaryBuffer = isWin
      ? extractZipBinary(archiveBuffer, `${binaryBase}.exe`)
      : await gunzipAsync(archiveBuffer)
    if (binaryBuffer.length === 0) {
      throw new Error('Extracted core binary is empty')
    }
    await writeFile(binaryPath, binaryBuffer)
    if (!isWin) {
      await chmod(binaryPath, 0o755)
    }
    const info = await stat(binaryPath)
    if (info.size === 0) {
      throw new Error('Extracted core binary is empty')
    }
    signal?.throwIfAborted()
    // Verify the replacement binary executes before stopping the live core.
    if (platform === process.platform && arch === process.arch) {
      await execFileAsync(binaryPath, ['-v'], {
        timeout: 10_000,
        windowsHide: true,
        signal
      })
    }
    return {
      core,
      version: latestVersion,
      tempDir,
      binaryPath
    }
  } catch (error) {
    await rm(tempDir, { recursive: true, force: true }).catch(() => {})
    throw error
  }
}

export async function cleanupStagedCore(staged: StagedCoreBinary): Promise<void> {
  await rm(staged.tempDir, { recursive: true, force: true }).catch(() => {})
}

function isRetryableFileLock(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException)?.code
  if (code === 'EBUSY') return true
  return process.platform === 'win32' && (code === 'EPERM' || code === 'EACCES')
}

function isPermissionDenied(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException)?.code
  return code === 'EACCES' || code === 'EPERM'
}

async function renameWithRetry(from: string, to: string, maxAttempts = 10): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await rename(from, to)
      return
    } catch (error) {
      if (attempt >= maxAttempts || !isRetryableFileLock(error)) throw error
      await sleep(150)
    }
  }
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`
}

async function runElevatedScript(script: string, args: string[], timeout = 60_000): Promise<void> {
  if (process.platform === 'linux') {
    await execFileAsync('pkexec', ['bash', '-c', script, '_', ...args], { timeout })
    return
  }
  if (process.platform === 'darwin') {
    const cmd = ['/bin/sh', '-c', script, '_', ...args].map(shellQuote).join(' ')
    await execFileAsync(
      'osascript',
      [
        '-e',
        'on run argv',
        '-e',
        'do shell script (item 1 of argv) with administrator privileges',
        '-e',
        'end run',
        '--',
        cmd
      ],
      { timeout }
    )
    return
  }
  throw new Error(`Elevated core swap is not supported on ${process.platform}`)
}

async function runElevatedSwap(
  stagedBinaryPath: string,
  corePath: string,
  backupPath: string
): Promise<void> {
  const preservePerms =
    process.platform === 'darwin'
      ? `owner_group="$(stat -f '%u:%g' "$target")"
  mode_octal="$(stat -f '%Mp%Lp' "$target")"
  chown "$owner_group" "$next"
  chmod "$mode_octal" "$next"`
      : `chown --reference="$target" "$next"
  chmod --reference="$target" "$next"`
  const script = `
set -eu
staged="$1"
target="$2"
backup="$3"
next="$2.new.$$"
swapped=0
trap 'rm -f "$next"; if [ "$swapped" -eq 0 ]; then rm -f "$backup"; fi' EXIT
cp "$staged" "$next"
if [ -e "$target" ]; then
  cp -p "$target" "$backup"
  ${preservePerms}
else
  chmod 755 "$next"
fi
mv -f "$next" "$target"
swapped=1
`
  await runElevatedScript(script, [stagedBinaryPath, corePath, backupPath], 60_000)
}

export async function installCoreBinary(
  stagedBinaryPath: string,
  corePath: string,
  backupDir?: string
): Promise<CoreBackup> {
  const dir = path.dirname(corePath)
  const suffix = randomUUID()
  const siblingNew = `${corePath}.new.${suffix}`
  const backupPath = `${corePath}.bak.${suffix}`
  let backedUp = false
  try {
    await mkdir(dir, { recursive: true })
    await copyFile(stagedBinaryPath, siblingNew)
    if (process.platform !== 'win32') {
      await chmod(siblingNew, 0o755)
    }
    if (existsSync(corePath)) {
      await renameWithRetry(corePath, backupPath)
      backedUp = true
    }
    await renameWithRetry(siblingNew, corePath)
    return {
      corePath,
      backupPath: backedUp ? backupPath : undefined,
      usedElevation: false,
      backupNeedsElevation: false
    }
  } catch (error) {
    await rm(siblingNew, { force: true }).catch(() => {})
    if (backedUp && existsSync(backupPath)) {
      await renameWithRetry(backupPath, corePath).catch(() => {})
    }
    if (
      (process.platform === 'linux' || process.platform === 'darwin') &&
      isPermissionDenied(error)
    ) {
      const hadExisting = existsSync(corePath)
      let elevatedBackupPath = backupPath
      let backupNeedsElevation = true
      if (backupDir) {
        await mkdir(backupDir, { recursive: true })
        elevatedBackupPath = path.join(backupDir, `${path.basename(corePath)}.bak.${suffix}`)
        backupNeedsElevation = false
      }
      await runElevatedSwap(stagedBinaryPath, corePath, elevatedBackupPath)
      return {
        corePath,
        backupPath: hadExisting ? elevatedBackupPath : undefined,
        usedElevation: true,
        backupNeedsElevation
      }
    }
    throw error
  }
}

export async function rollbackCoreBinary(backup: CoreBackup): Promise<void> {
  if (!backup.backupPath) return
  if (!existsSync(backup.backupPath)) return
  if (backup.usedElevation && (process.platform === 'linux' || process.platform === 'darwin')) {
    const script = `
set -eu
backup="$1"
target="$2"
next="$2.rollback.$$"
trap 'rm -f "$next"' EXIT
cp -p "$backup" "$next"
mv -f "$next" "$target"
rm -f "$backup"
`
    await runElevatedScript(script, [backup.backupPath, backup.corePath], 30_000)
    return
  }
  await renameWithRetry(backup.backupPath, backup.corePath)
}

export async function cleanupCoreBackup(backup: CoreBackup): Promise<void> {
  if (!backup.backupPath) return
  if (
    backup.backupNeedsElevation &&
    (process.platform === 'linux' || process.platform === 'darwin')
  ) {
    await runElevatedScript('rm -f "$1"', [backup.backupPath], 15_000).catch(() => {})
    return
  }
  await rm(backup.backupPath, { force: true }).catch(() => {})
}
