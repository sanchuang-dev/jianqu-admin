import type { Identity } from '@starter/contracts'

type Role = Identity['role']

export interface NavPage {
  readonly key: string
  readonly label: string
  /** Menu visibility is presentation only; API authorization is authoritative. */
  readonly roles?: readonly Role[]
}

export type NavIconKey = 'workbench' | 'business' | 'components' | 'system'

export interface NavGroup {
  readonly key: string
  readonly label: string
  readonly icon: NavIconKey
  readonly pages: readonly NavPage[]
}

export const HOME_PAGE: NavPage = { key: '/', label: '工作台' }
export const HOME_ICON: NavIconKey = 'workbench'

export const NAV_GROUPS: readonly NavGroup[] = [
  { key: 'business', label: '业务管理', icon: 'business', pages: [
    { key: '/devices', label: '设备管理' },
    { key: '/apps', label: '应用管理' },
    { key: '/device-ops', label: '设备运维' },
    { key: '/records', label: '记录管理' },
  ] },
  { key: 'xiaonuan', label: '小暖管理', icon: 'business', pages: [
    { key: '/xiaonuan/sos', label: 'SOS 求助' },
    { key: '/xiaonuan/usage', label: '语音用量' },
    { key: '/xiaonuan/models', label: '大模型管理', roles: ['admin'] },
    { key: '/xiaonuan/settings', label: '语音服务', roles: ['admin'] },
  ] },
  { key: 'rental', label: '租赁与交易', icon: 'business', pages: [
    { key: '/rental/plans', label: '租赁套餐' },
    { key: '/rental/orders', label: '租赁订单' },
    { key: '/rental/leases', label: '设备租约' },
    { key: '/rental/payment-channel', label: '支付渠道', roles: ['admin'] },
  ] },
  { key: 'components', label: '界面组件', icon: 'components', pages: [
    { key: '/components/data-panel', label: '数据面板' },
    { key: '/components/charts', label: '图表' },
    { key: '/components/feedback', label: '反馈与表单' },
  ] },
  { key: 'system', label: '系统管理', icon: 'system', pages: [
    { key: '/system/accounts', label: '账户管理', roles: ['admin'] },
    { key: '/compute', label: '计算资源', roles: ['admin'] },
    { key: '/system/runtime', label: '运行环境', roles: ['admin'] },
    { key: '/system/audit', label: '操作日志', roles: ['admin'] },
  ] },
]

export const NAV_PAGES: readonly NavPage[] = [
  HOME_PAGE,
  ...NAV_GROUPS.flatMap(group => group.pages),
  { key: '/profile', label: '个人资料' },
]
export const NAV_KEYS: ReadonlySet<string> = new Set(NAV_PAGES.map(page => page.key))

/** Match the actual flat routes, including Router's trailing slash and case handling.
 * Unregistered child paths must not create or select a valid work tab. */
export function findNavPage(pathname: string): NavPage | undefined {
  const key = pathname.replace(/\/+$/, '').toLowerCase() || '/'
  return pageForMenuKey(key)
}

export function activeMenuKey(pathname: string): string | undefined {
  return findNavPage(pathname)?.key
}

export function groupForPage(pageKey: string): NavGroup | undefined {
  return NAV_GROUPS.find(group => group.pages.some(page => page.key === pageKey))
}

export function pageForMenuKey(menuKey: string): NavPage | undefined {
  return NAV_PAGES.find(page => page.key === menuKey)
}

export interface NavigationFilter {
  readonly showHome: boolean
  readonly groups: readonly NavGroup[]
}

export function filterNavigation(query: string, role?: Role): NavigationFilter {
  const normalized = query.trim().toLowerCase()
  if (!normalized && !role) return { showHome: true, groups: NAV_GROUPS }

  const visible = (page: NavPage) => isPageVisible(page, role)
  return {
    showHome: visible(HOME_PAGE) && (!normalized || HOME_PAGE.label.toLowerCase().includes(normalized)),
    groups: NAV_GROUPS.flatMap(group => {
      const pages = group.pages.filter(visible)
      if (pages.length === 0) return []
      if (!normalized || group.label.toLowerCase().includes(normalized)) return [{ ...group, pages }]
      const matched = pages.filter(page => page.label.toLowerCase().includes(normalized))
      return matched.length > 0 ? [{ ...group, pages: matched }] : []
    }),
  }
}

export function isPageVisible(page: NavPage, role?: Role): boolean {
  return !role || !page.roles || page.roles.includes(role)
}
