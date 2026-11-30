import type { HandlerDetails, WebContents } from 'electron'
import { parseExternalNavigationUrl } from './external-content'

const gestureWorld = 1002
const maxDestinationLength = 8192
const minimumOpenIntervalMs = 350

export type ExternalTabRequest = Readonly<{ url: string; background: boolean }>

// O mundo isolado observa o DOM sem expor uma ponte ao site.
const installGestureObserver = String.raw`((maximumLength) => {
  if (globalThis.consumeNoxLinkGesture) return true
  let recent
  function observe(event) {
    if (!event.isTrusted) return
    recent = undefined
    if (event.defaultPrevented || event.altKey || event.metaKey || event.shiftKey) return

    const anchor = event.composedPath().find((node) => node instanceof HTMLAnchorElement)
    if (!anchor?.hasAttribute('href') || anchor.hasAttribute('download')) return

    const background = event.type === 'auxclick' && event.button === 1 ||
      event.type === 'click' && event.button === 0 && event.ctrlKey
    const foreground = event.type === 'click' && event.button === 0 && !event.ctrlKey &&
      anchor.target.toLowerCase() === '_blank'
    const url = anchor.href
    if ((background || foreground) && url.length <= maximumLength) {
      recent = { url, background, anchor, event, recorded: performance.now() }
    }
  }
  document.addEventListener('click', observe, true)
  document.addEventListener('auxclick', observe, true)
  globalThis.consumeNoxLinkGesture = (url, background) => {
    if (!recent || recent.event.defaultPrevented || performance.now() - recent.recorded > 1000 ||
        recent.url !== url || recent.background !== background || !recent.anchor.isConnected ||
        recent.anchor.href !== url || recent.anchor.hasAttribute('download') ||
        (!background && recent.anchor.target.toLowerCase() !== '_blank')) return false
    recent = undefined
    return true
  }
  return true
})(${maxDestinationLength})`

export function validateExternalTabRequest(details: HandlerDetails): ExternalTabRequest | null {
  if (
    details.url.length > maxDestinationLength ||
    details.features ||
    details.postBody ||
    (details.frameName && details.frameName.toLowerCase() !== '_blank') ||
    (details.disposition !== 'foreground-tab' && details.disposition !== 'background-tab')
  )
    return null

  const url = parseExternalNavigationUrl(details.url)
  if (!url || url.href.length > maxDestinationLength) return null
  return { url: url.href, background: details.disposition === 'background-tab' }
}

export function observeExternalTabRequests(
  contents: WebContents,
  isAvailable: () => boolean,
  // eslint-disable-next-line no-unused-vars -- Destino validado entregue ao proprietário da view.
  accept: (request: ExternalTabRequest) => void
) {
  let document: { ready: boolean } | undefined
  let checking = false
  let lastAccepted = -Infinity

  function invalidateDocument(): void {
    document = undefined
  }

  async function prepareDocument(): Promise<void> {
    if (!isAvailable() || !parseExternalNavigationUrl(contents.getURL())) return
    const current = { ready: false }
    document = current
    try {
      current.ready =
        (await contents.executeJavaScriptInIsolatedWorld(gestureWorld, [
          { code: installGestureObserver }
        ])) === true
    } catch {
      // A navegação pode ter descartado o documento antes da instalação.
    }
  }

  async function checkGesture(
    current: { ready: boolean },
    request: ExternalTabRequest
  ): Promise<void> {
    checking = true
    try {
      const code = `globalThis.consumeNoxLinkGesture?.(${JSON.stringify(request.url)}, ${request.background})`
      const confirmed: unknown = await contents.executeJavaScriptInIsolatedWorld(gestureWorld, [
        { code }
      ])
      if (document !== current || confirmed !== true || !isAvailable()) return
      lastAccepted = performance.now()
      accept(request)
    } catch {
      // Sem confirmação do documento atual, a abertura permanece negada.
    } finally {
      checking = false
    }
  }

  contents.on('did-navigate', invalidateDocument)
  contents.on('render-process-gone', invalidateDocument)
  contents.on('dom-ready', prepareDocument)
  return {
    request(details: HandlerDetails): void {
      const current = document
      if (
        !current?.ready ||
        checking ||
        !isAvailable() ||
        performance.now() - lastAccepted < minimumOpenIntervalMs
      )
        return

      const request = validateExternalTabRequest(details)
      if (request) void checkGesture(current, request)
    },
    dispose(): void {
      invalidateDocument()
      contents.off('did-navigate', invalidateDocument)
      contents.off('render-process-gone', invalidateDocument)
      contents.off('dom-ready', prepareDocument)
    }
  }
}
