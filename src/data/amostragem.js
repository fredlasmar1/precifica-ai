/**
 * AMOSTRAGEM — preço de área grande e de imóvel comercial, com a conta à vista.
 *
 * O motor comum (precificador.js) tira a mediana do bairro e corta um percentual
 * fixo pelo tamanho. Para uma área de milhares de m² isso esconde justamente o
 * que decide o preço: quais amostras entraram, quanto cada uma foi ajustada e se
 * há amostra suficiente para falar em número.
 *
 * O preço do terreno vem de DUAS comparações, e é a média delas:
 *   bairro — ofertas do próprio bairro, de qualquer tamanho, ajustadas pela rua (média)
 *   porte  — áreas de metade a duas vezes o tamanho, na cidade inteira (valor do meio)
 * O bairro sabe o local e quase não tem área grande; a cidade tem a área grande e
 * não sabe o local. Uma sozinha erra para um lado; as duas se corrigem.
 *
 * Com construções, o valor é o meio entre o teto (terreno mais o que resta das
 * construções) e o piso (o que o aluguel sustenta).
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
const PORTE = { terreno: 1 / 2, construida: 1 / 4 };   // terreno: de metade a duas vezes a área; construída: de 1/4 a 4 vezes
const TAMANHO_MINIMO = 1 / 30;     // abaixo disso (ou acima de 30x) é outro mercado
const MESES_MAX = { pedido: 13, fechado: 24 };   // preço pedido envelhece mais rápido
const ARBITRIO = 0.15;
const CORTE_MEDIA = 0.30;
const LOCAL_MIN = 0.4;             // abaixo de 40% do valor da planta (ou acima de 2,5 vezes) é outro mercado
const AMPLITUDE_PORTE = 0.60;      // o valor do meio aguenta mais espalhamento que a média
const DISTANCIA = [1.5, 2];        // entre as duas comparações: avisa, e a partir de 2 vezes só dá faixa
const AREA_GRANDE = 1000;          // acima disso, mesmo preço e mesma área em ruas diferentes é o mesmo terreno

// O que é julgamento e não medida. Tudo aparece na tela e pode ser trocado.
const PADRAO = {
  frentes: 10,        // % a mais com duas frentes ou mais (IBAPE/SP), só quando não há valor por rua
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
const mediana = (v) => { const o = [...v].sort((a, b) => a - b), i = o.length >> 1; return o.length % 2 ? o[i] : (o[i - 1] + o[i]) / 2; };
const n0 = (v) => Math.round(v).toLocaleString('pt-BR');
const milhoes = (v) => { const m = Math.round(v / 1e5) / 10; return v >= 999500 ? `R$ ${m.toLocaleString('pt-BR', { minimumFractionDigits: 1 })} ${m < 2 ? 'milhão' : 'milhões'}` : `R$ ${n0(v / 1000)} mil`; };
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

const semTipo = (rua) => semAcento(rua).split(/[,\d]/)[0].replace(/^(rua|r\.?|avenida|av\.?|pra[cç]a)\s+/, '').trim();

/**
 * O mesmo imóvel em dois portais raramente sai com a área idêntica (4.300 e
 * 4.316 m²). Mesmo preço e área a menos de 2%: é o mesmo, se a rua não contradiz.
 * Em área grande a rua diferente não contradiz: é o terreno que tem duas frentes,
 * ou anúncio com endereço errado. Lote pequeno em rua diferente é outro lote.
 */
function mesmoImovel(a, b) {
  if (Math.round(a.preco) !== Math.round(b.preco) || Math.abs(a.area / b.area - 1) > 0.02 || normBairro(a.bairro) !== normBairro(b.bairro)) return false;
  const x = semTipo(a.endereco), y = semTipo(b.endereco);
  return !x || !y || x === y || Math.min(a.area, b.area) >= AREA_GRANDE;
}

