const express = require('express');
const { refazer, paraHistorico, frase } = require('../data/estudar');
const { faixasDoMapa } = require('../data/estudo');

const router = express.Router();

/**
 * Monta o estudo com os anúncios que a tela já tem. Não procura nada e não gasta nada: quem
 * busca é /amostragem/buscar, uma vez para a venda e outra para o aluguel.
 * Corpo: { objetivo, lado, pessoa, dados, endereco, venda: { imovel, amostras }, aluguel: { imovel, amostras },
 *          bairros: [{ imovel, amostras }] para comparar aluguéis,
 *          visita: { lista: [{ nome, distancia, obs }] }, mapa (a contagem do Google que está na tela) ou faixas (a guardada) }
 * `salvar: true` guarda no Histórico; com `id`, atualiza o que já está lá.
 */
router.post('/estudo', async (req, res) => {
  const b = req.body || {};
  try {
    const r = await refazer(b);
    if (r.erro) return res.status(400).json({ error: r.erro });
    let id = Number(b.id) || null;
    if (b.salvar === true && r.estudo.resposta) {
      const db = require('../data/database'), linha = paraHistorico(r), salvo = (id && await db.atualizarLaudo(id, linha)) || await db.salvarLaudo(linha);
      id = salvo ? salvo.id : null;
    }
    res.json({ estudo: r.estudo, corpo: r.corpo, opcoes: r.opcoes, id, guardado: b.salvar === true ? !!id && !!r.estudo.resposta : undefined });
  } catch (err) {
    console.error('[Estudo]', err);
    res.status(500).json({ error: 'Não consegui montar o estudo. Tente de novo.' });
  }
});

/**
 * Conta os concorrentes pelo Google em volta do endereço. Desligado enquanto não houver conta e
 * chave (google.js); a trava de gasto é a mesma do ponto comercial. Não guarda nada do Google.
 */
router.post('/estudo/concorrentes', async (req, res) => {
  const b = req.body || {}, endereco = frase(b.endereco, 120), bairro = frase(b.bairro, 80), cidade = frase(b.cidade, 60) || 'Anápolis', ramo = frase(b.ramo, 60);
  if (!require('../data/google').chave()) return res.status(503).json({ error: 'O Google ainda não está ligado. Por enquanto, anote os concorrentes da visita.', desligado: true });
  if (!endereco || !ramo) return res.status(400).json({ error: 'Preencha a rua com número e o ramo do negócio.' });
  try {
    const lugar = await require('../data/nominatim').buscar([endereco, bairro, cidade].filter(Boolean).join(', '), cidade);
    // Só o bairro não serve: 500 metros em volta do centro dele é outra vizinhança.
    if (!lugar || !lugar.rua) return res.status(422).json({ error: 'Não achei essa rua no mapa. Confira o nome e tente de novo.' });
    const { medirEntorno, movimentoEmVolta } = require('../data/pontoComercial'), m = await medirEntorno(lugar.lat, lugar.lng, ramo);
    if (m.erro) return res.status(503).json({ error: m.erro });
    const mapa = { em500m: m.c500, em1km: m.c1k, capado500: !!m.c500.capado, capado1k: !!m.c1k.capado, movimento: movimentoEmVolta(m.geradores) };
    res.json({ mapa, faixas: faixasDoMapa(mapa), aproximado: !['house', 'building'].includes(lugar.tipo) });
  } catch (err) {
    console.error('[Estudo] concorrentes:', err.message);
    res.status(500).json({ error: 'Não consegui contar agora. Anote os da visita.' });
  }
});

/** PDF do estudo, com a conta refeita aqui. A versão do cliente só sai se o estudo pode ir a ele. */
router.post('/relatorio-estudo', async (req, res) => {
  const b = req.body || {}, versao = b.versao === 'equipe' ? 'equipe' : 'cliente';
  try {
    const r = await refazer(b);
    if (r.erro) return res.status(400).json({ error: r.erro });
    if (!r.estudo.resposta) return res.status(422).json({ error: 'Este estudo ainda não tem resposta para pôr no PDF.' });
    if (versao === 'cliente' && !r.estudo.pode) return res.status(422).json({ error: r.estudo.veredito.certeza === 'falta' ? 'Ainda falta dado para dizer sim ou não. Por enquanto, só sai o PDF da equipe.' : 'Os preços ainda não estão firmes. Por enquanto, só sai o PDF da equipe.' });
    if (b.assinar === true && !require('../data/relatorioPdf').temAssinatura()) return res.status(422).json({ error: 'A assinatura não está cadastrada no servidor. Desmarque a opção para gerar sem ela.' });
    const pdf = await require('../data/estudoPdf').gerarEstudoPdf({ ...r, versao, cliente: frase(b.cliente, 80), assinar: b.assinar === true });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="estudo-${r.estudo.classe}.pdf"`);
    res.send(pdf);
  } catch (err) {
    console.error('[Estudo] PDF:', err);
    res.status(500).json({ error: 'Não consegui gerar o PDF. Tente de novo.' });
  }
});

module.exports = router;
