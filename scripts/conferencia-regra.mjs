// Regra da conferência da agenda pública (scripts/conferir-agenda.mjs), escrita de novo de propósito a partir do Notion cru,
// sem usar a lógica do build. Fica aqui só para poder ser testada.
// 28/12/2026: datas com artista confirmado e casa fechada, mas com o Status ainda em "Avaliando viabilidade" (ou outro de
// antes da confirmação), são contraditórias. O build as deixa fora da agenda de propósito (10/12/2026). A conferência
// cobrava essas datas como "faltando" e ficava vermelha em toda publicação, um alarme falso que escondia os reais.
// Agora elas viram AVISO (o time acerta o Status no Notion); FALHA fica só para o que é erro de publicação.
export const OPERACIONAL = ['Data confirmada', 'Pré-produção', 'Vendas abertas', 'Em andamento'];
export const PRE_CONFIRMACAO = ['Avaliando viabilidade', 'Data a definir', 'Sem status', 'Suspenso'];
const ENCERRADO = ['Cancelado', 'Adiado', 'Duplicado'];

// Devolve 'agenda' (tem de estar no ar), 'contraditoria' (confirmada pelos dois lados, Status ainda de antes) ou null.
export function classificar({ status, artistica, liberacao, posicao }) {
  if (artistica === 'Não segue') return null;
  const st = status || 'Sem status';
  if (OPERACIONAL.includes(st)) return 'agenda';
  const casaOk = liberacao === 'Liberada' || posicao === '✅ Fechada';
  if (artistica !== 'Confirmada pelo artista' || !casaOk || ENCERRADO.includes(st)) return null;
  return PRE_CONFIRMACAO.includes(st) ? 'contraditoria' : 'agenda';
}
