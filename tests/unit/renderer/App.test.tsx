import { render, screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import { App } from '../../../src/renderer/src/App'

test('exibe Nox Browser como título principal', () => {
  render(<App />)

  const heading = screen.getByRole('heading', { level: 1 })
  expect(heading.textContent).toBe('Nox Browser')
})