/** Mesmo terreno anunciado em duas ruas: usa a média das duas e devolve o aviso. */
function juntarEnderecos(lista, imovel) {
  const avisos = [];
  if (imovel.base !== 'terreno' || !imovel.pgv.porRua) return avisos;
  const boas = lista.filter((a) => !a.ignorar && !a.pgv && a.endereco && (a.confirmada || !a.semProva));
  boas.forEach((a, i) => {
    if (a.outroEndereco) return;
    const b = boas.slice(i + 1).find((x) => !x.confirmada && semTipo(x.endereco) !== semTipo(a.endereco) && mesmoImovel(a, x));
    if (!b) return;
    const [ra, rb] = [a, b].map((x) => pgvDaRua(x.endereco, x.bairro, 0, imovel));
    if (!ra || !rb || ra.valor === rb.valor) return;
    b.outroEndereco = a.endereco; a.outroEndereco = b.endereco;
    a.pgv = (ra.valor + rb.valor) / 2;
    avisos.push(`O terreno de ${n0(a.area)} m² está anunciado em dois endereços, ${a.endereco} e ${b.endereco}. Usei a média das duas ruas. Confirme qual é a certa.`);
  });
  return avisos;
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
  if (digitado) return { valor: digitado, origem: 'valor informado' };
  if (normCidade(imovel.cidade) !== 'anapolis' || normBairro(bairro) !== 'centro') return null;
  const r = valorDaRua(endereco);
  return r && { valor: r.valor, origem: `na planta da Prefeitura${r.varia ? `, que varia ${r.varia}` : ''}` };
}

const pct = (f) => Math.round((f - 1) * 1000) / 10;

/**
 * Aplica os ajustes um a um e guarda cada passo com o motivo.
 * `comPredio`: compara terreno e construções juntos, sem separar nem descontar.
 * `semLocal`: áreas de porte parecido na cidade, comparadas sem mexer no local.
 */
function ajustar(a, imovel, { comPredio = false, semLocal = false } = {}) {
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
  const rua = !semLocal && (imovel.base === 'terreno' || comPredio) ? pgvDaRua(a.endereco, a.bairro, a.pgv, imovel) : null;
  let ruaIncerta = false;
  if (semLocal) {
    passo('Localização', 1, 'Compara o porte na cidade inteira, sem mexer no local.');
  } else if (!rua && mesmoBairro && !imovel.pgv.porRua) {
    passo('Localização', 1, 'Mesmo bairro.');
  } else {
    const emAnapolis = normCidade(imovel.cidade) === 'anapolis';
    const deLa = rua ? rua.valor : mesmoBairro && imovel.pgvSemRua ? imovel.pgvSemRua : emAnapolis ? pgvVenal(centro(a.bairro)) : null;
    const daqui = imovel.pgv.valor;
    if (!a.bairro || !(deLa > 0) || !(daqui > 0)) {
      return { fora: a.bairro ? `Fica em outro bairro (${a.bairro}), sem base oficial para comparar os dois.` : 'Não diz o bairro.' };
    }
    const f = daqui / deLa;
    if (f < LOCAL_MIN || f > 1 / LOCAL_MIN) return { fora: `Local muito diferente: lá o m² é R$ ${n0(deLa)} na planta da Prefeitura, aqui é R$ ${n0(daqui)}.` };
    ruaIncerta = !rua && imovel.pgv.porRua;
    passo('Localização', f, rua
      ? a.outroEndereco
        ? `Anunciada em dois endereços: R$ ${n0(deLa)} por m² é a média das duas ruas; o seu imóvel, R$ ${n0(daqui)}.`
        : `A rua dela vale R$ ${n0(deLa)} por m² (${rua.origem}); o seu imóvel, R$ ${n0(daqui)}.`
      : ruaIncerta
        ? `O anúncio não diz a rua. Usei R$ ${n0(deLa)} por m², ${mesmoBairro && imovel.pgvSemRua ? 'o valor que você definiu' : 'a mediana do bairro na planta da Prefeitura'}, contra R$ ${n0(daqui)} do seu imóvel.`
        : `${a.bairro} contra ${imovel.bairro}, pela planta da Prefeitura (R$ ${n0(deLa)} e R$ ${n0(daqui)} por m²).`);
  }

  const total = v / (bruto * semConstrucao);
  if (total < AJUSTE_TOTAL[0] || total > AJUSTE_TOTAL[1]) {
    return { fora: `Diferente demais: precisaria de ${pct(total) > 0 ? '+' : ''}${n0(pct(total))}% de ajuste para servir de comparação.` };
  }
  return {
    m2Bruto: Math.round(bruto), m2Ajustado: Math.round(v), exato: v, ajusteTotal: Math.round(total * 1000) / 1000, ruaIncerta,
    parecida: portePerto(a, imovel), passos,
  };
}

