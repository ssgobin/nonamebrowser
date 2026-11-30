# Arquitetura técnica do Nox Browser

A arquitetura atende aos requisitos do Nox Browser para Windows. O Electron fornece o Chromium e organiza a aplicação em main, preload e renderer. React implementa a interface interna. TypeScript com `strict` habilitado cobre todos os processos, os contratos e os testes. Electron Vite configura as três entradas de build e npm gerencia dependências e comandos do projeto. [PRD do Nox Browser](PRD.md)

## Estrutura de diretórios proposta

```text
src/
  main/
    windows/
    tabs/
    navigation/
    sessions/
    permissions/
    downloads/
    persistence/
    ipc/
  preload/
  renderer/
  shared/
tests/
  unit/
  integration/
  e2e/
```

Os diretórios descrevem responsabilidades. Cada módulo deve surgir quando houver uma tarefa autorizada que precise dele. A configuração do Electron Vite e os manifestos do npm ficam na raiz quando o projeto for inicializado.

## Processos e responsabilidades

| Área | Responsabilidade |
| --- | --- |
| `main` | Inicializar o Electron, compor os módulos, registrar políticas antes de carregar conteúdo e coordenar o encerramento. Concentrar o acesso a disco, janelas, sessões e demais recursos privilegiados. |
| `main/windows` | Criar janelas, carregar a interface interna e manter o registro de seus `WebContents` autorizados. Compor as views nativas, aplicar limites de layout e coordenar foco e atalhos quando o conteúdo web estiver focado. |
| `main/tabs` | Manter um `TabManager` por janela com o registro ordenado de abas, suas sessões, views e estados de navegação. Coordenar o ciclo de vida das views e manter uma única seleção por meio de `ActiveNavigation`. |
| `main/navigation` | Interpretar entradas de endereço, aplicar a política de destinos e redirecionamentos e operar o histórico de navegação da aba. Resolver pesquisas somente após a confirmação da consulta e com um provedor previamente autorizado. |
| `main/sessions` | Selecionar partições, configurar cada sessão antes da primeira navegação e coordenar a instalação das políticas de permissões e downloads. |
| `main/permissions` | Centralizar verificações e solicitações por sessão, origem solicitante e tipo de permissão. Negar por padrão solicitações sem autorização aplicável. |
| `main/downloads` | Acompanhar downloads da sessão, validar operações pelos IDs gerados pelo main e gerenciar progresso, cancelamento e conclusão. Abrir o local de um arquivo concluído a partir do registro interno do download. |
| `main/persistence` | Ler, validar e gravar histórico de visitas, favoritos e preferências locais. Manter os dados da aplicação separados dos cookies e demais dados do Chromium. |
| `main/ipc` | Validar origem, remetente, payload e autorização de cada operação. Encaminhar a chamada ao módulo responsável e publicar apenas dados destinados à interface daquela janela. |
| `preload` | Expor com `contextBridge` métodos e assinaturas de eventos específicos para a interface interna. Encapsular o transporte IPC e remover assinaturas quando solicitado pela interface. |
| `renderer` | Renderizar a interface React, incluindo página inicial, sidebar, barra de endereço e telas internas. Manter apenas estado de apresentação, como texto ainda não enviado, foco da interface e painéis abertos. Exibir uma projeção do estado confirmado pelo main. |
| `shared` | Definir tipos, contratos serializáveis e validações puras de entrada que precisem ser compartilhadas. Manter o módulo independente de Electron, Node.js, React e dos processos consumidores. |

O ponto de entrada do main conecta os módulos. O IPC depende dos comandos dos módulos e recebe seus eventos por assinaturas. Janelas apresentam a view indicada pelo gerenciador de abas, sessões fornecem a partição ao gerenciador, e navegação e persistência recebem as informações necessárias sem importar os módulos que as acionam. Essa direção evita ciclos entre janelas, abas e IPC. Preload e renderer dependem dos contratos compartilhados e se comunicam pela API da ponte, sem importar o código um do outro.

## Composição da janela

