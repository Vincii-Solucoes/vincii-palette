'use strict';
// Enviar mais tarde (1.6.0). Cada mensagem agendada é uma pasta userData/mail/scheduled/<uuid>/ (0700) com job.json
// (0600, texto puro como as sugestões e os modelos; nunca senha), as cópias dos anexos (a1…aN, feitas na hora de
// agendar: o original pode mudar ou sumir; num encaminhamento o motor copia os anexos do original, stageForward) e, com
// assinatura rica, o instantâneo da versão em sig/ (o agendado sai com a assinatura que a pessoa viu). A mensagem sai
// pelo mesmo caminho do Enviar (prepareSend na hora de agendar; afterSendOk e as sugestões depois do envio), com o
// Message-ID do editor: o motor recusa repetir o que já saiu.
//
// O relógio é um setTimeout só (até 60 s) contra Date.now(): salto de relógio e timer atrasado (App Nap, sono) se
// corrigem no próximo tique; há tiques extras ao acordar, desbloquear, voltar a rede, a conta ficar online e a conta
// mudar. Nada roda com o sistema dormindo (DarkWake). Por conta, um envio por vez com 2 s entre eles; no máximo 2
// contas ao mesmo tempo. Uma trava por agendado: o relógio e o "Enviar agora" nunca enviam os dois. O estado 'sending'
// é gravado (com fsync) ANTES de pedir o envio: uma queda no meio deixa o agendado em 'sending', e na partida o motor
// confere em Enviados (findSent) — saiu = pronto; não está, num servidor que grava a cópia sozinho (Gmail) = manda de
// novo com o mesmo Message-ID; de resto = 'uncertain' ("Envio não confirmado"), nunca reenviado sem a pessoa.
//
// Estados: scheduled (esperando a hora), sending, retry (sem conexão/limite: tenta de novo em nextTry; null = quando a
// conta voltar), failed, uncertain, held (atrasado mais de 24 h, servidor da conta mudou ou edição interrompida:
// "aguardando você"), editing (aberto no editor). Logs só com códigos e contagens.
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const VERSION = 1;
const MAX_JOBS = 100;
const MAX_JOB_BYTES = 25 * 1024 * 1024;
const DISK_MARGIN = 200 * 1024 * 1024;
const MAX_FILES = 100; // os escolhidos (até 50) e os do original encaminhado: o mesmo limite do motor no envio
const MAX_JOB_FILE = 4 * 1024 * 1024; // job.json lido na partida até isso
// A mensagem guardada (texto, assunto, destinatários) no job.json, em UTF-8 com os escapes do JSON: o texto aceito pelo
// Enviar (2 M caracteres) pode passar disso em CJK/emoji; o resto (anexos, estado) cabe na folga
const MAX_MESSAGE_BYTES = MAX_JOB_FILE - 256 * 1024;
const MIN_LEAD = 2 * 60 * 1000;
const MAX_LEAD = 366 * 24 * 60 * 60 * 1000;
const LATE_SEND = 5 * 60 * 1000; // mais que isso de atraso: sai e avisa "com atraso"
const LATE_HOLD = 24 * 60 * 60 * 1000; // mais que isso: espera a pessoa
const RETRY_FOR = 48 * 60 * 60 * 1000; // sem conseguir por mais que isso: falhou
const RETRY_DELAYS = [1, 2, 5, 10, 15, 30].map((m) => m * 60 * 1000); // depois, a cada 30 min
const LIMIT_DELAY = 60 * 60 * 1000; // limite de envios do servidor
const VERIFY_AGAIN = 60 * 1000; // o motor ainda está enviando: confere de novo
const TICK_MAX = 60 * 1000;
const BLOCK_AHEAD = 2 * 60 * 1000; // segura a suspensão do app (App Nap) a partir daqui antes do próximo
const TOKEN_TTL = 24 * 60 * 60 * 1000; // anexos de um agendado aberto no editor
const CORRUPT_KEEP = 30 * 24 * 60 * 60 * 1000;
const STATES = ['scheduled', 'sending', 'retry', 'failed', 'uncertain', 'held', 'editing'];
const SIG_MODES = ['snapshot', 'none', 'skipped'];
// late: mais de um dia de atraso; server: a conta mudou; edit: a edição foi interrompida; opened: a hora passou com ele
// aberto no editor; version: a hora passou com outra versão (a 1.5.x) no lugar — a pessoa pode ter mandado à mão
const HELD_REASONS = ['late', 'server', 'edit', 'opened', 'version'];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const FILE_RE = /^a\d{1,3}$/;
const CONTENT_TYPE_RE = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,126}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$/i;
const CONTROL_RE = /[\u0000-\u001f\u007f]/;
const ERROR_CODES = ['auth', 'tls-untrusted', 'tls-expired', 'tls-pin', 'connect', 'protocol', 'not-found', 'too-large', 'invalid', 'offline', 'canceled', 'unsupported', 'unknown'];

const TEXT = {
  corrupt: 'Não foi possível ler esta mensagem agendada.',
  limit: 'No máximo 100 e-mails agendados. Envie ou exclua algum antes de agendar outro.',
  tooLarge: 'Os anexos passam de 25 MB.',
  disk: 'Pouco espaço em disco para guardar os anexos.',
  early: 'Escolha um horário daqui a pelo menos 2 minutos.',
  far: 'No máximo 1 ano à frente.',
  gone: 'Esta mensagem agendada não existe mais.',
  busy: 'Esta mensagem está sendo enviada agora.',
  editing: 'Esta mensagem está aberta no editor.',
  fileGone: 'Um dos anexos desta mensagem sumiu do disco.',
  attachGone: 'Um dos anexos expirou. Remova e anexe de novo.',
  write: 'Não foi possível guardar a mensagem agendada.',
  late: 'Passou mais de um dia do horário agendado',
  version: 'O horário passou enquanto outra versão do Palette estava instalada',
  server: 'O servidor ou o usuário da conta mudou',
  edit: 'A edição desta mensagem foi interrompida',
  offline48: 'Sem conexão há mais de 48 horas',
  uncertain: 'Não deu para confirmar o envio',
  auth: 'A senha foi recusada',
  tls: 'O certificado do servidor não é confiável',
  tooMany: 'No máximo 100 anexos numa mensagem agendada (contando os do original).',
  bigText: 'O texto é grande demais para agendar. Envie agora ou encurte a mensagem.',
  accountGone: 'A conta foi removida.',
  // "Envio não confirmado" só sai de novo pela pergunta da tela (o pedido vem com anyway)
  confirm: 'O envio anterior desta mensagem pode ter chegado. Confirme antes de enviar de novo.',
  unconfirmed: 'Ainda não deu para conferir se esta mensagem saiu.',
  forwardMoved: 'A conta mudou de servidor ou de usuário enquanto os anexos do original eram copiados. Confira a mensagem e agende de novo.',
};

const isUuid = (v) => typeof v === 'string' && UUID_RE.test(v);
const isStamp = (v) => Number.isFinite(v) && v > 0 && v < 8.64e15;
const stampOrNull = (v) => (isStamp(v) ? Math.floor(v) : null);
const count = (v) => (Number.isInteger(v) && v >= 0 && v <= 1e6 ? v : 0);
const fail = (code, message) => ({ ok: false, error: { code, message } });
const cleanName = (v) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/[\\/]/g, '_').trim().slice(0, 255);

