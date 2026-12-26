const test = require('node:test');
const assert = require('node:assert/strict');
const { lerPesquisa } = require('../src/data/buscaAmostras');

const IM = { cidade: 'Anápolis', bairro: 'Centro', area: 4900, base: 'terreno' };

test('pesquisa: só é conferível o link que a própria pesquisa citou', () => {
  const texto = '```json\n{"amostras":[' +
    '{"url":"https://www.exemplo.com/a?x=1","bairro":"Centro","area":1000,"preco":900000},' +
    '{"url":"https://www.exemplo.com/inventado","bairro":"Centro","area":1200,"preco":900000},' +
    '{"bairro":"Centro","area":0,"preco":900000}]}\n```';
  const r = lerPesquisa({ texto, fontes: [], resultados: [{ url: 'https://www.exemplo.com/a/', atualizado: '2026-11-02' }] }, IM);
  assert.equal(r.length, 2);
  assert.deepEqual([r[0].semProva, r[0].data, r[0].fonte], [false, '2026-11-02', 'exemplo.com']);
  assert.equal(r[1].semProva, true);
});

test('pesquisa: resposta sem JSON vira erro legível, não amostra', () => {
  assert.throws(() => lerPesquisa({ texto: 'Não encontrei anúncios.' }, IM), /sem lista/);
});

const { lerPaginas, paginasUteis, estaEscrito } = require('../src/data/buscaAmostras');
const { calcular } = require('../src/data/amostragem');

test('páginas: só entra número que está escrito, e uma lista rende vários anúncios', () => {
  const paginas = paginasUteis([
    { url: 'https://www.exemplo.com/lista?p=1', titulo: 'Lista', data: '2026-12-01', texto: 'Terreno Centro 2.000 m² R$ 2.500.000 | Área Centro 1.500 m² R$ 1,8 milhão | Lote 360 m² R$ 220.000' },
    { url: 'https://www.exemplo.com/lista', titulo: 'Repetida', texto: 'R$ 10 e 10 m²' },
    { url: 'https://www.exemplo.com/guia', titulo: 'Guia', texto: 'Como comprar terreno' },
  ]);
  assert.equal(paginas.length, 1);
  const ad = (area, preco, p = 1) => ({ p, area, preco, bairro: 'Centro', cidade: 'Anápolis', titulo: 'Terreno' });
  const r = lerPaginas(JSON.stringify({ amostras: [ad(2000, 2500000), ad(1500, 1800000), ad(360, 220000), ad(3000, 2500000), ad(900, 900000, 7)] }), paginas, IM);
  assert.deepEqual(r.map((a) => a.semProva), [false, false, false, true]);
  assert.ok(r.every((a) => a.paginaLista));
  const c = calcular({ bairro: 'Centro', cidade: 'Anápolis', area: 4900 }, r, new Date('2026-12-26T12:00:00Z'));
  assert.ok(!c.fora.some((a) => /Repetida/.test(a.motivo)));
  assert.ok(c.fora.some((a) => /não aparece escrito/.test(a.motivo)));
});

test('número escrito: aceita os jeitos brasileiros e não confunde com pedaço de outro', () => {
  for (const [t, n] of [['R$ 1.250.000,00', 1250000], ['R$1250000', 1250000], ['por 1,25 milhão', 1250000], ['2.000m²', 2000], ['484,52 m²', 484.52]]) assert.ok(estaEscrito(t, n), t);
  for (const [t, n] of [['R$ 12.000.000', 2000], ['2.000.000', 2000], ['12000', 2000], ['20001', 2000]]) assert.ok(!estaEscrito(t, n), t);
});
