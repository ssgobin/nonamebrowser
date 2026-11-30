# Roadmap do Nox Browser

O desenvolvimento começa com uma versão navegável para uso pessoal no Windows. Os requisitos do produto, as fronteiras entre processos e os controles de segurança orientam os critérios de conclusão. [PRD](PRD.md) · [Arquitetura técnica](ARCHITECTURE.md) · [Modelo de segurança](SECURITY.md)

## Ordem de entrega

1. **Primeira versão navegável.** Priorizar a cadeia de dependências de `10-02`. O marco entrega uma janela com barra de endereço que abre páginas HTTP e HTTPS em conteúdo isolado e informa falhas de navegação. Deve passar pelas verificações de IPC, CSP, permissões e certificados no Windows.
2. **MVP para uso pessoal.** Completar as tarefas do MVP e concluir `10-05`. A entrega inclui navegação com abas verticais, pesquisa autorizada, histórico, favoritos, downloads, atalhos e temas. Registrar a referência inicial de desempenho em `08-01`.
3. **Versões posteriores.** Após o MVP, priorizar as tarefas marcadas como posteriores conforme suas dependências. A distribuição pública, a assinatura de instaladores e a atualização automática ficam fora do escopo atual.

Os dois primeiros dígitos do identificador indicam a fase. As fases agrupam áreas de trabalho, e as dependências indicam os pré-requisitos de cada tarefa. Tarefas de testes da fase 10 entram cedo quando são necessárias para validar uma entrega. Cada tarefa é executada mediante autorização e inclui a validação aplicável ao seu escopo, com os testes, o lint e o typecheck disponíveis. A conclusão de uma tarefa aguarda autorização para iniciar a próxima. [Regras do repositório](../AGENTS.md)

## 1. Fundação do projeto

| ID | Nome | Objetivo | Dependências | Critério de conclusão | Status |
| --- | --- | --- | --- | --- | --- |
| `01-01` | Projeto Electron Vite | Configurar Electron suportado, React, TypeScript `strict` e npm com entradas separadas para main, preload e renderer. | Nenhuma | A instalação a partir do lockfile e o build das três entradas funcionam no Windows. | Pendente |
| `01-02` | Verificações estáticas | Disponibilizar comandos de lint e typecheck. | `01-01` | Os dois comandos cobrem os processos e contratos compartilhados e sinalizam falhas com código de saída adequado. | Pendente |
| `01-03` | Comando de testes unitários | Disponibilizar a execução de testes locais pelo npm. | `01-01` | Um teste executável carrega um módulo TypeScript real e o comando reporta o resultado. | Pendente |
| `01-04` | Ciclo de vida da janela | Criar a `BaseWindow` inicial e coordenar o encerramento do main. | `01-01` | A janela nativa abre e fecha no Windows e o aplicativo encerra sem manter uma instância em segundo plano. | Pendente |

## 2. Infraestrutura de segurança e IPC

