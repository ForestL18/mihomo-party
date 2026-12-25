import {
  getControledMihomoConfig,
  getProfileConfig,
  getProfile,
  getProfileItem,
  getOverride,
  getOverrideItem,
  getOverrideConfig,
  getAppConfig
} from '../config'
import {
  mihomoProfileWorkDir,
  mihomoWorkConfigPath,
  mihomoWorkDir,
  overridePath
} from '../utils/dirs'
import { randomUUID } from 'node:crypto'
import { parseMihomoYaml, serializeProfileForVm, stringifyMihomoYaml } from '../utils/yaml'
import { copyFile, mkdir, readFile, rename, rm, writeFile } from 'fs/promises'
import { deepMerge } from '../utils/merge'
import vm from 'vm'
import { existsSync, writeFileSync } from 'fs'
import path from 'path'

type ProviderSource = { path?: string; url?: string }
type ProviderKind = 'proxy-providers' | 'rule-providers'
type GroupSource = { name: string; url?: string }

// Retain only the metadata needed for the group list and resource viewer.
// The generated YAML on disk remains the source for export and inspection.
export let runtimeGroups: GroupSource[] = []
const sources = new Map<ProviderKind, Map<string, ProviderSource>>()
let runtimePath: string
export let runtimeRevision = 0

export interface StagedProfile {
  temp: string
  target: string
  profile: IMihomoConfig
  current: string | undefined
  diffWorkDir: boolean
  workDir: string
  logLevel?: IMihomoConfig['log-level']
  tun?: IMihomoConfig['tun']
  baseRevision: number
}

let pendingGenerate = Promise.resolve()

function serializeGenerate<T>(operation: () => Promise<T>): Promise<T> {
  const result = pendingGenerate.then(operation)
  pendingGenerate = result.then(
    () => {},
    () => {}
  )
  return result
}

async function buildProfile(): Promise<Omit<StagedProfile, 'temp' | 'baseRevision'>> {
  const { current } = await getProfileConfig()
  const { diffWorkDir = false } = await getAppConfig()
  const currentProfile = await overrideProfile(current, await getProfile(current))
  const controledMihomoConfig = await getControledMihomoConfig()
  const profile = deepMerge(currentProfile, structuredClone(controledMihomoConfig))
  if (diffWorkDir) {
    await prepareProfileWorkDir(current)
  }
  const workDir = diffWorkDir ? mihomoProfileWorkDir(current) : mihomoWorkDir()
  const target = diffWorkDir ? mihomoWorkConfigPath(current) : mihomoWorkConfigPath('work')
  return {
    target,
    profile,
    current,
    diffWorkDir,
    workDir,
    logLevel: controledMihomoConfig['log-level'],
    tun: controledMihomoConfig.tun
  }
}

// Write a candidate runtime config to a unique temp file for validation without
// touching work/config.yaml or live group/provider metadata.
export async function stageProfile(): Promise<StagedProfile> {
  const baseRevision = runtimeRevision
  const built = await buildProfile()
  const temp = built.target + '.' + randomUUID()
  try {
    await writeFile(temp, stringifyMihomoYaml(built.profile))
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {})
    throw error
  }
  return { ...built, temp, baseRevision }
}

export async function discardStagedProfile(staged: StagedProfile): Promise<void> {
  await rm(staged.temp, { force: true }).catch(() => {})
}

// Publish the validated staged profile and hold the publish queue while the
// newly spawned core reads work/config.yaml and reaches readiness.
export function withRuntimePublish<T>(
  staged: StagedProfile,
  operation: (effective: StagedProfile) => Promise<T>,
  validate?: (candidatePath: string) => Promise<void>
): Promise<T> {
  return serializeGenerate(async () => {
    let effective = staged
    let tempToPublish = staged.temp
    try {
      // If a config patch called generateProfile() while checkProfile()/stopCurrent()
      // ran, rebuild in target's directory and re-validate before publishing.
      if (runtimeRevision !== staged.baseRevision) {
        const fresh = await buildProfile()
        const freshTemp = fresh.target + '.' + randomUUID()
        try {
          await writeFile(freshTemp, stringifyMihomoYaml(fresh.profile))
          if (validate) {
            await validate(freshTemp)
          }
        } catch (error) {
          await rm(freshTemp, { force: true }).catch(() => {})
          throw error
        }
        await rm(staged.temp, { force: true }).catch(() => {})
        tempToPublish = freshTemp
        effective = { ...fresh, temp: freshTemp, baseRevision: runtimeRevision }
      }
      await rename(tempToPublish, effective.target)
    } catch (error) {
      await rm(tempToPublish, { force: true }).catch(() => {})
      if (tempToPublish !== staged.temp) {
        await rm(staged.temp, { force: true }).catch(() => {})
      }
      throw error
    }
    rememberProfile(effective.profile, effective.target)
    return await operation(effective)
  })
}

export function generateProfile(): Promise<void> {
  return serializeGenerate(generateProfileInternal)
}

