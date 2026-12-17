// v45: reembolsos da turnê (pedido da Isa, 17/12/2026). Regras no banco (PGlite com o supabase/schema.sql):
// artista e empresário enviam; Agenda e Operações veem; só Operações e a administração decidem; ninguém aprova o próprio.
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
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
const ok = (c, m) => { console.log((c ? 'OK   ' : 'FALHA') + ' ' + m); if (!c) process.exitCode = 1; };
const tenta = async (fn) => { try { await fn(); return null; } catch (e) { return e.message || String(e); } };
const equipe = async (email, areas) => { const id = await novo(email, 'artista'); await q(`update perfis set tipo = 'equipe', areas = $2 where id = $1`, [id, areas]); return id; };
const linhas = (uid, sql, p) => como(uid, async () => (await q(sql, p)).rows);

const adm = await novo('adm@x.com', 'artista'); await q(`update perfis set tipo = 'adm' where id = $1`, [adm]);
const isa = await equipe('isa@x.com', ['agenda']), gui = await equipe('gui@x.com', ['operacoes']), bruno = await equipe('bruno@x.com', ['marketing']);
const artA = await novo('a@x.com', 'artista'), artB = await novo('b@x.com', 'artista'), casa = await novo('casa@x.com', 'casa');
const emp = await novo('emp@x.com', 'artista'); await q(`update perfis set tipo = 'empresario' where id = $1`, [emp]);
await q(`insert into empresario_artistas (empresario_email, artista) values ('emp@x.com', $1)`, [artA]);

const envia = (uid, alvo, extra = {}) => tenta(() => como(uid, () => q(`insert into reembolsos (user_id, dia, tipo, valor, evento, arquivo, status) values ($1, $2, $3, $4, $5, $6, $7)`,
  [alvo, extra.dia || '2026-12-10', extra.tipo || 'transporte', extra.valor ?? 42.5, 'Recife 10/12', extra.arquivo ?? `${alvo}/reembolso/uber.jpg`, extra.status || 'enviado'])));
ok((await envia(artA, artA)) === null, 'artista envia o próprio reembolso com comprovante');
ok((await envia(emp, artA, { tipo: 'alimentacao', valor: 80 })) === null, 'empresário envia pelo artista dele');
ok(!!(await envia(emp, artB)), 'empresário não envia por artista que não é dele');
ok(!!(await envia(artB, artA)), 'artista não envia em nome de outro');
ok(!!(await envia(casa, casa)), 'casa não usa o reembolso de artista');
ok(!!(await envia(artA, artA, { arquivo: `${artB}/reembolso/x.jpg` })), 'comprovante tem de estar na pasta da própria conta');
ok(!!(await envia(artA, artA, { valor: 0 })) && !!(await envia(artA, artA, { tipo: 'cachê' })), 'valor zero ou tipo inventado são recusados');
ok(!!(await envia(artA, artA, { dia: '2099-01-01' })), 'dia no futuro é recusado');
await envia(artA, artA, { status: 'pago' });
const [r1] = (await q(`select * from reembolsos order by criado_em desc limit 1`)).rows;
ok(r1.status === 'enviado' && r1.enviado_por === artA, 'quem envia não escolhe o status: entra sempre como enviado');

const todos = (uid) => linhas(uid, `select id, user_id, status from reembolsos`);
ok((await todos(artA)).length === 3 && (await todos(emp)).length === 3 && (await todos(artB)).length === 0, 'artista e empresário veem só os do artista');
ok((await todos(isa)).length === 3 && (await todos(gui)).length === 3 && (await todos(adm)).length === 3, 'Agenda, Operações e administração veem todos');
ok((await todos(bruno)).length === 0 && (await todos(casa)).length === 0, 'Marketing e casa não veem reembolsos');

const muda = (uid, id, sets) => tenta(() => como(uid, async () => { const r = await q(`update reembolsos set ${sets} where id = $1 returning id`, [id]); if (!r.rows.length) throw new Error('nenhuma linha'); }));
const [ra, rb] = (await q(`select id from reembolsos order by criado_em limit 2`)).rows.map((x) => x.id);
ok(!!(await muda(isa, ra, `status = 'aprovado'`)), 'Agenda vê mas não decide (é do Gui)');
ok(!!(await muda(artA, ra, `status = 'aprovado'`)), 'artista não aprova o próprio');
ok(!!(await muda(gui, ra, `status = 'pago'`)), 'não marca pago sem aprovar antes');
ok(!!(await muda(gui, ra, `valor = 1000`)), 'Operações não muda o valor pedido');
ok(!!(await muda(gui, rb, `status = 'recusado'`)), 'recusa exige motivo');
ok((await muda(gui, ra, `status = 'aprovado'`)) === null, 'Operações aprova');
ok((await muda(gui, ra, `status = 'pago'`)) === null, 'Operações marca como pago');
ok((await muda(adm, rb, `status = 'recusado', motivo = 'Sem nota legível'`)) === null, 'administração recusa com motivo');
const [pa] = (await q(`select * from reembolsos where id = $1`, [ra])).rows;
ok(pa.status === 'pago' && pa.decidido_por === gui && pa.pago_em, 'banco carimba quem decidiu e quando pagou');
const apaga = (uid, id) => tenta(() => como(uid, async () => { const r = await q(`delete from reembolsos where id = $1 returning id`, [id]); if (!r.rows.length) throw new Error('nada apagado'); }));
ok(!!(await apaga(artA, ra)), 'pedido já decidido não se apaga');
const [rc] = (await q(`select id from reembolsos where status = 'enviado'`)).rows.map((x) => x.id);
ok(!!(await apaga(gui, rc)) && (await apaga(emp, rc)) === null, 'quem enviou apaga o que ainda não foi decidido; a equipe não apaga');
ok((await q(`select count(*)::int n from auditoria where tabela = 'reembolsos'`)).rows[0].n >= 5, 'tudo fica no histórico de alterações');
