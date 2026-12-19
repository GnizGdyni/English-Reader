import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { StudyCard } from '../types'
import { speakEnglish } from '../lib/speech'
import { removeStudyCard, shuffleCards } from '../lib/studyDeck'

type Props = {
  cards: StudyCard[]
  onChange: (cards: StudyCard[]) => void
  onClose: () => void
}

type Mode = 'browse' | 'study' | 'done'

function sortCards(cards: StudyCard[]): StudyCard[] {
  return [...cards].sort((a, b) =>
    a.term.localeCompare(b.term, 'en', { sensitivity: 'base' }),
  )
}

function letterOf(term: string): string {
  const ch = term.trim().charAt(0).toUpperCase()
  return ch >= 'A' && ch <= 'Z' ? ch : '#'
}

type LetterGroup = { letter: string; cards: StudyCard[] }

function groupByLetter(cards: StudyCard[]): LetterGroup[] {
  const map = new Map<string, StudyCard[]>()
  for (const card of cards) {
    const letter = letterOf(card.term)
    const list = map.get(letter)
    if (list) list.push(card)
    else map.set(letter, [card])
  }
  return [...map.entries()]
    .sort(([a], [b]) => {
      if (a === '#') return 1
      if (b === '#') return -1
      return a.localeCompare(b)
    })
    .map(([letter, groupCards]) => ({ letter, cards: groupCards }))
}