function portePerto(a, imovel) {
  const r = a.area / imovel.area, p = PORTE[imovel.base];
  return r >= p && r <= 1 / p;
}

/** Área de porte parecido em outro bairro: serve se o local não for outro mercado. */
function motivoPorte(a, imovel) {
  if (!a.bairro) return 'Não diz o bairro.';
  if (normCidade(imovel.cidade) !== 'anapolis' || normBairro(a.bairro) === normBairro(imovel.bairro)) return null;
  const la = pgvVenal(centro(a.bairro)), aqui = pgvVenal(centro(imovel.bairro));
  if (!(la > 0) || !(aqui > 0)) return `Fica em outro bairro (${a.bairro}), sem base oficial para comparar os dois.`;
  if (la < aqui * LOCAL_MIN || la > aqui / LOCAL_MIN) return `Local muito diferente: ${a.bairro} vale R$ ${n0(la)} por m² na planta da Prefeitura, e ${imovel.bairro}, R$ ${n0(aqui)}.`;
  return null;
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
    const v = dentro.map((a) => a.exato), m = media(v);
    const s = Math.sqrt(v.reduce((x, y) => x + (y - m) ** 2, 0) / (v.length - 1));
    let pior = 0;
    v.forEach((x, i) => { if (Math.abs(x - m) > Math.abs(v[pior] - m)) pior = i; });
    if (!s || Math.abs(v[pior] - m) / s <= (CHAUVENET[v.length] || 2.24 + (v.length - 20) * 0.015) || Math.abs(v[pior] / m - 1) <= CORTE_MEDIA) break;
    const [a] = dentro.splice(pior, 1);
    const outras = media(dentro.map((x) => x.exato)), d = a.exato / outras - 1;
    fora.push({ ...a, motivo: `Fora da curva: ${n0(Math.abs(d) * 100)}% ${d > 0 ? 'acima' : 'abaixo'} da média das outras.` });
  }
  return { dentro, fora };
}

function arredondar(v) {
  const passo = v >= 1e5 ? 1e3 : 100;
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
    descricao: String(b.descricao || '').trim().slice(0, 400),
    area: num(b.area), base, descontoOferta,
    descontoMotivo: String(b.descontoMotivo || '').slice(0, 160)
      || (informado ? 'Desconto que você definiu.' : 'Usa 10%, o desconto de praxe em avaliação.'),
    pgvSemRua: num(b.pgvSemRua),
    comConstrucoes: base === 'terreno' && b.comConstrucoes === true,
  };
  Object.assign(im, lerFrentes(b, im));
  // Frentes, desnível, formato: o que só quem conhece o imóvel sabe. O que você digita vence.
  // Com o valor da rua já na média das frentes, somar os 10% contaria a esquina duas vezes.
  const variasFrentes = base === 'terreno' && im.frentes.length > 1 && !im.pgv.porRua;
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
 * Terreno com prédio em cima. Duas contas independentes, e o valor é o meio delas:
 *   custo:  terreno das amostras + custo de refazer a construção × o que ainda resta
 *   renda:  aluguel de um ano, já sem negociação e vacância, dividido pela taxa esperada
 * A maior é o teto e a menor é o piso. Uma conta sozinha não vira preço.
 * Imóveis à venda que já têm construção servem só para conferir, fora da média.
 */
