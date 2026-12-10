const crypto = require('crypto');
const path = require('path');

/**
 * LOGIN DO APP — uma senha, um cookie assinado.
 *
 * Até dez/2026 a interface e quase todas as rotas /api respondiam para qualquer
 * pessoa com o link: dava para gerar laudo gastando as chaves pagas e para ler
 * ou apagar o histórico. Este módulo fecha a porta sem banco novo nem
 * dependência nova:
 *
 *  - APP_SENHA (variável na Railway) é a senha de acesso.
 *  - Quem acerta recebe um cookie HttpOnly assinado (HMAC), válido por 30 dias
 *    e renovado sozinho enquanto o app é usado. Trocar a senha derruba todas
 *    as sessões.
 *  - Quem chama por API continua entrando com o cabeçalho X-API-Key (a mesma
 *    API_KEY do /api/estimate), em qualquer rota /api.
 *  - Sem APP_SENHA definida o app fica BLOQUEADO, não aberto: esquecer a
 *    variável não pode reabrir a porta.
 *
 * Ficam de fora do login: /health (Railway), os webhooks do WhatsApp e do
 * Telegram (quem chama é a plataforma, não uma pessoa) e os arquivos que o
 * iPhone busca sem cookie para instalar o app (manifesto e ícones).
 */

const COOKIE = 'pa_sessao';
const DIAS_SESSAO = 30;
const RENOVAR_ABAIXO_DE_DIAS = 15;
const MS_DIA = 24 * 60 * 60 * 1000;

const PUBLICOS = new Set([
  '/health', '/login', '/api/login', '/api/logout',
  '/webhook', '/telegram',
  '/manifest.webmanifest', '/favicon.png', '/bens-logo.png', '/bens-logo-white.png',
  '/apple-touch-icon.png', '/apple-touch-icon-precomposed.png',
]);
const PUBLICOS_PREFIXO = ['/icons/'];

function senhaDoApp() { return String(process.env.APP_SENHA || ''); }

function sha(v) { return crypto.createHash('sha256').update(String(v)).digest(); }

/** Comparação em tempo constante (os dois lados viram hash de tamanho fixo). */
function iguais(a, b) { return crypto.timingSafeEqual(sha(a), sha(b)); }

function segredo() {
  return sha('precifica-sessao|' + (process.env.SESSION_SECRET || senhaDoApp()));
}

function assinar(corpo) {
  return crypto.createHmac('sha256', segredo()).update(corpo).digest('base64url');
}

function emitirToken() {
  const corpo = `v1.${Date.now() + DIAS_SESSAO * MS_DIA}`;
  return `${corpo}.${assinar(corpo)}`;
}

/** @returns {{ok: boolean, expira?: number}} */
function lerToken(token) {
  const partes = String(token || '').split('.');
  if (partes.length !== 3 || partes[0] !== 'v1') return { ok: false };
  const corpo = `${partes[0]}.${partes[1]}`;
  if (!iguais(partes[2], assinar(corpo))) return { ok: false };
  const expira = Number(partes[1]);
  if (!Number.isFinite(expira) || expira < Date.now()) return { ok: false };
  return { ok: true, expira };
}

function lerCookie(req, nome) {
  const bruto = req.headers.cookie;
  if (!bruto) return '';
  for (const par of bruto.split(';')) {
    const i = par.indexOf('=');
    if (i > 0 && par.slice(0, i).trim() === nome) return par.slice(i + 1).trim();
  }
  return '';
}

function ehHttps(req) {
  return req.secure || String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
}

function gravarCookie(req, res, token) {
  const partes = [
    `${COOKIE}=${token}`, 'Path=/', 'HttpOnly', 'SameSite=Lax',
    `Max-Age=${token ? DIAS_SESSAO * 24 * 60 * 60 : 0}`,
  ];
  if (ehHttps(req)) partes.push('Secure');
  res.append('Set-Cookie', partes.join('; '));
}

function sessaoValida(req) {
  if (!senhaDoApp()) return { ok: false };
  return lerToken(lerCookie(req, COOKIE));
}

function chaveApiValida(req) {
  const esperada = process.env.API_KEY;
  const dada = req.get('X-API-Key');
  return !!(esperada && dada && iguais(dada, esperada));
}

