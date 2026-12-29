// Identidade única (v52): entidades canônicas artistas e casas — acesso e ligação com o CRM.
// Roda num Postgres local (PGlite), como tests/schema.test.mjs. Rodar: npm install && npm test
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

const ok = (c, m) => { console.log((c ? 'OK   ' : 'FALHA') + ' ' + m); if (!c) process.exitCode = 1; };
const tenta = async (fn) => { try { await fn(); return null; } catch (e) { return e.message; } };
const novo = async (email, tipo) => (await q(`insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id`, [email, { tipo, nome: email.split('@')[0] }])).rows[0].id;
const confirma = (id) => q(`update auth.users set email_confirmed_at = now() where id = $1`, [id]);
const como = async (uid, fn) => { await db.exec(`set role authenticated; select set_config('tq.uid', '${uid}', false);`); try { return await fn(); } finally { await db.exec(`reset role; select set_config('tq.uid', '', false);`); } };

// A lista de adm vem antes de criar a conta; a promoção a adm/equipe dispara ao confirmar o e-mail.
await q(`insert into admins_iniciais values ('marina@x.com')`);
const adm = await novo('marina@x.com', 'artista');
const art = await novo('art@x.com', 'artista');
const isa = await novo('isa@x.com', 'artista');   // vira equipe/agenda
const gui = await novo('gui@x.com', 'artista');    // vira equipe/operacoes
for (const id of [adm, art, isa, gui]) await confirma(id);

ok((await q(`select tipo from perfis where id = $1`, [adm])).rows[0].tipo === 'adm', 'marina@x.com (lista) nasce adm ao confirmar');

// adm promove Isa e Gui para equipe e define as áreas.
await como(adm, async () => {
  await q(`update perfis set tipo = 'equipe' where id = $1`, [isa]);
  await q(`update perfis set tipo = 'equipe' where id = $1`, [gui]);
  await q(`select definir_areas($1, array['agenda'])`, [isa]);
  await q(`select definir_areas($1, array['operacoes'])`, [gui]);
});
ok((await q(`select tipo from perfis where id = $1`, [isa])).rows[0].tipo === 'equipe', 'adm promove Isa para equipe');

// Isa (agenda) cria o artista canônico; nome duplicado (caixa/espaço) é recusado.
let artistaId;
await como(isa, async () => {
  artistaId = (await q(`insert into artistas (nome, notion_id) values ('Daíra', 'ntn-art-1') returning id`)).rows[0].id;
  ok(!!artistaId, 'Agenda (Isa) cria artista canônico');
  const dup = await tenta(() => q(`insert into artistas (nome) values ('  daíra ')`));
  ok(!!dup, 'nome de artista duplicado (ignorando caixa/espaço) é recusado');
  const e = await tenta(() => q(`insert into casas (nome) values ('Casa X')`));
  ok(!!e, 'Agenda (Isa) não cria casa (área operações)');
});

// Gui (operações) cria a casa canônica; não cria artista.
await como(gui, async () => {
  const e = await tenta(() => q(`insert into artistas (nome) values ('Outro')`));
  ok(!!e, 'Operações (Gui) não cria artista (área agenda)');
  await q(`insert into casas (nome, cidade, notion_casa_id) values ('Casa Teste', 'Recife', 'ntn-casa-1')`);
  ok((await q(`select count(*)::int n from casas`)).rows[0].n === 1, 'Operações (Gui) cria casa canônica');
  ok((await q(`select count(*)::int n from artistas`)).rows[0].n === 1, 'equipe lê artistas');
});

// Artista logado não lê nem cria entidade; visitante (anon) não tem acesso.
await como(art, async () => {
  ok((await q(`select count(*)::int n from artistas`)).rows[0].n === 0, 'artista logado não lê artistas');
  ok((await q(`select count(*)::int n from casas`)).rows[0].n === 0, 'artista logado não lê casas');
  ok(!!(await tenta(() => q(`insert into artistas (nome) values ('Z')`))), 'artista logado não cria artista');
});
await db.exec(`set role anon;`);
const anonLe = await tenta(() => q(`select * from artistas`));
await db.exec(`reset role;`);
ok(!!anonLe, 'visitante (anon) não lê artistas (sem grant)');

// Ligação com o CRM por chave estrangeira; FK inexistente é recusada.
await como(isa, async () => {
  await q(`insert into crm_artistas (artista, artista_id) values ('Daíra', $1)`, [artistaId]);
  ok((await q(`select artista_id from crm_artistas where artista_id = $1`, [artistaId])).rows.length === 1, 'crm_artistas liga a artista canônico por FK');
  const e = await tenta(() => q(`insert into crm_artistas (artista, artista_id) values ('Fantasma', gen_random_uuid())`));
  ok(!!e, 'artista_id inexistente é recusado (FK)');
});

// Apagar: só a administração.
await como(isa, async () => { await q(`delete from artistas where id = $1`, [artistaId]); });
ok((await q(`select count(*)::int n from artistas where id = $1`, [artistaId])).rows[0].n === 1, 'Agenda não apaga artista (RLS filtra: 0 linhas)');
await como(adm, async () => {
  await q(`delete from crm_artistas where artista_id = $1`, [artistaId]);
  await q(`delete from artistas where id = $1`, [artistaId]);
  ok((await q(`select count(*)::int n from artistas`)).rows[0].n === 0, 'administração apaga artista');
});

// Idempotência: schema roda de novo sem perder as casas.
await db.exec(readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8'));
ok((await q(`select count(*)::int n from casas`)).rows[0].n === 1, 'schema.sql roda de novo sem erro e sem perder as casas');
