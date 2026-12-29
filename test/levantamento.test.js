const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../src/data/levantamento');
const { calcular, lerImovel } = require('../src/data/amostragem');
const { guardados } = require('../src/data/reaproveitar');
const { buscarAmostras } = require('../src/data/buscaAmostras');

// Todos os anúncios daqui são inventados.
const HOJE = new Date('2026-12-29T12:00:00Z');
const linha = (x = {}) => ({ bairro: 'Centro', tipo: 'Sala', m2: 40, aluguel: 1500, fonte: 'exemplo.com.br', lido: '2026-12-28', link: `https://exemplo.com.br/${Math.round((x.m2 || 40) * 100)}-${x.aluguel || 1500}`, ...x });
const arquivo = (anuncios) => ({ nome: 'Teste', cidade: 'Anápolis', anuncios });
const imovel = (uso, area, bairro = 'Centro', finalidade = 'aluguel') => ({ cidade: 'Anápolis', bairro, finalidade, partes: [{ uso, area }] });
const paraBusca = (x) => { const im = lerImovel(x), uso = im.partes[0].uso; return { ...im, bruta: x.partes[0].area, soSala: uso === 'sala', soGalpao: uso === 'galpao' }; };

test('arquivo: tipos e bairros viram os do app, com fonte e dia da leitura em cada anúncio', () => {
  const r = L.ler(arquivo([linha(), linha({ tipo: 'Studio ou kitnet', publicado: '2026-08-28' }), linha({ tipo: 'Casa comercial' }), linha({ tipo: 'Galpão' }), linha({ tipo: 'Lote ou área' })]), HOJE);
  assert.deepEqual(r.anuncios.map((a) => a.uso), ['sala', 'apartamento', 'loja', 'galpao', 'terreno']);
  assert.ok(r.anuncios.every((a) => a.visto === '2026-12-28' && a.fonte === 'exemplo.com.br' && a.url && a.lote && a.negocio === 'aluguel'));
  assert.equal(r.anuncios[1].data, '2026-08-28');
  assert.equal(r.lidoEm, '2026-12-28');
});

test('arquivo com uma linha errada não entra pela metade', () => {
  for (const [x, falta] of [[{ tipo: 'Barco' }, 'o tipo'], [{ bairro: '' }, 'o bairro'], [{ m2: 0 }, 'a área'], [{ aluguel: null }, 'o aluguel'], [{ lido: '2027-03-01' }, 'o dia'], [{ link: 'javascript:alert(1)' }, 'o link']]) {
    const r = L.ler(arquivo([linha(), linha(x)]), HOJE);
    assert.match(r.erro, new RegExp(`anúncio 2.*${falta}`));
  }
  assert.ok(L.ler(null).erro && L.ler({ anuncios: [] }).erro);
});

test('sem senha no app, só entra o arquivo conferido', () => {
  const { assinatura } = L.ler(arquivo([linha()]), HOJE), { assinatura: outra } = L.ler(arquivo([linha({ aluguel: 9000 })]), HOJE);
  assert.equal(L.podeEntrar(assinatura, false, new Set([assinatura])), true);
  assert.equal(L.podeEntrar(outra, false, new Set([assinatura])), false);
  assert.equal(L.podeEntrar(outra, true), true);
});

test('só o aluguel usa, só o mesmo tipo, e o anúncio vence 30 dias depois de lido', () => {
  const l = [L.ler(arquivo([linha(), linha({ tipo: 'Loja ou ponto' }), linha({ bairro: 'Vila Jaiara', m2: 41 }), linha({ m2: 42, lido: '2026-11-20' }), linha({ tipo: 'Casa', m2: 100 }), linha({ tipo: 'Casa', m2: 101, bairro: 'Vila Jaiara' })]), HOJE)];
  const sala = L.paraConta(l, paraBusca(imovel('sala', 40)), 'aluguel', HOJE);
  assert.deepEqual(sala.map((a) => [a.bairro, a.construida]), [['Centro', 40], ['Vila Jaiara', 41]]);
  assert.equal(L.paraConta(l, paraBusca(imovel('sala', 40)), 'aluguel', new Date('2027-01-28T12:00:00Z')).length, 0);
  assert.equal(L.paraConta(l, paraBusca(imovel('casa', 100)), 'aluguel', HOJE).length, 1, 'casa não vem do outro lado da cidade');
  assert.equal(L.paraConta(l, paraBusca(imovel('loja', 40, 'Centro', 'venda')), 'aluguel', HOJE).length, 0, 'a venda não muda');
});

test('tirado do app, o levantamento não volta por uma busca guardada', () => {
  const { anuncios } = L.ler(arquivo([linha({ tipo: 'Apartamento', m2: 60 })]), HOJE), busca = { criado_em: HOJE, bairro: 'Centro', imovel: {}, amostras: [...anuncios, { ...anuncios[0], lote: undefined, origem: 'busca', url: 'https://exemplo.com.br/outro' }] };
  const r = guardados([busca], paraBusca(imovel('apartamento', 60)), 'aluguel', HOJE);
  assert.deepEqual(r.anuncios.map((a) => a.url), ['https://exemplo.com.br/outro']);
});

test('com o levantamento bastando no bairro, a busca não gasta', async (t) => {
  const db = require('../src/data/database'), perplexity = require('../src/data/perplexity'), antes = { ...db }, buscar = perplexity.buscarPaginas;
  const hoje = new Date().toISOString().slice(0, 10), lista = Array.from({ length: 9 }, (_, i) => linha({ m2: 36 + i, aluguel: 1400 + i * 20, lido: hoje }));
  let pagas = 0;
  Object.assign(db, { buscarFechamentos: async () => [], buscasRecentes: async () => [], levantamentosAtivos: async () => [L.ler(arquivo(lista))] });
  perplexity.buscarPaginas = async () => { pagas += 1; return []; };
  t.after(() => { Object.assign(db, antes); perplexity.buscarPaginas = buscar; });
  const x = imovel('sala', 40), r = await buscarAmostras(lerImovel(x), { bruto: x });
  assert.equal(pagas, 0);
  assert.equal(r.amostras.length, 9);
  assert.equal(r.reuso.semBusca, true);
});

