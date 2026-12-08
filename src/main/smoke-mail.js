'use strict';
// Smoke do cliente de e-mail (1.5.0), chamado pelo runSmoke do main quando PALETTE_SMOKE_MAIL está definido
// (host:imaps:imap:smtps:submission — ex.: 127.0.0.1:1993:1143:1465:1587 no Mac, mail:993:143:465:587 no contêiner).
// Roda contra o servidor de TESTE de scripts/mail-test (Dovecot + SMTP em contêiner, caixas recém-semeadas): nunca
// contra conta real. Tudo pela interface de verdade — formulário da barra (certificado, senha errada), tela de e-mail
// (ids e classes do contrato, §7) e o seletor de arquivos do Palette — mais conferências pelo motor (mail.call).
// Cada conferência grava um booleano em result.checks (o run-mac.sh resume), os valores em result.details e o erro de
// cada etapa em result.errors: uma etapa quebrada não impede as outras.
// Nada sai da máquina: o rastreador fica em 127.0.0.1:18080, os links do e-mail não chegam ao navegador do sistema
// (shell.openExternal e shell.openPath ficam trocados por um registro durante o smoke) e o servidor de teste não
// retransmite nada para fora.
const { app, shell, BrowserWindow, session } = require('electron');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const tls = require('node:tls');

// Iguais a scripts/mail-test/fixtures/manifest.json (gerado por make-fixtures.py) e ao seed.py do contêiner
const FIXTURES = {
  inbox: { total: 124, unseen: 33 },
  tracking: 'Rastreio: teste de privacidade',
  latin1: 'Texto antigo sem charset',
  latin1Text: 'Ação, não, coração',
  attachments: 'Relatório com anexos',
  attachmentFiles: { 'relatorio.pdf': 591, 'grafico.png': 178 },
  link: 'Confirme seus dados bancários',
  linkHref: 'https://golpe.exemplo.net/x',
  honestHref: 'https://www.exemplo.com.br/ok',
  linkBlock: 140, // altura de cada bloco de link no e-mail; o enganoso é o primeiro elemento do corpo
  filler: (n) => `Mensagem de enchimento ${String(n).padStart(3, '0')}`,
  // Pasta comum com mensagens (folders.seeded do manifest): abrir uma pasta comum não pode dar "Não foi possível carregar"
  folder: { path: 'Clientes/2026', total: 3, subject: /^Mensagem semeada clientes \d\d$/ },
};
const TRACKER_PORT = 18080;
const IMAGE_PATHS = new Set(['img', 'srcset', 'picture', 'background', 'css-url', 'css-style-url', 'poster', 'svg-image', 'input-image']);
// Marcas que a limpeza do HTML tem de tirar do srcdoc (§6) — a CSP seguraria, mas não podem nem chegar lá
const MUST_STRIP = ['/t/refresh', '/t/stylesheet', '/t/prefetch', '/t/preload', '/t/css-import', '/t/script', '/t/svg-script', '/t/onerror', '/t/iframe', '/t/object', '/t/embed', '/t/form', '/t/srcset', '/t/css-url', '/t/css-style-url', '/t/font'];
const SANDBOX = ['allow-popups', 'allow-popups-to-escape-sandbox'];
const GIF = Buffer.from('R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==', 'base64');

/** "default-src 'none'; img-src data:" → { 'default-src': ["'none'"], 'img-src': ['data:'] } */
function cspDirectives(text) {
  const out = {};
  for (const part of String(text).split(';')) {
    const [name, ...values] = part.trim().split(/\s+/);
    if (name) out[name.toLowerCase()] = values;
  }
  return out;
}
const same = (list, expected) => Array.isArray(list) && list.length === expected.length && expected.every((v) => list.includes(v));

function parseTarget(value) {
  const parts = String(value || '').split(':');
  if (parts.length !== 5) return null;
  const [host, ...ports] = parts;
  const nums = ports.map(Number);
  if (!/^[a-z0-9.-]{1,253}$/i.test(host) || nums.some((n) => !Number.isInteger(n) || n < 1 || n > 65535)) return null;
  const [imaps, imap, smtps, submission] = nums;
  return { host: host.toLowerCase(), imaps, imap, smtps, submission };
}

/** Senha de teste da ana: PALETTE_SMOKE_MAIL_PASSWORD ou, no projeto (dev), scripts/mail-test/test-users.json. */
function testPassword() {
  if (process.env.PALETTE_SMOKE_MAIL_PASSWORD) return process.env.PALETTE_SMOKE_MAIL_PASSWORD;
  try {
    const users = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'scripts', 'mail-test', 'test-users.json'), 'utf8')).users;
    return (users.find((u) => u.email === 'ana@palette.test') || {}).password || null;
  } catch {
    return null;
  }
}

