/**
 * Gera uma página única com o app em tamanho de iPhone, para ver as telas sem servidor:
 *   node test/tela/gerar.js > /tmp/tela.html
 * As respostas de /api são de exemplo, menos a Amostragem, que roda o cálculo real.
 * ?tela=amostragem abre direto em uma tela; ?caso=referencia carrega o caso de teste;
 * ?y=600 rola a página.
 */
const fs = require('fs');
const path = require('path');
const RAIZ = path.join(__dirname, '../..');
const ler = (p) => fs.readFileSync(path.join(RAIZ, p), 'utf8');

// Módulos que o cálculo usa, achados pelos require('./...').
const modulos = {};
(function juntar(p) {
  if (modulos[p]) return;
  modulos[p] = ler(p);
  for (const m of modulos[p].matchAll(/require\('(\.[^']+)'\)/g)) juntar(path.join(path.dirname(p), m[1]).replace(/(\.js)?$/, '.js'));
})('src/data/amostragem.js');

const js = (v) => JSON.stringify(v).replace(/</g, '\\u003c');

function exemplo(modulos, pagina) {
  const q = new URLSearchParams(location.search);
  const prontos = {};
  function requerer(p) {
    if (prontos[p]) return prontos[p].exports;
    const m = prontos[p] = { exports: {} };
    new Function('module', 'exports', 'require', modulos[p])(m, m.exports, (r) => requerer('src/data/' + r.replace('./', '').replace(/(\.js)?$/, '.js')));
    return m.exports;
  }
  const motor = requerer('src/data/amostragem.js');
  const fonte = (id, nome, parte, estado, texto, custo, paraQue) => ({ id, nome, parte, estado, texto, custo, paraQue });
  const FONTES = [
    fonte('chaves', 'Chaves na Mão', 'preco', 'desligada', 'à espera da autorização do portal', 'Grátis', 'Anúncios com link, preço e área'),
    fonte('perplexity', 'Perplexity', 'preco', 'sem-teste', 'Ligada, ainda não testada', 'Paga por uso', 'Pesquisa anúncios nos outros portais'),
    fonte('zyte', 'ZAP, VivaReal, OLX e Imovelweb', 'preco', 'fora', 'conta suspensa ou sem permissão', 'Paga por uso (Zyte)', 'Mais anúncios, direto dos portais'),
    fonte('osm', 'OpenStreetMap', 'inteligencia', 'ok', 'achou o Centro e 120 pontos a 500 m', 'Grátis', 'Endereço, bairros vizinhos e comércio em volta'),
    fonte('google', 'Google', 'inteligencia', 'desligada', 'o preço não precisa dele', 'Opcional, com teto', 'Concorrentes com nota e mapa do ponto comercial'),
  ];
  const am = (id, area, preco, data, x) => ({ id, origem: 'busca', fonte: 'exemplo.com', url: 'https://exemplo.com/' + id, bairro: 'Centro', cidade: 'Anápolis', natureza: 'pedido', area, preco, data, ...x });
  const AMOSTRAS = [
    am('a1', 4316, 4300000, '2026-11-24', { endereco: 'Rua Quintino Bocaiúva' }), am('a2', 627, 850000, '2026-08-13'), am('a3', 400, 850000, '2026-09-24'),
    am('a4', 342, 500000, '2025-12-27'), am('a5', 300, 250000, '2026-06-02'), am('a6', 180, 300000, '2026-05-15'),
    am('a7', 484.52, 1600000, '2026-02-12', { endereco: 'Rua Engenheiro Portela', temConstrucao: true, valorConstrucao: 154493 }),
    am('a8', 1010, 2800000, '2026-08-01', { endereco: 'Rua Rui Barbosa', temConstrucao: true }), am('a9', 2010, 280000, '2026-10-01', { titulo: 'Lote no Condomínio Mansões do Lago' }),
  ];
  const IMOVEL = { cidade: 'Anápolis', bairro: 'Centro', area: 4900, base: 'terreno', comConstrucoes: true, areaLojas: 3000, areaGalpoes: 2500, aluguel: 70100, aluguelEstimado: true,
    descontoOferta: '', ajusteImovel: '', vacancia: '', taxa: '', restaConstrucao: '',
    frentes: [{ rua: 'Rua Rui Barbosa', medida: 83 }, { rua: 'Avenida Goiás', medida: 61 }, { rua: 'Rua 14 de Julho', medida: 57 }] };
  window.responder = (caminho, corpo) => {
    if (caminho === '/api/laudos') return [];
    if (caminho === '/api/amostragem/buscas') return [{ id: 2, criado_em: '2026-12-26T11:56:00Z', bairro: 'Centro', area: 4900, anuncios: 24 }, { id: 1, criado_em: '2026-12-25T14:10:00Z', bairro: 'Jundiaí', area: 1200, anuncios: 1 }];
    if (caminho.startsWith('/api/amostragem/buscas/')) return { id: 2, imovel: IMOVEL, amostras: AMOSTRAS, fontes: [] };
    if (caminho === '/api/uso') return {};
    if (caminho === '/api/fontes') return FONTES;
    if (caminho === '/api/fontes/testar') return FONTES.find((f) => f.id === corpo.id);
    if (caminho === '/api/jobs') return { jobId: 'exemplo' };
    if (caminho === '/api/jobs/exemplo') return { status: 'pronto', http: 200, corpo: { amostras: AMOSTRAS, fontes: [{ nome: 'Pesquisa na internet', ok: true, n: AMOSTRAS.length }, { nome: 'ZAP, VivaReal, OLX e Imovelweb', ok: false, n: 0, motivo: 'conta suspensa' }], desconto: null } };
    if (caminho === '/api/amostragem') { const r = motor.calcular(corpo.imovel, corpo.amostras); return r.erro ? { error: r.erro } : { resultado: r }; }
    if (caminho === '/api/relatorio-amostragem') return { exemplo: true };
    return { error: 'sem resposta de exemplo' };
  };
  const tela = document.getElementById('tela');
  tela.onload = () => {
    const w = tela.contentWindow;
    if (q.get('caso') === 'referencia') { w.switchTab('amostragem'); w.AMOSTRAGEM.abrir({ imovel: IMOVEL, amostras: AMOSTRAS }); }
    else if (q.get('tela')) w.switchTab(q.get('tela'));
    if (q.get('base')) { w.document.getElementById('am-base').value = q.get('base'); w.AMOSTRAGEM.tipoTela(); }
    if (q.get('abre')) setTimeout(() => { w.document.querySelectorAll('.am-item')[Number(q.get('abre')) - 1].open = true; }, 300);
    setTimeout(() => w.scrollTo(0, Number(q.get('y')) || 0), 700);
  };
  tela.srcdoc = pagina;
}

const simula = `<script>window.fetch = async (u, o = {}) => { u = typeof u === 'string' ? u : u.url;
  return new Response(JSON.stringify(parent.responder(u.split('?')[0], o.body ? JSON.parse(o.body) : {})), { status: u === '/api/jobs' ? 202 : 200, headers: { 'Content-Type': 'application/json' } }); };</script>`;
const pagina = ler('public/index.html').replace('<head>', () => '<head>' + simula)
  .replace(/<script src="\/([\w-]+\.js)"><\/script>/g, (_, f) => `<script>${ler('public/' + f)}</script>`)
  .replace(/<link[^>]+fonts\.[^>]+>/g, '');

process.stdout.write(`<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8"><title>Precifica Aí em tamanho de iPhone (dados de exemplo)</title>
<style>body{margin:0;background:#d7dbe3}iframe{width:390px;height:844px;border:0;background:#fff}</style></head>
<body><iframe id="tela" title="iPhone"></iframe><script>(${exemplo})(${js(modulos)}, ${js(pagina)});</script></body></html>`);
