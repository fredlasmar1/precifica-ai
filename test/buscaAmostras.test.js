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
