'use strict';
// Casos de borda do motor de e-mail (src/mail/engine.js) contra servidores IMAP e SMTP FALSOS locais: 127.0.0.1,
// portas aleatórias, certificado autoassinado gerado na hora pelo openssl e fixado na conta. Não usa o contêiner nem
// conta real; credenciais e mensagens são inventadas.
//   ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron scripts/mail-test/engine-edge-test.js
//   MAIL_EDGE_ONLY=2,5   roda só os casos com esses números
//   MAIL_ENGINE=<engine.js>   outro motor (ex.: uma cópia antiga, para ver as conferências falharem; NODE_PATH=node_modules);
//                             o caso 0 usa o errors.js da mesma pasta
// Conferências (regressões da revisão da 1.5.0):
//   1. Mensagem "envenenada": o servidor recusa o FETCH de um UID (tagged NO, como o "Some messages could not be
//      FETCHed" do Gmail) → a seguinte ainda vira 'new', a marca passa dela e a reconexão chega a 'online'. A queda da
//      conexão no meio do FETCH continua sem perder a mensagem (vem na reconexão, catchUp).
//   2. Cópia em Enviados numa conexão própria: com o APPEND demorando, marcar como lida responde na hora. Prazo do
//      main já vencido = recusa sem tocar no servidor; prazo que não é número = pedido inválido.
//   3. Servidor com limite de conexões: (a) a conexão própria da cópia é recusada → a cópia vai pela fila da tela;
//      atrás dela, o que não cabe no prazo do main (marcar: 30 s) é recusado ANTES de o main desistir e nunca chega
//      ao servidor depois, e o que cabe (lista: 60 s) espera e responde ok; (b) é a tela que fica sem vaga → a cópia
//      cede a dela e grava depois.
//   4. Conexão caiu no APPEND: confere pelo Message-ID numa conexão nova antes de gravar de novo (nunca duplica).
//   5. \Answered entra na fila antes de um "arquivar" pedido logo depois do envio.
//   6. LOGIN da tela recusado uma vez com [UNAVAILABLE] "Temporary authentication failure" (Dovecot com o backend de
//      senhas fora) num servidor SEM limite: não é limite de conexões — a cópia em Enviados não é cortada (um APPEND
//      só) e as próximas cópias continuam na conexão própria.
//   7. LOGIN da conexão própria da cópia recusado uma vez com a mesma recusa passageira: a cópia não se perde — vai pela
//      conexão de trabalho, só ela (sem 30 min de cópias pela fila da tela); a seguinte volta à conexão própria.
//   8. A conta troca de servidor e usuário enquanto o LOGIN da cópia está pendurado: a cópia nunca vai para a caixa nova.
//   9. Dois envios seguidos e a troca de servidor durante a 1ª cópia: a 2ª, que esperava a vez, também não vai para a
//      caixa nova, e as duas avisam 'offline' (nunca "sem pasta Enviados").
//  10. A conta troca de servidor e usuário enquanto o SMTP do envio não respondeu: a cópia do que a conta antiga
//      enviou não vai para a caixa nova (avisa 'offline').
//  11/12. Dois envios e a configuração muda no MESMO servidor (só a senha; só o SMTP) durante a 1ª cópia: as duas vão
//      para Enviados da mesma caixa, sem aviso.
// As operações da tela vão como o main manda (screen(): prazo = agora + o que o main espera − 2 s; o main desiste no
// tempo dele). Imprime PASS/FAIL por conferência; código de saída ≠ 0 se alguma falhar. Leva cerca de 2 min.
const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tls = require('node:tls');

const ROOT = path.join(__dirname, '..', '..');
const SCRATCH = fs.mkdtempSync(path.join(os.tmpdir(), 'palette-engine-edge-'));
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const T0 = Date.now();
const secs = (ms) => `${(ms / 1000).toFixed(1)} s`;

// ---------- saída ----------
const failures = [];
function check(name, ok, detail) {
  const text = detail === undefined ? '' : ` — ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`.slice(0, 400);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${text}`);
  if (!ok) failures.push(name);
  return !!ok;
}

// ---------- certificado (autoassinado, só para esta rodada) ----------
function makeCert() {
  execFileSync(
    'openssl',
    ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'key.pem', '-out', 'cert.pem', '-days', '2', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1'],
    { cwd: SCRATCH, stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000 },
  );
  const cert = fs.readFileSync(path.join(SCRATCH, 'cert.pem'), 'utf8');
  return { key: fs.readFileSync(path.join(SCRATCH, 'key.pem')), cert, pin: { fingerprint256: new crypto.X509Certificate(cert).fingerprint256, pem: cert } };
}

// ---------- servidor IMAP falso ----------
// Pastas INBOX, Sent (\Sent) e Archive (\Archive). Entende o que o imapflow manda nestes casos: CAPABILITY, LOGIN,
// LIST/LSUB, STATUS, SELECT/EXAMINE, IDLE/DONE, NOOP, SEARCH/UID SEARCH (UNSEEN, UID a:b, HEADER Message-ID),
// FETCH/UID FETCH (UID FLAGS ENVELOPE), UID STORE, UID MOVE, APPEND (literal síncrono) e LOGOUT.
// Opções: poisonUid (FETCH desse UID → NO), dropFetchOnce (1º FETCH com esse UID derruba a conexão), maxConnections
// (LOGIN além disso → limitReply, por padrão o do Gmail: NO [UNAVAILABLE] Too many simultaneous connections),
// loginReplies[n] = resposta (NO …) para o n-ésimo LOGIN (contando todos, a partir de 1), uma vez só,
// appendPlan[i] = { delay, mode } para o i-ésimo APPEND: 'ok' (grava e responde OK depois de delay), 'commit-drop'
// (grava e derruba sem OK), 'drop' (derruba sem gravar).
const CAPS = 'IMAP4rev1 IDLE MOVE UIDPLUS';

function quote(s) {
  return `"${String(s).replace(/["\\]/g, (c) => `\\${c}`)}"`;
}
function unquote(s) {
  const t = String(s || '').trim();
  return t.startsWith('"') ? t.slice(1, -1).replace(/\\(.)/g, '$1') : t;
}
/** Item de conjunto IMAP ("1:4,6,9:*") contém n? max = valor do "*". */
function inSet(n, set, max) {
  return String(set)
    .split(',')
    .some((part) => {
      const [a, b] = part.split(':').map((x) => (x === '*' ? max : Number(x)));
      if (b === undefined) return n === a;
      return n >= Math.min(a, b) && n <= Math.max(a, b);
    });
}

const GMAIL_LIMIT = 'NO [UNAVAILABLE] Too many simultaneous connections. (Failure)';
const DOVECOT_LIMIT = 'NO [UNAVAILABLE] Maximum number of connections from user+IP exceeded (mail_max_userip_connections=2)';
const DOVECOT_TEMPFAIL = 'NO [UNAVAILABLE] Temporary authentication failure. [mail.palette.test:2026-12-05 10:00:00]';

