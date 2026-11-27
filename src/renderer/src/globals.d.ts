import type { NoxApi } from '../../shared/ipc'

declare global {
  // eslint-disable-next-line no-unused-vars -- Estende a interface Window do DOM.
  interface Window {
    nox: NoxApi
  }
}
