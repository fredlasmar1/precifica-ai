/**
 * ESTUDO DETALHADO (Inteligência Imobiliária). Cada estudo abre com a resposta e depois mostra a conta.
 *
 *   Residencial  comprar             vale a pena comprar?   preço pedido, parcela e aluguel
 *                vender              vale a pena vender?    o dinheiro da venda contra o aluguel
 *                alugar (dono)       vale a pena alugar?    a mesma conta, do outro lado
 *                alugar (inquilino)  onde alugar?           o mesmo imóvel em até quatro bairros
 *   Comercial    locar               este ponto é bom?     sim ou não: custo no negócio, concorrentes, movimento e chegada (pontoBom.js)
 *                ponto               comprar ou alugar este imóvel?   custo por mês, faturamento, concorrentes
 *                vender, alugar      as mesmas perguntas, mais o rendimento e que negócio paga o aluguel
 *
 * Os preços vêm prontos de amostragem.js. Aqui não há preço novo, só a conta que leva deles à resposta.
 * O que se sabe com certeza vem do cliente (quanto pedem, quanto ele paga hoje, a proposta do banco).
 * O que vem de anúncio carrega o aviso "Pode ir para o cliente":
 *   - preço que responde à pergunta sem firmeza: o estudo não vai ao cliente;
 *   - preço de apoio sem firmeza: a parte dele fica `soEquipe`, e a resposta só vale se não mudar
 *     com esse preço 30% acima e 30% abaixo. Se mudar, a resposta é "depende".
 *
 * Imposto, taxa e índice só entram com fonte e data. O resto diz de quem depende.
 *
 * Módulo puro: não acessa rede nem banco.
 */
const { num, arredondar, arredondarAluguel, porcento, n0, semAcento } = require('./estatistica');
const { reguaDoRamo } = require('./viabilidadeAluguel');
const { avaliarPonto, pesoDe, faturaPara, dataDaVisita, opcoesDaVisita, semDisputa, contarConcorrentes, FRACOS_COM_FOLGA } = require('./pontoBom');

const OBJETIVOS = ['vender', 'comprar', 'alugar', 'ponto', 'locar'];
const MAX_BAIRROS = 4;
const PADRAO = { corretagem: 6, administracao: 8, vago: 8 };   // %, os mesmos de decisao.js; quem usa troca
const DUVIDA = 0.30;   // preço de apoio sem firmeza: a resposta tem de resistir a este erro, para cima e para baixo
const DIAS_ABERTO = 26;   // por mês, o mesmo de viabilidadeAluguel.js

// Ganho de capital da pessoa física: Lei 8.981/1995, art. 21, na redação da Lei 13.259/2016.
const FAIXAS_GANHO = [[5e6, 0.15], [10e6, 0.175], [30e6, 0.20], [Infinity, 0.225]];
// ITBI por cidade, em %. Só entra cidade conferida; as outras saem "a confirmar na Prefeitura".
const ITBI = { anapolis: 1.5 };   // Anápolis: 1,5% em notícias de 19/06 e 19/11/2026
const ITBI_CONFERIDO = '19/11/2026';
// Quanto o preço de venda subiu em 12 meses, média do país: FipeZAP de novembro de 2026 (residencial, 56 cidades; comercial, salas e conjuntos).
// É a régua para dizer se a valorização que a conta exige é comum. Não é medida de Anápolis.
const SUBIU = { residencial: 5.2, comercial: 2.2, folga: 1, quando: 'novembro de 2026' };
// Quanto o aluguel comercial rende por ano no país, antes dos custos: FipeZAP de novembro de 2026.
const RENDE_NO_PAIS = { pct: 7.8, quando: 'novembro de 2026' };
// Negócios que costumam procurar cada imóvel, para o dono ver quem consegue pagar o aluguel.
const NEGOCIOS = { loja: ['farmácia', 'mercado', 'restaurante', 'loja de roupas'], galpao: ['logística', 'atacarejo', 'material de construção', 'academia'], sala: ['consultório', 'escritório', 'estética', 'curso'] };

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

/** Loja, prédio e galpão são comerciais. Casa, apartamento e lote ficam no residencial. */
const classeDe = (im) => (!im.residencial && (im.partes || []).length ? 'comercial' : 'residencial');
const galpao = (im) => { const de = (g) => (im.partes || []).filter((p) => g === (p.uso === 'galpao')).reduce((t, p) => t + num(p.area), 0); return de(true) > de(false); };

const soSala = (im) => (im.partes || []).length > 0 && im.partes.every((p) => p.uso === 'sala');

/** O aluguel que entra na comparação: o que o cliente informou vale mais que o dos anúncios. */
function aluguelDe(informado, a, de = 'informado por você') {
  if (num(informado)) return { ref: num(informado), firme: true, de };
  return a ? { ref: a.ref, firme: a.firme, de: 'pelos anúncios do bairro' } : null;
}

/**
 * Faz a conta com o aluguel e, se ele não é firme, de novo com 30% a mais e a menos.
 * @param conta  recebe o aluguel e devolve a resposta: 'sim', 'nao' ou 'depende'
 */
function resiste(conta, aluguel) {
  const base = conta(aluguel.ref);
  if (aluguel.firme) return base;
  return [1 - DUVIDA, 1 + DUVIDA].every((f) => conta(aluguel.ref * f) === base) ? base : 'depende';
}
const DUVIDOU = `Os anúncios de aluguel ainda não são firmes. Com ele ${pc(DUVIDA * 100)} acima ou abaixo, a resposta`;

/** A valorização que empata a conta, contra o que os imóveis subiram: comum, rara ou no meio. */
const comparaAlta = (empate, classe) => (empate > SUBIU[classe] + SUBIU.folga ? 'nao' : empate < SUBIU[classe] - SUBIU.folga ? 'sim' : 'depende');
const alta = (empate) => (empate > 0 ? `precisaria valorizar ${pc(empate)} ao ano` : 'nem precisaria valorizar');
const reguaAlta = (classe) => `Em 12 meses, o preço de venda ${classe === 'comercial' ? 'de imóvel comercial' : 'das casas e apartamentos'} subiu em média ${pc(SUBIU[classe])} no país (FipeZAP, ${SUBIU.quando}). Não é uma medida de Anápolis.`;

// ── Residencial e comercial: vender ou alugar (o dono) ─────────────────────

/** O que o dono recebe se vender pela referência. */
function sobraDaVenda(v, d, pf, im) {
  const taxa = porcento(d.corretagem, PADRAO.corretagem, 0, 10), comissao = Math.round(v.ref * taxa / 100), pagou = num(d.pagou), livre = v.ref - comissao;
  const linhas = [linha('Venda pela referência', v.ref, 'O preço de fechar, já com a negociação.'), linha('Corretagem', -comissao, `${pc(taxa)}, a combinar no contrato.`)];
  // A isenção dos 180 dias é só para quem vende imóvel residencial: Lei 11.196/2005, art. 39. A do único imóvel vale para qualquer um: Lei 9.250/1995, art. 23.
  const isento = [im.residencial && 'se todo o dinheiro comprar outro imóvel residencial em 180 dias', v.ref <= 440000 && 'se este for seu único imóvel e a venda ficar em até R$ 440 mil'].filter(Boolean);
  let nota, valor = livre;
  if (!pf) {
    linhas.push(linha('Antes do imposto', livre, 'O que entra na empresa.', { total: true }));
    nota = 'O imposto da empresa depende do regime e de o imóvel ser estoque ou uso próprio. O contador dá esse número.';
  } else if (pagou) {
    const ganho = Math.max(0, livre - pagou), ir = impostoGanho(ganho);
    valor = livre - ir;
    linhas.push(linha('Imposto sobre o lucro', -ir, `Lucro de ${rs(ganho)} sobre os ${rs(pagou)} que você pagou. São 15% até R$ 5 milhões de lucro.`), linha('Sobra para você', valor, 'Depois da corretagem e do imposto.', { total: true }));
    nota = `${isento.length ? `O imposto pode ser zero ${isento.join(', ou ')}. ` : ''}O tempo de posse ${isento.length ? 'também ' : ''}reduz a conta. Confirme com o contador.`;
  } else {
    linhas.push(linha('Antes do imposto', livre, 'Falta o imposto sobre o lucro.', { total: true }));
    nota = 'Diga por quanto o imóvel foi comprado para a conta trazer o imposto sobre o lucro.';
  }
  return { valor, secao: { id: 'sobra', titulo: pf ? 'Quanto sobra para você' : 'Quanto entra na empresa', linhas, nota } };
}

