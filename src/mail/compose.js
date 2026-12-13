'use strict';
// Montagem da mensagem a enviar: validação, HTML gerado do texto e o MIME pelo MailComposer do nodemailer — uma vez
// sem Bcc (vai pelo SMTP) e uma vez com Bcc (cópia em Enviados), com o mesmo Message-ID, data e fronteiras.
const crypto = require('node:crypto');
const MailComposer = require('nodemailer/lib/mail-composer');
const { mailError } = require('./errors');
const sigHtml = require('./signature');
const sigImage = require('./sigimage');

const MAX_RECIPIENTS = 100;
const MAX_ATTACHMENTS_BYTES = 25 * 1024 * 1024;
const MAX_ATTACHMENTS = 100;
const MAX_TEXT = 2 * 1024 * 1024;
const MAX_SUBJECT = 998;

const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
// Endereço simples e seguro para cabeçalho/envelope: sem espaço, sem <>()[],;:" nem controles; domínio com ponto ou
// literal de IP. (A validação completa do RFC 5322 aceitaria coisas que nenhum servidor de envio aceita.)
const ADDRESS_RE = /^[^\s@<>()[\]\\,;:"\u0000-\u001f\u007f]{1,64}@(?:[a-z0-9\u00a1-\uffff](?:[a-z0-9\u00a1-\uffff-]{0,61}[a-z0-9\u00a1-\uffff])?\.)+[a-z\u00a1-\uffff]{2,63}$/i;

function isValidAddress(address) {
  return typeof address === 'string' && address.length <= 254 && ADDRESS_RE.test(address);
}

function cleanLine(s, max) {
  return String(s == null ? '' : s)
    .replace(CONTROL, '')
    .replace(/[\r\n\t]+/g, ' ')
    .trim()
    .slice(0, max);
}

/** [{ name?, address }] → lista limpa; endereço inválido = erro 'invalid'. */
function recipientList(list, field) {
  if (list == null) return [];
  if (!Array.isArray(list)) throw mailError('invalid', `Destinatários inválidos (${field}).`);
  return list.map((r) => {
    if (!r || typeof r !== 'object') throw mailError('invalid', `Destinatário inválido (${field}).`);
    const address = cleanLine(r.address, 254);
    if (!isValidAddress(address)) throw mailError('invalid', `Endereço inválido: ${address || '(vazio)'}`);
    const name = cleanLine(r.name, 200);
    return name ? { name, address } : { name: '', address };
  });
}

// Message-ID que a tela gera uma vez por mensagem ('<uuid@domínio>') para o reenvio não sair duas vezes. A mesma
// regra do serviço (src/main/mail/service.js), copiada de propósito: os processos não compartilham código.
const MESSAGE_ID_RE = /^<[\x21-\x3b\x3d\x3f\x41-\x7e]{1,190}@[\x21-\x3b\x3d\x3f\x41-\x7e]{1,190}>$/; // ASCII visível, sem espaço/<>/@ dentro
const isValidMessageId = (v) => typeof v === 'string' && v.length <= 200 && MESSAGE_ID_RE.test(v);

/** Message-ID "<...>" saneado (ou null). Tolerante: só para In-Reply-To/References vindos de mensagens recebidas. */
function cleanMsgId(v) {
  if (typeof v !== 'string') return null;
  const s = v.replace(CONTROL, '').trim();
  const m = /^<?([^<>\s]{1,995})>?$/.exec(s);
  return m ? `<${m[1]}>` : null;
}

function cleanFilename(name, fallback = 'anexo') {
  let s = String(name == null ? '' : name)
    .replace(CONTROL, '')
    .replace(/[\\/]/g, '_')
    .replace(/^\.+/, '')
    .trim();
  if (!s || s === '.' || s === '..') s = fallback;
  return s.slice(0, 255);
}

const CONTENT_TYPE_RE = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,126}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$/i;
const cleanContentType = (t) => (typeof t === 'string' && CONTENT_TYPE_RE.test(t.trim()) ? t.trim().toLowerCase() : undefined);

/**
 * Valida o `message` do contrato (§2 send). Não lê arquivos: devolve os caminhos dos anexos para o motor ler.
 * Erros = MailError 'invalid'.
 */
