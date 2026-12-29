const test = require('node:test');
const assert = require('node:assert/strict');
const { calcular } = require('../src/data/amostragem');
const { ruaDe, portaDe, predioDe } = require('../src/data/enderecos');

// Anúncios inventados.
const HOJE = new Date('2026-12-29T12:00:00Z');
let k = 0;
const ad = (uso, construida, preco, x = {}) => ({ id: `n${k += 1}`, origem: 'busca', negocio: 'aluguel', uso, construida, preco, bairro: 'Jundiaí', cidade: 'Anápolis', data: '2026-12-01', endereco: '', paginaLida: true, ...x });
const im = (uso, area, x = {}) => ({ bairro: 'Jundiaí', finalidade: 'aluguel', partes: [{ uso, area }], ...x });
const fora = (r, a) => (r.fora.find((f) => f.id === a.id) || {}).motivo || '';

test('rua e prédio: grafias diferentes do mesmo lugar se encontram, e rua sem nome não casa com nada', () => {
  assert.equal(ruaDe('R. Quinze de Dezembro, 157'), ruaDe('Rua 15 de Dezembro'));
  assert.equal(ruaDe('Rua L-017'), 'l 17'); assert.notEqual(ruaDe('Avenida L-002, 2'), ruaDe('Rua L-017'));
  assert.equal(portaDe('Avenida Goias, 683'), portaDe('Avenida Goiás, 683')); assert.equal(portaDe('Avenida Goiás'), '');
  for (const vazia of ['Rua L', 'Rua 5', '', null]) assert.equal(ruaDe(vazia), '');
  assert.equal(predioDe('Condomínio Bela Torre'), predioDe('Ed. Bela Torre'));
});

// Dois prédios no mesmo bairro: um perto de R$ 40 por m², outro perto de R$ 20.
const caros = [2950, 3000, 3050, 3100].map((p) => ad('apartamento', 75, p, { endereco: 'Rua das Torres' }));
const baratos = [1450, 1500, 1520, 1550, 1600].map((p) => ad('apartamento', 75, p, { endereco: 'Rua das Flores' }));
const comNome = ad('apartamento', 76, 3000, { titulo: 'Apartamento no Condomínio Bela Torre' });

test('apartamento: com o prédio ou a rua, o preço vem de lá; sem isso, o app pede e a faixa abre', () => {
  const lista = [...caros, ...baratos], sem = calcular(im('apartamento', 75), lista, HOJE);
  assert.equal(sem.confianca, 'baixa'); assert.match(sem.falta.join(' '), /Rua das Torres.*Rua das Flores.*Informe o prédio ou a rua/); assert.match(sem.cliente.motivo, /Informe o prédio/);
  assert.ok(sem.valor.minimo < 1500 && sem.valor.maximo > 2600);
  const la = calcular(im('apartamento', 75, { endereco: 'R. das Torres, 100' }), lista, HOJE), ca = calcular(im('apartamento', 75, { endereco: 'Rua das Flores' }), lista, HOJE);
  assert.equal(la.construido.lugar.n, 4); assert.ok(la.valor.sugerido > 2400); assert.ok(ca.valor.sugerido < 1500);
  assert.equal(la.cliente.pode, false); assert.match(la.cliente.motivo, /ainda não foi testado/);
  // Um anúncio só no prédio não decide o preço.
  const um = calcular(im('apartamento', 75, { endereco: 'Rua Nova Esperança' }), [...lista, ad('apartamento', 75, 5000, { endereco: 'Rua Nova Esperança' })], HOJE);
  assert.equal(um.construido.lugar.n, 0); assert.match(um.falta.join(' '), /Só 1 anúncio é do seu prédio/);
});

test('apartamento: o nome do prédio acha a rua, até pelo anúncio repetido que só diz o nome', () => {
  // `comNome` repete o de R$ 3.000 da Rua das Torres: sai da conta, e o nome fica.
  const lista = [...caros, ...baratos, comNome], r = calcular(im('apartamento', 75, { predio: 'Edifício Bela Torre' }), lista, HOJE);
  assert.match(fora(r, comNome), /Repetida/); assert.equal(r.construido.lugar.n, 4);
  assert.equal(calcular(im('apartamento', 75, { endereco: 'Bela Torre' }), lista, HOJE).valor.sugerido, r.valor.sugerido);
});

test('aluguel de casa e loja: o dobro da área pede 1,4 vez, e não o dobro', () => {
  const casas = [90, 100, 110, 120, 200, 220, 240, 280, 130].map((a) => ad('casa', a, Math.round(200 * Math.sqrt(a))));
  const g = (l, uso, area) => calcular(im(uso, area), l, HOJE);
  for (const area of [100, 200]) assert.ok(Math.abs(g(casas, 'casa', area).valor.sugerido / (180 * Math.sqrt(area)) - 1) < 0.02);
  // Loja vai de um terço a três vezes a área.
  const loja = ad('loja', 70, 2000), longe = ad('loja', 60, 2000), r = g([loja, longe, ...casas.map((a) => ({ ...a, id: `l${a.id}`, uso: 'loja' }))], 'loja', 200);
  assert.ok(r.usadas.some((a) => a.id === loja.id)); assert.match(fora(r, longe), /Tamanho muito diferente/);
});

