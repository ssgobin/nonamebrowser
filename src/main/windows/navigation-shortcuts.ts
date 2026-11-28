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

export function routeNavigationShortcut(
  event: Pick<Event, 'preventDefault'>,
  input: ShortcutInput,
  active: ShortcutTarget | null,
  focusAddressBar: () => void,
  source?: ShortcutTarget
): void {
  if (input.type !== 'keyDown' || input.meta || (source && source !== active)) return

  const key = input.key.toLowerCase()
  if (!input.alt && ((input.control && key === 'r') || (!input.shift && key === 'f5'))) {
    event.preventDefault()
    if (input.isAutoRepeat) return

    const ignoreCache = key === 'r' ? input.shift : input.control
    if (ignoreCache) active?.reloadIgnoringCache()
    else active?.reload()
    return
  }

  if (input.shift) return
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
