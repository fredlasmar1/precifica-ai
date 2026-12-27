/**
 * CASA E APARTAMENTO — valor por aproximação, com as ofertas do bairro.
 *
 * Quem usa informa bairro, área e acabamento. O m² sai das ofertas do mesmo tipo e de
 * tamanho parecido, ajustadas para negociação, tamanho e, fora do bairro, local.
 *
 * O que mais separa uma casa da outra no mesmo bairro é acabamento e idade, e o anúncio
 * raramente diz isso em número. Por isso o acabamento escolhe a posição na fila das
 * ofertas, da mais barata à mais cara por m²: simples fica no primeiro quarto, médio no
 * meio, alto no último quarto. A faixa são os vizinhos dessa posição na fila, e a
 * largura dela diz se o preço é firme.
 *
 * Módulo puro: não acessa rede nem banco.
 */
const { fatorArea, n0, pct, arredondar, mediana, limitar } = require('./estatistica');

const TIPOS = {
  casa: { nome: 'Casa', um: 'casa', varios: 'casas', artigo: 'as', min: 40 },
  apartamento: { nome: 'Apartamento', um: 'apartamento', varios: 'apartamentos', artigo: 'os', min: 25 },
};
const POSICAO = { simples: 0.25, medio: 0.5, alto: 0.75 };
const NOME_ACABAMENTO = { simples: 'simples ou antigo', medio: 'médio', alto: 'novo ou de alto padrão' };
const VIZINHOS = 0.20;            // a faixa vai de 20 pontos abaixo a 20 acima na fila
const PORTE = 1 / 2;              // de metade a duas vezes a área
const BASTAM = 8;                 // com menos que isso no bairro, os vizinhos entram
const MIN_PRECO = 5, MIN_FAIXA = 3;
const RUA = [0.5, 2], PESO_LOCAL = 0.5;
const LOTE = 1 / 4, LOTE_LIMITES = [0.8, 1.25];   // terreno maior vale mais, mas pouco: raiz quarta da diferença
const FOLGA_MIN = 0.10, FIRME = 0.15;             // faixa de até 15% para cada lado é preço firme
const CASAS_PARA_CLIENTE = 12, TROCA = 0.08;      // para o preço de casa ir ao cliente
const AREA_TESTADA = [120, 200];                  // m² de construção com anúncios de tamanho próximo nos testes

/** Valor na posição q da fila (0 a 1), já ordenada. */
function naFila(v, q) {
  const i = limitar(q, 0, 1) * (v.length - 1), a = Math.floor(i);
  return v[a] + (v[Math.min(a + 1, v.length - 1)] - v[a]) * (i - a);
}

function motivo(a, im, tipo) {
  const t = TIPOS[tipo], area = im.bruta;
  if (!a.construida) return tipo === 'casa' ? 'Não diz a área construída.' : 'Não diz a área do apartamento.';
  if (a.uso !== tipo) return `Não é ${t.um}.`;
  if (a.construida < t.min || a.construida < area * PORTE || a.construida > area / PORTE) return `Tamanho muito diferente: ${n0(a.construida)} m² contra ${n0(area)} m².`;
  if (a.nivel == null) return `Fica em outro bairro (${a.bairro || 'não informado'}), sem base oficial para comparar os dois.`;
  if (a.nivel === 2) return `Fica em outro bairro (${a.bairro}), longe do seu.`;
  if (a.nivel && im.pgv.valor && a.pgvLocal) {
    const r = im.pgv.valor / a.pgvLocal;
    if (r < RUA[0] || r > RUA[1]) return `Local muito diferente: lá o m² é R$ ${n0(a.pgvLocal)} na planta da Prefeitura, aqui é R$ ${n0(im.pgv.valor)}.`;
  }
  return null;
}

