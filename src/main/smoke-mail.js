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
const { app, shell, BrowserWindow, session, nativeImage, screen } = require('electron');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const tls = require('node:tls');
const { ACCOUNT_COLORS } = require('./constants');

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
// Proxy do SMTP (etapa "agendado sem conexão"): [início, fim) abaixo das portas efêmeras de macOS, Windows e Linux
const SMTP_PROXY_PORTS = [24000, 32000];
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
 * Proxy TCP local para o SMTP do servidor de teste (etapa "agendado sem conexão"): repassa os bytes (o TLS vai de ponta a
 * ponta: o certificado é o do servidor e a fixação da conta vale). down() fecha a porta (conexão recusada, como um
 * servidor fora do ar) e up() a abre de novo no mesmo número: a configuração da conta não muda. A porta é escolhida
 * abaixo das faixas efêmeras (macOS/Windows 49152+, Linux 32768+): enquanto está fechada, nenhuma conexão de saída do
 * próprio app (o motor fala com 127.0.0.1) pode pegá-la como porta local.
 */
async function startSmtpProxy(upHost, upPort) {
  const sockets = new Set();
  let accepted = 0;
  const server = net.createServer((client) => {
    accepted++;
    const upstream = net.connect(upPort, upHost);
    for (const s of [client, upstream]) {
      sockets.add(s);
      s.on('close', () => sockets.delete(s));
      s.on('error', () => {
        client.destroy();
        upstream.destroy();
      });
    }
    client.pipe(upstream);
    upstream.pipe(client);
  });
  const listen = (port) =>
    new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => {
        server.removeListener('error', reject);
        resolve(server.address().port);
      });
    });
  const close = () =>
    new Promise((resolve) => {
      for (const s of sockets) s.destroy();
      if (!server.listening) return resolve();
      server.close(() => resolve());
    });
  let port = 0;
  for (let i = 0; i < 40 && !port; i++) {
    try {
      port = await listen(SMTP_PROXY_PORTS[0] + crypto.randomInt(SMTP_PROXY_PORTS[1] - SMTP_PROXY_PORTS[0]));
    } catch (e) {
      if (e.code !== 'EADDRINUSE' && e.code !== 'EACCES') throw e;
    }
  }
  if (!port) port = await listen(0);
  // Volta a escutar; ocupada por um instante (outro programa), tenta de novo algumas vezes
  const up = async () => {
    for (let i = 0; ; i++) {
      try {
        return await listen(port);
      } catch (e) {
        if (e.code !== 'EADDRINUSE' || i >= 9) throw e;
        await new Promise((r) => setTimeout(r, 500));
      }
    }
  };
  return {
    port,
    accepted: () => accepted,
    down: close,
    up,
    close,
  };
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
    // Com "Agrupar conversas" (1.6.0) a mensagem pode estar na linha da conversa (data-uids, chave a mais nova): a
    // linha abre a não lida mais antiga dela, e a pedida é um bloco da sanfona
    await view.click(`#list .msg[data-uid="${uid}"], #list .msg[data-uids~="${uid}"]`);
    const shown = async () => {
      const s = await view.state();
      return s && s.openUid === uid && s.openFolder === s.folder && s.iframe;
    };
    if (await waitFor(shown, 4000)) return true;
    const s = await view.state();
    if (s && s.folder) await view.click(`.conv-row[data-folder=${JSON.stringify(s.folder)}][data-uid="${uid}"]`);
    return !!(await waitFor(shown, 10000));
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
      // Com o ponteiro fora da tela o corpo não recebe o mouse (1.9): o movimento devolve, e vale no quadro seguinte. Com o
      // Palette atrás de outro programa, a conferência do cursor (o de verdade, que não é este) tira de novo: repete
      const here = () => view.js(`!document.body.classList.contains('pointer-away')`);
      for (let i = 0; i < 8; i++) {
        await dbg.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
        await waitFor(here, 2000, 30);
        await delay(150);
        if (await here()) break;
      }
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
    ok('viewApiNarrow', !!api && api.keys.join(',') === 'call,clearContacts,contacts,dropFiles,forgetContact,info,onEvent,openAttachment,openLink,pickFiles,saveAttachment,setConversations,setPassword,setRemoteImages,signatureFetch,signatureImport,signaturePickImage,signaturePreview,updateIdentity,updateTags' && api.require === 'undefined' && api.process === 'undefined' && api.ipc === 'undefined', api);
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

  // ---------- 11a2. (1.7) Seleção múltipla: Shift e ⌘/Ctrl-clique de verdade (sendInputEvent), lote em pedaços
  // (PALETTE_MAIL_BATCH_CHUNK=2 do run-mac.sh/run-smoke.sh), Desfazer, Lixeira, apagar de vez, lidas, etiqueta,
  // arrastar, conversa inteira, trocar de pasta e o log; no contêiner (PALETTE_SMOKE_SELKEYS), Ctrl+A e Ctrl+Z reais
  // pelo xdotool. Enchimentos 101–115 (as outras etapas usam 116–120 e 7) ----------
  await step('seleção', async () => {
    const archive = pathOf('archive', 'Archive');
    const trash = pathOf('trash', 'Trash');
    const target = FIXTURES.folder.path;
    const subj = FIXTURES.filler;
    const mod = process.platform === 'darwin' ? 'meta' : 'control';
    const logMark = fs.existsSync(callsLog) ? fs.statSync(callsLog).size : 0;
    const trace = () => mail.screenTrace || [];
    const traced = (from, method) => trace().slice(from).filter((t) => t.method === method);
    const sorted = (a) => JSON.stringify(a.filter((u) => u != null).slice().sort((x, y) => x - y));
    const uidOf = async (n) => {
      const s = await view.state();
      const m = s && Array.isArray(s.messages) && s.messages.find((x) => x.subject === (typeof n === 'number' ? subj(n) : n));
      return m ? m.uid : null;
    };
    const uidsOf = async (list) => {
      const out = [];
      for (const n of list) out.push(await uidOf(n));
      return out;
    };
    const listReady = (folder) => waitFor(async () => {
      const s = await view.state();
      return s && s.folder === folder && !s.loading ? s : null;
    }, 10000, 200);
    /** Até as linhas pedidas estarem carregadas (rola a lista: páginas de 50); número = enchimento, texto = assunto. */
    const loaded = async (list) => {
      for (let i = 0; i < 6; i++) {
        const s = await view.state();
        if (s && list.every((n) => s.messages.some((m) => m.subject === (typeof n === 'number' ? subj(n) : n)))) return true;
        await view.js(`(() => { const l = document.getElementById('list'); l.scrollTop = l.scrollHeight; l.dispatchEvent(new Event('scroll')); return true; })()`);
        await delay(1200);
      }
      return false;
    };
    // O meio da linha, no centro da lista; null se outra coisa está por cima ali (um aviso no rodapé, por exemplo)
    const point = (uid) => view.js(`(() => { const r = document.querySelector('#list .msg[data-uid="${uid}"]'); if (!r) return null; r.scrollIntoView({ block: 'center' }); const n = r.querySelector('.msg-main') || r; const q = n.getBoundingClientRect(); const x = Math.round(q.left + q.width / 2); const y = Math.round(q.top + q.height / 2); const hit = document.elementFromPoint(x, y); if (hit && hit.closest('.msg') === r) return { x, y }; const c = hit && (hit.closest('[id], [class]') || hit); return { covered: c ? (c.id ? '#' + c.id : c.tagName.toLowerCase() + '.' + String(c.className).split(' ')[0]) : 'nada' }; })()`);
    const covers = []; // o que estava por cima de uma linha que o smoke ia clicar (diagnóstico)
    /** Clique de verdade no meio da linha (o caminho de entrada do Chromium, com os modificadores). */
    const realClick = async (uid, modifiers = []) => {
      let last = null;
      const p = uid
        ? await waitFor(async () => {
          const q = await point(uid);
          if (q && q.covered) last = q.covered;
          return q && Number.isInteger(q.x) ? q : null;
        }, 10000, 250)
        : null;
      if (last && !covers.includes(last)) covers.push(last);
      if (!p) return false;
      wc.focus();
      wc.sendInputEvent({ type: 'mouseDown', x: p.x, y: p.y, button: 'left', clickCount: 1, modifiers });
      wc.sendInputEvent({ type: 'mouseUp', x: p.x, y: p.y, button: 'left', clickCount: 1, modifiers });
      await delay(300);
      return true;
    };
    /**
     * A lista parada antes dos cliques de verdade: sem carregar, com as linhas pedidas (número = enchimento, texto =
     * assunto) e as mesmas UIDs, na mesma ordem, em duas leituras seguidas com 1 s entre elas. Uma recarga entre a medida
     * da linha e o sendInputEvent (mensagens que chegam por cima empurram as outras para baixo) leva o clique a outra linha
     * (a corrida da W3 no Linux: as duas da conversa chegavam ~1,5 s depois e o 1º clique abria a mensagem duas acima).
     */
    const steady = async (list, timeout = 20000) => {
      let last = null;
      return waitFor(async () => {
        const s = await view.state();
        if (!s || s.loading || !Array.isArray(s.messages) || !list.every((n) => s.messages.some((m) => m.subject === (typeof n === 'number' ? subj(n) : n)))) {
          last = null;
          return null;
        }
        const key = s.messages.map((m) => m.uid).join();
        const same = key === last;
        last = key;
        return same ? s : null;
      }, timeout, 1000);
    };
    const clickRetries = []; // os cliques que abriram outra linha e foram repetidos (diagnóstico)
    /**
     * Clique de verdade (sem modificador) que abre a linha: exige que a aberta seja a esperada e, se não for (a lista
     * mexeu entre a medida e o clique), clica de novo uma vez. → true se a esperada abriu.
     */
    const clickOpen = async (uid, label) => {
      for (let i = 0; i < 2; i++) {
        if (!(await realClick(uid))) return false;
        if (await waitFor(async () => ((await view.state()) || {}).openUid === uid, 6000)) return true;
        clickRetries.push({ label, attempt: i + 1, open: ((await view.state()) || {}).openUid || null });
        details.selClickRetries = clickRetries;
      }
      return false;
    };
    const press = (k) => view.js(`(() => { const t = document.getElementById('list'); t.focus(); t.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(k)}, bubbles: true, cancelable: true })); return true; })()`);
    const clearSel = () => view.js(`(() => { if (window.__mailSmoke.state().selection.mode) document.getElementById('list').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); return true; })()`);
    const selection = async () => ((await view.state()) || {}).selection || { mode: false, count: 0, uids: [] };
    const selIs = (pred, timeout = 6000) => waitFor(async () => {
      const s = await view.state();
      return s && s.selection && pred(s) ? s : null;
    }, timeout, 150);
    const toasts = new Set();
    const toastSeen = (re, timeout = 20000) => waitFor(async () => (await seenToasts(toasts)) && [...toasts].find((t) => re.test(t)), timeout, 150);
    const clickToastAction = (re) => view.js(`(() => { const re = new RegExp(${JSON.stringify(re.source)}); const t = Array.from(document.querySelectorAll('#toasts .toast:not(.leaving)')).reverse().find((n) => re.test(n.querySelector('.toast-text').textContent) && n.querySelector('.toast-action')); if (!t) return false; t.querySelector('.toast-action').click(); return true; })()`);
    // No servidor, por assunto: os enchimentos 100–120 numa busca só ("Mensagem de enchimento 1"), os outros pelo assunto
    const nameOf = (n) => (typeof n === 'number' ? subj(n) : n);
    const queryOf = (n) => (typeof n === 'number' ? 'Mensagem de enchimento 1' : n);
    const serverIn = async (folder, list) => {
      const out = new Map();
      for (const q of new Set(list.map(queryOf))) for (const m of (await engine('search', { folder, query: q, limit: 50 })).messages || []) out.set(m.subject, m);
      return out;
    };
    const allOn = (folder, list, timeout = 20000) => waitFor(async () => {
      const found = await serverIn(folder, list);
      return list.every((n) => found.has(nameOf(n))) ? found : null;
    }, timeout, 500);
    const noneOn = (folder, list, timeout = 20000) => waitFor(async () => {
      const found = await serverIn(folder, list);
      return list.some((n) => found.has(nameOf(n))) ? null : true;
    }, timeout, 500);
    const batchDone = () => waitFor(async () => {
      const st = await view.state();
      return st && Array.isArray(st.batching) && !st.batching.length ? true : null;
    }, 20000, 150);
    const setGrouping = async (on) => {
      await view.js(`setConversations(${on ? 'true' : 'false'}).then(() => true, () => false)`);
      return waitFor(async () => {
        const s = await view.state();
        return s && s.conversations === on && !s.loading ? true : null;
      }, 10000, 200);
    };
    const prevTags = mail.tagsOf(id).map((t) => ({ id: t.id, name: t.name, tone: Math.max(1, ACCOUNT_COLORS.indexOf(t.color) + 1) }));
    const TAG = 'Smoke seleção';
    const CONV = 'Smoke lote conversa'; // sem acento: a busca do servidor por assunto
    const convId = `<${crypto.randomUUID()}@palette.test>`;
    let keyword = null;
    try {
      // A conversa (original + resposta) e a etiqueta da etapa
      await sendDirect(outgoing(CONV, convId, 'Para a conversa da seleção.'));
      const tagged = await mail.updateTags(id, [...prevTags, { name: TAG, tone: 2 }]);
      keyword = tagged && tagged.ok ? (tagged.tags.find((t) => t.name === TAG) || {}).keyword || null : null;
      await sendDirect({ ...outgoing(`Re: ${CONV}`, null, 'Resposta da conversa da seleção.'), inReplyTo: convId, references: [convId] });
      // Sem agrupar: cada linha uma mensagem ("3 mensagens selecionadas", a pílula "2 mensagens")
      await setGrouping(false);
      await openFolder('INBOX');
      await listReady('INBOX');
      await clearSel();
      await loaded([101, 102, 103, 104, 105, 106, 107, 108, 109, 110, 111, 112, 113, 114, 115]);
      // As duas da conversa (mandadas acima) chegam por cima das outras ~1,5 s depois: antes do 1º clique de verdade, a
      // lista com elas e parada
      details.selSteady = !!(await steady([CONV, `Re: ${CONV}`, 101, 102, 103, 104, 105, 106, 107, 108, 109, 110, 111, 112, 113, 114, 115]));

      // Shift-clique: a faixa a partir da aberta, sem abrir nada
      const [u115, u114, u113, u112, u111] = await uidsOf([115, 114, 113, 112, 111]);
      await clickOpen(u115, 'u115');
      let mark = trace().length;
      await realClick(u113, ['shift']);
      let s = await selIs((x) => x.selection.mode && x.selection.count === 3);
      ok('selShiftRange', !!s && s.selection.uids.join() === JSON.parse(sorted([u113, u114, u115])).join() && !!s.selPanel && s.selPanel.title === '3 mensagens selecionadas' && s.openUid === null && traced(mark, 'open').length === 0, s ? { sel: s.selection, panel: s.selPanel && s.selPanel.title, open: s.openUid, opens: traced(mark, 'open').length } : null);
      // ⌘-clique (Mac) / Ctrl-clique (Win/Linux) alterna: entra a 111, sai a 114
      await realClick(u111, [mod]);
      await realClick(u114, [mod]);
      s = await selIs((x) => x.selection.count === 3 && x.selection.uids.includes(u111) && !x.selection.uids.includes(u114));
      ok('selToggleMod', !!s && JSON.stringify(s.selection.uids) === sorted([u111, u113, u115]) && traced(mark, 'open').length === 0, s ? { sel: s.selection.uids, opens: traced(mark, 'open').length } : await selection());

      // E nas 5 (115 a 111): o lote em pedaços de 2 (3 move), todas no Arquivo
      await realClick(u114, [mod]);
      await realClick(u112, [mod]);
      s = await selIs((x) => x.selection.count === 5);
      mark = trace().length;
      await press('e');
      const five = [115, 114, 113, 112, 111];
      const archToast = await toastSeen(/^5 mensagens arquivadas$/, 10000);
      await batchDone();
      const archived = await allOn(archive, five, 6000);
      const gone = await noneOn('INBOX', five, 4000);
      const moves = traced(mark, 'move');
      ok('selArchiveChunked', !!s && !!archived && !!gone && moves.length === 3 && moves.map((m) => m.uids).join() === '2,2,1' && !!archToast, { selected: s && s.selection.count, archived: !!archived, gone: !!gone, moves: moves.map((m) => m.uids), toast: !!archToast });
      // Desfazer: as 5 de volta à Entrada (por assunto) e marcadas de novo
      mark = trace().length;
      await clickToastAction(/^5 mensagens arquivadas$/);
      const back = await allOn('INBOX', five);
      const leftArchive = await noneOn(archive, five, 10000);
      s = await selIs((x) => x.folder === 'INBOX' && x.selection.count === 5 && five.every((n) => x.messages.some((m) => m.subject === subj(n) && x.selection.uids.includes(m.uid))), 15000);
      ok('selUndoMove', !!back && !!leftArchive && !!s && traced(mark, 'move').length === 3, { back: !!back, leftArchive: !!leftArchive, reselected: !!s, moves: traced(mark, 'move').map((m) => m.uids), sel: (await selection()).count });

      // Delete com as 5 marcadas: Lixeira
      if (!s) {
        await clearSel();
        const again = await uidsOf(five);
        await realClick(again[0]);
        await realClick(again[4], ['shift']);
        await selIs((x) => x.selection.count === 5);
      }
      await press('Delete');
      const inTrash = await allOn(trash, five);
      ok('selDeleteToTrash', !!inTrash && !!(await noneOn('INBOX', five, 10000)), { inTrash: !!inTrash });

      // Na Lixeira: 2 marcadas + Delete → a pergunta com "2 mensagens"; OK apaga do servidor
      await openFolder(trash);
      await listReady(trash);
      await clearSel();
      const [t115, t114] = await uidsOf([115, 114]);
      await clickOpen(t115, 't115');
      await realClick(t114, [mod]);
      await selIs((x) => x.selection.count === 2);
      mark = trace().length;
      await press('Delete');
      const asked = await waitFor(async () => (((await view.state()) || {}).modal === 'confirm' ? await view.text('#modal-root .modal') : null), 8000, 150);
      if (asked) await view.click('#confirm-ok');
      const erased = await noneOn(trash, [115, 114]);
      const kept = await allOn(trash, [113, 112, 111], 8000);
      ok('selForeverConfirm', !!asked && asked.includes('2 mensagens') && /para sempre/.test(asked) && !!erased && !!kept && traced(mark, 'deleteForever').length >= 1, { asked: !!asked && asked.includes('2 mensagens'), erased: !!erased, kept: !!kept, calls: traced(mark, 'deleteForever').map((m) => m.uids) });

      // U nas 7 de 110 a 104 (108 e 104 não lidas): \Seen em todas, pelo servidor
      await openFolder('INBOX');
      await listReady('INBOX');
      await clearSel();
      const seven = [110, 109, 108, 107, 106, 105, 104];
      await loaded([...seven, 103, 102, 101]);
      const u7 = await uidsOf(seven);
      const unseenBefore = (((await view.state()) || {}).messages || []).filter((m) => u7.includes(m.uid) && !m.seen).length;
      await clickOpen(u7[0], 'u110');
      await realClick(u7[6], ['shift']);
      s = await selIs((x) => x.selection.count === 7);
      mark = trace().length;
      await press('u');
      const readAll = await waitFor(async () => {
        const found = await serverIn('INBOX', seven);
        return seven.every((n) => found.has(subj(n)) && found.get(subj(n)).seen) ? true : null;
      }, 20000, 500);
      ok('selMarkRead', !!s && unseenBefore >= 1 && !!readAll && traced(mark, 'setFlags').length === 4, { selected: s && s.selection.count, unseenBefore, readAll: !!readAll, calls: traced(mark, 'setFlags').map((m) => m.uids) });

      // L nas mesmas 7: a etiqueta da etapa em todas (a palavra-chave no servidor)
      const tagReady = !!keyword && !!(await waitFor(async () => (((await view.state()) || {}).tags || []).some((t) => t.keyword === keyword), 8000, 200));
      mark = trace().length;
      await press('l');
      const menuOpen = await waitFor(async () => ((await view.state()) || {}).menu, 3000, 100);
      await view.js(`(() => { const i = Array.from(document.querySelectorAll('.popmenu-item')).find((n) => n.querySelector('.lbl').textContent === ${JSON.stringify(TAG)}); if (!i) return false; i.click(); return true; })()`);
      await delay(400);
      await view.js(`(() => { const m = document.querySelector('.popmenu'); if (m) m.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); return true; })()`);
      const withTag = await waitFor(async () => {
        if (!keyword) return null;
        const found = await engine('search', { folder: 'INBOX', query: '', filters: { keyword }, limit: 50 });
        const subjects = new Set((found.messages || []).map((m) => m.subject));
        return seven.every((n) => subjects.has(subj(n))) && subjects.size === seven.length ? true : null;
      }, 20000, 700);
      ok('selTagBatch', tagReady && !!menuOpen && !!withTag && traced(mark, 'setTags').length === 4, { tagReady, menu: !!menuOpen, withTag: !!withTag, calls: traced(mark, 'setTags').map((m) => m.uids) });

      // Arrastar uma marcada (103, com a 102) para a pasta comum: as duas lá
      await clearSel();
      await selIs((x) => !x.selection.mode, 4000);
      await batchDone();
      const [u103, u102] = await uidsOf([103, 102]);
      const opened103 = await clickOpen(u103, 'u103');
      await realClick(u102, [mod]);
      const pair = !!(await selIs((x) => JSON.stringify(x.selection.uids) === sorted([u102, u103])));
      mark = trace().length;
      const drag = await view.js(`(() => {
        const row = document.querySelector('#list .msg[data-uid="${u103}"]');
        const folder = document.querySelector('#folders .folder[data-path=' + ${JSON.stringify(JSON.stringify(target))} + ']');
        if (!row || !folder) return null;
        const pre = { mode: selecting(), picked: isPicked([${u103}]), uids: [...state.list.sel.uids].length, single: document.body.classList.contains('single') };
        const dt = new DataTransfer();
        row.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
        let payload = null;
        try { payload = JSON.parse(dt.getData('application/x-palette-mail')); } catch { payload = null; }
        folder.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
        folder.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
        row.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt }));
        return { pre, kind: payload && payload.kind, keys: payload ? Object.keys(payload).sort().join(',') : null };
      })()`);
      const dropped = await allOn(target, [103, 102]);
      ok('selDragBatch', opened103 && pair && !!drag && drag.kind === 'selection' && drag.keys === 'kind,token' && !!dropped && !!(await noneOn('INBOX', [103, 102], 10000)) && traced(mark, 'move').length === 1, { opened103, pair, drag, dropped: !!dropped, moves: traced(mark, 'move').map((m) => m.uids), covers });

      // Ctrl+A e Ctrl+Z de verdade (contêiner: o run-smoke.sh aperta pelo xdotool quando a marca aparece)
      if (process.env.PALETTE_SMOKE_SELKEYS === '1') {
        await clearSel();
        await view.js(`document.getElementById('list').focus(); true`);
        wc.focus();
        const rows = ((await view.state()) || {}).messages.length;
        fs.writeFileSync(path.join(dir, 'sel-keys-a'), String(Date.now()));
        const all = await selIs((x) => x.selection.mode && x.selection.count === x.messages.length, 30000);
        await clearSel();
        const u105 = await uidOf(105);
        await clickOpen(u105, 'u105');
        await press('e');
        const out = await allOn(archive, [105]);
        const undoReady = await waitFor(async () => ((await view.state()) || {}).undo, 4000, 100);
        await view.js(`document.getElementById('list').focus(); true`);
        wc.focus();
        fs.writeFileSync(path.join(dir, 'sel-keys-z'), String(Date.now()));
        const backZ = await allOn('INBOX', [105], 30000);
        ok('selKeysReal', !!all && all.selection.count === rows && !!out && !!undoReady && !!backZ, { all: all && all.selection.count, rows, out: !!out, undo: !!undoReady, back: !!backZ });
      } else details.selKeysReal = 'só no contêiner Linux (xdotool)';

      // Com "Agrupar": a conversa (original + resposta) marcada com a 101 → E arquiva a conversa inteira
      await setGrouping(true);
      await openFolder('INBOX');
      await listReady('INBOX');
      await clearSel();
      await loaded([101, 106, 107]);
      // A 105 do Ctrl+Z acima volta ao topo com UID nova: antes dela assentar, o ⌘/Ctrl-clique na 101 caía na linha
      // vizinha (o lote arquivava as três marcadas, só que não estas) — por isso a lista parada e a conferência das UIDs
      await steady([CONV, `Re: ${CONV}`, 101, 105, 106, 107]);
      const conv = await waitFor(async () => {
        const st = await view.state();
        if (!st) return null;
        const a = st.messages.find((m) => m.subject === CONV);
        const b = st.messages.find((m) => m.subject === `Re: ${CONV}`);
        const row = a && b && st.convs.find((c) => c.includes(a.uid) && c.includes(b.uid));
        return row ? row : null;
      }, 20000, 400);
      const u101 = await uidOf(101);
      if (conv) {
        await view.click(`#list .msg[data-uids~="${conv[0]}"]`);
        await waitFor(async () => {
          const st = await view.state();
          return st && st.openUid && conv.includes(st.openUid);
        }, 8000);
        await realClick(u101, [mod]);
      }
      s = await selIs((x) => x.selection.count === 2);
      const convPicked = !!s && !!conv && [...conv, u101].every((u) => s.selection.uids.includes(u));
      mark = trace().length;
      if (s) await press('e');
      const convOut = await allOn(archive, [CONV, `Re: ${CONV}`, 101]);
      ok('selConvBatch', !!conv && !!s && s.selection.uids.length === 3 && convPicked && !!convOut && !!(await noneOn('INBOX', [CONV, `Re: ${CONV}`, 101], 10000)) && traced(mark, 'thread').length >= 1, { conv: !!conv, sel: s && s.selection.uids.length, picked: convPicked, out: !!convOut, threads: traced(mark, 'thread').length });

      // Trocar de pasta limpa a seleção
      await clearSel();
      const [u107, u106] = await uidsOf([107, 106]);
      await clickOpen(u107, 'u107');
      await realClick(u106, [mod]);
      const before = await selIs((x) => x.selection.count === 2);
      await openFolder(archive);
      await listReady(archive);
      const inArchive = await selection();
      await openFolder('INBOX');
      await listReady('INBOX');
      const backInbox = await selection();
      ok('selClearedOnFolder', !!before && !inArchive.mode && inArchive.count === 0 && !backInbox.mode && backInbox.count === 0, { before: !!before, inArchive, backInbox });

      // O log da etapa: sem assunto nem endereço dos enchimentos (e sem o nome da etiqueta nem o assunto da conversa)
      const log = fs.existsSync(callsLog) ? fs.readFileSync(callsLog).subarray(logMark).toString('utf8') : '';
      const leaks = ['Mensagem de enchimento', TAG, CONV].filter((t) => log.includes(t));
      if (/remetente\d{3}@/.test(log)) leaks.push('endereço de remetente');
      if (keyword && log.includes(keyword)) leaks.push('palavra-chave');
      ok('selLogClean', !leaks.length && trace().every((t) => Object.keys(t).sort().join() === 'at,method,uids'), { leaks, lines: log.split('\n').filter(Boolean).length });
    } finally {
      // Volta: agrupar ligado (o padrão), a etiqueta da etapa fora das mensagens e da conta, nada marcado
      await clearSel().catch(() => {});
      await setGrouping(true).catch(() => {});
      if (keyword) {
        try {
          const found = await engine('search', { folder: 'INBOX', query: '', filters: { keyword }, limit: 50 });
          const uids = (found.messages || []).map((m) => m.uid);
          if (uids.length) await engine('setTags', { folder: 'INBOX', uids, add: [], remove: [keyword] });
        } catch {
          /* a etiqueta fica: nada depende dela */
        }
      }
      await mail.updateTags(id, prevTags).catch(() => {});
      await openFolder('INBOX');
    }
  });

  // ---------- 12a. Pastas (1.6.0): criar pelo "+", nome recusado na tela, menu da pasta (botão direito e "…"), subpasta,
  // mover com V e arrastando, marcar tudo como lida, renomear com a filha aberta (a tela vai junto), "…" à vista na
  // janela estreita, apagar (mensagens na Lixeira, volta para a Entrada) e a Lixeira sem Renomear/Apagar ----------
  await step('pastas', async () => {
    const TOP = 'Smoke Pasta';
    const CHILD = `${TOP}/Filha`;
    const RENAMED = 'Smoke Renomeada';
    const trash = pathOf('trash', 'Trash');
    const [byKey, byDrag] = [117, 116].map(FIXTURES.filler);
    const toasts = new Set();
    const serverPaths = async () => (await engine('folders', {})).map((f) => f.path);
    const sel = (p) => `#folders .folder[data-path=${JSON.stringify(p)}]`;
    // Esc na tela do e-mail (o de cima vai para a barra lateral): fecha menu, modal ou gaveta
    const viewEsc = () => view.js(`(() => { const t = document.querySelector('.popmenu') || document.body; t.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); return true; })()`);
    const menuOf = async (p, how = 'more') => {
      await viewEsc();
      const opened = await view.js(`(() => {
        const b = document.querySelector(${JSON.stringify(sel(p))});
        if (!b) return false;
        if (${JSON.stringify(how)} === 'context') {
          const r = b.getBoundingClientRect();
          b.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 20, clientY: r.top + r.height / 2 }));
          return true;
        }
        const m = b.closest('.folder-row') && b.closest('.folder-row').querySelector('.folder-more');
        if (!m || m.hidden) return false;
        m.click();
        return true;
      })()`);
      if (!opened) return null;
      const s = await waitFor(async () => ((await view.state()) || {}).menu, 3000);
      return s ? s.items : null;
    };
    const pick = (label) => view.js(`(() => { const i = Array.from(document.querySelectorAll('.popmenu-item')).find((n) => n.querySelector('.lbl').textContent === ${JSON.stringify(label)}); if (!i) return false; i.click(); return true; })()`);
    const modalIs = (kind) => waitFor(async () => ((await view.state()) || {}).modal === kind, 4000);
    const toastSeen = (text, timeout = 15000) => waitFor(async () => (await seenToasts(toasts)) && toasts.has(text), timeout, 200);

    await openFolder('INBOX');
    // Criar pelo "+": "a/b" fica no modal (o separador do servidor), sem ir ao servidor; depois cria no topo
    await view.click('#folders .folder-add');
    const createOpen = !!(await modalIs('folder-create'));
    await view.set('#folder-name', 'a/b');
    await view.click('#folder-ok');
    const refused = await waitFor(async () => {
      const s = await view.state();
      return s && s.modal === 'folder-create' && s.modalError ? s.modalError : null;
    }, 3000);
    ok('folderNameRefusedLocally', createOpen && !!refused && /separador/.test(refused) && !(await serverPaths()).some((p) => p === 'a' || p === 'a/b'), refused);
    await view.set('#folder-name', TOP);
    await view.click('#folder-ok');
    const created = await toastSeen(`Pasta “${TOP}” criada`);
    ok('folderCreated', !!created && !!(await waitFor(() => view.visible(sel(TOP)), 5000)) && (await serverPaths()).includes(TOP), [...toasts]);
    // Menu pelo botão direito: as quatro ações de uma pasta própria; Esc fecha
    const items = await menuOf(TOP, 'context');
    await viewEsc();
    const closed = !!(await waitFor(async () => !((await view.state()) || {}).menu, 2000));
    ok('folderMenu', JSON.stringify(items) === JSON.stringify(['Nova subpasta…', 'Renomear ou mover…', 'Marcar todas como lidas', 'Apagar pasta…']) && closed, items);
    // Subpasta pelo "…"
    await menuOf(TOP);
    await pick('Nova subpasta…');
    const subForm = (await modalIs('folder-create')) && (await view.js(`(document.getElementById('folder-parent') || {}).value`));
    await view.set('#folder-name', 'Filha');
    await view.click('#folder-ok');
    ok('folderSubCreated', subForm === TOP && !!(await toastSeen('Pasta “Filha” criada')) && (await serverPaths()).includes(CHILD), { subForm, toasts: [...toasts] });
    // V no leitor → "Mover para…" filtrado → Enter
    if (await openMessage(await messageUid(byKey))) {
      await view.js(`document.body.focus()`);
      await view.key('#list', 'v');
      if (await modalIs('folder-picker')) {
        await view.set('#folder-filter', 'Filha');
        await view.key('#folder-filter', 'Enter');
      }
    }
    ok('folderMoveKey', !!(await findOnServer(CHILD, byKey)));
    // Arrastar a linha para a pasta do painel (eventos de arrastar sintéticos, com o DataTransfer da própria linha)
    await openFolder('INBOX');
    const dragUid = await messageUid(byDrag);
    const drag = dragUid
      ? await view.js(`(() => {
          const row = document.querySelector('#list .msg[data-uid="${dragUid}"]');
          const target = document.querySelector(${JSON.stringify(sel(TOP))});
          if (!row || !target) return null;
          const dt = new DataTransfer();
          row.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
          const over = new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt });
          target.dispatchEvent(over);
          target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
          row.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt }));
          return { types: Array.from(dt.types), accepted: over.defaultPrevented };
        })()`)
      : null;
    ok('folderDrop', !!drag && drag.accepted && !!(await findOnServer(TOP, byDrag)), drag);
    // Marcar tudo como lida: a mensagem arrastada para a pasta de cima volta a não lida pelo motor (conferido: a pasta
    // tem 1 ou mais não lidas antes) e o menu marca
    const top = await findOnServer(TOP, byDrag, 3000);
    if (top) await engine('setFlags', { folder: TOP, uids: [top.uid], add: [], remove: ['\\Seen'] });
    const unseenBefore = ((await engine('folders', {})) || []).find((f) => f.path === TOP);
    await menuOf(TOP);
    await pick('Marcar todas como lidas');
    const marked = await toastSeen(`Pasta “${TOP}” marcada como lida`);
    const unseenTop = (await engine('folders', {})).find((f) => f.path === TOP);
    ok('folderMarkRead', !!top && !!unseenBefore && unseenBefore.unseen >= 1 && !!marked && !!unseenTop && unseenTop.unseen === 0, { antes: unseenBefore && unseenBefore.unseen, depois: unseenTop && unseenTop.unseen });
    // Renomear a de cima com a filha aberta: a tela segue para o caminho novo
    await openFolder(CHILD);
    await menuOf(TOP);
    await pick('Renomear ou mover…');
    if (await modalIs('folder-rename')) {
      await view.set('#folder-name', RENAMED);
      await view.click('#folder-ok');
    }
    const followed = await waitFor(async () => {
      const s = await view.state();
      return s && s.folder === `${RENAMED}/Filha` && !s.loading && s.messages.some((m) => m.subject === byKey) ? s.folder : null;
    }, 15000, 300);
    const paths = await serverPaths();
    ok('folderRenameFollows', !!followed && !!(await toastSeen(`Pasta “${RENAMED}” renomeada`, 3000)) && paths.includes(`${RENAMED}/Filha`) && !paths.includes(TOP), { followed, toasts: [...toasts] });
    // Janela estreita (gaveta): o "…" fica à vista sem passar o mouse
    const [w, h] = win.getSize();
    win.setSize(860, h);
    await delay(400);
    await view.click('#menu-btn');
    await delay(300);
    const narrow = await view.js(`(() => {
      const b = document.querySelector(${JSON.stringify(sel(RENAMED))});
      const m = b && b.closest('.folder-row').querySelector('.folder-more');
      if (!m) return null;
      const r = m.getBoundingClientRect();
      return { width: innerWidth, opacity: getComputedStyle(m).opacity, shown: !m.hidden && r.width > 0 && r.height > 0 };
    })()`);
    await viewEsc();
    win.setSize(w, h);
    await delay(400);
    ok('folderMoreNarrow', !!narrow && narrow.width <= 900 && narrow.opacity === '1' && narrow.shown, narrow);
    // Apagar: o modal fala da subpasta e da Lixeira; as mensagens vão para lá e a tela volta para a Entrada
    await menuOf(RENAMED);
    await pick('Apagar pasta…');
    const asked = (await modalIs('folder-delete')) && (await view.text('#modal-root .modal'));
    if (asked) await view.click('#confirm-ok');
    const back = await waitFor(async () => {
      const s = await view.state();
      return s && s.folder === 'INBOX' && !s.folders.some((f) => f.path.startsWith(RENAMED)) ? true : null;
    }, 20000, 300);
    const gone = !(await serverPaths()).some((p) => p.startsWith(RENAMED));
    const inTrash = !!(await findOnServer(trash, byKey)) && !!(await findOnServer(trash, byDrag));
    ok('folderDeleted', !!asked && /1 subpasta/.test(asked) && /Lixeira/.test(asked) && !!back && gone && inTrash && !!(await toastSeen('Pasta apagada · 2 mensagens na Lixeira', 3000)), { asked, back, gone, inTrash, toasts: [...toasts] });
    // A Lixeira não se renomeia nem se apaga; a conta continua recebendo (vigia de pé)
    const trashItems = await menuOf(trash);
    await viewEsc();
    ok('folderSpecialMenu', Array.isArray(trashItems) && !trashItems.some((x) => /Renomear|Apagar/.test(x)) && trashItems.includes('Marcar todas como lidas'), trashItems);
    ok('folderWatcherOnline', stateName() === 'online', stateName());
    // As mensagens movidas voltam para a Entrada (as etapas seguintes contam com a lista inteira)
    for (const subject of [byKey, byDrag]) {
      const m = await findOnServer(trash, subject, 3000);
      if (m) await engine('move', { folder: trash, uids: [m.uid], to: 'inbox' }).catch(() => null);
    }
    await openFolder('INBOX');
  });

  // ---------- 12b. (1.7) Esvaziar a Lixeira e o Spam: o botão do cabeçalho, a confirmação com a contagem (Cancelar não
  // apaga), o fim (toast, nada no servidor, o botão sai), o Spam pelo menu da pasta e o vigia de pé ----------
  await step('esvaziar', async () => {
    const trash = pathOf('trash', 'Trash');
    const junk = pathOf('junk', 'Junk');
    const SUBJ = ['Smoke esvaziar 1', 'Smoke esvaziar 2', 'Smoke esvaziar 3'];
    const toasts = new Set();
    const toastSeen = (re, timeout = 30000) => waitFor(async () => (await seenToasts(toasts)) && [...toasts].find((t) => re.test(t)), timeout, 200);
    const modalIs = (kind) => waitFor(async () => ((await view.state()) || {}).modal === kind, 6000);
    const viewEsc = () => view.js(`(() => { const t = document.querySelector('.popmenu') || document.body; t.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); return true; })()`);
    const LABEL = 'Esvaziar Lixeira — apaga tudo para sempre';
    const button = () => view.js(`(() => { const b = document.querySelector('#list-head .empty-folder'); return b ? b.getAttribute('aria-label') : null; })()`);
    const left = async (folder) => ((await engine('search', { folder, query: 'Smoke esvaziar', limit: 20 })).messages || []).filter((m) => SUBJ.includes(m.subject)).length;
    // 3 mensagens da etapa: 2 na Lixeira, 1 no Spam
    for (const subject of SUBJ) await sendDirect(outgoing(subject, null, 'Para esvaziar.'));
    const got = [];
    for (const subject of SUBJ) got.push(await findOnServer('INBOX', subject, 30000));
    if (got.every(Boolean)) {
      await engine('move', { folder: 'INBOX', uids: [got[0].uid, got[1].uid], to: 'trash' });
      await engine('move', { folder: 'INBOX', uids: [got[2].uid], to: 'junk' });
    }
    await findOnServer(trash, SUBJ[1], 10000);
    await findOnServer(junk, SUBJ[2], 10000);
    await openFolder(trash);
    const shown = await waitFor(async () => ((await button()) === LABEL ? LABEL : null), 10000);
    const plan = await engine('emptyFolder', { folder: trash, dryRun: true }).catch(() => null);
    const n = plan && Number.isInteger(plan.messages) ? plan.messages : 0;
    ok('emptyButton', !!shown && !!plan && plan.kind === 'trash' && n >= 2, { shown, plan });
    // Cancelar não apaga
    await view.click('#list-head .empty-folder');
    const asked = (await modalIs('confirm')) && (await view.text('#modal-root .modal'));
    const startsOnCancel = await view.js(`document.activeElement && document.activeElement.id`);
    await view.click('#confirm-cancel');
    await delay(800);
    ok('emptyCancelKeeps', !!asked && /Esvaziar a Lixeira\?/.test(asked) && asked.includes(`As ${n.toLocaleString('pt-BR')} mensagens da Lixeira`) && /para sempre/.test(asked) && startsOnCancel === 'confirm-cancel' && (await left(trash)) === 2, { asked, startsOnCancel });
    // Confirmar: as fatias até o fim; o toast, nada no servidor e o botão sai
    await view.click('#list-head .empty-folder');
    if (await modalIs('confirm')) await view.click('#confirm-ok');
    const doneToast = await toastSeen(/^Lixeira esvaziada · /);
    const after = await engine('emptyFolder', { folder: trash, dryRun: true }).catch(() => null);
    const screenAfter = await waitFor(async () => {
      const s = await view.state();
      return s && s.folder === trash && !s.loading && !s.emptying && s.messages.length === 0 && !(await button()) ? true : null;
    }, 10000);
    ok('emptyDone', !!after && after.messages === 0 && (await left(trash)) === 0 && !!screenAfter, { after, screenAfter });
    ok('emptyToast', doneToast === `Lixeira esvaziada · ${n.toLocaleString('pt-BR')} ${n === 1 ? 'mensagem apagada' : 'mensagens apagadas'} para sempre`, { doneToast, n });
    // Spam pelo menu da pasta ("Esvaziar Spam…"), com a lista dele carregada (a contagem do painel segue a página)
    await openFolder(junk);
    await waitFor(async () => {
      const s = await view.state();
      return s && s.folder === junk && !s.loading && s.messages.some((m) => m.subject === SUBJ[2]) ? true : null;
    }, 10000);
    await viewEsc();
    await view.js(`(() => { const b = document.querySelector('#folders .folder[data-path=' + ${JSON.stringify(JSON.stringify(junk))} + ']'); const m = b && b.closest('.folder-row').querySelector('.folder-more'); if (!m || m.hidden) return false; m.click(); return true; })()`);
    const items = (await waitFor(async () => ((await view.state()) || {}).menu, 3000) || {}).items || [];
    await view.js(`(() => { const i = Array.from(document.querySelectorAll('.popmenu-item')).find((n) => n.querySelector('.lbl').textContent === 'Esvaziar Spam…'); if (!i) return false; i.click(); return true; })()`);
    const askedJunk = (await modalIs('confirm')) && (await view.text('#modal-root .modal'));
    if (askedJunk) await view.click('#confirm-ok');
    const junkToast = await toastSeen(/^Spam esvaziado · /);
    ok('emptySpam', items.includes('Esvaziar Spam…') && !!askedJunk && /Esvaziar o Spam\?/.test(askedJunk) && !!junkToast && (await left(junk)) === 0, { items, askedJunk, junkToast });
    ok('emptyWatcherOnline', stateName() === 'online', stateName());
    await openFolder('INBOX');
  });

  // ---------- 11c. (1.7) Painel de pastas recolhível: ≡, gaveta, "Fixar ao lado", ⌘B/Ctrl+B e a preferência no perfil ----------
  await step('painel', async () => {
    const shortcut = process.platform === 'darwin' ? '⌘B' : 'Ctrl+B';
    const prefOnDisk = () => {
      try {
        const v = (JSON.parse(fs.readFileSync(path.join(userData, 'palette.json'), 'utf8')).settings || {}).mailFoldersCollapsed;
        return typeof v === 'boolean' ? v : null;
      } catch {
        return null;
      }
    };
    const pane = () => view.js(`(() => {
      const s = window.__mailSmoke && window.__mailSmoke.state();
      const p = document.getElementById('folders-pane');
      const cs = getComputedStyle(p);
      const r = p.getBoundingClientRect();
      const b = document.getElementById('menu-btn');
      const a = document.activeElement;
      return Object.assign({}, s && s.pane, {
        folders: !!(s && s.folders && s.folders.length),
        shown: cs.visibility === 'visible' && r.right > 0 && r.width > 0,
        position: cs.position,
        menuShown: getComputedStyle(b).display !== 'none' && b.getBoundingClientRect().width > 0,
        backdrop: !document.getElementById('drawer-backdrop').hidden,
        focusInPane: p.contains(a),
        active: a && a !== document.body ? a.id || (a.dataset && a.dataset.path) || a.className : 'body',
        readerW: Math.round(document.getElementById('reader').getBoundingClientRect().width),
        width: innerWidth,
      });
    })()`);
    const settled = (pred, timeout = 3000) => waitFor(async () => {
      const p = await pane();
      return p && !p.animating && pred(p) ? p : null;
    }, timeout, 100);
    const viewEsc = () => view.js(`(() => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); return true; })()`);
    // ⌘B/Ctrl+B pelo caminho de entrada do Chromium (não por um KeyboardEvent montado na página)
    const pressB = async () => {
      const modifiers = [process.platform === 'darwin' ? 'meta' : 'control'];
      wc.focus();
      wc.sendInputEvent({ type: 'keyDown', keyCode: 'B', modifiers });
      wc.sendInputEvent({ type: 'keyUp', keyCode: 'B', modifiers });
      await delay(150);
    };
    await openFolder('INBOX');
    const before = await pane();
    // ≡ ao lado: recolhe; o leitor ganha a largura do painel; o main grava no palette.json
    await view.click('#menu-btn');
    const collapsed = await settled((p) => p.mode === 'collapsed' && !p.shown);
    ok('paneCollapse', !!before && before.width > 900 && before.mode === 'side' && before.menuShown && before.shown && before.title === `Recolher pastas (${shortcut})` && !!collapsed && collapsed.position === 'absolute' && collapsed.readerW >= before.readerW + 150 && collapsed.title === `Mostrar pastas (${shortcut})` && !collapsed.backdrop, { before, collapsed });
    const savedOn = await waitFor(() => (prefOnDisk() === true ? true : null), 8000, 200);
    // Recarregar a conta (⌘R): a tela nova pergunta ao main (mail:info) e já abre recolhida
    manager.reload(id);
    await delay(500);
    const reloaded = await waitFor(async () => {
      const p = await pane();
      return p && p.folders && p.mode ? p : null;
    }, 20000, 300);
    // Gaveta: o ≡ abre por cima com o foco na pasta aberta; Esc fecha e devolve o foco ao ≡; escolher uma pasta fecha
    await view.click('#menu-btn');
    const drawer = await settled((p) => p.drawer && p.shown && p.backdrop);
    await viewEsc();
    const escaped = await pane();
    await view.click('#menu-btn');
    await settled((p) => p.drawer && p.shown);
    await view.click(`#folders .folder[data-path=${JSON.stringify(pathOf('sent', 'Sent'))}]`);
    const chose = await waitFor(async () => {
      const p = await pane();
      const s = await view.state();
      return p && s && s.folder === pathOf('sent', 'Sent') && !p.drawer && !p.backdrop ? p : null;
    }, 8000, 200);
    ok('paneDrawer', !!reloaded && reloaded.collapsed === true && reloaded.mode === 'collapsed' && !reloaded.shown && !!drawer && drawer.position === 'absolute' && drawer.focusInPane && drawer.active === 'INBOX' && !!escaped && !escaped.drawer && !escaped.backdrop && escaped.active === 'menu-btn' && !!chose && chose.active === 'list', { reloaded, drawer, escaped, chose });
    // "Fixar ao lado": o painel volta ao lugar e o main grava false
    await openFolder('INBOX');
    await view.click('#menu-btn');
    await settled((p) => p.drawer && p.shown);
    await view.click('#pane-pin');
    const pinned = await settled((p) => p.mode === 'side' && p.shown && !p.drawer);
    const savedOff = await waitFor(() => (prefOnDisk() === false ? true : null), 8000, 200);
    ok('panePin', !!pinned && pinned.position !== 'absolute' && !pinned.backdrop && pinned.title === `Recolher pastas (${shortcut})` && savedOff === true, { pinned, savedOff, disk: prefOnDisk() });
    ok('panePref', savedOn === true && savedOff === true && !!reloaded && reloaded.collapsed === true, { savedOn, savedOff, reloadedCollapsed: reloaded && reloaded.collapsed });
    // ⌘B/Ctrl+B de verdade: recolhe e mostra de novo (a preferência acompanha)
    await pressB();
    const byKey = await settled((p) => p.mode === 'collapsed');
    const keyOn = await waitFor(() => (prefOnDisk() === true ? true : null), 8000, 200);
    await pressB();
    const byKeyBack = await settled((p) => p.mode === 'side' && p.shown);
    const keyOff = await waitFor(() => (prefOnDisk() === false ? true : null), 8000, 200);
    ok('paneShortcut', !!byKey && !!byKeyBack && keyOn === true && keyOff === true, { byKey: byKey && byKey.mode, byKeyBack: byKeyBack && byKeyBack.mode, keyOn, keyOff });
    // a etapa termina com o painel ao lado (as seguintes clicam nas pastas)
    if (prefOnDisk() !== false) await view.js('setFoldersCollapsed(false); true');
    await openFolder('INBOX');
  });

  // ---------- 11d. (1.8) Larguras das pastas e da lista (arrastar de verdade, a medida no perfil) e "Ampliar leitura" ----------
  await step('larguras', async () => {
    const onDisk = () => {
      try {
        return JSON.stringify((JSON.parse(fs.readFileSync(path.join(userData, 'palette.json'), 'utf8')).settings || {}).mailPaneWidths || null);
      } catch {
        return null;
      }
    };
    const layout = () => view.js(`(() => {
      const s = window.__mailSmoke && window.__mailSmoke.state();
      if (!s || !s.layout) return null;
      const shown = (id) => { const n = document.getElementById(id); return getComputedStyle(n).visibility === 'visible' && n.getClientRects().length > 0 && n.getBoundingClientRect().right > 0; };
      const b = document.querySelector('#reader-actions .tool.wide');
      const bar = document.getElementById('reader-actions');
      return { ...s.layout, folderCount: (s.folders || []).length, foldersShown: shown('folders-pane'), panes: Math.round(document.getElementById('panes').getBoundingClientRect().width), open: s.openUid, pressed: b ? b.getAttribute('aria-pressed') : null, fits: bar ? bar.scrollWidth <= bar.clientWidth : null };
    })()`);
    const drag = async (split, dx) => {
      const start = await layout();
      const p = await view.js(`(() => { const r = document.getElementById(${JSON.stringify(split)}).getBoundingClientRect(); return { x: Math.round(r.left) + 2, y: Math.round(r.top + r.height / 2) }; })()`);
      const at = (type, x, extra = {}) => wc.sendInputEvent({ type, x, y: p.y, button: 'left', ...extra });
      at('mouseMove', p.x);
      at('mouseDown', p.x, { clickCount: 1 });
      await delay(60);
      for (let i = 1; i <= 5; i++) {
        at('mouseMove', p.x + Math.round((dx * i) / 5), { modifiers: ['leftButtonDown'] });
        await delay(40);
      }
      // ao vivo, com o botão ainda apertado (com quadros lentos a tela leva um pouco a chegar no fim do arrasto)
      const pane = split === 'split-list' ? 'list' : 'folders';
      const live = (await waitFor(async () => {
        const l = await layout();
        return l && l.dragging === pane && l[pane] === start[pane] + dx ? l : null;
      }, 3000, 50)) || (await layout());
      at('mouseUp', p.x + dx, { clickCount: 1 });
      await delay(200);
      return live;
    };
    await openFolder('INBOX');
    const before = await layout();
    const live = await drag('split-list', -60);
    await drag('split-folders', -30);
    const after = await layout();
    ok('paneDrag', !!before && before.widths.folders === null && before.widths.list === null && live && live.dragging === 'list' && live.list === before.list - 60 && after.list === before.list - 60 && after.folders === before.folders - 30 && after.reader === before.reader + 90 && after.dragging === null, { before, live, after });
    const wanted = JSON.stringify({ folders: before.folders - 30, list: before.list - 60 });
    const saved = await waitFor(() => (onDisk() === wanted ? true : null), 8000, 200);
    manager.reload(id);
    await delay(500);
    const reloaded = await waitFor(async () => {
      const l = await layout();
      return l && l.folderCount && l.list ? l : null;
    }, 20000, 300);
    ok('paneWidthPref', saved === true && !!reloaded && reloaded.folders === before.folders - 30 && reloaded.list === before.list - 60, { saved, disk: onDisk(), reloaded });
    // "Ampliar leitura" com uma mensagem de verdade: o botão, o Esc, e o corpo sem recarregar
    await openFolder('INBOX');
    const first = await waitFor(() => view.js(`(() => { const r = document.querySelector('#list .msg[data-uid]'); if (!r) return null; r.click(); return Number(r.dataset.uid); })()`), 15000, 300);
    await waitFor(() => view.js(`!!document.getElementById('body-frame') && !!document.querySelector('#reader-actions .tool.wide')`), 15000, 200);
    await view.js(`document.getElementById('body-frame').__mesmo = 1; true`);
    await view.click('#reader-actions .tool.wide');
    await delay(200);
    const wide = await layout();
    const same = await view.js(`!!(document.getElementById('body-frame') || {}).__mesmo`);
    await shot('mail-wide.png', wc);
    await view.js(`document.activeElement && document.activeElement.blur(); document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); true`);
    await delay(200);
    const back = await layout();
    ok('paneReaderWide', !!first && !!wide && wide.wide && !wide.listShown && !wide.foldersShown && wide.reader === wide.panes && wide.pressed === 'true' && wide.fits && same && !!back && !back.wide && back.listShown && back.foldersShown && back.open === wide.open && back.list === before.list - 60, { first, wide, same, back });
    // Depois de um clique no texto do e-mail (iframe), T e Esc de verdade (contêiner: o run-smoke.sh aperta pelo xdotool)
    // passam pelo main (body-keys.js): o sendInputEvent entregaria a tecla também à página
    if (process.env.PALETTE_SMOKE_SELKEYS === '1') {
      const spot = await view.js(`(() => { const r = document.getElementById('body-frame').getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + Math.min(r.height, 160) / 2) }; })()`);
      wc.focus();
      // Clica até o teclado estar mesmo no quadro do corpo (logo depois de ele aparecer, o clique marca só o iframe)
      const inBody = await waitFor(async () => {
        await cdpClick(spot.x, spot.y);
        await delay(150);
        return (wc.focusedFrame && wc.focusedFrame !== wc.mainFrame) || null;
      }, 5000, 100);
      await view.js(`window.__pageKeys = 0; document.addEventListener('keydown', (e) => { if (e.isTrusted) window.__pageKeys++; }, true); true`);
      fs.writeFileSync(path.join(dir, 'body-key-t'), String(Date.now()));
      const keyWide = await waitFor(async () => ((await layout()) || {}).wide || null, 30000, 100);
      fs.writeFileSync(path.join(dir, 'body-key-esc'), String(Date.now()));
      const keyBack = await waitFor(async () => { const l = await layout(); return l && !l.wide && l.listShown ? l : null; }, 30000, 100);
      const pageKeys = await view.js('window.__pageKeys'); // 0: a tecla de verdade não passou pela página
      ok('paneBodyKeys', !!inBody && !!keyWide && !!keyBack && pageKeys === 0, { inBody, keyWide, keyBack: !!keyBack, pageKeys });
    } else details.paneBodyKeys = 'só no contêiner Linux (xdotool)';
    // Dois cliques em cada divisória: o padrão, também no perfil (as etapas seguintes medem a tela de sempre)
    for (const split of ['split-list', 'split-folders']) {
      const p = await view.js(`(() => { const r = document.getElementById(${JSON.stringify(split)}).getBoundingClientRect(); return { x: Math.round(r.left) + 2, y: Math.round(r.top + r.height / 2) }; })()`);
      for (const n of [1, 2]) {
        wc.sendInputEvent({ type: 'mouseDown', x: p.x, y: p.y, button: 'left', clickCount: n });
        wc.sendInputEvent({ type: 'mouseUp', x: p.x, y: p.y, button: 'left', clickCount: n });
      }
      await delay(200);
    }
    const reset = await layout();
    const cleared = await waitFor(() => (onDisk() === '{"folders":null,"list":null}' ? true : null), 8000, 200);
    ok('paneReset', !!reset && reset.list === before.list && reset.folders === before.folders && cleared === true, { reset, disk: onDisk() });
    if (cleared !== true) await view.js(`choosePaneWidth('list', null); choosePaneWidth('folders', null); true`);
    await openFolder('INBOX');
  });

  // ---------- 12a. Arquivos arrastados do computador (1.9): em cima do texto do e-mail (iframe, outro processo) abre o
  // editor; com ele aberto anexam; pasta tem aviso; o e-mail chega com os três; o temporário do que não veio do disco sai.
  // No contêiner (PALETTE_SMOKE_SELKEYS), arrastos do X11 de verdade: drag-source.py (GTK) + xdotool ----------
  await step('arrastar', async () => {
    const dropDir = path.join(dir, 'arrastar');
    fs.mkdirSync(path.join(dropDir, 'Pasta do smoke'), { recursive: true });
    const put = (name, size) => {
      const file = path.join(dropDir, name);
      fs.writeFileSync(file, Buffer.alloc(size, 65));
      return file;
    };
    const one = put('relatório final.txt', 1234);
    const two = put('planilha.csv', 77);
    const dropLogFile = path.join(app.getPath('userData'), 'calls.log');
    const readLog = () => (fs.existsSync(dropLogFile) ? fs.readFileSync(dropLogFile, 'utf8') : '');
    const logFrom = readLog().length;
    const tmpRoot = path.join(app.getPath('userData'), 'mail-tmp');
    const tmpCount = () => (fs.existsSync(tmpRoot) ? fs.readdirSync(tmpRoot).length : 0);
    const tmpBefore = tmpCount();
    const look = () => view.js(`(() => {
      const z = document.getElementById('drop-zone');
      return {
        zone: z.hidden ? null : z.dataset.mode, title: z.querySelector('b').textContent,
        away: document.body.classList.contains('pointer-away'),
        open: !document.getElementById('compose').hidden,
        files: Array.from(document.querySelectorAll('#compose-files .file-chip[data-token] .file-name')).map((n) => n.textContent),
        active: (document.activeElement || {}).id || '',
        toasts: Array.from(document.querySelectorAll('#toasts .toast:not(.leaving)')).map((n) => n.textContent),
      };
    })()`);
    const discard = async () => {
      await view.js(`(() => { const c = state.compose; if (c) { c.attachments = []; renderComposeFiles(); } return true; })()`);
      if (!(await composeOpen())) return;
      await view.set('#compose [name="to"]', '');
      await view.click('#compose-discard');
      await delay(200);
      await view.js(`(() => { const b = document.querySelector('#modal-root .btn.danger, #modal-root .btn.primary'); if (b) b.click(); return true; })()`);
      await waitFor(async () => !(await composeOpen()), 5000);
    };
    await openFolder('INBOX');
    await waitFor(() => view.js(`(() => { const r = document.querySelector('#list .msg[data-uid]'); if (!r) return null; r.click(); return true; })()`), 15000, 300);
    await waitFor(() => view.js(`!!document.getElementById('body-frame')`), 15000, 200);
    await delay(400);
    const spot = await view.js(`(() => { const r = document.getElementById('body-frame').getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + Math.min(r.height, 160) / 2) }; })()`);
    const dbg = wc.debugger;
    const mine = !dbg.isAttached();
    if (mine) dbg.attach('1.3');
    const drag = (type, x, y, files) =>
      Promise.race([dbg.sendCommand('Input.dispatchDragEvent', { type, x, y, data: { items: [], files, dragOperationsMask: 1 } }).catch((e) => String(e)), delay(1500)]);
    const over = async (x, y, files) => {
      let s = null;
      for (let i = 0; i < 3 && !(s && s.zone); i++) {
        if (i) details.dropRetries = (details.dropRetries || 0) + 1;
        await view.js('setPointerAway(true); true'); // o mouse da pessoa pode estar em cima da janela (Mac)
        await delay(250); // o corpo só sai do caminho do mouse no quadro seguinte
        await drag('dragEnter', x, y, files);
        await drag('dragOver', x + 1, y + 1, files);
        await drag('dragOver', x + 2, y + 1, files);
        await delay(100);
        s = await look();
      }
      return s;
    };
    // Soltar e conferir; o mouse da pessoa passando por cima da janela esconde a área no meio: de novo
    const dropUntil = async (x, y, files, done) => {
      for (let i = 0; i < 3; i++) {
        if (i) {
          details.dropRetries = (details.dropRetries || 0) + 1;
          await over(x, y, files);
        }
        await drag('drop', x + 2, y + 1, files);
        const s = await waitFor(async () => { const now = await look(); return done(now) ? now : null; }, 5000, 100);
        if (s) return s;
      }
      return null;
    };
    try {
      const subject = `Palette smoke arrastado ${stamp}`;
      const overBody = await over(spot.x, spot.y, [one]);
      await shot('mail-drop.png', wc);
      const opened = await dropUntil(spot.x, spot.y, [one], (s) => s.open && s.files.length === 1);
      ok('dropOpensEditor', overBody.zone === 'new' && overBody.title === 'Solte para escrever um e-mail' && !!opened && opened.files[0] === 'relatório final.txt' && opened.active === 'c-to' && opened.zone === null, { overBody, opened });
      const overList = await over(400, 300, [two, path.join(dropDir, 'Pasta do smoke')]);
      await shot('mail-drop-editor.png', wc);
      const more = await dropUntil(400, 300, [two, path.join(dropDir, 'Pasta do smoke')], (s) => s.files.length === 2 && s.toasts.length > 0);
      ok('dropAttaches', overList.zone === 'attach' && overList.title === 'Solte para anexar' && !!more && more.files.join() === 'relatório final.txt,planilha.csv', { overList, more });
      ok('dropFolderNotice', !!more && more.toasts.some((t) => t === '“Pasta do smoke” é uma pasta: compacte em .zip para anexar.'), more && more.toasts);
      // Sem arquivo por trás (imagem arrastada do navegador): um File da página, sem caminho
      await view.js(`dropFiles([new File([new Uint8Array(555)], 'da página.png', { type: 'image/png' })]).then(() => true)`);
      const third = await waitFor(async () => { const s = await look(); return s.files.length === 3 ? s : null; }, 8000, 100);
      const tmpDuring = tmpCount();
      await setCompose({ to: 'ana@palette.test', subject, body: 'Com arquivos arrastados.' });
      const sent = await sendCompose();
      const arrived = sent.closed ? await findOnServer('INBOX', subject, 25000) : null;
      const message = arrived ? await engine('open', { folder: 'INBOX', uid: arrived.uid, markSeen: false }) : null;
      const names = message ? (message.attachments || []).filter((a) => !a.inline).map((a) => `${a.filename}:${a.size}`).sort() : [];
      ok('dropSent', !!third && names.join() === ['relatório final.txt:1234', 'planilha.csv:77', 'da página.png:555'].sort().join(), { names, error: sent.error });
      ok('dropTempCleared', tmpDuring === tmpBefore + 1 && !!(await waitFor(() => (tmpCount() === tmpBefore ? true : null), 5000, 100)), { before: tmpBefore, during: tmpDuring, after: tmpCount() });
      ok('dropDiskKept', fs.existsSync(one) && fs.existsSync(two));
    } finally {
      if (mine) {
        try {
          dbg.detach();
        } catch {}
      }
    }
    // Arrastos do sistema de verdade (contêiner): o run-smoke.sh faz com o mouse (xdotool) o que cada arquivo drop-N pede
    // e responde com drop-N.ok. O que importa é por onde o ponteiro sai do texto do e-mail antes de o arrasto entrar
    // direto nele: para uma janela por cima do texto (o Finder, o Explorer), da lista ou da barra, e para fora
    if (process.env.PALETTE_SMOKE_SELKEYS === '1') {
      await discard();
      await openFolder('INBOX');
      await openMessage(await messageUid(FIXTURES.attachments)); // tem uma imagem no texto (um quadrado teal)
      await delay(600);
      const w = win.getContentBounds();
      const v = manager.entries.get(id).view.getBounds();
      const at = (x, y) => `${Math.round(w.x + v.x + x)} ${Math.round(w.y + v.y + y)}`;
      const box = await view.js(`(() => { const b = document.getElementById('body-frame').getBoundingClientRect(); const l = document.getElementById('list').getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height, listX: l.left + l.width / 2, listY: l.top + 200, vh: window.innerHeight }; })()`);
      const text = { x: box.x + box.w * 0.6, y: box.y + Math.min(box.h, box.vh - box.y) / 2 };
      let n = 0;
      const mouse = async (...lines) => {
        const file = path.join(dir, `drop-${++n}`);
        fs.writeFileSync(`${file}.tmp`, `${lines.join('\n')}\n`);
        fs.renameSync(`${file}.tmp`, file);
        return !!(await waitFor(() => (fs.existsSync(`${file}.ok`) ? true : null), 20000, 50));
      };
      const until = async (fn, ms = 5000) => !!(await waitFor(async () => (fn(await look()) ? true : null), ms, 60));
      const files = [one, two].map((f) => `arquivo ${f}`);
      const origin = (x, y) => [`origem ${at(x, y)}`, ...files]; // janelinha de 50×40 px
      const onText = `vai ${at(text.x, text.y)}`;
      const nudge = `vai ${at(text.x + 4, text.y + 2)}`;
      const steps = {};
      // 1. A janela de onde vem o arquivo está por cima do texto
      const src = { x: box.x + 12, y: text.y - 20 };
      const onSrc = `vai ${at(src.x + 25, src.y + 20)}`;
      await mouse(...origin(src.x, src.y), onText, nudge);
      steps.inside = await until((s) => !s.away);
      await mouse(onSrc);
      steps.leavesCovered = await until((s) => s.away);
      await mouse('aperta', `vai ${at(src.x + 40, src.y + 22)}`, onText, nudge);
      steps.enters = await until((s) => s.zone === 'new');
      await shot('mail-drop-x11.png', wc);
      await mouse(onSrc);
      steps.exits = await until((s) => !s.zone && !s.open);
      await mouse(onText, nudge);
      steps.returns = await until((s) => s.zone === 'new');
      win.blur(); // quem arrasta está em outro programa
      await delay(400);
      const behind = !win.isFocused();
      await mouse('solta');
      steps.dropped = await until((s) => s.open && !s.zone && s.active === 'c-to' && s.files.join() === 'relatório final.txt,planilha.csv');
      steps.comesForward = behind && !!(await waitFor(() => (win.isFocused() ? true : null), 5000, 50));
      // O Palette veio para a frente e cobriu a janelinha: outra, no mesmo lugar
      await mouse(...origin(src.x, src.y), onSrc, 'aperta', `vai ${at(src.x + 40, src.y + 22)}`, onText, nudge, 'solta');
      steps.attached = await until((s) => s.files.length === 4 && !s.zone);
      await mouse(`vai ${at(box.listX, box.listY)}`, onText, nudge);
      steps.mouseBack = await until((s) => !s.away);
      await discard();
      // 2. Por cima da lista; 3. para fora da janela, sem nada por cima
      await mouse(...origin(box.listX, box.listY), onText, nudge);
      const was2 = !(await look()).away;
      await mouse(`vai ${at(box.listX + 25, box.listY + 20)}`);
      steps.leavesOverList = was2 && (await until((s) => s.away));
      await mouse(onText, nudge);
      const was3 = !(await look()).away;
      await mouse(`vai ${w.x + 300} ${Math.max(2, w.y - 20)}`);
      steps.leavesWindow = was3 && (await until((s) => s.away));
      // 4. Por cima da barra: nenhum aviso de saída existe, só a posição do cursor, com o Palette atrás
      await mouse(`origem ${w.x + 6} ${w.y + v.y + 300}`, ...files, onText, nudge);
      win.blur();
      await delay(500);
      details.dropBlurred = !win.isFocused();
      await mouse(nudge, onText);
      const was4 = !(await look()).away;
      await mouse(`vai ${w.x + 30} ${w.y + v.y + 320}`);
      steps.leavesOverRail = was4 && (await until((s) => s.away));
      win.focus();
      await delay(500);
      // 5. A imagem do próprio e-mail, arrastada dentro da tela: não é arquivo de fora
      await mouse('fecha', onText, nudge);
      const shotImage = await wc.capturePage();
      const size = shotImage.getSize();
      const scale = size.width / v.width;
      const px = shotImage.toBitmap(); // BGRA
      const hits = [];
      for (let y = Math.ceil(box.y); y < Math.min(box.vh, box.y + box.h) - 1; y += 2) {
        for (let x = Math.ceil(box.x); x < box.x + box.w - 1; x += 2) {
          const o = (Math.round(y * scale) * size.width + Math.round(x * scale)) * 4;
          if (Math.abs(px[o] - 177) < 6 && Math.abs(px[o + 1] - 201) < 6 && px[o + 2] < 8) hits.push([x, y]);
        }
      }
      const mid = hits.length > 100 ? { x: hits.reduce((a, p) => a + p[0], 0) / hits.length, y: hits.reduce((a, p) => a + p[1], 0) / hits.length } : null;
      details.dropOwnImage = { hits: hits.length, mid };
      if (mid) {
        await view.js(`window.__own = []; for (const t of ['dragenter', 'dragover', 'drop']) window.addEventListener(t, (e) => { if (window.__own.length < 5) window.__own.push(t + ':' + Array.from(e.dataTransfer.types).join('+')); }, true); true`);
        await mouse(`vai ${at(mid.x, mid.y)}`, 'aperta', `vai ${at(mid.x + 6, mid.y + 3)}`, `vai ${at(mid.x + 14, mid.y + 6)}`, `vai ${at(mid.x + 30, mid.y + 10)}`, `vai ${at(box.listX, box.listY)}`, `vai ${at(box.listX + 5, box.listY + 5)}`);
        const during = await look();
        await mouse('solta');
        await delay(500);
        const after = await look();
        details.dropOwnImage = { ...details.dropOwnImage, events: await view.js('window.__own'), during: { zone: during.zone, away: during.away }, after: { zone: after.zone, open: after.open } };
        steps.ownImage = during.zone === null && !after.open && after.zone === null;
        await mouse(onText, nudge);
        const was5 = !(await look()).away;
        await mouse(`vai ${w.x + 300} ${Math.max(2, w.y - 20)}`);
        steps.leavesAfterOwn = was5 && (await until((s) => s.away));
        // 6. A imagem levada para a janela de outro programa, por cima do texto, e um arquivo de lá direto para o texto
        await mouse(...origin(src.x, src.y), `vai ${at(mid.x, mid.y)}`, 'aperta', `vai ${at(mid.x + 6, mid.y + 3)}`, `vai ${at(mid.x + 14, mid.y + 8)}`, `vai ${at(src.x + 30, src.y + 10)}`, onSrc, 'solta');
        win.blur();
        await delay(400);
        steps.leavesAfterOut = await until((s) => s.away && !s.open);
        await mouse('aperta', `vai ${at(src.x + 40, src.y + 22)}`, onText, nudge);
        steps.entersAfterOut = await until((s) => s.zone === 'new');
        await mouse(onSrc, 'solta');
        await until((s) => !s.zone);
        win.focus();
      } else steps.ownImage = false;
      await mouse(onText, nudge, 'fim');
      ok('dropReal', Object.values(steps).every(Boolean), { steps, box, text, src, view: v, window: w });
    } else details.dropReal = 'só no contêiner Linux (xdotool)';
    await discard();
    const lines = readLog().slice(logFrom);
    ok('dropLogClean', /arrastados: anexos=1 pastas=0/.test(lines) && !/relatório|planilha|Pasta do smoke|da página/.test(lines), lines.split('\n').filter((l) => /arrastados/.test(l)).slice(0, 3));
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

  // ---------- 12d2. Assinatura (1.6.0): imagem com GPS pelo seletor do Palette, prévia, faixa do editor, envio para si,
  // HTML importado em windows-1252 (script/onclick/form/style, pasta _files, data:, imagem "remota" local recusada) e
  // "Só texto" apagando a pasta ----------
  await step('assinatura', async () => {
    const sigDir = path.join(dir, 'assinatura');
    fs.rmSync(sigDir, { recursive: true, force: true });
    fs.mkdirSync(path.join(sigDir, 'assinatura_files'), { recursive: true });
    // JPEG com EXIF de GPS (gerado aqui: nenhum arquivo de fora)
    const base = nativeImage.createFromPath(attachFile).resize({ width: 240 }).toJPEG(85);
    const exif = Buffer.concat([Buffer.from('Exif\u0000\u0000', 'latin1'), Buffer.from('MM\u0000*GPSLatitude 23.5505 S GPSLongitude 46.6333 W', 'latin1')]);
    const app1 = Buffer.concat([Buffer.from([0xff, 0xe1, (exif.length + 2) >> 8, (exif.length + 2) & 255]), exif]);
    const at = base[2] === 0xff && base[3] === 0xe0 ? 4 + base.readUInt16BE(4) : 2;
    const jpg = Buffer.concat([base.subarray(0, at), app1, base.subarray(at)]);
    fs.writeFileSync(path.join(sigDir, 'rodape-gps.jpg'), jpg);
    ok('sigFixtureHasGps', jpg.includes(Buffer.from('GPSLatitude')) && jpg[0] === 0xff && jpg[1] === 0xd8);
    const sigRoot = path.join(userData, 'mail', 'signatures', id);
    const modalOpen = async () => {
      await view.click('#identity-btn');
      return !!(await waitFor(() => view.visible('#identity-kind'), 4000));
    };
    const saveModal = async () => {
      await view.click('#identity-save');
      return !!(await waitFor(async () => !(await view.visible('#identity-save')), 10000));
    };
    const pickInPicker = async (file) => {
      const dialog = await shellWait(`!!document.querySelector('.panel.picker')`, 8000);
      if (!dialog) return false;
      if (await pickerGoTo(sigDir)) {
        await shellJs(`document.querySelector('.picker-row[title=' + JSON.stringify(${JSON.stringify(file)}) + ']').click()`);
        await shellJs(`document.querySelector('.panel.picker .btn.primary').click()`);
      } else {
        await shellJs(`window.palette.pickerResult(${JSON.stringify([path.join(sigDir, file)])})`);
        await esc();
      }
      await shellWait(`!document.querySelector('.panel.picker')`, 5000);
      return true;
    };
    // 1. Texto e imagem
    ok('sigModalOpens', await modalOpen());
    await view.click('#identity-kind-image');
    await view.click('#identity-pick-image');
    ok('sigPickerOpens', await pickInPicker('rodape-gps.jpg'));
    const picked = await waitFor(async () => {
      const t = await view.text('#identity-image-name');
      return t && t.startsWith('rodape-gps.jpg') ? t : null;
    }, 8000);
    ok('sigImagePicked', !!picked && / · 240 × \d+/.test(picked), picked);
    await view.set('#identity-sig-alt', 'Logo Palette');
    await view.set('#identity-sig-link', 'https://www.exemplo.com.br/');
    const preview = await waitFor(() => view.js(`(() => { const f = document.querySelector('#identity-preview .sig-frame'); return f && /data:image\\/jpeg/.test(f.srcdoc) ? { sandbox: f.getAttribute('sandbox'), csp: f.getAttribute('csp'), referrer: f.getAttribute('referrerpolicy'), scripts: /<script|onerror|onload/i.test(f.srcdoc) } : null; })()`), 8000);
    ok('sigPreviewSandboxed', !!preview && String(preview.sandbox).split(/\s+/).sort().join(' ') === SANDBOX.slice().sort().join(' ') && /default-src 'none'/.test(preview.csp) && /img-src data:/.test(preview.csp) && preview.referrer === 'no-referrer' && !preview.scripts, preview);
    await shot('mail-signature-modal.png', wc);
    ok('sigImageSaved', await saveModal());
    const sig1 = await waitFor(() => {
      const sig = (manager.find(id).mail || {}).sig;
      return sig && sig.kind === 'image' ? sig : null;
    }, 5000);
    const footer = sig1 ? path.join(sigRoot, sig1.rev, 'footer.jpg') : null;
    const footerBytes = footer && fs.existsSync(footer) ? fs.readFileSync(footer) : null;
    ok('sigFooterNoExif', !!footerBytes && footerBytes[0] === 0xff && footerBytes[1] === 0xd8 && !footerBytes.includes(Buffer.from('GPSLatitude')) && !footerBytes.includes(Buffer.from('Exif\u0000')), footerBytes ? { bytes: footerBytes.length, original: jpg.length } : sig1);
    const footerMode = footerBytes ? fs.statSync(footer).mode & 0o777 : null;
    ok('sigFilesPrivate', process.platform === 'win32' || (footerMode !== null && (footerMode & 0o077) === 0), footerMode === null ? null : footerMode.toString(8));
    // 2. Faixa do editor: colocada, editada + Recolocar, Tirar + Recolocar
    const sigState = async () => (await view.state()) || {};
    await openFolder('INBOX');
    await view.click('#compose-btn');
    await waitFor(composeOpen, 5000);
    const placed = await waitFor(async () => {
      const s = await sigState();
      return s.composeSig === 'placed' && (s.sigFrames || []).some((f) => f.where === 'compose') ? s : null;
    }, 8000);
    ok('sigBandPlaced', !!placed && placed.composeSigRev === (sig1 && sig1.rev) && placed.sigFrames.filter((f) => f.where === 'compose').every((f) => String(f.sandbox).split(/\s+/).sort().join(' ') === SANDBOX.slice().sort().join(' ') && /default-src 'none'/.test(f.csp)), placed && { band: placed.composeSig, rev: placed.composeSigRev });
    await shot('mail-signature-compose.png', wc);
    const body0 = await view.js(`document.querySelector('#compose [name="body"]').value`);
    await view.set('#compose [name="body"]', String(body0).replace('Equipe Palette (smoke)', 'Equipe Palette (editada)'));
    const edited = await waitFor(async () => (await sigState()).composeSig === 'edited', 3000);
    await view.click('#compose-sig-reinsert');
    const back = await waitFor(async () => (await sigState()).composeSig === 'placed', 3000);
    await view.click('#compose-sig-remove');
    const removed = await waitFor(async () => (await sigState()).composeSig === 'removed', 3000);
    const bodyRemoved = await view.js(`document.querySelector('#compose [name="body"]').value`);
    await view.click('#compose-sig-reinsert');
    const again = await waitFor(async () => (await sigState()).composeSig === 'placed', 3000);
    const body1 = await view.js(`document.querySelector('#compose [name="body"]').value`);
    ok('sigBandEditReinsertRemove', !!edited && !!back && !!removed && !/(^|\n)-- \n/.test(String(bodyRemoved)) && !!again && String(body1).split('\n').filter((l) => l === '-- ').length === 1, { edited: !!edited, back: !!back, removed: !!removed, again: !!again });
    // 3. Envio para si e abertura: a imagem embutida (data:), sem chip
    const sigSubject = `Palette smoke assinatura ${stamp}`;
    await setCompose({ to: 'Ana Teste <ana@palette.test>', subject: sigSubject, body: `Mensagem com a assinatura do smoke.${body1}` });
    const sentSig = await sendCompose();
    ok('sigSent', sentSig.closed, sentSig.error);
    const sigUid = await messageUid(sigSubject, 20000);
    const sigMsg = sigUid ? await engine('open', { folder: 'INBOX', uid: sigUid, markSeen: false }) : null;
    ok('sigArrivesInline', !!sigMsg && /<div class="palette-signature">/.test(sigMsg.html || '') && /src="data:image\/jpeg;base64,/.test(sigMsg.html || '') && (sigMsg.attachments || []).length === 1 && sigMsg.attachments.every((a) => a.inline), sigMsg && { attachments: (sigMsg.attachments || []).map((a) => [a.contentType, a.inline]) });
    if (sigUid && (await openMessage(sigUid))) {
      const reader = await view.js(`(() => { const f = document.querySelector('iframe#body-frame'); return { data: !!f && /src="data:image\\/jpeg;base64,/.test(f.srcdoc), chips: document.querySelectorAll('.attachment[data-id]').length }; })()`);
      ok('sigReaderNoChip', !!reader && reader.data && reader.chips === 0, reader);
      await shot('mail-signature-reader.png', wc);
    } else ok('sigReaderNoChip', false, 'não abriu');
    // 4. HTML importado: windows-1252, script/onclick/form/style, pasta _files, data:, imagem "remota" num endereço local
    const logoPng = nativeImage.createFromPath(attachFile).resize({ width: 96 }).toPNG();
    fs.writeFileSync(path.join(sigDir, 'assinatura_files', 'image001.png'), logoPng);
    const gif = Buffer.from('R0lGODlhAQABAIAAAP///wAAACwAAAAAAQABAAACAkQBADs=', 'base64');
    fs.writeFileSync(path.join(sigDir, 'assinatura.htm'), Buffer.concat([
      Buffer.from('<html><head><meta http-equiv="Content-Type" content="text/html; charset=windows-1252"><style>p{color:red}</style><script>parent.__sigPwn = 1</script></head><body>', 'latin1'),
      Buffer.from('<p>João Açúcar \u0096 Equipe Palette</p><p onclick="parent.__sigPwn = 2">Comercial</p><form action="https://golpe.exemplo.net/"><input name="senha"></form>', 'latin1'),
      Buffer.from(`<img src="assinatura_files/image001.png" alt="Logo" width="96"><img src="data:image/gif;base64,${gif.toString('base64')}" alt="Ponto"><img src="https://127.0.0.1:${TRACKER_PORT}/t/assinatura-remota" alt="Remota">`, 'latin1'),
      Buffer.from('<a href="https://www.exemplo.com.br/">exemplo.com.br</a></body></html>', 'latin1'),
    ]));
    // um editor aberto com a assinatura de imagem: ao salvar a nova, a faixa diz "desatualizada"
    await view.click('#compose-btn');
    const composeBefore = await waitFor(async () => ((await sigState()).composeSig === 'placed' ? true : null), 6000);
    ok('sigModalOpensHtml', await modalOpen());
    await view.click('#identity-kind-html');
    await view.click('#identity-import');
    ok('sigImportPickerOpens', await pickInPicker('assinatura.htm'));
    const imported = await waitFor(async () => {
      const t = await view.text('#identity-html-name');
      return t && t.startsWith('assinatura.htm') ? t : null;
    }, 10000);
    const sigText = await view.js(`document.getElementById('identity-signature').value`);
    ok('sigImportCharset', !!imported && /2 imagens/.test(imported) && String(sigText).includes('João Açúcar – Equipe Palette') && String(sigText).includes('Comercial'), { imported, sigText });
    const notes = await view.js(`Array.from(document.querySelectorAll('#identity-notes .sig-note'), (n) => ({ kind: n.dataset.kind, text: n.firstChild ? n.firstChild.textContent : '' }))`);
    ok('sigImportNotes', Array.isArray(notes) && notes.some((n) => n.kind === 'removed' && /script/.test(n.text) && /clique/.test(n.text) && /formulário/.test(n.text)) && notes.some((n) => n.kind === 'styles') && notes.some((n) => n.kind === 'remote' && n.text.includes('127.0.0.1')), notes);
    const hitsBefore = tracker ? tracker.hits['assinatura-remota'] || 0 : 0;
    await view.click('#identity-fetch');
    const fetchedNote = await waitFor(() => view.js(`(() => { const n = document.querySelector('#identity-notes .sig-note[data-kind="fetched"]'); return n ? n.firstChild.textContent : null; })()`), 15000);
    // recusada pelo endereço (não por falha de rede): o log do download conta as recusadas
    const refusedLine = await waitFor(() => {
      const text = fs.existsSync(callsLog) ? fs.readFileSync(callsLog).subarray(logStart).toString('utf8') : '';
      return /assinatura: imagens baixadas 0 de 1 \(recusadas por endereço=1\)/.test(text);
    }, 4000);
    ok('sigFetchRefusesPrivate', !!fetchedNote && /^0 de 1 imagem baixada; 1 ficou de fora\.$/.test(fetchedNote) && !!refusedLine && (!tracker || (tracker.hits['assinatura-remota'] || 0) === hitsBefore), { fetchedNote, refusedLine: !!refusedLine, hits: tracker && tracker.hits['assinatura-remota'] });
    ok('sigHtmlSaved', await saveModal());
    const sig2 = await waitFor(() => {
      const sig = (manager.find(id).mail || {}).sig;
      return sig && sig.kind === 'html' ? sig : null;
    }, 5000);
    const revDir = sig2 ? path.join(sigRoot, sig2.rev) : null;
    const files = revDir && fs.existsSync(revDir) ? fs.readdirSync(revDir).sort() : [];
    ok('sigHtmlFiles', files.join(',') === 'img-1.png,img-2.gif,meta.json,signature.html', files);
    // mXSS: o HTML guardado, lido pelo DOMParser do Chromium (na tela), só tem o permitido
    const stored = revDir && files.includes('signature.html') ? fs.readFileSync(path.join(revDir, 'signature.html'), 'utf8') : '';
    const dom = await view.js(`(() => {
      const doc = new DOMParser().parseFromString('<!doctype html><body>' + ${JSON.stringify(stored)}, 'text/html');
      const bad = [];
      for (const n of doc.body.querySelectorAll('*')) {
        if (/^(script|style|form|input|iframe|object|embed|svg|math|meta|link|base)$/i.test(n.tagName)) bad.push(n.tagName);
        for (const a of n.attributes) if (/^on/i.test(a.name) || /javascript:/i.test(a.value) || (a.name === 'src' && !/^cid:sig-([1-9]|10)$/.test(a.value))) bad.push(a.name);
      }
      return { bad, images: doc.querySelectorAll('img').length, text: doc.body.textContent.includes('João Açúcar') };
    })()`);
    ok('sigStoredDomSafe', !!stored && !!dom && dom.bad.length === 0 && dom.images === 2 && dom.text && (await view.js('window.__sigPwn || null')) === null, dom);
    // O editor aberto antes de salvar: "desatualizada"; Usar a nova troca o bloco e a versão
    const stale = await waitFor(async () => (await sigState()).composeSig === 'stale', 4000);
    await view.click('#compose-sig-update');
    const updated = await waitFor(async () => {
      const s = await sigState();
      return s.composeSig === 'placed' && s.composeSigRev === (sig2 && sig2.rev) ? s : null;
    }, 4000);
    ok('sigBandStaleAfterSave', !!composeBefore && !!stale && !!updated, { before: !!composeBefore, stale: !!stale, updated: !!updated });
    if (await composeOpen()) await discardCompose();
    // 5. De volta a "Só texto": a pasta das assinaturas da conta sai e o bloco é o texto de novo
    ok('sigModalOpensText', await modalOpen());
    await view.click('#identity-kind-text');
    await view.set('#identity-signature', 'Equipe Palette (smoke)');
    ok('sigTextSaved', await saveModal());
    const cleared = await waitFor(() => !(manager.find(id).mail || {}).sig && !fs.existsSync(sigRoot), 5000);
    const st = await view.state();
    ok('sigTextOnlyDeletesFolder', !!cleared && !!st && st.sig === null && st.sigBlock === '-- \nEquipe Palette (smoke)', { sig: (manager.find(id).mail || {}).sig, exists: fs.existsSync(sigRoot), block: st && st.sigBlock });
    fs.rmSync(sigDir, { recursive: true, force: true });
  });

  // ---------- 12d'. Modelos (1.6.0): salvar pela tela, inserir, Tab entre os campos, sobrando, gerenciar e limites ----------
  await step('modelos', async () => {
    const tplFile = path.join(userData, 'mail', 'templates', 'templates.json');
    const readTpl = () => (fs.existsSync(tplFile) ? JSON.parse(fs.readFileSync(tplFile, 'utf8')) : null);
    const ed = () =>
      view.js(`(() => {
        const a = document.activeElement;
        const st = window.__mailSmoke.state();
        return {
          active: a ? a.id : null,
          sel: a && typeof a.selectionStart === 'number' ? a.value.slice(a.selectionStart, a.selectionEnd) : null,
          subject: (document.querySelector('#compose [name="subject"]') || {}).value,
          body: (document.querySelector('#compose [name="body"]') || {}).value,
          fields: st.composeFields,
          hint: st.composeFieldsHint,
          modal: st.modal,
          modalTitle: (document.querySelector('#modal-root h2') || {}).textContent || null,
        };
      })()`);
    const tab = () => view.js(`(() => { const t = document.activeElement || document.body; const ev = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }); t.dispatchEvent(ev); return ev.defaultPrevented; })()`);
    const openTemplatesMenu = async () => {
      await view.click('#compose-templates');
      return !!(await waitFor(() => view.js(`!!document.querySelector('.popmenu, .popover, #template-search')`), 4000));
    };
    if (await composeOpen()) await discardCompose();
    // 1. Salvar a mensagem como modelo pela tela (sem modelos: popover com "Salvar esta mensagem como modelo…")
    await view.click('#compose-btn');
    if (!(await waitFor(composeOpen, 5000))) throw new Error('o editor não abriu');
    const sigBody = await view.js(`(document.querySelector('#compose [name="body"]') || {}).value || ''`);
    await setCompose({ to: 'Ana Teste <ana@palette.test>', subject: 'Orçamento smoke [cliente]', body: `Olá [nome],\n\nsegue o orçamento de [serviço].${sigBody}` });
    ok('tplPopoverWhenEmpty', (await openTemplatesMenu()) && (await view.visible('#template-save-current')));
    await view.click('#template-save-current');
    const saveModal = await waitFor(() => view.visible('#template-name'), 4000);
    const nameValue = await view.js(`(document.getElementById('template-name') || {}).value`);
    const peopleOff = await view.js(`(document.getElementById('template-recipients') || {}).checked === false`);
    await view.click('#template-save-ok');
    const saved = await waitFor(async () => {
      const raw = readTpl();
      return raw && raw.templates.length === 1 && ((await view.state()) || {}).modal === null ? raw : null;
    }, 6000);
    const t0 = saved ? saved.templates[0] : null;
    ok('tplSavedFromScreen', !!saveModal && nameValue === 'Orçamento smoke [cliente]' && peopleOff && !!t0 && t0.name === 'Orçamento smoke [cliente]' && t0.subject === 'Orçamento smoke [cliente]' && t0.body === 'Olá [nome],\n\nsegue o orçamento de [serviço].' && t0.to.length === 0 && (fs.statSync(tplFile).mode & 0o777) === 0o600 && !fs.readFileSync(tplFile, 'utf8').includes(id), t0 && { name: t0.name, body: t0.body, to: t0.to.length, mode: (fs.statSync(tplFile).mode & 0o777).toString(8) });
    await discardCompose();
    // 2. Inserir numa mensagem nova: assunto, texto + a assinatura (uma vez) e o 1º campo selecionado
    await view.click('#compose-btn');
    if (!(await waitFor(composeOpen, 5000))) throw new Error('o editor não abriu');
    const menuOpen = await openTemplatesMenu();
    await shot('mail-templates.png', wc);
    await view.js(`(() => { const b = [...document.querySelectorAll('.popmenu [role=menuitem]')].find((x) => x.textContent.startsWith('Orçamento smoke')); if (b) b.click(); return !!b; })()`);
    const inserted = await waitFor(async () => {
      const s = await ed();
      return s.subject === 'Orçamento smoke [cliente]' ? s : null;
    }, 5000);
    const sigLines = inserted ? inserted.body.split('\n').filter((l) => l === '-- ').length : -1;
    ok('tplInserted', menuOpen && !!inserted && inserted.body === `Olá [nome],\n\nsegue o orçamento de [serviço].${sigBody}` && sigLines === 1 && inserted.active === 'c-subject' && inserted.sel === '[cliente]' && inserted.hint === 'Tab: próximo campo · 3 para preencher', inserted && { body: inserted.body, sigLines, active: inserted.active, sel: inserted.sel, hint: inserted.hint });
    // 3. Tab: o próximo campo; digitar troca o campo
    const prevented = await tab();
    const afterTab = await ed();
    await view.js(`document.execCommand('insertText', false, 'Ana')`);
    const typed = await waitFor(async () => {
      const s = await ed();
      return s.fields.length === 2 ? s : null;
    }, 3000);
    ok('tplTabNextField', prevented === true && afterTab.active === 'c-body' && afterTab.sel === '[nome]' && !!typed && typed.body.startsWith('Olá Ana,'), { prevented, afterTab: { active: afterTab.active, sel: afterTab.sel }, fields: typed && typed.fields });
    // 4. Enviar com campo sobrando: pergunta; "Voltar e preencher" seleciona o primeiro (nada sai)
    await setCompose({ to: 'Ana Teste <ana@palette.test>' });
    await view.click('#compose-send');
    const asked = await waitFor(async () => {
      const s = await ed();
      return s.modal === 'confirm' ? s : null;
    }, 4000);
    const confirmFocus = await view.js(`document.activeElement ? document.activeElement.id : null`);
    await view.click('#confirm-cancel');
    const back = await waitFor(async () => {
      const s = await ed();
      return s.modal === null ? s : null;
    }, 3000);
    ok('tplLeftoverConfirm', !!asked && asked.modalTitle === 'Campos sem preencher' && confirmFocus === 'confirm-cancel' && !!back && back.active === 'c-subject' && back.sel === '[cliente]' && (await composeOpen()), { title: asked && asked.modalTitle, confirmFocus, back: back && { active: back.active, sel: back.sel } });
    // 5. Gerenciar: renomear (mesmo id) e excluir
    const menu2 = await openTemplatesMenu();
    await view.js(`(() => { const b = [...document.querySelectorAll('.popmenu [role=menuitem]')].find((x) => x.textContent === 'Gerenciar modelos…'); if (b) b.click(); return !!b; })()`);
    const manage = await waitFor(() => view.visible('.tpl-row .tpl-edit'), 4000);
    await view.click('.tpl-row .tpl-edit');
    await waitFor(() => view.visible('#tpl-edit-name'), 3000);
    await view.set('#tpl-edit-name', 'Orçamento smoke renomeado');
    await view.click('#tpl-edit-save');
    const renamed = await waitFor(() => {
      const raw = readTpl();
      return raw && raw.templates.length === 1 && raw.templates[0].name === 'Orçamento smoke renomeado' ? raw.templates[0] : null;
    }, 5000);
    const rowName = await waitFor(async () => (await view.text('.tpl-row .tpl-name')) === 'Orçamento smoke renomeado', 3000);
    ok('tplRenamed', menu2 && !!manage && !!renamed && renamed.id === t0.id && !!rowName, { renamed: renamed && renamed.name, sameId: !!renamed && renamed.id === (t0 && t0.id) });
    await view.click('.tpl-row .tpl-delete');
    await waitFor(() => view.visible('.tpl-row .tpl-confirm-ok'), 2000);
    await view.click('.tpl-row .tpl-confirm-ok');
    const deleted = await waitFor(() => {
      const raw = readTpl();
      return raw && raw.templates.length === 0;
    }, 5000);
    ok('tplDeleted', !!deleted && !!(await waitFor(async () => !(await view.js(`!!document.querySelector('.tpl-row')`)), 3000)));
    await view.click('#templates-close');
    await waitFor(async () => ((await view.state()) || {}).modal === null, 3000);
    if (await composeOpen()) await discardCompose();
    // 6. Limites pela API da tela (o mesmo caminho do editor): 70 KB, conta vinda da tela, 101º
    const big = await view.js(`window.mail.call('templateSave', ${JSON.stringify({ name: 'Modelo smoke grande', body: 'a'.repeat(70 * 1024) })})`);
    ok('tplBodyTooLarge', !!big && big.ok === false && big.error.code === 'invalid' && big.error.message === 'O texto do modelo é grande demais.', big && big.error);
    const foreign = await view.js(`window.mail.call('templateSave', ${JSON.stringify({ name: 'Modelo smoke 0', body: 'texto', account: 'outra-conta' })})`);
    const rawForeign = readTpl();
    ok('tplIgnoresScreenAccount', !!foreign && foreign.ok === true && !('account' in foreign.value) && !!rawForeign && !JSON.stringify(rawForeign).includes('outra-conta'), foreign && (foreign.ok ? Object.keys(foreign.value) : foreign.error));
    const made = await view.js(`(async () => { let n = 1; for (; n < 100; n++) { const r = await window.mail.call('templateSave', { name: 'Modelo smoke ' + n, body: 'texto ' + n }); if (!r || !r.ok) break; } return n; })()`);
    const over = await view.js(`window.mail.call('templateSave', ${JSON.stringify({ name: 'Modelo smoke 101', body: 'texto' })})`);
    const count = (readTpl() || { templates: [] }).templates.length;
    ok('tplLimit101', made === 100 && count === 100 && !!over && over.ok === false && over.error.code === 'invalid' && /Limite de 100 modelos/.test(over.error.message), { made, count, over: over && over.error });
    // Limpeza: os modelos do smoke saem
    const left = await view.js(`(async () => { const r = await window.mail.call('templates', {}); for (const t of (r && r.value && r.value.list) || []) await window.mail.call('templateDelete', { id: t.id }); const after = await window.mail.call('templates', {}); return after.value.list.length; })()`);
    ok('tplCleanup', left === 0 && (readTpl() || { templates: [1] }).templates.length === 0, left);
  });

  // ---------- 12d''. Enviar mais tarde (1.6.0): agendar pela tela (PALETTE_SCHEDULE_MIN_MS baixa o mínimo; o horário é
  // o próximo minuto cheio, daqui a ~20–80 s), o agendado no disco (0600, cópia do anexo, instantâneo da assinatura de
  // imagem), "Agendados", a saída na hora (uma cópia na Entrada e uma em Enviados), o aviso e a pasta sumindo; depois
  // Desfazer, Editar/Reagendar no editor, Reagendar… e Enviar agora no leitor, Cancelar envio, Excluir, a resposta que sai
  // com o instantâneo (a conta já em "Só texto") e agendados escritos à mão como uma queda os deixaria ----------
  const schedRoot = path.join(userData, 'mail', 'scheduled');
  const SCHED = {
    first: `Palette smoke agendado ${stamp}`,
    undo: `Palette smoke desfazer ${stamp}`,
    edit: `Palette smoke editar ${stamp}`,
    edited: `Palette smoke editado ${stamp}`,
    cancel: `Palette smoke cancelar envio ${stamp}`,
    del: `Palette smoke excluir ${stamp}`,
    sentAlready: `Palette smoke ja enviado ${stamp}`,
    unsent: `Palette smoke nao confirmado ${stamp}`,
    late2h: `Palette smoke atrasado 2h ${stamp}`,
    late30h: `Palette smoke atrasado 30h ${stamp}`,
    keep: `Palette smoke agendado fica ${stamp}`,
  };
  const schedMinLead = () => (mail.scheduler && Number.isFinite(mail.scheduler.minLeadMs) ? mail.scheduler.minLeadMs : 120000);
  const jobDirs = () => (fs.existsSync(schedRoot) ? fs.readdirSync(schedRoot).filter((n) => /^[0-9a-f]{8}-[0-9a-f-]{27}$/.test(n)) : []);
  const readJob = (jid) => {
    try {
      return JSON.parse(fs.readFileSync(path.join(schedRoot, jid, 'job.json'), 'utf8'));
    } catch {
      return null;
    }
  };
  const jobBySubject = (subject) => jobDirs().map(readJob).find((j) => j && j.message && j.message.subject === subject) || null;
  const jobGone = (job) => !!job && !fs.existsSync(path.join(schedRoot, job.id));
  const modeOf = (p) => (p && fs.existsSync(p) ? fs.statSync(p).mode & 0o777 : null);
  const privateMode = (p, want) => process.platform === 'win32' || modeOf(p) === want;
  const pad2 = (n) => String(n).padStart(2, '0');
  // O próximo minuto cheio a pelo menos o mínimo do agendar (+8 s de folga): o campo da hora é hh:mm
  const nextSlot = () => new Date(Math.ceil((Date.now() + schedMinLead() + 8000) / 60000) * 60000);
  const fieldsOf = (d) => ({ date: `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}/${d.getFullYear()}`, time: `${pad2(d.getHours())}:${pad2(d.getMinutes())}` });
  const schedModal = async () => !!(await waitFor(async () => ((await view.state()) || {}).modal === 'schedule', 5000));
  const pickAt = async (when) => {
    await view.click('#sched-custom-btn');
    const f = fieldsOf(when);
    await view.set('#sched-date', f.date);
    await view.set('#sched-time', f.time);
    await view.click('#sched-ok');
  };
  const toastsNow = async () => ((await view.state()) || {}).toasts || [];
  const waitToast = (test, timeout = 8000) => waitFor(async () => (await toastsNow()).find(test) || null, timeout);
  // Desfazer do aviso "Agendado para …" mais novo (um aviso anterior ainda na tela é de outro agendado)
  const clickUndo = () =>
    view.js(`(() => { const list = [...document.querySelectorAll('#toasts .toast:not(.leaving)')].filter((t) => t.querySelector('.toast-action') && /^Agendado para /.test((t.querySelector('.toast-text') || {}).textContent || '')); const t = list.pop(); if (!t) return false; t.querySelector('.toast-action').click(); return true; })()`);
  const confirmShown = () => waitFor(() => view.js(`(() => { const b = document.getElementById('confirm-ok'); return b && b.getBoundingClientRect().width ? { ok: b.textContent, focus: document.activeElement ? document.activeElement.id : null } : null; })()`), 4000);
  const openScheduledView = async () => {
    await view.click('#folders .sched-folder');
    return !!(await waitFor(async () => Array.isArray(((await view.state()) || {}).sched), 8000));
  };
  const schedList = async () => ((await view.state()) || {}).sched || [];
  /** Abre o agendado no leitor e espera os botões dele (ligados, a não ser com enabled = false). */
  const openJobRow = async (jid, { enabled = true } = {}) => {
    await waitFor(async () => (await schedList()).some((j) => j.id === jid), 8000);
    await view.click(`#list .msg[data-job="${jid}"]`);
    return waitFor(async () => {
      const s = await view.state();
      const o = s && s.schedOpen;
      return o && o.id === jid && o.actions.length && (!enabled || !o.actions.some((a) => a.endsWith(':off'))) ? o : null;
    }, 8000);
  };
  const schedAction = (name) => view.click(`#reader-actions [data-saction="${name}"]`);
  const subjectField = () => view.js(`(document.querySelector('#compose [name="subject"]') || {}).value`);
  const composeNew = async (subject, text = 'Mensagem do smoke do Enviar mais tarde.') => {
    if (await composeOpen()) await discardCompose();
    await openFolder('INBOX');
    await view.click('#compose-btn');
    if (!(await waitFor(composeOpen, 5000))) throw new Error('o editor não abriu');
    const sigBody = await view.js(`(document.querySelector('#compose [name="body"]') || {}).value || ''`);
    await setCompose({ to: 'Ana Teste <ana@palette.test>', subject, body: `${text}${sigBody}` });
  };
  /** Agenda o editor aberto pela sugestão dada (data-preset; sem ela, a 1ª: amanhã de manhã). → o agendado no disco */
  const scheduleOpenCompose = async (subject, preset = null) => {
    await view.click('#compose-later');
    if (!(await schedModal())) return null;
    if (preset) await view.click(`.sched-modal [data-preset="${preset}"]`);
    await view.click('#sched-ok');
    await waitFor(async () => !(await composeOpen()), 20000, 200);
    return waitFor(() => jobBySubject(subject), 5000);
  };
  const findById = async (folder, subject, messageId, timeout = 30000) =>
    waitFor(async () => {
      const found = await engine('search', { folder, query: subject, limit: 20 });
      return (found.messages || []).find((m) => m.subject === subject && bareId(m.messageId) === bareId(messageId)) || null;
    }, timeout, 700);
  const identityModal = async () => {
    await view.click('#identity-btn');
    return !!(await waitFor(() => view.visible('#identity-kind'), 4000));
  };
  const identitySave = async () => {
    await view.click('#identity-save');
    return !!(await waitFor(async () => !(await view.visible('#identity-save')), 10000));
  };
  /** Seletor do Palette aberto: escolhe `file` em `folder` como o usuário (ou pelo resultado direto, se não navegar). */
  const pickWithPicker = async (folder, file) => {
    if (!(await shellWait(`!!document.querySelector('.panel.picker')`, 8000))) return false;
    if (await pickerGoTo(folder)) {
      await shellJs(`document.querySelector('.picker-row[title=' + JSON.stringify(${JSON.stringify(file)}) + ']').click()`);
      await shellJs(`document.querySelector('.panel.picker .btn.primary').click()`);
    } else {
      await shellJs(`window.palette.pickerResult(${JSON.stringify([path.join(folder, file)])})`);
      await esc();
    }
    await shellWait(`!document.querySelector('.panel.picker')`, 5000);
    return true;
  };
  let schedFirstUid = null;
  let keepJob = null;

  await step('agendar', async () => {
    if (await composeOpen()) await discardCompose();
    await openFolder('INBOX');
    // Assinatura com imagem (a etapa "assinatura" terminou em "Só texto"): o agendado guarda o instantâneo dela
    const imgDir = path.join(dir, 'agendar');
    fs.rmSync(imgDir, { recursive: true, force: true });
    fs.mkdirSync(imgDir, { recursive: true });
    fs.writeFileSync(path.join(imgDir, 'rodape-agendado.png'), nativeImage.createFromPath(attachFile).resize({ width: 120 }).toPNG());
    let sigOk = await identityModal();
    if (sigOk) {
      await view.click('#identity-kind-image');
      await view.click('#identity-pick-image');
      sigOk = (await pickWithPicker(imgDir, 'rodape-agendado.png')) && !!(await waitFor(async () => String((await view.text('#identity-image-name')) || '').startsWith('rodape-agendado.png'), 8000));
      await view.set('#identity-sig-alt', 'Logo do agendado');
      sigOk = (await identitySave()) && sigOk;
    }
    const sig = await waitFor(() => {
      const s = (manager.find(id).mail || {}).sig;
      return s && s.kind === 'image' ? s : null;
    }, 5000);
    ok('schedImageSignature', !!sigOk && !!sig, sig);
    // Editor: texto, anexo e a assinatura colocada; o relógio abre o modal
    await composeNew(SCHED.first);
    await view.click('#compose-attach');
    await pickWithPicker(dir, 'smoke-icon.png');
    const attached = await waitFor(async () => (((await view.state()) || {}).composeAttachments || []).some((f) => f.name === 'smoke-icon.png'), 6000);
    const placed = await waitFor(async () => ((await view.state()) || {}).composeSig === 'placed', 6000);
    await view.click('#compose-later');
    const modal = await schedModal();
    const look = await view.js(`(() => ({ title: (document.querySelector('.sched-modal h2') || {}).textContent, presets: [...document.querySelectorAll('.sched-modal .sched-preset')].map((b) => b.dataset.preset), tz: (document.getElementById('sched-tz') || {}).textContent || '', notice: (document.querySelector('.sched-modal .sched-notice') || {}).textContent || '' }))()`);
    ok('schedModalOpens', !!attached && !!placed && modal && !!look && look.title === 'Enviar mais tarde' && ['morning', 'afternoon', 'custom'].every((p) => look.presets.includes(p)) && /^Fuso: ./.test(look.tz) && /O Palette precisa estar aberto/.test(look.notice), { attached: !!attached, placed: !!placed, look });
    await shot('mail-schedule-modal.png', wc);
    // Agora (cedo demais): o erro fica no modal e nada é agendado; ↑ na hora anda 5 minutos (para o múltiplo de 5)
    await view.click('#sched-custom-btn');
    const nowF = fieldsOf(new Date());
    await view.set('#sched-date', nowF.date);
    await view.set('#sched-time', nowF.time);
    await view.click('#sched-ok');
    const early = await waitFor(async () => ((await view.visible('#sched-error')) ? view.text('#sched-error') : null), 3000);
    await view.key('#sched-time', 'ArrowUp');
    const stepped = await view.js(`document.getElementById('sched-time').value`);
    ok('schedModalEarlyAndArrow', early === 'Escolha um horário daqui a pelo menos 2 minutos.' && jobDirs().length === 0 && /^\d\d:\d[05]$/.test(String(stepped)) && stepped !== nowF.time, { early, stepped, jobs: jobDirs().length });
    // O próximo minuto cheio: "Sai …", Agendar; o editor fecha com "Agendado para … · Desfazer"
    const when = nextSlot();
    const f = fieldsOf(when);
    await view.set('#sched-date', f.date);
    await view.set('#sched-time', f.time);
    const whenLine = await view.text('#sched-when');
    const notifiedBefore = (mail.notified || []).length;
    await view.click('#sched-ok');
    const closed = await waitFor(async () => !(await composeOpen()), 20000, 200);
    const toastText = await waitToast((t) => /^Agendado para /.test(t));
    const undoButton = await view.js(`[...document.querySelectorAll('#toasts .toast:not(.leaving) .toast-action')].some((b) => b.textContent === 'Desfazer')`);
    ok('schedScheduled', !!closed && !!toastText && undoButton === true && /^Sai /.test(String(whenLine)), { closed: !!closed, toastText, undoButton, whenLine });
    const job = await waitFor(() => jobBySubject(SCHED.first), 5000);
    const jdir = job ? path.join(schedRoot, job.id) : null;
    const a1 = jdir ? path.join(jdir, 'a1') : null;
    const sigFiles = jdir && fs.existsSync(path.join(jdir, 'sig')) ? fs.readdirSync(path.join(jdir, 'sig')) : [];
    ok('schedJobOnDisk', !!job && job.account === id && job.sendAt === when.getTime() && privateMode(jdir, 0o700) && privateMode(path.join(jdir, 'job.json'), 0o600) && privateMode(a1, 0o600) && fs.existsSync(a1) && fs.statSync(a1).size === fs.statSync(attachFile).size && job.files.length === 1 && job.files[0].file === 'a1' && job.files[0].filename === 'smoke-icon.png' && job.sig.mode === 'snapshot' && sigFiles.includes('meta.json') && sigFiles.some((n) => /^footer\./.test(n)) && !JSON.stringify(job).includes(dir), job && { sendAt: job.sendAt === when.getTime(), files: job.files, sig: job.sig, sigFiles, modes: [jdir, path.join(jdir, 'job.json'), a1].map((p) => (modeOf(p) === null ? null : modeOf(p).toString(8))) });
    // "Agendados" no painel (contagem 1); a visão lista o agendado e o leitor tem as ações
    const panel = await waitFor(async () => {
      const s = await view.state();
      return s && s.scheduled && s.scheduled.count === 1 && s.scheduled.shown ? s.scheduled : null;
    }, 5000);
    const inView = await openScheduledView();
    const row = job ? (await waitFor(async () => (await schedList()).find((j) => j.id === job.id), 5000)) : null;
    const opened = job ? await openJobRow(job.id) : null;
    const head = ((await view.state()) || {}).schedHead;
    ok('schedFolderShows', !!panel && inView && !!row && row.status === 'Agendado' && row.attachments === 1 && row.subject === SCHED.first && !!opened && ['sendNow', 'edit', 'reschedule', 'cancel', 'delete'].every((a) => opened.actions.includes(a)) && /^Agendados/.test(String(head)), { panel, row, actions: opened && opened.actions, head });
    await shot('mail-scheduled.png', wc);
    // Na hora (na Entrada): a pasta do agendado sai uma vez só e nunca antes; uma cópia na Entrada e uma em Enviados
    await openFolder('INBOX');
    let goneAt = null;
    if (jdir) {
      await waitFor(() => !fs.existsSync(jdir), Math.max(0, when.getTime() - Date.now()) + 90000, 300);
      if (!fs.existsSync(jdir)) goneAt = Date.now();
    }
    const arrived = goneAt ? await findById('INBOX', SCHED.first, job.message.messageId) : null;
    const inSent = goneAt ? await findById(pathOf('sent', 'Sent'), SCHED.first, job.message.messageId) : null;
    if (arrived && inSent) await delay(3000);
    const copies = arrived ? [await countIn('INBOX', SCHED.first), await countIn(pathOf('sent', 'Sent'), SCHED.first)] : [0, 0];
    ok('schedSentOnce', !!goneAt && goneAt >= when.getTime() && copies[0] === 1 && copies[1] === 1, { goneAt: goneAt && goneAt - when.getTime(), copies });
    const message = arrived ? await engine('open', { folder: 'INBOX', uid: arrived.uid, markSeen: false }) : null;
    ok('schedArrivesWithSnapshot', !!message && /<div class="palette-signature">/.test(message.html || '') && /src="data:image\/png;base64,/.test(message.html || '') && (message.attachments || []).some((a) => a.filename === 'smoke-icon.png' && !a.inline && a.size === fs.statSync(attachFile).size), message && { attachments: (message.attachments || []).map((a) => [a.filename, a.inline, a.size]) });
    schedFirstUid = arrived ? arrived.uid : null;
    const note = await waitFor(() => (mail.notified || []).slice(notifiedBefore).find((n) => job && n.scheduled === job.id), 10000);
    ok('schedNotified', !!note && /^E-mail agendado enviado · /.test(String(note.title)) && /^Para /.test(String(note.body)) && String(note.body).endsWith(`: ${SCHED.first}`), note && { title: note.title, body: note.body, suppressed: note.suppressed });
    const hidden = await waitFor(async () => {
      const s = await view.state();
      return s && s.scheduled && s.scheduled.count === 0 && !s.scheduled.shown;
    }, 8000);
    ok('schedFolderHides', !!hidden);
    fs.rmSync(imgDir, { recursive: true, force: true });
  });

  await step('agendados', async () => {
    if (await composeOpen()) await discardCompose();
    const sentPath = pathOf('sent', 'Sent');
    // 1. Resposta agendada com a assinatura de imagem; a conta volta a "Só texto" antes da hora: sai com o instantâneo
    const original = schedFirstUid || receivedUid;
    const reSubject = `Re: ${schedFirstUid ? SCHED.first : sentSubject}`;
    let replyJob = null;
    let replyWhen = null;
    await openFolder('INBOX');
    if (original && (await openMessage(original))) {
      await action('reply');
      if (await waitFor(composeOpen, 5000)) {
        const placed = await waitFor(async () => ((await view.state()) || {}).composeSig === 'placed', 6000);
        const body = await view.js(`document.querySelector('#compose [name="body"]').value`);
        await setCompose({ body: `Resposta agendada do smoke.${body}` });
        await view.click('#compose-later');
        if (await schedModal()) {
          replyWhen = nextSlot();
          await pickAt(replyWhen);
        }
        await waitFor(async () => !(await composeOpen()), 20000, 200);
        replyJob = await waitFor(() => jobBySubject(reSubject), 5000);
        ok('schedReplyScheduled', !!placed && !!replyJob && replyJob.sig.mode === 'snapshot' && !!replyJob.message.replyTo && !!replyJob.message.inReplyTo, replyJob ? { sig: replyJob.sig, replyTo: replyJob.message.replyTo, original } : { placed: !!placed });
      } else ok('schedReplyScheduled', false, 'o editor não abriu');
    } else ok('schedReplyScheduled', false, 'a mensagem não abriu');
    if (await identityModal()) {
      await view.click('#identity-kind-text');
      await view.set('#identity-signature', 'Equipe Palette (smoke)');
      await identitySave();
    }
    const textOnly = await waitFor(() => !(manager.find(id).mail || {}).sig && !fs.existsSync(path.join(userData, 'mail', 'signatures', id)), 5000);
    const stillWaiting = !!replyJob && !jobGone(replyJob) && fs.existsSync(path.join(schedRoot, replyJob.id, 'sig', 'meta.json'));
    ok('schedSnapshotSurvivesTextOnly', !!textOnly && stillWaiting, { textOnly: !!textOnly, stillWaiting });
    // 2. Desfazer: o editor volta com a mensagem; o agendado sai da lista e, descartado o editor, do disco
    await composeNew(SCHED.undo);
    const undoJob = await scheduleOpenCompose(SCHED.undo);
    const undoToast = await waitToast((t) => /^Agendado para /.test(t));
    const clicked = await clickUndo();
    const back = await waitFor(async () => (await composeOpen()) && (await subjectField()) === SCHED.undo, 8000);
    const undoDisk = undoJob ? readJob(undoJob.id) : null;
    const offList = !!undoJob && !((mail.scheduler.list(id).value || {}).list || []).some((j) => j.id === undoJob.id);
    await discardCompose();
    const undoGone = undoJob ? await waitFor(() => jobGone(undoJob), 8000) : null;
    ok('schedUndo', !!undoJob && !!undoToast && clicked === true && !!back && !!undoDisk && undoDisk.state === 'editing' && undoDisk.canceled === true && offList && !!undoGone, { job: !!undoJob, toast: undoToast, clicked, back: !!back, state: undoDisk && undoDisk.state, canceled: undoDisk && undoDisk.canceled, offList, gone: !!undoGone });
    // 3. Editar: o leitor desliga as ações e o título do editor diz quando sai; Reagendar no editor regrava o mesmo
    // agendado; fechar (×) o editor de outro Editar devolve o agendado como estava
    await composeNew(SCHED.edit);
    const editJob = await scheduleOpenCompose(SCHED.edit, 'afternoon');
    await openScheduledView();
    const editOpen = editJob ? await openJobRow(editJob.id) : null;
    await schedAction('edit');
    const editor = await waitFor(async () => (await composeOpen()) && /^Mensagem agendada · /.test(String(await view.text('#compose-title'))), 8000);
    const editingDisk = editJob ? (readJob(editJob.id) || {}).state : null;
    const readerOff = await waitFor(async () => {
      const s = await view.state();
      return !!(s && s.schedOpen && s.schedOpen.actions.length && s.schedOpen.actions.every((a) => a.endsWith(':off')));
    }, 4000);
    await setCompose({ subject: SCHED.edited });
    await view.click('#compose-later');
    let reTitle = null;
    if (await schedModal()) {
      reTitle = await view.text('.sched-modal h2');
      await view.click('.sched-modal [data-preset="morning"]');
      await view.click('#sched-ok');
    }
    await waitFor(async () => !(await composeOpen()), 20000, 200);
    const edited = editJob
      ? await waitFor(() => {
        const j = readJob(editJob.id);
        return j && j.state === 'scheduled' && j.message.subject === SCHED.edited ? j : null;
      }, 8000)
      : null;
    ok('schedEditInEditor', !!editOpen && !!editor && editingDisk === 'editing' && !!readerOff && reTitle === 'Reagendar envio' && !!edited && new Date(edited.sendAt).getHours() === 8 && edited.message.messageId === editJob.message.messageId, { open: !!editOpen, editor: !!editor, editingDisk, readerOff: !!readerOff, reTitle, sendAtHour: edited && new Date(edited.sendAt).getHours() });
    let closedBack = null;
    if (editJob && (await openJobRow(editJob.id))) {
      await schedAction('edit');
      if (await waitFor(composeOpen, 8000)) {
        await view.click('#compose-close');
        if (await waitFor(() => view.visible('#confirm-ok'), 1500)) await view.click('#confirm-ok');
        closedBack = await waitFor(async () => !(await composeOpen()) && (readJob(editJob.id) || {}).state === 'scheduled', 8000);
      }
    }
    ok('schedEditCloseRestores', !!closedBack, editJob && readJob(editJob.id) && readJob(editJob.id).state);
    // 4. Reagendar… no leitor (outro horário) e Enviar agora: sai uma vez, com o assunto editado
    let moved = null;
    if (editJob && (await openJobRow(editJob.id))) {
      await schedAction('reschedule');
      if (await schedModal()) {
        await view.click('.sched-modal [data-preset="afternoon"]');
        await view.click('#sched-ok');
      }
      moved = await waitFor(() => {
        const j = readJob(editJob.id);
        return j && j.state === 'scheduled' && new Date(j.sendAt).getHours() === 13 ? j : null;
      }, 8000);
      if (await openJobRow(editJob.id)) await schedAction('sendNow');
    }
    const sentNow = editJob ? await waitFor(() => jobGone(editJob), 60000, 500) : null;
    const nowArrived = sentNow ? await findById('INBOX', SCHED.edited, editJob.message.messageId) : null;
    if (nowArrived) await delay(3000);
    const nowToast = await waitToast((t) => t === 'Mensagem enviada' || /^Sem conexão agora/.test(t), 3000);
    ok('schedRescheduleAndSendNow', !!moved && !!sentNow && !!nowArrived && (await countIn('INBOX', SCHED.edited)) === 1, { moved: !!moved, sentNow: !!sentNow, arrived: !!nowArrived, toast: nowToast });
    // 5. Cancelar envio (no leitor): o editor abre com a mensagem e ela sai de Agendados; descartar apaga
    await composeNew(SCHED.cancel);
    const cancelJob = await scheduleOpenCompose(SCHED.cancel);
    await openScheduledView();
    if (cancelJob && (await openJobRow(cancelJob.id))) await schedAction('cancel');
    const cancelBack = await waitFor(async () => (await composeOpen()) && (await subjectField()) === SCHED.cancel, 8000);
    const cancelHidden = !!cancelJob && !!(await waitFor(async () => !(await schedList()).some((j) => j.id === cancelJob.id) && !((mail.scheduler.list(id).value || {}).list || []).some((j) => j.id === cancelJob.id), 5000));
    await discardCompose();
    const cancelGone = cancelJob ? await waitFor(() => jobGone(cancelJob), 8000) : null;
    ok('schedCancelSend', !!cancelJob && !!cancelBack && cancelHidden && !!cancelGone, { job: !!cancelJob, back: !!cancelBack, hidden: cancelHidden, gone: !!cancelGone });
    // 6. Excluir (pergunta antes, começando no Cancelar)
    await composeNew(SCHED.del);
    const delJob = await scheduleOpenCompose(SCHED.del);
    await openScheduledView();
    if (delJob && (await openJobRow(delJob.id))) await schedAction('delete');
    const asked = await confirmShown();
    if (asked) await view.click('#confirm-ok');
    const delGone = delJob ? await waitFor(() => jobGone(delJob), 8000) : null;
    const delToast = await waitToast((t) => t === 'Mensagem agendada excluída', 4000);
    ok('schedDelete', !!delJob && !!asked && asked.ok === 'Excluir' && asked.focus === 'confirm-cancel' && !!delGone && !!delToast, { job: !!delJob, asked, gone: !!delGone, toast: !!delToast });
    // 7. A resposta: sai na hora com a imagem do instantâneo acima da citação; o original fica respondido
    if (replyJob) {
      await openFolder('INBOX');
      await waitFor(() => jobGone(replyJob), Math.max(0, replyWhen.getTime() - Date.now()) + 90000, 500);
      const reply = jobGone(replyJob) ? await findById('INBOX', reSubject, replyJob.message.messageId) : null;
      const full = reply ? await engine('open', { folder: 'INBOX', uid: reply.uid, markSeen: false }) : null;
      const h = (full && full.html) || '';
      const sigAt = h.indexOf('palette-signature');
      const quoteAt = h.indexOf('escreveu:');
      const ref = replyJob.message.replyTo;
      const answered = full && ref ? await waitFor(async () => ((await engine('list', { folder: ref.folder, limit: 60 })).messages.find((m) => m.uid === ref.uid) || {}).answered === true, 15000, 700) : null;
      ok('schedReplySnapshotSig', !!full && sigAt >= 0 && /src="data:image\/png;base64,/.test(h) && (quoteAt < 0 || sigAt < quoteAt) && !!answered, full ? { sig: sigAt >= 0, img: /data:image\/png/.test(h), order: [sigAt, quoteAt], answered: !!answered } : { gone: jobGone(replyJob) });
    } else ok('schedReplySnapshotSig', false, 'sem a resposta agendada');
    // 8. Escritos à mão, como uma queda os deixaria, e lidos pelo agendador (rescan: só o smoke chama)
    const now0 = Date.now();
    const mid = () => `<${crypto.randomUUID()}@palette.test>`;
    const handJob = (subject, extra = {}, messageId = mid()) => {
      const job = { v: 1, id: crypto.randomUUID(), account: id, serverKey: null, createdAt: now0 - 31 * 3600000, updatedAt: now0, sendAt: now0 - 60000, state: 'scheduled', attempts: 0, firstTryAt: null, lastAttemptAt: null, nextTry: null, lastError: null, lateBy: null, heldReason: null, resent: 0, retries: 0, canceled: false, before: null, corrupt: false, message: { to: self, cc: [], bcc: [], subject, text: 'Agendado escrito à mão pelo smoke.', inReplyTo: null, references: [], replyTo: null, messageId }, files: [], sig: { mode: 'none' }, forwarded: false, ...extra };
      fs.mkdirSync(path.join(schedRoot, job.id), { recursive: true, mode: 0o700 });
      fs.writeFileSync(path.join(schedRoot, job.id, 'job.json'), JSON.stringify(job), { mode: 0o600 });
      return job;
    };
    // "sending" que já saiu: enviado pelo motor (cópia em Enviados) e o motor reiniciado (não lembra de ter enviado)
    const alreadyId = mid();
    const pre = await sendDirect(outgoing(SCHED.sentAlready, alreadyId, 'Agendado escrito à mão pelo smoke.'));
    const preSent = pre && pre.ok ? await findById(sentPath, SCHED.sentAlready, alreadyId) : null;
    const mark = viewEvents.length;
    await mail.restartWorker();
    const online = await waitFor(() => stateName() === 'online' && viewEvents.slice(mark).some((e) => e.name === 'state' && e.state === 'online'), 40000, 300);
    const sending = { state: 'sending', attempts: 1, firstTryAt: now0 - 60000, lastAttemptAt: now0 - 60000 };
    const hand = {
      already: handJob(SCHED.sentAlready, sending, alreadyId),
      unsent: handJob(SCHED.unsent, sending),
      late2h: handJob(SCHED.late2h, { sendAt: now0 - 2 * 3600000 }),
      late30h: handJob(SCHED.late30h, { sendAt: now0 - 30 * 3600000 }),
    };
    const notifiedMark = (mail.notified || []).length;
    const added = mail.scheduler.rescan();
    await waitFor(() => jobGone(hand.already) && jobGone(hand.late2h) && (readJob(hand.unsent.id) || {}).state === 'uncertain' && (readJob(hand.late30h.id) || {}).state === 'held', 60000, 500);
    const notes = () => (mail.notified || []).slice(notifiedMark);
    await delay(3000);
    const alreadyCopies = [await countIn('INBOX', SCHED.sentAlready), await countIn(sentPath, SCHED.sentAlready)];
    ok('schedSendingAlreadySent', added === 4 && !!preSent && !!online && jobGone(hand.already) && alreadyCopies[0] === 1 && alreadyCopies[1] === 1 && notes().some((n) => n.scheduled === hand.already.id && /^E-mail agendado enviado/.test(n.title)), { added, preSent: !!preSent, online: !!online, gone: jobGone(hand.already), copies: alreadyCopies });
    const unsentNote = notes().find((n) => n.scheduled === hand.unsent.id && n.failure);
    ok('schedSendingUncertain', (readJob(hand.unsent.id) || {}).state === 'uncertain' && (await countIn('INBOX', SCHED.unsent)) === 0 && !!unsentNote && unsentNote.body === 'Não deu para confirmar o envio. Ele continua em Agendados.', { state: (readJob(hand.unsent.id) || {}).state, note: unsentNote && unsentNote.body });
    const late2hArrived = jobGone(hand.late2h) ? await findById('INBOX', SCHED.late2h, hand.late2h.message.messageId, 20000) : null;
    const lateNote = notes().find((n) => n.scheduled === hand.late2h.id);
    ok('schedLate2hSent', !!late2hArrived && !!lateNote && /^Enviado com atraso · /.test(String(lateNote.title)), { arrived: !!late2hArrived, note: lateNote && lateNote.title });
    const held = readJob(hand.late30h.id);
    const heldNote = notes().find((n) => n.scheduled === hand.late30h.id && n.failure);
    ok('schedLate30hHeld', !!held && held.state === 'held' && held.heldReason === 'late' && (await countIn('INBOX', SCHED.late30h)) === 0 && !!heldNote && /^Passou mais de um dia do horário agendado/.test(heldNote.body), { state: held && held.state, reason: held && held.heldReason, note: heldNote && heldNote.body });
    // O "!" âmbar no painel; o clique no aviso do atrasado abre Agendados nele, com o chip e as ações
    const alert = await waitFor(async () => (((await view.state()) || {}).scheduled || {}).alert === true, 5000);
    await openFolder('INBOX');
    if (heldNote && typeof heldNote.onClick === 'function') await heldNote.onClick();
    const heldOpen = await waitFor(async () => {
      const s = await view.state();
      return s && s.schedOpen && s.schedOpen.id === hand.late30h.id && s.schedOpen.actions.length ? s : null;
    }, 8000);
    const heldRow = heldOpen && (heldOpen.sched || []).find((j) => j.id === hand.late30h.id);
    ok('schedFailureClickOpens', !!alert && !!heldOpen && !!heldRow && heldRow.status === 'Atrasado — aguardando você' && ['sendNow', 'edit', 'reschedule', 'cancel', 'delete'].every((a) => heldOpen.schedOpen.actions.includes(a)), { alert: !!alert, row: heldRow, actions: heldOpen && heldOpen.schedOpen.actions });
    await shot('mail-scheduled-held.png', wc);
    await schedAction('delete');
    if (await confirmShown()) await view.click('#confirm-ok');
    const heldGone = await waitFor(() => jobGone(hand.late30h), 8000);
    // Incerto: Conferir em Enviados (não está) e Enviar mesmo assim (pergunta, começando no Cancelar): sai uma vez
    const unOpen = await openJobRow(hand.unsent.id);
    const unActions = unOpen ? unOpen.actions : [];
    await schedAction('check');
    const checkToast = await waitToast((t) => t === 'Não está em Enviados.', 20000);
    await waitFor(async () => {
      const s = await view.state();
      return s && s.schedOpen && s.schedOpen.actions.includes('sendAnyway');
    }, 5000);
    await schedAction('sendAnyway');
    const confirm = await confirmShown();
    if (confirm) await view.click('#confirm-ok');
    const unsentGone = await waitFor(() => jobGone(hand.unsent), 60000, 500);
    const unsentArrived = unsentGone ? await findById('INBOX', SCHED.unsent, hand.unsent.message.messageId) : null;
    if (unsentArrived) await delay(3000);
    ok('schedUncertainCheckAndSend', !!heldGone && unActions.includes('check') && unActions.includes('sendAnyway') && !unActions.includes('sendNow') && !!checkToast && !!confirm && confirm.ok === 'Enviar mesmo assim' && confirm.focus === 'confirm-cancel' && !!unsentArrived && (await countIn('INBOX', SCHED.unsent)) === 1, { heldGone: !!heldGone, actions: unActions, checkToast: !!checkToast, confirm, arrived: !!unsentArrived });
    await openFolder('INBOX');
    // 9. Um agendado para amanhã fica para a etapa "remover" (sai com a conta)
    keepJob = handJob(SCHED.keep, { sendAt: Date.now() + 20 * 3600000, createdAt: Date.now() });
    ok('schedKeepLoaded', mail.scheduler.rescan() === 1 && mail.scheduledCount(id) === 1, mail.scheduledCount(id));
    // 10. calls.log: os passos do agendador só com códigos e contagens
    const log = fs.existsSync(callsLog) ? fs.readFileSync(callsLog).subarray(logStart).toString('utf8') : '';
    const lines = log.split('\n').filter((l) => /agendad/.test(l));
    const leaks = [...Object.values(SCHED), 'Ana Teste', 'smoke-icon', 'rodape-agendado', 'Logo do agendado', 'Resposta agendada', 'escrito à mão', 'Enviar mais tarde.'].filter((t) => lines.some((l) => l.includes(t)));
    ok('schedCallsLog', /agendado criado anexos=1 assinatura=snapshot/.test(log) && /agendado enviado/.test(log) && /agendado conferido em Enviados resultado=saiu/.test(log) && /agendado conferido em Enviados resultado=não está/.test(log) && /agendado esperando você motivo=late/.test(log) && /atraso=/.test(log) && !leaks.length, { lines: lines.length, leaks });
  });

  // ---------- 12d'''. Agendado com o SMTP fora do ar (1.6.0): uma 2ª conta, com endereço próprio e a mesma caixa da ana,
  // nasce com o SMTP num proxy TCP local que repassa ao servidor de teste. O proxy fecha a porta (conexão recusada): o
  // agendado fica "Sem conexão — tenta de novo às …" (recuo de 1 min); a porta volta e ele sai uma vez só. A configuração
  // da conta nunca muda (servidor/usuário mudou = esperando você); a conta sai no fim. ----------
  await step('agendado sem conexão', async () => {
    if (await composeOpen()) await discardCompose();
    const stored = manager.find(id).mail;
    const proxy = await startSmtpProxy(stored.smtp.host, stored.smtp.port);
    const subject = `Palette smoke sem conexao ${stamp}`;
    const messageId = `<${crypto.randomUUID()}@palette.test>`;
    let id2 = null;
    try {
      await proxy.down(); // fora do ar desde antes do horário
      const server = (s) => ({ host: s.host, port: s.port, security: s.security, user: s.user });
      const config = {
        email: 'ana.agendada@palette.test',
        displayName: 'Ana Agendada',
        signature: '',
        imap: server(stored.imap),
        smtp: { ...server(stored.smtp), host: '127.0.0.1', port: proxy.port },
        provider: null,
        pins: { imap: stored.pins.imap, smtp: stored.pins.smtp || stored.pins.imap },
      };
      id2 = await shellJs(`window.palette.add(${JSON.stringify({ service: 'mail', name: 'Agendada (smoke)', mail: config, password })})`);
      if (typeof id2 !== 'string') throw new Error('a 2ª conta não foi criada');
      manager.select(id);
      const state2 = () => {
        const st = mail.state(id2);
        return typeof st === 'string' ? st : st && st.state;
      };
      const online = await waitFor(() => state2() === 'online', 40000, 300);
      const keyBefore = JSON.stringify(manager.find(id2).mail.smtp);
      const r = await mail.scheduler.schedule(id2, { message: { to: self, cc: [], bcc: [], subject, text: 'Agendado do smoke com o SMTP fora do ar.', messageId }, sendAt: Date.now() + schedMinLead() + 2000 });
      const jid = r && r.ok ? r.value.id : null;
      const job = () => (jid ? readJob(jid) : null);
      // Na hora: a conexão é recusada → recuo, nada enviado
      const retry = jid ? await waitFor(() => (job() && job().state === 'retry' ? job() : null), schedMinLead() + 60000, 300) : null;
      // A conta na tela (como quem confere): Agendados dela, clicado até a pasta aparecer e abrir
      const wc2 = manager.entries.get(id2) && manager.entries.get(id2).view.webContents;
      const js2 = (code) => (wc2 && !wc2.isDestroyed() ? wc2.executeJavaScript(code, true).catch(() => null) : Promise.resolve(null));
      if (retry) manager.select(id2);
      let seen = null;
      const chip = retry
        ? await waitFor(async () => {
            seen = await js2(`(() => { const s = window.__mailSmoke && window.__mailSmoke.state(); if (!s) return { smoke: false }; if (!Array.isArray(s.sched)) { const b = document.querySelector('#folders .sched-folder'); if (b) b.click(); return { view: s.view && s.view.kind, button: !!b }; } const row = s.sched.find((j) => j.id === ${JSON.stringify(jid)}); return { view: 'scheduled', status: row ? row.status : null }; })()`);
            return seen && seen.status && /^Sem conexão — tenta de novo às \d\d:\d\d$/.test(seen.status) ? seen.status : null;
          }, 15000, 300)
        : null;
      manager.select(id);
      const backoff = !!retry && retry.nextTry - retry.lastAttemptAt >= 55000 && retry.nextTry - retry.lastAttemptAt <= 65000 && retry.retries === 1 && ['connect', 'offline'].includes(retry.lastError && retry.lastError.code);
      ok('schedSmtpDownRetry', online && !!jid && backoff && !!chip && proxy.accepted() === 0 && (await countIn('INBOX', subject)) === 0, { online: !!online, scheduled: r && (r.ok || r.error), retry: retry && { state: retry.state, retries: retry.retries, gap: retry.nextTry - retry.lastAttemptAt, code: retry.lastError && retry.lastError.code }, chip, seen: chip ? undefined : seen, accepted: proxy.accepted() });
      // O servidor volta: sai no próximo recuo, uma vez só (e a conta continua com a mesma configuração)
      await proxy.up();
      const gone = jid ? await waitFor(() => !fs.existsSync(path.join(schedRoot, jid)), 90000, 500) : null;
      const arrived = gone ? await findById('INBOX', subject, messageId, 30000) : null;
      if (arrived) await delay(4000);
      const copies = arrived ? await countIn('INBOX', subject) : 0;
      const same = !!manager.find(id2) && JSON.stringify(manager.find(id2).mail.smtp) === keyBefore;
      ok('schedSmtpBackSentOnce', !!gone && !!arrived && copies === 1 && proxy.accepted() >= 1 && same, { gone: !!gone, arrived: !!arrived, copies, accepted: proxy.accepted(), sameConfig: same });
      const log = fs.existsSync(callsLog) ? fs.readFileSync(callsLog).subarray(logStart).toString('utf8') : '';
      ok('schedSmtpDownLog', /agendado falhou código=(connect|offline) tentativa=1 próxima=/.test(log) && !log.split('\n').some((l) => l.includes(subject) || l.includes('ana.agendada')), null);
    } finally {
      if (id2 && manager.find(id2)) await manager.remove(id2);
      manager.select(id);
      await proxy.close();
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
    const forbidden = [password, 'senha-errada-do-smoke', sentSubject, ...Object.values(SUBJECTS), 'texto grande do smoke', 'Reenvio do mesmo editor', 'Mensagem curta do smoke', 'Envio durante o motor travado', FIXTURES.tracking, FIXTURES.attachments, FIXTURES.latin1Text, 'Mensagem de enchimento', 'golpe.exemplo', 'carla@exemplo', 'jose@exemplo', 'rodape-gps', 'assinatura.htm', 'image001', 'Logo Palette', 'João Açúcar', 'assinatura-remota', 'Palette smoke assinatura', 'Orçamento smoke', 'Modelo smoke', 'orçamento de [serviço]', ...Object.values(SCHED), 'rodape-agendado', 'Logo do agendado', 'Resposta agendada do smoke', 'Agendado escrito à mão', 'Mensagem do smoke do Enviar mais tarde', 'Smoke lote conversa', 'Smoke seleção'];
    const leaks = forbidden.filter((text) => log.includes(text));
    if (/remetente\d{3}@/.test(log)) leaks.push('endereço de remetente');
    ok('callsLogNoContent', !leaks.length, leaks);
    details.callsLogMailLines = log.split('\n').filter((l) => l.includes('e-mail')).length;
  });

  // ---------- 15. Remover a conta: segredo e motor esquecem ----------
  await step('remover', async () => {
    // O agendado que ficou (etapa "agendados"): o aviso da remoção conta com ele e a pasta dele sai com a conta
    const removeNote = mail.scheduledRemoveNote(id);
    await manager.remove(id);
    ok('accountRemoved', !manager.find(id) && !manager.entries.has(id));
    const keepGone = keepJob ? await waitFor(() => jobGone(keepJob), 8000) : null;
    ok('schedRemovedWithAccount', removeNote === '1 e-mail agendado será descartado.' && !!keepGone, { removeNote, kept: !!keepJob, gone: !!keepGone });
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
