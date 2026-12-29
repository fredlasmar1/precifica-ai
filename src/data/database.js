const { Pool } = require('pg');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.NODE_ENV === 'production' ? { rejectUnauthorized: false } : false
});

/**
 * Inicializa as tabelas do banco.
 * Chamado uma vez no boot do servidor.
 */
async function inicializar() {
  const client = await pool.connect();
  try {
    await client.query(`

      -- Mapeamento da cidade: bairros, perfil, vizinhanças
      CREATE TABLE IF NOT EXISTS bairros (
        id SERIAL PRIMARY KEY,
        cidade VARCHAR(100) NOT NULL,
        bairro VARCHAR(100) NOT NULL,
        zona VARCHAR(50),                    -- norte, sul, leste, oeste, centro
        perfil VARCHAR(50),                  -- alto padrão, médio, popular, comercial, industrial
        descricao TEXT,                      -- o que o sistema aprendeu sobre o bairro
        aptidao_comercial TEXT,              -- que tipo de comércio/serviço funciona bem ali
        vizinhos TEXT[],                     -- bairros que fazem divisa
        ruas_valorizadas TEXT[],             -- ruas/avenidas que valem mais
        pontos_referencia TEXT[],            -- shoppings, praças, escolas famosas
        fatores_positivos TEXT[],
        fatores_negativos TEXT[],
        fonte VARCHAR(50) DEFAULT 'pesquisa',-- 'pesquisa' ou 'corretor'
        atualizado_em TIMESTAMP DEFAULT NOW(),
        UNIQUE(cidade, bairro)
      );

      -- Preços de mercado por bairro/tipo (sempre da Perplexity/portais)
      CREATE TABLE IF NOT EXISTS precos_mercado (
        id SERIAL PRIMARY KEY,
        cidade VARCHAR(100) NOT NULL,
        bairro VARCHAR(100) NOT NULL,
        tipo VARCHAR(50) NOT NULL,           -- terreno, casa, apartamento, comercial
        finalidade VARCHAR(20) NOT NULL,     -- venda, aluguel
        preco_m2 NUMERIC NOT NULL,
        faixa_min NUMERIC,
        faixa_max NUMERIC,
        amostras INT DEFAULT 0,
        confianca VARCHAR(20),               -- alta, media, baixa
        fonte VARCHAR(100),
        condominio VARCHAR(200) DEFAULT '',                  -- Perplexity, OLX, etc.
        comparativos JSONB,                  -- lista de anúncios encontrados
        pesquisado_em TIMESTAMP DEFAULT NOW(),
        UNIQUE(cidade, bairro, tipo, finalidade, condominio)
      );

      -- Histórico de todas as avaliações feitas
      CREATE TABLE IF NOT EXISTS avaliacoes (
        id SERIAL PRIMARY KEY,
        cidade VARCHAR(100),
        bairro VARCHAR(100),
        endereco TEXT,
        tipo VARCHAR(50),
        finalidade VARCHAR(20),
        metragem NUMERIC,
        quartos INT,
        vagas INT,
        conservacao VARCHAR(30),
        diferenciais TEXT[],
        preco_m2_mercado NUMERIC,
        preco_m2_ajustado NUMERIC,
        preco_recomendado NUMERIC,
        preco_minimo NUMERIC,
        preco_maximo NUMERIC,
        fontes TEXT[],
        confianca VARCHAR(20),
        analise_rua JSONB,
        laudo TEXT,
        canal VARCHAR(20),                   -- web, telegram, whatsapp
        criado_em TIMESTAMP DEFAULT NOW()
      );

      -- Feedbacks do corretor (para aprendizado)
      CREATE TABLE IF NOT EXISTS feedbacks (
        id SERIAL PRIMARY KEY,
        avaliacao_id INT REFERENCES avaliacoes(id),
        cidade VARCHAR(100),
        bairro VARCHAR(100),
        tipo VARCHAR(50),
        finalidade VARCHAR(20),
        preco_sistema NUMERIC,               -- o que o sistema sugeriu
        preco_corretor NUMERIC,              -- o que o corretor disse que é certo
        comentario TEXT,                     -- observação do corretor
        criado_em TIMESTAMP DEFAULT NOW()
      );

      -- Conhecimento geral da cidade (pesquisado pela Perplexity)
      CREATE TABLE IF NOT EXISTS conhecimento_cidade (
        id SERIAL PRIMARY KEY,
        cidade VARCHAR(100) NOT NULL UNIQUE,
        perfil_geral TEXT,                   -- pesquisa de perfil da Perplexity
        fonte TEXT,
        citacoes TEXT[],
        pesquisado_em TIMESTAMP DEFAULT NOW()
      );

    `);
    // Tabela de histórico de laudos por usuário
    await pool.query(`
      CREATE TABLE IF NOT EXISTS historico_laudos (
        id SERIAL PRIMARY KEY,
        telegram_id VARCHAR(50) NOT NULL,
        tipo VARCHAR(50),
        finalidade VARCHAR(20),
        cidade VARCHAR(100),
        bairro VARCHAR(150),
        metragem DECIMAL,
        quartos INTEGER,
        preco_recomendado DECIMAL,
        preco_m2 DECIMAL,
        confianca VARCHAR(20),
        laudo_texto TEXT,
        gerado_em TIMESTAMP DEFAULT NOW()
      )
    `);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_historico_telegram ON historico_laudos(telegram_id, gerado_em DESC)`);

    // Contador de uso de APIs externas (custo) por mês
    await pool.query(`
      CREATE TABLE IF NOT EXISTS api_uso (
        mes TEXT NOT NULL,
        servico TEXT NOT NULL,
        chamadas INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (mes, servico)
      )
    `);

    // Histórico de avaliações (laudos salvos para consulta)
    await pool.query(`
      CREATE TABLE IF NOT EXISTS laudos (
        id SERIAL PRIMARY KEY,
        criado_em TIMESTAMP DEFAULT NOW(),
        tipo TEXT, finalidade TEXT, cidade TEXT, bairro TEXT, endereco TEXT, condominio TEXT,
        valor BIGINT,
        dados JSONB, resultado JSONB
      )
    `);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_laudos_data ON laudos(criado_em DESC)`);
    await pool.query(`ALTER TABLE laudos ADD COLUMN IF NOT EXISTS kind TEXT DEFAULT 'imovel'`);
    await pool.query(`ALTER TABLE laudos ADD COLUMN IF NOT EXISTS titulo TEXT`);

    // ─── fechamentos: por quanto o negócio REALMENTE fechou ───────────────────
    // A tabela `feedbacks` guarda OPINIÃO ("o corretor acha que vale X"). Esta
    // guarda TRANSAÇÃO. São coisas diferentes e a segunda vale muito mais:
    // anúncio é preço PEDIDO, fechamento é preço PAGO. Toda a amostra do motor
    // hoje é preço pedido — e é por isso que ninguém sabe dizer se o Jundiaí é
    // R$ 5,3 mil ou R$ 8,5 mil o m².
    //
    // É o único ativo do Precifica Aí que nenhum concorrente copia: a Perplexity
    // lê os mesmos anúncios para todo mundo; o que fechou na mão do corretor,
    // só quem perguntou tem.
    await pool.query(`
      CREATE TABLE IF NOT EXISTS fechamentos (
        id SERIAL PRIMARY KEY,
        laudo_id INT,                        -- laudo que originou (opcional)
        cidade VARCHAR(100),
        bairro VARCHAR(100),
        tipo VARCHAR(50),
        finalidade VARCHAR(20),
        metragem NUMERIC,
        valor_avaliado NUMERIC,              -- o que o sistema disse
        valor_anunciado NUMERIC,             -- por quanto foi anunciado (opcional)
        valor_fechado NUMERIC NOT NULL,      -- por quanto FECHOU — o dado de ouro
        dias_ate_fechar INT,
        observacao TEXT,
        criado_em TIMESTAMP DEFAULT NOW()
      );
    `);
    // Loja, sala ou galpão (o tipo dos três é comercial), onde fica e quando fechou de verdade.
    await pool.query(`ALTER TABLE fechamentos ADD COLUMN IF NOT EXISTS uso VARCHAR(20), ADD COLUMN IF NOT EXISTS endereco VARCHAR(160), ADD COLUMN IF NOT EXISTS fechado_em DATE`);
    await pool.query(`CREATE INDEX IF NOT EXISTS fechamentos_busca ON fechamentos (cidade, bairro, tipo, finalidade, criado_em DESC)`);

    // ─── pontos_fechados: o negócio que morreu = o ponto que vagou ────────────
    // O Google devolve business_status CLOSED_PERMANENTLY em toda varredura, e o
    // código jogava fora nas duas linhas que contam concorrente (para não sujar
    // a contagem). Só que negócio fechado é PONTO VAGO — e ponto vago é um
    // proprietário que ainda não procurou corretor. Chegar antes do anúncio é o
    // jogo inteiro.
    //
    // O dado é subproduto gratuito de consultas que já são pagas: toda análise
    // de ponto comercial varre o entorno de qualquer jeito.
    await pool.query(`
      CREATE TABLE IF NOT EXISTS pontos_fechados (
        place_id VARCHAR(200) PRIMARY KEY,
        nome TEXT,
        ramo TEXT,                            -- tipos do Google, separados por ,
        endereco TEXT,
        lat NUMERIC, lng NUMERIC,
        cidade VARCHAR(100),
        bairro VARCHAR(100),
        visto_fechado_em TIMESTAMP DEFAULT NOW(),   -- 1ª vez que vimos fechado
        ultima_verificacao TIMESTAMP DEFAULT NOW(),
        contatado BOOLEAN DEFAULT FALSE,            -- o corretor já bateu na porta
        observacao TEXT
      );
    `);
    await pool.query(`CREATE INDEX IF NOT EXISTS pontos_fechados_busca ON pontos_fechados (cidade, bairro, visto_fechado_em DESC)`);

    // ─── places_cache: a farmácia da esquina não muda toda semana ─────────────
    // NÃO havia cache de Google Places. Cada análise de ponto comercial custava
    // 10 chamadas, cada laudo de avaliação 5, cada estudo BTS 25 — e a mesma
    // pergunta sobre o MESMO bairro pagava tudo de novo, toda vez.
    //
    // O cacheFile.js existente grava em disco do container: na Railway isso some
    // a cada deploy, então nunca funcionou como cache de verdade. Aqui é
    // Postgres, que sobrevive.
    //
    // A chave arredonda a coordenada para 3 casas (~110m): duas consultas no
    // mesmo quarteirão são a mesma pergunta.
    await pool.query(`
      CREATE TABLE IF NOT EXISTS places_cache (
        chave VARCHAR(300) PRIMARY KEY,
        payload JSONB NOT NULL,
        criado_em TIMESTAMP DEFAULT NOW()
      );
    `);
    await pool.query(`CREATE INDEX IF NOT EXISTS places_cache_idade ON places_cache (criado_em)`);

    // ─── portais_cache: o anúncio raspado também não pode ser pago duas vezes ─
    // O scraping voltou a funcionar (Zyte com IP brasileiro, 07/09/2026) e agora
    // custa dinheiro de verdade: ~4 requisições por avaliação, páginas de até
    // 900 KB. O cache que existia no portais.js é NodeCache em memória — some a
    // cada deploy da Railway, então na prática o mesmo bairro pagava de novo o
    // tempo todo.
    //
    // TTL menor que o do places_cache: anúncio de imóvel muda mais rápido que a
    // farmácia da esquina. 7 dias.
    await pool.query(`
      CREATE TABLE IF NOT EXISTS portais_cache (
        chave     VARCHAR(300) PRIMARY KEY,
        payload   JSONB NOT NULL,
        criado_em TIMESTAMP DEFAULT NOW()
      );
    `);
    await pool.query(`CREATE INDEX IF NOT EXISTS portais_cache_idade ON portais_cache (criado_em)`);

    // ─── precos_mercado: coluna `condominio` (correção de schema) ─────────────
    // A coluna foi adicionada ao CREATE TABLE acima DEPOIS que a tabela já
    // existia em produção — e CREATE TABLE IF NOT EXISTS não altera tabela
    // existente. Resultado: a coluna nunca chegou ao banco, e como
    // salvarPreco/buscarPreco a referenciam, o CACHE DE PREÇOS estava MORTO em
    // produção (todo salvar/buscar estourava "column condominio does not
    // exist", silenciado pelo try/catch). Efeito: toda avaliação re-raspava os
    // portais e queimava crédito de ScraperAPI à toa.
    await pool.query(`ALTER TABLE precos_mercado ADD COLUMN IF NOT EXISTS condominio VARCHAR(200) DEFAULT ''`);
    await pool.query(`UPDATE precos_mercado SET condominio='' WHERE condominio IS NULL`);
    // A UNIQUE antiga não inclui condominio, então o ON CONFLICT de salvarPreco
    // (que usa as 5 colunas) não acha constraint. Troca por índice equivalente
    // com condominio — com todos os valores atuais em '', não gera duplicata.
    await pool.query(`ALTER TABLE precos_mercado DROP CONSTRAINT IF EXISTS precos_mercado_cidade_bairro_tipo_finalidade_key`);
    await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS precos_mercado_uniq ON precos_mercado (cidade, bairro, tipo, finalidade, condominio)`);

    // ─── predios: memória do que já sabemos de cada edifício ───────────────────
    // Sem isto, cada busca reconstruía a ficha do zero via LLM (não determinístico)
    // → ano e padrão MUDAVAM entre duas buscas do MESMO prédio. E padrão é o
    // driver mais forte do valor (2x), então a estimativa balançava junto.
    // Guarda também a correção do corretor: `*_fonte='informado'` é verdade e
    // NUNCA é sobrescrita pela IA (ver salvarPredio). O que o dono corrige uma
    // vez, fica — e vira ponto de calibração acumulado.
    await pool.query(`
      CREATE TABLE IF NOT EXISTS predios (
        id SERIAL PRIMARY KEY,
        cidade VARCHAR(100) NOT NULL,
        bairro VARCHAR(100) NOT NULL,
        condominio VARCHAR(200) NOT NULL,
        endereco TEXT,
        cnpj VARCHAR(20),
        ano_construcao INT,
        ano_fonte VARCHAR(20),          -- informado | dossiê | busca focada
        padrao VARCHAR(40),
        padrao_fonte VARCHAR(20),       -- informado | dossiê
        condominio_mensal TEXT,
        lazer JSONB,
        perfil_unidades TEXT,
        perfil_confirmado BOOLEAN DEFAULT FALSE,
        atualizado_em TIMESTAMP DEFAULT NOW()
      )
    `);
    await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS predios_uniq ON predios (LOWER(cidade), LOWER(bairro), LOWER(condominio))`);

    // ─── amostragem_buscas: o que cada busca de anúncios achou ─────────────────
    // Anúncio sai do ar e a busca seguinte traz outra lista. Sem guardar, não há
    // como conferir depois de onde veio um preço. Guarda todos, com os links,
    // inclusive os que ficaram fora da conta.
    await pool.query(`
      CREATE TABLE IF NOT EXISTS amostragem_buscas (
        id SERIAL PRIMARY KEY,
        criado_em TIMESTAMP DEFAULT NOW(),
        cidade TEXT, bairro TEXT, area NUMERIC,
        imovel JSONB NOT NULL,
        amostras JSONB NOT NULL,
        fontes JSONB,
        custo_usd NUMERIC
      )
    `);
    await pool.query(`CREATE INDEX IF NOT EXISTS amostragem_buscas_data ON amostragem_buscas (criado_em DESC)`);

    // ─── levantamentos: listas de aluguéis lidas fora do app (levantamento.js) ──
    // Uma linha por arquivo. Apagar a linha tira todos os anúncios dela da conta.
    await pool.query(`
      CREATE TABLE IF NOT EXISTS levantamentos (
        id SERIAL PRIMARY KEY,
        criado_em TIMESTAMP DEFAULT NOW(),
        assinatura TEXT NOT NULL UNIQUE,
        nome TEXT NOT NULL,
        cidade TEXT NOT NULL,
        lido_em DATE NOT NULL,
        anuncios JSONB NOT NULL
      )
    `);
    console.log('[DB] Tabelas inicializadas com sucesso');
  } catch (err) {
    console.error('[DB] Erro ao inicializar:', err.message);
  } finally {
    client.release();
  }
}

