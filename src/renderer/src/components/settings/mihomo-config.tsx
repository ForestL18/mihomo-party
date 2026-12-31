import { Button, Input, SelectItem, Switch } from '@heroui/react'
import { platform } from '@renderer/utils/init'
import { invalidInputProps } from '@renderer/utils/form-style'
import { getGistUrl } from '@renderer/utils/ipc'
import { SettingsDraft } from '@renderer/utils/settings-draft'
import React from 'react'
import { useTranslation } from 'react-i18next'
import { BiCopy } from 'react-icons/bi'
import { MdDeleteForever } from 'react-icons/md'
import BaseSelect from '../base/base-select'
import SettingCard from '../base/base-setting-card'
import SettingItem from '../base/base-setting-item'

interface Props {
  draft: SettingsDraft
  dirtyFields: ReadonlySet<keyof SettingsDraft>
  invalidFields: ReadonlySet<keyof SettingsDraft>
  saving: boolean
  onFieldChange: <K extends keyof SettingsDraft>(key: K, value: SettingsDraft[K]) => void
  onRequireSave: () => void
}

const MihomoConfig: React.FC<Props> = ({
  draft,
  dirtyFields,
  invalidFields,
  saving,
  onFieldChange,
  onRequireSave
}) => {
  const { t } = useTranslation()

  return (
    <SettingCard>
      <SettingItem
        title={t('mihomo.memoryLimit')}
        help={t('mihomo.memoryLimitTooltip')}
        modified={dirtyFields.has('coreMemoryMiB')}
        divider
      >
        <BaseSelect
          disableAnimation
          isDisabled={saving}
          size="sm"
          className="w-[40%]"
          aria-label={t('mihomo.memoryLimit')}
          disallowEmptySelection
          selectedKeys={[String(draft.coreMemoryMiB)]}
          onSelectionChange={(keys) => {
            if (keys !== 'all' && keys.size && keys.currentKey !== undefined) {
              onFieldChange('coreMemoryMiB', Number(keys.currentKey))
            }
          }}
        >
          {[0, 128, 256, 512, 1024].map((size) => (
            <SelectItem key={String(size)}>
              {size ? size + ' MiB' : t('mihomo.memoryDefault')}
            </SelectItem>
          ))}
        </BaseSelect>
      </SettingItem>
      <SettingItem title={t('mihomo.userAgent')} modified={dirtyFields.has('userAgent')} divider>
        <Input
          size="sm"
          className="w-[60%]"
          value={draft.userAgent}
          placeholder={t('mihomo.userAgentPlaceholder')}
          onValueChange={(v) => onFieldChange('userAgent', v)}
        />
      </SettingItem>
      <SettingItem
        title={t('mihomo.delayTest.url')}
        modified={dirtyFields.has('delayTestUrl')}
        divider
      >
        <Input
          size="sm"
          className="w-[60%]"
          value={draft.delayTestUrl}
          placeholder={t('mihomo.delayTest.urlPlaceholder')}
          onValueChange={(v) => onFieldChange('delayTestUrl', v)}
        />
      </SettingItem>
      <SettingItem
        title={t('mihomo.delayTest.concurrency')}
        modified={dirtyFields.has('delayTestConcurrency')}
        divider
      >
        <Input
          type="number"
          size="sm"
          className="w-[60%]"
          {...invalidInputProps(invalidFields.has('delayTestConcurrency'))}
          value={draft.delayTestConcurrency}
          placeholder={t('mihomo.delayTest.concurrencyPlaceholder')}
          onValueChange={(v) => onFieldChange('delayTestConcurrency', v)}
        />
      </SettingItem>
      <SettingItem
        title={t('mihomo.delayTest.timeout')}
        modified={dirtyFields.has('delayTestTimeout')}
        divider
      >
        <Input
          type="number"
          size="sm"
          className="w-[60%]"
          {...invalidInputProps(invalidFields.has('delayTestTimeout'))}
          value={draft.delayTestTimeout}
          placeholder={t('mihomo.delayTest.timeoutPlaceholder')}
          onValueChange={(v) => onFieldChange('delayTestTimeout', v)}
        />
      </SettingItem>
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
        divider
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
      <SettingItem
        title={t('mihomo.proxyColumns.title')}
        modified={dirtyFields.has('proxyCols')}
        divider
      >
        <BaseSelect
          disableAnimation
          isDisabled={saving}
          classNames={{ trigger: 'data-[hover=true]:bg-default-200' }}
          className="w-[150px]"
          size="sm"
          selectedKeys={new Set([draft.proxyCols])}
          aria-label={t('mihomo.proxyColumns.title')}
          disallowEmptySelection={true}
          onSelectionChange={(v) => {
            if (v.currentKey) {
              onFieldChange('proxyCols', v.currentKey as 'auto' | '1' | '2' | '3' | '4')
            }
          }}
        >
          <SelectItem key="auto">{t('mihomo.proxyColumns.auto')}</SelectItem>
          <SelectItem key="1">{t('mihomo.proxyColumns.one')}</SelectItem>
          <SelectItem key="2">{t('mihomo.proxyColumns.two')}</SelectItem>
          <SelectItem key="3">{t('mihomo.proxyColumns.three')}</SelectItem>
          <SelectItem key="4">{t('mihomo.proxyColumns.four')}</SelectItem>
        </BaseSelect>
      </SettingItem>
      {platform === 'win32' && (
        <SettingItem
          title={t('mihomo.cpuPriority.title')}
          modified={dirtyFields.has('mihomoCpuPriority')}
          divider
        >
          <BaseSelect
            disableAnimation
            isDisabled={saving}
            classNames={{ trigger: 'data-[hover=true]:bg-default-200' }}
            className="w-[150px]"
            size="sm"
            selectedKeys={new Set([draft.mihomoCpuPriority])}
            disallowEmptySelection={true}
            onSelectionChange={(v) => {
              if (v.currentKey) {
                onFieldChange('mihomoCpuPriority', v.currentKey as Priority)
              }
            }}
          >
            <SelectItem key="PRIORITY_HIGHEST">{t('mihomo.cpuPriority.realtime')}</SelectItem>
            <SelectItem key="PRIORITY_HIGH">{t('mihomo.cpuPriority.high')}</SelectItem>
            <SelectItem key="PRIORITY_ABOVE_NORMAL">
              {t('mihomo.cpuPriority.aboveNormal')}
            </SelectItem>
            <SelectItem key="PRIORITY_NORMAL">{t('mihomo.cpuPriority.normal')}</SelectItem>
            <SelectItem key="PRIORITY_BELOW_NORMAL">
              {t('mihomo.cpuPriority.belowNormal')}
            </SelectItem>
            <SelectItem key="PRIORITY_LOW">{t('mihomo.cpuPriority.low')}</SelectItem>
          </BaseSelect>
        </SettingItem>
      )}
      <SettingItem
        title={t('mihomo.workDir.title')}
        help={t('mihomo.workDir.tooltip')}
        modified={dirtyFields.has('diffWorkDir')}
        divider
      >
        <Switch
          size="sm"
          isDisabled={saving}
          isSelected={draft.diffWorkDir}
          onValueChange={(v) => onFieldChange('diffWorkDir', v)}
        />
      </SettingItem>
      <SettingItem title={t('mihomo.controlDns')} modified={dirtyFields.has('controlDns')} divider>
        <Switch
          size="sm"
          isDisabled={saving}
          isSelected={draft.controlDns}
          onValueChange={(v) => onFieldChange('controlDns', v)}
        />
      </SettingItem>
      <SettingItem
        title={t('mihomo.controlSniff')}
        modified={dirtyFields.has('controlSniff')}
        divider
      >
        <Switch
          size="sm"
          isDisabled={saving}
          isSelected={draft.controlSniff}
          onValueChange={(v) => onFieldChange('controlSniff', v)}
        />
      </SettingItem>
      <SettingItem
        title={t('mihomo.autoCloseConnection')}
        modified={dirtyFields.has('autoCloseConnection')}
        divider
      >
        <Switch
          size="sm"
          isDisabled={saving}
          isSelected={draft.autoCloseConnection}
          onValueChange={(v) => onFieldChange('autoCloseConnection', v)}
        />
      </SettingItem>
      <SettingItem title={t('mihomo.pauseSSID.title')} modified={dirtyFields.has('pauseSSID')} />
      <div className="flex flex-col items-stretch mt-2">
        {[...draft.pauseSSID, ''].map((ssid, index) => (
          <div key={index} className="flex mb-2">
            <Input
              size="sm"
              fullWidth
              placeholder="SSID"
              value={ssid || ''}
              onValueChange={(v) => {
                if (index === draft.pauseSSID.length) {
                  onFieldChange('pauseSSID', [...draft.pauseSSID, v])
                } else {
                  onFieldChange(
                    'pauseSSID',
                    draft.pauseSSID.map((a, i) => (i === index ? v : a))
                  )
                }
              }}
            />
            {index < draft.pauseSSID.length && (
              <Button
                className="ml-2"
                size="sm"
                variant="flat"
                color="warning"
                onPress={() =>
                  onFieldChange(
                    'pauseSSID',
                    draft.pauseSSID.filter((_, i) => i !== index)
                  )
                }
              >
                <MdDeleteForever className="text-lg" />
              </Button>
            )}
          </div>
        ))}
      </div>
    </SettingCard>
  )
}

export default MihomoConfig
