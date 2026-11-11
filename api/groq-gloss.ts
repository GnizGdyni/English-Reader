/**
 * Vercel serverless: Groq smart gloss (EN→PL).
 * Key stays server-side — never expose GROQ_API_KEY to the client.
 *
 * POST { term, context?, baseline? }
 * → { ok: true, gloss, note?, usedAi: true }
 * → { ok: false, reason }
 */

type Body = {
  term?: string
  context?: string
  baseline?: string
}

type Ok = {
  ok: true
  gloss: string
  note?: string
  usedAi: true
  model: string
}

type Err = {
  ok: false
  reason: string
}

const MODEL = 'openai/gpt-oss-20b'
const MAX_TERM = 64
const MAX_CONTEXT = 280

function json(res: { status: (n: number) => { json: (b: unknown) => void } }, status: number, body: Ok | Err) {
  res.status(status).json(body)
}

export default async function handler(
  req: {
    method?: string
    body?: Body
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
  const baseline = String(req.body?.baseline ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120)

  const system = `You are a precise English→Polish dictionary helper for language learners.
Return ONLY compact JSON: {"gloss":"...","note":"..."}
Rules:
- gloss = short Polish meaning of the LOOKED-UP TERM only (1–4 words), not a full sentence translation
- prefer the sense that fits the given English sentence context
- note = optional short Polish tip (form/sense), max ~12 words, or omit
- no English in gloss; no quotes; no markdown`

  const user = [
    `TERM: ${term}`,
    context ? `SENTENCE: ${context}` : 'SENTENCE: (none)',
    baseline ? `BASELINE_PL: ${baseline}` : '',
  ]
    .filter(Boolean)
    .join('\n')

  try {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), 3500)

    const groqRes = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: MODEL,
        temperature: 0.2,
        max_tokens: 80,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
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
    const raw = data.choices?.[0]?.message?.content?.trim()
    if (!raw) {
      json(res, 502, { ok: false, reason: 'empty_response' })
      return
    }

    let parsed: { gloss?: string; note?: string }
    try {
      parsed = JSON.parse(raw) as { gloss?: string; note?: string }
    } catch {
      json(res, 502, { ok: false, reason: 'bad_json' })
      return
    }

    const gloss = String(parsed.gloss ?? '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 80)
    if (!gloss || gloss.toLowerCase() === term.toLowerCase()) {
      json(res, 502, { ok: false, reason: 'weak_gloss' })
      return
    }

    const note = String(parsed.note ?? '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 120)

    const payload: Ok = {
      ok: true,
      gloss,
      usedAi: true,
      model: MODEL,
    }
    if (note) payload.note = note
    json(res, 200, payload)
  } catch (err) {
    const reason =
      err instanceof Error && err.name === 'AbortError'
        ? 'timeout'
        : 'fetch_error'
    json(res, 504, { ok: false, reason })
  }
}