// ─── Operações de Bairros ────────────────────────────────────────

async function salvarBairro(dados) {
  const { cidade, bairro, zona, perfil, descricao, aptidao_comercial, vizinhos, ruas_valorizadas, pontos_referencia, fatores_positivos, fatores_negativos, fonte } = dados;
  const result = await pool.query(`
    INSERT INTO bairros (cidade, bairro, zona, perfil, descricao, aptidao_comercial, vizinhos, ruas_valorizadas, pontos_referencia, fatores_positivos, fatores_negativos, fonte, atualizado_em)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,NOW())
    ON CONFLICT (cidade, bairro) DO UPDATE SET
      zona=COALESCE($3, bairros.zona),
      perfil=COALESCE($4, bairros.perfil),
      descricao=COALESCE($5, bairros.descricao),
      aptidao_comercial=COALESCE($6, bairros.aptidao_comercial),
      vizinhos=COALESCE($7, bairros.vizinhos),
      ruas_valorizadas=COALESCE($8, bairros.ruas_valorizadas),
      pontos_referencia=COALESCE($9, bairros.pontos_referencia),
      fatores_positivos=COALESCE($10, bairros.fatores_positivos),
      fatores_negativos=COALESCE($11, bairros.fatores_negativos),
      fonte=COALESCE($12, bairros.fonte),
      atualizado_em=NOW()
    RETURNING *
  `, [cidade, bairro, zona, perfil, descricao, aptidao_comercial, vizinhos, ruas_valorizadas, pontos_referencia, fatores_positivos, fatores_negativos, fonte]);
  return result.rows[0];
}

