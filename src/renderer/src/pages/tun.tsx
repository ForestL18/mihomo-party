import { Button, Input, Switch, Tab, Tabs } from '@heroui/react'
import BasePage from '@renderer/components/base/base-page'
import SettingCard from '@renderer/components/base/base-setting-card'
import SettingItem from '@renderer/components/base/base-setting-item'
import { useControledMihomoConfig } from '@renderer/hooks/use-controled-mihomo-config'
import {
  manualGrantCorePermition,
  patchControledAndRestart,
  restartCore,
  setupFirewall
} from '@renderer/utils/ipc'
import { platform } from '@renderer/utils/init'
import React, { Key, useRef, useState } from 'react'
import { useAppConfig } from '@renderer/hooks/use-app-config'
import { MdDeleteForever } from 'react-icons/md'
import { useTranslation } from 'react-i18next'

const Tun: React.FC = () => {
  const { t } = useTranslation()
  const { controledMihomoConfig, mutateControledMihomoConfig } = useControledMihomoConfig()
  const { appConfig, patchAppConfig } = useAppConfig()
  const { autoSetDNS = true } = appConfig || {}
  const { tun } = controledMihomoConfig || {}
  const [loading, setLoading] = useState(false)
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
  const [changed, setChanged] = useState(false)
  const [saving, setSaving] = useState(false)
  const [granting, setGranting] = useState(false)
  const dirtyRef = useRef(false)
  const editVersionRef = useRef(0)
  const [values, originSetValues] = useState({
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
  })
  const [mtuInput, setMtuInput] = useState(mtu.toString())

  React.useEffect(() => {
    if (controledMihomoConfig && !dirtyRef.current && !saving) {
      originSetValues({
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
      })
      setMtuInput(mtu.toString())
    }
  }, [controledMihomoConfig, saving])

  const parsedMtu = /^\d+$/.test(mtuInput) ? Number(mtuInput) : null
  const mtuValid = parsedMtu !== null && Number.isSafeInteger(parsedMtu) && parsedMtu >= 1

  const setValues = (v: typeof values): void => {
    editVersionRef.current++
    dirtyRef.current = true
    originSetValues(v)
    setChanged(true)
  }

  const handleExcludeAddressChange = (value: string, index: number): void => {
    const newExcludeAddresses = [...values.routeExcludeAddress]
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
    setValues({ ...values, routeExcludeAddress: newExcludeAddresses })
  }

  const onSave = async (patch: Partial<IMihomoConfig>): Promise<void> => {
    if (saving || !mtuValid) return
    const savedVersion = editVersionRef.current
    setSaving(true)
    try {
      await patchControledAndRestart(patch)
      if (editVersionRef.current === savedVersion) {
        dirtyRef.current = false
        setChanged(false)
      }
    } catch (e) {
      alert(e)
    } finally {
      await mutateControledMihomoConfig()
      setSaving(false)
    }
  }

  return (
    <>
      <BasePage
        keepWindow={changed || saving || loading || granting}
        title={t('tun.title')}
        header={
          changed && (
            <Button
              size="sm"
              className="app-nodrag"
              color="primary"
              isLoading={saving}
              isDisabled={saving || !mtuValid}
              onPress={() =>
                onSave({
                  tun: {
                    device: values.device,
                    stack: values.stack,
                    'auto-route': values.autoRoute,
                    'auto-redirect': values.autoRedirect,
                    'auto-detect-interface': values.autoDetectInterface,
                    'strict-route': values.strictRoute,
                    'disable-icmp-forwarding': values.disableIcmpForwarding,
                    mtu: values.mtu,
                    'dns-hijack': values.dnsHijack,
                    'route-exclude-address': values.routeExcludeAddress
                  }
                })
              }
            >
              {t('common.save')}
            </Button>
          )
        }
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
            <SettingItem title={t('tun.dns.autoSet')} divider>
              <Switch
                size="sm"
                isSelected={autoSetDNS}
                onValueChange={async (v) => {
                  await patchAppConfig({ autoSetDNS: v })
                }}
              />
            </SettingItem>
          )}
          {platform !== 'darwin' && (
            <SettingItem title={t('tun.device.title')} divider>
              <Input
                size="sm"
                className="w-[100px]"
                value={values.device}
                onValueChange={(v) => {
                  setValues({ ...values, device: v })
                }}
              />
            </SettingItem>
          )}
          <SettingItem title={t('tun.stack.title')} divider>
            <Tabs
              size="sm"
              color="primary"
              selectedKey={values.stack}
              onSelectionChange={(key: Key) => setValues({ ...values, stack: key as TunStack })}
            >
              <Tab key="mips" title="Mips" />
              <Tab key="gvisor" title="gVisor" />
              <Tab key="mixed" title="Mixed" />
              <Tab key="system" title="System" />
            </Tabs>
          </SettingItem>
          <SettingItem title={t('tun.autoRoute')} divider>
            <Switch
              size="sm"
              isSelected={values.autoRoute}
              onValueChange={(v) => {
                setValues({ ...values, autoRoute: v })
              }}
            />
          </SettingItem>
          {platform === 'linux' && (
            <SettingItem title={t('tun.autoRedirect')} divider>
              <Switch
                size="sm"
                isSelected={values.autoRedirect}
                onValueChange={(v) => {
                  setValues({ ...values, autoRedirect: v })
                }}
              />
            </SettingItem>
          )}
          <SettingItem title={t('tun.autoDetectInterface')} divider>
            <Switch
              size="sm"
              isSelected={values.autoDetectInterface}
              onValueChange={(v) => {
                setValues({ ...values, autoDetectInterface: v })
              }}
            />
          </SettingItem>
          <SettingItem title={t('tun.strictRoute')} divider>
            <Switch
              size="sm"
              isSelected={values.strictRoute}
              onValueChange={(v) => {
                setValues({ ...values, strictRoute: v })
              }}
            />
          </SettingItem>
          <SettingItem title={t('tun.disableIcmpForwarding')} divider>
            <Switch
              size="sm"
              isSelected={values.disableIcmpForwarding}
              onValueChange={(v) => {
                setValues({ ...values, disableIcmpForwarding: v })
              }}
            />
          </SettingItem>
          <SettingItem title="MTU" divider>
            <Input
              size="sm"
              type="number"
              min={1}
              className="w-[100px]"
              value={mtuInput}
              onValueChange={(v) => {
                setMtuInput(v)
                if (/^\d+$/.test(v)) {
                  const parsed = Number(v)
                  if (Number.isSafeInteger(parsed) && parsed >= 1) {
                    setValues({ ...values, mtu: parsed })
                    return
                  }
                }
                editVersionRef.current++
                dirtyRef.current = true
                setChanged(true)
              }}
            />
          </SettingItem>
          <SettingItem title={t('tun.dnsHijack')} divider>
            <Input
              size="sm"
              className="w-[50%]"
              value={values.dnsHijack.join(',')}
              onValueChange={(v) => {
                const arr = v !== '' ? v.split(',') : []
                setValues({ ...values, dnsHijack: arr })
              }}
            />
          </SettingItem>
          <div className="flex flex-col items-stretch">
            <h3 className="mb-2">{t('tun.excludeAddress.title')}</h3>
            {[...values.routeExcludeAddress, ''].map((address, index) => (
              <div key={index} className="mb-2 flex">
                <Input
                  fullWidth
                  size="sm"
                  placeholder={t('tun.excludeAddress.placeholder')}
                  value={address}
                  onValueChange={(v) => handleExcludeAddressChange(v, index)}
                />
                {index < values.routeExcludeAddress.length && (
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
    </>
  )
}

export default Tun
