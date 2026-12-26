/**
 * AMOSTRAGEM — preço de área grande e de imóvel comercial, com a conta à vista.
 *
 * O motor comum (precificador.js) tira a mediana do bairro e corta um percentual
 * fixo pelo tamanho. Para uma área de milhares de m² isso esconde justamente o
 * que decide o preço: quais amostras entraram, quanto cada uma foi ajustada e se
 * há amostra suficiente para falar em número.
 *
 * Aqui nada acontece sem aparecer: cada amostra sai com seus ajustes um a um,
 * quem ficou de fora sai com o motivo, e quando a amostra não sustenta um preço
 * a resposta é "não dá para cravar", com o que falta para dar.
 *
 * Os limites vêm do tratamento por fatores da NBR 14653-2, conferidos no Manual
 * de Avaliação de Imóveis da União (SPU, 2018):
 *   - mínimo de dados: 3 (grau I), 5 (grau II), 12 (grau III)
 *   - ajuste total de cada amostra: 0,50 a 2,00 (grau II); com menos de cinco
 *     dados, 0,80 a 1,25
 *   - amplitude do intervalo de confiança de 80%: até 30%, 40% e 50%
 *   - campo de arbítrio: 15%
 * Isto usa os critérios da norma como régua; não é laudo nem tem classificação.
 *
 * Módulo puro: não acessa rede nem banco. Quem busca é buscaAmostras.js.
 */

const { pgvVenal } = require('./baseAnapolis');
const { valorDaRua } = require('./pgvRuasCentro');

const MIN_AMOSTRAS = 3;
const MIN_PARA_PRECO = 5;
const MIN_PARA_ALTA = 12;
const AJUSTE_TOTAL = [0.50, 2.00];
const AJUSTE_POUCOS_DADOS = [0.80, 1.25];
const AMPLITUDE = { alta: 0.30, media: 0.40, faixa: 0.50 };
const DESCONTO_OFERTA = 0.10;      // anúncio é preço pedido; fator de oferta usual 0,90
const TAMANHO_PARECIDO = 1 / 4;    // de 1/4 a 4x a área: fala de porte parecido
const TAMANHO_MINIMO = 1 / 30;     // abaixo disso (ou acima de 30x) é outro mercado
const MESES_MAX = { pedido: 13, fechado: 24 };   // preço pedido envelhece mais rápido
const ARBITRIO = 0.15;
const CORTE_MEDIA = 0.30;
const LOCAL = [0.5, 2];            // ruas com mais do dobro de diferença não se comparam

// O que é julgamento e não medida. Tudo aparece na tela e pode ser trocado.
const PADRAO = {
  frentes: 10,        // % a mais com duas frentes ou mais, em área comercial (IBAPE/SP)
  restaConstrucao: 30,  // % do custo novo que a construção usada ainda vale
  vacancia: 15,       // % do ano sem inquilino
  negociacao: 10,     // % entre o aluguel que se pede e o que se fecha
  taxa: 9,            // % ao ano de renda que o comprador espera
};
// CUB de Goiás, setembro de 2026 (Sinduscon-GO): CSL-8 normal e galpão industrial.
const CUSTO_NOVO = { lojas: 2219.73, galpoes: 1259.12 };

// t de Student para 80% de confiança (bicaudal), por graus de liberdade.
const T80 = [null, 3.078, 1.886, 1.638, 1.533, 1.476, 1.440, 1.415, 1.397, 1.383, 1.372, 1.363, 1.356, 1.350, 1.345, 1.341];
const t80 = (gl) => T80[gl] || 1.30;

const media = (v) => v.reduce((a, b) => a + b, 0) / v.length;
const n0 = (v) => Math.round(v).toLocaleString('pt-BR');
const num = (v) => { const x = Number(v); return Number.isFinite(x) && x > 0 ? x : 0; };
const limitar = (v, a, b) => Math.max(a, Math.min(b, v));

function normBairro(b) {
  const s = String(b || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9 ]/g, ' ').replace(/\b(bairro|setor)\b/g, '').replace(/\s+/g, ' ').trim();
  return s === 'central' ? 'centro' : s;
}
// "Setor Central" é o nome do Centro nos anúncios; a planta da Prefeitura diz "Centro".
const centro = (b) => (normBairro(b) === 'centro' ? 'Centro' : b);
const normCidade = (c) => normBairro(c || 'Anápolis');

