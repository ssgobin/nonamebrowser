import type { Session } from 'electron'
import { ipcChannels } from '../shared/ipc.ts'

const events = {
  startupFailed: ['error', 'Falha ao iniciar o Nox Browser.'],
  ipcFailed: ['error', 'Falha ao processar a operação IPC.'],
  interfaceRecoveryFailed: ['error', 'A interface interna não pôde ser recuperada.'],
  recoveryNoticeFailed: ['error', 'Falha ao exibir o aviso de recuperação.'],
  interfaceRendererGone: ['warn', 'O renderer interno foi encerrado inesperadamente.'],
  preloadFailed: ['error', 'Falha ao carregar o preload interno.'],
  interfaceConsoleError: ['error', 'Erro no console da interface interna.'],
  windowCloseCheckFailed: ['warn', 'Não foi possível consultar a página para encerrar a janela.'],
  browsingRecoveryFailed: ['warn', 'Não foi possível recriar a view de navegação.'],
  tabLinkOpenFailed: ['warn', 'Não foi possível abrir o link em uma aba.'],
  browsingRendererGone: ['warn', 'O renderer da view de navegação foi encerrado.']
} as const

const allowedChannels = new Set<string>(Object.values(ipcChannels))
const allowedRendererReasons = new Set<string>([
  'clean-exit',
  'abnormal-exit',
  'killed',
  'crashed',
  'oom',
  'launch-failed',
  'integrity-failure',
  'memory-eviction'
])

type SafeDetails = { channel?: string; reason?: string; exitCode?: number; failures?: number }

function sanitizeDetails(input: unknown): SafeDetails {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return {}

  // Aceita apenas campos diagnósticos conhecidos. Texto livre, erros e URLs são descartados por inteiro.
  const { channel, reason, exitCode, failures } = input as Record<string, unknown>
  const safe: SafeDetails = {}
  if (typeof channel === 'string' && allowedChannels.has(channel)) safe.channel = channel
  if (typeof reason === 'string' && allowedRendererReasons.has(reason)) safe.reason = reason
  if (typeof exitCode === 'number' && Number.isSafeInteger(exitCode)) safe.exitCode = exitCode
  if (typeof failures === 'number' && Number.isSafeInteger(failures) && failures >= 0)
    safe.failures = failures
  return safe
}

export function logDiagnostic(
  event: Exclude<keyof typeof events, 'browsingRendererGone'>,
  details?: unknown
): void {
  writeDiagnostic(event, details)
}

export function logBrowsingRendererGone(
  session: Pick<Session, 'isPersistent'>,
  details: unknown
): void {
  if (session.isPersistent()) writeDiagnostic('browsingRendererGone', details)
}

function writeDiagnostic(event: keyof typeof events, details: unknown): void {
  const [level, message] = events[event]
  const safe = sanitizeDetails(details)
  if (Object.keys(safe).length > 0) console[level](message, safe)
  else console[level](message)
}
