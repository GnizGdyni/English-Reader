/**
 * Contextual Google gloss: mark the clicked word in the sentence,
 * translate, read the marked Polish span.
 *
 * Tag loss happens when:
 * - the English word is absorbed into a Polish neighbour ("come back" → "Wróć")
 * - longer dialogue drops <w>/<b>
 * Retry with another marker, then a shorter clause, before falling back.
 */

const MARKERS: Array<{ open: string; close: string; re: RegExp }> = [
  { open: '<w>', close: '</w>', re: /<w>([\s\S]*?)<\/w>/i },
  { open: '<b>', close: '</b>', re: /<b>([\s\S]*?)<\/b>/i },
  { open: '⟦', close: '⟧', re: /⟦([\s\S]*?)⟧/ },
]

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function decodeMaybeEscaped(text: string): string {
  return text
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&')
}

async function fetchGoogleText(text: string): Promise<string | null> {
  const q = text.trim()
  if (!q) return null
  const clipped = q.length > 450 ? q.slice(0, 450) : q
  const url =
    `https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=pl&dt=t&q=` +
    encodeURIComponent(clipped)

  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(4500) })
    if (!res.ok) return null
    const data = (await res.json()) as unknown
    if (!Array.isArray(data) || !Array.isArray(data[0])) return null
    const parts: string[] = []
    for (const chunk of data[0] as unknown[]) {
      if (Array.isArray(chunk) && typeof chunk[0] === 'string') {
        parts.push(chunk[0])
      }
    }
    const joined = decodeMaybeEscaped(parts.join('')).replace(/\s+/g, ' ').trim()
    return joined || null
  } catch {
    return null
  }
}

function nthTermMatch(
  sentence: string,
  term: string,
  occurrence: number,
): { index: number; text: string } | null {
  const re = new RegExp(`\\b${escapeRegExp(term)}\\b`, 'gi')
  const matches = [...sentence.matchAll(re)]
  if (!matches.length) return null
  const i = Math.min(Math.max(0, occurrence), matches.length - 1)
  const m = matches[i]
  if (!m || m.index == null || !m[0]) return null
  return { index: m.index, text: m[0] }
}

function wrapTerm(
  sentence: string,
  term: string,
  open: string,
  close: string,
  occurrence = 0,
): string | null {
  const m = nthTermMatch(sentence, term, occurrence)
  if (!m) return null
  return (
    sentence.slice(0, m.index) +
    open +
    m.text +
    close +
    sentence.slice(m.index + m.text.length)
  )
}

function extractMarked(translated: string, re: RegExp): string | null {
  const m = translated.match(re)
  if (!m) return null
  const inner = m[1]?.replace(/\s+/g, ' ').trim() ?? ''
  return inner || null
}

