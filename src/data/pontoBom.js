const { num, n0 } = require('./estatistica');
const { reguaDoRamo } = require('./viabilidadeAluguel');

/**
 * ESTE PONTO É BOM PARA O NEGÓCIO? SIM OU NÃO. Para quem quer alugar um imóvel comercial.
 *
 * Os cortes abaixo são uma REGRA DA BENS, não uma medida de Anápolis. O papel diz isso.
 * Tudo o que decide está nesta tabela, para corrigir num lugar só.
 *
 *   custo         aluguel, condomínio e IPTU sobre o faturamento    até o saudável do ramo: bom. Até o teto: aperta. Acima: não
 *   aluguel       o pedido contra os anúncios do bairro             até 5% acima da referência: bom. Até o topo da faixa: aperta. Acima: não
 *   concorrentes  do mesmo ramo, a até 500 m                        de 1 a 4: bom. Nenhum, ou de 5 a 9: aperta. 10 ou mais: não
 *   movimento     quem passa em 10 minutos, na hora do negócio      forte: bom. Médio: aperta. Fraco: não
 *   chegada       parar e entrar                                    fácil: bom. Difícil: aperta. Sem onde parar: não
 *
 * A resposta:
 *   qualquer "não"                          → não
 *   custo com folga, até 2 pontos que apertam → sim
 *   custo no limite, nenhum outro que aperte → sim
 *   o resto                                 → não
 *   faltou dado, e nada já deu "não"        → nem sim nem não: diz o que falta
 *
 * Anúncio de aluguel que ainda não é firme não entra na resposta. Se o pedido passar do topo da
 * faixa mesmo com ela 30% maior, o papel só avisa que parece caro.
 *
 * Módulo puro: não acessa rede nem banco.
 */
const FRACOS_COM_FOLGA = 2, FRACOS_NO_LIMITE = 0, MESMO_PRECO = 1.05, DUVIDA = 1.30;
const FAIXAS = ['nenhum', 'de 1 a 4', 'de 5 a 9', '10 ou mais'], MENOR = [0, 1, 5, 10];
const faixaDe = (n) => FAIXAS[n >= 10 ? 3 : n >= 5 ? 2 : n >= 1 ? 1 : 0];

// O que importa muda com o ramo. Quem atende com hora marcada não vive de quem passa na porta; galpão vive do caminhão.
const AGENDA = ['saude', 'estetica', 'educacao', 'academia', 'escritorio'], CARGA = ['logistica', 'materiais', 'atacarejo'], SEM_DISPUTA = ['escritorio', 'logistica'];
// Ramo que a régua não conhece: quem diz é o imóvel (uso: loja, sala ou galpao). Distribuidora em loja é de bebidas; em galpão, vive do caminhão.
const perfilDe = (ramo, uso) => { const { chave, reconhecido } = reguaDoRamo(ramo); return AGENDA.includes(chave) ? 'agenda' : CARGA.includes(chave) || (uso === 'galpao' && /distribuid/i.test(ramo)) ? 'carga' : reconhecido ? 'rua' : { galpao: 'carga', sala: 'agenda' }[uso] || 'rua'; };

