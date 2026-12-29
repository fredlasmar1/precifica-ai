require('dotenv').config();
const express = require('express');
const path = require('path');
const { handleWebhook } = require('./whatsapp/webhook');
const { handleTelegram } = require('./telegram/bot');
const chatRoutes = require('./routes/chat');
const estimateRoutes = require('./routes/estimate');
const amostragemRoutes = require('./routes/amostragem');
const estudoRoutes = require('./routes/estudo');
const auth = require('./auth');
const jobs = require('./jobs');

const app = express();
// A Railway fica na frente como proxy: sem isto o req.ip é o do proxy (o freio
// de tentativas de login contaria todo mundo como um só) e o cookie não sairia
// marcado como Secure.
app.set('trust proxy', 1);
// 25mb: a aba Matrícula envia a certidão em imagens + as fotos do imóvel em
// base64 (o navegador já encolhe; ainda assim passa dos 8mb do dossiê comercial).
app.use(express.json({ limit: '25mb' }));

// Login: daqui para baixo só passa quem tem sessão ou X-API-Key. Ficam livres
// /health, os webhooks e os arquivos de instalação do app (ver auth.js).
auth.instalar(app);

// Área do cliente: antes da pasta pública, porque ela tem porta própria.
const areaDoCliente = require('./cliente/rotas'), bancoDoCliente = require('./cliente/banco');
const cliente = areaDoCliente.criar({ banco: bancoDoCliente, motor: require('./cliente/motor'), canais: require('./cliente/canais'), auth });
auth.liberar((p) => cliente.aberta() && areaDoCliente.ehDoCliente(p));
app.use(cliente.router);

// Interface web (pasta public)
app.use(express.static(path.join(__dirname, '../public')));

// Tarefas longas em segundo plano (o laudo não depende da tela do celular acesa)
app.use('/api', jobs.router);

// Rotas da API de chat (interface web)
app.use('/api', chatRoutes);

// Preço por amostragem (áreas grandes e imóvel comercial)
app.use('/api', amostragemRoutes);

// Estudo detalhado: comprar, vender ou alugar, a partir dos preços da amostragem
app.use('/api', estudoRoutes);

// API REST autenticada para consumidores externos (ex: Bens Gestão)
app.use('/api', estimateRoutes);

// Webhook do WhatsApp (Evolution API)
app.post('/webhook', handleWebhook);

// Webhook do Telegram
app.post('/telegram', handleTelegram);

// Health check para Railway
app.get('/health', (req, res) => {
  res.json({ status: 'ok', service: 'Precifica AI', timestamp: new Date().toISOString() });
});

// ─── API do Guru Imobiliário ─────────────────────────────────────
const db = require('./data/database');

// Estatísticas da base de conhecimento
app.get('/api/guru/stats', async (req, res) => {
  try { res.json(await db.stats()); }
  catch (err) { res.status(500).json({ error: err.message }); }
});

// Listar bairros mapeados de uma cidade
app.get('/api/guru/bairros/:cidade', async (req, res) => {
  try { res.json(await db.listarBairros(req.params.cidade)); }
  catch (err) { res.status(500).json({ error: err.message }); }
});

// Ver dados de um bairro específico
app.get('/api/guru/bairro/:cidade/:bairro', async (req, res) => {
  try { res.json(await db.buscarBairro(req.params.cidade, req.params.bairro)); }
  catch (err) { res.status(500).json({ error: err.message }); }
});

// Corretor adiciona/atualiza info de um bairro
app.post('/api/guru/bairro', async (req, res) => {
  try { res.json(await db.salvarBairro(req.body)); }
  catch (err) { res.status(500).json({ error: err.message }); }
});

// Corretor envia feedback sobre uma avaliação
app.post('/api/guru/feedback', async (req, res) => {
  try { res.json(await db.salvarFeedback(req.body)); }
  catch (err) { res.status(500).json({ error: err.message }); }
});

// Alertas de uso (Telegram) — envia teste só p/ o ALERT_CHAT_ID
const { iniciarAlertas, checkUsoEAlertar, enviarTelegram } = require('./data/alertas');
app.post('/api/alerta-teste', async (req, res) => {
  const chatId = process.env.ALERT_CHAT_ID;
  if (!chatId) return res.status(400).json({ error: 'ALERT_CHAT_ID não configurado.' });
  const ok = await enviarTelegram(chatId, '✅ *Precifica Aí* — alertas de uso ativados! Você receberá aqui um aviso quando o consumo de scraping estiver acabando. (mensagem de teste)');
  res.json({ ok, chatId });
});
app.get('/api/alerta-check', async (req, res) => { await checkUsoEAlertar(); res.json({ ok: true }); });

// Rede de segurança: uma tarefa lateral que falha (gravar histórico, cache,
// alerta) não pode derrubar o servidor — e, com ele, os laudos em andamento,
// que agora rodam em segundo plano na memória deste processo.
process.on('unhandledRejection', (err) => {
  console.error('[Processo] rejeição não tratada (servidor segue no ar):', (err && err.message) || err);
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, async () => {
  console.log(`✅ Precifica AI rodando na porta ${PORT}`);
  console.log(`🌐 Interface web: http://localhost:${PORT}`);
  // Inicializa tabelas do Postgres
  try {
    await db.inicializar();
    await bancoDoCliente.inicializar();
  } catch (err) {
    console.error('[DB] Falha ao inicializar:', err.message);
  }
  iniciarAlertas();
});
