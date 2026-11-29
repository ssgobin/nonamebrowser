import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, type JSHandle } from '@playwright/test'
import { build } from 'vite'
import type { BrowsingViewUpdate } from '../../src/main/navigation/browsing-view'
import { test as electronTest } from './electron.fixture'
import type * as Lifecycle from './fixtures/browsing-lifecycle'

type IsolatedView = {
  browsing: ReturnType<typeof Lifecycle.createBrowsingView>
  closeRequests: (boolean | undefined)[]
  updates: BrowsingViewUpdate[]
}

let bundleDirectory: string

const test = electronTest.extend<{ isolatedView: JSHandle<IsolatedView> }>({
  isolatedView: async ({ application, localPage }, use) => {
    const isolatedView = await application.evaluateHandle(
      async ({ session }, { bundlePath, url }) => {
        const modules = process.getBuiltinModule('node:module')
        if (!modules) throw new Error('Carregador de módulos ausente.')
        const { createBrowsingView, configureExternalSession } = modules.createRequire(bundlePath)(
          bundlePath
        ) as typeof Lifecycle
        const partition = session.fromPartition('browsing-disposal-test')
        configureExternalSession(partition)
        const updates: BrowsingViewUpdate[] = []
        const browsing = createBrowsingView(partition, (update) => updates.push(update))
        const { contents } = browsing
        const close = contents.close.bind(contents)
        const closeRequests: (boolean | undefined)[] = []
        contents.close = (options) => {
          closeRequests.push(options?.waitForBeforeUnload)
          close(options)
        }
        await browsing.navigate(url)
        return { browsing, closeRequests, updates }
      },
      { bundlePath: join(bundleDirectory, 'browsing-lifecycle.cjs'), url: localPage.url }
    )

    try {
      await use(isolatedView)
    } finally {
      await isolatedView.evaluate(({ browsing }) => browsing.forceDispose())
      await isolatedView.dispose()
    }
  }
})

test.beforeAll(async () => {
  bundleDirectory = await mkdtemp(join(tmpdir(), 'nox-browsing-lifecycle-'))
  await build({
    configFile: false,
    envFile: false,
    logLevel: 'error',
    build: {
      ssr: resolve('tests/integration/fixtures/browsing-lifecycle.ts'),
      outDir: bundleDirectory,
      copyPublicDir: false,
      rolldownOptions: {
        external: ['electron'],
        output: { format: 'cjs', entryFileNames: 'browsing-lifecycle.cjs' }
      }
    }
  })
})

test.afterAll(async () => {
  if (bundleDirectory) await rm(bundleDirectory, { recursive: true, force: true })
})

test('descarta uma view sem tentativa voluntária apenas uma vez', async ({ isolatedView }) => {
  const result = await isolatedView.evaluate(async ({ browsing, closeRequests }) => {
    const { contents } = browsing
    const destroyed = Promise.withResolvers<void>()
    contents.once('destroyed', destroyed.resolve)
    browsing.forceDispose()
    browsing.forceDispose()
    await destroyed.promise
    const anotherClose = await browsing.requestClose(async () => true)
    return {
      destroyed: contents.isDestroyed(),
      closeRequests,
      anotherClose,
      unloadListeners: contents.listenerCount('will-prevent-unload'),
      navigationListeners: contents.listenerCount('did-start-navigation')
    }
  })
  expect(result).toEqual({
    destroyed: true,
    closeRequests: [false],
    anotherClose: false,
    unloadListeners: 0,
    navigationListeners: 0
  })
})

const interruptedCases = [
  { description: 'descarte forçado ignora uma confirmação tardia', external: false, answer: true },
  { description: 'descarte forçado ignora um cancelamento tardio', external: false, answer: false },
  { description: 'destruição externa finaliza a tentativa pendente', external: true, answer: true }
]

for (const { description, external, answer } of interruptedCases) {
  test(description, async ({ isolatedView }) => {
    const result = await isolatedView.evaluate(
      async ({ browsing, closeRequests, updates }, { external, answer }) => {
        const { contents } = browsing
        const activated = await contents.executeJavaScript(
          `window.addEventListener('beforeunload', (event) => event.preventDefault());
           navigator.userActivation.hasBeenActive`,
          true
        )
        const destroyed = Promise.withResolvers<void>()
        contents.once('destroyed', destroyed.resolve)
        const prompt = Promise.withResolvers<AbortSignal>()
        const dialog = Promise.withResolvers<boolean>()
        const results: boolean[] = []
        let reentrantClose: Promise<boolean> | undefined
        let aborts = 0
        const closing = browsing.requestClose((signal) => {
          signal.addEventListener(
            'abort',
            () => {
              aborts++
              reentrantClose = browsing.requestClose(async () => true)
            },
            { once: true }
          )
          prompt.resolve(signal)
          return dialog.promise
        })
        void closing.then((result) => results.push(result))
        const signal = await prompt.promise
        const pending = {
          unload: contents.listenerCount('will-prevent-unload'),
          navigation: contents.listenerCount('did-start-navigation')
        }

        if (external) {
          contents.close({ waitForBeforeUnload: false })
        } else {
          browsing.forceDispose()
          browsing.forceDispose()
        }
        await destroyed.promise
        browsing.forceDispose()

        // A tentativa deve estar finalizada mesmo com a resposta ainda retida pela fixture.
        const beforeAnswer = {
          aborted: signal.aborted,
          results: [...results],
          updateCount: updates.length,
          unload: contents.listenerCount('will-prevent-unload'),
          navigation: contents.listenerCount('did-start-navigation')
        }
        dialog.resolve(answer)
        await new Promise<void>((resolve) => setImmediate(resolve))

        return {
          activated,
          pending,
          beforeAnswer,
          aborts,
          reentrantClose: await reentrantClose,
          results,
          closeRequests,
          lateUpdates: updates.slice(beforeAnswer.updateCount),
          destroyed: contents.isDestroyed(),
          destruction: updates.filter((update) => update.kind === 'destroyed')
        }
      },
      { external, answer }
    )

    expect(result).toMatchObject({
      activated: true,
      pending: { unload: 1, navigation: 2 },
      beforeAnswer: { aborted: true, results: [false], unload: 0, navigation: 0 },
      aborts: 1,
      reentrantClose: false,
      results: [false],
      closeRequests: [true, false],
      lateUpdates: [],
      destroyed: true,
      destruction: external ? [{ kind: 'destroyed', cause: 'unexpected' }] : []
    })
  })
}
