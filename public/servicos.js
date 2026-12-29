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
    sala: { nome: 'Sala', um: 'uma sala', uso: 'sala', area: 40, de: 'da sala' },   // só aluguel: não há conta de venda
  };
  const MORAR = ['casa', 'apartamento'], COMERCIAL = ['comercial', 'galpao', 'sala'];
  function imovelDe({ tipo, bairro, area, terreno, acabamento, finalidade, predio }) {
    const t = TIPO[tipo];
    return { cidade: 'Anápolis', bairro, tipo, finalidade, area: tipo === 'terreno' ? area : tipo === 'apartamento' || finalidade === 'aluguel' ? 0 : terreno || 0, frentes: [], endereco: '',
      partes: t.uso ? [{ nome: '', uso: t.uso, area }] : [], ...(MORAR.includes(tipo) ? { acabamento: acabamento || 'medio' } : {}), ...(tipo === 'apartamento' && predio ? { predio } : {}) };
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
    const sala = s.querySelector('[value=sala]');
    sala.disabled = !aluga; sala.textContent = aluga ? 'Sala' : 'Sala (só aluguel)';
    if (!aluga && s.value === 'sala') s.value = 'comercial';
    $('m2-predio-campo').hidden = s.value !== 'apartamento';
    $('m2-area').placeholder = `Em branco, uso ${n0(TIPO[s.value].area)} m²`;
  }
  async function valorM2(e) {
    e.preventDefault();
    if (busy) return;
    const tipo = $('m2-tipo').value, bairro = $('m2-bairro').value.trim(), informada = numero($('m2-area').value), finalidade = marcado('m2-finalidade');
    if (!bairro) { showError('Preencha o *bairro*.'); return; }
    const pedido = imovelDe({ tipo, bairro, area: informada || TIPO[tipo].area, finalidade, predio: $('m2-predio').value.trim() });
    busy = true; $('btn-m2').disabled = true;
    showSpinner(`Procurando ${{ casa: 'casas', apartamento: 'apartamentos', terreno: 'lotes', comercial: 'lojas', galpao: 'galpões', sala: 'salas' }[tipo]} ${finalidade === 'aluguel' ? 'para alugar' : 'à venda'} em ${h(bairro)}…`);
    try {
      const { imovel: im, amostras } = await buscar(pedido), { resultado } = await chamar('/api/amostragem', { imovel: im, amostras });
      M = { im, amostras, r: resultado, informada };
      desenharM2();
    } catch (err) { showError(err.message); }
    finally { busy = false; $('btn-m2').disabled = false; }
  }
  const tipoSemPredio = (im) => im.tipo === 'apartamento' && !im.predio && !im.endereco;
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
      <p class="am-base">Conta feita com <b>${n} anúncios</b>${noBairro != null && noBairro < n ? `, ${noBairro} do bairro` : ''}, para ${t.um} de ${n0(area)} m²${medio}. ${tipoSemPredio(im) ? 'Com o nome do prédio ou a rua, o valor fica mais certo.' : informada ? '' : 'Com a área do imóvel, o valor fica mais certo.'}</p>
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
    ponto: 'Com o preço e o aluguel que estão pedindo, a conta não depende dos anúncios.', locar: 'O aluguel pedido, o ramo e o faturamento são precisos para dizer sim ou não. Se o negócio é novo, use quanto ele espera faturar.', inquilino: 'O app procura o mesmo imóvel em cada bairro.', dono: 'Para comparar com a venda.',
  };
  /** Qual das perguntas a tela está fazendo. */
  const caso = () => { const o = marcado('es-objetivo'); return o === 'alugar' ? (marcado('es-classe') === 'residencial' && marcado('es-lado') === 'inquilino' ? 'inquilino' : 'dono') : o; };
  function telaEstudo() {
    const comercial = marcado('es-classe') === 'comercial';
    $('es-op-ponto').hidden = $('es-op-locar').hidden = !comercial; $('es-op-comprar').hidden = comercial;
    if (comercial && marcado('es-objetivo') === 'comprar') marcar('es-objetivo', 'ponto');
    if (!comercial && ['ponto', 'locar'].includes(marcado('es-objetivo'))) marcar('es-objetivo', 'comprar');
    const s = $('es-tipo'), sala = comercial && s.value === 'sala';
    // Sala não tem preço de venda: a pergunta de vender sai da tela.
    $('es-op-vender').hidden = sala;
    if (sala && marcado('es-objetivo') === 'vender') marcar('es-objetivo', 'alugar');
    const c = caso(), aluga = marcado('es-objetivo') === 'alugar';
    $('es-lado-campo').hidden = !aluga || comercial;
    $('es-alugar-nome').textContent = comercial ? 'Pôr para alugar' : 'Alugar';
    // Só os tipos da classe escolhida; lote não tem aluguel.
    for (const o of s.options) o.hidden = o.disabled = comercial !== COMERCIAL.includes(o.value) || (o.value === 'terreno' && aluga);
    if (s.selectedOptions[0].disabled) s.value = comercial ? 'comercial' : 'casa';
    const t = s.value;
    document.querySelectorAll('.es-campos [data-es]').forEach((x) => { x.hidden = !x.dataset.es.split(' ').includes(c) || (t === 'terreno' && x.querySelector('#es-aluguelHoje') && c === 'vender'); });
    $('es-pagou').closest('.field').hidden = !['vender', 'dono'].includes(c) || marcado('es-pessoa') === 'pj';
    $('es-aluguelHoje-rotulo').textContent = c === 'vender' ? 'Aluguel que ele rende (R$)' : 'Aluguel que paga hoje (R$)';
    $('es-conte').textContent = sala && c === 'dono' ? 'Para sala, ainda só temos preço de aluguel. O estudo não compara com a venda.' : CONTE[c];
    document.querySelector('.sv-conte').hidden = !document.querySelector('.es-campos [data-es]:not([hidden])');
    $('es-bairro-rotulo').textContent = c === 'inquilino' ? 'Bairros' : 'Bairro'; $('es-bairro-nota').hidden = c !== 'inquilino';
    $('es-bairro').placeholder = c === 'inquilino' ? 'Ex: Jundiaí, Maracanã, Vila Jaiara' : 'Ex: Jardim Europa';
    $('es-area-rotulo').textContent = t === 'terreno' ? 'Área do lote (m²)' : t === 'apartamento' ? 'Área privativa (m²)' : t === 'sala' ? 'Área da sala (m²)' : 'Área construída (m²)';
    $('es-acab-campo').hidden = !MORAR.includes(t);
    $('es-terreno-campo').hidden = t !== 'casa' || c === 'inquilino';
    $('es-endereco-campo').hidden = !['ponto', 'locar'].includes(c); $('es-faturamento').placeholder = c === 'locar' ? 'Ou quanto espera' : 'Opcional'; $('es-predio-campo').hidden = t !== 'apartamento' || c === 'inquilino';
  }
  async function montar(e) {
    e.preventDefault();
    if (busy) return;
    const objetivo = marcado('es-objetivo'), c = caso(), lado = c === 'inquilino' ? 'inquilino' : 'dono', pessoa = marcado('es-pessoa'), tipo = $('es-tipo').value, area = numero($('es-area').value);
    const bairros = c === 'inquilino' ? [...new Set($('es-bairro').value.split(',').map((x) => x.trim()).filter(Boolean))] : [$('es-bairro').value.trim()], bairro = bairros[0];
    if (!bairro || !area) { showError('Preencha o *bairro* e a *área*. Pode ser aproximada.'); return; }
    if (bairros.length > 4) { showError('Compare até *quatro bairros* por vez.'); return; }
    const terreno = $('es-terreno-campo').hidden ? 0 : numero($('es-terreno').value), novo = (finalidade, b) => imovelDe({ tipo, bairro: b || bairro, area, terreno, acabamento: $('es-acabamento').value, finalidade, predio: $('es-predio-campo').hidden ? '' : $('es-predio').value.trim() });
    // O imóvel que veio do Preço traz rua, cidade e critérios: eles valem aqui também, senão o valor sairia outro.
    const mesmo = trazido && assinatura(trazido.imovel) === assinatura(novo('venda')) ? trazido.imovel : null;
    const im = (finalidade) => {
      const x = novo(finalidade);
      if (!mesmo) return x;
      return { ...mesmo, area: x.area, finalidade, ...(x.predio ? { predio: x.predio } : {}), ...(mesmo.finalidade === finalidade ? {} : { descontoOferta: '', descontoMotivo: '' }) };
    };
    const dados = Object.fromEntries(DADOS.filter((k) => !$('es-' + k).closest('.field').hidden).map((k) => [k, numero($('es-' + k).value)]).filter(([, v]) => v));
    if (['ponto', 'locar'].includes(c)) dados.ramo = $('es-ramo').value.trim();
    if (c === 'locar' && !(dados.aluguelPedido && dados.ramo)) { showError('Preencha *quanto pedem de aluguel* e o *ramo do negócio*.'); return; }
    // Quem vai morar não precisa do preço de venda; lote não tem aluguel. O resto usa os dois.
    const quais = c === 'inquilino' ? bairros : tipo === 'terreno' ? ['venda'] : tipo === 'sala' || c === 'locar' ? ['aluguel'] : ['venda', 'aluguel'], principal = ['alugar', 'locar'].includes(objetivo) ? 'aluguel' : 'venda';
    busy = true; $('btn-es').disabled = true;
    showSpinner(c === 'inquilino' ? `Procurando o mesmo imóvel para alugar em ${bairros.length === 1 ? h(bairro) : `${bairros.length} bairros`}…` : quais.length > 1 ? 'Procurando imóveis parecidos à venda e para alugar…' : quais[0] === 'aluguel' ? `Procurando ${{ sala: 'salas', galpao: 'galpões' }[tipo] || 'lojas'} para alugar…` : 'Procurando lotes à venda…');
    try {
      const achados = {};
      const r = await Promise.allSettled(quais.map(async (f) => {
        const x = c === 'inquilino' ? novo('aluguel', f) : im(f);
        achados[f] = mesmo && mesmo.finalidade === f ? { imovel: x, amostras: trazido.amostras } : await buscar(x);
      }));
      // O preço de apoio pode faltar; o que responde à pergunta, não. No ponto comercial, os preços pedidos bastam.
      const caiu = c === 'inquilino' ? (r.every((x) => x.status === 'rejected') ? r[0] : null) : r[quais.indexOf(principal)];
      if (caiu && caiu.status === 'rejected' && !(c === 'ponto' && dados.pedido && dados.aluguelPedido) && c !== 'locar') throw caiu.reason;
      const partes = c === 'inquilino' ? { bairros: bairros.map((b) => achados[b] || { imovel: novo('aluguel', b), amostras: [] }) } : Object.fromEntries(quais.map((f) => [f, achados[f] || { imovel: im(f), amostras: [] }]));
      E = { corpo: { objetivo, lado, pessoa, dados, endereco: $('es-endereco-campo').hidden ? '' : $('es-endereco').value.trim(), ...partes }, id: null, mapa: null, pedido: null };
      await atualizar();
    } catch (err) { showError(err.message); }
    finally { busy = false; $('btn-es').disabled = false; }
  }
  const SINAL = { sim: 'M5 12.5l4.5 4.5L19 7.5', nao: 'M6 6l12 12M18 6L6 18', depende: 'M12 5v8M12 18.5v.01' };
  const EM_TESTE = '<em>Só para a equipe: este preço ainda não está firme.</em>';
  /** O estudo aberto: o que foi mandado para a conta, o número no Histórico e o pedido do cliente, se veio de um. */
  let E = null;
  /** Refaz a conta com o que está em E, guarda e redesenha. Nada é buscado de novo. */
  async function atualizar() {
    const r = await chamar(E.pedido ? `/api/pedidos/${E.pedido.id}/estudo` : '/api/estudo', { ...E.corpo, mapa: E.mapa, salvar: true, id: E.id });
    Object.assign(E, { corpo: r.corpo, opcoes: r.opcoes, id: r.id || E.id, estudo: r.estudo, guardado: r.guardado });
    if (E.pedido) E.pedido = r.pedido;
    const c = E.corpo, base = c.objetivo === 'alugar' ? c.aluguel || c.bairros.find((b) => b.amostras.length) || c.bairros[0] : (c.venda && c.venda.amostras.length ? c.venda : c.aluguel && c.aluguel.amostras.length ? c.aluguel : c.venda || c.aluguel);
    desenharEstudo(E.estudo, base.imovel, base.amostras.length ? base : null, c.bairros.length ? c.bairros.map((b) => b.imovel.bairro) : [base.imovel.bairro]);
  }
  /** Roda uma ação de um botão da tela, com o aviso ao lado dele. */
  async function comBotao(b, rotulo, avisoId, fazer) {
    const antes = b.textContent, a = $(avisoId);
    b.disabled = true; b.textContent = rotulo; if (a) a.textContent = '';
    try { await fazer(); } catch (err) { const x = $(avisoId); if (x) x.innerHTML = `<div class="px-aviso">${h(err.message)}</div>`; }
    b.disabled = false; b.textContent = antes;
  }

  // ── O que a equipe vê no ponto ──
  const PERGUNTA = { concorrentes: ['Concorrentes do mesmo ramo a até 500 metros'], movimento: ['Quem passa em 10 minutos', 'Conte na calçada do ponto, na hora em que o negócio mais vende.'], parar: ['Onde o cliente para'], entrar: ['Como ele entra'] };
  function campoVisita(aberto) {
    const o = E.opcoes, v = E.corpo.visita || {}, nomeDe = (k) => (k === 'parar' && /Caminhão/.test(o.parar.facil) ? ['O caminhão'] : PERGUNTA[k]);
    const agora = new Date(Date.now() - new Date().getTimezoneOffset() * 6e4).toISOString().slice(0, 16);
    return `<div class="sv-visita sv-ver"><h4>${aberto ? 'Visita ao ponto' : 'O que a equipe viu no ponto'}</h4><form onsubmit="ESTUDO.vimos(event)">
      ${Object.keys(o).map((k) => `<div class="field"><label for="vp-${k}">${nomeDe(k)[0]}</label>${nomeDe(k)[1] ? `<p class="px-note">${nomeDe(k)[1]}</p>` : ''}<select id="vp-${k}"><option value="">Ainda não vi</option>${Object.entries(o[k]).map(([c, t]) => `<option value="${h(c)}"${v[k] === c ? ' selected' : ''}>${h(t)}</option>`).join('')}</select></div>`).join('')}
      <div class="field"><label for="vp-quando">Dia e hora da visita</label><input id="vp-quando" type="datetime-local" value="${h(v.quando || agora)}" /></div>
      <button class="btn-primary" type="submit" id="vp-ok">Guardar a visita</button><div id="vp-aviso" aria-live="polite"></div></form></div>`;
  }
  function vimos(e) {
    e.preventDefault();
    const v = Object.fromEntries(Object.keys(E.opcoes).map((k) => [k, $('vp-' + k).value]).filter(([, x]) => x));
    if (!Object.keys(v).length && !E.corpo.visita) { $('vp-aviso').innerHTML = '<div class="px-aviso">Marque ao menos uma resposta.</div>'; return; }
    comBotao($('vp-ok'), 'Guardando', 'vp-aviso', async () => { await mudar({ visita: { lista: (E.corpo.visita || {}).lista || [], ...v, quando: $('vp-quando').value } }); window.scrollTo(0, 0); });
  }

  // ── Concorrentes: a visita da equipe e a contagem do Google ──
  function campoConcorrentes() {
    const v = (E.corpo.visita && E.corpo.visita.lista) || [];
    return `<div class="sv-visita"><h4>Os nomes dos concorrentes</h4>
      ${v.length ? `<ul class="sv-lista">${v.map((c, i) => `<li><span><b>${h(c.nome)}</b>${c.distancia ? `, a ${n0(c.distancia)} m` : ''}${c.obs ? `. ${h(c.obs)}` : ''}</span><button type="button" class="link" aria-label="Tirar ${h(c.nome)}" onclick="ESTUDO.tirarVisita(${i}, this)">Tirar</button></li>`).join('')}</ul>` : '<p class="px-note">Os nomes anotados aqui vão ao PDF.</p>'}
      <form onsubmit="ESTUDO.visita(event)">
        <div class="field"><label for="vi-nome">Concorrente</label><input id="vi-nome" maxlength="80" autocomplete="off" placeholder="Nome na fachada" /></div>
        <div class="row"><div class="field"><label for="vi-dist">Distância (m)</label><input id="vi-dist" inputmode="numeric" autocomplete="off" placeholder="Ex: 180" /></div>
        <div class="field"><label for="vi-obs">O que você viu</label><input id="vi-obs" maxlength="120" autocomplete="off" placeholder="Fila, horário, vaga" /></div></div>
        <button class="btn btn-sec" type="submit" id="vi-ok">Incluir na lista</button></form>
      <h4>Contagem do Google</h4>
      <div class="field"><label for="es-rua">Rua e número</label><input id="es-rua" maxlength="120" autocomplete="off" value="${h(E.corpo.endereco)}" placeholder="Ex: Rua Engenheiro Portela, 300" /></div>
      <button class="btn btn-sec" type="button" onclick="ESTUDO.contar(this)">Contar concorrentes</button>
      <div id="vi-aviso" aria-live="polite"></div></div>`;
  }
  function incluirVisita(e) {
    e.preventDefault();
    const nome = $('vi-nome').value.trim();
    if (!nome) { $('vi-nome').focus(); return; }
    const lista = [...((E.corpo.visita || {}).lista || []), { nome, distancia: numero($('vi-dist').value), obs: $('vi-obs').value.trim() }];
    comBotao($('vi-ok'), 'Guardando', 'vi-aviso', async () => { await mudar({ visita: { ...E.corpo.visita, lista } }); const c = $('vi-nome'); if (c) { c.scrollIntoView({ block: 'center' }); c.focus({ preventScroll: true }); } });
  }
  const tirarVisita = (i, b) => comBotao(b, 'Tirando', 'vi-aviso', () => mudar({ visita: { ...E.corpo.visita, lista: E.corpo.visita.lista.filter((_, k) => k !== i) } }));
  /** Muda uma parte do estudo sem perder a posição na página. Se a conta falhar, volta ao que era. */
  async function mudar(x) {
    const antes = E.corpo, y = window.scrollY;
    E.corpo = { ...E.corpo, endereco: $('es-rua') ? $('es-rua').value.trim() : E.corpo.endereco, ...x };
    try { await atualizar(); window.scrollTo(0, y); } catch (err) { E.corpo = antes; throw err; }
  }
  const contar = (b) => comBotao(b, 'Contando', 'vi-aviso', async () => {
    const im = (E.corpo.venda || E.corpo.aluguel).imovel, endereco = $('es-rua').value.trim(), r = await chamar('/api/estudo/concorrentes', { endereco, bairro: im.bairro, cidade: im.cidade, ramo: E.corpo.dados.ramo });
    E.mapa = r.mapa;
    await mudar({ endereco });
    if (r.aproximado) $('vi-aviso').innerHTML = '<p class="px-note">O mapa achou a rua, mas não o número. A contagem parte do meio da rua.</p>';
  });

  // ── PDF ──
  let P = { cliente: '', arquivo: null };
  const podeEnviar = () => !!(P.arquivo && navigator.canShare && navigator.canShare({ files: [P.arquivo] }));
  function papel(s) {
    P = { cliente: E.pedido ? E.pedido.nome || '' : P.de === E.id ? P.cliente : '', de: E.id, arquivo: null };
    return `<div class="px-sec am-pdf"><h3>PDF com a marca da Bens</h3>
      <div class="field"><label for="ep-cliente">Nome do cliente <span class="opt">Opcional.</span></label><input id="ep-cliente" maxlength="80" autocomplete="off" value="${h(P.cliente)}" /></div>
      <label class="am-assina"><input type="checkbox" id="ep-assina" /> Pôr minha assinatura</label>
      <div class="am-dois">${s.pode ? '<button type="button" class="btn-primary" onclick="ESTUDO.pdf(\'cliente\', this)">PDF do cliente</button>' : ''}<button type="button" class="btn btn-sec" onclick="ESTUDO.pdf('equipe', this)">PDF da equipe</button></div>
      ${s.pode ? '' : `<p class="px-note">O PDF do cliente sai quando ${s.veredito.certeza === 'falta' ? 'houver um sim ou um não' : 'os preços ficarem firmes'}.</p>`}
      <div id="ep-pronto" aria-live="polite"></div></div>`;
  }
  const gerarPdf = (versao, b) => comBotao(b, 'Gerando', 'ep-pronto', async () => {
    P.cliente = $('ep-cliente').value.trim(); P.arquivo = null;
    const res = await fetch('/api/relatorio-estudo', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...E.corpo, versao, cliente: P.cliente, assinar: $('ep-assina').checked }) });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Não consegui gerar o PDF.');
    P.arquivo = new File([await res.blob()], `estudo-${E.estudo.classe}-${versao}.pdf`, { type: 'application/pdf' });
    $('ep-assina').checked = false;
    // O iPhone só abre o menu de envio num toque novo, por isso há um segundo botão.
    $('ep-pronto').innerHTML = `<button type="button" class="btn-primary" onclick="ESTUDO.enviarPdf()">${podeEnviar() ? 'Enviar ou salvar' : 'Baixar'} o PDF ${versao === 'equipe' ? 'da equipe' : 'do cliente'}</button>`;
  });
  async function enviarPdf() {
    if (!P.arquivo) return;
    if (podeEnviar()) { try { await navigator.share({ files: [P.arquivo] }); return; } catch (e) { if (e.name === 'AbortError') return; } }
    const url = URL.createObjectURL(P.arquivo), a = document.createElement('a');
    a.href = url; a.download = P.arquivo.name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }

  // ── O estudo que veio de um cliente: conferir e entregar ──
  function doPedido(p, s) {
    const zap = `<a class="btn btn-sec" href="https://wa.me/${h(p.zap)}" target="_blank" rel="noopener">WhatsApp do cliente</a>`, quem = `<b>${h(p.nome || 'Cliente')}, ${h(p.whatsapp)}</b>`;
    const texto = { aguardando_pix: 'Ainda não pagou. O cliente vê só que dá para responder.', sem_preco: 'Os preços não ficaram firmes, e o cliente não foi cobrado.', entregue: 'Entregue. O estudo não muda mais.' }[p.status];
    if (p.status !== 'em_conferencia') return `<div class="sv-pedido">${quem}<p>${texto || ''}</p>${zap}</div>`;
    return `<div class="sv-pedido">${quem}<p>Já pagou. Confira os anúncios${s.objetivo === 'locar' ? ', visite o ponto' : s.classe === 'comercial' && s.objetivo === 'ponto' ? ', anote os concorrentes' : ''} e entregue. Depois de entregue, não muda mais.</p>
      <label class="am-assina"><input type="checkbox" id="pd-assina" /> Pôr minha assinatura no PDF</label>
      ${s.pode ? '<button type="button" class="btn-primary" onclick="ESTUDO.entregar(this)">Entregar ao cliente</button>' : `<p>${s.soFaltaVisita ? 'Falta a visita. Anote abaixo o que viu, e o botão de entregar aparece aqui.' : 'Os preços deixaram de estar firmes. Não dá para entregar assim.'}</p>`}${zap}<div id="pd-aviso" aria-live="polite"></div></div>`;
  }
  const entregar = (b) => comBotao(b, 'Entregando', 'pd-aviso', async () => {
    const r = await chamar(`/api/pedidos/${E.pedido.id}/entregar`, { assinar: $('pd-assina').checked });
    await atualizar();
    avisar(r.avisado ? 'Entregue. O cliente foi avisado no WhatsApp.' : 'Entregue. O aviso no WhatsApp é simulado: chame o cliente.');
  });

  /** Abre um estudo guardado: do Histórico (id) ou do pedido de um cliente. A conta é refeita, sem buscar. */
  async function abrir(corpo, { id = null, pedido = null } = {}) {
    E = { corpo: { ...corpo, bairros: corpo.bairros || [] }, id, mapa: null, pedido };
    showSpinner('Refazendo a conta com os anúncios guardados…');
    try { await atualizar(); } catch (err) { showError(err.message); }
  }

  function desenharSecao(x) {
    if (x.id === 'entorno') {
      const nomes = x.visita; x = { ...x, visita: null };
      return desenharParte({ ...x, texto: x.pendente ? x.texto : nomes && nomes.length && !x.linhas ? `${nomes.length} ${nomes.length === 1 ? 'concorrente visto' : 'concorrentes vistos'} na visita.` : x.texto }) + campoConcorrentes();
    }
    return desenharParte(x);
  }
  function desenharParte(x) {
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
    const tipo = TIPO[im.tipo] || TIPO.casa, onde = `<b>${tipo.nome} de ${n0(area)} m²</b><br>${h(bairros.join(', '))}, ${s.pessoa === 'pj' ? 'empresa' : 'pessoa física'}`;
    const ver = base ? '<button type="button" class="btn btn-sec am-salvar" onclick="ESTUDO.anuncios()">Ver os anúncios e a conta</button>' : '';
    if (!s.resposta) { mostrar('Estudo detalhado', 'sem resposta', `<div class="am-topo"><div class="am-onde">${onde}</div><div class="am-sem"><b>Ainda não dá para fazer este estudo</b><span>${h(s.motivo)}</span></div></div>${ver}`); return; }
    const v = s.veredito, valor = (x) => `<b>${rs(x)}${mes}</b>`;
    mostrar('Estudo detalhado', s.classe, `<div class="am-topo"><div class="am-onde">${onde}</div>
        <div class="sv-perg">${h(s.pergunta)}</div><div class="sv-resp">${h(v.resposta).replace(/R\$ /g, 'R$$&nbsp;')}</div><p class="sv-frase">${h(v.frase)}</p>
        <div class="sv-chave"><span>${h(s.resposta.rotulo)}</span>${valor(s.resposta.valor)}</div>
        <div class="sv-dois">${s.numeros.map((x) => `<div><small>${h(x.rotulo)}</small>${valor(x.valor)}</div>`).join('')}</div>
        ${v.certeza === 'indicio' ? '<p class="sv-indicio"><b>É um indício, não a resposta final.</b> Os preços usados ainda não estão firmes.</p>' : v.indicio ? `<p class="sv-indicio"><b>Só para a equipe, um indício:</b> ${h(v.indicio)}</p>` : ''}</div>
      ${aviso(s)}
      ${v.contas.length ? `<ul class="sv-contas">${v.contas.map((x) => `<li class="${x.tom}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${SINAL[x.tom]}"/></svg><b>${h(x.nome)}</b><p>${h(x.texto)}</p>${x.soEquipe && !x.falta && x.nome !== 'Concorrentes' ? EM_TESTE : ''}</li>`).join('')}</ul>` : ''}
      ${E.pedido ? doPedido(E.pedido, s) : ''}
      ${E.opcoes && !(E.pedido && E.pedido.status === 'entregue') ? campoVisita(v.contas.some((x) => x.falta)) : ''}
      ${s.secoes.map(desenharSecao).join('')}
      <div class="px-sec sv-sec"><h3>Antes de assinar</h3><ul class="sv-checar">${s.checar.map((x) => `<li>${h(x)}</li>`).join('')}</ul></div>
      ${papel(s)}
      ${ver}
      <p class="px-note">${E.pedido ? 'Este estudo fica com o pedido do cliente, fora do Histórico da equipe.' : E.guardado ? 'Guardado no Histórico.' : 'Não consegui guardar no Histórico.'} ${h(s.limites)}</p>`);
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
    $('es-terreno').value = tipo === 'casa' && im.area ? String(im.area).replace('.', ',') : ''; $('es-acabamento').value = im.acabamento || 'medio'; $('es-predio').value = tipo === 'apartamento' ? im.predio || im.endereco || '' : '';
    marcar('es-classe', COMERCIAL.includes(tipo) ? 'comercial' : 'residencial'); marcar('es-lado', 'dono');
    marcar('es-objetivo', im.finalidade === 'aluguel' ? 'alugar' : 'vender');
    telaEstudo();
  }

  window.VALOR_M2 = { calcular: valorM2, tela: tipoM2, copiar: (b) => copiar(M.texto, b), anuncios: () => abrirConta(M && { imovel: M.im, amostras: M.amostras }) };
  window.ESTUDO = { montar, abrir, entregar, visita: incluirVisita, tirarVisita, contar, vimos, pdf: gerarPdf, enviarPdf, tela: telaEstudo, anuncios: () => abrirConta(trazido), doPreco: () => levar(AMOSTRAGEM.dados()), doM2: () => levar(M && { imovel: M.im, amostras: M.amostras }) };
})();
