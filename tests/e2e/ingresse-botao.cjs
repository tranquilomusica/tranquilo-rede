// Botão "Cadastre-se para acompanhar as vendas" na área do artista (Isa, 10/12/2026), no modo demonstração:
// aparece enquanto o acesso não foi liberado, leva à Ingresse, oferece abrir a ficha e some quando a equipe libera.
const { chromium } = require('playwright');
const B = process.env.BASE || 'http://localhost:8790/'; const res = []; const ok = (c, m) => { res.push((c ? 'OK    ' : 'FALHA ') + m); if (!c) process.exitCode = 1; };
(async () => {
  const b = await chromium.launch(); const erros = [];
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 } });
  await ctx.route('**/config.js*', (r) => r.fulfill({ contentType: 'application/javascript', body: 'window.TQ_CONFIG = {}; window.TQ_INICIO_MODELO = "2000-01-01";' }));
  await ctx.addInitScript(() => { try { localStorage.setItem('tq-consentimento', 'tudo'); localStorage.setItem('tq-tutorial-publico', '1'); localStorage.setItem('tq-sem-trilha', '1'); } catch {} });
  const p = await ctx.newPage(); p.on('pageerror', (e) => erros.push(e.message));
  const pular = async () => { try { await p.waitForSelector('.tour-caixa', { timeout: 2500 }); await p.click('[data-tour="pular"]'); } catch {} };
  const como = async (insc) => {
    await p.evaluate((insc) => { const d = JSON.parse(localStorage.getItem('tq-demo-v1')) || { usuarios: {}, insc: {}, casas: {}, chk: [], reg: [], sessao: null };
      d.usuarios['u-bia'] = { senha: 'demo123', perfil: { id: 'u-bia', email: 'bia@ingresse.test', nome: 'Bia Teste', tipo: 'artista', vinculo_nome: 'Bia Teste', codigo_acesso: null, criado_em: new Date().toISOString(), senha_portal: true, senha_definida: true, tutorial_visto_em: new Date().toISOString() } };
      d.insc = d.insc || {}; if (insc) d.insc['u-bia'] = { user_id: 'u-bia', status: 'rascunho', criado_em: new Date().toISOString(), ...insc }; else delete d.insc['u-bia'];
      d.sessao = 'u-bia'; localStorage.setItem('tq-demo-v1', JSON.stringify(d)); }, insc);
    await p.reload(); await p.waitForTimeout(800); await pular();
    await p.evaluate(() => { const a = TQConta.areaDe?.('passos') || 'passos'; S.sub = S.sub || {}; if (a !== 'passos') S.sub[a] = 'passos'; S.aba = a; render(); }); await p.waitForTimeout(200);
  };
  try {
    await p.goto(B); await p.waitForSelector('.cidade'); await p.keyboard.press('Escape');
    await como(null);
    const cta = await p.$('[data-ingresse-cta]');
    ok(!!cta, 'artista sem e-mail da Ingresse vê o cartão "Acompanhe as vendas dos seus shows"');
    const href = await p.getAttribute('[data-ingresse-cadastro]', 'href');
    ok(/^https:\/\/backstage\.ingresse\.com/.test(href || ''), `o botão leva ao cadastro da Ingresse (${href})`);
    ok(/Cadastre-se para acompanhar as vendas/.test(await p.textContent('[data-ingresse-cadastro]')), 'texto do botão: "Cadastre-se para acompanhar as vendas"');
    ok(!!(await p.$('[data-ingresse-cta] [data-ir="inscricao"]')), 'oferece "Informar o e-mail na ficha"');
    const box = await cta.boundingBox(); ok(box && box.width <= 390, 'cabe no celular (sem rolagem lateral)');
    ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'página sem rolagem lateral no celular');
    await p.click('[data-ingresse-cta] [data-ir="inscricao"]'); await p.waitForTimeout(300);
    ok(await p.evaluate(() => S.aba === 'inscricao' || Object.values(S.sub || {}).includes('inscricao')), 'o botão abre a ficha');
    await como({ dados: { ingresse_emails: 'bia@ingresse.test' } });
    ok(!!(await p.$('[data-ingresse-cta]')) && !(await p.$('[data-ingresse-cta] [data-ir="inscricao"]')), 'com e-mail informado e ainda não liberado: continua o botão, sem pedir o e-mail de novo');
    ok(!!(await p.$('[data-ingresse-espera]')), '…e aparece "esperando a equipe liberar"');
    await como({ dados: { ingresse_emails: 'bia@ingresse.test' }, ingresse_acesso: { emails: ['bia@ingresse.test'] } });
    ok(!(await p.$('[data-ingresse-cta]')) && !!(await p.$('[data-ingresse-ok]')), 'acesso liberado: o botão some e fica o "✓ Você já consegue acompanhar as vendas"');
    ok(!erros.length, 'sem erro de JS' + (erros.length ? ': ' + erros[0] : ''));
  } catch (e) { ok(false, 'erro: ' + e.message); }
  console.log(res.join('\n')); await b.close();
})();