/** Vender e aplicar, ou ficar e alugar. Sem a taxa de juros ou sem aluguel, não há comparação. */
function venderOuAlugar(v, aluguel, recebe, d) {
  const juros = num(d.selic);
  if (!v || !juros || !aluguel) return null;
  const renda = (x) => (x ? rendaAnual({ ref: x }, d).liquido : 0), aplicado = recebe * juros / 100;
  const empate = (x) => (aplicado - renda(x)) / v.ref * 100, conta = (x) => ({ nao: 'sim', sim: 'nao', depende: 'depende' }[comparaAlta(empate(x), d.classe)]);
  const certo = v.firme && aluguel.firme, vende = resiste(conta, aluguel), e = empate(aluguel.ref);
  return {
    vende, empate: e, certo,
    secao: {
      id: 'compara', titulo: 'Vender ou ficar com o aluguel?', soEquipe: !certo, colunas: ['Vender e aplicar', aluguel.ref ? 'Ficar e alugar' : 'Ficar com ele'],
      linhas: [
        { nome: 'Rende por mês', valores: [Math.round(aplicado / 12), Math.round(renda(aluguel.ref) / 12)], como: `Aplicado na Selic de ${pc(juros, 2)} ao ano${aluguel.ref ? `. Aluguel de ${rs(aluguel.ref)}, ${aluguel.de}, menos ${pc(porcento(d.vago, PADRAO.vago, 0, 60))} de tempo vago e ${pc(porcento(d.administracao, PADRAO.administracao, 0, 30))} de administração` : ''}. Os dois antes do imposto de renda.` },
      ],
      nota: `Para ficar com o imóvel empatar, ele ${alta(e)}. ${reguaAlta(d.classe)}${aluguel.firme ? '' : ` ${DUVIDOU} ${vende === conta(aluguel.ref) ? 'é a mesma.' : 'muda.'}`}`,
    },
  };
}

const VENDE = { sim: ['Vale a pena vender', 'sim'], nao: ['Hoje, compensa mais ficar com ele', 'nao'], depende: ['Depende do que você espera dele', 'depende'] };
function vender(v, a, d, pf, im, comercial) {
  const lote = !(im.partes || []).length, s = sobraDaVenda(v, d, pf, im), alug = lote ? { ref: 0, firme: true } : aluguelDe(d.aluguelHoje, a), c = venderOuAlugar(v, alug, s.valor, d), oferta = num(d.proposta);
  // Sim ou não só com aluguel firme ou informado. Com o dos anúncios em teste, a resposta fica no preço, e a equipe vê para onde a conta aponta.
  const firme = c && c.certo, [resposta, tom] = firme ? VENDE[c.vende] : [`Vale por ${rs(v.min)} ou mais`, 'depende'];
  const chao = `Não feche por menos de ${rs(v.min)}.`;
  return {
    principal: v, pergunta: 'Vale a pena vender?', assunto: 'aluguel',
    veredito: { resposta, tom, indicio: c && !firme ? `${VENDE[c.vende][0]}, pelo aluguel dos anúncios.` : null, frase: !firme ? 'Para dizer se ficar com ele rende mais, falta um aluguel firme. Diga quanto ele rende hoje, ou renderia.' : c.vende === 'sim' ? `O dinheiro da venda rende mais que ${alug.ref ? 'o aluguel' : 'esperar'}. ${chao}` : c.vende === 'nao' ? 'O aluguel, com uma valorização comum, rende mais que o dinheiro da venda aplicado.' : `As duas contas ficam perto. Vende quem precisa do dinheiro ou acha que o imóvel vai subir pouco. ${chao}` },
    resposta: { rotulo: 'Anuncie por', valor: v.anunciar, frase: `É a referência de ${rs(v.ref)} com ${pc(v.desc * 100, 0)} de margem para negociar.` },
    numeros: [['Fechar perto de', v.ref, 'a referência da pesquisa'], ['Não baixar de', v.min, 'o mínimo da faixa']],
    secoes: [oferta && { id: 'proposta', titulo: 'A proposta que você recebeu', texto: oferta >= v.ref * 0.95 ? `${rs(oferta)} está na referência ou acima. Pode aceitar.` : oferta >= v.min ? `${rs(oferta)} está dentro da faixa, ${pc((1 - oferta / v.ref) * 100, 0)} abaixo da referência. Peça ${rs(v.ref)} antes de aceitar.` : `${rs(oferta)} está abaixo do mínimo da faixa, de ${rs(v.min)}. Só com muita pressa.` },
      s.secao, c && c.secao, comercial && rendimento(v, alug, d)],
    checar: comercial ? ['Matrícula atualizada, com toda a construção averbada.', 'Contrato de aluguel em vigor: o inquilino tem preferência na compra.', 'Certidão de uso do solo, que o comprador vai pedir.', pf ? 'Se é casado, o cônjuge também assina.' : 'Quem assina pela empresa, pelo contrato social.']
      : pf ? [lote ? 'Matrícula atualizada, com as medidas certas do lote.' : 'Matrícula atualizada, com a construção averbada.', 'IPTU em dia.', 'Se é casado, o cônjuge também assina.', 'Financiamento em aberto muda o caminho da venda.']
        : ['Quem pode vender, pelo contrato social.', 'Matrícula atualizada, em nome da empresa.', 'Certidões da empresa, que o comprador costuma pedir.', 'Com o contador: o imposto antes de aceitar a proposta.'],
  };
}

/** O imóvel comercial como investimento: o que ele devolve por ano e em quanto tempo se paga. */
function rendimento(v, aluguel, d) {
  if (!v || !aluguel || !aluguel.ref) return null;
  const r = rendaAnual(aluguel, d), bruto = r.bruto / v.ref * 100, liquido = r.liquido / v.ref * 100;
  return {
    id: 'rende', titulo: 'Quanto rende para quem comprar', soEquipe: !(v.firme && aluguel.firme), bruto,
    linhas: [linha('Aluguel em 12 meses', r.bruto, `${rs(aluguel.ref)} por mês: ${pc(bruto)} do valor do imóvel por ano.`), linha('Sobra por ano', r.liquido, `${pc(liquido)} ao ano, depois do tempo vago e da administração. O imóvel se paga em ${n0(v.ref / r.liquido)} anos.`, { total: true })],
    nota: `No país, o aluguel comercial rende em média ${pc(RENDE_NO_PAIS.pct)} ao ano antes dos custos (FipeZAP, ${RENDE_NO_PAIS.quando}). É o que um investidor vai comparar.`,
  };
}

/** Quem consegue pagar: o faturamento que cada negócio precisa ter para este aluguel caber. */
function quemPaga(a, im) {
  return {
    id: 'quem', titulo: 'Que negócio consegue pagar',
    linhas: NEGOCIOS[soSala(im) ? 'sala' : galpao(im) ? 'galpao' : 'loja'].map((n) => { const g = reguaDoRamo(n); return linha(g.label, Math.round(a.ref / g.teto * 100), `Precisa faturar isso por mês, para o aluguel pesar até ${g.teto}%.`); }),
    nota: `Os percentuais são uma régua de mercado, não uma medida de ${im.cidade || 'Anápolis'}. Peça o faturamento do interessado antes de aceitar.`,
  };
}

