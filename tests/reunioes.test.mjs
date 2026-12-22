// v46: reuniões comerciais (ideia do Thales, 18/12/2026). Regras no banco (PGlite com o supabase/schema.sql) e o módulo
// compartilhado src/reunioes.js (leitura por regras, limpeza do que a IA devolve, funil de artistas).
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
const ok = (c, m) => { console.log((c ? 'OK   ' : 'FALHA') + ' ' + m); if (!c) process.exitCode = 1; };
const ctx = { window: {} }; vm.createContext(ctx); vm.runInContext(readFileSync(new URL('../src/reunioes.js', import.meta.url), 'utf8'), ctx);
const R = ctx.window.TQReunioes;

// --- módulo ---
ok(R.ESQUEMA.required.length === Object.keys(R.ESQUEMA.properties).length && R.ESQUEMA.additionalProperties === false, 'formato da IA: todo campo obrigatório e nada além (saída estruturada)');
ok(JSON.stringify(R.ESQUEMA.properties.etapa.enum) === JSON.stringify(R.CHAVES), 'a IA só pode escolher etapas do CRM');
// Chaves do funil (Thales, 21/12): 5 fases, cada etapa ativa em exatamente uma; perdido e pausado ficam fora.
{ const ativas = R.ETAPAS.map(([k]) => k).filter((k) => !['perdido', 'pausado'].includes(k));
  ok(R.FASES.length === 5 && ativas.every((k) => R.FASES.filter(([, , ks]) => ks.includes(k)).length === 1), 'funil: toda etapa ativa cai em uma fase só');
  const F = R.fases(['nao_iniciado', 'abordagem', 'abordagem', 'simulacao', 'apresentacao', 'proposta', 'agenda', 'fechado', 'perdido', 'pausado'].map((etapa) => ({ etapa })));
  const l = Object.fromEntries(F.linhas.map((x) => [x.f, x]));
  ok(F.total === 8 && F.fora.length === 2 && l.qualificacao.quem.length === 2 && l.ganho.quem.length === 2, 'funil: conta quem está em cada fase e deixa perdido e pausado de fora');
  ok(l.qualificacao.chegaram === 5 && l.interessado.chegaram === 3 && Math.round(l.ganho.passagem * 100) === 67, 'funil: quem chegou até a fase e a passagem entre fases'); }
const n = R.normalizar({ etapa: 'inventada', proxima_data: '2026-02-30', resumo: 'me liga 81 99999-1234 ou a@b.com', faltou_perguntar: ['cidades', '', 3] });
ok(n.etapa === 'abordagem' && n.proxima_data === '' && !/9999|@/.test(n.resumo), 'leitura da IA é limpa: etapa inválida, data impossível e contatos saem');
ok(R.normalizar({ etapa: 'proposta', proxima_data: '2027-01-15' }).proxima_data === '2027-01-15', 'data válida passa');
const rg = R.porRegras('Conversamos sobre o modelo econômico. Ele quer tocar em Recife e Salvador em março, cachê com divisão de bilheteria. Banda completa.');
ok(rg.origem === 'regras' && rg.faltou_perguntar.includes('Próximo passo combinado com data') && !rg.faltou_perguntar.includes('Em quais cidades quer tocar'), 'sem IA: o checklist mostra só o que não apareceu na conversa');
ok(R.porRegras('Pauta interna: as etapas do CRM são Não iniciados, Iniciados, Interessados, Ganho comercial e Contrato assinado. Janeiro tem 20 datas confirmadas.').etapa === 'abordagem', 'sem IA: citar o nome de uma etapa não move o artista para ela');
ok(R.porRegras('Artista: já assinei o contrato e mandei de volta ontem, tudo certo para começar a turnê.').etapa === 'fechado', 'sem IA: contrato assinado só quando a pessoa diz que assinou');
const f = R.funil([
  { artista: 'Maglore', status: 'aprovada', etapa_final: 'abordagem', dia: '2026-12-01' },
  { artista: 'maglore', status: 'aprovada', etapa_final: 'proposta', dia: '2026-12-10' },
  { artista: 'Dani Black', status: 'lida', etapa_final: 'agenda', dia: '2026-12-11' },
]);
const cont = Object.fromEntries(f.map((e) => [e.etapa, e.artistas.length]));
ok(cont.proposta === 1 && cont.abordagem === 0 && cont.agenda === 0, 'funil: vale a reunião aprovada mais recente de cada artista; não aprovada não conta');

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
const TR = 'Isa: oi, tudo bem? Hoje a ideia é apresentar o modelo econômico do Tranquilo. Artista: li o documento e quero seguir.';
const cria = (uid, extra = {}) => tenta(() => como(uid, () => q(`insert into reunioes_comerciais (artista, dia, transcricao, status, leitura) values ($1, $2, $3, $4, $5)`,
  [extra.artista || 'Maglore', extra.dia || '2026-12-17', extra.tr ?? TR, extra.status || 'aguardando', extra.leitura || null])));
