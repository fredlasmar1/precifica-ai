const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');

// O PDFKit vira um caderno: anota cada texto e a posição, sem depender de ler um PDF.
class Caderno extends require('events') {
  constructor() { super(); this.paginas = [[]]; this.p = 0; this.tam = 10; Caderno.ultimo = this; }
  addPage() { this.paginas.push([]); this.p = this.paginas.length - 1; return this; }
  switchToPage(i) { this.p = i; return this; }
  bufferedPageRange() { return { start: 0, count: this.paginas.length }; }
  fontSize(t) { this.tam = t; return this; }
  widthOfString(t) { return String(t).length * this.tam * 0.5; }
  text(t, x, y, o) { assert.equal(o.lineBreak, false); assert.ok(y < 842 && Number.isFinite(x) && Number.isFinite(y), `fora da página: ${t}`); this.paginas[this.p].push(String(t)); return this; }
  end() { this.emit('data', Buffer.from('%PDF')); this.emit('end'); }
}
for (const m of ['font', 'fillColor', 'strokeColor', 'lineWidth', 'rect', 'roundedRect', 'circle', 'moveTo', 'lineTo', 'fill', 'stroke', 'link', 'image']) Caderno.prototype[m] = function () { return this; };
const original = Module._load;
Module._load = function (nome, ...r) { return nome === 'pdfkit' ? Caderno : original.call(this, nome, ...r); };
const { gerarEstudoPdf } = require('../src/data/estudoPdf');
const { refazer, imovelDe, TIPO, paraHistorico } = require('../src/data/estudar');
const { calcular } = require('../src/data/amostragem');

// Anúncios inventados, só para exercitar o código.
const M2 = { casa: [3900, 19], apartamento: [4200, 27], terreno: [650, 0], comercial: [2300, 19], galpao: [1500, 15], sala: [0, 32] };
const anuncios = (tipo, finalidade, n = 16) => Array.from({ length: n }, (_, i) => {
  const a = Math.round(TIPO[tipo].area * (0.8 + i * 0.03)), preco = Math.round(a * M2[tipo][finalidade === 'aluguel' ? 1 : 0] * (0.92 + ((i * 7) % 10) * 0.018));
  return { id: finalidade + i, fonte: 'exemplo.com', url: `https://exemplo.com/${i}`, bairro: 'Centro', cidade: 'Anápolis', data: '2026-12-20', negocio: finalidade, preco, ...(tipo === 'terreno' ? { area: a } : { uso: TIPO[tipo].uso, construida: a }) };
});
const lado = (tipo, finalidade) => ({ imovel: imovelDe({ tipo, bairro: 'Centro', area: TIPO[tipo].area, finalidade }), amostras: anuncios(tipo, finalidade) });
const texto = () => Caderno.ultimo.paginas.map((p) => p.join(' ')).join('\n');
const MAPA = { em500m: { total: 3, top: [{ nome: 'NomeDoGoogle', nota: 4.5 }] }, em1km: { total: 12, top: [] } };

test('os seis tipos geram o PDF da equipe em todas as perguntas que fazem sentido', async () => {
  for (const tipo of Object.keys(TIPO)) for (const objetivo of tipo === 'sala' ? ['locar', 'ponto', 'alugar'] : tipo === 'terreno' ? ['comprar', 'vender'] : ['comercial', 'galpao'].includes(tipo) ? ['locar', 'ponto', 'vender', 'alugar'] : ['comprar', 'vender', 'alugar']) {
    const r = await refazer({ objetivo, venda: tipo === 'sala' ? null : lado(tipo, 'venda'), aluguel: tipo === 'terreno' ? null : lado(tipo, 'aluguel'), dados: { pedido: 400000, ramo: 'farmácia', ...(objetivo === 'locar' ? { aluguelPedido: 3000 } : {}) } }, { selic: 13.75 });
    assert.ok(r.estudo.resposta, `${tipo} ${objetivo}`);
    await gerarEstudoPdf({ ...r, versao: 'equipe' });
    const t = texto(); assert.match(t, /SÓ PARA A EQUIPE/); assert.doesNotMatch(t, /undefined|NaN|null/, `${tipo} ${objetivo}`);
  }
});

test('o PDF do cliente só sai com preço firme, e sem o que é só da equipe', async () => {
  const casa = await refazer({ objetivo: 'comprar', venda: lado('casa', 'venda'), aluguel: lado('casa', 'aluguel'), dados: { pedido: 560000 } }, { selic: 13.75 });
  assert.equal(casa.estudo.pode, true);
  await gerarEstudoPdf({ ...casa, versao: 'cliente', cliente: 'Pessoa' });
  assert.doesNotMatch(texto(), /SÓ PARA A EQUIPE|em teste|Comprar ou alugar, por mês|para alugar/);
  const loja = await refazer({ objetivo: 'vender', venda: lado('comercial', 'venda'), aluguel: null }, { selic: 13.75 });
  assert.equal(loja.estudo.pode, false);
  await assert.rejects(gerarEstudoPdf({ ...loja, versao: 'cliente' }), /não pode ir/);
});

