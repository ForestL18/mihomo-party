import React, {
  createContext,
  ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState
} from 'react'
import { useBlocker, useLocation } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { platform } from '@renderer/utils/init'

export interface ActivePageState {
  id: string
  dirty: boolean
  saving: boolean
  canSave: boolean
  onSave: () => void | Promise<void>
}

interface UnsavedChangesContextType {
  registerPageState: (state: ActivePageState) => void
  unregisterPageState: (id: string) => void
  shakeCount: number
  shakeActive: boolean
  triggerShake: () => void
  toastMessage: string | null
  showSavedToast: (message?: string) => void
}

const UnsavedChangesContext = createContext<UnsavedChangesContextType | undefined>(undefined)

let escapeHandler: (() => boolean) | null = null

export function handleGlobalEscape(): boolean {
  return escapeHandler ? escapeHandler() : false
}

export const UnsavedChangesProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const { t } = useTranslation()
  const location = useLocation()
  const activePageRef = useRef<ActivePageState | null>(null)
  const [shakeCount, setShakeCount] = useState(0)
  const [shakeActive, setShakeActive] = useState(false)
  const [toastMessage, setToastMessage] = useState<string | null>(null)
  const shakeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const clearToast = useCallback((): void => {
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current)
      toastTimerRef.current = null
    }
    setToastMessage(null)
  }, [])

  const triggerShake = useCallback((): void => {
    setShakeCount((c) => c + 1)
    setShakeActive(true)
    if (shakeTimerRef.current) clearTimeout(shakeTimerRef.current)
    shakeTimerRef.current = setTimeout(() => {
      shakeTimerRef.current = null
      setShakeActive(false)
    }, 1400)
  }, [])

  const showSavedToast = useCallback(
    (message?: string): void => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current)
      setToastMessage(message || t('common.saved'))
      toastTimerRef.current = setTimeout(() => {
        toastTimerRef.current = null
        setToastMessage(null)
      }, 1800)
    },
    [t]
  )

  const registerPageState = useCallback(
    (state: ActivePageState): void => {
      activePageRef.current = state
      if (state.dirty) {
        clearToast()
      }
    },
    [clearToast]
  )

  const unregisterPageState = useCallback((id: string): void => {
    if (activePageRef.current?.id === id) {
      activePageRef.current = null
    }
  }, [])

  useEffect(() => {
    clearToast()
  }, [location.pathname, clearToast])

  useEffect(() => {
    return (): void => {
      if (shakeTimerRef.current) clearTimeout(shakeTimerRef.current)
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current)
    }
  }, [])

  const blocker = useBlocker(({ currentLocation, nextLocation }) => {
    if (currentLocation.pathname === nextLocation.pathname) return false
    const active = activePageRef.current
    return Boolean(active && (active.dirty || active.saving))
  })

  useEffect(() => {
    if (blocker.state === 'blocked') {
      blocker.reset()
      triggerShake()
    }
  }, [blocker, triggerShake])

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      const isSaveShortcut =
        (platform === 'darwin' ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey) &&
        !e.altKey &&
        !e.shiftKey &&
        e.key.toLowerCase() === 's'
      if (!isSaveShortcut) return
      if (
        e.defaultPrevented ||
        document.querySelector('[role="dialog"], [role="alertdialog"], .monaco-editor')
      ) {
        return
      }
      const active = activePageRef.current
      if (active && active.dirty && !active.saving) {
        e.preventDefault()
        if (active.canSave) {
          void active.onSave()
        } else {
          triggerShake()
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return (): void => {
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [triggerShake])

  useEffect(() => {
    escapeHandler = (): boolean => {
      const active = activePageRef.current
      if (active && (active.dirty || active.saving)) {
        triggerShake()
        return true
      }
      return false
    }
    return (): void => {
      escapeHandler = null
    }
  }, [triggerShake])

  return (
    <UnsavedChangesContext.Provider
      value={{
        registerPageState,
        unregisterPageState,
        shakeCount,
        shakeActive,
        triggerShake,
        toastMessage,
        showSavedToast
      }}
    >
      {children}
    </UnsavedChangesContext.Provider>
  )
}

export const useUnsavedChanges = (): UnsavedChangesContextType => {
  const context = useContext(UnsavedChangesContext)
  if (context === undefined) {
    throw new Error('useUnsavedChanges must be used within an UnsavedChangesProvider')
  }
  return context
}
