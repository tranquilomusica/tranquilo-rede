// Gera a lista de conferência de identidade (casas e artistas) a partir do retrato data/*.psv,
// usando o motor identidade-dedupe. Offline, sem Notion, NÃO grava nada. Serve para Isa (artistas)
// e Gui (casas) validarem: mostra nomes iguais/repetidos e nomes parecidos pra conferir.
// Rodar: node scripts/gerar-conferencia.mjs
import { readFile } from 'node:fs/promises';
import { agrupar, semelhantes } from './identidade-dedupe.mjs';
import { chave } from './dados.mjs';

const psv = async (arq, campos) => {
  const txt = await readFile(new URL(`../${arq}`, import.meta.url), 'utf8');
  return txt
    .split('\n')
    .filter((l) => l.trim() && !l.startsWith('#'))
    .map((l) => { const p = l.split('|'); return Object.fromEntries(campos.map((c, i) => [c, (p[i] || '').trim()])); });
};

const CAMPOS_CASA = ['id', 'nome', 'cidade', 'uf', 'cap_pe', 'cap_sentado', 'metragem', 'andares', 'menores', 'avaliacao', 'instagram', 'site', 'rider', 'eventos'];
const CAMPOS_ARTISTA = ['id', 'nome', 'mora', 'generos', 'status', 'instagram', 'spotify', 'youtube', 'deezer', 'site', 'slug', 'tempo_show', 'ja_tocou', 'vezes_manual', 'praca_preferencial', 'bloqueio_ate'];

function relatorio(titulo, itens, localDe) {
  const grupos = agrupar(itens.map((x) => ({ nome: x.nome, notion_id: x.id })));
  const porChave = new Map(grupos.map((g) => [g.chave, g]));
  const dups = grupos.filter((g) => g.conferir);
  const pares = semelhantes(grupos.map((g) => g.chave))
    .map(([a, b]) => [porChave.get(a), porChave.get(b)])
    .filter(([a, b]) => a && b);
  console.log(`\n==== ${titulo} ====`);
  console.log(`nomes no retrato: ${itens.length} · entidades distintas: ${grupos.length} · grupos a juntar/confirmar: ${dups.length} · pares parecidos: ${pares.length}`);
  if (dups.length) {
    console.log(`\n  [A] Mesmo nome ou grafias repetidas — juntar ou confirmar:`);
    for (const g of dups) console.log(`   • ${g.nome}${localDe ? '  (' + (localDe(g.chave) || '?') + ')' : ''} — ${g.conferir}`);
  }
  if (pares.length) {
    console.log(`\n  [B] Nomes parecidos — conferir se é a mesma:`);
    for (const [a, b] of pares) console.log(`   • "${a.nome}"${localDe ? ' (' + (localDe(a.chave) || '?') + ')' : ''}  ~  "${b.nome}"${localDe ? ' (' + (localDe(b.chave) || '?') + ')' : ''}`);
  }
  return { total: itens.length, distintas: grupos.length, dups: dups.length, pares: pares.length };
}

const casas = await psv('data/casas.psv', CAMPOS_CASA);
const artistas = await psv('data/artistas.psv', CAMPOS_ARTISTA);

const localCasa = new Map();
for (const c of casas) {
  const k = chave(c.nome);
  if (!localCasa.has(k)) localCasa.set(k, new Set());
  const loc = [c.cidade, c.uf].filter(Boolean).join('/');
  if (loc) localCasa.get(k).add(loc);
}
relatorio('CASAS — conferência do Gui', casas, (k) => [...(localCasa.get(k) || [])].join(', '));
relatorio('ARTISTAS — conferência da Isa', artistas, null);
