const test = require('node:test');
const assert = require('node:assert/strict');
const { calcular, fatorArea } = require('../src/data/amostragem');

const HOJE = new Date('2026-12-25T12:00:00Z');
const IMOVEL = { cidade: 'Anápolis', bairro: 'Centro', area: 4900 };
let seq = 0;
const am = (area, m2, x = {}) => ({ fonte: 'teste', url: `https://exemplo.com/${++seq}`, bairro: 'Centro', data: '2026-11-01', area, preco: Math.round(area * m2) + seq, ...x });
const calc = (lista, x = {}) => calcular({ ...IMOVEL, ...x }, lista, HOJE);

test('fator de área: expoente 1/4 até 30% de diferença, 1/8 acima', () => {
  assert.equal(fatorArea(1000, 1000), 1);
  assert.ok(Math.abs(fatorArea(1200, 1000) - 1.2 ** 0.25) < 1e-9);
  assert.ok(Math.abs(fatorArea(360, 4900) - (360 / 4900) ** 0.125) < 1e-9);
  assert.equal(fatorArea(0, 1000), 1);
});

test('cinco amostras parecidas dão preço, faixa e confiança média', () => {
  const r = calc([am(4900, 1000), am(4500, 1050), am(5200, 980), am(4000, 1020), am(6000, 960)]);
  assert.equal(r.situacao, 'preco');
  assert.equal(r.confianca, 'media');
  assert.ok(r.valor.minimo < r.valor.sugerido && r.valor.sugerido < r.valor.maximo);
  // pedido de ~1.000/m² menos 10% de oferta
  assert.ok(r.m2.sugerido > 850 && r.m2.sugerido < 950, String(r.m2.sugerido));
});

test('os passos de cada amostra reconstroem o valor ajustado', () => {
  const r = calc([am(1000, 2000), am(2000, 1800), am(3000, 1700), am(4000, 1500), am(5000, 1400)]);
  for (const a of r.usadas) {
    const f = a.passos.reduce((x, p) => x * p.fator, 1);
    assert.ok(Math.abs(a.m2Bruto * f - a.m2Ajustado) / a.m2Ajustado < 0.005);
    assert.ok(a.passos.every((p) => p.motivo));
  }
});

test('sem amostra e com duas amostras não há número nenhum', () => {
  for (const lista of [[], [am(4900, 1000), am(4800, 1000)]]) {
    const r = calc(lista);
    assert.equal(r.situacao, 'insuficiente');
    assert.equal(r.valor, null);
    assert.equal(r.m2, null);
    assert.ok(r.falta.length);
  }
});

test('três ou quatro amostras parecidas dão só faixa, sem preço sugerido', () => {
  const r = calc([am(4900, 1000), am(4500, 1010), am(5200, 990)]);
  assert.equal(r.situacao, 'faixa');
  assert.equal(r.valor.sugerido, null);
  assert.ok(r.valor.minimo > 0);
});

test('poucas amostras que exigem ajuste grande não sustentam nem faixa', () => {
  const r = calc([am(360, 2000), am(400, 2000), am(420, 2000)]);
  assert.equal(r.situacao, 'insuficiente');
});

test('só lotes pequenos nunca cravam o preço de uma área grande', () => {
  const r = calc([360, 380, 400, 420, 450, 500, 520].map((a) => am(a, 2000)));
  assert.notEqual(r.situacao, 'preco');
  assert.ok(r.falta.some((f) => /porte parecido/.test(f)));
});

test('preços muito espalhados não viram número', () => {
  const r = calc([am(4900, 472), am(3000, 800), am(1500, 1200), am(1000, 1700), am(800, 2300), am(600, 2772)]);
  assert.notEqual(r.situacao, 'preco');
  assert.ok(r.falta.length);
  const comErro = calc([am(4900, 1000), am(4800, 1010), am(4700, 990), am(5000, 1005), am(5100, 995), am(4600, 1700)]);
  assert.match(comErro.fora[0].motivo, /Fora da curva: 6\d% acima/);
  assert.equal(comErro.contagem.usadas, 5);
});

