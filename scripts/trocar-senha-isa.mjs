// Troca a senha da conta da Isa (Agenda) nos dois bancos, a pedido da Marina (21/12/2026, o "Esqueci a senha" não chegou).
// A senha NUNCA fica no repositório nem no log: vem do segredo ISA_SENHA_NOVA do GitHub, mascarado na execução.
// A conta é achada pelo perfil (área Agenda e nome começando com "Isa"); se não for exatamente uma, não faz nada.
import { readFile } from 'node:fs/promises';
const tok = process.env.SUPABASE_ACCESS_TOKEN, senha = process.env.ISA_SENHA_NOVA || '';
const out = [];
const fim = async () => { const { writeFile } = await import('node:fs/promises'); await writeFile('/tmp/senha.txt', out.join('\n') + `\nem ${new Date().toISOString().slice(0, 19)}Z\n`); };
if (!tok) { out.push('FALHA: falta SUPABASE_ACCESS_TOKEN'); await fim(); process.exit(0); }
if (senha.length < 8) { out.push('ESPERANDO: crie o segredo ISA_SENHA_NOVA no GitHub (Settings › Secrets › Actions) e rode de novo'); await fim(); process.exit(0); }
console.log(`::add-mask::${senha}`);
const lit = (s) => "'" + String(s).replace(/'/g, "''") + "'";
const refDe = async (arq) => (await readFile(new URL(`../src/${arq}`, import.meta.url), 'utf8')).match(/https:\/\/([a-z0-9]+)\.supabase\.co/)?.[1];
const alvos = [['homolog', await refDe('config.js')], ['produção', await refDe('config.prd.js')]];
for (const [nome, ref] of alvos) {
  const sql = async (query) => { const r = await fetch(`https://api.supabase.com/v1/projects/${ref}/database/query`, { method: 'POST', headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ query }) }); if (!r.ok) throw new Error(`SQL ${r.status}`); return r.json(); };
  try {
    const ids = await sql(`select p.id from perfis p where p.tipo = 'equipe' and 'agenda' = any(p.areas) and p.nome ilike 'isa%'`);
    if (ids.length !== 1) { out.push(`${nome}: ${ids.length} contas encontradas (esperava 1): nada mudou`); continue; }
    const r = await sql(`update auth.users set encrypted_password = extensions.crypt(${lit(senha)}, extensions.gen_salt('bf')), updated_at = now()
      where id = ${lit(ids[0].id)} returning id`);
    await sql(`update perfis set senha_definida = true where id = ${lit(ids[0].id)}`).catch(() => {});
    out.push(`${nome}: ${r.length ? 'senha da Isa trocada' : 'conta sem login: nada mudou'}`);
  } catch (e) { out.push(`${nome}: falhou (${String(e.message).slice(0, 30)})`); }
}
await fim();
