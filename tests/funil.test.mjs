// Funil de eventos (pedido da Marina, 04/12/2026): src/funil.js classifica as datas por etapa e calcula meta, prazo e projeção.
import { readFileSync } from 'node:fs'; import vm from 'node:vm';
const ctx = {}; vm.createContext(ctx);
vm.runInContext(readFileSync(new URL('../src/funil.js', import.meta.url), 'utf8'), ctx);
const F = ctx.TQFunil;
const ok = (c, m) => { console.log((c ? 'OK   ' : 'FALHA') + ' ' + m); if (!c) process.exitCode = 1; };
const hoje = '2026-12-04';

// ---------- etapas ----------
const et = (e) => F.etapa({ d: '2027-02-10', ...e }, hoje);
ok(et({ s: 'Duplicado' }) === null, 'duplicado não conta');
ok(et({ s: 'Cancelado', sa: 'Confirmada pelo artista' }) === 'cancelado', 'cancelado vence qualquer situação');
ok(et({ s: 'Adiado' }) === 'remarcado', 'adiado é remarcação, acompanhada à parte');
ok(F.etapa({ d: '2026-11-10', s: 'Realizado' }, hoje) === 'realizado', 'realizado');
ok(F.etapa({ d: '2026-11-10', s: 'Vendas abertas' }, hoje) === 'sem_baixa', 'data passada com status operacional fica à parte: passou sem baixa no Notion');
ok(F.resumo([{ id: 'sb', d: '2026-12-02', s: 'Vendas abertas' }, { id: 'r', d: '2026-12-01', s: 'Realizado' }], '2026-12', hoje, { meta: 2 }).garantidos === 2, 'sem baixa conta para a meta (data e local confirmados)');
ok(F.tela({ hoje, geradoEm: '2026-12-04T15:00:00Z', fonte: 'API do Notion', funil: [{ id: 'sb', d: '2026-12-02', s: 'Vendas abertas', c: 'Rio' }] }).includes('sem baixa no Notion'), 'tela avisa quem passou sem baixa');
ok(F.etapa({ d: '2026-11-10', s: 'Avaliando viabilidade', sa: 'Em negociação' }, hoje) === 'vencido', 'proposta que passou sem confirmar não vira realizada');
ok(et({ s: 'Avaliando viabilidade', sa: 'Não segue', pc: '✅ Fechada' }) === 'nao_segue', 'não segue sai do funil');
ok(et({ s: 'Avaliando viabilidade', pc: '⛔ Parada' }) === 'travado', 'casa parada = travado');
ok(et({ s: 'Suspenso' }) === 'travado', 'suspenso = travado');
ok(et({ s: 'Vendas abertas' }) === 'confirmado', 'vendas abertas = confirmado');
ok(et({ s: 'Data confirmada' }) === 'confirmado', 'data confirmada = confirmado');
ok(et({ s: 'Avaliando viabilidade', sa: 'Confirmada pelo artista', lc: 'Liberada' }) === 'confirmado', 'artista confirmou + casa liberou = confirmado');
ok(et({ s: 'Avaliando viabilidade', sa: 'Confirmada pelo artista', pc: '✅ Fechada' }) === 'confirmado', 'artista confirmou + casa fechada = confirmado');
ok(et({ s: 'Avaliando viabilidade', sa: 'Confirmada pelo artista', lc: 'A confirmar' }) === 'so_artista', 'só o artista confirmou');
ok(et({ s: 'Avaliando viabilidade', sa: 'Em negociação', pc: '✅ Fechada' }) === 'so_casa', 'só a casa fechou');
ok(et({ s: 'Avaliando viabilidade', sa: 'Em negociação', lc: 'A confirmar' }) === 'negociacao', 'em negociação');
ok(et({ s: 'Data a definir' }) === 'negociacao', 'evento normal sem confirmação = em negociação');

// ---------- prazos ----------
ok(F.prazoOferta('2027-01') === '2026-11-20', 'oferta de janeiro fecha em 20/11');
ok(F.prazoOferta('2027-03') === '2027-01-20', 'oferta de março fecha em 20/01');
ok(F.mesMais('2026-12', 1) === '2027-01' && F.mesMais('2027-01', -2) === '2026-11', 'virada de ano');

