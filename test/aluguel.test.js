const test = require('node:test');
const assert = require('node:assert/strict');
const { calcular, lerImovel } = require('../src/data/amostragem');
const { paraBusca, perguntasDe } = require('../src/data/buscaAmostras');

// Anúncios inventados.
const HOJE = new Date('2026-12-28T12:00:00Z');
const ad = (uso, bairro, x = {}) => (m2, i, construida = 150) => ({ id: `${uso}${i}`, origem: 'manual', negocio: 'aluguel', uso, bairro, cidade: 'Anápolis', construida, preco: Math.round(construida * m2), data: '2026-12-01', endereco: `Rua ${String.fromCharCode(65 + i)}`, ...x });
const M2 = [12, 12.4, 12.8, 13, 13.2, 13.4, 13.5, 13.6, 13.8, 14, 14.2, 14.6, 15];
const CASA = { bairro: 'Jardim Europa', finalidade: 'aluguel', partes: [{ uso: 'casa', area: 150 }] };

test('aluguel de casa: mesma conta da venda, em reais por mês e com centavos no m²', () => {
  const l = M2.map((m, i) => ad('casa', 'Jardim Europa')(m, i)), r = calcular(CASA, l, HOJE);
  assert.equal(r.finalidade, 'aluguel');
  // 13,5 do meio, menos 10% de negociação, vezes 150 m² = 1.822,50.
  assert.equal(r.valor.sugerido, 1800);
  assert.equal(r.construido.prontos.m2.toFixed(2), '12.15');
  assert.ok(r.valor.minimo < 1800 && r.valor.maximo > 1800 && r.valor.minimo % 50 === 0);
  assert.equal(r.usadas.length, 13); assert.equal(r.terreno, null);
  assert.equal(r.passos.at(-1).nome, 'Aluguel de referência');
  // Venda com a mesma lista não usa aluguel nenhum.
  assert.equal(calcular({ ...CASA, finalidade: 'venda' }, l, HOJE).valor, null);
});

test('aluguel: anúncio de venda, de outro tipo ou com valor absurdo fica de fora com o motivo', () => {
  const l = [...M2.map((m, i) => ad('casa', 'Jardim Europa')(m, i)), { ...ad('casa', 'Jardim Europa')(3000, 20), negocio: 'venda' }, ad('apartamento', 'Jardim Europa')(20, 21), ad('casa', 'Jardim Europa')(900, 22)];
  const r = calcular(CASA, l, HOJE), motivo = (id) => r.fora.find((a) => a.id === id).motivo;
  assert.match(motivo('casa20'), /É venda/); assert.match(motivo('apartamento21'), /Não é casa/); assert.match(motivo('casa22'), /fora do comum/);
});

test('aluguel firme ainda não recebe o aviso verde: falta o teste com buscas repetidas', () => {
  const r = calcular(CASA, M2.map((m, i) => ad('casa', 'Jardim Europa')(m, i)), HOJE);
  assert.equal(r.confianca, 'media'); assert.ok(r.construido.troca < 0.08);
  assert.equal(r.cliente.pode, false); assert.match(r.cliente.motivo, /ainda não foi testado/);
});

test('aluguel comercial: andar conta pela metade, e com poucas lojas no bairro valem as da cidade', () => {
  const lojas = [18, 19, 20, 21, 22, 23, 24, 25].map((m, i) => ad('loja', 'Centro')(m, i, 180 + i * 5));
  const im = (partes) => ({ bairro: 'Centro', finalidade: 'aluguel', partes });
  const so = calcular(im([{ uso: 'loja', area: 200 }]), lojas, HOJE), com = calcular(im([{ uso: 'loja', area: 150 }, { uso: 'andar', area: 100 }]), lojas, HOJE);
  assert.equal(so.construido.alvo, 'loja'); assert.equal(so.valor.sugerido, com.valor.sugerido);
  assert.equal(com.construido.prontos.equivalente, 200); assert.equal(com.construido.bruta, 250);
  // Sala não é loja, e terreno não tem conta de aluguel.
  assert.match(calcular(im([{ uso: 'loja', area: 200 }]), [...lojas, ad('sala', 'Centro')(40, 30, 200)], HOJE).fora.find((a) => a.id === 'sala30').motivo, /Não é loja/);
  assert.match(calcular({ bairro: 'Centro', finalidade: 'aluguel', area: 300 }, lojas, HOJE).erro, /aluguel é de/);
  const galpoes = ['Jundiaí', 'Jundiaí', 'Centro', 'Jundiaí', 'Centro', 'Jundiaí'].map((b, i) => ad('galpao', b)(15 + i, i, 480 + i * 10));
  const g = calcular({ bairro: 'Vila Jaiara', finalidade: 'aluguel', partes: [{ uso: 'galpao', area: 500 }] }, galpoes, HOJE);
  assert.equal(g.construido.alvo, 'galpao'); assert.equal(g.construido.noBairro, 0); assert.ok(g.construido.n >= 3); assert.equal(g.confianca, 'baixa');
});

test('perguntas do aluguel falam em alugar, e nunca em comprar', () => {
  for (const partes of [[{ uso: 'casa', area: 150 }], [{ uso: 'apartamento', area: 75 }], [{ uso: 'loja', area: 200 }], [{ uso: 'galpao', area: 500 }]]) {
    const im = paraBusca(lerImovel({ bairro: 'Centro', finalidade: 'aluguel', partes }));
    for (const l of Object.values(perguntasDe('aluguel', im))) { assert.ok(l.length && l.length <= 5); assert.ok(l.every((p) => /alug/.test(p) && !/venda|undefined|NaN/.test(p)), l.join()); }
  }
});
