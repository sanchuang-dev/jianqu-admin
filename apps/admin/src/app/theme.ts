import { theme, type ThemeConfig } from 'antd'
import { adminBrand } from './brand'

// Override only the primary color; Ant Design derives the rest.
const tokens = theme.getDesignToken({ token: { colorPrimary: adminBrand.primary } })

// Retain workspace geometry. The utility header is a light surface using
// Ant Design's existing container token rather than its dark navigation header.
export const adminTheme: ThemeConfig = {
  token: { colorPrimary: tokens.colorPrimary },
  components: {
    Layout: {
      headerBg: tokens.colorBgContainer,
      headerHeight: 52,
      headerPadding: '0 16px',
    },
    Menu: { itemHeight: 36 },
    Table: { cellPaddingBlockMD: 10, cellPaddingInlineMD: 16 },
  },
}

// Custom shell CSS consumes the derived design tokens; no parallel palette.
export function installAdminPalette(root: HTMLElement) {
  const aliases = {
    primary: tokens.colorPrimary,
    selected: tokens.colorPrimaryBg,
    canvas: tokens.colorBgLayout,
    surface: tokens.colorBgContainer,
    ink: tokens.colorText,
    muted: tokens.colorTextSecondary,
    subtle: tokens.colorTextTertiary,
    line: tokens.colorBorderSecondary,
    separator: tokens.colorSplit,
    hover: tokens.colorFillAlter,
  }
  for (const [name, value] of Object.entries(aliases)) {
    root.style.setProperty('--admin-' + name, value)
  }
}
