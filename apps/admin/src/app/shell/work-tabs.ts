import { useSyncExternalStore } from 'react'
import { NAV_KEYS } from './navigation'
import { brand } from '../../shared/brand.generated'

/**
 * Open work tabs, persisted in sessionStorage.
 *
 * Tabs are display state only: the URL remains the source of truth for the
 * current page. sessionStorage keeps the strip for a reload but does not leak
 * one operator's tabs to the next browser session. No router state lives here.
 */
const STORAGE_KEY = brand.appId + ':work-tabs'
const STORAGE_VERSION = 1
const MAX_TABS = 12

const DEFAULT_TABS: readonly string[] = ['/']
const listeners = new Set<() => void>()

function isRouteKey(value: unknown): value is string {
  return typeof value === 'string' && NAV_KEYS.has(value)
}

/** Bounds and de-duplicates whatever browser storage hands back. */
export function sanitizeWorkTabs(value: unknown): string[] {
  const raw = Array.isArray(value) ? value : []
  const tabs = [...new Set(raw.filter(isRouteKey))].filter(key => key !== '/')
  return ['/', ...tabs.slice(0, MAX_TABS - 1)]
}

function loadTabs(): readonly string[] {
  if (typeof window === 'undefined') return DEFAULT_TABS
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY)
    if (!raw) return DEFAULT_TABS
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return DEFAULT_TABS
    const record = parsed as Record<string, unknown>
    if (record.version !== STORAGE_VERSION) return DEFAULT_TABS
    return sanitizeWorkTabs(record.tabs)
  } catch {
    // Storage may be unavailable (private mode, quota); tabs stay in memory.
    return DEFAULT_TABS
  }
}

let openTabs: readonly string[] = loadTabs()

function persist() {
  if (typeof window === 'undefined') return
  try {
    window.sessionStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ version: STORAGE_VERSION, tabs: openTabs }),
    )
  } catch {
    // In-memory tabs still work for this session.
  }
}

function emit() {
  persist()
  for (const listener of listeners) listener()
}

export function getWorkTabsSnapshot(): readonly string[] {
  return openTabs
}

export function subscribeWorkTabs(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function addWorkTab(key: string): void {
  if (!isRouteKey(key) || openTabs.includes(key)) return
  openTabs = ['/', ...openTabs.filter(tab => tab !== '/').slice(-(MAX_TABS - 2)), key]
  emit()
}

export type TabCloseAction = 'close' | 'others' | 'right' | 'all'

/** Calculate against visible tabs and the actual context-menu target.
 * Navigation remains owned by the router; a background close never changes it. */
export function planTabClose(
  tabs: readonly string[],
  activeKey: string | undefined,
  target: string,
  action: TabCloseAction,
): { remaining: readonly string[]; navigateTo?: string } {
  const index = tabs.indexOf(target)
  if (index < 0) return { remaining: tabs }
  const remaining = tabs.filter((key, i) => key === '/' || (
    action === 'close' ? key !== target
      : action === 'others' ? key === target
        : action === 'right' ? i <= index
          : false
  ))
  if (remaining.length === tabs.length) return { remaining }
  if (activeKey !== undefined && remaining.includes(activeKey)) return { remaining }
  if (activeKey === undefined && action !== 'all') return { remaining }
  const next = action === 'all' ? '/'
    : action === 'close' ? remaining[Math.min(index, remaining.length - 1)] ?? '/'
      : target
  return { remaining, navigateTo: next }
}

/** Replace the visible tab set atomically, retaining the pinned home tab. */
export function replaceWorkTabs(tabs: readonly string[]): void {
  const kept = sanitizeWorkTabs(tabs)
  if (kept.length === openTabs.length && kept.every((tab, index) => tab === openTabs[index])) return
  openTabs = kept
  emit()
}

export function resetWorkTabs(): void {
  openTabs = DEFAULT_TABS
  if (typeof window !== 'undefined') {
    try {
      window.sessionStorage.removeItem(STORAGE_KEY)
    } catch {
      // ignore: the in-memory store is already reset
    }
  }
  for (const listener of listeners) listener()
}

export function useWorkTabs(): readonly string[] {
  return useSyncExternalStore(subscribeWorkTabs, getWorkTabsSnapshot, getWorkTabsSnapshot)
}
