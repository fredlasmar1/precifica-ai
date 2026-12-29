const express = require('express');
const path = require('path');
const R = require('./regras');

/**
 * ÁREA DO CLIENTE: consulta de m² e estudo, com cadastro pelo WhatsApp, a primeira consulta
 * grátis, Pix e um histórico só dele. Fica em /cliente; a equipe vê os pedidos em /api/pedidos.
 *
 * Quem entra:
 *   sem APP_SENHA            ninguém. A área da equipe precisa estar fechada antes de abrir esta.
 *   com Pix ou WhatsApp simulado   só quem tem a senha da equipe, para testar (o muro de auth.js segura).
 *   com os dois de verdade   o público.
 *
 * As partes de fora chegam por parâmetro (banco, motor, canais), para os testes trocarem.
 */
const COOKIE = 'pa_cliente';

function criar({ banco, motor, canais, auth, refazer = require('../data/estudar').refazer, gerarPdf = (x) => require('../data/estudoPdf').gerarEstudoPdf(x), aoErro = (e) => console.error('[Cliente]', e.message) }) {
  const { pix, mensagem } = canais, router = express.Router();
  const segredo = () => auth.segredoDe('cliente');
  const aberta = () => auth.temSenha() && !pix.simulado && !mensagem.simulado;
  const marcaDe = (whatsapp) => R.assinar(segredo(), 'gratis', whatsapp);
  const erro = (res, http, texto, x) => res.status(http).json({ error: texto, ...x });
  /** Falha que não era esperada: registra e responde sem contar detalhe de banco ou de rede. */
  const rota = (f) => (req, res) => Promise.resolve(f(req, res)).catch((e) => { aoErro(e); if (!res.headersSent) erro(res, 500, 'Não consegui agora. Tente de novo em instantes.'); });
  const numeroDe = (req) => { const n = Number(req.params.id); return Number.isInteger(n) && n > 0 && n < 2147483647 ? n : 0; };

  // ── A porta ──
  const fechada = (req, res, next) => {
    if (auth.temSenha()) return next();
    if (req.path.startsWith('/api/')) return erro(res, 503, 'A área do cliente está fechada.');
    res.status(503).type('html').send('<!doctype html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Precifica Aí</title><body style="font:17px/1.5 -apple-system,sans-serif;max-width:420px;margin:18vh auto;padding:0 24px;color:#0e1729"><h1 style="font-size:24px">Área do cliente fechada</h1><p>Ela abre depois que a área da equipe tiver senha.</p></body></html>');
  };
  router.use(['/cliente', '/api/cliente', '/api/pedidos'], (req, res, next) => fechada({ path: req.baseUrl }, res, next));
  router.use('/cliente', express.static(path.join(__dirname, '../../public/cliente'), { index: 'index.html' }));

  const doCliente = rota(async (req, res) => {
    const id = R.lerSessao(segredo(), auth.lerCookie(req, COOKIE)), c = id && await banco.cliente(id);
    if (!c) return erro(res, 401, 'Confirme seu WhatsApp para continuar.', { entrar: true });
    req.cliente = c; req.seguir();
  });
  const dono = (req, res, next) => { req.seguir = next; doCliente(req, res); };
  const precos = () => Object.fromEntries(Object.entries(R.PRECO).map(([k, v]) => [k, v.centavos]));

  // ── Entrar ──
  router.get('/api/cliente/eu', rota(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const id = R.lerSessao(segredo(), auth.lerCookie(req, COOKIE)), c = id && await banco.cliente(id);
    res.json({ precos: precos(), teste: !aberta(), cliente: c ? { nome: c.nome, whatsapp: R.mostrarWhatsApp(c.whatsapp), gratis: !(await banco.usouGratis(marcaDe(c.whatsapp))) } : null });
  }));
  router.post('/api/cliente/codigo', rota(async (req, res) => {
    const w = R.lerWhatsApp((req.body || {}).whatsapp);
    if (!w) return erro(res, 400, 'Escreva o celular com DDD, como (62) 9 9999-0000.');
    const ip = R.assinar(segredo(), 'ip', req.ip || ''), ja = await banco.contarCodigos(w, ip, R.LIMITE.janelaCodigoMin);
    if (ja.numero >= R.LIMITE.codigosPorNumero || ja.ip >= R.LIMITE.codigosPorIp) return erro(res, 429, 'Já mandamos códigos demais. Espere uma hora e tente de novo.');
    const codigo = R.novoCodigo();
    await banco.guardarCodigo(w, R.assinar(segredo(), 'codigo', w, codigo), ip);
    await mensagem.codigo(w, codigo);
    // Só no teste da equipe o código aparece na tela: nenhuma mensagem saiu de verdade.
    res.json({ ok: true, whatsapp: R.mostrarWhatsApp(w), ...(mensagem.simulado ? { codigoDeTeste: codigo } : {}) });
  }));
  router.post('/api/cliente/entrar', rota(async (req, res) => {
    const b = req.body || {}, w = R.lerWhatsApp(b.whatsapp), codigo = String(b.codigo || '').replace(/\D/g, ''), nome = String(b.nome || '').replace(/[<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 80);
    if (!w || codigo.length !== 6) return erro(res, 400, 'O código tem 6 números.');
    const r = await banco.conferirCodigo(w, R.assinar(segredo(), 'codigo', w, codigo), R.LIMITE.validadeCodigoMin, R.LIMITE.errosPorCodigo);
    if (r !== 'certo') return erro(res, 400, r === 'errado' ? 'Código errado. Confira e tente de novo.' : 'Este código não vale mais. Peça outro.', { vencido: r === 'vencido' });
    const c = await banco.entrar(w, nome);
    auth.gravarCookieDe(req, res, COOKIE, R.emitirSessao(segredo(), c.id), R.DIAS_SESSAO);
    res.json({ ok: true });
  }));
  router.post('/api/cliente/sair', (req, res) => { auth.gravarCookieDe(req, res, COOKIE, '', 0); res.json({ ok: true }); });
  router.post('/api/cliente/apagar', dono, rota(async (req, res) => {
    const pagos = (await banco.pedidosDe(req.cliente.id)).filter((p) => p.status === 'em_conferencia').length;
    if (pagos && (req.body || {}).mesmoAssim !== true) return erro(res, 409, `Você pagou ${pagos === 1 ? 'um estudo que ainda não chegou' : `${pagos} estudos que ainda não chegaram`}. Se apagar agora, não teremos como entregar.`, { pagos });
    await banco.apagarCliente(req.cliente.id);
    auth.gravarCookieDe(req, res, COOKIE, '', 0);
    res.json({ ok: true });
  }));

  // ── Pedir ──
  /** Procura, faz a conta e decide se cobra. Roda depois da resposta: a tela acompanha pelo número do pedido. */
  async function atender(id, cliente, p) {
    let x;
    try {
      const r = p.servico === 'm2' ? await motor.consultar(p) : await motor.estudar(p);
      const gratis = r.pode && p.servico === 'm2' && await banco.pegarGratis(marcaDe(cliente.whatsapp));
      x = { status: !r.pode ? 'sem_preco' : gratis ? 'entregue' : 'aguardando_pix', resultado: r.resultado, corpo: r.corpo || null, usd: r.usd, gratis };
    } catch (e) { aoErro(e); x = { status: 'falhou', usd: 0 }; }
    await banco.fecharBusca(id, x);
  }
  router.post('/api/cliente/consultas', dono, rota(async (req, res) => {
    const b = req.body || {}, p = b.servico === 'estudo' ? R.lerEstudo(b) : R.lerConsulta(b);
    if (p.erro) return erro(res, 400, p.erro);
    const ja = await banco.semPagar(req.cliente.id);
    if (ja.n >= R.LIMITE.semPagarPorDia) return erro(res, 429, `São até ${R.LIMITE.semPagarPorDia} consultas sem pagar por dia. Amanhã você pode fazer mais.`);
    if (await banco.gastoDoDia() >= R.LIMITE.gastoPorDiaUSD) return erro(res, 429, 'As consultas de hoje acabaram. Volte amanhã, ou fale com a Bens.');
    const novo = await banco.novoPedido(req.cliente.id, { ...p, centavos: R.PRECO[p.servico].centavos });
    if (!novo) return erro(res, 429, 'Ainda estamos procurando a sua última consulta. Espere ela terminar.');
    res.status(202).json({ id: novo.id });
    atender(novo.id, req.cliente, p).catch(aoErro);
  }));
  router.get('/api/cliente/consultas', dono, rota(async (req, res) => { res.set('Cache-Control', 'no-store'); res.json((await banco.pedidosDe(req.cliente.id)).map(R.paraTela)); }));
  router.get('/api/cliente/consultas/:id', dono, rota(async (req, res) => {
    const p = await banco.pedidoDe(req.cliente.id, numeroDe(req));
    if (!p) return erro(res, 404, 'Não achei essa consulta.');
    res.set('Cache-Control', 'no-store');
    res.json({ ...R.paraTela(p), ...(p.status === 'aguardando_pix' ? { pix: await pix.criar(p) } : {}) });
  }));
  router.get('/api/cliente/consultas/:id/pdf', dono, rota(async (req, res) => {
    const p = await banco.pdfDe(req.cliente.id, numeroDe(req));
    if (!p) return erro(res, 404, 'O PDF deste estudo ainda não saiu.');
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': 'attachment; filename="estudo-bens.pdf"', 'Cache-Control': 'private, no-store' }).send(p.pdf);
  }));
  router.post('/api/cliente/consultas/:id/avisar', dono, rota(async (req, res) => (await banco.avisar(req.cliente.id, numeroDe(req)) ? res.json({ ok: true }) : erro(res, 404, 'Não achei essa consulta.'))));
  // Só existe enquanto o Pix é simulado. O provedor de verdade avisa por uma rota dele, que chama banco.pagar.
  router.post('/api/cliente/consultas/:id/pix-simulado', dono, rota(async (req, res) => {
    if (!pix.simulado) return erro(res, 404, 'Página não encontrada.');
    const p = await banco.pedidoDe(req.cliente.id, numeroDe(req));
    if (!p || !(await banco.pagar(p.id))) return erro(res, 409, 'Esta consulta não está esperando pagamento.');
    res.json({ ok: true });
  }));

  // ── A equipe: os pedidos dos clientes. Estas rotas ficam sempre atrás da senha. ──
  const semCorpo = ({ corpo, ...p }) => ({ ...p, status: R.situacao(p), whatsapp: R.mostrarWhatsApp(p.whatsapp), zap: `55${p.whatsapp}` });
  router.get('/api/pedidos', rota(async (req, res) => { res.set('Cache-Control', 'no-store'); res.json((await banco.paraEquipe()).map(semCorpo)); }));
  router.get('/api/pedidos/:id', rota(async (req, res) => {
    const p = await banco.umParaEquipe(numeroDe(req));
    if (!p) return erro(res, 404, 'Não achei esse pedido.');
    res.json({ pedido: semCorpo(p), corpo: p.corpo });
  }));
  /** Refaz o estudo do cliente com o que a equipe mudou (visita, contagem) e guarda no pedido, não no Histórico. */
  router.post('/api/pedidos/:id/estudo', rota(async (req, res) => {
    const p = await banco.umParaEquipe(numeroDe(req));
    if (!p || !p.corpo) return erro(res, 404, 'Não achei esse pedido.');
    const r = await refazer(p.status === 'entregue' ? p.corpo : req.body);
    if (r.erro) return erro(res, 400, r.erro);
    const guardado = p.status !== 'entregue' && !!(await banco.guardarCorpo(p.id, r.corpo));
    res.json({ estudo: r.estudo, corpo: r.corpo, opcoes: r.opcoes, pedido: semCorpo(p), guardado });
  }));
  /** Libera o estudo: o PDF é feito agora e fica guardado, então o cliente recebe o que a equipe conferiu. */
  router.post('/api/pedidos/:id/entregar', rota(async (req, res) => {
    const p = await banco.umParaEquipe(numeroDe(req));
    if (!p || !p.corpo) return erro(res, 404, 'Não achei esse pedido.');
    if (p.status !== 'em_conferencia') return erro(res, 409, p.status === 'entregue' ? 'Este estudo já foi entregue.' : 'O cliente ainda não pagou este estudo.');
    const r = await refazer(p.corpo);
    if (r.erro || !r.estudo.resposta || !r.estudo.pode) return erro(res, 422, r.estudo && r.estudo.soFaltaVisita ? 'Falta a visita ao ponto. Anote o que a equipe viu antes de entregar.' : 'Os preços deste estudo não estão firmes. Confira os anúncios antes de entregar.');
    if ((req.body || {}).assinar === true && !require('../data/relatorioPdf').temAssinatura()) return erro(res, 422, 'A assinatura não está cadastrada no servidor. Desmarque a opção para entregar sem ela.');
    const pdf = await gerarPdf({ ...r, versao: 'cliente', cliente: p.nome || '', assinar: (req.body || {}).assinar === true });
    if (!(await banco.entregar(p.id, require('../data/estudo').paraCliente(r.estudo), pdf))) return erro(res, 409, 'Este estudo já foi entregue.');
    await mensagem.pronto(p.whatsapp, p.titulo).catch(aoErro);
    res.json({ ok: true, avisado: !mensagem.simulado });
  }));

  return { router, aberta };
}

/** Endereços que o público alcança quando a área abre. Os pedidos da equipe não estão aqui. */
const ehDoCliente = (p) => !/\.\.|%|\/\//.test(p) && (p === '/cliente' || p.startsWith('/cliente/') || p.startsWith('/api/cliente/'));

module.exports = { criar, ehDoCliente, COOKIE };
