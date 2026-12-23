'use strict';
// Contas que carregam fora da tela (1.7.2), com o AccountManager e o preload de verdade e páginas falsas (sem rede, sem
// conta, ~25 s; janela escondida, menos uns 4 s no passo 3, em que ela aparece sem roubar o foco):
//   electron scripts/offscreen-test.js            (OFFSCREEN_ROOT=<pasta com src/> testa outra versão)
// O Telegram falso só mostra as conversas depois de dois requestAnimationFrame, como o Web K; o WhatsApp falso é isolado
// (COOP/COEP) e tem um worker parado num Atomics.wait, como o de verdade depois de entrar. Conferências:
//   1 a conta do Telegram que nunca apareceu na tela chega às conversas, na abertura e depois de cada recarga (também
//     já escondida de verdade), sem a view ser mostrada; a da tela segue desenhando, com a janela escondida e à mostra
//   2 depois de assentar ela volta a ser escondida de verdade (sem quadros) e nenhuma conta é dada como presa
//   3 a memória de cada conta sai em até 3 s com o worker parado, e o privado vem do sistema
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { app, BrowserWindow, ipcMain, session } = require('electron');

const root = process.env.OFFSCREEN_ROOT ? path.resolve(process.env.OFFSCREEN_ROOT) : path.join(__dirname, '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'palette-offscreen-'));
app.setPath('userData', dir);
app.commandLine.appendSwitch('disable-background-timer-throttling'); // a chave do main.js
app.commandLine.appendSwitch('use-mock-keychain'); // nunca o Keychain do usuário

const TELEGRAM = `<!doctype html><meta charset="utf-8"><title>Telegram Web</title><body class="has-auth-pages"><div id="page-chats" style="display:none">conversas</div><script>
window.seen = []; document.addEventListener('visibilitychange', () => seen.push(document.visibilityState));
requestAnimationFrame(() => requestAnimationFrame(() => { document.getElementById('page-chats').style.display = ''; document.body.classList.remove('has-auth-pages'); }));
</script></body>`;
const WHATSAPP = `<!doctype html><meta charset="utf-8"><title>WhatsApp</title><body><div id="pane-side">conversas</div><script>
const w = new Worker('/w.js'); w.onmessage = () => { window.blocked = true; };
</script></body>`;
const WORKER = `const m = new WebAssembly.Memory({ initial: 1, maximum: 2, shared: true }); postMessage(1); Atomics.wait(new Int32Array(m.buffer), 0, 0);`;
const page = (request) => {
  const url = new URL(request.url);
  const headers = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' };
  if (url.host === 'web.telegram.org') return new Response(TELEGRAM, { headers: { 'Content-Type': 'text/html' } });
  if (url.pathname === '/w.js') return new Response(WORKER, { headers: { ...headers, 'Content-Type': 'text/javascript' } });
  if (url.host === 'web.whatsapp.com') return new Response(WHATSAPP, { headers: { ...headers, 'Content-Type': 'text/html' } });
  return new Response('', { status: 404 });
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
let passed = 0;
const check = (name, ok, detail) => {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok || detail === undefined ? '' : ` — ${JSON.stringify(detail).slice(0, 500)}`}`);
};
const within = async (ms, fn) => {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (fn()) return true;
    await sleep(100);
  }
  return !!fn();
};
const frames = (wc) => wc.executeJavaScript(`new Promise((r) => { let n = 0; const f = () => { n++; requestAnimationFrame(f); }; requestAnimationFrame(f); setTimeout(() => r(n), 1000); })`, true).catch((e) => e.message);

app.whenReady().then(async () => {
  try {
    if (app.dock) app.dock.hide();
    const { AccountManager } = require(path.join(root, 'src', 'main', 'accounts.js'));
    const accounts = [
      { id: 'a-tela', service: 'telegram', name: 'Tela', color: '#00C9B1' },
      { id: 'b-fora', service: 'telegram', name: 'Fora', color: '#00C9B1' },
      { id: 'c-wa', service: 'whatsapp', name: 'Zap', color: '#00C9B1' },
    ];
    for (const a of accounts) session.fromPartition(`persist:${a.service === 'telegram' ? 'tg' : 'wa'}-${a.id}`).protocol.handle('https', page);
    const data = { accounts, activeId: 'a-tela', settings: {} };
    const store = { get: (k) => data[k], set: (k, v) => { data[k] = v; } };
    const win = new BrowserWindow({ show: false, width: 900, height: 640, title: 'Teste do Palette' });
    const diag = [];
    const stuck = [];
    const shownIds = [];
    const on = (channel, fn) => ipcMain.on(channel, (event, ...args) => { const id = manager && manager.viewIdOf(event.sender); if (id) fn(id, ...args); });
    let manager = null;
    on('wa:boot', (id, state, sig) => manager.setBootState(id, String(state), String(sig)));
    on('wa:login-state', (id, state) => manager.setLoginState(id, state === true ? true : state === false ? false : null));
    ipcMain.on('wa:mem', (event, token, d) => manager.memoryReply(event.sender, token, d));
    manager = new AccountManager({ win, store, isDev: true, hideAfterMs: 4000 });
    manager.on('diag', (l) => diag.push(l));
    manager.on('stuck', (a) => stuck.push(a.id));
    const fora = manager.entries.get('b-fora');
    const tela = manager.entries.get('a-tela');
    for (const [id, entry] of manager.entries) {
      const real = entry.view.setVisible.bind(entry.view);
      entry.view.setVisible = (v) => { if (v) shownIds.push(id); real(v); };
    }
    const seen = () => fora.view.webContents.executeJavaScript('window.seen', true).catch(() => null);

    // 1. abertura: a fora da tela carrega 1,2 s depois; o preload confere aos 2,5 s e a cada 5 s
    check('1.1 com a janela escondida, a conta da tela chega às conversas', await within(9000, () => tela.loggedIn === true), tela.bootState);
    check('1.2 a que nunca apareceu também', await within(6000, () => fora.loggedIn === true && fora.bootState === 'pronto'), { estado: fora.bootState, logada: fora.loggedIn, quadros: await frames(fora.view.webContents) });
    check('1.3 sem a view ser mostrada', fora.view.getVisible() === false && !shownIds.includes('b-fora'), shownIds);
    check('1.4 a página só ouviu o aviso de segundo plano do Palette (um "hidden"), nada do acordar', JSON.stringify(await seen()) === '["hidden"]', await seen());

    // 2. escondida de verdade depois de assentar; recarregada já escondida, volta a montar
    check('2.1 depois de assentar, escondida de verdade', await within(7000, () => fora.trueHidden === true), diag.slice(-4));
    check('2.2 escondida não desenha', (await frames(fora.view.webContents)) === 0);
    fora.loggedIn = null;
    fora.view.webContents.reload();
    check('2.3 recarregada fora da tela, chega às conversas de novo', await within(9000, () => fora.loggedIn === true && fora.bootState === 'pronto'), { estado: fora.bootState, diag: diag.slice(-4) });
    check('2.4 e volta a ser escondida', await within(7000, () => fora.trueHidden === true), diag.slice(-4));
    manager.checkStuck({ awake: true, online: true, quickMs: 1, slowMs: 1 });
    check('2.5 nenhuma conta dada como presa', !diag.some((l) => l.includes('conta presa')) && !stuck.length, diag.filter((l) => l.includes('presa')));

    // 3. janela à mostra: a conta da tela desenha antes e depois de recarregar, sem passar por escondida
    win.showInactive();
    await sleep(500);
    const before = await frames(tela.view.webContents);
    tela.view.webContents.reload();
    await sleep(1500);
    const after = await frames(tela.view.webContents);
    const changes = await tela.view.webContents.executeJavaScript('window.seen', true);
    check('3.1 a conta da tela segue desenhando depois de recarregar', before > 10 && after > 10 && changes.length === 0, { before, after, changes });
    win.hide();

    // 4. memória com um worker da página parado
    const zap = manager.entries.get('c-wa');
    check('4.0 o worker do WhatsApp falso está parado', (await zap.view.webContents.executeJavaScript('window.blocked === true && crossOriginIsolated', true)) === true);
    const t0 = Date.now();
    const shot = await manager.memorySnapshot({});
    const took = Date.now() - t0;
    check('4.1 todas as contas respondem em até 3 s', took < 3000 && shot.every((a) => a.mem && a.mem.heapUsed > 0 && a.mem.blink > 0), { took, mem: shot.map((a) => !!a.mem) });
    const { privateMemory } = require(path.join(root, 'src', 'main', 'procmem.js'));
    const t1 = Date.now();
    const kb = await privateMemory(shot.map((a) => a.pid), { metrics: app.getAppMetrics() });
    check('4.2 o sistema diz o privado de cada uma (5 MB a 2 GB)', shot.every((a) => kb.get(a.pid) > 5 * 1024 && kb.get(a.pid) < 2 * 1024 * 1024) && Date.now() - t1 < 5000, { kb: [...kb.values()], ms: Date.now() - t1 });
    const own = (await process.getProcessMemoryInfo()).private;
    const sys = (await privateMemory([process.pid], { metrics: app.getAppMetrics() })).get(process.pid);
    check('4.3 o mesmo número que o Chromium dá para o main (±25%)', Math.abs(own - sys) < own * 0.25, { chromium: own, sistema: sys });
  } catch (e) {
    check('sem erro', false, String((e && e.stack) || e));
  }
  console.log(`offscreen-test: ${passed} PASS, ${failed} FAIL`);
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {}
  app.exit(failed ? 1 : 0);
});
