export function cloneValue<T>(value: T): T {
  return structuredClone(value)
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

export function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) {
      if (!deepEqual(a[i], b[i])) return false
    }
    return true
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)])
    for (const key of keys) {
      const av = a[key]
      const bv = b[key]
      if (av === undefined && bv === undefined) continue
      if (!deepEqual(av, bv)) return false
    }
    return true
  }
  return false
}

export function diffFields<T extends Record<string, unknown>>(baseline: T, draft: T): (keyof T)[] {
  const dirty: (keyof T)[] = []
  const keys = new Set([...Object.keys(baseline), ...Object.keys(draft)]) as Set<keyof T>
  for (const key of keys) {
    if (!deepEqual(baseline[key], draft[key])) {
      dirty.push(key)
    }
  }
  return dirty
}

export function rebaseDraft<T extends Record<string, unknown>>(
  prevBaseline: T,
  prevDraft: T,
  nextServer: T
): { nextBaseline: T; nextDraft: T } {
  const nextBaseline = cloneValue(nextServer)
  const nextDraft = cloneValue(nextServer)
  const keys = Object.keys(nextServer) as (keyof T)[]
  for (const key of keys) {
    if (!deepEqual(prevDraft[key], prevBaseline[key])) {
      nextDraft[key] = cloneValue(prevDraft[key])
    }
  }
  return { nextBaseline, nextDraft }
}

export function reconcileAfterSave<T extends Record<string, unknown>>(params: {
  prevBaseline: T
  currentDraft: T
  saveDraft: T
  dirtyKeys: Iterable<keyof T>
  editedDuringSave: ReadonlySet<keyof T>
  failedKeys?: ReadonlySet<keyof T>
  committedValues?: Partial<T>
}): { nextBaseline: T; nextDraft: T } {
  const {
    prevBaseline,
    currentDraft,
    saveDraft,
    dirtyKeys,
    editedDuringSave,
    failedKeys,
    committedValues
  } = params
  const nextBaseline = cloneValue(prevBaseline)
  const nextDraft = cloneValue(currentDraft)

  for (const key of dirtyKeys) {
    if (failedKeys?.has(key)) continue
    const committed =
      committedValues && Object.prototype.hasOwnProperty.call(committedValues, key)
        ? (committedValues[key] as T[keyof T])
        : saveDraft[key]
    nextBaseline[key] = cloneValue(committed)
    if (!editedDuringSave.has(key)) {
      nextDraft[key] = cloneValue(committed)
    }
  }

  return { nextBaseline, nextDraft }
}

export function parsePortInput(value: string): number | null {
  if (!/^\d+$/.test(value)) return null
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > 65535) return null
  return parsed
}

export function parsePositiveIntInput(value: string): number | null {
  if (!/^\d+$/.test(value)) return null
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed < 1) return null
  return parsed
}

export function parseOptionalPositiveIntInput(value: string): {
  valid: boolean
  value: number | undefined
} {
  const trimmed = value.trim()
  if (trimmed === '') return { valid: true, value: undefined }
  const parsed = parsePositiveIntInput(trimmed)
  if (parsed === null) return { valid: false, value: undefined }
  return { valid: true, value: parsed }
}
