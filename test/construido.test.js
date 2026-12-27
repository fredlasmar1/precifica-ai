const test = require('node:test');
const assert = require('node:assert/strict');
const { calcular } = require('../src/data/amostragem');

// Ofertas inventadas. Os valores esperados saíram da conta de referência do método,
// escrita à parte, com estas mesmas entradas.
const HOJE = new Date('2026-12-26T12:00:00Z');
const base = { fonte: 'teste', bairro: 'Centro', cidade: 'Anápolis' };
const VENDAS = [[270, 1200000, 1200], [180, 420000, 1500], [440, 1500000, 1200], [570, 1300000], [450, 800000, 1100], [360, 900000, 800], [290, 650000], [520, 700000, 1000], [125, 260000, 700], [95, 390000, 600]]
  .map(([construida, preco, pgv], i) => ({ ...base, id: `v${i}`, uso: 'loja', construida, preco, pgv }));
const ALUGUEIS = [18, 21, 16, 24, 19, 17.5].map((m, i) => ({ ...base, id: `r${i}`, negocio: 'aluguel', uso: 'loja', construida: 100 + i * 10, preco: m * (100 + i * 10) }));
const TERRENOS = [[2900, 3400000], [620, 800000], [410, 700000], [350, 480000], [300, 400000], [210, 350000]].map(([area, preco], i) => ({ ...base, id: `t${i}`, uso: 'terreno', area, preco }))
  .concat([[4100, 5400000], [3300, 4900000], [2500, 4400000], [1800, 2100000]].map(([area, preco], i) => ({ ...base, id: `g${i}`, bairro: 'Jundiaí', uso: 'terreno', area, preco })));
const TODAS = [...VENDAS, ...ALUGUEIS, ...TERRENOS];
const PREDIO = { bairro: 'Centro', area: 2400, frentes: [{ rua: 'Rua Rui Barbosa' }], partes: [{ nome: 'Prédio A', uso: 'loja', area: 1500 }, { nome: 'Prédio A', uso: 'andar', area: 2400 }, { nome: 'Galpão', uso: 'galpao', area: 800 }] };
const LOJA = { bairro: 'Centro', frentes: [{ rua: 'Rua Leopoldo de Bulhões' }], partes: [{ uso: 'loja', area: 200 }] };
const REF = { valor: 5623996, prontos: 6124787, aluguel: 5123205, custo: 6316401, sozinhas: 5776178, faixa: [4700000, 6500000, 'media'] };
const perto = (a, b) => assert.ok(Math.abs(a / b - 1) < 0.0005, `${a} contra ${b}`);

test('prédio com loja, andar e galpão bate com a conta de referência', () => {
  const r = calcular(PREDIO, TODAS, HOJE), k = r.construido;
  assert.equal(r.partida, 'construido');
  perto(k.exato, REF.valor); perto(k.prontos.valor, REF.prontos); perto(k.aluguel.valor, REF.aluguel); perto(k.custo.valor, REF.custo); perto(k.sozinhas, REF.sozinhas);
  assert.deepEqual([r.valor.minimo, r.valor.maximo, r.confianca], REF.faixa);
  perto(k.porParte.reduce((t, p) => t + p.junto, 0), k.exato);
});

test('loja comum: só bairro, rua e área já dão valor, faixa e confiança média', () => {
  const r = calcular(LOJA, TODAS, HOJE);
  perto(r.construido.exato, 408050);
  assert.deepEqual([r.valor.minimo, r.valor.maximo, r.confianca, r.terreno], [340000, 480000, 'media', null]);
});

test('terreno que vale mais que o conjunto decide o valor', () => {
  const r = calcular({ ...PREDIO, area: 3000, partes: [{ uso: 'loja', area: 1000 }, { uso: 'andar', area: 1500 }, { uso: 'galpao', area: 800 }] }, TODAS, HOJE);
  perto(r.valor.sugerido, 4142817);
  assert.equal(r.construido.terrenoManda, true);
  assert.match(r.falta.join(' '), /terreno vazio vale mais/);
});

test('quase sem construção, a conta é a do terreno mais o que resta da obra', () => {
  const so = calcular({ ...PREDIO, partes: [] }, TODAS, HOJE), com = calcular({ ...PREDIO, partes: [{ uso: 'loja', area: 200 }] }, TODAS, HOJE);
  assert.deepEqual([so.partida, com.partida], ['terreno', 'terreno']);
  assert.ok(Math.abs(com.valor.sugerido - so.valor.sugerido - 200 * 2219.73 * 0.3) <= 1000);
});

