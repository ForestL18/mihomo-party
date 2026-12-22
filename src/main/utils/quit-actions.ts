let pendingQuitAction: (() => void) | undefined

export function setQuitAction(action: () => void): void {
  pendingQuitAction = action
}

export function clearQuitAction(): void {
  pendingQuitAction = undefined
}

export function runQuitAction(): void {
  const action = pendingQuitAction
  pendingQuitAction = undefined
  action?.()
}
