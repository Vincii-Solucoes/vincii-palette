'use strict';
// Teste do agendador do "Enviar mais tarde" (src/main/mail/scheduler.js, 1.6.0) com relógio, motor e avisos falsos e
// uma pasta temporária de verdade (nada de conta, servidor ou Keychain). O relógio falso tem duas pontas: a hora da
// parede (Date.now, que pode saltar) e a monotônica dos timers (setTimeout não salta), como no app.
//   node scripts/mail-test/scheduler-test.js
//   MAIL_SCHEDULER_ROOT=<pasta com src/>   testa outra versão
// Conferências:
//   1. Agendar: pasta 0700 com job.json e cópias 0600 dos anexos; tokens soltos; limites (2 min, 1 ano, 'now' só do
//      editor, 25 MB, disco, 100 agendados, anexo que sumiu); instantâneo da assinatura; encaminhar (stageForward).
//   2. Na hora: 'sending' gravado antes do envio; o envio leva os caminhos da pasta, sem encaminhar, com a assinatura do
//      instantâneo e o Message-ID; pronto = pasta apagada, aviso (silenciada = sem aviso).
//   3. Relógio: salto de +2 h (sai com atraso e "Enviado com atraso"), −2 h (nunca sai antes), sistema dormindo (nada
//      roda; ao acordar sai), app saindo (canRun false).
//   4. Falhas: sem conexão (1, 2, 5… min e falha depois de 48 h), limite do servidor (1 h), senha (espera a conta, um
//      aviso só; no SMTP com o IMAP online, 5 min entre as tentativas; wake tenta já), recusa definitiva (falhou),
//      conta sem senha guardada no Linux ("Digite a senha…", uma vez).
//   5. Envio incerto (canceled) e queda no meio ('sending' no disco): findSent true/false/null × sentSaved; em
//      andamento confere de novo em 60 s; reenvia uma vez só (mesmo Message-ID); "Conferir em Enviados" nunca reenvia.
//   6. Atraso na partida: 2 h = sai com aviso de atraso; 30 h = espera a pessoa; servidor da conta mudou = espera;
//      "Enviar agora" passa e grava o servidor novo.
//   7. Disco: job.json ilegível (conta conhecida = marcado e só Excluir; sem conta = posto de lado, faxina em 30 dias),
//      caminho adulterado, anexo trocado por atalho, pasta que é atalho, conta que não existe (fica no disco),
//      montagem pela metade (.tmp) e troca pela metade (.old).
//   8. Trava: "Enviar agora" × relógio nunca enviam duas vezes; um por conta, 2 s entre eles, no máximo 2 contas.
//   9. Editor: edit (tokens com o agendado, o relógio não manda), restore (antes/depois da hora), viewLoaded e partida
//      com 'editing' = aguardando você; regravar pelo editor (mesmo id), 'now' envia; cancelado fora da lista.
//  10. Pasta do original renomeada/apagada, conta removida (também os não carregados), dueWithin, App Nap (blocker).
//  11. job.json de uma versão mais nova fica intocado no disco; rescan (o smoke escreve agendados à mão) lê só as pastas
//      novas com as regras da partida (atrasado sai com aviso; 'sending' confere em Enviados).
//  12. A vez da conta: o agendado que espera o outro da mesma conta (enviando, ou os 2 s depois) não guarda o "sem
//      conexão" de antes (no chip) e o App Nap fica segurado do 1º envio ao fim do 2º.
//  13. Achados da revisão das etapas 5–7: o relógio não vira laço com um agendado na hora que não pode sair (sem
//      conexão, sem rede, senha recusada ou só na memória, a vez da conta); "Envio não confirmado" só sai de novo com
//      a confirmação (Reagendar, Enviar agora e o editor sem anyway = recusados); servidor trocado antes de conferir =
//      não confere nem reenvia; "Conferir em Enviados" não solta a vez da conta; 'sending' interrompido dá para
//      excluir e editar (volta como incerto); o aviso de falha volta depois de reagendar; conta removida durante o
//      encaminhar e texto grande demais = nada no disco; 100 anexos com os do original; o "Enviar agora" devolve os
//      recusados e a assinatura que não foi; o texto do atraso diz a causa; restore volta incerto/falhou/retry/held
//      como estavam e, passada a hora, espera a pessoa sem dizer "mais de um dia"; regravar pelo editor reusa o
//      instantâneo da assinatura mesmo com a versão apagada; falha avisa com a conta silenciada; "Enviar agora" sem
//      conexão sai quando a conta volta; dueWithin conta retry/sending; retry parado há mais de 24 h espera a pessoa;
//      quitWarnCount (o aviso ao sair: nunca no smoke, no updater, no desligamento nem sem janela).
//  14. Revisão final: outra versão (a 1.5.x) gravou o perfil depois desta (otherVersion) = o que já passou da hora e o
//      que estava em recuo esperam a pessoa (held 'version', gravado, com aviso); o que ainda não chegou sai na hora.
//  15. Véspera da publicação: 'sending' no disco (a queda pegou o envio) com outra versão no meio = confere em Enviados
//      (achou = pronto), mas não reenvia sozinho (a pessoa pode ter mandado à mão): "Envio não confirmado", e o
//      reenvio gasto fica gravado (a partida seguinte, já sem a outra versão, também não reenvia); sem ela, reenvia.
//  16. A resposta agendada × a conta que muda de servidor ou de usuário (1.7): o original (replyTo = pasta + UID da caixa
//      de antes) não vai em nenhum caminho que passa a valer para o servidor novo — "Enviar agora" (também o que fica na
//      fila sem conexão), Reagendar, Editar e o × do editor —, e o In-Reply-To fica; sem troca, vai como sempre.
//  17. A conta que muda durante as cópias do agendar (1.7.1): o agendado guarda o servidor de antes (espera a pessoa e sai
//      sem o replyTo; também regravado pelo editor, para depois ou já); o encaminhar é recusado, sem nada no disco, com
//      a troca antes ou durante a cópia dos anexos do original. "Conferir em Enviados" depois da troca não diz "não está".
// Imprime PASS/FAIL por conferência; código de saída ≠ 0 se alguma falhar. Leva menos de 20 s.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = path.resolve(process.env.MAIL_SCHEDULER_ROOT || path.join(__dirname, '..', '..'));
const SCHED = require(path.join(ROOT, 'src/main/mail/scheduler.js'));
const { createScheduler } = SCHED;

// caminho real: no macOS o tmpdir passa por um atalho (/var → /private/var) e o agendador guarda o caminho real
const BASE = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'palette-scheduler-test-')));
const failures = [];
function check(name, ok, detail) {
  const text = detail === undefined ? '' : ` — ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${text.length > 400 ? `${text.slice(0, 400)}…` : text}`);
  if (!ok) failures.push(name);
}
const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const T0 = Date.UTC(2026, 11, 9, 12, 0, 0);
let seq = 0;

/** Um agendador com tudo falso em volta; h guarda o que ele fez. */
function harness({ root = null, accounts = { acc: { name: 'Conta', muted: false } }, minLeadMs = 2 * MIN, otherVersion = false } = {}) {
  const dir = root || path.join(BASE, `r${++seq}`);
  const h = {
    dir,
    wall: T0,
    mono: 0,
    timers: [],
    timerCalls: 0,
    rpc: [],
    impl: {},
    notes: [],
    records: [],
    logs: [],
    changed: [],
    after: [],
    harvested: 0,
    dropped: [],
    added: [],
    state: Object.fromEntries(Object.keys(accounts).map((a) => [a, 'online'])),
    online: true,
    suspended: false,
    canRun: true,
    serverKeys: Object.fromEntries(Object.keys(accounts).map((a) => [a, `k-${a}`])),
    accounts,
    free: 10 * 1024 ** 3,
    blocks: 0,
    tokenFiles: {},
    sigRev: 'abc123-0a1b2c',
  };
  let tid = 0;
  const sch = createScheduler({
    root: () => {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      return dir;
    },
    isMailAccount: (id) => !!h.accounts[id],
    accountOf: (id) => h.accounts[id] || null,
    serverKey: (id) => h.serverKeys[id] || null,
    prepare: (id, m, { sigRev }) => {
      if (!m || !Array.isArray(m.to) || !m.to.length) return { error: { code: 'invalid', message: 'Coloque pelo menos um destinatário.' } };
      const attachments = [];
      const used = [];
      for (const a of m.attachments || []) {
        const f = h.tokenFiles[a.token];
        if (!f) return { error: { code: 'invalid', message: 'Um dos anexos expirou. Remova e anexe de novo.' } };
        attachments.push({ path: f.path, filename: f.name });
        used.push(a.token);
      }
      const rev = sigRev === undefined ? h.sigRev : sigRev;
      const signature = rev ? { rev, block: `-- \nAssinatura ${rev}`, html: '<p>x</p>', images: [] } : null;
      return { params: { message: { to: m.to, cc: m.cc || [], bcc: m.bcc || [], subject: m.subject || '', text: m.text || '', inReplyTo: m.inReplyTo || null, references: m.references || [], replyTo: m.replyTo || null, messageId: m.messageId, attachments, forward: m.forward || null, ...(signature ? { signature } : {}) } }, used };
    },
    checkStored: (m) => (m && typeof m === 'object' && Array.isArray(m.to) && Array.isArray(m.cc) && Array.isArray(m.bcc) && typeof m.messageId === 'string' && m.messageId && !m.forward && !(Array.isArray(m.attachments) && m.attachments.length) ? { to: m.to, cc: m.cc, bcc: m.bcc, subject: String(m.subject || ''), text: String(m.text || ''), inReplyTo: m.inReplyTo || null, references: m.references || [], replyTo: m.replyTo || null, messageId: m.messageId } : null),
    tokens: {
      add: (account, p, name, size, job) => {
        const token = `t${++tid}`;
        h.added.push({ account, path: p, name, size, job });
        h.tokenFiles[token] = { path: p, name };
        return token;
      },
      dropJob: (job) => h.dropped.push(job),
      drop: () => {},
    },
    sigs: {
      copyRev: (id, rev, to) => {
        if (rev !== h.sigRev) return false;
        fs.mkdirSync(to, { recursive: true });
        fs.writeFileSync(path.join(to, 'sig.json'), JSON.stringify({ rev, block: `-- \nAssinatura ${rev}` }));
        return true;
      },
      loadSnapshot: (d) => {
        try {
          const s = JSON.parse(fs.readFileSync(path.join(d, 'sig.json'), 'utf8'));
          return { rev: s.rev, block: s.block, html: '<p>x</p>', images: [] };
        } catch {
          return null;
        }
      },
    },
    rpc: async (method, params) => {
      h.rpc.push({ method, params: JSON.parse(JSON.stringify(params)) });
      const f = h.impl[method];
      if (f) return f(params);
      if (method === 'send') return { ok: true, value: { accepted: 1 } };
      if (method === 'findSent') return { ok: true, value: { found: false, sentSaved: false } };
      return { ok: false, error: { code: 'unknown', message: '?' } };
    },
    afterSendOk: (id, params, value) => h.after.push({ id, value }),
    harvestSent: () => h.harvested++,
    accountState: (id) => h.state[id] || 'offline',
    memoryOnly: () => false,
    isOnline: () => h.online,
    isSuspended: () => h.suspended,
    canRun: () => h.canRun,
    notify: (title, body) => {
      h.notes.push({ title, body });
      return {};
    },
    record: (e) => h.records.push(e),
    openView: (id, job) => () => ({ id, job }),
    changed: (id) => h.changed.push(id),
    showSubject: () => true,
    log: (line) => h.logs.push(line),
    blocker: {
      start: () => {
        h.blocks++;
        return 7;
      },
      stop: () => {
        h.blocks--;
      },
    },
    freeBytes: () => h.free,
    minLeadMs,
    otherVersion: () => otherVersion,
    now: () => h.wall,
    setTimer: (fn, ms) => {
      h.timerCalls++;
      const t = { fn, at: h.mono + Math.max(0, ms || 0), id: ++tid };
      h.timers.push(t);
      return t;
    },
    clearTimer: (t) => {
      if (t) h.timers = h.timers.filter((x) => x !== t);
    },
    platform: process.platform,
    gapMs: 2000,
    parallel: 2,
  });
  h.sch = sch;
  /** Deixa as promessas andarem (envio falso é assíncrono; a cópia dos anexos usa o pool de E/S). */
  h.flush = async (rounds = 20) => {
    for (let i = 0; i < rounds; i++) await new Promise((r) => setImmediate(r));
    for (let i = 0; i < 200 && sch._running.size; i++) await new Promise((r) => setTimeout(r, 2));
    for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  };
  /** Anda ms no relógio (parede e monotônico juntos), disparando os timers na ordem. */
  h.advance = async (ms) => {
    const end = h.mono + ms;
    for (let guard = 0; guard < 100000; guard++) {
      h.timers.sort((a, b) => a.at - b.at || a.id - b.id);
      const t = h.timers[0];
      if (!t || t.at > end) break;
      h.timers.shift();
      h.wall += t.at - h.mono;
      h.mono = t.at;
      t.fn();
      await h.flush();
    }
    h.wall += end - h.mono;
    h.mono = end;
    await h.flush();
  };
  /** Salto do relógio da parede (sem mexer nos timers). */
  h.jump = (ms) => {
    h.wall += ms;
  };
  h.sends = () => h.rpc.filter((c) => c.method === 'send');
  h.file = (name, bytes = 'conteúdo') => {
    const p = path.join(BASE, `src-${++seq}-${name}`);
    fs.writeFileSync(p, bytes);
    const token = `up${seq}`;
    h.tokenFiles[token] = { path: p, name };
    return token;
  };
  h.msg = (extra = {}) => ({ to: [{ name: 'Ana', address: 'ana@exemplo.test' }], cc: [], bcc: [], subject: 'Relatório', text: 'Olá', inReplyTo: null, references: [], replyTo: null, messageId: `<${crypto.randomUUID()}@exemplo.test>`, attachments: [], forward: null, ...extra });
  h.job = (id) => sch._jobs.get(id);
  h.disk = (id) => JSON.parse(fs.readFileSync(path.join(dir, id, 'job.json'), 'utf8'));
  return h;
}
const mode = (p) => (fs.statSync(p).mode & 0o777).toString(8);
const waitFor = async (h, fn, ms = 2000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return true;
    await h.flush(2);
  }
  return fn();
};

