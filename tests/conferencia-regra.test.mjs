// Regra da conferência da agenda (scripts/conferencia-regra.mjs): o que tem de estar no ar, o que é contraditório (aviso)
// e o que fica de fora. Deve bater com a publicação (scripts/dados.mjs: confirmadaParaAgenda) nos casos abaixo.
import { classificar } from '../scripts/conferencia-regra.mjs';
import { confirmadaParaAgenda } from '../scripts/dados.mjs';
const ok = (c, m) => { console.log((c ? 'OK   ' : 'FALHA') + ' ' + m); if (!c) process.exitCode = 1; };
const fechada = { artistica: 'Confirmada pelo artista', posicao: '✅ Fechada' };

ok(classificar({ status: 'Data confirmada' }) === 'agenda', 'status operacional vai para a agenda');
ok(classificar({ status: 'Vendas abertas', artistica: 'Não segue' }) === null, '"Não segue" nunca vai para a agenda');
ok(classificar({ status: 'Realizado', ...fechada }) === 'agenda', 'artista confirmou e casa fechou: agenda');
ok(classificar({ status: 'Avaliando viabilidade', ...fechada }) === 'contraditoria', 'fechada com Status "Avaliando viabilidade" é contraditória (aviso, não falha)');
ok(classificar({ status: null, artistica: 'Confirmada pelo artista', liberacao: 'Liberada' }) === 'contraditoria', 'fechada sem status é contraditória');
ok(classificar({ status: 'Suspenso', ...fechada }) === 'contraditoria', 'fechada e suspensa é contraditória');
ok(classificar({ status: 'Cancelado', ...fechada }) === null, 'cancelada fica de fora');
ok(classificar({ status: 'Avaliando viabilidade', artistica: 'Em negociação', posicao: '✅ Fechada' }) === null, 'sem o artista confirmar, é proposta: fora');
ok(classificar({ status: 'Avaliando viabilidade', artistica: 'Confirmada pelo artista' }) === null, 'sem a casa liberar ou fechar, é proposta: fora');

// Mesma decisão da publicação: o que a conferência cobra na agenda, o build publica; o contraditório, o build segura.
const casos = [
  { status: 'Data confirmada', artistica: null }, { status: 'Avaliando viabilidade', ...fechada },
  { status: 'Sem status', ...fechada }, { status: 'Realizado', ...fechada }, { status: 'Data a definir', ...fechada },
];
for (const c of casos) {
  const t = classificar(c), publica = confirmadaParaAgenda({ status: c.status || 'Sem status', artistica: c.artistica });
  ok((t === 'agenda') === publica, `conferência e publicação concordam (${c.status})`);
}
