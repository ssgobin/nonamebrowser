import { app, Menu, session } from 'electron'
import { registerIpcHandlers } from './ipc'
import { SessionManager } from './sessions/session-manager'
import { registerInternalScheme } from './windows/internal-ui'
import { openMainWindow } from './windows/main-window'

registerInternalScheme()

app.on('window-all-closed', () => app.quit())

void app
  .whenReady()
  .then(() => {
    Menu.setApplicationMenu(null)
    const ipc = registerIpcHandlers()
    app.once('will-quit', ipc.dispose)
    const sessions = new SessionManager(session.fromPartition)
    return openMainWindow(sessions, ipc.authorizeInternalRenderer)
  })
  .catch((error: unknown) => {
    console.error('Falha ao iniciar o Nox Browser.', error)
    app.exit(1)
  })
