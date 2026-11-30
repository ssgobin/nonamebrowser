import { useEffect, useRef, useState } from 'react'
import { interfaceReadyConfirmation } from '../../shared/interface-readiness'
import { ipcFailure } from '../../shared/ipc'
import {
  initialNavigationState,
  mergeNavigationSnapshot,
  navigationCommandTarget,
  type ActiveNavigationSnapshot
} from '../../shared/navigation-state'
import { AddressBar } from './AddressBar'
import { NavigationError } from './NavigationError'
import { TabStrip } from './TabStrip'

export function App() {
  const [version, setVersion] = useState<string>()
  const [snapshot, setSnapshot] = useState<ActiveNavigationSnapshot | null>(null)
  const [generation, setGeneration] = useState<string>()
  const confirmedGeneration = useRef<string | undefined>(undefined)
  const navigation = snapshot?.navigation ?? initialNavigationState
  const target = navigationCommandTarget(snapshot)
  const api = window.nox

  useEffect(() => {
    if (!api) return

    let active = true
    function receiveState(next: ActiveNavigationSnapshot): void {
      if (active) setSnapshot((previous) => mergeNavigationSnapshot(previous, next))
    }

    const unsubscribe = api.onNavigationStateChanged(receiveState)
    void api.getInterfaceState().then((response) => {
      if (!active || !response.ok) return
      receiveState(response.value.snapshot)
      setGeneration(response.value.generation)
    })
    void api.getAppVersion().then((response) => {
      if (active && response.ok) setVersion(response.value)
    })
    return () => {
      active = false
      unsubscribe()
    }
  }, [api])

  useEffect(() => {
    if (!api || !snapshot || !generation || confirmedGeneration.current === generation) return

    // Este efeito roda após o React aplicar o snapshot à interface.
    void api
      .confirmInterfaceReady(interfaceReadyConfirmation(generation, snapshot))
      .then((response) => {
        if (response.ok) confirmedGeneration.current = generation
      })
  }, [api, generation, snapshot])

  const loadingControlLabel = navigation.isLoading ? 'Interromper carregamento' : 'Recarregar'
  const restoreBrowsingView =
    api && snapshot?.viewId === null
      ? () => {
          const { tabId, viewId, selectionVersion } = snapshot
          void api.retry({ tabId, viewId, selectionVersion })
        }
      : undefined

  return (
    <main>
      <div className="app-heading">
        <h1>Nox Browser</h1>
        {version && <p className="app-version">Versão {version}</p>}
      </div>
      <TabStrip api={api} activeTabId={snapshot?.tabId} />
      <div className="navigation-row">
        <div className="navigation-controls">
          <button
            type="button"
            aria-label="Voltar"
            aria-keyshortcuts="Alt+ArrowLeft"
            title="Voltar (Alt+←)"
            disabled={!navigation.canGoBack}
            onClick={() => {
              if (target) void api?.goBack(target)
            }}
          >
            ←
          </button>
          <button
            type="button"
            aria-label="Avançar"
            aria-keyshortcuts="Alt+ArrowRight"
            title="Avançar (Alt+→)"
            disabled={!navigation.canGoForward}
            onClick={() => {
              if (target) void api?.goForward(target)
            }}
          >
            →
          </button>
          <button
            type="button"
            aria-label={loadingControlLabel}
            aria-keyshortcuts={navigation.isLoading ? undefined : 'Control+R F5'}
            title={navigation.isLoading ? loadingControlLabel : 'Recarregar (Ctrl+R ou F5)'}
            disabled={!navigation.isLoading && navigation.url === null}
            onClick={() => {
              if (target)
                void (navigation.isLoading ? api?.stopLoading(target) : api?.reload(target))
            }}
          >
            {navigation.isLoading ? '×' : '↻'}
          </button>
        </div>
        <AddressBar
          key={snapshot?.tabId}
          autoFocus={Boolean(snapshot && !navigation.url && !navigation.failure)}
          currentUrl={navigation.url ?? ''}
          selectionVersion={snapshot?.selectionVersion}
          submitAddress={
            api &&
            ((input) =>
              target
                ? api.submitAddress(input, target)
                : Promise.resolve(ipcFailure('NAVIGATION_UNAVAILABLE')))
          }
          onFocusAddressBar={api?.onFocusAddressBar}
        />
      </div>
      {navigation.isLoading && (
        <progress className="loading-indicator" aria-label="Carregando página" />
      )}
      {snapshot && !navigation.url && !navigation.failure && !navigation.isLoading && (
        <section className="new-tab-page">
          <h2>Nova aba</h2>
        </section>
      )}
      {navigation.failure && (
        <NavigationError
          failure={navigation.failure}
          isLoading={navigation.isLoading}
          canGoBack={navigation.canGoBack}
          onRestore={restoreBrowsingView}
          onRetry={() => {
            if (target) void api?.retry(target)
          }}
          onGoBack={() => {
            if (target) void api?.goBack(target)
          }}
        />
      )}
    </main>
  )
}
