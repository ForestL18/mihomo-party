/* eslint-disable @typescript-eslint/explicit-function-return-type */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { dirname, resolve } from 'node:path'

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      (specifier.startsWith('./') || specifier.startsWith('../')) &&
      !/\.[a-z]+$/i.test(specifier) &&
      context.parentURL?.startsWith('file:')
    ) {
      const base = dirname(fileURLToPath(context.parentURL))
      const tsPath = resolve(base, `${specifier}.ts`)
      if (existsSync(tsPath)) {
        return { shortCircuit: true, url: pathToFileURL(tsPath).href }
      }
    }
    return nextResolve(specifier, context)
  }
})

const {
  deepEqual,
  diffFields,
  rebaseDraft,
  reconcileAfterSave,
  parsePortInput,
  parsePositiveIntInput,
  parseOptionalPositiveIntInput
} = await import('../src/renderer/src/utils/draft.ts')

const { buildMihomoServerState, validateMihomoDraft, planMihomoSave } = await import(
  '../src/renderer/src/utils/mihomo-draft.ts'
)

const {
  buildSettingsServerState,
  validateSettingsDraft,
  planSubStoreSideEffects,
  planSettingsSave,
  applyShortcutChanges
} = await import('../src/renderer/src/utils/settings-draft.ts')

test('deepEqual and diffFields handle primitives, arrays, objects, and undefined keys', () => {
  assert.equal(deepEqual({ a: 1, b: undefined }, { a: 1 }), true)
  assert.equal(deepEqual(['a', 'b'], ['a', 'b']), true)
  assert.equal(deepEqual(['a', 'b'], ['b', 'a']), false)

  const base = { host: '127.0.0.1', bypass: ['localhost'], mode: 'manual' }
  const edited = { host: '127.0.0.1', bypass: ['localhost', '10.*'], mode: 'manual' }
  assert.deepEqual(diffFields(base, edited), ['bypass'])

  const reverted = { host: '127.0.0.1', bypass: ['localhost'], mode: 'manual' }
  assert.deepEqual(diffFields(base, reverted), [])
})

test('rebaseDraft adopts untouched server updates while preserving locally edited fields', () => {
  const prevBaseline = { a: '1', b: '2', c: ['x'] }
  const prevDraft = { a: '1-edited', b: '2', c: ['x'] }
  const nextServer = { a: '1', b: '2-from-tray', c: ['x', 'y'] }

  const { nextBaseline, nextDraft } = rebaseDraft(prevBaseline, prevDraft, nextServer)
  assert.deepEqual(nextBaseline, nextServer)
  assert.deepEqual(nextDraft, { a: '1-edited', b: '2-from-tray', c: ['x', 'y'] })
  assert.deepEqual(diffFields(nextBaseline, nextDraft), ['a'])

  // When server converges to the same value as local draft, field becomes clean
  const converged = rebaseDraft(prevBaseline, prevDraft, {
    a: '1-edited',
    b: '2-from-tray',
    c: ['x', 'y']
  })
  assert.deepEqual(diffFields(converged.nextBaseline, converged.nextDraft), [])
})

test('reconcileAfterSave preserves edits made during save, applies committed normalization, and retains failed keys', () => {
  const prevBaseline = { a: 'oldA', b: 'oldB', c: 'oldC', d: 'oldD' }
  const saveDraft = { a: 'newA', b: '  3 ', c: 'newC', d: 'newD' }
  // User edited `a` again while save was in flight
  const currentDraft = { a: 'newerA-in-flight', b: '  3 ', c: 'newC', d: 'newD' }

  const { nextBaseline, nextDraft } = reconcileAfterSave({
    prevBaseline,
    currentDraft,
    saveDraft,
    dirtyKeys: ['a', 'b', 'c', 'd'],
    editedDuringSave: new Set(['a']),
    failedKeys: new Set(['d']),
    committedValues: { b: '5' }
  })

  // a succeeded as newA, but user edited it in-flight -> baseline=newA, draft=newerA-in-flight (still dirty)
  assert.equal(nextBaseline.a, 'newA')
  assert.equal(nextDraft.a, 'newerA-in-flight')
  // b succeeded and was normalized to '5' -> both baseline and draft become '5' (clean)
  assert.equal(nextBaseline.b, '5')
  assert.equal(nextDraft.b, '5')
  // c succeeded normally -> clean
  assert.equal(nextBaseline.c, 'newC')
  assert.equal(nextDraft.c, 'newC')
  // d failed -> baseline unchanged, draft preserved (still dirty)
  assert.equal(nextBaseline.d, 'oldD')
  assert.equal(nextDraft.d, 'newD')

  assert.deepEqual(diffFields(nextBaseline, nextDraft).sort(), ['a', 'd'])
})