function valorarConjunto(im, terreno, lista, hoje) {
  const contas = [], falta = [];
  const c = im.construcoes, novo = c.lojas * CUSTO_NOVO.lojas + c.galpoes * CUSTO_NOVO.galpoes;
  const predio = c.valor || novo * (c.resta / 100);
  if (terreno && predio) {
    contas.push({ id: 'custo', nome: 'Terreno mais construções', valor: Math.round(terreno + predio),
      como: c.valor ? `${milhoes(terreno)} de terreno mais ${milhoes(predio)} de construções, valor que você informou.`
        : `Refazer as construções custaria ${milhoes(novo)} (CUB de Goiás). Pela idade e pelo estado, restam ${n0(c.resta)}%, ou ${milhoes(predio)}, que somam com o terreno.` });
  } else falta.push(predio ? 'amostras que bastem para o terreno' : 'a área construída');

  const r = im.renda;
  if (r.aluguel) {
    const liquido = r.aluguel * (r.estimado ? 1 - PADRAO.negociacao / 100 : 1) * (1 - r.vacancia / 100);
    contas.push({ id: 'renda', nome: 'O que o aluguel sustenta', valor: Math.round((liquido * 12) / (r.taxa / 100)),
      como: `R$ ${n0(r.aluguel)} por mês${r.estimado ? `, menos ${PADRAO.negociacao}% de negociação` : ''}, menos ${n0(r.vacancia)}% de tempo vago, a ${String(r.taxa).replace('.', ',')}% ao ano.` });
  } else falta.push('o aluguel por mês');

  const vistos = new Set();
  const prontas = lista.filter((a) => a.temConstrucao && !motivoFora(a, im, vistos, hoje)).map((a) => ({ ...a, ...ajustar(a, im, { comPredio: true }) })).filter((a) => !a.fora);
  const m2 = prontas.length ? media(prontas.map((a) => a.exato)) : 0;
  const conferencia = prontas.length ? { nome: 'Imóveis à venda já construídos', valor: arredondar(m2 * im.area), ids: prontas.map((a) => a.id),
    como: `${prontas.length === 1 ? '1 anúncio' : `${prontas.length} anúncios`} com construção, média de R$ ${n0(m2)} por m² de terreno depois dos ajustes. Serve para conferir e não entra na conta.` } : null;

  if (contas.length < 2) return { contas, falta, conferencia, valor: null, construcoes: null };
  contas.sort((a, b) => a.valor - b.valor);
  contas[0].papel = 'piso'; contas[1].papel = 'teto';
  const meio = (contas[0].valor + contas[1].valor) / 2, soma = meio - terreno;
  return {
    contas, falta, conferencia,
    valor: { minimo: arredondar(contas[0].valor), sugerido: arredondar(meio), maximo: arredondar(contas[1].valor) },
    construcoes: { somam: arredondar(Math.abs(soma)) * Math.sign(soma), novo: c.valor ? null : arredondar(novo), resta: arredondar(predio) },
    aviso: soma < 0 ? 'Nesta conta, o imóvel com as construções vale menos que o terreno sozinho, porque o aluguel é baixo para o lugar. Compare com a venda só pelo terreno.' : null,
  };
}

const noBairroDe = (b) => `no bairro ${b.replace(/^bairro\s+/i, '')}`;

