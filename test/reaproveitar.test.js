const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');
const { guardados, paginasLidas, juntar, recente } = require('../src/data/reaproveitar');
const { lerImovel } = require('../src/data/amostragem');
const { paraBusca } = require('../src/data/buscaAmostras');

const HOJE = new Date('2026-12-28T12:00:00Z');
const BRUTO = { bairro: 'Vila Jaiara', cidade: 'Anápolis', partes: [{ uso: 'casa', area: 150 }] };
const IM = paraBusca(lerImovel(BRUTO));
const casa = (n, x = {}) => ({ id: `v${n}`, origem: 'busca', negocio: 'venda', uso: 'casa', url: `https://exemplo.com/casa-${n}`, construida: 150, area: 0, preco: 400000 + n * 1000, bairro: 'Vila Jaiara', cidade: 'Anápolis', endereco: `Rua ${n}`, natureza: 'pedido', semProva: false, ...x });
const linha = (criado_em, amostras, x = {}) => ({ id: 1, criado_em, bairro: 'Vila Jaiara', imovel: BRUTO, amostras, ...x });

test('guardados: vale 30 dias a partir da leitura, e usar de novo não renova', () => {
  const g = guardados([linha('2026-12-27T10:00:00Z', [casa(1), casa(2, { visto: '2026-11-20' })]), linha('2026-12-01T10:00:00Z', [casa(3)]), linha('2026-11-20T10:00:00Z', [casa(4)])], IM, 'venda', HOJE);
  assert.deepEqual(g.anuncios.map((a) => a.id).sort(), ['v1', 'v3']);
  assert.equal(g.anuncios.find((a) => a.id === 'v3').visto, '2026-12-01');
  assert.equal(g.procurada, '2026-12-27');
  // Busca que só repetiu guardados não conta como procura nova.
  assert.equal(guardados([linha('2026-12-27T10:00:00Z', [casa(1, { visto: '2026-12-10' })])], IM, 'venda', HOJE).procurada, null);
});

test('guardados: o mesmo anúncio em duas buscas entra uma vez, com o preço mais novo', () => {
  const g = guardados([linha('2026-12-27T10:00:00Z', [casa(1, { preco: 380000 })]), linha('2026-12-20T10:00:00Z', [casa(1)])], IM, 'venda', HOJE);
  assert.deepEqual(g.anuncios.map((a) => a.preco), [380000]);
  assert.equal(juntar([casa(1, { preco: 370000 })], g.anuncios).length, 1);
});

test('guardados: não mistura aluguel, terreno, outro tipo nem busca de bairro distante', () => {
  const outros = [casa(1, { negocio: 'aluguel' }), casa(2, { uso: 'terreno', area: 360, construida: 0 }), casa(3, { uso: 'apartamento' }), casa(4, { uso: 'loja' }), casa(5, { origem: 'manual' })];
  assert.equal(guardados([linha('2026-12-27T10:00:00Z', outros)], IM, 'venda', HOJE).anuncios.length, 0);
  const longe = guardados([linha('2026-12-27T10:00:00Z', [casa(6, { bairro: 'Jardim Europa' }), casa(7)], { bairro: 'Jardim Europa' })], IM, 'venda', HOJE);
  assert.deepEqual(longe.anuncios.map((a) => a.id), ['v7']); assert.equal(longe.procurada, null);
  // Tamanho muito diferente não vale como "já procurei".
  assert.equal(guardados([linha('2026-12-27T10:00:00Z', [casa(8)], { imovel: { ...BRUTO, partes: [{ uso: 'casa', area: 500 }] } })], IM, 'venda', HOJE).procurada, null);
});

test('páginas lidas: anúncio vale o mês, lista vale a semana, e sem prova volta para a leitura', () => {
  const l = [casa(1, { visto: '2026-12-05' }), casa(2, { visto: '2026-12-05', paginaLista: true }), casa(3, { visto: '2026-12-25', paginaLista: true }), casa(4, { visto: '2026-12-27', semProva: true })];
  assert.deepEqual([...paginasLidas(l, HOJE)], ['https://exemplo.com/casa-1', 'https://exemplo.com/casa-3']);
  assert.equal(recente('2026-12-22', HOJE), true); assert.equal(recente('2026-12-18', HOJE), false); assert.equal(recente(null, HOJE), false);
});

