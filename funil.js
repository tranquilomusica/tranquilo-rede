// Funil de eventos por mês (pedido da Marina, 04/12/2026, a partir da reunião de OKRs com o Thales).
// Mede ETAPAS, não pessoas: quantas datas de cada mês estão realizadas, confirmadas (artista + casa), no meio do caminho,
// em negociação, travadas, remarcadas, canceladas ou fora. Mostra o que falta para a meta e quanto a negociação precisa render.
// Definição combinada na reunião: conta evento com data e local confirmados; cancelamento desconta; remarcação e
// realização são acompanhadas à parte. Só lógica e texto (sem acesso a nada); a tela chama TQFunil.tela(P, opcoes).
"use strict";
(function (g) {
  const OPERACIONAL = new Set(["Data confirmada", "Pré-produção", "Vendas abertas", "Em andamento"]);
  const ETAPAS = [
    ["realizado", "Realizado", "b-good"],
    ["sem_baixa", "Passou, falta dar baixa no Notion", "b-warn"],
    ["confirmado", "Confirmado (artista e casa)", "b-good"],
    ["so_artista", "Artista confirmou, casa pendente", "b-warn"],
    ["so_casa", "Casa fechada, artista pendente", "b-warn"],
    ["negociacao", "Em negociação", ""],
    ["travado", "Travado ou parado", "b-crit"],
    ["vencido", "Data passou sem confirmar", "b-crit"],
    ["remarcado", "Remarcado ou adiado", "b-warn"],
    ["cancelado", "Cancelado", "b-crit"],
    ["nao_segue", "Não segue", ""],
  ];
  const NOME = Object.fromEntries(ETAPAS.map(([k, t]) => [k, t]));
  const COR = Object.fromEntries(ETAPAS.map(([k, , c]) => [k, c]));
  const EM_JOGO = ["so_artista", "so_casa", "negociacao"];
  const PRAZO_APRESENTA = 45; // dias entre fechar e o show (contrato do Apresenta)
  const MESES = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];

  const somaDias = (iso, n) => new Date(Date.parse(iso + "T12:00:00Z") + n * 864e5).toISOString().slice(0, 10);
  const diasEntre = (a, b) => Math.round((Date.parse(b + "T12:00:00Z") - Date.parse(a + "T12:00:00Z")) / 864e5);
  const mesMais = (m, n) => { const [y, mm] = m.split("-").map(Number), d = new Date(Date.UTC(y, mm - 1 + n, 1)); return d.toISOString().slice(0, 7); };
  const nomeMes = (m) => `${MESES[+m.slice(5, 7) - 1]} de ${m.slice(0, 4)}`;
  const maiuscula = (t) => t.charAt(0).toUpperCase() + t.slice(1);
  const quando = (iso) => { try { return new Date(iso).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }); } catch { return iso || "?"; } };
  const ddmm = (iso) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;

  // Etapa de uma data. Campos: d (dia), s (Status), sa (Situação artística), lc (Liberação da casa), pc (Posição da casa).
  function etapa(e, hoje) {
    const s = e.s || "";
    if (s === "Duplicado") return null;
    if (s === "Cancelado") return "cancelado";
    if (s === "Adiado") return "remarcado";
    if (s === "Realizado") return "realizado";
    // Data e local confirmados e a data já passou, mas o Notion não diz se aconteceu: conta para a meta (definição combinada:
    // data e local confirmados), mas aparece à parte até alguém mudar o status para Realizado (04/12/2026).
    if (e.d < hoje && OPERACIONAL.has(s)) return "sem_baixa";
    if (e.sa === "Não segue") return "nao_segue";
    if (s === "Suspenso" || e.pc === "⛔ Parada") return "travado";
    if (OPERACIONAL.has(s)) return "confirmado";
    const artista = e.sa === "Confirmada pelo artista", casa = e.lc === "Liberada" || e.pc === "✅ Fechada";
    if (e.d < hoje) return "vencido";
    if (artista && casa) return "confirmado";
    if (artista) return "so_artista";
    if (casa) return "so_casa";
    return "negociacao";
  }

  // Prazo da oferta fechada (regra da curadoria): dia 20 do segundo mês anterior. Janeiro → 20/11; março → 20/01.
  const prazoOferta = (m) => `${mesMais(m, -2)}-20`;

  // Taxa histórica de "chegou ao calendário e aconteceu": realizados ÷ (realizados + cancelados + remarcados), meses fechados.
  function historico(datas, hoje, meses = 6) {
    const atual = hoje.slice(0, 7), linhas = [];
    for (let i = meses; i >= 1; i--) {
      const m = mesMais(atual, -i), doMes = datas.filter((e) => e.d.startsWith(m)).map((e) => etapa(e, hoje)).filter(Boolean);
      const n = (k) => doMes.filter((x) => x === k).length;
      const realizado = n("realizado") + n("sem_baixa"), cancelado = n("cancelado"), remarcado = n("remarcado"), base = realizado + cancelado + remarcado;
      linhas.push({ mes: m, realizado, cancelado, remarcado, taxa: base ? realizado / base : null });
    }
    return linhas;
  }

  // Resumo de um mês: contagens por etapa, o que está garantido, o que está em jogo (dentro e fora do prazo) e a projeção.
  function resumo(datas, mes, hoje, { meta = null, taxa = 0.5 } = {}) {
    const linhas = datas.filter((e) => e.d.startsWith(mes)).map((e) => ({ ...e, etapa: etapa(e, hoje) })).filter((e) => e.etapa);
    const n = Object.fromEntries(ETAPAS.map(([k]) => [k, linhas.filter((e) => e.etapa === k).length]));
    const corte = somaDias(hoje, PRAZO_APRESENTA);
    const emJogo = linhas.filter((e) => EM_JOGO.includes(e.etapa)).map((e) => ({ ...e, foraPrazo: !!e.ap && e.d < corte }));
    const dentro = emJogo.filter((e) => !e.foraPrazo).length, fora = emJogo.length - dentro;
    const garantidos = n.realizado + n.sem_baixa + n.confirmado;
    const projecao = garantidos + Math.round(dentro * taxa);
    const falta = meta == null ? null : Math.max(0, meta - garantidos);
    const precisaNegociar = falta == null ? null : Math.ceil(falta / (taxa || 1));
    const casas = new Set(linhas.filter((e) => ["realizado", "sem_baixa", "confirmado", ...EM_JOGO].includes(e.etapa)).map((e) => e.h || e.k).filter(Boolean)).size;
    // Lugares: capacidade das casas (Notion, base Casas de Shows) somada nas datas garantidas. É teto de público, não previsão.
    const comLugar = linhas.filter((e) => ["realizado", "sem_baixa", "confirmado"].includes(e.etapa));
    const lugares = comLugar.reduce((t, e) => t + (e.x > 0 ? e.x : 0), 0), semLugar = comLugar.filter((e) => !(e.x > 0)).length;
    const prazo = prazoOferta(mes), diasPrazo = diasEntre(hoje, prazo);
    let sinal = "sem_meta";
    if (meta != null) sinal = garantidos >= meta ? "verde" : projecao >= meta ? "amarelo" : "vermelho";
    return { mes, nome: nomeMes(mes), linhas, n, emJogo, dentro, fora, garantidos, projecao, meta, falta, precisaNegociar, deficit: precisaNegociar == null ? null : Math.max(0, precisaNegociar - dentro), casas, lugares, semLugar, prazo, diasPrazo, sinal, taxa };
  }

  // Metas "2027-01:40,2027-02:45" (segredo FUNIL_METAS) → { "2027-01": 40, "2027-02": 45 }
  function lerMetas(txt) {
    const out = {};
    for (const par of String(txt || "").split(/[,;\s]+/)) { const m = par.match(/^(\d{4}-\d{2})[:=](\d+)$/); if (m) out[m[1]] = +m[2]; }
    return out;
  }

  // ---------- tela (texto e HTML; quem chama liga os controles) ----------
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const pct = (x) => (x == null ? "–" : `${Math.round(x * 100)}%`);
  const SINAL = { verde: ["b-good", "Meta garantida"], amarelo: ["b-warn", "Dá, se a negociação render"], vermelho: ["b-crit", "Abaixo da meta"], sem_meta: ["", "Sem meta definida"] };

  function cartao(r) {
    const [cor, txt] = SINAL[r.sinal], meta = r.meta;
    const larg = (v) => (meta ? Math.min(100, (v / meta) * 100) : 0);
    const prazoTxt = r.diasPrazo > 0 ? `oferta fechada até ${ddmm(r.prazo)} · faltam ${r.diasPrazo} dias` : r.diasPrazo === 0 ? `oferta fechada até hoje (${ddmm(r.prazo)})` : `prazo da oferta (${ddmm(r.prazo)}) já passou`;
    // Cada etapa abre a lista das datas dela (pedido da Marina, 17/12/2026: "ver quais os confirmados"); passar o mouse mostra a lista.
    const linhaData = (e) => `${ddmm(e.d)} · ${e.c || ""} · ${e.h || "sem casa"}${e.a?.length ? ` · ${e.a.join(", ")}` : ""}`;
    const etapas = ETAPAS.filter(([k]) => r.n[k]).map(([k, t, c]) => {
      const es = r.linhas.filter((e) => e.etapa === k).sort((x, y) => x.d.localeCompare(y.d));
      return `<details class="funil-et" data-funil-etapa="${esc(r.mes)}|${k}"><summary title="${esc(es.map(linhaData).join("\n"))}"><span class="badge ${c}">${esc(t)} · ${r.n[k]}</span></summary>
        <div class="list">${es.map((e) => `<div class="row" data-ev="${esc(e.id)}" tabindex="0" role="button" style="font-size:14px;cursor:pointer"><span>${esc(linhaData(e))}</span></div>`).join("")}</div></details>`;
    }).join("");
    return `<div class="card funil-mes"><div class="row"><b>${esc(maiuscula(r.nome))}</b><span class="badge ${cor}">${txt}</span></div>
      <div class="funil-num"><span class="v">${r.garantidos}</span><span class="muted"> garantidos${meta != null ? ` de ${meta}` : ""} · projeção ${r.projecao}</span></div>
      ${meta != null ? `<div class="progress funil-barra" title="garantidos ${r.garantidos} · projeção ${r.projecao} · meta ${meta}"><i style="width:${larg(r.garantidos)}%"></i><i class="proj" style="width:${Math.max(0, larg(r.projecao) - larg(r.garantidos))}%"></i></div>` : ""}
      <div class="muted" style="font-size:13px;margin:6px 0 10px">${prazoTxt}</div>
      <div class="funil-etapas">${etapas || '<span class="muted">Nenhuma data cadastrada.</span>'}</div>
      <ul class="funil-leitura">
        <li><b>${r.emJogo.length}</b> em jogo: ${r.dentro} dentro do prazo de ${PRAZO_APRESENTA} dias${r.fora ? `, <b>${r.fora} só com exceção ao prazo</b>` : ""}</li>
        ${meta != null ? `<li>Faltam <b>${r.falta}</b> para a meta. Com ${pct(r.taxa)} de conversão, isso pede <b>${r.precisaNegociar}</b> datas negociadas${r.deficit ? `: <b>faltam ${r.deficit} no funil</b>` : ": o funil cobre"}</li>` : ""}
        ${r.garantidos ? `<li>${r.lugares ? `Até <b>${r.lugares.toLocaleString("pt-BR")}</b> lugares nas datas garantidas (capacidade das casas)` : "Capacidade das casas ainda não cadastrada"}${r.semLugar && r.lugares ? ` · ${r.semLugar} sem capacidade no Notion` : ""}</li>` : ""}
        <li>${r.casas} ${r.casas === 1 ? "casa" : "casas"} com data viva${meta != null && r.casas ? ` · ${(meta / r.casas).toFixed(1).replace(".", ",")} datas por casa para bater a meta` : ""}</li>
      </ul></div>`;
  }

  function listaEmJogo(r) {
    if (!r.emJogo.length) return "";
    const ord = [...r.emJogo].sort((a, b) => a.d.localeCompare(b.d));
    return `<details class="card"><summary><b>${esc(maiuscula(r.nome))}</b> · ${r.emJogo.length} datas em jogo</summary>
      <div class="list" style="margin-top:10px">${ord.map((e) => `<div class="row" data-ev="${esc(e.id)}" tabindex="0"><span>${ddmm(e.d)} · ${esc(e.c || "")} · ${esc(e.h || "sem casa")}${e.x > 0 ? ` (${e.x} lugares)` : ""}${e.a?.length ? ` · ${esc(e.a.join(", "))}` : ""}</span><span><span class="badge ${COR[e.etapa]}">${esc(NOME[e.etapa])}</span>${e.foraPrazo ? ' <span class="badge b-crit">fora do prazo</span>' : ""}</span></div>`).join("")}</div></details>`;
  }


  // O que destrava cada mês (07/12/2026): as datas que estão a um passo de virar garantidas, agrupadas por quem precisa
  // responder. "Artista confirmou, casa pendente" vai por casa (uma conversa libera várias datas); "casa fechada, artista
  // pendente" vai por artista. Mede etapas, não pessoas.
  function destrava(r) {
    const so = (k) => r.emJogo.filter((e) => e.etapa === k && !e.foraPrazo);
    const porCasa = agrupa(so("so_artista"), (e) => e.h || "Casa não definida");
    const porArtista = agrupa(so("so_casa"), (e) => (e.a && e.a[0]) || "Artista não definido");
    // O aviso de mês sem #DESCUBRA saiu em 07/12/2026: o Descubra pausa depois das duas edições de dezembro (Isa).
    if (!porCasa.length && !porArtista.length) return "";
    const bloco = (titulo, grupos, dica) => grupos.length ? `<p style="margin:10px 0 4px"><b>${titulo}</b> <span class="muted">· ${dica}</span></p><div class="list">${grupos.map(([k, es]) => `<div class="row"><span><b>${esc(k)}</b> · ${es.length} ${es.length === 1 ? "data" : "datas"}</span><span class="muted" style="font-size:13px">${es.map((e) => `<a href="#" data-ev="${esc(e.id)}">${ddmm(e.d)}${e.c ? " " + esc(e.c) : ""}${e.a?.length && titulo.startsWith("Falta a casa") ? " · " + esc(e.a[0]) : ""}</a>`).join(", ")}</span></div>`).join("")}</div>` : "";
    return `<div class="card"><b>${esc(maiuscula(r.nome))}</b>${r.diasPrazo != null ? ` <span class="badge ${r.diasPrazo < 0 ? "b-crit" : r.diasPrazo <= 14 ? "b-warn" : ""}">prazo da oferta ${ddmm(r.prazo)}${r.diasPrazo < 0 ? " (passou)" : ` · ${r.diasPrazo} dias`}</span>` : ""}
      ${bloco("Falta a casa liberar", porCasa, "o artista já disse sim; uma conversa com a casa destrava estas datas")}
      ${bloco("Falta o artista confirmar", porArtista, "a casa já liberou ou fechou")}
</div>`;
  }
  const agrupa = (xs, f) => { const m = new Map(); for (const x of xs) { const k = f(x); m.set(k, [...(m.get(k) || []), x]); } return [...m].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0])); };

  // Prospecção de artistas (07/12/2026): lista do ranking de potencial (data/prospeccao.json). Quem já aparece numa proposta
  // do funil (qualquer mês daqui para frente) sai da lista principal e fica numa linha à parte, para não abordar duas vezes.
  const norm = (t) => String(t || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  function telaProspeccao(P) {
    const L = P.prospeccao;
    if (!L?.artistas?.length) return `<div class="tag">Metas</div><h1>Prospecção de artistas</h1><p class="muted">Lista ainda não disponível.</p>`;
    const hoje = P.hoje, noFunil = new Map();
    for (const e of P.funil || []) if (e.d >= hoje && etapa(e, hoje) && !["cancelado", "nao_segue"].includes(etapa(e, hoje))) for (const a of e.a || []) for (const parte of norm(a).split(/ e | \+ /)) noFunil.set(parte.trim(), (noFunil.get(parte.trim()) || 0) + 1);
    const casa = (n) => { const k = norm(n); if (noFunil.has(k)) return noFunil.get(k); for (const [f, q] of noFunil) if ((" " + f + " ").includes(" " + k + " ") || (k.length > 3 && f.length > 3 && (" " + k + " ").includes(" " + f + " "))) return q; return 0; };
    const lista = L.artistas.map((a) => ({ ...a, q: casa(a.n) }));
    const livres = lista.filter((a) => !a.q), ja = lista.filter((a) => a.q);
    const linha = (a) => `<tr><td><b>${esc(a.n)}</b></td><td style="text-align:right">${a.p.toLocaleString("pt-BR")}</td><td>${esc(a.pr || "—")}</td><td>${a.cf ? `<span class="badge ${a.cf === "baixa" ? "b-warn" : ""}">${esc(a.cf)}</span>` : "—"}</td></tr>`;
    const tabela = (xs) => `<div class="tbl"><table><thead><tr><th>Artista</th><th style="text-align:right">Previsão de ingressos</th><th>Melhor praça</th><th>Confiança</th></tr></thead><tbody>${xs.sort((a, b) => b.p - a.p).map(linha).join("")}</tbody></table></div>`;
    const solo = livres.filter((a) => a.f === "solo"), dupla = livres.filter((a) => a.f === "dupla");
    return `<div class="tag">Metas</div><h1>Prospecção de artistas</h1>
    <p class="sub">Quem abordar para fechar o trimestre. Sai do ${esc(L.fonte)}. ${esc(L.nota)}</p>
    <div class="stats">${[[solo.length, "levam " + L.meta_evento + "+ sozinhos", "Apresenta solo"], [dupla.length, "levam 80 a " + L.meta_evento, "Apresenta em dupla"], [ja.length, "já estão no funil", "fora da lista principal"]].map(([v, l, d]) => `<div class="card kpi"><div class="v">${v}</div><div class="l">${l}</div><div class="d">${d}</div></div>`).join("")}</div>
    <h2>Levam ${L.meta_evento}+ sozinhos</h2><p class="sub">Os maiores podem ter cachê acima da divisão de bilheteria. Para quem passa de 1.000, a primeira conversa serve para saber se topa o formato.</p>${tabela(solo)}
    <h2>Levam 80 a ${L.meta_evento} (Apresenta em dupla)</h2>${tabela(dupla)}
    ${ja.length ? `<h2>Já estão no funil</h2><p class="sub">Aparecem numa proposta do Notion daqui para frente. Não precisa abordar de novo.</p><p>${ja.map((a) => `<span class="pill">${esc(a.n)} · ${a.q} ${a.q === 1 ? "proposta" : "propostas"}</span>`).join(" ")}</p>` : ""}
    <p class="muted" style="font-size:13px;margin-top:14px">Confiança <b>baixa</b> quer dizer que faltam dados (plays não coletados, perfil a conferir), não que o artista é ruim: confira o perfil antes de ofertar. ${esc(L.referencias)} Quem foi abordado e recusou: marque no Notion como "Não segue" para sair da próxima lista. Lista de ${esc(L.gerado.split("-").reverse().join("/"))}.</p>`;
  }

  // Shows que preocupam (07/12/2026): ranking de preocupação do marketing (controle das casas da Zerrinha). Venda, cliques e o
  // porquê vêm da leitura dela (data/preocupacao.json); dias até o show e o link da casa vêm do Notion a cada atualização.
  // Mede shows e etapas da campanha, não pessoas: cada linha diz o que falta fazer.
  function telaPreocupacao(P) {
    const L = P.preocupacao, hoje = P.hoje;
    const cab = `<div class="tag">Marketing</div><h1>Shows que preocupam</h1>`;
    if (!L?.shows?.length) return cab + `<p class="muted">Ranking ainda não disponível.</p>`;
    const idade = diasEntre(L.leitura, hoje);
    const acha = (x) => (P.eventos || []).find((e) => e.d === x.d && norm(e.h).includes(norm(x.casa)));
    const vivos = L.shows.filter((x) => x.d >= hoje).map((x, i) => ({ ...x, pos: i + 1, e: acha(x), dias: diasEntre(hoje, x.d) }));
    const passados = L.shows.length - vivos.length;
    const quando = (n) => (n === 0 ? "hoje" : n === 1 ? "amanhã" : `faltam ${n} dias`);
    const linha = (x) => {
      const e = x.e, cap = e?.x, link = e?.ld?.c;
      return `<div class="card"${e ? ` data-ev="${esc(e.id)}" tabindex="0" style="cursor:pointer"` : ""}>
        <div class="row" style="flex-wrap:wrap;gap:8px"><b>${x.pos}. ${esc(x.show)}</b><span><span class="badge ${x.dias <= 3 ? "b-crit" : x.dias <= 7 ? "b-warn" : ""}">${quando(x.dias)} · ${ddmm(x.d)}</span></span></div>
        <div class="muted" style="font-size:13px;margin:4px 0 8px">${esc(e?.h || x.casa)}${e?.c ? " · " + esc(e.c) : ""}</div>
        <div style="display:flex;gap:16px;flex-wrap:wrap;margin-bottom:8px"><span><b>${x.venda}</b> vendidos${cap ? ` de ${cap} (${Math.round((x.venda / cap) * 100)}%)` : ""}</span>${x.antes != null && L.anterior ? `<span class="badge ${x.venda > x.antes ? "b-good" : "b-crit"}">${x.venda > x.antes ? "+" + (x.venda - x.antes) : "parado"} desde ${ddmm(L.anterior)}</span>` : ""}<span><b>${x.cliques}</b> cliques da casa</span>
        ${link ? `<span class="badge b-good">link da casa no Notion</span>` : `<span class="badge b-crit">sem link da casa no Notion</span>`}</div>
        <p style="margin:0">${esc(x.porque)}</p></div>`;
    };
    return cab + `<p class="sub">O ranking do marketing: os shows com venda mais preocupante para o tempo que falta, e o porquê de cada um. Serve para decidir a próxima ação com a casa e com a campanha.</p>
    <p class="muted" style="font-size:13px;margin-top:-6px">Venda, cliques e análise: leitura de <b>${ddmm(L.leitura)}</b> (${esc(L.fonte)}). Dias até o show e link da casa: Notion, a cada atualização.</p>
    ${idade > 3 ? `<div class="alert warn"><b>Leitura de ${idade} dias atrás</b>Venda e cliques mudaram desde então. Peça uma leitura nova ao marketing antes de decidir.</div>` : ""}
    <div class="grid g2">${vivos.map(linha).join("") || '<p class="muted">Nenhum show da leitura pela frente.</p>'}</div>
    ${passados ? `<p class="muted" style="font-size:13px;margin-top:14px">${passados} ${passados === 1 ? "show da leitura já passou e saiu" : "shows da leitura já passaram e saíram"} da lista.</p>` : ""}`;
  }

  // ---------- trimestre e funil de artistas (reunião com o Thales, 17/12/2026) ----------
  // Visão trimestral para dar visibilidade ao Bruno e ao Gui; funil de artistas separado do funil de eventos; e a conta de
  // trás para frente: para bater a meta, quantos artistas fechar e quantos abordar. Mede etapas, não pessoas.
  const triDe = (m) => `${m.slice(0, 4)}-T${Math.floor((+m.slice(5, 7) - 1) / 3) + 1}`;
  const mesesDoTri = (t) => [1, 2, 3].map((i) => `${t.slice(0, 4)}-${String((+t.slice(6) - 1) * 3 + i).padStart(2, "0")}`);
  const nomeTri = (t) => `${t.slice(6)}º trimestre de ${t.slice(0, 4)}`;
  const fimDoTriSeguinte = (m) => { const ult = mesesDoTri(triDe(m))[2]; return mesMais(ult, 3); };

  // Soma dos três meses. A falta é mês a mês (sobra de um mês não cobre outro) e só nos meses com meta.
  function trimestre(datas, tri, hoje, { metas = {}, taxa = 0.5 } = {}) {
    const meses = mesesDoTri(tri).map((m) => resumo(datas, m, hoje, { meta: metas[m] ?? null, taxa }));
    const comMeta = meses.filter((r) => r.meta != null), s = (k) => meses.reduce((t, r) => t + r[k], 0);
    const meta = comMeta.length ? comMeta.reduce((t, r) => t + r.meta, 0) : null;
    const garantidos = s("garantidos"), projecao = s("projecao");
    const falta = meta == null ? null : comMeta.reduce((t, r) => t + r.falta, 0);
    const deficit = meta == null ? null : comMeta.reduce((t, r) => t + r.deficit, 0);
    let sinal = "sem_meta";
    if (meta != null) sinal = !falta ? "verde" : comMeta.every((r) => r.projecao >= r.meta) ? "amarelo" : "vermelho";
    return { tri, nome: nomeTri(tri), meses, meta, mesesComMeta: comMeta.length, garantidos, projecao, emJogo: meses.reduce((t, r) => t + r.emJogo.length, 0), dentro: s("dentro"), fora: s("fora"), falta, deficit, sinal, taxa };
  }

  // Funil de artistas a partir das propostas do Notion: cada artista fica na melhor etapa que alcançou nas datas futuras.
  // "Ainda não abordados" = lista de prospecção sem proposta. Iniciado x Interessado e Contrato assinado não estão no Notion:
  // vêm das reuniões aprovadas e dos contratos no portal (Artistas › Reuniões comerciais; Contratos e documentos).
  const ETAPAS_ART = [
    ["nao_iniciado", "Ainda não abordados", "", "Na lista de prospecção e sem proposta no Notion."],
    ["em_conversa", "Em conversa", "", "Têm proposta de data em negociação e ainda não confirmaram (etapas 1 a 5 do roteiro comercial)."],
    ["ganho", "Ganho comercial", "b-good", "Confirmaram pelo menos uma data (formalização ou fechado no roteiro comercial)."],
    ["parado", "Parados ou não seguem", "b-crit", "Todas as propostas futuras estão travadas ou marcadas como Não segue."],
  ];
  const ORDEM_ART = { parado: 1, em_conversa: 2, ganho: 3 };
  function etapaArtistaDaData(k) {
    if (["confirmado", "so_artista"].includes(k)) return "ganho";
    if (["negociacao", "so_casa"].includes(k)) return "em_conversa";
    if (["travado", "nao_segue"].includes(k)) return "parado";
    return null; // realizado, cancelado, remarcado, vencido: fora do funil de artistas daqui para frente
  }
  function funilArtistas(P, { de = null, ate = null } = {}) {
    const hoje = P.hoje, por = new Map();
    for (const e of P.funil || []) {
      if (e.d < (de || hoje) || (ate && e.d > ate)) continue;
      const k = etapa(e, hoje), ea = k && etapaArtistaDaData(k);
      if (!ea) continue;
      for (const nome of e.a || []) {
        const n = norm(nome); if (!n) continue;
        const x = por.get(n) || { nome, etapa: ea, datas: 0 };
        if (ORDEM_ART[ea] > ORDEM_ART[x.etapa]) x.etapa = ea;
        if (ea !== "parado") x.datas++;
        por.set(n, x);
      }
    }
    const lista = [...por.values()];
    const naLista = (P.prospeccao?.artistas || []).filter((a) => { const k = norm(a.n); return ![...por.keys()].some((f) => f === k || (" " + f + " ").includes(" " + k + " ")); });
    const grupos = Object.fromEntries(ETAPAS_ART.map(([k]) => [k, []]));
    for (const x of lista) grupos[x.etapa].push(x.nome);
    grupos.nao_iniciado = naLista.map((a) => a.n);
    for (const k in grupos) grupos[k].sort((a, b) => a.localeCompare(b, "pt-BR"));
    return grupos;
  }

  // Histórico de conversão de artistas (meses fechados): de quem teve proposta no mês, quantos fizeram pelo menos uma data;
  // e quantas datas cada artista que fez show fez por trimestre. É referência para a calculadora, não promessa.
  function historicoArtistas(datas, hoje, meses = 6) {
    const atual = hoje.slice(0, 7), ini = mesMais(atual, -meses);
    const tiveram = new Set(), fizeram = new Map();
    for (const e of datas) {
      const m = e.d.slice(0, 7); if (m < ini || m >= atual) continue;
      const k = etapa(e, hoje); if (!k) continue;
      for (const nome of e.a || []) {
        const n = norm(nome); if (!n) continue;
        tiveram.add(n);
        if (k === "realizado" || k === "sem_baixa") fizeram.set(n, (fizeram.get(n) || 0) + 1);
      }
    }
    const nDatas = [...fizeram.values()].reduce((t, v) => t + v, 0);
    return { artistas: tiveram.size, fizeram: fizeram.size, conversao: tiveram.size ? fizeram.size / tiveram.size : null, datasPorTri: fizeram.size ? nDatas / fizeram.size / (meses / 3) : null, meses };
  }

  // Quanto prospectar para o trimestre: faltam X datas ÷ datas por artista = artistas a fechar; os em conversa rendem
  // uma parte; o resto sai de artistas novos, abordados na proporção da conversão.
  function calculadora(t, { emConversa = 0, naLista = 0, datasPorArtista = 3, conversao = 0.4 } = {}) {
    if (t.falta == null) return null;
    const fechar = Math.ceil(t.falta / (datasPorArtista || 1));
    const rendem = Math.round(emConversa * conversao);
    const faltaFechar = Math.max(0, fechar - rendem);
    const abordar = Math.ceil(faltaFechar / (conversao || 1));
    return { falta: t.falta, fechar, emConversa, rendem, faltaFechar, abordar, naLista, sobraLista: naLista - abordar };
  }

  function cartaoTri(t) {
    const [cor, txt] = SINAL[t.sinal], meta = t.meta;
    const larg = (v) => (meta ? Math.min(100, (v / meta) * 100) : 0);
    const linha = (r) => `<li><b>${esc(maiuscula(MESES[+r.mes.slice(5) - 1]))}</b>: ${r.garantidos} garantidos${r.meta != null ? ` de ${r.meta}` : " (sem meta)"} · projeção ${r.projecao} · ${r.emJogo.length} em jogo</li>`;
    return `<div class="card funil-mes funil-tri"><div class="row"><b>${esc(maiuscula(t.nome))}</b><span class="badge ${cor}">${txt}</span></div>
      <div class="funil-num"><span class="v">${t.garantidos}</span><span class="muted"> garantidos${meta != null ? ` de ${meta}` : ""} · projeção ${t.projecao}</span></div>
      ${meta != null ? `<div class="progress funil-barra" title="garantidos ${t.garantidos} · projeção ${t.projecao} · meta ${meta}"><i style="width:${larg(t.garantidos)}%"></i><i class="proj" style="width:${Math.max(0, larg(t.projecao) - larg(t.garantidos))}%"></i></div>` : ""}
      <ul class="funil-leitura">${t.meses.map(linha).join("")}
        ${meta != null ? `<li>Faltam <b>${t.falta}</b> para a meta${t.mesesComMeta < 3 ? ` (${t.mesesComMeta} de 3 meses com meta)` : ""}${t.deficit ? ` · <b>faltam ${t.deficit} datas no funil</b>` : " · o funil cobre"}</li>` : ""}
      </ul></div>`;
  }

  function blocoArtistas(P, tris, { datasPorArtista, conversao, histA }) {
    const g = funilArtistas(P), total = ETAPAS_ART.reduce((t, [k]) => t + (k === "nao_iniciado" ? 0 : g[k].length), 0);
    const etapas = ETAPAS_ART.map(([k, t, c, d]) => `<details class="funil-et" data-funil-art="${k}"><summary title="${esc(d + (g[k].length ? "\n" + g[k].join(", ") : ""))}"><span class="badge ${c}">${esc(t)} · ${g[k].length}</span></summary>
      <div class="muted" style="font-size:13px;margin:8px 0 4px">${esc(d)}</div><div style="font-size:14px">${g[k].map(esc).join(" · ") || '<span class="muted">ninguém</span>'}</div></details>`).join("");
    const calc = tris.filter((t) => t.falta != null).map((t) => {
      const [de, ate] = [t.meses[0].mes + "-01", t.meses[2].mes + "-31"];
      const ga = funilArtistas(P, { de: de > P.hoje ? de : P.hoje, ate });
      const c = calculadora(t, { emConversa: ga.em_conversa.length, naLista: g.nao_iniciado.length, datasPorArtista, conversao });
      if (!c.falta) return `<div class="card"><b>${esc(maiuscula(t.nome))}</b><p style="margin:6px 0 0">Meta garantida: nenhum artista a mais precisa fechar.</p></div>`;
      return `<div class="card funil-calc" data-funil-calc="${t.tri}"><b>${esc(maiuscula(t.nome))}</b>
        <ol class="funil-leitura">
          <li>Faltam <b>${c.falta}</b> datas para a meta.</li>
          <li>Com ${String(datasPorArtista).replace(".", ",")} datas por artista no trimestre, são <b>${c.fechar} artistas</b> fechando.</li>
          <li>${c.emConversa} ${c.emConversa === 1 ? "artista está" : "artistas estão"} em conversa para essas datas: com ${pct(conversao)} de conversão, uns <b>${c.rendem}</b> devem fechar.</li>
          <li>${c.faltaFechar ? `Faltam <b>${c.faltaFechar}</b> artistas: abordar <b>${c.abordar} artistas novos</b> (com ${pct(conversao)} de conversão).` : "Os artistas em conversa já cobrem: o foco é fechar com eles."}</li>
          ${c.faltaFechar ? `<li>${c.sobraLista >= 0 ? `A lista de prospecção tem ${c.naLista} ainda não abordados: dá conta.` : `<b>A lista de prospecção tem só ${c.naLista}</b>: faltam ${-c.sobraLista} nomes novos para abordar.`}</li>` : ""}
        </ol></div>`;
    }).join("");
    const ref = histA.artistas ? `Nos últimos ${histA.meses} meses, ${histA.fizeram} de ${histA.artistas} artistas com proposta fizeram pelo menos uma data (${pct(histA.conversao)})${histA.datasPorTri ? `, e quem fez show fez em média ${histA.datasPorTri.toFixed(1).replace(".", ",")} datas por trimestre` : ""}. Isso conta só quem já chegou ao calendário: a conversão de quem ainda está em conversa é menor, por isso o padrão fica entre 20% e 60%.` : "Ainda não há histórico suficiente de artistas com proposta: use os valores como estimativa.";
    const opt = (vals, atual, f) => vals.map((v) => `<option value="${v}"${Math.abs(v - atual) < 0.001 ? " selected" : ""}>${f(v)}</option>`).join("");
    return `<h2>Funil de artistas</h2><p class="sub">Separado do funil de eventos: em que etapa está cada artista, pela melhor proposta futura no Notion. Toque numa etapa para ver quem. A etapa de cada artista no roteiro comercial (abordagem, apresentação, simulação, proposta, agenda e formalização) fica em Artistas › CRM de artistas. ${total} ${total === 1 ? "artista com proposta" : "artistas com proposta"} daqui para frente, mais ${g.nao_iniciado.length} na lista de prospecção.</p>
    <div class="card"><div class="funil-etapas">${etapas}</div>
      <p class="muted" style="font-size:13px;margin:10px 0 0">Iniciado x Interessado (quem leu o modelo econômico e quer seguir) e Contrato assinado não estão no Notion: ficam nas reuniões aprovadas e nos contratos do portal (Artistas › Reuniões comerciais; Contratos e documentos).</p></div>
    <h2>Quantos artistas prospectar</h2><p class="sub">A conta de trás para frente, por trimestre: o que falta para a meta vira artistas a fechar e artistas a abordar. ${esc(ref)}</p>
    <div class="filters">
      <label class="fcampo"><b>Datas por artista no trimestre</b><select id="funilDpa">${opt([1, 2, 3, 4, 5, 6, 8], datasPorArtista, String)}</select></label>
      <label class="fcampo"><b>Conversão de artista em conversa</b><select id="funilConvArt">${opt([0.2, 0.3, 0.4, 0.5, 0.6], conversao, pct)}</select></label>
    </div>
    <div class="grid g2">${calc || '<p class="muted">Defina a meta dos meses acima para ver a conta.</p>'}</div>`;
  }

  function tela(P, { metas = {}, taxa = 0.5, meses = 4, visao = "mes", datasPorArtista = null, conversaoArtista = null } = {}) {
    const hoje = P.hoje, datas = P.funil || [];
    if (visao === "trimestre") { const fim = fimDoTriSeguinte(hoje.slice(0, 7)); meses = 0; for (let m = hoje.slice(0, 7); m < fim && meses < 8; m = mesMais(m, 1)) meses++; }
    const temNegociacao = datas.some((e) => e.sa || e.lc || e.pc);
    const lista = Array.from({ length: meses }, (_, i) => mesMais(hoje.slice(0, 7), i));
    const rs = lista.map((m) => resumo(datas, m, hoje, { meta: metas[m] ?? null, taxa }));
    const hist = historico(datas, hoje), comTaxa = hist.filter((h) => h.taxa != null);
    const media = comTaxa.length ? comTaxa.slice(-3).reduce((s, h) => s + h.taxa, 0) / Math.min(3, comTaxa.length) : null;
    const semBaixa = datas.filter((e) => etapa(e, hoje) === "sem_baixa");
    const tri = rs.filter((r) => r.meta != null), soma = (k) => tri.reduce((s, r) => s + r[k], 0);
    const tris = [...new Set(lista.map(triDe))].map((t) => trimestre(datas, t, hoje, { metas, taxa }));
    const histA = historicoArtistas(datas, hoje);
    const dpa = datasPorArtista || (histA.datasPorTri ? Math.max(1, Math.round(histA.datasPorTri)) : 3);
    const conv = conversaoArtista || (histA.conversao ? Math.min(0.6, Math.max(0.2, Math.round(histA.conversao * 10) / 10)) : 0.4);
    return `<div class="tag">Metas</div><h1>Funil de eventos</h1>
    <p class="sub">Quantas datas de cada mês já estão garantidas, quantas ainda estão em jogo e o que a negociação precisa render para bater a meta. Mede etapas, não pessoas. Atualiza com o Notion a cada publicação.</p>
    <p class="muted" style="font-size:13px;margin-top:-6px">Dados do Notion de <b>${esc(quando(P.geradoEm))}</b> · ${esc(P.fonte || "")}. A agenda pública é conferida com o Notion a cada atualização (9h, 12h, 15h, 18h, 3h e 6h).</p>
    ${semBaixa.length ? `<div class="alert warn"><b>${semBaixa.length} ${semBaixa.length === 1 ? "data passou" : "datas passaram"} sem baixa no Notion</b>Contam como garantidas (data e local estavam confirmados), mas o status ainda não diz se aconteceu: ${semBaixa.map((e) => `<a href="#" data-ev="${esc(e.id)}">${ddmm(e.d)} · ${esc(e.c || "")}${e.a?.length ? " · " + esc(e.a[0]) : ""}</a>`).join(", ")}. Mude para Realizado ou Cancelado no Notion.</div>` : ""}
    ${temNegociacao ? "" : `<div class="alert warn"><b>Sem os campos de negociação</b>Esta versão foi gerada a partir do retrato do Notion, que não traz situação artística, liberação e posição da casa. Tudo o que não está confirmado aparece como "em negociação" até a próxima atualização pela API.</div>`}
    <div class="filters">
      <label class="fcampo"><b>Ver por</b><select id="funilVisao"><option value="mes"${visao === "trimestre" ? "" : " selected"}>Mês</option><option value="trimestre"${visao === "trimestre" ? " selected" : ""}>Trimestre</option></select></label>
      <label class="fcampo"><b>Conversão esperada da negociação</b><select id="funilTaxa">${[0.3, 0.4, 0.5, 0.6, 0.7].map((t) => `<option value="${t}"${Math.abs(t - taxa) < 0.001 ? " selected" : ""}>${pct(t)}</option>`).join("")}</select></label>
      ${lista.map((m) => `<label class="fcampo"><b>Meta de ${esc(MESES[+m.slice(5) - 1])}</b><input class="funilMeta" data-mes="${m}" type="number" min="0" step="1" inputmode="numeric" value="${metas[m] ?? ""}" placeholder="sem meta" style="width:110px"></label>`).join("")}
    </div>
    ${tri.length > 1 ? `<div class="stats">${[[soma("garantidos"), "garantidos nos meses com meta", `de ${soma("meta")}`], [soma("projecao"), "projeção somada", `com ${pct(taxa)} de conversão`], [soma("fora"), "datas que só saem com exceção ao prazo", `regra de ${PRAZO_APRESENTA} dias`], [soma("deficit"), "datas que faltam no funil", "para a meta com essa conversão"]].map(([v, l, d]) => `<div class="card kpi"><div class="v">${v}</div><div class="l">${l}</div><div class="d">${d}</div></div>`).join("")}</div>` : ""}
    <div class="grid g2">${visao === "trimestre" ? tris.map(cartaoTri).join("") : rs.map(cartao).join("")}</div>
    ${blocoArtistas(P, tris, { datasPorArtista: dpa, conversao: conv, histA })}
    <h2>O que destrava cada mês</h2><p class="sub">Datas a um passo de virar garantidas, agrupadas por quem precisa responder. Clique na data para abrir a ficha.</p>
    <div class="grid g2">${rs.map(destrava).join("")}</div>
    <h2>Datas em jogo</h2><p class="sub">Tudo o que ainda não está confirmado, por mês. Clique para abrir a ficha.</p>
    <div class="list">${rs.map(listaEmJogo).join("") || '<p class="muted">Nenhuma data em jogo.</p>'}</div>
    <h2>Histórico de realização</h2><p class="sub">Das datas que chegaram ao calendário, quantas aconteceram. Serve de teto para a conversão: a negociação converte menos que isso. Média dos últimos 3 meses: <b>${pct(media)}</b>.</p>
    <div class="tbl"><table><thead><tr><th>Mês</th><th>Realizados</th><th>Cancelados</th><th>Remarcados</th><th>Aconteceu</th></tr></thead><tbody>${hist.map((h) => `<tr><td>${esc(maiuscula(nomeMes(h.mes)))}</td><td>${h.realizado}</td><td>${h.cancelado}</td><td>${h.remarcado}</td><td>${pct(h.taxa)}</td></tr>`).join("")}</tbody></table></div>
    <p class="muted" style="font-size:13px;margin-top:14px">Como contamos: <b>garantido</b> = realizado, passou sem baixa ou confirmado (status operacional no Notion, ou artista confirmou e a casa liberou ou fechou). <b>Em jogo</b> = artista ou casa pendente, ou em negociação. Datas do calendário do Apresenta a menos de ${PRAZO_APRESENTA} dias só saem com exceção ao prazo e não entram na projeção. <b>Projeção</b> = garantidos + datas em jogo dentro do prazo × conversão. <b>Prazo da oferta</b> = dia 20 do segundo mês anterior. Cancelados e remarcados não contam para a meta e ficam à parte. As metas digitadas aqui ficam só neste navegador.</p>`;
  }

  g.TQFunil = { ETAPAS, ETAPAS_ART, etapa, trimestre, triDe, funilArtistas, historicoArtistas, calculadora, resumo, historico, prazoOferta, lerMetas, mesMais, tela, telaProspeccao, telaPreocupacao, destrava, PRAZO_APRESENTA };
})(typeof window !== "undefined" ? window : globalThis);