/** Rastreador: conta os pedidos por caminho (/t/<vetor>) e responde um GIF sem cache (reabrir o e-mail pede de novo). */
function startTracker() {
  const hits = {};
  const server = http.createServer((req, res) => {
    let name = '?';
    try {
      name = new URL(req.url, 'http://127.0.0.1').pathname.replace(/^\/t\//, '');
    } catch {}
    hits[name] = (hits[name] || 0) + 1;
    res.writeHead(200, { 'content-type': 'image/gif', 'cache-control': 'no-store', 'content-length': GIF.length });
    res.end(GIF);
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(TRACKER_PORT, '127.0.0.1', () =>
      resolve({
        hits,
        total: () => Object.values(hits).reduce((a, b) => a + b, 0),
        reset: () => Object.keys(hits).forEach((k) => delete hits[k]),
        close: () => new Promise((done) => server.close(() => done())),
      }),
    );
  });
}

/**
 * Impressão SHA-256 do certificado do servidor de teste, para conferir o que o cartão "Certificado não confiável" mostra.
 * É só leitura do certificado (como a sonda do motor): nenhuma credencial passa por esta conexão.
 */
function serverFingerprint(host, port) {
  return new Promise((resolve) => {
    const socket = tls.connect({ host, port, servername: 'mail.palette.test', rejectUnauthorized: false }, () => {
      const cert = socket.getPeerCertificate();
      socket.destroy();
      resolve((cert && cert.fingerprint256) || null);
    });
    socket.setTimeout(8000, () => {
      socket.destroy();
      resolve(null);
    });
    socket.on('error', () => resolve(null));
  });
}

/** ~780 KB de texto puro ASCII, sem nada que vire link: passa do LARGE_TEXT da tela (512 KB). */
function largeText(lines = 9800) {
  const out = [];
  for (let i = 1; i <= lines; i++) out.push(`Linha ${String(i).padStart(5, '0')} do texto grande do smoke do Palette, sem nenhum link nem endereco.`);
  return out.join('\r\n');
}

/** Mensagem só texto (text/plain, ASCII), pronta para o SMTP: o editor do Palette sempre manda também a versão HTML. */
function plainMessage({ from, to, subject, text }) {
  return [
    `From: ${from}`,
    `To: ${to}`,
    `Subject: ${subject}`,
    `Date: ${new Date().toUTCString().replace(/GMT$/, '+0000')}`,
    `Message-ID: <${crypto.randomUUID()}@palette.test>`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=us-ascii',
    'Content-Transfer-Encoding: 7bit',
    '',
    text,
    '',
  ].join('\r\n');
}

/**
 * Manda uma mensagem pronta pelo SMTPS do servidor de TESTE, confiando só no certificado dele (a impressão SHA-256 tem
 * de bater com a lida antes; sem isso a senha de teste não sai). Mesmo nodemailer do motor, já dependência do app.
 */
async function sendRaw({ host, port, pem, fingerprint, user, pass, from, to, raw }) {
  const nodemailer = require('nodemailer');
  const transport = nodemailer.createTransport({
    host,
    port,
    secure: true,
    auth: { user, pass },
    tls: {
      rejectUnauthorized: true,
      ca: [pem],
      allowPartialTrustChain: true,
      checkServerIdentity: (_host, cert) => (cert && fingerprint && cert.fingerprint256 === fingerprint ? undefined : new Error('certificado diferente do servidor de teste')),
    },
    name: 'smoke.palette.invalid', // nada do computador no EHLO
    logger: false,
    debug: false,
    disableFileAccess: true,
    disableUrlAccess: true,
    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 60000,
  });
  transport.on('error', () => {});
  try {
    return await transport.sendMail({ envelope: { from, to }, raw });
  } finally {
    transport.close();
  }
}

/** "<a@b>" e "a@b" comparam iguais (o parser pode devolver o Message-ID com ou sem os sinais). */
const bareId = (value) => String(value || '').trim().replace(/^<|>$/g, '');

async function smokeMail({ result, dir, manager, mail, win, shellJs, delay, shot, picker }) {
  result.checks = {};
  result.details = {};
  result.errors = {};
  result.timings = {};
  const checks = result.checks;
  const details = result.details;
  const ok = (key, value, detail) => {
    checks[key] = !!value;
    if (detail !== undefined) details[key] = detail;
    return !!value;
  };
  const step = async (name, fn) => {
    const started = Date.now();
    console.log('[smoke] e-mail:', name);
    try {
      await fn();
    } catch (e) {
      result.errors[name] = String((e && e.message) || e).slice(0, 300);
    }
    result.timings[name] = Date.now() - started;
  };
  const waitFor = async (fn, timeout = 8000, interval = 150) => {
    const until = Date.now() + timeout;
    for (;;) {
      let value;
      try {
        value = await fn();
      } catch {
        value = null;
      }
      if (value) return value;
      if (Date.now() >= until) return null;
      await delay(interval);
    }
  };
  const shellWait = (code, timeout = 6000) => waitFor(() => shellJs(code), timeout);
  const esc = () => shellJs(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`);

  const target = parseTarget(process.env.PALETTE_SMOKE_MAIL);
  const password = testPassword();
  if (!target) return void (result.errors.setup = 'PALETTE_SMOKE_MAIL inválido (host:imaps:imap:smtps:submission)');
  if (!password) return void (result.errors.setup = 'senha de teste ausente (PALETTE_SMOKE_MAIL_PASSWORD ou scripts/mail-test/test-users.json)');
  // O smoke cria e remove contas: só num perfil de teste explícito, nunca no perfil real do usuário
  if (!process.env.PALETTE_USER_DATA) return void (result.errors.setup = 'PALETTE_USER_DATA obrigatório no smoke do e-mail');
  details.target = target;
  const userData = app.getPath('userData');
  const callsLog = path.join(userData, 'calls.log');
  const logStart = fs.existsSync(callsLog) ? fs.statSync(callsLog).size : 0;

  // ---------- preparação: rastreador, links presos, arquivo para anexar ----------
  const opened = { external: [], paths: [] };
  const realOpenExternal = shell.openExternal;
  const realOpenPath = shell.openPath;
  let patched = false;
  try {
    shell.openExternal = async (url) => {
      opened.external.push(String(url));
    };
    shell.openPath = async (p) => {
      opened.paths.push(String(p));
      return '';
    };
    patched = shell.openExternal !== realOpenExternal && shell.openPath !== realOpenPath;
  } catch {
    patched = false;
  }
  ok('linksTrapped', patched); // sem isso o smoke não clica em "Abrir mesmo assim" nem em "Abrir" (não abre o navegador)

  let tracker = null;
  try {
    tracker = await startTracker();
  } catch (e) {
    result.errors.tracker = `rastreador em 127.0.0.1:${TRACKER_PORT}: ${e.message}`;
  }
  ok('trackerUp', !!tracker);

  const iconSource = [path.join(__dirname, '..', '..', 'build', 'icon.png'), path.join(process.resourcesPath || '', 'build', 'icon.png')].find((p) => fs.existsSync(p));
  const attachFile = path.join(dir, 'smoke-icon.png');
  if (iconSource) fs.copyFileSync(iconSource, attachFile);

  let id = null;
  let wc = null;
  const viewEvents = [];
  const view = {
    js: (code) => (wc && !wc.isDestroyed() ? wc.executeJavaScript(code, true).catch((e) => ({ __error: e.message })) : Promise.resolve(null)),
    state: () => view.js(`(() => { try { return window.__mailSmoke ? window.__mailSmoke.state() : null; } catch (e) { return { __error: e.message }; } })()`),
    click: (selector) => view.js(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e || e.disabled) return false; e.click(); return true; })()`),
    visible: (selector) => view.js(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return false; const r = e.getBoundingClientRect(); return !e.closest('[hidden]') && r.width > 0 && r.height > 0; })()`),
    text: (selector) => view.js(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); return e ? e.textContent : null; })()`),
    set: (selector, value) =>
      view.js(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return false; e.value = ${JSON.stringify(value)}; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`),
    key: (selector, key) => view.js(`(() => { const e = document.querySelector(${JSON.stringify(selector)}) || document.body; e.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(key)}, bubbles: true, cancelable: true })); return true; })()`),
  };
  /** mail.call(id, ...) normalizado: devolve o valor ou lança com error.code. */
  const engine = async (method, params = {}) => {
    const res = await mail.call(id, method, params);
    if (res && typeof res === 'object' && 'ok' in res && ('value' in res || 'error' in res)) {
      if (!res.ok) throw Object.assign(new Error(`${method}: ${(res.error && res.error.code) || '?'} ${(res.error && res.error.message) || ''}`), { code: res.error && res.error.code });
      return res.value;
    }
    return res;
  };
  const stateName = () => {
    const s = id ? mail.state(id) : null;
    return typeof s === 'string' ? s : s && s.state;
  };
  const unread = () => {
    const entry = id && manager.entries.get(id);
    return entry ? entry.unread : null;
  };
  const messageUid = async (subject, timeout = 10000) => {
    const hit = await waitFor(async () => {
      const s = await view.state();
      const m = s && Array.isArray(s.messages) && s.messages.find((x) => x.subject === subject);
      return m ? m.uid : null;
    }, timeout);
    return hit;
  };
  const findOnServer = async (folder, subject, timeout = 15000) =>
    waitFor(async () => {
      const found = await engine('search', { folder, query: subject, limit: 20 });
      return (found.messages || []).find((m) => m.subject === subject) || null;
    }, timeout, 700);
  const openMessage = async (uid) => {
    if (!uid) return false;
    await view.click(`.msg[data-uid="${uid}"]`);
    return !!(await waitFor(async () => {
      const s = await view.state();
      return s && s.openUid === uid && s.iframe;
    }, 10000));
  };
  const openFolder = async (folderPath) => {
    await view.click(`.folder[data-path=${JSON.stringify(folderPath)}]`);
    return !!(await waitFor(async () => {
      const s = await view.state();
      return s && s.folder === folderPath;
    }, 10000));
  };
  const action = (name) => view.click(`#reader-actions [data-action="${name}"]`);
  const composeOpen = async () => {
    const s = await view.state();
    return !!(s && s.composeOpen);
  };
  const setCompose = async (fields) => {
    for (const [name, value] of Object.entries(fields)) await view.set(`#compose [name="${name}"]`, value);
  };
  const sendCompose = async () => {
    await view.click('#compose-send');
    const closed = await waitFor(async () => !(await composeOpen()), 90000, 300);
    return { closed: !!closed, error: closed ? null : await view.text('#compose-error') };
  };
  /** Quantas mensagens com exatamente este assunto a pasta tem no servidor. */
  const countIn = async (folder, subject) => ((await engine('search', { folder, query: subject, limit: 20 })).messages || []).filter((m) => m.subject === subject).length;
  // Envio direto pelo motor (sem a tela): o smoke põe o prazo, como o main faz para a tela
  const self = [{ name: 'Ana Teste', address: 'ana@palette.test' }];
  const outgoing = (subject, messageId, text = 'Mensagem curta do smoke.') => ({ to: self, cc: [], bcc: [], subject, text, inReplyTo: null, references: [], attachments: [], forward: null, replyTo: null, ...(messageId ? { messageId } : {}) });
  const sendDirect = (message, deadline = Date.now() + 235000) => mail.call(id, 'send', { message, deadline });
  /** Message-ID que o editor aberto vai usar (gerado uma vez ao abrir; o mesmo em todo Enviar dele). */
  const composeMessageId = () => view.js(`(() => { try { return state.compose && typeof state.compose.messageId === 'string' ? state.compose.messageId : null; } catch (e) { return null; } })()`);
  /** Fecha o editor descartando o que foi escrito (confirma o "Descartar mensagem?"). */
  const discardCompose = async () => {
    await view.click('#compose-discard');
    if (await waitFor(() => view.visible('#confirm-ok'), 2000)) await view.click('#confirm-ok');
  };
  const seenToasts = async (into) => {
    const s = await view.state();
    for (const t of (s && s.toasts) || []) into.add(t);
    return s;
  };

  // Seletor do Palette (barra lateral): navega como o usuário até `targetDir` (Início › duplo clique pasta a pasta)
  const pickerGoTo = async (targetDir) => {
    const home = app.getPath('home');
    const rel = path.relative(home, targetDir);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return false;
    await shellJs(`[...document.querySelectorAll('.panel.picker .chip')].find((c) => c.textContent === 'Início').click()`);
    if (!(await shellWait(`document.querySelector('.picker-path').textContent === ${JSON.stringify(home)}`))) return false;
    let current = home;
    for (const segment of rel.split(path.sep)) {
      current = path.join(current, segment);
      const row = `'.picker-row[title=' + JSON.stringify(${JSON.stringify(segment)}) + ']'`;
      if (!(await shellWait(`!!document.querySelector(${row})`, 3000))) return false;
      await shellJs(`document.querySelector(${row}).dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
      if (!(await shellWait(`document.querySelector('.picker-path').textContent === ${JSON.stringify(current)}`))) return false;
    }
    return true;
  };

  // Clique de mouse de verdade (CDP) dentro do iframe sandboxed do corpo: o sendInputEvent não chega a ele
  const cdpClick = async (x, y) => {
    const dbg = wc.debugger;
    const mine = !dbg.isAttached();
    if (mine) dbg.attach('1.3');
    try {
      await dbg.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
      await dbg.sendCommand('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
      await dbg.sendCommand('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
    } finally {
      if (mine) {
        try {
          dbg.detach();
        } catch {}
      }
    }
  };

  // ---------- 0. Perfil de teste limpo de contas de e-mail de rodadas anteriores ----------
  await step('preparar', async () => {
    await esc();
    await shellWait('modal === null', 3000);
    for (const account of manager.accounts.filter((a) => a.service === 'mail')) await manager.remove(account.id);
    details.fingerprint = await serverFingerprint(target.host, target.imaps);
  });

  // ---------- 1. Formulário da barra: senha errada (bruno) e depois a conta da ana ----------
  const fill = (values) =>
    shellJs(`(() => {
      const set = (id, value) => {
        const e = document.getElementById(id);
        if (!e) return id;
        e.value = value;
        e.dispatchEvent(new Event(e.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
        return null;
      };
      return ${JSON.stringify(values)}.map(([id, value]) => set(id, value)).filter(Boolean);
    })()`);
  const submitForm = () => shellJs(`(() => { const e = document.getElementById('mail-email'); if (!e || !e.form) return false; e.form.requestSubmit(); return true; })()`);
  const visibleIn = (selector) => `(() => { const e = document.querySelector(${JSON.stringify(selector)}); return !!e && !e.hidden && !e.closest('[hidden]'); })()`;
  /** Espera o teste do formulário: cartão do certificado, erro, conta criada ou formulário fechado. */
  const formOutcome = (timeout = 45000) =>
    waitFor(async () => {
      const created = manager.accounts.find((a) => a.service === 'mail');
      if (created) return 'created';
      const s = await shellJs(`({ busy: (() => { const e = document.querySelector('.mail-status'); return !!e && !e.hidden; })(), cert: ${visibleIn('.mail-cert')} && !!document.getElementById('mail-trust'), error: ${visibleIn('.mail-error')}, open: !!(modal && modal.type === 'account') })`);
      if (!s || s.busy) return null;
      if (s.cert) return 'cert';
      if (s.error) return 'error';
      if (!s.open) return 'closed';
      return null;
    }, timeout, 250);
  const serverValues = (user) => [
    ['mail-imap-security', 'tls'],
    ['mail-imap-host', target.host],
    ['mail-imap-port', String(target.imaps)],
    ['mail-imap-user', user],
    ['mail-smtp-security', 'starttls'],
    ['mail-smtp-host', target.host],
    ['mail-smtp-port', String(target.submission)],
    ['mail-smtp-user', user],
  ];

  await step('formulário', async () => {
    await shellJs(`document.getElementById('add').click()`);
    ok('formOpens', await shellWait(`!!document.querySelector('.chip[data-service="mail"]')`));
    await shellJs(`document.querySelector('.chip[data-service="mail"]').click()`);
    ok('formMailFields', await shellWait(`!!document.getElementById('mail-email') && !!document.getElementById('mail-manual')`));
    // Configuração manual antes do endereço: nenhum campo perde o foco com um endereço válido, então a busca automática
    // (rede: autoconfig, Mozilla, DNS) não roda para palette.test
    await shellJs(`document.getElementById('mail-manual').click()`);
    const missing = await fill([...serverValues('bruno@palette.test'), ['mail-display', 'Bruno Teste'], ['mail-email', 'bruno@palette.test'], ['mail-password', 'senha-errada-do-smoke']]);
    ok('formFieldsFound', Array.isArray(missing) && !missing.length, missing);
    await delay(300);
    await shot('mail-form.png', win.webContents);
    await submitForm();
    let outcome = await formOutcome();
    details.firstOutcome = outcome;
    ok('certCardShown', outcome === 'cert');
    if (outcome === 'cert') {
      const card = await shellJs(`document.querySelector('.mail-cert').innerText`);
      details.certCard = String(card || '').replace(/\s+/g, ' ').slice(0, 400);
      // O cartão quebra a impressão em linhas de 8 bytes (legibilidade): compara sem os espaços e quebras
      ok('certCardFingerprint', !!details.fingerprint && String(card).replace(/\s+/g, '').includes(details.fingerprint), details.fingerprint);
      await shellJs(`(() => { const c = document.querySelector('.mail-cert'); if (c) c.scrollIntoView({ block: 'center' }); return true; })()`);
      await delay(500); // a captura pega o quadro já pintado com o cartão
      await shot('mail-cert.png', win.webContents);
      await shellJs(`document.getElementById('mail-trust').click()`);
      outcome = await formOutcome();
      if (outcome === 'cert') {
        // Certificados diferentes no IMAP e no SMTP viriam em dois cartões; o do servidor de teste é o mesmo
        await shellJs(`document.getElementById('mail-trust').click()`);
        outcome = await formOutcome();
      }
    }
    details.wrongPasswordOutcome = outcome;
    const errorText = outcome === 'error' ? await shellJs(`document.querySelector('.mail-error').innerText`) : null;
    ok('wrongPasswordRefused', outcome === 'error' && /recusad/i.test(String(errorText)), String(errorText || '').replace(/\s+/g, ' ').slice(0, 200));
    ok('wrongPasswordNoAccount', !manager.accounts.some((a) => a.service === 'mail'));
    // A pessoa corrige no mesmo formulário: outro endereço e a senha certa; o certificado já confiado continua valendo
    await fill([...serverValues('ana@palette.test'), ['mail-display', 'Ana Teste'], ['mail-email', 'ana@palette.test'], ['mail-password', password]]);
    await submitForm();
    for (let i = 0; i < 3; i++) {
      outcome = await formOutcome();
      if (outcome !== 'cert') break;
      await shellJs(`document.getElementById('mail-trust').click()`);
    }
    details.createOutcome = outcome;
    if (outcome === 'error') details.createError = String(await shellJs(`document.querySelector('.mail-error').innerText`)).slice(0, 200);
    const account = await waitFor(() => manager.accounts.find((a) => a.service === 'mail'), 10000);
    ok('accountCreated', !!account);
    if (!account) {
      await esc();
      return;
    }
    id = account.id;
    ok('formClosed', await shellWait('modal === null'));
    ok('nameDefaultsToEmail', account.name === 'ana@palette.test', account.name);
    const stored = manager.find(id);
    ok('pinsStored', !!(stored.mail && stored.mail.pins && stored.mail.pins.imap && stored.mail.pins.imap.fingerprint256 === details.fingerprint && /BEGIN CERTIFICATE/.test(stored.mail.pins.imap.pem || '')));
    ok('configStored', !!stored.mail && stored.mail.email === 'ana@palette.test' && stored.mail.imap.port === target.imaps && stored.mail.smtp.security === 'starttls' && stored.mail.displayName === 'Ana Teste', stored.mail && { imap: stored.mail.imap, smtp: stored.mail.smtp });
    ok('noPasswordInAccount', !JSON.stringify(stored).includes(password));
    ok('accountActive', manager.activeId === id);
  });
  if (!id) return finish();

  const entry = manager.entries.get(id);
  wc = entry && entry.view.webContents;
  if (wc) {
    // Registra os eventos que o main manda à tela (state, unread, changed, open…) sem mudar a entrega
    const realSend = wc.send.bind(wc);
    wc.send = (channel, ...args) => {
      if (channel === 'mail:event') viewEvents.push({ at: Date.now(), name: args[0], state: args[1] && args[1].state });
      return realSend(channel, ...args);
    };
  }

  // ---------- 2. Segredo cifrado, conexão, API da tela ----------
  const secretFile = path.join(userData, 'mail', `${id}.secret`);
  // Depois da checagem do cofre: antes dela o estado é 'unknown' e não diz se a senha vai para o disco
  const storage = typeof mail.secureStorageReady === 'function' ? await mail.secureStorageReady() : typeof mail.secureStorage === 'function' ? mail.secureStorage() : null;
  details.storage = storage;
  await step('segredo e conexão', async () => {
    if (storage && storage.memoryOnly) {
      // Linux sem chaveiro: a senha fica só na memória desta sessão; nada pode ir para o disco
      ok('secretNotOnDisk', !fs.existsSync(secretFile));
    } else {
      const raw = await waitFor(() => fs.existsSync(secretFile) && fs.readFileSync(secretFile), 8000);
      ok('secretFileWritten', !!raw && raw.length > 0);
      ok('secretFileEncrypted', !!raw && !raw.includes(Buffer.from(password)) && !raw.toString('latin1').includes(password));
      ok('secretFileMode0600', process.platform === 'win32' || (!!raw && (fs.statSync(secretFile).mode & 0o777) === 0o600));
    }
    ok('online', !!(await waitFor(() => stateName() === 'online', 40000, 300)), stateName());
    ok('viewLoaded', !!(await waitFor(async () => {
      const s = await view.state();
      return s && Array.isArray(s.folders) && s.folders.length > 0 && Array.isArray(s.messages) && s.messages.length > 0;
    }, 30000, 300)));
    const api = await view.js(`(() => ({ keys: Object.keys(window.mail || {}).sort(), require: typeof require, process: typeof process, ipc: typeof ipcRenderer }))()`);
    ok('viewApiNarrow', !!api && api.keys.join(',') === 'call,info,onEvent,openAttachment,openLink,pickFiles,saveAttachment,setPassword,setRemoteImages,updateIdentity' && api.require === 'undefined' && api.process === 'undefined' && api.ipc === 'undefined', api);
    const info = await view.js(`window.mail.info()`);
    ok('infoMatches', !!info && info.id === id && info.email === 'ana@palette.test' && info.displayName === 'Ana Teste' && (info.state && info.state.state) === 'online', info && { email: info.email, state: info.state, showSubject: info.showSubject });
    ok('infoNoSecrets', !!info && !JSON.stringify(info).includes(password) && !JSON.stringify(info).includes('BEGIN CERTIFICATE'));
  });

  // ---------- 3. Pastas em português, não lidas na barra, lista paginada ----------
  let folders = [];
  const pathOf = (special, fallback) => (folders.find((f) => f.special === special) || {}).path || fallback;
  await step('pastas e lista', async () => {
    const s = await view.state();
    folders = (s && s.folders) || [];
    const names = Object.fromEntries(folders.filter((f) => f.special).map((f) => [f.special, f.name]));
    details.folders = folders.map((f) => `${f.path}=${f.name}`);
    ok('foldersPortuguese', names.inbox === 'Entrada' && names.sent === 'Enviados' && names.drafts === 'Rascunhos' && names.trash === 'Lixeira' && names.junk === 'Spam' && names.archive === 'Arquivo', names);
    ok('foldersInboxFirst', !!folders[0] && folders[0].special === 'inbox');
    ok('foldersCustom', folders.some((f) => f.path === 'Clientes/2026'));
    // Mãe implícita (folders.implicitParents do manifest): título no painel (role=heading), nunca botão que abre e dá
    // "não existe"; a filha continua botão
    const pane = await view.js(`(() => ({
      titulos: Array.from(document.querySelectorAll('#folders .folder-group'), (n) => ({ texto: n.textContent.trim(), role: n.getAttribute('role') })),
      botaoMae: !!document.querySelector('#folders button.folder[data-path="Recibos & Notas"]'),
      filha: !!document.querySelector('#folders button.folder[data-path="Recibos & Notas/2026"]'),
    }))()`);
    details.folderGroups = pane;
    ok('foldersImplicitParentHeading', !!pane && pane.titulos.some((t) => t.texto === 'Recibos & Notas' && t.role === 'heading') && !pane.botaoMae && pane.filha, pane);
    ok('folderInboxUnseen', (folders.find((f) => f.special === 'inbox') || {}).unseen === FIXTURES.inbox.unseen);
    ok('badgeSeeded', !!(await waitFor(() => unread() === FIXTURES.inbox.unseen, 15000)), unread());
    const railBadge = await shellJs(`(() => { const b = document.querySelector('.acc[data-id="${id}"] .badge'); return b ? b.textContent : null; })()`);
    ok('railBadge', String(railBadge) === String(FIXTURES.inbox.unseen), railBadge);
    const firstCount = (s && s.messages && s.messages.length) || 0;
    details.firstPage = firstCount;
    ok('listFirstPage', firstCount > 0 && firstCount < FIXTURES.inbox.total && s.folder === 'INBOX');
    ok('listNewestFirst', !!s && s.messages[0] && s.messages[0].subject === FIXTURES.link, s && s.messages[0]);
    await shot('mail-list.png', wc);
    // Rolagem infinita: rolar a lista até o fim busca a página seguinte (nextCursor)
    const grew = await waitFor(async () => {
      await view.js(`(() => { const l = document.getElementById('list'); if (!l) return false; l.scrollTop = l.scrollHeight; l.dispatchEvent(new Event('scroll')); return true; })()`);
      const now = await view.state();
      return now && now.messages && now.messages.length > firstCount ? now.messages.length : null;
    }, 10000, 400);
    ok('listSecondPage', !!grew, grew);
    // Pelo motor: páginas sem repetição, do mais novo para o mais antigo
    const p1 = await engine('list', { folder: 'INBOX', limit: 50 });
    const p2 = await engine('list', { folder: 'INBOX', limit: 50, cursor: p1.nextCursor });
    const uids = [...p1.messages, ...p2.messages].map((m) => m.uid);
    ok('enginePagination', p1.total === FIXTURES.inbox.total && p1.messages.length === 50 && p2.messages.length === 50 && new Set(uids).size === 100 && uids.every((u, i) => i === 0 || uids[i - 1] > u), { total: p1.total, p1: p1.messages.length, p2: p2.messages.length });
  });

  // ---------- 3b. Pasta comum com mensagens: abre e lista (sem o estado de erro) e volta para a Entrada ----------
  await step('pasta comum', async () => {
    const target = FIXTURES.folder;
    ok('customFolderListed', folders.some((f) => f.path === target.path));
    const opened = await openFolder(target.path);
    const shown = opened
      ? await waitFor(async () => {
          const dom = await view.js(`(() => { const l = document.getElementById('list'); if (!l || l.getAttribute('aria-busy') === 'true') return null; return { rows: l.querySelectorAll('.msg:not(.skeleton)').length, error: !!l.querySelector('.list-state.error'), state: (l.querySelector('.list-state') || {}).textContent || '' }; })()`);
          return dom && (dom.rows > 0 || dom.error || dom.state) ? dom : null;
        }, 15000, 300)
      : null;
    details.customFolder = shown;
    const s = await view.state();
    ok('customFolderRows', !!shown && shown.rows === target.total && !shown.error && !!s && s.folder === target.path && s.messages.every((m) => target.subject.test(m.subject)), shown);
    await openFolder('INBOX');
    ok('customFolderBackToInbox', !!(await waitFor(async () => {
      const now = await view.state();
      return now && now.folder === 'INBOX' && !now.loading && now.messages.some((m) => m.subject === FIXTURES.link);
    }, 15000, 300)));
  });

  // ---------- 4. E-mail com rastreio: iframe isolado, nada sai antes de "Mostrar imagens", depois só imagens ----------
  let trackingUid = null;
  await step('rastreio', async () => {
    trackingUid = await messageUid(FIXTURES.tracking);
    const before = unread();
    if (tracker) tracker.reset();
    ok('trackingOpened', await openMessage(trackingUid));
    const s = await view.state();
    const frame = await view.js(`(() => { const f = document.querySelector('iframe#body-frame'); return f ? { sandbox: f.getAttribute('sandbox'), csp: f.getAttribute('csp'), referrer: f.getAttribute('referrerpolicy'), srcdoc: f.srcdoc || '' } : null; })()`);
    const tokens = String((frame && frame.sandbox) || '').split(/\s+/).filter(Boolean).sort();
    const reported = s && s.iframe ? String(s.iframe.sandbox || '').split(/\s+/).filter(Boolean).sort().join(' ') : null;
    ok('iframeSandbox', tokens.join(' ') === [...SANDBOX].sort().join(' ') && reported === tokens.join(' '), frame && frame.sandbox);
    const csp = cspDirectives((frame && frame.csp) || '');
    ok('iframeCsp', same(csp['default-src'], ["'none'"]) && same(csp['img-src'], ['data:']) && same(csp['base-uri'], ["'none'"]) && same(csp['form-action'], ["'none'"]) && !csp['script-src'], frame && frame.csp);
    ok('iframeNoReferrer', !!frame && frame.referrer === 'no-referrer');
    const srcdoc = (frame && frame.srcdoc) || '';
    const left = MUST_STRIP.filter((marker) => srcdoc.includes(marker));
    ok('srcdocSanitized', !!srcdoc && !left.length && !/<script/i.test(srcdoc) && !/\son[a-z]+\s*=/i.test(srcdoc) && !/http-equiv=["']?refresh/i.test(srcdoc), left);
    ok('srcdocCspMeta', /http-equiv=["']?Content-Security-Policy/i.test(srcdoc));
    ok('showImagesOffered', await view.visible('#show-images'));
    await delay(2500);
    ok('noHitsBeforeShowImages', !!tracker && tracker.total() === 0, tracker && { ...tracker.hits });
    details.blockedBeforeShow = typeof mail.blockedCount === 'function' ? mail.blockedCount(id) : null;
    ok('badgeDropsOnOpen', !!(await waitFor(() => unread() === before - 1, 8000)), { before, after: unread() });
    await shot('mail-message.png', wc);
    // "Mostrar imagens": só pedidos de imagem chegam ao rastreador
    await view.click('#show-images');
    await waitFor(() => tracker && tracker.hits.img, 6000);
    await delay(1500);
    const hits = tracker ? { ...tracker.hits } : {};
    details.hitsAfterShowImages = hits;
    ok('showImagesLoadsImages', !!hits.img);
    ok('showImagesOnlyImages', Object.keys(hits).every((name) => IMAGE_PATHS.has(name)), Object.keys(hits).filter((name) => !IMAGE_PATHS.has(name)));
    const after = await view.state();
    const relaxed = cspDirectives((after && after.iframe && after.iframe.csp) || '');
    ok('showImagesCsp', same(relaxed['img-src'], ['data:', 'https:', 'http:']) && same(relaxed['default-src'], ["'none'"]), after && after.iframe && after.iframe.csp);
    await shot('mail-images.png', wc);
    // Lida/não lida e estrela pelo leitor
    const seenNow = unread();
    await action('unread');
    ok('markUnreadRaisesBadge', !!(await waitFor(() => unread() === seenNow + 1, 8000)), unread());
    await action('unread');
    ok('markReadDropsBadge', !!(await waitFor(() => unread() === seenNow, 8000)), unread());
    await action('flag');
    ok('flagOnServer', !!(await waitFor(async () => ((await engine('list', { folder: 'INBOX', limit: 10 })).messages.find((m) => m.uid === trackingUid) || {}).flagged === true, 8000, 500)));
    await action('flag');
  });

  // ---------- 5. Texto latin1 sem charset; imagens voltam a ser bloqueadas ao trocar de mensagem ----------
  await step('latin1', async () => {
    const uid = await messageUid(FIXTURES.latin1);
    ok('latin1Opened', await openMessage(uid));
    const srcdoc = await view.js(`(document.querySelector('iframe#body-frame') || {}).srcdoc || ''`);
    ok('latin1Readable', String(srcdoc).includes(FIXTURES.latin1Text));
    const message = await engine('open', { folder: 'INBOX', uid, markSeen: false });
    ok('latin1Engine', String(message.text || '').includes(FIXTURES.latin1Text));
    if (tracker && trackingUid) {
      tracker.reset();
      // Sem memória por mensagem (§6): reaberta, volta bloqueada e oferece "Mostrar imagens" de novo
      const reopened = await openMessage(trackingUid);
      await delay(2500);
      const offered = await view.visible('#show-images');
      const s = await view.state();
      ok('imagesBlockedAgain', !!reopened && !!offered && tracker.total() === 0 && !!s && s.remoteImages === false, { reopened, hits: tracker.total(), offered, remoteImages: s && s.remoteImages });
    }
  });

  // ---------- 5b. Filtro de rede da sessão: porta fora do padrão (http://127.0.0.1:18080) também é bloqueada ----------
  await step('filtro de rede', async () => {
    if (!tracker) throw new Error('sem o rastreador');
    const entry = manager.entries.get(id);
    const ses = entry && entry.view && !entry.view.webContents.isDestroyed() ? entry.view.webContents.session : null;
    if (!ses) throw new Error('view da conta ausente');
    // Janela oculta na mesma sessão da conta: imagem e WebSocket para o rastreador numa página data:
    const page = (name) => `data:text/html;charset=utf-8,${encodeURIComponent(`<!doctype html><img src="http://127.0.0.1:${TRACKER_PORT}/t/${name}"><script>try { new WebSocket('ws://127.0.0.1:${TRACKER_PORT}/t/${name}-ws'); } catch (e) {}</script>`)}`;
    const load = async (inSession, name) => {
      const probe = new BrowserWindow({ show: false, width: 320, height: 240, webPreferences: { session: inSession, sandbox: true, contextIsolation: true, nodeIntegration: false } });
      try {
        await probe.loadURL(page(name)).catch(() => {});
        await delay(2000);
      } finally {
        if (!probe.isDestroyed()) probe.destroy();
      }
    };
    // Controle: numa sessão sem filtro (só memória) a mesma página chega ao rastreador — prova que a janela pede
    await load(session.fromPartition('palette-smoke-sem-filtro'), 'porta-controle');
    const control = { img: tracker.hits['porta-controle'] || 0, ws: tracker.hits['porta-controle-ws'] || 0 };
    ok('webRequestControlLoads', control.img > 0, control);
    const before = mail.blockedCount(id);
    await load(ses, 'porta-teste');
    const after = mail.blockedCount(id);
    const hits = { img: tracker.hits['porta-teste'] || 0, ws: tracker.hits['porta-teste-ws'] || 0 };
    ok('webRequestNonDefaultPort', !hits.img && !hits.ws && after > before, { hits, blocked: [before, after] });
  });

  // ---------- 6. Link enganoso: clique de verdade dentro do iframe ----------
  await step('link enganoso', async () => {
    const uid = await messageUid(FIXTURES.link);
    ok('linkOpened', await openMessage(uid));
    await delay(800);
    const rect = await view.js(`(() => { const f = document.querySelector('iframe#body-frame'); if (!f) return null; const r = f.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`);
    details.iframeRect = rect;
    if (!rect || rect.h < FIXTURES.linkBlock * 2) throw new Error('iframe do corpo ausente ou baixo demais para os dois links');
    const half = FIXTURES.linkBlock / 2;
    const modalShown = () => view.js(`(() => { const ok = document.getElementById('confirm-ok'); if (!ok) return null; const r = ok.getBoundingClientRect(); return r.width > 0 && !ok.closest('[hidden]') ? document.getElementById('modal-root').innerText || document.body.innerText : null; })()`);
    await cdpClick(Math.round(rect.x + 60), Math.round(rect.y + half));
    const text = await waitFor(modalShown, 5000);
    ok('deceptiveLinkModal', !!text && /golpe\.exemplo\.net/.test(text) && /banco\.exemplo\.com\.br/.test(text), String(text || '').replace(/\s+/g, ' ').slice(0, 200));
    await view.click('#confirm-cancel');
    await delay(500);
    ok('deceptiveLinkCanceled', opened.external.length === 0, [...opened.external]);
    if (patched && text) {
      await cdpClick(Math.round(rect.x + 60), Math.round(rect.y + half));
      if (await waitFor(modalShown, 5000)) await view.click('#confirm-ok');
      ok('deceptiveLinkOpensAfterConfirm', !!(await waitFor(() => opened.external.includes(FIXTURES.linkHref), 4000)), [...opened.external]);
      opened.external.length = 0;
      await cdpClick(Math.round(rect.x + 60), Math.round(rect.y + FIXTURES.linkBlock + half));
      const direct = await waitFor(() => opened.external.includes(FIXTURES.honestHref), 4000);
      ok('honestLinkOpensDirectly', !!direct && !(await modalShown()), [...opened.external]);
    }
  });

  // ---------- 7. Busca no servidor ----------
  await step('busca', async () => {
    const subject = FIXTURES.filler(7);
    await view.set('#search', 'enchimento 007');
    await view.key('#search', 'Enter');
    const found = await waitFor(async () => {
      const s = await view.state();
      return s && s.messages && s.messages.length === 1 && s.messages[0].subject === subject;
    }, 10000);
    ok('searchFinds', !!found, ((await view.state()) || {}).messages);
    await view.key('#search', 'Escape');
    ok('searchClears', !!(await waitFor(async () => {
      const s = await view.state();
      return s && s.messages && s.messages.length > 1;
    }, 10000)));
  });

  // ---------- 8. Anexos: chips, imagem inline, salvar (seletor do Palette) e abrir ----------
  let attachmentsUid = null;
  await step('anexos', async () => {
    attachmentsUid = await messageUid(FIXTURES.attachments);
    ok('attachmentsOpened', await openMessage(attachmentsUid));
    const chips = await view.js(`[...document.querySelectorAll('.attachment[data-id]')].map((a) => ({ text: a.textContent, save: !!a.querySelector('[data-action="save"]'), open: !!a.querySelector('[data-action="open"]') }))`);
    details.attachmentChips = chips;
    ok('attachmentChips', Array.isArray(chips) && Object.keys(FIXTURES.attachmentFiles).every((name) => chips.some((c) => c.text.includes(name) && c.save)));
    ok('attachmentOpenForSafeTypes', Array.isArray(chips) && chips.filter((c) => /relatorio\.pdf|grafico\.png/.test(c.text)).every((c) => c.open));
    const srcdoc = await view.js(`(document.querySelector('iframe#body-frame') || {}).srcdoc || ''`);
    ok('inlineImageAsData', /src=["']?data:image\/png/i.test(String(srcdoc)) && !/cid:logo/.test(String(srcdoc)));
    // Salvar: o seletor do Palette pergunta onde; o arquivo sai com o tamanho do anexo
    const saveTo = path.join(dir, 'relatorio-smoke.pdf');
    fs.rmSync(saveTo, { force: true });
    await view.js(`(() => { const a = [...document.querySelectorAll('.attachment[data-id]')].find((x) => x.textContent.includes('relatorio.pdf')); const b = a && a.querySelector('[data-action="save"]'); if (b) b.click(); return !!b; })()`);
    const dialog = await shellWait(`!!document.querySelector('.panel.picker input.input')`, 8000);
    ok('saveDialog', !!dialog);
    if (dialog) {
      details.saveSuggested = await shellJs(`document.querySelector('.panel.picker input.input').value`);
      ok('saveSuggestedName', details.saveSuggested === 'relatorio.pdf', details.saveSuggested);
      if (await pickerGoTo(dir)) {
        await shellJs(`(() => { const i = document.querySelector('.panel.picker input.input'); i.value = 'relatorio-smoke.pdf'; return true; })()`);
        await shellJs(`document.querySelector('.panel.picker .btn.primary').click()`);
      } else {
        await shellJs(`window.palette.pickerResult(${JSON.stringify(saveTo)})`);
        await esc();
      }
      await shellWait(`!document.querySelector('.panel.picker')`, 5000);
      const saved = await waitFor(() => fs.existsSync(saveTo) && fs.statSync(saveTo).size, 15000);
      ok('attachmentSaved', saved === FIXTURES.attachmentFiles['relatorio.pdf'] && fs.readFileSync(saveTo).subarray(0, 5).toString() === '%PDF-', saved);
    }
    // Abrir: arquivo temporário em userData/mail-tmp e shell.openPath (trocado por um registro no smoke)
    if (patched) {
      await view.js(`(() => { const a = [...document.querySelectorAll('.attachment[data-id]')].find((x) => x.textContent.includes('grafico.png')); const b = a && a.querySelector('[data-action="open"]'); if (b) b.click(); return !!b; })()`);
      const openedPath = await waitFor(() => opened.paths[0], 10000);
      ok('attachmentOpenTemp', !!openedPath && openedPath.startsWith(path.join(userData, 'mail-tmp')) && path.basename(openedPath) === 'grafico.png' && fs.existsSync(openedPath) && fs.statSync(openedPath).size === FIXTURES.attachmentFiles['grafico.png'], openedPath);
      // Cópia só leitura (como o Thunderbird): o editor pede "Salvar como" em vez de gravar num arquivo que some ao sair
      if (process.platform !== 'win32' && openedPath && fs.existsSync(openedPath)) {
        const mode = fs.statSync(openedPath).mode & 0o777;
        ok('attachmentOpenReadOnly', (mode & 0o222) === 0, mode.toString(8));
      }
    }
  });

  // ---------- 9. Identidade e senha pela tela ----------
  await step('identidade e senha', async () => {
    const identityField = async (selector) => {
      await view.click('#identity-btn');
      if (!(await waitFor(() => view.visible(selector), 4000))) return null;
      return view.js(`document.querySelector(${JSON.stringify(selector)}).value`);
    };
    // Editar conta pela barra (formulário de edição): só o nome do remetente muda — salva sem testar e a tela recebe
    await shellJs(`openModal({ type: 'account', id: ${JSON.stringify(id)} })`);
    const editOpen = await shellWait(`!!document.getElementById('mail-display') && !!document.getElementById('mail-email') && document.getElementById('mail-email').readOnly`, 5000);
    ok('editFormOpens', !!editOpen);
    if (editOpen) {
      await fill([['mail-display', 'Ana T.']]);
      await submitForm();
      ok('editFormSaves', !!(await shellWait('modal === null', 8000)) && !!(await waitFor(() => (manager.find(id).mail || {}).displayName === 'Ana T.', 5000)), (manager.find(id).mail || {}).displayName);
      ok('editKeepsServers', (manager.find(id).mail || {}).imap.port === target.imaps && !!(manager.find(id).mail.pins || {}).imap, manager.find(id).mail && manager.find(id).mail.imap);
      const shown = await waitFor(async () => ((await identityField('#identity-name')) === 'Ana T.' ? true : (await view.click('#identity-cancel'), null)), 6000, 300);
      ok('editReachesScreen', !!shown);
      await view.click('#identity-cancel');
      // Senha digitada de novo no formulário de edição: o teste reaproveita o certificado já confiado da conta (sem o
      // cartão "Certificado não confiável" outra vez) e a conta volta a conectar com a senha gravada
      await shellJs(`openModal({ type: 'account', id: ${JSON.stringify(id)} })`);
      if (await shellWait(`!!document.getElementById('mail-password')`, 5000)) {
        await fill([['mail-password', password]]);
        await submitForm();
        const outcome = await waitFor(async () => {
          const s = await shellJs(`({ cert: ${visibleIn('.mail-cert')}, error: ${visibleIn('.mail-error')}, open: !!(modal && modal.type === 'account') })`);
          if (!s) return null;
          if (s.cert) return 'cert';
          if (s.error) return 'error';
          return s.open ? null : 'saved';
        }, 45000, 250);
        ok('editPasswordKeepsTrust', outcome === 'saved', outcome);
        if (outcome !== 'saved') {
          await esc();
          await shellWait('modal === null', 3000);
        }
        ok('onlineAfterEditPassword', !!(await waitFor(() => stateName() === 'online', 30000, 300)), stateName());
      }
    }
    // Nome e assinatura pela engrenagem da tela
    const before = await identityField('#identity-name');
    ok('identityModalOpens', before !== null);
    await view.set('#identity-name', 'Ana Teste');
    await view.set('#identity-signature', 'Equipe Palette (smoke)');
    await view.click('#identity-save');
    await waitFor(async () => !(await view.visible('#identity-save')), 5000);
    const account = await waitFor(() => {
      const a = manager.find(id);
      return a && a.mail && a.mail.signature === 'Equipe Palette (smoke)' && a.mail.displayName === 'Ana Teste' ? a : null;
    }, 5000);
    ok('identityUpdated', !!account, manager.find(id).mail && { displayName: manager.find(id).mail.displayName, signature: manager.find(id).mail.signature });
    const wrong = await view.js(`window.mail.setPassword({ password: 'senha-errada-do-smoke' })`);
    ok('setPasswordRejectsWrong', !!wrong && wrong.ok === false && !!wrong.error && wrong.error.code === 'auth', wrong);
    const right = await view.js(`window.mail.setPassword({ password: ${JSON.stringify(password)} })`);
    ok('setPasswordAcceptsRight', !!right && right.ok === true, right && { ok: right.ok, error: right.error && right.error.code });
    ok('onlineAfterSetPassword', !!(await waitFor(() => stateName() === 'online', 30000, 300)), stateName());
  });

  // ---------- 9b. O mesmo endereço não entra duas vezes (com outra caixa): teste, criação direta e formulário ----------
  await step('conta repetida', async () => {
    const mailCount = () => manager.accounts.filter((a) => a.service === 'mail').length;
    const before = mailCount();
    const known = new Set(manager.accounts.map((a) => a.id));
    // Barra desatualizada ou erro no main: o que tiver sido criado sai (o resto do smoke conta com uma conta só)
    const dropExtras = async () => {
      for (const a of manager.accounts.filter((x) => x.service === 'mail' && !known.has(x.id))) await manager.remove(a.id);
    };
    const stored = manager.find(id).mail;
    const server = (s) => ({ host: s.host, port: s.port, security: s.security, user: s.user });
    const config = { email: 'ANA@palette.test', displayName: 'Ana Teste', signature: '', imap: server(stored.imap), smtp: server(stored.smtp), provider: null };
    try {
      // Teste do formulário (main): recusa antes de falar com o servidor
      const tested = await shellJs(`window.palette.mailTest(${JSON.stringify({ mail: config, password })})`);
      ok('duplicateAccountTestRefused', !!tested && tested.duplicate === true && tested.existingId === id && /já está no Palette/.test(String(tested.imap && tested.imap.error && tested.imap.error.message)), tested && { duplicate: tested.duplicate, existing: tested.existingId === id, imap: tested.imap && tested.imap.error });
      // Criação direta (shell:add): o main segura uma barra desatualizada
      const added = await shellJs(`window.palette.add(${JSON.stringify({ service: 'mail', name: '', mail: config, password })})`);
      ok('duplicateAccountMainRefused', added === null && mailCount() === before, { added: added === null ? null : typeof added, count: mailCount() });
      await dropExtras();
      // Formulário de conta nova: o aviso que a pessoa vê, com o botão que abre a conta que já existe
      await esc();
      await shellWait('modal === null', 3000);
      await shellJs(`document.getElementById('add').click()`);
      if (!(await shellWait(`!!document.querySelector('.chip[data-service="mail"]')`))) throw new Error('formulário de conta nova não abriu');
      await shellJs(`document.querySelector('.chip[data-service="mail"]').click()`);
      if (!(await shellWait(`!!document.getElementById('mail-email') && !!document.getElementById('mail-manual')`))) throw new Error('campos do e-mail ausentes');
      await shellJs(`document.getElementById('mail-manual').click()`); // servidores à mão: nenhuma busca automática
      await fill([...serverValues('ana@palette.test'), ['mail-display', 'Ana Teste'], ['mail-email', 'ANA@palette.test'], ['mail-password', password]]);
      await submitForm();
      const outcome = await waitFor(async () => {
        if (mailCount() > before) return 'created';
        const s = await shellJs(`({ busy: (() => { const e = document.querySelector('.mail-status'); return !!e && !e.hidden; })(), cert: ${visibleIn('.mail-cert')} && !!document.getElementById('mail-trust'), error: ${visibleIn('.mail-error')}, open: !!(modal && modal.type === 'account') })`);
        if (!s || s.busy) return null;
        if (s.cert) return 'cert';
        if (s.error) return 'error';
        if (!s.open) return 'closed';
        return null;
      }, 30000, 200);
      const errorText = outcome === 'error' ? String(await shellJs(`document.querySelector('.mail-error').innerText`)) : '';
      ok('duplicateAccountFormRefused', outcome === 'error' && /já está no Palette/.test(errorText) && mailCount() === before, { outcome, error: errorText.replace(/\s+/g, ' ').slice(0, 200), count: mailCount() });
      if (outcome === 'error') {
        await shot('mail-duplicate.png', win.webContents);
        const clicked = await shellJs(`(() => { const b = [...document.querySelectorAll('.mail-error button')].find((x) => /Abrir a conta/.test(x.textContent)); if (!b) return false; b.click(); return true; })()`);
        ok('duplicateAccountOpenButton', clicked === true && !!(await shellWait('modal === null', 5000)) && manager.activeId === id, { clicked, active: manager.activeId === id });
      }
    } finally {
      await esc();
      await shellWait('modal === null', 3000);
      await dropExtras();
    }
  });

  // ---------- 9c. Senha do SMTP separada: guardada como booleano, marcada no formulário, limpa e aviso do envio ----------
  await step('senha do SMTP', async () => {
    const summary = () => (manager.list().find((a) => a.id === id) || {}).mail || {};
    const editFormSmtp = async () => {
      // A barra recebe o estado com até 50 ms de atraso (rajadas viram um envio): o formulário lê o booleano dela
      const want = summary().smtpSeparate === true;
      await shellWait(`(() => { const a = state.accounts.find((x) => x.id === ${JSON.stringify(id)}); return !!a && !!a.mail && a.mail.smtpSeparate === ${want}; })()`, 3000);
      await shellJs(`openModal({ type: 'account', id: ${JSON.stringify(id)} })`);
      try {
        if (!(await shellWait(`!!document.getElementById('mail-smtp-different')`, 5000))) return null;
        // shown: o campo da senha do SMTP aparece sem clicar em nada (offsetParent null = algum pai com display none,
        // como a configuração manual ainda fechada)
        return await shellJs(
          `({ checked: document.getElementById('mail-smtp-different').checked, field: ${visibleIn('#mail-smtp-password')}, shown: (() => { const e = document.getElementById('mail-smtp-password'); return !!e && e.offsetParent !== null; })() })`,
        );
      } finally {
        await esc();
        await shellWait('modal === null', 3000);
      }
    };
    // Senha de SMTP separada de verdade (o servidor de teste tem uma senha só por usuário: grava direto no cofre, sem
    // teste) e a conta religada: o palette.json passa a guardar só o booleano. A mesma senha nos dois campos não conta
    // como separada (o cofre a descarta)
    const same = await view.js(`window.mail.setPassword(${JSON.stringify({ password, smtpPassword: password })})`);
    const notFlagged = !!same && same.ok === true && summary().smtpSeparate === false;
    await waitFor(() => stateName() === 'online', 30000, 300);
    await mail.secrets.save(id, { password, smtpPassword: `${password}-smtp-smoke` });
    await mail.onAccountUpdated(id, { mail: true });
    const flagged = await waitFor(() => summary().smtpSeparate === true, 8000);
    ok('smtpSeparateSummary', notFlagged && !!flagged, { same: same && same.ok, sameFlag: notFlagged, smtpSeparate: summary().smtpSeparate });
    await waitFor(() => stateName() === 'online', 30000, 300);
    const ticked = await editFormSmtp();
    ok('editFormSmtpPreTicked', !!ticked && ticked.checked === true, ticked);
    // A caixa marcada vem com o campo à vista: a configuração manual já abre na edição dessa conta
    ok('editFormSmtpVisible', !!ticked && ticked.checked === true && ticked.shown === true, ticked);
    // Edição com "a mesma senha" (caixa desmarcada): a separada é descartada no segredo e no booleano
    const updated = await shellJs(`window.palette.update(${JSON.stringify(id)}, ${JSON.stringify({ password, smtpSame: true })})`);
    const cleared = await waitFor(async () => {
      const secret = await mail.secrets.load(id).catch(() => null);
      return summary().smtpSeparate === false && !!secret && !!secret.password && !secret.smtpPassword;
    }, 8000, 300);
    ok('smtpSameClears', updated === true && !!cleared, { updated, smtpSeparate: summary().smtpSeparate });
    await waitFor(() => stateName() === 'online', 30000, 300);
    const unticked = await editFormSmtp();
    ok('editFormSmtpUnticked', !!unticked && unticked.checked === false, unticked);
    // SMTP fora do ar (porta 1): a senha vale pelo IMAP e volta com o aviso do envio
    const smtpBefore = { ...manager.find(id).mail.smtp };
    let warned = null;
    manager.updateMail(id, { smtp: { ...smtpBefore, port: 1 } });
    try {
      warned = await view.js(`window.mail.setPassword(${JSON.stringify({ password })})`);
    } finally {
      manager.updateMail(id, { smtp: smtpBefore });
      await mail.onAccountUpdated(id, { mail: true });
    }
    ok('setPasswordSmtpWarning', !!warned && warned.ok === true && !!warned.smtpWarning && warned.smtpWarning.code === 'connect' && !('detail' in warned.smtpWarning), warned && { ok: warned.ok, warning: warned.smtpWarning && warned.smtpWarning.code, error: warned.error && warned.error.code });
    ok('smtpRestored', (manager.find(id).mail || {}).smtp.port === target.submission && summary().smtpSeparate === false, (manager.find(id).mail || {}).smtp);
    ok('onlineAfterSmtpChecks', !!(await waitFor(() => stateName() === 'online', 30000, 300)), stateName());
  });

  // ---------- 9d. Campo "Senha do SMTP" da tela: abre pelo aviso de senha, não guarda a senha da conta, manda só a do envio ----------
  await step('campo da senha do SMTP', async () => {
    const summary = () => (manager.list().find((a) => a.id === id) || {}).mail || {};
    const smtpBefore = { ...manager.find(id).mail.smtp };
    const rowOpen = () => view.visible('#smtp-password-input');
    // Aviso fixo "Recebimento ok; o envio falhou" na tela (os que estão saindo não contam)
    const staleToast = async () => ((((await view.state()) || {}).toasts) || []).some((t) => /o envio falhou/.test(t));
    const rowReady = () => view.js(`(() => { const b = document.getElementById('smtp-password-save'); const i = document.getElementById('smtp-password-input'); return !!b && !!i && !b.disabled && !i.disabled; })()`);
    let spying = false;
    let spied = null;
    let engineSynced = false; // o setPassword que deu certo já religou a conta com o SMTP de volta
    try {
      // Usuário de SMTP que o servidor de teste não conhece: o recebimento vale e o envio volta 'auth' → o campo abre
      manager.updateMail(id, { smtp: { ...smtpBefore, user: 'ninguem@palette.test' } });
      // Pelo aviso "Senha recusada" de verdade: o estado 'auth' é posto só na tela (a conta segue no ar no main); a pessoa
      // digita a senha da conta e clica em Entrar — o setPassword real testa, grava e devolve o aviso do envio
      await view.js(`setConn({ state: 'auth', message: 'O servidor recusou a senha.' })`);
      const bannerShown = await waitFor(() => view.visible('#password-input'), 4000);
      if (bannerShown) {
        await view.set('#password-input', password);
        await view.click('#password-save');
      }
      const rowShown = bannerShown && (await waitFor(rowOpen, 45000, 300));
      details.smtpRowOpened = !!rowShown;
      if (!rowShown) {
        // As duas conferências ficam gravadas (false) mesmo assim: o resumo mostra a falha, não uma ausência
        const why = bannerShown ? 'o campo da senha do SMTP não abriu' : 'o aviso de senha recusada não apareceu';
        ok('smtpRowNoSecret', false, why);
        ok('smtpOnlyPassword', false, why);
        ok('smtpToastCleared', false, why);
        return;
      }
      await shot('mail-smtp-row.png', wc);
      // Nada na tela guarda a senha da conta: o estado do campo, os campos digitáveis e o estado da tela
      const held = await view.js(`(() => {
        const pw = ${JSON.stringify(password)};
        const row = typeof smtpFix === 'undefined' ? undefined : smtpFix;
        let inState = false;
        for (const value of Object.values(state)) {
          try {
            if (JSON.stringify(value || null).includes(pw)) inState = true;
          } catch {}
        }
        return {
          keys: row && typeof row === 'object' ? Object.keys(row) : null,
          inRow: JSON.stringify(row === undefined ? null : row).includes(pw),
          inInputs: [...document.querySelectorAll('input, textarea')].some((i) => i.value === pw),
          inState,
        };
      })()`);
      // O pedido do campo: um espião só desta view (webContents.ipc vem antes do ipcMain) responde sem gravar nada e
      // registra só o formato do pedido — a senha nunca vai para os detalhes
      if (wc && wc.ipc && typeof wc.ipc.handle === 'function') {
        wc.ipc.handle('mail:set-password', (_event, p) => {
          const o = p && typeof p === 'object' ? p : {};
          spied = { keys: Object.keys(o).sort(), accountPassword: typeof o.password === 'string' && o.password.length > 0, smtpTyped: o.smtpPassword === password };
          return { ok: false, error: { code: 'invalid', message: 'Conferência do smoke: nada foi gravado.' } };
        });
        spying = true;
        await view.set('#smtp-password-input', password);
        await view.click('#smtp-password-save');
        await waitFor(() => spied, 8000, 100);
        wc.ipc.removeHandler('mail:set-password');
        spying = false;
      }
      const requestOnlySmtp = !!spied && !spied.accountPassword && spied.smtpTyped && spied.keys.every((k) => k === 'password' || k === 'smtpPassword');
      ok(
        'smtpRowNoSecret',
        !!held && Array.isArray(held.keys) && held.keys.length === 1 && held.keys[0] === 'open' && !held.inRow && !held.inInputs && !held.inState && requestOnlySmtp,
        { held, request: spied || (spying ? 'sem pedido' : 'espião indisponível') },
      );

      // A senha certa só para o envio (usuário do SMTP de volta): o main testa com a senha da conta que ele guardou,
      // o campo fecha e avisa "Senha do envio salva"
      manager.updateMail(id, { smtp: smtpBefore });
      const ready = await waitFor(rowReady, 8000, 100);
      const toasts = new Set();
      let closed = null;
      // O aviso fixo do Entrar lá de cima ("Recebimento ok; o envio falhou") ainda está na tela antes de salvar
      const staleBefore = await staleToast();
      if (ready) {
        await view.set('#smtp-password-input', password);
        await view.click('#smtp-password-save');
        closed = await waitFor(async () => (await seenToasts(toasts), !(await rowOpen())), 45000, 300);
        await waitFor(async () => (await seenToasts(toasts), [...toasts].some((t) => /Senha do envio salva/.test(t))), 2000, 150);
      }
      const rowError = closed ? null : await view.text('#smtp-banner .banner-error');
      const secret = await mail.secrets.load(id).catch(() => null);
      const saved = [...toasts].some((t) => /Senha do envio salva/.test(t));
      const accountKept = !!secret && secret.password === password;
      engineSynced = !!closed && saved;
      ok('smtpOnlyPassword', !!ready && !!closed && saved && accountKept && summary().smtpSeparate === false, {
        ready: !!ready,
        closed: !!closed,
        saved,
        accountKept,
        smtpSeparate: summary().smtpSeparate,
        error: rowError ? String(rowError).slice(0, 200) : null,
      });
      // O envio voltou a valer: o aviso fixo "o envio falhou" sai sozinho, junto com o campo (o smoke não fecha nada)
      const cleared = !!closed && saved && !!(await waitFor(async () => !(await staleToast()), 3000, 150));
      ok('smtpToastCleared', staleBefore && cleared, { before: staleBefore, cleared, closed: !!closed, saved });
    } finally {
      if (spying) {
        try {
          wc.ipc.removeHandler('mail:set-password');
        } catch {}
      }
      // O motor pode ter ficado com o usuário de SMTP errado (o Entrar religou a conta com ele): as etapas de envio
      // precisam do certo
      if (!engineSynced && manager.find(id)) {
        manager.updateMail(id, { smtp: smtpBefore });
        await mail.onAccountUpdated(id, { mail: true });
      }
      // Campo fora da tela para as próximas etapas (no caminho certo ele já fechou sozinho). O aviso fixo "o envio falhou"
      // não é fechado pelo smoke: smtpToastCleared confere que ele sai sozinho. Só sobra se a etapa parou antes da
      // conferência ou ela falhou — aí sai pelo X (fica em details.smtpToastLeftover), para não cobrir a captura do editor
      await view.js(`(() => { if (typeof closeSmtpRow === 'function' && smtpFix) closeSmtpRow(); return true; })()`);
      const leftover = await view.js(`(() => { let n = 0; for (const t of document.querySelectorAll('#toasts .toast.sticky:not(.leaving)')) if (/o envio falhou/.test(t.textContent)) { n++; const x = t.querySelector('.toast-x'); if (x) x.click(); } return n; })()`);
      if (leftover) details.smtpToastLeftover = leftover;
      details.onlineAfterSmtpRow = !!(await waitFor(() => stateName() === 'online', 30000, 300));
      // A tela volta a mostrar o estado do main (o 'auth' de cima foi posto só nela)
      const s = await view.state();
      if (s && s.banner && details.onlineAfterSmtpRow) await view.js(`setConn(${JSON.stringify(mail.state(id))})`);
      // Os avisos desta etapa ("Senha do envio salva", o fixo saindo) somem antes da próxima: a captura do editor
      // (mail-compose.png) não pode pegá-los por cima do cabeçalho
      await waitFor(async () => (await view.js(`document.querySelectorAll('#toasts .toast').length`)) === 0, 5000, 150);
    }
  });

  // ---------- 10. Escrever para si mesma com anexo: chega pelo IDLE, notifica, fica em Enviados ----------
  const sentSubject = `Smoke do Palette ${Date.now().toString(36)}`;
  const stamp = Date.now().toString(36);
  // Assuntos das conferências de envio (ASCII e únicos: a busca no servidor conta as cópias de cada um)
  const SUBJECTS = {
    quick: `Palette smoke rapido ${stamp}`,
    late: `Palette smoke prazo ${stamp}`,
    dup: `Palette smoke reenvio ${stamp}`,
    copy: `Palette smoke copia ${stamp}`,
    large: `Palette smoke texto grande ${stamp}`,
    uncertain: `Palette smoke incerto ${stamp}`,
  };
  let receivedUid = null;
  await step('escrever', async () => {
    await view.click('#compose-btn');
    ok('composeOpens', !!(await waitFor(composeOpen, 5000)));
    const body = await view.js(`(document.querySelector('#compose [name="body"]') || {}).value || ''`);
    details.composeSignature = /Equipe Palette \(smoke\)/.test(body) ? 'atualizada' : /-- \n/.test(body) ? 'antiga' : 'nenhuma';
    ok('composeSignature', /(^|\n)-- \nEquipe Palette \(smoke\)/.test(body), details.composeSignature);
    await setCompose({ to: 'Ana Teste <ana@palette.test>', subject: sentSubject, body: `Olá, Ana!\n\nMensagem do smoke com anexo.\n\n${body}` });
    await view.click('#compose-attach');
    const dialog = await shellWait(`!!document.querySelector('.panel.picker')`, 8000);
    ok('attachDialog', !!dialog);
    if (dialog) {
      if (await pickerGoTo(dir)) {
        await shellJs(`document.querySelector('.picker-row[title="smoke-icon.png"]').click()`);
        await shellJs(`document.querySelector('.panel.picker .btn.primary').click()`);
      } else {
        await shellJs(`window.palette.pickerResult(${JSON.stringify([attachFile])})`);
        await esc();
      }
      await shellWait(`!document.querySelector('.panel.picker')`, 5000);
    }
    ok('attachmentChipInCompose', !!(await waitFor(async () => String(await view.text('#compose-files')).includes('smoke-icon.png'), 6000)));
    await shot('mail-compose.png', wc);
    const notifiedBefore = (mail.notified || []).length;
    // Com um diálogo aberto a conta não está "na tela" e a notificação de e-mail novo sai. Abre logo depois do clique e
    // fica aberto até a notificação: a mensagem chega pelo IDLE logo depois do SMTP (a cópia em Enviados vem depois)
    await view.click('#compose-send');
    await shellJs(`document.getElementById('settings').click()`);
    const closed = await waitFor(async () => !(await composeOpen()), 90000, 300);
    ok('composeSent', !!closed, closed ? undefined : await view.text('#compose-error'));
    const notice = await waitFor(() => (mail.notified || []).slice(notifiedBefore).find((n) => JSON.stringify(n).includes(sentSubject)), 30000, 300);
    ok('notificationShown', !!notice, notice && { title: notice.title, body: notice.body });
    ok('notificationTitle', !!notice && /^Ana Teste · ana@palette\.test$/.test(String(notice.title)), notice && notice.title);
    await esc();
    await shellWait('modal === null', 3000);
    receivedUid = await messageUid(sentSubject, 15000);
    ok('arrivesInInbox', !!receivedUid);
    ok('changedEventToView', viewEvents.some((e) => e.name === 'changed'));
    if (receivedUid) {
      const message = await engine('open', { folder: 'INBOX', uid: receivedUid, markSeen: false });
      const att = (message.attachments || []).find((a) => a.filename === 'smoke-icon.png');
      ok('attachmentArrives', !!att && att.size === fs.statSync(attachFile).size, att && att.size);
      ok('fromDisplayName', !!message.from && message.from.name === 'Ana Teste' && message.from.address === 'ana@palette.test', message.from);
    }
    const sentCopy = await findOnServer(pathOf('sent', 'Sent'), sentSubject, 20000);
    ok('sentCopy', !!sentCopy);
    ok('sentSavedRemembered', !!(await waitFor(() => (manager.find(id).mail || {}).sentSaved === false, 10000)), (manager.find(id).mail || {}).sentSaved);
    // Clique na notificação: traz a conta e abre a mensagem (quando o registro do smoke guarda o clique)
    const click = notice && ['onClick', 'click', 'onclick'].map((k) => notice[k]).find((f) => typeof f === 'function');
    if (click) {
      await click();
      ok('notificationClickOpens', !!(await waitFor(async () => ((await view.state()) || {}).openUid === receivedUid, 8000)));
    }
  });

  // ---------- 11. Responder (\Answered) e encaminhar com os anexos do original ----------
  await step('responder', async () => {
    if (!receivedUid) throw new Error('sem a mensagem recebida');
    await openFolder('INBOX');
    ok('replyOpened', await openMessage(receivedUid));
    await action('reply');
    ok('replyCompose', !!(await waitFor(composeOpen, 5000)));
    const fields = await view.js(`({ to: document.querySelector('#compose [name="to"]').value, subject: document.querySelector('#compose [name="subject"]').value, body: document.querySelector('#compose [name="body"]').value })`);
    ok('replyPrefilled', !!fields && /ana@palette\.test/.test(fields.to) && fields.subject === `Re: ${sentSubject}` && /escreveu:/.test(fields.body) && /^> /m.test(fields.body), fields && { to: fields.to, subject: fields.subject });
    await setCompose({ body: `Resposta do smoke.\n${fields ? fields.body : ''}` });
    const sent = await sendCompose();
    ok('replySent', sent.closed, sent.error);
    ok('replyAnswered', !!(await waitFor(async () => ((await engine('list', { folder: 'INBOX', limit: 20 })).messages.find((m) => m.uid === receivedUid) || {}).answered === true, 15000, 700)));
    const reply = await findOnServer('INBOX', `Re: ${sentSubject}`, 20000);
    ok('replyArrives', !!reply);
  });
  await step('encaminhar', async () => {
    if (!attachmentsUid) throw new Error('sem a mensagem com anexos');
    ok('forwardOpened', await openMessage(attachmentsUid));
    await action('forward');
    ok('forwardCompose', !!(await waitFor(composeOpen, 5000)));
    const subject = await view.js(`document.querySelector('#compose [name="subject"]').value`);
    ok('forwardSubject', subject === `Enc: ${FIXTURES.attachments}`, subject);
    const forwardSubject = `Enc: ${FIXTURES.attachments} (${Date.now().toString(36)})`;
    await setCompose({ to: 'ana@palette.test', subject: forwardSubject });
    const sent = await sendCompose();
    ok('forwardSent', sent.closed, sent.error);
    const arrived = await findOnServer('INBOX', forwardSubject, 25000);
    const message = arrived ? await engine('open', { folder: 'INBOX', uid: arrived.uid, markSeen: false }) : null;
    const names = message ? (message.attachments || []).filter((a) => !a.inline).map((a) => `${a.filename}:${a.size}`) : [];
    ok('forwardAttachments', Object.entries(FIXTURES.attachmentFiles).every(([name, size]) => names.includes(`${name}:${size}`)), names);
  });

  // ---------- 12. Arquivar, Spam e de volta, apagar (Lixeira) e apagar de vez com confirmação ----------
  await step('mover e apagar', async () => {
    await openFolder('INBOX');
    const archive = pathOf('archive', 'Archive');
    const junk = pathOf('junk', 'Junk');
    const trash = pathOf('trash', 'Trash');
    const [a, j, d] = [120, 119, 118].map(FIXTURES.filler);
    if (await openMessage(await messageUid(a))) await action('archive');
    ok('archived', !!(await findOnServer(archive, a)));
    ok('archivedLeavesList', !!(await waitFor(async () => !((await view.state()) || { messages: [] }).messages.some((m) => m.subject === a), 8000)));
    if (await openMessage(await messageUid(j))) await action('junk');
    ok('movedToJunk', !!(await findOnServer(junk, j)));
    if (await openFolder(junk)) {
      if (await openMessage(await messageUid(j))) await action('junk'); // na pasta Spam o botão é "Não é spam"
    }
    ok('notJunkBackToInbox', !!(await findOnServer('INBOX', j)));
    await openFolder('INBOX');
    if (await openMessage(await messageUid(d))) await action('delete');
    ok('deletedToTrash', !!(await findOnServer(trash, d)));
    if (await openFolder(trash)) {
      const uid = await messageUid(d);
      if (await openMessage(uid)) {
        await action('deleteForever');
        const asked = await waitFor(() => view.visible('#confirm-ok'), 4000);
        ok('deleteForeverAsks', !!asked);
        await view.click('#confirm-cancel');
        await delay(800);
        ok('deleteForeverCancelKeeps', !!(await findOnServer(trash, d, 3000)));
        await action('deleteForever');
        if (await waitFor(() => view.visible('#confirm-ok'), 4000)) await view.click('#confirm-ok');
        ok('deletedForever', !!(await waitFor(async () => !(await engine('search', { folder: trash, query: d })).messages.some((m) => m.subject === d), 10000, 700)));
      }
    }
    await openFolder('INBOX');
  });

  // ---------- 12b. Envio: responde antes da cópia, reenvio do mesmo Message-ID, prazo do main e Message-ID inválido ----------
  await step('reenvio e prazo', async () => {
    const sentPath = pathOf('sent', 'Sent');
    // Responde assim que o SMTP aceita: a cópia em Enviados é gravada depois, em segundo plano
    const M1 = `<smoke-${stamp}-1@palette.test>`;
    const first = await sendDirect(outgoing(SUBJECTS.quick, M1));
    const v1 = (first && first.ok && first.value) || {};
    ok('sendReturnsBeforeCopy', !!first && first.ok === true && v1.savedToSent === null && v1.sentSaved === false && !v1.duplicate && bareId(v1.messageId) === bareId(M1), first && (first.ok ? { savedToSent: v1.savedToSent, sentSaved: v1.sentSaved, duplicate: v1.duplicate } : first.error));
    ok('sentCopyBackground', !!(await findOnServer(sentPath, SUBJECTS.quick, 20000)));
    // O mesmo Message-ID de novo (confirmação perdida e Enviar outra vez): já saiu, não sai de novo
    const again = await sendDirect(outgoing(SUBJECTS.quick, M1));
    const arrived = await findOnServer('INBOX', SUBJECTS.quick, 20000);
    if (arrived) await delay(4000);
    const copies = arrived ? await countIn('INBOX', SUBJECTS.quick) : 0;
    ok('sendDuplicateRefused', !!again && again.ok === true && !!again.value && again.value.duplicate === true && copies === 1, { duplicate: again && again.value && again.value.duplicate, error: again && again.error && again.error.code, copies });
    // Prazo do main já sem folga para o SMTP: recusa sem enviar e sem guardar o Message-ID
    const M2 = `<smoke-${stamp}-2@palette.test>`;
    const late = await sendDirect(outgoing(SUBJECTS.late, M2), Date.now() + 1000);
    await delay(4000);
    const lateCopies = await countIn('INBOX', SUBJECTS.late);
    ok('sendDeadlineRefused', !!late && late.ok === false && !!late.error && late.error.code === 'offline' && lateCopies === 0, { result: late && (late.ok ? 'enviou' : late.error && late.error.code), copies: lateCopies });
    const retried = await sendDirect(outgoing(SUBJECTS.late, M2));
    ok('sendAfterDeadlineGoesOut', !!retried && retried.ok === true && !(retried.value && retried.value.duplicate) && !!(await findOnServer('INBOX', SUBJECTS.late, 20000)), retried && (retried.ok ? { duplicate: retried.value && retried.value.duplicate } : retried.error));
    // Pela API da tela: Message-ID fora da regra estrita é recusado no main (nada chega ao motor)
    const bad = await view.js(`window.mail.call('send', ${JSON.stringify({ message: { to: [{ name: '', address: 'ana@palette.test' }], cc: [], bcc: [], subject: 'x', text: 'x', messageId: 'sem-colchetes' } })})`);
    ok('sendBadMessageIdRefused', !!bad && bad.ok === false && !!bad.error && bad.error.code === 'invalid', bad && (bad.ok ? 'enviou' : bad.error));

    // Pela tela: o editor já tem o Message-ID dele; a mesma mensagem saiu antes (envio confirmado que a tela não viu)
    // e o Enviar do editor vira "já tinha sido enviada", sem segunda cópia
    await openFolder('INBOX');
    await view.click('#compose-btn');
    if (!(await waitFor(composeOpen, 5000))) throw new Error('o editor não abriu');
    await setCompose({ to: 'ana@palette.test', subject: SUBJECTS.dup, body: 'Reenvio do mesmo editor (smoke).' });
    const composeId = await composeMessageId();
    // '<uuid@domínio do remetente>', na regra estrita do main e do motor
    const wellFormed = typeof composeId === 'string' && composeId.length <= 200 && /^<[\x21-\x3b\x3d\x3f\x41-\x7e]{1,190}@palette\.test>$/.test(composeId);
    ok('composeMessageId', wellFormed, wellFormed ? undefined : typeof composeId === 'string' ? 'formato inesperado' : composeId);
    if (!wellFormed) {
      await discardCompose();
      return;
    }
    const sentBefore = await sendDirect(outgoing(SUBJECTS.dup, composeId));
    const toasts = new Set();
    await view.click('#compose-send');
    const closed = await waitFor(async () => {
      const s = await seenToasts(toasts);
      return !!s && !s.composeOpen;
    }, 30000, 200);
    await waitFor(async () => (await seenToasts(toasts), [...toasts].some((t) => /já tinha sido enviada/.test(t))), 3000, 200);
    const dupArrived = await findOnServer('INBOX', SUBJECTS.dup, 20000);
    if (dupArrived) await delay(4000);
    const dupCopies = dupArrived ? await countIn('INBOX', SUBJECTS.dup) : 0;
    ok('composeDuplicateRefused', !!sentBefore && sentBefore.ok === true && !!closed && [...toasts].some((t) => /já tinha sido enviada/.test(t)) && dupCopies === 1, { first: sentBefore && (sentBefore.ok ? 'ok' : sentBefore.error && sentBefore.error.code), closed: !!closed, toasts: [...toasts], copies: dupCopies });
  });

  // ---------- 12c. Cópia em Enviados que falha depois do envio: aviso que fica até fechar ----------
  await step('cópia em Enviados falha', async () => {
    // IMAP inalcançável (porta 1) com o SMTP certo: o envio sai e a cópia, gravada depois pelo IMAP, não
    const imapBefore = { ...manager.find(id).mail.imap };
    let sent = null;
    let toast = null;
    let sticky = false;
    manager.updateMail(id, { imap: { ...imapBefore, port: 1 } });
    try {
      await mail.onAccountUpdated(id, { mail: true });
      sent = await sendDirect(outgoing(SUBJECTS.copy, `<smoke-${stamp}-copia@palette.test>`));
      toast = await waitFor(async () => (((await view.state()) || {}).toasts || []).find((t) => /cópia não foi gravada em Enviados|pasta Enviados não foi encontrada/.test(t)) || null, 30000, 300);
      sticky = !!toast && (await view.js(`[...document.querySelectorAll('#toasts .toast.error.sticky .toast-text')].some((t) => /Enviados/.test(t.textContent))`)) === true;
      if (toast) await shot('mail-sent-copy.png', wc);
    } finally {
      manager.updateMail(id, { imap: imapBefore });
      await mail.onAccountUpdated(id, { mail: true });
    }
    ok('sentCopyFailureToast', !!sent && sent.ok === true && !!toast && sticky, { send: sent && (sent.ok ? 'ok' : sent.error && sent.error.code), toast, sticky, events: viewEvents.filter((e) => e.name === 'sent-copy').length });
    // Fecha no X (não some sozinho)
    await view.js(`(() => { const t = [...document.querySelectorAll('#toasts .toast.sticky')].find((n) => /Enviados/.test(n.textContent)); const x = t && t.querySelector('.toast-x'); if (x) x.click(); return !!x; })()`);
    ok('onlineAfterSentCopy', !!(await waitFor(() => stateName() === 'online', 40000, 300)), stateName());
  });

  // ---------- 12d. Mensagem só texto enorme: abre rápido, sem links destacados e com o aviso ----------
  await step('texto grande', async () => {
    const pins = (manager.find(id).mail || {}).pins || {};
    const pin = pins.smtp || pins.imap;
    if (!pin || !pin.pem || !details.fingerprint) throw new Error('sem o certificado do servidor de teste');
    const text = largeText();
    details.largeTextChars = text.length;
    await sendRaw({
      host: target.host,
      port: target.smtps,
      pem: pin.pem,
      fingerprint: details.fingerprint,
      user: 'ana@palette.test',
      pass: password,
      from: 'ana@palette.test',
      to: ['ana@palette.test'],
      raw: plainMessage({ from: 'Ana Teste <ana@palette.test>', to: 'ana@palette.test', subject: SUBJECTS.large, text }),
    });
    await openFolder('INBOX');
    const uid = await messageUid(SUBJECTS.large, 30000);
    if (!uid) throw new Error('o e-mail grande não chegou à lista');
    const started = Date.now();
    await view.click(`.msg[data-uid="${uid}"]`);
    const large = await waitFor(async () => {
      const s = await view.state();
      return !!s && s.openUid === uid && s.largeBody === true;
    }, 20000, 100);
    const took = Date.now() - started;
    const note = large ? await view.text('#large-note') : null;
    const noteShown = large ? await view.visible('#large-note') : false;
    ok('largeBodyNote', !!large && !!noteShown && /Mensagem grande: links não destacados\./.test(String(note)) && took < 5000, { took, note, noteShown });
    const body = large ? await view.js(`(() => { const d = (document.querySelector('iframe#body-frame') || {}).srcdoc || ''; return { first: d.includes('Linha 00001'), last: d.includes('Linha 09800'), links: /<a\\s/i.test(d) }; })()`) : null;
    ok('largeBodyShown', !!body && body.first && body.last && !body.links, body);
    if (large) {
      // O iframe com as ~10 mil linhas ainda está montando quando o estado já diz largeBody: a captura espera o load
      // dele (ou 3 s) e um quadro, senão sai com o corpo em branco
      await view.js(`new Promise((resolve) => { const f = document.getElementById('body-frame'); if (!f) return resolve(false); f.addEventListener('load', () => resolve(true), { once: true }); setTimeout(() => resolve(null), 3000); })`);
      await delay(300);
      await shot('mail-large.png', wc);
    }
  });

  // ---------- 12e. Certificado que deixou de ser confiável numa conta sem certificado confiado ----------
  await step('certificado mudou', async () => {
    const savedPins = JSON.parse(JSON.stringify((manager.find(id).mail || {}).pins || null));
    if (!savedPins || !savedPins.imap) throw new Error('conta sem certificado confiado');
    // "Tentar de novo" pela API da tela: sempre devolve o estado atual (a tela nunca fica presa em "Conectando…")
    const direct = await view.js(`window.mail.call('reconnect', {})`);
    ok('reconnectReturnsState', !!direct && direct.ok === true && !!direct.value && typeof direct.value.state === 'string', direct && (direct.ok ? { state: direct.value && direct.value.state } : direct.error));
    await waitFor(() => stateName() === 'online', 30000, 300);
    // Sem o certificado confiado, o autoassinado do servidor de teste é o "certificado novo, não confiável" de quem
    // passava pelas autoridades públicas (D4): a tela não oferece confiar; só "Tentar de novo"
    manager.updateMail(id, { pins: null });
    try {
      await mail.onAccountUpdated(id, { mail: true });
      const halted = await waitFor(() => {
        const s = mail.state(id);
        return s && s.state === 'tls' ? s : null;
      }, 30000, 200);
      ok('tlsUnpinnedState', !!halted && !!halted.error && halted.error.code === 'tls-untrusted' && halted.pinned === false && halted.retryIn === 30 * 60 * 1000, halted && { code: halted.error && halted.error.code, pinned: halted.pinned, retryIn: halted.retryIn });
      const bannerJs = `(() => { const b = document.getElementById('banner'); if (!b || b.hidden) return null; return { text: b.textContent.replace(/\\s+/g, ' ').trim(), buttons: [...b.querySelectorAll('button')].map((x) => ({ id: x.id, text: x.textContent.trim() })) }; })()`;
      const banner = await waitFor(async () => {
        const r = await view.js(bannerJs);
        return r && Array.isArray(r.buttons) && r.buttons.some((x) => x.id === 'tls-retry') ? r : null;
      }, 10000, 200);
      ok('tlsBannerRetry', !!banner && !!(await view.visible('#tls-retry')), banner && banner.buttons);
      ok('tlsBannerNoTrust', !!banner && !banner.buttons.some((x) => /confi/i.test(x.text)) && /não é confiável/.test(banner.text) && /intercepta/.test(banner.text), banner && banner.text.slice(0, 300));
      if (banner) await shot('mail-tls.png', wc);
      // "Tentar de novo": reconecta, confere o certificado de novo e para outra vez (continua não confiável)
      const mark = viewEvents.length;
      await view.click('#tls-retry');
      const states = () => viewEvents.slice(mark).filter((e) => e.name === 'state').map((e) => e.state);
      const again = await waitFor(() => {
        const list = states();
        const i = list.indexOf('connecting');
        return i >= 0 && list.slice(i + 1).includes('tls') ? list : null;
      }, 30000, 200);
      const retryBack = !!again && !!(await waitFor(() => view.visible('#tls-retry'), 5000));
      ok('tlsRetryHaltsAgain', !!again && retryBack && stateName() === 'tls', states().join(' → '));
    } finally {
      manager.updateMail(id, { pins: savedPins });
      await mail.onAccountUpdated(id, { mail: true });
    }
    ok('onlineAfterTls', !!(await waitFor(() => stateName() === 'online', 40000, 300)), stateName());
  });

  // ---------- 12f. Motor travado: o vigia mata e recria; o envio preso fica incerto e o reenvio pergunta antes ----------
  await step('motor travado', async () => {
    if (typeof mail.workerInfo !== 'function') throw new Error('mail.workerInfo ausente');
    await openFolder('INBOX');
    await waitFor(() => stateName() === 'online', 20000, 300);
    // Editor aberto antes de travar: o Enviar dele fica na fila do motor travado e nunca chega ao SMTP
    await view.click('#compose-btn');
    const composing = !!(await waitFor(composeOpen, 5000));
    let composeId = null;
    if (composing) {
      await setCompose({ to: 'ana@palette.test', subject: SUBJECTS.uncertain, body: 'Envio durante o motor travado (smoke).' });
      composeId = await composeMessageId();
    }
    const before = mail.workerInfo();
    const mark = viewEvents.length;
    const started = Date.now();
    const blocking = mail.call(id, 'debugBlock', { ms: 60000 });
    await delay(800); // o laço do motor já está preso quando o Enviar chega
    if (composing) await view.click('#compose-send');
    const blocked = await blocking; // prazo de 30 s do main; aí o vigia manda um ping (15 s) e, sem resposta, mata
    const answeredIn = Date.now() - started;
    const killed = await waitFor(() => mail.workerInfo().kills > before.kills, 40000, 500);
    // Motor novo (outro processo) e a conta de volta: o 'online' tem de ser posterior à trava, não o de antes
    const restarted = !!killed && !!(await waitFor(() => {
      const w = mail.workerInfo();
      return w.running && w.pid !== null && w.pid !== before.pid;
    }, 30000, 300));
    const back = restarted && !!(await waitFor(() => stateName() === 'online' && viewEvents.slice(mark).some((e) => e.name === 'state' && e.state === 'online'), 60000, 500));
    const after = mail.workerInfo();
    ok('watchdogRestart', !!blocked && blocked.ok === false && !!blocked.error && blocked.error.code === 'canceled' && !!killed && restarted && back, { code: blocked && blocked.error && blocked.error.code, answeredIn, kills: [before.kills, after.kills], crashes: [before.crashes, after.crashes], restarted, online: back });
    if (!composing) return;
    if (!killed) return; // sem o vigia, o envio preso só termina no prazo do main (4 min): o editor fica como está
    // Motor reiniciado no meio do envio: pode ter saído (aqui não saiu) — editor aberto com o aviso, sem auto-reenvio
    const uncertain = await waitFor(async () => {
      const t = String((await view.text('#compose-error')) || '');
      return (await composeOpen()) && /pode ter saído/.test(t) ? t : null;
    }, 20000, 300);
    ok('composeUncertainAfterRestart', !!uncertain, uncertain || (await view.text('#compose-error')));
    if (!uncertain) return;
    await view.click('#compose-send');
    const asked = await waitFor(() => view.js(`(() => { const b = document.getElementById('confirm-ok'); if (!b || b.closest('[hidden]') || !b.getBoundingClientRect().width) return null; return { ok: b.textContent.trim(), text: ((document.getElementById('modal-root') || document.body).innerText || '').replace(/\\s+/g, ' ').slice(0, 200) }; })()`), 5000, 200);
    ok('composeResendAsks', !!asked && /Enviar de novo/.test(asked.ok), asked);
    if (!asked) return;
    await view.click('#confirm-ok');
    const closed = await waitFor(async () => !(await composeOpen()), 60000, 300);
    const arrived = closed ? await findOnServer('INBOX', SUBJECTS.uncertain, 20000) : null;
    if (arrived) await delay(4000);
    const copies = arrived ? await countIn('INBOX', SUBJECTS.uncertain) : 0;
    const message = arrived ? await engine('open', { folder: 'INBOX', uid: arrived.uid, markSeen: false }) : null;
    const sameId = !!message && !!composeId && bareId(message.messageId) === bareId(composeId);
    ok('composeResendOnce', !!closed && copies === 1 && sameId, { closed: !!closed, copies, sameId, error: closed ? null : await view.text('#compose-error') });
  });

  // ---------- 13. Queda de rede e motor reiniciado ----------
  await step('queda e reconexão', async () => {
    const mark = viewEvents.length;
    const states = [];
    const sampler = setInterval(() => states.push(stateName()), 100);
    try {
      await engine('debugDrop', {});
      const dropped = await waitFor(() => stateName() !== 'online' || viewEvents.slice(mark).some((e) => e.name === 'state' && e.state !== 'online'), 10000, 50);
      ok('dropNoticed', !!dropped);
      ok('reconnectsAfterDrop', !!(await waitFor(() => stateName() === 'online' && viewEvents.slice(mark).some((e) => e.name === 'state' && e.state === 'online'), 30000, 200)));
    } finally {
      clearInterval(sampler);
    }
    details.dropStates = [...new Set(states)].join(' → ');
    details.dropViewEvents = viewEvents.slice(mark).filter((e) => e.name === 'state').map((e) => e.state).join(' → ');
    const before = viewEvents.length;
    await mail.restartWorker();
    ok('workerRestartOnline', !!(await waitFor(() => stateName() === 'online' && viewEvents.slice(before).some((e) => e.name === 'state' && e.state === 'online'), 40000, 300)), stateName());
    ok('badgeAfterRestart', !!(await waitFor(() => typeof unread() === 'number' && unread() > 0, 10000)), unread());
  });

  // ---------- 14. Privacidade: nada de senha nem conteúdo no palette.json e no calls.log ----------
  await step('privacidade', async () => {
    const profile = fs.readFileSync(path.join(userData, 'palette.json'), 'utf8');
    ok('profileNoPassword', !profile.includes(password));
    const log = fs.existsSync(callsLog) ? fs.readFileSync(callsLog).subarray(logStart).toString('utf8') : '';
    const forbidden = [password, 'senha-errada-do-smoke', sentSubject, ...Object.values(SUBJECTS), 'texto grande do smoke', 'Reenvio do mesmo editor', 'Mensagem curta do smoke', 'Envio durante o motor travado', FIXTURES.tracking, FIXTURES.attachments, FIXTURES.latin1Text, 'Mensagem de enchimento', 'golpe.exemplo', 'carla@exemplo', 'jose@exemplo'];
    const leaks = forbidden.filter((text) => log.includes(text));
    if (/remetente\d{3}@/.test(log)) leaks.push('endereço de remetente');
    ok('callsLogNoContent', !leaks.length, leaks);
    details.callsLogMailLines = log.split('\n').filter((l) => l.includes('e-mail')).length;
  });

  // ---------- 15. Remover a conta: segredo e motor esquecem ----------
  await step('remover', async () => {
    await manager.remove(id);
    ok('accountRemoved', !manager.find(id) && !manager.entries.has(id));
    ok('secretRemoved', !!(await waitFor(() => !fs.existsSync(secretFile), 8000)));
    // O motor esqueceu de verdade: um pedido pela conta removida falha (antes do 'forget' na fila, ainda responderia).
    // O estado do serviço não serve: onAccountRemoved o apaga na hora, antes do 'forget' rodar.
    let last = null;
    const forgot = await waitFor(async () => {
      const r = await mail.call(id, 'folders');
      last = r && (r.ok ? 'respondeu' : r.error && r.error.code);
      return !!r && r.ok === false && ['offline', 'invalid', 'not-found'].includes(r.error && r.error.code);
    }, 8000, 300);
    ok('engineForgot', !!forgot, last);
    // Senha fora do cache também (no modo só memória o arquivo nunca existiu: o cache é o que guardava a senha)
    ok('secretCacheCleared', !!(await waitFor(async () => (await mail.secrets.load(id).catch(() => null)) === null, 8000)));
  });

  return finish();

  async function finish() {
    if (patched) {
      shell.openExternal = realOpenExternal;
      shell.openPath = realOpenPath;
    }
    if (tracker) await tracker.close().catch(() => {});
    // Fim do smoke do e-mail: resgate de mail-tmp na partida e a saída do serviço. A pasta Downloads aponta para uma
    // pasta do smoke enquanto isso — o que o resgate (ou a limpeza da saída) mover nunca chega à Downloads de verdade
    let realDownloads = null;
    try {
      realDownloads = app.getPath('downloads');
    } catch {}
    const downloads = path.resolve(dir, 'mail-downloads');
    let redirected = false;
    try {
      fs.rmSync(downloads, { recursive: true, force: true });
      fs.mkdirSync(downloads, { recursive: true });
      app.setPath('downloads', downloads);
      redirected = app.getPath('downloads') === downloads;
    } catch (e) {
      result.errors.downloads = `Downloads do smoke: ${e.message}`;
    }
    try {
      await rescueCheck(redirected ? downloads : null);
      await quitCheck();
    } finally {
      if (redirected && realDownloads) {
        try {
          app.setPath('downloads', realDownloads);
        } catch {}
      }
    }
    details.viewEvents = viewEvents.reduce((acc, e) => ((acc[e.name] = (acc[e.name] || 0) + 1), acc), {});
    details.notified = (mail.notified || []).length;
    const values = Object.values(checks);
    result.summary = { passed: values.filter(Boolean).length, failed: values.filter((v) => !v).length, errors: Object.keys(result.errors).length };
    console.log('[smoke] e-mail:', JSON.stringify(result.summary));
    return result;
  }

  /**
   * Partida depois de uma queda: mail-tmp com um anexo que nunca chegou a abrir (gravável, sem a marca .opened) e pedaços
   * .part de gravações interrompidas — nada disso pode ir para Downloads. Controle: o anexo aberto de verdade na etapa
   * "anexos" (com a marca que o main grava ao abrir) e editado depois, que o resgate leva. Ao lado de um anexo aberto, a
   * cópia do "Salvar como" do editor (que sugere a pasta do original) também vai, com a marca de download; travas e
   * rascunhos do editor e um atalho para fora de mail-tmp, não. A passada é a da partida de verdade: outra instância do
   * serviço sobre o mesmo perfil, como na próxima abertura do Palette — sem contas, sem motor e sem IPC, só o resgate e
   * a limpeza de mail-tmp rodam. `downloads` null: a pasta do smoke não foi aplicada e nada roda (o resgate moveria
   * para a Downloads de verdade).
   */
  async function rescueCheck(downloads) {
    await step('anexos ao reabrir', async () => {
      if (!downloads) {
        ok('rescueSkipsUnopened', false, 'Downloads do smoke não foi aplicada: o resgate não rodou');
        ok('rescueSaveAs', false, 'Downloads do smoke não foi aplicada: o resgate não rodou');
        return;
      }
      const tmpRoot = path.join(userData, 'mail-tmp');
      const unopenedDir = path.join(tmpRoot, crypto.randomBytes(12).toString('hex'));
      fs.mkdirSync(unopenedDir, { recursive: true, mode: 0o700 });
      fs.writeFileSync(path.join(unopenedDir, 'contrato-smoke.docx'), 'anexo que nunca abriu', { mode: 0o644 });
      fs.writeFileSync(path.join(unopenedDir, '.relatorio-smoke.pdf.a1b2c3d4e5f6.part'), 'pedaço', { mode: 0o600 });
      const edited = opened.paths.find((p) => p.startsWith(tmpRoot + path.sep) && fs.existsSync(p)) || null;
      if (edited) {
        details.rescueMarker = fs.existsSync(path.join(path.dirname(edited), '.opened'));
        // .part ao lado de um anexo aberto (pasta com a marca) também nunca sai
        fs.writeFileSync(path.join(path.dirname(edited), '.grafico.png.0123456789ab.part'), 'pedaço', { mode: 0o600 });
        fs.chmodSync(edited, 0o644);
        fs.appendFileSync(edited, 'editado pelo smoke');
      }
      // "Salvar como" na pasta do anexo aberto. Sem anexo aberto na etapa "anexos": uma pasta como a que o main deixa
      // ao abrir (anexo só leitura, intacto, com a marca .opened { name, mtimeMs }) — o intacto não sai de lá
      let saveAsDir = edited ? path.dirname(edited) : null;
      if (!saveAsDir) {
        saveAsDir = path.join(tmpRoot, crypto.randomBytes(12).toString('hex'));
        fs.mkdirSync(saveAsDir, { recursive: true, mode: 0o700 });
        const original = path.join(saveAsDir, 'planilha-aberta-smoke.xlsx');
        fs.writeFileSync(original, 'anexo aberto e não editado', { mode: 0o644 });
        fs.chmodSync(original, 0o444);
        fs.writeFileSync(path.join(saveAsDir, '.opened'), JSON.stringify({ name: path.basename(original), mtimeMs: fs.statSync(original).mtimeMs }), { mode: 0o600 });
        details.rescueSaveAsDir = 'pasta montada pelo smoke (sem anexo aberto na etapa "anexos")';
      }
      const SAVE_AS = 'copia salva pelo editor smoke.docx';
      fs.writeFileSync(path.join(saveAsDir, SAVE_AS), 'trabalho do usuário', { mode: 0o644 });
      // Trava do Office, trava do LibreOffice, temporário e swap: ficam (e somem com mail-tmp)
      const SCRATCH = ['~$pia salva pelo editor smoke.docx', '.~lock.copia salva pelo editor smoke.docx#', 'rascunho-editor-smoke.tmp', 'rascunho-editor-smoke.swp'];
      for (const name of SCRATCH) fs.writeFileSync(path.join(saveAsDir, name), 'trava do editor', { mode: 0o644 });
      // Atalho (symlink) para um arquivo fora de mail-tmp: nem o atalho nem o alvo se mexem (no Windows sem permissão
      // de criar symlink, fica de fora)
      const linkTarget = path.join(dir, 'alvo-do-atalho-smoke.txt');
      fs.writeFileSync(linkTarget, 'fora de mail-tmp');
      let linked = false;
      try {
        fs.symlinkSync(linkTarget, path.join(saveAsDir, 'atalho-smoke.txt'));
        linked = true;
      } catch {}
      const lines = [];
      const fakeManager = Object.assign(new EventEmitter(), {
        accounts: [],
        entries: new Map(),
        find: () => null,
        serviceOf: () => null,
        list: () => [],
        state: () => ({}),
      });
      require('./mail/service').createMailService({
        app,
        store: { get: () => ({}) },
        manager: fakeManager,
        notify: () => {},
        showAccount: () => {},
        logCall: (line) => lines.push(String(line)),
        isSmoke: true,
      });
      // A passada roda logo depois de criar o serviço e termina apagando mail-tmp
      const ran = await waitFor(() => !fs.existsSync(unopenedDir), 5000, 100);
      let landed = [];
      try {
        landed = fs.readdirSync(downloads);
      } catch {}
      const wrong = landed.filter((name) => /contrato-smoke|relatorio-smoke|0123456789ab|\.part$/.test(name));
      ok('rescueSkipsUnopened', !!ran && !wrong.length, { ran: !!ran, downloads: landed, moved: lines.filter((l) => /movido/.test(l)).length });
      if (edited) ok('rescueKeepsEdited', !!ran && landed.includes(path.basename(edited)), { marker: details.rescueMarker, downloads: landed });
      else details.rescueKeepsEdited = 'sem anexo aberto na etapa "anexos"';
      const savedAs = landed.includes(SAVE_AS) ? path.join(downloads, SAVE_AS) : null;
      const marked = !!savedAs && downloadMarked(savedAs);
      const extra = landed.filter((name) => SCRATCH.includes(name) || /atalho-smoke|planilha-aberta-smoke/.test(name));
      let targetIntact = false;
      try {
        targetIntact = fs.readFileSync(linkTarget, 'utf8') === 'fora de mail-tmp';
      } catch {}
      ok('rescueSaveAs', !!ran && !!savedAs && marked && !extra.length && targetIntact, { ran: !!ran, landed: !!savedAs, marked, extra, symlink: linked, targetIntact, downloads: landed });
      fs.rmSync(linkTarget, { force: true });
    });
  }

  /**
   * O arquivo tem a marca de "veio da internet" que o resgate põe: quarentena do macOS (com o nome do Palette) ou
   * Zone.Identifier do Windows. No Linux não há marca: vale.
   */
  function downloadMarked(file) {
    try {
      if (process.platform === 'darwin') {
        const r = require('node:child_process').spawnSync('/usr/bin/xattr', ['-p', 'com.apple.quarantine', file], { encoding: 'utf8', timeout: 5000 });
        return r.status === 0 && /Palette/.test(r.stdout);
      }
      if (process.platform === 'win32') return /ZoneId=3/.test(fs.readFileSync(`${file}:Zone.Identifier`, 'utf8'));
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Saída com dois ⌘Q seguidos: o 2º will-quit (durante o LOGOUT do motor) recebe a mesma Promise e espera a mesma
   * limpeza de mail-tmp; depois que ela termina, o will-quit seguinte (o do app.quit() encadeado) recebe null e passa
   * direto. Roda por último: depois dela o serviço de e-mail não atende mais nada (o runMailSmoke do main só confere o
   * null de novo).
   */
  async function quitCheck() {
    await step('sair duas vezes', async () => {
      const running = typeof mail.workerInfo === 'function' ? mail.workerInfo().running : null;
      // Sobra em mail-tmp (só leitura, fora dos anexos abertos): tem de sumir antes de a Promise terminar
      const leftover = path.join(userData, 'mail-tmp', crypto.randomBytes(12).toString('hex'));
      fs.mkdirSync(leftover, { recursive: true, mode: 0o700 });
      fs.writeFileSync(path.join(leftover, 'sobra-smoke.txt'), 'sobra', { mode: 0o444 });
      const kind = (v) => (v === null ? null : v && typeof v.then === 'function' ? 'promise' : typeof v);
      const started = Date.now();
      const first = mail.beforeQuit();
      const second = mail.beforeQuit(); // o 2º ⌘Q (ou Sair da bandeja/Dock) enquanto o motor faz LOGOUT
      const isPromise = kind(first) === 'promise';
      if (isPromise) await Promise.race([first.catch(() => {}), delay(10000)]);
      const third = mail.beforeQuit();
      const cleaned = !fs.existsSync(leftover);
      // Limpeza uma vez só, por mais pedidos de saída que cheguem (workerInfo().cleanups, quando o serviço informa)
      const after = typeof mail.workerInfo === 'function' ? mail.workerInfo() : {};
      const once = typeof after.cleanups !== 'number' || after.cleanups === 1;
      ok('quitTwiceSamePromise', isPromise && second === first && third === null && cleaned && once, {
        worker: running,
        first: kind(first),
        sameSecond: second === first,
        third: kind(third),
        cleaned,
        cleanups: typeof after.cleanups === 'number' ? after.cleanups : null,
        quit: after.quit || null,
        ms: Date.now() - started,
      });
    });
  }
}

module.exports = { smokeMail };
