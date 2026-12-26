const PDFDocument = require('pdfkit');
const path = require('path');
const { CORRETOR, CRECI_F, CRECI_J, RAZAO, ENDERECO, CONTATO } = require('./marca');
const { PADRAO, CUSTO_NOVO, milhoes } = require('./amostragem');

/**
 * PDF da Amostragem, no visual da Bens. Duas versões do mesmo estudo:
 *   cliente  — o valor, por que ele, a conta passo a passo e as ofertas comparadas
 *   tecnica  — o mesmo, mais os critérios, os ajustes de cada amostra e as excluídas
 *
 * Um valor e uma faixa só, iguais em todas as páginas. Todo número vem do cálculo
 * refeito no servidor; nenhuma frase é escrita à mão para um imóvel. A assinatura
 * digitalizada só entra quando pedida (opts.assinar).
 */

const BLUE = '#013EF8', INK = '#0e1729', MUTED = '#5a6a86', LABEL = '#6b7a96';
const LINE = '#d6e0f0', BAND = '#eef3ff', WHITE = '#FFFFFF', SOFT = '#cfe0ff', ZEBRA = '#f6f8fc';
const LOGO = path.join(__dirname, '..', '..', 'public', 'bens-logo-white.png');
const PW = 595.28, PH = 841.89, LX = 44, RX = PW - 44, W = RX - LX, TOPO = 90, FIM = PH - 58;
const VALIDADE_DIAS = 90;

const n0 = (v) => Math.round(Number(v) || 0).toLocaleString('pt-BR');
const dec = (v, casas = 1) => Number(v).toLocaleString('pt-BR', { minimumFractionDigits: casas, maximumFractionDigits: casas });
const rs = (v) => `R$ ${n0(v)}`;
const curto = (v) => (v >= 999500 ? `R$ ${dec(v / 1e6, 2)} mi` : `R$ ${n0(v / 1000)} mil`);
const mi = (v) => (v >= 999500 ? `R$ ${dec(v / 1e6)} mi` : `R$ ${n0(v / 1000)} mil`);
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
  .split(/(?<=\.) /).filter((f) => !/^(Procure|Descubra|Corrija|Confirme|Compare|Inclua|Informe)\b/.test(f)).join(' ');

const NA_FAIXA = { custo: 'terreno mais custo das construções', renda: 'o que o aluguel sustenta' };