/**
 * Fator de área de Abunahman: quanto maior a área, menor o preço por m².
 * (área da amostra ÷ área do imóvel) elevado a 1/4 quando a diferença é de até
 * 30%, e a 1/8 acima disso. Substitui o corte fixo: um lote de 360 m² e um de
 * 3.000 m² não podem levar o mesmo desconto para falar de uma área de 4.900 m².
 */
function fatorArea(areaAmostra, areaImovel) {
  const r = num(areaAmostra) / num(areaImovel);
  if (!Number.isFinite(r) || r <= 0) return 1;
  return Math.pow(r, Math.abs(r - 1) <= 0.30 ? 1 / 4 : 1 / 8);
}

function mesesDesde(data, hoje) {
  const d = data ? new Date(data) : null;
  if (!d || Number.isNaN(d.getTime())) return null;
  return (hoje - d) / (30.44 * 24 * 60 * 60 * 1000);
}

/** Valores do formulário/JSON viram um objeto de tipos conhecidos. */
function limparAmostra(a, i, imovel) {
  a = a && typeof a === 'object' ? a : {};
  const url = String(a.url || '').trim();
  return {
    id: String(a.id || `a${i + 1}`).slice(0, 40),
    origem: ['manual', 'busca', 'portal', 'fechamento'].includes(a.origem) ? a.origem : 'manual',
    fonte: String(a.fonte || '').trim().slice(0, 80) || 'fonte não informada',
    url: /^https?:\/\//i.test(url) ? url.slice(0, 500) : null,
    data: a.data ? String(a.data).slice(0, 10) : null,
    titulo: String(a.titulo || '').trim().slice(0, 160),
    endereco: String(a.endereco || '').trim().slice(0, 160),
    bairro: String(a.bairro || '').trim().slice(0, 80) || (a.origem === 'busca' ? '' : imovel.bairro),
    cidade: String(a.cidade || '').trim().slice(0, 80) || imovel.cidade,
    area: num(a.area),
    preco: num(a.preco),
    natureza: a.natureza === 'fechado' ? 'fechado' : 'pedido',
    pgv: num(a.pgv),
    condominio: a.condominio === true,
    temConstrucao: a.temConstrucao === true || num(a.valorConstrucao) > 0,
    valorConstrucao: num(a.valorConstrucao),
    semProva: a.semProva === true, paginaLida: a.paginaLida === true, paginaLista: a.paginaLista === true,
    confirmada: a.confirmada === true,
    ignorar: a.ignorar === true,
  };
}

/**
 * O mesmo imóvel em dois portais raramente sai com a área idêntica (4.300 e
 * 4.316 m²). Mesmo preço, área a menos de 2% e rua que não contradiz: é o mesmo.
 */
function mesmoImovel(a, b) {
  if (Math.round(a.preco) !== Math.round(b.preco) || Math.abs(a.area / b.area - 1) > 0.02 || normBairro(a.bairro) !== normBairro(b.bairro)) return false;
  const rua = (x) => semAcento(x.endereco).split(/[,\d]/)[0].replace(/^(rua|r\.?|avenida|av\.?|pra[cç]a)\s+/, '').trim();
  return !rua(a) || !rua(b) || rua(a) === rua(b);
}

/** Preço de enfeite ("R$ 9.999") ou aluguel no lugar do preço de venda. */
function precoSimbolico(a, imovel) {
  const m2 = a.preco / a.area, pgv = imovel.pgv && imovel.pgv.valor;
  return a.preco < 15000 || m2 < (imovel.base === 'construida' ? 100 : pgv ? pgv * 0.02 : 10);
}