test('poucos dados: faixa com 2 ofertas, nada sem oferta e sem aluguel, e o aluguel pago vence o estimado', () => {
  const duas = calcular(LOJA, [...VENDAS.slice(0, 2), ...ALUGUEIS], HOJE);
  assert.deepEqual([duas.situacao, duas.valor.sugerido], ['faixa', null]);
  const nada = calcular(LOJA, [], HOJE);
  assert.deepEqual([nada.situacao, nada.valor], ['insuficiente', null]);
  assert.equal(calcular(LOJA, VENDAS.slice(0, 4), HOJE).valor.sugerido, null);          // sem aluguel, 4 ofertas não bastam
  assert.equal(calcular(LOJA, VENDAS.slice(0, 6), HOJE).situacao, 'preco');
  const pago = calcular({ ...LOJA, aluguel: 5000 }, TODAS, HOJE).construido.aluguel;
  assert.deepEqual([pago.pago, Math.round(pago.valor)], [true, 566667]);                 // 5 mil − 15% × 12 ÷ 9%
});

test('o que não serve de comparação sai com o motivo', () => {
  const v = (x) => ({ ...base, id: 'x', uso: 'loja', construida: 300, preco: 900000, ...x });
  const casos = [[v({ construida: 0, area: 1000 }), /Não diz a área construída/], [v({ uso: 'sala' }), /Sala em prédio/], [v({ construida: 60 }), /Pequena demais/], [v({ area: 700 }), /oferta de terreno/],
    [v({ titulo: 'Prédio em leilão' }), /leilão/], [v({ proprio: true }), /próprio imóvel/], [v({ data: '2025-09-01' }), /Antiga/], [v({ pgv: 200 }), /Local muito diferente/],
    [{ ...v({ negocio: 'aluguel', preco: 90000 }) }, /Aluguel fora do comum/], [{ ...v({ negocio: 'aluguel', uso: 'predio', preco: 5000 }) }, /prédio inteiro/]];
  for (const [a, re] of casos) assert.match(calcular(LOJA, [a], HOJE).fora[0].motivo, re);
  assert.match(calcular({ bairro: 'Centro', partes: [{ uso: 'galpao', area: 500 }] }, [v()], HOJE).fora[0].motivo, /galpão/);
  assert.equal(calcular(LOJA, [v({ titulo: 'Prédio em leilão', confirmada: true })], HOJE).construido.n, 1);
});

test('só sai do bairro quando faltam ofertas nele', () => {
  const longe = VENDAS.map((a) => ({ ...a, id: `j${a.id}`, bairro: 'Jundiaí', preco: a.preco + 5000 }));
  assert.equal(calcular(LOJA, [...VENDAS, ...longe], HOJE).construido.n, 9); // a da Avenida Goiás vale o dobro por m² e sai
  assert.ok(calcular(LOJA, [...VENDAS.slice(0, 2), ...longe], HOJE).construido.n > 5);
});

test('área total posta como loja térrea avisa para separar os andares', () => {
  assert.match(calcular({ ...PREDIO, partes: [{ uso: 'loja', area: 4700 }] }, TODAS, HOJE).falta.join(' '), /não cabe/);
});

test('pesos e critérios trocados mudam a conta', () => {
  const v = (x) => calcular({ ...PREDIO, ...x }, TODAS, HOJE).construido.exato, meio = v({});
  assert.ok(v({ pesoAndar: 80 }) > meio && v({ taxa: 12 }) < meio && v({ descontoOferta: 20 }) < meio);
});

test('prédio que mudou de preço conta uma vez, e o que tem duas áreas construídas pede conferência', () => {
  const v = (id, construida, preco, endereco, x) => ({ ...base, id, origem: 'busca', uso: 'loja', construida, preco, endereco, data: '2026-10-01', ...x });
  const r = calcular(LOJA, [v('antes', 250, 740000, 'Rua Desembargador Jaime'), v('depois', 250, 600000, 'Rua Desembargador Jaime', { data: '2026-12-01' }),
    v('total', 484, 1600000, 'Rua Coronel Batista, 90'), v('util', 174, 1600000, 'Rua Coronel Batista, 90')], HOJE);
  const m = Object.fromEntries(r.fora.map((a) => [a.id, a.motivo]));
  assert.match(m.antes, /mais nova, com outro preço/);
  assert.match(m.total, /174 m² construídos/);
  assert.ok(!m.depois);
});