// ---------- resumo de um mês ----------
const neg = (d, extra = {}) => ({ id: d + Math.random(), d, s: 'Avaliando viabilidade', sa: 'Em negociação', lc: 'A confirmar', ap: true, h: 'Casa A', ...extra });
const datas = [
  neg('2027-01-10'), neg('2027-01-12'), neg('2027-01-25'), neg('2027-01-26', { h: 'Casa B' }), neg('2027-01-27', { sa: 'Não segue' }),
  { id: 'v', d: '2027-01-30', s: 'Vendas abertas', h: 'Casa C' }, { id: 'n', d: '2027-01-15', s: 'Data a definir', h: 'Casa C' }, // evento normal: sem regra de 45 dias
  { id: 'x', d: '2027-01-20', s: 'Cancelado', h: 'Casa A' },
];
const r = F.resumo(datas, '2027-01', hoje, { meta: 10, taxa: 0.5 });
ok(r.garantidos === 1, `1 garantido (veio ${r.garantidos})`);
ok(r.emJogo.length === 5, `5 em jogo (veio ${r.emJogo.length})`);
ok(r.fora === 2 && r.dentro === 3, `Apresenta antes de 18/01 só com exceção: 2 fora, 3 dentro (veio ${r.fora}/${r.dentro})`);
ok(r.projecao === 1 + Math.round(3 * 0.5), `projeção = garantidos + dentro × conversão (veio ${r.projecao})`);
ok(r.falta === 9 && r.precisaNegociar === 18 && r.deficit === 15, `faltam 9, pede 18 negociadas, faltam 15 no funil (veio ${r.falta}/${r.precisaNegociar}/${r.deficit})`);
ok(r.sinal === 'vermelho', 'abaixo da meta = vermelho');
ok(r.n.cancelado === 1 && r.n.nao_segue === 1, 'cancelado e não segue contados à parte');
ok(r.casas === 3, `3 casas com data viva (veio ${r.casas})`);
ok(r.diasPrazo < 0, 'prazo da oferta de janeiro já passou em 04/12');
ok(F.resumo(datas, '2027-01', hoje, { meta: 1 }).sinal === 'verde', 'meta atingida = verde');
ok(F.resumo(datas, '2027-01', hoje, { meta: 3, taxa: 0.7 }).sinal === 'amarelo', 'meta ao alcance da projeção = amarelo');
ok(F.resumo(datas, '2027-01', hoje).sinal === 'sem_meta', 'sem meta, sem semáforo');

// ---------- histórico ----------
const hist = F.historico([{ d: '2026-11-03', s: 'Realizado' }, { d: '2026-11-04', s: 'Realizado' }, { d: '2026-11-05', s: 'Cancelado' }, { d: '2026-11-06', s: 'Adiado' }, { d: '2026-11-07', s: 'Avaliando viabilidade', sa: 'Não segue' }], hoje);
const nov = hist.find((h) => h.mes === '2026-11');
ok(nov.realizado === 2 && nov.cancelado === 1 && nov.remarcado === 1 && nov.taxa === 0.5, 'novembro: 2 de 4 aconteceram (não segue fica fora da conta)');

// ---------- metas ----------
const m = F.lerMetas('2027-01:40, 2027-02:45,2027-03:60 lixo');
ok(m['2027-01'] === 40 && m['2027-03'] === 60 && Object.keys(m).length === 3, 'lê metas do segredo e ignora o que não é meta');

// ---------- tela ----------
const html = F.tela({ hoje, funil: datas.map((e) => ({ ...e, c: 'São Paulo', a: ['Artista <b>'] })) }, { metas: { '2027-01': 10 } });
ok(html.includes('Funil de eventos') && html.includes('Janeiro de 2027'), 'tela monta os meses');
ok(!html.includes('<b>\'') && html.includes('Artista &lt;b&gt;'), 'nome de artista é escapado');
ok(html.includes('só com exceção'), 'tela avisa quem está fora do prazo');

