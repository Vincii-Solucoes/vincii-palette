'use strict';
// Leitura de mensagens: o MIME bruto vira o objeto Message do contrato (§2 open), com cid: trocado por data: dentro
// de limites, texto sem charset decodificado como UTF-8 quando é UTF-8 válido e como windows-1252 quando não é
// (e-mails brasileiros antigos), e os resumos da lista a partir do ENVELOPE/FLAGS/BODYSTRUCTURE do FETCH.
const { Transform } = require('node:stream');
const { MailParser } = require('mailparser');

const INLINE_IMAGE_MAX = 2 * 1024 * 1024; // por imagem
const INLINE_TOTAL_MAX = 10 * 1024 * 1024; // soma das trocas no HTML
// Tipos de imagem que viram data: no HTML (sem SVG: imagem vetorial carrega mais coisa do que precisa).
const INLINE_IMAGE_TYPES = /^image\/(?:png|jpe?g|pjpeg|gif|webp|bmp|avif|x-icon|vnd\.microsoft\.icon|tiff)$/i;

// Charset ausente: decide por parte. UTF-8 válido → UTF-8; senão windows-1252 (superconjunto do latin1).
const AUTO_CHARSET = 'x-palette-auto';
let utf8Strict = null;
let cp1252 = null;
function decodeAuto(buf) {
  if (!utf8Strict) {
    utf8Strict = new TextDecoder('utf-8', { fatal: true });
    cp1252 = new TextDecoder('windows-1252');
  }
  try {
    return utf8Strict.decode(buf);
  } catch {
    return cp1252.decode(buf);
  }
}

function autoDecodeStream() {
  const chunks = [];
  let size = 0;
  return new Transform({
    transform(chunk, enc, cb) {
      chunks.push(chunk);
      size += chunk.length;
      cb();
    },
    flush(cb) {
      cb(null, Buffer.from(decodeAuto(Buffer.concat(chunks, size)), 'utf8'));
    },
  });
}

/**
 * Cabeçalho principal com bytes de 8 bits que não são UTF-8 (remetente "João" em latin1 cru, comum em sistemas
 * brasileiros antigos): o mailparser leria como UTF-8 e mostraria "Jo�o". Converte só esse bloco de windows-1252
 * para UTF-8; cabeçalho ASCII ou já em UTF-8 passa intacto.
 */
function fixRawHeaders(buf) {
  let end = buf.indexOf('\r\n\r\n');
  const lf = buf.indexOf('\n\n');
  if (end < 0 || (lf >= 0 && lf < end)) end = lf;
  if (end < 0) end = buf.length;
  let high = false;
  for (let i = 0; i < end; i++) {
    if (buf[i] > 0x7f) {
      high = true;
      break;
    }
  }
  if (!high) return buf;
  const head = buf.subarray(0, end);
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(head);
    return buf;
  } catch {
    return Buffer.concat([Buffer.from(new TextDecoder('windows-1252').decode(head), 'utf8'), buf.subarray(end)]);
  }
}

class PaletteMailParser extends MailParser {
  getDecoder() {
    const base = super.getDecoder();
    return {
      decodeStream(charset) {
        if (charset === AUTO_CHARSET) return autoDecodeStream();
        return base.decodeStream(charset);
      },
    };
  }
}

/**
 * Equivalente ao simpleParser do mailparser (mesmo fluxo), com o parser acima e sem trocar cid: (a troca é nossa,
 * com limites). Devolve { headers, subject, from, to, cc, bcc, replyTo, date, messageId, inReplyTo, references,
 * text, html, attachments: [{ contentType, filename, contentDisposition, cid, related, size, content }] }.
 */
