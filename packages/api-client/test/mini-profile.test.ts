import { expect, it } from 'vitest'
import { drillBindingSchema, drillElders, drillProfiles } from '@starter/contracts'

it('keeps each drill identity tied to its original fictional directory, with no callable numbers', () => {
  const original = { deviceId: '10000000-0000-4000-8000-000000000001', elderId: 'demo-01' }
  const next = { ...original, elderId: 'demo-02' }
  expect(Object.keys(drillProfiles)).toEqual(Object.keys(drillElders))
  const profile = drillProfiles[drillBindingSchema.parse(original).elderId]
  expect(drillProfiles[drillBindingSchema.parse(next).elderId].callback).not.toBe(profile.callback)
  expect(profile.residence).toContain('演练小区甲')
  for (const { primary, alternate, onsite, callback, companion } of Object.values(drillProfiles)) {
    expect(new Set([primary, alternate, onsite, callback, companion]).size).toBe(5)
    for (const person of [primary, alternate, onsite, callback]) expect(person).toMatch(/模拟分机 [A-H]$/)
  }
  expect(drillBindingSchema.safeParse({ ...original, callback: 'other' }).success).toBe(false)
  expect(drillBindingSchema.safeParse({ ...original, elderId: 'other' }).success).toBe(false)
})