function validateOutgoing(message) {
  if (!message || typeof message !== 'object') throw mailError('invalid', 'Mensagem inválida.');
  const to = recipientList(message.to, 'Para');
  const cc = recipientList(message.cc, 'Cc');
  const bcc = recipientList(message.bcc, 'Cco');
  const all = new Map();
  for (const r of [...to, ...cc, ...bcc]) all.set(r.address.toLowerCase(), r.address);
  if (!all.size) throw mailError('invalid', 'Informe pelo menos um destinatário.');
  if (all.size > MAX_RECIPIENTS) throw mailError('invalid', `No máximo ${MAX_RECIPIENTS} destinatários por mensagem.`);
  if (message.subject != null && typeof message.subject !== 'string') throw mailError('invalid', 'Assunto inválido.');
  if (message.text != null && typeof message.text !== 'string') throw mailError('invalid', 'Texto inválido.');
  const text = String(message.text || '').replace(/\u0000/g, '');
  if (text.length > MAX_TEXT) throw mailError('too-large', 'O texto da mensagem é grande demais.');
  const references = Array.isArray(message.references) ? message.references.map(cleanMsgId).filter(Boolean).slice(-100) : [];
  const inReplyTo = message.inReplyTo == null ? null : cleanMsgId(message.inReplyTo);
  // Ausente (ou vazio, como no serviço) = o motor gera um e não há proteção contra reenvio; presente = regra estrita.
  let messageId = null;
  if (message.messageId != null && message.messageId !== '') {
    if (!isValidMessageId(message.messageId)) throw mailError('invalid', 'Message-ID inválido.');
    messageId = message.messageId;
  }
  const attachments = message.attachments == null ? [] : message.attachments;
  if (!Array.isArray(attachments) || attachments.length > MAX_ATTACHMENTS) throw mailError('invalid', 'Anexos inválidos.');
  const files = attachments.map((a) => {
    if (!a || typeof a !== 'object' || typeof a.path !== 'string' || !a.path || a.path.length > 4096 || a.path.includes('\0')) {
      throw mailError('invalid', 'Anexo inválido.');
    }
    if (!require('node:path').isAbsolute(a.path)) throw mailError('invalid', 'Anexo inválido.');
    return { path: a.path, filename: cleanFilename(a.filename || require('node:path').basename(a.path)), contentType: cleanContentType(a.contentType) };
  });
  const ref = (v, field) => {
    if (v == null) return null;
    if (typeof v !== 'object' || typeof v.folder !== 'string' || !v.folder || v.folder.length > 1000 || !Number.isInteger(v.uid) || v.uid <= 0) {
      throw mailError('invalid', `Referência inválida (${field}).`);
    }
    return { folder: v.folder, uid: v.uid };
  };
  return {
    to,
    cc,
    bcc,
    recipients: [...all.values()],
    subject: cleanLine(message.subject, MAX_SUBJECT),
    text,
    messageId,
    inReplyTo,
    references,
    files,
    forward: ref(message.forward, 'encaminhar'),
    replyTo: ref(message.replyTo, 'responder'),
    ...signatureOf(message.signature),
  };
}

// ---- assinatura rica (1.6.0) ----
// O main põe message.signature (nunca a tela): { kind: 'image'|'html', block, text, alt, width, height, link, html,
// images: [{ n, contentType, data }] }. Conferida de novo aqui; inválida sai da mensagem e o e-mail vai sem ela
// (resultado 'skipped'), nunca derruba o envio.

const SIG_LIMITS = Object.freeze({ block: 2200, text: 2000, alt: 300, html: 128 * 1024, images: 10, image: 1024 * 1024, total: 1.6 * 1024 * 1024, width: 800, height: 4000 });
const SIG_TYPES = { 'image/png': 'png', 'image/jpeg': 'jpeg', 'image/gif': 'gif', 'image/webp': 'webp' };

/** message.signature → { signature: limpa | null, signatureState: 'none'|'skipped'|'ok' }. */
function signatureOf(raw) {
  if (raw == null) return { signature: null, signatureState: 'none' };
  const sig = cleanSignature(raw);
  return sig ? { signature: sig, signatureState: 'ok' } : { signature: null, signatureState: 'skipped' };
}

function cleanSignature(raw) {
  if (!raw || typeof raw !== 'object' || (raw.kind !== 'image' && raw.kind !== 'html')) return null;
  const { kind } = raw;
  if (typeof raw.block !== 'string' || !raw.block.startsWith('-- \n') || raw.block.length > SIG_LIMITS.block || raw.block.includes('\0') || raw.block.includes('\r')) return null;
  const text = raw.text == null ? '' : raw.text;
  if (typeof text !== 'string' || text.length > SIG_LIMITS.text || text.includes('\0')) return null;
  const alt = raw.alt == null ? '' : raw.alt;
  if (typeof alt !== 'string' || alt.length > SIG_LIMITS.alt) return null;
  let link = null;
  if (raw.link != null && raw.link !== '') {
    link = typeof raw.link === 'string' ? sigHtml.cleanHref(raw.link) : null;
    if (!link || !/^https?:/i.test(link)) return null;
  }
  if (!Array.isArray(raw.images) || raw.images.length > SIG_LIMITS.images) return null;
  const images = [];
  const seen = new Set();
  let total = 0;
  for (const img of raw.images) {
    if (!img || typeof img !== 'object' || !Number.isInteger(img.n) || img.n < 1 || img.n > SIG_LIMITS.images || seen.has(img.n)) return null;
    if (!(img.data instanceof Uint8Array) || !img.data.length || img.data.length > SIG_LIMITS.image) return null;
    total += img.data.length;
    if (total > SIG_LIMITS.total) return null;
    const type = SIG_TYPES[img.contentType];
    const info = type && sigImage.imageInfo(img.data);
    if (!info || info.type !== type) return null; // o tipo vem dos bytes
    const data = sigImage.stripMetadata(img.data);
    if (!data) return null;
    seen.add(img.n);
    images.push({ n: img.n, contentType: info.contentType, ext: info.ext, data, width: info.width, height: info.height });
  }
  if (kind === 'image') {
    if (images.length !== 1 || images[0].n !== 1) return null;
    const width = raw.width;
    const height = raw.height;
    if (!Number.isInteger(width) || width < 1 || width > SIG_LIMITS.width || !Number.isInteger(height) || height < 1 || height > SIG_LIMITS.height) return null;
    return { kind, block: raw.block, text, alt, link, width, height, html: null, images };
  }
  if (typeof raw.html !== 'string' || !raw.html || Buffer.byteLength(raw.html) > SIG_LIMITS.html) return null;
  // O HTML guardado tem de sair igual de mais uma limpeza (só cid:sig-N das imagens que vieram); senão, fica de fora
  let cleaned;
  try {
    cleaned = sigHtml.clean(raw.html, { mode: 'stored', images: images.map((i) => i.n) });
  } catch {
    return null;
  }
  if (cleaned.html !== raw.html || !sigHtml.hasContent(cleaned)) return null;
  if (cleaned.used.some((n) => !seen.has(n))) return null;
  const used = new Set(cleaned.used);
  return { kind, block: raw.block, text, alt, link: null, width: null, height: null, html: raw.html, images: images.filter((i) => used.has(i.n)) };
}

