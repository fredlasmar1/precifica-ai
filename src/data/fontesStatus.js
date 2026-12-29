/**
 * FONTES — quem está ligada, quem não está, e um teste de verdade para cada uma.
 *
 * Separadas nas duas partes do app: as de PREÇO (amostras) e as de INTELIGÊNCIA
 * (entorno, comércio, mapa). Preço nunca depende das de inteligência.
 *
 * O estado mostrado sem testar vem da configuração e da última recusa; só o
 * teste prova. Cada teste faz UMA consulta mínima, e as pagas dizem que são.
 */
const google = require('./google');

const LISTA = {
  chaves: {
    nome: 'Chaves na Mão', parte: 'preco', custo: 'Grátis',
    paraQue: 'Anúncios com link, preço e área', opcional: true,
    situacao() { return require('./chavesNaMao').ligado() ? null : 'desligado, à espera da autorização do portal'; },
    async testar() {
      const r = await require('./chavesNaMao').buscar({ tipo: 'terreno', finalidade: 'venda', cidade: 'Anápolis', areaMin: 1500, areaMax: 20000, semCache: true });
      return `${r.anuncios.length} terrenos em Anápolis${r.caminho === 'texto' ? ', mas sem o filtro de tamanho' : ' de 1.500 a 20.000 m²'}`;
    },
  },
  perplexity: {
    nome: 'Perplexity', parte: 'preco', custo: 'Paga por uso', variavel: 'PERPLEXITY_API_KEY',
    paraQue: 'Pesquisa anúncios nos outros portais',
    async testar() {
      const r = await require('./perplexity').pesquisar({ tag: 'Teste', modelo: 'sonar', maxTokens: 60, portais: true, pergunta: 'Terreno à venda em Anápolis GO: cite um anúncio.' });
      return `respondeu com ${r.fontes.length} páginas (custou US$ ${r.custoUSD.toFixed(3).replace('.', ',')})`;
    },
  },
  zyte: {
    nome: 'ZAP, VivaReal, OLX e Imovelweb', parte: 'preco', custo: 'Paga por uso (Zyte)', variavel: 'ZYTE_API_KEY', opcional: true,
    paraQue: 'Mais anúncios, direto dos portais',
    situacao() {
      return require('./portais').portaisFora();
    },
    async testar() {
      const r = await require('./portais').buscarVivaReal({ tipo: 'terreno', finalidade: 'venda', cidade: 'Anápolis', bairro: 'Jundiaí' });
      const s = require('./portais').situacaoProxy();
      if (!s.ok) throw new Error(s.motivo);
      if (!r || !r.imoveis || !r.imoveis.length) throw new Error('a conta respondeu, mas nenhum anúncio veio do VivaReal');
      return `${r.imoveis.length} anúncios do VivaReal`;
    },
  },
  banco: {
    nome: 'Negócios fechados', parte: 'preco', custo: 'Grátis', variavel: 'DATABASE_URL',
    paraQue: 'O que foi pago de verdade, registrado por você',
    async testar() {
      const r = await require('./database').pool.query('SELECT COUNT(*)::int AS n FROM fechamentos');
      return `${r.rows[0].n} registrados`;
    },
  },
  claude: {
    nome: 'Claude', parte: 'preco', custo: 'Paga por uso', variavel: 'ANTHROPIC_API_KEY',
    paraQue: 'Lê matrícula e fotos, escreve o parecer',
    async testar() {
      await require('../agent/llm').completar({ maxTokens: 10, messages: [{ role: 'user', content: 'Responda só: ok' }] });
      return 'respondeu';
    },
  },
  leitura: {
    nome: 'Comparar a IA de leitura', parte: 'preco', custo: 'Cada teste custa cerca de US$ 0,06', variavel: 'ANTHROPIC_API_KEY', opcional: true,
    paraQue: 'Lê as mesmas páginas com a IA de hoje e com outra',
    async testar() {
      const r = await require('./buscaAmostras').compararLeitura(), usd = (v) => `US$ ${v.toFixed(4).replace('.', ',')}`;
      const uma = (x) => (x.erro ? `falhou (${x.erro})` : `${x.conferidos} anúncios conferidos em ${x.segundos} s por ${usd(x.usd)}, preço ${x.preco ? `R$ ${x.preco.toLocaleString('pt-BR')}` : 'não fechou'}`);
      return `${r.caso}, ${r.paginas} páginas. Hoje, ${r.atual.modelo}: ${uma(r.atual)}. Outra, ${r.outra.modelo}: ${uma(r.outra)}. Iguais nas duas: ${r.iguais}; só na de hoje: ${r.soAtual}; só na outra: ${r.soOutra}`;
    },
  },
  osm: {
    nome: 'OpenStreetMap', parte: 'inteligencia', custo: 'Grátis',
    paraQue: 'Endereço, bairros vizinhos e comércio em volta (cobertura parcial em Anápolis)',
    async testar() {
      const p = await require('./nominatim').buscar('Praça Bom Jesus, Setor Central, Anápolis', 'Anápolis')
        || await require('./nominatim').buscar('Setor Central, Anápolis', 'Anápolis');
      if (!p) throw new Error('o mapa não respondeu ou não achou o Centro');
      const i = await require('./osmApi').mapearInfraestrutura(p.lat, p.lng, 500);
      if (!i) throw new Error('achou o endereço, mas a lista de comércio não respondeu');
      return `achou o Centro e ${i.totalEstabelecimentos} pontos a 500 m`;
    },
  },
  google: {
    nome: 'Google', parte: 'inteligencia', custo: 'Grátis até o limite, e para sozinho', variavel: 'GOOGLE_PLACES_API_KEY', opcional: true,
    paraQue: 'Concorrentes com nota e movimento em volta do ponto comercial',
    situacao() { return google.ligado() ? null : 'desligado, o preço não precisa dele'; },
    async testar() {
      const barrado = await google.reservar(1);
      if (barrado) throw new Error(barrado.texto);
      const r = await google.buscar({ consulta: 'farmácia', tipo: 'pharmacy', lat: -16.3281, lng: -48.9534, meioLado: 443, campos: 'contar' });
      const u = await google.uso();
      return `${r.length >= 20 ? '20 ou mais' : r.length} farmácias no Centro. Hoje: ${u.hoje} de ${u.tetoDia} buscas; no mês: ${u.usados} de ${u.tetoMes}`;
    },
  },
};

