# Nox Browser

Aplicação desktop para Windows. A janela inicial exibe a interface React local e uma view de navegação com a página fixa `https://example.com/`.

## Executar no Windows

Use Node.js 22.13 ou superior na série 22, ou Node.js 24 ou superior, com npm. Execute os comandos a partir da raiz do repositório no PowerShell.

```powershell
npm install
npm run dev
```

Na primeira execução, o npm prepara o binário oficial do Electron. O servidor de desenvolvimento roda localmente em `127.0.0.1:5173`. Mantenha essa porta disponível. Com acesso à rede, confira **Nox Browser** e a versão no topo e o conteúdo de `example.com` abaixo.

Para validar a barra, digite `example.com` e pressione Enter. Confira o endereço HTTPS confirmado no campo. Digite `React TypeScript tutorial` e pressione Enter para abrir os resultados no DuckDuckGo. Se houver um servidor local na porta 3000, `localhost:3000` abre esse endereço por HTTP.

Abra três páginas pela barra de endereço e use **Voltar** e **Avançar**. Confira se o campo mostra o destino confirmado e se os botões ficam desabilitados nas extremidades do histórico. Clique em uma página e repita com Alt+← e Alt+→.

Use **Recarregar**, Ctrl+R ou F5 para recarregar a página. Ctrl+Shift+R e Ctrl+F5 ignoram o cache da página. Durante um carregamento, o botão muda para **Interromper carregamento**. Ao concluir ou interromper a carga, o indicador desaparece. Para reproduzir um carregamento controlado em loopback, execute `npm run test:integration -- tests/integration/navigation-loading.spec.ts`.

Clique na página e pressione Ctrl+L para focar a barra e selecionar seu conteúdo. Digite um rascunho e pressione Escape para restaurar o endereço atual. Redimensione a janela e confira se a barra continua acessível. Feche a janela para encerrar a execução.

## Qualidade do código

| Comando                | O que faz                                                         |
| ---------------------- | ----------------------------------------------------------------- |
| `npm run lint`         | Verifica o código com ESLint. Erros e avisos reprovam a execução. |
| `npm run lint:fix`     | Aplica as correções automáticas do ESLint.                        |
| `npm run format`       | Formata o código, as configurações e o README com Prettier.       |
| `npm run format:check` | Verifica a formatação sem escrever nos arquivos.                  |

O ESLint verifica a sintaxe TypeScript e TSX com o parser Oxc e aplica as regras recomendadas de React e Hooks no renderer. A análise de tipos continua no `npm run typecheck`, com TypeScript em modo `strict`.

## Testes automatizados

| Comando                 | O que faz                                                   |
| ----------------------- | ----------------------------------------------------------- |
| `npm test`              | Executa a suíte uma vez.                                    |
| `npm run test:watch`    | Executa novamente os testes afetados ao salvar alterações.  |
| `npm run test:coverage` | Gera a cobertura V8 no terminal e em `coverage/index.html`. |

- Coloque testes de módulos que executam em Node.js em `tests/unit/node/`, com o sufixo `.test.ts`.
- Coloque testes da interface em `tests/unit/renderer/`, com o sufixo `.test.tsx` para JSX ou `.test.ts` para módulos sem JSX. Esse projeto usa jsdom e limpa o DOM após cada teste.
- Importe `test` e `expect` de `vitest` e teste os módulos reais. Para componentes, renderize com `@testing-library/react` e consulte a interface por atributos acessíveis. O teste de `App` verifica o título principal pelo papel de cabeçalho.

A cobertura inclui os módulos TypeScript em `src/` e serve para identificar caminhos ainda sem teste. Os testes em jsdom verificam o comportamento no DOM. A janela nativa e os controles de segurança do Electron exigem validação no aplicativo.

### Integração com Electron

Execute a suíte em uma sessão gráfica do Windows, na raiz do repositório, após instalar as dependências.

```powershell
npm run test:integration
```

O comando prepara o Electron local, compila o projeto em `out/` e executa o Playwright com o binário do Electron. A primeira execução pode baixar o binário oficial do Electron. A suíte dispensa os navegadores adicionais do Playwright.

A fixture TLS requer OpenSSL 3.4 ou superior e usa uma CA exclusiva para validar a cadeia em loopback. A suíte mantém o armazenamento de certificados do Windows intacto. [Matriz de segurança e fixture TLS](docs/SECURITY.md#matriz-de-segurança)

Os cenários ficam em `tests/integration/`, em arquivos `*.spec.ts`. Importe `test` de `electron.fixture.ts` para abrir uma instância por cenário, com dados de usuário e de sessão em um diretório temporário. O inicializador dos testes redireciona a URL inicial para uma fixture em loopback antes da requisição de rede. O encerramento de cada cenário aguarda os processos da instância e remove o perfil temporário.

A suíte verifica a janela e a interface React, as proteções efetivas do renderer, a CSP, os bloqueios de navegação e de pop-ups, a recuperação após uma falha real e o encerramento normal. O suporte do Playwright ao Electron é experimental. A execução cobre o aplicativo compilado em `out/`. A validação do instalador e do aviso nativo após esgotar as tentativas de recuperação fica fora desta suíte.

## Validar o build

```powershell
npm run typecheck
npm run build
npm run preview
```

O build gera os arquivos em `out/`. A prévia abre a interface compilada em `nox://app/index.html` e carrega a página fixa em uma view separada. Em caso de falha, a interface mostra o endereço e as ações disponíveis. Use **Tentar novamente** para carregar o mesmo destino ou **Voltar à página anterior** para sair da tela de erro quando houver uma página anterior. Para reproduzir a falha de conexão e a recuperação com um servidor local, execute `npm run test:integration -- tests/integration/navigation-errors.spec.ts`. Use `npm ci` para reinstalar as versões do lockfile.

## Verificar a recuperação do renderer no Windows

A aplicação usa processos renderer distintos para a interface e para a página. Execute estes cenários de integração para provocar falhas na view exata de uma instância de teste.

```powershell
npm run test:integration -- --grep 'recupera o renderer interno'
npm run test:integration -- --grep 'recupera o renderer externo'
```

O primeiro cenário confirma a recuperação da interface interna. O segundo confirma a tela de erro externa e a criação de um novo processo de conteúdo após **Tentar novamente**, com o histórico preservado.
