// Consolida a IDENTIDADE ÚNICA (artistas e casas) a partir do Notion AO VIVO para a base canônica do portal (v52).
// Lê as bases Artistas e Casas do Notion (todos os campos, via bases.mjs), agrupa por identidade com o motor
// identidade-dedupe (mesma chave() do portal), e grava UM registro canônico por artista e por casa: a grafia oficial
// em "nome", as variações em "apelidos", e o aviso de conferência em "conferir" (Isa: artistas, Gui: casas).
//
// Regras desta etapa (cenário acelerado, aprovado pela Marina):
//  - SÓ HOMOLOG. A Marina sobe pra produção só quando tudo estiver pronto; por isso este script nunca escreve na prd.
//  - SÓ ACRESCENTA: quem já está na base canônica não é tocado — a conferência humana manda. Rodar de novo só inclui
//    quem entrou no Notion desde a última vez. Assim fica sempre atualizado sem desfazer o trabalho da Isa e do Gui.
//  - Repositório público: nenhum nome vai para o log; só contagens. O resultado (com nomes) fica no banco (privado).
// Roda à mão (Actions › Run workflow), no schedule (quando estiver na main) e em todo push deste arquivo.
import { readFile } from 'node:fs/promises';
import { casasDaApi, artistasDaApi } from './bases.mjs';
import { agrupar, semelhantes } from './identidade-dedupe.mjs';
import { chave } from './dados.mjs';

const env = process.env, SB = env.SUPABASE_ACCESS_TOKEN, NT = env.NOTION_TOKEN;
const res = [];
const fim = async (txt) => { res.push(txt); console.log(txt); await (await import('node:fs/promises')).writeFile('identidade.txt', res.join('\n') + '\n'); };
if (!SB) { await fim('sem SUPABASE_ACCESS_TOKEN: nada a fazer'); process.exit(0); }
if (!NT) { await fim('sem NOTION_TOKEN: nada a fazer'); process.exit(0); }

// Só o homolog (src/config.js). A produção (config.prd.js) é de propósito ignorada nesta etapa.
const refDe = async (arq) => ((await readFile(new URL(`../src/${arq}`, import.meta.url), 'utf8')).match(/https:\/\/([a-z0-9]+)\.supabase\.co/) || [])[1];
const homolog = await refDe('config.js');
if (!homolog) { await fim('sem ref do homolog em src/config.js: nada a fazer'); process.exit(0); }

const lit = (s) => (s == null || s === '' ? 'null' : `'${String(s).replace(/'/g, "''")}'`);
const arr = (a) => (a && a.length ? `array[${a.map(lit).join(',')}]::text[]` : 'null');

// Avisos cruzados de "nomes parecidos" por chave: "parecido com: X, Y" (ajuda a conferência; não decide nada).
function parecidosPorChave(grupos) {
  const porChave = new Map(grupos.map((g) => [g.chave, g]));
  const mapa = new Map();
  for (const [a, b] of semelhantes(grupos.map((g) => g.chave))) {
    const na = porChave.get(a)?.nome, nb = porChave.get(b)?.nome;
    if (!na || !nb) continue;
    (mapa.get(a) || mapa.set(a, []).get(a)).push(nb);
    (mapa.get(b) || mapa.set(b, []).get(b)).push(na);
  }
  return mapa;
}
const comParecido = (conferir, par) => {
  if (!par || !par.length) return conferir || null;
  const aviso = `parecido com: ${[...new Set(par)].slice(0, 4).join(', ')}`;
  return ((conferir ? conferir + '; ' : '') + aviso).slice(0, 300);
};

// Artistas: identidade = nome (a chave do portal). Junta as grafias e as "grafias alternativas" curadas no Notio (r.alt).
function consolidarArtistas(regs) {
  const grupos = agrupar(regs.map((r) => ({ nome: r.n, notion_id: r.id })));
  const altPorId = new Map(regs.map((r) => [r.id, r.alt || []]));
  const par = parecidosPorChave(grupos);
  return grupos.map((g) => {
    const apelidos = [...new Set([...g.apelidos, ...g.notion_ids.flatMap((id) => altPorId.get(id) || [])])]
      .filter((x) => x && chave(x) !== g.chave);
    return { nome: g.nome, apelidos, notion_id: g.notion_ids[0] || null, conferir: comParecido(g.conferir, par.get(g.chave)), paginas: g.notion_ids.length };
  });
}

