import { Avatar, Button, Card, CardBody, Chip } from '@heroui/react'
import BasePage from '@renderer/components/base/base-page'
import { useAppConfig } from '@renderer/hooks/use-app-config'
import {
  getImageDataURL,
  mihomoChangeProxy,
  mihomoCloseAllConnections,
  mihomoProxyDelay,
  mihomoUnfixedProxy
} from '@renderer/utils/ipc'
import { CgDetailsLess, CgDetailsMore } from 'react-icons/cg'
import { TbCircleLetterD } from 'react-icons/tb'
import { FaLocationCrosshairs } from 'react-icons/fa6'
import { RxLetterCaseCapitalize } from 'react-icons/rx'
import { useEffect, useMemo, useRef, useState, useCallback } from 'react'
import { GroupedVirtuoso, GroupedVirtuosoHandle } from 'react-virtuoso'
import ProxyItem from '@renderer/components/proxies/proxy-item'
import { IoIosArrowBack } from 'react-icons/io'
import { MdDoubleArrow, MdOutlineSpeed } from 'react-icons/md'
import { useGroups } from '@renderer/hooks/use-groups'
import CollapseInput from '@renderer/components/base/collapse-input'
import { includesIgnoreCase } from '@renderer/utils/includes'
import { useControledMihomoConfig } from '@renderer/hooks/use-controled-mihomo-config'
import { useTranslation } from 'react-i18next'

const GROUP_EXPAND_STATE_KEY = 'proxy_group_expand_state'
const inFlightIcons = new Set<string>()

function getGroupProxies(
  group: IMihomoMixedGroup,
  query: string,
  proxyDisplayOrder: string
): (IMihomoProxy | IMihomoGroup)[] {
  let groupProxies = group.all.filter((proxy) => proxy && includesIgnoreCase(proxy.name, query))
  if (proxyDisplayOrder === 'delay') {
    groupProxies = groupProxies.sort((a, b) => {
      if (a.history.length === 0) return -1
      if (b.history.length === 0) return 1
      if (a.history[a.history.length - 1].delay === 0) return 1
      if (b.history[b.history.length - 1].delay === 0) return -1
      return a.history[a.history.length - 1].delay - b.history[b.history.length - 1].delay
    })
  }
  if (proxyDisplayOrder === 'name') {
    groupProxies = groupProxies.sort((a, b) => a.name.localeCompare(b.name))
  }
  return groupProxies
}

// 自定义 hook 用于管理展开状态（按分组名索引，避免切换 Global/Rule 或订阅后错位）
const useProxyState = (
  groups: IMihomoMixedGroup[]
): {
  virtuosoRef: React.RefObject<GroupedVirtuosoHandle | null>
  isOpen: Record<string, boolean>
  setIsOpen: React.Dispatch<React.SetStateAction<Record<string, boolean>>>
  onScroll: (e: React.UIEvent<HTMLElement>) => void
} => {
  const virtuosoRef = useRef<GroupedVirtuosoHandle>(null)
  const legacyExpandRef = useRef<boolean[] | null>(null)

  // 初始化展开状态（兼容旧版 boolean[] 存储，若 groups 尚未加载则延后迁移避免清空）
  const [isOpen, setIsOpen] = useState<Record<string, boolean>>(() => {
    try {
      const savedState = localStorage.getItem(GROUP_EXPAND_STATE_KEY)
      if (!savedState) return {}
      const parsed = JSON.parse(savedState)
      if (Array.isArray(parsed)) {
        if (groups.length > 0) {
          const migrated: Record<string, boolean> = {}
          groups.forEach((group, idx) => {
            if (parsed[idx]) migrated[group.name] = true
          })
          return migrated
        }
        legacyExpandRef.current = parsed
        return {}
      }
      if (parsed && typeof parsed === 'object') return parsed as Record<string, boolean>
      return {}
    } catch (error) {
      console.error('Failed to load group expand state:', error)
      return {}
    }
  })

  useEffect(() => {
    if (!legacyExpandRef.current || groups.length === 0) return
    const legacy = legacyExpandRef.current
    legacyExpandRef.current = null
    const migrated: Record<string, boolean> = {}
    groups.forEach((group, idx) => {
      if (legacy[idx]) migrated[group.name] = true
    })
    setIsOpen((prev) => ({ ...migrated, ...prev }))
  }, [groups])

  // 保存展开状态
  useEffect(() => {
    if (legacyExpandRef.current !== null) return
    try {
      localStorage.setItem(GROUP_EXPAND_STATE_KEY, JSON.stringify(isOpen))
    } catch (error) {
      console.error('Failed to save group expand state:', error)
    }
  }, [isOpen])

  return {
    virtuosoRef,
    isOpen,
    setIsOpen,
    onScroll: useCallback(() => {
      // 空实现，不再保存滚动位置
    }, [])
  }
}

