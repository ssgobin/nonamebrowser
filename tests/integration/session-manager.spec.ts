import { isAbsolute, relative, resolve, sep } from 'node:path'
import { expect } from '@playwright/test'
import type { ElectronApplication } from '@playwright/test'
import type { Session, WebContents } from 'electron'
import type { SessionManager as SessionManagerType } from '../../src/main/sessions/session-manager'
import { test } from './electron.fixture'

test('isola cookies e armazenamento por partição e limpa somente a sessão privada encerrada', async ({
  application,
  interfacePage,
  localPage
}) => {
  const result = await application.evaluate(
    async (
      { app, session, webContents, WebContentsView },
      { modulePath, documentUrl, fixtureUrl }
    ) => {
      const modules = process.getBuiltinModule('node:module')
      if (!modules) throw new Error('O Electron não disponibilizou o carregador de módulos.')
      const { SessionManager } = modules.createRequire(modulePath)(modulePath) as {
        SessionManager: typeof SessionManagerType
      }
      const manager = new SessionManager(session.fromPartition)
      const internal = webContents
        .getAllWebContents()
        .find((view) => view.getURL() === documentUrl)?.session
      if (!internal) throw new Error('A sessão da interface interna não foi encontrada.')

      const normal = manager.getNormalSession()
      const firstPrivate = manager.createPrivateSession()
      const secondPrivate = manager.createPrivateSession()
      const firstSession = firstPrivate.session
      const secondSession = secondPrivate.session
      const views = new Set<WebContents>()

      async function openView(
        partition: Session,
        profile?: ReturnType<SessionManagerType['createPrivateSession']>
      ) {
        const { webContents: contents } = new WebContentsView({
          webPreferences: {
            session: partition,
            sandbox: true,
            contextIsolation: true,
            nodeIntegration: false,
            webSecurity: true
          }
        })
        views.add(contents)
        profile?.trackWebContents(contents)
        await contents.loadURL(fixtureUrl)
        return contents
      }

      async function closeView(view: WebContents): Promise<void> {
        if (view.isDestroyed()) return
        await new Promise<void>((resolve) => {
          view.once('destroyed', resolve)
          view.close()
        })
      }

      async function save(view: WebContents, marker: string): Promise<void> {
        await view.session.cookies.set({
          url: fixtureUrl,
          name: 'scope',
          value: marker,
          expirationDate: Date.now() / 1000 + 3600
        })
        await view.executeJavaScript(`(async () => {
          const marker = ${JSON.stringify(marker)}
          localStorage.setItem('scope', marker)
          const cache = await caches.open('scope')
          await cache.put('/partition-marker', new Response(marker))
        })()`)
      }

      function read(view: WebContents): Promise<unknown> {
        return view.executeJavaScript(
          `(async () => {
            const cached = await caches.match('/partition-marker')
            return {
              cookie: document.cookie, storage: localStorage.getItem('scope'),
              cached: cached ? await cached.text() : null
            }
          })()`
        )
      }

      try {
        const normalView = await openView(normal)
        const normalPeer = await openView(manager.getNormalSession())
        const internalProbe = await openView(internal)
        const privateView = await openView(firstSession, firstPrivate)
        const privatePeer = await openView(firstSession, firstPrivate)
        const otherPrivate = await openView(secondSession, secondPrivate)

        await save(normalView, 'normal')
        await save(internalProbe, 'internal')
        await save(privateView, 'first-private')
        await save(otherPrivate, 'second-private')
        normal.flushStorageData()
        await normal.cookies.flushStore()

        const initial = await Promise.all(
          [normalView, normalPeer, internalProbe, privateView, privatePeer, otherPrivate].map(read)
        )
        await closeView(privateView)
        const stillOpen = await read(privatePeer)
        await closeView(privatePeer)

        // Verify that the destruction event already retired the profile before awaiting cleanup.
        let retired = false
        try {
          void firstPrivate.session
        } catch {
          retired = true
        }
        await firstPrivate.dispose()

        // Use the old native handle only to check that Electron removed its data.
        const cleared = await read(await openView(firstSession))
        const preserved = await Promise.all([normalPeer, internalProbe, otherPrivate].map(read))
        const isolated =
          new Set([session.defaultSession, internal, normal, firstSession, secondSession]).size ===
          5
        const protocolHidden = await Promise.all(
          [normal, firstSession, secondSession].map(async (partition) => {
            try {
              await partition.fetch(documentUrl)
              return false
            } catch {
              return true
            }
          })
        )

        return {
          initial,
          stillOpen,
          retired,
          cleared,
          preserved,
          isolated,
          protocolHidden,
          sessionData: app.getPath('sessionData'),
          storagePath: normal.storagePath,
          persistence: [internal, normal, firstSession, secondSession].map((partition) =>
            partition.isPersistent()
          ),
          memoryPaths: [internal, firstSession, secondSession].map(
            (partition) => partition.storagePath
          )
        }
      } finally {
        await Promise.all([...views].map(closeView))
        await Promise.all([firstPrivate.dispose(), secondPrivate.dispose()])
      }
    },
    {
      modulePath: resolve('src/main/sessions/session-manager.ts'),
      documentUrl: interfacePage.url(),
      fixtureUrl: localPage.url
    }
  )

  const normal = { cookie: 'scope=normal', storage: 'normal', cached: 'normal' }
  const internal = { cookie: 'scope=internal', storage: 'internal', cached: 'internal' }
  const first = { cookie: 'scope=first-private', storage: 'first-private', cached: 'first-private' }
  const second = {
    cookie: 'scope=second-private',
    storage: 'second-private',
    cached: 'second-private'
  }
  expect(result).toMatchObject({
    initial: [normal, normal, internal, first, first, second],
    stillOpen: first,
    retired: true,
    cleared: { cookie: '', storage: null, cached: null },
    preserved: [normal, internal, second],
    isolated: true,
    protocolHidden: [true, true, true],
    persistence: [false, true, false, false],
    memoryPaths: [null, null, null]
  })
  expect(result.storagePath).toBeTruthy()
  const sessionPath = relative(result.sessionData, result.storagePath ?? '')
  expect(sessionPath).not.toBe('')
  expect(isAbsolute(sessionPath)).toBe(false)
  expect(sessionPath.split(sep)[0]).not.toBe('..')
  expect(localPage.requests()).toBeGreaterThan(0)
})

