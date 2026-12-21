// v49 (21/12/2026): CRM de artistas oficial no portal. Recalls e conversão (src/reunioes.js) e regras no banco (PGlite com o
// supabase/schema.sql): quem vê e muda, histórico de etapas, aviso de conferir da importação e reunião aprovada → CRM.
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
const ok = (c, m) => { console.log((c ? 'OK   ' : 'FALHA') + ' ' + m); if (!c) process.exitCode = 1; };
const ctx = { window: {} }; vm.createContext(ctx); vm.runInContext(readFileSync(new URL('../src/reunioes.js', import.meta.url), 'utf8'), ctx);
const R = ctx.window.TQReunioes;

// --- módulo ---
const hoje = '2026-12-21';
const L = [
  { id: 'a', artista: 'Atrasado', etapa: 'iniciado', proxima_data: '2026-12-18' },
  { id: 'b', artista: 'Hoje', etapa: 'interessado', proxima_data: hoje },
  { id: 'c', artista: 'Semana', etapa: 'ganho_comercial', proxima_data: '2026-12-26' },
  { id: 'd', artista: 'Longe', etapa: 'iniciado', proxima_data: '2027-02-01' },
  { id: 'e', artista: 'SemData', etapa: 'iniciado', proxima_data: null },
  { id: 'f', artista: 'Fechado', etapa: 'contrato_assinado', proxima_data: '2026-12-01' },
  { id: 'g', artista: 'Perdido', etapa: 'perdido', proxima_data: null },
];
const rc = R.recalls(L, hoje);
ok(rc.atrasados.map((x) => x.id).join() === 'a' && rc.hoje.map((x) => x.id).join() === 'b' && rc.semana.map((x) => x.id).join() === 'c' && rc.semData.map((x) => x.id).join() === 'e', 'recalls: atrasados, hoje, próximos 7 dias e sem data');
ok(![...rc.atrasados, ...rc.semData].some((x) => ['f', 'g'].includes(x.id)), 'contrato assinado e perdido não viram recall');
ok(R.DO_NOTION['Proposta'] === 'iniciado' && R.DO_NOTION['Fechamento'] === 'ganho_comercial' && !!R.CONFERIR_NOTION['Proposta'], 'Notion: Proposta entra como Iniciado (com aviso para conferir); Fechamento é Ganho comercial');
const cv = R.conversao([{ artista_id: 1, para: 'iniciado' }, { artista_id: 2, para: 'iniciado' }, { artista_id: 1, para: 'interessado' }, { artista_id: 3, para: 'ganho_comercial' }]);
ok(cv[0].base === 3 && cv[0].chegaram === 2 && cv[1].base === 2 && cv[1].chegaram === 1 && cv[2].chegaram === 0, 'conversão por etapa a partir do histórico');

