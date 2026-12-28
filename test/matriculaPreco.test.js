const test = require('node:test');
const assert = require('node:assert');
const { calcular } = require('../src/data/amostragem');
const { paraImovel, semPessoais, numero } = require('../src/data/matriculaPreco');

// Tudo aqui é inventado: nomes, números e anúncios.
const HOJE = new Date('2026-12-27T12:00:00Z');
const ad = (uso, bairro) => (i, m, preco, x) => ({ id: `${uso}${i}`, origem: 'busca', fonte: 'x', url: `https://exemplo.com/${uso}${i}`, negocio: 'venda', uso, bairro, cidade: 'Anápolis', data: '2026-11-01', preco, [uso === 'terreno' ? 'area' : 'construida']: m, ...x });
const doze = (f, base, m2) => Array.from({ length: 12 }, (_, i) => f(i, base + i * 4, Math.round((base + i * 4) * m2 * (0.94 + i * 0.01))));
const leitura = (x) => ({ ehMatricula: true, bairro: 'Jardim Europa', cidade: 'Anápolis-GO', rua: 'Rua Um', numero: '10', areaTerreno: 360, construcao: 'nenhuma', onus: [], ...x });
const digitado = (x) => ({ cidade: 'Anápolis', bairro: 'Jardim Europa', frentes: [{ rua: 'Rua Um, 10', medida: 0 }], ...x });

test('Matrícula ou digitado: o mesmo imóvel dá a mesma resposta, em todos os tipos', () => {
  const casos = [
    ['lote', leitura({ tipo: 'terreno' }), digitado({ tipo: 'terreno', area: 360, partes: [] }), doze(ad('terreno', 'Jardim Europa'), 340, 750)],
    ['casa', leitura({ tipo: 'casa', construcao: 'averbada', areaConstruida: '150,50' }), digitado({ tipo: 'casa', area: 360, partes: [{ uso: 'casa', area: 150.5 }] }), doze(ad('casa', 'Jardim Europa'), 120, 3800)],
    ['apartamento', leitura({ tipo: 'apartamento', areaPrivativa: '74,8500', areaTerreno: 2450, bairro: 'Bairro Jundiaí' }), digitado({ tipo: 'apartamento', bairro: 'Jundiaí', area: 0, partes: [{ uso: 'apartamento', area: 74.85 }] }), doze(ad('apartamento', 'Jundiaí'), 60, 6000)],
    ['galpão', leitura({ tipo: 'galpao', construcao: 'averbada', areaConstruida: 500, areaTerreno: 900 }), digitado({ tipo: 'galpao', area: 900, partes: [{ uso: 'galpao', area: 500 }] }), doze(ad('galpao', 'Jardim Europa'), 400, 1800)],
    ['prédio', leitura({ tipo: 'predio', construcao: 'averbada', areaConstruida: 503, areaTerreno: 412.5, partes: [{ uso: 'terreo', area: 298 }, { uso: 'andar', area: 205 }] }),
      digitado({ tipo: 'comercial', area: 412.5, partes: [{ uso: 'loja', area: 298 }, { uso: 'andar', area: 205 }] }), doze(ad('loja', 'Jardim Europa'), 200, 3000)],
  ];
  for (const [nome, l, d, anuncios] of casos) {
    const daMatricula = calcular(paraImovel(l).imovel, anuncios, HOJE), aMao = calcular(d, anuncios, HOJE);
    assert.ok(aMao.valor && aMao.valor.sugerido, `${nome}: saiu preço`);
    assert.deepStrictEqual(daMatricula, aMao, nome);
  }
});

test('Construção que o papel não mede nunca some sem aviso', () => {
  const citada = paraImovel(leitura({ tipo: 'casa', construcao: 'citada' }));
  assert.equal(citada.construcao, 'falta'); assert.equal(citada.imovel.tipo, 'casa'); assert.deepEqual(citada.imovel.partes, []);
  assert.match(citada.conferir.map((x) => x.texto).join(' '), /não diz a área dela/);
  // Averbada sem a área é o mesmo caso.
  assert.equal(paraImovel(leitura({ tipo: 'casa', construcao: 'averbada', areaConstruida: null })).construcao, 'falta');
  // Só o lote no papel: o app pergunta, porque a casa pode não estar averbada.
  assert.equal(paraImovel(leitura({ tipo: 'terreno' })).construcao, 'pergunta');
  // Quem quer só o lote recebe o preço, com o aviso de que falta a construção.
  const r = calcular({ bairro: 'Jardim Europa', area: 360, partes: [], construcaoSemArea: true }, doze(ad('terreno', 'Jardim Europa'), 340, 750), HOJE);
  assert.equal(r.cliente.pode, false); assert.match(r.cliente.motivo, /área dela não entrou/); assert.match(r.falta[0], /só do lote/);
});

