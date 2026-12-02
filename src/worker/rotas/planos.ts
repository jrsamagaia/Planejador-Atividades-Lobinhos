import { Hono } from 'hono';
import { CAMINHOS, EIXOS_E_BLOCOS, PERIODOS_PADRAO } from '../../shared/progressao';
import type { ConteudoPlano, EventoGeracao, ParametrosPlano, Periodo, TipoAtividade, Usuario, VinculoCiclo } from '../../shared/types';
import { buscarPlano, carregarConfig, carregarTipos, listarPlanos, podeEditarPlano } from '../dados';
import type { AppEnv, Env } from '../env';
import { enviarArquivo, ErroGemini, gerarJson, type ArquivoGemini } from '../gemini';
import { aplicarTermos, ESQUEMA_RESPOSTA, INSTRUCOES_SISTEMA, montarPrompt, normalizarHorarios } from '../prompt';
import { loginPeloCiclo } from '../sessao';
import { data, erro, hora, idDaRota, texto } from '../util';

export const rotasPlanos = new Hono<AppEnv>();

// ---------- Ciclo de Programa ----------
// O Ciclo é dono de data, horário e título da atividade; o Planejador é dono do roteiro.

export const rotasCiclo = new Hono<AppEnv>();

/** Contexto da atividade (ou da data de reunião) no Ciclo, para preencher o formulário. */
rotasCiclo.get('/contexto', async (c) => {
  if (!loginPeloCiclo(c.env)) erro('O Planejador ainda não está ligado ao Ciclo de Programa.', 404);
  const atividadeId = Number(c.req.query('atividade')) || undefined;
  const dataQ = c.req.query('data');
  if (!atividadeId && !(dataQ && /^\d{4}-\d{2}-\d{2}$/.test(dataQ))) erro('Informe a atividade ou a data.');
  try {
    return c.json(await c.env.CICLO!.contexto(c.get('usuario').email, atividadeId ? { atividadeId } : { data: dataQ }));
  } catch (e) {
    return erro((e as Error).message || 'Não foi possível consultar o Ciclo de Programa.', 404);
  }
});

const somar = (iso: string, dias: number) => {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + dias);
  return d.toISOString().slice(0, 10);
};
const diasEntre = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);

type LinhaVinculo = { id: number; ciclo_atividade_id: number; titulo: string; data_inicio: string; data_fim: string };
/** Traz do Ciclo o título e a data atuais das atividades ligadas e atualiza os planos que mudaram. */
async function sincronizarComCiclo(env: Env, u: Usuario, linhas: LinhaVinculo[]) {
  const situacao = new Map<number, Awaited<ReturnType<NonNullable<Env['CICLO']>['situacao']>>[number]>();
  if (!loginPeloCiclo(env) || !linhas.length) return situacao;
  try {
    for (const s of await env.CICLO!.situacao(u.email, [...new Set(linhas.map((l) => l.ciclo_atividade_id))])) situacao.set(s.id, s);
  } catch (e) {
    console.error('Falha ao consultar o Ciclo de Programa', e);
    return situacao;
  }
  const cmds = [];
  for (const l of linhas) {
    const s = situacao.get(l.ciclo_atividade_id);
    if (!s || s.excluida) continue;
    if (s.titulo !== l.titulo || s.data !== l.data_inicio) {
      const fim = somar(l.data_fim, diasEntre(l.data_inicio, s.data));
      cmds.push(env.DB.prepare("UPDATE planos SET titulo = ?, data_inicio = ?, data_fim = ?, atualizado_em = datetime('now') WHERE id = ?").bind(s.titulo, s.data, fim, l.id));
    }
  }
  if (cmds.length) await env.DB.batch(cmds);
  return situacao;
}

