const cache = require('./cacheFile');
const osm = require('./nominatim');

const GEO_CACHE_TTL = 604800; // 7 dias

/**
 * Valida e localiza o endereço pelo OpenStreetMap (grátis).
 * Devolve { valido, lat, lng, bairroGoogle, cidadeGoogle, bairrosProximos,
 * distanciaCentroKm, viasProximas }; os nomes "…Google" são só do formato antigo.
 * Tenta "rua, bairro, cidade"; se a rua não existir no mapa, cai para o
 * centro do bairro (ainda serve para vizinhos e distância dos anúncios).
 */
async function validarEndereco(cidade, bairro, endereco) {
  const cacheKey = `geoosm_${endereco || ''}_${bairro}_${cidade}`.toLowerCase().replace(/\s/g, '_').slice(0, 200);
  const emCache = cache.get(cacheKey);
  if (emCache) return emCache;
  try {
    let ponto = endereco ? await osm.buscar(`${endereco}, ${bairro}, ${cidade}`, cidade) : null;
    let precisao = 'endereço';
    if (!ponto) { ponto = await osm.buscar(`${bairro}, ${cidade}`, cidade); precisao = 'bairro'; }
    if (!ponto) {
      console.warn(`[Geo/OSM] Não achou: ${endereco || ''} ${bairro}, ${cidade}`);
      return { valido: false, motivo: 'Bairro não encontrado no OpenStreetMap' };
    }
    const location = { lat: ponto.lat, lng: ponto.lng };

    // Vizinhos: 4 pontos a ~1 km (sequencial — 1 consulta/s)
    const off = 0.009;
    const vizinhos = [];
    for (const p of [[off, 0], [-off, 0], [0, off], [0, -off]]) {
      const r = await osm.reverso(location.lat + p[0], location.lng + p[1]);
      if (r && r.bairro) vizinhos.push(r.bairro);
    }
    const centro = await osm.centroCidade(cidade);
    const distanciaCentroKm = centro ? Math.round(haversine(location.lat, location.lng, centro.lat, centro.lng) * 10) / 10 : null;
    const bairroMapa = ponto.bairro || bairro;
    const resultado = {
      valido: true,
      fonteGeo: 'OpenStreetMap',
      precisao,
      enderecoCompleto: ponto.nome,
      lat: location.lat,
      lng: location.lng,
      bairroGoogle: bairroMapa,
      cidadeGoogle: ponto.cidade || cidade,
      bairrosProximos: [...new Set(vizinhos)].filter((b) => b.toLowerCase() !== String(bairroMapa).toLowerCase() && b.toLowerCase() !== String(bairro).toLowerCase()),
      distanciaCentroKm,
      viasProximas: ponto.rua ? [ponto.rua] : [],
    };
    console.log(`[Geo/OSM] ${resultado.enderecoCompleto} (${precisao}) | Vizinhos: ${resultado.bairrosProximos.join(', ')} | ${distanciaCentroKm} km do centro`);
    cache.set(cacheKey, resultado, GEO_CACHE_TTL);
    return resultado;
  } catch (err) {
    console.error('[Geo/OSM] Erro:', err.message);
    return null;
  }
}

/**
 * Fórmula de Haversine para distância entre coordenadas em km
 */
