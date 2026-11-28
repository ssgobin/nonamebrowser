import type { NavigationHistory, WebContents } from 'electron'
import {
  ipcFailure,
  type AddressSubmissionResponse,
  type NavigationResponse
} from '../../shared/ipc'
import { parseExternalNavigationUrl } from '../security/external-content'
import { interpretAddressInput } from './address-input'

type NavigationTarget = Pick<
  WebContents,
  'isLoading' | 'reload' | 'reloadIgnoringCache' | 'stop'
> & {
  history: Pick<NavigationHistory, 'canGoBack' | 'canGoForward' | 'goBack' | 'goForward'>
  isAvailable(): boolean
  currentUrl(): string
  // eslint-disable-next-line no-unused-vars -- Assinaturas das operações da view.
  load(url: string): Promise<void>
}

export class NavigationManager {
  readonly #target: NavigationTarget
  #pending: PromiseWithResolvers<NavigationResponse> | null = null
  #disposed = false

  constructor(target: NavigationTarget) {
    this.#target = target
  }

  get isLoading(): boolean {
    return this.#isAvailable() && this.#target.isLoading()
  }

  getHistoryAvailability() {
    const available = this.#isAvailable()
    return {
      canGoBack: available && this.#target.history.canGoBack(),
      canGoForward: available && this.#target.history.canGoForward()
    }
  }

  goBack(): boolean {
    if (!this.#isAvailable() || !this.#target.history.canGoBack()) return false

    this.#target.history.goBack()
    this.#cancelPendingNavigation('NAVIGATION_SUPERSEDED')
    return true
  }

  goForward(): boolean {
    if (!this.#isAvailable() || !this.#target.history.canGoForward()) return false

    this.#target.history.goForward()
    this.#cancelPendingNavigation('NAVIGATION_SUPERSEDED')
    return true
  }

  reload(ignoreCache = false): boolean {
    if (!this.#isAvailable() || !parseExternalNavigationUrl(this.#target.currentUrl())) return false

    if (ignoreCache) this.#target.reloadIgnoringCache()
    else this.#target.reload()
    this.#cancelPendingNavigation('NAVIGATION_SUPERSEDED')
    return true
  }

  stopLoading(): boolean {
    if (!this.isLoading) return false

    this.#target.stop()
    this.#cancelPendingNavigation('NAVIGATION_CANCELLED')
    return true
  }

  async submitAddress(input: string): Promise<AddressSubmissionResponse> {
    const destination = interpretAddressInput(input)
    if (destination.kind === 'empty') return { ok: true, value: { url: null } }
    if (destination.kind === 'blocked') return ipcFailure('INVALID_URL')
    return this.navigate(destination.url)
  }

  async navigate(destination: string): Promise<NavigationResponse> {
    const url = parseExternalNavigationUrl(destination)
    if (!url) return ipcFailure('INVALID_URL')
    if (!this.#isAvailable()) return ipcFailure('NAVIGATION_UNAVAILABLE')

    this.#cancelPendingNavigation('NAVIGATION_SUPERSEDED')
    const request = Promise.withResolvers<NavigationResponse>()
    this.#pending = request

    const result = await Promise.race([this.#load(url.href), request.promise])
    if (this.#pending !== request) return request.promise

    this.#pending = null
    return result
  }

  dispose(): void {
    this.#disposed = true
    this.#cancelPendingNavigation('NAVIGATION_UNAVAILABLE')
  }

  #isAvailable(): boolean {
    return !this.#disposed && this.#target.isAvailable()
  }

  #cancelPendingNavigation(
    code: 'NAVIGATION_SUPERSEDED' | 'NAVIGATION_UNAVAILABLE' | 'NAVIGATION_CANCELLED'
  ): void {
    this.#pending?.resolve(ipcFailure(code))
    this.#pending = null
  }

  async #load(url: string): Promise<NavigationResponse> {
    try {
      await this.#target.load(url)
      if (!this.#isAvailable()) return ipcFailure('NAVIGATION_UNAVAILABLE')

      const committed = parseExternalNavigationUrl(this.#target.currentUrl())
      return committed
        ? { ok: true, value: { url: committed.href } }
        : ipcFailure('NAVIGATION_FAILED')
    } catch {
      return ipcFailure(this.#isAvailable() ? 'NAVIGATION_FAILED' : 'NAVIGATION_UNAVAILABLE')
    }
  }
}
