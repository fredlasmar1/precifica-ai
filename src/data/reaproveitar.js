/**
 * REAPROVEITAR — os anúncios que o app já pagou para buscar servem de novo.
 *
 * Cada busca fica guardada com os links (`amostragem_buscas`). Um anúncio lido há até 30
 * dias entra na conta sem nova pesquisa e sem nova leitura. O prazo conta do dia em que a
 * página foi lida (`visto`), e não de quando a conta foi refeita: usar de novo não renova.
 *
 * Duas economias:
 *   1. o grupo inteiro não é pesquisado quando o que há guardado já basta, ou quando o
 *      mesmo bairro, com tamanho parecido, foi pesquisado há menos de uma semana;
 *   2. quando é pesquisado, a página já lida não volta para a IA, que é a parte cara.
 *
 * Módulo puro: não acessa rede nem banco.
 */
const { normBairro } = require('./amostragem');
const { getBairrosVizinhos } = require('./bairros');

const DIAS = 30;            // validade de um anúncio lido
const DIAS_LISTA = 7;       // página com vários anúncios muda toda semana
const DIAS_BUSCA = 7;       // bairro fraco: não paga de novo na mesma semana pelo mesmo resultado
const MAXIMO = 120;         // por grupo, para a lista da tela não crescer sem fim
const MORAR = ['casa', 'apartamento'];

const semBarra = (u) => String(u || '').split(/[?#]/)[0].replace(/\/+$/, '');
const dia = (d) => new Date(d).toISOString().slice(0, 10);
const diasDesde = (d, hoje) => (hoje - new Date(d)) / 864e5;

/** De que conversa o anúncio é: venda de casa, aluguel comercial, terreno… */
function assuntoDe(a) {
  const que = MORAR.includes(a.uso) ? a.uso : 'comercial';
  if (a.negocio === 'aluguel') return `aluguel:${que}`;
  return a.uso === 'terreno' || (!a.uso && !a.construida) ? 'terreno' : `venda:${que}`;
}
const assuntoDoGrupo = (grupo, im) => (grupo === 'terreno' ? 'terreno' : `${grupo}:${im.residencial || 'comercial'}`);

/** O que identifica um anúncio entre duas buscas. Página de lista traz vários com o mesmo link. */
const chaveDe = (a) => `${assuntoDe(a)}|${semBarra(a.url)}${a.url && !a.paginaLista ? '' : `|${a.construida || a.area}|${a.preco}`}`;

const areaDe = (imovel, grupo) => (grupo === 'terreno' ? Number(imovel.area) || 0 : (imovel.partes || []).reduce((s, p) => s + (Number(p.area) || 0), 0));

/**
 * @param buscas  linhas de amostragem_buscas, da mais nova para a mais velha
 * @param im      imóvel preparado por paraBusca
 * @returns { anuncios, procurada } os que servem de novo e o dia da última pesquisa igual (ou null)
 */
function guardados(buscas, im, grupo, hoje = new Date()) {
  const assunto = assuntoDoGrupo(grupo, im), aqui = normBairro(im.bairro), area = grupo === 'terreno' ? im.area : im.bruta;
  const perto = new Set([aqui, ...(grupo === 'terreno' ? [] : getBairrosVizinhos(im.cidade, im.bairro, 12).map(normBairro))]);
  const vistos = new Map();
  let procurada = null;
  for (const b of buscas || []) {
    const daqui = normBairro(b.bairro) === aqui, quando = dia(b.criado_em);
    let leuAgora = false;
    for (const a of Array.isArray(b.amostras) ? b.amostras : []) {
      // O que veio de um levantamento entra por levantamento.js, enquanto ele estiver no app.
      if (a.lote || a.origem !== 'busca' || assuntoDe(a) !== assunto) continue;
      const visto = a.visto || quando;
      if (visto === quando) leuAgora = true;
      // De busca feita em outro bairro só vem o que fica aqui, ou nos vizinhos: o resto mudaria a mistura da cidade.
      if (diasDesde(visto, hoje) > DIAS || !(daqui || perto.has(normBairro(a.bairro)))) continue;
      const k = chaveDe(a), antes = vistos.get(k);
      if (!antes || visto > antes.visto) vistos.set(k, { ...a, visto });
    }
    const outra = areaDe(b.imovel || {}, grupo);
    if (daqui && leuAgora && outra >= area / 2 && outra <= area * 2 && (!procurada || quando > procurada)) procurada = quando;
  }
  const longe = (a) => (normBairro(a.bairro) === aqui ? 0 : 10) + Math.abs(Math.log((a.construida || a.area || 1) / (area || 1)));
  const anuncios = [...vistos.values()].sort((a, b) => longe(a) - longe(b)).slice(0, MAXIMO);
  return { anuncios, procurada };
}

const recente = (procurada, hoje = new Date()) => !!procurada && diasDesde(procurada, hoje) <= DIAS_BUSCA;

/** Páginas que não precisam ser lidas de novo. Anúncio sem prova volta para a leitura. */
function paginasLidas(anuncios, hoje = new Date()) {
  const s = new Set();
  for (const a of anuncios) if (a.url && !a.semProva && diasDesde(a.visto, hoje) <= (a.paginaLista ? DIAS_LISTA : DIAS)) s.add(semBarra(a.url));
  return s;
}

/** Junta os novos com os guardados. O novo vence o velho do mesmo anúncio. */
function juntar(novos, antigos) {
  const tem = new Set(novos.map(chaveDe));
  return [...novos, ...antigos.filter((a) => !tem.has(chaveDe(a)))];
}

module.exports = { DIAS, DIAS_BUSCA, assuntoDe, assuntoDoGrupo, chaveDe, guardados, recente, paginasLidas, juntar, semBarra };
