import './utils/live-history'
import React from 'react'
import ReactDOM from 'react-dom/client'
import { createHashRouter, RouterProvider } from 'react-router-dom'
import { ThemeProvider as NextThemesProvider } from 'next-themes'
import { HeroUIProvider } from '@heroui/react'
import { init, platform } from '@renderer/utils/init'
import '@renderer/assets/main.css'
import App from '@renderer/App'
import routes from '@renderer/routes'
import BaseErrorBoundary, { RouterErrorFallback } from './components/base/base-error-boundary'
import { openDevTools, quitApp } from './utils/ipc'
import { AppConfigProvider } from './hooks/use-app-config'
import { ControledMihomoConfigProvider } from './hooks/use-controled-mihomo-config'
import { OverrideConfigProvider } from './hooks/use-override-config'
import { ProfileConfigProvider } from './hooks/use-profile-config'
import { RulesProvider } from './hooks/use-rules'
import { GroupsProvider } from './hooks/use-groups'
import { handleGlobalEscape } from './hooks/use-unsaved-changes'
import './i18n'

let F12Count = 0

const RootLayout: React.FC = () => (
  <BaseErrorBoundary>
    <AppConfigProvider>
      <ControledMihomoConfigProvider>
        <ProfileConfigProvider>
          <OverrideConfigProvider>
            <GroupsProvider>
              <RulesProvider>
                <App />
              </RulesProvider>
            </GroupsProvider>
          </OverrideConfigProvider>
        </ProfileConfigProvider>
      </ControledMihomoConfigProvider>
    </AppConfigProvider>
  </BaseErrorBoundary>
)

init().then(() => {
  const router = createHashRouter([
    {
      path: '/',
      element: <RootLayout />,
      errorElement: <RouterErrorFallback />,
      children: routes
    }
  ])

  document.addEventListener('keydown', (e) => {
    if (platform !== 'darwin' && e.ctrlKey && e.key === 'q') {
      e.preventDefault()
      quitApp()
    }
    if (platform === 'darwin' && e.metaKey && e.key === 'q') {
      e.preventDefault()
      quitApp()
    }
    if (e.key === 'Escape') {
      if (
        e.defaultPrevented ||
        document.querySelector(
          '[role="dialog"], [role="alertdialog"], [role="listbox"], [role="menu"]'
        )
      ) {
        return
      }
      e.preventDefault()
      if (!handleGlobalEscape()) {
        window.close()
      }
    }
    if (e.key === 'F12') {
      e.preventDefault()
      F12Count++
      if (F12Count >= 5) {
        openDevTools()
        F12Count = 0
      }
    }
  })
  ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
    <React.StrictMode>
      <HeroUIProvider>
        <NextThemesProvider attribute="class" enableSystem defaultTheme="dark">
          <BaseErrorBoundary>
            <RouterProvider router={router} />
          </BaseErrorBoundary>
        </NextThemesProvider>
      </HeroUIProvider>
    </React.StrictMode>
  )
})