const anuncio = (uso, bairro, m2, i, area = 100) => ({ id: `${uso}${bairro}${i}`, origem: 'levantamento', negocio: 'aluguel', natureza: 'fechado', uso, bairro, cidade: 'Anápolis', construida: area + i, preco: Math.round(m2 * (area + i)), url: `https://exemplo.com.br/${uso}/${bairro}/${i}`, data: null });

test('sala tem conta própria no aluguel, e junto com loja vira andar', () => {
  const l = [30, 31, 32, 33, 34, 35, 36, 37].map((m, i) => anuncio('sala', 'Centro', m, i, 40));
  const r = calcular(imovel('sala', 40), [...l, ...[90, 91, 92].map((m, i) => anuncio('loja', 'Centro', m, i, 40))], HOJE);
  assert.equal(r.construido.alvo, 'sala');
  assert.equal(r.construido.n, 8);
  assert.equal(r.cliente.pode, false);
  assert.deepEqual(lerImovel({ ...imovel('sala', 40), partes: [{ uso: 'sala', area: 40 }, { uso: 'loja', area: 80 }] }).partes.map((p) => p.uso), ['andar', 'loja']);
  assert.equal(lerImovel(imovel('sala', 40, 'Centro', 'venda')).partes[0].uso, 'loja');
});

test('galpão com poucos no bairro: dezenas de fora não calam os de lá', () => {
  const daqui = [20, 21, 22, 23].map((m, i) => anuncio('galpao', 'Vila Industrial', m, i, 300)), fora = Array.from({ length: 30 }, (_, i) => anuncio('galpao', 'Jundiaí', 14 + (i % 3), i, 300));
  const r = calcular(imovel('galpao', 300, 'Vila Industrial'), [...daqui, ...fora], HOJE), m2 = r.construido.prontos.m2;
  assert.equal(r.construido.doBairro, 4);
  assert.ok(m2 > 17.5 && m2 < 21, `m² de ${m2}`);
  assert.equal(r.confianca, 'baixa');
});

// ── A tela da lista: sem senha no app, ninguém tira e ninguém põe outra ────
test('sem senha no app, a lista não sai e outra não entra; com a senha, sim', async () => {
  const caminho = require.resolve('../src/data/database'), antes = require.cache[caminho], senha = process.env.APP_SENHA, chave = process.env.API_KEY, apagados = [], guardados = [];
  require.cache[caminho] = { id: caminho, filename: caminho, loaded: true, exports: { apagarLevantamento: async (id) => { apagados.push(id); return { id }; }, salvarLevantamento: async (l) => { guardados.push(l.nome); return { id: 1 }; }, listarLevantamentos: async () => [] } };
  const rotas = require('../src/routes/amostragem').stack.map((c) => c.route).filter((r) => r && r.path.startsWith('/levantamentos'));
  const chamar = async (metodo, req) => {
    const h = rotas.find((r) => r.methods[metodo]).stack[0].handle, r = { s: 200, status(s) { r.s = s; return r; }, json(d) { r.d = d; return r; } };
    await h({ headers: {}, params: {}, body: {}, get: () => undefined, ...req }, r); return r;
  };
  try {
    delete process.env.APP_SENHA; delete process.env.API_KEY;
    assert.equal((await chamar('delete', { params: { id: '1' } })).s, 403);
    assert.equal((await chamar('post', { body: { arquivo: arquivo([linha()]) } })).s, 403);
    assert.equal((await chamar('get')).d.podeTirar, false);
    assert.deepEqual([apagados, guardados], [[], []]);
    process.env.APP_SENHA = 'so-do-teste';
    assert.equal((await chamar('delete', { params: { id: '1' } })).s, 403, 'senha criada, mas ninguém entrou');
    let cookie; const app = { get() {}, use() {}, post(p, f) { if (p === '/api/login') f({ headers: {}, ip: 't', body: { senha: 'so-do-teste' } }, { append: (_, v) => { cookie = v.split(';')[0]; }, json() {} }); } };
    require('../src/auth').instalar(app);
    assert.equal((await chamar('delete', { headers: { cookie }, params: { id: '1' } })).s, 200);
    assert.equal((await chamar('post', { headers: { cookie }, body: { arquivo: arquivo([linha()]) } })).s, 200);
    assert.deepEqual([apagados, guardados], [[1], ['Teste']]);
  } finally {
    if (antes) require.cache[caminho] = antes; else delete require.cache[caminho];
    for (const [k, v] of [['APP_SENHA', senha], ['API_KEY', chave]]) if (v == null) delete process.env[k]; else process.env[k] = v;
  }
});

test('JK e JK Nova Capital são o mesmo bairro na lista, sem mexer na venda', () => {
  const l = [L.ler(arquivo([linha({ bairro: 'JK Nova Capital' })]), HOJE)];
  assert.equal(L.paraConta(l, paraBusca(imovel('sala', 40, 'JK')), 'aluguel', HOJE)[0].bairro, 'JK');
  assert.equal(L.paraConta(l, paraBusca(imovel('sala', 40, 'JK Nova Capital')), 'aluguel', HOJE)[0].bairro, 'JK Nova Capital');
  assert.notEqual(require('../src/data/amostragem').normBairro('JK'), 'jk nova capital');
});