export function Flashcards({ cards, onChange, onClose }: Props) {
  const [mode, setMode] = useState<Mode>('browse')
  const [query, setQuery] = useState('')
  const [selectedId, setSelectedId] = useState<string | null>(null)

  const [queue, setQueue] = useState<StudyCard[]>([])
  const [index, setIndex] = useState(0)
  const [flipped, setFlipped] = useState(false)
  const [known, setKnown] = useState(0)
  const [again, setAgain] = useState(0)

  const listRef = useRef<HTMLUListElement>(null)

  const sorted = useMemo(() => sortCards(cards), [cards])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return sorted
    return sorted.filter(
      (c) =>
        c.term.toLowerCase().includes(q) ||
        c.translation.toLowerCase().includes(q) ||
        (c.context?.toLowerCase().includes(q) ?? false),
    )
  }, [sorted, query])

  const groups = useMemo(() => groupByLetter(filtered), [filtered])

  const letters = useMemo(
    () => groups.map((g) => g.letter).filter((l) => l !== '#'),
    [groups],
  )

  const selected = useMemo(
    () => sorted.find((c) => c.id === selectedId) ?? null,
    [sorted, selectedId],
  )

  useEffect(() => {
    if (selectedId && !cards.some((c) => c.id === selectedId)) {
      setSelectedId(null)
    }
    if (cards.length === 0) {
      setMode('browse')
      setSelectedId(null)
    }
  }, [cards, selectedId])

  const startStudy = useCallback(
    (fromId?: string) => {
      if (!cards.length) return
      const shuffled = shuffleCards(cards)
      let start = 0
      if (fromId) {
        const i = shuffled.findIndex((c) => c.id === fromId)
        if (i >= 0) start = i
      }
      setQueue(shuffled)
      setIndex(start)
      setFlipped(false)
      setKnown(0)
      setAgain(0)
      setMode('study')
    },
    [cards],
  )

  const current = queue[index] ?? null
  const progressLabel =
    queue.length > 0
      ? `${Math.min(index + 1, queue.length)} / ${queue.length}`
      : '0 / 0'
  const progressPct =
    queue.length > 0
      ? Math.round((Math.min(index + 1, queue.length) / queue.length) * 100)
      : 0

  const goPrev = useCallback(() => {
    if (index <= 0) return
    setFlipped(false)
    setIndex((i) => i - 1)
  }, [index])

  const goNextCard = useCallback(() => {
    if (index + 1 >= queue.length) return
    setFlipped(false)
    setIndex((i) => i + 1)
  }, [index, queue.length])

  const grade = useCallback(
    (remembered: boolean) => {
      if (!current) return
      let nextQueue = queue
      if (remembered) {
        setKnown((n) => n + 1)
      } else {
        setAgain((n) => n + 1)
        nextQueue = [...queue, current]
        setQueue(nextQueue)
      }
      setFlipped(false)
      const nextIndex = index + 1
      if (nextIndex >= nextQueue.length) {
        setMode('done')
        return
      }
      setIndex(nextIndex)
    },
    [current, index, queue],
  )

  const removeCurrent = useCallback(() => {
    if (!current) return
    const id = current.id
    const nextDeck = removeStudyCard(cards, id)
    onChange(nextDeck)
    const nextQueue = queue.filter((c) => c.id !== id)
    if (!nextQueue.length) {
      setMode('browse')
      setQueue([])
      return
    }
    setQueue(nextQueue)
    setFlipped(false)
    setIndex((i) => Math.min(i, nextQueue.length - 1))
  }, [cards, current, onChange, queue])

  const removeSelected = useCallback(() => {
    if (!selected) return
    onChange(removeStudyCard(cards, selected.id))
    setSelectedId(null)
  }, [cards, onChange, selected])

  const jumpToLetter = useCallback((letter: string) => {
    const el = listRef.current?.querySelector(
      `[data-letter="${letter}"]`,
    ) as HTMLElement | null
    el?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (mode === 'study' || mode === 'done') {
          setMode('browse')
          return
        }
        if (selectedId) {
          setSelectedId(null)
          return
        }
        onClose()
        return
      }
      if (mode !== 'study' || !current) return
      if (e.key === ' ' || e.key === 'Enter') {
        e.preventDefault()
        setFlipped((f) => !f)
      }
      if (e.key === 'ArrowLeft') {
        e.preventDefault()
        goPrev()
      }
      if (e.key === 'ArrowRight') {
        e.preventDefault()
        goNextCard()
      }
      if (flipped && e.key === '1') grade(true)
      if (flipped && e.key === '2') grade(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [
    current,
    flipped,
    goNextCard,
    goPrev,
    grade,
    mode,
    onClose,
    selectedId,
  ])

  return (
    <div className="vocab" role="dialog" aria-label="Słowniczek">
      <header className="vocab__bar">
        <button
          type="button"
          className="vocab__bar-btn"
          onClick={() => {
            if (mode === 'browse') onClose()
            else setMode('browse')
          }}
        >
          {mode === 'browse' ? '← Czytanie' : '← Lista'}
        </button>
        <div className="vocab__bar-center">
          <span className="vocab__title">Słowniczek</span>
          {mode === 'browse' && cards.length > 0 && (
            <span className="vocab__count">{cards.length} słówek</span>
          )}
          {mode === 'study' && (
            <span className="vocab__progress">{progressLabel}</span>
          )}
          {mode === 'done' && (
            <span className="vocab__count">Koniec sesji</span>
          )}
        </div>
        <span className="vocab__bar-spacer" aria-hidden />
      </header>

      {mode !== 'done' && cards.length > 0 && (
        <div className="vocab__modes" role="tablist" aria-label="Tryb">
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'browse'}
            className={`vocab__mode${mode === 'browse' ? ' vocab__mode--active' : ''}`}
            onClick={() => setMode('browse')}
          >
            Przeglądaj
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'study'}
            className={`vocab__mode${mode === 'study' ? ' vocab__mode--active' : ''}`}
            onClick={() => {
              if (mode !== 'study') startStudy()
            }}
          >
            Ćwicz
          </button>
        </div>
      )}

      {mode === 'browse' && (
        <div className="vocab__browse">
          {!cards.length ? (
            <div className="vocab__empty">
              <p className="vocab__empty-title">Tu pojawią się Twoje słówka</p>
              <p className="vocab__empty-hint">
                W książce kliknij słowo, potem „Do nauki”.
              </p>
              <button type="button" className="vocab__primary" onClick={onClose}>
                Wróć do czytania
              </button>
            </div>
          ) : (
            <>
              <div className="vocab__toolbar">
                <label className="vocab__search">
                  <span className="visually-hidden">Szukaj</span>
                  <input
                    type="search"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Szukaj EN / PL…"
                    autoComplete="off"
                  />
                </label>
                <button
                  type="button"
                  className="vocab__danger-text"
                  disabled={!cards.length}
                  onClick={() => {
                    if (window.confirm('Usunąć wszystkie słówka z nauki?')) {
                      onChange([])
                      setSelectedId(null)
                    }
                  }}
                >
                  Wyczyść
                </button>
              </div>

              {!query && letters.length > 4 && (
                <nav className="vocab__alpha" aria-label="Skok do litery">
                  {letters.map((letter) => (
                    <button
                      key={letter}
                      type="button"
                      className="vocab__alpha-btn"
                      onClick={() => jumpToLetter(letter)}
                    >
                      {letter}
                    </button>
                  ))}
                </nav>
              )}

              {filtered.length === 0 ? (
                <p className="vocab__no-hits">Brak wyników dla „{query}”.</p>
              ) : (
                <ul className="vocab__list" role="list" ref={listRef}>
                  {groups.map((group) => (
                    <li
                      key={group.letter}
                      className="vocab__group"
                      data-letter={group.letter}
                    >
                      <div className="vocab__letter" aria-hidden>
                        {group.letter}
                      </div>
                      <ul className="vocab__group-list" role="list">
                        {group.cards.map((card) => {
                          const open = selectedId === card.id
                          return (
                            <li key={card.id} className="vocab__item">
                              <button
                                type="button"
                                className={`vocab__row${open ? ' vocab__row--open' : ''}`}
                                onClick={() =>
                                  setSelectedId(open ? null : card.id)
                                }
                                aria-expanded={open}
                              >
                                <span className="vocab__row-en">
                                  {card.term}
                                </span>
                                <span className="vocab__row-pl">
                                  {card.translation}
                                </span>
                              </button>
                              {open && (
                                <div className="vocab__detail">
                                  {card.context && (
                                    <p className="vocab__detail-ctx">
                                      <span className="vocab__detail-label">
                                        Kontekst
                                      </span>
                                      {card.context}
                                    </p>
                                  )}
                                  {card.explanation && (
                                    <p className="vocab__detail-note">
                                      {card.explanation}
                                    </p>
                                  )}
                                  <div className="vocab__detail-actions">
                                    <button
                                      type="button"
                                      className="vocab__chip"
                                      onClick={() => speakEnglish(card.term)}
                                    >
                                      ▶ Wymowa
                                    </button>
                                    <button
                                      type="button"
                                      className="vocab__chip vocab__chip--accent"
                                      onClick={() => startStudy(card.id)}
                                    >
                                      Ćwicz od tej
                                    </button>
                                    <button
                                      type="button"
                                      className="vocab__chip vocab__chip--danger"
                                      onClick={removeSelected}
                                    >
                                      Usuń
                                    </button>
                                  </div>
                                </div>
                              )}
                            </li>
                          )
                        })}
                      </ul>
                    </li>
                  ))}
                </ul>
              )}

              <div className="vocab__footer">
                <button
                  type="button"
                  className="vocab__primary"
                  onClick={() => startStudy()}
                >
                  Zacznij naukę · {cards.length}
                </button>
              </div>
            </>
          )}
        </div>
      )}

      {mode === 'done' && (
        <div className="vocab__empty">
          <p className="vocab__empty-title">Sesja skończona</p>
          <p className="vocab__empty-hint">
            Umiem: <strong>{known}</strong>
            {' · '}
            Jeszcze raz: <strong>{again}</strong>
          </p>
          <div className="vocab__done-actions">
            <button
              type="button"
              className="vocab__primary"
              onClick={() => startStudy()}
            >
              Ćwicz ponownie
            </button>
            <button
              type="button"
              className="vocab__secondary"
              onClick={() => setMode('browse')}
            >
              Lista słówek
            </button>
          </div>
        </div>
      )}

      {mode === 'study' && current && (
        <div className="vocab__study">
          <div
            className="vocab__study-track"
            role="progressbar"
            aria-valuenow={progressPct}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label="Postęp sesji"
          >
            <div
              className="vocab__study-fill"
              style={{ width: `${progressPct}%` }}
            />
          </div>

          <div className="vocab__study-nav">
            <button
              type="button"
              className="vocab__nav-arrow"
              onClick={goPrev}
              disabled={index <= 0}
              aria-label="Poprzednia fiszka"
            >
              ‹
            </button>
            <span className="vocab__study-index">{progressLabel}</span>
            <button
              type="button"
              className="vocab__nav-arrow"
              onClick={goNextCard}
              disabled={index + 1 >= queue.length}
              aria-label="Następna fiszka"
            >
              ›
            </button>
          </div>

          <button
            type="button"
            className={`flashcard${flipped ? ' flashcard--flipped' : ''}`}
            onClick={() => setFlipped((f) => !f)}
            aria-label={flipped ? 'Pokaż angielski' : 'Pokaż tłumaczenie'}
          >
            <div className="flashcard__face flashcard__face--front">
              <span className="flashcard__label">EN</span>
              <span className="flashcard__term">{current.term}</span>
              {current.context && (
                <span className="flashcard__context">{current.context}</span>
              )}
              <span className="flashcard__tap">Dotknij, by odwrócić</span>
            </div>
            <div className="flashcard__face flashcard__face--back">
              <span className="flashcard__label">PL</span>
              <span className="flashcard__term">{current.translation}</span>
              {current.explanation && (
                <span className="flashcard__expl">{current.explanation}</span>
              )}
              <span className="flashcard__tap">Dotknij, by odwrócić</span>
            </div>
          </button>

          <div className="vocab__study-tools">
            <button
              type="button"
              className="vocab__chip"
              onClick={() => speakEnglish(current.term)}
            >
              ▶ Wymowa
            </button>
            <button
              type="button"
              className="vocab__chip vocab__chip--danger"
              onClick={removeCurrent}
            >
              Usuń
            </button>
          </div>

          {flipped ? (
            <div className="vocab__grade">
              <button
                type="button"
                className="vocab__again"
                onClick={() => grade(false)}
              >
                Jeszcze raz
              </button>
              <button
                type="button"
                className="vocab__known"
                onClick={() => grade(true)}
              >
                Umiem
              </button>
            </div>
          ) : (
            <p className="vocab__study-hint">
              Odwróć kartę · ← → skacz między fiszkami · Spacja
            </p>
          )}

          <p className="vocab__study-stats">
            Umiem {known} · Jeszcze raz {again}
          </p>
        </div>
      )}
    </div>
  )
}
