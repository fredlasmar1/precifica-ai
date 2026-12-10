const axios = require('axios');
const { UA_MAPAS } = require('./identificacao');

const OVERPASS_URL = 'https://overpass-api.de/api/interpreter';

// O Overpass RECUSA cliente sem identificacao: com o User-Agent padrao do axios
// ("axios/1.x") ou sem User-Agent nenhum ele responde 406 Not Acceptable, e a
// funcao caia no catch devolvendo null. Medido em 06/09/2026: mesma consulta,
// UA do axios = 406, UA descritivo = 200. A fonte gratuita de infraestrutura
// estava fora do ar so por causa deste cabecalho.
const OSM_HEADERS = {
  'Content-Type': 'application/x-www-form-urlencoded',
  'User-Agent': UA_MAPAS,
};

// ─── Uma porta só para o Overpass: paciência curta, disjuntor e memória ─────
//
// Medido nos logs de 01/12/2026: com o Overpass público sobrecarregado (502,
// 429 e timeout), cada consulta esperava 25 s + 40 s antes de desistir, e um
// laudo faz até três consultas — a avaliação que leva 15 s passou de 110 s.
// A resposta boa chega em 2 a 4 s; esperar um minuto por ela não a melhora.
//
//  - 2 tentativas, de 10 s e 15 s. É a MESMA pergunta nas duas (sem encolher
//    o raio: resultado de raio menor responde outra pergunta e subconta).
//  - Falhou as duas: disjuntor aberto por 5 min. As consultas seguintes voltam
//    na hora com "sem dado" — o laudo já sabe seguir sem o OSM e dizer isso.
//  - Deu certo: fica 30 dias no Postgres (places_cache) e 24 h em memória. O
//    entorno de um endereço não muda de uma semana para a outra.
const TENTATIVAS_MS = [10000, 15000];
const DISJUNTOR_MS = 5 * 60 * 1000;
const MEMORIA_MS = 24 * 60 * 60 * 1000;
const CACHE_DIAS = 30;
let _overpassForaAte = 0;
const _memoria = new Map();   // chave -> { em, valor }

/** @returns {Array|null} elementos do OSM, ou null se a fonte não respondeu. */
async function consultarOverpass(query) {
  if (Date.now() < _overpassForaAte) return null;
  for (const timeout of TENTATIVAS_MS) {
    try {
      const response = await axios.post(OVERPASS_URL, `data=${encodeURIComponent(query)}`, {
        timeout,
        headers: OSM_HEADERS
      });
      // O Overpass às vezes responde 200 com a lista vazia e um `remark`
      // ("runtime error: Query timed out"): isso é falha, não "não há nada aqui".
      const aviso = response.data?.remark;
      if (aviso && /error|timed out|out of memory/i.test(aviso)) throw new Error(`resposta incompleta (${aviso})`);
      return response.data?.elements || [];
    } catch (err) {
      console.warn(`[OSM] Overpass falhou (timeout ${timeout / 1000}s): ${err.message}`);
    }
  }
  _overpassForaAte = Date.now() + DISJUNTOR_MS;
  console.warn('[OSM] Overpass fora do ar — consultas suspensas por 5 min; o laudo segue sem o mapa gratuito.');
  return null;
}

/** ~110 m de precisão: duas consultas no mesmo quarteirão são a mesma pergunta. */
function chaveCache(tipo, lat, lng, raio) {
  return `osm|${tipo}|${Number(lat).toFixed(3)},${Number(lng).toFixed(3)}|${raio}`;
}

async function lerCache(chave) {
  const m = _memoria.get(chave);
  if (m && Date.now() - m.em < MEMORIA_MS) return m.valor;
  try {
    const guardado = await require('./database').lerPlacesCache(chave, CACHE_DIAS);
    if (guardado) { _memoria.set(chave, { em: Date.now(), valor: guardado }); return guardado; }
  } catch {}
  return null;
}

function gravarCache(chave, valor) {
  _memoria.set(chave, { em: Date.now(), valor });
  if (_memoria.size > 500) _memoria.delete(_memoria.keys().next().value);
  try { Promise.resolve(require('./database').gravarPlacesCache(chave, valor)).catch(() => {}); } catch {}
}

/**
 * OpenStreetMap (Overpass API) — Mapeamento detalhado de infraestrutura.
 * Gratuita, sem chave. Muito mais detalhado que Google Places para
 * mapeamento em massa.
 *
 * Retorna: comércios, serviços, escolas, hospitais, ruas,
 * transporte público, praças, bancos — tudo por coordenada/raio.
 */

/**
 * Busca infraestrutura completa num raio ao redor de um ponto.
 * Retorna contagem e exemplos por categoria.
 */