/** Motivo para a amostra nem entrar na conta, ou null. */
function motivoFora(a, imovel, vistos, hoje, comObra = []) {
  if (a.ignorar) return 'Você tirou esta amostra.';
  if (!a.preco || !a.area) return 'Falta o preço ou a área.';
  if (a.natureza === 'pedido' && !a.confirmada && precoSimbolico(a, imovel)) return `Preço que não é de venda: R$ ${n0(a.preco)} por ${n0(a.area)} m². Costuma ser aluguel ou valor de enfeite.`;
  if (a.valorConstrucao >= a.preco) return 'O valor da construção é maior que o preço todo.';
  if (normCidade(a.cidade) !== normCidade(imovel.cidade)) return `Fica em outra cidade (${a.cidade}).`;
  const vizinha = CIDADES_VIZINHAS.find((c) => normCidade(c) !== normCidade(imovel.cidade)
    && new RegExp(`(?:\\bem |^)${semAcento(c)}\\b|\\b${semAcento(c)} ?[-/,] ?go\\b`).test(semAcento(a.titulo)));
  if (vizinha && !a.confirmada) return `O anúncio fala em ${vizinha}, não em ${imovel.cidade}.`;
  if ((a.condominio || /(\b(em|no) condom[ií]nio|condom[ií]nio (fechado|residencial|horizontal|mans[õo]es)|mans[õo]es do lago)/i.test(a.titulo))
    && !/condom/i.test(imovel.bairro) && !a.confirmada) return 'Fica em condomínio fechado: é outro mercado.';
  if (/leil[ãa]o|[áa]gio|venda direta online/i.test(a.titulo) && !a.confirmada) return 'É leilão ou ágio: o preço não é o de uma venda comum.';
  if (a.semProva && !a.confirmada) return a.paginaLida ? 'O preço ou a área não aparece escrito na página. Confira no link para usar.' : 'Achada na pesquisa sem link para conferir. Confirme se ela existe para usar.';
  const chaves = [a.url && !a.paginaLista && `u|${a.url}`, `v|${Math.round(a.area)}|${Math.round(a.preco)}`].filter(Boolean);
  if (chaves.some((k) => vistos.has(k))) return 'Repetida: mesmo anúncio, ou mesma área e mesmo preço de outra amostra.';
  if (!a.confirmada && [...vistos].some((k) => typeof k === 'object' && mesmoImovel(k, a))) return 'Repetida: mesmo preço e quase a mesma área de outra amostra.';
  if (!a.temConstrucao && !a.confirmada && comObra.some((b) => b.area === a.area && normBairro(b.bairro) === normBairro(a.bairro) && Math.abs(b.preco / a.preco - 1) < 0.15)) {
    return 'Outro anúncio com a mesma área diz que há construção. Confira se é o mesmo imóvel.';
  }
  chaves.forEach((k) => vistos.add(k));
  vistos.add(a);
  const m = mesesDesde(a.data, hoje);
  if (m !== null && m > MESES_MAX[a.natureza]) return `Antiga demais: tem ${Math.round(m)} meses.`;
  const r = a.area / imovel.area;
  if (r < TAMANHO_MINIMO) return `Pequena demais: ${n0(a.area)} m² são ${Math.max(1, Math.round(r * 100))}% da sua área.`;
  if (r > 1 / TAMANHO_MINIMO) return `Grande demais: ${n0(a.area)} m² são ${Math.round(r)} vezes a sua área.`;
  return null;
}

/** Valor da rua na planta da Prefeitura: digitado, achado pelo nome, ou nenhum. */
function pgvDaRua(endereco, bairro, digitado, imovel) {
  if (digitado) return { valor: digitado, origem: 'que você informou' };
  if (normCidade(imovel.cidade) !== 'anapolis' || normBairro(bairro) !== 'centro') return null;
  const r = valorDaRua(endereco);
  return r && { valor: r.valor, origem: `na planta da Prefeitura${r.varia ? `, que varia ${r.varia}` : ''}` };
}

const pct = (f) => Math.round((f - 1) * 1000) / 10;

/**
 * Aplica os ajustes um a um e guarda cada passo com o motivo.
 * `comPredio`: compara terreno e construções juntos, sem separar nem descontar.
 */
