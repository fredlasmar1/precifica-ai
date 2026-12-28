// ── Os dois serviços do app ────────────────────────────────────────────────
//   VALOR_M2  o valor simples do m², para venda ou aluguel
//   ESTUDO    o estudo detalhado para quem quer comprar, vender ou alugar, pessoa física ou empresa
// Os dois usam a mesma busca e o mesmo cálculo do Preço do imóvel (amostragem.js). Aqui não há preço próprio.
(function () {
  const $ = (id) => document.getElementById(id);
  const h = (t) => String(t == null ? '' : t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const n0 = (v) => Math.round(Number(v) || 0).toLocaleString('pt-BR');
  const rs = (v) => `${v < 0 ? '−' : ''}R$ ${n0(Math.abs(v))}`;
  // O m² de aluguel precisa dos centavos; o de venda não engana ninguém com o último real.
  const m2 = (v) => (v < 100 ? 'R$ ' + v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : rs(Math.round(v / 10) * 10));
  const numero = (t) => { t = String(t || '').replace(/[^\d.,]/g, ''); if (t.includes(',')) t = t.replace(/\./g, '').replace(',', '.'); else if (/^\d{1,3}(\.\d{3})+$/.test(t)) t = t.replace(/\./g, ''); return Number(t) || 0; };
  const marcado = (nome) => (document.querySelector(`[name="${nome}"]:checked`) || {}).value;
  const marcar = (nome, v) => { const c = document.querySelector(`[name="${nome}"][value="${v}"]`); if (c) c.checked = true; };

  // Sem área, a conta usa o tamanho que já foi testado com buscas reais.
  const TIPO = {
    casa: { nome: 'Casa', um: 'uma casa', uso: 'casa', area: 150, de: 'construído' }, apartamento: { nome: 'Apartamento', um: 'um apartamento', uso: 'apartamento', area: 75, de: 'privativo' },
    terreno: { nome: 'Lote', um: 'um lote', area: 360, de: 'de terreno' }, comercial: { nome: 'Loja', um: 'uma loja', uso: 'loja', area: 200, de: 'construído' }, galpao: { nome: 'Galpão', um: 'um galpão', uso: 'galpao', area: 500, de: 'construído' },
  };
  const MORAR = ['casa', 'apartamento'];
  function imovelDe({ tipo, bairro, area, terreno, acabamento, finalidade }) {
    const t = TIPO[tipo];
    return { cidade: 'Anápolis', bairro, tipo, finalidade, area: tipo === 'terreno' ? area : tipo === 'apartamento' || finalidade === 'aluguel' ? 0 : terreno || 0, frentes: [], endereco: '',
      partes: t.uso ? [{ nome: '', uso: t.uso, area }] : [], ...(MORAR.includes(tipo) ? { acabamento: acabamento || 'medio' } : {}) };
  }

  async function chamar(caminho, corpo) {
    const res = await fetch(caminho, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo) });
    const d = await res.json().catch(() => null);
    if (!d || d.error) throw new Error((d && d.error) || 'Erro de conexão. Tente de novo.');
    return d;
  }
  /** Procura uma vez. O que o app leu nos últimos 30 dias volta sem gasto. O desconto medido nos negócios do bairro entra como no Preço. */
  async function buscar(imovel) {
    const { amostras, desconto: d } = await chamar('/api/amostragem/buscar', { imovel });
    return { imovel: d && (imovel.descontoOferta == null || imovel.descontoOferta === '') ? { ...imovel, descontoOferta: d.pct, descontoMotivo: d.motivo } : imovel, amostras };
  }

  const aviso = (c) => `<div class="am-cliente ${c.pode ? 'sim' : 'nao'}" role="status"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${c.pode ? 'M5 12.5l4.5 4.5L19 7.5' : 'M12 5v8M12 18.5v.01'}"/></svg><div><b>${c.pode ? 'Pode ir para o cliente' : 'Ainda não mande ao cliente'}</b><p>${h(c.motivo)}</p></div></div>`;
  function mostrar(titulo, etiqueta, html) {
    abrirTelaResultado();
    $('result-title').textContent = titulo; $('result-tag').textContent = etiqueta;
    $('result-body').innerHTML = `<div class="px am sv">${html}</div>`;
  }
  async function copiar(texto, b) {
    if (navigator.share && ehCompacto()) { try { await navigator.share({ text: texto }); return; } catch (e) { if (e.name === 'AbortError') return; } }
    try { await navigator.clipboard.writeText(texto); const r = b.textContent; b.textContent = 'Copiado'; setTimeout(() => { b.textContent = r; }, 1800); } catch { avisar('Não consegui copiar. Segure o dedo no texto para copiar.'); }
  }

  // ── Valor do m² ──────────────────────────────────────────────────────────
  let M = null;
  function tipoM2() {
    const aluga = marcado('m2-finalidade') === 'aluguel', s = $('m2-tipo'), lote = s.querySelector('[value=terreno]');
    lote.hidden = lote.disabled = aluga;
    if (aluga && s.value === 'terreno') s.value = 'casa';
    $('m2-area').placeholder = `Em branco, uso ${n0(TIPO[s.value].area)} m²`;
  }
  async function valorM2(e) {
    e.preventDefault();
    if (busy) return;
    const tipo = $('m2-tipo').value, bairro = $('m2-bairro').value.trim(), informada = numero($('m2-area').value), finalidade = marcado('m2-finalidade');
    if (!bairro) { showError('Preencha o *bairro*.'); return; }
    const pedido = imovelDe({ tipo, bairro, area: informada || TIPO[tipo].area, finalidade });
    busy = true; $('btn-m2').disabled = true;
    showSpinner(`Procurando ${{ casa: 'casas', apartamento: 'apartamentos', terreno: 'lotes', comercial: 'lojas', galpao: 'galpões' }[tipo]} ${finalidade === 'aluguel' ? 'para alugar' : 'à venda'} em ${h(bairro)}…`);
    try {
      const { imovel: im, amostras } = await buscar(pedido), { resultado } = await chamar('/api/amostragem', { imovel: im, amostras });
      M = { im, amostras, r: resultado, informada };
      desenharM2();
    } catch (err) { showError(err.message); }
    finally { busy = false; $('btn-m2').disabled = false; }
  }
  function desenharM2() {
    const { im, r, informada } = M, t = TIPO[im.tipo], v = r.valor, aluga = im.finalidade === 'aluguel', area = im.tipo === 'terreno' ? im.area : im.partes[0].area, k = r.construido;
    const n = k ? k.n : r.contagem.usadas, noBairro = k && k.alvo ? k.noBairro : null, medio = MORAR.includes(im.tipo) ? ', acabamento médio' : '', onde = `${im.bairro}, ${im.cidade}`, cabeca = `<b>${t.nome} ${aluga ? 'para alugar' : 'à venda'}</b><br>${h(onde)}`;
    const cliente = r.cliente || { pode: false, motivo: 'Os anúncios não bastam para um preço.' }, mes = aluga ? ' por mês' : '';
    const ver = '<button type="button" class="btn btn-sec am-salvar" onclick="VALOR_M2.anuncios()">Ver os anúncios e a conta</button>';
    if (!v) { mostrar('Valor do m²', 'sem preço', `<div class="am-topo"><div class="am-onde">${cabeca}</div><div class="am-sem"><b>Ainda não dá para dar o valor do m²</b><span>${n ? `Só ${n} ${n === 1 ? 'anúncio parecido serviu' : 'anúncios parecidos serviram'}.` : 'Nenhum anúncio parecido serviu.'} Tente outro tamanho, ou inclua anúncios à mão.</span></div></div>${ver}`); return; }
    const por = (x) => m2(x / area), um = v.sugerido;
    M.texto = `${t.nome} ${aluga ? 'para alugar' : 'à venda'} em ${onde}: ${um ? `cerca de ${por(um)} por m² ${t.de}${mes}` : `de ${por(v.minimo)} a ${por(v.maximo)} por m² ${t.de}${mes}`}${um ? ` (de ${por(v.minimo)} a ${por(v.maximo)})` : ''}.\n\nConta feita com ${n} anúncios, para ${t.um} de ${n0(area)} m²${medio}. É estimativa por amostragem, não laudo.\n\nBens Imóveis Corporativos\n(62) 99973-9596`;
    mostrar('Valor do m²', aluga ? 'aluguel' : 'venda', `<div class="am-topo"><div class="am-onde">${cabeca}</div>
        <div class="am-preco${um ? '' : ' am-faixa'}">${um ? por(um) : `${por(v.minimo)} a ${por(v.maximo)}`}</div><div class="am-lbl">por m² ${t.de}${mes}</div>
        ${um ? `<div class="am-limites"><div><small>Mínimo</small><b>${por(v.minimo)}</b></div><div><small>Máximo</small><b>${por(v.maximo)}</b></div></div>` : ''}
        ${informada && um ? `<div class="sv-total"><span>Para os ${n0(area)} m²</span><b>${rs(um)}${mes}</b></div>` : ''}</div>
      ${aviso(cliente)}
      ${cliente.pode ? '<button type="button" class="btn-primary am-ir-pdf" onclick="VALOR_M2.copiar(this)">Enviar o texto pronto</button>' : ''}
      <p class="am-base">Conta feita com <b>${n} anúncios</b>${noBairro != null && noBairro < n ? `, ${noBairro} do bairro` : ''}, para ${t.um} de ${n0(area)} m²${medio}. ${informada ? '' : 'Com a área do imóvel, o valor fica mais certo.'}</p>
      ${ver}
      <button type="button" class="sv-subir" onclick="ESTUDO.doM2()"><span><b>Fazer o estudo detalhado</b><small>Para quem vai comprar, vender ou alugar este imóvel</small></span><i aria-hidden="true">›</i></button>`);
  }

  // ── Estudo detalhado ─────────────────────────────────────────────────────
  let trazido = null;      // anúncios que já vieram do Preço ou do m², para não procurar de novo
  // Venda e aluguel do mesmo imóvel têm a mesma assinatura. O terreno da casa só conta quando os dois lados o dizem.
  const assinatura = (im) => [im.tipo, im.bairro, im.tipo === 'terreno' ? im.area : '', (im.partes || []).map((p) => p.area).join('+'), im.acabamento || ''].join('|').toLowerCase();
  const PERGUNTA = { vender: ['Quanto pagou por ele (R$)', 'Para calcular o imposto sobre o lucro.'], comprar: ['Preço que estão pedindo (R$)', 'Para comparar com o bairro.'], inquilino: ['Aluguel que estão pedindo (R$)', 'Para comparar com o bairro.'] };
  function telaEstudo() {
    const quer = marcado('es-objetivo'), empresa = marcado('es-pessoa') === 'pj', aluga = quer === 'alugar', inquilino = aluga && marcado('es-lado') === 'inquilino', s = $('es-tipo'), lote = s.querySelector('[value=terreno]');
    $('es-lado-campo').hidden = !aluga;
    lote.hidden = lote.disabled = aluga;
    if (aluga && s.value === 'terreno') s.value = 'casa';
    const p = PERGUNTA[inquilino ? 'inquilino' : quer], t = s.value;
    $('es-valor-campo').hidden = !p || (quer === 'vender' && empresa);
    if (p) { $('es-valor-rotulo').textContent = p[0]; $('es-valor-nota').textContent = p[1]; }
    $('es-negocio').hidden = !(inquilino && empresa);
    $('es-area-rotulo').textContent = t === 'terreno' ? 'Área do lote (m²)' : t === 'apartamento' ? 'Área privativa (m²)' : 'Área construída (m²)';
    $('es-acab-campo').hidden = !MORAR.includes(t);
    $('es-terreno-campo').hidden = t !== 'casa' || inquilino;
  }
  async function montar(e) {
    e.preventDefault();
    if (busy) return;
    const objetivo = marcado('es-objetivo'), lado = marcado('es-lado'), pessoa = marcado('es-pessoa'), tipo = $('es-tipo').value, bairro = $('es-bairro').value.trim(), area = numero($('es-area').value);
    if (!bairro || !area) { showError('Preencha o *bairro* e a *área*. Pode ser aproximada.'); return; }
    const terreno = $('es-terreno-campo').hidden ? 0 : numero($('es-terreno').value), novo = (finalidade) => imovelDe({ tipo, bairro, area, terreno, acabamento: $('es-acabamento').value, finalidade });
    // O imóvel que veio do Preço traz rua, cidade e critérios: eles valem aqui também, senão o valor sairia outro.
    const mesmo = trazido && assinatura(trazido.imovel) === assinatura(novo('venda')) ? trazido.imovel : null;
    const im = (finalidade) => {
      const x = novo(finalidade);
      if (!mesmo) return x;
      return { ...mesmo, area: x.area, finalidade, ...(mesmo.finalidade === finalidade ? {} : { descontoOferta: '', descontoMotivo: '' }) };
    };
    const valor = $('es-valor-campo').hidden ? 0 : numero($('es-valor').value), inquilino = objetivo === 'alugar' && lado === 'inquilino';
    const dados = { ...(objetivo === 'vender' ? { pagou: valor } : { pedido: valor }), ...(inquilino && pessoa === 'pj' ? { faturamento: numero($('es-faturamento').value), ramo: $('es-ramo').value.trim() } : {}) };
    // Inquilino não precisa do preço de venda; lote não tem aluguel. O resto usa os dois.
    const quais = inquilino ? ['aluguel'] : tipo === 'terreno' ? ['venda'] : ['venda', 'aluguel'], principal = objetivo === 'alugar' ? 'aluguel' : 'venda';
    busy = true; $('btn-es').disabled = true;
    showSpinner(quais.length > 1 ? 'Procurando imóveis parecidos à venda e para alugar…' : quais[0] === 'aluguel' ? 'Procurando imóveis parecidos para alugar…' : 'Procurando lotes à venda…');
    try {
      const achados = {};
      const r = await Promise.allSettled(quais.map(async (f) => {
        const x = im(f);
        achados[f] = mesmo && mesmo.finalidade === f ? { imovel: x, amostras: trazido.amostras } : await buscar(x);
      }));
      // O preço de apoio pode faltar; o que responde à pergunta, não.
      const caiu = r[quais.indexOf(principal)];
      if (caiu.status === 'rejected') throw caiu.reason;
      const { estudo } = await chamar('/api/estudo', { objetivo, lado, pessoa, dados, ...achados });
      desenharEstudo(estudo, im(principal), achados[principal]);
    } catch (err) { showError(err.message); }
    finally { busy = false; $('btn-es').disabled = false; }
  }
  function desenharEstudo(s, im, base) {
    trazido = base;
    const area = im.tipo === 'terreno' ? im.area : im.partes[0].area, mes = s.mensal ? '<small>/mês</small>' : '';
    const quem = `${{ vender: 'Vender', comprar: 'Comprar', alugar: s.lado === 'inquilino' ? 'Alugar para usar' : 'Pôr para alugar' }[s.objetivo]}, ${s.pessoa === 'pj' ? 'empresa' : 'pessoa física'}`, onde = `<b>${quem}</b><br>${TIPO[im.tipo].nome} de ${n0(area)} m², ${h(im.bairro)}`;
    const ver = '<button type="button" class="btn btn-sec am-salvar" onclick="ESTUDO.anuncios()">Ver os anúncios e a conta</button>';
    if (!s.resposta) { mostrar('Estudo detalhado', 'sem resposta', `<div class="am-topo"><div class="am-onde">${onde}</div><div class="am-sem"><b>Ainda não dá para fazer este estudo</b><span>${h(s.motivo)}</span></div></div>${ver}`); return; }
    mostrar('Estudo detalhado', s.titulo, `<div class="am-topo"><div class="am-onde">${onde}</div>
        <div class="sv-rot">${h(s.resposta.rotulo)}</div><div class="am-preco">${rs(s.resposta.valor)}</div><div class="am-lbl">${h(s.resposta.frase)}</div>
        <div class="sv-dois">${s.numeros.map((x) => `<div><small>${h(x.rotulo)}</small><b>${rs(x.valor)}</b></div>`).join('')}</div></div>
      ${aviso(s)}
      ${s.secoes.map((x) => `<div class="px-sec sv-sec"><h3>${h(x.titulo)}</h3>${x.soEquipe ? '<p class="sv-equipe">Só para a equipe: este preço ainda não está firme.</p>' : ''}
        ${x.texto ? `<p class="sv-texto">${h(x.texto)}</p>` : ''}
        ${x.linhas ? `<table class="px-tbl am-passos"><tbody>${x.linhas.map((l) => `<tr${l.total ? ' class="am-total"' : ''}><td><b>${h(l.nome)}</b><small>${h(l.como)}</small></td><td class="r">${rs(l.valor)}</td></tr>`).join('')}</tbody></table>` : ''}
        ${x.nota ? `<p class="px-note">${h(x.nota)}</p>` : ''}</div>`).join('')}
      <div class="px-sec sv-sec"><h3>Antes de assinar</h3><ul class="sv-checar">${s.checar.map((x) => `<li>${h(x)}</li>`).join('')}</ul></div>
      ${ver}
      <p class="px-note">${h(s.limites)}</p>`.replace(/<\/b><\/div>/g, `${mes}</b></div>`));
  }

  /** Abre a conta inteira, com cada anúncio à vista, sem procurar de novo. */
  const abrirConta = (x) => { if (!x) return; switchTab('amostragem'); AMOSTRAGEM.abrir({ imovel: x.imovel, amostras: x.amostras }); };
  /** Leva o imóvel para o estudo, com os anúncios que já foram lidos. */
  function levar(x) {
    switchTab('estudo');
    if (!x) return;
    const im = x.imovel, tipo = im.tipo in TIPO ? im.tipo : 'casa', area = tipo === 'terreno' ? im.area : ((im.partes || [])[0] || {}).area;
    trazido = { imovel: { ...im, finalidade: im.finalidade || 'venda' }, amostras: x.amostras };
    $('es-tipo').value = tipo; $('es-bairro').value = im.bairro || ''; $('es-area').value = area ? String(area).replace('.', ',') : '';
    $('es-terreno').value = tipo === 'casa' && im.area ? String(im.area).replace('.', ',') : ''; $('es-acabamento').value = im.acabamento || 'medio';
    marcar('es-objetivo', im.finalidade === 'aluguel' ? 'alugar' : 'vender');
    telaEstudo();
  }

  window.VALOR_M2 = { calcular: valorM2, tela: tipoM2, copiar: (b) => copiar(M.texto, b), anuncios: () => abrirConta(M && { imovel: M.im, amostras: M.amostras }) };
  window.ESTUDO = { montar, tela: telaEstudo, anuncios: () => abrirConta(trazido), doPreco: () => levar(AMOSTRAGEM.dados()), doM2: () => levar(M && { imovel: M.im, amostras: M.amostras }) };
})();