// ---------- propostas fora da agenda pública e dos pacotes de artista e casa (scripts/dados.mjs) ----------
const { ehProposta, normalizar } = await import('../scripts/dados.mjs');
ok(ehProposta('Avaliando viabilidade', { artistica: 'Em negociação' }), 'proposta em negociação é proposta');
ok(ehProposta('Avaliando viabilidade', { artistica: 'Não segue' }), 'não segue é proposta (nunca vai a público)');
ok(ehProposta('Cancelado', { artistica: 'Em negociação' }), 'proposta cancelada antes de confirmar continua interna');
ok(!ehProposta('Cancelado', {}), 'evento normal cancelado não é proposta');
ok(!ehProposta('Vendas abertas', {}) && !ehProposta('Realizado', {}), 'vendas abertas e realizado não são proposta');
ok(!ehProposta('Avaliando viabilidade', { artistica: 'Confirmada pelo artista', liberacao: 'Liberada' }), 'artista confirmou + casa liberou: sai do funil e vai para a agenda');
ok(ehProposta('Avaliando viabilidade', { artistica: 'Confirmada pelo artista', liberacao: 'A confirmar' }), 'só o artista confirmou: continua interna');
const ns = normalizar([
  { id: 'p', nome: 'Proposta — Santo André — Artista X', status: 'Avaliando viabilidade', data: '2027-01-07', artistica: 'Em negociação', apresenta: true },
  { id: 'v', nome: '2026-12-15: São Paulo — Artista Y', status: 'Vendas abertas', data: '2026-12-15' },
], {}, hoje);
ok(ns.find((e) => e.id === 'p').proposta && !ns.find((e) => e.id === 'v').proposta, 'normalizar marca a proposta para o build tirar da agenda pública');

// ---------- trava da publicação (scripts/build.mjs para se isto der diferente de zero) ----------
const { conferirVazamento } = await import('../scripts/dados.mjs');
const todasN = normalizar([
  { id: 'p', nome: 'Proposta — Cidade — Artista X', status: 'Avaliando viabilidade', data: '2027-01-07', artistica: 'Em negociação' },
  { id: 'q', nome: 'Proposta — Cidade — Artista Z', status: 'Vendas abertas', data: '2027-01-09' },
  { id: 'v', nome: '2026-12-15: São Paulo — Artista Y', status: 'Vendas abertas', data: '2026-12-15' },
], {}, hoje);
const limpa = conferirVazamento(todasN, todasN.filter((e) => !e.proposta && e.futuro), [{ eventos: [{ id: 'v' }] }]);
ok(limpa.total === 0, 'publicação limpa passa pela trava');
ok(conferirVazamento(todasN, todasN.filter((e) => e.futuro || e.proposta), []).naAgenda === 1, 'trava pega proposta na agenda pública');
ok(conferirVazamento(todasN, [], [{ eventos: [{ id: 'p' }] }]).nosPacotes === 1, 'trava pega proposta no pacote de artista ou casa');
ok(conferirVazamento(todasN, [{ id: 'fantasma' }], []).semConfirmacao === 1, 'trava pega data da agenda que não existe no Notion');
const semStatus = normalizar([{ id: 's', nome: 'Evento — Cidade', status: null, data: '2027-02-01' }], {}, hoje);
ok(conferirVazamento(semStatus, semStatus, []).total > 0, 'trava pega data futura sem status (segunda checagem, independente do id)');

// ---------- capacidade das casas (base Casas de Shows, liberada para a integração em 05/12) ----------
const { capacidadeDaCasa } = await import('../scripts/dados.mjs');
const N = (n) => ({ type: 'number', number: n }), Fo = (n) => ({ type: 'formula', formula: { type: 'number', number: n } });
ok(capacidadeDaCasa({ 'Capacidade consolidada de pessoas sentadas': Fo(120), 'Capacidade máxima sentado (informada)': N(100) }) === 120, 'capacidade: usa a consolidada quando existe');
ok(capacidadeDaCasa({ 'Capacidade máxima em pé (informada)': N(300), 'Capacidade máxima sentado (informada)': N(150) }) === 150, 'capacidade: sentado vem antes do em pé');
ok(capacidadeDaCasa({ 'Capacidade máxima em pé (informada)': N(300) }) === 180, 'capacidade: só em pé vira 60%');
ok(capacidadeDaCasa({ Nome: { type: 'title' } }) === null, 'capacidade: sem dado fica vazia');
const rc = F.resumo([{ id: 'a', d: '2027-01-10', s: 'Vendas abertas', x: 120 }, { id: 'b', d: '2027-01-11', s: 'Data confirmada' }, { id: 'c', d: '2027-01-12', s: 'Avaliando viabilidade', x: 500 }], '2027-01', hoje);
ok(rc.lugares === 120 && rc.semLugar === 1, `lugares somam só as datas garantidas (veio ${rc.lugares}/${rc.semLugar})`);
ok(F.tela({ hoje, funil: [{ id: 'a', d: '2027-01-10', s: 'Vendas abertas', x: 120, h: 'Casa' }] }).includes('120</b> lugares'), 'tela mostra os lugares garantidos');