function ajustar(a, imovel, comPredio = false) {
  const passos = [];
  const bruto = a.preco / a.area;
  let v = bruto;
  const passo = (nome, fator, motivo) => {
    const antes = v;
    v *= fator;
    passos.push({ nome, fator: Math.round(fator * 1000) / 1000, pct: pct(fator), de: Math.round(antes), para: Math.round(v), motivo });
  };

  if (a.natureza === 'fechado') passo('Pedido ou fechado', 1, 'Preço fechado: entra como foi pago.');
  else passo('Pedido ou fechado', 1 - imovel.descontoOferta, `É preço pedido, e o negócio costuma fechar abaixo. ${imovel.descontoMotivo}`);

  // Tirar a construção não é fator de homogeneização: só isola o terreno.
  let semConstrucao = 1;
  if (imovel.base === 'terreno' && a.temConstrucao && !comPredio) {
    if (!a.valorConstrucao) return { fora: 'Tem construção, e o valor dela não foi separado do terreno.' };
    const antes = v * a.area;
    if (a.valorConstrucao >= antes) return { fora: 'O valor da construção é maior que o preço todo.' };
    semConstrucao = (antes - a.valorConstrucao) / antes;
    passo('Construção', semConstrucao, `Tira R$ ${n0(a.valorConstrucao)} da construção para sobrar só o terreno.`);
  }

  passo('Tamanho', fatorArea(a.area, imovel.area),
    `${n0(a.area)} m² contra ${n0(imovel.area)} m²: área maior vale menos por m².`);

  // Localização: rua contra rua; sem a rua, a referência do bairro, e fica avisado.
  const mesmoBairro = normBairro(a.bairro) === normBairro(imovel.bairro);
  const rua = imovel.base === 'terreno' || comPredio ? pgvDaRua(a.endereco, a.bairro, a.pgv, imovel) : null;
  let ruaIncerta = false;
  if (!rua && mesmoBairro && !imovel.pgv.porRua) {
    passo('Localização', 1, 'Mesmo bairro.');
  } else {
    const emAnapolis = normCidade(imovel.cidade) === 'anapolis';
    const deLa = rua ? rua.valor : mesmoBairro && imovel.pgvSemRua ? imovel.pgvSemRua : emAnapolis ? pgvVenal(centro(a.bairro)) : null;
    const daqui = imovel.pgv.valor;
    if (!a.bairro || !(deLa > 0) || !(daqui > 0)) {
      return { fora: a.bairro ? `Fica em outro bairro (${a.bairro}), sem base oficial para comparar os dois.` : 'Não diz o bairro.' };
    }
    const f = daqui / deLa;
    if (f < LOCAL[0] || f > LOCAL[1]) return { fora: `Local muito diferente: lá o m² é R$ ${n0(deLa)} na planta da Prefeitura, aqui é R$ ${n0(daqui)}.` };
    ruaIncerta = !rua && imovel.pgv.porRua;
    passo('Localização', f, rua
      ? `A rua dela vale R$ ${n0(deLa)} por m² (${rua.origem}); o seu imóvel, R$ ${n0(daqui)}.`
      : ruaIncerta
        ? `O anúncio não diz a rua. Usei R$ ${n0(deLa)} por m², ${mesmoBairro && imovel.pgvSemRua ? 'o valor que você definiu' : 'a mediana do bairro na planta da Prefeitura'}, contra R$ ${n0(daqui)} do seu imóvel.`
        : `${a.bairro} contra ${imovel.bairro}, pela planta da Prefeitura (R$ ${n0(deLa)} e R$ ${n0(daqui)} por m²).`);
  }

  const total = v / (bruto * semConstrucao);
  if (total < AJUSTE_TOTAL[0] || total > AJUSTE_TOTAL[1]) {
    return { fora: `Diferente demais: precisaria de ${pct(total) > 0 ? '+' : ''}${n0(pct(total))}% de ajuste para servir de comparação.` };
  }
  const r = a.area / imovel.area;
  return {
    m2Bruto: Math.round(bruto), m2Ajustado: Math.round(v), ajusteTotal: Math.round(total * 1000) / 1000, ruaIncerta,
    parecida: r >= TAMANHO_PARECIDO && r <= 1 / TAMANHO_PARECIDO, passos,
  };
}

// Critério de Chauvenet: distância máxima da média, em desvios-padrão, para n dados.
const CHAUVENET = [0, 0, 0, 1.38, 1.54, 1.65, 1.73, 1.80, 1.86, 1.92, 1.96, 2.00, 2.04, 2.07, 2.10, 2.13, 2.15, 2.17, 2.20, 2.22, 2.24];

