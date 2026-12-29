const { pesquisar: pesquisarPplx } = require('./perplexity');
const { completar: completarLLM, iaDisponivel } = require('../agent/llm');
const google = require('./google');

/**
 * ANÁLISE DE PONTO COMERCIAL — "Buscador Inteligente Comercial"
 *
 * Dado um endereço + o RAMO do cliente, avalia se o ponto é bom para o negócio:
 *  - Concorrência direta do ramo em volta (saturação x oportunidade)
 *  - Qualidade da concorrência (nota média — concorrente fraco = brecha)
 *  - Geradores de movimento por perto (escolas, bancos, mercados, etc.)
 *  - Demanda (população/renda do bairro, via IBGE quando disponível)
 * E entrega um SCORE 0-100 + veredito explicável.
 *
 * O OSM é pobre em Anápolis; por isso a fonte é o Google (ver google.js):
 *  - 1 busca com nota, que mede 500 m e 1 km de uma vez;
 *  - até 6 buscas só de identificador, que são grátis e ficam guardadas.
 *
 * O QUE PODE FICAR GUARDADO (termos do Google Maps, lidos em 28/12/2026): o
 * identificador do lugar, sem prazo. Nome, endereço e nota NÃO podem ser
 * copiados nem salvos: aparecem na tela, com o crédito "Google Maps", e não vão
 * para o Histórico nem para o PDF. Lá entra a nossa leitura, em faixas.
 */

// Geradores de movimento padrão. `tipo` é a categoria do próprio Google.
const GERADORES = [
  { chave: 'escola',       label: 'Escolas',                  consulta: 'escola',              tipo: 'school',        peso: 1.0 },
  { chave: 'banco',        label: 'Bancos',                   consulta: 'banco',               tipo: 'bank',          peso: 0.8 },
  { chave: 'supermercado', label: 'Supermercados',            consulta: 'supermercado',        tipo: 'supermarket',   peso: 1.0 },
  { chave: 'saude',        label: 'Saúde (clínica/hospital)', consulta: 'clínica ou hospital',                        peso: 0.8 },
  { chave: 'comida',       label: 'Restaurantes/lanchonetes', consulta: 'restaurante',         tipo: 'restaurant',    peso: 0.6 },
  { chave: 'shopping',     label: 'Shopping/galeria',         consulta: 'shopping ou galeria', tipo: 'shopping_mall', peso: 1.2 },
];

const PAGINA = 20;                 // o máximo que o Google devolve por busca
const RAIO_GERADOR = 500;
const GERADOR_DIAS = 180;          // o entorno muda devagar; identificador não vence
/** Mesma área do círculo de raio r, porque o Google só aceita retângulo. */
const meioLado = (r) => Math.round(r * Math.sqrt(Math.PI) / 2);

function metros(la1, lo1, la2, lo2) {
  const rad = Math.PI / 180, dLa = (la2 - la1) * rad, dLo = (lo2 - lo1) * rad;
  const a = Math.sin(dLa / 2) ** 2 + Math.cos(la1 * rad) * Math.cos(la2 * rad) * Math.sin(dLo / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(a));
}

/** Dois toques no mesmo botão são UMA consulta: o segundo espera o primeiro. */
const andamento = new Map();
function umaVez(chave, fazer) {
  if (!andamento.has(chave)) andamento.set(chave, fazer().finally(() => andamento.delete(chave)));
  return andamento.get(chave);
}

const pesoDoMovimento = (geradores) => geradores.reduce((t, g) => t + Math.min(g.qtd || 0, 8) * g.peso, 0);
/** O movimento em volta numa palavra, nos cortes da nota abaixo. Sem nenhuma contagem, não diz nada. */
function movimentoEmVolta(geradores) {
  if (!geradores.length || geradores.some((g) => g.indisponivel)) return null;
  const p = pesoDoMovimento(geradores);
  return p >= 18 ? 'forte' : p >= 4 ? 'medio' : 'fraco';
}

/**
 * Mede concorrência e movimento em volta do ponto.
 * Separa na trava TODAS as chamadas de que precisa antes da primeira sair.
 * @returns {{ erro, tipo } | { c500, c1k, geradores, chamadas }}
 */
