'use strict';
// Assinatura com imagem de rodapé e HTML importado (1.6.0), no main. account.mail.signature continua sendo o texto puro
// (o que vai no text/plain e o que a caixa de edição mostra depois de "-- "); account.mail.sig guarda o resumo da parte
// rica: null | { kind: 'image'|'html', rev, prev, alt, width, height, link, images: [{ n, file, type, w, h, bytes }],
// htmlBytes, source, at }. Os arquivos ficam em userData/mail/signatures/<id>/<rev>/ (meta.json com o texto daquela
// versão, signature.html com as imagens em cid:sig-N, img-N.<ext>), gravados em <rev>.tmp/ com fsync e renomeados: a
// versão anterior fica (o editor que começou com ela ainda envia com ela) e as mais velhas saem. Caminhos de arquivo
// só vêm dos seletores daqui, por token preso à conta (10 min); a limpeza do HTML roda no motor (htmlparser2, fora do
// main); imagens conferidas pelos bytes e sem metadados (sigimage.js). Logs só com contagens.
const crypto = require('node:crypto');
const dns = require('node:dns');
const fs = require('node:fs');
const path = require('node:path');
const { prepareImage, imageInfo, TYPES } = require('../../mail/sigimage');

const TOKEN_TTL = 10 * 60 * 1000;
const MAX_TOKENS = 20;
const IMAGE_MAX = 1024 * 1024; // imagem de rodapé
const HTML_MAX = 512 * 1024; // arquivo HTML
const HTML_IMAGE_MAX = 512 * 1024; // cada imagem do HTML
const HTML_IMAGES_TOTAL = 1.5 * 1024 * 1024;
const MAX_IMAGES = 10;
const FETCH_EACH_MS = 10000;
const FETCH_TOTAL_MS = 30000;
const READ_MS = 10000; // arquivo do OneDrive/iCloud que não baixa: vira "não encontrada"
const WIDTH_MIN = 40;
const WIDTH_MAX = 800;
const REV_RE = /^[a-z0-9]{6,12}-[0-9a-f]{6}$/;
const FILE_RE = /^(?:img-(?:[1-9]|10)|footer)\.(?:png|jpg|gif|webp)$/;
const EXT_OF = { png: 'png', jpeg: 'jpg', gif: 'gif', webp: 'webp' };
const CONTENT_TYPE = Object.fromEntries(Object.entries(TYPES).map(([k, v]) => [k, v.contentType]));
const SIG_FETCH_PARTITION = 'palette-mail-sigfetch';

const fail = (code, message) => ({ ok: false, error: { code, message } });
const oneLine = (s, max) =>
  String(s == null ? '' : s)
    .replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u061c\u202a-\u202e\u2066-\u2069]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** Link da imagem: http(s) sem usuário e senha → href normalizado; '' (sem link); null (inválido). */
function cleanLink(raw) {
  const value = String(raw == null ? '' : raw).trim();
  if (!value) return '';
  if (value.length > 2000 || !/^https?:\/\//i.test(value) || /[\u0000-\u0020\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/.test(value)) return null;
  try {
    const url = new URL(value);
    if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password || !url.hostname) return null;
    return url.href.length <= 2000 ? url.href : null;
  } catch {
    return null;
  }
}

/** Bloco que vai na caixa de edição (e que o motor procura para trocar pela parte rica). */
function blockOf(text, sig) {
  const t = String(text || '');
  if (t) return `-- \n${t}`;
  if (sig && (sig.kind === 'image' || sig.kind === 'html')) return `-- \n[${oneLine(sig.alt, 300) || 'Assinatura'}]`;
  return '';
}

// ---------- charset do arquivo HTML ----------

const META_CHARSET_RE = /<meta[^>]{0,500}?charset\s*=\s*["']?\s*([a-z0-9_:.-]{1,40})/i;

/** Bytes do .html/.htm → texto: BOM, depois <meta charset> nos primeiros 2 KB, depois UTF-8 estrito, senão windows-1252. */
function decodeHtml(buf) {
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return { text: new TextDecoder('utf-8').decode(buf.subarray(3)), charset: 'utf-8' };
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return { text: new TextDecoder('utf-16le').decode(buf.subarray(2)), charset: 'utf-16le' };
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) return { text: new TextDecoder('utf-16be').decode(buf.subarray(2)), charset: 'utf-16be' };
  const head = buf.subarray(0, 2048).toString('latin1');
  const m = META_CHARSET_RE.exec(head);
  if (m) {
    let label = m[1].toLowerCase();
    if (label === 'utf-16' || label === 'utf-16le' || label === 'utf-16be') label = 'utf-8'; // o meta num arquivo sem BOM não é UTF-16
    try {
      const decoder = new TextDecoder(label);
      // UTF-8 declarado mas inválido (o Outlook às vezes declara e grava em 1252): cai para o 1252
      if (decoder.encoding === 'utf-8') {
        try {
          return { text: new TextDecoder('utf-8', { fatal: true }).decode(buf), charset: 'utf-8' };
        } catch {
          return { text: new TextDecoder('windows-1252').decode(buf), charset: 'windows-1252' };
        }
      }
      return { text: decoder.decode(buf), charset: decoder.encoding };
    } catch {
      // rótulo desconhecido: segue a regra sem meta
    }
  }
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(buf), charset: 'utf-8' };
  } catch {
    return { text: new TextDecoder('windows-1252').decode(buf), charset: 'windows-1252' };
  }
}

// ---------- referências a arquivos ao lado do HTML ----------

/**
 * src de uma imagem do HTML (relativo ou file:) → caminho dentro da pasta do HTML, ou null (fora dela, absoluto,
 * malformado). Só texto (sem disco): o realpath confere os atalhos na leitura. pathImpl = path.posix ou path.win32.
 */
