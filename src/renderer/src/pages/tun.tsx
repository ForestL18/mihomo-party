import { Button, Input, Switch, Tab, Tabs } from '@heroui/react'
import BasePage from '@renderer/components/base/base-page'
import SettingCard from '@renderer/components/base/base-setting-card'
import SettingItem from '@renderer/components/base/base-setting-item'
import { useAppConfig } from '@renderer/hooks/use-app-config'
import { useControledMihomoConfig } from '@renderer/hooks/use-controled-mihomo-config'
import { useFormDraft } from '@renderer/hooks/use-form-draft'
import { parsePositiveIntInput } from '@renderer/utils/draft'
import { invalidInputProps, MODIFIED_INDICATOR_CLASS } from '@renderer/utils/form-style'
import { platform } from '@renderer/utils/init'
import {
  manualGrantCorePermition,
  patchAppConfig as patchAppConfigIpc,
  patchControledAndRestart,
  restartCore,
  setupFirewall
} from '@renderer/utils/ipc'
import React, { Key, useMemo, useState } from 'react'
import { MdDeleteForever } from 'react-icons/md'
import { useTranslation } from 'react-i18next'

interface TunDraft extends Record<string, unknown> {
  autoSetDNS: boolean
  device: string
  stack: TunStack
  autoRoute: boolean
  autoRedirect: boolean
  autoDetectInterface: boolean
  strictRoute: boolean
  disableIcmpForwarding: boolean
  mtu: string
  dnsHijack: string[]
  routeExcludeAddress: string[]
}

const TUN_KEYS: (keyof TunDraft)[] = [
  'device',
  'stack',
  'autoRoute',
  'autoRedirect',
  'autoDetectInterface',
  'strictRoute',
  'disableIcmpForwarding',
  'mtu',
  'dnsHijack',
  'routeExcludeAddress'
]