test('aluguel que serve mas não basta aparece na lista com o motivo', () => {
  const r = calcular(LOJA, [...VENDAS, ...ALUGUEIS.slice(0, 2)], HOJE);
  assert.equal(r.fora.filter((a) => /são precisos 5 anúncios/.test(a.motivo)).length, 2);
});

test('aluguéis espalhados demais ficam fora: o preço sai das ofertas e não muda com um anúncio', () => {
  const soltos = [8, 18, 20, 40, 51].map((m, i) => ({ ...ALUGUEIS[i], preco: m * ALUGUEIS[i].construida }));
  const caro = { ...ALUGUEIS[5], preco: 83 * ALUGUEIS[5].construida };
  const so = calcular(LOJA, VENDAS, HOJE), r = calcular(LOJA, [...VENDAS, ...soltos], HOJE), mais = calcular(LOJA, [...VENDAS, ...soltos, caro], HOJE);
  assert.deepEqual([r.valor, mais.valor, r.confianca], [so.valor, so.valor, 'baixa']);
  assert.match(r.falta.join(' '), /de R\$ 8 a R\$ 51 por m², e ficaram fora da conta/);
  assert.equal(r.fora.filter((a) => /pedem preços muito diferentes/.test(a.motivo)).length, 5);
  // Com o aluguel pago hoje, as duas contas voltam.
  assert.ok(calcular({ ...LOJA, aluguel: 4500 }, [...VENDAS, ...soltos], HOJE).construido.aluguel.pago);
});

test('menos de oito aluguéis no bairro chamam os vizinhos; com oito, os de fora ficam na lista com o motivo', () => {
  const longe = { ...ALUGUEIS[0], id: 'j1', bairro: 'Jundiaí', construida: 210, preco: 4200 };
  const mais = [23, 15].map((m, i) => ({ ...ALUGUEIS[0], id: `m${i}`, construida: 170 + i * 10, preco: m * (170 + i * 10) }));
  const poucos = calcular(LOJA, [...VENDAS, ...ALUGUEIS, longe], HOJE), bastam = calcular(LOJA, [...VENDAS, ...ALUGUEIS, ...mais, longe], HOJE);
  assert.deepEqual([poucos, bastam].map((r) => r.construido.aluguel.usos.loja.n), [7, 8]);
  assert.match(bastam.fora.find((a) => a.id === 'j1').motivo, /outro bairro/);
});

test('bairro com outro nome na planta da Prefeitura pega o valor certo', () => {
  const { lerImovel } = require('../src/data/amostragem');
  const valor = (bairro) => lerImovel({ bairro, partes: [{ uso: 'galpao', area: 500 }] }).pgv.valor;
  assert.deepEqual(['Vila Jaiara', 'Vila Jayara', 'Nova Vila Jaiara', 'DAIA', 'Jardim das Américas 1ª etapa', 'Jardim das Américas II', 'Jardim das Américas 3', 'Jardim das Américas', 'Maracanãzinho', 'Maracanã', 'Vila Santa Maria de Nazaré', 'Setor Central'].map(valor), [600, 600, 280, 123, 416, 310, 189, 189, 383, 500, 336, 800]);
});

test('ofertas do bairro que variam demais chamam as dos outros bairros até oito', () => {
  const v = (id, preco, bairro) => ({ ...base, id, bairro, uso: 'loja', construida: 200, preco, pgv: 700 });
  const soltas = [200000, 300000, 420000, 800000, 1100000].map((p, i) => v(`s${i}`, p, 'Centro')), juntas = [400000, 410000, 420000, 430000, 440000].map((p, i) => v(`s${i}`, p, 'Centro'));
  const fora = [405000, 425000, 435000].map((p, i) => ({ ...v(`j${i}`, p, 'Jundiaí'), construida: 210 + i }));
  assert.deepEqual([soltas, juntas].map((l) => calcular(LOJA, [...l, ...fora], HOJE).construido.n), [8, 5]);
});
