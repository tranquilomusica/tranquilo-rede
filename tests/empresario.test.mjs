// v42: conta de empresário (Isa e Marina, 07/12/2026). Ataques e regras no banco (PGlite com o supabase/schema.sql).
// O empresário vê e edita só os artistas ligados a ele pela Agenda; o artista não remove o empresário; o convite de
// empresário só vale com a caixa de e-mail provada; artista sem e-mail é criado pela Agenda, sem login possível.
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
const novo = async (email, tipo, confirmado = true) => (await q(`insert into auth.users (email, raw_user_meta_data, email_confirmed_at) values ($1, $2, ${confirmado ? 'now()' : 'null'}) returning id`, [email, { tipo, nome: email.split('@')[0] }])).rows[0].id;
const como = async (uid, fn) => { await db.exec(`set role authenticated; select set_config('tq.uid', '${uid}', false);`); try { return await fn(); } finally { await db.exec(`reset role; select set_config('tq.uid', '', false);`); } };
const ok = (c, m) => { console.log((c ? 'OK   ' : 'FALHA') + ' ' + m); if (!c) process.exitCode = 1; };
const tenta = async (fn) => { try { await fn(); return null; } catch (e) { return e.message || String(e); } };
const equipe = async (email, areas) => { const id = await novo(email, 'artista'); await q(`update perfis set tipo = 'equipe', areas = $2 where id = $1`, [id, areas]); return id; };
const linhas = (uid, sql, p) => como(uid, async () => (await q(sql, p)).rows);

const adm = await novo('adm@x.com', 'artista'); await q(`update perfis set tipo = 'adm' where id = $1`, [adm]);
const isa = await equipe('isa@x.com', ['agenda']), gui = await equipe('gui@x.com', ['operacoes']), bruno = await equipe('bruno@x.com', ['marketing']);
const artA = await novo('a@x.com', 'artista'), artB = await novo('b@x.com', 'artista'), artC = await novo('c@x.com', 'artista');
for (const [u, n] of [[artA, 'Ana A'], [artB, 'Beto B'], [artC, 'Caio C']]) await q(`insert into inscricoes_artistas (user_id, dados) values ($1, $2)`, [u, { nome_artistico: n, release: 'Release de ' + n }]);
await q(`insert into artistas_sensiveis (user_id, dados) values ($1, '{"pg_pix":"pix-da-ana"}'), ($2, '{"pg_pix":"pix-do-beto"}')`, [artA, artB]);

// ---------- 1. convite de empresário ----------
const convida = (uid, email, tipo = 'empresario') => tenta(() => como(uid, () => q(`insert into convites (email, tipo, nome) values ($1, $2, 'Emp')`, [email, tipo])));
ok(!!(await convida(bruno, 'emp1@x.com')), 'Marketing não convida empresário');
ok(!!(await convida(gui, 'emp1@x.com')), 'Operações não convida empresário');
ok(!!(await convida(artA, 'emp1@x.com')), 'artista não convida empresário');
ok((await convida(isa, 'emp@x.com')) === null, 'Agenda convida empresário');
ok((await convida(adm, 'emp2@x.com')) === null, 'administração convida empresário');
// Conta criada com senha e e-mail ainda não confirmado: não vira empresário até provar a caixa.
const emp = await novo('emp@x.com', 'artista', false);
ok((await q(`select tipo::text t from perfis where id = $1`, [emp])).rows[0].t === 'artista', 'conta com e-mail não confirmado ainda não é empresário');
await q(`update auth.users set email_confirmed_at = now() where id = $1`, [emp]);
ok((await q(`select tipo::text t from perfis where id = $1`, [emp])).rows[0].t === 'empresario', 'ao confirmar o e-mail a conta vira empresário');
ok(!!(await tenta(() => como(emp, () => q(`update perfis set tipo = 'equipe' where id = $1`, [emp])))) || (await q(`select tipo::text t from perfis where id = $1`, [emp])).rows[0].t === 'empresario', 'empresário não muda o próprio tipo');

