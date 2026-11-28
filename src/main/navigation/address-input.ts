import { isIP } from 'node:net'
import { parseExternalNavigationUrl } from '../security/external-content'

type AddressInput =
  { kind: 'empty' } | { kind: 'blocked' } | { kind: 'url' | 'search'; url: string }

const domainLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i
const bareLocalhost = /^localhost\.?(?::|$)/i
const edgeWhitespaceOrControl = /[\s\p{Cc}]/u
const controlCharacter = /\p{Cc}/u

function normalizeAddressInput(input: string): string | null {
  let start = 0
  let end = input.length
  // Inclui os controles C0 que o parser WHATWG remove das extremidades.
  while (start < end && edgeWhitespaceOrControl.test(input[start])) start += 1
  while (end > start && edgeWhitespaceOrControl.test(input[end - 1])) end -= 1

  const value = input.slice(start, end)
  // Recusa controles internos, inclusive os que o parser eliminaria ao analisar uma URL.
  return controlCharacter.test(value) ? null : value
}

function webAddress(url: URL | null): AddressInput {
  return url ? { kind: 'url', url: url.href } : { kind: 'blocked' }
}

function searchAddress(query: string): AddressInput {
  const url = new URL('https://duckduckgo.com/')
  url.searchParams.set('q', query)
  return { kind: 'search', url: url.href }
}

export function interpretAddressInput(input: string): AddressInput {
  const value = normalizeAddressInput(input)
  if (value === null) return { kind: 'blocked' }
  if (!value) return { kind: 'empty' }

  const scheme = /^[a-z][a-z\d+.-]*(\s*):/i.exec(value)
  if (scheme) {
    if (scheme[1]) return { kind: 'blocked' }

    const suffix = value.slice(scheme[0].length)
    if (suffix.startsWith('//')) return webAddress(parseExternalNavigationUrl(value))
    // Uma porta numérica também pode seguir um host sem protocolo.
    if (!/^\d+(?:[/?#]|$)/.test(suffix)) return { kind: 'blocked' }
  }

  if (/^(?:[\\/]|\.{1,2}[\\/])/.test(value)) return { kind: 'blocked' }

  const authority = value.split(/[/?#]/, 1)[0]
  if (/\s/u.test(authority)) return scheme ? { kind: 'blocked' } : searchAddress(value)
  if (authority.includes('\\') || authority.indexOf('@') > 0) return { kind: 'blocked' }

  const domainHint = authority.replace(/^\.|\.$/g, '')
  const looksLikeHost =
    domainHint.includes('.') || bareLocalhost.test(authority) || authority.startsWith('[')
  if (!looksLikeHost) return scheme ? { kind: 'blocked' } : searchAddress(value)

  const url = parseExternalNavigationUrl(`https://${value}`)
  if (!url || authority.includes('@')) return { kind: 'blocked' }

  const hostname = url.hostname.replace(/\.$/, '')
  const ip = isIP(hostname.startsWith('[') ? hostname.slice(1, -1) : hostname)
  const loopback =
    hostname === 'localhost' || hostname === '[::1]' || (ip === 4 && hostname.startsWith('127.'))
  if (loopback) return webAddress(parseExternalNavigationUrl(`http://${value}`))

  const labels = hostname.split('.')
  const domain =
    hostname.length <= 253 && labels.length >= 2 && labels.every((label) => domainLabel.test(label))
  return webAddress(ip !== 0 || domain ? url : null)
}
