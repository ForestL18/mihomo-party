import { Modal, ModalContent, ModalHeader, ModalBody, ModalFooter, Button } from '@heroui/react'
import React, { useEffect, useState } from 'react'
import { BaseEditor } from '../base/base-editor'
import { getFileStr, setFileStr } from '@renderer/utils/ipc'
import yaml from 'yaml'
import { useTranslation } from 'react-i18next'
type Language = 'yaml' | 'javascript' | 'css' | 'json' | 'text'

interface Props {
  onClose: () => void
  path: string
  type: string
  title: string
  privderType: string
  format?: string
}
const Viewer: React.FC<Props> = (props) => {
  const { t } = useTranslation()
  const { type, path, title, format, privderType, onClose } = props
  const [currData, setCurrData] = useState('')
  const [loaded, setLoaded] = useState(false)
  const [saving, setSaving] = useState(false)
  const language: Language = type === 'Inline' || !format || format === 'YamlRule' ? 'yaml' : 'text'

  useEffect(() => {
    let cancelled = false
    setLoaded(false)
    const getContent = async (): Promise<void> => {
      try {
        const fileContent =
          type === 'Inline' ? await getFileStr('config.yaml') : await getFileStr(path)
        if (cancelled) return
        if (type === 'Inline') {
          try {
            const parsedYaml = yaml.parse(fileContent)
            if (privderType === 'proxy-providers') {
              setCurrData(
                yaml.stringify({
                  proxies: parsedYaml?.['proxies']
                })
              )
            } else {
              setCurrData(
                yaml.stringify({
                  rules: parsedYaml?.[privderType]?.[title]?.payload
                })
              )
            }
          } catch {
            setCurrData(fileContent)
          }
        } else {
          setCurrData(fileContent)
        }
        setLoaded(true)
      } catch (error) {
        if (!cancelled) alert(error)
      }
    }
    void getContent()
    return (): void => {
      cancelled = true
    }
  }, [type, path, title, privderType])

  return (
    <Modal
      backdrop="blur"
      classNames={{ backdrop: 'top-[48px]' }}
      size="5xl"
      hideCloseButton
      isOpen={true}
      onOpenChange={onClose}
      scrollBehavior="inside"
    >
      <ModalContent className="h-full w-[calc(100%-100px)]">
        <ModalHeader className="flex pb-0 app-drag">{title}</ModalHeader>
        <ModalBody className="h-full">
          <BaseEditor
            language={language}
            value={currData}
            readOnly={type != 'File' || !loaded}
            onChange={(value) => setCurrData(value)}
          />
        </ModalBody>
        <ModalFooter className="pt-0">
          <Button size="sm" variant="light" isDisabled={saving} onPress={onClose}>
            {t('common.close')}
          </Button>
          {type == 'File' && (
            <Button
              size="sm"
              color="primary"
              isDisabled={!loaded || saving}
              isLoading={saving}
              onPress={async () => {
                if (!loaded || saving) return
                setSaving(true)
                try {
                  await setFileStr(path, currData)
                  onClose()
                } catch (error) {
                  alert(error)
                } finally {
                  setSaving(false)
                }
              }}
            >
              {t('common.save')}
            </Button>
          )}
        </ModalFooter>
      </ModalContent>
    </Modal>
  )
}

export default Viewer
