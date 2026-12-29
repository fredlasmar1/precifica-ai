const PDFDocument = require('pdfkit');
const path = require('path');
const { CRECI_J, RAZAO, ENDERECO, CONTATO } = require('./marca');

/**
 * O papel da Bens: peças de desenho para um PDF A4 que cresce sozinho.
 *
 * O texto é quebrado aqui, linha por linha, para saber a altura exata antes de
 * desenhar e nunca deixar o PDFKit abrir página sozinho. São as mesmas peças
 * de amostragemPdf.js, que continua com as dele para não mudar um papel já aprovado.
 */
const COR = { BLUE: '#013EF8', INK: '#0e1729', TEXTO: '#3a4762', MUTED: '#5a6a86', LABEL: '#6b7a96', LINE: '#d6e0f0', BAND: '#eef3ff', WHITE: '#FFFFFF', SOFT: '#cfe0ff', ZEBRA: '#f6f8fc' };
const LOGO = path.join(__dirname, '..', '..', 'public', 'bens-logo-white.png');
const PW = 595.28, PH = 841.89, LX = 44, RX = PW - 44, W = RX - LX, TOPO = 90, FIM = PH - 58;

// A Helvetica do PDF não tem emoji nem parte dos símbolos.
const limpo = (s) => String(s == null ? '' : s).replace(/[−–—]/g, '-').replace(/[“”]/g, '"').replace(/[‘’]/g, "'").replace(/[^\x20-\x7E\u00A0-\u00FF]/g, '').replace(/\s+/g, ' ').trim();

/**
 * @param o.titulo   nome no canto do cabeçalho
 * @param o.sub      linha de baixo do cabeçalho
 * @param o.nome     título do arquivo
 * @param o.faixa    aviso em todas as páginas (versão da equipe), ou null
 * @param desenhar   recebe as peças e desenha; o cabeçalho e o rodapé entram depois
 * @returns {Promise<Buffer>}
 */
