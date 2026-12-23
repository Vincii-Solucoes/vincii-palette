'use strict';
// Motor de e-mail do Palette (roda no utilityProcess "Palette Mail"; contrato §2). Por conta: uma conexão VIGIA em IDLE
// na Entrada (não lidas, e-mails novos, reconexão com recuo) e uma conexão de TRABALHO aberta sob demanda para a tela
// (pastas, lista, abrir, mover), com as operações em fila e fechada após 5 min sem uso. O envio vai por SMTP
// (nodemailer) numa conexão própria por mensagem; a cópia em Enviados, em segundo plano, numa conexão IMAP curta só
// dela (o APPEND grande não segura a fila da tela).
// Fala com o main só por mensagens: { type: 'call' } → { type: 'result' }, e { type: 'event' } espontâneos.
// Nunca registra nem devolve em log senha, endereço de terceiros, assunto ou corpo: o log leva host, porta, estado,
// códigos de erro, capacidades e tempos.
const fsp = require('node:fs/promises');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { pipeline } = require('node:stream/promises');
const { AsyncLocalStorage } = require('node:async_hooks');
const { ImapFlow } = require('imapflow');
const nodemailer = require('nodemailer');
// Funções do próprio imapflow (as que ele usa no SELECT/STATUS): saber se o nome listado volta igual no comando e se o
// servidor tem LIST-STATUS (contando o IMAP4rev2). Sem elas (outra versão do pacote), as duas conferências ficam de fora
let imapTools = null;
try {
  imapTools = require('imapflow/lib/tools.js');
} catch {
  imapTools = null;
}
const { MailError, mailError, mapError, mapFolderError, logCodes, networkCode, isConnectionLimit, smtpRetryHint } = require('./errors');
const { tlsOptions, probeCertificate, EHLO_NAME } = require('./tlsprobe');
const { buildFolderList, findSpecial, personalPath, subtreeOf, isInbox } = require('./folders');
const criteria = require('./criteria');
const P = require('./parse');
const C = require('./compose');
const SIG = require('./signature');
const V = require('./validate');

// Reconexão do vigia: 2 s, 10 s, 30 s, 2 min, 5 min (e 5 min dali em diante). O recuo volta ao começo depois de 1 min
// online ou num reconnect().
const BACKOFF = [2000, 10000, 30000, 120000, 300000];
const STABLE_AFTER = 60 * 1000;
const WORK_IDLE_CLOSE = 5 * 60 * 1000;
// Prazos das operações (menores que os do main, para o motor limpar a conexão antes de o main desistir)
const OP_TIMEOUT = 28 * 1000;
// Operação com prazo do main (deadline): a que não começou a mexer no servidor até 1 s antes dele é recusada
const DEADLINE_START_MARGIN = 1000;
const OP_TIMEOUT_LONG = 55 * 1000;
const OP_TIMEOUT_SAVE = 170 * 1000;
const SMTP_TIMEOUT = 150 * 1000;
// Envio sem prazo do main (teste do motor): o SMTP só começa se ainda couber nos 225 s
const SEND_DEFAULT_BUDGET = 225 * 1000;
// Login da conexão de trabalho: o imapflow só limita TCP/TLS e a saudação; CAPABILITY/LOGIN/NAMESPACE ficariam no
// socketTimeout de 5 min (a fila inteira da tela parada)
const WORK_CONNECT_TIMEOUT = 25 * 1000;
const WATCH_TASK_TIMEOUT = 90 * 1000;
// Conta parada por certificado tenta de novo sozinha a cada 30 min (e em todo reconnect)
const TLS_RETRY_MS = 30 * 60 * 1000;
// Message-IDs enviados com sucesso, por conta (reenvio confirmado depois de resultado incerto não duplica)
const SENT_IDS_TTL = 24 * 60 * 60 * 1000;
const SENT_IDS_MAX = 1000;
// Erros internos contidos (somando as contas): acima disso num minuto, o motor desiste e reinicia (o main recria)
const CONTAIN_MAX_PER_MINUTE = 20;
const TEST_TIMEOUT = 25 * 1000;
const LOGOUT_TIMEOUT = 1800;
// Mensagem acima disso abre "truncada": cabeçalhos + texto (até 2 MB por parte) e anexos pela BODYSTRUCTURE
const MAX_SOURCE = 30 * 1024 * 1024;
const TRUNCATED_TEXT_MAX = 2 * 1024 * 1024;
// Cache de anexos das mensagens abertas (para salvar e encaminhar sem baixar de novo): até 3 mensagens e 30 MB, e cada
// uma sai depois de 5 min sem uso (1.7; antes eram 80 MB sem prazo: 38 MB ficavam parados até o próximo anexo). Os
// 5 min deixam salvar sem rede o anexo de uma mensagem que acabou de ser lida.
const CACHE_MAX_MESSAGES = 3;
const CACHE_MAX_BYTES = 30 * 1024 * 1024;
const CACHE_TTL_MS = 5 * 60 * 1000;
const CACHE_SWEEP_MS = 60 * 1000;
const NEW_FETCH_MAX = 50;
// Sugestões de endereços (1.6.0): os destinatários das últimas mensagens de Enviados, uma vez por conta
const CONTACTS_SEED_MESSAGES = 300;
const CONTACTS_SEED_MAX = 1000;
const FOLDER_CACHE_TTL = 10 * 60 * 1000;
// Gerenciar pastas (1.6.0): profundidade máxima de uma pasta nova (níveis 0 a 7), quantas pastas um apagar leva no
// máximo e por quanto tempo um CREATE sem resposta (prazo, queda) conta como "fui eu" se o servidor disser que já existe
const FOLDER_MAX_LEVEL = 7;
const DELETE_MAX_FOLDERS = 200;
const RECENT_CREATE_MS = 10 * 60 * 1000;
// Renomear: as assinaturas seguem a pasta (SUBSCRIBE/UNSUBSCRIBE) por no máximo isto depois do RENAME
const SUBSCRIBE_BUDGET = 10 * 1000;
const FOLDER_RESERVED = new Set(['inbox', 'entrada', '[gmail]', '[google mail]']);
// Lista e busca com mensagem que o servidor se recusa a entregar: no máximo isto de comandos FETCH para isolar as
// recusadas, e só até 3 s antes do prazo da operação (o que não deu tempo conta como pulado)
const TOLERANT_MAX_COMMANDS = 40;
const TOLERANT_DEADLINE_MARGIN = 3000;
// Servidor sem LIST-STATUS: STATUS da Entrada e das especiais primeiro, das outras enquanto couber neste tempo
const FOLDER_STATUS_BUDGET = 8000;
// Recusa do comando inteiro, não de uma mensagem: pasta que sumiu, limite/indisponibilidade, servidor pedindo calma,
// sem permissão (códigos da RFC 5530 e o texto do Gmail "Account exceeded command or bandwidth limits")
const COMMAND_REFUSAL_CODES = new Set(['UNAVAILABLE', 'LIMIT', 'INUSE', 'THROTTLED', 'OVERQUOTA', 'NONEXISTENT', 'TRYCREATE', 'NOPERM']);
const COMMAND_REFUSAL_RE = /exceeded|bandwidth|throttl|try again later|rate limit/i;
// Pedido que esperava a vez na fila quando a conta trocou de caixa (1.7.1): as UIDs e pastas dele são da caixa de antes
const BOX_MOVED_TEXT = 'A conta mudou de servidor ou de usuário.';
// O servidor encerrou a conexão (BYE) de novo na repetição da operação: não é a rede
const BYE_TEXT = 'O servidor encerrou a conexão ao ler as mensagens desta pasta — pode haver uma mensagem danificada no servidor. Tente de novo mais tarde.';
// 1º envio: procura o Message-ID em Enviados depois de 2 s, 3,5 s e 5 s (o servidor que grava sozinho já gravou)
const SENT_CHECK_DELAYS = [2000, 1500, 1500];
// Servidor que recusou a conexão a mais da cópia em Enviados (limite de conexões): as cópias vão pela fila da conexão
// de trabalho por este tempo, sem tentar a conexão própria a cada envio
const SHARED_SENT_FOR = 30 * 60 * 1000;
// Tela recusada por limite de conexões com a cópia em Enviados na conexão própria: a cópia fecha e a tela espera isto
// antes de tentar de novo
const YIELD_WAIT = 500;
const LOG_PER_MINUTE = 40;

// Resumo da lista e da busca: References (só esse cabeçalho) e o id de conversa do servidor (THREADID ou X-GM-THRID; o
// imapflow só pede se o servidor tiver) para agrupar conversas na tela
const SUMMARY_QUERY = { uid: true, flags: true, envelope: true, bodyStructure: true, size: true, internalDate: true, headers: ['references'], threadId: true };
// Busca que o SEARCH só aproxima ("Com anexo" fora do Gmail: o Content-Type do topo; contato: "contém") e o motor confere,
// em blocos do tamanho da página — no máximo estes blocos por página, e sem começar um bloco a menos disto do prazo
const ATTACH_CHUNKS = 4;
const ATTACH_DEADLINE_MARGIN = 5000;
// Conversa (1.6.0): até tantas mensagens por pasta (as mais novas), trecho das mais novas com os primeiros bytes do
// texto (BODY.PEEK, não marca lida) e só com folga no prazo
const THREAD_MAX = 100;
const THREAD_RELATED_MAX = 50;
const THREAD_SNIPPETS = 30;
// Candidatas examinadas (assunto, rascunho, cópia) antes do limite: até tantas vezes o limite
const THREAD_EXAMINE_FACTOR = 3;
const SNIPPET_BYTES = 2048;
// Parte HTML: o <head>/<style> do Outlook e das newsletters passa fácil de 2 KB antes do texto
const SNIPPET_BYTES_HTML = 8192;
const SNIPPET_MIN_LEFT = 10000;
// Fila da conta: a conversa (thread) cede a vez a operações da tela que chegaram depois dela, até tantas vezes
const LOW_DEFER_MAX = 4;
// Esvaziar Lixeira e Spam (1.7): cada chamada é uma fatia de até EMPTY_SLICE_MS (a tela repete) — abrir uma mensagem no
// meio espera no máximo o fim da fatia em curso. Blocos da lista de UIDs que miram 1–4 s: começam em EMPTY_CHUNK,
// dobram abaixo de EMPTY_FAST_MS e caem pela metade acima de EMPTY_SLOW_MS, entre EMPTY_CHUNK_MIN e EMPTY_CHUNK_MAX.
// Nenhum bloco começa com menos de EMPTY_MARGIN_MS até o prazo (o bloco e a conferência cabem)
const EMPTY_SLICE_MS = 8000;
const EMPTY_CHUNK = 2000;
const EMPTY_CHUNK_MIN = 250;
const EMPTY_CHUNK_MAX = 20000;
const EMPTY_FAST_MS = 1000;
const EMPTY_SLOW_MS = 4000;
const EMPTY_MARGIN_MS = 10000;
// O ID do IMAP leva só o nome do app (sem versão, sistema ou endereço de suporte)
const CLIENT_INFO = { name: 'Palette', vendor: 'Vincii', version: false, 'support-url': false };

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const TIMEOUT = 'PALETTE_TIMEOUT';

/** Corre a promessa contra um prazo; estourou = onTimeout() e erro com code PALETTE_TIMEOUT. */
function withTimeout(promise, ms, onTimeout) {
  let timer = null;
  const guard = new Promise((resolve, reject) => {
    timer = setTimeout(() => {
      try {
        if (onTimeout) onTimeout();
      } catch {
        // nada
      }
      reject(Object.assign(new Error('Tempo esgotado.'), { code: TIMEOUT }));
    }, Math.max(1, ms));
  });
  return Promise.race([promise, guard]).finally(() => clearTimeout(timer));
}
const isTimeout = (err) => !!err && err.code === TIMEOUT;

