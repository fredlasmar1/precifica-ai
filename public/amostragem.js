// ── Amostragem: preço de área grande com cada amostra à vista ─────────────
// A tela guarda o imóvel e a lista de amostras; o servidor só busca e calcula.
// Cada mudança (tirar, confirmar, incluir) recalcula na hora. O trabalho fica
// salvo neste aparelho até começar outro, para não se perder se o app fechar.
(function () {
  const GUARDA = 'pa_amostragem';
  const $ = (id) => document.getElementById(id);
  const h = (t) => String(t == null ? '' : t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const n0 = (v) => Math.round(Number(v) || 0).toLocaleString('pt-BR');
  const rs = (v) => 'R$ ' + n0(v);
  const total = (v) => (v >= 1e6 ? 'R$ ' + (v / 1e6).toLocaleString('pt-BR', { maximumFractionDigits: 2 }) + ' mi' : rs(v));
  const sinal = (p) => (p > 0 ? '+' : '') + String(p).replace('.', ',') + '%';

  let E = { imovel: null, amostras: [], fontes: [], r: null };
  let pedido = 0, abertas = new Set(), formAberto = false;
  let pdf = { estudo: '', cliente: '', arquivo: null };

  // Aceita "4.900,50", "4900.5" e "4900".
  function numero(t) {
    t = String(t || '').replace(/[^\d.,]/g, '');
    if (t.includes(',')) t = t.replace(/\./g, '').replace(',', '.');
    else if (/^\d{1,3}(\.\d{3})+$/.test(t)) t = t.replace(/\./g, '');
    return Number(t) || 0;
  }

  function guardar() {
    try { localStorage.setItem(GUARDA, JSON.stringify({ imovel: E.imovel, amostras: E.amostras, fontes: E.fontes })); } catch {}
  }
  function lerGuarda() {
    try { const g = JSON.parse(localStorage.getItem(GUARDA)); return g && g.imovel && Array.isArray(g.amostras) ? g : null; } catch { return null; }
  }

  // [campo da tela, nome no imóvel, tipo]. Porcentagem em branco usa o padrão do servidor; zero é zero.
  const CAMPOS = [['am-cidade', 'cidade', 'texto'], ['am-bairro', 'bairro', 'texto'], ['am-area', 'area', 'num'],
    ['am-desconto', 'descontoOferta', 'pct'], ['am-ajuste', 'ajusteImovel', 'pct'], ['am-ajuste-motivo', 'ajusteMotivo', 'texto'], ['am-sem-rua', 'pgvSemRua', 'num'],
    ['am-c-lojas', 'areaLojas', 'num'], ['am-c-galpoes', 'areaGalpoes', 'num'], ['am-c-resta', 'restaConstrucao', 'pct'], ['am-construcoes', 'valorConstrucoes', 'num'],
    ['am-aluguel', 'aluguel', 'num'], ['am-vacancia', 'vacancia', 'pct'], ['am-taxa', 'taxa', 'pct']];
  // "Terreno e construções" compara por terreno e soma o que está em pé.
  const tipoTela = () => {
    const b = $('am-base').value;
    $('am-pred').hidden = b !== 'conjunto';
    $('am-frentes').hidden = $('am-mais-frente').hidden = b === 'construida';
  };

  function linhaFrente(f = {}) {
    const d = document.createElement('div');
    d.className = 'row am-frente';
    d.innerHTML = `<div class="field"><label>Rua da frente</label><input data-f="rua" autocomplete="off" placeholder="Nome da rua" value="${h(f.rua || '')}" /></div>
      <div class="field"><label>Medida (m)</label><input data-f="medida" inputmode="decimal" autocomplete="off" value="${f.medida ? h(String(f.medida).replace('.', ',')) : ''}" /></div>`;
    return d;
  }
  const porFrentes = (lista) => $('am-frentes').replaceChildren(...(lista && lista.length ? lista : [{}]).map(linhaFrente));
  const lerFrentes = () => [...$('am-frentes').children].map((d) => ({
    rua: d.querySelector('[data-f=rua]').value.trim(), medida: numero(d.querySelector('[data-f=medida]').value),
  })).filter((f) => f.rua);

  function lerForm() {
    const im = {}, base = $('am-base').value;
    for (const [id, k, tipo] of CAMPOS) {
      const v = $(id).value.trim();
      im[k] = tipo === 'texto' ? v : tipo === 'pct' && v === '' ? '' : (/^[-−]/.test(v) ? -1 : 1) * numero(v);
    }
    im.cidade = im.cidade || 'Anápolis';
    im.base = base === 'construida' ? 'construida' : 'terreno';
    im.comConstrucoes = base === 'conjunto';
    im.aluguelEstimado = $('am-aluguel-tipo').value === 'estimado';
    im.frentes = base === 'construida' ? [] : lerFrentes();
    im.endereco = im.frentes.map((f) => f.rua).join(' × ');
    return im;
  }
  function preencherForm(im) {
    for (const [id, k, tipo] of CAMPOS) {
      const x = im[k];
      $(id).value = x == null || x === '' || (x === 0 && tipo !== 'pct') ? '' : typeof x === 'number' ? String(x).replace('.', ',') : x;
    }
    $('am-base').value = im.base === 'construida' ? 'construida' : im.comConstrucoes ? 'conjunto' : 'terreno';
    $('am-aluguel-tipo').value = im.aluguelEstimado ? 'estimado' : 'pago';
    porFrentes(im.frentes && im.frentes.length ? im.frentes : im.endereco ? [{ rua: im.endereco }] : []);
    tipoTela();
  }

  async function chamar(caminho, corpo) {
    const res = await fetch(caminho, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo) });
    const d = await res.json().catch(() => null);
    if (!d || d.error) throw new Error((d && d.error) || 'Erro de conexão. Tente de novo.');
    return d;
  }

  function pronto() {
    const im = lerForm();
    if (!im.bairro || !im.area) { showError('Preencha o *bairro* e a *área*.'); return null; }
    // Outro imóvel começa do zero: amostra de um bairro não serve para o outro.
    const outro = E.imovel && (E.imovel.bairro !== im.bairro || E.imovel.cidade !== im.cidade || E.imovel.base !== im.base);
    if (outro) { E.amostras = []; E.fontes = []; abertas = new Set(); }
    if (!outro && E.imovel && E.imovel.descontoMotivo && im.descontoOferta === E.imovel.descontoOferta) im.descontoMotivo = E.imovel.descontoMotivo;
    if (!outro && E.imovel && E.imovel.area === im.area && E.imovel.endereco === im.endereco) im.descricao = E.imovel.descricao;
    E.imovel = im;
    return im;
  }

  // Uma página de lista traz vários anúncios com o mesmo link.
  const chave = (a) => (a.url && !a.paginaLista ? a.url : `${a.url || ''}|${a.area}|${a.preco}`);

  async function buscar(e) {
    if (e) e.preventDefault();
    if (busy) return;
    const im = pronto();
    if (!im) return;
    busy = true; $('btn-am').disabled = true;
    showSpinner('Procurando negócios fechados e anúncios de áreas parecidas…');
    try {
      const d = await chamar('/api/amostragem/buscar', { imovel: im });
      const minhas = E.amostras.filter((a) => a.origem === 'manual');
      // O que você já tinha tirado ou confirmado continua assim numa nova busca.
      const antes = new Map(E.amostras.map((a) => [chave(a), a]));
      const novas = d.amostras.map((a) => {
        const v = antes.get(chave(a));
        return v ? { ...a, ignorar: v.ignorar, confirmada: v.confirmada, endereco: v.endereco || a.endereco, valorConstrucao: v.valorConstrucao || a.valorConstrucao } : a;
      });
      E.amostras = minhas.concat(novas);
      E.fontes = d.fontes || []; E.guardada = d.guardada === true;
      if (d.desconto && im.descontoOferta === '') { im.descontoOferta = d.desconto.pct; im.descontoMotivo = d.desconto.motivo; preencherForm(im); }
      await recalcular();
    } catch (err) {
      E.fontes = [{ nome: 'Busca', ok: false, n: 0, motivo: err.message }];
      await recalcular();
    } finally { busy = false; $('btn-am').disabled = false; }
  }

  async function aMao() {
    if (!pronto()) return;
    formAberto = true;
    await recalcular();
    const f = $('am-novo');
    if (f) f.scrollIntoView({ block: 'start' });
  }

  async function recalcular() {
    const vez = ++pedido;
    guardar();
    try {
      const d = await chamar('/api/amostragem', { imovel: E.imovel, amostras: E.amostras });
      if (vez !== pedido) return;      // já houve outra mudança: esta resposta é velha
      E.r = d.resultado;
      desenhar();
    } catch (err) { if (vez === pedido) showError(err.message); }
  }

  const NIVEL = {
    alta: ['bom', 'Confiança alta'], media: ['medio', 'Confiança média'],
    baixa: ['medio', 'Confiança baixa'], insuficiente: ['alto', 'Amostra insuficiente'],
  };

  function destaque(r) {
    const im = r.imovel, v = r.valor, tudo = !!(r.conjunto && r.conjunto.valor);
    if (!v) {
      return `<div class="am-sem"><b>Ainda não dá para dar um preço</b>${r.observado
        ? `<span>As amostras que servem pedem de ${rs(r.observado.minimo)} a ${rs(r.observado.maximo)} por m², antes dos ajustes. Isso não é avaliação.</span>` : ''}</div>`;
    }
    const m = tudo ? { minimo: v.minimo / im.area, sugerido: v.sugerido / im.area, maximo: v.maximo / im.area } : r.m2;
    const oQue = tudo ? 'terreno e construções' : im.base === 'construida' ? 'área construída' : 'só o terreno';
    return `<div class="px-hero"><div class="lbl">${v.sugerido ? 'Preço sugerido' : 'Faixa de preço'}, ${oQue}</div>
      <div class="val${v.sugerido ? '' : ' am-faixa'}">${v.sugerido ? total(v.sugerido) : `${total(v.minimo)} a ${total(v.maximo)}`}</div>
      <div class="rng">${v.sugerido ? `${rs(m.sugerido)} por m²` : `${rs(m.minimo)} a ${rs(m.maximo)} por m²`} em ${n0(im.area)} m²</div>
      ${v.sugerido ? `<div class="am-tres"><div><small>Baixo</small><b>${total(v.minimo)}</b></div><div><small>Alto</small><b>${total(v.maximo)}</b></div></div>` : ''}</div>`;
  }

  /** As contas do conjunto, uma por linha, com o terreno separado. */
  function contas(r) {
    const c = r.conjunto, t = r.terreno;
    if (!c) return '';
    return `<div class="px-sec"><h3>Como chegou aqui</h3><table class="px-tbl am-passos"><tbody>
        ${c.contas.map((x) => `<tr><td><b>${h(x.nome)}</b><small>${h(x.como)}</small></td><td class="r">${total(x.valor)}</td></tr>`).join('')}
        ${t ? `<tr><td><b>Só o terreno</b><small>${t.sugerido ? `De ${total(t.minimo)} a ${total(t.maximo)}.` : 'Só a faixa.'}</small></td><td class="r">${t.sugerido ? total(t.sugerido) : `${total(t.minimo)} a ${total(t.maximo)}`}</td></tr>` : ''}</tbody></table>
      ${c.valor ? '<p class="px-note">O preço sugerido é a média das contas. A faixa vai da menor à maior.</p>' : '<p class="px-note">Com uma conta só não dá para fechar o preço com as construções.</p>'}
      ${c.falta.length ? `<div class="px-aviso">Para completar, informe ${h(c.falta.join(' e '))}.</div>` : ''}</div>`;
  }

  /** O que é julgamento fica escrito, para ser visto e trocado. */
  function criterios(r) {
    const im = r.imovel, l = [];
    if (im.base === 'terreno' && im.pgv && im.pgv.valor) {
      const f = im.frentes.filter((x) => x.pgv);
      l.push(im.pgv.porRua ? `Valor da rua: ${rs(im.pgv.valor)} por m² na planta da Prefeitura${f.length > 1 ? `, média de ${f.map((x) => `${h(x.rua)} (${rs(x.pgv)})`).join(', ')}` : ''}.`
        : `Valor do bairro na planta da Prefeitura: ${rs(im.pgv.valor)} por m². ${im.frentes.length ? 'Não achei a sua rua na lista.' : 'Informe a rua para acertar o local.'}`);
      const sem = im.frentes.filter((x) => !x.pgv);
      if (im.pgv.porRua && sem.length) l.push(`Fora da média, por não estar na lista: ${sem.map((x) => h(x.rua)).join(', ')}.`);
    }
    if (im.ajusteImovel) l.push(`Seu imóvel: ${sinal(im.ajusteImovel)}${im.ajusteMotivo ? ` por ${h(im.ajusteMotivo)}` : ''}.`);
    l.push(`Preço pedido: ${sinal(-Math.round(im.descontoOferta * 1000) / 10)} até fechar.`);
    if (im.comConstrucoes) {
      if (!im.construcoes.valor && (im.construcoes.lojas || im.construcoes.galpoes)) l.push(`Construções: valem ${n0(im.construcoes.resta)}% do custo de fazer novas.`);
      if (im.renda.aluguel) l.push(`Aluguel: ${n0(im.renda.vacancia)}% do tempo vago e renda de ${String(im.renda.taxa).replace('.', ',')}% ao ano.`);
    }
    return `<div class="px-sec"><h3>Critérios usados</h3><ul class="px-list">${l.map((x) => `<li>${x}</li>`).join('')}</ul>
      <button type="button" class="btn btn-sec am-salvar" onclick="AMOSTRAGEM.criterios()">Trocar os critérios</button></div>`;
  }

  const quando = (d) => { const p = String(d || '').split('-'); return p.length === 3 ? `${p[2]}/${p[1]}/${p[0]}` : 'sem data'; };

  function cartao(a, dentro) {
    const onde = [a.endereco, a.bairro].filter(Boolean).join(', ') || 'Local não informado';
    const acao = dentro ? ['tirar', 'Tirar da conta']
      : a.ignorar ? ['voltar', 'Usar de novo']
        : a.semProva && !a.confirmada ? ['confirmar', 'Conferi, existe'] : null;
    const passos = dentro ? `<table class="px-tbl am-passos"><tbody>
        <tr><td>Preço da amostra</td><td class="r"></td><td class="r">${rs(a.m2Bruto)}</td></tr>
        ${a.passos.map((p) => `<tr><td><b>${h(p.nome)}</b><small>${h(p.motivo)}</small></td><td class="r">${p.pct ? sinal(p.pct) : '0%'}</td><td class="r">${rs(p.para)}</td></tr>`).join('')}
        <tr class="tot"><td>Vale para o seu imóvel</td><td class="r"></td><td class="r">${rs(a.m2Ajustado)}</td></tr></tbody></table>` : '';
    return `<details class="am-item" data-id="${h(a.id)}"${abertas.has(a.id) ? ' open' : ''}>
      <summary><span class="am-tx"><b>${n0(a.area)} m² por ${total(a.preco)}</b><small>${h(onde)}</small>
        ${dentro ? '' : `<small class="am-motivo">${h(a.motivo)}</small>`}</span>
        <span class="am-v"><b>${dentro ? rs(a.m2Ajustado) : a.m2Bruto ? rs(a.m2Bruto) : ''}</b><small>${dentro ? 'por m², ajustado' : a.m2Bruto ? 'por m²' : ''}</small></span></summary>
      <div class="am-in"><div class="am-fonte"><span class="am-selo${a.natureza === 'fechado' ? ' ok' : ''}">${a.natureza === 'fechado' ? 'Fechado' : 'Pedido'}</span>
        ${a.url ? `<a href="${h(a.url)}" target="_blank" rel="noopener noreferrer">${h(a.fonte)}</a>` : h(a.fonte)} · ${quando(a.data)}</div>
        ${passos}
        ${E.imovel.base === 'terreno' && !a.ignorar ? `<div class="am-corrige"><div class="field"><label>Rua da amostra</label><input data-c="endereco" value="${h(a.endereco)}" autocomplete="off" placeholder="${a.ruaIncerta ? 'O anúncio não diz' : ''}" /></div>
          ${a.temConstrucao ? `<div class="field"><label>Valor da construção (R$)</label><input data-c="valorConstrucao" inputmode="decimal" value="${a.valorConstrucao ? n0(a.valorConstrucao) : ''}" autocomplete="off" /></div>` : ''}</div>` : ''}
        <div class="am-acoes">${acao ? `<button type="button" class="btn btn-sec btn-sm" data-acao="${acao[0]}">${acao[1]}</button>` : ''}${a.origem === 'manual' ? '<button type="button" class="btn btn-ghost btn-sm danger" data-acao="apagar">Apagar</button>' : ''}</div></div>
    </details>`;
  }

  function formNovo() {
    const terreno = E.imovel.base !== 'construida';
    return `<form id="am-novo" class="am-novo" onsubmit="AMOSTRAGEM.incluir(event)"><h3>Nova amostra</h3>
      <div class="row"><div class="field"><label>${terreno ? 'Área do terreno (m²)' : 'Área construída (m²)'}</label><input id="an-area" inputmode="decimal" placeholder="2.500" autocomplete="off" /></div>
        <div class="field"><label>Preço (R$)</label><input id="an-preco" inputmode="decimal" placeholder="3.200.000" autocomplete="off" /></div></div>
      <div class="row"><div class="field"><label>O preço é</label><select id="an-natureza"><option value="pedido">Pedido</option><option value="fechado">Fechado</option></select></div>
        <div class="field"><label>Bairro</label><input id="an-bairro" value="${h(E.imovel.bairro)}" /></div></div>
      <div class="field"><label>Endereço</label><input id="an-endereco" placeholder="Rua e número ou referência" /></div>
      ${terreno ? '<div class="field"><label>Valor da construção (R$) <span class="opt">Só se tiver prédio em cima. Sai do preço para sobrar o terreno.</span></label><input id="an-construcao" inputmode="decimal" /></div>' : ''}
      <div class="row"><div class="field"><label>Data</label><input id="an-data" type="date" /></div>
        <div class="field"><label>Quem informou</label><input id="an-fonte" placeholder="Corretor, dono, link" /></div></div>
      <button class="btn-primary" type="submit">Incluir na conta</button>
      <button class="btn btn-ghost am-cancela" type="button" onclick="AMOSTRAGEM.fechar()">Cancelar</button></form>`;
  }

  /** Dois papéis do mesmo estudo. A assinatura nunca fica lembrada: é marcada em cada PDF. */
  function papel(r) {
    if (!r.valor) return '';
    const estudo = [E.imovel.bairro, E.imovel.area, r.imovel.endereco].join('|');
    pdf = { estudo, cliente: pdf.estudo === estudo ? pdf.cliente : '', arquivo: null };
    return `<div class="px-sec am-pdf"><h3>PDF com a marca da Bens</h3>
      <div class="field"><label>Nome do cliente <span class="opt">Opcional.</span></label><input id="am-pdf-cliente" maxlength="80" autocomplete="off" value="${h(pdf.cliente)}" /></div>
      <div class="field"><label>O que há no imóvel <span class="opt">Opcional. Sai na página do imóvel.</span></label><textarea id="am-pdf-descricao" rows="3" maxlength="400" placeholder="Esquina com prédio de três andares, lojas no térreo e galpão nos fundos.">${h(E.imovel.descricao || '')}</textarea></div>
      <label class="am-assina"><input type="checkbox" id="am-pdf-assina" /> Pôr minha assinatura</label>
      <div class="am-dois"><button type="button" class="btn btn-sec" onclick="AMOSTRAGEM.pdf('cliente', this)">PDF do cliente</button>
        <button type="button" class="btn btn-sec" onclick="AMOSTRAGEM.pdf('tecnica', this)">PDF técnico</button></div>
      <div id="am-pdf-pronto" aria-live="polite"></div></div>`;
  }

  async function gerarPdf(versao, b) {
    const rotulo = b.textContent, aviso = $('am-pdf-pronto');
    pdf.cliente = $('am-pdf-cliente').value.trim(); pdf.arquivo = null;
    const assinar = $('am-pdf-assina').checked;
    b.disabled = true; b.textContent = 'Gerando'; aviso.textContent = '';
    try {
      const res = await fetch('/api/relatorio-amostragem', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ imovel: E.imovel, amostras: E.amostras, versao, cliente: pdf.cliente, assinar }) });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Não consegui gerar o PDF.');
      const nome = `estudo-de-valor-${versao}-${E.imovel.bairro}.pdf`.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9.]+/g, '-');
      pdf.arquivo = new File([await res.blob()], nome, { type: 'application/pdf' });
      $('am-pdf-assina').checked = false;
      // O iPhone só abre o menu de envio num toque novo, por isso há um segundo botão.
      aviso.innerHTML = `<button type="button" class="btn-primary" onclick="AMOSTRAGEM.enviarPdf()">${podeEnviar() ? 'Enviar ou salvar' : 'Baixar'} o PDF ${versao === 'tecnica' ? 'técnico' : 'do cliente'}${assinar ? ', assinado' : ''}</button>`;
    } catch (err) { aviso.innerHTML = `<div class="px-aviso">${h(err.message)}</div>`; }
    b.disabled = false; b.textContent = rotulo;
  }
  const podeEnviar = () => !!(pdf.arquivo && navigator.canShare && navigator.canShare({ files: [pdf.arquivo] }));

  async function enviarPdf() {
    if (!pdf.arquivo) return;
    if (podeEnviar()) {
      try { await navigator.share({ files: [pdf.arquivo] }); return; } catch (e) { if (e.name === 'AbortError') return; }
    }
    const url = URL.createObjectURL(pdf.arquivo), a = document.createElement('a');
    a.href = url; a.download = pdf.arquivo.name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }

  function desenhar() {
    const r = E.r, im = r.imovel, [cor, nivel] = NIVEL[r.confianca];
    // Redesenhar a lista não pode apagar uma amostra que está sendo digitada.
    const digitado = {};
    if ($('am-pdf-cliente')) pdf.cliente = $('am-pdf-cliente').value;
    if ($('am-novo')) $('am-novo').querySelectorAll('input,select').forEach((c) => { digitado[c.id] = c.value; });
    abrirTelaResultado();
    $('result-tag').textContent = nivel;
    const ok = E.fontes.filter((f) => f.ok), fora = E.fontes.filter((f) => !f.ok);
    $('result-body').innerHTML = `<div class="px am">
      <div class="am-onde"><b>${n0(im.area)} m²</b> ${im.base === 'construida' ? 'construídos' : 'de terreno'} · ${h([im.endereco, im.bairro, im.cidade].filter(Boolean).join(', '))}</div>
      ${destaque(r)}
      <div class="lx-verd ${cor} am-nivel">${nivel}</div>
      <p class="am-base">${r.contagem.usadas} ${r.contagem.usadas === 1 ? 'amostra na conta' : 'amostras na conta'}, ${r.contagem.parecidas} de porte parecido e ${r.contagem.fechadas} de negócio fechado.</p>
      ${r.falta.length ? `<div class="px-aviso"><b>O que falta</b><ul class="px-list">${r.falta.map((f) => `<li>${h(f)}</li>`).join('')}</ul></div>` : ''}
      ${fora.length ? `<div class="am-fontes">${fora.map((f) => `${h(f.nome)}: ${h(f.motivo)}.`).join('<br>')}<br><button class="link" type="button" onclick="switchTab('fontes')">Ver fontes</button></div>` : ''}
      ${contas(r)}
      ${papel(r)}
      ${formAberto ? formNovo() : '<button type="button" class="btn-primary am-mais" onclick="AMOSTRAGEM.novo()">Incluir amostra à mão</button>'}
      <div class="px-sec"><h3>Na conta <span class="n">${r.usadas.length}</span></h3>${r.usadas.map((a) => cartao(a, true)).join('') || '<div class="ini-vazio">Nenhuma amostra serviu ainda.</div>'}</div>
      ${r.fora.length ? `<div class="px-sec"><h3>Ficaram de fora <span class="n">${r.fora.length}</span></h3>${r.fora.map((a) => cartao(a, false)).join('')}</div>` : ''}
      ${criterios(r)}
      ${ok.length ? `<p class="px-note">Busca: ${ok.map((f) => `${h(f.nome).toLowerCase()} (${f.n}${f.nota ? `, ${h(f.nota)}` : ''})`).join(', ')}.${E.guardada ? ' Os anúncios ficaram guardados com os links, em Buscas guardadas.' : ''}</p>` : ''}
      <p class="px-note">${h(r.metodo)}</p>
      ${E.amostras.length ? '<button type="button" class="btn btn-sec am-salvar" id="am-salvar" onclick="AMOSTRAGEM.salvar()">Guardar no Histórico</button>' : ''}</div>`;
    for (const [id, v] of Object.entries(digitado)) if ($(id)) $(id).value = v;
  }

  document.addEventListener('toggle', (e) => {
    const id = e.target.classList && e.target.classList.contains('am-item') && e.target.dataset.id;
    if (id) { if (e.target.open) abertas.add(id); else abertas.delete(id); }
  }, true);

  document.addEventListener('click', (e) => {
    const b = e.target.closest && e.target.closest('.am [data-acao]');
    if (!b) return;
    const id = b.closest('.am-item').dataset.id, a = E.amostras.find((x) => x.id === id);
    if (!a) return;
    if (b.dataset.acao === 'tirar') a.ignorar = true;
    if (b.dataset.acao === 'voltar') a.ignorar = false;
    if (b.dataset.acao === 'confirmar') a.confirmada = true;
    if (b.dataset.acao === 'apagar') E.amostras = E.amostras.filter((x) => x !== a);
    abertas.delete(id);
    recalcular();
  });

  // A descrição fica com o imóvel enquanto é digitada, para não se perder num recálculo.
  document.addEventListener('input', (e) => {
    if (e.target.id === 'am-pdf-descricao') { E.imovel.descricao = e.target.value.trim(); guardar(); }
  });

  // Corrigir a rua ou o valor da construção de uma amostra refaz a conta.
  document.addEventListener('change', (e) => {
    const k = e.target.dataset && e.target.dataset.c;
    if (!k || !e.target.closest('.am-corrige')) return;
    const a = E.amostras.find((x) => x.id === e.target.closest('.am-item').dataset.id);
    if (!a) return;
    a[k] = k === 'endereco' ? e.target.value.trim() : numero(e.target.value);
    recalcular();
  });

  function incluir(e) {
    e.preventDefault();
    const v = (id) => ($(id) ? $(id).value.trim() : '');
    const area = numero(v('an-area')), preco = numero(v('an-preco')), constr = numero(v('an-construcao'));
    if (!area || !preco) { avisar('Preencha a área e o preço da amostra.'); return; }
    const fonte = v('an-fonte'), link = /^https?:\/\//i.test(fonte);
    E.amostras.unshift({
      id: 'm' + Date.now().toString(36), origem: 'manual', area, preco, natureza: v('an-natureza'), bairro: v('an-bairro') || E.imovel.bairro,
      cidade: E.imovel.cidade, endereco: v('an-endereco'), data: v('an-data') || null, url: link ? fonte : null,
      fonte: link ? fonte.replace(/^https?:\/\/(www\.)?/i, '').split('/')[0] : fonte || 'incluída por você',
      temConstrucao: constr > 0, valorConstrucao: constr,
    });
    formAberto = false;
    // Tira o formulário da tela antes de redesenhar, senão os campos voltam cheios.
    $('am-novo').remove();
    recalcular().then(() => { if (ehCompacto()) window.scrollTo(0, 0); });
  }

  /** As buscas ficam no servidor: a equipe inteira confere os mesmos anúncios. */
  async function listarBuscas() {
    const box = $('am-buscas'), l = $('am-buscas-lista');
    try {
      const d = await (await fetch('/api/amostragem/buscas')).json();
      if (!Array.isArray(d) || !d.length) { box.hidden = true; return; }
      box.hidden = false;
      l.innerHTML = d.map((b) => `<button type="button" class="am-busca" data-busca="${Number(b.id)}"><span><b>${n0(b.area)} m², ${h(b.bairro)}</b><small>${h(new Date(b.criado_em).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }))}</small></span><small>${n0(b.anuncios)} ${Number(b.anuncios) === 1 ? 'anúncio' : 'anúncios'}</small></button>`).join('');
    } catch { box.hidden = true; }
  }
  async function abrirBusca(id) {
    if (busy) return;
    busy = true;
    showSpinner('Abrindo a busca guardada…');
    try {
      const d = await (await fetch('/api/amostragem/buscas/' + id)).json();
      if (d.error) throw new Error(d.error);
      await window.AMOSTRAGEM.abrir({ imovel: d.imovel, amostras: d.amostras });
      E.fontes = d.fontes || []; guardar(); if (E.r) desenhar();
    } catch (err) { showError(err.message || 'Erro de conexão. Tente de novo.'); }
    finally { busy = false; }
  }
  document.addEventListener('click', (e) => {
    const b = e.target.closest && e.target.closest('[data-busca]');
    if (b) abrirBusca(b.dataset.busca);
  });

  async function salvar() {
    const b = $('am-salvar');
    b.disabled = true;
    try {
      await chamar('/api/amostragem', { imovel: E.imovel, amostras: E.amostras, salvar: true });
      b.textContent = 'Guardado no Histórico';
    } catch (err) { b.disabled = false; avisar(h(err.message)); }
  }

  window.AMOSTRAGEM = {
    buscar, aMao, incluir, salvar, pdf: gerarPdf, enviarPdf,
    novo() { formAberto = true; desenhar(); $('am-novo').scrollIntoView({ block: 'start' }); $('an-area').focus(); },
    fechar() { formAberto = false; desenhar(); },
    /** Reabre uma conta do Histórico, com as mesmas amostras. */
    abrir(dados) {
      E = { imovel: dados.imovel, amostras: dados.amostras || [], fontes: [], guardada: false, r: null };
      abertas = new Set(); formAberto = false;
      preencherForm(E.imovel);
      return recalcular();
    },
    /** Leva o que já foi digitado em outra tela. */
    daqui(bairro, area, endereco) {
      switchTab('amostragem');
      if (bairro) $('am-bairro').value = bairro;
      if (area) $('am-area').value = area;
      if (endereco) porFrentes([{ rua: endereco }]);
    },
    continuar() { const g = lerGuarda(); if (g) { E = { ...g, r: null }; preencherForm(g.imovel); recalcular(); } },
    tipoTela,
    maisFrente() { $('am-frentes').append(linhaFrente()); $('am-frentes').lastChild.querySelector('input').focus(); },
    criterios() { voltarDoResultado(); const d = $('am-det'); d.open = true; d.scrollIntoView({ block: 'start' }); },
    aoEntrar() {
      if (!$('am-frentes').children.length) porFrentes();
      tipoTela();
      listarBuscas();
      const g = lerGuarda(), b = $('am-continuar');
      b.hidden = !g;
      if (g) b.textContent = `Continuar: ${n0(g.imovel.area)} m², ${g.imovel.bairro}`;
    },
  };
})();
