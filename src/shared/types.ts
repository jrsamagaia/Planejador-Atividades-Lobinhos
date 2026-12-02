// Tipos compartilhados entre o Worker (API) e a interface (React).

export type Papel = 'admin' | 'chefe' | 'assistente';

export interface Usuario {
  id: number;
  email: string;
  nome: string;
  papel: Papel;
  secao_id: number;
  ativo: boolean;
  /** Diretoria de Métodos (vinda do Ciclo de Programa): só leitura. */
  somente_leitura: boolean;
  ultimo_acesso: string | null;
}

export interface Grupo {
  id: number;
  nome: string;
  numeral: string | null;
  logo_url: string | null;
  cor_primaria: string;
  cor_secundaria: string;
}

export interface Secao {
  id: number;
  grupo_id: number;
  nome: string;
  ramo: string;
}

export interface TipoAtividade {
  id: number;
  nome: string;
  descricao: string;
  modo: 'bloco' | 'periodos';
  dias: number;
  hora_inicio: string;
  hora_fim: string;
  ordem: number;
  ativo: boolean;
}

export interface TermoAjuste {
  usar: string;
  emVezDe: string;
}

export interface HorarioRapido {
  rotulo: string;
  inicio: string;
  fim: string;
}

export interface Configuracoes {
  velhosLobos: string[];
  termosAjuste: TermoAjuste[];
  horariosRapidos: HorarioRapido[];
}

export interface Sessao {
  usuario: Usuario;
  grupo: Grupo;
  secao: Secao;
  config: Configuracoes;
  tipos: TipoAtividade[];
  geminiConfigurado: boolean;
  logoutUrl: string | null;
  /** Endereço do Ciclo de Programa (login único e atividades ligadas). */
  cicloUrl: string | null;
}

/** Contexto devolvido pelo Ciclo de Programa para uma atividade ou data de reunião. */
export interface ContextoCiclo {
  alcateia: string;
  horarios: { tarde: string; manha: string };
  ciclo: { id: number; nome: string; fase: string; inicio: string; fim: string } | null;
  objetivosCiclo: string[];
  data: string;
  turno: 'tarde' | 'manha' | 'dia';
  horario: string;
  atividade: {
    id: number;
    titulo: string;
    tipo: string | null;
    local: string | null;
    categoria: string | null;
    origem: string | null;
    duracao: string | null;
    fora_da_sede: boolean;
    fora_do_municipio: boolean;
    pernoite: boolean;
    objetivos: string[];
    plano_id: number | null;
    status: string;
  } | null;
  reuniaoGrupo: { titulo: string; horario: string | null; turno: string | null; alcateiaResponsavel: boolean } | null;
  semReuniao: string | null;
  equipe: string[];
}

/** O que o plano guarda sobre o Ciclo de Programa (vai para o Gemini; nunca dados de crianças). */
export interface VinculoCiclo {
  atividadeId: number | null;
  data: string;
  turno: 'tarde' | 'manha' | 'dia';
  cicloNome: string;
  objetivosCiclo: string[];
  objetivosAtividade: string[];
  origem: string | null;
  tipo: string | null;
  categoria: string | null;
  foraDaSede: boolean;
  pernoite: boolean;
  reuniaoGrupo: string | null;
  alcateiaResponsavel: boolean;
}

export interface CategoriaBiblioteca {
  id: number;
  nome: string;
  ordem: number;
}

export interface ItemBiblioteca {
  id: number;
  categoria_id: number;
  titulo: string;
  descricao: string;
  disponivel: boolean; // arquivo já está no R2
  url_origem: string | null;
  nome_arquivo: string | null;
  tamanho: number | null;
  tipo_mime: string | null;
  criado_em: string;
}

export interface Periodo {
  chave: string;
  rotulo: string;
  ativo: boolean;
  inicio: string;
  fim: string;
}

export interface AtividadeEspecial {
  descricao: string;
  responsavel: string;
  inicio: string;
  duracao: number;
}

/** O que o chefe preenche no formulário. Guardado junto do plano para poder refazer ou duplicar. */
export interface ParametrosPlano {
  titulo: string;
  tema: string;
  tipoId: number;
  dataInicio: string;
  dataFim: string;
  horaInicio: string;
  horaFim: string;
  periodosPorDia: Periodo[][];
  caminho: string;
  eixo: string;
  bloco: string;
  velhoLoboPrincipal: string;
  equipe: string[];
  bibliotecaIds: number[];
  atividadeEspecial: AtividadeEspecial | null;
  observacoes: string;
  /** Texto extraído no navegador de um documento do Word ou .txt anexado. */
  documento: { nome: string; texto: string } | null;
  /** Ligação com a atividade do Ciclo de Programa (quando o plano nasce de lá). */
  ciclo?: VinculoCiclo | null;
}

export interface Atividade {
  dia?: string;
  periodo?: string;
  horaInicio: string;
  duracao: string;
  tipo: string;
  nome: string;
  responsavel: string;
  material: string;
  areaDesenvolvimento: string;
  descricao: string;
  fundoDeCena: string;
  planoB?: string;
}

export interface ConteudoPlano {
  cicloPrograma: string;
  diferenciacaoEtaria: string;
  recursosMateriais: string;
  recursosHumanos: string;
  atividades: Atividade[];
}

export interface PlanoResumo {
  id: number;
  titulo: string;
  tipo_id: number | null;
  tipo_nome: string | null;
  data_inicio: string;
  data_fim: string;
  autor_nome: string;
  autor_id: number;
  atualizado_em: string;
  /** Atividade do Ciclo de Programa ligada a este plano. */
  ciclo_atividade_id: number | null;
}

export interface Plano extends PlanoResumo {
  parametros: ParametrosPlano;
  conteudo: ConteudoPlano;
}

/** Eventos enviados pelo /api/planos/gerar (uma linha JSON por evento). */
export type EventoGeracao =
  | { tipo: 'etapa'; mensagem: string }
  | { tipo: 'progresso'; caracteres: number }
  | { tipo: 'concluido'; plano: Plano }
  | { tipo: 'erro'; mensagem: string };
