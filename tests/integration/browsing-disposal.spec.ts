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

test('fechar a última view privada limpa sua partição e mantém a sessão normal', async ({
  application,
  localPage
}) => {
  const result = await application.evaluate(
    async ({ session }, { bundlePath, url }) => {
      const modules = process.getBuiltinModule('node:module')
      if (!modules) throw new Error('Carregador de módulos ausente.')
      const { createBrowsingView, SessionManager, TabManager } = modules.createRequire(bundlePath)(
        bundlePath
      ) as typeof Lifecycle
      const sessions = new SessionManager(session.fromPartition)
      const profile = sessions.createPrivateSession()
      const partition = profile.session
      const normal = sessions.getNormalSession()
      const views: ReturnType<typeof createBrowsingView>[] = []
      const tabs = new TabManager({
        normalSession: normal,
        canRecover: () => true,
        resolveRecoverySession: (previous) => sessions.resolveRecoverySession(previous),
        createView: (selected: typeof partition, onUpdate) => {
          const browsing = createBrowsingView(selected, onUpdate)
          sessions.trackBrowsingContents(browsing.contents)
          views.push(browsing)
          return browsing
        },
        present: () => {},
        publish: () => {},
        publishRegistry: () => {}
      })
      const confirm = async () => false

      try {
        const first = tabs.register(partition)
        const second = tabs.createTab(partition)
        await views[0].navigate(url)
        await views[1].navigate(url)
        const cookie = { url, name: 'closure-scope' }
        await partition.cookies.set({ ...cookie, value: 'private' })
        await normal.cookies.set({ ...cookie, value: 'normal' })

        const inactive = await tabs.closeTab(first, confirm, normal)
        const retained = await profile.session.cookies.get({ url, name: cookie.name })
        const active = await tabs.closeTab(second, confirm, normal)
        tabs.navigation.setInterfaceReady(true)
        const reopened = await tabs.reopenClosedTab()
        await profile.dispose()
        const cleared = await partition.cookies.get({ url, name: cookie.name })
        const preserved = await normal.cookies.get({ url, name: cookie.name })
        return {
          inactive,
          active,
          reopened,
          retained: retained.map(({ value }) => value),
          cleared,
          preserved: preserved.map(({ value }) => value),
          destroyed: views.slice(0, 2).map(({ contents }) => contents.isDestroyed()),
          replacementUsesNormal: tabs.navigation.view?.contents.session === normal,
          count: tabs.state.tabs.length
        }
      } finally {
        tabs.dispose()
      }
    },
    { bundlePath: join(bundleDirectory, 'browsing-lifecycle.cjs'), url: localPage.url }
  )
  expect(result).toEqual({
    inactive: 'closed',
    active: 'closed-active',
    reopened: { ok: true, value: null },
    retained: ['private'],
    cleared: [],
    preserved: ['normal'],
    destroyed: [true, true],
    replacementUsesNormal: true,
    count: 1
  })
})