/** As respostas que a visita aceita, com o texto que a equipe lê na tela e o que vai ao papel. */
const VISITA = {
  concorrentes: Object.fromEntries(FAIXAS.map((f) => [f, f.replace(/^./, (x) => x.toUpperCase())])),
  movimento: { forte: 'Forte: 30+ pessoas ou 100+ carros', medio: 'Médio: 10+ pessoas ou 40+ carros', fraco: 'Fraco: menos que isso' },
  parar: { facil: 'Vaga na porta ou ao lado', dificil: 'Acha vaga, com alguma volta', nao: 'Não tem onde parar' },
  pararCarga: { facil: 'Caminhão entra e manobra', dificil: 'Só caminhão pequeno', nao: 'Caminhão não entra' },
  entrar: { facil: 'Fácil: sem escada e à vista', dificil: 'Difícil: escada ou escondido' },
};
const semDisputa = (ramo) => SEM_DISPUTA.includes(reguaDoRamo(ramo).chave);
/** Só o que decide para este ramo. */
function opcoesDaVisita(ramo, uso) {
  const perfil = perfilDe(ramo, uso);
  return { ...(semDisputa(ramo) ? {} : { concorrentes: VISITA.concorrentes }), ...(perfil === 'rua' ? { movimento: VISITA.movimento } : {}), parar: perfil === 'carga' ? VISITA.pararCarga : VISITA.parar, entrar: VISITA.entrar };
}
const QUANDO = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d)$/;
/** Só valor conhecido passa. O que vem da tela nunca entra cru. */
function lerVisita(v = {}) {
  const de = (k) => (v && typeof v[k] === 'string' && Object.hasOwn(VISITA[k], v[k]) ? v[k] : null);
  const r = { concorrentes: de('concorrentes'), movimento: de('movimento'), parar: de('parar'), entrar: de('entrar'), quando: v && QUANDO.test(String(v.quando || '')) ? v.quando : null };
  return Object.fromEntries(Object.entries(r).filter(([, x]) => x));
}
const dataDaVisita = (q) => { const m = QUANDO.exec(String(q || '')); return m ? `${m[3]}/${m[2]}/${m[1]}, às ${Number(m[4])}h${m[5] === '00' ? '' : m[5]}` : null; };

const rs = (v) => `R$ ${n0(v)}`, pc = (v) => `${Number(v).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`;
const paraBaixo = (v) => Math.floor(v / 50) * 50;

/** Os concorrentes contados: a visita e o Google contam o mesmo lugar, e vale o maior. */
function contarConcorrentes(visita, mapa) {
  const v = visita || {}, perto = (v.lista || []).filter((x) => num(x.distancia) && num(x.distancia) <= 500).length;
  const n = [v.concorrentes ? Math.max(MENOR[FAIXAS.indexOf(v.concorrentes)], perto) : null, mapa && mapa.em500m ? mapa.em500m.total : null].filter((x) => x != null);
  return n.length ? faixaDe(Math.max(...n)) : null;
}

/** O aluguel contra os anúncios. `conta`: entra na soma dos que apertam. */
function itemAluguel(aluguel, a) {
  const nome = 'O aluguel pedido', sem = { id: 'aluguel', nome, tom: 'depende', conta: false, soEquipe: true, cliente: 'Não foi comparado com o do bairro: os anúncios ainda não bastam para um preço firme.' };
  if (!a) return { ...sem, texto: 'Sem anúncios parecidos para comparar.' };
  const dif = aluguel / a.ref - 1, onde = Math.abs(dif) <= MESMO_PRECO - 1 ? 'praticamente a referência do bairro' : `${pc(Math.round(Math.abs(dif) * 100))} ${dif > 0 ? 'acima' : 'abaixo'} da referência do bairro, de ${rs(a.ref)}`, frase = `Pedem ${rs(aluguel)}, ${onde}.`;
  if (!a.firme) return aluguel > a.max * DUVIDA ? { ...sem, texto: `${frase} Os anúncios não são firmes e não pesam na resposta, mas o pedido passa do topo mesmo com 30% de folga.`, cliente: 'Parece caro perto dos anúncios do bairro, que ainda são poucos. Negocie.' } : { ...sem, texto: `${frase} Os anúncios ainda não são firmes, por isso não pesam na resposta.` };
  const tom = aluguel > a.max ? 'nao' : aluguel > a.ref * MESMO_PRECO ? 'depende' : 'sim';
  return { id: 'aluguel', nome, tom, conta: true, texto: `${frase}${dif < -0.15 ? ' Antes de fechar, descubra o motivo.' : tom === 'nao' ? ` O topo da faixa é ${rs(a.max)}.` : ''}` };
}

