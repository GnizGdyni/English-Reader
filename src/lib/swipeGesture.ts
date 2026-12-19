/**
 * Simple swipe — same detector for pages (←→) and chrome (↑↓).
 *
 * Key rule: pick the DOMINANT axis first, then test threshold.
 * (Checking X-then-Y made horizontal fail on slight diagonals while
 * vertical still often won — felt like "pages only work sometimes".)
 */

export type SwipeDirection = 'left' | 'right' | 'up' | 'down'
export type SwipeAxis = 'x' | 'y' | 'both'

export type SwipeGestureOptions = {
  axis?: SwipeAxis
  /** Min travel on the winning axis (px). */
  threshold?: number
  /** Winning axis must be at least this × the other. */
  axisRatio?: number
  onSwipe: (direction: SwipeDirection) => void
  shouldIgnore?: (event: PointerEvent) => boolean
}

type Track = {
  id: number
  x: number
  y: number
}

function decideDirection(
  dx: number,
  dy: number,
  axis: SwipeAxis,
  threshold: number,
  axisRatio: number,
): SwipeDirection | null {
  const absX = Math.abs(dx)
  const absY = Math.abs(dy)

  // Dominant axis wins — don't prefer X-check over Y-check
  const dominant: 'x' | 'y' = absX >= absY ? 'x' : 'y'

  if (axis === 'x' && dominant !== 'x') return null
  if (axis === 'y' && dominant !== 'y') return null
  if (axis !== 'both' && axis !== dominant) return null

  if (dominant === 'x') {
    if (absX < threshold) return null
    if (absX < absY * axisRatio) return null
    return dx < 0 ? 'left' : 'right'
  }

  if (absY < threshold) return null
  if (absY < absX * axisRatio) return null
  return dy < 0 ? 'up' : 'down'
}

/**
 * Attach a swipe listener to `el`. Returns cleanup.
 */
export function attachSwipe(
  el: EventTarget,
  {
    axis = 'both',
    threshold = 48,
    axisRatio = 1.2,
    onSwipe,
    shouldIgnore,
  }: SwipeGestureOptions,
): () => void {
  let track: Track | null = null

  const finish = (e: PointerEvent, fromCancel: boolean) => {
    if (!track || e.pointerId !== track.id) return
    const start = track
    track = null

    const dx = e.clientX - start.x
    const dy = e.clientY - start.y

    // On cancel, require a clearer gesture (browsers cancel mid-swipe often)
    const th = fromCancel ? threshold * 1.15 : threshold
    const dir = decideDirection(dx, dy, axis, th, axisRatio)
    if (dir) onSwipe(dir)
  }

  const onDown = (e: PointerEvent) => {
    if (e.pointerType !== 'touch' && e.pointerType !== 'pen') return
    if (e.isPrimary === false) return
    if (shouldIgnore?.(e)) return
    track = { id: e.pointerId, x: e.clientX, y: e.clientY }
  }

  const onUp = (e: PointerEvent) => finish(e, false)

  const onCancel = (e: PointerEvent) => finish(e, true)

  el.addEventListener('pointerdown', onDown as EventListener)
  el.addEventListener('pointerup', onUp as EventListener)
  el.addEventListener('pointercancel', onCancel as EventListener)

  return () => {
    el.removeEventListener('pointerdown', onDown as EventListener)
    el.removeEventListener('pointerup', onUp as EventListener)
    el.removeEventListener('pointercancel', onCancel as EventListener)
    track = null
  }
}
