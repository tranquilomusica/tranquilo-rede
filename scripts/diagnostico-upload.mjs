// Diagnóstico do envio de arquivos da ficha (rider, fotos) — Isa, 10/12/2026: artistas recebem
// "o servidor recusou e nada foi salvo" ao enviar rider e fotos. Para homolog e produção:
// confere a pasta "materiais" e as políticas, lê os erros recentes do diário (sem e-mail, sem id de pessoa) e faz um
// envio REAL com uma conta de artista temporária (e-mail .invalid, senha aleatória que nunca aparece), que é apagada no fim.
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
const tok = process.env.SUPABASE_ACCESS_TOKEN;
const linhas = []; const diz = (s) => { linhas.push(String(s).replace(/[^\s@"]+@[^\s@"]+/g, '[e-mail]')); };
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

for (const alvo of ['homolog', 'prd']) {
  const cfg = await readFile(new URL(alvo === 'prd' ? '../src/config.prd.js' : '../src/config.js', import.meta.url), 'utf8');
  const ref = cfg.match(/https:\/\/([a-z0-9]+)\.supabase\.co/)[1], SB = `https://${ref}.supabase.co`;
  const anon = cfg.match(/supabaseAnonKey:\s*"([^"]+)"/)[1];
  const sql = async (query) => { const r = await fetch(`https://api.supabase.com/v1/projects/${ref}/database/query`, { method: 'POST', headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ query }) }); const t = await r.text(); if (!r.ok) throw new Error(`SQL ${r.status}: ${t.slice(0, 300)}`); return JSON.parse(t); };
  diz(`\n===== ${alvo} =====`);
  let uid = null, serv = null;
  try {
    const chaves = await (await fetch(`https://api.supabase.com/v1/projects/${ref}/api-keys?reveal=true`, { headers: { Authorization: `Bearer ${tok}` } })).json();
    serv = (chaves.find?.((k) => k.type === 'secret') || chaves.find?.((k) => k.name === 'service_role'))?.api_key; console.log(`::add-mask::${serv}`);
    diz('pasta: ' + JSON.stringify(await sql(`select id, public, file_size_limit, allowed_mime_types from storage.buckets where id = 'materiais'`)));
    diz('políticas: ' + JSON.stringify(await sql(`select policyname, cmd, roles, coalesce(with_check, qual) as regra from pg_policies where schemaname = 'storage' and tablename = 'objects'`)));
    diz('arquivos na pasta (ficha/contrato/datas): ' + JSON.stringify(await sql(`select case when name ~ '/ficha_' then split_part(name, '/', 2) when name ~ '/contrato_' then 'contratos' else 'datas' end as sub, count(*) from storage.objects where bucket_id = 'materiais' group by 1`)));
    // Só contagens (repositório público): nada de nome de arquivo, pessoa ou caminho.
    diz('erros de envio no diário (24 h): ' + JSON.stringify(await sql(`select acao, detalhe ->> 'msg' as msg, count(*) from diario where acao in ('erro_servidor','falha_chamada') and tela = 'inscricao' and criado_em > now() - interval '24 hours' group by 1, 2 order by 3 desc limit 10`)));
    diz('envios de arquivo que deram certo (24 h): ' + JSON.stringify(await sql(`select count(*) from diario where acao = 'enviou_arquivo' and criado_em > now() - interval '24 hours'`)));
    // Envio real como artista.
    const H = { apikey: serv, Authorization: `Bearer ${serv}`, 'Content-Type': 'application/json' };
    const email = `diag-upload-${Date.now()}@tranquilo.invalid`, senha = randomBytes(18).toString('base64url'); console.log(`::add-mask::${senha}`);
    const u = await (await fetch(`${SB}/auth/v1/admin/users`, { method: 'POST', headers: H, body: JSON.stringify({ email, password: senha, email_confirm: true, user_metadata: { nome: 'Diagnóstico Upload', tipo: 'artista' } }) })).json();
    uid = u.id || u.user?.id; if (!uid) throw new Error('não criou a conta de teste: ' + JSON.stringify(u).slice(0, 160));
    const s = await (await fetch(`${SB}/auth/v1/token?grant_type=password`, { method: 'POST', headers: { apikey: anon, 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: senha }) })).json();
    const jwt = s.access_token; if (!jwt) throw new Error('não entrou com a conta de teste: ' + JSON.stringify(s).slice(0, 160)); console.log(`::add-mask::${jwt}`);
    for (const [pasta, nome, tipo, corpo] of [['ficha_fotos', 'foto.png', 'image/png', PNG], ['ficha_rider', 'rider.pdf', 'application/pdf', Buffer.from('%PDF-1.4\n%teste\n')], ['ficha_fotos', 'foto.jpg', 'image/jpeg', PNG]]) {
      const r = await fetch(`${SB}/storage/v1/object/materiais/${uid}/${pasta}/${Date.now()}-${nome}`, { method: 'POST', headers: { apikey: anon, Authorization: `Bearer ${jwt}`, 'Content-Type': tipo, 'x-upsert': 'false' }, body: corpo });
      diz(`envio ${pasta}/${nome} (${tipo}): ${r.status} ${(await r.text()).replace(/[0-9a-f-]{36}/g, '<id>').slice(0, 200)}`);
    }
    const l = await fetch(`${SB}/storage/v1/object/list/materiais`, { method: 'POST', headers: { apikey: anon, Authorization: `Bearer ${jwt}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ prefix: `${uid}/ficha_fotos`, limit: 10 }) });
    diz(`listar ficha_fotos: ${l.status} (${(await l.json()).length ?? 0} arquivo(s))`);
  } catch (e) { diz('FALHA no diagnóstico: ' + e.message); process.exitCode = 1; }
  finally {
    if (uid && serv) {
      try {
        const nomes = (await sql(`select name from storage.objects where bucket_id = 'materiais' and name like '${uid}/%'`)).map((x) => x.name);
        if (nomes.length) { const r = await fetch(`${SB}/storage/v1/object/materiais`, { method: 'DELETE', headers: { apikey: serv, Authorization: `Bearer ${serv}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ prefixes: nomes }) }); diz(`arquivos de teste apagados: ${r.status}`); }
      } catch (e) { diz('limpeza dos arquivos: ' + e.message); }
      const d = await fetch(`${SB}/auth/v1/admin/users/${uid}`, { method: 'DELETE', headers: { apikey: serv, Authorization: `Bearer ${serv}` } });
      diz(`conta de teste apagada: ${d.ok}`);
    }
  }
}
console.log(linhas.join('\n'));
await (await import('node:fs/promises')).writeFile('/tmp/diagnostico.txt', linhas.join('\n') + '\n');