/**
 * Tira, uma por vez, a amostra que foge do conjunto: além do limite de Chauvenet E a
 * mais de 30% da média. Só o primeiro tiraria amostra boa de um conjunto muito parecido.
 */
function sanear(lista) {
  const dentro = [...lista], fora = [];
  while (dentro.length > MIN_AMOSTRAS) {
    const v = dentro.map((a) => a.m2Ajustado), m = media(v);
    const s = Math.sqrt(v.reduce((x, y) => x + (y - m) ** 2, 0) / (v.length - 1));
    let pior = 0;
    v.forEach((x, i) => { if (Math.abs(x - m) > Math.abs(v[pior] - m)) pior = i; });
    if (!s || Math.abs(v[pior] - m) / s <= (CHAUVENET[v.length] || 2.24 + (v.length - 20) * 0.015) || Math.abs(v[pior] / m - 1) <= CORTE_MEDIA) break;
    const [a] = dentro.splice(pior, 1);
    const outras = media(dentro.map((x) => x.m2Ajustado)), d = a.m2Ajustado / outras - 1;
    fora.push({ ...a, motivo: `Fora da curva: ${n0(Math.abs(d) * 100)}% ${d > 0 ? 'acima' : 'abaixo'} da média das outras.` });
  }
  return { dentro, fora };
}

function arredondar(v) {
  const passo = v >= 1e6 ? 1e4 : v >= 1e5 ? 1e3 : 100;
  return Math.round(v / passo) * passo;
}

const semAcento = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const CIDADES_VIZINHAS = ['Goianápolis', 'Goiânia', 'Abadiânia', 'Nerópolis', 'Silvânia', 'Leopoldo de Bulhões', 'Ouro Verde de Goiás', 'Petrolina de Goiás',
  'Pirenópolis', 'Alexânia', 'Terezópolis', 'Campo Limpo de Goiás', 'Gameleira', 'Senador Canedo', 'Aparecida de Goiânia', 'Bonfinópolis'];

/** Porcentagem digitada, ou o padrão quando o campo ficou em branco. */
const porcento = (v, padrao, min, max) => (v == null || v === '' || !Number.isFinite(Number(v)) ? padrao : limitar(Number(v), min, max));

/** Frentes do imóvel: rua, medida e valor da rua. O valor do imóvel é a média pela medida. */
function lerFrentes(b, im) {
  const lista = (Array.isArray(b.frentes) ? b.frentes : []).slice(0, 8)
    .map((f) => ({ rua: String((f && f.rua) || '').trim().slice(0, 120), medida: num(f && f.medida), digitado: num(f && f.pgv) }))
    .filter((f) => f.rua || f.digitado);
  if (!lista.length && im.endereco) lista.push({ rua: im.endereco, medida: 0, digitado: 0 });
  const frentes = lista.map((f) => {
    const r = pgvDaRua(f.rua, im.bairro, f.digitado, im);
    return { rua: f.rua, medida: f.medida, pgv: r ? r.valor : null, origem: r ? r.origem : null };
  });
  const com = frentes.filter((f) => f.pgv);
  const peso = com.every((f) => f.medida) ? (f) => f.medida : () => 1;
  const soma = com.reduce((x, f) => x + peso(f), 0);
  const doBairro = normCidade(im.cidade) === 'anapolis' ? pgvVenal(centro(im.bairro)) : null;
  return {
    frentes,
    pgv: com.length && im.base === 'terreno'
      ? { valor: com.reduce((x, f) => x + f.pgv * peso(f), 0) / soma, porRua: true }
      : { valor: doBairro, porRua: false },
  };
}