// ---- texto → HTML ----

const escapeHtml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

// Sobre texto já escapado: http(s)://…, www.… e endereços de e-mail viram links. O link para antes de &lt; &gt;
// &quot; e &#39; (o que no texto era < > " ').
// O endereço começa na primeira letra ou dígito depois de um separador (ou do início da linha) e da pontuação que vier
// em seguida, tem no máximo 64 caracteres antes do "@" e 253 no domínio. Fora do ASCII: letras e dígitos de qualquer
// escrita (e os acentos combinantes depois deles) são do endereço. Em "éric@exemplo.com" e "ÁLVARO@x.com" o link é a
// palavra inteira (com o \b do ASCII ia para ric@… e LVARO@…). Letras de escritas sem espaço entre as palavras (chinês,
// japonês, coreano, tailandês…) e a pontuação de largura total separam como um espaço e não entram no endereço: em
// "連絡先はjoao@x.comまで" o link é joao@x.com. Letras e dígitos latinos de largura total (ｊ, ｍ, １) não separam nem
// entram no endereço: colados nele, deixam a palavra sem link ("ｊoao@x.com" ia para oao@x.com e "itau.coｍ.br" para
// itau.co). Caractere invisível não entra (o endereço do link seria outro que o da tela): "admin" + espaço de largura
// zero + "evil@x.com" fica sem link. O domínio continua só ASCII e vale inteiro ou nada: se a palavra na tela continua
// depois dele (letra, dígito ou acento fora do ASCII; ou, do outro lado de um invisível ou de um ponto, algo que emenda),
// não há link, em vez de um domínio menor: "x.comé", "x.co" + invisível + "m", "empresa.com.br" + acento (ia para
// empresa.com) e "seguranca-itau.com" + invisível + ".itau.com.br" (aparece como um endereço do itau.com.br e ia para
// seguranca-itau.com) ficam sem link. Se na primeira letra começa um http(s):// ou www., o link é o da URL.
// Varredura à mão, em tempo linear e com pouco trabalho por caractere (o texto de um encaminhar chega a 2 MB e o motor
// atende todas as contas): a regex com essas classes Unicode testadas em cada posição levava 2 MB de texto em russo ou
// com "@" a cada poucos caracteres a 100–130 ms; antes disso, sem limites no endereço, cada fronteira de palavra de
// "a.a.a.…" recomeçava uma leitura até o fim da linha (300 KB levavam 70 s).
const NO_SPACE_SCRIPTS = String.raw`\p{sc=Hani}\p{sc=Hira}\p{sc=Kana}\p{sc=Bopo}\p{sc=Hang}\p{sc=Thai}\p{sc=Laoo}\p{sc=Khmr}\p{sc=Mymr}\u3000-\u303f\u3099-\u309c\u30fb\u30fc\uff00-\uff0f\uff1a-\uff20\uff3b-\uff40\uff5b-\uffef`;
// letras e dígitos latinos de largura total
const FULLWIDTH_ALNUM = String.raw`\uff10-\uff19\uff21-\uff3a\uff41-\uff5a`;
const WORD_CHARS = String.raw`\p{L}\p{Nd}_`;
// invisíveis na tela: formatação, ignoráveis e os controles C0/C1 que não são espaço (backspace…)
const INVISIBLE_CHARS = String.raw`\p{Cf}\p{Default_Ignorable_Code_Point}\x00-\x08\x0e-\x1f\x7f-\x9f`;
// Classes de caractere (bits). Todo caractere é separador, começo de endereço (letra ou dígito fora das escritas sem
// espaço e da largura total), letra ou dígito latino de largura total (barra o endereço: nem separa, nem entra nele) ou
// pontuação (nenhum dos três). Acentos e invisíveis nunca separam (o U+FEFF é espaço para o \s, os acentos tailandeses
// são da escrita): ficam na pontuação antes do endereço e não o separam do que vem antes. Cada classe é testada pelo
// motor de regex (flag v, para o --, e sem i: com u ou v, o i casaria [a-z] com ſ e K, o kelvin).
const CH_SEPARATOR = 1;
const CH_START = 2;
const CH_INVISIBLE = 4;
const CH_JOINS = 8; // emenda no fim do domínio
const CH_SPACE = 16; // \s: fim da URL
const CH_BLOCK = 32; // largura total: palavra sem link
const CHAR_CLASSES = [
  [CH_SEPARATOR, String.raw`[[\s@<>"'\(\)\[\]:;,${NO_SPACE_SCRIPTS}]--[\p{M}${INVISIBLE_CHARS}]]`],
  [CH_START, String.raw`[[${WORD_CHARS}]--[${NO_SPACE_SCRIPTS}${FULLWIDTH_ALNUM}]]`],
  [CH_INVISIBLE, String.raw`[${INVISIBLE_CHARS}]`],
  [CH_JOINS, String.raw`[[${WORD_CHARS}\p{M}]--[[[${NO_SPACE_SCRIPTS}]--[\p{M}]]${INVISIBLE_CHARS}]]`],
  [CH_SPACE, String.raw`[\s]`],
  [CH_BLOCK, String.raw`[${FULLWIDTH_ALNUM}]`],
].map(([bit, set]) => ({ bit, set, runs: new RegExp(`${set}+`, 'gv'), single: new RegExp(`^${set}$`, 'v') }));
const ANY_CHAR_CLASS = new RegExp(`[${CHAR_CLASSES.map((c) => c.set).join('')}]`, 'v');
const charPages = [];

