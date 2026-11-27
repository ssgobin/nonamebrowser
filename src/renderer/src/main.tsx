import { createRoot } from 'react-dom/client'
import { App } from './App'

const container = document.getElementById('root')

if (!container) {
  throw new Error('O elemento raiz da interface está ausente.')
}

createRoot(container).render(<App />)