for (const mode of ['shared', 'last', 'failure'] as const) {
  const scenarios = {
    shared: 'recupera view contida na sessão privada que ainda tem outra view',
    last: 'recupera a última view destruída em nova partição privada vazia',
    failure: 'limpa as partições provisórias após falhas de recriação de uma view privada'
  }
  test(scenarios[mode], async ({ application, localPage }) => {
    const scenario = await application.evaluateHandle(
      async ({ session }, { bundlePath, url, mode }) => {
        const modules = process.getBuiltinModule('node:module')
        if (!modules) throw new Error('Carregador de módulos ausente.')
        const {
          createBrowsingView,
          configureExternalSession,
          isExternalSessionAuthorized,
          SessionManager,
          TabManager
        } = modules.createRequire(bundlePath)(bundlePath) as typeof Lifecycle
        const sessions = new SessionManager(session.fromPartition)
        const normal = sessions.getNormalSession()
        const profile = sessions.createPrivateSession()
        const original = profile.session
        const attempted: (typeof original)[] = []
        const views: ReturnType<typeof createBrowsingView>[] = []
        const callbacks: Parameters<typeof createBrowsingView>[1][] = []
        let recovering = false
        const tabs = new TabManager({
          normalSession: normal,
          canRecover: () => true,
          resolveRecoverySession: (previous) => sessions.resolveRecoverySession(previous),
          createView(partition, onUpdate) {
            if (recovering) {
              attempted.push(partition)
              if (mode === 'failure' && attempted.length === 1)
                throw new Error('Falha de criação induzida pela fixture.')
            }
            const view = createBrowsingView(partition, onUpdate)
            sessions.trackBrowsingContents(view.contents)
            callbacks.push(onUpdate)
            views.push(view)
            return view
          },
          present(view) {
            if (view && recovering && mode === 'failure')
              throw new Error('Falha de anexação induzida pela fixture.')
          },
          publish: () => {},
          publishRegistry: () => {}
        })
        const peer = mode === 'shared' ? tabs.register(original) : null
        const tabId = tabs.createTab(original)
        tabs.navigation.setInterfaceReady(true)
        const retired = tabs.navigation.view
        if (!retired) throw new Error('A view original não foi criada.')
        const retiredUpdate = callbacks[views.indexOf(retired)]
        const cookie = { url, name: 'private-recovery-scope' }

        async function cookieValues(partition: typeof original) {
          return (await partition.cookies.get(cookie)).map(({ value }) => value)
        }

        try {
          await retired.navigate(url)
          await retired.contents.executeJavaScript("localStorage.setItem('private-draft', 'old')")
          await original.cookies.set({ ...cookie, value: 'private' })
          await normal.cookies.set({ ...cookie, value: 'normal' })
          const previous = retired.getNavigationState()
          return {
            async destroy() {
              recovering = true
              const done = new Promise<boolean>((resolve) =>
                retired.contents.once('destroyed', () => {
                  resolve(!isExternalSessionAuthorized(original))
                })
              )
              if (mode === 'shared') {
                void retired.contents
                  .executeJavaScript("location.assign('about:blank')")
                  .catch(() => {})
              } else {
                retired.contents.close({ waitForBeforeUnload: false })
              }
              return done
            },
            read() {
              const view = tabs.navigation.view
              return {
                active: tabs.state.activeTabId === tabId,
                newView: Boolean(view && view.viewId !== retired.viewId),
                url: tabs.navigation.snapshot?.navigation.url,
                failure: tabs.navigation.snapshot?.navigation.failure?.kind ?? null,
                peerPreserved: peer === null || tabs.state.tabs.some(({ tabId }) => tabId === peer),
                attempts: attempted.map((partition) => ({
                  private: partition !== normal && !partition.isPersistent(),
                  authorized: isExternalSessionAuthorized(partition),
                  same: partition === original
                })),
                distinctAttempts: new Set(attempted).size,
                provisionalDestroyed: views.slice(1).every(({ contents }) => contents.isDestroyed())
              }
            },
            async verify() {
              const view = tabs.navigation.view
              if (!view || view === retired) throw new Error('A view recuperada está ausente.')
              const partition = view.contents.session
              const snapshot = tabs.navigation.snapshot
              retiredUpdate({
                viewId: retired.viewId,
                kind: 'navigation',
                navigation: { ...previous, revision: previous.revision + 100 }
              })
              let rejectsReauthorization = false
              let rejectsNewView = false
              if (mode === 'last') {
                try {
                  configureExternalSession(original)
                } catch {
                  rejectsReauthorization = true
                }
                try {
                  createBrowsingView(original, () => {}).forceDispose()
                } catch {
                  rejectsNewView = true
                }
                await profile.dispose()
              }
              const staleIgnored = tabs.navigation.snapshot === snapshot
              await view.navigate(url)
              const storage: unknown = await view.contents.executeJavaScript(
                "localStorage.getItem('private-draft')"
              )
              return {
                same: partition === original,
                persistent: partition.isPersistent(),
                storagePath: partition.storagePath,
                privateCookies: await cookieValues(partition),
                oldCookies: await cookieValues(original),
                normalCookies: await cookieValues(normal),
                storage,
                rejectsReauthorization,
                rejectsNewView,
                staleIgnored
              }
            },
            async dispose() {
              const destroyed = views.flatMap(({ contents }) =>
                contents.isDestroyed()
                  ? []
                  : [new Promise<void>((resolve) => contents.once('destroyed', resolve))]
              )
              tabs.dispose()
              await Promise.all(destroyed)
              await profile.dispose()
            }
          }
        } catch (error) {
          tabs.dispose()
          throw error
        }
      },
      { bundlePath: join(bundleDirectory, 'browsing-lifecycle.cjs'), url: localPage.url, mode }
    )

    try {
      const requestsBefore = localPage.requests()
      expect(await scenario.evaluate(({ destroy }) => destroy())).toBe(mode !== 'shared')
      const read = () => scenario.evaluate(({ read }) => read())
      if (mode === 'failure') {
        await expect.poll(read).toEqual({
          active: true,
          newView: false,
          url: null,
          failure: 'unavailable',
          peerPreserved: true,
          attempts: Array.from({ length: 2 }, () => ({
            private: true,
            authorized: false,
            same: false
          })),
          distinctAttempts: 2,
          provisionalDestroyed: true
        })
      } else {
        await expect.poll(read).toMatchObject({
          active: true,
          newView: true,
          url: null,
          failure: null,
          peerPreserved: true,
          attempts: [{ private: true, authorized: true, same: mode === 'shared' }]
        })
        expect(localPage.requests()).toBe(requestsBefore)
        const expected = mode === 'shared' ? ['private'] : []
        expect(await scenario.evaluate(({ verify }) => verify())).toEqual({
          same: mode === 'shared',
          persistent: false,
          storagePath: null,
          privateCookies: expected,
          oldCookies: expected,
          normalCookies: ['normal'],
          storage: mode === 'shared' ? 'old' : null,
          rejectsReauthorization: mode === 'last',
          rejectsNewView: mode === 'last',
          staleIgnored: true
        })
      }
    } finally {
      await scenario.evaluate(({ dispose }) => dispose())
      await scenario.dispose()
    }
  })
}