/**
 * Bits de cada code point de uma página (4096 seguidos), pelas mesmas propriedades Unicode do motor de regex. Montada
 * na primeira vez que a página aparece; o Unicode inteiro dá ~1 MB e ~60 ms, uma vez por processo.
 */
function charPage(page) {
  const table = new Uint8Array(0x1000);
  const first = page * 0x1000;
  const width = first > 0xffff ? 2 : 1;
  const points = new Array(0x1000);
  // substitutos (D800–DFFF) só existem isolados: juntos no texto da página formariam pares
  for (let k = 0; k < 0x1000; k++) points[k] = first + k >= 0xd800 && first + k <= 0xdfff ? 0 : first + k;
  const text = String.fromCodePoint(...points);
  if (ANY_CHAR_CLASS.test(text)) {
    for (const { bit, runs } of CHAR_CLASSES) {
      for (const m of text.matchAll(runs)) {
        for (let k = m.index / width, end = (m.index + m[0].length) / width; k < end; k++) table[k] |= bit;
      }
    }
  }
  if (page === 0xd) {
    for (let k = 0x800; k < 0x1000; k++) {
      let bits = 0;
      for (const { bit, single } of CHAR_CLASSES) if (single.test(String.fromCharCode(first + k))) bits |= bit;
      table[k] = bits;
    }
  }
  charPages[page] = table;
  return table;
}

const charBits = (cp) => (charPages[cp >> 12] || charPage(cp >> 12))[cp & 0xfff];
const cpLength = (cp) => (cp > 0xffff ? 2 : 1);
const isAsciiLetter = (c) => (c | 0x20) >= 0x61 && (c | 0x20) <= 0x7a;
const isAsciiWord = (c) => isAsciiLetter(c) || (c >= 0x30 && c <= 0x39) || c === 0x5f;
const isHostChar = (c) => isAsciiLetter(c) || (c >= 0x30 && c <= 0x39) || c === 0x2e || c === 0x2d;

/** Fim do "http://", "https://" ou "www." (maiúsculas ou minúsculas) que começa em i, ou -1. */
function urlPrefixEnd(s, i) {
  const c = s.charCodeAt(i) | 0x20;
  if (c === 0x77) {
    const www = (s.charCodeAt(i + 1) | 0x20) === 0x77 && (s.charCodeAt(i + 2) | 0x20) === 0x77;
    return www && s.charCodeAt(i + 3) === 0x2e ? i + 4 : -1;
  }
  if (c !== 0x68 || (s.charCodeAt(i + 1) | 0x20) !== 0x74 || (s.charCodeAt(i + 2) | 0x20) !== 0x74) return -1;
  if ((s.charCodeAt(i + 3) | 0x20) !== 0x70) return -1;
  if ((s.charCodeAt(i + 4) | 0x20) === 0x73) return s.startsWith('://', i + 5) ? i + 8 : -1;
  return s.startsWith('://', i + 4) ? i + 7 : -1;
}

const URL_STOP_ENTITIES = ['&lt;', '&gt;', '&quot;', '&#39;'];

/** O caractere em j continua uma URL: não é espaço, < > " ' nem o começo de &lt; &gt; &quot; &#39;. */
function isUrlChar(s, j) {
  if (j >= s.length) return false;
  const c = s.charCodeAt(j);
  if (c === 0x3c || c === 0x3e || c === 0x22 || c === 0x27) return false;
  if (c === 0x26 && URL_STOP_ENTITIES.some((entity) => s.startsWith(entity, j))) return false;
  return !(charBits(c) & CH_SPACE);
}

