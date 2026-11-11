/**
 * Client for Groq smart-gloss fallback (test branch).
 * Enabled only when VITE_GROQ_ENABLED=true.
 */

export type GroqGlossOk = {
  ok: true
  gloss: string
  note?: string
  usedAi: true
  model: string
}

export type GroqGlossErr = {
  ok: false
  reason: string
}

export function isGroqEnabled(): boolean {
  return String(import.meta.env.VITE_GROQ_ENABLED ?? '')
    .trim()
    .toLowerCase() === 'true'
}

/**
 * When to call Groq (test branch):
 * - VITE_GROQ_ALWAYS=true → every lookup (easy to see AI badge)
 * - else: weak classic gloss, OR any lookup that has sentence context
 */
export function needsGroqBoost(
  term: string,
  gloss: string,
  hasContext: boolean,
): boolean {
  if (!isGroqEnabled()) return false

  const always =
    String(import.meta.env.VITE_GROQ_ALWAYS ?? '')
      .trim()
      .toLowerCase() === 'true'
  if (always) return true

  // Test-friendly: with sentence context, try AI to refine sense
  if (hasContext) return true

  const g = gloss.replace(/\s+/g, ' ').trim()
  const t = term.replace(/\s+/g, ' ').trim().toLowerCase()
  if (!g) return true
  if (g.toLowerCase() === t) return true
  if (/mymemory|quota|warning|available free/i.test(g)) return true
  const words = g.split(/\s+/).filter(Boolean)
  if (words.length > 6) return true
  return false
}

export async function fetchGroqGloss(input: {
  term: string
  context?: string
  baseline?: string
}): Promise<GroqGlossOk | GroqGlossErr> {
  if (!isGroqEnabled()) {
    return { ok: false, reason: 'disabled' }
  }

  try {
    const res = await fetch('/api/groq-gloss', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        term: input.term,
        context: input.context,
        baseline: input.baseline,
      }),
      signal: AbortSignal.timeout(4000),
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
