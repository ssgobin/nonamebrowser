import { defineConfig } from 'electron-vite'
import {
  developmentContentSecurityPolicy,
  developmentHost,
  developmentPort
} from './src/shared/internal-ui'

export default defineConfig({
  main: {},
  preload: {},
  renderer: {
    server: {
      host: developmentHost,
      port: developmentPort,
      strictPort: true,
      cors: false,
      headers: { 'Content-Security-Policy': developmentContentSecurityPolicy }
    }
  }
})