// ---------- 1. agendar ----------
async function scheduling() {
  console.log('== 1. agendar: pasta, cópias, limites, assinatura, encaminhar');
  const h = harness();
  h.sch.load();
  const tok = h.file('proposta.pdf', 'PDF-1');
  const r = await h.sch.schedule('acc', { message: h.msg({ attachments: [{ token: tok }] }), sendAt: T0 + HOUR });
  const id = r.ok && r.value.id;
  const jd = path.join(h.dir, id || 'x');
  const disk = id ? h.disk(id) : {};
  check('agendar: { id, sendAt }; pasta 0700, job.json 0600, anexo copiado (a1, 0600) com o nome; assinatura em instantâneo', r.ok && /^[0-9a-f-]{36}$/.test(id) && r.value.sendAt === T0 + HOUR && (process.platform === 'win32' || (mode(jd) === '700' && mode(path.join(jd, 'job.json')) === '600' && mode(path.join(jd, 'a1')) === '600')) && fs.readFileSync(path.join(jd, 'a1'), 'utf8') === 'PDF-1' && disk.files[0].filename === 'proposta.pdf' && disk.state === 'scheduled' && disk.sig.mode === 'snapshot' && disk.sig.rev === h.sigRev && fs.existsSync(path.join(jd, 'sig', 'sig.json')) && disk.serverKey === 'k-acc', { r, disk: disk && { state: disk.state, sig: disk.sig, files: disk.files } });
  check('job.json sem caminhos de origem nem token; o original pode sumir depois', !JSON.stringify(disk).includes(BASE + path.sep + 'src-') && !JSON.stringify(disk).includes(tok), null);
  check('agendar: a tela é avisada (changed) e o Message-ID fica', h.changed.includes('acc') && /^<.+@exemplo\.test>$/.test(disk.message.messageId), disk.message.messageId);
  const early = await h.sch.schedule('acc', { message: h.msg(), sendAt: T0 + MIN });
  const far = await h.sch.schedule('acc', { message: h.msg(), sendAt: T0 + 367 * 24 * HOUR });
  const now = await h.sch.schedule('acc', { message: h.msg(), sendAt: 'now' });
  const str = await h.sch.schedule('acc', { message: h.msg(), sendAt: String(T0 + HOUR) });
  check('limites do horário: < 2 min, > 1 ano, "now" sem agendado aberto e texto no lugar do número são recusados', !early.ok && early.error.message === 'Escolha um horário daqui a pelo menos 2 minutos.' && !far.ok && far.error.message === 'No máximo 1 ano à frente.' && !now.ok && now.error.code === 'invalid' && !str.ok, { early, far, now, str });
  const noId = await h.sch.schedule('acc', { message: h.msg({ messageId: '' }), sendAt: T0 + HOUR });
  const gone = await h.sch.schedule('acc', { message: h.msg({ attachments: [{ token: 'nada' }] }), sendAt: T0 + HOUR });
  const t2 = h.file('some.pdf', 'x');
  fs.rmSync(h.tokenFiles[t2].path);
  const vanished = await h.sch.schedule('acc', { message: h.msg({ attachments: [{ token: t2 }] }), sendAt: T0 + HOUR });
  check('sem Message-ID, token desconhecido e anexo que sumiu antes da cópia: recusados sem pasta', !noId.ok && !gone.ok && !vanished.ok && vanished.error.message.includes('expirou') && fs.readdirSync(h.dir).filter((n) => !n.endsWith('.tmp')).length === 1, { noId, gone, vanished, dir: fs.readdirSync(h.dir) });
  const big = h.file('grande.bin', '');
  fs.truncateSync(h.tokenFiles[big].path, 26 * 1024 * 1024);
  const tooBig = await h.sch.schedule('acc', { message: h.msg({ attachments: [{ token: big }] }), sendAt: T0 + HOUR });
  h.free = 50 * 1024 * 1024;
  const disk2 = await h.sch.schedule('acc', { message: h.msg({ attachments: [{ token: h.file('a.txt', 'abc') }] }), sendAt: T0 + HOUR });
  h.free = 10 * 1024 ** 3;
  check('25 MB e pouco disco (margem de 200 MB): recusados, sem pasta .tmp sobrando', !tooBig.ok && tooBig.error.code === 'too-large' && !disk2.ok && disk2.error.message === 'Pouco espaço em disco para guardar os anexos.' && !fs.readdirSync(h.dir).some((n) => n.endsWith('.tmp')), { tooBig, disk2 });
  // assinatura: rev null = só texto; rev que não existe mais = skipped (o envio sai sem a rica)
  const plain = await h.sch.schedule('acc', { message: h.msg(), sendAt: T0 + HOUR, sigRev: null });
  const stale = await h.sch.schedule('acc', { message: h.msg(), sendAt: T0 + HOUR, sigRev: 'old000-ffffff' });
  check('assinatura: sigRev null = none; versão que não existe mais = skipped', h.disk(plain.value.id).sig.mode === 'none' && h.disk(stale.value.id).sig.mode === 'skipped', [h.disk(plain.value.id).sig, h.disk(stale.value.id).sig]);
  // encaminhar: o motor copia os anexos do original para a pasta em montagem
  h.impl.stageForward = (p) => {
    fs.writeFileSync(path.join(p.dir, `a${p.first}`), 'ORIGINAL');
    return { ok: true, value: { files: [{ file: `a${p.first}`, filename: 'original.pdf', size: 8, contentType: 'application/pdf' }] } };
  };
  const fw = await h.sch.schedule('acc', { message: h.msg({ attachments: [{ token: h.file('meu.txt', 'meu') }], forward: { folder: 'INBOX', uid: 7 } }), sendAt: T0 + HOUR });
  const stage = h.rpc.find((c) => c.method === 'stageForward');
  const fdisk = fw.ok ? h.disk(fw.value.id) : {};
  check('encaminhar: stageForward com a pasta em montagem e o próximo número; o original vira anexo do agendado (sem forward guardado)', fw.ok && stage && stage.params.folder === 'INBOX' && stage.params.uid === 7 && stage.params.first === 2 && stage.params.dir.endsWith('.tmp') && fdisk.files.length === 2 && fdisk.files[1].contentType === 'application/pdf' && fdisk.forwarded === true && !fdisk.message.forward, { fw, files: fdisk.files });
  h.impl.stageForward = () => ({ ok: false, error: { code: 'not-found', message: 'A mensagem original não existe mais.' } });
  const fwGone = await h.sch.schedule('acc', { message: h.msg({ forward: { folder: 'INBOX', uid: 8 } }), sendAt: T0 + HOUR });
  check('encaminhar com o original apagado: o erro do motor volta e nada fica no disco', !fwGone.ok && fwGone.error.code === 'not-found' && !fs.readdirSync(h.dir).some((n) => n.endsWith('.tmp')), fwGone);
  // limite de 100
  const h2 = harness();
  h2.sch.load();
  let okCount = 0;
  for (let i = 0; i < 100; i++) if ((await h2.sch.schedule('acc', { message: h2.msg(), sendAt: T0 + HOUR + i })).ok) okCount++;
  const over = await h2.sch.schedule('acc', { message: h2.msg(), sendAt: T0 + 2 * HOUR });
  check('100 agendados: o 101º é recusado ("No máximo 100…")', okCount === 100 && !over.ok && over.error.message.startsWith('No máximo 100'), { okCount, over });
  h.sch.stop();
  h2.sch.stop();
}

// ---------- 2. na hora ----------
async function sending() {
  console.log('== 2. na hora: sending antes do envio, parâmetros, pronto, aviso');
  const h = harness();
  h.sch.load();
  let diskAtSend = null;
  h.impl.send = (p) => {
    diskAtSend = JSON.parse(fs.readFileSync(path.join(path.dirname(p.message.attachments[0].path), 'job.json'), 'utf8')).state;
    return { ok: true, value: { accepted: 1 } };
  };
  const r = await h.sch.schedule('acc', { message: h.msg({ attachments: [{ token: h.file('a.pdf', 'A') }] }), sendAt: T0 + 10 * MIN });
  const id = r.value.id;
  await h.advance(9 * MIN);
  const before = h.sends().length;
  await h.advance(2 * MIN);
  const s = h.sends()[0];
  check('não sai antes da hora; na hora sai uma vez', before === 0 && h.sends().length === 1, { before, after: h.sends().length });
  check('"sending" gravado no disco antes de pedir o envio', diskAtSend === 'sending', diskAtSend);
  check('envio: anexos com o caminho dentro da pasta do agendado, forward null, assinatura do instantâneo, Message-ID, prazo', s && s.params.message.attachments[0].path.startsWith(path.join(h.dir, id)) && s.params.message.forward === null && s.params.message.signature && s.params.message.signature.rev === h.sigRev && s.params.message.messageId.startsWith('<') && s.params.account === 'acc' && s.params.deadline > T0, s && s.params.message);
  check('pronto: pasta apagada, afterSendOk e sugestões, aviso "E-mail agendado enviado · Conta" / "Para Ana: Relatório"', !fs.existsSync(path.join(h.dir, id)) && !h.job(id) && h.after.length === 1 && h.harvested === 1 && h.notes.some((n) => n.title === 'E-mail agendado enviado · Conta' && n.body === 'Para Ana: Relatório'), h.notes);
  // conta silenciada: sem aviso de enviado
  h.impl.send = null;
  h.accounts.acc.muted = true;
  await h.sch.schedule('acc', { message: h.msg(), sendAt: h.wall + 5 * MIN });
  const n0 = h.notes.length;
  await h.advance(6 * MIN);
  check('conta silenciada: sai sem aviso (o registro diz suppressed)', h.sends().length === 2 && h.notes.length === n0 && h.records.some((x) => x.suppressed === 'muted'), h.notes.slice(n0));
  h.accounts.acc.muted = false;
  // duplicado (o motor já tinha mandado): pronto, sem colher sugestões de novo
  h.impl.send = () => ({ ok: true, value: { duplicate: true } });
  await h.sch.schedule('acc', { message: h.msg(), sendAt: h.wall + 5 * MIN });
  const hv = h.harvested;
  await h.advance(6 * MIN);
  check('duplicado: pronto, sem sugestões de novo', h.harvested === hv && h.sch._jobs.size === 0, h.harvested);
  h.sch.stop();
}

// ---------- 3. relógio ----------
async function clock() {
  console.log('== 3. relógio: saltos, sono, saída');
  const h = harness();
  h.sch.load();
  await h.sch.schedule('acc', { message: h.msg(), sendAt: T0 + HOUR });
  h.jump(2 * HOUR);
  await h.advance(61 * 1000);
  check('relógio +2 h: sai no próximo tique (até 60 s) com atraso e "Enviado com atraso"', h.sends().length === 1 && h.notes.some((n) => n.title === 'Enviado com atraso · Conta' && n.body.startsWith('Estava agendado para ')), h.notes);
  const h2 = harness();
  h2.sch.load();
  await h2.sch.schedule('acc', { message: h2.msg(), sendAt: T0 + HOUR });
  h2.jump(-2 * HOUR);
  await h2.advance(2 * HOUR + 30 * MIN);
  const early = h2.sends().length;
  await h2.advance(31 * MIN);
  check('relógio −2 h: nunca sai antes do horário da parede; sai quando chega', early === 0 && h2.sends().length === 1 && h2.wall >= T0 + HOUR, { early, sends: h2.sends().length });
  const h3 = harness();
  h3.sch.load();
  await h3.sch.schedule('acc', { message: h3.msg(), sendAt: T0 + 10 * MIN });
  h3.suspended = true;
  await h3.advance(20 * MIN);
  const asleep = h3.sends().length;
  h3.suspended = false;
  h3.sch.tick('acordou');
  await h3.flush();
  check('sistema dormindo: nada sai; ao acordar sai (10 min de atraso = aviso de atraso)', asleep === 0 && h3.sends().length === 1 && h3.notes.some((n) => n.title.startsWith('Enviado com atraso')), { asleep });
  const h4 = harness();
  h4.sch.load();
  await h4.sch.schedule('acc', { message: h4.msg(), sendAt: T0 + 10 * MIN });
  h4.canRun = false;
  await h4.advance(20 * MIN);
  check('app saindo (canRun false): nada começa', h4.sends().length === 0, h4.sends().length);
  for (const x of [h, h2, h3, h4]) x.sch.stop();
}

