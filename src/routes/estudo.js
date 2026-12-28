const express = require('express');
const { calcular } = require('../data/amostragem');
const { montarEstudo, MAX_BAIRROS } = require('../data/estudo');

const router = express.Router();

/** A taxa Selic de hoje, só para comparar. Sem resposta, o estudo sai sem a comparação. */
async function selicDeHoje() {
  try { const t = await require('../data/decisao').getTaxas(); return t.fallback ? 0 : t.selic; } catch { return 0; }
}

/**
 * Monta o estudo com os anúncios que a tela já tem. Não procura nada e não gasta nada: quem
 * busca é /amostragem/buscar, uma vez para a venda e outra para o aluguel.
 * Corpo: { objetivo, lado, pessoa, dados, venda: { imovel, amostras }, aluguel: { imovel, amostras },
 *          bairros: [{ imovel, amostras }] para comparar aluguéis }
 * Os concorrentes (mapa) entram aqui quando o Google for ligado: estudo.js já recebe o formato de pontoComercial.js.
 */
router.post('/estudo', async (req, res) => {
  const b = req.body || {}, conta = (x, finalidade) => {
    if (!x || !x.imovel || !Array.isArray(x.amostras)) return null;
    const r = calcular({ ...x.imovel, finalidade }, x.amostras);
    return r.erro ? null : r;
  };
  try {
    const venda = conta(b.venda, 'venda'), aluguel = conta(b.aluguel, 'aluguel'), selic = await selicDeHoje();
    const bairros = (Array.isArray(b.bairros) ? b.bairros : []).slice(0, MAX_BAIRROS).map((x) => ({ bairro: String((x && x.imovel && x.imovel.bairro) || '').slice(0, 80), aluguel: conta(x, 'aluguel') })).filter((x) => x.bairro);
    const estudo = montarEstudo({ objetivo: b.objetivo, lado: b.lado, pessoa: b.pessoa, venda, aluguel, bairros, dados: { ...(b.dados || {}), selic } });
    if (estudo.erro) return res.status(400).json({ error: estudo.erro });
    res.json({ estudo });
  } catch (err) {
    console.error('[Estudo]', err);
    res.status(500).json({ error: 'Não consegui montar o estudo. Tente de novo.' });
  }
});

module.exports = router;
