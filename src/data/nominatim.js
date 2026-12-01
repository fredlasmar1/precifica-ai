/**
 * GEOCODIFICAÇÃO GRÁTIS — OpenStreetMap (Nominatim)
 * ─────────────────────────────────────────────────────────────────────
 * O Google Geocoding passou a responder 403 (cobrança) em dez/2026 e o dono
 * decidiu não pagar. Sem coordenadas o motor perdia os bairros vizinhos e
 * não conseguia medir a distância dos anúncios — a avaliação do Jardim
 * Esperança saiu com casas a 10 km de distância.
 *
 * O Nominatim acha os bairros de Anápolis (Jardim Esperança, Vila São
 * Joaquim, Anápolis City... testado 01/12/2026). Regras de uso dele:
 * no máximo 1 requisição por segundo e cache dos resultados — por isso a
 * fila serializada e o cache de 30 dias abaixo.
 */
const axios = require('axios');
const cache = require('./cacheFile');

const BASE = 'https://nominatim.openstreetmap.org';
const UA = 'geo-avaliacao-imoveis/1.0';
const TTL_OK = 2592000;   // 30 dias: bairro não muda de lugar
const TTL_VAZIO = 86400;  // 1 dia para "não achou"
const INTERVALO_MS = 1100;

let fila = Promise.resolve();
let ultima = 0;

function naFila(fn) {
  const p = fila.then(async () => {
    const espera = ultima + INTERVALO_MS - Date.now();
    if (espera > 0) await new Promise((r) => setTimeout(r, espera));
    ultima = Date.now();
    return fn();
  });
  fila = p.catch(() => {});
  return p;
}

const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim();

async function chamar(caminho, params, chaveCache) {
  const emCache = cache.get(chaveCache);
  if (emCache) return emCache.vazio ? null : emCache;
  try {
    const res = await naFila(() => axios.get(`${BASE}${caminho}`, {
      params: { format: 'jsonv2', addressdetails: 1, 'accept-language': 'pt-BR', ...params },
      headers: { 'User-Agent': UA },
      timeout: 10000,
    }));
    const d = res.data;
    const vazio = !d || (Array.isArray(d) && !d.length) || d.error;
    cache.set(chaveCache, vazio ? { vazio: true } : d, vazio ? TTL_VAZIO : TTL_OK);
    return vazio ? null : d;
  } catch (e) {
    console.warn(`[OSM] ${caminho} falhou:`, e.message);
    return null; // erro de rede não vai para o cache
  }
}

/** Bairro do objeto address do Nominatim. */
function bairroDe(address) {
  const a = address || {};
  return a.suburb || a.neighbourhood || a.quarter || a.city_district || a.residential || a.hamlet || null;
}

function cidadeDe(address) {
  const a = address || {};
  return a.city || a.town || a.municipality || a.village || null;
}

const TIPOS_LOCAIS = ['suburb', 'neighbourhood', 'quarter', 'city_district', 'residential', 'road', 'house', 'building', 'place', 'hamlet', 'isolated_dwelling', 'square'];

/**
 * Procura um lugar em Goiás. Devolve { lat, lng, bairro, cidade, tipo, nome }
 * ou null. Só aceita resultado DENTRO da cidade pedida e mais específico que
 * a cidade (o Nominatim às vezes devolve o município inteiro).
 */
async function buscar(texto, cidade) {
  const chave = `osm_s_${norm(texto)}`.slice(0, 220);
  const d = await chamar('/search', { q: `${texto}, Goiás, Brasil`, countrycodes: 'br', limit: 3 }, chave);
  if (!Array.isArray(d)) return null;
  const cid = norm(cidade);
  for (const r of d) {
    const c = norm(cidadeDe(r.address));
    if (cid && c && !c.includes(cid) && !cid.includes(c)) continue;
    if (!TIPOS_LOCAIS.includes(r.addresstype)) continue;
    return {
      lat: Number(r.lat), lng: Number(r.lon),
      bairro: bairroDe(r.address) || (['suburb', 'neighbourhood', 'quarter'].includes(r.addresstype) ? r.name : null),
      cidade: cidadeDe(r.address), tipo: r.addresstype, nome: r.display_name,
      rua: (r.address || {}).road || null,
    };
  }
  return null;
}

/**
 * O que há neste ponto? Devolve { bairro, cidade, rua }.
 * zoom 14 = nível de bairro: com zoom 16+ o Nominatim devolve a quadra
 * ("Munir Calixto") e o address vem SEM o suburb (Jardim Esperança).
 */
async function reverso(lat, lng, zoom = 14) {
  const chave = `osm_r_${lat.toFixed(4)}_${lng.toFixed(4)}_${zoom}`;
  const d = await chamar('/reverse', { lat, lon: lng, zoom }, chave);
  if (!d || !d.address) return null;
  return { bairro: bairroDe(d.address), cidade: cidadeDe(d.address), rua: d.address.road || null };
}

/** Centro da cidade = o ponto que o OSM usa para o município. */
async function centroCidade(cidade) {
  const chave = `osm_c_${norm(cidade)}`;
  const d = await chamar('/search', { city: cidade, state: 'Goiás', country: 'Brasil', limit: 1 }, chave);
  const r = Array.isArray(d) ? d[0] : null;
  return r ? { lat: Number(r.lat), lng: Number(r.lon) } : null;
}

module.exports = { buscar, reverso, centroCidade };
