import { once } from 'node:events'
import { writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join, resolve } from 'node:path'
import { expect } from '@playwright/test'
import type { createIpcSenderPolicy } from '../../src/main/ipc/sender-policy'
import { test } from './electron.fixture'

test('rejeita IPC real de subframe mesmo com o mesmo endereço e remetente registrado', async ({
  application
}) => {
  const http = createServer((_request, response) => {
    response.setHeader('Content-Type', 'text/html')
    response.end(
      '<body><script>if (self === top) { const child = document.createElement("iframe"); child.src = location.href; document.body.append(child); }</script></body>'
    )
  })
  const listening = once(http, 'listening')
  http.listen(0, '127.0.0.1')
  await listening
  const address = http.address()
  if (!address || typeof address === 'string') throw new Error('A fixture não abriu uma porta.')
  const url = `http://127.0.0.1:${address.port}/`
  const profile = await application.evaluate(({ app }) => app.getPath('userData'))
  const probe = join(profile, 'subframe-probe.cjs')
  // O preload de teste envia um único comando sem argumentos e não expõe nada ao mundo da página.
  await writeFile(
    probe,
    `if (location.href === ${JSON.stringify(url)}) void require('electron').ipcRenderer.invoke('test:frame-probe').catch(() => {})`
  )

  try {
    const result = await application.evaluate(
      async ({ ipcMain, session, WebContentsView }, { policyPath, probe, url }) => {
        const modules = process.getBuiltinModule('node:module')
        if (!modules) throw new Error('Carregador de módulos ausente.')
        const { createIpcSenderPolicy: createPolicy } = modules.createRequire(policyPath)(
          policyPath
        ) as {
          createIpcSenderPolicy: typeof createIpcSenderPolicy
        }
        const senders = createPolicy()
        const calls: { main: boolean; allowed: boolean; sameUrl: boolean; sameOrigin: boolean }[] =
          []
        const origin = new URL(url).origin
        ipcMain.handle('test:frame-probe', (event) => {
          const frame = event.senderFrame
          const allowed = senders.accepts(event)
          calls.push({
            main: frame === event.sender.mainFrame,
            sameUrl: frame?.url === url,
            sameOrigin: frame?.origin === origin,
            allowed
          })
          return allowed
        })

        async function observe(nodeIntegrationInSubFrames: boolean) {
          const partition = session.fromPartition(
            `ipc-subframe-probe-${nodeIntegrationInSubFrames}`
          )
          const preloadId = partition.registerPreloadScript({ type: 'frame', filePath: probe })
          const { webContents: contents } = new WebContentsView({
            webPreferences: {
              session: partition,
              sandbox: true,
              contextIsolation: true,
              nodeIntegration: false,
              nodeIntegrationInSubFrames,
              webSecurity: true
            }
          })
          const revoke = senders.register(contents, { entryUrl: url, origin })
          const start = calls.length
          try {
            await contents.loadURL(url)
            const [child] = contents.mainFrame.frames
            if (!child) throw new Error('Subframe ausente na fixture.')
            const globals: unknown = await child.executeJavaScript(
              `['require', 'ipcRenderer', 'nox'].map((name) => typeof globalThis[name])`
            )
            return { calls: calls.slice(start), globals }
          } finally {
            revoke()
            partition.unregisterPreloadScript(preloadId)
            const destroyed = new Promise<void>((resolve) => contents.once('destroyed', resolve))
            contents.close()
            await destroyed
          }
        }
        try {
          return { protectedView: await observe(false), sandboxProbe: await observe(true) }
        } finally {
          ipcMain.removeHandler('test:frame-probe')
        }
      },
      { policyPath: resolve('src/main/ipc/sender-policy.ts'), probe, url }
    )

    const main = { main: true, sameUrl: true, sameOrigin: true, allowed: true }
    const child = { main: false, sameUrl: true, sameOrigin: true, allowed: false }
    expect(result.protectedView).toEqual({
      calls: [main],
      globals: ['undefined', 'undefined', 'undefined']
    })
    expect(result.sandboxProbe).toEqual({
      calls: [main, child],
      globals: ['undefined', 'undefined', 'undefined']
    })
  } finally {
    const closed = once(http, 'close')
    http.close()
    http.closeAllConnections()
    await closed
  }
})