function resolveRef(htmlDir, src, pathImpl = path) {
  let ref = String(src || '');
  if (!ref || ref.length > 2000 || ref.includes('\0')) return null;
  const win = pathImpl === path.win32;
  let target;
  if (/^file:/i.test(ref)) {
    let url;
    try {
      url = new URL(ref);
    } catch {
      return null;
    }
    if (url.protocol !== 'file:' || (url.hostname && url.hostname !== 'localhost')) return null;
    let p;
    try {
      p = decodeURIComponent(url.pathname);
    } catch {
      return null;
    }
    if (p.includes('\0')) return null;
    if (win) {
      if (!/^\/[a-z]:\//i.test(p)) return null;
      p = p.slice(1).replace(/\//g, '\\');
    }
    if (!pathImpl.isAbsolute(p)) return null;
    target = pathImpl.normalize(p);
  } else {
    ref = ref.replace(/[?#].*$/s, '');
    try {
      ref = decodeURIComponent(ref);
    } catch {
      return null;
    }
    if (!ref || ref.includes('\0')) return null;
    const parts = ref.replace(/\\/g, '/');
    // absoluto (/x, C:/x, //servidor) nunca: só relativo à pasta do HTML
    if (parts.startsWith('/') || /^[a-z]:/i.test(parts)) return null;
    target = pathImpl.resolve(htmlDir, ...parts.split('/').filter(Boolean));
  }
  const rel = pathImpl.relative(htmlDir, target);
  if (!rel || rel.startsWith('..') || pathImpl.isAbsolute(rel)) return null;
  return target;
}

/** Lê um arquivo comum dentro de root (realpath dos dois; atalho para fora = null). → Buffer | null | 'big'. */
async function readInside(root, target, max) {
  let realRoot;
  let real;
  try {
    realRoot = await fs.promises.realpath(root);
    real = await fs.promises.realpath(target);
  } catch {
    return null;
  }
  const rel = path.relative(realRoot, real);
  const inside = rel && !rel.startsWith('..') && !path.isAbsolute(rel);
  if (!inside || (process.platform === 'win32' && real.toLowerCase().indexOf(realRoot.toLowerCase()) !== 0)) return null;
  let st;
  try {
    st = await fs.promises.stat(real);
  } catch {
    return null;
  }
  if (!st.isFile()) return null;
  if (st.size > max) return 'big';
  return readWithTimeout(real, max);
}

/**
 * Lê até max bytes em no máximo READ_MS → Buffer | 'big' | null. O prazo vale mesmo com o open/read preso (arquivo de
 * rede ou de nuvem que não responde): a tela segue com "não encontrada" (o AbortController só é visto entre pedaços).
 * Aberto sem bloquear e conferido de novo pelo descritor: um FIFO posto no lugar depois do stat não prende a leitura.
 */
async function readWithTimeout(file, max) {
  const controller = new AbortController();
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(null);
    }, READ_MS);
  });
  const read = (async () => {
    let fh;
    try {
      fh = await fs.promises.open(file, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0));
      const st = await fh.stat();
      if (!st.isFile()) return null;
      if (st.size > max) return 'big';
      const buf = await fh.readFile({ signal: controller.signal });
      return buf.length > max ? 'big' : buf;
    } catch {
      return null; // OneDrive/iCloud que não baixou, sem permissão, sumiu
    } finally {
      if (fh) fh.close().catch(() => {});
    }
  })();
  try {
    return await Promise.race([read, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** data:image/…;base64,… → Buffer | null. */
function decodeDataUrl(src) {
  const m = /^data:([a-z0-9.+/-]{1,60})((?:;[a-z0-9=._+-]{1,60}){0,5}),(.*)$/is.exec(String(src));
  if (!m) return null;
  try {
    return /;base64/i.test(m[2]) ? Buffer.from(m[3].replace(/\s+/g, ''), 'base64') : Buffer.from(decodeURIComponent(m[3]), 'latin1');
  } catch {
    return null;
  }
}

// ---------- endereços que o download nunca toca ----------

function v4Private(ip) {
  const p = ip.split('.').map(Number);
  if (p.length !== 4 || p.some((x) => !Number.isInteger(x) || x < 0 || x > 255)) return true;
  const [a, b] = p;
  return (
    a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0 && p[2] === 0) ||
    (a === 198 && (b === 18 || b === 19))
  );
}

/** Endereço IP privado, de loopback, link-local, não especificado ou reservado (ou que não se entende) → true. */
function isPrivateAddress(raw) {
  let ip = String(raw || '').trim().replace(/^\[|\]$/g, '').toLowerCase();
  if (!ip) return true;
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(ip)) return v4Private(ip);
  if (!ip.includes(':')) return true;
  ip = ip.replace(/%.*$/, '');
  // IPv4 embutido no fim (::ffff:a.b.c.d, 64:ff9b::a.b.c.d)
  const tail = /:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(ip);
  let v4 = null;
  if (tail) {
    v4 = tail[1];
    const n = v4.split('.').map(Number);
    ip = `${ip.slice(0, -tail[1].length)}${((n[0] << 8) | n[1]).toString(16)}:${((n[2] << 8) | n[3]).toString(16)}`;
  }
  const halves = ip.split('::');
  if (halves.length > 2) return true;
  const head = halves[0] ? halves[0].split(':') : [];
  const rest = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  if (halves.length === 1 && head.length !== 8) return true;
  const fill = 8 - head.length - rest.length;
  if (fill < 0) return true;
  const words = [...head, ...Array(halves.length === 2 ? fill : 0).fill('0'), ...rest].map((h) => (/^[0-9a-f]{1,4}$/.test(h) ? parseInt(h, 16) : NaN));
  if (words.length !== 8 || words.some((w) => Number.isNaN(w))) return true;
  const embedded = () => `${words[6] >> 8}.${words[6] & 255}.${words[7] >> 8}.${words[7] & 255}`;
  if (words.slice(0, 7).every((w) => w === 0) && words[7] <= 1) return true; // :: e ::1
  if (words.slice(0, 5).every((w) => w === 0) && words[5] === 0xffff) return v4Private(embedded()); // ::ffff:v4
  if (words.slice(0, 6).every((w) => w === 0)) return true; // ::v4 (obsoleto)
  if (words[0] === 0x64 && words[1] === 0xff9b && words.slice(2, 6).every((w) => w === 0)) return v4Private(embedded()); // NAT64
  if (words[0] === 0x2002) return v4Private(`${words[1] >> 8}.${words[1] & 255}.${words[2] >> 8}.${words[2] & 255}`); // 6to4
  if ((words[0] & 0xfe00) === 0xfc00) return true; // ULA
  if ((words[0] & 0xffc0) === 0xfe80 || (words[0] & 0xffc0) === 0xfec0) return true; // link-local, site-local
  if ((words[0] & 0xff00) === 0xff00) return true; // multicast
  if (words[0] === 0x2001 && (words[1] === 0x0db8 || words[1] < 0x200)) return true; // documentação, Teredo/ORCHID…
  return false;
}

// ---------- download das imagens "remotas" (só com clique) ----------

const guardedFetchSessions = new WeakMap(); // sessão → { bad } do download em curso

/**
 * Baixa uma imagem https numa sessão em memória, sem cookie nem credencial, recusando host privado depois do DNS e em
 * cada redirecionamento (e o IP em que de fato conectou). → Buffer | { error: 'private'|'big'|'http'|'net' }.
 */
function chromiumFetcher(electronSession) {
  const ses = electronSession.fromPartition(SIG_FETCH_PARTITION, { cache: false });
  // Um estado por sessão (os ganchos do webRequest são da sessão, registrados uma vez): um segundo buscador na mesma
  // sessão vê o 'private' que os ganchos marcaram. Os downloads são um de cada vez.
  let state = guardedFetchSessions.get(ses);
  if (!state) {
    state = { bad: null, queue: Promise.resolve() };
    guardedFetchSessions.set(ses, state);
    if (typeof ses.setProxy === 'function') ses.setProxy({ mode: 'direct' }).catch(() => {});
    ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
    ses.webRequest.onBeforeRequest((details, callback) => {
      let url;
      try {
        url = new URL(details.url);
      } catch {
        state.bad = state.bad || 'http';
        return callback({ cancel: true });
      }
      if (url.protocol !== 'https:' || url.username || url.password) {
        state.bad = state.bad || 'http';
        return callback({ cancel: true });
      }
      const host = url.hostname.replace(/^\[|\]$/g, '');
      if (/^[\d.]+$/.test(host) || host.includes(':')) {
        if (isPrivateAddress(host)) state.bad = 'private';
        return callback({ cancel: isPrivateAddress(host) });
      }
      if (host === 'localhost' || host.endsWith('.localhost')) {
        state.bad = 'private';
        return callback({ cancel: true });
      }
      const lookup = typeof ses.resolveHost === 'function'
        ? ses.resolveHost(host).then((r) => (r && Array.isArray(r.endpoints) ? r.endpoints.map((e) => e.address) : []))
        : dns.promises.lookup(host, { all: true }).then((list) => list.map((a) => a.address));
      lookup.then(
        (addresses) => {
          const refuse = !addresses.length || addresses.some(isPrivateAddress);
          if (refuse) state.bad = 'private';
          callback({ cancel: refuse });
        },
        () => {
          state.bad = state.bad || 'net';
          callback({ cancel: true });
        },
      );
    });
    // O IP em que conectou (o DNS pode ter mudado entre a conferência e a conexão)
    const checkIp = (details) => {
      if (details.ip && isPrivateAddress(details.ip)) state.bad = 'private';
    };
    ses.webRequest.onBeforeRedirect(checkIp);
    ses.webRequest.onResponseStarted(checkIp);
  }
  // Um download por vez nesta sessão (a marca do que os ganchos acharam é uma só): dois modais baixando juntos zeravam a
  // marca um do outro e a imagem de um IP privado passava
  return (url, opts) => {
    const run = state.queue.then(() => fetchOne(url, opts));
    state.queue = run.catch(() => {});
    return run;
  };
  async function fetchOne(url, { signal, maxBytes }) {
    if (signal && signal.aborted) return { error: 'net' };
    state.bad = null;
    let res;
    try {
      res = await ses.fetch(url, { signal, credentials: 'omit', cache: 'no-store', redirect: 'follow', referrerPolicy: 'no-referrer', bypassCustomProtocolHandlers: true });
    } catch {
      return { error: state.bad || 'net' };
    }
    if (state.bad) return { error: state.bad };
    if (!res.ok || !res.body) return { error: 'net' };
    const declared = Number(res.headers.get('content-length'));
    if (declared > maxBytes) return { error: 'big' };
    const reader = res.body.getReader();
    const chunks = [];
    let size = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > maxBytes) {
          reader.cancel().catch(() => {});
          return { error: 'big' };
        }
        chunks.push(Buffer.from(value));
      }
    } catch {
      return { error: state.bad || 'net' };
    }
    if (state.bad) return { error: state.bad };
    return Buffer.concat(chunks);
  }
}

