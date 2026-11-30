import type { Event, WebContents } from 'electron'
import { logDiagnostic } from '../diagnostics'
import type { ConfirmPageExit } from './voluntary-close'

const auditedElectronVersion = '45.5.0'
const beforeUnloadResult = '-before-unload-fired'

async function checkBeforeUnload(contents: WebContents): Promise<'clear' | 'confirm' | 'failed'> {
  const transport = contents.debugger
  if (process.versions.electron !== auditedElectronVersion || transport.isAttached())
    return 'failed'
  // O evento interno não aparece nas sobrecargas públicas de WebContents.
  const nativeEvents: NodeJS.EventEmitter = contents

  const result = Promise.withResolvers<'clear' | 'confirm' | 'failed'>()
  let attached = false
  let vetoed = false
  function onPageVeto(): void {
    vetoed = true
  }
  function onBeforeUnload(event: Event, proceed: unknown): void {
    // O Chromium ainda está no callback de beforeunload. Veta a destruição em todos os casos.
    event.preventDefault()
    result.resolve(vetoed ? 'confirm' : proceed === true ? 'clear' : 'failed')
  }
  function onDestroyed(): void {
    result.resolve('failed')
  }

  contents.on('will-prevent-unload', onPageVeto)
  nativeEvents.on(beforeUnloadResult, onBeforeUnload)
  contents.once('destroyed', onDestroyed)
  try {
    transport.attach('1.3')
    attached = true
    // Page.close sempre passa pelo callback, inclusive sem handlers na página. WebContents.close
    // pode ir direto para a destruição. O veto fica instalado até a resposta nativa ou destruição.
    await transport.sendCommand('Page.close')
    return await result.promise
  } catch {
    return 'failed'
  } finally {
    result.resolve('failed')
    contents.off('will-prevent-unload', onPageVeto)
    nativeEvents.off(beforeUnloadResult, onBeforeUnload)
    contents.off('destroyed', onDestroyed)
    if (attached && transport.isAttached()) transport.detach()
  }
}

export type WindowCloseCheck = {
  // eslint-disable-next-line no-unused-vars -- Assinatura da confirmação da saída da janela.
  approve(confirm: ConfirmPageExit): Promise<boolean>
  dispose(): void
}

export function prepareWindowClose(
  contents: WebContents,
  attempt: AbortController
): WindowCloseCheck {
  const { signal } = attempt
  const invalidate = () => attempt.abort()
  function onNavigation({
    isMainFrame,
    isSameDocument
  }: Event<Electron.WebContentsDidStartNavigationEventParams>): void {
    if (isMainFrame && !isSameDocument) invalidate()
  }

  contents.on('did-start-navigation', onNavigation)
  contents.once('render-process-gone', invalidate)
  contents.once('destroyed', invalidate)
  return {
    async approve(confirm) {
      if (signal.aborted || contents.isDestroyed()) return false
      if (contents.isCrashed()) return true

      const result = await checkBeforeUnload(contents)
      if (signal.aborted) return false
      if (result === 'clear') return true
      if (result === 'failed') {
        logDiagnostic('windowCloseCheckFailed')
        return false
      }

      const canceled = Promise.withResolvers<boolean>()
      const onAbort = () => canceled.resolve(false)
      signal.addEventListener('abort', onAbort, { once: true })
      try {
        return (await Promise.race([confirm(signal), canceled.promise])) && !signal.aborted
      } catch {
        return false
      } finally {
        signal.removeEventListener('abort', onAbort)
      }
    },
    dispose() {
      contents.off('did-start-navigation', onNavigation)
      contents.off('render-process-gone', invalidate)
      contents.off('destroyed', invalidate)
    }
  }
}
