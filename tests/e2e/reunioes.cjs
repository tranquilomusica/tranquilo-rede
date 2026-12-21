// Reuniões comerciais (v46, ideia do Thales, 18/12/2026): a Isa cola a transcrição, a leitura sugere etapa, próxima ação e o
// que faltou perguntar; ela revisa e aprova, e o funil de artistas conta. Modo demonstração (leitura por regras), no celular.
const { chromium } = require('playwright');
const B = process.env.BASE || 'http://localhost:8790/'; const res = []; const ok = (c, m) => { res.push((c ? 'OK    ' : 'FALHA ') + m); if (!c) process.exitCode = 1; };
(async () => {
  const b = await chromium.launch(); const erros = [];
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 } });
  await ctx.route('**/config.js*', (r) => r.fulfill({ contentType: 'application/javascript', body: 'window.TQ_CONFIG = {}; window.TQ_INICIO_MODELO = "2000-01-01";' }));
  await ctx.addInitScript(() => { try { localStorage.setItem('tq-consentimento', 'tudo'); localStorage.setItem('tq-tutorial-publico', '1'); localStorage.setItem('tq-sem-trilha', '1'); } catch {} });
  const p = await ctx.newPage(); p.on('pageerror', (e) => erros.push(e.message));
  const pular = async () => { try { await p.waitForSelector('.tour-caixa', { timeout: 2500 }); await p.click('[data-tour="pular"]'); } catch {} };
  const como = async (id, tipo, nome, extra, aba) => {
    await p.evaluate(([id, tipo, nome, extra]) => { const d = JSON.parse(localStorage.getItem('tq-demo-v1')) || { usuarios: {}, insc: {}, casas: {}, chk: [], reg: [], sessao: null };
      d.usuarios[id] = { senha: 'demo123', perfil: { id, email: id + '@reun.test', nome, tipo, codigo_acesso: null, criado_em: new Date().toISOString(), senha_portal: true, senha_definida: true, tutorial_visto_em: new Date().toISOString(), ...extra } };
      d.sessao = id; localStorage.setItem('tq-demo-v1', JSON.stringify(d)); }, [id, tipo, nome, extra || {}]);
    await p.reload(); await p.waitForTimeout(800); await pular();
    await p.evaluate((k) => { const a = TQConta.areaDe?.(k); if (a) { S.sub = S.sub || {}; S.sub[a] = k; S.aba = a; } else S.aba = k; S.reun = undefined; S.reunAberta = null; render(); }, aba);
    await p.waitForTimeout(400);
  };
  const tudo = () => p.evaluate(() => document.body.innerText);
  try {
    await p.goto(B); await p.waitForSelector('.cidade'); await p.keyboard.press('Escape');
    // 1. Isa (Agenda) tem a aba dentro de Artistas
    await como('u-isa', 'equipe', 'Isa', { areas: ['agenda'] }, 'reunioes_com');
    ok(!!(await p.$('[data-sub="g_artistas|reunioes_com"]')), 'Agenda tem "Reuniões comerciais" em Artistas');
    ok(!!(await p.$('[data-reun-criar]')) && /Funil de artistas/.test(await tudo()), 'tela com o funil e o formulário de nova reunião');
    await p.click('[data-reun-criar]'); await p.waitForTimeout(200);
    ok(/nome do artista/.test(await p.textContent('#rcErr')), 'sem artista: diz o que falta e não envia');
    await p.fill('#rcArt', 'Maglore'); await p.fill('#rcTr', 'curta'); await p.click('[data-reun-criar]'); await p.waitForTimeout(200);
    ok(/muito curta/.test(await p.textContent('#rcErr')), 'transcrição curta é barrada');
    await p.fill('#rcCom', 'Teago'); await p.fill('#rcTr', 'Isa: oi! Hoje quero te apresentar o modelo econômico. Teago: li o documento e quero seguir. A ideia é tocar em Recife e Salvador em março, com a banda.');
    await p.click('[data-reun-criar]'); await p.waitForTimeout(700);
    ok(/Maglore/.test(await p.textContent('#reunLista')) && /Lida: revise e aprove/.test(await p.textContent('#reunLista')), 'enviou: aparece lida para revisar');
    // 2. Abrir e revisar
    await p.click('[data-reun-abrir]'); await p.waitForTimeout(400);
    let t = await tudo();
    ok(/Etapa sugerida: 5\. Agenda/.test(t) && /O que faltou perguntar/.test(t) && /ticket médio/i.test(t), 'leitura mostra a etapa sugerida (roteiro V7) e o checklist do que faltou (público e ticket)');
    ok(!!(await p.$('#rcMsg')) && /Oi, Teago!/.test(await p.inputValue('#rcMsg')), 'mensagem pronta com o que faltou, para o interlocutor');
    await p.selectOption('#rcEtapa', 'perdido'); await p.fill('#rcMotivo', ''); await p.click('[data-reun-salvar="aprovada"]'); await p.waitForTimeout(200);
    ok(/motivo/.test(await p.textContent('[data-reun] .err')), 'perdido sem motivo não aprova');
    await p.selectOption('#rcEtapa', 'proposta'); await p.fill('#rcAcao', 'Mandar a rota de março'); await p.fill('#rcData', '2026-12-22');
    await p.click('[data-reun-salvar="aprovada"]'); await p.waitForTimeout(600);
    t = await tudo();
    ok(/1 no CRM/.test(t) && !(await p.$('#rcEtapa')), 'aprovou: volta à lista e o artista entra no CRM');
    await p.selectOption('#reunF', 'aprovada'); await p.waitForTimeout(200);
    ok(/Aprovada/.test(await p.textContent('#reunLista')) && /Mandar a rota de março/.test(await p.textContent('#reunLista')), 'aprovada aparece com a próxima ação');
    await p.click('[data-reun-abrir]'); await p.waitForTimeout(300);
    ok(await p.$eval('#rcEtapa', (e) => e.disabled) && !(await p.$('[data-reun-apagar]')) && !!(await p.$('[data-reun-salvar="lida"]')), 'aprovada fica travada; só reabre (não apaga)');
    ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'sem rolagem lateral no celular');
    // 3. Operações e Marketing não têm a aba
    await como('u-gui', 'equipe', 'Gui', { areas: ['operacoes'] }, 'conta');
    ok(!(await p.evaluate(() => TQConta.areaDe?.('reunioes_com'))), 'Operações não tem a aba');
    await como('u-mk', 'equipe', 'Bruno', { areas: ['marketing'] }, 'conta');
    ok(!(await p.evaluate(() => TQConta.areaDe?.('reunioes_com'))), 'Marketing não tem a aba');
    ok(!erros.length, 'sem erro de JS' + (erros.length ? ': ' + erros[0] : ''));
  } catch (e) { ok(false, 'erro: ' + e.message); }
  console.log(res.join('\n')); await b.close();
})();