function createImapServer({ key, cert, poisonUid = null, dropFetchOnce = null, maxConnections = 0, limitReply = GMAIL_LIMIT, loginReplies = {}, appendPlan = [], loginDelays = {} } = {}) {
  const folders = new Map();
  for (const [name, special] of [['INBOX', null], ['Sent', '\\Sent'], ['Archive', '\\Archive']]) folders.set(name, { name, special, uidNext: 1, msgs: [] });
  const srv = { folders, log: [], conns: new Set(), appends: 0, appendsDone: 0, fetchRefused: 0, refusedLogins: 0, server: null, port: 0 };
  let nextConn = 0;
  let logins = 0;
  let dropArmed = dropFetchOnce;
  const authed = () => [...srv.conns].filter((c) => c.authed && !c.closed).length;
  const envelope = (m) =>
    `(${quote('Mon, 1 Dec 2026 10:00:00 +0000')} ${quote(m.subject)} ((${quote('Fulano')} NIL "fulano" "exemplo.com")) NIL NIL ((${quote('Ana')} NIL "ana" "palette.test")) NIL NIL NIL ${quote(m.messageId)})`;
  const flagList = (m) => `(${[...m.flags].join(' ')})`;

  srv.add = (folderName, { subject, messageId = `<${crypto.randomUUID()}@exemplo.com>`, seen = false, raw = null }) => {
    const f = folders.get(folderName);
    const m = { uid: f.uidNext++, subject, messageId, flags: new Set(seen ? ['\\Seen'] : []), raw };
    f.msgs.push(m);
    for (const c of srv.conns) {
      if (!c.closed && c.selected === folderName) {
        c.exists = f.msgs.length;
        c.write(`* ${c.exists} EXISTS`);
      }
    }
    return m;
  };

  const server = tls.createServer({ key, cert }, (sock) => {
    const c = { id: ++nextConn, sock, authed: false, closed: false, selected: null, exists: 0, idleTag: null, literal: null };
    srv.conns.add(c);
    c.write = (l) => {
      if (!c.closed) sock.write(`${l}\r\n`);
    };
    sock.on('error', () => {});
    sock.on('close', () => {
      c.closed = true;
      if (c.pendingTimer) clearTimeout(c.pendingTimer); // APPEND que não respondeu: não grava (a conexão já era)
    });
    const log = (cmd, line) => srv.log.push({ at: Date.now(), conn: c.id, cmd, line });
    c.write(`* OK [CAPABILITY ${CAPS}] pronto`);
    let buf = Buffer.alloc(0);
    sock.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      for (;;) {
        if (c.literal) {
          // Literal do APPEND (+ o CRLF que fecha a linha do comando)
          if (buf.length < c.literal.size + 2) return;
          const raw = buf.subarray(0, c.literal.size);
          buf = buf.subarray(c.literal.size + 2);
          const { tag, folder } = c.literal;
          c.literal = null;
          appendReceived(c, tag, folder, Buffer.from(raw));
          continue;
        }
        const i = buf.indexOf('\n');
        if (i < 0) return;
        const line = buf.subarray(0, i).toString('latin1').replace(/\r$/, '');
        buf = buf.subarray(i + 1);
        handle(c, line, log);
      }
    });
  });

  function appendReceived(c, tag, folderName, raw) {
    const n = srv.appends++;
    const plan = appendPlan[n] || { delay: 0, mode: 'ok' };
    const text = raw.toString('latin1');
    const mid = (/^message-id:\s*(<[^>\r\n]+>)/im.exec(text) || [])[1] || '';
    const subject = (/^subject:\s*([^\r\n]*)/im.exec(text) || [])[1] || '';
    const commit = () => {
      srv.add(folderName, { subject, messageId: mid, seen: true, raw });
      srv.appendsDone++;
    };
    srv.log.push({ at: Date.now(), conn: c.id, cmd: 'APPEND-RECEBIDO', line: `${raw.length} bytes, plano ${plan.mode}` });
    if (plan.mode === 'drop') {
      c.sock.destroy();
      return;
    }
    if (plan.mode === 'commit-drop') {
      commit();
      c.sock.destroy();
      return;
    }
    c.pendingTimer = setTimeout(() => {
      c.pendingTimer = null;
      if (c.closed) return;
      commit();
      srv.log.push({ at: Date.now(), conn: c.id, cmd: 'APPEND-OK', line: '' });
      const f = folders.get(folderName);
      c.write(`${tag} OK [APPENDUID 7 ${f.uidNext - 1}] gravado`);
    }, plan.delay || 0);
  }

  function search(c, crit, byUid) {
    const f = folders.get(c.selected);
    const max = f.msgs.length ? f.msgs[f.msgs.length - 1].uid : 0;
    let list = f.msgs.slice();
    const uidRange = /\bUID\s+([\d:*,]+)/i.exec(crit);
    if (uidRange) list = list.filter((m) => inSet(m.uid, uidRange[1], max));
    if (/\bUNSEEN\b/i.test(crit)) list = list.filter((m) => !m.flags.has('\\Seen'));
    const header = /\bHEADER\s+"?message-id"?\s+("(?:[^"\\]|\\.)*"|\S+)/i.exec(crit);
    if (header) list = list.filter((m) => m.messageId === unquote(header[1]));
    return list.map((m) => (byUid ? m.uid : f.msgs.indexOf(m) + 1));
  }

  function handle(c, line, log) {
    if (c.idleTag && /^DONE$/i.test(line)) {
      c.write(`${c.idleTag} OK idle feito`);
      c.idleTag = null;
      return;
    }
    const m = /^(\S+)\s+(UID\s+)?(\S+)\s*(.*)$/i.exec(line);
    if (!m) return;
    const tag = m[1];
    const byUid = !!m[2];
    const cmd = `${byUid ? 'UID ' : ''}${m[3].toUpperCase()}`;
    const rest = m[4] || '';
    log(cmd, cmd === 'LOGIN' ? 'LOGIN ***' : line.slice(tag.length + 1, 200));
    const f = c.selected ? folders.get(c.selected) : null;
    switch (cmd) {
      case 'CAPABILITY':
        c.write(`* CAPABILITY ${CAPS}`);
        c.write(`${tag} OK`);
        return;
      case 'LOGIN':
        logins++;
        if (loginDelays[logins]) {
          // Responde só depois de um tempo (o que loginReplies disser, ou OK)
          const n = logins;
          srv.log.push({ at: Date.now(), conn: c.id, cmd: 'LOGIN-ATRASADO', line: String(n) });
          setTimeout(() => {
            if (c.closed) return;
            if (loginReplies[n]) {
              srv.refusedLogins++;
              c.write(`${tag} ${loginReplies[n]}`);
              return;
            }
            c.authed = true;
            c.write(`${tag} OK [CAPABILITY ${CAPS}] logado`);
          }, loginDelays[n]);
          return;
        }
        if (loginReplies[logins]) {
          srv.refusedLogins++;
          c.write(`${tag} ${loginReplies[logins]}`);
          return;
        }
        if (maxConnections && authed() >= maxConnections) {
          srv.refusedLogins++;
          c.write(`${tag} ${limitReply}`);
          return;
        }
        c.authed = true;
        c.write(`${tag} OK [CAPABILITY ${CAPS}] logado`);
        return;
      case 'LIST':
      case 'LSUB':
        if (/""\s+""\s*$/.test(rest)) {
          // LIST "" "": só o delimitador e a raiz (o imapflow sem NAMESPACE deduz o prefixo daqui)
          c.write(`* ${cmd} (\\Noselect) "/" ""`);
          c.write(`${tag} OK`);
          return;
        }
        for (const x of folders.values()) c.write(`* ${cmd} (\\HasNoChildren${x.special ? ` ${x.special}` : ''}) "/" ${x.name}`);
        c.write(`${tag} OK`);
        return;
      case 'STATUS': {
        const name = unquote((/^("(?:[^"\\]|\\.)*"|\S+)/.exec(rest) || [])[1]);
        const x = folders.get(name);
        if (!x) {
          c.write(`${tag} NO [NONEXISTENT] não existe`);
          return;
        }
        const unseen = x.msgs.filter((y) => !y.flags.has('\\Seen')).length;
        c.write(`* STATUS ${x.name} (MESSAGES ${x.msgs.length} UNSEEN ${unseen} UIDNEXT ${x.uidNext} UIDVALIDITY 7)`);
        c.write(`${tag} OK`);
        return;
      }
      case 'SELECT':
      case 'EXAMINE': {
        const name = unquote(rest);
        const x = folders.get(name);
        if (!x) {
          c.write(`${tag} NO [NONEXISTENT] não existe`);
          return;
        }
        c.selected = name;
        c.exists = x.msgs.length;
        c.write('* FLAGS (\\Seen \\Answered \\Flagged \\Deleted \\Draft)');
        c.write('* OK [PERMANENTFLAGS (\\Seen \\Answered \\Flagged \\Deleted \\Draft \\*)] ok');
        c.write(`* ${x.msgs.length} EXISTS`);
        c.write('* 0 RECENT');
        c.write('* OK [UIDVALIDITY 7] uv');
        c.write(`* OK [UIDNEXT ${x.uidNext}] next`);
        c.write(`${tag} OK [${cmd === 'SELECT' ? 'READ-WRITE' : 'READ-ONLY'}] ok`);
        return;
      }
      case 'IDLE':
        c.idleTag = tag;
        c.write('+ idling');
        return;
      case 'SEARCH':
      case 'UID SEARCH':
        if (!f) {
          c.write(`${tag} BAD sem pasta`);
          return;
        }
        c.write(`* SEARCH${search(c, rest, byUid).map((n) => ` ${n}`).join('')}`);
        c.write(`${tag} OK`);
        return;
      case 'FETCH':
      case 'UID FETCH': {
        if (!f) {
          c.write(`${tag} BAD sem pasta`);
          return;
        }
        const set = rest.split(' ')[0];
        const max = byUid ? (f.msgs.length ? f.msgs[f.msgs.length - 1].uid : 0) : f.msgs.length;
        const rows = f.msgs.filter((x, i) => inSet(byUid ? x.uid : i + 1, set, max));
        const wantsEnvelope = /ENVELOPE/i.test(rest);
        if (dropArmed && wantsEnvelope && rows.some((x) => x.uid === dropArmed)) {
          dropArmed = null;
          srv.log.push({ at: Date.now(), conn: c.id, cmd: 'FETCH-DERRUBADO', line: '' });
          c.sock.destroy();
          return;
        }
        let poisoned = false;
        for (const x of rows) {
          if (poisonUid && x.uid === poisonUid && wantsEnvelope) {
            poisoned = true;
            continue;
          }
          const parts = [`UID ${x.uid}`];
          if (/FLAGS/i.test(rest)) parts.push(`FLAGS ${flagList(x)}`);
          if (wantsEnvelope) parts.push(`ENVELOPE ${envelope(x)}`);
          c.write(`* ${f.msgs.indexOf(x) + 1} FETCH (${parts.join(' ')})`);
        }
        if (poisoned) {
          srv.fetchRefused++;
          c.write(`${tag} NO Some messages could not be FETCHed (Failure)`);
        } else c.write(`${tag} OK`);
        return;
      }
      case 'UID STORE': {
        const sm = /^(\S+)\s+([+-]?)FLAGS(\.SILENT)?\s+\(([^)]*)\)/i.exec(rest);
        if (!f || !sm) {
          c.write(`${tag} BAD`);
          return;
        }
        const max = f.msgs.length ? f.msgs[f.msgs.length - 1].uid : 0;
        const flags = sm[4].split(/\s+/).filter(Boolean);
        for (const x of f.msgs.filter((y) => inSet(y.uid, sm[1], max))) {
          if (sm[2] === '-') flags.forEach((fl) => x.flags.delete(fl));
          else if (sm[2] === '+') flags.forEach((fl) => x.flags.add(fl));
          else x.flags = new Set(flags);
          if (!sm[3]) c.write(`* ${f.msgs.indexOf(x) + 1} FETCH (UID ${x.uid} FLAGS ${flagList(x)})`);
        }
        c.write(`${tag} OK`);
        return;
      }
      case 'UID MOVE': {
        const mm = /^(\S+)\s+(.+)$/.exec(rest);
        const dest = mm && folders.get(unquote(mm[2]));
        if (!f || !dest) {
          c.write(`${tag} NO [TRYCREATE] não existe`);
          return;
        }
        const max = f.msgs.length ? f.msgs[f.msgs.length - 1].uid : 0;
        const moving = f.msgs.filter((y) => inSet(y.uid, mm[1], max));
        const seqs = moving.map((y) => f.msgs.indexOf(y) + 1);
        const newUids = moving.map((y) => {
          const copy = { ...y, uid: dest.uidNext++, flags: new Set(y.flags) };
          dest.msgs.push(copy);
          return copy.uid;
        });
        if (moving.length) c.write(`* OK [COPYUID 7 ${moving.map((y) => y.uid).join(',')} ${newUids.join(',')}] movidas`);
        f.msgs = f.msgs.filter((y) => !moving.includes(y));
        for (const s of seqs.sort((a, b) => b - a)) c.write(`* ${s} EXPUNGE`);
        c.exists = f.msgs.length;
        c.write(`${tag} OK movidas`);
        return;
      }
      case 'APPEND': {
        const am = /^("(?:[^"\\]|\\.)*"|\S+).*\{(\d+)\+?\}$/.exec(rest);
        const x = am && folders.get(unquote(am[1]));
        if (!x) {
          c.write(`${tag} NO [TRYCREATE] não existe`);
          return;
        }
        c.literal = { tag, folder: x.name, size: Number(am[2]) };
        c.write('+ pronto');
        return;
      }
      case 'LOGOUT':
        c.write('* BYE até logo');
        c.write(`${tag} OK`);
        c.sock.end();
        return;
      default:
        c.write(`${tag} OK`);
    }
  }

  srv.server = server;
  srv.listen = () => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve((srv.port = server.address().port))));
  srv.close = () => {
    for (const c of srv.conns) c.sock.destroy();
    server.close();
  };
  /** Conexões abertas e autenticadas agora. */
  srv.authedNow = authed;
  /** Linhas do log com o comando dado (ex.: 'UID STORE'). */
  srv.cmds = (cmd) => srv.log.filter((e) => e.cmd === cmd);
  return srv;
}

