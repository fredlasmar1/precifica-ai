/**
 * ESTUDO DETALHADO (Inteligência Imobiliária): o que fazer com o imóvel, para quem quer
 * comprar, vender ou alugar, pessoa física ou empresa.
 *
 * O valor simples responde "quanto vale o m²". O estudo responde "o que eu faço agora":
 *   vender             por quanto anunciar, por quanto fechar, quanto sobra e se compensa alugar
 *   comprar            quanto oferecer, até onde ir, quanto custa a mais e se compensa alugar
 *   alugar (dono)      quanto pedir, quanto sobra por ano e se compensa vender
 *   alugar (inquilino) quanto oferecer, até onde ir e, na empresa, quanto ela precisa faturar
 *
 * Os preços vêm prontos de amostragem.js, um cálculo para venda e outro para aluguel. Aqui não há
 * preço novo: só a conta que leva deles à decisão. O aviso "Pode ir para o cliente" também vem de lá:
 *   - o preço que responde à pergunta não está firme: o estudo inteiro não vai ao cliente;
 *   - só o preço de apoio não está firme: a parte que depende dele fica marcada `soEquipe`.
 *
 * Imposto só entra com número quando a regra é uma só e está em fonte oficial. O resto diz de quem depende.
 *
 * Módulo puro: não acessa rede nem banco.
 */
const { num, arredondar, arredondarAluguel, porcento, n0, semAcento } = require('./estatistica');
const { reguaDoRamo } = require('./viabilidadeAluguel');

const OBJETIVOS = ['vender', 'comprar', 'alugar'];
const PADRAO = { corretagem: 6, administracao: 8, vago: 8 };   // %, os mesmos de decisao.js; quem usa troca

// Ganho de capital da pessoa física: Lei 8.981/1995, art. 21, na redação da Lei 13.259/2016.
const FAIXAS_GANHO = [[5e6, 0.15], [10e6, 0.175], [30e6, 0.20], [Infinity, 0.225]];
// ITBI por cidade, em %. Só entra cidade conferida; as outras saem "a confirmar na Prefeitura".
const ITBI = { anapolis: 1.5 };   // Anápolis: 1,5% em notícias de 19/06 e 19/11/2026
const ITBI_CONFERIDO = '19/11/2026';

const rs = (v) => `R$ ${n0(v)}`;
const pc = (v, casas = 1) => `${Number(v).toLocaleString('pt-BR', { minimumFractionDigits: 0, maximumFractionDigits: casas })}%`;

/** O imposto sobre o lucro, faixa por faixa. */
function impostoGanho(ganho) {
  let de = 0, t = 0;
  for (const [ate, taxa] of FAIXAS_GANHO) { if (ganho > de) t += (Math.min(ganho, ate) - de) * taxa; de = ate; }
  return Math.round(t);
}

/** Do resultado da amostragem, só o que o estudo usa. Sem preço sugerido não há decisão a tomar. */
function preco(r) {
  if (!r || !r.valor || !r.valor.sugerido) return null;
  const aluga = r.finalidade === 'aluguel' || (r.imovel && r.imovel.finalidade === 'aluguel'), desc = num(r.imovel && r.imovel.descontoOferta);
  return {
    aluga, ref: r.valor.sugerido, min: r.valor.minimo, max: r.valor.maximo, desc,
    // O preço de referência é o de fechar. O de anunciar devolve o desconto de negociação que a conta tirou.
    anunciar: (aluga ? arredondarAluguel : arredondar)(r.valor.sugerido / (1 - desc)),
    firme: !!(r.cliente && r.cliente.pode), motivo: (r.cliente && r.cliente.motivo) || '',
  };
}

const linha = (nome, valor, como, extra) => ({ nome, valor, como, ...extra });

