import type { ContextoCiclo, Usuario } from '../shared/types';

/** Pessoa confirmada pelo Ciclo de Programa (login único). */
export interface PessoaCiclo {
  email: string;
  nome: string;
  papel: 'admin' | 'escotista' | 'diretoria';
  alcateia: { id: number; nome: string };
  equipe: string[];
}

/** Interface interna do Ciclo de Programa (service binding, entrypoint CicloInterno). */
export interface CicloRpc {
  trocarCodigo(codigo: string): Promise<PessoaCiclo | null>;
  pessoa(email: string): Promise<PessoaCiclo | null>;
  contexto(email: string, pedido: { atividadeId?: number; data?: string }): Promise<ContextoCiclo>;
  vincular(email: string, pedido: { planoId: number; atividadeId?: number | null; nova?: Record<string, unknown> }): Promise<{ atividadeId: number }>;
  situacao(email: string, ids: number[]): Promise<{ id: number; titulo: string; data: string; turno: string; horario: string; status: string; excluida: boolean; plano_id: number | null }[]>;
  desvincular(email: string, atividadeId: number, planoId: number): Promise<boolean>;
}

export interface Env {
  DB: D1Database;
  BIBLIOTECA: R2Bucket;
  ASSETS: Fetcher;
  ADMIN_EMAIL: string;
  ACCESS_TEAM_DOMAIN: string;
  ACCESS_AUD: string;
  /** Ciclo de Programa: login único e atividades. Sem ele, vale o Cloudflare Access (modo antigo). */
  CICLO?: CicloRpc;
  CICLO_URL?: string;
  GEMINI_MODELS: string;
  GEMINI_API_KEY?: string;
  /** Só para testes automatizados: endereço alternativo da API do Gemini. */
  GEMINI_API_BASE?: string;
  /** Só em desenvolvimento local (.dev.vars): e-mail usado quando não há Cloudflare Access. */
  DEV_USER_EMAIL?: string;
}

export type AppEnv = { Bindings: Env; Variables: { usuario: Usuario } };