async function readNormalProfile(
  application: ElectronApplication,
  fixtureUrl: string,
  seed: boolean
): Promise<unknown> {
  return application.evaluate(
    async ({ session, WebContentsView }, options) => {
      const modules = process.getBuiltinModule('node:module')
      if (!modules) throw new Error('O Electron não disponibilizou o carregador de módulos.')
      const { SessionManager } = modules.createRequire(options.modulePath)(options.modulePath) as {
        SessionManager: typeof SessionManagerType
      }
      const normal = new SessionManager(session.fromPartition).getNormalSession()
      const { webContents: view } = new WebContentsView({
        webPreferences: {
          session: normal,
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false
        }
      })

      try {
        await view.loadURL(options.fixtureUrl)
        if (options.seed) {
          await normal.cookies.set({
            url: options.fixtureUrl,
            name: 'persisted',
            value: 'normal',
            expirationDate: Date.now() / 1000 + 3600
          })
          await view.executeJavaScript("localStorage.setItem('persisted', 'normal')")
          normal.flushStorageData()
          await normal.cookies.flushStore()
        }
        return (await view.executeJavaScript(
          "({ cookie: document.cookie, storage: localStorage.getItem('persisted') })"
        )) as unknown
      } finally {
        await new Promise<void>((resolve) => {
          view.once('destroyed', resolve)
          view.close()
        })
      }
    },
    { modulePath: resolve('src/main/sessions/session-manager.ts'), fixtureUrl, seed }
  )
}

test('preserva cookies e localStorage normais após reiniciar o Electron', async ({
  runApplication,
  localPage
}) => {
  const expected = { cookie: 'persisted=normal', storage: 'normal' }

  await runApplication(async (application) => {
    expect(await readNormalProfile(application, localPage.url, true)).toEqual(expected)
  })
  await runApplication(async (application) => {
    expect(await readNormalProfile(application, localPage.url, false)).toEqual(expected)
  })
})