async function buscarBairro(cidade, bairro) {
  const result = await pool.query(
    'SELECT * FROM bairros WHERE LOWER(cidade)=LOWER($1) AND LOWER(bairro)=LOWER($2)',
    [cidade, bairro]
  );
  return result.rows[0] || null;
}

async function listarBairros(cidade) {
  const result = await pool.query(
    'SELECT * FROM bairros WHERE LOWER(cidade)=LOWER($1) ORDER BY perfil, bairro',
    [cidade]
  );
  return result.rows;
}

// ─── Operações de Preços ─────────────────────────────────────────

async function salvarPreco(dados) {
  const { cidade, bairro, tipo, finalidade, condominio, preco_m2, faixa_min, faixa_max, amostras, confianca, fonte, comparativos } = dados;
  const result = await pool.query(`
    INSERT INTO precos_mercado (cidade, bairro, tipo, finalidade, condominio, preco_m2, faixa_min, faixa_max, amostras, confianca, fonte, comparativos, pesquisado_em)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,NOW())
    ON CONFLICT (cidade, bairro, tipo, finalidade, condominio) DO UPDATE SET
      preco_m2=$6, faixa_min=$7, faixa_max=$8, amostras=$9,
      confianca=$10, fonte=$11, comparativos=$12, pesquisado_em=NOW()
    RETURNING *
  `, [cidade, bairro, tipo, finalidade, condominio || '', preco_m2, faixa_min, faixa_max, amostras, confianca, fonte, JSON.stringify(comparativos || [])]);
  return result.rows[0];
}