test('um link em aba privada cria uma aba na mesma partição e preserva o isolamento', async ({
  application,
  localPage
}) => {
  const childUrl = new URL('/private-link', localPage.url).href
  const scenario = await application.evaluateHandle(
    async ({ BaseWindow, session }, { bundlePath, sourceUrl, childUrl }) => {
      const modules = process.getBuiltinModule('node:module')
      if (!modules) throw new Error('Carregador de módulos ausente.')
      const { createBrowsingView, SessionManager, TabManager } = modules.createRequire(bundlePath)(
        bundlePath
      ) as typeof Lifecycle
      const sessions = new SessionManager(session.fromPartition)
      const profile = sessions.createPrivateSession()
      const partition = profile.session
      const otherProfile = sessions.createPrivateSession()
      const other = otherProfile.session
      const normal = sessions.getNormalSession()
      const host = new BaseWindow({ width: 500, height: 320, show: false })
      const views: ReturnType<typeof createBrowsingView>[] = []
      const tabs = new TabManager({
        normalSession: normal,
        canRecover: () => !host.isDestroyed(),
        resolveRecoverySession: (previous) => sessions.resolveRecoverySession(previous),
        createView: (selected: typeof partition, onUpdate) => {
          const browsing = createBrowsingView(selected, onUpdate)
          sessions.trackBrowsingContents(browsing.contents)
          views.push(browsing)
          return browsing
        },
        present(browsing) {
          if (host.isDestroyed()) return
          for (const child of host.contentView.children) host.contentView.removeChildView(child)
          if (!browsing) return
          host.contentView.addChildView(browsing.view)
          const { width, height } = host.getContentBounds()
          browsing.view.setBounds({ x: 0, y: 0, width, height })
        },
        publish: () => {},
        publishRegistry: () => {}
      })
      const cookie = { url: sourceUrl, name: 'popup-isolation' }
      const source = tabs.register(partition)
      tabs.navigation.setInterfaceReady(true)
      try {
        await partition.cookies.set({ ...cookie, value: 'private' })
        await normal.cookies.set({ ...cookie, value: 'normal' })
        await other.cookies.set({ ...cookie, value: 'other' })
        host.show()
        await views[0].navigate(sourceUrl)
        return {
          async read() {
            const child = views[1]?.contents
            if (!child || child.isDestroyed() || child.getURL() !== childUrl) return null
            return {
              sameSession: child.session === partition,
              cookie: (await child.session.cookies.get(cookie)).map(({ value }) => value),
              normal: (await normal.cookies.get(cookie)).map(({ value }) => value),
              other: (await other.cookies.get(cookie)).map(({ value }) => value),
              activeIsSource: tabs.state.activeTabId === source,
              count: tabs.state.tabs.length
            }
          },
          async closeSource() {
            await tabs.closeTab(source, async () => false, normal)
            return (await profile.session.cookies.get(cookie)).map(({ value }) => value)
          },
          async dispose() {
            const destroyed = views.flatMap(({ contents }) =>
              contents.isDestroyed()
                ? []
                : [new Promise<void>((resolve) => contents.once('destroyed', resolve))]
            )
            tabs.dispose()
            if (!host.isDestroyed()) host.destroy()
            await Promise.all(destroyed)
            await profile.dispose()
            await otherProfile.dispose()
          }
        }
      } catch (error) {
        tabs.dispose()
        host.destroy()
        await otherProfile.dispose()
        throw error
      }
    },
    {
      bundlePath: join(bundleDirectory, 'browsing-lifecycle.cjs'),
      sourceUrl: localPage.url,
      childUrl
    }
  )
  try {
    const source = application.windows().find((page) => page.url() === localPage.url)
    if (!source) throw new Error('Conteúdo privado indisponível.')
    await source.evaluate((url) => {
      const link = document.createElement('a')
      link.href = url
      link.textContent = 'Abrir link privado'
      document.body.append(link)
    }, childUrl)
    await source.getByRole('link', { name: 'Abrir link privado' }).click({ modifiers: ['Control'] })
    await expect
      .poll(() => scenario.evaluate(({ read }) => read()))
      .toEqual({
        sameSession: true,
        cookie: ['private'],
        normal: ['normal'],
        other: ['other'],
        activeIsSource: true,
        count: 2
      })
    expect(await scenario.evaluate(({ closeSource }) => closeSource())).toEqual(['private'])
  } finally {
    await scenario.evaluate(({ dispose }) => dispose())
    await scenario.dispose()
  }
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
