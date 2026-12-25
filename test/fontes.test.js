const test = require('node:test');
const assert = require('node:assert/strict');

test('Chaves na Mão: lê o texto do portal e descarta anúncio sem preço, área ou link do próprio portal', () => {
  const { lerMarkdown, lerResposta } = require('../src/data/chavesNaMao');
  const bloco = (url, preco, carac) => `## Terreno à venda\n- URL: ${url}\n- Preço: ${preco}\n- Local: Setor Central, Anápolis/GO\n- Características: ${carac}\n\n`;
  const bom = 'https://www.chavesnamao.com.br/imovel/terreno-id-123/';
  const md = 'Fonte: Chaves na Mão\n\n' + bloco(bom, 'R$ 1.250.000', '2.500 m²') + bloco(bom, 'Consulte', '300 m²') + bloco('https://outro.com/imovel/1', 'R$ 100.000', '300 m²');
  assert.deepEqual(lerMarkdown(md), [{ titulo: 'Terreno à venda', url: bom, preco: 1250000, area: 2500, bairro: 'Setor Central', cidade: 'Anápolis' }]);
  assert.equal(lerResposta({ result: { content: [{ type: 'text', text: md }] } }).length, 1);
  assert.throws(() => lerResposta({ result: { content: [{ type: 'text', text: 'página nova' }] } }), /formato/);
  assert.throws(() => lerResposta({ error: { message: 'limite' } }), /limite/);
});

test('Google fica desligado sem GOOGLE_ATIVO, mesmo com chave, e nenhuma chamada sai', async () => {
  process.env.GOOGLE_PLACES_API_KEY = 'chave-de-teste';
  delete process.env.GOOGLE_ATIVO;
  const google = require('../src/data/google');
  let saiu = 0;
  const cliente = google.comTeto({ geocode: async () => { saiu++; } });
  assert.equal(google.chave(), null);
  await assert.rejects(cliente.geocode(), /desligado/);
  assert.equal(saiu, 0);
});

test('Google ligado para no teto do dia, contando chamadas em paralelo', async () => {
  process.env.GOOGLE_ATIVO = '1';
  const google = require('../src/data/google');
  let saiu = 0;
  const cliente = google.comTeto({ geocode: async () => { saiu++; } });
  const r = await Promise.allSettled(Array.from({ length: google.TETO_DIA + 20 }, () => cliente.geocode()));
  assert.equal(saiu, google.TETO_DIA);
  assert.match(r.at(-1).reason.message, /teto diário/);
  delete process.env.GOOGLE_ATIVO;
});

test('fontes: cada uma em uma parte só, e a de inteligência nunca aparece como falta do preço', () => {
  const { listar, foraDoPreco, traduzir } = require('../src/data/fontesStatus');
  const l = listar();
  assert.deepEqual(l.filter((f) => f.parte === 'inteligencia').map((f) => f.id), ['osm', 'google']);
  assert.ok(l.every((f) => ['preco', 'inteligencia'].includes(f.parte)));
  assert.ok(!foraDoPreco().some((f) => /Google|OpenStreetMap/.test(f.nome)));
  assert.equal(traduzir({ response: { status: 403, data: { error: { message: 'You must enable Billing' } } } }), 'a conta está sem faturamento ativo');
});

test('Chaves na Mão só consulta o portal com a autorização ligada', async () => {
  delete process.env.CHAVES_ATIVO;
  await assert.rejects(require('../src/data/chavesNaMao').buscar({ tipo: 'terreno' }), /autorizar/);
  assert.equal(require('../src/data/fontesStatus').listar().find((f) => f.id === 'chaves').estado, 'desligada');
});
