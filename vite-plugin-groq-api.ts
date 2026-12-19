/**
 * Dev/preview middleware for /api/groq-gloss and /api/groq-sentence.
 * Loads GROQ_API_KEY from .env.local via Vite loadEnv.
 * Requires logged-in Supabase user (Authorization: Bearer <access_token>).
 */
import type { Plugin } from 'vite'
import { loadEnv } from 'vite'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { verifySupabaseAccessToken } from './api/verifySupabaseUser.js'

const MODEL = 'openai/gpt-oss-120b'

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    req.on('data', (c) => chunks.push(Buffer.from(c)))
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

function header(req: IncomingMessage, name: string): string | undefined {
  const raw = req.headers[name.toLowerCase()]
  return Array.isArray(raw) ? raw[0] : raw
}

function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
) {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  res.end(JSON.stringify(body))
}

export function groqApiPlugin(): Plugin {
  let apiKey = ''
  let supabaseUrl = ''
  let supabaseAnonKey = ''

  function mount(middlewares: {
    use: (
      fn: (req: IncomingMessage, res: ServerResponse, next: () => void) => void,
    ) => void
  }) {
    middlewares.use(async (req, res, next) => {
      const path = req.url?.split('?')[0] ?? ''
      const isGloss = path === '/api/groq-gloss'
      const isSentence = path === '/api/groq-sentence'
      if (!isGloss && !isSentence) {
        next()
        return
      }

      if (req.method === 'OPTIONS') {
        res.statusCode = 204
        res.end()
        return
      }
      if (req.method !== 'POST') {
        sendJson(res, 405, { ok: false, reason: 'method_not_allowed' })
        return
      }

      const user = await verifySupabaseAccessToken(header(req, 'authorization'), {
        url: supabaseUrl || process.env.VITE_SUPABASE_URL,
        anonKey: supabaseAnonKey || process.env.VITE_SUPABASE_ANON_KEY,
      })
      if (!user) {
        sendJson(res, 401, { ok: false, reason: 'auth_required' })
        return
      }

      const key = apiKey || process.env.GROQ_API_KEY || ''
      if (!key) {
        sendJson(res, 503, { ok: false, reason: 'groq_not_configured' })
        return
      }

      try {
        const rawBody = await readBody(req)
        const body = JSON.parse(rawBody || '{}') as Record<string, unknown>

        if (isSentence) {
          await handleSentence(res, key, body)
          return
        }
        await handleGloss(res, key, body)
      } catch (err) {
        console.warn('[groq-api] error', err)
        sendJson(res, 504, { ok: false, reason: 'fetch_error' })
      }
    })
  }

  return {
    name: 'groq-api',
    configResolved(config) {
      const env = loadEnv(config.mode, config.envDir, '')
      apiKey = (env.GROQ_API_KEY || process.env.GROQ_API_KEY || '').trim()
      supabaseUrl = (
        env.VITE_SUPABASE_URL ||
        env.SUPABASE_URL ||
        process.env.VITE_SUPABASE_URL ||
        ''
      ).trim()
      supabaseAnonKey = (
        env.VITE_SUPABASE_ANON_KEY ||
        env.SUPABASE_ANON_KEY ||
        process.env.VITE_SUPABASE_ANON_KEY ||
        ''
      ).trim()
      if (apiKey) {
        console.info('[groq-api] GROQ_API_KEY loaded (len=%d)', apiKey.length)
      } else {
        console.warn('[groq-api] GROQ_API_KEY missing — set it in .env.local')
      }
      if (!supabaseUrl || !supabaseAnonKey) {
        console.warn(
          '[groq-api] Supabase URL/anon key missing — AI requires login',
        )
      }
    },
    configureServer(server) {
      mount(server.middlewares)
    },
    configurePreviewServer(server) {
      mount(server.middlewares)
    },
  }
}

async function callGroq(
  key: string,
  messages: Array<{ role: string; content: string }>,
  maxTokens: number,
): Promise<
  | { ok: true; content: string }
  | { ok: false; status: number; reason: string }
> {
  const groqRes = await fetch(
    'https://api.groq.com/openai/v1/chat/completions',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: MODEL,
        temperature: 0.1,
        max_tokens: maxTokens,
        messages,
      }),
      signal: AbortSignal.timeout(12000),
    },
  )

  if (!groqRes.ok) {
    const errText = await groqRes.text().catch(() => '')
    console.warn('[groq-api]', groqRes.status, errText.slice(0, 200))
    return {
      ok: false,
      status: groqRes.status === 429 ? 429 : 502,
      reason:
        groqRes.status === 429
          ? 'rate_limited'
          : `groq_http_${groqRes.status}`,
    }
  }

  const data = (await groqRes.json()) as {
    choices?: Array<{ message?: { content?: string; reasoning?: string } }>
  }
  const msg = data.choices?.[0]?.message
  let content = String(msg?.content ?? '').trim()
  if (!content && msg?.reasoning) {
    const m = msg.reasoning.match(/\{[\s\S]*?\}/)
    if (m) content = m[0]
  }
  return { ok: true, content }
}

