import { act, fireEvent, render, screen } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { expect, test, vi } from 'vitest'
import { AddressBar } from '../../../src/renderer/src/AddressBar'
import { ipcFailure, type AddressSubmissionResponse } from '../../../src/shared/ipc'

type SubmitAddress = NonNullable<ComponentProps<typeof AddressBar>['submitAddress']>

function addressInput(): HTMLInputElement {
  const input = screen.getByRole('textbox', { name: 'Endereço ou pesquisa' })
  if (!(input instanceof HTMLInputElement)) throw new Error('O campo de endereço está ausente.')
  return input
}

function submit(input: HTMLInputElement): void {
  if (!input.form) throw new Error('O campo precisa estar associado ao formulário.')
  fireEvent.submit(input.form)
}

test('mantém o rascunho durante uma atualização e restaura o endereço em Escape', () => {
  const { rerender } = render(<AddressBar currentUrl="https://example.test/initial" />)
  const input = addressInput()
  fireEvent.change(input, { target: { value: 'rascunho' } })

  rerender(<AddressBar currentUrl="https://example.test/confirmed#section" />)
  expect(input.value).toBe('rascunho')
  fireEvent.keyDown(input, { key: 'Escape' })
  expect(input.value).toBe('https://example.test/confirmed#section')
})

test('envia a entrada apenas após confirmar e mostra o erro retornado pelo main', async () => {
  const submitAddress = vi.fn<SubmitAddress>().mockResolvedValue(ipcFailure('INVALID_URL'))
  render(<AddressBar currentUrl="https://example.test/" submitAddress={submitAddress} />)
  const input = addressInput()
  fireEvent.change(input, { target: { value: 'javascript:alert(1)' } })
  expect(submitAddress).not.toHaveBeenCalled()
  submit(input)

  expect((await screen.findByRole('alert')).textContent).toBe(
    ipcFailure('INVALID_URL').error.message
  )
  expect(submitAddress).toHaveBeenCalledExactlyOnceWith('javascript:alert(1)')
})

test('envia a entrada original e preserva uma edição iniciada durante a carga', async () => {
  const load = Promise.withResolvers<AddressSubmissionResponse>()
  const submitAddress = vi.fn<SubmitAddress>(() => load.promise)
  render(<AddressBar currentUrl="https://example.test/" submitAddress={submitAddress} />)
  const input = addressInput()
  fireEvent.change(input, { target: { value: 'example.test/first' } })
  submit(input)
  expect(submitAddress).toHaveBeenCalledExactlyOnceWith('example.test/first')

  fireEvent.change(input, { target: { value: 'example.test/next' } })
  await act(async () => {
    load.resolve(ipcFailure('NAVIGATION_FAILED'))
  })
  expect(input.value).toBe('example.test/next')
  expect(screen.queryByRole('alert')).toBeNull()
})

test('preserva o texto quando a resposta pertence à seleção anterior', async () => {
  const load = Promise.withResolvers<AddressSubmissionResponse>()
  const submitAddress = vi.fn<SubmitAddress>(() => load.promise)
  const { rerender } = render(
    <AddressBar
      currentUrl="https://example.test/"
      selectionVersion={1}
      submitAddress={submitAddress}
    />
  )
  const input = addressInput()
  fireEvent.change(input, { target: { value: 'example.test/pendente' } })
  submit(input)

  rerender(
    <AddressBar
      currentUrl="https://example.test/nova"
      selectionVersion={2}
      submitAddress={submitAddress}
    />
  )
  await act(async () => {
    load.resolve(ipcFailure('NAVIGATION_SUPERSEDED'))
  })

  expect(input.value).toBe('example.test/pendente')
  expect(screen.queryByRole('alert')).toBeNull()
})
