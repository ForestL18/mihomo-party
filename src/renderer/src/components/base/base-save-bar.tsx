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
          x: [0, -10, 10, -7, 7, -3, 3, 0],
          transition: { duration: 0.4 }
        })
      }
    }
  }, [shakeCount, showSaveBar, controls])

  const message = hasValidationError
    ? saveBar?.validationError
    : shakeActive
      ? t('common.unsavedChangesReminder')
      : t('common.unsavedChanges', { count: saveBar?.dirtyCount ?? 1 })

  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-3 z-30 flex justify-center px-3">
      <AnimatePresence mode="wait">
        {showSaveBar && saveBar ? (
          <motion.div
            key="save-bar"
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 20 }}
            transition={{ duration: 0.18 }}
            className="w-[min(100%,540px)]"
          >
            <motion.div
              animate={controls}
              className={`pointer-events-auto flex items-center justify-between gap-3 w-full px-4 py-2 rounded-xl backdrop-blur-md shadow-lg border transition-colors ${
                isAlert
                  ? 'bg-danger-50/95 dark:bg-danger-950/90 border-danger'
                  : 'bg-content1/95 border-divider'
              }`}
            >
              <div className="flex items-center gap-2 min-w-0">
                <span
                  className={`w-2 h-2 rounded-full shrink-0 ${isAlert ? 'bg-danger' : 'bg-primary'}`}
                />
                <span
                  className={`text-sm truncate ${
                    isAlert ? 'text-danger font-medium' : 'text-foreground'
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
        ) : toastMessage ? (
          <motion.div
            key="saved-toast"
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 12 }}
            transition={{ duration: 0.16 }}
            className="pointer-events-none flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-content1/95 backdrop-blur-md border border-success/40 shadow-md text-sm text-success-600 dark:text-success-400"
          >
            <MdCheckCircle className="text-base shrink-0" />
            <span>{toastMessage}</span>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  )
}

export default BaseSaveBar