const ALUGA = { sim: ['Vender rende mais que alugar', 'nao'], nao: ['Vale a pena alugar', 'sim'], depende: ['Depende do que você espera dele', 'depende'] };
function alugarDono(v, a, d, pf, im, comercial) {
  const r = rendaAnual(a, d), c = v && venderOuAlugar(v, aluguelDe(0, a), sobraDaVenda(v, d, pf, im).valor, d);
  const linhas = [linha('Aluguel em 12 meses', r.bruto, `${rs(a.ref)} por mês, sem condomínio e IPTU.`), linha('Tempo vago', -r.perde, `${pc(r.vago)} do ano sem inquilino.`), linha('Administração', -r.custo, `${pc(r.adm)} do que entra.`),
    linha('Sobra por ano', r.liquido, 'Antes do imposto de renda.', { total: true })];
  const [resposta, tom] = c ? ALUGA[c.vende] : ['Quanto pedir e quanto sobra', 'depende'];
  return {
    principal: a, pergunta: 'Vale a pena alugar?', assunto: 'preço de venda',
    veredito: { resposta, tom, frase: !c ? (soSala(im) ? 'Ainda não temos preço de venda de sala, por isso o estudo não compara com vender.' : 'Falta o preço de venda para dizer se vender rende mais.') : c.vende === 'sim' ? 'O dinheiro da venda aplicado rende mais que este aluguel. Alugar compensa se você não quer se desfazer dele.' : c.vende === 'nao' ? 'O aluguel, com uma valorização comum, rende mais que vender e aplicar.' : 'As duas contas ficam perto. Aluga quem quer manter o imóvel.' },
    resposta: { rotulo: 'Peça por mês', valor: a.anunciar, frase: `É a referência de ${rs(a.ref)} com ${pc(a.desc * 100, 0)} de margem para negociar.` },
    numeros: [['Fechar perto de', a.ref, 'a referência da pesquisa'], ['Não baixar de', a.min, 'o mínimo da faixa']],
    secoes: [{ id: 'sobra', titulo: 'Quanto sobra em um ano', linhas, nota: pf ? 'O aluguel entra na tabela mensal do imposto de renda. Quem aluga quatro imóveis ou mais, com receita anual alta, pode pagar também o novo imposto sobre consumo a partir de 2027. Confirme com o contador.'
      : 'O imposto depende do regime da empresa. A partir de 2027 entra o novo imposto sobre consumo. Confirme com o contador.' }, comercial && quemPaga(a, im), c && c.secao],
    checar: comercial ? ['Que atividades a Prefeitura permite no endereço.', 'Prazo: contrato de cinco anos dá ao inquilino direito a pedir renovação.', 'Carência para a obra e o que fica no imóvel.', 'Garantia: fiador, seguro ou caução, só uma delas.']
      : ['Garantia: fiador, seguro ou caução, só uma delas.', 'Vistoria com fotos antes de entregar a chave.', 'Reajuste e prazo escritos no contrato.', pf ? 'Quem paga condomínio, IPTU e reparos.' : 'Quem assina pela empresa, pelo contrato social.'],
  };
}

// ── Comprar: o custo por mês, com a proposta do banco que o cliente trouxe ──

/** Parcela fixa (Price) da proposta do banco. Sem taxa e prazo, a compra é tratada como à vista. */
function compraPorMes(valor, d, im) {
  const itbi = ITBI[semAcento(im.cidade)], imposto = itbi ? Math.round(valor * itbi / 100) : 0;
  const taxa = num(d.taxa), meses = Math.round(num(d.prazo) * 12), financia = taxa && meses ? Math.max(0, valor - num(d.entrada)) : 0;
  const i = (1 + taxa / 100) ** (1 / 12) - 1, parcela = financia ? Math.round(financia * i / (1 - (1 + i) ** -meses)) : 0, entrada = valor - financia, fixo = num(d.condominio) + num(d.iptu) / 12;
  // O que não volta: os juros do banco e o que a entrada deixa de render. O resto da parcela vira imóvel.
  const juros = Math.round(financia * i), deixa = Math.round((entrada + imposto) * num(d.selic) / 1200);
  return { valor, itbi, imposto, taxa, meses, financia, parcela, entrada, fixo: Math.round(fixo), juros, deixa, some: juros + deixa };
}

/** Comprar ou pagar aluguel, na mesma régua: o dinheiro que não volta em cada caminho. */
function comprarOuAlugar(c, aluguel, d) {
  if (!aluguel || !aluguel.ref || !num(d.selic)) return null;
  const empate = (x) => (c.some - x) * 1200 / c.valor, e = empate(aluguel.ref);
  return { compra: resiste((x) => comparaAlta(empate(x), d.classe), aluguel), empate: e };
}

function tabelaDoMes(c, aluguel, o, titulo, d) {
  const linhas = [
    c.financia ? { nome: 'Parcela do banco', valores: [c.parcela, null], como: `${rs(c.financia)} em ${c.meses / 12} anos, a ${pc(c.taxa, 2)} ao ano. Sem seguro e sem TR.` } : null,
    { nome: 'Aluguel', valores: [null, aluguel.ref], como: aluguel.de[0].toUpperCase() + aluguel.de.slice(1) + '.' },
    c.fixo ? { nome: 'Condomínio e IPTU', valores: [c.fixo, c.fixo], como: 'O inquilino costuma pagar os dois.' } : null,
    c.financia ? { nome: 'Sai do bolso', valores: [c.parcela + c.fixo, aluguel.ref + c.fixo] } : null,
    { nome: 'Custo real', valores: [c.some + c.fixo, aluguel.ref + c.fixo], total: true, como: `É o dinheiro que não volta. Na compra: ${c.juros ? `${rs(c.juros)} de juros no primeiro mês e ` : ''}${rs(c.deixa)} que ${c.financia ? 'a entrada' : 'o dinheiro'} deixa de render na Selic, antes do imposto. ITBI e cartório são pagos uma vez e ficam fora.` },
  ].filter(Boolean);
  return { id: 'mes', titulo, colunas: ['Comprar', 'Alugar'], linhas, nota: o && `Para a compra empatar, o imóvel ${alta(o.empate)}. ${reguaAlta(d.classe)}` };
}

const separar = (c, im, frase) => {
  const linhas = [linha('Imóvel', c.valor, frase)];
  if (c.itbi) linhas.push(linha('ITBI', c.imposto, `${pc(c.itbi)} em ${im.cidade}, conferido em ${ITBI_CONFERIDO}. A Prefeitura pode usar outra base.`));
  if (c.financia) linhas.push(linha('O banco paga', -c.financia, `${rs(c.entrada)} de entrada.`));
  if (c.itbi || c.financia) linhas.push(linha('Tenha em mãos', c.valor + c.imposto - c.financia, 'Mais escritura e registro: peça o orçamento no cartório.', { total: true }));
  return { id: 'custo', titulo: 'Quanto separar', linhas, nota: c.itbi ? null : `O ITBI de ${im.cidade} ainda não foi conferido. Pergunte na Prefeitura; escritura e registro, no cartório.` };
};

