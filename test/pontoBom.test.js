const test = require('node:test');
const assert = require('node:assert/strict');
const { avaliarPonto, lerVisita, dataDaVisita, contarConcorrentes, opcoesDaVisita, VISITA } = require('../src/data/pontoBom');
const { montarEstudo, paraCliente, paraGuardar } = require('../src/data/estudo');
const { movimentoEmVolta } = require('../src/data/pontoComercial');

const BOA = { concorrentes: 'de 1 a 4', movimento: 'forte', parar: 'facil', entrar: 'facil' };
// Farmácia: até 4% do faturamento é bom, 6% é o limite.
const F = { ramo: 'farmácia', faturamento: 100000, aluguel: 4000, visita: BOA }, av = (x, v) => avaliarPonto({ ...F, ...x, visita: v === null ? null : { ...BOA, ...v } });
const ANUNCIOS = (sugerido, minimo, maximo, pode) => ({ finalidade: 'aluguel', valor: { sugerido, minimo, maximo }, imovel: { cidade: 'Anápolis', finalidade: 'aluguel', partes: [{ uso: 'loja', area: 200 }] }, cliente: { pode, motivo: '' } });
const estudo = (dados, visita, aluguel = ANUNCIOS(3800, 3200, 4300, false)) => montarEstudo({ objetivo: 'locar', aluguel, visita: visita && { lista: [], ...visita }, dados: { aluguelPedido: 4000, ramo: 'farmácia', faturamento: 100000, ...dados } });

test('sim com custo folgado aguenta dois pontos que apertam; no limite, nenhum', () => {
  assert.equal(av().resposta, 'sim');
  assert.equal(av({}, { parar: 'dificil', movimento: 'medio' }).resposta, 'sim');
  assert.equal(av({}, { parar: 'dificil', movimento: 'medio', concorrentes: 'nenhum' }).resposta, 'nao');
  assert.equal(av({ aluguel: 6000 }).resposta, 'sim');
  assert.equal(av({ aluguel: 6000 }, { movimento: 'medio' }).resposta, 'nao');
});

test('um não basta: custo, aluguel firme acima da faixa, 10 concorrentes, movimento fraco, sem onde parar', () => {
  assert.equal(av({ aluguel: 6100 }).resposta, 'nao');
  assert.equal(av({ anuncios: { ref: 3000, max: 3500, firme: true } }).resposta, 'nao');
  assert.equal(av({}, { concorrentes: '10 ou mais' }).resposta, 'nao');
  assert.equal(av({}, { movimento: 'fraco' }).resposta, 'nao');
  assert.equal(av({}, { movimento: 'medio', parar: 'nao' }).resposta, 'nao');
  assert.equal(av({}, { parar: 'nao' }).resposta, 'sim');   // calçadão cheio funciona sem vaga
});

test('anúncio sem firmeza não entra na resposta, e só avisa com o pedido muito acima', () => {
  const item = (aluguel) => av({ aluguel, anuncios: { ref: 1000, max: 1200, firme: false } }).itens.find((x) => x.id === 'aluguel');
  assert.deepEqual([item(1500).conta, item(1600).conta], [false, false]); assert.match(item(1500).cliente, /Não foi comparado/); assert.match(item(1600).cliente, /Parece caro/);
  assert.equal(av({ aluguel: 6000, anuncios: { ref: 1000, max: 1200, firme: false } }).resposta, 'sim');
});

test('faltou dado: nem sim nem não, a menos que algo já dê não', () => {
  assert.equal(av({}, null).resposta, 'falta'); assert.equal(av({}, null).soFaltaVisita, true);
  assert.equal(av({ faturamento: 0 }).resposta, 'falta'); assert.equal(av({ faturamento: 0 }).soFaltaVisita, false);
  assert.equal(av({ aluguel: 0 }).resposta, 'falta');
  assert.equal(av({ aluguel: 9000 }, null).resposta, 'nao');
});