function medirEntorno(lat, lng, ramo) {
  // ~110 m: o mesmo quarteirão é a mesma pergunta.
  const la = Number(Number(lat).toFixed(3)), lo = Number(Number(lng).toFixed(3));
  return umaVez(`${la},${lo}|${ramo.toLowerCase()}`, async () => {
    const db = require('./database');
    const chaveG = (g) => `google-ids|${la},${lo}|${g.chave}|${RAIO_GERADOR}`;
    const guardados = await Promise.all(GERADORES.map((g) => db.lerPlacesCache(chaveG(g), GERADOR_DIAS).catch(() => null)));
    const ids = guardados.map((g) => (g && Array.isArray(g.ids) ? g.ids : null));
    const faltam = ids.filter((x) => !x).length;

    const barrado = await google.reservar(1 + faltam);
    if (barrado) return { erro: barrado.texto, tipo: barrado.tipo };

    // A paga primeiro: se ela falhar, as outras nem saem.
    let lugares;
    try { lugares = await google.buscar({ consulta: ramo, lat, lng, meioLado: 1000, campos: 'detalhar' }); }
    catch (e) { return { erro: `Não consegui consultar o Google: ${e.message}.`, tipo: 'recusa' }; }

    const geradores = await Promise.all(GERADORES.map(async (g, i) => {
      let lista = ids[i];
      if (!lista) {
        try {
          lista = (await google.buscar({ consulta: g.consulta, tipo: g.tipo, lat: la, lng: lo, meioLado: meioLado(RAIO_GERADOR), campos: 'contar' })).map((p) => p.id).filter(Boolean);
          await db.gravarPlacesCache(chaveG(g), { ids: lista });
        } catch (e) { return { ...g, qtd: null, indisponivel: true }; }
      }
      return { ...g, qtd: lista.length, capado: lista.length >= PAGINA };
    }));

    // Vêm do mais perto para o mais longe, então a distância do último diz até
    // onde a lista está completa.
    const comDist = lugares.filter((p) => p.location).map((p) => ({ ...p, dist: metros(lat, lng, p.location.latitude, p.location.longitude) }));
    const alcance = lugares.length >= PAGINA ? Math.max(0, ...comDist.map((p) => p.dist)) : Infinity;
    const abertos = comDist.filter((p) => p.businessStatus !== 'CLOSED_PERMANENTLY');
    const dentro = (r) => ({ ...resumirConcorrentes(abertos.filter((p) => p.dist <= r)), capado: alcance < r });
    return { c500: dentro(500), c1k: dentro(1000), geradores, chamadas: 1 + faltam };
  });
}

/** Conta e resume concorrentes do ramo (nome, nota, nº avaliações). */
function resumirConcorrentes(lugares) {
  const comNota = lugares.filter((p) => p.rating > 0);
  const notaMedia = comNota.length ? Math.round((comNota.reduce((a, p) => a + p.rating, 0) / comNota.length) * 10) / 10 : null;
  const top = [...lugares].sort((a, b) => (b.userRatingCount || 0) - (a.userRatingCount || 0)).slice(0, 6)
    .map((p) => ({ nome: (p.displayName && p.displayName.text) || 'sem nome', nota: p.rating || null, avaliacoes: p.userRatingCount || 0 }));
  return { total: lugares.length, notaMedia, top };
}

// As faixas são as mesmas que a nota do ponto usa.
const faixaConcorrentes = (n) => (n === 0 ? 'nenhum' : n <= 4 ? 'de 1 a 4' : n <= 9 ? 'de 5 a 9' : '10 ou mais');
const faixaMovimento = (n) => (n == null ? 'não consultado' : n === 0 ? 'nenhum' : n <= 2 ? 'poucos' : n <= 7 ? 'alguns' : 'muitos');
const nivelNotas = (nota) => (nota == null ? null : nota < 3.8 ? 'fracas' : nota >= 4.4 ? 'fortes' : 'medianas');