test('Lê o que matrícula antiga traz: medidas no lugar da área, nome do loteamento, dúvida', () => {
  const l = paraImovel(leitura({ areaTerreno: null, bairro: 'Loteamento denominado Vila Jayara', medidas: { frente: '11,00 metros', fundos: '11,00 metros', ladoDireito: '29,50 m', ladoEsquerdo: '30,50 m' }, parteDoLote: true, anoUltimoAto: 1979, duvidas: ['rua'], onus: ['hipoteca'] }));
  assert.equal(l.imovel.area, 330); assert.equal(l.imovel.bairro, 'Vila Jaiara'); assert.equal(l.imovel.frentes[0].medida, 11);
  const t = l.conferir.map((x) => x.texto).join('\n');
  for (const re of [/pelas medidas/, /parte de um lote/, /1979/, /Difícil de ler: rua/, /hipoteca/]) assert.match(t, re);
  assert.equal(numero('1.234,56'), 1234.56); assert.equal(numero('2.450'), 2450); assert.equal(numero('74,8500'), 74.85);
});

test('Nome e CPF: a leitura não devolve, e o Histórico não guarda documento', () => {
  const l = paraImovel(leitura({ rua: 'Rua Um, CPF 000.000.000-00', onus: ['penhora em favor de 11.111.111/1111-11'], proprietarios: [{ nome: 'FULANO INVENTADO', documento: '000.000.000-00' }] }));
  assert.doesNotMatch(JSON.stringify(l), /000\.000|11\.111|FULANO/);
  const g = semPessoais({ valor: 10, quando: new Date(0), matricula: { proprietarios: [{ nome: 'Fulano', documento: '000.000.000-00' }], atos: [{ resumo: 'vendeu a Beltrana, CPF 111.111.111-11, e à firma 11.111.111/1111-11' }] } });
  assert.doesNotMatch(JSON.stringify(g), /\d{3}\.\d{3}\.\d{3}|\/1111|"documento"/); assert.equal(g.valor, 10); assert.ok(g.quando instanceof Date);
});

const casaDe = (m2s, x) => calcular({ bairro: 'Vila Jaiara', area: 300, partes: [{ uso: 'casa', area: 150 }], ...x }, m2s.map((m2, i) => ad('casa', 'Vila Jaiara')(i, 150, Math.round(150 * m2 / 0.9 / 10) * 10, { area: 300, endereco: `Rua ${i + 1}, ${i}` })), HOJE);
const cheia = [2600, 2900, 3200, 3500, 3650, 3750, 3850, 3950, 4000, 4050, 4150, 4250, 4400, 4600, 4900, 5300];
const comVao = [2000, 2100, 2200, 2300, 2400, 2450, 2500, 2550, 3300, 3350, 3400, 3500, 3600, 3700, 3800, 3900];

test('Casa: acabamento muda o lugar na fila, e a faixa cerca o preço', () => {
  const [s, m, a] = ['simples', 'medio', 'alto'].map((acabamento) => casaDe(cheia, { acabamento }));
  assert.ok(s.valor.sugerido < m.valor.sugerido && m.valor.sugerido < a.valor.sugerido);
  assert.ok(m.valor.minimo < m.valor.sugerido && m.valor.sugerido < m.valor.maximo);
});

