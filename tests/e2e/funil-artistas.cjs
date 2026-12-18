// Funil (reunião com o Thales, 17/12/2026): visão por trimestre, funil de artistas e "quantos prospectar", no computador e no celular.
const { chromium } = require('playwright');
const B = process.env.BASE || 'http://localhost:8790/'; const ok = (c, m) => { console.log((c ? 'OK   ' : 'FALHA') + ' ' + m); if (!c) process.exitCode = 1; };
const COD = {}; for (const [t, c] of require('fs').readFileSync(process.env.ACESSOS || '/tmp/tq-acessos.tsv', 'utf8').trim().split('\n').map((l) => l.split('\t'))) COD[t] ||= c;
(async () => {
  const b = await chromium.launch(); const erros = [];
  for (const [nome, vp] of [['computador', { width: 1280, height: 860 }], ['celular', { width: 390, height: 844 }]]) {
    const ctx = await b.newContext({ viewport: vp });
    await ctx.route('**/config.js*', (r) => r.fulfill({ contentType: 'application/javascript', body: 'window.TQ_CONFIG = {}; window.TQ_INICIO_MODELO = "2000-01-01";' }));
    await ctx.addInitScript(() => { try { for (const k of ['tq-tutorial-publico', 'tq-sem-trilha', 'tq-dp-aberto']) localStorage.setItem(k, '1'); localStorage.setItem('tq-consentimento', 'tudo'); localStorage.setItem('tq-tutorial-codigo-equipe', '2099-01-01'); localStorage.setItem('tq-funil-metas', JSON.stringify({ '2027-01': 30, '2027-02': 50, '2027-03': 70 })); } catch {} });
    const p = await ctx.newPage(); p.on('pageerror', (e) => erros.push(e.message));
    await p.goto(B + '#c=' + COD.equipe); await p.waitForSelector('[data-aba="funil"]', { state: 'attached', timeout: 10000 });
    await p.evaluate(() => document.querySelector('[data-aba="funil"]').click()); await p.waitForTimeout(600);
    let t = await p.innerText('#app');
    ok(/Funil de artistas/.test(t) && /Ganho comercial/i.test(t) && /Ainda não abordados/i.test(t), `${nome}: funil de artistas com as etapas`);
    ok(/Quantos artistas prospectar/.test(t) && /artistas fechando|Meta garantida/.test(t), `${nome}: calculadora de prospecção`);
    await p.selectOption('#funilVisao', 'trimestre'); await p.waitForTimeout(400);
    t = await p.innerText('#app');
    ok(/1º trimestre de 2027/.test(t) && (await p.$$('.funil-tri')).length >= 1, `${nome}: visão por trimestre`);
    ok(/de 150/.test(t), `${nome}: meta do trimestre soma 30 + 50 + 70`);
    await p.selectOption('#funilDpa', '6'); await p.waitForTimeout(300);
    ok(/Com 6 datas por artista/.test(await p.innerText('#app')), `${nome}: datas por artista muda a conta`);
    ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${nome}: sem rolagem lateral`);
    await ctx.close();
  }
  ok(!erros.length, 'sem erro JS ' + erros.join(' | '));
  await b.close();
})();
