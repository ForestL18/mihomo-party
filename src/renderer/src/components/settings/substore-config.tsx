import React, { useEffect, useRef, useState } from 'react'
import SettingCard from '@renderer/components/base/base-setting-card'
import SettingItem from '@renderer/components/base/base-setting-item'
import { Button, Input, Switch } from '@heroui/react'
import {
  patchAppConfig as patchAppConfigIpc,
  startSubStoreFrontendServer,
  startSubStoreBackendServer,
  stopSubStoreFrontendServer,
  stopSubStoreBackendServer
} from '@renderer/utils/ipc'
import { useAppConfig } from '@renderer/hooks/use-app-config'
import { isValidCron } from 'cron-validator'
import { useTranslation } from 'react-i18next'

const SubStoreConfig: React.FC = () => {
  const { t } = useTranslation()
  const { appConfig, patchAppConfig, mutateAppConfig } = useAppConfig()
  const {
    useSubStore = true,
    useCustomSubStore = false,
    useProxyInSubStore = false,
    subStoreHost = '127.0.0.1',
    customSubStoreUrl,
    subStoreBackendSyncCron,
    subStoreBackendDownloadCron,
    subStoreBackendUploadCron
  } = appConfig || {}

  const [customSubStoreUrlValue, setCustomSubStoreUrlValue] = useState(customSubStoreUrl)
  const customUrlTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const customUrlPendingRef = useRef<string | undefined>(undefined)
  const customUrlInFlightRef = useRef(0)
  const patchAppConfigRef = useRef(patchAppConfig)
  patchAppConfigRef.current = patchAppConfig
  const subStoreToggleQueueRef = useRef(Promise.resolve())
  const [busy, setBusy] = useState(false)
  const busyCountRef = useRef(0)

  const enqueueSubStoreAction = (action: () => Promise<void>): void => {
    busyCountRef.current++
    setBusy(true)
    const task = subStoreToggleQueueRef.current.then(async () => {
      try {
        await action()
      } catch (e) {
        alert(e)
      } finally {
        await mutateAppConfig()
        busyCountRef.current--
        if (busyCountRef.current === 0) setBusy(false)
      }
    })
    subStoreToggleQueueRef.current = task.catch(() => {})
  }

  useEffect(() => {
    if (
      !customUrlTimerRef.current &&
      customUrlInFlightRef.current === 0 &&
      customSubStoreUrl !== undefined
    ) {
      setCustomSubStoreUrlValue(customSubStoreUrl)
    }
  }, [customSubStoreUrl])
  useEffect(() => {
    return (): void => {
      if (customUrlTimerRef.current) {
        clearTimeout(customUrlTimerRef.current)
        customUrlTimerRef.current = null
        if (customUrlPendingRef.current !== undefined) {
          void patchAppConfigRef.current({ customSubStoreUrl: customUrlPendingRef.current })
          customUrlPendingRef.current = undefined
        }
      }
    }
  }, [])
  const setCustomSubStoreUrl = (v: string): void => {
    customUrlPendingRef.current = v
    if (customUrlTimerRef.current) clearTimeout(customUrlTimerRef.current)
    customUrlTimerRef.current = setTimeout(() => {
      customUrlTimerRef.current = null
      const pending = customUrlPendingRef.current
      customUrlPendingRef.current = undefined
      if (pending === undefined) return
      customUrlInFlightRef.current++
      void patchAppConfigRef.current({ customSubStoreUrl: pending }).finally(() => {
        customUrlInFlightRef.current--
      })
    }, 500)
  }
  const syncCron = subStoreBackendSyncCron ?? ''
  const downloadCron = subStoreBackendDownloadCron ?? ''
  const uploadCron = subStoreBackendUploadCron ?? ''
  const [subStoreBackendSyncCronValue, setSubStoreBackendSyncCronValue] = useState(syncCron)
  const [subStoreBackendDownloadCronValue, setSubStoreBackendDownloadCronValue] =
    useState(downloadCron)
  const [subStoreBackendUploadCronValue, setSubStoreBackendUploadCronValue] = useState(uploadCron)
  useEffect(() => {
    setSubStoreBackendSyncCronValue(syncCron)
  }, [syncCron])
  useEffect(() => {
    setSubStoreBackendDownloadCronValue(downloadCron)
  }, [downloadCron])
  useEffect(() => {
    setSubStoreBackendUploadCronValue(uploadCron)
  }, [uploadCron])
  return (
    <SettingCard title={t('substore.title')}>
      <SettingItem title={t('substore.enable')} divider={useSubStore}>
        <Switch
          size="sm"
          isDisabled={busy}
          isSelected={useSubStore}
          onValueChange={(v) => {
            enqueueSubStoreAction(async () => {
              await patchAppConfigIpc({ useSubStore: v })
              if (v) {
                await startSubStoreFrontendServer()
                await startSubStoreBackendServer()
              } else {
                await stopSubStoreFrontendServer()
                await stopSubStoreBackendServer()
              }
            })
          }}
        />
      </SettingItem>
      {useSubStore && (
        <>
          <SettingItem title={t('substore.defer')} help={t('substore.deferTooltip')} divider>
            <Switch
              size="sm"
              aria-label={t('substore.defer')}
              isSelected={appConfig?.deferSubStore === true}
              onValueChange={(value) => patchAppConfig({ deferSubStore: value })}
            />
          </SettingItem>
          <SettingItem title={t('substore.allowLan')} divider>
            <Switch
              size="sm"
              isDisabled={busy}
              isSelected={subStoreHost === '0.0.0.0'}
              onValueChange={(v) => {
                enqueueSubStoreAction(async () => {
                  await patchAppConfigIpc({ subStoreHost: v ? '0.0.0.0' : '127.0.0.1' })
                  await startSubStoreFrontendServer()
                  await startSubStoreBackendServer()
                })
              }}
            />
          </SettingItem>
          <SettingItem title={t('substore.useCustomBackend')} divider>
            <Switch
              size="sm"
              isDisabled={busy}
              isSelected={useCustomSubStore}
              onValueChange={(v) => {
                enqueueSubStoreAction(async () => {
                  await patchAppConfigIpc({ useCustomSubStore: v })
                  if (v) {
                    await stopSubStoreBackendServer()
                  } else {
                    await startSubStoreBackendServer()
                  }
                })
              }}
            />
          </SettingItem>
          {useCustomSubStore ? (
            <SettingItem title={t('substore.customBackendUrl.title')}>
              <Input
                size="sm"
                className="w-[60%]"
                value={customSubStoreUrlValue}
                placeholder={t('substore.customBackendUrl.placeholder')}
                onValueChange={(v: string) => {
                  setCustomSubStoreUrlValue(v)
                  setCustomSubStoreUrl(v)
                }}
              />
            </SettingItem>
          ) : (
            <>
              <SettingItem title={t('substore.useProxy')} divider>
                <Switch
                  size="sm"
                  isDisabled={busy}
                  isSelected={useProxyInSubStore}
                  onValueChange={(v) => {
                    enqueueSubStoreAction(async () => {
                      await patchAppConfigIpc({ useProxyInSubStore: v })
                      await startSubStoreBackendServer()
                    })
                  }}
                />
              </SettingItem>
              <SettingItem title={t('substore.sync.title')} divider>
                <div className="flex w-[60%] gap-2">
                  {subStoreBackendSyncCronValue !== syncCron && (
                    <Button
                      data-keep-window
                      size="sm"
                      color="primary"
                      onPress={async () => {
                        if (
                          !subStoreBackendSyncCronValue ||
                          isValidCron(subStoreBackendSyncCronValue)
                        ) {
                          try {
                            await patchAppConfigIpc({
                              subStoreBackendSyncCron: subStoreBackendSyncCronValue
                            })
                            new Notification(t('common.notification.restartRequired'))
                          } catch (e) {
                            alert(e)
                          } finally {
                            await mutateAppConfig()
                          }
                        } else {
                          alert(t('common.error.invalidCron'))
                        }
                      }}
                    >
                      {t('common.confirm')}
                    </Button>
                  )}
                  <Input
                    size="sm"
                    value={subStoreBackendSyncCronValue}
                    placeholder={t('substore.sync.placeholder')}
                    onValueChange={(v: string) => {
                      setSubStoreBackendSyncCronValue(v)
                    }}
                  />
                </div>
              </SettingItem>
              <SettingItem title={t('substore.restore.title')} divider>
                <div className="flex w-[60%] gap-2">
                  {subStoreBackendDownloadCronValue !== downloadCron && (
                    <Button
                      data-keep-window
                      size="sm"
                      color="primary"
                      onPress={async () => {
                        if (
                          !subStoreBackendDownloadCronValue ||
                          isValidCron(subStoreBackendDownloadCronValue)
                        ) {
                          try {
                            await patchAppConfigIpc({
                              subStoreBackendDownloadCron: subStoreBackendDownloadCronValue
                            })
                            new Notification(t('common.notification.restartRequired'))
                          } catch (e) {
                            alert(e)
                          } finally {
                            await mutateAppConfig()
                          }
                        } else {
                          alert(t('common.error.invalidCron'))
                        }
                      }}
                    >
                      {t('common.confirm')}
                    </Button>
                  )}
                  <Input
                    size="sm"
                    value={subStoreBackendDownloadCronValue}
                    placeholder={t('substore.restore.placeholder')}
                    onValueChange={(v: string) => {
                      setSubStoreBackendDownloadCronValue(v)
                    }}
                  />
                </div>
              </SettingItem>
              <SettingItem title={t('substore.backup.title')}>
                <div className="flex w-[60%] gap-2">
                  {subStoreBackendUploadCronValue !== uploadCron && (
                    <Button
                      data-keep-window
                      size="sm"
                      color="primary"
                      onPress={async () => {
                        if (
                          !subStoreBackendUploadCronValue ||
                          isValidCron(subStoreBackendUploadCronValue)
                        ) {
                          try {
                            await patchAppConfigIpc({
                              subStoreBackendUploadCron: subStoreBackendUploadCronValue
                            })
                            new Notification(t('common.notification.restartRequired'))
                          } catch (e) {
                            alert(e)
                          } finally {
                            await mutateAppConfig()
                          }
                        } else {
                          alert(t('common.error.invalidCron'))
                        }
                      }}
                    >
                      {t('common.confirm')}
                    </Button>
                  )}
                  <Input
                    size="sm"
                    value={subStoreBackendUploadCronValue}
                    placeholder={t('substore.backup.placeholder')}
                    onValueChange={(v: string) => {
                      setSubStoreBackendUploadCronValue(v)
                    }}
                  />
                </div>
              </SettingItem>
            </>
          )}
        </>
      )}
    </SettingCard>
  )
}

export default SubStoreConfig