function lerImovel(b = {}) {
  const base = b.base === 'construida' ? 'construida' : 'terreno';
  const informado = b.descontoOferta != null && b.descontoOferta !== '';
  // 0 a 20%: a faixa que o manual da SPU aceita para esse fator.
  const descontoOferta = informado ? limitar(Number(b.descontoOferta) || 0, 0, 20) / 100 : DESCONTO_OFERTA;
  const im = {
    cidade: String(b.cidade || '').trim() || 'Anápolis',
    bairro: String(b.bairro || '').trim(),
    endereco: String(b.endereco || '').trim(),
    area: num(b.area), base, descontoOferta,
    descontoMotivo: String(b.descontoMotivo || '').slice(0, 160)
      || (informado ? 'Desconto que você definiu.' : 'Usa 10%, o desconto de praxe em avaliação.'),
    pgvSemRua: num(b.pgvSemRua),
    comConstrucoes: base === 'terreno' && b.comConstrucoes === true,
  };
  Object.assign(im, lerFrentes(b, im));
  // Frentes, desnível, formato: o que só quem conhece o imóvel sabe. O que você digita vence.
  const variasFrentes = base === 'terreno' && im.frentes.length > 1;
  const digitou = b.ajusteImovel != null && b.ajusteImovel !== '' && Number.isFinite(Number(b.ajusteImovel));
  im.ajusteImovel = digitou ? limitar(Number(b.ajusteImovel), -ARBITRIO * 100, ARBITRIO * 100) : variasFrentes ? PADRAO.frentes : 0;
  im.ajusteMotivo = String(b.ajusteMotivo || '').trim().slice(0, 120) || (!digitou && variasFrentes ? `${im.frentes.length} frentes em área comercial` : '');
  im.construcoes = {
    valor: num(b.valorConstrucoes), lojas: num(b.areaLojas), galpoes: num(b.areaGalpoes),
    resta: porcento(b.restaConstrucao, PADRAO.restaConstrucao, 5, 100),
  };
  im.renda = {
    aluguel: num(b.aluguel), estimado: b.aluguelEstimado === true,
    vacancia: porcento(b.vacancia, PADRAO.vacancia, 0, 60), taxa: porcento(b.taxa, PADRAO.taxa, 3, 20),
  };
  return im;
}

/**
 * Terreno com prédio em cima: três contas independentes, lado a lado. A faixa vai da
 * menor à maior, e o preço sugerido é a média. Uma conta sozinha não vira preço.
 *   custo:    terreno das amostras + custo de refazer a construção × o que ainda resta
 *   renda:    aluguel de um ano, já sem a vacância, dividido pela taxa esperada
 *   ofertas:  imóveis à venda que já têm construção, por m² de terreno
 */
function valorarConjunto(im, terreno, lista, hoje) {
  const contas = [], falta = [], milhar = (v) => `R$ ${n0(v)}`;
  const c = im.construcoes, novo = c.lojas * CUSTO_NOVO.lojas + c.galpoes * CUSTO_NOVO.galpoes;
  const predio = c.valor || novo * (c.resta / 100);
  if (terreno && predio) {
    contas.push({ id: 'custo', nome: 'Terreno mais construções', valor: arredondar(terreno + predio),
      como: `${milhar(terreno)} de terreno mais ${milhar(predio)} de construção${c.valor ? ', valor que você informou' : `: ${n0(c.resta)}% dos ${milhar(novo)} que custaria refazer (CUB de Goiás)`}.` });
  } else falta.push(predio ? 'amostras que bastem para o terreno' : 'a área construída');

  const r = im.renda;
  if (r.aluguel) {
    const liquido = r.aluguel * (r.estimado ? 1 - PADRAO.negociacao / 100 : 1) * (1 - r.vacancia / 100);
    contas.push({ id: 'renda', nome: 'Aluguel', valor: arredondar((liquido * 12) / (r.taxa / 100)),
      como: `${milhar(r.aluguel)} por mês${r.estimado ? `, menos ${PADRAO.negociacao}% de negociação` : ''}, menos ${n0(r.vacancia)}% de tempo vago, a ${String(r.taxa).replace('.', ',')}% ao ano.` });
  } else falta.push('o aluguel por mês');

  const vistos = new Set();
  const prontas = lista.filter((a) => a.temConstrucao && !motivoFora(a, im, vistos, hoje)).map((a) => ({ ...a, ...ajustar(a, im, true) })).filter((a) => !a.fora);
  if (prontas.length) {
    const m2 = media(prontas.map((a) => a.m2Ajustado));
    contas.push({ id: 'ofertas', nome: 'Imóveis à venda já construídos', valor: arredondar(m2 * im.area), ids: prontas.map((a) => a.id),
      como: `${prontas.length === 1 ? '1 anúncio' : `${prontas.length} anúncios`} com construção, média de ${milhar(m2)} por m² de terreno depois dos ajustes.` });
  } else falta.push('anúncios de terreno já construído');

  const v = contas.map((x) => x.valor);
  return {
    contas, falta: contas.length < 3 ? falta : [],
    valor: contas.length > 1 ? { minimo: Math.min(...v), sugerido: arredondar(media(v)), maximo: Math.max(...v) } : null,
  };
}

