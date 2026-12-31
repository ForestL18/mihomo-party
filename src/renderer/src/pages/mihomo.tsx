import { Button, Divider, Input, SelectItem, Switch } from '@heroui/react'
import BasePage from '@renderer/components/base/base-page'
import BaseSelect from '@renderer/components/base/base-select'
import SettingCard from '@renderer/components/base/base-setting-card'
import SettingItem from '@renderer/components/base/base-setting-item'
import InterfaceModal from '@renderer/components/mihomo/interface-modal'
import { useAppConfig } from '@renderer/hooks/use-app-config'
import { useControledMihomoConfig } from '@renderer/hooks/use-controled-mihomo-config'
import { useFormDraft } from '@renderer/hooks/use-form-draft'
import { invalidInputProps } from '@renderer/utils/form-style'
import {
  buildMihomoServerState,
  planMihomoSave,
  validateMihomoDraft
} from '@renderer/utils/mihomo-draft'
import { platform } from '@renderer/utils/init'
import {
  mihomoUpgrade,
  patchAppConfig as patchAppConfigIpc,
  patchControledAndRestart,
  refreshSysProxyIfEnabled,
  restartCore,
  restartSubStoreBackendIfRunning
} from '@renderer/utils/ipc'
import React, { useMemo, useState } from 'react'
import { FaNetworkWired } from 'react-icons/fa'
import { IoMdCloudDownload } from 'react-icons/io'
import { MdDeleteForever } from 'react-icons/md'
import { useTranslation } from 'react-i18next'

const CoreMap = {
  mihomo: 'mihomo.stableVersion',
  'mihomo-alpha': 'mihomo.alphaVersion'
}