/** Ficha conhecida do prédio (memória), com a idade do registro em dias. */
async function buscarPredio(cidade, bairro, condominio) {
  const r = await pool.query(
    `SELECT *, EXTRACT(DAY FROM NOW() - atualizado_em) AS dias_desde
     FROM predios
     WHERE LOWER(cidade)=LOWER($1) AND LOWER(bairro)=LOWER($2) AND LOWER(condominio)=LOWER($3)`,
    [cidade, bairro, condominio]
  );
  return r.rows[0] || null;
}

/**
 * Grava a ficha do prédio. REGRA CENTRAL: o que veio como 'informado' (o corretor
 * conhece o prédio) é verdade e NUNCA é sobrescrito por palpite de IA — só por
 * outro 'informado'. O CASE abaixo é o que garante isso mesmo quando uma busca
 * posterior da IA devolver ano/padrão diferentes.
 */
async function salvarPredio(d) {
  const r = await pool.query(`
    INSERT INTO predios (cidade,bairro,condominio,endereco,cnpj,ano_construcao,ano_fonte,padrao,padrao_fonte,condominio_mensal,lazer,perfil_unidades,perfil_confirmado,atualizado_em)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,NOW())
    ON CONFLICT (LOWER(cidade), LOWER(bairro), LOWER(condominio)) DO UPDATE SET
      endereco = COALESCE(EXCLUDED.endereco, predios.endereco),
      cnpj = COALESCE(EXCLUDED.cnpj, predios.cnpj),
      ano_construcao = CASE WHEN predios.ano_fonte='informado' AND EXCLUDED.ano_fonte IS DISTINCT FROM 'informado'
                            THEN predios.ano_construcao ELSE COALESCE(EXCLUDED.ano_construcao, predios.ano_construcao) END,
      ano_fonte = CASE WHEN predios.ano_fonte='informado' AND EXCLUDED.ano_fonte IS DISTINCT FROM 'informado'
                       THEN predios.ano_fonte ELSE COALESCE(EXCLUDED.ano_fonte, predios.ano_fonte) END,
      padrao = CASE WHEN predios.padrao_fonte='informado' AND EXCLUDED.padrao_fonte IS DISTINCT FROM 'informado'
                    THEN predios.padrao ELSE COALESCE(EXCLUDED.padrao, predios.padrao) END,
      padrao_fonte = CASE WHEN predios.padrao_fonte='informado' AND EXCLUDED.padrao_fonte IS DISTINCT FROM 'informado'
                          THEN predios.padrao_fonte ELSE COALESCE(EXCLUDED.padrao_fonte, predios.padrao_fonte) END,
      condominio_mensal = COALESCE(EXCLUDED.condominio_mensal, predios.condominio_mensal),
      lazer = COALESCE(EXCLUDED.lazer, predios.lazer),
      perfil_unidades = COALESCE(EXCLUDED.perfil_unidades, predios.perfil_unidades),
      perfil_confirmado = EXCLUDED.perfil_confirmado,
      atualizado_em = NOW()
    RETURNING *
  `, [
    d.cidade, d.bairro, d.condominio, d.endereco || null, d.cnpj || null,
    d.ano_construcao || null, d.ano_fonte || null,
    d.padrao || null, d.padrao_fonte || null,
    d.condominio_mensal || null,
    d.lazer ? JSON.stringify(d.lazer) : null,
    d.perfil_unidades || null, d.perfil_confirmado === true,
  ]);
  return r.rows[0];
}

