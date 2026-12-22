/* global globalThis */
/* eslint-disable @typescript-eslint/explicit-function-return-type */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import yaml from 'yaml'

const dir = await mkdtemp(join(tmpdir(), 'party-config-'))
const dirsStub = `
  import { join } from 'node:path'
  const root = ${JSON.stringify(dir)}
  export const appConfigPath = () => join(root, 'config.yaml')
  export const controledMihomoConfigPath = () => join(root, 'mihomo.yaml')
  export const overrideConfigPath = () => join(root, 'override.yaml')
  export const overridePath = (id, ext) => join(root, 'ov-' + id + '.' + ext)
  export const mihomoWorkDir = () => root
  export const mihomoProfileWorkDir = (id) => join(root, 'work-' + (id || 'default'))
  export const mihomoWorkConfigPath = (id) =>
    id === 'work' ? join(root, 'work-config.yaml') : join(root, 'work-' + id, 'config.yaml')
`
const templateStub = `
  export const defaultConfig = { language: 'en-US' }
  export const defaultControledMihomoConfig = {
    mode: 'rule',
    dns: { enable: false, ipv6: false },
    sniffer: { enable: false }
  }
`
const axiosStub = `
  export default {
    get: (...args) => globalThis.configTestAxios(...args)
  }
`
const profileConfigStub = `
  export const getProfileConfig = async () => globalThis.configTestProfile.config
  export const getProfile = async (id) => structuredClone(globalThis.configTestProfile.profiles[id] || {})
  export const getProfileItem = async (id) => globalThis.configTestProfile.items[id]
`

const hooks = registerHooks({
  resolve(specifier, context, next) {
    const parent = context.parentURL || ''
    if (
      parent.endsWith('/config/app.ts') ||
      parent.endsWith('/config/controledMihomo.ts') ||
      parent.endsWith('/config/override.ts') ||
      parent.endsWith('/core/factory.ts')
    ) {
      if (specifier === '../utils/dirs')
        return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(dirsStub) }
      if (specifier === '../utils/template')
        return {
          shortCircuit: true,
          url: 'data:text/javascript,' + encodeURIComponent(templateStub)
        }
      if (specifier === '../utils/merge') return next('../utils/merge.ts', context)
      if (specifier === './app') return next('./app.ts', context)
      if (specifier === './controledMihomo') return next('./controledMihomo.ts', context)
      if (specifier === '../core/factory') return next('../core/factory.ts', context)
      if (specifier === 'axios')
        return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(axiosStub) }
      if (specifier === '../config') {
        const configBridge = `
          export { getAppConfig } from '${new URL('../src/main/config/app.ts', import.meta.url)}'
          export { getControledMihomoConfig } from '${new URL('../src/main/config/controledMihomo.ts', import.meta.url)}'
          export { getOverride, getOverrideConfig, getOverrideItem } from '${new URL('../src/main/config/override.ts', import.meta.url)}'
          ${profileConfigStub}
        `
        return {
          shortCircuit: true,
          url: 'data:text/javascript,' + encodeURIComponent(configBridge)
        }
      }
    }
    return next(specifier, context)
  }
})

await writeFile(join(dir, 'config.yaml'), yaml.stringify({ language: 'en-US' }))
await writeFile(
  join(dir, 'mihomo.yaml'),
  yaml.stringify({ mode: 'rule', dns: { enable: false, ipv6: false }, sniffer: { enable: false } })
)
await writeFile(join(dir, 'override.yaml'), yaml.stringify({ items: [] }))

globalThis.configTestProfile = {
  config: { current: 'p1', items: [{ id: 'p1', name: 'P1', type: 'local' }] },
  profiles: {
    p1: { 'proxy-groups': [{ name: 'ProxyA', url: 'https://a.invalid' }] },
    p2: { 'proxy-groups': [{ name: 'ProxyB', url: 'https://b.invalid' }] }
  },
  items: { p1: { id: 'p1', override: [] }, p2: { id: 'p2', override: [] } }
}

const appConfig = await import('../src/main/config/app.ts')
const controled = await import('../src/main/config/controledMihomo.ts')
const override = await import('../src/main/config/override.ts')
const factory = await import('../src/main/core/factory.ts')
hooks.deregister()

after(async () => {
  delete globalThis.configTestAxios
  delete globalThis.configTestProfile
  await rm(dir, { recursive: true, force: true, maxRetries: 5 })
})