function parseSource(source) {
  return new Promise((resolve, reject) => {
    const parser = new PaletteMailParser({ defaultTextCharset: AUTO_CHARSET, skipImageLinks: true, checksumAlgo: false, maxHtmlLengthToParse: 10 * 1024 * 1024 });
    const mail = { attachments: [] };
    let settled = false;
    const settle = (err, value) => {
      if (settled) return;
      settled = true;
      if (err) reject(err);
      else resolve(value);
    };
    parser.on('error', (err) => settle(err));
    parser.on('headers', (headers) => {
      mail.headers = headers;
    });
    let reading = false;
    const reader = () => {
      reading = true;
      const data = parser.read();
      if (data === null) {
        reading = false;
        return;
      }
      if (data.type === 'text') {
        for (const key of ['text', 'html', 'textAsHtml']) if (key in data) mail[key] = data[key];
        reader();
      } else if (data.type === 'attachment') {
        const att = data;
        mail.attachments.push(att);
        const chunks = [];
        let len = 0;
        att.content.on('readable', () => {
          let chunk;
          while ((chunk = att.content.read()) !== null) {
            chunks.push(chunk);
            len += chunk.length;
          }
        });
        att.content.on('end', () => {
          att.content = Buffer.concat(chunks, len);
          att.size = len;
          att.release();
          reader();
        });
      } else reader();
    };
    parser.on('readable', () => {
      if (!reading) reader();
    });
    parser.on('end', () => {
      const h = mail.headers;
      if (h) {
        for (const key of ['subject', 'references', 'date', 'from', 'to', 'cc', 'bcc', 'message-id', 'in-reply-to', 'reply-to']) {
          if (h.has(key)) mail[key.replace(/-([a-z])/g, (m, c) => c.toUpperCase())] = h.get(key);
        }
      }
      settle(null, mail);
    });
    parser.end(fixRawHeaders(Buffer.isBuffer(source) ? source : Buffer.from(source || '')));
  });
}

// ---- endereços ----

const cleanText = (s, max) =>
  String(s == null ? '' : s)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/[\r\n]+/g, ' ')
    .slice(0, max)
    .trim();

/** Normaliza {name, address} (imapflow e mailparser), achatando grupos. */
function addr(a) {
  if (!a || typeof a !== 'object') return null;
  const address = cleanText(a.address, 320);
  const name = cleanText(a.name, 200);
  if (!address && !name) return null;
  return { name, address };
}

/** AddressObject do mailparser ({ value: [...] }) ou lista do ENVELOPE → [{name,address}]. */
function addrList(v) {
  const out = [];
  const walk = (x) => {
    if (!x) return;
    if (Array.isArray(x)) return x.forEach(walk);
    if (Array.isArray(x.value)) return x.value.forEach(walk);
    if (Array.isArray(x.group)) return x.group.forEach(walk);
    const a = addr(x);
    if (a) out.push(a);
  };
  walk(v);
  return out.slice(0, 500);
}