const Tun: React.FC = () => {
  const { t } = useTranslation()
  const { controledMihomoConfig, mutateControledMihomoConfig } = useControledMihomoConfig()
  const { appConfig, mutateAppConfig } = useAppConfig()
  const { autoSetDNS = true } = appConfig || {}
  const { tun } = controledMihomoConfig || {}
  const [loading, setLoading] = useState(false)
  const [granting, setGranting] = useState(false)
  const {
    device = 'Mihomo',
    stack = 'mixed',
    'auto-route': autoRoute = true,
    'auto-redirect': autoRedirect = false,
    'auto-detect-interface': autoDetectInterface = true,
    'strict-route': strictRoute = false,
    'disable-icmp-forwarding': disableIcmpForwarding = false,
    mtu = 1500,
    'dns-hijack': dnsHijack = ['any:53'],
    'route-exclude-address': routeExcludeAddress = []
  } = tun || {}

  const serverState = useMemo<TunDraft>(
    () => ({
      autoSetDNS,
      device,
      stack,
      autoRoute,
      autoRedirect,
      autoDetectInterface,
      strictRoute,
      disableIcmpForwarding,
      mtu: (mtu ?? 1500).toString(),
      dnsHijack: Array.isArray(dnsHijack) ? dnsHijack : ['any:53'],
      routeExcludeAddress: Array.isArray(routeExcludeAddress) ? routeExcludeAddress : []
    }),
    [
      autoSetDNS,
      device,
      stack,
      autoRoute,
      autoRedirect,
      autoDetectInterface,
      strictRoute,
      disableIcmpForwarding,
      mtu,
      dnsHijack,
      routeExcludeAddress
    ]
  )

  const { draft, dirtyFields, dirtyCount, dirty, saving, setField, discard, runSave } =
    useFormDraft({
      serverState,
      ready: Boolean(controledMihomoConfig && appConfig)
    })

  const parsedMtu = parsePositiveIntInput(draft.mtu)
  const mtuValid = parsedMtu !== null

  const handleExcludeAddressChange = (value: string, index: number): void => {
    const newExcludeAddresses = [...draft.routeExcludeAddress]
    if (index === newExcludeAddresses.length) {
      if (value.trim() !== '') {
        newExcludeAddresses.push(value)
      }
    } else {
      if (value.trim() === '') {
        newExcludeAddresses.splice(index, 1)
      } else {
        newExcludeAddresses[index] = value
      }
    }
    setField('routeExcludeAddress', newExcludeAddresses)
  }

  const onSave = async (): Promise<void> => {
    if (!mtuValid) return
    await runSave(async ({ draft: saveDraft, dirtyKeys }) => {
      const nextMtu = parsePositiveIntInput(saveDraft.mtu)
      if (nextMtu === null) throw new Error('Invalid MTU')
      const failedKeys: (keyof TunDraft)[] = []
      const hasTunDirty = TUN_KEYS.some((k) => dirtyKeys.has(k))
      try {
        if (dirtyKeys.has('autoSetDNS')) {
          try {
            await patchAppConfigIpc({ autoSetDNS: saveDraft.autoSetDNS })
          } catch (e) {
            failedKeys.push('autoSetDNS')
            alert(e)
          }
        }
        if (hasTunDirty) {
          try {
            await patchControledAndRestart({
              tun: {
                device: saveDraft.device,
                stack: saveDraft.stack,
                'auto-route': saveDraft.autoRoute,
                'auto-redirect': saveDraft.autoRedirect,
                'auto-detect-interface': saveDraft.autoDetectInterface,
                'strict-route': saveDraft.strictRoute,
                'disable-icmp-forwarding': saveDraft.disableIcmpForwarding,
                mtu: nextMtu,
                'dns-hijack': saveDraft.dnsHijack,
                'route-exclude-address': saveDraft.routeExcludeAddress
              }
            })
          } catch (e) {
            for (const k of TUN_KEYS) {
              if (dirtyKeys.has(k)) failedKeys.push(k)
            }
            alert(e)
          }
        }
        return { failedKeys }
      } finally {
        await Promise.all([mutateAppConfig(), mutateControledMihomoConfig()])
      }
    })
  }

  return (
    <BasePage
      keepWindow={loading || granting}
      title={t('tun.title')}
      saveBar={{
        dirty,
        dirtyCount,
        saving,
        canSave: mtuValid,
        validationError: !mtuValid ? t('common.error.invalidPositiveInteger') : undefined,
        onSave,
        onDiscard: discard
      }}
    >
      <SettingCard className="tun-settings">
        {platform === 'win32' && (
          <SettingItem title={t('tun.firewall.title')} divider>
            <Button
              size="sm"
              color="primary"
              isLoading={loading}
              isDisabled={loading}
              onPress={async () => {
                if (loading) return
                setLoading(true)
                try {
                  await setupFirewall()
                  new Notification(t('tun.notifications.firewallResetSuccess'))
                  await restartCore()
                } catch (e) {
                  alert(e)
                } finally {
                  setLoading(false)
                }
              }}
            >
              {t('tun.firewall.reset')}
            </Button>
          </SettingItem>
        )}
        {platform !== 'win32' && (
          <SettingItem title={t('tun.core.title')} divider>
            <Button
              size="sm"
              color="primary"
              isLoading={granting}
              isDisabled={granting}
              onPress={async () => {
                if (granting) return
                setGranting(true)
                try {
                  await manualGrantCorePermition()
                  new Notification(t('tun.notifications.coreAuthSuccess'))
                  await restartCore()
                } catch (e) {
                  alert(e)
                } finally {
                  setGranting(false)
                }
              }}
            >
              {t('tun.core.auth')}
            </Button>
          </SettingItem>
        )}
        {platform === 'darwin' && (
          <SettingItem
            title={t('tun.dns.autoSet')}
            modified={dirtyFields.has('autoSetDNS')}
            divider
          >
            <Switch
              size="sm"
              isSelected={draft.autoSetDNS}
              onValueChange={(v) => {
                setField('autoSetDNS', v)
              }}
            />
          </SettingItem>
        )}
        {platform !== 'darwin' && (
          <SettingItem title={t('tun.device.title')} modified={dirtyFields.has('device')} divider>
            <Input
              size="sm"
              className="w-[100px]"
              value={draft.device}
              onValueChange={(v) => {
                setField('device', v)
              }}
            />
          </SettingItem>
        )}
        <SettingItem title={t('tun.stack.title')} modified={dirtyFields.has('stack')} divider>
          <Tabs
            size="sm"
            color="primary"
            selectedKey={draft.stack}
            onSelectionChange={(key: Key) => setField('stack', key as TunStack)}
          >
            <Tab key="mips" title="Mips" />
            <Tab key="gvisor" title="gVisor" />
            <Tab key="mixed" title="Mixed" />
            <Tab key="system" title="System" />
          </Tabs>
        </SettingItem>
        <SettingItem title={t('tun.autoRoute')} modified={dirtyFields.has('autoRoute')} divider>
          <Switch
            size="sm"
            isSelected={draft.autoRoute}
            onValueChange={(v) => {
              setField('autoRoute', v)
            }}
          />
        </SettingItem>
        {platform === 'linux' && (
          <SettingItem
            title={t('tun.autoRedirect')}
            modified={dirtyFields.has('autoRedirect')}
            divider
          >
            <Switch
              size="sm"
              isSelected={draft.autoRedirect}
              onValueChange={(v) => {
                setField('autoRedirect', v)
              }}
            />
          </SettingItem>
        )}
        <SettingItem
          title={t('tun.autoDetectInterface')}
          modified={dirtyFields.has('autoDetectInterface')}
          divider
        >
          <Switch
            size="sm"
            isSelected={draft.autoDetectInterface}
            onValueChange={(v) => {
              setField('autoDetectInterface', v)
            }}
          />
        </SettingItem>
        <SettingItem title={t('tun.strictRoute')} modified={dirtyFields.has('strictRoute')} divider>
          <Switch
            size="sm"
            isSelected={draft.strictRoute}
            onValueChange={(v) => {
              setField('strictRoute', v)
            }}
          />
        </SettingItem>
        <SettingItem
          title={t('tun.disableIcmpForwarding')}
          modified={dirtyFields.has('disableIcmpForwarding')}
          divider
        >
          <Switch
            size="sm"
            isSelected={draft.disableIcmpForwarding}
            onValueChange={(v) => {
              setField('disableIcmpForwarding', v)
            }}
          />
        </SettingItem>
        <SettingItem title="MTU" modified={dirtyFields.has('mtu')} divider>
          <Input
            size="sm"
            type="number"
            min={1}
            {...invalidInputProps(!mtuValid)}
            className="w-[100px]"
            value={draft.mtu}
            onValueChange={(v) => {
              setField('mtu', v)
            }}
          />
        </SettingItem>
        <SettingItem title={t('tun.dnsHijack')} modified={dirtyFields.has('dnsHijack')} divider>
          <Input
            size="sm"
            className="w-[50%]"
            value={draft.dnsHijack.join(',')}
            onValueChange={(v) => {
              const arr = v !== '' ? v.split(',') : []
              setField('dnsHijack', arr)
            }}
          />
        </SettingItem>
        <div className="flex flex-col items-stretch">
          <h3
            className={`mb-2 ${
              dirtyFields.has('routeExcludeAddress') ? MODIFIED_INDICATOR_CLASS : ''
            }`}
          >
            {t('tun.excludeAddress.title')}
          </h3>
          {[...draft.routeExcludeAddress, ''].map((address, index) => (
            <div key={index} className="mb-2 flex">
              <Input
                fullWidth
                size="sm"
                placeholder={t('tun.excludeAddress.placeholder')}
                value={address}
                onValueChange={(v) => handleExcludeAddressChange(v, index)}
              />
              {index < draft.routeExcludeAddress.length && (
                <Button
                  className="ml-2"
                  size="sm"
                  variant="flat"
                  color="warning"
                  onPress={() => handleExcludeAddressChange('', index)}
                >
                  <MdDeleteForever className="text-lg" />
                </Button>
              )}
            </div>
          ))}
        </div>
      </SettingCard>
    </BasePage>
  )
}

export default Tun
