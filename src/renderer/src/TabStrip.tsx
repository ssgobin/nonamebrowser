import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent
} from 'react'
import type { NoxApi } from '../../shared/ipc'
import type { TabId } from '../../shared/navigation-state'
import { faviconSize, maxTabLabelLength, type TabRegistrySnapshot } from '../../shared/tab-state'

type TabStripApi = Pick<
  NoxApi,
  | 'createTab'
  | 'activateTab'
  | 'closeTab'
  | 'moveTab'
  | 'openTabContextMenu'
  | 'getTabRegistry'
  | 'onTabRegistryChanged'
>

type TabAction = ReturnType<
  TabStripApi['createTab' | 'activateTab' | 'closeTab' | 'moveTab' | 'openTabContextMenu']
>
type TabDrag = { tabId: TabId; index: number; orderVersion: number }
type DropHint = { boundary: number; orderVersion: number }

const tabDragType = 'application/x-nox-tab'

function insertionBoundary(list: HTMLUListElement, x: number): number {
  for (let index = 0; index < list.children.length; index += 1) {
    const { left, width } = list.children[index].getBoundingClientRect()
    if (x < left + width / 2) return index
  }
  return list.children.length
}

function TabIcon({ pixels }: { pixels: string | null }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => {
    if (!pixels) return
    const context = canvas.current?.getContext('2d')
    if (!context) return
    const rgba = Uint8ClampedArray.from(atob(pixels), (byte) => byte.charCodeAt(0))
    context.putImageData(new ImageData(rgba, faviconSize), 0, 0)
  }, [pixels])

  return pixels ? (
    <canvas
      ref={canvas}
      className="tab-icon"
      width={faviconSize}
      height={faviconSize}
      aria-hidden="true"
    />
  ) : (
    <span className="tab-icon tab-icon-fallback" aria-hidden="true" />
  )
}