function isoOrNull(d) {
  if (!d) return null;
  const date = d instanceof Date ? d : new Date(d);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function msgIdList(v) {
  const raw = Array.isArray(v) ? v.join(' ') : String(v || '');
  return (raw.match(/<[^<>\s]{1,995}>/g) || []).slice(-100);
}
const firstMsgId = (v) => msgIdList(v)[0] || null;

// ---- BODYSTRUCTURE ----

function walkStructure(node, fn, parentType = null) {
  if (!node || typeof node !== 'object') return;
  fn(node, parentType);
  // message/rfc822 anexada é um anexo só: não desce nela.
  if (node.type === 'message/rfc822') return;
  for (const child of node.childNodes || []) walkStructure(child, fn, node.type);
}

function partFilename(node) {
  const p = node.dispositionParameters || {};
  const q = node.parameters || {};
  return p.filename || q.name || null;
}

/** A parte é anexo (e não corpo nem imagem embutida no HTML)? */
function isAttachmentPart(node, parentType) {
  if (!node || !node.type || node.type.startsWith('multipart/')) return false;
  if (node.type === 'message/rfc822') return true;
  if (node.disposition === 'attachment') return true;
  const filename = partFilename(node);
  if (!filename) return false;
  // imagem com Content-ID dentro de multipart/related = embutida no HTML
  if (node.id && parentType === 'multipart/related') return false;
  // texto inline com nome (raro) continua sendo corpo
  if (/^text\/(?:plain|html)$/.test(node.type) && node.disposition !== 'attachment' && parentType === 'multipart/alternative') return false;
  return true;
}

function hasAttachments(structure) {
  let found = false;
  walkStructure(structure, (node, parentType) => {
    if (!found && isAttachmentPart(node, parentType)) found = true;
  });
  return found;
}

/** Anexos listados pela BODYSTRUCTURE (mensagem grande demais para baixar inteira). id = "s" + número da parte. */
function structureAttachments(structure) {
  const out = [];
  walkStructure(structure, (node, parentType) => {
    if (!isAttachmentPart(node, parentType)) return;
    const part = node.part || '1';
    const encoded = Number(node.size) || 0;
    out.push({
      id: `s${part}`,
      filename: cleanText(partFilename(node) || (node.type === 'message/rfc822' ? 'mensagem.eml' : 'anexo'), 255),
      contentType: cleanText(node.type, 200) || 'application/octet-stream',
      size: node.encoding === 'base64' ? Math.floor((encoded * 3) / 4) : encoded,
      inline: false,
      cid: node.id ? cleanText(String(node.id).replace(/^<|>$/g, ''), 256) : null,
    });
  });
  return out.slice(0, 200);
}

/** Partes de texto do corpo (primeira text/plain e primeira text/html que não são anexo). */
function structureTextParts(structure) {
  let plain = null;
  let html = null;
  walkStructure(structure, (node, parentType) => {
    if (isAttachmentPart(node, parentType) || node.disposition === 'attachment') return;
    const part = node.part || '1';
    if (node.type === 'text/plain' && !plain) plain = part;
    else if (node.type === 'text/html' && !html) html = part;
  });
  return { plain, html };
}

// ---- lista ----

/** Resumo do contrato a partir de uma linha do FETCH (uid, flags, envelope, bodyStructure, size, internalDate). */
function summaryFromFetch(row) {
  const env = row.envelope || {};
  const flags = row.flags || new Set();
  const from = addrList(env.from)[0] || addrList(env.sender)[0] || null;
  return {
    uid: row.uid,
    date: isoOrNull(env.date) || isoOrNull(row.internalDate),
    from,
    to: addrList(env.to).slice(0, 50),
    cc: addrList(env.cc).slice(0, 50),
    subject: cleanText(env.subject, 1000),
    seen: flags.has('\\Seen'),
    flagged: flags.has('\\Flagged'),
    answered: flags.has('\\Answered'),
    size: Number(row.size) || 0,
    hasAttachments: row.bodyStructure ? hasAttachments(row.bodyStructure) : false,
  };
}

// ---- abrir ----

const safeImageType = (t) => INLINE_IMAGE_TYPES.test(String(t || '').trim());

/**
 * Troca cid: por data: no HTML (até 2 MB por imagem, 10 MB somando todas as trocas — uma imagem citada mil vezes
 * não estoura a memória). Devolve { html, inlined: Set(cid) }.
 */
function inlineCidImages(html, attachments) {
  const inlined = new Set();
  if (!html) return { html, inlined };
  const byCid = new Map();
  for (const att of attachments) {
    if (!att.cid || !Buffer.isBuffer(att.content) || att.content.length > INLINE_IMAGE_MAX || !safeImageType(att.contentType)) continue;
    if (!byCid.has(att.cid)) byCid.set(att.cid, att);
    const lower = att.cid.toLowerCase();
    if (!byCid.has(lower)) byCid.set(lower, att);
  }
  if (!byCid.size) return { html, inlined };
  const urls = new Map();
  let budget = INLINE_TOTAL_MAX;
  const out = html.replace(/\bcid:([^'"\s)>]{1,256})/gi, (match, rawCid) => {
    let cid = rawCid;
    try {
      cid = decodeURIComponent(rawCid);
    } catch {
      cid = rawCid;
    }
    const att = byCid.get(cid) || byCid.get(cid.toLowerCase());
    if (!att || att.content.length > budget) return match;
    budget -= att.content.length;
    let url = urls.get(att);
    if (!url) {
      url = `data:${att.contentType.toLowerCase()};base64,${att.content.toString('base64')}`;
      urls.set(att, url);
    }
    inlined.add(att.cid);
    return url;
  });
  return { html: out, inlined };
}

const ENTITIES = { nbsp: ' ', lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' };

// HTML que vira texto: os primeiros 2 MB bastam (o texto derivado só serve para mostrar, citar e encaminhar).
const HTML_TEXT_MAX = 2 * 1024 * 1024;
const BLOCK_OPEN_RE = /<(script|style|head|title)\b/gi;
const BLOCK_CLOSE_RE = {
  script: /<\/script\s*>/gi,
  style: /<\/style\s*>/gi,
  head: /<\/head\s*>/gi,
  title: /<\/title\s*>/gi,
};

/**
 * Tira os trechos que vão de cada abertura (openRe) até o primeiro fechamento correspondente (closeFor(abertura)),
 * trocando cada um por `replacement` — a mesma saída das regexes preguiçosas `<tag\b[\s\S]*?<\/tag\s*>` e
 * `<!--[\s\S]*?-->`, mas sem voltar atrás: o fechamento de cada abertura é procurado uma vez só; quando um tipo não
 * tem mais fechamento dali para frente, as aberturas seguintes dele ficam no texto, como antes (a regex também não
 * as casava). Uma abertura sem fechamento custava uma varredura até o fim do texto para cada abertura (quadrático:
 * 1 MB de "<title" ou "<!--" travava o processo do e-mail por minutos); aqui cada tipo falha no máximo uma vez.
 */
function removeBlocks(s, openRe, closeFor, replacement) {
  const dead = new Set();
  let out = '';
  let last = 0;
  openRe.lastIndex = 0;
  let m;
  while ((m = openRe.exec(s))) {
    const kind = (m[1] || '').toLowerCase();
    if (dead.has(kind)) continue;
    const closeRe = closeFor(kind);
    closeRe.lastIndex = openRe.lastIndex;
    const c = closeRe.exec(s);
    if (!c) {
      dead.add(kind);
      continue;
    }
    out += s.slice(last, m.index) + replacement;
    last = closeRe.lastIndex;
    openRe.lastIndex = last;
  }
  return last ? out + s.slice(last) : s;
}

/**
 * HTML → texto simples (quando a mensagem não tem text/plain: o mailparser só deriva texto do HTML na raiz). Tempo
 * linear e entrada limitada a 2 MB: roda no processo do e-mail, que atende todas as contas.
 */
function htmlToText(html) {
  let s = String(html || '');
  if (s.length > HTML_TEXT_MAX) {
    let end = HTML_TEXT_MAX;
    const code = s.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) end--; // não parte um par substituto ao meio
    s = s.slice(0, end);
  }
  s = removeBlocks(s, BLOCK_OPEN_RE, (kind) => BLOCK_CLOSE_RE[kind], ' ');
  s = removeBlocks(s, /<!--/g, () => /-->/g, '');
  s = s.replace(/<br\s*\/?>|<\/(?:p|div|tr|li|h[1-6]|blockquote|table|ul|ol)\s*>/gi, '\n');
  // Um "<" sem nenhum ">" depois (tag cortada no fim, ou um monte deles de propósito) fazia `<[^>]*>` varrer até o
  // fim do texto a cada "<". A troca roda só até essa cauda (ali todo "<" tem um ">" adiante e ela é linear) e a cauda
  // segue como estava — a regex também não casava nada nela, então a saída é a mesma de antes.
  const tail = s.indexOf('<', s.lastIndexOf('>') + 1);
  s = tail < 0 ? s.replace(/<[^>]*>/g, '') : s.slice(0, tail).replace(/<[^>]*>/g, '') + s.slice(tail);
  return s
    .replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,6});/gi, (m, e) => {
      if (e[0] === '#') {
        const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : '';
      }
      const v = ENTITIES[e.toLowerCase()];
      return v === undefined ? m : v;
    })
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Transforma o resultado do parse no objeto Message (sem uid/folder/flags, que o motor acrescenta) e na lista de
 * anexos com conteúdo para o cache. id dos anexos = "a" + posição (estável: o mesmo MIME dá a mesma ordem).
 */
