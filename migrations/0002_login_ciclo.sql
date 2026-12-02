-- Login único com o Ciclo de Programa (aplicado também pelo Worker, ver src/worker/schema.ts).
-- Colunas novas (o Worker só cria se ainda não existirem):
--   planos.ciclo_atividade_id INTEGER      atividade do Ciclo ligada ao plano
--   usuarios.somente_leitura INTEGER       Diretoria de Métodos (só leitura)

CREATE TABLE IF NOT EXISTS sessoes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  usuario_id INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expira_em TEXT NOT NULL,
  verificado_em TEXT NOT NULL,
  criado_em TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_sessoes_usuario ON sessoes(usuario_id);