test('o ramo muda o que conta: hora marcada não depende da rua, galpão não disputa cliente', () => {
  assert.equal(av({ ramo: 'dentista' }, { movimento: 'fraco' }).resposta, 'sim');
  assert.equal(av({ ramo: 'dentista' }, { parar: 'nao' }).resposta, 'nao');
  assert.equal(av({ ramo: 'logística', aluguel: 3000 }, { concorrentes: '10 ou mais', movimento: 'fraco' }).resposta, 'sim');
  assert.deepEqual(Object.keys(opcoesDaVisita('logística')), ['parar', 'entrar']);
  assert.deepEqual([opcoesDaVisita('distribuidora', 'galpao').movimento, opcoesDaVisita('marcenaria', 'galpao').movimento, !!opcoesDaVisita('marcenaria', 'loja').movimento, !!opcoesDaVisita('farmácia', 'sala').movimento], [undefined, undefined, true, true]);
  assert.deepEqual(Object.keys(opcoesDaVisita('farmácia')), ['concorrentes', 'movimento', 'parar', 'entrar']);
});

test('"vale por até" é o maior aluguel com sim, e aluguel menor nunca piora a resposta', () => {
  const ordem = { sim: 2, falta: 1, nao: 0 }, k = Object.keys;
  for (const ramo of ['farmácia', 'dentista', 'logística', '']) for (const faturamento of [20000, 150000]) for (const fixo of [0, 400]) for (const anuncios of [null, { ref: 3500, max: 4200, firme: true }, { ref: 3500, max: 4200, firme: false }])
    for (const concorrentes of k(VISITA.concorrentes)) for (const movimento of k(VISITA.movimento)) for (const parar of k(VISITA.parar)) for (const entrar of k(VISITA.entrar)) {
      const com = (aluguel) => avaliarPonto({ ramo, faturamento, fixo, anuncios, aluguel, visita: { concorrentes, movimento, parar, entrar } }), r = [1000, 2500, 4000, 8000].map(com), { ate } = r[0];
      for (let i = 1; i < 4; i++) assert.ok(ordem[r[i].resposta] <= ordem[r[i - 1].resposta]);
      if (ate) { assert.equal(com(ate).resposta, 'sim'); assert.notEqual(com(ate + 60).resposta, 'sim'); } else assert.ok(r.every((x) => x.resposta !== 'sim'));
      for (const x of r) if (x.fature) { const f = (v) => avaliarPonto({ ramo, faturamento: v, fixo, anuncios, aluguel: [1000, 2500, 4000, 8000][r.indexOf(x)], visita: { concorrentes, movimento, parar, entrar } }).resposta; assert.equal(f(x.fature), 'sim'); assert.notEqual(f(x.fature * 0.98), 'sim'); } else assert.notEqual(x.resposta, 'sim');
    }
});

test('o faturamento mostrado ao lado da resposta é um em que ela é sim; senão, o nome diz que é só o custo', () => {
  const numero = (s) => s.numeros[s.numeros.length - 1], refaz = (v, f, d) => estudo({ ...d, faturamento: f }, v).veredito.escolha;
  for (const v of [BOA, { ...BOA, parar: 'dificil' }, { ...BOA, parar: 'dificil', movimento: 'medio' }]) for (const faturamento of [50000, 80000, 110000]) {
    const x = numero(estudo({ faturamento }, v)); assert.equal(x.rotulo, 'Fature ao menos'); assert.equal(refaz(v, x.valor), 'sim'); assert.equal(refaz(v, x.valor * 0.98), 'nao');
  }
  const cheio = numero(estudo({}, BOA)), aperta = estudo({ ticket: 55 }, { ...BOA, parar: 'dificil' });
  assert.deepEqual([cheio.valor, numero(aperta).valor], [66667, 100000]); assert.match(aperta.secoes[0].nota, /o sim pede ao menos 70 clientes/);
  for (const s of [estudo({}, null), estudo({}, { ...BOA, movimento: 'fraco' })]) assert.equal(numero(s).rotulo, 'Só pelo custo, fature');
});

test('o peso do custo é o mesmo número em todo o papel', () => {
  for (const faturamento of [87000, 97300, 110000, 143210]) {
    const s = estudo({ faturamento, iptu: 2400 }, BOA), a = /pesam ([\d,]+)%/.exec(s.veredito.contas[0].texto)[1], b = /pesaria ([\d,]+)%/.exec(s.secoes[0].nota)[1]; assert.equal(a, b);
  }
});

test('concorrentes: vale o maior entre a visita e o Google, sempre em faixa', () => {
  assert.equal(contarConcorrentes({ concorrentes: 'de 1 a 4' }, { em500m: { total: 12 } }), '10 ou mais');
  assert.equal(contarConcorrentes({ concorrentes: 'nenhum', lista: [{ distancia: 200 }, { distancia: 900 }] }), 'de 1 a 4');
  assert.equal(contarConcorrentes(null, null), null);
});

