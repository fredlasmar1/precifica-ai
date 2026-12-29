/** O nome da rua e do prédio como o anúncio escreve, num formato que dá para comparar. Módulo puro. */
const { limpar } = require('./pgvRuasCentro');

const NUMERO = { 1: 'primeiro', 7: 'sete', 10: 'dez', 14: 'quatorze', 15: 'quinze' };

/** "R. Quinze de Dezembro, 157" e "Rua 15 de Dezembro" são a mesma rua; "Rua L-017" é a L 17. Sem nome que diga qual é, volta vazio. */
function ruaDe(endereco) {
  const t = limpar(String(endereco || '').split(/,|\(| - | com /i)[0]).replace(/^(rua|avenida|praca|travessa|viela|alameda) /, '');
  const sigla = t.match(/^([a-z]{1,3}) ?0*(\d{1,4})\b/);
  if (sigla) return `${sigla[1]} ${Number(sigla[2])}`;
  const nome = t.replace(/^(\d+) de /, (x, n) => (NUMERO[n] ? `${NUMERO[n]} de ` : x)).replace(/( n| numero)? \d.*$/, '');
  return /[a-z]{3}/.test(nome) ? nome : '';
}

/** Rua com o número da porta, ou vazio quando falta um dos dois. */
function portaDe(endereco) {
  const rua = ruaDe(endereco), n = String(endereco || '').match(/,\s*(?:n[º°.o]*\s*)?(\d+)/i);
  return rua && n ? `${rua} ${Number(n[1])}` : '';
}

/** O nome do prédio ou da rua, sem "Edifício", "Condomínio" ou "Rua" na frente nem número atrás. */
const predioDe = (nome) => limpar(String(nome || '').split(',')[0]).replace(/\b(edificio|ed|condominio|residencial|residence|predio|rua|avenida)\b/g, ' ').replace(/ \d+$/, '').replace(/\s+/g, ' ').trim();

module.exports = { ruaDe, portaDe, predioDe };
