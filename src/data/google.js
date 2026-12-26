/**
 * GOOGLE — opcional, desligado por padrão, com um teto só para tudo.
 *
 * Liga com GOOGLE_ATIVO=1 além da chave. Sem isso o app nem tenta, porque
 * nada do preço depende dele.
 *
 * O teto antes valia só para a busca de comércio; endereço e mapa passavam por
 * fora. Agora toda chamada ao Google pede licença aqui. A reserva é somada na
 * hora, em memória, porque uma análise dispara várias chamadas juntas e todas
 * liam o mesmo contador do banco antes de alguma gravar.
 */
const TETO_DIA = Number(process.env.GOOGLE_TETO_DIA) || 150;
const TETO_MES = Number(process.env.GOOGLE_TETO_MES) || 1500;

const ligado = () => /^(1|true|sim)$/i.test(String(process.env.GOOGLE_ATIVO || ''));
/** A chave, ou null quando o Google está desligado. */
const chave = () => (ligado() && process.env.GOOGLE_PLACES_API_KEY) || null;

let conta = null;   // { dia, mes, usoDia, usoMes }
let carregando = null;
let _avisou = '';

async function carregar(dia, mes) {
  const db = require('./database');
  const [usoDia, usoMes] = await Promise.all([db.obterUsoDia('google_places'), db.obterUso('google_places')]);
  conta = { dia, mes, usoDia: Number(usoDia) || 0, usoMes: Number(usoMes) || 0 };
}

/** @returns null se pode chamar (já contando esta); senão o motivo. */
async function pedirLicenca() {
  if (!chave()) return 'Google desligado';
  const dia = new Date().toISOString().slice(0, 10), mes = dia.slice(0, 7);
  if (!conta || conta.dia !== dia || conta.mes !== mes) {
    carregando = carregando || carregar(dia, mes).finally(() => { carregando = null; });
    await carregando;
  }
  const razao = conta.usoDia >= TETO_DIA ? `teto diário de ${TETO_DIA} consultas ao Google atingido`
    : conta.usoMes >= TETO_MES ? `teto mensal de ${TETO_MES} consultas ao Google atingido` : null;
  if (razao) {
    if (_avisou !== dia + razao) { _avisou = dia + razao; console.warn(`[Google] ${razao}. Ajuste GOOGLE_TETO_DIA/GOOGLE_TETO_MES se for legítimo.`); }
    return razao;
  }
  conta.usoDia++; conta.usoMes++;
  try { const db = require('./database'); db.registrarUso('google_places', 1); db.registrarUsoDia('google_places', 1); } catch {}
  return null;
}

/** Cliente oficial do Google em que cada método pede licença antes. */
function comTeto(client) {
  return new Proxy(client, {
    get(alvo, nome) {
      const f = alvo[nome];
      if (typeof f !== 'function') return f;
      return async (...args) => {
        const razao = await pedirLicenca();
        if (razao) throw new Error(razao);
        return f.apply(alvo, args);
      };
    },
  });
}

module.exports = { ligado, chave, pedirLicenca, comTeto, TETO_DIA, TETO_MES };
