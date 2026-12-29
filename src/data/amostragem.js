/**
 * AMOSTRAGEM — preço de terreno e de imóvel comercial, com a conta à vista.
 *
 * O motor comum (precificador.js) tira a mediana do bairro e corta um percentual
 * fixo pelo tamanho. Isso esconde justamente o que decide o preço: quais amostras
 * entraram, quanto cada uma foi ajustada e se há amostra suficiente.
 *
 * Aqui nada acontece sem aparecer: cada amostra sai com seus ajustes um a um,
 * quem ficou de fora sai com o motivo, e quando a amostra não sustenta um preço
 * a resposta é "não dá para cravar", com o que falta para dar.
 *
 * Imóvel construído: construido.js, a partir de ofertas prontas e do aluguel.
 * Terreno, ou construção que cobre menos de 20% dele: a média de DUAS comparações.
 *   bairro — ofertas do próprio bairro, de qualquer tamanho, ajustadas pela rua (média)
 *   porte  — áreas de metade a duas vezes o tamanho, na cidade inteira (valor do meio)
 * O bairro sabe o local e quase não tem área grande; a cidade tem a área grande e
 * não sabe o local. Uma sozinha erra para um lado; as duas se corrigem.
 *
 * Os limites do terreno vêm do tratamento por fatores da NBR 14653-2, conferidos no
 * Manual de Avaliação de Imóveis da União (SPU, 2018):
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
const { getBairrosVizinhos } = require('./bairros');
const { ruaDe, portaDe } = require('./enderecos');
const { soma, media, mediana, num, limitar, porcento, margem80, fatorArea, n0, milhoes, pct, arredondar, porM2, semAcento } = require('./estatistica');
const { passosDe, valorarConstruido, custoNovo, areaDe, PESO, CUSTO, NOME } = require('./construido');
const { TIPOS, ALVOS, POSICAO, valorarResidencial, passosResidencial, paraCliente: residencialParaCliente } = require('./residencial');

const MIN_AMOSTRAS = 3;
const UM_SO = 0.10;                           // um anúncio que muda o preço do bairro mais que isso derruba a confiança
const NO_BAIRRO_PARA_CLIENTE = 8, FIRME = 0.05;   // o preço só vai ao cliente com oito ofertas no bairro e mudando até 5% sem uma delas
const MIN_PARA_PRECO = 5;
const MIN_PARA_ALTA = 12;
const AJUSTE_TOTAL = [0.50, 2.00];
const AJUSTE_POUCOS_DADOS = [0.80, 1.25];
const AMPLITUDE = { alta: 0.30, media: 0.40, faixa: 0.50 };
const DESCONTO_OFERTA = 0.10;      // anúncio é preço pedido; fator de oferta usual 0,90
const PORTE = 1 / 2;               // porte parecido: de metade a duas vezes a área
const TAMANHO_MINIMO = 1 / 30;     // abaixo disso (ou acima de 30x) é outro mercado
const LONGE = 10;                  // no bairro, área mais de dez vezes maior só entra quando falta oferta
const MESES_MAX = { pedido: 13, fechado: 24 };   // preço pedido envelhece mais rápido
const ARBITRIO = 0.15;
const CORTE_MEDIA = 0.30;
const LOCAL = 0.5 * (1 - 0.005);   // rua com menos da metade ou mais do dobro não se compara (0,5% de folga)
const BAIRRO_MIN = 0.4;            // porte parecido: bairro com ao menos 40% do valor da planta (e até 2,5 vezes)
const POUCA_CONSTRUCAO = 0.20;     // coberto menos que isso do terreno, o que se vende é o terreno
const AMPLITUDE_PORTE = 0.60;      // o valor do meio aguenta mais espalhamento que a média
const DISTANCIA = [1.5, 2];        // entre as duas comparações: avisa, e a partir de 2 vezes só dá faixa
const AREA_GRANDE = 1000;          // acima disso, mesmo preço e mesma área em ruas diferentes é o mesmo terreno

// O que é julgamento e não medida. Tudo aparece na tela e pode ser trocado.
const PADRAO = {
  pesoAndar: 50, pesoGalpao: 50, pesoCobertura: 25,   // % do m² de loja térrea
  folga: 15,          // % para mais e para menos quando a área é aproximada
  frentes: 10,        // % a mais com duas frentes ou mais (IBAPE/SP), só quando não há valor por rua
  restaConstrucao: 30,  // % do custo novo que a construção usada ainda vale
  vacancia: 15,       // % do ano sem inquilino
  negociacao: 10,     // % entre o aluguel que se pede e o que se fecha
  taxa: 9,            // % ao ano de renda que o comprador espera
};
function normBairro(b) {
  const s = String(b || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9 ]/g, ' ').replace(/\b(bairro|setor|st)\b/g, '').replace(/ i e ii( e iii)?\s*$/, '').replace(/\s+/g, ' ').trim();
  // "Polocentro l", "Polocentro 1ª Etapa" e "Polocentro l (2ª Etapa)": o mesmo galpão sai com os três.
  return s === 'central' ? 'centro' : /^polocentro\b/.test(s) ? 'polocentro' : s.replace(/\bjayara\b/, 'jaiara').replace(/^jaiara$/, 'vila jaiara').replace(/^jk$/, 'jk nova capital');
}
// Nome do bairro como a planta da Prefeitura escreve. Sem isso, "Vila Jaiara" caía em Nova Jaiara e "DAIA" em Jandaia.
const OFICIAL = [[/^centro$/, 'Centro'], [/^(vila )?jaiara\b/, 'Vila Jayara'], [/^(daia|distrito agroindustrial)\b/, 'D.A.I.A'],
  [/^jardim das americas (1|i)\b/, 'Jardim das Americas I Etapa.'], [/^jardim das americas (2|ii)\b/, 'Jardim das Americas II Etapa'], [/^jardim das americas\b/, 'Jardim das Americas III Etapa'],
  [/^polocentro\b/, 'Polocentro 1 e 2 Etapa'],
  [/^maracana(n)?zinho\b/, 'Maracananzinho'], [/^(vila )?santa maria de nazare(th)?\b/, 'Santa Maria Nazare']];
const centro = (b) => { const n = normBairro(b), o = OFICIAL.find(([re]) => re.test(n)); return o ? o[1] : b; };
// O anúncio escreve "Anápolis/GO", "Anápolis - GO" ou "Anápolis, Goiás": é a mesma cidade.
const normCidade = (c) => normBairro(c || 'Anápolis').replace(/ (go|goias)$/, '') || 'anapolis';

function mesesDesde(data, hoje) {
  const d = data ? new Date(data) : null;
  if (!d || Number.isNaN(d.getTime())) return null;
  return (hoje - d) / (30.44 * 24 * 60 * 60 * 1000);
}

/** Valores do formulário/JSON viram um objeto de tipos conhecidos. */
const USOS = ['terreno', 'casa', 'apartamento', 'loja', 'predio', 'sala', 'andar', 'galpao', 'cobertura'];
/**
 * O título desmente a leitura: a mesma sala de 348 m² já veio como loja numa busca e como sala
 * em outra, e apartamento já entrou no aluguel de casa. Só vale quando o título diz um uso só.
 */
