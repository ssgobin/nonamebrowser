import { once } from 'node:events'
import { resolve } from 'node:path'
import { expect, type ElectronApplication, type JSHandle } from '@playwright/test'
import type { IpcMainInvokeEvent, MessageBoxReturnValue, WebContents } from 'electron'
import {
  interfaceReadyConfirmation,
  type InterfaceReadyConfirmation
} from '../../src/shared/interface-readiness'
import { ipcChannels, ipcFailure, type IpcResponse } from '../../src/shared/ipc'
import { internalUrl, test } from './electron.fixture'

async function pauseIpc(
  application: ElectronApplication,
  channel: typeof ipcChannels.getInterfaceState | typeof ipcChannels.confirmInterfaceReady
) {
  return application.evaluateHandle(
    ({ ipcMain }, { channel, waitAfterHandler }) => {
      // Atraso exclusivamente no processo de teste, mantendo o handler real e o evento original.
      type Handler = (
        // eslint-disable-next-line no-unused-vars -- Assinatura do handler real.
        event: IpcMainInvokeEvent,
        // eslint-disable-next-line no-unused-vars -- Assinatura do handler real.
        ...args: unknown[]
      ) => Promise<unknown>
      const handlers = Reflect.get(ipcMain, '_invokeHandlers') as Map<string, Handler>
      const handler = handlers.get(channel)
      if (!handler) throw new Error('O handler de prontidão está ausente.')

      const pending: {
        senderId: number
        args: unknown[]
        captured: unknown
        release(): void
        response: Promise<unknown>
      }[] = []
      ipcMain.removeHandler(channel)
      ipcMain.handle(channel, async (event, ...args: unknown[]) => {
        const captured = waitAfterHandler ? await handler(event, ...args) : undefined
        const gate = Promise.withResolvers<void>()
        const response = gate.promise.then(() =>
          waitAfterHandler ? captured : handler(event, ...args)
        )
        pending.push({
          senderId: event.sender.id,
          args,
          captured,
          release: () => gate.resolve(),
          response
        })
        return response
      })

      return {
        pending,
        resume() {
          ipcMain.removeHandler(channel)
          ipcMain.handle(channel, handler)
          for (const request of pending) request.release()
        }
      }
    },
    { channel, waitAfterHandler: channel === ipcChannels.getInterfaceState }
  )
}

function externalVisible(application: ElectronApplication): Promise<boolean> {
  return application.evaluate(
    ({ BaseWindow }) =>
      BaseWindow.getAllWindows()[0]?.contentView.children[1]?.getVisible() ?? false
  )
}

async function crashInternal(contents: JSHandle<WebContents>): Promise<void> {
  await contents.evaluate(
    (view) =>
      new Promise<void>((resolve) => {
        view.once('render-process-gone', () => resolve())
        view.forcefullyCrashRenderer()
      })
  )
}

test('aguarda a resposta do IPC e aplica o evento mais recente antes de revelar o conteúdo', async ({
  application,
  interfaceContents,
  homePage,
  localPage
}) => {
  await expect.poll(() => externalVisible(application)).toBe(true)
  const ipc = await pauseIpc(application, ipcChannels.getInterfaceState)
  await crashInternal(interfaceContents)
  await expect
    .poll(() => ipc.evaluate(({ pending }) => pending[0]?.captured))
    .toMatchObject({
      ok: true,
      value: { snapshot: { navigation: { url: homePage } } }
    })
  await expect.poll(() => interfaceContents.evaluate((view) => view.isLoading())).toBe(false)
  expect(await externalVisible(application)).toBe(false)

  await application.evaluate(async ({ BaseWindow, WebContentsView }, url) => {
    const [, external] = BaseWindow.getAllWindows()[0].contentView.children
    if (!(external instanceof WebContentsView)) throw new Error('View externa ausente.')
    await external.webContents.loadURL(url)
  }, localPage.url)
  await expect
    .poll(() =>
      interfaceContents.evaluate((view) =>
        view.executeJavaScript('document.querySelector("input")?.value')
      )
    )
    .toBe(localPage.url)
  expect(await externalVisible(application)).toBe(false)

  const delayed = await ipc.evaluate(
    ({ pending }) => pending[0].captured as IpcResponse<typeof ipcChannels.getInterfaceState>
  )
  if (!delayed.ok) throw new Error('A resposta atrasada não contém um snapshot.')
  const stale = interfaceReadyConfirmation(delayed.value.generation, delayed.value.snapshot)
  expect(
    await interfaceContents.evaluate(
      (view, payload) =>
        view.executeJavaScript(`window.nox.confirmInterfaceReady(${JSON.stringify(payload)})`),
      stale
    )
  ).toEqual(ipcFailure('STALE_INTERFACE_STATE'))
  expect(await externalVisible(application)).toBe(false)

  await ipc.evaluate(({ resume }) => resume())
  await expect.poll(() => externalVisible(application)).toBe(true)
  expect(
    await interfaceContents.evaluate((view) =>
      view.executeJavaScript('document.querySelector("input")?.value')
    )
  ).toBe(localPage.url)
})

