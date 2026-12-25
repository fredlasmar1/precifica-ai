// ── Fontes: situação de cada uma e um teste de verdade, por parte do app ──
(function () {
  const h = (t) => String(t == null ? '' : t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const PARTES = [
    ['preco', 'Para o preço', 'O preço usa só estas. Se uma faltar, as outras seguem.'],
    ['inteligencia', 'Para a inteligência', 'Estas nunca mexem no preço.'],
  ];
  const ESTADO = { ok: 'Funcionando', fora: 'Fora do ar', desligada: 'Desligada', 'sem-teste': 'Ligada' };
  let lista = [], testando = new Set();

  function linha(f) {
    const roda = testando.has(f.id);
    const texto = roda ? 'Testando…' : `${ESTADO[f.estado] || ''}: ${f.texto}`;
    return `<div class="ft"><div class="ft-tx"><b>${h(f.nome)}</b><small>${h(f.paraQue)}. ${h(f.custo)}.</small>
      <small class="ft-est ${roda ? '' : h(f.estado)}">${h(texto)}</small></div>
      ${f.estado === 'desligada' ? '' : `<button type="button" class="btn btn-sec btn-sm" data-fonte="${h(f.id)}"${roda ? ' disabled' : ''}>Testar</button>`}</div>`;
  }
  function desenhar() {
    document.getElementById('fontes-lista').innerHTML = PARTES.map(([id, titulo, sub]) =>
      `<h2 class="ft-h">${titulo}</h2><p class="ft-sub">${sub}</p>${lista.filter((f) => f.parte === id).map(linha).join('')}`).join('');
  }
  async function carregar() {
    try {
      const d = await (await fetch('/api/fontes')).json();
      if (Array.isArray(d)) { lista = d; desenhar(); }
    } catch { document.getElementById('fontes-lista').textContent = 'Não consegui ver as fontes agora. Tente de novo.'; }
  }
  async function testar(id) {
    testando.add(id); desenhar();
    let r;
    try {
      r = await (await fetch('/api/fontes/testar', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }) })).json();
    } catch { r = { error: true }; }
    testando.delete(id);
    lista = lista.map((f) => (f.id !== id ? f : r && !r.error ? r : { ...f, estado: 'fora', texto: 'o teste não voltou' }));
    desenhar();
  }
  document.addEventListener('click', (e) => {
    const b = e.target.closest && e.target.closest('[data-fonte]');
    if (b) testar(b.dataset.fonte);
  });
  window.FONTES = { carregar };
})();