const NO_TITULO = { casa: /\b(casas?|sobrados?)\b/, apartamento: /\b(apartamentos?|apto|kitnet|flat)\b/, loja: /\b(lojas?|pontos?|salao|saloes)\b/, sala: /\bsalas?\b/, galpao: /\b(galpao|galpoes|barracao|barracoes|depositos?)\b/ };
function usoConferido(uso, titulo) {
  const grupo = [['casa', 'apartamento'], ['loja', 'sala', 'galpao']].find((g) => g.includes(uso));
  if (!grupo) return uso;
  const t = semAcento(titulo).replace(/\bcom \d+ salas?\b/g, ''), diz = grupo.filter((u) => NO_TITULO[u].test(t));
  return diz.length === 1 ? diz[0] : uso;
}

function limparAmostra(a, i, imovel) {
  a = a && typeof a === 'object' ? a : {};
  const url = String(a.url || '').trim();
  return {
    id: String(a.id || `a${i + 1}`).slice(0, 40),
    origem: ['manual', 'busca', 'portal', 'fechamento', 'levantamento'].includes(a.origem) ? a.origem : 'manual',
    fonte: String(a.fonte || '').trim().slice(0, 80) || 'fonte não informada',
    url: /^https?:\/\//i.test(url) ? url.slice(0, 500) : null,
    data: a.data ? String(a.data).slice(0, 10) : null,
    titulo: String(a.titulo || '').trim().slice(0, 160),
    endereco: String(a.endereco || '').trim().slice(0, 160),
    bairro: String(a.bairro || '').trim().slice(0, 80) || (['busca', 'levantamento'].includes(a.origem) ? '' : imovel.bairro),
    cidade: String(a.cidade || '').trim().slice(0, 80) || imovel.cidade,
    // Um anúncio pode ser de venda ou aluguel, de terreno, de imóvel pronto ou dos dois.
    negocio: a.negocio === 'aluguel' ? 'aluguel' : 'venda',
    uso: !USOS.includes(a.uso) ? '' : a.origem === 'busca' ? usoConferido(a.uso, a.titulo) : a.uso,
    area: num(a.area),                   // terreno
    construida: num(a.construida),
    areaSemRotulo: a.areaSemRotulo === true,
    preco: num(a.preco),
    natureza: a.natureza === 'fechado' ? 'fechado' : 'pedido',
    pgv: num(a.pgv),
    condominio: a.condominio === true,
    temConstrucao: a.temConstrucao === true || num(a.valorConstrucao) > 0,
    valorConstrucao: num(a.valorConstrucao),
    semProva: a.semProva === true, paginaLida: a.paginaLida === true, paginaLista: a.paginaLista === true,
    confirmada: a.confirmada === true,
    ignorar: a.ignorar === true, proprio: a.proprio === true,
    visto: a.visto ? String(a.visto).slice(0, 10) : null,   // dia em que o app leu o anúncio
  };
}

/** Aluguel, imóvel pronto ou terreno: cada grupo tem a sua conta. */
const grupo = (a) => (a.negocio === 'aluguel' ? 'aluguel' : (a.uso && a.uso !== 'terreno') || (!a.uso && a.construida) ? 'pronto' : 'terreno');
/** A área que o anúncio vende: o construído, quando há, ou o terreno. */
const areaDoAnuncio = (a) => (grupo(a) === 'terreno' ? a.area : a.construida || a.area);

const semTipo = (rua) => semAcento(rua).split(/[,\d]/)[0].replace(/^(rua|r\.?|avenida|av\.?|pra[cç]a)\s+/, '').trim();

// No mesmo prédio há vários iguais: a rua não diz que é o mesmo.
const EM_PREDIO = ['apartamento', 'sala', 'andar'];

/** Mesma rua, mesma área construída e outro preço: baixou ou subiu. Fica o mais novo. Com o mesmo número de porta, vale qualquer diferença. */
function mudouDePreco(a, b) {
  if (grupo(a) !== grupo(b) || grupo(b) === 'terreno' || EM_PREDIO.includes(a.uso) || !(a.construida > 0) || !(Math.abs(a.construida / b.construida - 1) < 0.005)) return false;
  if (a.uso !== 'casa' && portaDe(a.endereco) && portaDe(a.endereco) === portaDe(b.endereco)) return true;
  const rua = grupo(a) === 'pronto' && a.uso === 'casa' ? semTipo : ruaDe;   // a venda de casa foi medida com a regra antiga, e segue nela
  return normBairro(a.bairro) === normBairro(b.bairro) && rua(a.endereco) !== '' && rua(a.endereco) === rua(b.endereco) && Math.abs(a.preco / b.preco - 1) < 0.4;
}

const comNumero = (e) => { const m = semAcento(e).match(/^(.*?)[,\s]+(?:n[º°.]?\s*)?(\d+)/); return m && semTipo(m[1]) ? `${semTipo(m[1])} ${m[2]}` : ''; };

/**
 * Conserta o que só se vê olhando os anúncios juntos: endereço da imobiliária no
 * lugar do endereço do imóvel (o mesmo número em anúncios de áreas diferentes) e
 * o mesmo imóvel com duas áreas construídas.
 */
function conferirEnderecos(lista) {
  const por = new Map();
  // Prédio tem várias salas e apartamentos no mesmo número: ali área diferente é normal.
  for (const a of lista) { const k = !EM_PREDIO.includes(a.uso) && !a.confirmada && a.origem !== 'manual' && comNumero(a.endereco); if (k) por.set(k, [...(por.get(k) || []), a]); }
  for (const l of por.values()) for (const a of l) {
    const outros = l.filter((b) => b !== a && b.negocio === a.negocio), mesmo = outros.find((b) => Math.round(b.preco) === Math.round(a.preco) && grupo(a) === 'pronto' && grupo(b) === 'pronto' && a.construida > b.construida * 1.1 && b.construida > 0);
    if (mesmo) a.duvida = `Outro anúncio do mesmo endereço e preço diz ${n0(mesmo.construida)} m² construídos. Confira no link para usar.`;
    if (outros.some((b) => Math.round(b.preco) !== Math.round(a.preco) && Math.abs(areaDoAnuncio(b) / areaDoAnuncio(a) - 1) > 0.02)) a.daImobiliaria = true;
  }
  for (const a of lista) if (a.daImobiliaria) a.endereco = '';
}

