# Tarefa 32.4 — Reauditoria do sistema de múltiplas abas

**APROVADO COM RESSALVAS para iniciar a fase de design.** T32-01 e T32-02 foram corrigidos e as regressões passaram no Electron real. A reauditoria não encontrou perda de estado ao cancelar o encerramento, falha relevante de isolamento ou problema de severidade alta ou crítica nos cenários avaliados. Permanecem a instabilidade de inicialização sem causa identificada e o crescimento de memória ainda sem atribuição.

## Referência auditada

Reauditoria de 30 de novembro de 2026 na branch `dev`, com HEAD `65fd97db4650077ba137d455311266e3e38753e3` (`feat: implement TabManager infrastructure`). O build foi gerado a partir da árvore de trabalho, que já continha arquivos modificados e arquivos sem commit das tarefas 24 a 32.3.

A identificação da árvore é o SHA-256 `552a4d26a8296980bdf777f998ef4f19da053a2268b1a02947d1d09c0dd9541e`. O manifesto inicial contém 102 arquivos. O método usou a união de `git ls-files --cached` e `git ls-files --others --exclude-standard`, ordenou os caminhos e registrou uma linha por arquivo com o SHA-256 dos bytes, dois espaços e o caminho relativo, em UTF-8 com LF. O manifesto inclui os arquivos sem commit. O relatório original tem SHA-256 `e9301ba23a7768e8354fb9a51130269b0316c756483e1f4356b8324c8fc9d9dc`. [Auditoria original e revalidações](TASK-32.md)

## Achados anteriores

