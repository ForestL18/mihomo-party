/* global globalThis */
/* eslint-disable @typescript-eslint/explicit-function-return-type */
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

// Use the production config and scheduler with a disposable profile directory.
// Stub Electron, network requests and core lifecycle only.
const dependencies = `
  const fixture = () => globalThis.profileFixture
  export const getAppConfig = () => ({})
  export const getControledMihomoConfig = () => ({})
  export const profilePath = id => fixture().file(id)
  export const profileConfigPath = () => fixture().file('config')
  export const mihomoProfileWorkDir = id => fixture().file('work-' + id)
  export const mihomoWorkDir = () => fixture().directory
  export const hasRunningCore = () => fixture().running
  export const restartCore = async (options) => {
    const wasRunning = fixture().running
    await options?.beforeRestart?.()
    try {
      await fixture().restart(options)
    } catch (error) {
      if (options?.rollback) {
        await options.rollback()
        if (wasRunning && !fixture().running) await fixture().restart(options)
        else fixture().restores++
      }
      throw error
    }
  }
  export const generateProfile = () => fixture().restores++
  export const ensureBackendPort = () => 0
  export const defaultProfile = {}
  export default { get: (...args) => fixture().fetch(...args) }
`
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.endsWith('/profileUpdater.ts') && specifier === '../config/profile')
      return next(specifier + '.ts', context)
    if (context.parentURL?.endsWith('/config/profile.ts')) {
      if (specifier === '../core/profileUpdater') return next(specifier + '.ts', context)
      if (specifier === '../utils/yaml') return next(specifier + '.ts', context)
      if (specifier.startsWith('.') || specifier === 'axios') {
        return {
          url: 'data:text/javascript,' + encodeURIComponent(dependencies),
          shortCircuit: true
        }
      }
    }
    return next(specifier, context)
  }
})
const profiles = await import('../src/main/config/profile.ts')
const { clearProfileUpdaters, initProfileUpdater, removeProfileUpdater } = await import(
  '../src/main/core/profileUpdater.ts'
)
hooks.deregister()

const sub = {
  id: 'sub',
  name: 'Remote',
  url: 'https://example.invalid',
  type: 'remote',
  interval: 60
}
const other = { id: 'other', name: 'Local', type: 'local' }

async function fixture(t, interval = 60) {
  const directory = await mkdtemp(join(tmpdir(), 'party-profile-'))
  const timers = new Map()
  const state = {
    directory,
    file: (id) => join(directory, id + '.yaml'),
    calls: 0,
    restarts: 0,
    restores: 0,
    running: true,
    fetch: async () => {
      state.calls++
      return { headers: {}, data: 'unchanged' }
    },
    restart: async (options) => {
      assert.equal(options.throwOnError, true)
      state.restarts++
    },
    timers,
    fire() {
      assert.equal(timers.size, 1)
      const callback = timers.keys().next().value
      timers.delete(callback)
      return callback()
    }
  }
  globalThis.profileFixture = state
  t.mock.method(globalThis, 'setTimeout', (callback, delay) => {
    timers.set(callback, delay)
    return callback
  })
  t.mock.method(globalThis, 'clearTimeout', (timer) => timers.delete(timer))
  t.after(async () => {
    removeProfileUpdater(sub.id)
    delete globalThis.profileFixture
    await rm(directory, { recursive: true, force: true })
  })
  await writeFile(
    state.file('config'),
    JSON.stringify({ current: sub.id, items: [{ ...sub, interval }, other] })
  )
  await profiles.getProfileConfig(true)
  await writeFile(state.file(sub.id), 'unchanged')
  return state
}

test('resume only schedules updates and identical responses preserve connections', async (t) => {
  const state = await fixture(t)
  await initProfileUpdater(true)
  assert.equal(state.calls, 0)
  await state.fire()
  assert.equal(state.calls, 1)
  assert.equal(state.restarts, 0)
  state.fetch = async () => ({ headers: { 'profile-update-interval': '2' }, data: 'changed' })
  await state.fire()
  assert.equal(state.restarts, 1)
  assert.equal(await readFile(state.file(sub.id), 'utf8'), 'changed')
  assert.deepEqual([...state.timers.values()], [2 * 60 * 60_000])
})

test('cold start refreshes once and a failed periodic download gets another interval', async (t) => {
  const state = await fixture(t)
  await initProfileUpdater()
  assert.equal(state.calls, 1)
  state.fetch = async () => {
    throw new Error('offline')
  }
  await state.fire()
  assert.deepEqual([...state.timers.values()], [60 * 60_000])
})

