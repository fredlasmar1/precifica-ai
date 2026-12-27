const { ehNovaAvaliacao, responderSobreLaudo } = require('../agent/posLaudo');
const express = require('express');
const router = express.Router();

// O laudo da sessao, para responder pergunta sobre ele em vez de refazer.
// Mesma vida do cache de sessao: some no restart, e ai o usuario so refaz.
const laudoDaSessao = new Map();
const { getSession, addMessage, clearSession, isReadyToEvaluate } = require('../agent/session');
const { chat, extractPropertyData } = require('../agent/openai');
const { calcularPreco, formatarReais } = require('../data/precificador');
const { fontesAvaliacao, textoFontes } = require('../data/fontes');

/**
 * POST /api/chat
 * Recebe mensagem do usuário e retorna resposta do agente
 */
router.post('/chat', async (req, res) => {
  const { sessionId, message } = req.body;

  if (!sessionId || !message) {
    return res.status(400).json({ error: 'sessionId e message são obrigatórios' });
  }

  // Comando de reset
  if (/reiniciar|nova avalia[çc][aã]o|reset/i.test(message)) {
    clearSession(sessionId);
    laudoDaSessao.delete(sessionId);
    return res.json({
      response: '🔄 Sessão reiniciada! Vamos começar uma nova avaliação.\n\nQual tipo de imóvel você quer avaliar? (casa, apartamento, terreno ou comercial)',
      type: 'text'
    });
  }

  try {
    // ─── JA HA UM LAUDO NESTA SESSAO? ENTAO E PERGUNTA, NAO PEDIDO ────────
    //
    // Sem isto, "por que esse preco?" e "quanto fica a parcela?" devolviam o
    // LAUDO INTEIRO outra vez — o /chat so olhava se os dados do imovel
    // estavam completos e, estando, precificava de novo. O Telegram ja
    // respondia direito; o site nao. A regra agora e a mesma nos dois
    // (agent/posLaudo.js).
    const guardado = laudoDaSessao.get(sessionId);
    if (guardado) {
      const nova = ehNovaAvaliacao(message);
      if (nova.sim) {
        clearSession(sessionId);
        laudoDaSessao.delete(sessionId);
        if (!nova.descreve) {
          const msg = '🔄 Certo! Vamos avaliar outro imóvel.\n\nQual o *tipo*? (casa, apartamento, terreno ou comercial)';
          addMessage(sessionId, 'assistant', msg);
          return res.json({ response: msg, type: 'text' });
        }
        // Descreveu o imovel novo direto: segue o fluxo normal com a sessao limpa.
      } else {
        const history = addMessage(sessionId, 'user', message);
        const resposta = await responderSobreLaudo({
          laudo: guardado.texto, dados: guardado.dados, historico: history, pergunta: message,
        });
        const texto = String(resposta || '').trim() ||
          'Não consegui responder agora. Pode reformular a pergunta?';
        addMessage(sessionId, 'assistant', texto);
        return res.json({ response: texto, type: 'text', sobreLaudo: true });
      }
    }

    const history = addMessage(sessionId, 'user', message);
    const jaColetouDados = isReadyToEvaluate(history.slice(0, -1));

    if (jaColetouDados) {
      // Extrai e precifica
      const dadosImovel = await extractPropertyData(history);
      if (!dadosImovel) {
        const msg = '⚠️ Não consegui organizar os dados da conversa. Pode me passar o resumo do imóvel novamente? (tipo, finalidade, cidade, bairro, metragem, quartos, vagas e estado de conservação)';
        addMessage(sessionId, 'assistant', msg);
        return res.json({ response: msg, type: 'text' });
      }

      const resultado = await calcularPreco(dadosImovel);
      if (resultado.erro) {
        addMessage(sessionId, 'assistant', resultado.mensagem);
        return res.json({ response: resultado.mensagem, type: 'text' });
      }
      const laudo = gerarLaudo(dadosImovel, resultado);
      salvarLaudoImovel(dadosImovel, resultado);

      addMessage(sessionId, 'assistant', laudo);
      laudoDaSessao.set(sessionId, { texto: laudo, dados: dadosImovel, resultado });
      return res.json({ response: laudo, type: 'laudo', dados: dadosImovel, resultado });
    }

    // Conversa normal
    const resposta = await chat(history);
    addMessage(sessionId, 'assistant', resposta);

    // Verifica se agora está pronto para precificar
    const historicoAtual = [...history, { role: 'assistant', content: resposta }];
    if (isReadyToEvaluate(historicoAtual)) {
      const dadosImovel = await extractPropertyData(historicoAtual);
      if (dadosImovel) {
        const resultado = await calcularPreco(dadosImovel);
        if (resultado.erro) {
          addMessage(sessionId, 'assistant', resultado.mensagem);
          return res.json({ response: resposta, followUp: resultado.mensagem, type: 'text' });
        }
        const laudo = gerarLaudo(dadosImovel, resultado);
        salvarLaudoImovel(dadosImovel, resultado);
        addMessage(sessionId, 'assistant', laudo);
        laudoDaSessao.set(sessionId, { texto: laudo, dados: dadosImovel, resultado });

        return res.json({
          response: resposta,
          followUp: laudo,
          type: 'laudo',
          dados: dadosImovel,
          resultado
        });
      }
    }

    return res.json({ response: resposta, type: 'text' });

  } catch (err) {
    console.error('[Chat API] Erro:', err);
    const userMsg =
      '⚠️ Tive um problema técnico ao processar sua mensagem. ' +
      'Tente novamente em instantes ou digite *reiniciar* para começar uma nova avaliação.';
    return res.status(500).json({ error: userMsg, debug: err.message });
  }
});

/**
 * DELETE /api/chat/:sessionId
 * Limpa sessão
 */
router.delete('/chat/:sessionId', (req, res) => {
  clearSession(req.params.sessionId);
  res.json({ ok: true });
});

/**
 * POST /api/avaliar
 * Avaliação direta via formulário do site (campos estruturados, sem auth).
 * Pula a coleta conversacional do LLM e chama o MESMO motor (calcularPreco)
 * e o MESMO laudo formatado usados pelo chat e pelo Telegram.
 */
/**
 * POST /api/avaliar/ler-fotos — a IA descreve as fotos do imóvel (ou a medição
 * do Google, se for terreno). Não avalia: devolve a leitura para preencher o
 * formulário e o usuário conferir. Corpo: { tipo, fotos: [dataURL] }
 */
router.post('/avaliar/ler-fotos', async (req, res) => {
  const b = req.body || {};
  const fotos = Array.isArray(b.fotos) ? b.fotos : [];
  if (!fotos.length) return res.status(400).json({ error: 'Envie ao menos uma foto.' });
  try {
    const ehTerreno = /terreno|lote/i.test(String(b.tipo || ''));
    const leitura = ehTerreno
      ? await require('../data/terreno').lerFotosTerreno(fotos)
      : await require('../data/matricula').lerFotos(fotos);
    return res.json({ type: 'fotos-leitura', modo: ehTerreno ? 'terreno' : 'imovel', leitura });
  } catch (err) {
    console.error('[Avaliar API] Erro na leitura de fotos:', err);
    return res.status(500).json({ error: `⚠️ Não consegui ler as fotos: ${err.message}` });
  }
});

router.post('/avaliar', async (req, res) => {
  const b = req.body || {};

  const tipo = String(b.tipo || '').trim().toLowerCase();
  const finalidade = String(b.finalidade || 'venda').trim().toLowerCase();
  const cidade = String(b.cidade || '').trim();
  const bairro = String(b.bairro || '').trim();
  const metragem = b.metragem != null && b.metragem !== '' ? Number(b.metragem) : null;
  const areaLote = b.areaLote != null && b.areaLote !== '' ? Number(b.areaLote) : null;
  // Quanto estão pedindo — opcional. Com ele o laudo diz se o preço se sustenta.
  const valorPedido = Number(b.valorPedido ?? b.valorImovel) || null;

  const faltando = [];
  if (!tipo) faltando.push('tipo');
  if (!cidade) faltando.push('cidade');
  if (!bairro) faltando.push('bairro');
  if ((!metragem || metragem <= 0) && (!areaLote || areaLote <= 0)) faltando.push('metragem');
  if (faltando.length) {
    return res.status(400).json({ error: `Preencha: ${faltando.join(', ')}.` });
  }

  const dadosImovel = {
    tipo,
    finalidade: finalidade === 'aluguel' ? 'aluguel' : 'venda',
    cidade,
    bairro,
    endereco: String(b.endereco || '').trim() || null,
    condominio: String(b.condominio || '').trim() || null,
    metragem,
    areaLote,
    valorPedido,
    quartos: b.quartos != null && b.quartos !== '' ? Number(b.quartos) : null,
    vagas: b.vagas != null && b.vagas !== '' ? Number(b.vagas) : null,
    diferenciais: String(b.diferenciais || '').trim(),
    conservacao: String(b.conservacao || 'bom').trim().toLowerCase(),
    idade: b.idade != null && b.idade !== '' ? Number(b.idade) : null
  };

  try {
    // Quadro completo: avalia a finalidade pedida E a outra (venda↔aluguel) em
    // PARALELO — mesmo tempo de espera, dobro da informação (preço + yield).
    const outraFinal = dadosImovel.finalidade === 'venda' ? 'aluguel' : 'venda';
    const [resultado, rOutra] = await Promise.all([
      calcularPreco(dadosImovel),
      calcularPreco({ ...dadosImovel, finalidade: outraFinal }).catch(() => null),
    ]);
    if (resultado.erro) {
      return res.status(422).json({ error: resultado.mensagem });
    }

    // O quadro completo ja apurou o aluguel de MERCADO deste imovel. Usa ele na
    // rentabilidade em vez da referencia publicada — senao o mesmo laudo mostra
    // dois alugueis diferentes (o do motor e o da tabela) e o corretor nao sabe
    // qual levar para o cliente.
    if (dadosImovel.finalidade === 'venda' && rOutra && !rOutra.erro && rOutra.precoRecomendado > 0 && resultado.enriquecimento) {
      try {
        const { rentabilidade } = require('../data/enriquecimento');
        const nova = rentabilidade(dadosImovel.tipo, dadosImovel.cidade, dadosImovel.bairro,
          dadosImovel.metragem, resultado.precoRecomendado, rOutra.precoRecomendado);
        if (nova) resultado.enriquecimento.rentabilidade = nova;
      } catch (e) { console.warn('[Avaliar] rentabilidade pelo mercado:', e.message); }
    }

    // Leitura das fotos (se veio): vai no resultado (PDF/histórico) e no laudo.
    if (b.leituraFotos && typeof b.leituraFotos === 'object') {
      resultado.leituraFotos = b.leituraFotos;
      // Terreno: os ajustes por regra (esquina, aclive, construção...) mexem na faixa, com linha própria.
      const aj = b.leituraFotos.ajustes;
      if (/terreno|lote/i.test(dadosImovel.tipo) && aj && aj.total && resultado.precoRecomendado > 0) {
        const f = 1 + aj.total;
        resultado.precoSemFotos = resultado.precoRecomendado;
        resultado.precoMinimo = Math.round(resultado.precoMinimo * f);
        resultado.precoRecomendado = Math.round(resultado.precoRecomendado * f);
        resultado.precoMaximo = Math.round(resultado.precoMaximo * f);
        resultado.ajustesFotos = aj;
      }
    }
    // Quadro de referências do local (bairro + vizinhos + PGV + fechamentos) —
    // best-effort: o laudo sai mesmo se um vizinho falhar.
    try {
      resultado.referencias = await require('../data/referencias').montarReferencias(dadosImovel, resultado);
      // A fronteira com bairro mais caro vem do MAPA: é informação, e não mexe
      // no preço. Quem decide se ela vale é o corretor.
      const fr = resultado.referencias && resultado.referencias.fronteira;
      if (fr && fr.fator > 1.005) {
        resultado.ajustesAplicados = [...(resultado.ajustesAplicados || []),
          `Informação, fora da conta: fica a ~${fr.distanciaM} m do ${fr.bairro} (${fr.direcoes.join('/')}), onde a base oficial é ${Math.round((fr.razao - 1) * 100)}% maior.`];
      }
    } catch (e) { console.warn('[Avaliar] referências:', e.message); }
    // Fonte de preço fora do ar aparece no laudo, em vez de virar amostra magra calada.
    resultado.fontesFora = require('../data/fontesStatus').foraDoPreco();
    let laudo = gerarLaudo(dadosImovel, resultado);
    if (rOutra && !rOutra.erro && rOutra.precoRecomendado > 0) {
      const fmt = (v) => 'R$ ' + Number(v).toLocaleString('pt-BR');
      const venda = dadosImovel.finalidade === 'venda' ? resultado.precoRecomendado : rOutra.precoRecomendado;
      const aluguel = dadosImovel.finalidade === 'aluguel' ? resultado.precoRecomendado : rOutra.precoRecomendado;
      const yieldMes = venda > 0 ? (aluguel / venda * 100) : 0;
      const paybackAnos = (venda > 0 && aluguel > 0) ? (venda / (aluguel * 12)).toFixed(1) : '—';
      laudo += `\n━━━━━━━━━━━━━━━━━━\n📈 *VENDA × ALUGUEL — quadro completo:*\n`;
      laudo += `• Preço de venda: *${fmt(venda)}*\n`;
      laudo += `• Aluguel de mercado: *${fmt(aluguel)}/mês*\n`;
      laudo += `• Rentabilidade (yield): *${yieldMes.toFixed(2)}%/mês* (${(yieldMes * 12).toFixed(1)}%/ano) · payback ~${paybackAnos} anos\n`;
      resultado.precoVenda = venda; resultado.precoAluguel = aluguel; resultado.yieldMes = +yieldMes.toFixed(2);
    }
    salvarLaudoImovel(dadosImovel, resultado);
    return res.json({ type: 'laudo', response: laudo, dados: dadosImovel, resultado });
  } catch (err) {
    console.error('[Avaliar API] Erro:', err);
    return res.status(500).json({
      error: '⚠️ Tive um problema técnico ao avaliar. Tente novamente em instantes.',
      debug: err.message
    });
  }
});

