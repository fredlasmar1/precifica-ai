const test = require('node:test');
const assert = require('node:assert/strict');
const { calcular } = require('../src/data/amostragem');
const { montarEstudo, impostoGanho } = require('../src/data/estudo');

// Preços inventados, no formato que amostragem.calcular devolve.
const CASA = { residencial: 'casa', partes: [{ uso: 'casa', area: 150 }] }, LOJA = { residencial: null, partes: [{ uso: 'loja', area: 200 }] };
const p = (finalidade, sugerido, minimo, maximo, pode, x = CASA) => ({ finalidade, valor: { sugerido, minimo, maximo }, imovel: { cidade: 'Anápolis', finalidade, descontoOferta: 0.1, ...x }, cliente: { pode, motivo: 'Motivo.' } });
const VENDA = p('venda', 600000, 510000, 690000, true), ALUGUEL = p('aluguel', 2500, 2100, 2900, false), FIRME = p('aluguel', 2500, 2100, 2900, true);
const secao = (s, id) => s.secoes.find((x) => x.id === id), linha = (s, id, nome) => secao(s, id).linhas.find((l) => l.nome === nome).valor;
const conta = (s, nome) => s.veredito.contas.find((x) => x.nome === nome), J = { selic: 13.75 };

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

test('isenções: a dos 180 dias é só para imóvel de morar; a do único imóvel vale para qualquer um, até 440 mil', () => {
  const nota = (v) => secao(montarEstudo({ objetivo: 'vender', venda: v, dados: { pagou: 100000 } }), 'sobra').nota;
  assert.match(nota(VENDA), /180 dias/); assert.doesNotMatch(nota(VENDA), /440 mil/);
  const loja = nota(p('venda', 400000, 340000, 460000, true, LOJA)); assert.doesNotMatch(loja, /180 dias/); assert.match(loja, /440 mil/);
  const pj = montarEstudo({ objetivo: 'vender', pessoa: 'pj', venda: VENDA, dados: { pagou: 300000 } });
  assert.ok(!secao(pj, 'sobra').linhas.some((l) => /Imposto/.test(l.nome))); assert.match(secao(pj, 'sobra').nota, /regime/);
});

test('vale a pena vender? sim ou não só com aluguel firme ou informado; em teste, vira indício da equipe', () => {
  const s = (x, dados) => montarEstudo({ objetivo: 'vender', venda: VENDA, aluguel: x, dados: { ...J, pagou: 300000, ...dados } });
  const teste = s(ALUGUEL);
  assert.equal(teste.pode, true); assert.match(teste.veredito.resposta, /Vale por R\$ 510.000 ou mais/); assert.match(teste.veredito.indicio, /Vale a pena vender/);
  assert.equal(secao(teste, 'compara').soEquipe, true); assert.match(teste.motivo, /fora do papel do cliente/);
  const firme = s(FIRME); assert.equal(firme.veredito.resposta, 'Vale a pena vender'); assert.equal(firme.veredito.indicio, null); assert.equal(secao(firme, 'compara').soEquipe, false);
  const informado = s(ALUGUEL, { aluguelHoje: 6500 }); assert.equal(informado.veredito.tom, 'nao'); assert.match(secao(informado, 'compara').linhas[0].como, /informado por você/);
  // O mesmo preço em teste não segura a resposta quando 30% para cima ou para baixo a muda.
  assert.match(s(p('aluguel', 3600, 3000, 4200, false)).veredito.indicio, /Depende/);
});

test('vale a pena comprar? preço, parcela e aluguel, cada um com a sua resposta', () => {
  const s = (dados, a = ALUGUEL) => montarEstudo({ objetivo: 'comprar', venda: VENDA, aluguel: a, dados: { ...J, ...dados } });
  const banco = { entrada: 200000, taxa: 12, prazo: 30 };
  const bom = s({ pedido: 610000, renda: 20000, ...banco }); assert.equal(bom.veredito.resposta, 'Vale a pena comprar'); assert.equal(conta(bom, 'A parcela').tom, 'sim');
  assert.equal(conta(bom, 'Contra o aluguel').soEquipe, true); assert.equal(secao(bom, 'mes').soEquipe, true);
  assert.equal(s({ pedido: 610000, renda: 9000, ...banco }).veredito.resposta, 'Ainda não');
  assert.equal(s({ pedido: 700000 }).veredito.resposta, 'Por esse preço, não');
  const caro = s({ pedido: 660000 }); assert.equal(caro.veredito.resposta, 'Só se baixar'); assert.match(caro.veredito.frase, /60\.000 a mais/);
  assert.match(s({ pedido: 600000, aluguelHoje: 1200 }).veredito.resposta, /não para investir/);
});

test('comprar: parcela fixa da proposta do banco, ITBI só de cidade conferida, oferta nunca acima do pedido', () => {
  const s = montarEstudo({ objetivo: 'comprar', venda: VENDA, dados: { pedido: 600000, entrada: 200000, taxa: 12, prazo: 30 } });
  assert.match(conta(s, 'A parcela').texto, /R\$ 3\.927 /);     // 400 mil a 0,9489% ao mês em 360 meses
  assert.equal(linha(s, 'custo', 'ITBI'), 9000); assert.equal(linha(s, 'custo', 'Tenha em mãos'), 209000);
  const barato = montarEstudo({ objetivo: 'comprar', venda: VENDA, dados: { pedido: 450000 } });
  assert.equal(barato.numeros[0].valor, 405000); assert.match(barato.veredito.resposta, /confira/); assert.equal(linha(barato, 'custo', 'Imóvel'), 450000);
  const fora = montarEstudo({ objetivo: 'comprar', venda: p('venda', 600000, 510000, 690000, true, { ...CASA, cidade: 'Goiânia' }) });
  assert.ok(!secao(fora, 'custo').linhas.some((l) => l.nome === 'ITBI')); assert.match(secao(fora, 'custo').nota, /Goiânia/);
});