function messageFromParsed(mail) {
  const attachments = (mail.attachments || []).map((att, i) => ({
    id: `a${i}`,
    filename: cleanText(att.filename || defaultName(att.contentType, i), 255),
    contentType: cleanText(att.contentType, 200) || 'application/octet-stream',
    size: Number(att.size) || (Buffer.isBuffer(att.content) ? att.content.length : 0),
    cid: att.cid ? cleanText(att.cid, 256) : null,
    related: !!att.related,
    content: Buffer.isBuffer(att.content) ? att.content : Buffer.alloc(0),
  }));
  const rawHtml = typeof mail.html === 'string' && mail.html ? mail.html : null;
  const { html, inlined } = inlineCidImages(rawHtml, attachments);
  for (const att of attachments) att.inline = !!(att.cid && inlined.has(att.cid));
  const replyTo = addrList(mail.replyTo);
  const message = {
    messageId: firstMsgId(mail.messageId),
    inReplyTo: firstMsgId(mail.inReplyTo),
    references: msgIdList(mail.references),
    date: isoOrNull(mail.date),
    from: addrList(mail.from)[0] || null,
    to: addrList(mail.to),
    cc: addrList(mail.cc),
    bcc: addrList(mail.bcc),
    replyTo,
    subject: cleanText(mail.subject, 2000),
    text: typeof mail.text === 'string' && mail.text.trim() ? mail.text : rawHtml ? htmlToText(rawHtml) : '',
    html,
    attachments: attachments.map(({ id, filename, contentType, size, inline, cid }) => ({ id, filename, contentType, size, inline, cid })),
  };
  return { message, attachments };
}