// ---------- servidor SMTP falso (aceita tudo, guarda só a contagem) ----------
function createSmtpServer({ key, cert, dataDelay = 0 }) {
  const srv = { accepted: 0, dataEnded: 0, server: null, port: 0 };
  srv.server = tls.createServer({ key, cert }, (sock) => {
    sock.on('error', () => {});
    const w = (l) => sock.write(`${l}\r\n`);
    let buf = '';
    let data = false;
    w('220 teste ESMTP');
    sock.on('data', (d) => {
      buf += d.toString('latin1');
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).replace(/\r$/, '');
        buf = buf.slice(i + 1);
        if (data) {
          if (line === '.') {
            data = false;
            srv.dataEnded++;
            setTimeout(() => {
              srv.accepted++;
              w('250 aceito');
            }, dataDelay);
          }
          continue;
        }
        const c = line.split(' ')[0].toUpperCase();
        if (c === 'EHLO') {
          w('250-teste');
          w('250 AUTH PLAIN LOGIN');
        } else if (c === 'AUTH') w('235 ok');
        else if (c === 'DATA') {
          data = true;
          w('354 manda');
        } else if (c === 'QUIT') {
          w('221 tchau');
          sock.end();
        } else w('250 ok');
      }
    });
  });
  srv.listen = () => new Promise((resolve) => srv.server.listen(0, '127.0.0.1', () => resolve((srv.port = srv.server.address().port))));
  srv.close = () => srv.server.close();
  return srv;
}

// ---------- motor ----------
const ENGINE_PATH = process.env.MAIL_ENGINE ? path.resolve(process.env.MAIL_ENGINE) : path.join(ROOT, 'src', 'mail', 'engine.js');
const { createEngine } = require(ENGINE_PATH);
const pending = new Map();
const events = [];
let seq = 0;
const engine = createEngine({
  send: (msg) => {
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'result' && pending.has(msg.id)) {
      const resolve = pending.get(msg.id);
      pending.delete(msg.id);
      resolve({ ...msg, at: Date.now() });
    } else if (msg.type === 'event') events.push({ ...msg, at: Date.now() });
  },
  env: {},
});
function call(method, params = {}, timeout = 120000) {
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
    engine.handle({ type: 'call', id, method, params });
  });
}
// Operação da tela como o main manda (service.js, mail:call): prazo do motor = agora + o que o main espera − 2 s, e o
// main desiste no tempo dele (aqui: { code: 'timeout' }). O teste vê o que a tela veria.
const MAIN_TIMEOUTS = { open: 60000, list: 60000, search: 60000, folders: 60000 };
function screen(method, params) {
  const wait = MAIN_TIMEOUTS[method] || 30000;
  return call(method, { ...params, deadline: Date.now() + wait - 2000 }, wait);
}
const describe = (res) => (res.ok ? 'ok' : `${res.error.code}: ${res.error.message}`);
async function waitFor(pred, ms, step = 100) {
  const until = Date.now() + ms;
  for (;;) {
    const v = pred();
    if (v) return v;
    if (Date.now() >= until) return null;
    await delay(step);
  }
}
const eventsOf = (account, name, from = 0) => events.slice(from).filter((e) => e.account === account && e.name === name);
const statesOf = (account, from = 0) => eventsOf(account, 'state', from).map((e) => e.data.state + (e.data.retryIn ? `(${e.data.retryIn})` : '')).join('>');
const logsOf = (account, from = 0) => eventsOf(account, 'log', from).map((e) => String(e.data.message));