/** O que sobra do aluguel em um ano, antes do imposto de renda. */
function rendaAnual(a, d) {
  const bruto = a.ref * 12, vago = porcento(d.vago, PADRAO.vago, 0, 60), adm = porcento(d.administracao, PADRAO.administracao, 0, 30);
  const perde = Math.round(bruto * vago / 100), custo = Math.round((bruto - perde) * adm / 100);
  return { bruto, vago, adm, perde, custo, liquido: bruto - perde - custo };
}

/** Preço pedido contra a referência. Diferença de até 5% é o mesmo preço. */
function contraPedido(pedido, p) {
  if (!pedido) return null;
  const dif = pedido / p.ref - 1, perto = Math.abs(dif) <= 0.05, mes = p.aluga ? ' por mês' : '';
  return {
    dif, onde: perto ? 'na referência' : dif > 0 ? 'acima' : 'abaixo',
    frase: perto ? `Pedem ${rs(pedido)}${mes}, praticamente a referência.`
      : `Pedem ${rs(pedido)}${mes}, ${pc(Math.abs(dif) * 100, 0)} ${dif > 0 ? 'acima' : 'abaixo'} da referência.${dif < -0.15 ? ' Antes de fechar, descubra o motivo.' : ''}`,
  };
}

/** Alugar ou vender, na mesma régua: quanto o imóvel rende por ano sobre o que vale. */
function compara(v, a, d, titulo) {
  if (!v || !a) return null;
  const r = rendaAnual(a, d), rende = r.liquido / v.ref * 100, juros = num(d.selic);
  return {
    id: 'compara', titulo, soEquipe: !(v.firme && a.firme), rende,
    linhas: [
      linha('Aluguel em 12 meses', r.bruto, `${rs(a.ref)} por mês, sem condomínio e IPTU.`),
      linha('Tempo vago e administração', -(r.perde + r.custo), `${pc(r.vago)} do ano sem inquilino e ${pc(r.adm)} de administração.`),
      linha('Sobra por ano', r.liquido, `${pc(rende)} do valor do imóvel, antes do imposto de renda.`, { total: true }),
    ],
    nota: juros ? `Para comparar, a taxa Selic está em ${pc(juros, 2)} ao ano, também antes do imposto. ${rende < juros ? `O aluguel só empata se o imóvel valorizar perto de ${pc(juros - rende)} ao ano.` : 'O aluguel sozinho já rende mais que isso.'}` : null,
  };
}

function vender(v, a, d, pf) {
  const taxa = porcento(d.corretagem, PADRAO.corretagem, 0, 10), comissao = Math.round(v.ref * taxa / 100), pagou = num(d.pagou), livre = v.ref - comissao;
  const linhas = [linha('Venda pela referência', v.ref, 'O preço de fechar, já com a negociação.'), linha('Corretagem', -comissao, `${pc(taxa)}, a combinar no contrato.`)];
  let nota;
  if (!pf) {
    linhas.push(linha('Antes do imposto', livre, 'O que entra na empresa.', { total: true }));
    nota = 'O imposto da empresa depende do regime e de o imóvel ser estoque ou uso próprio. O contador dá esse número.';
  } else if (pagou) {
    const ganho = Math.max(0, livre - pagou), ir = impostoGanho(ganho);
    linhas.push(linha('Imposto sobre o lucro', -ir, `Lucro de ${rs(ganho)} sobre os ${rs(pagou)} que você pagou. São 15% até R$ 5 milhões de lucro.`), linha('Sobra para você', livre - ir, 'Depois da corretagem e do imposto.', { total: true }));
    nota = `O imposto pode ser zero se todo o dinheiro comprar outro imóvel residencial em 180 dias${v.ref <= 440000 ? ', ou se este for seu único imóvel e a venda ficar em até R$ 440 mil' : ''}. O tempo de posse também reduz a conta. Confirme com o contador.`;
  } else {
    linhas.push(linha('Antes do imposto', livre, 'Falta o imposto sobre o lucro.', { total: true }));
    nota = 'Diga por quanto o imóvel foi comprado para a conta trazer o imposto sobre o lucro.';
  }
  return {
    principal: v, pergunta: 'Por quanto anunciar e até onde baixar',
    resposta: { rotulo: 'Anuncie por', valor: v.anunciar, frase: `É a referência de ${rs(v.ref)} com ${pc(v.desc * 100, 0)} de margem para negociar.` },
    numeros: [['Fechar perto de', v.ref, 'a referência da pesquisa'], ['Não baixar de', v.min, 'o mínimo da faixa']],
    secoes: [{ id: 'sobra', titulo: pf ? 'Quanto sobra para você' : 'Quanto entra na empresa', linhas, nota }, compara(v, a, d, 'E se alugar em vez de vender?')],
    checar: pf ? ['Matrícula atualizada, com a construção averbada.', 'IPTU em dia.', 'Se é casado, o cônjuge também assina.', 'Financiamento em aberto muda o caminho da venda.']
      : ['Quem pode vender, pelo contrato social.', 'Matrícula atualizada, em nome da empresa.', 'Certidões da empresa, que o comprador costuma pedir.', 'Com o contador: o imposto antes de aceitar a proposta.'],
  };
}

