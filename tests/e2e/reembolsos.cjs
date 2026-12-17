// Reembolsos da turnê (Isa, 17/12/2026): o artista lança com o comprovante; Agenda acompanha; Operações aprova, recusa e paga.
// Modo demonstração, no celular.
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
      d.usuarios[id] = { senha: 'demo123', perfil: { id, email: id + '@reemb.test', nome, tipo, codigo_acesso: null, criado_em: new Date().toISOString(), senha_portal: true, senha_definida: true, tutorial_visto_em: new Date().toISOString(), ...extra } };
      d.sessao = id; localStorage.setItem('tq-demo-v1', JSON.stringify(d)); }, [id, tipo, nome, extra || {}]);
    await p.reload(); await p.waitForTimeout(800); await pular();
    await p.evaluate((k) => { const a = TQConta.areaDe?.(k); if (a) { S.sub = S.sub || {}; S.sub[a] = k; S.aba = a; } else S.aba = k; S.reemb = undefined; render(); }, aba);
    await p.waitForTimeout(400);
  };
  const tudo = () => p.evaluate(() => document.body.innerText);
  try {
    await p.goto(B); await p.waitForSelector('.cidade'); await p.keyboard.press('Escape');
    // 1. Artista
    await como('u-art', 'artista', 'Bia', { vinculo_nome: 'Bia Teste' }, 'reembolsos');
    ok(!!(await p.$('[data-reemb-enviar]')), 'artista tem a tela de Reembolsos com o formulário');
    await p.click('[data-reemb-enviar]'); await p.waitForTimeout(200);
    ok(/Preencha .*tipo.*valor.*comprovante/.test(await p.textContent('#rbErr')), 'sem tipo, valor e comprovante: diz o que falta e não envia');
    await p.selectOption('#rbTipo', 'transporte'); await p.fill('#rbValor', '42,50'); await p.fill('#rbEvento', 'Recife, 10/12'); await p.fill('#rbDesc', 'Uber do hotel até a casa');
    await p.setInputFiles('#rbArq', { name: 'uber.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('x') });
    await p.click('[data-reemb-enviar]'); await p.waitForTimeout(600);
    const lista = await p.textContent('.list');
    ok(/R\$\s?42,50/.test(lista) && /Aguardando a Operações/.test(lista) && /Recife, 10\/12/.test(lista), 'enviou: aparece na lista como "Aguardando a Operações"');
    await p.selectOption('#rbTipo', 'alimentacao'); await p.fill('#rbValor', '80'); await p.setInputFiles('#rbArq', { name: 'nota.pdf', mimeType: 'application/pdf', buffer: Buffer.from('x') });
    await p.click('[data-reemb-enviar]'); await p.waitForTimeout(600);
    ok((await p.$$('[data-reemb]')).length === 2, 'segundo reembolso enviado');
    ok(!!(await p.$('[data-reemb-apagar]')) && !(await p.$('[data-reemb-decidir]')), 'artista pode apagar o que não foi decidido, mas não aprova');
    ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'sem rolagem lateral no celular (artista)');
    // 2. Agenda (Isa): vê, não decide
    await como('u-isa', 'equipe', 'Isa', { areas: ['agenda'] }, 'reembolsos_eq');
    ok((await p.$$('[data-reemb]')).length === 2 && /Bia Teste/.test(await p.textContent('.list')), 'Agenda vê os reembolsos com o nome do artista');
    ok(!(await p.$('[data-reemb-decidir]')) && /Quem aprova e paga é a Operações/.test(await tudo()), 'Agenda acompanha, mas quem decide é a Operações');
    // 3. Marketing não tem a aba
    await como('u-mk', 'equipe', 'Bruno', { areas: ['marketing'] }, 'conta');
    ok(!(await p.$('[data-sub*="reembolsos_eq"]')) && !(await p.evaluate(() => TQConta.areaDe?.('reembolsos_eq') && false)), 'Marketing não tem a aba de reembolsos');
    // 4. Operações (Gui): recusa sem motivo, recusa com motivo, aprova, paga
    await como('u-gui', 'equipe', 'Gui', { areas: ['operacoes'] }, 'reembolsos_eq');
    ok(/R\$\s?122,50/.test(await tudo()), 'resumo soma o que está aguardando (R$ 122,50)');
    let cards = await p.$$('[data-reemb]');
    await (await cards[0].$('[data-reemb-recusar]')).click(); await (await cards[0].$('[data-reemb-decidir="recusado"]')).click(); await p.waitForTimeout(200);
    ok(/Escreva o motivo/.test(await (await cards[0].$('.err')).textContent()), 'recusa sem motivo é barrada');
    await (await cards[0].$('[data-reemb-motivo-txt]')).fill('Nota ilegível, mande de novo'); await (await cards[0].$('[data-reemb-decidir="recusado"]')).click(); await p.waitForTimeout(500);
    await p.click('[data-reemb-decidir="aprovado"]'); await p.waitForTimeout(500);
    await p.selectOption('#reembF', 'todos'); await p.waitForTimeout(200);
    let txt = await p.textContent('.list');
    ok(/Recusado/.test(txt) && /Nota ilegível/.test(txt) && /Aprovado · a pagar/.test(txt), 'Operações recusa com motivo e aprova');
    await p.click('[data-reemb-decidir="pago"]'); await p.waitForTimeout(500);
    ok(/Pago/.test(await p.textContent('.list')) && !(await p.$('[data-reemb-decidir]')), 'Operações marca como pago');
    ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'sem rolagem lateral no celular (equipe)');
    // 5. Artista vê o resultado
    await como('u-art', 'artista', 'Bia', { vinculo_nome: 'Bia Teste' }, 'reembolsos');
    txt = await p.textContent('.list');
    ok(/Pago/.test(txt) && /Motivo: Nota ilegível/.test(txt) && !(await p.$('[data-reemb-apagar]')), 'artista vê pago e recusado (com motivo); decidido não se apaga');
    ok(!erros.length, 'sem erro de JS' + (erros.length ? ': ' + erros[0] : ''));
  } catch (e) { ok(false, 'erro: ' + e.message); }
  console.log(res.join('\n')); await b.close();
})();