async function buscarPreco(cidade, bairro, tipo, finalidade, condominio) {
  const result = await pool.query(
    `SELECT *, EXTRACT(DAY FROM NOW() - pesquisado_em) as dias_desde
     FROM precos_mercado
     WHERE LOWER(cidade)=LOWER($1) AND LOWER(bairro)=LOWER($2)
       AND LOWER(tipo)=LOWER($3) AND LOWER(finalidade)=LOWER($4)
       AND LOWER(COALESCE(condominio,''))=LOWER($5)`,
    [cidade, bairro, tipo, finalidade, condominio || '']
  );
  return result.rows[0] || null;
}

async function invalidarPreco(cidade, bairro, tipo, finalidade, condominio) {
  await pool.query(
    `DELETE FROM precos_mercado
     WHERE LOWER(cidade)=LOWER($1) AND LOWER(bairro)=LOWER($2)
       AND LOWER(tipo)=LOWER($3) AND LOWER(finalidade)=LOWER($4)
       AND LOWER(COALESCE(condominio,''))=LOWER($5)`,
    [cidade, bairro, tipo, finalidade, condominio || '']
  );
  console.log(`[DB] Cache invalidado: ${tipo}/${finalidade} em ${bairro}, ${cidade}${condominio ? ' (' + condominio + ')' : ''}`);
}

