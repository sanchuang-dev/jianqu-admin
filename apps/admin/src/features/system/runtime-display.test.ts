import { describe, expect, it } from 'vitest'
import type { RuntimeSnapshot } from '@starter/contracts'
import { appendReading, usedPercent, bytesLabel, durationLabel } from './runtime-display'

const reading = (sampledAt: number, uptimeSeconds = sampledAt): RuntimeSnapshot => ({
  sampledAt, sampleWindowMs: null, environment: 'test', rentalTestSimulation: 'not_applicable',
  runtime: { platform: 'test', architecture: 'test', osRelease: 'test', nodeVersion: 'test', appVersion: 'test', buildId: null, appId: 'test' },
  system: { scope: 'os-reported', logicalCpus: 4, cpuPercent: null, memoryTotalBytes: 1024, memoryAvailableBytes: 512, disk: null },
  process: { cpuPercent: null, rssBytes: 1024, heapUsedBytes: 512, heapTotalBytes: 1024, uptimeSeconds, memoryLimitBytes: null, availableParallelism: 4 },
  database: { engine: 'sqlite', ready: true, queryMs: 1, mainFileBytes: 1024, walFileBytes: 0 },
})
describe('runtime display', () => {
  it('retains a bounded ordered history, ignores duplicates and clears history after restart', () => {
    let history: RuntimeSnapshot[] = []
    for (let i = 1; i <= 100; i++) history = appendReading(history, reading(i))
    expect(history).toHaveLength(60)
    expect(history[0]?.sampledAt).toBe(41)
    expect(appendReading(history, reading(100))).toBe(history)
    expect(appendReading(history, reading(101, 1))).toEqual([reading(101, 1)])
  })
  it('formats real bytes and missing data without false percentages', () => {
    expect(bytesLabel(null)).toBe('—')
    expect(bytesLabel(1024)).toBe('1.0 KiB')
    expect(usedPercent(0, 0)).toBeNull()
    expect(usedPercent(1024, 512)).toBe(50)
    expect(durationLabel(3660)).toBe('1 小时 1 分钟')
  })
})