// ---------- o módulo ----------

/**
 * root(): pasta userData/mail/signatures (criada); manager (find, updateMail, emit); rpc(method, params, ms) para o
 * motor; pickOne({ kind: 'image'|'html' }) → caminho | null (seletor do main); flush() grava o palette.json já;
 * fetchImage(url, { signal, maxBytes }) → Buffer | { error } (padrão: sessão Chromium em memória); log(texto).
 */
function createSignatures({ root, manager, rpc, pickOne, flush = () => {}, fetchImage = null, electronSession = null, log = () => {} }) {
  const pending = new Map(); // token → { account, kind, expires, … }
  const cache = new Map(); // `${id}/${rev}` → objeto do forSend
  const previews = new Map(); // `${id}/${rev}` → html
  let pinnedSource = () => [];
  let fetcher = fetchImage;

  const accountDir = (id) => path.join(root(), id);
  const revDir = (id, rev) => path.join(accountDir(id), rev);
  const sigOf = (id) => {
    const a = manager.find(id);
    const s = a && a.mail && a.mail.sig;
    return s && typeof s === 'object' && (s.kind === 'image' || s.kind === 'html') && REV_RE.test(String(s.rev)) ? s : null;
  };
  const textOf = (id) => {
    const a = manager.find(id);
    return a && a.mail && typeof a.mail.signature === 'string' ? a.mail.signature : '';
  };

  function sweepTokens() {
    const now = Date.now();
    for (const [token, entry] of pending) if (entry.expires < now) pending.delete(token);
  }
  function addToken(id, entry) {
    sweepTokens();
    const mine = [...pending].filter(([, e]) => e.account === id);
    if (mine.length >= MAX_TOKENS) pending.delete(mine[0][0]);
    const token = crypto.randomUUID();
    pending.set(token, { ...entry, account: id, expires: Date.now() + TOKEN_TTL });
    return token;
  }
  function tokenOf(id, token, kind) {
    sweepTokens();
    const entry = typeof token === 'string' ? pending.get(token) : null;
    return entry && entry.account === id && entry.kind === kind ? entry : null;
  }

  // ---------- escolher imagem ----------

  async function pickImage(id) {
    const file = await pickOne({ kind: 'image' });
    if (!file) return { ok: false, canceled: true };
    let st;
    try {
      st = await fs.promises.stat(file);
    } catch {
      return fail('not-found', 'Não foi possível ler este arquivo.');
    }
    if (!st.isFile()) return fail('invalid', 'Escolha um arquivo de imagem.');
    if (st.size > IMAGE_MAX) return fail('too-large', 'A imagem passa de 1 MB.');
    const buf = await readWithTimeout(file, IMAGE_MAX);
    if (buf === 'big') return fail('too-large', 'A imagem passa de 1 MB.');
    if (!buf) return fail('not-found', 'Não foi possível ler este arquivo.');
    const r = prepareImage(buf, { maxBytes: IMAGE_MAX });
    if (!r.ok) return fail(r.code === 'size' ? 'too-large' : 'invalid', r.code === 'size' ? 'A imagem passa de 1 MB.' : r.code === 'dims' ? 'A imagem passa de 4000 × 4000 pixels.' : 'Este arquivo não é PNG, JPEG, GIF nem WebP.');
    const name = oneLine(path.basename(file), 120) || 'imagem';
    const token = addToken(id, { kind: 'image', bytes: r.bytes, info: r.info, name });
    log(`assinatura: imagem escolhida (${r.info.type}, ${Math.round(r.bytes.length / 1024)} KB, metadados removidos=${buf.length - r.bytes.length > 0 ? 'sim' : 'não'})`);
    return { ok: true, token, name, type: r.info.type, width: r.info.width, height: r.info.height, bytes: r.bytes.length, thumb: `data:${r.info.contentType};base64,${r.bytes.toString('base64')}` };
  }

  // ---------- importar HTML ----------

  /** Notas da importação para o modal (texto pt-BR pronto). */
  function importNotes(entry) {
    const notes = [];
    const r = entry.removed || {};
    const parts = [];
    if (r.scripts) parts.push(plural(r.scripts, 'script', 'scripts'));
    if (r.handlers) parts.push(plural(r.handlers, 'ação de clique ou de carga', 'ações de clique ou de carga'));
    if (r.forms) parts.push(plural(r.forms, 'campo de formulário', 'campos de formulário'));
    if (r.other) parts.push(plural(r.other, 'outro elemento', 'outros elementos'));
    if (parts.length) notes.push({ kind: 'removed', text: `Removido do arquivo: ${parts.join(', ')}.` });
    if (r.styles) notes.push({ kind: 'styles', text: 'Estilos em bloco foram removidos: confira a prévia.' });
    if (entry.missing.length) {
      const names = entry.missing.slice(0, 3).map((m) => m.label).join(', ');
      notes.push({ kind: 'missing', text: `${entry.missing.length === 1 ? '1 imagem não encontrada' : `${entry.missing.length} imagens não encontradas`}: ${names}${entry.missing.length > 3 ? '…' : ''}` });
    }
    if (entry.remote.length) {
      const hosts = [...new Set(entry.remote.map((x) => x.host))].slice(0, 3).join(', ');
      notes.push({ kind: 'remote', text: `${entry.remote.length === 1 ? '1 imagem está' : `${entry.remote.length} imagens estão`} na internet (${hosts}${entry.remote.length > 3 ? '…' : ''}). Sem baixar, ${entry.remote.length === 1 ? 'ela fica' : 'elas ficam'} de fora.`, fetch: true });
    }
    if (entry.insecure) notes.push({ kind: 'insecure', text: `${entry.insecure === 1 ? '1 imagem com endereço http:// ficou' : `${entry.insecure} imagens com endereço http:// ficaram`} de fora.` });
    if (entry.fetchNote) notes.push({ kind: 'fetched', text: entry.fetchNote });
    if (entry.links.length) notes.push({ kind: 'links', text: `Links: ${entry.links.slice(0, 5).join(', ')}${entry.links.length > 5 ? '…' : ''}` });
    return notes;
  }

  const importView = (token, entry) => ({
    ok: true,
    token,
    source: entry.source,
    images: entry.images.size,
    bytes: entry.htmlBytes,
    remote: entry.remote.length,
    text: entry.text,
    notes: importNotes(entry),
  });

  async function addImage(entry, n, buf) {
    if (buf === 'big' || !buf) return buf === 'big' ? 'big' : 'missing';
    const r = prepareImage(buf, { maxBytes: HTML_IMAGE_MAX });
    if (!r.ok) return r.code === 'size' ? 'big' : 'type';
    if (entry.total + r.bytes.length > HTML_IMAGES_TOTAL) return 'big';
    entry.total += r.bytes.length;
    entry.images.set(n, { bytes: r.bytes, info: r.info });
    return 'ok';
  }

  async function importHtml(id) {
    const file = await pickOne({ kind: 'html' });
    if (!file) return { ok: false, canceled: true };
    let st;
    try {
      st = await fs.promises.stat(file);
    } catch {
      return fail('not-found', 'Não foi possível ler este arquivo.');
    }
    if (!st.isFile()) return fail('invalid', 'Escolha um arquivo .html ou .htm.');
    if (st.size > HTML_MAX) return fail('too-large', 'O arquivo HTML passa de 512 KB.');
    const buf = await readWithTimeout(file, HTML_MAX);
    if (buf === 'big') return fail('too-large', 'O arquivo HTML passa de 512 KB.');
    if (!buf) return fail('not-found', 'Não foi possível ler este arquivo.');
    const { text: source } = decodeHtml(buf);
    const cleaned = await rpc('signatureClean', { html: source });
    if (!cleaned.ok) return cleaned.error && cleaned.error.code === 'too-large' ? fail('too-large', cleaned.error.message) : { ok: false, error: engineError(cleaned.error) };
    const v = cleaned.value || {};
    if (typeof v.html !== 'string') return fail('unknown', 'Não foi possível limpar este arquivo.');
    const dir = path.dirname(file);
    const entry = {
      kind: 'html',
      html: v.html,
      text: typeof v.text === 'string' ? v.text.slice(0, 2000) : '',
      removed: v.removed && typeof v.removed === 'object' ? v.removed : {},
      links: Array.isArray(v.links) ? v.links.filter((h) => typeof h === 'string' && h.length <= 255).slice(0, 20) : [],
      images: new Map(),
      missing: [],
      remote: [],
      insecure: 0,
      total: 0,
      source: oneLine(path.basename(file), 120) || 'assinatura.htm',
      htmlBytes: buf.length,
      fetchNote: '',
    };
    const refs = Array.isArray(v.refs) ? v.refs.slice(0, MAX_IMAGES) : [];
    for (const ref of refs) {
      if (!ref || !Number.isInteger(ref.n) || ref.n < 1 || ref.n > MAX_IMAGES || typeof ref.src !== 'string') continue;
      if (ref.kind === 'data') {
        const got = await addImage(entry, ref.n, decodeDataUrl(ref.src));
        if (got !== 'ok') entry.missing.push({ n: ref.n, label: got === 'big' ? 'imagem embutida grande demais' : 'imagem embutida inválida' });
      } else if (ref.kind === 'file') {
        const target = resolveRef(dir, ref.src);
        const label = oneLine(ref.src.replace(/^file:\/*/i, ''), 80) || 'imagem';
        let decoded = label;
        try {
          decoded = oneLine(decodeURIComponent(label), 80);
        } catch {}
        const got = target ? await addImage(entry, ref.n, await readInside(dir, target, HTML_IMAGE_MAX)) : 'missing';
        if (got !== 'ok') entry.missing.push({ n: ref.n, label: got === 'big' ? `${decoded} (grande demais)` : decoded });
      } else if (ref.kind === 'https') {
        let host = '';
        try {
          host = new URL(ref.src).hostname;
        } catch {}
        if (host) entry.remote.push({ n: ref.n, src: ref.src, host });
        else entry.missing.push({ n: ref.n, label: 'endereço inválido' });
      } else entry.insecure++;
    }
    if (!entry.images.size && !entry.remote.length && !/\S/.test(entry.text)) return fail('invalid', 'Não sobrou nada da assinatura depois da limpeza.');
    const token = addToken(id, entry);
    const r = entry.removed;
    log(`assinatura: HTML importado (${Math.round(buf.length / 1024)} KB, imagens=${entry.images.size}, faltando=${entry.missing.length}, na internet=${entry.remote.length}, removidos=${(r.scripts || 0) + (r.forms || 0) + (r.handlers || 0) + (r.styles || 0) + (r.other || 0)})`);
    return importView(token, entry);
  }

  async function fetchRemote(id, token) {
    const entry = tokenOf(id, token, 'html');
    if (!entry) return fail('expired', 'A importação expirou. Importe o arquivo de novo.');
    if (!entry.remote.length) return importView(token, entry);
    if (!fetcher) {
      if (!electronSession) return fail('unknown', 'Não foi possível baixar as imagens.');
      fetcher = chromiumFetcher(electronSession);
    }
    entry.expires = Date.now() + TOKEN_TTL;
    const started = Date.now();
    const list = entry.remote.slice();
    let got = 0;
    let refused = 0;
    const left = [];
    for (const item of list) {
      const remaining = FETCH_TOTAL_MS - (Date.now() - started);
      if (remaining <= 0) {
        left.push(item);
        continue;
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), Math.min(FETCH_EACH_MS, remaining));
      let res;
      try {
        res = await fetcher(item.src, { signal: controller.signal, maxBytes: HTML_IMAGE_MAX });
      } catch {
        res = { error: 'net' };
      } finally {
        clearTimeout(timer);
      }
      if (Buffer.isBuffer(res) && (await addImage(entry, item.n, res)) === 'ok') got++;
      else {
        if (res && res.error === 'private') refused++;
        left.push(item);
      }
    }
    entry.remote = [];
    // as que não vieram ficam de fora (o HTML as perde no salvar)
    const total = list.length;
    entry.fetchNote = got === total ? `${plural(got, 'imagem baixada', 'imagens baixadas')}.` : `${got} de ${plural(total, 'imagem baixada', 'imagens baixadas')}; ${left.length === 1 ? '1 ficou' : `${left.length} ficaram`} de fora.`;
    log(`assinatura: imagens baixadas ${got} de ${total} (recusadas por endereço=${refused}) em ${Date.now() - started} ms`);
    return { ...importView(token, entry), got, total };
  }

  // ---------- montar a assinatura (prévia, salvar, enviar) ----------

  /** Arquivos da versão guardada → objeto do motor (send/signaturePreview) ou null. Síncrono (≤ 1,6 MB), com cache. */
  function loadRev(dir, key) {
    if (key && cache.has(key)) return cache.get(key);
    let meta;
    try {
      meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8'));
    } catch {
      return null;
    }
    if (!meta || meta.v !== 1 || (meta.kind !== 'image' && meta.kind !== 'html') || !Array.isArray(meta.images) || meta.images.length > MAX_IMAGES) return null;
    const images = [];
    for (const img of meta.images) {
      if (!img || !Number.isInteger(img.n) || typeof img.file !== 'string' || !FILE_RE.test(img.file)) return null;
      let data;
      try {
        const st = fs.lstatSync(path.join(dir, img.file));
        if (!st.isFile() || st.size > IMAGE_MAX) return null;
        data = fs.readFileSync(path.join(dir, img.file));
      } catch {
        return null;
      }
      const info = imageInfo(data);
      if (!info) return null;
      images.push({ n: img.n, contentType: info.contentType, data });
    }
    let html = null;
    if (meta.kind === 'html') {
      try {
        html = fs.readFileSync(path.join(dir, 'signature.html'), 'utf8');
      } catch {
        return null;
      }
    }
    const text = typeof meta.text === 'string' ? meta.text : '';
    const out = {
      kind: meta.kind,
      rev: meta.rev,
      block: blockOf(text, meta),
      text,
      alt: typeof meta.alt === 'string' ? meta.alt : '',
      width: meta.width || null,
      height: meta.height || null,
      link: meta.link || null,
      html,
      images,
    };
    if (key) {
      cache.set(key, out);
      if (cache.size > 20) cache.delete(cache.keys().next().value);
    }
    return out;
  }

  /**
   * Assinatura para o envio: { signature } (null = só texto) ou { skipped: true } (a versão pedida ou a atual sumiu do
   * disco). rev = a do editor (c.sigRev); sem ela, a atual. Sem assinatura rica na conta = só texto.
   */
  /**
   * A assinatura rica para um envio: rev undefined = a atual; null = o editor começou só com texto (nada de parte
   * rica); string = aquela versão (a do editor aberto ou a de um agendado). Versão que sumiu = { skipped: true }.
   */
  function forSend(id, rev) {
    if (rev === null) return { signature: null };
    const sig = sigOf(id);
    // a conta voltou para "Só texto" enquanto o editor estava aberto: vai o texto, sem aviso (o agendado usa a cópia dele)
    if (!sig) return { signature: null };
    const want = rev === undefined ? sig.rev : rev;
    if (!REV_RE.test(String(want))) return { skipped: true };
    const loaded = loadRev(revDir(id, want), `${id}/${want}`);
    return loaded ? { signature: loaded } : { skipped: true };
  }

  /** Cópia da versão (para o instantâneo do agendado, etapa 7): destDir é criado; true se copiou. */
  function copyRev(id, rev, destDir) {
    if (!REV_RE.test(String(rev))) return false;
    const src = revDir(id, rev);
    try {
      fs.mkdirSync(destDir, { recursive: true, mode: 0o700 });
      for (const name of fs.readdirSync(src)) {
        if (name !== 'meta.json' && name !== 'signature.html' && !FILE_RE.test(name)) continue;
        const st = fs.lstatSync(path.join(src, name));
        if (st.isFile()) fs.copyFileSync(path.join(src, name), path.join(destDir, name));
      }
      return true;
    } catch {
      return false;
    }
  }

  /** Assinatura de um instantâneo copiado por copyRev (o agendado manda com ela). */
  const loadSnapshot = (dir) => loadRev(dir, null);

  /** Rascunho do modal → { sig: objeto do motor, files } | { error }. text = a versão em texto já limpa. */
  async function draft(id, spec, text) {
    const kind = spec.kind;
    const current = sigOf(id);
    const alt = oneLine(spec.alt, 300);
    if (kind === 'image') {
      const link = cleanLink(spec.link);
      if (link === null) return { error: { code: 'invalid', message: 'O link precisa começar com https:// ou http://.' } };
      let bytes;
      let info;
      let source;
      if (spec.imageToken != null) {
        const entry = tokenOf(id, spec.imageToken, 'image');
        if (!entry) return { error: { code: 'expired', message: 'A imagem escolhida expirou. Escolha de novo.' } };
        ({ bytes, info } = entry);
        source = entry.name;
      } else if (current && current.kind === 'image') {
        const loaded = loadRev(revDir(id, current.rev), `${id}/${current.rev}`);
        if (!loaded || !loaded.images[0]) return { error: { code: 'not-found', message: 'A imagem guardada não foi encontrada. Escolha de novo.' } };
        bytes = loaded.images[0].data;
        info = imageInfo(bytes);
        source = current.source || 'imagem';
      } else return { error: { code: 'invalid', message: 'Escolha uma imagem.' } };
      const real = info.width;
      const width = Number.isInteger(spec.width) ? Math.min(WIDTH_MAX, Math.max(WIDTH_MIN, spec.width)) : Math.min(real, 600, WIDTH_MAX);
      const height = Math.max(1, Math.round((width * info.height) / info.width));
      const sig = { kind, block: blockOf(text, { kind, alt }), text, alt, width, height, link: link || null, html: null, images: [{ n: 1, contentType: info.contentType, data: bytes }] };
      return { sig, files: [{ n: 1, file: `footer.${EXT_OF[info.type]}`, type: info.type, w: info.width, h: info.height, bytes }], source, htmlBytes: 0 };
    }
    if (kind === 'html') {
      let html;
      let images; // Map n → { bytes, info }
      let source;
      let htmlBytes;
      if (spec.importToken != null) {
        const entry = tokenOf(id, spec.importToken, 'html');
        if (!entry) return { error: { code: 'expired', message: 'A importação expirou. Importe o arquivo de novo.' } };
        ({ html, images, source, htmlBytes } = entry);
      } else if (current && current.kind === 'html') {
        const loaded = loadRev(revDir(id, current.rev), `${id}/${current.rev}`);
        if (!loaded) return { error: { code: 'not-found', message: 'A assinatura guardada não foi encontrada. Importe o arquivo de novo.' } };
        html = loaded.html;
        images = new Map(loaded.images.map((img) => [img.n, { bytes: img.data, info: imageInfo(img.data) }]));
        source = current.source || 'assinatura.htm';
        htmlBytes = current.htmlBytes || Buffer.byteLength(html);
      } else return { error: { code: 'invalid', message: 'Importe um arquivo HTML.' } };
      // O HTML só com as imagens que existem (as que faltaram ou não foram baixadas saem), limpo de novo no motor
      const keep = [...images.keys()].sort((a, b) => a - b);
      const pruned = await rpc('signatureClean', { html, keep });
      if (!pruned.ok) return { error: engineError(pruned.error) };
      const v = pruned.value || {};
      if (typeof v.html !== 'string' || v.empty) return { error: { code: 'invalid', message: 'Não sobrou nada da assinatura depois da limpeza.' } };
      const used = keep.filter((n) => v.html.includes(`src="cid:sig-${n}"`));
      const list = used.map((n) => ({ n, ...images.get(n) }));
      const sig = { kind, block: blockOf(text, { kind, alt: '' }), text, alt: '', width: null, height: null, link: null, html: v.html, images: list.map((i) => ({ n: i.n, contentType: i.info.contentType, data: i.bytes })) };
      return { sig, files: list.map((i) => ({ n: i.n, file: `img-${i.n}.${EXT_OF[i.info.type]}`, type: i.info.type, w: i.info.width, h: i.info.height, bytes: i.bytes })), source, htmlBytes };
    }
    return { error: { code: 'invalid', message: 'Assinatura inválida.' } };
  }

  /** Prévia: a atual (spec null; cache por rev) ou o rascunho do modal. → { ok, rev, html } | { ok: false, error }. */
  async function preview(id, spec, text) {
    if (!spec) {
      const sig = sigOf(id);
      if (!sig) return { ok: true, rev: null, html: '' };
      const key = `${id}/${sig.rev}`;
      if (previews.has(key)) return { ok: true, rev: sig.rev, html: previews.get(key) };
      const loaded = loadRev(revDir(id, sig.rev), key);
      if (!loaded) return fail('not-found', 'Os arquivos da assinatura não foram encontrados. Abra Nome e assinatura e salve de novo.');
      const r = await rpc('signaturePreview', { signature: loaded });
      if (!r.ok) return { ok: false, error: engineError(r.error) };
      previews.set(key, r.value.html);
      if (previews.size > 10) previews.delete(previews.keys().next().value);
      return { ok: true, rev: sig.rev, html: r.value.html };
    }
    const d = await draft(id, spec, text);
    if (d.error) return { ok: false, error: d.error };
    const r = await rpc('signaturePreview', { signature: d.sig });
    if (!r.ok) return { ok: false, error: engineError(r.error) };
    return { ok: true, rev: null, html: r.value.html };
  }

  function fsyncPath(p) {
    let fd;
    try {
      fd = fs.openSync(p, 'r');
      fs.fsyncSync(fd);
    } catch {
      // pasta no Windows não abre para fsync: segue
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
  }
  function writeFileSynced(file, data) {
    const fd = fs.openSync(file, 'wx', 0o600);
    try {
      fs.writeFileSync(fd, data);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
  }

  const newRev = () => `${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;

  /**
   * Grava a assinatura do modal. spec = { kind: 'text'|'image'|'html', alt, width, link, imageToken?, importToken? };
   * text = a versão em texto (account.mail.signature). → { ok: true, sig } (sig null = só texto) | { ok: false, error }.
   * Não mexe no account.mail: quem chama grava { signature, sig } junto e depois chama committed(id).
   */
  async function save(id, spec, text) {
    if (spec.kind === 'text') return { ok: true, sig: null };
    const d = await draft(id, spec, text);
    if (d.error) return { ok: false, error: d.error };
    // Confere no motor com o mesmo código do envio (a assinatura que não passaria no envio não é gravada)
    const check = await rpc('signaturePreview', { signature: d.sig });
    if (!check.ok) return { ok: false, error: engineError(check.error) };
    // A conta pode ter sido removida durante as conferências no motor: nada dela é gravado (a faxina não mexe em conta
    // que não existe, e a lápide da remoção já passou)
    if (!manager.find(id)) return fail('not-found', 'A conta foi removida.');
    const current = sigOf(id);
    const rev = newRev();
    const base = accountDir(id);
    const tmp = path.join(base, `${rev}.tmp`);
    const final = path.join(base, rev);
    const meta = {
      v: 1,
      kind: d.sig.kind,
      rev,
      text,
      alt: d.sig.alt,
      width: d.sig.width,
      height: d.sig.height,
      link: d.sig.link,
      images: d.files.map((f) => ({ n: f.n, file: f.file, type: f.type, w: f.w, h: f.h, bytes: f.bytes.length })),
      htmlBytes: d.htmlBytes || 0,
      source: d.source,
      at: Date.now(),
    };
    try {
      fs.mkdirSync(base, { recursive: true, mode: 0o700 });
      fs.rmSync(tmp, { recursive: true, force: true });
      fs.mkdirSync(tmp, { mode: 0o700 });
      for (const f of d.files) writeFileSynced(path.join(tmp, f.file), f.bytes);
      if (d.sig.kind === 'html') writeFileSynced(path.join(tmp, 'signature.html'), d.sig.html);
      writeFileSynced(path.join(tmp, 'meta.json'), JSON.stringify(meta));
      fsyncPath(tmp);
      fs.renameSync(tmp, final);
      fsyncPath(base);
    } catch (e) {
      try {
        fs.rmSync(tmp, { recursive: true, force: true });
      } catch {}
      log(`assinatura: não gravada (${e.code || 'erro'})`);
      return fail('unknown', 'Não foi possível gravar a assinatura.');
    }
    const sig = {
      kind: meta.kind,
      rev,
      prev: current ? current.rev : null,
      alt: meta.alt,
      width: meta.width,
      height: meta.height,
      link: meta.link,
      images: meta.images,
      htmlBytes: meta.htmlBytes,
      source: meta.source,
      at: meta.at,
    };
    // os tokens usados nesta gravação não servem mais
    if (spec.imageToken != null) pending.delete(spec.imageToken);
    if (spec.importToken != null) pending.delete(spec.importToken);
    log(`assinatura: gravada tipo=${meta.kind} imagens=${meta.images.length}`);
    return { ok: true, sig };
  }

  /** Depois de o account.mail ter a assinatura nova gravada (e o palette.json em disco): apaga as versões velhas. */
  function committed(id) {
    try {
      flush();
    } catch {}
    const sig = sigOf(id);
    if (!sig) {
      remove(id);
      return;
    }
    prune(id, sig);
  }

  function prune(id, sig) {
    const keep = new Set([sig.rev, sig.prev].filter(Boolean));
    for (const p of pinnedSource()) if (p && p.id === id && REV_RE.test(String(p.rev))) keep.add(p.rev);
    let names;
    try {
      names = fs.readdirSync(accountDir(id));
    } catch {
      return;
    }
    let removed = 0;
    for (const name of names) {
      const isRev = REV_RE.test(name);
      const isTmp = /\.tmp$/.test(name);
      if (!isTmp && (!isRev || keep.has(name))) continue;
      try {
        fs.rmSync(path.join(accountDir(id), name), { recursive: true, force: true });
        removed++;
      } catch {}
    }
    for (const key of [...cache.keys()]) if (key.startsWith(`${id}/`) && !keep.has(key.slice(id.length + 1))) cache.delete(key);
    if (removed) log(`assinatura: ${removed} versões antigas apagadas`);
  }

  /** A conta voltou a "Só texto" ou foi removida: a pasta dela sai (as fixadas por agendados ficam). */
  function remove(id) {
    const pinned = pinnedSource().filter((p) => p && p.id === id);
    for (const key of [...cache.keys()]) if (key.startsWith(`${id}/`)) cache.delete(key);
    for (const key of [...previews.keys()]) if (key.startsWith(`${id}/`)) previews.delete(key);
    const dir = accountDir(id);
    if (!pinned.length) {
      fs.rmSync(dir, { recursive: true, force: true });
      return;
    }
    const keep = new Set(pinned.map((p) => p.rev));
    let names = [];
    try {
      names = fs.readdirSync(dir);
    } catch {}
    for (const name of names) if (!keep.has(name)) fs.rmSync(path.join(dir, name), { recursive: true, force: true });
  }

  /** Remoção da conta (tombstone do service): tudo dela, fixadas ou não (o agendado copia a versão para o job). */
  function removeAccount(id) {
    for (const key of [...cache.keys()]) if (key.startsWith(`${id}/`)) cache.delete(key);
    for (const key of [...previews.keys()]) if (key.startsWith(`${id}/`)) previews.delete(key);
    for (const [token, entry] of pending) if (entry.account === id) pending.delete(token);
    fs.rmSync(accountDir(id), { recursive: true, force: true });
  }

  /** Faxina da partida: em cada conta de e-mail atual, *.tmp e versões que nem são a atual, a anterior ou fixadas. */
  function sweep(validIds) {
    let names;
    try {
      names = fs.readdirSync(root());
    } catch {
      return;
    }
    for (const id of names) {
      if (!validIds.has(id)) continue; // conta que não existe: só pela lista de removidas (o palette.json pode ter caído no .bak)
      const sig = sigOf(id);
      if (sig) prune(id, reconcileText(id, sig));
      else if (!storedSig(id)) remove(id);
      // sig que esta versão não reconhece (gravado por uma mais nova): os arquivos ficam para quando ela voltar
    }
  }

  /** O account.mail.sig guardado, reconhecido ou não (de uma versão mais nova). */
  function storedSig(id) {
    const a = manager.find(id);
    return !!(a && a.mail && a.mail.sig != null);
  }

  /**
   * O texto da conta (account.mail.signature) mudou por fora do "Nome e assinatura" desta versão — a 1.5.x grava só o
   * texto e não conhece o sig: a versão atual ganha uma cópia com o texto atual (os mesmos arquivos), para o bloco do
   * editor, a prévia, o envio e o instantâneo do agendado voltarem a bater (senão a imagem saía de todo envio, calada).
   * → o sig em vigor.
   */
  function reconcileText(id, sig) {
    let meta;
    try {
      meta = JSON.parse(fs.readFileSync(path.join(revDir(id, sig.rev), 'meta.json'), 'utf8'));
    } catch {
      return sig;
    }
    const text = textOf(id);
    if (!meta || meta.v !== 1 || typeof meta.text !== 'string' || meta.text === text) return sig;
    const rev = newRev();
    const tmp = path.join(accountDir(id), `${rev}.tmp`);
    try {
      if (!copyRev(id, sig.rev, tmp)) throw Object.assign(new Error('cópia'), { code: 'COPY' });
      fs.rmSync(path.join(tmp, 'meta.json'), { force: true });
      writeFileSynced(path.join(tmp, 'meta.json'), JSON.stringify({ ...meta, rev, text, at: Date.now() }));
      fsyncPath(tmp);
      fs.renameSync(tmp, revDir(id, rev));
      fsyncPath(accountDir(id));
    } catch (e) {
      try {
        fs.rmSync(tmp, { recursive: true, force: true });
      } catch {}
      log(`assinatura: o texto mudou fora desta versão e não deu para acertar (${(e && e.code) || 'erro'})`);
      return sig;
    }
    const next = { ...sig, rev, prev: sig.rev, at: Date.now() };
    manager.updateMail(id, { sig: next });
    try {
      flush();
    } catch {}
    log('assinatura: o texto mudou fora desta versão (versão nova com o texto atual)');
    return next;
  }

  /** Resumo para a tela (mail:info e evento 'account'). */
  function summary(id) {
    const sig = sigOf(id);
    if (!sig) return null;
    const images = Array.isArray(sig.images) ? sig.images : [];
    return {
      kind: sig.kind,
      rev: sig.rev,
      alt: typeof sig.alt === 'string' ? sig.alt : '',
      width: Number.isInteger(sig.width) ? sig.width : null,
      height: Number.isInteger(sig.height) ? sig.height : null,
      link: typeof sig.link === 'string' ? sig.link : '',
      images: images.length,
      imageWidth: images[0] && Number.isInteger(images[0].w) ? images[0].w : null,
      imageHeight: images[0] && Number.isInteger(images[0].h) ? images[0].h : null,
      bytes: images.reduce((s, i) => s + (Number.isInteger(i.bytes) ? i.bytes : 0), 0),
      htmlBytes: Number.isInteger(sig.htmlBytes) ? sig.htmlBytes : 0,
      source: typeof sig.source === 'string' ? sig.source.slice(0, 120) : '',
    };
  }

  const block = (id) => blockOf(textOf(id), sigOf(id));

  function engineError(error) {
    const code = error && error.code;
    if (code === 'unknown' || code === 'canceled' || code === 'offline') return { code: 'offline', message: 'O e-mail está reiniciando. Tente de novo em alguns segundos.' };
    return { code: code || 'unknown', message: (error && error.message) || 'Não foi possível preparar a assinatura.' };
  }

  return {
    pickImage,
    importHtml,
    fetchRemote,
    preview,
    save,
    committed,
    forSend,
    copyRev,
    loadSnapshot,
    summary,
    block,
    remove,
    removeAccount,
    sweep,
    setPinnedSource: (fn) => {
      pinnedSource = typeof fn === 'function' ? fn : () => [];
    },
    hasToken: (id, token) => !!(tokenOf(id, token, 'image') || tokenOf(id, token, 'html')),
  };
}

module.exports = { createSignatures, chromiumFetcher, decodeHtml, resolveRef, isPrivateAddress, cleanLink, blockOf, readInside, readWithTimeout, decodeDataUrl, SIG_FETCH_PARTITION, REV_RE };