/** O que vai para o Histórico e para o PDF: a nossa leitura, sem copiar o Google. */
function paraGuardar(a) {
  if (!a || a.erro || !a.concorrencia || !a.concorrencia.em500m) return a;
  const c = a.concorrencia;
  return {
    ...a,
    concorrencia: { faixa500: faixaConcorrentes(c.em500m.total), faixa1k: faixaConcorrentes(c.em1km.total), notas: c.em500m.total >= 2 ? nivelNotas(c.em500m.notaMedia) : null },
    movimento: { score: a.movimento.score, geradores: a.movimento.geradores.map((g) => ({ label: g.label, faixa: faixaMovimento(g.qtd) })) },
  };
}

/** Extrai o ramo do negócio de uma pergunta em linguagem natural (via IA). */
async function extrairRamo(pergunta) {
  const client = iaDisponivel();
  const txt = String(pergunta || '').trim();
  if (!txt) return null;
  if (!client) return txt; // sem IA, usa o texto cru
  try {
    const r = await completarLLM({ forte: false, maxTokens: 12, messages: [
        { role: 'system', content: 'Você recebe a frase de um empreendedor e deve dizer QUAL ramo de comércio/serviço ele quer abrir. Responda só o ramo, 1 a 3 palavras minúsculas, sem pontuação. Ex: "quero abrir uma pizzaria no centro" -> pizzaria. Se não houver ramo, responda nenhum.' },
        { role: 'user', content: txt }
      ] });
    const ramo = String(r || '').trim().toLowerCase().replace(/[.?!]/g, '');
    return ramo === 'nenhum' ? null : ramo;
  } catch { return txt; }
}

function semCit(s) { return String(s == null ? '' : s).replace(/\s*\[\d+\](\[\d+\])*/g, '').replace(/\s{2,}/g, ' ').trim(); }

/** Ticket médio + faturamento mensal estimado (IA, escalado pela renda do bairro). */
async function estimarTicketMedio(ramo, bairro, cidade, rendaTier) {
  const client = iaDisponivel();
  if (!client) return null;
  try {
    const r = await completarLLM({ forte: false, maxTokens: 400, messages: [
        { role: 'system', content: 'Consultor de negócios em Anápolis-GO. Dê estimativas realistas e conservadoras para o interior de Goiás. Responda SOMENTE JSON.' },
        { role: 'user', content: `Estime para um(a) "${ramo}" no bairro ${bairro} (${cidade}-GO), renda da região: ${rendaTier}.\nResponda JSON: {"ticketMedio":"R$ valor médio por venda/serviço","faturamentoMensal":"R$ X a R$ Y (faixa realista de UM estabelecimento desse porte na região)","racional":"1 frase curta"}` },
      ] });
    let s = String(r || '').replace(/```json\s*/gi, '').replace(/```\s*/g, '').trim();
    return JSON.parse(s);
  } catch (e) { console.warn('[Ticket] erro:', e.message); return null; }
}

/** Melhores ruas/avenidas comerciais do bairro para o ramo (Perplexity). */
async function melhoresRuas(ramo, bairro, cidade) {
  const apiKey = process.env.PERPLEXITY_API_KEY;
  if (!apiKey) return null;
  try {
    const _pplx = await pesquisarPplx({
      tag: 'Perplexity/pontoComercial', modelo: 'sonar-pro', maxTokens: 450, timeout: 50000,
      sistema: 'Você conhece o comércio de Anápolis-GO. Responda SOMENTE JSON.',
      pergunta: `Quais as 2 a 3 ruas/avenidas comerciais mais movimentadas do bairro ${bairro} em ${cidade}-GO, boas para instalar um(a) "${ramo}"? Para cada, o nome real e uma frase do porquê (fluxo, comércio, acesso). JSON: {"ruas":[{"nome":"...","motivo":"..."}]}`,
    });
    let s = _pplx.texto.replace(/```json\s*/gi, '').replace(/```\s*/g, '').trim();
    const j = JSON.parse(s);
    if (Array.isArray(j.ruas)) j.ruas = j.ruas.map(r => ({ nome: semCit(r.nome), motivo: semCit(r.motivo) })).filter(r => r.nome);
    return j;
  } catch (e) { console.warn('[Ruas] erro:', e.message); return null; }
}

