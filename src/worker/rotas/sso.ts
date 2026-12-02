// Entrada única pelo Ciclo de Programa (rotas públicas, antes da checagem de login).
import { Hono } from 'hono';
import { getCookie } from 'hono/cookie';
import type { AppEnv } from '../env';
import { COOKIE_SESSAO, COOKIE_SSO, cookie, criarSessao, encerrarSessao, loginPeloCiclo, sincronizarPessoa, tokenAleatorio } from '../sessao';

export const rotasSso = new Hono<AppEnv>();

/** Só caminhos internos do próprio Planejador (evita redirecionar para outro site). */
function voltaSegura(v: string | undefined): string {
  return v && /^\/(?![/\\])[^\s]{0,400}$/.test(v) && !v.startsWith('/api/') ? v : '/';
}
const b64 = (s: string) => btoa(unescape(encodeURIComponent(s))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const deB64 = (s: string) => decodeURIComponent(escape(atob(s.replace(/-/g, '+').replace(/_/g, '/'))));

function paginaErro(mensagem: string, tentar: string, status = 400) {
  const html = `<!doctype html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Planejador</title>
<body style="font:16px system-ui;padding:24px;max-width:520px;margin:auto"><h1 style="font-size:20px">Não foi possível entrar</h1><p>${mensagem}</p><p><a href="${tentar}">Tentar de novo</a></p></body></html>`;
  return new Response(html, { status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
}

// 1) Planejador → Ciclo: guarda o "estado" num cookie e pede ao Ciclo para confirmar a pessoa.
rotasSso.get('/entrar', (c) => {
  if (!loginPeloCiclo(c.env)) return c.redirect('/', 302);
  const volta = voltaSegura(c.req.query('volta'));
  const estado = tokenAleatorio(24);
  const origem = new URL(c.req.url).origin;
  const destino = new URL('/api/sso/autorizar', c.env.CICLO_URL);
  destino.searchParams.set('retorno', `${origem}/api/sso/retorno`);
  destino.searchParams.set('estado', estado);
  c.header('Set-Cookie', cookie(COOKIE_SSO, `${estado}.${b64(volta)}`, 600));
  c.header('Cache-Control', 'no-store');
  return c.redirect(destino.toString(), 302);
});

// 2) Ciclo → Planejador: confere o estado, troca o código pela pessoa (service binding) e cria a sessão.
rotasSso.get('/retorno', async (c) => {
  if (!loginPeloCiclo(c.env)) return c.redirect('/', 302);
  const [estado, voltaB64] = (getCookie(c, COOKIE_SSO) || '').split('.');
  const codigo = c.req.query('codigo') || '';
  if (!estado || estado !== c.req.query('estado') || !codigo) return paginaErro('O pedido de entrada expirou ou não começou neste navegador.', '/api/sso/entrar');
  let volta = '/';
  try {
    volta = voltaSegura(deB64(voltaB64 || ''));
  } catch {
    /* volta para o início */
  }
  const pessoa = await c.env.CICLO!.trocarCodigo(codigo);
  if (!pessoa) return paginaErro('O código de entrada expirou ou já foi usado.', '/api/sso/entrar');
  const u = await sincronizarPessoa(c.env, pessoa);
  const sessao = await criarSessao(c.env, u.id);
  c.header('Set-Cookie', sessao, { append: true });
  c.header('Set-Cookie', cookie(COOKIE_SSO, '', 0), { append: true });
  c.header('Cache-Control', 'no-store');
  c.header('Referrer-Policy', 'no-referrer');
  return c.redirect(volta, 302);
});

// Sair do Planejador (a sessão do Ciclo continua; para sair de tudo, saia também lá).
rotasSso.post('/sair', async (c) => {
  if (c.req.header('X-Requested-With') !== 'planejador') return c.json({ erro: 'Requisição recusada.' }, 403);
  await encerrarSessao(c);
  c.header('Set-Cookie', cookie(COOKIE_SESSAO, '', 0));
  return c.json({ ok: true, ciclo: c.env.CICLO_URL || null });
});