ok((await cria(isa)) === null, 'Agenda registra a reunião');
ok((await cria(adm, { artista: 'Dani Black' })) === null, 'administração registra');
ok(!!(await cria(gui)) && !!(await cria(bruno)) && !!(await cria(art)), 'Operações, Marketing e artista não registram');
ok(!!(await cria(isa, { tr: 'curta demais' })), 'transcrição curta é recusada');
ok(!!(await cria(isa, { dia: '2099-01-01' })), 'reunião no futuro é recusada');
await cria(isa, { artista: 'Teste', status: 'aprovada', leitura: '{"etapa":"agenda"}' });
const [t1] = (await q(`select * from reunioes_comerciais where artista = 'Teste'`)).rows;
ok(t1.status === 'aguardando' && t1.leitura === null && t1.criado_por === isa, 'quem registra não escolhe status nem leitura: entra aguardando');
const ve = async (uid) => (await como(uid, () => q(`select id from reunioes_comerciais`))).rows.length;
ok((await ve(isa)) === 3 && (await ve(adm)) === 3, 'Agenda e administração veem as reuniões');
ok((await ve(gui)) === 0 && (await ve(bruno)) === 0 && (await ve(art)) === 0, 'Operações, Marketing e artista não veem as transcrições');

const [m1] = (await q(`select id from reunioes_comerciais where artista = 'Maglore'`)).rows.map((x) => x.id);
const muda = (uid, sets) => tenta(() => como(uid, async () => { const r = await q(`update reunioes_comerciais set ${sets} where id = $1 returning id`, [m1]); if (!r.rows.length) throw new Error('nenhuma linha'); }));
ok(!!(await muda(isa, `leitura = '{"etapa":"agenda"}'`)), 'pessoa não escreve a leitura da IA');
ok(!!(await muda(isa, `status = 'lida'`)), 'pessoa não marca como lida (é do leitor automático)');
// O leitor automático roda sem usuário (como a API de gestão do Supabase).
await q(`update reunioes_comerciais set leitura = '{"etapa":"proposta"}', lida_em = now(), status = 'lida', tentativas = tentativas + 1, etapa_final = 'proposta' where id = $1`, [m1]);
const [l1] = (await q(`select * from reunioes_comerciais where id = $1`, [m1])).rows;
ok(l1.status === 'lida' && l1.leitura.etapa === 'proposta' && l1.aprovado_por === null, 'leitor grava a leitura; nada fica aprovado sozinho');
ok(!!(await muda(gui, `status = 'aprovada'`)), 'Operações não aprova');
ok(!!(await muda(isa, `status = 'aprovada', etapa_final = null`)), 'não aprova sem etapa');
ok(!!(await muda(isa, `status = 'aprovada', etapa_final = 'perdido', motivo_perda = null`)), 'perdido exige motivo');
ok((await muda(isa, `status = 'aprovada', etapa_final = 'proposta', proxima_acao = 'Mandar rota de março', proxima_data = '2026-12-22'`)) === null, 'Agenda aprova');
const [a1] = (await q(`select * from reunioes_comerciais where id = $1`, [m1])).rows;
ok(a1.status === 'aprovada' && a1.aprovado_por === isa && a1.aprovado_em, 'banco carimba quem aprovou e quando');
ok(!!(await muda(isa, `transcricao = transcricao || ' mais'`)), 'reunião aprovada não muda a transcrição');
const apaga = (uid, id) => tenta(() => como(uid, async () => { const r = await q(`delete from reunioes_comerciais where id = $1 returning id`, [id]); if (!r.rows.length) throw new Error('nada apagado'); }));
ok(!!(await apaga(isa, m1)), 'reunião aprovada não se apaga');
ok((await muda(isa, `status = 'lida'`)) === null, 'Agenda reabre a aprovada para mudar');
const [r1] = (await q(`select * from reunioes_comerciais where id = $1`, [m1])).rows;
ok(r1.aprovado_por === null && r1.leitura.etapa === 'proposta', 'reabrir limpa a aprovação e mantém a leitura');
ok((await muda(isa, `status = 'aguardando'`)) === null, 'Agenda pede nova leitura');
const [n1] = (await q(`select * from reunioes_comerciais where id = $1`, [m1])).rows;
ok(n1.status === 'aguardando' && n1.leitura === null && n1.tentativas === 0, 'nova leitura limpa a anterior e volta para a fila');
const [d1] = (await q(`select id from reunioes_comerciais where artista = 'Dani Black'`)).rows.map((x) => x.id);
ok(!!(await apaga(isa, d1)) && (await apaga(adm, d1)) === null, 'só quem registrou (ou a administração) apaga');
ok((await apaga(isa, m1)) === null, 'quem registrou apaga a que não está aprovada');

