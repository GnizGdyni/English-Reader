/**
 * Vercel serverless: Groq smart gloss (EN→PL).
 * Key stays server-side — never expose GROQ_API_KEY to the client.
 * Requires logged-in Supabase user (Authorization: Bearer <access_token>).
 *
 * POST { term, context?, googleGloss?, verify? }
 * → { ok: true, gloss, note?, keep?, usedAi: true }
 * → { ok: false, reason }
 */

import { verifySupabaseAccessToken } from './verifySupabaseUser.js'

type Body = {
  term?: string
  context?: string
  googleGloss?: string
  verify?: boolean
}

type Ok = {
  ok: true
  gloss: string
  note?: string
  exampleEn?: string
  examplePl?: string
  keep?: boolean
  usedAi: true
  model: string
}

type Err = {
  ok: false
  reason: string
}

const MODEL = 'openai/gpt-oss-120b'
const MAX_TERM = 64
const MAX_CONTEXT = 280

function json(res: { status: (n: number) => { json: (b: unknown) => void } }, status: number, body: Ok | Err) {
  res.status(status).json(body)
}

export default async function handler(
  req: {
    method?: string
    body?: Body
    headers?: Record<string, string | string[] | undefined>
  },
  res: {
    setHeader: (k: string, v: string) => void
    status: (n: number) => { json: (b: unknown) => void; end: () => void }
  },
) {
  res.setHeader('Cache-Control', 'no-store')

  if (req.method === 'OPTIONS') {
    res.status(204).end()
    return
  }

  if (req.method !== 'POST') {
    json(res, 405, { ok: false, reason: 'method_not_allowed' })
    return
  }

  const authRaw = req.headers?.authorization ?? req.headers?.Authorization
  const authHeader = Array.isArray(authRaw) ? authRaw[0] : authRaw
  const user = await verifySupabaseAccessToken(authHeader, {
    url:
      process.env.SUPABASE_URL ||
      process.env.VITE_SUPABASE_URL ||
      process.env.NEXT_PUBLIC_SUPABASE_URL,
    anonKey:
      process.env.SUPABASE_ANON_KEY ||
      process.env.VITE_SUPABASE_ANON_KEY ||
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
  })
  if (!user) {
    json(res, 401, { ok: false, reason: 'auth_required' })
    return
  }

  const apiKey = process.env.GROQ_API_KEY
  if (!apiKey) {
    json(res, 503, { ok: false, reason: 'groq_not_configured' })
    return
  }

  const term = String(req.body?.term ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_TERM)
  if (!term || term.length > MAX_TERM) {
    json(res, 400, { ok: false, reason: 'invalid_term' })
    return
  }

  const context = String(req.body?.context ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_CONTEXT)
  const googleGloss = String(req.body?.googleGloss ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80)
  const verify = req.body?.verify === true && Boolean(googleGloss)

  const system = verify
    ? `Verify EN→PL gloss. JSON only:
{"keep":true,"gloss":"brzegu"}
or {"keep":false,"gloss":"umrzeć","note":"idiom"}
GOOGLE is the candidate. keep=true if GOOGLE fits SENTENCE. keep=false only if clearly wrong; then short PL gloss. Do not invent a fancier synonym.`
    : `EN→PL dictionary gloss. JSON only, no markdown:
{"gloss":"wzdłuż","note":"przyimek","exampleEn":"Walk along the path.","examplePl":"Idź wzdłuż ścieżki."}
gloss=1-4 PL words for TERM (not the sentence). SENTENCE=sense disambiguation only. Do not swap lookalikes (read≠reed). note optional. exampleEn≤10 words + examplePl.`

  const userMsg = verify
    ? `TERM: ${term}\nSENTENCE: ${context || '(none)'}\nGOOGLE: ${googleGloss}`
    : context
      ? `TERM: ${term}\nSENTENCE: ${context}`
      : `TERM: ${term}`

  try {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), 8000)

    const groqRes = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: MODEL,
        temperature: 0.1,
        max_tokens: 500,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: userMsg },
        ],
      }),
      signal: ctrl.signal,
    }).finally(() => clearTimeout(timer))

    if (groqRes.status === 429) {
      json(res, 429, { ok: false, reason: 'rate_limited' })
      return
    }
    if (!groqRes.ok) {
      json(res, 502, { ok: false, reason: `groq_http_${groqRes.status}` })
      return
    }

    const data = (await groqRes.json()) as {
      choices?: Array<{ message?: { content?: string } }>
    }
    const raw = data.choices?.[0]?.message?.content?.trim() ?? ''
    if (!raw) {
      json(res, 502, { ok: false, reason: 'empty_response' })
      return
    }

    let parsed: {
      gloss?: string
      note?: string
      exampleEn?: string
      examplePl?: string
      keep?: boolean
    } | null = null
    try {
      parsed = JSON.parse(raw) as typeof parsed
    } catch {
      const m = raw.match(/\{[\s\S]*\}/)
      if (m) {
        try {
          parsed = JSON.parse(m[0]) as typeof parsed
        } catch {
          parsed = null
        }
      }
    }
    if (!parsed) {
      json(res, 502, { ok: false, reason: 'bad_json' })
      return
    }

    const keep = verify && parsed.keep === true
    const gloss = String(keep ? googleGloss : (parsed.gloss ?? ''))
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 80)
    if (!gloss || (!verify && gloss.toLowerCase() === term.toLowerCase())) {
      json(res, 502, { ok: false, reason: 'weak_gloss' })
      return
    }

    const note = String(parsed.note ?? '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 120)

    const exampleEn = String(parsed.exampleEn ?? '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 90)
    const examplePl = String(parsed.examplePl ?? '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 90)
    const enWords = exampleEn.split(/\s+/).filter(Boolean).length

    const payload: Ok = {
      ok: true,
      gloss,
      usedAi: true,
      model: MODEL,
    }
    if (note) payload.note = note
    if (keep) payload.keep = true
    if (exampleEn && enWords >= 3 && enWords <= 10) {
      payload.exampleEn = exampleEn
      if (examplePl) payload.examplePl = examplePl
    }
    json(res, 200, payload)
  } catch (err) {
    const reason =
      err instanceof Error && err.name === 'AbortError'
        ? 'timeout'
        : 'fetch_error'
    json(res, 504, { ok: false, reason })
  }
}