// ---------- o que destrava e prospecção (07/12/2026) ----------
const fd = [
  { id: 'd1', d: '2027-02-10', s: 'Avaliando viabilidade', sa: 'Confirmada pelo artista', lc: 'A confirmar', h: 'Casa X', c: 'SP', a: ['Bia'] },
  { id: 'd2', d: '2027-02-11', s: 'Avaliando viabilidade', sa: 'Confirmada pelo artista', lc: 'A confirmar', h: 'Casa X', c: 'SP', a: ['Ana'] },
  { id: 'd3', d: '2027-02-12', s: 'Avaliando viabilidade', sa: 'Em negociação', lc: 'Liberada', h: 'Casa Y', c: 'BH', a: ['Carol Biazin'] },
];
const rd = F.resumo(fd, '2027-02', hoje);
const htmlD = F.destrava(rd);
ok(htmlD.includes('Casa X</b> · 2 datas'), 'destrava agrupa por casa as datas que só esperam a casa');
ok(htmlD.includes('Carol Biazin</b> · 1 data'), 'destrava agrupa por artista as datas que só esperam o artista');
ok(!htmlD.includes('DESCUBRA'), 'destrava não cobra mais Descubra (produto pausado depois de dezembro)');
const prosp = { gerado: '2026-12-03', fonte: 'Ranking', nota: '', referencias: '', meta_evento: 120, artistas: [{ n: 'Carol Biazin', p: 2604, pr: 'SP', cf: 'média', f: 'solo' }, { n: 'Rael', p: 2398, pr: 'SP', cf: 'baixa', f: 'solo' }, { n: 'Tofani', p: 101, f: 'dupla' }] };
const htmlP = F.telaProspeccao({ hoje, funil: [...fd, { id: 't', d: '2027-01-15', s: 'Avaliando viabilidade', a: ['FBC + Tofani'] }], prospeccao: prosp });
ok(htmlP.includes('<b>Rael</b>'), 'prospecção lista quem não está no funil');
ok(!htmlP.includes('<b>Carol Biazin</b>') && htmlP.includes('Carol Biazin · 1 proposta'), 'quem já está numa proposta sai da lista principal');
ok(htmlP.includes('Tofani · 1 proposta'), 'acha o artista dentro de uma dupla ("FBC + Tofani")');
ok(F.telaProspeccao({ hoje, funil: [{ id: 'f', d: '2027-01-15', s: 'Avaliando viabilidade', a: ['Francisco El Hombre'] }], prospeccao: { ...prosp, artistas: [{ n: 'Fran', p: 800, pr: 'SP', cf: 'média', f: 'solo' }] } }).includes('<b>Fran</b>'), 'nome curto não casa com pedaço de outro nome (Fran ≠ Francisco)');

// ---------- links de divulgação (07/12/2026) ----------
const { lerLinksDivulgacao: LD } = await import('../scripts/dados.mjs');
const ld1 = LD('TRANQUILO\nInstagram: trnql.app/sp07dez-instagram\nWhatsApp: trnql.app/sp07dez-whatsapp\n\nARTISTAS\nGustavito: trnql.app/gustavito-sp07dez\n\nCASA\nRooftap: trnql.app/rooftap-07dez');
ok(ld1.c === 'https://trnql.app/rooftap-07dez' && ld1.t.length === 2 && ld1.a[0].n === 'Gustavito', 'links: formato em blocos (casa, canais, artista)');
const ld2 = LD('Tranquilo: trnql.app/sa10dez-instagram · Artista (Medulla): trnql.app/medulla-santoandre10dez · turnê: trnql.app/medulla-turne');
ok(ld2.c === null && ld2.a[0].n === 'Medulla' && ld2.tu[0].n === 'medulla', 'links: formato em linha, sem link da casa');
const ld3 = LD('CASA: trnql.app/herval-14dez\nARTISTAS: Artista (Castello Branco): trnql.app/castello-branco-santos14dez');
ok(ld3.c === 'https://trnql.app/herval-14dez' && ld3.a[0].n === 'Castello Branco', 'links: casa e artista na mesma linha de seção');
ok(LD('') === null && LD('sem link nenhum') === null, 'links: campo vazio vira null');

