import { randomUUID } from 'node:crypto'
import { readFile, rename, rm, writeFile } from 'fs/promises'
import { appConfigPath } from '../utils/dirs'
import yaml from 'yaml'
import { deepMerge } from '../utils/merge'
import { defaultConfig } from '../utils/template'

let appConfig: IAppConfig | undefined // config.yaml
let pendingAppWrite = Promise.resolve()

function commitApp<T>(action: () => Promise<T>): Promise<T> {
  const result = pendingAppWrite.then(action)
  pendingAppWrite = result.then(
    () => {},
    () => {}
  )
  return result
}

async function writeAtomic(file: string, content: string): Promise<void> {
  const temp = `${file}.${randomUUID()}`
  try {
    await writeFile(temp, content, 'utf-8')
    await rename(temp, file)
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {})
    throw error
  }
}

async function readAppConfig(force = false): Promise<IAppConfig> {
  if (force || !appConfig) {
    const data = await readFile(appConfigPath(), 'utf-8')
    appConfig = yaml.parse(data, { merge: true }) || structuredClone(defaultConfig)
  }
  if (typeof appConfig !== 'object') appConfig = structuredClone(defaultConfig)
  return appConfig
}

export function getAppConfig(force = false): Promise<IAppConfig> {
  if (!force && appConfig && typeof appConfig === 'object') {
    return Promise.resolve(appConfig)
  }
  return commitApp(() => readAppConfig(force))
}

export function patchAppConfig(patch: Partial<IAppConfig>): Promise<void> {
  return commitApp(async () => {
    const current = structuredClone(await readAppConfig())
    if (patch.nameserverPolicy) {
      current.nameserverPolicy = patch.nameserverPolicy
    }
    const next = deepMerge(current, patch)
    await writeAtomic(appConfigPath(), yaml.stringify(next))
    appConfig = next
  })
}

export function flushAppConfig(): Promise<void> {
  return pendingAppWrite
}

export function resetAppConfigCache(): Promise<void> {
  return commitApp(async () => {
    appConfig = undefined
  })
}

export function withAppConfigLock<T>(action: () => Promise<T>): Promise<T> {
  return commitApp(async () => {
    try {
      return await action()
    } finally {
      appConfig = undefined
    }
  })
}