function comprar(v, a, d, pf, im) {
  const lote = !(im.partes || []).length, pede = num(d.pedido), pedido = contraPedido(pede, v), alvo = pede && pede < v.ref ? pede : v.ref, renda = num(d.renda);
  // Quem pede menos que o mínimo da faixa não pode receber uma oferta maior que o pedido.
  const comeca = Math.min(v.min, arredondar(alvo * 0.9)), c = compraPorMes(alvo, d, im), aluguel = aluguelDe(d.aluguelHoje, a, 'o que você paga hoje'), o = comprarOuAlugar(c, aluguel, d);
  const peso = c.parcela && renda ? c.parcela / renda * 100 : 0;
  const preco = !pede ? 'depende' : pede > v.max ? 'nao' : pedido.dif > 0.05 || pedido.dif < -0.15 ? 'depende' : 'sim', cabe = !peso ? null : peso <= 30 ? 'sim' : 'nao';
  const contas = [
    { nome: 'O preço', tom: preco, texto: pedido ? pedido.frase : `Vale até ${rs(v.ref)}. Diga quanto pedem para comparar.` },
    { nome: 'A parcela', tom: cabe || 'depende', texto: cabe ? `${rs(c.parcela)} por mês, ${pc(peso, 0)} da renda. ${cabe === 'sim' ? 'Cabe.' : 'Os bancos costumam parar em 30%.'}` : c.parcela ? `${rs(c.parcela)} por mês. Falta a renda para dizer se cabe.` : 'Falta a proposta do banco: entrada, taxa e prazo.' },
    !lote && { nome: 'Contra o aluguel', tom: o ? o.compra : 'depende', soEquipe: o && !aluguel.firme, texto: !o ? 'Falta um aluguel para comparar.' : `Para a compra empatar com o aluguel, o imóvel ${alta(o.empate)}.${aluguel.firme ? '' : ` ${DUVIDOU} ${o.compra === 'depende' ? 'pode mudar' : 'é a mesma'}.`}` },
  ].filter(Boolean);
  const veredito = preco === 'nao' ? { resposta: 'Por esse preço, não', tom: 'nao', frase: `Acima de ${rs(v.max)} ele custa mais que os melhores do bairro. Vale por até ${rs(v.ref)}.` }
    : cabe === 'nao' ? { resposta: 'Ainda não', tom: 'nao', frase: `${preco === 'sim' ? 'O preço está bom, mas a' : 'A'} parcela passa de 30% da renda. Aumente a entrada ou procure um imóvel mais barato.` }
      : pedido && pedido.dif > 0.05 ? { resposta: 'Só se baixar', tom: 'depende', frase: `Vale por até ${rs(v.ref)}. Pedem ${rs(pede - v.ref)} a mais.` }
        : pedido && pedido.dif < -0.15 ? { resposta: 'Barato demais: confira', tom: 'depende', frase: 'O preço está bem abaixo do bairro. Descubra o motivo antes do sinal.' }
          : !pede ? { resposta: `Vale por até ${rs(v.ref)}`, tom: 'depende', frase: 'Com o preço pedido, a resposta fica completa.' }
            : o && o.compra === 'nao' && aluguel.firme ? { resposta: 'Vale para morar, não para investir', tom: 'depende', frase: 'O preço está bom. Mas, só pelo dinheiro, alugar um parecido custa menos.' }
              : { resposta: 'Vale a pena comprar', tom: 'sim', frase: `O preço está bom${cabe ? ' e a parcela cabe na renda' : ''}.` };
  return {
    principal: v, pergunta: 'Vale a pena comprar?', assunto: 'aluguel', veredito: { ...veredito, contas, indicio: o && !aluguel.firme && o.compra === 'nao' && veredito.tom === 'sim' ? 'pelos anúncios, alugar um parecido custa menos por mês. Vale para morar, não para investir.' : null },
    resposta: { rotulo: 'Pague até', valor: v.ref, frase: `Comece a conversa em ${rs(comeca)}. Acima da referência, só se o imóvel for melhor que os parecidos.` },
    numeros: [['Primeira oferta', comeca, 'para abrir a conversa'], ['Teto do bairro', v.max, 'só para imóvel acima da média']],
    secoes: [separar(c, im, alvo === v.ref ? 'Pela referência da pesquisa.' : 'Pelo preço pedido, que está abaixo da referência.'), o && { soEquipe: !aluguel.firme, ...tabelaDoMes(c, aluguel, o, 'Comprar ou alugar, por mês', d) }],
    checar: lote ? ['Matrícula: dono, dívidas e penhoras.', 'Medidas do lote no local, iguais às da matrícula.', 'O que a Prefeitura deixa construir ali.', 'IPTU sem atraso, e água, luz e esgoto na rua.']
      : pf ? ['Matrícula: dono, dívidas e penhoras.', 'Certidões de quem vende.', 'IPTU e condomínio sem atraso.', 'Construção averbada, se for financiar.']
      : ['Matrícula: dono, dívidas e penhoras.', 'Certidões de quem vende.', 'Construção averbada, se for financiar.', 'Com o contador: em nome de qual empresa comprar.'],
  };
}

// ── Onde alugar: o mesmo imóvel em vários bairros ──────────────────────────

function ondeAlugar(bairros, d, pf) {
  const pode = num(d.orcamento), l = bairros.map((b) => ({ bairro: b.bairro, p: preco(b.aluguel), n: b.aluguel && b.aluguel.construido ? b.aluguel.construido.n : 0 }));
  const com = l.filter((x) => x.p).sort((x, y) => x.p.ref - y.p.ref), sem = l.filter((x) => !x.p);
  if (!com.length) return null;
  const cabe = (x) => !pode || x.p.ref <= pode, servem = com.filter(cabe), firmes = com.every((x) => x.p.firme), um = com[0];
  // Se a faixa do segundo começa antes da referência do primeiro, os dois custam praticamente o mesmo.
  const empate = com[1] && com[1].p.min <= um.p.ref, melhor = servem[servem.length - 1];
  const veredito = com.length === 1 ? { resposta: cabe(um) ? `Pague até ${rs(um.p.ref)} por mês` : 'Não cabe no orçamento', tom: cabe(um) ? 'sim' : 'nao', frase: `É a referência em ${um.bairro}. Para saber onde alugar, compare com outros bairros.` }
    : !servem.length ? { resposta: 'Nenhum cabe no orçamento', tom: 'nao', frase: `O mais barato é ${um.bairro}, perto de ${rs(um.p.ref)}. Procure um imóvel menor ou outro bairro.` }
      : { resposta: pode ? `Cabe em ${servem.length} de ${com.length} bairros` : `O mais barato é ${um.bairro}`, tom: servem.length ? 'sim' : 'nao',
        frase: `${pode && melhor !== um ? `${melhor.bairro} é o mais caro que cabe, e ${um.bairro} é o mais barato.` : pode ? `Só ${um.bairro} cabe.` : 'Veja quanto muda de um para outro.'}${empate ? ` Entre ${um.bairro} e ${com[1].bairro}, os preços se misturam: escolha pelo imóvel.` : ''}` };
  const alvo = melhor || um;
  return {
    principal: { ...alvo.p, firme: firmes, motivo: firmes ? 'Os aluguéis dos bairros comparados estão firmes.' : 'O aluguel ainda não está firme em todos os bairros comparados. Use para ter uma ideia.' }, pergunta: 'Onde alugar?', veredito,
    resposta: { rotulo: `Em ${alvo.bairro}, pague até`, valor: alvo.p.ref, frase: `Comece a conversa em ${rs(Math.min(alvo.p.min, arredondarAluguel(alvo.p.ref * 0.9)))}. Acima disso, só se o imóvel for melhor que os parecidos.` },
    numeros: [['Mais barato', um.p.ref, um.bairro], ['Mais caro', com[com.length - 1].p.ref, com[com.length - 1].bairro]],
    secoes: [{ id: 'bairros', titulo: 'O mesmo imóvel em cada bairro', linhas: com.map((x) => linha(x.bairro, x.p.ref, `De ${rs(x.p.min)} a ${rs(x.p.max)}${x.n ? `, com ${x.n} anúncios` : ''}.${pode ? (cabe(x) ? ' Cabe.' : ` Passa ${rs(x.p.ref - pode)}.`) : ''}`)),
      nota: `${sem.length ? `Sem anúncios que bastem: ${sem.map((x) => x.bairro).join(', ')}. ` : ''}Some condomínio e IPTU. A conta compara preço, não segurança, escola ou distância do trabalho.` }],
    checar: pf ? ['Vistoria com fotos antes de assinar.', 'Só uma garantia pode ser exigida.', 'Quem paga condomínio, IPTU e reparos.', 'Multa e prazo para sair antes.']
      : ['Quem vai morar, e se o contrato permite.', 'Só uma garantia pode ser exigida.', 'Quem paga condomínio, IPTU e reparos.', 'Quem assina pela empresa, pelo contrato social.'],
  };
}

