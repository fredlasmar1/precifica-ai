# Precifica Aí 🏠

Avaliação imobiliária para o mercado de Goiás: preço de mercado, parecer por matrícula, ponto comercial, BTS, terrenos e fazendas. Funciona como app no celular (instalável pela tela de início), pela web e por WhatsApp/Telegram.

## Stack

- **Backend:** Node.js + Express, PostgreSQL
- **IA:** Claude (Anthropic) para leitura de matrícula, fotos e pareceres; Perplexity para pesquisa de anúncios
- **Dados:** portais (ZAP, VivaReal, OLX, Imovelweb) via Zyte, Planta Genérica de Valores, IBGE, OpenStreetMap, Google Places e os fechamentos registrados pelo corretor
- **Canais:** interface web/app, Evolution API (WhatsApp), Telegram
- **Deploy:** Railway (deploy automático a cada push na `main`)

## Acesso

A interface e as rotas `/api` exigem login.

| Quem | Como entra |
|---|---|
| Pessoa, pelo app ou navegador | Senha definida em `APP_SENHA`. A sessão dura 30 dias e se renova com o uso. |
| Outro sistema (Bens Gestão, Apê, scripts) | Cabeçalho `X-API-Key` com o valor de `API_KEY`, em qualquer rota `/api`. |

Sem `APP_SENHA` o app fica **bloqueado**, não aberto. Ficam fora do login apenas `/health`, os webhooks (`/webhook`, `/telegram`) e os arquivos de instalação do app (manifesto e ícones).

## Instalar no iPhone

1. Abra o endereço do app no **Safari**.
2. Toque em **Compartilhar** → **Adicionar à Tela de Início**.
3. Abra pelo ícone e entre com a senha (o app instalado guarda a própria sessão).

No Android (Chrome): menu **⋮** → **Instalar app**.

## Análises longas

Um laudo leva de 15 segundos a 2 minutos. A tela pede a análise como tarefa (`POST /api/jobs`) e busca o resultado a cada poucos segundos (`GET /api/jobs/:id`), então bloquear a tela do celular no meio não perde o laudo. Chamar a rota direto (`POST /api/avaliar` etc.) continua funcionando como antes. Detalhes em `src/jobs.js`.

## Variáveis de ambiente

Lista completa e comentada em [`.env.example`](.env.example). As essenciais:

| Variável | Para quê |
|---|---|
| `APP_SENHA` | Senha de acesso ao app |
| `API_KEY` | Chave para chamadas de outros sistemas |
| `ANTHROPIC_API_KEY` | IA (Claude) |
| `PERPLEXITY_API_KEY` | Pesquisa de anúncios |
| `ZYTE_API_KEY` + `SCRAPING_ATIVO=1` | Anúncios dos portais |
| `GOOGLE_PLACES_API_KEY` | Ponto comercial e entorno |
| `DATABASE_URL` | PostgreSQL (a Railway fornece) |

## Custos sob controle

- **Google:** o app para sozinho em `GOOGLE_TETO_DIA` (300) e `GOOGLE_TETO_MES` (1.500), e guarda cada resposta por 30 dias. Defina também a cota diária no console do Google Cloud: é a única trava que vale para qualquer app ou erro de código.
- **Zyte:** cobrado por uso, com cache por bairro. Conta suspensa aparece pelo nome no log, em `/api/uso` e em alerta no Telegram.
- **OpenStreetMap:** gratuito; quando o servidor público falha, o app desiste em segundos e segue o laudo sem ele.
- `GET /api/uso` mostra o consumo e os alertas.

## Rodando local

```bash
npm install
cp .env.example .env   # preencha as chaves
npm run dev
```

## Webhook do WhatsApp (Evolution API)

```
URL: https://seu-app.railway.app/webhook
Eventos: messages.upsert
```
