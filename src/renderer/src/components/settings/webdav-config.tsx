import React, { useEffect, useRef, useState } from 'react'
import SettingCard from '../base/base-setting-card'
import SettingItem from '../base/base-setting-item'
import { Button, Input } from '@heroui/react'
import {
  listWebdavBackups,
  patchAppConfig as patchAppConfigIpc,
  webdavBackup
} from '@renderer/utils/ipc'
import WebdavRestoreModal from './webdav-restore-modal'
import { useAppConfig } from '@renderer/hooks/use-app-config'
import { useTranslation } from 'react-i18next'

const WebdavConfig: React.FC = () => {
  const { t } = useTranslation()
  const { appConfig, patchAppConfig, mutateAppConfig } = useAppConfig()
  const { webdavUrl, webdavUsername, webdavPassword, webdavDir = 'mihomo-party' } = appConfig || {}
  const [backuping, setBackuping] = useState(false)
  const [restoring, setRestoring] = useState(false)
  const [filenames, setFilenames] = useState<string[]>([])
  const [restoreOpen, setRestoreOpen] = useState(false)

  const [webdav, setWebdav] = useState({ webdavUrl, webdavUsername, webdavPassword, webdavDir })
  const dirtyRef = useRef(false)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const latestWebdavRef = useRef(webdav)
  latestWebdavRef.current = webdav
  const patchAppConfigRef = useRef(patchAppConfig)
  patchAppConfigRef.current = patchAppConfig
  const inFlightPatchRef = useRef<Promise<void>>(Promise.resolve())

  useEffect(() => {
    if (appConfig && !dirtyRef.current) {
      setWebdav({
        webdavUrl: appConfig.webdavUrl,
        webdavUsername: appConfig.webdavUsername,
        webdavPassword: appConfig.webdavPassword,
        webdavDir: appConfig.webdavDir ?? 'mihomo-party'
      })
    }
  }, [appConfig])

  useEffect(() => {
    return (): void => {
      if (timerRef.current) {
        clearTimeout(timerRef.current)
        timerRef.current = null
        inFlightPatchRef.current = patchAppConfigRef.current(latestWebdavRef.current)
      }
    }
  }, [])

  const scheduleWebdavPatch = (next: typeof webdav): void => {
    dirtyRef.current = true
    setWebdav(next)
    latestWebdavRef.current = next
    if (timerRef.current) clearTimeout(timerRef.current)
    timerRef.current = setTimeout(() => {
      timerRef.current = null
      inFlightPatchRef.current = patchAppConfigRef.current(latestWebdavRef.current)
    }, 500)
  }

  const flushWebdavPatch = async (): Promise<void> => {
    if (timerRef.current) {
      clearTimeout(timerRef.current)
      timerRef.current = null
      const task = (async (): Promise<void> => {
        try {
          await patchAppConfigIpc(latestWebdavRef.current)
        } finally {
          await mutateAppConfig()
        }
      })()
      inFlightPatchRef.current = task.catch(() => {})
      await task
    } else {
      await inFlightPatchRef.current
    }
  }

  const handleBackup = async (): Promise<void> => {
    if (backuping || restoring) return
    setBackuping(true)
    try {
      await flushWebdavPatch()
      await webdavBackup()
      new window.Notification(t('webdav.notification.backupSuccess.title'), {
        body: t('webdav.notification.backupSuccess.body')
      })
    } catch (e) {
      alert(e)
    } finally {
      setBackuping(false)
    }
  }

  const handleRestore = async (): Promise<void> => {
    if (backuping || restoring) return
    try {
      setRestoring(true)
      await flushWebdavPatch()
      const filenames = await listWebdavBackups()
      setFilenames(filenames)
      setRestoreOpen(true)
    } catch (e) {
      alert(t('common.error.getBackupListFailed', { error: e }))
    } finally {
      setRestoring(false)
    }
  }
  return (
    <>
      {restoreOpen && (
        <WebdavRestoreModal filenames={filenames} onClose={() => setRestoreOpen(false)} />
      )}
      <SettingCard title={t('webdav.title')}>
        <SettingItem title={t('webdav.url')} divider>
          <Input
            size="sm"
            className="w-[60%]"
            value={webdav.webdavUrl}
            onValueChange={(v) => {
              scheduleWebdavPatch({ ...webdav, webdavUrl: v })
            }}
          />
        </SettingItem>
        <SettingItem title={t('webdav.dir')} divider>
          <Input
            size="sm"
            className="w-[60%]"
            value={webdav.webdavDir}
            onValueChange={(v) => {
              scheduleWebdavPatch({ ...webdav, webdavDir: v })
            }}
          />
        </SettingItem>
        <SettingItem title={t('webdav.username')} divider>
          <Input
            size="sm"
            className="w-[60%]"
            value={webdav.webdavUsername}
            onValueChange={(v) => {
              scheduleWebdavPatch({ ...webdav, webdavUsername: v })
            }}
          />
        </SettingItem>
        <SettingItem title={t('webdav.password')} divider>
          <Input
            size="sm"
            className="w-[60%]"
            type="password"
            value={webdav.webdavPassword}
            onValueChange={(v) => {
              scheduleWebdavPatch({ ...webdav, webdavPassword: v })
            }}
          />
        </SettingItem>
        <div className="flex justify0between">
          <Button isLoading={backuping} fullWidth size="sm" className="mr-1" onPress={handleBackup}>
            {t('webdav.backup')}
          </Button>
          <Button
            isLoading={restoring}
            fullWidth
            size="sm"
            className="ml-1"
            onPress={handleRestore}
          >
            {t('webdav.restore.title')}
          </Button>
        </div>
      </SettingCard>
    </>
  )
}

export default WebdavConfig