test('30-day intervals are split into valid Node timers', async (t) => {
  const interval = 30 * 24 * 60
  const state = await fixture(t, interval)
  await initProfileUpdater(true)
  assert.deepEqual([...state.timers.values()], [0x7fffffff])
  await state.fire()
  assert.equal(state.calls, 0)
  assert.deepEqual([...state.timers.values()], [interval * 60_000 - 0x7fffffff])
  await state.fire()
  assert.equal(state.calls, 1)
})

for (const action of ['delete', 'disable']) {
  test(action + ' cancels the timer and ignores any late response', async (t) => {
    const state = await fixture(t)
    await initProfileUpdater(true)
    const started = Promise.withResolvers()
    const response = Promise.withResolvers()
    state.fetch = () => {
      started.resolve()
      return response.promise
    }
    const pending = state.fire()
    await started.promise
    if (action === 'delete') await profiles.removeProfileItem(sub.id)
    else await profiles.updateProfileItem({ ...sub, interval: 0 })
    response.resolve({ headers: {}, data: 'obsolete' })
    await pending
    assert.equal(state.timers.size, 0)
    const config = await profiles.getProfileConfig(true)
    if (action === 'delete') {
      assert.deepEqual(config, { current: other.id, items: [other] })
      await assert.rejects(readFile(state.file(sub.id)), { code: 'ENOENT' })
    } else {
      assert.equal(config.items[0].interval, 0)
      assert.equal(await readFile(state.file(sub.id), 'utf8'), 'unchanged')
    }
  })
}

test('failed validation rolls back selection, content and generated runtime', async (t) => {
  const state = await fixture(t)
  state.restart = async () => {
    throw new Error('invalid profile')
  }
  await assert.rejects(profiles.changeCurrentProfile(other.id), /invalid profile/)
  assert.equal((await profiles.getProfileConfig(true)).current, sub.id)
  await assert.rejects(profiles.setProfileStr(sub.id, 'broken'), /invalid profile/)
  assert.equal(await readFile(state.file(sub.id), 'utf8'), 'unchanged')
  assert.equal(state.restores, 2)
})

test('failed spawn restarts the original profile only when the previous core stopped', async (t) => {
  const state = await fixture(t)
  const selected = []
  state.restart = async () => {
    const { current } = await profiles.getProfileConfig()
    selected.push(current)
    if (current === other.id) {
      state.running = false
      throw new Error('spawn failed')
    }
    state.running = true
  }
  await assert.rejects(profiles.changeCurrentProfile(other.id), /spawn failed/)
  assert.deepEqual(selected, [other.id, sub.id])
  assert.equal(state.running, true)
})

test('a manual refresh uses the edited URL and cannot import a deleted subscription', async (t) => {
  const state = await fixture(t)
  await initProfileUpdater(true)
  const url = 'https://example.invalid/new'
  await profiles.updateProfileItem({ ...sub, url, interval: 0 })
  assert.equal(state.timers.size, 0)
  assert.equal(state.restarts, 0)
  state.fetch = async (requested) => {
    assert.equal(requested, url)
    state.calls++
    return { headers: {}, data: 'updated' }
  }
  await profiles.addProfileItem(sub)
  assert.equal(state.calls, 1)
  assert.equal(state.restarts, 1)
  assert.equal(state.timers.size, 0)
  assert.equal(await readFile(state.file(sub.id), 'utf8'), 'updated')
  await profiles.removeProfileItem(sub.id)
  await profiles.addProfileItem(sub)
  assert.equal(state.calls, 1)
  assert.deepEqual((await profiles.getProfileConfig(true)).items, [other])
})

test('only active override edits restart the core and invalid edits restore the previous timer', async (t) => {
  const state = await fixture(t)
  await initProfileUpdater(true)
  const oldTimer = [...state.timers.keys()][0]
  await profiles.updateProfileItem({ ...other, override: ['script'] })
  assert.equal(state.restarts, 0)
  state.restart = async () => {
    throw new Error('invalid override')
  }
  await assert.rejects(
    profiles.updateProfileItem({ ...sub, interval: 0, override: ['invalid'] }),
    /invalid override/
  )
  assert.equal(state.timers.has(oldTimer), true)
  assert.deepEqual(await profiles.getProfileItem(sub.id), sub)
  await state.fire()
  assert.equal(state.calls, 1)
})

test('failed deletion keeps the selected profile, file and refresh job', async (t) => {
  const state = await fixture(t)
  await initProfileUpdater(true)
  state.restart = async () => {
    throw new Error('broken replacement')
  }
  await assert.rejects(profiles.removeProfileItem(sub.id), /broken replacement/)
  assert.equal((await profiles.getProfileConfig(true)).current, sub.id)
  assert.equal(await readFile(state.file(sub.id), 'utf8'), 'unchanged')
  await state.fire()
  assert.equal(state.calls, 1)
})

