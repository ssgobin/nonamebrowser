import { app, Menu, session } from 'electron'
import { logDiagnostic } from './diagnostics'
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
  .catch(() => {
    logDiagnostic('startupFailed')
    app.exit(1)
  })
