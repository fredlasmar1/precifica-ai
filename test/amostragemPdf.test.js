const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');

// O PDFKit vira um caderno: anota cada texto, a posição e as imagens. Assim o
// teste vê o que sai no papel sem depender de ler um PDF.
class Caderno extends require('events') {
  constructor() { super(); this.paginas = [[]]; this.p = 0; this.imagens = []; this.tam = 10; Caderno.ultimo = this; }
  addPage() { this.paginas.push([]); this.p = this.paginas.length - 1; return this; }
  switchToPage(i) { this.p = i; return this; }
  bufferedPageRange() { return { start: 0, count: this.paginas.length }; }
  fontSize(t) { this.tam = t; return this; }
  widthOfString(t) { return String(t).length * this.tam * 0.5; }
  text(t, x, y, o) { assert.equal(o.lineBreak, false); this.paginas[this.p].push({ t: String(t), x, y }); return this; }
  image(src) { this.imagens.push(src); return this; }
  end() { this.emit('data', Buffer.from('%PDF')); this.emit('end'); }
}
for (const m of ['font', 'fillColor', 'strokeColor', 'lineWidth', 'rect', 'roundedRect', 'circle', 'moveTo', 'lineTo', 'fill', 'stroke', 'link']) Caderno.prototype[m] = function () { return this; };
const original = Module._load;
Module._load = function (nome, ...r) { return nome === 'pdfkit' ? Caderno : original.call(this, nome, ...r); };
process.env.ASSINATURA_BASE64 = Buffer.from('assinatura-de-teste').toString('base64');
const { gerarAmostragemPdf } = require('../src/data/amostragemPdf');
const { calcular } = require('../src/data/amostragem');

const hoje = new Date('2026-12-25T15:00:00Z');
const am = (area, preco, x) => ({ fonte: 'exemplo.com', url: 'https://exemplo.com/' + area, bairro: 'Centro', cidade: 'Anápolis', area, preco, data: '2026-10-01', ...x });
const AMOSTRAS = [am(4300, 4300000), am(3500, 3600000), am(2600, 2900000), am(2000, 2300000), am(1500, 1800000), am(1010, 280000, { titulo: 'Lote em condomínio fechado' })];
const IMOVEL = { bairro: 'Centro', area: 4900, comConstrucoes: true, areaLojas: 3000, aluguel: 60000, aluguelEstimado: true };
const texto = () => Caderno.ultimo.paginas.map((p) => p.map((i) => i.t).join(' ')).join('\n');
const assinou = () => Caderno.ultimo.imagens.some(Buffer.isBuffer);

test('PDF do cliente: valor, validade de 90 dias, limites, sem os detalhes técnicos', async () => {
  const r = calcular(IMOVEL, AMOSTRAS, hoje);
  await gerarAmostragemPdf(r, { hoje, cliente: 'Cliente de teste' });
  const t = texto();
  assert.match(t, /VALOR DE MERCADO ESTIMADO, TERRENO E CONSTRUÇÕES/);
  assert.match(t, /Cliente de teste/);
  assert.match(t, /25\/03\/2027/);
  assert.match(t, /(não é|Não é) laudo/i);
  assert.match(t, /O aluguel \(R\$ 60\.000 por mês\) e a área construída \(3\.000 m²\) ainda não foram confirmados/);
  assert.doesNotMatch(t, /AJUSTES DE CADA AMOSTRA|FICARAM DE FORA|undefined|NaN|null/);
  for (const p of Caderno.ultimo.paginas) for (const i of p) assert.ok(i.y > 0 && i.y < 842 && i.x >= 0 && i.x < 595, `fora da página: ${i.t}`);
});

test('PDF técnico traz critérios, ajustes, links e as excluídas, sem falar com o corretor', async () => {
  await gerarAmostragemPdf(calcular(IMOVEL, AMOSTRAS, hoje), { hoje, versao: 'tecnica' });
  const t = texto();
  assert.match(t, /CRITÉRIOS USADOS[\s\S]*AJUSTES DE CADA AMOSTRA[\s\S]*OFERTAS QUE FICARAM DE FORA/);
  assert.match(t, /https:\/\/exemplo\.com\/4300/);
  assert.doesNotMatch(t, /seu imóvel|Usei|Procure|Descubra|undefined|NaN/);
});

test('A assinatura só entra quando pedida naquele PDF', async () => {
  const r = calcular(IMOVEL, AMOSTRAS, hoje);
  await gerarAmostragemPdf(r, { hoje }); assert.equal(assinou(), false);
  await gerarAmostragemPdf(r, { hoje, assinar: 'true' }); assert.equal(assinou(), false);
  await gerarAmostragemPdf(r, { hoje, assinar: true }); assert.equal(assinou(), true);
});

test('Sem amostras que bastem não sai PDF', async () => {
  await assert.rejects(gerarAmostragemPdf(calcular({ bairro: 'Centro', area: 4900 }, AMOSTRAS.slice(0, 1), hoje)), /Sem amostras/);
});

test('Um valor só: terreno mais construções fecha com o total, e ele se repete em todas as páginas', async () => {
  const r = calcular(IMOVEL, AMOSTRAS, hoje);
  await gerarAmostragemPdf(r, { hoje });
  const [p1, p2] = Caderno.ultimo.paginas.map((p) => p.map((i) => i.t));
  const num = (t) => Math.round(parseFloat(t.replace(/[^\d,]/g, '').replace(',', '.')) * (/mil$/.test(t) ? 0.01 : 10));
  const depois = (p, rotulo) => num(p[p.findIndex((t) => t.startsWith(rotulo)) + 1]);
  const valor = depois(p1, 'VALOR DE MERCADO');
  assert.equal(valor, Math.round(r.valor.sugerido / 1e5));
  assert.equal(depois(p1, 'Terreno') > 0 && num(p1[p1.lastIndexOf('Terreno') + 1]) + depois(p1, 'Construções'), valor);
  assert.equal(depois(p1, 'Valor estimado'), valor);
  // Página 2: o teto e o piso são as pontas da faixa, e o último passo é o valor.
  const mi = p2.filter((t) => /^R\$ [\d,.]+ mi$/.test(t)).map(num);
  assert.equal(mi.at(-1), valor);
  assert.deepEqual([Math.min(...mi.slice(1, 3)), Math.max(...mi.slice(1, 3))], [r.valor.minimo, r.valor.maximo].map((v) => Math.round(v / 1e5)));
});

test('Nenhuma página sai em branco, com preço, com faixa ou só com área construída', async () => {
  const casos = [[{ bairro: 'Centro', area: 4900 }, AMOSTRAS], [{ bairro: 'Centro', area: 4900 }, AMOSTRAS.slice(0, 3)], [{ bairro: 'Centro', area: 2500, base: 'construida' }, AMOSTRAS.slice(0, 5)]];
  for (const [im, am] of casos) {
    await gerarAmostragemPdf(calcular(im, am, hoje), { hoje });
    // O cabeçalho e o rodapé somam seis textos.
    for (const p of Caderno.ultimo.paginas) assert.ok(p.length > 12, JSON.stringify(p.map((i) => i.t)));
    assert.doesNotMatch(texto(), /undefined|NaN|null/);
  }
});
