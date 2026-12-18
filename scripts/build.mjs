// Gera o site da Rede Tranquilo em dist/.
//
//   NOTION_TOKEN  (opcional) lê direto da API do Notion; sem ele, usa o retrato em data/.
//   SITE_SECRET   (obrigatório) segredo que deriva os códigos de acesso. Se mudar, todos os códigos mudam.
//   ACESSOS_SAIDA (opcional) caminho de um arquivo onde gravar a lista de códigos (nunca dentro de dist/).
//
// Cada perfil (adm, equipe, artista, casa) recebe um pacote criptografado com AES-256-GCM,
// cuja chave sai do próprio código de acesso (PBKDF2). Sem o código, o pacote é ilegível.
import { mkdir, readFile, rm, writeFile, cp } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import path from 'node:path';
import {
  eventosDoRetrato, lineupDoRetrato, baseDoRetrato, eventosDaApi, baseDaApi, titulosDaApi, textoDaPaginaApi, normalizar, chave, conferirVazamento, confirmadaParaAgenda,
} from './dados.mjs';
import { casasDaApi, artistasDaApi, casasDoRetrato, artistasDoRetrato, montarBases, anexarMateriais } from './bases.mjs';

// Título como o site oficial mostra: sem a data na frente e sem a casa entre parênteses no fim.
const tituloPublico = (n) => (n || '').replace(/^\d{2}\/\d{2}\/\d{4}\s+—\s+/, '').replace(/\s+\([^()]*\)\s*$/, '').replace(/\s+—\s*$/, '').trim() || null;
const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = process.env.DIST_DIR ? path.resolve(process.env.DIST_DIR) : path.join(RAIZ, 'dist');
const METODO_ID = 'ddd0e9fd76994af0b100dcc6e026f7bc';
const MINIMO_EVENTOS = 150;
const { subtle } = globalThis.crypto;
const enc = new TextEncoder();

const SEGREDO = process.env.SITE_SECRET;
if (!SEGREDO || SEGREDO.length < 24) {
  console.error('SITE_SECRET ausente ou curto demais (mínimo 24 caracteres). Nada foi gerado.');
  process.exit(1);
}
const hoje = process.env.HOJE || new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10); // horário de Brasília

// ---------- 1. dados ----------
let brutos, base, metodo, titulos = {}, fonte;
const token = process.env.NOTION_TOKEN;
if (token) {
  fonte = 'API do Notion';
  brutos = await eventosDaApi(token);
  // A integração pode enxergar Eventos sem enxergar a Base de conhecimento (404): aí usa o retrato de data/ em vez de
  // derrubar a publicação inteira (03/12/2026: a atualização da madrugada parou por isso).
  try { base = await baseDaApi(token); }
  catch (e) { base = await baseDoRetrato(); console.error(`Base de conhecimento: a API respondeu ${e.status || 'com erro'}; usando o retrato de data/.`); }
  const relacionados = [...new Set(brutos.flatMap((e) => [e.casa, e.praca, e.tipo]).filter(Boolean))];
  titulos = await titulosDaApi(token, relacionados);
  try { metodo = await textoDaPaginaApi(token, METODO_ID); } catch { metodo = null; }
} else {
  fonte = 'Retrato do Notion (data/)';
  brutos = await eventosDoRetrato();
  base = await baseDoRetrato();
}
metodo ||= await readFile(path.join(RAIZ, 'data/metodo.md'), 'utf8');

