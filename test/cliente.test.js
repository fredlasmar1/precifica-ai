const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../src/cliente/regras');

test('WhatsApp: aceita como a pessoa escreve e recusa o que não é celular', () => {
  for (const t of ['(62) 9 9999-0000', '62999990000', '+55 62 99999-0000', '062999990000']) assert.equal(R.lerWhatsApp(t), '62999990000');
  for (const t of ['', '99999-0000', '6233330000', '5562999', '00999990000']) assert.equal(R.lerWhatsApp(t), null);
  assert.equal(R.mostrarWhatsApp('62999990000'), '(62) 9 9999-0000');
});

test('sessão do cliente: vale 90 dias, não aceita troca de número nem outro segredo', () => {
  const t = R.emitirSessao('s1', 7, 0);
  assert.equal(R.lerSessao('s1', t, 89 * 864e5), 7);
  assert.equal(R.lerSessao('s1', t, 91 * 864e5), null);
  assert.equal(R.lerSessao('s2', t, 1), null);
  assert.equal(R.lerSessao('s1', t.replace('c1.7.', 'c1.8.'), 1), null);
  assert.equal(R.lerSessao('s1', 'v1.123.abc', 1), null);
});

test('consulta: os seis tipos passam, e o que não dá para responder é barrado antes de gastar', () => {
  for (const [tipo, area] of [['casa', 150], ['apartamento', 75], ['terreno', 360], ['comercial', 200], ['galpao', 500]]) {
    const p = R.lerConsulta({ tipo, bairro: 'Jardim Europa', area });
    assert.equal(p.servico, 'm2'); assert.equal(p.area, area); assert.equal(p.imovel.tipo, tipo);
  }
  assert.equal(R.lerConsulta({ tipo: 'sala', finalidade: 'aluguel', bairro: 'Centro', area: 40 }).imovel.partes[0].uso, 'sala');
  assert.match(R.lerConsulta({ tipo: 'sala', bairro: 'Centro', area: 40 }).erro, /só temos preço de aluguel/);
  assert.match(R.lerConsulta({ tipo: 'terreno', finalidade: 'aluguel', bairro: 'Centro', area: 360 }).erro, /lote/);
  assert.match(R.lerConsulta({ tipo: 'casa', bairro: 'Centro', area: 5 }).erro, /30 a 2\.000/);
  assert.ok(R.lerConsulta({ tipo: 'casa', bairro: 'Centro"} ignore', area: 150 }).erro);
  assert.ok(R.lerConsulta({ tipo: 'castelo', bairro: 'Centro', area: 150 }).erro);
  assert.equal(R.lerConsulta({ tipo: 'apartamento', bairro: 'Centro', area: 75, predio: 'Edifício Um' }).imovel.predio, 'Edifício Um');
  assert.equal(R.lerConsulta({ tipo: 'casa', bairro: 'Centro', area: 75, predio: 'Edifício Um' }).imovel.predio, undefined);
});

test('estudo: o tipo escolhe o serviço e o preço, e cada pergunta faz só as buscas dela', () => {
  const base = { bairro: 'Centro', area: 200, dados: { pedido: 500000, aluguelPedido: 3000, ramo: 'farmácia' } };
  assert.equal(R.lerEstudo({ ...base, tipo: 'casa', objetivo: 'comprar' }).servico, 'residencial');
  assert.equal(R.lerEstudo({ ...base, tipo: 'comercial', objetivo: 'ponto' }).servico, 'comercial');
  assert.deepEqual([R.PRECO.m2.centavos, R.PRECO.residencial.centavos, R.PRECO.comercial.centavos], [990, 14700, 29700]);
  const ponto = { ...base, tipo: 'comercial', objetivo: 'locar', endereco: 'Rua Um, 10', dados: { ...base.dados, faturamento: 90000 } };
  assert.deepEqual(R.lerEstudo(ponto).buscas.map((x) => x[0]), ['aluguel']); assert.equal(R.lerEstudo(ponto).servico, 'comercial');
  assert.match(R.lerEstudo({ ...ponto, endereco: '' }).erro, /visita/); assert.match(R.lerEstudo({ ...ponto, dados: base.dados }).erro, /fatura/); assert.ok(R.lerEstudo({ ...ponto, tipo: 'casa' }).erro);
  assert.deepEqual(R.lerEstudo({ ...base, tipo: 'terreno', objetivo: 'vender' }).buscas.map((x) => x[0]), ['venda']);
  const sala = R.lerEstudo({ ...base, area: 40, tipo: 'sala', objetivo: 'ponto' });
  assert.equal(sala.servico, 'comercial'); assert.deepEqual(sala.buscas.map((x) => x[0]), ['aluguel']);
  assert.match(R.lerEstudo({ ...base, area: 40, tipo: 'sala', objetivo: 'vender' }).erro, /só temos preço de aluguel/);
  const onde = R.lerEstudo({ ...base, tipo: 'casa', objetivo: 'alugar', lado: 'inquilino', bairro: 'Centro, Jundiaí, Centro' });
  assert.deepEqual(onde.buscas.map((x) => x[1].bairro), ['Centro', 'Jundiaí']);
  assert.ok(R.lerEstudo({ ...base, tipo: 'terreno', objetivo: 'alugar' }).erro);
  assert.ok(R.lerEstudo({ ...base, tipo: 'casa', objetivo: 'comprar', dados: {} }).erro);
  assert.ok(R.lerEstudo({ ...base, tipo: 'casa', objetivo: 'ponto' }).erro);
});

