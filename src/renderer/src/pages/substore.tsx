import { Button } from '@heroui/react'
import BasePage from '@renderer/components/base/base-page'
import { useAppConfig } from '@renderer/hooks/use-app-config'
import {
  subStoreFrontendPort,
  subStorePort,
  startSubStoreFrontendServer,
  startSubStoreBackendServer,
  stopSubStoreFrontendServer,
  stopSubStoreBackendServer,
  downloadSubStore
} from '@renderer/utils/ipc'
import React, { useCallback, useEffect, useState } from 'react'
import { HiExternalLink } from 'react-icons/hi'
import { useTranslation } from 'react-i18next'
import { IoMdCloudDownload } from 'react-icons/io'

let activeSubStoreUpdate: Promise<void> | undefined
const updateListeners = new Set<(updating: boolean, finished?: boolean) => void>()

function notifySubStoreUpdate(updating: boolean, finished = false): void {
  updateListeners.forEach((listener) => listener(updating, finished))
}

const SubStore: React.FC = () => {
  const { t } = useTranslation()
  const { appConfig } = useAppConfig()
  const { useCustomSubStore, customSubStoreUrl } = appConfig || {}
  const [backendPort, setBackendPort] = useState<number | undefined>()
  const [frontendPort, setFrontendPort] = useState<number | undefined>()
  const [isUpdating, setIsUpdating] = useState(() => Boolean(activeSubStoreUpdate))
  const [iframeKey, setIframeKey] = useState(0)

  const loadPorts = useCallback(async (isCancelled?: () => boolean): Promise<void> => {
    const [bPort, fPort] = await Promise.all([subStorePort(), subStoreFrontendPort()])
    if (isCancelled?.()) return
    setBackendPort(bPort)
    setFrontendPort(fPort)
  }, [])

  useEffect(() => {
    let cancelled = false
    const onUpdate = (updating: boolean, finished?: boolean): void => {
      if (cancelled) return
      if (finished) {
        void loadPorts(() => cancelled)
          .catch((error) => {
            if (!cancelled) alert(error)
          })
          .finally(() => {
            if (cancelled) return
            setIframeKey((k) => k + 1)
            setIsUpdating(false)
          })
      } else {
        setIsUpdating(updating)
      }
    }
    updateListeners.add(onUpdate)
    setIsUpdating(Boolean(activeSubStoreUpdate))
    if (!activeSubStoreUpdate) {
      void loadPorts(() => cancelled).catch((error) => {
        if (!cancelled) alert(error)
      })
    }
    return (): void => {
      cancelled = true
      updateListeners.delete(onUpdate)
    }
  }, [useCustomSubStore, loadPorts])

  return (
    <>
      <BasePage
        keepWindow={isUpdating}
        title={t('substore.title')}
        header={
          <div className="flex gap-2">
            <Button
              title={t('substore.checkUpdate')}
              isIconOnly
              size="sm"
              className="app-nodrag"
              variant="light"
              isLoading={isUpdating}
              isDisabled={isUpdating}
              onPress={async () => {
                if (activeSubStoreUpdate) return
                const run = Promise.resolve()
                  .then(async (): Promise<void> => {
                    try {
                      new Notification(t('substore.updating'))
                      notifySubStoreUpdate(true)
                      await downloadSubStore()
                      await stopSubStoreBackendServer()
                      await startSubStoreBackendServer()
                      await new Promise((resolve) => setTimeout(resolve, 1000))
                      await stopSubStoreFrontendServer()
                      await startSubStoreFrontendServer()
                      new Notification(t('substore.updateCompleted'))
                    } catch (e) {
                      new Notification(`${t('substore.updateFailed')}: ${e}`)
                    }
                  })
                  .finally(() => {
                    if (activeSubStoreUpdate === run) activeSubStoreUpdate = undefined
                    notifySubStoreUpdate(false, true)
                  })
                activeSubStoreUpdate = run
                await run
              }}
            >
              <IoMdCloudDownload className="text-lg" />
            </Button>

            <Button
              title={t('substore.openInBrowser')}
              isIconOnly
              size="sm"
              className="app-nodrag"
              variant="light"
              isDisabled={isUpdating || !frontendPort || (!useCustomSubStore && !backendPort)}
              onPress={() => {
                open(
                  `http://127.0.0.1:${frontendPort}?api=${useCustomSubStore ? customSubStoreUrl : `http://127.0.0.1:${backendPort}`}`
                )
              }}
            >
              <HiExternalLink className="text-lg" />
            </Button>
          </div>
        }
      >
        {!isUpdating && !!frontendPort && (useCustomSubStore || !!backendPort) && (
          <iframe
            key={iframeKey}
            className="w-full h-full"
            allow="clipboard-write; clipboard-read"
            src={`http://127.0.0.1:${frontendPort}?api=${useCustomSubStore ? customSubStoreUrl : `http://127.0.0.1:${backendPort}`}`}
          />
        )}
      </BasePage>
    </>
  )
}

export default SubStore
