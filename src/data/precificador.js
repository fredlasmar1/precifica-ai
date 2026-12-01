const { buscarComparativos } = require('./portais');
const { getMultiplicadorBairro, getBairrosVizinhos } = require('./bairros');
// Google Places removido — OSM é mais preciso e não inventa dados
const { estimarPrecoComIA, estimarPrecoPredio } = require('./analistaIA');
const { getAncora } = require('./baseAnapolis');
const { gerarFichaPredio, formatarFichaPredio } = require('./fichaPredio');
const { validarEndereco } = require('./geoValidacao');
const { perfilarLocal, gerarContextoGuru } = require('./guruAnapolis');
const db = require('./database');

/**
 * Motor de precificação — GURU IMOBILIÁRIO DE ANÁPOLIS
 *
 * Hierarquia de fontes para PREÇO:
 * 1. Cache DB (preço pesquisado recentemente, < 3 dias) → instantâneo
 * 2. Portais diretos (OLX, ZAP, VivaReal, Imovelweb)
 * 3. Perplexity (pesquisa anúncios reais na internet)
 * → Resultado SEMPRE salvo no Postgres para próximas consultas
 *
 * Conhecimento da cidade:
 * - Mapeamento de bairros (Postgres, atualizado a cada 7 dias)
 * - Análise da rua (Google Maps, em tempo real)
 * - Vizinhanças, perfil comercial, aptidões (Postgres)
 *
 * PREÇO É SEMPRE POR AMOSTRAGEM — nunca manual, nunca estático.
 * A inteligência local complementa com contexto, não com preço fixo.
 */
