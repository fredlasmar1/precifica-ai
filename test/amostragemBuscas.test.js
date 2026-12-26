const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');

// Banco e busca de mentira: o teste vê o que a rota guarda e o que devolve.
const rotas = {}, guardadas = [];
let banco = true, achados = [];
const troca = {
  express: { Router: () => { const r = {}; for (const m of ['get', 'post', 'delete']) r[m] = (c, f) => { rotas[`${m} ${c}`] = f; }; return r; } },
  '../data/buscaAmostras': { buscarAmostras: async () => ({ amostras: achados, fontes: [{ nome: 'Pesquisa na internet', ok: true, n: achados.length }], desconto: null }) },
  '../data/database': {
    salvarBuscaAmostras: async (b) => (banco ? { id: guardadas.push(b) } : null),
    listarBuscasAmostras: async () => guardadas.map((b, i) => ({ id: i + 1, anuncios: b.amostras.length })),
    abrirBuscaAmostras: async (id) => guardadas[id - 1] || null,
  },
};
const original = Module._load;
Module._load = function (nome, ...r) { return troca[nome] || original.call(this, nome, ...r); };
require('../src/routes/amostragem');
const chamar = async (rota, req) => { const res = { http: 200, status(c) { this.http = c; return this; }, json(v) { this.corpo = v; return this; } }; await rotas[rota](req, res); return res; };

test('cada busca guarda todos os anúncios com link, e dá para abrir depois', async () => {
  achados = [{ url: 'https://exemplo.com/1', area: 4000, preco: 4e6 }, { url: 'https://exemplo.com/2', area: 10, preco: 1, semProva: true }];
  const r = await chamar('post /amostragem/buscar', { body: { imovel: { bairro: ' Centro ', area: 4900, aluguel: 1000 } } });
  assert.equal(r.corpo.guardada, true);
  assert.deepEqual(guardadas[0].amostras, achados);
  assert.deepEqual([guardadas[0].imovel.bairro, guardadas[0].imovel.aluguel], ['Centro', 1000]);
  assert.deepEqual((await chamar('get /amostragem/buscas', {})).corpo, [{ id: 1, anuncios: 2 }]);
  assert.equal((await chamar('get /amostragem/buscas/:id', { params: { id: '1' } })).corpo.amostras[0].url, 'https://exemplo.com/1');
});

test('banco fora do ar não perde a busca, e busca vazia não é guardada', async () => {
  const antes = guardadas.length;
  banco = false;
  const r = await chamar('post /amostragem/buscar', { body: { imovel: { bairro: 'Centro', area: 4900 } } });
  assert.deepEqual([r.http, r.corpo.guardada, r.corpo.amostras.length], [200, false, 2]);
  banco = true; achados = [];
  assert.equal((await chamar('post /amostragem/buscar', { body: { imovel: { bairro: 'Centro', area: 4900 } } })).corpo.guardada, false);
  assert.equal(guardadas.length, antes);
});

test('número de busca torto ou que não existe', async () => {
  for (const [id, http] of [['abc', 400], ['0', 400], ['99999999999', 400], ['77', 404]]) assert.equal((await chamar('get /amostragem/buscas/:id', { params: { id } })).http, http);
});