// ── Comercial: comprar ou alugar este ponto ────────────────────────────────

/** Quantos, em faixa: é o que o PDF e o Histórico podem levar do Google. */
const FAIXAS = { nenhum: 0, 'de 1 a 4': 1, 'de 5 a 9': 5, '10 ou mais': 10 };
const faixaDe = (n) => (n === 0 ? 'nenhum' : n <= 4 ? 'de 1 a 4' : n <= 9 ? 'de 5 a 9' : '10 ou mais');
/** A nossa leitura do movimento em volta, pelos mesmos cortes da nota de pontoComercial.js. */
const MOVIMENTO = { forte: 1, medio: 1, fraco: 1 };
/** Do mapa contado agora, só o que dá para guardar. */
const faixasDoMapa = (m) => (m && m.em500m ? { em500m: faixaDe(m.em500m.total), em1km: m.em1km ? faixaDe(m.em1km.total) : null, ...(m.movimento in MOVIMENTO ? { movimento: m.movimento } : {}) } : null);
/** As faixas guardadas voltam no formato do mapa, sem nome nenhum. Valor desconhecido não entra. */
function mapaDasFaixas(f) {
  if (!f || !(f.em500m in FAIXAS)) return null;
  const x = (faixa) => ({ total: FAIXAS[faixa], faixa, top: [] });
  return { em500m: x(f.em500m), em1km: f.em1km in FAIXAS ? x(f.em1km) : null, movimento: f.movimento in MOVIMENTO ? f.movimento : null };
}

/**
 * Concorrentes na região. São duas fontes, com regras diferentes:
 *   mapa    contagem do Google. Nome e nota só aparecem na tela, com o crédito; não se guardam nem vão ao PDF (termos do Google Maps).
 *   visita  lista feita pela equipe, ou vinda de mapa aberto com crédito em `fonte`: [{ nome, distancia, obs }]. Pode ir ao PDF.
 * Sem nenhuma das duas, a parte fica pendente: nada é inventado.
 */
function entorno(m, visita, ramo) {
  const titulo = 'Concorrentes na região', conta = m && m.em500m ? m : null, lista = ((visita && visita.lista) || []).slice(0, 12).map((x) => ({ nome: String(x.nome || '').slice(0, 80), distancia: num(x.distancia), obs: String(x.obs || '').slice(0, 120) })).filter((x) => x.nome);
  const vista = contarConcorrentes(visita, null);
  if (!conta && !lista.length && !vista) return { id: 'entorno', titulo, pendente: true, soEquipe: true, texto: 'Ainda ninguém contou. A equipe anota numa visita, e o Google conta quando estiver ligado.' };
  const perto = conta && conta.em500m, longe = conta && conta.em1km, n = Math.max(conta ? perto.total : 0, vista ? FAIXAS[vista] : lista.filter((x) => x.distancia <= 500).length);
  return {
    id: 'entorno', titulo, visita: lista, fonte: lista.length || vista ? String((visita && visita.fonte) || 'Visita da equipe').slice(0, 80) : null,
    soTela: conta ? (perto.top || []).slice(0, 5) : [],
    linhas: conta ? [{ nome: 'A até 500 metros', numero: perto.faixa || `${n}${conta.capado500 ? ' ou mais' : ''}`, papel: faixaDe(n), como: 'Contados pelo Google Maps.' }, longe && { nome: 'A até 1 km', numero: longe.faixa || `${longe.total}${conta.capado1k ? ' ou mais' : ''}`, papel: faixaDe(longe.total), como: 'Com os de cima.' }].filter(Boolean) : vista ? [{ nome: 'A até 500 metros', numero: vista, como: 'Contados pela equipe, a pé.' }] : null,
    nota: n === 0 ? `Nenhum concorrente de ${ramo || 'mesmo ramo'} por perto. Pode ser espaço livre ou falta de procura: converse com os vizinhos.` : n >= 10 ? 'A região já está tomada. Só com um diferencial muito claro.' : n >= 5 ? 'É uma região disputada. Precisa de um diferencial claro.' : 'Há procura, e a região ainda não está tomada. Visite os mais próximos antes de decidir.',
  };
}

/**
 * Quanto o negócio precisa vender para o aluguel, ou o custo da compra, caber.
 * @param sim  só em "este ponto é bom?": { fature }, o faturamento com que a resposta é sim, ou null se nenhum resolve
 */
function cabeNoNegocio(paga, d, oque, sim) {
  const ticket = num(d.ticket), fatura = num(d.faturamento), g = reguaDoRamo(d.ramo), minimo = faturaPara(paga, g.teto), folga = faturaPara(paga, g.saudavel), peso = fatura ? pesoDe(paga, fatura) : 0;
  const alvo = (sim && sim.fature) || minimo, clientes = ticket ? Math.ceil(alvo / ticket / DIAS_ABERTO) : 0, quem = !sim ? 'são' : sim.fature ? 'o sim pede' : 'só o custo caber pede';
  return {
    peso, tom: !peso ? 'depende' : peso <= g.saudavel ? 'sim' : peso <= g.teto ? 'depende' : 'nao', teto: g.teto, minimo, clientes,
    secao: { id: 'cabe', titulo: 'O custo cabe no negócio?',
      linhas: sim ? [linha('Faturando, no limite', minimo, `${oque.replace(/^./, (x) => x.toUpperCase())}: ${g.teto}% do que entra. Só dá sim se nenhum outro ponto apertar.`), linha('Faturando, com folga', folga, `Aí pesa ${g.saudavel}%. Dá sim com até ${FRACOS_COM_FOLGA === 2 ? 'dois' : FRACOS_COM_FOLGA} pontos que apertam.`)]
        : [linha('Fature ao menos', minimo, `Para ${oque} pesar até ${g.teto}% do que entra por mês.`), linha('Melhor se faturar', folga, `Aí pesa ${g.saudavel}%, e sobra folga.`)],
      nota: `${clientes ? `Com venda média de ${rs(ticket)}, ${quem} ao menos ${n0(clientes)} clientes por dia, em ${DIAS_ABERTO} dias abertos no mês. ` : ''}${fatura ? `Hoje o negócio fatura ${rs(fatura)}, e o custo pesaria ${pc(peso)}. ` : ''}Os percentuais são uma régua de mercado para ${g.reconhecido ? g.label.toLowerCase() : 'comércio em geral'}, não uma medida de ${d.cidade || 'Anápolis'}.` },
  };
}