/**
 * POST /api/ponto-comercial
 * Buscador inteligente comercial: dado endereço + ramo do cliente, avalia
 * concorrência, geradores de movimento e demanda → veredito de ponto comercial.
 */
/**
 * PONTOS VAGOS — o negocio que morreu deixou um imovel disponivel.
 *
 * Alimentado de graca por toda varredura de ponto comercial: o Google devolve
 * business_status CLOSED_PERMANENTLY e o codigo jogava fora. Chegar no
 * proprietario antes de ele anunciar e o jogo inteiro.
 */
router.get('/pontos-vagos', async (req, res) => {
  try {
    const db = require('../data/database');
    const linhas = await db.buscarPontosVagos({
      cidade: req.query.cidade || null,
      bairro: req.query.bairro || null,
      dias: Number(req.query.dias) || 180,
      incluirContatados: req.query.todos === '1',
    });
    const texto = linhas.length
      ? `📍 *${linhas.length} PONTO(S) QUE VAGARAM*\n\n` + linhas.map((p) => {
          const d = new Date(p.visto_fechado_em).toLocaleDateString('pt-BR');
          return `• *${p.nome || 'sem nome'}* — ${(p.ramo || '').split(',')[0] || 'ramo n/d'}\n  ${p.endereco || 'endereço n/d'}${p.bairro ? ' · ' + p.bairro : ''}\n  visto fechado em ${d}`;
        }).join('\n')
      : 'Nenhum ponto vago registrado ainda. A lista se enche sozinha a cada análise de ponto comercial — cada varredura do bairro devolve quem fechou por perto.';
    res.json({ type: 'pontos-vagos', response: texto, total: linhas.length, pontos: linhas });
  } catch (err) {
    console.error('[PontosVagos] erro:', err.message);
    res.status(500).json({ error: 'Não consegui listar os pontos vagos agora.' });
  }
});

/** Bateu na porta: some da fila. */
router.post('/pontos-vagos/contatado', async (req, res) => {
  const placeId = String(req.body?.placeId || '').trim();
  if (!placeId) return res.status(400).json({ error: 'informe o placeId' });
  try {
    const db = require('../data/database');
    const r = await db.marcarPontoContatado(placeId, req.body?.observacao);
    if (!r) return res.status(404).json({ error: 'ponto não encontrado' });
    res.json({ ok: true, ponto: r });
  } catch (err) {
    res.status(500).json({ error: 'não consegui marcar' });
  }
});

/**
 * ROTATIVIDADE DO ENDERECO — quantos negocios ja morreram nesse ponto.
 * O argumento que fecha contrato de administracao com o proprietario.
 */
router.post('/rotatividade', async (req, res) => {
  const b = req.body || {};
  const logradouro = String(b.logradouro || b.endereco || '').trim();
  if (!logradouro) return res.status(400).json({ error: 'Informe a rua/avenida do ponto.' });
  try {
    const { rotatividadeEndereco, formatarRotatividade } = require('../data/rotatividade');
    const r = await rotatividadeEndereco({
      logradouro,
      numero: String(b.numero || '').trim(),
      cidade: String(b.cidade || 'Anápolis').trim(),
    });
    if (r.erro) return res.status(422).json({ error: r.erro });
    res.json({ type: 'rotatividade', response: formatarRotatividade(r), resultado: r });
  } catch (err) {
    console.error('[Rotatividade] erro:', err.message);
    res.status(500).json({ error: 'Não consegui levantar a rotatividade agora.' });
  }
});

/**
 * POR QUANTO FECHOU — o laco que faz o sistema aprender.
 *
 * Toda fonte do motor e preco PEDIDO. Esta e a unica que registra o preco PAGO,
 * e e o unico ativo que nenhum concorrente copia: a Perplexity le os mesmos
 * anuncios para todo mundo; o que fechou na mao do corretor, so quem perguntou
 * tem. Com 3 fechamentos num bairro, o preco daquele bairro passa a sair daqui.
 */
router.post('/fechamento', async (req, res) => {
  const b = req.body || {};
  const valorFechado = Number(b.valorFechado ?? b.valor_fechado) || 0;
  const bairro = String(b.bairro || '').trim();

  if (!valorFechado || !bairro) {
    return res.status(400).json({ error: 'Informe o bairro e por quanto o negócio fechou.' });
  }

  try {
    const db = require('../data/database');
    const salvo = await db.salvarFechamento({
      laudo_id: b.laudoId || b.laudo_id || null,
      cidade: String(b.cidade || 'Anápolis').trim(),
      bairro,
      tipo: String(b.tipo || 'apartamento').trim().toLowerCase(),
      finalidade: String(b.finalidade || 'venda').trim().toLowerCase(),
      metragem: b.metragem,
      valor_avaliado: b.valorAvaliado ?? b.valor_avaliado,
      valor_anunciado: b.valorAnunciado ?? b.valor_anunciado,
      valor_fechado: valorFechado,
      dias_ate_fechar: b.diasAteFechar ?? b.dias_ate_fechar,
      observacao: b.observacao,
    });

    // Devolve na hora o que esse registro mudou: quantos negocios o bairro ja
    // tem e se ja bastam para o preco sair deles. O corretor ve o proprio dado
    // virando inteligencia, em vez de responder no vazio.
    const { sinalDeMercado, MINIMO_PARA_MANDAR } = require('../data/fechamentos');
    const rows = await db.buscarFechamentos(salvo.cidade, salvo.bairro, salvo.tipo, salvo.finalidade);
    const sinal = sinalDeMercado(rows);

    let mensagem;
    if (sinal && sinal.manda) {
      mensagem = `Registrado. Com ${sinal.n} negócio(s) fechado(s) em ${salvo.bairro}, o preço desse bairro agora sai do que foi PAGO (R$ ${sinal.m2.toLocaleString('pt-BR')}/m²), não do que é pedido.`;
    } else {
      const faltam = MINIMO_PARA_MANDAR - (sinal?.n || 0);
      mensagem = `Registrado. ${salvo.bairro} tem ${sinal?.n || 1} negócio(s) fechado(s) — faltam ${faltam} para o preço do bairro passar a sair de negócio fechado em vez de anúncio.`;
    }

    res.json({ type: 'fechamento', ok: true, response: mensagem, sinal, id: salvo.id });
  } catch (err) {
    console.error('[Fechamento] erro:', err.message);
    res.status(500).json({ error: 'Não consegui registrar agora. Tente de novo.' });
  }
});

/**
 * Apagar um fechamento. Quem digita valor digita errado uma hora, e um
 * fechamento errado e pior que nenhum: ele vira PRECO do bairro. Protegido por
 * X-API-Key, o mesmo padrao do /api/estimate.
 */
router.delete('/fechamento/:id', async (req, res) => {
  const esperado = process.env.API_KEY;
  if (!esperado) return res.status(503).json({ error: 'API_KEY não configurada no servidor' });
  if (req.header('X-API-Key') !== esperado) return res.status(401).json({ error: 'não autorizado' });

  const id = Number(req.params.id);
  if (!id) return res.status(400).json({ error: 'id inválido' });
  try {
    const db = require('../data/database');
    const r = await db.apagarFechamento(id);
    if (!r) return res.status(404).json({ error: 'fechamento não encontrado' });
    res.json({ ok: true, apagado: r });
  } catch (err) {
    console.error('[Fechamento] delete:', err.message);
    res.status(500).json({ error: 'não consegui apagar' });
  }
});

/** Placar: o sistema contra a realidade. Erramos para cima ou para baixo? */
router.get('/fechamentos/placar', async (req, res) => {
  try {
    const db = require('../data/database');
    const { textoPlacar } = require('../data/fechamentos');
    const p = await db.placarFechamentos(req.query.cidade || null);
    res.json({ type: 'placar', response: textoPlacar(p), placar: p });
  } catch (err) {
    console.error('[Placar] erro:', err.message);
    res.status(500).json({ error: 'Não consegui montar o placar agora.' });
  }
});

/**
 * VIABILIDADE DO ALUGUEL — "esse ponto te quebra?"
 *
 * Nao depende de Google, de mapa nem de estimativa de faturamento: sai do
 * aluguel pedido, da regua do ramo e do aluguel de mercado do bairro (que o
 * motor ja calcula). E a pergunta que a empresa devia fazer ANTES de assinar.
 */
router.post('/viabilidade-aluguel', async (req, res) => {
  const b = req.body || {};
  const ramo = String(b.ramo || '').trim();
  const cidade = String(b.cidade || 'Anápolis').trim();
  const bairro = String(b.bairro || '').trim();
  const metragem = Number(b.metragem) || 0;
  const aluguelPedido = Number(b.aluguelPedido) || 0;

  if (!ramo || !aluguelPedido) {
    return res.status(400).json({ error: 'Informe o ramo e o aluguel que estão pedindo pelo ponto.' });
  }

  try {
    const { analisarAluguel, formatarAluguel } = require('../data/viabilidadeAluguel');

    // Aluguel comercial de MERCADO do bairro — dado apurado, nao estimativa.
    // So faz sentido comparar se temos bairro e metragem.
    let aluguelMercadoM2 = 0;
    let fonteMercado = null;
    if (bairro && metragem > 0) {
      try {
        const r = await calcularPreco({
          tipo: 'comercial', finalidade: 'aluguel', cidade, bairro, metragem,
          conservacao: String(b.conservacao || 'bom').trim().toLowerCase(),
        });
        if (r && !r.erro && r.precoM2Imovel > 0) {
          aluguelMercadoM2 = r.precoM2Imovel;
          fonteMercado = { confianca: r.analiseIA?.confianca || null, amostra: r.analiseIA?.anunciosAnalisados || 0 };
        }
      } catch (e) { console.warn('[Viabilidade] aluguel de mercado:', e.message); }
    }

    const conta = analisarAluguel({
      ramo, metragem, aluguelPedido,
      ticketMedio: Number(b.ticketMedio) || 0,
      faturamentoAtual: Number(b.faturamentoAtual) || 0,
      diasUteis: Number(b.diasUteis) || 0,
      aluguelMercadoM2,
      confiancaMercado: fonteMercado?.confianca,
      amostraMercado: fonteMercado?.amostra,
    });
    if (conta.erro) return res.status(422).json({ error: conta.erro });

    res.json({
      type: 'viabilidade-aluguel',
      response: formatarAluguel(conta),
      dados: { ramo, cidade, bairro, metragem },
      resultado: { ...conta, fonteMercado },
    });
  } catch (err) {
    console.error('[Viabilidade] erro:', err.message);
    res.status(500).json({ error: 'Não consegui montar a conta do aluguel agora. Tente de novo.' });
  }
});

