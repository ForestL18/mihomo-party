import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  cloneValue,
  deepEqual,
  diffFields,
  rebaseDraft,
  reconcileAfterSave
} from '@renderer/utils/draft'
import { useUnsavedChanges } from './use-unsaved-changes'

export interface SaveExecutionContext<T extends Record<string, unknown>> {
  baseline: T
  draft: T
  dirtyKeys: ReadonlySet<keyof T>
}

export interface SaveExecutionResult<T extends Record<string, unknown>> {
  failedKeys?: Iterable<keyof T>
  committedValues?: Partial<T>
  toastMessage?: string
  skipToast?: boolean
}

export interface UseFormDraftReturn<T extends Record<string, unknown>> {
  draft: T
  baseline: T
  dirtyFields: Set<keyof T>
  dirtyCount: number
  dirty: boolean
  saving: boolean
  setField: <K extends keyof T>(key: K, value: T[K]) => void
  patchDraft: (partial: Partial<T>) => void
  discard: () => void
  runSave: (
    executor: (ctx: SaveExecutionContext<T>) => Promise<SaveExecutionResult<T> | void>
  ) => Promise<boolean>
}

export function useFormDraft<T extends Record<string, unknown>>(params: {
  serverState: T
  ready: boolean
}): UseFormDraftReturn<T> {
  const { serverState, ready } = params
  const { showSavedToast } = useUnsavedChanges()
  const [baseline, setBaseline] = useState<T>(() => cloneValue(serverState))
  const [draft, setDraft] = useState<T>(() => cloneValue(serverState))
  const [saving, setSaving] = useState(false)

  const initializedRef = useRef(ready)
  const baselineRef = useRef<T>(baseline)
  const draftRef = useRef<T>(draft)
  const savingRef = useRef(false)
  const editedDuringSaveRef = useRef<Set<keyof T>>(new Set())
  const latestServerRef = useRef<T>(serverState)
  latestServerRef.current = serverState

  const serverKey = JSON.stringify(serverState)

  useEffect(() => {
    if (!ready) return
    if (!initializedRef.current) {
      const next = cloneValue(latestServerRef.current)
      initializedRef.current = true
      baselineRef.current = next
      draftRef.current = cloneValue(next)
      setBaseline(next)
      setDraft(cloneValue(next))
      return
    }
    if (savingRef.current) return
    const { nextBaseline, nextDraft } = rebaseDraft(
      baselineRef.current,
      draftRef.current,
      latestServerRef.current
    )
    if (!deepEqual(nextBaseline, baselineRef.current)) {
      baselineRef.current = nextBaseline
      setBaseline(nextBaseline)
    }
    if (!deepEqual(nextDraft, draftRef.current)) {
      draftRef.current = nextDraft
      setDraft(nextDraft)
    }
  }, [ready, serverKey, saving])

  const setField = useCallback(<K extends keyof T>(key: K, value: T[K]): void => {
    const next = { ...draftRef.current, [key]: value }
    draftRef.current = next
    if (savingRef.current) {
      editedDuringSaveRef.current.add(key)
    }
    setDraft(next)
  }, [])

  const patchDraft = useCallback((partial: Partial<T>): void => {
    const next = { ...draftRef.current, ...partial }
    draftRef.current = next
    if (savingRef.current) {
      for (const key of Object.keys(partial) as (keyof T)[]) {
        editedDuringSaveRef.current.add(key)
      }
    }
    setDraft(next)
  }, [])

  const discard = useCallback((): void => {
    if (savingRef.current) return
    const next = cloneValue(baselineRef.current)
    draftRef.current = next
    setDraft(next)
  }, [])

  const runSave = useCallback(
    async (
      executor: (ctx: SaveExecutionContext<T>) => Promise<SaveExecutionResult<T> | void>
    ): Promise<boolean> => {
      if (savingRef.current) return false
      const saveBaseline = cloneValue(baselineRef.current)
      const saveDraft = cloneValue(draftRef.current)
      const dirtyKeys = diffFields(saveBaseline, saveDraft)
      if (dirtyKeys.length === 0) return false

      savingRef.current = true
      editedDuringSaveRef.current = new Set()
      setSaving(true)

      try {
        const result = await executor({
          baseline: saveBaseline,
          draft: saveDraft,
          dirtyKeys: new Set(dirtyKeys)
        })
        const failedSet = new Set<keyof T>(result?.failedKeys ?? [])
        const { nextBaseline, nextDraft } = reconcileAfterSave({
          prevBaseline: baselineRef.current,
          currentDraft: draftRef.current,
          saveDraft,
          dirtyKeys,
          editedDuringSave: editedDuringSaveRef.current,
          failedKeys: failedSet,
          committedValues: result?.committedValues
        })
        baselineRef.current = nextBaseline
        draftRef.current = nextDraft
        setBaseline(nextBaseline)
        setDraft(nextDraft)
        if (failedSet.size === 0 && !result?.skipToast) {
          showSavedToast(result?.toastMessage)
        }
        return failedSet.size === 0
      } catch {
        return false
      } finally {
        savingRef.current = false
        setSaving(false)
      }
    },
    [showSavedToast]
  )

  const dirtyKeys = useMemo(() => diffFields(baseline, draft), [baseline, draft])
  const dirtyFields = useMemo(() => new Set<keyof T>(dirtyKeys), [dirtyKeys])

  return {
    draft,
    baseline,
    dirtyFields,
    dirtyCount: dirtyKeys.length,
    dirty: dirtyKeys.length > 0,
    saving,
    setField,
    patchDraft,
    discard,
    runSave
  }
}