test('cada exclusão sai com o motivo', () => {
  const casos = [
    [am(100, 2000), /Pequena demais/],
    [am(200000, 100), /Grande demais/],
    [am(4000, 1000, { data: '2023-01-01' }), /Antiga demais/],
    [am(4000, 1000, { cidade: 'Goiânia' }), /outra cidade/],
    [am(4000, 1000, { semProva: true }), /sem link/],
    [am(4000, 1000, { temConstrucao: true }), /Tem construção/],
    [am(4000, 1000, { ignorar: true }), /Você tirou/],
    [am(4000, 1000, { bairro: 'Bairro Que Não Existe Xyz' }), /outro bairro/],
    [{ area: 4000 }, /Falta o preço/],
  ];
  for (const [a, motivo] of casos) {
    const r = calc([a]);
    assert.equal(r.usadas.length, 0);
    assert.match(r.fora[0].motivo, motivo);
  }
});

test('anúncio repetido conta uma vez, e fica o negócio fechado', () => {
  const r = calc([
    { fonte: 'zap', bairro: 'Centro', area: 5000, preco: 5e6 },
    { fonte: 'corretor', bairro: 'Centro', area: 5000, preco: 5e6, natureza: 'fechado' },
  ]);
  assert.equal(r.usadas.length, 1);
  assert.equal(r.usadas[0].natureza, 'fechado');
  assert.match(r.fora[0].motivo, /Repetida/);
});

test('preço fechado não leva desconto de oferta; pedido leva o que foi definido', () => {
  const r = calc([am(4900, 1000, { natureza: 'fechado' }), am(4900, 1001)], { descontoOferta: 5 });
  const [fechado, pedido] = ['fechado', 'pedido'].map((n) => r.usadas.find((a) => a.natureza === n));
  assert.ok(Math.abs(fechado.m2Ajustado - 1000) <= 1);
  assert.ok(Math.abs(pedido.m2Ajustado - 951) <= 1);
});

test('valor da construção sai do preço da amostra para sobrar o terreno', () => {
  const r = calc([am(4900, 1000, { natureza: 'fechado', temConstrucao: true, valorConstrucao: 980000 })]);
  assert.ok(Math.abs(r.usadas[0].m2Ajustado - 800) <= 1);
});

test('construções: custo e aluguel saem lado a lado, e uma conta só não vira preço', () => {
  const lista = [1000, 1010, 990, 1005, 995].map((m2, i) => am(4900 + i, m2));
  const terreno = calc(lista), so = calc(lista, { comConstrucoes: true, valorConstrucoes: 1e6 });
  assert.equal(so.m2.sugerido, terreno.m2.sugerido);
  assert.equal(so.conjunto.contas.length, 1);
  assert.equal(so.conjunto.valor, null);
  assert.deepEqual(so.valor, terreno.terreno);
  assert.equal(so.conjunto.contas[0].valor, terreno.terreno.sugerido + 1e6);
  const duas = calc(lista, { comConstrucoes: true, valorConstrucoes: 1e6, aluguel: 50000 });
  assert.equal(duas.conjunto.contas.find((c) => c.id === 'renda').valor, 5670000);   // 50 mil − 15% × 12 ÷ 9%
  assert.ok(duas.valor.minimo < duas.valor.sugerido && duas.valor.sugerido < duas.valor.maximo);
});

test('só preço pedido nunca chega a confiança alta; com fechados chega', () => {
  const lista = (n) => Array.from({ length: 14 }, (_, i) => am(4500 + i * 50, 1000 + (i % 3) * 10, i < n ? { natureza: 'fechado' } : {}));
  assert.equal(calc(lista(0)).confianca, 'media');
  assert.equal(calc(lista(14)).confianca, 'alta');
});