const usoDe = (im) => ((im.partes || [])[0] || {}).uso || null;
/** O que a equipe anotou no local, por extenso. */
function visitaNoPapel(visita, ramo, uso, perfil) {
  const v = visita || {}, o = opcoesDaVisita(ramo, uso), l = [['movimento', 'Movimento em 10 minutos'], ['parar', perfil === 'carga' ? 'Caminhão' : 'Onde parar'], ['entrar', 'Entrada']].filter(([k]) => o[k] && v[k]).map(([k, nome]) => { const [curto, ...resto] = o[k][v[k]].split(':'); return { nome, numero: resto.length ? curto : { facil: 'Fácil', dificil: 'Difícil', nao: 'Não dá' }[v[k]], como: resto.length ? `${resto.join(':').trim().replace(/^./, (x) => x.toUpperCase())}.` : `${curto}.` }; });
  if (!l.length) return null;
  const quando = dataDaVisita(v.quando);
  return { id: 'visita', titulo: 'O que vimos no ponto', linhas: l, nota: `Visita da equipe${quando ? ` em ${quando}` : ''}. ${o.movimento && v.movimento ? 'A contagem é de 10 minutos, num dia só.' : 'Foi num dia só.'} Volte em outro dia e horário antes de assinar.` };
}

/** A regra que dá o sim ou não, à vista de quem lê. */
const REGRA = (g, perfil, concorre) => ({
  id: 'regra', titulo: 'A regra do sim e do não',
  linhas: [{ nome: 'Custo no faturamento', numero: `${g.saudavel}% e ${g.teto}%`, como: `Até ${g.saudavel}% é bom, até ${g.teto}% aperta, acima disso é não. É a régua de ${g.reconhecido ? g.label.toLowerCase() : 'comércio em geral'}.` },
    concorre && { nome: 'Concorrentes a 500 metros', numero: '10', como: 'De 1 a 4 é bom. Nenhum, ou de 5 a 9, aperta. 10 ou mais é não.' },
    perfil === 'rua' && { nome: 'Movimento em 10 minutos', numero: '10 e 30', como: 'De 30 pessoas ou 100 carros para cima é forte. Menos de 10 pessoas e de 40 carros é fraco, e é não.' },
    { nome: 'Chegar e entrar', numero: '', como: perfil === 'carga' ? 'Se o caminhão não entra, é não.' : perfil === 'rua' ? 'Sem onde parar é não, a menos que o movimento seja forte.' : 'Sem onde parar é não, porque o cliente vem com hora marcada.' }].filter(Boolean),
  nota: `Um não já basta para a resposta ser não. Com o custo folgado, o ponto aguenta até ${FRACOS_COM_FOLGA === 2 ? 'dois' : FRACOS_COM_FOLGA} pontos que apertam. Com o custo no limite, nenhum. ${perfil === 'rua' ? '' : 'Para este ramo, quem passa na rua não pesa. '}Esses cortes são uma regra da Bens, não uma medida de Anápolis.`,
});

/** Quando a resposta não vira sim com nenhum faturamento, ou ainda falta dado, o número é só o do custo. */
const SO_CUSTO = 'Só pelo custo, fature';
const junta = (l) => (l.length < 2 ? l.join('') : `${l.slice(0, -1).join(', ')} e ${l[l.length - 1]}`);

/** Este ponto é bom para o negócio? Sim ou não, para quem quer alugar. */
function locar(a, d, im, mapa, visita) {
  const pede = num(d.aluguelPedido), fixo = Math.round(num(d.condominio) + num(d.iptu) / 12);
  if (!pede && !a) return null;
  const soma = `Aluguel${num(d.condominio) && num(d.iptu) ? ', condomínio e IPTU' : num(d.condominio) ? ' e condomínio' : ' e IPTU'}`, r = avaliarPonto({ aluguel: pede, fixo, soma, faturamento: d.faturamento, ramo: d.ramo, uso: usoDe(im), anuncios: a, visita, mapa }), g = r.regua, usa = pede || a.ref, cabe = cabeNoNegocio(usa + fixo, d, fixo ? soma.replace('Aluguel', 'aluguel') : 'o aluguel', { fature: r.fature });
  const faltas = [!String(d.ramo || '').trim() && 'o ramo do negócio', ...r.faltas].filter(Boolean), responde = r.resposta !== 'falta' && !!String(d.ramo || '').trim(), sim = r.resposta === 'sim';
  const ruins = r.itens.filter((x) => x.conta && x.tom === 'nao'), apertam = r.itens.filter((x) => x.conta && x.tom === 'depende'), bons = r.itens.filter((x) => x.conta && x.tom === 'sim');
  const CURTO = { custo: ['o custo cabe no negócio', 'o custo fica no limite', 'o custo passa do limite'], aluguel: ['o aluguel está no preço do bairro', 'o aluguel está acima da referência', 'o aluguel passa do topo do bairro'], concorrentes: ['há procura sem excesso de concorrentes', 'a concorrência pede cuidado', 'há concorrentes demais'], movimento: ['o movimento é forte', 'o movimento é médio', 'o movimento é fraco'], chegada: r.perfil === 'carga' ? ['o caminhão chega fácil', 'o acesso é difícil', 'o caminhão não entra'] : ['o cliente chega fácil', 'chegar é difícil', 'o cliente não tem onde parar'] };
  const diga = (l, i) => junta(l.map((x) => CURTO[x.id][i])), frase = (t) => `${t.replace(/^./, (x) => x.toUpperCase())}.`, soPreco = !sim && r.ate && r.ate < pede;
  const muda = !responde || sim ? null : r.faltas.length ? (ruins.every((x) => x.id === 'custo') ? (r.cabeAte ? `Só para caber no limite, o aluguel teria de cair para ${rs(r.cabeAte)}. Falta a visita para saber se aí vale.` : 'Com esse faturamento, nenhum aluguel cabe.') : 'O resto ainda não foi visto, mas isso já basta.') : soPreco ? `Por até ${rs(r.ate)} por mês, a resposta passa a ser sim.${r.ate < pede * 0.6 ? ' É muito abaixo do pedido: vale procurar outro ponto.' : ''}` : ruins.some((x) => x.visita || !['custo', 'aluguel'].includes(x.id)) ? 'Baixar o aluguel não resolve: o problema é o lugar. Procure outro ponto.' : 'Baixar o aluguel não resolve, porque os outros pontos também apertam.';
  const veredito = !responde ? { resposta: 'Ainda não dá para dizer', tom: 'depende', frase: `Falta ${junta(faltas)}.` }
    : sim ? { resposta: 'Sim, este ponto é bom', tom: 'sim', frase: `${frase(diga(bons, 0))}${apertam.length ? ` Atenção: ${diga(apertam, 1)}.` : ''}` }
      : { resposta: soPreco || (r.faltas.length && r.cabeAte && ruins.every((x) => x.id === 'custo')) ? 'Não, por esse aluguel' : 'Não, este ponto não é bom', tom: 'nao', frase: `${frase(ruins.length ? diga(ruins, 2) : diga(apertam, 1))} ${muda}` };
  const contas = r.itens.map(({ nome, tom, texto, soEquipe, cliente }) => ({ nome, tom: tom === 'falta' ? 'depende' : tom, falta: tom === 'falta', texto, soEquipe: !!soEquipe || tom === 'falta', ...(cliente ? { cliente } : {}) }));
  const justo = pede && a ? contraPedido(pede, a) : null, regiao = entorno(mapa, visita, d.ramo), ate = r.ate;
  return {
    principal: { firme: responde, motivo: responde ? `A resposta usa o aluguel pedido e o faturamento informado${r.faltas.length ? '' : ', com o que foi visto no local'}.` : 'Com o que há hoje, um sim ou um não seria palpite.' }, assunto: 'aluguel do bairro', pergunta: 'Este ponto é bom para o negócio?', soFaltaVisita: r.soFaltaVisita && !!String(d.ramo || '').trim(), lugarRuim: ruins.some((x) => !['custo', 'aluguel'].includes(x.id)), certeza: responde ? 'firme' : 'falta',
    veredito: { ...veredito, escolha: responde ? r.resposta : null, contas },
    resposta: soPreco && responde ? { rotulo: 'Vale por até', valor: ate, frase: 'É o maior aluguel em que a resposta passa a ser sim. Use na negociação.' } : pede ? { rotulo: 'Pedem', valor: pede, frase: sim ? `Neste ponto, o negócio aguenta até ${rs(ate)}. É o teto, não um motivo para pagar mais.` : muda || 'A resposta sai quando os dados estiverem completos.' } : { rotulo: 'Aluguel no bairro', valor: a.ref, frase: 'Pelos anúncios. Diga quanto pedem por este.' },
    numeros: [...(soPreco && responde ? [['Pedem', pede, '']] : sim && responde ? [['Aguenta até', ate, '']] : []), r.fature ? ['Fature ao menos', r.fature, 'por mês'] : [SO_CUSTO, cabe.minimo, 'por mês']],
    perfil: r.perfil,
    secoes: [cabe.secao, visitaNoPapel(visita, d.ramo, usoDe(im), r.perfil), semDisputa(d.ramo) ? null : regiao,
      justo && { id: 'justo', titulo: 'O aluguel pedido está justo?', soEquipe: !a.firme, texto: justo.frase }, REGRA(g, r.perfil, !semDisputa(d.ramo))],
    limites: 'A resposta segue uma regra da Bens e o que o cliente informou. Não garante venda nem lucro.',
    checar: ['Certidão de uso do solo para a atividade, na Prefeitura, antes do sinal.', 'Alvará e bombeiros: o que falta e quem paga.', 'Carência para a obra, e o que fica no imóvel na saída.', 'Contrato de cinco anos dá direito a pedir renovação.'],
  };
}

