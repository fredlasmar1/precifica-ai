/**
 * PLANTA GENÉRICA DE VALORES 2023 — RUAS DO CENTRO DE ANÁPOLIS (R$/m² de terreno).
 *
 * No Centro a mediana do bairro (R$ 800) esconde o que decide o preço: a mesma
 * planta vai de R$ 500 nas travessas a R$ 1.700 na Avenida Brasil. Transcrito do
 * Anexo I da Prefeitura, páginas 76 a 85, em 25/12/2026:
 * anapolis.go.gov.br/anexos/Fazenda/2022_12_15/Anexo_I.pdf
 *
 * Cada rua tem um só valor em todas as quadras, menos Goiás (1.000 a 1.500) e
 * Federal (300 a 800), onde fica o valor mais comum. Ficaram de fora ruas só com
 * número e "Central", que se confunde com o nome do setor. Outros bairros seguem
 * com a mediana do bairro.
 */
const VALORES = {
  1700: ['brasil', 'brasil sul', 'brasil norte'],
  1500: ['bom jesus', 'goias'],
  1350: ['fayad hanna', 'xavier de almeida', 'americano do brasil', 'das maes', 'santana', 'dona sandita', 'engenheiro portela', 'general joaquim inacio'],
  1300: ['universitaria', 'antonio xavier nunes', 'oeste'],
  1250: ['senador jose lourenco dias', 'jose lourenco dias'],
  1200: ['miguel joao', 'pedro ludovico', 'dona julieta', 'barao do rio branco', 'rui barbosa'],
  1100: ['doutor james fanstone', 'james fanstone', '1 de maio', 'primeiro de maio', '15 de dezembro', 'quinze de dezembro', '7 de setembro', 'sete de setembro',
    'coronel batista', 'desembargador jaime', 'manoel dabadia', 'manoel da abadia', 'senador eugenio jardim', 'eugenio jardim', 'tonico de pina'],
  1000: ['amazilio lino de souza', 'getulino artiaga', 'tiradentes', '10 de marco', 'dez de marco', 'arinesto de oliveira pinto'],
  900: ['14 de julho', 'quatorze de julho', 'aloisio crispim', 'doutor genserico', 'genserico'],
  800: ['federal', 'professor benvindo machado', 'barao de cotegipe', 'bela vista', 'benjamim constant', 'benjamin constant', 'calixto abdala',
    'coronel aquiles de pina', 'aquiles de pina', 'conde afonso celso', 'firmo de velasco', 'floriano peixoto', 'jornalista arlindo cardoso', 'arlindo cardoso',
    'quintino bocaiuva', 'senador socrates mardocheu diniz', 'socrates mardocheu diniz', 'socrates diniz'],
  700: ['campos sales', 'sao jorge', 'alberico borges de carvalho', 'amazonas', 'couto magalhaes', 'cristovao campos', 'dona doca', 'ermeti simonetti',
    'guimaraes natal', 'leopoldo de bulhoes'],
  650: ['estrada de ferro', 'maua'],
  600: ['associacao esporte clube', 'benevides goncalves de carvalho', 'benjamim vieira', 'boa ventura', 'para', 'visconde de itauna'],
  500: ['dom emanoel', 'francisco silverio de faria', 'afonso prado', 'antonio xavier filho', 'da gloria', 'damiana da cunha', 'dona senhora', 'durvalino damas',
    'dorvalino damas', 'francisco da luz bastos', 'joao pedro rosa', 'joaquim da cunha', 'jose gomes de paula', 'luiz holanda', 'luiz schinoor', 'marcilio dias',
    'salgado filho', 'tapajos', 'washington carvalho', 'xavante', 'joao querubino', 'abdala', 'afiza sabag', 'alarcao', 'alfredo da costa ramos', 'antonio miguel',
    'assis gomide', 'dona luzia candida', 'dom bosco', 'gedeon', 'helio bercho pereira', 'jean jacques wirth', 'joao aires', 'joao buta', 'julio guerra',
    'manoel demostenes', 'maurity barbosa escobar', 'olimpio barbosa de melo', 'pina junior', 'sebastiao damasceno rosa', 'souza', 'trajano tavares',
    'vicente cassimiro', 'armando sales'],
};
const VARIAM = { goias: 'de R$ 1.000 a R$ 1.500 conforme a quadra', federal: 'de R$ 300 a R$ 800 conforme a quadra' };

const RUAS = Object.entries(VALORES).flatMap(([v, nomes]) => nomes.map((nome) => ({ nome, valor: Number(v) })))
  .sort((a, b) => b.nome.length - a.nome.length);   // o nome mais longo ganha

const ABREV = { eng: 'engenheiro', gal: 'general', gen: 'general', sen: 'senador', cel: 'coronel', dr: 'doutor', prof: 'professor', des: 'desembargador',
  visc: 'visconde', dna: 'dona', d: 'dona', cond: 'conde', r: 'rua', av: 'avenida', pca: 'praca', pc: 'praca', tv: 'travessa', trav: 'travessa' };
const TIPO = '(?:rua|avenida|praca|travessa|viela)';

const limpar = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
  .split(' ').map((p) => ABREV[p] || p).join(' ');

/**
 * Valor da rua escrita no endereço, ou null. Nome de uma palavra só ("Pará",
 * "Goiás") precisa vir depois de rua/avenida/praça, senão qualquer frase casa.
 */
function valorDaRua(endereco) {
  const t = limpar(endereco);
  if (!t) return null;
  for (const { nome, valor } of RUAS) {
    const curto = !nome.includes(' ');
    const re = new RegExp(curto ? `(?:^|\\s)${TIPO} ${nome}(?=\\s|$)|^${nome}(?= \\d|$)` : `(?:^|\\s)${nome}(?=\\s|$)`);
    if (re.test(t)) return { valor, varia: VARIAM[nome] || null };
  }
  return null;
}

module.exports = { valorDaRua, limpar };