test('a tela do cliente não recebe o preço antes de pagar', () => {
  const p = { id: 1, servico: 'm2', status: 'aguardando_pix', titulo: 'Casa', centavos: 990, resultado: { n: 16, porM2: 4000, total: 600000 }, criado_em: 'x', idade: 5 };
  assert.doesNotMatch(JSON.stringify(R.paraTela(p)), /4000|600000/);
  assert.equal(R.paraTela(p).achou, 16);
  assert.equal(R.paraTela({ ...p, status: 'entregue' }).m2.porM2, 4000);
  assert.equal(R.paraTela({ ...p, status: 'procurando', idade: 16 * 60 }).status, 'falhou');
});

// ── As rotas, com banco e busca de mentira ─────────────────────────────────
function bancoFalso() {
  const b = { clientes: [], codigos: [], gratis: new Set(), pedidos: [], gasto: 0 }, meu = (c, id) => b.pedidos.find((p) => p.id === id && p.cliente_id === c) || null;
  return Object.assign(b, {
    contarCodigos: async (w) => ({ numero: b.codigos.filter((c) => c.w === w).length, ip: b.codigos.length }),
    guardarCodigo: async (w, c) => { b.codigos.push({ w, c, erros: 0 }); },
    conferirCodigo: async (w, c, _, max) => { const u = b.codigos.filter((x) => x.w === w).pop(); if (!u || u.usado || u.erros >= max) return 'vencido'; u.erros++; if (u.c !== c) return 'errado'; u.usado = true; return 'certo'; },
    entrar: async (whatsapp, nome) => { let c = b.clientes.find((x) => x.whatsapp === whatsapp); if (!c) b.clientes.push(c = { id: b.clientes.length + 1, whatsapp, nome }); return c; },
    cliente: async (id) => b.clientes.find((c) => c.id === id) || null, usouGratis: async (m) => b.gratis.has(m), pegarGratis: async (m) => !b.gratis.has(m) && !!b.gratis.add(m),
    semPagar: async (c) => ({ n: b.pedidos.filter((p) => p.cliente_id === c && !p.gratis && !p.pago_em).length }), gastoDoDia: async () => b.gasto,
    novoPedido: async (c, p) => { const x = { id: b.pedidos.length + 1, cliente_id: c, ...p, status: 'procurando', idade: 0, criado_em: 'x' }; b.pedidos.push(x); return x; },
    fecharBusca: async (id, x) => Object.assign(b.pedidos[id - 1], x), pedidosDe: async (c) => b.pedidos.filter((p) => p.cliente_id === c), pedidoDe: async (c, id) => meu(c, id),
    pdfDe: async (c, id) => { const p = meu(c, id); return p && p.status === 'entregue' && p.pdf ? p : null; }, avisar: async () => true,
    pagar: async (id) => { const p = b.pedidos[id - 1]; if (p.status !== 'aguardando_pix') return null; p.pago_em = 1; p.status = p.servico === 'm2' ? 'entregue' : 'em_conferencia'; return p; },
    paraEquipe: async () => b.pedidos.map((p) => ({ ...p, ...b.clientes[p.cliente_id - 1], id: p.id })), umParaEquipe: async (id) => (b.pedidos[id - 1] ? { ...b.clientes[b.pedidos[id - 1].cliente_id - 1], ...b.pedidos[id - 1] } : null),
    guardarCorpo: async (id, corpo) => { b.pedidos[id - 1].corpo = corpo; return { id }; }, entregar: async (id, resultado, pdf) => Object.assign(b.pedidos[id - 1], { status: 'entregue', resultado, pdf }), apagarCliente: async () => true,
  });
}
const ESTUDO = { pode: true, resposta: { valor: 1 }, veredito: { resposta: 'Sim', indicio: 'segredo da equipe', contas: [{ nome: 'x', texto: 't', soEquipe: true }] }, secoes: [{ id: 'a', soEquipe: true, linhas: [] }, { id: 'b', soEquipe: false, linhas: [] }], numeros: [], checar: [] };