| Achado | Status | Evidência atual |
| --- | --- | --- |
| T32-01, perda de abas ao cancelar a saída | Corrigido e revalidado | `requestWindowClose()` coleta as decisões antes do descarte e encerra a tentativa caso uma consulta seja invalidada. No Electron real, cancelar com duas abas manteve todo o registro e os mesmos IDs nativos. Com três abas, aprovar a saída da aba de fundo e cancelar na ativa preservou seleção, ordem, fixação, histórico, formulários, rolagem e as instâncias. [Coordenação](../../src/main/tabs/tab-manager.ts#L343) · [Duas abas](../../tests/integration/audit-tabs.spec.ts#L428) · [Três abas](../../tests/integration/window-close.spec.ts#L335) |
| T32-02, tentativa de reutilizar a última sessão privada revogada | Corrigido e revalidado | A autorização registra a revogação de forma definitiva para a sessão. O `TabManager` consulta o `SessionManager` antes de criar a view. Em Electron real, a contenção preservou a partição ainda usada por outra view. Quando a última view foi destruída, a aba voltou à página inicial com nova identidade de view, partição privada sem caminho de armazenamento e sem os cookies nem o dado de `localStorage` anteriores. A reautorização e a criação sobre a sessão antiga foram rejeitadas, e o cookie da sessão normal permaneceu intacto. [Autorização](../../src/main/security/external-content.ts#L26) · [Seleção da sessão](../../src/main/sessions/session-manager.ts#L113) · [Regressão](../../tests/integration/browsing-disposal.spec.ts#L179) |
| Falha de inicialização seguida de perda de conexão com o Playwright | Risco residual documentado, causa indeterminada | A Tarefa 32.3 passou em seis inicializações isoladas, duas simultâneas com build fixo e duas execuções focadas do estresse. A abertura da interface e o teste de estresse voltaram a passar nesta reauditoria. O diagnóstico original continua sem a exceção que provocou a saída. [Investigação da Tarefa 32.3](TASK-32.md#tarefa-323--inicialização-do-electron-nos-testes) · [Inicialização](../../tests/integration/internal-interface.spec.ts#L14) |
| Crescimento de memória nas amostras curtas | Observado novamente, origem indeterminada | A memória privada agregada cresceu entre o início e o fim da execução. Os IDs dos `WebContents` retornaram ao conjunto inicial e os recursos instrumentados foram liberados. A [medição desta reauditoria](#estresse-e-métricas-observadas) não distingue cache, heap ou outras alocações nativas retidas. |

### Fechamento, descarte e segurança

- O fechamento individual continua usando o fluxo de `beforeunload` com diálogo nativo e validação do documento antes da saída. A suíte exercitou cancelamento, fechamento da aba ativa e da última aba, requisição pendente, pedidos concorrentes, descarte por contenção e respostas tardias do diálogo. O encerramento confirmado liberou as views anexadas, desanexadas e interna. [Fechamento individual](../../src/main/navigation/voluntary-close.ts#L16) · [Descarte](../../src/main/navigation/browsing-view.ts#L176) · [Regressões de fechamento](../../tests/integration/window-close.spec.ts)
- A recuperação privada manteve o ID da aba, descartou eventos da instância antiga e liberou as partições provisórias em falhas de criação ou de anexação. Fechar definitivamente a última view privada revogou e limpou sua partição. [Recuperação](../../src/main/tabs/tab-manager.ts#L571) · [Ciclo de vida em Electron real](../../tests/integration/browsing-disposal.spec.ts#L101)
- Foram aprovados os cenários de sandbox, isolamento de contexto, Node desabilitado, CSP, ausência da ponte privilegiada em páginas externas e rejeição de remetentes e payloads indevidos. A suíte também cobriu protocolos e redirecionamentos bloqueados, certificados inválidos, conteúdo misto ativo, permissões, downloads e pop-ups indevidos. [Matriz de segurança](../SECURITY.md#matriz-de-segurança) · [Interface interna](../../tests/integration/internal-interface.spec.ts) · [IPC](../../tests/integration/ipc.spec.ts) · [Conteúdo externo](../../tests/integration/external-content.spec.ts)
- Navegação por endereço, pesquisa após confirmação, histórico nativo, recarga, interrupção, erros, redirecionamentos, eventos obsoletos e prontidão após queda do renderer passaram nos testes existentes. [Navegação](../../tests/integration/navigation.spec.ts) · [Estado de navegação](../../tests/integration/navigation-state.spec.ts) · [Prontidão](../../tests/integration/internal-readiness.spec.ts)

### Funcionalidades das tarefas 23 a 31

| Tarefa | Resultado da reauditoria |
| --- | --- |
| 23 — TabManager | Registro ordenado, aba ativa, identidades, troca de instância e descarte validados. [Testes do TabManager](../../tests/unit/node/tab-manager.test.ts) |
| 24 — Criação | Criação por botão e atalho, aba vazia sem tráfego e rollback sem view órfã validados. [Criação](../../tests/integration/tabs.spec.ts#L18) |
| 25 — Alternância | Views, formulários, posição de rolagem e histórico preservados. Carga e falhas em segundo plano permaneceram na aba de origem. [Alternância](../../tests/integration/tabs.spec.ts#L208) |
| 26 — Fechamento | Fechamento individual e encerramento da janela validados com a correção do cancelamento. [Fechamento](../../tests/integration/window-close.spec.ts) |
| 27 — Títulos e favicons | SPA, texto literal, fallback, redirecionamento, atualização em segundo plano e descarte de metadados obsoletos validados. [Metadados](../../tests/integration/tab-metadata.spec.ts) |
| 28 — Reordenação | Arraste e teclado preservaram a seleção e as views. Operações concorrentes rejeitaram versões obsoletas da ordem. [Reordenação](../../tests/integration/tab-order.spec.ts) |
| 29 — Fixação | Fixação, desfixação, ordem do grupo e fechamento explícito validados. [Abas fixadas](../../tests/integration/pinned-tabs.spec.ts) |
| 30 — Reabertura | Posição e fixação restauradas em nova view. O registro mantém a entrada em caso de falha e exclui abas privadas. [Reabertura](../../tests/integration/reopen-tabs.spec.ts) · [Limite e sessões](../../tests/unit/node/tab-manager.test.ts#L127) |
| 31 — Pop-ups | Destinos validados e encaminhados como abas gerenciadas, com preservação da sessão de origem. Solicitações automáticas e repetidas foram bloqueadas conforme a política. [Pop-ups](../../tests/integration/popup-tabs.spec.ts) · [Origem privada](../../tests/integration/browsing-disposal.spec.ts#L393) |

## Estresse e métricas observadas

Ambiente Windows 11 Home 10.0.26200, Ryzen 7 5700X com 16 processadores lógicos, 15,89 GiB de RAM, Node 26.13.1, npm 11.20.0, Electron 45.5.0 e Playwright 1.65.1. Foi usada a mesma spec da auditoria, com Electron compilado, perfil descartável e fixtures HTTP em loopback. [Teste de estresse](../../tests/integration/audit-tabs.spec.ts#L213)

- Três ciclos com 20 abas adicionais por ciclo. O pico foi de 21 abas e 22 `WebContents`, com duas views anexadas. Foram feitas 50 alternâncias por ciclo, 150 no total.
- Cada ciclo manteve quatro requisições simultâneas. O fechamento da aba em carga interrompeu sua conexão e as outras três concluíram. A sequência também cancelou e confirmou `beforeunload` e reabriu tanto a aba fechada durante o carregamento quanto a aba com endereço confirmado.
- Os mesmos dois `WebContents` iniciais restaram em cada retorno ao repouso. Foram observadas 22, 44 e 66 destruições acumuladas. Nenhum dos 20 tipos de listener monitorados ficou retido nos objetos destruídos durante os ciclos. Ao fim de cada ciclo, havia um listener de atalhos em cada view anexada e zero listeners pendentes de `will-prevent-unload`.
- O teste criou mais quatro abas e fechou a janela pelo caminho nativo. O processo saiu com código 0 e os 17 PIDs amostrados no estresse da suíte completa deixaram de existir.

A CPU foi calculada pela diferença dos contadores acumulados de processos com o mesmo PID e instante de criação nas duas amostras. 100% equivale a um núcleo lógico. O agregado de working set pode contar memória compartilhada em mais de um processo. Na primeira fase, quatro dos cinco processos tinham amostras pareadas para o cálculo da CPU. [Instrumentação da spec](../../tests/integration/audit-tabs.spec.ts#L110)

| Fase na suíte completa | Janela | Processos | CPU | Working set agregado | Memória privada agregada |
| --- | ---: | ---: | ---: | ---: | ---: |
| Inicial | 605 ms | 5 | 11,3% | 412,1 MiB | 227,9 MiB |
| Alternância 1 | 127 ms | 5 | 157,1% | 436,7 MiB | 251,2 MiB |
| Quatro cargas simultâneas 1 | 616 ms | 9 | 2,0% | 792,8 MiB | 333,9 MiB |
| Após o ciclo 1 | 602 ms | 5 | 2,2% | 446,3 MiB | 262,5 MiB |
| Alternância 2 | 88 ms | 5 | 150,7% | 453,4 MiB | 268,6 MiB |
| Quatro cargas simultâneas 2 | 607 ms | 9 | 2,8% | 817,6 MiB | 353,5 MiB |
| Após o ciclo 2 | 603 ms | 5 | 1,9% | 459,1 MiB | 276,1 MiB |
| Alternância 3 | 77 ms | 5 | 145,8% | 467,9 MiB | 285,3 MiB |
| Quatro cargas simultâneas 3 | 608 ms | 9 | 2,7% | 828,4 MiB | 366,6 MiB |
| Após o ciclo 3 | 603 ms | 5 | 1,6% | 473,8 MiB | 291,9 MiB |

O aumento entre a primeira e a última amostra de memória privada foi de 64,0 MiB na suíte completa. A medição cobre três ciclos e intervalos curtos, com automação ativa. A liberação das views e dos listeners instrumentados é evidência de encerramento desses recursos. A origem do aumento de memória exige uma execução prolongada com perfis de alocação.

Na execução focada, os três ciclos repetiram as mesmas contagens de abas, views destruídas e PIDs amostrados. A memória privada agregada foi de 222,1 MiB no início, 258,7 MiB após o primeiro ciclo, 272,2 MiB após o segundo e 287,0 MiB após o terceiro. O maior valor medido foi de 361,6 MiB durante as quatro cargas simultâneas. O working set foi de 406,3 MiB no início, 468,3 MiB após o terceiro ciclo e chegou a 822,5 MiB durante as cargas. Os lotes de 50 alternâncias usaram de 135,1% a 156,4% de um núcleo lógico nas janelas instrumentadas. As duas amostragens descrevem o comportamento observado sob automação.

## Resultados dos comandos

| Comando | Resultado | Tempo total |
| --- | --- | ---: |
| `npm run lint` | Código 0, sem erros de lint | 1,55 s |
| `npm run format:check` | Código 0, formatação aprovada | 1,26 s |
| `npm run typecheck` | Código 0, três configurações TypeScript | 0,73 s |
| `npm run build` | Código 0, main, preload e renderer compilados | 0,50 s |
| `npm test` | 203 testes aprovados em 14 arquivos | 1,66 s |
| `npm run test:coverage` | 203 testes aprovados, 40,38% de cobertura de linhas, 657 de 1.627 | 1,96 s |
| `npm run test:integration` | 136 testes aprovados no Electron real, zero ignorados | 120,84 s |
| `node .\node_modules\playwright\cli.js test tests/integration/audit-tabs.spec.ts --workers=1 --retries=0` | 2 testes aprovados, diretório de saída temporário separado | 10,64 s |

A inspeção do Windows após a suíte completa e após a execução focada encontrou zero processos Electron e zero perfis temporários `nox-integration-*` residuais. A formatação foi verificada novamente após a edição da documentação. O manifesto final identificou apenas a atualização do roadmap e a inclusão deste relatório. O SHA-256 do relatório original permaneceu o mesmo.

Para repetir o estresse com um novo build, execute `npm run test:integration -- tests/integration/audit-tabs.spec.ts --retries=0` no Windows. A spec registra as métricas por fase e verifica a saída do processo.

## Novos problemas, limitações e dívidas

- **Novos problemas de produto.** A revisão e as execuções não identificaram regressões funcionais, falhas relevantes de isolamento ou novos defeitos de ciclo de vida que bloqueiem o design. A conclusão se limita à árvore auditada e às configurações exercitadas.
- **Encerramento da janela.** A coordenação depende do evento interno do Electron 45.5.0 e da semântica de ativação do Chromium para `beforeunload`. O fechamento coordenado deve ser revalidado antes de atualizar a engine. Os testes usaram interação real para disparar `beforeunload` e respostas controladas para o diálogo nativo. [Arquitetura do fechamento](../ARCHITECTURE.md#fechamento-da-janela-e-descarte-forçado)
- **Diagnóstico de inicialização.** O incidente original continua sem causa atribuída. O aviso de acesso a frame destruído foi documentado na Tarefa 32.3 após falhas induzidas do renderer, sem vínculo demonstrado com a inicialização. Processos simultâneos que recompilam o mesmo checkout ainda compartilham `out/` e, por padrão, `test-results/`. [Investigação da Tarefa 32.3](TASK-32.md#tarefa-323--inicialização-do-electron-nos-testes)
- **Medições de recursos.** Registrar alocações em uma execução prolongada para caracterizar o crescimento observado. A publicação do registro completo das abas também continua sem medição própria de custo no IPC. [Publicação do registro](../../src/main/tabs/tab-manager.ts#L479)
- **Cobertura futura.** Continuam pendentes os cenários combinados entre duas janelas autorizadas, recuperação durante troca real de seleção, integração da navegação privada à interface e descarte de abas em segundo plano. A matriz também mantém suas ressalvas de confiança TLS nativa, IPC direto de subframe no build de produção e dispositivos físicos. [Roadmap](../ROADMAP.md) · [Matriz de segurança](../SECURITY.md#matriz-de-segurança)

**Bloqueadores restantes para a fase de design.** Nenhum nos fluxos avaliados. Os riscos de inicialização e memória seguem documentados para investigação posterior.
