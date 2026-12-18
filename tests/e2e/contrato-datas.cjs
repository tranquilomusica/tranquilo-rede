// Contrato por artista com várias datas (v47, Isa, 18/12/2026), no modo demonstração: a Agenda escolhe "Várias datas",
// marca as datas (o modo demonstração tem 2), confere a lista e envia um contrato só, com as datas no fim do texto.
const { chromium } = require('playwright');
const B = process.env.BASE || 'http://localhost:8790/'; const res = []; const ok = (c, m) => { res.push((c ? 'OK    ' : 'FALHA ') + m); if (!c) process.exitCode = 1; };
const MODELO = `CONTRATO DE APRESENTAÇÃO ARTÍSTICA

Contratada: {{artista}}, CPF [PREENCHER CPF]. Apresentações em {{data}}, em {{cidade}}. Cachê: R$ {{cache}} por data.
E por estarem de acordo, assinam.`;
(async () => {
  const b = await chromium.launch(); const erros = [];
  const ctx = await b.newContext({ viewport: { width: 1280, height: 860 } });
  await ctx.route('**/config.js*', (r) => r.fulfill({ contentType: 'application/javascript', body: 'window.TQ_CONFIG = {}; window.TQ_INICIO_MODELO = "2000-01-01";' }));
  await ctx.addInitScript(() => { try { localStorage.setItem('tq-consentimento', 'tudo'); localStorage.setItem('tq-sem-trilha', '1'); localStorage.setItem('tq-tutorial-publico', '1'); } catch {} });
  const p = await ctx.newPage(); p.on('pageerror', (e) => erros.push(e.message));
  const pular = async () => { try { await p.waitForSelector('.tour-caixa', { timeout: 4000 }); await p.click((await p.$('[data-tour="pular"]')) ? '[data-tour="pular"]' : '[data-tour="avancar"]'); } catch {} };
  try {
    await p.goto(B); await p.waitForSelector('.cidade');
    await p.click('#entrar'); await p.click('[data-entrada="criar"]'); await p.waitForSelector('#enome');
    await p.click('label:has(input[name="tipoNovo"][value="artista"])'); await p.fill('#enome', 'Bia Datas'); await p.fill('#email', 'bia@datas.com'); await p.fill('#esenha', 'segredo123'); await p.press('#esenha', 'Enter');
    await pular(); await p.click('#sair'); await p.waitForTimeout(300);
    await p.click('#entrar'); await p.click('[data-demo="equipe"]'); await pular();
    await p.evaluate((k) => { const a = TQConta.areaDe?.(k) || k; S.sub = S.sub || {}; if (a !== k) S.sub[a] = k; S.aba = a; render(); }, 'documentos'); await p.waitForSelector('#contrAuto');
    await p.click('#contrAuto details:has(#mcNome) summary'); await p.fill('#mcNome', 'Apresenta várias datas'); await p.fill('#mcTexto', MODELO); await p.click('#mcOk');
    await p.waitForSelector('[data-ct-mod-editar]');
    ok(!!(await p.$('#ctEv option[value="__varias"]')), 'opção "Várias datas (um contrato só)" no campo Data');
    const conta = await p.$eval('#ctConta', (s) => [...s.options].find((o) => /Bia Datas/.test(o.textContent))?.value);
    await p.selectOption('#ctConta', conta); await p.selectOption('#ctMod', { label: 'Apresenta várias datas' }); await p.selectOption('#ctEv', '__varias'); await p.waitForTimeout(300);
    ok(!!(await p.$('#ctVarias')) && (await p.$$('[data-ct-ev-varias]')).length >= 2, 'aparece a lista de datas para marcar');
    ok(await p.inputValue('#ctMod') !== '', 'o modelo escolhido continua escolhido');
    const cx = await p.$$('[data-ct-ev-varias]'); for (const c of cx) if (await c.isChecked()) await c.uncheck();
    await cx[0].check(); await p.click('#ctPrep'); await p.waitForTimeout(200);
    ok(/pelo menos 2 datas/.test(await p.textContent('#ctErr')), 'com uma data só: pede pelo menos 2');
    await cx[1].check(); await p.click('#ctPrep'); await p.waitForSelector('#ctTit');
    ok(/Um contrato para 2 datas/.test(await p.textContent('#contrAuto')) && /2 datas/.test(await p.inputValue('#ctTit')), 'confere: um contrato para 2 datas, com a lista');
    ok((await p.inputValue('[data-ct-campo="data"]')).split(',').length === 2, 'o campo {{data}} vem com as 2 datas');
    await p.fill('[data-ct-campo="cache"]', '2.000,00');
    await p.click('#ctEnviar'); await p.waitForTimeout(800);
    const c = await p.evaluate(() => { const d = JSON.parse(localStorage.getItem('tq-demo-v1')); return d.contr.find((x) => /2 datas/.test(x.titulo)); });
    ok(c && c.eventos?.length === 2 && c.evento_id === c.eventos[0], 'contrato salvo com as 2 datas');
    ok(c && /DATAS COBERTAS POR ESTE CONTRATO(\n- .+){2}/.test(c.texto), 'as datas vão listadas no fim do contrato');
    ok(!erros.length, 'sem erro de JS' + (erros.length ? ': ' + erros[0] : ''));
  } catch (e) { ok(false, 'erro: ' + e.message); }
  console.log(res.join('\n')); await b.close();
})();
