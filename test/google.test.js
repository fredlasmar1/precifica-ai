const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/data/database');
const google = require('../src/data/google');
const ponto = require('../src/data/pontoComercial');

// Nada aqui sai para a internet: o Google e o banco são de mentira. A conta do
// banco segue a mesma regra do SQL de reservarUso (tudo ou nada).
const LAT = -16.3281, LNG = -48.9534;
function ambiente(t, { ligado = true, usoDia = 0, usoMes = 0, responder } = {}) {
  const antes = { ...process.env }, f = global.fetch, d = { ...db };
  t.after(() => { process.env = antes; global.fetch = f; Object.assign(db, d); });
  for (const k of ['GOOGLE_TETO_DIA', 'GOOGLE_TETO_MES', 'ANTHROPIC_API_KEY', 'PERPLEXITY_API_KEY']) delete process.env[k];
  process.env.GOOGLE_PLACES_API_KEY = 'chave-secreta';
  if (ligado) process.env.GOOGLE_ATIVO = '1'; else delete process.env.GOOGLE_ATIVO;
  const m = { dia: usoDia, mes: usoMes, guardado: new Map(), saiu: [] };
  db.reservarUso = async ({ n, tetoDia, tetoMes }) => {
    if (m.mes + n > tetoMes) return { ok: false, motivo: 'mes' };
    if (m.dia + n > tetoDia) return { ok: false, motivo: 'dia' };
    m.dia += n; m.mes += n; return { ok: true };
  };
  db.lerPlacesCache = async (k) => m.guardado.get(k) || null;
  db.gravarPlacesCache = async (k, v) => { m.guardado.set(k, v); };
  global.fetch = async (url, o) => {
    const corpo = JSON.parse(o.body), campos = o.headers['X-Goog-FieldMask'];
    m.saiu.push({ url, corpo, campos, headers: o.headers });
    const r = responder ? await responder(corpo, campos) : { http: 200, d: { places: [{ id: 'x1' }] } };
    return { ok: r.http === 200, status: r.http, json: async () => r.d };
  };
  return m;
}
const lugar = (n, m, x = {}) => ({ id: `c${n}`, displayName: { text: `Farmácia ${n}` }, location: { latitude: LAT + m / 111320, longitude: LNG }, businessStatus: 'OPERATIONAL', rating: 4, userRatingCount: n, ...x });

test('desligado, mesmo com chave: nenhuma chamada sai', async (t) => {
  const m = ambiente(t, { ligado: false });
  assert.equal(google.chave(), null);
  assert.equal((await google.reservar(1)).tipo, 'desligado');
  await assert.rejects(google.buscar({ consulta: 'x', lat: LAT, lng: LNG, meioLado: 100, campos: 'contar' }), /desligado/);
  assert.match((await ponto.analisarPontoComercial(LAT, LNG, 'farmácia', {})).erro, /desligado/);
  assert.equal(m.saiu.length, 0);
});

test('tetos ficam abaixo da parte grátis, e a variável só consegue baixar', async (t) => {
  assert.ok(google.MAX_DIA * 31 < google.FRANQUIA_MES && google.MAX_MES < google.FRANQUIA_MES);
  let m = ambiente(t);
  for (const v of ['5000', 'abc', '-1', ' ']) {
    process.env.GOOGLE_TETO_DIA = process.env.GOOGLE_TETO_MES = v; m.dia = m.mes = 0;
    assert.equal(await google.reservar(google.MAX_DIA), null, v);
    assert.equal((await google.reservar(1)).tipo, 'dia', v);
  }
  process.env.GOOGLE_TETO_DIA = '0'; m.dia = 0;
  assert.equal((await google.reservar(1)).tipo, 'dia');
});

test('sem conseguir contar, não chama', async (t) => {
  const m = ambiente(t);
  db.reservarUso = async () => { throw new Error('banco fora'); };
  assert.equal((await google.reservar(1)).tipo, 'erro');
  db.reservarUso = async () => undefined;
  assert.equal((await google.reservar(1)).tipo, 'erro');
  assert.match((await ponto.medirEntorno(LAT, LNG, 'farmácia')).erro, /não fiz a busca/);
  assert.equal(m.saiu.length, 0);
});

test('dia e mês viram no fuso do Google', () => {
  assert.deepEqual(google.periodo(new Date('2027-01-01T07:59:00Z')), { dia: '2026-12-31', mes: '2026-12' });
  assert.deepEqual(google.periodo(new Date('2027-01-01T08:01:00Z')), { dia: '2027-01-01', mes: '2027-01' });
  assert.equal(google.periodo(new Date('2027-07-01T07:01:00Z')).dia, '2027-07-01');
});

