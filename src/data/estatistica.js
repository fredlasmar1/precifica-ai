/** Contas e formatos usados pelo cálculo por amostragem (terreno e construído). */

// t de Student para 80% de confiança (bicaudal), por graus de liberdade.
const T80 = [null, 3.078, 1.886, 1.638, 1.533, 1.476, 1.440, 1.415, 1.397, 1.383, 1.372, 1.363, 1.356, 1.350, 1.345, 1.341];
const t80 = (gl) => T80[gl] || 1.30;

const soma = (v) => v.reduce((a, b) => a + b, 0);
const media = (v) => soma(v) / v.length;
const mediana = (v) => { const o = [...v].sort((a, b) => a - b), i = o.length >> 1; return o.length % 2 ? o[i] : (o[i - 1] + o[i]) / 2; };
const num = (v) => { const x = Number(v); return Number.isFinite(x) && x > 0 ? x : 0; };
const limitar = (v, a, b) => Math.max(a, Math.min(b, v));
/** Porcentagem digitada, ou o padrão quando o campo ficou em branco. */
const porcento = (v, padrao, min, max) => (v == null || v === '' || !Number.isFinite(Number(v)) ? padrao : limitar(Number(v), min, max));

/** Valor na posição q da fila (0 a 1), já ordenada. */
function naFila(v, q) {
  const i = limitar(q, 0, 1) * (v.length - 1), a = Math.floor(i);
  return v[a] + (v[Math.min(a + 1, v.length - 1)] - v[a]) * (i - a);
}

/** Metade do intervalo de 80% de confiança da média, como fração dela. */
function margem80(v) {
  if (v.length < 2) return 1;
  const m = media(v), desvio = Math.sqrt(soma(v.map((x) => (x - m) ** 2)) / (v.length - 1));
  return m ? (t80(v.length - 1) * desvio) / Math.sqrt(v.length) / m : 1;
}

/**
 * Fator de área de Abunahman: quanto maior a área, menor o preço por m².
 * (área da amostra ÷ área do imóvel) elevado a 1/4 quando a diferença é de até
 * 30%, e a 1/8 acima disso.
 */
function fatorArea(areaAmostra, areaImovel) {
  const r = num(areaAmostra) / num(areaImovel);
  if (!Number.isFinite(r) || r <= 0) return 1;
  return Math.pow(r, Math.abs(r - 1) <= 0.30 ? 1 / 4 : 1 / 8);
}

const n0 = (v) => Math.round(v).toLocaleString('pt-BR');
const milhoes = (v) => { const m = Math.round(v / 1e5) / 10; return v >= 999500 ? `R$ ${m.toLocaleString('pt-BR', { minimumFractionDigits: 1 })} ${m < 2 ? 'milhão' : 'milhões'}` : `R$ ${n0(v / 1000)} mil`; };
const pct = (f) => Math.round((f - 1) * 1000) / 10;
const arredondar = (v) => { const passo = v >= 1e5 ? 1e3 : 100; return Math.round(v / passo) * passo; };
/** Aluguel é número pequeno: passo de R$ 50 até 3 mil, de 100 até 20 mil e de 500 acima. */
const arredondarAluguel = (v) => { const passo = v >= 2e4 ? 500 : v >= 3e3 ? 100 : 50; return Math.round(v / passo) * passo; };
/** Preço do m² em texto: o do aluguel precisa dos centavos. */
const porM2 = (v) => (v < 100 ? v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : n0(v));
const semAcento = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

module.exports = { soma, media, mediana, naFila, num, limitar, porcento, margem80, fatorArea, n0, milhoes, pct, arredondar, arredondarAluguel, porM2, semAcento };
