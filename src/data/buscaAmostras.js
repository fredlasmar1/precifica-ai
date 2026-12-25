/**
 * De onde vêm as amostras do modo Amostragem. Quatro fontes, cada uma responde por
 * si: a que falhar aparece na tela com o motivo, e as outras seguem.
 *
 *   1. Negócios fechados registrados no app (preço pago)
 *   2. Chaves na Mão, pela interface do portal para agentes, se autorizado (pedido, com link)
 *   3. ZAP, VivaReal, OLX e Imovelweb pelo Zyte, se a conta estiver ativa
 *   4. Pesquisa na internet pela Perplexity (preço pedido; sem link conferível
 *      a amostra só entra na conta se o usuário confirmar)
 *
 * Não usa Google.
 */

const { normBairro } = require('./amostragem');

const hojeISO = () => new Date().toISOString().slice(0, 10);

function hostDe(url) {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return null; }
}

async function deFechamentos(im) {
  const db = require('./database');
  const tipo = im.base === 'construida' ? 'comercial' : 'terreno';
  const rows = await db.buscarFechamentos(im.cidade, im.bairro, tipo, 'venda');
  const { sinalDeMercado } = require('./fechamentos');
  const comAnuncio = rows.filter((r) => Number(r.valor_anunciado) > 0);
  const sinal = sinalDeMercado(comAnuncio);
  return {
    amostras: rows.map((r) => ({
      id: `f${r.id}`, origem: 'fechamento', fonte: 'Negócio fechado registrado no app', natureza: 'fechado',
      data: r.criado_em ? new Date(r.criado_em).toISOString().slice(0, 10) : null,
      bairro: r.bairro, cidade: r.cidade, area: Number(r.metragem), preco: Number(r.valor_fechado),
    })),
    // O desconto medido nos próprios negócios vale mais que a praxe de 10%.
    desconto: comAnuncio.length >= 3 && sinal && sinal.descontoMedio > 0
      ? { pct: Math.min(20, sinal.descontoMedio), motivo: `Usa ${String(sinal.descontoMedio).replace('.', ',')}%, a média de ${comAnuncio.length} negócios registrados no bairro.` }
      : null,
  };
}

/**
 * Duas perguntas: o que há no próprio bairro (qualquer tamanho) e o que há na
 * cidade com porte parecido. A segunda é a que importa para área grande: no
 * bairro quase nunca há outra igual.
 */
async function doChaves(im) {
  const { buscar } = require('./chavesNaMao');
  const tipo = im.base === 'construida' ? 'comercial' : 'terreno';
  const bairros = normBairro(im.bairro) === 'centro' ? ['Setor Central', 'Centro'] : [im.bairro];
  const r = await Promise.allSettled([
    ...bairros.map((bairro) => buscar({ tipo, finalidade: 'venda', cidade: im.cidade, bairro })),
    buscar({ tipo, finalidade: 'venda', cidade: im.cidade, areaMin: im.area / 4, areaMax: im.area * 4, paginas: 2 }),
  ]);
  const ok = r.filter((x) => x.status === 'fulfilled');
  if (!ok.length) throw r[0].reason;
  const vistos = new Set();
  return {
    amostras: ok.flatMap((x) => x.value.anuncios).filter((a) => !vistos.has(a.url) && vistos.add(a.url)).map((a) => ({
      id: `c${(a.url.match(/id-(\d+)/) || [])[1] || vistos.size}`, origem: 'portal', fonte: 'Chaves na Mão', url: a.url, titulo: a.titulo,
      data: hojeISO(), endereco: '', bairro: a.bairro, cidade: a.cidade || im.cidade, area: a.area, preco: a.preco, natureza: 'pedido',
    })),
    nota: ok.some((x) => x.value.caminho === 'texto') ? 'sem filtro de tamanho hoje' : null,
  };
}

async function dePortais(im) {
  const portais = require('./portais');
  if (!portais.scrapingLigado()) throw new Error('desligados nas configurações');
  const r = await portais.buscarPeloProxy({
    tipo: im.base === 'construida' ? 'comercial' : 'terreno', finalidade: 'venda',
    cidade: im.cidade, bairro: im.bairro, metragem: im.area, quartos: null,
  });
  if (!r) {
    const sit = portais.situacaoProxy();
    throw new Error(sit.ok ? 'os portais não devolveram anúncio' : sit.motivo);
  }
  return {
    amostras: (r.imoveis || []).map((i, k) => ({
      id: `p${k + 1}`, origem: 'portal', fonte: i.fonte || hostDe(i.url) || r.fonte, url: i.url || null,
      data: hojeISO(), titulo: i.titulo || '', endereco: i.endereco || i.titulo || '', bairro: i.bairro || im.bairro, cidade: im.cidade,
      area: i.area, preco: i.preco, natureza: 'pedido', temConstrucao: false, semProva: !i.url,
    })),
  };
}

