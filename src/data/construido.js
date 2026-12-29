/**
 * IMÓVEL CONSTRUÍDO — valor por aproximação, sem pedir documento.
 *
 * Quem usa informa o local e uma lista de partes, cada uma com uso e área
 * aproximada. O valor sai de duas contas independentes:
 *
 *   prontos — ofertas de imóveis comerciais à venda. As partes viram "área
 *             equivalente" de loja térrea (andar vale meio, cobertura um quarto),
 *             e o valor do meio das ofertas ajustadas multiplica essa área.
 *   aluguel — o que o aluguel de cada parte sustenta, à taxa que o comprador espera.
 *
 * Com cinco ofertas ou mais e aluguel, o valor é a média das duas. O custo
 * (terreno mais construção usada) é só conferência. Se o terreno vazio valer mais
 * que o conjunto, o valor é o do terreno.
 *
 * Entram primeiro as ofertas de um terço a três vezes a área. Em 29/12/2026, tentando acertar
 * o preço de cada loja ou prédio guardado do Centro pelos outros, o erro do meio caiu de 25% para
 * 19%. No galpão foi de 46% para 40%, ainda longe.
 *
 * Pesos e limites são julgamento de mercado, não norma. Os que mais mexem no
 * resultado podem ser trocados na tela.
 *
 * Módulo puro: não acessa rede nem banco.
 */
const { soma, mediana, naFila, margem80, fatorArea, n0, milhoes, pct, arredondar } = require('./estatistica');

const PESO = { loja: 1, andar: 0.5, galpao: 0.5, cobertura: 0.25 };          // valor do m² de cada uso perto da loja térrea
const ALUGUEL = { loja: 1, lojaGrande: 0.85, andar: 0.45, galpao: 0.45, cobertura: 0.25 };   // reserva, sobre o valor do meio das lojas
const LOJA_GRANDE = 400;
const RUA_CONSTRUIDO = 0.5;                   // no construído, a rua pesa metade da diferença
const RUA = [0.5, 2], FOLGA_RUA = 0.005;      // fora da metade ao dobro é outro mercado
const AREA_MIN = 80;
const SOBRA = 2;                              // terreno além do dobro do térreo entra à parte
const MIN_BUSCA = 5;                          // com menos que isso a comparação sai do bairro
const BASTAM_ALUGUEIS = 8;                    // aluguel varia muito: com menos de oito no bairro, os vizinhos também entram
const PORTE_PARECIDO = 3;                     // loja de 200 m² não se compara com prédio de 5.000: de um terço a três vezes a área, quando há cinco
const OFERTAS_ESPALHADAS = 0.20, BASTAM_ESPALHADAS = 8;   // ofertas do bairro que variam demais só bastam a partir de oito
const PORTE_GRANDE = 1000;                    // acima disso, prédio grande de qualquer bairro ajuda
const ALUGUEL_M2 = [2, 200];                  // R$/m² por mês fora disso é erro de leitura
const ALUGUEL_ESPALHADO = 0.20;               // acima disso o valor do meio muda com um anúncio só, e a conta fica nas ofertas
const ESPERA = { meses: 24, taxa: 0.12 };     // vender em partes demora: em média um ano, a 12%
// CUB de Goiás, setembro de 2026 (Sinduscon-GO): CSL-8 normal e galpão industrial; cobertura leve é meio galpão.
const CUSTO = { loja: 2219.73, andar: 2219.73, galpao: 1259.12, cobertura: 629.56 };
const NOME = { casa: 'Casa', apartamento: 'Apartamento', loja: 'Loja térrea', sala: 'Sala', andar: 'Andar de cima', galpao: 'Galpão', cobertura: 'Cobertura de carros' };

const passoDe = (v) => (v >= 5e6 ? 5e5 : v >= 1e6 ? 1e5 : 1e4);
const redondo = (v) => Math.round(v / passoDe(v)) * passoDe(v);
const areaDe = (ps) => soma(ps.map((p) => p.area));
const custoNovo = (ps) => soma(ps.map((p) => p.area * CUSTO[p.uso]));