function cleanTaggedGloss(raw: string): string | null {
  const gloss = raw
    .replace(/<\/?w>/gi, '')
    .replace(/<\/?b>/gi, '')
    .replace(/[⟦⟧]/g, '')
    .replace(/^[\s"'“”‘’«».,!?;:…\-–—]+/, '')
    .replace(/[\s"'“”‘’«».,!?;:…\-–—]+$/, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!gloss) return null
  if (gloss.length > 60) return null
  return gloss
}

function clauseContaining(sentence: string, index: number): string | null {
  const boundary = /[.!?]/
  let from = Math.min(index, sentence.length)
  while (from > 0 && !boundary.test(sentence[from - 1]!)) from--
  while (from < sentence.length && /\s/.test(sentence[from]!)) from++
  let to = Math.min(index, sentence.length)
  while (to < sentence.length && !boundary.test(sentence[to]!)) to++
  if (to < sentence.length && boundary.test(sentence[to]!)) to++
  const slice = sentence
    .slice(from, to)
    .replace(/^["“”„«»]+/, '')
    .replace(/["“”„«»]+$/, '')
    .trim()
  return slice && slice !== sentence.trim() ? slice : null
}

function occurrenceBefore(sentence: string, term: string, index: number): number {
  const re = new RegExp(`\\b${escapeRegExp(term)}\\b`, 'gi')
  let count = 0
  let m: RegExpExecArray | null
  while ((m = re.exec(sentence)) !== null) {
    if (m.index >= index) break
    count++
    if (m[0].length === 0) re.lastIndex++
  }
  return count
}

/** Clause / short window around the clicked word — helps when dialogue drops tags. */
export function clauseAround(
  sentence: string,
  term: string,
  occurrence = 0,
): { text: string; occurrence: number } | null {
  const m = nthTermMatch(sentence, term, occurrence)
  if (!m) return null

  const clause = clauseContaining(sentence, m.index)
  if (clause) {
    const at = sentence.indexOf(clause)
    const local =
      at >= 0 ? occurrence - occurrenceBefore(sentence, term, at) : 0
    return { text: clause, occurrence: Math.max(0, local) }
  }

  const start = Math.max(0, m.index - 48)
  const end = Math.min(sentence.length, m.index + m.text.length + 48)
  const slice = sentence.slice(start, end).replace(/\s+/g, ' ').trim()
  if (!slice || slice === sentence.trim()) return null
  const local = occurrence - occurrenceBefore(sentence, term, start)
  return { text: slice, occurrence: Math.max(0, local) }
}

/** Nearby words when the same term appears more than once. */
export function contextAroundOccurrence(
  sentence: string,
  term: string,
  occurrence = 0,
): string {
  const re = new RegExp(`\\b${escapeRegExp(term)}\\b`, 'gi')
  const matches = [...sentence.matchAll(re)]
  if (matches.length <= 1) return sentence
  const i = Math.min(Math.max(0, occurrence), matches.length - 1)
  const m = nthTermMatch(sentence, term, i)
  if (!m) return sentence
  let start = Math.max(0, m.index - 28)
  let end = Math.min(sentence.length, m.index + m.text.length + 28)
  const prev = matches[i - 1]
  const next = matches[i + 1]
  if (prev?.index != null) start = Math.max(start, prev.index + prev[0].length)
  if (next?.index != null) end = Math.min(end, next.index)
  return sentence.slice(start, end).replace(/\s+/g, ' ').trim() || sentence
}

async function glossWithMarker(
  sentence: string,
  term: string,
  marker: (typeof MARKERS)[number],
  occurrence: number,
): Promise<string | null> {
  const marked = wrapTerm(sentence, term, marker.open, marker.close, occurrence)
  if (!marked) return null
  const translated = await fetchGoogleText(marked)
  if (!translated) return null
  const inner = extractMarked(translated, marker.re)
  if (!inner) return null
  return cleanTaggedGloss(inner)
}

async function glossFromText(
  sentence: string,
  term: string,
  occurrence: number,
): Promise<string | null> {
  for (const marker of MARKERS) {
    const gloss = await glossWithMarker(sentence, term, marker, occurrence)
    if (gloss) return gloss
  }
  return null
}

/**
 * Google EN→PL gloss for `term` using sentence context.
 * Returns null when no marker survived — caller should fall back to the bare word.
 */
export async function fetchTaggedContextualGloss(
  term: string,
  sentence: string,
  occurrence = 0,
): Promise<string | null> {
  const cleanTerm = term.replace(/\s+/g, ' ').trim()
  const cleanSentence = sentence.replace(/\s+/g, ' ').trim()
  if (!cleanTerm || !cleanSentence) return null
  if (cleanSentence.toLowerCase() === cleanTerm.toLowerCase()) return null

  const direct = await glossFromText(cleanSentence, cleanTerm, occurrence)
  if (direct) return direct

  const clause = clauseAround(cleanSentence, cleanTerm, occurrence)
  if (clause) {
    const fromClause = await glossFromText(
      clause.text,
      cleanTerm,
      clause.occurrence,
    )
    if (fromClause) return fromClause
  }

  return null
}

export type TaggedSentenceResult = {
  /** Full Polish sentence with markers removed. */
  translation: string
  /** Polish span that Google kept inside the marker, if any. */
  hit: string | null
}

function stripMarkers(text: string): string {
  return decodeMaybeEscaped(text)
    .replace(/<\/?w>/gi, '')
    .replace(/<\/?b>/gi, '')
    .replace(/[⟦⟧]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function findWrapTerm(
  sentence: string,
  term: string,
  altTerm?: string,
): string | null {
  const candidates = [term, altTerm]
    .map((t) => t?.replace(/\s+/g, ' ').trim() ?? '')
    .filter(Boolean)
  for (const candidate of candidates) {
    const re = new RegExp(`\\b${escapeRegExp(candidate)}\\b`, 'i')
    if (re.test(sentence)) return candidate
  }
  return null
}

async function taggedSentenceWithMarker(
  sentence: string,
  term: string,
  marker: (typeof MARKERS)[number],
  occurrence: number,
): Promise<TaggedSentenceResult | null> {
  const marked = wrapTerm(sentence, term, marker.open, marker.close, occurrence)
  if (!marked) return null
  const translated = await fetchGoogleText(marked)
  if (!translated) return null
  const inner = extractMarked(translated, marker.re)
  const hit = inner ? cleanTaggedGloss(inner) : null
  const translation = stripMarkers(translated)
  if (!translation) return null
  return { translation, hit }
}

/**
 * Translate a full sentence and recover the Polish form of `term`.
 * Keeps the whole sentence — unlike gloss lookup, it does not shrink to a clause.
 */
export async function fetchTaggedSentence(
  term: string,
  sentence: string,
  altTerm?: string,
  occurrence = 0,
): Promise<TaggedSentenceResult | null> {
  const cleanSentence = sentence.replace(/\s+/g, ' ').trim()
  if (!cleanSentence) return null

  const wrapTermText = findWrapTerm(cleanSentence, term, altTerm)
  if (!wrapTermText) return null
  const wrapOccurrence =
    wrapTermText.toLowerCase() === term.replace(/\s+/g, ' ').trim().toLowerCase()
      ? occurrence
      : 0

  let fallback: TaggedSentenceResult | null = null
  for (const marker of MARKERS) {
    const result = await taggedSentenceWithMarker(
      cleanSentence,
      wrapTermText,
      marker,
      wrapOccurrence,
    )
    if (!result) continue
    if (result.hit) return result
    if (!fallback) fallback = result
  }
  return fallback
}

type PlToken = { word: string; start: number; end: number }

function tokenizePl(text: string): PlToken[] {
  const out: PlToken[] = []
  const re = /[\p{L}']+/gu
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    out.push({ word: m[0], start: m.index, end: m.index + m[0].length })
  }
  return out
}

function lcsPairs(a: string[], b: string[]): Array<[number, number]> {
  const n = a.length
  const m = b.length
  const dp: number[][] = Array.from({ length: n + 1 }, () =>
    Array<number>(m + 1).fill(0),
  )
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i]![j] =
        a[i] === b[j]
          ? (dp[i + 1]![j + 1] ?? 0) + 1
          : Math.max(dp[i + 1]![j] ?? 0, dp[i]![j + 1] ?? 0)
    }
  }
  const pairs: Array<[number, number]> = []
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      pairs.push([i, j])
      i++
      j++
    } else if ((dp[i + 1]![j] ?? 0) >= (dp[i]![j + 1] ?? 0)) {
      i++
    } else {
      j++
    }
  }
  return pairs
}

/** Find a whole Polish word or phrase; expand a unique prefix (`byli` → `byliśmy`). */
export function findPolishSpan(text: string, needle: string): string | null {
  const n = needle.replace(/\s+/g, ' ').trim()
  if (!n) return null
  const shown = tokenizePl(text)
  const want = tokenizePl(n).map((t) => t.word.toLowerCase())
  if (!shown.length || !want.length) return null

  for (let i = 0; i <= shown.length - want.length; i++) {
    if (want.every((w, k) => shown[i + k]!.word.toLowerCase() === w)) {
      return text.slice(shown[i]!.start, shown[i + want.length - 1]!.end)
    }
  }

  if (want.length !== 1 || want[0]!.length < 3) return null
  const prefix = want[0]!
  const hits = shown.filter(
    (t) =>
      t.word.toLowerCase().startsWith(prefix) &&
      t.word.length > prefix.length,
  )
  if (hits.length !== 1) return null
  return text.slice(hits[0]!.start, hits[0]!.end)
}

/**
 * Place a tagged Polish hit onto the already displayed sentence translation.
 * Untagged and tagged Google phrasing can differ (`szepnął` vs `szeptał`).
 */
export function mapTaggedHitToDisplayed(
  displayed: string,
  taggedTranslation: string,
  hit: string,
): string | null {
  const direct = findPolishSpan(displayed, hit)
  if (direct) return direct

  const shown = tokenizePl(displayed)
  const tagged = tokenizePl(taggedTranslation)
  const hitTokens = tokenizePl(hit).map((t) => t.word.toLowerCase())
  if (!shown.length || !tagged.length || !hitTokens.length) return null

  const taggedWords = tagged.map((t) => t.word.toLowerCase())
  let hitStart = -1
  for (let i = 0; i <= taggedWords.length - hitTokens.length; i++) {
    if (hitTokens.every((w, k) => taggedWords[i + k] === w)) {
      hitStart = i
      break
    }
  }
  if (hitStart < 0) return null
  const hitEnd = hitStart + hitTokens.length - 1

  const pairs = lcsPairs(
    taggedWords,
    shown.map((t) => t.word.toLowerCase()),
  )
  const alignedShown = pairs
    .filter(([ti]) => ti >= hitStart && ti <= hitEnd)
    .map(([, di]) => di)
  if (alignedShown.length) {
    const from = shown[Math.min(...alignedShown)]
    const to = shown[Math.max(...alignedShown)]
    if (from && to) return displayed.slice(from.start, to.end)
  }

  let left = -1
  let right = shown.length
  for (const [ti, di] of pairs) {
    if (ti < hitStart) left = di
    if (ti > hitEnd) {
      right = di
      break
    }
  }
  const from = shown[left + 1]
  const to = shown[right - 1]
  if (!from || !to || left + 1 > right - 1) return null
  // Keep the mapped span short — a whole rewritten clause is not a word hit.
  if (right - 1 - (left + 1) > 3) return null
  return displayed.slice(from.start, to.end)
}