// --- v48: conversa de WhatsApp e trava de acordo fora do padrão (Thales e Isa, 18/12/2026) ---
{
  const z = R.limparWhatsApp('[18/12/2026, 15:29:10] Isa: oi, tudo bem?\n[18/12/2026, 15:30:00] +55 11 91234-5678: tudo! queria cachê fixo de 3 mil\ne passagem pra banda\n18/12/2026 15:31 - Isa: <Mídia oculta>\n18/12/2026 15:32 - Isa: vou ver com o time');
  ok(z.ehWhatsApp && z.mensagens === 4, 'reconhece conversa exportada (iPhone e Android)');
  ok(!/91234|15:29|Mídia oculta/.test(z.texto) && /\[telefone\]: tudo!/.test(z.texto) && /passagem pra banda/.test(z.texto), 'tira hora, telefone e mídia; mantém mensagem de várias linhas');
  ok(!R.limparWhatsApp('Reunião com a banda sobre datas de março e o modelo econômico.').ehWhatsApp, 'texto comum não vira WhatsApp');
  const fp = R.porRegras(z.texto).fora_do_padrao.map((x) => x.ponto);
  ok(fp.includes('Cachê fixo ou garantia mínima') && fp.includes('Logística ou custo fora do combinado'), `regras acham cachê fixo e passagem (veio ${fp})`);
  ok(R.porRegras('Conversamos sobre o modelo, divisão da bilheteria normal, voz e violão, datas em março. Vou mandar o documento.').fora_do_padrao.length === 0, 'conversa dentro do padrão não acusa nada');
  ok(R.precisaAlinhar({ fora_do_padrao: [{ ponto: 'x' }] }, 'agenda') && !R.precisaAlinhar({ fora_do_padrao: [{ ponto: 'x' }] }, 'proposta') && !R.precisaAlinhar({ fora_do_padrao: [] }, 'fechado'), 'trava só ao fechar com ponto fora do padrão');
  const n = R.normalizar({ etapa: 'abordagem', fora_do_padrao: [{ ponto: 'Cachê fixo', trecho: 'me liga 11 91234-5678' }, { trecho: 'sem ponto' }, 'lixo'] }, 'ia');
  ok(n.fora_do_padrao.length === 1 && /\[telefone\]/.test(n.fora_do_padrao[0].trecho), 'limpa o que a IA devolve e mascara contato');
  ok(R.ESQUEMA.required.includes('fora_do_padrao'), 'a IA sempre devolve a lista (mesmo vazia)');

  const [m2] = (await como(isa, () => q(`insert into reunioes_comerciais (artista, transcricao, fonte) values ('Trava', repeat('conversa de whatsapp ', 5), 'whatsapp') returning id`))).rows.map((x) => x.id);
  ok(!!m2, 'Agenda registra conversa de WhatsApp');
  await q(`update reunioes_comerciais set leitura = '{"etapa":"agenda","fora_do_padrao":[{"ponto":"Cachê fixo","trecho":"x"}]}', status = 'lida', lida_em = now() where id = $1`, [m2]);
  const muda2 = (sets) => tenta(() => como(isa, async () => { const r = await q(`update reunioes_comerciais set ${sets} where id = $1 returning id`, [m2]); if (!r.rows.length) throw new Error('nenhuma linha'); }));
  ok(/fora do padrão/i.test(String(await muda2(`status = 'aprovada', etapa_final = 'agenda'`))), 'banco trava fechar acordo fora do padrão sem alinhamento');
  ok((await muda2(`status = 'aprovada', etapa_final = 'proposta'`)) === null, 'etapas antes do fechamento não travam');
  ok((await muda2(`status = 'lida'`)) === null && (await muda2(`status = 'aprovada', etapa_final = 'agenda', alinhado = 'Thales, 18/12'`)) === null, 'com o alinhamento registrado, fecha');
  ok(!!(await tenta(() => como(isa, () => q(`insert into reunioes_comerciais (artista, transcricao, fonte) values ('X', repeat('a', 60), 'email')`)))), 'fonte só reunião ou WhatsApp');
}
