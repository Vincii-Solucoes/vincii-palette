'use strict';
// Teste do motor de e-mail (src/mail/engine.js) sem a interface, contra o servidor de teste em contêiner (ver README.md).
//   ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron scripts/mail-test/engine-test.js
// Ambiente:
//   PALETTE_SMOKE_MAIL=host:imaps:imap:smtps:submission   padrão 127.0.0.1:1993:1143:1465:1587 (docker run -p do README)
//   MAIL_CONTAINER=palette-mail   contêiner para o docker exec (reset antes e depois, impressão do certificado, outbox)
//   MAIL_NO_RESET=1               não volta as caixas ao estado semeado (as contagens viram só aviso)
// A caixa da ana só é LIDA (fixtures, lista, busca, abrir sem marcar lida); tudo que escreve (envio, marcações, mover,
// apagar) acontece na caixa do bruno com mensagens que o próprio teste mandou, e no fim o teste apaga o que criou ali.
// Assim dá para rodar com MAIL_NO_RESET=1 sem estragar o estado semeado de quem usa o mesmo contêiner.
// O motor é usado como o worker o usa: createEngine({ send, env }) e mensagens { type: 'call', id, method, params };
// respostas { type: 'result', ... } e eventos { type: 'event', account, name, data } chegam pelo send.
// Cada conferência imprime PASS/FAIL (AVISO não conta como falha); código de saída ≠ 0 se alguma falhar.
const { execFileSync, execFile } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
const HERE = __dirname;
const MANIFEST = JSON.parse(fs.readFileSync(path.join(HERE, 'fixtures', 'manifest.json'), 'utf8'));
const USERS = Object.fromEntries(JSON.parse(fs.readFileSync(path.join(HERE, 'test-users.json'), 'utf8')).users.map((u) => [u.email, u.password]));
const [HOST, IMAPS, IMAP, SMTPS, SUBMISSION] = (process.env.PALETTE_SMOKE_MAIL || '127.0.0.1:1993:1143:1465:1587').split(':');
const CONTAINER = process.env.MAIL_CONTAINER || 'palette-mail';
const ANA = 'ana@palette.test';
const BRUNO = 'bruno@palette.test';
const SCRATCH = fs.mkdtempSync(path.join(os.tmpdir(), 'palette-engine-test-'));
// Marca desta rodada: vai no assunto de tudo que o teste manda (a limpeza no fim procura por ela)
const TAG = `Motor-${crypto.randomBytes(3).toString('hex')}`;
// Cco para fora do domínio de teste: o SMTP de teste aceita e só guarda no /srv/outbox (nunca retransmite)
const BCC_OUT = `cco-${crypto.randomBytes(3).toString('hex')}@exemplo.net`;
const fixture = (key) => MANIFEST.fixtures.find((f) => f.key === key);
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ---------- saída ----------
const failures = [];
const warnings = [];
function check(name, ok, detail) {
  const text = detail === undefined ? '' : ` — ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`.slice(0, 400);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${text}`);
  if (!ok) failures.push(name);
  return !!ok;
}
function warn(name, ok, detail) {
  if (ok) return check(name, true, detail);
  console.log(`AVISO ${name}${detail === undefined ? '' : ` — ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`.slice(0, 400)}`);
  warnings.push(name);
  return false;
}

// Nada que o motor imprima pode ter senha ou conteúdo de e-mail: captura console.* durante o teste
const printed = [];
for (const level of ['log', 'info', 'warn', 'error', 'debug']) {
  const original = console[level].bind(console);
  console[level] = (...args) => {
    if (!String(args[0] || '').match(/^(PASS|FAIL|AVISO|==|OK|FALHOU|motor:)/)) printed.push(args.map(String).join(' '));
    original(...args);
  };
}

function docker(...args) {
  return execFileSync('docker', ['exec', CONTAINER, ...args], { encoding: 'utf8', timeout: 60000, stdio: ['ignore', 'pipe', 'pipe'] });
}
function reset(label) {
  if (process.env.MAIL_NO_RESET) return false;
  try {
    const out = docker('palette-mail-reset').trim().split('\n').pop();
    return check(`reset (${label})`, /messages=124/.test(out), out);
  } catch (e) {
    return warn(`reset (${label}) — sem docker exec, contagens só como aviso`, false, String(e.message).split('\n')[0]);
  }
}

// ---------- motor ----------
let engineModule;
try {
  engineModule = require(path.join(ROOT, 'src', 'mail', 'engine.js'));
} catch (e) {
  console.log(`FAIL carregar src/mail/engine.js — ${e.message.split('\n')[0]}`);
  process.exit(2);
}
if (typeof engineModule.createEngine !== 'function') {
  console.log('FAIL src/mail/engine.js não exporta createEngine');
  process.exit(2);
}
const pending = new Map();
const events = [];
const eventWaiters = new Set();
let seq = 0;
function onSend(msg) {
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'result' && pending.has(msg.id)) {
    const resolve = pending.get(msg.id);
    pending.delete(msg.id);
    resolve({ ...msg, at: Date.now() });
  } else if (msg.type === 'event') {
    events.push({ ...msg, at: Date.now() });
    for (const waiter of [...eventWaiters]) waiter();
  }
}
const engine = engineModule.createEngine({ send: onSend, env: { ...process.env, PALETTE_SMOKE: '1' } });
const ENTRY = ['handle', 'onMessage', 'receive', 'dispatch', 'message'].find((k) => engine && typeof engine[k] === 'function');
const deliver = typeof engine === 'function' ? (msg) => engine(msg) : ENTRY ? (msg) => engine[ENTRY](msg) : null;
if (!deliver) {
  console.log(`FAIL createEngine não devolve como entregar mensagens (chaves: ${Object.keys(engine || {}).join(', ')})`);
  process.exit(2);
}
console.log(`motor: entrada ${typeof engine === 'function' ? 'função' : `engine.${ENTRY}()`}`);

/** → { ok, value } | { ok: false, error } (timeout vira error.code 'timeout') */
function call(method, params = {}, timeout = 60000) {
  const id = ++seq;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      resolve({ ok: false, error: { code: 'timeout', message: `${method} sem resposta em ${timeout / 1000} s` } });
    }, timeout);
    pending.set(id, (msg) => {
      clearTimeout(timer);
      resolve(msg);
    });
    try {
      const r = deliver({ type: 'call', id, method, params });
      if (r && typeof r.catch === 'function') r.catch((e) => onSend({ type: 'result', id, ok: false, error: { code: 'exception', message: e.message } }));
    } catch (e) {
      onSend({ type: 'result', id, ok: false, error: { code: 'exception', message: e.message } });
    }
  });
}
const value = (res) => (res && res.ok ? res.value : undefined);
const errCode = (res) => (res && !res.ok && res.error ? res.error.code : null);
const describe = (res) => (res && res.ok ? 'ok' : `${errCode(res)}: ${res && res.error ? res.error.message : '?'}`);

/** Espera um evento (a partir do índice `from`) que satisfaça pred. → o evento ou null. */
function waitEvent(pred, timeout, from = 0) {
  return new Promise((resolve) => {
    const scan = () => events.slice(from).find(pred) || null;
    const found = scan();
    if (found) return resolve(found);
    const waiter = () => {
      const hit = scan();
      if (hit) {
        eventWaiters.delete(waiter);
        clearTimeout(timer);
        resolve(hit);
      }
    };
    const timer = setTimeout(() => {
      eventWaiters.delete(waiter);
      resolve(null);
    }, timeout);
    eventWaiters.add(waiter);
  });
}
const stateEvent = (account, states) => (e) => e.account === account && e.name === 'state' && states.includes(e.data && e.data.state);
const unreadEvent = (account, n) => (e) => e.account === account && e.name === 'unread' && e.data && e.data.inbox === n;
const lastUnread = (account) => {
  const e = [...events].reverse().find((x) => x.account === account && x.name === 'unread');
  return e ? e.data.inbox : null;
};
const statesSince = (account, from) =>
  events
    .slice(from)
    .filter((e) => e.account === account && e.name === 'state')
    .map((e) => `${e.data.state}${e.data.retryIn ? `(${e.data.retryIn})` : ''}`)
    .join(' → ');

// ---------- configuração ----------
const config = ({ user = ANA, imapPort = IMAPS, imapSecurity = 'tls', smtpPort = SUBMISSION, smtpSecurity = 'starttls', pins = { imap: null, smtp: null }, sentSaved = null } = {}) => ({
  email: user,
  displayName: user === ANA ? 'Ana Teste' : 'Bruno Teste',
  signature: '',
  imap: { host: HOST, port: Number(imapPort), security: imapSecurity, user },
  smtp: { host: HOST, port: Number(smtpPort), security: smtpSecurity, user },
  pins,
  provider: null,
  sentSaved,
  archive: null,
});
const outgoing = (fields) => ({ to: [{ name: 'Bruno Teste', address: BRUNO }], cc: [], bcc: [], subject: 'x', text: 'x', inReplyTo: null, references: [], attachments: [], forward: null, replyTo: null, ...fields });

async function findUid(account, folder, subject, timeout = 15000) {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    const res = await call('search', { account, folder, query: subject, limit: 20 });
    const hit = ((value(res) && value(res).messages) || []).find((m) => m.subject === subject);
    if (hit) return hit;
    await delay(700);
  }
  return null;
}
/** Quantas mensagens da pasta têm exatamente esse assunto (busca no servidor). */
async function hits(account, folder, subject) {
  const res = await call('search', { account, folder, query: subject, limit: 100 });
  return res.ok ? res.value.messages.filter((m) => m.subject === subject).length : -1;
}
async function listAll(account, folder) {
  const out = [];
  let cursor = null;
  for (let page = 0; page < 10; page++) {
    const res = await call('list', { account, folder, cursor, limit: 100 });
    if (!res.ok) return out;
    out.push(...res.value.messages);
    cursor = res.value.nextCursor;
    if (!cursor) break;
  }
  return out;
}

// Envio pelo lado do teste (sem o motor), autenticado como bruno, com o certificado fixado — para a mensagem que chega
// com o vigia caído e para pôr uma cópia da fixture de anexos na caixa do bruno (encaminhar)
async function sendDirect(pin, mail) {
  const nodemailer = require('nodemailer');
  const transport = nodemailer.createTransport({
    host: HOST,
    port: Number(SUBMISSION),
    secure: false,
    requireTLS: true,
    auth: { user: BRUNO, pass: USERS[BRUNO] },
    tls: { ca: [pin.pem], checkServerIdentity: (h, cert) => (cert.fingerprint256 === pin.fingerprint256 ? undefined : new Error('certificado diferente do fixado')) },
  });
  transport.on('error', () => {});
  try {
    await transport.sendMail(mail);
  } finally {
    transport.close();
  }
}

// ---------- conferências sem servidor ----------
function unitChecks() {
  console.log('== erros, pastas, validação e TLS (sem servidor)');
  const E = require(path.join(ROOT, 'src', 'mail', 'errors.js'));
  const F = require(path.join(ROOT, 'src', 'mail', 'folders.js'));
  const V = require(path.join(ROOT, 'src', 'mail', 'validate.js'));
  const T = require(path.join(ROOT, 'src', 'mail', 'tlsprobe.js'));
  // Erros de login como o imapflow e o nodemailer montam
  const imapLogin = (code, text) => Object.assign(new Error('Command failed'), { authenticationFailed: true, responseStatus: 'NO', serverResponseCode: code || undefined, responseText: text, response: `2 NO ${code ? `[${code}] ` : ''}${text}` });
  const smtpLogin = (response) => Object.assign(new Error(`Invalid login: ${response}`), { code: 'EAUTH', response, responseCode: Number(response.slice(0, 3)), command: 'AUTH PLAIN' });
  const imap = (err) => E.mapError(err, { protocol: 'imap', host: 'imap.exemplo.com.br', port: 993 }).code;
  const smtp = (err) => E.mapError(err, { protocol: 'smtp', host: 'smtp.exemplo.com.br', port: 587 }).code;
  check('erros: IMAP NO [UNAVAILABLE] Too many connections → connect', imap(imapLogin('UNAVAILABLE', 'Too many connections')) === 'connect');
  check('erros: IMAP NO [AUTHENTICATIONFAILED] → auth', imap(imapLogin('AUTHENTICATIONFAILED', 'Authentication failed.')) === 'auth');
  check('erros: IMAP NO sem código, senha errada → auth', imap(imapLogin(null, 'LOGIN failed.')) === 'auth');
  check('erros: IMAP NO [ALERT] Too many simultaneous connections (Gmail) → connect', imap(imapLogin('ALERT', 'Too many simultaneous connections. (Failure)')) === 'connect');
  check('erros: IMAP NO "Temporary authentication failure" → connect', imap(imapLogin(null, 'Temporary authentication failure. [host:2026-12-05]')) === 'connect');
  check('erros: SMTP 535 "too many connections" → connect', smtp(smtpLogin('535 5.7.0 Too many simultaneous connections, try again later')) === 'connect');
  check('erros: SMTP 454 (passageiro) → connect', smtp(smtpLogin('454 4.7.0 Cannot authenticate due to temporary system problem')) === 'connect');
  check('erros: SMTP 535 senha errada → auth', smtp(smtpLogin('535 5.7.8 Error: authentication failed: authentication failure')) === 'auth');
  // Pasta "Arquivo" no namespace pessoal
  const sent = (p, d) => ({ path: p, delimiter: d });
  check("pastas: namespace 'INBOX.' + '.' → 'INBOX.Arquivo'", F.personalPath({ prefix: 'INBOX.', delimiter: '.' }, [sent('INBOX', '.'), sent('INBOX.Sent', '.')], 'Arquivo') === 'INBOX.Arquivo');
  check("pastas: prefixo 'INBOX' sem delimitador no fim → 'INBOX.Arquivo'", F.personalPath({ prefix: 'INBOX', delimiter: '.' }, [], 'Arquivo') === 'INBOX.Arquivo');
  check("pastas: sem NAMESPACE, todas dentro da Entrada → 'INBOX.Arquivo'", F.personalPath({ prefix: '', delimiter: '.' }, [sent('INBOX', '.'), sent('INBOX.Sent', '.'), sent('INBOX.Trash', '.')], 'Arquivo') === 'INBOX.Arquivo');
  check("pastas: Dovecot padrão (prefixo '') → 'Arquivo'", F.personalPath({ prefix: '', delimiter: '/' }, [sent('INBOX', '/'), sent('Sent', '/'), sent('Clientes/2026', '/')], 'Arquivo') === 'Arquivo');
  // Message-ID estável do editor
  const throwsInvalid = (fn) => {
    try {
      fn();
      return false;
    } catch (e) {
      return e && e.code === 'invalid';
    }
  };
  check('validação: Message-ID <uuid@domínio> aceito', V.messageId(`<${crypto.randomUUID()}@palette.test>`) !== null && V.messageId(undefined) === null && V.messageId('') === null);
  check('validação: Message-ID sem colchetes, com espaço ou longo demais → invalid', throwsInvalid(() => V.messageId('sem-colchetes')) && throwsInvalid(() => V.messageId('<a b@c>')) && throwsInvalid(() => V.messageId(`<${'a'.repeat(190)}@${'b'.repeat(20)}>`)) && throwsInvalid(() => V.messageId('<a@b@c>')));
  check('validação: prazo do envio não numérico → invalid', throwsInvalid(() => V.deadline('amanhã', 0)) && throwsInvalid(() => V.deadline(Infinity, 0)) && V.deadline(undefined, 7) === 7);
  // Fixação soma confiança: CAs padrão + o certificado confiado
  const root = new crypto.X509Certificate(require('node:tls').rootCertificates[0]);
  const opts = T.tlsOptions({ fingerprint256: root.fingerprint256, pem: root.toString() });
  check('tls: fixação = CAs padrão + certificado confiado', Array.isArray(opts.ca) && opts.ca.length > 50 && opts.ca[opts.ca.length - 1] === root.toString() && opts.rejectUnauthorized === true, { cas: opts.ca && opts.ca.length });
}

// ---------- fixação + certificado válido por CA (processo filho com NODE_EXTRA_CA_CERTS) ----------
// Roda num processo separado: a CA de teste entra como se fosse pública (NODE_EXTRA_CA_CERTS só vale na partida).
// Servidores IMAPS/SMTPS falsos com o certificado pedido; o motor só faz o `test` contra eles.
function pinChild({ dir, enginePath }) {
  const tls = require('node:tls');
  const fs = require('node:fs');
  const path = require('node:path');
  const { X509Certificate } = require('node:crypto');
  const { createEngine } = require(enginePath);
  const rd = (n) => fs.readFileSync(path.join(dir, n), 'utf8');
  const serve = (kind, name) =>
    new Promise((resolve) => {
      const server = tls.createServer({ key: rd(`${name}.key`), cert: rd(`${name}.crt`) }, (sock) => {
        sock.on('error', () => {});
        const w = (l) => sock.write(`${l}\r\n`);
        let buf = '';
        w(kind === 'imap' ? '* OK [CAPABILITY IMAP4rev1 AUTH=PLAIN] pronto' : '220 teste ESMTP');
        sock.on('data', (d) => {
          buf += d.toString('latin1');
          let i;
          while ((i = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, i).replace(/\r$/, '');
            buf = buf.slice(i + 1);
            if (kind === 'imap') {
              const [tag, cmd] = line.split(' ');
              const c = (cmd || '').toUpperCase();
              if (c === 'CAPABILITY') {
                w('* CAPABILITY IMAP4rev1 AUTH=PLAIN');
                w(`${tag} OK`);
              } else if (c === 'LOGIN' || c === 'AUTHENTICATE') w(`${tag} OK [CAPABILITY IMAP4rev1] logado`);
              else if (c === 'LIST') {
                w('* LIST () "/" INBOX');
                w(`${tag} OK`);
              } else if (c === 'LOGOUT') {
                w('* BYE');
                w(`${tag} OK`);
                sock.end();
              } else w(`${tag} OK`);
            } else {
              const c = line.split(' ')[0].toUpperCase();
              if (c === 'EHLO') {
                w('250-teste');
                w('250 AUTH PLAIN LOGIN');
              } else if (c === 'AUTH') w('235 ok');
              else if (c === 'QUIT') {
                w('221 tchau');
                sock.end();
              } else w('250 ok');
            }
          }
        });
      });
      server.listen(0, '127.0.0.1', () => resolve(server));
    });
  (async () => {
    const replies = new Map();
    let n = 0;
    const engine = createEngine({ send: (m) => m.type === 'result' && replies.has(m.id) && replies.get(m.id)(m), env: {} });
    const call = (method, params) =>
      new Promise((resolve) => {
        const id = ++n;
        replies.set(id, resolve);
        engine.handle({ type: 'call', id, method, params });
      });
    const pinOf = (name) => {
      const pem = rd(`${name}.crt`);
      return { fingerprint256: new X509Certificate(pem).fingerprint256, pem };
    };
    const run = async (cert, pin) => {
      const is = await serve('imap', cert);
      const ss = await serve('smtp', cert);
      const cfg = {
        email: 'teste@palette.test',
        imap: { host: 'localhost', port: is.address().port, security: 'tls', user: 'teste' },
        smtp: { host: 'localhost', port: ss.address().port, security: 'tls', user: 'teste' },
        pins: { imap: pin, smtp: pin },
      };
      const r = await call('test', { config: cfg, secret: { password: 'x' } });
      is.close();
      ss.close();
      if (!r.ok) return { erro: r.error.code };
      const brief = (x) => (x.ok ? 'ok' : x.error.code);
      return { imap: brief(r.value.imap), smtp: brief(r.value.smtp) };
    };
    const out = {
      semFixacao: await run('leaf', null),
      fixadoNoAntigoServidorComCertValido: await run('leaf', pinOf('old')),
      fixadoNoProprio: await run('old', pinOf('old')),
      outroAutoassinado: await run('other', pinOf('old')),
    };
    console.log(`PINCHILD ${JSON.stringify(out)}`);
    process.exit(0);
  })().catch((e) => {
    console.log(`PINCHILD ${JSON.stringify({ erro: String((e && e.message) || e) })}`);
    process.exit(1);
  });
}

async function pinWithCaValidCert() {
  console.log('== fixação + certificado válido por CA');
  const dir = path.join(SCRATCH, 'pin');
  fs.mkdirSync(dir);
  const ossl = (...args) => execFileSync('openssl', args, { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000 });
  const selfSigned = (name) => ossl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', `${name}.key`, '-out', `${name}.crt`, '-days', '2', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1');
  try {
    // CA de teste (vira "pública" no filho) e um certificado para localhost emitido por ela
    ossl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'ca.key', '-out', 'ca.crt', '-days', '2', '-subj', '/CN=Palette Teste CA', '-addext', 'basicConstraints=critical,CA:TRUE', '-addext', 'keyUsage=critical,keyCertSign,cRLSign');
    ossl('req', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'leaf.key', '-out', 'leaf.csr', '-subj', '/CN=localhost');
    fs.writeFileSync(path.join(dir, 'leaf.ext'), 'subjectAltName=DNS:localhost,IP:127.0.0.1\nbasicConstraints=CA:FALSE\nextendedKeyUsage=serverAuth\n');
    ossl('x509', '-req', '-in', 'leaf.csr', '-CA', 'ca.crt', '-CAkey', 'ca.key', '-CAcreateserial', '-out', 'leaf.crt', '-days', '2', '-extfile', 'leaf.ext');
    selfSigned('old'); // o autoassinado em que o usuário confiou
    selfSigned('other'); // outro autoassinado (interceptação)
  } catch (e) {
    return warn('fixação + certificado válido por CA — sem openssl para gerar os certificados: pulado', false, String(e.message).split('\n')[0]);
  }
  const src = `(${pinChild.toString()})(${JSON.stringify({ dir, enginePath: path.join(ROOT, 'src', 'mail', 'engine.js') })})`;
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1', NODE_EXTRA_CA_CERTS: path.join(dir, 'ca.crt') };
  const outText = await new Promise((resolve) => execFile(process.execPath, ['-e', src], { env, timeout: 90000 }, (err, stdout) => resolve(String(stdout || ''))));
  const line = outText.split('\n').find((l) => l.startsWith('PINCHILD '));
  let r = null;
  try {
    r = line ? JSON.parse(line.slice(9)) : null;
  } catch {
    r = null;
  }
  const both = (x, code) => !!x && x.imap === code && x.smtp === code;
  check('sem fixação: certificado válido por CA conecta (base)', r && both(r.semFixacao, 'ok'), r);
  check('fixado no autoassinado antigo + servidor agora com certificado válido por CA: conecta', r && both(r.fixadoNoAntigoServidorComCertValido, 'ok'), r && r.fixadoNoAntigoServidorComCertValido);
  check('fixado no próprio certificado autoassinado: conecta', r && both(r.fixadoNoProprio, 'ok'), r && r.fixadoNoProprio);
  check('fixado + outro autoassinado (interceptação): tls-pin', r && both(r.outroAutoassinado, 'tls-pin'), r && r.outroAutoassinado);
  return true;
}

async function main() {
  const counted = reset('início');
  const strict = counted ? check : warn;
  const password = USERS[ANA];
  const pwBruno = USERS[BRUNO];
  const created = []; // { folder, uid } criados pelo teste fora do alcance da busca pela marca (cópia da fixture)
  let serverFingerprint = null;
  try {
    serverFingerprint = docker('openssl', 'x509', '-in', '/etc/palette-mail/cert.pem', '-noout', '-fingerprint', '-sha256').trim().split('=')[1];
  } catch {}

  unitChecks();

  // 1. Teste sem fixação: certificado autoassinado → tls-untrusted com o certificado para o "Confiar"
  console.log('== teste de conexão');
  let res = await call('test', { config: config(), secret: { password } }, 40000);
  const t1 = value(res) || {};
  const imapCert = t1.imap && t1.imap.error && t1.imap.error.detail;
  const smtpCert = t1.smtp && t1.smtp.error && t1.smtp.error.detail;
  check('test sem fixação: IMAP tls-untrusted', t1.imap && !t1.imap.ok && t1.imap.error.code === 'tls-untrusted', t1.imap || describe(res));
  check('test sem fixação: SMTP tls-untrusted', t1.smtp && !t1.smtp.ok && t1.smtp.error.code === 'tls-untrusted', t1.smtp && { ok: t1.smtp.ok, code: t1.smtp.error && t1.smtp.error.code });
  const certOk = (c) => !!c && /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(c.fingerprint256 || '') && /BEGIN CERTIFICATE/.test(c.pem || '') && c.selfSigned === true;
  check('certificado no detalhe (impressão, PEM, autoassinado)', certOk(imapCert), imapCert && { fingerprint256: imapCert.fingerprint256, subject: imapCert.subject, issuer: imapCert.issuer, altNames: imapCert.altNames, reason: imapCert.reason, validTo: imapCert.validTo });
  if (serverFingerprint) check('impressão igual à do certificado do servidor', imapCert && imapCert.fingerprint256 === serverFingerprint, serverFingerprint);
  if (!certOk(imapCert)) return;
  const pinOf = (c) => ({ fingerprint256: c.fingerprint256, pem: c.pem });
  const pins = { imap: pinOf(imapCert), smtp: pinOf(certOk(smtpCert) ? smtpCert : imapCert) };

  // 2. Fixado: conecta (TLS direto no IMAP, STARTTLS no SMTP) e o inverso
  res = await call('test', { config: config({ pins }), secret: { password } }, 40000);
  const t2 = value(res) || {};
  check('test fixado: IMAP 993 TLS + SMTP 587 STARTTLS', t2.imap && t2.imap.ok && t2.smtp && t2.smtp.ok, t2.imap ? { imap: t2.imap.ok || t2.imap.error, smtp: t2.smtp.ok || t2.smtp.error, folders: t2.folders } : describe(res));
  check('test: pastas e capabilities', t2.folders >= 8 && Array.isArray(t2.capabilities) && t2.capabilities.includes('IDLE'), { folders: t2.folders, capabilities: (t2.capabilities || []).slice(0, 12) });
  res = await call('test', { config: config({ imapPort: IMAP, imapSecurity: 'starttls', smtpPort: SMTPS, smtpSecurity: 'tls', pins }), secret: { password } }, 40000);
  const t3 = value(res) || {};
  check('test fixado: IMAP 143 STARTTLS + SMTP 465 TLS', t3.imap && t3.imap.ok && t3.smtp && t3.smtp.ok, t3.imap ? { imap: t3.imap.ok || t3.imap.error, smtp: t3.smtp.ok || t3.smtp.error } : describe(res));
  res = await call('test', { config: config({ user: BRUNO, pins }), secret: { password: 'senha-errada' } }, 40000);
  const t4 = value(res) || {};
  check('test com senha errada: auth', t4.imap && t4.imap.error && t4.imap.error.code === 'auth', t4.imap || describe(res));
  // "O servidor trocou de certificado": o pin é de OUTRO certificado, coerente (PEM e impressão batem — o motor recusa
  // pin incoerente como 'invalid'); serve qualquer raiz do Node, que nunca é a do servidor de teste.
  const otherCert = new crypto.X509Certificate(require('node:tls').rootCertificates[0]);
  const badPins = { imap: { fingerprint256: otherCert.fingerprint256, pem: otherCert.toString() }, smtp: pins.smtp };
  res = await call('test', { config: config({ pins: badPins }), secret: { password } }, 40000);
  const t5 = value(res) || {};
  check('test com impressão fixada diferente: tls-pin', t5.imap && t5.imap.error && t5.imap.error.code === 'tls-pin', t5.imap ? { code: t5.imap.error && t5.imap.error.code, detail: !!(t5.imap.error && t5.imap.error.detail) } : describe(res));
  res = await call('test', { config: { ...config({ pins }), imap: { host: HOST, port: 9, security: 'tls', user: ANA } }, secret: { password } }, 40000);
  const t6 = value(res) || {};
  check('test com porta fechada: connect', t6.imap && t6.imap.error && t6.imap.error.code === 'connect', t6.imap || describe(res));

  await pinWithCaValidCert();

  // 3. Conta da ana ligada (só leitura): vigia em IDLE, não lidas
  console.log('== conta ligada (ana, só leitura)');
  const A = 'conta-ana';
  const cfg = config({ pins });
  check('configure', value(await call('configure', { account: A, config: cfg, secret: { password } })) === true);
  let mark = events.length;
  check('start', value(await call('start', { account: A })) === true);
  const online = await waitEvent(stateEvent(A, ['online']), 30000, mark);
  check('estado online', !!online, statesSince(A, mark));
  const firstUnread = await waitEvent((e) => e.account === A && e.name === 'unread', 15000, mark);
  strict('evento unread = não lidas semeadas', firstUnread && firstUnread.data.inbox === MANIFEST.inbox.unseen, firstUnread && firstUnread.data);
  check('nenhum "new" na 1ª sincronização', !events.slice(mark).some((e) => e.account === A && e.name === 'new'));

  // 4. Pastas em português, na ordem de exibição
  res = await call('folders', { account: A });
  const folders = value(res) || [];
  const names = folders.map((f) => `${f.path}=${f.name}${f.special ? `(${f.special})` : ''}`);
  const bySpecial = Object.fromEntries(folders.filter((f) => f.special).map((f) => [f.special, f]));
  const expectNames = { inbox: 'Entrada', drafts: 'Rascunhos', sent: 'Enviados', archive: 'Arquivo', junk: 'Spam', trash: 'Lixeira' };
  check('folders: especiais em português', Object.entries(expectNames).every(([k, n]) => bySpecial[k] && bySpecial[k].name === n), names.join(', ') || describe(res));
  check('folders: ordem Entrada, Rascunhos, Enviados, Arquivo, Spam, Lixeira', folders.slice(0, 6).map((f) => f.special).join(',') === 'inbox,drafts,sent,archive,junk,trash', folders.slice(0, 6).map((f) => f.special).join(','));
  const sub = folders.find((f) => f.path === 'Clientes/2026');
  check('folders: Clientes/2026 em árvore', !!sub && sub.level === 1 && sub.delimiter === '/' && sub.name === '2026' && sub.parent === 'Clientes', sub);
  strict('folders: contagens da Entrada', bySpecial.inbox && bySpecial.inbox.total === MANIFEST.inbox.total && bySpecial.inbox.unseen === MANIFEST.inbox.unseen, bySpecial.inbox && { total: bySpecial.inbox.total, unseen: bySpecial.inbox.unseen });
  const P = Object.fromEntries(Object.keys(expectNames).map((k) => [k, bySpecial[k] ? bySpecial[k].path : k]));

  // 4b. Pastas comuns semeadas (acento, "&", colchetes, subpasta, mãe implícita) e toda pasta que abre: a lista responde
  // ok com o total que o servidor dá no STATUS. Cobertura, não regressão: o Dovecot do contêiner não reproduz o
  // "Não foi possível carregar" da 1.5.0 (recusa de FETCH, BYE, servidor sem LIST-STATUS) — isso fica com os casos
  // 1, 13, 14 e 15–20 do engine-edge-test.js
  console.log('== pastas comuns');
  const seeded = (MANIFEST.folders && MANIFEST.folders.seeded) || [];
  const missingSeeded = seeded.filter((s) => !folders.some((f) => f.path === s.path && !f.noselect)).map((s) => s.path);
  strict('folders: pastas comuns semeadas, todas selecionáveis', !missingSeeded.length, missingSeeded.length ? { faltam: missingSeeded, pastas: names } : seeded.map((s) => s.path));
  for (const parent of (MANIFEST.folders && MANIFEST.folders.implicitParents) || []) {
    const f = folders.find((x) => x.path === parent);
    strict(`folders: mãe implícita "${parent}" como título (\\Noselect)`, !!f && f.noselect === true && f.unreachable === false, f || 'ausente');
  }
  const wrongLists = [];
  const selectable = folders.filter((f) => !f.noselect);
  for (const f of selectable) {
    const r = await call('list', { account: A, folder: f.path, limit: 50 });
    const v = value(r);
    const seed = seeded.find((s) => s.path === f.path);
    const okList = !!v && typeof v.total === 'number' && (f.total == null || v.total === f.total) && v.messages.length === Math.min(v.total, 50) && !(v.skipped > 0);
    if (!okList) wrongLists.push({ pasta: f.path, resultado: v ? { total: v.total, status: f.total, n: v.messages.length, skipped: v.skipped } : describe(r) });
    else if (seed && v.total !== seed.count) wrongLists.push({ pasta: f.path, total: v.total, semeadas: seed.count });
  }
  check(`list: as ${selectable.length} pastas que abrem respondem ok com o total do servidor`, !wrongLists.length, wrongLists);
  const clientes = seeded.find((s) => s.path === 'Clientes/2026');
  if (clientes) {
    const v = value(await call('list', { account: A, folder: clientes.path, limit: 2 })) || { messages: [] };
    const v2 = v.nextCursor ? value(await call('list', { account: A, folder: clientes.path, cursor: v.nextCursor, limit: 2 })) || { messages: [] } : { messages: [] };
    const subjects = [...v.messages, ...v2.messages].map((m) => m.subject);
    strict('list: Clientes/2026 paginada (2 + 1), assuntos semeados', v.messages.length === 2 && v2.messages.length === clientes.count - 2 && v2.nextCursor == null && subjects.every((s) => /^Mensagem semeada clientes \d\d$/.test(s)), { p1: v.messages.length, p2: v2.messages.length, fim: v2.nextCursor });
  }

  // 5. Lista paginada, do mais novo para o mais antigo
  console.log('== lista');
  const p1 = value(await call('list', { account: A, folder: 'INBOX', limit: 50 })) || { messages: [] };
  const desc = (list) => list.every((m, i) => i === 0 || list[i - 1].uid > m.uid);
  strict('list página 1: 50, total e não lidas', p1.messages.length === 50 && p1.total === MANIFEST.inbox.total && p1.unseen === MANIFEST.inbox.unseen && typeof p1.nextCursor === 'string', { n: p1.messages.length, total: p1.total, unseen: p1.unseen, cursor: typeof p1.nextCursor });
  check('list: UIDs decrescentes', desc(p1.messages));
  const p2 = value(await call('list', { account: A, folder: 'INBOX', cursor: p1.nextCursor, limit: 50 })) || { messages: [] };
  const p3 = p2.nextCursor ? value(await call('list', { account: A, folder: 'INBOX', cursor: p2.nextCursor, limit: 50 })) || { messages: [] } : { messages: [] };
  const all = [...p1.messages, ...p2.messages, ...p3.messages];
  strict('list páginas 2 e 3: 50 + 24, fim sem cursor', p2.messages.length === 50 && p3.messages.length === MANIFEST.inbox.total - 100 && p3.nextCursor == null, { p2: p2.messages.length, p3: p3.messages.length, fim: p3.nextCursor });
  check('list: sem repetição entre páginas e em ordem', new Set(all.map((m) => m.uid)).size === all.length && desc(all));
  const summary = p1.messages[0] || {};
  check('Summary com os campos do contrato', ['uid', 'date', 'from', 'to', 'cc', 'subject', 'seen', 'flagged', 'answered', 'size', 'hasAttachments'].every((k) => k in summary), Object.keys(summary));
  const uidOf = {};
  for (const f of MANIFEST.fixtures) {
    const m = all.find((x) => x.subject === f.subject);
    uidOf[f.key] = m ? m.uid : null;
  }
  check('fixtures na lista (assuntos decodificados)', Object.values(uidOf).every(Boolean), uidOf);
  const att = all.find((m) => m.uid === uidOf.attachments);
  check('hasAttachments na mensagem com anexos', !!att && att.hasAttachments === true && all.find((m) => m.uid === uidOf.latin1).hasAttachments === false);
  strict('lida/não lida conforme semeado', MANIFEST.fixtures.every((f) => !uidOf[f.key] || all.find((m) => m.uid === uidOf[f.key]).seen === f.seen));

  // 6. Abrir cada fixture (sem marcar lida)
  console.log('== abrir');
  const open = async (key, markSeen = false) => value(await call('open', { account: A, folder: 'INBOX', uid: uidOf[key], markSeen })) || {};
  const tracking = await open('tracking');
  check('open rastreio: HTML bruto com os vetores', typeof tracking.html === 'string' && tracking.html.includes('http://127.0.0.1:18080/t/img') && tracking.messageId === fixture('tracking').messageId, { html: typeof tracking.html, messageId: tracking.messageId });
  const latin = await open('latin1');
  check('open latin1 sem charset: texto legível', typeof latin.text === 'string' && latin.text.includes(fixture('latin1').text), (latin.text || '').slice(0, 60));
  const withAtt = await open('attachments');
  const byName = Object.fromEntries((withAtt.attachments || []).map((a) => [a.filename, a]));
  check('open anexos: PDF e PNG com tamanhos', fixture('attachments').attachments.every((a) => byName[a.filename] && byName[a.filename].size === a.size && !byName[a.filename].inline), (withAtt.attachments || []).map((a) => `${a.filename}:${a.size}:${a.inline ? 'inline' : 'anexo'}`));
  check('open anexos: imagem cid inline trocada por data:', (withAtt.attachments || []).some((a) => a.inline && a.cid === 'logo@palette.test') && /data:image\/png/.test(withAtt.html || '') && !/cid:logo/.test(withAtt.html || ''));
  check('open anexos: assunto e Cc', withAtt.subject === fixture('attachments').subject && (withAtt.cc || []).some((c) => c.address === BRUNO));
  check('open anexos: data do cabeçalho (não a hora de abrir)', !!withAtt.date && Math.abs(Date.parse(withAtt.date) - Date.now()) > 60000, withAtt.date);
  const link = await open('link');
  check('open link: HTML com o destino real', /golpe\.exemplo\.net/.test(link.html || ''));
  // Abrir sem markSeen não marca lida: uma não lida qualquer da Entrada da ana (vale com e sem o estado semeado)
  const unseenOne = all.find((m) => !m.seen);
  if (unseenOne) {
    const opened = value(await call('open', { account: A, folder: 'INBOX', uid: unseenOne.uid, markSeen: false })) || {};
    const relisted = await findUid(A, 'INBOX', unseenOne.subject, 5000);
    check('open sem markSeen não marca lida', opened.seen === false && relisted && relisted.seen === false, { aberta: opened.seen, depois: relisted && relisted.seen });
  } else warn('open sem markSeen não marca lida — nenhuma não lida na Entrada da ana', false);

  // 8. Busca no servidor
  console.log('== busca');
  let found = value(await call('search', { account: A, folder: 'INBOX', query: 'enchimento 007' })) || { messages: [] };
  strict('search no assunto', found.messages.length === 1 && found.messages[0].subject === 'Mensagem de enchimento 007', found.messages.map((m) => m.subject));
  found = value(await call('search', { account: A, folder: 'INBOX', query: 'Relatório' })) || { messages: [] };
  check('search com acento', found.messages.some((m) => m.uid === uidOf.attachments), found.messages.length);
  found = value(await call('search', { account: A, folder: 'INBOX', query: 'remetente042@exemplo.com.br' })) || { messages: [] };
  strict('search no remetente', found.messages.length === 1, found.messages.length);
  found = value(await call('search', { account: A, folder: 'INBOX', query: 'Mensagem 042 para testar', body: true })) || { messages: [] };
  strict('search no corpo (body: true)', found.messages.length === 1, found.messages.length);

  // 9. Salvar anexo
  const target = path.join(SCRATCH, 'relatorio.pdf');
  res = await call('saveAttachment', { account: A, folder: 'INBOX', uid: uidOf.attachments, id: byName['relatorio.pdf'] && byName['relatorio.pdf'].id, path: target });
  const savedOk = fs.existsSync(target) && fs.statSync(target).size === byName['relatorio.pdf'].size && fs.readFileSync(target).subarray(0, 5).toString() === '%PDF-';
  check('saveAttachment grava o PDF inteiro', res.ok && savedOk, describe(res));

  // 10. Conta do bruno (escrita): tudo que muda o servidor acontece aqui, com mensagens do próprio teste
  console.log('== conta ligada (bruno, escrita)');
  const W = 'conta-bruno';
  const cfgW = config({ user: BRUNO, pins });
  check('configure (bruno)', value(await call('configure', { account: W, config: cfgW, secret: { password: pwBruno } })) === true);
  mark = events.length;
  await call('start', { account: W });
  check('estado online (bruno)', !!(await waitEvent(stateEvent(W, ['online']), 30000, mark)), statesSince(W, mark));
  await waitEvent((e) => e.account === W && e.name === 'unread', 15000, mark);
  const fW = value(await call('folders', { account: W })) || [];
  const PB = Object.fromEntries(Object.keys(expectNames).map((k) => [k, (fW.find((f) => f.special === k) || {}).path || P[k]]));

  // 11. Enviar para o bruno com anexo e Cco (fora do domínio); responde antes da cópia; Enviados; IDLE avisa a chegada
  console.log('== enviar');
  const attachFile = path.join(SCRATCH, 'anexo-teste.txt');
  fs.writeFileSync(attachFile, 'Anexo do teste do motor do Palette.\n'.repeat(40));
  const subject = `${TAG} envio`;
  mark = events.length;
  const unreadBeforeSend = lastUnread(W);
  const started = Date.now();
  res = await call('send', { account: W, message: outgoing({ bcc: [{ name: '', address: BCC_OUT }], subject, text: 'Olá!\n\n> citação\nVeja https://www.exemplo.com.br\n', attachments: [{ path: attachFile, filename: 'anexo-teste.txt', contentType: 'text/plain' }] }) }, 180000);
  const sent = value(res) || {};
  check('send', res.ok && /^<.+@palette\.test>$/.test(sent.messageId || ''), `${describe(res)} ${JSON.stringify(sent)} ${((Date.now() - started) / 1000).toFixed(1)} s`);
  check('send responde antes da cópia em Enviados (savedToSent null, 1º envio)', sent.savedToSent === null && sent.sentSaved === null && !('duplicate' in sent), sent);
  const cfgEvent = await waitEvent((e) => e.account === W && e.name === 'config' && e.data && e.data.sentSaved === false, 20000, mark);
  check('evento config { sentSaved: false } (cópia gravada em segundo plano)', !!cfgEvent, cfgEvent && `${((cfgEvent.at - started) / 1000).toFixed(1)} s`);
  check('nenhum sent-copy de falha', !events.slice(mark).some((e) => e.account === W && e.name === 'sent-copy'));
  const arrived = await waitEvent((e) => e.account === W && e.name === 'new' && e.data && (e.data.messages || []).some((m) => m.subject === subject), 20000, mark);
  check('evento new pelo IDLE (catchUp false)', !!arrived && arrived.data.catchUp === false, arrived && { catchUp: arrived.data.catchUp, ms: arrived.at - started });
  const newMsg = arrived && arrived.data.messages.find((m) => m.subject === subject);
  check('new com remetente, assunto, data e pasta', !!newMsg && newMsg.folder === 'INBOX' && newMsg.from && newMsg.from.address === BRUNO && !!newMsg.date && newMsg.uid > 0, newMsg);
  check('unread sobe com a chegada', !!(await waitEvent((e) => e.account === W && e.name === 'unread' && e.data.inbox === unreadBeforeSend + 1, 8000, mark)), { antes: unreadBeforeSend, agora: lastUnread(W) });
  const sentCopies = (await listAll(W, PB.sent)).filter((m) => m.subject === subject);
  check('uma cópia em Enviados, lida', sentCopies.length === 1 && sentCopies[0].seen === true, sentCopies.length);
  if (sentCopies[0]) {
    const sentFull = value(await call('open', { account: W, folder: PB.sent, uid: sentCopies[0].uid, markSeen: false })) || {};
    check('cópia em Enviados guarda o Cco', (sentFull.bcc || []).some((b) => b.address === BCC_OUT));
  }
  const received = newMsg ? value(await call('open', { account: W, folder: 'INBOX', uid: newMsg.uid, markSeen: false })) || {} : {};
  check('recebida: anexo com o tamanho certo', (received.attachments || []).some((a) => a.filename === 'anexo-teste.txt' && a.size === fs.statSync(attachFile).size), (received.attachments || []).map((a) => `${a.filename}:${a.size}`));
  check('recebida: sem Cco, From com nome', !(received.bcc || []).length && received.from && received.from.name === 'Bruno Teste', { from: received.from, bcc: received.bcc });
  check('recebida: HTML gerado do texto (citação e link)', /<blockquote/i.test(received.html || '') && /href="https:\/\/www\.exemplo\.com\.br"/.test(received.html || ''));
  try {
    const rcpts = docker('sh', '-c', 'for f in /srv/outbox/*.json; do cat "$f"; echo; done').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    check('envelope SMTP leva o Cco', rcpts.some((r) => r.rcptTos.map((x) => x.toLowerCase()).includes(BCC_OUT)), rcpts.length);
  } catch (e) {
    warn('envelope SMTP leva o Cco (sem docker exec)', false, e.message.split('\n')[0]);
  }

  // 7. Marcar lida ao abrir, flags (na mensagem que acabou de chegar ao bruno)
  if (newMsg) {
    const before = lastUnread(W);
    mark = events.length;
    await call('open', { account: W, folder: 'INBOX', uid: newMsg.uid, markSeen: true });
    check('open com markSeen: unread cai 1', !!(await waitEvent(unreadEvent(W, before - 1), 8000, mark)), { antes: before, agora: lastUnread(W) });
    mark = events.length;
    res = await call('setFlags', { account: W, folder: 'INBOX', uids: [newMsg.uid], add: [], remove: ['\\Seen'] });
    check('setFlags tira \\Seen', value(res) === true, describe(res));
    check('unread volta', !!(await waitEvent(unreadEvent(W, before), 8000, mark)), lastUnread(W));
    res = await call('setFlags', { account: W, folder: 'INBOX', uids: [newMsg.uid], add: ['\\Flagged'], remove: [] });
    const flagged = (value(await call('list', { account: W, folder: 'INBOX', limit: 20 })) || { messages: [] }).messages.find((m) => m.uid === newMsg.uid);
    check('setFlags \\Flagged aparece na lista', value(res) === true && flagged && flagged.flagged === true);
    res = await call('setFlags', { account: W, folder: 'INBOX', uids: [newMsg.uid], add: ['$Junk'], remove: [] });
    warn('setFlags recusa flag fora da lista (invalid)', errCode(res) === 'invalid', describe(res));
  }

  // 11b. Reenvio do mesmo editor (mesmo Message-ID), prazo do main, Message-ID inválido, servidor que grava sozinho
  console.log('== reenvio e prazo');
  const M1 = `<${crypto.randomUUID()}@palette.test>`;
  const dupSubject = `${TAG} duplicado`;
  res = await call('send', { account: W, message: outgoing({ subject: dupSubject, messageId: M1 }) }, 180000);
  check('send com Message-ID do editor', res.ok && value(res).messageId === M1 && !value(res).duplicate, describe(res));
  res = await call('send', { account: W, message: outgoing({ subject: dupSubject, messageId: M1 }) }, 180000);
  check('mesmo Message-ID de novo: duplicate, sem enviar', res.ok && value(res).duplicate === true && value(res).messageId === M1 && value(res).savedToSent === null, value(res) || describe(res));
  await findUid(W, 'INBOX', dupSubject, 10000);
  await delay(4000);
  check('só uma cópia chegou', (await hits(W, 'INBOX', dupSubject)) === 1);
  const M2 = `<${crypto.randomUUID()}@palette.test>`;
  const lateSubject = `${TAG} prazo`;
  res = await call('send', { account: W, deadline: Date.now() + 1000, message: outgoing({ subject: lateSubject, messageId: M2 }) }, 60000);
  check('prazo do main curto demais: offline, sem enviar', errCode(res) === 'offline', describe(res));
  await delay(4000);
  check('nada chegou do envio recusado pelo prazo', (await hits(W, 'INBOX', lateSubject)) === 0);
  res = await call('send', { account: W, message: outgoing({ subject: lateSubject, messageId: M2 }) }, 180000);
  check('o mesmo Message-ID sai depois (não foi gravado como enviado)', res.ok && !value(res).duplicate, value(res) || describe(res));
  check('e chega uma vez', !!(await findUid(W, 'INBOX', lateSubject, 15000)));
  res = await call('send', { account: W, deadline: 'amanhã', message: outgoing({ subject: `${TAG} prazo inválido` }) }, 30000);
  check('prazo não numérico: invalid', errCode(res) === 'invalid', describe(res));
  res = await call('send', { account: W, message: outgoing({ subject: `${TAG} id inválido`, messageId: 'sem-colchetes' }) }, 30000);
  check('Message-ID inválido: invalid', errCode(res) === 'invalid', describe(res));
  // Servidor que grava a cópia sozinho (Gmail): savedToSent true e nada de APPEND
  const selfSubject = `${TAG} servidor grava`;
  await call('configure', { account: W, config: { ...cfgW, sentSaved: true }, secret: { password: pwBruno } });
  res = await call('send', { account: W, message: outgoing({ subject: selfSubject }) }, 180000);
  check('sentSaved true: savedToSent true', res.ok && value(res).savedToSent === true && value(res).sentSaved === true, value(res) || describe(res));
  await findUid(W, 'INBOX', selfSubject, 10000);
  await delay(3000);
  check('sentSaved true: o Palette não grava cópia em Enviados', (await hits(W, PB.sent, selfSubject)) === 0);
  await call('configure', { account: W, config: { ...cfgW, sentSaved: false }, secret: { password: pwBruno } });

  // 12. Responder (\Answered) e encaminhar com os anexos do original
  console.log('== responder e encaminhar');
  if (received.messageId) {
    res = await call('send', { account: W, message: outgoing({ subject: `Re: ${subject}`, text: 'Resposta.\n', inReplyTo: received.messageId, references: [...(received.references || []), received.messageId], replyTo: { folder: 'INBOX', uid: newMsg.uid } }) }, 180000);
    check('responder', res.ok, describe(res));
    let after = null;
    for (let i = 0; i < 20 && !(after && after.answered); i++) {
      if (i) await delay(500);
      after = (value(await call('list', { account: W, folder: 'INBOX', limit: 20 })) || { messages: [] }).messages.find((m) => m.uid === newMsg.uid);
    }
    check('original marcada \\Answered (em segundo plano)', after && after.answered === true);
    const reply = await findUid(W, 'INBOX', `Re: ${subject}`);
    const replyFull = reply ? value(await call('open', { account: W, folder: 'INBOX', uid: reply.uid, markSeen: false })) || {} : {};
    check('resposta com In-Reply-To', replyFull.inReplyTo === received.messageId, replyFull.inReplyTo);
  }
  // Cópia da fixture de anexos na caixa do bruno (o encaminhar lê o original da própria conta)
  try {
    await sendDirect(pins.smtp, { envelope: { from: BRUNO, to: [BRUNO] }, raw: fs.readFileSync(path.join(HERE, 'fixtures', fixture('attachments').file)) });
  } catch (e) {
    warn('cópia da fixture de anexos para o bruno', false, e.message);
  }
  const original = await findUid(W, 'INBOX', fixture('attachments').subject, 15000);
  if (original) created.push({ folder: 'INBOX', uid: original.uid });
  const fwdSubject = `${TAG} Enc: ${fixture('attachments').subject}`;
  res = original ? await call('send', { account: W, message: outgoing({ subject: fwdSubject, text: '---------- Mensagem encaminhada ----------\n', forward: { folder: 'INBOX', uid: original.uid } }) }, 180000) : { ok: false, error: { code: 'sem-original' } };
  check('encaminhar', res.ok, describe(res));
  const fwd = await findUid(W, 'INBOX', fwdSubject);
  const fwdFull = fwd ? value(await call('open', { account: W, folder: 'INBOX', uid: fwd.uid, markSeen: false })) || {} : {};
  const fwdNames = (fwdFull.attachments || []).filter((a) => !a.inline).map((a) => `${a.filename}:${a.size}`);
  check('encaminhada leva os anexos do original', fixture('attachments').attachments.every((a) => fwdNames.includes(`${a.filename}:${a.size}`)), fwdNames);
  res = await call('send', { account: W, message: outgoing({ to: [{ name: '', address: 'sem-arroba' }] }) }, 30000);
  check('send com endereço inválido: invalid', errCode(res) === 'invalid', describe(res));
  const big = path.join(SCRATCH, 'grande.bin');
  fs.writeFileSync(big, '');
  fs.truncateSync(big, 26 * 1024 * 1024);
  res = await call('send', { account: W, message: outgoing({ subject: `${TAG} grande`, attachments: [{ path: big, filename: 'grande.bin' }] }) }, 60000);
  check('send acima de 25 MB: too-large', errCode(res) === 'too-large', describe(res));

  // 13. Mover, arquivar, Spam, Lixeira, apagar de vez (mensagens do teste, na caixa do bruno)
  console.log('== mover e apagar');
  const m1 = await findUid(W, 'INBOX', dupSubject, 5000);
  mark = events.length;
  res = m1 ? await call('move', { account: W, folder: 'INBOX', uids: [m1.uid], to: 'archive' }) : { ok: false, error: { code: 'sem-mensagem' } };
  check('move para archive (\\Archive)', value(res) && value(res).to === PB.archive, `${describe(res)} ${JSON.stringify(value(res))}`);
  warn('evento changed da Entrada', !!(await waitEvent((e) => e.account === W && e.name === 'changed' && e.data && e.data.folder === 'INBOX', 5000, mark)));
  const inArchive = await findUid(W, PB.archive, dupSubject, 5000);
  check('mensagem no Arquivo', !!inArchive);
  res = inArchive ? await call('move', { account: W, folder: PB.archive, uids: [inArchive.uid], to: 'junk' }) : res;
  check('move para junk', value(res) && value(res).to === PB.junk, describe(res));
  const inJunk = await findUid(W, PB.junk, dupSubject, 5000);
  res = inJunk ? await call('move', { account: W, folder: PB.junk, uids: [inJunk.uid], to: 'inbox' }) : res;
  check('move de volta para inbox (Não é spam)', value(res) && value(res).to === 'INBOX', describe(res));
  const back = await findUid(W, 'INBOX', dupSubject, 5000);
  res = back ? await call('move', { account: W, folder: 'INBOX', uids: [back.uid], to: 'trash' }) : res;
  check('move para trash (apagar)', value(res) && value(res).to === PB.trash, describe(res));
  const inTrash = await findUid(W, PB.trash, dupSubject, 5000);
  check('mensagem na Lixeira', !!inTrash);
  if (inTrash) {
    res = await call('move', { account: W, folder: PB.trash, uids: [inTrash.uid], to: 'trash' });
    check('trash estando na Lixeira: invalid', errCode(res) === 'invalid', describe(res));
    res = await call('deleteForever', { account: W, folder: PB.trash, uids: [inTrash.uid] });
    check('deleteForever', value(res) === true, describe(res));
    check('apagada de vez', (await listAll(W, PB.trash)).every((m) => m.uid !== inTrash.uid));
  }
  const m2 = await findUid(W, 'INBOX', lateSubject, 5000);
  res = m2 ? await call('move', { account: W, folder: 'INBOX', uids: [m2.uid], to: 'Clientes/2026' }) : { ok: false, error: { code: 'sem-mensagem' } };
  check('move para pasta comum (caminho)', value(res) && value(res).to === 'Clientes/2026', describe(res));
  if (m2) {
    res = await call('open', { account: W, folder: 'INBOX', uid: m2.uid, markSeen: false });
    check('abrir mensagem que saiu da pasta: not-found', errCode(res) === 'not-found', describe(res));
  }

  // 14. Queda de rede: reconecta e avisa o que chegou enquanto estava fora (catchUp)
  console.log('== queda e reconexão');
  const catchSubject = `${TAG} chegou com o vigia caído`;
  mark = events.length;
  res = await call('debugDrop', { account: W });
  check('debugDrop', value(res) === true, describe(res));
  await sendDirect(pins.smtp, { from: BRUNO, to: BRUNO, subject: catchSubject, text: 'Chegou com o vigia desconectado.' }).catch((e) => warn('envio direto (nodemailer)', false, e.message));
  const offline = await waitEvent(stateEvent(W, ['offline', 'connecting', 'error']), 10000, mark);
  check('queda vista (offline/connecting)', !!offline, offline && offline.data.state);
  const reonline = await waitEvent(stateEvent(W, ['online']), 30000, events.indexOf(offline) + 1);
  check('volta a online sozinho', !!reonline, statesSince(W, mark));
  const caught = await waitEvent((e) => e.account === W && e.name === 'new' && (e.data.messages || []).some((m) => m.subject === catchSubject), 20000, mark);
  check('mensagem que chegou na queda vira new', !!caught);
  warn('new da queda com catchUp: true (depende de a entrega ganhar a reconexão de 2 s)', !!caught && caught.data.catchUp === true, caught && caught.data.catchUp);
  mark = events.length;
  res = await call('reconnect', { account: W });
  check('reconnect', value(res) === true, describe(res));
  check('reconnect emite connecting antes de responder', events.slice(mark).some(stateEvent(W, ['connecting'])) && events.slice(mark).find(stateEvent(W, ['connecting'])).at <= res.at);
  check('online depois do reconnect', !!(await waitEvent(stateEvent(W, ['online']), 30000, mark)));

  // 15. Senha errada na conta ligada: estado auth, não tenta de novo (nem no reconnect)
  console.log('== senha errada');
  const B = 'conta-senha-errada';
  await call('configure', { account: B, config: config({ user: BRUNO, pins }), secret: { password: 'senha-errada' } });
  mark = events.length;
  await call('start', { account: B });
  const auth = await waitEvent(stateEvent(B, ['auth']), 20000, mark);
  check('estado auth', !!auth && (!auth.data.error || auth.data.error.code === 'auth'), auth && auth.data);
  if (auth) {
    const idx = events.indexOf(auth);
    await delay(6000);
    check('não tenta de novo depois de auth', !events.slice(idx + 1).some((e) => e.account === B && e.name === 'state' && e.data.state === 'connecting'));
    mark = events.length;
    res = await call('reconnect', { account: B });
    await delay(3000);
    check('reconnect não religa a conta parada por senha (continua auth)', value(res) === true && !events.slice(mark).some((e) => e.account === B && e.name === 'state'), statesSince(B, mark));
  }
  check('forget', value(await call('forget', { account: B })) === true);
  res = await call('folders', { account: B });
  check('conta esquecida não responde (offline/invalid/not-found)', !res.ok, describe(res));

  // 16. Certificado trocado na conta ligada: para em 'tls' (tenta de novo sozinho em 30 min) e o reconnect tenta já
  console.log('== certificado trocado');
  const C = 'conta-certificado';
  await call('configure', { account: C, config: config({ pins: badPins }), secret: { password } });
  mark = events.length;
  await call('start', { account: C });
  const tlsState = await waitEvent(stateEvent(C, ['tls']), 20000, mark);
  check('estado tls (tls-pin) com nova tentativa em 30 min', !!tlsState && tlsState.data.error && tlsState.data.error.code === 'tls-pin' && tlsState.data.retryIn === 30 * 60 * 1000, tlsState && { code: tlsState.data.error && tlsState.data.error.code, retryIn: tlsState.data.retryIn });
  if (tlsState) {
    mark = events.length;
    res = await call('reconnect', { account: C });
    const conn = events.slice(mark).find(stateEvent(C, ['connecting']));
    check('reconnect solta a parada por certificado (connecting antes da resposta)', value(res) === true && !!conn && conn.at <= res.at, statesSince(C, mark));
    const again = await waitEvent(stateEvent(C, ['tls']), 20000, mark);
    check('certificado ainda diferente: para de novo em tls', !!again && again.data.error && again.data.error.code === 'tls-pin', statesSince(C, mark));
  }
  await call('forget', { account: C });

  // 17. Sonda do vigia de travamento do main
  res = await call('ping', {});
  check('ping', value(res) === true, describe(res));

  // 18. Exceção não tratada nascida na conexão de uma conta: o worker contém e só aquela conexão reinicia
  console.log('== erro interno contido');
  const thrown = [];
  let uncontained = 0;
  const guard = (err) => {
    // O mesmo que src/mail/worker.js faz no uncaughtException
    thrown.push(err && err.code);
    let ok = false;
    try {
      ok = typeof engine.contain === 'function' && engine.contain(err) === true;
    } catch {
      ok = false;
    }
    if (!ok) uncontained++;
  };
  process.prependListener('uncaughtException', guard);
  mark = events.length;
  res = await call('debugThrow', { account: A });
  check('debugThrow', value(res) === true, describe(res));
  const hurt = await waitEvent((e) => e.account === A && e.name === 'state' && ['error', 'offline'].includes(e.data.state) && Number.isFinite(e.data.retryIn), 15000, mark);
  check('exceção no socket da conta: contida (o processo segue; estado com retryIn)', !!hurt && thrown.includes('PALETTE_TEST_THROW') && uncontained === 0, { estados: statesSince(A, mark), lançadas: thrown, semDono: uncontained });
  check('log "erro interno contido" (só códigos)', events.slice(mark).some((e) => e.account === A && e.name === 'log' && /^erro interno contido \(PALETTE_TEST_THROW\)/.test(e.data.message)));
  check('a conta volta a online pelo recuo normal', !!(await waitEvent(stateEvent(A, ['online']), 30000, mark)), statesSince(A, mark));
  check('a outra conta não foi afetada', !events.slice(mark).some((e) => e.account === W && e.name === 'state'), statesSince(W, mark));
  process.removeListener('uncaughtException', guard);

  // 19. Privacidade dos logs: nada de senha, assunto, corpo ou endereço de terceiros
  const logs = events.filter((e) => e.name === 'log').map((e) => String(e.data && e.data.message));
  const secrets = [USERS[ANA], USERS[BRUNO], 'senha-errada', TAG, subject, catchSubject, BCC_OUT, M1, M2, fixture('latin1').text, 'Relatório', 'remetente0', 'carla@exemplo', 'jose@exemplo', 'golpe.exemplo'];
  const leaks = [...logs, ...printed].filter((line) => secrets.some((s) => line.includes(s)));
  check('logs sem senha nem conteúdo', leaks.length === 0, leaks.slice(0, 3));
  console.log(`motor: ${logs.length} linhas de log, ${printed.length} linhas impressas pelo motor`);

  // 20. Limpeza: apaga da caixa do bruno só o que o teste criou (assuntos com a marca desta rodada + a cópia da fixture)
  console.log('== limpeza');
  const fW2 = value(await call('folders', { account: W })) || fW;
  let removed = 0;
  for (const f of fW2.filter((x) => !x.noselect)) {
    const r = await call('search', { account: W, folder: f.path, query: TAG, limit: 100 });
    const uids = r.ok ? r.value.messages.filter((m) => String(m.subject || '').includes(TAG)).map((m) => m.uid) : [];
    for (const c of created.filter((x) => x.folder === f.path)) if (!uids.includes(c.uid)) uids.push(c.uid);
    if (uids.length && value(await call('deleteForever', { account: W, folder: f.path, uids })) === true) removed += uids.length;
  }
  let left = 0;
  for (const f of fW2.filter((x) => !x.noselect)) {
    const r = await call('search', { account: W, folder: f.path, query: TAG, limit: 100 });
    left += r.ok ? r.value.messages.filter((m) => String(m.subject || '').includes(TAG)).length : 0;
  }
  check('limpeza: nada desta rodada ficou na caixa do bruno', left === 0, { apagadas: removed, restantes: left });

  // 21. Desligar
  check('stop', value(await call('stop', { account: A })) === true);
  await call('stop', { account: W });
  const t0 = Date.now();
  res = await call('shutdown', {}, 5000);
  check('shutdown em até 3 s', value(res) === true && Date.now() - t0 <= 3000, `${Date.now() - t0} ms`);
}

const watchdog = setTimeout(() => {
  console.log('FAIL tempo total estourado (9 min)');
  process.exit(3);
}, 9 * 60 * 1000);
main()
  .catch((e) => check('exceção no teste', false, e.stack))
  .finally(() => {
    clearTimeout(watchdog);
    reset('fim');
    fs.rmSync(SCRATCH, { recursive: true, force: true });
    console.log(`\n${failures.length ? 'FALHOU' : 'OK'}: ${failures.length} falha(s), ${warnings.length} aviso(s)${failures.length ? `: ${failures.join('; ')}` : ''}`);
    process.exit(failures.length ? 1 : 0);
  });