// ---------- 2. vínculo empresário ↔ artista ----------
const liga = (uid, email, art) => tenta(() => como(uid, () => q(`insert into empresario_artistas (empresario_email, artista) values ($1, $2)`, [email, art])));
ok(!!(await liga(emp, 'emp@x.com', artB)), 'empresário não se liga sozinho a um artista');
ok(!!(await liga(bruno, 'emp@x.com', artB)), 'Marketing não liga artista a empresário');
ok(!!(await liga(artB, 'emp@x.com', artB)), 'artista não se liga a um empresário');
ok((await liga(isa, 'emp@x.com', artA)) === null, 'Agenda liga o artista A ao empresário');
ok((await liga(isa, 'emp@x.com', artC)) === null, 'um empresário pode ter vários artistas (C também)');
ok(!!(await liga(isa, 'emp@x.com', gui)), 'só conta de artista pode ser ligada a empresário');
ok(!!(await liga(isa, 'EMP@X.COM ', artB)), 'e-mail do vínculo só em minúsculas e sem espaços (o site normaliza)');
const apagou = await como(artA, async () => (await q(`delete from empresario_artistas where artista = $1 returning artista`, [artA])).rows.length);
ok(apagou === 0, 'artista não remove o empresário (decisão da Isa)');
ok((await linhas(artA, `select empresario_email from empresario_artistas`)).length === 1, 'artista vê quem é o empresário dele');
ok((await linhas(artB, `select empresario_email from empresario_artistas`)).length === 0, 'outro artista não vê vínculos que não são dele');

// ---------- 3. o que o empresário lê ----------
ok((await linhas(emp, `select dados->>'nome_artistico' n from inscricoes_artistas order by 1`)).map((r) => r.n).join(',') === 'Ana A,Caio C', 'empresário lê a ficha dos artistas dele e só deles');
ok((await linhas(emp, `select dados->>'pg_pix' p from artistas_sensiveis`)).map((r) => r.p).join(',') === 'pix-da-ana', 'empresário lê os dados de contrato e banco do artista dele, não os de outro');
ok((await linhas(emp, `select nome from perfis order by nome`)).length === 3, 'empresário lê o próprio perfil e o dos artistas dele (3), não o de outros');
ok((await linhas(emp, `select id, nome, sem_email from meus_artistas()`)).length === 2, 'meus_artistas lista os 2 artistas do empresário');
ok((await linhas(artB, `select id from meus_artistas()`)).length === 0, 'artista comum não tem "meus artistas"');
// Um artista cujo e-mail coincide com o de um vínculo não vira empresário por isso.
await q(`insert into empresario_artistas (empresario_email, artista) values ('b@x.com', $1)`, [artC]);
ok((await linhas(artB, `select id from inscricoes_artistas where user_id = $1`, [artC])).length === 0, 'conta de artista com o e-mail de um vínculo não lê o artista (precisa ser empresário)');
await q(`delete from empresario_artistas where empresario_email = 'b@x.com'`);

// ---------- 4. o que o empresário edita ----------
const mudou = await como(emp, async () => (await q(`update inscricoes_artistas set dados = dados || '{"release":"Novo release pelo empresário"}' where user_id = $1 returning id`, [artA])).rows.length);
ok(mudou === 1, 'empresário edita a ficha do artista dele');
ok((await como(emp, async () => (await q(`update inscricoes_artistas set dados = dados || '{"release":"x"}' where user_id = $1 returning id`, [artB])).rows.length)) === 0, 'empresário não edita a ficha de outro artista');
await como(emp, () => q(`update inscricoes_artistas set status = 'aprovada', nota_interna = 'ok' where user_id = $1`, [artA]));
const ia = (await q(`select status::text s, nota_interna n from inscricoes_artistas where user_id = $1`, [artA])).rows[0];
ok(ia.s === 'rascunho' && ia.n === null, 'empresário não muda a situação nem a nota interna da equipe');
ok(!!(await tenta(() => como(emp, () => q(`update inscricoes_artistas set user_id = $2 where user_id = $1`, [artA, emp])))) || (await q(`select 1 from inscricoes_artistas where user_id = $1`, [artA])).rows.length === 1, 'empresário não troca o dono da ficha');
await como(emp, () => q(`update artistas_sensiveis set dados = '{"pg_pix":"pix-novo"}' where user_id = $1`, [artA]));
ok((await q(`select dados->>'pg_pix' p from artistas_sensiveis where user_id = $1`, [artA])).rows[0].p === 'pix-novo', 'empresário atualiza o Pix do artista dele');
ok(!!(await tenta(() => como(emp, () => q(`insert into artistas_sensiveis (user_id, dados) values ($1, '{"pg_pix":"golpe"}')`, [artB])))), 'empresário não grava dados bancários em artista que não é dele');
ok(!!(await tenta(() => como(emp, () => q(`insert into inscricoes_artistas (user_id, dados) values ($1, '{}')`, [emp])))), 'empresário não cria ficha de artista para si mesmo');
ok((await tenta(() => como(emp, () => q(`insert into disponibilidade_artista (user_id, dia, situacao) values ($1, current_date + 3, 'disponivel')`, [artA])))) === null, 'empresário marca a disponibilidade do artista dele');
ok(!!(await tenta(() => como(emp, () => q(`insert into disponibilidade_artista (user_id, dia, situacao) values ($1, current_date + 3, 'disponivel')`, [artB])))), 'empresário não marca disponibilidade de outro artista');
await como(emp, () => q(`update perfis set email = 'roubado@x.com', tipo = 'adm', codigo_acesso = 'AAAA-BBBB-CCCC', nome = 'Ana Atualizada' where id = $1`, [artA]));
const pa = (await q(`select email, tipo::text t, codigo_acesso c, nome from perfis where id = $1`, [artA])).rows[0];
ok(pa.email === 'a@x.com' && pa.t === 'artista' && !pa.c && pa.nome === 'Ana Atualizada', 'empresário muda nome do artista, mas não e-mail, tipo nem código de acesso');
ok((await como(emp, async () => (await q(`update perfis set nome = 'x' where id = $1 returning id`, [artB])).rows.length)) === 0, 'empresário não mexe no perfil de outro artista');