router.post('/ponto-comercial', async (req, res) => {
  const b = req.body || {};
  const cidade = String(b.cidade || 'Anápolis').trim();
  const bairro = String(b.bairro || '').trim();
  const endereco = String(b.endereco || '').trim();
  const ramo = String(b.ramo || '').trim();

  if (!bairro || !ramo) {
    return res.status(400).json({ error: 'Informe o bairro e o ramo do cliente (ex: farmácia, academia).' });
  }

  try {
    const { validarEndereco } = require('../data/geoValidacao');
    const { perfilarLocal } = require('../data/guruAnapolis');
    const { analisarPontoComercial, formatarRelatorioComercial, coordsBairro } = require('../data/pontoComercial');

    const geo = await validarEndereco(cidade, bairro, endereco);
    let lat, lng;
    if (geo && geo.valido) { lat = geo.lat; lng = geo.lng; }
    else {
      const c = coordsBairro(bairro); // fallback p/ bairros conhecidos (ex: "Centro" sem rua)
      if (c) { lat = c.lat; lng = c.lng; }
      else return res.status(422).json({ error: 'Não consegui localizar esse endereço/bairro em Goiás. Confira e tente de novo.' });
    }

    let perfilGuru = null;
    try { perfilGuru = await perfilarLocal(cidade, bairro, lat, lng); } catch {}

    const analise = await analisarPontoComercial(lat, lng, ramo, {
      cidade, bairro, perfilGuru,
      // repassados para que a régua do aluguel seja calculada ANTES do parecer
      aluguelPedido: Number(b.aluguelPedido) || 0,
      metragem: Number(b.metragem) || 0,
      ticketMedio: Number(b.ticketMedio) || 0,
      faturamentoAtual: Number(b.faturamentoAtual) || 0,
    });

    // Mapa fora do ar nao pode zerar a aba inteira. Concorrencia e fluxo sao o
    // que falta — mas a conta que mais importa para nao quebrar (o aluguel cabe
    // no faturamento?) nao depende de mapa nenhum, e as ruas principais o
    // OpenStreetMap entrega de graca. Devolve o que da para sustentar, dizendo
    // com todas as letras o que NAO foi medido.
    if (analise.erro && analise.fonteIndisponivel) {
      const partes = [];
      let conta = null;
      const aluguelPedido = Number(b.aluguelPedido) || 0;
      if (aluguelPedido > 0) {
        try {
          const { analisarAluguel, formatarAluguel } = require('../data/viabilidadeAluguel');
          let aluguelMercadoM2 = 0, confMercado = null, amoMercado = 0;
          if (Number(b.metragem) > 0) {
            const r = await calcularPreco({ tipo: 'comercial', finalidade: 'aluguel', cidade, bairro, metragem: Number(b.metragem) });
            if (r && !r.erro && r.precoM2Imovel > 0) {
              aluguelMercadoM2 = r.precoM2Imovel;
              confMercado = r.analiseIA?.confianca || null;
              amoMercado = r.analiseIA?.anunciosAnalisados || 0;
            }
          }
          conta = analisarAluguel({
            ramo, metragem: Number(b.metragem) || 0, aluguelPedido,
            ticketMedio: Number(b.ticketMedio) || 0,
            faturamentoAtual: Number(b.faturamentoAtual) || 0,
            aluguelMercadoM2, confiancaMercado: confMercado, amostraMercado: amoMercado,
          });
          if (!conta.erro) partes.push(formatarAluguel(conta));
        } catch (e) { console.warn('[PontoComercial] viabilidade sem mapa:', e.message); }
      }

      try {
        const { buscarRuasPrincipais } = require('../data/osmApi');
        const ruas = await buscarRuasPrincipais(lat, lng, 1500);
        if (Array.isArray(ruas) && ruas.length) {
          const nomes = ruas.map(r => r.nome || r.name).filter(Boolean).slice(0, 8);
          if (nomes.length) partes.push(`🛣️ *Vias principais no entorno:*\n${nomes.map(n => `• ${n}`).join('\n')}\n_Fonte: OpenStreetMap._`);
        }
      } catch {}

      const aviso = `⚠️ *Concorrência e fluxo NÃO foram medidos* — o mapa recusou a consulta. Sem isso não dou nota ao ponto: qualquer número aqui seria um zero de falha com cara de dado.` +
        (partes.length ? `\n\nO que dá para responder mesmo assim:` : '');

      if (!partes.length) return res.status(422).json({ error: analise.erro });
      return res.json({
        type: 'comercial',
        parcial: true,
        response: [aviso, ...partes].join('\n\n'),
        analise: { semMapa: true, ramo, cidade, bairro, viabilidadeAluguel: conta },
      });
    }
    if (analise.erro) return res.status(422).json({ error: analise.erro });

    let texto = formatarRelatorioComercial(analise);

    // A CONTA DO ALUGUEL VALE SEMPRE, nao so quando o mapa cai.
    //
    // Defeito pego no teste em producao: eu tinha posto a viabilidade so no
    // caminho de ERRO (mapa indisponivel). Com o Google funcionando ela sumia —
    // justo quando a analise e mais completa. E o parecer da IA saiu dizendo
    // que aluguel de R$ 8.000 contra faturamento estimado de R$ 15-25 mil
    // "sugere uma margem saudavel". Sao 32% a 53% da receita; a regua de
    // barbearia e 8-12%. O laudo estava recomendando um ponto que quebra o
    // negocio — exatamente o que este bloco existe para impedir.
    let contaAluguel = null;
    const aluguelPedidoOk = Number(b.aluguelPedido) || 0;
    if (aluguelPedidoOk > 0) {
      try {
        const { analisarAluguel, formatarAluguel } = require('../data/viabilidadeAluguel');
        let aluguelMercadoM2 = 0, confMercado = null, amoMercado = 0;
        if (Number(b.metragem) > 0) {
          const r = await calcularPreco({ tipo: 'comercial', finalidade: 'aluguel', cidade, bairro, metragem: Number(b.metragem) });
          if (r && !r.erro && r.precoM2Imovel > 0) {
            aluguelMercadoM2 = r.precoM2Imovel;
            confMercado = r.analiseIA?.confianca || null;
            amoMercado = r.analiseIA?.anunciosAnalisados || 0;
          }
        }
        contaAluguel = analisarAluguel({
          ramo, metragem: Number(b.metragem) || 0, aluguelPedido: aluguelPedidoOk,
          ticketMedio: Number(b.ticketMedio) || 0,
          faturamentoAtual: Number(b.faturamentoAtual) || 0,
          aluguelMercadoM2, confiancaMercado: confMercado, amostraMercado: amoMercado,
        });
        if (!contaAluguel.erro) {
          texto += `\n\n━━━━━━━━━━━━━━━━━━━━━\n${formatarAluguel(contaAluguel)}`;

          // O confronto que faltava: a estimativa de faturamento do laudo contra
          // a regua do ramo. Se o aluguel pedido nao cabe nem no TOPO da faixa
          // estimada, isso tem de aparecer ANTES do parecer, e em voz alta.
          const faixa = String(analise?.ticket?.faturamentoMensal || '');
          const nums = (faixa.match(/[\d.]+/g) || []).map(n => Number(n.replace(/\./g, ''))).filter(n => n > 1000);
          const topo = nums.length ? Math.max(...nums) : 0;
          if (topo > 0) {
            const peso = (aluguelPedidoOk / topo) * 100;
            if (peso > contaAluguel.percentualTeto) {
              texto += `\n\n🔴 *ATENÇÃO — o aluguel não cabe na estimativa deste laudo.*\n` +
                `Mesmo no TOPO do faturamento estimado (R$ ${topo.toLocaleString('pt-BR')}/mês), ` +
                `o aluguel de R$ ${aluguelPedidoOk.toLocaleString('pt-BR')} seria *${peso.toFixed(0)}% da receita* — ` +
                `a régua de ${contaAluguel.ramoLabel.toLowerCase()} é ${contaAluguel.percentualSaudavel}% a ${contaAluguel.percentualTeto}%. ` +
                `Ponto bom não salva contrato ruim.`;
            }
          }
        }
      } catch (e) { console.warn('[Comercial] viabilidade do aluguel:', e.message); }
    }

    try {
      require('../data/database').salvarLaudo({
        kind: 'comercial', titulo: analise.ramo, tipo: 'comercial',
        cidade: analise.cidade, bairro: analise.bairro, valor: 0,
        dados: { ramo: analise.ramo, bairro: analise.bairro }, resultado: analise,
      });
    } catch {}
    return res.json({ type: 'comercial', response: texto, analise: { ...analise, viabilidadeAluguel: contaAluguel } });
  } catch (err) {
    console.error('[PontoComercial API] Erro:', err);
    return res.status(500).json({ error: '⚠️ Erro ao analisar o ponto comercial. Tente novamente.', debug: err.message });
  }
});

/**
 * POST /api/melhor-bairro
 * Recomendador: varre os bairros de Anápolis e ranqueia os melhores para o ramo.
 * Aceita { ramo } direto OU { pergunta } em linguagem natural ("qual o melhor
 * bairro para uma barbearia?").
 */
router.post('/melhor-bairro', async (req, res) => {
  const b = req.body || {};
  try {
    const { melhorBairro, formatarMelhorBairro, extrairRamo } = require('../data/pontoComercial');
    let ramo = String(b.ramo || '').trim();
    if (!ramo && b.pergunta) ramo = await extrairRamo(b.pergunta);
    if (!ramo) return res.status(400).json({ error: 'Não identifiquei o ramo. Ex: "qual o melhor bairro para uma barbearia?"' });

    const d = await melhorBairro(ramo);
    if (d.erro) return res.status(422).json({ error: d.erro });
    return res.json({ type: 'melhor-bairro', response: formatarMelhorBairro(d), ramo, ranking: d.ranking });
  } catch (err) {
    console.error('[MelhorBairro API] Erro:', err);
    return res.status(500).json({ error: '⚠️ Erro ao buscar o melhor bairro. Tente novamente.', debug: err.message });
  }
});

/**
 * POST /api/predio — aba "Prédios": ficha completa de um edifício
 * (endereço, CNPJ, condomínio, IPTU, lazer, processos) + unidades anunciadas.
 */