function accountConfig(cert, imap, smtp, sentSaved = false) {
  return {
    email: 'ana@palette.test',
    displayName: 'Ana Teste',
    imap: { host: 'localhost', port: imap.port, security: 'tls', user: 'ana' },
    smtp: { host: 'localhost', port: smtp ? smtp.port : 1, security: 'tls', user: 'ana' },
    pins: { imap: cert.pin, smtp: cert.pin },
    sentSaved,
  };
}
async function startAccount(id, cfg) {
  const mark = events.length;
  const r1 = await call('configure', { account: id, config: cfg, secret: { password: 'senha-de-teste' } });
  const r2 = await call('start', { account: id });
  const online = await waitFor(() => eventsOf(id, 'state', mark).find((e) => e.data.state === 'online'), 15000);
  return r1.ok && r2.ok && !!online;
}
const message = (subject, extra = {}) => ({
  to: [{ name: 'Bruno', address: 'bruno@palette.test' }],
  cc: [],
  bcc: [],
  subject,
  text: 'Texto do teste.\n',
  inReplyTo: null,
  references: [],
  attachments: [],
  forward: null,
  replyTo: null,
  ...extra,
});

// ---------- 0. erros (sem servidor) ----------
function unitChecks() {
  console.log('== 0. erros (sem servidor)');
  const E = require(path.join(path.dirname(ENGINE_PATH), 'errors.js'));
  const login = (code, text) => Object.assign(new Error('Command failed'), { authenticationFailed: true, responseStatus: 'NO', serverResponseCode: code || undefined, responseText: text });
  const bye = Object.assign(new Error('Connection not available'), { code: 'NoConnection', reason: 'Maximum number of connections from user+IP exceeded (mail_max_userip_connections=10)' });
  check(
    'limite de conexões: NO [UNAVAILABLE], Gmail [ALERT] Too many…, BYE do Dovecot',
    E.isConnectionLimit(login('UNAVAILABLE', 'Too many connections')) && E.isConnectionLimit(login('ALERT', 'Too many simultaneous connections. (Failure)')) && E.isConnectionLimit(bye),
  );
  const limitTexts = [
    login('UNAVAILABLE', 'Maximum number of connections from user+IP exceeded (mail_max_userip_connections=10)'),
    login(null, 'Too many open connections'),
    login(null, 'Too many concurrent connections'),
    login(null, 'Connection limit exceeded'),
    login('LIMIT', 'Mailbox busy'),
    login('INUSE', 'In use'),
    Object.assign(new Error('Connection not available'), { code: 'NoConnection', reason: '[LIMIT] Too busy' }),
  ];
  check('limite de conexões: textos do Dovecot/Cyrus, "connection limit", códigos [LIMIT]/[INUSE]', limitTexts.every((e) => E.isConnectionLimit(e)), limitTexts.filter((e) => !E.isConnectionLimit(e)).map((e) => e.responseText || e.reason));
  check('não é limite: senha errada, porta fechada', !E.isConnectionLimit(login('AUTHENTICATIONFAILED', 'Authentication failed.')) && !E.isConnectionLimit(Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })));
  // [UNAVAILABLE] sozinho é "subsistema fora" (RFC 5530), e "too many" sem "connections" é outra coisa
  const notLimit = [
    login('UNAVAILABLE', 'Temporary authentication failure. [mail.palette.test:2026-12-05 10:00:00]'),
    login('UNAVAILABLE', 'Temporary System Error'),
    login('UNAVAILABLE', ''),
    login('AUTHENTICATIONFAILED', 'Too many login failures'),
    login(null, 'Too many login failures'),
    login(null, 'Too many invalid IMAP commands'),
    Object.assign(new Error('Connection not available'), { code: 'NoConnection', reason: '[UNAVAILABLE] Server shutting down' }),
  ];
  check(
    'não é limite: [UNAVAILABLE] Temporary authentication failure / Temporary System Error, Too many login failures',
    notLimit.every((e) => !E.isConnectionLimit(e)),
    notLimit.filter((e) => E.isConnectionLimit(e)).map((e) => `${e.serverResponseCode || '-'} ${e.responseText || e.reason || ''}`),
  );
  // A classificação do login (D12) não muda: recusa passageira ou por limite = 'connect' (tenta de novo), nunca 'auth'
  const classes = [
    [login('UNAVAILABLE', 'Temporary authentication failure.'), 'connect'],
    [login('UNAVAILABLE', 'Temporary System Error'), 'connect'],
    [login('ALERT', 'Too many simultaneous connections. (Failure)'), 'connect'],
    [login(null, 'Too many login failures'), 'connect'],
    [login('LIMIT', 'x'), 'connect'],
    [login('INUSE', 'x'), 'connect'],
    [login('AUTHENTICATIONFAILED', 'Too many login failures'), 'auth'],
    [login('AUTHENTICATIONFAILED', 'Authentication failed.'), 'auth'],
  ];
  const wrong = classes.filter(([e, want]) => E.mapError(e, {}).code !== want).map(([e, want]) => `${e.serverResponseCode || '-'} ${e.responseText}: ${E.mapError(e, {}).code} ≠ ${want}`);
  check('classificação do login sem mudança (passageira = connect, credencial = auth)', !wrong.length, wrong);
  const cert = (code) => Object.assign(new Error('certificado'), { code });
  check(
    'certificado: sem pin → tls-untrusted, com pin → tls-pin (ctx.pinned; não há código próprio de fixação)',
    E.mapError(cert('DEPTH_ZERO_SELF_SIGNED_CERT'), { pinned: false }).code === 'tls-untrusted' &&
      E.mapError(cert('DEPTH_ZERO_SELF_SIGNED_CERT'), { pinned: true }).code === 'tls-pin' &&
      E.mapError(cert('ERR_PALETTE_PIN'), {}).code !== 'tls-pin',
  );
  const refused = Object.assign(new Error('Command failed'), { responseStatus: 'NO', responseText: 'Some messages could not be FETCHed (Failure)' });
  check('log de um NO do servidor: só o código, sem o texto', E.logCodes(refused) === 'NO', E.logCodes(refused));
}

// ---------- 1. mensagem envenenada ----------
async function poisonCase(cert) {
  console.log('== 1. FETCH recusado de uma mensagem (envenenada)');
  const imap = createImapServer({ ...cert, poisonUid: 5, dropFetchOnce: 8 });
  await imap.listen();
  for (let i = 1; i <= 4; i++) imap.add('INBOX', { subject: `Antiga ${i}`, seen: true });
  const A = 'borda-envenenada';
  check('vigia online', await startAccount(A, accountConfig(cert, imap, null)), statesOf(A));
  let mark = events.length;
  imap.add('INBOX', { subject: 'Envenenada' }); // UID 5: o FETCH dela sempre volta NO
  await waitFor(() => imap.fetchRefused >= 2, 6000); // a busca em lote e a busca dela sozinha
  imap.add('INBOX', { subject: 'Depois da envenenada' }); // UID 6
  const fresh = await waitFor(() => eventsOf(A, 'new', mark).find((e) => e.data.messages.some((m) => m.uid === 6)), 8000);
  check('mensagem seguinte vira new', !!fresh, eventsOf(A, 'new', mark).map((e) => e.data.messages.map((m) => m.uid)));
  check('a envenenada nunca vira new (pulada)', !eventsOf(A, 'new', mark).some((e) => e.data.messages.some((m) => m.uid === 5)));
  const skipLog = logsOf(A, mark).find((l) => /recusado\(s\) pelo servidor e pulado\(s\)/.test(l));
  check('log da mensagem pulada só com códigos', !!skipLog && !/Envenenada|FETCHed|fulano/i.test(skipLog), skipLog);
  // Reconexão (sono, rede): a sincronização não tropeça de novo na envenenada
  const refusedBefore = imap.fetchRefused;
  mark = events.length;
  const r = await call('reconnect', { account: A });
  const online = await waitFor(() => eventsOf(A, 'state', mark).find((e) => e.data.state === 'online'), 10000);
  await delay(500);
  check('reconexão chega a online (sem error)', r.ok && !!online && !/error|offline/.test(statesOf(A, mark)), statesOf(A, mark));
  check('a marca passou da envenenada (a reconexão não busca a 5 de novo)', imap.fetchRefused === refusedBefore, { antes: refusedBefore, depois: imap.fetchRefused });
  mark = events.length;
  imap.add('INBOX', { subject: 'Depois da reconexão' }); // UID 7
  check('depois da reconexão, a próxima vira new', !!(await waitFor(() => eventsOf(A, 'new', mark).find((e) => e.data.messages.some((m) => m.uid === 7)), 8000)));
  // Queda no meio do FETCH (passageira): a marca não anda e a mensagem vem na reconexão
  mark = events.length;
  imap.add('INBOX', { subject: 'Chegou na queda' }); // UID 8: o 1º FETCH dela derruba a conexão
  const caught = await waitFor(() => eventsOf(A, 'new', mark).find((e) => e.data.messages.some((m) => m.uid === 8)), 15000);
  check('queda no FETCH: a mensagem vem na reconexão (catchUp)', !!caught && caught.data.catchUp === true && imap.cmds('FETCH-DERRUBADO').length === 1, { new: caught && caught.data, estados: statesOf(A, mark) });
  check('e a conta volta a online', !!(await waitFor(() => eventsOf(A, 'state', mark).find((e) => e.data.state === 'online'), 10000)), statesOf(A, mark));
  await call('forget', { account: A });
  imap.close();
}

