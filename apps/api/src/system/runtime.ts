import * as os from 'node:os'
import { stat, statfs } from 'node:fs/promises'
import { dirname } from 'node:path'
import { performance } from 'node:perf_hooks'
import { sql } from 'drizzle-orm'
import { runtimeSchema, type RuntimeSnapshot } from '@starter/contracts'
import type { Config } from '../config.js'
import type { Database } from '../db/client.js'
import { brand } from '../brand.generated.js'

type CpuCounters = { total: number; idle: number; cores: number }
function counters(): CpuCounters {
  const cpus = os.cpus()
  return cpus.reduce((result, { times }) => ({
    cores: result.cores,
    total: result.total + Object.values(times).reduce((sum, value) => sum + value, 0),
    idle: result.idle + times.idle,
  }), { total: 0, idle: 0, cores: cpus.length })
}
function captureCpu() {
  return { time: performance.now(), system: counters(), process: process.cpuUsage() }
}
const round = (value: number) => Math.round(value * 100) / 100
export function cpuRates(previous: ReturnType<typeof captureCpu>, current: ReturnType<typeof captureCpu>) {
  const elapsed = current.time - previous.time
  const total = current.system.total - previous.system.total
  const idle = current.system.idle - previous.system.idle
  const processMicros = current.process.user + current.process.system - previous.process.user - previous.process.system
  return {
    system: previous.system.cores === current.system.cores && total > 0 && idle >= 0 && idle <= total ? round(100 * (total - idle) / total) : null,
    process: elapsed > 0 && processMicros >= 0 ? round(processMicros / (elapsed * 10)) : null,
    elapsed,
  }
}
async function fileBytes(path: string, absentIsZero = false) {
  try { return (await stat(path)).size }
  catch (error) { return absentIsZero && (error as NodeJS.ErrnoException).code === 'ENOENT' ? 0 : null }
}
export function reportedMemoryLimit(value: number): number | null {
  // Linux can report an unlimited cgroup sentinel beyond JS safe integers.
  return Number.isSafeInteger(value) && value > 0 ? value : null
}
async function diskUsage(path: string) {
  try {
    const disk = await statfs(dirname(path))
    const totalBytes = disk.blocks * disk.bsize
    const availableBytes = disk.bavail * disk.bsize
    return Number.isSafeInteger(totalBytes) && totalBytes >= 0 && Number.isSafeInteger(availableBytes) && availableBytes >= 0
      ? { totalBytes, availableBytes } : null
  } catch { return null }
}
/** One bounded, on-demand sampler per app; no interval, worker, or persistent history.
 * Concurrent requests reuse the same reading; a fresh reading spans at least 1s. */
export function createRuntimeSampler(db: Database, config: Config) {
  let previous: ReturnType<typeof captureCpu> | undefined
  let cached: RuntimeSnapshot | undefined
  let cachedAt = -Infinity
  let pending: Promise<RuntimeSnapshot> | undefined
  async function collect(): Promise<RuntimeSnapshot> {
    const cpu = captureCpu()
    const rates = previous && cpu.time - previous.time >= 1000 ? cpuRates(previous, cpu) : undefined
    previous = cpu
    const memory = process.memoryUsage()
    const limit = process.constrainedMemory()
    const start = performance.now()
    let ready = false
    let queryMs: number | null = null
    try {
      ready = (await db.get<{ ready: number }>(sql`select 1 as ready`))?.ready === 1
      if (ready) queryMs = round(performance.now() - start)
    } catch { /* A failed probe is a diagnostic result, not a fake success. */ }
    const [disk, mainFileBytes, walFileBytes] = await Promise.all([
      diskUsage(config.databasePath),
      fileBytes(config.databasePath),
      fileBytes(config.databasePath + '-wal', true),
    ])
    return runtimeSchema.parse({
      sampledAt: Date.now(),
      sampleWindowMs: rates ? round(rates.elapsed) : null,
      environment: config.environment,
      deploymentEnvironment: config.deviceBinding?.environment ?? null,
      rentalTestSimulation: config.deviceBinding?.environment === 'TEST'
        ? config.rentalTestSimulated ? 'enabled' : 'disabled'
        : 'not_applicable',
      runtime: { platform: process.platform, architecture: process.arch, osRelease: os.release(), nodeVersion: process.version, appVersion: config.appVersion, buildId: config.buildId, appId: brand.appId },
      system: { scope: 'os-reported', logicalCpus: cpu.system.cores, cpuPercent: rates?.system ?? null, memoryTotalBytes: os.totalmem(), memoryAvailableBytes: os.freemem(), disk },
      process: { cpuPercent: rates?.process ?? null, rssBytes: memory.rss, heapUsedBytes: memory.heapUsed, heapTotalBytes: memory.heapTotal, uptimeSeconds: process.uptime(), memoryLimitBytes: reportedMemoryLimit(limit), availableParallelism: os.availableParallelism() },
      database: { engine: 'sqlite', ready, queryMs, mainFileBytes, walFileBytes },
    })
  }
  return () => {
    if (pending) return pending
    if (cached && performance.now() - cachedAt < 1000) return Promise.resolve(cached)
    pending = collect().then(value => { cached = value; cachedAt = performance.now(); return value }).finally(() => { pending = undefined })
    return pending
  }
}