async function vincularAoCiclo(env: Env, u: Usuario, planoId: number, p: ParametrosPlano): Promise<number | null> {
  if (!loginPeloCiclo(env) || !p.ciclo) return null;
  const v = p.ciclo;
  const r = await env.CICLO!.vincular(u.email, {
    planoId,
    atividadeId: v.atividadeId,
    nova: v.atividadeId ? undefined : { data: p.dataInicio, turno: v.turno, titulo: p.titulo, categoria: v.categoria, fora_da_sede: v.foraDaSede, pernoite: v.pernoite },
  });
  await env.DB.prepare('UPDATE planos SET ciclo_atividade_id = ? WHERE id = ?').bind(r.atividadeId, planoId).run();
  return r.atividadeId;
}

const MAX_ANEXOS_BIBLIOTECA = 5;
const TIPOS_ANEXO = ['application/pdf', 'text/plain', 'image/png', 'image/jpeg', 'image/webp'];

rotasPlanos.get('/', async (c) => {
  const u = c.get('usuario');
  const { results } = await c.env.DB.prepare('SELECT id, ciclo_atividade_id, titulo, data_inicio, data_fim FROM planos WHERE secao_id = ? AND ciclo_atividade_id IS NOT NULL')
    .bind(u.secao_id)
    .all<LinhaVinculo>();
  await sincronizarComCiclo(c.env, u, results);
  return c.json(await listarPlanos(c.env, u.secao_id));
});

/** Situação da atividade ligada no Ciclo (e sincroniza título e data). */
rotasPlanos.get('/:id/ciclo', async (c) => {
  const u = c.get('usuario');
  const plano = await buscarPlano(c.env, u.secao_id, idDaRota(c));
  if (!plano) erro('Plano não encontrado.', 404);
  if (!plano.ciclo_atividade_id) return c.json({ ligado: false, cicloUrl: c.env.CICLO_URL || null });
  const s = (await sincronizarComCiclo(c.env, u, [{ id: plano.id, ciclo_atividade_id: plano.ciclo_atividade_id, titulo: plano.titulo, data_inicio: plano.data_inicio, data_fim: plano.data_fim }])).get(plano.ciclo_atividade_id);
  if (!s) return c.json({ ligado: true, disponivel: false, atividadeId: plano.ciclo_atividade_id });
  const turnoPlano = plano.parametros.ciclo?.turno;
  return c.json({
    ligado: true,
    disponivel: true,
    atividadeId: s.id,
    excluida: s.excluida,
    status: s.status,
    horario: s.horario,
    // O roteiro foi gerado para outro dia ou outro turno: os horários minuto a minuto precisam ser refeitos.
    horarioMudou: !s.excluida && ((turnoPlano && turnoPlano !== s.turno) || (plano.parametros.dataInicio !== s.data)),
    outroPlano: s.plano_id !== plano.id,
  });
});

/** Liga de novo ao Ciclo (quando a ligação falhou na geração). */
rotasPlanos.post('/:id/vincular', async (c) => {
  const u = c.get('usuario');
  const plano = await buscarPlano(c.env, u.secao_id, idDaRota(c));
  if (!plano) erro('Plano não encontrado.', 404);
  if (!plano.parametros.ciclo) erro('Este plano não veio do Ciclo de Programa.');
  try {
    return c.json({ atividadeId: await vincularAoCiclo(c.env, u, plano.id, plano.parametros) });
  } catch (e) {
    return erro((e as Error).message || 'Não foi possível ligar ao Ciclo de Programa.', 409);
  }
});

rotasPlanos.get('/:id', async (c) => {
  const plano = await buscarPlano(c.env, c.get('usuario').secao_id, idDaRota(c));
  return plano ? c.json(plano) : erro('Plano não encontrado.', 404);
});