// ---------- 2. cópia em Enviados numa conexão própria ----------
async function ownConnectionCase(cert) {
  console.log('== 2. cópia em Enviados com APPEND lento (conexão própria)');
  const APPEND_MS = 12000;
  const imap = createImapServer({ ...cert, appendPlan: [{ delay: APPEND_MS, mode: 'ok' }] });
  const smtp = createSmtpServer(cert);
  await imap.listen();
  await smtp.listen();
  imap.add('INBOX', { subject: 'Para marcar' });
  const A = 'borda-enviados';
  check('vigia online', await startAccount(A, accountConfig(cert, imap, smtp)), statesOf(A));
  const mark = events.length;
  const t = Date.now();
  const big = ('Linha comprida de texto do teste de envio, sem links. '.repeat(16) + '\n').repeat(200); // ~180 KB
  const sent = await call('send', { account: A, message: message('Cópia lenta', { text: big }), deadline: Date.now() + 235000 });
  check('send responde antes da cópia', sent.ok && sent.value.savedToSent === null && Date.now() - t < 5000, `${describe(sent)} em ${secs(Date.now() - t)}`);
  check('APPEND começou', !!(await waitFor(() => imap.appends >= 1, 8000)));
  const t2 = Date.now();
  const flagged = await screen('setFlags', { account: A, folder: 'INBOX', uids: [1], add: ['\\Seen'], remove: [] });
  const took = Date.now() - t2;
  check('marcar como lida durante o APPEND responde na hora', flagged.ok && took < 3000 && imap.appendsDone === 0, `${describe(flagged)} em ${secs(took)}; APPEND ${imap.appendsDone ? 'já terminou' : 'ainda pendente'}`);
  const appendConn = imap.cmds('APPEND')[0];
  const storeConn = imap.cmds('UID STORE')[0];
  check('APPEND e STORE em conexões diferentes', !!appendConn && !!storeConn && appendConn.conn !== storeConn.conn, { append: appendConn && appendConn.conn, store: storeConn && storeConn.conn });
  const done = await waitFor(() => imap.appendsDone >= 1, APPEND_MS + 10000);
  const loggedOut = await waitFor(() => appendConn && imap.log.some((e) => e.conn === appendConn.conn && e.cmd === 'LOGOUT'), 5000);
  check('cópia gravada e a conexão dela sai (LOGOUT)', !!done && !!loggedOut && imap.folders.get('Sent').msgs.length === 1, { gravadas: imap.appendsDone, logout: !!loggedOut });
  check('nenhum sent-copy de falha', !eventsOf(A, 'sent-copy', mark).length, eventsOf(A, 'sent-copy', mark).map((e) => e.data));
  // Prazo do main: já vencido = recusa sem tocar no servidor; não numérico = pedido inválido (nunca "sem prazo")
  const stores = imap.cmds('UID STORE').length;
  const late = await call('setFlags', { account: A, folder: 'INBOX', uids: [1], add: ['\\Flagged'], remove: [], deadline: Date.now() - 1 });
  check('prazo do main já vencido: offline, sem STORE no servidor', !late.ok && late.error.code === 'offline' && imap.cmds('UID STORE').length === stores, { res: describe(late), stores: imap.cmds('UID STORE').length - stores });
  const bad = await call('setFlags', { account: A, folder: 'INBOX', uids: [1], add: ['\\Flagged'], remove: [], deadline: 'amanhã' });
  check('prazo que não é número: invalid', !bad.ok && bad.error.code === 'invalid' && imap.cmds('UID STORE').length === stores, describe(bad));
  await call('forget', { account: A });
  imap.close();
  smtp.close();
}

