// Leitura e normalização dos dados do Notion.
// Fonte 1: API oficial do Notion (quando NOTION_TOKEN existe).
// Fonte 2: retrato versionado em data/*.psv (atualizado pela rotina noturna).
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ref = JSON.parse(await readFile(path.join(RAIZ, 'data/referencias.json'), 'utf8'));
// Nome real da casa pela base Casas do Notion (casas-ficha.json), quando o título do evento não traz o nome.
const fichaCasas = await readFile(path.join(RAIZ, 'data/casas-ficha.json'), 'utf8').then((t) => JSON.parse(t).casas || {}).catch(() => ({}));

// Dia do show no horário de Brasília: "2026-11-08T00:30Z" é 07/11 às 21h30, não 08/11.
const diaSP = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' });
export const diaEmSP = (iso) => (/T\d/.test(iso || '') ? diaSP.format(new Date(iso)) : (iso || '').slice(0, 10));

export const EVENTOS_DS = '84c63e67-7b36-407c-9310-681ebc120393';
export const BASE_DS = '32d83bbf-4e84-8062-bf81-000b12eb93fb';

const semHifen = (id) => (id || '').replace(/-/g, '');
const num = (v) => (v === '' || v == null || Number.isNaN(Number(v)) ? null : Number(v));

// ---------- retrato .psv ----------
async function lerPsv(arquivo, campos) {
  const txt = await readFile(path.join(RAIZ, arquivo), 'utf8');
  const linhas = txt.split('\n').filter((l) => l.trim() && !l.startsWith('#'));
  return linhas.map((l, i) => {
    const partes = l.split('|');
    if (partes.length !== campos.length) {
      throw new Error(`${arquivo}: linha ${i + 1} tem ${partes.length} campos (esperado ${campos.length})`);
    }
    return Object.fromEntries(campos.map((c, j) => [c, partes[j].trim()]));
  });
}

export const CAMPOS_EVENTO = ['id', 'nome', 'status', 'data', 'geral', 'antecipada', 'porta', 'vip', 'cap', 'link', 'casa', 'tipo', 'praca', 'clima'];

// Line-up confirmado (banco Line-up do Notion): artistas de cada data, inclusive as do Descubra, que não estão no título.
// revelar = sim | nao | vazio. Só "sim" vai para a agenda pública; o resto fica nos painéis internos e no da própria artista.
export async function lineupDoRetrato(arquivo = 'data/lineup.psv') {
  let linhas;
  try { linhas = await lerPsv(arquivo, ['evento', 'artista', 'revelar']); } catch (e) { if (e.code === 'ENOENT') return {}; throw e; }
  const porEvento = {};
  for (const l of linhas) if (l.evento && l.artista) (porEvento[l.evento] ||= []).push({ nome: l.artista, revelar: l.revelar === 'sim' });
  return porEvento;
}

export async function eventosDoRetrato(arquivo = 'data/eventos.psv') {
  return (await lerPsv(arquivo, CAMPOS_EVENTO)).map((r) => ({
    id: r.id, nome: r.nome, status: r.status || null, data: diaEmSP(r.data),
    geral: num(r.geral), antecipada: num(r.antecipada), porta: num(r.porta), vip: num(r.vip),
    publicoNotion: null, cap: num(r.cap), link: r.link || null,
    casa: r.casa || null, tipo: r.tipo || null, praca: r.praca || null, clima: r.clima || null,
  }));
}

export async function baseDoRetrato() {
  return lerPsv('data/base.psv', ['id', 'pergunta', 'status']);
}

