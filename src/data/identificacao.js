/**
 * Identificação deste app para os serviços públicos de mapa (Overpass e
 * Nominatim, do OpenStreetMap).
 *
 * Eles recusam cliente anônimo — com o User-Agent padrão do axios o Overpass
 * responde 406 — então o nome do app vai sempre. O contato é opcional e vem da
 * variável OSM_CONTATO, definida na Railway por quem administra o app: e-mail
 * pessoal não fica escrito no código de um repositório público.
 */
const contato = String(process.env.OSM_CONTATO || '').trim();

const UA_MAPAS = `PrecificaAI/1.0 (avaliacao imobiliaria${contato ? `; contato: ${contato}` : ''})`;

module.exports = { UA_MAPAS };
