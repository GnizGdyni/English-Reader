/**
 * Client for Groq smart-gloss fallback.
 * Enabled when VITE_GROQ_ENABLED=true AND user has a Supabase session
 * AND ai test mode is not "off".
 * Server also verifies the Bearer token — client check alone is not enough.
 */

import { getAiTestMode } from './aiTestMode'
import { getSupabase } from './supabase'

export type SentenceAlignPair = { en: string; pl: string }

export type GroqGlossOk = {
  ok: true
  gloss: string
  note?: string
  /** Short EN example, max ~10 words */
  exampleEn?: string
  examplePl?: string
  /** True when AI accepted the Google gloss unchanged. */
  keep?: boolean
  usedAi: true
  model: string
}

export type GroqGlossErr = {
  ok: false
  reason: string
}

export function isGroqEnabled(): boolean {
  return (
    String(import.meta.env.VITE_GROQ_ENABLED ?? '')
      .trim()
      .toLowerCase() === 'true'
  )
}

async function getAccessToken(): Promise<string | null> {
  const sb = getSupabase()
  if (!sb) return null
  try {
    const { data } = await sb.auth.getSession()
    return data.session?.access_token ?? null
  } catch {
    return null
  }
}

/** True when flag is on, test mode allows AI, and user is logged in. */
export async function canUseGroq(): Promise<boolean> {
  if (!isGroqEnabled()) return false
  if (getAiTestMode() === 'off') return false
  return Boolean(await getAccessToken())
}

const AMBIGUOUS = new Set([
  'bank',
  'date',
  'present',
  'spring',
  'match',
  'bat',
  'letter',
  'light',
  'watch',
  'kind',
  'fair',
  'right',
  'left',
  'plant',
  'charge',
  'fine',
  'story',
  'cold',
  'miss',
  'save',
  'mean',
  'rock',
  'bear',
  'character',
  'sentence',
  'want',
  'awful',
  'presently',
])

/**
 * When to call Groq:
 * - only → every lookup
 * - smart → only uncertain Google glosses
 */
export function needsGroqBoost(
  term: string,
  gloss: string,
  hasContext: boolean,
  usedTagged = false,
): boolean {
  if (!isGroqEnabled()) return false
  const mode = getAiTestMode()
  if (mode === 'off') return false
  if (mode === 'only') return true

  const g = gloss.replace(/\s+/g, ' ').trim()
  const t = term.replace(/\s+/g, ' ').trim().toLowerCase()
  if (!g) return true
  if (g.toLowerCase() === t) return true
  if (/mymemory|quota|warning|available free/i.test(g)) return true
  if (g.split(/\s+/).filter(Boolean).length > 4) return true
  if (!usedTagged) return true
  if (!hasContext) return true
  if (AMBIGUOUS.has(t)) return true
  return false
}

export async function fetchGroqGloss(input: {
  term: string
  context?: string
  googleGloss?: string
  verify?: boolean
}): Promise<GroqGlossOk | GroqGlossErr> {
  if (!isGroqEnabled() || getAiTestMode() === 'off') {
    return { ok: false, reason: 'disabled' }
  }

  const token = await getAccessToken()
  if (!token) {
    return { ok: false, reason: 'auth_required' }
  }

  try {
    const res = await fetch('/api/groq-gloss', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        term: input.term,
        context: input.context,
        googleGloss: input.googleGloss,
        verify: input.verify === true,
      }),
      signal: AbortSignal.timeout(8000),
    })
    const data = (await res.json()) as GroqGlossOk | GroqGlossErr
    if (!data || typeof data !== 'object') {
      return { ok: false, reason: 'bad_payload' }
    }
    return data
  } catch {
    return { ok: false, reason: 'network' }
  }
}

export type GroqSentenceOk = {
  ok: true
  translation: string
  align?: SentenceAlignPair[]
  usedAi: true
  model: string
}

/** Full sentence / selection EN→PL via Groq (logged-in only). */
export async function fetchGroqSentence(input: {
  text: string
}): Promise<GroqSentenceOk | GroqGlossErr> {
  if (!isGroqEnabled() || getAiTestMode() === 'off') {
    return { ok: false, reason: 'disabled' }
  }

  const token = await getAccessToken()
  if (!token) {
    return { ok: false, reason: 'auth_required' }
  }

  try {
    const res = await fetch('/api/groq-sentence', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ text: input.text }),
      signal: AbortSignal.timeout(10000),
    })
    const data = (await res.json()) as GroqSentenceOk | GroqGlossErr
    if (!data || typeof data !== 'object') {
      return { ok: false, reason: 'bad_payload' }
    }
    return data
  } catch {
    return { ok: false, reason: 'network' }
  }
}
