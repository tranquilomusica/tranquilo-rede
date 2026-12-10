// "Nome" na aba Conta (Marina, 10/12/2026): cada pessoa muda o próprio nome, e o portal passa a chamá-la assim.
// Modo demonstração, com uma conta de equipe (Marketing) e uma de artista.
const { chromium } = require('playwright');
const B = process.env.BASE || 'http://localhost:8790/'; const res = []; const ok = (c, m) => { res.push((c ? 'OK    ' : 'FALHA ') + m); if (!c) process.exitCode = 1; };
(async () => {
  const b = await chromium.launch(); const erros = [];
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 } });
  await ctx.route('**/config.js*', (r) => r.fulfill({ contentType: 'application/javascript', body: 'window.TQ_CONFIG = {}; window.TQ_INICIO_MODELO = "2000-01-01";' }));
  await ctx.addInitScript(() => { try { localStorage.setItem('tq-consentimento', 'tudo'); localStorage.setItem('tq-tutorial-publico', '1'); localStorage.setItem('tq-sem-trilha', '1'); } catch {} });
  const p = await ctx.newPage(); p.on('pageerror', (e) => erros.push(e.message));
  const pular = async () => { try { await p.waitForSelector('.tour-caixa', { timeout: 2500 }); await p.click('[data-tour="pular"]'); } catch {} };
  const como = async (id, tipo, nome, extra) => {
    await p.evaluate(([id, tipo, nome, extra]) => { const d = JSON.parse(localStorage.getItem('tq-demo-v1')) || { usuarios: {}, insc: {}, casas: {}, chk: [], reg: [], sessao: null };
      d.usuarios[id] = { senha: 'demo123', perfil: { id, email: id + '@nome.test', nome, tipo, codigo_acesso: null, criado_em: new Date().toISOString(), senha_portal: true, senha_definida: true, tutorial_visto_em: new Date().toISOString(), ...extra } };
      d.sessao = id; localStorage.setItem('tq-demo-v1', JSON.stringify(d)); }, [id, tipo, nome, extra || {}]);
    await p.reload(); await p.waitForTimeout(800); await pular();
    await p.evaluate(() => { const a = TQConta.areaDe?.('conta') || 'conta'; S.sub = S.sub || {}; if (a !== 'conta') S.sub[a] = 'conta'; S.aba = a; render(); }); await p.waitForTimeout(200);
  };
  const trocar = async (novo) => { await p.click('[data-mudar-nome]'); await p.waitForSelector('#meuNome'); await p.fill('#meuNome', novo); await p.click('[data-salvar-nome]'); await p.waitForTimeout(500); };
  try {
    await p.goto(B); await p.waitForSelector('.cidade'); await p.keyboard.press('Escape');
    await como('u-mk', 'equipe', 'Marina', { areas: ['marketing'] });
    ok(/Marina/.test(await p.textContent('#meuNomeLinha')), 'a aba Conta mostra o nome atual');
    ok(!!(await p.$('[data-mudar-nome]')), 'tem o botão "Mudar" ao lado do nome');
    await p.click('[data-mudar-nome]'); await p.waitForSelector('#meuNome');
    ok((await p.inputValue('#meuNome')) === 'Marina', 'o campo já vem com o nome atual');
    await p.click('[data-cancelar-nome]'); await p.waitForTimeout(200);
    ok(!(await p.$('#meuNome')), '"Cancelar" fecha sem mudar nada');
    await p.click('[data-mudar-nome]'); await p.fill('#meuNome', '   '); await p.click('[data-salvar-nome]'); await p.waitForTimeout(200);
    ok(/Escreva o nome/.test(await p.textContent('#nomeErr')), 'nome em branco: pede para escrever');
    await p.click('[data-cancelar-nome]'); await p.waitForTimeout(200);
    await trocar('Zerrinha');
    ok(/Zerrinha/.test(await p.textContent('#meuNomeLinha')) && /Zerrinha/.test(await p.textContent('h1')), 'salvou: título e linha passam a dizer "Zerrinha"');
    ok(await p.evaluate(() => JSON.parse(localStorage.getItem('tq-demo-v1')).usuarios['u-mk'].perfil.nome === 'Zerrinha'), 'ficou gravado na conta');
    ok(await p.evaluate(() => (JSON.parse(localStorage.getItem('tq-demo-v1')).usuarios['u-mk'].perfil.areas || []).includes('marketing')), 'a área de Marketing continua igual');
    await p.reload(); await p.waitForTimeout(800); await pular();
    ok(!/Marina/.test(await p.evaluate(() => document.body.innerText)), 'depois de recarregar, o portal não chama mais de "Marina"');
    ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'sem rolagem lateral no celular');
    await como('u-art', 'artista', 'Bia', { vinculo_nome: 'Bia Teste' });
    await trocar('Bia Souza');
    ok(await p.evaluate(() => JSON.parse(localStorage.getItem('tq-demo-v1')).usuarios['u-art'].perfil.nome === 'Bia Souza'), 'artista também muda o próprio nome');
    ok(await p.evaluate(() => JSON.parse(localStorage.getItem('tq-demo-v1')).usuarios['u-art'].perfil.vinculo_nome === 'Bia Teste'), '…sem mexer no nome do vínculo (o da rede)');
    ok(!erros.length, 'sem erro de JS' + (erros.length ? ': ' + erros[0] : ''));
  } catch (e) { ok(false, 'erro: ' + e.message); }
  console.log(res.join('\n')); await b.close();
})();
