// "Seja uma casa parceira" (briefing do Thales, 30/11/2026): prospecção passiva de casas. Este arquivo tem as perguntas
// do formulário e a régua de nota A/B/C, usadas pela página pública, pelo portal (fila do Gui) e pelos testes.
// O banco (supabase/schema.sql, v38, pontuar_candidatura) espelha a mesma régua: o banco é a fonte da verdade.
// Régua v1 (proposta para o Thales ajustar com os primeiros candidatos): eliminatórias levam a C; o resto soma pontos
// (máximo 100). A ≥ 65, B ≥ 45, C abaixo.
"use strict";
(function (g) {
  const CIDADES_REDE = ["São Paulo", "Belo Horizonte", "Rio de Janeiro", "Brasília", "Curitiba", "Florianópolis", "Porto Alegre",
    "Campinas", "Santos", "Santo André", "Sorocaba", "Itajaí", "Salvador", "Recife"];
  const DIAS = [["seg", "Segunda-feira"], ["ter", "Terça-feira"], ["qua", "Quarta-feira"], ["qui", "Quinta-feira"], ["sex", "Sexta-feira"], ["sab", "Sábado"], ["dom", "Domingo"]];
  // [chave, pergunta, tipo, opções [valor, rótulo], extra]. tipo: texto | numero | uma | varias. extra.max = limite de marcações.
  const Q = {
    tipo: ["Qual opção melhor descreve seu negócio?", "uma", [
      ["casa_shows", "Casa de shows ou estabelecimento com programação musical recorrente"],
      ["cafe_bar", "Café, bar, restaurante ou espaço cultural com público recorrente, mas sem programação musical frequente"],
      ["eventos", "Espaço de eventos que ainda não possui uma programação ou comunidade musical recorrente"],
      ["outro", "Outro"]]],
    modelo: ["Esse modelo de parceria faz sentido para você?", "uma", [
      ["sim", "Sim, temos condições de assumir essas responsabilidades."],
      ["desenvolver", "Sim, mas precisaríamos desenvolver parte dessa capacidade operacional."],
      ["nao", "Não é o modelo de parceria que procuramos."]]],
    publico: ["Esse volume de público apresenta potencial econômico para seu negócio?", "uma", [
      ["sim", "Sim, acredito que seja economicamente interessante."],
      ["possivelmente", "Possivelmente, dependendo das condições comerciais."],
      ["avaliar", "Ainda preciso avaliar."],
      ["nao", "Não. Minha operação necessita de um público maior."]]],
    recursos: ["Quais recursos seu estabelecimento já possui para a realização de apresentações musicais?", "varias", [
      ["som", "Sistema de som próprio."], ["luz", "Sistema de iluminação próprio."], ["forn_som", "Fornecedor de som com quem já trabalhamos."],
      ["forn_luz", "Fornecedor de iluminação com quem já trabalhamos."], ["mobiliario", "Mobiliário adequado para apresentações com público sentado."],
      ["experiencia", "Experiência anterior na realização de apresentações musicais."], ["nenhum", "Nenhum dos recursos acima."]]],
    equipe: ["Quais profissionais fazem parte da sua equipe atualmente ou trabalham de forma recorrente com seu estabelecimento?", "varias", [
      ["gerente", "Gerente ou responsável pela gestão do estabelecimento."], ["produtor", "Produtor de eventos ou profissional com capacidade de produção."],
      ["social", "Social media ou profissional responsável pela comunicação e pelas redes sociais que acompanha de perto as atividades da casa."],
      ["atendimento", "Equipe própria de atendimento ao público."], ["bar", "Equipe própria de bar e/ou cozinha."],
      ["tecnico", "Técnico de som ou responsável pela operação técnica."], ["proprietario", "O próprio proprietário concentra a maior parte dessas atividades."],
      ["sob_demanda", "Trabalhamos predominantemente com profissionais contratados sob demanda."]]],
    responsavel: ["Quem seria o principal responsável pela implantação e pelo acompanhamento da programação do Tranquilo em seu estabelecimento?", "uma", [
      ["proprietario", "O próprio proprietário."], ["gerente", "Um gerente ou gestor da casa."], ["produtor", "Um produtor que já trabalha conosco."],
      ["contratar", "Precisaríamos definir ou contratar esse profissional."]]],
    dias_fortes: ["Dias de maior resultado comercial", "varias", [...DIAS, ["sem_operacao", "Ainda não temos uma operação comercial recorrente."]]],
    dias_interesse: ["Dias de interesse para a programação do Tranquilo", "varias", DIAS],
    frequencia: ["Caso a parceria apresente bons resultados, qual frequência mensal você teria interesse em desenvolver?", "uma", [
      ["1-3", "1 a 3 apresentações."], ["4-7", "4 a 7 apresentações."], ["8-11", "8 a 11 apresentações."], ["12-18", "12 a 18 apresentações."],
      ["18+", "Mais de 18 apresentações."], ["nao_sei", "Ainda não sei avaliar."]]],
    antecedencia: ["Com qual antecedência você consegue disponibilizar datas?", "uma", [
      ["3m", "Três meses ou mais."], ["2m", "Dois meses."], ["1m", "Um mês."], ["menos", "Menos de um mês."], ["nao_sei", "Ainda não sei avaliar."]]],
    implantacao: ["Como você enxerga esse processo?", "uma", [
      ["progressivo", "Tenho interesse em desenvolver essa atividade progressivamente, acompanhando sua evolução econômica."],
      ["resultado", "Tenho interesse, mas preciso que os primeiros eventos apresentem resultados financeiros positivos."],
      ["consolidada", "Já possuo uma programação consolidada e busco melhorar seus resultados."]]],
    comunidade: ["Quais ativos de relacionamento com consumidores seu estabelecimento já possui?", "varias", [
      ["shows", "Comunidade que já frequenta nossos shows ou atividades culturais."], ["frequentadores", "Comunidade de frequentadores recorrentes do estabelecimento."],
      ["whatsapp", "Grupos de WhatsApp."], ["transmissao", "Listas de transmissão."], ["emails", "Base de e-mails ou cadastro de clientes."],
      ["redes", "Comunidade ativa nas redes sociais."], ["nenhuma", "Ainda não possuímos uma comunidade organizada."]]],
    motivacao: ["O que mais desperta seu interesse em implementar o Tranquilo no seu estabelecimento?", "varias", [
      ["rentabilidade", "Aumentar a rentabilidade do meu negócio."], ["ociosos", "Aproveitar dias ou espaços ociosos."], ["receita", "Desenvolver uma nova fonte de receita."],
      ["programacao", "Melhorar minha programação musical."], ["consumidores", "Atrair novos consumidores."], ["identidade", "Fortalecer a identidade e a relevância cultural do meu estabelecimento."],
      ["musica", "Desenvolver uma atividade alinhada ao meu interesse pessoal pela música."], ["outro", "Outro."]], { max: 3 }],
  };
  const rotulo = (k, v) => (Q[k]?.[2] || []).find(([x]) => x === v)?.[1] || v;
  const cidadeDe = (cidadeUf) => String(cidadeUf || "").split("/")[0].trim();
  const norm = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();

  /** Nota de 0 a 100, faixa A/B/C e os motivos (o que somou e o que acendeu alerta). Mesma régua do banco. */
  function pontuar(d = {}) {
    const motivos = [], alertas = [], arr = (k) => (Array.isArray(d[k]) ? d[k] : []);
    if (d.modelo === "nao") alertas.push("Disse que não é o modelo de parceria que procura.");
    if (d.publico === "nao") alertas.push("Precisa de público maior que 80 a 120 pessoas.");
    let p = 0; const soma = (n, txt) => { if (n > 0) { p += n; motivos.push(`+${n} ${txt}`); } };
    soma({ cafe_bar: 20, casa_shows: 15, eventos: 8, outro: 5 }[d.tipo] || 0, `tipo: ${rotulo("tipo", d.tipo) || "–"}`);
    const cap = Number(d.capacidade) || 0;
    soma(cap >= 60 && cap <= 150 ? 15 : (cap >= 40 && cap < 60) || (cap > 150 && cap <= 250) ? 8 : cap > 0 ? 2 : 0, `capacidade em pé: ${cap || "–"}`);
    soma({ sim: 15, desenvolver: 8 }[d.modelo] || 0, "assume a operação local");
    soma({ sim: 10, possivelmente: 6, avaliar: 3 }[d.publico] || 0, "público de 80 a 120 faz sentido");
    const rec = arr("recursos"); soma(Math.min(10, (rec.includes("som") ? 4 : 0) + (rec.includes("luz") ? 2 : 0) + (rec.includes("forn_som") || rec.includes("forn_luz") ? 2 : 0) + (rec.includes("mobiliario") ? 2 : 0) + (rec.includes("experiencia") ? 3 : 0)), "estrutura para shows");
    const eq = arr("equipe"); soma(Math.min(12, ({ produtor: 8, gerente: 6, proprietario: 6, contratar: 1 }[d.responsavel] || 0) + (eq.includes("social") ? 3 : 0) + (eq.includes("produtor") ? 3 : 0)), `responsável: ${rotulo("responsavel", d.responsavel) || "–"}`);
    soma({ "4-7": 10, "8-11": 10, "12-18": 8, "18+": 6, "1-3": 4, nao_sei: 2 }[d.frequencia] || 0, `frequência: ${rotulo("frequencia", d.frequencia) || "–"}`);
    soma({ "3m": 8, "2m": 7, "1m": 4, nao_sei: 2, menos: 1 }[d.antecedencia] || 0, `antecedência: ${rotulo("antecedencia", d.antecedencia) || "–"}`);
    soma({ progressivo: 8, consolidada: 6, resultado: 2 }[d.implantacao] || 0, "visão de implantação");
    soma(Math.min(6, 2 * arr("comunidade").filter((x) => x !== "nenhuma").length), "comunidade própria");
    const naRede = CIDADES_REDE.some((c) => norm(c) === norm(cidadeDe(d.cidade_uf)));
    soma(naRede ? 5 : 0, "cidade já na rede do Tranquilo");
    const score = Math.min(100, p);
    const faixa = alertas.length ? "C" : score >= 65 ? "A" : score >= 45 ? "B" : "C";
    return { score, faixa, motivos, alertas, naRede };
  }

  /** O que falta para enviar (obrigatórias), na ordem do formulário. */
  function faltando(d = {}) {
    const f = [], vazio = (v) => v == null || String(v).trim() === "" || (Array.isArray(v) && !v.length);
    for (const [k, r] of [["nome_espaco", "Nome do espaço"], ["cidade_uf", "Cidade e estado"], ["nome", "Seu nome"], ["funcao", "Sua função"], ["whatsapp", "WhatsApp"], ["email", "Seu e-mail"], ["tipo", "Tipo de negócio"], ["modelo", "Modelo de parceria"]]) if (vazio(d[k])) f.push(r);
    if (d.email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(d.email).trim())) f.push("E-mail válido");
    if (d.modelo === "nao") return f;   // quem não quer o modelo termina aqui
    for (const [k, r] of [["capacidade", "Capacidade em pé"], ["publico", "Potencial com 80 a 120 pessoas"], ["frequencia", "Frequência mensal"], ["antecedencia", "Antecedência"], ["implantacao", "Período de implantação"]]) if (vazio(d[k])) f.push(r);
    if (d.whatsapp && String(d.whatsapp).replace(/\D/g, "").length < 10) f.push("WhatsApp com DDD");
    if (d.tipo === "outro" && vazio(d.tipo_outro)) f.push("Qual é o tipo de negócio");
    if (Array.isArray(d.motivacao) && d.motivacao.length > 3) f.push("No máximo 3 motivações");
    return f;
  }

  // Classificação em palavras (pedido do Thales, 30/11/2026: "sem score, sem semáforo; diga se vale a atenção").
  // A régua acima só ordena a fila; o que a equipe lê é isto.
  const CLASSE = {
    A: { nome: "Muito potencial", frase: "Vale a atenção do Gui agora." },
    B: { nome: "Precisa de qualificação", frase: "Pode dar certo, mas precisa de uma conversa para entender melhor." },
    C: { nome: "Fora do perfil", frase: "Não vale gastar tempo agora; fica guardada para conhecer o mercado." },
  };
  /** Parecer em texto: o que pesa a favor e o que preocupa, em frases curtas, a partir das respostas. */
  function parecer(d = {}, r = pontuar(d)) {
    const a = [], c = [], arr = (k) => (Array.isArray(d[k]) ? d[k] : []), cap = Number(d.capacidade) || 0;
    const tipo = { cafe_bar: "café, bar ou restaurante com público recorrente", casa_shows: "casa de shows com programação", eventos: "espaço de eventos", outro: d.tipo_outro || "outro tipo de negócio" }[d.tipo];
    if (tipo) (d.tipo === "eventos" ? c : a).push(`É ${tipo}${d.tipo === "eventos" ? ", ainda sem comunidade musical" : ""}.`);
    if (cap) (cap >= 60 && cap <= 150 ? a : c).push(`Cabem ${cap} pessoas em pé${cap >= 60 && cap <= 150 ? ", no tamanho do produto" : cap > 150 ? ", maior que o nosso formato intimista" : ", pequeno para o nosso formato"}.`);
    if (d.modelo === "sim") a.push("Topa assumir a operação local."); else if (d.modelo === "desenvolver") c.push("Topa o modelo, mas precisaria desenvolver parte da operação.");
    if (d.publico === "sim") a.push("Vê potencial econômico com 80 a 120 pessoas."); else if (d.publico && d.publico !== "nao") c.push("Ainda não sabe se 80 a 120 pessoas pagam a conta.");
    const freq = rotulo("frequencia", d.frequencia), ant = rotulo("antecedencia", d.antecedencia);
    if (["4-7", "8-11", "12-18", "18+"].includes(d.frequencia)) a.push(`Quer ${String(freq).toLowerCase().replace(/\.$/, "")} por mês${["3m", "2m"].includes(d.antecedencia) ? `, com ${String(ant).toLowerCase().replace(/\.$/, "")} de antecedência` : ""}.`);
    else if (d.frequencia) c.push(`Frequência pequena ou indefinida (${String(freq).toLowerCase().replace(/\.$/, "")}).`);
    if (["menos"].includes(d.antecedencia)) c.push("Só consegue abrir datas com menos de um mês de antecedência.");
    if (d.responsavel === "contratar") c.push("Ainda não tem quem toque a programação."); else if (d.responsavel) a.push(`Responsável pela implantação: ${String(rotulo("responsavel", d.responsavel)).toLowerCase().replace(/\.$/, "")}.`);
    if (!arr("recursos").includes("som") && !arr("recursos").includes("forn_som")) c.push("Não tem som próprio nem fornecedor.");
    const com = arr("comunidade").filter((x) => x !== "nenhuma");
    if (com.length >= 2) a.push("Já tem comunidade própria para mobilizar."); else if (arr("comunidade").includes("nenhuma")) c.push("Ainda não tem comunidade organizada.");
    if (d.implantacao === "resultado") c.push("Precisa que os primeiros eventos já deem lucro.");
    if (r.naRede) a.push("Fica numa cidade onde o Tranquilo já está.");
    for (const x of r.alertas || []) c.unshift(x);
    const k = CLASSE[r.faixa];
    return { classe: k.nome, resumo: k.frase, aFavor: a, atencao: c, texto: `${k.nome}. ${k.frase}${a.length ? " A favor: " + a.join(" ") : ""}${c.length ? " Atenção: " + c.join(" ") : ""}` };
  }

  g.TQCandidatura = { Q, DIAS, CIDADES_REDE, CLASSE, pontuar, parecer, faltando, rotulo, cidadeDe };
})(typeof window !== "undefined" ? window : globalThis);