// ─── Freio de tentativas: 8 erros em 15 min por IP ───────────────────────────
const JANELA_MS = 15 * 60 * 1000;
const MAX_ERROS = 8;
const tentativas = new Map();   // ip -> { erros, ate }

function estadoDoIp(ip) {
  const agora = Date.now();
  let t = tentativas.get(ip);
  if (!t || t.ate < agora) { t = { erros: 0, ate: agora + JANELA_MS }; tentativas.set(ip, t); }
  if (tentativas.size > 2000) {
    for (const [k, v] of tentativas) if (v.ate < agora) tentativas.delete(k);
  }
  return t;
}

const MSG_SEM_SENHA = 'Acesso bloqueado: defina a variável APP_SENHA na Railway para liberar o app.';

function paginaSemSenha(res) {
  res.status(503).type('html').send(
    '<!doctype html><html lang="pt-BR"><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<title>Precifica Aí — acesso bloqueado</title>' +
    '<body style="font-family:-apple-system,system-ui,sans-serif;max-width:420px;margin:18vh auto;padding:0 24px;color:#0e1729">' +
    '<h1 style="font-size:20px">Acesso bloqueado</h1>' +
    '<p style="color:#5a6a86;line-height:1.5">Este app só abre com senha, e a senha ainda não foi configurada. ' +
    'Na Railway, abra o serviço <b>precifica-ai</b> → <b>Variables</b> e crie <b>APP_SENHA</b>.</p></body></html>'
  );
}

/** O muro: tudo que não é público exige sessão ou chave de API. */
function muro(req, res, next) {
  const p = req.path;
  if (PUBLICOS.has(p) || PUBLICOS_PREFIXO.some((x) => p.startsWith(x))) return next();
  if (chaveApiValida(req)) return next();

  const ehApi = p.startsWith('/api/');
  if (!senhaDoApp()) {
    return ehApi ? res.status(503).json({ error: MSG_SEM_SENHA }) : paginaSemSenha(res);
  }

  const s = sessaoValida(req);
  if (s.ok) {
    // Sessão deslizante: quem usa o app não é deslogado no meio do mês.
    if (!ehApi && s.expira - Date.now() < RENOVAR_ABAIXO_DE_DIAS * MS_DIA) gravarCookie(req, res, emitirToken());
    return next();
  }
  if (ehApi) return res.status(401).json({ error: 'Sessão expirada. Faça login de novo.', login: true });
  if (req.method === 'GET' || req.method === 'HEAD') return res.redirect(302, '/login');
  return res.status(401).json({ error: 'Faça login para continuar.', login: true });
}

/** Registra /login, /api/login, /api/logout e o muro. Chamar logo após o express.json(). */
function instalar(app) {
  app.get('/login', (req, res) => {
    if (!senhaDoApp()) return paginaSemSenha(res);
    if (sessaoValida(req).ok) return res.redirect(302, '/');
    res.set('Cache-Control', 'no-store');
    res.sendFile(path.join(__dirname, '../public/login.html'));
  });

  app.post('/api/login', (req, res) => {
    if (!senhaDoApp()) return res.status(503).json({ error: MSG_SEM_SENHA });
    const t = estadoDoIp(req.ip || 'sem-ip');
    if (t.erros >= MAX_ERROS) {
      const min = Math.max(1, Math.ceil((t.ate - Date.now()) / 60000));
      return res.status(429).json({ error: `Muitas tentativas. Tente de novo em ${min} min.` });
    }
    const senha = String((req.body && req.body.senha) || '');
    if (!senha || !iguais(senha, senhaDoApp())) {
      t.erros++;
      console.warn(`[Login] senha incorreta (${t.erros}/${MAX_ERROS}) — ip ${req.ip}`);
      return res.status(401).json({ error: 'Senha incorreta.' });
    }
    tentativas.delete(req.ip || 'sem-ip');
    gravarCookie(req, res, emitirToken());
    res.json({ ok: true });
  });

  app.post('/api/logout', (req, res) => {
    gravarCookie(req, res, '');
    res.json({ ok: true });
  });

  app.use(muro);

  if (!senhaDoApp()) console.warn(`[Login] ⚠️ ${MSG_SEM_SENHA}`);
}

module.exports = { instalar, muro, sessaoValida, chaveApiValida };
