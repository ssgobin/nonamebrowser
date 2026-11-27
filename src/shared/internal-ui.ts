export const developmentHost = '127.0.0.1'
export const developmentPort = 5173
export const developmentOrigin = `http://${developmentHost}:${developmentPort}`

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
