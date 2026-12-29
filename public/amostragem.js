// ── Preço do imóvel: digitado ou lido da matrícula, com cada anúncio à vista ─────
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
  let pedido = 0, abertas = new Set(), gruposAbertos = new Set(), formAberto = false;
  let pdf = { estudo: '', cliente: '', arquivo: null };
  // Páginas da matrícula e o que falta confirmar nela. Só na memória: nada disso é guardado.
  let doc = { paginas: [], construcao: null };
  const MAX_PAGINAS = 12, MAX_ENVIO = 22e6;
  const MORAR = { casa: ['casa', 'casas'], apartamento: ['apartamento', 'apartamentos'] };
  // Todo aluguel, e a venda de casa e apartamento, saem da fila de anúncios do mesmo tipo.
  const alugando = (im) => im.finalidade === 'aluguel';
  const conjunto = (tipo) => (tipo === 'galpao' || tipo === 'sala' ? 'comercial' : tipo);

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
    ['am-c-resta', 'restaConstrucao', 'pct'], ['am-aluguel', 'aluguel', 'num'], ['am-vacancia', 'vacancia', 'pct'], ['am-taxa', 'taxa', 'pct'],
    ['am-folga', 'folga', 'pct'], ['am-p-andar', 'pesoAndar', 'pct'], ['am-p-galpao', 'pesoGalpao', 'pct'], ['am-p-cobertura', 'pesoCobertura', 'pct']];
  // Sala só tem conta de aluguel.
  const USOS = [['loja', 'Loja ou térreo'], ['sala', 'Sala'], ['andar', 'Andar de cima'], ['galpao', 'Galpão ou ginásio'], ['cobertura', 'Cobertura de carros']];

  function tipoTela(trocou) {
    const aluga = $('am-finalidade').value === 'aluguel', lote = $('am-tipo').querySelector('[value=terreno]');
    lote.hidden = lote.disabled = aluga;
    if (aluga && $('am-tipo').value === 'terreno') $('am-tipo').value = 'casa';
    const sala = $('am-tipo').querySelector('[value=sala]');
    sala.disabled = !aluga; sala.textContent = aluga ? 'Sala' : 'Sala (só aluguel)';
    if (!aluga && $('am-tipo').value === 'sala') $('am-tipo').value = 'comercial';
    $('btn-am').textContent = aluga ? 'Calcular o aluguel' : 'Calcular o valor';
    const t = $('am-tipo').value, terreno = t === 'terreno', modo = terreno ? 'terreno' : MORAR[t] ? 'morar' : 'construido';
    $('am-pred').hidden = modo !== 'construido';
    $('am-area-opt').hidden = terreno;
    $('am-area-campo').hidden = t === 'apartamento' || aluga;
    $('am-mais-frente').hidden = modo === 'morar';
    $('am-res-rotulo').textContent = t === 'apartamento' ? 'Área privativa (m²)' : 'Área construída (m²)';
    document.querySelectorAll('#pane-amostragem [data-am]').forEach((d) => { d.hidden = !d.dataset.am.split(' ').includes(modo); });
    document.querySelectorAll('#pane-amostragem [data-so-venda]').forEach((d) => { d.hidden = aluga || (!!d.dataset.am && !d.dataset.am.split(' ').includes(modo)); });
    if (trocou === true && doc.construcao === 'pergunta') { doc.construcao = 'ok'; desenharConferir(); }
    $('am-frentes').querySelectorAll('[data-rua]').forEach((l) => { l.textContent = rotuloRua(); });
    // A primeira parte acompanha o tipo enquanto for a única.
    const us = $('am-partes').querySelectorAll('[data-p=uso]');
    if (trocou === true && modo === 'construido' && us.length === 1) us[0].value = t === 'galpao' || t === 'sala' ? t : 'loja';
    $('am-partes').querySelectorAll('[value=sala]').forEach((o) => { o.hidden = o.disabled = t !== 'sala'; if (o.disabled && o.selected) o.parentNode.value = 'loja'; });
  }

  const dec = (v) => (v ? h(String(v).replace('.', ',')) : '');
  const rotuloRua = () => ($('am-tipo').value === 'apartamento' ? 'Prédio ou rua' : 'Rua');
  function linhaFrente(f = {}) {
    const d = document.createElement('div');
    d.className = 'row am-frente';
    d.innerHTML = `<div class="field"><label data-rua>${rotuloRua()}</label><input data-f="rua" autocomplete="off" placeholder="${$('am-tipo').value === 'apartamento' ? 'Nome do prédio' : 'Nome da rua'}" value="${h(f.rua || '')}" /></div>
      <div class="field"><label>Frente (m)</label><input data-f="medida" inputmode="decimal" placeholder="Se souber" autocomplete="off" value="${dec(f.medida)}" /></div>`;
    return d;
  }
  function linhaParte(p = {}) {
    const d = document.createElement('div');
    d.className = 'row am-parte';
    d.innerHTML = `<div class="field"><label>Parte</label><select data-p="uso">${USOS.map(([v, n]) => `<option value="${v}"${v === p.uso ? ' selected' : ''}>${n}</option>`).join('')}</select></div>
      <div class="field"><label>Área construída (m²)</label><input data-p="area" inputmode="decimal" autocomplete="off" value="${dec(p.area)}" /></div>`;
    d.parte = p;       // nome, rua e folga de uma conta guardada continuam com ela
    return d;
  }
  const porFrentes = (lista) => $('am-frentes').replaceChildren(...(lista && lista.length ? lista : [{}]).map(linhaFrente));
  const porPartes = (lista) => $('am-partes').replaceChildren(...(lista && lista.length ? lista : [{ uso: ['galpao', 'sala'].includes($('am-tipo').value) ? $('am-tipo').value : 'loja' }]).map(linhaParte));
  const lerFrentes = () => [...$('am-frentes').children].map((d) => ({
    rua: d.querySelector('[data-f=rua]').value.trim(), medida: numero(d.querySelector('[data-f=medida]').value),
  })).filter((f) => f.rua);
  const lerPartes = () => [...$('am-partes').children].map((d) => {
    const uso = d.querySelector('[data-p=uso]').value, area = numero(d.querySelector('[data-p=area]').value), p = d.parte || {};
    return p.area === area && p.uso === uso ? p : { nome: p.uso === uso ? p.nome : '', uso, area };
  }).filter((p) => p.area);

  function lerForm() {
    const im = {};
    for (const [id, k, tipo] of CAMPOS) {
      const v = $(id).value.trim();
      im[k] = tipo === 'texto' ? v : tipo === 'pct' && v === '' ? '' : (/^[-−]/.test(v) ? -1 : 1) * numero(v);
    }
    im.cidade = im.cidade || 'Anápolis';
    im.tipo = $('am-tipo').value;
    im.finalidade = $('am-finalidade').value;
    const morar = MORAR[im.tipo], unica = numero($('am-res-area').value);
    im.partes = im.tipo === 'terreno' ? [] : morar ? (unica ? [{ nome: '', uso: im.tipo, area: unica }] : []) : lerPartes();
    if (morar) im.acabamento = $('am-acabamento').value;
    // No aluguel o campo do terreno some da tela: o que sobrou nele é de outra conta.
    if (im.tipo === 'apartamento' || alugando(im)) im.area = 0;
    // O papel fala em construção, e a conta vai ser só do lote: isso aparece no resultado.
    const e = E.imovel;
    if (im.tipo === 'terreno' && (doc.construcao === 'falta' || (e && e.construcaoSemArea && e.bairro === im.bairro && e.area === im.area))) im.construcaoSemArea = true;
    im.areaMedida = $('am-medida').value === 'sim';
    if (im.tipo === 'terreno' || morar || alugando(im)) im.aluguel = 0;
    im.frentes = lerFrentes();
    im.endereco = im.frentes.map((f) => f.rua).join(' × ');
    return im;
  }
  /** Contas guardadas antes das partes tinham uma área construída, ou lojas e galpões. */
  function atualizar({ imovel: im, amostras }) {
    if (Array.isArray(im.partes)) return { imovel: im, amostras };
    const velha = im.base === 'construida', partes = velha ? [{ uso: 'loja', area: im.area }]
      : im.comConstrucoes ? [{ uso: 'loja', area: im.areaLojas }, { uso: 'galpao', area: im.areaGalpoes }].filter((p) => p.area) : [];
    const { base, comConstrucoes, areaLojas, areaGalpoes, valorConstrucoes, ...resto } = im;
    return { imovel: { ...resto, area: velha ? 0 : im.area, partes, tipo: partes.length ? 'comercial' : 'terreno' },
      amostras: velha ? amostras.map((a) => ({ ...a, uso: 'loja', construida: a.area, area: 0 })) : amostras };
  }
  function preencherForm(im) {
    for (const [id, k, tipo] of CAMPOS) {
      const x = im[k];
      $(id).value = x == null || x === '' || (x === 0 && tipo !== 'pct') ? '' : typeof x === 'number' ? String(x).replace('.', ',') : x;
    }
    $('am-finalidade').value = alugando(im) ? 'aluguel' : 'venda';
    $('am-tipo').value = im.tipo || (im.partes.length ? 'comercial' : 'terreno');
    $('am-medida').value = im.areaMedida ? 'sim' : '';
    // O nome do prédio, digitado no Valor do m² ou no estudo, entra aqui no campo da rua.
    porFrentes(im.frentes && im.frentes.length ? im.frentes : im.endereco || im.predio ? [{ rua: im.endereco || im.predio }] : []);
    const morar = MORAR[$('am-tipo').value], p = (im.partes || [])[0];
    $('am-res-area').value = morar && p && p.area ? String(p.area).replace('.', ',') : '';
    $('am-acabamento').value = im.acabamento || 'medio';
    porPartes(morar ? [] : im.partes);
    tipoTela();
  }

  /** Área que identifica o imóvel numa lista: a construída, ou a do terreno. */
  const areaDe = (im) => (im.partes || []).reduce((t, p) => t + p.area, 0) || im.area;

  async function chamar(caminho, corpo) {
    const res = await fetch(caminho, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo) });
    const d = await res.json().catch(() => null);
    if (!d || d.error) throw new Error((d && d.error) || 'Erro de conexão. Tente de novo.');
    return d;
  }

  function pronto() {
    const im = lerForm();
    if (!im.bairro || !(im.tipo === 'terreno' ? im.area : im.partes.length)) { showError(im.tipo === 'terreno' ? 'Preencha o *bairro* e a *área do terreno*.' : `Preencha o *bairro* e a *área ${im.tipo === 'apartamento' ? 'privativa' : 'construída'}*. Pode ser aproximada.`); return null; }
    if (doc.construcao === 'pergunta') { showError('A matrícula só descreve o lote. Diga antes se há *construção* nele.'); return null; }
    // Outro imóvel começa do zero: amostra de um bairro não serve para o outro.
    const outro = E.imovel && (E.imovel.bairro !== im.bairro || E.imovel.cidade !== im.cidade || conjunto(E.imovel.tipo) !== conjunto(im.tipo) || alugando(E.imovel) !== alugando(im));
    if (outro) { E.amostras = []; E.fontes = []; abertas = new Set(); }
    if (!outro && E.imovel && E.imovel.descontoMotivo && im.descontoOferta === E.imovel.descontoOferta) im.descontoMotivo = E.imovel.descontoMotivo;
    if (!outro && E.imovel && E.imovel.area === im.area && E.imovel.endereco === im.endereco) im.descricao = E.imovel.descricao;
    E.imovel = im;
    if (doc.construcao) { doc.construcao = null; desenharConferir(); }   // já está no imóvel; o próximo começa limpo
    return im;
  }

  // Uma página de lista traz vários anúncios com o mesmo link.
  const chave = (a) => (a.url && !a.paginaLista ? a.url : `${a.url || ''}|${a.construida || a.area}|${a.preco}`);

  async function buscar(e, forcar = false) {
    if (e) e.preventDefault();
    if (busy) return;
    const im = pronto();
    if (!im) return;
    busy = true; $('btn-am').disabled = true;
    showSpinner(alugando(im) ? `Procurando ${MORAR[im.tipo] ? MORAR[im.tipo][1] : im.tipo === 'galpao' ? 'galpões' : 'lojas'} para alugar…` : im.tipo === 'terreno' ? 'Procurando terrenos à venda…' : MORAR[im.tipo] ? `Procurando ${MORAR[im.tipo][1]} à venda…` : 'Procurando imóveis à venda e para alugar…');
    try {
      const d = await chamar('/api/amostragem/buscar', { imovel: im, forcar });
      const minhas = E.amostras.filter((a) => a.origem === 'manual');
      // O que você já tinha tirado ou confirmado continua assim numa nova busca.
      const antes = new Map(E.amostras.map((a) => [chave(a), a]));
      const novas = d.amostras.map((a) => {
        const v = antes.get(chave(a));
        return v ? { ...a, ignorar: v.ignorar, proprio: v.proprio, confirmada: v.confirmada, construida: v.construida || a.construida, endereco: v.endereco || a.endereco, valorConstrucao: v.valorConstrucao || a.valorConstrucao } : a;
      });
      E.amostras = minhas.concat(novas);
      E.fontes = d.fontes || []; E.guardada = d.guardada === true; E.gasto = d.gasto || null; E.reuso = d.reuso || null;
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

  const NIVEL = { alta: 'Confiança alta', media: 'Confiança média', baixa: 'Confiança baixa', insuficiente: 'Amostra insuficiente' };

  const m2De = (v) => (v < 100 ? 'R$ ' + v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : rs(v));

  function destaque(r) {
    const im = r.imovel, v = r.valor, k = r.construido;
    if (!v) {
      return `<div class="am-sem"><b>Ainda não dá para dar um preço</b>${k && k.custo ? `<span>Como referência, o terreno mais o que resta das construções custa ${total(k.custo.valor)}. Isso não é avaliação.</span>`
        : r.observado && !(k && k.residencial) ? `<span>As amostras que servem pedem de ${rs(r.observado.minimo)} a ${rs(r.observado.maximo)} por m², antes dos ajustes. Isso não é avaliação.</span>` : ''}</div>`;
    }
    const aluga = alugando(im), area = k ? k.bruta : im.area, por = v.sugerido ? m2De(v.sugerido / area) : `${m2De(v.minimo / area)} a ${m2De(v.maximo / area)}`, fila = filaDeAnuncios(r);
    return `<div class="am-preco${v.sugerido ? '' : ' am-faixa'}">${v.sugerido ? total(v.sugerido) : `${total(v.minimo)} a ${total(v.maximo)}`}</div>
      <div class="am-lbl">${aluga ? `${v.sugerido ? 'Aluguel de referência' : 'Faixa de aluguel'} por mês` : v.sugerido ? 'Preço de referência' : 'Faixa de preço'}, ${aluga ? 'sem condomínio e IPTU' : k && k.residencial ? (k.residencial === 'casa' ? 'casa com o terreno' : 'apartamento') : k || r.obra ? 'terreno e construções' : 'só o terreno'}. ${por} por m² ${k ? (k.residencial === 'apartamento' ? 'privativo' : 'construído') : 'de terreno'}.</div>
      ${v.sugerido ? `<div class="am-limites"><div><small>Mínimo</small><b>${total(v.minimo)}</b></div><div><small>Máximo</small><b>${total(v.maximo)}</b></div></div>` : ''}${fila}`;
  }

  /**
   * Um ponto por anúncio usado, do m² mais barato ao mais caro, e onde o preço caiu entre eles.
   * Só aparece quando o preço sai direto desses anúncios: casa, apartamento e lote sem mais nada na conta.
   */
  function filaDeAnuncios(r) {
    const im = r.imovel, k = r.construido, v = r.valor;
    if (!v.sugerido || r.obra || im.ajusteImovel || (k && (!k.alvo || k.terrenoManda || Math.round(k.prontos.equivalente) !== Math.round(k.bruta)))) return '';
    const l = (k ? k.amostras : r.usadas).map((a) => a.exato).filter((x) => x > 0).sort((a, b) => a - b), area = k ? k.bruta : im.area;
    if (l.length < 5) return '';
    const [de, aqui, ate] = [v.minimo, v.sugerido, v.maximo].map((x) => x / area);
    const ini = Math.min(l[0], de), fim = Math.max(l[l.length - 1], ate), x = (m) => ((m - ini) / (fim - ini)) * 100;
    // Pontos que se cobririam sobem ou descem uma linha. 3,6% é a largura de um ponto na tela do celular.
    const linhas = [], pts = l.map((m) => { const p = x(m); let i = linhas.findIndex((u) => p - u >= 3.6); if (i < 0) i = linhas.length; linhas[i] = p; return [p, i]; });
    const alto = Math.max(34, linhas.length * 12 + 12), y = (i) => alto / 2 + (i % 2 ? -1 : 1) * Math.ceil(i / 2) * 12;
    const nome = k ? { casa: 'uma casa', apartamento: 'um apartamento', loja: 'uma loja', sala: 'uma sala', galpao: 'um galpão' }[k.alvo] : 'um terreno', aluga = alugando(im), p = (n) => n.toFixed(1) + '%';
    return `<div class="am-fila" role="img" aria-label="${l.length} anúncios usados, de ${m2De(l[0])} a ${m2De(l[l.length - 1])} por m². Este imóvel ficou em ${m2De(aqui)}.">
      <div class="campo" style="height:${alto}px"><i class="faixa" style="left:${p(x(de))};right:${p(100 - x(ate))}"></i>${pts.map(([q, i]) => `<i class="pt" style="left:${p(q)};top:${y(i)}px"></i>`).join('')}<i class="aqui" style="left:${p(x(aqui))}"></i></div>
      <div class="am-eixo"><span>${m2De(ini)}/m²</span><b style="left:${p(Math.min(64, Math.max(36, x(aqui))))}">este imóvel</b><span>${m2De(fim)}/m²</span></div></div>
      <p class="am-legenda">Cada ponto é ${nome} ${aluga ? 'para alugar' : 'à venda'}, já com ajustes.</p>`;
  }

  /** A conta em poucas linhas, na mesma ordem do PDF. */
  function contas(r) {
    if (!r.passos.length) return '';
    const p = r.construido && r.construido.porParte;
    return `<div class="px-sec"><h3>Como chegou aqui</h3><table class="px-tbl am-passos"><tbody>
        ${r.passos.map((x) => `<tr${x.fim ? ' class="am-total"' : ''}><td><b>${h(x.nome)}</b><small>${h(x.como)}</small></td><td class="r">${alugando(r.imovel) ? rs(Math.round(x.valor / 10) * 10) : total(Math.round(x.valor / 1e3) * 1e3)}</td></tr>`).join('')}</tbody></table>
      ${p ? `<details class="am-grupo"><summary><b>Valor de cada parte</b><span>junto e separado</span></summary><table class="px-tbl am-passos"><thead><tr><th>Parte</th><th class="r">No conjunto</th><th class="r">Sozinha</th></tr></thead><tbody>
        ${p.map((x) => `<tr><td><b>${h(x.nome)}</b><small>${n0(x.area)} m²</small></td><td class="r">${total(Math.round(x.junto / 1e3) * 1e3)}</td><td class="r">${total(Math.round(x.sozinha / 1e3) * 1e3)}</td></tr>`).join('')}</tbody></table>
        <p class="px-note">Vender separado soma ${total(Math.round(r.construido.sozinhas / 1e4) * 1e4)}, mas demora mais. Descontando cerca de um ano de espera, equivale a ${total(Math.round(r.construido.sozinhasHoje / 1e4) * 1e4)} hoje.</p></details>` : ''}</div>`;
  }

  /** O que é julgamento fica escrito, para ser visto e trocado. */
  function criterios(r) {
    const im = r.imovel, k = r.construido, l = [], pc = (x) => String(Math.round(x * 100)) + '%';
    if (im.pgv && im.pgv.valor) {
      const f = im.frentes.filter((x) => x.pgv);
      l.push(im.pgv.porRua ? `Valor da rua: ${rs(im.pgv.valor)} por m² na planta da Prefeitura${f.length > 1 ? `, média de ${f.map((x) => `${h(x.rua)} (${rs(x.pgv)})`).join(', ')}` : ''}.`
        : `Valor do bairro na planta da Prefeitura: ${rs(im.pgv.valor)} por m². ${im.frentes.length ? 'Não achei a sua rua na lista.' : 'Informe a rua para acertar o local.'}`);
      const sem = im.frentes.filter((x) => !x.pgv);
      if (im.pgv.porRua && sem.length) l.push(`Fora da média, por não estar na lista: ${sem.map((x) => h(x.rua)).join(', ')}.`);
    }
    l.push(`Preço pedido: ${sinal(-Math.round(im.descontoOferta * 1000) / 10)} até fechar.`);
    if (k && k.alvo) {
      if (k.residencial) l.push(`Acabamento ${{ simples: 'simples ou antigo', medio: 'médio', alto: 'novo ou de alto padrão' }[k.acabamento]}: escolhe o lugar na fila, da oferta mais barata à mais cara por m².`);
      else if (k.partes.some((p) => p.uso !== k.alvo)) l.push(`Perto da loja térrea, o m² conta: andar de cima ${pc(im.pesos.andar)}, galpão ${pc(im.pesos.galpao)}, cobertura ${pc(im.pesos.cobertura)}.`);
      if (!im.areaMedida) l.push(`Área aproximada, com folga de ${n0(im.folga)}% para mais e para menos.`);
    } else if (k) {
      if (k.partes.some((p) => p.uso !== 'loja')) l.push(`Perto da loja térrea, o m² vale: andar de cima ${pc(im.pesos.andar)}, galpão ${pc(im.pesos.galpao)}, cobertura ${pc(im.pesos.cobertura)}.`);
      if (!im.areaMedida) l.push(`Área aproximada, com folga de ${n0(im.folga)}% para mais e para menos.`);
      const u = k.aluguel && k.aluguel.usos;
      if (u && !k.aluguel.informado) l.push(`Aluguel por m² nos anúncios: ${Object.keys(u).map((x) => `${{ loja: 'loja', andar: 'andar', galpao: 'galpão', cobertura: 'estacionamento' }[x]} ${m2De(u[x].m2)}`).join(', ')}.`);
      l.push(`Aluguel: ${n0(im.renda.vacancia)}% do tempo vago e renda de ${String(im.renda.taxa).replace('.', ',')}% ao ano.`);
    } else if (im.ajusteImovel) l.push(`Seu terreno: ${sinal(im.ajusteImovel)}${im.ajusteMotivo ? ` por ${h(im.ajusteMotivo)}` : ''}.`);
    return `<details class="am-grupo"><summary><b>Critérios usados</b><span>dá para trocar</span></summary><ul class="px-list">${l.map((x) => `<li>${x}</li>`).join('')}</ul>
      <button type="button" class="btn btn-sec am-salvar" onclick="AMOSTRAGEM.criterios()">Trocar os critérios</button></details>`;
  }

  /** As amostras em grupos fechados: o número na frente, os anúncios a um toque. */
  function listas(r) {
    const k = r.construido, g = [], de = (id) => r.comparacoes.find((c) => c.id === id);
    const grupo = (id, nome, amostras, resumo) => { if (amostras.length) g.push(`<details class="am-grupo" data-g="${id}"${gruposAbertos.has(id) ? ' open' : ''}><summary><b>${nome}</b><span>${resumo}</span></summary>${amostras.map((a) => cartao(a, id !== 'fora')).join('')}</details>`); };
    if (k) {
      const aluga = alugando(r.imovel);
      grupo('prontos', k.alvo ? `${k.nomes.varios.replace(/^./, (x) => x.toUpperCase())} ${aluga ? 'para alugar' : 'à venda'}` : 'Imóveis à venda', k.amostras, `${k.n}${k.prontos ? `, ${k.residencial ? 'usei' : 'meio'} ${m2De(k.prontos.m2)}/m²` : ''}`);
      const al = aluga ? [] : r.usadas.filter((a) => a.negocio === 'aluguel');
      grupo('aluguel', 'Aluguéis', al, `${al.length}${k.aluguel && k.aluguel.usos.loja ? `, meio ${m2De(k.aluguel.usos.loja.m2)}/m²` : ''}`);
    }
    if (!k || (r.terreno && !k.alvo)) for (const id of ['bairro', 'porte']) { const c = de(id); if (c) grupo(id, id === 'porte' ? 'Terrenos de porte parecido' : k ? 'Terrenos, para conferir' : 'Terrenos do bairro', c.amostras, `${c.n}, ${id === 'porte' ? 'meio' : 'média'} ${rs(c.m2)}/m²${c.entra ? '' : ', não entrou'}`); }
    grupo('fora', 'Ficaram de fora', r.fora, String(r.fora.length));
    return g.length ? `<div class="px-sec"><h3>Anúncios</h3>${g.join('')}</div>` : '';
  }

  const hojeISO = () => new Date().toISOString().slice(0, 10);
  const quando = (d) => { const p = String(d || '').split('-'); return p.length === 3 ? `${p[2]}/${p[1]}/${p[0]}` : 'sem data'; };

  const NOME_USO = { casa: 'Casa', apartamento: 'Apartamento', loja: 'Loja ou casa comercial', predio: 'Prédio', sala: 'Sala', andar: 'Andar ou sala grande', galpao: 'Galpão', cobertura: 'Estacionamento', terreno: 'Terreno' };
  function cartao(a, dentro) {
    const onde = [a.endereco, a.bairro].filter(Boolean).join(', ') || 'Local não informado';
    const aluga = a.negocio === 'aluguel', pronto = !aluga && ((a.uso && a.uso !== 'terreno') || (!a.uso && a.construida)), area = a.construida || a.area;
    const acao = dentro ? ['tirar', 'Tirar da conta']
      : a.ignorar || a.proprio ? ['voltar', 'Usar de novo']
        : (a.semProva || /leil|condom|ágio/i.test(a.motivo || '')) && !a.confirmada ? ['confirmar', 'Conferi, pode usar'] : null;
    const passos = dentro && a.passos ? `<table class="px-tbl am-passos"><tbody>
        <tr><td>Preço da amostra</td><td class="r"></td><td class="r">${rs(a.m2Bruto)}</td></tr>
        ${a.passos.map((p) => `<tr><td><b>${h(p.nome)}</b><small>${h(p.motivo)}</small></td><td class="r">${p.pct ? sinal(p.pct) : '0%'}</td><td class="r">${rs(p.para)}</td></tr>`).join('')}
        <tr class="tot"><td>Vale para o seu imóvel</td><td class="r"></td><td class="r">${rs(a.m2Ajustado)}</td></tr></tbody></table>` : '';
    const v = dentro && a.m2Ajustado ? a.m2Ajustado : a.m2Bruto;
    return `<details class="am-item" data-id="${h(a.id)}"${abertas.has(a.id) ? ' open' : ''}>
      <summary><span class="am-tx"><b>${area ? n0(area) + ' m²' : 'Sem área'} por ${aluga ? rs(a.preco) : total(a.preco)}${aluga ? ' ao mês' : ''}</b><small>${pronto || aluga ? h(NOME_USO[a.uso] || 'Comercial') + ' · ' : ''}${h(onde)}</small>
        ${dentro ? '' : `<small class="am-motivo">${h(a.motivo)}</small>`}</span>
        <span class="am-v"><b>${v ? m2De(v) : ''}</b><small>${dentro && a.m2Ajustado ? 'por m², ajustado' : v ? 'por m²' : ''}</small></span></summary>
      <div class="am-in"><div class="am-fonte"><span class="am-selo${a.natureza === 'fechado' ? ' ok' : ''}">${a.natureza === 'fechado' ? 'Fechado' : 'Pedido'}</span>
        ${a.url ? `<a href="${h(a.url)}" target="_blank" rel="noopener noreferrer">${h(a.fonte)}</a>` : h(a.fonte)} · ${quando(a.data)}${a.visto && a.visto !== hojeISO() ? ` · lido pelo app em ${quando(a.visto).slice(0, 5)}` : ''}${a.areaSemRotulo ? ' · o anúncio não diz se a área é a construída' : ''}</div>
        ${passos}
        ${!a.ignorar && !a.proprio && !aluga ? `<div class="am-corrige"><div class="field"><label>Rua da amostra</label><input data-c="endereco" value="${h(a.endereco)}" autocomplete="off" placeholder="${a.ruaIncerta ? 'O anúncio não diz' : ''}" /></div>
          ${pronto ? `<div class="field"><label>Área construída (m²)</label><input data-c="construida" inputmode="decimal" value="${a.construida ? n0(a.construida) : ''}" autocomplete="off" /></div>`
            : a.temConstrucao ? `<div class="field"><label>Valor da construção (R$)</label><input data-c="valorConstrucao" inputmode="decimal" value="${a.valorConstrucao ? n0(a.valorConstrucao) : ''}" autocomplete="off" /></div>` : ''}</div>` : ''}
        <div class="am-acoes">${acao ? `<button type="button" class="btn btn-sec btn-sm" data-acao="${acao[0]}">${acao[1]}</button>` : ''}${dentro ? '<button type="button" class="btn btn-ghost btn-sm" data-acao="proprio">É o meu imóvel</button>' : ''}${a.origem === 'manual' ? '<button type="button" class="btn btn-ghost btn-sm danger" data-acao="apagar">Apagar</button>' : ''}</div></div>
    </details>`;
  }

  // [valor, rótulo, negócio, uso]
  const TIPOS_AMOSTRA = [['v-casa', 'Casa à venda', 'venda', 'casa'], ['v-apartamento', 'Apartamento à venda', 'venda', 'apartamento'], ['v-loja', 'Loja ou casa comercial à venda', 'venda', 'loja'], ['v-predio', 'Prédio à venda', 'venda', 'predio'], ['v-galpao', 'Galpão à venda', 'venda', 'galpao'],
    ['v-terreno', 'Terreno à venda', 'venda', 'terreno'], ['a-casa', 'Casa para alugar', 'aluguel', 'casa'], ['a-apartamento', 'Apartamento para alugar', 'aluguel', 'apartamento'], ['a-loja', 'Loja para alugar', 'aluguel', 'loja'], ['a-andar', 'Andar ou sala grande para alugar', 'aluguel', 'andar'], ['a-galpao', 'Galpão para alugar', 'aluguel', 'galpao']];
  function formNovo() {
    const im = E.imovel.tipo, terreno = im === 'terreno', aluga = alugando(E.imovel), padrao = aluga ? `a-${MORAR[im] || im === 'galpao' ? im : 'loja'}` : terreno ? 'v-terreno' : MORAR[im] ? `v-${im}` : im === 'galpao' ? 'v-galpao' : 'v-loja';
    const serve = (uso, negocio) => (aluga ? negocio === 'aluguel' && (MORAR[im] ? uso === im : !MORAR[uso]) : MORAR[uso] && negocio === 'aluguel' ? false : terreno ? uso === 'terreno' : MORAR[im] ? uso === im || (im === 'casa' && uso === 'terreno') : !MORAR[uso]);
    return `<form id="am-novo" class="am-novo" onsubmit="AMOSTRAGEM.incluir(event)"><h3>Nova amostra</h3>
      <div class="field"><label>O que é</label><select id="an-tipo">${TIPOS_AMOSTRA.filter((t) => serve(t[3], t[2])).map(([v, n]) => `<option value="${v}"${v === padrao ? ' selected' : ''}>${n}</option>`).join('')}</select></div>
      <div class="row"><div class="field"><label>Área (m²)</label><input id="an-area" inputmode="decimal" autocomplete="off" /></div>
        <div class="field"><label>Preço ou aluguel (R$)</label><input id="an-preco" inputmode="decimal" autocomplete="off" /></div></div>
      <div class="row"><div class="field"><label>O preço é</label><select id="an-natureza"><option value="pedido">Pedido</option><option value="fechado">Fechado</option></select></div>
        <div class="field"><label>Bairro</label><input id="an-bairro" value="${h(E.imovel.bairro)}" /></div></div>
      <div class="field"><label>Endereço</label><input id="an-endereco" placeholder="Rua e número ou referência" /></div>
      <div class="row"><div class="field"><label>Data</label><input id="an-data" type="date" /></div>
        <div class="field"><label>Quem informou</label><input id="an-fonte" placeholder="Corretor, dono, link" /></div></div>
      <button class="btn-primary" type="submit">Incluir na conta</button>
      <button class="btn btn-ghost am-cancela" type="button" onclick="AMOSTRAGEM.fechar()">Cancelar</button></form>`;
  }

  /** Dois papéis da mesma pesquisa. A assinatura nunca fica lembrada: é marcada em cada PDF. */
  function papel(r) {
    if (!r.valor) return '';
    const estudo = [E.imovel.finalidade || 'venda', E.imovel.bairro, E.imovel.area, (E.imovel.partes || []).map((p) => p.area), r.imovel.endereco].join('|');
    pdf = { estudo, cliente: pdf.estudo === estudo ? pdf.cliente : '', arquivo: null };
    return `<div class="px-sec am-pdf"><h3>PDF com a marca da Bens</h3>
      <div class="field"><label>Nome do cliente <span class="opt">Opcional.</span></label><input id="am-pdf-cliente" maxlength="80" autocomplete="off" value="${h(pdf.cliente)}" /></div>
      <div class="field"><label>O que há no imóvel <span class="opt">Opcional. Sai na página do imóvel.</span></label><textarea id="am-pdf-descricao" rows="3" maxlength="400" placeholder="Esquina com prédio de três andares, lojas no térreo e galpão nos fundos.">${h(E.imovel.descricao || '')}</textarea></div>
      <label class="am-assina"><input type="checkbox" id="am-pdf-assina" /> Pôr minha assinatura</label>
      <div class="am-dois"><button type="button" class="${r.cliente && r.cliente.pode ? 'btn-primary' : 'btn btn-sec'}" onclick="AMOSTRAGEM.pdf('cliente', this)">PDF do cliente</button>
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
      const nome = `pesquisa-de-precos-${versao}-${E.imovel.bairro}.pdf`.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9.]+/g, '-');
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

  /** De onde vieram os anúncios quando nem todos são de hoje, e o botão para procurar de novo. */
  function reuso() {
    const u = E.reuso;
    if (!u) return '';
    const de = quando(u.de).slice(0, 5), ate = quando(u.ate).slice(0, 5), dias = de === ate ? `em ${de}` : `entre ${de} e ${ate}`;
    return `<div class="am-reuso"><p>${u.semBusca ? `Usei ${n0(u.n)} anúncios que o app já tinha lido ${dias}. Esta conta não gastou nada.` : `${n0(u.n)} anúncios já tinham sido lidos ${dias}. Paguei só pelos novos.`}</p>
      ${u.semBusca ? '<button type="button" class="btn btn-sec btn-sm" onclick="AMOSTRAGEM.buscar(null, true)">Procurar anúncios novos</button>' : ''}</div>`;
  }

  function desenhar() {
    const r = E.r, im = r.imovel, k = r.construido, nivel = NIVEL[r.confianca];
    // Redesenhar a lista não pode apagar uma amostra que está sendo digitada.
    const digitado = {};
    if ($('am-pdf-cliente')) pdf.cliente = $('am-pdf-cliente').value;
    if ($('am-novo')) $('am-novo').querySelectorAll('input,select').forEach((c) => { digitado[c.id] = c.value; });
    abrirTelaResultado();
    $('result-tag').textContent = nivel;
    const ok = E.fontes.filter((f) => f.ok), fora = ok.some((f) => f.n) ? [] : E.fontes.filter((f) => !f.ok);
    $('result-body').innerHTML = `<div class="px am">
      <div class="am-topo"><div class="am-onde"><b>${k ? `${n0(k.bruta)} m²` : `${n0(im.area)} m²`}</b> ${k && k.residencial === 'apartamento' ? 'de apartamento' : k ? `${k.residencial ? 'de casa' : 'construídos'}${im.area ? ` em ${n0(im.area)} m² de terreno` : ''}` : 'de terreno'}<br>${h([im.endereco, im.bairro, im.cidade].filter(Boolean).join(', '))}</div>
      ${destaque(r)}</div>
      ${r.cliente && r.valor ? `<div class="am-cliente ${r.cliente.pode ? 'sim' : 'nao'}" role="status"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${r.cliente.pode ? 'M5 12.5l4.5 4.5L19 7.5' : 'M12 5v8M12 18.5v.01'}"/></svg><div><b>${r.cliente.pode ? 'Pode ir para o cliente' : 'Ainda não mande ao cliente'}</b><p>${h(r.cliente.motivo)}</p></div></div>` : ''}
      ${r.cliente && r.cliente.pode && r.valor ? '<button type="button" class="btn-primary am-ir-pdf" onclick="AMOSTRAGEM.irPdf()">Fazer o PDF do cliente</button>' : ''}
      <p class="am-base"><b>${nivel}.</b> ${k && k.alvo ? `${k.n} ${k.n === 1 ? k.nomes.um : k.nomes.varios} ${alugando(im) ? 'para alugar' : 'à venda'} na conta, ${k.noBairro} no bairro.` : k ? `${k.n} ${k.n === 1 ? 'imóvel' : 'imóveis'} à venda e ${r.contagem.alugueis} ${r.contagem.alugueis === 1 ? 'aluguel' : 'aluguéis'} na conta.` : `${r.contagem.usadas} ${r.contagem.usadas === 1 ? 'terreno na conta' : 'terrenos na conta'}, ${r.contagem.parecidas} de porte parecido.`} É estimativa por aproximação, não laudo.</p>
      ${r.falta.length ? `<div class="px-aviso"><b>Para melhorar</b><ul class="px-list">${r.falta.map((f) => `<li>${h(f)}</li>`).join('')}</ul></div>` : ''}
      ${fora.length ? `<div class="am-fontes">${fora.map((f) => `${h(f.nome)}: ${h(f.motivo)}.`).join('<br>')}<br><button class="link" type="button" onclick="switchTab('fontes')">Ver fontes</button></div>` : ''}
      ${reuso()}
      ${r.valor && r.valor.sugerido && im.partes.length < 2 ? '<button type="button" class="btn btn-sec am-salvar" onclick="ESTUDO.doPreco()">Fazer o estudo detalhado</button>' : ''}
      ${contas(r)}
      ${papel(r)}
      ${formAberto ? formNovo() : `<button type="button" class="${r.cliente && r.cliente.pode ? 'btn btn-sec am-salvar' : 'btn-primary'} am-mais" onclick="AMOSTRAGEM.novo()">Incluir amostra à mão</button>`}
      ${listas(r)}
      ${criterios(r)}
      ${ok.length ? `<p class="px-note">Busca: ${ok.map((f) => `${h(f.nome).toLowerCase()} (${f.n}${f.nota ? `, ${h(f.nota)}` : ''})`).join(', ')}.${E.guardada ? ' Os anúncios ficaram guardados com os links, em Buscas guardadas.' : ''}${E.gasto && E.gasto.usd ? ` Custou US$ ${E.gasto.usd.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}.` : ''}</p>` : ''}
      <p class="px-note">${h(r.metodo)}</p>
      ${E.amostras.length ? '<button type="button" class="btn btn-sec am-salvar" id="am-salvar" onclick="AMOSTRAGEM.salvar()">Guardar no Histórico</button>' : ''}</div>`;
    for (const [id, v] of Object.entries(digitado)) if ($(id)) $(id).value = v;
  }

  document.addEventListener('toggle', (e) => {
    const id = e.target.classList && e.target.classList.contains('am-item') && e.target.dataset.id;
    if (id) { if (e.target.open) abertas.add(id); else abertas.delete(id); }
    const g = e.target.dataset && e.target.dataset.g;
    if (g) { if (e.target.open) gruposAbertos.add(g); else gruposAbertos.delete(g); }
  }, true);

  document.addEventListener('click', (e) => {
    const b = e.target.closest && e.target.closest('.am [data-acao]');
    if (!b) return;
    const id = b.closest('.am-item').dataset.id, a = E.amostras.find((x) => x.id === id);
    if (!a) return;
    if (b.dataset.acao === 'tirar') a.ignorar = true;
    if (b.dataset.acao === 'proprio') a.proprio = true;
    if (b.dataset.acao === 'voltar') a.ignorar = a.proprio = false;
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
    const area = numero(v('an-area')), preco = numero(v('an-preco')), [, , negocio, uso] = TIPOS_AMOSTRA.find((t) => t[0] === v('an-tipo'));
    if (!area || !preco) { avisar('Preencha a área e o preço da amostra.'); return; }
    const fonte = v('an-fonte'), link = /^https?:\/\//i.test(fonte);
    E.amostras.unshift({
      id: 'm' + Date.now().toString(36), origem: 'manual', negocio, uso, ...(uso === 'terreno' ? { area } : { construida: area }), preco, natureza: v('an-natureza'), bairro: v('an-bairro') || E.imovel.bairro,
      cidade: E.imovel.cidade, endereco: v('an-endereco'), data: v('an-data') || null, url: link ? fonte : null,
      fonte: link ? fonte.replace(/^https?:\/\/(www\.)?/i, '').split('/')[0] : fonte || 'incluída por você',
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
      E.fontes = d.fontes || []; E.reuso = null; guardar(); if (E.r) desenhar();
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

  // ── Matrícula: as páginas viram os mesmos campos que a pessoa digitaria ──
  function desenharPaginas() {
    const n = doc.paginas.length;
    $('am-paginas').hidden = !n;
    $('am-paginas').innerHTML = doc.paginas.map((p, i) => `<div class="am-pagina"><img src="${p}" alt="Página ${i + 1}" /><button type="button" aria-label="Tirar a página ${i + 1}" data-tirar="${i}">×</button></div>`).join('');
    $('am-ler').hidden = !n;
    $('am-enviar').textContent = n ? 'Mais uma página' : 'Enviar a matrícula';
    if (n) $('am-doc-nota').textContent = `${n} ${n === 1 ? 'página pronta' : 'páginas prontas'}. Inclua todas, até as do verso.`;
  }
  function semDoc() {
    doc = { paginas: [], construcao: null };
    desenharPaginas(); desenharConferir();
    $('am-doc-nota').textContent = 'Fotos ou PDF. O app preenche os campos abaixo. Ou digite direto.';
  }
  async function arquivos(campo) {
    const lista = [...campo.files], nota = $('am-doc-nota');
    campo.value = '';
    if (!lista.length) return;
    nota.textContent = 'Preparando as páginas…';
    let sobrou = false;
    try {
      for (const f of lista) {
        const cabem = MAX_PAGINAS - doc.paginas.length;
        if (cabem < 1) { sobrou = true; break; }
        if (/pdf$/i.test(f.type) || /\.pdf$/i.test(f.name)) { const r = await mtPdfParaImagens(f, cabem, 0.82); doc.paginas.push(...r.imagens); sobrou = sobrou || r.total > r.imagens.length; }
        else doc.paginas.push(await mtEncolher(f, 2200, 0.82));
      }
      desenharPaginas();
      if (sobrou) nota.textContent = `Cabem ${MAX_PAGINAS} páginas. As outras ficaram de fora: prefira as que descrevem o imóvel e as averbações.`;
    } catch (err) { desenharPaginas(); nota.textContent = err.message; }
  }
  async function ler() {
    if (busy || !doc.paginas.length) return;
    if (doc.paginas.reduce((s, p) => s + p.length, 0) > MAX_ENVIO) { $('am-doc-nota').textContent = 'As fotos juntas ficaram grandes demais. Tire algumas páginas e tente de novo.'; return; }
    busy = true; $('am-ler').disabled = true; $('am-ler').textContent = 'Lendo…'; $('am-doc-nota').textContent = 'Lendo a matrícula. Leva até um minuto.';
    try {
      const d = await chamar('/api/amostragem/matricula', { paginas: doc.paginas });
      doc = { paginas: [], construcao: d.construcao, conferir: d.conferir };
      E = { imovel: null, amostras: [], fontes: [], r: null };
      preencherForm({ ...d.imovel, finalidade: d.imovel.tipo === 'terreno' ? 'venda' : $('am-finalidade').value }); desenharPaginas(); desenharConferir();
      $('am-doc-nota').textContent = 'Li a matrícula e preenchi os campos. As fotos não ficaram guardadas.';
      $('am-conferir').scrollIntoView({ block: 'start' });
    } catch (err) { $('am-doc-nota').textContent = err.message; }
    finally { busy = false; $('am-ler').disabled = false; $('am-ler').textContent = 'Ler a matrícula'; }
  }
  function desenharConferir() {
    const box = $('am-conferir'), pergunta = doc.construcao === 'pergunta', l = doc.conferir || [];
    box.hidden = !pergunta && !l.length;
    if (box.hidden) { box.innerHTML = ''; return; }
    const botao = (v, n) => `<button type="button" class="btn btn-sec btn-sm" data-construcao="${v}">${n}</button>`;
    box.innerHTML = `<b>${pergunta ? 'A matrícula só descreve o lote. Tem construção nele?' : 'Confira antes de calcular'}</b>
      ${pergunta ? `<div class="am-acoes">${botao('terreno', 'É só o lote')}${botao('casa', 'Tem casa')}${botao('comercial', 'Tem loja ou prédio')}${botao('galpao', 'Tem galpão')}</div>` : ''}
      ${l.length ? `<ul>${l.map((x) => `<li>${h(x.texto)}</li>`).join('')}</ul>` : ''}
      ${doc.construcao === 'falta' && $('am-tipo').value !== 'apartamento' ? `<div class="am-acoes">${botao('terreno', 'Quero só o lote')}</div>` : ''}`;
  }
  document.addEventListener('click', (e) => {
    const t = e.target.closest && e.target.closest('#pane-amostragem [data-tirar], #pane-amostragem [data-construcao]');
    if (!t) return;
    if (t.dataset.tirar) { doc.paginas.splice(Number(t.dataset.tirar), 1); desenharPaginas(); if (!doc.paginas.length) semDoc(); return; }
    $('am-tipo').value = t.dataset.construcao;
    tipoTela(true);
    // Disse que há construção: falta a área dela, que a matrícula não traz.
    if (t.dataset.construcao !== 'terreno') { const c = MORAR[t.dataset.construcao] ? $('am-res-area') : $('am-partes').querySelector('[data-p=area]'); if (c) c.focus(); }
  });

  window.AMOSTRAGEM = {
    arquivos, ler, escolher() { $('am-arquivos').click(); },
    comMatricula() { switchTab('amostragem'); $('am-arquivos').click(); },
    buscar, aMao, incluir, salvar, pdf: gerarPdf, enviarPdf,
    irPdf() { document.querySelector('.am-pdf').scrollIntoView({ block: 'start' }); },
    novo() { formAberto = true; desenhar(); $('am-novo').scrollIntoView({ block: 'start' }); $('an-area').focus(); },
    fechar() { formAberto = false; desenhar(); },
    /** Reabre uma conta do Histórico, com as mesmas amostras. */
    abrir(dados) {
      E = { ...atualizar({ imovel: dados.imovel, amostras: dados.amostras || [] }), fontes: [], guardada: false, gasto: null, reuso: null, r: null };
      abertas = new Set(); formAberto = false; semDoc();
      preencherForm(E.imovel);
      return recalcular();
    },
    /** O imóvel e os anúncios desta conta, para o estudo não procurar de novo. */
    dados: () => (E.imovel ? { imovel: E.imovel, amostras: E.amostras } : null),
    /** Leva o que já foi digitado em outra tela. */
    daqui(bairro, area, endereco) {
      switchTab('amostragem');
      const t = $('f-tipo') && $('f-tipo').value === 'comercial' ? 'comercial' : 'terreno';
      $('am-finalidade').value = 'venda';
      $('am-tipo').value = t;
      if (bairro) $('am-bairro').value = bairro;
      if (area) { if (t === 'terreno') $('am-area').value = area; else porPartes([{ uso: 'loja', area: numero(area) }]); }
      tipoTela();
      if (endereco) porFrentes([{ rua: endereco }]);
    },
    continuar() { const g = lerGuarda(); if (g) { semDoc(); E = { ...g, ...atualizar(g), r: null }; preencherForm(g.imovel); recalcular(); } },
    tipoTela,
    maisFrente() { $('am-frentes').append(linhaFrente()); $('am-frentes').lastChild.querySelector('input').focus(); },
    maisParte() { $('am-partes').append(linhaParte({ uso: 'andar' })); $('am-partes').lastChild.querySelector('input').focus(); },
    criterios() { voltarDoResultado(); $('am-det').open = true; const d = $('am-crit'); d.open = true; d.scrollIntoView({ block: 'start' }); },
    aoEntrar() {
      if (!$('am-frentes').children.length) porFrentes();
      if (!$('am-partes').children.length) porPartes();
      tipoTela();
      listarBuscas();
      const g = lerGuarda(), b = $('am-continuar');
      b.hidden = !g;
      if (g) b.textContent = `Continuar: ${n0(areaDe(g.imovel))} m², ${g.imovel.bairro}`;
    },
  };
})();