// ---------- shows que preocupam (07/12/2026) ----------
const pre = { leitura: '2026-12-03', fonte: 'teste', shows: [{ show: 'Já foi', d: '2026-12-01', casa: 'X', venda: 1, cliques: 0, porque: 'a' }, { show: 'Medulla BH', d: '2026-12-13', casa: 'Distrital', venda: 9, cliques: 2, porque: 'link errado' }] };
const hp = F.telaPreocupacao({ hoje: '2026-12-07', preocupacao: pre, eventos: [{ id: 'm', d: '2026-12-13', h: 'Distrital', c: 'Belo Horizonte', x: 150 }] });
ok(hp.includes('Medulla BH') && !hp.includes('Já foi') && hp.includes('1 show da leitura já passou'), 'preocupação: show que passou sai da lista');
ok(hp.includes('faltam 6 dias') && hp.includes('de 150 (6%)') && hp.includes('sem link da casa no Notion') && hp.includes('data-ev="m"'), 'preocupação: dias, capacidade, link e ficha vêm do Notion');
ok(hp.includes('Leitura de 4 dias atrás'), 'preocupação: avisa leitura velha');
const hp2 = F.telaPreocupacao({ hoje: '2026-12-07', preocupacao: { leitura: '2026-12-07', anterior: '2026-12-03', fonte: 't', shows: [{ show: 'A', d: '2026-12-10', casa: 'X', venda: 20, antes: 20, cliques: 1, porque: '' }, { show: 'B', d: '2026-12-11', casa: 'X', venda: 38, antes: 17, cliques: 1, porque: '' }] }, eventos: [] });
ok(hp2.includes('parado desde 03/12') && hp2.includes('+21 desde 03/12') && !hp2.includes('dias atrás'), 'preocupação: mostra a evolução desde a leitura anterior');
// Cada etapa abre a lista das datas dela (Marina, 17/12/2026: "quais os confirmados").
const htE = F.tela({ hoje: '2026-12-17', geradoEm: '2026-12-17T15:00:00Z', fonte: 't', funil: [
  { id: 'c1', d: '2027-01-12', s: 'Vendas abertas', c: 'Florianópolis', h: 'Casa A', a: ['Marcelo Tofani'] },
  { id: 'c2', d: '2027-01-13', s: 'Vendas abertas', c: 'Porto Alegre', h: 'Casa B', a: ['FBC'] },
  { id: 'x1', d: '2027-01-10', s: 'Cancelado', c: 'Brasília' }] }, { metas: { '2027-01': 30 } });
