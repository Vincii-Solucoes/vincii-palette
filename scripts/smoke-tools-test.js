'use strict';
// Testes das ferramentas do smoke (1.7), sem Electron nem contêiner: node scripts/smoke-tools-test.js (~2 s; precisa do
// python3; SMOKE_TOOLS_ROOT=<pasta com scripts/ e src/> testa outra versão).
//   A. scripts/smoke.js: com PALETTE_SMOKE_MAIL, o pedaço dos lotes da seleção é 2 (sem ele, quatro conferências do e-mail
//      reprovavam sem bug); o resumo roda no fim e o código de saída é o dele (o app rodando é de mentira: nada abre e
//      nada é apagado); o smoke.json da rodada anterior sai antes de o app abrir — um app que sai com 0 sem gravar (⌘Q,
//      kill) não passa com o resultado de outra rodada (numa cópia do smoke.js numa pasta temporária)
//   B. scripts/summary-app.js: parte que falta, conferência ausente ou false reprovam (a lista vem do smoke.json); a
//      que falhou mostra o detalhe, também o trueHideInCallTg, cujo detalhe fica fora da parte (info.telegram.inCall:
//      as fases during e closedPopup)
//   C. o resumo do app no fim do scripts/linux-test/run-smoke.sh (Python) dá o mesmo veredito que o summary-app.js
//   D. o resumo do e-mail no run-smoke.sh lê a lista REQUIRED do scripts/mail-test/summary.js e dá o mesmo veredito dele
//   E. a lista do main.js (SMOKE_REQUIRED) tem toda conferência mem*/trueHide*/folderBack*/spell* que o smoke grava, e
//      vice-versa; a regra do trueHideBack (trueHideBackOk: o quadro medido dentro da página, a ida e a volta só com o
//      teto largo, a view visível logo depois do select) e a 2ª fase da ligação em curso do Telegram (popup fechado,
//      body.is-calling)
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');

const root = process.env.SMOKE_TOOLS_ROOT ? path.resolve(process.env.SMOKE_TOOLS_ROOT) : path.join(__dirname, '..');
let passed = 0;
let failed = 0;
const check = (name, cond, detail) => {
  if (cond) passed++;
  else {
    failed++;
    console.log(`FALHOU ${name}${detail !== undefined ? ` — ${JSON.stringify(detail).slice(0, 400)}` : ''}`);
  }
};
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'palette-smoke-tools-'));
const read = (rel) => {
  try {
    return fs.readFileSync(path.join(root, rel), 'utf8');
  } catch {
    return '';
  }
};

const REQ = { memory: ['memMeasured', 'memAccounts', 'memWorkers', 'memLine'], trueHide: ['trueHideBack', 'trueHideInCall'], spell: ['spellDefault'] };
const allOk = () => ({
  required: JSON.parse(JSON.stringify(REQ)),
  memory: { checks: { memMeasured: true, memAccounts: true, memWorkers: true, memLine: true } },
  trueHide: { checks: { trueHideBack: true, trueHideInCall: true } },
  spell: { platform: 'linux', applies: true, checks: { spellDefault: true } },
});