/** R$/m² comercial (compra e aluguel) do bairro — reusa o motor de avaliação. */
async function precoComercialBairro(cidade, bairro) {
  try {
    const { calcularPreco } = require('./precificador');
    const [v, a] = await Promise.all([
      calcularPreco({ tipo: 'comercial', finalidade: 'venda', cidade, bairro, metragem: 50, conservacao: 'bom' }),
      calcularPreco({ tipo: 'comercial', finalidade: 'aluguel', cidade, bairro, metragem: 50, conservacao: 'bom' }),
    ]);
    return {
      vendaM2: v && !v.erro ? v.precoM2Mercado : null,
      aluguelM2: a && !a.erro ? a.precoM2Mercado : null,
    };
  } catch (e) { console.warn('[PrecoComercial] erro:', e.message); return null; }
}

/**
 * Analisa um ponto comercial.
 * @param {number} lat, lng — coordenadas do imóvel
 * @param {string} ramo — ramo do cliente (texto livre: "farmácia", "academia"...)
 * @param {object} ctx — { cidade, bairro, perfilGuru } (perfilGuru opcional, p/ demanda)
 */
async function analisarPontoComercial(lat, lng, ramo, ctx = {}) {
  if (!google.chave()) {
    return { erro: 'Esta análise conta os concorrentes em volta e hoje depende do Google, que está desligado. Veja em Fontes.', fonteIndisponivel: 'google' };
  }
  const ramoLimpo = String(ramo || '').trim();
  if (!ramoLimpo) return { erro: 'Informe o ramo do cliente (ex: farmácia, academia, padaria).' };

  // 1) Concorrência e movimento. Sem eles não há veredito: um score montado
  // sobre zeros de falha dizia "mercado inexplorado, pode ser oportunidade".
  const m = await medirEntorno(lat, lng, ramoLimpo);
  if (m.erro || m.geradores.every((g) => g.indisponivel)) {
    console.warn(`[PontoComercial] ${ctx.bairro || ''}: entorno não medido (${m.tipo || 'geradores'}), análise devolvida SEM score`);
    return { erro: m.erro || 'Não consegui medir o movimento em volta no Google.', fonteIndisponivel: 'google', ramo: ramoLimpo, bairro: ctx.bairro || null };
  }
  const { c500: conc500, c1k: conc1k, geradores: geradoresRes } = m;
  console.log(`[PontoComercial] ${ctx.bairro || ''}: ${m.chamadas} busca(s) no Google`);
  const movimentoScore = pesoDoMovimento(geradoresRes);

  // 3) Demanda (IBGE via perfilGuru, se veio)
  const mun = ctx.perfilGuru?.municipio || null;
  const populacao = mun?.populacao || null;
  const pibPerCapita = mun?.pibPerCapita || null;

  // ─── SCORE explicável (0-100) ───────────────────────────────────
  let score = 45;
  const motivos = [];

  // Concorrência (faca de dois gumes): nenhuma = arriscado; pouca = valida demanda; muita = saturado
  const n = conc500.total;
  if (n === 0)        { score += 4;  motivos.push('Sem concorrentes diretos em 500m — mercado inexplorado (pode ser oportunidade ou falta de demanda).'); }
  else if (n <= 4)    { score += 16; motivos.push('De 1 a 4 concorrentes em 500m — demanda validada e ainda sem saturação (faixa ideal).'); }
  else if (n <= 9)    { score += 6;  motivos.push('De 5 a 9 concorrentes em 500m — mercado competitivo, exige diferenciação.'); }
  else                { score -= 14; motivos.push('10 ou mais concorrentes em 500m — região saturada para esse ramo.'); }

  // Qualidade da concorrência: fraca = brecha
  if (n >= 2 && conc500.notaMedia != null) {
    if (conc500.notaMedia < 3.8) { score += 12; motivos.push('Concorrência com notas fracas — brecha para um negócio melhor.'); }
    else if (conc500.notaMedia >= 4.4) { score -= 6; motivos.push('Concorrência forte e bem avaliada — difícil se destacar.'); }
  }

  // Movimento
  if (movimentoScore >= 18)      { score += 28; motivos.push('Altíssimo fluxo: muitos geradores de movimento por perto.'); }
  else if (movimentoScore >= 10) { score += 20; motivos.push('Bom fluxo de pessoas: vários geradores de movimento por perto.'); }
  else if (movimentoScore >= 4)  { score += 10; motivos.push('Fluxo moderado de pessoas na região.'); }
  else                           { score -= 4;  motivos.push('Baixo fluxo: poucos geradores de movimento por perto.'); }

  // Demanda (renda)
  if (pibPerCapita) {
    if (pibPerCapita >= 45000)      { score += 10; motivos.push(`Renda da região acima da média (PIB/cap R$ ${Number(pibPerCapita).toLocaleString('pt-BR')}).`); }
    else if (pibPerCapita >= 30000) { score += 5; }
  }

  score = Math.max(0, Math.min(100, Math.round(score)));
  let veredito, emoji;
  if (score >= 75)      { veredito = 'Ótimo ponto'; emoji = '🟢'; }
  else if (score >= 60) { veredito = 'Bom ponto'; emoji = '🟢'; }
  else if (score >= 45) { veredito = 'Ponto regular'; emoji = '🟡'; }
  else                  { veredito = 'Ponto arriscado / saturado'; emoji = '🔴'; }

  // ── Dossiê de viabilidade: ticket médio, melhores ruas, R$/m² comercial ──
  const renda = (getBaseVenda(ctx.cidade || 'Anápolis', ctx.bairro).m2) || 4000;
  const rendaTier = renda >= 6000 ? 'alta' : renda >= 5000 ? 'média-alta' : renda >= 4000 ? 'média' : 'popular';
  const [ticket, ruas, precoComercial] = await Promise.all([
    estimarTicketMedio(ramoLimpo, ctx.bairro, ctx.cidade || 'Anápolis', rendaTier),
    melhoresRuas(ramoLimpo, ctx.bairro, ctx.cidade || 'Anápolis'),
    precoComercialBairro(ctx.cidade || 'Anápolis', ctx.bairro),
  ]);

  const analise = {
    ramo: ramoLimpo,
    bairro: ctx.bairro, cidade: ctx.cidade,
    score, veredito, emoji, motivos,
    concorrencia: { em500m: conc500, em1km: conc1k, capado500: conc500.capado, capado1k: conc1k.capado },
    movimento: { score: Math.round(movimentoScore), geradores: geradoresRes.map(g => ({ label: g.label, qtd: g.qtd, capado: g.capado })) },
    demanda: { populacao, pibPerCapita },
    ticket, ruas, precoComercial,
  };

  // A régua do aluguel entra ANTES do parecer.
  //
  // Ela era calculada só na rota, depois desta função — então o parecer nunca a
  // via e o modelo recalculava sozinho (e errava). Calculando aqui, o parecer
  // recebe o veredito pronto e só interpreta.
  if (Number(ctx.aluguelPedido) > 0) {
    try {
      const { analisarAluguel } = require('./viabilidadeAluguel');
      const v = analisarAluguel({
        ramo: ramoLimpo,
        metragem: Number(ctx.metragem) || 0,
        aluguelPedido: Number(ctx.aluguelPedido),
        ticketMedio: Number(ctx.ticketMedio) || 0,
        faturamentoAtual: Number(ctx.faturamentoAtual) || 0,
        aluguelMercadoM2: precoComercial?.aluguelM2 || 0,
      });
      if (!v.erro) analise.viabilidadeAluguel = v;
    } catch (e) { console.warn('[PontoComercial] régua do aluguel:', e.message); }
  }

  analise.parecer = await gerarParecerIA(analise);   // null se a IA falhar

  return analise;
}

