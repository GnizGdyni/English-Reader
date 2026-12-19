import { useEffect, type RefObject } from 'react'
import { attachSwipe } from '../lib/swipeGesture'

type Options = {
  onShow: () => void
  onHide: () => void
  visible?: boolean
  enabled?: boolean
}

/**
 * Vertical chrome toggle — reference gesture (up/down).
 */
export function useChromeSwipe(
  targetRef: RefObject<HTMLElement | null>,
  { onShow, onHide, visible = true, enabled = true }: Options,
) {
  useEffect(() => {
    const el = targetRef.current
    if (!el || !enabled) return

    return attachSwipe(el, {
      axis: 'y',
      threshold: 48,
      axisRatio: 1.2,
      shouldIgnore: (e) => {
        const t = e.target
        return (
          t instanceof Element &&
          Boolean(
            t.closest('.reader-top') ||
              t.closest('.reader-dock') ||
              t.closest('.word-popup') ||
              t.closest('.sentence-popup') ||
              t.closest('.translation-panel'),
          )
        )
      },
      onSwipe: () => {
        const sel = window.getSelection()?.toString().trim()
        if (sel) return
        if (visible) onHide()
        else onShow()
      },
    })
  }, [targetRef, onShow, onHide, visible, enabled])
}
