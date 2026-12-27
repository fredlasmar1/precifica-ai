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

// ── Área com três frentes no Centro: ofertas do bairro e áreas do mesmo porte na cidade ──
const FRENTES = [{ rua: 'Rua Rui Barbosa', medida: 83 }, { rua: 'Avenida Goiás', medida: 61 }, { rua: 'Rua 14 de Julho', medida: 57 }];
const ESTUDO = [
  [4316, 4300000, '2026-11-24', { endereco: 'Rua Quintino Bocaiúva' }], [627, 850000, '2026-08-13'], [400, 850000, '2026-09-24'],
  [342, 500000, '2025-11-27'], [300, 250000, '2026-06-02'], [180, 300000, '2026-05-15'],
  [484.52, 1600000, '2026-02-12', { endereco: 'Rua Engenheiro Portela', valorConstrucao: 154493 }],
].map(([area, preco, data, x], i) => ({ fonte: 'estudo', url: `https://exemplo.com/estudo/${i}`, bairro: i % 2 ? 'Setor Central' : 'Centro', area, preco, data, ...x }));
const PORTE = [[4650, 7000000], [4360, 5232000], [3265, 2500000], [3160, 4500000]].map(([area, preco], i) => ({ fonte: 'estudo', url: `https://exemplo.com/porte/${i}`, bairro: 'Jundiaí', area, preco, data: '2026-10-01' }));
const TRES_FRENTES = { cidade: 'Anápolis', bairro: 'Centro', area: 4894.38, frentes: FRENTES };

test('terreno: média das ofertas do bairro com o valor do meio das áreas de porte parecido', () => {
  const r = calcular(TRES_FRENTES, [...ESTUDO, ...PORTE], HOJE), [b, p] = r.comparacoes;
  assert.equal(Math.round(r.imovel.pgv.valor), 1206);          // média das três ruas pela medida
  assert.equal(r.imovel.ajusteImovel, 0);                      // a média das frentes já conta a esquina
  assert.deepEqual([b.n, p.n], [7, 5]);                        // a de 4.316 m² entra nas duas
  const doMeio = p.amostras.map((a) => a.exato).sort((x, y) => x - y)[2];
  assert.equal(p.exato, doMeio);
  assert.ok(Math.abs(r.terreno.exato - (b.exato + p.exato) / 2) < 1e-6);
  assert.ok(r.valor.minimo <= r.valor.sugerido * 0.8501 && r.valor.maximo >= r.valor.sugerido * 1.1499);
  // Sem as áreas de porte parecido o preço sai só do bairro, e a confiança cai.
  const so = calcular(TRES_FRENTES, ESTUDO, HOJE);
  assert.equal(so.confianca, 'baixa');
  assert.match(so.falta.join(' '), /porte parecido na cidade/);
});