test('numeric validation helpers reject NaN, negatives, floats, and out-of-range ports', () => {
  assert.equal(parsePortInput('0'), 0)
  assert.equal(parsePortInput('7890'), 7890)
  assert.equal(parsePortInput('65535'), 65535)
  assert.equal(parsePortInput('65536'), null)
  assert.equal(parsePortInput('-1'), null)
  assert.equal(parsePortInput(''), null)
  assert.equal(parsePortInput('12.3'), null)

  assert.equal(parsePositiveIntInput('1'), 1)
  assert.equal(parsePositiveIntInput('0'), null)
  assert.equal(parsePositiveIntInput('abc'), null)

  assert.deepEqual(parseOptionalPositiveIntInput(''), { valid: true, value: undefined })
  assert.deepEqual(parseOptionalPositiveIntInput('  '), { valid: true, value: undefined })
  assert.deepEqual(parseOptionalPositiveIntInput('50'), { valid: true, value: 50 })
  assert.deepEqual(parseOptionalPositiveIntInput('0'), { valid: false, value: undefined })
})

test('mihomo-draft validates platform ports and plans minimal diff patches and side effects', () => {
  const base = buildMihomoServerState(
    { core: 'mihomo', maxLogDays: 7 },
    { 'mixed-port': 7890, 'socks-port': 7891, port: 7892, profile: { 'store-selected': true } }
  )

  // Invalid port on linux
  const bad = validateMihomoDraft({ ...base, tproxyPort: '70000' }, 'linux')
  assert.equal(bad.valid, false)
  assert.equal(bad.invalidFields.has('tproxyPort'), true)
  assert.equal(bad.errorKey, 'common.error.invalidPort')

  // Ignored tproxyPort on win32
  const winOk = validateMihomoDraft({ ...base, tproxyPort: '70000' }, 'win32')
  assert.equal(winOk.valid, true)

  // Only maxLogDays changed -> no core restart!
  const logOnlyPlan = planMihomoSave(base, { ...base, maxLogDays: '14' })
  assert.deepEqual(logOnlyPlan.appConfigPatch, { maxLogDays: 14 })
  assert.deepEqual(logOnlyPlan.controledPatch, {})
  assert.equal(logOnlyPlan.needsCoreRestart, false)
  assert.equal(logOnlyPlan.needsMixedPortSideEffects, false)

  // Mixed port + store-fake-ip + core changed -> single restart + mixed-port side effects + profile subfield only
  const multiPlan = planMihomoSave(base, {
    ...base,
    core: 'mihomo-alpha',
    mixedPort: '7899',
    storeFakeIp: true
  })
  assert.deepEqual(multiPlan.appConfigPatch, { core: 'mihomo-alpha' })
  assert.deepEqual(multiPlan.controledPatch, {
    'mixed-port': 7899,
    profile: { 'store-fake-ip': true }
  })
  assert.equal(multiPlan.needsCoreRestart, true)
  assert.equal(multiPlan.needsCoreChangedEvent, true)
  assert.equal(multiPlan.needsMixedPortSideEffects, true)
})