router.post('/predio', async (req, res) => {
  const b = req.body || {};
  const condominio = String(b.condominio || '').trim();
  const bairro = String(b.bairro || '').trim();
  const cidade = String(b.cidade || 'Anápolis').trim();
  if (!condominio || !bairro) {
    return res.status(400).json({ error: 'Informe o nome do prédio e o bairro.' });
  }
  try {
    const { estimarPrecoPredio } = require('../data/analistaIA');
    const { gerarFichaPredio, formatarBuscaPredio } = require('../data/fichaPredio');
    const { filtrarCompsSanos } = require('../data/baseAnapolis');

    // Unidades anunciadas no prédio — única origem legítima de preço nesta ficha.
    // Duas travas antes de um número virar "faixa do prédio":
    // 1) suspeitaFabricacao (preços quase idênticos entre si = dado inventado);
    //    o laudo de unidade já descartava, a aba Prédios exibia mesmo assim.
    // 2) R$/m² fora da faixa plausível do bairro (pega prédio homônimo de outra
    //    cidade e preço inconsistente).
    // Cache por condomínio (3 dias). `precos_mercado` já é chaveada por
    // condominio — a aba ignorava e disparava 2-3 chamadas Perplexity a cada
    // busca, inclusive para repetir a MESMA pesquisa. Pior: sem cache, duas
    // buscas do mesmo prédio podiam devolver unidades diferentes (o LLM não é
    // determinístico). Cacheia inclusive o resultado VAZIO — descobrir que um
    // prédio não tem anúncio custa as mesmas 3 chamadas.
    const db = require('../data/database');
    let unidades = null, veioDoCache = false;
    try {
      const c = await db.buscarPreco(cidade, bairro, 'apartamento', 'venda', condominio);
      if (c && Number(c.dias_desde) < 3) {
        const cs = Array.isArray(c.comparativos) ? c.comparativos : [];
        unidades = { comparativos: cs, precoMedioM2: Number(c.preco_m2) || 0, anunciosAnalisados: cs.length, confianca: c.confianca, citacoes: [] };
        veioDoCache = true;
        console.log(`[Predio] cache hit: ${condominio} (${cs.length} unid, ${Math.round(c.dias_desde * 24)}h)`);
      }
    } catch (e) { console.warn('[Predio] cache leitura:', e.message); }

    if (!unidades) unidades = await estimarPrecoPredio({ finalidade: 'venda', cidade, bairro, condominio });
    const fabricada = !!(unidades && unidades.suspeitaFabricacao);
    const brutos = (unidades && !fabricada) ? (unidades.comparativos || []) : [];
    const { ok: comps, descartados } = filtrarCompsSanos(brutos, { tipo: 'apartamento', finalidade: 'venda', cidade, bairro });
    let valorRef = 0;
    if (comps.length) {
      const precos = comps.map(c => Number(c.preco)).filter(p => p > 0).sort((a, b) => a - b);
      valorRef = precos[Math.floor(precos.length / 2)] || 0;
    }

    // Grava o que veio da Perplexity (inclusive vazio) — só o que é NOVO.
    if (!veioDoCache) {
      try {
        await db.salvarPreco({
          cidade, bairro, tipo: 'apartamento', finalidade: 'venda', condominio,
          preco_m2: (unidades && unidades.precoMedioM2) || 0,
          faixa_min: (unidades && unidades.faixaMinM2) || null,
          faixa_max: (unidades && unidades.faixaMaxM2) || null,
          amostras: comps.length,
          confianca: (unidades && unidades.confianca) || 'baixa',
          fonte: `Prédio: ${condominio}`,
          comparativos: comps,
        });
      } catch (e) { console.warn('[Predio] cache gravação:', e.message); }
    }

    // Memória do prédio (tabela `predios`, 30 dias). Sem ela, cada busca
    // reconstruía a ficha via LLM e ano/padrão MUDAVAM entre duas buscas do
    // mesmo prédio — e padrão vale 2x no preço, então a estimativa balançava.
    let memoria = null;
    try { memoria = await db.buscarPredio(cidade, bairro, condominio); } catch (e) { console.warn('[Predio] memoria leitura:', e.message); }
    const memoriaFresca = memoria && Number(memoria.dias_desde) < 30;

    const ficha = await gerarFichaPredio({
      condominio, bairro, cidade, valorMercado: valorRef,
      cache: memoriaFresca ? memoria : null,
    });

    // Ano/padrão informados pelo corretor MANDAM no que a IA achou — quem conhece
    // o prédio é ele — e ficam gravados como verdade (salvarPredio nunca deixa a
    // IA sobrescrever um 'informado').
    const anoInformado = Number(b.anoConstrucao) > 1900 ? Number(b.anoConstrucao) : null;
    if (ficha && anoInformado) { ficha.anoConstrucao = anoInformado; ficha.anoFonte = 'informado'; }
    const padraoInformado = String(b.padrao || '').trim();
    if (ficha && padraoInformado) { ficha.padrao = padraoInformado; ficha.padraoFonte = 'informado'; }

    // Grava o que aprendemos (inclusive a correção do dono).
    if (ficha) {
      try {
        await db.salvarPredio({
          cidade, bairro, condominio,
          endereco: ficha.endereco, cnpj: ficha.cnpj,
          ano_construcao: ficha.anoConstrucao, ano_fonte: ficha.anoFonte,
          padrao: ficha.padrao, padrao_fonte: ficha.padraoFonte,
          condominio_mensal: typeof ficha.condominioMensal === 'string' ? ficha.condominioMensal : (ficha.condominioMensal ? String(ficha.condominioMensal) : null),
          lazer: ficha.lazer, perfil_unidades: ficha.perfilUnidades,
          perfil_confirmado: ficha.perfilConfirmado,
        });
      } catch (e) { console.warn('[Predio] memoria gravação:', e.message); }
    }
    const conservacao = b.conservacao || b.aptoConservacao || 'bom';

    // Sem anúncio no prédio o comparativo não tem o que comparar; com o ano, dá
    // pra estimar pelo custo depreciado (evolutivo).
    // MAS: se o usuário pediu o laudo de uma unidade (área informada), o laudo roda
    // sobre o mercado REAL do bairro — e mercado real ganha de custo estimado.
    // Publicar os dois na mesma tela colocaria dois números discordantes lado a
    // lado, que é exatamente o defeito que esta ficha veio corrigir.
    const temLaudoDeUnidade = !!(b.modoApto && Number(b.aptoArea) > 0);
    let evolutivo = null;
    if (!comps.length && ficha && ficha.anoConstrucao && !temLaudoDeUnidade) {
      // Calibra o FC no mercado REAL do bairro (mesma fonte do laudo), não na
      // âncora EBM: a EBM é o topo do mercado e inflava a estimativa ~2x.
      // Passa pelo cache do bairro (linha condominio='') — sem ele o scraping
      // devolvia mediana diferente a cada rodada (4.857 / 5.217 / 6.180) e a
      // estimativa do MESMO prédio balançava junto. É a mesma linha que o
      // calcularPreco usa, então os dois se aproveitam do trabalho um do outro.
      let mercadoRefM2 = null;
      try {
        const cacheBairro = await db.buscarPreco(cidade, bairro, 'apartamento', 'venda', '');
        if (cacheBairro && Number(cacheBairro.dias_desde) < 3 && Number(cacheBairro.preco_m2) > 0) {
          mercadoRefM2 = Number(cacheBairro.preco_m2);
        } else {
          const { buscarComparativos } = require('../data/portais');
          const mkt = await buscarComparativos({ tipo: 'apartamento', finalidade: 'venda', cidade, bairro });
          if (mkt && mkt.precoMedioM2 > 0) {
            mercadoRefM2 = mkt.precoMedioM2;
            await db.salvarPreco({
              cidade, bairro, tipo: 'apartamento', finalidade: 'venda', condominio: '',
              preco_m2: mercadoRefM2, faixa_min: mkt.precoMinimo || null, faixa_max: mkt.precoMaximo || null,
              amostras: (mkt.imoveis || []).length, confianca: mkt.confianca || 'media',
              fonte: mkt.fonte || 'portais', comparativos: mkt.imoveis || [],
            });
          }
        }
      } catch (e) { console.warn('[Predio] mercado ref:', e.message); }
      try {
        evolutivo = require('../data/depreciacao').estimarEvolutivo({
          cidade, bairro, area: Number(b.aptoArea) || null,
          anoConstrucao: ficha.anoConstrucao, padrao: ficha.padrao, conservacao,
          mercadoRefM2,
        });
      } catch (e) { console.warn('[Predio] evolutivo:', e.message); }
    }

    let texto = formatarBuscaPredio(ficha, {
      ...(unidades || {}), comparativos: comps,
      descartados: descartados.length, suspeitaFabricacao: fabricada,
    }, evolutivo);

    // Modo "Prédio + Apartamento": mostra o panorama das unidades (venda já veio
    // na ficha; aqui adiciona ALUGUEL) e, SÓ se a área for informada, o laudo da unidade.
    let apto = null;
    if (b.modoApto) {
      try {
        const unidadesAlug = await estimarPrecoPredio({ finalidade: 'aluguel', cidade, bairro, condominio });
        const brutosA = (unidadesAlug && !unidadesAlug.suspeitaFabricacao) ? (unidadesAlug.comparativos || []) : [];
        const { ok: compsA } = filtrarCompsSanos(brutosA, { tipo: 'apartamento', finalidade: 'aluguel', cidade, bairro });
        if (compsA.length) {
          texto += `\n🏠 *Unidades para ALUGUEL neste prédio (${compsA.length}):*\n`;
          compsA.slice(0, 8).forEach((c, i) => {
            texto += `  ${i + 1}. ${c.area || '?'}m² • R$ ${Number(c.preco || 0).toLocaleString('pt-BR')}/mês${c.precoM2 ? ` (R$ ${Number(c.precoM2).toLocaleString('pt-BR')}/m²·mês)` : ''}${c.quartos ? ` • ${c.quartos}q` : ''}\n`;
          });
        } else {
          texto += `\n_Nenhuma unidade para aluguel anunciada neste prédio agora._\n`;
        }
      } catch (e) { console.warn('[Predio] aluguel:', e.message); }

      const aptoArea = Number(b.aptoArea) || 0;
      if (aptoArea > 0) {
        const { calcularPreco } = require('../data/precificador');
        const finalidade = b.aptoFinalidade === 'aluguel' ? 'aluguel' : 'venda';
        // Idade e padrão saem do dossiê do prédio: sem eles o laudo usaria a
        // âncora do bairro (preço de prédio NOVO) para um prédio velho.
        const dadosApto = {
          tipo: 'apartamento', finalidade, cidade, bairro, condominio,
          metragem: aptoArea, quartos: b.aptoQuartos, vagas: b.aptoVagas, conservacao,
          idade: ficha && ficha.anoConstrucao ? new Date().getFullYear() - ficha.anoConstrucao : undefined,
          padrao: ficha && ficha.padrao ? ficha.padrao : undefined,
        };
        try {
          apto = await calcularPreco(dadosApto);
          if (apto && !apto.erro) {
            texto += `\n\n━━━━━━━━━━━━━━━━━━\n🏠 *LAUDO DA UNIDADE* (${finalidade === 'aluguel' ? 'aluguel' : 'venda'}, ${aptoArea}m² no ${condominio})\n\n` + gerarLaudo(dadosApto, apto);
            salvarLaudoImovel(dadosApto, apto);
          }
        } catch (e) { console.warn('[Predio] avaliação apto:', e.message); }
      } else {
        texto += comps.length
          ? `\n💡 _As metragens acima são de unidades realmente anunciadas neste prédio. Quer o laudo de uma específica? Informe a **área** (e a finalidade)._\n`
          : `\n💡 _Sem anúncio confirmado, não dá pra saber as metragens reais deste prédio. Se você souber a **área** da unidade, informe que eu faço o laudo pela referência do bairro — lembrando que ela ainda não desconta a idade do prédio._\n`;
      }
    }
    try {
      require('../data/database').salvarLaudo({
        kind: 'predio', titulo: condominio, tipo: 'predio', cidade, bairro,
        valor: valorRef || (evolutivo && evolutivo.valorTotal) || 0, dados: { condominio, bairro, cidade },
        resultado: { ficha, unidades: comps, evolutivo },
      });
    } catch (e) { console.warn('[Predio] salvar:', e.message); }
    return res.json({ type: 'predio', response: texto, ficha, unidades: comps, apto });
  } catch (err) {
    console.error('[Predio API] Erro:', err);
    return res.status(500).json({ error: '⚠️ Erro ao pesquisar o prédio. Tente novamente.' });
  }
});

/**
 * POST /api/fazenda — Avaliação de propriedade rural (chácara/sítio/fazenda).
 * body: { cidade, referencia, subtipo, area, unidade, acesso, agua, energia, benfeitorias, finalidade }
 */
router.post('/fazenda', async (req, res) => {
  const b = req.body || {};
  const recreio = b.modo === 'recreio';
  const area = recreio ? Number(b.areaM2 || b.area) : Number(b.area);
  if (!(area > 0)) return res.status(400).json({ error: recreio ? 'Informe a área da chácara em m².' : 'Informe a área da propriedade (alqueires ou hectares).' });
  try {
    const fz = require('../data/fazenda');
    const r = recreio ? await fz.avaliarChacara(b) : await fz.avaliarFazenda(b);
    if (r.erro) return res.status(422).json({ error: r.erro });
    const resposta = recreio ? fz.formatarChacara(r) : fz.formatarFazenda(r);
    try {
      const titulo = recreio ? `Chácara ${Number(r.areaM2).toLocaleString('pt-BR')} m²` : `${(r.subtipo || 'rural')} ${r.areaAlq} alq`;
      require('../data/database').salvarLaudo({
        kind: 'fazenda', titulo, tipo: 'rural',
        finalidade: (r.dados && r.dados.finalidade) || 'venda', cidade: r.cidade, bairro: r.referencia,
        valor: r.total, dados: r.dados,
        resultado: { view: r, texto: resposta, modo: recreio ? 'recreio' : 'produtiva' },
      });
    } catch (e) { console.warn('[Fazenda] salvar:', e.message); }
    return res.json({ type: 'fazenda', response: resposta, resultado: r });
  } catch (err) {
    console.error('[Fazenda API] Erro:', err);
    return res.status(500).json({ error: '⚠️ Erro ao avaliar a propriedade. Tente novamente.', debug: err.message });
  }
});

/**
 * POST /api/decisao — Comparador: manter alugado × vender e investir em títulos.
 */
router.post('/decisao', async (req, res) => {
  const b = req.body || {};
  if (!(Number(b.valorImovel) > 0)) return res.status(400).json({ error: 'Informe o valor de mercado do imóvel.' });
  try {
    const { analisarDecisao, formatarDecisao } = require('../data/decisao');
    const r = await analisarDecisao(b);
    if (r.erro) return res.status(422).json({ error: r.erro });
    return res.json({ type: 'decisao', response: formatarDecisao(r), resultado: r });
  } catch (err) {
    console.error('[Decisao API] Erro:', err);
    return res.status(500).json({ error: '⚠️ Erro ao montar a comparação. Tente novamente.', debug: err.message });
  }
});

/** POST /api/relatorio-decisao — PDF do comparador alugar × vender. */
router.post('/relatorio-decisao', async (req, res) => {
  const { resultado, solicitante } = req.body || {};
  if (!resultado || !resultado.cenarioA) return res.status(400).json({ error: 'Faça a comparação primeiro.' });
  try {
    const { gerarDecisaoPdf } = require('../data/relatorioPdf');
    const pdf = await gerarDecisaoPdf(resultado, { solicitante });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'attachment; filename="alugar-ou-vender.pdf"');
    res.send(pdf);
  } catch (err) {
    console.error('[RelatDecisao API] Erro:', err);
    res.status(500).json({ error: '⚠️ Erro ao gerar o PDF. Tente novamente.' });
  }
});

/**
 * POST /api/avaliar-empresa — Calculadora de avaliação de empresa / passagem de ponto.
 */