test('uma análise: 1 busca com nota e 6 só de identificador; repetir o lugar custa 1', async (t) => {
  const m = ambiente(t);
  await ponto.medirEntorno(LAT, LNG, 'farmácia');
  assert.equal(m.saiu.length, 7); assert.equal(m.dia, 7);
  assert.equal(m.saiu.filter((s) => /rating/.test(s.campos)).length, 1);
  assert.equal(m.saiu.filter((s) => s.campos === 'places.id').length, 6);
  assert.ok(m.saiu.every((s) => s.url === 'https://places.googleapis.com/v1/places:searchText' && !s.url.includes('chave')));
  await ponto.medirEntorno(LAT, LNG, 'padaria');
  assert.equal(m.saiu.length, 8); assert.equal(m.dia, 8);
  // Guardado: só identificador.
  assert.ok([...m.guardado.values()].every((v) => JSON.stringify(Object.keys(v)) === '["ids"]'));
});

test('dois toques juntos são uma consulta só', async (t) => {
  const m = ambiente(t);
  await Promise.all([1, 2, 3].map(() => ponto.medirEntorno(LAT, LNG, 'academia')));
  assert.equal(m.saiu.length, 7);
});

test('não cabe inteira no limite: não começa', async (t) => {
  const m = ambiente(t, { usoDia: 22 });
  const r = await ponto.medirEntorno(LAT, LNG, 'farmácia');
  assert.equal(r.tipo, 'dia'); assert.match(r.erro, /limite de buscas de hoje/);
  assert.equal(m.saiu.length, 0); assert.equal(m.dia, 22);
  const m2 = ambiente(t, { usoMes: 850 });
  assert.equal((await ponto.medirEntorno(LAT, LNG, 'farmácia')).tipo, 'mes'); assert.equal(m2.saiu.length, 0);
});

test('chamada que falha conta, não se repete, e não vira "zero concorrentes"', async (t) => {
  const m = ambiente(t, { responder: () => ({ http: 403, d: { error: { status: 'PERMISSION_DENIED', message: 'This API method requires billing to be enabled.' } } }) });
  const a = await ponto.analisarPontoComercial(LAT, LNG, 'farmácia', { bairro: 'Centro' });
  assert.match(a.erro, /sem faturamento ativo/); assert.equal(a.score, undefined);
  assert.equal(m.saiu.length, 1); assert.equal(m.dia, 7);
});

test('motivos da recusa em português, sem a chave', () => {
  const e = (status, message, http = 400) => google.explicar(http, { error: { status, message } });
  assert.match(e('INVALID_ARGUMENT', 'API key not valid. Please pass a valid API key.'), /chave do Google não é válida/);
  assert.match(e('PERMISSION_DENIED', 'Places API (New) has not been used in project 1 before or it is disabled.'), /falta ativar/);
  assert.match(e('PERMISSION_DENIED', 'Requests to this API places.googleapis.com method SearchText are blocked.'), /não libera/);
  assert.match(e('RESOURCE_EXHAUSTED', 'Quota exceeded', 429), /cota diária/);
});

test('500 m e 1 km saem da mesma busca; fechado não conta; lista cheia avisa que há mais', async (t) => {
  let lista = [lugar(1, 100), lugar(2, 450, { rating: 3 }), lugar(3, 480, { businessStatus: 'CLOSED_PERMANENTLY' }), lugar(4, 900), lugar(5, 1200)];
  ambiente(t, { responder: (c, campos) => ({ http: 200, d: { places: campos === 'places.id' ? [] : lista } }) });
  let r = await ponto.medirEntorno(LAT, LNG, 'farmácia');
  assert.deepEqual([r.c500.total, r.c500.notaMedia, r.c1k.total, r.c1k.capado], [2, 3.5, 3, false]);
  lista = Array.from({ length: 20 }, (_, i) => lugar(i, 20 + i * 30));     // o 20º está a 590 m
  r = await ponto.medirEntorno(LAT, LNG, 'loja');
  assert.deepEqual([r.c500.capado, r.c1k.capado], [false, true]); assert.equal(r.c500.total, 17);
});

test('Histórico e PDF não levam nome, nota nem contagem do Google', async (t) => {
  ambiente(t, { responder: (c, campos) => ({ http: 200, d: { places: campos === 'places.id' ? [{ id: 'g1' }, { id: 'g2' }, { id: 'g3' }] : [lugar(7, 100, { rating: 3.1 }), lugar(8, 200, { rating: 3.3 })] } }) });
  const m = await ponto.medirEntorno(LAT, LNG, 'farmácia');
  const a = { ramo: 'farmácia', bairro: 'Centro', cidade: 'Anápolis', score: 70, veredito: 'Bom ponto', emoji: '🟢', motivos: [], demanda: {}, concorrencia: { em500m: m.c500, em1km: m.c1k }, movimento: { score: 9, geradores: m.geradores } };
  assert.match(ponto.formatarRelatorioComercial(a), /Farmácia 7[\s\S]*Google Maps/);
  const g = ponto.paraGuardar(a), txt = JSON.stringify(g);
  assert.doesNotMatch(txt, /Farmácia 7|3\.[123]|qtd|notaMedia/);
  assert.deepEqual(g.concorrencia, { faixa500: 'de 1 a 4', faixa1k: 'de 1 a 4', notas: 'fracas' });
  assert.match(ponto.formatarRelatorioComercial(g), /de 1 a 4\*, com notas fracas[\s\S]*Escolas: alguns/);
  assert.deepEqual(ponto.paraGuardar(g), g);
});