Cada `BaseWindow` contém uma `WebContentsView` para a interface interna, com seu próprio `WebContents` e sessão. A view nativa da aba externa ativa ocupa o retângulo de conteúdo abaixo da barra de endereço e ao lado da sidebar. A página inicial é renderizada pelo React na área interna. Páginas externas usam `WebContentsView` como superfície de renderização. A interface interna mantém `webviewTag` desabilitado e não incorpora sites em `iframe`, tag `webview` ou `BrowserView`. [BaseWindow no Electron](https://www.electronjs.org/docs/latest/api/base-window) · [WebContentsView no Electron](https://www.electronjs.org/docs/latest/api/web-contents-view)

O renderer sinaliza mudanças de layout por um contrato restrito. O main valida os valores, calcula os limites a partir da área útil da janela e reserva espaço para os controles internos. O retângulo é recalculado ao redimensionar a janela ou recolher a sidebar. Quando uma tela interna precisa ocupar a área de conteúdo, o main desanexa temporariamente a view externa e preserva a aba. O foco passa explicitamente entre a interface e a página para que os atalhos do navegador continuem disponíveis nas duas superfícies. [API View do Electron](https://www.electronjs.org/docs/latest/api/view)

## Comunicação IPC

1. O renderer chama uma operação específica da ponte, como criar uma aba, navegar ou cancelar um download. O preload usa canais fixos de `ipcRenderer.invoke` e recebe eventos definidos pelo contrato. A ponte oferece somente métodos e dados serializáveis, sem acesso genérico a `ipcRenderer`, ao objeto de evento ou a APIs do Electron e do sistema. [API contextBridge](https://www.electronjs.org/docs/latest/api/context-bridge) · [API ipcMain](https://www.electronjs.org/docs/latest/api/ipc-main)
2. O main confere se o `WebContents` remetente é a interface interna registrada e ativa para aquela janela, se `senderFrame` é o frame principal esperado e se a origem efetiva do frame corresponde exatamente à origem interna permitida naquele ambiente. Frame ausente, origem opaca e remetente desconhecido são rejeitados. O contexto de janela e sessão vem do registro do main. [Validação do remetente no Electron](https://www.electronjs.org/docs/latest/tutorial/security#17-validate-the-sender-of-all-ipc-messages) · [API WebFrameMain](https://www.electronjs.org/docs/latest/api/web-frame-main)
3. O main valida o payload em tempo de execução por operação, incluindo campos, tipos, limites e valores permitidos. Confere também se a aba ou o download pertence ao contexto autorizado e se a operação é válida para seu estado atual. A tipagem do TypeScript documenta o contrato e a validação no main aplica a política.
4. O módulo executa o comando e devolve um resultado estruturado, com código estável em caso de erro. Resultados assíncronos sensíveis e eventos são entregues apenas enquanto o destinatário estiver registrado e autorizado.

### Estado de navegação

O processo main é a fonte de verdade. O `NavigationState` reúne `url` e `title` do conteúdo confirmado, `isLoading`, `canGoBack`, `canGoForward`, `failure` e `revision`. O título vem do `WebContents` atual e pode mudar em `page-title-updated`. Durante a carga, o estado conserva os metadados do último documento confirmado. Em uma falha que torna o documento indisponível, o título passa a `null`. [Eventos de WebContents](https://www.electronjs.org/docs/latest/api/web-contents#event-page-title-updated)

O contrato compartilhado `ActiveNavigationSnapshot`, em `src/shared/navigation-state.ts`, inclui o `NavigationState` e três campos que identificam a seleção ativa.

| Campo | Invariante |
| --- | --- |
| `tabId` | Identifica a aba lógica durante sua vida. O ID permanece quando a view é destruída ou substituída. |
| `viewId` | É único para cada instância de `WebContentsView`. A recuperação apenas do processo renderer preserva o ID. O valor `null` indica que a aba ativa está sem view. |
| `selectionVersion` | É um contador crescente por janela, atribuído pelo main. Começa em 1 e aumenta sempre que muda o par aba/view, inclusive ao retirar a view destruída da seleção. |
| `navigation.revision` | Começa em 0 em cada nova view e cresce a cada mudança de estado dela. Só é comparável entre snapshots da mesma seleção, aba e instância de view. Um snapshot sem view usa o estado inicial com a falha aplicável. |

O `TabManager` aceita atualizações da instância registrada em cada aba, com revisão crescente dentro dessa instância. A resposta de `getNavigationState()` e o evento `navigation:state-changed` entregam o snapshot da seleção ativa ao frame interno autorizado. A lista horizontal recebe a projeção ordenada do registro por `getTabRegistry()` e `tabs:registry-changed`. O renderer ignora snapshots do registro com revisão menor ou igual à já aplicada.

Na montagem, o renderer assina `window.nox.onNavigationStateChanged(listener)` antes de solicitar `window.nox.getInterfaceState()`. Ele aceita uma versão de seleção maior independentemente da revisão da view. Na mesma versão, exige as mesmas identidades e uma revisão maior de uma view ativa. Essa ordem descarta snapshots atrasados, eventos duplicados e eventos de uma view substituída. Na desmontagem, a função retornada pelo preload remove a assinatura. O texto em edição e os erros de entrada da barra permanecem locais à interface. Ao mudar de seleção, a barra preserva o rascunho e ignora respostas pendentes da seleção anterior.

### Prontidão da interface interna

1. Na abertura e após cada falha do renderer interno, o main cria uma geração com prazo de cinco segundos. Ele vincula essa geração ao frame principal que confirmou o documento interno esperado. Durante a espera, mantém a view externa oculta e suspende comandos e atalhos de navegação.
2. Depois de registrar a assinatura de navegação, o React obtém a geração e o snapshot por `getInterfaceState()`. Aplica o snapshot mais recente entre a resposta e os eventos recebidos. Um efeito após o commit envia `confirmInterfaceReady()` com a geração e os valores `tabId`, `viewId`, `selectionVersion` e `revision` efetivamente renderizados.
3. O main valida remetente, frame e payload. Aceita uma confirmação por geração, dentro do prazo e com os mesmos campos do snapshot ativo no momento da confirmação. Se a seleção ou a revisão mudar enquanto a interface espera, o React aplica o evento e confirma o novo estado após seu commit. Uma confirmação obsoleta ou duplicada recebe `STALE_INTERFACE_STATE`. A decisão de mostrar a view externa fica no main e também exige um documento externo confirmado e sem falha.
4. Uma nova queda ou o fechamento invalida a geração e cancela o prazo. Quando o prazo expira sem confirmação válida, o main mantém a view externa oculta e exibe um aviso nativo antes de encerrar a janela. A carga do documento interno e o prazo por si só jamais liberam conteúdo.

### Navegação programática atual

Cada comando de navegação inclui um `NavigationCommandTarget` com `tabId`, `viewId` e `selectionVersion` do snapshot que a interface está apresentando. Depois de autorizar o `WebContents` e o frame remetente, o main resolve a seleção atual a partir da janela registrada para aquele remetente. Os três campos confirmam a seleção esperada. A revisão de navegação ordena estados dentro da mesma seleção e pode avançar sem invalidar um comando. Uma identidade divergente recebe `NAVIGATION_SUPERSEDED`. Uma janela em recuperação ou uma seleção sem view utilizável recebe `NAVIGATION_UNAVAILABLE`.

A janela anexa e desanexa a view indicada pelo `TabManager` e controla visibilidade, layout e foco. Os atalhos resolvem o destino na seleção atual e só aceitam eventos de conteúdo externo provenientes da instância selecionada. Durante a recuperação da interface interna, a janela só libera conteúdo e comandos após validar a confirmação de prontidão.

`window.nox.navigate(url, target)` encaminha a solicitação ao `NavigationManager` da view resolvida. O gerenciador valida o endereço com a API `URL` e encaminha a carga a `loadExternalUrl`, que reaplica as políticas do `WebContents`. A resposta de sucesso contém a URL confirmada, inclusive depois de um redirecionamento permitido. [API WebContents](https://www.electronjs.org/docs/latest/api/web-contents#contentsloadurlurl-options)

Uma troca ou retirada da seleção, ou o começo da recuperação da interface, invalida os comandos pendentes. O main encerra a espera pelo resultado obsoleto e jamais reaplica o comando na seleção seguinte. Uma operação já iniciada no Chromium pode produzir efeitos na instância de origem até o descarte dela. O main também revalida o remetente antes de devolver o resultado.

Quando duas solicitações válidas concorrem na mesma view, a mais recente substitui a anterior. A chamada anterior recebe `NAVIGATION_SUPERSEDED`. Entradas inválidas deixam a navegação em andamento intacta. Falhas da engine são devolvidas como `NAVIGATION_FAILED`. A apresentação da falha usa os eventos do frame principal e o retrato revisionado.

### Barra de endereço

A interface ocupa uma faixa nativa superior de 144 pixels lógicos quando a view externa está visível. Ao pressionar Enter, a barra envia o texto por `submitAddress(input, target)`. O processo main interpreta a entrada e usa o `NavigationManager` da view ativa para carregar URLs e resultados de pesquisa. A view de navegação ocupa a área restante e acompanha o redimensionamento.

Endereços HTTP e HTTPS explícitos preservam o protocolo. Domínios e IPs sem protocolo usam HTTPS, com HTTP como padrão para `localhost` e endereços de loopback. Um endereço reconhecível e malformado é rejeitado. Termos de pesquisa são codificados no parâmetro `q` de `https://duckduckgo.com/`, e uma entrada vazia devolve uma confirmação sem novo destino. O provedor recebe a consulta confirmada. [Parâmetros de pesquisa do DuckDuckGo](https://duckduckgo.com/duckduckgo-help-pages/settings/params)

O main registra a URL confirmada no frame principal em `did-navigate` e `did-navigate-in-page`. Escape restaura a URL confirmada mais recente. Ctrl+L é interceptado pelo main nos dois `WebContents`, que transfere o foco para a interface interna e solicita a seleção do campo. [Eventos de WebContents](https://www.electronjs.org/docs/latest/api/web-contents#navigation-events)

### Voltar e avançar

O `NavigationManager` consulta `webContents.navigationHistory` da view resolvida. Os botões usam os canais dedicados `goBack(target)` e `goForward(target)`, e o main intercepta Alt+← e Alt+→ tanto na interface quanto na página externa. Cada operação consulta a disponibilidade no momento da chamada. A resposta indica se a travessia foi solicitada ao Electron. Uma direção indisponível devolve `false` sem efeito. [API NavigationHistory](https://www.electronjs.org/docs/latest/api/navigation-history)

Uma entrada criada na própria página pode habilitar um botão mesmo quando a URL permanece igual. Uma página de erro registrada pelo Chromium também atualiza o retrato. Uma travessia aceita substitui a solicitação de carregamento pendente. A view e sua sessão são preservadas.

### Controle do carregamento

O main consulta `webContents.isLoading()` em `did-start-loading` e `did-stop-loading` e publica o estado no mesmo retrato revisionado da URL e do histórico. A interface alterna o botão entre recarregar e interromper e exibe um indicador indeterminado enquanto o Electron reporta carga. Os listeners de carregamento pertencem à view externa e são removidos no descarte. [Eventos de WebContents](https://www.electronjs.org/docs/latest/api/web-contents#event-did-start-loading)

Os canais dedicados acionam `reload()`, `reloadIgnoringCache()` e `stop()` no `WebContents` existente. Ctrl+R e F5 recarregam normalmente. Ctrl+Shift+R e Ctrl+F5 ignoram o cache para aquela carga e preservam os dados da sessão. O main trata os atalhos nas duas views. A interrupção voluntária responde com `NAVIGATION_CANCELLED` para uma navegação programática pendente. A interface restaura o endereço confirmado e mantém disponível o documento que já foi confirmado. [Métodos de WebContents](https://www.electronjs.org/docs/latest/api/web-contents#contentsreload)

### Falhas de navegação

O main acompanha o destino do frame principal desde o início da tentativa, incluindo redirecionamentos permitidos. Ele classifica os códigos de erro do Chromium e publica somente a categoria e o endereço web validado. O painel ignora cancelamentos, falhas de subframes e eventos cujo endereço ou frame já não corresponde à tentativa atual. A interface interna ocupa a janela enquanto o conteúdo externo está oculto e volta à faixa superior quando outro documento permitido é confirmado. [Eventos de WebContents](https://www.electronjs.org/docs/latest/api/web-contents#event-did-fail-load) · [Códigos de rede do Chromium](https://chromium.googlesource.com/chromium/src/+/main/net/base/net_error_list.h)

O Electron 45.5.0 pode rejeitar a promessa de `loadURL` com a falha do documento anterior durante uma nova carga. Cada chamada programática fica vinculada à tentativa observada no main. A rejeição é desconsiderada somente quando o código coincide com a falha registrada no frame anterior e a mesma tentativa confirma e termina a carga em outro frame principal, sem falha própria. Os IDs fornecidos pelo Electron identificam frames. Uma falha provisória sem identidade suficiente continua sujeita à correlação pela URL e pelo ciclo observado. [Implementação das promessas no Electron 45.5.0](https://github.com/electron/electron/blob/v45.5.0/shell/browser/api/load_url_promises.cc#L40-L67)

Com uma view ativa, `retry(target)` revalida o destino registrado no main antes de tentar carregá-lo. Se a falha ocorreu antes da confirmação de um documento, a opção de voltar pode revelar a página que ainda estava aberta. Quando uma página de erro foi registrada no Chromium, voltar usa o histórico nativo. Após a queda do renderer externo, a nova tentativa deixa o Electron iniciar outro processo para o mesmo `WebContents`, com a sessão e o histórico preservados. [Recuperação de renderer no Electron](https://www.electronjs.org/docs/latest/api/web-contents#contentsforcefullycrashrenderer)

Se o `WebContents` for destruído por contenção ou por outra causa inesperada, o `TabManager` retira a instância do registro, invalida a seleção e solicita à janela que desanexe a view. O main publica a causa sem endereço de nova tentativa. A substituição mantém o `tabId` e a sessão registrada, recebe outro `viewId` e começa com estado e histórico de navegação vazios. A interface interna ocupa a área de conteúdo e aceita um novo endereço pela omnibox. A recuperação não faz requisições automáticas à página anterior, inclusive quando ela forneceu o destino proibido.

Cada janela tem até duas tentativas automáticas de recriação durante sua vida. Se a janela ficar sem view, a ação **Restaurar navegação** usa `retry(target)` com `viewId: null` e a versão da seleção retirada. O main confere a seleção e cria uma view vazia sob as mesmas políticas. Esse pedido não aceita URL. O fechamento voluntário cancela a recuperação pendente e libera os recursos sem recriar conteúdo.

## Ciclo de vida das abas

O `TabManager` guarda a ordem das abas, com `TabId`, sessão, view atual e último `NavigationState` aceito. Os tipos compartilhados `TabState` e `TabRegistrySnapshot` representam esse estado em dados serializáveis. Sessões e views ficam no main.

O `TabManager` comanda as alterações de seleção. `ActiveNavigation` guarda a identidade e a versão da seleção, projeta o estado ativo e usa os mesmos contratos para autorizar comandos. Uma atualização de aba em segundo plano altera apenas seu registro. Uma atualização de instância substituída ou com revisão obsoleta é descartada. O encerramento invalida comandos e recuperação, limpa o registro e libera todas as views registradas, inclusive as que estiverem desanexadas.

A lista exibe os títulos recebidos por `page-title-updated` como texto. O main limita o título a 512 unidades UTF-16. A lista usa reticências quando o botão fica sem espaço e mostra o título aceito no tooltip.

O favicon vem dos candidatos de `page-favicon-updated` que o documento atual declara na mesma origem HTTP(S). O Chromium faz a requisição e a decodificação no renderer sandboxed da própria view, em mundo isolado. A requisição omite credenciais e recusa redirecionamentos. O coletor testa o tipo MIME e a assinatura de PNG, ICO, WebP, JPEG ou GIF, limita o corpo a 128 KiB e entrega somente os pixels RGBA de 16 × 16 ao registro de abas. A interface desenha esses pixels em um canvas sob a CSP existente e mostra um ícone local quando os dados não estão disponíveis. O favicon anterior é limpo quando outro documento principal é confirmado. Resultados atrasados são descartados pela identidade do documento e da view. Atualizações de favicon afetam o registro das abas e preservam a revisão do estado de navegação. [Evento de favicon do Electron](https://www.electronjs.org/docs/latest/api/web-contents#event-page-favicon-updated)

O fluxo atual registra a aba inicial na sessão normal. `createTab()` e Ctrl+T criam uma nova view protegida na mesma sessão e ativam sua aba. A página interna ocupa a janela até que o usuário navegue na nova aba. O main insere a aba no registro depois de anexar a view com sucesso. Uma falha de anexação remove a view incompleta e conserva a seleção anterior.

A lista interna solicita `activateTab(tabId)` por IPC. O main valida o remetente e aceita IDs do registro da janela. A janela desanexa a view anterior e mantém o `WebContents` em segundo plano. O snapshot da seleção atualiza a omnibox, os controles e o estado de carregamento, e o main projeta o título ativo na janela. Atalhos recebidos da página ativa transferem o foco para a nova página visível, ou para a omnibox se a página estiver vazia ou oculta. Uma aba que perdeu sua view pode ser selecionada para mostrar seu erro. A recriação segue o fluxo de recuperação.

O IPC `closeTab(tabId)` restringe o fechamento à janela autorizada. Para as abas comuns, o botão, o clique do meio e Ctrl+W convergem no mesmo fluxo voluntário. Pedidos repetidos para a mesma aba compartilham a decisão, e pedidos para abas diferentes são processados em sequência. Uma aba cancelada conserva sua view, a sessão e seus listeners. Ao fechar a aba ativa, o main seleciona a vizinha à direita ou, no fim da lista, a vizinha à esquerda. Fechar uma aba em segundo plano conserva a seleção. Fechar a última cria uma aba vazia na sessão normal.

O IPC `moveTab(tabId, index, orderVersion)` aceita um índice final a partir de zero e uma versão da ordem observada pela interface. O main valida o remetente, o vínculo da aba com a janela, o índice e a versão antes de mudar o registro. A versão da ordem avança com criação, fechamento e movimentação. Eventos de navegação e metadados continuam usando a revisão do registro. A interface mostra apenas a prévia do destino no arraste e renderiza a ordem confirmada pelo main. A seleção, as views e o histórico ficam preservados. Os atalhos numéricos consultam a nova ordem ao serem acionados.

O main mantém as abas fixadas antes das comuns. Fixar insere a aba no fim do grupo fixado, e desfixar a coloca no início do grupo comum. Isso preserva a ordem relativa das demais abas e avança a versão da ordem. Arraste, teclado e `moveTab` ficam restritos ao grupo atual. O estado `pinned` dura enquanto a aba existir e usa a mesma sessão e a mesma view. O menu nativo de cada aba chama o mesmo fluxo de `setTabPinned(tabId, pinned)` disponível à interface autorizada. A opção **Fechar aba** do menu é o caminho explícito para uma aba fixada e respeita a confirmação de saída. O fechamento da janela inclui os dois grupos.

Após um fechamento individual confirmado, o `TabManager` guarda em memória até 20 entradas da janela, da mais recente para a mais antiga. Cada entrada contém o endereço HTTP(S) aceito ou um destino vazio, o título, a posição no grupo e a fixação. Só a sessão normal recebe entradas. Abas em erro de navegação ficam fora do registro, assim como fechamentos cancelados. A janela descarta o registro ao encerrar.

O IPC sem argumentos `reopenClosedTab()` e Ctrl+Shift+T usam a entrada mais recente. O main revalida o endereço, carrega-o em uma nova view protegida da sessão normal e só então insere a aba no registro. A aba ocupa a posição guardada no grupo ou a última disponível. O título carregado tem prioridade, e o título guardado serve de alternativa quando o mesmo endereço fica sem título. A nova instância começa seu próprio histórico. Se a carga ou a anexação falhar, a view provisória é destruída e a entrada fica disponível. Uma restauração em andamento mantém sua entrada mesmo se houver novos fechamentos, e o encerramento da janela libera também essa view.

No fechamento da janela, o `TabManager` consulta as views em segundo plano antes da ativa. A tentativa mantém o registro, a seleção e as instâncias vivas até a decisão final. Uma tentativa individual já em andamento impede o início do encerramento global. Durante a decisão global, comandos de navegação e alterações no registro ficam indisponíveis. [Fechamento e descarte](#fechamento-da-janela-e-descarte-forçado)

1. **Criar.** O main registra um ID estável e associa a aba à janela e à sessão. Uma nova aba começa na página inicial interna. Ao abrir um destino externo, o main cria a view com as preferências e a sessão corretas, registra os handlers de navegação, abertura de janelas e falhas e só então inicia o carregamento.
2. **Navegar.** O main valida destinos solicitados pela interface antes de chamar a API de navegação. Aplica a política às navegações iniciadas pelo site e aos redirecionamentos nos eventos correspondentes. Eventos do frame principal atualizam a URL confirmada, o carregamento e o histórico de visitas conforme o perfil. O estado de voltar e avançar vem de `navigationHistory` do `WebContents` da aba. [API WebContents](https://www.electronjs.org/docs/latest/api/web-contents) · [API NavigationHistory](https://www.electronjs.org/docs/latest/api/navigation-history)
3. **Alternar.** O main desanexa a view anterior, anexa a view selecionada na área de conteúdo e publica a seleção. Abas em segundo plano mantêm seus `WebContents` no MVP. A aba inicial pode ser exibida sem view externa.
4. **Fechar.** O gerenciador coordena a decisão de fechamento e respeita a confirmação de saída da página quando aplicável. Se o fechamento for cancelado, conserva a aba e seus listeners. Quando confirmado, encerra o `WebContents`, remove a view, libera listeners e referências, ajusta a seleção e publica o estado. Se a janela continuar aberta após o fechamento da última aba, exibe uma nova aba na página inicial. A limpeza é idempotente e cobre tanto abas anexadas quanto desanexadas. A janela encerra também o `WebContents` da interface, pois o fechamento de `BaseWindow` não destrói automaticamente os `WebContents` das views filhas. [Gerenciamento de recursos em BaseWindow](https://www.electronjs.org/docs/latest/api/base-window#resource-management) · [Fechamento de WebContents](https://www.electronjs.org/docs/latest/api/web-contents)

Cada evento assíncrono é associado à instância atual da view. Eventos de uma view encerrada ou substituída são descartados. Restauração de sessão, carregamento sob demanda e descarte de abas permanecem para versões posteriores. Nelas, o ID lógico da aba poderá sobreviver à destruição da view. Ao voltar à aba, o main a recriará sob a mesma política e sessão, quando ainda válida, e carregará o destino registrado.

### Fechamento da janela e descarte forçado

- **Fechamento individual.** O main pede ao `WebContents` externo para fechar com `waitForBeforeUnload: true`. Quando `will-prevent-unload` informa um veto, o main deixa o Chromium cancelar a saída e abre um diálogo nativo com **Continuar na página** como padrão. Confirmar autoriza uma nova tentativa para o mesmo documento. Cancelar conserva a view e seus listeners. O evento `destroyed` confirma o fechamento efetivo. [Fechamento de WebContents](https://www.electronjs.org/docs/latest/api/web-contents#contentscloseopts) · [Evento `will-prevent-unload`](https://www.electronjs.org/docs/latest/api/web-contents#event-will-prevent-unload)
- **Decisão para a janela.** A consulta usa `Page.close` por um transporte local e temporário no main, sem abrir porta de depuração ou executar JavaScript na página. O evento interno `-before-unload-fired` veta a destruição em cada consulta. Um veto da página abre o mesmo diálogo nativo do fechamento individual. A escolha de sair aprova apenas a consulta atual, e as views anteriores continuam vivas. Cancelar, trocar o documento principal, sofrer uma queda do renderer ou destruir uma view invalida a tentativa e as respostas pendentes. O descarte por contenção continua imediato. Após aprovação de todas as views, o fechamento da `BaseWindow` libera os recursos pela rotina de descarte, sem repetir a consulta. [Callback do Electron 45.5.0](https://github.com/electron/electron/blob/v45.5.0/shell/browser/api/electron_api_web_contents.cc#L1677-L1709) · [Comando do Chromium](https://github.com/chromium/chromium/blob/main/content/browser/devtools/protocol/page_handler.cc#L741-L749)
- **Descarte forçado.** A política de segurança e falhas irrecuperáveis do aplicativo podem encerrar o `WebContents` com `waitForBeforeUnload: false`. O descarte invalida a confirmação pendente, libera referências e não aguarda a decisão da página ou do usuário. A janela ainda pode recriar uma view protegida após contenção, conforme a política de recuperação vigente.

`requestClose()` resolve com `true` quando a destruição conclui o fluxo voluntário. Cancelamento, contenção e `forceDispose()` resolvem a tentativa pendente com `false`, inclusive quando o conteúdo é destruído. `forceDispose()` torna a view indisponível, remove os listeners da tentativa e aborta o diálogo antes de fechar o `WebContents`. Chamadas repetidas e respostas tardias do diálogo ficam sem efeito.

O Electron 45.5.0 não oferece uma API pública de pré-confirmação. O ponto de veto interno só é habilitado na versão verificada e deve ser revalidado a cada atualização. A consulta usa as regras nativas do Chromium para a ativação exigida pelo diálogo de `beforeunload`. Os handlers da própria página podem produzir efeitos durante a consulta, e o navegador não controla esses efeitos. Falha no transporte ou versão desconhecida cancela o encerramento coordenado. Nesse caso, o fechamento individual continua disponível pela API pública para lidar com a confirmação de cada página. [Implementação de `WebContents.close`](https://github.com/electron/electron/blob/v45.5.0/shell/browser/api/electron_api_web_contents.cc#L1341-L1352) · [Transporte Debugger](https://github.com/electron/electron/blob/v45.5.0/docs/api/debugger.md)

## Fronteiras de segurança

- **Interface interna.** Em produção, registrar antes do evento `ready` um esquema local padrão e seguro, com origem dedicada e sem dispensa de CSP. Depois de `ready`, registrar seu handler apenas na sessão em memória da interface e servir somente recursos empacotados. Aplicar CSP restritiva e bloquear navegações remotas, frames externos e pop-ups nessa view. Em desenvolvimento, se for usado o servidor do Electron Vite, aceitar somente a origem exata em loopback na configuração de desenvolvimento. [Protocolos por sessão](https://www.electronjs.org/docs/latest/api/protocol) · [Segurança no Electron](https://www.electronjs.org/docs/latest/tutorial/security)
- **Páginas externas.** Manter `nodeIntegration` desabilitado, `contextIsolation` e `sandbox` habilitados e `webSecurity` ativa em ambas as superfícies. Carregar páginas externas em sessão separada, sem preload da interface nem preload registrado nessa sessão. Exibir título, URL e mensagens originadas de sites como texto, sem interpretar HTML. [WebPreferences](https://www.electronjs.org/docs/latest/api/structures/web-preferences) · [Sandbox do Electron](https://www.electronjs.org/docs/latest/tutorial/sandbox)
- **Navegação e janelas.** Permitir HTTP e HTTPS como destinos externos de navegação de nível superior, bloquear acesso a protocolos internos e arquivos locais e manter a validação de certificados do Chromium. O `setWindowOpenHandler` nega a criação direta de janelas. A política compara a solicitação com um clique confiável no documento principal antes de encaminhar a URL e a disposição ao `TabManager`. A view aberta usa as mesmas proteções e a sessão da origem. O gerenciador de sessões associa cada nova view privada ao perfil correspondente até sua destruição. [Política de pop-ups](SECURITY.md#urls-novas-janelas-e-certificados) · [API WebContents](https://www.electronjs.org/docs/latest/api/web-contents)
- **Permissões e downloads.** Configurar os handlers de verificação e solicitação de permissões da sessão antes do carregamento. Usar a origem do frame solicitante, inclusive quando houver subframes, e negar quando o contexto não puder ser verificado. Downloads são tratados no main, a partir dos eventos da sessão. Qualquer escolha de destino usa o diálogo do sistema, e revelar o arquivo concluído no Explorer usa o caminho registrado pelo main. [API Session](https://www.electronjs.org/docs/latest/api/session)

## Sessões e persistência

- **Interface interna.** O `SessionManager` fornece a sessão em memória `nox-internal`. O handler do protocolo interno é registrado exclusivamente nessa sessão. As partições de navegação são inicializadas separadamente, com as políticas iniciais de bloqueio de permissões e downloads, antes de serem entregues ao consumidor.
- **Perfil normal.** O `SessionManager` fornece `persist:nox-browsing` sob demanda e reutiliza a mesma sessão para todas as views normais. O Chromium gerencia cookies e armazenamento dessa partição na área de dados do aplicativo. Histórico de visitas, favoritos e preferências terão armazenamento próprio em formato versionado. As gravações assíncronas serão serializadas por arquivo e substituirão o arquivo após gravar e validar o conteúdo temporário. Leituras inválidas devem preservar o arquivo para recuperação. [Partições no Electron](https://www.electronjs.org/docs/latest/api/session#sessionfrompartitionpartition-options)

### Ciclo de vida da partição privada

1. `createPrivateSession()` aloca uma partição `nox-private-<UUID>` em memória. Cada perfil privado tem sua própria partição, com um identificador novo para cada criação.
2. O consumidor usa a `Session` retornada ao construir cada view e chama `trackWebContents()` antes de navegar. O módulo aceita apenas `WebContents` ativos da mesma partição. As views de um mesmo perfil compartilham cookies e armazenamento. Desanexar uma view ou perder o processo renderer mantém a associação enquanto o `WebContents` existir.
3. O evento `destroyed` remove a associação. Quando o último `WebContents` é destruído, o módulo invalida o perfil para novas associações e inicia a limpeza da partição e do cache de autenticação. Em seguida, fecha as conexões da partição. `dispose()` permite aguardar a limpeza ou liberar um perfil criado sem views. Se uma view continuar aberta, o método rejeita a solicitação.
4. Se a limpeza falhar, a promessa informa a falha e o perfil continua encerrado. O processo main deixa de entregar a sessão pelo perfil e uma nova criação recebe outra partição. A API `Session` do Electron permite limpar dados, mas o tempo de vida da partição nativa continua sob controle do Electron. [Limpeza de dados da sessão](https://www.electronjs.org/docs/latest/api/session#sescleardataoptions) · [Evento `destroyed`](https://www.electronjs.org/docs/latest/api/web-contents#event-destroyed)
5. Recuperar uma view destruída consulta o `SessionManager` antes de criar o novo `WebContents`. Se outra view mantém a partição privada autorizada, a recuperação usa essa partição. Quando a última view é destruída, a recuperação usa uma nova partição privada em memória. A aba mantém o ID lógico, recebe uma nova identidade de view e volta à página inicial interna. O destino anterior, o histórico e os dados da partição revogada ficam fora da recuperação.

Uma falha de processo com `WebContents` vivo preserva sua associação até a destruição. O fechamento voluntário definitivo encerra a aba e não inicia recuperação. Contenção ou destruição inesperada segue o fluxo de recuperação, sem repetir o destino que provocou a falha. O limite de tentativas automáticas por janela continua aplicável. Se a criação ou anexação falhar, a view incompleta é descartada e a nova partição é revogada e limpa se ficar sem views. Uma sessão desconhecida ou normal revogada é recusada. [Resolução da sessão](../src/main/sessions/session-manager.ts) · [Recuperação da aba](../src/main/tabs/tab-manager.ts)

A partição privada limita a persistência local dos dados gerenciados pelo Chromium. O escopo da limpeza é a partição, e arquivos gravados fora dela, vestígios no sistema operacional e registros mantidos por sites ou redes ficam fora desse controle. A interface privada, o tratamento de transferências e a exclusão de dados privados dos registros e da restauração fazem parte das funcionalidades posteriores.

## Tratamento de erros

- **IPC.** Distinguir entrada inválida, acesso negado, recurso ausente e falha operacional. Devolver mensagens seguras para exibição, sem repassar pilhas de execução, caminhos internos ou detalhes de permissões.
- **Navegação e processos.** Tratar falhas de carregamento e encerramentos inesperados com os eventos de `WebContents`. Abortar uma navegação substituída por outra é parte do fluxo normal. Em uma falha real, preservar a aba e sinalizar uma ação de nova tentativa. Na janela atual, a nova tentativa pode recuperar um processo renderer encerrado enquanto o `WebContents` continua ativo. Se a interface falhar, a recuperação mantém as páginas externas ocultas até restabelecer o layout e a inscrição no estado do main. [Eventos de WebContents](https://www.electronjs.org/docs/latest/api/web-contents)
- **Persistência e downloads.** Manter o último estado confirmado quando uma gravação falhar e informar a falha à interface. Distinguir transferências concluídas, canceladas e interrompidas. Usar diagnósticos locais mínimos, sem telemetria própria, credenciais, conteúdo de páginas ou histórico privado em logs.
- **Diagnósticos.** `main/diagnostics.ts` concentra os registros próprios e permite apenas mensagens fixas e metadados autorizados. Avisos nativos da engine têm um caminho de saída independente. [Logs e diagnósticos](SECURITY.md#logs-e-diagnósticos)

## Limitações do Electron

- **Controles de navegador exigem implementação própria.** O Chromium embarcado renderiza a web, e a aplicação precisa implementar políticas de navegação, permissões, gerenciamento de abas e apresentação de falhas. Validar compatibilidade em Windows conforme a matriz do PRD, incluindo mídia protegida antes de afirmar suporte. O suporte do Electron à API de extensões do Chrome é parcial. [Segurança no Electron](https://www.electronjs.org/docs/latest/tutorial/security) · [Suporte a extensões do Chrome](https://www.electronjs.org/docs/latest/api/extensions)
- **Views nativas têm composição própria.** Limites, ordem, foco e descarte são gerenciados fora da árvore DOM. Uma sobreposição React na view interna não pode depender de `z-index` para cobrir uma view nativa irmã. [API View](https://www.electronjs.org/docs/latest/api/view) · [Gerenciamento de recursos em BaseWindow](https://www.electronjs.org/docs/latest/api/base-window#resource-management)
- **Métricas são por processo.** A futura atribuição de CPU e memória a abas precisa considerar processos compartilhados e componentes como a GPU. Manter métricas agregadas quando a atribuição individual for inconclusiva e validar ganhos com benchmarks reproduzíveis. [ProcessMetric no Electron](https://www.electronjs.org/docs/latest/api/structures/process-metric) · [API WebContents](https://www.electronjs.org/docs/latest/api/web-contents)
- **A engine acompanha o Electron.** Atualizações do Chromium chegam por novas versões do Electron. Acompanhar o ciclo de suporte e repetir testes de navegação e isolamento a cada atualização. [Ciclo de versões do Electron](https://www.electronjs.org/docs/latest/tutorial/electron-timelines)

## Estratégia de testes

| Camada | Cobertura prevista |
| --- | --- |
| `tests/unit` | Validação de contratos, tratamento de endereços e transições do estado das abas. |
| `tests/integration` | Electron real com IPC, isolamento, TLS, permissões e ciclo de vida de views. As fixtures de sessões cobrem isolamento e limpeza antes da futura integração à interface de abas. [Matriz de segurança](SECURITY.md#matriz-de-segurança) |
| `tests/e2e` | Executar o Electron no Windows e cobrir navegação, abas, atalhos, redimensionamento, downloads e recuperação de falhas. Usar páginas de teste servidas localmente para verificar HTTPS inválido, ausência da ponte em sites externos e bloqueio de permissões por padrão. |

Executar os testes, lint e typecheck disponíveis ao concluir cada tarefa de implementação. Usar a matriz de compatibilidade e os cenários de medição do PRD para validar o aplicativo no Windows.