/** Textos do estudo, tirados só do resultado. Separado do desenho para dar para testar. */
function conteudo(r) {
  const im = r.imovel, tudo = !!(r.conjunto && r.conjunto.valor), v = r.valor, t = r.terreno;
  const construida = im.base === 'construida';
  const contas = tudo ? [...r.conjunto.contas].sort((a, b) => b.valor - a.valor) : [];
  const renda = im.renda, c = im.construcoes, areaPredio = c.lojas + c.galpoes;
  const obra = tudo ? r.conjunto.construcoes : null;
  const { fechadas, usadas } = r.contagem, entram = r.comparacoes.filter((x) => x.entra);
  // Dos valores já arredondados, para a soma fechar no papel.
  const somam = tudo && t && t.sugerido ? decimo(v.sugerido) - decimo(t.sugerido) : 0;

  // ── Por que esse valor ──
  const resumo = [], frentes = im.frentes.map((f) => limpo(f.rua));
  const ondeFica = frentes.length > 1 ? ` São ${frentes.length} frentes: ${lista(frentes)}.` : '';
  if (tudo && t && t.sugerido && t.sugerido / v.sugerido >= 0.6 && t.sugerido < v.sugerido) resumo.push(`**O terreno é a maior parte.**${ondeFica || ` Ele responde por ${milhoes(t.sugerido)} do valor.`}`);
  else if (ondeFica) resumo.push(`**O lugar pesa no preço.**${ondeFica}`);
  const perto = !construida && [...r.usadas].filter((x) => x.parecida).sort((a, b) => Math.abs(a.area - im.area) - Math.abs(b.area - im.area))[0];
  if (perto && im.area >= 2000 && r.m2.sugerido) resumo.push(`**Área grande vale menos por m².** A de tamanho mais próximo, com ${n0(perto.area)} m², ${perto.natureza === 'fechado' ? 'foi vendida' : 'está anunciada'} por ${milhoes(perto.preco)}, ou ${rs(perto.m2Bruto)} por m². O terreno deste imóvel ficou em ${rs(r.m2.sugerido)}.`);
  if (somam > 0) resumo.push(obra.novo && somam < obra.novo / 2 ? `**As construções somam ${milhoes(somam)}.** Refazer custaria ${milhoes(obra.novo)}, mas pela idade e pelo aluguel o comprador paga só uma parte.` : `**As construções somam ${milhoes(somam)}** ao valor do terreno.`);
  if (tudo && r.conjunto.aviso) resumo.push(`**O aluguel segura o valor.** ${doEstudo(r.conjunto.aviso)}`);
  if (resumo.length < 3) resumo.push(`**Comparamos ${plural(usadas, 'oferta', 'ofertas')}**, ${r.contagem.parecidas} de porte parecido${fechadas ? ` e ${fechadas} de negócio fechado` : ''}.${entram.length === 2 ? ` As do bairro indicam ${milhoes(entram[0].valor)}, e as de porte parecido na cidade, ${milhoes(entram[1].valor)}.` : ''}`);

  // ── O que ainda não é certeza ──
  const duvidas = [];
  if (tudo && renda.aluguel && renda.estimado) duvidas.push(`o aluguel (R$ ${n0(renda.aluguel)} por mês)`);
  if (tudo && !c.valor && areaPredio) duvidas.push(`a área construída (${n0(areaPredio)} m²)`);
  const ressalvas = [fechadas === usadas ? 'Usa negócios fechados.' : fechadas ? 'Usa negócios fechados e preços pedidos em anúncios.' : 'Usa preços pedidos em anúncios, não preços de venda fechada.'];
  if (duvidas.length) ressalvas.push(`${limpo(lista(duvidas)).replace(/^./, (x) => x.toUpperCase())} ainda ${duvidas.length > 1 ? 'não foram confirmados' : 'precisa de confirmação'}.`);
  if (!construida && r.contagem.parecidas < 2) ressalvas.push(r.contagem.parecidas ? 'Só uma oferta tem porte parecido com o do imóvel.' : 'Nenhuma oferta tem porte parecido com o do imóvel.');
  if (!construida && entram.length < 2) ressalvas.push('O terreno saiu de uma comparação só.');
  if (tudo && duvidas.length) ressalvas.push('O fim do estudo mostra quanto cada um muda o valor.');

  // ── A conta, passo a passo ──
  const passos = [], conta = (x) => ({ nome: `${x.papel === 'teto' ? 'Teto' : 'Piso'}: ${x.nome.charAt(0).toLowerCase()}${x.nome.slice(1)}`, valor: x.valor, como: doEstudo(x.como) });
  const porBairro = entram.find((x) => x.id === 'bairro'), porPorte = entram.find((x) => x.id === 'porte');
  const ajuste = im.ajusteImovel ? ` Inclui ${pct(im.ajusteImovel)}${im.ajusteMotivo ? ` por ${limpo(im.ajusteMotivo)}` : ''}.` : '';
  if (tudo) {
    passos.push({ nome: 'Terreno', valor: t.sugerido, como: (entram.length === 2 ? `Média de duas comparações: as ofertas do bairro indicam ${milhoes(porBairro.valor)}, e as áreas de porte parecido na cidade, ${milhoes(porPorte.valor)}.`
      : porPorte ? 'Valor do meio das áreas de porte parecido na cidade.' : 'Média das ofertas do bairro, ajustadas a este terreno.') + ajuste });
    contas.forEach((x) => {
      const p = conta(x);
      if (x.id === 'renda' && x.valor < t.sugerido) p.como += ' Dá menos que o terreno, porque hoje as construções rendem pouco.';
      passos.push(p);
    });
    passos.push({ nome: 'Valor estimado', valor: v.sugerido, fim: true, como: `É o meio entre o teto e o piso.${somam > 0 ? ` Tirando o terreno, sobram ${milhoes(somam)} para as construções.` : ''}` });
  } else if (v.sugerido && entram.length === 2) {
    const nota = { bairro: 'Média das ofertas do bairro, ajustadas pelo tamanho e pela rua.', porte: 'Áreas de metade a duas vezes este tamanho. É o valor do meio, para um anúncio fora da curva não puxar a conta.' };
    entram.forEach((x) => passos.push({ nome: x.id === 'porte' ? 'Áreas de porte parecido na cidade' : 'Ofertas do bairro', valor: x.valor, como: nota[x.id] }));
    passos.push({ nome: 'Valor estimado', valor: v.sugerido, fim: true, como: 'É a média das duas comparações.' + ajuste });
  }

  // ── O que muda o valor (as duas contas entram pela metade) ──
  const muda = [], redondo = (x) => milhoes(Math.round(x / 1e4) * 1e4);
  if (tudo && renda.aluguel) muda.push(`**Aluguel de hoje:** cada R$ 10 mil a mais por mês somam ${redondo((10000 * (renda.estimado ? 1 - PADRAO.negociacao / 100 : 1) * (1 - renda.vacancia / 100) * 12) / (renda.taxa / 100) / 2)} ao valor.`);
  if (tudo && !c.valor && areaPredio) muda.push(`**Área construída:** cada 1.000 m² a mais somam ${redondo(((obra.novo / areaPredio) * 1000 * (c.resta / 100)) / 2)}.`);
  muda.push('**Matrículas:** se houver mais de uma, o valor vale para a venda do conjunto.');
  if (!tudo) muda.push('**Uso do solo:** a certidão da Prefeitura confirma quanto se pode construir.');

  const criterios = [];
  if (!construida && im.pgv.valor) criterios.push(im.pgv.porRua ? `**Valor da rua:** ${rs(im.pgv.valor)} por m² na planta da Prefeitura${im.frentes.filter((f) => f.pgv).length > 1 ? ', média das frentes pela medida de cada uma' : ''}.` : `**Valor do bairro:** ${rs(im.pgv.valor)} por m² na planta da Prefeitura.`);
  criterios.push(`**Preço pedido:** ${pct(-im.descontoOferta * 100)} até fechar. ${limpo(im.descontoMotivo)}`);
  criterios.push('**Tamanho:** área da amostra dividida pela do imóvel, elevada a 1/4 se a diferença for de até 30%, ou a 1/8 se for maior.');
  if (!construida) criterios.push('**Terreno:** média de duas comparações. No bairro, a média das ofertas, ajustadas pela rua. Na cidade, o valor do meio das áreas de metade a duas vezes o tamanho, sem ajuste de local, em bairros de 40% a 250% do valor da planta.');
  if (im.ajusteImovel) criterios.push(`**Ajuste do imóvel:** ${pct(im.ajusteImovel)}${im.ajusteMotivo ? ` por ${limpo(im.ajusteMotivo)}` : ''}.`);
  if (tudo && !c.valor && areaPredio) criterios.push(`**Construções:** ${lista([c.lojas && `${n0(c.lojas)} m² de lojas e andares a ${rs(CUSTO_NOVO.lojas)}`, c.galpoes && `${n0(c.galpoes)} m² de galpão a ${rs(CUSTO_NOVO.galpoes)}`].filter(Boolean))} por m² (CUB de Goiás, setembro de 2026), valendo ${n0(c.resta)}% do custo novo.`);
  if (tudo && renda.aluguel) criterios.push(`**Aluguel:** ${n0(renda.vacancia)}% do tempo vago e renda de ${String(renda.taxa).replace('.', ',')}% ao ano${renda.estimado ? `, com ${PADRAO.negociacao}% de negociação por ser estimado` : ''}.`);
  criterios.push(`**Faixa:** ${tudo ? 'do piso ao teto.' : construida ? 'intervalo de 80% de confiança da média.' : 'ao menos 15% para cada lado.'} Espalhamento das amostras, com 80% de confiança: ${lista(entram.map((x) => `${x.amplitudePct}% (${x.id === 'porte' ? 'porte parecido' : construida ? 'ofertas' : 'bairro'})`))}.`);
  if (tudo && r.conjunto.conferencia) criterios.push(`**Para conferir:** ${r.conjunto.conferencia.nome.toLowerCase()} dariam ${milhoes(r.conjunto.conferencia.valor)}. ${limpo(r.conjunto.conferencia.como)}`);
  criterios.push(`**Confiança:** ${r.confianca === 'media' ? 'média' : r.confianca}.${r.falta.length ? ` ${r.falta.map(doEstudo).filter(Boolean).join(' ')}` : ''}`);

  return { im, tudo, v, t, construida, contas, somam, entram, resumo, ressalvas, passos, muda, criterios };
}

