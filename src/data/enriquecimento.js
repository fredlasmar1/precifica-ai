const { completar: completarLLM, iaDisponivel } = require('../agent/llm');
const { getAncora } = require('./baseAnapolis');

/**
 * ENRIQUECIMENTO DA AVALIAÇÃO — dados extras para deixar o laudo o mais
 * completo do mercado: rentabilidade (venda × aluguel), infraestrutura
 * próxima (Google Maps), tendência do bairro e simulação de financiamento.
 */

/**
 * Rentabilidade: aluguel, yield anual e payback (anos).
 *
 * `aluguelReal` e o aluguel que o MOTOR apurou no mercado. Quando existe, manda.
 * Sem ele, cai na referencia publicada (EBM) — que e noticiario de lancamento e
 * puxa para cima. Era so essa a fonte, e o laudo saia com DOIS alugueis
 * diferentes: R$ 3.060 aqui contra R$ 2.790 no motor, para o mesmo imovel.
 */
function rentabilidade(tipo, cidade, bairro, metragem, valorVenda, aluguelReal = 0) {
  if (!valorVenda || !metragem) return null;
  let aluguelMensal = Math.round(Number(aluguelReal) || 0);
  let fonte = 'mercado (anúncios de aluguel do bairro)';
  if (!aluguelMensal) {
    const al = getAncora(tipo, 'aluguel', cidade, bairro);
    aluguelMensal = Math.round((al.m2 || 0) * metragem);
    fonte = 'estimado pela referência publicada — sem anúncio de aluguel na amostra';
  }
  if (!aluguelMensal) return null;
  const anual = aluguelMensal * 12;
  return {
    aluguelMensal,
    fonte,
    yieldAnual: +((anual / valorVenda) * 100).toFixed(2),
    paybackAnos: +(valorVenda / anual).toFixed(1),
  };
}

/** Simulação de financiamento (Tabela Price, padrão de mercado). */
function financiamento(valor, opts = {}) {
  if (!valor) return null;
  const entradaPct = opts.entradaPct || 20;
  const taxaAnual = opts.taxaAnual || 10.5;
  const prazoMeses = opts.prazoMeses || 360;
  const entrada = Math.round((valor * entradaPct) / 100);
  const financiado = valor - entrada;
  const i = taxaAnual / 100 / 12;
  const f = Math.pow(1 + i, prazoMeses);
  const parcela = Math.round((financiado * i * f) / (f - 1));
  return { entrada, entradaPct, financiado, parcela, prazoMeses, taxaAnual, rendaNecessaria: Math.round(parcela / 0.30) };
}

function distM(la1, lo1, la2, lo2) {
  const R = 6371000, rad = Math.PI / 180;
  const dLa = (la2 - la1) * rad, dLo = (lo2 - lo1) * rad;
  const a = Math.sin(dLa / 2) ** 2 + Math.cos(la1 * rad) * Math.cos(la2 * rad) * Math.sin(dLo / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

/** Infraestrutura num raio de 1,5km (OpenStreetMap, grátis). */
async function infraestruturaProxima(lat, lng) {
  if (lat == null || lng == null) return null;
  try {
    const osm = await require('./osmApi').mapearInfraestrutura(lat, lng, 1500);
    const c = osm && osm.categorias;
    if (!c) return null;
    // Num mapa COLABORATIVO ausência não é prova de inexistência: zero vira
    // null (não mapeado) e a linha some, em vez de o laudo afirmar "0 escolas".
    const linhas = [
      { categoria: 'Escolas',   qtd: c.educacao?.total || 0 },
      { categoria: 'Saúde',     qtd: c.saude?.total || 0 },
      { categoria: 'Mercados',  qtd: (c.comercio?.tipos?.supermarket || 0) + (c.comercio?.tipos?.convenience || 0) },
      { categoria: 'Farmácias', qtd: c.saude?.tipos?.pharmacy || 0 },
      { categoria: 'Bancos',    qtd: c.financeiro?.total || 0 },
    ].map(l => ({ ...l, qtd: l.qtd > 0 ? l.qtd : null, maisProximoM: null, fonte: 'OpenStreetMap' }));
    return linhas.some(l => l.qtd > 0) ? linhas : null;
  } catch (e) { console.warn('[Infra] OpenStreetMap falhou:', e.message); return null; }
}

/** Tendência do bairro (IA, 1-2 frases). */
async function tendenciaBairro(cidade, bairro, valorM2) {
  const client = iaDisponivel();
  if (!client) return null;
  try {
    const resp = await completarLLM({ forte: false, maxTokens: 250, messages: [
        { role: 'system', content: 'Você conhece o mercado imobiliário de Anápolis-GO. Responda em 1-2 frases curtas e simples, sem inventar números.' },
        { role: 'user', content: `O bairro ${bairro} em ${cidade}-GO tem valor de referência ~R$ ${Number(valorM2 || 0).toLocaleString('pt-BR')}/m². Em 1-2 frases, diga se é um bairro em valorização, estável ou de oportunidade, e por quê (perfil, localização, demanda). Sem números inventados.` },
      ] });
    return String(resp || '').trim();
  } catch (e) { console.warn('[Enriquecimento] tendência erro:', e.message); return null; }
}

/** Calcula todos os enriquecimentos (best-effort, em paralelo). */
async function enriquecer({ tipo, cidade, bairro, metragem, valorVenda, precoM2, lat, lng, aluguelReal }) {
  const [infra, tendencia] = await Promise.all([
    infraestruturaProxima(lat, lng).catch(() => null),
    tendenciaBairro(cidade, bairro, precoM2).catch(() => null),
  ]);
  return {
    rentabilidade: rentabilidade(tipo, cidade, bairro, metragem, valorVenda, aluguelReal),
    financiamento: financiamento(valorVenda),
    infraestrutura: infra,
    tendencia,
  };
}

module.exports = { rentabilidade, financiamento, infraestruturaProxima, tendenciaBairro, enriquecer };