function comprar(v, a, d, pf, im) {
  const pedido = contraPedido(num(d.pedido), v), itbi = ITBI[semAcento(im.cidade)], alvo = num(d.pedido) && num(d.pedido) < v.ref ? num(d.pedido) : v.ref;
  // Quem pede menos que o mínimo da faixa não pode receber uma oferta maior que o pedido.
  const comeca = Math.min(v.min, arredondar(alvo * 0.9));
  const linhas = [linha('Imóvel', alvo, alvo === v.ref ? 'Pela referência da pesquisa.' : 'Pelo preço pedido, que está abaixo da referência.')];
  if (itbi) linhas.push(linha('ITBI', Math.round(alvo * itbi / 100), `${pc(itbi)} em ${im.cidade}, conferido em ${ITBI_CONFERIDO}. A Prefeitura pode usar outra base.`), linha('Total sem o cartório', Math.round(alvo * (1 + itbi / 100)), 'Escritura e registro: peça o orçamento no cartório.', { total: true }));
  const s = [pedido && { id: 'pedido', titulo: 'O preço pedido', texto: pedido.frase }, { id: 'custo', titulo: 'Quanto separar', linhas, nota: itbi ? null : `O ITBI de ${im.cidade} ainda não foi conferido. Pergunte na Prefeitura; escritura e registro, no cartório.` }];
  const c = compara(v, a, d, pf ? 'Comprar ou alugar?' : 'Comprar ou alugar para a empresa?');
  if (c) c.nota = `${c.nota ? `${c.nota} ` : ''}${pf ? 'Para morar, conta também a segurança de ter o imóvel.' : `Alugar custa ${rs(a.ref * 12)} por ano e deixa ${rs(alvo)} no caixa do negócio.`}`;
  return {
    principal: v, pergunta: 'Quanto oferecer e até onde ir',
    resposta: { rotulo: 'Pague até', valor: v.ref, frase: `Comece a conversa em ${rs(comeca)}. Acima da referência, só se o imóvel for melhor que os parecidos.` },
    numeros: [['Primeira oferta', comeca, 'para abrir a conversa'], ['Teto do bairro', v.max, 'só para imóvel acima da média']],
    secoes: [...s, c],
    checar: pf ? ['Matrícula: dono, dívidas e penhoras.', 'Certidões de quem vende.', 'IPTU e condomínio sem atraso.', 'Construção averbada, se for financiar.']
      : ['Se o uso é permitido no endereço, na Prefeitura.', 'Matrícula: dono, dívidas e penhoras.', 'Certidões de quem vende.', 'Com o contador: em nome de qual empresa comprar.'],
  };
}

