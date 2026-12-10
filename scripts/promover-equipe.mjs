// Dá área de equipe a uma conta que já existe, nos dois bancos (homolog e produção), sem e-mail no repositório.
// Lê .github/promover-equipe.txt: uma linha por conta, "<sha256 do e-mail em minúsculas> <área>[,<área>]".
// Pedido da Marina (02/12/2026): Marcella com o mesmo acesso do Bruno (Marketing). O log só mostra contagens.
// 09/12/2026: a Zerrinha entrou por uma segunda conta (e-mail com um L só), criada pelo cadastro aberto como artista: a mesma área.
// LEMBRAR: Marcella Bezerra (a Zerrinha) e Bruno têm sempre os mesmos acessos (Marketing). Mudou um, muda o outro.
// 10/12/2026: se a conta existe em produção e falta em homolog, ela é criada em homolog com convite por e-mail.
//   O e-mail sai de produção só na memória da execução, mascarado (::add-mask::), e nunca vai para log nem arquivo.
import { readFile } from 'node:fs/promises';

const tok = process.env.SUPABASE_ACCESS_TOKEN;
if (!tok) { console.error('::error::Falta SUPABASE_ACCESS_TOKEN.'); process.exit(1); }
const AREAS = ['operacoes', 'agenda', 'marketing'];
const linhas = (await readFile(new URL('../.github/promover-equipe.txt', import.meta.url), 'utf8')).split('\n')
  // Terceiro campo opcional (09/12/2026): o nome que aparece no portal, quando a conta nasceu com um nome errado.
  .map((l) => { const [h, a, ...n] = l.trim().split(/\s+/); return [h, a, n.join(' ').replace(/[^\p{L}\p{N} .'-]/gu, '').slice(0, 80)]; })
  .filter(([h, a]) => /^[0-9a-f]{64}$/.test(h || '') && a && a.split(',').every((x) => AREAS.includes(x)));
const refDe = async (arq) => (await readFile(new URL(`../src/${arq}`, import.meta.url), 'utf8')).match(/https:\/\/([a-z0-9]+)\.supabase\.co/)?.[1];
let falhou = false;
const sql = async (ref, query) => {
  const r = await fetch(`https://api.supabase.com/v1/projects/${ref}/database/query`, { method: 'POST', headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ query }) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json();
};
const semEmail = (t) => String(t).replace(/[^\s@"']+@[^\s@"']+/g, '[e-mail]').slice(0, 200);
const REF_PRD = await refDe('config.prd.js'), SITE_HOMOLOG = 'https://rede.tranquilomusica.com.br/homolog/';
// Cria em homolog a conta que só existe em produção (mesmo e-mail), com convite. Devolve um texto curto para o log.
async function copiarParaHomolog(ref, h, nome) {
  const [st] = await sql(ref, `select (invited_at is not null) convidada, (email_confirmed_at is not null) confirmada, (last_sign_in_at is not null) entrou
    from auth.users where encode(extensions.digest(lower(email), 'sha256'), 'hex') = '${h}' limit 1`);
  if (st) return st.entrou ? null : `existe em homolog, ainda sem entrar (${st.convidada ? 'convite enviado' : st.confirmada ? 'criada sem convite: entrar por "Esqueci a senha"' : 'e-mail não confirmado'})`;
  const email = (await sql(REF_PRD, `select lower(email) e from auth.users where encode(extensions.digest(lower(email), 'sha256'), 'hex') = '${h}' limit 1`))[0]?.e;
  if (!email) return 'sem conta em produção para copiar';
  console.log(`::add-mask::${email}`);
  const chaves = await (await fetch(`https://api.supabase.com/v1/projects/${ref}/api-keys?reveal=true`, { headers: { Authorization: `Bearer ${tok}` } })).json();
  const serv = (chaves.find?.((k) => k.type === 'secret') || chaves.find?.((k) => k.name === 'service_role'))?.api_key;
  if (!serv) return 'sem chave de serviço de homolog'; console.log(`::add-mask::${serv}`);
  const SB = `https://${ref}.supabase.co`, H = { apikey: serv, Authorization: `Bearer ${serv}`, 'Content-Type': 'application/json' };
  const meta = { nome: nome || '', tipo: 'equipe' };
  const c = await fetch(`${SB}/auth/v1/invite?redirect_to=${encodeURIComponent(SITE_HOMOLOG)}`, { method: 'POST', headers: H, body: JSON.stringify({ email, data: meta }) });
  if (c.ok) return 'criada em homolog, convite enviado por e-mail';
  // Sem envio de e-mail em homolog: cria a conta confirmada; ela entra por "Esqueci a senha" ou pelo link que a equipe manda.
  const u = await fetch(`${SB}/auth/v1/admin/users`, { method: 'POST', headers: H, body: JSON.stringify({ email, email_confirm: true, user_metadata: meta }) });
  return u.ok ? `criada em homolog sem convite (convite deu HTTP ${c.status}); entrar por "Esqueci a senha"` : `não deu para criar em homolog (HTTP ${c.status}/${u.status}: ${semEmail(await u.text())})`;
}
for (const [rot, arq] of [['homolog', 'config.js'], ['produção', 'config.prd.js']]) {
  const ref = await refDe(arq);
  for (const [h, a, nome] of linhas) {
    if (rot === 'homolog') {
      try { const m = await copiarParaHomolog(ref, h, nome); if (m) console.log(`INFO  homolog: conta ${h.slice(0, 8)}… ${m}`); }
      catch (e) { console.log(`INFO  homolog: conta ${h.slice(0, 8)}… não copiada (${semEmail(e.message)})`); }
    }
    const q = `begin; select set_config('tq.sistema', '1', true);
      update perfis p set tipo = 'equipe'::tipo_perfil, areas = '{${a}}'${nome ? `, nome = '${nome.replace(/'/g, "''")}'` : ''} from auth.users u
       where u.id = p.id and encode(extensions.digest(lower(u.email), 'sha256'), 'hex') = '${h}' and p.tipo <> 'adm';
      ${nome ? `update auth.users u set raw_user_meta_data = coalesce(raw_user_meta_data, '{}'::jsonb) || jsonb_build_object('nome', '${nome.replace(/'/g, "''")}')
       where encode(extensions.digest(lower(u.email), 'sha256'), 'hex') = '${h}';` : ''}
      commit;
      select count(*)::int n from perfis p join auth.users u on u.id = p.id
       where encode(extensions.digest(lower(u.email), 'sha256'), 'hex') = '${h}' and p.tipo = 'equipe' and p.areas = '{${a}}'${nome ? ` and p.nome = '${nome.replace(/'/g, "''")}'` : ''};`;
    const r = await fetch(`https://api.supabase.com/v1/projects/${ref}/database/query`, { method: 'POST', headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ query: q }) });
    const t = await r.text();
    if (!r.ok) { falhou = true; console.log(`FALHA ${rot}: HTTP ${r.status} ${t.replace(/[^\s@"']+@[^\s@"']+/g, '[e-mail]').slice(0, 200)}`); continue; }
    const n = JSON.parse(t).at?.(-1)?.n ?? JSON.parse(t)[0]?.n;
    if (n !== 1) falhou = true;
    console.log(`${n === 1 ? 'OK   ' : 'FALHA'} ${rot}: conta ${h.slice(0, 8)}… com ${a}${nome ? ` e nome "${nome}"` : ''} (${n ?? 0})`);
  }
}
if (falhou) process.exit(1);
