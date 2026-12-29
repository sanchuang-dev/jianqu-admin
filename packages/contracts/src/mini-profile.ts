import type { DrillBinding } from './mini-drill.js'

// Keys identify fixed fictional editions. A different person needs a new key.
// The desk always uses the receipt's key, independent of the latest grant.
type DrillProfile = Readonly<{
  companion: string
  callback: string
  residence: string
  primary: string
  alternate: string
  onsite: string
}>

export const drillProfiles = {
  'demo-01': {
    companion: '本人随身手机 A',
    callback: '本人 · 模拟分机 A',
    residence: '演练小区甲 · 三栋 201 室',
    primary: '女儿 · 异地 · 模拟分机 B',
    alternate: '儿子 · 异地 · 模拟分机 C',
    onsite: '小区值班员 · 模拟分机 D',
  },
  'demo-02': {
    companion: '本人随身手机 E',
    callback: '本人 · 模拟分机 E',
    residence: '演练院区乙 · 二楼 206 室',
    primary: '指定社工 · 模拟分机 F',
    alternate: '护理主管 · 模拟分机 G',
    onsite: '楼层护理员 · 模拟分机 H',
  },
} as const satisfies Record<DrillBinding['elderId'], DrillProfile>