| ID | Nome | Objetivo | Dependências | Critério de conclusão | Status |
| --- | --- | --- | --- | --- | --- |
| `02-01` | Partições e preferências seguras | Definir a sessão interna em memória, o perfil web persistente e as preferências de cada superfície. | `01-04` | As sessões são distintas. Sandbox e isolamento de contexto estão ativos, Node.js está desabilitado e o preload fica restrito à interface interna. | Pendente |
| `02-02` | Origem interna | Restringir a interface às rotas permitidas e aos recursos empacotados, com origem local dedicada. | `02-01`, `02-06`, `02-07` | A sessão interna resolve os recursos previstos. A sessão web, caminhos fora do pacote e navegações externas na interface são rejeitados. | Pendente |
| `02-03` | CSP da interface | Aplicar a política de conteúdo da interface e limitar as exceções de desenvolvimento ao servidor local. | `02-02` | A interface empacotada carrega seus recursos locais e bloqueia script inline, recursos remotos, frames e conexões externas conforme o modelo de segurança. | Pendente |
| `02-04` | Identidade do remetente IPC | Autorizar no main apenas o frame principal ativo de uma view interna registrada, na origem esperada. | `02-03` | Remetentes desconhecidos, subframes, frames destruídos e origens divergentes são rejeitados antes de qualquer efeito. | Pendente |
| `02-05` | Ponte IPC tipada | Expor via `contextBridge` a leitura inicial do estado da janela, com um contrato validado no main. | `02-04` | A interface autorizada obtém o estado da própria janela. Argumentos inválidos são rejeitados e a ponte disponibiliza apenas o método previsto. | Pendente |
| `02-06` | Permissões por padrão | Negar acesso sensível sem autorização em todas as sessões, incluindo caminhos específicos de captura e dispositivos. | `02-01`, `10-01` | Uma página de teste recebe negação para solicitações sensíveis no frame principal e em subframes. | Pendente |
| `02-07` | Bloqueio de pop-ups | Bloquear a abertura direta de janelas nas views internas e externas. | `02-01`, `10-01` | Solicitações de abertura não criam janelas nem acionam aplicativos externos. | Concluído na Tarefa 31 |
| `02-08` | Bloqueio inicial de downloads | Interceptar downloads de sites até que o fluxo de salvamento seguro do MVP esteja disponível. | `02-01`, `10-01` | Uma tentativa de download é cancelada no main e não grava arquivo. | Pendente |

## 3. Engine de navegação

| ID | Nome | Objetivo | Dependências | Critério de conclusão | Status |
| --- | --- | --- | --- | --- | --- |
| `03-01` | Validação de endereços | Interpretar entradas com um parser de URL e separar endereços válidos, bloqueados e consultas. | `01-03` | Testes cobrem HTTP e HTTPS, hosts inválidos, credenciais embutidas, caminhos locais e protocolos fora da política. | Pendente |
| `03-02` | View de conteúdo externo | Criar uma `WebContentsView` web na partição normal com as políticas registradas antes do carregamento. | `02-03`, `02-06`, `02-07`, `02-08` | A view de teste usa a sessão correta e mantém as preferências seguras sem acesso à ponte interna. | Pendente |
| `03-03` | Navegação e redirecionamentos | Aplicar a política de URL aos comandos do main, aos links de sites e aos redirecionamentos de nível superior. | `03-01`, `03-02` | Páginas HTTP e HTTPS permitidas carregam, e um destino bloqueado não é aberto nem repassado a aplicativos externos. | Pendente |
| `03-04` | Falhas de navegação e TLS | Preservar a validação do Chromium e expor ao renderer resultados distinguíveis de falha. | `03-03` | Um certificado válido permite a navegação. Um certificado inválido bloqueia o carregamento, retorna erro de TLS e descarta reenvio automático por HTTP. | Pendente |
| `03-05` | Estado do carregamento | Obter do frame principal o endereço confirmado, o título e o estado da página. | `03-03` | A navegação confirmada atualiza os metadados, e eventos de subframes não alteram o endereço principal. | Pendente |
| `03-06` | Comandos de navegação | Acionar voltar, avançar e recarregar no `WebContents` indicado pelo main. | `03-05` | Uma sequência de duas páginas permite voltar, avançar e recarregar, com disponibilidade coerente dos comandos. | Pendente |

## 4. Gerenciamento de abas