/** Depois do domínio, passando por invisíveis, não vem letra, dígito nem acento que emende nele. */
function endsClean(s, j) {
  while (j < s.length) {
    const cp = s.codePointAt(j);
    const bits = charBits(cp);
    if (!(bits & CH_INVISIBLE)) return !(bits & CH_JOINS);
    j += cpLength(cp);
  }
  return true;
}

// Parecem "." na tela: ․ ﹒ ． (forma de compatibilidade é o ponto), ܁ ܂ ꘎ 𐩐
const isDotLike = (cp) => cp === 0x2024 || cp === 0xfe52 || cp === 0xff0e || cp === 0x0701 || cp === 0x0702 || cp === 0xa60e || cp === 0x10a50;
// Pontos ideográficos 。 ｡: também fecham frase em japonês e chinês, então só emendam o domínio com outro rótulo, um
// ponto (qualquer um deles) e uma letra fora das escritas sem espaço ("x.com。itau.com.br", "x.com｡itau｡com"); em
// "info@example.jp。PDFを…", "。TEL.03…", "。Ver.2.0", "。Mr.田中" e "。OK。" o link fica
const isIdeoDot = (cp) => cp === 0x3002 || cp === 0xff61;
const ALPHA = new RegExp(String.raw`^[\p{L}--[${NO_SPACE_SCRIPTS}]]$`, 'v');
const MARK = /^\p{M}$/u;
// Abre direção embutida ou forçada (LRE, RLE, LRO, RLO, LRI, RLI, FSI): o que vem depois aparece emendado no domínio
const isBidiOpen = (cp) => cp === 0x202a || cp === 0x202b || cp === 0x202d || cp === 0x202e || (cp >= 0x2066 && cp <= 0x2068);

/**
 * A palavra na tela continua o domínio em j (o primeiro caractere depois dos de host), além do que o link pode levar:
 * letra, dígito ou acento fora do ASCII (inclusive os latinos de largura total), ou, do outro lado de invisíveis e de
 * no máximo um ponto (um dos que parecem ponto, ou o "." depois de invisível), algo que emenda (letra, dígito, acento,
 * "_" ou "-"). Aí o e-mail fica sem link: recuar para um ponto anterior ligaria outro domínio ("empresa.com.br" +
 * acento ia para empresa.com; "seguranca-itau.com" + invisível + ".itau.com.br" ia para seguranca-itau.com). É a mesma
 * regra do fim do domínio no leitor (sanitize.js). Um controle de direção que abre (RLO…) colado no fim também: o que
 * vem depois aparece emendado no domínio. Texto só ASCII nunca dá true (não tem invisível, ponto parecido, controle de
 * direção nem letra fora do ASCII): a saída dele não muda.
 */
/**
 * Depois de um ponto ideográfico em j: (invisíveis) abertura de direção, ou rótulo + (invisíveis) abertura, ou rótulo +
 * (invisíveis) ponto de qualquer tipo + (invisíveis e acentos) abertura ou letra fora das escritas sem espaço.
 */
function labelThenDot(s, j) {
  const n = s.length;
  const skipInvisible = () => {
    while (j < n) {
      const cp = s.codePointAt(j);
      if (isBidiOpen(cp)) return true;
      if (!(charBits(cp) & CH_INVISIBLE)) return false;
      j += cpLength(cp);
    }
    return false;
  };
  if (skipInvisible()) return true;
  let label = 0;
  while (j < n) {
    const cp = s.codePointAt(j);
    if (!(charBits(cp) & CH_JOINS)) break;
    label++;
    j += cpLength(cp);
  }
  if (!label) return false;
  if (skipInvisible()) return true;
  if (j >= n) return false;
  const dot = s.codePointAt(j);
  if (dot !== 0x2e && !isDotLike(dot) && !isIdeoDot(dot)) return false;
  j += cpLength(dot);
  // invisíveis e acentos depois do ponto ("itau." + acento + "com")
  while (j < n) {
    const cp = s.codePointAt(j);
    if (isBidiOpen(cp)) return true;
    if (!(charBits(cp) & CH_INVISIBLE) && !MARK.test(String.fromCodePoint(cp))) break;
    j += cpLength(cp);
  }
  return j < n && ALPHA.test(String.fromCodePoint(s.codePointAt(j)));
}

function domainContinues(s, j) {
  let crossed = false; // passou por invisível ou ponto
  let dot = s.charCodeAt(j - 1) === 0x2e; // o ponto do fim dos caracteres de host já é o ponto
  for (const n = s.length; j < n; ) {
    const cp = s.codePointAt(j);
    const bits = charBits(cp);
    if (isBidiOpen(cp)) return true;
    if (bits & CH_INVISIBLE) crossed = true;
    else if (!dot && (isDotLike(cp) || (crossed && cp === 0x2e))) dot = crossed = true;
    else if (!dot && isIdeoDot(cp)) return labelThenDot(s, j + cpLength(cp));
    else if (bits & CH_JOINS) return crossed || cp > 0x7f;
    else return crossed && cp === 0x2d;
    j += cpLength(cp);
  }
  return false;
}

