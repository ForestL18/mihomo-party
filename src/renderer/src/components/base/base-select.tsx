import React, { useCallback, useEffect, useRef } from 'react'
import { Select, SelectProps } from '@heroui/react'

function BaseSelect<T extends object = object>(props: SelectProps<T>): React.ReactElement {
  const { popoverProps, onOpenChange, ref, ...rest } = props
  const selectRef = useRef<HTMLSelectElement | null>(null)
  const triggerOutsideRef = useRef<Element | null>(null)
  const cleanupSuppressRef = useRef<(() => void) | null>(null)

  useEffect(() => {
    return (): void => {
      cleanupSuppressRef.current?.()
    }
  }, [])

  const mergedRef = useCallback(
    (node: HTMLSelectElement | null): void => {
      selectRef.current = node
      if (typeof ref === 'function') {
        ref(node)
      } else if (ref && 'current' in ref) {
        ;(ref as React.MutableRefObject<HTMLSelectElement | null>).current = node
      }
    },
    [ref]
  )

  const callerShouldClose = popoverProps?.shouldCloseOnInteractOutside
  const handleShouldCloseOnInteractOutside = useCallback(
    (element: Element): boolean => {
      const triggerEl = selectRef.current
        ?.closest('[data-slot="base"]')
        ?.querySelector('[data-slot="trigger"]')
      if (triggerEl && triggerEl.contains(element)) {
        triggerOutsideRef.current = triggerEl
        queueMicrotask(() => {
          if (triggerOutsideRef.current === triggerEl) {
            triggerOutsideRef.current = null
          }
        })
        return callerShouldClose ? callerShouldClose(element) : true
      }
      triggerOutsideRef.current = null
      return callerShouldClose ? callerShouldClose(element) : true
    },
    [callerShouldClose]
  )

  const handleOpenChange = useCallback(
    (isOpen: boolean): void => {
      if (!isOpen && triggerOutsideRef.current) {
        const triggerEl = triggerOutsideRef.current
        triggerOutsideRef.current = null
        cleanupSuppressRef.current?.()
        let timer: ReturnType<typeof setTimeout> | undefined
        const cleanup = (): void => {
          document.removeEventListener('click', onClickCapture, true)
          document.removeEventListener('pointerdown', cleanup, true)
          if (timer !== undefined) {
            clearTimeout(timer)
            timer = undefined
          }
          if (cleanupSuppressRef.current === cleanup) {
            cleanupSuppressRef.current = null
          }
        }
        const onClickCapture = (e: MouseEvent): void => {
          if (e.target instanceof Node && triggerEl.contains(e.target)) {
            e.stopPropagation()
            e.preventDefault()
          }
          cleanup()
        }
        document.addEventListener('click', onClickCapture, true)
        document.addEventListener('pointerdown', cleanup, true)
        timer = setTimeout(cleanup, 0)
        cleanupSuppressRef.current = cleanup
      }
      onOpenChange?.(isOpen)
    },
    [onOpenChange]
  )

  return (
    <Select
      {...rest}
      ref={mergedRef}
      onOpenChange={handleOpenChange}
      popoverProps={{
        ...popoverProps,
        shouldCloseOnInteractOutside: handleShouldCloseOnInteractOutside
      }}
    />
  )
}

export default BaseSelect