rotasPlanos.put('/:id', async (c) => {
  const u = c.get('usuario');
  const plano = await buscarPlano(c.env, u.secao_id, idDaRota(c));
  if (!plano) erro('Plano não encontrado.', 404);
  if (!podeEditarPlano(u, plano)) erro('Assistentes só podem editar os próprios planos.', 403);
  const body = await c.req.json<{ titulo?: string; conteudo?: ConteudoPlano }>();
  // Plano ligado ao Ciclo: o título é o da atividade no Ciclo (edite lá).
  const titulo = plano.ciclo_atividade_id ? plano.titulo : texto(body.titulo, 200) || plano.titulo;
  const conteudo = body.conteudo ? validarConteudo(body.conteudo) : plano.conteudo;
  await c.env.DB.prepare("UPDATE planos SET titulo = ?, conteudo = ?, atualizado_em = datetime('now') WHERE id = ?")
    .bind(titulo, JSON.stringify(conteudo), plano.id)
    .run();
  return c.json(await buscarPlano(c.env, u.secao_id, plano.id));
});

rotasPlanos.delete('/:id', async (c) => {
  const u = c.get('usuario');
  const plano = await buscarPlano(c.env, u.secao_id, idDaRota(c));
  if (!plano) erro('Plano não encontrado.', 404);
  if (!podeEditarPlano(u, plano)) erro('Assistentes só podem excluir os próprios planos.', 403);
  await c.env.DB.prepare('DELETE FROM planos WHERE id = ?').bind(plano.id).run();
  if (plano.ciclo_atividade_id && loginPeloCiclo(c.env)) {
    try {
      await c.env.CICLO!.desvincular(u.email, plano.ciclo_atividade_id, plano.id);
    } catch (e) {
      console.error('Falha ao desligar o plano no Ciclo de Programa', e);
    }
  }
  return c.json({ ok: true });
});

rotasPlanos.post('/:id/duplicar', async (c) => {
  const u = c.get('usuario');
  const plano = await buscarPlano(c.env, u.secao_id, idDaRota(c));
  if (!plano) erro('Plano não encontrado.', 404);
  const novo = await c.env.DB.prepare(
    'INSERT INTO planos (secao_id, autor_id, tipo_id, titulo, data_inicio, data_fim, parametros, conteudo) VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id',
  )
    .bind(u.secao_id, u.id, plano.tipo_id, `${plano.titulo} (cópia)`, plano.data_inicio, plano.data_fim, JSON.stringify({ ...plano.parametros, ciclo: null }), JSON.stringify(plano.conteudo))
    .first<{ id: number }>();
  return c.json(await buscarPlano(c.env, u.secao_id, novo!.id));
});

/**
 * Gera um plano com o Gemini. Recebe multipart (campo `parametros` em JSON + `arquivo` opcional) e responde
 * com uma linha JSON por evento (etapas, progresso e o plano salvo), para a tela acompanhar em tempo real.
 */