/**
 * O mesmo imóvel em dois portais raramente sai com a área idêntica (4.300 e
 * 4.316 m²). Mesmo preço e área a menos de 2%: é o mesmo, se a rua não contradiz.
 * Em área grande a rua diferente não contradiz: é o terreno que tem duas frentes,
 * ou anúncio com endereço errado. Lote pequeno em rua diferente é outro lote.
 */
function mesmoImovel(a, b) {
  const [s, t] = [areaDoAnuncio(a), areaDoAnuncio(b)];
  if (mudouDePreco(a, b)) return true;
  if (grupo(a) !== grupo(b) || Math.round(a.preco) !== Math.round(b.preco) || Math.abs(s / t - 1) > 0.02) return false;
  // O mesmo preço, a mesma área e a mesma rua em bairros de nomes diferentes: um dos dois anúncios errou o bairro.
  if (normBairro(a.bairro) !== normBairro(b.bairro)) return grupo(a) !== 'terreno' && ruaDe(a.endereco) !== '' && ruaDe(a.endereco) === ruaDe(b.endereco);
  const x = semTipo(a.endereco), y = semTipo(b.endereco);
  return !x || !y || x === y || (grupo(a) === 'terreno' && Math.min(s, t) >= AREA_GRANDE);
}

/** Mesmo terreno anunciado em duas ruas: usa a média das duas e devolve o aviso. */
function juntarEnderecos(lista, imovel) {
  const avisos = [];
  if (!imovel.pgv.porRua) return avisos;
  const boas = lista.filter((a) => grupo(a) === 'terreno' && !a.ignorar && !a.pgv && a.endereco && (a.confirmada || !a.semProva));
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
  const pronto = grupo(a) === 'pronto', m2 = a.preco / areaDoAnuncio(a), pgv = imovel.pgv && imovel.pgv.valor;
  return a.preco < 15000 || m2 < (pronto ? 100 : pgv ? pgv * 0.02 : 10);
}

/** Motivo para a amostra nem entrar na conta, ou null. */
function motivoFora(a, imovel, vistos, hoje, comObra = []) {
  const g = grupo(a), area = areaDoAnuncio(a);
  if (a.proprio) return 'É anúncio do próprio imóvel: não serve de comparação.';
  if (a.ignorar) return 'Você tirou esta amostra.';
  if (!a.preco || !area) return 'Falta o preço ou a área.';
  if (g !== 'aluguel' && a.natureza === 'pedido' && !a.confirmada && precoSimbolico(a, imovel)) return `Preço que não é de venda: R$ ${n0(a.preco)} por ${n0(area)} m². Costuma ser aluguel ou valor de enfeite.`;
  if (a.valorConstrucao >= a.preco) return 'O valor da construção é maior que o preço todo.';
  if (normCidade(a.cidade) !== normCidade(imovel.cidade)) return `Fica em outra cidade (${a.cidade}).`;
  const vizinha = CIDADES_VIZINHAS.find((c) => normCidade(c) !== normCidade(imovel.cidade)
    && new RegExp(`(?:\\bem |^)${semAcento(c)}\\b|\\b${semAcento(c)} ?[-/,] ?go\\b`).test(semAcento(a.titulo)));
  if (vizinha && !a.confirmada) return `O anúncio fala em ${vizinha}, não em ${imovel.cidade}.`;
  if ((a.condominio || /(\b(em|no) condom[ií]nio|condom[ií]nio (fechado|residencial|horizontal|mans[õo]es)|mans[õo]es do lago)/i.test(a.titulo))
    && imovel.residencial !== 'apartamento' && !/condom/i.test(imovel.bairro) && !a.confirmada) return 'Fica em condomínio fechado: é outro mercado.';
  if (/leil[ãa]o|[áa]gio|venda direta online/i.test(a.titulo) && !a.confirmada) return 'É leilão ou ágio: o preço não é o de uma venda comum. Confirme para usar mesmo assim.';
  if (a.semProva && !a.confirmada) return a.paginaLida ? 'O preço ou a área não aparece escrito na página. Confira no link para usar.' : 'Achada na pesquisa sem link para conferir. Confirme se ela existe para usar.';
  // A velha sai antes: não pode tirar da conta o anúncio novo do mesmo imóvel.
  const m = mesesDesde(a.data, hoje);
  if (m !== null && m > MESES_MAX[a.natureza]) return `Antiga demais: tem ${Math.round(m)} meses.`;
  if (a.duvida && !a.confirmada) return a.duvida;
  // Lote pequeno de mesmo tamanho e preço em outro bairro é outro lote.
  const chaves = [a.url && !a.paginaLista && `u|${a.url}`, `v|${g}|${Math.round(area)}|${Math.round(a.preco)}|${area < AREA_GRANDE ? normBairro(a.bairro) : ''}`].filter(Boolean);
  const igual = !a.confirmada && [...vistos].find((k) => typeof k === 'object' && mesmoImovel(k, a));
  // Um portal diz a rua e o outro diz o nome do prédio: o que fica guarda o que o repetido sabia.
  if (igual) igual.tambem = [...(igual.tambem || []), { titulo: a.titulo, endereco: a.endereco }];
  if (chaves.some((k) => vistos.has(k))) return 'Repetida: mesmo anúncio, ou mesma área e mesmo preço de outra amostra.';
  if (igual) return Math.round(igual.preco) === Math.round(a.preco) ? 'Repetida: mesmo preço e quase a mesma área de outra amostra.' : 'Repetida: mesma rua e mesma área de outra amostra mais nova, com outro preço.';
  if (g === 'terreno' && !a.temConstrucao && !a.confirmada && comObra.some((b) => b.area === a.area && normBairro(b.bairro) === normBairro(a.bairro) && Math.abs(b.preco / a.preco - 1) < 0.15)) {
    return 'Outro anúncio com a mesma área diz que há construção. Confira se é o mesmo imóvel.';
  }
  chaves.forEach((k) => vistos.add(k));
  vistos.add(a);
  return null;
}