/** Bairro, vizinhos e cidade, nesta ordem: só alarga enquanto faltar amostra. */
function alargar(lista, bastam = MIN_BUSCA) {
  for (const nivel of [0, 1, 2]) {
    const l = lista.filter((a) => a.nivel <= nivel);
    if (l.length >= bastam || nivel === 2) return { lista: l, nivel: l.length ? Math.max(...l.map((a) => a.nivel)) : 0 };
  }
}

/** Motivo para uma oferta pronta não servir, ou null. */
function motivoPronto(a, im, usoBase) {
  if (!a.construida) return a.area ? 'Não diz a área construída.' : 'Falta a área construída.';
  if (a.uso === 'casa' || a.uso === 'apartamento') return 'É imóvel de morar, e esta conta é de imóvel comercial.';
  if (a.uso === 'sala' || a.uso === 'andar') return 'Sala em prédio não se compara com loja nem com prédio inteiro.';
  if (a.construida < AREA_MIN) return `Pequena demais: ${n0(a.construida)} m². Abaixo de ${AREA_MIN} m² o preço por m² é outro.`;
  if (usoBase === 'galpao' && a.uso !== 'galpao') return 'O seu imóvel é galpão, e este não é.';
  if (a.area > SOBRA * a.construida) return 'É oferta de terreno: o lote passa do dobro da área construída.';
  if (a.nivel == null) return `Fica em outro bairro (${a.bairro || 'não informado'}), sem base oficial para comparar os dois.`;
  // Galpão: nos anúncios da cidade, o m² não acompanha a planta, que é de terreno.
  if (usoBase !== 'galpao' && im.pgv.valor && a.pgvLocal) {
    const r = im.pgv.valor / a.pgvLocal;
    if (r < RUA[0] * (1 - FOLGA_RUA) || r > RUA[1] * (1 + FOLGA_RUA)) return `Local muito diferente: lá o m² é R$ ${n0(a.pgvLocal)} na planta da Prefeitura, aqui é R$ ${n0(im.pgv.valor)}.`;
  }
  return null;
}

/** Aluguel do m² de cada uso: valor do meio dos anúncios, ou uma parte do das lojas. */
function lerAlugueis(lista, im) {
  const fora = [], serve = [];
  for (const a of lista) {
    const area = a.construida || (a.uso === 'cobertura' ? a.area : 0), m2 = area ? a.preco / area : 0;
    const r = im.pgv.valor && a.pgvLocal ? im.pgv.valor / a.pgvLocal : 1;
    const motivo = !area ? 'Aluguel sem a área.' : m2 < ALUGUEL_M2[0] || m2 > ALUGUEL_M2[1] ? `Aluguel fora do comum: R$ ${n0(m2)} por m² ao mês.`
      : a.uso === 'predio' ? 'Aluguel de prédio inteiro: mistura loja e andar.'
        : a.uso === 'sala' ? 'Sala em prédio não se compara com loja.'
          : a.uso === 'loja' && (area < AREA_MIN || area > LOJA_GRANDE) ? `Loja fora do tamanho de comparação, de ${AREA_MIN} a ${LOJA_GRANDE} m².`
            : a.nivel == null || r < RUA[0] || r > RUA[1] ? 'Aluguel de local muito diferente.' : null;
    if (motivo) fora.push({ ...a, motivo }); else serve.push({ ...a, m2Bruto: Math.round(m2 * 100) / 100, exato: m2 });
  }
  const usos = {};
  for (const uso of ['loja', 'andar', 'galpao', 'cobertura']) {
    const g = alargar(serve.filter((a) => a.uso === uso), BASTAM_ALUGUEIS);
    if (g.lista.length >= MIN_BUSCA) usos[uso] = { m2: mediana(g.lista.map((a) => a.exato)), n: g.lista.length, nivel: g.nivel, amostras: g.lista };
  }
  return { usos, fora, serve };
}