ok(/data-funil-etapa="2027-01\|confirmado"[^]*?12\/01 · Florianópolis · Casa A · Marcelo Tofani[^]*?13\/01 · Porto Alegre/.test(htE) && /data-ev="c1"/.test(htE), 'etapa "Confirmado" abre as datas dela, clicáveis');
ok(/title="12\/01 · Florianópolis · Casa A · Marcelo Tofani\n13\/01/.test(htE), 'passar o mouse na etapa mostra as datas');
ok(/data-funil-etapa="2027-01\|cancelado"[^]*?10\/01 · Brasília · sem casa/.test(htE), 'cancelados também listados');

// ---------- trimestre, funil de artistas e "quantos prospectar" (reunião com o Thales, 17/12/2026) ----------
{
  const h = '2026-12-18';
  ok(F.triDe('2027-02') === '2027-T1' && F.triDe('2026-12') === '2026-T4', 'trimestre do mês');
  const ds = [
    { id: 'j1', d: '2027-01-10', s: 'Vendas abertas', a: ['Ana'] },
    { id: 'j2', d: '2027-01-20', s: 'Avaliando viabilidade', sa: 'Em negociação', a: ['Bia'] },
    { id: 'f1', d: '2027-02-10', s: 'Avaliando viabilidade', sa: 'Confirmada pelo artista', lc: 'A confirmar', a: ['Caio'] },
    { id: 'f2', d: '2027-02-11', s: 'Avaliando viabilidade', sa: 'Não segue', a: ['Duda'] },
    { id: 'm1', d: '2027-03-05', s: 'Avaliando viabilidade', sa: 'Em negociação', a: ['Ana'] },
    // histórico: 3 artistas com proposta em outubro/novembro, 2 fizeram show (Ana 2 datas, Bia 1)
    { id: 'o1', d: '2026-10-05', s: 'Realizado', a: ['Ana'] }, { id: 'o2', d: '2026-11-05', s: 'Realizado', a: ['Ana'] },
    { id: 'o3', d: '2026-11-06', s: 'Realizado', a: ['Bia'] }, { id: 'o4', d: '2026-11-07', s: 'Cancelado', a: ['Eva'] },
  ];
  const t = F.trimestre(ds, '2027-T1', h, { metas: { '2027-01': 10, '2027-02': 10, '2027-03': 10 }, taxa: 0.5 });
  ok(t.meta === 30 && t.garantidos === 1, `1º tri: meta 30, 1 garantido (veio ${t.meta}/${t.garantidos})`);
  ok(t.falta === 29, `falta é a soma mês a mês (veio ${t.falta})`);
  const t2 = F.trimestre([...ds, ...Array.from({ length: 12 }, (_, i) => ({ id: 'x' + i, d: '2027-01-0' + (1 + (i % 9)), s: 'Data confirmada' }))], '2027-T1', h, { metas: { '2027-01': 10, '2027-02': 1 } });
  ok(t2.falta === 1, `sobra de janeiro não cobre fevereiro (veio ${t2.falta})`);
  ok(t2.mesesComMeta === 2, 'conta quantos meses têm meta');

  const P = { hoje: h, funil: ds, prospeccao: { artistas: [{ n: 'Ana' }, { n: 'Fê' }, { n: 'Gil' }] } };
  const g = F.funilArtistas(P);
  ok(g.ganho.join() === 'Ana,Caio', `ganho comercial = confirmou alguma data (veio ${g.ganho})`);
  ok(g.em_conversa.join() === 'Bia', `em conversa = proposta sem confirmação (veio ${g.em_conversa})`);
  ok(g.parado.join() === 'Duda', 'não segue fica parado');
  ok(g.nao_iniciado.join() === 'Fê,Gil', `não abordados = lista de prospecção sem proposta (veio ${g.nao_iniciado})`);
  ok(F.funilArtistas(P, { de: '2027-03-01', ate: '2027-03-31' }).em_conversa.join() === 'Ana', 'janela de datas: Ana está em conversa em março');

  const hi = F.historicoArtistas(ds, h);
  ok(hi.artistas === 3 && hi.fizeram === 2, `histórico: 2 de 3 artistas fizeram show (veio ${hi.fizeram}/${hi.artistas})`);
  ok(Math.abs(hi.datasPorTri - 0.75) < 1e-9, `datas por artista por trimestre = 3 datas ÷ 2 artistas ÷ 2 trimestres (veio ${hi.datasPorTri})`);

  const c = F.calculadora({ falta: 120 }, { emConversa: 10, naLista: 30, datasPorArtista: 6, conversao: 0.4 });
  ok(c.fechar === 20 && c.rendem === 4 && c.faltaFechar === 16 && c.abordar === 40, `120 datas ÷ 6 = 20 artistas; 4 dos em conversa; abordar 40 (veio ${c.fechar}/${c.rendem}/${c.faltaFechar}/${c.abordar})`);
  ok(c.sobraLista === -10, 'lista de prospecção curta: faltam 10 nomes');
  ok(F.calculadora({ falta: null }) === null, 'sem meta, sem conta');

  const html = F.tela({ ...P, geradoEm: '2026-12-18T12:00:00Z', fonte: 'teste' }, { metas: { '2027-01': 10, '2027-02': 10, '2027-03': 10 }, visao: 'trimestre' });
  ok(html.includes('1º trimestre de 2027') && html.includes('funil-tri'), 'visão por trimestre mostra o cartão do trimestre');
  ok(html.includes('Funil de artistas') && html.includes('Quantos artistas prospectar') && html.includes('data-funil-calc="2027-T1"'), 'tela traz funil de artistas e a calculadora');
  ok(!F.tela({ ...P, geradoEm: '2026-12-18T12:00:00Z' }, { metas: {} }).includes('funil-tri'), 'visão por mês continua o padrão');
}