/**
 * E-mail a partir do separador em i (ou do início da linha, com `bits` sem separador): { start, end } do endereço ou
 * null. Até a primeira letra só pontuação, acento ou invisível; o endereço vai até o "@" sem separador, invisível nem
 * letra de largura total; no domínio vale o ponto mais à direita (até 253) seguido de 2 a 63 letras que terminam
 * limpas, e nada se a palavra na tela continua o domínio (domainContinues).
 */
function emailAt(s, i, bits) {
  const n = s.length;
  let j = bits & CH_SEPARATOR ? i + cpLength(s.codePointAt(i)) : i;
  for (;;) {
    if (j >= n) return null;
    const cp = s.codePointAt(j);
    const kind = charBits(cp);
    if (kind & (CH_SEPARATOR | CH_BLOCK)) return null;
    if (kind & CH_START) break;
    j += cpLength(cp);
  }
  const start = j;
  const prefix = urlPrefixEnd(s, start);
  if (prefix >= 0 && isUrlChar(s, prefix)) return null;
  for (let count = 0; j < n && count < 64; count++) {
    const cp = s.codePointAt(j);
    if (charBits(cp) & (CH_SEPARATOR | CH_INVISIBLE | CH_BLOCK)) break;
    j += cpLength(cp);
  }
  if (s.charCodeAt(j) !== 0x40) return null;
  const host = j + 1;
  let length = 0;
  while (length < 253 && isHostChar(s.charCodeAt(host + length))) length++;
  if (domainContinues(s, host + length)) return null;
  for (; length >= 1; length--) {
    const dot = host + length;
    if (s.charCodeAt(dot) !== 0x2e) continue;
    let tld = 0;
    while (tld < 63 && isAsciiLetter(s.charCodeAt(dot + 1 + tld))) tld++;
    for (; tld >= 2; tld--) if (endsClean(s, dot + 1 + tld)) return { start, end: dot + 1 + tld };
  }
  return null;
}

// Linha mais longa que isso vai só escapada, sem links (base64 colado, linha única gigante).
const LINKIFY_LINE_MAX = 8 * 1024;
// pontuação do fim da frase fica fora do link (também as aspas curvas que fecham: “https://x.com”)
const TRAILING_CHARS = '.,;:!?)]\u201d\u2019\u203a\u00bb';

/** Separa a pontuação do fim do link ("veja https://x.com." → link + "."), de trás para a frente, sem regex. */
function splitTrailing(url) {
  let end = url.length;
  for (;;) {
    // as entidades primeiro: "&#39;" e "&quot;" terminam em ";", que sozinho também é pontuação
    if (url.endsWith('&#39;', end)) end -= 5;
    else if (url.endsWith('&quot;', end)) end -= 6;
    else if (end > 0 && TRAILING_CHARS.includes(url[end - 1])) end--;
    else break;
  }
  return [url.slice(0, end), url.slice(end)];
}

