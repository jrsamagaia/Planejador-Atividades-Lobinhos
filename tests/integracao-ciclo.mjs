// Teste ponta a ponta do login único e da ligação com o Ciclo de Programa.
// Pré-requisitos (bancos locais zerados, dados fictícios):
//   1) Ciclo de Programa:  ./testes/reset-dev.sh && ./testes/servidor.sh iniciar   (porta 8787, PLANEJADOR_URL=http://localhost:8788)
//   2) Planejador:         rm -rf .wrangler/state && npx vite build && npx wrangler dev --port 8788 --var CICLO_URL:http://localhost:8787
//      com .dev.vars: GEMINI_API_KEY="teste" e GEMINI_API_BASE="http://localhost:8790" (sem DEV_USER_EMAIL)
// Este script sobe o Gemini falso na porta 8790.
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { iniciarGeminiFalso, pedidos } from './gemini-falso.mjs';

const PLAN = process.env.PLANEJADOR || 'http://localhost:8788';
const CICLO = process.env.CICLO || 'http://localhost:8787';
const SAIDA = process.env.SAIDA || 'tests/saida';
mkdirSync(SAIDA, { recursive: true });
let falhas = 0, total = 0;
const ok = (c, m) => { total++; if (!c) falhas++; console.log((c ? 'PASSOU ' : 'FALHOU ') + m); };

const gemini = await iniciarGeminiFalso(8790);
// No ambiente de testes com Chromium pré-instalado, use PW_CHROMIUM=/caminho/do/chromium.
const b = await chromium.launch(process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {});

async function entrarPeloPlanejador(email, destino) {
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, locale: 'pt-BR' });
  const p = await ctx.newPage();
  p.erros = [];
  p.on('pageerror', (e) => p.erros.push(e.message));
  await p.goto(PLAN + destino);
  await p.waitForURL((u) => u.href.startsWith(CICLO) && u.hash === '#/entrar/planejador');
  await p.waitForSelector('#form-entrar');
  ok((await p.textContent('main')).includes('Planejador de Atividades'), email + ': sem sessão, o Planejador manda para o login do Ciclo');
  await p.fill('#form-entrar-email', email);
  await p.click('#form-entrar button[type=submit]');
  await p.waitForSelector('#link-dev');
  await p.click('#link-dev');
  await p.click('#confirmar');
  await p.waitForURL((u) => u.href.startsWith(PLAN + destino.split('?')[0]), { timeout: 15000 });
  return p;
}
const apiCiclo = async (p, metodo, caminho, corpo) => {
  const r = await p.request.fetch(CICLO + caminho, { method: metodo, headers: { Origin: CICLO, 'Content-Type': 'application/json' }, data: corpo ? JSON.stringify(corpo) : undefined });
  return r.json();
};

// 1) Data de reunião sem atividade: o plano cria a atividade no calendário do Ciclo.
const p = await entrarPeloPlanejador('admin@exemplo.org', '/novo?data=2027-02-20');
await p.waitForSelector('#t-ciclo');
ok((await p.textContent('#t-ciclo')).includes('Ligado ao Ciclo 2027.1'), 'formulário mostra a ligação com o Ciclo 2027.1');
ok((await p.inputValue('#titulo')) === '' && (await p.inputValue('#data')) === '2027-02-20', 'data vem do Ciclo');
ok((await p.inputValue('#hi')) === '14:00' && (await p.inputValue('#hf')) === '16:30', 'horário da tarde da alcateia');
await p.screenshot({ path: SAIDA + '/ciclo-novo.png', fullPage: true });
await p.fill('#titulo', 'Jogo da Jângal (integração)');
await p.fill('#tema', 'Jogo de rastreio inspirado em Kaa.');
await p.click('button[type=submit]');
await p.waitForURL(/\/planos\/\d+$/, { timeout: 20000 });
const planoId = Number(p.url().split('/').pop());
await p.waitForSelector('text=Ligado ao Ciclo de Programa');
ok(true, 'plano gerado e ligado ao Ciclo');
const prompt = JSON.stringify(pedidos.at(-1) || {});
ok(prompt.includes('CICLO DE PROGRAMA (Ciclo 2027.1)') && prompt.includes('Objetivos do ciclo'), 'o Gemini recebe o contexto do ciclo');
ok(!prompt.includes('Ana B.') && !prompt.includes('Gabriel H.'), 'nenhum nome de lobinho vai para o Gemini');

let est = await apiCiclo(p, 'GET', '/api/estado');
const ativ = est.atividades.find((a) => a.data === '2027-02-20');
ok(ativ && ativ.plano_id === planoId && ativ.titulo === 'Jogo da Jângal (integração)', 'atividade criada no Ciclo com o link do plano');
ok(est.usuario && est.usuario.email === 'admin@exemplo.org', 'mesma pessoa logada nos dois sistemas');

