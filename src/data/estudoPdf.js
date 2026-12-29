const { papel, limpo, COR } = require('./papel');
const { paraCliente } = require('./estudo');
const { normBairro } = require('./amostragem');
const { CORRETOR, CRECI_F } = require('./marca');

/**
 * PDF do estudo detalhado, residencial ou comercial. A primeira página traz a resposta e as
 * contas que a sustentam; as outras, cada conta por extenso, os concorrentes, o que conferir
 * antes de assinar e os anúncios comparados.
 *
 *   cliente  só o que está firme (estudo.paraCliente), e só sai se o estudo pode ir ao cliente
 *   equipe   tudo, com uma faixa em cada página dizendo que não é para mandar
 *
 * Nenhuma frase é escrita aqui para um imóvel: textos e números vêm de estudo.js.
 */
const n0 = (v) => Math.round(Number(v) || 0).toLocaleString('pt-BR');
const rs = (v) => (v == null ? '' : `${v < 0 ? '- ' : ''}R$ ${n0(Math.abs(v))}`);
const TIPO = { casa: 'Casa', apartamento: 'Apartamento', terreno: 'Lote', comercial: 'Loja', galpao: 'Galpão', sala: 'Sala' };
const dataBR = (d) => d.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
const endereco = (u) => (/^https?:\/\//i.test(String(u || '')) ? String(u) : null);

/** Os anúncios que decidiram cada preço, com o resultado que os usou. */
function comparados(r) {
  if (!r || !r.valor) return null;
  const k = r.construido, aluga = r.finalidade === 'aluguel', lista = k && !k.terrenoManda ? k.amostras : [...new Map(r.comparacoes.filter((x) => x.entra).flatMap((x) => x.amostras).map((x) => [x.id, x])).values()];
  if (!lista.length) return null;
  const area = (x) => (k && !k.terrenoManda ? x.construida : x.area);
  return { firme: !!(r.cliente && r.cliente.pode), aluga, bairro: r.imovel.bairro, lista: [...lista].sort((a, b) => area(b) - area(a)).map((x) => ({
    onde: [normBairro(x.bairro) === normBairro(r.imovel.bairro) ? '' : x.bairro, x.endereco].map(limpo).filter(Boolean).join(', ') || limpo(x.bairro) || 'Rua não informada',
    area: area(x), preco: x.preco, fonte: limpo(x.fonte), url: endereco(x.url), data: x.data || x.visto })) };
}

/**
 * @param o.estudo     de montarEstudo
 * @param o.imovel     { tipo, area, bairros: [], cidade, endereco }
 * @param o.resultados resultados de amostragem.calcular usados na conta
 * @param o.versao     cliente ou equipe
 * @param o.cliente, o.assinar, o.hoje
 */
function gerarEstudoPdf({ estudo, imovel, resultados = [], versao = 'cliente', cliente = '', assinar = false, hoje = new Date() }) {
  const equipe = versao === 'equipe';
  if (!estudo || !estudo.resposta) return Promise.reject(new Error('Este estudo ainda não tem resposta para pôr no PDF.'));
  if (!equipe && !estudo.pode) return Promise.reject(new Error('Este estudo ainda não pode ir para o cliente.'));
  const s = equipe ? { ...estudo, secoes: estudo.secoes.map(({ soTela, ...x }) => ({ ...x, linhas: x.linhas ? x.linhas.map((l) => (l.papel ? { ...l, numero: l.papel } : l)) : x.linhas })), veredito: { ...estudo.veredito, contas: estudo.veredito.contas.map((c) => (c.papel ? { ...c, texto: c.papel } : c)) } } : paraCliente(estudo);
  const v = s.veredito, mes = s.mensal ? ' /mês' : '', bairros = (imovel.bairros || []).map(limpo).filter(Boolean), classe = s.classe === 'comercial' ? 'Estudo comercial' : 'Estudo residencial';
  const onde = `${TIPO[imovel.tipo] || 'Imóvel'} de ${n0(imovel.area)} m², ${[bairros.length > 3 ? `${bairros.length} bairros` : bairros.join(', '), imovel.cidade || 'Anápolis'].filter(Boolean).join(', ')}`;

  return papel({ titulo: classe, sub: 'Inteligência Imobiliária · Anápolis-GO', nome: `${classe} - ${onde}`, data: `Emitido em ${dataBR(hoje)}`, faixa: equipe ? `SÓ PARA A EQUIPE, não mande ao cliente.${estudo.pode ? '' : estudo.veredito.certeza === 'falta' ? ' Ainda falta dado para o sim ou não.' : ' Os preços ainda não estão firmes.'}` : null }, (p) => {
    const { doc, LX, RX, W } = p;
    // ── A resposta ──
    p.y = p.para(LX, p.y, W, s.pergunta, { tam: 24, negrito: true, passo: 1.15 }) + 6;
    p.texto(onde, { tam: 12.5, cor: COR.BLUE, depois: 2 });
    p.texto([imovel.endereco, cliente && `Cliente: ${cliente}`, s.pessoa === 'pj' ? 'empresa' : 'pessoa física'].filter(Boolean).join(' · '), { tam: 10.5, cor: COR.MUTED, depois: 14 });
    const lw = W - 44, ha = p.altura(v.resposta, lw, 27, { negrito: true, passo: 1.14 }), hb = p.altura(v.frase, lw, 12.5), alto = 22 + ha + 6 + hb + 74;
    p.caixa(LX, p.y, W, alto, COR.BLUE, null, 12);
    let y = p.para(LX + 22, p.y + 22, lw, v.resposta, { tam: 27, negrito: true, cor: COR.WHITE, passo: 1.14 });
    y = p.para(LX + 22, y + 6, lw, v.frase, { tam: 12.5, cor: '#e3eaff' }) + 12;
    doc.moveTo(LX + 22, y).lineTo(RX - 22, y).lineWidth(0.7).strokeColor('#6f90ff').stroke();
    const numeros = [s.resposta, ...s.numeros].slice(0, 3), cw = lw / numeros.length;
    numeros.forEach((x, i) => { p.linha(LX + 22 + cw * i, y + 10, x.rotulo, { tam: 9.8, cor: COR.SOFT, max: cw - 8 }); p.linha(LX + 22 + cw * i, y + 23, `${rs(x.valor)}${x.rotulo === 'Fature ao menos' || !mes ? '' : mes}`, { tam: 16, negrito: true, cor: COR.WHITE, max: cw - 8 }); });
    p.y += alto + 10;
    if (s.resposta.frase) p.texto(s.resposta.frase, { tam: 11, cor: COR.TEXTO, depois: 8 });
    if (equipe && (v.certeza === 'indicio' || v.indicio)) p.texto(`**Indício, só para a equipe:** ${v.indicio || 'os preços usados ainda não estão firmes.'}`, { tam: 10.5, cor: '#7a5200', depois: 8 });

    if (v.contas.length) {
      p.secao('As contas que dão a resposta', 60);
      v.contas.forEach((c) => {
        const h = 17 + p.altura(c.texto, W - 28, 11) + 9;
        p.cabe(h); p.sinal(LX, p.y, c.tom);
        p.linha(LX + 28, p.y + 1, `${c.nome}${equipe && c.soEquipe ? ' (em teste)' : ''}`, { tam: 12, negrito: true });
        p.para(LX + 28, p.y + 17, W - 28, c.texto, { tam: 11, cor: COR.TEXTO });
        p.y += h; p.risco(p.y - 4); p.y += 3;
      });
    }

    // ── Cada conta por extenso ──
    s.secoes.forEach((x) => {
      if (x.pendente) return;
      const linhas = x.linhas && x.linhas.map((l) => ({ nome: l.nome, como: l.como, total: l.total, valores: x.colunas ? l.valores.map(rs) : [l.numero != null ? l.numero : rs(l.valor)] }));
      p.secao(`${x.titulo}${equipe && x.soEquipe ? ' (em teste)' : ''}`, linhas ? Math.min(420, p.alturaValores(linhas, x.colunas)) : 70);
      if (x.texto) p.texto(x.texto, { tam: 11, cor: COR.TEXTO });
      if (linhas) p.valores(linhas, { colunas: x.colunas || null });
      if (x.visita && x.visita.length) {
        x.visita.forEach((c) => { const t = `**${c.nome}**${c.distancia ? `, a ${n0(c.distancia)} m` : ''}${c.obs ? `. ${c.obs}` : ''}`, h = p.altura(t, W, 11) + 8; p.cabe(h); p.para(LX, p.y, W, t, { tam: 11 }); p.y += h; p.risco(p.y - 4); p.y += 2; });
        p.texto(`Fonte: ${x.fonte}.`, { tam: 9.5, cor: COR.MUTED });
      }
      if (x.nota) p.texto(x.nota, { tam: 10.3, cor: COR.TEXTO, depois: 10 });
    });

    p.secao('Antes de assinar', 60);
    p.quadradinhos(s.checar);

    // ── Os anúncios ──
    const grupos = resultados.map(comparados).filter((g) => g && (equipe || g.firme)), umBairro = new Set(grupos.map((g) => g.bairro)).size < 2;
    grupos.forEach((g) => {
      p.secao(`Anúncios comparados: ${g.aluga ? 'para alugar' : 'à venda'}${umBairro ? '' : `, ${limpo(g.bairro)}`}`, 80);
      p.tabela([[0, 'l', 'Local', 0.42], [0.56, 'r', 'Área'], [0.76, 'r', g.aluga ? 'Por mês' : 'Preço'], [1, 'r', 'Onde está o anúncio', 0.22]], g.lista.map((a) => [a.onde, `${n0(a.area)} m²`, rs(a.preco), a.fonte]), { links: g.lista.map((a) => a.url) });
      if (g.lista.some((a) => a.url)) p.texto('Toque numa linha para abrir o anúncio. São preços pedidos; a conta já desconta a negociação.', { tam: 9.5, cor: COR.MUTED });
    });

    p.secao('De onde vieram os números', 40);
    const datas = grupos.flatMap((g) => g.lista.map((a) => String(a.data || '').slice(0, 10))).filter((d) => /^\d{4}-\d\d-\d\d$/.test(d)).sort(), br = (d) => d.split('-').reverse().join('/');
    [grupos.length && `Preços do bairro: ${n0(grupos.reduce((t, g) => t + g.lista.length, 0))} anúncios lidos pelo Precifica Aí${datas.length ? `, de ${br(datas[0])}${datas[0] === datas[datas.length - 1] ? '' : ` a ${br(datas[datas.length - 1])}`}` : ''}.`, s.objetivo === 'locar' ? 'O que você informou: aluguel pedido, ramo e faturamento. Se o faturamento mudar, a resposta pode mudar.' : 'O que você informou: preço pedido, aluguel, renda, entrada e proposta do banco, quando aparecem.', s.secoes.some((x) => x.id === 'visita') && 'O que foi visto no ponto: visita da equipe da Bens.', ...(s.fontes || [])].filter(Boolean)
      .forEach((t) => p.texto(t, { tam: 9.8, cor: COR.TEXTO, depois: 3 }));
    p.y += 6;

    const limites = `**Limites:** ${s.limites} Vale por 90 dias.`, hl = p.altura(limites, W, 9.8);
    p.cabe(hl + 84);
    p.y = p.para(LX, p.y, W, limites, { tam: 9.8, cor: COR.TEXTO }) + 56;
    if (assinar) require('./relatorioPdf').desenharAssinatura(doc, LX + 115, p.y);
    doc.moveTo(LX, p.y).lineTo(LX + 230, p.y).lineWidth(0.7).strokeColor(COR.INK).stroke();
    p.linha(LX, p.y + 5, CORRETOR, { tam: 10.5, negrito: true }); p.linha(LX, p.y + 19, `Corretor responsável · ${CRECI_F}`, { tam: 9.3, cor: COR.MUTED });
    p.linha(RX, p.y + 5, `Anápolis, ${hoje.toLocaleDateString('pt-BR', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'America/Sao_Paulo' })}`, { tam: 10.5, lado: 'r' });
  });
}

module.exports = { gerarEstudoPdf, comparados };