test('mesmo terreno em duas ruas usa a média delas e avisa', () => {
  const outra = { ...ESTUDO[0], url: 'https://exemplo.com/outra', endereco: 'Rua Rui Barbosa' };
  const r = calcular(TRES_FRENTES, [...ESTUDO, outra], HOJE);
  assert.match(r.falta.join(' '), /dois endereços/);
  const v = [ESTUDO, ESTUDO.map((a, i) => (i ? a : outra)), [...ESTUDO, outra]].map((l) => calcular(TRES_FRENTES, l, HOJE).usadas.find((a) => a.area === 4316).m2Ajustado);
  assert.ok(v[2] < v[0] && v[2] > v[1], String(v));
  // Lote pequeno de mesmo preço em rua diferente é outro lote.
  const lote = (endereco, i) => ({ fonte: 'x', url: `https://exemplo.com/l${i}`, bairro: 'Centro', area: 360, preco: 400000, endereco });
  assert.equal(calcular({ bairro: 'Centro', area: 400, frentes: FRENTES }, [lote('Rua Rui Barbosa', 1), { ...lote('Avenida Goiás', 2), area: 361 }], HOJE).usadas.length, 2);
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

// ── Defeitos vistos na primeira busca de verdade ──
const lote = (id, area, preco, x) => ({ id, fonte: 'x', origem: 'busca', url: `https://exemplo.com/${id}`, bairro: 'Jardim Europa', area, preco, data: '2026-12-01', ...x });
const LOTE = { bairro: 'Jardim Europa', area: 360 };
const motivo = (r, id) => (r.fora.find((a) => a.id === id) || {}).motivo || '';

test('anúncio velho não derruba o novo do mesmo preço, e lote igual em outro bairro não é repetido', () => {
  const r = calcular(LOTE, [lote('velho', 360, 280000, { data: '2025-04-01', endereco: 'Avenida L-01' }), lote('novo', 360, 280000), lote('longe', 360, 280000, { bairro: 'Anápolis City', endereco: 'Avenida Marginal' })], HOJE);
  assert.match(motivo(r, 'velho'), /Antiga/);
  assert.ok(!r.fora.some((a) => a.id === 'novo' || (a.id === 'longe' && /Repetida/.test(a.motivo))));
});

test('"Jardim Europa I e II" é o Jardim Europa, e "Jundiaí II" não vira Jundiaí', () => {
  const { normBairro } = require('../src/data/amostragem');
  assert.equal(normBairro('Jardim Europa I e II'), normBairro('Jardim Europa'));
  assert.notEqual(normBairro('Jundiaí II'), normBairro('Jundiaí'));
});

test('com cinco ofertas parecidas, a área dez vezes maior sai; sem elas, fica', () => {
  const lotes = [240, 260, 280, 300, 310].map((p, i) => lote(`l${i}`, 360, p * 1000)), gleba = lote('gleba', 4900, 4000000);
  assert.match(motivo(calcular(LOTE, [...lotes, gleba], HOJE), 'gleba'), /Tamanho muito diferente/);
  assert.equal(motivo(calcular(LOTE, [...lotes.slice(0, 3), gleba], HOJE), 'gleba'), '');
});

test('endereço da imobiliária não vira endereço do imóvel', () => {
  const x = { endereco: 'Avenida Santos Dumont, 100' };
  const r = calcular(LOTE, [lote('a', 360, 280000, x), lote('b', 444, 320000, x), lote('c', 360, 300000, { endereco: 'Rua L-009' })], HOJE);
  assert.deepEqual(r.usadas.map((a) => [a.id, a.endereco]).sort(), [['a', ''], ['b', ''], ['c', 'Rua L-009']]);
});

test('Dois ou mais anúncios caros não escondem um ao outro, e um anúncio só não decide a confiança', () => {
  const x = (i, area, preco) => ({ fonte: 'x', url: `https://exemplo.com/j${i}`, bairro: 'Jardim Europa', area, preco, data: '2026-10-01' });
  const bons = [[400, 300000], [420, 310000], [800, 600000], [540, 350000], [300, 220000], [900, 640000], [450, 330000]].map(([a, p], i) => x(i, a, p));
  const caros = [[850, 1700000], [320, 850000], [590, 1550000]].map(([a, p], i) => x(20 + i, a, p));
  const im = { bairro: 'Jardim Europa', area: 360 }, r = calcular(im, [...bons, ...caros], HOJE);
  assert.equal(r.fora.filter((a) => /dobro/.test(a.motivo)).length, 3);
  for (const a of bons) {
    const s = calcular(im, [...bons, ...caros].filter((z) => z !== a), HOJE);
    assert.ok(Math.abs(s.m2.sugerido / r.m2.sugerido - 1) < 0.1, `sem ${a.area}: ${s.m2.sugerido} contra ${r.m2.sugerido}`);
  }
  const meio = calcular(im, [[360, 200000], [360, 210000], [370, 205000], [365, 215000], [380, 400000]].map(([a, p], i) => x(40 + i, a, p)), HOJE);
  assert.equal(meio.confianca, 'baixa'); assert.match(meio.falta.join(' '), /Tirar um anúncio só/);
});

test('A cidade com a sigla do estado é a mesma cidade', () => {
  const x = (cidade, i) => ({ fonte: 'x', url: `https://exemplo.com/c${i}`, bairro: 'Jardim Europa', cidade, area: 360 + i, preco: 280000 + i * 1000, data: '2026-10-01' });
  const nomes = ['Anápolis/GO', 'Anápolis - GO', 'Anápolis-Go', 'Anápolis, GO', 'Anapolis', 'Anápolis, Goiás'];
  const r = calcular({ bairro: 'Jardim Europa', area: 360 }, [...nomes, 'Goiânia/GO'].map(x), HOJE);
  assert.equal(r.usadas.length, nomes.length);
  assert.match(r.fora[0].motivo, /outra cidade \(Goiânia\/GO\)/);
});

test('O app diz se o preço pode ir para o cliente, e por quê', () => {
  const x = (i, area, preco) => ({ fonte: 'x', url: `https://exemplo.com/v${i}`, bairro: 'Jardim Europa', area, preco, data: '2026-10-01' });
  const firmes = [280, 290, 300, 295, 285, 305, 310, 275, 288].map((p, i) => x(i, 360 + i * 3, p * 1000)), im = { bairro: 'Jardim Europa', area: 360 };
  const bom = calcular(im, firmes, HOJE);
  assert.equal(bom.cliente.pode, true); assert.match(bom.cliente.motivo, /9 ofertas do bairro/);
  const poucos = calcular(im, firmes.slice(0, 6), HOJE);
  assert.equal(poucos.cliente.pode, false); assert.match(poucos.cliente.motivo, /Só 6 ofertas/);
  const loja = calcular({ bairro: 'Centro', partes: [{ uso: 'loja', area: 200 }] }, [], HOJE);
  assert.equal(loja.cliente.pode, false); assert.match(loja.cliente.motivo, /imóvel comercial ainda muda/);
});
