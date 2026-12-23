'use strict';
// Timers de uma conta escondida de verdade (1.7) depois de 5 min — a fase em que o Chromium só acorda os timers
// encadeados da página escondida 1 vez por minuto ("intensive wake-up throttling"). O smoke (trueHideTimers) mede
// 90 s; este teste mede a partir de 5,5 min. Roda numa janela escondida, sem rede (página local), ~7 min:
//   electron scripts/hide-timers-test.js
// Sobe dois Electron ao mesmo tempo, cada um com uma view escondida com setBackgroundThrottling(true), como o
// AccountManager faz: um com --disable-background-timer-throttling (a chave do main.js) — tem de manter o
// setInterval de 1 s (o poll da ligação) abaixo de 1,5 s e o setTimeout encadeado de 200 ms abaixo de 1 s —, e um
// sem a chave, só para mostrar que o teste enxerga o problema (lá os timers vão a ~60 s). Se um dia o sem chave
// também ficar rápido, o Chromium mudou: o teste avisa, mas não falha.
// HIDE_TIMERS_RESET_MS (330000) e HIDE_TIMERS_MEASURE_MS (60000) mudam os tempos.

const path = require('path');
const fs = require('fs');
const os = require('os');

const CHILD = process.env.HIDE_TIMERS_CHILD; // 'sw' | 'nosw'
const RESET_MS = Number(process.env.HIDE_TIMERS_RESET_MS) || 330000;
const MEASURE_MS = Number(process.env.HIDE_TIMERS_MEASURE_MS) || 60000;

const PAGE = `<!doctype html><meta charset="utf-8"><title>timers</title><body>timers</body><script>
window.T = { chain: { max: 0, n: 0, last: 0 }, every: { max: 0, n: 0, last: 0 } };
const note = (s) => { const now = performance.now(); if (s.last) { const gap = now - s.last; if (gap > s.max) s.max = gap; s.n++; } s.last = now; };
const tick = () => { note(T.chain); setTimeout(tick, 200); };
setTimeout(tick, 200);
setInterval(() => note(T.every), 1000);
window.reset = () => { for (const s of [T.chain, T.every]) { s.max = 0; s.n = 0; s.last = 0; } return true; };
</script>`;

if (CHILD) {
  const { app, BrowserWindow, WebContentsView } = require('electron');
  if (CHILD === 'sw') app.commandLine.appendSwitch('disable-background-timer-throttling');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `palette-hide-timers-${CHILD}-`));
  app.setPath('userData', dir);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  app.whenReady().then(async () => {
    let out;
    try {
      if (app.dock) app.dock.hide();
      const win = new BrowserWindow({ show: false, width: 800, height: 600, webPreferences: { backgroundThrottling: false } });
      await win.loadURL('data:text/html,<p>x</p>');
      const view = new WebContentsView({ webPreferences: { backgroundThrottling: false, sandbox: true, contextIsolation: true } });
      win.contentView.addChildView(view);
      view.setBounds({ x: 0, y: 0, width: 800, height: 600 });
      const file = path.join(dir, 'page.html');
      fs.writeFileSync(file, PAGE);
      await view.webContents.loadFile(file);
      view.setVisible(true);
      await sleep(1500);
      view.setVisible(false);
      view.webContents.setBackgroundThrottling(true); // o que o AccountManager.trueHide faz
      await sleep(RESET_MS);
      await view.webContents.executeJavaScript('reset()');
      await sleep(MEASURE_MS);
      const t = await view.webContents.executeJavaScript('({ chain: { max: Math.round(T.chain.max), n: T.chain.n }, every: { max: Math.round(T.every.max), n: T.every.n }, vis: document.visibilityState })');
      out = { mode: CHILD, throttling: view.webContents.getBackgroundThrottling(), ...t };
    } catch (e) {
      out = { mode: CHILD, erro: e.message };
    }
    process.stdout.write(`RESULT ${JSON.stringify(out)}\n`);
    fs.rmSync(dir, { recursive: true, force: true });
    app.exit(0);
  });
} else {
  const { spawn } = require('child_process');
  const electron = process.versions.electron ? process.execPath : require('electron');
  const run = (mode) =>
    new Promise((resolve) => {
      const env = { ...process.env, HIDE_TIMERS_CHILD: mode };
      delete env.ELECTRON_RUN_AS_NODE;
      const child = spawn(electron, [__filename], { env, stdio: ['ignore', 'pipe', 'ignore'] });
      let text = '';
      child.stdout.on('data', (d) => (text += d));
      const limit = setTimeout(() => child.kill(), RESET_MS + MEASURE_MS + 60000);
      child.on('exit', () => {
        clearTimeout(limit);
        const line = text.split('\n').find((l) => l.startsWith('RESULT '));
        try {
          resolve(line ? JSON.parse(line.slice(7)) : { mode, erro: 'sem resultado' });
        } catch {
          resolve({ mode, erro: 'resultado ilegível' });
        }
      });
    });
  const main = async () => {
    console.log(`hide-timers-test: escondida ${Math.round(RESET_MS / 1000)} s, depois mede ${Math.round(MEASURE_MS / 1000)} s (dois Electron ao mesmo tempo)`);
    const [sw, nosw] = await Promise.all([run('sw'), run('nosw')]);
    let pass = 0;
    let fail = 0;
    const check = (name, ok, detail) => {
      if (ok) pass++;
      else fail++;
      console.log(`${ok ? 'PASS' : 'FALHOU'} ${name} ${detail}`);
    };
    const expectedEvery = Math.floor(MEASURE_MS / 1000) - 2;
    check('1 com a chave: escondida de verdade', sw.throttling === true && sw.vis === 'hidden', JSON.stringify({ throttling: sw.throttling, vis: sw.vis, erro: sw.erro }));
    check('2 com a chave: setInterval de 1 s < 1,5 s', !!sw.every && sw.every.max > 0 && sw.every.max < 1500 && sw.every.n >= expectedEvery, JSON.stringify(sw.every || null));
    check('3 com a chave: setTimeout encadeado de 200 ms < 1 s', !!sw.chain && sw.chain.max > 0 && sw.chain.max < 1000, JSON.stringify(sw.chain || null));
    // sem a chave: intervalos de ~60 s, ou nenhum dentro da janela medida (n = 0)
    const slowed = !!nosw.every && (nosw.every.max > 5000 || nosw.every.n < expectedEvery / 2);
    console.log(`${slowed ? 'ok' : 'AVISO'} sem a chave o Chromium ${slowed ? 'segura' : 'não segurou'} os timers: ${JSON.stringify({ every: nosw.every, chain: nosw.chain, erro: nosw.erro })}`);
    console.log(`hide-timers-test: ${pass} PASS, ${fail} FAIL`);
    process.exit(fail ? 1 : 0);
  };
  if (process.versions.electron) {
    const { app } = require('electron');
    app.whenReady().then(() => {
      if (app.dock) app.dock.hide();
      main();
    });
  } else {
    main();
  }
}