try {
  // ---------- A. smoke.js ----------
  {
    const stub = path.join(tmp, 'stub.js');
    fs.writeFileSync(
      stub,
      `const fs = require('fs'); const cp = require('child_process');
const calls = []; const statuses = String(process.env.STUB_STATUS || '0').split(',').map(Number);
fs.rmSync = () => {};
cp.spawnSync = (cmd, args, opts) => {
  const env = {};
  for (const [k, v] of Object.entries((opts && opts.env) || {})) if (k.startsWith('PALETTE_')) env[k] = v;
  calls.push({ cmd: String(cmd), args: (args || []).map(String), env: opts && opts.env ? env : null });
  fs.writeFileSync(process.env.STUB_OUT, JSON.stringify(calls));
  return { status: statuses[calls.length - 1] ?? 0 };
};`,
    );
    const run = (extraEnv, status = '0') => {
      const out = path.join(tmp, `calls-${Math.random().toString(36).slice(2)}.json`);
      const env = { ...process.env, STUB_OUT: out, STUB_STATUS: status };
      for (const k of Object.keys(env)) if (k.startsWith('PALETTE_')) delete env[k];
      Object.assign(env, extraEnv);
      const r = spawnSync(process.execPath, ['--require', stub, path.join(root, 'scripts', 'smoke.js')], { env, encoding: 'utf8' });
      let calls = [];
      try {
        calls = JSON.parse(fs.readFileSync(out, 'utf8'));
      } catch {}
      return { code: r.status, calls, stderr: (r.stderr || '').slice(0, 300) };
    };
    const mail = run({ PALETTE_SMOKE_MAIL: '127.0.0.1:1993:1143:1465:1587' });
    const app = mail.calls[0] || {};
    check('A1 com PALETTE_SMOKE_MAIL o pedaço dos lotes é 2', app.env && app.env.PALETTE_MAIL_BATCH_CHUNK === '2', app.env || mail.stderr);
    check('A2 o resto do ambiente do smoke continua', app.env && app.env.PALETTE_HIDE_AFTER_MS === '8000' && app.env.PALETTE_MEM_LOG_MS === '30000' && app.env.PALETTE_STUCK_MS === '45000' && /smoke\.nosync$/.test(app.env.PALETTE_SMOKE || ''), app.env);
    const chosen = run({ PALETTE_SMOKE_MAIL: 'x:1:2:3:4', PALETTE_MAIL_BATCH_CHUNK: '3' });
    check('A3 PALETTE_MAIL_BATCH_CHUNK dado vale', chosen.calls[0] && chosen.calls[0].env.PALETTE_MAIL_BATCH_CHUNK === '3', chosen.calls[0]);
    const plain = run({});
    check('A4 sem e-mail, sem o pedaço', plain.calls[0] && plain.calls[0].env && !('PALETTE_MAIL_BATCH_CHUNK' in plain.calls[0].env), plain.calls[0]);
    const summaryCall = mail.calls[1] || {};
    check('A5 o resumo roda no fim (summary-app.js no smoke.json, com --mail)', mail.calls.length === 2 && /summary-app\.js$/.test(summaryCall.args && summaryCall.args[0]) && /smoke\.nosync[\\/]smoke\.json$/.test(summaryCall.args[1] || '') && summaryCall.args.includes('--mail'), mail.calls.map((c) => c.args));
    check('A6 sem e-mail, o resumo vai sem --mail', plain.calls.length === 2 && !plain.calls[1].args.includes('--mail'), plain.calls.map((c) => c.args));
    const bad = run({}, '0,1');
    check('A7 o app saiu bem e o resumo reprovou: o smoke sai com 1', bad.code === 1 && plain.code === 0, { bad: bad.code, plain: plain.code });
    const crashed = run({}, '1,0');
    check('A8 o app saiu com erro: o código é o do app', crashed.code === 1, crashed.code);
    const onlyMail = run({ PALETTE_SMOKE_ONLY: 'mail', PALETTE_SMOKE_MAIL: 'x:1:2:3:4' });
    check('A9 só o e-mail: sem o resumo do app (o run-mac.sh resume pelo summary.js), com o pedaço 2', onlyMail.calls.length === 1 && onlyMail.calls[0].env.PALETTE_MAIL_BATCH_CHUNK === '2', onlyMail.calls.map((c) => c.args));
    const skip = run({ PALETTE_SMOKE_NO_SUMMARY: '1' });
    check('A10 PALETTE_SMOKE_NO_SUMMARY=1 pula o resumo', skip.calls.length === 1, skip.calls.length);
  }
  // A11–A13: o smoke.json da rodada anterior (bom) no lugar e um app de mentira que sai com 0 sem gravar nada (como um
  // ⌘Q ou um kill no meio); o resumo é o de verdade. Numa cópia do smoke.js e do summary-app.js numa pasta temporária
  // (o rmSync só age dentro dela)
  {
    const fake = path.join(tmp, 'stale-root');
    fs.mkdirSync(path.join(fake, 'scripts'), { recursive: true });
    fs.mkdirSync(path.join(fake, 'node_modules', 'electron'), { recursive: true });
    fs.mkdirSync(path.join(fake, 'smoke.nosync'), { recursive: true });
    for (const f of ['smoke.js', 'summary-app.js']) {
      try {
        fs.copyFileSync(path.join(root, 'scripts', f), path.join(fake, 'scripts', f));
      } catch {}
    }
    fs.writeFileSync(path.join(fake, 'node_modules', 'electron', 'index.js'), `module.exports = ${JSON.stringify(path.join(fake, 'electron-de-mentira'))};\n`);
    fs.writeFileSync(path.join(fake, 'smoke.nosync', 'smoke.json'), JSON.stringify(allOk()));
    const stub = path.join(tmp, 'stub-stale.js');
    const log = path.join(tmp, 'stale-log.json');
    fs.writeFileSync(
      stub,
      `const fs = require('fs'); const path = require('path'); const cp = require('child_process');
const real = cp.spawnSync; const realRm = fs.rmSync; const root = fs.realpathSync(process.env.STALE_ROOT);
const state = { app: null, rmOutside: [] };
const save = () => fs.writeFileSync(process.env.STALE_LOG, JSON.stringify(state));
fs.rmSync = (p, o) => { let abs = path.resolve(String(p)); try { abs = path.join(fs.realpathSync(path.dirname(abs)), path.basename(abs)); } catch {} if (abs !== root && !abs.startsWith(root + path.sep)) { state.rmOutside.push(abs); save(); return; } return realRm(p, o); };
cp.spawnSync = (cmd, args, opts) => {
  if (String(cmd) === process.execPath) return real(cmd, args, opts); // o resumo de verdade
  state.app = { smokeJsWhenAppStarts: fs.existsSync(path.join(root, 'smoke.nosync', 'smoke.json')) };
  save();
  return { status: 0 }; // o app "sai bem" sem gravar o smoke.json
};
process.on('exit', save);`,
    );
    const env = { ...process.env, STALE_ROOT: fake, STALE_LOG: log };
    for (const k of Object.keys(env)) if (k.startsWith('PALETTE_')) delete env[k];
    const r = spawnSync(process.execPath, ['--require', stub, path.join(fake, 'scripts', 'smoke.js')], { env, encoding: 'utf8' });
    let state = {};
    try {
      state = JSON.parse(fs.readFileSync(log, 'utf8'));
    } catch {}
    check('A11 smoke.json velho e bom no lugar + app que sai com 0 sem gravar: o smoke sai ≠ 0', !!state.app && typeof r.status === 'number' && r.status !== 0, { code: r.status, out: (r.stdout || '').slice(0, 300), err: (r.stderr || '').slice(0, 200) });
    check('A12 o smoke.json da rodada anterior já saiu quando o app abre', !!state.app && state.app.smokeJsWhenAppStarts === false, state);
    check('A13 o smoke.js não apaga nada fora da pasta dele', Array.isArray(state.rmOutside) && !state.rmOutside.length, state.rmOutside);
  }

  // ---------- B. summary-app.js ----------
  const cases = [];
  const add = (name, info, expect) => cases.push({ name, info, expect });
  add('tudo certo', allOk(), { code: 0, keys: [] });
  add('falta a parte trueHide', (() => { const i = allOk(); delete i.trueHide; return i; })(), { code: 1, keys: ['trueHide'] });
  add('trueHideInCall false', (() => { const i = allOk(); i.trueHide.checks.trueHideInCall = false; return i; })(), { code: 1, keys: ['trueHide.trueHideInCall'] });
  add('trueHideBack ausente', (() => { const i = allOk(); delete i.trueHide.checks.trueHideBack; return i; })(), { code: 1, keys: ['trueHide.trueHideBack'] });
  add('fora da lista e false', (() => { const i = allOk(); i.memory.checks.memExtra = false; return i; })(), { code: 1, keys: ['memory.memExtra'] });
  add('etapa lançou (checks vazio)', (() => { const i = allOk(); i.memory = { erro: 'x', checks: {} }; return i; })(), { code: 1, keys: REQ.memory.map((k) => `memory.${k}`) });
  add('corretor no Mac: não se aplica', (() => { const i = allOk(); i.required.spell = []; i.spell = { platform: 'darwin', applies: false, checks: {} }; return i; })(), { code: 0, keys: [] });
  add('sem a lista (smoke.json antigo)', (() => { const i = allOk(); delete i.required; return i; })(), { code: 2, keys: [] });
  const summaryApp = path.join(root, 'scripts', 'summary-app.js');
  let S = null;
  try {
    S = require(summaryApp);
  } catch (e) {
    check('B0 carregar scripts/summary-app.js', false, e.message);
  }
  const files = cases.map((c, i) => {
    const file = path.join(tmp, `app-${i}.json`);
    fs.writeFileSync(file, JSON.stringify(c.info));
    return file;
  });
  const keysOf = (text) => {
    const keys = new Set();
    for (const line of text.split('\n')) {
      let m = line.match(/^=== FALTOU (\w+)/);
      if (m) keys.add(m[1]);
      m = line.match(/^=== (\w+): .* conferências ok(.*)$/);
      if (m) for (const [, kind, list] of m[2].matchAll(/ — (FALHOU|AUSENTE) ([\w, ]+)/g)) for (const k of list.split(', ')) keys.add(`${m[1]}.${k.trim()}`);
    }
    return [...keys].sort();
  };
  if (S) {
    cases.forEach((c, i) => {
      const r = spawnSync(process.execPath, [summaryApp, files[i]], { encoding: 'utf8' });
      const keys = keysOf(r.stdout);
      check(`B${i + 1} summary-app: ${c.name}`, r.status === c.expect.code && JSON.stringify(keys) === JSON.stringify([...c.expect.keys].sort()), { code: r.status, keys, out: r.stdout.slice(0, 300) });
    });
    const none = spawnSync(process.execPath, [summaryApp, path.join(tmp, 'nao-existe.json')], { encoding: 'utf8' });
    check('B9 summary-app: sem smoke.json = 2', none.status === 2, none.status);
  }

  // B10–B15: o detalhe do trueHideInCallTg (achado delta-w4-app-1). A conferência fica em trueHide.checks, mas as fases
  // dela estão no info.telegram.inCall (smokeTelegram), fora da parte: o resumo tem de mostrar during e closedPopup.
  // tgProbe = a sonda da revisão (regressão para a regra antiga do Telegram, só .popup-call: com o popup fechado no X a
  // conta esconde); tgFull = o formato completo que o smoke grava (o hideInfo inteiro em cada fase)
  const tgProbe = {
    required: { memory: [], trueHide: ['trueHideBack', 'trueHideInCallTg'], spell: [] },
    trueHide: { checks: { trueHideBack: false, trueHideInCallTg: false }, back: { frame: 18, frameMs: 37, visibleAfterSelect: false } },
    telegram: { inCall: { ok: false, closedPopup: { swapped: true, trueHidden: true, throttled: true, keepAwake: null, inCall: false, ok: false } } },
  };
  const hinfo = (awake) => ({ trueHidden: !awake, throttled: !awake, keepAwake: awake ? 'ligacao' : null, inCall: awake, pending: false, trims: 0, trimBlocked: null });
  const tgFull = {
    required: { memory: [], trueHide: ['trueHideInCall', 'trueHideInCallTg'], spell: [] },
    trueHide: { checks: { trueHideInCall: true, trueHideInCallTg: false } },
    telegram: { inCall: { atRest: true, ringing: true, accepted: true, popupStays: true, audible: false, during: hinfo(true), closedPopup: { swapped: true, ...hinfo(false), ok: false }, again: true, after: hinfo(false), ok: false } },
  };
  // tgStep = as duas fases boas e outro passo que reprovou (a conta não voltou a esconder): a linha diz qual foi
  const tgStep = JSON.parse(JSON.stringify(tgFull));
  Object.assign(tgStep.telegram.inCall, { again: false, closedPopup: { swapped: true, ...hinfo(true), ok: true } });
  const tgOnly = { required: { memory: [], trueHide: ['trueHideInCallTg'], spell: [] }, trueHide: { checks: { trueHideInCallTg: false } } };
  const tgNone = { ...tgOnly, telegram: { erro: 'Error: a página não carregou\n    at smokeTelegram (main.js:1)' } };
  const tgAbsent = { ...tgOnly };
  const tgOk = { required: { memory: [], trueHide: ['trueHideBack', 'trueHideInCallTg'], spell: [] }, trueHide: { checks: { trueHideBack: false, trueHideInCallTg: true }, back: { frame: 'TIMEOUT' } }, telegram: { inCall: { ok: true, closedPopup: { keepAwake: 'ligacao', ok: true } } } };
  const tgFiles = Object.fromEntries(
    Object.entries({ tgProbe, tgFull, tgStep, tgNone, tgAbsent, tgOk }).map(([name, info]) => {
      const file = path.join(tmp, `${name}.json`);
      fs.writeFileSync(file, JSON.stringify(info));
      return [name, file];
    }),
  );
  const tgLineOf = (text) => {
    const m = text.match(/^ {2}trueHideInCallTg: (.*)$/m);
    if (!m) return { line: null, value: null };
    let value = null;
    try {
      value = JSON.parse(m[1]);
    } catch {}
    return { line: m[1], value };
  };
  if (S) {
    const probe = spawnSync(process.execPath, [summaryApp, tgFiles.tgProbe], { encoding: 'utf8' });
    const p = tgLineOf(probe.stdout);
    check(
      'B10 summary-app: trueHideInCallTg falhou com o popup fechado — a linha "  trueHideInCallTg:" traz o closedPopup com o keepAwake',
      probe.status === 1 && JSON.stringify(keysOf(probe.stdout)) === JSON.stringify(['trueHide.trueHideBack', 'trueHide.trueHideInCallTg']) && !!p.value && !!p.value.closedPopup && 'keepAwake' in p.value.closedPopup && p.value.closedPopup.keepAwake === null && p.value.closedPopup.trueHidden === true && /"keepAwake":null/.test(p.line) && /^ {2}trueHideBack: /m.test(probe.stdout),
      { code: probe.status, out: probe.stdout.slice(0, 400) },
    );
    const full = spawnSync(process.execPath, [summaryApp, tgFiles.tgFull], { encoding: 'utf8' });
    const f = tgLineOf(full.stdout);
    check(
      'B11 summary-app: no formato completo do smoke, as duas fases inteiras na linha (sem cortar), só during e closedPopup',
      full.status === 1 && !!f.value && JSON.stringify(Object.keys(f.value)) === JSON.stringify(['during', 'closedPopup']) && f.value.during.keepAwake === 'ligacao' && f.value.during.inCall === true && f.value.closedPopup.keepAwake === null && f.value.closedPopup.swapped === true && f.value.closedPopup.ok === false,
      { code: full.status, line: f.line },
    );
    const noTg = spawnSync(process.execPath, [summaryApp, tgFiles.tgNone], { encoding: 'utf8' });
    check('B12 summary-app: sem o info.telegram.inCall (o smokeTelegram lançou), reprova e a linha traz o erro dele (só a 1ª linha)', noTg.status === 1 && JSON.stringify(tgLineOf(noTg.stdout).value) === JSON.stringify({ erro: 'Error: a página não carregou' }) && JSON.stringify(keysOf(noTg.stdout)) === JSON.stringify(['trueHide.trueHideInCallTg']) && !noTg.stderr, { code: noTg.status, out: noTg.stdout.slice(0, 300), err: (noTg.stderr || '').slice(0, 200) });
    const okTg = spawnSync(process.execPath, [summaryApp, tgFiles.tgOk], { encoding: 'utf8' });
    const absent = spawnSync(process.execPath, [summaryApp, tgFiles.tgAbsent], { encoding: 'utf8' });
    check('B14 summary-app: sem a parte telegram, reprova sem linha de detalhe e sem quebrar', absent.status === 1 && tgLineOf(absent.stdout).line === null && !absent.stderr, { code: absent.status, out: absent.stdout.slice(0, 300) });
    const step = spawnSync(process.execPath, [summaryApp, tgFiles.tgStep], { encoding: 'utf8' });
    const st = tgLineOf(step.stdout);
    check('B15 summary-app: as duas fases boas e outro passo reprovado: a linha diz qual (falhou: again)', step.status === 1 && !!st.value && JSON.stringify(st.value.falhou) === JSON.stringify(['again']) && st.value.closedPopup.ok === true, { code: step.status, line: st.line });
    check('B13 summary-app: trueHideInCallTg ok — sem a linha dele (só o detalhe do que falhou)', okTg.status === 1 && tgLineOf(okTg.stdout).line === null && /^ {2}trueHideBack: /m.test(okTg.stdout), { code: okTg.status, out: okTg.stdout.slice(0, 300) });
  }

  // ---------- C. o mesmo veredito no Python do run-smoke.sh ----------
  const runSmoke = read('scripts/linux-test/run-smoke.sh');
  const heredoc = (tag) => {
    const m = runSmoke.match(new RegExp(`<<'${tag}'[^\\n]*\\n([\\s\\S]*?)\\n${tag}\\n`));
    return m ? m[1] : null;
  };
  const appPy = heredoc('APP_SUMMARY');
  check('C0 run-smoke.sh tem o resumo do app (APP_SUMMARY)', !!appPy);
  if (appPy) {
    const py = path.join(tmp, 'app-summary.py');
    fs.writeFileSync(py, appPy);
    cases.forEach((c, i) => {
      const r = spawnSync('python3', [py, files[i]], { encoding: 'utf8' });
      const keys = keysOf(r.stdout);
      check(`C${i + 1} Python = summary-app: ${c.name}`, r.status === c.expect.code && JSON.stringify(keys) === JSON.stringify([...c.expect.keys].sort()), { code: r.status, keys, out: (r.stdout + r.stderr).slice(0, 300) });
    });
    // o Python não mostra detalhe (nem de conferência nenhuma do app): só o veredito tem de ser o mesmo
    for (const name of ['tgProbe', 'tgFull', 'tgNone', 'tgOk']) {
      const r = spawnSync('python3', [py, tgFiles[name]], { encoding: 'utf8' });
      const js = spawnSync(process.execPath, [summaryApp, tgFiles[name]], { encoding: 'utf8' });
      check(`C10 Python = summary-app no veredito: ${name}`, r.status === js.status && r.status === 1 && JSON.stringify(keysOf(r.stdout)) === JSON.stringify(keysOf(js.stdout)), { py: [r.status, keysOf(r.stdout)], js: [js.status, keysOf(js.stdout)] });
    }
  }
  check('C9 run-smoke.sh: sem "continue" calado quando falta uma parte, e sai com o veredito', !/data is None:\s*\n\s*continue/.test(runSmoke) && /exit \$FAIL\s*$/.test(runSmoke.trim()) && /\|\| FAIL=1/.test(runSmoke));

  // ---------- D. e-mail: a lista REQUIRED do summary.js, no Python do run-smoke.sh ----------
  const mailPy = heredoc('MAIL_SUMMARY');
  check('D0 run-smoke.sh tem o resumo do e-mail (MAIL_SUMMARY)', !!mailPy);
  const summaryJs = path.join(root, 'scripts', 'mail-test', 'summary.js');
  if (mailPy && fs.existsSync(summaryJs)) {
    const py = path.join(tmp, 'mail-summary.py');
    fs.writeFileSync(py, mailPy);
    const absentOf = (text) => [...text.matchAll(/^ {2}AUSENTE (\w+)/gm)].map((m) => m[1]).sort();
    const nothing = path.join(tmp, 'mail-nada.json');
    fs.writeFileSync(nothing, JSON.stringify({ mail: { checks: { qualquer: true } } }));
    const js = spawnSync(process.execPath, [summaryJs, nothing], { encoding: 'utf8' });
    const pyr = spawnSync('python3', [py, nothing, summaryJs], { encoding: 'utf8' });
    const required = absentOf(js.stdout);
    check('D1 a lista REQUIRED lida pelo Python é a do summary.js', required.length > 50 && JSON.stringify(absentOf(pyr.stdout)) === JSON.stringify(required) && js.status === 1 && pyr.status === 1, { js: required.length, py: absentOf(pyr.stdout).length, codes: [js.status, pyr.status], out: pyr.stdout.slice(0, 200) });
    const full = path.join(tmp, 'mail-ok.json');
    fs.writeFileSync(full, JSON.stringify({ mail: { checks: Object.fromEntries(required.map((k) => [k, true])) } }));
    const okJs = spawnSync(process.execPath, [summaryJs, full], { encoding: 'utf8' });
    const okPy = spawnSync('python3', [py, full, summaryJs], { encoding: 'utf8' });
    check('D2 tudo presente: os dois dão 0', okJs.status === 0 && okPy.status === 0, [okJs.status, okPy.status, okPy.stdout.slice(0, 200)]);
    const oneMissing = path.join(tmp, 'mail-falta.json');
    const without = required.filter((k) => k !== required[required.length - 1]);
    fs.writeFileSync(oneMissing, JSON.stringify({ mail: { checks: Object.fromEntries(without.map((k) => [k, true])) } }));
    const mJs = spawnSync(process.execPath, [summaryJs, oneMissing], { encoding: 'utf8' });
    const mPy = spawnSync('python3', [py, oneMissing, summaryJs], { encoding: 'utf8' });
    check('D3 uma ausente: os dois dão 1 e acusam a mesma', mJs.status === 1 && mPy.status === 1 && JSON.stringify(absentOf(mJs.stdout)) === JSON.stringify(absentOf(mPy.stdout)) && absentOf(mPy.stdout).length === 1, [mJs.status, mPy.status, absentOf(mPy.stdout)]);
    const noList = spawnSync('python3', [py, full, path.join(tmp, 'sem-summary.js')], { encoding: 'utf8' });
    check('D4 sem o summary.js montado: reprova e diz o que montar', noList.status === 1 && /FALTOU a lista REQUIRED/.test(noList.stdout) && /\/summary\.js/.test(noList.stdout), [noList.status, noList.stdout.slice(0, 200)]);
    const noMail = spawnSync('python3', [py, files[0], summaryJs], { encoding: 'utf8' });
    check('D5 sem a parte do e-mail: 2', noMail.status === 2, noMail.status);
  }

  // ---------- E. a lista do main.js × o que o smoke grava ----------
  const mainJs = read('src/main/main.js');
  const block = mainJs.match(/const SMOKE_REQUIRED = (\{[\s\S]*?\n\});/);
  check('E0 main.js tem SMOKE_REQUIRED', !!block);
  if (block) {
    const list = vm.runInNewContext(`(${block[1]})`);
    const names = new Set(Object.values(list).flat());
    const written = new Set();
    for (const m of mainJs.matchAll(/checks\.((?:mem|trueHide|folderBack|spell)[A-Z]\w*)\s*=/g)) written.add(m[1]);
    // e as gravadas como chave de um objeto checks (checks: { memMeasured: … }, checks = { …, memLine: … })
    for (const line of mainJs.split('\n')) if (/checks\s*[:=]\s*\{/.test(line)) for (const n of line.matchAll(/\b((?:mem|trueHide|folderBack|spell)[A-Z]\w*):/g)) written.add(n[1]);
    const notListed = [...written].filter((n) => !names.has(n));
    const notWritten = [...names].filter((n) => !written.has(n));
    check('E1 toda conferência mem*/trueHide*/folderBack*/spell* gravada está na lista', !notListed.length && written.size >= 14, { notListed, written: written.size });
    check('E2 toda a lista é gravada por alguma etapa', !notWritten.length, notWritten);
    check('E3 a lista tem a ligação em curso (WhatsApp e Telegram) e as 4 de memória', ['trueHideInCall', 'trueHideInCallTg', 'trueHideBootTg', 'trueHideBack', 'memMeasured', 'memAccounts', 'memWorkers', 'memLine'].every((n) => names.has(n)) && list.memory.length === 4);
    check('E4 a lista é montada antes das etapas (info.required; uma etapa que nem rodou aparece como ausente)', /const info = \{ required: smokeRequired\(\)/.test(mainJs));
  }

  // E5: a regra do trueHideBack (trueHideBackOk), avaliada num vm com as medidas de verdade e com regressões
  const backBlock = mainJs.match(/const BACK_FRAME_MS = [\s\S]*?\nfunction trueHideBackOk\(back\) \{[\s\S]*?\n\}\n/);
  check('E5 main.js tem a regra do trueHideBack (BACK_FRAME_MS, BACK_WAIT_MS, trueHideBackOk)', !!backBlock);
  if (backBlock) {
    let ok = null;
    try {
      ok = vm.runInNewContext(`${backBlock[0]}\n({ ok: trueHideBackOk, frameMs: BACK_FRAME_MS, waitMs: BACK_WAIT_MS })`);
    } catch (e) {
      check('E5 avaliar a trueHideBackOk', false, e.message);
    }
    if (ok) {
      check('E5a o quadro dentro da página tem 150 ms e a ida e a volta 400 ms', ok.frameMs === 150 && ok.waitMs === 400, ok);
      const base = { hiddenBefore: true, control: 'TIMEOUT', hiddenAfterControl: true, visibleAfterSelect: true, throttledAfterSelect: false, frame: 57, frameMs: 120 };
      const backCases = [
        ['a medida do Mac na W3 (quadro 57, do select 120)', {}, true],
        ['a do Linux na W3 (quadro 28, do select 45)', { frame: 28, frameMs: 45 }, true],
        ['ida e volta lenta, quadro rápido (40 dentro, 200 do select): ok', { frame: 40, frameMs: 200 }, true],
        ['ida e volta no teto (400)', { frame: 40, frameMs: 400 }, true],
        ['ida e volta acima do teto (401)', { frame: 40, frameMs: 401 }, false],
        ['a página demora a desenhar (quadro 151)', { frame: 151, frameMs: 200 }, false],
        ['sem quadro (TIMEOUT)', { frame: 'TIMEOUT', frameMs: null }, false],
        ['erro do executeJavaScript', { frame: { erro: 'x' }, frameMs: null }, false],
        ['a view não ficou visível logo depois do select (setVisible atrasado)', { visibleAfterSelect: false }, false],
        ['sem a medida da visibilidade', { visibleAfterSelect: undefined }, false],
        ['o controle desenhou escondido (a medida não distingue)', { control: { frame: 20, ms: 30 } }, false],
        ['throttling ligado depois do select', { throttledAfterSelect: true }, false],
        ['não estava escondida antes', { hiddenBefore: false }, false],
        ['acordou durante o controle', { hiddenAfterControl: false }, false],
      ];
      for (const [name, change, expected] of backCases) {
        const back = { ...base, ...change };
        for (const k of Object.keys(change)) if (change[k] === undefined) delete back[k];
        check(`E5 trueHideBack: ${name} = ${expected}`, ok.ok(back) === expected, back);
      }
      check('E5 sem medida nenhuma = false', ok.ok(undefined) === false && ok.ok({}) === false);
    }
  }
  // E6: no smoke, a visibilidade é lida logo depois do select e antes de qualquer espera; controle e medida na mesma janela
  const s5 = mainJs.indexOf('// 5. Volta à tela');
  const s6 = mainJs.indexOf('// 6. Liberação de memória');
  const step5 = s5 >= 0 && s6 > s5 ? mainJs.slice(s5, s6) : '';
  const afterSelect = step5.slice(step5.indexOf('manager.select(secondId);'));
  const beforeAwait = afterSelect.slice(0, afterSelect.indexOf('await '));
  check('E6 a view da conta que volta é conferida visível logo depois do select, antes de qualquer await', !!step5 && step5.includes('manager.select(secondId);') && /result\.back\.visibleAfterSelect = entry\.view\.getVisible\(\);/.test(beforeAwait), beforeAwait.slice(0, 300));
  check('E6 o passo 5 decide pela trueHideBackOk', /result\.checks\.trueHideBack = trueHideBackOk\(result\.back\);/.test(step5));
  check('E6 controle e medida esperam a mesma janela (BACK_WAIT_MS)', /const control = await withTimeout\([\s\S]*?, BACK_WAIT_MS\);/.test(step5) && /const frame = await withTimeout\([\s\S]*?Math\.max\(1, BACK_WAIT_MS - \(Date\.now\(\) - backAt\)\)\);/.test(step5));
  // E7: a ligação em curso do Telegram tem a 2ª fase (popup fechado no X, só body.is-calling) e ela entra no ok
  const tgStart = mainJs.indexOf('async function smokeTelegram(');
  const tgEnd = mainJs.indexOf('\nasync function ', tgStart + 10);
  const tgBlock = tgStart >= 0 ? mainJs.slice(tgStart, tgEnd > tgStart ? tgEnd : undefined) : '';
  const okLine = (tgBlock.match(/inCall\.ok = [^\n]*/) || [''])[0];
  check('E7 smokeTelegram: 2ª fase com body.is-calling no lugar do popup, conferida no inCall.ok', /classList\.add\('is-calling'\)/.test(tgBlock) && /classList\.remove\('is-calling'\)/.test(tgBlock) && /inCall\.closedPopup\.ok = [^\n]*keepAwake === 'ligacao'/.test(tgBlock) && okLine.includes('inCall.closedPopup.ok'), okLine.slice(0, 300));
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log(`smoke-tools-test: ${passed} PASS, ${failed} FAIL`);
process.exit(failed ? 1 : 0);
