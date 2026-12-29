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
| Google (Places API New) | Inteligência, opcional | `GOOGLE_PLACES_API_KEY` e `GOOGLE_ATIVO=1` |

## Os dois serviços

**Valor do m²** (`public/servicos.js`): tipo e bairro bastam. É a mesma busca e o mesmo cálculo da Amostragem, mostrados por m². Sem área, usa o tamanho testado de cada tipo.

**Estudo detalhado** (`src/data/estudo.js`, rota `/api/estudo`): abre com a resposta e mostra a conta embaixo. Não cria preço novo.

| | Pergunta | O que decide |
|---|---|---|
| Residencial | Vale a pena comprar? | preço pedido, parcela da proposta do banco e aluguel |
| | Vale a pena vender? | o dinheiro da venda na Selic contra o aluguel |
| | Onde alugar? | o mesmo imóvel em até quatro bairros, contra o orçamento |
| Comercial | Comprar ou alugar este imóvel? | custo real por mês, faturamento do ramo e concorrentes |
| | Vale a pena vender ou alugar? | o mesmo do residencial, mais o rendimento e que negócio paga o aluguel |

Sim ou não só sai com preço firme ou informado pelo cliente. O preço de anúncio em teste é refeito 30% acima e abaixo e vira "indício", só para a equipe. Concorrentes têm duas entradas: `mapa`, a contagem do Google, com nome e nota só na tela e faixa no PDF; e `visita`, a lista que a equipe anota, que pode ir ao PDF. Sem nenhuma, a seção fica pendente. "Onde alugar" usa só anúncios, sem Google. ITBI e índices têm fonte e data no topo do módulo: `ITBI`, `SUBIU`, `RENDE_NO_PAIS`.

## Amostragem

Dá valor por aproximação a loja, prédio, galpão ou terreno. Bastam o bairro, a rua, o tipo e a área; aluguel pago, área medida e terreno são opcionais e só deixam a conta mais firme. É estudo de mercado, não laudo.

**Imóvel construído** (`src/data/construido.js`): média de duas contas.

1. **Prontos:** valor do meio das ofertas de imóveis prontos, por m² de loja. Andar de cima e galpão contam metade, cobertura um quarto.
2. **Aluguel:** aluguel pago ou estimado por anúncios, menos negociação e tempo vago, a 9% ao ano.

Terreno mais construção usada serve só para conferir. Se o terreno vazio valer mais que o conjunto, o valor é o do terreno. Terreno que sobra além do necessário soma à parte.

**Terreno**, ou imóvel com construção menor que 20% dele (`src/data/amostragem.js`): média das ofertas do bairro com o valor do meio das áreas de porte parecido na cidade. O local compara rua com rua pela planta de 2023 (`pgvRuasCentro.js`, só o Centro de Anápolis) e, sem rua, a mediana do bairro.

Aluguéis que variam demais (margem acima de 20%) ficam fora da conta quando há 5 ofertas ou mais. Com menos de 3 ofertas, ou com as duas contas mais de 50% distantes, sai só a faixa ou nada. Os pesos ficam em `PADRAO` e podem ser trocados na tela, em Mais detalhes.

**Busca** (`src/data/buscaAmostras.js`): até três grupos, prontos à venda, aluguéis e terrenos, só os que a conta usa. Cada grupo faz duas pesquisas na Perplexity e uma leitura no Claude; com menos de 5 ofertas ou 8 aluguéis que sirvam no bairro, repete nos vizinhos e na cidade. O custo de cada busca aparece na tela e fica guardado.

**Reaproveitamento** (`src/data/reaproveitar.js`): anúncio já lido no bairro vale por 30 dias, contados do dia da leitura. Quando os guardados bastam (12 casas ou apartamentos, 8 aluguéis, comerciais ou lotes), ou o mesmo bairro e porte foi procurado nos últimos 7 dias, a conta não busca nem gasta. O botão "Procurar anúncios novos" força a busca, que só lê páginas ainda não lidas.

**Aluguel** (`finalidade: 'aluguel'`): preço por mês de casa, apartamento, loja e galpão, pela mesma fila de ofertas usada na venda (`src/data/residencial.js`). Comercial com poucas ofertas no bairro usa as da cidade. No apartamento, à venda ou para alugar, três anúncios do mesmo prédio ou rua passam a dar o preço; o nome do prédio pode ir no campo da rua. No aluguel de casa e loja, o dobro da área vale 1,4 vez. O aviso verde só sai para os tipos listados em `TESTADOS`; aluguel ainda não tem nenhum. Na venda de casa, o preço só com as de área próxima (até 40% de diferença) tem de bater com o de todas, a menos de 8%.

**Buscas guardadas** (`amostragem_buscas`): todos os anúncios e links, inclusive os que ficaram fora da conta, para conferir depois de onde veio um preço.

**PDF** (`src/data/amostragemPdf.js`): versão do cliente e versão técnica, com critérios, ajustes e ofertas excluídas. A conta é refeita no servidor. A assinatura digitalizada só entra se for marcada naquele PDF. Telefone, endereço e CRECI ficam em `src/data/marca.js`.

Testes: `npm test`. `node test/tela/gerar.js > /tmp/tela.html` gera uma página com as telas em tamanho de iPhone, com dados de exemplo.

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
| `MODELO_LEITURA` | Opcional: modelo que lê os anúncios (padrão `claude-haiku-5-5`; o anterior era `claude-haiku-4-5`). Compare antes em Fontes, "Comparar a IA de leitura" |
| `ZYTE_API_KEY` + `SCRAPING_ATIVO=1` | Anúncios dos portais |
| `GOOGLE_PLACES_API_KEY` | Ponto comercial (só com `GOOGLE_ATIVO=1`) |
| `DATABASE_URL` | PostgreSQL (a Railway fornece) |

## Custos sob controle

- **Google:** desligado por padrão, e usado só no ponto comercial, por um serviço só: Text Search da Places API (New). Uma análise faz 1 busca com nota (1.000 grátis por mês, depois US$ 35 por mil) e até 6 buscas só de identificador (grátis, e guardadas por 180 dias). O app conta todas como se fossem pagas e para em **28 por dia e 850 por mês**, com reserva no banco antes de cada chamada. `GOOGLE_TETO_DIA` e `GOOGLE_TETO_MES` só conseguem baixar esses números. No console do Google, ponha **32 por dia** em cada linha "per day" da Places API (New): 32 x 31 = 992, então nem uma chave vazada passa da parte grátis. Alerta de orçamento do Google só avisa, não para nada.
- **O que se guarda do Google:** só o identificador do lugar. Nome, endereço e nota aparecem na tela com o crédito "Google Maps" e não vão para o Histórico nem para o PDF, que levam a leitura em faixas (`paraGuardar` em `src/data/pontoComercial.js`).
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
