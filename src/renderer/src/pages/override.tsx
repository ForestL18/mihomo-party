import {
  Button,
  Divider,
  Dropdown,
  DropdownItem,
  DropdownMenu,
  DropdownTrigger,
  Input
} from '@heroui/react'
import BasePage from '@renderer/components/base/base-page'
import {
  getFilePath,
  readTextFile,
  reorderOverrides as reorderOverridesIpc
} from '@renderer/utils/ipc'
import { useEffect, useRef, useState } from 'react'
import { MdContentPaste } from 'react-icons/md'
import {
  DndContext,
  closestCenter,
  PointerSensor,
  useSensor,
  useSensors,
  DragEndEvent
} from '@dnd-kit/core'
import { SortableContext } from '@dnd-kit/sortable'
import { useOverrideConfig } from '@renderer/hooks/use-override-config'
import OverrideItem from '@renderer/components/override/override-item'
import { FaPlus } from 'react-icons/fa6'
import { HiOutlineDocumentText } from 'react-icons/hi'
import { useTranslation } from 'react-i18next'

const Override: React.FC = () => {
  const { t } = useTranslation()
  const {
    overrideConfig,
    addOverrideItem,
    updateOverrideItem,
    removeOverrideItem,
    mutateOverrideConfig
  } = useOverrideConfig()
  const { items = [] } = overrideConfig || {}
  const [sortedItems, setSortedItems] = useState(items)
  const [importing, setImporting] = useState(false)
  const [fileOver, setFileOver] = useState(false)
  const [url, setUrl] = useState('')
  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: { distance: 5 }
    })
  )
  const handleImport = async (): Promise<void> => {
    const trimmed = url.trim()
    if (importing || !trimmed) return
    setImporting(true)
    try {
      const urlObj = new URL(trimmed)
      const name = urlObj.pathname.split('/').pop()
      await addOverrideItem({
        name: name ? decodeURIComponent(name) : undefined,
        type: 'remote',
        url: trimmed,
        ext: urlObj.pathname.endsWith('.js') ? 'js' : 'yaml'
      })
    } catch (e) {
      alert(e)
    } finally {
      setImporting(false)
    }
  }
  const pageRef = useRef<HTMLDivElement>(null)
  const reorderQueueRef = useRef(Promise.resolve())
  const pendingReordersRef = useRef(0)
  const latestServerItemsRef = useRef(items)
  latestServerItemsRef.current = items

  const onDragEnd = (event: DragEndEvent): void => {
    const { active, over } = event
    if (over && active.id !== over.id) {
      const newOrder = sortedItems.slice()
      const activeIndex = newOrder.findIndex((item) => item.id === active.id)
      const overIndex = newOrder.findIndex((item) => item.id === over.id)
      if (activeIndex === -1 || overIndex === -1) return
      const [moved] = newOrder.splice(activeIndex, 1)
      newOrder.splice(overIndex, 0, moved)
      const ids = newOrder.map((item) => item.id)
      pendingReordersRef.current++
      setSortedItems(newOrder)
      const task = reorderQueueRef.current.then(async () => {
        let failed = false
        try {
          await reorderOverridesIpc(ids)
        } catch (e) {
          failed = true
          alert(e)
        } finally {
          const fresh = await mutateOverrideConfig().catch(() => undefined)
          pendingReordersRef.current--
          if (failed && pendingReordersRef.current === 0) {
            setSortedItems(fresh?.items ?? latestServerItemsRef.current)
          }
        }
      })
      reorderQueueRef.current = task.catch(() => {})
    }
  }

  useEffect(() => {
    const pageEl = pageRef.current
    if (!pageEl) return

    const onDragOver = (e: DragEvent): void => {
      e.preventDefault()
      e.stopPropagation()
      setFileOver(true)
    }
    const onDragLeave = (e: DragEvent): void => {
      e.preventDefault()
      e.stopPropagation()
      setFileOver(false)
    }
    const onDrop = async (event: DragEvent): Promise<void> => {
      event.preventDefault()
      event.stopPropagation()
      try {
        const file = event.dataTransfer?.files?.[0]
        if (!file) return
        if (file.name.endsWith('.js') || file.name.endsWith('.yaml')) {
          const filePath = window.api.webUtils.getPathForFile(file)
          const content = await readTextFile(filePath)
          await addOverrideItem({
            name: file.name,
            type: 'local',
            file: content,
            ext: file.name.endsWith('.js') ? 'js' : 'yaml'
          })
        } else {
          alert(t('override.unsupportedFileType'))
        }
      } catch (e) {
        alert(e)
      } finally {
        setFileOver(false)
      }
    }

    pageEl.addEventListener('dragover', onDragOver)
    pageEl.addEventListener('dragleave', onDragLeave)
    pageEl.addEventListener('drop', onDrop)
    return (): void => {
      pageEl.removeEventListener('dragover', onDragOver)
      pageEl.removeEventListener('dragleave', onDragLeave)
      pageEl.removeEventListener('drop', onDrop)
    }
  }, [])

  useEffect(() => {
    if (pendingReordersRef.current === 0) {
      setSortedItems(items)
    }
  }, [items])

  return (
    <BasePage
      keepWindow={!!url || importing}
      ref={pageRef}
      title={t('override.title')}
      header={
        <>
          <Button
            size="sm"
            variant="light"
            title={t('override.docs')}
            isIconOnly
            className="app-nodrag"
            onPress={() => {
              open(
                'https://github.com/ForestL18/clash-party-docs/blob/master/pages/docs/guide/override/yaml.mdx'
              )
            }}
          >
            <HiOutlineDocumentText className="text-lg" />
          </Button>
        </>
      }
    >
      <div className="sticky top-0 z-40 bg-background">
        <div className="flex p-2">
          <Input
            size="sm"
            value={url}
            onValueChange={setUrl}
            endContent={
              <Button
                size="sm"
                isIconOnly
                variant="light"
                onPress={() => {
                  navigator.clipboard.readText().then((text) => {
                    setUrl(text)
                  })
                }}
              >
                <MdContentPaste className="text-lg" />
              </Button>
            }
          />
          <Button
            size="sm"
            color="primary"
            className="ml-2"
            isDisabled={url.trim() === ''}
            isLoading={importing}
            onPress={handleImport}
          >
            {t('override.import')}
          </Button>
          <Dropdown disableAnimation>
            <DropdownTrigger>
              <Button className="ml-2" size="sm" isIconOnly color="primary">
                <FaPlus />
              </Button>
            </DropdownTrigger>
            <DropdownMenu
              onAction={async (key) => {
                if (key === 'open') {
                  try {
                    const files = await getFilePath(['js', 'yaml'])
                    if (files?.length) {
                      const content = await readTextFile(files[0])
                      const fileName = files[0].split('/').pop()?.split('\\').pop()
                      await addOverrideItem({
                        name: fileName,
                        type: 'local',
                        file: content,
                        ext: fileName?.endsWith('.js') ? 'js' : 'yaml'
                      })
                    }
                  } catch (e) {
                    alert(e)
                  }
                } else if (key === 'new-yaml') {
                  await addOverrideItem({
                    name: t('override.newFile.yaml'),
                    type: 'local',
                    file: t('override.defaultContent.yaml'),
                    ext: 'yaml'
                  })
                } else if (key === 'new-js') {
                  await addOverrideItem({
                    name: t('override.newFile.js'),
                    type: 'local',
                    file: t('override.defaultContent.js'),
                    ext: 'js'
                  })
                }
              }}
            >
              <DropdownItem key="open">{t('override.actions.open')}</DropdownItem>
              <DropdownItem key="new-yaml">{t('override.actions.newYaml')}</DropdownItem>
              <DropdownItem key="new-js">{t('override.actions.newJs')}</DropdownItem>
            </DropdownMenu>
          </Dropdown>
        </div>
        <Divider />
      </div>
      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
        <div
          className={`${fileOver ? 'blur-sm' : ''} grid sm:grid-cols-2 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-2 m-2`}
        >
          <SortableContext
            items={sortedItems.map((item) => {
              return item.id
            })}
          >
            {sortedItems.map((item) => (
              <OverrideItem
                key={item.id}
                addOverrideItem={addOverrideItem}
                removeOverrideItem={removeOverrideItem}
                mutateOverrideConfig={mutateOverrideConfig}
                updateOverrideItem={updateOverrideItem}
                info={item}
              />
            ))}
          </SortableContext>
        </div>
      </DndContext>
    </BasePage>
  )
}

export default Override