function haversine(lat1, lng1, lat2, lng2) {
  const R = 6371;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLng = (lng2 - lng1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) ** 2 +
            Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
            Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * A que distância o lote está da divisa com um bairro vizinho? Sonda 8
 * direções a 150/300/500 m por geocodificação reversa e devolve a menor
 * distância em que aparece um dos bairros-alvo. É MEDIDA, não opinião —
 * é o que permite dizer "a 150 m do Anápolis City" no parecer.
 * Até 16 consultas ao OpenStreetMap; só roda quando há
 * vizinho mais valorizado que o bairro (decisão do chamador).
 */
async function medirFronteira(location, alvos = []) {
  if (!location || !alvos.length) return null;
  const norm = (t) => String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
  const alvosN = alvos.map(norm);
  const dirs = [['norte', 0, 1], ['nordeste', 1, 1], ['leste', 1, 0], ['sudeste', 1, -1], ['sul', 0, -1], ['sudoeste', -1, -1], ['oeste', -1, 0], ['noroeste', -1, 1]];
  const mLat = 1 / 111320, mLng = 1 / (111320 * Math.cos(location.lat * Math.PI / 180));
  // OpenStreetMap: 1 consulta/s, então 2 raios (16 sondas no pior caso), não 3.
  for (const raio of [200, 400]) {
    const achados = [];
    for (const [nome, dx, dy] of dirs) {
      const k = (dx && dy) ? Math.SQRT1_2 : 1;
      const r = await osm.reverso(location.lat + dy * k * raio * mLat, location.lng + dx * k * raio * mLng);
      if (r && r.bairro && alvosN.includes(norm(r.bairro))) achados.push({ bairro: r.bairro, direcao: nome, distanciaM: raio });
    }
    if (achados.length) return { ...achados[0], direcoes: [...new Set(achados.map((x) => x.direcao))] };
  }
  return null;
}

/**
 * Onde fica o BAIRRO de um anúncio? Geocodifica "bairro, cidade" no
 * OpenStreetMap e devolve { lat, lng } — ou null quando não acha o bairro
 * (resposta com a cidade inteira não serve para medir distância).
 */
async function geocodificarBairro(cidade, bairro) {
  if (!bairro) return null;
  // O anúncio escreve "Parque Brasília 2ª Etapa", "Loteamento Residencial
  // América"; o mapa conhece "Parque Brasília", "Residencial América".
  const semEtapa = String(bairro).replace(/\b\d+\s*[ªaº°o]?\s*etapa\b/gi, '').replace(/\s+/g, ' ').trim();
  const semPrefixo = semEtapa.replace(/^(loteamento|conjunto habitacional|conjunto|setor)\s+/i, '').trim();
  const variantes = [...new Set([bairro, semEtapa, semPrefixo].filter((v) => v && v.length > 3))];
  for (const v of variantes) {
    const r = await osm.buscar(`${v}, ${cidade}`, cidade);
    if (r) return { lat: r.lat, lng: r.lng };
  }
  return null;
}

/**
 * ANÚNCIO LONGE NÃO É COMPARÁVEL.
 *
 * Visto em produção (01/12/2026, casa para alugar no Jardim Esperança): a
 * Perplexity não achou anúncio no bairro e devolveu casas de Anápolis inteira
 * (Jardim das Américas, Samambaias, Anápolis City...). O filtro de padrão não
 * pegou porque o bairro não estava na tabela, e o laudo escreveu "3 anúncios
 * em Jardim Esperança".
 *
 * Mede a distância de cada anúncio até o imóvel (pelo centro do bairro do
 * anúncio) e marca `distanciaKm`. Acima de RAIO_MAX_KM sai da amostra — desde
 * que sobrem pelo menos 2; senão fica tudo, marcado, com a nota dizendo isso.
 * Anúncio do MESMO bairro nunca é medido nem cortado.
 */
const RAIO_MAX_KM = 4;
async function filtrarPorDistancia(resultado, geoInfo, cidade, bairroRef) {
  const comps = resultado && resultado.comparativos;
  if (!Array.isArray(comps) || !comps.length || !geoInfo || !geoInfo.lat) return resultado;
  const n = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').trim();
  const ref = n(bairroRef);
  const nomes = [...new Set(comps.map((c) => String(c.bairro || '').trim()).filter((b) => b && n(b) !== ref))].slice(0, 12);
  const pos = {};
  await Promise.all(nomes.map(async (b) => { pos[n(b)] = await geocodificarBairro(cidade, b); }));

  const marcados = comps.map((c) => {
    const b = n(c.bairro);
    if (!b || b === ref) return { ...c, distanciaKm: b === ref ? 0 : null };
    const p = pos[b];
    if (!p) return { ...c, distanciaKm: null };
    return { ...c, distanciaKm: Math.round(haversine(geoInfo.lat, geoInfo.lng, p.lat, p.lng) * 10) / 10 };
  });
  const mesmo = (c) => c.distanciaKm === 0 && n(c.bairro) === ref;
  const perto = marcados.filter((c) => mesmo(c) || !c.bairro || (c.distanciaKm != null && c.distanciaKm <= RAIO_MAX_KM));
  const longe = marcados.filter((c) => c.bairro && c.distanciaKm != null && c.distanciaKm > RAIO_MAX_KM).sort((x, y) => x.distanciaKm - y.distanciaKm);
  // Outro bairro que o mapa não achou: não dá para provar que é perto.
  // Visto em 01/12: "Parque Brasília 2ª Etapa" (outro lado da cidade) entrou
  // por não ter sido localizado e puxou o aluguel de R$ 2,4 mil para R$ 3,6 mil.
  const semLocal = marcados.filter((c) => c.bairro && c.distanciaKm == null && n(c.bairro) !== ref);
  if (!longe.length && !semLocal.length) return { ...resultado, comparativos: marcados };

  const fmt = (arr) => arr.map((c) => c.distanciaKm != null ? `${c.bairro} (${c.distanciaKm} km)` : `${c.bairro} (não localizado)`).join('; ');
  if (perto.length >= 2) {
    const fora = [...longe, ...semLocal];
    console.log(`[Distância] ${bairroRef}: ${marcados.length} → ${perto.length} anúncios; fora: ${fmt(fora)}`);
    return { ...resultado, comparativos: perto, anunciosAnalisados: perto.length, notaDistancia: `${fora.length} anúncio(s) longe do imóvel ou sem localização ficaram de fora: ${fmt(fora)}.` };
  }
  // Não há 2 anúncios perto: usa os MAIS PRÓXIMOS que existem (até 3 no
  // total), medidos — nunca os não localizados, a menos que não sobre nada.
  let usados = [...perto, ...longe].slice(0, Math.max(3, perto.length));
  if (usados.length < 2) usados = [...usados, ...semLocal].slice(0, 3);
  if (usados.length < 2) return { ...resultado, comparativos: marcados, confianca: 'baixa', notaDistancia: `Não há anúncios comparáveis localizados perto do imóvel. Trate o valor como indicativo.` };
  const fora = marcados.filter((c) => !usados.includes(c));
  console.warn(`[Distância] ${bairroRef}: só ${perto.length} anúncio(s) a até ${RAIO_MAX_KM} km — usando os ${usados.length} mais próximos: ${fmt(usados)}`);
  return {
    ...resultado, comparativos: usados, anunciosAnalisados: usados.length, confianca: 'baixa',
    notaDistancia: `Não há anúncios suficientes a até ${RAIO_MAX_KM} km do imóvel. Foram usados os mais próximos encontrados: ${fmt(usados)}${fora.length ? `; ficaram de fora: ${fmt(fora)}` : ''}. Trate o valor como indicativo.`,
  };
}

module.exports = { validarEndereco, medirFronteira, geocodificarBairro, filtrarPorDistancia, RAIO_MAX_KM };
