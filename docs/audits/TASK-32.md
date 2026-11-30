# Tarefa 32 — Auditoria do sistema de múltiplas abas

**REPROVADO para iniciar a Tarefa 33.** O fechamento individual, os fluxos de navegação e o descarte sob estresse funcionaram nos cenários executados. No encerramento da janela, cancelar a saída na aba ativa pode deixar outras abas já destruídas, inclusive fora do registro de reabertura. A perda de estado ao cancelar torna o problema de ciclo de vida um bloqueador.

O parecer acima registra o estado na data da auditoria. As revalidações documentam as correções posteriores de T32-01 e T32-02. [Tarefa 32.1](#revalidação-da-tarefa-321) · [Tarefa 32.2](#revalidação-da-tarefa-322)

## Referência auditada

Auditoria de 30 de novembro de 2026, na branch `dev`, com HEAD `65fd97db4650077ba137d455311266e3e38753e3` (`feat: implement TabManager infrastructure`). O checkout já tinha alterações rastreadas e arquivos ainda sem commit das tarefas 24 a 31. O relatório se refere à árvore de trabalho usada no build, que inclui essas alterações.

O manifesto local da árvore inicial registra o `git hash-object --no-filters` de 90 arquivos em `src`, `tests`, manifests e configurações. Seu SHA-256 é `54b75979c670a89d2229f46692d04ef515CC33569A7B786EAC97D237156669D2`. Os 90 conteúdos foram reconferidos ao final. A auditoria acrescentou uma spec de integração e atualizou o roadmap.

## Estado das tarefas 23 a 31

| Tarefa | Estado | Evidência na implementação e nos testes |
| --- | --- | --- |
| 23 — Infraestrutura | Implementada e validada | O registro ordenado mantém ID lógico, sessão, view e navegação. A seleção é projetada por `ActiveNavigation` e a janela compõe as views. A suíte unitária cobre registro inicial, IDs, ordem, recuperação, callbacks tardios e descarte. [TabManager](../../src/main/tabs/tab-manager.ts#L78) · [ActiveNavigation](../../src/main/navigation/active-navigation.ts#L17) · [Testes unitários](../../tests/unit/node/tab-manager.test.ts#L402) |
| 24 — Criação | Implementada e validada | Criação com rollback e sessão normal compartilhada. Botão e Ctrl+T criam aba vazia sem requisição externa. O teste de falha confirma descarte da view incompleta. [Criação](../../src/main/tabs/tab-manager.ts#L117) · [Integração](../../tests/integration/tabs.spec.ts#L18) |
| 25 — Alternância | Implementada e validada | Somente a view selecionada ocupa a área externa. Foram testados formulário, rolagem, histórico, trocas rápidas, carregamento e falhas em segundo plano e atalhos com foco externo. [Composição e foco](../../src/main/windows/main-window.ts#L424) · [Alternância](../../tests/integration/tabs.spec.ts#L208) |
| 26 — Fechamento | Implementada, com falha no cancelamento do encerramento da janela | Seleção adjacente, fechamento individual ativo e inativo, botão, clique do meio, Ctrl+W, última aba vazia, concorrência, `beforeunload` e descarte foram exercitados. O encerramento global cancelado perde as abas que já fecharam. [Fechamento](../../src/main/tabs/tab-manager.ts#L302) · [Integração](../../tests/integration/window-close.spec.ts#L334) · [Achado reproduzido](#t32-01--média-encerramento-cancelado-perde-abas) |
| 27 — Títulos e favicons | Implementada e validada | Títulos limitados a 512 unidades UTF-16 e renderizados como texto. Favicon de mesma origem, sem credenciais, limitado a 128 KiB e convertido em pixels antes de chegar à interface. Há testes de SPA, títulos com HTML, fallback, outra origem, redirecionamento e atualização de aba inativa. [Coleta](../../src/main/navigation/page-favicon.ts#L86) · [Metadados em integração](../../tests/integration/tab-metadata.spec.ts#L137) |
| 28 — Reordenação | Implementada e validada | O main valida ID, índice, grupo e versão da ordem. Arraste e teclado preservam a seleção e as views. A suíte cobre cancelamento e operações concorrentes. [Movimentação](../../src/main/tabs/tab-manager.ts#L169) · [Integração](../../tests/integration/tab-order.spec.ts#L47) |
| 29 — Fixação | Implementada e validada | Os grupos preservam sua ordem relativa, views e seleção. O menu nativo permite fechamento explícito de aba fixada. Testes cobrem fila de fixadas, reordenação, desfixação e proteção contra fechamento comum. [Fixação](../../src/main/tabs/tab-manager.ts#L198) · [Integração](../../tests/integration/pinned-tabs.spec.ts#L44) |
| 30 — Reabertura | Implementada e validada | Registro de até 20 entradas em memória, exclusivo da sessão normal. Posição e fixação são restauradas em uma nova view, com revalidação do destino e retenção da entrada em caso de falha. O histórico começa vazio. [Restauração](../../src/main/tabs/tab-manager.ts#L219) · [Integração](../../tests/integration/reopen-tabs.spec.ts#L17) · [Limite e exclusão de sessão privada](../../tests/unit/node/tab-manager.test.ts#L127) |
| 31 — Pop-ups | Implementada e validada | A criação nativa é sempre negada. O main aceita somente destinos válidos com gesto confiável no documento atual, limita aberturas repetidas e preserva a sessão de origem. Testes exercitam primeiro e segundo plano, bloqueio de pedidos indevidos e isolamento privado. [Política de abertura](../../src/main/security/external-window-opening.ts#L48) · [Integração](../../tests/integration/popup-tabs.spec.ts#L71) · [Sessão privada](../../tests/integration/browsing-disposal.spec.ts#L179) |

## Arquitetura, segurança e concorrência

- O `TabManager` controla registro, seleção e ciclo de vida. `ActiveNavigation` ordena seleções e projeta a view ativa. Revisões de navegação só se comparam dentro da aba e instância correspondentes. O renderer se inscreve antes de solicitar o snapshot e descarta atualizações obsoletas. Eventos de fundo atualizam o registro, sem alterar os controles da aba ativa. [Registro e eventos](../../src/main/tabs/tab-manager.ts#L464) · [Contrato de navegação](../../src/shared/navigation-state.ts#L58) · [Assinatura](../../src/renderer/src/App.tsx#L23) · [Estados em integração](../../tests/integration/navigation-state.spec.ts)
- O main resolve o destino dos comandos da janela no recebimento. O IPC verifica `WebContents` registrado, frame principal, origem, documento e payload. Comandos de uma seleção antiga retornam erro em vez de serem redirecionados. Ao mudar a view, a janela transfere foco e listeners de atalhos, ajusta os limites e controla quais superfícies ficam visíveis. [Política de remetentes](../../src/main/ipc/sender-policy.ts#L14) · [Handlers](../../src/main/ipc/index.ts#L129) · [Resolução de comandos](../../src/main/navigation/active-navigation.ts#L93) · [Composição](../../src/main/windows/main-window.ts#L487) · [IPC no Electron real](../../tests/integration/ipc.spec.ts)
- Views externas recebem sandbox, isolamento de contexto, `webSecurity` e Node desabilitado, em sessões distintas da interface. Foi exercitado o bloqueio de protocolos, credenciais, redirecionamentos proibidos, certificados não confiáveis, conteúdo misto ativo, permissões, downloads e janelas indevidas. Permanecem as ressalvas da matriz para confiança TLS nativa, dispositivos físicos e IPC direto de subframe do build de produção. [Políticas externas](../../src/main/security/external-content.ts#L18) · [Matriz de segurança](../SECURITY.md#matriz-de-segurança)
- O descarte forçado invalida o diálogo e a promessa antes de liberar a view. Recuperação externa usa nova identidade de view e conserva o ID da aba lógica. A recuperação da interface mantém o conteúdo externo oculto até a confirmação do snapshot da geração atual. Foram exercitados respostas tardias, encerramento durante recuperação, falhas consecutivas e comandos durante recuperação. [Fechamento voluntário](../../src/main/navigation/voluntary-close.ts#L16) · [Descarte](../../src/main/navigation/browsing-view.ts#L176) · [Recuperação externa](../../tests/integration/browsing-recovery.spec.ts) · [Prontidão](../../tests/integration/internal-readiness.spec.ts)
- A suíte de regressão cobre omnibox, histórico nativo, navegações sucessivas, recarga, interrupção e falhas de navegação. A ordenação das abas protege contra arrastes obsoletos. Fechamentos individuais duplicados compartilham uma promessa, e fechamentos individuais de abas distintas são serializados. A janela usa um fluxo de fechamento próprio, causa do achado abaixo. [Omnibox](../../tests/integration/address-bar.spec.ts) · [Navegação](../../tests/integration/navigation.spec.ts) · [Histórico](../../tests/integration/navigation-history.spec.ts) · [Carregamento](../../tests/integration/navigation-loading.spec.ts) · [Falhas](../../tests/integration/navigation-errors.spec.ts)

## Achados e riscos

A revisão e os testes executados não identificaram problemas críticos ou de alta severidade. A reprovação decorre da perda de estado descrita em T32-01.

### T32-01 — Média. Encerramento cancelado perde abas

Em Electron real, o teste abriu duas abas. A aba de fundo estava navegada e a aba ativa tinha um rascunho protegido por `beforeunload`. Depois de solicitar o fechamento da janela e selecionar **Continuar na página**, a janela ficou aberta com uma única aba. A aba ativa conservou o rascunho. A aba de fundo desapareceu do registro, seu `WebContents` foi destruído e `reopenClosedTab()` retornou `{ ok: true, value: null }`. A spec de caracterização registra o resultado observado. [Reprodução](../../tests/integration/audit-tabs.spec.ts#L424)

`requestWindowClose()` conclui o fechamento das abas de fundo antes de consultar a ativa. A destruição voluntária no fluxo da janela retira a aba de fundo do registro sem passar pelo caminho que guarda entradas para reabertura. A ordem está documentada na arquitetura. O impacto observado é a perda da aba e de seu estado em memória apesar do cancelamento global. [Encerramento](../../src/main/tabs/tab-manager.ts#L335) · [Evento de destruição](../../src/main/tabs/tab-manager.ts#L476) · [Arquitetura](../ARCHITECTURE.md#ciclo-de-vida-das-abas)

**Correção exigida antes da próxima fase.** Fazer com que o cancelamento do encerramento preserve as abas da janela e seu estado. Validar em Electron real uma confirmação cancelada depois de já ter consultado outras abas, além do encerramento confirmado e do descarte forçado durante a confirmação.

### T32-02 — Média. Recuperação da última view privada precisa de uma regra de sessão

A revisão estática identificou que destruir o último `WebContents` de um perfil privado revoga imediatamente a sessão, enquanto a recuperação do `TabManager` tenta criar a nova view com a sessão anterior. A política de criação rejeita uma sessão revogada. Os testes em Electron real confirmam o isolamento e a revogação no fechamento da última view. A composição normal da aplicação abre abas na sessão persistente, e o cenário combinado de recuperação privada após revogação segue pendente. Definir o estado navegável que o perfil privado deve apresentar após a revogação antes de disponibilizar esse fluxo pela interface. [Sessão privada](../../src/main/sessions/session-manager.ts#L39) · [Exigência da sessão autorizada](../../src/main/security/external-content.ts#L32) · [Recuperação](../../src/main/tabs/tab-manager.ts#L562) · [Limpeza da última view privada](../../tests/integration/browsing-disposal.spec.ts#L101)

### Lacunas e dívidas técnicas

- Cobrir em Electron real comandos e eventos concorrentes entre duas janelas autorizadas e recuperação externa enquanto a seleção muda. A suíte atual verifica uma view de mesma origem sem registro, seleção obsoleta, recuperação da aba ativa e eventos de fundo. A composição dessas condições continua pendente em `04-04` e `04-05`. [IPC](../../tests/integration/ipc.spec.ts#L219) · [Recuperação](../../tests/integration/browsing-recovery.spec.ts) · [Roadmap](../ROADMAP.md#4-gerenciamento-de-abas)
- Avaliar o custo de publicar o registro completo a cada atualização de navegação e metadados. O tráfego do IPC e o tamanho dos snapshots ainda carecem de medição própria. [Publicação do registro](../../src/main/tabs/tab-manager.ts#L471)
- A abertura de links segue a política conservadora de gesto no documento principal. Fluxos de autenticação que dependem de `window.opener`, janelas especiais ou formulários com POST permanecem fora da garantia. [Limitações da abertura de janelas](../SECURITY.md#urls-novas-janelas-e-certificados)

## Estresse em Electron real

Executado em Windows 11, AMD Ryzen 7 5700X, 16 processadores lógicos e 15,89 GiB de RAM, com Node 26.13.1, Electron 45.5.0 e Playwright 1.65.1. O Playwright usou o build do aplicativo, perfil descartável e fixture HTTP em loopback. O Chromium acionou `beforeunload` após interação confiável. A spec automatizou somente a resposta ao diálogo nativo.

- Três ciclos criaram 20 abas adicionais cada. O pico de cada ciclo foi de 21 abas e 22 `WebContents`, com duas views anexadas (interface e conteúdo ativo). Foram feitas 50 alternâncias por ciclo.
- Quatro requisições ficaram simultaneamente pendentes em cada ciclo. Fechar a aba em carregamento encerrou sua conexão. As outras três concluíram após liberação das respostas pela fixture.
- Cada ciclo cancelou e confirmou o fechamento de uma aba com edição, reabriu a aba fechada durante o carregamento e reabriu a aba com URL confirmada em nova view.
- O registro nativo voltou aos mesmos dois `WebContents` iniciais ao fim de cada ciclo. Foram observadas 66 destruições. Nenhum listener dos 19 tipos monitorados permaneceu nos objetos inspecionados após a destruição. Ficou um listener de atalhos em cada uma das duas views anexadas e zero listeners de confirmação pendentes ao fim de cada ciclo.
- Após abrir outras quatro abas, fechar a janela encerrou o processo com código 0. Nenhum dos 17 PIDs observados nas amostras continuava ativo na verificação final. [Spec de estresse](../../tests/integration/audit-tabs.spec.ts#L209)

### Baseline preliminar de recursos

Valores da execução da suíte completa. Cada linha de alternância mede um lote de 50 trocas. As demais linhas cobrem janelas de aproximadamente 0,6 s. A CPU soma as diferenças de tempo acumulado dos processos com o mesmo PID e instante de criação nas duas amostras, divididas pelo tempo decorrido. 100% corresponde a um núcleo lógico. O working set agregado pode contar páginas compartilhadas em mais de um processo. [Métricas por processo](https://www.electronjs.org/docs/latest/api/app#appgetappmetrics) · [CPUUsage](https://www.electronjs.org/docs/latest/api/structures/cpu-usage) · [MemoryInfo](https://www.electronjs.org/docs/latest/api/structures/memory-info)

| Fase | Processos | CPU de um núcleo | Working set agregado | Memória privada agregada |
| --- | ---: | ---: | ---: | ---: |
| Inicial | 5 | 0,6% | 407 MiB | 226 MiB |
| Alternância 1 | 5 | 160,4% | 430 MiB | 247 MiB |
| Quatro cargas simultâneas 1 | 9 | 2,4% | 790 MiB | 333 MiB |
| Após o ciclo 1 | 5 | 0,6% | 440 MiB | 258 MiB |
| Alternância 2 | 5 | 139,4% | 447 MiB | 265 MiB |
| Quatro cargas simultâneas 2 | 9 | 1,9% | 808 MiB | 347 MiB |
| Após o ciclo 2 | 5 | 0,5% | 453 MiB | 273 MiB |
| Alternância 3 | 5 | 136,9% | 462 MiB | 283 MiB |
| Quatro cargas simultâneas 3 | 9 | 1,9% | 822 MiB | 363 MiB |
| Após o ciclo 3 | 5 | 1,3% | 468 MiB | 288 MiB |

A memória privada aumentou nos três pontos de repouso, apesar de o número e as identidades de `WebContents` voltarem ao valor inicial. A amostragem curta com automação ativa não distingue retenção em heap, cache da engine ou crescimento de outro recurso nativo. Acima de três ciclos, seriam necessárias medições prolongadas e perfis de alocação para atribuir o crescimento. A conclusão sobre listeners se limita aos eventos observados na spec.

## Validações e reprodução

| Comando | Resultado |
| --- | --- |
| `npm run lint` | Aprovado, código 0 |
| `npm run format:check` | Aprovado, código 0 |
| `npm run typecheck` | Aprovado, código 0 |
| `npm run build` | Aprovado, código 0 |
| `npm test` | 201 testes aprovados em 14 arquivos |
| `npm run test:coverage` | 201 testes aprovados. 40,67% de cobertura de linhas nos unitários, 630 de 1.549 |
| `npm run test:integration` | 132 testes aprovados no Electron real em Windows, sem testes ignorados, em 2,1 min |

Para repetir o estresse e a caracterização do cancelamento no Windows, execute `npm run test:integration -- tests/integration/audit-tabs.spec.ts`. A saída inclui os valores medidos e o estado da janela após o cancelamento.

Na primeira execução focada, o Electron saiu durante a inicialização e a conexão com o Playwright caiu. A causa ficou indeterminada. O teste de inicialização isolado, a repetição focada com dois testes e a suíte completa passaram nas execuções posteriores.

## Revalidação da Tarefa 32.1

**T32-01 corrigido.** O fechamento da janela separa consulta e descarte. O cancelamento preservou as instâncias das duas abas do achado original. Com três abas, aprovar a saída da aba fixada em segundo plano e depois cancelar na ativa preservou ordem, seleção, formulários, rolagem e histórico. O teste verificou também que os comandos concorrentes foram recusados e que listeners temporários e sessões de depuração foram removidos.

Foram aprovados lint, formatação, typecheck, build, 202 testes unitários e 133 testes de integração no Windows, além da execução focada com 13 testes. Os cenários incluem encerramento confirmado, contenção durante a decisão e resposta tardia. [Consulta nativa](../../src/main/navigation/window-close-check.ts) · [Regressão com duas abas](../../tests/integration/audit-tabs.spec.ts) · [Regressões de encerramento](../../tests/integration/window-close.spec.ts)

## Revalidação da Tarefa 32.2

A reprodução anterior à correção constatou a revogação síncrona durante `destroyed`. As duas tentativas automáticas passaram a mesma sessão revogada à fábrica de views, que rejeitou ambas. O ID da aba lógica permaneceu registrado e a view continuou ausente.

**T32-02 corrigido.** A recuperação resolve a sessão autorizada no momento da criação. Outra view viva mantém a partição privada existente em uso. Após a revogação, cada tentativa recebe uma partição privada distinta, e o retorno à página inicial não carrega o destino anterior. A view recuperada tem nova identidade. A tentativa que falha invalida e limpa a partição provisória sem views. [Resolução e limpeza](../../src/main/sessions/session-manager.ts) · [Autorização de sessões](../../src/main/security/external-content.ts) · [Testes no Electron real](../../tests/integration/browsing-disposal.spec.ts)

No Electron real, a nova partição apresentou `storagePath: null`, cookies vazios e ausência do dado de `localStorage` da partição revogada. A partição normal conservou seus cookies. A reautorização e a criação de view na partição revogada foram rejeitadas. O teste também confirmou o descarte de dois perfis provisórios em falhas consecutivas e a rejeição de um callback da instância destruída.

Lint, formatação, typecheck e build passaram. A suíte registrou 203 testes unitários e 136 testes de integração no Windows, sem testes ignorados. A execução com cobertura aprovou os 203 testes e registrou 40,38% das linhas.

Para repetir as regressões de sessões, contenção e recuperação no Windows, execute `npm run test:integration -- tests/integration/browsing-disposal.spec.ts tests/integration/browsing-recovery.spec.ts tests/integration/session-manager.spec.ts`.

## Tarefa 32.3 — Inicialização do Electron nos testes

**Falha original não reproduzida. Causa indeterminada.** A investigação de 30 de novembro de 2026 usou Windows 11, Electron 45.5.0, Playwright 1.65.1 e Node 26.13.1. A mensagem genérica de falha da auditoria e a perda de conexão do Playwright informam que a inicialização foi interrompida, mas não identificam a exceção que causou a saída.

### Execuções controladas

O build foi gerado antes das oito rodadas em série e permaneceu fixo durante elas. Cada rodada iniciou um runner independente, com um worker, zero retries e diretório de saída próprio. O teste isolado verificou o título React e a presença de uma janela nativa visível. Os tempos abaixo representam a execução completa do runner, incluindo inicialização e encerramento.

| Rodada | Duração | Resultado |
| --- | ---: | --- |
| Inicialização 1 | 1,17 s | 1 teste aprovado |
| Inicialização 2 | 1,74 s | 1 teste aprovado |
| Inicialização 3 | 1,13 s | 1 teste aprovado |
| Inicialização 4 | 1,12 s | 1 teste aprovado |
| Inicialização 5 | 1,34 s | 1 teste aprovado |
| Inicialização 6 | 2,13 s | 1 teste aprovado |
| `audit-tabs.spec.ts` 1 | 10,17 s | 2 testes aprovados |
| `audit-tabs.spec.ts` 2 | 9,37 s | 2 testes aprovados |
| Inicialização simultânea A | 1,20 s | 1 teste aprovado |
| Inicialização simultânea B | 1,15 s | 1 teste aprovado |

O par simultâneo compartilhou apenas o build de leitura e recebeu perfis, portas de loopback e saídas distintos. Todas as rodadas da tabela terminaram com código 0 e sem erros de inicialização. A consulta de processos do Windows e a inspeção das pastas temporárias encontraram zero instâncias Electron e zero perfis `nox-integration-*` antes e depois de cada rodada em série e ao fim do par. Os logs `pw:browser` registraram conexões aos dois endpoints e desconexões durante o encerramento, seguidas de saída do processo com código 0.

### Infraestrutura e risco residual

- O Playwright usa o executável fixado do Electron, com portas dinâmicas para o inspetor Node e o DevTools. A fixture cria um perfil com `mkdtemp`, valida `userData` e `sessionData` e usa uma página inicial HTTP local. A execução verifica PIDs e fecha a instância antes de remover o perfil. Se `launch()` falhar antes de devolver a instância, a fixture depende da limpeza interna do Playwright para encerrar o processo, pois ainda não recebeu a referência nem os PIDs. [Configuração](../../playwright.config.ts) · [Fixture de integração](../../tests/integration/electron.fixture.ts)
- A fixture espera a URL interna. A janela só é exibida depois que o renderer confirma a geração e a revisão do snapshot aplicado. O encerramento por falta de prontidão e a saída do startup são caminhos distintos no main. O handler de startup registra uma mensagem fixa sem código ou stack da exceção, o que limita a atribuição do erro original. [Teste de inicialização](../../tests/integration/internal-interface.spec.ts#L14) · [Prontidão no main](../../src/main/windows/main-window.ts#L203) · [Handler de startup](../../src/main/index.ts#L21)
- Cada execução do script npm recompila o mesmo `out/`, e o Playwright usa `test-results/` por padrão. Duas execuções completas no mesmo checkout podem disputar essas pastas. O teste simultâneo separou as saídas e manteve o build fixo. A hipótese de disputa de build no incidente permanece sem evidência. [Scripts](../../package.json) · [Carregamento dos arquivos compilados](../../src/main/windows/internal-ui.ts)

### Validações e observações

As specs de interface e prontidão passaram duas vezes, com 12 testes por execução e duração total de 16,71 s e 16,86 s pelo script npm. Ambas registraram as falhas de renderer induzidas pelos testes e o aviso `Frame property was accessed after it navigated or was destroyed` no cenário que invalida uma geração após a segunda falha. O teste confirmou a rejeição da mensagem antiga e concluiu a recuperação. O aviso ocorreu depois da inicialização da janela e ficou restrito a esse cenário nas execuções registradas. A verificação final encontrou zero processos e zero perfis residuais. [Cenário de recuperação](../../tests/integration/internal-readiness.spec.ts#L255)

Lint, formatação, typecheck e build passaram. Os 203 testes unitários foram aprovados. Os registros locais da investigação incluem os tempos, códigos de saída e logs de inicialização. A instabilidade descrita na Tarefa 32 permanece em aberto.

Para repetir as medições sem reconstruir o build entre rodadas, execute `npm run build` e use o runner local com `DEBUG=pw:browser`, `--workers=1`, `--retries=0` e um `--output` distinto por execução. Selecione `tests/integration/internal-interface.spec.ts --grep "inicia o Electron compilado"` ou `tests/integration/audit-tabs.spec.ts`. A investigação deixou a aplicação, os testes e seus limites de tempo intactos.
