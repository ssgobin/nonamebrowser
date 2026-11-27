# PRD do Nox Browser

## Visão e público

O Nox Browser é um navegador desktop baseado no Chromium, inicialmente exclusivo para Windows e destinado ao uso pessoal. A distribuição pública poderá ser avaliada após a validação do produto. A stack inicial definida para o projeto é Electron, React, TypeScript e Electron Vite.

## Objetivos do produto

- **Minimalismo.** Dar prioridade ao conteúdo da web e manter os controles de navegação e de abas acessíveis em uma interface enxuta.
- **Desempenho.** Manter a interface fluida e medir o uso de recursos em cenários representativos para orientar otimizações.
- **Privacidade.** Permitir o uso sem conta, sem telemetria própria e com armazenamento local por padrão.
- **Segurança.** Isolar páginas externas dos recursos privilegiados da aplicação e aplicar configurações seguras desde o primeiro uso.
- **Personalização.** Oferecer escolhas de tema e, em versões posteriores, controles de privacidade, desempenho e densidade visual por meio do modo imersivo.

## Requisitos funcionais do MVP

| ID | Requisito | Comportamento esperado |
| --- | --- | --- |
| MVP-01 | Navegação com Chromium | Carregar páginas web no Windows. Disponibilizar ações de voltar, avançar e recarregar na aba ativa, respeitando seu histórico de navegação. |
| MVP-02 | Abas verticais e sidebar retrátil | Criar, selecionar e fechar abas em uma lista vertical. Recolher e expandir a sidebar sem interromper as páginas abertas. |
| MVP-03 | Barra de endereço e pesquisa | Mostrar a URL da aba ativa. Abrir o endereço informado ou executar uma busca quando houver autorização para usar um provedor externo configurado. Enviar a consulta somente após a confirmação do usuário. |
| MVP-04 | Página inicial | Exibir uma página local e minimalista ao abrir uma nova aba, com acesso direto à barra de endereço e pesquisa. |
| MVP-05 | Histórico local e favoritos | Registrar visitas no perfil normal e permitir consultar e limpar o histórico. Permitir adicionar, abrir e remover favoritos. Preservar ambos localmente entre reinícios. |
| MVP-06 | Gerenciador de downloads | Exibir o estado e o progresso de downloads, permitir cancelar transferências em andamento e localizar arquivos concluídos. |
| MVP-07 | Atalhos de teclado | Dar acesso por teclado à barra de endereço e às ações de criar, alternar e fechar abas, voltar, avançar e recarregar. |
| MVP-08 | Temas claro e escuro | Permitir alternar o tema da interface do navegador e preservar a escolha entre reinícios. |

## Requisitos funcionais de versões posteriores

| Funcionalidade | Comportamento esperado |
| --- | --- |
| Restauração de sessão | Reabrir as abas da sessão normal anterior e recuperar a aba selecionada quando houver estado válido. Excluir sessões privadas da restauração. |
| Modo imersivo | Ocultar os controles da interface para ampliar a área de conteúdo e oferecer um comando para trazê-los de volta. |
| Bloqueio de anúncios e rastreadores | Bloquear requisições de acordo com regras documentadas e permitir ajustar o bloqueio por site em caso de incompatibilidade. O uso de fontes externas depende de autorização. |
| Controle de permissões por site | Exibir, alterar e revogar decisões por origem para permissões compatíveis, como câmera, microfone e localização. |
| Navegação privada | Isolar a sessão privada do perfil normal. Descartar cookies e dados de navegação da sessão ao encerrá-la, sem adicionar visitas ao histórico persistente. Arquivos salvos por ação do usuário permanecem no disco. |
| Gerenciamento de cookies | Permitir consultar e apagar cookies por site e limpar todos os cookies do perfil normal. |
| Carregamento de abas sob demanda | Adiar o carregamento de abas restauradas em segundo plano até sua seleção. |
| Descarte inteligente de abas inativas | Liberar recursos de abas elegíveis e recarregá-las quando selecionadas. Preservar a aba ativa e proteger atividades detectáveis em andamento, como reprodução de áudio e preenchimento de formulários. |
| Monitoramento de recursos | Exibir o consumo de memória e CPU do navegador. Atribuir métricas a abas quando a separação dos processos permitir. |
| Configurações de privacidade e desempenho | Reunir controles para gerenciamento de dados locais, bloqueio, permissões e comportamento das abas, com descrição do efeito de cada opção. |

## Fora do escopo