/** Fora do dobro ou da metade do valor do meio é outro produto, ou área de terreno no lugar da construída. */
function semExtremos(lista) {
  if (lista.length < MIN_PRECO) return { dentro: lista, fora: [] };
  const meio = mediana(lista.map((a) => a.exato)), longe = (a) => (a.exato > meio * 2 ? 'mais que o dobro' : a.exato < meio / 2 ? 'menos da metade' : null);
  return { dentro: lista.filter((a) => !longe(a)), fora: lista.filter(longe).map((a) => ({ ...a, motivo: `Fora da curva: ${longe(a)} do valor do meio. A área do anúncio pode ser a do terreno.` })) };
}

/** Só a conta: serve também para refazer sem um dos anúncios. */
function conta(amostras, acabamento) {
  const v = amostras.map((a) => a.exato).sort((x, y) => x - y), q = POSICAO[acabamento];
  if (!v.length) return null;
  const m2 = naFila(v, q), baixo = naFila(v, q - VIZINHOS), alto = naFila(v, q + VIZINHOS);
  // Outra busca traz outros anúncios, e a posição na fila anda cerca de raiz de n·q·(1-q) lugares.
  const anda = v.length > 1 ? Math.sqrt(v.length * q * (1 - q)) / (v.length - 1) : 1;
  const troca = Math.max(1 - naFila(v, q - anda) / m2, naFila(v, q + anda) / m2 - 1);
  return { m2, baixo, alto, troca, folga: Math.max(1 - baixo / m2, alto / m2 - 1) };
}

/**
 * @param im      imóvel lido por amostragem.js, com `residencial`, `acabamento`, `partes`, `pgv`
 * @param vendas  ofertas prontas já sem repetidas nem velhas, com `nivel` e `pgvLocal`
 * @param terreno { situacao, m2, valor } da conta de terreno, ou null
 * @returns o mesmo formato de valorarConstruido, para a tela e o PDF não precisarem de outro desenho
 */
