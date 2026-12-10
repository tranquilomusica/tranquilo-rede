// "Seja artista de abertura" (pedido da Marina e do Bruno, 10/12/2026): o artista se inscreve pelo celular, escolhe as
// próximas datas da agenda, a origem da campanha vai junto e a inscrição entra na fila da Agenda (Isa). O Bruno (Marketing)
// acompanha só para leitura; Operações (Gui) não vê. Modo demonstração.
const { chromium, devices } = require('playwright');
const B = process.env.BASE || 'http://localhost:8790/'; const res = []; const ok = (c, m) => { res.push((c ? 'OK    ' : 'FALHA ') + m); if (!c) process.exitCode = 1; };
(async () => {
  const b = await chromium.launch(); const erros = [];
  const antes = new Date(Date.now() - 864e5).toISOString();
  const U = (id, tipo, nome, extra = {}) => [id, { senha: 'segredo123', perfil: { id, email: id + '@teste.invalid', nome, tipo, codigo_acesso: null, vinculo_nome: null, criado_em: antes, tutorial_visto_em: antes, senha_definida: true, ...(extra.areas ? { areas: extra.areas } : {}) } }];
  const db = { sessao: null, insc: {}, reg: [], conv: {}, avisos: [], modContr: [], arqs: [], eqc: [], chk: [], contr: [], datasP: [], casas: {},
    usuarios: Object.fromEntries([U('gui', 'equipe', 'Gui Teste', { areas: ['operacoes'] }), U('isa', 'equipe', 'Isa Teste', { areas: ['agenda'] }), U('bruno', 'equipe', 'Bruno Teste', { areas: ['marketing'] }), U('adm', 'adm', 'Adm Teste')]) };
  const cel = await b.newContext({ ...devices['iPhone 13'] });
  await cel.route('**/config.js*', (r) => r.fulfill({ contentType: 'application/javascript', body: 'window.TQ_CONFIG = {};' }));
  await cel.addInitScript((d) => { try { if (!localStorage.getItem('tq-demo-v1')) localStorage.setItem('tq-demo-v1', d); } catch {} }, JSON.stringify(db));
  const p = await cel.newPage(); p.on('pageerror', (e) => erros.push(e.message));
  try {
    await p.goto(B + 'seja-artista.html?utm_source=instagram&utm_medium=stories&utm_campaign=aberturas'); await p.waitForSelector('#f');
    ok(/Abra um show do Tranquilo/.test(await p.textContent('h1')), 'página pública abre sem login');
    ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'no celular, nada passa da largura da tela');
    ok(/Etapa 1 de 4/.test(await p.textContent('#progresso')), 'formulário em 4 etapas');
    const seguir = async () => { await p.click('#avancar'); await p.waitForTimeout(250); };
    await seguir();
    ok(/Falta: Nome artístico/.test(await p.textContent('#erro')) && /Etapa 1 de 4/.test(await p.textContent('#progresso')), 'sem preencher, não avança e diz o que falta');
    await p.fill('[name="nome_artistico"]', 'Luna Teste'); await p.fill('[name="cidade_uf"]', 'Campinas/SP'); await p.fill('[name="generos"]', 'MPB, indie'); await p.check('input[name="formacao"][value="duo"]');
    await seguir();
    await p.check('input[name="abertura"][value="varias"]'); await p.check('input[name="publico"][value="150-500"]'); await seguir();
    ok(/link para ouvir/.test(await p.textContent('#erro')), 'sem nenhum link para ouvir, não avança');
    await p.fill('[name="video"]', 'https://youtu.be/teste'); await p.fill('[name="instagram"]', '@lunateste');
    ok(!(await p.$('.q.falta input[name="video"]')), 'o aviso do link some quando a pessoa preenche');
    await seguir();
    const nDatas = await p.$$eval('input[name="datas"]', (xs) => xs.length);
    ok(nDatas > 0, `mostra as próximas datas da agenda (${nDatas})`);
    await p.check('input[name="cidades"][value="Campinas"]'); await p.check('input[name="cidades"][value="São Paulo"]');
    if (nDatas) await p.check('input[name="datas"] >> nth=0');
    await p.check('input[name="dias"][value="qui"]');
    ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'cidades, datas e dias cabem no celular');
    await seguir();
    await p.check('input[name="quem"][value="artista"]'); await p.fill('[name="nome"]', 'Luna Souza'); await p.fill('[name="whatsapp"]', '19 98888-7777'); await p.fill('[name="email"]', 'Luna@Teste.com');
    await p.reload(); await p.waitForSelector('#f'); await p.waitForTimeout(500);
    ok(!(await p.$eval('#retomou', (x) => x.hidden)) && /Etapa 4 de 4/.test(await p.textContent('#progresso')) && (await p.inputValue('[name="nome_artistico"]')) === 'Luna Teste' && (!nDatas || await p.isChecked('input[name="datas"] >> nth=0')), 'recarregou: continua de onde parou, com a data marcada');
    await p.click('#enviar'); await p.waitForTimeout(200);
    ok(/privacidade/.test(await p.textContent('#erro')), 'sem aceitar a privacidade, não envia: ' + await p.textContent('#erro'));
    await p.check('input[name="privacidade"]'); await p.click('#enviar'); await p.waitForSelector('#fim:not(.oculto)', { timeout: 5000 });
    ok(/Recebemos/.test(await p.textContent('#fim')) && !(await p.evaluate(() => localStorage.getItem('tq-candart-rascunho'))), 'enviado: agradece e apaga o rascunho');
    const salvo = await p.evaluate(() => JSON.parse(localStorage.getItem('tq-demo-v1')).candArt[0]);
    ok(salvo.faixa === 'A' && salvo.origem.utm_medium === 'stories' && salvo.dados.cidades.length === 2, `nota e origem gravadas (${salvo.score} ${salvo.faixa}, ${salvo.origem.utm_source}/${salvo.origem.utm_medium})`);

    const dados = await p.evaluate(() => localStorage.getItem('tq-demo-v1'));
    const ctx = await b.newContext({ viewport: { width: 1280, height: 900 } });
    await ctx.route('**/config.js*', (r) => r.fulfill({ contentType: 'application/javascript', body: 'window.TQ_CONFIG = {};' }));
    await ctx.addInitScript((d) => { try { localStorage.setItem('tq-consentimento', 'tudo'); localStorage.setItem('tq-sem-trilha', '1'); localStorage.setItem('tq-tutorial-publico', '1'); if (!localStorage.getItem('tq-demo-v1')) localStorage.setItem('tq-demo-v1', d); } catch {} }, dados);
    const q = await ctx.newPage(); q.on('pageerror', (e) => erros.push(e.message)); q.on('dialog', (d) => d.accept());
    const entrar = async (uid) => { await q.goto(B); await q.waitForSelector('.cidade'); await q.click('#entrar'); await q.waitForSelector('#esenha'); await q.waitForTimeout(300); await q.fill('#email', uid + '@teste.invalid'); await q.fill('#esenha', 'segredo123'); await q.click('#eok'); await q.waitForTimeout(800); try { await q.click('[data-tour="pular"]', { timeout: 1500 }); } catch {} };
    const sair = async () => { await q.click('#sair'); await q.waitForTimeout(300); };
    const ir = (k) => q.evaluate((k) => { const a = TQConta.areaDe(k); if (a) { S.sub = S.sub || {}; S.sub[a] = k; S.aba = a; } else S.aba = k; render(); }, k);
    const subs = () => q.evaluate(() => [...document.querySelectorAll('[data-sub]')].map((x) => x.dataset.sub).join(' '));
    await entrar('isa'); await ir('candidatos_art'); await q.waitForSelector('details[data-dobra^="candart:"]', { timeout: 6000 });
    ok(await q.evaluate(() => TQConta.areaDe('candidatos_art')) === 'g_artistas' && /Fila · 1/.test(await q.textContent('#app')) && /Ouvir primeiro/.test(await q.textContent('details[data-dobra^="candart:"] summary')), 'Isa: o inscrito está em Artistas, como "Ouvir primeiro"');
    await q.click('details[data-dobra^="candart:"] summary'); await q.waitForTimeout(200);
    ok(!!(await q.$('details[data-dobra^="candart:"] a[href="https://youtu.be/teste"]')) && !!(await q.$('details[data-dobra^="candart:"] a[href="https://instagram.com/lunateste"]')), 'Isa: links para ouvir clicáveis');
    ok(/Aqui é a Isa/.test(decodeURIComponent(await q.$eval('details[data-dobra^="candart:"] a[href*="wa.me/5519988887777"]', (a) => a.href))), 'Isa: WhatsApp pronto');
    await q.click('[data-candart-convidar]'); await q.waitForSelector('#ppForm', { timeout: 5000 });
    const pp = await q.evaluate(() => ({ email: document.getElementById('ppEmail')?.value, nome: document.getElementById('ppNome')?.value, cid: document.querySelector('[data-pp-campo="cidade_base"]')?.value, uf: document.querySelector('[data-pp-campo="estado"]')?.value, yt: document.querySelector('[data-pp-campo="youtube"]')?.value, qui: document.querySelector('[data-pp-dia="0|4"]')?.checked }));
    ok(pp.nome === 'Luna Teste' && pp.email === 'luna@teste.com' && pp.cid === 'Campinas' && pp.uf === 'SP' && pp.yt === 'https://youtu.be/teste' && pp.qui === true, `Isa: convite com a ficha já preenchida (${JSON.stringify(pp)})`);
    await q.evaluate(() => document.getElementById('dlg')?.close());
    await q.selectOption('[data-candart-status]', 'chamar'); await q.waitForTimeout(700);
    ok(/Chamar/.test(await q.textContent('details[data-dobra^="candart:"] summary')), 'Isa: muda o status para "Chamar"');
    await sair();
    await entrar('gui'); await ir('hoje'); await q.waitForTimeout(600);
    ok(!/candidatos_art/.test(await subs()), 'Gui (Operações) não vê os inscritos de abertura');
    await sair();
    await entrar('bruno'); await ir('candidatos_art'); await q.waitForSelector('details[data-dobra^="candart:"]', { timeout: 6000 });
    ok(await q.evaluate(() => TQConta.areaDe('candidatos_art')) === 'g_campanhas' && !(await q.$('[data-candart-status]')) && !(await q.$('[data-candart-convidar]')), 'Bruno: vê em Campanhas, só leitura');
    ok(/utm_medium=stories/.test(await q.innerHTML('details[data-dobra="candart-links"]')) && /instagram \(stories\) \(1\)/.test(await q.textContent('#app')), 'Bruno: links por canal e de qual canal veio cada inscrição');
    await sair();
  } catch (e) { ok(false, 'quebrou: ' + e.message.split('\n')[0]); }
  ok(!erros.length, 'sem erro JS ' + erros.join(' | '));
  console.log(res.join('\n')); await b.close();
})();
