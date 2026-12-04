import { brand } from '../../shared/brand.generated'
import { afterEach, describe, expect, it } from 'vitest'
import { addWorkTab, getWorkTabsSnapshot, planTabClose, replaceWorkTabs, resetWorkTabs, sanitizeWorkTabs } from './work-tabs'

afterEach(resetWorkTabs)
const records = '/records'
const components = '/components/data-panel'
const tabs = ['/', records, components]

describe('work tab storage', () => {
  it('anchors the workbench, deduplicates, and drops retired routes', () => {
    expect(sanitizeWorkTabs(['/records', '/records', 42, '', '/orders', '/components/data-panel'])).toEqual(tabs)
    expect(sanitizeWorkTabs('nope')).toEqual(['/'])
    expect(sanitizeWorkTabs(['https://evil.example'])).toEqual(['/'])
    expect(sanitizeWorkTabs([...Array.from({ length: 40 }, (_, i) => '/retired-' + i), records])).toEqual(['/', records])
  })

  it('opens only registered tabs and persists a bulk replacement', () => {
    addWorkTab('/retired')
    addWorkTab(records)
    addWorkTab(records)
    addWorkTab(components)
    expect(getWorkTabsSnapshot()).toEqual(tabs)
    replaceWorkTabs([components, '/retired'])
    expect(getWorkTabsSnapshot()).toEqual(['/', components])
    expect(JSON.parse(window.sessionStorage.getItem(brand.appId + ':work-tabs') ?? '{}')).toEqual({ version: 1, tabs: ['/', components] })
  })

  it('persists a versioned snapshot and clears it for the next account', () => {
    addWorkTab(records)
    expect(JSON.parse(window.sessionStorage.getItem(brand.appId + ':work-tabs') ?? '{}')).toEqual({ version: 1, tabs: ['/', records] })
    resetWorkTabs()
    expect(getWorkTabsSnapshot()).toEqual(['/'])
    expect(window.sessionStorage.getItem(brand.appId + ':work-tabs')).toBeNull()
  })
})

describe('VS Code style work tab close actions', () => {
  it('never closes the workbench and ignores missing targets', () => {
    expect(planTabClose(tabs, records, '/', 'close')).toEqual({ remaining: tabs })
    expect(planTabClose(tabs, records, '/retired', 'others')).toEqual({ remaining: tabs })
  })

  it('closes the clicked inactive tab without navigating', () => {
    expect(planTabClose(tabs, records, components, 'close')).toEqual({ remaining: ['/', records] })
  })

  it('selects the right neighbor, then falls back left for active tab closure', () => {
    expect(planTabClose(tabs, records, records, 'close')).toEqual({ remaining: ['/', components], navigateTo: components })
    expect(planTabClose(tabs, components, components, 'close')).toEqual({ remaining: ['/', records], navigateTo: records })
  })

  it('keeps the clicked tab, not the currently active tab, when closing others', () => {
    expect(planTabClose(tabs, components, records, 'others')).toEqual({ remaining: ['/', records], navigateTo: records })
    expect(planTabClose(tabs, records, records, 'others')).toEqual({ remaining: ['/', records] })
    expect(planTabClose(tabs, '/', records, 'others')).toEqual({ remaining: ['/', records] })
  })

  it('closes only tabs to the right of the clicked tab', () => {
    expect(planTabClose(tabs, components, records, 'right')).toEqual({ remaining: ['/', records], navigateTo: records })
    expect(planTabClose(tabs, '/', records, 'right')).toEqual({ remaining: ['/', records] })
    expect(planTabClose(tabs, components, components, 'right')).toEqual({ remaining: tabs })
  })

  it('closes all optional tabs and navigates home if needed', () => {
    expect(planTabClose(tabs, components, records, 'all')).toEqual({ remaining: ['/'], navigateTo: '/' })
    expect(planTabClose(tabs, '/', records, 'all')).toEqual({ remaining: ['/'] })
    expect(planTabClose(tabs, undefined, '/', 'all')).toEqual({ remaining: ['/'], navigateTo: '/' })
  })
})