const ultimo = {};   // id -> { ok, texto, em } (memória do processo)

/** Erro técnico em português, sem endereço nem chave. */
function traduzir(e) {
  const http = e.response && e.response.status, corpo = e.response && e.response.data;
  const tipo = String((corpo && (corpo.type || (corpo.error && corpo.error.message))) || e.message || '');
  if (/billing/i.test(tipo)) return 'a conta está sem faturamento ativo';
  if (/credit balance|insufficient|quota/i.test(tipo)) return 'acabou o crédito da conta';
  if (http === 401) return 'chave recusada';
  if (http === 403) return 'recusou o acesso (conta suspensa ou sem permissão)';
  if (http === 429) return 'limite de uso atingido agora';
  if (http) return `recusou (código ${http})`;
  if (e.code || e.isAxiosError) return 'não respondeu';
  return String(e.message || 'falhou').slice(0, 160);
}

function situacao(id) {
  const f = LISTA[id];
  if (f.variavel && !process.env[f.variavel]) return { estado: 'desligada', texto: 'falta a chave de acesso' };
  const motivo = f.situacao && f.situacao();
  if (motivo) return { estado: /^desligad/.test(motivo) ? 'desligada' : 'fora', texto: motivo.replace(/^desligados?,? ?/, '') };
  const u = ultimo[id];
  if (u) return { estado: u.ok ? 'ok' : 'fora', texto: u.texto, em: u.em };
  return { estado: 'sem-teste', texto: 'Ligada, ainda não testada' };
}

const listar = () => Object.keys(LISTA).map((id) => {
  const { nome, parte, custo, paraQue, opcional } = LISTA[id];
  return { id, nome, parte, custo, paraQue, opcional: !!opcional, ...situacao(id) };
});

async function testar(id) {
  if (!LISTA[id]) throw new Error('fonte desconhecida');
  const antes = situacao(id);
  if (antes.estado !== 'desligada') {
    try { ultimo[id] = { ok: true, texto: await LISTA[id].testar(), em: new Date().toISOString() }; }
    catch (e) { ultimo[id] = { ok: false, texto: traduzir(e), em: new Date().toISOString() }; console.warn(`[Fontes] ${id}: ${e.message}`); }
  }
  return listar().find((f) => f.id === id);
}

/** Fontes de preço que se sabe estarem fora agora (para dizer no laudo). */
const foraDoPreco = () => listar().filter((f) => f.parte === 'preco' && f.id !== 'claude' && f.id !== 'leitura' && (f.estado === 'fora' || f.estado === 'desligada'))
  .map((f) => ({ nome: f.nome, motivo: f.texto }));

module.exports = { listar, testar, foraDoPreco, traduzir };