// 2) Mudança no Ciclo (título e turno) aparece no Planejador.
await p.request.fetch(CICLO + '/api/atividades/' + ativ.id, { method: 'PATCH', headers: { Origin: CICLO, 'Content-Type': 'application/json' }, data: JSON.stringify({ titulo: 'Jogo da Jângal (renomeado no Ciclo)', turno: 'manha' }) });
await p.goto(PLAN + '/planos/' + planoId);
await p.waitForSelector('text=Ligado ao Ciclo de Programa');
ok((await p.textContent('h1')) === 'Jogo da Jângal (renomeado no Ciclo)', 'título atualizado a partir do Ciclo');
ok((await p.textContent('main')).includes('A data ou o turno mudou no Ciclo'), 'aviso de horário diferente do roteiro');
await p.screenshot({ path: SAIDA + '/ciclo-plano.png', fullPage: true });

// 3) Atividade que já existe no Ciclo: data travada, liga ao plano.
const oficina = est.atividades.find((a) => a.data === '2027-02-27');
await p.goto(PLAN + '/novo?atividade=' + oficina.id);
await p.waitForSelector('#t-ciclo');
ok((await p.inputValue('#titulo')) === oficina.titulo && (await p.isDisabled('#data')), 'atividade existente: nome do Ciclo e data travada');
ok((await p.textContent('#t-ciclo')).length > 0 && (await p.textContent('form')).includes('Escolhida pelas crianças'), 'mostra que foi escolhida pelas crianças');
await p.fill('#tema', 'Oficina prática de curativos.');
await p.click('button[type=submit]');
await p.waitForURL(/\/planos\/\d+$/, { timeout: 20000 });
const plano2 = Number(p.url().split('/').pop());
ok(JSON.stringify(pedidos.at(-1)).includes('ESCOLHIDA PELAS CRIANÇAS'), 'prompt destaca a escolha das crianças');
est = await apiCiclo(p, 'GET', '/api/estado');
ok(est.atividades.find((a) => a.id === oficina.id).plano_id === plano2, 'atividade existente ligada ao novo plano');

// 4) Lista sincronizada e cadastro de pessoas só no Ciclo.
await p.goto(PLAN + '/');
await p.waitForSelector('text=renomeado no Ciclo');
ok(true, 'lista de planos mostra o título do Ciclo');
await p.goto(PLAN + '/admin/usuarios');
await p.waitForSelector('text=As pessoas são cadastradas no Ciclo de Programa');
const r409 = await p.request.post(PLAN + '/api/admin/usuarios', { headers: { 'X-Requested-With': 'planejador', 'Content-Type': 'application/json' }, data: JSON.stringify({ email: 'x@exemplo.org' }) });
ok(r409.status() === 409, 'Planejador não cadastra pessoas fora do Ciclo');

// 5) Excluir o plano desliga a atividade no Ciclo.
const del = await p.request.delete(PLAN + '/api/planos/' + plano2, { headers: { 'X-Requested-With': 'planejador' } });
ok(del.ok(), 'plano excluído');
est = await apiCiclo(p, 'GET', '/api/estado');
ok(!est.atividades.find((a) => a.id === oficina.id).plano_id, 'atividade do Ciclo fica sem plano');

// 6) Diretoria: entra pelo mesmo login, só leitura.
const d = await entrarPeloPlanejador('diretoria@exemplo.org', '/planos/' + planoId);
await d.waitForSelector('text=Ligado ao Ciclo de Programa');
ok(!(await d.isVisible('button:has-text("Editar")')), 'Diretoria vê o plano sem botão de editar');
const gerar = await d.request.post(PLAN + '/api/planos/' + planoId + '/duplicar', { headers: { 'X-Requested-With': 'planejador' } });
ok(gerar.status() === 403, 'Diretoria não altera nada no Planejador');

// 7) Pessoa sem cadastro no Ciclo não entra; sair encerra a sessão do Planejador.
const sair = await p.request.post(PLAN + '/api/sso/sair', { headers: { 'X-Requested-With': 'planejador' } });
ok(sair.ok() && (await p.request.get(PLAN + '/api/sessao')).status() === 401, 'Sair encerra a sessão do Planejador');
const forjado = await p.request.get(PLAN + '/api/sso/retorno?codigo=inventado&estado=x', { maxRedirects: 0 });
ok(forjado.status() === 400, 'retorno com código/estado forjado é recusado');

ok([...p.erros, ...d.erros].length === 0, 'sem erros de JavaScript ' + JSON.stringify([...p.erros, ...d.erros]));
await b.close();
gemini.close();
console.log(`\n${total - falhas} de ${total} verificações passaram.`);
process.exit(falhas ? 1 : 0);