// ---------- 4. falhas ----------
async function failuresCase() {
  console.log('== 4. falhas: sem conexão, limite, senha, recusa, Linux sem senha guardada');
  const h = harness();
  h.sch.load();
  h.impl.send = () => ({ ok: false, error: { code: 'offline', message: 'Sem conexão.' } });
  const { value } = await h.sch.schedule('acc', { message: h.msg(), sendAt: T0 + 5 * MIN });
  await h.advance(6 * MIN);
  const first = { state: h.job(value.id).state };
  for (let i = 0; i < 5; i++) {
    const before = h.sends().length;
    while (h.sends().length === before) await h.advance(30 * 1000);
  }
  const gaps = [];
  const at = h.rpc.filter((c) => c.method === 'send').map((c) => c.params.deadline);
  for (let i = 1; i < at.length; i++) gaps.push(Math.round((at[i] - at[i - 1]) / MIN));
  check('sem conexão: retry com 1, 2, 5, 10, 15 min entre as tentativas', first.state === 'retry' && JSON.stringify(gaps.slice(0, 5)) === '[1,2,5,10,15]', { first, gaps });
  // depois de 48 h desde a 1ª tentativa: falhou, com aviso
  await h.advance(49 * HOUR);
  check('48 h sem conseguir: falhou com "Sem conexão há mais de 48 horas" e um aviso só', h.job(value.id).state === 'failed' && h.notes.filter((n) => n.body.startsWith('Sem conexão há mais de 48 horas')).length === 1, { state: h.job(value.id).state, notes: h.notes });
  // limite do servidor: 1 h
  const hl = harness();
  hl.sch.load();
  hl.impl.send = () => ({ ok: false, error: { code: 'protocol', message: 'Limite.', smtp: 'limit' } });
  const L = await hl.sch.schedule('acc', { message: hl.msg(), sendAt: T0 + 5 * MIN });
  await hl.advance(6 * MIN);
  check('limite de envios (smtp limit): tenta de novo em 1 h; o erro guarda smtp', hl.job(L.value.id).state === 'retry' && hl.job(L.value.id).nextTry - hl.wall > 50 * MIN && hl.job(L.value.id).lastError.smtp === 'limit', hl.job(L.value.id));
  // recusa definitiva (5xx) = falhou
  const hr = harness();
  hr.sch.load();
  hr.impl.send = () => ({ ok: false, error: { code: 'protocol', message: 'Destinatário recusado.', smtp: 'refused' } });
  const R = await hr.sch.schedule('acc', { message: hr.msg(), sendAt: T0 + 5 * MIN });
  await hr.advance(6 * MIN);
  check('recusa definitiva (smtp refused): falhou, aviso "E-mail agendado não saiu"', hr.job(R.value.id).state === 'failed' && hr.notes.some((n) => n.title === 'E-mail agendado não saiu · Conta' && n.body === 'Destinatário recusado. Ele continua em Agendados.'), hr.notes);
  // senha do SMTP recusada com o IMAP "online": no mínimo 5 min entre as tentativas (nunca martela o servidor); com a
  // conta em 'auth' nada sai; um aviso só; a conta de volta online (wake) tenta já
  const ha = harness();
  ha.sch.load();
  ha.impl.send = () => ({ ok: false, error: { code: 'auth', message: 'Senha recusada.' } });
  const A = await ha.sch.schedule('acc', { message: ha.msg(), sendAt: T0 + 5 * MIN });
  await ha.advance(5 * MIN + 1000);
  await ha.advance(4 * MIN);
  const within5 = ha.sends().length;
  await ha.advance(2 * MIN);
  const after5 = ha.sends().length;
  ha.state.acc = 'auth';
  await ha.advance(60 * MIN);
  const sendsAuth = ha.sends().length;
  const authNotes = ha.notes.filter((n) => n.body.startsWith('A senha foi recusada')).length;
  ha.state.acc = 'online';
  ha.impl.send = () => ({ ok: true, value: {} });
  ha.sch.wake('acc', 'conta online');
  await ha.flush();
  check('senha recusada no SMTP: 5 min até a próxima (1 envio em 4 min, 2 depois de 6), nada com a conta em auth, um aviso só; wake = sai já', within5 === 1 && after5 === 2 && sendsAuth === 2 && authNotes === 1 && ha.sends().length === 3 && ha.job(A.value.id) === undefined, { within5, after5, sendsAuth, authNotes, notes: ha.notes });
  // Linux sem chaveiro: a conta pede a senha a cada abertura
  const hp = harness();
  hp.sch.load();
  hp.state.acc = 'password';
  await hp.sch.schedule('acc', { message: hp.msg(), sendAt: T0 + 5 * MIN });
  await hp.sch.schedule('acc', { message: hp.msg(), sendAt: T0 + 6 * MIN });
  await hp.advance(10 * MIN);
  await hp.advance(10 * MIN);
  const pw = hp.notes.filter((n) => n.title.startsWith('Digite a senha'));
  const waits = [...hp.sch._jobs.values()].map((x) => x.wait);
  check('sem senha guardada (Linux): nada sai, "Digite a senha para enviar 2 agendados" uma vez, wait=password', hp.sends().length === 0 && pw.length === 1 && pw[0].title === 'Digite a senha para enviar 2 agendados' && pw[0].body === 'Conta: a senha não fica guardada neste computador. Abra a conta e digite a senha.' && waits.every((w) => w === 'password'), { pw, waits });
  check('esperando senha/conexão não segura o App Nap', hp.blocks === 0, hp.blocks);
  for (const x of [h, hl, hr, ha, hp]) x.sch.stop();
}