test('concurrent patchAppConfig and patchControledMihomoConfig preserve every field atomically', async () => {
  await Promise.all([
    appConfig.patchAppConfig({ core: 'mihomo-alpha' }),
    appConfig.patchAppConfig({ autoSetDNS: false }),
    appConfig.patchAppConfig({ delayTestTimeout: 1234 })
  ])
  const savedApp = yaml.parse(await readFile(join(dir, 'config.yaml'), 'utf8'))
  assert.equal(savedApp.core, 'mihomo-alpha')
  assert.equal(savedApp.autoSetDNS, false)
  assert.equal(savedApp.delayTestTimeout, 1234)

  await Promise.all([
    controled.patchControledMihomoConfig({ mode: 'global' }, { skipGenerate: true }),
    controled.patchControledMihomoConfig({ 'mixed-port': 9999 }, { skipGenerate: true }),
    controled.patchControledMihomoConfig({ ipv6: true }, { skipGenerate: true })
  ])
  const savedMihomo = yaml.parse(await readFile(join(dir, 'mihomo.yaml'), 'utf8'))
  assert.equal(savedMihomo.mode, 'global')
  assert.equal(savedMihomo['mixed-port'], 9999)
  assert.equal(savedMihomo.ipv6, true)
})

test('addOverrideItem awaits local file write and preserves concurrent additions during slow remote download', async () => {
  await override.addOverrideItem({
    id: 'local1',
    name: 'Local 1',
    type: 'local',
    ext: 'yaml',
    file: 'rules:\n  - DOMAIN,example.com,DIRECT\n'
  })
  // Immediately readable because setOverride/writeAtomic was awaited.
  assert.match(await override.getOverride('local1', 'yaml'), /example\.com/)

  const started = Promise.withResolvers()
  const release = Promise.withResolvers()
  globalThis.configTestAxios = () => {
    started.resolve()
    return release.promise
  }

  const remoteAdd = override.addOverrideItem({
    id: 'remote1',
    name: 'Remote 1',
    type: 'remote',
    ext: 'yaml',
    url: 'https://example.invalid/ov.yaml'
  })
  await started.promise

  // Add another override while the remote download is in flight.
  await override.addOverrideItem({
    id: 'local2',
    name: 'Local 2',
    type: 'local',
    ext: 'yaml',
    file: 'dns:\n  enable: true\n'
  })
  release.resolve({ data: 'mode: direct\n' })
  await remoteAdd

  const cfg = await override.getOverrideConfig(true)
  assert.deepEqual(
    cfg.items.map((i) => i.id),
    ['local1', 'local2', 'remote1']
  )
  assert.equal(await override.getOverride('remote1', 'yaml'), 'mode: direct\n')
})

test('stageProfile keeps live work config and runtimeGroups intact on failure, and withRuntimePublish blocks concurrent generateProfile', async () => {
  await factory.generateProfile()
  const initialRev = factory.runtimeRevision
  assert.deepEqual(
    factory.runtimeGroups.map((g) => g.name),
    ['ProxyA']
  )
  const initialWork = await readFile(join(dir, 'work-config.yaml'), 'utf8')

  // Switch candidate to p2 and stage it; live config & metadata must not change yet.
  globalThis.configTestProfile.config.current = 'p2'
  const staged = await factory.stageProfile()
  assert.equal(existsSync(staged.temp), true)
  assert.equal(factory.runtimeRevision, initialRev)
  assert.deepEqual(
    factory.runtimeGroups.map((g) => g.name),
    ['ProxyA']
  )
  assert.equal(await readFile(join(dir, 'work-config.yaml'), 'utf8'), initialWork)

  // Discard failed validation: temp file removed, live config untouched.
  await factory.discardStagedProfile(staged)
  assert.equal(existsSync(staged.temp), false)
  assert.equal(factory.runtimeRevision, initialRev)

  // Validated stage: withRuntimePublish publishes p2 and blocks concurrent generateProfile until boot finishes.
  const staged2 = await factory.stageProfile()
  const insideBoot = Promise.withResolvers()
  const finishBoot = Promise.withResolvers()
  const events = []

  const publishing = factory.withRuntimePublish(staged2, async () => {
    events.push('boot-start')
    insideBoot.resolve()
    await finishBoot.promise
    // Even though p1 is set as current below, work-config.yaml must still be p2 until boot finishes!
    const liveDuringBoot = yaml.parse(await readFile(join(dir, 'work-config.yaml'), 'utf8'))
    assert.deepEqual(
      liveDuringBoot['proxy-groups'].map((g) => g.name),
      ['ProxyB']
    )
    events.push('boot-end')
  })

  await insideBoot.promise
  globalThis.configTestProfile.config.current = 'p1'
  const concurrentGen = factory.generateProfile().then(() => events.push('concurrent-gen'))
  await new Promise((resolve) => setTimeout(resolve, 20))
  finishBoot.resolve()
  await Promise.all([publishing, concurrentGen])

  assert.deepEqual(events, ['boot-start', 'boot-end', 'concurrent-gen'])
  assert.deepEqual(
    factory.runtimeGroups.map((g) => g.name),
    ['ProxyA']
  )
})

