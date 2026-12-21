// v48 (Thales e Isa, 18/12/2026): a Isa envia a conversa exportada do WhatsApp; acordo fora do padrão aparece em vermelho e só
// fecha (Agenda, depois de concordar) depois de registrar com quem do time foi alinhado. Modo demonstração, no celular.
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
      d.usuarios[id] = { senha: 'demo123', perfil: { id, email: id + '@reun.test', nome, tipo, codigo_acesso: null, criado_em: new Date().toISOString(), senha_portal: true, senha_definida: true, tutorial_visto_em: new Date().toISOString(), ...extra } };
      d.sessao = id; localStorage.setItem('tq-demo-v1', JSON.stringify(d)); }, [id, tipo, nome, extra || {}]);
    await p.reload(); await p.waitForTimeout(800); await pular();
    await p.evaluate((k) => { const a = TQConta.areaDe?.(k); if (a) { S.sub = S.sub || {}; S.sub[a] = k; S.aba = a; } else S.aba = k; S.reun = undefined; S.reunAberta = null; render(); }, aba);
    await p.waitForTimeout(400);
  };
  const tudo = () => p.evaluate(() => document.body.innerText);
  try {
    await p.goto(B); await p.waitForSelector('.cidade'); await p.keyboard.press('Escape');
    await como('u-isa', 'equipe', 'Isa', { areas: ['agenda'] }, 'reunioes_com');
    await p.fill('#rcArt', 'Flávia');
    const zap = '[18/12/2026, 15:29:10] Isa: oi! te mandei o modelo econômico\n[18/12/2026, 15:30:00] +55 11 91234-5678: li sim, quero seguir! mas preciso de cachê fixo de 3 mil e hotel pra banda\n18/12/2026 15:31 - Isa: <Mídia oculta>\n18/12/2026 15:32 - Isa: vou ver com o time e te falo até sexta';
    await p.setInputFiles('#rcArq', { name: 'Conversa do WhatsApp com Flávia.txt', mimeType: 'text/plain', buffer: Buffer.from(zap) }); await p.waitForTimeout(400);
    const tr = await p.inputValue('#rcTr');
    ok(/mensagens lidas/.test(await p.textContent('#rcErr')) && (await p.inputValue('#rcFonte')) === 'whatsapp', 'arquivo do WhatsApp lido e marcado como conversa');
    ok(!/91234|15:29|Mídia oculta/.test(tr) && /cachê fixo/.test(tr), 'hora, telefone e mídia saem antes de enviar');
    await p.click('[data-reun-criar]'); await p.waitForTimeout(700);
    const lista = await p.textContent('#reunLista');
    ok(/WhatsApp/i.test(lista) && /fora do padrão/i.test(lista), 'na lista: selo WhatsApp e fora do padrão');
    await p.click('[data-reun-abrir]'); await p.waitForTimeout(400);
    const t = await tudo();
    ok(!!(await p.$('[data-reun-padrao]')) && /Cachê fixo ou garantia mínima/.test(t) && /Logística ou custo fora do combinado/.test(t), 'alerta vermelho com cada ponto fora do padrão');
    await p.selectOption('#rcEtapa', 'agenda'); await p.click('[data-reun-salvar="aprovada"]'); await p.waitForTimeout(300);
    ok(/fora do padrão/i.test(await p.textContent('[data-reun] .err')), 'Ganho comercial sem alinhamento não aprova');
    await p.fill('#rcAlinhado', 'Thales, 18/12: liberou o hotel, cachê segue na divisão'); await p.click('[data-reun-salvar="aprovada"]'); await p.waitForTimeout(600);
    ok(/Aprovada/.test(await tudo()), 'com o alinhamento registrado, aprova');
    ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'sem rolagem lateral no celular');
  } catch (e) { ok(false, 'erro: ' + e.message); }
  ok(!erros.length, 'sem erro JS ' + erros.join(' | '));
  console.log(res.join('\n')); await b.close();
})();