export function TabStrip({ api, activeTabId }: { api?: TabStripApi; activeTabId?: TabId }) {
  const [registry, setRegistry] = useState<TabRegistrySnapshot | null>(null)
  const [error, setError] = useState<string>()
  const [hint, setHint] = useState<DropHint>()
  const [moveStatus, setMoveStatus] = useState('')
  const drag = useRef<TabDrag>(null)
  const keyboardFocus = useRef<{ button: HTMLButtonElement; orderVersion: number }>(null)
  const activeItem = useRef<HTMLLIElement>(null)
  const latestAction = useRef(0)
  const orderVersion = registry?.orderVersion
  const pinnedCount = registry?.tabs.filter((tab) => tab.pinned).length ?? 0
  const dropBoundary = hint?.orderVersion === orderVersion ? hint?.boundary : undefined

  useEffect(() => {
    if (!api) return

    let subscribed = true
    function receive(snapshot: TabRegistrySnapshot): void {
      if (subscribed) {
        setRegistry((previous) =>
          !previous || snapshot.revision > previous.revision ? snapshot : previous
        )
      }
    }

    const unsubscribe = api.onTabRegistryChanged(receive)
    void api.getTabRegistry().then((response) => {
      if (response.ok) receive(response.value)
    })
    return () => {
      subscribed = false
      unsubscribe()
    }
  }, [api])

  useLayoutEffect(() => {
    activeItem.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }, [activeTabId])

  useLayoutEffect(() => {
    const focus = keyboardFocus.current
    if (!focus || focus.orderVersion === orderVersion) return

    keyboardFocus.current = null
    if (focus.button.isConnected && document.activeElement === document.body) {
      focus.button.focus()
    }
  }, [orderVersion])

  async function runTabAction(request: () => TabAction | undefined) {
    const action = ++latestAction.current
    setError(undefined)
    const response = await request()
    if (action === latestAction.current && response && !response.ok) {
      setError(response.error.message)
    }
    return response
  }

  function endDrag(): void {
    drag.current = null
    setHint(undefined)
  }

  function startDrag(event: DragEvent<HTMLButtonElement>, tabId: TabId, index: number): void {
    if (orderVersion === undefined || !registry || registry.tabs.length < 2) {
      event.preventDefault()
      return
    }
    drag.current = { tabId, index, orderVersion }
    setHint(undefined)
    // Só um gesto iniciado nesta lista fornece o ID e a versão usados pela operação.
    event.dataTransfer.setData(tabDragType, 'move')
    event.dataTransfer.effectAllowed = 'move'
  }

  function dragDestination(event: DragEvent<HTMLUListElement>) {
    const source = drag.current
    if (
      !source ||
      !registry ||
      source.orderVersion !== orderVersion ||
      !event.dataTransfer.types.includes(tabDragType)
    )
      return undefined

    const boundary = insertionBoundary(event.currentTarget, event.clientX)
    const index = boundary > source.index ? boundary - 1 : boundary
    if (registry.tabs[index]?.pinned !== registry.tabs[source.index].pinned) return undefined

    event.preventDefault()
    return { source, boundary, index }
  }

  function previewDrop(event: DragEvent<HTMLUListElement>): void {
    const list = event.currentTarget
    if (
      drag.current &&
      drag.current.orderVersion === orderVersion &&
      list.scrollWidth > list.clientWidth
    ) {
      const { left, right } = list.getBoundingClientRect()
      if (event.clientX < left + 16) list.scrollLeft -= 16
      if (event.clientX > right - 16) list.scrollLeft += 16
    }
    const destination = dragDestination(event)
    if (!destination) {
      setHint(undefined)
      return
    }

    event.dataTransfer.dropEffect = 'move'
    const { source, boundary, index } = destination
    const next =
      source.index === index ? undefined : { boundary, orderVersion: source.orderVersion }
    setHint((previous) =>
      previous?.boundary === next?.boundary && previous?.orderVersion === next?.orderVersion
        ? previous
        : next
    )
  }

  function dropTab(event: DragEvent<HTMLUListElement>): void {
    const destination = dragDestination(event)
    endDrag()
    if (!destination || destination.index === destination.source.index) return

    const { source, index } = destination
    void runTabAction(() => api?.moveTab(source.tabId, index, source.orderVersion))
  }

  async function moveFocusedTab(
    event: KeyboardEvent<HTMLButtonElement>,
    tabId: TabId,
    index: number
  ): Promise<void> {
    if (
      !event.ctrlKey ||
      !event.shiftKey ||
      event.altKey ||
      event.metaKey ||
      (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')
    )
      return

    event.preventDefault()
    const target = index + (event.key === 'ArrowLeft' ? -1 : 1)
    if (!registry || event.repeat || registry.tabs[target]?.pinned !== registry.tabs[index].pinned)
      return

    const focus = { button: event.currentTarget, orderVersion: registry.orderVersion }
    keyboardFocus.current = focus
    const result = await runTabAction(() => api?.moveTab(tabId, target, focus.orderVersion))
    if (result?.ok && result.value) {
      setMoveStatus(`Aba movida para a posição ${target + 1}.`)
    } else if (keyboardFocus.current === focus) {
      keyboardFocus.current = null
    }
  }

  return (
    <div className="tab-strip">
      <ul
        aria-label="Abas abertas"
        onDragOver={previewDrop}
        onDragLeave={(event) => {
          if (
            !(event.relatedTarget instanceof Node) ||
            !event.currentTarget.contains(event.relatedTarget)
          ) {
            setHint(undefined)
          }
        }}
        onDrop={dropTab}
      >
        {registry?.tabs.map(({ tabId, navigation, favicon, pinned }, index, ordered) => {
          const current = tabId === activeTabId
          const groupSize = pinned ? pinnedCount : ordered.length - pinnedCount
          const title =
            navigation.title ?? navigation.url?.slice(0, maxTabLabelLength) ?? 'Nova aba'
          return (
            <li
              key={tabId}
              ref={current ? activeItem : undefined}
              data-pinned={pinned}
              data-drop-side={
                dropBoundary === index
                  ? 'before'
                  : dropBoundary === ordered.length && index === ordered.length - 1
                    ? 'after'
                    : undefined
              }
              onMouseDown={(event) => {
                if (event.button === 1) event.preventDefault()
              }}
              onAuxClick={(event) => {
                if (event.button !== 1) return
                event.preventDefault()
                if (!pinned) void runTabAction(() => api?.closeTab(tabId))
              }}
              onContextMenu={(event) => {
                event.preventDefault()
                void runTabAction(() => api?.openTabContextMenu(tabId))
              }}
            >
              <button
                type="button"
                className="activate-tab"
                draggable={groupSize > 1}
                aria-current={current || undefined}
                aria-label={`Ativar aba${pinned ? ' fixada' : ''}: ${title}`}
                aria-haspopup="menu"
                aria-keyshortcuts={
                  groupSize > 1
                    ? 'Control+Shift+ArrowLeft Control+Shift+ArrowRight Shift+F10'
                    : 'Shift+F10'
                }
                title={title}
                onClick={() => void runTabAction(() => api?.activateTab(tabId))}
                onDragStart={(event) => startDrag(event, tabId, index)}
                onDragEnd={endDrag}
                onKeyDown={(event) => void moveFocusedTab(event, tabId, index)}
              >
                <TabIcon pixels={favicon} />
                <span className="tab-label">{title}</span>
              </button>
              {!pinned && (
                <button
                  type="button"
                  className="close-tab"
                  aria-label={`Fechar aba: ${title}`}
                  aria-keyshortcuts={current ? 'Control+W' : undefined}
                  title={current ? 'Fechar aba (Ctrl+W)' : 'Fechar aba'}
                  onClick={() => void runTabAction(() => api?.closeTab(tabId))}
                >
                  ×
                </button>
              )}
            </li>
          )
        })}
      </ul>
      <button
        type="button"
        aria-label="Nova aba"
        aria-keyshortcuts="Control+T"
        title="Nova aba (Ctrl+T)"
        disabled={!registry}
        onClick={() => void runTabAction(() => api?.createTab())}
      >
        +
      </button>
      {error && <p role="alert">{error}</p>}
      <span className="tab-move-status" role="status">
        {moveStatus}
      </span>
    </div>
  )
}