/** Quanto o custo pesa, para cima e em décimos: quem passa um pouco do limite não lê "6%, e o limite é 6%". */
const pesoDe = (paga, fatura) => Math.ceil(paga / fatura * 1000 - 1e-6) / 10;
/** O faturamento em que o custo pesa exatamente esse tanto. */
const faturaPara = (paga, porcento) => Math.ceil(paga / porcento * 100 - 1e-6);

function itemCusto(aluguel, x) {
  const nome = 'O custo no negócio', g = x.regua, paga = aluguel + x.fixo, de = x.fixo ? `${x.soma || 'Aluguel, condomínio e IPTU'} pesam` : 'O aluguel pesa';
  if (!x.faturamento) return { id: 'custo', nome, tom: 'falta', conta: true, falta: 'quanto o negócio fatura, ou espera faturar, por mês', texto: `Só para o custo caber, precisa faturar ${rs(faturaPara(paga, g.teto))} por mês. Falta dizer quanto fatura.` };
  const peso = pesoDe(paga, x.faturamento), tom = peso <= g.saudavel ? 'sim' : peso <= g.teto ? 'depende' : 'nao';
  return { id: 'custo', nome, tom, conta: true, peso, texto: `${de} ${pc(peso)} do faturamento. Para o ramo, o bom é até ${g.saudavel}% e o limite é ${g.teto}%.` };
}

/** O que não muda com o aluguel: concorrentes, movimento e chegada. */
function itensDoLugar(visita, mapa, perfil, ramo) {
  const v = visita || {}, l = [], falta = (id, nome, oque) => ({ id, nome, tom: 'falta', conta: true, visita: true, falta: oque, texto: 'Falta a visita da equipe.' });
  if (!semDisputa(ramo)) {
    const n = contarConcorrentes(v, mapa);
    l.push(!n ? falta('concorrentes', 'Concorrentes', 'contar os concorrentes a até 500 metros') : { id: 'concorrentes', nome: 'Concorrentes', conta: true, tom: n === 'de 1 a 4' ? 'sim' : n === '10 ou mais' ? 'nao' : 'depende',
      texto: { nenhum: 'Nenhum do mesmo ramo a até 500 metros. Pode ser espaço livre ou falta de procura.', 'de 1 a 4': 'De 1 a 4 do mesmo ramo a até 500 metros. Há procura, e ainda cabe mais um.', 'de 5 a 9': 'De 5 a 9 do mesmo ramo a até 500 metros. É disputado: precisa de um diferencial.', '10 ou mais': '10 ou mais do mesmo ramo a até 500 metros. A região já está tomada.' }[n] });
  }
  // O mapa conta o que há em volta, não quem passa: sozinho, ele nunca dá "não".
  const m = v.movimento || (mapa && mapa.movimento && (mapa.movimento === 'forte' ? 'forte' : 'medio')) || null;
  if (perfil === 'rua') l.push(!m ? falta('movimento', 'Movimento', 'contar quem passa em 10 minutos') : { id: 'movimento', nome: 'Movimento', conta: true, tom: { forte: 'sim', medio: 'depende', fraco: 'nao' }[m],
    texto: !v.movimento ? `${m === 'forte' ? 'Há muita coisa que atrai gente em volta' : 'Há pouca coisa que atrai gente em volta'}, pelo mapa. Falta contar na rua.` : `${{ forte: 'Forte na hora do negócio.', medio: 'Médio na hora do negócio.', fraco: 'Fraco, para um negócio que vive de quem passa na porta.' }[m]}` });
  const carga = perfil === 'carga';
  if (!v.parar || !v.entrar) l.push(falta('chegada', 'Chegar e entrar', carga ? 'ver se o caminhão entra e manobra' : 'ver onde o cliente para e como ele entra'));
  else {
    // Calçadão cheio funciona sem vaga. Quem atende com hora marcada, ou recebe carga, não.
    const semVaga = v.parar === 'nao' && !(perfil === 'rua' && (!m || m === 'forte')), ruins = [v.parar !== 'facil', v.entrar !== 'facil'].filter(Boolean).length;
    l.push({ id: 'chegada', nome: 'Chegar e entrar', conta: true, tom: semVaga ? 'nao' : ruins ? 'depende' : 'sim', texto: `${(carga ? VISITA.pararCarga : VISITA.parar)[v.parar]}. ${v.entrar === 'facil' ? 'A entrada é fácil.' : 'A entrada é difícil: tem escada ou fica escondida.'}${v.parar === 'nao' && !semVaga && m ? ' O movimento a pé compensa.' : ''}` });
  }
  return l;
}

