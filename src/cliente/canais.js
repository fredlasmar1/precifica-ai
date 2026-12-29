/**
 * O que a área do cliente usa de fora: o Pix e o envio do código por WhatsApp.
 * Hoje os dois são SIMULADOS: nenhum dinheiro entra e nenhuma mensagem sai.
 *
 * Enquanto um deles for simulado, a área não abre ao público (rotas.aberta): só a equipe
 * entra, com a senha, para testar. Senão qualquer pessoa levaria estudo sem pagar.
 *
 * Para valer, cada um precisa da conta do Fred e de um objeto com o mesmo formato:
 *   pix.criar(pedido)       → { copiaECola, qr } e uma rota de aviso do provedor que chama confirmarPagamento
 *   mensagem.codigo(n, c)   → envia o código; mensagem.pronto(n, titulo) avisa que o estudo saiu
 */
const pix = {
  simulado: true,
  async criar(p) { return { simulado: true, centavos: p.centavos, copiaECola: `PIX SIMULADO, pedido ${p.id}. Não é um código de verdade.` }; },
};
const mensagem = { simulado: true, async codigo() {}, async pronto() {} };

module.exports = { pix, mensagem };