// Produção é só real (pedido da Marina, 30/11/2026): registros de teste do Notion ("(teste)", "TESTE", "teste-e2e")
// não entram em nenhum pacote. Nada é apagado no Notion; o portal só não os mostra.
const EH_TESTE = /\bTESTE\b|\(teste\)|teste-e2e/i;
brutos = brutos.filter((e) => !EH_TESTE.test(e.nome || ''));
const comPropostas = normalizar(brutos, titulos, hoje, await lineupDoRetrato());
// Daqui em diante, "eventos" são só as datas de verdade (realizadas, confirmadas, canceladas, remarcadas). Propostas em
// negociação ficam só no funil interno: nada de agenda pública, pacote de artista ou de casa (ver ehProposta em dados.mjs).
const eventos = comPropostas.filter((e) => !e.proposta);
if (comPropostas.length < MINIMO_EVENTOS) {
  console.error(`Só ${comPropostas.length} eventos lidos (mínimo ${MINIMO_EVENTOS}). Publicação abortada para não pôr dados quebrados no ar.`);
  process.exit(2);
}

// Bases Casas de Shows e Artistas e bandas (pedido da Marina, 18/11/2026: "tudo"). Com token: todos os campos, os sensíveis
// só no pacote da adm. Sem token (ou se a API falhar): o retrato não sensível de data/. Nada disso vai para o público nem para log.
let casasB = null, artistasB = null, fonteBases = 'Retrato do Notion (data/casas.psv, data/artistas.psv)';
if (token) {
  try { casasB = await casasDaApi(token); artistasB = await artistasDaApi(token); fonteBases = 'API do Notion'; }
  catch (e) { casasB = artistasB = null; console.error(`Bases Casas/Artistas: a API respondeu ${e.status || 'com erro'}; usando o retrato de data/.`); }
}
casasB ||= await casasDoRetrato(); artistasB ||= await artistasDoRetrato();
casasB = casasB.filter((c) => !EH_TESTE.test(c.n || '')); artistasB = artistasB.filter((a) => !EH_TESTE.test(a.n || ''));
const apelidos = JSON.parse(await readFile(path.join(RAIZ, 'data/referencias.json'), 'utf8')).artistas || {};
const bases = montarBases(casasB, artistasB, eventos, apelidos);
// Material de divulgação (pedido da Zerrinha, 17/12/2026): lê o corpo da página dos artistas que já tocaram ou estão aprovados.
if (token && fonteBases === 'API do Notion') {
  try {
    const alvo = bases.equipe.artistas.filter((a) => a.ev?.length || /aprovad/i.test(a.st || ''));
    const com = await anexarMateriais(token, alvo);
    const porId = new Map(alvo.map((a) => [a.id, a]));
    for (const a of bases.adm.artistas) { const o = porId.get(a.id); if (o?.mat) a.mat = o.mat; if (o?.matArq) a.matArq = o.matArq; }
    console.log(`Material de divulgação: ${com} de ${alvo.length} artistas com material na página.`);
  } catch (e) { console.error(`Material de divulgação: a API respondeu ${e.status || 'com erro'}; a ficha segue sem material.`); }
}