/** URL → link, com a pontuação do fim fora dele ("www.?" sem a pontuação não é URL e volta como texto). */
function urlLink(match) {
  const [url, tail] = splitTrailing(match);
  let href;
  if (/^https?:\/\//i.test(url)) href = url;
  else if (/^www\./i.test(url)) href = `https://${url}`;
  else return match;
  return `<a href="${href}">${url}</a>${tail}`;
}

/** Texto já escapado → mesmo texto com os links, numa passada só da esquerda para a direita. */
function linkify(escaped) {
  const s = escaped;
  let html = '';
  let last = 0;
  // primeiro "@" adiante: o endereço não passa dele, então sem domínio depois dele nenhum e-mail começa aqui
  let at = s.indexOf('@');
  for (let i = 0; i < s.length; ) {
    const cp = s.codePointAt(i);
    // URL começa em h ou w que não vem depois de letra, dígito ou _ do ASCII (o \b da regex antiga)
    if (((cp | 0x20) === 0x68 || (cp | 0x20) === 0x77) && (i === 0 || !isAsciiWord(s.charCodeAt(i - 1)))) {
      const prefix = urlPrefixEnd(s, i);
      if (prefix >= 0 && isUrlChar(s, prefix)) {
        let end = prefix + 1;
        while (isUrlChar(s, end)) end++;
        html += s.slice(last, i) + urlLink(s.slice(i, end));
        last = i = end;
        continue;
      }
    }
    if (at !== -1 && at <= i) at = s.indexOf('@', i + 1);
    if (at !== -1 && isHostChar(s.charCodeAt(at + 1))) {
      const bits = charBits(cp);
      const found = i === 0 || bits & CH_SEPARATOR ? emailAt(s, i, bits) : null;
      if (found) {
        // o separador e a pontuação antes do endereço voltam como texto
        const address = s.slice(found.start, found.end);
        html += `${s.slice(last, found.start)}<a href="mailto:${address}">${address}</a>`;
        last = i = found.end;
        continue;
      }
    }
    i += cpLength(cp);
  }
  return html + s.slice(last);
}

const QUOTE_OPEN = '<blockquote type="cite" style="margin:0 0 0 .8ex;border-left:2px solid #ccc;padding-left:1ex">';
// Aberturas de citação no texto todo. Alternar linhas ">>>>…" (20 níveis) com linhas vazias multiplicava o HTML por
// cem (2 MB de texto viravam 200 MB de MIME e quase 1 GB de memória no processo do e-mail). Passou disso, o resto
// vai sem blocos de citação, com os ">" como texto. Conversas reais ficam muito abaixo.
const QUOTE_OPEN_MAX = 4000;

/**
 * Pedaço do texto do editor → HTML: escapado, linhas com ">" viram <blockquote>, links clicáveis. st.opened conta as
 * aberturas de citação de todos os pedaços da mesma mensagem (o limite vale para o e-mail inteiro).
 */
function bodyFragment(text, st = { opened: 0 }) {
  const lines = String(text || '')
    .replace(/\r\n?/g, '\n')
    .split('\n');
  let html = '';
  let depth = 0;
  let pendingBreak = false;
  for (const line of lines) {
    let level = 0;
    let rest = line;
    if (line.charCodeAt(0) === 0x3e && st.opened < QUOTE_OPEN_MAX) {
      // (antes, uma regex com "." para o resto da linha não casava com U+2028/U+2029 e o envio caía)
      const prefix = /^(?:>[ \t]?)*/.exec(line)[0];
      for (let i = 0; i < prefix.length && level < 20; i++) if (prefix.charCodeAt(i) === 0x3e) level++;
      rest = line.slice(prefix.length);
    }
    if (level !== depth) {
      while (depth < level) {
        html += QUOTE_OPEN;
        depth++;
        st.opened++;
      }
      while (depth > level) {
        html += '</blockquote>';
        depth--;
      }
      pendingBreak = false;
    }
    if (pendingBreak) html += '<br>\n';
    if (rest) html += rest.length > LINKIFY_LINE_MAX ? escapeHtml(rest) : linkify(escapeHtml(rest));
    pendingBreak = true;
  }
  while (depth > 0) {
    html += '</blockquote>';
    depth--;
  }
  return html;
}

const htmlEnvelope = (inner) => `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body><div style="font-family:Arial,Helvetica,sans-serif;font-size:14px">${inner}</div></body></html>`;

/** Texto do editor → HTML simples (sem assinatura rica). */
function textToHtml(text) {
  return htmlEnvelope(bodyFragment(text));
}

// Onde começa a citação no texto do editor: a mesma regra do composeParts da tela (cabeçalho "Em …, Fulano escreveu:"
// seguido de linha ">", ou o de encaminhar; sem eles, o bloco de linhas ">" que vai até o fim)
const QUOTE_HEAD_RE = /^Em .{1,400} escreveu:$/;
const FORWARD_HEAD = '---------- Mensagem encaminhada ----------';

function quoteStart(text) {
  let pos = 0;
  const lines = [];
  for (const line of text.split('\n')) {
    lines.push({ line, at: pos });
    pos += line.length + 1;
  }
  for (let i = 0; i < lines.length; i++) {
    const { line, at } = lines[i];
    if (line === FORWARD_HEAD || (QUOTE_HEAD_RE.test(line) && i + 1 < lines.length && lines[i + 1].line.startsWith('>'))) return at;
  }
  let start = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i].line.startsWith('>')) start = i;
    else if (lines[i].line.trim()) break;
  }
  return start >= 0 ? lines[start].at : text.length;
}

/**
 * Primeira ocorrência de block no texto que começa no início de uma linha, termina no fim de uma linha (ou do texto)
 * e fica antes da citação; -1 se não há (o usuário editou ou tirou a assinatura). O(n).
 */
function findBlock(text, block) {
  if (!block || typeof text !== 'string') return -1;
  const src = text.replace(/\r\n?/g, '\n');
  const limit = quoteStart(src);
  for (let i = src.indexOf(block); i >= 0 && i + block.length <= limit; i = src.indexOf(block, i + 1)) {
    const end = i + block.length;
    if ((i === 0 || src[i - 1] === '\n') && (end === src.length || src[end] === '\n')) return i;
  }
  return -1;
}

const escapeAttrValue = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * A parte rica da assinatura em HTML: <div class="palette-signature"> com o texto e a imagem (com link, se houver) ou
 * o HTML importado. srcFor(n) dá o endereço da imagem n (cid: no envio, data: na prévia). Sem a linha "-- ".
 */
function signatureFragment(sig, srcFor, st = { opened: 0 }) {
  let inner;
  if (sig.kind === 'image') {
    const text = sig.text.replace(/\r\n?/g, '\n').replace(/^\n+|\s+$/g, '');
    const img = `<img src="${escapeAttrValue(srcFor(1))}" alt="${escapeAttrValue(sig.alt.replace(/[\u0000-\u001f\u007f]/g, ' '))}" width="${sig.width}" height="${sig.height}" style="display:block;border:0;height:auto;max-width:100%">`;
    inner = (text ? `${bodyFragment(text, st)}<br>` : '') + (sig.link ? `<a href="${escapeAttrValue(sig.link)}">${img}</a>` : img);
  } else {
    inner = sig.html.replace(/src="cid:sig-(\d+)"/g, (_m, n) => `src="${escapeAttrValue(srcFor(Number(n)))}"`);
  }
  return `<div class="palette-signature">${inner}</div>`;
}

