const PDFDocument = require('pdfkit');
const path = require('path');
const { CORRETOR, CRECI_F, CRECI_J, RAZAO, ENDERECO, CONTATO, PESQUISA } = require('./marca');
const { CUSTO, NOME, ALVOS, porM2, milhoes, normBairro } = require('./amostragem');

/**
 * PDF da Amostragem, no visual da Bens. Duas versões da mesma pesquisa:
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
const rsM2 = (v) => `R$ ${porM2(Number(v) || 0)}`;
const pct = (v) => `${v > 0 ? '+' : ''}${String(Math.round(v * 10) / 10).replace('.', ',')}%`;
const lista = (v) => (v.length < 2 ? v.join('') : `${v.slice(0, -1).join(', ')} e ${v[v.length - 1]}`);
const plural = (n, um, varios) => `${n} ${n === 1 ? um : varios}`;
const dia = (d) => { const p = String(d || '').slice(0, 10).split('-'); return p.length === 3 ? `${p[2]}/${p[1]}/${p[0]}` : 'sem data'; };
const dataBR = (d) => d.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
// A Helvetica do PDF não tem emoji nem parte dos símbolos.
const limpo = (s) => String(s == null ? '' : s).replace(/[−–—]/g, '-').replace(/[“”]/g, '"').replace(/[‘’]/g, "'").replace(/[^\x20-\x7E\u00A0-\u00FF]/g, '').replace(/\s+/g, ' ').trim();

// Os motivos foram escritos para a tela, falando com o corretor. No papel falam da pesquisa.
const doEstudo = (s) => limpo(s).replace(/\bUsei\b/g, 'Usamos').replace(/\b(o|do) seu imóvel/g, (_, p) => (p === 'o' ? 'este imóvel' : 'deste imóvel'))
  .split(/(?<=\.) /).filter((f) => !/^(Procure|Descubra|Corrija|Confirme|Confira|Compare|Separe|Inclua|Informe)\b/.test(f)).join(' ');

/** Textos da pesquisa, tirados só do resultado. Separado do desenho para dar para testar. */
function conteudo(r) {
  const im = r.imovel, k = r.construido, v = r.valor, t = r.terreno, obra = r.obra, aluga = r.finalidade === 'aluguel';
  const entram = r.comparacoes.filter((x) => x.entra);
  const frentes = im.frentes.map((f) => limpo(f.rua)).filter(Boolean);
  const nomes = k ? [...new Set(k.partes.map((p) => p.nome))] : [];
  const ondeFica = frentes.length > 1 && `São ${frentes.length} frentes: ${lista(frentes)}.`;
  // Só o que entrou em cada conta que decidiu o valor.
  const decide = k && !k.terrenoManda ? k.amostras : entram.flatMap((x) => x.amostras);

  // ── Por que esse valor ──
  const resumo = [], morar = k && !k.terrenoManda && k.alvo ? ALVOS[k.alvo] : null;
  if (morar) {
    resumo.push(`**Comparamos ${plural(k.n, morar.um, morar.varios)} ${aluga ? 'para alugar' : 'à venda'}.** São de tamanho parecido, ${k.alargou ? (k.residencial ? 'no bairro e nos vizinhos' : 'no bairro e em outros da cidade') : 'no mesmo bairro'}.`);
    if (k.prontos && !k.residencial) resumo.push(`**O ponto pesa.** Ofertas parecidas pedem de ${rsM2(k.espalha.baixo)} a ${rsM2(k.espalha.alto)} por m², por mês.`);
    else if (k.prontos && k.lugar.n) resumo.push(`**O prédio pesa.** O valor vem de ${k.lugar.n} ofertas do mesmo prédio ou da mesma rua, de ${rsM2(k.espalha.baixo)} a ${rsM2(k.espalha.alto)} por m²${aluga ? ', por mês' : ''}.`);
    else if (k.prontos) resumo.push(`**O acabamento pesa.** Consideramos acabamento ${{ simples: 'simples ou antigo', medio: 'médio', alto: 'novo ou de alto padrão' }[k.acabamento]}. Ofertas parecidas pedem de ${rsM2(k.espalha.baixo)} a ${rsM2(k.espalha.alto)} por m²${aluga ? ', por mês' : ''}.`);
    if (aluga) resumo.push('**É o aluguel por mês.** Condomínio e IPTU ficam de fora.');
  } else if (k && !k.terrenoManda) {
    resumo.push(`**${nomes.length > 2 ? 'É um conjunto de prédios.' : 'O imóvel já está construído.'}** Por isso a conta parte de imóveis comerciais prontos${k.aluguel ? ' e do aluguel' : ''}, e não de terreno vazio.`);
    if (ondeFica) resumo.push(`**O ponto pesa.** ${ondeFica}`);
    const menos = k.partes.filter((p) => p.peso < 1).map((p) => p.uso);
    if (menos.length && k.prontos && k.usoBase === 'loja') resumo.push(`**Nem todo m² vale igual.** ${lista([...new Set(menos)].map((u) => ({ andar: 'andares de cima', galpao: 'galpão', cobertura: 'cobertura de carros' }[u]))).replace(/^./, (x) => x.toUpperCase())} ${menos.length > 1 || menos[0] === 'andar' ? 'valem' : 'vale'} menos que a loja térrea. Os ${n0(k.bruta)} m² equivalem a ${n0(k.prontos.equivalente)} m² de loja.`);
    if (k.prontos && k.aluguel) resumo.push(k.dif <= 0.2 ? `**As duas contas chegam perto uma da outra.** São ${milhoes(k.prontos.valor)} pelos imóveis prontos e ${milhoes(k.aluguel.valor)} pelo aluguel.`
      : `**As duas contas ficam distantes.** São ${milhoes(k.prontos.valor)} pelos imóveis prontos e ${milhoes(k.aluguel.valor)} pelo aluguel, e por isso a faixa é larga.`);
  } else {
    if (k) resumo.push('**O terreno vale mais que o imóvel como está.** Quem compra paga pelo lugar e pela área, e não pelo que está construído.');
    if (ondeFica) resumo.push(`**O lugar pesa no preço.** ${ondeFica}`);
    const perto = [...decide].filter((x) => x.parecida).sort((a, b) => Math.abs(a.area - im.area) - Math.abs(b.area - im.area))[0];
    if (perto && im.area >= 2000 && t && t.m2.sugerido) resumo.push(`**Área grande vale menos por m².** A de tamanho mais próximo, com ${n0(perto.area)} m², ${perto.natureza === 'fechado' ? 'foi vendida' : 'está anunciada'} por ${milhoes(perto.preco)}, ou ${rs(perto.m2Bruto)} por m². O terreno deste imóvel ficou em ${rs(t.m2.sugerido)}.`);
    if (obra) resumo.push(`**As construções somam ${milhoes(obra.valor)}.** Cobrem pouco do terreno, por isso ele decide o preço.`);
    resumo.push(`**Comparamos ${plural(new Set(decide.map((x) => x.id)).size, 'terreno', 'terrenos')}.**${entram.length === 2 ? ` Os do bairro indicam ${milhoes(entram[0].valor)}, e os de porte parecido na cidade, ${milhoes(entram[1].valor)}.` : ''}`);
  }

  // ── O que ainda não é certeza ──
  const todosFechados = decide.length && decide.every((x) => x.natureza === 'fechado');
  const folga = k && k.partes.some((p) => p.min < p.area || p.max > p.area) ? ['min', 'max'].map((q) => n0(Math.round(k.partes.reduce((s, p) => s + p[q], 0) / 10) * 10)) : null;
  const ressalvas = [`Usa ${todosFechados ? 'negócios fechados' : decide.some((x) => x.natureza === 'fechado') ? 'negócios fechados e preços pedidos em anúncios' : aluga ? 'aluguéis pedidos em anúncios' : 'preços pedidos em anúncios'}${folga ? ` e área construída aproximada, entre ${folga[0]} e ${folga[1]} m²` : ''}. Por isso vem com uma faixa.`];
  if (k && !k.terrenoManda && k.aluguel && !k.aluguel.pago) ressalvas.push('O aluguel é estimado por anúncios.');
  if (!k && entram.length < 2) ressalvas.push('O terreno saiu de uma comparação só.');

  // ── O que muda o valor ──
  const muda = [];
  if (aluga) { muda.push('**Prazo e garantia:** contrato longo, fiador ou seguro mudam o que se aceita por mês.'); muda.push('**Estado e mobília:** reforma recente ou móveis podem subir o aluguel dentro da faixa.'); }
  else if (k && k.valor.sugerido && !k.terrenoManda) {
    const redondoDe = (x) => (x >= 1e5 ? milhoes(Math.round(x / 1e4) * 1e4) : rs(Math.round(x / 1e3) * 1e3)), a = k.maisArea;
    if (a && a.valor > 0) muda.push(`**Área construída:** cada ${n0(a.m2)} m² a mais de ${{ andar: 'andares', galpao: 'galpão', loja: 'loja', cobertura: 'cobertura' }[a.uso]} somam cerca de ${redondoDe(a.valor)}.`);
    if (k.aluguel) {
      const mais = k.aluguel.bruto >= 2e4 ? 1e4 : 1e3, x = ((1 - k.k) * mais * (k.aluguel.pago ? 1 : 1 - im.renda.negociacao / 100) * (1 - im.renda.vacancia / 100) * 12) / (im.renda.taxa / 100);
      muda.push(`**Aluguel:** cada ${rs(mais)} por mês muda o valor em ${redondoDe(x)}.`);
    }
    if (nomes.length > 1) muda.push('**Forma de venda:** o valor é do conjunto. Vender por partes muda o preço e o prazo.');
  }
  if (!k || k.terrenoManda) { muda.push('**Uso do solo:** o que a Prefeitura deixa construir ali muda o que o comprador paga.'); muda.push('**Forma e desnível:** frente estreita ou terreno em declive reduz o valor.'); }
  if (!muda.length) muda.push('**Área e uso:** o tamanho exato e o estado do imóvel mudam o valor dentro da faixa.');

  const criterios = [];
  if (im.pgv.valor) criterios.push(im.pgv.porRua ? `**Valor da rua:** ${rs(im.pgv.valor)} por m² na planta da Prefeitura${im.frentes.filter((f) => f.pgv).length > 1 ? ', média das frentes pela medida de cada uma' : ''}.` : `**Valor do bairro:** ${rs(im.pgv.valor)} por m² na planta da Prefeitura.`);
  criterios.push(`**${aluga ? 'Aluguel' : 'Preço'} pedido:** ${pct(-im.descontoOferta * 100)} até fechar. ${limpo(im.descontoMotivo)}`);
  criterios.push('**Tamanho:** área da amostra dividida pela do imóvel, elevada a 1/4 se a diferença for de até 30%, ou a 1/8 se for maior.');
  if (morar) {
    criterios.push(`**Posição na fila:** as ofertas vão da mais barata à mais cara por m². ${k.residencial ? 'Simples fica no primeiro quarto, médio no meio e alto no último quarto.' : 'O aluguel sai do meio dela.'}`);
    if (k.residencial === 'casa' && im.area) criterios.push('**Terreno da casa:** raiz quarta da diferença entre os lotes, quando o anúncio diz o dele.');
    criterios.push('**Faixa:** o preço por m² de 20% da fila para baixo e para cima, com ao menos 10% para cada lado.');
  } else if (k) {
    criterios.push(`**Área equivalente:** ${lista([...new Set(k.partes.map((p) => p.uso))].map((u) => `${NOME[u].toLowerCase()} conta ${n0(k.partes.find((p) => p.uso === u).peso * 100)}%`))}.`);
    criterios.push('**Local dos imóveis prontos:** metade da diferença entre o valor das ruas na planta da Prefeitura. Fora da metade ao dobro, a oferta não entra.');
    if (k.aluguel && !k.aluguel.informado) criterios.push(`**Aluguel por m²:** ${lista(Object.entries(k.aluguel.usos).map(([u, x]) => `${NOME[u].toLowerCase()} R$ ${dec(x.m2, 2)}, valor do meio de ${x.n} anúncios`))}. Uso sem cinco anúncios leva uma parte do valor da loja.`);
    if (k.aluguel) criterios.push(`**Do aluguel ao valor:** ${k.aluguel.pago ? '' : `${n0(im.renda.negociacao)}% de negociação, `}${n0(im.renda.vacancia)}% do tempo vago e renda de ${String(im.renda.taxa).replace('.', ',')}% ao ano.`);
    if (k.custo) criterios.push(`**Conferência pelo custo:** terreno de ${milhoes(k.custo.terreno)} mais ${n0(im.construcoes.resta)}% dos ${milhoes(k.custo.novo)} que custaria construir (CUB de Goiás, setembro de 2026, ${rs(CUSTO.loja)} por m² de loja) dão ${milhoes(k.custo.valor)}. Não entra na média.`);
    criterios.push(`**Faixa:** ${k.terrenoManda ? '15% para cada lado.' : `a menor e a maior entre a área mínima e a máxima${k.prontos && k.aluguel ? ', as duas contas' : ''} e uma margem de ${n0(k.margem * 100)}%.`}`);
  }
  if (!k || k.terrenoManda) {
    criterios.push('**Terreno:** média de duas comparações. No bairro, a média das ofertas, ajustadas pela rua. Na cidade, o valor do meio das áreas de metade a duas vezes o tamanho, sem ajuste de local, em bairros de 40% a 250% do valor da planta.');
    if (im.ajusteImovel) criterios.push(`**Ajuste do imóvel:** ${pct(im.ajusteImovel)}${im.ajusteMotivo ? ` por ${limpo(im.ajusteMotivo)}` : ''}.`);
    if (!k) criterios.push(`**Faixa:** ao menos 15% para cada lado. Espalhamento das amostras, com 80% de confiança: ${lista(entram.map((x) => `${x.amplitudePct}% (${x.id === 'porte' ? 'porte parecido' : 'bairro'})`))}.`);
  }
  criterios.push(`**Confiança:** ${r.confianca === 'media' ? 'média' : r.confianca}.${r.falta.length ? ` ${r.falta.map(doEstudo).filter(Boolean).join(' ')}` : ''}`);

  // Tabelas de ofertas: primeiro as que decidiram o valor.
  const deTerreno = entram.map((g) => ({ id: g.id, titulo: g.id === 'porte' ? 'Áreas de porte parecido na cidade' : `Terrenos no bairro ${im.bairro.replace(/^bairro\s+/i, '')}`, amostras: g.amostras, rodape: `${g.medida}: ${milhoes(g.valor)} para ${n0(im.area)} m²`, m2: rs(g.m2), area: (x) => x.area }));
  const prontos = k && k.amostras.length ? [{ id: 'prontos', titulo: k.alvo ? `${ALVOS[k.alvo].varios.replace(/^./, (x) => x.toUpperCase())} ${aluga ? 'para alugar' : 'à venda'}` : 'Imóveis comerciais prontos', amostras: k.amostras, rodape: k.prontos && k.alvo ? `${aluga ? 'Aluguel' : 'Preço'} por m² usado na conta` : k.prontos ? `Valor do meio, por m² ${k.usoBase === 'galpao' ? 'de galpão' : 'de loja'}` : 'Ofertas insuficientes para uma conta', m2: k.prontos ? rsM2(k.prontos.m2) : '', area: (x) => x.construida }] : [];
  return { aluga, im, k, v, t, obra, nomes, entram, resumo, ressalvas, passos: r.passos.map((p) => ({ ...p, como: doEstudo(p.como) })), muda, criterios, tabelas: k && !k.terrenoManda ? prontos : deTerreno, conferencia: k ? (k.terrenoManda ? prontos : deTerreno) : [] };
}

