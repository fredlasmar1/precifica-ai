const test = require('node:test');
const assert = require('node:assert/strict');
const { muro } = require('../src/auth');

function passa(caminho, cabecalhos = {}) {
  let r = 'bloqueou';
  const res = { status(c) { r = c; return this; }, json() { return this; }, redirect(c) { r = c; } };
  const req = { path: caminho, method: 'GET', headers: cabecalhos, get: (n) => cabecalhos[n.toLowerCase()] };
  muro(req, res, () => { r = 'passou'; });
  return r;
}

test('Sem APP_SENHA o app abre sem login; criada a senha, a porta fecha', () => {
  const antes = { senha: process.env.APP_SENHA, chave: process.env.API_KEY };
  process.env.API_KEY = 'chave-de-teste';
  delete process.env.APP_SENHA;
  assert.equal(passa('/'), 'passou');
  assert.equal(passa('/api/laudos'), 'passou');
  process.env.APP_SENHA = 'senha-de-teste';
  assert.equal(passa('/'), 302);
  assert.equal(passa('/api/laudos'), 401);
  assert.equal(passa('/api/estimate', { 'x-api-key': 'chave-de-teste' }), 'passou');
  assert.equal(passa('/health'), 'passou');
  for (const [k, v] of [['APP_SENHA', antes.senha], ['API_KEY', antes.chave]]) if (v === undefined) delete process.env[k]; else process.env[k] = v;
});
