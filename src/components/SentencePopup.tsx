import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { getReaderSurfaceRect } from '../lib/popupAnchor'
import type { SentenceAlignPair } from '../lib/groqGloss'

export type SentenceAnchor = {
  top: number
  left: number
  width: number
  height: number
}

export type SentencePopupState = {
  sentence: string
  translation: string | null
  loading: boolean
  error?: string
  aiUsed?: boolean
  aiModel?: string
  align?: SentenceAlignPair[]
  /** Clicked EN word inside the sentence. */
  activeEn?: string
  /** 0-based occurrence of `activeEn` in the sentence. */
  activeEnOccurrence?: number
  /** PL span to highlight (from align or gloss fallback). */
  activePl?: string
  anchor: SentenceAnchor
}

type Props = {
  state: SentencePopupState
  onClose: () => void
  onWordClick?: (word: string, occurrence: number) => void
}

function tokenizeEnglish(text: string): Array<
  | { type: 'word'; value: string }
  | { type: 'other'; value: string }
> {
  const parts: Array<
    { type: 'word'; value: string } | { type: 'other'; value: string }
  > = []
  const re = /[\p{L}']+/gu
  let last = 0
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) {
      parts.push({ type: 'other', value: text.slice(last, m.index) })
    }
    parts.push({ type: 'word', value: m[0] })
    last = m.index + m[0].length
  }
  if (last < text.length) {
    parts.push({ type: 'other', value: text.slice(last) })
  }
  return parts
}

function highlightPolish(text: string, needle?: string): ReactNode {
  if (!needle?.trim()) return text
  const n = needle.trim()
  const escaped = n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  let re: RegExp
  try {
    re = new RegExp(
      `(?<![\\p{L}\\p{N}_])${escaped}(?![\\p{L}\\p{N}_])`,
      'iu',
    )
  } catch {
    return text
  }
  const m = re.exec(text)
  if (!m) return text
  const i = m.index
  return (
    <>
      {text.slice(0, i)}
      <mark className="sentence-popup__pl-hit">{m[0]}</mark>
      {text.slice(i + m[0].length)}
    </>
  )
}

export function SentencePopup({ state, onClose, onWordClick }: Props) {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState({ top: 0, left: 0, width: 0 })

  const enParts = useMemo(
    () => tokenizeEnglish(state.sentence),
    [state.sentence],
  )

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const pad = 10
    const gap = 8
    const vh = window.innerHeight
    const vw = window.innerWidth
    const page = getReaderSurfaceRect()
    const a = state.anchor

    const width = page
      ? Math.max(120, Math.min(page.width - pad * 2, Math.max(a.width, 280)))
      : Math.min(vw - pad * 2, a.width || vw - pad * 2)
    let left = a.left + a.width / 2 - width / 2
    if (page) {
      left = Math.max(
        page.left + pad,
        Math.min(left, page.left + page.width - width - pad),
      )
    } else {
      left = Math.max(pad, Math.min(left, vw - width - pad))
    }

    el.style.width = `${width}px`
    const box = el.getBoundingClientRect()

    let top = a.top + a.height + gap
    if (top + box.height > vh - pad) {
      top = Math.max(pad, a.top - box.height - gap)
    }

    setPos({ top, left, width })
  }, [
    state.anchor,
    state.translation,
    state.loading,
    state.error,
    state.activeEn,
    state.activePl,
  ])

  return (
    <div
      ref={ref}
      className="sentence-popup"
      style={{
        top: pos.top,
        left: pos.left,
        width: pos.width || undefined,
      }}
      role="dialog"
      aria-live="polite"
    >
      <button
        type="button"
        className="sentence-popup__close"
        onClick={onClose}
        aria-label="Zamknij tłumaczenie zdania"
      >
        ×
      </button>

      <p className="sentence-popup__en">
        {(() => {
          const seen = new Map<string, number>()
          return enParts.map((part, i) => {
            if (part.type !== 'word') {
              return <span key={`o-${i}`}>{part.value}</span>
            }
            const key = part.value.toLowerCase()
            const occurrence = seen.get(key) ?? 0
            seen.set(key, occurrence + 1)
            const active =
              state.activeEn?.toLowerCase() === key &&
              (state.activeEnOccurrence ?? 0) === occurrence
            return (
              <button
                key={`w-${i}`}
                type="button"
                className={`sentence-popup__en-word${
                  active ? ' sentence-popup__en-word--active' : ''
                }`}
                onClick={(e) => {
                  e.stopPropagation()
                  onWordClick?.(part.value, occurrence)
                }}
              >
                {part.value}
              </button>
            )
          })
        })()}
      </p>

      {onWordClick && !state.loading && state.translation && (
        <p className="sentence-popup__hint">Kliknij słowo EN → gloss u góry</p>
      )}

      {state.loading && (
        <p className="sentence-popup__muted">Tłumaczę zdanie…</p>
      )}
      {state.error && <p className="sentence-popup__error">{state.error}</p>}
      {state.translation && (
        <div className="sentence-popup__pl-row">
          <p className="sentence-popup__pl">
            {highlightPolish(state.translation, state.activePl)}
          </p>
          {state.aiUsed && (
            <span
              className="word-popup__ai-badge"
              title={
                state.aiModel
                  ? `Przetłumaczone przez Groq (${state.aiModel})`
                  : 'Przetłumaczone przez Groq AI'
              }
            >
              AI
            </span>
          )}
        </div>
      )}
      {state.aiUsed && state.translation && (
        <p className="sentence-popup__ai-note">
          Tłumaczenie AI
          {state.aiModel
            ? ` · ${state.aiModel.replace(/^openai\//, '')}`
            : ''}
        </p>
      )}
    </div>
  )
}