const Mihomo: React.FC = () => {
  const { t } = useTranslation()
  const { appConfig, mutateAppConfig } = useAppConfig()
  const { controledMihomoConfig, mutateControledMihomoConfig } = useControledMihomoConfig()

  const serverState = useMemo(
    () => buildMihomoServerState(appConfig, controledMihomoConfig),
    [appConfig, controledMihomoConfig]
  )

  const { draft, dirtyFields, dirtyCount, dirty, saving, setField, discard, runSave } =
    useFormDraft({
      serverState,
      ready: Boolean(appConfig && controledMihomoConfig)
    })

  const [upgrading, setUpgrading] = useState(false)
  const [lanOpen, setLanOpen] = useState(false)

  const validation = useMemo(() => validateMihomoDraft(draft, platform), [draft])

  const onSave = async (): Promise<void> => {
    if (!validation.valid) return
    await runSave(async ({ baseline: saveBaseline, draft: saveDraft }) => {
      const plan = planMihomoSave(saveBaseline, saveDraft)
      try {
        if (Object.keys(plan.appConfigPatch).length > 0) {
          await patchAppConfigIpc(plan.appConfigPatch)
        }
        if (Object.keys(plan.controledPatch).length > 0) {
          await patchControledAndRestart(plan.controledPatch)
        } else if (plan.needsCoreRestart) {
          await restartCore()
        }
        if (plan.needsMixedPortSideEffects) {
          await restartSubStoreBackendIfRunning()
          await refreshSysProxyIfEnabled()
        }
      } catch (e) {
        alert(e)
        throw e
      } finally {
        await Promise.all([mutateAppConfig(), mutateControledMihomoConfig()])
        if (plan.needsCoreChangedEvent) {
          window.dispatchEvent(new Event('mihomo-core-changed'))
        }
      }
    })
  }

  return (
    <>
      {lanOpen && <InterfaceModal onClose={() => setLanOpen(false)} />}
      <BasePage
        keepWindow={upgrading}
        title={t('mihomo.title')}
        saveBar={{
          dirty,
          dirtyCount,
          saving,
          canSave: validation.valid,
          validationError: validation.errorKey ? t(validation.errorKey) : undefined,
          onSave,
          onDiscard: discard
        }}
      >
        <SettingCard>
          <SettingItem
            title={t('mihomo.coreVersion')}
            modified={dirtyFields.has('core')}
            actions={
              <Button
                size="sm"
                isIconOnly
                title={t('mihomo.upgradeCore')}
                variant="light"
                isLoading={upgrading}
                onPress={async () => {
                  try {
                    setUpgrading(true)
                    await mihomoUpgrade()
                    window.dispatchEvent(new Event('mihomo-core-changed'))
                    if (platform !== 'win32') {
                      new Notification(t('mihomo.coreAuthLost'), {
                        body: t('mihomo.coreUpgradeSuccess')
                      })
                    }
                  } catch (e) {
                    if (typeof e === 'string' && e.includes('already using latest version')) {
                      new Notification(t('mihomo.alreadyLatestVersion'))
                    } else {
                      alert(e)
                    }
                  } finally {
                    setUpgrading(false)
                  }
                }}
              >
                <IoMdCloudDownload className="text-lg" />
              </Button>
            }
            divider
          >
            <BaseSelect
              disableAnimation
              isDisabled={saving}
              classNames={{ trigger: 'data-[hover=true]:bg-default-200' }}
              className="w-[100px]"
              size="sm"
              aria-label={t('mihomo.selectCoreVersion')}
              selectedKeys={new Set([draft.core])}
              disallowEmptySelection={true}
              onSelectionChange={(v) => {
                if (v.currentKey) {
                  setField('core', v.currentKey as 'mihomo' | 'mihomo-alpha')
                }
              }}
            >
              <SelectItem key="mihomo">{t(CoreMap['mihomo'])}</SelectItem>
              <SelectItem key="mihomo-alpha">{t(CoreMap['mihomo-alpha'])}</SelectItem>
            </BaseSelect>
          </SettingItem>
          <SettingItem
            title={t('mihomo.mixedPort')}
            modified={dirtyFields.has('mixedPort')}
            divider
          >
            <Input
              size="sm"
              type="number"
              className="w-[100px]"
              {...invalidInputProps(validation.invalidFields.has('mixedPort'))}
              value={draft.mixedPort}
              max={65535}
              min={0}
              onValueChange={(v) => setField('mixedPort', v)}
            />
          </SettingItem>
          <SettingItem
            title={t('mihomo.socksPort')}
            modified={dirtyFields.has('socksPort')}
            divider
          >
            <Input
              size="sm"
              type="number"
              className="w-[100px]"
              {...invalidInputProps(validation.invalidFields.has('socksPort'))}
              value={draft.socksPort}
              max={65535}
              min={0}
              onValueChange={(v) => setField('socksPort', v)}
            />
          </SettingItem>
          <SettingItem title={t('mihomo.httpPort')} modified={dirtyFields.has('httpPort')} divider>
            <Input
              size="sm"
              type="number"
              className="w-[100px]"
              {...invalidInputProps(validation.invalidFields.has('httpPort'))}
              value={draft.httpPort}
              max={65535}
              min={0}
              onValueChange={(v) => setField('httpPort', v)}
            />
          </SettingItem>
          {platform !== 'win32' && (
            <SettingItem
              title={t('mihomo.redirPort')}
              modified={dirtyFields.has('redirPort')}
              divider
            >
              <Input
                size="sm"
                type="number"
                className="w-[100px]"
                {...invalidInputProps(validation.invalidFields.has('redirPort'))}
                value={draft.redirPort}
                max={65535}
                min={0}
                onValueChange={(v) => setField('redirPort', v)}
              />
            </SettingItem>
          )}
          {platform === 'linux' && (
            <SettingItem title="TProxy 端口" modified={dirtyFields.has('tproxyPort')} divider>
              <Input
                size="sm"
                type="number"
                className="w-[100px]"
                {...invalidInputProps(validation.invalidFields.has('tproxyPort'))}
                value={draft.tproxyPort}
                max={65535}
                min={0}
                onValueChange={(v) => setField('tproxyPort', v)}
              />
            </SettingItem>
          )}
          <SettingItem
            title={t('mihomo.externalController')}
            modified={dirtyFields.has('externalController')}
            divider
          >
            <Input
              size="sm"
              className="w-[200px]"
              value={draft.externalController}
              onValueChange={(v) => setField('externalController', v)}
            />
          </SettingItem>
          <SettingItem
            title={t('mihomo.externalControllerSecret')}
            modified={dirtyFields.has('secret')}
            divider
          >
            <Input
              size="sm"
              type="password"
              className="w-[200px]"
              value={draft.secret}
              onValueChange={(v) => setField('secret', v)}
            />
          </SettingItem>
          <SettingItem title={t('mihomo.ipv6')} modified={dirtyFields.has('ipv6')} divider>
            <Switch
              size="sm"
              isDisabled={saving}
              isSelected={draft.ipv6}
              onValueChange={(v) => setField('ipv6', v)}
            />
          </SettingItem>
          <SettingItem
            title={t('mihomo.allowLanConnection')}
            modified={dirtyFields.has('allowLan')}
            actions={
              <Button
                size="sm"
                isIconOnly
                variant="light"
                onPress={() => {
                  setLanOpen(true)
                }}
              >
                <FaNetworkWired className="text-lg" />
              </Button>
            }
            divider
          >
            <Switch
              size="sm"
              isDisabled={saving}
              isSelected={draft.allowLan}
              onValueChange={(v) => setField('allowLan', v)}
            />
          </SettingItem>
          {draft.allowLan && (
            <>
              <SettingItem
                title={t('mihomo.allowedIpSegments')}
                modified={dirtyFields.has('lanAllowedIps')}
              />
              <div className="flex flex-col items-stretch mt-2">
                {[...draft.lanAllowedIps, ''].map((ipcidr, index) => (
                  <div key={index} className="flex mb-2">
                    <Input
                      size="sm"
                      fullWidth
                      placeholder="IP 段"
                      value={ipcidr || ''}
                      onValueChange={(v) => {
                        if (index === draft.lanAllowedIps.length) {
                          setField('lanAllowedIps', [...draft.lanAllowedIps, v])
                        } else {
                          setField(
                            'lanAllowedIps',
                            draft.lanAllowedIps.map((a, i) => (i === index ? v : a))
                          )
                        }
                      }}
                    />
                    {index < draft.lanAllowedIps.length && (
                      <Button
                        className="ml-2"
                        size="sm"
                        variant="flat"
                        color="warning"
                        onPress={() =>
                          setField(
                            'lanAllowedIps',
                            draft.lanAllowedIps.filter((_, i) => i !== index)
                          )
                        }
                      >
                        <MdDeleteForever className="text-lg" />
                      </Button>
                    )}
                  </div>
                ))}
              </div>
              <Divider className="mb-2" />
              <SettingItem
                title={t('mihomo.disallowedIpSegments')}
                modified={dirtyFields.has('lanDisallowedIps')}
              />
              <div className="flex flex-col items-stretch mt-2">
                {[...draft.lanDisallowedIps, ''].map((ipcidr, index) => (
                  <div key={index} className="flex mb-2">
                    <Input
                      size="sm"
                      fullWidth
                      placeholder="IP 段"
                      value={ipcidr || ''}
                      onValueChange={(v) => {
                        if (index === draft.lanDisallowedIps.length) {
                          setField('lanDisallowedIps', [...draft.lanDisallowedIps, v])
                        } else {
                          setField(
                            'lanDisallowedIps',
                            draft.lanDisallowedIps.map((a, i) => (i === index ? v : a))
                          )
                        }
                      }}
                    />
                    {index < draft.lanDisallowedIps.length && (
                      <Button
                        className="ml-2"
                        size="sm"
                        variant="flat"
                        color="warning"
                        onPress={() =>
                          setField(
                            'lanDisallowedIps',
                            draft.lanDisallowedIps.filter((_, i) => i !== index)
                          )
                        }
                      >
                        <MdDeleteForever className="text-lg" />
                      </Button>
                    )}
                  </div>
                ))}
              </div>
              <Divider className="mb-2" />
            </>
          )}
          <SettingItem
            title={t('mihomo.userVerification')}
            modified={dirtyFields.has('authentication')}
          />
          <div className="flex flex-col items-stretch mt-2">
            {[...draft.authentication, ''].map((auth, index) => {
              const [user, pass] = auth.split(':')
              return (
                <div key={index} className="flex mb-2">
                  <div className="flex-[4]">
                    <Input
                      size="sm"
                      fullWidth
                      placeholder={t('mihomo.username.placeholder')}
                      value={user || ''}
                      onValueChange={(v) => {
                        if (index === draft.authentication.length) {
                          setField('authentication', [
                            ...draft.authentication,
                            `${v}:${pass || ''}`
                          ])
                        } else {
                          setField(
                            'authentication',
                            draft.authentication.map((a, i) =>
                              i === index ? `${v}:${pass || ''}` : a
                            )
                          )
                        }
                      }}
                    />
                  </div>
                  <span className="mx-2">:</span>
                  <div className="flex-[6] flex">
                    <Input
                      size="sm"
                      fullWidth
                      placeholder={t('mihomo.password.placeholder')}
                      value={pass || ''}
                      onValueChange={(v) => {
                        if (index === draft.authentication.length) {
                          setField('authentication', [
                            ...draft.authentication,
                            `${user || ''}:${v}`
                          ])
                        } else {
                          setField(
                            'authentication',
                            draft.authentication.map((a, i) =>
                              i === index ? `${user || ''}:${v}` : a
                            )
                          )
                        }
                      }}
                    />
                    {index < draft.authentication.length && (
                      <Button
                        className="ml-2"
                        size="sm"
                        variant="flat"
                        color="warning"
                        onPress={() =>
                          setField(
                            'authentication',
                            draft.authentication.filter((_, i) => i !== index)
                          )
                        }
                      >
                        <MdDeleteForever className="text-lg" />
                      </Button>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
          <Divider className="mb-2" />
          <SettingItem
            title={t('mihomo.skipAuthPrefixes')}
            modified={dirtyFields.has('skipAuthPrefixes')}
          />
          <div className="flex flex-col items-stretch mt-2">
            {[...draft.skipAuthPrefixes, ''].map((ipcidr, index) => (
              <div key={index} className="flex mb-2">
                <Input
                  isDisabled={index === 0}
                  size="sm"
                  fullWidth
                  placeholder={t('mihomo.ipSegment.placeholder')}
                  value={ipcidr || ''}
                  onValueChange={(v) => {
                    if (index === draft.skipAuthPrefixes.length) {
                      setField('skipAuthPrefixes', [...draft.skipAuthPrefixes, v])
                    } else {
                      setField(
                        'skipAuthPrefixes',
                        draft.skipAuthPrefixes.map((a, i) => (i === index ? v : a))
                      )
                    }
                  }}
                />
                {index < draft.skipAuthPrefixes.length && index !== 0 && (
                  <Button
                    className="ml-2"
                    size="sm"
                    variant="flat"
                    color="warning"
                    onPress={() =>
                      setField(
                        'skipAuthPrefixes',
                        draft.skipAuthPrefixes.filter((_, i) => i !== index)
                      )
                    }
                  >
                    <MdDeleteForever className="text-lg" />
                  </Button>
                )}
              </div>
            ))}
          </div>
          <Divider className="mb-2" />
          <SettingItem
            title={t('mihomo.unifiedDelay')}
            modified={dirtyFields.has('unifiedDelay')}
            divider
          >
            <Switch
              size="sm"
              isDisabled={saving}
              isSelected={draft.unifiedDelay}
              onValueChange={(v) => setField('unifiedDelay', v)}
            />
          </SettingItem>
          <SettingItem
            title={t('mihomo.tcpConcurrent')}
            modified={dirtyFields.has('tcpConcurrent')}
            divider
          >
            <Switch
              size="sm"
              isDisabled={saving}
              isSelected={draft.tcpConcurrent}
              onValueChange={(v) => setField('tcpConcurrent', v)}
            />
          </SettingItem>
          <SettingItem
            title={t('mihomo.storeSelectedNode')}
            modified={dirtyFields.has('storeSelected')}
            divider
          >
            <Switch
              size="sm"
              isDisabled={saving}
              isSelected={draft.storeSelected}
              onValueChange={(v) => setField('storeSelected', v)}
            />
          </SettingItem>
          <SettingItem
            title={t('mihomo.storeFakeIp')}
            modified={dirtyFields.has('storeFakeIp')}
            divider
          >
            <Switch
              size="sm"
              isDisabled={saving}
              isSelected={draft.storeFakeIp}
              onValueChange={(v) => setField('storeFakeIp', v)}
            />
          </SettingItem>
          <SettingItem
            title={t('mihomo.disableLoopbackDetector')}
            modified={dirtyFields.has('disableLoopbackDetector')}
            divider
          >
            <Switch
              size="sm"
              isDisabled={saving}
              isSelected={draft.disableLoopbackDetector}
              onValueChange={(v) => setField('disableLoopbackDetector', v)}
            />
          </SettingItem>
          <SettingItem
            title={t('mihomo.disableEmbedCA')}
            modified={dirtyFields.has('disableEmbedCA')}
            divider
          >
            <Switch
              size="sm"
              isDisabled={saving}
              isSelected={draft.disableEmbedCA}
              onValueChange={(v) => setField('disableEmbedCA', v)}
            />
          </SettingItem>
          <SettingItem
            title={t('mihomo.disableSystemCA')}
            modified={dirtyFields.has('disableSystemCA')}
            divider
          >
            <Switch
              size="sm"
              isDisabled={saving}
              isSelected={draft.disableSystemCA}
              onValueChange={(v) => setField('disableSystemCA', v)}
            />
          </SettingItem>
          <SettingItem
            title={t('mihomo.skipSystemIpv6Check')}
            modified={dirtyFields.has('skipSystemIpv6Check')}
            divider
          >
            <Switch
              size="sm"
              isDisabled={saving}
              isSelected={draft.skipSystemIpv6Check}
              onValueChange={(v) => setField('skipSystemIpv6Check', v)}
            />
          </SettingItem>
          <SettingItem
            title={t('mihomo.skipSafePathCheck')}
            modified={dirtyFields.has('skipSafePathCheck')}
            divider
          >
            <Switch
              size="sm"
              isDisabled={saving}
              isSelected={draft.skipSafePathCheck}
              onValueChange={(v) => setField('skipSafePathCheck', v)}
            />
          </SettingItem>
          <SettingItem
            title={t('mihomo.safePaths')}
            modified={dirtyFields.has('safePaths')}
            divider
          >
            <Input
              size="sm"
              className="w-[70%]"
              value={draft.safePaths}
              onValueChange={(v) => setField('safePaths', v)}
            />
          </SettingItem>
          <SettingItem
            title={t('mihomo.logRetentionDays')}
            modified={dirtyFields.has('maxLogDays')}
            divider
          >
            <Input
              size="sm"
              type="number"
              min={1}
              {...invalidInputProps(validation.invalidFields.has('maxLogDays'))}
              className="w-[100px]"
              value={draft.maxLogDays}
              onValueChange={(v) => setField('maxLogDays', v)}
            />
          </SettingItem>
          <SettingItem title={t('mihomo.logLevel')} modified={dirtyFields.has('logLevel')} divider>
            <BaseSelect
              disableAnimation
              isDisabled={saving}
              classNames={{ trigger: 'data-[hover=true]:bg-default-200' }}
              className="w-[100px]"
              size="sm"
              aria-label={t('mihomo.selectLogLevel')}
              selectedKeys={new Set([draft.logLevel])}
              disallowEmptySelection={true}
              onSelectionChange={(v) => {
                if (v.currentKey) {
                  setField('logLevel', v.currentKey as LogLevel)
                }
              }}
            >
              <SelectItem key="silent">{t('mihomo.silent')}</SelectItem>
              <SelectItem key="error">{t('mihomo.error')}</SelectItem>
              <SelectItem key="warning">{t('mihomo.warning')}</SelectItem>
              <SelectItem key="info">{t('mihomo.info')}</SelectItem>
              <SelectItem key="debug">{t('mihomo.debug')}</SelectItem>
            </BaseSelect>
          </SettingItem>
          <SettingItem
            title={t('mihomo.findProcess')}
            modified={dirtyFields.has('findProcessMode')}
            divider
          >
            <BaseSelect
              disableAnimation
              isDisabled={saving}
              classNames={{ trigger: 'data-[hover=true]:bg-default-200' }}
              className="w-[100px]"
              size="sm"
              aria-label={t('mihomo.selectFindProcessMode')}
              selectedKeys={new Set([draft.findProcessMode])}
              disallowEmptySelection={true}
              onSelectionChange={(v) => {
                if (v.currentKey) {
                  setField('findProcessMode', v.currentKey as FindProcessMode)
                }
              }}
            >
              <SelectItem key="strict">{t('mihomo.strict')}</SelectItem>
              <SelectItem key="off">{t('mihomo.off')}</SelectItem>
              <SelectItem key="always">{t('mihomo.always')}</SelectItem>
            </BaseSelect>
          </SettingItem>
        </SettingCard>
      </BasePage>
    </>
  )
}

export default Mihomo