test('entrada torta não derruba o cálculo', () => {
  assert.ok(calcular({}, [], HOJE).erro);
  assert.ok(calcular(undefined, undefined, HOJE).erro);
  const r = calc([null, 5, 'x', { area: 'abc', preco: -1 }, { area: 1e9, preco: 1 }]);
  assert.equal(r.usadas.length, 0);
  assert.equal(r.fora.length, 5);
});

// ── Caso de referência: área com três frentes no Centro e sete ofertas de 2026 ──
const FRENTES = [{ rua: 'Rua Rui Barbosa', medida: 83 }, { rua: 'Avenida Goiás', medida: 61 }, { rua: 'Rua 14 de Julho', medida: 57 }];
const ESTUDO = [
  [4316, 4300000, '2026-11-24', { endereco: 'Rua Quintino Bocaiúva' }], [627, 850000, '2026-08-13'], [400, 850000, '2026-09-24'],
  [342, 500000, '2025-11-27'], [300, 250000, '2026-06-02'], [180, 300000, '2026-05-15'],
  [484.52, 1600000, '2026-02-12', { endereco: 'Rua Engenheiro Portela', valorConstrucao: 154493 }],
].map(([area, preco, data, x], i) => ({ fonte: 'estudo', url: `https://exemplo.com/estudo/${i}`, bairro: i % 2 ? 'Setor Central' : 'Centro', area, preco, data, ...x }));
const TRES_FRENTES = { cidade: 'Anápolis', bairro: 'Centro', area: 4894.38, frentes: FRENTES };

test('caso de referência: sete amostras dão R$ 1.624/m² e R$ 7,95 milhões de terreno', () => {
  const r = calcular(TRES_FRENTES, ESTUDO, HOJE);
  assert.equal(Math.round(r.imovel.pgv.valor), 1206);          // média das três ruas pela medida
  assert.equal(r.contagem.usadas, 7);
  assert.ok(Math.abs(r.usadas.reduce((x, a) => x + a.m2Ajustado, 0) / 7 - 1476) <= 1);
  assert.ok(Math.abs(r.m2.sugerido - 1624) <= 1, String(r.m2.sugerido));
  assert.equal(r.terreno.sugerido, 7950000);
  assert.ok(Math.abs(r.terreno.minimo - 6760000) <= 20000 && Math.abs(r.terreno.maximo - 9132000) <= 20000, JSON.stringify(r.terreno));
  assert.equal(r.confianca, 'baixa');                          // uma só de porte parecido, cinco sem rua
  assert.equal(r.imovel.ajusteImovel, 10);
});

test('caso de referência com construções: três contas, média perto de R$ 9,3 milhões', () => {
  const pronta = { fonte: 'estudo', url: 'https://exemplo.com/estudo/9', bairro: 'Centro', area: 1010, preco: 2800000, data: '2026-08-01', temConstrucao: true, pgv: 1206 };
  const r = calcular({ ...TRES_FRENTES, comConstrucoes: true, areaLojas: 3000, areaGalpoes: 2500, aluguel: 70100, aluguelEstimado: true }, [...ESTUDO, pronta], HOJE);
  const conta = Object.fromEntries(r.conjunto.contas.map((c) => [c.id, c.valor / 1e6]));
  assert.ok(Math.abs(conta.renda - 7.2) < 0.1, String(conta.renda));
  assert.ok(Math.abs(conta.ofertas - 9.9) < 0.1, String(conta.ofertas));
  assert.ok(Math.abs(conta.custo - 10.8) < 0.15, String(conta.custo));
  assert.ok(Math.abs(r.valor.sugerido / 1e6 - 9.3) < 0.1, String(r.valor.sugerido));
  assert.equal(r.terreno.sugerido, 7950000);                   // o terreno continua em linha separada
  assert.ok(r.fora.some((a) => a.area === 1010 && /não foi separado/.test(a.motivo)));
});