test('Casa pode ir ao cliente só com fila cheia, 12 do bairro e acabamento médio', () => {
  const sim = casaDe(cheia).cliente;
  assert.equal(sim.pode, true); assert.match(sim.motivo, /São 16 casas do bairro.*acabamento é médio/);
  const nao = (r, re) => { assert.equal(r.cliente.pode, false); assert.match(r.cliente.motivo, re); };
  nao(casaDe(cheia.slice(2, 13)), /Só 11 casas do bairro.*precisas 12/);
  nao(casaDe(cheia, { acabamento: 'alto' }), /Só o acabamento médio foi testado/);
  // Vão no meio da fila: a confiança é média, mas o preço anda se a busca trouxer outros anúncios.
  nao(casaDe(comVao), /Com outros anúncios, o preço pode mudar \d+%/);
  assert.equal(casaDe(comVao).confianca, 'media');
  // Tamanho: só de 120 a 200 m², inclusive. Os anúncios são os mesmos.
  const de = (area) => casaDe(cheia, { partes: [{ uso: 'casa', area }] });
  for (const area of [120, 200]) assert.equal(de(area).cliente.pode, true, `${area} m²`);
  for (const area of [80, 119, 201, 280]) { nao(de(area), /Só casas de 120 a 200 m² foram testadas/); assert.ok(de(area).valor.sugerido, `${area} m²: o preço continua saindo`); }
  // Matrícula com a mesma casa recebe o mesmo aviso.
  const daMatricula = paraImovel(leitura({ tipo: 'casa', bairro: 'Vila Jaiara', rua: null, numero: null, areaTerreno: 300, construcao: 'averbada', areaConstruida: 150 })).imovel;
  assert.equal(casaDe(cheia, daMatricula).cliente.pode, true);
});

test('Casa só vai ao cliente se o preço bate com o das casas de tamanho próximo', () => {
  // 16 casas: `grandes` têm 260 m², as outras 150. O m² já vem ajustado pelo tamanho, então só o preço delas muda a fila.
  const fila = (grandes, desconto) => calcular({ bairro: 'Vila Jaiara', area: 300, partes: [{ uso: 'casa', area: 150 }] }, cheia.map((m2, i) => {
    const construida = i % 16 < grandes ? 260 : 150;
    return ad('casa', 'Vila Jaiara')(i, construida, Math.round(construida * 4000 * (construida === 260 ? 1 - desconto : 1) * (1 + (i % 5) / 50) / 10) * 10 + i * 100, { area: 300, endereco: `Rua ${i + 1}, ${i}` });
  }), HOJE);
  const bate = fila(6, 0.1), puxa = fila(8, 0.3), poucas = fila(9, 0.1);
  assert.equal(bate.cliente.pode, true); assert.equal(bate.construido.porte.n, 10);
  assert.equal(puxa.construido.porte.n, 8); assert.equal(puxa.cliente.pode, false); assert.ok(puxa.construido.porte.dif > 0.08); assert.ok(puxa.valor.sugerido, 'o preço continua saindo');
  assert.equal(poucas.cliente.pode, false); assert.match(poucas.cliente.motivo, /Só 7 casas do bairro têm tamanho próximo do seu. São precisas 8/);
});

test('Apartamento não vai ao cliente nem com preços próximos: depende do prédio', () => {
  const iguais = calcular({ bairro: 'Jundiaí', partes: [{ uso: 'apartamento', area: 75 }] }, doze(ad('apartamento', 'Jundiaí'), 60, 6000), HOJE);
  assert.equal(iguais.cliente.pode, false); assert.match(iguais.cliente.motivo, /depende muito do prédio/);
});

test('Casa não se mistura com loja nem com lote, e apartamentos iguais do mesmo prédio contam', () => {
  const casas = doze(ad('casa', 'Vila Jaiara'), 130, 3500), loja = ad('loja', 'Vila Jaiara')(99, 150, 900000), lote = ad('casa', 'Jaiara')(98, 300, 330000);
  const r = calcular({ bairro: 'Vila Jaiara', partes: [{ uso: 'casa', area: 150 }] }, [...casas, loja, lote], HOJE);
  assert.match(r.fora.find((a) => a.id === 'loja99').motivo, /Não é casa/);
  assert.match(r.fora.find((a) => a.id === 'casa98').motivo, /pode ser a do terreno/);
  const comercial = calcular({ bairro: 'Vila Jaiara', partes: [{ uso: 'loja', area: 150 }] }, casas, HOJE);
  assert.match(comercial.fora[0].motivo, /imóvel de morar/);
  const predio = [520, 545, 570, 595, 620].map((p, i) => ad('apartamento', 'Jundiaí')(i, 75, p * 1000, { endereco: 'Avenida Inventada, 500', condominio: true }));
  assert.equal(calcular({ bairro: 'Jundiaí', partes: [{ uso: 'apartamento', area: 75 }] }, predio, HOJE).construido.n, 5);
});
