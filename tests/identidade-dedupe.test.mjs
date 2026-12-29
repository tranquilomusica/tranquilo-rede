// Testa o núcleo de agrupamento do backfill de identidade (scripts/identidade-dedupe.mjs).
import { agrupar, semelhantes } from '../scripts/identidade-dedupe.mjs';
import { chave } from '../scripts/dados.mjs';
const ok = (c, m) => { console.log((c ? 'OK   ' : 'FALHA') + ' ' + m); if (!c) process.exitCode = 1; };

// Mesma chave, grafias diferentes (acento) → um grupo só, com apelido e aviso de conferência.
const g1 = agrupar([
  { nome: 'YOÚN', notion_id: 'a' },
  { nome: 'YOÚN', notion_id: 'a' },
  { nome: 'YOÙN', notion_id: 'a' },
]);
ok(g1.length === 1, 'grafias com acento diferente viram um artista só');
ok(g1[0].nome === 'YOÚN', 'a grafia mais frequente vira a canônica');
ok(g1[0].apelidos.join(',') === 'YOÙN', 'a outra grafia vira apelido');
ok(/grafias diferentes/.test(g1[0].conferir || ''), 'grupo com mais de uma grafia é marcado pra conferir');

// Nomes realmente diferentes → grupos separados, sem aviso.
const g2 = agrupar([{ nome: 'Daíra' }, { nome: 'Luê' }]);
ok(g2.length === 2, 'artistas diferentes não são fundidos');
ok(g2.every((x) => x.conferir === null), 'artista único e sem variação não pede conferência');

// Mesmo nome em duas páginas do Notion → possível duplicata no Notion, marcada.
const g3 = agrupar([{ nome: 'Casa do Mães', notion_id: 'x' }, { nome: 'Casa do Mães', notion_id: 'y' }]);
ok(g3.length === 1 && g3[0].notion_ids.length === 2, 'mesmo nome em duas páginas fica num grupo com os dois ids');
ok(/2 páginas no Notion/.test(g3[0].conferir || ''), 'duas páginas com o mesmo nome são marcadas pra conferir');

// Entradas vazias/sem nome são ignoradas.
ok(agrupar([{ nome: '  ' }, {}, null, { nome: 'Ká' }]).length === 1, 'entradas vazias são descartadas');

// semelhantes: grafias próximas viram par de conferência; distantes, não.
const pares = semelhantes([chave('Daíra'), chave('Dayra'), chave('Luê'), chave('Casa X'), chave('Casa X Bar')]);
const temPar = (a, b) => pares.some(([p, q]) => (p === a && q === b) || (p === b && q === a));
ok(temPar('daira', 'dayra'), 'grafias próximas (1 troca) são sugeridas pra conferência');
ok(temPar('casa x', 'casa x bar'), 'um nome contido no outro é sugerido pra conferência');
ok(!temPar('lue', 'daira'), 'nomes distantes não são sugeridos');

console.log('dedupe: ok');
