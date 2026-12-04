import { createRoot } from 'react-dom/client'
import { App as AntApp, ConfigProvider } from 'antd'
import zhCN from 'antd/locale/zh_CN'
import { QueryClientProvider } from '@tanstack/react-query'
import { BrowserRouter } from 'react-router'
import { App } from './app/App'
import { queryClient } from './app/query'
import { adminTheme, installAdminPalette } from './app/theme'
import './index.css'

installAdminPalette(document.documentElement)
const root = document.getElementById('root')
if (!root) throw new Error('Missing root')
createRoot(root).render(
  <ConfigProvider locale={zhCN} theme={adminTheme} button={{ autoInsertSpace: false }}>
    <AntApp><QueryClientProvider client={queryClient}><BrowserRouter><App /></BrowserRouter></QueryClientProvider></AntApp>
  </ConfigProvider>,
)
