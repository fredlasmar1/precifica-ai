// ── Os dois serviços do app ────────────────────────────────────────────────
//   VALOR_M2  o valor simples do m², para venda ou aluguel
//   ESTUDO    o estudo detalhado, residencial ou comercial: vale a pena comprar, vender ou alugar?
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
  const DADOS = ['pedido', 'aluguelPedido', 'pagou', 'proposta', 'aluguelHoje', 'orcamento', 'renda', 'entrada', 'taxa', 'prazo', 'condominio', 'iptu', 'faturamento', 'ticket'];
  const CONTE = {
    comprar: 'O preço pedido dá a resposta. Entrada, juros e prazo vêm da simulação do banco e mostram se a parcela cabe.', vender: 'O aluguel que ele rende, ou renderia, diz se compensa mais ficar com o imóvel.',
    ponto: 'Com o preço e o aluguel que estão pedindo, a conta não depende dos anúncios.', inquilino: 'O app procura o mesmo imóvel em cada bairro.', dono: 'Para comparar com a venda.',
  };
  /** Qual das perguntas a tela está fazendo. */
  const caso = () => { const o = marcado('es-objetivo'); return o === 'alugar' ? (marcado('es-classe') === 'residencial' && marcado('es-lado') === 'inquilino' ? 'inquilino' : 'dono') : o; };
  function telaEstudo() {
    const comercial = marcado('es-classe') === 'comercial';
    $('es-op-ponto').hidden = !comercial; $('es-op-comprar').hidden = comercial;
    if (comercial && marcado('es-objetivo') === 'comprar') marcar('es-objetivo', 'ponto');
    if (!comercial && marcado('es-objetivo') === 'ponto') marcar('es-objetivo', 'comprar');
    const c = caso(), aluga = marcado('es-objetivo') === 'alugar', s = $('es-tipo');
    $('es-lado-campo').hidden = !aluga || comercial;
    $('es-alugar-nome').textContent = comercial ? 'Pôr para alugar' : 'Alugar';
    // Só os tipos da classe escolhida; lote não tem aluguel.
    for (const o of s.options) o.hidden = o.disabled = comercial !== ['comercial', 'galpao'].includes(o.value) || (o.value === 'terreno' && aluga);
    if (s.selectedOptions[0].disabled) s.value = comercial ? 'comercial' : 'casa';
    const t = s.value;
    document.querySelectorAll('.es-campos [data-es]').forEach((x) => { x.hidden = !x.dataset.es.split(' ').includes(c) || (t === 'terreno' && x.querySelector('#es-aluguelHoje') && c === 'vender'); });
    $('es-pagou').closest('.field').hidden = !['vender', 'dono'].includes(c) || marcado('es-pessoa') === 'pj';
    $('es-aluguelHoje-rotulo').textContent = c === 'vender' ? 'Aluguel que ele rende (R$)' : 'Aluguel que paga hoje (R$)';
    $('es-conte').textContent = CONTE[c];
    document.querySelector('.sv-conte').hidden = !document.querySelector('.es-campos [data-es]:not([hidden])');
    $('es-bairro-rotulo').textContent = c === 'inquilino' ? 'Bairros' : 'Bairro'; $('es-bairro-nota').hidden = c !== 'inquilino';
    $('es-bairro').placeholder = c === 'inquilino' ? 'Ex: Jundiaí, Maracanã, Vila Jaiara' : 'Ex: Jardim Europa';
    $('es-area-rotulo').textContent = t === 'terreno' ? 'Área do lote (m²)' : t === 'apartamento' ? 'Área privativa (m²)' : 'Área construída (m²)';
    $('es-acab-campo').hidden = !MORAR.includes(t);
    $('es-terreno-campo').hidden = t !== 'casa' || c === 'inquilino';
  }
  async function montar(e) {
    e.preventDefault();
    if (busy) return;
    const objetivo = marcado('es-objetivo'), c = caso(), lado = c === 'inquilino' ? 'inquilino' : 'dono', pessoa = marcado('es-pessoa'), tipo = $('es-tipo').value, area = numero($('es-area').value);
    const bairros = c === 'inquilino' ? [...new Set($('es-bairro').value.split(',').map((x) => x.trim()).filter(Boolean))] : [$('es-bairro').value.trim()], bairro = bairros[0];
    if (!bairro || !area) { showError('Preencha o *bairro* e a *área*. Pode ser aproximada.'); return; }
    if (bairros.length > 4) { showError('Compare até *quatro bairros* por vez.'); return; }
    const terreno = $('es-terreno-campo').hidden ? 0 : numero($('es-terreno').value), novo = (finalidade, b) => imovelDe({ tipo, bairro: b || bairro, area, terreno, acabamento: $('es-acabamento').value, finalidade });
    // O imóvel que veio do Preço traz rua, cidade e critérios: eles valem aqui também, senão o valor sairia outro.
    const mesmo = trazido && assinatura(trazido.imovel) === assinatura(novo('venda')) ? trazido.imovel : null;
    const im = (finalidade) => {
      const x = novo(finalidade);
      if (!mesmo) return x;
      return { ...mesmo, area: x.area, finalidade, ...(mesmo.finalidade === finalidade ? {} : { descontoOferta: '', descontoMotivo: '' }) };
    };
    const dados = Object.fromEntries(DADOS.filter((k) => !$('es-' + k).closest('.field').hidden).map((k) => [k, numero($('es-' + k).value)]).filter(([, v]) => v));
    if (c === 'ponto') dados.ramo = $('es-ramo').value.trim();
    // Quem vai morar não precisa do preço de venda; lote não tem aluguel. O resto usa os dois.
    const quais = c === 'inquilino' ? bairros : tipo === 'terreno' ? ['venda'] : ['venda', 'aluguel'], principal = objetivo === 'alugar' ? 'aluguel' : 'venda';
    busy = true; $('btn-es').disabled = true;
    showSpinner(c === 'inquilino' ? `Procurando o mesmo imóvel para alugar em ${bairros.length === 1 ? h(bairro) : `${bairros.length} bairros`}…` : quais.length > 1 ? 'Procurando imóveis parecidos à venda e para alugar…' : 'Procurando lotes à venda…');
    try {
      const achados = {};
      const r = await Promise.allSettled(quais.map(async (f) => {
        const x = c === 'inquilino' ? novo('aluguel', f) : im(f);
        achados[f] = mesmo && mesmo.finalidade === f ? { imovel: x, amostras: trazido.amostras } : await buscar(x);
      }));
      // O preço de apoio pode faltar; o que responde à pergunta, não. No ponto comercial, os preços pedidos bastam.
      const caiu = c === 'inquilino' ? (r.every((x) => x.status === 'rejected') ? r[0] : null) : r[quais.indexOf(principal)];
      if (caiu && caiu.status === 'rejected' && !(c === 'ponto' && dados.pedido && dados.aluguelPedido)) throw caiu.reason;
      const partes = c === 'inquilino' ? { bairros: bairros.map((b) => achados[b] || { imovel: novo('aluguel', b), amostras: [] }) } : achados;
      const { estudo } = await chamar('/api/estudo', { objetivo, lado, pessoa, dados, ...partes });
      const base = c === 'inquilino' ? achados[bairros.find((b) => achados[b])] : achados[principal] || achados.aluguel;
      desenharEstudo(estudo, c === 'inquilino' ? novo('aluguel') : im(principal), base, bairros);
    } catch (err) { showError(err.message); }
    finally { busy = false; $('btn-es').disabled = false; }
  }
  const SINAL = { sim: 'M5 12.5l4.5 4.5L19 7.5', nao: 'M6 6l12 12M18 6L6 18', depende: 'M12 5v8M12 18.5v.01' };
  const EM_TESTE = '<em>Só para a equipe: este preço ainda não está firme.</em>';
  function desenharSecao(x) {
    if (x.pendente) return `<div class="px-sec sv-sec"><h3>${h(x.titulo)}</h3><p class="sv-pend">${h(x.texto)}</p></div>`;
    const linhas = x.colunas ? `<table class="px-tbl am-passos sv-lado"><thead><tr><th></th>${x.colunas.map((c) => `<th>${h(c)}</th>`).join('')}</tr></thead><tbody>${x.linhas.map((l) => `<tr${l.total ? ' class="am-total"' : ''}><td><b>${h(l.nome)}</b></td>${l.valores.map((v) => `<td class="r">${v == null ? '' : rs(v)}</td>`).join('')}</tr>${l.como ? `<tr class="sv-como"><td colspan="3"><small>${h(l.como)}</small></td></tr>` : ''}`).join('')}</tbody></table>`
      : x.linhas ? `<table class="px-tbl am-passos"><tbody>${x.linhas.map((l) => `<tr${l.total ? ' class="am-total"' : ''}><td><b>${h(l.nome)}</b><small>${h(l.como)}</small></td><td class="r">${l.numero != null ? h(l.numero) : rs(l.valor)}</td></tr>`).join('')}</tbody></table>` : '';
    return `<div class="px-sec sv-sec"><h3>${h(x.titulo)}</h3>${x.soEquipe ? '<p class="sv-equipe">Só para a equipe: este preço ainda não está firme.</p>' : ''}${x.texto ? `<p class="sv-texto">${h(x.texto)}</p>` : ''}${linhas}
      ${x.visita && x.visita.length ? `<ul class="sv-lista">${x.visita.map((c) => `<li><b>${h(c.nome)}</b>${c.distancia ? `, a ${n0(c.distancia)} m` : ''}${c.obs ? `. ${h(c.obs)}` : ''}</li>`).join('')}</ul><p class="px-note">${h(x.fonte)}</p>` : ''}
      ${x.soTela && x.soTela.length ? `<ul class="sv-lista">${x.soTela.map((c) => `<li>${h(c.nome)}${c.nota ? `, nota ${c.nota.toLocaleString('pt-BR')}` : ''}</li>`).join('')}</ul><p class="px-note">Google Maps. Os nomes ficam só na tela e não vão ao PDF.</p>` : ''}${x.nota ? `<p class="px-note">${h(x.nota)}</p>` : ''}</div>`;
  }
  function desenharEstudo(s, im, base, bairros) {
    trazido = base;
    const area = im.tipo === 'terreno' ? im.area : im.partes[0].area, mes = s.mensal ? '<small>/mês</small>' : '';
    const onde = `<b>${TIPO[im.tipo].nome} de ${n0(area)} m²</b><br>${h(bairros.join(', '))}, ${s.pessoa === 'pj' ? 'empresa' : 'pessoa física'}`;
    const ver = base ? '<button type="button" class="btn btn-sec am-salvar" onclick="ESTUDO.anuncios()">Ver os anúncios e a conta</button>' : '';
    if (!s.resposta) { mostrar('Estudo detalhado', 'sem resposta', `<div class="am-topo"><div class="am-onde">${onde}</div><div class="am-sem"><b>Ainda não dá para fazer este estudo</b><span>${h(s.motivo)}</span></div></div>${ver}`); return; }
    const v = s.veredito, valor = (x) => `<b>${rs(x)}${mes}</b>`;
    mostrar('Estudo detalhado', s.classe, `<div class="am-topo"><div class="am-onde">${onde}</div>
        <div class="sv-perg">${h(s.pergunta)}</div><div class="sv-resp">${h(v.resposta).replace(/R\$ /g, 'R$$&nbsp;')}</div><p class="sv-frase">${h(v.frase)}</p>
        <div class="sv-chave"><span>${h(s.resposta.rotulo)}</span>${valor(s.resposta.valor)}</div>
        <div class="sv-dois">${s.numeros.map((x) => `<div><small>${h(x.rotulo)}</small>${valor(x.valor)}</div>`).join('')}</div>
        ${v.certeza === 'indicio' ? '<p class="sv-indicio"><b>É um indício, não a resposta final.</b> Os preços usados ainda não estão firmes.</p>' : v.indicio ? `<p class="sv-indicio"><b>Só para a equipe, um indício:</b> ${h(v.indicio)}</p>` : ''}</div>
      ${aviso(s)}
      ${v.contas.length ? `<ul class="sv-contas">${v.contas.map((x) => `<li class="${x.tom}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${SINAL[x.tom]}"/></svg><b>${h(x.nome)}</b><p>${h(x.texto)}</p>${x.soEquipe && x.nome !== 'Concorrentes' ? EM_TESTE : ''}</li>`).join('')}</ul>` : ''}
      ${s.secoes.map(desenharSecao).join('')}
      <div class="px-sec sv-sec"><h3>Antes de assinar</h3><ul class="sv-checar">${s.checar.map((x) => `<li>${h(x)}</li>`).join('')}</ul></div>
      ${ver}
      <p class="px-note">${h(s.limites)}</p>`);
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
    marcar('es-classe', ['comercial', 'galpao'].includes(tipo) ? 'comercial' : 'residencial'); marcar('es-lado', 'dono');
    marcar('es-objetivo', im.finalidade === 'aluguel' ? 'alugar' : 'vender');
    telaEstudo();
  }

  window.VALOR_M2 = { calcular: valorM2, tela: tipoM2, copiar: (b) => copiar(M.texto, b), anuncios: () => abrirConta(M && { imovel: M.im, amostras: M.amostras }) };
  window.ESTUDO = { montar, tela: telaEstudo, anuncios: () => abrirConta(trazido), doPreco: () => levar(AMOSTRAGEM.dados()), doM2: () => levar(M && { imovel: M.im, amostras: M.amostras }) };
})();
