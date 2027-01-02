// Núcleo do backfill de identidade única: agrupa nomes crus (de artistas ou de casas) em
// entidades canônicas, usando a mesma chave() do dados.mjs, guardando as variações de grafia
// e marcando o que precisa de conferência humana ("zero duplicado"). Puro e testável — quem lê
// o Notion e grava no banco é o importar-identidade.mjs; aqui fica só a decisão de agrupamento.
import { chave } from './dados.mjs';

// itens: [{ nome, notion_id? }]. Agrupa por chave(nome). A grafia canônica é a mais frequente
// (empate: a primeira vista); as demais viram "apelidos". "conferir" avisa quando o grupo reúne
// mais de uma página do Notion com o mesmo nome, ou mais de uma grafia — casos pra olho humano.
export function agrupar(itens) {
  const grupos = new Map();
  for (const it of itens || []) {
    const nome = String(it?.nome ?? '').trim();
    if (!nome) continue;
    const k = chave(nome);
    if (!k) continue;
    if (!grupos.has(k)) grupos.set(k, { chave: k, grafias: new Map(), notion_ids: [] });
    const g = grupos.get(k);
    g.grafias.set(nome, (g.grafias.get(nome) || 0) + 1);
    if (it.notion_id && !g.notion_ids.includes(it.notion_id)) g.notion_ids.push(it.notion_id);
  }
  return [...grupos.values()]
    .map((g) => {
      const grafias = [...g.grafias.entries()].sort((a, b) => b[1] - a[1] || 0);
      const nome = grafias[0][0];
      const apelidos = grafias.slice(1).map(([n]) => n);
      const motivos = [];
      if (g.notion_ids.length > 1) motivos.push(`${g.notion_ids.length} páginas no Notion com o mesmo nome`);
      if (apelidos.length) motivos.push(`grafias diferentes: ${[nome, ...apelidos].join(' / ')}`);
      return { chave: g.chave, nome, apelidos, notion_ids: g.notion_ids, conferir: motivos.join('; ') || null };
    })
    .sort((a, b) => a.nome.localeCompare(b.nome, 'pt'));
}

// Pares de chaves suspeitas de serem a MESMA entidade (grafias próximas): uma contém a outra,
// ou diferem por uma edição só. Não decide nada — vira a lista curta de conferência pra Isa/Gui.
export function semelhantes(chaves) {
  const u = [...new Set((chaves || []).filter(Boolean))];
  const pares = [];
  for (let i = 0; i < u.length; i++)
    for (let j = i + 1; j < u.length; j++) if (proximas(u[i], u[j])) pares.push([u[i], u[j]]);
  return pares;
}

function proximas(a, b) {
  if (a === b) return false;
  if (distancia(a, b) <= 1) return true;
  return contemPalavras(a, b) || contemPalavras(b, a);
}

// true quando as palavras do nome curto aparecem inteiras e seguidas dentro do longo
// (ex.: "deraiz" dentro de "casa bar deraiz floripa"). Evita casar pedaço solto ("lab" em "klabin").
function contemPalavras(curto, longo) {
  const c = curto.split(' ').filter(Boolean);
  const l = longo.split(' ').filter(Boolean);
  if (c.length >= l.length) return false;
  if (c.length === 1 && c[0].length < 4) return false; // palavra única muito curta gera ruído
  for (let i = 0; i + c.length <= l.length; i++) {
    let bate = true;
    for (let j = 0; j < c.length; j++) if (l[i + j] !== c[j]) { bate = false; break; }
    if (bate) return true;
  }
  return false;
}

// Distância de edição com teto 1 (barata): 0, 1, ou 2 para "mais que uma".
function distancia(a, b) {
  if (Math.abs(a.length - b.length) > 1) return 2;
  let i = 0, j = 0, dif = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++dif > 1) return 2;
    if (a.length > b.length) i++;
    else if (a.length < b.length) j++;
    else { i++; j++; }
  }
  if (i < a.length || j < b.length) dif++;
  return dif > 1 ? 2 : dif;
}