async function generateProfileInternal(): Promise<void> {
  const { target, profile } = await buildProfile()
  const temp = target + '.' + randomUUID()
  try {
    await writeFile(temp, stringifyMihomoYaml(profile))
    await rename(temp, target)
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {})
    throw error
  }
  rememberProfile(profile, target)
}

export async function restoreRuntimeConfig(): Promise<void> {
  const { current } = await getProfileConfig()
  const { diffWorkDir } = await getAppConfig()
  const target = mihomoWorkConfigPath(diffWorkDir ? current : 'work')
  try {
    rememberProfile(parseMihomoYaml<IMihomoConfig>(await readFile(target, 'utf8')), target)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    await generateProfile()
  }
}

function rememberProfile(profile: IMihomoConfig, target: string): void {
  runtimeGroups = (profile['proxy-groups'] ?? []).map(({ name, url }: GroupSource) => ({
    name,
    url
  }))
  for (const kind of ['proxy-providers', 'rule-providers'] as const) {
    const providers = new Map<string, ProviderSource>()
    for (const [name, value] of Object.entries<ProviderSource>(profile[kind] ?? {})) {
      if (value) providers.set(name, { path: value.path, url: value.url })
    }
    sources.set(kind, providers)
  }
  runtimePath = target
  runtimeRevision++
}

async function prepareProfileWorkDir(current: string | undefined): Promise<void> {
  await mkdir(mihomoProfileWorkDir(current), { recursive: true })
  const copy = async (file: string): Promise<void> => {
    const targetPath = path.join(mihomoProfileWorkDir(current), file)
    const sourcePath = path.join(mihomoWorkDir(), file)
    if (!existsSync(targetPath) && existsSync(sourcePath)) {
      const tempPath = `${targetPath}.${randomUUID()}`
      try {
        await copyFile(sourcePath, tempPath)
        if (!existsSync(targetPath)) {
          await rename(tempPath, targetPath)
        } else {
          await rm(tempPath, { force: true }).catch(() => {})
        }
      } catch {
        await rm(tempPath, { force: true }).catch(() => {})
      }
    }
  }
  await Promise.all([
    copy('country.mmdb'),
    // copy('geoip.metadb'),
    // copy('geoip.dat'),
    // copy('geosite.dat'),
    copy('ASN.mmdb')
  ])
}

async function overrideProfile(
  current: string | undefined,
  profile: IMihomoConfig
): Promise<IMihomoConfig> {
  const { items = [] } = (await getOverrideConfig()) || {}
  const globalOverride = items.filter((item) => item.global).map((item) => item.id)
  const { override = [] } = (await getProfileItem(current)) || {}
  for (const ov of new Set(globalOverride.concat(override))) {
    const item = await getOverrideItem(ov)
    const content = await getOverride(ov, item?.ext || 'js')
    switch (item?.ext) {
      case 'js':
        profile = runOverrideScript(profile, content, item)
        break
      case 'yaml': {
        let patch = parseMihomoYaml<Partial<IMihomoConfig>>(content) || {}
        if (typeof patch !== 'object') patch = {}
        profile = deepMerge(profile, patch)
        break
      }
    }
  }
  return profile
}

function runOverrideScript(
  profile: IMihomoConfig,
  script: string,
  item: IOverrideItem
): IMihomoConfig {
  const log = (type: string, data: string, flag = 'a'): void => {
    writeFileSync(overridePath(item.id, 'log'), `[${type}] ${data}\n`, {
      encoding: 'utf-8',
      flag
    })
  }
  const stringifyLog = (data: unknown): string =>
    JSON.stringify(data, (_k, v) => (typeof v === 'bigint' ? v.toString() : v))
  try {
    const ctx = {
      console: Object.freeze({
        log(data: never) {
          log('log', stringifyLog(data))
        },
        info(data: never) {
          log('info', stringifyLog(data))
        },
        error(data: never) {
          log('error', stringifyLog(data))
        },
        debug(data: never) {
          log('debug', stringifyLog(data))
        }
      })
    }
    vm.createContext(ctx)
    vm.runInContext(
      "Object.defineProperty(BigInt.prototype, 'toJSON', { value() { return this.toString() }, configurable: true, writable: true })",
      ctx
    )
    const code = `${script} main(${serializeProfileForVm(profile)})`
    log('info', '开始执行脚本', 'w')
    const newProfile = vm.runInContext(code, ctx)
    if (typeof newProfile !== 'object') {
      throw new Error('脚本返回值必须是对象')
    }
    log('info', '脚本执行成功')
    return newProfile
  } catch (e) {
    log('exception', `脚本执行失败：${e}`)
    return profile
  }
}

export async function getRuntimeConfigStr(): Promise<string> {
  return readFile(runtimePath, 'utf8')
}

export async function getProviderSource(
  kind: ProviderKind,
  name: string
): Promise<ProviderSource | undefined> {
  return sources.get(kind)?.get(name)
}
