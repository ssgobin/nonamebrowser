export const developmentHost = '127.0.0.1'
export const developmentPort = 5173
export const developmentOrigin = `http://${developmentHost}:${developmentPort}`

export const internalScheme = 'nox'
export const internalHost = 'app'
export const internalEntryPath = '/index.html'
const productionOrigin = `${internalScheme}://${internalHost}`

export type InternalDocument = Readonly<{ origin: string; entryUrl: string }>

export const internalDocuments = {
  development: { origin: developmentOrigin, entryUrl: `${developmentOrigin}/` },
  production: { origin: productionOrigin, entryUrl: `${productionOrigin}${internalEntryPath}` }
} as const satisfies Record<'development' | 'production', InternalDocument>

export function matchesInternalDocument(
  origin: string | undefined,
  url: string | undefined,
  expected: InternalDocument
): boolean {
  return origin === expected.origin && url === expected.entryUrl
}

export const productionContentSecurityPolicy = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self'",
  "font-src 'self'",
  "object-src 'none'",
  "frame-src 'none'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "connect-src 'none'"
].join('; ')

export const developmentContentSecurityPolicy = productionContentSecurityPolicy.replace(
  "connect-src 'none'",
  `connect-src ws://${developmentHost}:${developmentPort}`
)
