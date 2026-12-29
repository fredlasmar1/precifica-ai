/**
 * LEVANTAMENTO — uma lista de aluguéis anunciados, lida de uma vez, que o app usa como os outros anúncios.
 *
 * A busca paga lê um bairro por vez. O levantamento é lido fora do app, sem busca paga, e entra
 * inteiro por um arquivo. A lista não fica neste repositório, que é público: quem publica envia o
 * arquivo na tela /levantamentos.html, e ele fica só no banco.
 *
 * Cada anúncio guarda a fonte, o link e o dia em que foi lido, e vence como os da busca: 30 dias
 * depois da leitura ele para de entrar na conta. Tirar o levantamento do app apaga a linha dele, e
 * nenhuma busca guardada o traz de volta (reaproveitar.js pula o que tem `lote`).
 *
 * Módulo puro: não acessa rede nem banco.
 */
const crypto = require('crypto');
const { normBairro } = require('./amostragem');
const { getBairrosVizinhos } = require('./bairros');

const DIAS = 30, MAX_ANUNCIOS = 3000, MAX_CONTA = 120;
// Os nomes da planilha e os do app. Kitnet é apartamento, e casa comercial é loja, como na leitura das buscas.
// Prédio inteiro e lote ficam guardados, mas o app ainda não tem conta de aluguel para eles.
const USO = { 'Loja ou ponto': 'loja', 'Casa comercial': 'loja', Sala: 'sala', Galpão: 'galpao', Prédio: 'predio', Casa: 'casa', Apartamento: 'apartamento', 'Studio ou kitnet': 'apartamento', 'Lote ou área': 'terreno' };
// Sem senha no app, qualquer um com o link poderia pôr preço falso na conta. Então, sem senha, só entra o arquivo conferido aqui.
const CONHECIDOS = new Set(['ba8bd664c5d0e1a299380365ffa03b6cc59221685629601818184a05b74f2ba6']);   // aluguéis de Anápolis, lidos em 28/12/2026

const texto = (v, max) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);
const numero = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0);
const dia = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) && !Number.isNaN(Date.parse(v)) ? String(v) : null);
const assinaturaDe = (arquivo) => crypto.createHash('sha256').update(JSON.stringify(arquivo)).digest('hex');

// "JK" e "JK Nova Capital" são o mesmo bairro. A troca vale só para a lista: em normBairro ela mudaria preço de venda.
const bairroDe = (b) => normBairro(b).replace(/^jk$/, 'jk nova capital');

/** Confere o arquivo inteiro antes de guardar: uma linha errada recusa tudo, para nunca entrar pela metade. */
function ler(arquivo, hoje = new Date()) {
  const a = arquivo && typeof arquivo === 'object' ? arquivo : {}, linhas = Array.isArray(a.anuncios) ? a.anuncios : [];
  if (!linhas.length) return { erro: 'O arquivo não tem anúncios.' };
  if (linhas.length > MAX_ANUNCIOS) return { erro: `São no máximo ${MAX_ANUNCIOS} anúncios por arquivo.` };
  const amanha = new Date(+hoje + 864e5).toISOString().slice(0, 10), assinatura = assinaturaDe(arquivo), anuncios = [];
  for (const [i, x] of linhas.entries()) {
    const l = x && typeof x === 'object' ? x : {}, uso = USO[l.tipo], area = numero(l.m2), preco = numero(l.aluguel), lido = dia(l.lido), bairro = texto(l.bairro, 80), url = String(l.link || '').trim();
    const falta = !uso ? 'o tipo' : !bairro ? 'o bairro' : !area ? 'a área' : !preco ? 'o aluguel' : !lido || lido > amanha ? 'o dia da leitura' : !/^https?:\/\/\S+$/i.test(url) ? 'o link' : null;
    if (falta) return { erro: `No anúncio ${i + 1}, falta ou está errado ${falta}.` };
    anuncios.push({ id: `l${i + 1}`, lote: assinatura.slice(0, 12), origem: 'levantamento', negocio: 'aluguel', natureza: 'pedido', uso, bairro, cidade: texto(a.cidade, 80) || 'Anápolis',
      ...(uso === 'terreno' ? { construida: 0, area } : { construida: area, area: 0 }), preco, fonte: texto(l.fonte, 80), url: url.slice(0, 500), endereco: texto(l.endereco, 160), titulo: '',
      data: dia(l.publicado), visto: lido, paginaLida: true, paginaLista: l.lista === true, condominio: l.condominio === true });
  }
  return { assinatura, nome: texto(a.nome, 120) || 'Levantamento de aluguéis', cidade: texto(a.cidade, 80) || 'Anápolis', lidoEm: anuncios.map((x) => x.visto).sort().pop(), anuncios };
}

/** Quem entrou com a senha manda qualquer lista. Sem senha no app, só entra a conferida. */
const podeEntrar = (assinatura, daEquipe, conhecidos = CONHECIDOS) => daEquipe || conhecidos.has(assinatura);

/**
 * @param levantamentos  linhas do banco, com `anuncios`
 * @param im             imóvel preparado por paraBusca (buscaAmostras.js)
 * @returns os anúncios de aluguel que servem a este imóvel, os do bairro primeiro
 */
function paraConta(levantamentos, im, grupo, hoje = new Date()) {
  // Na venda comercial o aluguel é a segunda conta, medida só com as buscas: o levantamento não entra nela.
  if (grupo !== 'aluguel' || im.finalidade !== 'aluguel') return [];
  const uso = im.residencial || (im.soSala ? 'sala' : im.soGalpao ? 'galpao' : 'loja'), aqui = bairroDe(im.bairro), vizinhos = new Set(getBairrosVizinhos(im.cidade, im.bairro, 12).map(bairroDe));
  // Casa e apartamento só se comparam no bairro e nos vizinhos. Comercial é pouco: a conta decide se precisa da cidade.
  const nivel = (a) => { const b = bairroDe(a.bairro); return b === aqui ? 0 : vizinhos.has(b) ? 1 : 2; };
  const longe = (a) => nivel(a) * 10 + Math.abs(Math.log((a.construida || a.area) / (im.bruta || 1)));
  return (levantamentos || []).flatMap((l) => (Array.isArray(l.anuncios) ? l.anuncios : []))
    .filter((a) => a.uso === uso && (hoje - new Date(a.visto)) / 864e5 <= DIAS && (nivel(a) < 2 || !im.residencial))
    .sort((a, b) => longe(a) - longe(b)).slice(0, MAX_CONTA)
    .map((a) => (nivel(a) === 0 && normBairro(a.bairro) !== normBairro(im.bairro) ? { ...a, bairro: im.bairro } : a));
}

module.exports = { DIAS, USO, CONHECIDOS, assinaturaDe, ler, podeEntrar, paraConta };
