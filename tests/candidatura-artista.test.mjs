// "Seja artista de abertura" (10/12/2026): a régua A/B/C do navegador (src/candidatura-artista.js) é igual à do banco
// (pontuar_candidatura_artista); o envio público funciona sem conta, valida, limita abuso e só Agenda/Marketing/adm leem a fila.
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
const ctx = { window: {} }; vm.createContext(ctx); vm.runInContext(readFileSync(new URL('../src/candidatura-artista.js', import.meta.url), 'utf8'), ctx);
const C = ctx.window.TQCandArtista;
const db = new PGlite(); const q = (s, p) => db.query(s, p);
await db.exec(`create role anon nologin; create role authenticated nologin; create schema auth;
create table auth.users (id uuid primary key default gen_random_uuid(), email text, raw_user_meta_data jsonb, encrypted_password text default 'hash', email_confirmed_at timestamptz);
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('tq.uid', true), '')::uuid $$;
grant usage on schema auth to authenticated, anon; grant execute on function auth.uid() to authenticated, anon;`);
await db.exec(readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8'));
const ok = (c, m) => { console.log((c ? 'OK   ' : 'FALHA') + ' ' + m); if (!c) process.exitCode = 1; };
const tenta = async (fn) => { try { await fn(); return null; } catch (e) { return e.message; } };

const base = { nome_artistico: 'Luna Teste', cidade_uf: 'São Paulo/SP', generos: 'MPB, indie', nome: 'Luna', whatsapp: '11 98888-7777', email: 'Luna@Teste.com', quem: 'artista', privacidade: 'sim' };
const casos = [
  { ...base, formacao: 'duo', abertura: 'varias', publico: '150-500', video: 'https://youtu.be/x', spotify: 'https://open.spotify.com/artist/x', instagram: '@luna', cidades: ['São Paulo', 'Campinas'], datas: ['abc|12/01 · São Paulo'] },
  { ...base, cidade_uf: 'Maringá/PR', formacao: 'banda', abertura: 'nao', publico: 'comecando', instagram: '@banda', cidades: ['outra'] },
  { ...base, formacao: 'solo', abertura: 'algumas', publico: '50-150', cidades: ['Recife'] },
  { ...base, cidade_uf: 'florianopolis/sc', formacao: 'trio', abertura: 'algumas', publico: 'ate50', spotify: 'x', cidades: ['Florianópolis'], datas: ['a|b'] },
];
for (const [i, d] of casos.entries()) {
  const js = C.pontuar(d), sql = (await q(`select pontuar_candidatura_artista($1) r`, [d])).rows[0].r;
  ok(js.score === sql.score && js.faixa === sql.faixa && js.naRede === sql.rede && js.motivos.length === sql.motivos.length,
    `caso ${i + 1}: navegador e banco dão a mesma nota (${js.score} ${js.faixa} · banco ${sql.score} ${sql.faixa})`);
}
ok(C.pontuar(casos[0]).faixa === 'A' && C.pontuar(casos[1]).faixa === 'C', 'duo com vídeo e público na rede = A; banda começando fora da rede = C');
ok(C.pontuar(casos[2]).faixa === 'C' && C.pontuar(casos[2]).alertas.length === 1, 'sem nenhum link para ouvir vai para C, com alerta');
ok(C.faltando(casos[0]).length === 0, 'formulário completo: nada faltando');
ok(C.faltando(casos[2]).includes('Um link para ouvir'), 'pede pelo menos um link para ouvir');
ok(C.faltando({ ...casos[0], email: 'x@' }).includes('E-mail válido') && C.faltando({ ...casos[0], whatsapp: '9999' }).includes('WhatsApp com DDD'), 'e-mail e WhatsApp conferidos');
ok(C.faltando({ ...casos[0], cidades: [] }).includes('Cidades onde pode tocar'), 'pede as cidades');
ok(!!C.naBase({ instagram: 'https://instagram.com/Luna/' }, { fila: [{ nome: 'X', instagram: '@luna' }] }), 'já na base: acha pelo Instagram');
ok(!!C.naBase({ nome_artistico: 'Lúna Teste' }, { artistas: [{ nome: 'Luna Teste' }] }), 'já na base: acha pelo nome, sem acento');
ok(!C.naBase({ nome_artistico: 'Outra' }, { artistas: [{ nome: 'Luna Teste' }] }), 'nome diferente não é da base');

await db.exec(`set role anon`);
const r1 = (await q(`select enviar_candidatura_artista($1, $2) r`, [{ ...casos[0], lixo: 'x', score: 100 }, { utm_source: 'instagram', utm_campaign: 'aberturas', hack: 'x' }])).rows[0].r;
ok(r1.ok === true && !('score' in r1), 'sem conta: envia e recebe só "recebido" (a nota fica para a equipe)');
ok(/WhatsApp/.test(await tenta(() => q(`select enviar_candidatura_artista($1)`, [casos[0]])) || ''), 'mesmo WhatsApp em menos de 1 hora é recusado');
ok(/privacidade/.test(await tenta(() => q(`select enviar_candidatura_artista($1)`, [{ ...casos[1], whatsapp: '21 97777-6666', privacidade: '' }])) || ''), 'sem aceitar o aviso de privacidade, não envia');
ok(/link/.test(await tenta(() => q(`select enviar_candidatura_artista($1)`, [{ ...casos[2], whatsapp: '21 96666-5555' }])) || ''), 'sem link para ouvir, não envia');
ok(/Preencha/.test(await tenta(() => q(`select enviar_candidatura_artista($1)`, [{ privacidade: 'sim' }])) || ''), 'faltando o mínimo, não envia');
ok(!!(await tenta(() => q(`select * from candidaturas_artistas`))), 'sem conta não lê a fila');
ok(!!(await tenta(() => q(`select pontuar_candidatura_artista('{}')`))), 'sem conta não usa a régua direto');
await db.exec(`reset role`);
const linha = (await q(`select faixa, score, origem, dados from candidaturas_artistas`)).rows[0];
ok(linha.dados.email === 'luna@teste.com' && !('lixo' in linha.dados) && !('score' in linha.dados), 'grava só os campos do formulário e o e-mail em minúsculas');
ok(linha.faixa === 'A' && linha.origem.utm_source === 'instagram' && !('hack' in linha.origem), `gravou com nota e origem limpa (${linha.score} ${linha.faixa})`);

// Quem lê e quem trabalha a fila
const pessoa = async (tipo, areas) => {
  const id = (await q(`insert into auth.users (email, raw_user_meta_data, email_confirmed_at) values ('p' || gen_random_uuid() || '@x.com', $1, now()) returning id`, [{ tipo: 'artista', nome: 'P' }])).rows[0].id;
  if (tipo !== 'artista') await q(`update perfis set tipo = $2, areas = $3 where id = $1`, [id, tipo, areas || null]);
  return id;
};
const como = async (id, fn) => { await db.exec(`set role authenticated`); await q(`select set_config('tq.uid', $1, false)`, [id]); try { return await fn(); } finally { await db.exec(`reset role`); } };
const isa = await pessoa('equipe', ['agenda']), bruno = await pessoa('equipe', ['marketing']), gui = await pessoa('equipe', ['operacoes']), art = await pessoa('artista');
ok((await como(isa, () => q(`select id from candidaturas_artistas`))).rows.length === 1, 'Agenda (Isa) lê a fila');
ok((await como(bruno, () => q(`select id from candidaturas_artistas`))).rows.length === 1, 'Marketing (Bruno) acompanha a fila');
ok((await como(gui, () => q(`select id from candidaturas_artistas`))).rows.length === 0, 'Operações não vê a fila de artistas');
ok((await como(art, () => q(`select id from candidaturas_artistas`))).rows.length === 0, 'artista não vê a fila');
await como(isa, () => q(`update candidaturas_artistas set status = 'chamar', nota = 'ouvir', score = 1, dados = '{}'`));
const depois = (await q(`select status, nota, score, dados from candidaturas_artistas`)).rows[0];
ok(depois.status === 'chamar' && depois.nota === 'ouvir' && depois.score === linha.score && depois.dados.nome_artistico === 'Luna Teste', 'Agenda muda status e nota; nota e resposta originais ficam');
await como(bruno, () => q(`update candidaturas_artistas set status = 'nao_agora'`));
ok((await q(`select status from candidaturas_artistas`)).rows[0].status === 'chamar', 'Marketing só lê: não muda o status');
