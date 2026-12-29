const { calcular } = require('../data/amostragem');
const { TIPO, procurar, refazer } = require('../data/estudar');

/**
 * Faz a busca e a conta de um pedido do cliente, com o mesmo código da equipe.
 * `pode` é o aviso verde "Pode ir para o cliente": sem ele não há cobrança. A exceção é o estudo
 * do ponto quando só falta a visita: ela é feita pela equipe depois do Pix, e sem ela não há entrega.
 */
async function consultar(p) {
  const { imovel, amostras, usd } = await procurar(p.imovel), r = calcular(imovel, amostras);
  if (r.erro) return { pode: false, usd, resultado: { n: 0 } };
  const k = r.construido, n = k ? k.n : r.contagem.usadas, v = r.valor, um = v && v.sugerido;
  if (!um || !(r.cliente && r.cliente.pode)) return { pode: false, usd, resultado: { n } };
  return { pode: true, usd, resultado: { n, porM2: um / p.area, min: v.minimo / p.area, max: v.maximo / p.area, total: um, area: p.area, de: TIPO[p.tipo].de, um: TIPO[p.tipo].um, mensal: p.imovel.finalidade === 'aluguel' } };
}

async function estudar(p) {
  const feitas = await Promise.allSettled(p.buscas.map(([, im]) => procurar(im)));
  // Sem nenhuma busca de pé não há o que responder. Com uma, a conta diz sozinha se basta.
  if (feitas.every((x) => x.status === 'rejected')) throw feitas[0].reason;
  const lado = (i) => (feitas[i].status === 'fulfilled' ? { imovel: feitas[i].value.imovel, amostras: feitas[i].value.amostras } : { imovel: p.buscas[i][1], amostras: [] });
  const usd = feitas.reduce((t, x) => t + (x.status === 'fulfilled' ? x.value.usd : 0), 0), partes = p.onde ? { bairros: p.buscas.map((_, i) => lado(i)) } : Object.fromEntries(p.buscas.map(([chave], i) => [chave, lado(i)]));
  const r = await refazer({ ...p.corpo, ...partes });
  if (r.erro) return { pode: false, usd, resultado: {}, corpo: null };
  return { pode: !!(r.estudo.resposta && (r.estudo.pode || r.estudo.soFaltaVisita)), usd, resultado: { n: new Set(Object.values(partes).flat().flatMap((x) => x.amostras.map((a) => a.id + a.preco))).size }, corpo: r.corpo };
}

module.exports = { consultar, estudar };