// ---------- 5. incerto e queda no meio ----------
function writeJob(dir, job) {
  fs.mkdirSync(path.join(dir, job.id), { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(dir, job.id, 'job.json'), JSON.stringify(job), { mode: 0o600 });
}
const rawJob = (extra = {}) => ({ v: 1, id: crypto.randomUUID(), account: 'acc', serverKey: 'k-acc', createdAt: T0 - HOUR, updatedAt: T0 - HOUR, sendAt: T0 - MIN, state: 'scheduled', attempts: 0, firstTryAt: null, lastAttemptAt: null, nextTry: null, lastError: null, lateBy: null, heldReason: null, resent: 0, retries: 0, canceled: false, before: null, corrupt: false, message: { to: [{ name: 'Ana', address: 'ana@exemplo.test' }], cc: [], bcc: [], subject: 'S', text: 'T', inReplyTo: null, references: [], replyTo: null, messageId: `<${crypto.randomUUID()}@exemplo.test>` }, files: [], sig: { mode: 'none' }, forwarded: false, ...extra });

async function uncertain() {
  console.log('== 5. envio incerto e queda no meio');
  const cases = [
    { name: 'achou em Enviados', find: { found: true, sentSaved: false }, expect: 'done', resend: 0 },
    { name: 'não está, servidor grava a cópia (Gmail)', find: { found: false, sentSaved: true }, expect: 'done', resend: 1 },
    { name: 'não está, servidor sem cópia automática', find: { found: false, sentSaved: false }, expect: 'uncertain', resend: 0 },
    { name: 'sem resposta (null)', find: { found: null }, expect: 'uncertain', resend: 0 },
  ];
  for (const c of cases) {
    const dir = path.join(BASE, `u${++seq}`);
    const job = rawJob({ state: 'sending', attempts: 1, firstTryAt: T0 - 2 * MIN, lastAttemptAt: T0 - 2 * MIN });
    writeJob(dir, job);
    const h = harness({ root: dir });
    h.state.acc = 'offline';
    h.impl.findSent = () => ({ ok: true, value: c.find });
    h.sch.load();
    await h.advance(2 * MIN);
    const offlineCalls = h.rpc.length;
    h.state.acc = 'online';
    h.sch.tick('online');
    await h.flush();
    const sends = h.sends();
    const state = h.job(job.id) ? h.job(job.id).state : 'done';
    check(`queda no meio (sending no disco) × ${c.name}: nada com a conta offline; depois ${c.expect}${c.resend ? ', reenviado uma vez com o mesmo Message-ID' : ''}`, offlineCalls === 0 && state === c.expect && sends.length === c.resend && sends.every((s) => s.params.message.messageId === job.message.messageId) && (c.expect !== 'uncertain' || h.notes.some((n) => n.body.startsWith('Não deu para confirmar o envio'))), { offlineCalls, state, sends: sends.length, notes: h.notes });
    h.sch.stop();
  }
  // reenviado e incerto de novo: não manda a terceira
  const dir = path.join(BASE, `u${++seq}`);
  const job = rawJob({ state: 'sending', attempts: 1, firstTryAt: T0 - 2 * MIN });
  writeJob(dir, job);
  const h = harness({ root: dir });
  h.impl.findSent = () => ({ ok: true, value: { found: false, sentSaved: true } });
  h.impl.send = () => ({ ok: false, error: { code: 'canceled', message: 'Tempo esgotado.' } });
  h.sch.load();
  await h.flush();
  await h.advance(5 * MIN);
  check('reenviado e incerto de novo: fica "uncertain" (nunca uma terceira vez sozinho)', h.job(job.id).state === 'uncertain' && h.sends().length === 1 && h.job(job.id).resent === 1, { state: h.job(job.id).state, sends: h.sends().length });
  // "Conferir em Enviados" manual: não está = continua incerto, sem reenviar
  const chk = await h.sch.action('acc', { id: job.id, action: 'check' });
  check('"Conferir em Enviados" (manual): { found: false }, sem reenviar, continua incerto', chk.ok && chk.value.found === false && h.sends().length === 1 && h.job(job.id).state === 'uncertain', chk);
  h.impl.findSent = () => ({ ok: true, value: { found: true } });
  const chk2 = await h.sch.action('acc', { id: job.id, action: 'check' });
  check('"Conferir em Enviados" achou: pronto (sai de Agendados)', chk2.ok && chk2.value.found === true && !h.job(job.id), chk2);
  h.sch.stop();
  // envio canceled ao vivo; o motor ainda está mandando (inFlight): confere de novo em 60 s
  const hi = harness();
  hi.sch.load();
  let calls = 0;
  hi.impl.send = () => ({ ok: false, error: { code: 'canceled', message: 'Tempo esgotado.' } });
  hi.impl.findSent = () => (++calls === 1 ? { ok: true, value: { found: null, inFlight: true } } : { ok: true, value: { found: true } });
  const I = await hi.sch.schedule('acc', { message: hi.msg(), sendAt: T0 + 5 * MIN });
  await hi.advance(5 * MIN + 1000);
  const mid = hi.job(I.value.id) && hi.job(I.value.id).verify;
  await hi.advance(61 * 1000);
  check('envio sem confirmação com o motor ainda enviando: confere de novo em 60 s; achou = pronto', mid === true && calls === 2 && !hi.job(I.value.id), { mid, calls });
  hi.sch.stop();
}

// ---------- 6. atraso e servidor ----------
async function lateAndServer() {
  console.log('== 6. atraso na partida e servidor da conta mudou');
  const dir = path.join(BASE, `l${++seq}`);
  const j2 = rawJob({ sendAt: T0 - 2 * HOUR });
  const j30 = rawJob({ sendAt: T0 - 30 * HOUR });
  const jSrv = rawJob({ sendAt: T0 - MIN, serverKey: 'k-velho' });
  for (const j of [j2, j30, jSrv]) writeJob(dir, j);
  const h = harness({ root: dir });
  h.sch.load();
  await h.flush();
  await h.advance(5 * 1000);
  check('2 h de atraso: sai e avisa "Enviado com atraso"', !h.job(j2.id) && h.notes.some((n) => n.title === 'Enviado com atraso · Conta'), h.notes);
  check('30 h de atraso: espera a pessoa (held late) com aviso, sem enviar', h.job(j30.id).state === 'held' && h.job(j30.id).heldReason === 'late' && h.notes.some((n) => n.body.startsWith('Passou mais de um dia')), h.job(j30.id));
  check('servidor/usuário da conta mudou: espera a pessoa (held server), sem enviar', h.job(jSrv.id).state === 'held' && h.job(jSrv.id).heldReason === 'server' && h.sends().length === 1, h.job(jSrv.id));
  const s = await h.sch.action('acc', { id: jSrv.id, action: 'sendNow' });
  check('"Enviar agora" num que espera: sai e o servidor novo é o que vale', s.ok && s.value.sent === true && !h.job(jSrv.id) && h.sends().length === 2, s);
  const r = await h.sch.action('acc', { id: j30.id, action: 'reschedule', sendAt: h.wall + HOUR });
  check('Reagendar: volta a "scheduled" com contadores zerados', r.ok && h.job(j30.id).state === 'scheduled' && h.job(j30.id).heldReason === null && h.job(j30.id).attempts === 0, h.job(j30.id));
  const bad = await h.sch.action('acc', { id: j30.id, action: 'reschedule', sendAt: h.wall });
  check('Reagendar para agora/antes: recusado', !bad.ok && bad.error.message.startsWith('Escolha um horário'), bad);
  h.sch.stop();
}

// ---------- 7. disco ----------
async function diskCases() {
  console.log('== 7. disco: ilegível, adulterado, atalhos, conta que não existe, montagem pela metade');
  const dir = path.join(BASE, `d${++seq}`);
  fs.mkdirSync(dir, { recursive: true });
  const broken = crypto.randomUUID();
  fs.mkdirSync(path.join(dir, broken));
  fs.writeFileSync(path.join(dir, broken, 'job.json'), '{"v":1,"account":"acc","id":"' + broken + '", "message": {');
  const orphan = crypto.randomUUID();
  fs.mkdirSync(path.join(dir, orphan));
  fs.writeFileSync(path.join(dir, orphan, 'job.json'), 'lixo');
  const tampered = rawJob({ files: [{ file: '../../segredo', filename: 'x', size: 1 }] });
  writeJob(dir, tampered);
  const linked = rawJob({ files: [{ file: 'a1', filename: 'x.txt', size: 5 }] });
  writeJob(dir, linked);
  const outside = path.join(BASE, `fora-${seq}.txt`);
  fs.writeFileSync(outside, '12345');
  let symlinkOk = true;
  try {
    fs.symlinkSync(outside, path.join(dir, linked.id, 'a1'));
  } catch {
    symlinkOk = false;
  }
  const realDir = path.join(BASE, `outra-${seq}`);
  const dirLink = crypto.randomUUID();
  const jl = rawJob({ id: dirLink });
  writeJob(BASE, { ...jl, id: `outra-${seq}` });
  try {
    fs.symlinkSync(realDir, path.join(dir, dirLink));
  } catch {}
  const foreign = rawJob({ account: 'sumiu' });
  writeJob(dir, foreign);
  const half = crypto.randomUUID();
  fs.mkdirSync(path.join(dir, half));
  const building = crypto.randomUUID();
  fs.mkdirSync(path.join(dir, `${building}.tmp`));
  const swapped = rawJob();
  writeJob(dir, { ...swapped, id: swapped.id });
  fs.renameSync(path.join(dir, swapped.id), path.join(dir, `${swapped.id}.old`));
  const h = harness({ root: dir });
  h.state.acc = 'offline';
  h.sch.load();
  const bj = h.job(broken);
  check('job.json ilegível com conta conhecida: job.json.corrupt guardado, marcado como "não foi possível ler", aviso', bj && bj.corrupt && bj.state === 'failed' && fs.existsSync(path.join(dir, broken, 'job.json.corrupt')) && h.notes.some((n) => n.body.startsWith('Não foi possível ler esta mensagem agendada')), bj);
  const edit = await h.sch.action('acc', { id: broken, action: 'edit' });
  const send = await h.sch.action('acc', { id: broken, action: 'sendNow' });
  const del = await h.sch.action('acc', { id: broken, action: 'delete' });
  check('ilegível: Editar e Enviar agora recusados; Excluir apaga', !edit.ok && !send.ok && del.ok && !fs.existsSync(path.join(dir, broken)), { edit, send, del });
  check('ilegível sem conta: a pasta vira <id>.corrupt (fora de vista)', fs.existsSync(path.join(dir, `${orphan}.corrupt`)) && !h.job(orphan), fs.readdirSync(dir));
  const tj = h.job(tampered.id);
  check('caminho adulterado (../): marcado ilegível, nada lido fora da pasta', tj && tj.corrupt && tj.files.length === 0, tj);
  if (symlinkOk) check('anexo trocado por atalho para fora: marcado ilegível', h.job(linked.id) && h.job(linked.id).corrupt, h.job(linked.id));
  check('pasta do agendado que é atalho: ignorada', !h.job(dirLink), null);
  check('conta que não existe (palette.json no .bak?): fica no disco, fora da lista', !h.job(foreign.id) && fs.existsSync(path.join(dir, foreign.id, 'job.json')), null);
  check('montagem pela metade (sem job.json) e .tmp sobrando: apagadas; .old sem a nova volta a ser o agendado', !fs.existsSync(path.join(dir, half)) && !fs.existsSync(path.join(dir, `${building}.tmp`)) && !!h.job(swapped.id) && fs.existsSync(path.join(dir, swapped.id)), fs.readdirSync(dir));
  // faxina: .corrupt com mais de 30 dias
  const old = new Date(T0 - 31 * 24 * HOUR);
  fs.utimesSync(path.join(dir, `${orphan}.corrupt`), old, old);
  h.sch.sweep();
  check('faxina: .corrupt com mais de 30 dias sai', !fs.existsSync(path.join(dir, `${orphan}.corrupt`)), fs.readdirSync(dir));
  // anexo apagado por fora depois de agendar: falha sem enviar
  const h2 = harness();
  h2.sch.load();
  const r = await h2.sch.schedule('acc', { message: h2.msg({ attachments: [{ token: h2.file('x.txt', 'xyz') }] }), sendAt: T0 + 5 * MIN });
  fs.rmSync(path.join(h2.dir, r.value.id, 'a1'));
  await h2.advance(6 * MIN);
  check('anexo apagado por fora: falhou ("Um dos anexos desta mensagem sumiu do disco."), sem enviar', h2.job(r.value.id).state === 'failed' && h2.sends().length === 0 && h2.job(r.value.id).lastError.message.startsWith('Um dos anexos'), h2.job(r.value.id).lastError);
  h.sch.stop();
  h2.sch.stop();
}

// ---------- 8. trava ----------
async function locking() {
  console.log('== 8. trava: Enviar agora × relógio; fila por conta; 2 contas por vez');
  const h = harness();
  h.sch.load();
  let release;
  h.impl.send = () => new Promise((r) => {
    release = () => r({ ok: true, value: {} });
  });
  const { value } = await h.sch.schedule('acc', { message: h.msg(), sendAt: T0 + 3 * MIN });
  const p = h.sch.action('acc', { id: value.id, action: 'sendNow' });
  await h.flush(5);
  await h.advance(5 * MIN); // o relógio passa da hora com o envio manual em curso
  const second = await h.sch.action('acc', { id: value.id, action: 'sendNow' });
  const editMid = await h.sch.action('acc', { id: value.id, action: 'edit' });
  const delMid = await h.sch.action('acc', { id: value.id, action: 'delete' });
  release();
  const r = await p;
  await h.flush();
  check('Enviar agora × relógio: um envio só; outro Enviar agora, Editar e Excluir no meio são recusados ("sendo enviada")', h.sends().length === 1 && !second.ok && !editMid.ok && !delMid.ok && second.error.message === 'Esta mensagem está sendo enviada agora.' && r.ok && r.value.sent, { sends: h.sends().length, second, r });
  h.sch.stop();
  // fila: no máximo 2 contas ao mesmo tempo; a mesma conta espera 2 s depois do fim do envio anterior
  const accounts = { a: { name: 'A' }, b: { name: 'B' }, c: { name: 'C' } };
  const hq = harness({ accounts });
  hq.sch.load();
  const inflight = new Set();
  let maxInflight = 0;
  const pending = [];
  const starts = [];
  const ends = [];
  hq.impl.send = (pp) => new Promise((resolve) => {
    const key = pp.message.messageId;
    inflight.add(key);
    starts.push({ account: pp.account, at: hq.wall });
    maxInflight = Math.max(maxInflight, inflight.size);
    pending.push(() => {
      inflight.delete(key);
      ends.push({ account: pp.account, at: hq.wall });
      resolve({ ok: true, value: {} });
    });
  });
  for (const a of ['a', 'b', 'c']) await hq.sch.schedule(a, { message: hq.msg(), sendAt: T0 + 5 * MIN });
  await hq.sch.schedule('a', { message: hq.msg(), sendAt: T0 + 5 * MIN });
  await hq.advance(5 * MIN + 1000);
  const firstWave = starts.map((x) => x.account);
  for (let i = 0; i < 10 && (pending.length || hq.sch._jobs.size); i++) {
    while (pending.length) pending.shift()();
    await hq.flush();
    await hq.advance(500);
  }
  const aStarts = starts.filter((x) => x.account === 'a');
  const aEnd = ends.find((x) => x.account === 'a');
  check('no máximo 2 contas ao mesmo tempo; a mesma conta espera 2 s depois do envio anterior; todos saem', firstWave.length === 2 && maxInflight === 2 && aStarts.length === 2 && aStarts[1].at - aEnd.at >= 2000 && hq.sends().length === 4 && hq.sch._jobs.size === 0, { firstWave, maxInflight, aStarts, aEnd, total: hq.sends().length });
  hq.sch.stop();
}

// ---------- 9. editor ----------
async function editor() {
  console.log('== 9. editor: edit, restore, viewLoaded, partida com editing, regravar, now, cancelado');
  const h = harness();
  h.sch.load();
  const r = await h.sch.schedule('acc', { message: h.msg({ attachments: [{ token: h.file('p.pdf', 'P') }], subject: 'Original' }), sendAt: T0 + 10 * MIN });
  const id = r.value.id;
  const e = await h.sch.action('acc', { id, action: 'edit' });
  check('edit: estado editing no disco; tokens novos presos ao agendado (24 h); preset com o Message-ID, a assinatura e os anexos', e.ok && h.disk(id).state === 'editing' && e.value.attachments.length === 1 && h.added.some((a) => a.job === id && a.path.startsWith(path.join(h.dir, id))) && e.value.message.messageId === h.disk(id).message.messageId && e.value.sigRev === h.sigRev && e.value.sigBlock.startsWith('-- ') && e.value.canceled === false, e.value);
  await h.advance(15 * MIN);
  check('em edição o relógio não manda, mesmo passada a hora', h.sends().length === 0, h.sends().length);
  const rs = await h.sch.action('acc', { id, action: 'restore' });
  check('restore depois da hora: aguardando você (held "opened": a hora passou no editor, não "mais de um dia"), sem enviar', rs.ok && h.job(id).state === 'held' && h.job(id).heldReason === 'opened' && h.sends().length === 0, h.job(id));
  await h.sch.action('acc', { id, action: 'reschedule', sendAt: h.wall + HOUR });
  await h.sch.action('acc', { id, action: 'edit' });
  await h.sch.action('acc', { id, action: 'restore' });
  check('restore antes da hora: volta a "scheduled"', h.job(id).state === 'scheduled', h.job(id).state);
  // regravar pelo editor (Reagendar): mesmo id, anexo do próprio agendado (token preso a ele), nova hora e texto
  const e2 = await h.sch.action('acc', { id, action: 'edit' });
  const re = await h.sch.schedule('acc', { message: { ...e2.value.message, subject: 'Mudado', attachments: e2.value.attachments.map((a) => ({ token: a.token })) }, sendAt: h.wall + 2 * HOUR, jobId: id, sigRev: e2.value.sigRev });
  check('regravar pelo editor: mesmo id, assunto novo, o anexo dele copiado, assinatura do instantâneo, sem .old', re.ok && re.value.id === id && h.disk(id).message.subject === 'Mudado' && h.disk(id).files.length === 1 && fs.readFileSync(path.join(h.dir, id, 'a1'), 'utf8') === 'P' && h.disk(id).sig.mode === 'snapshot' && h.disk(id).state === 'scheduled' && !fs.existsSync(path.join(h.dir, `${id}.old`)), { re, disk: h.disk(id).state });
  const notEditing = await h.sch.schedule('acc', { message: h.msg(), sendAt: h.wall + HOUR, jobId: id });
  check('regravar um agendado que não está aberto no editor: recusado', !notEditing.ok && notEditing.error.code === 'not-found', notEditing);
  // 'now' do editor: envia na hora
  const e3 = await h.sch.action('acc', { id, action: 'edit' });
  const now = await h.sch.schedule('acc', { message: { ...e3.value.message, attachments: e3.value.attachments.map((a) => ({ token: a.token })) }, sendAt: 'now', jobId: id, sigRev: e3.value.sigRev });
  check('Enviar no editor de um agendado ("now"): regrava e manda já; pronto', now.ok && now.value.sent === true && h.sends().length === 1 && !h.job(id), now);
  // cancelado (Desfazer): fora da lista e do resumo
  const c = await h.sch.schedule('acc', { message: h.msg(), sendAt: h.wall + HOUR });
  await h.sch.action('acc', { id: c.value.id, action: 'cancel' });
  const listed = h.sch.list('acc').value;
  check('Cancelar envio/Desfazer: o agendado fica fora da lista e da contagem enquanto está no editor', listed.list.length === 0 && listed.count === 0 && h.sch.count('acc') === 1, listed);
  // a tela recarregou: o que estava em edição espera a pessoa
  h.sch.viewLoaded('acc');
  check('viewLoaded: o que estava em edição vira "aguardando você" (held edit) e volta à lista', h.job(c.value.id).state === 'held' && h.job(c.value.id).heldReason === 'edit' && h.sch.list('acc').value.list.length === 1, h.job(c.value.id));
  // partida com editing no disco
  const dir = path.join(BASE, `e${++seq}`);
  const ej = rawJob({ state: 'editing', sendAt: T0 + HOUR, canceled: true });
  writeJob(dir, ej);
  const h2 = harness({ root: dir });
  h2.sch.load();
  check('partida com "editing" no disco (o app caiu com o editor aberto): held edit, gravado', h2.job(ej.id).state === 'held' && h2.job(ej.id).heldReason === 'edit' && h2.disk(ej.id).state === 'held', h2.job(ej.id));
  const late = await h2.sch.action('acc', { id: ej.id, action: 'sendNow' });
  check('"Enviar agora" num held edit: sai', late.ok && late.value.sent, late);
  h.sch.stop();
  h2.sch.stop();
}

// ---------- 10. pastas, conta, contagens, App Nap ----------
async function misc() {
  console.log('== 10. pasta do original, conta removida, dueWithin, App Nap');
  const h = harness({ accounts: { acc: { name: 'Conta' }, other: { name: 'Outra' } } });
  h.sch.load();
  const a = await h.sch.schedule('acc', { message: h.msg({ replyTo: { folder: 'Clientes', uid: 5 } }), sendAt: T0 + HOUR });
  const b = await h.sch.schedule('acc', { message: h.msg({ replyTo: { folder: 'Clientes/2026', uid: 9 } }), sendAt: T0 + HOUR });
  h.sch.folderChanged('acc', 'Clientes', 'Projetos');
  h.sch.folderChanged('acc', 'Clientes/2026', null);
  check('pasta do original renomeada: replyTo segue; apagada: sem replyTo (gravado)', h.disk(a.value.id).message.replyTo.folder === 'Projetos' && h.disk(a.value.id).message.replyTo.uid === 5 && h.disk(b.value.id).message.replyTo === null, [h.disk(a.value.id).message.replyTo, h.disk(b.value.id).message.replyTo]);
  check('dueWithin: os que saem nas próximas 24 h (e os em retry/sending)', h.sch.dueWithin(24 * HOUR) === 2 && h.sch.dueWithin(30 * MIN) === 0, [h.sch.dueWithin(24 * HOUR), h.sch.dueWithin(30 * MIN)]);
  // App Nap: segura só perto da hora
  await h.advance(30 * MIN);
  const far = h.blocks;
  await h.advance(29 * MIN);
  const near = h.blocks;
  check('App Nap: não segura longe da hora; segura a 2 min dela', far === 0 && near === 1, { far, near });
  const o = await h.sch.schedule('other', { message: h.msg(), sendAt: T0 + 5 * HOUR });
  // um agendado da conta no disco que não carregou (montado por fora): também sai na remoção
  const stray = rawJob();
  writeJob(h.dir, stray);
  h.sch.removeAccount('acc');
  check('conta removida: os agendados dela saem (também os do disco que não carregaram); a outra conta fica', !fs.existsSync(path.join(h.dir, a.value.id)) && !fs.existsSync(path.join(h.dir, stray.id)) && fs.existsSync(path.join(h.dir, o.value.id)) && h.sch.count('acc') === 0 && h.sch.count('other') === 1, fs.readdirSync(h.dir));
  h.sch.stop();
  check('stop: solta o App Nap e o relógio', h.blocks === 0 && h.timers.length === 0, { blocks: h.blocks, timers: h.timers.length });
  // logs só com códigos e contagens
  const all = [h, ...[]].flatMap((x) => x.logs).join('\n');
  check('logs sem assunto, endereço, nome de pasta nem Message-ID', !/Relatório|ana@exemplo|Clientes|Projetos|@exemplo\.test>/.test(all), all.slice(0, 300));
}

// ---------- 11. versão mais nova e o rescan do smoke ----------
async function newerAndRescan() {
  console.log('== 11. versão mais nova no disco e rescan (smoke)');
  const h = harness();
  const newer = rawJob({ v: 2, futuro: { x: 1 } });
  writeJob(h.dir, newer);
  const newerText = fs.readFileSync(path.join(h.dir, newer.id, 'job.json'), 'utf8');
  h.sch.load();
  await h.flush();
  check('job.json de uma versão mais nova: fica no disco como está, sem carregar, marcar nem avisar', h.sch.count('acc') === 0 && fs.readFileSync(path.join(h.dir, newer.id, 'job.json'), 'utf8') === newerText && !fs.existsSync(path.join(h.dir, newer.id, 'job.json.corrupt')) && h.notes.length === 0 && h.logs.some((l) => /1 de uma versão mais nova/.test(l)), h.logs);
  const a = await h.sch.schedule('acc', { message: h.msg(), sendAt: T0 + HOUR });
  const before = h.job(a.value.id);
  // Escritos à mão depois da partida (o smoke): o rescan lê só os novos, com as regras da partida
  const late = rawJob({ sendAt: T0 - 2 * HOUR });
  const sending = rawJob({ state: 'sending', sendAt: T0 - MIN, attempts: 1, firstTryAt: T0 - MIN, lastAttemptAt: T0 - MIN });
  writeJob(h.dir, late);
  writeJob(h.dir, sending);
  fs.mkdirSync(path.join(h.dir, `${crypto.randomUUID()}.tmp`));
  const added = h.sch.rescan();
  await h.flush();
  check('rescan: só as pastas novas entram (a da memória continua o mesmo objeto; .tmp alheio fica; a versão mais nova fica de fora)', added === 2 && h.job(a.value.id) === before && fs.readdirSync(h.dir).some((n) => n.endsWith('.tmp')) && !h.job(newer.id), { added, same: h.job(a.value.id) === before });
  await h.advance(5000); // um por conta, 2 s entre eles
  const sends = h.sends();
  check('rescan: o atrasado 2 h sai com aviso de atraso; o "sending" é conferido em Enviados (e não reenvia)', sends.length === 1 && sends[0].params.message.messageId === late.message.messageId && h.notes.some((n) => /^Enviado com atraso/.test(n.title)) && h.rpc.some((c) => c.method === 'findSent' && c.params.messageId === sending.message.messageId), { sends: sends.length, notes: h.notes.map((n) => n.title), rpc: h.rpc.map((c) => c.method) });
  h.sch.stop();
  check('rescan depois do stop: nada', h.sch.rescan() === 0);
}

async function queueWait() {
  console.log('== 12. a vez da conta: o que espera o outro sair não guarda o "sem conexão" de antes');
  const h = harness();
  h.sch.load();
  h.state.acc = 'offline';
  const a = await h.sch.schedule('acc', { message: h.msg({ subject: 'Primeiro' }), sendAt: T0 + 3 * MIN });
  const b = await h.sch.schedule('acc', { message: h.msg({ subject: 'Segundo' }), sendAt: T0 + 3 * MIN });
  await h.advance(4 * MIN);
  const offlineWaits = [h.job(a.value.id).wait, h.job(b.value.id).wait];
  check('na hora com a conta fora do ar: os dois esperando conexão, nada sai, App Nap solto', offlineWaits.every((w) => w === 'offline') && h.sends().length === 0 && h.blocks === 0, { offlineWaits, blocks: h.blocks });
  let release = null;
  h.impl.send = () => new Promise((r) => {
    release = () => r({ ok: true, value: {} });
  });
  h.state.acc = 'online';
  h.sch.wake('acc', 'conta online');
  await h.flush();
  const during = { sends: h.sends().length, wait: h.job(b.value.id) && h.job(b.value.id).wait, blocks: h.blocks, chip: ((h.sch.list('acc').value.list.find((j) => j.id === b.value.id)) || {}).wait };
  if (release) release();
  await h.flush();
  await h.advance(500); // o tique logo depois do fim do primeiro (o segundo espera os 2 s da conta)
  const gap = { sends: h.sends().length, wait: h.job(b.value.id) && h.job(b.value.id).wait, blocks: h.blocks };
  check('o segundo, esperando a vez (o primeiro enviando e os 2 s depois), sem o "sem conexão" de antes no chip; App Nap segurado o tempo todo', during.sends === 1 && during.wait === null && during.chip === null && during.blocks === 1 && gap.sends === 1 && gap.wait === null && gap.blocks === 1, { during, gap });
  h.impl.send = null;
  await h.advance(3000);
  check('depois dos 2 s o segundo sai e o App Nap é solto', h.sends().length === 2 && h.sch._jobs.size === 0 && h.blocks === 0, { sends: h.sends().length, left: h.sch._jobs.size, blocks: h.blocks });
  h.sch.stop();
}

// ---------- 13. achados da revisão (etapas 5–7) ----------
async function reviewFixes() {
  console.log('== 13. achados da revisão: laço do relógio, incerto, servidor trocado, vez da conta, avisos, limites, restore');
  // R1: na hora, sem poder sair: o relógio espera os eventos (e o TICK_MAX), não um tique a cada 50 ms
  for (const c of [{ name: 'conta sem conexão', state: 'offline' }, { name: 'sem rede (a conta diz online)', state: 'online', online: false }, { name: 'senha recusada', state: 'auth' }, { name: 'senha só na memória', state: 'password' }]) {
    const h = harness();
    h.sch.load();
    h.state.acc = c.state;
    if (c.online === false) h.online = false;
    await h.sch.schedule('acc', { message: h.msg(), sendAt: T0 + 3 * MIN });
    await h.advance(3 * MIN + 1000);
    const before = h.timerCalls;
    await h.advance(60 * 1000);
    const ticks = h.timerCalls - before;
    check(`R1 ${c.name}: na hora, nada sai e o relógio não vira laço (≤ 3 tiques num minuto)`, h.sends().length === 0 && ticks <= 3, { ticks, sends: h.sends().length });
    h.sch.stop();
  }
  {
    // a vez da conta: o outro enviando (envio pendurado) — o relógio espera o fim dele
    const h = harness();
    h.sch.load();
    let release = null;
    h.impl.send = () => new Promise((r) => {
      release = () => r({ ok: true, value: {} });
    });
    await h.sch.schedule('acc', { message: h.msg(), sendAt: T0 + 3 * MIN });
    await h.sch.schedule('acc', { message: h.msg(), sendAt: T0 + 3 * MIN });
    await h.advance(3 * MIN + 100);
    const before = h.timerCalls;
    await h.advance(2000);
    const ticks = h.timerCalls - before;
    check('R1 a vez da conta (o outro enviando): ≤ 1 tique em 2 s, um envio só', ticks <= 1 && h.sends().length === 1, { ticks, sends: h.sends().length });
    h.impl.send = null;
    if (release) release();
    await h.flush();
    await h.advance(3000);
    check('R1 ... e o segundo sai depois dos 2 s', h.sends().length === 2, h.sends().length);
    h.sch.stop();
  }
  // R10: "Envio não confirmado" não sai de novo sem a confirmação
  {
    const dir = path.join(BASE, `rv${++seq}`);
    const a = rawJob({ state: 'uncertain', sendAt: T0 - HOUR, attempts: 1, lastError: { code: 'canceled', message: 'Não deu para confirmar o envio' } });
    const b = rawJob({ state: 'uncertain', sendAt: T0 - HOUR, attempts: 1, lastError: { code: 'canceled', message: 'Não deu para confirmar o envio' } });
    for (const j of [a, b]) writeJob(dir, j);
    const h = harness({ root: dir });
    h.sch.load();
    await h.flush();
    const r1 = await h.sch.action('acc', { id: a.id, action: 'reschedule', sendAt: h.wall + 5 * MIN });
    const r2 = await h.sch.action('acc', { id: b.id, action: 'sendNow' });
    const e = await h.sch.action('acc', { id: b.id, action: 'edit' });
    const em = (e.ok && e.value.message) || h.msg();
    const viaEditor = await h.sch.schedule('acc', { message: { ...em, attachments: [] }, sendAt: 'now', jobId: b.id });
    const viaEditorLater = await h.sch.schedule('acc', { message: { ...em, attachments: [] }, sendAt: h.wall + HOUR, jobId: b.id });
    await h.advance(10 * MIN);
    check('R10 incerto: Reagendar, Enviar agora e o editor (Enviar/Agendar) sem a confirmação = recusados; nada sai', !r1.ok && r1.error.message.startsWith('O envio anterior') && !r2.ok && !viaEditor.ok && !viaEditorLater.ok && h.sends().length === 0 && e.ok && e.value.uncertain === true, { r1, r2, viaEditor, viaEditorLater, sends: h.sends().length, presetUncertain: e.ok && e.value.uncertain });
    // fechar o editor sem mudar: volta incerto (nunca "scheduled" com a hora passada)
    const rs = await h.sch.action('acc', { id: b.id, action: 'restore' });
    const jb = h.job(b.id) || {};
    check('R10 restore do editor de um incerto: continua incerto, com o erro de antes', rs.ok && jb.state === 'uncertain' && jb.lastError && jb.lastError.code === 'canceled', jb.state);
    const sends0 = h.sends().length;
    const ok1 = await h.sch.action('acc', { id: a.id, action: 'reschedule', sendAt: h.wall + 5 * MIN, anyway: true });
    const e2 = h.job(b.id) ? await h.sch.action('acc', { id: b.id, action: 'edit' }) : { ok: false };
    const ok2 = e2.ok ? await h.sch.schedule('acc', { message: { ...e2.value.message, attachments: [] }, sendAt: 'now', jobId: b.id, anyway: true }) : e2;
    await h.advance(6 * MIN);
    check('R10 com a confirmação (anyway): Reagendar e o editor passam; cada um sai uma vez', sends0 === 0 && ok1.ok && ok2.ok && ok2.value.sent === true && h.sends().length === 2, { ok1, ok2, sends: h.sends().length });
    h.sch.stop();
  }
  // R2: 'sending' no disco (queda no meio) e o servidor da conta mudou antes de conferir: não confere nem reenvia
  {
    const dir = path.join(BASE, `rv${++seq}`);
    const job = rawJob({ state: 'sending', serverKey: 'k-velho', attempts: 1, firstTryAt: T0 - 2 * MIN, lastAttemptAt: T0 - 2 * MIN });
    writeJob(dir, job);
    const h = harness({ root: dir });
    h.impl.findSent = () => ({ ok: true, value: { found: false, sentSaved: true } });
    h.sch.load();
    await h.flush();
    await h.advance(5000);
    check('R2 servidor trocado (partida, sending): "Envio não confirmado", sem conferir nem reenviar', !!h.job(job.id) && h.job(job.id).state === 'uncertain' && h.sends().length === 0 && !h.rpc.some((c) => c.method === 'findSent') && h.notes.some((n) => n.body.startsWith('Não deu para confirmar o envio')), { state: h.job(job.id) && h.job(job.id).state, rpc: h.rpc.map((c) => c.method) });
    h.sch.stop();
    // ao vivo: o envio voltou canceled com a conta offline; a conta muda de servidor antes de voltar
    const h2 = harness();
    h2.sch.load();
    h2.impl.send = () => ({ ok: false, error: { code: 'canceled', message: 'Tempo esgotado.' } });
    h2.impl.findSent = () => ({ ok: true, value: { found: false, sentSaved: true } });
    const L = await h2.sch.schedule('acc', { message: h2.msg(), sendAt: T0 + 3 * MIN });
    h2.state.acc = 'online';
    const realSend = h2.impl.send;
    h2.impl.send = (p) => {
      h2.state.acc = 'offline'; // caiu no meio
      return realSend(p);
    };
    await h2.advance(3 * MIN + 1000);
    h2.impl.send = null;
    h2.serverKeys.acc = 'k-novo';
    h2.state.acc = 'online';
    h2.sch.wake('acc', 'conta online');
    await h2.flush();
    await h2.advance(70 * 1000);
    check('R2 servidor trocado (ao vivo, esperando conferir): "Envio não confirmado", sem reenviar pela conta nova', h2.sends().length === 1 && h2.job(L.value.id) && h2.job(L.value.id).state === 'uncertain' && !h2.rpc.some((c) => c.method === 'findSent'), { sends: h2.sends().length, state: h2.job(L.value.id) && h2.job(L.value.id).state, rpc: h2.rpc.map((c) => c.method) });
    h2.sch.stop();
  }
  // R3: "Conferir em Enviados" não solta a vez da conta
  {
    const dir = path.join(BASE, `rv${++seq}`);
    const unc = rawJob({ state: 'uncertain', sendAt: T0 - HOUR, attempts: 1, lastError: { code: 'canceled', message: 'x' } });
    writeJob(dir, unc);
    const h = harness({ root: dir });
    h.sch.load();
    let inFlight = 0;
    let max = 0;
    const releases = [];
    h.impl.send = () => {
      inFlight++;
      max = Math.max(max, inFlight);
      return new Promise((r) => releases.push(() => {
        inFlight--;
        r({ ok: true, value: {} });
      }));
    };
    await h.sch.schedule('acc', { message: h.msg(), sendAt: T0 + 3 * MIN });
    await h.sch.schedule('acc', { message: h.msg(), sendAt: T0 + 3 * MIN });
    await h.advance(3 * MIN + 100);
    const chk = await h.sch.action('acc', { id: unc.id, action: 'check' });
    await h.advance(5000);
    check('R3 "Conferir em Enviados" com outro da conta enviando: a vez continua dele (nunca dois envios da conta juntos)', chk.ok && max === 1 && h.sends().length === 1, { max, sends: h.sends().length });
    while (releases.length) releases.shift()();
    await h.flush();
    await h.advance(5000);
    while (releases.length) releases.shift()();
    await h.flush();
    check('R3 ... e o segundo sai depois, um de cada vez', h.sends().length === 2 && max === 1, { max, sends: h.sends().length });
    h.sch.stop();
  }
  // R4: 'sending' interrompido esperando conferir, com a conta parada: excluir e editar funcionam
  {
    const dir = path.join(BASE, `rv${++seq}`);
    const j1 = rawJob({ state: 'sending', attempts: 1, firstTryAt: T0 - 2 * MIN, lastAttemptAt: T0 - 2 * MIN });
    const j2 = rawJob({ state: 'sending', attempts: 1, firstTryAt: T0 - 2 * MIN, lastAttemptAt: T0 - 2 * MIN });
    for (const j of [j1, j2]) writeJob(dir, j);
    const h = harness({ root: dir });
    h.state.acc = 'auth';
    h.sch.load();
    await h.flush();
    const now = await h.sch.action('acc', { id: j1.id, action: 'sendNow' });
    const del = await h.sch.action('acc', { id: j1.id, action: 'delete' });
    const ed = await h.sch.action('acc', { id: j2.id, action: 'edit' });
    const rs = await h.sch.action('acc', { id: j2.id, action: 'restore' });
    check('R4 sending interrompido: "Enviar agora" recusado (falta conferir), Excluir sai, Editar abre e fechar volta "Envio não confirmado"', !now.ok && now.error.message.startsWith('Ainda não deu para conferir') && del.ok && !h.job(j1.id) && ed.ok && ed.value.uncertain === true && rs.ok && !!h.job(j2.id) && h.job(j2.id).state === 'uncertain' && h.sends().length === 0, { now, del: del.ok, ed: ed.ok && ed.value.uncertain, state: h.job(j2.id) && h.job(j2.id).state });
    h.sch.stop();
  }
  // R6 e T4 s2: a falha avisa (também com a conta silenciada) e volta a avisar depois de reagendar
  {
    const h = harness();
    h.sch.load();
    h.accounts.acc.muted = true;
    h.impl.send = () => ({ ok: false, error: { code: 'invalid', message: 'Endereço recusado pelo servidor.' } });
    const J = await h.sch.schedule('acc', { message: h.msg(), sendAt: T0 + 3 * MIN });
    await h.advance(3 * MIN + 1000);
    const n1 = h.notes.filter((n) => n.title.startsWith('E-mail agendado não saiu')).length;
    await h.sch.action('acc', { id: J.value.id, action: 'reschedule', sendAt: h.wall + 5 * MIN });
    await h.advance(6 * MIN);
    const n2 = h.notes.filter((n) => n.title.startsWith('E-mail agendado não saiu')).length;
    check('R6/T4 falha avisa com a conta silenciada; reagendado e falhou de novo = avisa de novo', n1 === 1 && n2 === 2 && h.job(J.value.id).state === 'failed', { n1, n2, notes: h.notes });
    h.sch.stop();
  }
  // R7: conta removida enquanto o encaminhar copiava; R8: texto grande demais; FWD: 100 anexos com os do original
  {
    const h = harness();
    h.sch.load();
    h.impl.stageForward = (p) => {
      fs.writeFileSync(path.join(p.dir, `a${p.first}`), 'ORIGINAL');
      delete h.accounts.acc; // a pessoa removeu a conta no meio
      return { ok: true, value: { files: [{ file: `a${p.first}`, filename: 'original.pdf', size: 8, contentType: 'application/pdf' }] } };
    };
    const fw = await h.sch.schedule('acc', { message: h.msg({ forward: { folder: 'INBOX', uid: 7 } }), sendAt: T0 + HOUR });
    check('R7 conta removida durante o encaminhar: not-found e nada no disco nem na memória', !fw.ok && fw.error.code === 'not-found' && fs.readdirSync(h.dir).length === 0 && h.sch._jobs.size === 0, { fw, dir: fs.readdirSync(h.dir) });
    h.accounts.acc = { name: 'Conta', muted: false };
    const big = await h.sch.schedule('acc', { message: h.msg({ text: '漢'.repeat(1500000) }), sendAt: T0 + HOUR });
    const fits = await h.sch.schedule('acc', { message: h.msg({ text: '漢'.repeat(1000000) }), sendAt: T0 + HOUR });
    const fitsSize = fits.ok ? fs.statSync(path.join(h.dir, fits.value.id, 'job.json')).size : 0;
    check('R8 texto que passaria do job.json lido na partida (4 MB): recusado com texto claro; o que cabe é lido de volta', !big.ok && big.error.code === 'too-large' && big.error.message.startsWith('O texto é grande demais') && fits.ok && fitsSize <= 4 * 1024 * 1024, { big: big.error, fitsSize });
    h.impl.stageForward = (p) => {
      const files = [];
      for (let i = 0; i < 60; i++) {
        fs.writeFileSync(path.join(p.dir, `a${p.first + i}`), 'x');
        files.push({ file: `a${p.first + i}`, filename: `o${i}.txt`, size: 1 });
      }
      return { ok: true, value: { files } };
    };
    const mine = Array.from({ length: 30 }, (_, i) => ({ token: h.file(`m${i}.txt`, 'y') }));
    const ok90 = await h.sch.schedule('acc', { message: h.msg({ attachments: mine, forward: { folder: 'INBOX', uid: 9 } }), sendAt: T0 + HOUR });
    const more = Array.from({ length: 45 }, (_, i) => ({ token: h.file(`n${i}.txt`, 'y') }));
    const over = await h.sch.schedule('acc', { message: h.msg({ attachments: more, forward: { folder: 'INBOX', uid: 9 } }), sendAt: T0 + HOUR });
    check('FWD encaminhar com 30 + 60 do original (90) passa; 45 + 60 (105) = "No máximo 100 anexos…", sem pasta', ok90.ok && h.disk(ok90.value.id).files.length === 90 && !over.ok && over.error.message.startsWith('No máximo 100 anexos') && !fs.readdirSync(h.dir).some((n) => n.endsWith('.tmp')), { ok90: ok90.ok || ok90.error, over: over.error });
    h.sch.stop();
  }
  // S10 e R5: "Enviar agora" devolve os recusados e a assinatura que não foi; o aviso do relógio também
  {
    const h = harness();
    h.sch.load();
    h.impl.send = () => ({ ok: true, value: { accepted: 1, rejected: ['naoexiste@exemplo.test'] } });
    const J = await h.sch.schedule('acc', { message: h.msg(), sendAt: T0 + HOUR, sigRev: 'old000-ffffff' });
    const r = await h.sch.action('acc', { id: J.value.id, action: 'sendNow' });
    check('S10 "Enviar agora": devolve rejected e signature skipped', r.ok && r.value.sent === true && JSON.stringify(r.value.rejected) === '["naoexiste@exemplo.test"]' && r.value.signature === 'skipped', r);
    h.accounts.acc.muted = true;
    await h.sch.schedule('acc', { message: h.msg(), sendAt: h.wall + 3 * MIN });
    await h.advance(3 * MIN + 1000);
    const note = h.notes.find((n) => n.title === 'E-mail agendado enviado com recusas · Conta');
    check('S10 pelo relógio com recusas: avisa mesmo silenciada, com a contagem', !!note && /O servidor recusou 1 destinatário/.test(note.body), h.notes);
    h.accounts.acc.muted = false;
    h.impl.send = null;
    // R5: atraso por falta de conexão com o app aberto não diz "o Palette estava fechado"
    h.state.acc = 'offline';
    await h.sch.schedule('acc', { message: h.msg(), sendAt: h.wall + 3 * MIN });
    await h.advance(13 * MIN);
    h.state.acc = 'online';
    h.sch.wake('acc', 'conta online');
    await h.flush();
    await h.advance(3000);
    const late = h.notes.find((n) => n.title === 'Enviado com atraso · Conta');
    check('R5 atraso sem conexão (app aberto): "não havia conexão", nunca "o Palette estava fechado"', !!late && /não havia conexão com o servidor/.test(late.body) && !/estava fechado/.test(late.body), late);
    h.sch.stop();
    const dir = path.join(BASE, `rv${++seq}`);
    const old = rawJob({ sendAt: T0 - 2 * HOUR });
    writeJob(dir, old);
    const h2 = harness({ root: dir });
    h2.sch.load();
    await h2.flush();
    await h2.advance(3000);
    const late2 = h2.notes.find((n) => n.title === 'Enviado com atraso · Conta');
    check('R5 atrasado da partida: "o Palette estava fechado"', !!late2 && /o Palette estava fechado/.test(late2.body), late2);
    h2.sch.stop();
  }
  // T3: restore devolve incerto, falhou, retry (com nextTry) e held como estavam, sem enviar
  {
    const dir = path.join(BASE, `rv${++seq}`);
    const err = { code: 'invalid', message: 'Endereço recusado pelo servidor.' };
    const cases = [
      rawJob({ state: 'uncertain', sendAt: T0 - HOUR, attempts: 1, lastError: { code: 'canceled', message: 'Não deu para confirmar o envio' } }),
      rawJob({ state: 'failed', sendAt: T0 - HOUR, attempts: 1, lastError: err }),
      rawJob({ state: 'retry', sendAt: T0 - HOUR, attempts: 2, firstTryAt: T0 - HOUR, lastAttemptAt: T0 - MIN, nextTry: T0 + 30 * MIN, lastError: { code: 'offline', message: 'x' } }),
      rawJob({ state: 'held', heldReason: 'server', sendAt: T0 - HOUR }),
    ];
    for (const j of cases) writeJob(dir, j);
    const h = harness({ root: dir });
    h.sch.load();
    await h.flush();
    const out = [];
    for (const j of cases) {
      await h.sch.action('acc', { id: j.id, action: 'edit' });
      await h.sch.action('acc', { id: j.id, action: 'restore' });
      const x = h.job(j.id);
      out.push({ state: x.state, nextTry: x.nextTry, heldReason: x.heldReason, code: x.lastError && x.lastError.code });
    }
    await h.advance(10 * MIN);
    const ok = out[0].state === 'uncertain' && out[0].code === 'canceled' && out[1].state === 'failed' && out[1].code === 'invalid' && out[2].state === 'retry' && out[2].nextTry === T0 + 30 * MIN && out[3].state === 'held' && out[3].heldReason === 'server';
    check('T3 restore: incerto, falhou, retry (com o nextTry) e held voltam como estavam; nada sai antes da hora deles', ok && h.sends().length === 0, { out, sends: h.sends().length });
    h.sch.stop();
  }
  // T5: regravar pelo editor reusa o instantâneo da assinatura, mesmo com a versão apagada da conta
  {
    const h = harness();
    h.sch.load();
    const R1 = h.sigRev;
    const J = await h.sch.schedule('acc', { message: h.msg(), sendAt: T0 + HOUR, sigRev: R1 });
    h.sigRev = 'new111-222222'; // a conta trocou para "Só texto" ou outra imagem: a R1 sumiu
    const e = await h.sch.action('acc', { id: J.value.id, action: 'edit' });
    const re = e.ok ? await h.sch.schedule('acc', { message: { ...e.value.message, text: 'Mudado', attachments: [] }, sendAt: h.wall + 2 * HOUR, jobId: J.value.id, sigRev: e.value.sigRev }) : e;
    const sig = h.disk(J.value.id).sig;
    await h.sch.action('acc', { id: J.value.id, action: 'sendNow' });
    const sent = h.sends()[0];
    check('T5 regravar pelo editor com a versão da assinatura apagada: o instantâneo do agendado vale (sai com a imagem)', re.ok && e.value.sigRev === R1 && sig.mode === 'snapshot' && sig.rev === R1 && !!sent && sent.params.message.signature && sent.params.message.signature.rev === R1, { sig, sentSig: sent && sent.params.message.signature && sent.params.message.signature.rev });
    h.sch.stop();
  }
  // T4: s3 "Enviar agora" sem conexão sai quando a conta volta; s4 dueWithin conta retry/sending; s5 retry de 25 h
  {
    const dir = path.join(BASE, `rv${++seq}`);
    const held = rawJob({ state: 'held', heldReason: 'late', sendAt: T0 - 30 * HOUR });
    const stale = rawJob({ state: 'retry', sendAt: T0 - 26 * HOUR, attempts: 3, firstTryAt: T0 - 26 * HOUR, lastAttemptAt: T0 - 25 * HOUR, nextTry: null, lastError: { code: 'offline', message: 'x' } });
    for (const j of [held, stale]) writeJob(dir, j);
    const h = harness({ root: dir });
    h.state.acc = 'offline';
    h.sch.load();
    await h.flush();
    const q = await h.sch.action('acc', { id: held.id, action: 'sendNow' });
    await h.advance(2 * MIN);
    const waiting = { state: h.job(held.id).state, sends: h.sends().length };
    h.state.acc = 'online';
    h.sch.wake('acc', 'conta online');
    await h.flush();
    await h.advance(3000);
    check('T4 s3 "Enviar agora" sem conexão: queued, espera (retry) e sai uma vez quando a conta volta', q.ok && q.value.queued === true && waiting.state === 'retry' && waiting.sends === 0 && !h.job(held.id) && h.sends().filter((s) => s.params.message.messageId === held.message.messageId).length === 1, { q, waiting });
    check('T4 s5 retry parado há 25 h (o app fechado): espera a pessoa (held late), não sai sozinho', h.job(stale.id) && h.job(stale.id).state === 'held' && h.job(stale.id).heldReason === 'late' && !h.sends().some((s) => s.params.message.messageId === stale.message.messageId), h.job(stale.id));
    h.sch.stop();
    const dir2 = path.join(BASE, `rv${++seq}`);
    const rj = rawJob({ state: 'retry', sendAt: T0 + 48 * HOUR, attempts: 1, firstTryAt: T0 - MIN, lastAttemptAt: T0 - MIN, nextTry: T0 + 5 * MIN });
    writeJob(dir2, rj);
    const h2 = harness({ root: dir2 });
    h2.state.acc = 'offline';
    h2.sch.load();
    await h2.sch.schedule('acc', { message: h2.msg(), sendAt: T0 + 48 * HOUR });
    check('T4 s4 dueWithin(24 h) conta o retry (fora a hora marcada dele) e não o de daqui a 48 h', h2.sch.dueWithin(24 * HOUR) === 1, h2.sch.dueWithin(24 * HOUR));
    h2.sch.stop();
  }
  // T7: o aviso ao sair (main.js chama quitWarnCount)
  {
    const q = (extra) => (typeof SCHED.quitWarnCount === 'function' ? SCHED.quitWarnCount({ now: T0, setting: undefined, hasWindow: true, due: () => 2, ...extra }) : null);
    const table = {
      normal: q({}),
      smoke: q({ smoke: true }),
      updater: q({ installing: true }),
      desligando: q({ shutdown: true }),
      sessaoTerminando: q({ sessionEndingAt: T0 - 30 * 1000 }),
      sessaoAntiga: q({ sessionEndingAt: T0 - 5 * MIN }),
      naoPerguntar: q({ setting: false }),
      semJanela: q({ hasWindow: false }),
      nenhum: q({ due: () => 0 }),
      erro: q({ due: () => {
        throw new Error('x');
      } }),
    };
    check('T7 quitWarnCount: avisa só fora do smoke, do updater, do desligamento e da sessão terminando, com janela, sem "Não perguntar" e com agendado', table.normal === 2 && table.smoke === 0 && table.updater === 0 && table.desligando === 0 && table.sessaoTerminando === 0 && table.sessaoAntiga === 2 && table.naoPerguntar === 0 && table.semJanela === 0 && table.nenhum === 0 && table.erro === 0, table);
  }
}

// ---------- 14. outra versão usou o perfil (revisão final da 1.6.0) ----------
async function otherVersionCase() {
  console.log('== 14. outra versão (1.5.x) usou o perfil depois: os atrasados esperam a pessoa');
  const dir = path.join(BASE, `v${++seq}`);
  const late = rawJob({ sendAt: T0 - 2 * HOUR });
  const retry = rawJob({ sendAt: T0 - 3 * HOUR, state: 'retry', attempts: 1, retries: 1, firstTryAt: T0 - 3 * HOUR, lastAttemptAt: T0 - 3 * HOUR, nextTry: T0 - HOUR, lastError: { code: 'connect', message: 'x' } });
  const later = rawJob({ sendAt: T0 + 2 * HOUR });
  for (const j of [late, retry, later]) writeJob(dir, j);
  const h = harness({ root: dir, otherVersion: true });
  h.sch.load();
  await h.flush();
  await h.advance(5 * 1000);
  check('atrasado e em recuo: esperam a pessoa (held version, gravado), sem enviar; o aviso diz o motivo', h.job(late.id).state === 'held' && h.job(late.id).heldReason === 'version' && h.disk(late.id).heldReason === 'version' && h.job(retry.id).state === 'held' && h.job(retry.id).heldReason === 'version' && h.sends().length === 0 && h.notes.some((n) => n.body.startsWith('O horário passou enquanto outra versão')), { late: h.job(late.id), notes: h.notes });
  check('o que ainda não chegou na hora continua agendado e sai na hora', h.job(later.id).state === 'scheduled', h.job(later.id));
  await h.advance(2 * HOUR + 10 * 1000);
  check('... e sai na hora (a outra versão só vale para o que já tinha passado na partida)', !h.job(later.id) && h.sends().length === 1, h.sends().length);
  const s = await h.sch.action('acc', { id: late.id, action: 'sendNow' });
  check('"Enviar agora" no que espera: sai', s.ok && s.value.sent === true && !h.job(late.id), s);
  check('log só com o motivo', h.logs.some((l) => /esperando você motivo=version/.test(l)) && !h.logs.some((l) => /ana@|Ana/.test(l)), h.logs.filter((l) => /version/.test(l)));
  h.sch.stop();
  // Sem a outra versão (o normal): o de 2 h sai com atraso
  const dir2 = path.join(BASE, `v${++seq}`);
  const late2 = rawJob({ sendAt: T0 - 2 * HOUR });
  writeJob(dir2, late2);
  const h2 = harness({ root: dir2 });
  h2.sch.load();
  await h2.flush();
  await h2.advance(5 * 1000);
  check('controle: sem a outra versão, o atrasado de 2 h sai', !h2.job(late2.id) && h2.sends().length === 1);
  h2.sch.stop();
}

async function otherVersionSending() {
  console.log('== 15. queda no meio do envio e outra versão no meio: confere, mas não reenvia sozinho');
  for (const [label, find, expect] of [['achou em Enviados', { found: true, sentSaved: true }, 'done'], ['não está (servidor grava a cópia)', { found: false, sentSaved: true }, 'uncertain']]) {
    const dir = path.join(BASE, `w${++seq}`);
    const job = rawJob({ state: 'sending', attempts: 1, firstTryAt: T0 - 2 * MIN, lastAttemptAt: T0 - 2 * MIN });
    writeJob(dir, job);
    const h = harness({ root: dir, otherVersion: true });
    h.impl.findSent = () => ({ ok: true, value: find });
    h.sch.load();
    await h.flush();
    await h.advance(5 * 1000);
    const state = h.job(job.id) ? h.job(job.id).state : 'done';
    const disk = state === 'done' ? null : h.disk(job.id);
    check(`'sending' na partida com outra versão × ${label}: ${expect}, sem reenviar${expect === 'uncertain' ? ' ("Envio não confirmado", reenvio gasto gravado)' : ''}`, state === expect && h.sends().length === 0 && h.rpc.some((c) => c.method === 'findSent') && (expect !== 'uncertain' || (disk.resent === 1 && h.notes.some((n) => n.body.startsWith('Não deu para confirmar o envio')))), { state, sends: h.sends().length, resent: disk && disk.resent, notes: h.notes });
    h.sch.stop();
    if (expect !== 'uncertain') continue;
    // A partida seguinte (sem a outra versão): continua sem reenviar sozinho
    const h2 = harness({ root: dir });
    h2.impl.findSent = () => ({ ok: true, value: find });
    h2.sch.load();
    await h2.flush();
    await h2.advance(5 * 1000);
    check('... e na partida seguinte, já sem a outra versão: continua "Envio não confirmado", sem reenviar', h2.job(job.id) && h2.job(job.id).state === 'uncertain' && h2.sends().length === 0, { state: h2.job(job.id) && h2.job(job.id).state, sends: h2.sends().length });
    h2.sch.stop();
  }
  // Controle: sem a outra versão, o 'sending' que não está em Enviados (servidor que grava a cópia) sai de novo uma vez
  const dir = path.join(BASE, `w${++seq}`);
  const job = rawJob({ state: 'sending', attempts: 1, firstTryAt: T0 - 2 * MIN, lastAttemptAt: T0 - 2 * MIN });
  writeJob(dir, job);
  const h = harness({ root: dir });
  h.impl.findSent = () => ({ ok: true, value: { found: false, sentSaved: true } });
  h.sch.load();
  await h.flush();
  await h.advance(5 * 1000);
  check('controle: sem a outra versão, reenvia uma vez com o mesmo Message-ID', !h.job(job.id) && h.sends().length === 1 && h.sends()[0].params.message.messageId === job.message.messageId, { sends: h.sends().length });
  h.sch.stop();
}

// ---------- 16. a resposta agendada × a conta que muda de servidor ou de usuário (1.7) ----------
async function staleReply() {
  console.log('== 16. resposta agendada × conta trocada de servidor/usuário: o original da caixa de antes não vai');
  const REF = { folder: 'INBOX', uid: 7 };
  const NEW_KEY = 'k-novo';
  /** Agenda uma resposta para daqui a `lead`; devolve o agendador e o id. */
  const start = async (lead = 10 * MIN) => {
    const h = harness();
    h.sch.load();
    const r = await h.sch.schedule('acc', { message: h.msg({ subject: 'Re: S', inReplyTo: '<m7@x>', references: ['<m7@x>'], replyTo: { ...REF } }), sendAt: T0 + lead });
    return { h, id: r.value.id };
  };
  const held = (h, id) => (h.job(id) ? `${h.job(id).state}/${h.job(id).heldReason}` : 'fora');
  const sent = (h) => h.sends().map((c) => c.params.message);
  /** Saiu um envio só, sem o replyTo e com o In-Reply-To da resposta. */
  const clean = (list) => list.length === 1 && list[0].replyTo === null && list[0].inReplyTo === '<m7@x>';
  // (a) a hora passa com a conta trocada (espera a pessoa) e "Enviar agora"
  let { h, id } = await start();
  h.serverKeys.acc = NEW_KEY;
  await h.advance(11 * MIN);
  let was = held(h, id);
  let r = await h.sch.action('acc', { id, action: 'sendNow' });
  check('16a: "Enviar agora" do que esperava por servidor trocado: sai sem o replyTo da caixa de antes, com o In-Reply-To', was === 'held/server' && r.ok && clean(sent(h)), { was, r, sent: sent(h) });
  h.sch.stop();
  // (b) o mesmo com a conta sem conexão: entra na fila, é gravado sem o replyTo e sai quando a conta volta
  ({ h, id } = await start());
  h.serverKeys.acc = NEW_KEY;
  await h.advance(11 * MIN);
  h.state.acc = 'offline';
  r = await h.sch.action('acc', { id, action: 'sendNow' });
  let disk = h.disk(id);
  h.state.acc = 'online';
  h.sch.wake('acc', 'conta online');
  await h.advance(MIN);
  check('16b: "Enviar agora" sem conexão: gravado sem o replyTo, com o servidor novo, e sai assim quando a conta volta', r.ok && r.value.queued === true && disk.message.replyTo === null && disk.serverKey === NEW_KEY && clean(sent(h)), { r, disk: { replyTo: disk.message.replyTo, key: disk.serverKey }, sent: sent(h) });
  h.sch.stop();
  // (c) Reagendar no leitor: o envio automático de depois
  ({ h, id } = await start());
  h.serverKeys.acc = NEW_KEY;
  await h.advance(11 * MIN);
  r = await h.sch.action('acc', { id, action: 'reschedule', sendAt: h.wall + 30 * MIN });
  disk = h.disk(id);
  await h.advance(31 * MIN);
  check('16c: Reagendar depois da troca: gravado sem o replyTo e o envio automático sai sem ele', r.ok && disk.message.replyTo === null && disk.serverKey === NEW_KEY && clean(sent(h)), { r: r.ok, disk: { replyTo: disk.message.replyTo, key: disk.serverKey }, sent: sent(h) });
  h.sch.stop();
  // (d) Editar depois da troca: o editor já recebe sem o replyTo; e o que a tela mandasse não seria gravado
  ({ h, id } = await start(60 * MIN));
  h.serverKeys.acc = NEW_KEY;
  const e = await h.sch.action('acc', { id, action: 'edit' });
  r = await h.sch.schedule('acc', { message: { ...e.value.message, replyTo: { ...REF }, attachments: [], forward: null }, sendAt: h.wall + 30 * MIN, jobId: id, sigRev: e.value.sigRev });
  disk = h.disk(id);
  await h.advance(31 * MIN);
  check('16d: Editar depois da troca: o editor recebe sem o replyTo (e continua resposta), e o regravado e o envio também', e.ok && e.value.message.replyTo === null && e.value.kind === 'reply' && r.ok && disk.message.replyTo === null && clean(sent(h)), { pre: e.value && e.value.message.replyTo, kind: e.value && e.value.kind, r: r.ok, disk: disk.message.replyTo, sent: sent(h) });
  h.sch.stop();
  // (e) Editar, a conta troca com o editor aberto, fechar (×): espera a pessoa na hora; "Enviar agora"
  ({ h, id } = await start());
  await h.sch.action('acc', { id, action: 'edit' });
  h.serverKeys.acc = NEW_KEY;
  await h.sch.action('acc', { id, action: 'restore' });
  await h.advance(11 * MIN);
  was = held(h, id);
  r = await h.sch.action('acc', { id, action: 'sendNow' });
  check('16e: a troca com o editor aberto e o ×: "Enviar agora" depois sai sem o replyTo', was === 'held/server' && r.ok && clean(sent(h)), { was, r, sent: sent(h) });
  h.sch.stop();
  // Controles: sem troca, o replyTo vai (na hora e no Reagendar); com a troca e ninguém mexendo, nada sai
  ({ h, id } = await start());
  await h.advance(11 * MIN);
  check('16f (controle): sem troca, sai na hora com o replyTo', sent(h).length === 1 && JSON.stringify(sent(h)[0].replyTo) === JSON.stringify(REF), { sent: sent(h) });
  h.sch.stop();
  ({ h, id } = await start());
  const e2 = await h.sch.action('acc', { id, action: 'edit' });
  await h.sch.action('acc', { id, action: 'restore' });
  r = await h.sch.action('acc', { id, action: 'reschedule', sendAt: h.wall + 30 * MIN });
  await h.advance(31 * MIN);
  check('16g (controle): sem troca, Editar, × e Reagendar mantêm o replyTo', JSON.stringify(e2.value.message.replyTo) === JSON.stringify(REF) && r.ok && sent(h).length === 1 && JSON.stringify(sent(h)[0].replyTo) === JSON.stringify(REF), { pre: e2.value.message.replyTo, sent: sent(h) });
  h.sch.stop();
  ({ h, id } = await start());
  h.serverKeys.acc = NEW_KEY;
  await h.advance(60 * MIN);
  check('16h (controle): a troca sem ninguém mexer: espera a pessoa e nada sai', held(h, id) === 'held/server' && sent(h).length === 0, { was: held(h, id), sent: sent(h).length });
  h.sch.stop();
}

// ---------- 17. a conta que muda de servidor ou de usuário durante as cópias do agendar (1.7.1) ----------
async function changedWhileCopying() {
  console.log('== 17. a conta muda enquanto o agendar copia os anexos: a resposta não leva o original da caixa de antes; o encaminhar é recusado');
  const REF = { folder: 'INBOX', uid: 7 };
  const NEW_KEY = 'k-novo';
  const fsp = require('node:fs/promises');
  const realCopy = fsp.copyFile;
  /** Roda fn com a conta mudando dentro da cópia do anexo (depois de o agendar ter lido o pedido). */
  const swapInCopy = async (h, fn) => {
    let copies = 0;
    fsp.copyFile = async (...args) => {
      copies++;
      h.serverKeys.acc = NEW_KEY;
      return realCopy(...args);
    };
    try {
      return { r: await fn(), copies };
    } finally {
      fsp.copyFile = realCopy;
    }
  };
  const reply = (h, extra = {}) => h.msg({ subject: 'Re: S', inReplyTo: '<m7@x>', references: ['<m7@x>'], replyTo: { ...REF }, attachments: [{ token: h.file('a.txt') }], ...extra });
  const sent = (h) => h.sends().map((c) => c.params.message);
  const held = (h, id) => (h.job(id) ? `${h.job(id).state}/${h.job(id).heldReason}` : 'fora');
  const start = () => {
    const h = harness();
    h.sch.load();
    return h;
  };
  // (a) resposta nova com anexo
  let h = start();
  let { r, copies } = await swapInCopy(h, () => h.sch.schedule('acc', { message: reply(h), sendAt: T0 + 10 * MIN }));
  let id = r.ok ? r.value.id : null;
  const key = r.ok ? h.disk(id).serverKey : null;
  await h.advance(11 * MIN);
  const was = held(h, id);
  const auto = sent(h).length;
  let s = await h.sch.action('acc', { id, action: 'sendNow' });
  let list = sent(h);
  check('17a: resposta com anexo e a conta mudando na cópia: guarda o servidor de antes, espera a pessoa na hora e sai sem o replyTo', copies === 1 && r.ok && key === 'k-acc' && was === 'held/server' && auto === 0 && s.ok && list.length === 1 && list[0].replyTo === null && list[0].inReplyTo === '<m7@x>', { copies, r, key, was, auto, list });
  h.sch.stop();
  // (b) regravar pelo editor (jobId), para depois e para já
  for (const [n, sendAt] of [['b', T0 + 20 * MIN], ['c', 'now']]) {
    h = start();
    const first = await h.sch.schedule('acc', { message: reply(h, { attachments: [] }), sendAt: T0 + 10 * MIN });
    id = first.value.id;
    await h.sch.action('acc', { id, action: 'edit' });
    ({ r, copies } = await swapInCopy(h, () => h.sch.schedule('acc', { message: reply(h), sendAt, jobId: id })));
    const kept = sendAt === 'now' ? null : h.disk(id).serverKey;
    await h.advance(21 * MIN);
    if (sendAt !== 'now') s = await h.sch.action('acc', { id, action: 'sendNow' });
    list = sent(h);
    check(`17${n}: regravar pelo editor ${sendAt === 'now' ? 'e enviar já' : 'para depois'} com a conta mudando na cópia: sai uma vez, sem o replyTo e com o In-Reply-To`, copies === 1 && r.ok && (sendAt === 'now' || kept === 'k-acc') && list.length === 1 && list[0].replyTo === null && list[0].inReplyTo === '<m7@x>', { copies, r, kept, list });
    h.sch.stop();
  }
  // (d) encaminhar: a conta muda na cópia do anexo da pessoa (antes do original) ou durante a cópia do original
  const forward = (x, attachments) => x.msg({ attachments, forward: { ...REF } });
  const refused = (x, res) => !res.ok && res.error.code === 'canceled' && /^A conta mudou de servidor ou de usuário/.test(res.error.message) && fs.readdirSync(x.dir).length === 0 && x.sch._jobs.size === 0;
  h = start();
  h.impl.stageForward = (p) => {
    fs.writeFileSync(path.join(p.dir, `a${p.first}`), 'OUTRA');
    return { ok: true, value: { files: [{ file: `a${p.first}`, filename: 'outra.pdf', size: 5 }] } };
  };
  ({ r, copies } = await swapInCopy(h, () => h.sch.schedule('acc', { message: forward(h, [{ token: h.file('a.txt') }]), sendAt: T0 + 10 * MIN })));
  check('17d: encaminhar e a conta mudando antes da cópia do original: recusado, o motor nem é chamado e nada fica no disco', copies === 1 && refused(h, r) && !h.rpc.some((c) => c.method === 'stageForward'), { r, dir: fs.readdirSync(h.dir) });
  h.sch.stop();
  for (const [n, answer] of [['e', 'copiou'], ['f', 'falhou']]) {
    h = start();
    h.impl.stageForward = (p) => {
      h.serverKeys.acc = NEW_KEY;
      if (answer === 'falhou') return { ok: false, error: { code: 'not-found', message: 'A mensagem original não existe mais.' } };
      fs.writeFileSync(path.join(p.dir, `a${p.first}`), 'OUTRA');
      return { ok: true, value: { files: [{ file: `a${p.first}`, filename: 'outra.pdf', size: 5 }] } };
    };
    r = await h.sch.schedule('acc', { message: forward(h, []), sendAt: T0 + 10 * MIN });
    check(`17${n}: encaminhar e a conta mudando durante a cópia do original (o motor ${answer}): recusado com o motivo, nada no disco`, refused(h, r), { r, dir: fs.readdirSync(h.dir) });
    h.sch.stop();
  }
  // Controles: sem troca, a resposta sai com o replyTo e o encaminhar guarda o original
  h = start();
  r = await h.sch.schedule('acc', { message: reply(h), sendAt: T0 + 10 * MIN });
  await h.advance(11 * MIN);
  list = sent(h);
  check('17g (controle): sem troca, a resposta com anexo sai na hora com o replyTo', r.ok && list.length === 1 && JSON.stringify(list[0].replyTo) === JSON.stringify(REF), { r, list });
  h.sch.stop();
  h = start();
  h.impl.stageForward = (p) => {
    fs.writeFileSync(path.join(p.dir, `a${p.first}`), 'ORIGINAL');
    return { ok: true, value: { files: [{ file: `a${p.first}`, filename: 'original.pdf', size: 8 }] } };
  };
  r = await h.sch.schedule('acc', { message: forward(h, [{ token: h.file('a.txt') }]), sendAt: T0 + 10 * MIN });
  check('17h (controle): sem troca, o encaminhar guarda o anexo da pessoa e o do original', r.ok && h.disk(r.value.id).files.length === 2, { r });
  h.sch.stop();
  // (i) "Conferir em Enviados" de um envio não confirmado, com a conta já em outro servidor: "não está" não vale
  for (const [n, swap, answer, want, stays] of [
    ['i', true, { found: false, sentSaved: true }, '{"found":null,"moved":true}', true],
    ['j', true, { found: true }, '{"found":true}', false],
    ['k (controle)', false, { found: false, sentSaved: true }, '{"found":false}', true],
  ]) {
    h = start();
    h.impl.send = () => ({ ok: false, error: { code: 'canceled', message: 'Tempo esgotado.' } });
    h.impl.findSent = () => ({ ok: true, value: { found: null } });
    r = await h.sch.schedule('acc', { message: reply(h, { attachments: [] }), sendAt: T0 + 10 * MIN });
    id = r.value.id;
    await h.advance(30 * MIN);
    const before = h.job(id) && h.job(id).state;
    if (swap) h.serverKeys.acc = NEW_KEY;
    h.impl.findSent = () => ({ ok: true, value: answer });
    const tries = sent(h).length;
    const chk = await h.sch.action('acc', { id, action: 'check' });
    check(`17${n}: Conferir em Enviados ${swap ? 'com a conta já em outro servidor' : 'sem troca'}, a busca dizendo ${answer.found ? '"está"' : '"não está"'}: ${want}, sem reenviar`, before === 'uncertain' && chk.ok && JSON.stringify(chk.value) === want && sent(h).length === tries && (stays ? !!h.job(id) && h.job(id).state === 'uncertain' : !h.job(id)), { before, chk, state: h.job(id) && h.job(id).state });
    h.sch.stop();
  }
}

async function main() {
  const started = Date.now();
  let crashed = null;
  try {
    for (const t of [scheduling, sending, clock, failuresCase, uncertain, lateAndServer, diskCases, locking, editor, misc, newerAndRescan, queueWait, reviewFixes, otherVersionCase, otherVersionSending, staleReply, changedWhileCopying]) {
      try {
        await t();
      } catch (err) {
        check(`${t.name}: parou`, false, String((err && err.stack) || err).slice(0, 400));
      }
    }
  } catch (err) {
    crashed = err;
  }
  fs.rmSync(BASE, { recursive: true, force: true });
  const secs = ((Date.now() - started) / 1000).toFixed(1);
  if (failures.length || crashed) console.log(`\nFALHOU: ${failures.length} falha(s) em ${secs} s${failures.length ? `: ${failures.join('; ')}` : ''}`);
  else console.log(`\nOK: 0 falha(s) em ${secs} s`);
  process.exit(failures.length || crashed ? 1 : 0);
}

main();