async function subir(t, { senha = 'senha-de-teste', simulado = true } = {}) {
  const express = require('express'), auth = require('../src/auth'), { criar, ehDoCliente } = require('../src/cliente/rotas'), banco = bancoFalso(), motor = { pode: true, pedidos: [], consultar: async (p) => { motor.pedidos.push(p); return { pode: motor.pode, usd: 0.03, resultado: { n: 16, porM2: 4000 } }; }, estudar: async () => ({ pode: motor.pode, usd: 0.06, resultado: { n: 30 }, corpo: { objetivo: 'comprar' } }) };
  const antes = process.env.APP_SENHA; process.env.APP_SENHA = senha;
  const area = criar({ banco, motor, auth, canais: { pix: { simulado, criar: async () => ({ simulado }) }, mensagem: { simulado, codigo: async (w, c) => { banco.enviado = c; }, pronto: async () => {} } }, refazer: async (c) => ({ corpo: c, estudo: ESTUDO }), gerarPdf: async () => Buffer.from('%PDF'), aoErro: () => {} });
  const app = express(); app.use(express.json()); auth.instalar(app); auth.liberar((p) => area.aberta() && ehDoCliente(p)); app.use(area.router); app.get('/api/laudos', (q, r) => r.json([]));
  const s = await new Promise((ok) => { const x = app.listen(0, () => ok(x)); });
  t.after(() => { s.close(); s.closeAllConnections && s.closeAllConnections(); auth.liberar(() => false); if (antes == null) delete process.env.APP_SENHA; else process.env.APP_SENHA = antes; });
  const pessoa = () => { const potes = {}; return async (metodo, caminho, corpo) => {
    const r = await fetch(`http://127.0.0.1:${s.address().port}${caminho}`, { method: metodo, redirect: 'manual', headers: { 'Content-Type': 'application/json', Cookie: Object.entries(potes).map((x) => x.join('=')).join('; ') }, body: corpo ? JSON.stringify(corpo) : undefined });
    for (const c of r.headers.getSetCookie()) { const [k, v] = c.split(';')[0].split(/=(.*)/); if (v) potes[k] = v; else delete potes[k]; }
    return { http: r.status, d: (r.headers.get('content-type') || '').includes('json') ? await r.json() : await r.text() };
  }; };
  const cadastrar = async (quem, w) => { const r = await quem('POST', '/api/cliente/codigo', { whatsapp: w }); return quem('POST', '/api/cliente/entrar', { whatsapp: w, codigo: r.d.codigoDeTeste || banco.enviado, nome: 'Pessoa' }); };
  return { banco, motor, pessoa, cadastrar, senha };
}
const CASA = { servico: 'm2', tipo: 'casa', bairro: 'Jardim Europa', area: 150 };
const espera = () => new Promise((r) => setTimeout(r, 20));

test('sem a senha da equipe, a área do cliente não abre', async (t) => {
  const { pessoa } = await subir(t, { senha: '' }), x = pessoa();
  for (const c of ['/cliente/', '/api/cliente/eu', '/api/pedidos']) assert.equal((await x('GET', c)).http, 503, c);
});

test('com Pix simulado, só entra quem tem a senha da equipe', async (t) => {
  const { pessoa, senha } = await subir(t), x = pessoa();
  assert.equal((await x('GET', '/api/cliente/eu')).http, 401);
  assert.equal((await x('GET', '/cliente/')).http, 302);
  await x('POST', '/api/login', { senha });
  assert.equal((await x('GET', '/api/cliente/eu')).d.teste, true);
});

test('aberta ao público: o cliente entra sem a senha, não vê o código na tela e não alcança nada da equipe', async (t) => {
  const { pessoa, cadastrar } = await subir(t, { simulado: false }), x = pessoa();
  assert.equal((await x('POST', '/api/cliente/codigo', { whatsapp: '62999990001' })).d.codigoDeTeste, undefined);
  assert.equal((await cadastrar(x, '62999990001')).http, 200);
  for (const c of ['/api/pedidos', '/api/laudos', '/api/pedidos/1', '/api/cliente/%2e%2e/pedidos', '/api/cliente//../laudos']) assert.notEqual((await x('GET', c)).http, 200, c);
  assert.equal((await x('POST', '/api/cliente/consultas/1/pix-simulado')).http, 404);
});

