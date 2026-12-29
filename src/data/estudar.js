const { calcular, lerImovel } = require('./amostragem');
const { lerVisita, opcoesDaVisita } = require('./pontoBom');
const { montarEstudo, paraGuardar, faixasDoMapa, mapaDasFaixas, MAX_BAIRROS } = require('./estudo');

/**
 * O caminho de um pedido até o resultado, para os dois serviços. A tela da equipe, o Histórico,
 * o PDF e a área do cliente passam por aqui: o mesmo imóvel dá o mesmo número em todos.
 *
 *   procurar(imovel)   busca anúncios uma vez, guarda a busca e devolve o que gastou
 *   refazer(corpo)     refaz a conta do estudo a partir dos anúncios. Não busca e não gasta
 */
const TIPO = {
  casa: { nome: 'Casa', um: 'uma casa', varios: 'casas', uso: 'casa', area: 150, de: 'construído' }, apartamento: { nome: 'Apartamento', um: 'um apartamento', varios: 'apartamentos', uso: 'apartamento', area: 75, de: 'privativo' },
  terreno: { nome: 'Lote', um: 'um lote', varios: 'lotes', area: 360, de: 'de terreno' }, comercial: { nome: 'Loja', um: 'uma loja', varios: 'lojas', uso: 'loja', area: 200, de: 'construído' },
  galpao: { nome: 'Galpão', um: 'um galpão', varios: 'galpões', uso: 'galpao', area: 500, de: 'construído' },
  sala: { nome: 'Sala', um: 'uma sala', varios: 'salas', uso: 'sala', area: 40, de: 'da sala' },   // só aluguel: não há conta de venda
};
const SALA_SO_ALUGUEL = 'Para sala, ainda só temos preço de aluguel.';
const ehSala = (im) => !!im && (im.tipo === 'sala' || ((im.partes || []).length > 0 && im.partes.every((p) => p && p.uso === 'sala')));
const MORAR = ['casa', 'apartamento'], MAX_VISITA = 12;
const numero = (v) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : 0; };
const frase = (v, max) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);

/** O imóvel no formato da amostragem, igual ao que servicos.js monta na tela. */
function imovelDe({ tipo, bairro, area, terreno, acabamento, finalidade, predio }) {
  const t = TIPO[tipo];
  return { cidade: 'Anápolis', bairro, tipo, finalidade, area: tipo === 'terreno' ? area : tipo === 'apartamento' || finalidade === 'aluguel' ? 0 : terreno || 0, frentes: [], endereco: '',
    partes: t.uso ? [{ nome: '', uso: t.uso, area }] : [], ...(MORAR.includes(tipo) ? { acabamento: ['simples', 'medio', 'alto'].includes(acabamento) ? acabamento : 'medio' } : {}), ...(tipo === 'apartamento' && frase(predio, 80) ? { predio: frase(predio, 80) } : {}) };
}

/** Uma busca. O que o app leu nos últimos 30 dias volta sem gasto. */
async function procurar(imovel) {
  const im = lerImovel(imovel), r = await require('./buscaAmostras').buscarAmostras(im, { bruto: imovel, forcar: false });
  if (r.amostras.length) await require('./database').salvarBuscaAmostras({ imovel: { ...imovel, bairro: im.bairro, cidade: im.cidade }, area: im.partes.reduce((t, p) => t + p.area, 0) || im.area, amostras: r.amostras, fontes: r.fontes, custoUSD: r.gasto && r.gasto.usd });
  const d = r.desconto;
  return { imovel: d ? { ...imovel, descontoOferta: d.pct, descontoMotivo: d.motivo } : imovel, amostras: r.amostras, usd: (r.gasto && r.gasto.usd) || 0 };
}

/** A taxa Selic de hoje, só para comparar. Sem resposta, o estudo sai sem a comparação. */
async function selicDeHoje() {
  try { const t = await require('./decisao').getTaxas(); return t.fallback ? 0 : t.selic; } catch { return 0; }
}

