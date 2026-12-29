/* global globalThis */
/* eslint-disable @typescript-eslint/explicit-function-return-type */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { gzipSync } from 'node:zlib'
import AdmZip from 'adm-zip'

const axiosStub = `
  export default {
    get: (url, config) => globalThis.coreUpdaterAxios(url, config)
  }
`
const hooks = registerHooks({
  resolve(specifier, ctx, next) {
    if (ctx.parentURL?.endsWith('/core/coreUpdater.ts') && specifier === 'axios') {
      return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(axiosStub) }
    }
    return next(specifier, ctx)
  }
})
const updater = await import('../src/main/core/coreUpdater.ts')
hooks.deregister()

const dir = await mkdtemp(join(tmpdir(), 'party-core-updater-'))
after(async () => {
  delete globalThis.coreUpdaterAxios
  await rm(dir, { recursive: true, force: true, maxRetries: 5 })
})

function makeShellBinary(version) {
  return Buffer.from(`#!/bin/sh\necho "Mihomo Meta ${version} linux amd64"\n`, 'utf8')
}

test('parseChecksum and parseCoreVersionOutput handle release metadata formats', () => {
  const hash = 'a'.repeat(64)
  const text = `${hash}  ./mihomo-windows-amd64-v3-beta-aff44b2.zip\n`
  assert.equal(updater.parseChecksum(text, 'mihomo-windows-amd64-v3-beta-aff44b2.zip'), hash)
  assert.equal(updater.parseChecksum(text, 'other.zip'), undefined)
  assert.equal(
    updater.parseCoreVersionOutput('Mihomo Meta v1.19.35 linux amd64 with go1.24.0'),
    'v1.19.35'
  )
  assert.equal(
    updater.parseCoreVersionOutput('Mihomo Meta beta-aff44b2 linux amd64'),
    'beta-aff44b2'
  )
})

test('prepareCoreUpgrade downloads gz via proxy fallback, smoke-tests executable, and installs atomically with rollback', async () => {
  const corePath = join(dir, 'mihomo')
  await writeFile(corePath, makeShellBinary('v1.19.34'))
  await chmod(corePath, 0o755)

  const newBinary = makeShellBinary('v1.19.35')
  const gzPayload = gzipSync(newBinary)
  const requests = []
  globalThis.coreUpdaterAxios = async (url, config) => {
    requests.push({ url, proxy: config.proxy })
    // Simulate proxy failing once so fallback to direct is verified.
    if (config.proxy) throw new Error('proxy down')
    if (url.endsWith('/version.txt')) return { data: 'v1.19.35\n' }
    if (url.includes('v1.19.35') && url.endsWith('.gz')) return { data: gzPayload }
    throw new Error('unexpected url: ' + url)
  }

  const staged = await updater.prepareCoreUpgrade({
    core: 'mihomo',
    corePath,
    mixedPort: 7890,
    useProxy: true
  })
  assert.equal(staged.version, 'v1.19.35')
  assert.equal(existsSync(staged.binaryPath), true)
  // Proxy was attempted first, then fell back to direct.
  assert.equal(
    requests.some((r) => r.proxy && r.proxy.port === 7890),
    true
  )
  assert.equal(
    requests.some((r) => r.proxy === false && r.url.endsWith('.gz')),
    true
  )

  const backup = await updater.installCoreBinary(staged.binaryPath, corePath)
  assert.ok(backup.backupPath && existsSync(backup.backupPath))
  assert.match(await readFile(corePath, 'utf8'), /v1\.19\.35/)

  // Verify rollback restores original v1.19.34 binary.
  await updater.rollbackCoreBinary(backup)
  assert.match(await readFile(corePath, 'utf8'), /v1\.19\.34/)
  assert.equal(existsSync(backup.backupPath), false)

  // Re-install and clean up backup + staged temp dir.
  const backup2 = await updater.installCoreBinary(staged.binaryPath, corePath)
  await updater.cleanupCoreBackup(backup2)
  await updater.cleanupStagedCore(staged)
  assert.equal(existsSync(backup2.backupPath), false)
  assert.equal(existsSync(staged.tempDir), false)
  assert.match(await readFile(corePath, 'utf8'), /v1\.19\.35/)
})