// ---------- 5. datas, contratos e valores ----------
const casa = await novo('casa@x.com', 'casa'); const cid = (await q(`insert into cadastros_casas (user_id, dados) values ($1, '{"nome":"Casa Um"}') returning id`, [casa])).rows[0].id;
const D = new Date(Date.now() + 20 * 864e5).toISOString().slice(0, 10);
await como(isa, () => q(`insert into datas_portal (dia, produto, casa_id, casa_nome, cidade, artistas) values ($1, 'Turnê', $2, 'Casa Um', 'Recife/PE', $3)`, [D, cid, JSON.stringify([{ nome: 'Ana A', user_id: artA, ordem: 1 }])]));
await como(isa, () => q(`insert into datas_portal (dia, produto, casa_id, casa_nome, cidade, artistas) values ($1, 'Turnê', $2, 'Casa Um', 'Recife/PE', $3)`, [D, cid, JSON.stringify([{ nome: 'Beto B', user_id: artB, ordem: 1 }])]));
ok((await linhas(emp, `select id from datas_portal`)).length === 1, 'empresário vê a data do artista dele, não a de outro');
const TEXTO = 'CONTRATO. Artista: {{nome}}, CPF {{cpf}}. Cachê de R$ 3.000,00. Assinam as partes.';
const CAMPOS = '[{"chave":"cpf","rotulo":"CPF"}]';
const ct = async (u) => (await como(isa, () => q(`insert into contratos (user_id, titulo, texto, campos) values ($1, 'Contrato', $2, $3) returning id`, [u, TEXTO, CAMPOS]))).rows[0].id;
const ctA = await ct(artA), ctB = await ct(artB);
ok((await linhas(emp, `select texto from contratos`)).map((r) => r.texto).every((t) => /3\.000/.test(t)) && (await linhas(emp, `select id from contratos`)).length === 1, 'empresário lê o contrato (com valor) do artista dele, não o de outro');
ok((await tenta(() => como(emp, () => q(`select contrato_salvar_dados($1, '{"cpf":"111.444.777-35"}')`, [ctA])))) === null, 'empresário preenche os dados do contrato do artista dele');
ok(!!(await tenta(() => como(emp, () => q(`select contrato_salvar_dados($1, '{"cpf":"111.444.777-35"}')`, [ctB])))), 'empresário não preenche contrato de outro artista');
await como(emp, () => q(`select contrato_li_ate_o_fim($1)`, [ctA]));
const hashDe = async (cidc) => { const r = (await q(`select contrato_texto(texto, campos, dados) t from contratos where id = $1`, [cidc])).rows[0].t; return (await q(`select encode(sha256(convert_to($1, 'UTF8')), 'hex') h`, [r])).rows[0].h; };
// v44: o padrão agora é "empresário assina por todos" (Isa, 10/12/2026); aqui testamos também a regra antiga.
await q(`delete from config_interna where nome = 'empresario_assina'`);
const errA = await tenta(() => como(emp, async () => q(`select assinar_contrato($1, 'Fulano Empresário', $2)`, [ctA, await hashDe(ctA)])));
ok(!!errA && /próprio artista/.test(errA), 'artista com login próprio assina o próprio contrato: o empresário não assina por ele (' + errA + ')');
await q(`insert into config_interna (nome, valor) values ('empresario_assina', 'todos') on conflict (nome) do update set valor = 'todos'`);
ok((await tenta(() => como(emp, async () => q(`select assinar_contrato($1, 'Fulano Empresário', $2)`, [ctA, await hashDe(ctA)])))) === null, 'com a regra "empresário assina por todos" ele assina pelo artista dele');
ok((await q(`select assinado_por from contratos where id = $1`, [ctA])).rows[0].assinado_por === emp, 'o contrato guarda quem assinou (o empresário)');
await q(`delete from config_interna where nome = 'empresario_assina'`);

