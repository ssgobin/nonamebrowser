import type { Event, WebContents } from 'electron'
import { faviconSize } from '../../shared/tab-state'
import { parseExternalNavigationUrl } from '../security/external-content'

const maxCandidates = 8
const maxCandidateLength = 2048
const faviconWorld = 1001

// Executada no frame da página, com a origem e as políticas de rede do próprio documento.
const renderFavicon = String.raw`async (origin, urls, size) => {
  if (location.origin !== origin) return undefined
  const links = document.head?.querySelectorAll('link[rel~="icon" i]')
  const candidate = links && Array.from(links).findLast(({ href }) => urls.includes(href))
  if (!candidate) return links?.length ? undefined : null

  const maxBytes = 128 * 1024
  const request = new AbortController()
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(3000)])
  const url = candidate.href
  try {
    const response = await fetch(url, {
      mode: 'same-origin',
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      signal
    })
    const mime = response.headers.get('Content-Type')?.split(';', 1)[0].trim().toLowerCase()
    const signatures = new Map([
      ['image/png', [137, 80, 78, 71, 13, 10, 26, 10]],
      ['image/x-icon', [0, 0, 1, 0]],
      ['image/vnd.microsoft.icon', [0, 0, 1, 0]],
      ['image/webp', [82, 73, 70, 70]],
      ['image/jpeg', [255, 216, 255]],
      ['image/gif', [71, 73, 70, 56]]
    ])
    const signature = signatures.get(mime)
    if (
      !response.ok ||
      !response.body ||
      !signature ||
      Number(response.headers.get('Content-Length')) > maxBytes
    ) return null

    const reader = response.body.getReader()
    const bytes = new Uint8Array(maxBytes)
    let length = 0
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (length + value.length > bytes.length) return null
      bytes.set(value, length)
      length += value.length
    }
    if (length < signature.length || signature.some((value, index) => bytes[index] !== value)) {
      return null
    }
    if (mime === 'image/webp' && (length < 12 || String.fromCharCode(...bytes.subarray(8, 12)) !== 'WEBP')) {
      return null
    }

    const bitmap = await createImageBitmap(new Blob([bytes.subarray(0, length)], { type: mime }), {
      resizeWidth: size,
      resizeHeight: size
    })
    try {
      if (!candidate.isConnected || !candidate.matches('head link[rel~="icon" i]') || candidate.href !== url) {
        return undefined
      }
      const context = new OffscreenCanvas(size, size).getContext('2d')
      if (!context) return null
      context.drawImage(bitmap, 0, 0)
      return btoa(String.fromCharCode(...context.getImageData(0, 0, size, size).data))
    } finally {
      bitmap.close()
    }
  } catch {
    return null
  } finally {
    request.abort()
  }
}`

type FaviconDocument = { origin: string; pending?: string[]; running: boolean; reported: boolean }

export function trackPageFavicon(
  contents: WebContents,
  // eslint-disable-next-line no-unused-vars -- Publica os pixels validados da view atual.
  publish: (favicon: string | null) => void
) {
  let document: FaviconDocument | undefined
  let lastReportedUrls: string[] = []
  let current: string | null = null

  function update(next: string | null): void {
    if (next === current) return
    current = next
    publish(next)
  }

  async function drain(owner: FaviconDocument): Promise<void> {
    owner.running = true
    try {
      while (document === owner && owner.pending) {
        const urls = owner.pending
        owner.pending = undefined
        let pixels: unknown = null
        if (urls.length) {
          const code = `(${renderFavicon})(${JSON.stringify(owner.origin)}, ${JSON.stringify(urls)}, ${faviconSize})`
          try {
            pixels = await contents.executeJavaScriptInIsolatedWorld(faviconWorld, [{ code }])
          } catch {
            // O frame pode ter sido descartado durante a navegação.
          }
        }
        if (document !== owner || owner.pending || pixels === undefined) continue

        const pixelBytes = faviconSize * faviconSize * 4
        update(
          typeof pixels === 'string' &&
            pixels.length === Math.ceil(pixelBytes / 3) * 4 &&
            /^[A-Za-z0-9+/]+==$/.test(pixels)
            ? pixels
            : null
        )
      }
    } finally {
      owner.running = false
    }
  }

  function queue(): void {
    const owner = document
    if (!owner || contents.isDestroyed() || contents.isCrashed()) return
    owner.pending = lastReportedUrls.flatMap((value) => {
      const candidate = parseExternalNavigationUrl(value)
      return candidate?.origin === owner.origin ? [candidate.href] : []
    })
    if (!owner.running) void drain(owner)
  }

  function onFavicon(_event: Event, urls: string[]): void {
    lastReportedUrls = urls
      .slice(0, maxCandidates)
      .filter((value) => value.length <= maxCandidateLength)
    if (document) document.reported = true
    queue()
  }

  function onDomReady(): void {
    // Electron pode omitir o evento quando dois documentos declaram a mesma URL.
    if (document && !document.reported && lastReportedUrls.length) queue()
  }

  contents.on('dom-ready', onDomReady)
  contents.on('page-favicon-updated', onFavicon)
  return {
    setDocument(url: URL | null) {
      document = url ? { origin: url.origin, running: false, reported: false } : undefined
      update(null)
    },
    dispose() {
      document = undefined
      lastReportedUrls = []
      contents.off('dom-ready', onDomReady)
      contents.off('page-favicon-updated', onFavicon)
    }
  }
}
