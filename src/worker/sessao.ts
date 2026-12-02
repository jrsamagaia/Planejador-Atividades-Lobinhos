// Sessão do Planejador com login único pelo Ciclo de Programa.
// O Ciclo confirma quem é a pessoa (código de uso único trocado pela service binding) e o Planejador
// cria a própria sessão: cookie __Host- (HttpOnly, Secure, SameSite=Lax), só o hash fica no banco.
// A cada 10 minutos de uso, a pessoa é conferida de novo no Ciclo (desativada lá = sai daqui).
import type { Context } from 'hono';
import { getCookie } from 'hono/cookie';
import type { Papel, Usuario } from '../shared/types';
import { buscarUsuarioPorEmail } from './dados';
import type { AppEnv, Env, PessoaCiclo } from './env';

export const COOKIE_SESSAO = '__Host-planejador';
export const COOKIE_SSO = '__Host-planejador-sso';
const DIAS_SESSAO = 30;
const MINUTOS_REVALIDAR = 10;

export const agoraIso = () => new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
const daquiMinutos = (m: number) => new Date(Date.now() + m * 60000).toISOString().replace(/\.\d{3}Z$/, 'Z');

export async function sha256(t: string): Promise<string> {
  const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t));
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
}
export function tokenAleatorio(bytes = 32): string {
  const a = crypto.getRandomValues(new Uint8Array(bytes));
  return btoa(String.fromCharCode(...a)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export const cookie = (nome: string, valor: string, maxAge: number) => `${nome}=${valor}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;

export const loginPeloCiclo = (env: Env) => Boolean(env.CICLO && env.CICLO_URL);

/** Papel no Planejador a partir do papel no Ciclo: o cadastro de pessoas é o do Ciclo. */
function papelDe(p: PessoaCiclo): { papel: Papel; somenteLeitura: number } {
  if (p.papel === 'admin') return { papel: 'admin', somenteLeitura: 0 };
  if (p.papel === 'diretoria') return { papel: 'assistente', somenteLeitura: 1 };
  return { papel: 'chefe', somenteLeitura: 0 };
}

/** Cria ou atualiza a pessoa no Planejador com os dados vindos do Ciclo. */
export async function sincronizarPessoa(env: Env, p: PessoaCiclo): Promise<Usuario> {
  const { papel, somenteLeitura } = papelDe(p);
  const email = p.email.toLowerCase();
  const existe = await buscarUsuarioPorEmail(env, email);
  if (existe) {
    await env.DB.prepare('UPDATE usuarios SET nome = ?, papel = ?, somente_leitura = ?, ativo = 1 WHERE id = ?').bind(p.nome, papel, somenteLeitura, existe.id).run();
  } else {
    const secao = await env.DB.prepare('SELECT id FROM secoes ORDER BY id LIMIT 1').first<{ id: number }>();
    await env.DB.prepare('INSERT INTO usuarios (email, nome, papel, secao_id, somente_leitura) VALUES (?, ?, ?, ?, ?)').bind(email, p.nome, papel, secao!.id, somenteLeitura).run();
  }
  return (await buscarUsuarioPorEmail(env, email))!;
}

export async function criarSessao(env: Env, usuarioId: number): Promise<string> {
  const token = tokenAleatorio();
  await env.DB.batch([
    env.DB.prepare('INSERT INTO sessoes (usuario_id, token_hash, expira_em, verificado_em) VALUES (?, ?, ?, ?)').bind(usuarioId, await sha256(token), daquiMinutos(DIAS_SESSAO * 1440), agoraIso()),
    env.DB.prepare('DELETE FROM sessoes WHERE expira_em < ?').bind(agoraIso()),
  ]);
  return cookie(COOKIE_SESSAO, token, DIAS_SESSAO * 86400);
}

export async function encerrarSessao(c: Context<AppEnv>): Promise<void> {
  const token = getCookie(c, COOKIE_SESSAO);
  if (token) await c.env.DB.prepare('DELETE FROM sessoes WHERE token_hash = ?').bind(await sha256(token)).run();
}

/** Pessoa da sessão (ou null). Confere de novo no Ciclo a cada 10 minutos. */
export async function usuarioDaSessao(c: Context<AppEnv>): Promise<Usuario | null> {
  const token = getCookie(c, COOKIE_SESSAO);
  if (!token || token.length > 100) return null;
  const s = await c.env.DB.prepare(
    'SELECT s.id, s.verificado_em, u.email FROM sessoes s JOIN usuarios u ON u.id = s.usuario_id WHERE s.token_hash = ? AND s.expira_em > ?',
  )
    .bind(await sha256(token), agoraIso())
    .first<{ id: number; verificado_em: string; email: string }>();
  if (!s) return null;
  if (Date.parse(s.verificado_em) < Date.now() - MINUTOS_REVALIDAR * 60000) {
    let pessoa: PessoaCiclo | null = null;
    try {
      pessoa = await c.env.CICLO!.pessoa(s.email);
    } catch (e) {
      console.error('Falha ao conferir a pessoa no Ciclo de Programa', e);
      return buscarUsuarioPorEmail(c.env, s.email); // Ciclo fora do ar: mantém a sessão válida
    }
    if (!pessoa) {
      await c.env.DB.prepare('DELETE FROM sessoes WHERE id = ?').bind(s.id).run();
      return null;
    }
    const u = await sincronizarPessoa(c.env, pessoa);
    await c.env.DB.prepare('UPDATE sessoes SET verificado_em = ? WHERE id = ?').bind(agoraIso(), s.id).run();
    return u;
  }
  return buscarUsuarioPorEmail(c.env, s.email);
}
