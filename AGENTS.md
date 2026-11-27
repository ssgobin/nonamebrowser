# Nox Browser

O Nox Browser é um navegador desktop para Windows com foco em minimalismo visual, desempenho com baixo consumo de recursos e privacidade e segurança por padrão. A stack inicial é Electron, React, TypeScript e Electron Vite.

## Escopo e implementação

- Implemente somente o escopo da tarefa solicitada. Nunca antecipe funcionalidades futuras.
- Consulte a documentação existente antes de implementar.
- Use TypeScript com `strict` habilitado.
- Priorize código modular, reutilizável e de fácil manutenção.
- Evite dependências desnecessárias.
- Use serviços externos ou telemetria somente com autorização.
- Não use mocks como substitutos de funcionalidades reais.
- Preserve as funcionalidades existentes.

## Segurança e desempenho

- Mantenha ativos os mecanismos de segurança do Electron.
- Mantenha `nodeIntegration` desabilitado e `contextIsolation` e `sandbox` habilitados.
- Use IPC restrito, tipado e validado.
- Nunca exponha APIs privilegiadas a páginas externas.
- Não ignore erros de certificados.
- Não comprometa a segurança em troca de desempenho.
- Só afirme ganhos de desempenho quando houver benchmarks que os sustentem.

## Validação e encerramento

- Execute os testes, o lint e o typecheck disponíveis ao finalizar cada tarefa.
- Informe os arquivos modificados, as decisões técnicas, as limitações e as instruções de validação.
- Não faça commits automaticamente.
- Aguarde autorização antes de iniciar outra tarefa.