const NUMEROS = ['pedido', 'aluguelPedido', 'pagou', 'proposta', 'aluguelHoje', 'orcamento', 'renda', 'entrada', 'taxa', 'prazo', 'condominio', 'iptu', 'faturamento', 'ticket', 'corretagem', 'administracao', 'vago'];
/** Só o que a conta usa, no tamanho certo. O que vem da tela ou de um cliente nunca entra cru. */
function limpar(b = {}) {
  const lado = (x) => (x && x.imovel && Array.isArray(x.amostras) ? { imovel: x.imovel, amostras: x.amostras } : null), d = b.dados || {}, f = b.faixas || {};
  const visita = ((b.visita && Array.isArray(b.visita.lista) && b.visita.lista) || []).map((x) => ({ nome: frase(x && x.nome, 80), distancia: Math.min(5000, Math.round(numero(x && x.distancia))), obs: frase(x && x.obs, 120) })).filter((x) => x.nome).slice(0, MAX_VISITA), visto = lerVisita(b.visita || {});
  return {
    objetivo: b.objetivo, lado: b.lado === 'inquilino' ? 'inquilino' : 'dono', pessoa: b.pessoa === 'pj' ? 'pj' : 'pf', endereco: frase(b.endereco, 120),
    dados: { ...Object.fromEntries(NUMEROS.filter((k) => numero(d[k])).map((k) => [k, numero(d[k])])), ...(frase(d.ramo, 60) ? { ramo: frase(d.ramo, 60) } : {}) },
    venda: lado(b.venda), aluguel: lado(b.aluguel), bairros: (Array.isArray(b.bairros) ? b.bairros : []).map(lado).filter((x) => x && frase(x.imovel.bairro, 80)).slice(0, MAX_BAIRROS),
    visita: visita.length || Object.keys(visto).length ? { ...visto, lista: visita, fonte: 'Visita da equipe' } : null,
    faixas: mapaDasFaixas(f) ? { em500m: f.em500m, em1km: f.em1km || null, ...(mapaDasFaixas(f).movimento ? { movimento: f.movimento } : {}) } : null,
  };
}
/** A contagem do Google que está na tela. Só passa por aqui para voltar à mesma tela: não é guardada. */
function lerMapa(m) {
  const lado = (x) => (x && Number.isFinite(x.total) && x.total >= 0 ? { total: Math.min(99, Math.round(x.total)), top: (Array.isArray(x.top) ? x.top : []).slice(0, 5).map((c) => ({ nome: frase(c && c.nome, 80), nota: numero(c && c.nota) })) } : null);
  return m && lado(m.em500m) ? { em500m: lado(m.em500m), em1km: lado(m.em1km), capado500: !!m.capado500, capado1k: !!m.capado1k, movimento: ['forte', 'medio', 'fraco'].includes(m.movimento) ? m.movimento : null } : null;
}

/**
 * @returns { erro } | { corpo, estudo, resultados, imovel, titulo }
 *   corpo    o que guardar para abrir de novo; nele o Google é só faixa
 *   opcoes   o que perguntar na visita, para este ramo
 *   estudo   com os nomes do Google, se vieram: é para a tela
 */
async function refazer(bruto, { selic = null } = {}) {
  const corpo = limpar(bruto), mapa = lerMapa(bruto && bruto.mapa);
  if (mapa) corpo.faixas = faixasDoMapa(mapa);
  // Sem conta de venda, a sala à venda sairia com preço de loja.
  if (ehSala((corpo.aluguel || corpo.venda || {}).imovel)) {
    if (['comprar', 'vender'].includes(corpo.objetivo)) return { erro: SALA_SO_ALUGUEL };
    corpo.venda = null;
  }
  const conta = (x, finalidade) => { if (!x) return null; const r = calcular({ ...x.imovel, finalidade }, x.amostras); return r.erro ? null : r; };
  const venda = conta(corpo.venda, 'venda'), aluguel = conta(corpo.aluguel, 'aluguel'), bairros = corpo.bairros.map((x) => ({ bairro: frase(x.imovel.bairro, 80), aluguel: conta(x, 'aluguel') }));
  const estudo = montarEstudo({ ...corpo, venda, aluguel, bairros, mapa: mapa || mapaDasFaixas(corpo.faixas), dados: { ...corpo.dados, selic: selic == null ? await selicDeHoje() : selic } });
  if (estudo.erro) return { erro: estudo.erro };
  const base = (corpo.venda || corpo.aluguel || corpo.bairros[0] || {}).imovel || {}, tipo = base.tipo in TIPO ? base.tipo : 'casa', area = tipo === 'terreno' ? numero(base.area) : (base.partes || []).reduce((t, p) => t + numero(p.area), 0);
  const nomes = corpo.bairros.length ? corpo.bairros.map((x) => frase(x.imovel.bairro, 80)) : [frase(base.bairro, 80)];
  return { corpo, estudo, opcoes: ['locar', 'ponto'].includes(estudo.objetivo) ? opcoesDaVisita(corpo.dados.ramo, (corpo.aluguel || corpo.venda)?.imovel.partes?.[0]?.uso) : null, resultados: corpo.bairros.length ? bairros.map((x) => x.aluguel) : [venda, aluguel], imovel: { tipo, area, bairros: nomes, cidade: base.cidade || 'Anápolis', endereco: corpo.endereco || frase(base.endereco || base.predio, 120) },
    titulo: `${estudo.titulo || 'Estudo'}: ${TIPO[tipo].nome.toLowerCase()} de ${Math.round(area).toLocaleString('pt-BR')} m²` };
}

/** A linha do Histórico da equipe. */
const paraHistorico = (r) => ({ kind: 'estudo', titulo: r.titulo, tipo: r.imovel.tipo, finalidade: r.estudo.objetivo, cidade: r.imovel.cidade, bairro: r.imovel.bairros.join(', ').slice(0, 200), endereco: r.imovel.endereco || null,
  valor: r.estudo.resposta ? r.estudo.resposta.valor : 0, dados: r.corpo, resultado: paraGuardar(r.estudo) });

module.exports = { TIPO, MORAR, SALA_SO_ALUGUEL, imovelDe, procurar, limpar, refazer, paraHistorico, numero, frase };