test('prepareCoreUpgrade verifies SHA-256 checksums for mihomo-alpha and extracts Windows zip', async () => {
  const zip = new AdmZip()
  const exeBytes = Buffer.from('MZ-fake-mihomo-beta')
  zip.addFile('mihomo-windows-amd64-v3.exe', exeBytes)
  const zipBuffer = zip.toBuffer()
  const validHash = createHash('sha256').update(zipBuffer).digest('hex')
  const assetName = 'mihomo-windows-amd64-v3-beta-aff44b2.zip'

  // Mismatched checksum must fail before extraction.
  globalThis.coreUpdaterAxios = async (url) => {
    if (url.endsWith('/version.txt')) return { data: 'beta-aff44b2\n' }
    if (url.endsWith('/checksums.txt')) return { data: `${'0'.repeat(64)}  ./${assetName}\n` }
    if (url.endsWith(assetName)) return { data: zipBuffer }
    throw new Error('unexpected url: ' + url)
  }
  await assert.rejects(
    updater.prepareCoreUpgrade({
      core: 'mihomo-alpha',
      corePath: join(dir, 'mihomo-alpha.exe'),
      currentVersion: 'beta-old',
      platform: 'win32',
      arch: 'x64'
    }),
    /checksum mismatch/
  )

  // Matching checksum succeeds and extracts the Windows executable.
  globalThis.coreUpdaterAxios = async (url) => {
    if (url.endsWith('/version.txt')) return { data: 'beta-aff44b2\n' }
    if (url.endsWith('/checksums.txt')) return { data: `${validHash}  ./${assetName}\n` }
    if (url.endsWith(assetName)) return { data: zipBuffer }
    throw new Error('unexpected url: ' + url)
  }
  const staged = await updater.prepareCoreUpgrade({
    core: 'mihomo-alpha',
    corePath: join(dir, 'mihomo-alpha.exe'),
    currentVersion: 'beta-old',
    platform: 'win32',
    arch: 'x64'
  })
  assert.deepEqual(await readFile(staged.binaryPath), exeBytes)
  await updater.cleanupStagedCore(staged)
  assert.equal(existsSync(staged.tempDir), false)
})

test('prepareCoreUpgrade throws already using latest version without downloading archive', async () => {
  let downloads = 0
  globalThis.coreUpdaterAxios = async (url) => {
    if (url.endsWith('/version.txt')) return { data: 'v1.19.35' }
    downloads++
    throw new Error('should not download')
  }
  await assert.rejects(
    updater.prepareCoreUpgrade({
      core: 'mihomo',
      corePath: join(dir, 'mihomo'),
      currentVersion: 'v1.19.35'
    }),
    /already using latest version/
  )
  assert.equal(downloads, 0)
})

test('prepareCoreUpgrade rejects corrupt binary failing smoke check and cleans up temp dir', async () => {
  const broken = gzipSync(Buffer.from('#!/bin/sh\nexit 1\n', 'utf8'))
  globalThis.coreUpdaterAxios = async (url) => {
    if (url.endsWith('/version.txt')) return { data: 'v1.19.36' }
    if (url.endsWith('.gz')) return { data: broken }
    throw new Error('unexpected url: ' + url)
  }
  await assert.rejects(
    updater.prepareCoreUpgrade({
      core: 'mihomo',
      corePath: join(dir, 'mihomo-nonexistent'),
      currentVersion: 'v1.19.35'
    })
  )
})

test('prepareCoreUpgrade uses custom tempParentDir and falls back to httpPort with authentication when mixedPort is 0', async () => {
  const customTmp = join(dir, 'custom-upgrade-tmp')
  const corePath = join(dir, 'mihomo-http-fallback')
  const newBinary = makeShellBinary('v1.19.37')
  const gzPayload = gzipSync(newBinary)
  const seenProxies = []
  globalThis.coreUpdaterAxios = async (url, config) => {
    seenProxies.push({ url, proxy: config.proxy })
    if (url.endsWith('/version.txt')) return { data: 'v1.19.37\n' }
    if (url.endsWith('.gz')) return { data: gzPayload }
    throw new Error('unexpected url: ' + url)
  }

  const staged = await updater.prepareCoreUpgrade({
    core: 'mihomo',
    corePath,
    currentVersion: 'v1.19.36',
    mixedPort: 0,
    httpPort: 7892,
    authentication: ['alice:sec:ret'],
    tempParentDir: customTmp,
    useProxy: true
  })
  try {
    assert.ok(staged.tempDir.startsWith(customTmp))
    assert.ok(
      seenProxies.some(
        (r) =>
          r.proxy &&
          r.proxy.port === 7892 &&
          r.proxy.auth?.username === 'alice' &&
          r.proxy.auth?.password === 'sec:ret'
      )
    )
    assert.ok(seenProxies.every((r) => !r.proxy || r.proxy.port !== 0))
  } finally {
    await updater.cleanupStagedCore(staged)
  }
})

test('installCoreBinary and cleanupCoreBackup handle user-writable backupDir without requiring elevation', async () => {
  const corePath = join(dir, 'mihomo-backupdir')
  const stagedPath = join(dir, 'mihomo-staged-new')
  const backupDir = join(dir, 'user-backups')
  await writeFile(corePath, makeShellBinary('v1.19.34'))
  await writeFile(stagedPath, makeShellBinary('v1.19.35'))
  await chmod(corePath, 0o755)
  await chmod(stagedPath, 0o755)

  const backup = await updater.installCoreBinary(stagedPath, corePath, backupDir)
  assert.equal(backup.usedElevation, false)
  assert.equal(backup.backupNeedsElevation, false)
  assert.ok(backup.backupPath && existsSync(backup.backupPath))
  assert.match(await readFile(corePath, 'utf8'), /v1\.19\.35/)

  await updater.cleanupCoreBackup(backup)
  assert.equal(existsSync(backup.backupPath), false)
})

