// Troca a senha da conta da Isa (Agenda) e/ou da Marina (administração) nos dois bancos, a pedido da Marina (21/12/2026, o "Esqueci a senha" não chegou).
// A senha NUNCA fica no repositório nem no log: vem do segredo ISA_SENHA_NOVA do GitHub, mascarado na execução.
// A conta é achada pelo perfil (área Agenda e nome começando com "Isa"); se não for exatamente uma, não faz nada.
import { readFile } from 'node:fs/promises';
const tok = process.env.SUPABASE_ACCESS_TOKEN, senha = process.env.SENHA_NOVA || process.env.ISA_SENHA_NOVA || '';
// Quem: isa (Agenda, nome Isa…) e/ou marina (administração, nome Marina…). Padrão: as duas (pedido da Marina, 21/12).
const QUEM = String(process.env.QUEM || 'isa,marina').split(',').map((x) => x.trim().toLowerCase()).filter((x) => ['isa', 'marina'].includes(x));
const FILTRO = { isa: `p.tipo = 'equipe' and p.nome ilike 'isa%'`, marina: `p.tipo = 'adm' and p.nome ilike 'marina%'` };
const out = [];
const fim = async () => { const { writeFile } = await import('node:fs/promises'); await writeFile('/tmp/senha.txt', out.join('\n') + `\nem ${new Date().toISOString().slice(0, 19)}Z\n`); };
if (!tok) { out.push('FALHA: falta SUPABASE_ACCESS_TOKEN'); await fim(); process.exit(0); }
if (senha.length < 8) out.push('senha: sem o segredo SENHA_NOVA, a senha não muda (o resto roda)');
else console.log(`::add-mask::${senha}`);
const lit = (s) => "'" + String(s).replace(/'/g, "''") + "'";
const refDe = async (arq) => (await readFile(new URL(`../src/${arq}`, import.meta.url), 'utf8')).match(/https:\/\/([a-z0-9]+)\.supabase\.co/)?.[1];
const alvos = [['homolog', await refDe('config.js')], ['produção', await refDe('config.prd.js')]];
for (const [nome, ref] of alvos) {
  const api = async (path, opt = {}) => { const r = await fetch(`https://api.supabase.com/v1/projects/${ref}${path}`, { ...opt, headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' } }); if (!r.ok) throw new Error(`${path.split('/')[1]} ${r.status}`); return r.status === 204 ? null : r.json(); };
  const sql = (query) => api('/database/query', { method: 'POST', body: JSON.stringify({ query }) });
  try {
    for (const q of QUEM) {
      const ids = await sql(`select p.id, coalesce(array_to_string(p.areas, ','), '') areas from perfis p where ${FILTRO[q]}`);
      if (ids.length !== 1) { out.push(`${nome} · ${q}: ${ids.length} contas encontradas (esperava 1): nada mudou`); continue; }
      const c = ids[0];
      // A Isa precisa da área Agenda para o CRM de artistas aparecer em Artistas.
      if (q === 'isa' && c.areas && !c.areas.split(',').includes('agenda')) { await sql(`update perfis set areas = array_append(areas, 'agenda') where id = ${lit(c.id)}`); out.push(`${nome} · isa: área Agenda adicionada (tinha: ${c.areas})`); }
      else out.push(`${nome} · ${q}: áreas ${c.areas || '(todas)'}`);
      // Conta presa sem confirmar o e-mail não entra nem recebe o link: confirma.
      const conf = await sql(`update auth.users set email_confirmed_at = now() where id = ${lit(c.id)} and email_confirmed_at is null returning id`);
      if (conf.length) out.push(`${nome} · ${q}: e-mail estava sem confirmar, confirmado`);
      if (senha.length >= 8) {
        const r = await sql(`update auth.users set encrypted_password = extensions.crypt(${lit(senha)}, extensions.gen_salt('bf')), updated_at = now() where id = ${lit(c.id)} returning id`);
        await sql(`update perfis set senha_definida = true where id = ${lit(c.id)}`).catch(() => {});
        out.push(`${nome} · ${q}: ${r.length ? 'senha trocada' : 'conta sem login: nada mudou'}`);
      }
    }
    // "Esqueci a senha": confere o envio de e-mail e o endereço de volta do link, e corrige o que trava.
    const a = await api('/config/auth');
    const lista = String(a.uri_allow_list || ''), rede = /rede\.tranquilomusica\.com\.br/.test(lista + ' ' + (a.site_url || ''));
    out.push(`${nome} · e-mail: ${a.smtp_host ? 'smtp próprio' : 'smtp PADRÃO do Supabase (só 2 por hora, só para a equipe do projeto)'} · limite ${a.rate_limit_email_sent ?? '?'}/h · intervalo ${a.smtp_max_frequency ?? '?'}s · link de volta para a rede: ${rede ? 'liberado' : 'NÃO liberado'}`);
    const patch = {};
    if (a.smtp_host && (a.rate_limit_email_sent ?? 0) < 60) patch.rate_limit_email_sent = 100;
    if ((a.smtp_max_frequency ?? 0) > 30) patch.smtp_max_frequency = 30;
    if (!rede) patch.uri_allow_list = [lista, 'https://rede.tranquilomusica.com.br/**'].filter(Boolean).join(',');
    if (Object.keys(patch).length) { await api('/config/auth', { method: 'PATCH', body: JSON.stringify(patch) }); out.push(`${nome} · e-mail corrigido: ${Object.keys(patch).join(', ')}`); }
    const ult = await sql(`select count(*)::int n from auth.audit_log_entries where created_at > now() - interval '3 hours' and payload->>'action' in ('user_recovery_requested','recovery_requested')`).catch(() => [{ n: '?' }]);
    out.push(`${nome} · pedidos de "Esqueci a senha" nas últimas 3h: ${ult[0]?.n ?? '?'}`);
  } catch (e) { out.push(`${nome}: falhou (${String(e.message).slice(0, 40)})`); }
}
await fim();
