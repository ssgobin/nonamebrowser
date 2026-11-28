import { useId } from 'react'
import type { NavigationFailure } from '../../shared/navigation-state'

const copy = {
  dns: [
    'Servidor não encontrado',
    'Confira se o endereço está correto e se você tem acesso à internet.'
  ],
  connection: [
    'Não foi possível conectar ao site',
    'Confira sua conexão ou tente novamente em instantes.'
  ],
  timeout: ['O site demorou para responder', 'Confira sua conexão e tente novamente.'],
  certificate: [
    'Certificado de segurança inválido',
    'O Nox bloqueou a conexão. Verifique se o endereço está correto.'
  ],
  blocked: [
    'Navegação bloqueada',
    'O destino solicitado pela página foi bloqueado pelas regras de segurança do Nox.'
  ],
  other: [
    'Não foi possível carregar a página',
    'Tente abrir a página novamente ou volte à página anterior.'
  ],
  crash: ['O processo da página foi encerrado', 'Tente carregar a página novamente.'],
  contained: ['Página encerrada por segurança', 'O Nox bloqueou o destino e encerrou a página.'],
  unavailable: ['A página ficou indisponível', 'O conteúdo desta janela foi encerrado.']
} satisfies Record<NavigationFailure['kind'], [string, string]>

type NavigationErrorProps = {
  failure: NavigationFailure
  isLoading: boolean
  canGoBack: boolean
  onRetry(): void
  onGoBack(): void
  onRestore?(): void
}

export function NavigationError({
  failure,
  isLoading,
  canGoBack,
  onRetry,
  onGoBack,
  onRestore
}: NavigationErrorProps) {
  const titleId = useId()
  const [title, description] = copy[failure.kind]

  return (
    <section className="navigation-error" aria-labelledby={titleId}>
      <div role="alert">
        <h2 id={titleId}>{title}</h2>
        <p>{description}</p>
        {failure.url && (
          <p className="navigation-error-url">
            <bdi dir="ltr">{failure.url}</bdi>
          </p>
        )}
      </div>
      <div className="navigation-error-actions">
        {failure.url && failure.kind !== 'unavailable' && failure.kind !== 'contained' && (
          <button type="button" onClick={onRetry} disabled={isLoading}>
            Tentar novamente
          </button>
        )}
        {onRestore && (
          <button type="button" onClick={onRestore}>
            Restaurar navegação
          </button>
        )}
        {canGoBack && (
          <button type="button" onClick={onGoBack}>
            Voltar à página anterior
          </button>
        )}
      </div>
    </section>
  )
}