test('vale a pena alugar? o dono vê o que sobra no ano e a comparação com vender', () => {
  const s = montarEstudo({ objetivo: 'alugar', lado: 'dono', venda: VENDA, aluguel: ALUGUEL, dados: J });
  assert.equal(s.pode, false); assert.equal(s.veredito.certeza, 'indicio');
  assert.equal(s.resposta.valor, 2800); assert.equal(linha(s, 'sobra', 'Sobra por ano'), 25392);   // 30.000 − 2.400 − 2.208
  assert.ok(!secao(s, 'quem')); assert.ok(secao(montarEstudo({ objetivo: 'alugar', lado: 'dono', aluguel: p('aluguel', 3800, 3200, 4300, false, LOJA) }), 'quem'));
});

test('onde alugar? ordena os bairros, compara com o orçamento e diz quando os preços se misturam', () => {
  const b = (bairro, ...x) => ({ bairro, aluguel: x.length ? p('aluguel', ...x, false) : null });
  const s = montarEstudo({ objetivo: 'alugar', lado: 'inquilino', bairros: [b('Jardim Europa', 2850, 2400, 3300), b('Vila Jaiara', 1500, 1300, 1700), b('Maracanã', 1600, 1400, 1800), b('Vazio')], dados: { orcamento: 2000 } });
  assert.deepEqual(secao(s, 'bairros').linhas.map((l) => l.nome), ['Vila Jaiara', 'Maracanã', 'Jardim Europa']);
  assert.equal(s.veredito.resposta, 'Cabe em 2 de 3 bairros'); assert.match(s.veredito.frase, /se misturam/); assert.match(secao(s, 'bairros').nota, /Vazio/); assert.equal(s.pode, false);
  assert.equal(montarEstudo({ objetivo: 'alugar', lado: 'inquilino', bairros: [b('Jardim Europa', 2850, 2400, 3300), b('Jundiaí', 2900, 2500, 3300)], dados: { orcamento: 1000 } }).veredito.tom, 'nao');
  assert.match(montarEstudo({ objetivo: 'alugar', lado: 'inquilino', aluguel: FIRME }).veredito.resposta, /Pague até R\$ 2\.500/);
});

const PV = p('venda', 440000, 330000, 550000, false, LOJA), PA = p('aluguel', 3800, 3200, 4300, false, LOJA);
const ponto = (dados, x = {}) => montarEstudo({ objetivo: 'ponto', pessoa: 'pj', venda: PV, aluguel: PA, dados: { ...J, ...dados }, ...x });
test('comprar ou alugar o ponto? com os dois preços pedidos, a conta não depende dos anúncios', () => {
  const s = ponto({ pedido: 600000, aluguelPedido: 3800, ramo: 'farmácia', faturamento: 90000, ticket: 45 });
  assert.equal(s.pode, true); assert.equal(s.veredito.resposta, 'Vale mais alugar'); assert.equal(secao(s, 'justo').soEquipe, true);
  assert.equal(linha(s, 'cabe', 'Fature ao menos'), 63333); assert.match(secao(s, 'cabe').nota, /55 clientes por dia/);
  assert.equal(ponto({ pedido: 350000, aluguelPedido: 5000 }).veredito.resposta, 'Vale mais comprar');
  assert.match(ponto({ pedido: 600000, aluguelPedido: 3800, ramo: 'farmácia', faturamento: 30000 }).veredito.resposta, /Nenhum dos dois/);
  assert.equal(ponto({ pedido: 600000 }).pode, false);           // o aluguel viria do anúncio em teste
  assert.match(montarEstudo({ objetivo: 'ponto', dados: J }).motivo, /Diga quanto pedem/);
});

test('concorrentes: sem fonte fica pendente; nome e nota do Google só na tela, e o papel leva a faixa', () => {
  const x = { pedido: 600000, aluguelPedido: 3800, ramo: 'farmácia' }, sem = secao(ponto(x), 'entorno');
  assert.equal(sem.pendente, true); assert.equal(sem.soEquipe, true); assert.ok(!sem.linhas);
  const mapa = { em500m: { total: 3, top: [{ nome: 'A', nota: 4 }] }, em1km: { total: 20 }, capado1k: true }, com = secao(ponto(x, { mapa }), 'entorno');
  assert.equal(com.linhas[0].numero, '3'); assert.equal(com.linhas[0].papel, 'de 1 a 4'); assert.equal(com.linhas[1].numero, '20 ou mais'); assert.equal(com.linhas[1].papel, '10 ou mais');
  assert.equal(com.soTela.length, 1); assert.equal(com.visita.length, 0);
  const visto = ponto(x, { visita: { lista: [{ nome: 'B', distancia: 120, obs: 'Cheia às 18h' }] } });
  assert.equal(secao(visto, 'entorno').visita[0].nome, 'B'); assert.equal(secao(visto, 'entorno').fonte, 'Visita da equipe'); assert.match(conta(visto, 'Concorrentes').texto, /1 vistos/);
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
  assert.equal(s.numeros[0].valor, r.valor.sugerido); assert.equal(s.pode, r.cliente.pode); assert.ok(s.pode); assert.equal(s.classe, 'residencial');
});