router.post('/avaliar-empresa', async (req, res) => {
  const b = req.body || {};
  if (!b.faturamentoMensal || Number(b.faturamentoMensal) <= 0) {
    return res.status(400).json({ error: 'Informe ao menos o faturamento mensal.' });
  }
  try {
    const { avaliarEmpresa, formatarEmpresa } = require('../data/valuationEmpresa');
    const resultado = await avaliarEmpresa(b);
    if (resultado.erro) return res.status(422).json({ error: resultado.erro });
    try {
      require('../data/database').salvarLaudo({
        kind: 'empresa', titulo: resultado.ramo, tipo: 'empresa',
        cidade: resultado.cidade, bairro: resultado.bairro, valor: resultado.valorSugerido,
        dados: { ramo: resultado.ramo, bairro: resultado.bairro }, resultado,
      });
    } catch {}
    return res.json({ type: 'empresa', response: formatarEmpresa(resultado), resultado });
  } catch (err) {
    console.error('[Empresa API] Erro:', err);
    return res.status(500).json({ error: '⚠️ Erro ao avaliar a empresa. Tente novamente.' });
  }
});

/** POST /api/relatorio-empresa — PDF da avaliação de empresa. */
router.post('/relatorio-empresa', async (req, res) => {
  const { resultado, solicitante } = req.body || {};
  if (!resultado) return res.status(400).json({ error: 'Faça uma avaliação de empresa primeiro.' });
  try {
    const { gerarEmpresaPdf } = require('../data/relatorioPdf');
    const pdf = await gerarEmpresaPdf(resultado, { solicitante });
    const slug = String(resultado.ramo || 'empresa').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-');
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="avaliacao-empresa-${slug}.pdf"`);
    res.send(pdf);
  } catch (err) {
    console.error('[RelatEmpresa API] Erro:', err);
    res.status(500).json({ error: '⚠️ Erro ao gerar o PDF. Tente novamente.' });
  }
});

/**
 * POST /api/repasse — transforma a avaliação em repasse: desconto sugerido,
 * preço de repasse, economia, tempo acelerado e estratégia de venda.
 * Body: { dados, resultado, desconto? }
 */
router.post('/repasse', async (req, res) => {
  const { dados, resultado, desconto } = req.body || {};
  if (!resultado || !resultado.precoRecomendado) return res.status(400).json({ error: 'Faça uma avaliação primeiro.' });
  try {
    const { calcularRepasse, descontoSugerido, estrategiaRepasse } = require('../data/repasse');
    const sugerido = descontoSugerido(resultado.indiceLiquidez);
    const r = calcularRepasse(resultado, desconto != null ? desconto : sugerido);
    const estrategia = await estrategiaRepasse(dados || {}, r);
    return res.json({ ...r, descontoSugerido: sugerido, estrategia });
  } catch (err) {
    console.error('[Repasse API] Erro:', err);
    return res.status(500).json({ error: '⚠️ Erro ao calcular o repasse. Tente novamente.' });
  }
});

/** POST /api/relatorio-repasse — PDF do laudo de repasse. */
router.post('/relatorio-repasse', async (req, res) => {
  const { dados, resultado, desconto, estrategia, solicitante } = req.body || {};
  if (!resultado || !resultado.precoRecomendado) return res.status(400).json({ error: 'Faça uma avaliação primeiro.' });
  try {
    const { gerarRepassePdf } = require('../data/relatorioPdf');
    const pdf = await gerarRepassePdf(dados || {}, resultado, { desconto, estrategia, solicitante });
    const slug = String(dados?.bairro || 'imovel').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-');
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="repasse-${slug}.pdf"`);
    res.send(pdf);
  } catch (err) {
    console.error('[RelatRepasse API] Erro:', err);
    res.status(500).json({ error: '⚠️ Erro ao gerar o PDF. Tente novamente.' });
  }
});

/**
 * GET /api/fipe?tipo=&finalidade= — "FIPE de Anápolis": R$/m² por bairro.
 */
