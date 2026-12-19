import { useCallback, useEffect, useId, useRef, useState, type CSSProperties } from 'react'
import {
  clearTranslationCache,
  translate,
  translateSentence,
} from '../lib/translate'
import {
  fetchTaggedSentence,
  findPolishSpan,
  mapTaggedHitToDisplayed,
} from '../lib/googleTaggedGloss'
import { topLookupAnchor } from '../lib/popupAnchor'
import {
  loadAutoSpeak,
  saveAutoSpeak,
  speakEnglish,
  stopSpeaking,
} from '../lib/speech'
import { loadFocusMode, saveFocusMode } from '../lib/focusMode'
import {
  loadEpubTypography,
  saveEpubTypography,
  type EpubTypography,
} from '../lib/epubTypography'
import {
  addStudyCard,
  hasStudyCard,
  loadStudyDeck,
  saveStudyDeck,
} from '../lib/studyDeck'
import {
  fetchStudyCardsFromCloud,
  saveReadingProgress,
  syncStudyCardsToCloud,
  addReadingTime,
} from '../lib/cloudApi'
import { useChromeSwipe } from '../hooks/useChromeSwipe'
import {
  getAiTestMode,
  loadAiTestMode,
  setAiTestMode,
  subscribeAiTestMode,
  toggleAiOnlyMode,
  type AiTestMode,
} from '../lib/aiTestMode'
import { isGroqEnabled } from '../lib/groqGloss'
import {
  isTranslateCacheEnabled,
  loadTranslateCacheEnabled,
  setTranslateCacheEnabled,
  subscribeTranslateCacheEnabled,
} from '../lib/translateCachePref'
import type { Theme } from '../lib/theme'
import type {
  LoadedBook,
  ReaderNavHandle,
  ReaderNavSnapshot,
  StudyCard,
  TranslationResult,
  TranslationState,
  LookupAnchor,
} from '../types'
import { TranslationPanel } from './TranslationPanel'
import { SentencePopup, type SentencePopupState } from './SentencePopup'
import { ZoomPane } from './ZoomPane'
import { Flashcards } from './Flashcards'
import { ReaderDock } from './ReaderDock'
import { EpubTypographyControls } from './EpubTypographyControls'
import { EpubReader } from '../readers/EpubReader'
import { PdfReader, type SentenceLookupPayload } from '../readers/PdfReader'
import { TxtReader } from '../readers/TxtReader'

type Props = {
  book: LoadedBook
  onClose: () => void
  theme: Theme
  onToggleTheme: () => void
  userId?: string
}

const EMPTY_NAV: ReaderNavSnapshot = {
  page: 1,
  totalPages: null,
  percent: 0,
  canPrev: false,
  canNext: false,
}

