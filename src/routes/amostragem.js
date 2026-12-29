const express = require('express');
const { calcular, lerImovel, TIPOS, ALVOS } = require('../data/amostragem');

const router = express.Router();

/** Lê a matrícula e devolve os campos do formulário de preço. Não calcula e não guarda nada. */
router.post('/amostragem/matricula', async (req, res) => {
  const { lerParaPreco, MAX_PAGINAS } = require('../data/matriculaPreco');
  const paginas = ((req.body || {}).paginas || []);
  if (!Array.isArray(paginas) || !paginas.length || !paginas.every((p) => /^data:image\/(jpeg|png|webp);base64,/.test(p))) return res.status(400).json({ error: 'Envie a foto ou o PDF da matrícula.' });
  if (paginas.length > MAX_PAGINAS) return res.status(400).json({ error: `São no máximo ${MAX_PAGINAS} páginas por vez.` });
  try { res.json(await lerParaPreco(paginas)); }
  catch (err) {
    console.error('[Matrícula] leitura para o preço:', err.message);
    res.status(500).json({ error: 'Não consegui ler a matrícula. Tente uma foto mais nítida, ou digite os dados.' });
  }
});

/** Procura amostras nas fontes. Não calcula nada: quem usa confere a lista antes. */
router.post('/amostragem/buscar', async (req, res) => {
  const im = lerImovel((req.body || {}).imovel);
  if (!im.bairro || !((im.area && im.finalidade !== 'aluguel') || im.partes.length)) return res.status(400).json({ error: 'Informe o bairro e a área.' });
  try {
    const r = await require('../data/buscaAmostras').buscarAmostras(im, { bruto: req.body.imovel, forcar: req.body.forcar === true });
    // Guarda o que foi achado, com os links, para conferir depois de onde veio o preço.
    const salva = r.amostras.length ? await require('../data/database').salvarBuscaAmostras({ imovel: { ...req.body.imovel, bairro: im.bairro, cidade: im.cidade }, area: im.partes.reduce((t, p) => t + p.area, 0) || im.area, amostras: r.amostras, fontes: r.fontes, custoUSD: r.gasto && r.gasto.usd }) : null;
    res.json({ ...r, guardada: !!salva });
  } catch (err) {
    console.error('[Amostragem] busca:', err.message);
    res.status(500).json({ error: 'Não consegui buscar agora. Você ainda pode incluir amostras à mão.' });
  }
});

/** Buscas guardadas: a lista, e uma delas inteira com os anúncios e links. */
router.get('/amostragem/buscas', async (req, res) => {
  try { res.json(await require('../data/database').listarBuscasAmostras()); }
  catch (err) { console.error('[Amostragem] buscas:', err.message); res.status(500).json({ error: 'Não consegui abrir as buscas guardadas.' }); }
});
router.get('/amostragem/buscas/:id', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1 || id > 2147483647) return res.status(400).json({ error: 'Busca inválida.' });
  try {
    const b = await require('../data/database').abrirBuscaAmostras(id);
    if (!b) return res.status(404).json({ error: 'Não achei essa busca.' });
    res.json(b);
  } catch (err) { console.error('[Amostragem] busca guardada:', err.message); res.status(500).json({ error: 'Não consegui abrir essa busca.' }); }
});

/**
 * Levantamentos de aluguel: pôr no app, ver e tirar. A tela é /levantamentos.html.
 * Sem senha no app, quem tem o link não é necessariamente da equipe: só entra a lista conferida (levantamento.js) e ninguém tira.
 */