/** @returns 'sim' | 'nao' | 'falta' */
function responder(itens) {
  const valem = itens.filter((x) => x.conta), custo = valem.find((x) => x.id === 'custo');
  if (valem.some((x) => x.tom === 'nao')) return 'nao';
  if (valem.some((x) => x.tom === 'falta')) return 'falta';
  return valem.filter((x) => x !== custo && x.tom === 'depende').length <= (custo.tom === 'sim' ? FRACOS_COM_FOLGA : FRACOS_NO_LIMITE) ? 'sim' : 'nao';
}

/**
 * @param x.aluguel      quanto pedem por mês; 0 se ninguém disse
 * @param x.fixo         condomínio e IPTU por mês; x.soma diz o que entrou, por extenso
 * @param x.faturamento, x.ramo, x.uso (loja, sala ou galpao)
 * @param x.anuncios     { ref, max, firme } do bairro, ou null
 * @param x.visita, x.mapa
 * @returns { resposta, itens, ate, fature, cabeAte, faltas, soFaltaVisita, perfil, regua }
 *   fature   o menor faturamento com que a resposta é sim, pagando o que pedem; null se nenhum resolve ou se falta dado
 *   cabeAte  o aluguel que chega ao limite do ramo, sem olhar o resto
 *   ate   o maior aluguel com que a resposta é sim; null se nenhum resolve ou se falta dado
 */
function avaliarPonto(x) {
  const regua = reguaDoRamo(x.ramo), perfil = perfilDe(x.ramo, x.uso), y = { ...x, fixo: num(x.fixo), faturamento: num(x.faturamento), regua }, lugar = itensDoLugar(x.visita, x.mapa, perfil, x.ramo), a = x.anuncios || null;
  const com = (aluguel) => [itemCusto(aluguel, y), itemAluguel(aluguel, a), ...lugar];
  const semPedido = !num(x.aluguel), itens = semPedido ? [{ id: 'custo', nome: 'O custo no negócio', tom: 'falta', conta: true, falta: 'quanto pedem de aluguel', texto: 'Falta dizer quanto pedem de aluguel.' }, ...lugar] : com(num(x.aluguel));
  const cortes = y.faturamento ? [regua.teto, regua.saudavel].map((p) => paraBaixo(y.faturamento * p / 100 - y.fixo)).concat(a && a.firme ? [a.max, a.ref * MESMO_PRECO].map(paraBaixo) : []).filter((v) => v > 0).sort((p, q) => q - p) : [];
  const ate = cortes.find((v) => responder(com(v)) === 'sim') || null, faltas = itens.filter((i) => i.tom === 'falta'), resposta = responder(itens);
  const custoCom = (faturamento) => itemCusto(num(x.aluguel), { ...y, faturamento }), fature = semPedido ? null : [regua.teto, regua.saudavel].map((p) => faturaPara(num(x.aluguel) + y.fixo, p)).find((f) => responder([custoCom(f), ...itens.slice(1)]) === 'sim') || null;
  return { resposta, itens, ate, fature, cabeAte: y.faturamento ? Math.max(0, paraBaixo(y.faturamento * regua.teto / 100 - y.fixo)) : null, faltas: faltas.map((i) => i.falta), soFaltaVisita: resposta === 'falta' && faltas.every((i) => i.visita), perfil, regua };
}

module.exports = { avaliarPonto, pesoDe, faturaPara, lerVisita, dataDaVisita, contarConcorrentes, perfilDe, semDisputa, opcoesDaVisita, VISITA, FAIXAS, FRACOS_COM_FOLGA };