// ---------- API do Notion ----------
const NOTION_VERSAO = '2025-09-03';
export async function notion(token, metodo, rota, corpo) {
  // O portal só LÊ o Notion: qualquer escrita é recusada aqui (casos reais nunca são alterados).
  if (!(metodo === 'GET' || (metodo === 'POST' && /^data_sources\/[^/]+\/query$/.test(rota)))) throw new Error(`Notion: escrita bloqueada (${metodo} ${rota}). O portal só lê o Notion.`);
  for (let tentativa = 1; ; tentativa++) {
    const r = await fetch(`https://api.notion.com/v1/${rota}`, {
      method: metodo,
      headers: { Authorization: `Bearer ${token}`, 'Notion-Version': NOTION_VERSAO, 'Content-Type': 'application/json' },
      body: corpo ? JSON.stringify(corpo) : undefined,
    });
    if (r.ok) return r.json();
    if ((r.status === 429 || r.status >= 500) && tentativa < 5) {
      await new Promise((ok) => setTimeout(ok, 2000 * tentativa));
      continue;
    }
    const erro = new Error(`Notion ${metodo} ${rota}: ${r.status} ${await r.text()}`);
    erro.status = r.status;
    throw erro;
  }
}

export async function consultarTudo(token, dataSource) {
  const linhas = [];
  let cursor;
  do {
    const r = await notion(token, 'POST', `data_sources/${dataSource}/query`, { page_size: 100, start_cursor: cursor });
    linhas.push(...r.results);
    cursor = r.has_more ? r.next_cursor : undefined;
  } while (cursor);
  return linhas;
}

const texto = (p) => (p?.title || p?.rich_text || []).map((t) => t.plain_text).join('').trim();
export function valor(p) {
  if (!p) return null;
  switch (p.type) {
    case 'title': case 'rich_text': return texto(p) || null;
    case 'number': return p.number;
    case 'url': return p.url;
    case 'select': return p.select?.name ?? null;
    case 'status': return p.status?.name ?? null;
    case 'date': return p.date?.start ?? null;
    case 'relation': return p.relation.map((x) => semHifen(x.id));
    case 'formula': return p.formula[p.formula.type] ?? null;
    // Tipos usados pelas bases Casas e Artistas (scripts/bases.mjs).
    case 'multi_select': return p.multi_select.map((o) => o.name);
    case 'checkbox': return p.checkbox;
    case 'email': return p.email;
    case 'phone_number': return p.phone_number;
    case 'people': return (p.people || []).map((u) => u.name).filter(Boolean);
    case 'files': return (p.files || []).map((f) => f.name).filter(Boolean);
    case 'created_time': return p.created_time;
    case 'last_edited_time': return p.last_edited_time;
    case 'verification': return p.verification?.state ?? null;
    case 'unique_id': return p.unique_id ? `${p.unique_id.prefix || ''}${p.unique_id.number}` : null;
    case 'place': { const x = p.place || {}; return x.address || x.name || null; }
    case 'rollup': {
      const r = p.rollup || {};
      if (r.type === 'array') { const vs = (r.array || []).map(valor).flat().filter((x) => x != null && x !== ''); return vs.length ? vs : null; }
      return r[r.type] ?? null;
    }
    default: return null;
  }
}

export async function eventosDaApi(token) {
  const paginas = await consultarTudo(token, EVENTOS_DS);
  return paginas.filter((pg) => !pg.in_trash && !pg.archived).map((pg) => {
    const P = pg.properties;
    const v = (nome) => valor(P[nome]);
    return {
      id: semHifen(pg.id), nome: v('Nome') || '', status: v('Status'), data: diaEmSP(v('Data') || ''),
      geral: v('Geral público (manual)'), antecipada: v('Ticketeira antecipada (manual)'),
      porta: v('Vendas na porta (manual)'), vip: v('Pessoas na lista VIP ou cortesias (manual)'),
      publicoNotion: typeof v('Público total (preferir automático)') === 'number' ? v('Público total (preferir automático)') : null,
      cap: v('Expectativa de público / Capacidade trabalhada - manual'), link: v('Link público de ingressos'),
      casa: (v('Casa (Venue)') || [])[0] || null, tipo: (v('Tipo de evento') || [])[0] || null,
      praca: (v('Realizado por') || [])[0] || null, clima: v('Tempo e clima'),
      // Funil de eventos (04/12/2026): etapas da negociação. Só entram nos pacotes de equipe e adm.
      artistica: v('Situação artística da data'), liberacao: v('Liberação da casa'), posicao: v('Posição da casa'),
      apresenta: v('Calendário de negociação Apresenta') === true,
      divulgacao: v('Links de divulgação'),
    };
  }).filter((e) => e.data);
}

