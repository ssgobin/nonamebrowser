import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { app, protocol, type Session } from 'electron'
import {
  developmentOrigin,
  internalDocuments,
  internalEntryPath,
  internalHost,
  internalScheme,
  productionContentSecurityPolicy,
  type InternalDocument
} from '../../shared/internal-ui'

const rendererDirectory = join(__dirname, '../renderer')

export function registerInternalScheme(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: internalScheme, privileges: { standard: true, secure: true, supportFetchAPI: true } }
  ])
}

export function prepareInternalUi(rendererSession: Session): InternalDocument {
  if (!app.isPackaged && import.meta.env.DEV) {
    if (process.env.ELECTRON_RENDERER_URL !== developmentOrigin) {
      throw new Error('O servidor da interface deve usar a origem de desenvolvimento configurada.')
    }

    return internalDocuments.development
  }

  rendererSession.protocol.handle(internalScheme, serveInternalAsset)
  return internalDocuments.production
}

async function serveInternalAsset(request: Request): Promise<Response> {
  const url = new URL(request.url)

  if (request.method !== 'GET' || url.host !== internalHost || url.username || url.password) {
    return new Response(null, { status: 404 })
  }

  const assetPath = url.pathname
  const isEntryPage = assetPath === internalEntryPath

  if (!isEntryPage && !/^\/assets\/[\w-]+-[\w-]+\.(js|css)$/.test(assetPath)) {
    return new Response(null, { status: 404 })
  }

  const contentType = isEntryPage
    ? 'text/html'
    : assetPath.endsWith('.js')
      ? 'text/javascript'
      : 'text/css'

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
