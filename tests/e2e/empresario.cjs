// Conta de empresário (Isa e Marina, 07/12/2026), no modo demonstração: a Agenda liga artistas a um empresário (um com
// conta e um sem e-mail), o empresário entra, escolhe o artista e vê a conta dele; outro artista não vê nada; o artista
// vê quem é o empresário. Dados fictícios (domínio .test).
const { chromium } = require('playwright');
const B = process.env.BASE || 'http://localhost:8790/'; const OUT = process.argv[2] || '/tmp';
const ok = (c, m) => { console.log((c ? 'OK    ' : 'FALHA ') + m); if (!c) process.exitCode = 1; };
(async () => {
  const b = await chromium.launch(); const erros = [];
  for (const [vk, vp] of [['d', { width: 1280, height: 900 }], ['m', { width: 390, height: 844 }]]) {
    const ctx = await b.newContext({ viewport: vp });
    await ctx.route('**/config.js*', (r) => r.fulfill({ contentType: 'application/javascript', body: 'window.TQ_CONFIG = {}; window.TQ_INICIO_MODELO = "2000-01-01";' }));
    await ctx.addInitScript(() => { try { localStorage.setItem('tq-consentimento', 'tudo'); localStorage.setItem('tq-tutorial-publico', '1'); localStorage.setItem('tq-dp-aberto', '1'); localStorage.setItem('tq-sem-trilha', '1'); } catch {} });
    const p = await ctx.newPage(); p.on('pageerror', (e) => erros.push(e.message)); p.on('dialog', (d) => d.accept());
    const pular = async () => { try { await p.waitForSelector('.tour-caixa', { timeout: 2000 }); await p.click((await p.$('[data-tour="pular"]')) ? '[data-tour="pular"]' : '[data-tour="avancar"]'); } catch {} };
    const como = async (pf) => {
      await p.evaluate((pf) => { const d = JSON.parse(localStorage.getItem('tq-demo-v1')) || { usuarios: {}, insc: {}, casas: {}, chk: [], reg: [], sessao: null };
        d.usuarios[pf.id] = { senha: 'demo123', perfil: { codigo_acesso: null, vinculo_nome: null, criado_em: new Date().toISOString(), senha_portal: true, senha_definida: true, tutorial_visto_em: new Date().toISOString(), ...(d.usuarios[pf.id]?.perfil || {}), ...pf } };
        d.sessao = pf.id; localStorage.setItem('tq-demo-v1', JSON.stringify(d)); }, pf);
      await p.reload(); await p.waitForTimeout(700); await pular();
    };
    const ir = async (k) => { await p.evaluate((k) => { const a = TQConta.areaDe?.(k) || k; S.sub = S.sub || {}; if (a !== k) S.sub[a] = k; S.aba = a; render(); }, k); await p.waitForTimeout(200); };
    const app = async () => (await p.textContent('#app')).replace(/\s+/g, ' ');
    await p.goto(B); await p.waitForTimeout(600);
    await p.evaluate(() => localStorage.removeItem('tq-demo-v1'));
    // Artistas com conta: Ana (vai ter empresário) e Beto (não).
    await como({ id: 'u-ana', email: 'ana@art.test', nome: 'Ana Teste', tipo: 'artista', vinculo_nome: 'Ana Teste' });
    await p.evaluate(() => { const d = JSON.parse(localStorage.getItem('tq-demo-v1')); d.insc['u-ana'] = { id: 'i-ana', user_id: 'u-ana', dados: { nome_artistico: 'Ana Teste', release: 'Release da Ana, cantora de Recife.' }, status: 'rascunho', criado_em: new Date().toISOString() }; localStorage.setItem('tq-demo-v1', JSON.stringify(d)); });
    await como({ id: 'u-beto', email: 'beto@art.test', nome: 'Beto Teste', tipo: 'artista', vinculo_nome: 'Beto Teste' });

    // Marketing não vê a parte Empresários; Agenda vê.
    await como({ id: 'u-bruno', email: 'bruno@eq.test', nome: 'Bruno', tipo: 'equipe', areas: ['marketing'] });
    ok(!(await p.evaluate(() => TQConta.subsDoGrupo('g_artistas').some(([k]) => k === 'empresarios'))), vk + ': Marketing não vê "Empresários"');
    await como({ id: 'u-isa', email: 'isa@eq.test', nome: 'Isa', tipo: 'equipe', areas: ['agenda'] });
    ok(await p.evaluate(() => TQConta.subsDoGrupo('g_artistas').some(([k]) => k === 'empresarios')), vk + ': Agenda vê "Empresários" em Artistas');
    await ir('empresarios'); await p.waitForSelector('#empLigar');
    await p.click('#empLigar'); await p.waitForTimeout(300);
    ok(/Escreva o e-mail do empresário/.test(await app()), vk + ': sem e-mail, avisa e não liga');
    await p.fill('#empEmail', 'emp@agencia.test'); await p.fill('#empNome', 'Paulo Empresário');
    await p.click('#empLigar'); await p.waitForTimeout(300);
    ok(/Escolha um artista/.test(await app()), vk + ': sem artista, avisa e não liga');
    await p.selectOption('#empArt', 'u-ana'); await p.click('#empLigar'); await p.waitForTimeout(800);
    ok(/Ligado/.test(await app()), vk + ': liga a Ana ao empresário e convida');
    await p.fill('#empEmail', 'emp@agencia.test'); await p.fill('#empNovoArt', 'Duo Sem Email'); await p.click('#empLigar'); await p.waitForTimeout(800);
    let t = await app();
    ok(/Paulo Empresário/.test(t) && /convite enviado/.test(t) && /Ana Teste/.test(t) && /Duo Sem Email/.test(t), vk + ': lista o empresário com os 2 artistas e o convite pendente');
    if (vk === 'd') await p.screenshot({ path: OUT + '/empresario-isa.png', fullPage: true });

    // Empresário entra (conta criada pelo link do convite) e escolhe o artista.
    await como({ id: 'u-emp', email: 'emp@agencia.test', nome: 'Paulo Empresário', tipo: 'artista' });
    t = await app();
    ok(await p.evaluate(() => S.conta.perfil.tipo === 'empresario' && !!S.emp), vk + ': o convite vira conta de empresário');
    ok(/Seus artistas/.test(t) && /Ana Teste/.test(t) && /Duo Sem Email/.test(t) && !/Beto/.test(t), vk + ': "Seus artistas" lista só os 2 artistas dele');
    if (vk === 'm') await p.screenshot({ path: OUT + '/empresario-lista-m.png', fullPage: true });
    await p.click('[data-emp-art="u-ana"]'); await p.waitForTimeout(800);
    ok(await p.evaluate(() => S.conta.perfil.id === 'u-ana' && S.emp.alvo === 'u-ana'), vk + ': abre a conta da Ana');
    ok(/Você está cuidando de Ana Teste/.test(await app()), vk + ': faixa "Você está cuidando de Ana Teste" no topo');
    await ir('inscricao'); await p.waitForTimeout(300);
    ok(await p.evaluate(() => /Release da Ana/.test(JSON.stringify(S.conta.insc || {}))), vk + ': vê a ficha da Ana');
    ok(/Ficha de Ana Teste/.test(await app()) && /preenchendo como empresário de Ana Teste/.test(await app()) && /Rider técnico de Ana Teste/.test(await app()) && !/Seu rider técnico/.test(await app()), vk + ': a ficha fala da Ana, não com o empresário');
    ok(await p.evaluate(() => TQConta.abas().some(([k]) => k === 'emp_artistas')), vk + ': "Seus artistas" continua no menu para trocar');
    if (vk === 'm') await p.screenshot({ path: OUT + '/empresario-ana-m.png', fullPage: true });
    await ir('conta'); t = await app();
    ok(/emp@agencia\.test/.test(t) && !/ana@art\.test/.test(t), vk + ': a aba Conta mostra a conta do empresário, não a da Ana');
    // Recarregar mantém o artista escolhido.
    await p.reload(); await p.waitForTimeout(800); await pular();
    ok(await p.evaluate(() => S.emp?.alvo === 'u-ana'), vk + ': ao recarregar continua na Ana');
    await p.click('[data-emp-trocar]'); await p.waitForTimeout(200); await p.click('button[data-emp-art]'); await p.waitForTimeout(800);
    ok(await p.evaluate(() => /Duo Sem Email/.test(S.emp.alvoNome) && S.emp.semEmail), vk + ': troca para o artista sem e-mail');

    // Outro artista não vê nada; a Ana vê quem é o empresário dela.
    await como({ id: 'u-beto', email: 'beto@art.test', tipo: 'artista' });
    ok(await p.evaluate(() => !S.emp && S.conta.perfil.id === 'u-beto'), vk + ': Beto entra na própria conta, sem nada do empresário');
    await como({ id: 'u-ana', email: 'ana@art.test', tipo: 'artista' });
    await ir('conta'); await p.waitForTimeout(400); await ir('conta');
    ok(/Seu empresário/.test(await app()) && /Paulo Empresário/.test(await app()), vk + ': a Ana vê "Seu empresário: Paulo Empresário"');
    ok(!(await p.$('[data-emp-desligar]')), vk + ': a Ana não tem botão para desligar o empresário');

    // A Agenda desliga: o empresário perde o artista.
    await como({ id: 'u-isa', email: 'isa@eq.test', tipo: 'equipe', areas: ['agenda'] }); await ir('empresarios'); await p.waitForSelector('[data-emp-desligar]');
    await p.click('[data-emp-desligar^="emp@agencia.test|u-ana"]'); await p.waitForTimeout(500);
    await como({ id: 'u-emp', email: 'emp@agencia.test', tipo: 'empresario' });
    ok(await p.evaluate(() => S.emp.arts.length === 1 && !S.emp.arts.some((a) => a.id === 'u-ana')), vk + ': desligada pela Agenda, a Ana some do empresário');
    await ctx.close();
  }
  ok(erros.length === 0, 'sem erros de JavaScript ' + erros.join(' | '));
  await b.close();
})();