- Suporte a macOS, Linux e dispositivos móveis.
- Contas do Nox, sincronização entre dispositivos e backup em nuvem gerenciado pelo navegador.
- Loja de extensões e compatibilidade garantida com extensões do Chrome.
- Serviços próprios de VPN, proxy ou pesquisa.
- Distribuição pública, assinatura de instaladores e atualização automática nesta etapa. A manutenção da engine faz parte do produto desde o MVP.

## Requisitos não funcionais

- **Uso sem conta.** A instalação e os fluxos do navegador devem funcionar sem cadastro ou autenticação no Nox. Sites visitados podem exigir suas próprias contas.
- **Telemetria e armazenamento.** O Nox não deve coletar nem enviar telemetria própria. Histórico, favoritos e preferências devem permanecer no dispositivo por padrão. O uso de serviços externos pela aplicação exige autorização.
- **Responsividade.** A interface deve se adaptar ao redimensionamento da janela e manter os controles essenciais acessíveis. Carregamentos de páginas e downloads devem ocorrer sem bloquear as interações da interface.
- **Isolamento.** Manter os mecanismos de segurança do Electron ativos, com `nodeIntegration` desabilitado e `contextIsolation` e `sandbox` habilitados. Restringir, tipar e validar o IPC. Nunca expor APIs privilegiadas a páginas externas nem ignorar erros de certificados.
- **Permissões por padrão.** Negar solicitações web de acesso a recursos sensíveis na ausência de autorização explícita. A interface para administrar decisões por site será entregue em versões posteriores.
- **Compatibilidade.** Validar fluxos de sites modernos em uma matriz representativa que inclua navegação HTTPS, formulários, aplicações web interativas e reprodução de mídia.
- **Consumo de recursos.** Medir tempo de inicialização, uso de memória e CPU e tempo de resposta da interface em cenários reproduzíveis. Preservar os requisitos de segurança ao otimizar.
- **Manutenção da engine.** Revisar regularmente as versões do Electron e do Chromium incluído, acompanhar correções de segurança e validar os fluxos principais após cada atualização.

## Critérios de sucesso

- **Navegação.** Em uma instalação Windows, abrir uma página por URL, realizar uma busca com um provedor autorizado e exercitar voltar, avançar e recarregar. Confirmar que a barra de endereço acompanha a aba ativa e que a página inicial abre localmente.
- **Interface.** Abrir, alternar e fechar abas usando a sidebar e os atalhos. Recolher e expandir a sidebar, alternar o tema e redimensionar a janela durante um carregamento. Verificar que os controles continuam acessíveis e que a escolha de tema persiste após a reabertura.
- **Dados locais e downloads.** Registrar uma visita e um favorito, reabrir o aplicativo e verificar a persistência local. Limpar o histórico e confirmar que os favoritos permanecem disponíveis. Concluir um download, localizar o arquivo e cancelar outro em andamento.
- **Privacidade e segurança.** Percorrer os fluxos do MVP sem cadastro e inspecionar o tráfego para verificar a ausência de telemetria própria. Confirmar que a busca só envia dados após a confirmação, que uma página externa não acessa APIs privilegiadas e que certificados inválidos e permissões sensíveis sem autorização são bloqueados.
- **Compatibilidade e manutenção.** Registrar os fluxos aprovados e as falhas encontradas na matriz de sites em Windows. Repetir a validação após atualizar a engine e registrar a versão usada.
- **Referência de desempenho.** Registrar uma linha de base para inicialização, navegação com uma aba e navegação com múltiplas abas, identificando hardware, versão do Windows, versão da engine, carga de trabalho e número de repetições. Definir metas com base nas medições. Qualquer alegação comparativa de desempenho ou privacidade exige validação técnica reproduzível, com método e condições documentados.

## Limitações conhecidas

- A compatibilidade depende da versão do Chromium e dos requisitos de cada site. Reprodução de mídia protegida por DRM e integrações específicas de outros navegadores exigem validação própria.
- O desempenho varia conforme o hardware, as páginas, o número de abas e os processos compartilhados. A versão inicial ainda não dispõe de uma linha de base ou de metas quantitativas validadas.
- Sites acessados e provedores de pesquisa autorizados recebem dados necessários a suas operações. A navegação privada limita a retenção local e mantém a atividade visível aos serviços acessados e à infraestrutura de rede.
- O bloqueio depende da cobertura das regras e pode afetar funções dos sites. Ao recarregar uma aba descartada, o estado mantido apenas na memória da página pode se perder.
