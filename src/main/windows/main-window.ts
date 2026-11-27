import { join } from 'node:path'
import { app, BaseWindow, WebContentsView } from 'electron'
import { prepareInternalUi } from './internal-ui'

export async function openMainWindow(): Promise<void> {
  const { rendererSession, entryUrl } = prepareInternalUi()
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
  contents.on('will-frame-navigate', (event) => event.preventDefault())
  contents.on('will-redirect', (event) => event.preventDefault())
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.on('preload-error', (_event, _path, error) => {
    console.error('Falha ao carregar o preload interno.', error)
    app.exit(1)
  })
  contents.on('console-message', ({ level, message }) => {
    if (level === 'error') console.error('[renderer]', message)
  })

  window.contentView.addChildView(view)

  function resizeView(): void {
    const { width, height } = window.getContentBounds()
    view.setBounds({ x: 0, y: 0, width, height })
  }

  window.on('resize', resizeView)
  window.once('closed', () => {
    if (!contents.isDestroyed()) contents.close()
  })

  resizeView()
  await contents.loadURL(entryUrl)
  window.show()
}