function papel(o, desenhar) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', bufferPages: true, margins: { top: 0, bottom: 0, left: LX, right: 44 }, info: { Title: o.nome, Author: RAZAO } });
    const partes = [], topo = TOPO + (o.faixa ? 14 : 0);
    doc.on('data', (d) => partes.push(d)); doc.on('end', () => resolve(Buffer.concat(partes))); doc.on('error', reject);

    const p = { doc, y: topo, W, LX, RX, FIM, COR };
    const fonte = (negrito, tam) => doc.font(negrito ? 'Helvetica-Bold' : 'Helvetica').fontSize(tam);

    p.linha = (x, y, s, { tam = 11, negrito = false, cor = COR.INK, lado = 'l', max } = {}) => {
      fonte(negrito, tam); s = limpo(s);
      if (max) while (s.length > 4 && doc.widthOfString(s) > max) s = `${s.replace(/\.\.\.$/, '').slice(0, -1).trim()}...`;
      const larg = lado === 'l' ? 0 : doc.widthOfString(s);
      doc.fillColor(cor).text(s, lado === 'r' ? x - larg : lado === 'c' ? x - larg / 2 : x, y, { lineBreak: false });
    };
    function quebrar(s, larg, tam, todoNegrito) {
      const linhas = [[]];
      let usado = 0;
      String(s == null ? '' : s).split('**').forEach((trecho, i) => {
        const negrito = todoNegrito || i % 2 === 1;
        fonte(negrito, tam);
        const espaco = doc.widthOfString(' ');
        // Número não se separa do que o acompanha: "R$ 1.309" e "4.650 m²" ficam na mesma linha.
        limpo(trecho).replace(/R\$ (?=\d)/g, 'R$\u0001').replace(/(\d) (?=m²|mil\b|milh)/g, '$1\u0001').split(' ').filter(Boolean).map((x) => x.replace(/\u0001/g, ' ')).forEach((palavra, k) => {
          const w = doc.widthOfString(palavra), atual = linhas[linhas.length - 1], cola = k === 0 && atual.length && !/^\s/.test(trecho) && /^[.,;:)]/.test(palavra), antes = atual.length && !cola ? espaco : 0;
          if (usado + antes + w > larg && atual.length) { linhas.push([{ palavra, negrito, x: 0 }]); usado = w; } else { atual.push({ palavra, negrito, x: usado + antes }); usado += antes + w; }
        });
      });
      return linhas;
    }
    p.altura = (s, larg, tam, { passo = 1.38, negrito = false } = {}) => quebrar(s, larg, tam, negrito).length * tam * passo;
    /** Escreve um parágrafo e devolve onde ele termina. */
    p.para = (x, y, larg, s, { tam = 11, cor = COR.INK, passo = 1.38, negrito = false } = {}) => {
      const l = quebrar(s, larg, tam, negrito);
      l.forEach((palavras, i) => palavras.forEach((w) => fonte(w.negrito, tam).fillColor(cor).text(w.palavra, x + w.x, y + i * tam * passo, { lineBreak: false })));
      return y + l.length * tam * passo;
    };
    p.caixa = (x, y, w, h, cor, borda, raio = 0) => {
      const d = () => (raio ? doc.roundedRect(x, y, w, h, raio) : doc.rect(x, y, w, h));
      if (cor) d().fill(cor);
      if (borda) d().lineWidth(0.6).strokeColor(borda).stroke();
    };
    p.risco = (y, cor = COR.LINE) => doc.moveTo(LX, y).lineTo(RX, y).lineWidth(0.4).strokeColor(cor).stroke();
    p.nova = () => { doc.addPage(); p.y = topo; };
    p.cabe = (h) => { if (p.y + h > FIM) p.nova(); };
    p.secao = (s, depois = 50) => { p.cabe(30 + depois); p.y += 6; p.linha(LX, p.y, s, { tam: 15.5, negrito: true }); p.y += 24; };
    p.texto = (s, { tam = 11, depois = 8, ...e } = {}) => { p.cabe(p.altura(s, W, tam)); p.y = p.para(LX, p.y, W, s, { tam, ...e }) + depois; };
    /** Linhas com nome, explicação e um ou mais valores à direita. A de total sai maior. */
    const LARGURA = 92, altoLinha = (l, larg) => p.altura(l.nome, larg, 11.5, { negrito: true }) + (l.como ? p.altura(l.como, larg, 9.8) + 2 : 0) + 9;
    /** Quanto a tabela de valores vai ocupar, para ela não se partir quando cabe inteira na página seguinte. */
    p.alturaValores = (linhas, colunas) => linhas.reduce((t, l) => t + altoLinha(l, W - (colunas ? colunas.length : 1) * LARGURA - 8) + 3, colunas ? 24 : 4);
    p.valores = (linhas, { colunas = null } = {}) => {
      const largura = LARGURA, n = colunas ? colunas.length : 1, larg = W - n * largura - 8;
      const cab = () => { if (colunas) { colunas.forEach((c, i) => p.linha(RX - (n - 1 - i) * largura, p.y, c, { tam: 9.5, negrito: true, cor: COR.MUTED, lado: 'r' })); p.y += 15; p.risco(p.y); p.y += 5; } };
      const alto = (l) => altoLinha(l, larg);
      if (linhas.length) p.cabe((colunas ? 20 : 0) + alto(linhas[0])); cab();
      linhas.forEach((l) => {
        const alt = alto(l);
        if (p.y + alt > FIM) { p.nova(); cab(); }
        const y = p.y;
        let fim = p.para(LX, y, larg, l.nome, { tam: 11.5, negrito: true });
        if (l.como) fim = p.para(LX, fim + 2, larg, l.como, { tam: 9.8, cor: COR.MUTED });
        l.valores.forEach((v, i) => p.linha(RX - (n - 1 - i) * largura, y - (l.total ? 2 : 0), v, { tam: l.total ? 15 : 12, negrito: !!l.total, cor: l.total ? COR.BLUE : COR.INK, lado: 'r' }));
        p.y = y + alt; p.risco(p.y - 4); p.y += 3;
      });
      p.y += 4;
    };
    p.quadradinhos = (itens) => { itens.forEach((s) => { const h = p.altura(s, W - 20, 11) + 6; p.cabe(h); p.caixa(LX, p.y + 1.5, 9.5, 9.5, null, COR.BLUE, 2); p.para(LX + 20, p.y, W - 20, s, { tam: 11 }); p.y += h; }); p.y += 4; };
    /** Sinal de cada conta: certo, errado ou atenção. */
    p.sinal = (x, y, tom) => {
      doc.circle(x + 8, y + 8, 8).fill({ sim: '#0a7a43', nao: '#c22f2f' }[tom] || '#7a859b');
      const risco = (...pts) => { doc.moveTo(x + pts[0], y + pts[1]); for (let i = 2; i < pts.length; i += 2) doc.lineTo(x + pts[i], y + pts[i + 1]); doc.lineWidth(1.7).strokeColor(COR.WHITE).stroke(); };
      if (tom === 'sim') risco(4.4, 8.4, 7, 11, 11.8, 5.4); else if (tom === 'nao') { risco(5.2, 5.2, 10.8, 10.8); risco(10.8, 5.2, 5.2, 10.8); } else { risco(8, 4, 8, 9); risco(8, 11, 8, 12.4); }
    };
    // colunas: [fração da largura, lado, título, largura máxima]
    p.tabela = (cols, linhas, { tam = 9.7, links = [] } = {}) => {
      const alt = tam + 7, cab = () => { p.caixa(LX, p.y, W, 19, COR.BAND); cols.forEach(([f, lado, tit]) => p.linha(LX + 6 + (W - 12) * f, p.y + 5, tit, { tam: 9, negrito: true, cor: COR.MUTED, lado })); p.y += 19; };
      p.cabe(19 + alt * 2); cab();
      linhas.forEach((l, i) => {
        if (p.y + alt > FIM) { p.nova(); cab(); }
        if (i % 2) p.caixa(LX, p.y, W, alt, COR.ZEBRA);
        cols.forEach(([f, lado, , larg], k) => p.linha(LX + 6 + (W - 12) * f, p.y + 4, l[k], { tam, lado, max: larg && (W - 12) * larg }));
        if (links[i]) doc.link(LX, p.y, W, alt, links[i]);
        p.y += alt;
      });
      p.y += 8;
    };

    try { desenhar(p); } catch (e) { reject(e); return; }

    const pag = doc.bufferedPageRange();
    for (let i = 0; i < pag.count; i++) {
      doc.switchToPage(pag.start + i);
      doc.rect(0, 0, PW, 64).fill(COR.BLUE);
      try { doc.image(LOGO, LX, 21, { height: 22 }); } catch {}
      p.linha(RX, 20, o.titulo, { tam: 14, negrito: true, cor: COR.WHITE, lado: 'r' });
      p.linha(RX, 38, o.sub, { tam: 9, cor: COR.SOFT, lado: 'r' });
      if (o.faixa) { doc.rect(0, 64, PW, 20).fill('#ffd566'); p.linha(LX, 70, o.faixa, { tam: 9.5, negrito: true, cor: '#2f2000' }); }
      const fy = PH - 46;
      p.risco(fy);
      p.linha(LX, fy + 6, `${RAZAO} · ${CRECI_J} · ${ENDERECO}`, { tam: 7.6, cor: COR.MUTED });
      p.linha(LX, fy + 17, `${CONTATO} · feito com o Precifica Aí`, { tam: 7.6, cor: COR.MUTED });
      p.linha(RX, fy + 6, `Página ${i + 1} de ${pag.count}`, { tam: 7.6, cor: COR.MUTED, lado: 'r' });
      p.linha(RX, fy + 17, o.data, { tam: 7.6, cor: COR.MUTED, lado: 'r' });
    }
    doc.end();
  });
}

module.exports = { papel, limpo, COR };