rotasPlanos.post('/gerar', async (c) => {
  const u = c.get('usuario');
  const form = await c.req.formData();
  const [tipos, config] = await Promise.all([carregarTipos(c.env, u.secao_id), carregarConfig(c.env, u.secao_id)]);
  const parametros = validarParametros(JSON.parse(String(form.get('parametros') || '{}')), tipos);
  const tipo = tipos.find((t) => t.id === parametros.tipoId)!;
  const arquivo = form.get('arquivo');
  if (arquivo instanceof File && arquivo.size > 0) {
    if (!TIPOS_ANEXO.includes(arquivo.type)) erro('Anexe um PDF, imagem ou texto. Arquivos do Word são lidos direto no navegador.');
    if (arquivo.size > 50 * 1024 * 1024) erro('O anexo passa de 50 MB.', 413);
  }

  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const escritor = writable.getWriter();
  const enc = new TextEncoder();
  const enviar = (e: EventoGeracao) => escritor.write(enc.encode(JSON.stringify(e) + '\n')).catch(() => {});

  const tarefa = (async () => {
    try {
      if (!c.env.GEMINI_API_KEY) throw new ErroGemini('A chave do Gemini ainda não foi configurada. Peça ao administrador.');

      const anexos: ArquivoGemini[] = [];
      const nomesDocs: string[] = [];

      const ids = parametros.bibliotecaIds.slice(0, MAX_ANEXOS_BIBLIOTECA);
      if (ids.length) {
        await enviar({ tipo: 'etapa', mensagem: 'Preparando os materiais da biblioteca…' });
        for (const id of ids) {
          const item = await prepararItemBiblioteca(c.env, u.secao_id, id);
          if (item) {
            anexos.push(item.arquivo);
            nomesDocs.push(item.titulo);
          }
        }
      }
      if (arquivo instanceof File && arquivo.size > 0) {
        await enviar({ tipo: 'etapa', mensagem: `Lendo o anexo "${arquivo.name}"…` });
        anexos.push(await enviarArquivo(c.env, await arquivo.arrayBuffer(), arquivo.size, arquivo.type, arquivo.name));
        nomesDocs.push(`${arquivo.name} (anexado pelo chefe)`);
      }

      const { results: outros } = await c.env.DB.prepare(
        `SELECT i.titulo FROM biblioteca_itens i JOIN biblioteca_categorias k ON k.id = i.categoria_id
         WHERE k.secao_id = ? AND i.r2_key IS NOT NULL ORDER BY k.ordem, i.titulo LIMIT 80`,
      )
        .bind(u.secao_id)
        .all<{ titulo: string }>();
      const outrosTitulos = outros.map((o) => o.titulo).filter((t) => !nomesDocs.includes(t));

      await enviar({ tipo: 'etapa', mensagem: 'Escrevendo o plano com o Gemini…' });
      let ultimo = 0;
      const json = await gerarJson(
        c.env,
        INSTRUCOES_SISTEMA,
        [...anexos.map((a) => ({ fileData: { fileUri: a.uri, mimeType: a.mimeType } })), { text: montarPrompt(parametros, tipo, nomesDocs, outrosTitulos) }],
        ESQUEMA_RESPOSTA,
        (n) => {
          if (n - ultimo >= 800) {
            ultimo = n;
            enviar({ tipo: 'progresso', caracteres: n });
          }
        },
      );

      let conteudo: ConteudoPlano;
      try {
        conteudo = validarConteudo(JSON.parse(json));
      } catch {
        throw new ErroGemini('A resposta do Gemini veio incompleta. Tente gerar de novo.');
      }
      if (!conteudo.atividades.length) throw new ErroGemini('O Gemini não devolveu atividades. Tente gerar de novo.');
      conteudo = normalizarHorarios(aplicarTermos(conteudo, config.termosAjuste), parametros, tipo);

      const novo = await c.env.DB.prepare(
        'INSERT INTO planos (secao_id, autor_id, tipo_id, titulo, data_inicio, data_fim, parametros, conteudo) VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id',
      )
        .bind(u.secao_id, u.id, tipo.id, parametros.titulo, parametros.dataInicio, parametros.dataFim, JSON.stringify(parametros), JSON.stringify(conteudo))
        .first<{ id: number }>();
      if (parametros.ciclo) {
        await enviar({ tipo: 'etapa', mensagem: 'Ligando o plano ao Ciclo de Programa…' });
        try {
          await vincularAoCiclo(c.env, u, novo!.id, parametros);
        } catch (e) {
          // O plano fica salvo; a tela do plano oferece "Ligar ao Ciclo" de novo.
          console.error('[vincular]', e);
        }
      }
      const plano = await buscarPlano(c.env, u.secao_id, novo!.id);
      await enviar({ tipo: 'concluido', plano: plano! });
    } catch (e) {
      console.error('[gerar]', e);
      const mensagem = e instanceof ErroGemini ? e.message : `Não foi possível gerar o plano: ${(e as Error).message}`;
      await enviar({ tipo: 'erro', mensagem });
    } finally {
      await escritor.close().catch(() => {});
    }
  })();
  c.executionCtx.waitUntil(tarefa);

  return new Response(readable, {
    headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
  });
});