// ---------- 6. artista sem e-mail ----------
ok(!!(await tenta(() => como(bruno, () => q(`select criar_artista_sem_email('Duo Sem Email', 'emp@x.com')`)))), 'Marketing não cria artista sem e-mail');
ok(!!(await tenta(() => como(emp, () => q(`select criar_artista_sem_email('Duo Sem Email', 'emp@x.com')`)))), 'o próprio empresário não cria artista sozinho (quem cria é a Agenda)');
ok(!!(await tenta(() => como(isa, () => q(`select criar_artista_sem_email('Duo', 'a@x.com')`)))), 'não cria artista ligado a e-mail que já é de outra conta (artista)');
const sem = (await como(isa, () => q(`select criar_artista_sem_email('Duo Sem Email', 'emp@x.com', 'Duo Sem Email') id`))).rows[0].id;
const ps = (await q(`select tipo::text t, email, vinculo_nome v from perfis where id = $1`, [sem])).rows[0];
ok(ps.t === 'artista' && /@sem-email\.tranquilo\.invalid$/.test(ps.email) && ps.v === 'Duo Sem Email', 'Agenda cria o artista sem e-mail (conta sem login, domínio .invalid)');
ok((await q(`select encrypted_password p from auth.users where id = $1`, [sem])).rows[0].p === '', 'a conta do artista sem e-mail não tem senha');
ok((await linhas(emp, `select id, sem_email from meus_artistas()`)).some((r) => r.id === sem && r.sem_email), 'o artista sem e-mail aparece para o empresário');
ok((await tenta(() => como(emp, () => q(`insert into inscricoes_artistas (user_id, dados) values ($1, '{"nome_artistico":"Duo Sem Email"}')`, [sem])))) === null, 'empresário cria a ficha do artista sem e-mail');
const ctS = await ct(sem);
await como(emp, () => q(`select contrato_salvar_dados($1, '{"cpf":"529.982.247-25"}')`, [ctS])); await como(emp, () => q(`select contrato_li_ate_o_fim($1)`, [ctS]));
ok((await tenta(() => como(emp, async () => q(`select assinar_contrato($1, 'Fulano Empresário', $2)`, [ctS, await hashDe(ctS)])))) === null, 'empresário assina pelo artista sem e-mail');

// ---------- 7. proposta de ficha e desligar ----------
const pr = (await como(isa, () => q(`insert into propostas_atualizacao (alvo_tipo, alvo_user, campos, motivo) values ('artista', $1, '{"cidade_base":"Recife/PE"}', 'teste') returning id`, [artC]))).rows[0].id;
ok((await linhas(emp, `select id from propostas_atualizacao`)).length === 1, 'empresário vê a proposta da Agenda para o artista dele');
ok((await tenta(() => como(emp, () => q(`select responder_proposta($1, false)`, [pr])))) === null, 'empresário responde a proposta pelo artista');
await como(isa, () => q(`delete from empresario_artistas where artista = $1`, [artA]));
ok((await linhas(emp, `select id from inscricoes_artistas where user_id = $1`, [artA])).length === 0, 'desligado pela Agenda, o empresário perde o acesso ao artista na hora');
ok((await linhas(emp, `select id from contratos where user_id = $1`, [artA])).length === 0, '…e aos contratos dele');
// E-mail do empresário desconfirmado (ex.: troca de e-mail pendente): perde o acesso.
await q(`update auth.users set email_confirmed_at = null where id = $1`, [emp]);
ok((await linhas(emp, `select id from inscricoes_artistas`)).length === 0, 'sem e-mail confirmado o empresário não lê nenhum artista');