/** child está dentro de parent (caminhos reais; sem diferenciar maiúsculas no Windows)? */
function inside(parent, child, platform) {
  const a = platform === 'win32' ? parent.toLowerCase() : parent;
  const b = platform === 'win32' ? child.toLowerCase() : child;
  const rel = path.relative(a, b);
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/** Grava JSON de forma atômica: tmp 0600 + writeFileSync(fd) + fsync + rename. */
function writeJsonAtomic(file, data) {
  const tmp = `${file}.tmp`;
  fs.rmSync(tmp, { force: true });
  const fd = fs.openSync(tmp, 'wx', 0o600);
  try {
    fs.writeFileSync(fd, data);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);
}

const shortDate = new Intl.DateTimeFormat('pt-BR', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const formatWhen = (ms) => {
  try {
    return shortDate.format(new Date(ms));
  } catch {
    return '';
  }
};
const minutes = (ms) => (ms >= 60 * 60 * 1000 ? `${Math.round(ms / (60 * 60 * 1000))}h` : `${Math.max(1, Math.round(ms / 60000))}m`);

/**
 * createScheduler(opções) — tudo que toca o resto do app vem injetado (o scheduler-test usa relógio, motor e disco
 * falsos):
 *   root() → pasta scheduled/ (criada 0700); isMailAccount(id); accountOf(id) → { name, muted } | null;
 *   serverKey(id) → texto que muda quando o servidor ou o usuário da conta muda;
 *   prepare(id, message, { sigRev }) → o prepareSend do serviço ({ params: { message }, used, sigSkipped } | { error });
 *   checkStored(message) → a mensagem guardada conferida (sem anexos) ou null;
 *   tokens: { add(account, path, name, size, job, ttl) → token, dropJob(job), drop(lista) };
 *   sigs: { copyRev(id, rev, dir) → bool, loadSnapshot(dir) → assinatura | null };
 *   rpc(método, params, prazo) → { ok, value | error }; afterSendOk(id, params, value); harvestSent(id, message);
 *   accountState(id) → 'online' | 'auth' | …; memoryOnly() → senhas só na memória (Linux sem chaveiro);
 *   isOnline(), isSuspended(), canRun() (o app não está saindo); notify(título, corpo, clique) → aviso | false;
 *   openView(id, job) → função do clique; changed(id) → avisa a tela; showSubject(); log(texto); record(entrada);
 *   blocker: { start() → id, stop(id) } (powerSaveBlocker 'prevent-app-suspension'); freeBytes(dir) → número | null;
 *   minLeadMs, now, setTimer, clearTimer, platform, sendTimeout, sendMargin, findTimeout, stageTimeout, gapMs, parallel.
 */
function createScheduler(o) {
  const now = o.now || Date.now;
  const setTimer = o.setTimer || setTimeout;
  const clearTimer = o.clearTimer || clearTimeout;
  const platform = o.platform || process.platform;
  const minLead = Number.isFinite(o.minLeadMs) && o.minLeadMs >= 0 ? o.minLeadMs : MIN_LEAD;
  const sendTimeout = o.sendTimeout || 240000;
  const sendMargin = o.sendMargin || 5000;
  const findTimeout = o.findTimeout || 45000;
  const stageTimeout = o.stageTimeout || 180000;
  const gapMs = Number.isFinite(o.gapMs) ? o.gapMs : 2000;
  const parallel = o.parallel || 2;
  const log = o.log || (() => {});
  const record = o.record || (() => {});

  const jobs = new Map(); // id → job (o que está no job.json, mais dir e os campos só da memória)
  const running = new Map(); // id → Promise do envio (a trava)
  const busy = new Map(); // conta → id do agendado sendo enviado
  const freeAt = new Map(); // conta → quando pode enviar o próximo
  const building = new Set(); // ids sendo montados (pasta .tmp)
  const waitNotified = new Set(); // conta:motivo já avisado nesta sessão
  let timer = null;
  let blockId = null;
  let loaded = false;
  let stopped = false;

  const rootDir = () => o.root();
  const label = (job) => `conta="${String(((o.accountOf(job.account) || {}).name) || '?').replace(/"/g, "'")}"`;

  // ---------- disco ----------

  function persist(job) {
    const out = {
      v: VERSION,
      id: job.id,
      account: job.account,
      serverKey: job.serverKey || null,
      createdAt: job.createdAt,
      updatedAt: now(),
      sendAt: job.sendAt,
      state: job.state,
      attempts: job.attempts || 0,
      firstTryAt: job.firstTryAt || null,
      lastAttemptAt: job.lastAttemptAt || null,
      nextTry: job.nextTry || null,
      lastError: job.lastError || null,
      lateBy: job.lateBy || null,
      heldReason: job.heldReason || null,
      resent: job.resent || 0,
      retries: job.retries || 0,
      canceled: !!job.canceled,
      before: job.before || null,
      corrupt: !!job.corrupt,
      message: job.message,
      files: job.files,
      sig: job.sig,
      forwarded: !!job.forwarded,
    };
    writeJsonAtomic(path.join(job.dir, 'job.json'), JSON.stringify(out));
  }

  /** Grava; falha (disco cheio, pasta apagada por fora) = false e log. */
  function save(job) {
    try {
      persist(job);
      return true;
    } catch (e) {
      log(`agendado: não gravado (${e.code || 'erro'})`);
      return false;
    }
  }

  function removeDir(dir) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
      return true;
    } catch (e) {
      log(`agendado: pasta não apagada (${e.code || 'erro'})`);
      return false;
    }
  }

  function realRoot() {
    const dir = rootDir();
    return fs.realpathSync(dir);
  }

  /** Anexos do agendado: arquivos comuns, dentro da pasta, do tamanho guardado. → [{ path, filename, contentType }] | null */
  function checkFiles(job) {
    let base;
    try {
      base = fs.realpathSync(job.dir);
    } catch {
      return null;
    }
    const out = [];
    for (const f of job.files) {
      const file = path.join(job.dir, f.file);
      try {
        const st = fs.lstatSync(file);
        if (!st.isFile() || st.size !== f.size) return null;
        if (!inside(base, fs.realpathSync(file), platform)) return null;
      } catch {
        return null;
      }
      out.push({ path: file, filename: f.filename, ...(f.contentType ? { contentType: f.contentType } : {}) });
    }
    return out;
  }

  function cleanFiles(list) {
    if (!Array.isArray(list) || list.length > MAX_FILES) return null;
    const seen = new Set();
    const out = [];
    let total = 0;
    for (const f of list) {
      if (!f || typeof f !== 'object' || typeof f.file !== 'string' || !FILE_RE.test(f.file) || seen.has(f.file)) return null;
      if (typeof f.filename !== 'string' || !f.filename || f.filename.length > 255 || CONTROL_RE.test(f.filename) || /[\\/]/.test(f.filename)) return null;
      if (!Number.isInteger(f.size) || f.size < 0 || f.size > MAX_JOB_BYTES) return null;
      if (f.contentType != null && (typeof f.contentType !== 'string' || !CONTENT_TYPE_RE.test(f.contentType))) return null;
      seen.add(f.file);
      total += f.size;
      out.push({ file: f.file, filename: f.filename, size: f.size, ...(f.contentType ? { contentType: f.contentType.toLowerCase() } : {}) });
    }
    return total <= MAX_JOB_BYTES ? out : null;
  }

  function cleanError(e) {
    if (!e || typeof e !== 'object') return null;
    const code = ERROR_CODES.includes(e.code) ? e.code : 'unknown';
    const message = typeof e.message === 'string' ? e.message.replace(/[\u0000-\u001f\u007f]+/g, ' ').slice(0, 300) : '';
    return { code, message, ...(e.smtp === 'limit' || e.smtp === 'later' || e.smtp === 'refused' ? { smtp: e.smtp } : {}) };
  }

  /** job.json lido → agendado conferido, { corrupt, account } (ilegível) ou null (de outra conta/que não carrega). */
  function validate(raw, id, dir) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { corrupt: true, account: null };
    const account = typeof raw.account === 'string' && raw.account.length <= 100 ? raw.account : null;
    const bad = { corrupt: true, account };
    // Gravado por uma versão mais nova do Palette (voltou para esta): fica no disco como está, sem carregar nem marcar
    if (Number.isInteger(raw.v) && raw.v > VERSION && raw.id === id) return { foreign: true, newer: true };
    if (raw.v !== VERSION || raw.id !== id || !account) return bad;
    if (!o.isMailAccount(account)) return { foreign: true };
    if (raw.corrupt === true) {
      return { job: { id, dir, account, state: 'failed', corrupt: true, createdAt: stampOrNull(raw.createdAt) || now(), sendAt: stampOrNull(raw.sendAt), message: null, files: [], sig: { mode: 'none' }, lastError: { code: 'invalid', message: TEXT.corrupt } } };
    }
    if (!STATES.includes(raw.state) || !isStamp(raw.createdAt) || !isStamp(raw.sendAt)) return bad;
    const message = o.checkStored(raw.message);
    if (!message) return bad;
    const files = cleanFiles(raw.files);
    if (!files) return bad;
    const sig = raw.sig && typeof raw.sig === 'object' && SIG_MODES.includes(raw.sig.mode) ? { mode: raw.sig.mode, ...(raw.sig.mode === 'snapshot' && typeof raw.sig.rev === 'string' && raw.sig.rev.length <= 40 ? { rev: raw.sig.rev } : {}) } : null;
    if (!sig || (sig.mode === 'snapshot' && !sig.rev)) return bad;
    const job = {
      id,
      dir,
      account,
      serverKey: typeof raw.serverKey === 'string' && raw.serverKey.length <= 100 ? raw.serverKey : null,
      createdAt: Math.floor(raw.createdAt),
      sendAt: Math.floor(raw.sendAt),
      state: raw.state,
      attempts: count(raw.attempts),
      firstTryAt: stampOrNull(raw.firstTryAt),
      lastAttemptAt: stampOrNull(raw.lastAttemptAt),
      nextTry: stampOrNull(raw.nextTry),
      lastError: cleanError(raw.lastError),
      lateBy: Number.isFinite(raw.lateBy) && raw.lateBy > 0 ? Math.floor(raw.lateBy) : null,
      heldReason: HELD_REASONS.includes(raw.heldReason) ? raw.heldReason : null,
      resent: count(raw.resent),
      retries: count(raw.retries),
      canceled: raw.canceled === true,
      before: raw.before && typeof raw.before === 'object' && STATES.includes(raw.before.state) ? { state: raw.before.state, nextTry: stampOrNull(raw.before.nextTry), heldReason: HELD_REASONS.includes(raw.before.heldReason) ? raw.before.heldReason : null, lastError: cleanError(raw.before.lastError) } : null,
      message,
      files,
      sig,
      forwarded: raw.forwarded === true,
    };
    if (!checkFiles(job)) return bad;
    return { job };
  }

  /** Marca um agendado ilegível: job.json → job.json.corrupt e um job.json mínimo (só Excluir); sem conta, a pasta sai de vista. */
  function markCorrupt(id, dir, account) {
    if (account && o.isMailAccount(account)) {
      try {
        const file = path.join(dir, 'job.json');
        if (fs.existsSync(file)) fs.renameSync(file, path.join(dir, 'job.json.corrupt'));
        const job = { id, dir, account, state: 'failed', corrupt: true, createdAt: now(), sendAt: null, message: null, files: [], sig: { mode: 'none' }, lastError: { code: 'invalid', message: TEXT.corrupt } };
        writeJsonAtomic(path.join(dir, 'job.json'), JSON.stringify({ v: VERSION, id, account, corrupt: true, createdAt: job.createdAt, state: 'failed' }));
        jobs.set(id, job);
        log(`${label(job)} agendado ilegível: marcado`);
        notifyFailure(job, TEXT.corrupt);
        return;
      } catch (e) {
        log(`agendado ilegível: não marcado (${e.code || 'erro'})`);
      }
    }
    try {
      fs.renameSync(dir, `${dir}.corrupt`);
    } catch {}
    log('agendado ilegível sem conta: posto de lado');
  }

  /** Edição interrompida (o app ou a tela fecharam com o editor aberto): "aguardando você", ou o incerto de antes. */
  function interrupted(job) {
    const before = job.before;
    job.canceled = false;
    job.before = null;
    if (before && before.state === 'uncertain') {
      job.state = 'uncertain';
      job.heldReason = null;
      job.nextTry = null;
      job.lastError = before.lastError || job.lastError;
      return;
    }
    job.state = 'held';
    job.heldReason = 'edit';
  }

  /** Lê a pasta scheduled/ (partida): sobras de montagem saem, .old volta se a troca parou no meio. */
  function load() {
    if (loaded) return;
    loaded = true;
    scan({ partida: true });
  }

  /**
   * Smoke (agendados escritos à mão no perfil de teste): lê, com as regras da partida, só as pastas que apareceram no
   * disco depois dela (as que já estão na memória e as em montagem ficam como estão). → quantos entraram.
   */
  function rescan() {
    if (!loaded || stopped) return 0;
    return scan({ partida: false });
  }

  function scan({ partida }) {
    let root;
    let names;
    try {
      root = realRoot();
      names = fs.readdirSync(root);
    } catch (e) {
      if (e.code !== 'ENOENT') log(`agendados: pasta ilegível (${e.code || 'erro'})`);
      return 0;
    }
    const byId = new Set(names.filter((n) => isUuid(n) && !jobs.has(n) && !building.has(n)));
    if (partida) {
      for (const name of names) {
        const m = /^([0-9a-f-]{36})\.(tmp|old)$/.exec(name);
        if (!m || !isUuid(m[1])) continue;
        const full = path.join(root, name);
        if (m[2] === 'old' && !byId.has(m[1])) {
          try {
            fs.renameSync(full, path.join(root, m[1]));
            byId.add(m[1]);
            continue;
          } catch {}
        }
        if (!building.has(m[1])) removeDir(full);
      }
    }
    let held = 0;
    let verify = 0;
    let newer = 0;
    let added = 0;
    // A 1.5.x usou o perfil depois desta (ela não envia agendados: a pessoa pode ter mandado à mão): o que já passou da
    // hora espera a pessoa em vez de sair sozinho
    const otherVersion = partida && typeof o.otherVersion === 'function' && !!o.otherVersion();
    const versionHeld = [];
    for (const id of byId) {
      const dir = path.join(root, id);
      let st;
      try {
        st = fs.lstatSync(dir);
      } catch {
        continue;
      }
      if (!st.isDirectory() || st.isSymbolicLink()) {
        log('agendados: entrada que não é pasta ignorada');
        continue;
      }
      try {
        if (!inside(root, fs.realpathSync(dir), platform)) continue;
      } catch {
        continue;
      }
      const file = path.join(dir, 'job.json');
      let raw;
      try {
        const fst = fs.lstatSync(file);
        if (!fst.isFile() || fst.size > MAX_JOB_FILE) throw Object.assign(new Error('job'), { code: 'EBADJOB' });
        raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      } catch (e) {
        if (e.code === 'ENOENT') {
          removeDir(dir); // montagem que não terminou
          continue;
        }
        // JSON quebrado: a conta ainda pode estar legível no texto (o agendado aparece como "não foi possível ler")
        let account = null;
        try {
          const m = /"account"\s*:\s*"([A-Za-z0-9_-]{1,100})"/.exec(fs.readFileSync(file, 'utf8').slice(0, 4096));
          account = m ? m[1] : null;
        } catch {}
        markCorrupt(id, dir, account);
        continue;
      }
      const r = validate(raw, id, dir);
      if (r.foreign) {
        // conta que não existe (palette.json no .bak?) ou versão mais nova: fica no disco, nada é apagado
        if (r.newer) newer++;
        continue;
      }
      if (r.corrupt) {
        markCorrupt(id, dir, r.account);
        continue;
      }
      const job = r.job;
      if (job.state === 'editing') {
        // o editor fechou junto com o app: espera a pessoa (um "Envio não confirmado" volta a ser isso: nunca vira um
        // "aguardando você" que o "Enviar agora" manda sem a pergunta)
        interrupted(job);
        save(job);
        held++;
      } else if (job.state === 'sending') {
        job.verify = true; // a queda pegou o envio no meio: o motor confere em Enviados quando a conta ficar online
        verify++;
        // Outra versão usou o perfil depois da queda (a pessoa pode ter mandado à mão, com outro Message-ID): achou em
        // Enviados = pronto; não achou = "Envio não confirmado" — o reenvio automático fica gasto (gravado)
        if (otherVersion && (job.resent || 0) < 1) {
          job.resent = 1;
          save(job);
        }
      }
      // Na hora (ou passou) com o Palette fechado: o aviso de atraso diz isso
      if (job.state === 'scheduled' && job.sendAt <= now()) job.lateCause = 'closed';
      if (otherVersion && !job.verify && ((job.state === 'scheduled' && job.sendAt <= now()) || job.state === 'retry')) versionHeld.push(job);
      jobs.set(id, job);
      added++;
    }
    for (const job of versionHeld) hold(job, 'version');
    if (added) log(`agendados: ${added} ${partida ? 'na partida' : 'lidos de novo do disco'}${held ? ` (edição interrompida=${held})` : ''}${verify ? ` (a conferir=${verify})` : ''}`);
    if (newer) log(`agendados: ${newer} de uma versão mais nova (ficam no disco)`);
    const accounts = new Set([...jobs.values()].map((j) => j.account));
    for (const id of accounts) o.changed(id);
    tick(partida ? 'partida' : 'disco');
    return added;
  }

  // ---------- o que a tela vê ----------

  const ofAccount = (id) => [...jobs.values()].filter((j) => j.account === id);
  const needsYou = (j) => j.state === 'failed' || j.state === 'uncertain' || j.state === 'held';
  // Envio cancelado (Desfazer, Cancelar envio) e aberto no editor: é um rascunho do editor, fora de Agendados (se o
  // Palette cair assim, a partida o devolve como "aguardando você")
  const shownOf = (id) => ofAccount(id).filter((j) => !(j.state === 'editing' && j.canceled));

  function summary(id) {
    const list = shownOf(id);
    return { count: list.length, failed: list.filter(needsYou).length };
  }

  function view(job) {
    const m = job.message || { to: [], cc: [], bcc: [], subject: '' };
    const people = [...m.to, ...m.cc, ...m.bcc];
    return {
      id: job.id,
      state: job.state,
      sendAt: job.sendAt,
      createdAt: job.createdAt,
      to: people.slice(0, 3).map((a) => ({ name: a.name || '', address: a.address })),
      recipients: people.length,
      subject: m.subject || '',
      attachments: job.files.length,
      lastError: job.lastError ? { code: job.lastError.code, message: job.lastError.message, ...(job.lastError.smtp ? { smtp: job.lastError.smtp } : {}) } : null,
      nextTry: job.nextTry || null,
      lateBy: job.lateBy || null,
      heldReason: job.heldReason || null,
      wait: job.wait || null,
      canceled: !!job.canceled,
      corrupt: !!job.corrupt,
      running: running.has(job.id),
    };
  }

  function list(id) {
    const items = shownOf(id)
      .sort((a, b) => (a.sendAt || 0) - (b.sendAt || 0))
      .map(view);
    return { ok: true, value: { list: items, ...summary(id), minLeadMs: minLead } };
  }

  // ---------- agendar ----------

  /** sendAt da tela: inteiro entre agora + mínimo e um ano; 'now' = enviar já (só de um agendado aberto no editor). */
  function checkSendAt(value, { allowNow = false } = {}) {
    if (value === 'now') return allowNow ? { now: true } : { error: { code: 'invalid', message: 'Pedido inválido.' } };
    if (!Number.isSafeInteger(value)) return { error: { code: 'invalid', message: 'Data inválida.' } };
    const t = now();
    if (value < t + minLead) return { error: { code: 'invalid', message: TEXT.early } };
    if (value > t + MAX_LEAD) return { error: { code: 'invalid', message: TEXT.far } };
    return { at: value };
  }

  function jobOf(id, jobId) {
    const job = isUuid(jobId) ? jobs.get(jobId) : null;
    return job && job.account === id ? job : null;
  }

  /**
   * schedule(conta, { message, sendAt, jobId?, sigRev?, anyway? }) → { ok, value: { id, sendAt } } | { ok: false, error }.
   * jobId = um agendado desta conta aberto no editor (Reagendar, Enviar desde o editor): é trocado pelo novo inteiro.
   * sendAt 'now' só com jobId: monta e envia já (devolve o resultado do envio). anyway: a pessoa confirmou mandar de
   * novo um "Envio não confirmado" (sem isso, o agendado aberto de um incerto não é regravado).
   */
  async function schedule(id, req) {
    const p = req && typeof req === 'object' ? req : {};
    const editing = p.jobId == null ? null : jobOf(id, p.jobId);
    if (p.jobId != null && (!editing || editing.state !== 'editing')) return fail('not-found', TEXT.gone);
    if (editing && running.has(editing.id)) return fail('invalid', TEXT.busy);
    if (editing && editing.before && editing.before.state === 'uncertain' && p.anyway !== true) return fail('invalid', TEXT.confirm);
    const when = checkSendAt(p.sendAt, { allowNow: !!editing });
    if (when.error) return { ok: false, error: when.error };
    if (!editing && jobs.size + building.size >= MAX_JOBS) return fail('invalid', TEXT.limit);
    const sigRev = p.sigRev === null ? null : typeof p.sigRev === 'string' && p.sigRev.length <= 40 ? p.sigRev : undefined;
    // O servidor de agora (1.7.1): a conta pode trocar durante as cópias, e o replyTo (pasta + UID) é da caixa de antes.
    // O agendado fica com a chave antiga: na hora espera a pessoa, e o que ela mandar sai sem o replyTo (dropStaleReply)
    const key = o.serverKey(id);
    const moved = () => {
      const current = o.serverKey(id);
      return !!(key && current && current !== key);
    };
    const prepared = o.prepare(id, p.message, { sigRev });
    if (prepared.error) return { ok: false, error: prepared.error };
    const m = prepared.params.message;
    if (!m.messageId) return fail('invalid', 'Pedido inválido.');
    const stored = { to: m.to, cc: m.cc, bcc: m.bcc, subject: m.subject || '', text: m.text, inReplyTo: m.inReplyTo || null, references: m.references || [], replyTo: (editing && serverChanged(editing) ? null : m.replyTo) || null, messageId: m.messageId };
    // O job.json é lido até MAX_JOB_FILE na partida: o que passaria disso (texto longo em CJK/emoji) não é agendado
    if (Buffer.byteLength(JSON.stringify(stored)) > MAX_MESSAGE_BYTES) return fail('too-large', TEXT.bigText);
    const jobId = editing ? editing.id : crypto.randomUUID();
    if (building.has(jobId)) return fail('invalid', TEXT.busy);
    let root;
    try {
      rootDir();
      root = realRoot();
    } catch (e) {
      log(`agendar: pasta indisponível (${e.code || 'erro'})`);
      return fail('unknown', TEXT.write);
    }
    building.add(jobId);
    const tmp = path.join(root, `${jobId}.tmp`);
    let files = [];
    let sig = { mode: 'none' };
    try {
      fs.rmSync(tmp, { recursive: true, force: true });
      fs.mkdirSync(tmp, { mode: 0o700 });
      // Anexos escolhidos (ou os do próprio agendado, no editor): cópia conferida de novo (arquivo comum, tamanho)
      let bytes = 0;
      const sources = [];
      // os anexos de um agendado reaberto guardam o tipo (os do original encaminhado vieram do servidor com ele)
      const typeOf = new Map(editing ? editing.files.filter((f) => f.contentType).map((f) => [path.join(editing.dir, f.file), f.contentType]) : []);
      for (const a of m.attachments || []) {
        const st = await fsp.stat(a.path).catch(() => null);
        if (!st || !st.isFile()) return fail('invalid', TEXT.attachGone);
        bytes += st.size;
        sources.push({ ...a, size: st.size, contentType: a.contentType || typeOf.get(a.path) });
      }
      if (bytes > MAX_JOB_BYTES) return fail('too-large', TEXT.tooLarge);
      // Assinatura: o instantâneo da versão que o editor mostrou (a de um agendado reaberto vem da pasta dele)
      let sigBytes = 0;
      const sigDir = path.join(tmp, 'sig');
      if (sigRev !== null) {
        let copied = false;
        if (editing && editing.sig.mode === 'snapshot' && editing.sig.rev === (sigRev === undefined ? editing.sig.rev : sigRev)) {
          copied = copySig(path.join(editing.dir, 'sig'), sigDir) && !!o.sigs.loadSnapshot(sigDir);
          if (copied) sig = { mode: 'snapshot', rev: editing.sig.rev };
        }
        if (!copied && m.signature && typeof m.signature.rev === 'string') {
          copied = o.sigs.copyRev(id, m.signature.rev, sigDir) && !!o.sigs.loadSnapshot(sigDir);
          if (copied) sig = { mode: 'snapshot', rev: m.signature.rev };
        }
        if (!copied) {
          fs.rmSync(sigDir, { recursive: true, force: true });
          if (m.signature || prepared.sigSkipped) sig = { mode: 'skipped' };
        } else sigBytes = dirBytes(sigDir);
      }
      if (bytes + sigBytes > MAX_JOB_BYTES) return fail('too-large', TEXT.tooLarge);
      const free = o.freeBytes ? o.freeBytes(root) : null;
      if (Number.isFinite(free) && free < bytes + sigBytes + DISK_MARGIN) return fail('too-large', TEXT.disk);
      let n = 1;
      for (const s of sources) {
        const file = `a${n++}`;
        const target = path.join(tmp, file);
        await fsp.copyFile(s.path, target, fs.constants.COPYFILE_EXCL | fs.constants.COPYFILE_FICLONE);
        await fsp.chmod(target, 0o600);
        const st = await fsp.lstat(target);
        if (!st.isFile() || st.size !== s.size) return fail('invalid', TEXT.attachGone);
        files.push({ file, filename: cleanName(s.filename) || 'anexo', size: s.size, ...(s.contentType && CONTENT_TYPE_RE.test(s.contentType) ? { contentType: s.contentType.toLowerCase() } : {}) });
      }
      // Encaminhar: os anexos do original vêm do servidor agora (arquivar o original muda a UID dele)
      let forwarded = !!(editing && editing.forwarded);
      if (m.forward) {
        // Na caixa nova a mesma pasta + UID é outra mensagem: nunca copiar os anexos dela (antes nem durante a cópia)
        if (moved()) return fail('canceled', TEXT.forwardMoved);
        const staged = await o.rpc('stageForward', { account: id, folder: m.forward.folder, uid: m.forward.uid, dir: tmp, first: n, maxBytes: MAX_JOB_BYTES - bytes - sigBytes, deadline: now() + stageTimeout - 2000 }, stageTimeout);
        if (moved()) return fail('canceled', TEXT.forwardMoved);
        if (!staged.ok) return { ok: false, error: staged.error };
        const list = (staged.value && staged.value.files) || [];
        if (Array.isArray(list) && files.length + list.length > MAX_FILES) return fail('invalid', TEXT.tooMany);
        const more = cleanFiles(list);
        if (!more || more.some((f) => !/^a\d+$/.test(f.file) || Number(f.file.slice(1)) < n)) return fail('unknown', TEXT.write);
        files = files.concat(more);
        forwarded = true;
      }
      const t = now();
      const job = {
        id: jobId,
        dir: path.join(root, jobId),
        account: id,
        serverKey: key,
        createdAt: editing ? editing.createdAt : t,
        sendAt: when.now ? t : when.at,
        state: 'scheduled',
        attempts: 0,
        firstTryAt: null,
        lastAttemptAt: null,
        nextTry: null,
        lastError: null,
        lateBy: null,
        heldReason: null,
        resent: 0,
        retries: 0,
        canceled: false,
        before: null,
        message: stored,
        files,
        sig,
        forwarded,
      };
      if (!o.checkStored(job.message) || !cleanFiles(files) || !checkFiles({ ...job, dir: tmp })) return fail('invalid', 'Pedido inválido.');
      // A conta pode ter sido removida durante as cópias (o encaminhar espera o servidor): nada dela fica no disco
      if (!o.isMailAccount(id)) return fail('not-found', TEXT.accountGone);
      persist({ ...job, dir: tmp });
      // Troca: a pasta antiga (do agendado reaberto) vira .old até a nova estar no lugar
      const old = `${job.dir}.old`;
      if (editing) {
        if (running.has(editing.id) || jobs.get(editing.id) !== editing || editing.state !== 'editing') return fail('not-found', TEXT.gone);
        fs.rmSync(old, { recursive: true, force: true });
        fs.renameSync(editing.dir, old);
      }
      fs.renameSync(tmp, job.dir);
      if (editing) fs.rmSync(old, { recursive: true, force: true });
      jobs.set(job.id, job);
      forgetNotices(job.id); // regravado (mesmo id): a falha seguinte avisa de novo
      o.tokens.drop(prepared.used || []);
      o.tokens.dropJob(job.id);
      log(`${label(job)} agendado ${editing ? 'regravado' : 'criado'} anexos=${files.length}${forwarded ? ' encaminhado' : ''} assinatura=${sig.mode} em=${when.now ? 'agora' : minutes(job.sendAt - t)}`);
      o.changed(id);
      if (when.now) {
        // Enviar desde o editor de um agendado: o agendado já foi regravado; o resultado do envio vai junto (falhou =
        // ele continua em Agendados, no estado que o envio deixou)
        const r = await sendNow(id, job.id, { fromEditor: true });
        return r.ok ? r : { ok: true, value: { id: job.id, sent: false, error: r.error } };
      }
      tick('agendado');
      return { ok: true, value: { id: job.id, sendAt: job.sendAt } };
    } catch (e) {
      log(`agendar: falhou (${e.code || 'erro'})`);
      return fail(e.code === 'ENOSPC' ? 'too-large' : 'unknown', e.code === 'ENOSPC' ? TEXT.disk : TEXT.write);
    } finally {
      building.delete(jobId);
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }

  function copySig(from, to) {
    try {
      fs.mkdirSync(to, { recursive: true, mode: 0o700 });
      for (const name of fs.readdirSync(from)) {
        const st = fs.lstatSync(path.join(from, name));
        if (st.isFile()) fs.copyFileSync(path.join(from, name), path.join(to, name));
      }
      return true;
    } catch {
      return false;
    }
  }

  function dirBytes(dir) {
    let total = 0;
    try {
      for (const name of fs.readdirSync(dir)) {
        const st = fs.lstatSync(path.join(dir, name));
        if (st.isFile()) total += st.size;
      }
    } catch {}
    return total;
  }

  // ---------- relógio ----------

  /** Está na hora? (com o motivo de espera calculado à parte) */
  function isDue(job, t) {
    if (running.has(job.id)) return false;
    if (job.verify) return (job.verifyAt || 0) <= t;
    if (job.state === 'scheduled') return job.sendAt <= t;
    if (job.state === 'retry') return job.nextTry == null || job.nextTry <= t;
    return false;
  }

  /** Por que não dá para enviar agora (a conta não está online, sem rede, sem senha) ou null. */
  function blockedBy(job) {
    const state = o.accountState(job.account);
    if (state === 'online') return o.isOnline() ? null : 'offline';
    if (state === 'password' || state === 'auth' || state === 'tls') return state; // password = sem senha guardada (Linux sem chaveiro)
    return 'offline';
  }

  /** Na hora, pode sair já? (a conta online e com rede, a vez da conta, o limite de contas ao mesmo tempo) */
  const canGo = (job, t) => !blockedBy(job) && !busy.has(job.account) && (freeAt.get(job.account) || 0) <= t && busy.size < parallel;

  /**
   * O próximo instante em que algo pode sair. O que já está na hora e não pode sair (sem conexão, sem senha, a vez da
   * conta) não conta: espera os tiques de evento (a conta online, a rede, acordar), o fim do envio da conta (o tique do
   * finally e o freeAt) ou o TICK_MAX — senão o relógio virava um laço de 50 ms até a conta voltar.
   */
  function nextDue(t) {
    let next = Infinity;
    for (const job of jobs.values()) {
      if (running.has(job.id)) continue;
      const at = job.verify ? job.verifyAt || t : job.state === 'scheduled' ? job.sendAt : job.state === 'retry' && job.nextTry != null ? job.nextTry : Infinity;
      if (at <= t && !canGo(job, t)) continue;
      next = Math.min(next, at);
    }
    return next;
  }

  /** Marca o próximo tique. idle: o sistema dormindo ou o app saindo (só o TICK_MAX; acordar chama um tique). */
  function arm(t, { idle = false } = {}) {
    clearTimer(timer);
    timer = null;
    if (stopped || !jobs.size) return;
    let wait = TICK_MAX;
    if (!idle) {
      for (const [account, at] of freeAt) {
        if (at > t && ofAccount(account).some((j) => isDue(j, t) && !blockedBy(j))) wait = Math.min(wait, at - t);
      }
      const next = nextDue(t);
      if (Number.isFinite(next)) wait = Math.min(wait, Math.max(0, next - t));
    }
    timer = setTimer(() => tick('relógio'), Math.max(50, wait));
    if (timer && typeof timer.unref === 'function') timer.unref();
  }

  function updateBlocker(t) {
    if (!o.blocker) return;
    // Esperando conexão ou senha não segura nada: só um envio em curso ou um agendado a menos de 2 min
    let soon = false;
    for (const job of jobs.values()) {
      if (job.wait || running.has(job.id)) continue;
      const at = job.verify ? job.verifyAt || t : job.state === 'scheduled' ? job.sendAt : job.state === 'retry' && job.nextTry != null ? job.nextTry : Infinity;
      if (at - t <= BLOCK_AHEAD) soon = true;
    }
    const want = running.size > 0 || soon;
    if (want && blockId == null) {
      try {
        blockId = o.blocker.start();
      } catch {
        blockId = null;
      }
    } else if (!want && blockId != null) {
      try {
        o.blocker.stop(blockId);
      } catch {}
      blockId = null;
    }
  }

  /** O relógio: manda o que está na hora (respeitando a fila por conta) e marca o próximo tique. */
  function tick(reason) {
    if (stopped || !loaded) return;
    const t = now();
    if (o.isSuspended() || !o.canRun()) {
      arm(t, { idle: true });
      updateBlocker(t);
      return;
    }
    const waiting = new Map(); // conta → [agendados esperando conexão/senha]
    const due = [...jobs.values()].filter((j) => isDue(j, t)).sort((a, b) => (a.sendAt || 0) - (b.sendAt || 0));
    for (const job of due) {
      if (running.has(job.id)) continue;
      // O motivo da espera vale também para o que espera a vez da conta (o outro enviando, 2 s entre eles): sem isso
      // ele guardava o "sem conexão" de antes, o chip mentia e o App Nap era solto entre um envio e o seguinte
      const block = blockedBy(job);
      if (job.wait !== block) {
        job.wait = block;
        o.changed(job.account);
      }
      if (block && job.state === 'scheduled' && !job.lateCause) job.lateCause = 'offline'; // para o aviso de atraso
      if (busy.has(job.account) || (freeAt.get(job.account) || 0) > t) continue;
      if (block) {
        if (!waiting.has(job.account)) waiting.set(job.account, { block, jobs: [] });
        waiting.get(job.account).jobs.push(job);
        continue;
      }
      if (busy.size >= parallel) break;
      run(job, {});
    }
    for (const [account, w] of waiting) notifyWait(account, w.block, w.jobs);
    arm(t);
    updateBlocker(t);
    if (reason && reason !== 'relógio' && reason !== 'job' && due.length) log(`agendados: tique (${reason}) na hora=${due.length}`);
  }

  // ---------- enviar ----------

  /** O servidor ou o usuário da conta mudou desde que o agendado foi gravado? */
  function serverChanged(job) {
    const key = o.serverKey(job.account);
    return !!(job.serverKey && key && key !== job.serverKey);
  }

  /**
   * O original da resposta (replyTo = pasta + UID, para o \Answered) é da caixa de antes: na nova a mesma UID é outra
   * mensagem. Sai antes de o agendado passar a valer para o servidor de agora (quem chama grava o serverKey novo).
   */
  function dropStaleReply(job) {
    if (serverChanged(job) && job.message.replyTo) job.message.replyTo = null;
  }

  /** Os avisos já dados deste agendado (reagendado, regravado, enviado de novo pela pessoa: a próxima falha avisa). */
  function forgetNotices(id) {
    for (const key of waitNotified) if (key.startsWith(`${id}:`)) waitNotified.delete(key);
  }

  /** O que a pessoa precisa saber de um envio que saiu: os recusados na entrega e a assinatura que não foi. */
  function sentInfo(job, value) {
    const v = value && typeof value === 'object' ? value : {};
    const rejected = Array.isArray(v.rejected) ? v.rejected.filter((a) => typeof a === 'string' && a && a.length <= 320 && !CONTROL_RE.test(a)).slice(0, 100) : [];
    return { rejected, sigSkipped: !v.duplicate && !!job.sigSkipped, duplicate: !!v.duplicate };
  }

  function hold(job, reason) {
    job.state = 'held';
    job.heldReason = reason;
    job.verify = false;
    job.nextTry = null;
    save(job);
    log(`${label(job)} agendado esperando você motivo=${reason}`);
    notifyFailure(job, TEXT[reason] || TEXT.late);
  }

  function failJob(job, error, reasonText) {
    job.state = 'failed';
    job.nextTry = null;
    job.verify = false;
    job.lastError = cleanError(error) || job.lastError;
    save(job);
    log(`${label(job)} agendado falhou código=${(job.lastError && job.lastError.code) || '?'} tentativa=${job.attempts}`);
    notifyFailure(job, reasonText || (job.lastError && job.lastError.message) || 'Não foi possível enviar');
  }

  function done(job, value, { late = false } = {}) {
    jobs.delete(job.id);
    removeDir(job.dir);
    o.tokens.dropJob(job.id);
    log(`${label(job)} agendado enviado${job.lateBy ? ` atraso=${minutes(job.lateBy)}` : ''}${value && value.duplicate ? ' (já tinha saído)' : ''} tentativas=${job.attempts}`);
    notifySent(job, late, sentInfo(job, value));
    o.changed(job.account);
  }

  /** O envio em si (com a trava já posta). → resultado do rpc (ou o erro local). */
  async function attemptSend(job) {
    const files = checkFiles(job);
    if (!files) {
      failJob(job, { code: 'not-found', message: TEXT.fileGone });
      return fail('not-found', TEXT.fileGone);
    }
    const t = now();
    const firstFromSchedule = job.state === 'scheduled' && !job.attempts;
    if (firstFromSchedule && t - job.sendAt > LATE_SEND) job.lateBy = t - job.sendAt;
    job.state = 'sending';
    job.attempts = (job.attempts || 0) + 1;
    job.firstTryAt = job.firstTryAt || t;
    job.lastAttemptAt = t;
    job.nextTry = null;
    job.wait = null;
    // Gravado antes de pedir o envio: uma queda daqui em diante deixa 'sending' (a partida confere em Enviados)
    if (!save(job)) {
      job.state = 'retry';
      job.nextTry = t + RETRY_DELAYS[0];
      job.attempts--;
      return fail('unknown', TEXT.write);
    }
    o.changed(job.account);
    let signature = null;
    if (job.sig.mode === 'snapshot') {
      signature = o.sigs.loadSnapshot(path.join(job.dir, 'sig'));
      if (!signature) log(`${label(job)} agendado: instantâneo da assinatura ilegível (vai só o texto)`);
    }
    job.sigSkipped = job.sig.mode === 'skipped' || (job.sig.mode === 'snapshot' && !signature);
    const message = { ...job.message, attachments: files, forward: null, ...(signature ? { signature } : {}) };
    const params = { message, account: job.account, deadline: now() + sendTimeout - sendMargin };
    const res = await o.rpc('send', params, sendTimeout);
    if (res && res.ok) {
      o.afterSendOk(job.account, params, res.value);
      if (!(res.value && res.value.duplicate)) o.harvestSent(job.account, message);
    }
    return { res, firstFromSchedule };
  }

  /** Resultado do envio → próximo estado. */
  async function settle(job, res, { firstFromSchedule = false, manual = false } = {}) {
    if (jobs.get(job.id) !== job) return res; // excluído (conta removida) durante o envio
    if (res.ok) {
      done(job, res.value, { late: firstFromSchedule && !!job.lateBy });
      return res;
    }
    const e = res.error || { code: 'unknown' };
    const code = e.code;
    job.lastError = cleanError(e);
    if (code === 'canceled') {
      // Não dá para saber se saiu (prazo, motor reiniciado, o mesmo envio ainda em curso): o motor confere em Enviados
      job.verify = true;
      job.verifyAt = 0;
      save(job);
      return verify(job, { manual: false }).then(() => res);
    }
    if (code === 'auth' || code.startsWith('tls')) {
      // Senha/certificado recusados no SMTP: a conta pode continuar "online" (o IMAP aceita), então espera — no mínimo
      // 5 min entre as tentativas (nunca martela o servidor com a senha errada); a conta editada ou de volta online
      // (wake) tenta já
      const delay = Math.max(5 * 60 * 1000, RETRY_DELAYS[Math.min(job.retries || 0, RETRY_DELAYS.length - 1)]);
      job.retries = (job.retries || 0) + 1;
      job.state = 'retry';
      job.nextTry = now() + delay;
      save(job);
      log(`${label(job)} agendado falhou código=${code} tentativa=${job.attempts} próxima=${minutes(delay)} (ou quando a conta mudar)`);
      notifyFailure(job, code === 'auth' ? TEXT.auth : TEXT.tls);
      return res;
    }
    if (['invalid', 'too-large', 'not-found', 'unsupported'].includes(code) || (code === 'protocol' && e.smtp === 'refused')) {
      failJob(job, e);
      return res;
    }
    // Sem conexão, limite de envios ou recusa passageira: tenta de novo mais tarde (até 48 h desde a 1ª tentativa)
    const t = now();
    if (t - (job.firstTryAt || t) > RETRY_FOR) {
      failJob(job, e, TEXT.offline48);
      return res;
    }
    const delay = code === 'protocol' && e.smtp === 'limit' ? LIMIT_DELAY : RETRY_DELAYS[Math.min(job.retries || 0, RETRY_DELAYS.length - 1)];
    job.retries = (job.retries || 0) + 1;
    job.state = 'retry';
    job.nextTry = t + delay;
    save(job);
    log(`${label(job)} agendado falhou código=${code}${e.smtp ? ` smtp=${e.smtp}` : ''} tentativa=${job.attempts} próxima=${minutes(delay)}${manual ? ' (enviar agora)' : ''}`);
    return res;
  }

  /**
   * Conferir em Enviados (o envio pode ter saído). Automático: saiu = pronto; não está num servidor que grava a cópia
   * sozinho = manda de novo com o mesmo Message-ID (uma vez); o resto = 'uncertain'. manual ("Conferir em Enviados"):
   * nunca manda; devolve { found }. A conta que mudou de servidor ou de usuário (1.7.1): "não está" na caixa de agora não
   * diz nada da que enviou = { found: null, moved: true }; "está" continua valendo.
   */
  async function verify(job, { manual = false } = {}) {
    // O servidor ou o usuário da conta mudou depois do envio interrompido: a caixa nova não diz se a antiga mandou, e
    // um reenvio iria por outra conta — fica "Envio não confirmado" para a pessoa decidir
    const serverMoved = () => {
      job.verify = false;
      job.state = 'uncertain';
      job.nextTry = null;
      save(job);
      log(`${label(job)} agendado não conferido: a conta mudou de servidor ou usuário`);
      notifyFailure(job, TEXT.uncertain);
      return { found: null };
    };
    if (!manual && serverChanged(job)) return serverMoved();
    if (o.accountState(job.account) !== 'online' || !o.isOnline()) {
      // automático: confere quando a conta voltar; manual (um 'uncertain'): nunca vira automático (não reenviaria sozinho)
      if (!manual) {
        job.verify = true;
        job.verifyAt = 0;
      }
      return { found: null, offline: true };
    }
    const r = await o.rpc('findSent', { account: job.account, messageId: job.message.messageId, deadline: now() + findTimeout - 2000 }, findTimeout);
    if (jobs.get(job.id) !== job) return { found: null };
    const v = r.ok && r.value && typeof r.value === 'object' ? r.value : {};
    const moved = manual && v.found === false && serverChanged(job);
    const found = r.ok && !moved ? (v.found === true ? true : v.found === false ? false : null) : null;
    log(`${label(job)} agendado conferido em Enviados resultado=${found === true ? 'saiu' : found === false ? 'não está' : v.inFlight ? 'em andamento' : 'indefinido'}`);
    if (v.inFlight && !manual) {
      job.verify = true;
      job.verifyAt = now() + VERIFY_AGAIN;
      return { found: null };
    }
    job.verify = false;
    if (found === true) {
      done(job, { duplicate: true }, { late: false });
      return { found: true };
    }
    if (!manual && found === false && v.sentSaved === true && (job.resent || 0) < 1) {
      if (serverChanged(job)) return serverMoved(); // mudou enquanto conferia
      job.resent = (job.resent || 0) + 1;
      log(`${label(job)} agendado não está em Enviados (o servidor grava a cópia): enviando de novo`);
      const r2 = await attemptSend(job);
      if (r2 && r2.res) await settle(job, r2.res, { firstFromSchedule: false });
      return { found: false, resent: true };
    }
    if (job.state !== 'uncertain') {
      job.state = 'uncertain';
      job.nextTry = null;
      save(job);
      if (!manual) notifyFailure(job, TEXT.uncertain);
    } else save(job);
    return moved ? { found, moved } : { found };
  }

  /** Um agendado na hora (trava, fila da conta). */
  function run(job, { force = false, manual = false, check = false } = {}) {
    if (running.has(job.id)) return running.get(job.id);
    // "Conferir em Enviados" não envia: não ocupa (nem solta) a vez da conta
    if (!check) busy.set(job.account, job.id);
    const promise = (async () => {
      await null; // o corpo roda depois de a trava estar posta (um retorno síncrono soltaria a trava antes de ela existir)
      try {
        if (check) return { ok: true, value: await verify(job, { manual: true }) };
        if (job.verify) return { ok: true, value: await verify(job) };
        const t = now();
        if (!force) {
          if (job.state === 'scheduled' && t - job.sendAt > LATE_HOLD) {
            job.lateBy = t - job.sendAt;
            hold(job, 'late');
            return fail('canceled', TEXT.late);
          }
          if (job.state === 'retry' && job.lastAttemptAt && t - job.lastAttemptAt > LATE_HOLD) {
            hold(job, 'late');
            return fail('canceled', TEXT.late);
          }
          if (job.state === 'retry' && job.firstTryAt && t - job.firstTryAt > RETRY_FOR) {
            const code = (job.lastError && job.lastError.code) || 'offline';
            const text = code === 'auth' ? TEXT.auth : code.startsWith('tls') ? TEXT.tls : TEXT.offline48;
            failJob(job, job.lastError || { code: 'offline' }, text);
            return fail(code === 'auth' || code.startsWith('tls') ? code : 'offline', text);
          }
          if (serverChanged(job)) {
            hold(job, 'server');
            return fail('canceled', TEXT.server);
          }
        } else {
          dropStaleReply(job);
          job.serverKey = o.serverKey(job.account) || job.serverKey; // a pessoa mandou enviar: vale a conta como está
          job.heldReason = null;
        }
        const r = await attemptSend(job);
        if (!r.res) return r;
        return await settle(job, r.res, { firstFromSchedule: r.firstFromSchedule, manual });
      } catch (e) {
        log(`agendado: erro interno (${e.code || 'erro'})`);
        // parou no meio do envio: pode ter saído — confere em Enviados (nunca fica preso em 'sending')
        if (job.state === 'sending' && jobs.get(job.id) === job) {
          job.verify = true;
          job.verifyAt = now() + VERIFY_AGAIN;
          save(job);
        }
        return fail('unknown', 'Não foi possível enviar.');
      } finally {
        running.delete(job.id);
        if (!check) {
          if (busy.get(job.account) === job.id) busy.delete(job.account);
          freeAt.set(job.account, now() + gapMs);
        }
        o.changed(job.account);
        setTimer(() => tick('job'), 0);
      }
    })();
    running.set(job.id, promise);
    return promise;
  }

  /**
   * "Enviar agora", "Enviar mesmo assim" (anyway: só ele manda de novo um "Envio não confirmado") e o Enviar do editor
   * de um agendado.
   */
  async function sendNow(id, jobId, { fromEditor = false, anyway = false } = {}) {
    const job = jobOf(id, jobId);
    if (!job) return fail('not-found', TEXT.gone);
    if (running.has(job.id)) return fail('invalid', TEXT.busy);
    if (job.state === 'sending') return fail('invalid', TEXT.unconfirmed); // interrompido no meio: confere antes
    if (job.state === 'uncertain' && !anyway) return fail('invalid', TEXT.confirm);
    if (job.state === 'editing' && !fromEditor) return fail('invalid', TEXT.editing);
    if (job.corrupt) return fail('invalid', TEXT.corrupt);
    forgetNotices(job.id);
    const block = blockedBy(job);
    if (block || busy.has(job.account) || busy.size >= parallel || o.isSuspended() || !o.canRun()) {
      // Sem conexão agora (ou a conta enviando outro): sai na primeira chance, sem as regras de atraso
      job.state = 'retry';
      job.nextTry = null;
      job.heldReason = null;
      dropStaleReply(job);
      job.serverKey = o.serverKey(job.account) || job.serverKey;
      job.firstTryAt = now();
      job.lastAttemptAt = now();
      job.verify = false;
      save(job);
      o.changed(job.account);
      tick('enviar agora');
      return { ok: true, value: { id: job.id, queued: true, wait: block || 'busy' } };
    }
    job.verify = false;
    if (job.state !== 'scheduled') job.firstTryAt = null;
    const res = await run(job, { force: true, manual: true });
    if (!res.ok) return res;
    const info = sentInfo(job, res.value);
    return { ok: true, value: { id: job.id, sent: true, ...(info.duplicate ? { duplicate: true } : {}), ...(info.rejected.length ? { rejected: info.rejected } : {}), ...(info.sigSkipped ? { signature: 'skipped' } : {}) } };
  }

  // ---------- ações da tela ----------

  function editPreset(job) {
    const attachments = [];
    for (const f of job.files) {
      const token = o.tokens.add(job.account, path.join(job.dir, f.file), f.filename, f.size, job.id, TOKEN_TTL);
      attachments.push({ token, name: f.filename, size: f.size });
    }
    let sigBlock = null;
    if (job.sig.mode === 'snapshot') {
      const s = o.sigs.loadSnapshot(path.join(job.dir, 'sig'));
      if (s && typeof s.block === 'string') sigBlock = s.block;
    }
    const m = job.message;
    return {
      jobId: job.id,
      sendAt: job.sendAt,
      canceled: !!job.canceled,
      message: { to: m.to, cc: m.cc, bcc: m.bcc, subject: m.subject, text: m.text, inReplyTo: m.inReplyTo, references: m.references, replyTo: serverChanged(job) ? null : m.replyTo, messageId: m.messageId },
      attachments,
      sigRev: job.sig.mode === 'snapshot' ? job.sig.rev : null,
      sigBlock,
      forwarded: !!job.forwarded,
      // o editor de um "Envio não confirmado" pergunta antes de enviar ou agendar de novo (e manda anyway)
      uncertain: !!(job.before && job.before.state === 'uncertain'),
      // o título do editor (Responder/Encaminhar) e as regras dos modelos
      kind: m.inReplyTo || m.replyTo ? 'reply' : job.forwarded ? 'forward' : 'new',
    };
  }

  function openView(job) {
    const m = job.message || { to: [], cc: [], bcc: [], subject: '', text: '' };
    return { ...view(job), message: { to: m.to, cc: m.cc, bcc: m.bcc, subject: m.subject, text: m.text }, files: job.files.map((f) => ({ filename: f.filename, size: f.size })), sig: job.sig.mode, forwarded: !!job.forwarded };
  }

  /** scheduledAction { id, action, sendAt? } da tela. */
  async function action(id, req) {
    const p = req && typeof req === 'object' ? req : {};
    const job = jobOf(id, p.id);
    if (!job) return fail('not-found', TEXT.gone);
    const act = p.action;
    switch (act) {
      case 'open':
        return { ok: true, value: openView(job) };
      case 'sendNow':
      case 'sendAnyway':
        if (act === 'sendAnyway' && job.state !== 'uncertain') return fail('invalid', 'Pedido inválido.');
        return sendNow(id, job.id, { anyway: act === 'sendAnyway' });
      case 'check': {
        if (job.state !== 'uncertain') return fail('invalid', 'Pedido inválido.');
        if (running.has(job.id)) return fail('invalid', TEXT.busy);
        const r = await run(job, { check: true }).catch(() => null);
        const found = r && r.ok && r.value ? r.value.found : null;
        if (r && r.ok && r.value && r.value.offline) return fail('offline', 'Sem conexão com o servidor agora.');
        return { ok: true, value: { found: found === true ? true : found === false ? false : null, ...(r && r.ok && r.value && r.value.moved === true ? { moved: true } : {}) } };
      }
      case 'edit':
      case 'cancel': {
        if (job.corrupt) return fail('invalid', TEXT.corrupt);
        if (running.has(job.id)) return fail('invalid', TEXT.busy);
        // Interrompido no meio do envio e ainda sem conferir (a conta sem conexão ou sem senha): abre como "Envio não
        // confirmado" — fechar o editor devolve assim e mandar de novo passa pela pergunta
        if (job.state === 'sending') job.before = { state: 'uncertain', nextTry: null, heldReason: null, lastError: job.lastError || { code: 'canceled', message: TEXT.uncertain } };
        else if (job.state !== 'editing') job.before = { state: job.state, nextTry: job.nextTry || null, heldReason: job.heldReason || null, lastError: job.lastError || null };
        job.state = 'editing';
        job.canceled = act === 'cancel';
        job.verify = false;
        if (!save(job)) return fail('unknown', TEXT.write);
        o.tokens.dropJob(job.id);
        log(`${label(job)} agendado aberto no editor${job.canceled ? ' (envio cancelado)' : ''}`);
        o.changed(id);
        return { ok: true, value: editPreset(job) };
      }
      case 'restore': {
        if (job.state !== 'editing') return { ok: true, value: view(job) };
        const before = job.before || { state: 'scheduled' };
        const t = now();
        job.canceled = false;
        job.before = null;
        if (before.state === 'scheduled' || before.state === 'editing' || before.state === 'sending') {
          // Passou da hora com o editor aberto: espera a pessoa (nunca sai sozinho ao fechar o editor) — 'opened' diz
          // por quê; 'late' fica para mais de um dia de atraso (o texto da tela é outro)
          if (job.sendAt <= t) {
            job.state = 'held';
            job.heldReason = t - job.sendAt > LATE_HOLD ? 'late' : 'opened';
          } else job.state = 'scheduled';
        } else {
          job.state = before.state;
          job.nextTry = before.nextTry;
          job.heldReason = before.heldReason;
          job.lastError = before.lastError;
        }
        save(job);
        o.tokens.dropJob(job.id);
        o.changed(id);
        tick('restaurado');
        return { ok: true, value: view(job) };
      }
      case 'delete': {
        // 'sending' sem nada em curso = interrompido esperando conferir: dá para excluir (a pessoa decide)
        if (running.has(job.id)) return fail('invalid', TEXT.busy);
        jobs.delete(job.id);
        removeDir(job.dir);
        o.tokens.dropJob(job.id);
        log(`${label(job)} agendado excluído`);
        o.changed(id);
        tick('excluído');
        return { ok: true, value: { id: job.id, deleted: true } };
      }
      case 'reschedule': {
        if (job.corrupt) return fail('invalid', TEXT.corrupt);
        if (running.has(job.id)) return fail('invalid', TEXT.busy);
        if (job.state === 'sending') return fail('invalid', TEXT.unconfirmed);
        if (job.state === 'editing') return fail('invalid', TEXT.editing);
        // Reagendar um "Envio não confirmado" é mandar de novo: só com a pergunta da tela
        if (job.state === 'uncertain' && p.anyway !== true) return fail('invalid', TEXT.confirm);
        const when = checkSendAt(p.sendAt);
        if (when.error) return { ok: false, error: when.error };
        dropStaleReply(job);
        Object.assign(job, { sendAt: when.at, state: 'scheduled', attempts: 0, firstTryAt: null, lastAttemptAt: null, nextTry: null, lastError: null, lateBy: null, lateCause: null, heldReason: null, resent: 0, retries: 0, verify: false, wait: null, serverKey: o.serverKey(id) || job.serverKey });
        if (!save(job)) return fail('unknown', TEXT.write);
        forgetNotices(job.id);
        log(`${label(job)} agendado reagendado em=${minutes(job.sendAt - now())}`);
        o.changed(id);
        tick('reagendado');
        return { ok: true, value: view(job) };
      }
      default:
        return fail('invalid', 'Pedido inválido.');
    }
  }

  // ---------- avisos ----------

  function firstName(job) {
    const m = job.message || { to: [] };
    const a = [...m.to, ...(m.cc || []), ...(m.bcc || [])][0];
    if (!a) return '';
    return String(a.name || a.address || '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 80);
  }

  const LATE_CAUSE = {
    closed: 'o Palette estava fechado',
    offline: 'não havia conexão com o servidor',
  };

  /** Saiu: aviso (silenciada = sem aviso, a não ser que o servidor tenha recusado alguém na entrega). */
  function notifySent(job, late, info = {}) {
    const account = o.accountOf(job.account);
    if (!account) return;
    const rejected = (info.rejected || []).length;
    const title = rejected ? `E-mail agendado enviado com recusas · ${account.name}` : late ? `Enviado com atraso · ${account.name}` : `E-mail agendado enviado · ${account.name}`;
    const subject = String((job.message && job.message.subject) || '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 200);
    const who = firstName(job);
    let body = late ? `Estava agendado para ${formatWhen(job.sendAt)}; ${LATE_CAUSE[job.lateCause] || 'o computador estava dormindo ou sem conexão'}.` : `Para ${who || 'destinatário'}${o.showSubject() && subject ? `: ${subject}` : ''}`;
    if (rejected) body += `${/[.:]$/.test(body) ? '' : '.'} O servidor recusou ${rejected === 1 ? '1 destinatário' : `${rejected} destinatários`}: confira os endereços.`;
    if (info.sigSkipped) body += `${/[.:]$/.test(body) ? '' : '.'} Foi sem a imagem da assinatura.`;
    if (account.muted && !rejected) {
      record({ account: job.account, scheduled: job.id, title, body, suppressed: 'muted' });
      return;
    }
    const onClick = o.openView(job.account, job.id);
    const note = o.notify(title, body, onClick);
    record({ account: job.account, scheduled: job.id, title, body, shown: !!note, onClick });
  }

  /** Falha avisa mesmo com a conta silenciada: é o e-mail que a própria pessoa mandou. Uma vez por agendado e motivo. */
  function notifyFailure(job, reason) {
    if (!reason) return;
    const account = o.accountOf(job.account);
    if (!account) return;
    const key = `${job.id}:${reason}`;
    if (waitNotified.has(key)) return;
    waitNotified.add(key);
    const title = `E-mail agendado não saiu · ${account.name}`;
    const body = `${String(reason).replace(/\.$/, '')}. Ele continua em Agendados.`;
    const onClick = o.openView(job.account, job.id);
    const note = o.notify(title, body, onClick);
    record({ account: job.account, scheduled: job.id, title, body, shown: !!note, onClick, failure: true });
  }

  /** Na hora, mas a conta sem senha (Linux sem chaveiro) ou recusada: um aviso por conta e motivo nesta sessão. */
  function notifyWait(accountId, block, list) {
    if (block === 'offline') return; // sem rede: sai quando voltar (o chip diz)
    const account = o.accountOf(accountId);
    if (!account) return;
    const key = `${accountId}:wait:${block}`;
    if (waitNotified.has(key)) return;
    waitNotified.add(key);
    // Senha/certificado recusados num envio já avisaram (notifyFailure) por agendado: não repete o mesmo aviso
    const reason = block === 'auth' ? TEXT.auth : block === 'tls' ? TEXT.tls : null;
    if (reason && list.every((j) => waitNotified.has(`${j.id}:${reason}`))) return;
    if (reason) for (const j of list) waitNotified.add(`${j.id}:${reason}`);
    const n = ofAccount(accountId).filter((j) => j.state === 'scheduled' || j.state === 'retry' || j.verify).length || list.length;
    let title;
    let body;
    if (block === 'password') {
      title = `Digite a senha para enviar ${n === 1 ? '1 agendado' : `${n} agendados`}`;
      body = `${account.name}: a senha não fica guardada neste computador. Abra a conta e digite a senha.`;
    } else {
      title = `E-mail agendado não saiu · ${account.name}`;
      body = `${block === 'auth' ? TEXT.auth : TEXT.tls}. Ele continua em Agendados.`;
    }
    const onClick = o.openView(accountId, list[0] && list[0].id);
    const note = o.notify(title, body, onClick);
    record({ account: accountId, scheduled: list[0] && list[0].id, title, body, shown: !!note, onClick, failure: true, wait: block });
    log(`conta="${String(account.name).replace(/"/g, "'")}" agendados esperando motivo=${block} n=${n}`);
  }

  // ---------- conta, pastas, saída ----------

  /** A conta mudou (editada, senha digitada, voltou a ficar online): o que esperava por senha/certificado tenta já. */
  function wake(id, reason) {
    for (const job of ofAccount(id)) {
      if (job.state !== 'retry' || !job.lastError || !(job.lastError.code === 'auth' || String(job.lastError.code).startsWith('tls'))) continue;
      if (job.nextTry != null) {
        job.nextTry = null;
        save(job);
      }
    }
    tick(reason);
  }

  /** A tela da conta (re)carregou: um editor de agendado que estava aberto sumiu junto. */
  function viewLoaded(id) {
    let n = 0;
    for (const job of ofAccount(id)) {
      if (job.state !== 'editing') continue;
      interrupted(job);
      save(job);
      o.tokens.dropJob(job.id);
      n++;
    }
    if (n) {
      log(`agendados: ${n} em edição voltaram a esperar (a tela recarregou)`);
      o.changed(id);
    }
  }

  /** Pasta renomeada ou apagada: o original de uma resposta agendada segue o caminho novo (apagada = sem \Answered). */
  function folderChanged(id, from, to) {
    let n = 0;
    for (const job of ofAccount(id)) {
      const ref = job.message && job.message.replyTo;
      if (!ref || ref.folder !== from) continue;
      job.message.replyTo = to ? { folder: to, uid: ref.uid } : null;
      save(job);
      n++;
    }
    if (n) log(`agendados: ${n} resposta(s) seguiram a pasta do original`);
  }

  /** Conta removida: os agendados dela saem (os carregados e os que estão no disco sem carregar). */
  function removeAccount(id) {
    for (const job of ofAccount(id)) {
      jobs.delete(job.id);
      o.tokens.dropJob(job.id);
      if (!removeDir(job.dir)) throw Object.assign(new Error('agendado'), { code: 'EBUSY' });
    }
    let root;
    let names = [];
    try {
      root = realRoot();
      names = fs.readdirSync(root).filter(isUuid);
    } catch {
      return;
    }
    for (const name of names) {
      try {
        const raw = JSON.parse(fs.readFileSync(path.join(root, name, 'job.json'), 'utf8'));
        if (raw && raw.account === id) removeDir(path.join(root, name));
      } catch {}
    }
  }

  /** Faxina da partida: pastas postas de lado (.corrupt) há mais de 30 dias. */
  function sweep() {
    let root;
    let names;
    try {
      root = realRoot();
      names = fs.readdirSync(root);
    } catch {
      return;
    }
    for (const name of names) {
      if (!/^[0-9a-f-]{36}\.corrupt$/.test(name)) continue;
      try {
        const st = fs.lstatSync(path.join(root, name));
        if (now() - st.mtimeMs > CORRUPT_KEEP) removeDir(path.join(root, name));
      } catch {}
    }
  }

  const countOf = (id) => ofAccount(id).length;

  /** Quantos vão sair nas próximas `ms` (ou já deviam ter saído): o aviso ao sair. */
  function dueWithin(ms) {
    const limit = now() + ms;
    let n = 0;
    for (const job of jobs.values()) {
      if (job.state === 'scheduled' && job.sendAt <= limit) n++;
      else if (job.state === 'retry' || job.state === 'sending') n++;
    }
    return n;
  }

  function stop() {
    stopped = true;
    clearTimer(timer);
    timer = null;
    if (blockId != null && o.blocker) {
      try {
        o.blocker.stop(blockId);
      } catch {}
      blockId = null;
    }
  }

  return {
    load,
    rescan,
    schedule,
    list,
    action,
    summary,
    count: countOf,
    dueWithin,
    tick,
    wake,
    viewLoaded,
    folderChanged,
    removeAccount,
    sweep,
    stop,
    minLeadMs: minLead,
    // testes
    _jobs: jobs,
    _running: running,
    _blocking: () => blockId != null,
  };
}

/**
 * O aviso ao sair com agendados (main.js) → quantos saem nas próximas 24 h, ou 0 quando não se pergunta: smoke, a
 * instalação de uma atualização, o sistema desligando ou a sessão terminando (inclusive o SIGTERM do logout no Linux),
 * sem janela ou "Não perguntar de novo". due() → o dueWithin do agendador (só chamado quando o aviso vale).
 */
function quitWarnCount({ smoke = false, installing = false, shutdown = false, sessionEndingAt = 0, now = Date.now(), setting, hasWindow = false, due } = {}) {
  if (smoke || installing || shutdown || now - (sessionEndingAt || 0) < 60000 || !hasWindow || setting === false || typeof due !== 'function') return 0;
  try {
    const n = due();
    return Number.isInteger(n) && n > 0 ? n : 0;
  } catch {
    return 0;
  }
}

module.exports = { createScheduler, quitWarnCount, formatWhen, inside, MAX_JOBS, MAX_FILES, MAX_MESSAGE_BYTES, MIN_LEAD, LATE_HOLD, RETRY_FOR, RETRY_DELAYS };
