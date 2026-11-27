# Modelo de segurança do Nox Browser

O Nox Browser deve tratar toda página externa como potencialmente maliciosa. O main concentra as operações privilegiadas. A interface interna recebe apenas as operações de que precisa, e os sites usam as APIs web do Chromium sob as políticas do navegador. Os controles de segurança têm prioridade sobre desempenho e compatibilidade. [PRD](PRD.md) · [Arquitetura técnica](ARCHITECTURE.md)

## Modelo de ameaças

| Origem da ameaça | Risco a conter |
| --- | --- |
| Páginas, scripts, frames e redirecionamentos externos | Executar ações privilegiadas, ler arquivos, acessar dados de outro perfil ou fazer a interface confiar em conteúdo remoto. |
| Dados de sites exibidos na interface | Injetar código por títulos, endereços ou mensagens. Confundir o usuário sobre o site ativo ou simular um diálogo do navegador. |
| Origem de rede ou conexão adulterada | Apresentar certificados inválidos, modificar tráfego HTTP ou induzir o navegador a carregar conteúdo inseguro. |
| Solicitações de permissões ou downloads | Acessar câmera, microfone, tela ou arquivos sem autorização. Gravar em destino indevido ou levar à execução de um arquivo baixado. |
| Dados locais inválidos e dependências comprometidas | Corromper preferências e registros, introduzir código no pacote ou explorar falhas conhecidas no Electron, no Chromium ou em dependências. |

