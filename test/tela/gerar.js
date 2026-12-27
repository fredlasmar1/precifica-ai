/**
 * Gera uma página única com o app em tamanho de iPhone, para ver as telas sem servidor:
 *   node test/tela/gerar.js > /tmp/tela.html
 * As respostas de /api são de exemplo, menos a Amostragem, que roda o cálculo real.
 * ?tela=amostragem abre direto em uma tela; ?caso=predio, loja ou terreno carrega um exemplo;
 * ?caso=casa ou apartamento idem; ?papel=lote, casa ou citada mostra a tela depois de ler a matrícula.
 * ?y=600 rola a página.
 */
const fs = require('fs');
const path = require('path');
const RAIZ = path.join(__dirname, '../..');
const ler = (p) => fs.readFileSync(path.join(RAIZ, p), 'utf8');

// Módulos que o cálculo usa, achados pelos require('./...').
const modulos = {};
const juntar = (function juntar(p) {
  if (modulos[p]) return;
  modulos[p] = ler(p);
  for (const m of modulos[p].matchAll(/require\('(\.[^']+)'\)/g)) juntar(path.join(path.dirname(p), m[1]).replace(/(\.js)?$/, '.js'));
});
juntar('src/data/amostragem.js'); juntar('src/data/matriculaPreco.js');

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
  const am = (id, area, preco, data, x) => ({ id, origem: 'busca', fonte: 'exemplo.com', url: 'https://exemplo.com/' + id, bairro: 'Centro', cidade: 'Anápolis', natureza: 'pedido', negocio: 'venda', uso: 'terreno', area, preco, data, ...x });
  const pronto = (id, construida, preco, x) => am(id, 0, preco, '2026-10-0' + (1 + (construida % 9)), { uso: 'loja', construida, ...x });
  const AMOSTRAS = [
    am('a1', 4316, 4300000, '2026-11-24', { endereco: 'Rua Quintino Bocaiúva' }), am('a2', 627, 850000, '2026-08-13'), am('a3', 400, 850000, '2026-09-24'),
    am('a4', 342, 500000, '2025-12-27'), am('a5', 300, 250000, '2026-06-02'), am('a6', 180, 300000, '2026-05-15'),
    am('a9', 2010, 280000, '2026-10-01', { titulo: 'Lote no Condomínio Mansões do Lago' }),
    ...[3900, 3200, 2700].map((m, i) => am('g' + i, m, m * (1100 + i * 150), '2026-11-02', { bairro: 'Jundiaí' })),
    pronto('p1', 270, 1200000, { endereco: 'Rua Rui Barbosa' }), pronto('p2', 180, 420000, { endereco: 'Avenida Goiás' }), pronto('p3', 440, 1500000, { uso: 'predio' }), pronto('p4', 570, 1300000, { areaSemRotulo: true }),
    pronto('p5', 450, 800000), pronto('p6', 360, 900000, { uso: 'galpao' }), pronto('p7', 290, 650000), pronto('p8', 125, 260000), pronto('p9', 1300, 3900000, { uso: 'predio', endereco: 'Rua 14 de Julho' }),
    pronto('p10', 60, 200000), pronto('p11', 170, 300000, { uso: 'sala' }), pronto('p12', 900, 1500000, { titulo: 'Prédio em leilão' }),
    ...[18, 21, 16, 24, 19, 17.5].map((m, i) => pronto('r' + i, 100 + i * 30, Math.round(m * (100 + i * 30)), { negocio: 'aluguel' })),
  ];
  const morar = (uso, bairro, l) => l.map(([m, p, t], i) => am(uso[0] + 'm' + i, t || 0, p * 1000, '2026-11-0' + (1 + (i % 9)), { uso, construida: m, bairro }));
  const CASAS = morar('casa', 'Vila Jaiara', [[120, 320], [170, 390], [184, 420], [122, 390], [140, 650], [160, 620, 238], [150, 670], [180, 850, 400], [140, 685], [250, 750], [100, 335, 300]]);
  const APTOS = morar('apartamento', 'Jundiaí', [[75, 450], [78, 509], [75, 570], [61, 455], [90, 315], [68, 450], [60, 235], [57, 300], [66, 584], [83, 890]]);
  if (q.get('caso') === 'casa') AMOSTRAS.splice(0, 99, ...CASAS);
  if (q.get('caso') === 'apartamento') AMOSTRAS.splice(0, 99, ...APTOS);
  const PAPEL = { lote: { tipo: 'terreno', bairro: 'Jardim Europa', areaTerreno: 360, construcao: 'nenhuma', anoUltimoAto: 1998 }, casa: { tipo: 'casa', bairro: 'Vila Jaiara', rua: 'Rua Um', numero: '10', areaTerreno: 360, construcao: 'averbada', areaConstruida: 150.5, onus: ['alienação fiduciária'] },
    citada: { tipo: 'casa', bairro: 'Vila Jaiara', medidas: { frente: '11 m', ladoDireito: '30 m' }, construcao: 'citada', anoUltimoAto: 1979 } };
  const IMOVEL = q.get('caso') === 'casa' ? { cidade: 'Anápolis', bairro: 'Vila Jaiara', tipo: 'casa', area: 300, partes: [{ uso: 'casa', area: 150 }], frentes: [] }
    : q.get('caso') === 'apartamento' ? { cidade: 'Anápolis', bairro: 'Jundiaí', tipo: 'apartamento', area: 0, partes: [{ uso: 'apartamento', area: 75 }], frentes: [] }
      : q.get('caso') === 'loja' ? { cidade: 'Anápolis', bairro: 'Centro', tipo: 'comercial', area: 0, partes: [{ uso: 'loja', area: 200 }], frentes: [{ rua: 'Rua Leopoldo de Bulhões', medida: 0 }] }
    : q.get('caso') === 'terreno' ? { cidade: 'Anápolis', bairro: 'Centro', tipo: 'terreno', area: 3500, partes: [], frentes: [{ rua: 'Rua Rui Barbosa', medida: 0 }] }
      : { cidade: 'Anápolis', bairro: 'Centro', tipo: 'comercial', area: 3000, partes: [{ uso: 'loja', area: 1500 }, { uso: 'andar', area: 1200 }, { uso: 'galpao', area: 600 }],
        frentes: [{ rua: 'Rua Rui Barbosa', medida: 83 }, { rua: 'Avenida Goiás', medida: 61 }, { rua: 'Rua 14 de Julho', medida: 57 }] };
  window.responder = (caminho, corpo) => {
    if (caminho === '/api/laudos') return [];
    if (caminho === '/api/amostragem/buscas') return [{ id: 2, criado_em: '2026-12-26T11:56:00Z', bairro: 'Centro', area: 4900, anuncios: 24 }, { id: 1, criado_em: '2026-12-25T14:10:00Z', bairro: 'Jundiaí', area: 1200, anuncios: 1 }];
    if (caminho.startsWith('/api/amostragem/buscas/')) return { id: 2, imovel: IMOVEL, amostras: AMOSTRAS, fontes: [] };
    if (caminho === '/api/uso') return {};
    if (caminho === '/api/fontes') return FONTES;
    if (caminho === '/api/fontes/testar') return FONTES.find((f) => f.id === corpo.id);
    if (caminho === '/api/jobs') { window.rota = corpo.rota; return { jobId: 'exemplo' }; }
    if (caminho === '/api/jobs/exemplo' && window.rota === '/amostragem/matricula') return { status: 'pronto', http: 200, corpo: requerer('src/data/matriculaPreco.js').paraImovel(PAPEL[q.get('papel')]) };
    if (caminho === '/api/jobs/exemplo') return { status: 'pronto', http: 200, corpo: { amostras: AMOSTRAS, fontes: [{ nome: 'Pesquisa na internet', ok: true, n: AMOSTRAS.length }, { nome: 'ZAP, VivaReal, OLX e Imovelweb', ok: false, n: 0, motivo: 'conta suspensa' }], desconto: null, guardada: true, gasto: { usd: 0.11 } } };
    if (caminho === '/api/amostragem') { const r = motor.calcular(corpo.imovel, corpo.amostras); return r.erro ? { error: r.erro } : { resultado: r }; }
    if (caminho === '/api/relatorio-amostragem') return { exemplo: true };
    return { error: 'sem resposta de exemplo' };
  };
  const tela = document.getElementById('tela');
  tela.onload = () => {
    const w = tela.contentWindow;
    if (q.get('caso')) { w.switchTab('amostragem'); w.AMOSTRAGEM.abrir({ imovel: IMOVEL, amostras: AMOSTRAS }); }
    else if (q.get('tela')) w.switchTab(q.get('tela'));
    if (q.get('papel')) {
      w.switchTab('amostragem');
      const c = w.document.createElement('canvas'); c.width = 90; c.height = 120;
      c.toBlob((b) => w.AMOSTRAGEM.arquivos({ files: [1, 2].map((n) => new w.File([b], `${n}.png`, { type: 'image/png' })), value: '' }).then(() => q.get('so') || w.AMOSTRAGEM.ler()));
    }
    if (q.get('tipo')) { w.document.getElementById('am-tipo').value = q.get('tipo'); w.AMOSTRAGEM.tipoTela(true); }
    if (q.get('grupos')) setTimeout(() => w.document.querySelectorAll('.am-grupo').forEach((d) => { d.open = true; }), 200);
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
