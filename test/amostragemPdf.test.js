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
const TERRENOS = [am(4300, 4300000), am(3500, 3600000), am(2600, 2900000), am(2000, 2300000), am(1500, 1800000), am(1010, 280000, { titulo: 'Lote em condomínio fechado' })];
const PRONTOS = [270, 180, 440, 570, 450, 360, 290, 520].map((m, i) => am(0, m * (2400 + i * 90), { uso: 'loja', construida: m, url: 'https://exemplo.com/p' + m }));
const ALUGUEIS = [100, 120, 150, 180, 220].map((m, i) => am(0, m * (24 + i), { negocio: 'aluguel', uso: 'loja', construida: m, url: 'https://exemplo.com/r' + m }));
const AMOSTRAS = [...TERRENOS, ...PRONTOS, ...ALUGUEIS];
const IMOVEL = { bairro: 'Centro', area: 1800, partes: [{ uso: 'loja', area: 1200 }, { uso: 'andar', area: 1500 }, { uso: 'galpao', area: 300 }], frentes: [{ rua: 'Rua Rui Barbosa' }, { rua: 'Avenida Goiás' }] };
const texto = () => Caderno.ultimo.paginas.map((p) => p.map((i) => i.t).join(' ')).join('\n');
const assinou = () => Caderno.ultimo.imagens.some(Buffer.isBuffer);

test('PDF do cliente: valor, validade de 90 dias, limites, sem os detalhes técnicos', async () => {
  const r = calcular(IMOVEL, AMOSTRAS, hoje);
  await gerarAmostragemPdf(r, { hoje, cliente: 'Cliente de teste' });
  const t = texto();
  assert.match(t, /PREÇO DE REFERÊNCIA PELA AMOSTRA, TERRENO E CONSTRUÇÕES/);
  assert.match(t, /Cliente de teste/);
  assert.match(t, /25\/03\/2027/);
  assert.match(t, /(não é|Não é) laudo/i);
  assert.match(t, /estimativa por aproximação[\s\S]*aluguel é estimado por anúncios/);
  assert.doesNotMatch(t, /AJUSTES DE CADA OFERTA|FICARAM DE FORA|undefined|NaN|null/);
  for (const p of Caderno.ultimo.paginas) for (const i of p) assert.ok(i.y > 0 && i.y < 842 && i.x >= 0 && i.x < 595, `fora da página: ${i.t}`);
});

test('PDF técnico traz critérios, ajustes, links e as excluídas, sem falar com o corretor', async () => {
  await gerarAmostragemPdf(calcular(IMOVEL, AMOSTRAS, hoje), { hoje, versao: 'tecnica' });
  const t = texto();
  assert.match(t, /CRITÉRIOS USADOS[\s\S]*SÓ PARA CONFERIR[\s\S]*ALUGUÉIS COMPARADOS[\s\S]*AJUSTES DE CADA OFERTA[\s\S]*OFERTAS QUE FICARAM DE FORA/);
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

test('Um valor só: o mesmo na capa, na tabela das partes e no último passo da conta', async () => {
  const r = calcular(IMOVEL, AMOSTRAS, hoje);
  await gerarAmostragemPdf(r, { hoje });
  const [p1, p2] = Caderno.ultimo.paginas.map((p) => p.map((i) => i.t));
  const num = (t) => Math.round(parseFloat(t.replace(/[^\d,]/g, '').replace(',', '.')) * (/mil$/.test(t) ? 0.01 : 10));
  const valor = Math.round(r.valor.sugerido / 1e5);
  assert.equal(num(p1[p1.findIndex((t) => t.startsWith('PREÇO DE REFERÊNCIA PELA AMOSTRA')) + 1]), valor);
  assert.equal(num(p2[p2.indexOf('Total') + 2]), valor);
  assert.equal(num(p2.filter((t) => /^R\$ [\d,]+ mi$/.test(t)).at(-1)), valor);
});

test('Nenhuma página sai em branco, com preço, com faixa ou só com área construída', async () => {
  const casos = [[{ bairro: 'Centro', area: 4900 }, AMOSTRAS], [{ bairro: 'Centro', area: 4900 }, AMOSTRAS.slice(0, 3)], [{ bairro: 'Centro', partes: [{ uso: 'loja', area: 300 }] }, AMOSTRAS],
    [{ bairro: 'Centro', partes: [{ uso: 'loja', area: 300 }] }, ALUGUEIS], [{ bairro: 'Centro', area: 3000, partes: [{ uso: 'loja', area: 700 }] }, AMOSTRAS]];
  for (const [im, am] of casos) {
    await gerarAmostragemPdf(calcular(im, am, hoje), { hoje });
    // O cabeçalho e o rodapé somam seis textos.
    for (const p of Caderno.ultimo.paginas) assert.ok(p.length > 12, JSON.stringify(p.map((i) => i.t)));
    assert.doesNotMatch(texto(), /undefined|NaN|null/);
  }
});

test('Os dois PDFs saem como pesquisa de preços, com o endereço de hoje, e negam ser laudo', async () => {
  for (const im of [IMOVEL, { bairro: 'Centro', area: 4900 }]) for (const versao of ['cliente', 'tecnica']) {
    await gerarAmostragemPdf(calcular(im, AMOSTRAS, hoje), { hoje, versao });
    const t = texto(), paginas = Caderno.ultimo.paginas.map((p) => p.map((i) => i.t).join('\n'));
    for (const p of paginas) { assert.match(p, /Pesquisa de Preços por Amostragem/); assert.match(p, /Av\. Mato Grosso, 564, sala 02, Jundiaí/); }
    assert.doesNotMatch(t, /estudo/i); assert.doesNotMatch(t, /Ville Center|sala 1[68]|valor de mercado|valor estimado|quanto vale/i);
    assert.match(t.replace(/\s+/g, ' '), /Não é laudo de avaliação nem parecer técnico/);
    assert.equal((t.match(/laudo|PTAM|parecer/gi) || []).length, 3);
  }
});

test('PDF de aluguel fala em aluguel por mês, sem preço de venda nem terreno', async () => {
  const l = [12, 12.4, 12.8, 13, 13.2, 13.4, 13.5, 13.6, 13.8, 14].map((m, i) => am(0, Math.round(150 * m), { negocio: 'aluguel', uso: 'casa', construida: 150, endereco: `Rua ${i}`, url: 'https://exemplo.com/al' + i }));
  for (const [uso, lista] of [['casa', l], ['loja', l.map((a) => ({ ...a, uso: 'loja' }))], ['loja', l.slice(0, 3).map((a) => ({ ...a, uso: 'loja' }))]]) {
    const r = calcular({ bairro: 'Centro', finalidade: 'aluguel', partes: [{ uso, area: 150 }] }, lista, hoje);
    for (const versao of ['cliente', 'tecnica']) {
      await gerarAmostragemPdf(r, { hoje, versao });
      const t = texto();
      assert.match(t, /aluguel/i); assert.match(t, /por mês/i);
      assert.doesNotMatch(t, /undefined|NaN|null|à venda|R\$ 0\b/, `${uso} ${versao}`);
      for (const p of Caderno.ultimo.paginas) for (const i of p) assert.ok(i.y > 0 && i.y < 842 && i.x >= 0 && i.x < 595, `fora da página: ${i.t}`);
    }
  }
});