function alugarDono(v, a, d, pf) {
  const r = rendaAnual(a, d), c = compara(v, a, d, 'E se vender em vez de alugar?');
  const linhas = [linha('Aluguel em 12 meses', r.bruto, `${rs(a.ref)} por mês, sem condomínio e IPTU.`), linha('Tempo vago', -r.perde, `${pc(r.vago)} do ano sem inquilino.`), linha('Administração', -r.custo, `${pc(r.adm)} do que entra.`),
    linha('Sobra por ano', r.liquido, 'Antes do imposto de renda.', { total: true })];
  // A conta do ano já saiu na primeira parte: aqui fica só a comparação.
  const venda = c && { id: 'compara', titulo: c.titulo, soEquipe: c.soEquipe, rende: c.rende, texto: `Vendendo, a referência é ${rs(v.ref)}. O aluguel rende ${pc(c.rende)} disso por ano, antes do imposto.`, nota: c.nota };
  return {
    principal: a, pergunta: 'Quanto pedir de aluguel e quanto sobra',
    resposta: { rotulo: 'Peça por mês', valor: a.anunciar, frase: `É a referência de ${rs(a.ref)} com ${pc(a.desc * 100, 0)} de margem para negociar.` },
    numeros: [['Fechar perto de', a.ref, 'a referência da pesquisa'], ['Não baixar de', a.min, 'o mínimo da faixa']],
    secoes: [{ id: 'sobra', titulo: 'Quanto sobra em um ano', linhas, nota: pf ? 'O aluguel entra na tabela mensal do imposto de renda. Quem aluga quatro imóveis ou mais, com receita anual alta, pode pagar também o novo imposto sobre consumo a partir de 2027. Confirme com o contador.'
      : 'O imposto depende do regime da empresa. A partir de 2027 entra o novo imposto sobre consumo. Confirme com o contador.' }, venda],
    checar: ['Garantia: fiador, seguro ou caução, só uma delas.', 'Vistoria com fotos antes de entregar a chave.', 'Reajuste e prazo escritos no contrato.', pf ? 'Quem paga condomínio, IPTU e reparos.' : 'Quem assina pela empresa, pelo contrato social.'],
  };
}

function alugarInquilino(a, d, pf) {
  const quer = num(d.pedido), pedido = contraPedido(quer, a), paga = quer && quer < a.ref ? quer : a.ref, comeca = Math.min(a.min, arredondarAluguel(paga * 0.9)), fatura = num(d.faturamento);
  const s = [pedido && { id: 'pedido', titulo: 'O aluguel pedido', texto: pedido.frase }];
  if (!pf) {
    const g = reguaDoRamo(d.ramo), minimo = Math.round(paga / g.teto * 100), folga = Math.round(paga / g.saudavel * 100), peso = fatura ? paga / fatura * 100 : 0;
    s.push({ id: 'cabe', titulo: 'O aluguel cabe no negócio?', linhas: [linha('Faturar ao menos', minimo, `Para o aluguel pesar até ${g.teto}% do que entra por mês.`), linha('Melhor se faturar', folga, `Aí o aluguel pesa ${g.saudavel}%, e sobra folga.`)],
      nota: `${fatura ? `Hoje a empresa fatura ${rs(fatura)}: o aluguel pesaria ${pc(peso)}. ${peso <= g.saudavel ? 'Cabe com folga.' : peso <= g.teto ? 'Cabe, mas aperta.' : 'Não cabe.'} ` : ''}Os percentuais são uma régua de mercado para ${g.reconhecido ? g.label.toLowerCase() : 'comércio em geral'}, não uma medida de ${d.cidade || 'Anápolis'}.` });
  }
  s.push({ id: 'ano', titulo: 'Quanto custa em um ano', linhas: [linha('Aluguel em 12 meses', paga * 12, `${rs(paga)} por mês. Some condomínio, IPTU e a garantia.`, { total: true })] });
  return {
    principal: a, pergunta: 'Quanto oferecer de aluguel e até onde ir',
    resposta: { rotulo: 'Pague por mês até', valor: a.ref, frase: `Comece a conversa em ${rs(comeca)}. Acima da referência, só se o imóvel for melhor que os parecidos.` },
    numeros: [['Primeira oferta', comeca, 'para abrir a conversa'], ['Teto do bairro', a.max, 'só para imóvel acima da média']],
    secoes: s,
    checar: pf ? ['Vistoria com fotos antes de assinar.', 'Só uma garantia pode ser exigida.', 'Quem paga condomínio, IPTU e reparos.', 'Multa e prazo para sair antes.']
      : ['Se o uso é permitido no endereço, antes de assinar.', 'Alvará e bombeiros: o que falta e quem paga.', 'Prazo de cinco anos dá direito a pedir renovação.', 'Carência para a obra e o que fica no imóvel.'],
  };
}