test('o mapa sozinho não dá não pelo movimento', () => {
  const r = avaliarPonto({ ...F, visita: { parar: 'facil', entrar: 'facil' }, mapa: { em500m: { total: 2 }, movimento: 'fraco' } });
  assert.equal(r.resposta, 'sim'); assert.match(r.itens.find((x) => x.id === 'movimento').texto, /Falta contar na rua/);
  assert.equal(movimentoEmVolta([{ qtd: 8, peso: 3 }]), 'forte'); assert.equal(movimentoEmVolta([{ qtd: 1, peso: 1 }]), 'fraco'); assert.equal(movimentoEmVolta([{ qtd: 8, peso: 3, indisponivel: true }]), null);
});

test('a visita só aceita o que conhece', () => {
  assert.deepEqual(lerVisita({ concorrentes: 'constructor', movimento: 'forte', parar: 3, quando: '2026-12-29T17:30', x: 1 }), { movimento: 'forte', quando: '2026-12-29T17:30' });
  assert.deepEqual(lerVisita(null), {}); assert.equal(dataDaVisita('2026-12-29T17:00'), '29/12/2026, às 17h'); assert.equal(dataDaVisita('ontem'), null);
});

test('o estudo abre com sim ou não, e o não diz o que mudaria', () => {
  const sim = estudo({}, BOA); assert.equal(sim.veredito.resposta, 'Sim, este ponto é bom'); assert.equal(sim.pode, true); assert.deepEqual([sim.resposta.valor, sim.numeros[0].valor], [4000, 6000]);
  const caro = estudo({ aluguelPedido: 7000 }, BOA); assert.equal(caro.veredito.resposta, 'Não, por esse aluguel'); assert.match(caro.veredito.frase, /Por até R\$ 6\.000/); assert.equal(caro.resposta.valor, 6000);
  const lugar = estudo({}, { ...BOA, movimento: 'fraco' }); assert.equal(lugar.veredito.resposta, 'Não, este ponto não é bom'); assert.match(lugar.veredito.frase, /Baixar o aluguel não resolve/);
  const falta = estudo({}, null); assert.equal(falta.veredito.resposta, 'Ainda não dá para dizer'); assert.equal(falta.pode, false); assert.equal(falta.soFaltaVisita, true); assert.equal(falta.veredito.escolha, null);
  const semRamo = estudo({ ramo: '' }, BOA); assert.equal(semRamo.pode, false); assert.match(semRamo.veredito.frase, /ramo do negócio/);
  assert.match(sim.limites, /regra da Bens/); assert.match(sim.secoes.find((x) => x.id === 'regra').nota, /não uma medida de Anápolis/);
});

test('o cliente não vê o preço que não está firme, e lê que ele não foi comparado', () => {
  const s = estudo({}, BOA), c = paraCliente(s), item = (x) => x.veredito.contas.find((y) => y.nome === 'O aluguel pedido');
  assert.match(item(s).texto, /R\$ 3\.800/); assert.match(item(c).texto, /Não foi comparado/); assert.doesNotMatch(JSON.stringify(c), /3\.800/); assert.equal(item(c).soEquipe, false);
  assert.match(item(paraCliente(estudo({}, BOA, ANUNCIOS(3800, 3200, 4300, true)))).texto, /R\$ 3\.800|referência do bairro/);
  assert.doesNotMatch(JSON.stringify(paraGuardar(s)), /undefined|NaN/);
});

test('comprar ou alugar: um lugar ruim muda a resposta, e sem visita a conta segue como era', () => {
  const s = (visita) => montarEstudo({ objetivo: 'ponto', aluguel: ANUNCIOS(3800, 3200, 4300, false), visita: visita && { lista: [], ...visita }, dados: { pedido: 600000, aluguelPedido: 4000, ramo: 'farmácia', faturamento: 100000, selic: 13.75 } });
  assert.equal(s(null).veredito.resposta, 'Vale mais alugar'); assert.equal(s(BOA).veredito.resposta, 'Vale mais alugar');
  assert.match(s({ ...BOA, movimento: 'fraco' }).veredito.resposta, /Nenhum dos dois/);
});
