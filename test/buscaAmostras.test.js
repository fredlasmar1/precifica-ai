const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');
const { lerPaginas, paginasUteis, estaEscrito, perguntasDe, paraBusca } = require('../src/data/buscaAmostras');
const { calcular, lerImovel } = require('../src/data/amostragem');

const IM = { cidade: 'Anápolis', bairro: 'Centro', area: 4900 };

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

test('imóvel pronto e aluguel: confere a área vendida e larga a que a página não diz', () => {
  const paginas = [{ url: 'https://www.exemplo.com/p', titulo: '', texto: 'Prédio 450 m² no Centro R$ 1.300.000. Loja 120 m² aluguel R$ 2.400' }];
  const [v] = lerPaginas(JSON.stringify({ amostras: [{ p: 1, uso: 'predio', construida: 450, area: 999, preco: 1300000, bairro: 'Centro' }] }), paginas, IM, 'venda');
  assert.deepEqual([v.negocio, v.uso, v.construida, v.area, v.semProva], ['venda', 'predio', 450, 0, false]);
  const [a] = lerPaginas(JSON.stringify({ amostras: [{ p: 1, uso: 'castelo', construida: 120, preco: 2400 }] }), paginas, IM, 'aluguel');
  assert.deepEqual([a.negocio, a.uso, a.semProva], ['aluguel', 'loja', false]);
  // Resposta cortada no meio aproveita o que veio inteiro.
  assert.equal(lerPaginas('{"amostras":[{"p":1,"uso":"loja","construida":120,"preco":2400},{"p":1,"uso":"lo', paginas, IM, 'aluguel').length, 1);
  assert.throws(() => lerPaginas('Não encontrei anúncios.', paginas, IM), /sem lista/);
});

test('perguntas: no máximo cinco por busca, e só do que a conta usa', () => {
  const im = paraBusca(lerImovel({ bairro: 'Centro', area: 3000, frentes: [{ rua: 'Rua Rui Barbosa' }], partes: [{ uso: 'loja', area: 1000 }, { uso: 'andar', area: 1500 }] }));
  for (const g of ['venda', 'aluguel', 'terreno']) for (const l of Object.values(perguntasDe(g, im))) assert.ok(l.length > 0 && l.length <= 5 && l.every((p) => p && !/undefined|NaN|\b0 m²/.test(p)), l.join());
  assert.match(perguntasDe('aluguel', im).portais.join(), /andar/);
  assert.doesNotMatch(perguntasDe('aluguel', im).portais.join(), /galpão/);
});

test('busca: soma o gasto de cada grupo, pula aluguel quando ele já é pago, e um grupo que falha não derruba os outros', async () => {
  const original = Module._load, lidos = [];
  let falhar = '', soSala = false, quantos = 8;
  Module._load = function (nome, ...r) {
    if (nome === './perplexity') return { CUSTO_BUSCA_USD: 0.005, limparJSON: (t) => t, buscarPaginas: async ({ perguntas }) => { if (falhar && perguntas[0].includes(falhar)) throw new Error('fora do ar'); return [{ url: 'https://exemplo.com/' + perguntas[0], titulo: '', texto: 'Loja 200 m² Centro R$ 500.000' }]; } };
    if (nome === '../agent/llm') return { iaDisponivel: () => true, completar: async ({ aoGastar, messages }) => { lidos.push(messages[1].content); aoGastar({ entrada: 1000, saida: 100, usd: 0.0015 }); return JSON.stringify({ amostras: Array.from({ length: quantos }, () => ({ p: 1, uso: soSala ? 'sala' : 'loja', construida: 200, area: 200, preco: 500000, bairro: 'Centro' })) }); } };
    if (nome === './database') return { buscarFechamentos: async () => [] };
    if (nome === './portais') return { scrapingLigado: () => false };
    return original.call(this, nome, ...r);
  };
  try {
    const { buscarAmostras } = require('../src/data/buscaAmostras');
    const predio = { bairro: 'Centro', area: 300, partes: [{ uso: 'loja', area: 250 }] };
    const r = await buscarAmostras(lerImovel(predio));
    assert.deepEqual([r.gasto.buscas, r.gasto.leituras, r.gasto.usd], [6, 3, 0.0345]);
    assert.equal(new Set(r.amostras.map((a) => a.id)).size, r.amostras.length);
    assert.equal((await buscarAmostras(lerImovel({ ...predio, aluguel: 3000 }))).gasto.leituras, 2);
    assert.equal((await buscarAmostras(lerImovel({ bairro: 'Centro', area: 300 }))).gasto.leituras, 1);
    // Cinco salas do bairro não contam: a busca de aluguel vai aos bairros vizinhos.
    soSala = true;
    assert.equal((await buscarAmostras(lerImovel({ bairro: 'Centro', partes: [{ uso: 'loja', area: 250 }] }))).gasto.leituras, 4);
    soSala = false;
    // Seis lojas à venda bastam; seis para alugar ainda não.
    quantos = 6;
    assert.equal((await buscarAmostras(lerImovel({ bairro: 'Centro', partes: [{ uso: 'loja', area: 250 }] }))).gasto.leituras, 3);
    quantos = 8;
    falhar = 'para alugar';
    const f = (await buscarAmostras(lerImovel(predio))).fontes.find((x) => x.nome === 'Pesquisa na internet');
    assert.deepEqual([f.ok, f.nota], [true, 'sem aluguéis desta vez']);
  } finally { Module._load = original; }
});
