const crypto = require('crypto');
const { TIPO, MORAR, SALA_SO_ALUGUEL, imovelDe, numero, frase } = require('../data/estudar');

/**
 * Regras da área do cliente. Módulo puro: não acessa rede nem banco.
 *
 * O caminho de um pedido:
 *   procurando → sem_preco                       o app não achou preço firme: não cobra
 *              → falhou                          a busca caiu: não cobra
 *              → entregue                        primeira consulta de m², grátis
 *              → aguardando_pix → entregue       consulta de m² paga
 *                               → em_conferencia → entregue   estudo pago: a equipe confere e libera
 */
const PRECO = {   // em centavos. Fred: R$ 9,90 em 28/12/2026 às 7h32; R$ 147 e R$ 297 às 8h
  m2: { nome: 'Valor do m²', centavos: 990 },
  residencial: { nome: 'Estudo residencial', centavos: 14700 },
  comercial: { nome: 'Estudo comercial', centavos: 29700 },
};
const LIMITE = {
  semPagarPorDia: 5,      // pedidos de um cliente em 24 horas que não viraram pagamento
  gastoPorDiaUSD: 2,      // soma das buscas de todos os clientes em 24 horas
  codigosPorNumero: 3, codigosPorIp: 10, janelaCodigoMin: 60,
  validadeCodigoMin: 10, errosPorCodigo: 5,
};
const DIAS_SESSAO = 90, MS_DIA = 864e5;

// ── WhatsApp e código ──────────────────────────────────────────────────────
/** Celular brasileiro com DDD, só números: "(62) 9 9999-0000" vira "62999990000". */
function lerWhatsApp(t) {
  let d = String(t || '').replace(/\D/g, '');
  if (d.length === 13 && d.startsWith('55')) d = d.slice(2);
  if (d.length === 12 && d.startsWith('0')) d = d.slice(1);
  return /^[1-9][1-9]9\d{8}$/.test(d) ? d : null;
}
const mostrarWhatsApp = (d) => String(d || '').replace(/^(\d\d)(\d)(\d{4})(\d{4})$/, '($1) $2 $3-$4');
const novoCodigo = () => String(crypto.randomInt(0, 1e6)).padStart(6, '0');
const assinar = (segredo, ...partes) => crypto.createHmac('sha256', segredo).update(partes.join('|')).digest('hex');
const iguais = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

// ── Sessão: um cookie próprio, que não abre nada da equipe ─────────────────
function emitirSessao(segredo, id, agora = Date.now()) {
  const corpo = `c1.${id}.${agora + DIAS_SESSAO * MS_DIA}`;
  return `${corpo}.${assinar(segredo, 'cliente', corpo)}`;
}
/** @returns o número do cliente, ou null */
function lerSessao(segredo, token, agora = Date.now()) {
  const p = String(token || '').split('.');
  if (p.length !== 4 || p[0] !== 'c1' || !/^\d+$/.test(p[1]) || !iguais(p[3], assinar(segredo, 'cliente', p.slice(0, 3).join('.')))) return null;
  return Number(p[2]) > agora ? Number(p[1]) : null;
}

