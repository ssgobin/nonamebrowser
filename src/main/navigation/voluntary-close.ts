import type { Event, WebContents } from 'electron'

// eslint-disable-next-line no-unused-vars -- Assinatura do diálogo confiável da janela.
export type ConfirmPageExit = (signal: AbortSignal) => Promise<boolean>

export function createVoluntaryClose(contents: WebContents, isAvailable: () => boolean) {
  let pending:
    | {
        result: Promise<boolean>
        allowsDestruction(): boolean
        // eslint-disable-next-line no-unused-vars -- Assinatura do encerramento da tentativa.
        finish(closed: boolean): void
      }
    | undefined

  function request(confirm: ConfirmPageExit): Promise<boolean> {
    if (!isAvailable()) return Promise.resolve(false)
    if (pending) return pending.result

    const result = Promise.withResolvers<boolean>()
    const dialog = new AbortController()
    let phase: 'checking' | 'confirming' | 'approved' = 'checking'
    let approvedDocument: (() => boolean) | undefined

    const attempt = {
      result: result.promise,
      allowsDestruction: () => phase !== 'confirming',
      finish(closed: boolean) {
        if (pending !== attempt) return
        pending = undefined
        contents.off('will-prevent-unload', onPreventUnload)
        contents.off('did-start-navigation', onNavigation)
        dialog.abort()
        result.resolve(closed)
      }
    }

    function tryClose(): void {
      try {
        contents.close({ waitForBeforeUnload: true })
      } catch {
        if (pending === attempt) attempt.finish(false)
      }
    }

    function onPreventUnload(event: Event): void {
      if (pending !== attempt) return
      if (phase === 'approved') {
        if (approvedDocument?.()) event.preventDefault()
        else attempt.finish(false)
        return
      }
      if (phase === 'confirming') return

      // Deixa o Chromium cancelar esta saída. A confirmação autoriza só o documento atual.
      phase = 'confirming'
      const frame = contents.mainFrame
      const url = frame.url
      approvedDocument = () =>
        isAvailable() &&
        !contents.isCrashed() &&
        !frame.isDestroyed() &&
        !frame.detached &&
        contents.mainFrame === frame &&
        frame.url === url
      void confirm(dialog.signal)
        .then((leave) => {
          if (pending !== attempt) return
          if (!leave || !approvedDocument?.()) {
            attempt.finish(false)
            return
          }
          phase = 'approved'
          tryClose()
        })
        .catch(() => {
          if (pending === attempt) attempt.finish(false)
        })
    }

    function onNavigation({
      isMainFrame,
      isSameDocument
    }: Event<Electron.WebContentsDidStartNavigationEventParams>): void {
      if (isMainFrame && !isSameDocument && pending === attempt) attempt.finish(false)
    }

    pending = attempt
    contents.on('will-prevent-unload', onPreventUnload)
    contents.on('did-start-navigation', onNavigation)
    tryClose()
    return result.promise
  }

  return {
    request,
    cancel() {
      pending?.finish(false)
    },
    destroyed(contained: boolean): boolean {
      const voluntary = !contained && pending?.allowsDestruction() === true
      pending?.finish(voluntary)
      return voluntary
    }
  }
}