As fronteiras de confiança passam entre a página externa e a interface, entre a interface e o main, entre as partições de navegação e entre a aplicação e o Windows. O modelo pressupõe que o sistema operacional e a instalação do Nox estejam íntegros. A proteção contra código executado com os privilégios do usuário ou de administrador depende também do Windows. Sites e redes podem observar o tráfego que recebem, e o HTTP simples oferece tráfego sem proteção TLS. Falhas inéditas na engine podem afetar as fronteiras, mesmo com a sandbox ativa. [Segurança no Electron](https://www.electronjs.org/docs/latest/tutorial/security) · [Sandbox do Electron](https://www.electronjs.org/docs/latest/tutorial/sandbox)

## Controles obrigatórios desde a fundação

Aplicar as políticas aos `WebContents` e às sessões antes do primeiro carregamento. Os controles de downloads e persistência passam a ser exigidos assim que seus respectivos fluxos forem introduzidos no MVP. Quando uma operação não puder ser autorizada com segurança, o main deve encerrá-la sem conceder acesso ou alterar estado.

### Fronteira de renderização e `webPreferences`

Manter a interface interna e a página externa em `WebContentsView` distintas, com seus próprios `WebContents` e sessões. Carregar o preload da aplicação apenas na view interna. Reservar a barra de endereço, o estado da conexão e os diálogos de segurança à interface interna, fora da área que a view do site pode ocupar. Renderizar metadados externos como texto e obter o endereço exibido da navegação confirmada pelo main. [WebContentsView](https://www.electronjs.org/docs/latest/api/web-contents-view) · [Arquitetura técnica](ARCHITECTURE.md)

| Preferência | Interface interna | Conteúdo externo |
| --- | --- | --- |
| `sandbox` | `true` | `true` |
| `contextIsolation` | `true` | `true` |
| `nodeIntegration` | `false` | `false` |
| `nodeIntegrationInWorker` e `nodeIntegrationInSubFrames` | `false` | `false` |
| `webSecurity` | `true` | `true` |
| `allowRunningInsecureContent` | `false` | `false` |
| `webviewTag` | `false` | `false` |
| `preload` | Preload empacotado da ponte interna | Ausente, inclusive no nível da sessão |

A sandbox limita o acesso do renderer a recursos do sistema. O `contextIsolation` separa o mundo JavaScript do preload do mundo da página. Manter Node.js indisponível ao código da página e usar no preload somente o necessário para a ponte. Preservar as mesmas proteções em desenvolvimento, produção e recuperação de falhas. Excluir dos comandos e das configurações do projeto opções que desativem a sandbox, a segurança web ou o isolamento entre sites. [WebPreferences](https://www.electronjs.org/docs/latest/api/structures/web-preferences) · [Sandbox](https://www.electronjs.org/docs/latest/tutorial/sandbox) · [Context Isolation](https://www.electronjs.org/docs/latest/tutorial/context-isolation)

### Origem interna, navegação e CSP

- Servir a interface de produção por um protocolo local seguro, com origem dedicada. Registrar o handler somente na sessão interna e resolver as solicitações a partir dos recursos empacotados, sem acesso arbitrário ao sistema de arquivos. Rejeitar caminhos fora dos recursos esperados. Em desenvolvimento, aceitar somente a origem exata do servidor local autorizado, com porta definida para a execução e acesso restrito ao loopback. [Protocolos no Electron](https://www.electronjs.org/docs/latest/api/protocol)
- Permitir que a view interna carregue somente documentos e rotas previstos para sua origem. Aplicar a política a comandos do main, navegações iniciadas pela página e redirecionamentos. Bloquear frames e janelas abertas pela interface. Encaminhar links web autorizados ao fluxo de abas externas. Se a view interna sair do contexto autorizado, revogar sua elegibilidade para IPC e ocultar a página externa até recuperar a interface de segurança. [Segurança no Electron](https://www.electronjs.org/docs/latest/tutorial/security) · [Eventos de navegação](https://www.electronjs.org/docs/latest/api/web-contents)
- Enviar a CSP de produção no cabeçalho das respostas do documento interno. Partir de `default-src 'none'` e usar `'self'` em `script-src`, `style-src`, `img-src` e `font-src` para os recursos empacotados que a interface usa. Bloquear scripts inline e avaliação dinâmica. Definir `object-src`, `frame-src`, `frame-ancestors`, `base-uri`, `form-action` e `connect-src` como `'none'` em produção. Em desenvolvimento, limitar exceções de conexão e estilo ao necessário para o servidor local e manter a política de produção independente. O Chromium continua aplicando as políticas das páginas externas. [CSP no Electron](https://www.electronjs.org/docs/latest/tutorial/security#7-define-a-content-security-policy)

### IPC e APIs privilegiadas

1. Expor com `contextBridge` somente métodos tipados para operações específicas e assinaturas de eventos fixas. Manter privados `ipcRenderer`, objetos de evento, canais arbitrários e APIs genéricas de disco, shell, rede privilegiada e execução de código. Nenhuma página externa recebe a ponte. [Context Isolation](https://www.electronjs.org/docs/latest/tutorial/context-isolation) · [API contextBridge](https://www.electronjs.org/docs/latest/api/context-bridge)
2. No main, verificar a identidade do `WebContents` registrado para a janela, confirmar que `senderFrame` é o frame principal atual da interface e comparar sua origem efetiva com a origem exata autorizada. Rejeitar frames ausentes, desanexados, opacos ou de origem divergente. Derivar janela e sessão do registro do main. Revalidar o destinatário antes de entregar eventos ou resultados sensíveis após operações assíncronas. [Validação do remetente](https://www.electronjs.org/docs/latest/tutorial/security#17-validate-the-sender-of-all-ipc-messages) · [API WebFrameMain](https://www.electronjs.org/docs/latest/api/web-frame-main)
3. Validar cada payload em tempo de execução com um contrato por operação, incluindo formato, tamanho, valores permitidos, estado e vínculo do recurso com a janela e sessão autorizadas. Validar antes de acessar dados ou executar efeitos. Devolver erros estruturados e os dados mínimos necessários à interface.

### URLs, novas janelas e certificados

- **Destinos web.** Interpretar URLs com um parser padrão e decidir sobre os componentes interpretados, incluindo protocolo, host e porta quando relevantes. Aceitar `http:` e `https:` como destinos externos de nível superior com host válido. Rejeitar endereços malformados, credenciais embutidas, caminhos locais e esquemas fora da política, inclusive esquemas internos. Validar entradas da barra de endereço, favoritos e histórico antes de carregar e reaplicar a política a navegações iniciadas pelo site e redirecionamentos. Uma URL bloqueada não deve ser reenviada ao provedor de pesquisa. Consultas de pesquisa exigem provedor autorizado e confirmação de envio. [Segurança no Electron](https://www.electronjs.org/docs/latest/tutorial/security) · [API WebContents](https://www.electronjs.org/docs/latest/api/web-contents)
- **Pop-ups.** Instalar `setWindowOpenHandler` antes do carregamento e negar a abertura direta de janelas em ambas as superfícies. Abrir um destino solicitado por uma página somente se o main puder confirmar uma ação explícita do usuário, por exemplo por confirmação na interface interna. Nesse caso, criar outra aba externa na mesma sessão com o destino validado, sem herdar opções de janela ou criar um vínculo de controle com o site de origem. Suprimir solicitações automáticas ou de origem indeterminada. Reservar interações com aplicativos externos a operações específicas iniciadas na interface do Nox. [Abertura de janelas no Electron](https://www.electronjs.org/docs/latest/api/web-contents#contentssetwindowopenhandlerhandler)
- **Certificados.** Preservar a verificação TLS do Chromium. Bloquear cadeias não confiáveis, certificados vencidos e nomes incompatíveis. Apresentar a falha na interface interna e oferecer retorno ou nova tentativa sob a mesma validação. Impedir exceções de confiança, flags que ignorem erros, substituição da verificação por um handler permissivo e reenvio automático por HTTP após falha de TLS. [Evento `certificate-error`](https://www.electronjs.org/docs/latest/api/app#event-certificate-error) · [API Session](https://www.electronjs.org/docs/latest/api/session)

### Permissões

Instalar `setPermissionCheckHandler` e `setPermissionRequestHandler` em cada sessão antes do uso, incluindo a sessão da interface. Verificar o tipo de permissão, a partição, a origem do frame solicitante e a origem superior quando a solicitação vier de um subframe. Negar permissões desconhecidas, origens opacas ou contextos que não possam ser verificados. A ausência de autorização explícita implica negação para câmera, microfone, localização, notificações, acesso ao sistema de arquivos, captura de tela e dispositivos. Aplicar a mesma decisão nos handlers específicos de captura e seleção de dispositivos. A gestão persistente de concessões fica para a funcionalidade por site. [Permissões e captura no Electron](https://www.electronjs.org/docs/latest/api/session)

### Downloads

Tratar `will-download` no main. Vincular cada item à sessão e à aba solicitante quando identificáveis, e negar solicitações sem contexto válido. Exigir confirmação do destino em diálogo nativo. Tratar nomes sugeridos, tipo MIME e demais metadados como dados não confiáveis. Usar o nome remoto apenas como sugestão sanitizada para Windows, sem aceitar caminho absoluto, segmentos de diretório ou nomes reservados. Impedir gravações em destinos não confirmados e sobrescritas silenciosas. [API Session](https://www.electronjs.org/docs/latest/api/session) · [API DownloadItem](https://www.electronjs.org/docs/latest/api/download-item)

Validar cancelamento e localização por ID e contexto no main. Permitir revelar no Explorer apenas o caminho registrado de um item concluído após ação explícita na interface. Manter arquivos baixados sem execução ou abertura automática. O estado de conclusão indica o fim da transferência, e o arquivo continua sujeito às proteções do Windows.

### Dados locais e manutenção

- **Armazenamento.** Manter histórico, favoritos e preferências na área de dados do usuário do aplicativo, sob as permissões da conta do Windows. Separar esses registros dos cookies e caches do Chromium. Reservar acesso ao disco ao main e oferecer à interface apenas operações específicas. Validar dados lidos, gravar por substituição controlada e limitar dados de recuperação ao diretório do aplicativo. Evitar duplicar credenciais, cookies ou tokens em registros próprios. Minimizar diagnósticos locais e excluir deles credenciais e conteúdo de páginas. Manter dados locais por padrão, sem telemetria própria e sem transmissão a serviços externos sem autorização. [Arquitetura técnica](ARCHITECTURE.md)
- **Atualizações.** Adotar uma versão suportada do Electron, acompanhar avisos de segurança do Electron e das dependências diretas e transitivas e priorizar correções aplicáveis. Manter o `package-lock.json` versionado quando o projeto for inicializado, revisar mudanças na árvore de dependências e seus scripts de instalação, e reproduzir a instalação pelo lockfile. Validar a aplicação empacotada e repetir os testes de segurança no Windows após atualizar a engine ou componentes que afetem as fronteiras de confiança. [Ciclo de versões do Electron](https://www.electronjs.org/docs/latest/tutorial/electron-timelines) · [Instalação reproduzível no npm](https://docs.npmjs.com/cli/v11/commands/npm-ci/)

## Controles de funcionalidades futuras

| Funcionalidade | Requisitos para disponibilização |
| --- | --- |
| Navegação privada | Usar partição exclusiva em memória, sem `persist:`, para cada sessão privada. Compartilhar a partição apenas entre as abas da mesma sessão, inclusive as abertas a partir delas. Isolar cookies, cache, armazenamento de sites e permissões do perfil normal e de outras sessões privadas. Manter visitas, permissões e metadados de downloads privados fora de histórico, restauração e diagnósticos persistentes. Ao encerrar, fechar os `WebContents`, resolver transferências pendentes conforme a escolha do usuário, limpar os dados da partição e liberar referências. Gerar um identificador novo para cada sessão. Arquivos salvos explicitamente permanecem no disco, e sites e redes continuam a observar as conexões que recebem. [Partições e limpeza de dados no Electron](https://www.electronjs.org/docs/latest/api/session) |
| Controle de permissões por site | Solicitar consentimento na interface do Nox, indicando a origem solicitante e o recurso. Vincular cada concessão ao tipo, à origem e ao perfil, considerar a origem superior para subframes e oferecer revogação. Revalidar se a origem e o frame continuarem ativos ao receber a decisão. Manter concessões privadas apenas em memória. |
| Gerenciamento de cookies | Aplicar leitura e remoção ao perfil e ao site selecionados. Diferenciar remoção de cookies da limpeza de outros dados de navegação e manter as operações no main. |
| Restauração de sessão e descarte de abas | Revalidar os destinos restaurados e reaplicar as políticas de criação de views, inclusive após o descarte. Excluir sessões privadas da restauração persistente. |
| Bloqueio de anúncios e rastreadores | Tratar listas como dados, validar o formato e obter listas externas somente de fontes autorizadas. Aplicar regras no escopo da partição. Uma exceção de bloqueio por site afeta apenas a filtragem. |
| Modo imersivo | Manter os avisos de segurança sob controle da interface interna e oferecer uma saída acionável por teclado. Ao mostrar um pedido de decisão, restabelecer os controles e a indicação da origem. |

## Testes de segurança necessários

Usar testes unitários para parsers, contratos e decisões de política. Usar o Electron real no Windows, inclusive em build de produção, para verificar as fronteiras de renderização, o IPC e a persistência. Servir páginas e conexões TLS de teste localmente e usar diretórios temporários. Executar os testes da fundação conforme os fluxos forem introduzidos e repetir a cobertura afetada após alterações nas políticas, no empacotamento ou na engine.

| Etapa | Verificações |
| --- | --- |
| Fundação | Confirmar as `webPreferences` nas duas superfícies, a ausência da ponte e de APIs Node.js em páginas externas, frames e janelas solicitadas por sites, e a restrição da view externa à área de conteúdo. |
| Fundação | Verificar que a CSP bloqueia scripts inline e recursos remotos e que a interface recusa frames, pop-ups e redirecionamentos externos. Confirmar que o protocolo interno serve somente os recursos previstos e fica inacessível na sessão web. |
| Fundação | Exercitar IPC autorizado com o frame principal interno e verificar a rejeição a remetente externo, subframe, origem divergente, frame destruído, payload inválido e recurso de outra janela ou sessão. Confirmar ausência de efeitos ou vazamento quando a solicitação é negada. |
| Fundação | Verificar navegação HTTP e HTTPS permitida, bloqueio de destinos proibidos e revalidação de redirecionamentos e pop-ups. Testar certificados inválidos e válidos, ausência de reenvio por HTTP após falha TLS e bloqueio de conteúdo misto ativo. |
| Fundação | Exercitar negação de permissões sensíveis em frames principais e subframes, inclusive captura de tela e acesso a dispositivos. Verificar que a origem superior não concede acesso por si só a um frame de origem distinta. |
| MVP, ao introduzir os fluxos | Verificar confirmação, cancelamento e localização de downloads, rejeição de nomes ou destinos indevidos e ausência de abertura automática. Verificar gravação interrompida, dados locais inválidos e ausência de telemetria própria e de envio de consultas sem confirmação. |
| Funcionalidades futuras | Confirmar isolamento entre perfil normal e sessões privadas simultâneas, limpeza após encerramento, ausência de dados privados nos registros após reinício e preservação dos arquivos exportados por ação do usuário. Exercitar revogação por origem, limpeza de cookies, restauração e descarte, escopo das regras de bloqueio e avisos no modo imersivo à medida que entrarem no produto. |