// ── O que o cliente pede ───────────────────────────────────────────────────
// O bairro vai para a pergunta da busca: só letra, número e pontuação de nome.
const lerBairro = (t) => { const b = frase(t, 60); return /^[\p{L}\d][\p{L}\d .'ªº-]+$/u.test(b) ? b : null; };
const AREA = { casa: [30, 2000], apartamento: [18, 1000], terreno: [100, 20000], comercial: [15, 10000], galpao: [50, 50000], sala: [10, 1000] };
function lerArea(v, tipo) { const a = numero(v), [min, max] = AREA[tipo]; return a >= min && a <= max ? a : null; }
const foraDaArea = (tipo) => `A área de ${TIPO[tipo].um} vai de ${AREA[tipo].map((x) => x.toLocaleString('pt-BR')).join(' a ')} m². Confira o número.`;

/** Consulta do m². @returns { erro } | { servico, titulo, imovel, area, tipo, bairro } */
function lerConsulta(b = {}) {
  const tipo = b.tipo in TIPO ? b.tipo : null, finalidade = b.finalidade === 'aluguel' ? 'aluguel' : 'venda', bairro = lerBairro(b.bairro);
  if (!tipo) return { erro: 'Escolha o tipo do imóvel.' };
  if (tipo === 'terreno' && finalidade === 'aluguel') return { erro: 'Para lote, só temos o preço de venda.' };
  if (tipo === 'sala' && finalidade === 'venda') return { erro: SALA_SO_ALUGUEL };
  if (!bairro) return { erro: 'Escreva o nome do bairro.' };
  const area = lerArea(b.area, tipo);
  if (!area) return { erro: numero(b.area) ? foraDaArea(tipo) : 'Escreva a área em m². Pode ser aproximada.' };
  return { servico: 'm2', tipo, bairro, area, titulo: `${TIPO[tipo].nome} ${finalidade === 'aluguel' ? 'para alugar' : 'à venda'}, ${bairro}`, imovel: imovelDe({ tipo, bairro, area, acabamento: b.acabamento, finalidade, predio: b.predio }) };
}

/** Estudo. @returns { erro } | { servico, titulo, bairro, buscas: [[chave, imovel]], corpo } */
function lerEstudo(b = {}) {
  const tipo = b.tipo in TIPO ? b.tipo : null;
  if (!tipo) return { erro: 'Escolha o tipo do imóvel.' };
  const comercial = !MORAR.includes(tipo) && tipo !== 'terreno', servico = comercial ? 'comercial' : 'residencial', objetivos = comercial ? ['locar', 'ponto', 'vender', 'alugar'] : tipo === 'terreno' ? ['comprar', 'vender'] : ['comprar', 'vender', 'alugar'];
  if (tipo === 'sala' && b.objetivo === 'vender') return { erro: SALA_SO_ALUGUEL };
  if (!objetivos.includes(b.objetivo)) return { erro: 'Escolha o que você quer saber.' };
  const onde = b.objetivo === 'alugar' && !comercial && b.lado === 'inquilino', nomes = [...new Set((onde ? String(b.bairro || '').split(',') : [b.bairro]).map((x) => String(x || '').trim()).filter(Boolean))], bairros = nomes.map(lerBairro);
  if (!bairros.length || bairros.includes(null)) return { erro: onde ? 'Escreva os bairros, separados por vírgula.' : 'Escreva o nome do bairro.' };
  if (bairros.length > 4) return { erro: 'Compare até quatro bairros por vez.' };
  const area = lerArea(b.area, tipo), dados = b.dados || {};
  if (!area) return { erro: numero(b.area) ? foraDaArea(tipo) : 'Escreva a área em m². Pode ser aproximada.' };
  if (b.objetivo === 'comprar' && !numero(dados.pedido)) return { erro: 'Escreva quanto pedem pelo imóvel.' };
  if (b.objetivo === 'ponto' && !(numero(dados.pedido) && numero(dados.aluguelPedido))) return { erro: 'Escreva quanto pedem pela compra e pelo aluguel.' };
  if (b.objetivo === 'locar' && !numero(dados.aluguelPedido)) return { erro: 'Escreva quanto pedem de aluguel.' };
  if (['ponto', 'locar'].includes(b.objetivo) && !frase(dados.ramo, 60)) return { erro: 'Escreva o ramo do negócio.' };
  if (b.objetivo === 'locar' && !numero(dados.faturamento)) return { erro: 'Escreva quanto o negócio fatura, ou espera faturar.' };
  if (b.objetivo === 'locar' && !frase(b.endereco, 120)) return { erro: 'Escreva a rua e o número. A equipe visita o ponto.' };
  const im = (finalidade, bairro) => imovelDe({ tipo, bairro, area, terreno: tipo === 'casa' ? numero(b.terreno) : 0, acabamento: b.acabamento, finalidade, predio: onde ? '' : b.predio });
  const buscas = onde ? bairros.map((x, i) => [i, im('aluguel', x)]) : tipo === 'terreno' ? [['venda', im('venda', bairros[0])]] : tipo === 'sala' || b.objetivo === 'locar' ? [['aluguel', im('aluguel', bairros[0])]] : [['venda', im('venda', bairros[0])], ['aluguel', im('aluguel', bairros[0])]];
  const nome = { comprar: 'Vale a pena comprar?', vender: 'Vale a pena vender?', locar: 'Este ponto é bom?', ponto: 'Comprar ou alugar o ponto?', alugar: onde ? 'Onde alugar?' : 'Vale a pena alugar?' }[b.objetivo];
  return { servico, bairro: bairros.join(', '), titulo: nome, detalhe: `${TIPO[tipo].nome} de ${area.toLocaleString('pt-BR')} m², ${bairros.join(', ')}`, onde, buscas,
    corpo: { objetivo: b.objetivo, lado: onde ? 'inquilino' : 'dono', pessoa: b.pessoa === 'pj' ? 'pj' : 'pf', endereco: frase(b.endereco, 120), dados } };
}

// ── O que o cliente vê ─────────────────────────────────────────────────────
const EXPIRA_BUSCA_S = 15 * 60;
/** A busca roda na memória do servidor. Se ele reiniciou no meio, o pedido não fica preso. */
const situacao = (p) => (p.status === 'procurando' && Number(p.idade) > EXPIRA_BUSCA_S ? 'falhou' : p.status);
/** Uma consulta como o dono dela pode ver. O preço achado só aparece depois de liberado. */
function paraTela(p) {
  const status = situacao(p), r = p.resultado || {}, pronta = status === 'entregue';
  return {
    id: p.id, servico: p.servico, status, titulo: p.titulo, detalhe: p.detalhe || null, quando: p.criado_em, centavos: p.centavos, gratis: !!p.gratis, avisar: !!p.avisar,
    achou: status === 'aguardando_pix' && r.n ? r.n : null, poucos: status === 'sem_preco' && p.servico === 'm2' && r.n != null ? r.n : null,
    ...(pronta ? (p.servico === 'm2' ? { m2: r } : { estudo: r, pdf: !!p.tem_pdf, entregue: p.entregue_em }) : {}),
  };
}

module.exports = { PRECO, LIMITE, DIAS_SESSAO, lerWhatsApp, mostrarWhatsApp, novoCodigo, assinar, iguais, emitirSessao, lerSessao, lerConsulta, lerEstudo, situacao, paraTela };
