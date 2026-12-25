const PDFDocument = require('pdfkit');
const path = require('path');
const { CORRETOR, CRECI_F, CRECI_J, RAZAO, ENDERECO, CONTATO } = require('./marca');
const { PADRAO, CUSTO_NOVO } = require('./amostragem');

/**
 * PDF da Amostragem, no visual da Bens. Duas versões do mesmo estudo:
 *   cliente  — o valor, por que ele, os terrenos comparados e os limites
 *   tecnica  — o mesmo, mais os critérios, os ajustes de cada amostra e as excluídas
 *
 * Todo número vem do cálculo refeito no servidor; nenhuma frase é escrita à mão
 * para um imóvel. A assinatura digitalizada só entra quando pedida (opts.assinar).
 */

const BLUE = '#013EF8', INK = '#0e1729', MUTED = '#5a6a86', LABEL = '#6b7a96';
const LINE = '#d6e0f0', BAND = '#eef3ff', WHITE = '#FFFFFF', SOFT = '#cfe0ff', ZEBRA = '#f6f8fc';
const LOGO = path.join(__dirname, '..', '..', 'public', 'bens-logo-white.png');
const PW = 595.28, PH = 841.89, LX = 44, RX = PW - 44, W = RX - LX, TOPO = 90, FIM = PH - 58;
const VALIDADE_DIAS = 90;

const n0 = (v) => Math.round(Number(v) || 0).toLocaleString('pt-BR');
const dec = (v, casas = 1) => Number(v).toLocaleString('pt-BR', { minimumFractionDigits: casas, maximumFractionDigits: casas });
const rs = (v) => `R$ ${n0(v)}`;
const milhoes = (v) => { const m = Math.round(v / 1e5) / 10; return v >= 999500 ? `R$ ${dec(m)} ${m < 2 ? 'milhão' : 'milhões'}` : `R$ ${n0(v / 1000)} mil`; };
const curto = (v) => (v >= 999500 ? `R$ ${dec(v / 1e6, 2)} mi` : `R$ ${n0(v / 1000)} mil`);
const decimo = (v) => Math.round(v / 1e5) * 1e5;
const pct = (v) => `${v > 0 ? '+' : ''}${String(Math.round(v * 10) / 10).replace('.', ',')}%`;
const lista = (v) => (v.length < 2 ? v.join('') : `${v.slice(0, -1).join(', ')} e ${v[v.length - 1]}`);
const plural = (n, um, varios) => `${n} ${n === 1 ? um : varios}`;
const dia = (d) => { const p = String(d || '').slice(0, 10).split('-'); return p.length === 3 ? `${p[2]}/${p[1]}/${p[0]}` : 'sem data'; };
const dataBR = (d) => d.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
// A Helvetica do PDF não tem emoji nem parte dos símbolos.
const limpo = (s) => String(s == null ? '' : s).replace(/[−–—]/g, '-').replace(/[“”]/g, '"').replace(/[‘’]/g, "'").replace(/[^\x20-\x7E\u00A0-\u00FF]/g, '').replace(/\s+/g, ' ').trim();

// Os motivos foram escritos para a tela, falando com o corretor. No papel falam do estudo.
const doEstudo = (s) => limpo(s).replace(/\bUsei\b/g, 'Usamos').replace(/\b(o|do) seu imóvel/g, (_, p) => (p === 'o' ? 'este imóvel' : 'deste imóvel'))
  .split(/(?<=\.) /).filter((f) => !/^(Procure|Descubra|Corrija|Inclua|Informe)\b/.test(f)).join(' ');

