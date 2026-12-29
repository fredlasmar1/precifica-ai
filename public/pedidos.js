// ── Pedidos dos clientes, do lado da equipe: quem pediu, o que falta e o estudo para conferir ──
(function () {
  const h = (t) => String(t == null ? '' : t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const reais = (c) => 'R$ ' + (c / 100).toLocaleString('pt-BR', { minimumFractionDigits: c % 100 ? 2 : 0, maximumFractionDigits: 2 });
  const dia = (d) => new Date(d).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }).replace(',', ' às');
  const ESTADO = {
    em_conferencia: ['fora', 'Pago. Confira e entregue.'], aguardando_pix: ['desligada', 'Esperando o Pix'], entregue: ['ok', 'Entregue'],
    sem_preco: ['', 'Sem preço firme, não foi cobrado'], falhou: ['', 'A busca não terminou, não foi cobrado'], procurando: ['', 'Procurando agora'],
  };
  const zap = (p) => `<a class="btn btn-sec btn-sm" href="https://wa.me/${h(p.zap)}" target="_blank" rel="noopener" aria-label="WhatsApp de ${h(p.nome || p.whatsapp)}">WhatsApp</a>`;
  function linha(p) {
    const [cor, texto] = ESTADO[p.status] || ['', p.status], abre = p.servico !== 'm2' && !['procurando', 'falhou'].includes(p.status);
    return `<div class="ft"><div class="ft-tx"><b>${h(p.titulo)}</b><small>${h(p.nome || 'Sem nome')}, ${h(p.whatsapp)}</small><small>${p.detalhe ? h(p.detalhe) + ' · ' : ''}${dia(p.criado_em)} · ${p.gratis ? 'grátis' : reais(p.centavos)}</small>
      <small class="ft-est ${cor}">${texto}${p.avisar ? '. Pediu para ser avisado.' : ''}</small></div><div class="pd-bts">${abre ? `<button type="button" class="btn ${p.status === 'em_conferencia' ? 'btn-pri' : 'btn-sec'} btn-sm" data-pedido="${p.id}">Abrir</button>` : ''}${zap(p)}</div></div>`;
  }
  async function ler() {
    const res = await fetch('/api/pedidos'), d = await res.json().catch(() => null);
    if (!res.ok || !Array.isArray(d)) { const e = new Error((d && d.error) || 'Não consegui abrir os pedidos agora.'); e.fechada = res.status === 503; throw e; }
    return d;
  }
  async function carregar() {
    const box = document.getElementById('pedidos-lista');
    try {
      const l = await ler(), conferir = l.filter((p) => p.status === 'em_conferencia'), resto = l.filter((p) => p.status !== 'em_conferencia');
      box.innerHTML = `<a class="btn btn-sec pd-area" href="/cliente/" target="_blank" rel="noopener">Abrir a área do cliente</a>
        ${conferir.length ? `<h2 class="ft-h">Para conferir</h2>${conferir.map(linha).join('')}` : ''}<h2 class="ft-h">${conferir.length ? 'Os outros' : 'Pedidos'}</h2>${resto.map(linha).join('') || '<p class="ft-sub">Nenhum pedido ainda.</p>'}`;
    } catch (e) { box.innerHTML = e.fechada ? '<h2 class="ft-h">A área do cliente está fechada</h2><p class="ft-sub">Ela abre para teste quando o app da equipe tiver senha (APP_SENHA, na Railway). Sem isso, um cliente poderia ver o que é da equipe.</p>' : `<p class="ft-sub">${h(e.message)}</p>`; }
  }
  /** No Início, só aparece se há estudo pago esperando. */
  async function avisar() {
    const b = document.getElementById('ini-pedidos');
    if (!b) return;
    try { const n = (await ler()).filter((p) => p.status === 'em_conferencia').length; b.hidden = !n; b.querySelector('b').textContent = n === 1 ? '1 estudo pago para conferir' : `${n} estudos pagos para conferir`; } catch { b.hidden = true; }
  }
  document.addEventListener('click', async (e) => {
    const b = e.target.closest && e.target.closest('[data-pedido]');
    if (!b) return;
    b.disabled = true;
    try {
      const res = await fetch('/api/pedidos/' + b.dataset.pedido), d = await res.json();
      if (!res.ok || !d.corpo) throw new Error(d.error || 'Este pedido não tem estudo para abrir.');
      await ESTUDO.abrir(d.corpo, { pedido: d.pedido });
    } catch (err) { avisarTela(err.message); }
    b.disabled = false;
  });
  const avisarTela = (t) => window.avisar(h(t));
  window.PEDIDOS = { carregar, avisar };
})();
