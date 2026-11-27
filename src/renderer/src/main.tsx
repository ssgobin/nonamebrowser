import { createRoot } from 'react-dom/client'

function App() {
  return (
    <main>
      <h1>Nox Browser</h1>
    </main>
  )
}

const container = document.getElementById('root')

if (!container) {
  throw new Error('O elemento raiz da interface está ausente.')
}

createRoot(container).render(<App />)