function valorarResidencial(im, vendas, terreno) {
  const tipo = im.residencial, t = TIPOS[tipo], bruta = im.partes.reduce((s, p) => s + p.area, 0);
  const alvo = { ...im, bruta }, fora = [], servem = [];
  for (const a of vendas) {
    const m = motivo(a, alvo, tipo);
    if (m) { fora.push({ ...a, motivo: m }); continue; }
    const passos = [], bruto = a.preco / a.construida;
    let v = bruto;
    const passo = (nome, f, porque) => { const de = v; v *= f; passos.push({ nome, fator: Math.round(f * 1000) / 1000, pct: pct(f), de: Math.round(de), para: Math.round(v), motivo: porque }); };
    passo('Pedido ou fechado', a.natureza === 'fechado' ? 1 : 1 - im.descontoOferta, a.natureza === 'fechado' ? 'Preço fechado: entra como foi pago.' : `É preço pedido, e o negócio costuma fechar abaixo. ${im.descontoMotivo}`);
    passo('Tamanho', fatorArea(a.construida, bruta), `${n0(a.construida)} m² contra ${n0(bruta)} m²: área maior vale menos por m².`);
    if (tipo === 'casa' && im.area && a.area) passo('Terreno', limitar((im.area / a.area) ** LOTE, ...LOTE_LIMITES), `Lote de ${n0(a.area)} m² contra ${n0(im.area)} m² do seu.`);
    const f = a.nivel && im.pgv.valor && a.pgvLocal ? 1 + PESO_LOCAL * (im.pgv.valor / a.pgvLocal - 1) : 1;
    passo('Localização', f, a.nivel ? `O m² de lá vale R$ ${n0(a.pgvLocal)} na planta da Prefeitura; o seu, R$ ${n0(im.pgv.valor)}. Entra metade da diferença.` : 'Mesmo bairro.');
    servem.push({ ...a, m2Bruto: Math.round(bruto), m2Ajustado: Math.round(v), exato: v, ajusteTotal: v / bruto, parecida: true, passos });
  }
  const daqui = servem.filter((a) => a.nivel === 0), perto = daqui.length < BASTAM ? servem : daqui;
  servem.filter((a) => !perto.includes(a)).forEach((a) => fora.push({ ...a, motivo: `Fica em outro bairro (${a.bairro}), e ${im.bairro} já tem ofertas que bastam.` }));
  const s = semExtremos(perto), dentro = s.dentro.sort((x, y) => x.exato - y.exato), n = dentro.length, noBairro = dentro.filter((a) => a.nivel === 0).length;
  fora.push(...s.fora);

  const c = conta(dentro, im.acabamento), avisos = [];
  const saida = {
    residencial: tipo, acabamento: im.acabamento, bruta, usoBase: tipo, n, noBairro, k: 1, amostras: dentro, alargou: dentro.some((a) => a.nivel) ? 1 : 0,
    partes: im.partes.map((p) => ({ ...p, equivalente: p.area, peso: 1, aluguel: null })),
    prontos: c && n >= MIN_FAIXA ? { m2: c.m2, valor: c.m2 * bruta, equivalente: bruta, margem: c.folga } : null,
    aluguel: null, alugueisLidos: [], aluguelSolto: null, sobraM2: 0, sobra: 0, custo: null, terrenoManda: false, porParte: null, maisArea: null, dif: null, fora,
  };
  if (n < MIN_FAIXA) {
    return { ...saida, situacao: 'insuficiente', confianca: 'insuficiente', valor: null,
      avisos: [`Faltam ofertas de ${t.um} para dar um preço: ${n ? `só ${n === 1 ? '1 serve' : `${n} servem`}` : 'nenhuma serviu'}. São precisas ${MIN_FAIXA} para uma faixa e ${MIN_PRECO} para um preço.`] };
  }
  let situacao = n >= MIN_PRECO ? 'preco' : 'faixa', valor = c.m2 * bruta, manda = false;
  if (situacao === 'faixa') avisos.push(`Com ${MIN_PRECO} ofertas dá para sugerir um preço, e há ${n}.`);
  if (terreno && terreno.valor > valor) {
    if (terreno.situacao === 'preco' && situacao === 'preco') { manda = true; valor = terreno.valor; avisos.push('O terreno vazio vale mais que a casa como está: o valor é o do terreno.'); }
    else avisos.push('O terreno vazio pode valer mais que a casa como está. Confira.');
  }
  if (c.folga > FIRME) avisos.push(`${t.varios[0].toUpperCase()}${t.varios.slice(1)} de acabamento parecido pedem de R$ ${n0(c.baixo)} a R$ ${n0(c.alto)} por m². Compare as fotos dos anúncios com o seu imóvel.`);
  if (noBairro < n) avisos.push(`Só ${noBairro} ${noBairro === 1 ? 'oferta é' : 'ofertas são'} de ${im.bairro}. As outras são de bairros vizinhos.`);

  // A área digitada pode ser aproximada: a faixa cobre isso também.
  const folgaArea = Math.max(...['min', 'max'].map((k) => Math.abs(im.partes.reduce((x, p) => x + (p[k] || p.area), 0) / bruta - 1)));
  const abaixo = Math.max(FOLGA_MIN, 1 - c.baixo / c.m2, folgaArea), acima = Math.max(FOLGA_MIN, c.alto / c.m2 - 1, folgaArea);
  return { ...saida, situacao, valor: { minimo: arredondar(valor * (manda ? 0.85 : 1 - abaixo)), sugerido: situacao === 'preco' ? arredondar(valor) : null, maximo: arredondar(valor * (manda ? 1.15 : 1 + acima)) },
    confianca: situacao === 'preco' && !manda && noBairro >= BASTAM && c.folga <= 0.20 ? 'media' : 'baixa',
    exato: valor, comoEsta: c.m2 * bruta, margem: Math.max(abaixo, acima), espalha: { folga: c.folga, baixo: c.baixo, alto: c.alto }, troca: c.troca, terrenoManda: manda, avisos };
}

