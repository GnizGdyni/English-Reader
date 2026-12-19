/**
 * AI modes:
 * - off   → never call AI
 * - smart → Google first; AI only verifies uncertain glosses
 * - only  → always prefer AI (when logged in + VITE_GROQ_ENABLED)
 */

export type AiTestMode = 'off' | 'smart' | 'only'

const KEY = 'english-reader:ai-test-mode'
const REV_KEY = 'english-reader:ai-mode-rev'
type Listener = () => void
const listeners = new Set<Listener>()

function envGroqOn(): boolean {
  return (
    String(import.meta.env.VITE_GROQ_ENABLED ?? '')
      .trim()
      .toLowerCase() === 'true'
  )
}

export function loadAiTestMode(): AiTestMode {
  try {
    const raw = localStorage.getItem(KEY)
    const rev = localStorage.getItem(REV_KEY)
    if (rev !== '2') {
      // Old default was "only". New default is smart unless AI was off.
      const next: AiTestMode =
        raw === 'off' ? 'off' : envGroqOn() ? 'smart' : 'off'
      localStorage.setItem(REV_KEY, '2')
      localStorage.setItem(KEY, next)
      return next
    }
    if (raw === 'off' || raw === 'smart' || raw === 'only') return raw
  } catch {
    /* ignore */
  }
  return envGroqOn() ? 'smart' : 'off'
}

let current: AiTestMode = loadAiTestMode()

export function getAiTestMode(): AiTestMode {
  return current
}

export function setAiTestMode(mode: AiTestMode) {
  current = mode
  try {
    localStorage.setItem(KEY, mode)
  } catch {
    /* ignore */
  }
  for (const fn of listeners) fn()
}

/** Side button: keep a dedicated "only AI" option. */
export function toggleAiOnlyMode(): AiTestMode {
  const next: AiTestMode = current === 'only' ? 'smart' : 'only'
  setAiTestMode(next)
  return next
}

export function subscribeAiTestMode(fn: Listener): () => void {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}