async function mapearInfraestrutura(lat, lng, raioMetros = 1000) {
  // Consulta ENXUTA. A versao antiga listava 24 clausulas, uma por tipo de
  // amenity, mais way["shop"] duas vezes — o Overpass respondia 504 (Gateway
  // Timeout) porque a consulta era pesada demais para a instancia publica.
  // Puxar "amenity", "shop" e "leisure" inteiros de uma vez e classificar aqui
  // e mais rapido E mais completo: 2,3s contra timeout, e nao perde nenhum tipo
  // que nao estivesse na lista. `out tags center` dispensa a geometria.
  // So NODES. O way["shop"] era o que estourava o Overpass: 17,9s (e 504 em
  // raio maior) contra 3,9s sem ele, por um punhado de lojas mapeadas como
  // poligono. Nao vale o preco.
  const query = `
    [out:json][timeout:25];
    (
      node["amenity"](around:${raioMetros},${lat},${lng});
      node["shop"](around:${raioMetros},${lat},${lng});
      node["leisure"](around:${raioMetros},${lat},${lng});
      node["highway"="bus_stop"](around:${raioMetros},${lat},${lng});
    );
    out tags center;
  `;

  // A retentativa REPETE a mesma pergunta com mais paciencia. Nao encolhe o
  // raio: um resultado de 800m devolvido no lugar de um de 1.500m responde
  // outra pergunta e subconta sem avisar — foi assim que "Escolas: 0" apareceu
  // num bairro com escola. (Tentativas, disjuntor e cache: consultarOverpass.)
  const chave = chaveCache('infra', lat, lng, raioMetros);
  const guardado = await lerCache(chave);
  if (guardado) return guardado;

  const elementos = await consultarOverpass(query);
  if (!elementos) return null;
  const resultado = classificarElementos(elementos);
  // Lista vazia não vai para o cache: num mapa colaborativo pode ser falha
  // passageira, e guardar "nada aqui" por 30 dias esconderia o bairro.
  if (elementos.length) gravarCache(chave, resultado);
  return resultado;
}

/**
 * Classifica os elementos do OSM em categorias úteis para o mercado imobiliário.
 */
function classificarElementos(elements) {
  const categorias = {
    comercio: { total: 0, tipos: {}, exemplos: [] },
    alimentacao: { total: 0, tipos: {}, exemplos: [] },
    saude: { total: 0, tipos: {}, exemplos: [] },
    educacao: { total: 0, tipos: {}, exemplos: [] },
    financeiro: { total: 0, tipos: {}, exemplos: [] },
    transporte: { total: 0, tipos: {}, exemplos: [] },
    lazer: { total: 0, tipos: {}, exemplos: [] },
    servicos_publicos: { total: 0, tipos: {}, exemplos: [] }
  };

  for (const el of elements) {
    const tags = el.tags || {};
    const nome = tags.name || tags.brand || null;

    // Comércio (shop=*)
    if (tags.shop) {
      categorias.comercio.total++;
      categorias.comercio.tipos[tags.shop] = (categorias.comercio.tipos[tags.shop] || 0) + 1;
      if (nome && categorias.comercio.exemplos.length < 5) categorias.comercio.exemplos.push(nome);
    }

    // Alimentação
    if (['restaurant', 'cafe', 'fast_food', 'bar'].includes(tags.amenity)) {
      categorias.alimentacao.total++;
      categorias.alimentacao.tipos[tags.amenity] = (categorias.alimentacao.tipos[tags.amenity] || 0) + 1;
      if (nome && categorias.alimentacao.exemplos.length < 5) categorias.alimentacao.exemplos.push(nome);
    }

    // Saúde
    if (['hospital', 'clinic', 'pharmacy', 'dentist'].includes(tags.amenity)) {
      categorias.saude.total++;
      categorias.saude.tipos[tags.amenity] = (categorias.saude.tipos[tags.amenity] || 0) + 1;
      if (nome && categorias.saude.exemplos.length < 5) categorias.saude.exemplos.push(nome);
    }

    // Educação
    if (['school', 'university', 'kindergarten'].includes(tags.amenity)) {
      categorias.educacao.total++;
      categorias.educacao.tipos[tags.amenity] = (categorias.educacao.tipos[tags.amenity] || 0) + 1;
      if (nome && categorias.educacao.exemplos.length < 5) categorias.educacao.exemplos.push(nome);
    }

    // Financeiro
    if (['bank', 'atm'].includes(tags.amenity)) {
      categorias.financeiro.total++;
      categorias.financeiro.tipos[tags.amenity] = (categorias.financeiro.tipos[tags.amenity] || 0) + 1;
      if (nome && categorias.financeiro.exemplos.length < 5) categorias.financeiro.exemplos.push(nome);
    }

    // Transporte
    if (tags.highway === 'bus_stop' || ['fuel', 'parking'].includes(tags.amenity)) {
      categorias.transporte.total++;
      const tipo = tags.highway === 'bus_stop' ? 'bus_stop' : tags.amenity;
      categorias.transporte.tipos[tipo] = (categorias.transporte.tipos[tipo] || 0) + 1;
      if (nome && categorias.transporte.exemplos.length < 5) categorias.transporte.exemplos.push(nome);
    }

    // Lazer
    if (tags.leisure) {
      categorias.lazer.total++;
      categorias.lazer.tipos[tags.leisure] = (categorias.lazer.tipos[tags.leisure] || 0) + 1;
      if (nome && categorias.lazer.exemplos.length < 5) categorias.lazer.exemplos.push(nome);
    }

    // Serviços públicos
    if (['place_of_worship', 'post_office', 'police', 'fire_station'].includes(tags.amenity)) {
      categorias.servicos_publicos.total++;
      categorias.servicos_publicos.tipos[tags.amenity] = (categorias.servicos_publicos.tipos[tags.amenity] || 0) + 1;
      if (nome && categorias.servicos_publicos.exemplos.length < 5) categorias.servicos_publicos.exemplos.push(nome);
    }
  }

  // Score de urbanização (0-100)
  const totalPontos = Object.values(categorias).reduce((s, c) => s + c.total, 0);
  const score = Math.min(100, Math.round(totalPontos * 1.5));

  // Perfil do local
  let perfil = 'residencial';
  if (categorias.comercio.total >= 20 && categorias.alimentacao.total >= 10) perfil = 'comercial forte';
  else if (categorias.comercio.total >= 10 || categorias.alimentacao.total >= 5) perfil = 'misto';
  else if (totalPontos < 10) perfil = 'residencial isolado';

  // Vocação
  const vocacoes = [];
  if (categorias.comercio.total >= 15) vocacoes.push('comércio');
  if (categorias.alimentacao.total >= 8) vocacoes.push('gastronomia');
  if (categorias.saude.total >= 5) vocacoes.push('saúde');
  if (categorias.educacao.total >= 3) vocacoes.push('educação');
  if (categorias.financeiro.total >= 3) vocacoes.push('financeiro');

  return {
    totalEstabelecimentos: totalPontos,
    scoreUrbanizacao: score,
    perfil,
    vocacoes,
    categorias,
    resumo: gerarResumo(categorias, perfil, score, vocacoes)
  };
}