/**
 * Gera um parecer profissional curto (2-4 frases) via IA a partir dos dados
 * já calculados. Usa gpt-4o-mini (barato, ~US$0,002/parecer). Falha = null.
 */
async function gerarParecerIA(a) {
  const client = iaDisponivel();
  if (!client) return null;
  const resumo = {
    ramo: a.ramo, bairro: a.bairro, score: a.score, veredito: a.veredito,
    concorrentes_500m: faixaConcorrentes(a.concorrencia.em500m.total),
    notas_da_concorrencia: nivelNotas(a.concorrencia.em500m.notaMedia),
    geradores_movimento: a.movimento.geradores.map(g => `${g.label}: ${faixaMovimento(g.qtd)}`).join(', '),
    pib_per_capita: a.demanda.pibPerCapita,
    ticket_medio: a.ticket && a.ticket.ticketMedio,
    faturamento_estimado: a.ticket && a.ticket.faturamentoMensal,
    melhores_ruas: a.ruas && Array.isArray(a.ruas.ruas) ? a.ruas.ruas.map(r => r.nome).join(', ') : null,
    custo_comercial: a.precoComercial ? `MEDIANA DO BAIRRO (não é o imóvel em questão): compra R$${a.precoComercial.vendaM2 || '?'}/m², aluguel R$${a.precoComercial.aluguelM2 || '?'}/m²` : null,
  };

  // ⚠️ A CONTA VAI PRONTA, o modelo NÃO recalcula.
  //
  // Medido em 07/09/2026 comparando GPT-6, Opus 5 e Haiku 4.5 no mesmo parecer:
  // dado aluguel de R$ 8.000 e faturamento estimado de R$ 15-25 mil, o Haiku
  // escreveu que "garante margem operacional adequada". São 32% a 53% da
  // receita, contra uma régua de 8-12% para barbearia. Ou seja: o modelo olhou
  // os números certos e concluiu errado — o mesmo defeito que o GPT-4o tinha.
  //
  // Aritmética de negócio não é trabalho de modelo. A régua já existe em código
  // (viabilidadeAluguel.js) e não erra; o parecer passa a RECEBER o veredito e
  // só interpretar.
  if (a.viabilidadeAluguel && !a.viabilidadeAluguel.erro) {
    const v = a.viabilidadeAluguel;
    const aluguelPedido = Number(v.aluguelPedido) || 0;
    resumo.regua_do_aluguel = `Régua do ramo: o aluguel deve ficar entre ${v.percentualSaudavel}% e ${v.percentualTeto}% do faturamento. ` +
      `Com o aluguel pedido, o negócio precisa faturar no mínimo R$ ${Number(v.faturamentoMinimo).toLocaleString('pt-BR')}/mês ` +
      `(R$ ${Number(v.faturamentoSaudavel).toLocaleString('pt-BR')} para respirar).` +
      (v.mercado ? ` O pedido está ${v.mercado.desvioPct > 0 ? v.mercado.desvioPct + '% ACIMA' : Math.abs(v.mercado.desvioPct) + '% abaixo'} do aluguel de mercado do bairro.` : '');

    // O R$/m² do imóvel em questão. Sem isto o resumo só tinha o R$/m² MEDIANO
    // do bairro, e o modelo o citava como se fosse o preço pedido: escreveu
    // "o aluguel de R$ 46/m²" num ponto que estava sendo pedido a R$ 67/m².
    resumo.aluguel_pedido = `R$ ${aluguelPedido.toLocaleString('pt-BR')}/mês` +
      (v.metragem ? ` por ${v.metragem} m² = R$ ${Math.round(aluguelPedido / v.metragem)}/m² (este é o preço PEDIDO; o do custo_comercial é a mediana do bairro)` : '');

    // Quanto caberia, calculado aqui. Sem isto o modelo fecha o parecer
    // mandando "negocie até R$ 30/m²" — um número que ele inventou.
    const faixa = String(a.ticket && a.ticket.faturamentoMensal || '')
      .match(/\d[\d.]*/g);
    if (faixa && faixa.length) {
      const topo = Math.max(...faixa.map((n) => Number(n.replace(/\./g, '')) || 0));
      if (topo >= 1000) {
        const cabe    = Math.round(topo * (v.percentualTeto / 100));
        const folgado = Math.round(topo * (v.percentualSaudavel / 100));
        resumo.aluguel_que_caberia = `Pelo TOPO do faturamento estimado (R$ ${topo.toLocaleString('pt-BR')}/mês), ` +
          `o aluguel máximo é R$ ${cabe.toLocaleString('pt-BR')}/mês (R$ ${folgado.toLocaleString('pt-BR')} para operar folgado)` +
          (v.metragem ? `, ou seja R$ ${Math.round(cabe / v.metragem)}/m².` : '.');
      }
    }

    resumo.INSTRUCAO_CRITICA = 'A régua e os valores acima já estão calculados e são a verdade. NÃO recalcule percentuais, NÃO some, NÃO divida e NÃO conclua que o aluguel "cabe" se o faturamento estimado for menor que o mínimo indicado — se não couber, diga com todas as letras. Ao sugerir um alvo de negociação, use EXATAMENTE o valor de aluguel_que_caberia; se esse campo não vier, não invente número nenhum, apenas diga que o aluguel precisa cair.';
  }
  try {
    const r = await completarLLM({ forte: false, maxTokens: 700, messages: [
        { role: 'system', content: 'Você é um consultor sênior de pontos comerciais de uma imobiliária corporativa em Anápolis-GO. Escreva pareceres objetivos, profissionais e diretos, sem enrolação. FORMATO: o parecer entra DENTRO de um relatório que já tem título e já mostra os números — não escreva cabeçalho, não repita o nome do ramo/bairro como título e não use ** (o destaque aqui é *asterisco simples*).' },
        { role: 'user', content: `Com base nestes dados de viabilidade comercial, escreva um parecer profissional (3 a 5 frases) recomendando ou não o ponto para o ramo: cite o principal motivo, relacione o potencial de faturamento com o custo do ponto comercial, sugira a melhor rua e dê uma orientação prática. Não repita os números crus, interprete-os. Dados:\n${JSON.stringify(resumo)}` }
      ] });
    return String(r || '').trim().replace(/^parecer:\s*/i, '');
  } catch (err) {
    console.warn('[Parecer IA] erro:', err.message);
    return null;
  }
}