test('local profile creation, import and editing retain file content', async (t) => {
  const state = await fixture(t)
  const created = await profiles.createProfile({ id: 'draft', type: 'local', file: 'draft text' })
  assert.equal(await profiles.getProfileStr(created.id), 'draft text')
  await writeFile(state.file('config'), 'items: []')
  await profiles.getProfileConfig(true)
  await profiles.addProfileItem({ name: 'New', type: 'local', file: 'rules: []' })
  const saved = await profiles.getProfileConfig(true)
  assert.equal(saved.items.length, 1)
  assert.equal(saved.current, saved.items[0].id)
  assert.equal(await profiles.getProfileStr(saved.current), 'rules: []')
  assert.equal(state.restarts, 1)
  await profiles.setProfileStr(saved.current, 'rules: []')
  assert.equal(state.restarts, 1)
  await profiles.setProfileStr(saved.current, 'rules: [MATCH,DIRECT]')
  assert.equal(state.restarts, 2)
})

test('a reorder queued during deletion cannot reinsert the removed profile', async (t) => {
  const state = await fixture(t)
  await initProfileUpdater(true)
  const staleOrder = [other.id, sub.id]
  let reorder
  state.restart = async () => {
    reorder = profiles.reorderProfiles(staleOrder)
  }
  await profiles.removeProfileItem(sub.id)
  assert.ok(reorder)
  await reorder
  assert.deepEqual(await profiles.getProfileConfig(true), { current: other.id, items: [other] })
  assert.equal(state.timers.size, 0)
  await assert.rejects(readFile(state.file(sub.id)), { code: 'ENOENT' })
})

test('a reorder during a failed switch preserves the rolled-back selection', async (t) => {
  const state = await fixture(t)
  let reorder
  state.restart = async () => {
    const { items } = await profiles.getProfileConfig()
    reorder = profiles.reorderProfiles(items.map((item) => item.id).reverse())
    throw new Error('invalid profile')
  }
  await assert.rejects(profiles.changeCurrentProfile(other.id), /invalid profile/)
  await reorder
  assert.deepEqual(await profiles.getProfileConfig(true), { current: sub.id, items: [other, sub] })
})

test('reordering preserves newer edits and imports and ignores unknown or repeated IDs', async (t) => {
  const state = await fixture(t)
  await profiles.updateProfileItem({ ...sub, name: 'Edited' })
  await profiles.addProfileItem({ name: 'Added', type: 'local', file: 'rules: []' })
  await profiles.reorderProfiles(['missing', other.id, other.id, sub.id])
  const config = await profiles.getProfileConfig(true)
  assert.equal(config.current, sub.id)
  assert.deepEqual(
    config.items.map((item) => item.name),
    [other.name, 'Edited', 'Added']
  )
  assert.equal(state.restarts, 0)
  assert.equal(state.timers.size, 1)
})

test('invalid server intervals preserve the saved interval and the next refresh', async (t) => {
  const state = await fixture(t, 90)
  await initProfileUpdater(true)
  for (const value of ['bad', '0', '-1', '2.5', '2h', '0x10', '1e2', '9999999999']) {
    state.fetch = async () => ({ headers: { 'profile-update-interval': value }, data: 'updated' })
    await state.fire()
    assert.equal((await profiles.getProfileConfig(true)).items[0].interval, 90, value)
    assert.deepEqual([...state.timers.values()], [90 * 60_000], value)
  }
  assert.equal(await readFile(state.file(sub.id), 'utf8'), 'updated')
})

test('valid server hours respect fixed intervals and still support long periods', async (t) => {
  const state = await fixture(t)
  state.fetch = async () => ({ headers: { 'profile-update-interval': ' 720 ' }, data: 'unchanged' })
  await profiles.updateProfileItem({ ...sub, allowFixedInterval: true })
  await state.fire()
  assert.deepEqual([...state.timers.values()], [60 * 60_000])
  await profiles.updateProfileItem({ ...sub, allowFixedInterval: false })
  await state.fire()
  assert.equal((await profiles.getProfileConfig(true)).items[0].interval, 720 * 60)
  assert.deepEqual([...state.timers.values()], [0x7fffffff])
  assert.equal(state.restarts, 0)
  clearProfileUpdaters()
  assert.equal(state.timers.size, 0)
})

test('clearProfileUpdaters aborts an in-flight initProfileUpdater loop without leaking timers', async (t) => {
  const state = await fixture(t)
  const started = Promise.withResolvers()
  const release = Promise.withResolvers()
  state.fetch = () => {
    state.calls++
    started.resolve()
    return release.promise
  }

  const initPromise = initProfileUpdater(false)
  await started.promise
  // Shutdown / restore clears updaters while cold-start refresh is still downloading.
  clearProfileUpdaters()
  release.resolve({ headers: {}, data: 'unchanged' })
  await initPromise
  assert.equal(state.timers.size, 0)
})