/**
 * @param imovel  { cidade, bairro, area, base: 'terreno'|'construida', frentes: [{ rua, medida, pgv }],
 *                  descontoOferta (%), ajusteImovel (%), ajusteMotivo, pgvSemRua,
 *                  comConstrucoes, valorConstrucoes ou areaLojas + areaGalpoes + restaConstrucao (%),
 *                  aluguel, aluguelEstimado, vacancia (%), taxa (%) }
 * @param amostras lista de { fonte, url, data, endereco, bairro, area, preco, pgv,
 *                  natureza: 'pedido'|'fechado', temConstrucao, valorConstrucao, ... }
 * @returns { situacao: 'preco'|'faixa'|'insuficiente', confianca, m2, valor, usadas, fora, ... }
 */
function calcular(imovelBruto, amostrasBrutas, hoje = new Date()) {
  const imovel = lerImovel(imovelBruto);
  if (!imovel.bairro || !imovel.area) return { erro: 'Informe o bairro e a área.' };

  // Fechado, digitado à mão e com rua vêm antes: na repetição, fica o dado melhor.
  const peso = (a) => (a.natureza === 'fechado' ? 0 : a.origem === 'manual' ? 1 : a.endereco ? 2 : 3);
  const lista = (Array.isArray(amostrasBrutas) ? amostrasBrutas : []).slice(0, 80)
    .map((a, i) => limparAmostra(a, i, imovel)).sort((a, b) => peso(a) - peso(b));

  const vistos = new Set(), candidatas = [], fora = [], comObra = lista.filter((a) => a.temConstrucao);
  for (const a of lista) {
    const motivo = motivoFora(a, imovel, vistos, hoje, comObra);
    const r = motivo ? { fora: motivo } : ajustar(a, imovel);
    if (r.fora) fora.push({ ...a, m2Bruto: a.area ? Math.round(a.preco / a.area) : 0, motivo: r.fora });
    else candidatas.push({ ...a, ...r });
  }
  const s = sanear(candidatas);
  const usadas = s.dentro.sort((a, b) => a.m2Ajustado - b.m2Ajustado);
  fora.unshift(...s.fora);

  const n = usadas.length;
  const v = usadas.map((a) => a.m2Ajustado);
  const meio = n ? media(v) : 0;
  const desvio = n > 1 ? Math.sqrt(v.reduce((x, y) => x + (y - meio) ** 2, 0) / (n - 1)) : 0;
  const metade = n > 1 && meio ? (t80(n - 1) * desvio) / Math.sqrt(n) / meio : 1;
  const amplitude = metade * 2;
  const parecidas = usadas.filter((a) => a.parecida).length;
  const fechadas = usadas.filter((a) => a.natureza === 'fechado').length;
  const muitoAjuste = usadas.filter((a) => a.ajusteTotal < AJUSTE_POUCOS_DADOS[0] || a.ajusteTotal > AJUSTE_POUCOS_DADOS[1]).length;
  const descartou = s.fora.length > candidatas.length / 3;

  // Cada trava que segurou o resultado vira uma frase do que falta.
  const falta = [];
  let situacao = 'preco';
  const rebaixar = (para, texto) => {
    if (para === 'insuficiente' || situacao === 'preco') situacao = para;
    if (texto) falta.push(texto);
  };
  if (n < MIN_AMOSTRAS) {
    rebaixar('insuficiente', `Só ${n === 1 ? '1 amostra serve' : `${n} amostras servem`}. São precisas ao menos ${MIN_AMOSTRAS} para uma faixa e ${MIN_PARA_PRECO} para um preço.`);
  } else {
    if (n < MIN_PARA_PRECO) {
      if (muitoAjuste) rebaixar('insuficiente', `Com menos de ${MIN_PARA_PRECO} amostras elas precisam ser bem parecidas com o imóvel, e ${muitoAjuste === 1 ? '1 delas precisou' : `${muitoAjuste} delas precisaram`} de ajuste grande.`);
      rebaixar(situacao === 'insuficiente' ? situacao : 'faixa', `Faltam ${MIN_PARA_PRECO - n} amostra(s) para sugerir um preço.`);
    }
    if (amplitude > AMPLITUDE.faixa) rebaixar('insuficiente', 'Os preços das amostras estão espalhados demais para apontar um valor.');
    else if (amplitude > AMPLITUDE.media) rebaixar(situacao === 'insuficiente' ? situacao : 'faixa', 'Os preços das amostras ainda variam muito entre si.');
    if (descartou) rebaixar(situacao === 'insuficiente' ? situacao : 'faixa', `${s.fora.length} de ${candidatas.length} amostras ficaram fora da curva: o mercado está pedindo preços muito diferentes.`);
  }
  const procure = `Procure áreas de ${n0(imovel.area * TAMANHO_PARECIDO)} m² ou mais.`;
  if (!parecidas) rebaixar(situacao === 'insuficiente' ? situacao : 'faixa', `Nenhuma amostra tem porte parecido. ${procure}`);
  else if (parecidas < 2) falta.push(`Só 1 amostra tem porte parecido. ${procure}`);
  const semRua = usadas.filter((a) => a.ruaIncerta).length;
  if (semRua > n / 2) falta.push(`${semRua} de ${n} anúncios não dizem a rua. Descubra a rua e corrija na amostra: é o que mais muda a conta.`);

  // Só preço pedido nunca chega a "alta": pretensão não é negócio.
  const confianca = situacao === 'insuficiente' ? 'insuficiente'
    : situacao === 'faixa' || parecidas < 2 || semRua > n / 2 ? 'baixa'
      : n >= MIN_PARA_ALTA && amplitude <= AMPLITUDE.alta && fechadas >= 3 ? 'alta' : 'media';

  const fImovel = 1 + imovel.ajusteImovel / 100;
  const margem = Math.max(metade, situacao === 'faixa' ? ARBITRIO : 0.05);
  const total = (m2) => arredondar(m2 * imovel.area);
  const m2 = { minimo: meio * (1 - margem) * fImovel, sugerido: meio * fImovel, maximo: meio * (1 + margem) * fImovel };
  const temFaixa = situacao !== 'insuficiente', temPreco = situacao === 'preco';
  const terreno = temFaixa ? { minimo: total(m2.minimo), sugerido: temPreco ? total(m2.sugerido) : null, maximo: total(m2.maximo) } : null;
  const conjunto = imovel.comConstrucoes ? valorarConjunto(imovel, temPreco ? terreno.sugerido : 0, lista, hoje) : null;
  const respondeConjunto = !!(conjunto && conjunto.valor);

  return {
    imovel, situacao, falta,
    // Com prédio, a conta só passa de "baixa" com as três respostas e o aluguel que é pago de verdade.
    confianca: !respondeConjunto ? confianca
      : conjunto.contas.length === 3 && !imovel.renda.estimado && ['media', 'alta'].includes(confianca) ? 'media' : 'baixa',
    contagem: { recebidas: lista.length, usadas: n, fora: fora.length, parecidas, fechadas, semRua },
    amplitudePct: n > 1 ? Math.round(amplitude * 100) : null,
    observado: n ? { minimo: Math.min(...usadas.map((a) => a.m2Bruto)), maximo: Math.max(...usadas.map((a) => a.m2Bruto)) } : null,
    m2: temFaixa ? { minimo: Math.round(m2.minimo), sugerido: temPreco ? Math.round(m2.sugerido) : null, maximo: Math.round(m2.maximo) } : null,
    // `valor` é a resposta à pergunta feita: o conjunto, quando há construção e conta para ela.
    valor: respondeConjunto ? conjunto.valor : terreno,
    terreno, conjunto,
    usadas, fora,
    metodo: 'Cada amostra é ajustada ao seu imóvel e o preço sai da média das que sobram. Os mínimos de amostras e os limites de ajuste seguem a NBR 14653-2. É estudo de mercado, não laudo.',
  };
}

module.exports = { PADRAO, CUSTO_NOVO, calcular, fatorArea, normBairro, MIN_AMOSTRAS, MIN_PARA_PRECO };