async function handleGloss(
  res: ServerResponse,
  key: string,
  body: Record<string, unknown>,
) {
  const term = String(body.term ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 64)
  if (!term) {
    sendJson(res, 400, { ok: false, reason: 'invalid_term' })
    return
  }
  const context = String(body.context ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 280)
  const googleGloss = String(body.googleGloss ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80)
  const verify = body.verify === true && Boolean(googleGloss)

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

  const groq = await callGroq(
    key,
    [
      { role: 'system', content: system },
      { role: 'user', content: userMsg },
    ],
    500,
  )
  if (!groq.ok) {
    sendJson(res, groq.status, { ok: false, reason: groq.reason })
    return
  }

  type GlossPayload = {
    gloss?: string
    note?: string
    exampleEn?: string
    examplePl?: string
    keep?: boolean
  }
  let parsed: GlossPayload | null = null
  try {
    parsed = JSON.parse(groq.content) as GlossPayload
  } catch {
    const m = groq.content.match(/\{[\s\S]*\}/)
    if (m) {
      try {
        parsed = JSON.parse(m[0]) as GlossPayload
      } catch {
        parsed = null
      }
    }
  }

  const keep = verify && parsed?.keep === true
  const gloss = String(keep ? googleGloss : (parsed?.gloss ?? ''))
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80)
  if (!gloss) {
    console.warn('[groq-api] weak_gloss raw=', groq.content.slice(0, 300))
    sendJson(res, 502, { ok: false, reason: 'weak_gloss' })
    return
  }

  const note = String(parsed?.note ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120)
  const exampleEn = String(parsed?.exampleEn ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 90)
  const examplePl = String(parsed?.examplePl ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 90)
  const enWords = exampleEn.split(/\s+/).filter(Boolean).length

  sendJson(res, 200, {
    ok: true,
    gloss,
    note: note || undefined,
    exampleEn:
      exampleEn && enWords >= 3 && enWords <= 10 ? exampleEn : undefined,
    examplePl:
      exampleEn && enWords >= 3 && enWords <= 10 && examplePl
        ? examplePl
        : undefined,
    keep: keep || undefined,
    usedAi: true,
    model: MODEL,
  })
}

async function handleSentence(
  res: ServerResponse,
  key: string,
  body: Record<string, unknown>,
) {
  const text = String(body.text ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 900)
  if (!text || text.length < 2) {
    sendJson(res, 400, { ok: false, reason: 'invalid_text' })
    return
  }

  const system = `EN→PL. JSON only, no markdown:
{"translation":"Upiecze ciasto dla klubu.","align":[{"en":"bake","pl":"Upiecze"},{"en":"cake","pl":"ciasto"}]}
translation=natural Polish for TEXT. align=content words only (skip a/the/of/…); pl must be exact substring of translation.`

  const groq = await callGroq(
    key,
    [
      { role: 'system', content: system },
      { role: 'user', content: `TEXT: ${text}` },
    ],
    900,
  )
  if (!groq.ok) {
    sendJson(res, groq.status, { ok: false, reason: groq.reason })
    return
  }

  type SentencePayload = { translation?: string; align?: unknown }
  let parsed: SentencePayload | null = null
  try {
    parsed = JSON.parse(groq.content) as SentencePayload
  } catch {
    const m = groq.content.match(/\{[\s\S]*\}/)
    if (m) {
      try {
        parsed = JSON.parse(m[0]) as SentencePayload
      } catch {
        parsed = null
      }
    }
  }

  let translation = String(parsed?.translation ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 1200)

  if (!translation && !groq.content.startsWith('{')) {
    translation = groq.content
      .replace(/^["']|["']$/g, '')
      .trim()
      .slice(0, 1200)
  }

  if (!translation || translation.toLowerCase() === text.toLowerCase()) {
    sendJson(res, 502, { ok: false, reason: 'weak_translation' })
    return
  }

  const alignRaw = parsed?.align
  let align: Array<{ en: string; pl: string }> | undefined
  if (Array.isArray(alignRaw)) {
    const plLower = translation.toLowerCase()
    const pairs: Array<{ en: string; pl: string }> = []
    for (const item of alignRaw) {
      if (!item || typeof item !== 'object') continue
      const row = item as { en?: string; pl?: string }
      const en = String(row.en ?? '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 40)
      const pl = String(row.pl ?? '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 60)
      if (!en || !pl) continue
      if (!plLower.includes(pl.toLowerCase())) continue
      pairs.push({ en, pl })
      if (pairs.length >= 24) break
    }
    if (pairs.length) align = pairs
  }

  sendJson(res, 200, {
    ok: true,
    translation,
    align,
    usedAi: true,
    model: MODEL,
  })
}
