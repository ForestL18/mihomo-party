import { randomUUID } from 'node:crypto'
import { controledMihomoConfigPath } from '../utils/dirs'
import { readFile, rename, rm, writeFile } from 'fs/promises'
import { parseMihomoYaml, stringifyMihomoYaml } from '../utils/yaml'
import { generateProfile } from '../core/factory'
import { getAppConfig } from './app'
import { defaultControledMihomoConfig } from '../utils/template'
import { deepMerge } from '../utils/merge'

let controledMihomoConfig: Partial<IMihomoConfig> | undefined // mihomo.yaml
let pendingControledWrite = Promise.resolve()

function commitControled<T>(action: () => Promise<T>): Promise<T> {
  const result = pendingControledWrite.then(action)
  pendingControledWrite = result.then(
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

async function readControledMihomoConfig(force = false): Promise<Partial<IMihomoConfig>> {
  if (force || !controledMihomoConfig) {
    const data = await readFile(controledMihomoConfigPath(), 'utf-8')
    controledMihomoConfig =
      parseMihomoYaml<Partial<IMihomoConfig>>(data) || structuredClone(defaultControledMihomoConfig)
  }
  if (typeof controledMihomoConfig !== 'object')
    controledMihomoConfig = structuredClone(defaultControledMihomoConfig)
  return controledMihomoConfig
}

export function getControledMihomoConfig(force = false): Promise<Partial<IMihomoConfig>> {
  if (!force && controledMihomoConfig && typeof controledMihomoConfig === 'object') {
    return Promise.resolve(controledMihomoConfig)
  }
  return commitControled(() => readControledMihomoConfig(force))
}

export async function patchControledMihomoConfig(
  patch: Partial<IMihomoConfig>,
  options: { skipGenerate?: boolean } = {}
): Promise<void> {
  await commitControled(async () => {
    const { useNameserverPolicy, controlDns = true, controlSniff = true } = await getAppConfig()
    const current = structuredClone(await readControledMihomoConfig())
    if (!controlDns) {
      delete current.dns
      delete current.hosts
    } else {
      // 从不接管状态恢复
      if (current.dns?.ipv6 === undefined) {
        current.dns = structuredClone(defaultControledMihomoConfig.dns)
      }
    }
    if (!controlSniff) {
      delete current.sniffer
    } else {
      // 从不接管状态恢复
      if (!current.sniffer) {
        current.sniffer = structuredClone(defaultControledMihomoConfig.sniffer)
      }
    }
    if (patch.hosts) {
      current.hosts = patch.hosts
    }
    if (patch.dns?.['nameserver-policy']) {
      current.dns = current.dns || {}
      current.dns['nameserver-policy'] = patch.dns['nameserver-policy']
    }
    const next = deepMerge(current, patch)
    if (!useNameserverPolicy) {
      delete next?.dns?.['nameserver-policy']
    }
    if (process.platform === 'darwin') {
      delete next?.tun?.device
    }
    await writeAtomic(controledMihomoConfigPath(), stringifyMihomoYaml(next))
    controledMihomoConfig = next
  })
  if (!options.skipGenerate) {
    await generateProfile()
  }
}

export function flushControledMihomoConfig(): Promise<void> {
  return pendingControledWrite
}

export function resetControledMihomoConfigCache(): Promise<void> {
  return commitControled(async () => {
    controledMihomoConfig = undefined
  })
}

export function withControledMihomoConfigLock<T>(action: () => Promise<T>): Promise<T> {
  return commitControled(async () => {
    try {
      return await action()
    } finally {
      controledMihomoConfig = undefined
    }
  })
}
