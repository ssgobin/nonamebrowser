import type { NavigationFailure } from '../../shared/navigation-state'

// Chromium net/base/net_error_list.h
const aborted = -3
const certificateFirst = -200
const certificateEnd = -220
const timeoutErrors = new Set([-7, -118, -803])
const dnsErrors = new Set([-105, -137])
const connectionErrors = new Set([-100, -101, -102, -103, -104, -106, -109, -324])
const blockedErrors = new Set([-20, -301, -302, -303, -311, -312])

export function classifyNavigationFailure(code: number): NavigationFailure['kind'] | null {
  if (code === aborted) return null
  if (code <= certificateFirst && code > certificateEnd) return 'certificate'
  if (timeoutErrors.has(code)) return 'timeout'
  if (dnsErrors.has(code) || (code <= -800 && code > -900)) return 'dns'
  if (connectionErrors.has(code)) return 'connection'
  if (blockedErrors.has(code)) return 'blocked'
  return 'other'
}
