const test = require('node:test');
const assert = require('node:assert/strict');
const { calcular } = require('../src/data/amostragem');
const { montarEstudo, impostoGanho } = require('../src/data/estudo');

// Preços inventados, no formato que amostragem.calcular devolve.
const p = (finalidade, sugerido, minimo, maximo, pode, x = {}) => ({ finalidade, valor: { sugerido, minimo, maximo }, imovel: { cidade: 'Anápolis', finalidade, descontoOferta: 0.1, ...x }, cliente: { pode, motivo: 'Motivo.' } });
const VENDA = p('venda', 600000, 510000, 690000, true), ALUGUEL = p('aluguel', 2500, 2100, 2900, false);
const linha = (s, id, nome) => s.secoes.find((x) => x.id === id).linhas.find((l) => l.nome === nome).valor;

test('vender: anuncia com a margem devolvida, e o imposto sai do lucro depois da corretagem', () => {
  const s = montarEstudo({ objetivo: 'vender', pessoa: 'pf', venda: VENDA, aluguel: ALUGUEL, dados: { pagou: 300000 } });
  assert.equal(s.resposta.valor, 667000);                       // 600 mil ÷ 0,9
  assert.equal(linha(s, 'sobra', 'Corretagem'), -36000);
  assert.equal(linha(s, 'sobra', 'Imposto sobre o lucro'), -39600);   // 15% de 264 mil
  assert.equal(linha(s, 'sobra', 'Sobra para você'), 524400);
  assert.equal(linha(montarEstudo({ objetivo: 'vender', venda: VENDA, dados: { pagou: 900000 } }), 'sobra', 'Imposto sobre o lucro'), -0);
});

test('imposto sobre o lucro segue as faixas da lei', () => {
  assert.equal(impostoGanho(0), 0); assert.equal(impostoGanho(1e6), 150000); assert.equal(impostoGanho(6e6), 750000 + 175000);
});

test('empresa que vende não recebe número de imposto; a isenção de 440 mil só aparece abaixo disso', () => {
  const pj = montarEstudo({ objetivo: 'vender', pessoa: 'pj', venda: VENDA, dados: { pagou: 300000 } });
  assert.ok(!pj.secoes[0].linhas.some((l) => /Imposto/.test(l.nome))); assert.match(pj.secoes[0].nota, /regime/);
  const nota = (v) => montarEstudo({ objetivo: 'vender', venda: v, dados: { pagou: 100000 } }).secoes[0].nota;
  assert.doesNotMatch(nota(VENDA), /440 mil/); assert.match(nota(p('venda', 400000, 340000, 460000, true)), /440 mil/);
});

test('o aviso do preço vale para o estudo: apoio sem firmeza fica só para a equipe, principal sem firmeza segura tudo', () => {
  const vende = montarEstudo({ objetivo: 'vender', venda: VENDA, aluguel: ALUGUEL });
  assert.equal(vende.pode, true); assert.equal(vende.secoes.find((x) => x.id === 'compara').soEquipe, true); assert.match(vende.motivo, /fora do papel do cliente/);
  assert.equal(montarEstudo({ objetivo: 'alugar', lado: 'dono', venda: VENDA, aluguel: ALUGUEL }).pode, false);
  assert.equal(montarEstudo({ objetivo: 'vender', venda: VENDA, aluguel: { ...ALUGUEL, cliente: { pode: true, motivo: '' } } }).secoes.find((x) => x.id === 'compara').soEquipe, false);
});

test('comprar: a primeira oferta nunca passa do que estão pedindo, e o ITBI só sai para cidade conferida', () => {
  const s = montarEstudo({ objetivo: 'comprar', venda: VENDA, dados: { pedido: 660000 } });
  assert.match(s.secoes[0].texto, /10% acima/); assert.equal(linha(s, 'custo', 'ITBI'), 9000); assert.equal(s.resposta.valor, 600000);
  const barato = montarEstudo({ objetivo: 'comprar', venda: VENDA, dados: { pedido: 450000 } });
  assert.equal(barato.numeros[0].valor, 405000); assert.match(barato.secoes[0].texto, /descubra o motivo/); assert.equal(linha(barato, 'custo', 'Imóvel'), 450000);
  const fora = montarEstudo({ objetivo: 'comprar', venda: p('venda', 600000, 510000, 690000, true, { cidade: 'Goiânia' }) });
  assert.ok(!fora.secoes.find((x) => x.id === 'custo').linhas.some((l) => l.nome === 'ITBI')); assert.match(fora.secoes.find((x) => x.id === 'custo').nota, /Goiânia/);
});

test('alugar: dono vê o que sobra no ano; empresa inquilina vê quanto precisa faturar', () => {
  const dono = montarEstudo({ objetivo: 'alugar', lado: 'dono', venda: VENDA, aluguel: ALUGUEL, dados: { selic: 13.75 } });
  assert.equal(dono.resposta.valor, 2800); assert.equal(linha(dono, 'sobra', 'Sobra por ano'), 25392);   // 30.000 − 2.400 − 2.208
  assert.match(dono.secoes.find((x) => x.id === 'compara').texto, /4,2%/);
  const loja = montarEstudo({ objetivo: 'alugar', lado: 'inquilino', pessoa: 'pj', aluguel: ALUGUEL, dados: { ramo: 'farmácia', faturamento: 30000 } });
  assert.equal(linha(loja, 'cabe', 'Faturar ao menos'), 41667); assert.match(loja.secoes.find((x) => x.id === 'cabe').nota, /Não cabe/);
  assert.ok(!montarEstudo({ objetivo: 'alugar', lado: 'inquilino', pessoa: 'pf', aluguel: ALUGUEL }).secoes.some((x) => x.id === 'cabe'));
});

test('sem preço não há estudo, e a resposta diz por quê', () => {
  assert.match(montarEstudo({ objetivo: 'vender', venda: null }).motivo, /Faltam anúncios/);
  const faixa = montarEstudo({ objetivo: 'vender', venda: { ...VENDA, valor: { minimo: 5e5, maximo: 7e5, sugerido: null } } });
  assert.equal(faixa.resposta, null); assert.equal(faixa.pode, false); assert.match(faixa.motivo, /500\.000 a R\$ 700\.000/);
  assert.ok(montarEstudo({}).erro);
});

test('com o cálculo de verdade, o estudo usa o mesmo preço e o mesmo aviso do Preço do imóvel', () => {
  const HOJE = new Date('2026-12-28T12:00:00Z'), im = { bairro: 'Jardim Europa', area: 360, partes: [{ uso: 'casa', area: 150 }] };
  const l = [560, 562, 650, 655, 660, 668, 700, 705, 712, 735, 712, 780, 770, 860, 840, 905].map((x, i) => ({ id: `c${i}`, origem: 'manual', negocio: 'venda', uso: 'casa', bairro: 'Jardim Europa', cidade: 'Anápolis', construida: 150, area: 360, preco: x * 1000, data: '2026-12-01', endereco: `Rua ${i + 1}` }));
  const r = calcular(im, l, HOJE), s = montarEstudo({ objetivo: 'vender', venda: r });
  assert.equal(s.numeros[0].valor, r.valor.sugerido); assert.equal(s.pode, r.cliente.pode); assert.ok(s.pode);
});
