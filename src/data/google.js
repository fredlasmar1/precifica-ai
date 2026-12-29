/**
 * GOOGLE — uma busca só, com trava antes da parte grátis acabar.
 *
 * O app usa UM serviço: Text Search da Places API (New). A API antiga
 * (Nearby Search) não pode mais ser ligada em projeto novo desde out/2026.
 * Endereço vem do OpenStreetMap; mapa em imagem saiu.
 *
 * Preço por chamada, pelo campo mais caro pedido (tabela do Google, 16/12/2026):
 *   - só o identificador do lugar (places.id): grátis, sem limite de franquia;
 *   - com nota e avaliações: 1.000 grátis por mês, depois US$ 35 por mil.
 *
 * A TRAVA conta TODA chamada como se fosse a mais cara. 31 dias x 28 = 868,
 * abaixo das 1.000 grátis. Regras dela:
 *   - reserva no banco ANTES de sair, então chamada que falha também conta;
 *   - o contador é do banco, então reiniciar ou ter dois servidores não zera;
 *   - sem banco, sem contador: não chama;
 *   - o dia e o mês viram no fuso do Google (Pacífico), junto com a cota dele;
 *   - as variáveis só conseguem BAIXAR os tetos. Subir exige mudar este arquivo.
 *
 * A mesma trava tem de existir no console do Google (32 por dia em cada método
 * da Places API (New)): é a que vale se a chave vazar.
 */
const URL_BUSCA = 'https://places.googleapis.com/v1/places:searchText';
const SERVICO = 'google_busca';     // contador próprio: não mistura com o da conta antiga
const FRANQUIA_MES = 1000;
const MAX_DIA = 28, MAX_MES = 850;

const teto = (v, max) => {
  if (v == null || String(v).trim() === '') return max;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.min(Math.floor(n), max) : max;
};
const tetoDia = () => teto(process.env.GOOGLE_TETO_DIA, MAX_DIA);
const tetoMes = () => teto(process.env.GOOGLE_TETO_MES, MAX_MES);

const ligado = () => /^(1|true|sim)$/i.test(String(process.env.GOOGLE_ATIVO || ''));
/** A chave, ou null quando o Google está desligado. */
const chave = () => (ligado() && String(process.env.GOOGLE_PLACES_API_KEY || '').trim()) || null;

/** Dia e mês no fuso em que o Google zera a cota e a franquia. */
function periodo(agora = new Date()) {
  const dia = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).format(agora);
  return { dia, mes: dia.slice(0, 7) };
}

const MOTIVO = {
  dia: 'O limite de buscas de hoje no Google acabou, e o app parou para não gerar custo. Ele volta às 5h da manhã.',
  mes: 'O limite de buscas deste mês no Google acabou, e o app parou para não gerar custo. Ele volta no dia 1º.',
  erro: 'Não consegui conferir o limite de uso do Google, então não fiz a busca.',
  desligado: 'O Google está desligado. Veja em Fontes.',
};

/**
 * Separa `n` chamadas de uma vez, ou nenhuma: uma análise que precisa de 7 não
 * pode gastar 4 e parar no meio.
 * @returns null se pode chamar; senão { tipo, texto }.
 */
async function reservar(n = 1) {
  if (!chave()) return { tipo: 'desligado', texto: MOTIVO.desligado };
  if (!Number.isInteger(n) || n < 1) throw new Error('reserva inválida');
  const { dia, mes } = periodo();
  let tipo;
  try {
    const r = await require('./database').reservarUso({ servico: SERVICO, dia, mes, n, tetoDia: tetoDia(), tetoMes: tetoMes() });
    if (r && r.ok === true) return null;
    tipo = r && (r.motivo === 'dia' || r.motivo === 'mes') ? r.motivo : 'erro';
  } catch (e) {
    console.warn('[Google] contador fora do ar:', e.message);
    tipo = 'erro';
  }
  console.warn(`[Google] busca não feita (${tipo}); pedidas ${n}, tetos ${tetoDia()}/dia e ${tetoMes()}/mês`);
  return { tipo, texto: MOTIVO[tipo] };
}

/** Só estes dois conjuntos de campos existem. Campo novo muda o preço. */
const CAMPOS = {
  contar: 'places.id',
  detalhar: 'places.id,places.displayName,places.location,places.businessStatus,places.rating,places.userRatingCount',
};

/** Quadrado de meio lado `m` metros em volta do ponto (a API só aceita retângulo). */
function quadrado(lat, lng, m) {
  const dLat = m / 111320, dLng = m / (111320 * Math.cos(lat * Math.PI / 180));
  return { rectangle: { low: { latitude: lat - dLat, longitude: lng - dLng }, high: { latitude: lat + dLat, longitude: lng + dLng } } };
}

/**
 * UMA chamada, sem repetir quando falha. Quem chama precisa ter reservado antes.
 * A chave vai no cabeçalho: nunca aparece em endereço, erro ou log.
 */
async function buscar({ consulta, tipo, lat, lng, meioLado, campos }) {
  const k = chave();
  if (!k) throw new Error(MOTIVO.desligado);
  if (!CAMPOS[campos]) throw new Error('campos desconhecidos');
  const corpo = { textQuery: consulta, languageCode: 'pt-BR', regionCode: 'BR', pageSize: 20, rankPreference: 'DISTANCE', locationRestriction: quadrado(lat, lng, meioLado) };
  if (tipo) { corpo.includedType = tipo; corpo.strictTypeFiltering = true; }
  const r = await fetch(URL_BUSCA, {
    method: 'POST', signal: AbortSignal.timeout(15000),
    headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': k, 'X-Goog-FieldMask': CAMPOS[campos] },
    body: JSON.stringify(corpo),
  });
  const d = await r.json().catch(() => null);
  if (!r.ok || !d) {
    const e = new Error(explicar(r.status, d));
    console.warn(`[Google] recusou (${r.status} ${(d && d.error && d.error.status) || ''}): ${e.message}`);
    throw e;
  }
  return d.places || [];
}

/** O motivo da recusa em português; o texto do Google só serve para escolher a frase. */
function explicar(http, d) {
  const err = (d && d.error) || {}, t = `${err.status || ''} ${err.message || ''} ${JSON.stringify(err.details || '')}`;
  if (/billing/i.test(t)) return 'a conta do Google está sem faturamento ativo';
  if (/API_KEY_INVALID|API key not valid/i.test(t)) return 'a chave do Google não é válida';
  if (/SERVICE_DISABLED|has not been used|is disabled/i.test(t)) return 'falta ativar a Places API (New) no projeto do Google';
  if (/API_KEY_SERVICE_BLOCKED|are blocked/i.test(t)) return 'a chave do Google não libera a Places API (New)';
  if (http === 429 || /RESOURCE_EXHAUSTED/i.test(t)) return 'a cota diária do Google acabou';
  return `o Google recusou a busca (código ${http})`;
}

/** Consumo para o painel. `null` quando o contador não respondeu. */
async function uso() {
  const { dia, mes } = periodo();
  const u = await require('./database').lerUso({ servico: SERVICO, dia, mes });
  return { ...u, tetoDia: tetoDia(), tetoMes: tetoMes(), franquiaMes: FRANQUIA_MES };
}

module.exports = { ligado, chave, reservar, buscar, explicar, uso, periodo, quadrado, CAMPOS, SERVICO, MAX_DIA, MAX_MES, FRANQUIA_MES };