function ponto(v, a, d, pf, im, mapa, visita) {
  const pede = num(d.pedido), pedeMes = num(d.aluguelPedido), valor = pede || (v && v.ref), aluguel = aluguelDe(pedeMes, a, 'o que estão pedindo');
  if (!valor || !aluguel) return null;
  const c = compraPorMes(valor, d, im), o = comprarOuAlugar(c, aluguel, d), firme = !!(pede || v.firme) && aluguel.firme;
  if (!o) return null;
  const compra = o.compra === 'sim', cabe = cabeNoNegocio(compra ? c.some : aluguel.ref, d, compra ? 'o custo de comprar' : 'o aluguel');
  const melhor = { sim: 'Comprar', nao: 'Alugar', depende: 'Empate' }[o.compra], naoCabe = cabe.tom === 'nao', maximo = num(d.faturamento) * cabe.teto / 100;
  const justo = [pede && v && { nome: 'Preço de venda', ...contraPedido(pede, v) }, pedeMes && a && { nome: 'Aluguel', ...contraPedido(pedeMes, a) }].filter(Boolean), veio = !!pede && !!pedeMes;
  const regiao = entorno(mapa, visita, d.ramo), local = locar(a, { ...d, aluguelPedido: aluguel.ref }, im, mapa, visita), bom = local.veredito.escolha, avisa = aluguel.firme && local.lugarRuim && !naoCabe;
  const contas = [
    { nome: 'O ponto é bom para alugar?', tom: bom || 'depende', soEquipe: !bom || !aluguel.firme, falta: !bom, texto: `${local.veredito.resposta}. ${local.veredito.frase}` },
    { nome: 'Comprar ou alugar', tom: o.compra === 'depende' ? 'depende' : 'sim', texto: `Por mês, não voltam ${rs(c.some)} na compra e ${rs(aluguel.ref)} no aluguel. Para a compra empatar, o imóvel ${alta(o.empate)}.` },
    { nome: 'O custo no negócio', tom: cabe.tom, texto: cabe.peso ? `Pesa ${pc(cabe.peso)} do faturamento. Para o ramo, até ${cabe.teto}%.` : `Precisa faturar ao menos ${rs(cabe.minimo)} por mês. Diga quanto fatura para comparar.` },
    ...justo.map((x) => ({ nome: x.nome, tom: x.dif > 0.05 ? 'depende' : 'sim', texto: x.frase, soEquipe: !(x.nome === 'Aluguel' ? a : v).firme })),
{ nome: 'Concorrentes', tom: 'depende', soEquipe: !!regiao.pendente, texto: regiao.pendente ? 'Ainda não contados.' : regiao.linhas ? `${regiao.linhas[0].numero.replace(/^./, (x) => x.toUpperCase())} do mesmo ramo a até 500 metros.` : `${regiao.visita.length} vistos na visita.`, papel: regiao.linhas && regiao.linhas[0].papel ? `${regiao.linhas[0].papel.replace(/^./, (x) => x.toUpperCase())} do mesmo ramo a até 500 metros.` : null },
  ];
  return {
    principal: { firme, motivo: firme ? (veio ? 'A conta usa os preços que o cliente trouxe.' : 'Os preços usados na conta estão firmes.') : 'O preço do bairro ainda não está firme. Com o preço e o aluguel que estão pedindo, a conta não depende dele.', aluga: true }, assunto: 'preço do bairro',
    pergunta: 'Comprar ou alugar este imóvel?',
    veredito: { ...(avisa ? { resposta: 'Nenhum dos dois: o ponto não é bom', tom: 'nao', frase: local.veredito.frase }
      : naoCabe ? { resposta: 'Nenhum dos dois, por esse preço', tom: 'nao', frase: compra ? 'Mesmo comprando, o custo passa do que o negócio aguenta.' : `O aluguel pesaria ${pc(cabe.peso)} do faturamento. Só cabe por até ${rs(arredondarAluguel(maximo))}.` }
      : o.compra === 'depende' ? { resposta: 'Os dois custam quase o mesmo', tom: 'depende', frase: 'Compra quem vai ficar muitos anos no ponto. Aluga quem precisa do dinheiro no caixa.' }
        : { resposta: compra ? 'Vale mais comprar' : 'Vale mais alugar', tom: 'sim', frase: compra ? (c.some <= aluguel.ref ? 'O dinheiro que não volta na compra é menor que o aluguel.' : `A compra custa ${rs(c.some - aluguel.ref)} a mais por mês, mas empata se o imóvel valorizar só ${pc(o.empate)} ao ano.`) : `A compra custa ${rs(c.some - aluguel.ref)} a mais por mês, e a entrada fica no caixa do negócio.` }), escolha: melhor, contas },
    resposta: compra ? { rotulo: 'Custo real de comprar', valor: c.some + c.fixo, frase: 'O dinheiro que não volta: juros, o que a entrada deixa de render, condomínio e IPTU.' } : { rotulo: 'Custo real de alugar', valor: aluguel.ref + c.fixo, frase: c.fixo ? 'Aluguel, condomínio e IPTU.' : 'Só o aluguel. Some condomínio e IPTU.' },
    numeros: [compra ? ['De alugar', aluguel.ref + c.fixo, ''] : ['De comprar', c.some + c.fixo, ''], ['Fature ao menos', cabe.minimo, 'por mês']],
    secoes: [{ soEquipe: !firme, ...tabelaDoMes(c, aluguel, o, 'O custo por mês', d) }, cabe.secao, visitaNoPapel(visita, d.ramo, usoDe(im), local.perfil), regiao,
      justo.length && { id: 'justo', titulo: 'O que pedem está justo?', soEquipe: justo.some((x) => !(x.nome === 'Aluguel' ? a : v).firme), texto: justo.map((x) => x.frase).join(' ') },
      separar(c, im, pede ? 'O preço pedido.' : 'Pela referência da pesquisa.')],
    checar: ['Certidão de uso do solo para a atividade, na Prefeitura, antes do sinal.', 'Alvará e bombeiros: o que falta e quem paga.', 'Se alugar: contrato de cinco anos dá direito a pedir renovação.', pf ? 'Se comprar: matrícula, dívidas e construção averbada.' : 'Se comprar: matrícula, dívidas e, com o contador, em nome de quem.'],
  };
}

