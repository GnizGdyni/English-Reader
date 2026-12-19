/**
 * Vercel serverless: Groq full-text EN→PL (sentences / selections).
 * Auth: Authorization Bearer (Supabase access token) required.
 *
 * POST { text }
 * → { ok: true, translation, align?, usedAi: true, model }
 * → { ok: false, reason }
 */

import { verifySupabaseAccessToken } from './verifySupabaseUser.js'

type Body = {
  text?: string
}

type AlignPair = { en: string; pl: string }

type Ok = {
  ok: true
  translation: string
  align?: AlignPair[]
  usedAi: true
  model: string
}

type Err = {
  ok: false
  reason: string
}

const MODEL = 'openai/gpt-oss-120b'
const MAX_TEXT = 900

function json(
  res: { status: (n: number) => { json: (b: unknown) => void } },
  status: number,
  body: Ok | Err,
) {
  res.status(status).json(body)
}

function sanitizeAlign(
  raw: unknown,
  translation: string,
): AlignPair[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const plLower = translation.toLowerCase()
  const out: AlignPair[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const en = String((item as AlignPair).en ?? '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 40)
    const pl = String((item as AlignPair).pl ?? '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 60)
    if (!en || !pl) continue
    if (!plLower.includes(pl.toLowerCase())) continue
    out.push({ en, pl })
    if (out.length >= 24) break
  }
  return out.length ? out : undefined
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

  const text = String(req.body?.text ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_TEXT)
  if (!text || text.length < 2) {
    json(res, 400, { ok: false, reason: 'invalid_text' })
    return
  }

  const system = `EN→PL. JSON only, no markdown:
{"translation":"Upiecze ciasto dla klubu.","align":[{"en":"bake","pl":"Upiecze"},{"en":"cake","pl":"ciasto"}]}
translation=natural Polish for TEXT. align=content words only (skip a/the/of/…); pl must be exact substring of translation.`

  const userMsg = `TEXT: ${text}`

  try {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), 10000)

    const groqRes = await fetch(
      'https://api.groq.com/openai/v1/chat/completions',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: MODEL,
          temperature: 0.15,
          max_tokens: 900,
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: userMsg },
          ],
        }),
        signal: ctrl.signal,
      },
    ).finally(() => clearTimeout(timer))

    if (groqRes.status === 429) {
      json(res, 429, { ok: false, reason: 'rate_limited' })
      return
    }
    if (!groqRes.ok) {
      json(res, 502, { ok: false, reason: `groq_http_${groqRes.status}` })
      return
    }

    const data = (await groqRes.json()) as {
      choices?: Array<{
        message?: { content?: string; reasoning?: string }
      }>
    }
    const msg = data.choices?.[0]?.message
    let raw = String(msg?.content ?? '').trim()
    if (!raw && msg?.reasoning) {
      const m = msg.reasoning.match(/\{[\s\S]*?\}/)
      if (m) raw = m[0]
    }
    if (!raw) {
      json(res, 502, { ok: false, reason: 'empty_response' })
      return
    }

    let parsed: { translation?: string; align?: unknown } | null = null
    try {
      parsed = JSON.parse(raw) as { translation?: string; align?: unknown }
    } catch {
      const m = raw.match(/\{[\s\S]*\}/)
      if (m) {
        try {
          parsed = JSON.parse(m[0]) as {
            translation?: string
            align?: unknown
          }
        } catch {
          parsed = null
        }
      }
    }

    let translation = String(parsed?.translation ?? '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 1200)

    if (!translation && !raw.startsWith('{')) {
      translation = raw.replace(/^["']|["']$/g, '').trim().slice(0, 1200)
    }

    if (!translation || translation.toLowerCase() === text.toLowerCase()) {
      json(res, 502, { ok: false, reason: 'weak_translation' })
      return
    }

    const align = sanitizeAlign(parsed?.align, translation)
    const payload: Ok = {
      ok: true,
      translation,
      usedAi: true,
      model: MODEL,
    }
    if (align) payload.align = align
    json(res, 200, payload)
  } catch (err) {
    const reason =
      err instanceof Error && err.name === 'AbortError'
        ? 'timeout'
        : 'fetch_error'
    json(res, 504, { ok: false, reason })
  }
}