function gerarAmostragemPdf(r, opts = {}) {
  if (!r || !r.valor) return Promise.reject(new Error('Sem amostras suficientes não há valor para pôr no PDF.'));
  const tecnica = opts.versao === 'tecnica';
  const hoje = opts.hoje || new Date();
  const emissao = dataBR(hoje), validade = dataBR(new Date(hoje.getTime() + VALIDADE_DIAS * 864e5));
  const { aluga, im, k, v, t, nomes, entram, resumo, ressalvas, passos, muda, criterios, tabelas, conferencia } = conteudo(r);
  // Aluguel é número pequeno: "R$ 1.850", e não "R$ 2 mil".
  const milhoesOuMes = (x) => (aluga ? rs(x) : milhoes(x)), miOuMes = (x) => (aluga ? rs(x) : mi(x)), curtoOuMes = (x) => (aluga ? rs(x) : curto(x));
  const onde = limpo([im.frentes.length > 1 ? `${im.frentes[0].rua} com ${im.frentes[1].rua}` : im.frentes.length ? im.frentes[0].rua : im.endereco, im.bairro, im.cidade].filter(Boolean).join(', '));

  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', bufferPages: true, margins: { top: 0, bottom: 0, left: LX, right: 44 }, info: { Title: `${PESQUISA} - ${onde}`, Author: RAZAO } });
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
      linha(RX - 14, y + alt / 2 - 9, miOuMes(aluga ? Math.round(valor / 10) * 10 : valor), { tam: 19, negrito: true, cor: fim ? WHITE : BLUE, lado: 'r' });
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
    linha(LX, y, aluga ? 'Aluguel de referência do imóvel' : !k ? 'Preço de referência do terreno' : nomes.length > 2 ? 'Preço de referência do conjunto' : 'Preço de referência do imóvel', { tam: 23, negrito: true }); y += 30;
    linha(LX, y, onde, { tam: 12.5, cor: BLUE, max: W }); y += 26;
    celula(LX, y, W * 0.54, 'Cliente', opts.cliente);
    celula(LX + W * 0.54, y, W * 0.23, im.area ? 'Terreno' : 'Área construída', `${Number(im.area || k.bruta).toLocaleString('pt-BR', { maximumFractionDigits: 2 })} m²`);
    celula(LX + W * 0.77, y, W * 0.23, 'Data da pesquisa', emissao); y += 52;

    caixa(LX, y, W, 160, BLUE, null, 10);
    linha(LX + 20, y + 18, aluga ? `${v.sugerido ? 'ALUGUEL DE REFERÊNCIA PELA AMOSTRA' : 'FAIXA DE ALUGUEL PELA AMOSTRA'}, POR MÊS` : `${v.sugerido ? 'PREÇO DE REFERÊNCIA PELA AMOSTRA' : 'FAIXA DE PREÇO PELA AMOSTRA'}, ${k && k.residencial ? (k.residencial === 'casa' ? 'CASA COM O TERRENO' : 'APARTAMENTO') : k || r.obra ? 'TERRENO E CONSTRUÇÕES' : 'SÓ O TERRENO'}`, { tam: 10, negrito: true, cor: SOFT });
    linha(LX + 20, y + (v.sugerido ? 38 : 44), v.sugerido ? milhoesOuMes(v.sugerido) : `${miOuMes(v.minimo)} a ${miOuMes(v.maximo)}`, { tam: v.sugerido ? 42 : 30, negrito: true, cor: WHITE });
    const bx = LX + 20, bw = W - 40, by = y + 98;
    doc.roundedRect(bx, by, bw, 8, 4).fill('#4b76fb');
    if (v.sugerido && v.maximo > v.minimo) doc.circle(bx + (bw * (v.sugerido - v.minimo)) / (v.maximo - v.minimo), by + 4, 7).fill(WHITE);
    linha(bx, by + 18, milhoesOuMes(v.minimo), { tam: 13, negrito: true, cor: WHITE }); linha(bx, by + 35, 'mínimo', { tam: 10.3, cor: SOFT });
    linha(bx + bw, by + 18, milhoesOuMes(v.maximo), { tam: 13, negrito: true, cor: WHITE, lado: 'r' }); linha(bx + bw, by + 35, 'máximo', { tam: 10.3, cor: SOFT, lado: 'r' });
    y += 176;

    // Três números que ajudam a comparar, ou as duas comparações do terreno.
    const quadros = aluga ? [] : k ? [[k.residencial === 'apartamento' ? 'Área privativa' : 'Área construída', `${n0(k.bruta)} m²`, im.areaMedida ? 'medida em documento' : 'aproximada'], v.sugerido && [k.residencial === 'apartamento' ? 'Por m² privativo' : 'Por m² construído', rs(v.sugerido / k.bruta), nomes.length > 1 ? 'na média do conjunto' : k.residencial === 'apartamento' ? 'do apartamento' : 'com o terreno'],
      v.sugerido && (im.area ? ['Por m² de terreno', rs(v.sugerido / im.area), 'com as construções'] : k.aluguel && ['Aluguel', `R$ ${n0(k.aluguel.bruto)}`, k.aluguel.pago ? 'pago hoje, por mês' : 'estimado, por mês'])].filter(Boolean)
      : v.sugerido && entram.length === 2 && !im.ajusteImovel && !r.obra ? [['Pelo bairro', mi(entram[0].valor), plural(entram[0].n, 'oferta', 'ofertas')], ['Pelo porte', mi(entram[1].valor), plural(entram[1].n, 'oferta', 'ofertas')], ['Por m² de terreno', rs(t.m2.sugerido), 'na média das duas']] : [];
    if (quadros.length === 3) {
      const sp = 14, cw = (W - 2 * sp) / 3;
      quadros.forEach(([q, val, d], i) => {
        const x = LX + i * (cw + sp);
        caixa(x, y, cw, 74, BAND, null, 8);
        linha(x + cw / 2, y + 11, q, { tam: 11, cor: MUTED, lado: 'c' }); linha(x + cw / 2, y + 29, val, { tam: 20, negrito: true, cor: BLUE, lado: 'c' }); linha(x + cw / 2, y + 54, d, { tam: 10, cor: MUTED, lado: 'c' });
      });
      y += 94;
    }
    faixa(aluga ? 'POR QUE ESSE ALUGUEL' : 'POR QUE ESSE PREÇO');
    topicos(resumo.slice(0, 4), 12.3, 10);
    y += 6;
    const aviso = `**É uma estimativa por aproximação.** ${ressalvas.join(' ')}`, ha = alturaDe(aviso, W - 28, 11.6) + 18;
    cabe(ha);
    caixa(LX, y, W, ha, '#fff8e6', '#f0d9a0', 6); para(LX + 14, y + 9, W - 28, aviso, { tam: 11.6 }); y += ha;

    // ── Página 2: o imóvel e a conta ────────────────────────────────
    const predios = k ? nomes.map((nome) => { const ps = k.partes.filter((p) => p.nome === nome), q = k.porParte && k.porParte.find((x) => x.nome === nome); return { nome, usos: [...new Set(ps.map((p) => NOME[p.uso]))], area: ps.reduce((s, p) => s + p.area, 0), valor: q && q.junto }; }) : [];
    if (im.frentes.length || im.descricao || predios.length || passos.length) { doc.addPage(); y = TOPO + 6; }
    if (im.frentes.length || im.descricao || predios.length) {
      faixa(predios.length > 1 ? 'O QUE HÁ NO TERRENO' : 'O IMÓVEL');
      if (im.descricao) texto(im.descricao, { tam: 11.5, depois: 10 });
      if (predios.length) {
        const comValor = predios.every((p) => p.valor), usos = predios.map((p) => (p.usos.length === 1 && p.usos[0] === p.nome ? '' : p.usos.map((u, i) => (i ? u.toLowerCase() : u)).join(', ')));
        tabela([[0, 'l', 'Parte', 0.38], [0.39, 'l', usos.some(Boolean) ? 'Uso' : '', comValor ? 0.26 : 0.4], [comValor ? 0.78 : 1, 'r', 'Área construída'], ...(comValor ? [[1, 'r', 'Valor no conjunto']] : [])],
          predios.map((p, i) => [p.nome, usos[i], `${n0(p.area)} m²`, ...(comValor ? [mi(p.valor).replace(/^R\$ ([\d,]+) mi$/, () => `R$ ${dec(p.valor / 1e6, 2)} mi`)] : [])]));
        if (predios.length > 1) {
          cabe(24); caixa(LX, y, W, 20, BLUE); linha(LX + 6, y + 5, 'Total', { tam: 10.6, negrito: true, cor: WHITE });
          linha(LX + 6 + (W - 12) * (comValor ? 0.78 : 1), y + 5, `${n0(k.bruta)} m²`, { tam: 10.6, negrito: true, cor: WHITE, lado: 'r' });
          if (comValor) linha(RX - 6, y + 5, mi(v.sugerido), { tam: 10.6, negrito: true, cor: WHITE, lado: 'r' });
          y += 30;
          if (comValor) texto('**Como ler:** o valor de cada parte já inclui o pedaço de terreno e vale para a venda do conjunto.', { tam: 10, cor: '#44536e', depois: 12 });
        } else y += 14;
      }
      if (im.frentes.length) {
        tabela([[0, 'l', im.frentes.length > 1 ? 'Frentes' : 'Frente', 0.5], [0.58, 'r', 'Medida'], [1, 'r', 'Valor do m² na planta da Prefeitura']],
          im.frentes.map((f) => [f.rua, f.medida ? `${dec(f.medida, f.medida % 1 ? 1 : 0)} m` : 'não informada', f.pgv ? rs(f.pgv) : 'não localizado']));
      }
      y += 18;
    }
    if (passos.length) {
      faixa(aluga ? 'COMO CHEGAMOS AO ALUGUEL' : 'COMO CHEGAMOS AO PREÇO', 90);
      passos.forEach((p, i) => cartao(i + 1, p));
    }

    // ── As ofertas: página nova, a não ser que a atual ainda esteja quase vazia ──
    if (y > PH * 0.46 || doc.bufferedPageRange().count === 1) { doc.addPage(); y = TOPO + 6; } else y += 10;
    faixa('OFERTAS COMPARADAS', 90);
    const lugar = (x, g) => {
      const rua = x.outroEndereco ? `${x.endereco} e ${x.outroEndereco}` : limpo(x.endereco), fora = normBairro(x.bairro) !== normBairro(im.bairro);
      const tipo = g.id === 'prontos' && !k.residencial ? `, ${{ galpao: 'galpão', predio: 'prédio' }[x.uso] || 'comercial'}` : '';
      return `${(fora || g.id === 'porte' ? [limpo(x.bairro), rua].filter(Boolean).join(', ') : rua) || 'Rua não informada'}${tipo}${(g.id !== 'prontos' && x.temConstrucao) || /leil/i.test(x.titulo) ? '*' : ''}`;
    };
    // Lista comprida: na versão do cliente, o que já saiu na primeira não se repete na segunda.
    const cheia = !tecnica && tabelas.reduce((t, g) => t + g.amostras.length, 0) > 20;
    const quadro = (g) => {
      const jaSaiu = cheia && g === tabelas[1] ? g.amostras.filter((x) => tabelas[0].amostras.some((z) => z.id === x.id)).length : 0;
      const linhas = jaSaiu ? g.amostras.filter((x) => !tabelas[0].amostras.some((z) => z.id === x.id)) : g.amostras;
      tabela([[0, 'l', g.titulo, 0.4], [0.5, 'r', 'Área'], [0.68, 'r', aluga ? 'Por mês' : 'Preço'], [0.83, 'r', 'Por m²'], [1, 'r', 'Comparável']],
        [...linhas].sort((p, q) => g.area(q) - g.area(p)).map((x) => [lugar(x, g), `${n0(g.area(x))} m²`, `${curtoOuMes(x.preco)}${x.natureza === 'fechado' ? ' (F)' : ''}`, rsM2(x.m2Bruto), rsM2(x.m2Ajustado)]), 9.7);
      cabe(26);
      caixa(LX, y, W, 19, BLUE); linha(LX + 6, y + 5, jaSaiu ? `${g.rodape}, com ${jaSaiu} da lista de cima` : g.rodape, { tam: 10, negrito: true, cor: WHITE }); linha(RX - 6, y + 4.5, g.m2, { tam: 10.6, negrito: true, cor: WHITE, lado: 'r' });
      y += 27;
    };
    tabelas.forEach(quadro);
    const usadas = [...new Map(tabelas.flatMap((g) => g.amostras).map((x) => [x.id, x])).values()], noPronto = tabelas[0] && tabelas[0].id === 'prontos';
    const datas = usadas.map((x) => x.data).filter(Boolean).sort();
    const emAmbas = !noPronto && entram.length === 2 ? entram[0].amostras.filter((x) => entram[1].amostras.some((z) => z.id === x.id)).length : 0;
    const notas = [`**Comparável:** preço por m²${im.descontoOferta && usadas.some((x) => x.natureza !== 'fechado') ? ` com ${n0(im.descontoOferta * 100)}% de desconto de negociação e` : ' com'} ajuste de tamanho${noPronto && im.pgv.valor && !k.residencial ? ' e de rua, pela planta de valores da Prefeitura' : ''}.${!noPronto && im.pgv.porRua && entram.some((x) => x.id === 'bairro') ? ' No bairro, também ajusta a rua pela planta de valores da Prefeitura.' : ''}`,
      noPronto && k.prontos && Math.round(k.prontos.equivalente) !== Math.round(k.bruta) && `**Do m² ao total:** os ${n0(k.bruta)} m² equivalem a ${n0(k.prontos.equivalente)} m² de ${k.usoBase === 'galpao' ? 'galpão' : 'loja térrea'}. ${n0(k.prontos.equivalente)} × ${rsM2(k.prontos.m2)} = ${milhoesOuMes(k.prontos.valor)}.`,
      noPronto && usadas.some((x) => x.areaSemRotulo) && 'Área como está no anúncio; nem todos dizem se é a construída.',
      !noPronto && usadas.some((x) => x.temConstrucao) && '* Já descontada a construção.', usadas.some((x) => /leil/i.test(x.titulo)) && '* Leilão: lance mínimo, sem resultado conhecido.',
      usadas.some((x) => x.natureza === 'fechado') && '(F) negócio fechado, os demais são preços pedidos.',
      emAmbas > 0 && `${emAmbas === 1 ? 'Uma área entra' : `${emAmbas} áreas entram`} nas duas listas.`,
      datas.length && `Ofertas de ${dia(datas[0])}${datas[0] === datas[datas.length - 1] ? '' : ` a ${dia(datas[datas.length - 1])}`}.`, `Fontes: ${lista([...new Set(usadas.map((x) => limpo(x.fonte)))].slice(0, 6))}.`].filter(Boolean);
    texto(notas.join(' '), { tam: 9.5, cor: '#44536e', depois: 14 });

    // ── Só na técnica: critérios, ajustes um a um, excluídas ─────────
    if (tecnica) {
      faixa('CRITÉRIOS USADOS'); topicos(criterios, 10.3, 4); y += 10;
      if (conferencia.length && !aluga) { faixa('SÓ PARA CONFERIR', 90); conferencia.forEach(quadro); y += 6; }
      const rendas = k && k.aluguel && !k.aluguel.informado ? Object.entries(k.aluguel.usos).flatMap(([, u]) => u.amostras) : [];
      if (rendas.length) {
        faixa('ALUGUÉIS COMPARADOS', 60);
        tabela([[0, 'l', 'Local', 0.4], [0.5, 'l', 'Uso'], [0.68, 'r', 'Área'], [0.83, 'r', 'Por mês'], [1, 'r', 'Por m²']], rendas.map((x) => [lugar(x, { id: 'aluguel' }), NOME[x.uso], `${n0(x.construida || x.area)} m²`, rs(x.preco), `R$ ${dec(x.m2Bruto, 2)}`]), 9.7);
        y += 14;
      }
      faixa('AJUSTES DE CADA OFERTA', 90);
      [...tabelas, ...conferencia].forEach((g) => { cabe(140); texto(`**${g.titulo}**`, { tam: 11, cor: BLUE, depois: 5 }); g.amostras.forEach((x, i) => {
        const cab = `**${i + 1}. ${lugar(x, g)}, ${n0(g.area(x))} m² por ${curtoOuMes(x.preco)}** (${rsM2(x.m2Bruto)} por m², ${dia(x.data)}, ${limpo(x.fonte)})`;
        const passosDela = x.passos.map((p) => `${p.nome}: ${pct(p.pct)}, fica em ${rsM2(p.para)}. ${doEstudo(p.motivo)}`);
        cabe(alturaDe(cab, W, 10) + passosDela.reduce((s, p) => s + alturaDe(p, W - 14, 9.3), 0) + 14);
        y = para(LX, y, W, cab, { tam: 10 }) + 2;
        if (x.url) { linha(LX + 14, y, x.url, { tam: 7.6, cor: BLUE, max: W - 14 }); doc.link(LX + 14, y, W - 14, 9, x.url); y += 11; }
        passosDela.forEach((p) => { y = para(LX + 14, y, W - 14, p, { tam: 9.3, cor: MUTED }); });
        y += 8;
      }); });
      if (r.fora.length) {
        faixa('OFERTAS QUE FICARAM DE FORA');
        r.fora.forEach((x) => { const s = `**${lugar(x, { id: 'fora' })}, ${n0(x.construida || x.area)} m² por ${x.negocio === 'aluguel' ? rs(x.preco) : curto(x.preco)}${x.negocio === 'aluguel' ? ' por mês' : ''}:** ${doEstudo(x.motivo)}`; cabe(alturaDe(s, W, 9.6) + 4); y = para(LX, y, W, s, { tam: 9.6 }) + 4; });
        y += 8;
      }
    }

    const limites = `**Validade e limites:** pesquisa válida até ${validade}. É uma estimativa por amostragem, sem vistoria nem análise de matrícula. ${tecnica && !k ? 'Os mínimos de amostras e os limites de ajuste seguem a NBR 14653-2, sem classificação de grau. ' : ''}Não é laudo de avaliação nem parecer técnico (PTAM) e não serve para fins judiciais, fiscais ou de financiamento.`;
    // Os dois blocos finais andam juntos: a assinatura não sai sozinha numa página.
    const fim = alturaDe(limites, W, 10.2) + 78;
    faixa(aluga ? 'O QUE MUDA O ALUGUEL' : 'O QUE MUDA O PREÇO', muda.reduce((t, x) => t + alturaDe(x, W - 14, 11.3) + 4, 0) + 8 + fim); topicos(muda, 11.3, 4); y += 8;
    cabe(fim);
    y = para(LX, y, W, limites, { tam: 10.2 });
    y += Math.max(46, Math.min(66, FIM - y - 30));
    if (opts.assinar === true) require('./relatorioPdf').desenharAssinatura(doc, LX + 115, y);
    doc.moveTo(LX, y).lineTo(LX + 230, y).lineWidth(0.7).strokeColor(INK).stroke();
    linha(LX, y + 5, CORRETOR, { tam: 10.5, negrito: true }); linha(LX, y + 19, `Corretor responsável · ${CRECI_F}`, { tam: 9.3, cor: MUTED });
    linha(RX, y + 5, `Anápolis, ${hoje.toLocaleDateString('pt-BR', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'America/Sao_Paulo' })}`, { tam: 10.5, lado: 'r' });

    // ── Cabeçalho e rodapé em todas ─────────────────────────────────
    const pag = doc.bufferedPageRange();
    for (let i = 0; i < pag.count; i++) {
      doc.switchToPage(pag.start + i);
      doc.rect(0, 0, PW, 64).fill(BLUE);
      try { doc.image(LOGO, LX, 21, { height: 22 }); } catch {}
      linha(RX, 20, PESQUISA, { tam: 14, negrito: true, cor: WHITE, lado: 'r' });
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
