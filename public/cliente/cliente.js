// Área do cliente: pergunta, confirma o WhatsApp, vê a resposta, paga e guarda as consultas dele.
// Uma tela por endereço (#/...), para o botão de voltar do celular funcionar. Nenhum preço é calculado aqui.
(function () {
  const $ = (id) => document.getElementById(id);
  const h = (t) => String(t == null ? '' : t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const n0 = (v) => Math.round(Number(v) || 0).toLocaleString('pt-BR'), rs = (v) => (v == null ? '' : `${v < 0 ? '− ' : ''}R$ ${n0(Math.abs(v))}`);
  const m2 = (v) => (v < 100 ? 'R$ ' + v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : rs(Math.round(v / 10) * 10));
  const reais = (c) => 'R$ ' + (c / 100).toLocaleString('pt-BR', { minimumFractionDigits: c % 100 ? 2 : 0, maximumFractionDigits: 2 });
  const numero = (t) => { t = String(t || '').replace(/[^\d.,]/g, ''); if (t.includes(',')) t = t.replace(/\./g, '').replace(',', '.'); else if (/^\d{1,3}(\.\d{3})+$/.test(t)) t = t.replace(/\./g, ''); return Number(t) || 0; };
  const marcado = (f, nome) => (f.querySelector(`[name="${nome}"]:checked`) || {}).value;
  const ZAP = 'https://wa.me/5562999739596';
  const CERTO = 'M5 12.5l4.5 4.5L19 7.5', SINAL = { sim: CERTO, nao: 'M6 6l12 12M18 6L6 18', depende: 'M12 5v8M12 18.5v.01' }, icone = (d) => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;
  let EU = null, relogio = null, rascunho = {};   // rascunho: o último formulário, para voltar preenchido

  // O pedido já mandado espera aqui enquanto ele confirma o WhatsApp. Sai ao abrir outra tela ou fechar a aba.
  const guarda = { ler: () => { try { return JSON.parse(sessionStorage.getItem('pa_pedido')); } catch { return null; } }, por: (x) => { try { x ? sessionStorage.setItem('pa_pedido', JSON.stringify(x)) : sessionStorage.removeItem('pa_pedido'); } catch {} } };

  async function chamar(caminho, corpo) {
    let res;
    try { res = await fetch('/api/cliente/' + caminho, corpo === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo) }); }
    catch { throw new Error('Sem conexão. Tente de novo.'); }
    const d = await res.json().catch(() => ({}));
    if (!res.ok) { const e = new Error(d.error || 'Não consegui agora. Tente de novo.'); Object.assign(e, d, { http: res.status }); throw e; }
    return d;
  }
  function tela(cabeca, corpo) { $('cabeca').innerHTML = cabeca; $('corpo').innerHTML = corpo; }
  const ir = (para) => { if (location.hash === para) abrir(); else location.hash = para; };
  /** Liga o formulário: trava o botão enquanto espera e mostra o erro acima dele. */
  function ligar(f, rotulo, fazer) {
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      const b = f.querySelector('button[type=submit]'), antes = b.textContent, erro = f.querySelector('.erro');
      b.disabled = true; b.textContent = rotulo; erro.textContent = '';
      try { await fazer(f); } catch (err) { erro.textContent = err.message; }
      b.disabled = false; b.textContent = antes;
    });
  }
  const seg = (nome, legenda, ops, sel) => `<fieldset><legend>${legenda}</legend><div class="seg">${ops.map(([v, t]) => `<label><input type="radio" name="${nome}" value="${v}"${v === sel ? ' checked' : ''} /><span>${t}</span></label>`).join('')}</div></fieldset>`;
  const campo = (id, rotulo, x = {}) => `<div data-c="${id}"><label for="${id}">${rotulo}${x.op ? ' <span class="op">Opcional</span>' : ''}</label><input id="${id}" ${x.texto ? '' : 'inputmode="decimal"'} autocomplete="${x.auto || 'off'}" maxlength="${x.max || 120}" placeholder="${x.ex || ''}" /></div>`;
  const TIPOS = [['casa', 'Casa'], ['apartamento', 'Apartamento'], ['terreno', 'Lote'], ['comercial', 'Loja'], ['galpao', 'Galpão'], ['sala', 'Sala']], COMERCIAL = ['comercial', 'galpao', 'sala'];
  const selecao = (id, rotulo, ops, sel) => `<div data-c="${id}"><label for="${id}">${rotulo}</label><select id="${id}">${ops.map(([v, t]) => `<option value="${v}"${v === sel ? ' selected' : ''}>${t}</option>`).join('')}</select></div>`;
  const ACABA = [['simples', 'Simples'], ['medio', 'Médio'], ['alto', 'Alto padrão']], rotuloArea = (t) => (t === 'terreno' ? 'Área do lote (m²)' : t === 'apartamento' ? 'Área privativa (m²)' : t === 'sala' ? 'Área da sala (m²)' : 'Área construída (m²)');
  const levaEstudo = (tipo) => { const com = COMERCIAL.includes(tipo), preco = reais(EU.precos[com ? 'comercial' : 'residencial']); return (com ? [['locar', 'Este ponto é bom para alugar?', 'Sim ou não, com visita da nossa equipe'], ['ponto', 'Comprar ou alugar o ponto?', 'Custo por mês, faturamento e concorrentes'], tipo === 'sala' ? ['alugar', 'Vale a pena alugar?', 'Quanto pedir e quanto sobra'] : ['vender', 'Vale a pena vender?', 'Quanto sobra e quanto rende']] : [['comprar', 'Vale a pena comprar?', 'Preço, parcela e aluguel'], ['vender', 'Vale a pena vender?', 'Por quanto anunciar e quanto sobra']]).map(([o, t, s]) => `<a class="leva" href="#/estudo/${tipo}/${o}"><span><b>${t}</b><small>${s}</small></span><strong>${preco}</strong></a>`).join(''); };

  // ── Início: a consulta do m² ──
  function inicio() {
    const c = EU.cliente, gratis = !c || c.gratis, a = rascunho.servico === 'm2' ? rascunho : {};
    tela(`<h1 tabindex="-1">Quanto vale o m² do seu imóvel?</h1><p class="sub">${gratis ? 'A primeira consulta é grátis.' : `Cada consulta custa ${reais(EU.precos.m2)}. Só paga se acharmos o preço.`}</p>`,
      `<form id="f" novalidate>${seg('fin', 'Quero saber o preço de', [['venda', 'Venda'], ['aluguel', 'Aluguel']], a.finalidade || 'venda')}
        ${selecao('tipo', 'O que é', TIPOS, a.tipo || 'casa')}${campo('bairro', 'Bairro em Anápolis', { texto: 1, max: 60, ex: 'Ex: Jardim Europa' })}${campo('predio', 'Prédio ou rua', { op: 1, texto: 1, max: 80, ex: 'Nome do prédio' })}
        <div class="dois">${campo('area', 'Área (m²)', { ex: 'Ex: 150' })}${selecao('acabamento', 'Acabamento', ACABA, a.acabamento || 'medio')}</div>
        <div class="erro" role="alert"></div><button type="submit">Consultar</button></form>
      <h2>Precisa decidir?</h2><p class="nota" style="margin:-4px 0 12px">O estudo responde com a conta inteira, conferida por um corretor da Bens.</p>
      <a class="leva" href="#/estudo/casa/comprar"><span><b>Estudo residencial</b><small>Comprar, vender ou alugar casa, apartamento ou lote</small></span><strong>${reais(EU.precos.residencial)}</strong></a>
      <a class="leva" href="#/estudo/comercial/locar"><span><b>Estudo comercial</b><small>Comprar, vender ou alugar loja, sala ou galpão</small></span><strong>${reais(EU.precos.comercial)}</strong></a>`);
    const f = $('f'), ajusta = () => { const t = $('tipo').value, lote = $('tipo').querySelector('[value=terreno]'), sala = $('tipo').querySelector('[value=sala]'), aluga = marcado(f, 'fin') === 'aluguel'; lote.hidden = lote.disabled = aluga; sala.disabled = !aluga; sala.textContent = aluga ? 'Sala' : 'Sala (só aluguel)'; if (aluga && t === 'terreno') $('tipo').value = 'casa'; if (!aluga && t === 'sala') $('tipo').value = 'comercial'; f.querySelector('[data-c=acabamento]').hidden = !['casa', 'apartamento'].includes($('tipo').value); f.querySelector('[data-c=predio]').hidden = $('tipo').value !== 'apartamento'; f.querySelector('[for=area]').textContent = rotuloArea($('tipo').value); };
    $('bairro').value = a.bairro || ''; $('predio').value = a.predio || ''; $('area').value = a.area ? String(a.area).replace('.', ',') : '';
    f.addEventListener('change', ajusta); ajusta();
    ligar(f, 'Consultando', () => pedir({ servico: 'm2', finalidade: marcado(f, 'fin'), tipo: $('tipo').value, bairro: $('bairro').value.trim(), area: numero($('area').value), acabamento: $('acabamento').value, predio: $('tipo').value === 'apartamento' ? $('predio').value.trim() : '' }));
  }
  /** Manda o pedido; sem WhatsApp confirmado, guarda e vai confirmar primeiro. */
  async function pedir(p) {
    if (!p.bairro) throw new Error('Escreva o nome do bairro.');
    if (!p.area) throw new Error('Escreva a área em m². Pode ser aproximada.');
    guarda.por(p); rascunho = p;
    if (!EU.cliente) { ir('#/entrar'); return; }
    let r;
    try { r = await chamar('consultas', p); } catch (e) { if (e.entrar) { EU.cliente = null; ir('#/entrar'); return; } throw e; }
    guarda.por(null); rascunho = {}; ir('#/consulta/' + r.id);
  }

  // ── Estudo ──
  const PERGUNTAS = { residencial: [['comprar', 'Comprar'], ['vender', 'Vender'], ['alugar', 'Alugar']], comercial: [['locar', 'Alugar o ponto'], ['ponto', 'Comprar ou alugar'], ['vender', 'Vender'], ['alugar', 'Pôr para alugar']] };
  // Quais campos cada pergunta usa. Os da primeira lista são obrigatórios.
  const PEDE = { comprar: [['pedido'], ['renda', 'entrada', 'taxa', 'prazo', 'aluguelHoje', 'condominio', 'iptu']], vender: [[], ['pagou', 'aluguelHoje', 'proposta']], dono: [[], ['pagou']], inquilino: [[], ['orcamento']], locar: [['aluguelPedido', 'ramo', 'faturamento', 'endereco'], ['ticket', 'condominio', 'iptu']], ponto: [['pedido', 'aluguelPedido', 'ramo'], ['endereco', 'faturamento', 'ticket', 'entrada', 'taxa', 'prazo', 'condominio', 'iptu']] };
  const CAMPO = { pedido: ['Pedem pela compra (R$)'], aluguelPedido: ['Pedem de aluguel (R$)'], ramo: ['Ramo do negócio', 'Ex: farmácia'], renda: ['Renda da família por mês (R$)'], entrada: ['Entrada (R$)'], taxa: ['Juros do banco (% ao ano)', 'Da proposta'], prazo: ['Prazo (anos)', 'Da proposta'], aluguelHoje: ['Aluguel que você paga hoje (R$)'], condominio: ['Condomínio por mês (R$)'], iptu: ['IPTU por ano (R$)'], pagou: ['Quanto pagou por ele (R$)'], proposta: ['Proposta que recebeu (R$)'], orcamento: ['Pode pagar por mês (R$)'], endereco: ['Rua e número', 'Para ver o entorno'], faturamento: ['Fatura por mês (R$)'], ticket: ['Venda média por cliente (R$)'] };
  function estudo(tipoIni, objIni) {
    const a = rascunho.servico === 'estudo' && rascunho.tipo === tipoIni ? rascunho : {}, tipo0 = a.tipo || (TIPOS.some(([t]) => t === tipoIni) ? tipoIni : 'casa'), com = COMERCIAL.includes(tipo0), classe = com ? 'comercial' : 'residencial', objetivos = PERGUNTAS[classe].filter(([o]) => !(tipo0 === 'terreno' && o === 'alugar') && !(tipo0 === 'sala' && o === 'vender')), obj0 = (objetivos.some(([o]) => o === objIni) ? objIni : objetivos[0][0]);
    const tipos = TIPOS.filter(([t]) => COMERCIAL.includes(t) === com);
    tela(`<h1 tabindex="-1">Estudo ${classe}</h1><p class="sub">${reais(EU.precos[classe])}. Você só paga se os preços forem firmes.</p>`,
      `<form id="f" novalidate>${selecao('tipo', 'O imóvel é', tipos, tipo0)}${seg('obj', 'Quero saber se vale', objetivos, obj0)}
        <div data-c="lado">${seg('lado', 'Nesse aluguel, eu sou', [['inquilino', 'Quem vai morar'], ['dono', 'O dono']], a.lado || 'inquilino')}</div>
        ${seg('pessoa', 'O estudo é para', [['pf', 'Mim'], ['pj', 'Minha empresa']], a.pessoa || (com ? 'pj' : 'pf'))}
        ${campo('bairro', 'Bairro em Anápolis', { texto: 1, max: 260, ex: 'Ex: ' + (com ? 'Centro' : 'Jardim Europa') })}${campo('predio', 'Prédio ou rua', { op: 1, texto: 1, max: 80, ex: 'Nome do prédio' })}
        <div class="dois">${campo('area', 'Área (m²)')}${selecao('acabamento', 'Acabamento', ACABA, a.acabamento || 'medio')}${campo('terreno', 'Terreno (m²)', { ex: 'Se souber' })}</div>
        ${tipo0 === 'sala' ? '<p class="nota">Para sala, ainda só temos preço de aluguel.</p>' : ''}<div id="mais"></div><div class="erro" role="alert"></div><button type="submit">Procurar os preços</button></form>
      <p class="nota" id="como"></p>`);
    const f = $('f'), valores = { ...(a.dados || {}), endereco: a.endereco };
    let ultimo = '';
    const caso = () => { const o = marcado(f, 'obj'); return o !== 'alugar' ? o : !com && marcado(f, 'lado') === 'inquilino' ? 'inquilino' : 'dono'; };
    const ajusta = (e) => {
      if (e && e.target.id === 'tipo' && ['terreno', 'sala'].includes(e.target.value) !== (objetivos.length < PERGUNTAS[classe].length)) { rascunho = ler(); location.hash = `#/estudo/${rascunho.tipo}/${rascunho.objetivo}`; return; }
      const c = caso(), t = $('tipo').value;
      f.querySelector('[data-c=lado]').hidden = com || marcado(f, 'obj') !== 'alugar';
      f.querySelector('[data-c=acabamento]').hidden = !['casa', 'apartamento'].includes(t); f.querySelector('[data-c=terreno]').hidden = t !== 'casa' || c === 'inquilino'; f.querySelector('[data-c=predio]').hidden = t !== 'apartamento' || c === 'inquilino';
      const visita = c === 'locar';
      document.querySelector('#cabeca .sub').textContent = `${reais(EU.precos[classe])}. Você só paga se ${visita ? 'a conta puder ser feita' : 'os preços forem firmes'}.`;
      $('como').textContent = visita ? 'Depois do Pix, a equipe da Bens visita o ponto: conta os concorrentes e quem passa, e vê como se chega. Aí o estudo chega aqui, com o sim ou o não e o PDF.' : 'Primeiro o app procura os preços. Se forem firmes, aparece o Pix. Depois um corretor confere e o estudo chega aqui, com o PDF.';
      f.querySelector('[for=area]').textContent = rotuloArea(t); f.querySelector('[for=bairro]').innerHTML = c === 'inquilino' ? 'Bairros para comparar <span class="op">Até quatro, com vírgula</span>' : 'Bairro em Anápolis';
      const chave = c + (t === 'terreno');
      if (chave === ultimo) return;
      f.querySelectorAll('#mais input').forEach((x) => { valores[x.id] = x.value; }); ultimo = chave;
      const [precisa, ajuda] = PEDE[c], lista = (l, op) => l.map((k) => campo(k, k === 'aluguelHoje' && c === 'vender' ? 'Aluguel que ele rende (R$)' : CAMPO[k][0], { op, texto: k === 'ramo' || k === 'endereco', ex: CAMPO[k][1] })).join(''), usa = t === 'terreno' ? ajuda.filter((k) => !['aluguelHoje', 'condominio'].includes(k)) : ajuda;
      $('mais').innerHTML = `<div style="display:grid;gap:16px">${lista(precisa)}${usa.length ? `<p class="nota" style="margin:4px 0 0">Quanto mais você souber, mais completa a resposta.</p>${lista(usa, 1)}` : ''}</div>`;
      Object.entries(valores).forEach(([k, v]) => { if (v && $(k)) $(k).value = typeof v === 'number' ? String(v).replace('.', ',') : v; });
    };
    $('bairro').value = a.bairro || ''; $('predio').value = a.predio || ''; $('area').value = a.area ? String(a.area).replace('.', ',') : ''; $('terreno').value = a.terreno ? String(a.terreno).replace('.', ',') : '';
    f.addEventListener('change', ajusta); ajusta();
    ligar(f, 'Procurando', () => {
      const p = ler(), c = caso(), dados = p.dados;
      const falta = PEDE[c][0].find((k) => k !== 'endereco' && !dados[k]);
      if (p.bairro && p.area && !falta && PEDE[c][0].includes('endereco') && !p.endereco) throw new Error('Escreva a rua e o número. A equipe visita o ponto.');
      if (p.bairro && p.area && falta) throw new Error({ pedido: 'Escreva quanto pedem pela compra.', aluguelPedido: 'Escreva quanto pedem de aluguel.', ramo: 'Escreva o ramo do negócio.', faturamento: 'Escreva quanto o negócio fatura, ou espera faturar.' }[falta]);
      return pedir(p);
    });
    function ler() {
      const dados = {}, c = caso();
      [...PEDE[c][0], ...PEDE[c][1]].forEach((k) => { if (!$(k) || k === 'endereco') return; const v = k === 'ramo' ? $(k).value.trim() : numero($(k).value); if (v) dados[k] = v; });
      return { servico: 'estudo', tipo: $('tipo').value, objetivo: marcado(f, 'obj'), lado: marcado(f, 'lado'), pessoa: marcado(f, 'pessoa'), bairro: $('bairro').value.trim(), area: numero($('area').value), terreno: $('terreno').closest('[hidden]') ? 0 : numero($('terreno').value), acabamento: $('acabamento').value, predio: $('predio').value.trim(), endereco: $('endereco') ? $('endereco').value.trim() : '', dados };
    }
  }

  // ── WhatsApp ──
  function entrar() {
    if (EU.cliente) { ir(guarda.ler() ? '#/' : '#/minhas'); return; }
    const pediu = !!guarda.ler();
    tela(`<h1 tabindex="-1">Confirme seu WhatsApp</h1><p class="sub">${pediu ? 'Depois disso, mostramos a resposta.' : 'Para ver suas consultas.'}</p>`,
      `<form id="f" novalidate>${campo('nome', 'Seu nome', { texto: 1, max: 80, auto: 'name' })}${campo('zap', 'Seu WhatsApp', { ex: '(62) 9 0000-0000', auto: 'tel-national' })}
        <div class="erro" role="alert"></div><button type="submit">Receber o código</button></form><p class="nota">Usamos seu nome e número só para as suas consultas. Você pode apagar tudo quando quiser.</p>`);
    $('zap').type = 'tel';
    ligar($('f'), 'Enviando', async () => { const nome = $('nome').value.trim(), whatsapp = $('zap').value; if (!nome) throw new Error('Escreva seu nome.'); confirmar(nome, whatsapp, await chamar('codigo', { whatsapp })); });
  }
  function confirmar(nome, whatsapp, r) {
    tela(`<h1 tabindex="-1">Digite o código</h1><p class="sub">Mandamos para ${h(r.whatsapp)}.</p>`,
      `<form id="f" novalidate><div><label for="codigo">Código de 6 números</label><input id="codigo" inputmode="numeric" autocomplete="one-time-code" maxlength="6" /></div>
        ${r.codigoDeTeste ? `<p class="nota">Teste: nenhuma mensagem foi enviada. O código é <b>${h(r.codigoDeTeste)}</b>.</p>` : ''}
        <div class="erro" role="alert"></div><button type="submit">Confirmar</button></form><div class="pilha"><button type="button" class="liso" id="outro">Pedir outro código ou trocar o número</button></div>`);
    $('codigo').focus(); $('outro').onclick = entrar;
    ligar($('f'), 'Confirmando', async () => {
      await chamar('entrar', { nome, whatsapp, codigo: $('codigo').value }); await quemSou();
      const p = guarda.ler();
      if (!p) { ir('#/minhas'); return; }
      // Se a consulta for recusada agora, ele volta ao formulário preenchido, com o motivo.
      try { await pedir(p); } catch (e) { ir(p.servico === 'estudo' ? `#/estudo/${p.tipo}/${p.objetivo}` : '#/'); setTimeout(() => { const x = document.querySelector('.erro'); if (x) { x.textContent = e.message; x.scrollIntoView({ block: 'center' }); } }, 60); }
    });
  }

  // ── Uma consulta ──
  async function consulta(id, vez = 0) {
    const daqui = location.hash;
    if (!vez) tela('<h1 tabindex="-1">Abrindo</h1>', '<div class="roda"><i></i></div>');
    let p;
    try { p = await chamar('consultas/' + id); }
    catch (e) {
      if (location.hash !== daqui) return;
      if (e.entrar) { EU.cliente = null; ir('#/entrar'); return; }
      // Queda de sinal durante a espera: tenta de novo antes de desistir.
      if (vez && vez < 200 && !e.http) { relogio = setTimeout(() => consulta(id, vez + 1), 5000); return; }
      tela('<h1 tabindex="-1">Não consegui abrir</h1>', `<p>${h(e.message)}</p><div class="pilha"><a class="bt" href="#/minhas">Minhas consultas</a></div>`); return;
    }
    if (location.hash !== daqui) return;
    const onde = h(p.detalhe || p.titulo);
    if (p.status === 'procurando') {
      if (!vez) tela('<h1 tabindex="-1">Procurando os preços</h1>' + `<p class="sub">${onde}</p>`, '<div class="roda"><i></i><p>Estamos lendo anúncios parecidos com o seu imóvel.<br>Pode levar uns dois minutos. Se sair daqui, a resposta fica em Minhas consultas.</p></div>');
      relogio = setTimeout(() => consulta(id, vez + 1), vez < 20 ? 3000 : 6000); return;
    }
    if (p.status === 'falhou') { tela(`<h1 tabindex="-1">A busca não terminou</h1><p class="sub">Você não paga nada.</p>`, `<p>Tivemos um problema para procurar os preços. Tente de novo em alguns minutos.</p><div class="pilha"><a class="bt" href="#/">Fazer outra consulta</a></div>`); return; }
    if (p.status === 'sem_preco') {
      tela(`<h1 tabindex="-1">Ainda não temos um preço firme aí</h1><p class="sub">Você não paga nada.</p>`, `<p>${p.poucos === 0 ? 'Não achamos imóveis parecidos neste bairro.' : p.poucos ? `Achamos ${n0(p.poucos)} ${p.poucos === 1 ? 'imóvel parecido' : 'imóveis parecidos'}, e ${p.poucos < 8 ? 'é pouco' : 'os preços variam demais'} para dizer um valor com segurança.` : 'Os anúncios que achamos não bastam para responder com segurança.'}</p><p class="nota">${onde}</p>
        <div class="pilha"><a class="bt" href="${ZAP}" target="_blank" rel="noopener">Falar com a Bens</a><button type="button" class="alt" id="avisar"${p.avisar ? ' disabled' : ''}>${p.avisar ? 'Vamos te avisar' : 'Avisar quando tiver preço'}</button><a class="bt liso" href="#/">Fazer outra consulta</a></div>`);
      $('avisar').onclick = async (e) => { const b = e.target; b.disabled = true; try { await chamar(`consultas/${id}/avisar`, {}); b.textContent = 'Vamos te avisar'; } catch { b.disabled = false; } }; return;
    }
    if (p.status === 'aguardando_pix') { cobrar(p, onde); return; }
    if (p.status === 'em_conferencia') { tela(`<h1 tabindex="-1">Pagamento recebido</h1><p class="sub">${h(p.titulo)}</p>`, `<p>Um corretor da Bens está conferindo o seu estudo. Ele aparece em Minhas consultas quando ficar pronto.</p><p class="nota">${onde}</p><div class="pilha"><a class="bt" href="#/minhas">Minhas consultas</a><a class="bt alt" href="${ZAP}" target="_blank" rel="noopener">Falar com a Bens</a></div>`); return; }
    if (p.gratis && EU.cliente) EU.cliente.gratis = false;
    if (p.servico === 'm2') valor(p); else resposta(p);
  }
  function cobrar(p, onde) {
    const estudo = p.servico !== 'm2';
    tela(`<h1 tabindex="-1">${estudo ? 'Dá para responder' : 'Achamos o preço'}</h1><p class="sub">${onde}${p.achou ? `. ${n0(p.achou)} anúncios.` : ''}</p>`,
      `<div class="linha"><span><b>${estudo ? h(p.titulo) : 'Valor do m²'}</b>${estudo ? '<small>Com o PDF, conferido por um corretor</small>' : ''}</span><span class="v">${reais(p.centavos)}</span></div>
      ${p.pix.simulado ? '<div class="qr">QR Code do Pix<br>simulado</div>' : `<img class="qr" src="${h(p.pix.qr)}" alt="QR Code do Pix" />`}
      <button type="button" id="copiar">Copiar o código Pix</button><div class="erro" role="alert" style="margin-top:12px"></div>
      ${p.pix.simulado ? '<div class="pilha" style="margin-top:10px"><button type="button" class="alt" id="simular">Simular o pagamento</button></div>' : ''}
      <p class="nota">${estudo ? (p.titulo === 'Este ponto é bom?' ? 'Depois do Pix, a equipe visita o ponto e um corretor confere o estudo.' : 'Depois do Pix, um corretor confere o estudo antes de mandar.') : 'O preço aparece aqui assim que o Pix cair.'}</p>`);
    $('copiar').onclick = async (e) => { const b = e.target; try { await navigator.clipboard.writeText(p.pix.copiaECola); b.textContent = 'Copiado'; setTimeout(() => { b.textContent = 'Copiar o código Pix'; }, 2000); } catch { document.querySelector('.erro').textContent = 'Não consegui copiar. Use o QR Code.'; } };
    if ($('simular')) $('simular').onclick = async (e) => { e.target.disabled = true; try { await chamar(`consultas/${p.id}/pix-simulado`, {}); await quemSou(); consulta(p.id); } catch (err) { document.querySelector('.erro').textContent = err.message; e.target.disabled = false; } };
    else relogio = setTimeout(() => esperarPix(p.id), 5000);
  }
  /** O Pix de verdade cai sozinho: a tela confere de tempos em tempos e só redesenha quando muda. */
  async function esperarPix(id) {
    if (location.hash !== '#/consulta/' + id) return;
    try { if ((await chamar('consultas/' + id)).status !== 'aguardando_pix') { consulta(id); return; } } catch {}
    relogio = setTimeout(() => esperarPix(id), 5000);
  }
  function valor(p) {
    const r = p.m2, mes = r.mensal ? ' por mês' : '', tipo = /^Lote/.test(p.titulo) ? 'terreno' : /^Loja/.test(p.titulo) ? 'comercial' : /^Galpão/.test(p.titulo) ? 'galpao' : /^Sala/.test(p.titulo) ? 'sala' : /^Apart/.test(p.titulo) ? 'apartamento' : 'casa';
    tela(`<p class="sub">${h(p.titulo)}</p><div class="preco" tabindex="-1">${m2(r.porM2)}</div><p class="sub">por m² ${h(r.de)}${mes}, de ${m2(r.min)} a ${m2(r.max)}</p>`,
      `<div class="firme">${icone(CERTO)}<div><b>Preço firme</b><p>${n0(r.n)} anúncios parecidos, e o preço quase não muda sem um deles.</p></div></div>
      <div class="linha tot" style="margin-top:8px"><span>Para os seus ${n0(r.area)} m²</span><span class="v">${rs(r.total)}${mes}</span></div>
      <h2>Vai tomar uma decisão?</h2>${levaEstudo(tipo)}<div class="pilha"><a class="bt alt" href="#/">Fazer outra consulta</a></div>`);
  }
  function resposta(p) {
    const s = p.estudo, v = s.veredito, mes = s.mensal ? ' /mês' : '';
    const parte = (x) => `<h2>${h(x.titulo)}</h2>${x.texto ? `<p>${h(x.texto)}</p>` : ''}${x.colunas ? `<table><tr><th></th>${x.colunas.map((c) => `<th>${h(c)}</th>`).join('')}</tr>${x.linhas.map((l) => `<tr${l.total ? ' class="tot"' : ''}><td>${h(l.nome)}</td>${l.valores.map((y) => `<td>${rs(y)}</td>`).join('')}</tr><tr><td class="c" colspan="3">${h(l.como || '')}</td></tr>`).join('')}</table>`
      : (x.linhas || []).map((l) => `<div class="linha${l.total ? ' tot' : ''}"><span><b>${h(l.nome)}</b><small>${h(l.como)}</small></span><span class="v">${l.numero != null ? h(l.numero) : rs(l.valor)}</span></div>`).join('')}
      ${(x.visita || []).map((c) => `<div class="linha"><span><b>${h(c.nome)}</b><small>${h(c.obs)}</small></span><span class="v">${c.distancia ? `${n0(c.distancia)} m` : ''}</span></div>`).join('')}${x.nota ? `<p class="nota">${h(x.nota)}</p>` : ''}`;
    tela(`<p class="sub">${h(s.pergunta)}</p><h1 tabindex="-1" style="margin-top:2px">${h(v.resposta)}</h1><p class="sub">${h(v.frase)}</p>
      <div class="chave">${[s.resposta, ...s.numeros].map((x) => `<div><span>${h(x.rotulo)}</span><b>${rs(x.valor)}${x.rotulo === 'Fature ao menos' ? '' : mes}</b></div>`).join('')}</div>`,
      `${p.pdf ? `<a class="bt" href="/api/cliente/consultas/${p.id}/pdf" download>Baixar o PDF</a>` : ''}<p class="nota">${h(p.detalhe || '')}</p>
      ${v.contas.length ? `<h2>As contas que dão a resposta</h2><ul class="ct">${v.contas.map((c) => `<li class="${h(c.tom)}">${icone(SINAL[c.tom] || SINAL.depende)}<div><b>${h(c.nome)}</b><p>${h(c.texto)}</p></div></li>`).join('')}</ul>` : ''}
      ${s.secoes.map(parte).join('')}<h2>Antes de assinar</h2><ul class="chk">${s.checar.map((x) => `<li>${h(x)}</li>`).join('')}</ul>
      <p class="nota">${h(s.limites)}</p><div class="pilha"><a class="bt alt" href="${ZAP}" target="_blank" rel="noopener">Falar com a Bens</a></div>`);
  }

  // ── Minhas consultas ──
  const ESTADO = { procurando: 'Procurando', falhou: 'Não terminou', sem_preco: 'Sem preço firme', aguardando_pix: 'Esperando o Pix', em_conferencia: 'Em conferência', entregue: 'Pronto' };
  async function minhas() {
    if (!EU.cliente) { ir('#/entrar'); return; }
    let l;
    try { l = await chamar('consultas'); } catch (e) { if (e.entrar) { EU.cliente = null; ir('#/entrar'); return; } tela('<h1 tabindex="-1">Minhas consultas</h1>', `<p>${h(e.message)}</p>`); return; }
    if (location.hash !== '#/minhas') return;
    tela(`<h1 tabindex="-1">Minhas consultas</h1><p class="sub">${h(EU.cliente.whatsapp)}</p>`,
      `${l.length ? l.map((p) => `<a class="linha" href="#/consulta/${p.id}"><span><b>${h(p.titulo)}</b><small>${p.detalhe ? h(p.detalhe) + ' · ' : ''}${new Date(p.quando).toLocaleDateString('pt-BR', { day: 'numeric', month: 'short' }).replace('.', '')}${p.gratis ? ', grátis' : p.status === 'entregue' || p.status === 'em_conferencia' ? `, ${reais(p.centavos)}` : ''}</small></span><span class="v">${p.m2 ? m2(p.m2.porM2) + '/m²' : ESTADO[p.status]}</span></a>`).join('') : '<p>Você ainda não fez nenhuma consulta.</p>'}
      <div class="pilha"><a class="bt" href="#/">Fazer uma consulta</a><button type="button" class="liso" id="sair">Sair</button><button type="button" class="liso" id="apagar">Apagar meus dados</button></div>`);
    $('sair').onclick = async () => { await chamar('sair', {}).catch(() => {}); guarda.por(null); await quemSou(); ir('#/'); };
    $('apagar').onclick = () => apagar();
  }
  function apagar(aviso) {
    tela('<h1 tabindex="-1">Apagar meus dados</h1>', `<p>Apagamos seu nome, seu número e suas consultas. Não dá para desfazer.</p><p class="nota">Ficam só o serviço, o valor e a data de cada consulta, sem o seu nome. E um código que não mostra o seu número, para a consulta grátis continuar sendo uma só.</p>
      <div class="erro" role="alert" style="margin-top:16px">${h(aviso)}</div><div class="pilha"><button type="button" id="sim">${aviso ? 'Apagar mesmo assim' : 'Apagar tudo'}</button><button type="button" class="alt" id="nao">Voltar</button></div>`);
    $('nao').onclick = minhas;
    $('sim').onclick = async (e) => { e.target.disabled = true; try { await chamar('apagar', { mesmoAssim: !!aviso }); guarda.por(null); await quemSou(); tela('<h1 tabindex="-1">Pronto, apagamos</h1>', '<p>Seus dados saíram do Precifica Aí.</p><div class="pilha"><a class="bt" href="#/">Voltar ao início</a></div>'); } catch (err) { if (err.pagos) apagar(err.message); else { document.querySelector('.erro').textContent = err.message; e.target.disabled = false; } } };
  }

  async function quemSou() { EU = await chamar('eu'); $('teste').hidden = !EU.teste; $('minhas').hidden = false; $('minhas').textContent = EU.cliente ? 'Minhas consultas' : 'Entrar'; $('minhas').href = EU.cliente ? '#/minhas' : '#/entrar'; }
  async function abrir() {
    clearTimeout(relogio);
    try { if (!EU) await quemSou(); } catch (e) { tela('<h1 tabindex="-1">Não consegui abrir</h1>', `<p>${h(e.message)}</p><div class="pilha"><a class="bt" href="/cliente/">Tentar de novo</a></div>`); return; }
    const [, onde, a, b] = location.hash.split('/');
    if (onde !== 'entrar') guarda.por(null);
    if (onde === 'estudo') estudo(a, b); else if (onde === 'entrar') entrar(); else if (onde === 'minhas') await minhas(); else if (onde === 'consulta' && /^\d+$/.test(a)) await consulta(a); else inicio();
    window.scrollTo(0, 0);
  }
  window.addEventListener('hashchange', abrir);
  abrir();
})();
