// ── Negócios fechados: o preço que foi pago, digitado pela equipe. Entra nas contas do bairro sem gastar busca ──
(function () {
  const $ = (id) => document.getElementById(id);
  const h = (t) => String(t == null ? '' : t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const rs = (v) => 'R$ ' + Math.round(Number(v) || 0).toLocaleString('pt-BR');
  const numero = (t) => { t = String(t || '').replace(/[^\d.,]/g, ''); if (t.includes(',')) t = t.replace(/\./g, '').replace(',', '.'); else if (/^\d{1,3}(\.\d{3})+$/.test(t)) t = t.replace(/\./g, ''); return Number(t) || 0; };
  const NOME = { casa: 'Casa', apartamento: 'Apartamento', terreno: 'Lote', loja: 'Loja', sala: 'Sala', galpao: 'Galpão' };

  function tela() {
    const aluga = document.querySelector('[name=nf-finalidade]:checked').value === 'aluguel', s = $('nf-tipo'), lote = s.querySelector('[value=terreno]');
    lote.hidden = lote.disabled = aluga; if (aluga && s.value === 'terreno') s.value = 'casa';
    $('nf-area-rotulo').textContent = s.value === 'terreno' ? 'Área do lote (m²)' : s.value === 'apartamento' ? 'Área privativa (m²)' : 'Área construída (m²)';
    $('nf-rua-rotulo').textContent = s.value === 'apartamento' ? 'Prédio ou rua' : 'Rua';
    $('nf-valor-rotulo').textContent = aluga ? 'Aluguel fechado, por mês (R$)' : 'Fechou por (R$)'; $('nf-pedido-rotulo').textContent = aluga ? 'Aluguel pedido (R$)' : 'Foi anunciado por (R$)';
  }
  async function guardar(e) {
    e.preventDefault();
    const v = (id) => $(id).value.trim(), aviso = $('nf-aviso'), b = $('nf-ok'), tipo = v('nf-tipo'), comercial = ['loja', 'sala', 'galpao'].includes(tipo);
    const falta = !v('nf-bairro') ? ['nf-bairro', 'Escreva o bairro.'] : !numero(v('nf-area')) ? ['nf-area', 'Escreva a área em m².'] : !numero(v('nf-valor')) ? ['nf-valor', 'Escreva por quanto fechou.'] : null;
    if (falta) { aviso.innerHTML = `<div class="px-aviso">${falta[1]}</div>`; $(falta[0]).focus(); return; }
    b.disabled = true; b.textContent = 'Guardando'; aviso.textContent = '';
    try {
      const res = await fetch('/api/fechamento', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cidade: 'Anápolis', bairro: v('nf-bairro'), endereco: v('nf-rua'), tipo: comercial ? 'comercial' : tipo, uso: comercial ? tipo : null,
        finalidade: document.querySelector('[name=nf-finalidade]:checked').value, metragem: numero(v('nf-area')), valorFechado: numero(v('nf-valor')), valorAnunciado: numero(v('nf-pedido')), fechadoEm: v('nf-data') || null }) });
      const d = await res.json().catch(() => ({}));
      if (!res.ok || d.error) throw new Error(d.error || 'Não consegui guardar. Tente de novo.');
      // O bairro e o tipo ficam: quem digita os contratos costuma ter vários parecidos.
      ['nf-rua', 'nf-area', 'nf-valor', 'nf-pedido'].forEach((id) => { $(id).value = ''; });
      aviso.innerHTML = '<p class="px-note">Guardado. Entra na próxima conta deste bairro.</p>'; await listar();
    } catch (err) { aviso.innerHTML = `<div class="px-aviso">${h(err.message)}</div>`; }
    b.disabled = false; b.textContent = 'Guardar negócio';
  }
  async function listar() {
    const box = $('nf-lista');
    try {
      const d = await (await fetch('/api/fechamentos')).json();
      if (!Array.isArray(d.lista)) throw new Error();
      box.innerHTML = d.lista.length ? d.lista.map((x) => `<div class="ft"><div class="ft-tx"><b>${NOME[x.uso || (x.tipo === 'comercial' ? 'loja' : x.tipo)] || 'Imóvel'} de ${Math.round(x.metragem)} m², ${rs(x.valor)}${x.finalidade === 'aluguel' ? ' por mês' : ''}</b><small>${h([x.endereco, x.bairro].filter(Boolean).join(', '))} · ${h(x.quando)}</small></div>${d.podeApagar ? `<button type="button" class="btn btn-ghost btn-sm danger" data-fechado="${x.id}">Apagar</button>` : ''}</div>`).join('') : '<p class="ft-sub">Nenhum negócio guardado ainda.</p>';
    } catch { box.innerHTML = '<p class="ft-sub">Não consegui abrir a lista agora.</p>'; }
  }
  document.addEventListener('click', async (e) => {
    const b = e.target.closest && e.target.closest('[data-fechado]');
    if (!b) return;
    // Dois toques: o primeiro pergunta, o segundo apaga.
    if (!b.dataset.certeza) { b.dataset.certeza = '1'; b.textContent = 'Apagar mesmo?'; setTimeout(() => { if (b.isConnected) { delete b.dataset.certeza; b.textContent = 'Apagar'; } }, 4000); return; }
    b.disabled = true;
    const res = await fetch('/api/fechamento/' + b.dataset.fechado, { method: 'DELETE' }).catch(() => null);
    if (res && res.ok) listar(); else { b.disabled = false; window.avisar('Não consegui apagar. Tente de novo.'); }
  });
  window.FECHADOS = { tela, guardar, abrir() { tela(); listar(); } };
})();