const Proxies: React.FC = () => {
  const { t } = useTranslation()
  const { controledMihomoConfig } = useControledMihomoConfig()
  const { mode = 'rule' } = controledMihomoConfig || {}
  const { groups = [], mutate } = useGroups()
  const { appConfig, patchAppConfig } = useAppConfig()
  const {
    proxyDisplayMode = 'simple',
    proxyDisplayOrder = 'default',
    autoCloseConnection = true,
    proxyCols = 'auto',
    delayTestConcurrency = 50
  } = appConfig || {}

  const [cols, setCols] = useState(1)
  const { virtuosoRef, isOpen, setIsOpen, onScroll } = useProxyState(groups)
  const [delaying, setDelaying] = useState<Record<string, boolean>>({})
  const [searchValue, setSearchValue] = useState<Record<string, string>>({})
  const proxyChangeQueueRef = useRef(Promise.resolve())
  const mountedRef = useRef(true)
  const delayRunIdsRef = useRef(new Map<string, number>())
  const mutateTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const clearMutateTimer = useCallback((): void => {
    if (mutateTimerRef.current) {
      clearTimeout(mutateTimerRef.current)
      mutateTimerRef.current = null
    }
  }, [])

  const scheduleMutate = useCallback((): void => {
    if (mutateTimerRef.current) return
    mutateTimerRef.current = setTimeout(() => {
      mutateTimerRef.current = null
      if (mountedRef.current) mutate()
    }, 250)
  }, [mutate])

  useEffect(() => {
    mountedRef.current = true
    const runIds = delayRunIdsRef.current
    const unsubscribeCoreUpdated = window.electron.ipcRenderer.on('coreUpdated', () => {
      runIds.clear()
      clearMutateTimer()
      setDelaying({})
    })
    return (): void => {
      mountedRef.current = false
      runIds.clear()
      clearMutateTimer()
      unsubscribeCoreUpdated()
    }
  }, [clearMutateTimer])

  const { groupCounts, allProxies } = useMemo(() => {
    const groupCounts: number[] = []
    const allProxies: (IMihomoProxy | IMihomoGroup)[][] = []
    groups.forEach((group) => {
      if (isOpen[group.name]) {
        const query = searchValue[group.name] || ''
        const groupProxies = getGroupProxies(group, query, proxyDisplayOrder)
        const count = Math.floor(groupProxies.length / cols)
        groupCounts.push(groupProxies.length % cols === 0 ? count : count + 1)
        allProxies.push(groupProxies)
      } else {
        groupCounts.push(0)
        allProxies.push([])
      }
    })
    return { groupCounts, allProxies }
  }, [groups, isOpen, proxyDisplayOrder, cols, searchValue])

  const onChangeProxy = useCallback(
    (group: string, proxy: string): Promise<void> => {
      const next = proxyChangeQueueRef.current.then(async () => {
        await mihomoChangeProxy(group, proxy)
        if (autoCloseConnection) {
          await mihomoCloseAllConnections()
        }
        mutate()
      })
      proxyChangeQueueRef.current = next.catch(() => {})
      return next
    },
    [autoCloseConnection, mutate]
  )

  const onUnfixProxy = useCallback(
    (group: string): Promise<void> => {
      const next = proxyChangeQueueRef.current.then(async () => {
        await mihomoUnfixedProxy(group)
        mutate()
      })
      proxyChangeQueueRef.current = next.catch(() => {})
      return next
    },
    [mutate]
  )

  const onProxyDelay = useCallback(
    async (proxy: string, url?: string, providerName?: string): Promise<IMihomoDelay> => {
      return await mihomoProxyDelay(proxy, url, providerName)
    },
    []
  )

  const onGroupDelay = useCallback(
    async (index: number): Promise<void> => {
      const targetGroup = groups[index]
      if (!targetGroup) return
      const groupName = targetGroup.name
      const runId = (delayRunIdsRef.current.get(groupName) ?? 0) + 1
      delayRunIdsRef.current.set(groupName, runId)
      const isActive = (): boolean =>
        mountedRef.current && delayRunIdsRef.current.get(groupName) === runId

      const query = searchValue[groupName] || ''
      const targetProxies =
        allProxies[index]?.length > 0
          ? allProxies[index]
          : targetGroup.all.filter((proxy) => proxy && includesIgnoreCase(proxy.name, query))
      if (!isOpen[groupName]) {
        setIsOpen((prev) => ({ ...prev, [groupName]: true }))
      }
      setDelaying((prev) => ({ ...prev, [groupName]: true }))

      try {
        // 限制并发数量，切页或重复触发时中止旧循环
        const result: Promise<void>[] = []
        const runningList: Promise<void>[] = []
        for (const proxy of targetProxies) {
          if (!isActive()) break
          const promise = Promise.resolve().then(async () => {
            if (!isActive()) return
            try {
              await mihomoProxyDelay(proxy.name, targetGroup.testUrl, proxy['provider-name'])
            } catch {
              // ignore
            } finally {
              if (isActive()) scheduleMutate()
            }
          })
          result.push(promise)
          const running = promise.then(() => {
            const idx = runningList.indexOf(running)
            if (idx !== -1) runningList.splice(idx, 1)
          })
          runningList.push(running)
          if (runningList.length >= (delayTestConcurrency || 50)) {
            await Promise.race(runningList)
          }
        }
        await Promise.all(result)
      } finally {
        if (isActive()) {
          clearMutateTimer()
          mutate()
          setDelaying((prev) => ({ ...prev, [groupName]: false }))
        }
      }
    },
    [
      allProxies,
      clearMutateTimer,
      groups,
      isOpen,
      searchValue,
      delayTestConcurrency,
      mutate,
      scheduleMutate,
      setIsOpen
    ]
  )

  const calcCols = useCallback((): number => {
    if (proxyCols !== 'auto') {
      return parseInt(proxyCols)
    }
    if (window.matchMedia('(min-width: 1536px)').matches) return 5
    if (window.matchMedia('(min-width: 1280px)').matches) return 4
    if (window.matchMedia('(min-width: 1024px)').matches) return 3
    return 2
  }, [proxyCols])

  useEffect(() => {
    const handleResize = (): void => {
      setCols(calcCols())
    }

    handleResize() // 初始化
    window.addEventListener('resize', handleResize)

    return (): void => {
      window.removeEventListener('resize', handleResize)
    }
  }, [calcCols])

  return (
    <BasePage
      keepWindow={groups.some((group) => Boolean(searchValue[group.name]))}
      title={t('proxies.title')}
      header={
        <>
          <Button
            size="sm"
            isIconOnly
            variant="light"
            className="app-nodrag"
            onPress={() => {
              patchAppConfig({
                proxyDisplayOrder:
                  proxyDisplayOrder === 'default'
                    ? 'delay'
                    : proxyDisplayOrder === 'delay'
                      ? 'name'
                      : 'default'
              })
            }}
          >
            {proxyDisplayOrder === 'default' ? (
              <TbCircleLetterD className="text-lg" title={t('proxies.order.default')} />
            ) : proxyDisplayOrder === 'delay' ? (
              <MdOutlineSpeed className="text-lg" title={t('proxies.order.delay')} />
            ) : (
              <RxLetterCaseCapitalize className="text-lg" title={t('proxies.order.name')} />
            )}
          </Button>
          <Button
            size="sm"
            isIconOnly
            variant="light"
            className="app-nodrag"
            onPress={() => {
              patchAppConfig({
                proxyDisplayMode: proxyDisplayMode === 'simple' ? 'full' : 'simple'
              })
            }}
          >
            {proxyDisplayMode === 'full' ? (
              <CgDetailsMore className="text-lg" title={t('proxies.mode.full')} />
            ) : (
              <CgDetailsLess className="text-lg" title={t('proxies.mode.simple')} />
            )}
          </Button>
        </>
      }
    >
      {mode === 'direct' ? (
        <div className="h-full w-full flex justify-center items-center">
          <div className="flex flex-col items-center">
            <MdDoubleArrow className="text-foreground-500 text-[100px]" />
            <h2 className="text-foreground-500 text-[20px]">{t('proxies.mode.direct')}</h2>
          </div>
        </div>
      ) : (
        <div className="h-[calc(100vh-50px)]">
          <GroupedVirtuoso
            ref={virtuosoRef}
            groupCounts={groupCounts}
            onScroll={onScroll}
            defaultItemHeight={80}
            increaseViewportBy={{ top: 300, bottom: 300 }}
            overscan={500}
            computeItemKey={(index, groupIndex) => {
              let innerIndex = index
              groupCounts.slice(0, groupIndex).forEach((count) => {
                innerIndex -= count
              })
              const proxyIndex = innerIndex * cols
              const proxy = allProxies[groupIndex]?.[proxyIndex]
              return proxy ? `${groupIndex}-${proxy.name}` : `${groupIndex}-${index}`
            }}
            groupContent={(index) => {
              const groupIcon = groups[index]?.icon
              if (
                groupIcon &&
                groupIcon.startsWith('http') &&
                !localStorage.getItem(groupIcon) &&
                !inFlightIcons.has(groupIcon)
              ) {
                inFlightIcons.add(groupIcon)
                getImageDataURL(groupIcon)
                  .then((dataURL) => {
                    localStorage.setItem(groupIcon, dataURL)
                    mutate()
                  })
                  .catch(() => {})
                  .finally(() => {
                    inFlightIcons.delete(groupIcon)
                  })
              }
              const group = groups[index]
              const groupOpen = group ? !!isOpen[group.name] : false
              return group ? (
                <div
                  className={`w-full pt-2 ${index === groupCounts.length - 1 && !groupOpen ? 'pb-2' : ''} px-2`}
                >
                  <Card
                    as="div"
                    isPressable
                    fullWidth
                    onPress={() => {
                      setIsOpen((prev) => ({ ...prev, [group.name]: !prev[group.name] }))
                    }}
                  >
                    <CardBody className="w-full">
                      <div className="flex justify-between">
                        <div className="flex text-ellipsis overflow-hidden whitespace-nowrap">
                          {group.icon ? (
                            <Avatar
                              className="bg-transparent mr-2"
                              size="sm"
                              radius="sm"
                              src={
                                group.icon.startsWith('<svg')
                                  ? `data:image/svg+xml;utf8,${group.icon}`
                                  : localStorage.getItem(group.icon) || group.icon
                              }
                            />
                          ) : null}
                          <div className="text-ellipsis overflow-hidden whitespace-nowrap">
                            <div
                              title={group.name}
                              className="inline flag-emoji h-[32px] text-md leading-[32px]"
                            >
                              {group.name}
                            </div>
                            {proxyDisplayMode === 'full' && (
                              <div
                                title={group.type}
                                className="inline ml-2 text-sm text-foreground-500"
                              >
                                {group.type}
                              </div>
                            )}
                            {proxyDisplayMode === 'full' && (
                              <div className="inline flag-emoji ml-2 text-sm text-foreground-500">
                                {group.now}
                              </div>
                            )}
                          </div>
                        </div>
                        <div className="flex">
                          {proxyDisplayMode === 'full' && (
                            <Chip size="sm" className="my-1 mr-2">
                              {group.all.length}
                            </Chip>
                          )}
                          <CollapseInput
                            title={t('proxies.search.placeholder')}
                            value={searchValue[group.name] || ''}
                            onValueChange={(v) => {
                              setSearchValue((prev) => ({ ...prev, [group.name]: v }))
                            }}
                          />
                          <Button
                            title={t('proxies.locate')}
                            variant="light"
                            size="sm"
                            isIconOnly
                            onPress={() => {
                              const scrollToCurrent = (
                                targetProxies: (IMihomoProxy | IMihomoGroup)[]
                              ): void => {
                                let i = 0
                                for (let j = 0; j < index; j++) {
                                  i += groupCounts[j]
                                }
                                const proxyIdx = targetProxies.findIndex(
                                  (proxy) => proxy.name === group.now
                                )
                                i += Math.floor(Math.max(0, proxyIdx) / cols)
                                virtuosoRef.current?.scrollToIndex({
                                  index: Math.floor(i),
                                  align: 'start'
                                })
                              }
                              if (!isOpen[group.name]) {
                                const targetProxies = getGroupProxies(
                                  group,
                                  searchValue[group.name] || '',
                                  proxyDisplayOrder
                                )
                                setIsOpen((prev) => ({ ...prev, [group.name]: true }))
                                requestAnimationFrame(() => scrollToCurrent(targetProxies))
                              } else {
                                scrollToCurrent(allProxies[index])
                              }
                            }}
                          >
                            <FaLocationCrosshairs className="text-lg text-foreground-500" />
                          </Button>
                          <Button
                            title={t('proxies.delay.test')}
                            variant="light"
                            isLoading={!!delaying[group.name]}
                            size="sm"
                            isIconOnly
                            onPress={() => {
                              onGroupDelay(index)
                            }}
                          >
                            <MdOutlineSpeed className="text-lg text-foreground-500" />
                          </Button>
                          <IoIosArrowBack
                            className={`transition duration-200 ml-2 h-[32px] text-lg text-foreground-500 ${groupOpen ? '-rotate-90' : ''}`}
                          />
                        </div>
                      </div>
                    </CardBody>
                  </Card>
                </div>
              ) : (
                <div>Never See This</div>
              )
            }}
            itemContent={(index, groupIndex) => {
              let innerIndex = index
              groupCounts.slice(0, groupIndex).forEach((count) => {
                innerIndex -= count
              })
              return allProxies[groupIndex] ? (
                <div
                  style={
                    proxyCols !== 'auto'
                      ? { gridTemplateColumns: `repeat(${proxyCols}, minmax(0, 1fr))` }
                      : {}
                  }
                  className={`grid ${proxyCols === 'auto' ? 'sm:grid-cols-2 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5' : ''} ${groupIndex === groupCounts.length - 1 && innerIndex === groupCounts[groupIndex] - 1 ? 'pb-2' : ''} gap-2 pt-2 mx-2`}
                >
                  {Array.from({ length: cols }).map((_, i) => {
                    if (!allProxies[groupIndex][innerIndex * cols + i]) return null
                    return (
                      <ProxyItem
                        key={allProxies[groupIndex][innerIndex * cols + i].name}
                        mutateProxies={mutate}
                        onProxyDelay={onProxyDelay}
                        onSelect={onChangeProxy}
                        onUnfix={onUnfixProxy}
                        proxy={allProxies[groupIndex][innerIndex * cols + i]}
                        group={groups[groupIndex]}
                        proxyDisplayMode={proxyDisplayMode}
                        selected={
                          allProxies[groupIndex][innerIndex * cols + i]?.name ===
                          groups[groupIndex].now
                        }
                      />
                    )
                  })}
                </div>
              ) : (
                <div>Never See This</div>
              )
            }}
          />
        </div>
      )}
    </BasePage>
  )
}

export default Proxies
