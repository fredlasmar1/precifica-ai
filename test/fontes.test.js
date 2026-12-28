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

test('conta dos portais suspensa: motivo simples, que não vence com a pausa, e captação não finge lista vazia', async (t) => {
  const axios = require('axios'), postar = axios.post, antes = { ...process.env };
  t.after(() => { axios.post = postar; process.env = antes; });
  axios.post = async () => { throw Object.assign(new Error('403'), { response: { status: 403, data: { type: '/auth/account-suspended' } } }); };
  Object.assign(process.env, { SCRAPING_ATIVO: '1', ZYTE_API_KEY: 'teste' });
  for (const k of ['CHAVES_ATIVO', 'DATABASE_URL', 'TELEGRAM_BOT_TOKEN']) delete process.env[k];
  const { portaisFora, situacaoProxy } = require('../src/data/portais');
  assert.equal(portaisFora(), null);
  const r = await require('../src/data/bts').captarArea({ cidade: 'Anápolis', bairro: 'Jundiaí', tipo: 'terreno' });
  assert.match(r.erro, /Não consegui procurar.*Zyte.*suspensa/);
  assert.doesNotMatch(r.erro, /auth|HTTP|ZYTE_/);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 3600e3 });
  assert.equal(situacaoProxy().ok, true);
  const z = require('../src/data/fontesStatus').listar().find((f) => f.id === 'zyte');
  assert.equal(z.estado, 'fora');
  assert.match(z.texto, /suspensa/);
});
