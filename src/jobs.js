const crypto = require('crypto');
const axios = require('axios');
const express = require('express');

/**
 * TAREFAS EM SEGUNDO PLANO — para o laudo não depender da tela acesa.
 *
 * Um laudo leva de 15 segundos a 2 minutos. No celular, se a tela bloqueia ou
 * o app vai para o fundo nesse meio tempo, a conexão cai e a resposta se perde,
 * mesmo com o servidor terminando o trabalho.
 *
 * Aqui a tela pede a análise e recebe NA HORA um número de tarefa; o servidor
 * roda a rota de verdade por dentro (uma chamada dele para ele mesmo, com o
 * mesmo login de quem pediu) e guarda a resposta. A tela pergunta "já ficou
 * pronto?" a cada poucos segundos — e se cair, pergunta de novo quando voltar.
 *
 *   POST /api/jobs      { rota: '/avaliar', corpo: {...} }  → 202 { jobId }
 *   GET  /api/jobs/:id  → { status: 'rodando' } | { status: 'pronto', http, corpo }
 *
 * As rotas em si não mudam: quem chama /api/avaliar direto continua recebendo
 * a resposta como sempre. A memória é do processo — um deploy no meio perde a
 * tarefa (a tela avisa); o laudo concluído continua no Histórico.
 */

// Só rotas que devolvem JSON e podem demorar. PDF (/relatorio*) fica de fora.
const ROTAS_LONGAS = new Set([
  '/avaliar', '/avaliar/ler-fotos',
  '/matricula/ler', '/matricula/avaliar',
  '/terreno/ler', '/terreno',
  '/ponto-comercial', '/melhor-bairro', '/viabilidade-aluguel', '/rotatividade',
  '/predio', '/bts', '/radar', '/captacao', '/filiais', '/contato', '/email-prospeccao',
  '/fazenda', '/avaliar-empresa', '/decisao', '/repasse', '/chat', '/amostragem/buscar', '/amostragem/matricula',
]);

const VALIDADE_MS = 60 * 60 * 1000;        // resultado fica 1h disponível
const TETO_EXECUCAO_MS = 10 * 60 * 1000;   // nenhuma análise legítima passa disso
const MAX_TAREFAS = 300;

const tarefas = new Map();   // id -> { status, rota, criado, fim?, http?, corpo? }

function faxina() {
  const agora = Date.now();
  for (const [id, t] of tarefas) {
    if (agora - (t.fim || t.criado) > VALIDADE_MS) tarefas.delete(id);
  }
  while (tarefas.size > MAX_TAREFAS) tarefas.delete(tarefas.keys().next().value);
}

function concluir(id, http, corpo) {
  const t = tarefas.get(id);
  if (!t) return;
  Object.assign(t, { status: 'pronto', http, corpo, fim: Date.now() });
  console.log(`[Tarefa] ${t.rota} → ${http} em ${Math.round((t.fim - t.criado) / 1000)}s`);
}

async function executar(id, rota, corpo, req) {
  const headers = { 'Content-Type': 'application/json' };
  if (req.headers.cookie) headers.Cookie = req.headers.cookie;
  if (req.get('X-API-Key')) headers['X-API-Key'] = req.get('X-API-Key');
  try {
    const r = await axios.post(`http://127.0.0.1:${process.env.PORT || 3000}/api${rota}`, corpo, {
      headers,
      timeout: TETO_EXECUCAO_MS,
      validateStatus: () => true,     // 4xx/5xx da rota também são "resposta pronta"
      maxBodyLength: Infinity,
      maxContentLength: Infinity,
      proxy: false,                   // é o próprio processo: nunca sair por proxy
    });
    concluir(id, r.status, r.data);
  } catch (err) {
    console.warn(`[Tarefa] ${rota} falhou: ${err.message}`);
    concluir(id, 504, { error: 'A análise passou do tempo limite. Tente de novo.' });
  }
}

const router = express.Router();

router.post('/jobs', (req, res) => {
  const rota = String((req.body && req.body.rota) || '');
  if (!ROTAS_LONGAS.has(rota)) {
    return res.status(400).json({ error: 'Esta rota não roda em segundo plano.' });
  }
  faxina();
  const id = crypto.randomBytes(12).toString('hex');
  tarefas.set(id, { status: 'rodando', rota, criado: Date.now() });
  res.status(202).json({ jobId: id });
  const corpo = req.body.corpo && typeof req.body.corpo === 'object' ? req.body.corpo : {};
  executar(id, rota, corpo, req);
});

router.get('/jobs/:id', (req, res) => {
  res.set('Cache-Control', 'no-store');
  const t = tarefas.get(req.params.id);
  if (!t) return res.status(404).json({ error: 'Tarefa não encontrada. O servidor pode ter reiniciado — veja o Histórico.' });
  if (t.status !== 'pronto') {
    return res.json({ status: 'rodando', segundos: Math.round((Date.now() - t.criado) / 1000) });
  }
  res.json({ status: 'pronto', http: t.http, corpo: t.corpo });
});

module.exports = { router, ROTAS_LONGAS };