router.get('/fipe', (req, res) => {
  try {
    const { tabelaFipe } = require('../data/baseAnapolis');
    const tipo = String(req.query.tipo || 'apartamento').toLowerCase();
    const finalidade = String(req.query.finalidade || 'venda').toLowerCase();
    res.json({ tipo, finalidade, tabela: tabelaFipe(tipo, finalidade) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

/**
 * POST /api/terreno — Estudo de viabilidade de terreno/lote (potencial construtivo).
 */
/**
 * POST /api/terreno/ler — a IA descreve fotos do lote e capturas do "Medir área"
 * do Google. Não avalia: devolve a leitura para o usuário conferir na tela.
 * Corpo: { fotos: [dataURL] }
 */
router.post('/terreno/ler', async (req, res) => {
  const fotos = Array.isArray((req.body || {}).fotos) ? req.body.fotos : [];
  if (!fotos.length) return res.status(400).json({ error: 'Envie ao menos uma foto ou captura do Google.' });
  try {
    const { lerFotosTerreno } = require('../data/terreno');
    const leitura = await lerFotosTerreno(fotos);
    return res.json({ type: 'terreno-leitura', leitura });
  } catch (err) {
    console.error('[Terreno API] Erro na leitura:', err);
    return res.status(500).json({ error: `⚠️ Não consegui ler as imagens: ${err.message}` });
  }
});

router.post('/terreno', async (req, res) => {
  const b = req.body || {};
  if (!b.bairro || !(Number(b.area) > 0)) {
    return res.status(400).json({ error: 'Informe o bairro e a área do terreno (m²).' });
  }
  try {
    const { analisarTerreno, formatarTerreno } = require('../data/terreno');
    const resultado = await analisarTerreno(b);
    if (resultado.erro) return res.status(422).json({ error: resultado.erro });
    try {
      require('../data/database').salvarLaudo({
        kind: 'terreno', titulo: `Terreno ${resultado.area}m²`, tipo: 'terreno',
        finalidade: 'venda', cidade: resultado.cidade, bairro: resultado.bairro,
        endereco: resultado.endereco, valor: resultado.valorTerreno,
        dados: { bairro: resultado.bairro, area: resultado.area, zona: resultado.zonaKey },
        resultado,
      });
    } catch (e) { console.warn('[Terreno] salvar:', e.message); }
    return res.json({ type: 'terreno', response: formatarTerreno(resultado), resultado });
  } catch (err) {
    console.error('[Terreno API] Erro:', err);
    return res.status(500).json({ error: '⚠️ Erro ao analisar o terreno. Tente novamente.' });
  }
});

/**
 * POST /api/matricula/ler — a IA transcreve a certidão e descreve as fotos.
 * NÃO avalia nada: devolve o que leu para o usuário conferir/corrigir na tela.
 * Corpo: { matricula: [dataURL], fotos: [dataURL] }
 */
router.post('/matricula/ler', async (req, res) => {
  const b = req.body || {};
  const paginas = Array.isArray(b.matricula) ? b.matricula : [];
  const fotos = Array.isArray(b.fotos) ? b.fotos : [];
  if (!paginas.length) return res.status(400).json({ error: 'Envie a certidão da matrícula (PDF ou foto).' });
  try {
    const { lerMatricula, lerFotos } = require('../data/matricula');
    const [m, f] = await Promise.all([
      lerMatricula(paginas),
      fotos.length ? lerFotos(fotos).catch((e) => { console.warn('[Matrícula] fotos:', e.message); return null; }) : Promise.resolve(null)
    ]);
    return res.json({ type: 'matricula-leitura', matricula: m, fotos: f });
  } catch (err) {
    console.error('[Matrícula API] Erro na leitura:', err);
    return res.status(500).json({ error: `⚠️ Não consegui ler o documento: ${err.message}` });
  }
});

/**
 * POST /api/matricula/avaliar — parecer de valor por amostragem.
 * Recebe a leitura JÁ CONFERIDA pelo usuário + as premissas que ele aceitou.
 */
router.post('/matricula/avaliar', async (req, res) => {
  const b = req.body || {};
  const m = b.matricula || {};
  const fotos = b.fotos || null;
  const p = b.premissas || {};
  if (!(Number(p.areaTerreno) > 0) && !(Number(p.areaConstruida) > 0)) {
    return res.status(400).json({ error: 'Informe a área do terreno e/ou a área construída.' });
  }
  try {
    const { pesquisarMercado, metricasBens, avaliar, diligencias, formatar, alertasRegistrais } = require('../data/matricula');
    // Os alertas são regra de código sobre o documento CONFERIDO: recalcular
    // aqui, e não confiar no que veio da leitura (que pode ser de antes de
    // uma correção na tela — ou de antes de um deploy).
    m.alertas = alertasRegistrais(m);

    let mercado = { n: 0, casas: [], lotes: [], grau: 'Sem amostra' };
    if (p.pesquisarMercado !== false && p.bairro) {
      try {
        mercado = await pesquisarMercado({
          cidade: p.cidade || 'Anápolis', bairro: p.bairro,
          tipo: p.tipoImovel || 'casa', metragem: Number(p.areaConstruida) || null,
          quartos: p.quartos || null
        });
      } catch (e) { console.warn('[Matrícula] pesquisa de mercado falhou:', e.message); }
    }

    const resultado = avaliar({ ...p, mercado });
    if (resultado.erro) return res.status(422).json({ error: resultado.erro });
    resultado.matricula = m;
    resultado.leituraFotos = fotos;
    resultado.diligencias = diligencias(m, resultado);
    // métricas padrão dos laudos da Bens (rentabilidade, financiamento, FIPE,
    // entorno, tendência) — best-effort, o parecer sai mesmo se falharem
    try {
      resultado.metricas = await metricasBens({
        cidade: resultado.cidade, bairro: resultado.bairro, tipo: p.tipoImovel || 'casa',
        metragem: resultado.areaConstruida, valor: resultado.valor,
        precoM2: resultado.valorM2Resultante || resultado.vendaM2
      });
    } catch (e) { console.warn('[Matrícula] métricas:', e.message); }
    resultado.solicitante = p.solicitante || '';
    resultado.assina = p.assina || p.advogado || '';
    resultado.registro = p.registro || p.oab || '';

    try {
      require('../data/database').salvarLaudo({
        kind: 'matricula',
        titulo: `Matrícula ${m.numero || 's/nº'} — ${resultado.bairro || resultado.cidade}`,
        tipo: p.tipoImovel || 'casa', finalidade: 'venda',
        cidade: resultado.cidade, bairro: resultado.bairro,
        endereco: (m.imovel || {}).endereco || null, valor: resultado.valor,
        dados: { numero: m.numero, areaTerreno: resultado.areaTerreno, areaConstruida: resultado.areaConstruida },
        resultado: require('../data/matriculaPreco').semPessoais(resultado),   // CPF e CNPJ não ficam no Histórico
      });
    } catch (e) { console.warn('[Matrícula] salvar:', e.message); }

    return res.json({ type: 'matricula', response: formatar(m, fotos, resultado), resultado });
  } catch (err) {
    console.error('[Matrícula API] Erro na avaliação:', err);
    return res.status(500).json({ error: '⚠️ Erro ao gerar o parecer. Tente novamente.' });
  }
});

/**
 * POST /api/relatorio-matricula — PDF do parecer (formato do modelo, 16 seções).
 */
router.post('/relatorio-matricula', async (req, res) => {
  const { resultado, solicitante, assina, registro, imagens } = req.body || {};
  if (!resultado) return res.status(400).json({ error: 'Gere o parecer primeiro.' });
  try {
    const { gerarMatriculaPdf } = require('../data/relatorioPdf');
    const pdf = await gerarMatriculaPdf(resultado, {
      solicitante, assina: assina || resultado.assina, registro: registro || resultado.registro,
      imagens: imagens || null
    });
    const slug = String((resultado.matricula || {}).numero || 'imovel').replace(/[^0-9a-zA-Z]+/g, '-');
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="parecer-matricula-${slug}.pdf"`);
    res.send(pdf);
  } catch (err) {
    console.error('[RelatMatricula API] Erro:', err);
    res.status(500).json({ error: '⚠️ Erro ao gerar o PDF. Tente novamente.' });
  }
});

/**
 * POST /api/bts — Estudo de viabilidade BTS (Build to Suit): investimento × aluguel
 * de mercado (cap rate) + melhor uso do ponto + empresas em expansão.
 */
router.post('/bts', async (req, res) => {
  const b = req.body || {};
  if (!b.bairro || !(Number(b.area) > 0)) {
    return res.status(400).json({ error: 'Informe o bairro e a área do terreno (m²).' });
  }
  try {
    const { analisarBTS, formatarBTS } = require('../data/bts');
    const resultado = await analisarBTS(b);
    if (resultado.erro) return res.status(422).json({ error: resultado.erro });
    try {
      require('../data/database').salvarLaudo({
        kind: 'bts', titulo: `BTS ${resultado.area}m²`, tipo: 'terreno',
        finalidade: 'aluguel', cidade: resultado.cidade, bairro: resultado.bairro,
        endereco: resultado.endereco, valor: resultado.investimento,
        dados: { bairro: resultado.bairro, area: resultado.area, zona: resultado.zonaKey },
        resultado,
      });
    } catch (e) { console.warn('[BTS] salvar:', e.message); }
    return res.json({ type: 'bts', response: formatarBTS(resultado), resultado });
  } catch (err) {
    console.error('[BTS API] Erro:', err);
    return res.status(500).json({ error: '⚠️ Erro ao montar o estudo BTS. Tente novamente.', debug: err.message });
  }
});

/**
 * POST /api/radar — Radar de Expansão: busca reversa de empresas em expansão que
 * poderiam querer um imóvel na região (inquilino/comprador BTS). body: { regiao, ramo }
 */
router.post('/radar', async (req, res) => {
  const b = req.body || {};
  try {
    const { radarExpansao, formatarRadar } = require('../data/bts');
    const resultado = await radarExpansao(b.regiao, b.ramo, b.porte);
    if (resultado.erro) return res.status(422).json({ error: resultado.erro });
    return res.json({ type: 'radar', response: formatarRadar(resultado), resultado });
  } catch (err) {
    console.error('[Radar API] Erro:', err);
    return res.status(500).json({ error: '⚠️ Erro ao rodar o radar. Tente novamente.', debug: err.message });
  }
});

/**
 * POST /api/filiais — Camada CNPJ: confirma na Receita as filiais de uma rede na
 * região (sinal duro de expansão). body: { empresa, regiao }
 */
router.post('/filiais', async (req, res) => {
  const b = req.body || {};
  if (!String(b.empresa || '').trim()) return res.status(400).json({ error: 'Informe o nome da rede/empresa.' });
  try {
    const { confirmarFiliais, formatarFiliais } = require('../data/bts');
    const resultado = await confirmarFiliais(b.empresa, b.regiao);
    if (resultado.erro) return res.status(422).json({ error: resultado.erro });
    return res.json({ type: 'filiais', response: formatarFiliais(resultado), resultado });
  } catch (err) {
    console.error('[Filiais API] Erro:', err);
    return res.status(500).json({ error: '⚠️ Erro ao confirmar filiais na Receita. Tente novamente.', debug: err.message });
  }
});

/**
 * POST /api/captacao — Captação de área: busca imóveis à venda que batem com o
 * spec do inquilino-alvo. body: { cidade, bairro, tipo, areaMin, areaMax }
 */
router.post('/captacao', async (req, res) => {
  const b = req.body || {};
  try {
    const { captarArea, formatarCaptacao } = require('../data/bts');
    const resultado = await captarArea(b);
    if (resultado.erro) return res.status(422).json({ error: resultado.erro });
    return res.json({ type: 'captacao', response: formatarCaptacao(resultado), resultado });
  } catch (err) {
    console.error('[Captacao API] Erro:', err);
    return res.status(500).json({ error: '⚠️ Erro ao buscar áreas. Tente novamente.', debug: err.message });
  }
});

/** POST /api/relatorio-fazenda — PDF do laudo rural (fazenda produtiva ou chácara). */
router.post('/relatorio-fazenda', async (req, res) => {
  const { resultado, solicitante } = req.body || {};
  if (!resultado || !(resultado.total > 0)) return res.status(400).json({ error: 'Faça uma avaliação rural primeiro.' });
  try {
    const { gerarFazendaPdf } = require('../data/relatorioPdf');
    const pdf = await gerarFazendaPdf(resultado, { solicitante });
    res.setHeader('Content-Type', 'application/pdf');
    const nome = (resultado.modo === 'recreio' ? 'chacara' : 'fazenda') + '-' + (resultado.cidade || 'go').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-');
    res.setHeader('Content-Disposition', `attachment; filename="laudo-${nome}.pdf"`);
    res.send(pdf);
  } catch (err) {
    console.error('[RelatFazenda API] Erro:', err);
    res.status(500).json({ error: '⚠️ Erro ao gerar o PDF. Tente novamente.' });
  }
});

/** POST /api/relatorio-radar — PDF da lista de alvos do Radar de Expansão. */
router.post('/relatorio-radar', async (req, res) => {
  const { resultado } = req.body || {};
  if (!resultado || !Array.isArray(resultado.empresas)) return res.status(400).json({ error: 'Rode o Radar primeiro.' });
  try {
    const { gerarRadarPdf } = require('../data/relatorioPdf');
    const { buscarContato } = require('../data/bts');
    // Enriquece cada empresa com CONTATO real (site/telefone/email + CNPJ Receita)
    // na hora de gerar o PDF, em lotes p/ não estourar rate limit.
    const emp = resultado.empresas;
    const LOTE = 5;
    for (let i = 0; i < emp.length; i += LOTE) {
      const bloco = emp.slice(i, i + LOTE);
      const contatos = await Promise.all(bloco.map(e => buscarContato(e.nome).catch(() => null)));
      bloco.forEach((e, k) => {
        const c = contatos[k]; if (!c || c.erro) return;
        e.site = e.site || c.site;
        e.telefone = e.telefone || c.telefone || c.cnpjTel;
        e.email = e.email || c.emailExpansao || c.emailGeral || c.cnpjEmail;
        e.canalExpansao = c.canalExpansao || null;
        e.cnpjMatriz = c.cnpjMatriz || null;
        e.cnpjEmail = c.cnpjEmail || null;
      });
    }
    const pdf = await gerarRadarPdf(resultado);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="alvos-expansao-${(resultado.regiao || 'regiao').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-')}.pdf"`);
    res.send(pdf);
  } catch (err) {
    console.error('[RelatRadar API] Erro:', err);
    res.status(500).json({ error: '⚠️ Erro ao gerar o PDF. Tente novamente.' });
  }
});

/**
 * POST /api/contato — Como chegar na rede: canal de expansão/imóveis + email e
 * telefone do CNPJ (Receita). body: { empresa }
 */
router.post('/contato', async (req, res) => {
  const b = req.body || {};
  if (!String(b.empresa || '').trim()) return res.status(400).json({ error: 'Informe o nome da rede/empresa.' });
  try {
    const { buscarContato, formatarContato } = require('../data/bts');
    const resultado = await buscarContato(b.empresa);
    if (resultado.erro) return res.status(422).json({ error: resultado.erro });
    return res.json({ type: 'contato', response: formatarContato(resultado), resultado });
  } catch (err) {
    console.error('[Contato API] Erro:', err);
    return res.status(500).json({ error: '⚠️ Erro ao buscar contato. Tente novamente.', debug: err.message });
  }
});

/**
 * POST /api/email-prospeccao — Gera e-mail/WhatsApp de prospecção PERSONALIZADO
 * (rede-alvo + dados do imóvel específico). body: { empresa, cidade, bairro, area, tipo, endereco, detalhes, sinal, formato }
 */
router.post('/email-prospeccao', async (req, res) => {
  const b = req.body || {};
  if (!String(b.empresa || '').trim()) return res.status(400).json({ error: 'Informe a rede/empresa-alvo.' });
  try {
    const { gerarEmailProspeccao, formatarEmailProspeccao } = require('../data/bts');
    const resultado = await gerarEmailProspeccao(b);
    if (resultado.erro) return res.status(422).json({ error: resultado.erro });
    return res.json({ type: 'email-prospeccao', response: formatarEmailProspeccao(resultado), resultado });
  } catch (err) {
    console.error('[EmailProsp API] Erro:', err);
    return res.status(500).json({ error: '⚠️ Erro ao gerar o e-mail. Tente novamente.', debug: err.message });
  }
});

/** POST /api/relatorio-bts — PDF do estudo de viabilidade BTS. */
router.post('/relatorio-bts', async (req, res) => {
  const { resultado, solicitante } = req.body || {};
  if (!resultado) return res.status(400).json({ error: 'Faça um estudo BTS primeiro.' });
  try {
    const { gerarBtsPdf } = require('../data/relatorioPdf');
    const pdf = await gerarBtsPdf(resultado, { solicitante });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="estudo-bts-${(resultado.bairro || 'anapolis').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-')}.pdf"`);
    res.send(pdf);
  } catch (err) {
    console.error('[RelatBTS API] Erro:', err);
    res.status(500).json({ error: '⚠️ Erro ao gerar o PDF. Tente novamente.' });
  }
});

/** POST /api/relatorio-terreno — PDF do estudo de viabilidade do terreno. */
router.post('/relatorio-terreno', async (req, res) => {
  const { resultado, solicitante } = req.body || {};
  if (!resultado) return res.status(400).json({ error: 'Faça uma análise de terreno primeiro.' });
  try {
    const { gerarTerrenoPdf } = require('../data/relatorioPdf');
    const pdf = await gerarTerrenoPdf(resultado, { solicitante });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="estudo-terreno-${(resultado.bairro || 'anapolis').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-')}.pdf"`);
    res.send(pdf);
  } catch (err) {
    console.error('[RelatTerreno API] Erro:', err);
    res.status(500).json({ error: '⚠️ Erro ao gerar o PDF. Tente novamente.' });
  }
});

/**
 * GET /api/uso — status de consumo das APIs (para monitorar custos).
 */
router.get('/uso', async (req, res) => {
  const axios = require('axios');
  const out = { scraping: null, google: null, alertas: [] };

  // O proxy e o Zyte, pay-as-you-go: nao ha cota mensal para consultar. O
  // painel mostra apenas se o scraping esta ligado e por onde ele sai.
  const ligado = /^(1|true|sim)$/i.test(String(process.env.SCRAPING_ATIVO || ''));
  out.scraping = {
    ligado,
    proxy: process.env.ZYTE_API_KEY ? 'Zyte (geolocation BR)' : 'nenhum configurado',
    nota: ligado
      ? 'Cobrado por uso no Zyte. O resultado fica em cache no Postgres para o mesmo bairro não pagar duas vezes.'
      : 'Desligado: o motor usa a Perplexity, que já traz anúncio real com fonte citada.',
  };
  if (ligado && !process.env.ZYTE_API_KEY) out.alertas.push('SCRAPING_ATIVO=1 mas não há ZYTE_API_KEY — o scraping vai sair sem proxy e o Cloudflare bloqueia.');
  // Conta do proxy recusada na última tentativa (suspensa ou chave inválida):
  // o painel mostra o motivo em vez de deixar o laudo piorar em silêncio.
  try {
    const sit = require('../data/portais').situacaoProxy();
    out.scraping.situacao = sit.ok ? 'ok' : sit.motivo;
    if (ligado && !sit.ok) out.alertas.push(`Portais fora do ar: ${sit.motivo}.`);
  } catch {}
  try {
    const usados = await require('../data/database').obterUso('google_places');
    // ⚠️ O credito de US$200/mes do Maps Platform ACABOU (Google encerrou em
    // mar/2025 e trocou por cota gratuita por SKU). O painel dizia "3% da cota
    // mensal" com base nesses US$200 que nao existem mais — falsa seguranca
    // exatamente onde o custo mora: a fatura de ago/2026 foi R$ 1.411.
    //
    // Nao da para afirmar a cota atual sem ler o console, entao o painel para
    // de prometer cota e passa a mostrar o que ele SABE: quantas chamadas ESTE
    // app fez e o custo estimado delas.
    //
    // Conferido na tabela oficial em dez/2026: o SKU que este app usa
    // ("Places - Nearby Search", legado) tem 5.000 chamadas grátis por mês e
    // custa US$ 32 por mil depois disso. A franquia é da CONTA DE FATURAMENTO
    // inteira, então outro projeto na mesma conta divide os 5.000 — por isso
    // a estimativa abaixo vale "se este app for o único a usar o mapa".
    const FRANQUIA_MES = 5000;
    const USD_POR_BUSCA = 0.032;   // Nearby Search (legado), ordem de grandeza
    const USD_BRL = 5.4;
    const custoEstimadoBRL = Math.round(Math.max(0, usados - FRANQUIA_MES) * USD_POR_BUSCA * USD_BRL * 100) / 100;
    const hoje = await require('../data/database').obterUsoDia('google_places');
    const { TETO_DIA: tetoDia, TETO_MES: tetoMes, ligado } = require('../data/google');
    if (ligado()) out.google = {
      usados, hoje, tetoDia, tetoMes,
      franquiaMes: FRANQUIA_MES,
      custoEstimadoBRL,
      pctDia: Math.round((hoje / tetoDia) * 100),
      nota: 'Chamadas feitas por ESTE app, com trava própria. As primeiras 5.000 buscas do mês são gratuitas (franquia por conta de faturamento, dividida com outros projetos que usem o mapa); depois, US$ 32 por mil. Confira a fatura real no console do Google Cloud.',
    };
    if (hoje >= tetoDia) out.alertas.push(`🛑 Teto DIÁRIO do Google atingido (${hoje}/${tetoDia}) — o app parou de consultar o mapa hoje.`);
    else if (hoje >= tetoDia * 0.8) out.alertas.push(`Google: ${hoje}/${tetoDia} buscas hoje (${Math.round(hoje / tetoDia * 100)}% do teto diário).`);
    if (usados >= FRANQUIA_MES * 0.6) out.alertas.push(`Google Maps: este app já usou ${usados} das ${FRANQUIA_MES} buscas gratuitas do mês${custoEstimadoBRL ? ` (~R$ ${custoEstimadoBRL} acima da franquia)` : ''}. Confira a fatura no console.`);
  } catch (e) { out.google = { erro: e.message }; }
  res.json(out);
});

/**
 * POST /api/relatorio
 * Gera o PDF do Parecer de Avaliação Mercadológica (PTAM por amostragem).
 * Body: { dados, resultado, versao: 'tecnica'|'cliente', solicitante }
 */
router.post('/relatorio', async (req, res) => {
  const { dados, resultado, versao, solicitante, fotos } = req.body || {};
  if (!dados || !resultado) return res.status(400).json({ error: 'Faça uma avaliação primeiro.' });
  try {
    const { gerarRelatorioPdf } = require('../data/relatorioPdf');
    const pdf = await gerarRelatorioPdf(dados, resultado, { versao, solicitante, fotos: Array.isArray(fotos) ? fotos : null });
    const slug = String(dados.bairro || 'imovel').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-');
    const nome = `parecer-${slug}-${versao === 'cliente' ? 'cliente' : 'tecnico'}.pdf`;
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${nome}"`);
    res.send(pdf);
  } catch (err) {
    console.error('[Relatorio API] Erro:', err);
    res.status(500).json({ error: '⚠️ Erro ao gerar o PDF. Tente novamente.' });
  }
});

/**
 * POST /api/relatorio-comercial — PDF do Estudo de Viabilidade Comercial.
 * Body: { analise (de /api/ponto-comercial), solicitante }
 */
router.post('/relatorio-comercial', async (req, res) => {
  const { analise, solicitante } = req.body || {};
  if (!analise) return res.status(400).json({ error: 'Faça uma análise de ponto comercial primeiro.' });
  try {
    const { gerarDossiePdf } = require('../data/relatorioPdf');
    const pdf = await gerarDossiePdf(analise, { solicitante });
    const slug = String(analise.ramo || 'ponto').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-');
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="viabilidade-${slug}.pdf"`);
    res.send(pdf);
  } catch (err) {
    console.error('[RelatComercial API] Erro:', err);
    res.status(500).json({ error: '⚠️ Erro ao gerar o PDF. Tente novamente.' });
  }
});

/**
 * GET /api/laudos — lista o histórico de avaliações (recentes primeiro).
 * GET /api/laudos/:id — abre uma avaliação, re-gerando o laudo com as normas atuais.
 */
router.get('/laudos', async (req, res) => {
  try { res.json(await require('../data/database').listarLaudos(60)); }
  catch (err) { res.status(500).json({ error: err.message }); }
});
// DELETE /api/laudos — limpa o histórico (tudo, ou só uma pasta via ?kind=)
router.delete('/laudos', async (req, res) => {
  try {
    const kind = req.query.kind ? String(req.query.kind) : null;
    const n = await require('../data/database').limparLaudos(kind);
    res.json({ ok: true, removidos: n, kind });
  } catch (err) { res.status(500).json({ error: err.message }); }
});
// DELETE /api/laudos/:id — apaga um item do histórico
router.delete('/laudos/:id', async (req, res) => {
  try {
    const n = await require('../data/database').apagarLaudo(req.params.id);
    res.json({ ok: true, removidos: n });
  } catch (err) { res.status(500).json({ error: err.message }); }
});
router.get('/laudos/:id', async (req, res) => {
  try {
    const l = await require('../data/database').buscarLaudo(req.params.id);
    if (!l) return res.status(404).json({ error: 'Avaliação não encontrada.' });
    // Pareceres antigos de matrícula foram guardados com CPF: ele não sai daqui.
    if (l.kind === 'matricula') l.resultado = require('../data/matriculaPreco').semPessoais(l.resultado);
    // Re-gera o relatório com o motor ATUAL (normas/fontes mais recentes), por tipo
    let response;
    if (l.kind === 'comercial') response = require('../data/pontoComercial').formatarRelatorioComercial(l.resultado);
    else if (l.kind === 'empresa') response = require('../data/valuationEmpresa').formatarEmpresa(l.resultado);
    else if (l.kind === 'terreno') response = require('../data/terreno').formatarTerreno(l.resultado);
    else if (l.kind === 'bts') response = require('../data/bts').formatarBTS(l.resultado);
    else if (l.kind === 'predio') response = require('../data/fichaPredio').formatarBuscaPredio((l.resultado || {}).ficha, { comparativos: (l.resultado || {}).unidades || [] }, (l.resultado || {}).evolutivo);
    else if (l.kind === 'fazenda') {
      const view = l.resultado && l.resultado.view;
      const fz = require('../data/fazenda');
      response = view ? (view.modo === 'recreio' ? fz.formatarChacara(view) : fz.formatarFazenda(view)) : ((l.resultado || {}).texto || 'Laudo indisponível.');
    }
    else if (l.kind === 'matricula') {
      const r = l.resultado || {};
      response = require('../data/matricula').formatar(r.matricula || {}, r.leituraFotos || null, r);
    }
    else if (l.kind === 'amostragem') response = '';   // a tela remonta a partir de dados
    else response = gerarLaudo(l.dados, l.resultado);
    res.json({ id: l.id, criado_em: l.criado_em, kind: l.kind, dados: l.dados, resultado: l.resultado, response });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

/** Salva uma avaliação de imóvel no histórico (best-effort, todos os fluxos). */
function salvarLaudoImovel(dados, resultado) {
  try {
    require('../data/database').salvarLaudo({
      kind: 'imovel',
      tipo: dados.tipo, finalidade: dados.finalidade, cidade: dados.cidade,
      bairro: dados.bairro, endereco: dados.endereco, condominio: dados.condominio,
      valor: resultado.precoRecomendado, dados, resultado,
    });
  } catch (e) { console.warn('[salvarLaudo] erro:', e.message); }
}

function gerarLaudo(dados, resultado) {
  const { tipo, finalidade, cidade, bairro, endereco, metragem, quartos, vagas } = dados;
  const {
    precoMinimo, precoRecomendado, precoMaximo, geoInfo, perfilGuru,
    precoM2Mercado, precoM2Imovel,
    comparativosEncontrados, tempoEstimadoDias,
    indiceLiquidez, ajustesAplicados,
    fontesConsultadas, analiseIA
  } = resultado;

  const tipoLabel = tipo.charAt(0).toUpperCase() + tipo.slice(1);
  const finalidadeLabel = finalidade === 'aluguel' ? 'Aluguel' : 'Venda';

  let laudo = `📊 *LAUDO DE PRECIFICAÇÃO*\n`;
  laudo += `━━━━━━━━━━━━━━━━━━━━━\n`;
  laudo += `🏠 ${tipoLabel} • ${finalidadeLabel}\n`;
  laudo += endereco ? `📍 ${endereco}, ${bairro} - ${cidade}/GO\n` : `📍 ${bairro}, ${cidade} - GO\n`;
  // Quarto e vaga sao opcionais. Concatenados sem checar, o laudo saia
  // "189m² • null quartos • null vaga(s)" — o cliente le isso como sistema
  // quebrado, no meio de um laudo que ele vai mostrar para o comprador.
  laudo += `📐 ` + [`${metragem}m²`,
    Number(quartos) > 0 ? `${quartos} quarto(s)` : null,
    Number(vagas) > 0 ? `${vagas} vaga(s)` : null,
  ].filter(Boolean).join(' • ') + `\n\n`;
  laudo += `💰 *Faixa de Preço Sugerida:*\n`;
  laudo += `• Mínimo: *${formatarReais(precoMinimo)}*\n`;
  laudo += `• Recomendado: *${formatarReais(precoRecomendado)}*\n`;
  laudo += `• Máximo: *${formatarReais(precoMaximo)}*\n\n`;

  // ─── O PRECO PEDIDO SE SUSTENTA? ─────────────────────────────────────────
  //
  // Quem pergunta "vale a pena comprar por R$ 1,6 milhao?" quer ESTA linha, e
  // ela nao existia no laudo urbano — a fazenda e o BTS ja traziam ("pedido do
  // vendedor: +X% vs. avaliacao") e o imovel de cidade, que e o caso comum,
  // nao. O comprador recebia a faixa e tinha que fazer a conta na cabeca.
  const pedido = Number(dados.valorPedido) || 0;
  if (pedido > 0 && precoRecomendado > 0) {
    const dif = Math.round((pedido / precoRecomendado - 1) * 100);
    const dentro = pedido >= precoMinimo && pedido <= precoMaximo;
    // Amostra curta alarga a faixa por incerteza — e o pedido "cabe" nela sem
    // caber no mercado. Com poucos anúncios, o confronto é contra os
    // concorrentes reais: se o pedido passa de TODOS eles, é o mais caro do
    // bairro, faixa alargada ou não.
    const comps = (analiseIA?.comparativos || []).filter((c) => Number(c.preco) > 0);
    const compsM2 = comps.map((c) => Number(c.precoM2) || (Number(c.area) > 0 ? Number(c.preco) / Number(c.area) : 0)).filter((v) => v > 0);
    const pedidoM2 = Number(metragem) > 0 ? pedido / Number(metragem) : 0;
    const maisCaroM2 = compsM2.length ? Math.max(...compsM2) : 0;
    const acimaDeTodos = comps.length > 0 && comps.length < 6 && pedidoM2 > 0 && maisCaroM2 > 0 && pedidoM2 > maisCaroM2 * 1.02;
    laudo += `🏷️ *Pedido do vendedor:* ${formatarReais(pedido)} `;
    laudo += `(${dif >= 0 ? '+' : ''}${dif}% vs. a avaliação)\n`;
    if (dentro && acimaDeTodos) {
      const lista = comps.slice(0, 4).map((c) => `${c.area ? Math.round(c.area) + ' m² por ' : ''}${formatarReais(c.preco)}`).join(', ');
      laudo += `🟡 *Cabe na faixa técnica, mas está ACIMA de todos os ${comps.length} anúncios comparáveis* (${lista}). `;
      laudo += `A faixa foi alargada por amostra pequena — na prática, quem pesquisa o bairro vê ${comps.length === 1 ? 'um concorrente' : 'concorrentes'} mais barato${comps.length === 1 ? '' : 's'}: a ${formatarReais(Math.round(pedidoM2))}/m² este seria o mais caro do bairro (o mais caro anunciado está a ${formatarReais(Math.round(maisCaroM2))}/m²).\n\n`;
    } else if (dentro) {
      laudo += `✅ *Está DENTRO da faixa de mercado* — o preço se sustenta.\n\n`;
    } else if (pedido > precoMaximo) {
      const acima = formatarReais(pedido - precoMaximo);
      laudo += `🔴 *Está ACIMA do teto da faixa* — ${acima} acima do máximo que a amostra sustenta. `;
      laudo += /terreno|lote/i.test(String(dados.tipo || ''))
        ? `Só compensa se houver algo que a amostra não vê (esquina, frente maior, zoneamento comercial, documentação pronta). Peça o porquê por escrito.\n\n`
        : `Só compensa se houver algo que a amostra não vê (reforma recente, andar/vista, vaga extra). Peça o porquê por escrito.\n\n`;
    } else {
      const abaixo = formatarReais(precoMinimo - pedido);
      laudo += `🟢 *Está ABAIXO do piso da faixa* — ${abaixo} abaixo do mínimo. `;
      laudo += `Preço abaixo do mercado costuma ter motivo: confira matrícula (ônus, penhora), estado de conservação e dívida de condomínio antes de comemorar.\n\n`;
    }
  }

  laudo += `📊 *Preço por m²:*\n`;
  laudo += `• Referência de mercado: ${formatarReais(precoM2Mercado)}/m²\n`;
  laudo += `• Este imóvel (ajustado): ${formatarReais(precoM2Imovel)}/m²\n\n`;
  laudo += `⚡ *Liquidez:*\n`;
  laudo += `• ${indiceLiquidez}\n`;
  laudo += `• Tempo estimado: ${tempoEstimadoDias} dias\n\n`;

  if (analiseIA) {
    laudo += `🔎 *Comparativos de mercado:*\n`;
    if (analiseIA.comparativos && analiseIA.comparativos.length > 0) {
      analiseIA.comparativos.slice(0, 12).forEach((c, i) => {
        const extra = [c.quartos ? `${c.quartos}q` : '', c.vagas ? `${c.vagas} vaga(s)` : '', c.bairro && c.bairro !== bairro ? c.bairro : ''].filter(Boolean).join(' · ');
        laudo += `  ${i + 1}. ${c.area}m² • ${formatarReais(c.preco)} (${formatarReais(c.precoM2)}/m²)${extra ? ` • ${extra}` : ''}\n`;
        if (c.detalhe) laudo += `     ${c.detalhe}\n`;
        const rodape = [c.fonte ? `Fonte: ${c.fonte}` : ''].filter(Boolean).join(' · ');
        if (rodape) laudo += `     _${rodape}_\n`;
        if (c.url) laudo += `     🔗 ${c.url}\n`;
      });
      laudo += `\n📊 *Resultado da pesquisa:*\n`;
      laudo += `• Média: *${formatarReais(analiseIA.precoMedioM2)}/m²*\n`;
      laudo += `• Faixa: ${analiseIA.faixaM2}\n`;
      laudo += `• ${analiseIA.anunciosAnalisados} anúncios comparáveis\n`;
      laudo += `• Confiança: ${analiseIA.confianca}\n`;
      if (analiseIA.raciocinio) laudo += `• ${analiseIA.raciocinio}\n`;
      laudo += '\n';
    } else {
      laudo += `• ${analiseIA.raciocinio}\n`;
      laudo += `• Faixa: ${analiseIA.faixaM2}\n\n`;
    }
  }

  if (ajustesAplicados?.length > 0) {
    laudo += `🔧 *Ajustes aplicados:*\n`;
    ajustesAplicados.forEach(a => laudo += `• ${a}\n`);
    laudo += '\n';
  }

  // Este numero e o BRUTO coletado, e contradizia o do corpo do laudo:
// "12 anuncios comparaveis" logo acima de "Comparativos analisados: 25".
// Quem le fica com o 25 na cabeca. Agora os dois aparecem juntos, e o
// que sustenta o preco vem primeiro.
if (comparativosEncontrados > 0) {
  const usados = analiseIA?.anunciosAnalisados || (analiseIA?.comparativos || []).length;
  laudo += usados && comparativosEncontrados > usados
    ? `🔍 Base do cálculo: ${usados} anúncio(s) de perfil compatível, de ${comparativosEncontrados} coletados\n`
    : `🔍 Comparativos analisados: ${comparativosEncontrados} imóveis\n`;
}

  const R = resultado.referencias;
  if (R && R.itens.length) {
    laudo += `📚 *Referências de valor para este local (${R.area.toLocaleString('pt-BR')} m²):*\n`;
    R.itens.forEach((i) => { laudo += `• ${i.fonte}: ${formatarReais(i.m2)}/m² → *${formatarReais(i.valor)}*${i.detalhe ? ` — ${i.detalhe}` : ''}\n`; });
    (R.vizinhos || []).forEach((v) => { (v.comps || []).forEach((c) => { laudo += `   – ${v.bairro}: ${c.area ? Math.round(c.area) + ' m² por ' : ''}${formatarReais(c.preco)}${c.precoM2 ? ` (${formatarReais(Math.round(c.precoM2))}/m²)` : ''}${c.fonte ? ` · ${c.fonte}` : ''}\n`; }); });
    if (R.fronteira) laudo += `• 📍 *Fronteira medida:* o lote está a ~${R.fronteira.distanciaM} m do ${R.fronteira.bairro} (${R.fronteira.direcoes.join('/')}), cuja base oficial é ${Math.round((R.fronteira.razao - 1) * 100)}% maior — ajuste de +${Math.round((R.fronteira.fator - 1) * 100)}% aplicado ao valor (peso ${R.fronteira.peso} pela distância).\n`;
    laudo += `• *Consolidado das referências: ${formatarReais(R.consolidado)}* (de ${formatarReais(R.faixaMin)} a ${formatarReais(R.faixaMax)})\n`;
    if (R.pedidoM2) laudo += `• Pedido do vendedor: ${formatarReais(R.pedidoM2)}/m²\n`;
    laudo += `• ${R.leitura}\n\n`;
  }

  const F = resultado.leituraFotos;
  if (F) {
    laudo += `📷 *O que as fotos mostram:*\n`;
    if (F.areaGoogle) {
      const inf = Number(metragem) || 0; const g = Number(F.areaGoogle);
      const dif = inf > 0 ? Math.round((g / inf - 1) * 100) : 0;
      laudo += `• Área medida no Google: ${g.toLocaleString('pt-BR')} m²${F.perimetroGoogle ? ` · perímetro ${Number(F.perimetroGoogle).toLocaleString('pt-BR')} m` : ''}`;
      if (inf > 0 && Math.abs(dif) >= 3) laudo += ` — ⚠️ *${Math.abs(dif)}% ${dif < 0 ? 'MENOR' : 'maior'} que os ${inf.toLocaleString('pt-BR')} m² informados*: a ${formatarReais(precoM2Imovel || precoM2Mercado)}/m² a diferença vale ${formatarReais(Math.round(Math.abs(g - inf) * (precoM2Imovel || precoM2Mercado)))}. Confirmar a área na matrícula antes de fechar preço.`;
      laudo += `\n`;
    }
    if (F.padrao) laudo += `• Padrão: ${F.padrao}${F.padraoJustificativa ? ` — ${F.padraoJustificativa}` : ''}\n`;
    if (F.conservacao) laudo += `• Conservação: ${F.conservacao}${F.idadeAparente ? ` · ${F.idadeAparente}` : ''}\n`;
    const car = [F.esquina === true ? 'esquina' : null, F.topografia, F.formato ? `formato ${F.formato}` : null, F.murado === true ? 'murado' : null, F.pavimentacao ? `rua de ${F.pavimentacao}` : null, F.entorno ? `entorno ${F.entorno}${F.padraoEntorno ? ' ' + F.padraoEntorno : ''}` : null].filter(Boolean);
    if (car.length) laudo += `• Características: ${car.join(' · ')}\n`;
    if (F.edificacao) laudo += `• Construção sobre o lote: ${F.edificacao}\n`;
    if (F.quartosVisiveis || F.vagasVisiveis) laudo += `• Visível nas fotos: ${[F.quartosVisiveis ? `${F.quartosVisiveis} quarto(s)` : null, F.vagasVisiveis ? `${F.vagasVisiveis} vaga(s)` : null].filter(Boolean).join(', ')}\n`;
    (F.pontosFortes || []).slice(0, 3).forEach((x) => { laudo += `• 🟢 ${x}\n`; });
    (F.pontosAtencao || []).slice(0, 4).forEach((x) => { laudo += `• 🟡 ${x}\n`; });
    if (resultado.ajustesFotos && resultado.ajustesFotos.itens.length) {
      resultado.ajustesFotos.itens.forEach((a) => { laudo += `• ${a.pct > 0 ? '+' : ''}${Math.round(a.pct * 100)}% no valor — ${a.motivo}\n`; });
      laudo += `• Valor pela amostra ${formatarReais(resultado.precoSemFotos)} → ajustado pelas fotos *${formatarReais(resultado.precoRecomendado)}* (${resultado.ajustesFotos.total > 0 ? '+' : ''}${Math.round(resultado.ajustesFotos.total * 100)}%)\n`;
    }
    (F.avisos || []).slice(0, 2).forEach((x) => { laudo += `   – _${x}_\n`; });
    laudo += `\n`;
  }

  if (perfilGuru?.infraestrutura) {
    const i = perfilGuru.infraestrutura;
    laudo += `🏘️ *Perfil do bairro:*\n`;
    laudo += `• ${i.resumo}\n`;
    if (i.vocacoes?.length) laudo += `• Vocação: ${i.vocacoes.join(', ')}\n`;
    if (i.exemplosComercios?.length) laudo += `• Comércios: ${i.exemplosComercios.slice(0, 3).join(', ')}\n`;
    if (i.exemplosAlimentacao?.length) laudo += `• Alimentação: ${i.exemplosAlimentacao.slice(0, 3).join(', ')}\n`;
    if (i.exemplosSaude?.length) laudo += `• Saúde: ${i.exemplosSaude.slice(0, 3).join(', ')}\n`;
    laudo += '\n';
  }

  if (perfilGuru?.municipio) {
    const m = perfilGuru.municipio;
    laudo += `📊 *Dados do município (IBGE):*\n`;
    if (m.populacao) laudo += `• População: ${m.populacao.toLocaleString()}\n`;
    if (m.pibPerCapita) laudo += `• PIB per capita: R$ ${m.pibPerCapita.toLocaleString()}\n`;
    laudo += '\n';
  }

  if (geoInfo) {
    laudo += `🗺️ *Localização:*\n`;
    if (geoInfo.enderecoValidado) laudo += `• Endereço: ${geoInfo.enderecoValidado}\n`;
    if (geoInfo.bairrosVizinhos?.length) laudo += `• Bairros vizinhos: ${geoInfo.bairrosVizinhos.join(', ')}\n`;
    if (geoInfo.distanciaCentroKm != null) laudo += `• Distância ao centro: ${geoInfo.distanciaCentroKm} km\n`;
    if (geoInfo.viasProximas?.length) laudo += `• Vias próximas: ${geoInfo.viasProximas.join(', ')}\n`;
    laudo += '\n';
  }

  if (resultado.fontesFora && resultado.fontesFora.length) {
    laudo += `📡 *Fontes que não entraram nesta conta:*\n`;
    resultado.fontesFora.forEach((f) => { laudo += `• ${f.nome}: ${f.motivo}\n`; });
    laudo += '\n';
  }

  // Enriquecimento: dados extras (rentabilidade, infra, tendência, financiamento)
  const enr = resultado.enriquecimento;
  if (enr) {
    if (enr.rentabilidade) {
      const r = enr.rentabilidade;
      laudo += `💸 *Rentabilidade (venda × aluguel):*\n`;
      laudo += `• Aluguel estimado: R$ ${r.aluguelMensal.toLocaleString('pt-BR')}/mês\n`;
      laudo += `• Rentabilidade: ${r.yieldAnual.toLocaleString('pt-BR')}% ao ano\n`;
      laudo += `• Payback: o aluguel paga o imóvel em ~${r.paybackAnos} anos\n\n`;
    }
    if (enr.infraestrutura && enr.infraestrutura.some(i => i.qtd > 0)) {
      laudo += `🏗️ *Infraestrutura por perto (até 1,5 km):*\n`;
      enr.infraestrutura.forEach(i => {
        if (i.qtd > 0) laudo += `• ${i.categoria}: ${i.qtd}${i.maisProximoM ? ` (mais perto ~${i.maisProximoM} m)` : ''}\n`;
      });
      // De onde veio a contagem. O OpenStreetMap e colaborativo e tem cobertura
      // menor que o Google em Anapolis: o corretor precisa saber que o numero e
      // um piso, nao um censo.
      if (enr.infraestrutura.some(i => i.fonte === 'OpenStreetMap')) {
        laudo += `_Fonte: OpenStreetMap (mapa colaborativo, cobertura parcial) — a contagem real tende a ser maior._\n`;
      }
      laudo += '\n';
    }
    if (enr.tendencia) laudo += `📈 *Tendência do bairro:*\n• ${enr.tendencia}\n\n`;
    if (enr.financiamento) {
      const f = enr.financiamento;
      laudo += `🏦 *Financiamento estimado:*\n`;
      laudo += `• Entrada (${f.entradaPct}%): R$ ${f.entrada.toLocaleString('pt-BR')}\n`;
      laudo += `• Parcela: ~R$ ${f.parcela.toLocaleString('pt-BR')}/mês (${Math.round(f.prazoMeses / 12)} anos · ${f.taxaAnual}% a.a.)\n`;
      laudo += `• Renda necessária: ~R$ ${f.rendaNecessaria.toLocaleString('pt-BR')}/mês\n\n`;
    }
  }

  // FIPE da região (referência de R$/m² venda + aluguel do bairro)
  try {
    const { getAncora } = require('../data/baseAnapolis');
    const fv = getAncora(tipo, 'venda', cidade, bairro);
    const fa = getAncora(tipo, 'aluguel', cidade, bairro);
    laudo += `\n📊 *FIPE da região (${bairro}):*\n`;
    laudo += `• Referência de venda: R$ ${fv.m2.toLocaleString('pt-BR')}/m² (${fv.fonte})\n`;
    laudo += `• Referência de aluguel: R$ ${fa.m2.toLocaleString('pt-BR')}/m²·mês\n\n`;
  } catch {}

  if (resultado.fichaPredioTexto) laudo += `\n${resultado.fichaPredioTexto}`;

  // Bloco padronizado de credibilidade (método, amostra, data, links, bases)
  try { laudo += textoFontes(fontesAvaliacao(dados, resultado)); } catch {}

  laudo += `_Avaliação gerada por Precifica Aí (Bens Imóveis Corporativos)_\n\n`;
  laudo += `⚠️ _Parecer de avaliação mercadológica por amostragem. Apoio à decisão — não substitui laudo de engenharia (ABNT NBR 14653) para fins judiciais ou fiscais._`;
  return laudo;
}

module.exports = router;