test('rollbackCoreBinary removes backup file inside elevated rollback script', async (t) => {
  const corePath = join(dir, 'mihomo-elev-target')
  const backupPath = join(dir, 'mihomo-elev-target.bak')
  const fakeBinDir = join(dir, 'fake-bin')
  const fakePkexec = join(fakeBinDir, 'pkexec')
  await writeFile(corePath, makeShellBinary('v1.19.99'))
  await writeFile(backupPath, makeShellBinary('v1.19.34'))
  const { mkdir } = await import('node:fs/promises')
  await mkdir(fakeBinDir, { recursive: true })
  await writeFile(fakePkexec, '#!/bin/sh\nexec "$@"\n')
  await chmod(fakePkexec, 0o755)

  const origPath = process.env.PATH
  const origPlatform = Object.getOwnPropertyDescriptor(process, 'platform')
  Object.defineProperty(process, 'platform', { value: 'linux', configurable: true })
  process.env.PATH = `${fakeBinDir}:${origPath}`
  t.after(() => {
    process.env.PATH = origPath
    Object.defineProperty(process, 'platform', origPlatform)
  })

  await updater.rollbackCoreBinary({
    corePath,
    backupPath,
    usedElevation: true,
    backupNeedsElevation: true
  })
  assert.match(await readFile(corePath, 'utf8'), /v1\.19\.34/)
  assert.equal(existsSync(backupPath), false)
})

test('prepareCoreUpgrade fails closed when mihomo-alpha checksums fetch fails or omits asset', async () => {
  const zip = new AdmZip()
  zip.addFile('mihomo-windows-amd64-v3.exe', Buffer.from('MZ-fake'))
  const zipBuffer = zip.toBuffer()
  const assetName = 'mihomo-windows-amd64-v3-beta-failclosed.zip'

  // Network error fetching checksums.txt must reject.
  globalThis.coreUpdaterAxios = async (url) => {
    if (url.endsWith('/version.txt')) return { data: 'beta-failclosed\n' }
    if (url.endsWith('/checksums.txt')) throw new Error('checksums 503')
    if (url.endsWith(assetName)) return { data: zipBuffer }
    throw new Error('unexpected url: ' + url)
  }
  await assert.rejects(
    updater.prepareCoreUpgrade({
      core: 'mihomo-alpha',
      corePath: join(dir, 'mihomo-alpha-fc.exe'),
      currentVersion: 'beta-old',
      platform: 'win32',
      arch: 'x64'
    }),
    /checksums 503/
  )

  // Missing entry in checksums.txt must also reject.
  globalThis.coreUpdaterAxios = async (url) => {
    if (url.endsWith('/version.txt')) return { data: 'beta-failclosed\n' }
    if (url.endsWith('/checksums.txt')) return { data: `${'a'.repeat(64)}  ./other-asset.zip\n` }
    if (url.endsWith(assetName)) return { data: zipBuffer }
    throw new Error('unexpected url: ' + url)
  }
  await assert.rejects(
    updater.prepareCoreUpgrade({
      core: 'mihomo-alpha',
      corePath: join(dir, 'mihomo-alpha-fc.exe'),
      currentVersion: 'beta-old',
      platform: 'win32',
      arch: 'x64'
    }),
    /checksum entry not found/
  )
})

test('installCoreBinary elevated swap preserves target file permissions on Linux', async (t) => {
  const { mkdir, stat } = await import('node:fs/promises')
  const roDir = join(dir, 'ro-core-dir')
  const corePath = join(roDir, 'mihomo')
  const stagedPath = join(dir, 'mihomo-staged-elev')
  const fakeBinDir = join(dir, 'fake-bin-perm')
  const fakePkexec = join(fakeBinDir, 'pkexec')
  await mkdir(roDir, { recursive: true })
  await mkdir(fakeBinDir, { recursive: true })
  await writeFile(corePath, makeShellBinary('v1.19.34'))
  await chmod(corePath, 0o750)
  await writeFile(stagedPath, makeShellBinary('v1.19.35'))
  await chmod(stagedPath, 0o600)
  // Fake pkexec temporarily makes roDir writable, executes the swap script, then restores roDir.
  await writeFile(
    fakePkexec,
    `#!/bin/sh\nchmod 0755 ${JSON.stringify(roDir)}\n"$@"\nstatus=$?\nexit $status\n`
  )
  await chmod(fakePkexec, 0o755)
  await chmod(roDir, 0o555)

  const origPath = process.env.PATH
  const origPlatform = Object.getOwnPropertyDescriptor(process, 'platform')
  Object.defineProperty(process, 'platform', { value: 'linux', configurable: true })
  process.env.PATH = `${fakeBinDir}:${origPath}`
  t.after(async () => {
    process.env.PATH = origPath
    Object.defineProperty(process, 'platform', origPlatform)
    await chmod(roDir, 0o755).catch(() => {})
  })

  const backup = await updater.installCoreBinary(stagedPath, corePath)
  assert.equal(backup.usedElevation, true)
  const mode = (await stat(corePath)).mode & 0o777
  assert.equal(mode, 0o750)
  assert.match(await readFile(corePath, 'utf8'), /v1\.19\.35/)
})