test('o título corrige o uso lido: apartamento não entra no aluguel de casa, e sala não vira loja', () => {
  const casas = [100, 120, 140, 160, 180].map((a) => ad('casa', a, 2500 + a)), apto = ad('casa', 91, 2900, { titulo: 'Apartamento com 3 quartos para alugar' });
  assert.match(fora(calcular(im('casa', 150), [...casas, apto], HOJE), apto), /Não é casa/);
  const lojas = [150, 180, 200, 220, 250].map((a) => ad('loja', a, a * 25)), sala = ad('loja', 210, 1900, { titulo: 'Sala comercial para alugar' });
  const ponto = ad('sala', 190, 4600, { titulo: 'Ponto comercial com 2 salas para alugar' }), mista = ad('loja', 205, 5100, { titulo: 'Sala comercial ou galpão' });
  const r = calcular(im('loja', 200), [...lojas, sala, ponto, mista], HOJE);
  assert.match(fora(r, sala), /Não é loja/); assert.ok(r.usadas.some((a) => a.id === ponto.id)); assert.ok(r.usadas.some((a) => a.id === mista.id));
  // O que foi digitado à mão fica como está.
  assert.doesNotMatch(fora(calcular(im('loja', 200), [...lojas, { ...sala, origem: 'manual' }], HOJE), sala), /Não é loja/);
});

test('o mesmo imóvel com o bairro escrito de outro jeito, ou com preço novo, conta uma vez só', () => {
  const g = (preco, bairro, x) => ad('galpao', 500, preco, { bairro, ...x }), rua = { endereco: 'Rua do Galpão' };
  const outros = [400, 450, 520, 600, 700].map((a) => ad('galpao', a, a * 18, { bairro: 'Centro' }));
  const novo = g(12000, 'Polocentro l', { ...rua, data: '2026-12-10' }), velho = g(10000, 'Polocentro l ( 2ª Etapa )', rua), igual = g(12000, 'Polocentro 1ª Etapa', rua);
  const r = calcular(im('galpao', 500), [...outros, velho, igual, novo], HOJE);
  assert.ok(r.usadas.some((a) => a.id === novo.id)); assert.match(fora(r, velho), /Repetida/); assert.match(fora(r, igual), /Repetida/);
  // Mesma porta, preço muito diferente: vale o anúncio mais novo.
  const antes = ad('galpao', 480, 5000, { endereco: 'Rua Miguel, 251', data: '2026-04-01' }), depois = ad('galpao', 480, 9500, { endereco: 'Rua Miguel, 251', data: '2026-11-01' });
  assert.match(fora(calcular(im('galpao', 500), [...outros, antes, depois], HOJE), antes), /mais nova, com outro preço/);
  // Bairro errado num dos portais, com a mesma rua, área e preço.
  const a = ad('loja', 200, 7500, { endereco: 'Avenida Goiás, 683', bairro: 'Centro', data: '2026-12-20' }), b = ad('loja', 200, 7500, { endereco: 'Avenida Goias, 683', bairro: 'São Carlos' });
  assert.match(fora(calcular(im('loja', 200), [a, b], HOJE), b), /Repetida/);
  // Salas do mesmo prédio são várias, e não uma repetida.
  const s = [40, 46, 60].map((m) => ad('sala', m, m * 50, { endereco: 'Rua Primeira, 480' }));
  assert.ok(s.every((x) => !/Repetida/.test(fora(calcular(im('loja', 100), s, HOJE), x))));
});

test('galpão compara a cidade sem a planta de terreno, e sem oferta do bairro a confiança fica baixa', () => {
  const l = [['Paraíso', 300], ['Setor Summerville', 270], ['Jundiaí', 320], ['Centro', 350], ['São João', 310], ['Eldorado', 330]].map(([bairro, a]) => ad('galpao', a, a * 17, { bairro }));
  const r = calcular({ ...im('galpao', 300), bairro: 'Vila Jaiara' }, l, HOJE);
  assert.equal(r.usadas.length, 6); assert.equal(r.confianca, 'baixa'); assert.equal(r.cliente.pode, false);
  assert.ok(r.usadas.every((a) => a.passos.find((p) => p.nome === 'Localização').fator === 1));
});

test('venda de loja: com cinco de tamanho parecido, prédio muito maior fica de fora', () => {
  const v = (a, m2, x) => ad('loja', a, a * m2, { negocio: 'venda', bairro: 'Centro', ...x });
  const perto = [120, 180, 220, 300, 400].map((a, i) => v(a, 3000 + i * 50)), grande = v(1600, 1200, { uso: 'predio' });
  const r = calcular({ bairro: 'Centro', partes: [{ uso: 'loja', area: 200 }] }, [...perto, grande], HOJE);
  assert.match(fora(r, grande), /Tamanho muito diferente/); assert.equal(r.construido.n, 5); assert.equal(r.cliente.pode, false);
  // Sem cinco parecidas, a grande volta a valer.
  assert.ok(calcular({ bairro: 'Centro', partes: [{ uso: 'loja', area: 200 }] }, [...perto.slice(0, 3), grande], HOJE).usadas.some((a) => a.id === grande.id));
});