/** Monta o relatório em texto (mesmo estilo dos laudos, com *negrito*). */
function formatarRelatorioComercial(a) {
  if (!a || a.erro) return `⚠️ ${a?.erro || 'Não foi possível analisar o ponto.'}`;
  const c = a.concorrencia.em500m, c1k = a.concorrencia.em1km;   // vazios quando vem do Histórico
  let t = `🏪 *ANÁLISE DE PONTO COMERCIAL*\n`;
  t += `━━━━━━━━━━━━━━━━━━━━━\n`;
  t += `Ramo do cliente: *${a.ramo}*\n`;
  t += `📍 ${a.bairro ? a.bairro + ', ' : ''}${a.cidade || 'Anápolis'}\n\n`;

  t += `${a.emoji} *Veredito: ${a.veredito}*  (score ${a.score}/100)\n\n`;

  t += `🥊 *Concorrência (mesmo ramo):*\n`;
  if (c) {
    t += `• Em 500m: *${c.total}${a.concorrencia.capado500 ? '+' : ''}* concorrente(s)`;
    t += c.notaMedia != null ? ` (nota média ${c.notaMedia}⭐)\n` : `\n`;
    t += `• Em 1km: *${c1k.total}${a.concorrencia.capado1k ? '+' : ''}* concorrente(s)\n`;
    if (c.top.length) {
      t += `• Principais por perto:\n`;
      c.top.forEach(x => { t += `   – ${x.nome}${x.nota ? ` (${x.nota}⭐, ${x.avaliacoes} aval.)` : ''}\n`; });
    }
  } else {
    t += `• Em 500m: *${a.concorrencia.faixa500}*${a.concorrencia.notas ? `, com notas ${a.concorrencia.notas}` : ''}\n`;
    t += `• Em 1km: *${a.concorrencia.faixa1k}*\n`;
    t += `• Nomes e notas só aparecem na análise feita na hora.\n`;
  }
  t += `\n`;

  t += `🚶 *Geradores de movimento (500m):*\n`;
  a.movimento.geradores.forEach(g => { t += `• ${g.label}: ${g.faixa || (g.qtd == null ? 'não consultado' : g.qtd + (g.capado ? '+' : ''))}\n`; });
  t += `_Fonte: Google Maps_\n\n`;

  if (a.demanda.populacao || a.demanda.pibPerCapita) {
    t += `📊 *Demanda (IBGE):*\n`;
    if (a.demanda.populacao) t += `• População do município: ${Number(a.demanda.populacao).toLocaleString('pt-BR')}\n`;
    if (a.demanda.pibPerCapita) t += `• PIB per capita: R$ ${Number(a.demanda.pibPerCapita).toLocaleString('pt-BR')}\n`;
    t += `\n`;
  }

  if (a.ticket && (a.ticket.ticketMedio || a.ticket.faturamentoMensal)) {
    t += `💵 *Potencial financeiro (estimado):*\n`;
    if (a.ticket.ticketMedio) t += `• Ticket médio: ${a.ticket.ticketMedio}\n`;
    if (a.ticket.faturamentoMensal) t += `• Faturamento mensal estimado: ${a.ticket.faturamentoMensal}\n`;
    if (a.ticket.racional) t += `• ${a.ticket.racional}\n`;
    t += `\n`;
  }

  if (a.ruas && Array.isArray(a.ruas.ruas) && a.ruas.ruas.length) {
    t += `🛣️ *Melhores ruas para o ponto:*\n`;
    a.ruas.ruas.slice(0, 3).forEach(r => { t += `• *${r.nome}*${r.motivo ? ` — ${r.motivo}` : ''}\n`; });
    t += `\n`;
  }

  if (a.precoComercial && (a.precoComercial.vendaM2 || a.precoComercial.aluguelM2)) {
    t += `🏢 *Custo do ponto comercial (${a.bairro}):*\n`;
    if (a.precoComercial.vendaM2) t += `• Compra: R$ ${Number(a.precoComercial.vendaM2).toLocaleString('pt-BR')}/m²\n`;
    if (a.precoComercial.aluguelM2) t += `• Aluguel: R$ ${Number(a.precoComercial.aluguelM2).toLocaleString('pt-BR')}/m²·mês\n`;
    t += `\n`;
  }

  t += `🔎 *Por que essa nota:*\n`;
  a.motivos.forEach(m => { t += `• ${m}\n`; });
  t += `\n`;

  if (a.parecer) {
    t += `💬 *Parecer Bens:*\n${a.parecer}\n\n`;
  }

  try { const { fontesComercial, textoFontes } = require('./fontes'); t += textoFontes(fontesComercial(a)); } catch {}
  t += `_Estudo indicativo, para apoio à decisão · Bens Imóveis Corporativos._`;
  return t;
}