// Casas: identidade = nome + cidade (duas casas de mesmo nome em cidades diferentes são casas diferentes).
function consolidarCasas(regs) {
  const grupos = new Map();
  for (const r of regs) {
    const nome = String(r.n || '').trim(); if (!nome) continue;
    const k = chave(nome) + '|' + chave(r.cid || '');
    if (!grupos.has(k)) grupos.set(k, { chave: chave(nome), grafias: new Map(), ids: [], cidade: r.cid || null });
    const g = grupos.get(k);
    g.grafias.set(nome, (g.grafias.get(nome) || 0) + 1);
    if (r.id && !g.ids.includes(r.id)) g.ids.push(r.id);
    if (!g.cidade && r.cid) g.cidade = r.cid;
  }
  const lista = [...grupos.values()].map((g) => {
    const grafias = [...g.grafias.entries()].sort((a, b) => b[1] - a[1]);
    const nome = grafias[0][0], apelidos = grafias.slice(1).map(([n]) => n);
    const motivos = [];
    if (g.ids.length > 1) motivos.push(`${g.ids.length} páginas no Notion com o mesmo nome e cidade`);
    if (apelidos.length) motivos.push(`grafias diferentes: ${[nome, ...apelidos].join(' / ')}`);
    return { chave: g.chave, nome, cidade: g.cidade, apelidos, notion_id: g.ids[0] || null, conferir: motivos.join('; ') || null, paginas: g.ids.length };
  });
  const par = parecidosPorChave(lista);
  return lista.map((g) => ({ ...g, conferir: comParecido(g.conferir, par.get(g.chave)) }));
}

let artistas, casas;
try {
  [artistas, casas] = await Promise.all([artistasDaApi(NT), casasDaApi(NT)]);
} catch (e) {
  await fim(e.status === 404 || e.status === 403
    ? 'notion: SEM ACESSO às bases. No Notion: abra a base › ••• › Conexões › adicione a integração do portal.'
    : `notion: falhou (${e.status || 'rede'})`);
  process.exit(0);
}
const artC = consolidarArtistas(artistas);
const casaC = consolidarCasas(casas);
await fim(`notion: ${artistas.length} artistas → ${artC.length} identidades (${artC.filter((a) => a.conferir).length} a conferir) · ${casas.length} casas → ${casaC.length} identidades (${casaC.filter((c) => c.conferir).length} a conferir)`);

const sql = async (query) => {
  const r = await fetch(`https://api.supabase.com/v1/projects/${homolog}/database/query`, {
    method: 'POST', headers: { Authorization: `Bearer ${SB}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ query }),
  });
  if (!r.ok) throw new Error(`SQL ${r.status}`);
  return r.json();
};

try {
  const [t] = await sql(`select to_regclass('public.artistas') is not null as a, to_regclass('public.casas') is not null as c`);
  if (!t?.a || !t?.c) { await fim('homolog: tabelas de identidade ainda não existem (rode o aplicar-schema v52)'); process.exit(0); }

  let novosArt = 0;
  for (const a of artC) {
    const r = await sql(`insert into artistas (nome, apelidos, notion_id, conferir)
      select ${lit(a.nome)}, ${arr(a.apelidos)}, ${lit(a.notion_id)}, ${lit(a.conferir)}
      where not exists (select 1 from artistas where ${a.notion_id ? `notion_id = ${lit(a.notion_id)} or ` : ''}lower(trim(nome)) = lower(trim(${lit(a.nome)})))
      returning id`);
    novosArt += r.length;
  }
  let novasCasas = 0;
  for (const c of casaC) {
    const r = await sql(`insert into casas (nome, cidade, notion_casa_id, conferir)
      select ${lit(c.nome)}, ${lit(c.cidade)}, ${lit(c.notion_id)}, ${lit(c.conferir)}
      where not exists (select 1 from casas where ${c.notion_id ? `notion_casa_id = ${lit(c.notion_id)} or ` : ''}(lower(trim(nome)) = lower(trim(${lit(c.nome)})) and coalesce(lower(trim(cidade)), '') = coalesce(lower(trim(${lit(c.cidade)})), '')))
      returning id`);
    novasCasas += r.length;
  }
  const [ca] = await sql(`select count(*)::int as n from artistas`);
  const [cc] = await sql(`select count(*)::int as n from casas`);
  await fim(`homolog: +${novosArt} artistas e +${novasCasas} casas agora · ${ca.n} artistas e ${cc.n} casas na base canônica`);
} catch (e) {
  await fim(`homolog: banco indisponível (${String(e.message).slice(0, 40)})`);
}
