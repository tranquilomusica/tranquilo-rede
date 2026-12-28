// Auditoria da agenda pública (pedido da Marina, 04/12/2026: "não posso cuspir dado errado").
// Depois de cada publicação, relê o Notion pela API, SEM usar a lógica do build (normalizar/ehProposta), e compara com o
// public.json que foi ao ar (branch gh-pages): mesmas datas, mesmos dias, mesmos links, nenhuma a mais e nenhuma faltando.
// O log é público: só contagens, nunca nomes. Saída 1 quando não bate.
// Com SITE_SECRET, também abre o pacote da adm publicado e confere o FUNIL linha por linha com o Notion (datas, status,
// situação artística, liberação e posição da casa, calendário do Apresenta): o que o painel interno mostra é o Notion de agora.
//   node scripts/conferir-agenda.mjs                 (lê o que está no ar pela branch gh-pages; precisa de git fetch antes)
//   node scripts/conferir-agenda.mjs public.json     (arquivo local, para testar)
import { readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { consultarTudo, valor, EVENTOS_DS, diaEmSP } from './dados.mjs';
import { classificar } from './conferencia-regra.mjs';

const token = process.env.NOTION_TOKEN;
if (!token) { console.log('PULADO sem NOTION_TOKEN'); process.exit(0); }
// CONFERIR_DIST = pasta de um build local (para testar); sem ela, lê o que está no ar pela branch gh-pages.
const doAr = (arq) => (process.env.CONFERIR_DIST ? readFileSync(`${process.env.CONFERIR_DIST}/${arq}`, 'utf8') : execFileSync('git', ['show', `origin/gh-pages:${arq}`], { encoding: 'utf8', maxBuffer: 64 << 20 }));
const publicado = JSON.parse(process.argv[2] ? await readFile(process.argv[2], 'utf8') : doAr('public.json'));
const hoje = publicado.hoje;

// Regra escrita de novo, de propósito, a partir do Notion cru: vai para a agenda pública a data futura que está confirmada
// (status operacional, ou artista confirmou e a casa liberou/fechou) e não é teste nem modelo.
const linkValido = (l) => (l && /^https?:\/\//i.test(l) && !/linkdesativado|linkinutilizado/.test(l) ? l : null);
const esperado = new Map();
const contraditorias = new Set();
const paginas = await consultarTudo(token, EVENTOS_DS);
for (const pg of paginas) {
  if (pg.in_trash || pg.archived) continue;
  const P = pg.properties, v = (n) => valor(P[n]);
  const nome = v('Nome') || '', dia = diaEmSP(v('Data') || ''), st = v('Status'), sa = v('Situação artística da data');
  if (!dia || dia < hoje || /\bTESTE\b|\(teste\)|teste-e2e/i.test(nome) || /^novo evento \(modelo\)$/i.test(nome.trim())) continue;
  const tipo = classificar({ status: st, artistica: sa, liberacao: v('Liberação da casa'), posicao: v('Posição da casa') });
  if (tipo === 'agenda') esperado.set(pg.id.replace(/-/g, ''), { d: dia, l: linkValido(v('Link público de ingressos')) });
  else if (tipo === 'contraditoria') contraditorias.add(pg.id.replace(/-/g, ''));
}

const noAr = new Map(publicado.agenda.map((x) => [x.id, x]));
const aMais = [...noAr.keys()].filter((id) => !esperado.has(id)).length;
const faltando = [...esperado.keys()].filter((id) => !noAr.has(id)).length;
const diaErrado = [...esperado].filter(([id, e]) => noAr.has(id) && noAr.get(id).d !== e.d).length;
const linkErrado = [...esperado].filter(([id, e]) => noAr.has(id) && (noAr.get(id).l || null) !== e.l).length;
let totalErros = aMais + faltando + diaErrado + linkErrado;
console.log(`${totalErros ? 'FALHA' : 'OK   '} agenda pública × Notion: ${noAr.size} no ar, ${esperado.size} confirmadas no Notion · ${aMais} a mais · ${faltando} faltando · ${diaErrado} com dia diferente · ${linkErrado} com link diferente`);
// Contraditória que foi ao ar já conta acima como "a mais" (o build não deveria publicá-la). As que ficaram fora são aviso:
// não é erro de publicação, é o Status do Notion que precisa ser acertado (só a contagem: o log é público).
if (contraditorias.size) console.log(`AVISO ${contraditorias.size} data(s) futura(s) com artista confirmado e casa fechada, mas Status ainda de antes da confirmação no Notion: ficam fora da agenda pública até alguém mudar o Status para "Data confirmada" (ou desmarcar a confirmação)`);

// ---------- funil interno (pacote da adm) × Notion ----------
const SEGREDO = process.env.SITE_SECRET;
if (SEGREDO && !process.argv[2]) {
  const { subtle } = globalThis.crypto, enc = new TextEncoder();
  const ALFABETO = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  const k = await subtle.importKey('raw', enc.encode(SEGREDO), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const b = new Uint8Array(await subtle.sign('HMAC', k, enc.encode('adm:adm')));
  let cod = ''; for (let i = 0; i < 12; i++) cod += ALFABETO[b[i] % ALFABETO.length];
  const base = await subtle.importKey('raw', enc.encode(cod), 'PBKDF2', false, ['deriveKey', 'deriveBits']);
  const arquivo = [...new Uint8Array(await subtle.deriveBits({ name: 'PBKDF2', salt: enc.encode('tranquilo-rede:arquivo'), iterations: 210000, hash: 'SHA-256' }, base, 128))].map((x) => x.toString(16).padStart(2, '0')).join('');
  const { v, s: sal, i: iv, c } = JSON.parse(doAr(`b/${arquivo}.bin`));
  const chave = await subtle.deriveKey({ name: 'PBKDF2', salt: Buffer.from(sal, 'base64'), iterations: 210000, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
  const claro = Buffer.from(await subtle.decrypt({ name: 'AES-GCM', iv: Buffer.from(iv, 'base64') }, chave, Buffer.from(c, 'base64')));
  const adm = JSON.parse((v === 2 ? gunzipSync(claro) : claro).toString('utf8'));   // v2: comprimido antes de cifrar
  const desde = new Date(new Date(adm.hoje).getTime() - 214 * 864e5).toISOString().slice(0, 10);
  const notion = new Map();
  for (const pg of paginas) {
    if (pg.in_trash || pg.archived) continue;
    const P = pg.properties, v = (n) => valor(P[n]);
    const nome = v('Nome') || '', dia = diaEmSP(v('Data') || '');
    if (!dia || dia < desde || /\bTESTE\b|\(teste\)|teste-e2e/i.test(nome) || /^novo evento \(modelo\)$/i.test(nome.trim())) continue;
    notion.set(pg.id.replace(/-/g, ''), { d: dia, s: v('Status') || (dia < adm.hoje ? 'Realizado' : 'Sem status'), sa: v('Situação artística da data'), lc: v('Liberação da casa'), pc: v('Posição da casa'), ap: v('Calendário de negociação Apresenta') === true });
  }
  const painel = new Map((adm.funil || []).map((e) => [e.id, e]));
  const fA = [...painel.keys()].filter((id) => !notion.has(id)).length, fF = [...notion.keys()].filter((id) => !painel.has(id)).length;
  const campos = { d: 'dia', s: 'status', sa: 'situação artística', lc: 'liberação', pc: 'posição da casa', ap: 'Apresenta' };
  const dif = Object.entries(campos).map(([c, t]) => [t, [...notion].filter(([id, n]) => painel.has(id) && (painel.get(id)[c] ?? null) !== (n[c] ?? null)).length]).filter(([, n]) => n);
  const errosF = fA + fF + dif.reduce((x, [, n]) => x + n, 0);
  totalErros += errosF;
  const comCap = (adm.funil || []).filter((e) => e.x > 0).length;
  console.log(`${comCap ? 'OK   ' : 'AVISO'} capacidade das casas no funil: ${comCap} de ${painel.size} datas com capacidade`);
  const nMetas = Object.keys(adm.metasFunil || {}).length; // só a contagem: os números das metas são internos
  console.log(`${nMetas ? 'OK   ' : 'AVISO'} metas do funil: ${nMetas ? nMetas + ' meses configurados (segredo FUNIL_METAS)' : 'nenhuma; o painel usa o padrão'}`);
  console.log(`${errosF ? 'FALHA' : 'OK   '} funil interno × Notion: ${painel.size} datas no painel, ${notion.size} no Notion (desde ${desde}) · ${fA} a mais · ${fF} faltando${dif.length ? ' · diferenças: ' + dif.map(([t, n]) => `${n} em ${t}`).join(', ') : ' · todos os campos iguais'}`);
} else if (!process.argv[2]) console.log('PULADO funil interno (sem SITE_SECRET)');
console.log(`      publicado em ${publicado.geradoEm} (fonte: ${publicado.fonte}); conferido em ${new Date().toISOString()}`);
if (publicado.fonte !== 'API do Notion') console.log('AVISO a publicação veio do retrato de data/, não da API: pode estar atrasada em relação ao Notion');
process.exit(totalErros ? 1 : 0);
