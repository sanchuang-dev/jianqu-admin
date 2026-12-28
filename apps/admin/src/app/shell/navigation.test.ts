import { describe, expect, it } from 'vitest'
import { activeMenuKey, filterNavigation, isPageVisible, NAV_KEYS } from './navigation'

describe('application navigation', () => {
  it('matches actual routes, not unregistered descendants', () => {
    expect(activeMenuKey('/')).toBe('/')
    expect(activeMenuKey('/RECORDS/')).toBe('/records')
    expect(activeMenuKey('/components/data-panel')).toBe('/components/data-panel')
    expect(activeMenuKey('/records/missing')).toBeUndefined()
    expect(activeMenuKey('/components/data-panel/missing')).toBeUndefined()
    expect(activeMenuKey('/missing')).toBeUndefined()
  })
  it('searches visible routes and preserves group matches', () => {
    expect(filterNavigation('业务管理', 'operator').groups[0]?.pages.map(page => page.key)).toEqual(['/devices', '/apps', '/device-ops', '/records'])
    expect(filterNavigation('组件', 'admin').groups[0]?.pages.map(page => page.key)).toEqual(['/components/data-panel', '/components/charts', '/components/feedback'])
    expect(filterNavigation('不存在', 'admin')).toEqual({ showHome: false, groups: [] })
    expect(isPageVisible({ key: '/admin', label: '管理员', roles: ['admin'] }, 'operator')).toBe(false)
    expect([...NAV_KEYS]).toEqual(['/', '/devices', '/apps', '/device-ops', '/records', '/xiaonuan/sos', '/xiaonuan/usage', '/xiaonuan/models', '/xiaonuan/settings', '/rental/plans', '/rental/orders', '/rental/leases', '/rental/payment-channel', '/components/data-panel', '/components/charts', '/components/feedback', '/system/accounts', '/compute', '/system/runtime', '/system/audit', '/profile'])
    expect(filterNavigation('大模型', 'admin').groups[0]?.pages[0]?.key).toBe('/xiaonuan/models')
    expect(filterNavigation('大模型', 'operator').groups).toEqual([])
    expect(filterNavigation('SOS', 'operator').groups[0]?.pages[0]?.key).toBe('/xiaonuan/sos')
    expect(filterNavigation('租赁与交易', 'operator').groups[0]?.pages.map(page => page.key)).toEqual(['/rental/plans', '/rental/orders', '/rental/leases'])
    expect(filterNavigation('系统管理', 'operator').groups).toEqual([])
    expect(filterNavigation('计算资源', 'admin').groups[0]?.pages[0]?.key).toBe('/compute')
    expect(filterNavigation('计算资源', 'operator').groups).toEqual([])
    expect(filterNavigation('运行环境', 'admin').groups[0]?.pages[0]?.key).toBe('/system/runtime')
    expect(filterNavigation('操作日志', 'admin').groups[0]?.pages[0]?.key).toBe('/system/audit')
    expect(filterNavigation('操作日志', 'operator').groups).toEqual([])
  })
})
