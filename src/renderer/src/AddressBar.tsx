import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import type { AddressSubmissionResponse, NoxApi } from '../../shared/ipc'

type AddressBarProps = {
  currentUrl: string
  autoFocus?: boolean
  selectionVersion?: number
  // eslint-disable-next-line no-unused-vars -- A janela associa a seleção esperada ao envio.
  submitAddress?: (input: string) => Promise<AddressSubmissionResponse>
  onFocusAddressBar?: NoxApi['onFocusAddressBar']
}

export function AddressBar({
  currentUrl,
  autoFocus,
  selectionVersion,
  submitAddress,
  onFocusAddressBar
}: AddressBarProps) {
  const input = useRef<HTMLInputElement>(null)
  const revision = useRef(0)
  const [draft, setDraft] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const errorId = useId()
  const value = draft ?? currentUrl

  useLayoutEffect(() => {
    revision.current += 1
  }, [selectionVersion])

  useEffect(() => {
    return onFocusAddressBar?.(() => {
      input.current?.focus()
      input.current?.select()
    })
  }, [onFocusAddressBar])

  function edit(next: string | null): void {
    revision.current += 1
    setDraft(next)
    setError(null)
  }

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    const request = ++revision.current
    if (!submitAddress) return

    setError(null)
    const response = await submitAddress(value)
    if (revision.current !== request) return

    if (
      response.ok ||
      response.error.code === 'NAVIGATION_SUPERSEDED' ||
      response.error.code === 'NAVIGATION_CANCELLED' ||
      response.error.code === 'NAVIGATION_FAILED'
    ) {
      setDraft(null)
    } else {
      setError(response.error.message)
    }
  }

  return (
    <form className="address-bar" onSubmit={(event) => void submit(event)}>
      <input
        ref={input}
        aria-label="Endereço ou pesquisa"
        aria-invalid={Boolean(error)}
        aria-describedby={error ? errorId : undefined}
        autoFocus={autoFocus}
        autoComplete="off"
        dir="ltr"
        inputMode="url"
        placeholder="Digite um endereço ou uma pesquisa"
        spellCheck={false}
        value={value}
        onChange={(event) => edit(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault()
            edit(null)
          }
        }}
      />
      {error && (
        <p id={errorId} role="alert">
          {error}
        </p>
      )}
    </form>
  )
}