test('rua do anúncio: usa a planta por rua, e corrigir a rua muda a conta', () => {
  const antes = calcular(TRES_FRENTES, ESTUDO, HOJE).usadas.find((a) => a.area === 627);
  assert.equal(antes.ruaIncerta, true);
  assert.match(antes.passos.at(-1).motivo, /não diz a rua/);
  const com = ESTUDO.map((a) => (a.area === 627 ? { ...a, endereco: 'Av. Goiás, 100' } : a));
  const depois = calcular(TRES_FRENTES, com, HOJE).usadas.find((a) => a.area === 627);
  assert.equal(depois.ruaIncerta, false);
  assert.ok(depois.m2Ajustado < antes.m2Ajustado);
  const definido = calcular({ ...TRES_FRENTES, pgvSemRua: 1000 }, ESTUDO, HOJE).usadas.find((a) => a.area === 627);
  assert.ok(definido.m2Ajustado < antes.m2Ajustado);
  const travessa = calcular(TRES_FRENTES, ESTUDO.map((a) => (a.area === 627 ? { ...a, endereco: 'Travessa Júlio Guerra' } : a)), HOJE);
  assert.ok(travessa.fora.some((a) => /Local muito diferente/.test(a.motivo)));
});

test('anúncio de outra cidade, de condomínio ou velho demais sai com o motivo', () => {
  const casos = [
    [{ titulo: 'Lote à venda em Goianápolis' }, /Goianápolis/], [{ titulo: 'Terreno no Condomínio Mansões do Lago' }, /condomínio/],
    [{ condominio: true }, /condomínio/], [{ data: '2025-10-01' }, /Antiga/],
  ];
  for (const [x, re] of casos) assert.match(calc([am(4900, 1000, x)]).fora[0].motivo, re);
  assert.equal(calc([am(4900, 1000, { titulo: 'Terreno/lote/condomínio à venda, saída para Goiânia' })]).usadas.length, 1);
  assert.equal(calc([am(4900, 1000, { data: '2025-10-01', natureza: 'fechado' })]).usadas.length, 1);
});

test('nome da rua: abreviação casa, palavra solta não', () => {
  const { valorDaRua } = require('../src/data/pgvRuasCentro');
  assert.equal(valorDaRua('R. Eng. Portela, 559').valor, 1350);
  assert.equal(valorDaRua('Avenida Sen. José Lourenço Dias').valor, 1250);
  assert.equal(valorDaRua('Rua Antônio Xavier Filho').valor, 500);
  assert.equal(valorDaRua('frente para o Setor Central, Goiás'), null);
  assert.equal(valorDaRua(''), null);
});

test('comercial grande no formulário comum não multiplica terreno por preço de construído', async () => {
  const { calcularPreco } = require('../src/data/precificador');
  const r = await calcularPreco({ tipo: 'comercial', finalidade: 'venda', cidade: 'Anápolis', bairro: 'Centro', metragem: 4894 });
  assert.equal(r.erro, true);
  assert.match(r.mensagem, /Amostragem/);
});

test('anúncio repetido em outro portal, preço de enfeite e obra não dita ficam de fora', () => {
  const x = (area, preco, o) => ({ origem: 'busca', fonte: 'x', bairro: 'Centro', cidade: 'Anápolis', data: '2026-10-01', area, preco, ...o });
  const r = calcular({ bairro: 'Centro', area: 4900 }, [
    x(4316, 4300000), x(4300, 4300000, { endereco: 'Rua Firmo de Velasco, 10' }), x(1000, 6999),
    x(1010, 2800000, { temConstrucao: true }), x(1010, 2500000, { endereco: 'Rua Xavier de Almeida, 115' }), x(1550, 2250000),
  ], new Date('2026-12-26T12:00:00Z'));
  assert.deepEqual(r.usadas.map((a) => a.area).sort((a, b) => a - b), [1550, 4300]);
  const motivo = (area, preco) => r.fora.find((a) => a.area === area && a.preco === preco).motivo;
  assert.match(motivo(4316, 4300000), /quase a mesma área/);
  assert.match(motivo(1000, 6999), /não é de venda/);
  assert.match(motivo(1010, 2500000), /mesma área diz que há construção/);
});