/** Textos do estudo, tirados só do resultado. Separado do desenho para dar para testar. */
function conteudo(r) {
  const im = r.imovel, tudo = !!(r.conjunto && r.conjunto.valor), v = r.valor, t = r.terreno;
  const construida = im.base === 'construida';
  const contas = tudo ? [...r.conjunto.contas].sort((a, b) => a.valor - b.valor) : [];
  const renda = im.renda, c = im.construcoes, areaPredio = c.lojas + c.galpoes;
  const fechadas = r.contagem.fechadas, usadas = r.contagem.usadas;
  const coisa = construida ? 'imóveis' : 'terrenos';

  const resumo = [];
  if (tudo && t && t.sugerido && v.sugerido) {
    const p = Math.round((t.sugerido / v.sugerido) * 100);
    if (p >= 60 && p < 100) resumo.push(`**O ponto pesa mais que os prédios.** O terreno responde por cerca de ${p}% do valor.`);
    else if (p >= 100) resumo.push('**O preço está no terreno.** Sozinho, ele vale tanto quanto o conjunto.');
  }
  if (im.frentes.length > 1) resumo.push(`**São ${im.frentes.length} frentes:** ${lista(im.frentes.map((f) => limpo(f.rua)))}.`);
  resumo.push(`**Comparamos ${plural(usadas, 'oferta', 'ofertas')}** de ${coisa}, ${r.contagem.parecidas} de porte parecido${fechadas ? `, e ${plural(fechadas, 'é negócio fechado', 'são negócios fechados')}` : ''}.`);
  if (contas.length > 1) resumo.push(`**A faixa vem de ${contas.length} contas diferentes.** A menor é a de ${contas[0].nome.toLowerCase()}; a maior, a de ${contas[contas.length - 1].nome.toLowerCase()}.`);

  const ressalvas = [];
  ressalvas.push(fechadas === usadas ? 'o estudo usa negócios fechados' : fechadas ? 'o estudo mistura negócios fechados e preços pedidos em anúncios' : 'o estudo usa preços pedidos em anúncios, não preços de venda fechada');
  if (r.contagem.parecidas < 2) ressalvas.push(r.contagem.parecidas ? 'só uma oferta tem porte parecido com o do imóvel' : 'nenhuma oferta tem porte parecido com o do imóvel');
  if (r.contagem.semRua) ressalvas.push(`${plural(r.contagem.semRua, 'anúncio não informa', 'anúncios não informam')} a rua`);
  if (tudo && !c.valor && areaPredio) ressalvas.push('a área construída foi informada, sem medição');
  if (tudo && renda.aluguel && renda.estimado) ressalvas.push('o aluguel é estimado');

  const muda = [];
  if (tudo && renda.aluguel) muda.push(`**Aluguel:** cada R$ 10 mil por mês muda a conta do aluguel em ${milhoes((10000 * (renda.estimado ? 1 - PADRAO.negociacao / 100 : 1) * (1 - renda.vacancia / 100) * 12) / (renda.taxa / 100))}.`);
  if (tudo && !c.valor && c.lojas) muda.push(`**Área construída:** cada 1.000 m² de lojas e andares muda a conta das construções em ${milhoes(1000 * CUSTO_NOVO.lojas * (c.resta / 100))}.`);
  else if (tudo && !c.valor && c.galpoes) muda.push(`**Área construída:** cada 1.000 m² de galpão muda a conta das construções em ${milhoes(1000 * CUSTO_NOVO.galpoes * (c.resta / 100))}.`);
  muda.push('**Matrícula:** se houver mais de uma, o valor vale para a venda do conjunto.');
  muda.push('**Uso do solo:** a certidão da Prefeitura confirma quanto se pode construir.');

  const criterios = [];
  if (!construida && im.pgv.valor) criterios.push(im.pgv.porRua ? `**Valor da rua:** ${rs(im.pgv.valor)} por m² na planta da Prefeitura${im.frentes.filter((f) => f.pgv).length > 1 ? ', média das frentes pela medida de cada uma' : ''}.` : `**Valor do bairro:** ${rs(im.pgv.valor)} por m² na planta da Prefeitura.`);
  criterios.push(`**Preço pedido:** ${pct(-im.descontoOferta * 100)} até fechar. ${limpo(im.descontoMotivo)}`);
  criterios.push('**Tamanho:** área da amostra dividida pela do imóvel, elevada a 1/4 se a diferença for de até 30%, ou a 1/8 se for maior.');
  if (im.ajusteImovel) criterios.push(`**Ajuste do imóvel:** ${pct(im.ajusteImovel)}${im.ajusteMotivo ? ` por ${limpo(im.ajusteMotivo)}` : ''}.`);
  if (tudo && !c.valor && areaPredio) criterios.push(`**Construções:** ${lista([c.lojas && `${n0(c.lojas)} m² de lojas e andares a ${rs(CUSTO_NOVO.lojas)}`, c.galpoes && `${n0(c.galpoes)} m² de galpão a ${rs(CUSTO_NOVO.galpoes)}`].filter(Boolean))} por m² (CUB de Goiás, setembro de 2026), valendo ${n0(c.resta)}% do custo novo.`);
  if (tudo && renda.aluguel) criterios.push(`**Aluguel:** ${n0(renda.vacancia)}% do tempo vago e renda de ${String(renda.taxa).replace('.', ',')}% ao ano${renda.estimado ? `, com ${PADRAO.negociacao}% de negociação por ser estimado` : ''}.`);
  criterios.push(`**Faixa ${construida ? 'do imóvel' : 'do terreno'}:** intervalo de 80% de confiança da média, amplitude de ${r.amplitudePct}%.${tudo ? ' No conjunto, da menor à maior conta.' : ''}`);
  criterios.push(`**Confiança:** ${r.confianca === 'media' ? 'média' : r.confianca}.${r.falta.length ? ` ${r.falta.map(doEstudo).filter(Boolean).join(' ')}` : ''}`);

  return { im, tudo, v, t, construida, contas, resumo, ressalvas, muda, criterios };
}