test('updateProfileItem preserves newer background refresh metadata and setProfileStr rejects deleted IDs', async (t) => {
  const state = await fixture(t)
  await initProfileUpdater(true)
  state.fetch = async () => ({
    headers: {
      'subscription-userinfo': 'upload=100; download=200; total=1000; expire=9999999',
      'profile-web-page-url': 'https://provider.example'
    },
    data: 'updated-yaml'
  })

  // Stale UI snapshot captured before background refresh ran.
  const staleSnapshot = { ...(await profiles.getProfileItem(sub.id)), name: 'Renamed By User' }
  await state.fire()
  const refreshed = await profiles.getProfileItem(sub.id)
  assert.equal(refreshed.extra?.upload, 100)
  assert.equal(refreshed.home, 'https://provider.example')

  // Submitting stale snapshot keeps the newer extra/home/updated while applying the rename.
  await profiles.updateProfileItem(staleSnapshot)
  const merged = await profiles.getProfileItem(sub.id)
  assert.equal(merged.name, 'Renamed By User')
  assert.equal(merged.extra?.upload, 100)
  assert.equal(merged.home, 'https://provider.example')
  assert.equal(merged.updated, refreshed.updated)

  // ENOENT read returns defaultProfile YAML; write to nonexistent ID rejects.
  assert.equal((await profiles.getProfileStr('missing-profile')).trim(), '{}')
  await assert.rejects(profiles.setProfileStr('missing-profile', 'rules: []'), /not found/)
})

test('addProfileItem ignores default ID, rolls back first-profile failure, and preserves concurrent rename while discarding URL change', async (t) => {
  const state = await fixture(t)
  // 1. default ID is a no-op
  await profiles.addProfileItem({ id: 'default', type: 'remote', url: 'https://example.invalid/d' })
  assert.equal(state.calls, 0)

  // 2. Concurrent rename + getProfileConfig(true) during in-flight refresh keeps rename and applies fetched content.
  const started = Promise.withResolvers()
  const response = Promise.withResolvers()
  state.fetch = () => {
    state.calls++
    started.resolve()
    return response.promise
  }
  const refreshing = profiles.addProfileItem(sub)
  await started.promise
  await profiles.updateProfileItem({ ...sub, name: 'Concurrent Rename' })
  await profiles.getProfileConfig(true)
  response.resolve({ headers: {}, data: 'fresh-content' })
  await refreshing
  const afterRename = await profiles.getProfileItem(sub.id)
  assert.equal(afterRename.name, 'Concurrent Rename')
  assert.equal(await readFile(state.file(sub.id), 'utf8'), 'fresh-content')

  // 3. Concurrent URL change during in-flight refresh discards the stale response.
  const started2 = Promise.withResolvers()
  const response2 = Promise.withResolvers()
  state.fetch = () => {
    started2.resolve()
    return response2.promise
  }
  const refreshing2 = profiles.addProfileItem(afterRename)
  await started2.promise
  await profiles.updateProfileItem({ ...afterRename, url: 'https://example.invalid/v2' })
  response2.resolve({ headers: {}, data: 'stale-v1-content' })
  await refreshing2
  assert.equal(await readFile(state.file(sub.id), 'utf8'), 'fresh-content')

  // 4. First-profile import failure rolls back profile.yaml and removes orphan profile file.
  await profiles.removeProfileItem(sub.id)
  await profiles.removeProfileItem(other.id)
  assert.equal((await profiles.getProfileConfig(true)).current, undefined)
  state.restart = async () => {
    throw new Error('invalid first profile')
  }
  await assert.rejects(
    profiles.addProfileItem({ type: 'local', name: 'First', file: 'broken: true' }),
    /invalid first profile/
  )
  const afterRollback = await profiles.getProfileConfig(true)
  assert.equal(afterRollback.current, undefined)
  assert.deepEqual(afterRollback.items, [])
})

test('getProfileConfig cold-cache read does not repopulate stale data after resetProfileConfigCache', async (t) => {
  await fixture(t)
  await profiles.resetProfileConfigCache()
  const [r1] = await Promise.all([profiles.getProfileConfig(), profiles.resetProfileConfigCache()])
  assert.ok(r1.items.length >= 1)
  await profiles.updateProfileItem({ ...sub, name: 'PostReset' })
  const r2 = await profiles.getProfileConfig()
  assert.equal(r2.items.find((i) => i.id === sub.id)?.name, 'PostReset')
})
