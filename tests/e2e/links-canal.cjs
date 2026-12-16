// Gerador de links por canal (Marina, 16/12/2026): Marketing gera o link de cada divulgação no padrão único de UTM.
const { chromium } = require('playwright');
const B = process.env.BASE || 'http://localhost:8790/'; const res = []; const ok = (c, m) => { res.push((c ? 'OK    ' : 'FALHA ') + m); if (!c) process.exitCode = 1; };
(async () => {
  const b = await chromium.launch(); const erros = [];
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 } });
  await ctx.route('**/config.js*', (r) => r.fulfill({ contentType: 'application/javascript', body: 'window.TQ_CONFIG = {}; window.TQ_INICIO_MODELO = "2000-01-01";' }));
  await ctx.addInitScript(() => { try { localStorage.setItem('tq-consentimento', 'tudo'); localStorage.setItem('tq-tutorial-publico', '1'); localStorage.setItem('tq-sem-trilha', '1'); } catch {} });
  const p = await ctx.newPage(); p.on('pageerror', (e) => erros.push(e.message));
  const pular = async () => { try { await p.waitForSelector('.tour-caixa', { timeout: 2500 }); await p.click('[data-tour="pular"]'); } catch {} };
  const como = async (id, areas) => {
    await p.evaluate(([id, areas]) => { const d = JSON.parse(localStorage.getItem('tq-demo-v1')) || { usuarios: {}, insc: {}, casas: {}, chk: [], reg: [], sessao: null };
      d.usuarios[id] = { senha: 'demo123', perfil: { id, email: id + '@links.test', nome: id, tipo: 'equipe', areas, codigo_acesso: null, criado_em: new Date().toISOString(), senha_portal: true, senha_definida: true, tutorial_visto_em: new Date().toISOString() } };
      d.sessao = id; localStorage.setItem('tq-demo-v1', JSON.stringify(d)); }, [id, areas]);
    await p.reload(); await p.waitForTimeout(800); await pular();
  };
  const abrir = async () => { await p.evaluate(() => { S.sub = S.sub || {}; S.sub.g_campanhas = 'links_canal'; S.aba = 'g_campanhas'; render(); }); await p.waitForTimeout(200); };
  try {
    await p.goto(B); await p.waitForSelector('.cidade'); await p.keyboard.press('Escape');
    await como('u-mk', ['marketing']); await abrir();
    ok(!!(await p.$('[data-gerador-link]')), 'Marketing vê o gerador em Campanhas › Links por canal');
    await p.fill('#glDestino', 'ingresse.com/evento'); await p.fill('#glCampanha', 'x'); await p.click('[data-gerar-link]');
    ok(/https:\/\//.test(await p.textContent('#glSaida')), 'endereço sem https: pede o endereço completo');
    await p.fill('#glDestino', 'https://www.ingresse.com/tranquilo-campinas?x=1'); await p.fill('#glCampanha', ''); await p.click('[data-gerar-link]');
    ok(/nome da campanha/.test(await p.textContent('#glSaida')), 'sem campanha: pede o nome');
    await p.selectOption('#glCanal', { label: 'Instagram: stories' }); await p.fill('#glCampanha', 'Apresenta Campinas Janeiro 2026'); await p.fill('#glConteudo', 'Reels Teaser'); await p.click('[data-gerar-link]');
    const l = await p.textContent('[data-link-gerado]'); const u = new URL(l);
    ok(u.searchParams.get('utm_source') === 'instagram' && u.searchParams.get('utm_medium') === 'stories', `canal vira utm_source/utm_medium (${l})`);
    ok(u.searchParams.get('utm_campaign') === 'apresenta-campinas-janeiro-2026' && u.searchParams.get('utm_content') === 'reels-teaser', 'campanha e peça em minúsculas, sem espaço');
    ok(u.searchParams.get('x') === '1' && u.pathname === '/tranquilo-campinas', 'mantém o resto do link');
    ok(!!(await p.$('[data-copiar-link]')), 'tem o botão Copiar');
    ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'sem rolagem lateral no celular');
    await como('u-ag', ['agenda']);
    ok(!(await p.evaluate(() => [...document.querySelectorAll('[data-sub]')].some((b) => b.dataset.sub.endsWith('|links_canal')))), 'Agenda não tem a aba');
    ok(!erros.length, 'sem erro de JS' + (erros.length ? ': ' + erros[0] : ''));
  } catch (e) { ok(false, 'erro: ' + e.message); }
  console.log(res.join('\n')); await b.close();
})();
