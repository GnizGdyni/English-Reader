/**
 * Dev/preview middleware mirroring /api/groq-gloss for local testing.
 * Uses GROQ_API_KEY from env (never VITE_).
 */
import type { Plugin } from 'vite'
import type { IncomingMessage, ServerResponse } from 'node:http'

const MODEL = 'openai/gpt-oss-20b'

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    req.on('data', (c) => chunks.push(Buffer.from(c)))
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

export function groqApiPlugin(): Plugin {
  function mount(middlewares: {
    use: (fn: (req: IncomingMessage, res: ServerResponse, next: () => void) => void) => void
  }) {
    middlewares.use(async (req, res, next) => {
      if (!req.url?.startsWith('/api/groq-gloss')) {
        next()
        return
      }
      if (req.method === 'OPTIONS') {
        res.statusCode = 204
        res.end()
        return
      }
      if (req.method !== 'POST') {
        res.statusCode = 405
        res.setHeader('Content-Type', 'application/json')
        res.end(JSON.stringify({ ok: false, reason: 'method_not_allowed' }))
        return
      }

      const apiKey = process.env.GROQ_API_KEY
      if (!apiKey) {
        res.statusCode = 503
        res.setHeader('Content-Type', 'application/json')
        res.end(JSON.stringify({ ok: false, reason: 'groq_not_configured' }))
        return
      }

      try {
        const rawBody = await readBody(req)
        const body = JSON.parse(rawBody || '{}') as {
          term?: string
          context?: string
          baseline?: string
        }
        const term = String(body.term ?? '')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 64)
        if (!term) {
          res.statusCode = 400
          res.setHeader('Content-Type', 'application/json')
          res.end(JSON.stringify({ ok: false, reason: 'invalid_term' }))
          return
        }
        const context = String(body.context ?? '')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 280)
        const baseline = String(body.baseline ?? '')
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
              temperature: 0.2,
              max_tokens: 80,
              response_format: { type: 'json_object' },
              messages: [
                { role: 'system', content: system },
                { role: 'user', content: user },
              ],
            }),
            signal: AbortSignal.timeout(3500),
          },
        )

        if (!groqRes.ok) {
          res.statusCode = groqRes.status === 429 ? 429 : 502
          res.setHeader('Content-Type', 'application/json')
          res.end(
            JSON.stringify({
              ok: false,
              reason:
                groqRes.status === 429
                  ? 'rate_limited'
                  : `groq_http_${groqRes.status}`,
            }),
          )
          return
        }

        const data = (await groqRes.json()) as {
          choices?: Array<{ message?: { content?: string } }>
        }
        const content = data.choices?.[0]?.message?.content?.trim()
        const parsed = content
          ? (JSON.parse(content) as { gloss?: string; note?: string })
          : null
        const gloss = String(parsed?.gloss ?? '')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 80)
        if (!gloss) {
          res.statusCode = 502
          res.setHeader('Content-Type', 'application/json')
          res.end(JSON.stringify({ ok: false, reason: 'weak_gloss' }))
          return
        }
        const note = String(parsed?.note ?? '')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 120)

        res.statusCode = 200
        res.setHeader('Content-Type', 'application/json; charset=utf-8')
        res.setHeader('Cache-Control', 'no-store')
        res.end(
          JSON.stringify({
            ok: true,
            gloss,
            note: note || undefined,
            usedAi: true,
            model: MODEL,
          }),
        )
      } catch {
        res.statusCode = 504
        res.setHeader('Content-Type', 'application/json')
        res.end(JSON.stringify({ ok: false, reason: 'fetch_error' }))
      }
    })
  }

  return {
    name: 'groq-api',
    configureServer(server) {
      mount(server.middlewares)
    },
    configurePreviewServer(server) {
      mount(server.middlewares)
    },
  }
}
