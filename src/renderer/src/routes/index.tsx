import { lazy } from 'react'
import { Navigate, RouteObject } from 'react-router-dom'

const Override = lazy(() => import('@renderer/pages/override'))
const Proxies = lazy(() => import('@renderer/pages/proxies'))
const Rules = lazy(() => import('@renderer/pages/rules'))
const Settings = lazy(() => import('@renderer/pages/settings'))
const Profiles = lazy(() => import('@renderer/pages/profiles'))
const Logs = lazy(() => import('@renderer/pages/logs'))
const Connections = lazy(() => import('@renderer/pages/connections'))
const Mihomo = lazy(() => import('@renderer/pages/mihomo'))
const Sysproxy = lazy(() => import('@renderer/pages/sysproxy'))
const Tun = lazy(() => import('@renderer/pages/tun'))
const Resources = lazy(() => import('@renderer/pages/resources'))
const DNS = lazy(() => import('@renderer/pages/dns'))
const Sniffer = lazy(() => import('@renderer/pages/sniffer'))
const SubStore = lazy(() => import('@renderer/pages/substore'))

const routes: RouteObject[] = [
  {
    path: '/mihomo',
    element: <Mihomo />
  },
  {
    path: '/sysproxy',
    element: <Sysproxy />
  },
  {
    path: '/tun',
    element: <Tun />
  },
  {
    path: '/proxies',
    element: <Proxies />
  },
  {
    path: '/rules',
    element: <Rules />
  },
  {
    path: '/resources',
    element: <Resources />
  },
  {
    path: '/dns',
    element: <DNS />
  },
  {
    path: '/sniffer',
    element: <Sniffer />
  },
  {
    path: '/logs',
    element: <Logs />
  },
  {
    path: '/connections',
    element: <Connections />
  },
  {
    path: '/override',
    element: <Override />
  },
  {
    path: '/profiles',
    element: <Profiles />
  },
  {
    path: '/settings',
    element: <Settings />
  },
  {
    path: '/substore',
    element: <SubStore />
  },
  {
    index: true,
    element: <Navigate to="/proxies" replace />
  },
  {
    path: '*',
    element: <Navigate to="/proxies" replace />
  }
]

export default routes
