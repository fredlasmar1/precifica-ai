/**
 * Dados da Bens que saem nos PDFs e nas mensagens. Um lugar só: telefone,
 * endereço ou CRECI mudam aqui e valem para todos os documentos.
 */
const TELEFONE = '(62) 99973-9596';
const SITE = 'www.benscorporativos.com.br';

module.exports = {
  CORRETOR: 'Frederico Ivan Lasmar Alves',
  CRECI_F: 'CRECI-F 41.009',
  CRECI_J: 'CRECI-J 43.934',
  RAZAO: 'Bens Imóveis Corporativos',
  ENDERECO: 'Av. Mato Grosso, Ville Center Mall, sala 18 · Anápolis-GO',
  TELEFONE,
  SITE,
  CONTATO: `${TELEFONE} · ${SITE} · @benscorporativos`,
};
