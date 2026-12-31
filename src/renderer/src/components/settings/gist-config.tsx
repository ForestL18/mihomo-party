import { Button, Input } from '@heroui/react'
import { getGistUrl } from '@renderer/utils/ipc'
import { SettingsDraft } from '@renderer/utils/settings-draft'
import React from 'react'
import { useTranslation } from 'react-i18next'
import { BiCopy } from 'react-icons/bi'
import SettingCard from '../base/base-setting-card'
import SettingItem from '../base/base-setting-item'

interface Props {
  draft: SettingsDraft
  dirtyFields: ReadonlySet<keyof SettingsDraft>
  onFieldChange: <K extends keyof SettingsDraft>(key: K, value: SettingsDraft[K]) => void
  onRequireSave: () => void
}

const GistConfig: React.FC<Props> = ({ draft, dirtyFields, onFieldChange, onRequireSave }) => {
  const { t } = useTranslation()

  return (
    <SettingCard>
      <SettingItem
        title={t('mihomo.gist.title')}
        modified={dirtyFields.has('githubToken')}
        actions={
          <Button
            title={t('mihomo.gist.copyUrl')}
            isIconOnly
            size="sm"
            variant="light"
            onPress={async () => {
              if (dirtyFields.has('githubToken')) {
                onRequireSave()
                return
              }
              try {
                const url = await getGistUrl()
                if (url !== '') {
                  await navigator.clipboard.writeText(`${url}/raw/mihomo-party.yaml`)
                }
              } catch (e) {
                alert(e)
              }
            }}
          >
            <BiCopy className="text-lg" />
          </Button>
        }
      >
        <Input
          type="password"
          size="sm"
          className="w-[60%]"
          value={draft.githubToken}
          placeholder={t('mihomo.gist.token')}
          onValueChange={(v) => onFieldChange('githubToken', v)}
        />
      </SettingItem>
    </SettingCard>
  )
}

export default GistConfig