async function calcularPreco(dadosImovel) {
  const { tipo, finalidade, cidade, bairro, endereco, condominio, metragem, areaLote, quartos, vagas, diferenciais, conservacao, idade, padrao } = dadosImovel;

  // 1. Validar endereço e analisar rua via Google Maps
  let geoInfo = null;
  try {
    geoInfo = await validarEndereco(cidade, bairro, endereco);
    if (geoInfo?.valido) {
      console.log(`[Precificador] Geo OK: ${geoInfo.enderecoCompleto}`);
      // Salva info do bairro no DB se tiver dados novos
      await salvarInfoBairro(cidade, bairro, geoInfo);
    }
  } catch (err) {
    console.error('[Precificador] Erro geo:', err.message);
  }

  // 1b. Perfilar local com todas as APIs (OSM + IBGE + BrasilAPI)
  let perfilGuru = null;
  try {
    if (geoInfo?.valido) {
      perfilGuru = await perfilarLocal(cidade, bairro, geoInfo.lat, geoInfo.lng);
    }
  } catch (err) {
    console.warn('[Precificador] Erro no Guru:', err.message);
  }

  // Enriquece com bairros vizinhos da mesma zona (para a Perplexity buscar comparativos)
  const perfilBairro = getMultiplicadorBairro(cidade, bairro);
  const bairrosVizinhos = getBairrosVizinhos(cidade, bairro, 4);

  const dadosEnriquecidos = {
    ...dadosImovel,
    cidade: cidade || 'Anápolis', // Garante cidade padrão
    geoInfo: geoInfo?.valido
      ? { ...geoInfo, bairrosProximos: [...(geoInfo.bairrosProximos || []), ...bairrosVizinhos].slice(0, 6) }
      : bairrosVizinhos.length > 0 ? { bairrosProximos: bairrosVizinhos, valido: false } : null,
    contextoGuru: perfilGuru ? gerarContextoGuru(perfilGuru) : null,
    perfilBairro: perfilBairro.conhecido ? perfilBairro : null
  };

  // 2. Busca comparativos nos portais
  const [comparativosRes] = await Promise.allSettled([
    buscarComparativos(dadosImovel)
  ]);

  let comparativos = comparativosRes.status === 'fulfilled' ? comparativosRes.value : null;

  // ─── Determinar preço/m² ──────────────────────────────────────

  let precoM2Base = null;
  let fontePrincipal = null;
  let analiseIA = null;
  let confiancaFonte = null;
  let sinalFechamentos = null;   // o que REALMENTE foi pago neste bairro

  // ─── PRIORIDADE 0: NEGÓCIOS FECHADOS ────────────────────────────
  // Acima de tudo, inclusive do anúncio real. Todas as outras fontes deste
  // motor — portal, Perplexity, tabela — são preço PEDIDO. Fechamento é preço
  // PAGO: transação, não pretensão. Com 3+ no bairro, o preço sai daqui.
  //
  // Mesmo abaixo de 3 o dado entra no laudo: a margem de negociação e o tempo
  // até fechar são úteis com um ou dois casos, porque informam sem mover o
  // valor central.
  try {
    const { sinalDeMercado } = require('./fechamentos');
    const rows = await db.buscarFechamentos(cidade, bairro, tipo, finalidade);
    sinalFechamentos = sinalDeMercado(rows);
    if (sinalFechamentos && sinalFechamentos.manda && sinalFechamentos.m2 > 0) {
      precoM2Base = sinalFechamentos.m2;
      confiancaFonte = sinalFechamentos.confianca;
      fontePrincipal = `${sinalFechamentos.n} negócio(s) fechado(s) no bairro`;
      analiseIA = {
        precoMedioM2: sinalFechamentos.m2,
        anunciosAnalisados: sinalFechamentos.n,
        confianca: sinalFechamentos.confianca,
        comparativos: rows.slice(0, 12).map(r => ({
          area: Number(r.metragem),
          preco: Number(r.valor_fechado),
          precoM2: Math.round(Number(r.valor_fechado) / Number(r.metragem)),
          bairro: r.bairro,
          fonte: 'negócio fechado',
          detalhe: `${Number(r.metragem)}m² — FECHADO por R$ ${Number(r.valor_fechado).toLocaleString('pt-BR')}${r.valor_anunciado > 0 ? ` (anunciado R$ ${Number(r.valor_anunciado).toLocaleString('pt-BR')})` : ''}`,
        })),
        raciocinio: sinalFechamentos.nota,
        fonte: 'Negócios fechados registrados',
      };
      console.log(`[Fechamentos] ${bairro}/${tipo}/${finalidade}: ${sinalFechamentos.n} fechamentos → R$${sinalFechamentos.m2}/m² (confiança ${sinalFechamentos.confianca})`);
    } else if (sinalFechamentos) {
      console.log(`[Fechamentos] ${bairro}: ${sinalFechamentos.n} registro(s) — pouco para mandar no preço, entra como nota`);
    }
  } catch (e) { console.warn('[Fechamentos] erro:', e.message); }

  // ─── PRIORIDADE 1: ANUNCIO REAL DO PORTAL (scraping via Zyte) ──────────
  //
  // Subiu na frente do cache em 07/09/2026. O scraping trazia 35 anuncios do
  // VivaReal e do Imovelweb, com o link de cada um, e o laudo saia com 3 da
  // Perplexity porque o cache era consultado primeiro. Pagava-se o Zyte e
  // jogava-se o resultado fora.
  //
  // So perde para negocio FECHADO, que e preco pago — anuncio, por mais que
  // seja real e verificavel, continua sendo preco pedido.
  if (!precoM2Base && comparativos?.precoMedioM2) {
    precoM2Base = comparativos.precoMedioM2;
    fontePrincipal = comparativos.fonte;
    const n = comparativos.totalEncontrados || 0;
    console.log(`[Precificador] Portais (real): ${n} anúncios brutos via ${comparativos.fonte}`);

    // Monta analiseIA a partir dos anúncios REAIS para o laudo mostrar os comparativos
    analiseIA = {
      precoMedioM2: comparativos.precoMedioM2,
      faixaMinM2: comparativos.faixaMinM2 || comparativos.precoMedioM2,
      faixaMaxM2: comparativos.faixaMaxM2 || comparativos.precoMedioM2,
      anunciosAnalisados: n,
      comparativos: (comparativos.imoveis || []).map(i => ({
        area: i.area, preco: i.preco, precoM2: i.precoM2, quartos: i.quartos,
        bairro, fonte: i.fonte || comparativos.fonte,
        // O LINK DE CADA ANUNCIO. O laudo ja sabia imprimir "🔗 url" por
        // comparativo, mas a url nao era repassada aqui — entao a lista era
        // "confie em mim". Com o link, cada comparativo e conferivel num toque.
        url: i.url || null,
        // E o detalhe sai: repetia a linha de cima ("140m² • 3q — anuncio real
        // em Jundiai") e dobrava o tamanho da lista sem dizer nada novo.
        detalhe: null
      })),
      confianca: confiancaFonte,
      raciocinio: `${n} anúncios reais coletados via scraping (${comparativos.fonte}); preço/m² pela MEDIANA dos anúncios.`,
      fonte: `Anúncios reais — ${comparativos.fonte}`,
      citacoes: (comparativos.imoveis || []).map(i => i.url).filter(Boolean).slice(0, 5)
    };

    // O PORTAL DEVOLVE O BAIRRO INTEIRO, NAO O IMOVEL PARECIDO.
    //
    // Numa busca de apartamento de 90m² com 3 quartos o scraping trouxe
    // "apartamento-1-quartos-40m2-RS95000". Os filtros de metragem e quartos
    // moravam dentro do estimarPrecoComIA, entao so a Perplexity passava por
    // eles: a fonte com MAIS anuncio era justamente a que entrava sem nenhuma
    // limpeza. Aqui ela passa pela mesma regua — dedup, metragem/quartos — e a
    // media e a confianca saem do que sobrou, nao do que veio.
    //
    // O filtro de BAIRRO nao entra: a busca no portal ja foi feita pela URL do
    // bairro, e todo anuncio ja vem etiquetado com ele.
    const fil = require('./analistaIA');
    analiseIA = fil.dedupComparativos(analiseIA);
    if ((tipo === 'apartamento' || tipo === 'casa') && metragem > 0) {
      analiseIA = fil.filtrarRelevanciaApartamento(analiseIA, metragem, quartos, tipo);
    } else if (tipo === 'comercial' && metragem > 0) {
      analiseIA = fil.filtrarRelevanciaComercial(analiseIA, metragem);
    }

    const nFinal = analiseIA.anunciosAnalisados || (analiseIA.comparativos || []).length;
    precoM2Base = analiseIA.precoMedioM2 || precoM2Base;

    // O TAMANHO da amostra diz que ha dados; a DISPERSAO diz se eles falam a
    // mesma coisa. Vale sempre o veredito mais conservador dos dois.
    const precosM2 = (analiseIA.comparativos || []).map((c) => Number(c.precoM2)).filter((n) => n > 0);
    confiancaFonte = fil.maisConservadora(
      fil.confiancaPorAmostra(nFinal),
      fil.confiancaPorDispersao(precosM2)
    );
    analiseIA.confianca = confiancaFonte;

    // O texto foi escrito antes da limpeza e ficava dizendo "35 anuncios
    // coletados" logo abaixo de "10 anuncios comparaveis", no mesmo bloco do
    // laudo. Vale o numero que sustenta o preco, nao o que a busca trouxe.
    analiseIA.raciocinio = `${nFinal} anúncio(s) de perfil compatível em ${bairro} (${comparativos.fonte})` +
      (n > nFinal ? `, de ${n} coletados` : '') + '; preço/m² pela mediana.';
    console.log(`[Precificador] Portais após limpeza: ${n} → ${nFinal} anúncios · R$ ${precoM2Base}/m² (${confiancaFonte})`);

    try {
      await db.salvarPreco({ cidade, bairro, tipo, finalidade, condominio, preco_m2: precoM2Base, faixa_min: comparativos.precoMinimo, faixa_max: comparativos.precoMaximo, amostras: analiseIA.anunciosAnalisados || n, confianca: confiancaFonte, fonte: comparativos.fonte, comparativos: analiseIA.comparativos });
    } catch {}
  }

  // Prioridade 2: Cache DB (pesquisa recente < 3 dias)
  // Só entra se os fechamentos não resolveram: cache de anúncio não sobrepõe
  // negócio fechado.
  try {
    const precoDb = precoM2Base ? null : await db.buscarPreco(cidade, bairro, tipo, finalidade, condominio);
    // Só usa cache DB se:
    // - tem menos de 3 dias de idade
    // - E confiança é "alta" ou "media" (>=3 amostras)
    // Confiança "baixa" = poucos anúncios → força nova busca no Perplexity
    // Valida se os comparativos do cache são do bairro correto
    // (evita usar cache de "centro" quando usuário pediu "jardim europa")
    let cacheComparativosOk = true;
    if (precoDb && precoDb.comparativos) {
      const comps = typeof precoDb.comparativos === 'string'
        ? JSON.parse(precoDb.comparativos) : precoDb.comparativos;
      if (Array.isArray(comps) && comps.length > 0) {
        const bairroNorm = bairro.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
        // Se NENHUM comparativo menciona o bairro solicitado, o cache é de outra consulta
        // ⚠️ Olhar SÓ o texto derrubava o cache toda vez que a fonte era o
        // scraping: o `detalhe` de anúncio raspado é "120m² • 3q — anúncio
        // real", sem bairro nem cidade. O bairro vem no CAMPO `c.bairro`, que
        // esta checagem ignorava — então o cache era invalidado à toa e a busca
        // refeita (agora que o scraping voltou, isso custa dinheiro no Zyte).
        const semAcento = (t) => String(t || '').toLowerCase()
          .normalize('NFD').replace(/[\u0300-\u036f]/g, '');
        const algumDosBairro = comps.some(c => {
          if (semAcento(c.bairro) && semAcento(c.bairro).includes(bairroNorm)) return true;
          const det = semAcento(c.detalhe || c.descricao || '');
          return det.includes(bairroNorm) || det.includes(semAcento(cidade));
        });
        if (!algumDosBairro && comps.length > 0) {
          console.warn(`[Precificador] Cache DB com comparativos de bairro diferente — invalidando`);
          try { await db.invalidarPreco(cidade, bairro, tipo, finalidade, condominio); } catch {}
          cacheComparativosOk = false;
        }
      }
    }

    const cacheValido = precoDb &&
      precoDb.dias_desde < 3 &&
      precoDb.confianca !== 'baixa' &&
      (precoDb.amostras || 0) >= 3 &&
      cacheComparativosOk;
    if (cacheValido) {
      precoM2Base = Number(precoDb.preco_m2);
      fontePrincipal = `${precoDb.fonte} (cache ${Math.round(precoDb.dias_desde * 24)}h)`;
      confiancaFonte = precoDb.confianca;
      analiseIA = precoDb.comparativos ? {
        precoMedioM2: precoM2Base,
        faixaMinM2: Number(precoDb.faixa_min),
        faixaMaxM2: Number(precoDb.faixa_max),
        anunciosAnalisados: precoDb.amostras,
        comparativos: typeof precoDb.comparativos === 'string' ? JSON.parse(precoDb.comparativos) : precoDb.comparativos,
        confianca: precoDb.confianca,
        raciocinio: 'Dados recentes do banco de dados',
        faixaM2: `R$ ${precoDb.faixa_min} - R$ ${precoDb.faixa_max}/m²`
      } : null;

      // O CACHE PASSA PELO MESMO FILTRO. O filtro de bairro mora dentro do
      // estimarPrecoComIA; toda linha salva antes dele (ou por uma versao mais
      // velha do motor) devolvia a amostra contaminada direto do Postgres e
      // pulava a limpeza — o conserto ficava invisivel ate o cache vencer.
      if (analiseIA && Array.isArray(analiseIA.comparativos) && analiseIA.comparativos.length >= 2) {
        try {
          const { filtrarComparativosPorBairro, dedupComparativos, confiancaPorAmostra, maisConservadora } = require('./analistaIA');
          // O dedup vem ANTES do filtro de bairro, pelo mesmo motivo que o
          // filtro esta aqui: a linha gravada no Postgres foi salva por uma
          // versao do motor que ainda contava o mesmo anuncio duas vezes, e a
          // media do filtro de bairro precisa ver a lista ja limpa.
          analiseIA = dedupComparativos(analiseIA);
          analiseIA = await require('./analistaIA').filtrarPorDistanciaSeguro(analiseIA, dadosEnriquecidos.geoInfo, cidade, bairro);
          const limpo = filtrarComparativosPorBairro(analiseIA, bairro, cidade);
          if (limpo && limpo.precoMedioM2 > 0) {
            if (limpo.precoMedioM2 !== analiseIA.precoMedioM2) {
              console.log(`[Precificador] Cache re-filtrado: R$ ${analiseIA.precoMedioM2}/m² -> R$ ${limpo.precoMedioM2}/m² (${analiseIA.anunciosAnalisados} -> ${limpo.anunciosAnalisados} anuncios)`);
              precoM2Base = limpo.precoMedioM2;
              // A linha do banco esta suja: apaga para a proxima consulta
              // refazer a busca ja com o filtro em pe.
              try { await db.invalidarPreco(cidade, bairro, tipo, finalidade, condominio); } catch {}
            }
            analiseIA = limpo;
          }
          // A regra de confianca vale SEMPRE neste caminho, mude o preco ou
          // nao: a linha gravada no banco carrega a confianca da versao ANTIGA
          // do motor (5 anuncios ja era "alta") e entrava crua no laudo.
          const antesConf = confiancaFonte;
          confiancaFonte = maisConservadora(
            confiancaPorAmostra(analiseIA.anunciosAnalisados || 0),
            maisConservadora(analiseIA.confianca, confiancaFonte)
          );
          analiseIA.confianca = confiancaFonte;
          if (antesConf !== confiancaFonte) {
            console.log(`[Precificador] Cache: confianca "${antesConf}" -> "${confiancaFonte}" (${analiseIA.anunciosAnalisados} anuncios)`);
          }
        } catch (e) { console.warn('[Precificador] re-filtro do cache:', e.message); }
      }
      console.log(`[Precificador] Cache DB: R$ ${precoM2Base}/m² (${Math.round(precoDb.dias_desde * 24)}h atrás, ${precoDb.amostras} amostras)`);
    } else if (precoDb) {
      console.log(`[Precificador] Cache DB ignorado: confiança="${precoDb.confianca}", amostras=${precoDb.amostras} — forçando nova busca`);
    }
  } catch (err) {
    console.warn('[Precificador] Erro ao buscar cache DB:', err.message);
  }

  // Prioridade 3: Perplexity
  if (!precoM2Base) {
    console.log('[Precificador] Consultando Perplexity...');
    try {
      analiseIA = await estimarPrecoComIA(dadosEnriquecidos);
      if (analiseIA) {
        precoM2Base = analiseIA.precoMedioM2;
        fontePrincipal = analiseIA.fonte;
        // Confiança determinada objetivamente pelo número de amostras reais
        // (não pela opinião do GPT-4o, que tende a ser conservador)
        const amostrasReais = analiseIA.anunciosAnalisados || 0;
        // O filtro de bairro ja emitiu um veredito (e rebaixa por contaminacao,
        // nao so por tamanho). Vale sempre o mais conservador dos dois — antes
        // esta linha simplesmente apagava a opiniao do filtro.
        const { confiancaPorAmostra, maisConservadora } = require('./analistaIA');
        confiancaFonte = maisConservadora(confiancaPorAmostra(amostrasReais), analiseIA.confianca);
        analiseIA.confianca = confiancaFonte; // sincroniza para o laudo
        console.log(`[Precificador] Perplexity: R$ ${precoM2Base}/m² — ${amostrasReais} amostras → confiança ${confiancaFonte}`);
        // Salva no DB para próximas consultas
        try {
          await db.salvarPreco({ cidade, bairro, tipo, finalidade, condominio, preco_m2: precoM2Base, faixa_min: analiseIA.faixaMinM2, faixa_max: analiseIA.faixaMaxM2, amostras: analiseIA.anunciosAnalisados, confianca: analiseIA.confianca, fonte: 'Perplexity', comparativos: analiseIA.comparativos });
        } catch {}
      } else {
        console.warn(`[Precificador] ⚠️ Perplexity retornou null para ${tipo}/${finalidade} em ${bairro}, ${cidade} — vai usar fallback`);
      }
    } catch (err) {
      console.error('[Precificador] Erro Perplexity:', err.message);
    }
  }

  // Prioridade 4: Cache DB antigo (melhor que nada)
  if (!precoM2Base) {
    try {
      const precoAntigo = await db.buscarPreco(cidade, bairro, tipo, finalidade);
      if (precoAntigo) {
        precoM2Base = Number(precoAntigo.preco_m2);
        fontePrincipal = `Pesquisa anterior (${Math.round(precoAntigo.dias_desde)} dias atrás)`;
        confiancaFonte = 'baixa';
        console.log(`[Precificador] Cache antigo: R$ ${precoM2Base}/m²`);
      }
    } catch {}
  }

  // Prioridade 5 (último recurso): Multiplicador de bairro sobre média da cidade
  // Só entra quando NENHUMA fonte de mercado retornou dados.
  // Usa a média conhecida da cidade × multiplicador do bairro como estimativa.
  // Rural entra SEMPRE (não depende de bairro conhecido — a "localização" é rodovia/região).
  if (!precoM2Base && (perfilBairro?.conhecido || tipo === 'rural')) {
    // Médias separadas por TIPO de imóvel — terrenos têm preço/m² bem menor que casas/aptos
    // Valores baseados na realidade do mercado de Anápolis-GO (2024-2025)
    const mediasCidade = {
      'anapolis': {
        venda: {
          terreno:     800,   // R$/m² médio de lote em Anápolis (bairros simples ~400, Centro ~2000)
          casa:        3500,  // R$/m² médio de casa em Anápolis
          apartamento: 5500,  // R$/m² médio de apartamento em Anápolis
          comercial:   4000,  // R$/m² médio de comercial em Anápolis
          rural:       9,     // R$/m² base rural = ~R$435k/alq (chácara beira asfalto, estruturada)
          default:     3000
        },
        aluguel: {
          terreno:     3,    // R$/m²/mês de terreno (raro)
          casa:        18,
          apartamento: 25,
          comercial:   22,
          rural:       0.04, // R$/m²/mês rural (~R$1.940/mês por alqueire)
          default:     18
        }
      },
      'anápolis': null, // alias — resolvido abaixo
      'goiania': {
        venda: { terreno: 1200, casa: 5000, apartamento: 7000, comercial: 5500, rural: 12, default: 4500 },
        aluguel: { terreno: 4, casa: 25, apartamento: 35, comercial: 30, rural: 0.05, default: 25 }
      },
      'goiânia': null, // alias
      'default': {
        venda: { terreno: 600, casa: 2500, apartamento: 4000, comercial: 3000, rural: 6, default: 2000 },
        aluguel: { terreno: 2, casa: 14, apartamento: 22, comercial: 18, rural: 0.025, default: 14 }
      }
    };
    // Resolve aliases
    mediasCidade['anápolis'] = mediasCidade['anapolis'];
    mediasCidade['goiânia']  = mediasCidade['goiania'];

    const cidadeKey = (cidade || 'anapolis').toLowerCase().trim();
    const mediasCidadeData = mediasCidade[cidadeKey] || mediasCidade['default'];
    const mediasPorFinalidade = finalidade === 'aluguel' ? mediasCidadeData.aluguel : mediasCidadeData.venda;
    const mediaBase = mediasPorFinalidade[tipo] || mediasPorFinalidade.default;
    const multBairro = (perfilBairro && perfilBairro.mult) || 1.0; // rural sem bairro conhecido → 1.0
    precoM2Base = Math.round(mediaBase * multBairro);
    console.log(`[Precificador] Fallback: ${tipo}/${finalidade} base R$${mediaBase}/m² × ${multBairro} = R$${precoM2Base}/m²`);
    fontePrincipal = `Estimativa base (sem dados de mercado disponíveis para ${bairro})`;
    confiancaFonte = 'baixa';
    console.log(`[Precificador] Fallback base: R$ ${precoM2Base}/m² (mult ${perfilBairro.mult}x sobre média ${cidade})`);
  }

  // Sem dados = erro
  if (!precoM2Base) {
    return {
      erro: true,
      mensagem: '⚠️ Não foi possível obter dados de mercado neste momento. Tente novamente em alguns minutos.',
      precoMinimo: 0, precoRecomendado: 0, precoMaximo: 0,
      precoM2Mercado: 0, precoM2Imovel: 0,
      comparativosEncontrados: 0, fontesConsultadas: [],
      tempoEstimadoDias: '-', indiceLiquidez: '-',
      ajustesAplicados: [], analiseIA: null,
      localizacao: null, scoreLocalizacao: null, descLocalizacao: null, geoInfo: null
    };
  }

  // ─── BUSCA DEDICADA AO PRÉDIO (apartamento + condomínio informado) ──
  // Modo inteligente: unidades do mesmo prédio são o melhor comparável.
  // 3+ unidades → o prédio manda; 1-2 → mistura com o bairro; 0 → usa o bairro.
  let notaPredio = null;
  let compsPredioUsados = 0; // >0 = o preço já carrega a idade REAL deste prédio
  if (condominio && tipo === 'apartamento') {
    try {
      const predio = await estimarPrecoPredio(dadosImovel);
      const compsPredio = (predio && !predio.suspeitaFabricacao) ? (predio.comparativos || []) : [];
      compsPredioUsados = compsPredio.length;
      if (compsPredio.length > 0) {
        // marca os comparativos atuais como "bairro"
        if (analiseIA?.comparativos) analiseIA.comparativos.forEach(c => { if (!c.origem) c.origem = 'bairro'; });
        const nP = compsPredio.length;
        if (nP >= 3) {
          const mercadoBairro = precoM2Base;
          precoM2Base = predio.precoMedioM2;
          confiancaFonte = 'alta';
          notaPredio = `Avaliação pelo PRÓPRIO PRÉDIO — ${nP} unidades anunciadas no ${condominio} (R$ ${predio.precoMedioM2.toLocaleString('pt-BR')}/m²)`;
          analiseIA = {
            precoMedioM2: predio.precoMedioM2, faixaMinM2: predio.faixaMinM2, faixaMaxM2: predio.faixaMaxM2,
            anunciosAnalisados: nP,
            comparativos: compsPredio.concat((analiseIA?.comparativos || []).slice(0, 6)),
            confianca: 'alta', raciocinio: predio.raciocinio,
            fonte: `Unidades do ${condominio}`, citacoes: predio.citacoes || []
          };
          console.log(`[Predio] ${nP} unidades no ${condominio} → R$${precoM2Base}/m² (era bairro R$${mercadoBairro})`);
        } else {
          // 1-2 unidades: mistura 60% prédio + 40% bairro
          const mercadoBairro = precoM2Base;
          precoM2Base = Math.round(0.6 * predio.precoMedioM2 + 0.4 * mercadoBairro);
          notaPredio = `${nP} unidade(s) do prédio (${condominio}, R$ ${predio.precoMedioM2.toLocaleString('pt-BR')}/m²) combinada(s) com o bairro`;
          if (analiseIA) analiseIA.comparativos = compsPredio.concat(analiseIA.comparativos || []);
          console.log(`[Predio] ${nP} unidade(s) + bairro → R$${precoM2Base}/m²`);
        }
      } else {
        notaPredio = `Nenhuma unidade do ${condominio} anunciada no momento — avaliação pelo bairro.`;
      }
    } catch (e) { console.warn('[Predio] integração:', e.message); }
  }

  // ─── GRADE DE SANIDADE (EBM/Aderni-GO) ──────────────────────────
  // A AMOSTRA DE MERCADO MANDA. A base do bairro nunca define o preço — ela só
  // barra o absurdo, numa banda larga de ±50%.
  //
  // Decisão do dono em 06/09/2026, depois da medição: a base dizia R$ 8.500/m²
  // para apto no Jundiaí enquanto os anúncios reais do bairro diziam R$ 3.438,
  // R$ 5.833 e R$ 6.802/m². O blend antigo entregava o volante para a tabela
  // justamente quando a amostra era pequena — e uma tabela de referência não
  // pode sobrepor o que o mercado está pedindo hoje. Amostra fina agora se
  // resolve dizendo que é fina, não trocando o número por um de tabela.
  let notaCalibracao = null;
  let ancoraInfo = null;
  try {
    // A base EBM/PGV é de imóvel URBANO (R$/m² construído/terreno). NÃO serve
    // para RURAL (R$/m² de terra, ~R$8-12) — a banda urbana estouraria o valor.
    const ancora = tipo === 'rural' ? null : getAncora(tipo, finalidade, cidade, bairro);
    if (ancora && ancora.m2 > 0) {
      ancoraInfo = ancora;
      const amostras = analiseIA?.anunciosAnalisados || comparativos?.totalEncontrados || 0;
      const mercadoBruto = precoM2Base;

      if (amostras === 0) {
        // Sem NENHUM anúncio no período não existe mercado para mandar: aí a
        // base do bairro é o melhor palpite que temos — e o laudo diz isso.
        precoM2Base = ancora.m2;
        notaCalibracao = `Nenhum anúncio encontrado em ${bairro} no período — o valor veio da referência publicada de mercado (${ancora.fonte}), que acompanha LANÇAMENTOS e tende ao topo do bairro. Trate como referência, não como avaliação de mercado.`;
        console.log(`[Grade] ${tipo}/${finalidade} ${bairro}: 0 amostras → base R$${ancora.m2}/m²`);
      } else {
        const piso = Math.round(ancora.m2 * 0.5);
        const teto = Math.round(ancora.m2 * 1.5);
        const limitado = Math.max(piso, Math.min(teto, mercadoBruto));
        if (limitado !== mercadoBruto) {
          // Só chega aqui quem passou de 50% de distância da base: é sinal de
          // amostra contaminada, não de bairro caro.
          precoM2Base = limitado;
          notaCalibracao = `Amostra de mercado indicava R$ ${mercadoBruto.toLocaleString('pt-BR')}/m², fora da grade de sanidade do bairro (R$ ${piso.toLocaleString('pt-BR')} a R$ ${teto.toLocaleString('pt-BR')}/m², referência ${ancora.fonte}) — limitado a R$ ${limitado.toLocaleString('pt-BR')}/m². Amostra provavelmente contaminada; confira os comparativos.`;
          console.warn(`[Grade] ${tipo}/${finalidade} ${bairro}: mercado R$${mercadoBruto} fora da banda [${piso}, ${teto}] (base R$${ancora.m2}, ${amostras} amostras) → R$${limitado}`);
        } else {
          console.log(`[Grade] ${tipo}/${finalidade} ${bairro}: mercado R$${mercadoBruto}/m² dentro da banda [${piso}, ${teto}] — mantido (${amostras} amostras)`);
        }
      }
    }
  } catch (e) { console.warn('[Grade] erro:', e.message); }

  // A honestidade sobre o tamanho da amostra vem do filtro de bairro e vai
  // INTEIRA para o laudo — antes uma amostra de 3 anúncios era disfarçada pelo
  // blend com a tabela e o corretor não tinha como saber.
  const notaAmostra = analiseIA?.notaAmostra || null;

  const precoM2Mercado = precoM2Base;

  // ─── Ajuste por análise da rua ──────────────────────────────────

  let precoM2Final = precoM2Base;
  // A frase de abertura tem de dizer a fonte REAL. Quando o preço saiu de
  // negócio fechado, chamar isso de "amostragem de mercado" apaga justamente o
  // que o laudo tem de mais forte para mostrar.
  const veioDeFechamento = !!(sinalFechamentos && sinalFechamentos.manda);
  let ajustesDescricao = [veioDeFechamento
    ? 'Preço apurado em negócios FECHADOS no bairro (o que foi pago)'
    : 'Preço baseado em amostragem de mercado'];
  if (notaPredio) ajustesDescricao.unshift(notaPredio);
  if (analiseIA?.notaDistancia) ajustesDescricao.push(analiseIA.notaDistancia);
  if (notaAmostra) ajustesDescricao.push(notaAmostra);
  if (sinalFechamentos) {
    const { textoNegociacao } = require('./fechamentos');
    const neg = textoNegociacao(sinalFechamentos);
    if (neg) ajustesDescricao.push(neg);
  }
  if (notaCalibracao) ajustesDescricao.push(notaCalibracao);


  // Fator de escala para terrenos grandes
  // Realidade do mercado: quanto maior o terreno, menor o preço/m²
  if (tipo === 'terreno' && metragem > 500) {
    let fatorEscala = 1.0;
    let descEscala = null;
    if (metragem > 5000)      { fatorEscala = 0.55; descEscala = '-45% escala (terreno acima de 5.000m²)'; }
    else if (metragem > 2000) { fatorEscala = 0.65; descEscala = '-35% escala (terreno acima de 2.000m²)'; }
    else if (metragem > 1000) { fatorEscala = 0.75; descEscala = '-25% escala (terreno acima de 1.000m²)'; }
    else if (metragem > 500)  { fatorEscala = 0.85; descEscala = '-15% escala (terreno acima de 500m²)'; }
    precoM2Final = Math.round(precoM2Final * fatorEscala);
    if (descEscala) ajustesDescricao.push(descEscala);
    console.log(`[Precificador] Fator escala terreno ${metragem}m²: ×${fatorEscala} → R$ ${precoM2Final}/m²`);
  }

  // ─── Ajuste por estado de conservação (casas e apartamentos) ──────────────
  // Uma casa "para reformar" no Centro vale o lote, não a construção
  // Mercado de Anápolis: reforma total pode reduzir 25-35% do valor de mercado
  if ((tipo === 'casa' || tipo === 'apartamento') && conservacao) {
    let fatorConservacao = 1.0;
    let descConservacao = null;
    if (conservacao === 'reformar') {
      // Casa para reformar: desconto reflete custo de obra + menor demanda
      // No Centro, casas antigas (valor de lote) já têm isso embutido nos anúncios
      // mas a média do Perplexity tende a incluir casas em estado médio
      fatorConservacao = 0.75;
      descConservacao = '-25% estado de conservação (necessita reforma)';
    } else if (conservacao === 'bom') {
      fatorConservacao = 1.0; // sem ajuste — é o estado "padrão" dos comparativos
    } else if (conservacao === 'novo') {
      fatorConservacao = 1.12;
      descConservacao = '+12% imóvel novo ou recém-construído';
    }
    if (fatorConservacao !== 1.0) {
      precoM2Final = Math.round(precoM2Final * fatorConservacao);
      if (descConservacao) ajustesDescricao.push(descConservacao);
      console.log(`[Precificador] Ajuste conservação (${conservacao}): ×${fatorConservacao} → R$ ${precoM2Final}/m²`);
    }
  }

  // ─── Depreciação por idade (método evolutivo: só a benfeitoria deprecia) ─────
  // A casa = terreno (não deprecia) + construção (deprecia com a idade). Aplica
  // ~0,5%/ano sobre o total após 5 anos de uso, teto -25%. Imóvel novo/recém
  // construído já é tratado pela conservação — não acumula aqui.
  if (tipo === 'casa' && idade != null && idade > 5 && conservacao !== 'novo') {
    const fatorIdade = 1 - Math.min(0.25, (idade - 5) * 0.005);
    if (fatorIdade < 1.0) {
      precoM2Final = Math.round(precoM2Final * fatorIdade);
      ajustesDescricao.push(`-${Math.round((1 - fatorIdade) * 100)}% depreciação da construção (${idade} anos)`);
      console.log(`[Precificador] Depreciação idade ${idade}a: ×${fatorIdade.toFixed(3)} → R$ ${precoM2Final}/m²`);
    }
  }

  // ─── Depreciação por idade — APARTAMENTO (Ross-Heidecke) ────────────────────
  // SÓ quando o preço veio do BAIRRO. Se veio de unidades do próprio prédio, a
  // idade já está embutida no comparável (é o mesmo prédio!) e descontar de novo
  // contaria duas vezes. Deprecia só o EXCEDENTE de idade sobre o estoque
  // anunciado e só sobre a parcela construída — terreno não deprecia.
  if (tipo === 'apartamento' && compsPredioUsados === 0 && idade != null && conservacao !== 'novo') {
    try {
      const { fatorIdadeMercado } = require('./depreciacao');
      const f = fatorIdadeMercado({ idade, conservacao: conservacao || 'bom', cidade, bairro, padrao, anoConstrucao: new Date().getFullYear() - idade });
      if (f && f.fator < 1.0) {
        precoM2Final = Math.round(precoM2Final * f.fator);
        ajustesDescricao.push(`-${f.pct}% depreciação da construção (${idade} anos — comparáveis do bairro são mais novos)`);
        console.log(`[Precificador] Depreciação apto ${idade}a: ×${f.fator.toFixed(3)} → R$ ${precoM2Final}/m²`);
      }
    } catch (e) { console.warn('[Precificador] depreciação apto:', e.message); }
  }

  // ─── Ajuste por lote generoso (casas) ───────────────────────────────────────
  // Um lote grande aumenta o valor percebido: mais quintal, potencial de ampliação,
  // mais privacidade. Referência: lote padrão Anápolis ~200-300m²
  if ((tipo === 'casa') && areaLote && areaLote > 0 && metragem > 0) {
    const taxaOcupacao = metragem / areaLote; // quanto do lote está construído
    const lotePadrao = 250; // m² de lote padrão para comparação
    let fatorLote = 1.0;
    let descLote = null;

    if (areaLote >= 800) {
      fatorLote = 1.15;
      descLote = `+15% lote generoso (${areaLote}m²)`;
    } else if (areaLote >= 500) {
      fatorLote = 1.10;
      descLote = `+10% lote amplo (${areaLote}m²)`;
    } else if (areaLote >= 350) {
      fatorLote = 1.05;
      descLote = `+5% lote acima do padrão (${areaLote}m²)`;
    }
    // Lote abaixo de 200m²: desconto leve
    else if (areaLote < 150) {
      fatorLote = 0.95;
      descLote = `-5% lote pequeno (${areaLote}m²)`;
    }

    if (fatorLote !== 1.0) {
      precoM2Final = Math.round(precoM2Final * fatorLote);
      if (descLote) ajustesDescricao.push(descLote);
      console.log(`[Precificador] Ajuste lote ${areaLote}m²: ×${fatorLote} → R$ ${precoM2Final}/m²`);
    }
  }

  // Ajuste baseado no perfil OpenStreetMap
  // REGRAS:
  // - Score OSM < 30: área pouco mapeada no OSM (não significa isolada de verdade) → ignora
  // - Só aplica ajuste quando score >= 30 E confiança da pesquisa é alta ou media
  // - Nunca penaliza duplamente: confiança baixa já indica incerteza, não adiciona desconto
  const perfilOSM = perfilGuru?.infraestrutura;
  const osmConfiavel = perfilOSM && (perfilOSM.score || 0) >= 30 && confiancaFonte !== 'baixa';
  if (osmConfiavel) {
    if (perfilOSM.perfil === 'comercial forte') {
      precoM2Final = Math.round(precoM2Final * 1.20);
      ajustesDescricao.push('+20% localização comercial forte');
    } else if (perfilOSM.perfil === 'misto' && perfilOSM.score >= 50) {
      precoM2Final = Math.round(precoM2Final * 1.10);
      ajustesDescricao.push('+10% boa infraestrutura local');
    } else if (perfilOSM.perfil === 'residencial isolado' && perfilOSM.score >= 30) {
      precoM2Final = Math.round(precoM2Final * 0.92);
      ajustesDescricao.push('-8% região residencial com infraestrutura limitada');
    }
  }

  // SEGUNDA tabela — mesma doenca da grade EBM, em outro lugar.
  //
  // Aqui o motor mesclava uma media chutada (R$ 5.500/m² para QUALQUER
  // apartamento de Anapolis x mult do bairro = R$ 9.075/m² no Jundiai) com o
  // preco de mercado, sempre que a confianca fosse baixa. Depois que a
  // confianca passou a ser honesta, era essa mesclagem que assumia: 3 anuncios
  // REAIS do proprio Jundiai (R$ 5.358/m²) viravam R$ 6.659/m².
  //
  // Amostra fina significa MENOS PRECISAO, nao outro valor. Com 2 ou mais
  // anuncios do bairro o mercado manda e quem paga o preco da incerteza e a
  // FAIXA (alargada mais abaixo), nao o valor central. A media chutada so entra
  // quando ha 1 anuncio ou nenhum — ai realmente nao existe amostra.
  let amostraFina = false;
  const nAmostras = analiseIA?.anunciosAnalisados || 0;
  if (confiancaFonte === 'baixa' && analiseIA && nAmostras >= 2) {
    amostraFina = true;
    const unidade = veioDeFechamento ? 'negócios fechados' : 'anúncios';
    ajustesDescricao.push(`Amostra de ${nAmostras} ${unidade}${analiseIA?.notaDistancia ? ' (ver distâncias acima)' : ' do bairro'} — o valor é o do mercado, mas a faixa de negociação foi alargada (±18%) para refletir a incerteza.`);
    console.log(`[Precificador] Amostra fina (${nAmostras} anúncios) — mercado mantido em R$${precoM2Final}/m², faixa alargada em vez de mesclar tabela`);
  }
  if (confiancaFonte === 'baixa' && analiseIA && nAmostras < 2) {
    const amostras = analiseIA.anunciosAnalisados || 1;
    const pesoPplx = amostras === 1 ? 0.40 : 0.65;
    const pesoFallback = 1 - pesoPplx;

    // Fallback calibrado por tipo E finalidade (venda vs aluguel)
    // Aluguel em R$/m²/mês — valores completamente diferentes de venda
    const mediasFallback = {
      'anapolis': {
        venda:    { terreno: 800, casa: 3500, apartamento: 5500, comercial: 4000, rural: 10,   default: 3000 },
        aluguel:  { terreno: 3,   casa: 18,   apartamento: 28,   comercial: 22,   rural: 0.04, default: 18 }
      },
      'anápolis': null, // alias abaixo
      'goiania': {
        venda:    { terreno: 1200, casa: 5000, apartamento: 7000, comercial: 5500, rural: 12,   default: 4500 },
        aluguel:  { terreno: 4,    casa: 25,   apartamento: 38,   comercial: 30,   rural: 0.05, default: 25 }
      },
      'goiânia': null, // alias abaixo
      'default': {
        venda:    { terreno: 600, casa: 2500, apartamento: 4000, comercial: 3000, rural: 8,    default: 2000 },
        aluguel:  { terreno: 2,   casa: 14,   apartamento: 22,   comercial: 18,   rural: 0.03, default: 14 }
      }
    };
    mediasFallback['anápolis'] = mediasFallback['anapolis'];
    mediasFallback['goiânia']  = mediasFallback['goiania'];

    const cidadeKeyFb = (cidade || 'anapolis').toLowerCase().trim();
    const mediasFbCidade = mediasFallback[cidadeKeyFb] || mediasFallback['default'];
    const mediasFbFinal  = mediasFbCidade[finalidade] || mediasFbCidade['venda'];
    const baseFb = mediasFbFinal[tipo] || mediasFbFinal.default;
    const fallbackM2 = Math.round(baseFb * perfilBairro.mult);
    const precoMesclado = Math.round(precoM2Final * pesoPplx + fallbackM2 * pesoFallback);

    console.log(`[Precificador] Mesclagem confiança baixa (${amostras} amostras): ` +
      `Perplexity R$${precoM2Final}/m² (×${pesoPplx}) + Fallback R$${fallbackM2}/m² (×${pesoFallback}) = R$${precoMesclado}/m²`);

    precoM2Final = precoMesclado;
    ajustesDescricao.push(`Apenas ${amostras} anúncio(s) na região — valor combinado com a média calibrada da cidade (${Math.round(pesoFallback*100)}%). Trate como indicativo.`);
  }

  // ─── Ajustes específicos para RURAL (após mesclagem de confiança) ──────────
  // Aplicado DEPOIS da mesclagem Perplexity+fallback para não ser sobrescrito
  if (tipo === 'rural') {
    const { subTipoRural, areaAlqueires, margemAsfalto, acessoAsfalto, temAgua, temEnergia, benfeitorias } = dadosImovel || {};
    const areaAlq = areaAlqueires || (metragem / 48400);

    // Subtipo
    let fatorSubtipo = 1.0;
    let descSubtipo = '';
    if (subTipoRural === 'chacara')      { fatorSubtipo = 1.00; descSubtipo = 'Chácara (até 5 alq)'; }
    else if (subTipoRural === 'sitio')   { fatorSubtipo = 0.80; descSubtipo = 'Sítio (5-20 alq): -20%'; }
    else if (subTipoRural === 'fazenda') { fatorSubtipo = 0.55; descSubtipo = 'Fazenda (20+ alq): -45%'; }
    if (areaAlq <= 2)       fatorSubtipo *= 1.15;
    else if (areaAlq <= 5)  fatorSubtipo *= 1.00;
    else if (areaAlq <= 15) fatorSubtipo *= 0.85;
    else if (areaAlq <= 40) fatorSubtipo *= 0.70;
    else                    fatorSubtipo *= 0.55;
    precoM2Final = Math.round(precoM2Final * fatorSubtipo);
    if (descSubtipo) ajustesDescricao.push(descSubtipo);

    // Acesso
    if (margemAsfalto === true) {
      precoM2Final = Math.round(precoM2Final * 1.30);
      ajustesDescricao.push('+30% beira de asfalto (acesso direto pela rodovia)');
    } else if (acessoAsfalto === true) {
      precoM2Final = Math.round(precoM2Final * 1.10);
      ajustesDescricao.push('+10% acesso pelo asfalto');
    }

    // Água
    if (temAgua === true) {
      precoM2Final = Math.round(precoM2Final * 1.12);
      ajustesDescricao.push('+12% água disponível (nascente/poço/córrego)');
    }

    // Energia
    if (temEnergia === true) {
      precoM2Final = Math.round(precoM2Final * 1.05);
      ajustesDescricao.push('+5% energia elétrica');
    }

    // Benfeitorias
    const benfs = Array.isArray(benfeitorias) ? benfeitorias.map(b => b.toLowerCase()) : [];
    let fatorBenf = 1.0;
    const benfsDesc = [];
    if (benfs.some(b => b.includes('casa sede') || b.includes('casa principal'))) { fatorBenf *= 1.08; benfsDesc.push('casa sede'); }
    if (benfs.some(b => b.includes('peão') || b.includes('caseiro')))             { fatorBenf *= 1.04; benfsDesc.push('casa do peão'); }
    if (benfs.some(b => b.includes('curral') || b.includes('brete')))             { fatorBenf *= 1.03; benfsDesc.push('curral'); }
    if (benfs.some(b => b.includes('galpão') || b.includes('galp')))              { fatorBenf *= 1.03; benfsDesc.push('galpão'); }
    if (benfs.some(b => b.includes('pasto formado') || b.includes('braquiária'))) { fatorBenf *= 1.05; benfsDesc.push('pasto formado'); }
    if (benfs.some(b => b.includes('piscina')))                                    { fatorBenf *= 1.06; benfsDesc.push('piscina'); }
    if (benfs.some(b => b.includes('represa') || b.includes('lago') || b.includes('açude'))) { fatorBenf *= 1.04; benfsDesc.push('represa/lago'); }
    if (fatorBenf > 1.0) {
      precoM2Final = Math.round(precoM2Final * fatorBenf);
      ajustesDescricao.push(`+${Math.round((fatorBenf - 1) * 100)}% benfeitorias (${benfsDesc.join(', ')})`);
    }

    const precoAlqDebug = Math.round(precoM2Final * 48400);
    console.log(`[Rural] precoM2Final=${precoM2Final}/m² = R$ ${precoAlqDebug.toLocaleString('pt-BR')}/alq × ${areaAlq} alq = R$ ${Math.round(precoAlqDebug * areaAlq).toLocaleString('pt-BR')}`);
  }

  // ─── Resultado final ───────────────────────────────────────────


  // Para rural: calcular preço total em alqueires (não m²)
  // precoM2Final rural está em R$/m² (ex: R$10/m² = R$484.000/alq)
  // mas os ajustes rurais (asfalto, água, benfeitorias) foram aplicados sobre precoM2Final
  // então o total correto = precoM2Final × metragem_m² está CERTO matematicamente,
  // mas o precoM2Final acumulou fatores que o tornaram muito alto.
  // A correção: para rural, usar precoAlqFinal × areaAlqueires
  let precoRecomendado;
  if (tipo === 'rural') {
    const { areaAlqueires } = dadosImovel || {};
    const areaAlq = areaAlqueires || (metragem / 48400);
    // precoM2Final em R$/m² → converter para R$/alq para exibição e total
    const precoAlqFinal = Math.round(precoM2Final * 48400);
    precoRecomendado = Math.round(precoAlqFinal * areaAlq);
    console.log(`[Rural] precoM2Final=${precoM2Final}/m² → precoAlqFinal=${precoAlqFinal.toLocaleString('pt-BR')}/alq × ${areaAlq} alq = R$${precoRecomendado.toLocaleString('pt-BR')}`);
  } else {
    precoRecomendado = Math.round(precoM2Final * metragem);
  }
  // A incerteza da amostra fina aparece na FAIXA, nao no valor central: com 2-4
  // anuncios a faixa abre para +-18% em vez de +-8%. O corretor ve o intervalo
  // real de negociacao em vez de um numero falsamente preciso.
  const bandaFaixa = amostraFina ? 0.18 : 0.08;
  const precoMinimo = Math.round(precoRecomendado * (1 - bandaFaixa));
  const precoMaximo = Math.round(precoRecomendado * (1 + bandaFaixa));
  const liquidez = estimarLiquidez(finalidade, precoM2Final, precoM2Mercado);

  const fontes = [fontePrincipal];
  if (perfilGuru) fontes.push('OpenStreetMap + IBGE');

  // Salva avaliação no histórico
  try {
    await db.salvarAvaliacao({
      cidade, bairro, endereco, tipo, finalidade, metragem, areaLote, quartos, vagas, conservacao,
      diferenciais: Array.isArray(diferenciais) ? diferenciais : [],
      preco_m2_mercado: precoM2Mercado, preco_m2_ajustado: precoM2Final,
      preco_recomendado: precoRecomendado, preco_minimo: precoMinimo, preco_maximo: precoMaximo,
      fontes, confianca: confiancaFonte, analise_rua: perfilOSM, laudo: null, canal: 'web'
    });
  } catch {}

  // ─── FICHA DO PRÉDIO (apartamento com condomínio informado) ────────
  let fichaPredio = null, fichaPredioTexto = null;
  if (condominio && tipo === 'apartamento') {
    try {
      fichaPredio = await gerarFichaPredio({ condominio, bairro, cidade, valorMercado: precoRecomendado });
      fichaPredioTexto = formatarFichaPredio(fichaPredio);
    } catch (e) { console.warn('[FichaPredio] erro:', e.message); }
  }

  // ─── ENRIQUECIMENTO: rentabilidade, infraestrutura, tendência, financiamento ──
  let enriquecimento = null;
  try {
    let lat = geoInfo?.lat, lng = geoInfo?.lng;
    if (lat == null) {
      try { const { coordsBairro } = require('./pontoComercial'); const c = coordsBairro(bairro); if (c) { lat = c.lat; lng = c.lng; } } catch {}
    }
    const { enriquecer } = require('./enriquecimento');
    enriquecimento = await enriquecer({
      tipo, cidade, bairro, metragem,
      valorVenda: finalidade === 'venda' ? precoRecomendado : null,
      precoM2: precoM2Mercado, lat, lng,
    });
  } catch (e) { console.warn('[Enriquecimento] erro:', e.message); }

  return {
    precoMinimo, precoRecomendado, precoMaximo,
    fechamentos: sinalFechamentos,
    enriquecimento,
    fichaPredio, fichaPredioTexto,
    precoM2Mercado, precoM2Imovel: precoM2Final,
    precoAlqMercado: tipo === 'rural' ? Math.round(precoM2Mercado * 48400) : null,
    precoAlqImovel:  tipo === 'rural' ? Math.round(precoM2Final   * 48400) : null,
    comparativosEncontrados: comparativos?.totalEncontrados || 0,
    fontesConsultadas: fontes.filter(Boolean),
    tempoEstimadoDias: liquidez.dias,
    indiceLiquidez: liquidez.indicador,
    ajustesAplicados: ajustesDescricao,
    variacao3meses: null,
    analiseIA: analiseIA ? {
      raciocinio: analiseIA.raciocinio,
      confianca: analiseIA.confianca,
      faixaM2: analiseIA.faixaM2 || `R$ ${analiseIA.faixaMinM2} - R$ ${analiseIA.faixaMaxM2}/m²`,
      precoMedioM2: analiseIA.precoMedioM2,
      anunciosAnalisados: analiseIA.anunciosAnalisados || 0,
      comparativos: analiseIA.comparativos || [],
      citacoes: analiseIA.citacoes || []
    } : null,
    confiancaFonte,
    localizacao: null, scoreLocalizacao: null, descLocalizacao: null,
    geoInfo: geoInfo?.valido ? {
      enderecoValidado: geoInfo.enderecoCompleto,
      lat: geoInfo.lat, lng: geoInfo.lng,
      bairrosVizinhos: geoInfo.bairrosProximos,
      distanciaCentroKm: geoInfo.distanciaCentroKm,
      viasProximas: geoInfo.viasProximas
    } : null,
    perfilGuru: perfilGuru ? {
      infraestrutura: perfilGuru.infraestrutura,
      municipio: perfilGuru.municipio,
      ruasPrincipais: perfilGuru.ruasPrincipais
    } : null
  };
}

