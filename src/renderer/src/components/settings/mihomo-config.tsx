import { Button, Input, SelectItem, Switch } from '@heroui/react'
import { invalidInputProps } from '@renderer/utils/form-style'
import { platform } from '@renderer/utils/init'
import { copyEnv } from '@renderer/utils/ipc'
import { EnvTypeOption, normalizeEnvType, SettingsDraft } from '@renderer/utils/settings-draft'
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
}

const MihomoConfig: React.FC<Props> = ({
  draft,
  dirtyFields,
  invalidFields,
  saving,
  onFieldChange
}) => {
  const { t } = useTranslation()

  return (
    <>
      <SettingCard>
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
        <SettingItem title={t('mihomo.userAgent')} modified={dirtyFields.has('userAgent')} divider>
          <Input
            size="sm"
            className="w-[60%]"
            value={draft.userAgent}
            placeholder={t('mihomo.userAgentPlaceholder')}
            onValueChange={(v) => onFieldChange('userAgent', v)}
          />
        </SettingItem>
        <SettingItem title={t('mihomo.pauseSSID.title')} modified={dirtyFields.has('pauseSSID')} />
        <div className="flex flex-col items-stretch mt-2">
          {[...draft.pauseSSID, ''].map((ssid, index) => (
            <div key={index} className="flex mb-2 last:mb-0">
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

      <SettingCard>
        <SettingItem
          title={t('mihomo.controlDns')}
          modified={dirtyFields.has('controlDns')}
          divider
        >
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
          title={t('settings.envType')}
          modified={dirtyFields.has('envType')}
          actions={draft.envType.map((type) => (
            <Button
              key={type}
              title={type}
              isIconOnly
              size="sm"
              variant="light"
              onPress={() => copyEnv(type)}
            >
              <BiCopy className="text-lg" />
            </Button>
          ))}
        >
          <BaseSelect
            disableAnimation
            isDisabled={saving}
            classNames={{ trigger: 'data-[hover=true]:bg-default-200' }}
            className="w-[150px]"
            size="sm"
            selectionMode="multiple"
            selectedKeys={new Set(draft.envType)}
            aria-label={t('settings.envType')}
            disallowEmptySelection={true}
            onSelectionChange={(v) => {
              onFieldChange('envType', normalizeEnvType(Array.from(v) as EnvTypeOption[]))
            }}
          >
            <SelectItem key="bash">Bash</SelectItem>
            <SelectItem key="cmd">CMD</SelectItem>
            <SelectItem key="powershell">PowerShell</SelectItem>
          </BaseSelect>
        </SettingItem>
      </SettingCard>
    </>
  )
}

export default MihomoConfig