| ID | Nome | Objetivo | Dependências | Critério de conclusão | Status |
| --- | --- | --- | --- | --- | --- |
| `04-01` | Registro de abas | Manter no main os IDs, a ordem, a sessão e o estado das abas por janela. | `03-05` | Cada janela começa com uma aba lógica. Criar uma aba gera ID único e associa a ela os eventos do `WebContents` correto. | Concluído na Tarefa 23 |
| `04-02` | Seleção de abas | Alternar a view ativa e preservar as páginas de segundo plano. | `04-01` | Alternar entre duas abas muda o conteúdo visível e mantém o estado da página em segundo plano. | Concluído na Tarefa 25 |
| `04-03` | Fechamento de abas | Encerrar `WebContents` e liberar views e listeners ao fechar uma aba ou janela. | `04-02` | Fechar a aba ativa seleciona a próxima à direita, ou a anterior no fim da lista. Fechar a última abre uma aba vazia. Cancelar conserva o estado da operação, e encerrar a janela libera as views anexadas, desanexadas e interna. | Fechamento individual e cancelamento da janela validados nas Tarefas 26 e 32.1 |
| `04-04` | Estado das abas no renderer | Publicar pelo IPC o estado confirmado das abas com revisão crescente por janela. | `02-05`, `03-04`, `04-03` | A interface recupera o estado ao recarregar e ignora revisões antigas. Comandos e respostas respeitam a janela e a sessão autorizadas. | Pendente |
| `04-05` | Recuperação de views | Recuperar o estado após falha de um `WebContents`. | `03-04`, `04-04` | Uma falha externa preserva a aba e permite recriá-la. Se a interface falhar, o conteúdo externo fica oculto até a recuperação do estado e do layout. | Parcial |
| `04-06` | Metadados das abas | Exibir título e favicon por aba, com fallback local e validação dos dados. | `03-05`, `04-01` | Atualizações de título e favicon acompanham a view correspondente, inclusive em segundo plano. A navegação entre origens e os callbacks descartados ficam cobertos em teste. | Concluído na Tarefa 27 |
| `04-07` | Reordenação de abas | Mover abas na ordem mantida pelo main, por arraste ou teclado. | `04-01`, `04-02`, `04-03` | A lista indica o destino, mantém a seleção e as views e atualiza os atalhos numéricos. Cancelar ou soltar após uma mudança concorrente preserva a ordem confirmada. | Concluído na Tarefa 28 |
| `04-08` | Abas fixadas | Priorizar abas fixadas em um grupo compacto no início da lista. | `04-03`, `04-06`, `04-07` | Fixar e desfixar preserva as views e a seleção. Arraste e teclado reordenam dentro de cada grupo. O menu permite fechar uma aba fixada explicitamente. | Concluído na Tarefa 29 |
| `04-09` | Reabrir abas fechadas | Recuperar até 20 abas fechadas da sessão normal durante a vida da janela. | `04-03`, `04-07`, `04-08` | Ctrl+Shift+T reabre a mais recente em uma view protegida, respeitando posição e fixação. Uma falha mantém a entrada, e abas privadas ficam fora do registro. | Concluído na Tarefa 30 |
| `04-10` | Abertura segura de links em abas | Encaminhar cliques válidos em links externos para novas abas protegidas. | `02-07`, `04-01`, `04-02` | Links autorizados abrem na sessão de origem em primeiro ou segundo plano. Pedidos automáticos, inválidos ou repetidos ficam bloqueados. | Concluído na Tarefa 31 |
| `04-11` | Auditoria do sistema de múltiplas abas | Validar estabilidade, segurança e ciclo de vida antes da fase de design. | Tarefas 23 a 31 | A auditoria registra evidências do código, testes e estresse com pelo menos 20 abas. A evolução requer aprovação sem falha relevante de ciclo de vida. | Aprovado com ressalvas na Tarefa 32.4 |

A Tarefa 23 migrou o fluxo inicial para o `TabManager`. A Tarefa 24 concluiu a criação de abas pelo botão e pelo atalho Ctrl+T, inclusive com foco no conteúdo externo. Cada nova aba é selecionada e abre uma página interna sem requisições externas. A Tarefa 25 integrou a alternância pela lista horizontal provisória, Ctrl+Tab, Ctrl+Shift+Tab e Ctrl+1 a Ctrl+9. A troca conserva a instância e o estado de cada aba.

A Tarefa 26 integrou o fechamento pelo botão da aba, clique do meio e Ctrl+W. Fechamentos repetidos compartilham a tentativa da mesma aba, e pedidos para abas diferentes são processados em sequência.

A Tarefa 27 integrou títulos e favicons à lista de abas. Em Electron real, os testes cobrem títulos de SPA e com HTML literal, truncamento, atualização em segundo plano, favicon inválido, restrições de carregamento e navegação entre origens.

A Tarefa 28 integrou o arraste e Ctrl+Shift+←/→ quando o botão da aba está focado. As movimentações usam a versão da ordem como condição para aplicar o destino. Criação, fechamento ou outra movimentação invalidam a prévia pendente.

