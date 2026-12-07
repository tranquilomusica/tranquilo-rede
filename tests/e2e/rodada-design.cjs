// Rodada de design (07/12/2026): um nome por tela, uma barra só para o artista, sem a linha de etapas cortada no
// celular, "Ver:" numa linha só no celular e o Plano de dezembro da administração com caixas que ficam marcadas.
// Modo demonstração, dados fictícios (domínio .test).
const { chromium } = require('playwright');
const B = process.env.BASE || 'http://localhost:8790/'; const OUT = process.argv[2] || '/tmp';
const ok = (c, m) => { console.log((c ? 'OK    ' : 'FALHA ') + m); if (!c) process.exitCode = 1; };
(async () => {
  const b = await chromium.launch(); const erros = [];
  for (const [vk, vp] of [['d', { width: 1280, height: 900 }], ['m', { width: 390, height: 844 }]]) {
    const ctx = await b.newContext({ viewport: vp });
    await ctx.route('**/config.js*', (r) => r.fulfill({ contentType: 'application/javascript', body: 'window.TQ_CONFIG = {}; window.TQ_INICIO_MODELO = "2000-01-01";' }));
    await ctx.addInitScript(() => { try { localStorage.setItem('tq-consentimento', 'tudo'); localStorage.setItem('tq-tutorial-publico', '1'); localStorage.setItem('tq-dp-aberto', '1'); } catch {} });
    const p = await ctx.newPage(); p.on('pageerror', (e) => erros.push(e.message));
    const pular = async () => { try { await p.waitForSelector('.tour-caixa', { timeout: 2000 }); await p.click((await p.$('[data-tour="pular"]')) ? '[data-tour="pular"]' : '[data-tour="avancar"]'); } catch {} };
    const como = async (pf) => {
      await p.evaluate((pf) => { const d = JSON.parse(localStorage.getItem('tq-demo-v1')) || { usuarios: {}, insc: {}, casas: {}, chk: [], reg: [], sessao: null };
        d.usuarios[pf.id] = { senha: 'demo123', perfil: { codigo_acesso: null, vinculo_nome: null, criado_em: new Date().toISOString(), senha_portal: true, senha_definida: true, tutorial_visto_em: new Date().toISOString(), ...pf } };
        d.sessao = pf.id; localStorage.setItem('tq-demo-v1', JSON.stringify(d)); }, pf);
      await p.reload(); await p.waitForTimeout(700); await pular();
    };
    const ir = async (k) => { await p.evaluate((k) => { const a = TQConta.areaDe?.(k) || k; S.sub = S.sub || {}; if (a !== k) S.sub[a] = k; S.aba = a; render(); }, k); await p.waitForTimeout(250); };
    const app = async () => (await p.textContent('#app')).replace(/\s+/g, ' ');
    await p.goto(B); await p.waitForTimeout(600); await p.evaluate(() => localStorage.removeItem('tq-demo-v1'));

    // Artista: a trilha é a única barra; sem a linha de 6 etapas e sem "0 de 5 partes".
    await como({ id: 'u-ana', email: 'ana@art.test', nome: 'Ana Teste', tipo: 'artista', vinculo_nome: 'Ana Teste' });
    await ir('passos');
    ok(!(await p.$('#app ol.tempo')), vk + ': artista sem a linha de etapas');
    ok(/Sua trilha/.test(await app()) && !/partes\)/.test(await app()), vk + ': artista vê uma barra só (a trilha), sem a contagem da ficha');
    ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), vk + ': sem rolagem para o lado');

    // Pessoa da equipe que caiu numa conta de artista sem vínculo (caso da Zerrinha, 07/12/2026): a Conta explica o que fazer.
    await como({ id: 'u-solta', email: 'solta@eq.test', nome: 'Pessoa Teste', tipo: 'artista' });
    await ir('conta');
    ok(!!(await p.$('#souEquipe')) && /Administração → Pessoas/.test(await app()), vk + ': conta de artista sem vínculo explica como virar Equipe');
    await como({ id: 'u-ana', email: 'ana@art.test', nome: 'Ana Teste', tipo: 'artista', vinculo_nome: 'Ana Teste' }); await ir('conta');
    ok(!(await p.$('#souEquipe')), vk + ': artista com vínculo não vê o aviso');
    // Casa: "Próximos passos" no menu, no seletor e no título.
    await como({ id: 'u-casa', email: 'casa@casa.test', nome: 'Casa Teste', tipo: 'casa', vinculo_nome: 'Casa Teste' });
    await ir('passos');
    ok(await p.evaluate(() => TQConta.abas().some(([, t]) => t === 'Próximos passos')), vk + ': casa: menu "Próximos passos"');
    ok(/<h1>Próximos passos<\/h1>/.test(await p.innerHTML('#app')) && !/Datas confirmadas|Passo a passo</.test(await p.innerHTML('#app')), vk + ': casa: título e seletor com o mesmo nome');

    // Administração: "Para você" e o Plano de dezembro.
    await como({ id: 'u-adm', email: 'adm@eq.test', nome: 'Marina', tipo: 'adm' });
    ok(await p.evaluate(() => TQConta.subsDoGrupo('g_hoje').some(([k, t]) => k === 'inicio' && t === 'Para você')), vk + ': adm: "Comece por aqui" virou "Para você"');
    if (vk === 'm') { await ir('inicio'); const nav = await p.$('#app .subnav');
      if (nav) { const r = await nav.evaluate((n) => { const bs = [...n.querySelectorAll('button')]; return { linhas: new Set(bs.map((x) => Math.round(x.getBoundingClientRect().top))).size, larg: n.scrollWidth > n.clientWidth || bs.length < 3 }; });
        ok(r.linhas === 1, vk + ': "Ver:" numa linha só no celular'); } }
    await ir('plano_dezembro');
    ok(/Plano de dezembro/.test(await app()) && /O que é da Marina/.test(await app()) && /Fica para janeiro/.test(await app()), vk + ': Plano de dezembro abre');
    const antes = await app();
    await p.click('[data-plano="m1"]'); await p.waitForTimeout(250);
    ok(await p.evaluate(() => JSON.parse(localStorage.getItem('tq-plano-dez')).m1 === true) && (await p.$eval('[data-plano="m1"]', (x) => x.checked)), vk + ': a caixa fica marcada');
    ok((await app()) !== antes && /4 de 21 itens/.test(await app()), vk + ': o andamento sobe');
    await p.reload(); await p.waitForTimeout(700); await ir('plano_dezembro');
    ok(await p.$eval('[data-plano="m1"]', (x) => x.checked), vk + ': continua marcada depois de recarregar');
    if (vk === 'm') await p.screenshot({ path: OUT + '/plano-m.png', fullPage: true });
    await ctx.close();
  }
  ok(erros.length === 0, 'sem erros de JavaScript ' + erros.join(' | '));
  await b.close();
})();
