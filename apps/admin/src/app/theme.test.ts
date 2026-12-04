import { theme } from 'antd'
import { describe, expect, it } from 'vitest'
import { adminTheme, installAdminPalette } from './theme'
import { adminBrand } from './brand'

describe('admin theme primary-only customization', () => {
  it('overrides only primary and derives selection and semantic colors', () => {
    const defaults = theme.getDesignToken()
    const actual = theme.getDesignToken(adminTheme)
    expect(adminTheme.token).toEqual({ colorPrimary: adminBrand.primary.toLowerCase() })
    expect(actual.colorPrimary.toLowerCase()).toBe(adminBrand.primary.toLowerCase())
    expect(actual.colorPrimaryBg).toBe(theme.getDesignToken({ token: adminTheme.token }).colorPrimaryBg)
    expect(actual.colorLink).toBe(defaults.colorLink)
    expect(actual.colorSuccess).toBe(defaults.colorSuccess)
    expect(actual.colorWarning).toBe(defaults.colorWarning)
    expect(actual.colorError).toBe(defaults.colorError)
    expect(actual.colorInfo).toBe(defaults.colorInfo)
    expect(adminTheme.components?.Menu?.itemSelectedBg).toBeUndefined()
    expect(adminTheme.components?.Table?.rowHoverBg).toBeUndefined()
  })

  it('exports derived tokens to the custom workspace chrome', () => {
    const root = document.createElement('div')
    const defaults = theme.getDesignToken(adminTheme)
    installAdminPalette(root)
    expect(root.style.getPropertyValue('--admin-primary')).toBe(defaults.colorPrimary)
    expect(root.style.getPropertyValue('--admin-selected')).toBe(defaults.colorPrimaryBg)
    expect(root.style.getPropertyValue('--admin-canvas')).toBe(defaults.colorBgLayout)
    expect(root.style.getPropertyValue('--admin-surface')).toBe(defaults.colorBgContainer)
  })
})