A Tarefa 29 acrescentou fixação e desfixação pelo menu nativo. As abas fixadas exibem o ícone com título no tooltip. O clique do meio e Ctrl+W são bloqueados para abas fixadas, que podem ser fechadas pelo menu.

A Tarefa 30 acrescentou um registro em memória por janela e o atalho Ctrl+Shift+T. Cada reabertura carrega o destino em uma nova view. O título recebido na nova navegação tem prioridade, e o histórico da nova aba começa vazio.

A Tarefa 31 validou em Electron real a abertura de links em abas gerenciadas, o bloqueio de pop-ups automáticos, de destinos inválidos e de preferências fornecidas por sites, além do isolamento do destino aberto a partir de uma sessão privada. [Política e limitações](SECURITY.md#urls-novas-janelas-e-certificados)

A Tarefa 32 registrou a reprovação no momento da auditoria. A Tarefa 32.1 corrigiu a perda de abas no cancelamento do encerramento e validou o fluxo com várias abas no Electron real. [Relatório e evidências da correção](audits/TASK-32.md#revalidação-da-tarefa-321)

A Tarefa 32.2 corrigiu a recuperação da última view privada. Uma partição revogada fica indisponível e a recuperação retorna à página inicial em uma nova partição privada vazia. `07-01` ainda abrange a integração da sessão privada à interface. [Evidências da Tarefa 32.2](audits/TASK-32.md#revalidação-da-tarefa-322)

A Tarefa 32.4 revalidou as correções e aprovou com ressalvas a prontidão para iniciar a fase de design. A instabilidade de inicialização permanece sem causa atribuída, e o crescimento de memória observado nas amostras curtas ainda precisa de caracterização. [Parecer e medições da reauditoria](audits/TASK-32.4.md)

A tarefa `07.2` antecipou a recuperação do renderer interno com um limite de tentativas e encerramento após aviso nativo. A tarefa 20 acrescentou a recuperação sob demanda do processo de conteúdo externo. A tarefa `22.4` acrescentou a substituição controlada da view externa destruída, com retorno à página inicial interna. A recuperação da view da aba atual agora passa pelo `TabManager`. A validação durante a troca real entre abas permanece em `04-05`.

A matriz da tarefa `22.8` acrescenta os seguintes testes de conclusão obrigatórios. [Matriz de segurança](SECURITY.md#matriz-de-segurança)

- `04-02` validou em Electron real a troca entre abas, a preservação da view de fundo, o foco por atalho e a identidade da seleção.
- `04-03` validou em Electron real fechamento individual, descarte durante confirmação, ciclos repetidos e liberação de listeners. Cancelar o encerramento preserva as abas já consultadas, com a ordem, a seleção e as views originais. [Evidências da Tarefa 32.1](audits/TASK-32.md#revalidação-da-tarefa-321)
- `04-04` deve validar rejeição de eventos e comandos de abas inativas, seleções obsoletas, janelas e sessões distintas, inclusive com operações concorrentes.
- `04-05` deve validar que a recuperação e callbacks da view destruída respeitam a aba selecionada durante e após a troca.
- `07-01` deve validar o isolamento entre abas normais e privadas, a preservação dos dados ao fechar uma aba privada enquanto outra da sessão continua e a limpeza ao fechar a última.
- `08-04` deve validar que descartar e recriar uma aba de fundo mantém a aba ativa e suas políticas, troca a identidade da view descartada e impede efeitos de callbacks antigos.

## 5. Interface visual

| ID | Nome | Objetivo | Dependências | Critério de conclusão | Status |
| --- | --- | --- | --- | --- | --- |
| `05-01` | Layout da janela | Reservar espaço seguro para os controles internos e a view nativa da página. | `02-05`, `04-02` | O redimensionamento mantém a view externa nos limites da área de conteúdo e os controles internos acessíveis. | Pendente |
| `05-02` | Barra de endereço | Navegar por URL e mostrar o endereço confirmado e o estado da conexão da aba ativa. | `03-04`, `04-04`, `05-01` | A confirmação de um endereço permitido abre a página. A interface atualiza a URL, sinaliza conexões HTTP e apresenta falhas de rede ou TLS com ação segura de retorno ou nova tentativa. | Pendente |
| `05-03` | Controles de navegação | Ligar os botões voltar, avançar e recarregar à aba ativa. | `03-06`, `05-02` | Os controles acompanham o histórico da aba e são acionáveis pelo teclado. | Pendente |
| `05-04` | Lista de abas verticais | Apresentar as abas e permitir criar, selecionar e fechar pela interface. | `04-04`, `05-01` | A lista acompanha a ordem e a seleção do main e as ações correspondem à aba indicada. | Pendente |
| `05-05` | Sidebar retrátil | Ajustar a área de conteúdo ao recolher ou expandir a sidebar. | `05-04` | Recolher e expandir preserva a página aberta e mantém disponíveis os controles necessários para reabrir a sidebar. | Pendente |
| `05-06` | Página inicial local | Usar uma tela React minimalista como destino inicial de abas novas. | `05-02`, `05-04` | Uma nova aba exibe a página local e permite focar a barra de endereço, sem carregar recursos externos. | Pendente |
| `05-07` | Atalhos de navegação | Cobrir foco da barra de endereço, criação, alternância e fechamento de abas, voltar, avançar e recarregar. | `05-03`, `05-04` | Os atalhos definidos funcionam no Windows com foco na interface ou no conteúdo web. | Pendente |
| `05-08` | Temas claro e escuro | Aplicar e manter a escolha de tema da interface. | `05-01`, `06-04` | A alternância é imediata e o tema selecionado é restaurado ao reabrir o aplicativo. | Pendente |

## 6. Persistência local

| ID | Nome | Objetivo | Dependências | Critério de conclusão | Status |
| --- | --- | --- | --- | --- | --- |
| `06-01` | Gravação local no main | Ler e gravar dados versionados na área do usuário com validação e substituição controlada. | `01-03`, `01-04` | Uma escrita interrompida preserva o último estado válido. Registros inválidos são sinalizados e preservados para recuperação. | Pendente |
| `06-02` | Registro de visitas | Persistir visitas confirmadas do perfil normal. | `04-01`, `06-01` | A visita reaparece após reinício e o registro exclui a página inicial e carregamentos sem navegação confirmada. | Pendente |
| `06-03` | Tela de histórico | Consultar, abrir e limpar o histórico local pelas operações do main. | `03-03`, `04-04`, `05-01`, `06-02` | Uma visita pode ser aberta sob a política de URLs e a limpeza permanece após reinício, sem afetar outras coleções. | Pendente |
| `06-04` | Preferências locais | Ler e gravar preferências validadas da aplicação. | `02-05`, `06-01` | Uma escolha válida persiste entre reinícios e valores inválidos são rejeitados. | Pendente |
| `06-05` | Registro de favoritos | Adicionar, listar e remover favoritos com contratos validados no main. | `02-05`, `03-01`, `06-01` | Favoritos válidos persistem e sua remoção é preservada após reinício. | Pendente |
| `06-06` | Tela de favoritos | Apresentar e abrir favoritos pela interface. | `04-04`, `05-02`, `06-05` | É possível salvar a página ativa, reabrir o favorito pela política de navegação e removê-lo na interface. | Pendente |
| `06-07` | Registro da sessão normal · posterior | Persistir a ordem, os destinos e a seleção das abas normais. | `04-04`, `06-01` | Somente o estado válido do perfil normal pode ser salvo para restauração. | Pendente |
| `06-08` | Restauração de sessão · posterior | Recriar as abas normais a partir do estado salvo. | `03-03`, `06-07` | Ao reiniciar, as abas e a seleção são recuperadas após revalidar os destinos. Estado inválido permite iniciar pela página local. | Pendente |

## 7. Privacidade

As proteções básicas de privacidade entram com a infraestrutura de segurança e os fluxos do MVP. As tarefas desta fase são para versões posteriores.

| ID | Nome | Objetivo | Dependências | Critério de conclusão | Status |
| --- | --- | --- | --- | --- | --- |
| `07-01` | Ciclo de vida da sessão privada | Criar partições exclusivas em memória e limpar sessão, permissões e dados temporários ao encerrar. | `02-06`, `04-03`, `06-02`, `09-03` | O perfil normal e duas sessões privadas ficam isolados. Após fechar uma sessão, seus dados não aparecem no histórico, nos diagnósticos ou nos registros persistentes, e arquivos salvos pelo usuário permanecem. | Pendente |
| `07-02` | Interface de navegação privada | Permitir iniciar e encerrar uma sessão privada e identificar seu modo na interface. | `05-04`, `07-01` | Uma aba privada é identificada e compartilha dados somente com as abas de sua sessão. O encerramento resolve transferências pendentes conforme a escolha do usuário. | Pendente |
| `07-03` | Consentimento por origem | Solicitar autorização para os tipos de permissão suportados na interface interna. | `02-06`, `05-01`, `07-01` | O diálogo identifica a origem e o recurso. A decisão só é aplicada à origem, ao frame e à sessão ainda válidos. | Pendente |
| `07-04` | Gestão de permissões por site | Consultar, alterar e revogar concessões por origem e perfil. | `06-01`, `07-03` | Uma revogação afeta a próxima verificação. Apenas decisões do perfil normal podem persistir. | Pendente |
| `07-05` | Gerenciamento de cookies | Consultar e limpar cookies por site ou para todo o perfil normal. | `02-05`, `05-01` | Limpar cookies de um site preserva os cookies dos demais. A limpeza total afeta somente o perfil normal. | Pendente |
| `07-06` | Filtragem de anúncios e rastreadores | Aplicar regras validadas a requisições por partição. | `03-03`, `07-01` | Páginas de teste confirmam o bloqueio das requisições previstas e o carregamento das permitidas. Fontes externas dependem de autorização. | Pendente |
| `07-07` | Exceções de filtragem por site | Permitir ajustar a filtragem para uma origem específica. | `06-04`, `07-06` | Alterar a exceção afeta só a filtragem da origem e da partição selecionadas. | Pendente |
| `07-08` | Configurações de privacidade | Reunir os controles de dados locais, permissões e filtragem. | `06-03`, `07-04`, `07-05`, `07-07` | As ações existentes são acessíveis no mesmo painel e o escopo de cada alteração fica visível. | Pendente |

## 8. Desempenho

A medição inicial faz parte do MVP. Os controles de desempenho e as otimizações de abas ficam para versões posteriores.

| ID | Nome | Objetivo | Dependências | Critério de conclusão | Status |
| --- | --- | --- | --- | --- | --- |
| `08-01` | Referência de desempenho no Windows | Medir inicialização, responsividade, memória e CPU com uma e múltiplas abas. | `05-04`, `10-02` | Os resultados são reproduzíveis e registram hardware, Windows, engine, carga de trabalho e número de repetições. | Pendente |
| `08-02` | Carregamento sob demanda · posterior | Adiar a abertura dos destinos de abas restauradas em segundo plano. | `06-08`, `08-01` | Restaurar uma sessão carrega a aba selecionada. O primeiro carregamento de uma aba em segundo plano ocorre ao selecioná-la. | Pendente |
| `08-03` | Elegibilidade para descarte · posterior | Identificar abas inativas que podem liberar recursos. | `04-04`, `08-01` | A política preserva a aba ativa, atividades detectáveis em andamento e abas cuja elegibilidade não pode ser confirmada. | Pendente |
| `08-04` | Descarte e recarga · posterior | Liberar views elegíveis e recriá-las ao selecionar a aba. | `03-03`, `04-03`, `08-03` | A view é encerrada e a aba mantém seu ID e sessão. A recarga respeita as políticas de segurança e o efeito sobre recursos é medido. | Pendente |
| `08-05` | Monitor de recursos · posterior | Exibir CPU e memória do navegador com métricas locais. | `04-04`, `08-01` | O total do navegador é visível e a atribuição por aba aparece quando os processos permitem distingui-la. | Pendente |
| `08-06` | Configurações de desempenho · posterior | Expor controles para carregamento sob demanda e descarte de abas. | `06-04`, `08-02`, `08-04` | As escolhas persistem, a interface descreve seus efeitos e cada alteração modifica somente a política correspondente. | Pendente |

## 9. Funcionalidades complementares

| ID | Nome | Objetivo | Dependências | Critério de conclusão | Status |
| --- | --- | --- | --- | --- | --- |
| `09-01` | Pesquisa na barra de endereço | Executar buscas com um provedor configurado e autorizado. | `03-01`, `05-02`, `06-04` | Uma consulta só sai do aplicativo após confirmação. Endereços bloqueados permanecem bloqueados e não viram termos de busca. | Pendente |
| `09-02` | Salvamento seguro de downloads | Substituir o bloqueio inicial por downloads tratados no main e salvos por confirmação nativa. | `02-08`, `04-01` | A sessão e a origem são verificadas, o destino é confirmado pelo usuário, nomes remotos são sanitizados e arquivos concluídos não abrem automaticamente. | Pendente |
| `09-03` | Gerenciador de downloads | Mostrar andamento e estado das transferências e permitir cancelamento pelo ID autorizado. | `04-04`, `05-01`, `09-02` | A interface distingue transferências em andamento, concluídas, interrompidas ou canceladas. Um cancelamento válido interrompe a transferência. | Pendente |
| `09-04` | Localização no Explorer | Revelar arquivos concluídos a partir do registro do main. | `09-03` | A operação revela somente o caminho registrado para um download concluído e autorizado. | Pendente |
| `09-05` | Modo imersivo · posterior | Ampliar a área da página com saída por teclado e controle interno dos avisos. | `05-05`, `05-07` | A interface volta ao sair do modo e recupera os controles e a origem ao exibir um aviso de segurança. | Pendente |

## 10. Testes e distribuição

| ID | Nome | Objetivo | Dependências | Critério de conclusão | Status |
| --- | --- | --- | --- | --- | --- |
| `10-01` | Testes com Electron no Windows | Disponibilizar execução de integração e ponta a ponta com servidor de teste local e diretórios temporários. | `01-03`, `01-04` | O runner abre e encerra o Electron real e consegue testar HTTP e HTTPS locais sem alterar as proteções da aplicação. | Pendente |
| `10-02` | Aceitação da primeira versão navegável | Validar a navegação inicial e as fronteiras de segurança no Windows. | `01-02`, `03-04`, `04-05`, `05-02`, `10-01` | O build abre páginas HTTP e HTTPS válidas. Os testes confirmam o bloqueio de certificados inválidos, protocolos proibidos, pop-ups e permissões sem autorização, e verificam CSP, isolamento e rejeição de IPC indevido. | Pendente |
| `10-03` | Compatibilidade web no Windows | Validar a matriz de navegação, formulários, aplicações interativas e mídia do PRD. | `05-03`, `10-02` | Os resultados e limitações são registrados com as versões de Windows e da engine usadas. | Pendente |
| `10-04` | Regressão funcional do MVP | Verificar os fluxos da interface e dos dados locais em conjunto. | `05-05`, `05-06`, `05-07`, `05-08`, `06-03`, `06-06`, `09-01`, `09-04`, `10-02` | Os fluxos do MVP passam. A inspeção do tráfego confirma ausência de telemetria própria e envio de pesquisa apenas após confirmação. | Pendente |
| `10-05` | Pacote local para Windows | Gerar e validar um artefato executável para uso pessoal. | `08-01`, `10-03`, `10-04`, `10-06` | O pacote inicia em um ambiente Windows limpo. Os fluxos principais e os testes de isolamento e navegação segura passam no aplicativo empacotado. | Pendente |
| `10-06` | Rotina de atualização | Estabelecer a revisão de versões suportadas, avisos de segurança e alterações da árvore npm. | `01-01`, `10-02` | A rotina registra o Electron e o Chromium usados e exige repetir a regressão de navegação e isolamento após atualizações relevantes. | Pendente |
