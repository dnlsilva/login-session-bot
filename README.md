# Bot de login + sessão

Automatiza o **login** em sites (plataforma "lobby" white-label), **salva a sessão**
(cookies + localStorage) por usuário e, depois, **reabre o site já logado** com a
sessão salva — sem digitar usuário/senha de novo.

## Como funciona

1. `login` abre o site em modo **headless** (sem janela), troca para a aba "Login",
   preenche usuário/senha e salva a sessão em `sessions/<site>/<usuario>.json`.
2. `open` carrega a sessão salva (`storageState`) num navegador novo e abre o site
   **já autenticado**, tirando um screenshot de comprovação.

A sessão real fica no `localStorage` (chave `web__lobby__persisted__user`, com
`jwt_token` + `session_key`) e espelhada em cookie. O Playwright salva e restaura
ambos via `storageState()`.

> Os 5 sites são a **mesma plataforma** (mesma rota `/home/login`, mesmo botão
> `#insideLoginSubmitClick`), então um único fluxo de login atende a todos.

## Uso

```bash
# listar sites/usuários e quem já tem sessão salva
node bot.js list

# logar um usuário (busca pelo username em accounts.json)
node bot.js login SEU_USUARIO

# logar todos os usuários de um site
node bot.js login --site 888win

# logar todos os usuários de todos os sites
node bot.js login --all

# abrir a sessão salva (já logado) e screenshot de prova
node bot.js open SEU_USUARIO

# abrir/verificar todas as sessões salvas
node bot.js open --all
```

Opções:

- `--headed` — abre uma janela visível (em vez de headless)
- `--tiny` — viewport bem pequeno (usar junto de `--headed`)

## Configuração

As credenciais reais ficam em `accounts.json` (arquivo **local, não versionado**).
O repositório traz apenas o template `accounts.example.json` — copie e preencha:

```bash
cp accounts.example.json accounts.json
```

Formato (site → usuários):

```json
{
  "sites": {
    "888win": {
      "label": "Familia 888 (com envelopes)",
      "url": "https://www.888win14.vip/",
      "users": [
        { "username": "SEU_USUARIO", "password": "SUA_SENHA" }
      ]
    }
  }
}
```

Para adicionar um usuário/site, basta editar esse JSON e rodar `node bot.js login <usuario>`.

> 🔒 `accounts.json` e `sessions/` estão no `.gitignore` (contêm credenciais e tokens).
> Mantenha-os **fora** do versionamento se o repositório for público.

## Estrutura de arquivos

```
accounts.json          # credenciais reais (local, gitignored)
accounts.example.json  # template (versionado)
bot.js                 # script principal (login / open / list)
docs/index.html        # site do GitHub Pages (documentação)
sessions/              # sessões salvas por site/usuário (+ .png de prova)
```

## Instalação

```bash
npm install          # instala o Playwright
npx playwright install chromium   # baixa o Chromium (1ª vez)
```