function defaultName(contentType, i) {
  const t = String(contentType || '');
  if (t === 'message/rfc822') return 'mensagem.eml';
  const ext = (/^image\/(png|jpe?g|gif|webp)$/i.exec(t) || [])[1];
  return ext ? `imagem-${i + 1}.${ext.replace('jpeg', 'jpg')}` : `anexo-${i + 1}`;
}

/** Message de uma mensagem grande demais (> 30 MB): cabeçalhos do ENVELOPE e References à parte. */
function messageFromEnvelope(env, referencesHeader) {
  env = env || {};
  return {
    messageId: firstMsgId(env.messageId),
    inReplyTo: firstMsgId(env.inReplyTo),
    references: msgIdList(referencesHeader),
    date: isoOrNull(env.date),
    from: addrList(env.from)[0] || addrList(env.sender)[0] || null,
    to: addrList(env.to),
    cc: addrList(env.cc),
    bcc: addrList(env.bcc),
    replyTo: addrList(env.replyTo),
    subject: cleanText(env.subject, 2000),
  };
}

/** Valor do cabeçalho References num bloco de cabeçalhos bruto (Buffer do FETCH headers). */
function headerValue(headersBuf, name) {
  const text = Buffer.isBuffer(headersBuf) ? headersBuf.toString('latin1') : String(headersBuf || '');
  const unfolded = text.replace(/\r?\n[ \t]+/g, ' ');
  const re = new RegExp(`^${name}:[ \\t]*(.*)$`, 'im');
  const m = re.exec(unfolded);
  return m ? m[1] : '';
}

module.exports = {
  parseSource,
  messageFromParsed,
  messageFromEnvelope,
  summaryFromFetch,
  structureAttachments,
  structureTextParts,
  hasAttachments,
  inlineCidImages,
  headerValue,
  htmlToText,
  addrList,
  decodeAuto,
  INLINE_IMAGE_MAX,
  INLINE_TOTAL_MAX,
};