// ---------- 3. limite de conexões ----------
async function connectionLimitCase(cert) {
  console.log('== 3a. limite de 2 conexões (texto do Dovecot): a cópia vai pela fila da tela; o prazo do main vale');
  // O APPEND (31 s) passa do prazo de 28 s de uma operação da tela, mas cabe no dele (28 s + 1 s a cada 64 KB: ~450 KB
  // = 36 s). Atrás dele, na fila: marcar (o main espera 30 s) não cabe — o motor recusa antes de o main desistir e o
  // STORE nunca chega ao servidor, nem depois; a lista (o main espera 60 s) cabe, espera a cópia e responde ok.
  const APPEND_MS = 31000;
  const text = ('Linha comprida de texto do teste de envio, sem links. '.repeat(16) + '\n').repeat(500);
  let imap = createImapServer({ ...cert, maxConnections: 2, limitReply: DOVECOT_LIMIT, appendPlan: [{ delay: APPEND_MS, mode: 'ok' }] });
  let smtp = createSmtpServer(cert);
  await imap.listen();
  await smtp.listen();
  imap.add('INBOX', { subject: 'Para marcar' });
  let A = 'borda-limite';
  check('vigia online', await startAccount(A, accountConfig(cert, imap, smtp)), statesOf(A));
  let res = await screen('setFlags', { account: A, folder: 'INBOX', uids: [1], add: ['\\Flagged'], remove: [] }); // abre a conexão de trabalho
  check('conexão de trabalho aberta (2 de 2)', res.ok && imap.authedNow() === 2, { res: describe(res), abertas: imap.authedNow() });
  let mark = events.length;
  res = await call('send', { account: A, message: message('Cópia pela fila', { text }), deadline: Date.now() + 235000 });
  check('send', res.ok, describe(res));
  check('conexão própria recusada → APPEND pela conexão de trabalho', !!(await waitFor(() => imap.appends >= 1, 8000)) && imap.refusedLogins >= 1, { recusados: imap.refusedLogins, appends: imap.appends });
  const t = Date.now();
  const timed = (p) => p.then((r) => ({ r, took: Date.now() - t }));
  const [flag, listed] = await Promise.all([
    timed(screen('setFlags', { account: A, folder: 'INBOX', uids: [1], add: ['\\Seen'], remove: [] })),
    timed(screen('list', { account: A, folder: 'INBOX', limit: 10 })),
  ]);
  check(
    'marcar atrás da cópia (o main espera 30 s): o motor recusa antes de o main desistir',
    !flag.r.ok && flag.r.error.code === 'offline' && flag.took < 30000,
    `${describe(flag.r)} em ${secs(flag.took)}`,
  );
  check('lista atrás da cópia (o main espera 60 s): cabe no prazo, espera e responde ok', listed.r.ok && listed.took > 20000 && listed.took < 58000, `${describe(listed.r)} em ${secs(listed.took)}`);
  await waitFor(() => imap.appendsDone >= 1, 15000);
  await delay(1500);
  const lateStore = imap.cmds('UID STORE').filter((e) => /\\Seen/i.test(e.line));
  check(
    'o marcar recusado nunca chega ao servidor (nem depois da cópia)',
    !lateStore.length && !imap.folders.get('INBOX').msgs[0].flags.has('\\Seen'),
    { stores: lateStore.map((e) => secs(e.at - t)), flags: [...imap.folders.get('INBOX').msgs[0].flags] },
  );
  check('log da recusa na fila só com o rótulo', logsOf(A, mark).includes('marcar: prazo esgotado esperando na fila'), logsOf(A, mark).filter((l) => /prazo/.test(l)));
  res = await screen('setFlags', { account: A, folder: 'INBOX', uids: [1], add: ['\\Seen'], remove: [] });
  check('com a fila livre, marcar responde ok', res.ok && imap.folders.get('INBOX').msgs[0].flags.has('\\Seen'), describe(res));
  check('cópia gravada, sem sent-copy de falha', imap.folders.get('Sent').msgs.length === 1 && !eventsOf(A, 'sent-copy', mark).length, { enviados: imap.folders.get('Sent').msgs.length, eventos: eventsOf(A, 'sent-copy', mark).map((e) => e.data) });
  check(
    'log da recusa só com códigos',
    logsOf(A, mark).some((l) => /^Enviados: conexão própria recusada por limite de conexões \(/.test(l) && !/Too many|Maximum|mail_max|Failure/i.test(l)),
    logsOf(A, mark).filter((l) => /Enviados/.test(l)),
  );
  await call('forget', { account: A });
  imap.close();
  smtp.close();

  console.log('== 3b. limite de 2 conexões: a tela sem vaga, a cópia cede a dela');
  imap = createImapServer({ ...cert, maxConnections: 2, appendPlan: [{ delay: 20000, mode: 'ok' }, { delay: 0, mode: 'ok' }] });
  smtp = createSmtpServer(cert);
  await imap.listen();
  await smtp.listen();
  imap.add('INBOX', { subject: 'Para marcar' });
  A = 'borda-cede';
  check('vigia online', await startAccount(A, accountConfig(cert, imap, smtp)), statesOf(A));
  mark = events.length;
  res = await call('send', { account: A, message: message('Cópia que cede a vaga'), deadline: Date.now() + 235000 });
  check('send', res.ok, describe(res));
  check('APPEND na conexão própria (2 de 2)', !!(await waitFor(() => imap.appends >= 1, 8000)) && imap.authedNow() === 2, { appends: imap.appends, abertas: imap.authedNow() });
  const t3 = Date.now();
  res = await screen('setFlags', { account: A, folder: 'INBOX', uids: [1], add: ['\\Seen'], remove: [] });
  const took3 = Date.now() - t3;
  check('a tela recusada por limite ganha a vaga da cópia e responde logo', res.ok && took3 < 5000, `${describe(res)} em ${secs(took3)}`);
  const copied = await waitFor(() => imap.folders.get('Sent').msgs.length >= 1, 15000);
  await delay(1000);
  check('a cópia grava depois, uma vez só, sem sent-copy de falha', !!copied && imap.folders.get('Sent').msgs.length === 1 && !eventsOf(A, 'sent-copy', mark).length, { enviados: imap.folders.get('Sent').msgs.length, appends: imap.appends, eventos: eventsOf(A, 'sent-copy', mark).map((e) => e.data) });
  await call('forget', { account: A });
  imap.close();
  smtp.close();
}

// ---------- 4. queda no APPEND ----------
async function appendDropCase(cert) {
  for (const [mode, label, expectAppends] of [
    ['commit-drop', 'servidor gravou e a conexão caiu antes do OK', 1],
    ['drop', 'conexão caiu antes de o servidor gravar', 2],
  ]) {
    console.log(`== 4. ${label}`);
    const imap = createImapServer({ ...cert, appendPlan: [{ delay: 0, mode }, { delay: 0, mode: 'ok' }] });
    const smtp = createSmtpServer(cert);
    await imap.listen();
    await smtp.listen();
    const A = `borda-queda-${mode}`;
    check('vigia online', await startAccount(A, accountConfig(cert, imap, smtp)), statesOf(A));
    const mark = events.length;
    const messageId = `<${crypto.randomUUID()}@palette.test>`;
    const res = await call('send', { account: A, message: message(`Queda ${mode}`, { messageId }), deadline: Date.now() + 235000 });
    check('send', res.ok, describe(res));
    await waitFor(() => imap.appends >= expectAppends && imap.folders.get('Sent').msgs.length >= 1, 15000);
    await delay(1500);
    const copies = imap.folders.get('Sent').msgs.filter((m) => m.messageId === messageId).length;
    const searched = imap.cmds('UID SEARCH').some((e) => /HEADER/i.test(e.line) && e.at > (imap.cmds('APPEND-RECEBIDO')[0] || { at: Infinity }).at);
    check(`exatamente uma cópia em Enviados (APPENDs: ${expectAppends})`, copies === 1 && imap.appends === expectAppends, { copias: copies, appends: imap.appends });
    check('conferiu pelo Message-ID antes de gravar de novo', searched);
    check('nenhum sent-copy de falha', !eventsOf(A, 'sent-copy', mark).length, eventsOf(A, 'sent-copy', mark).map((e) => e.data));
    await call('forget', { account: A });
    imap.close();
    smtp.close();
  }
}

// ---------- 5. \Answered antes do arquivar ----------
async function answeredOrderCase(cert) {
  console.log('== 5. responder e arquivar o original logo em seguida');
  const imap = createImapServer({ ...cert, appendPlan: [{ delay: 5000, mode: 'ok' }] });
  const smtp = createSmtpServer(cert);
  await imap.listen();
  await smtp.listen();
  imap.add('INBOX', { subject: 'Outra', seen: true });
  const original = imap.add('INBOX', { subject: 'Original', seen: true });
  const A = 'borda-respondida';
  check('vigia online', await startAccount(A, accountConfig(cert, imap, smtp)), statesOf(A));
  const res = await call('send', {
    account: A,
    message: message('Re: Original', { inReplyTo: original.messageId, references: [original.messageId], replyTo: { folder: 'INBOX', uid: original.uid } }),
    deadline: Date.now() + 235000,
  });
  const moved = await screen('move', { account: A, folder: 'INBOX', uids: [original.uid], to: 'archive' });
  check('send e move', res.ok && moved.ok && moved.value.to === 'Archive', `${describe(res)} / ${describe(moved)}`);
  const store = imap.cmds('UID STORE').find((e) => /Answered/i.test(e.line));
  const move = imap.cmds('UID MOVE')[0];
  check('STORE +\\Answered chega ao servidor antes do MOVE', !!store && !!move && imap.log.indexOf(store) < imap.log.indexOf(move), { store: store && store.line, move: move && move.line });
  const archived = imap.folders.get('Archive').msgs.find((m) => m.messageId === original.messageId);
  check('o original arquivado está marcado como respondido', !!archived && archived.flags.has('\\Answered'), archived && [...archived.flags]);
  await waitFor(() => imap.appendsDone >= 1, 10000);
  await call('forget', { account: A });
  imap.close();
  smtp.close();
}

// ---------- 6. recusa passageira no LOGIN (não é limite) ----------
async function tempFailCase(cert) {
  console.log('== 6. LOGIN da tela recusado uma vez com [UNAVAILABLE] Temporary authentication failure (sem limite)');
  // Sem limite de conexões. LOGIN 1 = vigia, 2 = cópia em Enviados (conexão própria, APPEND de 8 s), 3 = tela, que
  // recebe a recusa passageira do Dovecot. Não é limite: a cópia não cede a vaga (não há vaga a ceder) — um APPEND só —
  // e a próxima cópia continua na conexão própria (sem 30 min de cópias pela fila da tela).
  const imap = createImapServer({ ...cert, loginReplies: { 3: DOVECOT_TEMPFAIL }, appendPlan: [{ delay: 8000, mode: 'ok' }, { delay: 0, mode: 'ok' }] });
  const smtp = createSmtpServer(cert);
  await imap.listen();
  await smtp.listen();
  imap.add('INBOX', { subject: 'Para marcar' });
  const A = 'borda-passageira';
  check('vigia online', await startAccount(A, accountConfig(cert, imap, smtp)), statesOf(A));
  const mark = events.length;
  let res = await call('send', { account: A, message: message('Cópia passageira 1'), deadline: Date.now() + 235000 });
  check('send 1', res.ok, describe(res));
  check('APPEND começou na conexão própria', !!(await waitFor(() => imap.appends >= 1, 8000)));
  res = await screen('setFlags', { account: A, folder: 'INBOX', uids: [1], add: ['\\Seen'], remove: [] });
  check(
    'a tela recebe o erro passageiro (offline) e a conta não para',
    !res.ok && res.error.code === 'offline' && imap.refusedLogins === 1 && !/error/.test(statesOf(A, mark)),
    { res: describe(res), recusados: imap.refusedLogins, estados: statesOf(A, mark) },
  );
  await waitFor(() => imap.appendsDone >= 1, 15000);
  await delay(500);
  check('a cópia não foi cortada: um APPEND só, uma cópia em Enviados', imap.appends === 1 && imap.folders.get('Sent').msgs.length === 1, { appends: imap.appends, enviados: imap.folders.get('Sent').msgs.length });
  check(
    'nada de ceder a vaga nem de modo compartilhado',
    !logsOf(A, mark).some((l) => /limite de conexões|cede a vaga|vai pela conexão de trabalho/.test(l)),
    logsOf(A, mark).filter((l) => /Enviados|trabalho/.test(l)),
  );
  res = await screen('setFlags', { account: A, folder: 'INBOX', uids: [1], add: ['\\Seen'], remove: [] });
  check('marcar de novo responde ok', res.ok, describe(res));
  const workConn = (imap.cmds('UID STORE').find((e) => /\\Seen/i.test(e.line)) || {}).conn;
  res = await call('send', { account: A, message: message('Cópia passageira 2'), deadline: Date.now() + 235000 });
  await waitFor(() => imap.appendsDone >= 2, 10000);
  const second = imap.cmds('APPEND')[1];
  check('a 2ª cópia continua numa conexão própria (não na de trabalho)', res.ok && !!second && !!workConn && second.conn !== workConn, { append: second && second.conn, trabalho: workConn });
  check('nenhum sent-copy de falha', !eventsOf(A, 'sent-copy', mark).length, eventsOf(A, 'sent-copy', mark).map((e) => e.data));
  await call('forget', { account: A });
  imap.close();
  smtp.close();
}

// ---------- 7. recusa passageira no LOGIN da conexão da cópia ----------
async function copyLoginTempFailCase(cert) {
  console.log('== 7. LOGIN da conexão da cópia recusado uma vez com [UNAVAILABLE] Temporary authentication failure (sem limite)');
  // LOGIN 1 = vigia, 2 = trabalho (aberta por um marcar), 3 = cópia em Enviados (conexão própria), que recebe a recusa
  // passageira. A cópia não se perde: vai pela conexão de trabalho, só ela (sem 30 min de cópias pela fila da tela).
  const imap = createImapServer({ ...cert, loginReplies: { 3: DOVECOT_TEMPFAIL } });
  const smtp = createSmtpServer(cert);
  await imap.listen();
  await smtp.listen();
  imap.add('INBOX', { subject: 'Para marcar' });
  const A = 'borda-copia-passageira';
  check('vigia online', await startAccount(A, accountConfig(cert, imap, smtp)), statesOf(A));
  const mark = events.length;
  let res = await screen('setFlags', { account: A, folder: 'INBOX', uids: [1], add: ['\\Seen'], remove: [] });
  check('marcar abre a conexão de trabalho', res.ok, describe(res));
  const workConn = (imap.cmds('UID STORE').find((e) => /\\Seen/i.test(e.line)) || {}).conn;
  res = await call('send', { account: A, message: message('Cópia passageira 3'), deadline: Date.now() + 235000 });
  check('send 1', res.ok, describe(res));
  await waitFor(() => imap.appendsDone >= 1, 15000);
  await delay(500);
  const first = imap.cmds('APPEND')[0];
  check(
    'a recusa passageira não perde a cópia: uma em Enviados, pela conexão de trabalho',
    imap.refusedLogins === 1 && imap.folders.get('Sent').msgs.length === 1 && !!first && first.conn === workConn,
    { recusados: imap.refusedLogins, enviados: imap.folders.get('Sent').msgs.length, append: first && first.conn, trabalho: workConn },
  );
  check('nenhum sent-copy de falha e a conta não para', !eventsOf(A, 'sent-copy', mark).length && !/error/.test(statesOf(A, mark)), { copias: eventsOf(A, 'sent-copy', mark).map((e) => e.data), estados: statesOf(A, mark) });
  check(
    'só esta cópia pela conexão de trabalho (sem modo de 30 min)',
    logsOf(A, mark).some((l) => /esta cópia vai pela conexão de trabalho/.test(l)) && !logsOf(A, mark).some((l) => /não aceita mais uma conexão|limite de conexões/.test(l)),
    logsOf(A, mark).filter((l) => /Enviados|trabalho/.test(l)),
  );
  res = await call('send', { account: A, message: message('Cópia passageira 4'), deadline: Date.now() + 235000 });
  await waitFor(() => imap.appendsDone >= 2, 10000);
  const second = imap.cmds('APPEND')[1];
  check('a 2ª cópia volta para uma conexão própria', res.ok && !!second && second.conn !== workConn && imap.folders.get('Sent').msgs.length === 2, { append: second && second.conn, trabalho: workConn });
  await call('forget', { account: A });
  imap.close();
  smtp.close();
}

// ---------- 8. conta trocada de servidor enquanto a cópia esperava ----------
async function copyAfterReconfigureCase(cert) {
  console.log('== 8. configuração nova (outro servidor e usuário) durante o LOGIN pendurado da conexão da cópia');
  // LOGIN 3 (conexão própria da cópia, servidor A) pendura 3 s e recebe a recusa passageira; no meio, a conta passa
  // para o servidor B com outro usuário. A cópia do e-mail enviado pela conta A nunca vai para a caixa B.
  const imapA = createImapServer({ ...cert, loginDelays: { 3: 3000 }, loginReplies: { 3: DOVECOT_TEMPFAIL } });
  const imapB = createImapServer(cert);
  const smtp = createSmtpServer(cert);
  await imapA.listen();
  await imapB.listen();
  await smtp.listen();
  imapA.add('INBOX', { subject: 'Para marcar' });
  const A = 'borda-troca-servidor';
  check('vigia online', await startAccount(A, accountConfig(cert, imapA, smtp)), statesOf(A));
  let res = await screen('setFlags', { account: A, folder: 'INBOX', uids: [1], add: ['\\Seen'], remove: [] });
  check('marcar abre a conexão de trabalho', res.ok, describe(res));
  const mark = events.length;
  res = await call('send', { account: A, message: message('Cópia trocada'), deadline: Date.now() + 235000 });
  check('send', res.ok, describe(res));
  check('LOGIN da cópia pendurado no servidor A', !!(await waitFor(() => imapA.cmds('LOGIN-ATRASADO').length >= 1, 5000)));
  await delay(500);
  const cfgB = accountConfig(cert, imapB, smtp);
  cfgB.imap.user = 'outra';
  cfgB.email = 'outra@palette.test';
  res = await call('configure', { account: A, config: cfgB, secret: { password: 'senha-de-teste' } });
  check('configure para o servidor B', res.ok, describe(res));
  await delay(8000);
  check(
    'a cópia não vai para a caixa B (nem fica pela metade em A)',
    imapB.appends === 0 && imapB.folders.get('Sent').msgs.length === 0,
    { Bappends: imapB.appends, Aappends: imapA.appends, logs: logsOf(A, mark).filter((l) => /Enviados|trabalho/.test(l)) },
  );
  await call('forget', { account: A });
  imapA.close();
  imapB.close();
  smtp.close();
}

// ---------- 9. segunda cópia na fila quando a conta troca de servidor ----------
async function queuedCopyAfterReconfigureCase(cert) {
  console.log('== 9. dois envios seguidos; a conta troca de servidor durante a 1ª cópia (a 2ª esperava a vez)');
  // LOGIN 3 (conexão própria da 1ª cópia, servidor A) pendura 3 s e entra. A 2ª cópia espera na fila da conta. No meio,
  // a conta passa para o servidor B com outro usuário: nenhuma das duas cópias do que a conta A enviou vai para B.
  const imapA = createImapServer({ ...cert, loginDelays: { 3: 3000 } });
  const imapB = createImapServer(cert);
  const smtp = createSmtpServer(cert);
  await imapA.listen();
  await imapB.listen();
  await smtp.listen();
  imapA.add('INBOX', { subject: 'Para marcar' });
  const A = 'borda-troca-fila';
  check('vigia online', await startAccount(A, accountConfig(cert, imapA, smtp)), statesOf(A));
  let res = await screen('setFlags', { account: A, folder: 'INBOX', uids: [1], add: ['\\Seen'], remove: [] });
  check('marcar abre a conexão de trabalho', res.ok, describe(res));
  const mark = events.length;
  const r1 = await call('send', { account: A, message: message('Cópia trocada 1'), deadline: Date.now() + 235000 });
  const r2 = await call('send', { account: A, message: message('Cópia trocada 2'), deadline: Date.now() + 235000 });
  check('dois envios', r1.ok && r2.ok, [describe(r1), describe(r2)]);
  check('LOGIN da 1ª cópia pendurado no servidor A', !!(await waitFor(() => imapA.cmds('LOGIN-ATRASADO').length >= 1, 5000)));
  await delay(500);
  const cfgB = accountConfig(cert, imapB, smtp);
  cfgB.imap.user = 'outra';
  cfgB.email = 'outra@palette.test';
  res = await call('configure', { account: A, config: cfgB, secret: { password: 'senha-de-teste' } });
  check('configure para o servidor B', res.ok, describe(res));
  await waitFor(() => eventsOf(A, 'sent-copy', mark).length >= 2, 10000);
  await delay(1500);
  check(
    'nenhuma das duas cópias vai para a caixa B',
    imapB.appends === 0 && imapB.folders.get('Sent').msgs.length === 0,
    { Bappends: imapB.appends, Aappends: imapA.appends, logs: logsOf(A, mark).filter((l) => /Enviados|trabalho/.test(l)) },
  );
  const copies = eventsOf(A, 'sent-copy', mark).map((e) => e.data);
  check('as duas avisam offline (não "sem pasta Enviados")', copies.length === 2 && copies.every((c) => c && c.ok === false && c.code === 'offline'), copies);
  await call('forget', { account: A });
  imapA.close();
  imapB.close();
  smtp.close();
}

// ---------- 10. conta trocada de servidor durante o SMTP ----------
async function reconfigureDuringSmtpCase(cert) {
  console.log('== 10. configure para outro servidor/usuário enquanto o SMTP do envio (conta A) ainda não respondeu');
  const imapA = createImapServer(cert);
  const imapB = createImapServer(cert);
  const smtp = createSmtpServer({ ...cert, dataDelay: 3000 });
  await imapA.listen();
  await imapB.listen();
  await smtp.listen();
  imapA.add('INBOX', { subject: 'Para marcar' });
  const A = 'borda-troca-smtp';
  check('vigia online', await startAccount(A, accountConfig(cert, imapA, smtp)), statesOf(A));
  const mark = events.length;
  const sending = call('send', { account: A, message: message('Cópia trocada smtp'), deadline: Date.now() + 235000 });
  check('SMTP recebeu o DATA (resposta atrasada)', !!(await waitFor(() => smtp.dataEnded >= 1, 10000)));
  const cfgB = accountConfig(cert, imapB, smtp);
  cfgB.imap.user = 'outra';
  cfgB.email = 'outra@palette.test';
  let res = await call('configure', { account: A, config: cfgB, secret: { password: 'senha-de-teste' } });
  check('configure para o servidor B durante o SMTP', res.ok, describe(res));
  res = await sending;
  check('send ok (enviado pela conta A)', res.ok, describe(res));
  await delay(8000);
  check(
    'a cópia do que a conta A enviou não vai para a caixa B',
    imapB.appends === 0 && imapB.folders.get('Sent').msgs.length === 0,
    { Bappends: imapB.appends, BSent: imapB.folders.get('Sent').msgs.length, Aappends: imapA.appends, logs: logsOf(A, mark).filter((l) => /Enviados|trabalho|envio/.test(l)), copies: eventsOf(A, 'sent-copy', mark).map((e) => e.data) },
  );
  const copies = eventsOf(A, 'sent-copy', mark).map((e) => e.data);
  check('a cópia avisa offline (não "sem pasta Enviados")', copies.length === 1 && copies[0].ok === false && copies[0].code === 'offline', copies);
  await call('forget', { account: A });
  imapA.close();
  imapB.close();
  smtp.close();
}

// ---------- 11/12. só a senha (ou só o SMTP) muda com duas cópias na fila ----------
async function sameServerReconfigureCase(cert, variant) {
  console.log(`== ${variant === 'senha' ? 11 : 12}. dois envios; configure no MESMO servidor (${variant}) durante a 1ª cópia`);
  const imapA = createImapServer({ ...cert, loginDelays: { 3: 3000 } });
  const smtp = createSmtpServer(cert);
  const smtp2 = createSmtpServer(cert);
  await imapA.listen();
  await smtp.listen();
  await smtp2.listen();
  imapA.add('INBOX', { subject: 'Para marcar' });
  const A = 'borda-mesmo-servidor-' + variant;
  check('vigia online', await startAccount(A, accountConfig(cert, imapA, smtp)), statesOf(A));
  let res = await screen('setFlags', { account: A, folder: 'INBOX', uids: [1], add: ['\\Seen'], remove: [] });
  const mark = events.length;
  const r1 = await call('send', { account: A, message: message('Cópia mesmo 1'), deadline: Date.now() + 235000 });
  const r2 = await call('send', { account: A, message: message('Cópia mesmo 2'), deadline: Date.now() + 235000 });
  check('dois envios', r1.ok && r2.ok, [describe(r1), describe(r2)]);
  check('LOGIN da 1ª cópia pendurado', !!(await waitFor(() => imapA.cmds('LOGIN-ATRASADO').length >= 1, 5000)));
  await delay(500);
  const cfg2 = accountConfig(cert, imapA, variant === 'smtp' ? smtp2 : smtp);
  res = await call('configure', { account: A, config: cfg2, secret: { password: variant === 'senha' ? 'senha-de-teste-2' : 'senha-de-teste' } });
  check('configure no mesmo servidor', res.ok, describe(res));
  await waitFor(() => imapA.folders.get('Sent').msgs.length >= 2, 15000);
  await delay(1500);
  check('as duas cópias vão para Enviados da mesma caixa, sem aviso', imapA.folders.get('Sent').msgs.length === 2 && eventsOf(A, 'sent-copy', mark).length === 0,
    { sent: imapA.folders.get('Sent').msgs.length, copies: eventsOf(A, 'sent-copy', mark).map((e) => e.data), logs: logsOf(A, mark).filter((l) => /Enviados|trabalho/.test(l)) });
  await call('forget', { account: A });
  imapA.close();
  smtp.close();
  smtp2.close();
}

async function main() {
  let cert;
  try {
    cert = makeCert();
  } catch (e) {
    check('gerar certificado de teste (openssl)', false, String(e.message).split('\n')[0]);
    return;
  }
  unitChecks();
  // MAIL_EDGE_ONLY=2,5 roda só esses casos (depuração)
  const only = (process.env.MAIL_EDGE_ONLY || '').split(',').filter(Boolean);
  const cases = [poisonCase, ownConnectionCase, connectionLimitCase, appendDropCase, answeredOrderCase, tempFailCase, copyLoginTempFailCase, copyAfterReconfigureCase, queuedCopyAfterReconfigureCase, reconfigureDuringSmtpCase, (c) => sameServerReconfigureCase(c, 'senha'), (c) => sameServerReconfigureCase(c, 'smtp')];
  for (const [i, fn] of cases.entries()) if (!only.length || only.includes(String(i + 1))) await fn(cert);
  // Privacidade: nada de senha, assunto ou texto nos logs do motor
  const logs = events.filter((e) => e.name === 'log').map((e) => String(e.data && e.data.message));
  const leaks = logs.filter((l) => /senha-de-teste|Envenenada|Cópia lenta|Cópia passageira|Cópia trocada|Cópia mesmo|Original|Texto do teste|Linha comprida|bruno@|fulano@|Temporary|Maximum number/i.test(l));
  check('logs do motor sem senha nem conteúdo', leaks.length === 0, leaks.slice(0, 3));
  const r = await call('shutdown', {}, 5000);
  check('shutdown', r.ok, describe(r));
}

const watchdog = setTimeout(() => {
  console.log('FAIL tempo total estourado (4 min)');
  process.exit(3);
}, 4 * 60 * 1000);
main()
  .catch((e) => check('exceção no teste', false, e.stack))
  .finally(() => {
    clearTimeout(watchdog);
    fs.rmSync(SCRATCH, { recursive: true, force: true });
    console.log(`\n${failures.length ? 'FALHOU' : 'OK'}: ${failures.length} falha(s) em ${secs(Date.now() - T0)}${failures.length ? `: ${failures.join('; ')}` : ''}`);
    process.exit(failures.length ? 1 : 0);
  });
