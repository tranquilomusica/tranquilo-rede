// Material de campanha do artista (pedido da Isa, 07/12/2026): no "Para você" do Marketing aparece o artista com data
// marcada que subiu release ou fotos na ficha nos últimos 14 dias. Quem não tem data, ou subiu há mais tempo, não aparece.
const { chromium } = require('playwright');
const B = process.env.BASE || 'http://localhost:8790/'; const res = []; const ok = (c, m) => { res.push((c ? 'OK    ' : 'FALHA ') + m); if (!c) process.exitCode = 1; };
(async () => {
  const b = await chromium.launch(); const erros = [];
  const ctx = await b.newContext({ viewport: { width: 1280, height: 1500 } });
  await ctx.route('**/config.js*', (r) => r.fulfill({ contentType: 'application/javascript', body: 'window.TQ_CONFIG = {}; window.TQ_INICIO_MODELO = "2000-01-01";' }));
  await ctx.addInitScript(() => { try { localStorage.setItem('tq-consentimento', 'tudo'); localStorage.setItem('tq-sem-trilha', '1'); localStorage.setItem('tq-tutorial-publico', '1'); } catch {} });
  const p = await ctx.newPage(); p.on('pageerror', (e) => erros.push(e.message)); p.on('dialog', (d) => d.accept());
  const pular = async () => { try { await p.waitForSelector('.tour-caixa', { timeout: 2500 }); await p.click((await p.$('[data-tour="pular"]')) ? '[data-tour="pular"]' : '[data-tour="avancar"]'); } catch {} };
  try {
    await p.goto(B); await p.waitForSelector('.cidade'); await p.keyboard.press('Escape');
    await p.click('#entrar'); await p.click('[data-demo="equipe"]'); await pular(); await p.waitForTimeout(400);
    await p.evaluate(() => {
      const d = JSON.parse(localStorage.getItem('tq-demo-v1')), agora = new Date().toISOString(), dia = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
      d.usuarios[d.sessao].perfil.areas = ['marketing'];
      const ins = (uid, nome, dados, em) => { d.insc[uid] = { id: 'i-' + uid, user_id: uid, dados: { nome_artistico: nome, ...dados }, status: 'enviado', criado_em: em, atualizado_em: em }; };
      ins('u-a', 'Artista Com Material', { release: 'r'.repeat(220) }, agora);
      ins('u-b', 'Artista Sem Data', { release: 'r'.repeat(220) }, agora);
      ins('u-c', 'Artista Antigo', { release: 'r'.repeat(220) }, new Date(Date.now() - 30 * 864e5).toISOString());
      ins('u-d', 'Artista Sem Material', {}, agora);
      d.arqs = [...(d.arqs || []), { user_id: 'u-a', evento_id: 'ficha_fotos', nome: 'foto1.jpg', caminho: 'u-a/ficha_fotos/foto1.jpg', em: agora }, { user_id: 'u-a', evento_id: 'ficha_fotos', nome: 'foto2.jpg', caminho: 'u-a/ficha_fotos/foto2.jpg', em: agora }];
      const dp = (id, uid, nome) => ({ id, dia: dia(10), produto: 'Apresenta', cidade: 'Santo André/SP', casa_nome: 'Casa Teste', status: 'confirmada', criado_em: agora, artistas: [{ nome, user_id: uid, ordem: 1 }] });
      d.datasP = [...(d.datasP || []), dp('dpa', 'u-a', 'Artista Com Material'), dp('dpc', 'u-c', 'Artista Antigo'), dp('dpd', 'u-d', 'Artista Sem Material')];
      localStorage.setItem('tq-demo-v1', JSON.stringify(d));
    });
    await p.reload(); await p.waitForTimeout(1200); await pular();
    await p.evaluate(() => { S.aba = 'hoje'; render(); }); await p.waitForTimeout(1500);
    const t = await p.textContent('#app');
    ok(/Material de campanha chegou/.test(t), 'Marketing: bloco "Material de campanha chegou" no Para você');
    ok(/Artista Com Material/.test(t) && /release ✓/.test(t) && /2 fotos ✓/.test(t), 'mostra o artista com data, release e fotos');
    const bl = await p.evaluate(() => { const h = [...document.querySelectorAll('#app *')].find((x) => x.children.length === 0 && /Material de campanha chegou/.test(x.textContent)); let n = h; while (n && !/Artista Com Material/.test(n.textContent)) n = n.parentElement; return n ? n.textContent : ''; });
    ok(!/Artista Sem Data/.test(bl) && !/Artista Antigo/.test(bl) && !/Artista Sem Material/.test(bl), 'não mostra quem não tem data, quem subiu há mais de 14 dias nem quem não subiu nada');
    await p.screenshot({ path: '/tmp/claude-0/material.png' });
    await p.evaluate(() => { const d = JSON.parse(localStorage.getItem('tq-demo-v1')); d.usuarios[d.sessao].perfil.areas = ['agenda']; localStorage.setItem('tq-demo-v1', JSON.stringify(d)); });
    await p.reload(); await p.waitForTimeout(1200); await pular(); await p.evaluate(() => { S.aba = 'hoje'; render(); }); await p.waitForTimeout(1500);
    ok(!/Material de campanha chegou/.test(await p.textContent('#app')), 'Agenda (Isa) não recebe esse aviso: é do Marketing');
  } catch (e) { ok(false, 'erro: ' + e.message); }
  ok(!erros.length, 'sem erro de JavaScript' + (erros.length ? ': ' + erros.join(' | ') : ''));
  console.log(res.join('\n')); await b.close();
})();
