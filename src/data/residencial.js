/**
 * CASA E APARTAMENTO — valor por aproximação, com as ofertas do bairro.
 * O aluguel de casa, apartamento, loja e galpão usa a mesma conta, com anúncios de aluguel.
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
 * Apartamento depende do prédio mais que do acabamento: com o prédio ou a rua, a conta usa os
 * anúncios de lá. Em 29/12/2026, tirando um anúncio guardado de cada vez e tentando acertar o
 * preço dele pelos outros, o erro do meio caiu de 23% para 11% no aluguel de apartamento e de
 * 25% para 11% no de casa. No de loja ficou em 49%: nenhuma conta firma com tão poucos anúncios.
 * Com o levantamento de aluguéis (levantamento.js) o de loja caiu para perto de um terço, e a sala ganhou conta própria.
 *
 * Módulo puro: não acessa rede nem banco.
 */
const { ruaDe, predioDe } = require('./enderecos');
const { limpar } = require('./pgvRuasCentro');
const { fatorArea, n0, pct, arredondar, arredondarAluguel, porM2, milhoes, mediana, naFila, limitar } = require('./estatistica');

const TIPOS = {
  casa: { nome: 'Casa', um: 'casa', varios: 'casas', artigo: 'as', min: 40 },
  apartamento: { nome: 'Apartamento', um: 'apartamento', varios: 'apartamentos', artigo: 'os', min: 25 },
};
// O que o aluguel compara além de casa e apartamento. No comercial, andar e galpão viram m² de loja pelos pesos da tela.
const ALVOS = {
  ...TIPOS,
  loja: { nome: 'Loja', um: 'loja', varios: 'lojas', artigo: 'as', min: 20 },
  sala: { nome: 'Sala', um: 'sala', varios: 'salas', artigo: 'as', min: 10 },
  galpao: { nome: 'Galpão', um: 'galpão', varios: 'galpões', artigo: 'os', min: 60 },
};
const ALUGUEL_M2 = [2, 200];      // R$/m² por mês fora disso é erro de leitura
// O que já teve o preço repetido em buscas reais, bairro a bairro. O aviso verde só vale aqui.
const TESTADOS = { venda: ['casa'], aluguel: [] };
const POSICAO = { simples: 0.25, medio: 0.5, alto: 0.75 };
const NOME_ACABAMENTO = { simples: 'simples ou antigo', medio: 'médio', alto: 'novo ou de alto padrão' };
const VIZINHOS = 0.20;            // a faixa vai de 20 pontos abaixo a 20 acima na fila
const PORTE = 1 / 2, PORTE_LOJA = 1 / 3;   // de metade a duas vezes a área; loja, que tem poucos anúncios, de um terço a três vezes
const BASTAM = 8;                 // com menos que isso no bairro, os vizinhos entram
const MIN_PRECO = 5, MIN_FAIXA = 3;
const RUA = [0.5, 2], PESO_LOCAL = 0.5;
const LOTE = 1 / 4, LOTE_LIMITES = [0.8, 1.25];   // terreno maior vale mais, mas pouco: raiz quarta da diferença
// Medido em 29/12/2026 nos anúncios guardados: casa e loja com o dobro da área pedem perto de 1,4 vez o aluguel, e não o dobro.
const TAMANHO_ALUGUEL = { casa: 1 / 2, loja: 1 / 2 };
const MIN_LUGAR = 3, PESO_BAIRRO = 1;             // apartamento: com três do mesmo prédio ou rua, eles dão o preço, e o bairro pesa como um a mais
const PESO_CIDADE = 3;                            // comercial com três a sete do bairro: todos os de fora juntos pesam como três
const VIZINHOS_LARGA = 0.35;                      // apartamento sem o prédio, loja e galpão variam mais: a faixa vai de 35 pontos abaixo a 35 acima
const FOLGA_MIN = 0.10, FIRME = 0.15;             // faixa de até 15% para cada lado é preço firme
const CASAS_PARA_CLIENTE = 12, TROCA = 0.08;      // para o preço de casa ir ao cliente
const PORTE_PROXIMO = 1.4, PROXIMAS = 8;           // casas de até 40% de diferença na área: o preço só delas tem de bater com o de todas
const AREA_TESTADA = [120, 200];                  // m² de construção com anúncios de tamanho próximo nos testes