/** Uma comparação: as amostras, o valor por m² e até onde ele se sustenta. */
function comparar(id, amostras, imovel) {
  const n = amostras.length, v = amostras.map((a) => a.exato), falta = [];
  const [de, ate] = [imovel.area * PORTE[imovel.base], imovel.area / PORTE[imovel.base]].map(n0);
  const m = n ? media(v) : 0;
  const desvio = n > 1 ? Math.sqrt(v.reduce((x, y) => x + (y - m) ** 2, 0) / (n - 1)) : 0;
  const metade = n > 1 && m ? (t80(n - 1) * desvio) / Math.sqrt(n) / m : 1;
  const amplitude = metade * 2, porte = id === 'porte';
  const muitoAjuste = amostras.filter((a) => a.ajusteTotal < AJUSTE_POUCOS_DADOS[0] || a.ajusteTotal > AJUSTE_POUCOS_DADOS[1]).length;
  let situacao = 'preco';
  if (n < MIN_AMOSTRAS) {
    situacao = 'insuficiente';
    falta.push(porte ? `${n ? `Só ${n === 1 ? '1 área' : `${n} áreas`} de porte parecido na cidade` : 'Nenhuma área de porte parecido na cidade'}. São precisas ${MIN_AMOSTRAS}, de ${de} a ${ate} m².`
      : `${!n ? 'Nenhuma amostra serve' : n === 1 ? 'Só 1 amostra serve' : `Só ${n} amostras servem`}${imovel.base === 'terreno' ? ` ${noBairroDe(imovel.bairro)}` : ''}. São precisas ao menos ${MIN_AMOSTRAS} para uma faixa e ${MIN_PARA_PRECO} para um preço.`);
  } else {
    if (n < MIN_PARA_PRECO) {
      situacao = 'faixa';
      if (muitoAjuste && !porte) {
        situacao = 'insuficiente';
        falta.push(`Com menos de ${MIN_PARA_PRECO} amostras elas precisam ser bem parecidas com o imóvel, e ${muitoAjuste === 1 ? '1 delas precisou' : `${muitoAjuste} delas precisaram`} de ajuste grande.`);
      }
    }
    if (amplitude > (porte ? AMPLITUDE_PORTE : AMPLITUDE.faixa)) {
      situacao = 'insuficiente';
      falta.push(porte ? 'As áreas de porte parecido pedem preços espalhados demais para apontar um valor.' : 'Os preços das amostras estão espalhados demais para apontar um valor.');
    } else if (!porte && amplitude > AMPLITUDE.media && situacao === 'preco') {
      situacao = 'faixa';
      falta.push('Os preços das amostras ainda variam muito entre si.');
    }
  }
  const m2 = !n ? 0 : porte ? mediana(v) : m;
  return {
    id, nome: porte ? 'Áreas de porte parecido na cidade' : imovel.base === 'terreno' ? `Ofertas ${noBairroDe(imovel.bairro)}` : 'Imóveis comparados',
    medida: porte ? 'Valor do meio' : 'Média', situacao, falta, n, m2: Math.round(m2), exato: m2, valor: arredondar(m2 * imovel.area),
    metade, amplitudePct: n > 1 ? Math.round(amplitude * 100) : null, entra: situacao !== 'insuficiente',
    amostras: amostras.sort((a, b) => a.exato - b.exato),
  };
}

/**
 * @param imovel  { cidade, bairro, area, base: 'terreno'|'construida', frentes: [{ rua, medida, pgv }],
 *                  descontoOferta (%), ajusteImovel (%), ajusteMotivo, pgvSemRua,
 *                  comConstrucoes, valorConstrucoes ou areaLojas + areaGalpoes + restaConstrucao (%),
 *                  aluguel, aluguelEstimado, vacancia (%), taxa (%) }
 * @param amostras lista de { fonte, url, data, endereco, bairro, area, preco, pgv,
 *                  natureza: 'pedido'|'fechado', temConstrucao, valorConstrucao, ... }
 * @returns { situacao: 'preco'|'faixa'|'insuficiente', confianca, m2, valor, comparacoes, usadas, fora, ... }
 */
