// v47 (Isa, 18/12/2026): um contrato por artista cobrindo várias datas. A lista de datas não muda depois de enviado e,
// se a equipe pede o arquivo de novo, o passo "contrato" reabre em todas as datas cobertas.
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
const schema = readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8');
await db.exec(schema); await db.exec(schema); // idempotente
await db.exec(`create schema storage; create table storage.objects (bucket_id text, name text, created_at timestamptz not null default clock_timestamp());`);
const novo = async (email, tipo) => { const id = (await q(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [email, { tipo, nome: email.split('@')[0] }])).rows[0].id; await q(`update auth.users set email_confirmed_at = now() where id = $1`, [id]); return id; };
const isa = await novo('isa@x.com', 'artista'), art = await novo('art@x.com', 'artista');
await q(`update perfis set tipo = 'equipe', areas = array['agenda'] where id = $1`, [isa]);
const como = async (uid, fn) => { await db.exec(`set role authenticated; select set_config('tq.uid', '${uid}', false);`); try { return await fn(); } finally { await db.exec(`reset role; select set_config('tq.uid', '', false);`); } };
const ok = (c, m) => { console.log((c ? 'OK   ' : 'FALHA') + ' ' + m); if (!c) process.exitCode = 1; };
const tenta = async (fn) => { try { await fn(); return null; } catch (e) { return e.message; } };
const TEXTO = 'CONTRATO DE APRESENTAÇÃO. Artista: Fulana, CPF {{cpf}}. Datas: 10/01, 12/01 e 15/01. Assinam as partes.';
const cria = (eventos) => como(isa, async () => (await q(`insert into contratos (user_id, evento_id, eventos, titulo, texto, campos) values ($1, $2, $3, 'Contrato · 3 datas', $4, '[{"chave":"cpf","rotulo":"CPF"}]') returning id`, [art, eventos?.[0] || null, eventos, TEXTO])).rows[0].id);
ok(!!(await tenta(() => cria(['p:1']))), 'contrato de várias datas precisa de pelo menos 2 datas');
const cid = await cria(['p:1', 'p:2', 'ev3']);
ok(!!cid, 'Agenda cria um contrato para 3 datas');
const [c] = (await q(`select evento_id, eventos from contratos where id = $1`, [cid])).rows;
ok(c.evento_id === 'p:1' && c.eventos.length === 3, 'a primeira data fica em evento_id e a lista inteira em eventos');
ok(!!(await tenta(() => como(isa, () => q(`update contratos set eventos = array['p:9','p:8'] where id = $1`, [cid])))), 'a lista de datas não muda depois de enviado');
ok((await como(art, async () => (await q(`select id from contratos where id = $1`, [cid])).rows.length)) === 1, 'o artista vê o contrato');
// O artista envia o arquivo assinado e marca o passo nas 3 datas; a equipe pede de novo: o passo reabre nas 3.
await q(`insert into storage.objects (bucket_id, name) values ('materiais', $1)`, [`${art}/contrato_${cid}/assinado.pdf`]);
await como(art, async () => { for (const ev of ['p:1', 'p:2', 'ev3']) await q(`insert into checklist (user_id, evento_id, item) values ($1, $2, 'contrato')`, [art, ev]); });
ok((await q(`select count(*)::int n from checklist where user_id = $1 and item = 'contrato'`, [art])).rows[0].n === 3, 'passo do contrato feito nas 3 datas');
ok((await tenta(() => como(isa, () => q(`select conferir_contrato($1, false, 'Faltou rubricar a página 2')`, [cid])))) === null, 'Agenda pede o arquivo de novo');
ok((await q(`select count(*)::int n from checklist where user_id = $1 and item = 'contrato'`, [art])).rows[0].n === 0, 'pedir de novo reabre o passo nas 3 datas');
