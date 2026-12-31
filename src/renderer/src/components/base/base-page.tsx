import { Button, Divider } from '@heroui/react'
import { useAppConfig } from '@renderer/hooks/use-app-config'
import { useUnsavedChanges } from '@renderer/hooks/use-unsaved-changes'
import { platform } from '@renderer/utils/init'
import { isAlwaysOnTop, setAlwaysOnTop } from '@renderer/utils/ipc'
import React, {
  forwardRef,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState
} from 'react'
import { RiPushpin2Fill, RiPushpin2Line } from 'react-icons/ri'
import { useTranslation } from 'react-i18next'
import BaseSaveBar, { PageSaveBarProps } from './base-save-bar'

export type { PageSaveBarProps }

interface Props {
  title?: React.ReactNode
  header?: React.ReactNode
  children?: React.ReactNode
  contentClassName?: string
  keepWindow?: boolean
  saveBar?: PageSaveBarProps
}
let saveOnTop = false

const BasePage = forwardRef<HTMLDivElement, Props>((props, ref) => {
  const { t } = useTranslation()
  const { appConfig } = useAppConfig()
  const { registerPageState, unregisterPageState } = useUnsavedChanges()
  const pageId = useId()
  const { useWindowFrame = false } = appConfig || {}
  const [overlayWidth, setOverlayWidth] = React.useState(0)
  const [onTop, setOnTop] = useState(saveOnTop)

  const updateAlwaysOnTop = async (): Promise<void> => {
    setOnTop(await isAlwaysOnTop())
    saveOnTop = await isAlwaysOnTop()
  }

  useEffect(() => {
    if (platform !== 'darwin' && !useWindowFrame) {
      try {
        // @ts-ignore windowControlsOverlay
        const windowControlsOverlay = window.navigator.windowControlsOverlay
        setOverlayWidth(window.innerWidth - windowControlsOverlay.getTitlebarAreaRect().width)
      } catch (e) {
        // ignore
      }
    }
  }, [])

  const { saveBar } = props
  useLayoutEffect(() => {
    if (saveBar) {
      registerPageState({
        id: pageId,
        dirty: saveBar.dirty,
        saving: Boolean(saveBar.saving),
        canSave: saveBar.canSave !== false,
        onSave: saveBar.onSave
      })
    } else {
      unregisterPageState(pageId)
    }
  }, [pageId, saveBar, registerPageState, unregisterPageState])

  useLayoutEffect(() => {
    return (): void => {
      unregisterPageState(pageId)
    }
  }, [pageId, unregisterPageState])

  const contentRef = useRef<HTMLDivElement>(null)
  useImperativeHandle(ref, () => {
    return contentRef.current as HTMLDivElement
  })

  const hasPendingSave = Boolean(saveBar?.dirty || saveBar?.saving)

  return (
    <div
      data-keep-window={Boolean(props.keepWindow || hasPendingSave) || undefined}
      ref={contentRef}
      className="relative w-full h-full overflow-hidden"
    >
      <div className="sticky top-0 z-40 h-[49px] w-full bg-background">
        <div className="app-drag p-2 flex justify-between h-[48px]">
          <div className="title h-full text-lg leading-[32px]">{props.title}</div>
          <div style={{ marginRight: overlayWidth }} className="header flex gap-1 h-full">
            {props.header}
            <Button
              size="sm"
              className="app-nodrag"
              isIconOnly
              title={t('common.pinWindow')}
              variant="light"
              color={onTop ? 'primary' : 'default'}
              onPress={async () => {
                await setAlwaysOnTop(!onTop)
                await updateAlwaysOnTop()
              }}
              startContent={
                onTop ? (
                  <RiPushpin2Fill className="text-lg" />
                ) : (
                  <RiPushpin2Line className="text-lg" />
                )
              }
            />
          </div>
        </div>

        <Divider />
      </div>
      <div
        style={saveBar ? { scrollbarGutter: 'stable' } : undefined}
        className={`content h-[calc(100vh-49px)] overflow-y-auto custom-scrollbar ${
          saveBar ? 'pb-20' : ''
        }`}
      >
        {props.children}
      </div>
      {saveBar && <BaseSaveBar saveBar={saveBar} />}
    </div>
  )
})

BasePage.displayName = 'BasePage'
export default BasePage