function passosResidencial(c, im) {
  if (!c.prontos) return [];
  const t = TIPOS[c.residencial], onde = { simples: 'no quarto mais barato', medio: 'no meio', alto: 'no quarto mais caro' }[c.acabamento];
  const l = [{ nome: `${t.nome}s à venda`, valor: c.prontos.valor, como: `${c.n} ofertas de tamanho parecido, ajustadas para negociação e tamanho. Acabamento ${NOME_ACABAMENTO[c.acabamento]}, ${onde} da fila: R$ ${n0(c.prontos.m2)} por m², vezes ${n0(c.bruta)} m².` }];
  if (c.valor && c.valor.sugerido) l.push({ nome: 'Preço de referência', valor: c.valor.sugerido, fim: true, como: c.terrenoManda ? 'O terreno vazio vale mais que a casa como está. Então o valor é o do terreno.' : `Sai das ofertas de ${t.um}${c.alargou ? ' do bairro e dos vizinhos' : ' do bairro'}.` });
  return l;
}

/**
 * O preço de casa ou apartamento pode ir ao cliente? Medido no app em 27/12/2026, casa de 150 m²,
 * acabamento médio, duas buscas por bairro: o preço se repetiu onde a fila é cheia perto da posição
 * escolhida, e mudou 13% onde há um vão no meio dela. Por isso conta o quanto o preço andaria se a
 * busca trouxesse outros anúncios (`troca`), além do número de casas e da confiança.
 *
 * A área fica de 120 a 200 m²: a busca foi feita com 150, e, com os mesmos anúncios, a conta segue
 * firme nas duas pontas. Fora disso há poucos anúncios de tamanho próximo.
 *
 * Simples e alto padrão usam as pontas da fila e não foram medidos. Apartamento depende do prédio:
 * no mesmo bairro, a mesma área pede de R$ 290 a 650 mil.
 */
function paraCliente(c, imovel) {
  const nao = (motivo) => ({ pode: false, motivo }), t = TIPOS[c.residencial];
  const espalhado = `${t.artigo === 'as' ? 'As' : 'Os'} ${t.varios} parecid${t.artigo} do bairro pedem preços muito diferentes: de R$ ${n0(c.espalha.baixo)} a R$ ${n0(c.espalha.alto)} por m².`;
  if (c.residencial !== 'casa') return nao(c.espalha.folga > FIRME ? espalhado : 'O preço de apartamento depende muito do prédio. Use para ter uma ideia.');
  if (c.noBairro < CASAS_PARA_CLIENTE) return nao(`${c.noBairro === 1 ? 'Só 1 casa do bairro entrou' : c.noBairro ? `Só ${c.noBairro} casas do bairro entraram` : 'Nenhuma casa do bairro entrou'} na conta. São precisas ${CASAS_PARA_CLIENTE}.`);
  if (c.bruta < AREA_TESTADA[0] || c.bruta > AREA_TESTADA[1]) return nao(`Só casas de ${AREA_TESTADA[0]} a ${AREA_TESTADA[1]} m² foram testadas, e a sua tem ${n0(c.bruta)}. Use para ter uma ideia.`);
  if (c.terrenoManda) return nao('O terreno vazio vale mais que a casa como está. Confira antes de mandar.');
  if (c.confianca === 'baixa') return nao(espalhado);
  if (imovel.acabamento !== 'medio') return nao(`Só o acabamento médio foi testado. Para ${imovel.acabamento === 'alto' ? 'alto padrão' : 'casa simples'}, use para ter uma ideia.`);
  if (c.troca > TROCA) return nao(`Com outros anúncios, o preço pode mudar ${n0(c.troca * 100)}%.`);
  return { pode: true, motivo: `São ${c.noBairro} casas do bairro, e com outros anúncios o preço quase não muda. Confira pelas fotos se o acabamento é médio.` };
}

module.exports = { TIPOS, POSICAO, valorarResidencial, passosResidencial, paraCliente };
