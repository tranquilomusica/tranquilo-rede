// "Seja artista de abertura" (pedido da Marina e do Bruno, 10/12/2026): captação de artistas para abrir as próximas datas.
// Mesma ideia do "Seja uma casa parceira" (src/candidatura.js): formulário público, sem login, com nota A/B/C que só ORDENA
// a fila da Agenda (Isa). Quem decide quem toca é a Isa, ouvindo. O banco (supabase/schema.sql, v43,
// pontuar_candidatura_artista) espelha a mesma régua: o banco é a fonte da verdade.
// Régua v1 (a Isa ajusta com os primeiros inscritos): sem nenhum link para ouvir vai para C; o resto soma pontos
// (máximo 100). A ≥ 60, B ≥ 40, C abaixo.
"use strict";
(function (g) {
  const CIDADES_REDE = ["São Paulo", "Belo Horizonte", "Rio de Janeiro", "Brasília", "Curitiba", "Florianópolis", "Porto Alegre",
    "Campinas", "Santos", "Santo André", "Sorocaba", "Itajaí", "Salvador", "Recife"];
  // [pergunta, tipo, opções [valor, rótulo]]. tipo: uma | varias.
  const Q = {
    formacao: ["Qual é a sua formação no palco?", "uma", [["solo", "Solo"], ["duo", "Duo"], ["trio", "Trio"], ["banda", "Banda (4 ou mais)"]]],
    abertura: ["Você já abriu show de outro artista?", "uma", [["varias", "Sim, várias vezes"], ["algumas", "Sim, uma ou duas vezes"], ["nao", "Ainda não"]]],
    publico: ["Quantas pessoas costumam ir aos seus shows?", "uma", [["ate50", "Até 50"], ["50-150", "De 50 a 150"], ["150-500", "De 150 a 500"], ["500+", "Mais de 500"], ["comecando", "Estou começando agora"]]],
    cidades: ["Em quais cidades você pode tocar?", "varias", [...CIDADES_REDE.map((c) => [c, c]), ["outra", "Outra cidade"]]],
    dias: ["Em quais dias da semana você costuma estar livre?", "varias", [["seg", "Segunda-feira"], ["ter", "Terça-feira"], ["qua", "Quarta-feira"], ["qui", "Quinta-feira"], ["sex", "Sexta-feira"], ["sab", "Sábado"], ["dom", "Domingo"]]],
    quem: ["Quem está preenchendo?", "uma", [["artista", "Eu sou o artista (ou faço parte da banda)"], ["empresario", "Sou empresário ou agente do artista"], ["produtor", "Sou produtor ou da equipe do artista"]]],
  };
  const rotulo = (k, v) => (Q[k]?.[2] || []).find(([x]) => x === v)?.[1] || v;
  const cidadeDe = (cidadeUf) => String(cidadeUf || "").split("/")[0].trim();
  const norm = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
  const tem = (v) => v != null && String(v).trim() !== "";
  const arr = (d, k) => (Array.isArray(d[k]) ? d[k] : []);

  /** Nota de 0 a 100, faixa A/B/C e os motivos. Mesma régua do banco (pontuar_candidatura_artista). */
  function pontuar(d = {}) {
    const motivos = [], alertas = [];
    if (!tem(d.video) && !tem(d.spotify) && !tem(d.instagram)) alertas.push("Não mandou nenhum link para ouvir (vídeo, Spotify ou Instagram).");
    let p = 0; const soma = (n, txt) => { if (n > 0) { p += n; motivos.push(`+${n} ${txt}`); } };
    soma(tem(d.video) ? 25 : 0, "vídeo ao vivo");
    soma(tem(d.spotify) ? 10 : 0, "Spotify");
    soma(tem(d.instagram) ? 5 : 0, "Instagram");
    soma({ varias: 15, algumas: 10, nao: 3 }[d.abertura] || 0, `já abriu shows: ${rotulo("abertura", d.abertura) || "–"}`);
    soma({ "150-500": 15, "500+": 15, "50-150": 12, ate50: 5, comecando: 2 }[d.publico] || 0, `público: ${rotulo("publico", d.publico) || "–"}`);
    const naRede = CIDADES_REDE.some((c) => norm(c) === norm(cidadeDe(d.cidade_uf)));
    soma(naRede ? 10 : 0, "mora numa cidade da rede");
    soma(arr(d, "cidades").some((c) => c !== "outra") ? 10 : 0, "pode tocar em cidades da rede");
    soma(arr(d, "datas").length ? 10 : 0, "quer abrir uma das próximas datas");
    soma({ solo: 8, duo: 8, trio: 5, banda: 2 }[d.formacao] || 0, `formação: ${rotulo("formacao", d.formacao) || "–"}`);
    const score = Math.min(100, p);
    const faixa = alertas.length ? "C" : score >= 60 ? "A" : score >= 40 ? "B" : "C";
    return { score, faixa, motivos, alertas, naRede };
  }

  /** O que falta para enviar (obrigatórias), na ordem do formulário. */
  function faltando(d = {}) {
    const f = [];
    for (const [k, r] of [["nome_artistico", "Nome artístico"], ["cidade_uf", "Cidade e estado"], ["generos", "Estilo"], ["formacao", "Formação"],
      ["abertura", "Já abriu shows?"], ["publico", "Público dos seus shows"], ["quem", "Quem está preenchendo"], ["nome", "Seu nome"], ["whatsapp", "WhatsApp"], ["email", "Seu e-mail"]]) if (!tem(d[k])) f.push(r);
    if (!arr(d, "cidades").length) f.splice(Math.max(0, f.indexOf("Quem está preenchendo")), 0, "Cidades onde pode tocar");
    if (!tem(d.video) && !tem(d.spotify) && !tem(d.instagram)) f.push("Um link para ouvir");
    if (d.whatsapp && String(d.whatsapp).replace(/\D/g, "").length < 10) f.push("WhatsApp com DDD");
    if (d.email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(d.email).trim())) f.push("E-mail válido");
    return f;
  }

  // Em palavras (como nas casas): a régua só ordena a fila; o que a Isa lê é isto.
  const CLASSE = {
    A: { nome: "Ouvir primeiro", frase: "Tem material para ouvir e encaixa nas próximas datas." },
    B: { nome: "Vale ouvir", frase: "Pode encaixar; ouça quando der." },
    C: { nome: "Guardar", frase: "Fica guardado: falta material para ouvir ou ainda não encaixa." },
  };
  function parecer(d = {}, r = pontuar(d)) {
    const a = [], c = [];
    if (tem(d.video)) a.push("Mandou vídeo ao vivo."); else c.push("Sem vídeo ao vivo.");
    if (d.abertura === "varias") a.push("Já abriu shows várias vezes."); else if (d.abertura === "nao") c.push("Nunca abriu show.");
    if (["150-500", "500+"].includes(d.publico)) a.push(`Leva ${String(rotulo("publico", d.publico)).toLowerCase()} pessoas aos shows.`);
    else if (["ate50", "comecando"].includes(d.publico)) c.push("Público próprio ainda pequeno.");
    if (arr(d, "datas").length) a.push(`Quer abrir: ${arr(d, "datas").map((x) => String(x).split("|")[1] || x).join(", ")}.`);
    if (r.naRede) a.push("Mora numa cidade da rede.");
    if (d.formacao === "banda") c.push("Banda grande: mais cara e mais complexa para abertura.");
    for (const x of r.alertas || []) c.unshift(x);
    const k = CLASSE[r.faixa];
    return { classe: k.nome, resumo: k.frase, aFavor: a, atencao: c, texto: `${k.nome}. ${k.frase}${a.length ? " A favor: " + a.join(" ") : ""}${c.length ? " Atenção: " + c.join(" ") : ""}` };
  }

  /** Já está na base do Notion? Compara nome artístico e Instagram com as bases públicas (bases.json: artistas + fila). */
  function naBase(d = {}, bases) {
    const todos = [...(bases?.artistas || []), ...(bases?.fila || [])];
    const ig = (s) => norm(s).replace(/^https?:\/\/(www\.)?instagram\.com\//, "").replace(/^@/, "").replace(/[/?#].*$/, "");
    const n = norm(d.nome_artistico), i = ig(d.instagram);
    return todos.find((x) => (n && norm(x.nome) === n) || (i && i.length > 2 && ig(x.instagram) === i)) || null;
  }

  g.TQCandArtista = { Q, CIDADES_REDE, CLASSE, pontuar, parecer, faltando, rotulo, cidadeDe, naBase };
})(typeof window !== "undefined" ? window : globalThis);
