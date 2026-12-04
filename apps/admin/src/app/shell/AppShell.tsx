import { Alert, Button, Drawer, Layout, Typography } from 'antd'
import { useEffect, useState } from 'react'
import { Outlet, useLocation, useNavigate } from 'react-router'
import {
  activeMenuKey,
  groupForPage,
  isPageVisible,
  NAV_KEYS,
  pageForMenuKey,
} from './navigation'
import { useAdminAuth } from '../auth-context'
import { adminBrand } from '../brand'
import { AppSidebar } from './AppSidebar'
import { AccountMenu } from './AccountMenu'
import { WorkTabsBar } from './WorkTabsBar'
import { PageInfoProvider } from '../../components/PageInfoHelp'
import {
  addWorkTab,
  useWorkTabs,
} from './work-tabs'
import './shell.css'

const { Header, Content } = Layout

const COMPACT_NAV_MAX_WIDTH = 768

/**
 * Application shell.
 *
 * The URL is the only source of truth for the current page; the tab strip is a
 * projection of the router location plus sessionStorage-backed open tabs. There
 * is no parallel navigation state to drift out of sync with browser back/forward.
 */
export function AppShell() {
  const { session, error } = useAdminAuth()
  const navigate = useNavigate()
  const location = useLocation()
  const activeKey = activeMenuKey(location.pathname)
  const activeGroup = activeKey ? groupForPage(activeKey) : undefined
  const activePage = activeKey ? pageForMenuKey(activeKey) : undefined
  const persistedTabs = useWorkTabs()
  const [compactNav, setCompactNav] = useState(
    () => typeof window !== 'undefined' && window.innerWidth < COMPACT_NAV_MAX_WIDTH,
  )
  const [navOpen, setNavOpen] = useState(false)

  useEffect(() => {
    const update = () => {
      const nextCompact = window.innerWidth < COMPACT_NAV_MAX_WIDTH
      setCompactNav(nextCompact)
      // Crossing back to the desktop layout must not leave a stale drawer open.
      if (!nextCompact) setNavOpen(false)
    }
    window.addEventListener('resize', update)
    update()
    return () => window.removeEventListener('resize', update)
  }, [])

  useEffect(() => {
    if (activeKey && NAV_KEYS.has(activeKey)) addWorkTab(activeKey)
  }, [activeKey])

  // The strip always keeps 工作台, drops tabs for routes that no longer
  // exist or that this staff role may not open, and shows the current route
  // even when the stored list was pruned.
  const knownTabs = persistedTabs.filter((key) => {
    if (!NAV_KEYS.has(key)) return false
    const page = pageForMenuKey(key)
    return page ? isPageVisible(page, session.user.role) : false
  })
  const withHome = knownTabs.includes('/') ? knownTabs : ['/', ...knownTabs]
  const activeVisible = Boolean(
    activeKey && NAV_KEYS.has(activeKey) && activePage && isPageVisible(activePage, session.user.role),
  )
  const tabKeys =
    activeVisible && activeKey && !withHome.includes(activeKey) ? [...withHome, activeKey] : withHome

  return (
    <Layout className="app-shell" hasSider={!compactNav}>
      {compactNav ? null : (
        <AppSidebar activeKey={activeKey} onNavigate={(key) => navigate(key)} />
      )}

      <Layout className="app-main">
        <Header className="app-header">
          {compactNav ? (
            <Button
              type="text"
              className="app-mobile-nav-trigger"
              aria-label="打开导航菜单"
              aria-expanded={navOpen}
              onClick={() => setNavOpen(true)}
            >
              <span className="app-mobile-nav-bars" aria-hidden="true" />
            </Button>
          ) : null}

          <div className="app-header-title">
            <Typography.Text type="secondary">{activeGroup?.label ?? adminBrand.name}</Typography.Text>
            <span className="app-header-separator" aria-hidden="true">
              /
            </span>
            <Typography.Text strong>{activePage?.label ?? '页面不存在'}</Typography.Text>
          </div>

          <div className="app-header-actions">
            <AccountMenu />
          </div>
        </Header>

        <WorkTabsBar tabKeys={tabKeys} activeKey={activeVisible ? activeKey : undefined} onNavigate={key => navigate(key)} />

        <Content className="app-content">
          {error ? <Alert type="error" showIcon title={error} style={{ marginBottom: 16 }} /> : null}
          <PageInfoProvider key={location.pathname}><Outlet /></PageInfoProvider>
        </Content>
      </Layout>

      {compactNav ? (
        <Drawer
          title="导航菜单"
          placement="left"
          size={280}
          open={navOpen}
          onClose={() => setNavOpen(false)}
          styles={{ body: { padding: 0 } }}
          afterOpenChange={(open) => {
            if (!open) {
              document.querySelector<HTMLButtonElement>('.app-mobile-nav-trigger')?.focus()
            }
          }}
        >
          <AppSidebar
            variant="drawer"
            activeKey={activeKey}
            onNavigate={(key) => {
              navigate(key)
              setNavOpen(false)
            }}
          />
        </Drawer>
      ) : null}
    </Layout>
  )
}