function isoDate(value) {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** Texto de log seguro: sem controles, sem endereços, sem o que vem entre aspas (nome de pasta, texto do servidor). */
function cleanLogText(s) {
  return String(s == null ? '' : s)
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/[^\s@"'<>()[\]]+@[^\s@"'<>()[\]]+/g, '<endereço>')
    .replace(/"[^"]*"/g, '"…"')
    .slice(0, 160)
    .trim();
}

/** Conjunto IMAP compacto de números em ordem crescente e sem repetição: [1,2,3,5,7,8] → "1:3,5,7:8". */
function seqSet(items) {
  const out = [];
  let start = null;
  let prev = null;
  const flush = () => out.push(start === prev ? String(start) : `${start}:${prev}`);
  for (const n of items) {
    if (start !== null && n === prev + 1) {
      prev = n;
      continue;
    }
    if (start !== null) flush();
    start = n;
    prev = n;
  }
  if (start !== null) flush();
  return out.join(',');
}

/** O servidor tem a capacidade (com o IMAP4rev2, que inclui várias, quando o imapflow sabe dizer). */
function hasCapability(client, cap) {
  if (imapTools && typeof imapTools.hasCapability === 'function') {
    try {
      return !!imapTools.hasCapability(client, cap);
    } catch {
      // cai na conferência simples
    }
  }
  return !!(client && client.capabilities && client.capabilities.has(cap));
}

/**
 * Mapa de UIDs de um MOVE/COPY (1.7): os pares do COPYUID cuja origem foi pedida e cujo destino é uma UID válida (um
 * servidor estranho não põe outras mensagens no "Desfazer"), em ordem; destino repetido fica só no 1º. Sem COPYUID: []
 * com UIDPLUS (nada saiu) e null sem ele.
 */
function moveMap(r, uids, uidplus) {
  if (!r || !(r.uidMap instanceof Map)) return uidplus ? [] : null;
  const asked = new Set(uids);
  const seen = new Set();
  const out = [];
  for (const [from, to] of r.uidMap) {
    if (!asked.has(from) || !Number.isInteger(to) || to < 1 || to > 0xffffffff || seen.has(to)) continue;
    seen.add(to);
    out.push([from, to]);
  }
  return out.sort((a, b) => a[0] - b[0]);
}

/**
 * O nome que o servidor listou não volta igual no comando: sem UTF8=ACCEPT o imapflow decodifica o mUTF-7 da lista e
 * codifica de novo no SELECT/STATUS. Servidor fora do padrão que lista "&" sem escape ("P&D" → SELECT "P", "RH & DP" →
 * "RH  DP") faria o comando ir para outra pasta (ou para nenhuma), e o imapflow não tem como mandar o nome cru: a pasta
 * fica marcada e não abre (unreachable). Só o "&" muda o nome na volta; bytes de 8 bits crus sem "&" ("Orçamentos")
 * vão como o mUTF-7 do mesmo nome ("Or&AOc-amentos", como na 1.5.0): o servidor que aceita mUTF-7 abre a pasta certa,
 * o outro responde que ela não existe (a tela marca a pasta) — nunca abre outra.
 */
function unreachablePath(client, entry) {
  if (!imapTools || typeof imapTools.encodePath !== 'function' || !entry || typeof entry.pathAsListed !== 'string') return false;
  if (!entry.pathAsListed.includes('&')) return false;
  try {
    return imapTools.encodePath(client, imapTools.decodePath(client, entry.pathAsListed)) !== entry.pathAsListed;
  } catch {
    return false;
  }
}

/**
 * O NO/BAD é do comando inteiro (ver COMMAND_REFUSAL_CODES), não de uma mensagem que o servidor não consegue entregar:
 * isolar pediria dezenas de comandos e esconderia o erro. O imapflow não põe o código da resposta no erro do FETCH: ele
 * fica no erro (serverResponseCode) para o log e o mapError ([NONEXISTENT] → not-found).
 */
function commandRefusal(err) {
  if (!err || typeof err !== 'object') return false;
  if (!err.serverResponseCode && imapTools && typeof imapTools.getStatusCode === 'function') {
    try {
      const code = imapTools.getStatusCode(err.response);
      if (code) err.serverResponseCode = code;
    } catch {
      // sem código
    }
  }
  if (COMMAND_REFUSAL_CODES.has(String(err.serverResponseCode || '').toUpperCase())) return true;
  if (err.mailboxMissing || mapError(err).code === 'not-found') return true;
  return COMMAND_REFUSAL_RE.test(typeof err.responseText === 'string' ? err.responseText.slice(0, 300) : '');
}

const capabilityList = (client) =>
  [...((client && client.capabilities && client.capabilities.keys()) || [])]
    .map(String)
    .filter((c) => /^[A-Za-z0-9=+._-]{1,60}$/.test(c))
    .slice(0, 80);

/** Mensagem de texto truncada no meio de um caractere UTF-8: tenta sem os últimos bytes antes de cair no windows-1252. */
function decodeTruncated(buf) {
  const strict = new TextDecoder('utf-8', { fatal: true });
  for (let cut = 0; cut <= 3 && cut < buf.length; cut++) {
    try {
      return strict.decode(cut ? buf.subarray(0, buf.length - cut) : buf);
    } catch {
      // tenta o próximo corte
    }
  }
  return P.decodeAuto(buf);
}

async function readStream(stream, max) {
  const chunks = [];
  let size = 0;
  for await (const chunk of stream) {
    const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += b.length;
    if (size > max) {
      chunks.push(b.subarray(0, b.length - (size - max)));
      size = max;
      if (typeof stream.destroy === 'function') stream.destroy();
      break;
    }
    chunks.push(b);
  }
  return Buffer.concat(chunks, size);
}

/** Grava no caminho dado pelo main: arquivo temporário na mesma pasta + rename (nunca deixa arquivo pela metade). */
async function writeFileSafe(target, source) {
  const tmp = path.join(path.dirname(target), `.${path.basename(target).slice(0, 80)}.${crypto.randomBytes(6).toString('hex')}.part`);
  try {
    let size;
    if (Buffer.isBuffer(source)) {
      await fsp.writeFile(tmp, source, { flag: 'wx', mode: 0o600 });
      size = source.length;
    } else {
      await pipeline(source, fs.createWriteStream(tmp, { flags: 'wx', mode: 0o600 }));
      size = (await fsp.stat(tmp)).size;
    }
    await fsp.chmod(tmp, 0o644).catch(() => {});
    await fsp.rename(tmp, target);
    return size;
  } catch (err) {
    await fsp.unlink(tmp).catch(() => {});
    throw err;
  }
}

function fileError(err) {
  if (err instanceof MailError) return err;
  const code = err && err.code;
  if (code === 'ENOENT') return mailError('not-found', 'A pasta escolhida não existe mais.');
  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') return mailError('invalid', 'Sem permissão para gravar nessa pasta.');
  if (code === 'ENOSPC' || code === 'EDQUOT') return mailError('too-large', 'Não há espaço no disco para gravar o anexo.');
  return null;
}

/** Tamanho do próximo bloco do esvaziar, pelo tempo (ms) que o bloco de `n` UIDs levou (pura; testada no edge-test). */
function nextEmptyChunk(n, ms) {
  const size = Number.isInteger(n) && n > 0 ? n : EMPTY_CHUNK;
  if (ms < EMPTY_FAST_MS) return Math.min(EMPTY_CHUNK_MAX, Math.max(EMPTY_CHUNK_MIN, size * 2));
  if (ms > EMPTY_SLOW_MS) return Math.max(EMPTY_CHUNK_MIN, Math.min(EMPTY_CHUNK_MAX, Math.floor(size / 2)));
  return Math.min(EMPTY_CHUNK_MAX, Math.max(EMPTY_CHUNK_MIN, size));
}

/**
 * Chave opaca da caixa (1.7): os 16 primeiros hex do sha256 de "host em minúsculas|porta|usuário IMAP (ou o e-mail)".
 * Vai com a lista, a busca, a mensagem aberta, o plano do esvaziar e o resultado do mover; volta com o que age em UIDs
 * já mostradas (a fatia do esvaziar, o "Desfazer", o apagar de vez): outra caixa = recusa antes do SELECT (a UIDVALIDITY
 * só é única dentro de uma caixa). Só depende da configuração: vale com o motor recriado; senha e certificado não mudam
 * a caixa. O main (service.js) tem a mesma conta, copiada (processos diferentes). Pura; testada no edge-test.
 */
function boxKey(config) {
  const imap = (config && config.imap) || {};
  const host = String(imap.host || '').trim().toLowerCase();
  const user = String(imap.user == null ? '' : imap.user).trim();
  const who = user || String((config && config.email) || '').trim();
  return crypto.createHash('sha256').update(`${host}|${Number(imap.port)}|${who}`).digest('hex').slice(0, 16);
}

// ---------------------------------------------------------------------------------------------------------------

function createEngine({ send, env = {} } = {}) {
  const smoke = !!(env && env.PALETTE_SMOKE);
  const accounts = new Map();
  const sinks = new WeakMap(); // cliente imapflow → { lastError } (último erro de comando que o imapflow só registrou)
  const yieldedClients = new WeakSet(); // conexões da cópia em Enviados fechadas para ceder a vaga à tela
  const cache = new Map(); // chave → { account, folder, uid, uidValidity, attachments, bytes, usedAt } (ordem = LRU)
  // PALETTE_MAIL_CACHE_TTL_MS (testes) só encurta o prazo do cache de anexos
  const cacheTtl = (() => {
    const v = Number(env && env.PALETTE_MAIL_CACHE_TTL_MS);
    return Number.isSafeInteger(v) && v > 0 && v < CACHE_TTL_MS ? v : CACHE_TTL_MS;
  })();
  // PALETTE_MAIL_EMPTY_CHUNK / PALETTE_MAIL_EMPTY_SLICE_MS (testes): bloco fixo do esvaziar e fatia mais curta
  const emptyChunkFixed = (() => {
    const v = Number(env && env.PALETTE_MAIL_EMPTY_CHUNK);
    return Number.isSafeInteger(v) && v > 0 && v <= EMPTY_CHUNK_MAX ? v : null;
  })();
  const emptySliceMs = (() => {
    const v = Number(env && env.PALETTE_MAIL_EMPTY_SLICE_MS);
    return Number.isSafeInteger(v) && v > 0 && v < EMPTY_SLICE_MS ? v : EMPTY_SLICE_MS;
  })();
  let cacheSweep = null;
  // Contexto assíncrono de cada conexão (vigia, trabalho, SMTP, teste): tudo que nasce dela (socket, timers, eventos)
  // herda { acc } ou { test }, e o uncaughtException do worker descobre de quem é o erro (contain)
  const als = new AsyncLocalStorage();
  const containLog = { start: 0, count: 0 };
  let shuttingDown = false;

  const post = (message) => {
    try {
      send(message);
    } catch {
      // o canal com o main fechou: nada a fazer
    }
  };
  const event = (account, name, data) => post({ type: 'event', account, name, data });
  const engineLog = (message) => event(null, 'log', { message: cleanLogText(message) });

  // ---------- contas ----------

  function newAccount(id) {
    const acc = {
      id,
      config: null,
      secret: null,
      key: null,
      started: false,
      forgotten: false,
      halted: null, // 'auth' | 'tls'
      haltError: null,
      state: null,
      watchGen: 0,
      watcher: null,
      backoff: 0,
      retryTimer: null,
      stableTimer: null,
      capsLogged: false,
      inbox: { uidValidity: null, maxSeenUid: null },
      unread: null,
      work: null,
      queue: Promise.resolve(),
      waiting: 0, // operações da tela na fila que ainda não começaram (fora as de prioridade baixa)
      folderCache: null,
      noListStatus: false, // o servidor anuncia LIST-STATUS mas recusa o RETURN (STATUS): contagens pelo orçamento
      recentCreates: new Map(), // caminho → quando o CREATE saiu sem resposta certa (ver createFolder)
      changedTimers: new Map(),
      logWindow: { start: 0, count: 0, dropped: 0 },
      sentIds: new Map(), // Message-ID → quando o SMTP aceitou (24 h)
      sendingIds: new Set(), // Message-IDs com envio em andamento
      sentChain: Promise.resolve(), // cópias em Enviados em segundo plano, uma de cada vez
      sentClient: null, // conexão própria da cópia em andamento
      sentGen: 0, // muda no closeAll: a cópia em andamento não reconecta
      sharedSentUntil: 0, // até quando as cópias vão pela fila da tela (servidor recusou a conexão a mais)
      bgSpentMs: 0, // tempo total que trabalhos de fundo ocuparam a fila da tela (withWork background)
      bgSince: 0, // início do trabalho de fundo em curso na fila (0 = nenhum)
    };
    acc.log = (message) => accountLog(acc, message);
    return acc;
  }

  function accountLog(acc, message) {
    const now = Date.now();
    const w = acc.logWindow;
    if (now - w.start > 60000) {
      if (w.dropped) event(acc.id, 'log', { message: `(${w.dropped} linhas de diagnóstico omitidas)` });
      w.start = now;
      w.count = 0;
      w.dropped = 0;
    }
    if (++w.count > LOG_PER_MINUTE) {
      w.dropped++;
      return;
    }
    event(acc.id, 'log', { message: cleanLogText(message) });
  }

  /** Conta conhecida e configurada; senão 'offline' (o motor pode ter reiniciado e ainda não recebeu a config). */
  function need(id) {
    const acc = accounts.get(V.accountId(id));
    if (!acc || !acc.config || acc.forgotten) throw mailError('offline', 'A conta de e-mail ainda não está pronta. Tente de novo em instantes.');
    return acc;
  }

  function emitState(acc, state, extra = {}) {
    acc.state = state;
    const data = { state };
    if (extra.message) data.message = extra.message;
    if (extra.error) data.error = extra.error instanceof MailError ? extra.error.toJSON() : extra.error;
    if (Number.isFinite(extra.retryIn)) data.retryIn = extra.retryIn;
    event(acc.id, 'state', data);
  }

  /** 'changed' por pasta, agrupado em 250 ms (cem EXPUNGE seguidos = um aviso). */
  function emitChanged(acc, folder) {
    if (!folder || acc.forgotten || acc.changedTimers.has(folder)) return;
    acc.changedTimers.set(
      folder,
      setTimeout(() => {
        acc.changedTimers.delete(folder);
        if (accounts.get(acc.id) === acc && !acc.forgotten) event(acc.id, 'changed', { folder });
      }, 250),
    );
  }

  function setUnread(acc, n) {
    if (!Number.isInteger(n) || n < 0 || n === acc.unread) return;
    acc.unread = n;
    event(acc.id, 'unread', { inbox: n });
  }

  /** Impressão da parte da config que exige conexões novas (servidores, usuário, certificados, senha). */
  function connectionKey(config, secret) {
    const data = JSON.stringify({
      email: config.email,
      imap: config.imap,
      smtp: config.smtp,
      pins: [config.pins.imap && config.pins.imap.fingerprint256, config.pins.smtp && config.pins.smtp.fingerprint256],
      secret: secret ? [secret.password, secret.smtpPassword] : null,
    });
    return crypto.createHash('sha256').update(data).digest('hex');
  }

  const ctxOf = (config, protocol) => ({ protocol, host: config[protocol].host, port: config[protocol].port, pinned: !!config.pins[protocol] });

  /**
   * Erro de conexão → MailError do contrato. Erro de certificado ganha os detalhes pela sonda (que não manda
   * credencial); se a sonda falhar, vira 'connect' (melhor tentar de novo do que parar sem o certificado).
   */
  async function classify(config, protocol, err, { probeTimeout = 10000 } = {}) {
    if (!err) return mailError('offline', 'A conexão com o servidor caiu.');
    const e = mapError(err, ctxOf(config, protocol));
    if (!e.code.startsWith('tls-')) return e;
    const s = config[protocol];
    try {
      const cert = await probeCertificate({ host: s.host, port: s.port, security: s.security, protocol, timeout: probeTimeout });
      const { authorized, ...detail } = cert;
      if (detail.reason === 'expired' || detail.reason === 'not-yet-valid') {
        const message = detail.reason === 'expired' ? `O certificado de ${s.host}:${s.port} está vencido.` : 'O certificado do servidor ainda não é válido — confira a data e a hora do computador.';
        return mailError('tls-expired', message, detail);
      }
      return mailError(e.code, e.message, detail);
    } catch (probeErr) {
      return mailError('connect', `Não foi possível ler o certificado de ${s.host}:${s.port}. Tente de novo.`);
    }
  }

  // ---------- conexões IMAP ----------

  /** Logger do imapflow: só avisos e erros com mensagem, sem dados (nunca o comando, a resposta ou o usuário). */
  function imapLogger(acc, sink) {
    const noop = () => {};
    const forward = (level) => (entry) => {
      try {
        if (!entry || typeof entry !== 'object') return;
        if (entry.err) sink.lastError = entry.err;
        if (!acc) return;
        if (level === 'erro' && !entry.msg) return; // erros sem texto são os que o motor já registra ao tratar
        // Lista/busca tolerante: cada FETCH recusado viraria uma linha (até 40) e o limite por minuto engoliria o resumo
        // que o motor escreve no fim (com os códigos e a contagem de comandos)
        if (sink.quiet > 0 && level === 'aviso' && !entry.msg && entry.err && /^(NO|BAD)$/.test(String(entry.err.responseStatus || ''))) return;
        const msg = cleanLogText(entry.msg || '');
        const codes = entry.err ? logCodes(entry.err) : '';
        acc.log(`imap ${level}: ${msg || 'comando recusado'}${codes ? ` (${codes})` : ''}`);
      } catch {
        // log nunca derruba a conexão
      }
    };
    return {
      trace: noop,
      debug: noop,
      info: noop,
      warn: forward('aviso'),
      error: forward('erro'),
      fatal: forward('erro'),
      isLevelEnabled: (level) => level === 'warn' || level === 'error' || level === 'fatal',
    };
  }

  function newClient(config, secret, acc, purpose, extra = {}) {
    const s = config.imap;
    const sink = { lastError: null, quiet: 0 }; // quiet > 0: lista tolerante em curso (ver imapLogger)
    const options = {
      host: s.host,
      port: s.port,
      secure: s.security === 'tls',
      auth: { user: s.user || config.email, pass: secret.password },
      tls: tlsOptions(config.pins.imap),
      logger: imapLogger(acc, sink),
      logRaw: false,
      emitLogs: false,
      clientInfo: CLIENT_INFO,
      connectionTimeout: 20000,
      greetingTimeout: 20000,
      socketTimeout: 5 * 60 * 1000,
      maxIdleTime: 25 * 60 * 1000,
      autoIdleDelay: purpose === 'vigia' ? 2000 : 15000,
      maxLiteralSize: 64 * 1024 * 1024,
      maxResponseSize: 128 * 1024 * 1024,
      maxLineLength: 16 * 1024 * 1024,
      ...extra,
    };
    if (s.security === 'starttls') options.doSTARTTLS = true;
    const client = new ImapFlow(options);
    sinks.set(client, sink);
    // Ouvinte de 'error' desde o nascimento: um 'error' sem ouvinte vira exceção não tratada e derruba o worker
    // (quem usa o cliente põe o seu ouvinte também; a queda chega pelo 'close' e pelas promessas)
    client.on('error', () => {});
    return client;
  }

  function closeClient(client) {
    if (!client) return;
    try {
      client.close();
    } catch {
      // já fechado
    }
  }

  async function logoutClient(client) {
    if (!client) return;
    if (client.usable) {
      try {
        await withTimeout(client.logout(), LOGOUT_TIMEOUT);
      } catch {
        // sem resposta: fecha de qualquer jeito
      }
    }
    closeClient(client);
  }

  /** Conexão caiu no meio da operação (lost: quem pode refazer sabe que não foi recusa do servidor). */
  const lostError = () => Object.assign(mailError('offline', 'A conexão com o servidor caiu. Tente de novo.'), { lost: true });

  /** Falha de comando que o imapflow devolve como false (o erro só foi registrado): usa o último erro visto. */
  function commandFailure(client, message) {
    if (!client.usable) return lostError();
    const sink = sinks.get(client);
    const err = sink && sink.lastError;
    if (err) {
      const e = mapError(err);
      if (e.code === 'not-found' || e.code === 'too-large') return e;
    }
    return mailError('protocol', message);
  }
  const resetSink = (client) => {
    const sink = sinks.get(client);
    if (sink) sink.lastError = null;
  };

  /** UNSEEN da pasta selecionada (null se o servidor recusar). */
  async function countUnseen(client) {
    try {
      const r = await client.search({ seen: false }, { returnOptions: ['COUNT'] });
      if (Array.isArray(r)) return r.length;
      if (r && typeof r === 'object') return Number(r.count) || 0;
    } catch (err) {
      if (!client.usable) throw err;
    }
    return null;
  }

  // ---------- vigia (IDLE na Entrada) ----------

  function dropWatcher(acc) {
    acc.watchGen++;
    clearTimeout(acc.stableTimer);
    acc.stableTimer = null;
    const w = acc.watcher;
    acc.watcher = null;
    if (w) {
      w.ended = true;
      clearTimeout(w.debounce);
      closeClient(w.client);
    }
  }

  function halt(acc, e) {
    acc.halted = e.code === 'auth' ? 'auth' : 'tls';
    acc.haltError = e;
    clearTimeout(acc.retryTimer);
    acc.retryTimer = null;
    dropWatcher(acc);
    dropWork(acc);
    if (acc.halted === 'tls') {
      // Certificado: o provedor pode renovar/corrigir (ou o relógio do computador acertar). Tenta de novo sozinho a cada
      // 30 min; toda conexão nova valida CA, validade e fixação de novo, então um certificado ainda ruim para na hora.
      // Senha recusada nunca tenta sozinha (não trava a conta no provedor).
      acc.retryTimer = setTimeout(() => {
        acc.retryTimer = null;
        if (acc.started && !acc.forgotten && acc.halted === 'tls') {
          acc.halted = null;
          acc.haltError = null;
          acc.log('certificado: tentando de novo (30 min)');
          connectWatcher(acc);
        }
      }, TLS_RETRY_MS);
      acc.log(`parado por certificado: ${e.code}; nova tentativa em ${Math.round(TLS_RETRY_MS / 60000)} min`);
      emitState(acc, 'tls', { message: e.message, error: e, retryIn: TLS_RETRY_MS });
      return;
    }
    acc.log(`parado até nova configuração: ${e.code}`);
    emitState(acc, acc.halted, { message: e.message, error: e });
  }

  function connectWatcher(acc) {
    clearTimeout(acc.retryTimer);
    acc.retryTimer = null;
    dropWatcher(acc);
    if (!acc.started || acc.halted || acc.forgotten || shuttingDown) return;
    if (!acc.secret) {
      halt(acc, mailError('auth', 'Digite a senha de novo.'));
      return;
    }
    const gen = acc.watchGen;
    const s = acc.config.imap;
    const startedAt = Date.now();
    emitState(acc, 'connecting');
    acc.log(`vigia conectando a ${s.host}:${s.port} (${s.security})`);
    let client;
    try {
      client = newClient(acc.config, acc.secret, acc, 'vigia');
    } catch (err) {
      watcherFailed(acc, gen, err);
      return;
    }
    const w = { client, gen, connecting: true, ended: false, lastError: null, tasks: Promise.resolve(), pending: new Set(), debounce: null };
    acc.watcher = w;
    client.on('error', (err) => {
      if (!w.lastError) w.lastError = err;
    });
    client.on('close', () => {
      if (!w.connecting) watcherEnded(acc, w, w.lastError);
    });
    client.on('exists', (ev) => {
      if (!ev || !isInbox(ev.path)) return;
      scheduleWatch(acc, w, 'new');
      emitChanged(acc, 'INBOX');
    });
    client.on('expunge', (ev) => {
      if (!ev || !isInbox(ev.path)) return;
      scheduleWatch(acc, w, 'unread');
      emitChanged(acc, 'INBOX');
    });
    client.on('flags', (ev) => {
      if (!ev || !isInbox(ev.path)) return;
      scheduleWatch(acc, w, 'unread');
      emitChanged(acc, 'INBOX');
    });
    als.run({ acc, client }, () => client.connect()).then(
      () => {
        w.connecting = false;
        if (w.ended || w.gen !== acc.watchGen) {
          closeClient(client);
          return;
        }
        watcherReady(acc, w, startedAt).catch((err) => watcherEnded(acc, w, err));
      },
      (err) => {
        w.connecting = false;
        watcherEnded(acc, w, err);
      },
    );
  }

  async function watcherReady(acc, w, startedAt) {
    try {
      await watcherTask(acc, w, (client) => syncInbox(acc, client, w));
    } catch (err) {
      watcherEnded(acc, w, w.lastError || err);
      return;
    }
    if (w.ended || w.gen !== acc.watchGen) return;
    const client = w.client;
    if (!client.usable) {
      watcherEnded(acc, w, w.lastError);
      return;
    }
    const idle = client.capabilities && client.capabilities.has('IDLE');
    acc.log(`vigia online em ${Date.now() - startedAt} ms; IDLE ${idle ? 'sim' : 'não (NOOP a cada 2 min)'}`);
    if (!acc.capsLogged) {
      acc.capsLogged = true;
      acc.log(`capacidades: ${capabilityList(client).join(' ')}`);
    }
    emitState(acc, 'online');
    clearTimeout(acc.stableTimer);
    acc.stableTimer = setTimeout(() => {
      acc.stableTimer = null;
      if (acc.watcher === w && !w.ended) acc.backoff = 0;
    }, STABLE_AFTER);
  }

  function watcherEnded(acc, w, err) {
    if (w.ended) return;
    w.ended = true;
    clearTimeout(w.debounce);
    closeClient(w.client);
    if (acc.watcher === w) acc.watcher = null;
    if (w.gen !== acc.watchGen) return; // substituído ou parado de propósito
    clearTimeout(acc.stableTimer);
    acc.stableTimer = null;
    watcherFailed(acc, w.gen, err);
  }

  async function watcherFailed(acc, gen, err) {
    if (!acc.started || acc.forgotten || shuttingDown) return;
    let e;
    try {
      e = await classify(acc.config, 'imap', err);
    } catch {
      e = mailError('unknown');
    }
    if (gen !== acc.watchGen || !acc.started || acc.halted || acc.forgotten || shuttingDown) return;
    if (e.code === 'auth' || e.code.startsWith('tls-')) {
      acc.log(`vigia recusado (${err ? logCodes(err) : 'sem erro'})`);
      halt(acc, e);
      return;
    }
    const wait = BACKOFF[Math.min(acc.backoff, BACKOFF.length - 1)];
    acc.backoff++;
    const state = e.code === 'connect' || e.code === 'offline' ? 'offline' : 'error';
    acc.log(`vigia ${err ? `caiu (${logCodes(err)})` : 'desconectado pelo servidor'}; nova tentativa em ${Math.round(wait / 1000)} s`);
    emitState(acc, state, { message: e.message, error: e, retryIn: wait });
    clearTimeout(acc.retryTimer);
    acc.retryTimer = setTimeout(() => {
      acc.retryTimer = null;
      if (gen === acc.watchGen && acc.started && !acc.halted) connectWatcher(acc);
    }, wait);
  }

  /** Tarefas do vigia em fila, cada uma com a Entrada travada (o imapflow sai do IDLE e volta sozinho depois). */
  function watcherTask(acc, w, fn) {
    const run = async () => {
      if (w.ended || w.gen !== acc.watchGen || !w.client.usable) return;
      const client = w.client;
      const job = (async () => {
        const lock = await client.getMailboxLock('INBOX');
        try {
          await fn(client);
        } finally {
          lock.release();
        }
      })();
      await withTimeout(job, WATCH_TASK_TIMEOUT, () => {
        acc.log('vigia sem resposta: reconectando');
        closeClient(client);
      });
    };
    const p = w.tasks.then(run, run);
    w.tasks = p.catch(() => {});
    return p;
  }

  /** EXISTS/EXPUNGE/FLAGS seguidos viram uma tarefa só (300 ms). */
  function scheduleWatch(acc, w, kind) {
    if (w.ended) return;
    w.pending.add(kind);
    if (w.debounce) return;
    w.debounce = setTimeout(() => {
      w.debounce = null;
      const kinds = new Set(w.pending);
      w.pending.clear();
      watcherTask(acc, w, async (client) => {
        if (kinds.has('new')) await fetchNew(acc, client, { catchUp: false, w });
        await refreshUnread(acc, client);
      }).catch((err) => {
        if (!w.ended) acc.log(`vigia: atualização falhou (${logCodes(err)})`);
      });
    }, 300);
  }

  /** Recontagem de não lidas pedida por uma ação do app na Entrada (marcar lida, mover…). */
  function scheduleUnread(acc) {
    const w = acc.watcher;
    if (w && !w.connecting && !w.ended) scheduleWatch(acc, w, 'unread');
  }

  async function highestUid(client) {
    const row = await client.fetchOne('*', { uid: true });
    return row && row.uid ? row.uid : 0;
  }

  /** Começo de sessão do vigia: 1ª vez (ou UIDVALIDITY nova) só anota onde está; reconexão traz os que chegaram. */
  async function syncInbox(acc, client, w) {
    const mb = client.mailbox;
    const uv = String(mb.uidValidity || '0');
    const st = acc.inbox;
    if (st.maxSeenUid == null || st.uidValidity !== uv) {
      const changed = st.uidValidity != null && st.uidValidity !== uv;
      const next = Number(mb.uidNext) || 0;
      const top = next > 0 ? next - 1 : await highestUid(client);
      acc.inbox = { uidValidity: uv, maxSeenUid: top };
      if (changed) {
        acc.log('UIDVALIDITY da Entrada mudou: recomeçando do zero');
        purgeCache(acc.id, 'INBOX');
        emitChanged(acc, 'INBOX');
      }
    } else {
      try {
        await fetchNew(acc, client, { catchUp: true, w });
      } catch (err) {
        // Conexão caída ou prazo: a reconexão tenta de novo (a marca não andou). Recusa do servidor: a conta fica online
        // mesmo assim — a próxima EXISTS busca de novo, e o vigia não entra num laço de reconexões por causa dela
        if (transientFailure(client, err)) throw err;
        acc.log(`vigia: e-mails novos da reconexão não lidos (${logCodes(err)})`);
      }
    }
    await refreshUnread(acc, client);
  }

  /** Falha que passa sozinha (conexão caiu, prazo): não é o servidor recusando aquele comando. */
  const transientFailure = (client, err) => !client.usable || !!networkCode(err) || isTimeout(err);

  /**
   * Não lidas com UID maior que o maior já visto → evento 'new' (no máximo as 50 mais novas). A marca do maior UID visto
   * só avança depois de os envelopes chegarem: se a busca cair no meio (rede, reconnect, prazo do vigia), a próxima
   * EXISTS ou a sincronização da reconexão acha os mesmos UIDs e o aviso não se perde. Já a mensagem que o servidor se
   * recusa a entregar (NO/BAD, resposta ilegível) não segura as outras: busca uma a uma, pula a recusada e a marca anda.
   */
  async function fetchNew(acc, client, { catchUp, w = null }) {
    const mb = client.mailbox;
    if (!mb) return;
    const uv = String(mb.uidValidity || '0');
    if (acc.inbox.maxSeenUid == null || uv !== acc.inbox.uidValidity) {
      const next = Number(mb.uidNext) || 0;
      acc.inbox = { uidValidity: uv, maxSeenUid: next > 0 ? next - 1 : await highestUid(client) };
      purgeCache(acc.id, 'INBOX');
      emitChanged(acc, 'INBOX');
      return;
    }
    const seen = acc.inbox.maxSeenUid;
    let found = await client.search({ uid: `${seen + 1}:*` }, { uid: true });
    if (!Array.isArray(found)) {
      // Servidor recusou o SEARCH: os UIDs vêm de um FETCH só de UID
      const rows = await client.fetchAll(`${seen + 1}:*`, { uid: true }, { uid: true });
      found = rows.map((r) => r && r.uid);
    }
    // "n:*" sempre inclui a última mensagem, mesmo com UID menor que n: filtra
    const fresh = found.filter((u) => Number.isInteger(u) && u > seen).sort((a, b) => a - b);
    if (!fresh.length) return;
    const top = fresh[fresh.length - 1];
    const pick = fresh.slice(-NEW_FETCH_MAX);
    const wanted = new Set(pick);
    const query = { uid: true, flags: true, envelope: true };
    let rows;
    try {
      rows = await client.fetchAll(pick.join(','), query, { uid: true });
    } catch (err) {
      if (transientFailure(client, err)) throw err;
      // Gmail "Some messages could not be FETCHed", Dovecot [SERVERBUG] com o arquivo da mensagem corrompido…: uma
      // mensagem ruim derruba o FETCH de todas. Uma a uma, pulando (e registrando só o código) as que ele recusa.
      acc.log(`e-mails novos: o servidor recusou a busca (${logCodes(err)}); buscando um a um`);
      rows = [];
      let refused = 0;
      let codes = '';
      for (const uid of pick) {
        try {
          rows.push(...(await client.fetchAll(String(uid), query, { uid: true })));
        } catch (e) {
          if (transientFailure(client, e)) throw e;
          refused++;
          codes = logCodes(e);
        }
      }
      if (refused) acc.log(`e-mails novos: ${refused} recusado(s) pelo servidor e pulado(s) (${codes})`);
    }
    const done = new Set();
    const messages = rows
      .filter((r) => r && wanted.has(r.uid) && r.envelope && !done.has(r.uid) && done.add(r.uid))
      .filter((r) => !(r.flags && r.flags.has('\\Seen')))
      .sort((a, b) => a.uid - b.uid)
      .map((r) => {
        const s = P.summaryFromFetch(r);
        return { uid: s.uid, folder: 'INBOX', from: s.from, subject: s.subject, date: s.date };
      });
    // Vigia substituído enquanto buscava (reconnect): o novo vigia sincroniza e avisa — este não avisa em dobro
    if (w && (w.ended || w.gen !== acc.watchGen)) return;
    if (acc.inbox.uidValidity !== uv) return;
    acc.inbox.maxSeenUid = Math.max(acc.inbox.maxSeenUid, top);
    if (messages.length) {
      acc.log(`e-mails novos: ${messages.length}${catchUp ? ' (chegaram enquanto estava desconectado)' : ''}`);
      event(acc.id, 'new', { messages, catchUp: !!catchUp });
    }
  }

  async function refreshUnread(acc, client) {
    let n = await countUnseen(client);
    if (n === null) {
      try {
        const st = await client.status('INBOX', { unseen: true });
        if (st && Number.isInteger(st.unseen)) n = st.unseen;
      } catch (err) {
        if (!client.usable) throw err;
      }
    }
    if (n !== null) setUnread(acc, n);
  }

  // ---------- conexão de trabalho (tela) ----------

  function dropWork(acc) {
    const k = acc.work;
    acc.work = null;
    if (!k) return;
    clearTimeout(k.idleTimer);
    closeClient(k.client);
  }

  async function closeWorkGracefully(acc) {
    const k = acc.work;
    acc.work = null;
    if (!k) return;
    clearTimeout(k.idleTimer);
    await logoutClient(k.client);
  }

  function touchWork(acc, client) {
    const k = acc.work;
    if (!k || k.client !== client) return;
    clearTimeout(k.idleTimer);
    k.idleTimer = setTimeout(() => {
      // Ocupada = uma operação começou depois do último toque: não fecha no meio dela
      if (acc.work === k && !k.busy) {
        acc.log('conexão de trabalho fechada (5 min sem uso)');
        closeWorkGracefully(acc);
      }
    }, WORK_IDLE_CLOSE);
  }

  function haltedError(acc) {
    const e = acc.haltError || mailError(acc.halted === 'auth' ? 'auth' : 'tls-untrusted');
    return mailError(e.code, e.message, e.detail);
  }

  const tooSlow = () => mailError('offline', 'O servidor de e-mail demorou demais para responder. Tente de novo.');

  /**
   * Prazo de quem pediu (epoch ms; o main põe o dele, menos 2 s, em toda operação da tela e no saveAttachment; a tela
   * não manda). Ausente = sem prazo além do da operação (teste do motor). Não numérico = pedido inválido; um prazo já
   * vencido recusa a operação antes de tocar no servidor e um prazo longe demais não estica nada (withWork usa o menor
   * dos dois).
   */
  const callerDeadline = (p) => V.deadline(p.deadline, null);

  /**
   * Conexão de trabalho pronta (abre se preciso). until = até quando a operação pode começar (epoch ms; withWork passa
   * o startBy dela): o login também cabe nele.
   * Servidor que recusa a conexão por limite de conexões enquanto a cópia em Enviados tem a conexão própria aberta: a
   * cópia cede a vaga (fecha; refaz pela fila da tela, depois desta operação) e a tela tenta de novo uma vez.
   */
  async function getWork(acc, until = Date.now() + OP_TIMEOUT, yielded = false) {
    if (acc.forgotten || shuttingDown) throw mailError('offline');
    if (acc.halted) throw haltedError(acc);
    if (!acc.secret) throw mailError('auth', 'Digite a senha de novo.');
    const current = acc.work;
    if (current && current.ready && current.client.usable) return current.client;
    if (current) dropWork(acc);
    const s = acc.config.imap;
    const client = newClient(acc.config, acc.secret, acc, 'trabalho');
    const k = { client, ready: false, idleTimer: null, busy: false };
    acc.work = k;
    client.on('close', () => {
      if (acc.work === k) acc.work = null;
      clearTimeout(k.idleTimer);
    });
    // Mudanças vistas pela conexão de trabalho (outra sessão mexeu na pasta aberta)
    client.on('exists', (ev) => ev && emitChanged(acc, ev.path));
    client.on('expunge', (ev) => ev && emitChanged(acc, ev.path));
    const startedAt = Date.now();
    try {
      await withTimeout(
        als.run({ acc, client }, () => client.connect()),
        Math.min(until - Date.now(), WORK_CONNECT_TIMEOUT),
        () => closeClient(client),
      );
    } catch (err) {
      if (acc.work === k) acc.work = null;
      closeClient(client);
      if (isTimeout(err)) {
        acc.log(`conexão de trabalho sem resposta em ${Date.now() - startedAt} ms`);
        throw tooSlow();
      }
      if (!yielded && acc.sentClient && isConnectionLimit(err) && until - Date.now() > YIELD_WAIT + 1000) {
        acc.log(`conexão de trabalho recusada por limite de conexões (${logCodes(err)}): a cópia em Enviados cede a vaga`);
        acc.sharedSentUntil = Date.now() + SHARED_SENT_FOR;
        const sc = acc.sentClient;
        acc.sentClient = null;
        yieldedClients.add(sc);
        closeClient(sc);
        await sleep(YIELD_WAIT); // o servidor conta a conexão fechada como livre
        if (acc.forgotten || shuttingDown) throw mailError('offline');
        return getWork(acc, until, true);
      }
      const e = await classify(acc.config, 'imap', err);
      acc.log(`conexão de trabalho falhou (${logCodes(err)})`);
      if ((e.code === 'auth' || e.code.startsWith('tls-')) && acc.started && !acc.halted) halt(acc, e);
      if (e.code === 'connect') throw mailError('offline', e.message);
      throw e;
    }
    if (acc.work !== k) {
      closeClient(client);
      throw mailError('offline');
    }
    k.ready = true;
    acc.log(`conexão de trabalho aberta em ${Date.now() - startedAt} ms (${s.host}:${s.port})`);
    // A rede voltou antes do recuo do vigia acabar: reconecta o vigia já
    if (acc.retryTimer && acc.started && !acc.halted) {
      acc.log('rede de volta: vigia reconectando antes do recuo');
      connectWatcher(acc);
    }
    return client;
  }

  const isConnectionLoss = (client, err) => !client.usable || !!networkCode(err);

  /** Tempo que trabalhos de fundo ocuparam a fila da tela até agora (contando o que está em curso). */
  const backgroundTime = (acc) => acc.bgSpentMs + (acc.bgSince ? Date.now() - acc.bgSince : 0);

  /**
   * Operação da tela na conexão de trabalho: em fila por conta, com prazo. O prazo conta desde a entrada na fila
   * (espera + conexão + comando): estourado antes de começar = 'offline' sem tocar no servidor. retry = refaz uma vez
   * se a conexão caiu (só para leituras ou operações que podem repetir sem efeito duplicado), no mesmo prazo.
   * deadline (epoch ms) = até quando quem pediu espera a resposta (o main põe o dele em toda operação da tela). O prazo
   * nunca passa dele, e a operação que ainda não começou a mexer no servidor 1 s antes dele é recusada na hora
   * ('offline', demorou demais) e não roda mais depois — a tela não pode mostrar o erro de uma operação que o servidor
   * faz em seguida. A que já começou só para pelo próprio prazo.
   * background = trabalho de fundo (cópia em Enviados quando o servidor não aceita a conexão própria dela): o prazo dele
   * conta só desde que começa, e o tempo que ele ocupou a fila não conta no prazo de quem estava esperando atrás (até o
   * deadline de quem espera, nunca além).
   * fn(client, until) recebe o fim do prazo (epoch ms) para repartir o tempo (lista tolerante, STATUS sem LIST-STATUS).
   * Conexão encerrada pelo servidor (BYE) na operação e de novo na repetição: não é a rede (uma mensagem danificada no
   * servidor, como o arquivo corrompido no Dovecot) — 'protocol' com o motivo, e não reconecta mais.
   * low = prioridade baixa (a conversa): quando chega a vez dela e há operações da tela esperando atrás, ela volta para
   * o fim da fila (até LOW_DEFER_MAX vezes; o prazo continua contando desde a entrada) — abrir a mensagem seguinte com
   * j/k não espera a busca da conversa da anterior. A que já começou não é interrompida.
   * box (1.7.1) = a caixa (boxKey) de quando o pedido foi feito: a conta que trocou de servidor, porta ou usuário
   * enquanto ele esperava a vez = 'stale' sem comando nenhum (as mesmas UIDs e pastas na caixa nova são outras). Vai em
   * tudo o que muda algo no servidor (abrir também: marca como lida) e no que copia anexos; a lista, a busca e a conversa
   * não levam (a tela descarta o que é da caixa de antes), nem o que já confere a caixa do plano (esvaziar, apagar pasta).
   */
  function withWork(acc, label, fn, { timeout = OP_TIMEOUT, retry = false, deadline = null, background = false, low = false, box = null } = {}) {
    const checkBox = () => {
      if (box === null || !acc.config || boxKey(acc.config) === box) return;
      acc.log(`${label}: stale (caixa)`);
      throw mailError('stale', BOX_MOVED_TEXT);
    };
    const cap = Number.isFinite(deadline) ? deadline : Infinity;
    const startCap = cap - DEADLINE_START_MARGIN; // Infinity sem deadline
    const enqueuedAt = Date.now();
    const bgMark = backgroundTime(acc);
    let started = false;
    let refused = false;
    const run = async () => {
      if (refused) throw tooSlow(); // recusada na fila (já respondida): não toca no servidor
      started = true;
      const until = Math.min(background ? Date.now() + timeout : enqueuedAt + timeout + (backgroundTime(acc) - bgMark), cap);
      if (background) acc.bgSince = Date.now();
      try {
        return await attempts(until, Math.min(until, startCap));
      } finally {
        if (background) {
          acc.bgSpentMs += Date.now() - acc.bgSince;
          acc.bgSince = 0;
        }
      }
    };
    // startBy = último instante para começar (conexão pronta e primeiro comando da operação)
    const attempts = async (until, startBy) => {
      let byes = 0;
      for (let attempt = 0; ; attempt++) {
        if (Date.now() >= startBy) {
          acc.log(`${label}: prazo esgotado antes de começar`);
          throw tooSlow();
        }
        checkBox();
        const client = await getWork(acc, startBy);
        if (Date.now() >= startBy) {
          // A conexão ficou pronta tarde: fica para a próxima operação, mas esta já não começa
          touchWork(acc, client);
          acc.log(`${label}: prazo esgotado antes de começar`);
          throw tooSlow();
        }
        try {
          checkBox(); // trocou enquanto conectava
        } catch (err) {
          touchWork(acc, client);
          throw err;
        }
        // Ocupada: o fechamento por tempo ocioso espera esta operação acabar
        const k = acc.work && acc.work.client === client ? acc.work : null;
        if (k) {
          clearTimeout(k.idleTimer);
          k.idleTimer = null;
          k.busy = true;
        }
        let timedOut = false;
        try {
          return await withTimeout(fn(client, until), until - Date.now(), () => {
            timedOut = true;
            acc.log(`${label}: tempo esgotado`);
            dropWork(acc);
          });
        } catch (err) {
          if (timedOut || isTimeout(err)) throw tooSlow();
          if (err instanceof MailError) throw err;
          if (isConnectionLoss(client, err)) {
            dropWork(acc);
            // BYE do servidor (não a rede): a lista tolerante já registrou o dela; o de outro comando (busca) vai aqui
            if ((err && err.paletteBye) || client.byeReason) {
              byes++;
              if (!(err && err.paletteBye)) acc.log(`${label}: o servidor encerrou a conexão (BYE)`);
            }
            if (retry && attempt === 0 && !acc.forgotten) continue;
            if (byes >= 2) {
              acc.log(`${label}: o servidor encerrou a conexão de novo na repetição; sem nova tentativa`);
              throw mailError('protocol', BYE_TEXT);
            }
            acc.log(`${label}: conexão caiu${attempt > 0 ? ' de novo na repetição' : ''} (${logCodes(err)})`);
            throw lostError();
          }
          const e = mapError(err, ctxOf(acc.config, 'imap'));
          acc.log(`${label}: ${e.code} (${logCodes(err)})`);
          throw e;
        } finally {
          if (k) k.busy = false;
          touchWork(acc, client);
        }
      }
    };
    let settle = null;
    const p = new Promise((resolve, reject) => {
      settle = { resolve, reject };
    });
    let hops = 0;
    const enqueue = () => {
      if (!low) acc.waiting++;
      const link = acc.queue.then(step, step);
      acc.queue = link.catch(() => {});
    };
    // A vez desta operação na fila: o elo resolve logo (quem vem atrás não espera o adiamento) e o resultado vai por p
    async function step() {
      if (!low) acc.waiting = Math.max(0, acc.waiting - 1);
      else if (!refused && acc.waiting > 0 && hops < LOW_DEFER_MAX) {
        hops++;
        enqueue();
        return;
      }
      try {
        settle.resolve(await run());
      } catch (err) {
        settle.reject(err);
      }
    }
    enqueue();
    if (!Number.isFinite(startCap)) return p;
    // Com deadline, quem pediu recebe a recusa no prazo mesmo se o trabalho na frente da fila (a cópia em Enviados pela
    // conexão de trabalho, por exemplo) ainda não terminou; quando a vez dela chegar, ela não roda (refused)
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (started) return;
        refused = true;
        acc.log(`${label}: prazo esgotado esperando na fila`);
        reject(tooSlow());
      }, Math.max(0, startCap - Date.now()));
      p.then(
        (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        (err) => {
          clearTimeout(timer);
          reject(err);
        },
      );
    });
  }

  async function lockFolder(client, folder) {
    try {
      return await client.getMailboxLock(folder);
    } catch (err) {
      if (err && err.mailboxMissing) throw mailError('not-found', 'A pasta não existe mais no servidor.');
      throw err;
    }
  }

  /**
   * Pastas com as contagens. Com LIST-STATUS, um comando só. Sem ele, o imapflow faria um STATUS por pasta, em
   * sequência e sem limite de tempo (165 pastas num servidor lento passam do prazo da tela e o painel inteiro falha):
   * aqui o LIST vem sem STATUS e as contagens (folderStatuses) cabem num orçamento. until = fim do prazo da operação;
   * counts = false: só os caminhos (mover, achar Enviados), sem STATUS nenhum.
   */
  async function loadFolders(acc, client, { until = Infinity, counts = true } = {}) {
    const query = { messages: true, unseen: true };
    // A mesma condição do imapflow para mandar o STATUS no LIST: com XLIST sem SPECIAL-USE ele nunca manda, e cairia no
    // STATUS por pasta sem limite
    const xlist = !!(client.capabilities && client.capabilities.has('XLIST')) && !hasCapability(client, 'SPECIAL-USE');
    const listStatus = counts && !xlist && !acc.noListStatus && hasCapability(client, 'LIST-STATUS') && !client.skipListStatusArgs;
    let entries;
    if (listStatus) {
      try {
        entries = await client.list({ statusQuery: query });
      } finally {
        // Anunciou LIST-STATUS e recusou o RETURN (STATUS): o imapflow lembra só nesta conexão (e fez um STATUS por
        // pasta); a conta lembra, e as próximas conexões vão pelo orçamento
        if (client.skipListStatusArgs && !acc.noListStatus) {
          acc.noListStatus = true;
          acc.log('pastas: o servidor recusou o LIST-STATUS anunciado; as contagens passam a ir pelo STATUS, com limite de tempo');
        }
      }
    } else entries = await client.list();
    let unreachable = 0;
    for (const e of entries) {
      if (e && unreachablePath(client, e)) {
        e.unreachable = true;
        unreachable++;
      }
    }
    if (unreachable) acc.log(`pastas: ${unreachable} com nome fora do padrão (mUTF-7) que o comando não reproduz; ficam sem abrir`);
    if (counts && !listStatus) await folderStatuses(acc, client, entries, query, Math.min(Date.now() + FOLDER_STATUS_BUDGET, until - TOLERANT_DEADLINE_MARGIN));
    const list = buildFolderList(entries, client.namespace, { gmail: hasCapability(client, 'X-GM-EXT-1') });
    acc.folderCache = { list, at: Date.now() };
    return list;
  }

  /**
   * STATUS das pastas sem LIST-STATUS: Entrada e especiais primeiro, depois as outras na ordem da lista, enquanto der
   * tempo (until; um STATUS lento pode passar um pouco dele — o prazo da operação continua valendo). As que ficam sem
   * STATUS mostram a contagem vazia (null em buildFolderList); pasta que o servidor recusa também. Conexão caída sobe
   * (o status() do imapflow a engole e devolve false: sem isso a lista sairia "completa" sem contagens e sem repetição).
   */
  async function folderStatuses(acc, client, entries, query, until) {
    const flagsOf = (e) => new Set([...(e.flags || [])].map((f) => String(f).toLowerCase()));
    const selectable = entries.filter((e) => e && typeof e.path === 'string' && !e.unreachable && !flagsOf(e).has('\\noselect') && !flagsOf(e).has('\\nonexistent'));
    const rank = (e) => (isInbox(e.path) ? 0 : e.specialUse ? 1 : 2);
    const order = selectable.map((e, i) => ({ e, i, r: rank(e) })).sort((a, b) => a.r - b.r || a.i - b.i).map((x) => x.e);
    let done = 0;
    for (const e of order) {
      if (Date.now() >= until) break;
      try {
        const st = await client.status(e.path, query);
        if (st && typeof st === 'object') e.status = st;
      } catch (err) {
        if (transientFailure(client, err)) throw err;
      }
      if (!client.usable) throw Object.assign(new Error('Connection not available'), { code: 'NoConnection' });
      done++;
    }
    if (done < order.length) acc.log(`pastas: servidor sem LIST-STATUS; contagem de ${done} de ${order.length} pastas (as outras ficam sem número)`);
  }

  /** Caminhos das pastas (cache de 10 min), sem contagens: quem usa só quer o destino de um mover ou Enviados. */
  async function getFolders(acc, client, { fresh = false } = {}) {
    const c = acc.folderCache;
    if (!fresh && c && Date.now() - c.at < FOLDER_CACHE_TTL) return c.list;
    return loadFolders(acc, client, { counts: false });
  }

  const folderExists = (folders, p) => folders.some((f) => f.path === p && !f.noselect);

  // ---------- gerenciar pastas (1.6.0) ----------

  // ---------- esvaziar Lixeira e Spam (1.7) ----------

  /** A pasta é a Lixeira ou o Spam da conta (special trash|junk que abre) → { kind, folders }; senão recusa, sem SELECT. */
  async function emptyEntry(acc, client, folder, fresh) {
    const kindOf = (e) => (e && (e.special === 'trash' || e.special === 'junk') && !e.noselect && !e.unreachable ? e.special : null);
    let folders = await getFolders(acc, client, { fresh });
    let entry = folders.find((f) => f.path === folder);
    if (!fresh && !kindOf(entry)) {
      folders = await getFolders(acc, client, { fresh: true });
      entry = folders.find((f) => f.path === folder);
    }
    if (!entry) throw mailError('not-found', 'A pasta não existe mais no servidor.');
    const kind = kindOf(entry);
    if (!kind) throw mailError('invalid', 'Só a Lixeira e o Spam podem ser esvaziados.');
    return { kind, folders };
  }

  /** A pasta selecionada guarda \Deleted (a regra do canUseFlag do imapflow: sem isso ele descarta o flag calado). */
  const canStoreDeleted = (mb) => !mb || !mb.permanentFlags || mb.permanentFlags.has('\\*') || mb.permanentFlags.has('\\Deleted');

  /** Maior UID da pasta selecionada: FETCH * só de UID; se o servidor recusar a última (danificada), SEARCH MAX. */
  async function lastUidOf(client) {
    try {
      const uid = await highestUid(client);
      if (uid) return uid;
    } catch (err) {
      if (transientFailure(client, err)) throw err;
    }
    resetSink(client);
    const r = await client.search({ all: true }, { uid: true, returnOptions: ['MAX'] });
    if (Array.isArray(r)) return r.reduce((a, b) => (Number.isInteger(b) && b > a ? b : a), 0);
    if (r && typeof r === 'object' && Number.isInteger(Number(r.max))) return Number(r.max);
    throw commandFailure(client, 'O servidor recusou a busca.');
  }

  /** UIDs ≤ maxUid da pasta selecionada, ordenadas e sem repetição (UID SEARCH UID 1:maxUid). */
  async function scopeUids(client, maxUid) {
    resetSink(client);
    const found = await client.search({ uid: `1:${maxUid}` }, { uid: true });
    if (!Array.isArray(found)) throw commandFailure(client, 'O servidor não conseguiu procurar as mensagens da pasta.');
    return [...new Set(found)].filter((u) => Number.isInteger(u) && u > 0 && u <= maxUid).sort((a, b) => a - b);
  }

  /** Recusa do servidor num comando de pasta → frase da tabela (log só com códigos); rede/prazo seguem como vieram. */
  function folderRefusal(acc, label, err) {
    const e = mapFolderError(err);
    if (!e) return err;
    acc.log(`${label}: ${e.code} (${logCodes(err)})`);
    return e;
  }

  /** Delimitador de uma pasta nova: o do pai, senão o do namespace pessoal, senão o de qualquer pasta listada. */
  function delimiterFor(client, folders, parentEntry) {
    if (parentEntry) return parentEntry.delimiter || '';
    const ns = client.namespace;
    if (ns && typeof ns.delimiter === 'string' && ns.delimiter) return ns.delimiter;
    const listed = folders.find((f) => typeof f.delimiter === 'string' && f.delimiter && !isInbox(f.path)) || folders.find((f) => f.delimiter);
    return listed ? listed.delimiter : '';
  }

  /** Guarda alguma pasta do sistema dentro dela ("[Gmail]", Enviados de um servidor que põe tudo numa pasta). */
  const holdsSpecial = (folders, path) => subtreeOf(folders, path).some((f) => f.special || f.system);

  /** Pasta de cima de uma pasta nova/movida: existe, é comum e aceita subpasta (null = no topo). */
  function checkParent(folders, parent) {
    if (parent === null) return null;
    const entry = folders.find((f) => f.path === parent);
    if (!entry) throw mailError('not-found', 'A pasta de cima não existe mais no servidor.');
    if (entry.special || entry.system || isInbox(entry.path)) throw mailError('invalid', 'As pastas do sistema não recebem subpastas.');
    if (!entry.delimiter) throw mailError('unsupported', 'Este servidor não aceita subpastas.');
    if (entry.unreachable || entry.noinferiors) throw mailError('invalid', 'Essa pasta não aceita subpastas.');
    if (holdsSpecial(folders, entry.path)) throw mailError('invalid', 'Essa pasta guarda pastas do sistema e não recebe subpastas.');
    return entry;
  }

  /** Nome (já validado por V.folderName) contra o servidor: delimitador, reservados no topo e profundidade. */
  function checkName(name, delim, level, root) {
    if (delim && name.includes(delim)) throw mailError('invalid', `O nome não pode ter “${delim}”: é o separador de pastas deste servidor.`);
    if (root && FOLDER_RESERVED.has(V.folderNameKey(name))) throw mailError('invalid', 'Esse nome é reservado pelo servidor.');
    if (level > FOLDER_MAX_LEVEL) throw mailError('invalid', `As pastas podem ter até ${FOLDER_MAX_LEVEL + 1} níveis.`);
  }

  /**
   * Já existe pasta com esse nome no mesmo lugar: o mesmo caminho ou uma irmã com o mesmo nome mostrado ("Lixeira" bate
   * com Trash) ou o mesmo nome no servidor — comparados como aparecem na tela (V.folderNameKey: sem maiúsculas, acentos,
   * invisíveis, com NFKC; o Dovecot diferencia, os outros programas e o olho não). parentPath = o pai de exibição (null
   * = topo); selfPath = a pasta sendo renomeada.
   */
  function nameTaken(folders, parentPath, name, target, selfPath) {
    const key = V.folderNameKey(name);
    const whole = V.folderNameKey(target);
    return folders.some((f) => {
      if (selfPath && f.path === selfPath) return false;
      if (V.folderNameKey(f.path) === whole) return true;
      const sibling = parentPath === null ? f.parent === null && f.level === 0 : f.parent === parentPath;
      if (!sibling) return false;
      const last = f.delimiter ? f.path.split(f.delimiter).filter((x) => x !== '').pop() || f.path : f.path;
      return V.folderNameKey(f.name) === key || V.folderNameKey(last) === key;
    });
  }

  /** Mensagens da pasta (STATUS); null se o servidor não disser; 0 se ela já não existe. */
  async function statusCount(client, folderPath) {
    let st;
    try {
      st = await client.status(folderPath, { messages: true });
    } catch (err) {
      if (transientFailure(client, err)) throw err;
      if (err && (err.code === 'NotFound' || mapFolderError(err)?.code === 'not-found')) return 0;
      return null;
    }
    if (!client.usable) throw Object.assign(new Error('Connection not available'), { code: 'NoConnection' });
    return st && Number.isInteger(st.messages) ? st.messages : null;
  }

  /**
   * Leva todas as mensagens da pasta para a Lixeira antes de apagá-la (e confere que ela está vazia, mesmo a que o plano
   * contou vazia: chega mensagem durante o apagar de uma árvore). O conjunto vai preso por UID (1:a maior que o SEARCH
   * viu): sem MOVE no servidor, o imapflow faz COPY, STORE \Deleted e EXPUNGE, e um "1:*" seria lido de novo em cada
   * comando — a mensagem que chegasse entre o COPY e o STORE seria apagada sem ter sido copiada. O que chega depois do
   * SEARCH fica de fora; o NOOP traz e ele vai na rodada seguinte (uma só); se ainda sobrar, para sem apagar (nada com
   * mensagem dentro sai do servidor). Devolve quantas foram.
   */
  async function emptyInto(acc, client, folderPath, trash) {
    let moved = 0;
    for (let round = 0; round < 2; round++) {
      const lock = await lockFolder(client, folderPath);
      try {
        if (round > 0 || !client.mailbox || !Number.isInteger(client.mailbox.exists)) await client.noop();
        if (client.mailbox && client.mailbox.exists === 0) return moved;
        resetSink(client);
        const found = await client.search({ all: true }, { uid: true });
        if (!Array.isArray(found)) throw commandFailure(client, 'O servidor não conseguiu listar as mensagens da pasta.');
        let max = 0;
        let n = 0;
        for (const u of found) {
          if (!Number.isInteger(u) || u < 1) continue;
          n++;
          if (u > max) max = u;
        }
        if (n) {
          if (round > 0) acc.log('apagar pasta: chegaram mensagens durante o mover; movendo de novo');
          resetSink(client);
          const r = await client.messageMove(`1:${max}`, trash, { uid: true });
          if (!r) throw commandFailure(client, 'O servidor não conseguiu mover as mensagens para a Lixeira.');
          moved += n;
        }
        await client.noop();
        if (client.mailbox && client.mailbox.exists === 0) return moved;
      } finally {
        lock.release();
      }
    }
    throw mailError('canceled', 'Chegaram mensagens novas na pasta enquanto ela era apagada. Ela continua no servidor — tente de novo.');
  }

  /** DELETE de uma pasta, com a Entrada selecionada (o CLOSE do imapflow apagaria as marcadas). false = já não existia. */
  async function deleteMailbox(acc, client, folderPath) {
    const lock = await lockFolder(client, 'INBOX');
    try {
      resetSink(client);
      const r = await client.mailboxDelete(folderPath);
      if (!r) throw commandFailure(client, 'Não foi possível apagar a pasta.');
      return true;
    } catch (err) {
      if (err instanceof MailError) throw err;
      const e = mapFolderError(err);
      if (e && e.code === 'not-found') return false;
      throw folderRefusal(acc, 'apagar pasta', err);
    } finally {
      lock.release();
    }
  }

  /**
   * Assinaturas de uma pasta renomeada (SUBSCRIBE no caminho novo, UNSUBSCRIBE no velho), depois do RENAME que já deu
   * certo: por tentativa, até SUBSCRIBE_BUDGET e nunca além de 3 s antes do prazo da operação. Erro ou demora não sobem
   * (o RENAME não se desfaz); pendurado = a conexão de trabalho cai (tinha um comando sem resposta). → quantas seguiram.
   */
  async function moveSubscriptions(acc, client, moved, until) {
    const wanted = moved.filter((m) => m.subscribed);
    const budget = Math.min(SUBSCRIBE_BUDGET, until - Date.now() - 3000);
    if (!wanted.length) return 0;
    let subs = 0;
    if (budget <= 0) {
      acc.log(`renomear pasta: assinaturas não acompanharam (sem tempo; ${wanted.length} pendentes)`);
      return 0;
    }
    try {
      await withTimeout(
        quietly(client, async () => {
          for (const m of wanted) {
            if (!client.usable) break;
            await client.mailboxSubscribe(m.to);
            await client.mailboxUnsubscribe(m.from);
            subs++;
          }
        }),
        budget,
        () => dropWork(acc),
      );
    } catch (err) {
      acc.log(`renomear pasta: assinaturas não acompanharam (${isTimeout(err) ? 'tempo esgotado' : logCodes(err)}; ${subs} de ${wanted.length})`);
    }
    return subs;
  }

  /** Depois de renomear/apagar: cache de pastas e de anexos, e a pasta de arquivo da conta segue o caminho novo. */
  function afterFolderChange(acc, moved) {
    acc.folderCache = null;
    for (const m of moved) purgeCache(acc.id, m.from);
    const arch = acc.config && acc.config.archive;
    if (typeof arch !== 'string') return;
    for (const m of moved) {
      if (arch !== m.from) continue;
      acc.config.archive = m.to;
      event(acc.id, 'config', { archive: m.to });
      break;
    }
  }

  // ---------- cache de anexos ----------

  const cacheKey = (account, folder, uid) => `${account}\n${folder}\n${uid}`;

  function cachePut(account, folder, uid, uidValidity, attachments) {
    const key = cacheKey(account, folder, uid);
    cache.delete(key);
    const bytes = attachments.reduce((n, a) => n + (a.content ? a.content.length : 0), 0);
    if (!attachments.length || bytes > CACHE_MAX_BYTES) return;
    cache.set(key, { account, folder, uid, uidValidity, attachments, bytes, usedAt: Date.now() });
    let total = 0;
    for (const v of cache.values()) total += v.bytes;
    for (const [k, v] of cache) {
      if (cache.size <= CACHE_MAX_MESSAGES && total <= CACHE_MAX_BYTES) break;
      cache.delete(k);
      total -= v.bytes;
    }
    if (!cacheSweep) {
      // Varredura das que passaram do prazo sem uso; para sozinha com o cache vazio (unref: não segura o processo). Fora
      // do contexto da conexão que pediu (als.exit): o timer não prende o cliente dela nem é atribuído a ela
      cacheSweep = als.exit(() => setInterval(sweepCache, Math.min(CACHE_SWEEP_MS, cacheTtl)));
      if (typeof cacheSweep.unref === 'function') cacheSweep.unref();
    }
  }

  function sweepCache() {
    const now = Date.now();
    for (const [k, v] of cache) if (now - v.usedAt >= cacheTtl) cache.delete(k);
    if (!cache.size) stopCacheSweep();
  }

  function stopCacheSweep() {
    if (cacheSweep) clearInterval(cacheSweep);
    cacheSweep = null;
  }

  /** Entrada do cache (marca como recente). uidValidity = null aceita qualquer (conexão fora do ar). */
  function cacheGet(account, folder, uid, uidValidity) {
    const key = cacheKey(account, folder, uid);
    const hit = cache.get(key);
    if (!hit) return null;
    if ((uidValidity !== null && hit.uidValidity !== uidValidity) || Date.now() - hit.usedAt >= cacheTtl) {
      cache.delete(key);
      return null;
    }
    cache.delete(key);
    hit.usedAt = Date.now();
    cache.set(key, hit);
    return hit.attachments;
  }

  function purgeCache(account, folder = null, uids = null) {
    const only = uids ? new Set(uids) : null;
    for (const [k, v] of cache) {
      if (v.account !== account) continue;
      if (folder !== null && v.folder !== folder) continue;
      if (only && !only.has(v.uid)) continue;
      cache.delete(k);
    }
  }

  /** Busca e decodifica a mensagem inteira (≤ 30 MB) para tirar os anexos. Dentro de withWork. */
  async function fetchAttachments(acc, client, folder, uid, { tooLarge }) {
    const lock = await lockFolder(client, folder);
    try {
      const uv = String(client.mailbox.uidValidity || '0');
      const hit = cacheGet(acc.id, folder, uid, uv);
      if (hit) return { attachments: hit };
      const meta = await client.fetchOne(String(uid), { uid: true, size: true }, { uid: true });
      if (!meta) throw mailError('not-found', 'A mensagem não existe mais (foi apagada ou movida).');
      if ((Number(meta.size) || 0) > MAX_SOURCE) throw tooLarge();
      const row = await client.fetchOne(String(uid), { uid: true, source: true }, { uid: true });
      if (!row || !row.source) throw mailError('not-found', 'A mensagem não existe mais (foi apagada ou movida).');
      return { uidValidity: uv, source: row.source };
    } finally {
      lock.release();
    }
  }

  async function attachmentsFrom(acc, folder, uid, got) {
    if (got.attachments) return got.attachments;
    let parsed;
    try {
      parsed = await P.parseSource(got.source);
    } catch (err) {
      acc.log(`anexos: mensagem ilegível (${logCodes(err)})`);
      throw mailError('protocol', 'Não foi possível ler esta mensagem.');
    }
    const { attachments } = P.messageFromParsed(parsed);
    cachePut(acc.id, folder, uid, got.uidValidity, attachments);
    return attachments;
  }

  // ---------- métodos ----------

  const methods = {
    async configure(p) {
      const id = V.accountId(p.account);
      const config = V.config(p.config);
      const secret = V.secret(p.secret);
      let acc = accounts.get(id);
      if (!acc) {
        acc = newAccount(id);
        accounts.set(id, acc);
      }
      const prev = acc.config;
      const key = connectionKey(config, secret);
      const changed = acc.key !== null && acc.key !== key;
      if (prev && (prev.imap.host !== config.imap.host || prev.imap.port !== config.imap.port || (prev.imap.user || prev.email) !== (config.imap.user || config.email))) {
        // Outro servidor ou outro usuário: o que se sabia da Entrada não vale mais, e a cópia em Enviados em curso não
        // vai para a conta nova (sentGen)
        acc.sentGen++;
        acc.inbox = { uidValidity: null, maxSeenUid: null };
        acc.unread = null;
        acc.folderCache = null;
        acc.noListStatus = false;
        purgeCache(id);
      }
      acc.config = config;
      acc.secret = secret;
      acc.key = key;
      acc.forgotten = false;
      if (changed) {
        acc.halted = null;
        acc.haltError = null;
        acc.folderCache = null;
        dropWork(acc);
        if (acc.started) {
          acc.log('configuração nova: reconectando');
          acc.backoff = 0;
          connectWatcher(acc);
        }
      }
      return true;
    },

    async start(p) {
      const id = V.accountId(p.account);
      const acc = accounts.get(id);
      if (!acc || !acc.config) throw mailError('invalid', 'Conta de e-mail sem configuração.');
      const wasHalted = !!acc.halted;
      acc.halted = null;
      acc.haltError = null;
      if (!acc.started) {
        acc.started = true;
        acc.backoff = 0;
        connectWatcher(acc);
      } else if (wasHalted || (!acc.watcher && !acc.retryTimer)) {
        acc.backoff = 0;
        connectWatcher(acc);
      }
      return true;
    },

    async stop(p) {
      const acc = accounts.get(V.accountId(p.account));
      if (!acc) return true;
      acc.started = false;
      await closeAll(acc, { graceful: true });
      return true;
    },

    async forget(p) {
      const id = V.accountId(p.account);
      const acc = accounts.get(id);
      if (!acc) return true;
      acc.started = false;
      acc.forgotten = true;
      accounts.delete(id);
      await closeAll(acc, { graceful: true });
      acc.config = null;
      acc.secret = null;
      acc.key = null;
      acc.folderCache = null;
      acc.sentIds.clear();
      purgeCache(id);
      return true;
    },

    async reconnect(p) {
      const list = p.account != null ? [accounts.get(V.accountId(p.account))].filter(Boolean) : [...accounts.values()];
      for (const acc of list) {
        // Senha recusada nunca tenta de novo sozinha (só configure com senha nova ou start); certificado tenta: a
        // conexão nova valida tudo de novo e, se continuar ruim, para de novo na hora
        if (!acc.started || acc.forgotten || acc.halted === 'auth') continue;
        if (acc.halted === 'tls') {
          acc.halted = null;
          acc.haltError = null;
          acc.log('certificado: tentando de novo (reconexão)');
        }
        acc.backoff = 0;
        dropWork(acc);
        connectWatcher(acc); // emite 'connecting' já, antes da resposta
      }
      return true;
    },

    async ping() {
      return true;
    },

    // Assinatura (1.6.0), só o main chama: limpa o HTML importado (o main lê o arquivo e as imagens) e monta a prévia
    // com o mesmo código do envio (data: no lugar dos cids)
    // keep: [n] = o HTML já limpo, só com as imagens cid:sig-N dessa lista (as que faltaram saem)
    async signatureClean(p) {
      const deadline = callerDeadline(p);
      if (typeof p.html !== 'string') throw mailError('invalid', 'Assinatura inválida.');
      if (p.keep != null && (!Array.isArray(p.keep) || p.keep.length > SIG.LIMITS.images || !p.keep.every((n) => Number.isInteger(n) && n >= 1 && n <= SIG.LIMITS.images))) throw mailError('invalid', 'Assinatura inválida.');
      const out = p.keep ? SIG.clean(p.html, { mode: 'stored', images: p.keep }) : SIG.clean(p.html, { mode: 'import' });
      if (deadline && Date.now() > deadline) throw mailError('offline', 'A limpeza da assinatura demorou demais.');
      const { scripts, forms, handlers, styles, other, images, limits } = out.removed;
      engineLog(`assinatura: HTML limpo, ${out.refs.length} imagens, ${out.links.length} sites, removidos ${scripts + forms + handlers + styles + other + images + limits}`);
      return { html: out.html, text: out.text, refs: out.refs, links: out.links, removed: out.removed, empty: !SIG.hasContent(out) };
    },

    async signaturePreview(p) {
      const html = C.signaturePreviewHtml(p.signature);
      if (html == null) throw mailError('invalid', 'Não deu para mostrar esta assinatura.');
      return { html };
    },

    async shutdown() {
      await shutdownAll();
      return true;
    },

    async test(p) {
      const config = V.config(p.config);
      const secret = V.secret(p.secret);
      if (!secret) throw mailError('invalid', 'Digite a senha.');
      const deadline = Date.now() + TEST_TIMEOUT;
      const [imap, smtp] = await Promise.all([testImap(config, secret, deadline), testSmtp(config, secret, deadline)]);
      const out = { imap: imap.result, smtp: smtp.result };
      if (Number.isInteger(imap.folders)) out.folders = imap.folders;
      if (imap.capabilities) out.capabilities = imap.capabilities;
      engineLog(`teste: IMAP ${imap.result.ok ? 'ok' : imap.result.error.code}, SMTP ${smtp.result.ok ? 'ok' : smtp.result.error.code} (${config.imap.host}:${config.imap.port} / ${config.smtp.host}:${config.smtp.port})`);
      return out;
    },

    async folders(p) {
      const acc = need(p.account);
      const deadline = callerDeadline(p);
      return withWork(acc, 'pastas', (client, until) => loadFolders(acc, client, { until }), { timeout: OP_TIMEOUT_LONG, retry: true, deadline });
    },

    async list(p) {
      const acc = need(p.account);
      const folder = V.folder(p.folder);
      const cursor = V.cursor(p.cursor);
      const limit = V.limit(p.limit, 50, 100);
      const deadline = callerDeadline(p);
      return withWork(
        acc,
        'lista',
        async (client, until) => {
          // Pasta já selecionada: o lock não manda comando e o servidor só entrega EXPUNGE/EXISTS de outro aparelho com
          // um comando que permita (RFC 3501 §7.4.1) — o NOOP traz a pasta em dia antes de ler o total e a página
          const mb = client.mailbox;
          const wasOpen = !!(mb && (mb.path === folder || (isInbox(mb.path) && isInbox(folder))));
          // A caixa desta conexão (1.7): a tela a devolve com o que age nas UIDs desta página (apagar de vez)
          const box = boxKey(acc.config);
          const lock = await lockFolder(client, folder);
          try {
            if (wasOpen) await client.noop();
            return { ...(await listPage(acc, client, folder, cursor, limit, until)), box };
          } finally {
            lock.release();
          }
        },
        { timeout: OP_TIMEOUT_LONG, retry: true, deadline },
      );
    },

    async search(p) {
      const acc = need(p.account);
      const folder = V.folder(p.folder);
      const q = V.queryOptional(p.query);
      const filters = V.filters(p.filters);
      if (!q && !criteria.hasFilters(filters)) throw mailError('invalid', 'Escolha um filtro ou digite algo para buscar.');
      const cursor = V.cursor(p.cursor);
      const limit = V.limit(p.limit, 50, 100);
      const body = p.body === true;
      const deadline = callerDeadline(p);
      return withWork(
        acc,
        'busca',
        async (client, until) => {
          const box = boxKey(acc.config);
          const lock = await lockFolder(client, folder);
          try {
            return { ...(await searchPage(acc, client, folder, { q, body, filters, cursor, limit, until })), box };
          } finally {
            lock.release();
          }
        },
        { timeout: OP_TIMEOUT_LONG, retry: true, deadline },
      );
    },

    async open(p) {
      const acc = need(p.account);
      const folder = V.folder(p.folder);
      const uid = V.uid(p.uid);
      if (p.markSeen != null && typeof p.markSeen !== 'boolean') throw mailError('invalid', 'Parâmetro inválido.');
      const markSeen = p.markSeen !== false;
      const deadline = callerDeadline(p);
      const got = await withWork(
        acc,
        'abrir',
        async (client) => {
          const box = boxKey(acc.config);
          const lock = await lockFolder(client, folder);
          try {
            const uidValidity = String(client.mailbox.uidValidity || '0');
            const meta = await client.fetchOne(String(uid), { uid: true, flags: true, size: true, envelope: true, bodyStructure: true, internalDate: true, threadId: true }, { uid: true });
            if (!meta) throw mailError('not-found', 'A mensagem não existe mais (foi apagada ou movida).');
            let source = null;
            let truncated = null;
            if ((Number(meta.size) || 0) > MAX_SOURCE) truncated = await readTruncated(client, uid, meta);
            else {
              const row = await client.fetchOne(String(uid), { uid: true, source: true }, { uid: true });
              if (!row || !row.source) throw mailError('not-found', 'A mensagem não existe mais (foi apagada ou movida).');
              source = row.source;
            }
            const flags = meta.flags || new Set();
            let seen = flags.has('\\Seen');
            let marked = false;
            if (markSeen && !seen) {
              resetSink(client);
              if ((await client.messageFlagsAdd(String(uid), ['\\Seen'], { uid: true })) !== false) {
                seen = true;
                marked = true;
              }
            }
            return { uidValidity, box, meta, source, truncated, seen, marked, flagged: flags.has('\\Flagged'), answered: flags.has('\\Answered'), canTag: canTagOf(client), tagKeywords: tagKeywordsOf(client) };
          } finally {
            lock.release();
          }
        },
        { timeout: OP_TIMEOUT_LONG, retry: true, deadline, box: boxKey(acc.config) },
      );
      if (got.marked && isInbox(folder)) scheduleUnread(acc);
      let body;
      if (got.source) {
        let parsed;
        try {
          parsed = await P.parseSource(got.source);
        } catch (err) {
          acc.log(`abrir: mensagem ilegível (${logCodes(err)})`);
          throw mailError('protocol', 'Não foi possível ler esta mensagem.');
        }
        const { message, attachments } = P.messageFromParsed(parsed);
        cachePut(acc.id, folder, uid, got.uidValidity, attachments);
        body = { ...message, truncated: false };
      } else {
        const t = got.truncated;
        const head = P.messageFromEnvelope(got.meta.envelope, t.references);
        body = { ...head, text: t.text != null ? t.text : t.html ? P.htmlToText(t.html) : '', html: t.html, attachments: P.structureAttachments(got.meta.bodyStructure), truncated: true };
      }
      // Mesma ordem da lista: o mailparser troca um Date ilegível por "agora", então a data do corpo vem por último
      const date = isoDate(got.meta.envelope && got.meta.envelope.date) || isoDate(got.meta.internalDate) || body.date;
      return {
        uid,
        folder,
        messageId: body.messageId,
        inReplyTo: body.inReplyTo,
        references: body.references,
        date,
        from: body.from,
        to: body.to,
        cc: body.cc,
        bcc: body.bcc,
        replyTo: body.replyTo,
        subject: body.subject,
        text: body.text,
        html: body.html,
        attachments: body.attachments,
        seen: got.seen,
        flagged: got.flagged,
        answered: got.answered,
        draft: !!(got.meta.flags && got.meta.flags.has('\\Draft')),
        keywords: P.keywordsOf(got.meta.flags),
        threadId: P.threadIdOf(got.meta.threadId),
        special: specialOf(acc, folder),
        canTag: got.canTag,
        tagKeywords: got.tagKeywords || null,
        truncated: body.truncated,
        // A caixa e a UIDVALIDITY da pasta quando a mensagem foi aberta (1.7): o apagar de vez pelo leitor leva as duas
        uidValidity: got.uidValidity,
        box: got.box,
      };
    },

    /**
     * Conversa (1.6.0): as mensagens da conversa das UIDs dadas (as que a tela conhece nesta pasta). scope 'folder' =
     * na própria pasta; 'related' = na pasta par (Enviados, ou a Entrada vista de Enviados; nenhuma de Todas, Spam,
     * Lixeira e Rascunhos). O motor tira os ids das mensagens (a tela nunca manda ids nem texto): o id de conversa do
     * servidor (X-GM-THRID/THREADID) quando há, senão o OU de Message-ID/In-Reply-To/References da raiz e das mais
     * novas (até 12); busca recusada = de novo só com a raiz e a mais nova; recusada de novo = só as UIDs dadas e
     * partial 'search-refused'. Pelo cabeçalho, fica só o mesmo assunto: References forjado não traz outra conversa; sem
     * assunto ("", "Re:") só a resposta direta (In-Reply-To) de quem participa a uma mensagem da conversa. Rascunho sai;
     * na pasta par, sai a cópia de uma mensagem que já está na pasta (mesmo Message-ID). Isso tudo decide ANTES do
     * limite (o que cita o mesmo id e não passa não ocupa lugar da conversa; examina até 3× o limite) e as UIDs dadas
     * sempre voltam (na própria pasta). Vai na fila da conta com prioridade baixa (cede a vez a abrir, listar…).
     * Devolve { folder, messages (resumo + folder + snippet, da mais nova para a mais antiga; as 100 mais novas, 50 na
     * par), total (as que passam; as não examinadas contam), capped, method ('thread-id'|'headers'|'none'), partial }.
     */
    async thread(p) {
      const acc = need(p.account);
      const folder = V.folder(p.folder);
      const uids = V.uids(p.uids, V.THREAD_UIDS_MAX);
      const scope = V.threadScope(p.scope);
      const deadline = callerDeadline(p);
      const started = Date.now();
      const out = await withWork(
        acc,
        'conversa',
        async (client, until) => {
          // 1. As mensagens que a tela conhece, na pasta dela
          let lock = await lockFolder(client, folder);
          let seeds;
          try {
            const got = await fetchTolerant(acc, client, uids, SUMMARY_QUERY, { uid: true, until, label: 'conversa', kind: folderKind(acc, client, folder) });
            seeds = got.rows.filter((r) => r && Number.isInteger(r.uid) && r.envelope);
          } finally {
            lock.release();
          }
          if (!seeds.length) throw mailError('not-found', 'A mensagem não existe mais (foi apagada ou movida).');
          const seedSummaries = seeds.map(P.summaryFromFetch).sort((a, b) => a.uid - b.uid);
          // 2. Onde buscar
          let target = folder;
          if (scope === 'related') {
            target = await relatedFolder(acc, client, folder);
            if (!target) return { folder: null, messages: [], total: 0, capped: false, method: 'none', partial: null };
          }
          // 3. A busca
          const ids = [];
          for (const m of seedSummaries) ids.push(...m.references, m.inReplyTo, m.messageId);
          const threadIds = env.PALETTE_MAIL_NO_THREADID === '1' ? [] : [...new Set(seedSummaries.map((m) => m.threadId).filter(Boolean))];
          const threadId = threadIds.length ? seedSummaries.filter((m) => m.threadId).pop().threadId : null;
          lock = await lockFolder(client, target);
          try {
            const kind = folderKind(acc, client, target);
            let method = 'headers';
            let found = null;
            let partial = null;
            if (threadId) {
              found = await threadSearch(acc, client, criteria.threadCriteria({ threadId }), 'id');
              if (found) method = 'thread-id';
            }
            if (!found) {
              const full = criteria.threadCriteria({ ids });
              found = full ? await threadSearch(acc, client, full, 'cabeçalhos') : [];
              if (!found) {
                const minimal = criteria.threadCriteria({ ids, minimal: true });
                found = minimal ? await threadSearch(acc, client, minimal, 'cabeçalhos reduzida') : [];
                if (!found) {
                  partial = 'search-refused';
                  found = [];
                }
              }
            }
            // 4. Quem é da conversa: o assunto separa conversas (menos pelo id do servidor); rascunho sai; na par, a cópia
            // do que já está na pasta sai; na própria pasta as UIDs dadas sempre ficam
            const seedUids = new Set(target === folder ? seedSummaries.map((m) => m.uid) : []);
            const known = new Map();
            for (const m of seedSummaries) if (seedUids.has(m.uid)) known.set(m.uid, m);
            const pool = new Set(found.filter((u) => Number.isInteger(u) && u > 0));
            for (const u of seedUids) pool.add(u);
            const subjects = new Set(seedSummaries.map((m) => m.subjectKey).filter(Boolean));
            const seedIds = new Set(seedSummaries.map((m) => m.messageId).filter(Boolean));
            const convIds = new Set(ids.filter(Boolean));
            const people = new Set();
            for (const m of seedSummaries) for (const a of [m.from, ...(m.to || []), ...(m.cc || [])]) if (a && a.address) people.add(String(a.address).toLowerCase());
            const own = String(acc.config.email || '').toLowerCase();
            if (own) people.add(own);
            const verdict = (m) => {
              if (seedUids.has(m.uid)) return 'in';
              if (m.draft || (target !== folder && m.messageId && seedIds.has(m.messageId))) return 'out';
              if (method === 'thread-id') return 'in';
              if (m.subjectKey) return subjects.has(m.subjectKey) ? 'in' : 'out';
              return 'empty'; // sem assunto: decide depois, com os ids da conversa
            };
            // Resposta direta sem assunto: In-Reply-To de uma mensagem da conversa, de quem participa dela
            const directReply = (m) => !!m.inReplyTo && convIds.has(m.inReplyTo) && !!m.from && people.has(String(m.from.address || '').toLowerCase());
            const cap = scope === 'related' ? THREAD_RELATED_MAX : THREAD_MAX;
            const all = [...pool].sort((a, b) => b - a);
            const rows = new Map();
            for (const r of seeds) rows.set(r.uid, r);
            const inConv = new Map(); // uid → resumo
            const empty = [];
            let examined = 0;
            while (examined < all.length && inConv.size < cap && examined < cap * THREAD_EXAMINE_FACTOR) {
              if (examined > 0 && Date.now() > until - SNIPPET_MIN_LEFT) break;
              const batch = all.slice(examined, examined + cap);
              examined += batch.length;
              const missing = batch.filter((u) => !known.has(u));
              if (missing.length) {
                const got = await fetchTolerant(acc, client, missing, SUMMARY_QUERY, { uid: true, until, label: 'conversa', kind });
                for (const r of got.rows) if (r && Number.isInteger(r.uid) && r.envelope) {
                  rows.set(r.uid, r);
                  known.set(r.uid, P.summaryFromFetch(r));
                }
              }
              for (const u of batch) {
                const m = known.get(u);
                const v = m ? verdict(m) : 'out';
                if (v === 'in') {
                  inConv.set(u, m);
                  if (m.messageId) convIds.add(m.messageId);
                } else if (v === 'empty') empty.push(m);
              }
            }
            for (const m of empty) if (directReply(m)) inConv.set(m.uid, m);
            for (const u of seedUids) if (known.has(u)) inConv.set(u, known.get(u)); // sementes mais antigas que o examinado
            // 5. As mais novas até o limite, com as UIDs dadas sempre dentro
            const sorted = [...inConv.values()].sort((a, b) => b.uid - a.uid);
            const seedsIn = sorted.filter((m) => seedUids.has(m.uid));
            const room = Math.max(0, cap - seedsIn.length);
            const others = sorted.filter((m) => !seedUids.has(m.uid));
            const picked = new Set([...seedsIn, ...others.slice(0, room)].map((m) => m.uid));
            const messages = sorted.filter((m) => picked.has(m.uid));
            const unexamined = all.slice(examined).filter((u) => !inConv.has(u)).length;
            // 6. Trechos das mais novas
            await threadSnippets(acc, client, messages.slice(0, THREAD_SNIPPETS), rows, until);
            const total = sorted.length + unexamined;
            return { folder: target, messages: messages.map((m) => ({ ...m, folder: target, snippet: m.snippet || '' })), total, capped: total > messages.length, method, partial };
          } finally {
            lock.release();
          }
        },
        { timeout: OP_TIMEOUT_LONG, retry: true, deadline, low: true },
      );
      acc.log(`conversa: ${scope === 'related' ? 'par' : 'pasta'} ${out.method}${out.partial ? ` parcial=${out.partial}` : ''}, ${out.messages.length} de ${out.total}${out.capped ? ' (limite)' : ''} em ${Date.now() - started} ms`);
      return out;
    },

    async saveAttachment(p) {
      const acc = need(p.account);
      const folder = V.folder(p.folder);
      const uid = V.uid(p.uid);
      const id = V.attachmentId(p.id);
      const target = V.filePath(p.path);
      const deadline = callerDeadline(p);
      try {
        if (id[0] === 's') {
          // Parte da BODYSTRUCTURE (mensagem grande demais): baixa direto para o arquivo, sem passar pela memória
          return await withWork(
            acc,
            'anexo',
            async (client) => {
              const lock = await lockFolder(client, folder);
              try {
                const dl = await client.download(String(uid), id.slice(1), { uid: true, decodeText: false });
                if (!dl || !dl.content) throw mailError('not-found', 'O anexo não existe mais.');
                const size = await writeFileSafe(target, dl.content);
                return { path: target, size };
              } finally {
                lock.release();
              }
            },
            { timeout: OP_TIMEOUT_SAVE, deadline, box: boxKey(acc.config) },
          );
        }
        let attachments;
        try {
          const got = await withWork(acc, 'anexo', (client) => fetchAttachments(acc, client, folder, uid, { tooLarge: () => mailError('not-found', 'Abra a mensagem de novo para salvar o anexo.') }), { timeout: OP_TIMEOUT_SAVE, retry: true, deadline, box: boxKey(acc.config) });
          attachments = await attachmentsFrom(acc, folder, uid, got);
        } catch (err) {
          // Sem conexão agora: o que estava na tela ainda está no cache
          const hit = err instanceof MailError && err.code === 'offline' ? cacheGet(acc.id, folder, uid, null) : null;
          if (!hit) throw err;
          attachments = hit;
        }
        const att = attachments.find((a) => a.id === id);
        if (!att) throw mailError('not-found', 'O anexo não foi encontrado nesta mensagem.');
        const size = await writeFileSafe(target, att.content);
        return { path: target, size };
      } catch (err) {
        const fe = fileError(err);
        if (fe) throw fe;
        throw err;
      }
    },

    async setFlags(p) {
      const acc = need(p.account);
      const folder = V.folder(p.folder);
      const uids = V.uids(p.uids);
      const add = V.flags(p.add);
      const remove = V.flags(p.remove).filter((f) => !add.includes(f));
      const deadline = callerDeadline(p);
      if (!add.length && !remove.length) return true;
      await withWork(acc, 'marcar', async (client) => {
        const lock = await lockFolder(client, folder);
        try {
          const range = uids.join(',');
          resetSink(client);
          if (add.length && !(await client.messageFlagsAdd(range, add, { uid: true }))) throw commandFailure(client, 'O servidor não aceitou a marcação.');
          if (remove.length && !(await client.messageFlagsRemove(range, remove, { uid: true }))) throw commandFailure(client, 'O servidor não aceitou a marcação.');
        } finally {
          lock.release();
        }
      }, { deadline, box: boxKey(acc.config) });
      emitChanged(acc, folder);
      if (isInbox(folder) && [...add, ...remove].includes('\\Seen')) scheduleUnread(acc);
      return true;
    },

    /**
     * Etiquetas (1.6.0): palavras-chave do Palette (palette_*) postas/tiradas com STORE ±FLAGS. A pasta que diz não
     * guardar palavras-chave (PERMANENTFLAGS sem \* nem a palavra) recusa ANTES de qualquer STORE — o imapflow tiraria a
     * palavra calado e devolveria false. Depois do STORE confere pelo FETCH FLAGS: palavra pedida que não ficou =
     * 'unsupported' (o Dovecot cheio de palavras some com o \*; servidor sem PERMANENTFLAGS só se sabe assim).
     */
    async setTags(p) {
      const acc = need(p.account);
      const folder = V.folder(p.folder);
      const uids = V.uids(p.uids);
      const add = V.keywords(p.add);
      const remove = V.keywords(p.remove).filter((k) => !add.includes(k));
      const deadline = callerDeadline(p);
      if (!add.length && !remove.length) throw mailError('invalid', 'Escolha uma etiqueta.');
      await withWork(acc, 'etiquetar', async (client) => {
        const lock = await lockFolder(client, folder);
        try {
          if (add.length && !add.every((k) => canStoreKeyword(client, k))) {
            acc.log(`etiquetas: a pasta não guarda palavras-chave (PERMANENTFLAGS sem \\*; ${add.length} pedida(s))`);
            throw mailError('unsupported', 'Este servidor não guarda etiquetas nesta pasta.');
          }
          const range = uids.join(',');
          resetSink(client);
          if (add.length && !(await client.messageFlagsAdd(range, add, { uid: true }))) throw tagFailure(acc, client);
          if (remove.length && !(await client.messageFlagsRemove(range, remove, { uid: true }))) throw tagFailure(acc, client);
          if (add.length) {
            const rows = await client.fetchAll(range, { uid: true, flags: true }, { uid: true });
            const found = rows.filter((r) => r && uids.includes(r.uid));
            if (!found.length) throw mailError('not-found', 'A mensagem não existe mais (foi apagada ou movida).');
            const missing = found.filter((r) => {
              const have = new Set([...(r.flags || [])].map((f) => String(f).toLowerCase()));
              return add.some((k) => !have.has(k));
            }).length;
            if (missing) {
              acc.log(`etiquetas: o servidor aceitou o STORE e não guardou a palavra (${missing} de ${found.length})`);
              throw mailError('unsupported', 'O servidor não guardou a etiqueta.');
            }
          }
        } finally {
          lock.release();
        }
      }, { deadline, box: boxKey(acc.config) });
      emitChanged(acc, folder);
      return true;
    },

    /**
     * Sugestões de endereços (1.6.0), uma vez por conta: os destinatários (Para, Cc, Cco) das últimas 300 mensagens de
     * Enviados (só o ENVELOPE). Até 1000 { address, name, count }, os mais frequentes primeiro, sem o próprio endereço.
     * Sem pasta Enviados = []. Só o main chama (não está na tabela da tela). Log só com contagens.
     */
    async contactsSeed(p) {
      const acc = need(p.account);
      const deadline = callerDeadline(p);
      const own = String(acc.config.email || '').toLowerCase();
      return withWork(
        acc,
        'sugestões',
        async (client, until) => {
          let folders = await getFolders(acc, client);
          let sent = findSpecial(folders, 'sent');
          if (!sent) {
            folders = await getFolders(acc, client, { fresh: true });
            sent = findSpecial(folders, 'sent');
          }
          if (!sent) {
            acc.log('sugestões: sem pasta Enviados');
            return [];
          }
          const lock = await lockFolder(client, sent);
          const seen = new Map(); // endereço → { address, name, count }
          let rows = 0;
          let refused = 0;
          try {
            const exists = Number(client.mailbox && client.mailbox.exists) || 0;
            if (!exists) return [];
            const from = Math.max(1, exists - CONTACTS_SEED_MESSAGES + 1);
            const seqs = [];
            for (let n = from; n <= exists; n++) seqs.push(n);
            // Tolerante como a lista: a mensagem que o servidor se recusa a entregar (Gmail: "Some messages could not be
            // FETCHed") é pulada e a semeadura vale com as outras
            const got = await fetchTolerant(acc, client, seqs, { uid: true, envelope: true }, { until, label: 'sugestões', kind: 'especial' });
            refused = got.refused.length + got.untried.length;
            for (const msg of got.rows) {
              rows++;
              const env = msg && msg.envelope;
              if (!env) continue;
              for (const a of [...(env.to || []), ...(env.cc || []), ...(env.bcc || [])]) {
                const address = typeof (a && a.address) === 'string' ? a.address.trim().toLowerCase() : '';
                if (!address || address.length > 254 || address === own || !C.isValidAddress(address)) continue;
                const name = typeof a.name === 'string' ? a.name.slice(0, 200) : '';
                const hit = seen.get(address);
                if (hit) {
                  hit.count++;
                  if (!hit.name && name) hit.name = name;
                } else if (seen.size < CONTACTS_SEED_MAX * 2) seen.set(address, { address, name, count: 1 });
              }
            }
          } finally {
            lock.release();
          }
          const out = [...seen.values()].sort((a, b) => b.count - a.count).slice(0, CONTACTS_SEED_MAX);
          acc.log(`sugestões: ${out.length} endereço(s) de ${rows} mensagem(ns) de Enviados${refused ? ` (${refused} não entregue(s))` : ''}`);
          return out;
        },
        { timeout: OP_TIMEOUT_LONG, retry: true, deadline },
      );
    },

    /**
     * Enviar mais tarde (1.6.0): o envio de um agendado saiu? (o main perdeu a resposta: prazo estourado, motor
     * reiniciado, queda do app durante o envio). Só o main chama (fora da tabela da tela). → { found: true|false|null,
     * sentSaved, inFlight? }. true = este motor viu o SMTP aceitar (sentIds) ou a cópia está em Enviados; false = não
     * está em Enviados; null = não dá para saber (sem pasta Enviados, busca recusada, sem conexão, prazo). inFlight = o
     * envio ainda corre neste motor (o main confere de novo depois). Com sentSaved === true (o servidor grava a cópia
     * sozinho, como o Gmail) a busca repete com SENT_CHECK_DELAYS: a cópia demora a aparecer. Log sem o Message-ID.
     */
    async findSent(p) {
      const acc = need(p.account);
      const messageId = V.messageId(p.messageId);
      if (!messageId) throw mailError('invalid', 'Message-ID inválido.');
      const deadline = callerDeadline(p);
      const sentSaved = acc.config.sentSaved;
      pruneSentIds(acc);
      if (acc.sentIds.has(messageId)) {
        acc.log('conferir envio: saiu (este motor viu o servidor aceitar)');
        return { found: true, sentSaved };
      }
      if (acc.sendingIds.has(messageId)) {
        acc.log('conferir envio: o envio ainda está em andamento');
        return { found: null, sentSaved, inFlight: true };
      }
      const delays = sentSaved === true ? [0, ...SENT_CHECK_DELAYS] : [0];
      for (const wait of delays) {
        if (wait) await sleep(wait);
        if (Number.isFinite(deadline) && Date.now() + 2000 > deadline) break;
        let found;
        try {
          found = await withWork(
            acc,
            'conferir envio',
            async (client) => {
              let folders = await getFolders(acc, client);
              let sent = findSpecial(folders, 'sent');
              if (!sent) {
                folders = await getFolders(acc, client, { fresh: true });
                sent = findSpecial(folders, 'sent');
              }
              if (!sent) return null;
              return inFolder(client, sent, messageId);
            },
            { timeout: OP_TIMEOUT, retry: true, deadline },
          );
        } catch (err) {
          acc.log(`conferir envio: sem resposta (${err instanceof MailError ? err.code : logCodes(err)})`);
          return { found: null, sentSaved };
        }
        if (found === null) {
          acc.log('conferir envio: sem pasta Enviados');
          return { found: null, sentSaved };
        }
        if (found) {
          acc.log('conferir envio: está em Enviados');
          return { found: true, sentSaved };
        }
      }
      if (sentSaved === true && Number.isFinite(deadline) && Date.now() + 2000 > deadline) return { found: null, sentSaved };
      acc.log('conferir envio: não está em Enviados');
      return { found: false, sentSaved };
    },

    /**
     * Enviar mais tarde (1.6.0): copia os anexos do original de um encaminhamento agendado para a pasta do agendado
     * (dir, escolhida pelo main) na hora de agendar — arquivar o original muda a UID dele. Os anexos que fazem parte do
     * corpo (inline) ficam de fora, como no envio. Arquivos a<first>, a<first+1>… (0600, sem sobrescrever). → { files:
     * [{ file, filename, contentType, size }] }. Mais que maxBytes (até 25 MB) = too-large; UID que sumiu = not-found.
     * Só o main chama. Log só com contagens.
     */
    async stageForward(p) {
      const acc = need(p.account);
      const folder = V.folder(p.folder);
      const uid = V.uid(p.uid);
      const dir = V.filePath(p.dir);
      const first = Number.isInteger(p.first) && p.first >= 1 && p.first <= 999 ? p.first : null;
      const maxBytes = Number.isInteger(p.maxBytes) && p.maxBytes >= 0 && p.maxBytes <= C.MAX_ATTACHMENTS_BYTES ? p.maxBytes : C.MAX_ATTACHMENTS_BYTES;
      if (first === null) throw mailError('invalid', 'Pedido inválido.');
      const deadline = callerDeadline(p);
      const tooLarge = () => mailError('too-large', 'Os anexos passam de 25 MB (contando os do original).');
      const got = await withWork(acc, 'encaminhar depois', (client) => fetchAttachments(acc, client, folder, uid, { tooLarge }), { timeout: OP_TIMEOUT_LONG, retry: true, deadline, box: boxKey(acc.config) });
      const original = (await attachmentsFrom(acc, folder, uid, got)).filter((a) => a && !a.inline && a.content);
      let total = 0;
      for (const a of original) total += a.content.length;
      if (total > maxBytes) throw tooLarge();
      if (first + original.length - 1 > 999) throw mailError('invalid', 'Anexos demais.');
      const written = [];
      const files = [];
      try {
        let n = first;
        for (const a of original) {
          const file = `a${n++}`;
          const target = path.join(dir, file);
          await fsp.writeFile(target, a.content, { flag: 'wx', mode: 0o600 });
          written.push(target);
          files.push({ file, filename: C.cleanFilename(a.filename || 'anexo'), contentType: C.cleanContentType(a.contentType) || 'application/octet-stream', size: a.content.length });
        }
      } catch (err) {
        for (const f of written) await fsp.unlink(f).catch(() => {});
        acc.log(`encaminhar depois: anexos não copiados (${err instanceof MailError ? err.code : logCodes(err)})`);
        const fe = fileError(err);
        throw fe || err;
      }
      acc.log(`encaminhar depois: ${files.length} anexo(s) copiado(s)`);
      return { files };
    },

    /**
     * Move { folder, uids (até 500), to, uidValidity?, box? } → { to, uidValidity, map, box } (1.7). box = a caixa
     * (boxKey) em que o mover aconteceu; o "Desfazer" a manda de volta junto da uidValidity (obrigatória com ela): outra
     * caixa = 'stale' antes de qualquer comando. map = [[origem, destino], …]
     * do COPYUID (UIDPLUS), só das UIDs pedidas; [] = o servidor tem UIDPLUS e nada saiu (a UID não existia mais); null =
     * sem UIDPLUS (a tela não oferece "Desfazer"). uidValidity = a do DESTINO (texto), a que o "Desfazer" manda de volta:
     * com ela, a pasta de origem que mudou de UIDVALIDITY desde o mover é 'stale', sem comando (a mesma UID pode ser
     * outra mensagem). Gmail (X-GM-EXT-1) saindo de "Todos os e-mails" (\All): COPY em vez de MOVE — lá a mensagem fica
     * em "Todos" pela regra do próprio Gmail; o EXPUNGE do MOVE, conforme o ajuste da conta, a mandaria à Lixeira.
     */
    async move(p) {
      const acc = need(p.account);
      const folder = V.folder(p.folder);
      const uids = V.uids(p.uids);
      const to = V.destination(p.to);
      const expectValidity = p.uidValidity === undefined || p.uidValidity === null ? null : V.uidValidity(p.uidValidity);
      // 1.7: o "Desfazer" (com uidValidity) leva também a caixa do mover; sem ela, o mapa pode ser de outra caixa
      const expectBox = p.box === undefined || p.box === null ? null : V.box(p.box);
      if (expectValidity !== null && expectBox === null) throw mailError('invalid', 'Pedido inválido.');
      const deadline = callerDeadline(p);
      const result = await withWork(acc, 'mover', async (client) => {
        // Outra caixa (a conta trocou de servidor, porta ou usuário desde o mover): nenhum comando, nem o LIST
        const box = boxKey(acc.config);
        if (expectBox !== null && expectBox !== box) {
          acc.log('mover: stale (caixa)');
          throw mailError('stale', 'Não dá mais para desfazer: a conta mudou de servidor ou de usuário.');
        }
        let folders = await getFolders(acc, client);
        let dest = null;
        let created = null;
        const special = async (type) => {
          let hit = findSpecial(folders, type);
          if (!hit) {
            folders = await getFolders(acc, client, { fresh: true });
            hit = findSpecial(folders, type);
          }
          return hit;
        };
        if (to.special === 'inbox') dest = 'INBOX';
        else if (to.special === 'trash' || to.special === 'junk') {
          dest = await special(to.special);
          if (!dest) throw mailError('not-found', to.special === 'trash' ? 'Não há pasta Lixeira neste servidor.' : 'Não há pasta de Spam neste servidor.');
        } else if (to.special === 'archive') {
          dest = (await special('archive')) || findSpecial(folders, 'all');
          if (!dest && acc.config.archive && folderExists(folders, acc.config.archive)) dest = acc.config.archive;
          if (!dest) {
            // Sem \Archive nem \All: cria "Arquivo" no namespace pessoal, com prefixo e delimitador do servidor
            // ('INBOX.Arquivo' em cPanel/Courier)
            resetSink(client);
            const r = await client.mailboxCreate(personalPath(client.namespace, folders, 'Arquivo'));
            if (!r || !r.path) throw commandFailure(client, 'Não foi possível criar a pasta Arquivo.');
            dest = r.path;
            created = r.path;
            acc.folderCache = null;
            acc.log(`pasta de arquivo ${r.created ? 'criada' : 'já existia'}`);
          }
        } else {
          // Pasta pelo caminho ({ folder }): mesmo com o nome "archive" ou "Lixeira", é ela, não a especial
          dest = to.folder;
          if (!isInbox(dest) && !folderExists(folders, dest)) {
            folders = await getFolders(acc, client, { fresh: true });
            if (!folderExists(folders, dest)) throw mailError('not-found', 'A pasta de destino não existe mais.');
          }
        }
        if (dest === folder || (isInbox(dest) && isInbox(folder))) {
          throw mailError('invalid', to.special === 'trash' ? 'A mensagem já está na Lixeira.' : 'A mensagem já está nessa pasta.');
        }
        const lock = await lockFolder(client, folder);
        let r;
        try {
          if (expectValidity !== null && String((client.mailbox && client.mailbox.uidValidity) || '0') !== expectValidity) {
            throw mailError('stale', 'Não dá mais para desfazer: a pasta mudou no servidor.');
          }
          resetSink(client);
          const fromAll = hasCapability(client, 'X-GM-EXT-1') && findSpecial(folders, 'all') === folder;
          r = fromAll ? await client.messageCopy(uids.join(','), dest, { uid: true }) : await client.messageMove(uids.join(','), dest, { uid: true });
          if (!r) throw commandFailure(client, 'O servidor não conseguiu mover a mensagem.');
        } finally {
          lock.release();
        }
        return { dest, created, map: moveMap(r, uids, hasCapability(client, 'UIDPLUS')), uidValidity: r.uidValidity == null ? null : String(r.uidValidity), box };
        // O "Desfazer" (com a caixa do mover) é recusado lá em cima, com o texto dele, também se esperava a vez na fila
      }, { deadline, box: expectBox === null ? boxKey(acc.config) : null });
      if (result.created && acc.config.archive !== result.created) {
        acc.config.archive = result.created;
        event(acc.id, 'config', { archive: result.created });
      }
      purgeCache(acc.id, folder, uids);
      emitChanged(acc, folder);
      emitChanged(acc, result.dest);
      if (isInbox(folder) || isInbox(result.dest)) scheduleUnread(acc);
      return { to: result.dest, uidValidity: result.map && result.map.length && /^\d{1,20}$/.test(result.uidValidity || '') ? result.uidValidity : null, map: result.map, box: result.box };
    },

    /**
     * Apaga de vez { folder, uids, uidValidity?, box? } (STORE \Deleted + UID EXPUNGE). 1.7: com a UIDVALIDITY e a caixa
     * da lista que a tela mostrou, outra caixa (antes do SELECT) ou outra UIDVALIDITY (depois dele) = 'stale' sem STORE
     * nem EXPUNGE — a mesma UID pode ser outra mensagem. uidValidity sem box = pedido inválido.
     */
    async deleteForever(p) {
      const acc = need(p.account);
      const folder = V.folder(p.folder);
      const uids = V.uids(p.uids);
      const expectValidity = p.uidValidity === undefined || p.uidValidity === null ? null : V.uidValidity(p.uidValidity);
      const expectBox = p.box === undefined || p.box === null ? null : V.box(p.box);
      if (expectValidity !== null && expectBox === null) throw mailError('invalid', 'Pedido inválido.');
      const deadline = callerDeadline(p);
      await withWork(acc, 'apagar de vez', async (client) => {
        if (expectBox !== null && expectBox !== boxKey(acc.config)) {
          acc.log('apagar de vez: stale (caixa)');
          throw mailError('stale', 'A conta mudou de servidor ou de usuário desde que a lista foi carregada.');
        }
        const lock = await lockFolder(client, folder);
        try {
          if (expectValidity !== null && String((client.mailbox && client.mailbox.uidValidity) || '0') !== expectValidity) {
            acc.log('apagar de vez: stale (uidvalidity)');
            throw mailError('stale', 'A pasta mudou no servidor desde que a lista foi carregada.');
          }
          resetSink(client);
          if (!(await client.messageDelete(uids.join(','), { uid: true }))) throw commandFailure(client, 'O servidor não conseguiu apagar a mensagem.');
        } finally {
          lock.release();
        }
      }, { deadline, box: boxKey(acc.config) });
      purgeCache(acc.id, folder, uids);
      emitChanged(acc, folder);
      if (isInbox(folder)) scheduleUnread(acc);
      return true;
    },

    /**
     * Pasta nova { name, parent|null } → { path }. O nome é o último pedaço; o caminho sai do pai (com o delimitador
     * dele) ou do namespace pessoal (personalPath: 'INBOX.Nome' no cPanel/Courier). Nada vai ao servidor se o nome não
     * serve (delimitador, reservado, fundo demais, repetido). CREATE repetido depois de um prazo estourado: se o
     * servidor diz que já existe e foi este app que pediu há pouco, é a mesma pasta (não "já existe").
     */
    async createFolder(p) {
      const acc = need(p.account);
      const name = V.folderName(p.name);
      const parent = V.parentPath(p.parent);
      const deadline = callerDeadline(p);
      const out = await withWork(acc, 'criar pasta', async (client) => {
        const folders = await getFolders(acc, client, { fresh: true });
        const parentEntry = checkParent(folders, parent);
        const delim = delimiterFor(client, folders, parentEntry);
        const level = parentEntry ? parentEntry.level + 1 : 0;
        checkName(name, delim, level, !parentEntry);
        const target = parentEntry ? parentEntry.path + delim + name : personalPath(client.namespace, folders, name);
        if (target.length > 1000) throw mailError('invalid', 'O caminho da pasta ficou longo demais.');
        const pending = acc.recentCreates.get(target);
        const justAsked = !!pending && Date.now() - pending < RECENT_CREATE_MS;
        if (nameTaken(folders, parentEntry ? parentEntry.path : null, name, target, null)) {
          if (justAsked && folders.some((f) => f.path === target)) {
            acc.recentCreates.delete(target);
            acc.log('criar pasta: o pedido anterior (sem resposta) tinha criado a pasta');
            return { path: target, level };
          }
          throw mailError('invalid', 'Já existe uma pasta com esse nome.');
        }
        acc.recentCreates.set(target, Date.now());
        resetSink(client);
        let r;
        try {
          r = await client.mailboxCreate(target);
        } catch (err) {
          const e = folderRefusal(acc, 'criar pasta', err);
          if (e instanceof MailError) acc.recentCreates.delete(target);
          throw e;
        }
        if (!r || !r.path) throw commandFailure(client, 'Não foi possível criar a pasta.');
        acc.recentCreates.delete(target);
        if (r.created === false && !justAsked) throw mailError('invalid', 'Já existe uma pasta com esse nome.');
        return { path: r.path, level };
      }, { deadline, box: boxKey(acc.config) });
      acc.folderCache = null;
      acc.log(`pasta criada nível=${out.level}`);
      return { path: out.path };
    },

    /**
     * Renomeia e/ou muda de lugar { folder, name, parent? } → { path, from, moved:[{from,to}] }. parent ausente = fica
     * onde está; null = no topo. Entrada, especiais, pastas que só agrupam (\Noselect) e pastas que guardam especiais não
     * mudam; para dentro de si mesma não. A Entrada é selecionada antes (o imapflow fecharia a pasta com CLOSE, que
     * apaga as marcadas). Depois do RENAME a pasta já mudou no servidor: cache, pasta de arquivo e o resultado (moved)
     * seguem na hora; as assinaturas vêm depois, por tentativa (o Dovecot leva junto; o Courier não) e num prazo curto
     * próprio — falhar ou pendurar ali não vira erro (com o comando pendurado, a conexão de trabalho é refeita).
     */
    async renameFolder(p) {
      const acc = need(p.account);
      const folder = V.folder(p.folder);
      const name = V.folderName(p.name);
      const keepParent = p.parent === undefined;
      const parent = keepParent ? null : V.parentPath(p.parent);
      const deadline = callerDeadline(p);
      const out = await withWork(acc, 'renomear pasta', async (client, until) => {
        const folders = await getFolders(acc, client, { fresh: true });
        const entry = folders.find((f) => f.path === folder);
        if (!entry) throw mailError('not-found', 'A pasta não existe mais no servidor.');
        if (isInbox(folder) || entry.special || entry.system) throw mailError('invalid', 'As pastas do sistema não podem ser renomeadas.');
        if (entry.unreachable) throw mailError('invalid', 'O nome desta pasta não volta igual do servidor; renomeie em outro programa de e-mail.');
        if (entry.noselect) throw mailError('invalid', 'Esta pasta só agrupa outras no servidor; mexa nas subpastas dela.');
        if (holdsSpecial(folders, folder)) throw mailError('invalid', 'Esta pasta guarda pastas do sistema e não pode ser renomeada.');
        const delim = entry.delimiter || '';
        if (parent !== null && (parent === folder || (delim && parent.startsWith(folder + delim)))) throw mailError('invalid', 'Uma pasta não pode ir para dentro dela mesma.');
        const tree = subtreeOf(folders, folder);
        const below = tree.reduce((m, f) => Math.max(m, (f.level || 0) - (entry.level || 0)), 0);
        let target;
        let level;
        let siblingsOf;
        if (keepParent) {
          const cut = delim ? folder.lastIndexOf(delim) : -1;
          target = (cut >= 0 ? folder.slice(0, cut + 1) : '') + name;
          level = entry.level || 0;
          siblingsOf = entry.parent;
          checkName(name, delim, level + below, !entry.parent);
        } else {
          const parentEntry = checkParent(folders, parent);
          const d = parentEntry ? parentEntry.delimiter : delim || delimiterFor(client, folders, null);
          level = parentEntry ? parentEntry.level + 1 : 0;
          siblingsOf = parentEntry ? parentEntry.path : null;
          checkName(name, d, level + below, !parentEntry);
          target = parentEntry ? parentEntry.path + d + name : personalPath(client.namespace, folders, name);
        }
        if (target.length > 1000) throw mailError('invalid', 'O caminho da pasta ficou longo demais.');
        if (target === folder) return { path: folder, moved: [], placed: false };
        if (nameTaken(folders, siblingsOf, name, target, folder)) throw mailError('invalid', 'Já existe uma pasta com esse nome.');
        const lock = await lockFolder(client, 'INBOX');
        let r;
        try {
          resetSink(client);
          r = await client.mailboxRename(folder, target);
        } catch (err) {
          throw folderRefusal(acc, 'renomear pasta', err);
        } finally {
          lock.release();
        }
        if (!r) throw commandFailure(client, 'Não foi possível renomear a pasta.');
        const to = typeof r.newPath === 'string' && r.newPath ? r.newPath : target;
        // Só o que mora pelo caminho (a filha com nome cru, ligada pela cadeia de pais, não tem caminho novo conhecido;
        // a lista recarregada a traz)
        const moved = tree.filter((f) => f.path === folder || (delim && f.path.startsWith(folder + delim))).map((f) => ({ from: f.path, to: to + f.path.slice(folder.length), subscribed: f.subscribed }));
        const plain = moved.map(({ from, to: t }) => ({ from, to: t }));
        afterFolderChange(acc, plain);
        const subs = await moveSubscriptions(acc, client, moved, until);
        return { path: to, moved: plain, placed: !keepParent, subs };
      }, { timeout: OP_TIMEOUT_LONG, deadline, box: boxKey(acc.config) });
      if (out.moved.length) acc.log(`pasta renomeada subpastas=${out.moved.length - 1}${out.placed ? ' lugar=escolhido' : ''} assinaturas=${out.subs}`);
      return { path: out.path, from: folder, moved: out.moved.slice(0, 500) };
    },

    /**
     * Apaga a pasta e as subpastas { folder, dryRun, expect, mode }. Plano: Gmail (X-GM-EXT-1 e "Todos os e-mails" na
     * lista) = só o marcador sai ('labels'; as mensagens continuam em Todos os e-mails; mover para a Lixeira tiraria da
     * Entrada as que também estão lá); com Lixeira fora da pasta = as mensagens vão para lá antes ('trash'); senão o
     * DELETE as leva ('forever'). dryRun → { mode, messages, subfolders, box } sem mexer em nada; sem dryRun, expect =
     * quantas mensagens o usuário confirmou (mais que isso = chegaram novas: cancela), mode = o modo que ele viu (outro
     * agora — a Lixeira sumiu ou deixou de ser \Trash — cancela: "para sempre" pede o nome digitado), subfolders = quantas
     * subpastas ele viu (mais agora = cancela) e box = a caixa do plano (1.7, boxKey: a conta trocou de servidor, porta ou
     * usuário desde a confirmação = 'canceled' antes de qualquer comando, nem o LIST — o mesmo caminho na outra caixa é
     * outra pasta). Da mais funda para a raiz (o Dovecot não apaga pasta com filhas); no modo 'trash', cada pasta é
     * esvaziada e conferida antes do DELETE (a que não esvazia fica). Tentar de novo continua de onde parou. Erro no meio
     * leva em detail.moved o que já saiu.
     */
    async deleteFolder(p) {
      const acc = need(p.account);
      const folder = V.folder(p.folder);
      const dryRun = p.dryRun === true;
      const expect = dryRun ? null : V.count(p.expect);
      const confirmed = dryRun ? null : V.deleteMode(p.mode);
      const expectSubfolders = dryRun ? null : V.count(p.subfolders);
      const expectBox = dryRun ? null : V.box(p.box);
      const deadline = callerDeadline(p);
      const gone = [];
      let out;
      try {
        out = await withWork(acc, dryRun ? 'apagar pasta (plano)' : 'apagar pasta', async (client, until) => {
          // A caixa desta conexão: vai no plano e a execução tem de vir com a mesma (nenhum comando antes da conferência)
          const box = boxKey(acc.config);
          if (!dryRun && expectBox !== box) {
            acc.log('apagar pasta: canceled (caixa)');
            throw mailError('canceled', 'A conta mudou desde a confirmação.');
          }
          const folders = await getFolders(acc, client, { fresh: true });
          const entry = folders.find((f) => f.path === folder);
          if (!entry) throw mailError('not-found', 'A pasta não existe mais no servidor.');
          if (isInbox(folder) || entry.special || entry.system) throw mailError('invalid', 'As pastas do sistema não podem ser apagadas.');
          if (entry.unreachable) throw mailError('invalid', 'O nome desta pasta não volta igual do servidor; apague em outro programa de e-mail.');
          if (entry.noselect) throw mailError('invalid', 'Esta pasta só agrupa outras no servidor; mexa nas subpastas dela.');
          const tree = subtreeOf(folders, folder);
          if (tree.some((f) => f.special || f.system)) throw mailError('invalid', 'Esta pasta guarda pastas do sistema e não pode ser apagada.');
          // Subpasta que não abre pelo nome: as mensagens dela não dá para contar nem levar para a Lixeira
          if (tree.some((f) => f.unreachable)) throw mailError('invalid', 'Uma subpasta desta pasta tem um nome que o Palette não consegue abrir; apague em outro programa de e-mail.');
          if (tree.length > DELETE_MAX_FOLDERS) throw mailError('invalid', `Esta pasta tem subpastas demais para apagar pelo Palette (mais de ${DELETE_MAX_FOLDERS}).`);
          // Marcador do Gmail só com "Todos os e-mails" à vista: um servidor que anuncia X-GM-EXT-1 sem ela apagaria as
          // mensagens de verdade
          const gmail = hasCapability(client, 'X-GM-EXT-1') && !!findSpecial(folders, 'all');
          const trash = gmail ? null : findSpecial(folders, 'trash');
          const mode = gmail ? 'labels' : trash && !tree.some((f) => f.path === trash) ? 'trash' : 'forever';
          if (confirmed && mode !== confirmed) {
            acc.log(`apagar pasta: o modo mudou desde a confirmação (${confirmed} → ${mode}); nada apagado`);
            throw mailError('canceled', mode === 'forever' ? 'A Lixeira não está mais disponível: as mensagens seriam apagadas para sempre. Confira e tente de novo.' : 'O servidor mudou desde a confirmação. Confira e tente de novo.');
          }
          // Subpastas novas desde a confirmação (outro aparelho criou): sairiam sem ninguém ter visto
          if (!dryRun && tree.length - 1 > expectSubfolders) {
            acc.log('apagar pasta: canceled (subpastas)');
            throw mailError('canceled', 'Esta pasta ganhou subpastas desde a confirmação. Confira e tente de novo.');
          }
          const counts = new Map();
          for (const f of tree) {
            if (f.noselect) continue;
            if (Date.now() > until - 2000) throw tooSlow();
            const n = await statusCount(client, f.path);
            if (n === null) throw mailError('protocol', 'O servidor não informou quantas mensagens a pasta tem. Tente de novo.');
            counts.set(f.path, n);
          }
          const messages = [...counts.values()].reduce((a, b) => a + b, 0);
          if (dryRun) return { mode, messages, subfolders: tree.length - 1, box };
          if (messages > expect) throw mailError('canceled', 'Chegaram mensagens novas nesta pasta. Confira e tente de novo.');
          let moved = 0;
          for (const f of tree) {
            // Prazo perto do fim: para entre uma pasta e outra (o que já saiu, saiu; tentar de novo continua)
            if (Date.now() > until - 4000) throw mailError('offline', 'O servidor demorou demais; parte da pasta ainda não foi apagada. Tente de novo para continuar.');
            const n = counts.get(f.path) || 0;
            // Lixeira: esvazia e confere toda pasta, mesmo a contada vazia (pode ter chegado mensagem nela)
            if (!f.noselect && mode === 'trash') moved += await emptyInto(acc, client, f.path, trash);
            else if (!f.noselect && mode === 'forever') {
              const now = await statusCount(client, f.path);
              if (now === null) throw mailError('protocol', 'O servidor não informou quantas mensagens a pasta tem. Tente de novo.');
              if (now > n) throw mailError('canceled', 'Chegaram mensagens novas nesta pasta. Confira e tente de novo.');
            }
            await deleteMailbox(acc, client, f.path);
            gone.push(f.path);
            if (f.subscribed) await quietly(client, () => client.mailboxUnsubscribe(f.path));
          }
          return { mode, messages: mode === 'trash' ? moved : messages, subfolders: tree.length - 1, trash: moved ? trash : null };
        }, { timeout: OP_TIMEOUT_SAVE, deadline });
      } catch (err) {
        // O que já saiu do servidor vai junto do erro: o main avisa quem guarda caminhos (folder-changed)
        if (gone.length && err instanceof MailError) err.detail = { ...(err.detail && typeof err.detail === 'object' ? err.detail : {}), moved: gone.slice(0, 500).map((from) => ({ from, to: null })) };
        throw err;
      } finally {
        // Mesmo com erro no meio, o que já saiu do servidor sai do cache e da configuração
        if (gone.length) afterFolderChange(acc, gone.map((from) => ({ from, to: null })));
      }
      if (dryRun) return out;
      if (out.trash) emitChanged(acc, out.trash);
      acc.log(`pasta apagada subpastas=${out.subfolders} mensagens=${out.messages} modo=${out.mode}`);
      return { mode: out.mode, messages: out.messages, subfolders: out.subfolders, moved: gone.slice(0, 500).map((from) => ({ from, to: null })) };
    },

    /** Marca como lidas todas as mensagens da pasta { folder } → { count } (quantas estavam não lidas). */
    async markFolderRead(p) {
      const acc = need(p.account);
      const folder = V.folder(p.folder);
      const deadline = callerDeadline(p);
      const count = await withWork(acc, 'marcar pasta como lida', async (client) => {
        const lock = await lockFolder(client, folder);
        try {
          resetSink(client);
          const found = await client.search({ seen: false }, { uid: true });
          if (!Array.isArray(found)) throw commandFailure(client, 'O servidor não conseguiu procurar as não lidas.');
          const uids = [...new Set(found)].filter((u) => Number.isInteger(u) && u > 0).sort((a, b) => a - b);
          if (!uids.length) return 0;
          // Um intervalo só (1:a maior não lida): a lista das não lidas espalhadas passaria do limite de linha do
          // servidor (64 KiB no Dovecot). Marcar de novo a que já está lida não muda nada; a que chega depois do
          // SEARCH tem UID maior e fica de fora
          resetSink(client);
          if (!(await client.messageFlagsAdd(`1:${uids[uids.length - 1]}`, ['\\Seen'], { uid: true, silent: true }))) throw commandFailure(client, 'O servidor não aceitou a marcação.');
          return uids.length;
        } finally {
          lock.release();
        }
      }, { timeout: OP_TIMEOUT_LONG, deadline, box: boxKey(acc.config) });
      emitChanged(acc, folder);
      if (isInbox(folder)) scheduleUnread(acc);
      return { count };
    },

    /**
     * Esvaziar a Lixeira ou o Spam (1.7). Plano { folder, dryRun: true } → { kind: trash|junk, messages, maxUid,
     * uidValidity, uidplus, canDelete, subfolders, box }; execução { folder, expect, maxUid, uidValidity, box } → { kind,
     * deleted, remaining, newer, done }: uma fatia de até EMPTY_SLICE_MS (a tela repete enquanto sobrar), só nas UIDs ≤
     * maxUid que o plano mostrou (a que chega depois tem UID maior e fica), em blocos `UID STORE a:b +FLAGS.SILENT
     * (\Deleted)` + `UID EXPUNGE a:b` (sem UIDPLUS, o EXPUNGE comum: leva também as outras \Deleted da pasta — só Lixeira
     * e Spam). box = a caixa do plano (boxKey): outra caixa (a conta trocou de servidor, porta ou usuário) = 'canceled'
     * antes de qualquer comando. O que sobrou vem da conferência no fim (NOOP + SEARCH de novo), nunca da conta do que foi
     * pedido. A fatia que falha depois de apagar blocos leva no erro detail.deleted (quantas ela já tirou: as UIDs dos
     * blocos feitos). Log só com contagens.
     */
    async emptyFolder(p) {
      const acc = need(p.account);
      const folder = V.folder(p.folder);
      const dryRun = p.dryRun === true;
      const scope = dryRun ? null : { expect: V.count(p.expect), maxUid: V.uid(p.maxUid), uidValidity: V.uidValidity(p.uidValidity), box: V.box(p.box) };
      const deadline = callerDeadline(p);
      if (dryRun) {
        const plan = await withWork(acc, 'esvaziar (plano)', async (client) => {
          const box = boxKey(acc.config);
          const { kind, folders } = await emptyEntry(acc, client, folder, true);
          const lock = await lockFolder(client, folder);
          try {
            const mb = client.mailbox;
            const messages = Number(mb.exists) || 0;
            const maxUid = messages > 0 ? await lastUidOf(client) : 0;
            if (messages > 0 && !maxUid) throw mailError('protocol', 'O servidor não informou as mensagens desta pasta. Tente de novo.');
            return {
              kind,
              messages,
              maxUid,
              uidValidity: String(mb.uidValidity || '0'),
              uidplus: hasCapability(client, 'UIDPLUS'),
              canDelete: !mb.readOnly && canStoreDeleted(mb),
              subfolders: Math.max(0, subtreeOf(folders, folder).length - 1),
              box,
            };
          } finally {
            lock.release();
          }
        }, { timeout: OP_TIMEOUT_LONG, retry: true, deadline });
        acc.log(`esvaziar: plano tipo=${plan.kind} mensagens=${plan.messages} uidplus=${plan.uidplus ? 'sim' : 'não'}`);
        return plan;
      }
      const t0 = Date.now();
      let blocks = 0;
      let cleared = 0; // UIDs dos blocos que o servidor aceitou nesta fatia (vai no erro: detail.deleted)
      try {
        const out = await withWork(acc, 'esvaziar', async (client, until) => {
          // Outra caixa desde o plano (a conta trocou de servidor, porta ou usuário): nenhum comando, nem o LIST
          if (scope.box !== boxKey(acc.config)) {
            acc.log('esvaziar: canceled (caixa)');
            throw mailError('canceled', 'A conta mudou desde a confirmação.');
          }
          const { kind } = await emptyEntry(acc, client, folder, false);
          const lock = await lockFolder(client, folder);
          try {
            const mb = client.mailbox;
            // Recusas antes de qualquer STORE
            if (mb.readOnly) {
              acc.log('esvaziar: protocol (read-only)');
              throw mailError('protocol', 'O servidor abriu esta pasta só para leitura; não dá para apagar nela.');
            }
            if (!canStoreDeleted(mb)) {
              acc.log('esvaziar: unsupported (permanentflags)');
              throw mailError('unsupported', 'Este servidor não deixa apagar mensagens nesta pasta.');
            }
            if (String(mb.uidValidity || '0') !== scope.uidValidity) {
              acc.log('esvaziar: canceled (uidvalidity)');
              throw mailError('canceled', kind === 'trash' ? 'A Lixeira mudou no servidor desde a confirmação. Confira e tente de novo.' : 'O Spam mudou no servidor desde a confirmação. Confira e tente de novo.');
            }
            const before = await scopeUids(client, scope.maxUid);
            if (before.length > scope.expect) {
              acc.log('esvaziar: canceled (expect)');
              throw mailError('canceled', 'Chegaram mensagens novas nesta pasta. Confira e tente de novo.');
            }
            const sliceEnd = Date.now() + emptySliceMs;
            let chunk = emptyChunkFixed || acc.emptyChunk || EMPTY_CHUNK;
            let throttledAt = -1;
            let k = 0;
            while (k < before.length) {
              // Fim da fatia: o tempo dela, ou o prazo perto demais para mais um bloco e a conferência (o 1º bloco também)
              if (Date.now() > until - EMPTY_MARGIN_MS) {
                if (!blocks) throw tooSlow();
                break;
              }
              if (blocks && Date.now() >= sliceEnd) break;
              // Faixa fechada da lista ordenada: toda UID existente entre a primeira e a última está no bloco
              const block = before.slice(k, k + chunk);
              const first = block[0];
              const last = block[block.length - 1];
              const started = Date.now();
              resetSink(client);
              if (!(await client.messageDelete(first === last ? String(first) : `${first}:${last}`, { uid: true, silent: true }))) {
                if (!client.usable) throw lostError();
                const sink = sinks.get(client);
                const err = sink && sink.lastError;
                const rc = String((err && err.serverResponseCode) || '').toUpperCase();
                // Limite do servidor ([THROTTLED], [LIMIT], "bandwidth" do Gmail): o mesmo bloco pela metade, uma vez
                if (err && (rc === 'THROTTLED' || rc === 'LIMIT' || /bandwidth|throttl|too many/i.test(String(err.responseText || '')))) {
                  if (throttledAt !== k && block.length > 1) {
                    throttledAt = k;
                    chunk = Math.max(1, Math.floor(block.length / 2));
                    acc.log(`esvaziar: limite do servidor (${logCodes(err)}); bloco pela metade`);
                    continue;
                  }
                  acc.log(`esvaziar: protocol (${logCodes(err)})`);
                  throw mailError('protocol', 'O servidor pediu uma pausa. Espere alguns minutos e continue.');
                }
                const e = mapFolderError(err, 'O servidor não apagou as mensagens.') || commandFailure(client, 'O servidor não apagou as mensagens.');
                acc.log(`esvaziar: ${e.code} (${err ? logCodes(err) : 'sem erro'})`);
                throw e;
              }
              blocks++;
              k += block.length;
              cleared += block.length;
              if (!emptyChunkFixed) chunk = nextEmptyChunk(chunk, Date.now() - started);
            }
            if (!emptyChunkFixed) acc.emptyChunk = chunk;
            // Conferência: o que sobrou no escopo é a verdade (também se outro programa tirou alguma)
            await client.noop();
            const after = await scopeUids(client, scope.maxUid);
            const left = new Set(after);
            const remaining = after.length;
            const exists = Number(client.mailbox && client.mailbox.exists) || 0;
            // deleted = as do escopo que não estão mais lá (também as que outro programa tirou)
            return { kind, deleted: before.filter((u) => !left.has(u)).length, remaining, newer: Math.max(0, exists - remaining), done: remaining === 0 };
          } finally {
            lock.release();
          }
        }, { timeout: OP_TIMEOUT_LONG, deadline });
        acc.log(`esvaziar: tipo=${out.kind} apagadas=${out.deleted} restantes=${out.remaining} novas=${out.newer} blocos=${blocks} em ${Date.now() - t0} ms`);
        return out;
      } catch (err) {
        // Parou no meio (queda, segunda pausa pedida, recusa, conferência que falhou): as que esta fatia já tirou vão no
        // erro, para a tela contar "X de Y já saíram" certo (a fatia seguinte só conta as dela)
        if (cleared > 0 && err instanceof MailError) {
          err.detail = { ...(err.detail && typeof err.detail === 'object' ? err.detail : {}), deleted: cleared };
          acc.log(`esvaziar: parou com ${err.code} depois de apagadas=${cleared} blocos=${blocks}`);
        }
        throw err;
      } finally {
        // Mesmo parando no meio: o que saiu sai do cache de anexos e a tela recarrega
        if (blocks) {
          purgeCache(acc.id, folder);
          emitChanged(acc, folder);
        }
      }
    },

    async send(p) {
      const acc = need(p.account);
      const deadline = V.deadline(p.deadline, Date.now() + SEND_DEFAULT_BUDGET);
      const msg = C.validateOutgoing(p.message);
      const messageId = V.messageId(p.message && p.message.messageId);
      if (msg.forward) V.folder(msg.forward.folder);
      if (msg.replyTo) V.folder(msg.replyTo.folder);

      // 0. Reenvio do mesmo editor (mesmo Message-ID): já saiu = não manda de novo; ainda saindo = não sabe ainda
      if (messageId) {
        pruneSentIds(acc);
        if (acc.sentIds.has(messageId)) {
          acc.log('envio repetido ignorado');
          return { messageId, duplicate: true, savedToSent: null, sentSaved: acc.config.sentSaved };
        }
        if (acc.sendingIds.has(messageId)) throw mailError('canceled', 'Esta mensagem ainda está sendo enviada. Confira em Enviados antes de enviar de novo.');
      }
      if (!acc.secret) throw mailError('auth', 'Digite a senha de novo.');
      const config = acc.config;
      const secret = acc.secret;
      // A conta como está agora: se ela trocar de servidor ou de usuário durante o SMTP, a marca de respondida e a cópia
      // em Enviados não vão para a caixa nova
      const sentGen = acc.sentGen;
      // O SMTP só começa se ainda couber antes do prazo do main: depois que a tela mostrou o erro, nada pode sair
      const notSent = () => {
        acc.log('envio não iniciado: prazo esgotado');
        return mailError('offline', 'A mensagem não foi enviada: o servidor demorou demais. Tente de novo.');
      };

      if (messageId) acc.sendingIds.add(messageId);
      let built;
      let info;
      let attachmentCount = 0;
      const startedAt = Date.now();
      try {
        // 1. Anexos escolhidos pelo usuário (caminhos validados pelo main) + os do original, no encaminhar
        const attachments = [];
        // as imagens da assinatura contam no limite (o servidor recusa pelo tamanho da mensagem inteira)
        let total = msg.signature ? msg.signature.images.reduce((sum, img) => sum + img.data.length, 0) : 0;
        const tooLarge = () => mailError('too-large', 'Os anexos passam de 25 MB. Remova algum anexo ou envie por um link.');
        for (const f of msg.files) {
          let st;
          try {
            st = await fsp.stat(f.path);
          } catch {
            throw mailError('not-found', `O anexo "${f.filename}" não foi encontrado.`);
          }
          if (!st.isFile()) throw mailError('invalid', `"${f.filename}" não é um arquivo.`);
          total += st.size;
          if (total > C.MAX_ATTACHMENTS_BYTES) throw tooLarge();
          let content;
          try {
            content = await fsp.readFile(f.path);
          } catch {
            throw mailError('not-found', `Não foi possível ler o anexo "${f.filename}".`);
          }
          attachments.push({ filename: f.filename, contentType: f.contentType, content });
        }
        if (msg.forward) {
          if (Date.now() + SMTP_TIMEOUT > deadline) throw notSent();
          const got = await withWork(acc, 'encaminhar', (client) => fetchAttachments(acc, client, msg.forward.folder, msg.forward.uid, { tooLarge }), {
            timeout: OP_TIMEOUT_LONG,
            retry: true,
            deadline: deadline - SMTP_TIMEOUT,
            box: boxKey(config),
          }).catch((err) => {
            // Na caixa nova a mesma pasta + UID é outra mensagem: os anexos dela nunca vão (1.7.1)
            if (err instanceof MailError && err.code === 'stale') throw mailError('stale', 'A conta mudou de servidor ou de usuário antes de copiar os anexos do original. A mensagem não foi enviada.');
            throw err;
          });
          const original = await attachmentsFrom(acc, msg.forward.folder, msg.forward.uid, got);
          for (const a of original) {
            if (a.inline) continue; // imagens do corpo do original não vão como anexo
            total += a.content.length;
            if (total > C.MAX_ATTACHMENTS_BYTES) throw tooLarge();
            attachments.push({ filename: a.filename, contentType: a.contentType, content: a.content });
          }
        }
        attachmentCount = attachments.length;

        // 2. MIME (o mesmo Message-ID, data e fronteiras na versão do SMTP e na de Enviados, que leva o Bcc)
        built = await C.buildMime(msg, { name: config.displayName, address: config.email }, attachments, { messageId: messageId || undefined });

        // 3. SMTP
        if (Date.now() + SMTP_TIMEOUT > deadline) throw notSent();
        const transport = nodemailer.createTransport(smtpOptions(config, secret));
        transport.on('error', () => {});
        try {
          const sending = als.run({ acc, transport }, () => transport.sendMail({ envelope: built.envelope, raw: built.raw }));
          // O SMTP aceitou (mesmo que depois do prazo daqui): este Message-ID já saiu e o reenvio dele é recusado
          if (messageId) sending.then(() => acc.sentIds.set(messageId, Date.now()), () => {});
          info = await withTimeout(sending, SMTP_TIMEOUT, () => transport.close());
        } catch (err) {
          acc.log(`envio falhou (${isTimeout(err) ? 'tempo esgotado' : logCodes(err)})`);
          // Prazo estourado no meio do SMTP: o servidor pode ter aceitado o DATA — resultado incerto
          if (isTimeout(err)) throw mailError('canceled', 'Não deu para confirmar o envio: o servidor de envio parou de responder. Confira em Enviados antes de enviar de novo.');
          const e = await classify(config, 'smtp', err);
          // Recusa do servidor de envio: a dica (limite de envios, passageira, definitiva) vai para o agendador (1.6.0)
          const hint = e.code === 'protocol' && e.detail == null ? smtpRetryHint(err) : null;
          if (hint) e.detail = { smtp: hint };
          throw e;
        } finally {
          transport.close();
        }
      } finally {
        if (messageId) acc.sendingIds.delete(messageId);
      }
      const rejected = (Array.isArray(info && info.rejected) ? info.rejected : []).map((r) => (typeof r === 'string' ? r : r && r.address)).filter((r) => typeof r === 'string');
      const sigLog = { placed: '; assinatura=colocada', missing: '; assinatura=editada', skipped: '; assinatura=ignorada' }[built.signature] || '';
      acc.log(`envio ok em ${Date.now() - startedAt} ms; destinatários ${built.envelope.to.length}; recusados ${rejected.length}; anexos ${attachmentCount}${sigLog}`);

      // 4. \Answered no original: entra na fila da conexão de trabalho agora, antes de a resposta chegar à tela — assim
      // fica na frente de qualquer operação que a tela pedir depois (responder e já arquivar o original não perde a
      // marca). Não espera; falha só vai para o log.
      if (msg.replyTo && acc.sentGen === sentGen) markAnswered(acc, msg.replyTo, boxKey(config));

      // 5. Responde já: a cópia em Enviados roda depois, em segundo plano e numa conexão própria (falha da cópia vira o
      // evento 'sent-copy'; a tela não espera o APPEND de 30 MB para dizer que a mensagem saiu)
      // Conta trocada durante o SMTP: vale o modo do servidor que enviou (o Gmail já gravou a cópia sozinho)
      const sameAccount = !!acc.config && acc.sentGen === sentGen;
      const sentSaved = sameAccount ? acc.config.sentSaved : config.sentSaved;
      const out = { messageId: built.messageId, savedToSent: sentSaved === true ? true : null, sentSaved, signature: built.signature };
      if (rejected.length) out.rejected = rejected.slice(0, 100);
      if (sameAccount || sentSaved !== true) {
        setImmediate(() => {
          afterSend(acc, built, sentGen).catch((err) => acc.log(`depois do envio: falha interna (${logCodes(err)})`));
        });
      }
      return out;
    },

    async debugDrop(p) {
      if (!smoke) throw mailError('invalid', 'Método desconhecido.');
      const acc = need(p.account);
      for (const client of [acc.watcher && acc.watcher.client, acc.work && acc.work.client]) {
        if (client && client.socket && typeof client.socket.destroy === 'function') client.socket.destroy();
      }
      acc.log('smoke: queda de rede simulada');
      return true;
    },

    // Smoke: trava o laço de eventos (o main confere o vigia de travamento: ping sem resposta → mata e recria)
    async debugBlock(p) {
      if (!smoke) throw mailError('invalid', 'Método desconhecido.');
      const ms = Math.min(Math.max(0, Number(p.ms) || 0), 120000);
      engineLog(`smoke: laço travado por ${ms} ms`);
      const until = Date.now() + ms;
      while (Date.now() < until) {
        // espera ocupada de propósito
      }
      return true;
    },

    // Teste do motor: exceção não tratada dentro do socket do vigia da conta (como um bug de leitura do protocolo com
    // um servidor hostil) — o worker tem de conter e derrubar só as conexões dessa conta
    async debugThrow(p) {
      if (!smoke) throw mailError('invalid', 'Método desconhecido.');
      const acc = need(p.account);
      const w = acc.watcher;
      const client = w && !w.connecting && !w.ended ? w.client : null;
      if (!client || !client.socket || !client.usable) throw mailError('offline', 'O vigia não está conectado.');
      client.socket.once('data', () => {
        throw Object.assign(new Error('erro interno de teste'), { code: 'PALETTE_TEST_THROW' });
      });
      client.noop().catch(() => {});
      acc.log('teste: exceção não tratada no socket do vigia');
      return true;
    },
  };

  // ---------- partes dos métodos ----------

  /** 'especial' ou 'comum': o log da lista e da busca diz só isso da pasta, nunca o nome. */
  function folderKind(acc, client, folder) {
    if (isInbox(folder) || (client.mailbox && client.mailbox.specialUse)) return 'especial';
    const c = acc.folderCache;
    return c && c.list.some((f) => f.path === folder && f.special) ? 'especial' : 'comum';
  }

  /** Roda fn com os avisos de comando recusado do imapflow calados nesta conexão (ver imapLogger). */
  async function quietly(client, fn) {
    const sink = sinks.get(client);
    if (sink) sink.quiet++;
    try {
      return await fn();
    } finally {
      if (sink) sink.quiet--;
    }
  }

  /**
   * FETCH que sobrevive a mensagem que o servidor se recusa a entregar (Gmail "Some messages could not be FETCHed",
   * Dovecot [SERVERBUG] com o arquivo danificado…): o NO de uma derruba o comando de todas. As linhas que chegaram antes
   * do NO ficam, e o jeito como chegaram diz o que falta pedir:
   * - chegou alguma depois da 1ª que faltou (o Gmail entrega as boas e responde NO no fim): as que faltam são as
   *   recusadas, sem mais comandos;
   * - chegaram em ordem e pararam (servidor que desiste na 1ª recusada): a 1ª que faltou é a suspeita e vai sozinha;
   *   o resto, das mais novas para as mais antigas;
   * - não chegou nada: metades, a mais nova primeiro. Se nem o índice (FETCH só de UID) da faixa vem, nem a mais nova
   *   e a mais antiga sozinhas, numa faixa de 3 ou mais, o comando é que falhou (não as mensagens): sobe o erro do
   *   primeiro. Com 1 ou 2 não dá para separar uma coisa da outra: contam como recusadas (a próxima página segue).
   * No máximo TOLERANT_MAX_COMMANDS comandos e só até 3 s antes de `until`: o que não deu tempo de pedir volta em
   * untried (as mais antigas; a lista para acima delas e a próxima página recomeça nelas). O que falta depois de um OK
   * não é recusa (sumiu da pasta) e não conta. Recusa do comando inteiro ([NONEXISTENT], limite, servidor pedindo
   * calma: commandRefusal) e falha passageira (conexão caiu, prazo) sobem como vieram; a de um BYE do servidor sai
   * marcada (paletteBye: withWork decide). items: números de sequência (ou UIDs, com uid) → { rows (só as com ENVELOPE),
   * refused, untried (crescentes), uidBySeq (o índice, se foi pedido) }. O log leva só códigos e o tipo da pasta (kind).
   */
  async function fetchTolerant(acc, client, items, query, { uid = false, until = Infinity, label, kind }) {
    const all = [...new Set(items)].filter((n) => Number.isInteger(n) && n > 0).sort((a, b) => a - b);
    const got = new Map();
    const uidBySeq = new Map();
    const refused = new Set();
    const untried = new Set();
    const keyOf = (r) => (uid ? r.uid : r.seq);
    let commands = 0;
    const failure = (err) => {
      // Não é recusa de uma mensagem: sobe sem isolar (pedir de novo em pedaços só pioraria)
      if (transientFailure(client, err) || (err && (err.code === 'ETHROTTLE' || err.code === 'NoMailboxSelected'))) {
        if (!client.usable && client.byeReason) {
          err.paletteBye = true;
          acc.log(`${label}: o servidor encerrou a conexão (BYE) no meio da busca (pasta ${kind})`);
        }
        return err;
      }
      if (commandRefusal(err)) return err;
      return null;
    };
    const run = async (xs) => {
      commands++;
      const wanted = new Set(xs);
      try {
        for await (const r of client.fetch(seqSet(xs), query, uid ? { uid: true } : {})) {
          const k = r && keyOf(r);
          if (wanted.has(k) && r.envelope && !got.has(k)) got.set(k, r);
        }
        return null;
      } catch (err) {
        const fatal = failure(err);
        if (fatal) throw fatal;
        return err;
      }
    };
    /** Só o índice (UID) da faixa: a pasta responde, mesmo sem entregar as mensagens? */
    const indexProbe = async (xs) => {
      commands++;
      try {
        for await (const r of client.fetch(seqSet(xs), { uid: true }, uid ? { uid: true } : {})) {
          if (r && Number.isInteger(r.seq) && Number.isInteger(r.uid)) uidBySeq.set(r.seq, r.uid);
        }
        return null;
      } catch (err) {
        const fatal = failure(err);
        if (fatal) throw fatal;
        return err;
      }
    };
    const result = () => ({ rows: [...got.values()], refused: [...refused].sort((a, b) => a - b), untried: [...untried].sort((a, b) => a - b), uidBySeq });
    if (!all.length) return result();
    return quietly(client, async () => {
      const first = await run(all);
      if (!first) return result();
      let codes = logCodes(first);
      const missing = (xs) => xs.filter((x) => !got.has(x) && !refused.has(x));
      if (!missing(all).length) {
        acc.log(`${label}: o servidor recusou a busca, mas entregou todas (${codes}; pasta ${kind})`);
        return result();
      }
      acc.log(`${label}: o servidor recusou a busca (${codes}; pasta ${kind}); isolando as recusadas`);
      const halve = async (xs) => {
        const mid = xs.length >> 1;
        await go(xs.slice(mid));
        await go(xs.slice(0, mid));
      };
      // xs = o que o comando que falhou pediu
      const analyze = async (xs) => {
        const rest = missing(xs);
        if (!rest.length) return;
        if (rest.length === 1) {
          refused.add(rest[0]);
          return;
        }
        const delivered = xs.filter((x) => got.has(x));
        if (delivered.some((x) => x > rest[0])) {
          for (const x of rest) refused.add(x);
          return;
        }
        if (delivered.length) {
          await go([rest[0]]);
          await halve(rest.slice(1));
          return;
        }
        await halve(rest);
      };
      const go = async (xs) => {
        if (!xs.length) return;
        if (commands >= TOLERANT_MAX_COMMANDS || Date.now() >= until - TOLERANT_DEADLINE_MARGIN) {
          for (const x of xs) untried.add(x);
          return;
        }
        const err = await run(xs);
        if (!err) return;
        codes = logCodes(err);
        await analyze(xs);
      };
      if (got.size) await analyze(all);
      else {
        // Nada veio: todas recusadas, ou o comando é que falhou
        if (await indexProbe(all)) {
          await go([all[all.length - 1]]);
          if (all.length > 1) await go([all[0]]);
          if (!got.size && all.length > 2) {
            acc.log(`${label}: nada veio, nem o índice; o servidor recusou o comando (${logCodes(first)}; pasta ${kind})`);
            throw first;
          }
        }
        await halve(missing(all));
      }
      if (refused.size || untried.size) {
        const notTried = untried.size ? `; ${untried.size} sem tentar (limite de comandos ou prazo)` : '';
        acc.log(`${label}: ${refused.size} mensagem(ns) recusada(s) pelo servidor e pulada(s) (${codes}; pasta ${kind}; ${commands} comandos)${notTried}`);
      }
      return result();
    });
  }

  /**
   * Resumos das UIDs (busca), do mais novo para o mais antigo; a recusada pelo servidor é pulada e contada (refused). O
   * isolamento que não terminou (limite de comandos ou prazo) faz como a lista: com algo resolvido acima das não
   * tentadas, o resultado para acima delas e resumeBelow é o cursor que recomeça nelas; sem nada acima, contam como
   * puladas (senão a busca não anda). keep(linha do FETCH) = conferência do resultado (criteria.resultCheck, anexo): a
   * que não passa sai e conta em dropped.
   */
  async function summaries(acc, client, uids, { until = Infinity, kind = 'comum', keep = null } = {}) {
    const wanted = new Set(uids);
    const got = await fetchTolerant(acc, client, uids, SUMMARY_QUERY, { uid: true, until, label: 'busca', kind });
    let rows = got.rows;
    let refused = got.refused;
    let resumeBelow = null;
    if (got.untried.length) {
      const hi = got.untried[got.untried.length - 1];
      if (uids.some((u) => u > hi)) {
        resumeBelow = hi + 1;
        rows = rows.filter((r) => r.uid > hi);
        refused = refused.filter((u) => u > hi);
        acc.log(`busca: ${got.untried.length} mensagem(ns) sem tentar ficam para a próxima página`);
      } else {
        refused = refused.concat(got.untried);
        acc.log(`busca: ${got.untried.length} mensagem(ns) sem tentar contam como puladas (nada acima delas)`);
      }
    }
    const done = new Set();
    let dropped = 0;
    const messages = rows
      .filter((r) => r && wanted.has(r.uid) && r.envelope && !done.has(r.uid) && done.add(r.uid))
      .filter((r) => !keep || keep(r) || (dropped++, false))
      .sort((a, b) => b.uid - a.uid)
      .map(P.summaryFromFetch);
    return { messages, refused, skipped: refused.length, resumeBelow, dropped };
  }

  /**
   * Pasta par da conversa: Enviados (a Entrada quando a pasta é Enviados); null para Todas, Spam, Lixeira e Rascunhos,
   * ou se a conta não tem Enviados.
   */
  async function relatedFolder(acc, client, folder) {
    let folders = await getFolders(acc, client);
    const kindOf = (list) => {
      const hit = list.find((f) => f.path === folder);
      return isInbox(folder) ? 'inbox' : (hit && hit.special) || null;
    };
    if (['all', 'junk', 'trash', 'drafts'].includes(kindOf(folders))) return null;
    if (kindOf(folders) === 'sent') return 'INBOX';
    let sent = findSpecial(folders, 'sent');
    if (!sent) {
      folders = await getFolders(acc, client, { fresh: true });
      sent = findSpecial(folders, 'sent');
    }
    return sent && sent !== folder ? sent : null;
  }

  /**
   * SEARCH da conversa na pasta selecionada: as UIDs, ou null se o servidor recusou (NO/BAD, ou critério que ele não
   * tem). Conexão caída e prazo sobem. O log leva só o tipo da busca e os códigos.
   */
  async function threadSearch(acc, client, query, what) {
    resetSink(client);
    let found;
    try {
      found = await quietly(client, () => client.search(query, { uid: true }));
    } catch (err) {
      if (transientFailure(client, err)) throw err;
      acc.log(`conversa: busca por ${what} recusada (${logCodes(err)})`);
      return null;
    }
    if (Array.isArray(found)) return found;
    if (!client.usable) throw lostError();
    const sink = sinks.get(client);
    acc.log(`conversa: busca por ${what} recusada (${sink && sink.lastError ? logCodes(sink.lastError) : 'sem código'})`);
    return null;
  }

  /**
   * Trecho (snippet) das mensagens: um FETCH por parte de texto distinta (BODY.PEEK[parte]<0.2048>, 8 KB no HTML: não
   * marca lida),
   * só com SNIPPET_MIN_LEFT de folga no prazo. Recusa ou falha deixa sem trecho (a conversa vem do mesmo jeito).
   */
  async function threadSnippets(acc, client, messages, rows, until) {
    const byPart = new Map();
    for (const m of messages) {
      const row = rows.get(m.uid);
      const src = row && P.snippetSource(row.bodyStructure);
      if (!src) continue;
      // Um FETCH por parte e tipo (o HTML pede mais bytes: o <head> vem antes do texto)
      const key = `${src.part}\n${src.html ? 'h' : 't'}`;
      if (!byPart.has(key)) byPart.set(key, []);
      byPart.get(key).push({ m, src });
    }
    let failed = 0;
    for (const list of byPart.values()) {
      if (Date.now() > until - SNIPPET_MIN_LEFT || !client.usable) break;
      const part = list[0].src.part;
      const maxLength = list[0].src.html ? SNIPPET_BYTES_HTML : SNIPPET_BYTES;
      const wanted = new Map(list.map((x) => [x.m.uid, x]));
      try {
        await quietly(client, async () => {
          for await (const r of client.fetch(list.map((x) => x.m.uid).join(','), { uid: true, bodyParts: [{ key: part, maxLength }] }, { uid: true })) {
            const x = r && wanted.get(r.uid);
            const buf = x && r.bodyParts && r.bodyParts.get(part);
            if (!buf) continue;
            try {
              x.m.snippet = P.snippetFromPart(buf, x.src);
            } catch {
              x.m.snippet = '';
            }
          }
        });
      } catch (err) {
        failed++;
        if (transientFailure(client, err)) break;
      }
    }
    if (failed) acc.log(`conversa: trecho recusado pelo servidor em ${failed} parte(s)`);
  }

  /** A pasta selecionada guarda palavras-chave (etiquetas)? PERMANENTFLAGS com \* = sim; sem PERMANENTFLAGS = null. */
  function canTagOf(client) {
    const pf = client && client.mailbox && client.mailbox.permanentFlags;
    if (!pf || typeof pf.has !== 'function') return null;
    return pf.has('\\*');
  }

  /**
   * Pasta que não aceita palavras-chave novas (canTag false: o Dovecot cheio de palavras perde o \*): as do Palette que
   * ela ainda guarda (listadas na PERMANENTFLAGS). A tela deixa pôr só essas e tirar sempre. null fora desse caso.
   */
  function tagKeywordsOf(client) {
    if (canTagOf(client) !== false) return null;
    const out = [];
    for (const f of client.mailbox.permanentFlags) {
      const k = String(f).toLowerCase();
      if (criteria.KEYWORD_RE.test(k) && !out.includes(k)) out.push(k);
      if (out.length >= 50) break;
    }
    return out;
  }

  /** Esta palavra-chave fica guardada? Sem PERMANENTFLAGS (null) tenta e confere depois; com ele: \* ou a própria palavra. */
  function canStoreKeyword(client, keyword) {
    const pf = client && client.mailbox && client.mailbox.permanentFlags;
    if (!pf || typeof pf.has !== 'function') return true;
    if (pf.has('\\*')) return true;
    for (const f of pf) if (String(f).toLowerCase() === keyword) return true;
    return false;
  }

  /** STORE de etiqueta recusado: a conexão caiu = offline; NO/BAD do servidor = 'unsupported' (não guarda a palavra). */
  function tagFailure(acc, client) {
    if (!client.usable) return lostError();
    const sink = sinks.get(client);
    const err = sink && sink.lastError;
    if (err) {
      const e = mapError(err);
      if (e.code === 'not-found') return e;
    }
    acc.log(`etiquetas: o servidor recusou o STORE (${err ? logCodes(err) : 'sem código'})`);
    return mailError('unsupported', 'Este servidor não guarda etiquetas nesta pasta.');
  }

  /** Tipo especial da pasta ('inbox', 'sent', 'trash'…) pelo que a última listagem disse; null = comum ou não se sabe. */
  function specialOf(acc, folder) {
    if (isInbox(folder)) return 'inbox';
    const c = acc.folderCache;
    const hit = c && c.list.find((f) => f.path === folder);
    return (hit && hit.special) || null;
  }

  /**
   * Recusa do SEARCH (NO/BAD; a conexão segue boa): pasta que sumiu = not-found; conjunto de caracteres recusado
   * ([BADCHARSET]: o texto com acento vai em UTF-8) = unsupported do texto; recusa com outro código de resposta = protocol
   * (não é culpa da etiqueta nem do anexo); sem código, critério que o servidor pode não ter (etiqueta, anexo) =
   * unsupported; o resto = protocol. O log leva só códigos e os tipos de critério.
   */
  function searchRefused(acc, client, kinds) {
    if (!client.usable) return lostError();
    const sink = sinks.get(client);
    const err = sink && sink.lastError;
    acc.log(`busca: o servidor recusou a busca (${err ? logCodes(err) : 'sem código'}; critérios ${kinds.join('+') || 'nenhum'})`);
    if (err) {
      const e = mapError(err);
      if (e.code === 'not-found') return e;
      const code = String(err.serverResponseCode || '').toUpperCase();
      if (code === 'BADCHARSET' || /\bBADCHARSET\b/i.test(String(err.responseText || ''))) return mailError('unsupported', 'Este servidor não busca texto com acento ou símbolos.');
      if (code) return mailError('protocol', 'O servidor não aceitou a busca.');
    }
    if (kinds.includes('keyword')) return mailError('unsupported', 'Este servidor não busca por etiqueta.');
    if (kinds.includes('attachments')) return mailError('unsupported', 'Este servidor não busca por anexo.');
    return mailError('protocol', 'O servidor não aceitou a busca.');
  }

  /**
   * Página da busca na pasta selecionada: texto, filtros e contato num SEARCH só (criteria.buildSearch), do mais novo
   * para o mais antigo, com o mesmo cursor da lista ("uidValidity.uid", exclusivo). A página seguinte refaz o SEARCH só
   * abaixo do cursor (o que sumiu no meio tempo não volta). Mensagem recusada pelo servidor é pulada e contada (skipped),
   * como na lista. Cada resultado é conferido no motor (criteria.resultCheck): o contato pelo endereço exato (o SEARCH é
   * "contém") e as marcas pelo que veio no FETCH. total = quantas acharam, só na 1ª página e só quando o SEARCH basta
   * (sem contato nem "Com anexo" sem Gmail, que só se sabe examinando, e sem nenhuma recusada pela conferência);
   * unseen só na 1ª página. UIDVALIDITY nova = página vazia e 'changed' (a tela recomeça).
   */
  async function searchPage(acc, client, folder, { q, body, filters, cursor, limit, until }) {
    const uidValidity = String((client.mailbox && client.mailbox.uidValidity) || '0');
    const canTag = canTagOf(client);
    const tagKeywords = tagKeywordsOf(client);
    const page = (extra) => ({ folder, total: null, unseen: null, messages: [], nextCursor: null, skipped: 0, uidValidity, canTag, tagKeywords, ...extra });
    if (cursor) {
      if (cursor.uidValidity !== uidValidity) {
        emitChanged(acc, folder);
        return page({ unseen: await countUnseen(client) });
      }
      if (cursor.uid <= 1) return page();
    }
    const gmail = hasCapability(client, 'X-GM-EXT-1');
    const built = criteria.buildSearch({ query: q, body, filters, below: cursor ? cursor.uid : null, gmail, within: hasCapability(client, 'WITHIN') });
    let found;
    resetSink(client);
    try {
      found = await client.search(built.query, { uid: true });
    } catch (err) {
      // Critério que o imapflow sabe que o servidor não tem (ex.: X-GM-RAW fora do Gmail): nada foi mandado
      if (err && err.code === 'MissingServerExtension') throw searchRefused(acc, client, built.kinds);
      throw err;
    }
    if (!Array.isArray(found)) throw searchRefused(acc, client, built.kinds);
    const all = [...new Set(found.filter((u) => Number.isInteger(u) && u > 0 && (!cursor || u < cursor.uid)))].sort((a, b) => b - a);
    const kind = folderKind(acc, client, folder);
    const unseen = cursor ? null : await countUnseen(client);
    const check = criteria.resultCheck(filters);
    if (built.attachmentsCheck || (filters && filters.contact)) {
      // O SEARCH só aproxima: os candidatos em blocos, ficando os que passam na conferência
      const keep = built.attachmentsCheck ? (r) => (!check || check(r)) && !!r.bodyStructure && P.hasAttachments(r.bodyStructure) : check;
      const got = await checkedPage(acc, client, all, limit, until, kind, keep);
      if (got.dropped) acc.log(`busca: ${got.dropped} candidata(s) fora na conferência (critérios ${built.kinds.join('+') || 'nenhum'})`);
      return page({ unseen, messages: got.messages, skipped: got.skipped, nextCursor: got.next ? `${uidValidity}.${got.next}` : null });
    }
    const pick = all.slice(0, limit);
    const got = pick.length ? await summaries(acc, client, pick, { until, kind, keep: check }) : { messages: [], skipped: 0, resumeBelow: null, dropped: 0 };
    if (got.dropped) acc.log(`busca: ${got.dropped} resultado(s) sem a marca pedida (o servidor ignorou o critério ou a marca mudou)`);
    let nextCursor = null;
    if (got.resumeBelow) nextCursor = `${uidValidity}.${got.resumeBelow}`;
    else if (all.length > pick.length) nextCursor = `${uidValidity}.${pick[pick.length - 1]}`;
    return page({ total: cursor || got.dropped ? null : all.length, unseen, messages: got.messages, skipped: got.skipped, nextCursor });
  }

  /**
   * Busca que o SEARCH só aproxima ("Com anexo" sem o X-GM-RAW do Gmail; contato): os candidatos em blocos de `limit`,
   * ficando só os que passam em keep (a BODYSTRUCTURE diz ter anexo; o endereço exato), até juntar `limit`,
   * ATTACH_CHUNKS blocos ou ATTACH_DEADLINE_MARGIN antes do prazo. next = cursor exclusivo da próxima página (a última
   * UID examinada, ou a última mostrada se a página encheu no meio de um bloco); null = acabou. dropped = quantas a
   * conferência tirou (só para o log).
   */
  async function checkedPage(acc, client, all, limit, until, kind, keep) {
    const messages = [];
    let skipped = 0;
    let dropped = 0;
    let i = 0;
    for (let chunk = 0; chunk < ATTACH_CHUNKS && i < all.length; chunk++) {
      if (chunk > 0 && Date.now() >= until - ATTACH_DEADLINE_MARGIN) break;
      const block = all.slice(i, i + limit);
      const got = await summaries(acc, client, block, { until, kind, keep });
      dropped += got.dropped || 0;
      for (const m of got.messages) {
        if (messages.length >= limit) {
          // A página encheu no meio do bloco: a próxima recomeça logo abaixo da última mostrada
          const cut = messages[messages.length - 1].uid;
          skipped += got.refused.filter((u) => u > cut).length;
          return { messages, skipped, next: cut, dropped };
        }
        messages.push(m);
      }
      skipped += got.refused.length;
      if (got.resumeBelow) return { messages, skipped, next: got.resumeBelow, dropped };
      i += block.length;
      if (messages.length >= limit) break;
    }
    return { messages, skipped, next: i < all.length ? all[i - 1] : null, dropped };
  }

  /** Quantas mensagens da pasta selecionada têm UID menor que `uid` (= número de sequência do limite da página). */
  async function countBelow(client, uid) {
    if (uid <= 1) return 0;
    try {
      const row = await client.fetchOne(String(uid), { uid: true }, { uid: true });
      if (row && Number.isInteger(row.seq) && row.uid === uid) return row.seq - 1;
    } catch (err) {
      // O servidor recusou até a UID dessa mensagem (danificada): a contagem vem do SEARCH
      if (transientFailure(client, err)) throw err;
    }
    const r = await client.search({ uid: `1:${uid - 1}` }, { uid: true, returnOptions: ['COUNT'] });
    if (Array.isArray(r)) return r.length;
    if (r && typeof r === 'object') return Number(r.count) || 0;
    throw mailError('protocol', 'O servidor recusou a busca.');
  }

  /**
   * UID da mensagem de número de sequência `seq`: do que já foi lido (known: seq → UID), senão um FETCH só de UID e, se
   * o servidor recusar até isso, um SEARCH pelo número (só índice, não lê a mensagem). null = não deu para saber.
   */
  async function uidAtSeq(client, seq, known) {
    if (known && Number.isInteger(known.get(seq))) return known.get(seq);
    try {
      const row = await client.fetchOne(String(seq), { uid: true });
      if (row && row.seq === seq && Number.isInteger(row.uid)) return row.uid;
    } catch (err) {
      if (transientFailure(client, err)) throw err;
    }
    try {
      const found = await client.search({ seq: String(seq) }, { uid: true });
      if (Array.isArray(found) && found.length === 1 && Number.isInteger(found[0]) && found[0] > 0) return found[0];
    } catch (err) {
      if (transientFailure(client, err)) throw err;
    }
    return null;
  }

  /**
   * Cursor da próxima página: começa logo abaixo da mensagem de número `floorSeq` (a mais antiga coberta por esta).
   * Pela UID dela; se o servidor não diz nem isso, pela UID da de baixo + 1 (countBelow dá o mesmo número); por último,
   * a mais antiga devolvida (a recusada pode ser pedida de novo). Só vale abaixo do cursor atual (a pasta pode ter mudado
   * no meio). null = não deu para saber.
   */
  async function nextCursorAt(client, uidValidity, floorSeq, known, cursor, messages) {
    const below = (u) => Number.isInteger(u) && u > 0 && (!cursor || u < cursor.uid);
    const floor = await uidAtSeq(client, floorSeq, known);
    if (below(floor)) return `${uidValidity}.${floor}`;
    const under = await uidAtSeq(client, floorSeq - 1, known);
    if (Number.isInteger(under) && below(under + 1)) return `${uidValidity}.${under + 1}`;
    if (messages.length) return `${uidValidity}.${messages[messages.length - 1].uid}`;
    return null;
  }

  /**
   * Página da lista: do mais novo para o mais antigo, por número de sequência (nunca FETCH 1:*). Mensagem que o servidor
   * se recusa a entregar não derruba a página: é pulada e contada (skipped). O cursor da próxima página sai da UID da
   * mensagem de número `lower` — mesmo pulada, e mesmo com a página inteira pulada —, então a paginação nunca para nela.
   * Isolamento que não terminou (limite de comandos ou prazo): a página fica só com o que está acima das não tentadas, e
   * a próxima recomeça nelas. cursorLost = havia mais antigas, mas o servidor não disse onde continuar. uidValidity vai
   * junto: a recarga da tela só emenda as páginas já carregadas na mesma validade.
   */
  async function listPage(acc, client, folder, cursor, limit, until = Infinity) {
    const mb = client.mailbox;
    const uidValidity = String(mb.uidValidity || '0');
    const total = Number(mb.exists) || 0;
    let upper = total;
    if (cursor) {
      if (cursor.uidValidity !== uidValidity) {
        // A pasta foi recriada no servidor: a tela recarrega do começo
        emitChanged(acc, folder);
        return { folder, total, unseen: await countUnseen(client), messages: [], nextCursor: null, skipped: 0, uidValidity, canTag: canTagOf(client), tagKeywords: tagKeywordsOf(client) };
      }
      upper = Math.min(total, await quietly(client, () => countBelow(client, cursor.uid)));
    }
    let messages = [];
    let nextCursor = null;
    let skipped = 0;
    let cursorLost = false;
    if (upper > 0) {
      const lower = Math.max(1, upper - limit + 1);
      const seqs = [];
      for (let n = lower; n <= upper; n++) seqs.push(n);
      const got = await fetchTolerant(acc, client, seqs, SUMMARY_QUERY, { until, label: 'lista', kind: folderKind(acc, client, folder) });
      let floorSeq = lower;
      let rows = got.rows;
      let refused = got.refused;
      if (got.untried.length) {
        const hi = got.untried[got.untried.length - 1];
        if (hi < upper) {
          floorSeq = hi + 1;
          rows = rows.filter((r) => r.seq > hi);
          refused = refused.filter((n) => n > hi);
          acc.log(`lista: ${got.untried.length} mensagem(ns) sem tentar ficam para a próxima página`);
        } else {
          // Nada resolvido acima delas: contam como puladas, senão a lista não anda
          refused = refused.concat(got.untried);
          acc.log(`lista: ${got.untried.length} mensagem(ns) sem tentar contam como puladas (nada acima delas)`);
        }
      }
      skipped = refused.length;
      const done = new Set();
      messages = rows
        .filter((r) => r && Number.isInteger(r.uid) && r.envelope && (!cursor || r.uid < cursor.uid) && !done.has(r.uid) && done.add(r.uid))
        .sort((a, b) => b.uid - a.uid)
        .map(P.summaryFromFetch);
      if (floorSeq > 1) {
        const known = new Map(got.uidBySeq);
        for (const r of got.rows) if (r && Number.isInteger(r.seq) && Number.isInteger(r.uid)) known.set(r.seq, r.uid);
        nextCursor = await quietly(client, () => nextCursorAt(client, uidValidity, floorSeq, known, cursor, messages));
        if (!nextCursor) {
          cursorLost = true;
          acc.log('lista: sem a UID do fim da página; a paginação para aqui');
        }
      }
    }
    const page = { folder, total, unseen: await countUnseen(client), messages, nextCursor, skipped, uidValidity, canTag: canTagOf(client), tagKeywords: tagKeywordsOf(client) };
    if (cursorLost) page.cursorLost = true;
    return page;
  }

  /** Mensagem > 30 MB: References do cabeçalho e as partes de texto (até 2 MB cada). */
  async function readTruncated(client, uid, meta) {
    const parts = P.structureTextParts(meta.bodyStructure);
    let references = '';
    const h = await client.fetchOne(String(uid), { uid: true, headers: ['references'] }, { uid: true });
    if (h && h.headers) references = P.headerValue(h.headers, 'references');
    const readPart = async (part) => {
      if (!part) return null;
      const dl = await client.download(String(uid), part, { uid: true, maxBytes: TRUNCATED_TEXT_MAX });
      if (!dl || !dl.content) return null;
      return decodeTruncated(await readStream(dl.content, TRUNCATED_TEXT_MAX));
    };
    const text = await readPart(parts.plain);
    const html = await readPart(parts.html);
    return { references, text, html };
  }

  function smtpOptions(config, secret) {
    const s = config.smtp;
    return {
      host: s.host,
      port: s.port,
      secure: s.security === 'tls',
      requireTLS: s.security === 'starttls',
      ignoreTLS: false,
      opportunisticTLS: false,
      auth: { user: s.user || config.imap.user || config.email, pass: secret.smtpPassword || secret.password },
      tls: tlsOptions(config.pins.smtp),
      name: EHLO_NAME, // não manda o nome do computador no EHLO
      forceAuth: true,
      logger: false,
      debug: false,
      disableFileAccess: true,
      disableUrlAccess: true,
      connectionTimeout: 20000,
      greetingTimeout: 20000,
      socketTimeout: 120000,
      dnsTimeout: 15000,
    };
  }

  /** Message-IDs enviados há mais de 24 h saem; no máximo 1000 (os mais antigos saem primeiro). */
  function pruneSentIds(acc) {
    const limit = Date.now() - SENT_IDS_TTL;
    for (const [id, at] of acc.sentIds) {
      if (at < limit || acc.sentIds.size > SENT_IDS_MAX) acc.sentIds.delete(id);
      else break;
    }
  }

  /**
   * \Answered no original de uma resposta, na fila da conexão de trabalho (chamado sem esperar, logo depois do SMTP).
   * box = a caixa do envio: a conta que trocou de caixa antes da vez da marca não a recebe (1.7.1).
   */
  function markAnswered(acc, replyTo, box) {
    withWork(acc, 'respondida', async (client) => {
      const lock = await lockFolder(client, replyTo.folder);
      try {
        resetSink(client);
        if ((await client.messageFlagsAdd(String(replyTo.uid), ['\\Answered'], { uid: true })) === false) throw commandFailure(client, 'O servidor não aceitou a marcação.');
      } finally {
        lock.release();
      }
    }, { box }).then(
      () => emitChanged(acc, replyTo.folder),
      (err) => acc.log(`marcar como respondida falhou (${err instanceof MailError ? err.code : logCodes(err)})`),
    );
  }

  /**
   * Depois de o SMTP aceitar (já respondido à tela): cópia em Enviados, uma de cada vez por conta. Nunca lança. Se a
   * cópia não foi gravada (e o servidor não grava sozinho), avisa com 'sent-copy' { ok: false, code } — 'not-found' =
   * sem pasta Enviados no servidor. A cópia é da conta como ela estava quando o envio começou (gen = sentGen lido antes
   * do SMTP): se a conta trocar de servidor ou de usuário durante o SMTP ou antes da vez dela (uma cópia anterior ainda
   * gravando), ela não vai para a caixa nova.
   */
  function afterSend(acc, built, gen) {
    const job = () => copyToSent(acc, built, gen);
    const p = acc.sentChain.then(job, job);
    acc.sentChain = p.catch(() => {});
    return p;
  }

  async function copyToSent(acc, built, gen) {
    const alive = () => accounts.get(acc.id) === acc && !acc.forgotten && !!acc.config && !shuttingDown;
    if (!alive()) return;
    let code = null;
    try {
      const saved = await saveSent(acc, built, gen);
      if (!saved.savedToSent && saved.sentSaved !== true && !(acc.config && acc.config.sentSaved === true)) {
        code = acc.halted ? (acc.haltError && acc.haltError.code) || (acc.halted === 'auth' ? 'auth' : 'tls-untrusted') : 'not-found';
      }
    } catch (err) {
      acc.log(`Enviados: não gravou (${err instanceof MailError ? err.code : logCodes(err)})`);
      code = err instanceof MailError ? err.code : 'unknown';
    }
    if (code && alive()) event(acc.id, 'sent-copy', { ok: false, code });
  }

  /** Passo da cópia em Enviados na conexão própria dela, com prazo (estourado = fecha a conexão). */
  async function sentStep(acc, client, label, fn, timeout) {
    if (!client || !client.usable) throw lostError();
    let timedOut = false;
    try {
      return await withTimeout(fn(client), timeout, () => {
        timedOut = true;
        acc.log(`${label}: tempo esgotado`);
        closeClient(client);
      });
    } catch (err) {
      if (timedOut || isTimeout(err)) throw tooSlow();
      if (err instanceof MailError) throw err;
      if (isConnectionLoss(client, err)) {
        acc.log(`${label}: conexão caiu (${logCodes(err)})`);
        throw lostError();
      }
      const e = mapError(err, ctxOf(acc.config, 'imap'));
      acc.log(`${label}: ${e.code} (${logCodes(err)})`);
      throw e;
    }
  }

  /**
   * Conexão IMAP só da cópia em Enviados: abre, faz os passos (lane.run) e sai (lane.close). Mesmo contexto assíncrono
   * das outras conexões da conta (exceção não tratada nela derruba só ela). Recusa por limite de conexões → erro com
   * connectionLimit (quem chamou usa a fila da tela); senha/certificado recusados param a conta, como na de trabalho.
   */
  async function ownSentLane(acc, gen) {
    if (acc.forgotten || shuttingDown || acc.sentGen !== gen) throw mailError('offline');
    if (acc.halted) throw haltedError(acc);
    if (!acc.secret) throw mailError('auth', 'Digite a senha de novo.');
    const client = newClient(acc.config, acc.secret, acc, 'enviados');
    acc.sentClient = client;
    const startedAt = Date.now();
    try {
      await withTimeout(
        als.run({ acc, client, purpose: 'enviados' }, () => client.connect()),
        WORK_CONNECT_TIMEOUT,
        () => closeClient(client),
      );
    } catch (err) {
      closeClient(client);
      if (acc.sentClient === client) acc.sentClient = null;
      if (isTimeout(err)) {
        acc.log(`Enviados: conexão sem resposta em ${Date.now() - startedAt} ms`);
        throw tooSlow();
      }
      if (isConnectionLimit(err) || yieldedClients.has(client)) {
        acc.log(`Enviados: conexão própria recusada por limite de conexões (${yieldedClients.has(client) ? 'cedida à tela' : logCodes(err)})`);
        throw Object.assign(mailError('offline'), { connectionLimit: true });
      }
      const e = await classify(acc.config, 'imap', err);
      acc.log(`Enviados: conexão falhou (${logCodes(err)})`);
      if ((e.code === 'auth' || e.code.startsWith('tls-')) && acc.started && !acc.halted) halt(acc, e);
      if (e.code === 'connect') throw mailError('offline', e.message);
      throw e;
    }
    if (acc.sentGen !== gen || acc.forgotten || shuttingDown) {
      closeClient(client);
      if (acc.sentClient === client) acc.sentClient = null;
      throw mailError('offline');
    }
    acc.log(`Enviados: conexão própria aberta em ${Date.now() - startedAt} ms`);
    return {
      run: (label, fn, timeout) => sentStep(acc, client, label, fn, timeout),
      async close() {
        if (acc.sentClient === client) acc.sentClient = null;
        await logoutClient(client);
      },
    };
  }

  /**
   * A mesma interface pela fila da conexão de trabalho, como trabalho de fundo (servidor sem conexão a mais). Se a conta
   * trocou de servidor ou de usuário enquanto esperava (sentGen), o passo não roda: a cópia não vai para a outra caixa.
   */
  function sharedSentLane(acc, gen) {
    return {
      run: (label, fn, timeout) =>
        withWork(
          acc,
          label,
          (client) => {
            if (acc.sentGen !== gen) throw mailError('offline');
            return fn(client);
          },
          { timeout, background: true },
        ),
      async close() {},
    };
  }

  /**
   * Caminho da cópia: conexão própria; se o servidor recusar a conexão a mais por limite, a fila da tela por 30 min.
   * Outra falha passageira dela (rede, recusa temporária do login — 'offline') leva só esta cópia pela fila da tela:
   * a conexão de trabalho pode estar aberta e a cópia não se perde. Senha e certificado recusados param a conta.
   */
  async function openSentLane(acc, gen) {
    if (acc.sentGen !== gen) throw mailError('offline');
    if (Date.now() < acc.sharedSentUntil) return sharedSentLane(acc, gen);
    try {
      return await ownSentLane(acc, gen);
    } catch (err) {
      if (err && err.connectionLimit) {
        acc.sharedSentUntil = Date.now() + SHARED_SENT_FOR;
        acc.log('Enviados: a cópia vai pela conexão de trabalho (servidor não aceita mais uma conexão)');
        return sharedSentLane(acc, gen);
      }
      if (err && err.code === 'offline' && !acc.halted && !acc.forgotten && !shuttingDown && acc.sentGen === gen) {
        acc.log('Enviados: conexão própria falhou; esta cópia vai pela conexão de trabalho');
        return sharedSentLane(acc, gen);
      }
      throw err;
    }
  }

  /** A mensagem (pelo Message-ID) está na pasta? NOOP antes se a pasta já estava aberta (traz o que chegou). */
  async function inFolder(client, folder, messageId) {
    const mb = client.mailbox;
    const wasOpen = !!(mb && mb.path === folder);
    const lock = await lockFolder(client, folder);
    try {
      if (wasOpen) await client.noop();
      const r = await client.search({ header: { 'message-id': messageId } }, { uid: true });
      if (!Array.isArray(r)) throw mailError('protocol', 'O servidor recusou a busca.');
      return r.length > 0;
    } finally {
      lock.release();
    }
  }

  /**
   * Cópia em Enviados conforme config.sentSaved (contrato §2 send). → { savedToSent, sentSaved }. gen = sentGen do envio:
   * a conta trocou de servidor ou de usuário depois dele → 'offline' (a cópia não vai para a outra caixa).
   */
  async function saveSent(acc, built, gen) {
    if (acc.sentGen !== gen) {
      acc.log('Enviados: a conta mudou de servidor ou de usuário depois do envio; esta cópia não vai para a caixa nova');
      throw mailError('offline');
    }
    const mode = acc.config.sentSaved;
    if (mode === true) {
      const known = acc.folderCache && findSpecial(acc.folderCache.list, 'sent');
      if (known) setTimeout(() => emitChanged(acc, known), 2000);
      return { savedToSent: true, sentSaved: true };
    }
    if (acc.halted) return { savedToSent: false, sentSaved: mode };
    let lane = await openSentLane(acc, gen);
    // A conexão caiu (ou cedeu a vaga à tela): abre o caminho de novo (conexão própria ou a fila da tela)
    const reopen = async () => {
      await lane.close();
      lane = await openSentLane(acc, gen);
    };
    const canRetry = (err) => !!(err && err.lost) && !acc.forgotten && !shuttingDown && acc.sentGen === gen;
    // Passo que pode repetir sem efeito (leitura): refaz uma vez noutra conexão se a conexão caiu
    const read = async (label, fn, timeout) => {
      try {
        return await lane.run(label, fn, timeout);
      } catch (err) {
        if (!canRetry(err)) throw err;
        await reopen();
        return lane.run(label, fn, timeout);
      }
    };
    try {
      const sent = await read(
        'enviados',
        async (client) => {
          let folders = await getFolders(acc, client);
          let hit = findSpecial(folders, 'sent');
          if (!hit) {
            folders = await getFolders(acc, client, { fresh: true });
            hit = findSpecial(folders, 'sent');
          }
          return hit;
        },
        OP_TIMEOUT,
      );
      if (!sent) {
        acc.log('Enviados: pasta não encontrada no servidor');
        return { savedToSent: false, sentSaved: mode };
      }
      let decided = mode;
      if (mode === null) {
        // 1º envio: o servidor (Gmail, por exemplo) já grava sozinho?
        let searchFailed = false;
        for (const wait of SENT_CHECK_DELAYS) {
          await sleep(wait);
          // Conta trocada durante a espera: 'offline' (não é "sem pasta Enviados")
          if (acc.forgotten || acc.sentGen !== gen) throw mailError('offline');
          let found = false;
          try {
            found = await read('enviados', (client) => inFolder(client, sent, built.messageId), OP_TIMEOUT);
          } catch {
            searchFailed = true;
            break;
          }
          if (found) {
            acc.config.sentSaved = true;
            acc.log('Enviados: o servidor grava a cópia sozinho');
            event(acc.id, 'config', { sentSaved: true });
            emitChanged(acc, sent);
            return { savedToSent: true, sentSaved: true };
          }
        }
        // Busca recusada: grava a cópia agora e decide no próximo envio
        decided = searchFailed ? null : false;
      }
      // Prazo pelo tamanho (28 s + 1 s a cada 64 KB, até 170 s): o APPEND de 30 MB numa conexão lenta não cabe em 28 s
      const appendTimeout = Math.min(OP_TIMEOUT_SAVE, OP_TIMEOUT + Math.ceil(built.rawWithBcc.length / (64 * 1024)) * 1000);
      const append = async (client) => {
        resetSink(client);
        const r = await client.append(sent, built.rawWithBcc, ['\\Seen'], new Date());
        if (!r) throw commandFailure(client, 'O servidor não aceitou a cópia em Enviados.');
      };
      try {
        await lane.run('enviados', append, appendTimeout);
      } catch (err) {
        if (!canRetry(err)) throw err;
        // A conexão caiu no APPEND. Se caiu depois de o servidor gravar e antes de o OK chegar, gravar de novo duplica:
        // numa conexão nova, procura o Message-ID em Enviados e só grava se não estiver lá (busca recusada: grava — uma
        // cópia a mais é melhor que nenhuma)
        await reopen();
        let there = false;
        try {
          there = await lane.run('enviados', (client) => inFolder(client, sent, built.messageId), OP_TIMEOUT);
        } catch (e) {
          if (!(e instanceof MailError) || e.code === 'offline') throw e;
          acc.log(`Enviados: conferência depois da queda recusada (${e.code})`);
        }
        if (there) acc.log('Enviados: a cópia já estava gravada (a conexão caiu antes da confirmação)');
        else {
          acc.log('Enviados: gravando de novo depois da queda');
          await lane.run('enviados', append, appendTimeout);
        }
      }
      if (mode === null && decided === false) {
        acc.config.sentSaved = false;
        acc.log('Enviados: o Palette grava a cópia (o servidor não grava)');
        event(acc.id, 'config', { sentSaved: false });
      }
      emitChanged(acc, sent);
      return { savedToSent: true, sentSaved: decided };
    } finally {
      await lane.close();
    }
  }

  // ---------- teste do formulário ----------

  const remaining = (deadline) => Math.max(1, deadline - Date.now());

  async function testImap(config, secret, deadline) {
    const s = config.imap;
    let client;
    try {
      client = newClient(config, secret, null, 'teste', { verifyOnly: true, includeMailboxes: true });
      const c = client;
      await withTimeout(
        als.run({ test: () => closeClient(c) }, () => c.connect()),
        remaining(deadline),
        () => closeClient(c),
      );
      const list = Array.isArray(client.mailboxList) ? client.mailboxList.filter((m) => m && !(m.flags && m.flags.has && m.flags.has('\\NonExistent'))) : null;
      return { result: { ok: true }, folders: list ? list.length : undefined, capabilities: capabilityList(client) };
    } catch (err) {
      if (isTimeout(err)) return { result: { ok: false, error: mailError('connect', `O servidor ${s.host}:${s.port} não respondeu a tempo.`).toJSON() } };
      const e = await classify(config, 'imap', err, { probeTimeout: Math.min(10000, Math.max(2000, remaining(deadline))) });
      return { result: { ok: false, error: e.toJSON() } };
    } finally {
      closeClient(client);
    }
  }

  async function testSmtp(config, secret, deadline) {
    const s = config.smtp;
    let transport;
    try {
      transport = nodemailer.createTransport(smtpOptions(config, secret));
      transport.on('error', () => {});
      const t = transport;
      await withTimeout(
        als.run({ test: () => t.close() }, () => t.verify()),
        remaining(deadline),
        () => t.close(),
      );
      return { result: { ok: true } };
    } catch (err) {
      if (isTimeout(err)) return { result: { ok: false, error: mailError('connect', `O servidor de envio ${s.host}:${s.port} não respondeu a tempo.`).toJSON() } };
      const e = await classify(config, 'smtp', err, { probeTimeout: Math.min(10000, Math.max(2000, remaining(deadline))) });
      return { result: { ok: false, error: e.toJSON() } };
    } finally {
      if (transport) transport.close();
    }
  }

  // ---------- encerrar ----------

  async function closeAll(acc, { graceful = false } = {}) {
    acc.watchGen++;
    clearTimeout(acc.retryTimer);
    acc.retryTimer = null;
    clearTimeout(acc.stableTimer);
    acc.stableTimer = null;
    for (const t of acc.changedTimers.values()) clearTimeout(t);
    acc.changedTimers.clear();
    const w = acc.watcher;
    acc.watcher = null;
    if (w) {
      w.ended = true;
      clearTimeout(w.debounce);
    }
    const k = acc.work;
    acc.work = null;
    if (k) clearTimeout(k.idleTimer);
    // Cópia em Enviados em curso: a conexão dela fecha junto e ela não reconecta (sentGen)
    acc.sentGen++;
    const sc = acc.sentClient;
    acc.sentClient = null;
    const clients = [w && w.client, k && k.client, sc].filter(Boolean);
    if (graceful) await Promise.all(clients.map(logoutClient));
    else clients.forEach(closeClient);
  }

  async function shutdownAll() {
    shuttingDown = true;
    const all = [...accounts.values()];
    for (const acc of all) acc.started = false;
    await withTimeout(Promise.allSettled(all.map((acc) => closeAll(acc, { graceful: true }))), 2000).catch(() => {
      for (const acc of all) closeAll(acc);
    });
    cache.clear();
    stopCacheSweep();
  }

  // ---------- RPC ----------

  async function handle(message) {
    if (!message || typeof message !== 'object' || message.type !== 'call') return;
    const id = message.id;
    if (!Number.isSafeInteger(id)) return;
    const method = typeof message.method === 'string' ? message.method : '';
    const params = message.params && typeof message.params === 'object' && !Array.isArray(message.params) ? message.params : {};
    let reply;
    try {
      const fn = Object.prototype.hasOwnProperty.call(methods, method) ? methods[method] : null;
      if (!fn) throw mailError('invalid', 'Método desconhecido.');
      if (shuttingDown && method !== 'shutdown' && method !== 'ping') throw mailError('canceled', 'O e-mail está encerrando.');
      const value = await fn(params);
      reply = { type: 'result', id, ok: true, value: value === undefined ? true : value };
    } catch (err) {
      let e = err instanceof MailError ? err : fileError(err);
      if (!e) {
        e = mapError(err);
        engineLog(`${method || 'chamada'}: erro ${e.code} (${logCodes(err)})`);
      }
      reply = { type: 'result', id, ok: false, error: e.toJSON() };
    }
    post(reply);
  }

  // ---------- erro interno não tratado (uncaughtException do worker) ----------

  /**
   * Tenta conter uma exceção não tratada: se ela nasceu numa conexão de uma conta (contexto assíncrono { acc }), derruba
   * só as conexões dessa conta — o vigia volta pelo recuo normal ('error' com retryIn) — e o motor segue para as outras
   * contas. Teste do formulário: fecha a conexão do teste. → true se conteve; false = não dá para atribuir (o worker
   * sai e o main recria o motor). Muitas no mesmo minuto também saem (estado desconhecido).
   */
  function contain(err) {
    const store = als.getStore();
    if (!store || typeof store !== 'object') return false;
    const now = Date.now();
    if (now - containLog.start > 60000) {
      containLog.start = now;
      containLog.count = 0;
    }
    if (++containLog.count > CONTAIN_MAX_PER_MINUTE) return false;
    // O que nascer daqui (timers da reconexão) não pode herdar o contexto da conexão que falhou
    return als.exit(() => {
      if (typeof store.test === 'function') {
        try {
          store.test();
        } catch {
          // já fechada
        }
        engineLog(`erro interno contido no teste de conexão (${logCodes(err)})`);
        return true;
      }
      const acc = store.acc;
      if (!acc || typeof acc !== 'object' || !acc.logWindow) return false;
      const w = acc.watcher;
      let which = 'conexão antiga';
      if (store.transport) {
        which = 'envio';
        try {
          store.transport.close(); // o sendMail falha e a tela recebe o erro do envio
        } catch {
          // já fechado
        }
      } else if (w && store.client === w.client) {
        which = 'vigia';
        if (!w.ended) watcherEnded(acc, w, err); // 'error' com retryIn e reconexão pelo recuo normal
      } else if (acc.work && store.client === acc.work.client) {
        which = 'trabalho';
        dropWork(acc); // a operação em curso falha com 'offline'; a próxima abre outra conexão
      } else if (store.client) {
        if (store.purpose === 'enviados') which = 'cópia em Enviados'; // a cópia confere e grava de novo noutra conexão
        closeClient(store.client);
      }
      acc.log(`erro interno contido (${logCodes(err)}); ${which} reiniciado`);
      return true;
    });
  }

  return {
    handle(message) {
      return handle(message).catch((err) => engineLog(`falha interna ao responder (${logCodes(err)})`));
    },
    shutdown: shutdownAll,
    contain,
  };
}

module.exports = { createEngine, nextEmptyChunk, boxKey };