/**
 * @param p.objetivo  vender, comprar ou alugar
 * @param p.lado      dono ou inquilino, só em alugar
 * @param p.pessoa    pf ou pj
 * @param p.venda, p.aluguel  resultados de amostragem.calcular, ou null
 * @param p.dados     { pedido, pagou, corretagem, administracao, vago, faturamento, ramo, selic }
 */
function montarEstudo(p = {}) {
  const objetivo = OBJETIVOS.includes(p.objetivo) ? p.objetivo : null, pf = p.pessoa !== 'pj', lado = p.lado === 'inquilino' ? 'inquilino' : 'dono';
  if (!objetivo) return { erro: 'Diga o que o cliente quer: comprar, vender ou alugar.' };
  const v = preco(p.venda), a = preco(p.aluguel), base = objetivo === 'alugar' ? p.aluguel : p.venda, im = (base && base.imovel) || {};
  if (!(objetivo === 'alugar' ? a : v)) {
    const faixa = base && base.valor;
    return { objetivo, lado, pessoa: pf ? 'pf' : 'pj', pode: false, resposta: null, secoes: [], numeros: [], checar: [],
      motivo: faixa ? `Os anúncios dão só uma faixa, de ${rs(faixa.minimo)} a ${rs(faixa.maximo)}. Sem um preço, o estudo não responde.` : `Faltam anúncios parecidos ${objetivo === 'alugar' ? 'para alugar' : 'à venda'}. Inclua amostras à mão no Preço do imóvel.` };
  }
  const d = { ...(p.dados || {}), cidade: im.cidade };
  const e = objetivo === 'vender' ? vender(v, a, d, pf) : objetivo === 'comprar' ? comprar(v, a, d, pf, im) : lado === 'dono' ? alugarDono(v, a, d, pf) : alugarInquilino(a, d, pf);
  const secoes = e.secoes.filter(Boolean).map((s) => ({ soEquipe: false, ...s })), falta = secoes.some((s) => s.soEquipe);
  return {
    objetivo, lado: objetivo === 'alugar' ? lado : null, pessoa: pf ? 'pf' : 'pj',
    titulo: `Estudo para ${objetivo}`, pergunta: e.pergunta, mensal: objetivo === 'alugar',
    pode: e.principal.firme, motivo: `${e.principal.motivo}${e.principal.firme && falta ? ` A parte do ${e.principal.aluga ? 'preço de venda' : 'aluguel'} ainda não está firme e fica fora do papel do cliente.` : ''}`,
    resposta: e.resposta, numeros: e.numeros.map(([rotulo, valor, nota]) => ({ rotulo, valor, nota })), secoes, checar: e.checar,
    limites: 'Estudo por amostragem, com preços pedidos em anúncios. Não é laudo de avaliação nem consultoria de imposto.',
  };
}

module.exports = { OBJETIVOS, PADRAO, ITBI, impostoGanho, montarEstudo };
