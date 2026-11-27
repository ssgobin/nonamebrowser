import { join } from 'node:path'
import { setImmediate as waitForNextTurn } from 'node:timers/promises'
import { app, BaseWindow, dialog, WebContentsView } from 'electron'
import type { AuthorizeInternalRenderer } from '../ipc'
import { createBrowsingView } from '../navigation/browsing-view'
import type { SessionManager } from '../sessions/session-manager'
import { prepareInternalUi } from './internal-ui'

const maxRecoveryAttempts = 2
const recoveryDelayMs = 250
const internalUiHeight = 88

export async function openMainWindow(
  sessions: SessionManager,
  authorizeIpc: AuthorizeInternalRenderer
): Promise<void> {
  const rendererSession = sessions.getInternalSession()
  const document = prepareInternalUi(rendererSession)
  const window = new BaseWindow({
    title: 'Nox Browser',
    width: 900,
    height: 600,
    backgroundColor: '#141416',
    show: false
  })

  const view = new WebContentsView({
    webPreferences: {
      session: rendererSession,
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      spellcheck: false
    }
  })

  const contents = view.webContents
  const revokeIpc = authorizeIpc(contents, document)
  let stopping = false
  let rendererFailures = 0
  let recoveryTimer: ReturnType<typeof setTimeout> | undefined
  let recoveryDialog: AbortController | undefined

  function stopRecovery(): void {
    stopping = true
    clearTimeout(recoveryTimer)
    browsing.setInterfaceReady(false)
  }

  function canRecover(): boolean {
    return !stopping && !window.isDestroyed() && !contents.isDestroyed()
  }

  async function loadInternalUi(): Promise<void> {
    const failuresAtStart = rendererFailures

    try {
      await contents.loadURL(document.entryUrl)
    } catch (error) {
      // Give Electron a turn to report a renderer exit that interrupted this load.
      await waitForNextTurn()
      if (canRecover() && rendererFailures === failuresAtStart) {
        throw error
      }
      return
    }

    if (canRecover() && rendererFailures === failuresAtStart) {
      view.setVisible(true)
      browsing.setInterfaceReady(true)
      if (!window.isVisible() && !window.isMinimized()) window.show()
    }
  }

  async function closeAfterRecoveryFailure(): Promise<void> {
    if (!canRecover()) return

    stopRecovery()
    console.error('A interface interna não pôde ser recuperada.')
    recoveryDialog = new AbortController()
    const { signal } = recoveryDialog

    try {
      await dialog.showMessageBox(window, {
        type: 'error',
        title: 'Nox Browser',
        message: 'A interface interna não pôde ser recuperada.',
        detail: 'Feche e reabra o Nox Browser para tentar novamente.',
        buttons: ['Fechar'],
        signal
      })
    } catch {
      if (!signal.aborted) console.error('Falha ao exibir o aviso de recuperação.')
    } finally {
      recoveryDialog = undefined
      if (!window.isDestroyed()) window.close()
    }
  }

  function recoverRenderer(
    _event: Electron.Event,
    details: Electron.RenderProcessGoneDetails
  ): void {
    if (!canRecover() || recoveryTimer !== undefined) return

    rendererFailures += 1
    view.setVisible(false)
    browsing.setInterfaceReady(false)
    console.warn('O renderer interno foi encerrado inesperadamente.', {
      reason: details.reason,
      exitCode: details.exitCode,
      failures: rendererFailures
    })

    if (rendererFailures > maxRecoveryAttempts) {
      void closeAfterRecoveryFailure()
      return
    }

    recoveryTimer = setTimeout(() => {
      recoveryTimer = undefined
      if (canRecover()) void loadInternalUi().catch(closeAfterRecoveryFailure)
    }, recoveryDelayMs)
  }

  contents.on('render-process-gone', recoverRenderer)
  contents.on('will-frame-navigate', (event) => event.preventDefault())
  contents.on('will-redirect', (event) => event.preventDefault())
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.on('preload-error', (_event, _path, error) => {
    if (!canRecover()) return
    stopRecovery()
    console.error('Falha ao carregar o preload interno.', error)
    app.exit(1)
  })
  contents.on('console-message', ({ level, message }) => {
    if (level === 'error') console.error('[renderer]', message)
  })

  window.contentView.addChildView(view)
  const browsing = createBrowsingView(window, sessions.getNormalSession())

  function resizeViews(): void {
    const { width, height } = window.getContentBounds()
    const headerHeight = Math.min(internalUiHeight, height)
    view.setBounds({ x: 0, y: 0, width, height: headerHeight })
    browsing.setBounds({ x: 0, y: headerHeight, width, height: height - headerHeight })
  }

  window.on('resize', resizeViews)
  window.once('close', stopRecovery)
  window.once('closed', () => {
    revokeIpc()
    stopRecovery()
    recoveryDialog?.abort()
    browsing.dispose()
    if (!contents.isDestroyed()) {
      contents.removeListener('render-process-gone', recoverRenderer)
      contents.close()
    }
  })

  resizeViews()
  await loadInternalUi()
  void browsing.loadHomePage()
}