/** Reaproveita o arquivo já enviado ao Gemini (vale 48 h) ou envia de novo a partir do R2. */
async function prepararItemBiblioteca(env: Env, secaoId: number, id: number): Promise<{ titulo: string; arquivo: ArquivoGemini } | null> {
  const item = await env.DB.prepare(
    `SELECT i.* FROM biblioteca_itens i JOIN biblioteca_categorias k ON k.id = i.categoria_id WHERE i.id = ? AND k.secao_id = ?`,
  )
    .bind(id, secaoId)
    .first<{ titulo: string; r2_key: string | null; tipo_mime: string | null; gemini_uri: string | null; gemini_expira: string | null }>();
  if (!item?.r2_key) return null;
  const mime = item.tipo_mime || 'application/pdf';
  if (!TIPOS_ANEXO.includes(mime)) return null;

  if (item.gemini_uri && item.gemini_expira && new Date(item.gemini_expira).getTime() > Date.now() + 3600_000) {
    return { titulo: item.titulo, arquivo: { uri: item.gemini_uri, mimeType: mime } };
  }
  const obj = await env.BIBLIOTECA.get(item.r2_key);
  if (!obj) return null;
  const arquivo = await enviarArquivo(env, obj.body, obj.size, mime, item.titulo);
  const expira = new Date(Date.now() + 47 * 3600_000).toISOString();
  await env.DB.prepare('UPDATE biblioteca_itens SET gemini_uri = ?, gemini_expira = ? WHERE id = ?').bind(arquivo.uri, expira, id).run();
  return { titulo: item.titulo, arquivo };
}

function validarParametros(raw: Record<string, unknown>, tipos: TipoAtividade[]): ParametrosPlano {
  const tipo = tipos.find((t) => t.id === Number(raw.tipoId));
  if (!tipo) erro('Escolha o tipo de atividade.');
  const titulo = texto(raw.titulo, 200);
  const tema = texto(raw.tema, 20000);
  if (!titulo) erro('Dê um nome para a atividade.');
  if (!tema) erro('Descreva o tema ou a ideia da atividade.');

  const dataInicio = data(raw.dataInicio);
  let dataFim = dataInicio;
  let periodosPorDia: Periodo[][] = [];
  if (tipo.modo === 'periodos') {
    dataFim = data(raw.dataFim);
    if (dataFim < dataInicio) erro('A data de fim deve ser depois da data de início.');
    const dias = Math.round((Date.parse(dataFim) - Date.parse(dataInicio)) / 86400_000) + 1;
    if (dias > 7) erro('O planejamento pode ter no máximo 7 dias.');
    const recebidos = Array.isArray(raw.periodosPorDia) ? (raw.periodosPorDia as unknown[][]) : [];
    periodosPorDia = Array.from({ length: dias }, (_, i) =>
      PERIODOS_PADRAO.map((pad) => {
        const r = ((recebidos[i] || []) as Record<string, unknown>[]).find((x) => x?.chave === pad.chave) || {};
        return { chave: pad.chave, rotulo: pad.rotulo, ativo: Boolean(r.ativo), inicio: hora(r.inicio, pad.inicio), fim: hora(r.fim, pad.fim) };
      }),
    );
    if (!periodosPorDia.some((d) => d.some((p) => p.ativo))) erro('Marque pelo menos um período.');
  }

  const caminho = CAMINHOS.includes(String(raw.caminho)) ? String(raw.caminho) : 'Todos';
  const eixo = String(raw.eixo) in EIXOS_E_BLOCOS ? String(raw.eixo) : 'Todos';
  const bloco = EIXOS_E_BLOCOS[eixo].includes(String(raw.bloco)) ? String(raw.bloco) : 'Todos';
  const equipe = (Array.isArray(raw.equipe) ? raw.equipe : []).map((x) => texto(x, 60)).filter(Boolean).slice(0, 30);
  if (!equipe.length) erro('Selecione pelo menos um Velho Lobo na equipe.');
  const principal = texto(raw.velhoLoboPrincipal, 60);

  const esp = raw.atividadeEspecial as Record<string, unknown> | null;
  const atividadeEspecial =
    esp && texto(esp.descricao)
      ? { descricao: texto(esp.descricao), responsavel: texto(esp.responsavel, 60), inicio: hora(esp.inicio, '14:30'), duracao: Math.min(600, Math.max(5, Number(esp.duracao) || 15)) }
      : null;

  const doc = raw.documento as Record<string, unknown> | null;
  return {
    titulo,
    tema,
    tipoId: tipo.id,
    dataInicio,
    dataFim,
    horaInicio: hora(raw.horaInicio, tipo.hora_inicio),
    horaFim: hora(raw.horaFim, tipo.hora_fim),
    periodosPorDia,
    caminho,
    eixo,
    bloco,
    velhoLoboPrincipal: equipe.includes(principal) ? principal : equipe[0],
    equipe,
    bibliotecaIds: (Array.isArray(raw.bibliotecaIds) ? raw.bibliotecaIds : []).map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, MAX_ANEXOS_BIBLIOTECA),
    atividadeEspecial,
    observacoes: texto(raw.observacoes, 2000),
    documento: doc && texto(doc.texto, 60000) ? { nome: texto(doc.nome, 200) || 'documento', texto: texto(doc.texto, 60000) } : null,
    ciclo: validarVinculo(raw.ciclo),
  };
}

