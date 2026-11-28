import { fireEvent, render, screen } from '@testing-library/react'
import { expect, test, vi } from 'vitest'
import { NavigationError } from '../../../src/renderer/src/NavigationError'

test('mostra o endereço como texto e oferece as ações aplicáveis à falha', () => {
  const retry = vi.fn()
  const back = vi.fn()
  const url = 'https://example.test/?q=<b>leitura</b>'
  const { container } = render(
    <NavigationError
      failure={{ kind: 'certificate', url }}
      isLoading={false}
      canGoBack
      onRetry={retry}
      onGoBack={back}
    />
  )

  expect(screen.getByRole('heading', { name: 'Certificado de segurança inválido' })).toBeDefined()
  expect(screen.getByText(url)).toBeDefined()
  expect(container.querySelector('b')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Tentar novamente' }))
  fireEvent.click(screen.getByRole('button', { name: 'Voltar à página anterior' }))
  expect(retry).toHaveBeenCalledOnce()
  expect(back).toHaveBeenCalledOnce()
})

test('esconde ações quando a view foi encerrada e não há destino anterior', () => {
  render(
    <NavigationError
      failure={{ kind: 'unavailable', url: 'https://example.test/' }}
      isLoading={false}
      canGoBack={false}
      onRetry={vi.fn()}
      onGoBack={vi.fn()}
    />
  )
  expect(screen.queryByRole('button')).toBeNull()
})

test('oferece restauração da navegação sem repetir o destino contido', () => {
  const restore = vi.fn()
  const retry = vi.fn()
  render(
    <NavigationError
      failure={{ kind: 'contained', url: null }}
      isLoading={false}
      canGoBack={false}
      onRetry={retry}
      onGoBack={vi.fn()}
      onRestore={restore}
    />
  )

  expect(screen.getByRole('heading', { name: 'Página encerrada por segurança' })).toBeDefined()
  expect(screen.queryByRole('button', { name: 'Tentar novamente' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Restaurar navegação' }))
  expect(restore).toHaveBeenCalledOnce()
  expect(retry).not.toHaveBeenCalled()
})