/**
 * Salva informações do bairro no DB a partir do Google Maps
 */
async function salvarInfoBairro(cidade, bairro, geoInfo) {
  try {
    await db.salvarBairro({
      cidade, bairro,
      vizinhos: geoInfo.bairrosProximos,
      ruas_valorizadas: geoInfo.viasProximas,
      fonte: 'google_maps'
    });
  } catch {}
}

function estimarLiquidez(finalidade, precoM2Imovel, precoM2Mercado) {
  const ratio = precoM2Mercado > 0 ? precoM2Imovel / precoM2Mercado : 1.0;
  let dias, indicador;
  if (finalidade === 'aluguel') {
    if (ratio <= 0.95) { dias = '15 a 30'; indicador = '🟢 Alta liquidez'; }
    else if (ratio <= 1.05) { dias = '30 a 60'; indicador = '🟡 Liquidez normal'; }
    else { dias = '60 a 90+'; indicador = '🔴 Liquidez baixa'; }
  } else {
    if (ratio <= 0.95) { dias = '30 a 60'; indicador = '🟢 Alta liquidez'; }
    else if (ratio <= 1.05) { dias = '60 a 120'; indicador = '🟡 Liquidez normal'; }
    else { dias = '120 a 180+'; indicador = '🔴 Liquidez baixa'; }
  }
  return { dias, indicador };
}

function formatarReais(valor) {
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: 0 }).format(valor);
}

module.exports = { calcularPreco, formatarReais };
