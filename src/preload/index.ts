if (!process.sandboxed || !process.contextIsolated || !process.isMainFrame) {
  throw new Error('O preload interno exige sandbox e isolamento de contexto no frame principal.')
}
