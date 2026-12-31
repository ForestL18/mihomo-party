import { Button, Input } from '@heroui/react'
import { listWebdavBackups, webdavBackup } from '@renderer/utils/ipc'
import { SettingsDraft } from '@renderer/utils/settings-draft'
import React, { useState } from 'react'
import { useTranslation } from 'react-i18next'
import SettingCard from '../base/base-setting-card'
import SettingItem from '../base/base-setting-item'
import WebdavRestoreModal from './webdav-restore-modal'

const WEBDAV_KEYS: (keyof SettingsDraft)[] = [
  'webdavUrl',
  'webdavDir',
  'webdavUsername',
  'webdavPassword'
]

interface Props {
  draft: SettingsDraft
  dirtyFields: ReadonlySet<keyof SettingsDraft>
  saving: boolean
  onFieldChange: <K extends keyof SettingsDraft>(key: K, value: SettingsDraft[K]) => void
  onRequireSave: () => void
}

const WebdavConfig: React.FC<Props> = ({
  draft,
  dirtyFields,
  saving,
  onFieldChange,
  onRequireSave
}) => {
  const { t } = useTranslation()
  const [backuping, setBackuping] = useState(false)
  const [restoring, setRestoring] = useState(false)
  const [filenames, setFilenames] = useState<string[]>([])
  const [restoreOpen, setRestoreOpen] = useState(false)

  const webdavDirty = WEBDAV_KEYS.some((k) => dirtyFields.has(k))

  const handleBackup = async (): Promise<void> => {
    if (webdavDirty) {
      onRequireSave()
      return
    }
    if (backuping || restoring || saving) return
    setBackuping(true)
    try {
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
    if (webdavDirty) {
      onRequireSave()
      return
    }
    if (backuping || restoring || saving) return
    try {
      setRestoring(true)
      const list = await listWebdavBackups()
      setFilenames(list)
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
      <SettingCard title={t('webdav.title')} modified={webdavDirty}>
        <SettingItem title={t('webdav.url')} modified={dirtyFields.has('webdavUrl')} divider>
          <Input
            size="sm"
            className="w-[60%]"
            value={draft.webdavUrl}
            onValueChange={(v) => onFieldChange('webdavUrl', v)}
          />
        </SettingItem>
        <SettingItem title={t('webdav.dir')} modified={dirtyFields.has('webdavDir')} divider>
          <Input
            size="sm"
            className="w-[60%]"
            value={draft.webdavDir}
            onValueChange={(v) => onFieldChange('webdavDir', v)}
          />
        </SettingItem>
        <SettingItem
          title={t('webdav.username')}
          modified={dirtyFields.has('webdavUsername')}
          divider
        >
          <Input
            size="sm"
            className="w-[60%]"
            value={draft.webdavUsername}
            onValueChange={(v) => onFieldChange('webdavUsername', v)}
          />
        </SettingItem>
        <SettingItem
          title={t('webdav.password')}
          modified={dirtyFields.has('webdavPassword')}
          divider
        >
          <Input
            size="sm"
            className="w-[60%]"
            type="password"
            value={draft.webdavPassword}
            onValueChange={(v) => onFieldChange('webdavPassword', v)}
          />
        </SettingItem>
        <div className="flex justify-between">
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