export async function baseDaApi(token) {
  const paginas = await consultarTudo(token, BASE_DS);
  return paginas.filter((pg) => !pg.in_trash && !pg.archived).map((pg) => ({
    id: semHifen(pg.id), pergunta: valor(pg.properties['Pergunta']) || '', status: valor(pg.properties['Status da redação']) || '',
  }));
}

// Capacidade da casa, pela regra da própria base Casas de Shows: a consolidada (fórmula) quando houver; senão a sentada
// informada; senão 60% da capacidade em pé. Sem nenhuma, null.
export function capacidadeDaCasa(props) {
  const num = (re, tipo) => { const p = Object.entries(props).find(([k, v]) => re.test(k) && v.type === tipo); const x = p ? (tipo === 'formula' ? p[1].formula?.number : p[1].number) : null; return typeof x === 'number' && x > 0 ? x : null; };
  const consolidada = num(/capacidade consolidada/i, 'formula'), sentado = num(/capacidade.*sentad/i, 'number'), emPe = num(/capacidade.*em p[ée]/i, 'number');
  if (consolidada) return Math.round(consolidada);
  if (sentado) return sentado;
  if (emPe) return Math.round(emPe * 0.6);
  const outra = num(/capacidade/i, 'number');
  return outra;
}

// Títulos de páginas relacionadas (casas, praças, modelos). Quando o banco não foi
// compartilhado com a integração, a API devolve 404 e usamos o que dá para inferir.
export async function titulosDaApi(token, ids) {
  const nomes = {};
  for (const id of ids) {
    try {
      const pg = await notion(token, 'GET', `pages/${id}`);
      const t = Object.values(pg.properties).find((p) => p.type === 'title');
      nomes[id] = { nome: texto(t), capacidade: capacidadeDaCasa(pg.properties) };
    } catch (e) {
      if (e.status !== 404 && e.status !== 403) throw e;
    }
  }
  return nomes;
}

export async function textoDaPaginaApi(token, id) {
  const blocos = [];
  let cursor;
  do {
    const r = await notion(token, 'GET', `blocks/${id}/children?page_size=100${cursor ? `&start_cursor=${cursor}` : ''}`);
    blocos.push(...r.results);
    cursor = r.has_more ? r.next_cursor : undefined;
  } while (cursor);
  return blocos.map((b) => {
    const t = (b[b.type]?.rich_text || []).map((x) => x.plain_text).join('');
    if (b.type.startsWith('heading_1')) return `# ${t}`;
    if (b.type.startsWith('heading_2')) return `## ${t}`;
    if (b.type.startsWith('heading_3')) return `### ${t}`;
    if (b.type === 'quote') return `> ${t}`;
    if (b.type === 'bulleted_list_item' || b.type === 'numbered_list_item' || b.type === 'to_do') return `- ${t}`;
    if (b.type === 'divider') return '---';
    return t;
  }).join('\n');
}

// ---------- normalização ----------
const CIDADES_TITULO = [
  ['São Paulo', /s[ãa]o paulo|\bsp\b/i], ['Belo Horizonte', /belo horizonte|\bbh\b/i], ['Florianópolis', /floripa|florian[óo]polis/i],
  ['Rio de Janeiro', /rio de janeiro/i], ['Salvador', /salvador/i], ['Recife', /recife/i], ['Curitiba', /curitiba/i],
  ['Brasília', /bras[íi]lia/i], ['Santo André', /santo andr[ée]/i], ['Campinas', /campinas/i], ['Santos', /\bsantos\b/i],
  ['Sorocaba', /sorocaba/i], ['Porto Alegre', /porto alegre/i], ['Itajaí', /itaja[íi]/i], ['Criciúma', /crici[úu]ma/i], ['Limeira', /limeira/i],
];
const NAO_ARTISTA = /line-up|pendente|registrad|^tranquilo|^semana \d|^#|evento secreto|novo evento/i;
export const chave = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

