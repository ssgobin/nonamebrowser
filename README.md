# Nox Browser

Aplicação desktop para Windows. A janela inicial exibe a interface React local.

## Executar no Windows

Use Node.js 22.12 ou superior com npm. Execute os comandos a partir da raiz do repositório no PowerShell.

```powershell
npm install
npm run dev
```

Na primeira execução, o npm prepara o binário oficial do Electron. O servidor de desenvolvimento roda localmente em `127.0.0.1:5173`. Mantenha essa porta disponível. Confira se a janela exibe **Nox Browser**, redimensione-a e verifique o terminal. Erros do renderer são encaminhados ao terminal. Feche a janela para encerrar a execução.

## Validar o build

```powershell
npm run typecheck
npm run build
npm run preview
```

O build gera os arquivos em `out/`. A prévia abre a interface compilada em `nox://app/index.html`, com recursos locais e política de conteúdo própria. Confira novamente o texto na janela e a ausência de erros no terminal. Use `npm ci` para reinstalar as versões do lockfile.