const { getBaseVenda } = require('./baseAnapolis');

const BAIRROS_COORDS = {
  'Jundiaí': [-16.33371, -48.93792],
  'Anápolis City': [-16.32657, -48.92784],
  'Cidade Jardim': [-16.31494, -48.94422],
  'Bairro JK': [-16.34701, -48.93627],
  'Jardim Europa': [-16.337, -48.92658],
  'Maracanã': [-16.31313, -48.95682],
  'Vila Jaiara': [-16.28508, -48.97136],
  'Vila Santa Isabel': [-16.306, -48.94674],
  'Parque Brasília': [-16.32451, -48.91399],
  'Vila Góis': [-16.33994, -48.95934],
  'Centro': [-16.32865, -48.95343],
  'Jardim Alexandrina': [-16.29764, -48.96186],
  'Vila Brasil': [-16.32726, -48.96879],
  'Recanto do Sol': [-16.28281, -48.9291],
};

/** Coordenadas de um bairro conhecido (fallback quando o geocoding falha). */
function coordsBairro(nome) {
  const n = (nome || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').trim();
  if (!n) return null;
  for (const [k, v] of Object.entries(BAIRROS_COORDS)) {
    const kn = k.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').trim();
    if (kn === n || kn.includes(n) || n.includes(kn)) return { lat: v[0], lng: v[1] };
  }
  return null;
}

/**
 * "Melhor bairro" comparava 14 bairros com 84 chamadas por pergunta: não cabe
 * na trava (28 por dia). Fica fora até existir uma versão que caiba.
 */
async function melhorBairro() {
  return { erro: 'A comparação de bairros está fora por enquanto: cada pergunta gastaria três dias do limite grátis do Google. Use *Ponto comercial* para comparar endereço por endereço.' };
}

module.exports = { analisarPontoComercial, formatarRelatorioComercial, paraGuardar, faixaConcorrentes, faixaMovimento, melhorBairro, extrairRamo, coordsBairro, medirEntorno, movimentoEmVolta, GERADORES };