/**
 * HTML da mensagem com a assinatura rica no lugar do bloco "-- " do texto. → { html, placed } (placed false: bloco não
 * achado, o HTML é o do texto como está).
 */
function messageHtml(text, sig, srcFor) {
  const st = { opened: 0 };
  const src = String(text || '').replace(/\r\n?/g, '\n');
  const at = sig ? findBlock(src, sig.block) : -1;
  if (at < 0) return { html: htmlEnvelope(bodyFragment(src, st)), placed: false };
  const before = src.slice(0, at);
  // a quebra que fecha a última linha do bloco vira o fim do <div> (bloco): sem ela sobraria uma linha em branco
  const after = src.slice(at + sig.block.length).replace(/^\n/, '');
  const html = bodyFragment(before, st) + signatureFragment(sig, srcFor, st) + bodyFragment(after, st);
  return { html: htmlEnvelope(html), placed: true };
}

/** Prévia: o mesmo fragmento do envio, com data: no lugar dos cids. */
function signaturePreviewHtml(raw) {
  const sig = cleanSignature(raw);
  if (!sig) return null;
  const byN = new Map(sig.images.map((i) => [i.n, i]));
  const srcFor = (n) => {
    const img = byN.get(n);
    return img ? `data:${img.contentType};base64,${Buffer.from(img.data).toString('base64')}` : '';
  };
  return signatureFragment(sig, srcFor);
}

// ---- MIME ----

function messageIdFor(email) {
  // mesma regra da tela: domínio fora de ASCII simples (IDN sem punycode) não entra no cabeçalho
  let domain = String(email || '').split('@').pop().toLowerCase();
  if (!/^[a-z0-9.-]{1,190}$/.test(domain)) domain = 'palette.invalid';
  return `<${crypto.randomUUID()}@${domain}>`;
}

/**
 * Monta o MIME. msg = saída de validateOutgoing; from = { name, address }; attachments = [{ filename, content:
 * Buffer, contentType? }]. Devolve { raw (sem Bcc), rawWithBcc, messageId, envelope: { from, to }, signature:
 * 'placed'|'missing'|'skipped'|'none' }. Message-ID: o da opção, senão o que veio na mensagem (msg.messageId, o da
 * tela), senão um novo. Assinatura: a da opção, senão msg.signature (limpa pelo validateOutgoing).
 */
async function buildMime(msg, from, attachments, { messageId, date, signature } = {}) {
  const id = messageId || msg.messageId || messageIdFor(from.address);
  const when = date || new Date();
  const baseBoundary = crypto.randomBytes(8).toString('hex');
  // Assinatura rica: o bloco "-- " do texto vira a parte em HTML, com as imagens em multipart/related (cid: gerado
  // uma vez, o mesmo no raw e no rawWithBcc). O text/plain vai como está.
  const sig = signature === undefined ? msg.signature || null : signature;
  const cids = new Map();
  if (sig) {
    const salt = crypto.randomBytes(6).toString('hex');
    for (const img of sig.images) cids.set(img.n, `sig${img.n}.${salt}@palette.invalid`);
  }
  const body = messageHtml(msg.text, sig, (n) => `cid:${cids.get(n)}`);
  const related = sig && body.placed
    ? sig.images.map((img) => ({
        filename: `assinatura-${img.n}.${img.ext === 'jpeg' ? 'jpg' : img.ext}`,
        content: Buffer.from(img.data),
        contentType: img.contentType,
        cid: cids.get(img.n),
        contentDisposition: 'inline',
      }))
    : [];
  const state = msg.signatureState === 'skipped' ? 'skipped' : !sig ? 'none' : body.placed ? 'placed' : 'missing';
  const data = {
    from: from.name ? { name: from.name, address: from.address } : from.address,
    to: msg.to,
    cc: msg.cc,
    bcc: msg.bcc,
    subject: msg.subject,
    text: msg.text,
    html: body.html,
    messageId: id,
    date: when,
    baseBoundary,
    disableFileAccess: true,
    disableUrlAccess: true,
    attachments: attachments
      .map((a) => ({
        filename: a.filename,
        content: a.content,
        contentType: a.contentType,
        contentDisposition: 'attachment',
      }))
      .concat(related),
  };
  if (msg.inReplyTo) data.inReplyTo = msg.inReplyTo;
  if (msg.references.length) data.references = msg.references;
  const build = async (keepBcc) => {
    const node = new MailComposer({ ...data, attachments: data.attachments.map((a) => ({ ...a })) }).compile();
    node.keepBcc = keepBcc;
    return node.build();
  };
  const raw = await build(false);
  const rawWithBcc = msg.bcc.length ? await build(true) : raw;
  return { raw, rawWithBcc, messageId: id, envelope: { from: from.address, to: msg.recipients }, signature: state };
}

module.exports = {
  validateOutgoing,
  buildMime,
  textToHtml,
  bodyFragment,
  findBlock,
  quoteStart,
  signatureFragment,
  signaturePreviewHtml,
  cleanSignature,
  messageHtml,
  SIG_LIMITS,
  isValidAddress,
  isValidMessageId,
  cleanFilename,
  cleanContentType,
  messageIdFor,
  MAX_ATTACHMENTS_BYTES,
  MAX_RECIPIENTS,
};
