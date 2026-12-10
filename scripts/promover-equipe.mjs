// Dá área de equipe a uma conta que já existe, nos dois bancos (homolog e produção), sem e-mail no repositório.
// Lê .github/promover-equipe.txt: uma linha por conta, "<sha256 do e-mail em minúsculas> <área>[,<área>]".
// Pedido da Marina (02/12/2026): Marcella com o mesmo acesso do Bruno (Marketing). O log só mostra contagens.
// 09/12/2026: a Zerrinha entrou por uma segunda conta (e-mail com um L só), criada pelo cadastro aberto como artista: a mesma área.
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
for (const [rot, arq] of [['homolog', 'config.js'], ['produção', 'config.prd.js']]) {
  const ref = await refDe(arq);
  for (const [h, a, nome] of linhas) {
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
