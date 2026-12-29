import { Button, Divider, Input, SelectItem, Switch } from '@heroui/react'
import BasePage from '@renderer/components/base/base-page'
import BaseSelect from '@renderer/components/base/base-select'
import SettingCard from '@renderer/components/base/base-setting-card'
import SettingItem from '@renderer/components/base/base-setting-item'
import { useAppConfig } from '@renderer/hooks/use-app-config'
import { useControledMihomoConfig } from '@renderer/hooks/use-controled-mihomo-config'
import { platform } from '@renderer/utils/init'
import { FaNetworkWired } from 'react-icons/fa'
import { IoMdCloudDownload } from 'react-icons/io'
import {
  mihomoUpgrade,
  patchAppConfig as patchAppConfigIpc,
  patchControledAndRestart,
  refreshSysProxyIfEnabled,
  restartCore,
  restartSubStoreBackendIfRunning
} from '@renderer/utils/ipc'
import React, { useState } from 'react'
import InterfaceModal from '@renderer/components/mihomo/interface-modal'
import { MdDeleteForever } from 'react-icons/md'
import { useTranslation } from 'react-i18next'

const CoreMap = {
  mihomo: 'mihomo.stableVersion',
  'mihomo-alpha': 'mihomo.alphaVersion'
}

function parsePortInput(value: string): number | null {
  if (!/^\d+$/.test(value)) return null
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > 65535) return null
  return parsed
}

