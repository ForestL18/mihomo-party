import { Input } from '@heroui/react'
import { platform } from '@renderer/utils/init'
import { invalidInputProps } from '@renderer/utils/form-style'
import { SettingsDraft, SHORTCUT_KEYS, ShortcutKey } from '@renderer/utils/settings-draft'
import React, { KeyboardEvent } from 'react'
import { useTranslation } from 'react-i18next'
import SettingCard from '../base/base-setting-card'
import SettingItem from '../base/base-setting-item'

const keyMap: Record<string, string> = {
  Backquote: '`',
  Backslash: '\\',
  BracketLeft: '[',
  BracketRight: ']',
  Comma: ',',
  Equal: '=',
  Minus: '-',
  Plus: 'PLUS',
  Period: '.',
  Quote: "'",
  Semicolon: ';',
  Slash: '/',
  Backspace: 'Backspace',
  CapsLock: 'Capslock',
  ContextMenu: 'Contextmenu',
  Space: 'Space',
  Tab: 'Tab',
  Convert: 'Convert',
  Delete: 'Delete',
  End: 'End',
  Help: 'Help',
  Home: 'Home',
  PageDown: 'Pagedown',
  PageUp: 'Pageup',
  Escape: 'Esc',
  PrintScreen: 'Printscreen',
  ScrollLock: 'Scrolllock',
  Pause: 'Pause',
  Insert: 'Insert',
  Suspend: 'Suspend'
}

const SHORTCUT_ITEMS: { key: ShortcutKey; label: string }[] = [
  { key: 'showWindowShortcut', label: 'shortcuts.toggleWindow' },
  { key: 'showFloatingWindowShortcut', label: 'shortcuts.toggleFloatingWindow' },
  { key: 'triggerSysProxyShortcut', label: 'shortcuts.toggleSystemProxy' },
  { key: 'triggerTunShortcut', label: 'shortcuts.toggleTun' },
  { key: 'ruleModeShortcut', label: 'shortcuts.toggleRuleMode' },
  { key: 'globalModeShortcut', label: 'shortcuts.toggleGlobalMode' },
  { key: 'directModeShortcut', label: 'shortcuts.toggleDirectMode' },
  { key: 'quitWithoutCoreShortcut', label: 'shortcuts.toggleLightMode' },
  { key: 'restartAppShortcut', label: 'shortcuts.restartApp' }
]

interface Props {
  draft: SettingsDraft
  dirtyFields: ReadonlySet<keyof SettingsDraft>
  invalidFields: ReadonlySet<keyof SettingsDraft>
  saving: boolean
  onFieldChange: <K extends keyof SettingsDraft>(key: K, value: SettingsDraft[K]) => void
}

const ShortcutConfig: React.FC<Props> = ({
  draft,
  dirtyFields,
  invalidFields,
  saving,
  onFieldChange
}) => {
  const { t } = useTranslation()
  const cardModified = SHORTCUT_KEYS.some((k) => dirtyFields.has(k))

  return (
    <SettingCard title={t('shortcuts.title')} modified={cardModified}>
      {SHORTCUT_ITEMS.map((item, idx) => (
        <SettingItem
          key={item.key}
          title={t(item.label)}
          modified={dirtyFields.has(item.key)}
          divider={idx < SHORTCUT_ITEMS.length - 1}
        >
          <div className="flex justify-end w-[60%]">
            <ShortcutInput
              value={draft[item.key]}
              isDisabled={saving}
              isInvalid={invalidFields.has(item.key)}
              onChange={(next) => onFieldChange(item.key, next)}
            />
          </div>
        </SettingItem>
      ))}
    </SettingCard>
  )
}

const ShortcutInput: React.FC<{
  value: string
  isDisabled: boolean
  isInvalid: boolean
  onChange: (value: string) => void
}> = ({ value, isDisabled, isInvalid, onChange }) => {
  const { t } = useTranslation()

  const parseShortcut = (event: KeyboardEvent): void => {
    event.preventDefault()
    event.stopPropagation()
    let code = event.code
    const key = event.key
    if (code === 'Backspace') {
      onChange('')
      return
    }
    let newValue = ''
    if (event.ctrlKey) {
      newValue = 'Ctrl'
    }
    if (event.shiftKey) {
      newValue = `${newValue}${newValue.length > 0 ? '+' : ''}Shift`
    }
    if (event.metaKey) {
      newValue = `${newValue}${newValue.length > 0 ? '+' : ''}${platform === 'darwin' ? 'Command' : 'Super'}`
    }
    if (event.altKey) {
      newValue = `${newValue}${newValue.length > 0 ? '+' : ''}Alt`
    }
    if (code.startsWith('Key')) {
      code = code.substring(3)
    } else if (code.startsWith('Digit')) {
      code = code.substring(5)
    } else if (code.startsWith('Arrow')) {
      code = code.substring(5)
    } else if (key.startsWith('Arrow')) {
      code = key.substring(5)
    } else if (code.startsWith('Intl')) {
      code = code.substring(4)
    } else if (code.startsWith('Numpad')) {
      if (key.length === 1) {
        code = 'Num' + code.substring(6)
      } else {
        code = key
      }
    } else if (/F\d+/.test(code)) {
      // f1-f12
    } else if (keyMap[code] !== undefined) {
      code = keyMap[code]
    } else {
      code = ''
    }
    onChange(`${newValue}${newValue.length > 0 && code.length > 0 ? '+' : ''}${code}`)
  }

  return (
    <Input
      placeholder={t('shortcuts.input.placeholder')}
      isDisabled={isDisabled}
      {...invalidInputProps(isInvalid)}
      onKeyDown={parseShortcut}
      size="sm"
      isClearable
      onClear={() => onChange('')}
      value={value}
      className="w-full pr-0"
    />
  )
}

export default ShortcutConfig