function gerarAmostragemPdf(r, opts = {}) {
  if (!r || !r.valor) return Promise.reject(new Error('Sem amostras suficientes não há valor para pôr no PDF.'));
  const tecnica = opts.versao === 'tecnica';
  const hoje = opts.hoje || new Date();
  const emissao = dataBR(hoje), validade = dataBR(new Date(hoje.getTime() + VALIDADE_DIAS * 864e5));
  const { im, tudo, v, t, construida, contas, resumo, ressalvas, muda, criterios } = conteudo(r);
  const onde = limpo([im.frentes.length ? im.frentes[0].rua : im.endereco, im.bairro, im.cidade].filter(Boolean).join(', '));

  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', bufferPages: true, margins: { top: 0, bottom: 0, left: LX, right: 44 }, info: { Title: `Estudo de valor de mercado - ${onde}`, Author: RAZAO } });
    const partes = [];
    doc.on('data', (d) => partes.push(d));
    doc.on('end', () => resolve(Buffer.concat(partes)));
    doc.on('error', reject);
    let y = TOPO;

    // ── Peças. O texto é quebrado aqui, linha por linha, para saber a altura
    //    exata antes de desenhar e nunca deixar o PDFKit abrir página sozinho.
    const fonte = (negrito, tam) => doc.font(negrito ? 'Helvetica-Bold' : 'Helvetica').fontSize(tam);
    function linha(x, topo, s, { tam = 11, negrito = false, cor = INK, lado = 'l', max } = {}) {
      fonte(negrito, tam);
      s = limpo(s);
      if (max) while (s.length > 4 && doc.widthOfString(s) > max) s = `${s.replace(/\.\.\.$/, '').slice(0, -1).trim()}...`;
      const larg = lado === 'l' ? 0 : doc.widthOfString(s);
      doc.fillColor(cor).text(s, lado === 'r' ? x - larg : lado === 'c' ? x - larg / 2 : x, topo, { lineBreak: false });
    }
    function quebrar(s, larg, tam) {
      const linhas = [[]];
      let usado = 0;
      s.split('**').forEach((trecho, i) => {
        const negrito = i % 2 === 1;
        fonte(negrito, tam);
        const espaco = doc.widthOfString(' ');
        limpo(trecho).split(' ').filter(Boolean).forEach((palavra, k) => {
          const w = doc.widthOfString(palavra);
          // Pontuação colada ao negrito anterior não ganha espaço.
          const cola = k === 0 && linhas[linhas.length - 1].length && !/^\s/.test(trecho) && /^[.,;:)]/.test(palavra);
          const antes = linhas[linhas.length - 1].length && !cola ? espaco : 0;
          if (usado + antes + w > larg && linhas[linhas.length - 1].length) { linhas.push([]); usado = 0; linhas[linhas.length - 1].push({ palavra, negrito, x: 0 }); usado = w; }
          else { linhas[linhas.length - 1].push({ palavra, negrito, x: usado + antes }); usado += antes + w; }
        });
      });
      return linhas;
    }
    const alturaDe = (s, larg, tam) => quebrar(s, larg, tam).length * tam * 1.38;
    function para(x, topo, larg, s, { tam = 11, cor = INK } = {}) {
      const passo = tam * 1.38;
      quebrar(s, larg, tam).forEach((l, i) => l.forEach((p) => {
        fonte(p.negrito, tam).fillColor(cor).text(p.palavra, x + p.x, topo + i * passo, { lineBreak: false });
      }));
      return topo + alturaDe(s, larg, tam);
    }
    const caixa = (x, topo, w, h, cor, borda, raio = 0) => {
      const d = () => (raio ? doc.roundedRect(x, topo, w, h, raio) : doc.rect(x, topo, w, h));
      if (cor) d().fill(cor);
      if (borda) d().lineWidth(0.6).strokeColor(borda).stroke();
    };
    const cabe = (h) => { if (y + h > FIM) { doc.addPage(); y = TOPO; } };
    const faixa = (s, depois = 40) => { cabe(34 + depois); caixa(LX, y, W, 22, BLUE); linha(LX + 10, y + 6, s, { tam: 11, negrito: true, cor: WHITE }); y += 33; };
    const texto = (s, o = {}) => { const tam = o.tam || 11; cabe(alturaDe(s, W, tam)); y = para(LX, y, W, s, { tam, ...o }) + (o.depois == null ? 8 : o.depois); };
    const topicos = (itens, tam = 11, depois = 5) => itens.forEach((s) => {
      cabe(alturaDe(s, W - 17, tam));
      doc.circle(LX + 5, y + tam * 0.45, 2.5).fill(BLUE);
      y = para(LX + 17, y, W - 17, s, { tam }) + depois;
    });
    const celula = (x, topo, w, rotulo, valor) => {
      caixa(x, topo, w, 36, null, LINE);
      linha(x + 8, topo + 6, rotulo, { tam: 8.5, cor: LABEL });
      if (valor) linha(x + 8, topo + 18, valor, { tam: 11, negrito: true, max: w - 16 });
    };
    // colunas: [fração da largura, lado, título]
    function tabela(cols, linhas, tam = 10) {
      const alt = tam + 8, cab = () => {
        caixa(LX, y, W, 19, BAND);
        cols.forEach(([f, lado, tit]) => linha(LX + 6 + (W - 12) * f, y + 5, tit, { tam: 9, negrito: true, cor: MUTED, lado }));
        y += 19;
      };
      cabe(19 + alt * 2); cab();
      linhas.forEach((l, i) => {
        if (y + alt > FIM) { doc.addPage(); y = TOPO; cab(); }
        if (i % 2) caixa(LX, y, W, alt, ZEBRA);
        cols.forEach(([f, lado, , larg], k) => linha(LX + 6 + (W - 12) * f, y + 4.5, l[k], { tam, negrito: k === 0 || k === cols.length - 1, lado, max: larg && (W - 12) * larg }));
        doc.moveTo(LX, y + alt).lineTo(RX, y + alt).lineWidth(0.3).strokeColor(LINE).stroke();
        y += alt;
      });
    }

    // ── Página 1: o valor ───────────────────────────────────────────
    linha(LX, y, construida ? 'Quanto vale o imóvel' : tudo ? 'Quanto vale o imóvel' : 'Quanto vale o terreno', { tam: 22, negrito: true }); y += 28;
    linha(LX, y, onde, { tam: 12, cor: BLUE, max: W }); y += 24;
    const a = W * 0.62;
    celula(LX, y, a, 'Cliente', opts.cliente); celula(LX + a, y, W - a, 'Data do estudo', emissao); y += 36;
    celula(LX, y, a, 'Imóvel', `${tudo ? 'Terreno com construções' : construida ? 'Imóvel comercial' : 'Terreno'}, ${im.bairro}`);
    celula(LX + a, y, W - a, construida ? 'Área construída' : 'Terreno', `${Number(im.area).toLocaleString('pt-BR', { maximumFractionDigits: 2 })} m²`); y += 50;

    caixa(LX, y, W, 152, BLUE, null, 10);
    linha(LX + 20, y + 17, `${v.sugerido ? 'VALOR DE MERCADO ESTIMADO' : 'FAIXA DE VALOR ESTIMADA'}, ${tudo ? 'COM AS CONSTRUÇÕES' : construida ? 'ÁREA CONSTRUÍDA' : 'SÓ O TERRENO'}`, { tam: 9.5, negrito: true, cor: SOFT });
    linha(LX + 20, y + (v.sugerido ? 38 : 42), v.sugerido ? milhoes(v.sugerido) : `${curto(v.minimo)} a ${curto(v.maximo)}`, { tam: v.sugerido ? 38 : 28, negrito: true, cor: WHITE });
    if (v.sugerido) {
      linha(RX - 20, y + 40, rs(v.sugerido / im.area), { tam: 18, negrito: true, cor: WHITE, lado: 'r' });
      linha(RX - 20, y + 60, construida ? 'por m² construído' : 'por m² de terreno', { tam: 9.5, cor: SOFT, lado: 'r' });
    }
    const bx = LX + 20, bw = W - 40, by = y + 98;
    doc.roundedRect(bx, by, bw, 8, 4).fill('#4b76fb');
    if (v.sugerido && v.maximo > v.minimo) doc.circle(bx + (bw * (v.sugerido - v.minimo)) / (v.maximo - v.minimo), by + 4, 7).fill(WHITE);
    linha(bx, by + 17, milhoes(v.minimo), { tam: 12, negrito: true, cor: WHITE }); linha(bx, by + 32, tudo ? 'menor conta' : 'mínimo', { tam: 9.5, cor: SOFT });
    linha(bx + bw, by + 17, milhoes(v.maximo), { tam: 12, negrito: true, cor: WHITE, lado: 'r' }); linha(bx + bw, by + 32, tudo ? 'maior conta' : 'máximo', { tam: 9.5, cor: SOFT, lado: 'r' });
    y += 166;

    if (tudo && t) {
      const cw = (W - 14) / 2, soma = v.sugerido && t.sugerido ? decimo(v.sugerido) - decimo(t.sugerido) : 0; // dos valores já arredondados, para a soma fechar no papel
      const quadros = [['Só o terreno', t.sugerido ? milhoes(t.sugerido) : 'Só a faixa', `Faixa de ${curto(t.minimo)} a ${curto(t.maximo)}`]];
      if (soma > 0) quadros.push(['O que as construções somam', milhoes(soma), 'Depende da medição e dos aluguéis']);
      quadros.forEach(([q, val, d], i) => {
        const x = LX + i * (cw + 14);
        caixa(x, y, cw, 72, BAND, null, 8);
        linha(x + 14, y + 10, q, { tam: 10.5, cor: MUTED }); linha(x + 14, y + 27, val, { tam: 19, negrito: true, cor: BLUE }); linha(x + 14, y + 52, d, { tam: 9.8, cor: MUTED });
      });
      y += 88;
    }
    faixa('EM POUCAS PALAVRAS');
    topicos(resumo, 12, 8);
    y += 4;
    const aviso = `**Leia junto com o valor:** ${lista(ressalvas)}.`, ha = alturaDe(aviso, W - 28, 11) + 18;
    cabe(ha);
    caixa(LX, y, W, ha, ZEBRA, LINE, 6); para(LX + 14, y + 9, W - 28, aviso); y += ha;

    // ── O imóvel e a conta ──────────────────────────────────────────
    doc.addPage(); y = TOPO;
    if (im.frentes.length) {
      faixa(im.frentes.length > 1 ? 'AS FRENTES DO IMÓVEL' : 'A FRENTE DO IMÓVEL');
      tabela([[0, 'l', 'Rua', 0.5], [0.58, 'r', 'Medida'], [1, 'r', 'Valor do m² na planta da Prefeitura']],
        im.frentes.map((f) => [f.rua, f.medida ? `${dec(f.medida, f.medida % 1 ? 1 : 0)} m` : 'não informada', f.pgv ? rs(f.pgv) : 'não localizado']));
      y += 18;
    }
    if (contas.length) {
      faixa('COMO CHEGAMOS AO VALOR', 90);
      texto(`Fizemos ${contas.length === 2 ? 'duas' : 'três'} contas diferentes. O valor estimado é a média delas, e a faixa vai da menor à maior.`, { depois: 12 });
      const cheio = W - 92, maior = contas[contas.length - 1].valor;
      contas.forEach((x) => {
        cabe(38 + alturaDe(x.como, cheio, 10.3));
        linha(LX, y, x.nome, { tam: 11.5, negrito: true }); y += 17;
        doc.roundedRect(LX, y, cheio, 15, 3).fill(BAND); doc.roundedRect(LX, y, Math.max(8, (cheio * x.valor) / maior), 15, 3).fill(BLUE);
        linha(RX, y + 1, curto(x.valor), { tam: 13, negrito: true, lado: 'r' }); y += 20;
        y = para(LX, y, cheio, x.como, { tam: 10.3, cor: MUTED }) + 11;
      });
      cabe(40);
      caixa(LX, y, W, 34, BAND, null, 6);
      linha(LX + 12, y + 11, `Média das ${contas.length === 2 ? 'duas' : 'três'} contas`, { tam: 12, negrito: true }); linha(RX - 12, y + 10, milhoes(v.sugerido), { tam: 15, negrito: true, cor: BLUE, lado: 'r' });
      y += 52;
    }

    faixa(construida ? 'IMÓVEIS COMPARADOS' : 'TERRENOS COMPARADOS', 90);
    texto(`O valor ajustado ${im.descontoOferta && r.contagem.fechadas < r.contagem.usadas ? `desconta ${n0(im.descontoOferta * 100)}% de negociação dos preços pedidos e ` : ''}corrige local e tamanho, para cada oferta ficar comparável ao imóvel.`, { depois: 8 });
    const lugar = (x) => `${limpo(x.endereco) || limpo(x.bairro) || 'Local não informado'}${x.temConstrucao && !construida ? '*' : ''}`;
    tabela([[0, 'l', 'Local', 0.36], [0.47, 'r', 'Área'], [0.64, 'r', 'Preço'], [0.82, 'r', 'Preço/m²'], [1, 'r', 'Ajustado/m²']],
      [...r.usadas].sort((p, q) => q.area - p.area).map((x) => [lugar(x), `${n0(x.area)} m²`, `${curto(x.preco)}${x.natureza === 'fechado' ? ' (F)' : ''}`, rs(x.m2Bruto), rs(x.m2Ajustado)]));
    cabe(30);
    const media = r.usadas.reduce((s, x) => s + x.m2Ajustado, 0) / r.usadas.length;
    caixa(LX, y, W, 22, BLUE); linha(LX + 6, y + 6, 'Média ajustada', { tam: 10.8, negrito: true, cor: WHITE }); linha(RX - 6, y + 5.5, rs(media), { tam: 11.5, negrito: true, cor: WHITE, lado: 'r' }); y += 29;
    if (im.ajusteImovel && r.m2.sugerido) texto(`Com ${pct(im.ajusteImovel)}${im.ajusteMotivo ? ` por ${limpo(im.ajusteMotivo)}` : ''}, são **${rs(r.m2.sugerido)} por m²**${construida ? '' : ' de terreno'}.`, { tam: 10.5, depois: 4 });
    const datas = r.usadas.map((x) => x.data).filter(Boolean).sort();
    const notas = [r.usadas.some((x) => x.temConstrucao) && !construida && '* Terreno com construção, já descontada.', r.contagem.fechadas > 0 && '(F) negócio fechado.',
      datas.length && `Ofertas de ${dia(datas[0])} a ${dia(datas[datas.length - 1])}. Fontes: ${lista([...new Set(r.usadas.map((x) => limpo(x.fonte)))].slice(0, 6))}.`,
      r.contagem.semRua > 0 && `Quando o anúncio não informa a rua, usamos ${im.pgvSemRua ? 'um valor definido pelo corretor' : 'o valor mediano do bairro na planta da Prefeitura'}.`].filter(Boolean);
    if (notas.length) texto(notas.join(' '), { tam: 9.3, cor: MUTED, depois: 14 });

    // ── Só na técnica: critérios, ajustes um a um, excluídas ─────────
    if (tecnica) {
      faixa('CRITÉRIOS USADOS'); topicos(criterios, 10.3, 4); y += 10;
      faixa('AJUSTES DE CADA AMOSTRA', 90);
      r.usadas.forEach((x, i) => {
        const cab = `**${i + 1}. ${lugar(x)}, ${n0(x.area)} m² por ${curto(x.preco)}** (${rs(x.m2Bruto)} por m², ${dia(x.data)}, ${limpo(x.fonte)})`;
        const passos = x.passos.map((p) => `${p.nome}: ${pct(p.pct)}, fica em ${rs(p.para)}. ${doEstudo(p.motivo)}`);
        cabe(alturaDe(cab, W, 10) + passos.reduce((s, p) => s + alturaDe(p, W - 14, 9.3), 0) + 14);
        y = para(LX, y, W, cab, { tam: 10 }) + 2;
        if (x.url) { linha(LX + 14, y, x.url, { tam: 7.6, cor: BLUE, max: W - 14 }); doc.link(LX + 14, y, W - 14, 9, x.url); y += 11; }
        passos.forEach((p) => { y = para(LX + 14, y, W - 14, p, { tam: 9.3, cor: MUTED }); });
        y += 8;
      });
      if (r.fora.length) {
        faixa('OFERTAS QUE FICARAM DE FORA');
        r.fora.forEach((x) => { const s = `**${lugar(x)}, ${n0(x.area)} m² por ${curto(x.preco)}:** ${doEstudo(x.motivo)}`; cabe(alturaDe(s, W, 9.6) + 4); y = para(LX, y, W, s, { tam: 9.6 }) + 4; });
        y += 8;
      }
    }

    faixa('O QUE PODE MUDAR O VALOR'); topicos(muda); y += 8;
    const limites = `Estudo válido até **${validade}**, enquanto o mercado e o imóvel não mudarem. É uma estimativa por amostragem, sem vistoria nem análise de matrícula. ${tecnica ? 'Os mínimos de amostras e os limites de ajuste seguem a NBR 14653-2, sem classificação de grau. ' : ''}Não é laudo de avaliação nem parecer técnico (PTAM) e não serve para fins judiciais, fiscais ou de financiamento.`;
    // A assinatura fica na mesma página que os limites a que ela se refere.
    cabe(33 + alturaDe(limites, W, 10.3) + 112);
    faixa('VALIDADE E LIMITES'); y = para(LX, y, W, limites, { tam: 10.3 }) + 76;
    if (opts.assinar === true) require('./relatorioPdf').desenharAssinatura(doc, LX + 115, y);
    doc.moveTo(LX, y).lineTo(LX + 230, y).lineWidth(0.7).strokeColor(INK).stroke();
    linha(LX, y + 5, CORRETOR, { tam: 10.5, negrito: true }); linha(LX, y + 19, `Corretor responsável · ${CRECI_F}`, { tam: 9.3, cor: MUTED });
    linha(RX, y + 5, 'Local e data:  ______________________', { tam: 9.8, cor: MUTED, lado: 'r' });

    // ── Cabeçalho e rodapé em todas ─────────────────────────────────
    const pag = doc.bufferedPageRange();
    for (let i = 0; i < pag.count; i++) {
      doc.switchToPage(pag.start + i);
      doc.rect(0, 0, PW, 64).fill(BLUE);
      try { doc.image(LOGO, LX, 21, { height: 22 }); } catch {}
      linha(RX, 20, 'Estudo de Valor de Mercado', { tam: 14, negrito: true, cor: WHITE, lado: 'r' });
      linha(RX, 38, tecnica ? 'Versão técnica' : 'Imóveis Corporativos · Anápolis-GO', { tam: 9, cor: SOFT, lado: 'r' });
      const fy = PH - 46;
      doc.moveTo(LX, fy).lineTo(RX, fy).lineWidth(0.5).strokeColor(LINE).stroke();
      linha(LX, fy + 6, `${RAZAO} · ${CRECI_J} · ${ENDERECO}`, { tam: 7.6, cor: MUTED });
      linha(LX, fy + 17, `${CONTATO} · gerado por Precifica Aí`, { tam: 7.6, cor: MUTED });
      linha(RX, fy + 6, `Página ${i + 1} de ${pag.count}`, { tam: 7.6, cor: MUTED, lado: 'r' });
      linha(RX, fy + 17, `Emitido em ${emissao}`, { tam: 7.6, cor: MUTED, lado: 'r' });
    }
    doc.end();
  });
}

module.exports = { gerarAmostragemPdf, conteudo };