/**
 * @param p.objetivo  vender, comprar, alugar, ponto (comprar ou alugar um imóvel comercial) ou locar (este ponto é bom para o negócio?)
 * @param p.lado      dono ou inquilino, só em alugar
 * @param p.pessoa    pf ou pj
 * @param p.venda, p.aluguel  resultados de amostragem.calcular, ou null
 * @param p.bairros   [{ bairro, aluguel }] para o inquilino que compara bairros
 * @param p.mapa      { em500m, em1km, capado500, capado1k }, de pontoComercial.js, ou null
 * @param p.visita    { lista: [{ nome, distancia, obs }], fonte, concorrentes, movimento, parar, entrar, quando }, ou null. Os valores estão em pontoBom.js
 * @param p.dados     o que o cliente informou: { pedido, aluguelPedido, aluguelHoje, proposta, pagou, renda, orcamento, entrada, taxa, prazo,
 *                    condominio (mês), iptu (ano), corretagem, administracao, vago, faturamento, ramo, ticket, selic }
 */
function montarEstudo(p = {}) {
  const objetivo = OBJETIVOS.includes(p.objetivo) ? p.objetivo : null, pf = p.pessoa !== 'pj', lado = p.lado === 'inquilino' ? 'inquilino' : 'dono', bairros = (Array.isArray(p.bairros) ? p.bairros : []).slice(0, MAX_BAIRROS);
  if (!objetivo) return { erro: 'Diga o que o cliente quer: comprar, vender ou alugar.' };
  const onde = objetivo === 'alugar' && lado === 'inquilino', v = preco(p.venda), a = preco(p.aluguel), base = objetivo === 'alugar' ? p.aluguel || (bairros[0] || {}).aluguel : p.venda || p.aluguel, im = (base && base.imovel) || {};
  const d = { ...(p.dados || {}), cidade: im.cidade, classe: ['ponto', 'locar'].includes(objetivo) ? 'comercial' : classeDe(im) }, classe = d.classe, comercial = classe === 'comercial', quem = { objetivo, lado: objetivo === 'alugar' ? lado : null, pessoa: pf ? 'pf' : 'pj', classe };
  const e = objetivo === 'locar' ? locar(a, d, im, p.mapa, p.visita) : objetivo === 'ponto' ? ponto(v, a, d, pf, im, p.mapa, p.visita) : onde ? ondeAlugar(bairros.length ? bairros : [{ bairro: im.bairro, aluguel: p.aluguel }], d, pf)
    : objetivo === 'alugar' ? a && alugarDono(v, a, d, pf, im, comercial) : v && (objetivo === 'vender' ? vender(v, a, d, pf, im, comercial) : comprar(v, a, d, pf, im));
  if (!e) {
    const faixa = base && base.valor;
    return { ...quem, pode: false, resposta: null, secoes: [], numeros: [], checar: [],
      motivo: objetivo === 'locar' ? 'Diga quanto pedem de aluguel por este ponto.' : objetivo === 'ponto' ? 'Diga quanto pedem pela compra e pelo aluguel. Os anúncios do bairro não bastam para completar a conta.'
        : faixa ? `Os anúncios dão só uma faixa, de ${rs(faixa.minimo)} a ${rs(faixa.maximo)}. Sem um preço, o estudo não responde.` : `Faltam anúncios parecidos ${objetivo === 'alugar' ? 'para alugar' : 'à venda'}. Inclua amostras à mão no Preço do imóvel.` };
  }
  const secoes = e.secoes.filter(Boolean).map((s) => ({ soEquipe: false, ...s })), falta = secoes.some((s) => s.soEquipe && !s.pendente);
  return {
    ...quem, titulo: { vender: 'Estudo para vender', comprar: 'Estudo para comprar', alugar: onde ? 'Onde alugar' : 'Estudo para alugar', ponto: 'Comprar ou alugar o ponto', locar: { sim: 'Ponto bom para alugar', nao: 'Ponto não indicado' }[e.veredito.escolha] || 'Ponto para alugar, sem resposta' }[objetivo], pergunta: e.pergunta, mensal: ['alugar', 'ponto', 'locar'].includes(objetivo), ...(objetivo === 'locar' ? { soFaltaVisita: e.soFaltaVisita } : {}),
    pode: e.principal.firme, motivo: `${e.principal.motivo}${e.principal.firme && falta ? ` O ${e.assunto} ainda não está firme e fica fora do papel do cliente.` : ''}`,
    veredito: { certeza: e.certeza || (e.principal.firme ? 'firme' : 'indicio'), ...e.veredito, contas: (e.veredito.contas || []).map((x) => ({ ...x, soEquipe: !!x.soEquipe })) },
    resposta: e.resposta, numeros: e.numeros.map(([rotulo, valor, nota]) => ({ rotulo, valor, nota })), secoes, checar: e.checar,
    fontes: fontesDe(e, secoes, d, im),
    limites: `${e.limites ? `${e.limites} ` : ''}Estudo por amostragem, com preços pedidos em anúncios e dados informados pelo cliente. Não é laudo de avaliação nem consultoria de imposto ou de investimento.`,
  };
}

/** De onde vieram as taxas e os índices que entraram na conta. */
function fontesDe(e, secoes, d, im) {
  const tem = (...ids) => secoes.some((s) => ids.includes(s.id)), l = [];
  if (tem('compara', 'mes') && num(d.selic)) l.push(`Selic de ${pc(d.selic, 2)} ao ano: Banco Central, taxa do dia do estudo.`);
  if (tem('compara', 'mes')) l.push(`Quanto os imóveis subiram: FipeZAP de ${SUBIU.quando}, média do país.`);
  if (tem('rende')) l.push(`Rendimento do aluguel comercial: FipeZAP de ${RENDE_NO_PAIS.quando}, média do país.`);
  if (tem('custo') && ITBI[semAcento(im.cidade)]) l.push(`ITBI de ${im.cidade}: notícia de ${ITBI_CONFERIDO}. Confirme na Prefeitura.`);
  if (tem('sobra') && num(d.pagou)) l.push('Imposto sobre o lucro da venda: Lei 13.259/2016.');
  if (tem('cabe', 'quem')) l.push('Peso do aluguel no faturamento: régua usada no mercado, por ramo.');
  return l;
}

/**
 * O estudo que sai da Bens: sem o que é só para a equipe e sem nada copiado do Google.
 * É o que o PDF do cliente e a área do cliente recebem.
 */
function paraCliente(s) {
  const semTela = ({ soTela, ...x }) => ({ ...x, linhas: x.linhas ? x.linhas.map(({ papel, ...l }) => (papel ? { ...l, numero: papel } : l)) : x.linhas });
  const { indicio, ...v } = s.veredito || {};
  return { ...s, motivo: undefined, veredito: { ...v, contas: (v.contas || []).filter((x) => !x.soEquipe || x.cliente).map(({ papel, cliente, ...x }) => ({ ...x, texto: cliente || papel || x.texto, soEquipe: false })) }, secoes: s.secoes.filter((x) => !x.soEquipe && !x.pendente).map(semTela) };
}
/** O que vai para o Histórico: tudo da conta, nada copiado do Google. */
const paraGuardar = (s) => ({ ...s, secoes: s.secoes.map(({ soTela, ...x }) => ({ ...x, linhas: x.linhas ? x.linhas.map((l) => (l.papel ? { ...l, numero: l.papel } : l)) : x.linhas })), ...(s.veredito ? { veredito: { ...s.veredito, contas: s.veredito.contas.map((x) => (x.papel ? { ...x, texto: x.papel } : x)) } } : {}) });

module.exports = { paraCliente, paraGuardar, faixasDoMapa, mapaDasFaixas, OBJETIVOS, MAX_BAIRROS, PADRAO, ITBI, impostoGanho, montarEstudo };