const daEquipe = (req) => { const auth = require('../auth'); return auth.sessaoValida(req).ok || auth.chaveApiValida(req); };
router.get('/levantamentos', async (req, res) => {
  try { res.json({ dias: require('../data/levantamento').DIAS, podeTirar: daEquipe(req), lista: await require('../data/database').listarLevantamentos() }); }
  catch (err) { console.error('[Levantamento] lista:', err.message); res.status(500).json({ error: 'Não consegui abrir os levantamentos.' }); }
});
router.post('/levantamentos', async (req, res) => {
  const { ler, podeEntrar } = require('../data/levantamento'), l = ler((req.body || {}).arquivo);
  if (l.erro) return res.status(400).json({ error: l.erro });
  if (!podeEntrar(l.assinatura, daEquipe(req))) return res.status(403).json({ error: 'Sem senha no app, só entra o arquivo conferido na publicação. Crie a senha para enviar outra lista.' });
  try {
    const novo = await require('../data/database').salvarLevantamento(l);
    res.json({ ok: true, novo: !!novo, anuncios: l.anuncios.length });
  } catch (err) { console.error('[Levantamento] guardar:', err.message); res.status(500).json({ error: 'Não consegui guardar. Nada entrou no app.' }); }
});
router.delete('/levantamentos/:id', async (req, res) => {
  if (!daEquipe(req)) return res.status(403).json({ error: 'Sem senha no app, ninguém tira a lista. Crie a senha e entre com ela.' });
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1 || id > 2147483647) return res.status(400).json({ error: 'Levantamento inválido.' });
  try {
    const r = await require('../data/database').apagarLevantamento(id);
    if (!r) return res.status(404).json({ error: 'Esse levantamento já não está no app.' });
    res.json({ ok: true });
  } catch (err) { console.error('[Levantamento] tirar:', err.message); res.status(500).json({ error: 'Não consegui tirar agora.' }); }
});

/** Calcula com a lista que está na tela. `salvar: true` guarda no Histórico. */
router.post('/amostragem', async (req, res) => {
  const b = req.body || {};
  const resultado = calcular(b.imovel, b.amostras);
  if (resultado.erro) return res.status(400).json({ error: resultado.erro });
  if (b.salvar !== true) return res.json({ resultado });
  const im = resultado.imovel;
  const salvo = await require('../data/database').salvarLaudo({
    kind: 'amostragem', titulo: `${im.finalidade === 'aluguel' ? 'Aluguel de ' : ''}${im.finalidade === 'aluguel' ? ALVOS[resultado.construido.alvo].um : im.residencial ? TIPOS[im.residencial].nome : resultado.partida === 'construido' ? 'Imóvel construído' : 'Terreno'}, ${Math.round(resultado.partida === 'construido' ? resultado.construido.bruta : im.area).toLocaleString('pt-BR')} m²`,
    tipo: im.residencial || (resultado.partida === 'construido' ? 'comercial' : 'terreno'), finalidade: im.finalidade,
    cidade: im.cidade, bairro: im.bairro, endereco: im.endereco || null,
    valor: (resultado.valor && resultado.valor.sugerido) || 0,
    dados: { imovel: b.imovel, amostras: b.amostras }, resultado,
  });
  if (!salvo) return res.status(503).json({ error: 'Calculei, mas não consegui guardar no Histórico.' });
  res.json({ resultado, id: salvo.id });
});

/**
 * PDF da pesquisa, com a conta refeita aqui: o que vai para o papel é o que o
 * servidor calculou, não o que a tela mandou. `assinar: true` põe a assinatura
 * digitalizada; sem isso a linha sai em branco.
 */
router.post('/relatorio-amostragem', async (req, res) => {
  const b = req.body || {};
  const resultado = calcular(b.imovel, b.amostras);
  if (resultado.erro) return res.status(400).json({ error: resultado.erro });
  if (!resultado.valor) return res.status(422).json({ error: 'Ainda não há valor para pôr no PDF. Faltam amostras.' });
  if (b.assinar === true && !require('../data/relatorioPdf').temAssinatura()) return res.status(422).json({ error: 'A assinatura não está cadastrada no servidor. Desmarque a opção para gerar sem ela.' });
  const versao = b.versao === 'tecnica' ? 'tecnica' : 'cliente';
  try {
    const pdf = await require('../data/amostragemPdf').gerarAmostragemPdf(resultado, {
      versao, cliente: String(b.cliente || '').trim().slice(0, 80), assinar: b.assinar === true,
    });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="pesquisa-de-precos-${versao}.pdf"`);
    res.send(pdf);
  } catch (err) {
    console.error('[Amostragem] PDF:', err);
    res.status(500).json({ error: 'Não consegui gerar o PDF. Tente de novo.' });
  }
});

/** Fontes de preço e de inteligência: situação e teste real, uma por vez. */
router.get('/fontes', (req, res) => res.json(require('../data/fontesStatus').listar()));
router.post('/fontes/testar', async (req, res) => {
  try { res.json(await require('../data/fontesStatus').testar(String((req.body || {}).id || ''))); }
  catch (err) { res.status(400).json({ error: err.message }); }
});

module.exports = router;