test('forced get*Config(true) serializes with patches and reset*ConfigCache reloads external disk writes', async () => {
  await appConfig.patchAppConfig({ core: 'mihomo' })
  // Interleave forced reads with patches: forced reads must never revert the in-memory cache.
  await Promise.all([
    appConfig.patchAppConfig({ core: 'mihomo-alpha' }),
    appConfig.getAppConfig(true),
    appConfig.patchAppConfig({ autoSetDNS: true }),
    appConfig.getAppConfig(true)
  ])
  const afterApp = await appConfig.getAppConfig()
  assert.equal(afterApp.core, 'mihomo-alpha')
  assert.equal(afterApp.autoSetDNS, true)

  // Simulate external restore writing directly to disk, then invalidating caches.
  await writeFile(join(dir, 'config.yaml'), yaml.stringify({ language: 'zh-CN', core: 'mihomo' }))
  await writeFile(
    join(dir, 'mihomo.yaml'),
    yaml.stringify({
      mode: 'direct',
      dns: { enable: true, ipv6: false },
      sniffer: { enable: false }
    })
  )
  await appConfig.resetAppConfigCache()
  await controled.resetControledMihomoConfigCache()
  assert.equal((await appConfig.getAppConfig()).language, 'zh-CN')
  assert.equal((await controled.getControledMihomoConfig()).mode, 'direct')
})

test('override.ts guards reorderOverrides, refresh resurrection, stale edits, ENOENT reads, and deleted-ID writes', async () => {
  // Missing file returns empty string instead of throwing ENOENT.
  assert.equal(await override.getOverride('nonexistent-ov', 'yaml'), '')
  // Writing to a deleted/nonexistent override ID rejects.
  await assert.rejects(override.setOverride('nonexistent-ov', 'yaml', 'rules: []'), /not found/)

  // Add two items without explicit IDs concurrently -> collision-proof unique IDs.
  await Promise.all([
    override.addOverrideItem({ name: 'Auto A', type: 'local', ext: 'yaml', file: 'rules: []' }),
    override.addOverrideItem({ name: 'Auto B', type: 'local', ext: 'yaml', file: 'rules: []' })
  ])
  const added = (await override.getOverrideConfig(true)).items.filter((i) =>
    i.name.startsWith('Auto ')
  )
  assert.equal(added.length, 2)
  assert.notEqual(added[0].id, added[1].id)

  // reorderOverrides preserves newly added items and drops unknown/duplicate IDs.
  const allIds = (await override.getOverrideConfig(true)).items.map((i) => i.id)
  const reversedSubset = [allIds[allIds.length - 1], 'ghost', allIds[0], allIds[0]]
  await override.reorderOverrides(reversedSubset)
  const reorderedIds = (await override.getOverrideConfig(true)).items.map((i) => i.id)
  assert.equal(reorderedIds[0], allIds[allIds.length - 1])
  assert.equal(reorderedIds[1], allIds[0])
  assert.equal(reorderedIds.length, allIds.length)
  assert.equal(reorderedIds.includes('ghost'), false)

  // Slow remote refresh of an override that is deleted mid-flight must NOT resurrect it.
  const started = Promise.withResolvers()
  const release = Promise.withResolvers()
  globalThis.configTestAxios = () => {
    started.resolve()
    return release.promise
  }
  const existing = (await override.getOverrideConfig(true)).items.find((i) => i.id === 'remote1')
  assert.ok(existing)
  const refresh = override.addOverrideItem({ ...existing })
  await started.promise
  await override.removeOverrideItem('remote1')
  release.resolve({ data: 'mode: rule\n' })
  await refresh
  assert.equal(
    (await override.getOverrideConfig(true)).items.some((i) => i.id === 'remote1'),
    false
  )
})

test('withRuntimePublish rebuilds staged profile if generateProfile updated runtimeRevision in between', async () => {
  globalThis.configTestProfile.config.current = 'p1'
  await factory.generateProfile()
  // Stage p1 first, then simulate an intervening config change + generateProfile to p2.
  const staleStaged = await factory.stageProfile()
  globalThis.configTestProfile.config.current = 'p2'
  await factory.generateProfile()
  assert.deepEqual(
    factory.runtimeGroups.map((g) => g.name),
    ['ProxyB']
  )

  // Publishing the stale staged profile must detect baseRevision drift and rebuild p2 instead of reverting to p1.
  await factory.withRuntimePublish(staleStaged, async () => {
    const live = yaml.parse(await readFile(join(dir, 'work-config.yaml'), 'utf8'))
    assert.deepEqual(
      live['proxy-groups'].map((g) => g.name),
      ['ProxyB']
    )
  })
  assert.deepEqual(
    factory.runtimeGroups.map((g) => g.name),
    ['ProxyB']
  )
})
