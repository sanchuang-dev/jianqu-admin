import type { RuntimeSnapshot } from '@starter/contracts'
export function appendReading(history: RuntimeSnapshot[], reading: RuntimeSnapshot) {
  const last = history.at(-1)
  if (last && reading.sampledAt <= last.sampledAt) return history
  // A lower uptime denotes a restarted process; do not join unrelated samples.
  return [...(last && reading.process.uptimeSeconds < last.process.uptimeSeconds ? [] : history), reading].slice(-60)
}
export function bytesLabel(value: number | null) {
  if (value == null) return '—'
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB']
  let index = 0
  while (value >= 1024 && index < units.length - 1) { value /= 1024; index++ }
  return value.toFixed(index ? 1 : 0) + ' ' + units[index]
}
export function usedPercent(total: number, available: number) {
  return total > 0 ? Math.min(100, Math.max(0, (total - available) * 100 / total)) : null
}
export function durationLabel(seconds: number) {
  const whole = Math.floor(seconds)
  const days = Math.floor(whole / 86400)
  const hours = Math.floor(whole % 86400 / 3600)
  const minutes = Math.floor(whole % 3600 / 60)
  return (days ? days + ' 天 ' : '') + (hours ? hours + ' 小时 ' : '') + minutes + ' 分钟'
}
