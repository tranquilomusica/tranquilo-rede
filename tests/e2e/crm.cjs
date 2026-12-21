// v49 (21/12/2026): CRM de artistas oficial. A Isa cria artista, marca o recall, vê os recalls no topo; aprovar uma reunião
// atualiza o artista no CRM. Modo demonstração, no celular.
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
    await como('u-isa', 'equipe', 'Isa', { areas: ['agenda'] }, 'reunioes_com');
    let t = await tudo();
    ok(/CRM de artistas/.test(t) && !!(await p.$('[data-crm-recalls]')) && /Reuniões e conversas/.test(t), 'tela do CRM: recalls, funil e reuniões');
    await p.click('[data-crm-novo]'); await p.waitForTimeout(300);
    await p.click('[data-crm-salvar]'); await p.waitForTimeout(200);
    ok(/nome do artista/.test(await p.textContent('[data-crm] .err')), 'sem nome não salva');
    await p.fill('#crmArt', 'Maglore'); await p.selectOption('#crmEtapa', 'interessado'); await p.fill('#crmAcao', 'Mandar a rota de março');
    await p.click('[data-crm-adiar="2"]'); ok(!!(await p.inputValue('#crmData')), 'botão "2 dias" marca o recall');
    await p.evaluate(() => { document.querySelector('#crmData').value = new Date(Date.now() - 3 * 3600e3 - 2 * 864e5).toISOString().slice(0, 10); });
    await p.click('[data-crm-salvar]'); await p.waitForTimeout(600);
    t = await p.textContent('[data-crm-recalls]');
    ok(/Atrasados · 1/.test(t) && /Maglore/.test(t) && /Mandar a rota de março/.test(t), 'recall atrasado aparece no topo');
    await p.click('[data-crm-novo]'); await p.waitForTimeout(300); await p.fill('#crmArt', 'maglore'); await p.click('[data-crm-salvar]'); await p.waitForTimeout(300);
    ok(/já está no CRM/.test(await p.textContent('[data-crm] .err')), 'artista repetido é barrado');
    await p.click('[data-crm-voltar]'); await p.waitForTimeout(300);
    // reunião aprovada atualiza o artista
    await p.fill('#rcArt', 'Maglore'); await p.fill('#rcTr', 'Isa: oi! Teago: li o documento do modelo e quero seguir, bora fechar as datas de março em Recife e Salvador. Confirmamos.');
    await p.click('[data-reun-criar]'); await p.waitForTimeout(700);
    await p.click('[data-reun-abrir]'); await p.waitForTimeout(400);
    await p.selectOption('#rcEtapa', 'ganho_comercial'); await p.fill('#rcAcao', 'Mandar o contrato'); await p.click('[data-reun-salvar="aprovada"]'); await p.waitForTimeout(800);
    t = await tudo();
    ok(/Ganho comercial/i.test(await p.textContent('#crmLista')) && /Mandar o contrato/.test(t), 'reunião aprovada leva a etapa e a próxima ação para o CRM');
    await p.click('[data-crm-abrir]'); await p.waitForTimeout(400);
    t = await tudo();
    ok(/Histórico de etapas/.test(t) && /Interessado → Ganho comercial/.test(t) && /Reuniões e conversas/.test(t), 'ficha do artista: histórico de etapas e reuniões');
    ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'sem rolagem lateral no celular');
  } catch (e) { ok(false, 'erro: ' + e.message); }
  ok(!erros.length, 'sem erro JS ' + erros.join(' | '));
  console.log(res.join('\n')); await b.close();
})();
