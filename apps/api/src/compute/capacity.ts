import { z } from 'zod'

const modes = ['sync', 'stream', 'async'] as const
export type Mode = typeof modes[number]
const single = z.int().min(0).max(1)
const services = z.array(z.enum(modes)).max(modes.length)

// A report describes one authenticated worker process, not a scheduling decision.
// Each of the three fixed samples has one independent executor on that worker.
export const capacityReportSchema = z.strictObject({
  bootId: z.string().trim().min(1).max(128),
  slots: z.int().min(1).max(2),
  cpuCount: z.int().positive(),
  freeMemoryMiB: z.int().nonnegative(),
  freeDiskMiB: z.int().nonnegative(),
  runningJobs: single,
  activeStreams: single,
  activeSync: single,
  services: services.optional(),
  warm: services.optional(),
  gpu: z.strictObject({
    model: z.string().min(1).max(128),
    freeMemoryMiB: z.int().nonnegative(),
    busy: z.boolean(),
  }).optional(),
})
export type CapacityReport = z.infer<typeof capacityReportSchema>
export type Reservation = {
  id: string
  bootId: string
  release(): void
  uncertain(): void
}
type GPU = { model: string, memoryMiB: number }
type Hold = { gpu: boolean, unknown: boolean }
type Worker = {
  report: CapacityReport
  seen: number
  holds: Map<Mode, Hold>
  last: Record<Mode, number>
}
const counter = { sync: 'activeSync', stream: 'activeStreams', async: 'runningJobs' } as const

// TEST budgets for PNG, NDJSON, and the fixed two-thread H.264 profile.
// The service process still enforces its own limits before execution.
const cost = {
  sync: { threads: 1, memory: 16, disk: 0 },
  stream: { threads: 1, memory: 4, disk: 0 },
  async: { threads: 2, memory: 512, disk: 64 },
}

function loadFor(worker: Worker, mode: Mode, gpu?: GPU) {
  const { report, holds } = worker
  if (report.services && !report.services.includes(mode)) return
  if (holds.has(mode) || report[counter[mode]]) return
  if (gpu && (!report.gpu || report.gpu.busy || report.gpu.model !== gpu.model ||
      !Number.isSafeInteger(gpu.memoryMiB) || gpu.memoryMiB < 1 || report.gpu.freeMemoryMiB < gpu.memoryMiB)) return
  // Keep one real-time slot. A background job may share the machine with
  // a real-time request even when the latter arrived first.
  if (mode === 'async' && report.slots < 2) return

  let used = 0
  let { memory, disk, threads } = cost[mode]
  for (const other of modes) {
    const held = holds.get(other)
    if (gpu && held?.gpu) return
    const measured = report[counter[other]]
    if (!held && !measured) continue
    used++
    threads += cost[other].threads
    // The report already subtracts resident work. Reserve extra memory
    // and disk only for work the node has not yet observed.
    if (!measured) {
      memory += cost[other].memory
      disk += cost[other].disk
    }
  }
  if (used >= report.slots || threads > report.cpuCount ||
      report.freeMemoryMiB < 1024 + memory || report.freeDiskMiB < disk) return
  return used / report.slots
}

// One BCM process owns this table. All operations are synchronous. Authentication,
// generation and mapping health remain the responsibility of the pool.
export class Capacity {
  private readonly workers = new Map<string, Worker>()
  private readonly draining = new Set<string>()
  private sequence = 0
  private readonly now: () => number

  constructor(now: () => number = () => performance.now()) {
    this.now = now
  }

  heartbeat(id: string, report: CapacityReport) {
    const worker = this.workers.get(id)
    if (!worker || worker.report.bootId !== report.bootId) {
      // Agent startup reconciles the journal first. Reported busy slots
      // count even if BCM has no corresponding in-process reservation.
      this.workers.set(id, {
        report: { ...report }, seen: this.now(), holds: new Map(), last: { sync: 0, stream: 0, async: 0 },
      })
      return
    }
    worker.report = { ...report }
    worker.seen = this.now()
    for (const [mode, hold] of worker.holds) {
      if (hold.unknown && !report[counter[mode]]) worker.holds.delete(mode)
    }
  }

  drop(id: string) {
    const worker = this.workers.get(id)
    if (!worker) return
    worker.seen = -Infinity
    for (const hold of worker.holds.values()) hold.unknown = true
  }

  // Capability is distinct from free capacity. A busy executor may serve the next turn.
  supports(id: string, ...required: Mode[]) {
    const worker = this.workers.get(id)
    if (!worker || this.draining.has(id) || this.now() - worker.seen >= 6000) return false
    const services = worker.report.services
    return !services || required.every(mode => services.includes(mode))
  }

  // Require a fresh, authenticated idle report after stopping admission.
  // Keep this barrier across reconnects and process changes until released.
  drain(id: string) {
    const worker = this.workers.get(id)
    if (!worker || this.draining.has(id)) throw Error('Cannot drain worker')
    this.draining.add(id)
    const previous = worker.report
    let closed = false
    return {
      idle: () => {
        const current = this.workers.get(id)
        return !closed && current === worker && worker.report !== previous &&
          this.now() - worker.seen < 6000 && !worker.holds.size &&
          modes.every(mode => !worker.report[counter[mode]])
      },
      release: () => {
        if (!closed) this.draining.delete(id)
        closed = true
      },
    }
  }

  reserve(mode: Mode, eligible: (id: string) => boolean, gpu?: GPU): Reservation | undefined {
    const now = this.now()
    let best: { worker: Worker, id: string, warm: boolean, load: number } | undefined
    for (const [id, worker] of this.workers) {
      if (this.draining.has(id) || now - worker.seen >= 6000 || !eligible(id)) continue
      const load = loadFor(worker, mode, gpu)
      if (load === undefined) continue
      const warm = worker.report.warm?.includes(mode) ?? true
      if (!best || (warm && !best.warm) || (warm === best.warm &&
          (load < best.load || (load === best.load && worker.last[mode] < best.worker.last[mode])))) {
        best = { worker, id, warm, load }
      }
    }
    if (!best) return
    const { worker, id } = best
    const hold = { gpu: !!gpu, unknown: false }
    worker.holds.set(mode, hold)
    worker.last[mode] = ++this.sequence
    return {
      id, bootId: worker.report.bootId,
      release() {
        // A late callback must not release the next request's slot.
        if (worker.holds.get(mode) !== hold || hold.unknown) return
        worker.holds.delete(mode)
        // A confirmed end is newer than a busy heartbeat for this singleton.
        worker.report[counter[mode]] = 0
      },
      uncertain() { hold.unknown = true },
    }
  }
}