function cidadeDoTitulo(nome) {
  for (const [cidade, re] of CIDADES_TITULO) if (re.test(nome)) return cidade;
  return null;
}

// Extrai casa (entre parênteses no fim) e line-up do título do evento.
// Links de divulgação (campo do Notion preenchido pelo marketing, pedido da Marina e da Zerrinha, 07/12/2026): o texto livre vira
// { t: links do Tranquilo por canal, c: link da casa, a: links dos artistas, tu: links da turnê }. A conferência das casas mostrou
// que a maioria usa o link errado (sem rastreio ou de show que já passou); com isso cada um vê o seu link certo no portal.
const MES3 = 'jan|fev|mar|abr|mai|jun|jul|ago|set|out|nov|dez';
export function lerLinksDivulgacao(texto) {
  if (!texto || typeof texto !== 'string') return null;
  const out = { t: [], c: null, a: [], tu: [] };
  const re = /(?:https?:\/\/)?trnql\.app\/([a-z0-9-]+)/gi;
  let m, fim = 0, secao = '';
  while ((m = re.exec(texto))) {
    const antes = texto.slice(fim, m.index); fim = m.index + m[0].length;
    const cab = [...antes.matchAll(/\b(TRANQUILO|ARTISTAS?|CASA)\b\s*(?::|\n)/g)].pop(); if (cab) secao = cab[1].toUpperCase();
    const rotulo = (antes.split(/\n|·/).pop() || '').replace(/\b(TRANQUILO|ARTISTAS?|CASA)\b\s*:/g, '').replace(/[:\s]+$/, '').trim();
    const slug = m[1].toLowerCase(), u = `https://trnql.app/${slug}`;
    const canal = slug.match(/-(instagram|whatsapp|email)$/);
    if (canal) { out.t.push({ c: { instagram: 'Instagram', whatsapp: 'WhatsApp', email: 'E-mail' }[canal[1]], u }); continue; }
    const dentro = rotulo.match(/\(([^)]+)\)/)?.[1];
    if (/-turne$/.test(slug)) { out.tu.push({ n: slug.replace(/-turne$/, ''), u }); continue; }
    if (secao === 'CASA' || /^casa\b/i.test(rotulo) || new RegExp(`^[a-z0-9]+-\\d{1,2}(${MES3})$`).test(slug)) { out.c ||= u; continue; }
    const nome = (dentro || rotulo.replace(/^(artista|turnê)\s*/i, '') || slug.replace(/-[a-z]*\d{1,2}[a-z]{3}$/, '')).trim();
    out.a.push({ n: nome, u });
  }
  return out.t.length || out.c || out.a.length || out.tu.length ? out : null;
}

