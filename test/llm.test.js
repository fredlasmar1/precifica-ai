const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');

test('IA: a leitura pode usar outro modelo só naquela chamada, com folga para pensar e custo certo', async () => {
  const original = Module._load, pedidos = [], gastos = [];
  Module._load = function (nome, ...r) {
    if (nome === '@anthropic-ai/sdk') return class { constructor() { this.messages = { create: async (req) => { pedidos.push(req); return { content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: 'ok' }], stop_reason: 'end_turn', usage: { input_tokens: 1e6, output_tokens: 1e6 } }; } }; } };
    return original.call(this, nome, ...r);
  };
  const chave = process.env.ANTHROPIC_API_KEY; process.env.ANTHROPIC_API_KEY = 'teste';
  try {
    const { completar } = require('../src/agent/llm'), base = { maxTokens: 1000, messages: [{ role: 'user', content: 'oi' }], aoGastar: (g) => gastos.push(g.usd) };
    assert.equal(await completar(base), 'ok');
    assert.equal(await completar({ ...base, modelo: 'claude-haiku-5-5' }), 'ok');
    assert.deepEqual([pedidos[0].model, pedidos[0].max_tokens, pedidos[0].output_config], ['claude-haiku-4-5', 1000, undefined]);
    assert.deepEqual([pedidos[1].model, pedidos[1].max_tokens, pedidos[1].output_config], ['claude-haiku-5-5', 5300, { effort: 'low' }]);
    assert.ok(Math.abs(gastos[0] - 6) < 1e-9 && Math.abs(gastos[1] - 0.6) < 1e-9);
  } finally { Module._load = original; if (chave === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = chave; }
});
