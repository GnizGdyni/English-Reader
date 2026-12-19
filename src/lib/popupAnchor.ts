import type { LookupAnchor } from '../types'

/** Reading surface used to clamp popups (PDF page / EPUB host / TXT article). */
export function getReaderSurfaceRect(): DOMRect | null {
  const el =
    document.querySelector('.pdf-page') ??
    document.querySelector('.epub-host') ??
    document.querySelector('.txt-article')
  return el?.getBoundingClientRect() ?? null
}

/** Anchor near the top of the reading surface (word gloss above sentence popup). */
export function topLookupAnchor(): LookupAnchor {
  const page = getReaderSurfaceRect()
  const pad = 10
  if (page) {
    const width = Math.min(320, Math.max(200, page.width - pad * 2))
    return {
      top: page.top + pad,
      left: page.left + (page.width - width) / 2,
      width,
      height: 1,
    }
  }
  const vw = window.innerWidth
  const width = Math.min(320, vw - pad * 2)
  return {
    top: pad + (window.visualViewport?.offsetTop ?? 0),
    left: (vw - width) / 2,
    width,
    height: 1,
  }
}

/** Map a rect from an iframe document into the top-window viewport. */
export function viewportRectFromDoc(
  doc: Document,
  rect: { top: number; left: number; width: number; height: number },
): LookupAnchor {
  const win = doc.defaultView
  let top = rect.top
  let left = rect.left

  const frame = win?.frameElement as HTMLElement | null
  if (frame) {
    const fr = frame.getBoundingClientRect()
    top += fr.top
    left += fr.left
  } else {
    const iframes = document.querySelectorAll('iframe')
    for (const iframe of iframes) {
      try {
        if (iframe.contentDocument === doc) {
          const fr = iframe.getBoundingClientRect()
          top += fr.top
          left += fr.left
          break
        }
      } catch {
        /* cross-origin */
      }
    }
  }

  return {
    top,
    left,
    width: rect.width,
    height: rect.height,
  }
}