export function lerTitulo(nome) {
  let resto = nome.replace(/^\d{4}-\d{2}-\d{2}:\s*/, '').replace(/^\d{2}\/\d{2}\/\d{4}\s*—\s*/, '');
  let casa = null;
  const m = resto.match(/\(([^()]*)\)\s*$/);
  if (m) {
    if (!/pendente|registrad|^(sp|mg|rj|df|pr|sc|rs|ba|pe)$/i.test(m[1].trim())) casa = m[1].trim();
    resto = resto.slice(0, m.index).trim();
  }
  const partes = resto.split(/\s+—\s+/).map((s) => s.trim()).filter(Boolean);
  const ultimo = partes.length > 1 ? partes[partes.length - 1] : (/^semana|^#/i.test(partes[0] || '') ? '' : partes[0] || '');
  let candidatos = partes.length > 1 ? ultimo : '';
  if (partes.length === 2 && /^semana \d|^#descubra/i.test(partes[0])) candidatos = partes[1];
  if (!candidatos || cidadeDoTitulo(candidatos) === candidatos || CIDADES_TITULO.some(([c, re]) => re.test(candidatos) && candidatos.length < 25 && !/,| e /.test(candidatos))) {
    return { casa, artistas: [] };
  }
  const itens = candidatos.split(/\s*,\s*/);
  const ultimoItem = itens.pop();
  const sep = ultimoItem.match(/\s+e\s+(?![a-zà-ú]{1,3}\s)(?=[A-ZÀ-Úa-zà-ú0-9])/);
  if (sep && !/^(o|a|os|as|eu)$/i.test(ultimoItem.slice(sep.index + sep[0].length).split(' ')[0])) {
    itens.push(ultimoItem.slice(0, sep.index), ultimoItem.slice(sep.index + sep[0].length));
  } else itens.push(ultimoItem);
  const artistas = itens.flatMap((s) => s.split(/\s*\+\s*/)).map((s) => s.trim().replace(/^e\s+|\s+e$/g, '').trim()).filter((s) => s && !NAO_ARTISTA.test(s));
  return { casa, artistas };
}

function modeloDe(e) {
  if (e.tipo && ref.modelos[e.tipo]) return ref.modelos[e.tipo];
  if (/descubra/i.test(e.nome)) return 'Descubra';
  if (/apresenta/i.test(e.nome)) return 'Apresenta';
  if (e.data < '2026-01-01') return 'Clássico (2023–25)';
  return 'Sem modelo';
}

const ENCERRADO = new Set(['Cancelado', 'Adiado', 'Duplicado']);
// Proposta = data ainda em negociação (calendário do Apresenta, "Avaliando viabilidade", "Data a definir"...). Só existe nos
// painéis internos (aba Funil); nunca vai para a agenda pública nem para os pacotes de artista e casa (04/12/2026: 145
// propostas de jan/fev apareciam na agenda pública desde 25/11). Confirmada = status operacional, ou artista confirmou e a
// casa liberou ou fechou (mesma regra de src/funil.js).
const OPERACIONAL = new Set(['Data confirmada', 'Pré-produção', 'Vendas abertas', 'Em andamento']);
// Trava da publicação (04/12/2026): devolve quantas propostas (ou datas sem confirmação) iriam para fora do funil interno.
// Duas checagens independentes: pelo id das propostas e pelo status de cada data da agenda pública.
const PRE_CONFIRMACAO = new Set(['Avaliando viabilidade', 'Data a definir', 'Sem status', 'Suspenso']);
// Data que pode ir para a agenda pública: não é "Avaliando viabilidade"/"Data a definir"/sem status/"Suspenso" nem
// "Não segue". Data com marcações contraditórias (ex.: "Avaliando viabilidade" e "Fechada") fica fora até alguém acertar no Notion.
export const confirmadaParaAgenda = (e) => !!e && !PRE_CONFIRMACAO.has(e.status) && e.artistica !== 'Não segue';
export function conferirVazamento(comPropostas, agenda, pacotesExternos) {
  const porId = new Map(comPropostas.map((e) => [e.id, e]));
  const propostas = new Set(comPropostas.filter((e) => e.proposta).map((e) => e.id));
  const naAgenda = agenda.filter((x) => propostas.has(x.id)).length;
  const semConfirmacao = agenda.filter((x) => { const e = porId.get(x.id); return !e || PRE_CONFIRMACAO.has(e.status) || e.artistica === 'Não segue'; }).length;
  const nosPacotes = pacotesExternos.flatMap((p) => p.eventos || []).filter((e) => propostas.has(e.id)).length;
  return { naAgenda, semConfirmacao, nosPacotes, total: naAgenda + semConfirmacao + nosPacotes };
}
export function ehProposta(status, e) {
  if (status === 'Realizado' || OPERACIONAL.has(status)) return false;
  if (e.artistica === 'Confirmada pelo artista' && (e.liberacao === 'Liberada' || e.posicao === '✅ Fechada')) return false;
  if (ENCERRADO.has(status)) return ['Em negociação', 'Não segue'].includes(e.artistica);
  return true;
}

export function normalizar(eventosBrutos, titulos = {}, hoje = diaEmSP(new Date().toISOString()), lineup = {}) {
  const nomesCasa = {};
  for (const e of eventosBrutos) {
    const { casa } = lerTitulo(e.nome);
    if (e.casa && casa) (nomesCasa[e.casa] ||= {})[casa] = ((nomesCasa[e.casa] || {})[casa] || 0) + 1;
  }
  const nomeCasa = (id, cidade) => {
    if (!id) return null;
    if (titulos[id]?.nome) return titulos[id].nome;
    if (ref.casas[id]) return ref.casas[id];
    const op = nomesCasa[id];
    if (op) return Object.entries(op).sort((a, b) => b[1] - a[1])[0][0];
    const daFicha = fichaCasas[String(id).replace(/-/g, '')]?.nome;
    if (daFicha) return daFicha;
    return `Casa em ${cidade || 'cidade a definir'} · ${id.slice(0, 4)}`;
  };

  const eventos = eventosBrutos
    .filter((e) => !/^novo evento \(modelo\)$/i.test(e.nome.trim()))
    .map((e) => {
      const cidade = (e.praca && (titulos[e.praca]?.nome || ref.pracas[e.praca])) || cidadeDoTitulo(e.nome) || 'Sem praça';
      const { artistas: doTitulo } = lerTitulo(e.nome);
      // O título já é público; do line-up, só quem está marcado para revelar vai para a agenda pública.
      const lu = lineup[e.id] || [];
      const artistas = [...doTitulo, ...lu.map((a) => a.nome)];
      const artistasPublicos = [...doTitulo, ...lu.filter((a) => a.revelar).map((a) => a.nome)];
      // Vendidos = antecipada + porta. VIP/cortesia não é venda e não entra na estimativa de público.
      const soma = [e.antecipada, e.porta].some((x) => x != null) ? (e.antecipada || 0) + (e.porta || 0) : null;
      const publico = e.publicoNotion ?? e.geral ?? soma;
      const passado = e.data < hoje;
      const status = e.status || (passado ? 'Realizado' : 'Sem status');
      const cap = e.cap ?? titulos[e.casa]?.capacidade ?? null;
      return {
        id: e.id, nome: e.nome, data: e.data, status, cidade,
        modelo: modeloDe(e), casaId: e.casa, casa: nomeCasa(e.casa, cidade), artistas, artistasPublicos,
        publico: publico != null && publico > 0 ? publico : null, vendidos: soma, cap,
        artistica: e.artistica || null, liberacao: e.liberacao || null, posicao: e.posicao || null, apresenta: !!e.apresenta,
        proposta: ehProposta(status, e),
        link: e.link && /^https?:\/\//i.test(e.link) && !/linkdesativado|linkinutilizado/.test(e.link) ? e.link : null, clima: e.clima,
        divulgacao: lerLinksDivulgacao(e.divulgacao),
        realizado: passado && !ENCERRADO.has(status),
        cancelado: ENCERRADO.has(status) && status !== 'Duplicado',
        futuro: !passado && !ENCERRADO.has(status),
      };
    })
    .sort((a, b) => a.data.localeCompare(b.data));
  // Uma grafia só por artista (YOÚN / YOÙN, Giovanni / Giovani Cidreira): a dos apelidos em
  // referencias.json ou, sem apelido, a mais recente. Assim painel, pacotes e códigos contam igual.
  const apelidos = ref.artistas || {};
  const chaveDe = (nome) => chave(apelidos[chave(nome)] || nome);
  const exibido = {};
  for (const e of eventos) for (const nome of e.artistas) exibido[chaveDe(nome)] = apelidos[chave(nome)] || nome;
  for (const e of eventos) {
    e.artistas = [...new Set(e.artistas.map((n) => exibido[chaveDe(n)]))];
    e.artistasPublicos = [...new Set(e.artistasPublicos.map((n) => exibido[chaveDe(n)]))];
  }
  return eventos;
}
