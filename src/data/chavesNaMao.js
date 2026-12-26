const axios = require('axios');
const { UA_MAPAS } = require('./identificacao');

/**
 * CHAVES NA MÃO — anúncios reais e de graça. DESLIGADO até o portal confirmar.
 *
 * O portal publica uma interface própria para agentes de IA, sem chave nem
 * cadastro, descrita em chavesnamao.com.br/llms.txt. Dois caminhos:
 *
 *   1. MCP (POST /api/mcp/): busca com filtro de cidade, bairro, tipo e área.
 *   2. Texto livre (GET /.well-known/search): 15 anúncios em Markdown, sem
 *      filtro de área. Fica de reserva para quando o primeiro falhar.
 *
 * O que o portal diz, lido em 25/12/2026:
 *   - robots.txt libera /api/mcp e /.well-known/, com search=yes, ai-input=yes e
 *     ai-train=no. O llms.txt convida agentes de IA a usar os dois caminhos.
 *   - Os termos de uso proíbem "bots, scripts automatizados, ferramentas de
 *     raspagem ou qualquer sistema que simule acesso humano" para coletar dados,
 *     em uso pessoal ou comercial, e NÃO abrem exceção para esta interface.
 * Os dois textos não combinam para um app comercial. Por isso só liga com
 * CHAVES_ATIVO=1, depois de o portal autorizar por escrito. As PÁGINAS do portal
 * não são raspadas em hipótese nenhuma.
 *
 * Conferido em 25/12/2026: a busca em texto respondeu com 212 terrenos à venda
 * em Anápolis. O MCP segue a documentação do portal; o botão "Testar" da tela
 * Fontes mostra se ele respondeu e por qual dos dois caminhos.
 */

const BASE = 'https://www.chavesnamao.com.br';
const TIPOS = { terreno: 'terreno', lote: 'terreno', apartamento: 'apartamento', casa: 'casa', comercial: 'comercial', rural: 'rural' };
const PALAVRA = { terreno: 'terreno', apartamento: 'apartamento', casa: 'casa', comercial: 'galpão', rural: 'fazenda' };
const TIMEOUT = 15000;
const VALIDADE_MS = 24 * 60 * 60 * 1000;
const _memoria = new Map();

const ligado = () => /^(1|true|sim)$/i.test(String(process.env.CHAVES_ATIVO || ''));

/** "R$ 1.250.000", "737,5 m²", 450000 → número. */
function numero(v) {
  if (typeof v === 'number') return v;
  const m = String(v == null ? '' : v).match(/\d[\d.,]*/);
  if (!m) return 0;
  let t = m[0].replace(/[.,]+$/, '');
  if (t.includes(',')) t = t.replace(/\./g, '').replace(',', '.');
  else if (/^\d{1,3}(\.\d{3})+$/.test(t)) t = t.replace(/\./g, '');
  return Number(t) || 0;
}

const urlDoPortal = (u) => {
  const url = String(u || '').trim();
  return /^https:\/\/(www\.)?chavesnamao\.com\.br\/imovel\//.test(url) ? url : null;
};

/** "Setor Central, Anápolis/GO" → bairro e cidade. */
function lerLocal(t) {
  const m = String(t || '').match(/^(.*),\s*([^,/]+)\/([A-Z]{2})\s*$/);
  return m ? { bairro: m[1].trim(), cidade: m[2].trim() } : { bairro: '', cidade: '' };
}

/** Blocos "## título / - URL: / - Preço: / - Local: / - Características:". */
function lerMarkdown(texto) {
  return String(texto || '').split(/^##\s+/m).slice(1).map((bloco) => {
    const campo = (nome) => (bloco.match(new RegExp(`^- ${nome}:\\s*(.+)$`, 'mi')) || [])[1] || '';
    const area = campo('Características').match(/([\d.,]+)\s*m²/);
    return {
      titulo: bloco.split('\n')[0].trim(), url: urlDoPortal(campo('URL')), preco: numero(campo('Preço')),
      area: area ? numero(area[1]) : 0, ...lerLocal(campo('Local')),
    };
  }).filter((a) => a.url && a.preco > 0 && a.area > 0);
}

/** Primeira lista de objetos com `url` em qualquer nível da resposta. */
function acharLista(x, nivel = 0) {
  if (!x || typeof x !== 'object' || nivel > 6) return null;
  if (Array.isArray(x)) return x.some((i) => i && typeof i === 'object' && i.url) ? x : null;
  for (const v of Object.values(x)) { const l = acharLista(v, nivel + 1); if (l) return l; }
  return null;
}