test('rejeita a confirmação de outra seleção e a de um remetente não autorizado', async ({
  application,
  interfaceContents,
  localPage
}) => {
  await expect.poll(() => externalVisible(application)).toBe(true)
  const ipc = await pauseIpc(application, ipcChannels.confirmInterfaceReady)
  await crashInternal(interfaceContents)
  await expect.poll(() => ipc.evaluate(({ pending }) => pending.length)).toBeGreaterThan(0)
  expect(await externalVisible(application)).toBe(false)

  const old = await ipc.evaluate(({ pending }) => pending[0].args[0] as InterfaceReadyConfirmation)
  await application.evaluate(async ({ BaseWindow, WebContentsView }) => {
    const [, external] = BaseWindow.getAllWindows()[0].contentView.children
    if (!(external instanceof WebContentsView)) throw new Error('View externa ausente.')
    const contents = external.webContents
    const destroyed = new Promise<void>((resolve) => contents.once('destroyed', resolve))
    contents.close({ waitForBeforeUnload: false })
    await destroyed
  })
  await expect
    .poll(() =>
      application.evaluate(
        ({ BaseWindow }) => BaseWindow.getAllWindows()[0].contentView.children.length
      )
    )
    .toBe(2)
  await application.evaluate(async ({ BaseWindow, WebContentsView }, url) => {
    const [, external] = BaseWindow.getAllWindows()[0].contentView.children
    if (!(external instanceof WebContentsView)) throw new Error('View externa ausente.')
    await external.webContents.loadURL(url)
  }, localPage.url)
  expect(
    await ipc.evaluate(({ pending }) => {
      pending[0].release()
      return pending[0].response
    })
  ).toEqual(ipcFailure('STALE_INTERFACE_STATE'))

  await expect
    .poll(() => ipc.evaluate(({ pending }) => pending.at(-1)?.args[0]))
    .toMatchObject({
      generation: old.generation,
      selectionVersion: old.selectionVersion + 2,
      viewId: expect.stringMatching(/^view:/)
    })
  expect(await externalVisible(application)).toBe(false)
  const valid = await ipc.evaluate(
    ({ pending }) => pending.at(-1)?.args[0] as InterfaceReadyConfirmation
  )
  const foreign = await application.evaluateHandle(
    async ({ webContents, WebContentsView }, { entry, preload }) => {
      const registered = webContents
        .getAllWebContents()
        .find((contents) => contents.getURL() === entry)
      if (!registered) throw new Error('Interface interna ausente.')
      const view = new WebContentsView({
        webPreferences: {
          session: registered.session,
          preload,
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false
        }
      })
      await view.webContents.loadURL(entry)
      return view
    },
    { entry: internalUrl, preload: resolve('out/preload/index.js') }
  )

  try {
    const foreignId = await foreign.evaluate((view) => view.webContents.id)
    const request = foreign.evaluate(
      (view, payload) =>
        view.webContents.executeJavaScript(
          `window.nox.confirmInterfaceReady(${JSON.stringify(payload)})`
        ),
      valid
    )
    await expect
      .poll(() =>
        ipc.evaluate(
          ({ pending }, id) => pending.some(({ senderId }) => senderId === id),
          foreignId
        )
      )
      .toBe(true)
    await ipc.evaluate(
      ({ pending }, id) => pending.find(({ senderId }) => senderId === id)?.release(),
      foreignId
    )
    expect(await request).toEqual(ipcFailure('FORBIDDEN'))
    expect(await externalVisible(application)).toBe(false)
  } finally {
    await foreign.evaluate((view) => view.webContents.close())
  }

  await ipc.evaluate(({ resume }) => resume())
  await expect.poll(() => externalVisible(application)).toBe(true)
  const latest = await interfaceContents.evaluate(
    (view) =>
      view.executeJavaScript('window.nox.getInterfaceState()') as Promise<
        IpcResponse<typeof ipcChannels.getInterfaceState>
      >
  )
  if (!latest.ok) throw new Error('A interface recuperada não respondeu ao estado atual.')
  const duplicate = interfaceReadyConfirmation(latest.value.generation, latest.value.snapshot)
  expect(
    await interfaceContents.evaluate(
      (view, payload) =>
        view.executeJavaScript(`window.nox.confirmInterfaceReady(${JSON.stringify(payload)})`),
      duplicate
    )
  ).toEqual(ipcFailure('STALE_INTERFACE_STATE'))
})