function motivo(a, im, tipo) {
  const t = ALVOS[tipo], area = im.equivalente, comercial = !TIPOS[tipo];
  const porte = tipo === 'loja' ? PORTE_LOJA : PORTE;
  if (!a.construida) return tipo === 'apartamento' ? 'Não diz a área do apartamento.' : 'Não diz a área construída.';
  if (a.uso !== tipo) return `Não é ${t.um}.`;
  if (a.construida < t.min || a.construida < area * porte || a.construida > area / porte) return `Tamanho muito diferente: ${n0(a.construida)} m² contra ${n0(area)} m².`;
  const m2 = a.preco / a.construida;
  if (im.finalidade === 'aluguel' && (m2 < ALUGUEL_M2[0] || m2 > ALUGUEL_M2[1])) return `Aluguel fora do comum: R$ ${porM2(m2)} por m² ao mês.`;
  if (a.nivel == null) return `Fica em outro bairro (${a.bairro || 'não informado'}), sem base oficial para comparar os dois.`;
  if (a.nivel === 2 && !comercial) return `Fica em outro bairro (${a.bairro}), longe do seu.`;
  // Galpão: nos anúncios da cidade, o m² não acompanha a planta, que é de terreno. Comparar por ela só jogava anúncio bom fora.
  if (tipo !== 'galpao' && (a.nivel || comercial) && im.pgv.valor && a.pgvLocal) {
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

/**
 * Os anúncios do mesmo prédio ou da mesma rua. O nome, digitado como prédio ou no campo da rua, casa com
 * o título ou o endereço, e a rua que esses anúncios dizem traz os outros do mesmo lugar.
 */
function doMesmoLugar(lista, im) {
  const geral = [im.bairro, im.cidade].map(predioDe), digitado = [im.predio, im.endereco, ...im.frentes.map((f) => f.rua)].filter(Boolean);
  const nomes = digitado.map(predioDe).filter((x) => x.length >= 5 && !geral.includes(x)), daqui = lista.filter((a) => a.nivel === 0);
  const ditos = (a) => [a, ...(a.tambem || [])], ruasDe = (a) => ditos(a).map((x) => ruaDe(x.endereco));
  const noNome = (a) => ditos(a).some((d) => { const t = ` ${limpar(`${d.titulo} ${d.endereco}`)} `; return nomes.some((x) => t.includes(` ${x} `)); });
  const ruas = new Set([...digitado.map(ruaDe), ...daqui.filter(noNome).flatMap(ruasDe)].filter(Boolean));
  return { digitou: digitado.length > 0, achados: daqui.filter((a) => noNome(a) || ruasDe(a).some((r) => ruas.has(r))) };
}

/** As ruas que mais se afastam entre si, para mostrar o quanto o prédio muda o preço: "A pede perto de X, e B, de Y". */
function ruasDistantes(lista) {
  const por = new Map();
  for (const a of lista) { const r = a.nivel === 0 && ruaDe(a.endereco); if (r) por.set(r, [...(por.get(r) || []), a]); }
  const g = [...por.values()].filter((l) => l.length >= MIN_LUGAR).map((l) => ({ nome: l[0].endereco.split(',')[0].trim(), m2: mediana(l.map((a) => a.exato)) })).sort((a, b) => b.m2 - a.m2);
  return g.length > 1 && g[0].m2 > g[g.length - 1].m2 * 1.15 ? [g[0], g[g.length - 1]] : null;
}

/** Só a conta: serve também para refazer sem um dos anúncios. */
function conta(amostras, acabamento, vizinhos = VIZINHOS) {
  const v = amostras.map((a) => a.exato).sort((x, y) => x - y), q = POSICAO[acabamento];
  if (!v.length) return null;
  const m2 = naFila(v, q), baixo = naFila(v, q - vizinhos), alto = naFila(v, q + vizinhos);
  // Outra busca traz outros anúncios, e a posição na fila anda cerca de raiz de n·q·(1-q) lugares.
  const anda = v.length > 1 ? Math.sqrt(v.length * q * (1 - q)) / (v.length - 1) : 1;
  const troca = Math.max(1 - naFila(v, q - anda) / m2, naFila(v, q + anda) / m2 - 1);
  return { m2, baixo, alto, troca, folga: Math.max(1 - baixo / m2, alto / m2 - 1) };
}

/** Há anúncios com o valor da rua na planta, e falta a rua do imóvel para comparar com eles. */
const alvoComRua = (im, lista) => !im.residencial && !im.pgv.porRua && lista.some((a) => a.pgvDaRuaDela);

/** O que comparar: o tipo de morar ou, no aluguel comercial, loja ou galpão, o que pesar mais. */
function alvoDe(im) {
  if (im.residencial) return im.residencial;
  if (im.partes.length && im.partes.every((p) => p.uso === 'sala')) return 'sala';
  const peso = { loja: 1, ...im.pesos }, de = (us) => im.partes.filter((p) => us.includes(p.uso)).reduce((s, p) => s + p.area * peso[p.uso], 0);
  return de(['galpao']) > de(['loja', 'andar']) ? 'galpao' : 'loja';
}

/**
 * @param im      imóvel lido por amostragem.js, com `residencial`, `acabamento`, `partes`, `pgv`
 * @param vendas  ofertas prontas já sem repetidas nem velhas, com `nivel` e `pgvLocal`
 * @param terreno { situacao, m2, valor } da conta de terreno, ou null
 * @returns o mesmo formato de valorarConstruido, para a tela e o PDF não precisarem de outro desenho
 */
function valorarResidencial(im, vendas, terreno) {
  const tipo = alvoDe(im), t = ALVOS[tipo], comercial = !TIPOS[tipo], alugar = im.finalidade === 'aluguel', bruta = im.partes.reduce((s, p) => s + p.area, 0);
  // No comercial, andar de cima e galpão valem menos que loja: a conta usa a área equivalente.
  const peso = { loja: 1, sala: 1, ...im.pesos }, pesoDe = (p) => (comercial ? peso[p.uso] / peso[tipo] : 1), equivalente = im.partes.reduce((s, p) => s + p.area * pesoDe(p), 0);
  const redondo = alugar ? arredondarAluguel : arredondar, m2Redondo = (v) => (alugar ? Math.round(v * 100) / 100 : Math.round(v));
  const alvo = { ...im, bruta, equivalente }, fora = [], servem = [];
  for (const a of vendas) {
    const m = motivo(a, alvo, tipo);
    if (m) { fora.push({ ...a, motivo: m }); continue; }
    const passos = [], bruto = a.preco / a.construida;
    let v = bruto;
    const passo = (nome, f, porque) => { const de = v; v *= f; passos.push({ nome, fator: Math.round(f * 1000) / 1000, pct: pct(f), de: m2Redondo(de), para: m2Redondo(v), motivo: porque }); };
    passo('Pedido ou fechado', a.natureza === 'fechado' ? 1 : 1 - im.descontoOferta, a.natureza === 'fechado' ? 'Preço fechado: entra como foi pago.' : `${alugar ? 'É aluguel pedido, e costuma' : 'É preço pedido, e o negócio costuma'} fechar abaixo. ${im.descontoMotivo}`);
    passo('Tamanho', alugar && TAMANHO_ALUGUEL[tipo] ? (a.construida / equivalente) ** TAMANHO_ALUGUEL[tipo] : fatorArea(a.construida, equivalente), `${n0(a.construida)} m² contra ${n0(equivalente)} m²${equivalente === bruta ? '' : ' equivalentes'}: área maior vale menos por m².`);
    if (tipo === 'casa' && !alugar && im.area && a.area) passo('Terreno', limitar((im.area / a.area) ** LOTE, ...LOTE_LIMITES), `Lote de ${n0(a.area)} m² contra ${n0(im.area)} m² do seu.`);
    const outroLocal = tipo !== 'galpao' && (a.nivel || (comercial && a.pgvLocal !== im.pgv.valor)) && im.pgv.valor && a.pgvLocal, f = outroLocal ? 1 + PESO_LOCAL * (im.pgv.valor / a.pgvLocal - 1) : 1;
    passo('Localização', f, outroLocal ? `O m² de lá vale R$ ${n0(a.pgvLocal)} na planta da Prefeitura; o seu, R$ ${n0(im.pgv.valor)}. Entra metade da diferença.` : a.nivel ? 'Galpão de outro bairro: entra sem ajuste de local.' : 'Mesmo bairro.');
    servem.push({ ...a, m2Bruto: m2Redondo(bruto), m2Ajustado: m2Redondo(v), exato: v, ajusteTotal: v / bruto, parecida: true, passos });
  }
  // Casa sai do bairro só até os vizinhos. Loja e galpão para alugar são poucos: sem oito perto, vale a cidade, ajustada pela planta.
  const ate = (nivel) => servem.filter((a) => a.nivel <= nivel), perto = [ate(0), ate(1)].find((l) => l.length >= BASTAM) || servem;
  servem.filter((a) => !perto.includes(a)).forEach((a) => fora.push({ ...a, motivo: `Fica em outro bairro (${a.bairro}), e ${im.bairro} já tem ofertas que bastam.` }));
  const s = semExtremos(perto), dentro = s.dentro.sort((x, y) => x.exato - y.exato);
  fora.push(...s.fora);

  const c = conta(dentro, im.acabamento, tipo === 'apartamento' || comercial ? VIZINHOS_LARGA : VIZINHOS), avisos = [];
  // Apartamento: o prédio separa mais que o acabamento. Com três ou mais do mesmo lugar, eles dão o preço e o bairro pesa como um a mais.
  const { digitou, achados } = tipo === 'apartamento' ? doMesmoLugar(servem, im) : { digitou: true, achados: [] }, lugar = c && achados.length >= MIN_LUGAR ? achados : [];
  if (lugar.length) {
    const v = lugar.map((a) => a.exato).sort((x, y) => x - y), la = conta(lugar, 'medio'), m2 = (la.m2 * v.length + c.m2 * PESO_BAIRRO) / (v.length + PESO_BAIRRO);
    // Dois prédios na mesma rua pedem preços diferentes: a faixa cobre a metade do meio deles.
    const baixo = Math.min(m2, naFila(v, 0.25)), alto = Math.max(m2, naFila(v, 0.75));
    Object.assign(c, { m2, baixo, alto, troca: la.troca, folga: Math.max(1 - baixo / m2, alto / m2 - 1), bairro: c.m2 });
    lugar.forEach((a) => { if (!dentro.includes(a)) dentro.push(a); });
    dentro.sort((x, y) => x.exato - y.exato);
    fora.splice(0, fora.length, ...fora.filter((a) => !lugar.some((x) => x.id === a.id)));
  }
  // Comercial com poucas ofertas no bairro usa a cidade, mas dezenas de fora não podem calar as de lá: juntas, valem por PESO_CIDADE anúncios.
  const daqui = comercial ? dentro.filter((a) => a.nivel === 0) : [];
  if (daqui.length >= MIN_LUGAR && daqui.length < dentro.length) {
    const v = daqui.map((a) => a.exato).sort((x, y) => x - y), m2 = (mediana(v) * v.length + c.m2 * PESO_CIDADE) / (v.length + PESO_CIDADE), baixo = Math.min(c.baixo * m2 / c.m2, naFila(v, 0.25)), alto = Math.max(c.alto * m2 / c.m2, naFila(v, 0.75));
    Object.assign(c, { m2, baixo, alto, folga: Math.max(1 - baixo / m2, alto / m2 - 1), doBairro: v.length });
  }
  const n = dentro.length, noBairro = dentro.filter((a) => a.nivel === 0).length;
  const proximas = dentro.filter((a) => a.nivel === 0 && a.construida >= equivalente / PORTE_PROXIMO && a.construida <= equivalente * PORTE_PROXIMO), so = conta(proximas, im.acabamento);
  const saida = {
    residencial: im.residencial, alvo: tipo, nomes: t, acabamento: im.acabamento, lugar: { n: lugar.length, achados: achados.length, digitou }, doBairro: (c && c.doBairro) || 0, bruta, usoBase: tipo, n, noBairro, k: 1, amostras: dentro, alargou: dentro.some((a) => a.nivel) ? 1 : 0,
    partes: im.partes.map((p) => ({ ...p, equivalente: p.area * pesoDe(p), peso: pesoDe(p), aluguel: null })),
    prontos: c && n >= MIN_FAIXA ? { m2: c.m2, valor: c.m2 * equivalente, equivalente, margem: c.folga } : null,
    aluguel: null, alugueisLidos: [], aluguelSolto: null, sobraM2: 0, sobra: 0, custo: null, terrenoManda: false, porParte: null, maisArea: null, dif: null, fora,
  };
  if (n < MIN_FAIXA) {
    return { ...saida, situacao: 'insuficiente', confianca: 'insuficiente', valor: null,
      avisos: [`Faltam ofertas de ${t.um} para dar um preço: ${n ? `só ${n === 1 ? '1 serve' : `${n} servem`}` : 'nenhuma serviu'}. São precisas ${MIN_FAIXA} para uma faixa e ${MIN_PRECO} para um preço.`] };
  }
  let situacao = n >= MIN_PRECO ? 'preco' : 'faixa', valor = c.m2 * equivalente, manda = false;
  // Três ou quatro lojas não dizem onde fica o meio: a faixa vai da mais barata à mais cara.
  if (situacao === 'faixa' && comercial) { c.baixo = dentro[0].exato; c.alto = dentro[n - 1].exato; c.folga = Math.max(1 - c.baixo / c.m2, c.alto / c.m2 - 1); }
  if (situacao === 'faixa') avisos.push(`Com ${MIN_PRECO} ofertas dá para sugerir um preço, e há ${n}.`);
  if (terreno && terreno.valor > valor) {
    if (terreno.situacao === 'preco' && situacao === 'preco') { manda = true; valor = terreno.valor; avisos.push('O terreno vazio vale mais que a casa como está: o valor é o do terreno.'); }
    else avisos.push('O terreno vazio pode valer mais que a casa como está. Confira.');
  }
  if (tipo === 'apartamento' && !lugar.length) {
    const r = !digitou && ruasDistantes(dentro), perto = (g) => `${alugar ? 'R$ ' : ''}${alugar ? n0(arredondarAluguel(g.m2 * equivalente)) : milhoes(g.m2 * equivalente)}`;
    if (digitou) avisos.push(`${achados.length ? `Só ${achados.length === 1 ? '1 anúncio é' : `${achados.length} anúncios são`}` : 'Nenhum anúncio é'} do seu prédio ou rua. Com ${MIN_LUGAR}, eles passam a dar o preço.`);
    else avisos.push(`${r ? `O prédio muda o preço: perto de ${perto(r[0])} na ${r[0].nome} e de ${perto(r[1])} na ${r[1].nome}, neste tamanho. ` : ''}Informe o prédio ou a rua para a conta usar os anúncios de lá.`);
  }
  if (lugar.length) avisos.push(`O preço vem de ${lugar.length} anúncios do mesmo prédio ou da mesma rua. Pelo bairro todo, o m² seria R$ ${porM2(c.bairro)}.`);
  if (alvoComRua(im, dentro)) avisos.push('Informe a rua: no Centro, ela muda o preço.');
  if (c.folga > FIRME) avisos.push(`${t.varios[0].toUpperCase()}${t.varios.slice(1)} ${lugar.length ? 'do mesmo lugar' : comercial || tipo === 'apartamento' ? 'de tamanho parecido' : 'de acabamento parecido'} pedem de R$ ${porM2(c.baixo)} a R$ ${porM2(c.alto)} por m². Compare as fotos dos anúncios com o seu imóvel.`);
  if (noBairro < n) avisos.push(noBairro ? `Só ${noBairro} ${noBairro === 1 ? 'oferta é' : 'ofertas são'} de ${im.bairro}. As outras são de ${dentro.some((a) => a.nivel === 2) ? 'outros bairros' : 'bairros vizinhos'}.` : `Nenhuma oferta é de ${im.bairro}: vieram de outros bairros.`);

  // A área digitada pode ser aproximada: a faixa cobre isso também.
  const folgaArea = Math.max(...['min', 'max'].map((k) => Math.abs(im.partes.reduce((x, p) => x + (p[k] || p.area), 0) / bruta - 1)));
  const abaixo = Math.max(FOLGA_MIN, 1 - c.baixo / c.m2, folgaArea), acima = Math.max(FOLGA_MIN, c.alto / c.m2 - 1, folgaArea);
  return { ...saida, situacao, valor: { minimo: redondo(valor * (manda ? 0.85 : 1 - abaixo)), sugerido: situacao === 'preco' ? redondo(valor) : null, maximo: redondo(valor * (manda ? 1.15 : 1 + acima)) },
    confianca: situacao === 'preco' && !manda && noBairro >= BASTAM && c.folga <= 0.20 && (tipo !== 'apartamento' || lugar.length >= MIN_PRECO) ? 'media' : 'baixa',
    exato: valor, comoEsta: c.m2 * equivalente, margem: Math.max(abaixo, acima), espalha: { folga: c.folga, baixo: c.baixo, alto: c.alto }, troca: c.troca, porte: { n: proximas.length, dif: so ? so.m2 / c.m2 - 1 : null }, terrenoManda: manda, avisos };
}

function passosResidencial(c, im) {
  if (!c.prontos) return [];
  const t = c.nomes, alugar = im.finalidade === 'aluguel', plural = t.varios.replace(/^./, (x) => x.toUpperCase()), eq = c.prontos.equivalente, onde = { simples: 'no quarto mais barato', medio: 'no meio', alto: 'no quarto mais caro' }[c.acabamento];
  const l = [{ nome: `${plural} ${alugar ? 'para alugar' : 'à venda'}`, valor: c.prontos.valor, como: `${c.n} ofertas de tamanho parecido, ajustadas para negociação${c.residencial || c.alvo === 'galpao' ? '' : ', local'} e tamanho. ${c.lugar.n ? `Valor do meio dos ${c.lugar.n} do mesmo prédio ou rua, com peso pequeno do bairro:` : `${c.residencial ? `Acabamento ${NOME_ACABAMENTO[c.acabamento]}, ${onde}` : 'Valor do meio'} da fila${c.doBairro ? `, com mais peso para ${t.artigo} ${c.doBairro} do bairro` : ''}:`} R$ ${porM2(c.prontos.m2)} por m², vezes ${n0(eq)} m²${Math.round(eq) === Math.round(c.bruta) ? '' : ' equivalentes'}.` }];
  if (c.valor && c.valor.sugerido) l.push({ nome: alugar ? 'Aluguel de referência' : 'Preço de referência', valor: c.valor.sugerido, fim: true, como: c.terrenoManda ? 'O terreno vazio vale mais que a casa como está. Então o valor é o do terreno.' : `Sai das ofertas de ${t.um}${c.alargou ? ' do bairro e dos vizinhos' : ' do bairro'}.` });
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
 * Conta também o tamanho (28/12/2026): no Anápolis City a fila tinha 27 casas, 16 delas com mais de
 * 200 m², e só com as de tamanho próximo a casa de 150 m² sairia 16% mais cara. No Jardim Europa a
 * diferença é de até 2%. Então o preço só com as de área próxima tem de bater com o de todas.
 *
 * Simples e alto padrão usam as pontas da fila e não foram medidos. Apartamento depende do prédio:
 * no mesmo bairro, a mesma área pede de R$ 290 a 650 mil.
 */
function paraCliente(c, imovel) {
  const nao = (motivo) => ({ pode: false, motivo }), t = c.nomes, alugar = imovel.finalidade === 'aluguel', fem = t.artigo === 'as';
  const espalhado = `${t.artigo === 'as' ? 'As' : 'Os'} ${t.varios} parecid${t.artigo} do bairro pedem preços muito diferentes: de R$ ${porM2(c.espalha.baixo)} a R$ ${porM2(c.espalha.alto)} por m².`;
  if (c.residencial === 'apartamento') return nao(c.lugar.n ? `São ${c.lugar.n} anúncios do mesmo prédio ou rua, e ${alugar ? 'o aluguel' : 'o preço'} de apartamento ainda não foi testado com buscas repetidas. Use para ter uma ideia.`
    : `O preço de apartamento depende muito do prédio${c.lugar.digitou ? `, e ${c.lugar.achados ? `só ${c.lugar.achados} ${c.lugar.achados === 1 ? 'anúncio é' : 'anúncios são'}` : 'nenhum anúncio é'} do seu` : '. Informe o prédio ou a rua'}.`);
  if (c.noBairro < CASAS_PARA_CLIENTE) return nao(`${c.noBairro === 1 ? `Só 1 ${t.um} do bairro entrou` : c.noBairro ? `Só ${c.noBairro} ${t.varios} do bairro entraram` : `${fem ? 'Nenhuma' : 'Nenhum'} ${t.um} do bairro entrou`} na conta. São ${fem ? 'precisas' : 'precisos'} ${CASAS_PARA_CLIENTE}.`);
  if (!alugar && (c.bruta < AREA_TESTADA[0] || c.bruta > AREA_TESTADA[1])) return nao(`Só casas de ${AREA_TESTADA[0]} a ${AREA_TESTADA[1]} m² foram testadas, e a sua tem ${n0(c.bruta)}. Use para ter uma ideia.`);
  if (c.terrenoManda) return nao('O terreno vazio vale mais que a casa como está. Confira antes de mandar.');
  if (c.confianca === 'baixa') return nao(espalhado);
  if (c.residencial && imovel.acabamento !== 'medio') return nao(`Só o acabamento médio foi testado. Para ${imovel.acabamento === 'alto' ? 'alto padrão' : 'casa simples'}, use para ter uma ideia.`);
  if (c.troca > TROCA) return nao(`Com outros anúncios, o preço pode mudar ${n0(c.troca * 100)}%.`);
  if (c.residencial && c.porte.n < PROXIMAS) return nao(`Só ${c.porte.n} ${c.porte.n === 1 ? `${t.um} do bairro tem` : `${t.varios} do bairro têm`} tamanho próximo do seu. São ${fem ? 'precisas' : 'precisos'} ${PROXIMAS}.`);
  if (c.residencial && Math.abs(c.porte.dif) > TROCA) return nao(`Só com ${t.artigo} ${t.varios} de tamanho próximo, o preço seria ${n0(Math.abs(c.porte.dif) * 100)}% ${c.porte.dif > 0 ? 'maior' : 'menor'}.`);
  if (!TESTADOS[alugar ? 'aluguel' : 'venda'].includes(c.alvo)) return nao(`Os anúncios concordam, mas o aluguel de ${t.um} ainda não foi testado com buscas repetidas. Use para ter uma ideia.`);
  return { pode: true, motivo: `São ${c.noBairro} ${t.varios} do bairro, e com outros anúncios o ${alugar ? 'aluguel' : 'preço'} quase não muda.${c.residencial ? ' Confira pelas fotos se o acabamento é médio.' : ''}` };
}

module.exports = { TIPOS, ALVOS, POSICAO, CASAS_PARA_CLIENTE, alvoDe, valorarResidencial, passosResidencial, paraCliente };
