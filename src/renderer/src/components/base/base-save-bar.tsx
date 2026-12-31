import { Button } from '@heroui/react'
import { useUnsavedChanges } from '@renderer/hooks/use-unsaved-changes'
import { AnimatePresence, motion, useAnimationControls } from 'framer-motion'
import React, { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { MdCheckCircle } from 'react-icons/md'

export interface PageSaveBarProps {
  dirty: boolean
  dirtyCount?: number
  saving?: boolean
  canSave?: boolean
  validationError?: string
  onSave: () => void | Promise<void>
  onDiscard: () => void
}

interface Props {
  saveBar?: PageSaveBarProps
}

const BaseSaveBar: React.FC<Props> = ({ saveBar }) => {
  const { t } = useTranslation()
  const { shakeCount, shakeActive, toastMessage } = useUnsavedChanges()
  const controls = useAnimationControls()
  const lastShakeCountRef = useRef(shakeCount)

  const showSaveBar = Boolean(saveBar && (saveBar.dirty || saveBar.saving))
  const hasValidationError = Boolean(
    saveBar && saveBar.canSave === false && saveBar.validationError
  )
  const isAlert = shakeActive || hasValidationError

  useEffect(() => {
    if (shakeCount !== lastShakeCountRef.current) {
      lastShakeCountRef.current = shakeCount
      if (showSaveBar) {
        void controls.start({
          scale: [1, 1.028, 1],
          transition: { duration: 0.36, ease: [0.22, 1, 0.36, 1] }
        })
      }
    }
  }, [shakeCount, showSaveBar, controls])

  const message = hasValidationError
    ? saveBar?.validationError
    : shakeActive
      ? t('common.unsavedChangesReminder')
      : t('common.unsavedChanges', { count: saveBar?.dirtyCount ?? 1 })

  const surfaceAlertClass = shakeActive
    ? 'border-warning/70 ring-2 ring-warning/35 shadow-[0_8px_28px_-4px_hsl(var(--heroui-warning)/0.28)]'
    : hasValidationError
      ? 'border-warning/60 ring-1 ring-warning/25 shadow-lg'
      : 'border-divider shadow-lg'

  return (
    <>
      <div className="pointer-events-none absolute inset-x-0 top-[61px] z-30 flex justify-center px-4">
        <AnimatePresence>
          {toastMessage && !showSaveBar ? (
            <motion.div
              key="saved-toast"
              role="status"
              aria-live="polite"
              initial={{ opacity: 0, y: -16, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -12, scale: 0.96 }}
              transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
              className="pointer-events-none flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-content1/95 backdrop-blur-md border border-success/50 ring-1 ring-success/15 shadow-lg text-sm font-medium text-success-600 dark:text-success-400"
            >
              <MdCheckCircle className="text-base shrink-0" />
              <span>{toastMessage}</span>
            </motion.div>
          ) : null}
        </AnimatePresence>
      </div>
      <div className="pointer-events-none absolute inset-x-0 bottom-4 z-30 flex justify-center px-4">
        <AnimatePresence>
          {showSaveBar && saveBar ? (
            <motion.div
              key="save-bar"
              initial={{ opacity: 0, y: 8, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 8, scale: 0.98 }}
              transition={{ duration: 0.16, ease: 'easeOut' }}
              className="w-[min(100%,540px)]"
            >
              <motion.div
                animate={controls}
                className={`pointer-events-auto flex items-center justify-between gap-3 w-full px-4 py-2 rounded-xl bg-content1/95 backdrop-blur-md border transition-all duration-200 ${surfaceAlertClass}`}
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span className="relative flex h-2 w-2 shrink-0">
                    {shakeActive && (
                      <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-warning opacity-75" />
                    )}
                    <span
                      className={`relative inline-flex h-2 w-2 rounded-full ${
                        isAlert ? 'bg-warning' : 'bg-primary'
                      }`}
                    />
                  </span>
                  <span
                    className={`text-sm truncate ${
                      isAlert
                        ? 'text-warning-600 dark:text-warning-400 font-medium'
                        : 'text-foreground'
                    }`}
                  >
                    {message}
                  </span>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <Button
                    size="sm"
                    variant="light"
                    isDisabled={saveBar.saving}
                    onPress={saveBar.onDiscard}
                  >
                    {t('common.discard')}
                  </Button>
                  <Button
                    size="sm"
                    color="primary"
                    isLoading={saveBar.saving}
                    isDisabled={saveBar.saving || saveBar.canSave === false}
                    onPress={() => {
                      void saveBar.onSave()
                    }}
                  >
                    {t('common.save')}
                  </Button>
                </div>
              </motion.div>
            </motion.div>
          ) : null}
        </AnimatePresence>
      </div>
    </>
  )
}

export default BaseSaveBar