test('busca: a segunda conta do bairro não paga nada, e procurar de novo só lê página nova', async () => {
  const original = Module._load, hojeMesmo = new Date().toISOString(), lidos = [];
  let linhas = [], paginas = Array.from({ length: 14 }, (_, i) => i + 1), semBanco = false, recusa = false;
  const modelos = [];
  Module._load = function (nome, ...r) {
    if (nome === './perplexity') return { CUSTO_BUSCA_USD: 0.005, limparJSON: (t) => t, buscarPaginas: async () => paginas.map((n) => ({ url: `https://exemplo.com/casa-${n}`, titulo: `casa ${n}`, texto: `Casa 150 m² Vila Jaiara R$ ${(400 + n)}.000` })) };
    if (nome === '../agent/llm') return { iaDisponivel: () => true, MODELO_RAPIDO: 'claude-haiku-4-5', completar: async ({ aoGastar, messages, modelo }) => {
      const ns = [...messages[1].content.matchAll(/titulo="casa (\d+)"/g)].map((m) => Number(m[1]));
      modelos.push(modelo); if (recusa && modelo === 'claude-haiku-5-5') throw new Error('recusado pelo modelo');
      lidos.push(ns.length); aoGastar({ entrada: 1000, saida: 100, usd: modelo === 'claude-haiku-5-5' ? 0.001 : 0.01 });
      return JSON.stringify({ amostras: ns.map((n, i) => ({ p: i + 1, uso: 'casa', construida: 150, preco: (400 + n) * 1000, bairro: 'Vila Jaiara', endereco: `Rua ${n}` })) });
    } };
    if (nome === './database') return { buscarFechamentos: async () => [], buscasRecentes: async () => { if (semBanco) throw new Error('fora'); return linhas; }, salvarBuscaAmostras: async () => null };
    if (nome === './portais') return { scrapingLigado: () => false };
    if (nome === './chavesNaMao') return { buscar: async () => { throw new Error('desligado'); } };
    return original.call(this, nome, ...r);
  };
  try {
    const { buscarAmostras, compararLeitura } = require('../src/data/buscaAmostras'), im = lerImovel(BRUTO), op = { bruto: BRUTO };
    const primeira = await buscarAmostras(im, op);
    assert.equal(primeira.amostras.length, 14); assert.equal(primeira.reuso, null); assert.ok(primeira.gasto.usd > 0.01);
    assert.ok(primeira.amostras.every((a) => a.visto === hojeMesmo.slice(0, 10)));
    linhas = [linha(hojeMesmo, primeira.amostras)]; lidos.length = 0;

    const segunda = await buscarAmostras(im, op);
    assert.deepEqual([segunda.gasto.usd, segunda.gasto.buscas, lidos.length, segunda.reuso.n, segunda.reuso.semBusca], [0, 0, 0, 14, true]);
    assert.equal(new Set(segunda.amostras.map((a) => a.id)).size, 14);

    // Pediu para procurar de novo: 16 páginas voltam, e só as duas novas vão para a IA.
    paginas = Array.from({ length: 16 }, (_, i) => i + 1);
    const terceira = await buscarAmostras(im, { ...op, forcar: true });
    assert.deepEqual([lidos, terceira.amostras.length, terceira.reuso.n, terceira.reuso.semBusca], [[2], 16, 14, false]);

    // Banco fora do ar: busca como antes.
    semBanco = true; lidos.length = 0;
    assert.equal((await buscarAmostras(im, op)).amostras.length, 16);
    assert.ok(lidos[0] === 16);

    // As duas leituras recebem as mesmas páginas, e o resultado diz custo e acerto de cada uma.
    const c = await compararLeitura({ imovel: BRUTO, grupo: 'venda', nome: 'teste' });
    assert.deepEqual([c.iguais, c.soAtual, c.soOutra, c.atual.conferidos, c.outra.conferidos, c.atual.modelo, c.outra.modelo], [16, 0, 0, 16, 16, 'claude-haiku-5-5', 'claude-haiku-4-5']);
    assert.equal(c.atual.preco, c.outra.preco);

    // A IA barata recusou: a anterior lê as mesmas páginas e a busca não se perde.
    recusa = true; modelos.length = 0;
    assert.equal((await buscarAmostras(im, op)).amostras.length, 16);
    assert.deepEqual(modelos.slice(0, 2), ['claude-haiku-5-5', 'claude-haiku-4-5']);
  } finally { Module._load = original; }
});
