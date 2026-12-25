import { Modal, ModalContent, ModalHeader, ModalBody, ModalFooter, Button } from '@heroui/react'
import { BaseEditor } from '@renderer/components/base/base-editor'
import { readTheme } from '@renderer/utils/ipc'
import React, { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

interface Props {
  theme: string
  onCancel: () => void
  onConfirm: (script: string) => void | Promise<void>
}

const CSSEditorModal: React.FC<Props> = (props) => {
  const { t } = useTranslation()
  const { theme, onCancel, onConfirm } = props
  const [currData, setCurrData] = useState('')
  const [loaded, setLoaded] = useState(false)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    let cancelled = false
    setLoaded(false)
    if (theme) {
      void readTheme(theme)
        .then((css) => {
          if (!cancelled) {
            setCurrData(css)
            setLoaded(true)
          }
        })
        .catch((error) => {
          if (!cancelled) alert(error)
        })
    } else {
      setCurrData('')
      setLoaded(true)
    }
    return (): void => {
      cancelled = true
    }
  }, [theme])

  return (
    <Modal
      backdrop="blur"
      classNames={{ backdrop: 'top-[48px]' }}
      size="5xl"
      hideCloseButton
      isOpen={true}
      onOpenChange={onCancel}
      scrollBehavior="inside"
    >
      <ModalContent className="h-full w-[calc(100%-100px)]">
        <ModalHeader className="flex pb-0 app-drag">{t('theme.editor.title')}</ModalHeader>
        <ModalBody className="h-full">
          <BaseEditor
            language="css"
            value={currData}
            readOnly={!loaded}
            onChange={(value) => setCurrData(value || '')}
          />
        </ModalBody>
        <ModalFooter className="pt-0">
          <Button size="sm" variant="light" isDisabled={saving} onPress={onCancel}>
            {t('common.cancel')}
          </Button>
          <Button
            size="sm"
            color="primary"
            isDisabled={!loaded || saving}
            isLoading={saving}
            onPress={async () => {
              if (!loaded || saving) return
              setSaving(true)
              try {
                await onConfirm(currData)
              } finally {
                setSaving(false)
              }
            }}
          >
            {t('common.confirm')}
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  )
}

export default CSSEditorModal