function gerarResumo(categorias, perfil, score, vocacoes) {
  const parts = [];
  parts.push(`Região ${perfil} (score urbanização: ${score}/100).`);

  if (vocacoes.length > 0) {
    parts.push(`Vocação: ${vocacoes.join(', ')}.`);
  }

  const destaques = [];
  if (categorias.comercio.total > 0) destaques.push(`${categorias.comercio.total} comércios`);
  if (categorias.alimentacao.total > 0) destaques.push(`${categorias.alimentacao.total} restaurantes/bares`);
  if (categorias.saude.total > 0) destaques.push(`${categorias.saude.total} saúde`);
  if (categorias.educacao.total > 0) destaques.push(`${categorias.educacao.total} escolas`);
  if (categorias.financeiro.total > 0) destaques.push(`${categorias.financeiro.total} bancos/caixas`);
  if (categorias.transporte.total > 0) destaques.push(`${categorias.transporte.total} transporte`);

  if (destaques.length > 0) {
    parts.push(`No raio de 1km: ${destaques.join(', ')}.`);
  }

  return parts.join(' ');
}

/**
 * Busca as ruas principais de um bairro via OpenStreetMap.
 */
async function buscarRuasPrincipais(lat, lng, raioMetros = 1500) {
  const query = `
    [out:json][timeout:20];
    (
      way["highway"~"primary|secondary|tertiary"](around:${raioMetros},${lat},${lng});
    );
    out tags;
  `;

  const chave = chaveCache('ruas', lat, lng, raioMetros);
  const guardado = await lerCache(chave);
  if (guardado && Array.isArray(guardado.ruas)) return guardado.ruas;

  const elementos = await consultarOverpass(query);
  if (!elementos) return [];   // fonte fora do ar: sem ruas neste laudo (não vai para o cache)

  const ruas = [];
  for (const el of elementos) {
    if (el.tags?.name && !ruas.includes(el.tags.name)) {
      ruas.push(el.tags.name);
    }
  }
  const resultado = ruas.slice(0, 15);
  if (resultado.length) gravarCache(chave, { ruas: resultado });
  return resultado;
}

module.exports = { mapearInfraestrutura, buscarRuasPrincipais };
