import { app, Menu } from 'electron'
import { registerInternalScheme } from './windows/internal-ui'
import { openMainWindow } from './windows/main-window'

registerInternalScheme()

app.on('window-all-closed', () => app.quit())

void app.whenReady().then(() => {
  Menu.setApplicationMenu(null)
  return openMainWindow()
}).catch((error: unknown) => {
  console.error('Falha ao iniciar o Nox Browser.', error)
  app.exit(1)
})
