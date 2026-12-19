import type { TranslationResult } from '../types'
import {
  lookupLocalDict,
  rankLocalDictByPos,
  type LocalDictDebug,
  type LocalDictEntry,
} from './localDict'
import { getAiTestMode } from './aiTestMode'
import {
  canUseGroq,
  fetchGroqGloss,
  fetchGroqSentence,
  needsGroqBoost,
  type SentenceAlignPair,
} from './groqGloss'
import {
  contextAroundOccurrence,
  fetchTaggedContextualGloss,
  fetchTaggedSentence,
} from './googleTaggedGloss'
import {
  isTranslateCacheEnabled,
  subscribeTranslateCacheEnabled,
} from './translateCachePref'

const CACHE_KEY = 'english-reader:translate-v27-example-tags'
const CACHE_MAX = 400

const cache = new Map<string, TranslationResult>()
const inflight = new Map<string, Promise<TranslationResult>>()

function loadPersistentCache() {
  if (!isTranslateCacheEnabled()) return
  try {
    const raw = localStorage.getItem(CACHE_KEY)
    if (!raw) return
    const entries = JSON.parse(raw) as Array<[string, TranslationResult]>
    for (const [key, value] of entries.slice(-CACHE_MAX)) {
      cache.set(key, value)
    }
  } catch {
    /* ignore */
  }
}

function savePersistentCache() {
  if (!isTranslateCacheEnabled()) return
  try {
    const entries = [...cache.entries()].slice(-CACHE_MAX)
    localStorage.setItem(CACHE_KEY, JSON.stringify(entries))
  } catch {
    /* ignore */
  }
}

if (isTranslateCacheEnabled()) loadPersistentCache()

subscribeTranslateCacheEnabled(() => {
  if (!isTranslateCacheEnabled()) {
    cache.clear()
    try {
      localStorage.removeItem(CACHE_KEY)
    } catch {
      /* ignore */
    }
    return
  }
  loadPersistentCache()
})

