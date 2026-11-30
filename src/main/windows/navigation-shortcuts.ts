import type { Event, Input } from 'electron'

type ShortcutTarget = {
  goBack(): boolean
  goForward(): boolean
  reload(): boolean
  reloadIgnoringCache(): boolean
}

type ShortcutInput = Pick<
  Input,
  'type' | 'key' | 'meta' | 'alt' | 'control' | 'shift' | 'isAutoRepeat'
>

export type TabShortcut = 'next' | 'previous' | number

export function routeNavigationShortcut(
  event: Pick<Event, 'preventDefault'>,
  input: ShortcutInput,
  active: ShortcutTarget | null,
  focusAddressBar: () => void,
  source?: ShortcutTarget,
  createTab?: () => void,
  // eslint-disable-next-line no-unused-vars -- Posição ou direção resolvida na janela atual.
  switchTab?: (shortcut: TabShortcut) => void,
  closeTab?: () => void,
  reopenClosedTab?: () => void
): void {
  if (input.type !== 'keyDown' || input.meta || (source && source !== active)) return

  const key = input.key.toLowerCase()
  if (switchTab && input.control && !input.alt) {
    if (key === 'tab' || (!input.shift && /^[1-9]$/.test(key))) {
      event.preventDefault()
      if (!input.isAutoRepeat) {
        switchTab(key === 'tab' ? (input.shift ? 'previous' : 'next') : Number(key))
      }
      return
    }
  }
  if (!input.alt && ((input.control && key === 'r') || (!input.shift && key === 'f5'))) {
    event.preventDefault()
    if (input.isAutoRepeat) return

    const ignoreCache = key === 'r' ? input.shift : input.control
    if (ignoreCache) active?.reloadIgnoringCache()
    else active?.reload()
    return
  }

  if (input.control && input.shift && !input.alt && key === 't' && reopenClosedTab) {
    event.preventDefault()
    if (!input.isAutoRepeat) reopenClosedTab()
    return
  }
  if (input.shift) return
  if (input.control && !input.alt && key === 't' && createTab) {
    event.preventDefault()
    if (!input.isAutoRepeat) createTab()
    return
  }
  if (input.control && !input.alt && key === 'w' && closeTab) {
    event.preventDefault()
    if (!input.isAutoRepeat) closeTab()
    return
  }
  if (input.control && !input.alt && key === 'l') {
    event.preventDefault()
    focusAddressBar()
  }
  if (input.alt && !input.control) {
    if (key === 'arrowleft') {
      event.preventDefault()
      active?.goBack()
    } else if (key === 'arrowright') {
      event.preventDefault()
      active?.goForward()
    }
  }
}
