import { useEffect, useState } from 'react'

export function App() {
  const [version, setVersion] = useState<string>()

  useEffect(() => {
    let active = true
    void window.nox?.getAppVersion().then((response) => {
      if (active && response.ok) setVersion(response.value)
    })
    return () => {
      active = false
    }
  }, [])

  return (
    <main>
      <div className="app-heading">
        <h1>Nox Browser</h1>
        {version && <p className="app-version">Versão {version}</p>}
      </div>
    </main>
  )
}
