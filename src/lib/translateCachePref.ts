/**
 * Translation result cache. Default OFF so lookups stay fresh while testing.
 */

const KEY = 'english-reader:translate-cache-enabled'
type Listener = () => void
const listeners = new Set<Listener>()

export function loadTranslateCacheEnabled(): boolean {
  try {
    return localStorage.getItem(KEY) === '1'
  } catch {
    return false
  }
}

let enabled = loadTranslateCacheEnabled()

export function isTranslateCacheEnabled(): boolean {
  return enabled
}

export function setTranslateCacheEnabled(next: boolean) {
  enabled = next
  try {
    localStorage.setItem(KEY, next ? '1' : '0')
  } catch {
    /* ignore */
  }
  for (const fn of listeners) fn()
}

export function subscribeTranslateCacheEnabled(fn: Listener): () => void {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}
