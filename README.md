# Precifica Aí 🏠

Avaliação imobiliária para o mercado de Goiás: preço de mercado, parecer por matrícula, ponto comercial, BTS, terrenos e fazendas. Funciona como app no celular (instalável pela tela de início), pela web e por WhatsApp/Telegram.

## Stack

- **Backend:** Node.js + Express, PostgreSQL
- **IA:** Claude (Anthropic) para leitura de matrícula, fotos e pareceres; Perplexity para pesquisa de anúncios
- **Dados:** portais (ZAP, VivaReal, OLX, Imovelweb) via Zyte, Planta Genérica de Valores, IBGE, OpenStreetMap, Google Places e os fechamentos registrados pelo corretor
- **Canais:** interface web/app, Evolution API (WhatsApp), Telegram
- **Deploy:** Railway (deploy automático a cada push na `main`)

## Acesso

Com `APP_SENHA` definida, a interface e as rotas `/api` exigem login.

| Quem | Como entra |
|---|---|
| Pessoa, pelo app ou navegador | Senha definida em `APP_SENHA`. A sessão dura 30 dias e se renova com o uso. |
| Outro sistema (Bens Gestão, Apê, scripts) | Cabeçalho `X-API-Key` com o valor de `API_KEY`, em qualquer rota `/api`. |

Sem `APP_SENHA` o app abre **sem login** para quem tiver o link. O login passa a valer assim que a variável é criada. Ficam fora dele apenas `/health`, os webhooks (`/webhook`, `/telegram`) e os arquivos de instalação do app (manifesto e ícones).

## Instalar no iPhone

1. Abra o endereço do app no **Safari**.
2. Toque em **Compartilhar** → **Adicionar à Tela de Início**.
3. Abra pelo ícone e entre com a senha, se houver (o app instalado guarda a própria sessão).

No Android (Chrome): menu **⋮** → **Instalar app**.

## Duas partes que não se misturam

**Preço** (`/avaliar`, Amostragem, Matrícula, Fazendas, Empresa, FIPE) usa anúncios, negócios fechados e a planta de valores da Prefeitura. **Inteligência** (ponto comercial, melhor bairro, terreno, BTS, prédio, alugar × vender) usa mapa e entorno. Fonte de inteligência não entra no preço, não atrasa e não muda o valor. A tela **Fontes** mostra cada uma por parte e testa com uma consulta de verdade.

| Fonte | Parte | Precisa de |
|---|---|---|
| Chaves na Mão, pela interface do portal para agentes | Preço, opcional | autorização do portal e `CHAVES_ATIVO=1` |
| Perplexity | Preço | `PERPLEXITY_API_KEY` |
| Zyte (ZAP, VivaReal, OLX, Imovelweb) | Preço, opcional | `ZYTE_API_KEY` e `SCRAPING_ATIVO=1` |
| OpenStreetMap | Inteligência | nada |
| Google | Inteligência, opcional | `GOOGLE_PLACES_API_KEY` e `GOOGLE_ATIVO=1` |

## Amostragem (área grande)

`src/data/amostragem.js` ajusta cada amostra ao imóvel, um passo por vez: pedido ou fechado, construção, tamanho e rua. O tamanho usa a fórmula de Abunahman no lugar do antigo corte fixo de 35%. O local compara rua com rua pela planta de 2023 (`pgvRuasCentro.js`, só o Centro de Anápolis) e, sem rua, a mediana do bairro. Com construções, saem três contas lado a lado: custo, aluguel e imóveis já construídos à venda.

O resultado vira PDF em duas versões (`src/data/amostragemPdf.js`): a do cliente e a técnica, com critérios, ajustes e ofertas excluídas. A conta é refeita no servidor. A assinatura digitalizada só entra se for marcada naquele PDF. Telefone, endereço e CRECI ficam em `src/data/marca.js`.

Cada busca fica guardada no banco (`amostragem_buscas`) com todos os anúncios e links, inclusive os que ficaram fora da conta. Aparece em **Buscas guardadas**, na própria tela, para conferir depois de onde veio um preço.

Sem amostra suficiente não sai preço: menos de 3 não dá nada, menos de 5 dá só a faixa. O que é julgamento (desconto do pedido, valor sem rua, frentes, quanto resta da construção, vacância, renda) aparece na tela e pode ser trocado; os padrões estão em `PADRAO`. É estudo de mercado, não laudo.

Testes: `npm test`. Um caso de referência com sete ofertas do Centro está entre eles. `node test/tela/gerar.js > /tmp/tela.html` gera uma página que mostra as telas em tamanho de iPhone, com dados de exemplo.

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
| `GOOGLE_PLACES_API_KEY` | Ponto comercial e entorno (só com `GOOGLE_ATIVO=1`) |
| `DATABASE_URL` | PostgreSQL (a Railway fornece) |

## Custos sob controle

- **Google:** desligado por padrão. Ligado, o app para sozinho em `GOOGLE_TETO_DIA` (150) e `GOOGLE_TETO_MES` (1.500), e guarda cada resposta por 30 dias. Defina também a cota diária no console do Google Cloud: é a única trava que vale para qualquer app ou erro de código.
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
