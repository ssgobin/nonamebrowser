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
| `main/tabs` | Ser a fonte de verdade para IDs, ordem, seleção, sessão, URL confirmada, título e estado de carregamento das abas. Criar e encerrar as `WebContentsView` externas e manter sua associação com a aba e a janela. |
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
4. O módulo executa o comando e devolve um resultado estruturado, com código estável em caso de erro. O gerenciador publica retratos do estado das abas com revisão crescente por janela. A interface assina as atualizações antes de solicitar o retrato inicial, aplica a maior revisão recebida e obtém um novo retrato após recarregar. Resultados assíncronos sensíveis e eventos são entregues apenas enquanto o destinatário estiver registrado e autorizado.

## Ciclo de vida das abas

1. **Criar.** O main registra um ID estável e associa a aba à janela e à sessão. Uma nova aba começa na página inicial interna. Ao abrir um destino externo, o main cria a view com as preferências e a sessão corretas, registra os handlers de navegação, abertura de janelas e falhas e só então inicia o carregamento.
2. **Navegar.** O main valida destinos solicitados pela interface antes de chamar a API de navegação. Aplica a política às navegações iniciadas pelo site e aos redirecionamentos nos eventos correspondentes. Eventos do frame principal atualizam a URL confirmada, o carregamento e o histórico de visitas conforme o perfil. O estado de voltar e avançar vem de `navigationHistory` do `WebContents` da aba. [API WebContents](https://www.electronjs.org/docs/latest/api/web-contents) · [API NavigationHistory](https://www.electronjs.org/docs/latest/api/navigation-history)
3. **Alternar.** O main desanexa a view anterior, anexa a view selecionada na área de conteúdo e publica a seleção. Abas em segundo plano mantêm seus `WebContents` no MVP. A aba inicial pode ser exibida sem view externa.
4. **Fechar.** O gerenciador coordena a decisão de fechamento e respeita a confirmação de saída da página quando aplicável. Se o fechamento for cancelado, conserva a aba e seus listeners. Quando confirmado, encerra o `WebContents`, remove a view, libera listeners e referências, ajusta a seleção e publica o estado. Se a janela continuar aberta após o fechamento da última aba, exibe uma nova aba na página inicial. A limpeza é idempotente e cobre tanto abas anexadas quanto desanexadas. A janela encerra também o `WebContents` da interface, pois o fechamento de `BaseWindow` não destrói automaticamente os `WebContents` das views filhas. [Gerenciamento de recursos em BaseWindow](https://www.electronjs.org/docs/latest/api/base-window#resource-management) · [Fechamento de WebContents](https://www.electronjs.org/docs/latest/api/web-contents)

Cada evento assíncrono é associado à instância atual da view. Eventos de uma view encerrada ou substituída são descartados. Restauração de sessão, carregamento sob demanda e descarte de abas permanecem para versões posteriores. Nelas, o ID lógico da aba poderá sobreviver à destruição da view. Ao voltar à aba, o main a recriará sob a mesma política e sessão, quando ainda válida, e carregará o destino registrado.

## Fronteiras de segurança

- **Interface interna.** Em produção, registrar antes do evento `ready` um esquema local padrão e seguro, com origem dedicada e sem dispensa de CSP. Depois de `ready`, registrar seu handler apenas na sessão em memória da interface e servir somente recursos empacotados. Aplicar CSP restritiva e bloquear navegações remotas, frames externos e pop-ups nessa view. Em desenvolvimento, se for usado o servidor do Electron Vite, aceitar somente a origem exata em loopback na configuração de desenvolvimento. [Protocolos por sessão](https://www.electronjs.org/docs/latest/api/protocol) · [Segurança no Electron](https://www.electronjs.org/docs/latest/tutorial/security)
- **Páginas externas.** Manter `nodeIntegration` desabilitado, `contextIsolation` e `sandbox` habilitados e `webSecurity` ativa em ambas as superfícies. Carregar páginas externas em sessão separada, sem preload da interface nem preload registrado nessa sessão. Exibir título, URL e mensagens originadas de sites como texto, sem interpretar HTML. [WebPreferences](https://www.electronjs.org/docs/latest/api/structures/web-preferences) · [Sandbox do Electron](https://www.electronjs.org/docs/latest/tutorial/sandbox)
- **Navegação e janelas.** Permitir HTTP e HTTPS como destinos externos de navegação de nível superior, bloquear acesso a protocolos internos e arquivos locais e manter a validação de certificados do Chromium. Negar a criação automática de janelas com `setWindowOpenHandler`. Caso a política aceite uma solicitação externa de abertura, o main cria uma aba sob as mesmas regras e na sessão da aba de origem. Uma página externa não recebe acesso ao shell do Windows. [Segurança no Electron](https://www.electronjs.org/docs/latest/tutorial/security) · [API WebContents](https://www.electronjs.org/docs/latest/api/web-contents)
- **Permissões e downloads.** Configurar os handlers de verificação e solicitação de permissões da sessão antes do carregamento. Usar a origem do frame solicitante, inclusive quando houver subframes, e negar quando o contexto não puder ser verificado. Downloads são tratados no main, a partir dos eventos da sessão. Qualquer escolha de destino usa o diálogo do sistema, e revelar o arquivo concluído no Explorer usa o caminho registrado pelo main. [API Session](https://www.electronjs.org/docs/latest/api/session)

## Sessões e persistência

- **Interface interna.** O `SessionManager` fornece a sessão em memória `nox-internal`. O handler do protocolo interno é registrado exclusivamente nessa sessão. As partições de navegação são inicializadas separadamente, com as políticas iniciais de bloqueio de permissões e downloads, antes de serem entregues ao consumidor.
- **Perfil normal.** O `SessionManager` fornece `persist:nox-browsing` sob demanda e reutiliza a mesma sessão para todas as views normais. O Chromium gerencia cookies e armazenamento dessa partição na área de dados do aplicativo. Histórico de visitas, favoritos e preferências terão armazenamento próprio em formato versionado. As gravações assíncronas serão serializadas por arquivo e substituirão o arquivo após gravar e validar o conteúdo temporário. Leituras inválidas devem preservar o arquivo para recuperação. [Partições no Electron](https://www.electronjs.org/docs/latest/api/session#sessionfrompartitionpartition-options)

### Ciclo de vida da partição privada

1. `createPrivateSession()` aloca uma partição `nox-private-<UUID>` em memória. Cada perfil privado tem sua própria partição, com um identificador novo para cada criação.
2. O consumidor usa a `Session` retornada ao construir cada view e chama `trackWebContents()` antes de navegar. O módulo aceita apenas `WebContents` ativos da mesma partição. As views de um mesmo perfil compartilham cookies e armazenamento. Desanexar uma view ou perder o processo renderer mantém a associação enquanto o `WebContents` existir.
3. O evento `destroyed` remove a associação. Quando o último `WebContents` é destruído, o módulo invalida o perfil para novas associações e inicia a limpeza da partição e do cache de autenticação. Em seguida, fecha as conexões da partição. `dispose()` permite aguardar a limpeza ou liberar um perfil criado sem views. Se uma view continuar aberta, o método rejeita a solicitação.
4. Se a limpeza falhar, a promessa informa a falha e o perfil continua encerrado. O processo main deixa de entregar a sessão pelo perfil e uma nova criação recebe outra partição. A API `Session` do Electron permite limpar dados, mas o tempo de vida da partição nativa continua sob controle do Electron. [Limpeza de dados da sessão](https://www.electronjs.org/docs/latest/api/session#sescleardataoptions) · [Evento `destroyed`](https://www.electronjs.org/docs/latest/api/web-contents#event-destroyed)

A partição privada limita a persistência local dos dados gerenciados pelo Chromium. O escopo da limpeza é a partição, e arquivos gravados fora dela, vestígios no sistema operacional e registros mantidos por sites ou redes ficam fora desse controle. A interface privada, o tratamento de transferências e a exclusão de dados privados dos registros e da restauração fazem parte das funcionalidades posteriores.

## Tratamento de erros

- **IPC.** Distinguir entrada inválida, acesso negado, recurso ausente e falha operacional. Devolver mensagens seguras para exibição, sem repassar pilhas de execução, caminhos internos ou detalhes de permissões.
- **Navegação e processos.** Tratar falhas de carregamento e encerramentos inesperados com os eventos de `WebContents`. Abortar uma navegação substituída por outra é parte do fluxo normal. Em uma falha real, preservar a aba e sinalizar uma ação de nova tentativa. Se o `WebContents` da aba se tornar inutilizável, tentar novamente recria a view. Se a interface falhar, a recuperação mantém as páginas externas ocultas até restabelecer o layout e a inscrição no estado do main. [Eventos de WebContents](https://www.electronjs.org/docs/latest/api/web-contents)
- **Persistência e downloads.** Manter o último estado confirmado quando uma gravação falhar e informar a falha à interface. Distinguir transferências concluídas, canceladas e interrompidas. Usar diagnósticos locais mínimos, sem telemetria própria, credenciais, conteúdo de páginas ou histórico privado em logs.

## Limitações do Electron

- **Controles de navegador exigem implementação própria.** O Chromium embarcado renderiza a web, e a aplicação precisa implementar políticas de navegação, permissões, gerenciamento de abas e apresentação de falhas. Validar compatibilidade em Windows conforme a matriz do PRD, incluindo mídia protegida antes de afirmar suporte. O suporte do Electron à API de extensões do Chrome é parcial. [Segurança no Electron](https://www.electronjs.org/docs/latest/tutorial/security) · [Suporte a extensões do Chrome](https://www.electronjs.org/docs/latest/api/extensions)
- **Views nativas têm composição própria.** Limites, ordem, foco e descarte são gerenciados fora da árvore DOM. Uma sobreposição React na view interna não pode depender de `z-index` para cobrir uma view nativa irmã. [API View](https://www.electronjs.org/docs/latest/api/view) · [Gerenciamento de recursos em BaseWindow](https://www.electronjs.org/docs/latest/api/base-window#resource-management)
- **Métricas são por processo.** A futura atribuição de CPU e memória a abas precisa considerar processos compartilhados e componentes como a GPU. Manter métricas agregadas quando a atribuição individual for inconclusiva e validar ganhos com benchmarks reproduzíveis. [ProcessMetric no Electron](https://www.electronjs.org/docs/latest/api/structures/process-metric) · [API WebContents](https://www.electronjs.org/docs/latest/api/web-contents)
- **A engine acompanha o Electron.** Atualizações do Chromium chegam por novas versões do Electron. Acompanhar o ciclo de suporte e repetir testes de navegação e isolamento a cada atualização. [Ciclo de versões do Electron](https://www.electronjs.org/docs/latest/tutorial/electron-timelines)

## Estratégia de testes

| Camada | Cobertura prevista |
| --- | --- |
| `tests/unit` | Validação de contratos, tratamento de endereços e transições do estado das abas. |
| `tests/integration` | IPC com `WebContents` reais, rejeição de remetente ou frame indevido e payload inválido, fechamento de views e leitura e gravação usando diretórios temporários. Validar o isolamento entre partições quando a navegação privada for implementada. |
| `tests/e2e` | Executar o Electron no Windows e cobrir navegação, abas, atalhos, redimensionamento, downloads e recuperação de falhas. Usar páginas de teste servidas localmente para verificar HTTPS inválido, ausência da ponte em sites externos e bloqueio de permissões por padrão. |

Executar os testes, lint e typecheck disponíveis ao concluir cada tarefa de implementação. Usar a matriz de compatibilidade e os cenários de medição do PRD para validar o aplicativo no Windows.