async function fetchMyMemory(text: string): Promise<string | null> {
  const q = text.trim()
  if (!q) return null
  const clipped = q.length > 450 ? `${q.slice(0, 450)}…` : q
  const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(clipped)}&langpair=en|pl`

  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(3500) })
    if (res.status === 429) return null
    if (!res.ok) return null
    const data = (await res.json()) as {
      responseData?: { translatedText?: string }
      responseStatus?: number
    }
    const translated = data.responseData?.translatedText?.trim()
    if (!translated) return null
    if (/MYMEMORY WARNING|QUOTA|AVAILABLE FREE/i.test(translated)) return null
    if (data.responseStatus === 429) return null
    if (
      data.responseStatus &&
      data.responseStatus !== 200 &&
      translated.toLowerCase() === q.toLowerCase()
    ) {
      return null
    }
    return translated.replace(/\s+/g, ' ').trim()
  } catch {
    return null
  }
}

async function fetchGoogleGtx(text: string): Promise<string | null> {
  const q = text.trim()
  if (!q) return null
  const clipped = q.length > 450 ? q.slice(0, 450) : q
  const url =
    `https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=pl&dt=t&q=` +
    encodeURIComponent(clipped)

  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(3500) })
    if (!res.ok) return null
    const data = (await res.json()) as unknown
    if (!Array.isArray(data) || !Array.isArray(data[0])) return null
    const parts: string[] = []
    for (const chunk of data[0] as unknown[]) {
      if (Array.isArray(chunk) && typeof chunk[0] === 'string') {
        parts.push(chunk[0])
      }
    }
    const joined = parts.join('').replace(/\s+/g, ' ').trim()
    return joined || null
  } catch {
    return null
  }
}

async function fetchTranslation(text: string): Promise<string | null> {
  const primary = await fetchGoogleGtx(text)
  if (primary) return primary
  return fetchMyMemory(text)
}

function wordCount(text: string): number {
  return text.split(/\s+/).filter(Boolean).length
}

function asTermGloss(term: string, translated: string): string {
  const termWords = wordCount(term)
  const glossWords = wordCount(translated)
  if (termWords > 1) return translated
  if (glossWords <= Math.max(2, termWords + 1)) return translated
  const first = translated.split(/[,;/|]/)[0]?.trim()
  if (first && wordCount(first) <= 3) return first
  return translated.split(/\s+/).slice(0, 2).join(' ')
}

function cleanGloss(term: string, raw: string): string {
  let gloss = asTermGloss(term, raw.replace(/\s+/g, ' ').trim())
  gloss = gloss
    .replace(
      /^(do|the|a|an|bardzo|to|na|w|z|ze|dla|o|po|od|przez|przy|jak|że)\s+/i,
      '',
    )
    .trim()
  gloss = gloss.replace(/\s*(QUOTA|MYMEMORY|WARNING).*$/i, '').trim()
  return gloss
}

/** Strip diacritics → a-z only (comes ↔ komes). */
function foldLatin(s: string): string {
  return s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z]/g, '')
}

/** MT sometimes returns phonetic Polish of the English word ("comes" → "komes"). */
function isLikelyTransliteration(term: string, gloss: string): boolean {
  const t = foldLatin(term)
  const g = foldLatin(gloss)
  if (!t || !g || g.length < 3) return false
  if (g === t) return true
  if (t.includes(g) || g.includes(t)) return true
  const tCons = t.replace(/[aeiouy]/g, '')
  const gCons = g.replace(/[aeiouy]/g, '')
  if (tCons.length >= 2 && tCons === gCons && Math.abs(t.length - g.length) <= 2) {
    return true
  }
  return false
}

function isAcceptableGloss(term: string, gloss: string): boolean {
  const g = gloss.toLowerCase().trim()
  const t = term.toLowerCase().trim()
  if (!g) return false
  if (g === t) return false
  if (g.replace(/[^\p{L}]/gu, '') === t.replace(/[^\p{L}]/gu, '')) return false
  if (/mymemory|quota|warning|available free/i.test(gloss)) return false
  if (isLikelyTransliteration(term, gloss)) return false
  // Single "word" that is basically still English letters only & same shape
  if (/^[a-z]+$/i.test(g) && foldLatin(g) === foldLatin(t)) return false
  return true
}

function tryCleanGloss(term: string, raw: string | null): string | null {
  if (!raw) return null
  const gloss = cleanGloss(term, raw)
  if (!isAcceptableGloss(term, gloss)) return null
  return gloss
}

type PosGuess = {
  pos: 'noun' | 'verb' | 'adjective' | 'adverb'
  /** high = syntactic pattern; low = morphology-only */
  confidence: 'high' | 'low'
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function morphologyPos(term: string): PosGuess | null {
  const t = term.toLowerCase()
  if (t.length < 3) return null
  if (t.endsWith('ly') && t.length >= 5) {
    return { pos: 'adverb', confidence: 'low' }
  }
  if (
    /(tion|sion|ness|ment|ity|hood|ship|ance|ence)$/i.test(t) &&
    t.length >= 6
  ) {
    return { pos: 'noun', confidence: 'low' }
  }
  if (t.endsWith('ing') && t.length >= 5) {
    return { pos: 'verb', confidence: 'low' }
  }
  if (t.endsWith('ed') && t.length >= 4) {
    return { pos: 'verb', confidence: 'low' }
  }
  if (/(ous|ful|less|ive|ical|able|ible)$/i.test(t) && t.length >= 5) {
    return { pos: 'adjective', confidence: 'low' }
  }
  return null
}

function guessPos(term: string, context?: string): PosGuess | null {
  if (!context) return morphologyPos(term)

  const escaped = escapeRegExp(term)
  const ctx = context

  // Determiners / possessives → noun (high)
  if (
    new RegExp(
      `\\b(the|a|an|my|your|his|her|its|our|their|this|that|these|those|some|any|every|each|no|another|such|few|many|several|both)\\s+${escaped}\\b`,
      'i',
    ).test(ctx) ||
    new RegExp(`\\b(of|for|with|without|about|from)\\s+the\\s+${escaped}\\b`, 'i').test(
      ctx,
    ) ||
    new RegExp(`\\b${escaped}\\s+of\\b`, 'i').test(ctx)
  ) {
    return { pos: 'noun', confidence: 'high' }
  }

  // Infinitive / auxiliaries / negation → verb (high)
  if (
    new RegExp(
      `\\b(to|will|would|can|could|should|must|may|might|shall|let's|do|does|did|don't|doesn't|didn't|won't|can't|cannot|always|never|often|sometimes|just|still|also|please)\\s+${escaped}\\b`,
      'i',
    ).test(ctx) ||
    new RegExp(
      `\\b(have|has|had|having)\\s+${escaped}\\b`,
      'i',
    ).test(ctx)
  ) {
    return { pos: 'verb', confidence: 'high' }
  }

  // Copula / sense verbs → adjective (high)
  if (
    new RegExp(
      `\\b(is|are|was|were|be|been|being|seem|seems|seemed|look|looks|looked|feel|feels|felt|become|became|grow|grows|grew|turn|turns|turned|stay|stays|remain|remains|sound|sounds|taste|tastes|smell|smells)\\s+${escaped}\\b`,
      'i',
    ).test(ctx)
  ) {
    return { pos: 'adjective', confidence: 'high' }
  }

  // Modifies following NP → adverb (high)
  if (
    new RegExp(
      `\\b${escaped}\\s+(the|a|an|my|your|his|her|their|its|this|that|each|every|all|both|these|those)\\b`,
      'i',
    ).test(ctx)
  ) {
    return { pos: 'adverb', confidence: 'high' }
  }

  // Motion / perception verb + particle-like word → adverb (high)
  if (
    new RegExp(
      `\\b(come|came|go|went|run|ran|walk|walked|move|moved|drive|drove|fly|flew|sail|sailed|travel|traveled|travelled|head|headed|pass|passed|rush|rushed|speed|look|looked|gaze|gazed|stare|stared)\\s+${escaped}\\b`,
      'i',
    ).test(ctx)
  ) {
    return { pos: 'adverb', confidence: 'high' }
  }

  return morphologyPos(term)
}

/**
 * MT query is always the headword (optionally POS-prefixed).
 * Full sentence/phrase stays for POS + dict ranking only — sending
 * "think about something" made glosses like "myśleć o" for "something".
 */
function senseHintQuery(term: string, context?: string): string {
  if (/\s/.test(term)) return term
  return posHintQuery(term, guessPos(term, context))
}

/** POS prefixes only when confidence is high — never invent weak hints. */
function posHintQuery(term: string, pos: PosGuess | null): string {
  if (!pos || pos.confidence !== 'high') return term
  if (pos.pos === 'verb') return `to ${term}`
  if (pos.pos === 'noun') return `the ${term}`
  if (pos.pos === 'adjective') return `very ${term}`
  return term
}

function pickGloss(term: string, directPl: string | null): string {
  const direct = tryCleanGloss(term, directPl)
  if (direct) return direct
  throw new Error('Nie udało się przetłumaczyć. Spróbuj ponownie.')
}

function describeFormTags(tags: string | null): string | null {
  if (!tags) return null
  const t = tags.toLowerCase()
  if (/\bplural\b/.test(t)) return 'liczbą mnogą'
  if (/\bcomparative\b/.test(t)) return 'stopniem wyższym'
  if (/\bsuperlative\b/.test(t)) return 'stopniem najwyższym'
  if (/\bpast\b/.test(t) && /\bparticiple\b/.test(t)) return 'imiesłowem biernym'
  if (/\bpresent\b/.test(t) && /\bparticiple\b/.test(t)) return 'formą -ing'
  if (/\bthird-person\b/.test(t) || /\bthird person\b/.test(t)) {
    return 'formą 3. os. liczby pojedynczej'
  }
  if (/\bpast\b/.test(t)) return 'formą czasu przeszłego'
  return null
}

/**
 * True when lemma looks like a real inflection of form (come→comes, bake→baked),
 * not a lookalike (read→reed, book→bake).
 */
function isPlausibleInflection(form: string, lemma: string): boolean {
  const f = form.toLowerCase().trim()
  const l = lemma.toLowerCase().trim()
  if (!f || !l) return false
  if (f === l) return true
  if (f.startsWith(l) || l.startsWith(f)) return true
  // Shared stem of 3+ letters (running→run via gerund already caught by prefix;
  // covers light spelling changes only when clearly same family)
  if (f.length >= 4 && l.length >= 3 && f.slice(0, 3) === l.slice(0, 3)) {
    if (f.startsWith(l.slice(0, Math.min(4, l.length)))) return true
  }
  return false
}

function resolveHeadword(term: string, dict: LocalDictDebug): string {
  if (!dict.ok || !dict.lemma) return term
  const lemma = dict.lemma.trim()
  if (!lemma || lemma.toLowerCase() === term.toLowerCase()) return term
  if (!isPlausibleInflection(term, lemma)) return term
  return lemma
}

function buildFormExplanation(dict: LocalDictDebug): string | null {
  const via = dict.viaForm
  if (!via) return null
  const form = via.form.trim()
  const lemma = via.lemma.trim()
  if (!form || !lemma) return null
  if (form.toLowerCase() === lemma.toLowerCase()) return null
  if (!isPlausibleInflection(form, lemma)) return null

  const kind = describeFormTags(via.tags) ?? 'formą'
  return `Forma „${form}” to ${kind} od „${lemma}”.`
}

function contextTokens(context: string | undefined, term: string): Set<string> {
  const key = term.toLowerCase()
  const out = new Set<string>()
  if (!context) return out
  for (const w of context.toLowerCase().match(/[\p{L}']+/gu) ?? []) {
    if (w.length > 2 && w !== key) out.add(w)
  }
  return out
}

const EXAMPLE_MAX_WORDS = 10

function exampleWordCount(ex: string): number {
  return ex.replace(/\s+/g, ' ').trim().split(/\s+/).filter(Boolean).length
}

function isUsableExample(ex: string): boolean {
  const t = ex.replace(/\s+/g, ' ').trim()
  if (t.length < 8 || t.length > 90) return false
  // Truncated / noisy dict scraps ([...] or […] )
  if (/[ſ]|\[\s*\.{2,}\s*\]|\[\s*…\s*\]|…|\.{3}/.test(t)) return false
  if (/^\W/.test(t)) return false
  const words = exampleWordCount(t)
  // Short learner examples: a few words, hard cap 10
  if (words < 3 || words > EXAMPLE_MAX_WORDS) return false
  return true
}

/**
 * Pick one example: prefer preferred POS entries, then overlap with reading
 * context, then presence of the looked-up form / lemma.
 */
function pickExample(
  dict: LocalDictDebug,
  term: string,
  context: string | undefined,
): string | null {
  if (!dict.ok || !dict.entries?.length) return null

  const lemma = (dict.lemma ?? term).toLowerCase()
  const form = term.toLowerCase()
  const ctx = contextTokens(context, term)
  const seen = new Set<string>()
  const candidates: Array<{ ex: string; score: number }> = []

  const consider = (entry: LocalDictEntry, boost: number) => {
    for (const raw of entry.examples) {
      if (!isUsableExample(raw)) continue
      const ex = raw.replace(/\s+/g, ' ').trim()
      const key = ex.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)

      let score = boost
      const lower = key
      if (new RegExp(`\\b${form.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(lower)) {
        score += 8
      } else if (
        new RegExp(`\\b${lemma.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(
          lower,
        )
      ) {
        score += 5
      }

      for (const w of lower.match(/[\p{L}']+/gu) ?? []) {
        if (ctx.has(w)) score += 2
      }

      // Prefer shorter examples (max 10 words already enforced)
      const words = exampleWordCount(ex)
      if (words <= 6) score += 3
      else if (words <= 8) score += 1

      candidates.push({ ex, score })
    }
  }

  for (const e of dict.entries) {
    consider(e, e.preferred ? 10 : 0)
  }

  if (!candidates.length) return null
  candidates.sort(
    (a, b) =>
      b.score - a.score ||
      exampleWordCount(a.ex) - exampleWordCount(b.ex) ||
      a.ex.length - b.ex.length,
  )
  return candidates[0]!.ex
}

async function translateExampleSentence(
  exampleEn: string,
  term: string,
  headword: string,
): Promise<{ pl: string | null; plHit: string | null }> {
  const tagged = await fetchTaggedSentence(term, exampleEn, headword).catch(
    () => null,
  )
  if (tagged?.translation) {
    return { pl: tagged.translation, plHit: tagged.hit }
  }
  const pl = await fetchTranslation(exampleEn).catch(() => null)
  return { pl, plHit: null }
}

/** Closed-class words: Google often echoes English or picks a neighbour. */
const FUNCTION_GLOSS: Record<string, string> = {
  the: 'rodzajnik',
  a: 'rodzajnik',
  an: 'rodzajnik',
  of: 'z / od',
  to: 'do / żeby',
  and: 'i',
  or: 'lub / albo',
  but: 'ale',
  in: 'w',
  at: 'przy / w / o',
  for: 'dla / przez',
  with: 'z',
  as: 'jako / gdy',
  by: 'przez / przy',
  from: 'z / od',
  it: 'to / ono',
  there: 'tam',
  this: 'ten / ta / to',
  that: 'tamten / że',
  these: 'te / ci',
  those: 'tamte / tamci',
}

const FUNCTION_NOTE: Record<string, string> = {
  the: 'Rodzajnik określony — po polsku zwykle pomijany.',
  a: 'Rodzajnik nieokreślony — „jakiś / pewien”.',
  an: 'Rodzajnik nieokreślony — „jakiś / pewien”.',
  of: 'Przyimek — dokładny sens zależy od zdania.',
  to: 'Przyimek albo znak bezokolicznika.',
  there: 'Może znaczyć „tam” albo zaczynać „jest / są”.',
  that: 'Może być „tamten” albo spójnik „że”.',
}

function functionGloss(term: string): string | null {
  return FUNCTION_GLOSS[term.toLowerCase()] ?? null
}

function functionNote(term: string): string | null {
  return FUNCTION_NOTE[term.toLowerCase()] ?? null
}

/**
 * Contextual EN→PL word lookup.
 * Free path: Google sentence with a marked word, then bare-word Google.
 * Kaikki is only for lemma / form / example — not the Polish gloss.
 */
export async function translate(
  term: string,
  context?: string,
  occurrence = 0,
): Promise<TranslationResult> {
  const sentence = context?.replace(/\s+/g, ' ').trim() || undefined
  const hasSentence =
    !!sentence && sentence.toLowerCase() !== term.toLowerCase()
  const occ = Number.isFinite(occurrence) ? Math.max(0, Math.floor(occurrence)) : 0

  // Separate cache for logged-in (AI) vs guest — avoid leaking AI gloss after logout
  const groqAllowed = await canUseGroq()
  const aiMode = getAiTestMode()
  const cacheKey = `v27g::${aiMode}::${groqAllowed ? 'u' : 'g'}::${term.toLowerCase()}::${occ}::${(sentence ?? '').toLowerCase()}`
  const cacheOn = isTranslateCacheEnabled()
  if (cacheOn) {
    const cached = cache.get(cacheKey)
    if (cached) return cached
  }

  const pending = inflight.get(cacheKey)
  if (pending) return pending

  const promise = translateInternal(
    term,
    sentence,
    hasSentence,
    cacheKey,
    groqAllowed,
    occ,
  )
  inflight.set(cacheKey, promise)
  try {
    return await promise
  } finally {
    inflight.delete(cacheKey)
  }
}

export type SentenceTranslation = {
  translation: string
  align?: SentenceAlignPair[]
  aiUsed?: boolean
  aiModel?: string
}

/**
 * Full sentence / multi-word selection.
 * only → AI first; smart/off → Google first, AI if Google fails.
 */
export async function translateSentence(
  sentence: string,
): Promise<SentenceTranslation | null> {
  const trimmed = sentence.replace(/\s+/g, ' ').trim()
  if (!trimmed) return null

  const groqAllowed = await canUseGroq()
  const onlyAi = groqAllowed && getAiTestMode() === 'only'

  if (onlyAi) {
    const groq = await fetchGroqSentence({ text: trimmed })
    if (groq.ok) {
      return {
        translation: groq.translation,
        align: groq.align,
        aiUsed: true,
        aiModel: groq.model,
      }
    }
    console.warn('[groq-sentence] failed', { reason: groq.reason })
  }

  const classic = await fetchTranslation(trimmed)
  if (classic) return { translation: classic }

  if (groqAllowed && !onlyAi) {
    const groq = await fetchGroqSentence({ text: trimmed })
    if (groq.ok) {
      return {
        translation: groq.translation,
        align: groq.align,
        aiUsed: true,
        aiModel: groq.model,
      }
    }
    console.warn('[groq-sentence] failed', { reason: groq.reason })
  }

  return null
}

/** Find Polish span for a clicked English word from AI align pairs. */
export function findAlignedPolish(
  align: SentenceAlignPair[] | undefined,
  enWord: string,
): string | null {
  if (!align?.length) return null
  const key = enWord.replace(/\s+/g, ' ').trim().toLowerCase()
  if (!key) return null
  const exact = align.find((a) => a.en.toLowerCase() === key)
  if (exact) return exact.pl
  const partial = align.find(
    (a) =>
      a.en.toLowerCase().includes(key) || key.includes(a.en.toLowerCase()),
  )
  return partial?.pl ?? null
}

async function translateInternal(
  term: string,
  sentence: string | undefined,
  hasSentence: boolean,
  cacheKey: string,
  groqAllowed: boolean,
  occurrence: number,
): Promise<TranslationResult> {
  const senseContext =
    hasSentence && sentence
      ? contextAroundOccurrence(sentence, term, occurrence)
      : sentence
  const posGuess =
    hasSentence && senseContext
      ? guessPos(term, senseContext)
      : morphologyPos(term)
  const hintQuery = senseHintQuery(term, senseContext)

  const localDictPromise = lookupLocalDict(term).catch(
    (): LocalDictDebug => ({
      ok: false,
      query: term,
      reason: 'client_error',
    }),
  )

  const staticGloss = functionGloss(term)
  const useTagged =
    hasSentence &&
    !!sentence &&
    !staticGloss &&
    !/\s/.test(term)

  const [taggedPl, directPl, localDictRaw] = await Promise.all([
    useTagged
      ? fetchTaggedContextualGloss(term, sentence!, occurrence).catch(() => null)
      : Promise.resolve(null),
    useTagged || staticGloss
      ? Promise.resolve(null)
      : fetchTranslation(hintQuery),
    localDictPromise,
  ])

  const dict = rankLocalDictByPos(localDictRaw, posGuess?.pos ?? null)
  const headword = staticGloss ? term : resolveHeadword(term, dict)

  const usedTagged = Boolean(taggedPl)
  let translation = staticGloss ?? taggedPl
  if (!translation) {
    const barePl = directPl ?? (await fetchTranslation(hintQuery))
    // Prefer lemma for MT when the surface form gave junk ("comes" → "komes")
    translation = tryCleanGloss(term, barePl)
    if (
      (!translation || isLikelyTransliteration(headword, translation)) &&
      headword.toLowerCase() !== term.toLowerCase()
    ) {
      const lemmaPl = await fetchTranslation(
        senseHintQuery(headword, senseContext),
      ).catch(() => null)
      translation =
        tryCleanGloss(headword, lemmaPl) ?? tryCleanGloss(term, lemmaPl)
    }
    if (!translation) {
      // Last resort — may still throw if MT failed entirely
      translation = pickGloss(headword, barePl)
    }
  }

  const formNote = dict.ok ? buildFormExplanation(dict) : null

  // Examples from a rejected lookalike lemma (reed for read) are useless
  const exampleSource: LocalDictDebug =
    headword.toLowerCase() === (dict.lemma ?? term).toLowerCase()
      ? dict
      : { ...dict, lemma: term, viaForm: null, entries: [] }

  const exampleEn = pickExample(
    exampleSource,
    term,
    hasSentence ? senseContext : undefined,
  )

  // Optional example PL — do NOT MT English dict definitions (noisy "Aby zbliżyć…")
  const exampleMt = exampleEn
    ? await translateExampleSentence(exampleEn, term, headword)
    : { pl: null, plHit: null }

  const explanation = functionNote(term) ?? formNote ?? undefined

  let finalTranslation = translation
  let finalExplanation = explanation
  let finalExampleEn = exampleEn
  let finalExamplePl = exampleMt.pl
  let finalExampleHit = exampleMt.plHit
  let aiUsed = false
  let aiModel: string | undefined

  // Groq only for logged-in users (server also checks JWT)
  const aiMode = getAiTestMode()
  if (
    !staticGloss &&
    groqAllowed &&
    needsGroqBoost(term, translation, hasSentence, usedTagged)
  ) {
    const verify = aiMode === 'smart'
    const groq = await fetchGroqGloss({
      // Clicked surface form — avoids read→reed / book→bake lookalikes.
      // Plausible lemma (comes→come) is still preferred when resolved.
      term: headword,
      context: hasSentence ? sentence : undefined,
      googleGloss: translation,
      verify,
    })
    if (groq.ok) {
      const sameAsGoogle =
        groq.keep === true ||
        groq.gloss.replace(/\s+/g, ' ').trim().toLowerCase() ===
          translation.replace(/\s+/g, ' ').trim().toLowerCase()
      if (verify && sameAsGoogle) {
        console.info('[groq] kept google', { term, gloss: translation })
      } else {
        const cleaned =
          tryCleanGloss(headword, groq.gloss) ?? tryCleanGloss(term, groq.gloss)
        if (cleaned) {
          finalTranslation = cleaned
          aiUsed = true
          aiModel = groq.model
        }
        if (aiUsed && groq.note) {
          const note = groq.note.trim()
          if (
            note &&
            (!finalExplanation ||
              !finalExplanation.toLowerCase().includes(note.toLowerCase()))
          ) {
            finalExplanation = finalExplanation
              ? `${finalExplanation} · ${note}`
              : note
          }
        }
        // Prefer short AI example (≤10 words) when provided
        if (aiUsed && groq.exampleEn && isUsableExample(groq.exampleEn)) {
          finalExampleEn = groq.exampleEn.replace(/\s+/g, ' ').trim()
          const taggedAi = await translateExampleSentence(
            finalExampleEn,
            term,
            headword,
          )
          if (taggedAi.pl) {
            finalExamplePl = taggedAi.pl
            finalExampleHit = taggedAi.plHit
          } else {
            finalExamplePl =
              groq.examplePl &&
              groq.examplePl.toLowerCase() !== finalExampleEn.toLowerCase()
                ? groq.examplePl.replace(/\s+/g, ' ').trim()
                : null
            finalExampleHit = null
          }
        }
        console.info('[groq] used', {
          term,
          gloss: finalTranslation,
          model: aiModel,
          aiUsed,
          verify,
        })
      }
    } else if (!groq.ok) {
      console.warn('[groq] failed', { term, reason: groq.reason })
    }
  }

  const result: TranslationResult = {
    term,
    headword: headword !== term ? headword : undefined,
    translation: finalTranslation,
    explanation: finalExplanation,
  }

  if (aiUsed) {
    result.aiUsed = true
    if (aiModel) result.aiModel = aiModel
  }

  if (finalExampleEn) {
    const pl =
      finalExamplePl &&
      finalExamplePl.toLowerCase() !== finalExampleEn.toLowerCase() &&
      !/mymemory|quota|warning/i.test(finalExamplePl)
        ? finalExamplePl
        : null
    result.example = {
      en: finalExampleEn,
      pl,
      plHit:
        pl &&
        finalExampleHit &&
        pl.toLowerCase().includes(finalExampleHit.toLowerCase())
          ? finalExampleHit
          : null,
    }
  }

  if (hasSentence && sentence) {
    result.context = sentence
  }

  if (isTranslateCacheEnabled()) {
    cache.set(cacheKey, result)
    savePersistentCache()
  }
  return result
}

export function clearTranslationCache() {
  cache.clear()
  inflight.clear()
  try {
    localStorage.removeItem(CACHE_KEY)
  } catch {
    /* ignore */
  }
}