const m2Aluguel = (p, usos) => {
  const grande = p.uso === 'loja' && p.area > LOJA_GRANDE;
  if (p.aluguelM2 != null) return p.aluguelM2;
  if (usos[p.uso]) return usos[p.uso].m2 * (grande ? ALUGUEL.lojaGrande : 1);
  return usos.loja ? usos.loja.m2 * ALUGUEL[grande ? 'lojaGrande' : p.uso] : null;
};

/**
 * @param im        imóvel lido por amostragem.js, com `partes`, `pgv` e critérios
 * @param vendas    ofertas prontas já sem repetidas nem velhas, com `nivel` e `pgvLocal`
 * @param alugueis  anúncios de aluguel, idem
 * @param terreno   { situacao, m2, valor } da conta de terreno, ou null
 */
function valorarConstruido(im, vendas, alugueis, terreno) {
  const { partes } = im, bruta = areaDe(partes), avisos = [];
  const peso = { ...PESO, ...im.pesos };
  const pesoDe = (g) => soma(partes.filter((p) => g.includes(p.uso)).map((p) => p.area * peso[p.uso]));
  const usoBase = pesoDe(['galpao']) > pesoDe(['loja', 'andar']) ? 'galpao' : 'loja';
  const eq = (ps) => soma(ps.map((p) => (p.area * peso[p.uso]) / peso[usoBase]));

  // ── Ofertas prontas ──
  const fora = [], servem = [];
  for (const a of vendas) { const m = motivoPronto(a, im, usoBase); if (m) fora.push({ ...a, motivo: m }); else servem.push(a); }
  const grandes = bruta >= PORTE_GRANDE ? servem.filter((a) => a.nivel > 0 && a.construida >= bruta / 4) : [];
  const ajustar = (a, E, pgv) => {
    const local = usoBase !== 'galpao' && pgv && a.pgvLocal ? 1 + RUA_CONSTRUIDO * (pgv / a.pgvLocal - 1) : 1;
    return { local, tamanho: fatorArea(a.construida, E), oferta: a.natureza === 'fechado' ? 1 : 1 - im.descontoOferta };
  };
  const comparavel = (a, E, pgv) => { const f = ajustar(a, E, pgv); return (a.preco / a.construida) * f.oferta * f.tamanho * f.local; };
  // Tamanho parecido primeiro: o m² de um prédio de 1.600 m² diz pouco sobre uma loja de 200.
  const E0 = eq(partes), pertoDe = (a) => a.construida >= E0 / PORTE_PARECIDO && a.construida <= E0 * PORTE_PARECIDO, doPorte = servem.filter((a) => pertoDe(a) && !grandes.includes(a)), soPorte = doPorte.length >= MIN_BUSCA;
  const resto = soPorte ? doPorte : servem.filter((a) => !grandes.includes(a));
  let alarga = alargar(resto);
  // Poucas ofertas de preços muito diferentes não firmam o valor: os outros bairros entram, ajustados pela planta.
  if (alarga.lista.length < BASTAM_ESPALHADAS && margem80(alarga.lista.map((a) => comparavel(a, eq(partes), im.pgv.valor))) > OFERTAS_ESPALHADAS) alarga = alargar(resto, BASTAM_ESPALHADAS);
  const dentro = [...alarga.lista, ...grandes];
  servem.filter((a) => !dentro.includes(a)).forEach((a) => fora.push({ ...a, motivo: soPorte && !pertoDe(a) ? `Tamanho muito diferente: ${n0(a.construida)} m² contra ${n0(E0)} m², e há ofertas mais parecidas.` : `Fica em outro bairro (${a.bairro}), e ${im.bairro} já tem ofertas que bastam.` }));
  const n = dentro.length;

  // ── Aluguel ──
  const rendas = lerAlugueis(alugueis, im);
  const liquido = (bruto, pago) => bruto * (pago ? 1 : 1 - im.renda.negociacao / 100) * (1 - im.renda.vacancia / 100);
  const contaAluguel = (ps, fracao = 1) => {
    let bruto = 0;
    if (im.renda.aluguel) bruto = im.renda.aluguel * fracao;
    else for (const p of ps) { const m2 = m2Aluguel(p, rendas.usos); if (m2 == null) return null; bruto += (p.areaAluguel || p.area) * m2; }
    return { bruto, valor: (liquido(bruto, im.renda.aluguel && !im.renda.estimado) * 12) / (im.renda.taxa / 100) };
  };

  // Aluguéis de R$ 7 a R$ 80 por m² não dizem quanto vale a loja: com cinco ofertas ou mais, eles ficam fora da conta.
  const doUso = im.renda.aluguel ? null : rendas.usos[usoBase] || rendas.usos.loja, porM2 = doUso ? doUso.amostras.map((a) => a.exato) : [];
  const margemAluguel = doUso ? margem80(porM2) : 0;
  const solto = margemAluguel > ALUGUEL_ESPALHADO && n >= 5 ? { minimo: Math.min(...porM2), maximo: Math.max(...porM2), n: porM2.length } : null;

  const conta = (ps) => {
    const E = eq(ps), v = n >= 3 ? dentro.map((a) => comparavel(a, E, im.pgv.valor)) : null;
    const prontos = v && { m2: mediana(v), valor: mediana(v) * E, equivalente: E, margem: margem80(v) };
    const aluguel = solto ? null : contaAluguel(ps);
    // Três ou quatro ofertas valem um terço; cinco ou mais, metade.
    const k = !aluguel ? 1 : !prontos ? 0 : n >= 5 ? 1 / 2 : 1 / 3;
    return { prontos, aluguel, k, valor: prontos || aluguel ? k * (prontos ? prontos.valor : 0) + (1 - k) * (aluguel ? aluguel.valor : 0) : null };
  };
  const base = conta(partes), { prontos, aluguel } = base;
  // Área total digitada como loja térrea infla o valor: andar vale metade.
  const terreo = areaDe(partes.filter((p) => p.uso !== 'andar'));
  if (im.area && terreo > im.area * 1.05) avisos.push(`O térreo informado, ${n0(terreo)} m², não cabe em ${n0(im.area)} m² de terreno. Separe o que é andar de cima: ele vale menos que loja.`);
  else if (partes.length === 1 && partes[0].uso === 'loja' && bruta > 600) avisos.push('Se parte dessa área é andar de cima, galpão ou cobertura, separe. Eles valem menos que loja térrea, e o valor muda.');

  // ── Terreno: sobra, custo e trava ──
  const novo = custoNovo(partes), obra = novo * (im.construcoes.resta / 100);
  const custo = terreno ? { terreno: terreno.valor, novo, obra, valor: terreno.valor + obra } : null;
  const sobraM2 = im.area ? Math.max(0, im.area - SOBRA * terreo) : 0;
  if (sobraM2 && !terreno) avisos.push(`Sobram ${n0(sobraM2)} m² de terreno, e faltam ofertas de terreno para somar essa parte.`);
  const sobra = sobraM2 && terreno ? sobraM2 * terreno.m2 : 0;

  const amostras = dentro.map((a) => {
    const f = ajustar(a, prontos ? prontos.equivalente : eq(partes), im.pgv.valor), bruto = a.preco / a.construida;
    let v = bruto;
    const passo = (nome, x, motivo) => { const de = v; v *= x; return { nome, fator: Math.round(x * 1000) / 1000, pct: pct(x), de: Math.round(de), para: Math.round(v), motivo }; };
    const passos = [
      passo('Pedido ou fechado', f.oferta, a.natureza === 'fechado' ? 'Preço fechado: entra como foi pago.' : `É preço pedido, e o negócio costuma fechar abaixo. ${im.descontoMotivo}`),
      passo('Tamanho', f.tamanho, `${n0(a.construida)} m² contra ${n0(eq(partes))} m² equivalentes: área maior vale menos por m².`),
      passo('Localização', f.local, usoBase === 'galpao' && a.nivel ? 'Galpão de outro bairro: entra sem ajuste de local.' : usoBase === 'galpao' || !im.pgv.valor || !a.pgvLocal ? 'Mesmo bairro.' : `O m² de lá vale R$ ${n0(a.pgvLocal)} na planta da Prefeitura${a.ruaIncerta ? ', pela mediana do bairro' : ''}; o seu, R$ ${n0(im.pgv.valor)}. No construído, entra metade da diferença.`),
    ];
    return { ...a, m2Bruto: Math.round(bruto), m2Ajustado: Math.round(v), exato: v, ajusteTotal: v / bruto, parecida: a.construida >= bruta / 4 && a.construida <= bruta * 4, passos };
  }).sort((x, y) => x.exato - y.exato);

  const partesLidas = partes.map((p) => ({ ...p, equivalente: (p.area * peso[p.uso]) / peso[usoBase], peso: peso[p.uso] / peso[usoBase], aluguel: im.renda.aluguel ? null : m2Aluguel(p, rendas.usos) }));
  const saida = {
    bruta, usoBase, partes: partesLidas, n, k: base.k, amostras, alargou: alarga.nivel,
    prontos: prontos && { ...prontos, m2: prontos.m2 },
    aluguel: aluguel && { ...aluguel, pago: !!(im.renda.aluguel && !im.renda.estimado), informado: !!im.renda.aluguel, usos: rendas.usos },
    alugueisLidos: rendas.serve, aluguelSolto: solto, sobraM2, sobra, custo, terrenoManda: false,
  };
  fora.push(...rendas.fora);
  if (base.valor == null) {
    return { ...saida, situacao: 'insuficiente', confianca: 'insuficiente', valor: null, fora,
      avisos: [`Faltam ofertas prontas e aluguéis para dar um preço: ${n ? `só ${n === 1 ? '1 oferta serve' : `${n} ofertas servem`}` : 'nenhuma oferta serviu'}. São precisas 3 ofertas, ou 5 aluguéis de loja.`, ...avisos] };
  }

  let valor = base.valor + sobra, situacao = 'preco', manda = false;
  if (terreno && terreno.valor > valor) {
    if (terreno.situacao === 'preco') { manda = true; valor = terreno.valor; avisos.push('O terreno vazio vale mais que o imóvel como está: o valor é o do terreno.'); }
    else avisos.push('O terreno vazio pode valer mais que o imóvel como está. Faltam ofertas de terreno para confirmar.');
  }
  const dif = prontos && aluguel ? Math.abs(prontos.valor / aluguel.valor - 1) : null;
  if (!prontos) { situacao = 'faixa'; avisos.push(`Só ${n === 1 ? '1 oferta pronta serve' : n ? `${n} ofertas prontas servem` : 'o aluguel serviu, sem oferta pronta'}. Com 3 dá para sugerir um preço.`); }
  else if (!aluguel && n < 5) { situacao = 'faixa'; avisos.push(`Sem a conta do aluguel, são precisas 5 ofertas prontas para um preço, e há ${n}.`); }
  // Quando o terreno decide, o desencontro das duas contas não muda o valor.
  if (dif > 0.5 && !manda) { situacao = 'faixa'; avisos.push(`As duas contas não combinam: ${milhoes(prontos.valor)} pelas ofertas e ${milhoes(aluguel.valor)} pelo aluguel. Por isso só a faixa.`); }
  if (solto) avisos.push(`Os aluguéis pedem preços muito diferentes, de R$ ${n0(solto.minimo)} a R$ ${n0(solto.maximo)} por m², e ficaram fora da conta. O aluguel pago hoje, se houver, firma o valor.`);
  else if (prontos && !aluguel) avisos.push('Faltam aluguéis para a segunda conta: são precisos 5 anúncios de loja.');
  if (custo && !manda && valor > 1.25 * custo.valor) avisos.push(`O valor passa do custo de fazer outro igual, ${milhoes(custo.valor)}. Confira as amostras.`);

  // Faixa: a menor e a maior entre a área mínima e a máxima, as duas contas e a margem das ofertas.
  const ext = (k) => conta(partes.map((p) => { const f = p[k] ? p[k] / p.area : 1; return { ...p, area: p.area * f, areaAluguel: p.areaAluguel && !p.areaAluguelFixa ? p.areaAluguel * f : p.areaAluguel }; })).valor + sobra;
  const juntas = prontos && aluguel ? Math.hypot(base.k * prontos.margem, (1 - base.k) * margemAluguel) : 0;
  // A margem da média diz pouco sobre um imóvel só: a faixa cobre ao menos a metade do meio das ofertas.
  const fila = n >= MIN_BUSCA && prontos ? amostras.map((a) => a.exato) : [], miolo = fila.length ? base.k * Math.max(1 - naFila(fila, 0.25) / prontos.m2, naFila(fila, 0.75) / prontos.m2 - 1) : 0;
  const margem = Math.max(0.10, miolo, prontos ? prontos.margem : 0, juntas, situacao === 'faixa' || !prontos || !aluguel ? 0.25 : 0);
  const pontas = manda ? [valor * 0.85, valor * 1.15]
    : [ext('min'), ext('max'), valor * (1 - margem), valor * (1 + margem), prontos && prontos.valor + sobra, aluguel && aluguel.valor + sobra].filter(Boolean);
  const [minimo, maximo] = [redondo(Math.min(...pontas)), redondo(Math.max(...pontas))];

  // Confiança média sem documento nenhum. Alta só com área medida, aluguel pago e três vendas fechadas.
  const folga = Math.max(0, ...['min', 'max'].map((k) => Math.abs(soma(partes.map((p) => p[k] || p.area)) / bruta - 1)));
  const boa = !manda && situacao === 'preco' && n >= 8 && dif != null && dif <= 0.20 && prontos.margem <= 0.20 && folga <= 0.30 && dentro.filter((a) => a.nivel === 0).length >= MIN_BUSCA;
  const fechadas = dentro.filter((a) => a.natureza === 'fechado').length;
  const confianca = !boa ? 'baixa' : im.areaMedida && saida.aluguel.pago && fechadas >= 3 ? 'alta' : 'media';

  // Repartição entre as partes: as mesmas contas, no tamanho e na rua de cada uma.
  let porParte = null;
  const nomes = [...new Set(partes.map((p) => p.nome))];
  if (situacao === 'preco' && !manda && !sobra && nomes.length > 1 && prontos && aluguel) {
    const total = eq(partes);
    const sos = nomes.map((nome) => {
      const ps = partes.filter((p) => p.nome === nome), E = eq(ps);
      return { nome, ps, pronto: mediana(dentro.map((a) => comparavel(a, E, ps[0].pgv || im.pgv.valor))) * E, renda: contaAluguel(ps, E / total).valor };
    });
    const S = soma(sos.map((x) => x.pronto));
    porParte = sos.map((x) => ({ nome: x.nome, area: areaDe(x.ps), usos: [...new Set(x.ps.map((p) => p.uso))],
      junto: (base.k * x.pronto * prontos.valor) / S + (1 - base.k) * x.renda, sozinha: base.k * x.pronto + (1 - base.k) * x.renda }));
  }
  // Quanto muda com mais área, refazendo a conta: conjunto maior vale um pouco menos por m².
  const usoMaior = ['andar', 'galpao', 'loja', 'cobertura'].find((u) => partes.some((p) => p.uso === u)), extra = bruta >= 2000 ? 1000 : bruta >= 300 ? 100 : 10;
  const maisArea = im.renda.aluguel ? null : { uso: usoMaior, m2: extra, valor: conta(partes.map((p, i) => (i === partes.findIndex((x) => x.uso === usoMaior) ? { ...p, area: p.area + extra } : p))).valor - base.valor };
  const sozinhas = porParte ? soma(porParte.map((x) => x.sozinha)) : null;
  return { ...saida, situacao, confianca, dif, margem, margemAluguel, terrenoManda: manda, porParte, avisos, fora, fechadas,
    sozinhas, sozinhasHoje: sozinhas && sozinhas / (1 + ESPERA.taxa) ** (ESPERA.meses / 24),
    exato: valor, maisArea, comoEsta: base.valor + sobra, valor: { minimo, sugerido: situacao === 'preco' ? arredondar(valor) : null, maximo } };
}