function lerObjeto(o) {
  const loc = o.location && typeof o.location === 'object' ? o.location : {};
  const texto = lerLocal(typeof o.location === 'string' ? o.location : '');
  return {
    titulo: String(o.title || ''), url: urlDoPortal(o.url), preco: numero(o.price && typeof o.price === 'object' ? o.price.value : o.price),
    area: numero(o.area), bairro: String(o.neighborhood || loc.neighborhood || texto.bairro || ''), cidade: String(o.city || loc.city || texto.cidade || ''),
  };
}

/** Resposta JSON-RPC, direta ou em text/event-stream. */
function lerResposta(corpo) {
  let d = corpo;
  if (typeof d === 'string') {
    const linhas = d.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim());
    d = JSON.parse(linhas.length ? linhas[linhas.length - 1] : d);
  }
  if (d.error) throw new Error(d.error.message || 'a busca foi recusada');
  const r = d.result || {};
  if (r.isError) throw new Error('a busca foi recusada');
  const lista = acharLista(r.structuredContent);
  if (lista) return lista.map(lerObjeto).filter((a) => a.url && a.preco > 0 && a.area > 0);
  const texto = (r.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
  try {
    const l = acharLista(JSON.parse(texto));
    if (l) return l.map(lerObjeto).filter((a) => a.url && a.preco > 0 && a.area > 0);
  } catch {}
  const md = lerMarkdown(texto);
  // Texto que não é lista vazia declarada nem anúncio: formato mudou. Melhor
  // cair na busca de reserva do que afirmar "nenhum anúncio".
  if (!md.length && texto.trim() && !/nenhum|0 (an[úu]ncio|resultado|im[óo]ve)/i.test(texto)) throw new Error('formato de resposta desconhecido');
  return md;
}

async function peloMcp({ tipo, finalidade, cidade, uf, bairro, areaMin, areaMax }, pagina) {
  const filters = { transaction: finalidade === 'aluguel' ? 'aluguel' : 'venda', propertyType: TIPOS[tipo], city: cidade, state: uf };
  if (bairro) filters.neighborhood = bairro;
  if (areaMin) filters.minArea = Math.round(areaMin);
  if (areaMax) filters.maxArea = Math.round(areaMax);
  const { data } = await axios.post(`${BASE}/api/mcp/`, {
    jsonrpc: '2.0', id: 1, method: 'tools/call',
    params: { name: 'search_realty_listings', arguments: { filters, page: pagina, pageSize: 20 } },
  }, { timeout: TIMEOUT, headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'User-Agent': UA_MAPAS } });
  return lerResposta(data);
}

async function peloTexto({ tipo, finalidade, cidade, uf, bairro }) {
  const q = `${PALAVRA[TIPOS[tipo]]} ${finalidade === 'aluguel' ? 'para alugar' : 'à venda'} ${bairro || ''} ${cidade} ${uf}`.replace(/\s+/g, ' ');
  const { data } = await axios.get(`${BASE}/.well-known/search`, { params: { q }, timeout: TIMEOUT, responseType: 'text', headers: { 'User-Agent': UA_MAPAS } });
  if (!/Fonte: Chaves na M/i.test(String(data))) throw new Error('formato de resposta desconhecido');
  return lerMarkdown(data);
}

/**
 * @returns {{ anuncios: {titulo,url,preco,area,bairro,cidade}[], caminho: 'filtro'|'texto' }}
 * Lança erro quando os dois caminhos falham: "não respondeu" não é "não há".
 */
async function buscar(p) {
  if (!ligado()) throw new Error('desligado até o portal autorizar');
  const alvo = { ...p, uf: p.uf || 'GO', cidade: p.cidade || 'Anápolis' };
  if (!TIPOS[alvo.tipo]) return { anuncios: [], caminho: 'filtro' };
  const chave = JSON.stringify([alvo.tipo, alvo.finalidade, alvo.cidade, alvo.uf, alvo.bairro, alvo.areaMin, alvo.areaMax, alvo.paginas]);
  const m = _memoria.get(chave);
  if (m && !p.semCache && Date.now() - m.em < VALIDADE_MS) return m.valor;

  let valor;
  try {
    const anuncios = [];
    for (let pagina = 1; pagina <= (alvo.paginas || 1); pagina++) {
      const r = await peloMcp(alvo, pagina);
      anuncios.push(...r);
      if (r.length < 20) break;
    }
    valor = { anuncios, caminho: 'filtro' };
  } catch (e) {
    console.warn(`[ChavesNaMao] busca com filtro falhou (${e.message}); usando a busca em texto`);
    valor = { anuncios: await peloTexto(alvo), caminho: 'texto' };
  }
  const vistos = new Set();
  valor.anuncios = valor.anuncios.filter((a) => !vistos.has(a.url) && vistos.add(a.url));
  _memoria.set(chave, { em: Date.now(), valor });
  if (_memoria.size > 200) _memoria.delete(_memoria.keys().next().value);
  return valor;
}

module.exports = { ligado, buscar, lerMarkdown, lerResposta };