// ---------- 2. códigos de acesso ----------
const ALFABETO = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
async function codigo(tipo, id) {
  const k = await subtle.importKey('raw', enc.encode(SEGREDO), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const b = new Uint8Array(await subtle.sign('HMAC', k, enc.encode(`${tipo}:${id}`)));
  let s = '';
  for (let i = 0; i < 12; i++) s += ALFABETO[b[i] % ALFABETO.length];
  return `${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8)}`;
}
const normalizarCodigo = (c) => c.toUpperCase().replace(/[^A-Z0-9]/g, '');
const hex = (buf) => [...new Uint8Array(buf)].map((x) => x.toString(16).padStart(2, '0')).join('');
const b64 = (buf) => Buffer.from(buf).toString('base64');

async function cifrar(cod, objeto) {
  const norm = normalizarCodigo(cod);
  const base = await subtle.importKey('raw', enc.encode(norm), 'PBKDF2', false, ['deriveKey', 'deriveBits']);
  // O nome do arquivo custa o mesmo PBKDF2 da chave: um hash rápido aqui permitiria testar códigos
  // por força bruta contra a lista pública de arquivos sem passar pelas 210 mil iterações.
  const arquivo = hex(await subtle.deriveBits({ name: 'PBKDF2', salt: enc.encode('tranquilo-rede:arquivo'), iterations: 210000, hash: 'SHA-256' }, base, 128));
  const sal = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const chaveAes = await subtle.deriveKey({ name: 'PBKDF2', salt: sal, iterations: 210000, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
  // v2 (07/12/2026, site lento no 4G): comprime antes de cifrar. Dado cifrado não se comprime no caminho, então o
  // pacote da equipe ia com ~870 KB; comprimido antes, cai para cerca de um sétimo. O navegador descomprime depois de abrir.
  const dados = await subtle.encrypt({ name: 'AES-GCM', iv }, chaveAes, gzipSync(enc.encode(JSON.stringify(objeto)), { level: 9 }));
  return { arquivo, conteudo: JSON.stringify({ v: 2, s: b64(sal), i: b64(iv), c: b64(dados) }) };
}

// ---------- 3. recortes ----------
const compacto = (e) => ({
  id: e.id, d: e.data, n: e.nome, s: e.status, c: e.cidade, m: e.modelo, k: e.casaId, h: e.casa, a: e.artistas,
  p: e.publico, v: e.vendidos, x: e.cap, l: e.link, r: e.realizado, f: e.futuro, z: e.cancelado, cl: e.clima,
  ...(e.futuro && e.divulgacao ? { ld: e.divulgacao } : {}),
});

// Referência de público por praça: últimos 12 meses (ou histórico, quando há pouca base).
const umAnoAtras = new Date(new Date(hoje).getTime() - 365 * 864e5).toISOString().slice(0, 10);
const quantil = (arr, q) => {
  const a = [...arr].sort((x, y) => x - y);
  const p = (a.length - 1) * q, b = Math.floor(p);
  return Math.round(a[b] + (a[Math.min(b + 1, a.length - 1)] - a[b]) * (p - b));
};
const cidades = [...new Set(eventos.map((e) => e.cidade))].filter((c) => c !== 'Sem praça').sort();
const referencia = cidades.map((cidade) => {
  const comPublico = eventos.filter((e) => e.cidade === cidade && e.realizado && e.publico != null);
  const recentes = comPublico.filter((e) => e.data >= umAnoAtras);
  const usar = recentes.length >= 3 ? recentes : comPublico;
  return {
    cidade, janela: recentes.length >= 3 ? '12 meses' : 'histórico', noites: usar.length,
    p25: usar.length ? quantil(usar.map((e) => e.publico), 0.25) : null,
    mediana: usar.length ? quantil(usar.map((e) => e.publico), 0.5) : null,
    p75: usar.length ? quantil(usar.map((e) => e.publico), 0.75) : null,
    futuras: eventos.filter((e) => e.cidade === cidade && e.futuro).length,
  };
});

// Artistas: agrupa grafias diferentes (YOÚN / YOÙN) pela chave sem acento.
const artistas = new Map();
for (const e of eventos) {
  for (const nome of e.artistas) {
    const k = chave(nome);
    const a = artistas.get(k) || { chave: k, nome, eventos: [] };
    a.nome = nome; // fica a grafia mais recente
    a.eventos.push(e);
    artistas.set(k, a);
  }
}
const artistasAtivos = [...artistas.values()].filter((a) => a.eventos.some((e) => e.data >= '2026-01-01'));

const casas = new Map();
for (const e of eventos.filter((x) => x.casaId)) {
  const c = casas.get(e.casaId) || { id: e.casaId, nome: e.casa, cidade: e.cidade, eventos: [] };
  c.eventos.push(e);
  casas.set(e.casaId, c);
}

const geradoEm = new Date().toISOString();
const comum = { geradoEm, hoje, fonte, referencia };

// ---------- 4. pacotes ----------
await rm(DIST, { recursive: true, force: true });
await mkdir(path.join(DIST, 'b'), { recursive: true });

const acessos = [];
const pacotes = [];
async function pacote(tipo, id, nome, conteudo, extra = {}) {
  const cod = await codigo(tipo, id);
  acessos.push({ tipo, nome, codigo: cod, ...extra });
  pacotes.push([cod, { ...comum, perfil: tipo, nome, ...conteudo }]);
}

const todos = eventos.map(compacto);
// Funil de eventos (aba "Funil", só equipe e adm): status e etapas da negociação, dos últimos 7 meses em diante.
// Metas por mês vêm do segredo FUNIL_METAS ("2027-01:40,2027-02:45,2027-03:60"), para não ficarem no repositório público.
const seteMeses = new Date(new Date(hoje).getTime() - 214 * 864e5).toISOString().slice(0, 10);
const funil = comPropostas.filter((e) => e.data >= seteMeses).map((e) => ({
  id: e.id, d: e.data, s: e.status, sa: e.artistica, lc: e.liberacao, pc: e.posicao, ap: e.apresenta, c: e.cidade, h: e.casa, k: e.casaId, x: e.cap, a: e.artistas, m: e.modelo,
}));
// Prospecção de artistas (pedido da Marina, 07/12/2026: "quero tudo no portal"): lista do ranking de potencial, só equipe e adm.
// Quem já está no funil sai na tela (src/funil.js compara os nomes com as propostas do Notion).
const prospeccao = JSON.parse(await readFile(path.join(RAIZ, 'data/prospeccao.json'), 'utf8'));
// Shows que preocupam (pedido da Marina, 07/12/2026): ranking de preocupação do marketing (Zerrinha), só equipe e adm.
const preocupacao = JSON.parse(await readFile(path.join(RAIZ, 'data/preocupacao.json'), 'utf8'));
const metasFunil = Object.fromEntries((process.env.FUNIL_METAS || '').split(/[,;\s]+/).map((p) => p.match(/^(\d{4}-\d{2})[:=](\d+)$/)).filter(Boolean).map((m) => [m[1], +m[2]]));
const baseOk = base.map((b) => ({ id: b.id, q: b.pergunta, s: b.status }));

// Dados públicos do espaço (base Casas do Notion): sugestões na Ficha da casa e endereço clicável para artista e equipe.
const fichaNotion = JSON.parse(await readFile(path.join(RAIZ, 'data/casas-ficha.json'), 'utf8')).casas;
const noites = JSON.parse(await readFile(path.join(RAIZ, 'data/noites.json'), 'utf8')).eventos;
const noitesDe = (evs) => Object.fromEntries(evs.map((e) => [e.id, noites[e.id]]).filter(([, v]) => v));
const enderecosDe = (evs) => Object.fromEntries(evs.map((e) => [e.casaId, fichaNotion[String(e.casaId || '').replace(/-/g, '')]?.endereco]).filter(([k, v]) => k && v));
for (const a of artistasAtivos.sort((x, y) => x.nome.localeCompare(y.nome))) {
  await pacote('artista', a.chave, a.nome, { eventos: a.eventos.map(compacto), enderecos: enderecosDe(a.eventos), noites: noitesDe(a.eventos) }, { cidades: [...new Set(a.eventos.map((e) => e.cidade))].join(', ') });
}
for (const c of [...casas.values()].sort((x, y) => x.nome.localeCompare(y.nome))) {
  const rede = eventos.filter((e) => e.realizado && e.publico != null && e.data >= umAnoAtras).map((e) => e.publico);
  await pacote('casa', c.id, c.nome, {
    cidade: c.cidade, eventos: c.eventos.map(compacto),
    rede: rede.length ? { noites: rede.length, mediana: quantil(rede, 0.5) } : null,
    noites: noitesDe(c.eventos),
    ficha_notion: { ...(/^Casa (em|da rede)\b/.test(c.nome) ? {} : { nome: c.nome }), ...(fichaNotion[String(c.id).replace(/-/g, '')] || {}) },
  }, { cidades: c.cidade });
}
await pacote('equipe', 'equipe', 'Equipe Tranquilo', { eventos: todos, base: baseOk, metodo, enderecos: enderecosDe(eventos), fichas: fichaNotion, noites: noitesDe(eventos), notion: { fonte: fonteBases, ...bases.equipe }, funil, metasFunil, prospeccao, preocupacao, preocupacao });
// O pacote de adm leva a lista de todos os códigos, para distribuir.
const codAdm = await codigo('adm', 'adm');
pacotes.push([codAdm, {
  ...comum, perfil: 'adm', nome: 'Administração', eventos: todos, base: baseOk, metodo, enderecos: enderecosDe(eventos), fichas: fichaNotion, noites: noitesDe(eventos), notion: { fonte: fonteBases, ...bases.adm }, funil, metasFunil, prospeccao, preocupacao,
  acessos: [...acessos, { tipo: 'adm', nome: 'Administração', codigo: codAdm }],
}]);
acessos.push({ tipo: 'adm', nome: 'Administração', codigo: codAdm });

// 10/12/2026: uma data contraditória no Notion (Joinville 14/01: "Avaliando viabilidade" e ao mesmo tempo "Fechada") travou
// todas as publicações desde 07/12. Agora ela só fica fora da agenda pública (e o log diz quantas); o resto do site publica.
// A trava abaixo continua valendo para qualquer proposta que vazasse.
const futurosTodos = eventos.filter((e) => e.futuro), futuros = futurosTodos.filter(confirmadaParaAgenda);
if (futurosTodos.length > futuros.length) console.log(`Aviso: ${futurosTodos.length - futuros.length} data(s) com status contraditório no Notion ficaram fora da agenda pública (confira Status × Situação artística × Liberação).`);
// Trava: nenhuma proposta em negociação na agenda pública nem nos pacotes de artista e casa. Se aparecer, nada é publicado
// (o site fica na versão anterior e o workflow abre um aviso). O log é público: só contagens, nunca nomes.
{
  const v = conferirVazamento(comPropostas, futuros, pacotes.filter(([, o]) => ['artista', 'casa'].includes(o.perfil)).map(([, o]) => o));
  if (v.total) {
    console.error(`TRAVA: ${v.naAgenda} propostas e ${v.semConfirmacao} datas sem confirmação na agenda pública; ${v.nosPacotes} propostas em pacotes de artista/casa. Nada foi publicado.`);
    process.exit(3);
  }
}
for (const [cod, obj] of pacotes) {
  const { arquivo, conteudo } = await cifrar(cod, obj);
  await writeFile(path.join(DIST, 'b', `${arquivo}.bin`), conteudo);
}

// ---------- 5. camada pública (sem números de público) ----------
const circulacao = artistasAtivos
  .map((a) => ({ nome: a.nome, futuras: a.eventos.filter((e) => e.futuro && e.modelo !== 'Descubra' && e.artistasPublicos.includes(a.nome)) }))
  .filter((a) => a.futuras.length)
  .map((a) => ({ nome: a.nome, cidades: [...new Set(a.futuras.map((e) => e.cidade))], proxima: a.futuras[0].data, datas: a.futuras.length }))
  .sort((x, y) => y.datas - x.datas);
const publico = {
  geradoEm, hoje, fonte,
  // id = página do evento no Notion: liga a agenda aos passos marcados (checklist) e aos lembretes de prazo.
  agenda: futuros.map((e) => ({ id: e.id, d: e.data, c: e.cidade, m: e.modelo, h: e.casa, a: e.artistasPublicos, l: e.link, t: tituloPublico(e.nome) })),
  circulacao,
  cidades: cidades.map((c) => ({ cidade: c, noites: eventos.filter((e) => e.cidade === c && e.realizado).length, futuras: futuros.filter((e) => e.cidade === c).length })),
  casas: [...casas.values()].map((c) => ({ id: c.id, nome: c.nome, cidade: c.cidade })).sort((a, b) => a.cidade.localeCompare(b.cidade) || a.nome.localeCompare(b.nome)),
  totais: { noites: eventos.filter((e) => e.realizado).length, cidades: cidades.length, futuras: futuros.length },
  // Dúvidas frequentes (data/faq.json): artista, casa, portaria e ingressos. Conteúdo pensado para quem é de fora.
  faq: JSON.parse(await readFile(path.join(RAIZ, 'data/faq.json'), 'utf8')).itens,
};
await writeFile(path.join(DIST, 'public.json'), JSON.stringify(publico));
// Base de conhecimento (títulos) e Método para todo mundo: artista, casa e equipe (pedido da Marina, 17/11/2026).
await writeFile(path.join(DIST, 'referencia.json'), JSON.stringify({ base: baseOk, metodo }));
for (const arq of ['index.html', 'config.js', 'diario.js', 'regras.js', 'tour.js', 'campanha.js', 'equipe.js', 'modelos.js', 'operacao.js', 'historico.js', 'funil.js', 'propostas.js', 'prefichas.js', 'contrato.js', 'conta.js', 'candidatura.js', 'candidatura-artista.js', 'reunioes.js', 'seja-parceira.html', 'seja-artista.html', 'prototipo-empresario.html', 'cidades.json', 'bases.json', 'img', 'vendor']) await cp(path.join(RAIZ, 'src', arq), path.join(DIST, arq), { recursive: true });
// Versão nos scripts (?v=...): o navegador baixa de novo a cada publicação, em vez de usar o arquivo guardado.
for (const pag of ['index.html', 'seja-parceira.html', 'seja-artista.html']) await writeFile(path.join(DIST, pag), (await readFile(path.join(DIST, pag), 'utf8')).replaceAll('__V__', Date.now().toString(36)));
// Código minificado (07/12/2026, site lento no 4G): o mesmo código, sem espaços nem comentários, com nomes internos
// curtos. Os nomes globais ficam (os arquivos conversam por eles). Sem o esbuild instalado, publica o código como está.
try {
  const { transform } = await import('esbuild');
  let antes = 0, depois = 0;
  for (const arq of ['diario.js', 'regras.js', 'tour.js', 'campanha.js', 'equipe.js', 'modelos.js', 'operacao.js', 'historico.js', 'funil.js', 'propostas.js', 'prefichas.js', 'contrato.js', 'conta.js', 'candidatura.js', 'candidatura-artista.js', 'reunioes.js']) {
    const f = path.join(DIST, arq), src = await readFile(f, 'utf8');
    const { code } = await transform(src, { minify: true, target: 'es2020', charset: 'utf8', legalComments: 'none' });
    antes += src.length; depois += code.length; await writeFile(f, code);
  }
  console.log(`Código minificado: ${Math.round(antes / 1024)} KB → ${Math.round(depois / 1024)} KB`);
} catch (e) { console.log(`Código sem minificar (${e.code === 'ERR_MODULE_NOT_FOUND' ? 'esbuild não instalado' : e.message})`); }
await writeFile(path.join(DIST, '.nojekyll'), '');
await writeFile(path.join(DIST, 'robots.txt'), 'User-agent: *\nDisallow: /\n');

if (process.env.ACESSOS_SAIDA) {
  const linhas = acessos.map((a) => `${a.tipo}\t${a.codigo}\t${a.nome}${a.cidades ? `\t${a.cidades}` : ''}`);
  await writeFile(process.env.ACESSOS_SAIDA, linhas.join('\n') + '\n');
}

console.log(`Fonte: ${fonte}`);
console.log(`${eventos.length} eventos (+ ${comPropostas.length - eventos.length} propostas só no funil) · ${eventos.filter((e) => e.realizado).length} realizados · ${futuros.length} futuros · ${cidades.length} cidades`);
console.log(`Bases do Notion (${fonteBases}): ${bases.resumo.casas} casas (${bases.resumo.casasComEventos} com eventos) · ${bases.resumo.artistas} artistas (${bases.resumo.artistasComEventos} com eventos)`);
console.log(`${pacotes.length} pacotes de acesso (${artistasAtivos.length} artistas, ${casas.size} casas, equipe, adm)`);