test('settings-draft validates crons, numbers, duplicate shortcuts, and plans diff-only side effects', () => {
  const base = buildSettingsServerState(
    {
      useSubStore: true,
      useCustomSubStore: false,
      subStoreHost: '127.0.0.1',
      showFloatingWindow: true,
      disableTray: true,
      autoQuitWithoutCore: true,
      autoQuitWithoutCoreDelay: 60,
      showWindowShortcut: 'Ctrl+Alt+W',
      triggerTunShortcut: 'Ctrl+Alt+T'
    },
    false,
    'linux'
  )

  // Duplicate shortcut detection
  const dup = validateSettingsDraft({ ...base, triggerTunShortcut: 'Ctrl+Alt+W' })
  assert.equal(dup.valid, false)
  assert.equal(dup.errorKey, 'common.error.duplicateShortcut')
  assert.equal(dup.invalidFields.has('showWindowShortcut'), true)
  assert.equal(dup.invalidFields.has('triggerTunShortcut'), true)

  // Invalid cron when built-in Sub-Store is active
  const badCron = validateSettingsDraft({ ...base, subStoreBackendSyncCron: 'not-a-cron' })
  assert.equal(badCron.valid, false)
  assert.equal(badCron.errorKey, 'common.error.invalidCron')

  // Turning off showFloatingWindow forces disableTray=false and restores tray
  const floatOffPlan = planSettingsSave(base, {
    ...base,
    showFloatingWindow: false,
    disableTray: true,
    useWindowFrame: true,
    autoQuitWithoutCoreDelay: '2'
  })
  assert.equal(floatOffPlan.appConfigPatch.disableTray, false)
  assert.equal(floatOffPlan.uiEffects.floatingWindow, 'close')
  assert.equal(floatOffPlan.uiEffects.tray, 'show')
  // useWindowFrame is deferred out of appConfigPatch until relaunch
  assert.equal('useWindowFrame' in floatOffPlan.appConfigPatch, false)
  assert.equal(floatOffPlan.useWindowFrameChanged, true)
  // Clamped delay reflected in patch & committedValues
  assert.equal(floatOffPlan.appConfigPatch.autoQuitWithoutCoreDelay, 5)
  assert.equal(floatOffPlan.committedValues.autoQuitWithoutCoreDelay, '5')

  // Unrelated change does not trigger Sub-Store or core restarts
  const lightPlan = planSettingsSave(base, { ...base, silentStart: true })
  assert.deepEqual(lightPlan.subStoreEffects, {
    stopFrontend: false,
    stopBackend: false,
    startFrontend: false,
    startBackend: false,
    notifyRestartRequired: false
  })
  assert.deepEqual(lightPlan.coreEffects, {
    needsControledAndRestart: false,
    needsCoreRestart: false
  })

  // Sub-Store host change restarts frontend + backend
  const hostEffects = planSubStoreSideEffects(base, { ...base, subStoreHost: '0.0.0.0' })
  assert.equal(hostEffects.startFrontend, true)
  assert.equal(hostEffects.startBackend, true)
  assert.equal(hostEffects.stopFrontend, false)
})

test('applyShortcutChanges handles 2-way swaps cleanly and rolls back on OS registration failure', async () => {
  const registered = new Map([
    ['showWindowShortcut', 'Ctrl+1'],
    ['triggerTunShortcut', 'Ctrl+2']
  ])
  const fakeRegister = async (oldAcc, newAcc, action) => {
    if (newAcc === '') {
      if (registered.get(action) === oldAcc) registered.delete(action)
      return true
    }
    for (const [otherAction, acc] of registered.entries()) {
      if (otherAction !== action && acc === newAcc) return false
    }
    if (newAcc === 'Ctrl+FAIL') return false
    registered.set(action, newAcc)
    return true
  }

  // 2-way swap Ctrl+1 <-> Ctrl+2 must succeed without false conflict
  const swapRes = await applyShortcutChanges(
    [
      { action: 'showWindowShortcut', oldValue: 'Ctrl+1', newValue: 'Ctrl+2' },
      { action: 'triggerTunShortcut', oldValue: 'Ctrl+2', newValue: 'Ctrl+1' }
    ],
    fakeRegister
  )
  assert.deepEqual(swapRes.failedActions, [])
  assert.deepEqual(swapRes.succeededPatch, {
    showWindowShortcut: 'Ctrl+2',
    triggerTunShortcut: 'Ctrl+1'
  })
  assert.equal(registered.get('showWindowShortcut'), 'Ctrl+2')
  assert.equal(registered.get('triggerTunShortcut'), 'Ctrl+1')

  // Failure during conflicting reassignment rolls back the temp-cleared old binding
  const failRes = await applyShortcutChanges(
    [
      { action: 'showWindowShortcut', oldValue: 'Ctrl+2', newValue: 'Ctrl+FAIL' },
      { action: 'triggerTunShortcut', oldValue: 'Ctrl+1', newValue: 'Ctrl+2' }
    ],
    fakeRegister
  )
  assert.deepEqual(failRes.failedActions, ['showWindowShortcut'])
  assert.deepEqual(failRes.succeededPatch, { triggerTunShortcut: 'Ctrl+2' })
})