test('invalida a geração quando o renderer volta a falhar durante a recuperação', async ({
  application,
  interfaceContents
}) => {
  await expect.poll(() => externalVisible(application)).toBe(true)
  const ipc = await pauseIpc(application, ipcChannels.confirmInterfaceReady)
  await crashInternal(interfaceContents)
  await expect.poll(() => ipc.evaluate(({ pending }) => pending.length)).toBe(1)
  const previous = await ipc.evaluate(
    ({ pending }) => pending[0].args[0] as InterfaceReadyConfirmation
  )
  await crashInternal(interfaceContents)
  await expect.poll(() => ipc.evaluate(({ pending }) => pending.length)).toBe(2)
  const next = await ipc.evaluate(({ pending }) => pending[1].args[0] as InterfaceReadyConfirmation)
  expect(next.generation).not.toBe(previous.generation)
  expect(next).toMatchObject({
    viewId: previous.viewId,
    selectionVersion: previous.selectionVersion
  })
  expect(
    await ipc.evaluate(({ pending }) => {
      pending[0].release()
      return pending[0].response
    })
  ).toEqual(ipcFailure('FORBIDDEN'))

  const obsolete = interfaceContents.evaluate(
    (view, payload) =>
      view.executeJavaScript(`window.nox.confirmInterfaceReady(${JSON.stringify(payload)})`),
    previous
  )
  await expect.poll(() => ipc.evaluate(({ pending }) => pending.length)).toBe(3)
  await ipc.evaluate(({ pending }) => pending[2].release())
  expect(await obsolete).toEqual(ipcFailure('STALE_INTERFACE_STATE'))
  expect(await externalVisible(application)).toBe(false)
  await ipc.evaluate(({ resume }) => resume())
  await expect.poll(() => externalVisible(application)).toBe(true)
})

test('mantém o conteúdo oculto ao expirar a prontidão e encerra após o aviso', async ({
  application,
  interfaceContents
}) => {
  await expect.poll(() => externalVisible(application)).toBe(true)
  const ipc = await pauseIpc(application, ipcChannels.confirmInterfaceReady)
  const notification = await application.evaluateHandle(({ BaseWindow, dialog }) => {
    const prompt = { shown: false, externalVisible: true }
    const answer = Promise.withResolvers<MessageBoxReturnValue>()
    dialog.showMessageBox = () => {
      prompt.shown = true
      prompt.externalVisible = BaseWindow.getAllWindows()[0].contentView.children[1].getVisible()
      return answer.promise
    }
    return { prompt, accept: () => answer.resolve({ response: 0, checkboxChecked: false }) }
  })
  await crashInternal(interfaceContents)
  await expect.poll(() => ipc.evaluate(({ pending }) => pending.length)).toBe(1)
  await expect
    .poll(() => notification.evaluate(({ prompt }) => prompt), { timeout: 8_000 })
    .toEqual({
      shown: true,
      externalVisible: false
    })
  expect(
    await ipc.evaluate(({ pending }) => {
      pending[0].release()
      return pending[0].response
    })
  ).toEqual(ipcFailure('STALE_INTERFACE_STATE'))
  expect(await externalVisible(application)).toBe(false)
  const [exit] = await Promise.all([
    once(application.process(), 'exit', { signal: AbortSignal.timeout(8000) }),
    notification.evaluate(({ accept }) => accept())
  ])
  expect(exit).toEqual([0, null])
})

test('encerra a aplicação enquanto aguarda a confirmação', async ({
  application,
  interfaceContents
}) => {
  await expect.poll(() => externalVisible(application)).toBe(true)
  const ipc = await pauseIpc(application, ipcChannels.confirmInterfaceReady)
  await crashInternal(interfaceContents)
  await expect.poll(() => ipc.evaluate(({ pending }) => pending.length)).toBe(1)
  expect(await externalVisible(application)).toBe(false)
  const [exit] = await Promise.all([
    once(application.process(), 'exit', { signal: AbortSignal.timeout(8000) }),
    application.evaluate(({ BaseWindow }) => {
      const [window] = BaseWindow.getAllWindows()
      setImmediate(() => window.close())
    })
  ])
  expect(exit).toEqual([0, null])
})