function gerarAmostragemPdf(r, opts = {}) {
  if (!r || !r.valor) return Promise.reject(new Error('Sem amostras suficientes não há valor para pôr no PDF.'));
  const tecnica = opts.versao === 'tecnica';
  const hoje = opts.hoje || new Date();
  const emissao = dataBR(hoje), validade = dataBR(new Date(hoje.getTime() + VALIDADE_DIAS * 864e5));
  const { im, tudo, v, t, construida, contas, somam, entram, resumo, ressalvas, passos, muda, criterios } = conteudo(r);
  const onde = limpo([im.frentes.length > 1 ? `${im.frentes[0].rua} com ${im.frentes[1].rua}` : im.frentes.length ? im.frentes[0].rua : im.endereco, im.bairro, im.cidade].filter(Boolean).join(', '));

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
        // Número não se separa do que o acompanha: "R$ 1.309" e "4.650 m²" ficam na mesma linha.
        limpo(trecho).replace(/R\$ (?=\d)/g, 'R$\u0001').replace(/(\d) (?=m²|mil\b|milh)/g, '$1\u0001').split(' ').filter(Boolean).map((p) => p.replace(/\u0001/g, ' ')).forEach((palavra, k) => {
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
    /** Um passo da conta: número, nome, explicação e o valor à direita. */
    function cartao(i, { nome, valor, como, fim }) {
      const larg = W - 172, alt = Math.max(66, 30 + alturaDe(como, larg, 10.6) + 12);
      cabe(alt);
      caixa(LX, y, W, alt, fim ? BLUE : BAND, null, 8);
      doc.circle(LX + 23, y + alt / 2, 12).fill(fim ? WHITE : BLUE);
      linha(LX + 23, y + alt / 2 - 6, String(i), { tam: 13, negrito: true, cor: fim ? BLUE : WHITE, lado: 'c' });
      linha(LX + 46, y + 11, nome, { tam: 12.5, negrito: true, cor: fim ? WHITE : INK });
      para(LX + 46, y + 29, larg, como, { tam: 10.6, cor: fim ? '#dfe8ff' : '#44536e' });
      linha(RX - 14, y + alt / 2 - 9, mi(valor), { tam: 19, negrito: true, cor: fim ? WHITE : BLUE, lado: 'r' });
      y += alt + 8;
    }
    const celula = (x, topo, w, rotulo, valor) => {
      caixa(x, topo, w, 36, null, LINE);
      linha(x + 8, topo + 6, rotulo, { tam: 8.5, cor: LABEL });
      if (valor) linha(x + 8, topo + 18, valor, { tam: 11, negrito: true, max: w - 16 });
    };
    // colunas: [fração da largura, lado, título]
    function tabela(cols, linhas, tam = 10) {
      const alt = tam + 6, cab = () => {
        caixa(LX, y, W, 19, BAND);
        cols.forEach(([f, lado, tit]) => linha(LX + 6 + (W - 12) * f, y + 5, tit, { tam: 9, negrito: true, cor: tit === cols[0][2] ? BLUE : MUTED, lado }));
        y += 19;
      };
      cabe(19 + alt * 2); cab();
      linhas.forEach((l, i) => {
        if (y + alt > FIM) { doc.addPage(); y = TOPO; cab(); }
        if (i % 2) caixa(LX, y, W, alt, ZEBRA);
        cols.forEach(([f, lado, , larg], k) => linha(LX + 6 + (W - 12) * f, y + 3.5, l[k], { tam, negrito: k === cols.length - 1, lado, max: larg && (W - 12) * larg }));
        doc.moveTo(LX, y + alt).lineTo(RX, y + alt).lineWidth(0.3).strokeColor(LINE).stroke();
        y += alt;
      });
    }

    // ── Página 1: o valor ───────────────────────────────────────────
    linha(LX, y, construida || tudo ? 'Quanto vale o imóvel' : 'Quanto vale o terreno', { tam: 23, negrito: true }); y += 30;
    linha(LX, y, onde, { tam: 12.5, cor: BLUE, max: W }); y += 26;
    celula(LX, y, W * 0.54, 'Cliente', opts.cliente);
    celula(LX + W * 0.54, y, W * 0.23, construida ? 'Área construída' : 'Terreno', `${Number(im.area).toLocaleString('pt-BR', { maximumFractionDigits: 2 })} m²`);
    celula(LX + W * 0.77, y, W * 0.23, 'Data do estudo', emissao); y += 52;

    caixa(LX, y, W, 160, BLUE, null, 10);
    linha(LX + 20, y + 18, `${v.sugerido ? 'VALOR DE MERCADO ESTIMADO' : 'FAIXA DE VALOR ESTIMADA'}, ${tudo ? 'TERRENO E CONSTRUÇÕES' : construida ? 'ÁREA CONSTRUÍDA' : 'SÓ O TERRENO'}`, { tam: 10, negrito: true, cor: SOFT });
    linha(LX + 20, y + (v.sugerido ? 38 : 44), v.sugerido ? milhoes(v.sugerido) : `${mi(v.minimo)} a ${mi(v.maximo)}`, { tam: v.sugerido ? 42 : 30, negrito: true, cor: WHITE });
    const bx = LX + 20, bw = W - 40, by = y + 98;
    doc.roundedRect(bx, by, bw, 8, 4).fill('#4b76fb');
    if (v.sugerido && v.maximo > v.minimo) doc.circle(bx + (bw * (v.sugerido - v.minimo)) / (v.maximo - v.minimo), by + 4, 7).fill(WHITE);
    const [emBaixo, emCima] = tudo ? [contas[contas.length - 1], contas[0]].map((x) => NA_FAIXA[x.id]) : ['mínimo', 'máximo'];
    linha(bx, by + 18, milhoes(v.minimo), { tam: 13, negrito: true, cor: WHITE }); linha(bx, by + 35, emBaixo, { tam: 10.3, cor: SOFT });
    linha(bx + bw, by + 18, milhoes(v.maximo), { tam: 13, negrito: true, cor: WHITE, lado: 'r' }); linha(bx + bw, by + 35, emCima, { tam: 10.3, cor: SOFT, lado: 'r' });
    y += 176;

    // As partes do valor. Só aparecem quando fecham com o número de cima.
    const partesDoValor = somam > 0 ? [['Terreno', mi(t.sugerido), `${rs(r.m2.sugerido)} por m²`], ['+', 'Construções', mi(somam), 'o que o mercado paga'], ['=', 'Valor estimado', mi(v.sugerido), 'tudo junto']]
      : !tudo && v.sugerido && entram.length === 2 && !im.ajusteImovel ? [['Pelo bairro', mi(entram[0].valor), plural(entram[0].n, 'oferta', 'ofertas')], ['e', 'Pelo porte', mi(entram[1].valor), plural(entram[1].n, 'oferta', 'ofertas')], ['=', 'Valor estimado', mi(v.sugerido), 'a média das duas']] : [];
    if (partesDoValor.length) {
      const sp = 26, cw = (W - 2 * sp) / 3;
      partesDoValor.forEach((p, i) => {
        const x = LX + i * (cw + sp), fim = i === 2, [q, val, d] = p.slice(-3);
        caixa(x, y, cw, 74, fim ? BLUE : BAND, null, 8);
        linha(x + cw / 2, y + 11, q, { tam: 11, cor: fim ? SOFT : MUTED, lado: 'c' }); linha(x + cw / 2, y + 29, val, { tam: 20, negrito: true, cor: fim ? WHITE : BLUE, lado: 'c' }); linha(x + cw / 2, y + 54, d, { tam: 10, cor: fim ? SOFT : MUTED, lado: 'c' });
        if (i) linha(x - sp / 2, y + 29, p[0], { tam: 20, negrito: true, lado: 'c' });
      });
      y += 94;
    }
    faixa('POR QUE ESSE VALOR');
    topicos(resumo, 12.3, 10);
    y += 6;
    const aviso = `**É uma estimativa.** ${ressalvas.join(' ')}`, ha = alturaDe(aviso, W - 28, 11.6) + 18;
    cabe(ha);
    caixa(LX, y, W, ha, '#fff8e6', '#f0d9a0', 6); para(LX + 14, y + 9, W - 28, aviso, { tam: 11.6 }); y += ha;

    // ── Página 2: o imóvel e a conta ────────────────────────────────
    const predios = tudo && !im.construcoes.valor ? [im.construcoes.lojas && `${n0(im.construcoes.lojas)} m² de lojas e andares`, im.construcoes.galpoes && `${n0(im.construcoes.galpoes)} m² de galpões`].filter(Boolean) : [];
    if (im.frentes.length || im.descricao || predios.length || passos.length) { doc.addPage(); y = TOPO + 6; }
    if (im.frentes.length || im.descricao || predios.length) {
      faixa('O IMÓVEL');
      if (im.descricao) texto(im.descricao, { tam: 11.5, depois: 10 });
      if (predios.length) texto(`**Construções informadas:** ${lista(predios)}.`, { tam: 11.5, depois: 10 });
      if (im.frentes.length) {
        tabela([[0, 'l', im.frentes.length > 1 ? 'Frentes' : 'Frente', 0.5], [0.58, 'r', 'Medida'], [1, 'r', 'Valor do m² na planta da Prefeitura']],
          im.frentes.map((f) => [f.rua, f.medida ? `${dec(f.medida, f.medida % 1 ? 1 : 0)} m` : 'não informada', f.pgv ? rs(f.pgv) : 'não localizado']));
      }
      y += 18;
    }
    if (passos.length) {
      faixa('A CONTA, PASSO A PASSO', 90);
      passos.forEach((p, i) => cartao(i + 1, p));
    }

    // ── As ofertas: página nova, a não ser que a atual ainda esteja quase vazia ──
    if (y > PH * 0.34 || !passos.length && doc.bufferedPageRange().count === 1) { doc.addPage(); y = TOPO + 6; } else y += 10;
    faixa('OFERTAS COMPARADAS', 90);
    const lugar = (x) => `${limpo(x.endereco) || (x.lista === 'porte' ? '' : 'Rua não informada') || limpo(x.bairro) || 'Local não informado'}${x.temConstrucao && !construida ? '*' : ''}`;
    const onde2 = (x, porte) => lugar({ ...x, lista: porte ? 'porte' : 'bairro', endereco: porte ? [limpo(x.bairro), limpo(x.endereco)].filter(Boolean).join(', ') : x.outroEndereco ? `${x.endereco} e ${x.outroEndereco}` : construida ? x.endereco || x.bairro : x.endereco });
    entram.forEach((g) => {
      tabela([[0, 'l', g.id === 'porte' ? 'Áreas de porte parecido na cidade' : construida ? 'Imóveis comparados' : `No bairro ${im.bairro.replace(/^bairro\s+/i, '')}`, 0.4], [0.5, 'r', 'Área'], [0.68, 'r', 'Preço'], [0.83, 'r', 'Por m²'], [1, 'r', 'Comparável']],
        [...g.amostras].sort((p, q) => q.area - p.area).map((x) => [onde2(x, g.id === 'porte'), `${n0(x.area)} m²`, `${curto(x.preco)}${x.natureza === 'fechado' ? ' (F)' : ''}`, rs(x.m2Bruto), rs(x.m2Ajustado)]), 9.7);
      cabe(26);
      caixa(LX, y, W, 19, BLUE); linha(LX + 6, y + 5, `${g.medida}: ${milhoes(g.valor)} para ${n0(im.area)} m²`, { tam: 10, negrito: true, cor: WHITE }); linha(RX - 6, y + 4.5, rs(g.m2), { tam: 10.6, negrito: true, cor: WHITE, lado: 'r' });
      y += 27;
    });
    const datas = r.usadas.map((x) => x.data).filter(Boolean).sort(), duas = entram.length === 2;
    const emAmbas = duas ? entram[0].amostras.filter((x) => entram[1].amostras.some((z) => z.id === x.id)).length : 0;
    const notas = [`**Comparável:** preço por m²${im.descontoOferta && r.contagem.fechadas < r.contagem.usadas ? ` com ${n0(im.descontoOferta * 100)}% de desconto de negociação e` : ' com'} ajuste de tamanho.${!construida && im.pgv.porRua && entram[0].id === 'bairro' ? ' No bairro, também ajusta a rua pela planta de valores da Prefeitura.' : ''}`,
      r.usadas.some((x) => x.temConstrucao) && !construida && '* Já descontada a construção.', r.contagem.fechadas > 0 && '(F) negócio fechado, os demais são preços pedidos.',
      emAmbas > 0 && `${emAmbas === 1 ? 'Uma área entra' : `${emAmbas} áreas entram`} nas duas listas.`,
      datas.length && `Ofertas de ${dia(datas[0])}${datas[0] === datas[datas.length - 1] ? '' : ` a ${dia(datas[datas.length - 1])}`}.`, `Fontes: ${lista([...new Set(r.usadas.map((x) => limpo(x.fonte)))].slice(0, 6))}.`].filter(Boolean);
    texto(notas.join(' '), { tam: 9.5, cor: '#44536e', depois: 14 });

    // ── Só na técnica: critérios, ajustes um a um, excluídas ─────────
    if (tecnica) {
      faixa('CRITÉRIOS USADOS'); topicos(criterios, 10.3, 4); y += 10;
      faixa('AJUSTES DE CADA AMOSTRA', 90);
      entram.forEach((g) => { cabe(60); texto(`**${g.nome}**`, { tam: 11, cor: BLUE, depois: 5 }); g.amostras.forEach((x, i) => {
        const cab = `**${i + 1}. ${onde2(x, g.id === 'porte')}, ${n0(x.area)} m² por ${curto(x.preco)}** (${rs(x.m2Bruto)} por m², ${dia(x.data)}, ${limpo(x.fonte)})`;
        const passos = x.passos.map((p) => `${p.nome}: ${pct(p.pct)}, fica em ${rs(p.para)}. ${doEstudo(p.motivo)}`);
        cabe(alturaDe(cab, W, 10) + passos.reduce((s, p) => s + alturaDe(p, W - 14, 9.3), 0) + 14);
        y = para(LX, y, W, cab, { tam: 10 }) + 2;
        if (x.url) { linha(LX + 14, y, x.url, { tam: 7.6, cor: BLUE, max: W - 14 }); doc.link(LX + 14, y, W - 14, 9, x.url); y += 11; }
        passos.forEach((p) => { y = para(LX + 14, y, W - 14, p, { tam: 9.3, cor: MUTED }); });
        y += 8;
      }); });
      if (r.fora.length) {
        faixa('OFERTAS QUE FICARAM DE FORA');
        r.fora.forEach((x) => { const s = `**${lugar(x)}, ${n0(x.area)} m² por ${curto(x.preco)}:** ${doEstudo(x.motivo)}`; cabe(alturaDe(s, W, 9.6) + 4); y = para(LX, y, W, s, { tam: 9.6 }) + 4; });
        y += 8;
      }
    }

    faixa('O QUE MUDA O VALOR'); topicos(muda, 11.3, 4); y += 8;
    const limites = `**Validade e limites:** estudo válido até ${validade}. É uma estimativa por amostragem, sem vistoria nem análise de matrícula. ${tecnica ? 'Os mínimos de amostras e os limites de ajuste seguem a NBR 14653-2, sem classificação de grau. ' : ''}Não é laudo de avaliação nem parecer técnico (PTAM) e não serve para fins judiciais, fiscais ou de financiamento.`;
    // A assinatura fica na mesma página que os limites a que ela se refere.
    cabe(alturaDe(limites, W, 10.2) + 100);
    y = para(LX, y, W, limites, { tam: 10.2 }) + 66;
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
