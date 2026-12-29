const { pool } = require('../data/database');

/** Dados da área do cliente. Tabelas próprias: nada daqui aparece no Histórico da equipe, e nada de lá aparece aqui. */
const um = async (sql, v) => (await pool.query(sql, v)).rows[0] || null;
const todos = async (sql, v) => (await pool.query(sql, v)).rows;
const J = (x) => JSON.stringify(x == null ? null : x);

async function inicializar() {
  await pool.query(`CREATE TABLE IF NOT EXISTS clientes (
    id SERIAL PRIMARY KEY, whatsapp VARCHAR(11) NOT NULL UNIQUE, nome VARCHAR(80), avisado_em TIMESTAMPTZ, criado_em TIMESTAMPTZ DEFAULT NOW())`);
  await pool.query(`CREATE TABLE IF NOT EXISTS cliente_codigos (
    id SERIAL PRIMARY KEY, whatsapp VARCHAR(11) NOT NULL, codigo VARCHAR(64) NOT NULL, ip VARCHAR(64), erros INT DEFAULT 0, usado BOOLEAN DEFAULT FALSE, criado_em TIMESTAMPTZ DEFAULT NOW())`);
  // Quem já usou a consulta grátis. Guarda um código tirado do número, não o número: apagar os dados não dá outra grátis.
  await pool.query(`CREATE TABLE IF NOT EXISTS cliente_gratis (marca VARCHAR(64) PRIMARY KEY, criado_em TIMESTAMPTZ DEFAULT NOW())`);
  await pool.query(`CREATE TABLE IF NOT EXISTS cliente_pedidos (
    id SERIAL PRIMARY KEY, cliente_id INT, servico VARCHAR(20) NOT NULL, status VARCHAR(20) NOT NULL, titulo TEXT, detalhe TEXT, bairro TEXT,
    centavos INT NOT NULL DEFAULT 0, gratis BOOLEAN DEFAULT FALSE, avisar BOOLEAN DEFAULT FALSE, custo_usd NUMERIC DEFAULT 0,
    corpo JSONB, resultado JSONB, pdf BYTEA, criado_em TIMESTAMPTZ DEFAULT NOW(), pago_em TIMESTAMPTZ, entregue_em TIMESTAMPTZ)`);
  // Uma busca por vez para cada cliente, mesmo com dois toques juntos.
  await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS um_cliente_busca ON cliente_pedidos(cliente_id) WHERE status = 'procurando'`);
  await pool.query('CREATE INDEX IF NOT EXISTS idx_cliente_pedidos ON cliente_pedidos(cliente_id, criado_em DESC)');
}

// ── Entrada ──
const contarCodigos = (whatsapp, ip, minutos) => um(`SELECT COUNT(*) FILTER (WHERE whatsapp = $1)::int AS numero, COUNT(*) FILTER (WHERE ip = $2)::int AS ip
  FROM cliente_codigos WHERE criado_em > NOW() - ($3 || ' minutes')::INTERVAL`, [whatsapp, ip, String(minutos)]);
async function guardarCodigo(whatsapp, codigo, ip) {
  await pool.query(`DELETE FROM cliente_codigos WHERE criado_em < NOW() - INTERVAL '1 day'`);
  return um('INSERT INTO cliente_codigos (whatsapp, codigo, ip) VALUES ($1,$2,$3) RETURNING id', [whatsapp, codigo, ip]);
}
/** Só o último código vale. O erro é contado antes de responder, para duas tentativas juntas não contarem como uma. */
async function conferirCodigo(whatsapp, codigo, minutos, maxErros) {
  const c = await um(`UPDATE cliente_codigos SET erros = erros + 1 WHERE id = (SELECT id FROM cliente_codigos WHERE whatsapp = $1 ORDER BY id DESC LIMIT 1)
    AND NOT usado AND erros < $2 AND criado_em > NOW() - ($3 || ' minutes')::INTERVAL RETURNING id, codigo, erros`, [whatsapp, maxErros, String(minutos)]);
  if (!c) return 'vencido';
  if (c.codigo !== codigo) return c.erros >= maxErros ? 'vencido' : 'errado';
  return (await um('UPDATE cliente_codigos SET usado = TRUE WHERE id = $1 AND NOT usado RETURNING id', [c.id])) ? 'certo' : 'vencido';
}
const entrar = (whatsapp, nome) => um(`INSERT INTO clientes (whatsapp, nome, avisado_em) VALUES ($1,$2,NOW())
  ON CONFLICT (whatsapp) DO UPDATE SET nome = COALESCE(NULLIF($2, ''), clientes.nome), avisado_em = NOW() RETURNING id, whatsapp, nome`, [whatsapp, nome]);
const cliente = (id) => um('SELECT id, whatsapp, nome FROM clientes WHERE id = $1', [id]);

// ── A consulta grátis ──
const usouGratis = async (marca) => !!(await um('SELECT marca FROM cliente_gratis WHERE marca = $1', [marca]));
/** Verdadeiro para um só pedido, mesmo que dois cheguem juntos. */
const pegarGratis = async (marca) => !!(await um('INSERT INTO cliente_gratis (marca) VALUES ($1) ON CONFLICT DO NOTHING RETURNING marca', [marca]));

// ── Pedidos ──
const CAMPOS = `id, cliente_id, servico, status, titulo, detalhe, bairro, centavos, gratis, avisar, resultado, (pdf IS NOT NULL) AS tem_pdf, criado_em, pago_em, entregue_em, EXTRACT(EPOCH FROM NOW() - criado_em)::int AS idade`;
const semPagar = (clienteId) => um(`SELECT COUNT(*)::int AS n FROM cliente_pedidos WHERE cliente_id = $1 AND criado_em > NOW() - INTERVAL '1 day' AND NOT gratis AND pago_em IS NULL`, [clienteId]);
const gastoDoDia = async () => Number((await um(`SELECT COALESCE(SUM(custo_usd), 0)::float AS usd FROM cliente_pedidos WHERE criado_em > NOW() - INTERVAL '1 day'`)).usd);
/** Devolve null se o cliente já tem uma busca andando. A que ficou presa num reinício do servidor é encerrada antes. */
async function novoPedido(clienteId, p) {
  await pool.query(`UPDATE cliente_pedidos SET status = 'falhou' WHERE cliente_id = $1 AND status = 'procurando' AND criado_em < NOW() - INTERVAL '15 minutes'`, [clienteId]);
  return um(`INSERT INTO cliente_pedidos (cliente_id, servico, status, titulo, detalhe, bairro, centavos) VALUES ($1,$2,'procurando',$3,$4,$5,$6) ON CONFLICT DO NOTHING RETURNING id`,
    [clienteId, p.servico, p.titulo, p.detalhe || null, p.bairro, p.centavos]);
}
const fecharBusca = (id, x) => um(`UPDATE cliente_pedidos SET status = $2::text, resultado = $3, corpo = $4, custo_usd = $5, gratis = $6, entregue_em = CASE WHEN $2::text = 'entregue' THEN NOW() END
  WHERE id = $1 AND status = 'procurando' RETURNING id`, [id, x.status, J(x.resultado), J(x.corpo), x.usd || 0, !!x.gratis]);
const pedidosDe = (clienteId) => todos(`SELECT ${CAMPOS} FROM cliente_pedidos WHERE cliente_id = $1 ORDER BY id DESC LIMIT 60`, [clienteId]);
const pedidoDe = (clienteId, id) => um(`SELECT ${CAMPOS} FROM cliente_pedidos WHERE id = $2 AND cliente_id = $1`, [clienteId, id]);
const pdfDe = (clienteId, id) => um(`SELECT pdf FROM cliente_pedidos WHERE id = $2 AND cliente_id = $1 AND status = 'entregue' AND pdf IS NOT NULL`, [clienteId, id]);
const avisar = (clienteId, id) => um(`UPDATE cliente_pedidos SET avisar = TRUE WHERE id = $2 AND cliente_id = $1 AND status = 'sem_preco' RETURNING id`, [clienteId, id]);
/** Consulta de m² paga é entregue na hora. Estudo pago vai para a equipe conferir. Um segundo aviso do mesmo Pix não faz nada. */
const pagar = (id) => um(`UPDATE cliente_pedidos SET pago_em = NOW(), status = CASE WHEN servico = 'm2' THEN 'entregue' ELSE 'em_conferencia' END,
  entregue_em = CASE WHEN servico = 'm2' THEN NOW() END WHERE id = $1 AND status = 'aguardando_pix' RETURNING id, status`, [id]);

/** Apaga nome, número e o conteúdo dos pedidos. Fica só o serviço, o valor, o custo e a data, sem dono: para a contabilidade e para o limite de gasto do dia. */
async function apagarCliente(id) {
  const c = await cliente(id);
  if (!c) return false;
  await pool.query('UPDATE cliente_pedidos SET cliente_id = NULL, titulo = NULL, detalhe = NULL, bairro = NULL, corpo = NULL, resultado = NULL, pdf = NULL WHERE cliente_id = $1', [id]);
  await pool.query('DELETE FROM cliente_codigos WHERE whatsapp = $1', [c.whatsapp]);
  await pool.query('DELETE FROM clientes WHERE id = $1', [id]);
  return true;
}

// ── Lado da equipe ──
const DA_EQUIPE = `p.id, p.servico, p.status, p.titulo, p.detalhe, p.bairro, p.centavos, p.gratis, p.avisar, p.criado_em, p.pago_em, p.entregue_em, EXTRACT(EPOCH FROM NOW() - p.criado_em)::int AS idade, c.nome, c.whatsapp`;
const paraEquipe = () => todos(`SELECT ${DA_EQUIPE} FROM cliente_pedidos p JOIN clientes c ON c.id = p.cliente_id ORDER BY (p.status = 'em_conferencia') DESC, p.id DESC LIMIT 100`);
const umParaEquipe = (id) => um(`SELECT ${DA_EQUIPE}, p.corpo FROM cliente_pedidos p JOIN clientes c ON c.id = p.cliente_id WHERE p.id = $1`, [id]);
/** Depois de entregue, o estudo não muda mais. */
const guardarCorpo = (id, corpo) => um(`UPDATE cliente_pedidos SET corpo = $2 WHERE id = $1 AND status <> 'entregue' AND servico <> 'm2' RETURNING id`, [id, J(corpo)]);
const entregar = (id, resultado, pdf) => um(`UPDATE cliente_pedidos SET status = 'entregue', entregue_em = NOW(), resultado = $2, pdf = $3 WHERE id = $1 AND status = 'em_conferencia' RETURNING id`, [id, J(resultado), pdf]);

module.exports = { inicializar, contarCodigos, guardarCodigo, conferirCodigo, entrar, cliente, usouGratis, pegarGratis, semPagar, gastoDoDia, novoPedido, fecharBusca, pedidosDe, pedidoDe, pdfDe, avisar, pagar, apagarCliente, paraEquipe, umParaEquipe, guardarCorpo, entregar };