async function salvarHistorico(telegramId, dados, resultado, laudoTexto) {
  const { tipo, finalidade, cidade, bairro, metragem, quartos } = dados;
  const { precoRecomendado, precoM2Imovel, confiancaFonte } = resultado;
  await pool.query(
    `INSERT INTO historico_laudos
      (telegram_id, tipo, finalidade, cidade, bairro, metragem, quartos,
       preco_recomendado, preco_m2, confianca, laudo_texto)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [telegramId, tipo, finalidade, cidade, bairro, metragem, quartos || 0,
     precoRecomendado, precoM2Imovel, confiancaFonte || 'baixa', laudoTexto]
  );
}

async function buscarHistorico(telegramId, limite = 5) {
  const result = await pool.query(
    `SELECT tipo, finalidade, cidade, bairro, metragem, quartos,
            preco_recomendado, preco_m2, confianca, gerado_em
     FROM historico_laudos
     WHERE telegram_id = $1
     ORDER BY gerado_em DESC
     LIMIT $2`,
    [telegramId, limite]
  );
  return result.rows;
}

// ─── Operações de Avaliações ─────────────────────────────────────

async function salvarAvaliacao(dados) {
  const result = await pool.query(`
    INSERT INTO avaliacoes (cidade, bairro, endereco, tipo, finalidade, metragem, quartos, vagas, conservacao, diferenciais,
      preco_m2_mercado, preco_m2_ajustado, preco_recomendado, preco_minimo, preco_maximo, fontes, confianca, analise_rua, laudo, canal)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)
    RETURNING id
  `, [dados.cidade, dados.bairro, dados.endereco, dados.tipo, dados.finalidade, dados.metragem,
      dados.quartos, dados.vagas, dados.conservacao, dados.diferenciais,
      dados.preco_m2_mercado, dados.preco_m2_ajustado, dados.preco_recomendado, dados.preco_minimo, dados.preco_maximo,
      dados.fontes, dados.confianca, JSON.stringify(dados.analise_rua), dados.laudo, dados.canal]);
  return result.rows[0];
}

// ─── Operações de Feedback ───────────────────────────────────────

async function salvarFeedback(dados) {
  const result = await pool.query(`
    INSERT INTO feedbacks (avaliacao_id, cidade, bairro, tipo, finalidade, preco_sistema, preco_corretor, comentario)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *
  `, [dados.avaliacao_id, dados.cidade, dados.bairro, dados.tipo, dados.finalidade, dados.preco_sistema, dados.preco_corretor, dados.comentario]);
  return result.rows[0];
}

// ─── Cache do scraping de portais (anúncio raspado custa dinheiro) ─

async function lerPortaisCache(chave, dias = 7) {
  try {
    const r = await pool.query(
      `SELECT payload FROM portais_cache WHERE chave = $1 AND criado_em > NOW() - ($2 || ' days')::INTERVAL`,
      [chave, String(dias)]);
    return r.rows[0]?.payload || null;
  } catch (e) {
    // Engolir o erro aqui esconde justamente o que precisa aparecer: um cache
    // que nao le e indistinguivel de um cache vazio, e o gasto continua.
    console.warn('[PortaisCache] leitura falhou:', e.message);
    return null;
  }
}

async function gravarPortaisCache(chave, payload) {
  try {
    await pool.query(
      `INSERT INTO portais_cache (chave, payload, criado_em) VALUES ($1,$2,NOW())
       ON CONFLICT (chave) DO UPDATE SET payload = $2, criado_em = NOW()`,
      [chave, JSON.stringify(payload)]);
    console.log(`[PortaisCache] gravado: ${chave}`);
  } catch (e) {
    console.warn('[PortaisCache] gravacao falhou:', e.message);
  }
}

// ─── Cache do Google Places (o entorno não muda toda semana) ─────

/** Lê do cache se ainda estiver dentro do prazo. */
async function lerPlacesCache(chave, dias = 30) {
  try {
    const r = await pool.query(
      `SELECT payload FROM places_cache WHERE chave = $1 AND criado_em > NOW() - ($2 || ' days')::INTERVAL`,
      [chave, String(dias)]);
    return r.rows[0]?.payload || null;
  } catch { return null; }
}

/** Grava (ou renova) uma resposta do Places. */
async function gravarPlacesCache(chave, payload) {
  try {
    await pool.query(
      `INSERT INTO places_cache (chave, payload, criado_em) VALUES ($1,$2,NOW())
       ON CONFLICT (chave) DO UPDATE SET payload = $2, criado_em = NOW()`,
      [chave, JSON.stringify(payload)]);
  } catch (e) { /* cache nunca pode derrubar a consulta */ }
}

// ─── Pontos que vagaram (negócio fechado = imóvel disponível) ────

/** Pontos vagos: o que vimos fechar, mais recente primeiro. */
async function buscarPontosVagos({ cidade = null, bairro = null, dias = 180, incluirContatados = false } = {}) {
  const r = await pool.query(`
    SELECT * FROM pontos_fechados
     WHERE ($1::text IS NULL OR LOWER(cidade) = LOWER($1))
       AND ($2::text IS NULL OR LOWER(bairro) = LOWER($2))
       AND visto_fechado_em > NOW() - ($3 || ' days')::INTERVAL
       AND ($4::boolean OR contatado = FALSE)
     ORDER BY visto_fechado_em DESC
     LIMIT 200
  `, [cidade, bairro, String(dias), incluirContatados]);
  return r.rows;
}

/** Marca que o corretor já bateu na porta (some da fila). */
async function marcarPontoContatado(placeId, observacao = null) {
  const r = await pool.query(
    `UPDATE pontos_fechados SET contatado = TRUE, observacao = COALESCE($2, observacao) WHERE place_id = $1 RETURNING *`,
    [placeId, observacao]);
  return r.rows[0] || null;
}

// ─── Operações de Fechamento (o que REALMENTE foi pago) ──────────

async function salvarFechamento(d) {
  const metragem = Number(d.metragem) || null;
  const fechado = Number(d.valor_fechado) || 0;
  if (fechado <= 0) throw new Error('valor_fechado é obrigatório');
  const r = await pool.query(`
    INSERT INTO fechamentos
      (laudo_id, cidade, bairro, tipo, finalidade, metragem, valor_avaliado, valor_anunciado, valor_fechado, dias_ate_fechar, observacao, uso, endereco, fechado_em)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING *
  `, [d.laudo_id || null, d.cidade, d.bairro, d.tipo, d.finalidade || 'venda', metragem,
      Number(d.valor_avaliado) || null, Number(d.valor_anunciado) || null, fechado,
      Number(d.dias_ate_fechar) || null, d.observacao || null, d.uso || null, d.endereco || null, d.fechado_em || null]);
  return r.rows[0];
}

/**
 * Fechamentos de um bairro/tipo/finalidade. `meses` limita a janela: negócio de
 * dois anos atrás não descreve o mercado de hoje.
 */
async function buscarFechamentos(cidade, bairro, tipo, finalidade = 'venda', meses = 18) {
  const r = await pool.query(`
    SELECT * FROM fechamentos
     WHERE LOWER(cidade) = LOWER($1)
       AND LOWER(bairro) = LOWER($2)
       AND tipo = $3
       AND finalidade = $4
       AND metragem > 0
       AND COALESCE(fechado_em, criado_em) > NOW() - ($5 || ' months')::INTERVAL
     ORDER BY COALESCE(fechado_em, criado_em) DESC
     LIMIT 60
  `, [cidade, bairro, tipo, finalidade, String(meses)]);
  return r.rows;
}
/** Os últimos digitados, para a equipe conferir. */
async function listarFechamentos(limite = 100) {
  const r = await pool.query(`SELECT id, bairro, endereco, tipo, uso, finalidade, metragem::float AS metragem, valor_fechado::float AS valor, to_char(COALESCE(fechado_em, criado_em), 'DD/MM/YYYY') AS quando
    FROM fechamentos ORDER BY id DESC LIMIT $1`, [limite]);
  return r.rows;
}

async function apagarFechamento(id) {
  const r = await pool.query('DELETE FROM fechamentos WHERE id = $1 RETURNING *', [id]);
  return r.rows[0] || null;
}

/** Placar de precisão: o sistema errou para mais ou para menos, e quanto. */
async function placarFechamentos(cidade = null) {
  const r = await pool.query(`
    SELECT
      COUNT(*)::int AS total,
      COUNT(valor_avaliado)::int AS com_avaliacao,
      AVG(CASE WHEN valor_avaliado > 0 THEN (valor_avaliado - valor_fechado) / valor_fechado END) AS erro_medio,
      AVG(CASE WHEN valor_anunciado > 0 THEN (valor_anunciado - valor_fechado) / valor_anunciado END) AS desconto_medio,
      AVG(dias_ate_fechar) AS dias_medio
      FROM fechamentos
     WHERE ($1::text IS NULL OR LOWER(cidade) = LOWER($1))
  `, [cidade]);
  return r.rows[0];
}

// ─── Operações de Conhecimento ───────────────────────────────────

async function salvarConhecimentoCidade(cidade, perfil, fonte, citacoes) {
  const result = await pool.query(`
    INSERT INTO conhecimento_cidade (cidade, perfil_geral, fonte, citacoes, pesquisado_em)
    VALUES ($1,$2,$3,$4,NOW())
    ON CONFLICT (cidade) DO UPDATE SET perfil_geral=$2, fonte=$3, citacoes=$4, pesquisado_em=NOW()
    RETURNING *
  `, [cidade, perfil, fonte, citacoes]);
  return result.rows[0];
}

async function buscarConhecimentoCidade(cidade) {
  const result = await pool.query(
    `SELECT *, EXTRACT(DAY FROM NOW() - pesquisado_em) as dias_desde
     FROM conhecimento_cidade WHERE LOWER(cidade)=LOWER($1)`,
    [cidade]
  );
  return result.rows[0] || null;
}

// ─── Stats ───────────────────────────────────────────────────────

async function stats() {
  const result = await pool.query(`
    SELECT
      (SELECT COUNT(*) FROM bairros) as total_bairros,
      (SELECT COUNT(*) FROM precos_mercado) as total_precos,
      (SELECT COUNT(*) FROM avaliacoes) as total_avaliacoes,
      (SELECT COUNT(*) FROM feedbacks) as total_feedbacks,
      (SELECT COUNT(DISTINCT cidade) FROM bairros) as total_cidades
  `);
  return result.rows[0];
}

// ─── Contador de uso de APIs (custo) ─────────────────────────────
function mesAtual() { return new Date().toISOString().slice(0, 7); } // 'YYYY-MM'

async function registrarUso(servico, n = 1) {
  try {
    await pool.query(
      `INSERT INTO api_uso (mes, servico, chamadas) VALUES ($1, $2, $3)
       ON CONFLICT (mes, servico) DO UPDATE SET chamadas = api_uso.chamadas + $3`,
      [mesAtual(), servico, n]
    );
  } catch (err) { /* uso é best-effort, nunca quebra o fluxo */ }
}

/**
 * TRAVA DE GASTO — o app nunca mais pode gerar uma surpresa de R$ 1.400.
 *
 * A tabela api_uso e chaveada por (mes, servico) com `mes` TEXT, entao da para
 * guardar o contador do DIA na mesma tabela usando 'dia:AAAA-MM-DD' — sem
 * migracao. O teto do dia importa mais que o do mes: a fatura de ago/2026 foi
 * R$ 1.403 gastos em UM dia.
 */
function chaveDoDia() {
  return 'dia:' + new Date().toISOString().slice(0, 10);
}

async function registrarUsoDia(servico, n = 1) {
  try {
    await pool.query(
      `INSERT INTO api_uso (mes, servico, chamadas) VALUES ($1, $2, $3)
       ON CONFLICT (mes, servico) DO UPDATE SET chamadas = api_uso.chamadas + $3`,
      [chaveDoDia(), servico, n]
    );
  } catch (err) { /* best-effort */ }
}

async function obterUsoDia(servico) {
  try {
    const r = await pool.query(`SELECT chamadas FROM api_uso WHERE mes = $1 AND servico = $2`, [chaveDoDia(), servico]);
    return r.rows[0]?.chamadas || 0;
  } catch (err) { return 0; }
}

/**
 * Reserva `n` chamadas no dia e no mês, juntas, ou nenhuma. O UPDATE com o teto
 * na condição trava a linha, então pedidos em paralelo (ou dois servidores
 * durante uma publicação) nunca passam do teto. Erro aqui SOBE: quem chama
 * trata como "não pode chamar".
 */
async function reservarUso({ servico, dia, mes, n, tetoDia, tetoMes }) {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query(`INSERT INTO api_uso (mes, servico, chamadas) VALUES ($1, $3, 0), ($2, $3, 0) ON CONFLICT (mes, servico) DO NOTHING`, ['dia:' + dia, mes, servico]);
    const somar = (chave, teto) => c.query(`UPDATE api_uso SET chamadas = chamadas + $3 WHERE mes = $1 AND servico = $2 AND chamadas + $3 <= $4 RETURNING chamadas`, [chave, servico, n, teto]);
    const m = await somar(mes, tetoMes);
    const d = m.rowCount ? await somar('dia:' + dia, tetoDia) : null;
    if (!m.rowCount || !d.rowCount) { await c.query('ROLLBACK'); return { ok: false, motivo: m.rowCount ? 'dia' : 'mes' }; }
    await c.query('COMMIT');
    return { ok: true, hoje: Number(d.rows[0].chamadas), usados: Number(m.rows[0].chamadas) };
  } catch (err) {
    try { await c.query('ROLLBACK'); } catch {}
    throw err;
  } finally { c.release(); }
}

/** Contadores do dia e do mês. Erro SOBE: zero de falha pareceria "não usou". */
async function lerUso({ servico, dia, mes }) {
  const r = await pool.query(`SELECT mes, chamadas FROM api_uso WHERE servico = $1 AND mes IN ($2, $3)`, [servico, 'dia:' + dia, mes]);
  const v = (k) => Number((r.rows.find((x) => x.mes === k) || {}).chamadas) || 0;
  return { hoje: v('dia:' + dia), usados: v(mes) };
}

async function obterUso(servico) {
  try {
    const r = await pool.query(`SELECT chamadas FROM api_uso WHERE mes = $1 AND servico = $2`, [mesAtual(), servico]);
    return r.rows[0]?.chamadas || 0;
  } catch (err) { return 0; }
}

// ─── Histórico de laudos (consulta) ─────────────────────────────
async function salvarLaudo(p) {
  // Oito rotas chamam isto SEM await: o laudo já foi entregue, guardar no
  // histórico é bônus. Sem o try/catch, uma falha do banco virava rejeição não
  // tratada e o Node derrubava o processo inteiro — junto com todo laudo que
  // estivesse em andamento naquele momento.
  try {
    const r = await pool.query(
      `INSERT INTO laudos (kind, titulo, tipo, finalidade, cidade, bairro, endereco, condominio, valor, dados, resultado)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id, criado_em`,
      [p.kind || 'imovel', p.titulo || null, p.tipo || null, p.finalidade || null, p.cidade || null,
       p.bairro || null, p.endereco || null, p.condominio || null, p.valor || 0,
       JSON.stringify(p.dados || {}), JSON.stringify(p.resultado || {})]
    );
    return r.rows[0];
  } catch (e) {
    console.warn('[DB] laudo entregue, mas não foi guardado no histórico:', e.message);
    return null;
  }
}
/** Troca o conteúdo de um item do mesmo tipo. Devolve null se ele não existe mais: quem chama guarda de novo. */
async function atualizarLaudo(id, p) {
  try {
    const r = await pool.query(
      `UPDATE laudos SET titulo=$3, tipo=$4, finalidade=$5, cidade=$6, bairro=$7, endereco=$8, valor=$9, dados=$10, resultado=$11 WHERE id=$1 AND kind=$2 RETURNING id, criado_em`,
      [id, p.kind, p.titulo || null, p.tipo || null, p.finalidade || null, p.cidade || null, p.bairro || null, p.endereco || null, p.valor || 0, JSON.stringify(p.dados || {}), JSON.stringify(p.resultado || {})]);
    return r.rows[0] || null;
  } catch (e) { console.warn('[DB] laudo não atualizado:', e.message); return null; }
}
async function listarLaudos(limit = 60) {
  const r = await pool.query(
    `SELECT id, criado_em, kind, titulo, tipo, finalidade, cidade, bairro, endereco, valor
     FROM laudos ORDER BY criado_em DESC LIMIT $1`, [limit]);
  return r.rows;
}
async function buscarLaudo(id) {
  const r = await pool.query(`SELECT * FROM laudos WHERE id = $1`, [id]);
  return r.rows[0] || null;
}
async function limparLaudos(kind) {
  const r = kind
    ? await pool.query(`DELETE FROM laudos WHERE kind = $1`, [kind])
    : await pool.query(`DELETE FROM laudos`);
  return r.rowCount || 0;
}
async function apagarLaudo(id) {
  const r = await pool.query(`DELETE FROM laudos WHERE id = $1`, [id]);
  return r.rowCount || 0;
}

// ─── Buscas da Amostragem ───────────────────────────────────────
/** Guarda a busca. Falha do banco não pode custar a busca que já foi paga. */
async function salvarBuscaAmostras({ imovel, area, amostras, fontes, custoUSD = null }) {
  try {
    const r = await pool.query(
      `INSERT INTO amostragem_buscas (cidade, bairro, area, imovel, amostras, fontes, custo_usd) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id, criado_em`,
      [imovel.cidade || null, imovel.bairro || null, Number(area) || null, JSON.stringify(imovel), JSON.stringify(amostras), JSON.stringify(fontes || []), custoUSD]);
    return r.rows[0];
  } catch (e) {
    console.warn('[DB] busca entregue, mas não foi guardada:', e.message);
    return null;
  }
}
async function listarBuscasAmostras(limite = 30) {
  const r = await pool.query(
    `SELECT id, criado_em, cidade, bairro, area::float AS area, jsonb_array_length(amostras) AS anuncios, custo_usd::float AS custo
     FROM amostragem_buscas ORDER BY criado_em DESC LIMIT $1`, [limite]);
  return r.rows;
}
/** Buscas inteiras dos últimos dias na cidade, da mais nova para a mais velha: servem de novo sem pagar outra vez. Conta que
 *  não gastou só repetiu anúncios guardados: fica fora, para não empurrar as buscas de verdade para além do limite. */
async function buscasRecentes(cidade, dias = 30, limite = 80) {
  const r = await pool.query(
    `SELECT id, criado_em, bairro, imovel, amostras FROM amostragem_buscas
     WHERE LOWER(cidade) = LOWER($1) AND custo_usd IS DISTINCT FROM 0 AND criado_em > NOW() - ($2 || ' days')::INTERVAL ORDER BY criado_em DESC LIMIT $3`, [cidade, String(dias), limite]);
  return r.rows;
}
/** Levantamentos de aluguel. O mesmo arquivo enviado duas vezes não entra de novo: volta null. */
async function salvarLevantamento({ assinatura, nome, cidade, lidoEm, anuncios }) {
  const r = await pool.query(
    `INSERT INTO levantamentos (assinatura, nome, cidade, lido_em, anuncios) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (assinatura) DO NOTHING RETURNING id`,
    [assinatura, nome, cidade, lidoEm, JSON.stringify(anuncios)]);
  return r.rows[0] || null;
}
async function listarLevantamentos() {
  const r = await pool.query(`SELECT id, nome, cidade, to_char(lido_em, 'YYYY-MM-DD') AS lido_em, jsonb_array_length(anuncios) AS anuncios FROM levantamentos ORDER BY lido_em DESC, id DESC`);
  return r.rows;
}
async function levantamentosAtivos(cidade, dias = 30) {
  const r = await pool.query(`SELECT anuncios FROM levantamentos WHERE LOWER(cidade) = LOWER($1) AND lido_em >= CURRENT_DATE - $2::int ORDER BY lido_em DESC, id DESC LIMIT 5`, [cidade, dias]);
  return r.rows;
}
async function apagarLevantamento(id) {
  const r = await pool.query(`DELETE FROM levantamentos WHERE id = $1 RETURNING id, nome`, [id]);
  return r.rows[0] || null;
}
async function abrirBuscaAmostras(id) {
  const r = await pool.query(`SELECT id, criado_em, imovel, amostras, fontes FROM amostragem_buscas WHERE id = $1`, [id]);
  return r.rows[0] || null;
}

module.exports = {
  salvarLevantamento, listarLevantamentos, levantamentosAtivos, apagarLevantamento,
  salvarBuscaAmostras, listarBuscasAmostras, abrirBuscaAmostras, buscasRecentes,
  salvarFechamento, buscarFechamentos, listarFechamentos, placarFechamentos, apagarFechamento,
  buscarPontosVagos, marcarPontoContatado,
  lerPlacesCache, gravarPlacesCache, lerPortaisCache, gravarPortaisCache,
  pool, inicializar,
  salvarBairro, buscarBairro, listarBairros,
  salvarPreco, buscarPreco, invalidarPreco, salvarHistorico, buscarHistorico,
  buscarPredio, salvarPredio,
  salvarAvaliacao, salvarFeedback,
  salvarConhecimentoCidade, buscarConhecimentoCidade,
  stats, registrarUso, obterUso, registrarUsoDia, obterUsoDia, reservarUso, lerUso,
  salvarLaudo, atualizarLaudo, listarLaudos, buscarLaudo, limparLaudos, apagarLaudo
};