const Mihomo: React.FC = () => {
  const { t } = useTranslation()
  const { appConfig, patchAppConfig, mutateAppConfig } = useAppConfig()
  const {
    core = 'mihomo',
    maxLogDays = 7,
    disableLoopbackDetector,
    disableEmbedCA,
    disableSystemCA,
    skipSystemIpv6Check,
    skipSafePathCheck,
    safePaths = ''
  } = appConfig || {}
  const { controledMihomoConfig, mutateControledMihomoConfig } = useControledMihomoConfig()
  const {
    ipv6,
    'external-controller': externalController = '',
    secret,
    authentication = [],
    'skip-auth-prefixes': skipAuthPrefixes = ['127.0.0.1/32'],
    'log-level': logLevel = 'info',
    'find-process-mode': findProcessMode = 'strict',
    'allow-lan': allowLan,
    'lan-allowed-ips': lanAllowedIps = ['0.0.0.0/0', '::/0'],
    'lan-disallowed-ips': lanDisallowedIps = [],
    'unified-delay': unifiedDelay,
    'tcp-concurrent': tcpConcurrent,
    'mixed-port': mixedPort = 7890,
    'socks-port': socksPort = 7891,
    port: httpPort = 7892,
    'redir-port': redirPort = 0,
    'tproxy-port': tproxyPort = 0,
    profile = {}
  } = controledMihomoConfig || {}
  const { 'store-selected': storeSelected, 'store-fake-ip': storeFakeIp } = profile

  const [safePathsInput, setSafePathsInput] = useState(safePaths)
  const [maxLogDaysInput, setMaxLogDaysInput] = useState(maxLogDays.toString())
  const [mixedPortInput, setMixedPortInput] = useState(mixedPort.toString())
  const [socksPortInput, setSocksPortInput] = useState(socksPort.toString())
  const [httpPortInput, setHttpPortInput] = useState(httpPort.toString())
  const [redirPortInput, setRedirPortInput] = useState(redirPort.toString())
  const [tproxyPortInput, setTproxyPortInput] = useState(tproxyPort.toString())
  const [externalControllerInput, setExternalControllerInput] = useState(externalController)
  const [secretInput, setSecretInput] = useState(secret)
  const [lanAllowedIpsInput, setLanAllowedIpsInput] = useState(lanAllowedIps)
  const [lanDisallowedIpsInput, setLanDisallowedIpsInput] = useState(lanDisallowedIps)
  const [authenticationInput, setAuthenticationInput] = useState(authentication)
  const [skipAuthPrefixesInput, setSkipAuthPrefixesInput] = useState(skipAuthPrefixes)
  const [upgrading, setUpgrading] = useState(false)
  const [savingMixedPort, setSavingMixedPort] = useState(false)
  const [lanOpen, setLanOpen] = useState(false)

  const parsedMixedPort = parsePortInput(mixedPortInput)
  const parsedSocksPort = parsePortInput(socksPortInput)
  const parsedHttpPort = parsePortInput(httpPortInput)
  const parsedRedirPort = parsePortInput(redirPortInput)
  const parsedTproxyPort = parsePortInput(tproxyPortInput)

  const lanAllowedIpsKey = JSON.stringify(lanAllowedIps)
  const lanDisallowedIpsKey = JSON.stringify(lanDisallowedIps)
  const authenticationKey = JSON.stringify(authentication)
  const skipAuthPrefixesKey = JSON.stringify(skipAuthPrefixes)

  React.useEffect(() => {
    setSafePathsInput(safePaths)
  }, [safePaths])
  React.useEffect(() => {
    setMaxLogDaysInput(maxLogDays.toString())
  }, [maxLogDays])
  React.useEffect(() => {
    setMixedPortInput(mixedPort.toString())
  }, [mixedPort])
  React.useEffect(() => {
    setSocksPortInput(socksPort.toString())
  }, [socksPort])
  React.useEffect(() => {
    setHttpPortInput(httpPort.toString())
  }, [httpPort])
  React.useEffect(() => {
    setRedirPortInput(redirPort.toString())
  }, [redirPort])
  React.useEffect(() => {
    setTproxyPortInput(tproxyPort.toString())
  }, [tproxyPort])
  React.useEffect(() => {
    setExternalControllerInput(externalController)
  }, [externalController])
  React.useEffect(() => {
    setSecretInput(secret)
  }, [secret])
  React.useEffect(() => {
    setLanAllowedIpsInput(lanAllowedIps)
  }, [lanAllowedIpsKey])
  React.useEffect(() => {
    setLanDisallowedIpsInput(lanDisallowedIps)
  }, [lanDisallowedIpsKey])
  React.useEffect(() => {
    setAuthenticationInput(authentication)
  }, [authenticationKey])
  React.useEffect(() => {
    setSkipAuthPrefixesInput(skipAuthPrefixes)
  }, [skipAuthPrefixesKey])

  const [restarting, setRestarting] = React.useState(false)
  const restartingCountRef = React.useRef(0)

  const onChangeNeedRestart = async (patch: Partial<IMihomoConfig>): Promise<boolean> => {
    restartingCountRef.current++
    setRestarting(true)
    try {
      await patchControledAndRestart(patch)
      return true
    } catch (e) {
      alert(e)
      return false
    } finally {
      await mutateControledMihomoConfig()
      restartingCountRef.current--
      if (restartingCountRef.current === 0) setRestarting(false)
    }
  }

  const handleConfigChangeWithRestart = async (key: string, value: unknown): Promise<void> => {
    restartingCountRef.current++
    setRestarting(true)
    try {
      await patchAppConfigIpc({ [key]: value })
      await restartCore()
    } catch (e) {
      alert(e)
    } finally {
      await mutateAppConfig()
      window.dispatchEvent(new Event('mihomo-core-changed'))
      restartingCountRef.current--
      if (restartingCountRef.current === 0) setRestarting(false)
    }
  }

  return (
    <>
      {lanOpen && <InterfaceModal onClose={() => setLanOpen(false)} />}
      <BasePage keepWindow={upgrading || savingMixedPort || restarting} title={t('mihomo.title')}>
        <SettingCard>
          <SettingItem
            title={t('mihomo.coreVersion')}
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
              isDisabled={restarting}
              classNames={{ trigger: 'data-[hover=true]:bg-default-200' }}
              className="w-[100px]"
              size="sm"
              aria-label={t('mihomo.selectCoreVersion')}
              selectedKeys={new Set([core])}
              disallowEmptySelection={true}
              onSelectionChange={async (v) => {
                handleConfigChangeWithRestart('core', v.currentKey as 'mihomo' | 'mihomo-alpha')
              }}
            >
              <SelectItem key="mihomo">{t(CoreMap['mihomo'])}</SelectItem>
              <SelectItem key="mihomo-alpha">{t(CoreMap['mihomo-alpha'])}</SelectItem>
            </BaseSelect>
          </SettingItem>
          <SettingItem title={t('mihomo.mixedPort')} divider>
            <div className="flex">
              {mixedPortInput !== mixedPort.toString() && (
                <Button
                  data-keep-window
                  size="sm"
                  color="primary"
                  className="mr-2"
                  isLoading={savingMixedPort}
                  isDisabled={savingMixedPort || parsedMixedPort === null}
                  onPress={async () => {
                    if (savingMixedPort || parsedMixedPort === null) return
                    setSavingMixedPort(true)
                    try {
                      const ok = await onChangeNeedRestart({ 'mixed-port': parsedMixedPort })
                      if (ok) {
                        await restartSubStoreBackendIfRunning()
                        await refreshSysProxyIfEnabled()
                      }
                    } catch (e) {
                      alert(e)
                    } finally {
                      setSavingMixedPort(false)
                    }
                  }}
                >
                  {t('mihomo.confirm')}
                </Button>
              )}

              <Input
                size="sm"
                type="number"
                className="w-[100px]"
                value={mixedPortInput}
                max={65535}
                min={0}
                onValueChange={setMixedPortInput}
              />
            </div>
          </SettingItem>
          <SettingItem title={t('mihomo.socksPort')} divider>
            <div className="flex">
              {socksPortInput !== socksPort.toString() && (
                <Button
                  data-keep-window
                  size="sm"
                  color="primary"
                  className="mr-2"
                  isDisabled={parsedSocksPort === null}
                  onPress={() => {
                    if (parsedSocksPort === null) return
                    onChangeNeedRestart({ 'socks-port': parsedSocksPort })
                  }}
                >
                  {t('mihomo.confirm')}
                </Button>
              )}

              <Input
                size="sm"
                type="number"
                className="w-[100px]"
                value={socksPortInput}
                max={65535}
                min={0}
                onValueChange={setSocksPortInput}
              />
            </div>
          </SettingItem>
          <SettingItem title={t('mihomo.httpPort')} divider>
            <div className="flex">
              {httpPortInput !== httpPort.toString() && (
                <Button
                  data-keep-window
                  size="sm"
                  color="primary"
                  className="mr-2"
                  isDisabled={parsedHttpPort === null}
                  onPress={() => {
                    if (parsedHttpPort === null) return
                    onChangeNeedRestart({ port: parsedHttpPort })
                  }}
                >
                  {t('mihomo.confirm')}
                </Button>
              )}

              <Input
                size="sm"
                type="number"
                className="w-[100px]"
                value={httpPortInput}
                max={65535}
                min={0}
                onValueChange={setHttpPortInput}
              />
            </div>
          </SettingItem>
          {platform !== 'win32' && (
            <SettingItem title={t('mihomo.redirPort')} divider>
              <div className="flex">
                {redirPortInput !== redirPort.toString() && (
                  <Button
                    data-keep-window
                    size="sm"
                    color="primary"
                    className="mr-2"
                    isDisabled={parsedRedirPort === null}
                    onPress={() => {
                      if (parsedRedirPort === null) return
                      onChangeNeedRestart({ 'redir-port': parsedRedirPort })
                    }}
                  >
                    {t('mihomo.confirm')}
                  </Button>
                )}

                <Input
                  size="sm"
                  type="number"
                  className="w-[100px]"
                  value={redirPortInput}
                  max={65535}
                  min={0}
                  onValueChange={setRedirPortInput}
                />
              </div>
            </SettingItem>
          )}
          {platform === 'linux' && (
            <SettingItem title="TProxy 端口" divider>
              <div className="flex">
                {tproxyPortInput !== tproxyPort.toString() && (
                  <Button
                    data-keep-window
                    size="sm"
                    color="primary"
                    className="mr-2"
                    isDisabled={parsedTproxyPort === null}
                    onPress={() => {
                      if (parsedTproxyPort === null) return
                      onChangeNeedRestart({ 'tproxy-port': parsedTproxyPort })
                    }}
                  >
                    {t('mihomo.confirm')}
                  </Button>
                )}

                <Input
                  size="sm"
                  type="number"
                  className="w-[100px]"
                  value={tproxyPortInput}
                  max={65535}
                  min={0}
                  onValueChange={setTproxyPortInput}
                />
              </div>
            </SettingItem>
          )}
          <SettingItem title={t('mihomo.externalController')} divider>
            <div className="flex">
              {externalControllerInput !== externalController && (
                <Button
                  data-keep-window
                  size="sm"
                  color="primary"
                  className="mr-2"
                  onPress={() => {
                    onChangeNeedRestart({
                      'external-controller': externalControllerInput
                    })
                  }}
                >
                  {t('mihomo.confirm')}
                </Button>
              )}

              <Input
                size="sm"
                className="w-[200px]"
                value={externalControllerInput}
                onValueChange={(v) => {
                  setExternalControllerInput(v)
                }}
              />
            </div>
          </SettingItem>
          <SettingItem title={t('mihomo.externalControllerSecret')} divider>
            <div className="flex">
              {secretInput !== secret && (
                <Button
                  data-keep-window
                  size="sm"
                  color="primary"
                  className="mr-2"
                  onPress={() => {
                    onChangeNeedRestart({ secret: secretInput })
                  }}
                >
                  {t('mihomo.confirm')}
                </Button>
              )}

              <Input
                size="sm"
                type="password"
                className="w-[200px]"
                value={secretInput}
                onValueChange={(v) => {
                  setSecretInput(v)
                }}
              />
            </div>
          </SettingItem>
          <SettingItem title={t('mihomo.ipv6')} divider>
            <Switch
              size="sm"
              isDisabled={restarting}
              isSelected={ipv6}
              onValueChange={(v) => {
                onChangeNeedRestart({ ipv6: v })
              }}
            />
          </SettingItem>
          <SettingItem
            title={t('mihomo.allowLanConnection')}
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
              isDisabled={restarting}
              isSelected={allowLan}
              onValueChange={(v) => {
                onChangeNeedRestart({ 'allow-lan': v })
              }}
            />
          </SettingItem>
          {allowLan && (
            <>
              <SettingItem title={t('mihomo.allowedIpSegments')}>
                {JSON.stringify(lanAllowedIpsInput) !== JSON.stringify(lanAllowedIps) && (
                  <Button
                    data-keep-window
                    size="sm"
                    color="primary"
                    onPress={() => {
                      onChangeNeedRestart({ 'lan-allowed-ips': lanAllowedIpsInput })
                    }}
                  >
                    {t('mihomo.confirm')}
                  </Button>
                )}
              </SettingItem>
              <div className="flex flex-col items-stretch mt-2">
                {[...lanAllowedIpsInput, ''].map((ipcidr, index) => {
                  return (
                    <div key={index} className="flex mb-2">
                      <Input
                        size="sm"
                        fullWidth
                        placeholder="IP 段"
                        value={ipcidr || ''}
                        onValueChange={(v) => {
                          if (index === lanAllowedIpsInput.length) {
                            setLanAllowedIpsInput([...lanAllowedIpsInput, v])
                          } else {
                            setLanAllowedIpsInput(
                              lanAllowedIpsInput.map((a, i) => (i === index ? v : a))
                            )
                          }
                        }}
                      />
                      {index < lanAllowedIpsInput.length && (
                        <Button
                          className="ml-2"
                          size="sm"
                          variant="flat"
                          color="warning"
                          onPress={() =>
                            setLanAllowedIpsInput(lanAllowedIpsInput.filter((_, i) => i !== index))
                          }
                        >
                          <MdDeleteForever className="text-lg" />
                        </Button>
                      )}
                    </div>
                  )
                })}
              </div>
              <Divider className="mb-2" />
              <SettingItem title={t('mihomo.disallowedIpSegments')}>
                {JSON.stringify(lanDisallowedIpsInput) !== JSON.stringify(lanDisallowedIps) && (
                  <Button
                    data-keep-window
                    size="sm"
                    color="primary"
                    onPress={() => {
                      onChangeNeedRestart({ 'lan-disallowed-ips': lanDisallowedIpsInput })
                    }}
                  >
                    {t('mihomo.confirm')}
                  </Button>
                )}
              </SettingItem>
              <div className="flex flex-col items-stretch mt-2">
                {[...lanDisallowedIpsInput, ''].map((ipcidr, index) => {
                  return (
                    <div key={index} className="flex mb-2">
                      <Input
                        size="sm"
                        fullWidth
                        placeholder="IP 段"
                        value={ipcidr || ''}
                        onValueChange={(v) => {
                          if (index === lanDisallowedIpsInput.length) {
                            setLanDisallowedIpsInput([...lanDisallowedIpsInput, v])
                          } else {
                            setLanDisallowedIpsInput(
                              lanDisallowedIpsInput.map((a, i) => (i === index ? v : a))
                            )
                          }
                        }}
                      />
                      {index < lanDisallowedIpsInput.length && (
                        <Button
                          className="ml-2"
                          size="sm"
                          variant="flat"
                          color="warning"
                          onPress={() =>
                            setLanDisallowedIpsInput(
                              lanDisallowedIpsInput.filter((_, i) => i !== index)
                            )
                          }
                        >
                          <MdDeleteForever className="text-lg" />
                        </Button>
                      )}
                    </div>
                  )
                })}
              </div>
              <Divider className="mb-2" />
            </>
          )}
          <SettingItem title={t('mihomo.userVerification')}>
            {JSON.stringify(authenticationInput) !== JSON.stringify(authentication) && (
              <Button
                data-keep-window
                size="sm"
                color="primary"
                onPress={() => {
                  onChangeNeedRestart({ authentication: authenticationInput })
                }}
              >
                {t('mihomo.confirm')}
              </Button>
            )}
          </SettingItem>
          <div className="flex flex-col items-stretch mt-2">
            {[...authenticationInput, ''].map((auth, index) => {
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
                        if (index === authenticationInput.length) {
                          setAuthenticationInput([...authenticationInput, `${v}:${pass || ''}`])
                        } else {
                          setAuthenticationInput(
                            authenticationInput.map((a, i) =>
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
                        if (index === authenticationInput.length) {
                          setAuthenticationInput([...authenticationInput, `${user || ''}:${v}`])
                        } else {
                          setAuthenticationInput(
                            authenticationInput.map((a, i) =>
                              i === index ? `${user || ''}:${v}` : a
                            )
                          )
                        }
                      }}
                    />
                    {index < authenticationInput.length && (
                      <Button
                        className="ml-2"
                        size="sm"
                        variant="flat"
                        color="warning"
                        onPress={() =>
                          setAuthenticationInput(authenticationInput.filter((_, i) => i !== index))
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
          <SettingItem title={t('mihomo.skipAuthPrefixes')}>
            {JSON.stringify(skipAuthPrefixesInput) !== JSON.stringify(skipAuthPrefixes) && (
              <Button
                data-keep-window
                size="sm"
                color="primary"
                onPress={() => {
                  onChangeNeedRestart({ 'skip-auth-prefixes': skipAuthPrefixesInput })
                }}
              >
                {t('mihomo.confirm')}
              </Button>
            )}
          </SettingItem>
          <div className="flex flex-col items-stretch mt-2">
            {[...skipAuthPrefixesInput, ''].map((ipcidr, index) => {
              return (
                <div key={index} className="flex mb-2">
                  <Input
                    isDisabled={index === 0}
                    size="sm"
                    fullWidth
                    placeholder={t('mihomo.ipSegment.placeholder')}
                    value={ipcidr || ''}
                    onValueChange={(v) => {
                      if (index === skipAuthPrefixesInput.length) {
                        setSkipAuthPrefixesInput([...skipAuthPrefixesInput, v])
                      } else {
                        setSkipAuthPrefixesInput(
                          skipAuthPrefixesInput.map((a, i) => (i === index ? v : a))
                        )
                      }
                    }}
                  />
                  {index < skipAuthPrefixesInput.length && index !== 0 && (
                    <Button
                      className="ml-2"
                      size="sm"
                      variant="flat"
                      color="warning"
                      onPress={() =>
                        setSkipAuthPrefixesInput(
                          skipAuthPrefixesInput.filter((_, i) => i !== index)
                        )
                      }
                    >
                      <MdDeleteForever className="text-lg" />
                    </Button>
                  )}
                </div>
              )
            })}
          </div>
          <Divider className="mb-2" />
          <SettingItem title={t('mihomo.unifiedDelay')} divider>
            <Switch
              size="sm"
              isDisabled={restarting}
              isSelected={unifiedDelay}
              onValueChange={(v) => {
                onChangeNeedRestart({ 'unified-delay': v })
              }}
            />
          </SettingItem>
          <SettingItem title={t('mihomo.tcpConcurrent')} divider>
            <Switch
              size="sm"
              isDisabled={restarting}
              isSelected={tcpConcurrent}
              onValueChange={(v) => {
                onChangeNeedRestart({ 'tcp-concurrent': v })
              }}
            />
          </SettingItem>
          <SettingItem title={t('mihomo.storeSelectedNode')} divider>
            <Switch
              size="sm"
              isDisabled={restarting}
              isSelected={storeSelected}
              onValueChange={(v) => {
                onChangeNeedRestart({ profile: { 'store-selected': v } })
              }}
            />
          </SettingItem>
          <SettingItem title={t('mihomo.storeFakeIp')} divider>
            <Switch
              size="sm"
              isDisabled={restarting}
              isSelected={storeFakeIp}
              onValueChange={(v) => {
                onChangeNeedRestart({ profile: { 'store-fake-ip': v } })
              }}
            />
          </SettingItem>
          <SettingItem title={t('mihomo.disableLoopbackDetector')} divider>
            <Switch
              size="sm"
              isDisabled={restarting}
              isSelected={disableLoopbackDetector}
              onValueChange={(v) => {
                handleConfigChangeWithRestart('disableLoopbackDetector', v)
              }}
            />
          </SettingItem>
          <SettingItem title={t('mihomo.disableEmbedCA')} divider>
            <Switch
              size="sm"
              isDisabled={restarting}
              isSelected={disableEmbedCA}
              onValueChange={(v) => {
                handleConfigChangeWithRestart('disableEmbedCA', v)
              }}
            />
          </SettingItem>
          <SettingItem title={t('mihomo.disableSystemCA')} divider>
            <Switch
              size="sm"
              isDisabled={restarting}
              isSelected={disableSystemCA}
              onValueChange={(v) => {
                handleConfigChangeWithRestart('disableSystemCA', v)
              }}
            />
          </SettingItem>
          <SettingItem title={t('mihomo.skipSystemIpv6Check')} divider>
            <Switch
              size="sm"
              isDisabled={restarting}
              isSelected={skipSystemIpv6Check}
              onValueChange={(v) => {
                handleConfigChangeWithRestart('skipSystemIpv6Check', v)
              }}
            />
          </SettingItem>
          <SettingItem title={t('mihomo.skipSafePathCheck')} divider>
            <Switch
              size="sm"
              isDisabled={restarting}
              isSelected={skipSafePathCheck}
              onValueChange={(v) => {
                handleConfigChangeWithRestart('skipSafePathCheck', v)
              }}
            />
          </SettingItem>
          <SettingItem title={t('mihomo.safePaths')} divider>
            <div className="flex w-[70%]">
              {safePathsInput !== safePaths && (
                <Button
                  data-keep-window
                  size="sm"
                  color="primary"
                  className="mr-2"
                  onPress={() => {
                    handleConfigChangeWithRestart('safePaths', safePathsInput)
                  }}
                >
                  {t('mihomo.confirm')}
                </Button>
              )}

              <Input
                size="sm"
                // className="w-[200px]"
                value={safePathsInput}
                onValueChange={(v) => {
                  setSafePathsInput(v)
                }}
              />
            </div>
          </SettingItem>
          <SettingItem title={t('mihomo.logRetentionDays')} divider>
            <Input
              size="sm"
              type="number"
              min={1}
              className="w-[100px]"
              value={maxLogDaysInput}
              onValueChange={(v) => {
                setMaxLogDaysInput(v)
                if (/^\d+$/.test(v)) {
                  const parsed = Number(v)
                  if (Number.isSafeInteger(parsed) && parsed >= 1) {
                    patchAppConfig({ maxLogDays: parsed })
                  }
                }
              }}
            />
          </SettingItem>
          <SettingItem title={t('mihomo.logLevel')} divider>
            <BaseSelect
              disableAnimation
              isDisabled={restarting}
              classNames={{ trigger: 'data-[hover=true]:bg-default-200' }}
              className="w-[100px]"
              size="sm"
              aria-label={t('mihomo.selectLogLevel')}
              selectedKeys={new Set([logLevel])}
              disallowEmptySelection={true}
              onSelectionChange={(v) => {
                onChangeNeedRestart({ 'log-level': v.currentKey as LogLevel })
              }}
            >
              <SelectItem key="silent">{t('mihomo.silent')}</SelectItem>
              <SelectItem key="error">{t('mihomo.error')}</SelectItem>
              <SelectItem key="warning">{t('mihomo.warning')}</SelectItem>
              <SelectItem key="info">{t('mihomo.info')}</SelectItem>
              <SelectItem key="debug">{t('mihomo.debug')}</SelectItem>
            </BaseSelect>
          </SettingItem>
          <SettingItem title={t('mihomo.findProcess')} divider>
            <BaseSelect
              disableAnimation
              isDisabled={restarting}
              classNames={{ trigger: 'data-[hover=true]:bg-default-200' }}
              className="w-[100px]"
              size="sm"
              aria-label={t('mihomo.selectFindProcessMode')}
              selectedKeys={new Set([findProcessMode])}
              disallowEmptySelection={true}
              onSelectionChange={(v) => {
                onChangeNeedRestart({ 'find-process-mode': v.currentKey as FindProcessMode })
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