/** Dados do Ciclo que acompanham o plano (texto curto; nenhum dado de criança). */
function validarVinculo(raw: unknown): VinculoCiclo | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const lista = (v: unknown) => (Array.isArray(v) ? v : []).map((x) => texto(x, 300)).filter(Boolean).slice(0, 8);
  const turno = ['tarde', 'manha', 'dia'].includes(String(r.turno)) ? (String(r.turno) as VinculoCiclo['turno']) : 'tarde';
  const id = Number(r.atividadeId);
  return {
    atividadeId: Number.isInteger(id) && id > 0 ? id : null,
    data: /^\d{4}-\d{2}-\d{2}$/.test(String(r.data)) ? String(r.data) : '',
    turno,
    cicloNome: texto(r.cicloNome, 60),
    objetivosCiclo: lista(r.objetivosCiclo),
    objetivosAtividade: lista(r.objetivosAtividade),
    origem: texto(r.origem, 20) || null,
    tipo: texto(r.tipo, 20) || null,
    categoria: texto(r.categoria, 20) || null,
    foraDaSede: Boolean(r.foraDaSede),
    pernoite: Boolean(r.pernoite),
    reuniaoGrupo: texto(r.reuniaoGrupo, 300) || null,
    alcateiaResponsavel: Boolean(r.alcateiaResponsavel),
  };
}

function validarConteudo(raw: unknown): ConteudoPlano {
  const r = (raw ?? {}) as Record<string, unknown>;
  const s = (v: unknown) => (typeof v === 'string' ? v.slice(0, 20000) : '');
  const atividades = Array.isArray(r.atividades) ? (r.atividades as Record<string, unknown>[]) : [];
  return {
    cicloPrograma: s(r.cicloPrograma),
    diferenciacaoEtaria: s(r.diferenciacaoEtaria),
    recursosMateriais: s(r.recursosMateriais),
    recursosHumanos: s(r.recursosHumanos),
    atividades: atividades.slice(0, 200).map((a) => ({
      dia: s(a.dia),
      periodo: s(a.periodo),
      horaInicio: s(a.horaInicio),
      duracao: s(a.duracao),
      tipo: s(a.tipo),
      nome: s(a.nome),
      responsavel: s(a.responsavel),
      material: s(a.material),
      areaDesenvolvimento: s(a.areaDesenvolvimento),
      descricao: s(a.descricao),
      fundoDeCena: s(a.fundoDeCena),
      planoB: s(a.planoB),
    })),
  };
}
