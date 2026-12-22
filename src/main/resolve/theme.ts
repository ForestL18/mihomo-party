import { randomUUID } from 'node:crypto'
import { copyFile, readdir, readFile, rename, rm, writeFile } from 'fs/promises'
import { themesDir } from '../utils/dirs'
import path from 'path'
import axios from 'axios'
import AdmZip from 'adm-zip'
import { getControledMihomoConfig } from '../config'
import { existsSync } from 'fs'
import { mainWindow } from '..'
import { floatingWindow } from './floatingWindow'
import { t } from 'i18next'

let insertedCSSKeyMain: string | undefined = undefined
let insertedCSSKeyFloating: string | undefined = undefined
let themePending = Promise.resolve()

function serializeTheme<T>(action: () => Promise<T>): Promise<T> {
  const result = themePending.then(action)
  themePending = result.then(
    () => {},
    () => {}
  )
  return result
}

export function resetMainThemeKey(): void {
  insertedCSSKeyMain = undefined
}

export function resetFloatingThemeKey(): void {
  insertedCSSKeyFloating = undefined
}

async function readThemeInternal(theme: string): Promise<string> {
  try {
    return await readFile(path.join(themesDir(), theme), 'utf-8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return ''
    throw error
  }
}

export function resolveThemes(): Promise<{ key: string; label: string }[]> {
  return serializeTheme(async () => {
    const files = await readdir(themesDir())
    const themes = await Promise.all(
      files
        .filter((file) => file.endsWith('.css'))
        .map(async (file) => {
          const css = await readThemeInternal(file)
          let name = file
          if (css.startsWith('/*')) {
            name = css.split('\n')[0].replace('/*', '').replace('*/', '').trim() || file
          }
          return { key: file, label: name }
        })
    )
    if (themes.find((theme) => theme.key === 'default.css')) {
      return themes
    } else {
      return [{ key: 'default.css', label: t('common.default') }, ...themes]
    }
  })
}

export function fetchThemes(): Promise<void> {
  return serializeTheme(async () => {
    const zipUrl =
      'https://github.com/mihomo-party-org/theme-hub/releases/download/latest/themes.zip'
    const { 'mixed-port': mixedPort = 7890 } = await getControledMihomoConfig()
    const zipData = await axios.get(zipUrl, {
      responseType: 'arraybuffer',
      headers: { 'Content-Type': 'application/octet-stream' },
      proxy: {
        protocol: 'http',
        host: '127.0.0.1',
        port: mixedPort
      }
    })
    const zip = new AdmZip(Buffer.from(zipData.data))
    zip.extractAllTo(themesDir(), true)
  })
}

export function importThemes(files: string[]): Promise<void> {
  return serializeTheme(async () => {
    for (const file of files) {
      if (existsSync(file)) {
        const dest = path.join(
          themesDir(),
          `${Date.now().toString(16)}-${randomUUID().slice(0, 6)}-${path.basename(file)}`
        )
        await copyFile(file, dest)
      }
    }
  })
}

export function readTheme(theme: string): Promise<string> {
  return serializeTheme(() => readThemeInternal(theme))
}

export function writeTheme(theme: string, css: string): Promise<void> {
  return serializeTheme(async () => {
    const target = path.join(themesDir(), theme)
    const temp = `${target}.${randomUUID()}`
    try {
      await writeFile(temp, css, 'utf-8')
      await rename(temp, target)
    } catch (error) {
      await rm(temp, { force: true }).catch(() => {})
      throw error
    }
  })
}

export function applyTheme(theme: string): Promise<void> {
  return serializeTheme(async () => {
    const css = await readThemeInternal(theme)
    if (mainWindow && !mainWindow.isDestroyed()) {
      try {
        if (insertedCSSKeyMain) {
          await mainWindow.webContents.removeInsertedCSS(insertedCSSKeyMain)
          insertedCSSKeyMain = undefined
        }
        insertedCSSKeyMain = await mainWindow.webContents.insertCSS(css)
      } catch {
        insertedCSSKeyMain = undefined
      }
    } else {
      insertedCSSKeyMain = undefined
    }
    if (floatingWindow && !floatingWindow.isDestroyed()) {
      try {
        if (insertedCSSKeyFloating) {
          await floatingWindow.webContents.removeInsertedCSS(insertedCSSKeyFloating)
          insertedCSSKeyFloating = undefined
        }
        insertedCSSKeyFloating = await floatingWindow.webContents.insertCSS(css)
      } catch {
        insertedCSSKeyFloating = undefined
      }
    } else {
      insertedCSSKeyFloating = undefined
    }
  })
}