/** Terreno pequeno ou grande demais para falar deste. No construído quem cuida disso é a área equivalente. */
function motivoTamanho(a, imovel) {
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

/**
 * Aplica os ajustes de uma oferta de terreno, um a um, e guarda cada passo com o motivo.
 * `semLocal`: áreas de porte parecido na cidade, comparadas sem mexer no local.
 */
function ajustar(a, imovel, { semLocal = false } = {}) {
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
  if (a.temConstrucao) {
    if (!a.valorConstrucao) return { fora: 'Tem construção, e o valor dela não foi separado do terreno.' };
    const antes = v * a.area;
    if (a.valorConstrucao >= antes) return { fora: 'O valor da construção é maior que o preço todo.' };
    semConstrucao = (antes - a.valorConstrucao) / antes;
    passo('Construção', semConstrucao, `Tira R$ ${n0(a.valorConstrucao)} da construção para sobrar só o terreno.`);
  }

  passo('Tamanho', fatorArea(a.area, imovel.area),
    `${n0(a.area)} m² contra ${n0(imovel.area)} m²: área maior vale menos por m².`);

  // Localização: rua contra rua; sem a rua, a mediana do bairro, e fica avisado.
  let ruaIncerta = false;
  const { pgvLocal: deLa, pgvDaRuaDela: rua } = a, daqui = imovel.pgv.valor;
  if (semLocal) passo('Localização', 1, 'Compara o porte na cidade inteira, sem mexer no local.');
  else if (!rua && !imovel.pgv.porRua) passo('Localização', 1, 'Mesmo bairro.');
  else {
    if (!(deLa > 0) || !(daqui > 0)) return { fora: 'Sem valor da rua na planta da Prefeitura para comparar.' };
    const f = daqui / deLa;
    if (f < LOCAL || f > 1 / LOCAL) return { fora: `Local muito diferente: lá o m² é R$ ${n0(deLa)} na planta da Prefeitura, aqui é R$ ${n0(daqui)}.` };
    ruaIncerta = !rua;
    passo('Localização', f, rua
      ? a.outroEndereco
        ? `Anunciada em dois endereços: R$ ${n0(deLa)} por m² é a média das duas ruas; o seu imóvel, R$ ${n0(daqui)}.`
        : `A rua dela vale R$ ${n0(deLa)} por m² (${rua.origem}); o seu imóvel, R$ ${n0(daqui)}.`
      : `O anúncio não diz a rua. Usei R$ ${n0(deLa)} por m², ${imovel.pgvSemRua ? 'o valor que você definiu' : 'a mediana do bairro na planta da Prefeitura'}, contra R$ ${n0(daqui)} do seu imóvel.`);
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

const portePerto = (a, imovel) => a.area >= imovel.area * PORTE && a.area <= imovel.area / PORTE;

/** Área de porte parecido em outro bairro: serve se o local não for outro mercado. */
function motivoPorte(a, imovel) {
  if (!a.bairro) return 'Não diz o bairro.';
  if (normCidade(imovel.cidade) !== 'anapolis' || normBairro(a.bairro) === normBairro(imovel.bairro)) return null;
  const la = pgvVenal(centro(a.bairro)), aqui = pgvVenal(centro(imovel.bairro));
  if (!(la > 0) || !(aqui > 0)) return `Fica em outro bairro (${a.bairro}), sem base oficial para comparar os dois.`;
  if (la < aqui * BAIRRO_MIN || la > aqui / BAIRRO_MIN) return `Local muito diferente: ${a.bairro} vale R$ ${n0(la)} por m² na planta da Prefeitura, e ${imovel.bairro}, R$ ${n0(aqui)}.`;
  return null;
}

// Critério de Chauvenet: distância máxima da média, em desvios-padrão, para n dados.
const CHAUVENET = [0, 0, 0, 1.38, 1.54, 1.65, 1.73, 1.80, 1.86, 1.92, 1.96, 2.00, 2.04, 2.07, 2.10, 2.13, 2.15, 2.17, 2.20, 2.22, 2.24];

/**
 * Tira, uma por vez, a amostra que foge do conjunto: além do limite de Chauvenet E a
 * mais de 30% da média. Só o primeiro tiraria amostra boa de um conjunto muito parecido.
 */
function sanear(lista) {
  let dentro = [...lista];
  const fora = [];
  // Dois ou mais anúncios caros juntos esticam o desvio, e um esconde o outro. O valor do meio não se deixa puxar.
  const meio = dentro.length ? mediana(dentro.map((a) => a.exato)) : 0;
  for (const [longe, motivo] of [[(x) => x > meio * 2, 'mais que o dobro'], [(x) => x < meio / 2, 'menos da metade']]) {
    const saem = dentro.filter((a) => longe(a.exato));
    if (saem.length < 2 || dentro.length - saem.length < MIN_AMOSTRAS) continue;
    fora.push(...saem.map((a) => ({ ...a, motivo: `Fora da curva: ${motivo} do valor do meio dos terrenos do bairro.` })));
    dentro = dentro.filter((a) => !saem.includes(a));
  }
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

const CIDADES_VIZINHAS = ['Goianápolis', 'Goiânia', 'Abadiânia', 'Nerópolis', 'Silvânia', 'Leopoldo de Bulhões', 'Ouro Verde de Goiás', 'Petrolina de Goiás',
  'Pirenópolis', 'Alexânia', 'Terezópolis', 'Campo Limpo de Goiás', 'Gameleira', 'Senador Canedo', 'Aparecida de Goiânia', 'Bonfinópolis'];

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
    pgv: com.length
      ? { valor: com.reduce((x, f) => x + f.pgv * peso(f), 0) / soma, porRua: true }
      : { valor: doBairro, porRua: false },
  };
}

/** O que há no terreno: partes com uso e área, que pode ser aproximada. */
function lerPartes(b, folga) {
  return (Array.isArray(b.partes) ? b.partes : []).slice(0, 40).map((p) => {
    p = p && typeof p === 'object' ? p : {};
    const uso = PESO[p.uso] || TIPOS[p.uso] || p.uso === 'sala' ? p.uso : 'loja', area = num(p.area);
    return {
      uso, area, nome: String(p.nome || '').trim().slice(0, 60) || NOME[uso],
      min: num(p.min) || area * (1 - folga), max: num(p.max) || area * (1 + folga),
      rua: String(p.rua || '').trim().slice(0, 120), pgv: num(p.pgv),
      aluguelM2: num(p.aluguelM2) || null, areaAluguel: num(p.areaAluguel), areaAluguelFixa: p.areaAluguelFixa === true,
    };
  }).filter((p) => p.area);
}

function lerImovel(b = {}) {
  const informado = b.descontoOferta != null && b.descontoOferta !== '';
  // 0 a 20%: a faixa que o manual da SPU aceita para esse fator.
  const descontoOferta = informado ? limitar(Number(b.descontoOferta) || 0, 0, 20) / 100 : DESCONTO_OFERTA;
  const areaMedida = b.areaMedida === true;
  const im = {
    cidade: String(b.cidade || '').trim() || 'Anápolis',
    bairro: String(b.bairro || '').trim(),
    endereco: String(b.endereco || '').trim(),
    predio: String(b.predio || '').trim().slice(0, 80),   // nome do prédio, no apartamento
    descricao: String(b.descricao || '').trim().slice(0, 400),
    area: num(b.area),      // terreno; pode faltar em imóvel construído
    descontoOferta,
    descontoMotivo: String(b.descontoMotivo || '').slice(0, 160)
      || (informado ? 'Desconto que você definiu.' : 'Usa 10%, o desconto de praxe no mercado.'),
    pgvSemRua: num(b.pgvSemRua), areaMedida,
    folga: areaMedida ? 0 : porcento(b.folga, PADRAO.folga, 0, 50),
  };
  im.partes = lerPartes(b, im.folga / 100);
  im.finalidade = b.finalidade === 'aluguel' ? 'aluguel' : 'venda';
  // Casa e apartamento têm a conta deles; o resto é imóvel comercial.
  im.residencial = (im.partes.find((p) => TIPOS[p.uso]) || {}).uso || null;
  // Sala só tem conta de aluguel, e sozinha. Junto com loja, ela é andar.
  if (im.partes.some((p) => p.uso === 'sala') && !(im.finalidade === 'aluguel' && im.partes.every((p) => p.uso === 'sala'))) im.partes.forEach((p) => { if (p.uso === 'sala') p.uso = im.finalidade === 'aluguel' ? 'andar' : 'loja'; });
  if (im.residencial) im.partes = im.partes.filter((p) => p.uso === im.residencial);
  if (im.residencial === 'apartamento') im.area = 0;
  im.acabamento = POSICAO[b.acabamento] ? b.acabamento : 'medio';
  // A matrícula ou quem usa disse que há construção, e a área dela não foi informada.
  im.construcaoSemArea = b.construcaoSemArea === true && !im.partes.length;
  Object.assign(im, lerFrentes(b, im));
  im.partes.forEach((p) => { const r = p.rua ? pgvDaRua(p.rua, im.bairro, p.pgv, im) : null; p.pgv = p.pgv || (r ? r.valor : 0); });
  // Desnível, formato: o que só quem conhece o terreno sabe. O que você digita vence.
  // Com o valor da rua já na média das frentes, somar os 10% contaria a esquina duas vezes.
  const variasFrentes = im.frentes.length > 1 && !im.pgv.porRua;
  const digitou = b.ajusteImovel != null && b.ajusteImovel !== '' && Number.isFinite(Number(b.ajusteImovel));
  im.ajusteImovel = digitou ? limitar(Number(b.ajusteImovel), -ARBITRIO * 100, ARBITRIO * 100) : variasFrentes ? PADRAO.frentes : 0;
  im.ajusteMotivo = String(b.ajusteMotivo || '').trim().slice(0, 120) || (!digitou && variasFrentes ? `${im.frentes.length} frentes em área comercial` : '');
  im.construcoes = { resta: porcento(b.restaConstrucao, PADRAO.restaConstrucao, 5, 100) };
  im.pesos = {
    andar: porcento(b.pesoAndar, PADRAO.pesoAndar, 5, 100) / 100, galpao: porcento(b.pesoGalpao, PADRAO.pesoGalpao, 5, 100) / 100,
    cobertura: porcento(b.pesoCobertura, PADRAO.pesoCobertura, 0, 100) / 100,
  };
  im.renda = {
    aluguel: num(b.aluguel), estimado: b.aluguelEstimado === true, negociacao: PADRAO.negociacao,
    vacancia: porcento(b.vacancia, PADRAO.vacancia, 0, 60), taxa: porcento(b.taxa, PADRAO.taxa, 3, 20),
  };
  return im;
}

/** Uma comparação de terreno: as amostras, o valor por m² e até onde ele se sustenta. */
function comparar(id, amostras, imovel) {
  const n = amostras.length, v = amostras.map((a) => a.exato), falta = [], porte = id === 'porte';
  const [de, ate] = [n0(imovel.area * PORTE), n0(imovel.area / PORTE)];
  const metade = margem80(v), amplitude = metade * 2;
  const muitoAjuste = amostras.filter((a) => a.ajusteTotal < AJUSTE_POUCOS_DADOS[0] || a.ajusteTotal > AJUSTE_POUCOS_DADOS[1]).length;
  let situacao = 'preco';
  if (n < MIN_AMOSTRAS) {
    situacao = 'insuficiente';
    falta.push(porte ? `${n ? `Só ${n === 1 ? '1 área' : `${n} áreas`} de porte parecido na cidade` : 'Nenhuma área de porte parecido na cidade'}. São precisas ${MIN_AMOSTRAS}, de ${de} a ${ate} m².`
      : `${!n ? 'Nenhum terreno serve' : n === 1 ? 'Só 1 terreno serve' : `Só ${n} terrenos servem`} ${noBairroDe(imovel.bairro)}. São precisos ${MIN_AMOSTRAS} para uma faixa e ${MIN_PARA_PRECO} para um preço.`);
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
      falta.push(porte ? 'As áreas de porte parecido pedem preços espalhados demais para apontar um valor.' : 'Os preços dos terrenos do bairro estão espalhados demais para apontar um valor.');
    } else if (!porte && amplitude > AMPLITUDE.media && situacao === 'preco') {
      situacao = 'faixa';
      falta.push('Os preços dos terrenos do bairro ainda variam muito entre si.');
    }
  }
  const m2 = !n ? 0 : porte ? mediana(v) : media(v);
  return {
    id, nome: porte ? 'Áreas de porte parecido na cidade' : `Terrenos ${noBairroDe(imovel.bairro)}`,
    medida: porte ? 'Valor do meio' : 'Média', situacao, falta, n, m2: Math.round(m2), exato: m2, valor: arredondar(m2 * imovel.area),
    metade, amplitudePct: n > 1 ? Math.round(amplitude * 100) : null, entra: situacao !== 'insuficiente',
    amostras: amostras.sort((a, b) => a.exato - b.exato),
  };
}
const noBairroDe = (b) => `no bairro ${b.replace(/^bairro\s+/i, '')}`;

/** Preço do terreno: a média das comparações que se sustentam. */
function valorarTerreno(imovel, lista) {
  const fora = [], noBairro = [], noPorte = [];
  for (const a of lista) {
    const tamanho = motivoTamanho(a, imovel);
    if (tamanho) { fora.push({ ...a, motivo: tamanho }); continue; }
    const daqui = a.nivel === 0, perto = portePerto(a, imovel);
    if (!daqui && !perto) {
      fora.push({ ...a, motivo: a.bairro ? `Fica em outro bairro (${a.bairro}). De fora do bairro só servem áreas de ${n0(imovel.area * PORTE)} a ${n0(imovel.area / PORTE)} m².` : 'Não diz o bairro.' });
      continue;
    }
    const b = daqui ? ajustar(a, imovel) : { fora: 'Fica em outro bairro.' };
    const semPorte = perto ? motivoPorte(a, imovel) : 'Tamanho diferente.';
    const p = semPorte ? { fora: semPorte } : ajustar(a, imovel, { semLocal: true });
    if (!b.fora) noBairro.push({ ...a, ...b });
    if (!p.fora) noPorte.push({ ...a, ...p });
    if (b.fora && p.fora) fora.push({ ...a, motivo: daqui ? b.fora : p.fora });
  }
  // Com oferta que baste, área mais de dez vezes maior não fala deste terreno.
  const perto10 = noBairro.filter((a) => a.area <= imovel.area * LONGE);
  if (perto10.length >= MIN_PARA_PRECO && perto10.length < noBairro.length) {
    for (const a of noBairro.filter((x) => !perto10.includes(x))) fora.push({ ...a, motivo: `Tamanho muito diferente: ${n0(a.area)} m² contra ${n0(imovel.area)} m², e há ofertas mais parecidas no bairro.` });
    noBairro.splice(0, noBairro.length, ...perto10);
  }
  // Quem foge da curva do próprio bairro não serve em lugar nenhum.
  const s = sanear(noBairro), tirados = new Set(s.fora.map((a) => a.id));
  fora.unshift(...s.fora);

  const cb = comparar('bairro', s.dentro, imovel), cp = comparar('porte', noPorte.filter((a) => !tirados.has(a.id)), imovel);
  // As mesmas ofertas nas duas listas são uma comparação só.
  const iguais = cb.n === cp.n && cp.amostras.every((a) => cb.amostras.some((x) => x.id === a.id));
  if (iguais && cb.entra) cp.entra = false;
  const comparacoes = [cb, cp], entram = comparacoes.filter((c) => c.entra);
  const usadas = [...cb.amostras, ...cp.amostras.filter((a) => !cb.amostras.some((x) => x.id === a.id))];
  const n = usadas.length, parecidas = usadas.filter((a) => a.parecida).length, fechadas = usadas.filter((a) => a.natureza === 'fechado').length;
  // Preço que depende de um anúncio só não é firme: refaz a conta do bairro sem cada um deles.
  const doBairro = (l) => media(sanear(l).dentro.map((x) => x.exato));
  const instavel = cb.entra && noBairro.length > MIN_AMOSTRAS && noBairro.some((a) => Math.abs(doBairro(noBairro.filter((x) => x !== a)) / doBairro(noBairro) - 1) > UM_SO);
  const semRua = cb.amostras.filter((a) => a.ruaIncerta).length, muitasSemRua = semRua > cb.n / 2;

  // Cada trava que segurou o resultado vira uma frase do que falta.
  const falta = [];
  let situacao = !entram.length ? 'insuficiente' : entram.length === 2 ? 'preco' : entram[0].situacao;
  const soFaixa = () => { if (situacao === 'preco') situacao = 'faixa'; };
  comparacoes.forEach((c) => { if (!c.entra || entram.length < 2) falta.push(...c.falta); });
  const distancia = entram.length === 2 ? Math.max(cb.exato, cp.exato) / Math.min(cb.exato, cp.exato) : 1;
  if (situacao !== 'insuficiente') {
    if (n < MIN_PARA_PRECO) { soFaixa(); falta.push(`${MIN_PARA_PRECO - n === 1 ? 'Falta 1 terreno' : `Faltam ${MIN_PARA_PRECO - n} terrenos`} para sugerir um preço.`); }
    if (distancia > DISTANCIA[1]) soFaixa();
    if (distancia > DISTANCIA[0]) falta.push(`As duas comparações estão longe uma da outra: ${milhoes(cb.valor)} pelo bairro e ${milhoes(cp.valor)} pelo porte.`);
    if (s.fora.length > noBairro.length / 3) { soFaixa(); falta.push(`${s.fora.length} de ${noBairro.length} terrenos ficaram fora da curva: o mercado está pedindo preços muito diferentes.`); }
  }
  if (!parecidas) { soFaixa(); if (cp.n >= MIN_AMOSTRAS || !cp.falta.length) falta.push('Nenhuma amostra tem porte parecido.'); }
  if (instavel) falta.push('Tirar um anúncio só já muda o preço do bairro em mais de 10%. Busque mais ofertas antes de fechar o preço.');
  if (muitasSemRua) falta.push(`${semRua} de ${cb.n} terrenos do bairro não dizem a rua. Descubra a rua e corrija na amostra: é o que mais muda a conta.`);

  // Só preço pedido nunca chega a "alta": pretensão não é negócio.
  const confianca = situacao === 'insuficiente' ? 'insuficiente'
    : situacao === 'faixa' || parecidas < 2 || muitasSemRua || instavel || distancia > DISTANCIA[0] || (entram.length < 2 && !iguais) ? 'baixa'
      : n >= MIN_PARA_ALTA && entram.every((c) => c.metade * 2 <= AMPLITUDE.alta) && fechadas >= 3 ? 'alta' : 'media';

  const fImovel = 1 + imovel.ajusteImovel / 100, meio = entram.length ? media(entram.map((c) => c.exato)) : 0;
  const margem = entram.length === 2 ? Math.max(ARBITRIO, Math.abs(cb.exato - cp.exato) / 2 / meio) : Math.max(ARBITRIO, entram.length ? entram[0].metade : 1);
  const [baixo, centroM2, alto] = [1 - margem, 1, 1 + margem].map((x) => meio * x * fImovel), temPreco = situacao === 'preco';
  const total = (m2) => arredondar(m2 * imovel.area);
  return {
    situacao, confianca, falta, comparacoes, usadas, fora, parecidas, fechadas, semRua, exato: centroM2,
    m2: entram.length ? { minimo: Math.round(baixo), sugerido: temPreco ? Math.round(centroM2) : null, maximo: Math.round(alto) } : null,
    valor: entram.length ? { minimo: total(baixo), sugerido: temPreco ? total(centroM2) : null, maximo: total(alto) } : null,
  };
}

/**
 * O preço pode ir para o cliente? A regra fica no app para ninguém precisar lembrar em que bairro dá.
 * Terreno e casa: nos testes, loja e galpão mudaram demais de uma busca para outra. A regra da casa fica em residencial.js.
 */
function paraCliente(r, imovel, terrenos) {
  const nao = (motivo) => ({ pode: false, motivo });
  if (imovel.construcaoSemArea) return nao('Há construção no lote, e a área dela não entrou na conta.');
  if (r.construido && r.construido.alvo) {
    if (!r.valor || !r.valor.sugerido) return nao(r.valor ? 'A conta só chegou a uma faixa, sem um preço.' : 'Os anúncios não bastam para um preço.');
    return residencialParaCliente(r.construido, imovel);
  }
  if (r.partida !== 'terreno') return nao('O preço de imóvel comercial ainda muda muito de uma busca para outra.');
  if (!r.valor || !r.valor.sugerido) return nao(r.valor ? 'A conta só chegou a uma faixa, sem um preço.' : 'Os anúncios não bastam para um preço.');
  const n = r.terreno.comparacoes[0].n;
  if (n < NO_BAIRRO_PARA_CLIENTE) return nao(`${n === 1 ? 'Só 1 oferta do bairro entrou' : `Só ${n} ofertas do bairro entraram`} na conta. São precisas ${NO_BAIRRO_PARA_CLIENTE}.`);
  if (r.confianca === 'baixa') return nao('A confiança está baixa.');
  const base = r.terreno.exato, muda = Math.max(...r.terreno.usadas.map((a) => { const x = valorarTerreno(imovel, terrenos.filter((z) => z.id !== a.id)); return x.valor && x.valor.sugerido ? Math.abs(x.exato / base - 1) : 1; }));
  if (muda > FIRME) return nao(muda >= 1 ? 'Sem um dos anúncios, a conta não fecha.' : `Sem um dos anúncios, o preço muda ${n0(muda * 100)}%.`);
  return { pode: true, motivo: `São ${n} ofertas do bairro, e o preço quase não muda sem uma delas.` };
}

/** Parte do construído, e não do terreno: há construção que cubra ao menos 20% dele. */
function emConstruido(im) {
  const bruta = areaDe(im.partes);
  if (im.residencial || (im.finalidade === 'aluguel' && bruta > 0)) return true;
  return bruta > 0 && !(im.area && bruta < im.area * POUCA_CONSTRUCAO);
}

/**
 * @param imovel  { cidade, bairro, area (terreno), frentes: [{ rua, medida, pgv }],
 *                  partes: [{ nome, uso: 'loja'|'andar'|'galpao'|'cobertura', area, min, max }],
 *                  areaMedida, folga (%), aluguel (pago por mês), e os critérios de PADRAO }
 * @param amostras lista de { negocio: 'venda'|'aluguel', uso, area (terreno), construida, preco, fonte, url,
 *                  data, endereco, bairro, natureza: 'pedido'|'fechado', valorConstrucao, ... }
 * @returns { partida: 'terreno'|'construido', situacao, confianca, valor, m2, terreno, construido, usadas, fora, falta }
 */
function calcular(imovelBruto, amostrasBrutas, hoje = new Date()) {
  const imovel = lerImovel(imovelBruto);
  if (!imovel.bairro || !(imovel.area || imovel.partes.length)) return { erro: 'Informe o bairro e a área.' };
  const construida = emConstruido(imovel), alugar = imovel.finalidade === 'aluguel';
  if (alugar && !imovel.partes.length) return { erro: 'O aluguel é de casa, apartamento, loja ou galpão. Informe a área construída.' };

  // Fechado, digitado à mão, com rua e mais novo vêm antes: na repetição, fica o dado melhor.
  const peso = (a) => (a.natureza === 'fechado' ? 0 : a.origem === 'manual' ? 1 : a.endereco ? 2 : 3);
  const lista = (Array.isArray(amostrasBrutas) ? amostrasBrutas : []).slice(0, 400).map((a, i) => limparAmostra(a, i, imovel));
  conferirEnderecos(lista);
  lista.sort((a, b) => peso(a) - peso(b) || String(b.data || '').localeCompare(String(a.data || '')));
  const avisos = imovel.area ? juntarEnderecos(lista, imovel) : [];

  // Onde fica cada uma: 0 no bairro, 1 em bairro vizinho, 2 no resto da cidade com base oficial.
  const emAnapolis = normCidade(imovel.cidade) === 'anapolis';
  const vizinhos = emAnapolis ? getBairrosVizinhos(imovel.cidade, semAcento(imovel.bairro) === 'setor central' ? 'centro' : imovel.bairro, 12).map(normBairro) : [];
  const vistos = new Set(), comObra = lista.filter((a) => a.temConstrucao), fora = [], g = { terreno: [], pronto: [], aluguel: [] };
  for (const a of lista) {
    const motivo = motivoFora(a, imovel, vistos, hoje, comObra);
    if (motivo) { fora.push({ ...a, motivo }); continue; }
    const b = normBairro(a.bairro), aqui = b === normBairro(imovel.bairro), rua = pgvDaRua(a.endereco, a.bairro, a.pgv, imovel);
    a.pgvDaRuaDela = rua;
    a.pgvLocal = rua ? rua.valor : !emAnapolis || !b ? null : aqui && imovel.pgvSemRua ? imovel.pgvSemRua : pgvVenal(centro(a.bairro));
    a.ruaIncerta = !rua && imovel.pgv.porRua;
    a.nivel = aqui ? 0 : !(a.pgvLocal > 0) || !(imovel.pgv.valor > 0) ? null : vizinhos.includes(b) ? 1 : 2;
    g[grupo(a)].push(a);
  }

  const semUso = (l, motivo) => l.forEach((a) => fora.push({ ...a, motivo: typeof motivo === 'function' ? motivo(a) : motivo }));
  // Imóvel pronto com o valor da construção separado também fala do terreno.
  const terrenos = [...g.terreno, ...g.pronto.filter((a) => a.area && a.valorConstrucao)];
  const t = imovel.area && !alugar ? valorarTerreno(imovel, terrenos) : null;
  const saida = (r) => {
    const m2Bruto = (a) => (a.m2Bruto != null ? a.m2Bruto : areaDoAnuncio(a) ? Math.round((a.preco / areaDoAnuncio(a)) * (grupo(a) === 'aluguel' ? 100 : 1)) / (grupo(a) === 'aluguel' ? 100 : 1) : 0);
    const dentro = new Set(r.usadas.map((a) => a.id)), vista = new Set();
    r.fora = [...r.fora, ...fora].filter((a) => !dentro.has(a.id) && !vista.has(a.id) && vista.add(a.id)).map((a) => ({ ...a, m2Bruto: m2Bruto(a) }));
    r.falta = [...(imovel.construcaoSemArea ? ['O valor é só do lote. Há construção nele, e falta a área construída: digite para ela entrar na conta.'] : []), ...r.falta, ...avisos];
    r.contagem = { recebidas: lista.length, usadas: r.usadas.length, fora: r.fora.length, parecidas: r.usadas.filter((a) => a.parecida).length,
      fechadas: r.usadas.filter((a) => a.natureza === 'fechado').length, semRua: t ? t.semRua : 0, prontos: r.construido ? r.construido.n : 0, alugueis: r.usadas.filter((a) => a.negocio === 'aluguel').length };
    const v = r.usadas.filter((a) => (a.negocio === 'aluguel') === alugar).map((a) => a.m2Bruto);
    r.finalidade = imovel.finalidade;
    r.observado = v.length ? { minimo: Math.min(...v), maximo: Math.max(...v) } : null;
    r.cliente = paraCliente(r, imovel, terrenos);
    return r;
  };

  if (!construida) {
    semUso(g.pronto.filter((a) => !terrenos.includes(a)), 'Tem construção, e o valor dela não foi separado do terreno.');
    semUso(g.aluguel, 'É aluguel, e esta conta é de terreno.');
    // O pouco que há em pé soma o que resta do custo dele.
    const novo = custoNovo(imovel.partes), obra = novo * (imovel.construcoes.resta / 100), mais = (v) => (v == null ? null : arredondar(v + obra));
    const entram = t.comparacoes.filter((x) => x.entra), passos = entram.length > 1 || (obra && entram.length) ? entram.map((x) => ({ nome: x.nome, valor: x.valor,
      como: x.id === 'porte' ? `${x.n} áreas de metade a duas vezes este tamanho. É o valor do meio, para um anúncio fora da curva não puxar a conta.` : `Média de ${x.n} ofertas, ajustadas para negociação${imovel.pgv.porRua ? ', tamanho e rua' : ' e tamanho'}.` })) : [];
    if (passos.length && t.situacao === 'preco') {
      if (obra) passos.push({ nome: 'Construções usadas', valor: obra, como: `${n0(imovel.construcoes.resta)}% do que custaria fazer de novo. Cobrem pouco do terreno, por isso ele decide o preço.` });
      passos.push({ nome: 'Preço de referência', valor: mais(t.valor.sugerido), fim: true, como: `${entram.length > 1 ? 'Média das duas comparações' : 'Ofertas de terreno'}${obra ? ', mais as construções' : ''}.${imovel.ajusteImovel ? ` Inclui ${pct(1 + imovel.ajusteImovel / 100)}%${imovel.ajusteMotivo ? ` por ${imovel.ajusteMotivo}` : ''}.` : ''}` });
    }
    return saida({
      partida: 'terreno', passos, imovel, situacao: t.situacao, confianca: t.confianca, falta: t.falta, terreno: t, construido: null, m2: t.m2,
      obra: obra ? { novo: arredondar(novo), valor: arredondar(obra) } : null, comparacoes: t.comparacoes,
      valor: t.valor && t.situacao !== 'insuficiente' ? { minimo: mais(t.valor.minimo), sugerido: mais(t.valor.sugerido), maximo: mais(t.valor.maximo) } : null,
      usadas: t.usadas, fora: t.fora,
      metodo: 'O terreno é a média de duas comparações: a média das ofertas do bairro e o valor do meio das áreas de porte parecido na cidade. Os mínimos de amostras e os limites de ajuste seguem a NBR 14653-2. É estimativa por aproximação, não laudo.',
    });
  }

  const chao = t && t.situacao !== 'insuficiente' ? { situacao: t.situacao, m2: t.exato, valor: t.exato * imovel.area } : null, morar = imovel.residencial, fila = morar || alugar;   // a fila de ofertas serve venda de moradia e todo aluguel
  if (alugar) semUso([...g.pronto, ...g.terreno], 'É venda, e esta conta é de aluguel.');
  else if (morar) semUso(g.aluguel, 'É aluguel, e esta conta usa só vendas.');
  const c = fila ? valorarResidencial(imovel, alugar ? g.aluguel : g.pronto, chao) : valorarConstruido(imovel, g.pronto, g.aluguel, chao);
  const doAluguel = c.aluguel && !c.aluguel.informado ? Object.values(c.aluguel.usos).flatMap((u) => u.amostras) : [];
  if (c.alugueisLidos) semUso(c.alugueisLidos.filter((a) => !doAluguel.some((x) => x.id === a.id)), c.aluguel && c.aluguel.informado ? 'Não precisou: a conta usa o aluguel que você informou.' : c.aluguelSolto ? 'Fora da conta: os aluguéis pedem preços muito diferentes entre si.' : (a) => (doAluguel.some((x) => x.uso === a.uso) ? 'Fica em outro bairro, e os aluguéis mais perto já bastam.' : 'Serve, mas são precisos 5 anúncios do mesmo uso para fechar a conta do aluguel.'));
  const m2De = (v) => (alugar ? Math.round(v * 100) / 100 : Math.round(v));
  return saida({
    partida: 'construido', passos: fila ? passosResidencial(c, imovel) : passosDe(c, imovel), imovel, situacao: c.situacao, confianca: c.confianca, valor: c.valor, construido: c, comparacoes: t ? t.comparacoes : [],
    terreno: t && t.situacao !== 'insuficiente' ? t : null, obra: null, falta: c.avisos,
    m2: c.valor ? { minimo: m2De(c.valor.minimo / c.bruta), sugerido: c.valor.sugerido && m2De(c.valor.sugerido / c.bruta), maximo: m2De(c.valor.maximo / c.bruta) } : null,
    usadas: [...c.amostras, ...doAluguel, ...(t && t.situacao !== 'insuficiente' ? t.usadas.filter((a) => !c.amostras.some((x) => x.id === a.id)) : [])],
    fora: [...c.fora.filter((a) => !(a.area && a.valorConstrucao)), ...(t ? t.fora : alugar ? [] : terrenos.map((a) => ({ ...a, motivo: 'Terreno: serve só para conferir, quando você informa a área do seu.' }))), ...c.fora],
    metodo: alugar ? `O aluguel sai dos anúncios de ${ALVOS[c.alvo].um} para alugar, de tamanho parecido, ${morar ? 'na posição que o acabamento indica entre o mais barato e o mais caro por m²' : 'pelo valor do meio por m²'}. É estimativa por aproximação, não laudo.`
      : morar ? `O valor sai das ofertas de ${TIPOS[morar].um} de tamanho parecido, na posição que o acabamento indica entre a mais barata e a mais cara por m². É estimativa por aproximação, não laudo.`
      : (c.prontos && !c.aluguel ? 'O valor é o do meio dos imóveis prontos à venda.' : 'O valor é a média de duas contas: o valor do meio dos imóveis prontos à venda e o que o aluguel sustenta.') + ' O terreno com o custo da construção usada é só conferência. É estimativa por aproximação, não laudo.',
  });
}

module.exports = { PADRAO, CUSTO, NOME, calcular, lerImovel, emConstruido, TIPOS, ALVOS, porM2, fatorArea, normBairro, milhoes, MIN_AMOSTRAS, MIN_PARA_PRECO };
