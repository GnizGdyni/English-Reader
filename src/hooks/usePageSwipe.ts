import { useEffect, type RefObject } from 'react'
import { attachSwipe } from '../lib/swipeGesture'

type Options = {
  onPrev: () => void
  onNext: () => void
  enabled?: boolean
}

/**
 * Horizontal page swipe — same detector as chrome (vertical), axis = x.
 */
export function usePageSwipe(
  targetRef: RefObject<HTMLElement | null>,
  { onPrev, onNext, enabled = true }: Options,
) {
  useEffect(() => {
    const el = targetRef.current
    if (!el || !enabled) return

    return attachSwipe(el, {
      axis: 'x',
      threshold: 48,
      axisRatio: 1.2,
      onSwipe: (dir) => {
        const sel = window.getSelection()?.toString().trim()
        if (sel) return
        if (dir === 'left') onNext()
        else if (dir === 'right') onPrev()
      },
    })
  }, [targetRef, onPrev, onNext, enabled])
}