function calcular(imovelBruto, amostrasBrutas, hoje = new Date()) {
  const imovel = lerImovel(imovelBruto);
  if (!imovel.bairro || !imovel.area) return { erro: 'Informe o bairro e a área.' };
  const terra = imovel.base === 'terreno';

  // Fechado, digitado à mão e com rua vêm antes: na repetição, fica o dado melhor.
  const peso = (a) => (a.natureza === 'fechado' ? 0 : a.origem === 'manual' ? 1 : a.endereco ? 2 : 3);
  const lista = (Array.isArray(amostrasBrutas) ? amostrasBrutas : []).slice(0, 80)
    .map((a, i) => limparAmostra(a, i, imovel)).sort((a, b) => peso(a) - peso(b));
  const avisos = juntarEnderecos(lista, imovel);

  const vistos = new Set(), comObra = lista.filter((a) => a.temConstrucao);
  const fora = [], noBairro = [], noPorte = [];
  const sai = (a, motivo) => fora.push({ ...a, m2Bruto: a.area ? Math.round(a.preco / a.area) : 0, motivo });
  for (const a of lista) {
    const motivo = motivoFora(a, imovel, vistos, hoje, comObra);
    if (motivo) { sai(a, motivo); continue; }
    if (!terra) {
      const r = ajustar(a, imovel);
      if (r.fora) sai(a, r.fora); else noBairro.push({ ...a, ...r });
      continue;
    }
    const daqui = normBairro(a.bairro) === normBairro(imovel.bairro), perto = portePerto(a, imovel);
    if (!daqui && !perto) {
      sai(a, a.bairro ? `Fica em outro bairro (${a.bairro}). De fora do bairro só servem áreas de ${n0(imovel.area * PORTE.terreno)} a ${n0(imovel.area / PORTE.terreno)} m².` : 'Não diz o bairro.');
      continue;
    }
    const b = daqui ? ajustar(a, imovel) : { fora: 'Fica em outro bairro.' };
    const semPorte = perto ? motivoPorte(a, imovel) : 'Tamanho diferente.';
    const p = semPorte ? { fora: semPorte } : ajustar(a, imovel, { semLocal: true });
    if (!b.fora) noBairro.push({ ...a, ...b });
    if (!p.fora) noPorte.push({ ...a, ...p });
    if (b.fora && p.fora) sai(a, daqui ? b.fora : p.fora);
  }
  // Quem foge da curva do próprio bairro não serve em lugar nenhum.
  const s = sanear(noBairro), tirados = new Set(s.fora.map((a) => a.id));
  fora.unshift(...s.fora);

  const comparacoes = [comparar('bairro', s.dentro, imovel)];
  if (terra) comparacoes.push(comparar('porte', noPorte.filter((a) => !tirados.has(a.id)), imovel));
  const [cb, cp] = comparacoes, entram = comparacoes.filter((c) => c.entra);
  const usadas = [...cb.amostras, ...(cp ? cp.amostras.filter((a) => !cb.amostras.some((x) => x.id === a.id)) : [])];

  const n = usadas.length;
  const parecidas = usadas.filter((a) => a.parecida).length;
  const fechadas = usadas.filter((a) => a.natureza === 'fechado').length;
  const semRua = cb.amostras.filter((a) => a.ruaIncerta).length, muitasSemRua = semRua > cb.n / 2;

  // Cada trava que segurou o resultado vira uma frase do que falta.
  const falta = [];
  let situacao = !entram.length ? 'insuficiente' : entram.length === 2 ? 'preco' : entram[0].situacao;
  const soFaixa = () => { if (situacao === 'preco') situacao = 'faixa'; };
  comparacoes.forEach((c) => { if (!c.entra || entram.length < 2) falta.push(...c.falta); });
  if (situacao !== 'insuficiente') {
    if (n < MIN_PARA_PRECO) { soFaixa(); falta.push(`Faltam ${MIN_PARA_PRECO - n} amostra(s) para sugerir um preço.`); }
    if (terra && entram.length === 1) falta.push(entram[0] === cb ? 'O preço saiu só das ofertas do bairro, sem a conferência com áreas do mesmo porte.' : 'O preço saiu só das áreas de porte parecido na cidade, sem as ofertas do bairro.');
    if (entram.length === 2) {
      const d = Math.max(cb.exato, cp.exato) / Math.min(cb.exato, cp.exato);
      if (d > DISTANCIA[1]) soFaixa();
      if (d > DISTANCIA[0]) falta.push(`As duas comparações estão longe uma da outra: ${milhoes(cb.valor)} pelo bairro e ${milhoes(cp.valor)} pelo porte.`);
    }
    if (s.fora.length > noBairro.length / 3) { soFaixa(); falta.push(`${s.fora.length} de ${noBairro.length} amostras ficaram fora da curva: o mercado está pedindo preços muito diferentes.`); }
  }
  const procure = `Procure áreas de ${n0(imovel.area * PORTE[imovel.base])} a ${n0(imovel.area / PORTE[imovel.base])} m².`;
  if (!parecidas) { soFaixa(); falta.push(`Nenhuma amostra tem porte parecido. ${procure}`); }
  else if (parecidas < 2) falta.push(`Só 1 amostra tem porte parecido. ${procure}`);
  if (muitasSemRua) falta.push(`${semRua} de ${cb.n} anúncios do bairro não dizem a rua. Descubra a rua e corrija na amostra: é o que mais muda a conta.`);
  falta.push(...avisos);

  // Só preço pedido nunca chega a "alta": pretensão não é negócio.
  const afastadas = entram.length === 2 && Math.max(cb.exato, cp.exato) / Math.min(cb.exato, cp.exato) > DISTANCIA[0];
  const confianca = situacao === 'insuficiente' ? 'insuficiente'
    : situacao === 'faixa' || parecidas < 2 || muitasSemRua || afastadas || (terra && entram.length < 2) ? 'baixa'
      : n >= MIN_PARA_ALTA && entram.every((c) => c.metade * 2 <= AMPLITUDE.alta) && fechadas >= 3 ? 'alta' : 'media';

  const fImovel = 1 + imovel.ajusteImovel / 100;
  const meio = entram.length ? media(entram.map((c) => c.exato)) : 0;
  const margem = !terra ? Math.max(cb.metade, situacao === 'faixa' ? ARBITRIO : 0.05)
    : entram.length === 2 ? Math.max(ARBITRIO, Math.abs(cb.exato - cp.exato) / 2 / meio)
      : Math.max(ARBITRIO, entram.length ? entram[0].metade : 1);
  const total = (m2) => arredondar(m2 * imovel.area);
  const m2 = { minimo: meio * (1 - margem) * fImovel, sugerido: meio * fImovel, maximo: meio * (1 + margem) * fImovel };
  const temFaixa = situacao !== 'insuficiente', temPreco = situacao === 'preco';
  const terreno = temFaixa ? { minimo: total(m2.minimo), sugerido: temPreco ? total(m2.sugerido) : null, maximo: total(m2.maximo) } : null;
  const conjunto = imovel.comConstrucoes ? valorarConjunto(imovel, temPreco ? m2.sugerido * imovel.area : 0, lista, hoje) : null;
  const respondeConjunto = !!(conjunto && conjunto.valor);

  return {
    imovel, situacao, falta,
    // Com prédio, a conta só passa de "baixa" com o aluguel que é pago de verdade.
    confianca: !respondeConjunto ? confianca : !imovel.renda.estimado && ['media', 'alta'].includes(confianca) ? 'media' : 'baixa',
    contagem: { recebidas: lista.length, usadas: n, fora: fora.length, parecidas, fechadas, semRua },
    comparacoes,
    observado: n ? { minimo: Math.min(...usadas.map((a) => a.m2Bruto)), maximo: Math.max(...usadas.map((a) => a.m2Bruto)) } : null,
    m2: temFaixa ? { minimo: Math.round(m2.minimo), sugerido: temPreco ? Math.round(m2.sugerido) : null, maximo: Math.round(m2.maximo) } : null,
    // `valor` é a resposta à pergunta feita: o conjunto, quando há construção e conta para ela.
    valor: respondeConjunto ? conjunto.valor : terreno,
    terreno, conjunto,
    usadas, fora,
    metodo: `${terra ? 'O terreno é a média de duas comparações: a média das ofertas do bairro e o valor do meio das áreas de porte parecido na cidade.' : 'Cada amostra é ajustada ao seu imóvel e o preço sai da média das que sobram.'} Os mínimos de amostras e os limites de ajuste seguem a NBR 14653-2. É estudo de mercado, não laudo.`,
  };
}

module.exports = { PADRAO, CUSTO_NOVO, calcular, fatorArea, normBairro, milhoes, MIN_AMOSTRAS, MIN_PARA_PRECO };