test('concorrentes: os nomes da visita vão ao papel; os do Google, nem ao papel nem ao Histórico', async () => {
  const dados = { pedido: 460000, aluguelPedido: 3800, ramo: 'farmácia' }, base = { objetivo: 'ponto', pessoa: 'pj', venda: lado('comercial', 'venda'), aluguel: lado('comercial', 'aluguel'), dados };
  const r = await refazer({ ...base, mapa: MAPA, visita: { lista: [{ nome: 'Farmácia da visita', distancia: '180', obs: 'Aberta até 22h' }, { nome: '' }] } }, { selic: 13.75 });
  assert.match(JSON.stringify(r.estudo), /NomeDoGoogle/);
  await gerarEstudoPdf({ ...r, versao: 'cliente' });
  const t = texto(); assert.match(t, /Farmácia da visita/); assert.match(t, /de 1 a 4/); assert.doesNotMatch(t, /NomeDoGoogle/);
  const linha = paraHistorico(r); assert.doesNotMatch(JSON.stringify(linha), /NomeDoGoogle/);
  assert.deepEqual(linha.dados.faixas, { em500m: 'de 1 a 4', em1km: '10 ou mais' });
  // Aberto de novo do Histórico, o estudo volta igual, com as faixas no lugar da contagem.
  const volta = await refazer(linha.dados, { selic: 13.75 });
  assert.equal(volta.estudo.veredito.resposta, r.estudo.veredito.resposta);
  assert.equal(volta.estudo.secoes.find((s) => s.id === 'entorno').linhas[0].numero, 'de 1 a 4');
  // Faixa inventada na chamada não entra.
  assert.equal((await refazer({ ...base, faixas: { em500m: 'uns 40' } }, { selic: 13.75 })).corpo.faixas, null);
});

test('sala: só aluguel; preço de venda que chegue pela tela não entra na conta', async () => {
  const falsa = { imovel: imovelDe({ tipo: 'sala', bairro: 'Centro', area: 40, finalidade: 'venda' }), amostras: anuncios('comercial', 'venda') };
  for (const objetivo of ['vender', 'comprar']) assert.match((await refazer({ objetivo, venda: falsa, aluguel: lado('sala', 'aluguel') }, { selic: 13.75 })).erro, /só temos preço de aluguel/);
  const r = await refazer({ objetivo: 'alugar', venda: falsa, aluguel: lado('sala', 'aluguel') }, { selic: 13.75 }), t = JSON.stringify(r.estudo);
  assert.equal(r.corpo.venda, null); assert.equal(r.estudo.pode, false); assert.equal(r.titulo, 'Estudo para alugar: sala de 40 m²');
  assert.match(t, /consultório/); assert.doesNotMatch(t, /Farmácia|"compara"/);
});

test('o nome do prédio chega à conta do apartamento', () => {
  assert.equal(calcular(imovelDe({ tipo: 'apartamento', bairro: 'Centro', area: 75, finalidade: 'venda', predio: 'Edifício Um' }), anuncios('apartamento', 'venda')).imovel.predio, 'Edifício Um');
});

test('este ponto é bom: o PDF do cliente traz a resposta, a visita e a regra; sem a visita, só sai o da equipe', async () => {
  const corpo = { objetivo: 'locar', aluguel: lado('comercial', 'aluguel'), dados: { aluguelPedido: 3800, ramo: 'farmácia', faturamento: 100000 }, visita: { lista: [], concorrentes: 'de 1 a 4', movimento: 'forte', parar: 'facil', entrar: 'facil', quando: '2026-12-29T17:00' } };
  const r = await refazer(corpo, { selic: 13.75 });
  await gerarEstudoPdf({ ...r, versao: 'cliente' });
  assert.match(Caderno.ultimo.paginas[0].join(' '), /Sim, este ponto é bom/); assert.match(texto(), /O que vimos no ponto/); assert.match(texto(), /29\/12\/2026, às 17h/); assert.match(texto(), /regra da Bens/); assert.doesNotMatch(texto(), /undefined|NaN|null/);
  const deNovo = await refazer(JSON.parse(JSON.stringify(paraHistorico(r).dados)), { selic: 13.75 }); assert.deepEqual(deNovo.estudo.veredito, r.estudo.veredito);
  const sem = await refazer({ ...corpo, visita: null }, { selic: 13.75 }); assert.equal(sem.estudo.pode, false); assert.deepEqual(Object.keys(sem.opcoes), ['concorrentes', 'movimento', 'parar', 'entrar']);
  await assert.rejects(gerarEstudoPdf({ ...sem, versao: 'cliente' }));
});