/** A conta em frases, para a tela e o PDF contarem a mesma história. */
function passosDe(c, im) {
  const l = [], mil = (v) => (v >= 1e4 ? `R$ ${n0(v / 1000)} mil` : `R$ ${n0(v)}`), r = im.renda;
  if (c.prontos) l.push({ nome: 'Imóveis prontos à venda', valor: c.prontos.valor, como: `Valor do meio de ${c.n} ${c.n === 1 ? 'oferta, ajustada' : 'ofertas, ajustadas'} para negociação${im.pgv.valor ? ', tamanho e rua' : ' e tamanho'}: R$ ${n0(c.prontos.m2)} por m² ${c.usoBase === 'galpao' ? 'de galpão' : 'de loja'}, vezes ${n0(c.prontos.equivalente)} m²${Math.round(c.prontos.equivalente) !== Math.round(c.bruta) ? ' equivalentes' : ''}.` });
  if (c.aluguel) l.push({ nome: 'O que o aluguel sustenta', valor: c.aluguel.valor, como: `${c.aluguel.pago ? 'Aluguel pago hoje' : 'Aluguel estimado'} de ${mil(c.aluguel.bruto)} por mês, menos ${c.aluguel.pago ? '' : `${n0(r.negociacao)}% de negociação e `}${n0(r.vacancia)}% de tempo vago, a ${String(r.taxa).replace('.', ',')}% ao ano.` });
  if (c.sobra) l.push({ nome: 'Terreno que sobra', valor: c.sobra, como: `${n0(c.sobraM2)} m² além do dobro da área térrea, pelo preço do terreno.` });
  if (c.valor && c.valor.sugerido) {
    const juntas = c.terrenoManda ? `O terreno vazio vale mais que o imóvel como está, de ${milhoes(c.comoEsta)}. Então o valor é o do terreno.`
      : c.prontos && c.aluguel ? (c.k === 1 / 2 ? 'Média das duas contas' : 'Um terço das ofertas, que são poucas, e dois terços do aluguel') + (c.sobra ? ', mais o terreno que sobra.' : '.') : c.aluguelSolto ? 'Só as ofertas prontas: os aluguéis variam demais para entrar na conta.' : 'Só as ofertas prontas, por falta de aluguéis para comparar.';
    const custo = c.custo && !c.terrenoManda ? ` O custo do terreno mais as construções usadas, de ${milhoes(c.custo.valor)}, fica ${c.custo.valor < c.valor.minimo ? 'abaixo da' : c.custo.valor > c.valor.maximo ? 'acima da' : 'dentro da'} faixa.` : '';
    l.push({ nome: 'Preço de referência', valor: c.valor.sugerido, como: juntas + custo, fim: true });
  }
  return l;
}

module.exports = { MIN_BUSCA, BASTAM_ALUGUEIS, AREA_MIN, LOJA_GRANDE, passosDe, valorarConstruido, custoNovo, areaDe, PESO, CUSTO, NOME };