// --- banco ---
const db = new PGlite();
const q = (s, p) => db.query(s, p);
await db.exec(`
create role anon nologin; create role authenticated nologin;
create schema auth;
create table auth.users (id uuid primary key default gen_random_uuid(), email text, raw_user_meta_data jsonb, encrypted_password text default 'hash', email_confirmed_at timestamptz);
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('tq.uid', true), '')::uuid $$;
grant usage on schema auth to authenticated, anon; grant execute on function auth.uid() to authenticated, anon;
`);
await db.exec(readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8'));
await db.exec(readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8')); // idempotente
const novo = async (email, tipo) => (await q(`insert into auth.users (email, raw_user_meta_data, email_confirmed_at) values ($1, $2, now()) returning id`, [email, { tipo, nome: email.split('@')[0] }])).rows[0].id;
const como = async (uid, fn) => { await db.exec(`set role authenticated; select set_config('tq.uid', '${uid}', false);`); try { return await fn(); } finally { await db.exec(`reset role; select set_config('tq.uid', '', false);`); } };
const tenta = async (fn) => { try { await fn(); return null; } catch (e) { return e.message || String(e); } };
const equipe = async (email, areas) => { const id = await novo(email, 'artista'); await q(`update perfis set tipo = 'equipe', areas = $2 where id = $1`, [id, areas]); return id; };
const adm = await novo('adm@x.com', 'artista'); await q(`update perfis set tipo = 'adm' where id = $1`, [adm]);
const isa = await equipe('isa@x.com', ['agenda']), gui = await equipe('gui@x.com', ['operacoes']), bruno = await equipe('bruno@x.com', ['marketing']);
const art = await novo('a@x.com', 'artista');

const cria = (uid, a, extra = '') => tenta(() => como(uid, () => q(`insert into crm_artistas (artista, etapa${extra ? ', motivo_perda' : ''}) values ($1, $2${extra ? ', $3' : ''})`, extra ? [a.artista, a.etapa, extra] : [a.artista, a.etapa])));
ok((await cria(isa, { artista: 'Maglore', etapa: 'iniciado' })) === null, 'Agenda cria artista no CRM');
ok(!!(await cria(isa, { artista: ' maglore ', etapa: 'iniciado' })), 'nome repetido (maiúscula ou espaço) é recusado');
ok(!!(await cria(gui, { artista: 'X', etapa: 'iniciado' })) && !!(await cria(bruno, { artista: 'Y', etapa: 'iniciado' })) && !!(await cria(art, { artista: 'Z', etapa: 'iniciado' })), 'Operações, Marketing e artista não criam');
ok(!!(await cria(isa, { artista: 'Sem motivo', etapa: 'perdido' })), 'perdido sem motivo é recusado');
ok((await cria(adm, { artista: 'Pausada', etapa: 'pausado' }, 'volta em março')) === null, 'pausado com motivo entra');
const ve = async (uid) => (await como(uid, () => q(`select id from crm_artistas`))).rows.length;
ok((await ve(isa)) === 2 && (await ve(adm)) === 2 && (await ve(gui)) === 0 && (await ve(art)) === 0, 'Agenda e administração veem; os outros não');
const [mg] = (await q(`select * from crm_artistas where artista = 'Maglore'`)).rows;
ok(mg.criado_por === isa && mg.atualizado_por === isa, 'banco carimba quem criou');
const muda = (uid, sets, id = mg.id) => tenta(() => como(uid, async () => { const r = await q(`update crm_artistas set ${sets} where id = $1 returning id`, [id]); if (!r.rows.length) throw new Error('nenhuma linha'); }));
ok((await muda(isa, `etapa = 'interessado', proxima_data = '2026-12-23', proxima_acao = 'mandar rota'`)) === null, 'Agenda muda etapa e recall');
ok(!!(await muda(gui, `etapa = 'perdido'`)), 'Operações não muda');
ok(!!(await muda(isa, `notion_id = 'x'`)), 'origem no Notion não muda');
const log = async (id = mg.id) => (await q(`select de, para from crm_etapas_log where artista_id = $1 order by id`, [id])).rows.map((x) => `${x.de || '-'}>${x.para}`).join(' ');
ok((await log()) === '-' + '>iniciado iniciado>interessado', `histórico guarda cada mudança de etapa (veio ${await log()})`);
await muda(isa, `proxima_acao = 'outra'`);
ok((await log()) === '-' + '>iniciado iniciado>interessado', 'mudar só a ação não suja o histórico');
ok((await como(isa, () => tenta(() => q(`insert into crm_etapas_log (artista_id, para) values ($1, 'ganho_comercial')`, [mg.id])))) !== null, 'ninguém escreve o histórico à mão');
// importação (sem usuário, como o importar-crm.mjs)
await q(`insert into crm_artistas (artista, etapa, conferir, origem, notion_id) values ('Daíra', 'iniciado', 'conferir isso', 'notion', 'n1')`);
const [da] = (await q(`select * from crm_artistas where notion_id = 'n1'`)).rows;
ok(da.conferir === 'conferir isso' && da.origem === 'notion', 'importação grava o aviso para conferir');
await muda(isa, `cidades = 'Recife'`, da.id);
ok((await q(`select conferir from crm_artistas where id = $1`, [da.id])).rows[0].conferir === null, 'quando a Isa salva, o aviso de conferir sai');
ok(!!(await tenta(() => como(isa, () => q(`delete from crm_artistas where id = $1 returning id`, [da.id]).then((r) => { if (!r.rows.length) throw new Error('nada'); })))), 'Agenda não apaga');
ok((await tenta(() => como(adm, () => q(`delete from crm_artistas where id = $1 returning id`, [da.id]).then((r) => { if (!r.rows.length) throw new Error('nada'); })))) === null && (await q(`select count(*)::int n from crm_etapas_log where artista_id = $1`, [da.id])).rows[0].n === 0, 'administração apaga (e o histórico vai junto)');
// reunião aprovada → CRM
const TR = 'Isa: oi! Hoje a ideia é apresentar o modelo econômico do Tranquilo. Artista: li o documento e quero seguir em março.';
await como(isa, () => q(`insert into reunioes_comerciais (artista, transcricao) values ('MAGLORE', $1), ('Artista Novo', $1)`, [TR]));
await q(`update reunioes_comerciais set leitura = '{"etapa":"ganho_comercial"}', status = 'lida', lida_em = now()`);
const aprova = (nome, etapa, extra = '') => como(isa, () => q(`update reunioes_comerciais set status = 'aprovada', etapa_final = '${etapa}', proxima_acao = 'mandar contrato', proxima_data = '2027-01-05'${extra} where artista = $1`, [nome]));
await aprova('MAGLORE', 'ganho_comercial');
const [mg2] = (await q(`select * from crm_artistas where id = $1`, [mg.id])).rows;
ok(mg2.etapa === 'ganho_comercial' && mg2.proxima_acao === 'mandar contrato' && String(mg2.proxima_data).length > 0 && mg2.origem === 'reuniao' && mg2.atualizado_por === isa, 'reunião aprovada atualiza o artista no CRM (mesmo nome em outra caixa)');
ok((await log()).endsWith('interessado>ganho_comercial'), 'e a mudança entra no histórico');
await aprova('Artista Novo', 'iniciado');
ok((await q(`select etapa from crm_artistas where artista = 'Artista Novo'`)).rows[0]?.etapa === 'iniciado', 'artista de reunião aprovada que não estava no CRM entra');
await como(isa, () => q(`update reunioes_comerciais set status = 'lida' where artista = 'MAGLORE'`));
await como(isa, () => q(`update reunioes_comerciais set proxima_acao = 'x' where artista = 'MAGLORE'`));
ok((await q(`select etapa from crm_artistas where id = $1`, [mg.id])).rows[0].etapa === 'ganho_comercial', 'reabrir ou salvar sem aprovar não mexe no CRM');
