import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { app, protocol, session } from 'electron'
import { developmentOrigin, productionContentSecurityPolicy } from '../../shared/internal-ui'

const scheme = 'nox'
const host = 'app'
const entryPage = `${scheme}://${host}/index.html`
const rendererDirectory = join(__dirname, '../renderer')

export function registerInternalScheme(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme, privileges: { standard: true, secure: true, supportFetchAPI: true } }
  ])
}

export function prepareInternalUi(): { rendererSession: Electron.Session; entryUrl: string } {
  const rendererSession = session.fromPartition('nox-internal')

  rendererSession.setPermissionCheckHandler(() => false)
  rendererSession.setPermissionRequestHandler((_contents, _permission, respond) => respond(false))
  rendererSession.setDisplayMediaRequestHandler((_request, respond) => respond(null))
  rendererSession.setDevicePermissionHandler(() => false)
  rendererSession.on('will-download', (event) => event.preventDefault())

  if (!app.isPackaged && import.meta.env.DEV) {
    if (process.env.ELECTRON_RENDERER_URL !== developmentOrigin) {
      throw new Error('O servidor da interface deve usar a origem de desenvolvimento configurada.')
    }

    return { rendererSession, entryUrl: `${developmentOrigin}/` }
  }

  rendererSession.protocol.handle(scheme, serveInternalAsset)
  return { rendererSession, entryUrl: entryPage }
}

async function serveInternalAsset(request: Request): Promise<Response> {
  const url = new URL(request.url)

  if (request.method !== 'GET' || url.host !== host || url.username || url.password) {
    return new Response(null, { status: 404 })
  }

  const assetPath = url.pathname
  const isEntryPage = assetPath === '/index.html'

  if (!isEntryPage && !/^\/assets\/[\w-]+-[\w-]+\.(js|css)$/.test(assetPath)) {
    return new Response(null, { status: 404 })
  }

  const contentType = isEntryPage
    ? 'text/html'
    : assetPath.endsWith('.js') ? 'text/javascript' : 'text/css'

  try {
    const contents = await readFile(join(rendererDirectory, assetPath.slice(1)))
    return new Response(new Uint8Array(contents), {
      headers: {
        'Content-Type': `${contentType}; charset=utf-8`,
        'Content-Security-Policy': productionContentSecurityPolicy,
        'X-Content-Type-Options': 'nosniff'
      }
    })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return new Response(null, { status: 404 })
    }

    throw error
  }
}