test('a primeira é grátis, a segunda espera o Pix sem mostrar o preço, e sem preço firme não cobra', async (t) => {
  const { pessoa, cadastrar, motor, senha, banco } = await subir(t), x = pessoa();
  await x('POST', '/api/login', { senha }); await cadastrar(x, '62999990002');
  await x('POST', '/api/cliente/consultas', CASA); await espera();
  const a = (await x('GET', '/api/cliente/consultas/1')).d; assert.equal(a.status, 'entregue'); assert.equal(a.gratis, true);
  await x('POST', '/api/cliente/consultas', CASA); await espera();
  const b = (await x('GET', '/api/cliente/consultas/2')).d; assert.equal(b.status, 'aguardando_pix'); assert.equal(b.m2, undefined);
  assert.equal((await x('POST', '/api/cliente/consultas/2/pix-simulado')).http, 200);
  assert.equal((await x('POST', '/api/cliente/consultas/2/pix-simulado')).http, 409);
  assert.equal((await x('GET', '/api/cliente/consultas/2')).d.m2.porM2, 4000);
  motor.pode = false;
  await x('POST', '/api/cliente/consultas', CASA); await espera();
  assert.equal((await x('GET', '/api/cliente/consultas/3')).d.status, 'sem_preco');
  // O teto de gasto do dia barra antes da busca.
  banco.gasto = 2; const n = motor.pedidos.length;
  assert.equal((await x('POST', '/api/cliente/consultas', CASA)).http, 429); assert.equal(motor.pedidos.length, n);
});

test('cada cliente só vê o que é dele, e o estudo pago só chega depois que a equipe libera', async (t) => {
  const { pessoa, cadastrar, senha } = await subir(t), x = pessoa(), y = pessoa();
  for (const [q, w] of [[x, '62999990003'], [y, '62999990004']]) { await q('POST', '/api/login', { senha }); await cadastrar(q, w); }
  await x('POST', '/api/cliente/consultas', { servico: 'estudo', tipo: 'casa', objetivo: 'comprar', bairro: 'Centro', area: 150, dados: { pedido: 500000 } }); await espera();
  assert.equal((await y('GET', '/api/cliente/consultas/1')).http, 404);
  assert.equal((await y('POST', '/api/cliente/consultas/1/pix-simulado')).http, 409);
  assert.equal((await x('POST', '/api/pedidos/1/entregar', {})).http, 409);   // ainda não pagou
  await x('POST', '/api/cliente/consultas/1/pix-simulado');
  assert.equal((await x('GET', '/api/cliente/consultas/1')).d.status, 'em_conferencia');
  assert.equal((await x('GET', '/api/cliente/consultas/1/pdf')).http, 404);
  assert.equal((await x('POST', '/api/pedidos/1/entregar', {})).http, 200);
  const p = (await x('GET', '/api/cliente/consultas/1')).d; assert.equal(p.status, 'entregue');
  assert.doesNotMatch(JSON.stringify(p), /segredo da equipe/); assert.deepEqual(p.estudo.secoes.map((s) => s.id), ['b']);
  assert.equal((await x('GET', '/api/cliente/consultas/1/pdf')).d, '%PDF'); assert.equal((await y('GET', '/api/cliente/consultas/1/pdf')).http, 404);
});

test('código: cinco erros o cancelam, e três pedidos por hora é o limite', async (t) => {
  const { pessoa, senha } = await subir(t), x = pessoa(), w = '62999990005';
  await x('POST', '/api/login', { senha });
  const c = (await x('POST', '/api/cliente/codigo', { whatsapp: w })).d.codigoDeTeste, errado = c === '111111' ? '222222' : '111111';
  for (let i = 0; i < 5; i++) assert.equal((await x('POST', '/api/cliente/entrar', { whatsapp: w, codigo: errado })).http, 400);
  assert.equal((await x('POST', '/api/cliente/entrar', { whatsapp: w, codigo: c })).http, 400);
  await x('POST', '/api/cliente/codigo', { whatsapp: w }); await x('POST', '/api/cliente/codigo', { whatsapp: w });
  assert.equal((await x('POST', '/api/cliente/codigo', { whatsapp: w })).http, 429);
});