export function Reader({ book, onClose, theme, onToggleTheme, userId }: Props) {
  const [translation, setTranslation] = useState<TranslationState>({
    status: 'idle',
  })
  const [navLabel, setNavLabel] = useState('')
  const [navState, setNavState] = useState<ReaderNavSnapshot>(EMPTY_NAV)
  const [chromeVisible, setChromeVisible] = useState(true)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [aiTestMode, setAiTestModeState] = useState<AiTestMode>(loadAiTestMode)
  const [cacheEnabled, setCacheEnabledState] = useState(loadTranslateCacheEnabled)
  const groqUi = isGroqEnabled()
  const [isMobile, setIsMobile] = useState(
    () =>
      typeof window !== 'undefined' &&
      window.matchMedia('(max-width: 899px)').matches,
  )
  const [autoSpeak, setAutoSpeak] = useState(loadAutoSpeak)
  const [focusMode, setFocusMode] = useState(loadFocusMode)
  const [epubTypography, setEpubTypography] = useState(loadEpubTypography)
  const [zoomScale, setZoomScale] = useState(1)
  const [studyDeck, setStudyDeck] = useState<StudyCard[]>(loadStudyDeck)
  const [studyOpen, setStudyOpen] = useState(false)
  const [sentencePopup, setSentencePopup] = useState<SentencePopupState | null>(
    null,
  )
  const requestId = useRef(0)
  const sentenceRequestId = useRef(0)
  const sentenceHighlightId = useRef(0)
  const lastLookupRef = useRef({ key: '', at: 0 })
  const autoSpeakRef = useRef(autoSpeak)
  autoSpeakRef.current = autoSpeak
  const progressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const lastProgressRef = useRef({ page: book.initialPage ?? 1, cfi: book.initialCfi })
  const navRef = useRef<ReaderNavHandle | null>(null)
  const bodyRef = useRef<HTMLDivElement>(null)

  const cloudSync = Boolean(userId && book.cloudId)

  const swipeEnabled = !focusMode || zoomScale <= 1.02

  useEffect(() => {
    const mq = window.matchMedia('(max-width: 899px)')
    const sync = () => setIsMobile(mq.matches)
    sync()
    mq.addEventListener('change', sync)
    return () => mq.removeEventListener('change', sync)
  }, [])

  useEffect(() => {
    setAiTestModeState(getAiTestMode())
    return subscribeAiTestMode(() => setAiTestModeState(getAiTestMode()))
  }, [])

  useEffect(() => {
    setCacheEnabledState(isTranslateCacheEnabled())
    return subscribeTranslateCacheEnabled(() =>
      setCacheEnabledState(isTranslateCacheEnabled()),
    )
  }, [])

  const toggleAiOnly = useCallback(() => {
    toggleAiOnlyMode()
  }, [])

  const toggleTranslateCache = useCallback(() => {
    const next = !isTranslateCacheEnabled()
    setTranslateCacheEnabled(next)
    if (!next) clearTranslationCache()
  }, [])

  useEffect(() => {
    setNavState(EMPTY_NAV)
    setChromeVisible(true)
  }, [book.cloudId, book.url, book.name])

  const showChrome = useCallback(() => {
    setChromeVisible(true)
  }, [])

  const hideChrome = useCallback(() => {
    setChromeVisible(false)
  }, [])

  const toggleSettings = useCallback(() => {
    setChromeVisible(true)
    setSettingsOpen((open) => !open)
  }, [])

  const closeSettings = useCallback(() => {
    setSettingsOpen(false)
  }, [])

  useEffect(() => {
    if (!chromeVisible) setSettingsOpen(false)
  }, [chromeVisible])

  useEffect(() => {
    if (!settingsOpen) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSettingsOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [settingsOpen])

  useChromeSwipe(bodyRef, {
    onShow: showChrome,
    onHide: hideChrome,
    visible: chromeVisible,
    enabled: isMobile && !studyOpen,
  })

  useEffect(() => {
    if (!userId) return
    let cancelled = false
    fetchStudyCardsFromCloud()
      .then((cards) => {
        if (cancelled) return
        setStudyDeck(cards)
        saveStudyDeck(cards)
      })
      .catch(() => {
        /* keep local deck */
      })
    return () => {
      cancelled = true
    }
  }, [userId])

  const updateStudyDeck = useCallback(
    (cards: StudyCard[]) => {
      setStudyDeck(cards)
      saveStudyDeck(cards)
      if (userId) {
        syncStudyCardsToCloud(cards).catch(() => {
          /* offline — local copy remains */
        })
      }
    },
    [userId],
  )

  const queueProgressSave = useCallback(
    (
      page: number,
      cfi?: string,
      extras?: { totalPages?: number; progressPercent?: number },
    ) => {
      if (!cloudSync || !book.cloudId) return
      lastProgressRef.current = { page, cfi }
      if (progressTimerRef.current) clearTimeout(progressTimerRef.current)
      progressTimerRef.current = setTimeout(() => {
        saveReadingProgress(book.cloudId!, page, cfi, extras)
      }, 1500)
    },
    [book.cloudId, cloudSync],
  )

  // Reading time — only cloud (own) books, while tab visible
  useEffect(() => {
    if (!cloudSync || !book.cloudId) return
    const cloudId = book.cloudId
    let pending = 0
    let last = Date.now()

    const flush = () => {
      if (pending <= 0) return
      const add = pending
      pending = 0
      void addReadingTime(cloudId, add)
    }

    const tick = () => {
      const now = Date.now()
      if (document.visibilityState === 'visible') {
        pending += Math.floor((now - last) / 1000)
      }
      last = now
      if (pending >= 20) flush()
    }

    const onVis = () => {
      last = Date.now()
    }

    const interval = window.setInterval(tick, 5000)
    document.addEventListener('visibilitychange', onVis)
    return () => {
      window.clearInterval(interval)
      document.removeEventListener('visibilitychange', onVis)
      if (document.visibilityState === 'visible') {
        pending += Math.floor((Date.now() - last) / 1000)
      }
      flush()
    }
  }, [cloudSync, book.cloudId])

  useEffect(() => {
    return () => {
      if (progressTimerRef.current) clearTimeout(progressTimerRef.current)
      if (cloudSync && book.cloudId) {
        const { page, cfi } = lastProgressRef.current
        saveReadingProgress(book.cloudId, page, cfi)
      }
    }
  }, [book.cloudId, cloudSync])

  const addToStudy = useCallback(
    (result: TranslationResult) => {
      updateStudyDeck(
        addStudyCard(studyDeck, {
          term: result.term,
          translation: result.translation,
          context: result.context,
          explanation: result.explanation,
        }),
      )
    },
    [studyDeck, updateStudyDeck],
  )

  const lookup = useCallback(
    async (
      term: string,
      context?: string,
      anchor?: LookupAnchor,
      opts?: { keepSentence?: boolean; occurrence?: number },
    ) => {
      if (!term || term.length > 120) return

      const occurrence = opts?.occurrence ?? 0
      const key = `${term.toLowerCase()}::${occurrence}::${(context ?? '').toLowerCase()}`
      const now = Date.now()
      if (
        key === lastLookupRef.current.key &&
        now - lastLookupRef.current.at < 600
      ) {
        return
      }
      lastLookupRef.current = { key, at: now }

      if (!opts?.keepSentence) {
        setSentencePopup(null)
        sentenceRequestId.current += 1
      }

      const id = ++requestId.current
      setTranslation((prev) => {
        if (prev.status === 'loading' && prev.term === term) {
          return { ...prev, anchor: anchor ?? prev.anchor }
        }
        return { status: 'loading', term, anchor }
      })

      if (autoSpeakRef.current) {
        speakEnglish(term)
      }

      try {
        const result = await translate(term, context, occurrence)
        if (id !== requestId.current) return
        setTranslation({ status: 'ready', result, anchor })

        // Fallback if the Google tag missed this word in the sentence.
        if (opts?.keepSentence) {
          setSentencePopup((prev) => {
            if (!prev || prev.activePl) return prev
            if (
              prev.activeEn?.toLowerCase() !== term.toLowerCase() ||
              (prev.activeEnOccurrence ?? 0) !== occurrence
            ) {
              return prev
            }
            const gloss = result.translation
              .split(/[;/|•·]/)[0]
              ?.trim()
            if (!gloss || !prev.translation) return prev
            const span = findPolishSpan(prev.translation, gloss)
            return span ? { ...prev, activePl: span } : prev
          })
        }
      } catch (err) {
        if (id !== requestId.current) return
        setTranslation({
          status: 'error',
          term,
          message:
            err instanceof Error ? err.message : 'Błąd tłumaczenia.',
          anchor,
        })
      }
    },
    [],
  )

  const lookupSentence = useCallback(async (payload: SentenceLookupPayload) => {
    const sentence = payload.sentence.trim()
    if (!sentence) return

    requestId.current += 1
    sentenceHighlightId.current += 1
    setTranslation({ status: 'idle' })

    const id = ++sentenceRequestId.current
    setSentencePopup({
      sentence,
      translation: null,
      loading: true,
      anchor: payload.anchor,
    })

    try {
      const result = await translateSentence(sentence)
      if (id !== sentenceRequestId.current) return
      if (!result) {
        setSentencePopup({
          sentence,
          translation: null,
          loading: false,
          error: 'Nie udało się przetłumaczyć zdania.',
          anchor: payload.anchor,
        })
        return
      }
      setSentencePopup({
        sentence,
        translation: result.translation,
        loading: false,
        aiUsed: result.aiUsed,
        aiModel: result.aiModel,
        align: result.align,
        anchor: payload.anchor,
      })
    } catch (err) {
      if (id !== sentenceRequestId.current) return
      setSentencePopup({
        sentence,
        translation: null,
        loading: false,
        error: err instanceof Error ? err.message : 'Błąd tłumaczenia zdania.',
        anchor: payload.anchor,
      })
    }
  }, [])

  const lookupWordFromSentence = useCallback(
    (word: string, occurrence = 0) => {
      const cleaned = word.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, '').trim()
      if (!cleaned || !sentencePopup) return

      const sentence = sentencePopup.sentence
      const shownPl = sentencePopup.translation
      const highlightId = ++sentenceHighlightId.current

      setSentencePopup({
        ...sentencePopup,
        activeEn: cleaned,
        activeEnOccurrence: occurrence,
        activePl: undefined,
      })

      void lookup(cleaned, sentence, topLookupAnchor(), {
        keepSentence: true,
        occurrence,
      })

      void fetchTaggedSentence(cleaned, sentence, undefined, occurrence)
        .then((tagged) => {
          if (highlightId !== sentenceHighlightId.current) return
          const hit = tagged?.hit
          if (!hit || !shownPl || !tagged?.translation) return
          const span =
            findPolishSpan(shownPl, hit) ??
            mapTaggedHitToDisplayed(shownPl, tagged.translation, hit)
          if (!span) return
          setSentencePopup((prev) => {
            if (
              !prev ||
              prev.activeEn?.toLowerCase() !== cleaned.toLowerCase() ||
              prev.activeEnOccurrence !== occurrence
            ) {
              return prev
            }
            return { ...prev, activePl: span }
          })
        })
        .catch(() => {
          /* gloss fallback in lookup() still applies */
        })
    },
    [lookup, sentencePopup],
  )

  const clearTranslation = useCallback(() => {
    requestId.current += 1
    sentenceHighlightId.current += 1
    stopSpeaking()
    setTranslation({ status: 'idle' })
    setSentencePopup((prev) =>
      prev
        ? {
            ...prev,
            activeEn: undefined,
            activeEnOccurrence: undefined,
            activePl: undefined,
          }
        : prev,
    )
  }, [])

  const clearSentencePopup = useCallback(() => {
    sentenceRequestId.current += 1
    sentenceHighlightId.current += 1
    requestId.current += 1
    setSentencePopup(null)
    setTranslation({ status: 'idle' })
    stopSpeaking()
  }, [])

  const clearAllLookups = useCallback(() => {
    clearTranslation()
    clearSentencePopup()
  }, [clearTranslation, clearSentencePopup])

  const toggleAutoSpeak = useCallback(() => {
    setAutoSpeak((prev) => {
      const next = !prev
      saveAutoSpeak(next)
      return next
    })
  }, [])

  const handleEpubTypography = useCallback((next: EpubTypography) => {
    setEpubTypography(next)
    saveEpubTypography(next)
  }, [])

  const setReadingMode = useCallback(
    (on: boolean) => {
      setFocusMode(on)
      saveFocusMode(on)
      if (on) clearAllLookups()
    },
    [clearAllLookups],
  )

  const toggleReadingMode = useCallback(() => {
    setReadingMode(!focusMode)
  }, [focusMode, setReadingMode])

  const openStudy = useCallback(() => {
    clearAllLookups()
    setStudyOpen(true)
    setChromeVisible(false)
  }, [clearAllLookups])

  const handleNavState = useCallback((state: ReaderNavSnapshot) => {
    setNavState(state)
  }, [])

  const handleDockPrev = useCallback(() => {
    navRef.current?.goPrev()
  }, [])

  const handleDockNext = useCallback(() => {
    navRef.current?.goNext()
  }, [])

  const handleSeekPercent = useCallback((percent: number) => {
    navRef.current?.seekPercent(percent)
  }, [])

  const handlePdfPageChange = useCallback(
    (page: number, totalPages: number) => {
      const progressPercent =
        totalPages > 0
          ? Math.min(100, Math.round((page / totalPages) * 100))
          : undefined
      queueProgressSave(page, undefined, { totalPages, progressPercent })
    },
    [queueProgressSave],
  )

  const handleEpubProgress = useCallback(
    (progress: {
      page?: number
      totalPages?: number
      cfi?: string
      percent?: number
    }) => {
      const page = progress.page ?? lastProgressRef.current.page
      queueProgressSave(page, progress.cfi, {
        totalPages: progress.totalPages,
        progressPercent: progress.percent,
      })
    },
    [queueProgressSave],
  )

  const handleTxtProgress = useCallback(
    (percent: number) => {
      queueProgressSave(1, undefined, { progressPercent: percent })
    },
    [queueProgressSave],
  )

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        // Słowniczek obsługuje Escape we własnym komponencie
        if (studyOpen) return
        if (translation.status !== 'idle') {
          clearTranslation()
          return
        }
        if (sentencePopup) {
          clearSentencePopup()
          return
        }
        if (focusMode) {
          setReadingMode(false)
        } else {
          clearAllLookups()
        }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      stopSpeaking()
    }
  }, [
    clearAllLookups,
    clearSentencePopup,
    clearTranslation,
    translation.status,
    focusMode,
    sentencePopup,
    setReadingMode,
    studyOpen,
  ])

  const currentSaved =
    translation.status === 'ready' &&
    hasStudyCard(studyDeck, translation.result.term)

  const keepHighlight =
    translation.status !== 'idle' || sentencePopup != null

  const sidebarSliderId = useId()
  const [sidebarSeek, setSidebarSeek] = useState(0)

  useEffect(() => {
    setSidebarSeek(navState.percent)
  }, [navState.percent])

  const navStatusLabel =
    navState.totalPages != null && navState.totalPages > 0
      ? `${navState.page}/${navState.totalPages} · ${navState.percent}%`
      : `${navState.percent}%`

  return (
    <div
      className={`reader-shell${focusMode ? ' reader-shell--focus' : ''}${chromeVisible ? ' reader-shell--dock-open' : ''}${!chromeVisible ? ' reader-shell--chrome-hidden' : ''}`}
    >
      <header className="reader-top">
        <button
          type="button"
          className="reader-top__back"
          onClick={onClose}
          aria-label="Wstecz"
        >
          <svg
            className="reader-top__back-icon"
            viewBox="0 0 24 24"
            fill="none"
            aria-hidden="true"
          >
            <path
              d="M14.5 5.5 8 12l6.5 6.5"
              stroke="currentColor"
              strokeWidth="2.1"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          Wstecz
        </button>

        <div className="reader-top__tools" role="toolbar" aria-label="Menu">
          <button
            type="button"
            className="reader-top__tool"
            title="Szukaj"
            aria-label="Szukaj"
          >
            <svg
              className="reader-top__icon"
              viewBox="0 0 24 24"
              fill="none"
              aria-hidden="true"
            >
              <circle
                cx="11"
                cy="11"
                r="6.25"
                stroke="currentColor"
                strokeWidth="1.9"
              />
              <path
                d="m16.2 16.2 4.1 4.1"
                stroke="currentColor"
                strokeWidth="1.9"
                strokeLinecap="round"
              />
            </svg>
          </button>

          <button
            type="button"
            className="reader-top__tool"
            onClick={onToggleTheme}
            title={theme === 'dark' ? 'Tryb jasny' : 'Tryb ciemny'}
            aria-label={
              theme === 'dark' ? 'Włącz tryb jasny' : 'Włącz tryb ciemny'
            }
          >
            {theme === 'dark' ? (
              <svg
                className="reader-top__icon"
                viewBox="0 0 24 24"
                fill="none"
                aria-hidden="true"
              >
                <circle
                  cx="12"
                  cy="12"
                  r="3.6"
                  stroke="currentColor"
                  strokeWidth="1.9"
                />
                <path
                  d="M12 3.2v1.7M12 19.1v1.7M3.2 12h1.7M19.1 12h1.7M5.8 5.8l1.2 1.2M17 17l1.2 1.2M18.2 5.8 17 7M7 17l-1.2 1.2"
                  stroke="currentColor"
                  strokeWidth="1.9"
                  strokeLinecap="round"
                />
              </svg>
            ) : (
              <svg
                className="reader-top__icon"
                viewBox="0 0 24 24"
                fill="none"
                aria-hidden="true"
              >
                <path
                  d="M15.2 3.4A8.4 8.4 0 1 0 20.6 14 6.7 6.7 0 0 1 15.2 3.4Z"
                  stroke="currentColor"
                  strokeWidth="1.9"
                  strokeLinejoin="round"
                />
              </svg>
            )}
          </button>

          <button
            type="button"
            className="reader-top__tool"
            onClick={openStudy}
            title="Słownik — zapisane słówka"
            aria-label="Słownik"
          >
            <svg
              className="reader-top__icon"
              viewBox="0 0 24 24"
              fill="none"
              aria-hidden="true"
            >
              <path
                d="M8.2 4.2h9.1A1.7 1.7 0 0 1 19 5.9v12.2a1.7 1.7 0 0 1-1.7 1.7H8.2"
                stroke="currentColor"
                strokeWidth="1.9"
                strokeLinejoin="round"
              />
              <path
                d="M8.2 4.2A1.7 1.7 0 0 0 6.5 5.9v12.2A1.7 1.7 0 0 0 8.2 19.8"
                stroke="currentColor"
                strokeWidth="1.9"
              />
              <path
                d="M5.2 7.1h2.2M5.2 10.4h2.2M5.2 13.7h2.2M5.2 17h2.2"
                stroke="currentColor"
                strokeWidth="1.9"
                strokeLinecap="round"
              />
            </svg>
            {studyDeck.length > 0 && (
              <span className="reader-top__badge">{studyDeck.length}</span>
            )}
          </button>

          <button
            type="button"
            className={`reader-top__tool${settingsOpen ? ' reader-top__tool--on' : ''}`}
            onClick={toggleSettings}
            title="Ustawienia"
            aria-label="Ustawienia"
            aria-expanded={settingsOpen}
            aria-controls="reader-settings-panel"
          >
            <svg
              className="reader-top__icon"
              viewBox="0 0 24 24"
              fill="none"
              aria-hidden="true"
            >
              <path
                d="M12 15.4a3.4 3.4 0 1 0 0-6.8 3.4 3.4 0 0 0 0 6.8Z"
                stroke="currentColor"
                strokeWidth="1.9"
              />
              <path
                d="M19.4 13a7.8 7.8 0 0 0 .1-2l2-1.2-2-3.4-2.3.6a7.6 7.6 0 0 0-1.7-1L15 4h-4l-.5 2a7.6 7.6 0 0 0-1.7 1l-2.3-.6-2 3.4 2 1.2a7.8 7.8 0 0 0 0 2l-2 1.2 2 3.4 2.3-.6a7.6 7.6 0 0 0 1.7 1l.5 2h4l.5-2a7.6 7.6 0 0 0 1.7-1l2.3.6 2-3.4-2-1.2Z"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinejoin="round"
              />
            </svg>
          </button>
        </div>
      </header>

      {settingsOpen && (
        <>
          <button
            type="button"
            className="reader-settings__backdrop"
            aria-label="Zamknij ustawienia"
            onClick={closeSettings}
          />
          <div
            id="reader-settings-panel"
            className="reader-settings"
            role="dialog"
            aria-label="Ustawienia"
          >
            <div className="reader-settings__head">
              <h2 className="reader-settings__title">Ustawienia</h2>
              <button
                type="button"
                className="reader-settings__close"
                onClick={closeSettings}
                aria-label="Zamknij"
              >
                ×
              </button>
            </div>

            {groqUi && (
              <div className="reader-settings__ai-modes" role="group" aria-label="Tryb AI">
                <span className="reader-settings__ai-title">AI</span>
                <span className="reader-settings__ai-desc">
                  {aiTestMode === 'only'
                    ? 'Tylko AI — każde wyszukiwanie idzie przez AI'
                    : aiTestMode === 'smart'
                      ? 'Wspomaga — Google najpierw, AI tylko gdy wynik jest niepewny'
                      : 'Wyłączone — zero wywołań AI'}
                </span>
                <div className="reader-settings__ai-pills">
                  {(
                    [
                      ['off', 'Wyłączone'],
                      ['smart', 'Wspomaga'],
                      ['only', 'Tylko AI'],
                    ] as const
                  ).map(([mode, label]) => (
                    <button
                      key={mode}
                      type="button"
                      className={`reader-settings__ai-pill${aiTestMode === mode ? ' reader-settings__ai-pill--on' : ''}`}
                      aria-pressed={aiTestMode === mode}
                      onClick={() => setAiTestMode(mode)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <label className="reader-settings__ai-switch">
              <span className="reader-settings__ai-copy">
                <span className="reader-settings__ai-title">Cache tłumaczeń</span>
                <span className="reader-settings__ai-desc">
                  {cacheEnabled
                    ? 'Włączony — powtórne wyszukiwania biorą zapisany wynik'
                    : 'Wyłączony — każde kliknięcie tłumaczy od nowa'}
                </span>
              </span>
              <span className="reader-settings__switch">
                <input
                  type="checkbox"
                  checked={cacheEnabled}
                  onChange={toggleTranslateCache}
                  aria-label="Cache tłumaczeń"
                />
                <span className="reader-settings__switch-track" aria-hidden />
              </span>
            </label>

            {book.format === 'epub' ? (
              <EpubTypographyControls
                value={epubTypography}
                onChange={handleEpubTypography}
              />
            ) : (
              <p className="reader-settings__hint">
                Regulacja wielkości tekstu jest dostępna dla plików EPUB.
              </p>
            )}
          </div>
        </>
      )}

      <aside
        className={`reader-bar reader-bar--desktop${focusMode ? ' reader-bar--collapsed' : ''}`}
      >
        <div className="reader-bar__panel">
          <div className="reader-bar__top">
            <button type="button" className="reader-bar__pill" onClick={onClose}>
              <svg
                className="reader-bar__pill-icon"
                viewBox="0 0 24 24"
                fill="none"
                aria-hidden="true"
              >
                <path
                  d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                <path
                  d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
              Biblioteka
            </button>
            <button
              type="button"
              className="reader-bar__pill"
              onClick={onToggleTheme}
              title={theme === 'dark' ? 'Tryb jasny' : 'Tryb ciemny'}
              aria-label={
                theme === 'dark' ? 'Włącz tryb jasny' : 'Włącz tryb ciemny'
              }
            >
              {theme === 'dark' ? (
                <svg
                  className="reader-bar__pill-icon"
                  viewBox="0 0 24 24"
                  fill="none"
                  aria-hidden="true"
                >
                  <circle
                    cx="12"
                    cy="12"
                    r="4"
                    stroke="currentColor"
                    strokeWidth="2"
                  />
                  <path
                    d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                  />
                </svg>
              ) : (
                <svg
                  className="reader-bar__pill-icon"
                  viewBox="0 0 24 24"
                  fill="none"
                  aria-hidden="true"
                >
                  <path
                    d="M21 14.5A8.5 8.5 0 1 1 9.5 3a7 7 0 0 0 11.5 11.5z"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              )}
              {theme === 'dark' ? 'Jasny' : 'Ciemny'}
            </button>
          </div>

          <div className="reader-bar__meta">
            <span className="reader-bar__eyebrow">Teraz czytasz</span>
            <span className="reader-bar__title" title={book.name}>
              {book.name}
            </span>
            {navLabel && <span className="reader-bar__nav">{navLabel}</span>}
          </div>

          <div className="reader-bar__progress">
            <div className="reader-bar__progress-head">
              <span className="reader-bar__progress-pct">
                {navState.percent}%
              </span>
              <span className="reader-bar__progress-pages">
                {navState.totalPages != null && navState.totalPages > 0
                  ? `${navState.page} / ${navState.totalPages}`
                  : navStatusLabel}
              </span>
            </div>
            <label className="visually-hidden" htmlFor={sidebarSliderId}>
              Postęp czytania
            </label>
            <input
              id={sidebarSliderId}
              className="reader-bar__slider"
              type="range"
              min={0}
              max={100}
              step={1}
              value={sidebarSeek}
              onChange={(e) => setSidebarSeek(Number(e.target.value))}
              onPointerUp={() => handleSeekPercent(sidebarSeek)}
              onKeyUp={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  handleSeekPercent(sidebarSeek)
                }
              }}
              onBlur={() => handleSeekPercent(sidebarSeek)}
              style={
                {
                  '--seek': `${sidebarSeek}%`,
                } as CSSProperties
              }
            />
          </div>

          <div className="reader-bar__actions">
            {groqUi && (
              <button
                type="button"
                className={`reader-bar__tool${aiTestMode === 'only' ? ' reader-bar__tool--on' : ''}`}
                onClick={toggleAiOnly}
                aria-pressed={aiTestMode === 'only'}
                title={
                  aiTestMode === 'only'
                    ? 'Tylko AI — kliknij, by wrócić do AI w trudnych przypadkach'
                    : 'Tylko AI — zawsze pytaj AI'
                }
              >
                Tylko AI
              </button>
            )}
            <button
              type="button"
              className={`reader-bar__tool${settingsOpen ? ' reader-bar__tool--on' : ''}`}
              onClick={toggleSettings}
              aria-expanded={settingsOpen}
              aria-controls="reader-settings-panel"
              title="Ustawienia"
            >
              <svg
                className="reader-bar__pill-icon"
                viewBox="0 0 24 24"
                fill="none"
                aria-hidden="true"
              >
                <path
                  d="M12 15.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Z"
                  stroke="currentColor"
                  strokeWidth="2"
                />
                <path
                  d="M19.4 13a7.8 7.8 0 0 0 .1-2l2-1.2-2-3.4-2.3.6a7.6 7.6 0 0 0-1.7-1L15 4h-4l-.5 2a7.6 7.6 0 0 0-1.7 1l-2.3-.6-2 3.4 2 1.2a7.8 7.8 0 0 0 0 2l-2 1.2 2 3.4 2.3-.6a7.6 7.6 0 0 0 1.7 1l.5 2h4l.5-2a7.6 7.6 0 0 0 1.7-1l2.3.6 2-3.4-2-1.2Z"
                  stroke="currentColor"
                  strokeWidth="1.7"
                  strokeLinejoin="round"
                />
              </svg>
              Ustawienia
            </button>
            <button
              type="button"
              className={`reader-bar__tool${autoSpeak ? ' reader-bar__tool--on' : ''}`}
              onClick={toggleAutoSpeak}
              aria-pressed={autoSpeak}
              title="Czytaj kliknięte słowo"
            >
              <svg
                className="reader-bar__pill-icon"
                viewBox="0 0 24 24"
                fill="none"
                aria-hidden="true"
              >
                <path
                  d="M11 5 6 9H2v6h4l5 4V5z"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                <path
                  d="M15.54 8.46a5 5 0 0 1 0 7.07"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                <path
                  d="M19.07 4.93a10 10 0 0 1 0 14.14"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
              Czytaj
            </button>
            <button
              type="button"
              className="reader-bar__tool"
              onClick={openStudy}
              title="Słownik — zapisane słówka"
            >
              <svg
                className="reader-bar__pill-icon"
                viewBox="0 0 24 24"
                fill="none"
                aria-hidden="true"
              >
                <path
                  d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                <path
                  d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
              Słownik
              {studyDeck.length > 0 && (
                <span className="reader-bar__study-count">{studyDeck.length}</span>
              )}
            </button>
          </div>

          <span className="reader-bar__format">{book.format.toUpperCase()}</span>
        </div>

        <button
          type="button"
          className="reader-bar__toggle"
          onClick={toggleReadingMode}
          aria-expanded={!focusMode}
          aria-label={focusMode ? 'Pokaż panel' : 'Zwiń panel'}
          title={focusMode ? 'Pokaż panel' : 'Zwiń panel'}
        >
          <svg
            className="reader-bar__toggle-chevron"
            viewBox="0 0 24 24"
            aria-hidden="true"
          >
            <path
              fill="none"
              stroke="currentColor"
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M15 5 8 12l7 7"
            />
          </svg>
        </button>
      </aside>

      <div className="reader-body" ref={bodyRef}>
        <ZoomPane enabled={focusMode && !studyOpen} onScaleChange={setZoomScale}>
          <div className="reader-main">
            {book.format === 'epub' && (
              <EpubReader
                ref={navRef}
                url={book.url}
                theme={theme}
                focusMode={focusMode}
                typography={epubTypography}
                swipeEnabled={swipeEnabled && !studyOpen}
                chromeSwipeEnabled={isMobile && !studyOpen}
                chromeVisible={chromeVisible}
                onChromeShow={showChrome}
                onChromeHide={hideChrome}
                initialCfi={book.initialCfi}
                keepHighlight={keepHighlight}
                onLookup={(term, context, anchor, occurrence) => {
                  void lookup(term, context, anchor, { occurrence })
                }}
                onSentenceLookup={lookupSentence}
                onNavLabel={setNavLabel}
                onProgress={cloudSync ? handleEpubProgress : undefined}
                onNavState={handleNavState}
                onNavigate={clearAllLookups}
              />
            )}
            {book.format === 'pdf' && (
              <PdfReader
                ref={navRef}
                url={book.url}
                focusMode={focusMode}
                swipeEnabled={swipeEnabled && !studyOpen}
                chromeSwipeEnabled={isMobile && !studyOpen}
                chromeVisible={chromeVisible}
                onChromeShow={showChrome}
                onChromeHide={hideChrome}
                initialPage={book.initialPage ?? 1}
                keepHighlight={keepHighlight}
                onLookup={(term, context, anchor, occurrence) => {
                  void lookup(term, context, anchor, { occurrence })
                }}
                onSentenceLookup={lookupSentence}
                onNavLabel={setNavLabel}
                onPageChange={cloudSync ? handlePdfPageChange : undefined}
                onNavState={handleNavState}
                onNavigate={clearAllLookups}
              />
            )}
            {book.format === 'txt' && (
              <TxtReader
                ref={navRef}
                file={book.file}
                focusMode={focusMode}
                keepHighlight={keepHighlight}
                onLookup={(term, context, anchor, occurrence) => {
                  void lookup(term, context, anchor, { occurrence })
                }}
                onSentenceLookup={lookupSentence}
                onNavLabel={setNavLabel}
                onProgress={cloudSync ? handleTxtProgress : undefined}
                onNavState={handleNavState}
                onNavigate={clearAllLookups}
              />
            )}
          </div>
        </ZoomPane>
      </div>

      {!studyOpen && (
        <ReaderDock
          expanded={chromeVisible}
          onToggle={hideChrome}
          nav={navState}
          onPrev={handleDockPrev}
          onNext={handleDockNext}
          onSeekPercent={handleSeekPercent}
          autoSpeak={autoSpeak}
          onToggleAutoSpeak={toggleAutoSpeak}
        />
      )}

      {!studyOpen && translation.status !== 'idle' && (
        <TranslationPanel
          state={translation}
          onClose={clearTranslation}
          isSaved={currentSaved}
          onAddToStudy={addToStudy}
        />
      )}

      {sentencePopup && (
        <SentencePopup
          state={sentencePopup}
          onClose={clearSentencePopup}
          onWordClick={lookupWordFromSentence}
        />
      )}

      {studyOpen && (
        <Flashcards
          cards={studyDeck}
          onChange={updateStudyDeck}
          onClose={() => setStudyOpen(false)}
        />
      )}
    </div>
  )
}
