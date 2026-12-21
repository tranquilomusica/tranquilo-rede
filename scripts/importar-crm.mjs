// Importa a base Oportunidades do Notion (Copiloto Comercial) para o CRM de artistas oficial do portal (v49, 21/12/2026).
// Só lê o Notion e só ACRESCENTA no portal: quem já está no CRM (mesmo notion_id ou mesmo nome) não é tocado, porque a partir
// da importação o portal é a base oficial. Roda no homolog e na produção.
// Também roda em todo push deste arquivo (ex.: depois de liberar a base no Notion, 21/12/2026).
// O repositório é público: nenhuma oportunidade fica no código e o log só tem contagens (nunca nome de artista).
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { consultarTudo, valor } from './dados.mjs';
const env = process.env, SB = env.SUPABASE_ACCESS_TOKEN, NT = env.NOTION_TOKEN;
const OPORTUNIDADES_DS = '42b83bbf-4e84-819d-b8e8-000bb73fdc27';
const res = [];
const fim = async (txt) => { res.push(txt); console.log(txt); await (await import('node:fs/promises')).writeFile('crm.txt', res.join('\n') + '\n'); };
if (!SB) { await fim('sem SUPABASE_ACCESS_TOKEN: nada a fazer'); process.exit(0); }
if (!NT) { await fim('sem NOTION_TOKEN: nada a fazer'); process.exit(0); }
const ctx = { window: {} }; vm.createContext(ctx); vm.runInContext(await readFile(new URL('../src/reunioes.js', import.meta.url), 'utf8'), ctx);
const R = ctx.window.TQReunioes;
const refDe = async (arq) => ((await readFile(new URL(`../src/${arq}`, import.meta.url), 'utf8')).match(/https:\/\/([a-z0-9]+)\.supabase\.co/) || [])[1];
const alvos = [['homolog', await refDe('config.js')], ['produção', await refDe('config.prd.js')]].filter(([, r]) => r);
const lit = (s) => (s == null || s === '' ? 'null' : `'${String(s).replace(/'/g, "''")}'`);

let linhas;
try { linhas = await consultarTudo(NT, OPORTUNIDADES_DS); }
catch (e) {
  await fim(e.status === 404 || e.status === 403 ? 'notion: SEM ACESSO à base Oportunidades. No Notion: abra a base › ••• › Conexões › adicione a integração "Portal da Rede – Candidatas".' : `notion: falhou (${e.status || 'rede'})`);
  process.exit(0);
}
const ops = linhas.map((p) => {
  const v = (k) => valor(p.properties?.[k]);
  const est = v('Estágio') || 'Proposta';
  const artista = String(v('Artista') || String(v('Oportunidade') || '').split(' — ')[0] || '').trim().slice(0, 200);
  const data = v('Data da próxima ação');
  return { notion_id: p.id, artista, etapa: R.DO_NOTION[est] || 'abordagem', conferir: R.CONFERIR_NOTION[est] || null,
    cidades: String(v('Cidades de interesse') || '').slice(0, 1000), interlocutor: R.semContato(String(v('Interlocutor') || '')).slice(0, 200),
    proxima_acao: String(v('Próxima ação') || '').slice(0, 300), proxima_data: typeof data === 'string' ? data.slice(0, 10) : (data?.start || '').slice(0, 10),
    notas: R.semContato([v('Fatos verificados'), v('Objetivo do artista') && `Objetivo: ${v('Objetivo do artista')}`, v('Compromissos') && `Combinados: ${v('Compromissos')}`].filter(Boolean).join('\n')).slice(0, 4000),
    motivo: est === 'Perdido' || est === 'Pausado' ? 'Importado do Notion (motivo não registrado)' : null };
}).filter((o) => o.artista);
await fim(`notion: ${ops.length} oportunidades lidas`);

for (const [nome, ref] of alvos) {
  const sql = async (query) => { const r = await fetch(`https://api.supabase.com/v1/projects/${ref}/database/query`, { method: 'POST', headers: { Authorization: `Bearer ${SB}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ query }) }); if (!r.ok) throw new Error(`SQL ${r.status}`); return r.json(); };
  try {
    const [t] = await sql(`select to_regclass('public.crm_artistas') is not null as existe`);
    if (!t?.existe) { await fim(`${nome}: tabela ainda não existe (rode o aplicar-schema)`); continue; }
    let novos = 0;
    for (const o of ops) {
      const r = await sql(`insert into crm_artistas (artista, etapa, cidades, interlocutor, proxima_acao, proxima_data, motivo_perda, notas, conferir, origem, notion_id)
        select ${lit(o.artista)}, ${lit(o.etapa)}, ${lit(o.cidades)}, ${lit(o.interlocutor)}, ${lit(o.proxima_acao)}, ${o.proxima_data ? lit(o.proxima_data) + '::date' : 'null'}, ${lit(o.motivo)}, ${lit(o.notas)}, ${lit(o.conferir)}, 'notion', ${lit(o.notion_id)}
        where not exists (select 1 from crm_artistas where notion_id = ${lit(o.notion_id)} or lower(trim(artista)) = lower(trim(${lit(o.artista)})))
        returning id`);
      novos += r.length;
    }
    // v50 (roteiro V7): quem veio do Notion e ninguém mexeu ainda (só a entrada no histórico) ganha a etapa nova, mais fiel
    // ao estágio do Notion. Depois que a Isa salva, o portal manda e a importação não toca mais.
    let ajustados = 0;
    const [v7] = await sql(`select exists (select 1 from information_schema.columns where table_name = 'crm_artistas' and column_name = 'objecao') as ok`);
    if (v7?.ok) for (const o of ops) {
      const r = await sql(`update crm_artistas c set etapa = ${lit(o.etapa)}, conferir = ${lit(o.conferir)}
        where c.notion_id = ${lit(o.notion_id)} and c.etapa <> ${lit(o.etapa)} and c.atualizado_por is null
          and (select count(*) from crm_etapas_log l where l.artista_id = c.id and l.por is not null) = 0
        returning c.id`);
      ajustados += r.length;
    }
    const [c] = await sql(`select count(*)::int as n from crm_artistas`);
    await fim(`${nome}: ${novos} importados agora · ${ajustados} passados para as etapas do roteiro · ${c.n} artistas no CRM`);
  } catch (e) { await fim(`${nome}: banco indisponível (${String(e.message).slice(0, 40)})`); }
}