function lerJSON(texto) {
  const t = require('./perplexity').limparJSON(texto);
  const i = t.indexOf('{'), f = t.lastIndexOf('}');
  if (i < 0 || f <= i) throw new Error('a pesquisa voltou sem lista de anúncios');
  try { return JSON.parse(t.slice(i, f + 1)); } catch { throw new Error('a pesquisa voltou com a lista quebrada'); }
}

const semBarra = (u) => String(u || '').split(/[?#]/)[0].replace(/\/+$/, '');

/** Separa o que a pesquisa trouxe com link que ela mesma citou do que veio sem prova. */
function lerPesquisa({ texto, fontes = [], resultados = [] }, im) {
  const citados = new Map();
  fontes.forEach((u) => citados.set(semBarra(u), null));
  resultados.forEach((r) => r.url && citados.set(semBarra(r.url), r.atualizado || r.data || null));
  const lista = lerJSON(texto).amostras;
  return (Array.isArray(lista) ? lista : []).slice(0, 30).map((a, k) => {
    const url = /^https?:\/\//i.test(String(a.url || '')) ? String(a.url) : null;
    const citado = !!url && citados.has(semBarra(url));
    return {
      id: `b${k + 1}`, origem: 'busca', fonte: hostDe(url) || String(a.fonte || '') || 'pesquisa na internet', url,
      data: (citado && citados.get(semBarra(url))) || a.data || null,
      endereco: String(a.endereco || ''), bairro: String(a.bairro || ''), cidade: String(a.cidade || im.cidade),
      area: Number(a.area), preco: Number(a.preco), natureza: 'pedido',
      temConstrucao: a.temConstrucao === true, condominio: a.condominio === true, titulo: String(a.titulo || ''), semProva: !citado,
    };
  }).filter((a) => a.area > 0 && a.preco > 0);
}

async function daInternet(im) {
  const { pesquisar } = require('./perplexity');
  const { getBairrosVizinhos } = require('./bairros');
  const vizinhos = getBairrosVizinhos(im.cidade, im.bairro, 4);
  const alvo = im.base === 'construida'
    ? 'imóveis comerciais (galpão, prédio comercial, loja, sala) à venda; "area" é a área construída'
    : 'terrenos, lotes, áreas e quarteirões à venda, de preferência grandes; "area" é a área do terreno';
  const r = await pesquisar({
    tag: 'Amostragem', portais: true, maxTokens: 2500,
    sistema: 'Você lista anúncios de imóveis que encontrou. Nunca inventa anúncio, preço, área ou link. Responde só com JSON.',
    pergunta: `Liste ${alvo}, em ${im.bairro}, ${im.cidade}-GO${vizinhos.length ? `, e também em ${vizinhos.join(', ')}` : ''}.
Prefira áreas entre ${Math.round(im.area / 4)} m² e ${Math.round(im.area * 4)} m², mas inclua menores se houver poucas.
Só anúncios individuais, com preço total e área escritos na página. Traga até 20.
"endereco" é a rua que o anúncio informa; se ele não informa, deixe vazio. "cidade" é a que está no texto do anúncio, mesmo que o portal diga outra. "condominio" é true se fica em condomínio fechado. "temConstrucao" é true se há casa, loja ou galpão em cima.
Não calcule média. Se não achar nenhum, devolva a lista vazia.
Formato: {"amostras":[{"url":"link do anúncio","endereco":"rua, se houver","bairro":"","cidade":"","area":0,"preco":0,"data":"AAAA-MM-DD ou null","temConstrucao":false,"condominio":false,"titulo":""}]}`,
  });
  return { amostras: lerPesquisa(r, im) };
}

async function buscarAmostras(im) {
  const fontes = [
    ['Negócios fechados', deFechamentos], ['Chaves na Mão', doChaves],
    ['ZAP, VivaReal, OLX e Imovelweb', dePortais], ['Pesquisa na internet', daInternet],
  ];
  const r = await Promise.allSettled(fontes.map(([, f]) => f(im)));
  const amostras = [], situacao = [];
  let desconto = null;
  r.forEach((x, i) => {
    const nome = fontes[i][0];
    if (x.status === 'fulfilled') {
      amostras.push(...x.value.amostras);
      desconto = desconto || x.value.desconto || null;
      situacao.push({ nome, ok: true, n: x.value.amostras.length, nota: x.value.nota || null });
    } else {
      const e = x.reason || {};
      console.warn(`[Amostragem] ${nome}: ${e.message}`);
      // Mensagem crua de banco ou de rede não ajuda na tela (e pode citar o host).
      const http = e.response && e.response.status;
      const motivo = i === 0 ? 'não consegui ler o banco' : http ? `a fonte recusou (código ${http})`
        : /não configurada/.test(e.message) ? 'falta a chave de acesso' : e.isAxiosError || e.code ? 'a fonte não respondeu' : e.message;
      situacao.push({ nome, ok: false, n: 0, motivo });
    }
  });
  return { amostras, fontes: situacao, desconto };
}

module.exports = { buscarAmostras, lerPesquisa };
