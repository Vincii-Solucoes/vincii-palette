'use strict';
// Limpeza do HTML da assinatura importada (1.6.0). O arquivo .html/.htm vem de fora (o gerador de assinatura da
// empresa, o Outlook) e vai em todo e-mail: lista de permitidos e HTML REMONTADO por nós a partir dos eventos do
// htmlparser2 — tag por tag, atributo por atributo, CSS propriedade por propriedade, texto e valores sempre escapados.
// Nada do arquivo é copiado como veio. Saem com o conteúdo: script, style, head (os filhos), svg, math, iframe, object,
// embed, formulários e controles, template, noscript, mídia, base, link, meta, VML (v:*) e comentários (os condicionais
// do Outlook também); elemento desconhecido perde só a tag. Imagens: no modo 'import' cada src distinto (arquivo ao
// lado, data:, https) vira cid:sig-N e entra em refs; no modo 'stored' (o que fica guardado e o que o envio confere) só
// cid:sig-N passa. Controles de direção saem do texto e dos atributos; sem position/z-index/direction/unicode-bidi/
// content no CSS. A limpeza roda até ficar estável (a remontagem muda o que o parser fecha sozinho: <p><x><div> vira
// <p><div> e depois <p></p><div>), então clean(clean(x)) === clean(x). Tempo linear; limites de entrada, saída,
// elementos e profundidade.
const { Parser } = require('htmlparser2');
const { mailError } = require('./errors');

// open: elementos abertos ao mesmo tempo no parser (a pilha do htmlparser2 cresce com unshift: milhares de tags sem
// fechar custavam segundos no motor de todas as contas; nenhuma assinatura de verdade chega perto)
const LIMITS = Object.freeze({ input: 512 * 1024, output: 128 * 1024, elements: 3000, depth: 40, images: 10, text: 2000, attr: 300, url: 2000, links: 20, open: 2000 });

const COMMON = ['title', 'dir', 'style'];
const CELL = ['width', 'height', 'align', 'valign', 'bgcolor', 'colspan', 'rowspan', 'nowrap'];
const HEADING = ['align'];
// Elemento permitido → atributos próprios (mais title, dir e style), na ordem em que saem
const ELEMENTS = Object.assign(Object.create(null), {
  table: ['width', 'height', 'border', 'cellpadding', 'cellspacing', 'align', 'bgcolor'],
  caption: ['align'],
  colgroup: ['span', 'width'],
  col: ['span', 'width'],
  thead: ['align', 'valign'],
  tbody: ['align', 'valign'],
  tfoot: ['align', 'valign'],
  tr: ['align', 'valign', 'bgcolor', 'height'],
  td: CELL,
  th: CELL,
  div: ['align'],
  span: [],
  p: ['align'],
  br: [],
  hr: ['width', 'size', 'align', 'noshade', 'color'],
  b: [],
  strong: [],
  i: [],
  em: [],
  u: [],
  s: [],
  strike: [],
  small: [],
  big: [],
  sub: [],
  sup: [],
  font: ['color', 'face', 'size'],
  center: [],
  a: ['href'],
  img: ['src', 'alt', 'width', 'height', 'border', 'align', 'hspace', 'vspace'],
  ul: ['type'],
  ol: ['type', 'start'],
  li: ['value', 'type'],
  dl: [],
  dt: [],
  dd: [],
  h1: HEADING,
  h2: HEADING,
  h3: HEADING,
  h4: HEADING,
  h5: HEADING,
  h6: HEADING,
  blockquote: [],
  pre: [],
  code: [],
});
const VOID = new Set(['br', 'hr', 'img', 'col']);
// Elementos de bloco ou de estrutura que viram outro permitido (o layout continua; a semântica não importa num e-mail)
const RENAME = Object.assign(Object.create(null), {
  section: 'div', article: 'div', header: 'div', footer: 'div', main: 'div', nav: 'div', aside: 'div', figure: 'div',
  figcaption: 'div', address: 'div', details: 'div', summary: 'div', hgroup: 'div',
  mark: 'span', abbr: 'span', acronym: 'span', cite: 'span', q: 'span', time: 'span', kbd: 'span', samp: 'span',
  var: 'span', ins: 'span', del: 'span', label: 'span', tt: 'span', nobr: 'span', dfn: 'span',
});
// Saem com o conteúdo, e em que conta entram nas notas da importação
const DROP = Object.assign(Object.create(null), {
  script: 'scripts', style: 'styles', noscript: 'other', template: 'other', title: 'other', meta: 'other', base: 'other',
  link: 'other', svg: 'other', math: 'other', iframe: 'other', frame: 'other', frameset: 'other', noframes: 'other',
  object: 'other', embed: 'other', applet: 'other', param: 'other', portal: 'other', fencedframe: 'other',
  form: 'forms', input: 'forms', button: 'forms', select: 'forms', textarea: 'forms', option: 'forms',
  optgroup: 'forms', datalist: 'forms', output: 'forms', fieldset: 'forms', legend: 'forms', keygen: 'forms',
  audio: 'other', video: 'other', source: 'other', track: 'other', canvas: 'other', map: 'other', area: 'other',
  xml: 'other', xmp: 'other', plaintext: 'other', noembed: 'other', slot: 'other', dialog: 'other', menu: 'other',
  isindex: 'forms', basefont: 'other', bgsound: 'other', marquee: 'other', listing: 'other', image: 'other',
});
// Blocos para a versão em texto (linha antes e depois)
const TEXT_BLOCK = new Set(['p', 'div', 'table', 'tr', 'caption', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'pre', 'ul', 'ol', 'li', 'hr', 'center', 'dl', 'dt', 'dd']);

// ---------- valores ----------

// Controles de direção (o texto aparece numa ordem e se lê em outra), C0 (fora tab e quebra de linha) e C1
const STRIP_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u200e\u200f\u061c\u202a-\u202e\u2066-\u2069]/g;
const stripText = (s) => s.replace(/\r\n?/g, '\n').replace(STRIP_RE, '');
const escapeText = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\u00a0/g, '&nbsp;');
const escapeAttr = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\u00a0/g, '&nbsp;');
const oneLine = (s, max) => stripText(String(s)).replace(/\s+/g, ' ').trim().slice(0, max);

const NUMBER = /^\d{1,4}$/;
const LENGTH = /^\d{1,4}(?:%|px)?$/i;
const COLOR = /^(?:#[0-9a-f]{3,8}|[a-z]{3,20})$/i;
const ATTR_CHECK = {
  width: (v) => (LENGTH.test(v) ? v.toLowerCase() : null),
  height: (v) => (LENGTH.test(v) ? v.toLowerCase() : null),
  border: (v) => (NUMBER.test(v) ? v : null),
  cellpadding: (v) => (NUMBER.test(v) ? v : null),
  cellspacing: (v) => (NUMBER.test(v) ? v : null),
  hspace: (v) => (NUMBER.test(v) ? v : null),
  vspace: (v) => (NUMBER.test(v) ? v : null),
  colspan: (v) => (NUMBER.test(v) ? v : null),
  rowspan: (v) => (NUMBER.test(v) ? v : null),
  span: (v) => (NUMBER.test(v) ? v : null),
  start: (v) => (NUMBER.test(v) ? v : null),
  value: (v) => (NUMBER.test(v) ? v : null),
  size: (v) => (/^[+-]?\d{1,2}$/.test(v) ? v : null),
  align: (v) => (/^(?:left|right|center|justify|top|middle|bottom|absmiddle|baseline)$/i.test(v) ? v.toLowerCase() : null),
  valign: (v) => (/^(?:top|middle|bottom|baseline)$/i.test(v) ? v.toLowerCase() : null),
  bgcolor: (v) => (COLOR.test(v) ? v : null),
  color: (v) => (COLOR.test(v) ? v : null),
  face: (v) => (/^[\p{L}\p{N} ,'"_-]{1,100}$/u.test(v) ? v : null),
  type: (v) => (/^(?:1|a|A|i|I|disc|circle|square)$/.test(v) ? v : null),
  dir: (v) => (/^(?:ltr|rtl)$/i.test(v) ? v.toLowerCase() : null),
  nowrap: () => '',
  noshade: () => '',
  title: (v) => oneLine(v, LIMITS.attr) || null,
  alt: (v) => oneLine(v, LIMITS.attr),
};

// CSS: só estas propriedades; valor só com letras, dígitos e # % . , ( ) espaço aspas + - _ /, e funções só de cor
const CSS_PROPS = new Set([
  'color', 'background-color', 'background', 'font', 'font-family', 'font-size', 'font-weight', 'font-style', 'font-variant',
  'text-decoration', 'text-align', 'text-indent', 'text-transform', 'line-height', 'letter-spacing', 'word-spacing',
  'white-space', 'vertical-align', 'margin', 'margin-top', 'margin-right', 'margin-bottom', 'margin-left', 'padding',
  'padding-top', 'padding-right', 'padding-bottom', 'padding-left', 'border', 'border-top', 'border-right', 'border-bottom',
  'border-left', 'border-color', 'border-style', 'border-width', 'border-radius', 'border-collapse', 'border-spacing',
  'border-top-color', 'border-right-color', 'border-bottom-color', 'border-left-color', 'border-top-style',
  'border-right-style', 'border-bottom-style', 'border-left-style', 'border-top-width', 'border-right-width',
  'border-bottom-width', 'border-left-width', 'width', 'height', 'min-width', 'max-width', 'min-height', 'max-height',
  'display', 'float', 'list-style-type', 'table-layout', 'text-underline-offset',
]);
const DISPLAY = new Set(['block', 'inline', 'inline-block', 'table', 'table-row', 'table-cell', 'list-item']);
const CSS_VALUE = /^[\p{L}\p{N}#%.,()\s'"+_/-]{1,200}$/u;
const CSS_FUNCTIONS = new Set(['rgb', 'rgba', 'hsl', 'hsla']);
// Valor negativo nestas puxa a assinatura (ou uma imagem dela) para cima do texto da mensagem: sai a declaração
const NO_NEGATIVE = new Set(['margin', 'margin-top', 'margin-right', 'margin-bottom', 'margin-left', 'text-indent', 'letter-spacing', 'word-spacing']);
const NEGATIVE_RE = /(?:^|[\s,(])-\s*[\d.]/;

/** "a:b; c:'x;y'" → ['a:b', " c:'x;y'"] (o ; dentro de aspas ou parênteses não separa). */
function splitDeclarations(text) {
  const out = [];
  let quote = '';
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === quote) quote = '';
    } else if (c === '"' || c === "'") quote = c;
    else if (c === '(') depth++;
    else if (c === ')') depth = Math.max(0, depth - 1);
    else if (c === ';' && !depth) {
      out.push(text.slice(start, i));
      start = i + 1;
    }
  }
  out.push(text.slice(start));
  return out;
}

function cssValueOk(value) {
  if (!CSS_VALUE.test(value)) return false;
  // aspas em pares, parênteses fechados e só funções de cor
  let quote = '';
  let depth = 0;
  for (const c of value) {
    if (quote) {
      if (c === quote) quote = '';
    } else if (c === '"' || c === "'") quote = c;
    else if (c === '(') depth++;
    else if (c === ')' && --depth < 0) return false;
  }
  if (quote || depth) return false;
  for (const m of value.matchAll(/([a-z-]*)\s*\(/gi)) if (!CSS_FUNCTIONS.has(m[1].toLowerCase())) return false;
  return true;
}

/** style="" → propriedades permitidas, uma a uma, sem !important; '' se nada sobra. */
function cleanStyle(raw, { msoNormal = false } = {}) {
  const out = [];
  for (const decl of splitDeclarations(stripText(String(raw)))) {
    const colon = decl.indexOf(':');
    if (colon < 0) continue;
    const prop = decl.slice(0, colon).trim().toLowerCase();
    const value = decl.slice(colon + 1).replace(/!\s*important\s*$/i, '').replace(/\s+/g, ' ').trim();
    if (!CSS_PROPS.has(prop) || !value || !cssValueOk(value)) continue;
    if (NO_NEGATIVE.has(prop) && NEGATIVE_RE.test(value)) continue;
    if (prop === 'display' && !DISPLAY.has(value.toLowerCase())) continue;
    if (prop === 'float' && !/^(?:left|right|none)$/i.test(value)) continue;
    out.push(`${prop}:${value}`);
  }
  // Parágrafo do Outlook: a margem zero vinha do <style> do cabeçalho (que sai); sem ela cada linha ganha um espaço
  if (msoNormal && !out.some((d) => /^margin(?:-|:)/.test(d))) out.unshift('margin:0');
  return out.join(';');
}

/** href → http(s) (normalizado, sem usuário e senha), mailto: ou tel:; senão null. */
function cleanHref(raw) {
  const value = String(raw).replace(/[\t\n\r]/g, '').replace(/^[\u0000-\u0020]+|[\u0000-\u0020]+$/g, '');
  if (!value || value.length > LIMITS.url || STRIP_RE.test(value)) {
    STRIP_RE.lastIndex = 0;
    return null;
  }
  STRIP_RE.lastIndex = 0;
  if (/^https?:\/\//i.test(value)) {
    let url;
    try {
      url = new URL(value);
    } catch {
      return null;
    }
    if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password || !url.hostname) return null;
    return url.href.length <= LIMITS.url ? url.href : null;
  }
  if (/^(?:mailto|tel):[^\s<>"'\\]{1,1000}$/i.test(value)) return value;
  return null;
}

/** Host para a lista de links das notas (só http/https). */
function linkHost(href) {
  try {
    const url = new URL(href);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.hostname.toLowerCase() : null;
  } catch {
    return null;
  }
}

/** src de imagem no modo import → { kind: 'file'|'data'|'https'|'http' } ou null (fora: cid:, javascript:, svg…). */
function imageSource(raw) {
  const src = String(raw).replace(/[\t\n\r]/g, '').trim();
  if (!src || src.length > 1024 * 1024) return null;
  if (/^data:/i.test(src)) return /^data:image\/(?:png|jpe?g|gif|webp)[;,]/i.test(src) ? { kind: 'data', src } : null;
  if (/^https:\/\//i.test(src)) return src.length <= LIMITS.url ? { kind: 'https', src } : null;
  if (/^http:\/\//i.test(src)) return src.length <= LIMITS.url ? { kind: 'http', src } : null;
  if (/^file:/i.test(src)) return src.length <= LIMITS.url ? { kind: 'file', src } : null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(src) || src.startsWith('//')) return null; // cid:, javascript:, outros esquemas
  return src.length <= LIMITS.url ? { kind: 'file', src } : null;
}

// ---------- uma passada ----------

function pass(input, { mode, images }) {
  const out = [];
  let bytes = 0;
  const emit = (s) => {
    out.push(s);
    bytes += s.length;
  };
  const stack = [];
  let dropDepth = 0;
  let depth = 0;
  let elements = 0;
  let linkDepth = 0;
  let preDepth = 0;
  const refs = [];
  const refByKey = new Map();
  const links = new Set();
  const removed = { scripts: 0, forms: 0, handlers: 0, styles: 0, other: 0, images: 0, limits: 0 };
  // versão em texto: pedaços; '\n' marca quebra
  const text = [];
  const rows = []; // células já vistas em cada <tr> aberto
  const block = () => text.push('\u0002'); // fronteira de bloco: várias seguidas viram uma quebra só

  const parser = new Parser(
    {
      onopentag(rawName, attribs) {
        const entry = { name: rawName, emit: false, drop: false, link: null, pre: false, row: false };
        stack.push(entry);
        if (stack.length > LIMITS.open) throw mailError('invalid', 'Este arquivo HTML tem marcações demais sem fechar.');
        if (dropDepth) {
          entry.drop = true;
          dropDepth++;
          return;
        }
        // contagem dos atributos de evento (mesmo nos que saem inteiros, para as notas dizerem o que havia)
        for (const key of Object.keys(attribs)) if (key.startsWith('on')) removed.handlers++;
        const name = rawName.includes(':') ? rawName : RENAME[rawName] || rawName;
        let reason = DROP[name];
        if (name.includes(':')) reason = /^v:/.test(name) ? 'other' : null; // VML sai; o resto do Office (o:p…) só perde a tag
        if (reason) {
          if (name === 'link' && /\bstylesheet\b/i.test(attribs.rel || '')) reason = 'styles';
          removed[reason]++;
          entry.drop = true;
          dropDepth = 1;
          return;
        }
        if (TEXT_BLOCK.has(name)) block();
        if (name === 'br') text.push('\n');
        if (name === 'li') text.push('- ');
        if (name === 'tr') {
          rows.push(0);
          entry.row = true;
        }
        if ((name === 'td' || name === 'th') && rows.length) {
          if (rows[rows.length - 1]++ > 0) text.push(' ');
        }
        const own = ELEMENTS[name];
        if (!own) return; // desconhecido: só a tag sai
        if (name === 'a' && linkDepth) return; // link dentro de link: só o de fora
        if (depth >= LIMITS.depth || elements >= LIMITS.elements) {
          removed.limits++;
          return;
        }
        let attrs = '';
        for (const key of [...own, ...COMMON]) {
          if (!Object.prototype.hasOwnProperty.call(attribs, key)) continue;
          const raw = attribs[key];
          let value = null;
          if (key === 'style') value = cleanStyle(raw, { msoNormal: name === 'p' && /(?:^|\s)MsoNormal(?:\s|$)/.test(attribs.class || '') }) || null;
          else if (key === 'href') {
            value = cleanHref(raw);
            if (!value && /^\s*(?:javascript|vbscript|data):/i.test(raw)) removed.scripts++;
          } else if (key === 'src') value = null; // a imagem é tratada abaixo
          else if (ATTR_CHECK[key]) value = ATTR_CHECK[key](stripText(String(raw)).trim());
          if (value == null) continue;
          attrs += value === '' && (key === 'nowrap' || key === 'noshade') ? ` ${key}=""` : ` ${key}="${escapeAttr(value)}"`;
        }
        // Parágrafo do Outlook sem style: a margem zero entra mesmo assim
        if (name === 'p' && !Object.prototype.hasOwnProperty.call(attribs, 'style') && /(?:^|\s)MsoNormal(?:\s|$)/.test(attribs.class || '')) attrs += ' style="margin:0"';
        if (name === 'img') {
          const src = imageSrc(attribs.src);
          if (!src) return;
          attrs = ` src="${escapeAttr(src)}"${attrs}`;
        }
        if (name === 'a') {
          // link sem destino aceito (javascript:, com usuário e senha…) perde só a tag
          const href = Object.prototype.hasOwnProperty.call(attribs, 'href') ? cleanHref(attribs.href) : null;
          if (!href) return;
          entry.link = { href, at: text.length };
          const host = linkHost(href);
          if (host && links.size < LIMITS.links) links.add(host);
          linkDepth++;
        }
        if (name === 'pre') {
          preDepth++;
          entry.pre = true;
        }
        entry.emit = name;
        elements++;
        if (!VOID.has(name)) depth++;
        emit(`<${name}${attrs}>`);
      },
      ontext(raw) {
        if (dropDepth || !raw) return;
        const value = stripText(raw);
        if (!value) return;
        emit(escapeText(value));
        text.push(preDepth ? value.replace(/\n/g, '\u0001') : value.replace(/\s+/g, ' '));
      },
      onclosetag() {
        const entry = stack.pop();
        if (!entry) return;
        if (entry.drop) {
          dropDepth--;
          return;
        }
        const name = entry.name.includes(':') ? entry.name : RENAME[entry.name] || entry.name;
        if (entry.row) rows.pop();
        if (entry.emit && !VOID.has(entry.emit)) {
          depth--;
          emit(`</${entry.emit}>`);
        }
        if (entry.pre) preDepth--;
        if (entry.link) {
          linkDepth--;
          const href = entry.link.href;
          if (href) {
            const shown = text.slice(entry.link.at).join('').replace(/\s+/g, '');
            const label = /^mailto:/i.test(href) ? href.slice(7).split('?')[0] : /^tel:/i.test(href) ? href.slice(4) : href;
            const bare = label.replace(/^https?:\/\//i, '').replace(/\/$/, '');
            if (!shown.toLowerCase().includes(bare.toLowerCase())) text.push(shown ? ` <${label}>` : label);
          }
        }
        if (TEXT_BLOCK.has(name)) block();
      },
    },
    { decodeEntities: true, lowerCaseTags: true, lowerCaseAttributeNames: true, recognizeSelfClosing: false, xmlMode: false },
  );

  function imageSrc(raw) {
    if (raw == null) {
      removed.images++;
      return null;
    }
    if (mode === 'stored') {
      const m = /^cid:sig-([1-9]|10)$/.exec(String(raw).trim());
      if (!m || (images && !images.includes(Number(m[1])))) {
        removed.images++;
        return null;
      }
      return `cid:sig-${m[1]}`;
    }
    const found = imageSource(raw);
    if (!found) {
      removed.images++;
      return null;
    }
    let ref = refByKey.get(found.src);
    if (!ref) {
      if (refs.length >= LIMITS.images) {
        removed.images++;
        return null;
      }
      ref = { n: refs.length + 1, kind: found.kind, src: found.src };
      refs.push(ref);
      refByKey.set(found.src, ref);
    }
    return `cid:sig-${ref.n}`;
  }

  parser.write(input);
  parser.end();
  return { html: out.join(''), bytes, text: textVersion(text), refs, links: [...links], removed, elements };
}

/**
 * Fronteiras de bloco (\u0002) → quebra de linha: as seguidas (só espaço ou tab entre elas) viram uma, e o espaço e uma
 * quebra logo antes saem — o mesmo que /\n?[ \t]*\u0002(?:[ \t]*\u0002)*\/g → '\n', em tempo linear (a expressão era
 * quadrática numa linha longa de espaços: um <pre> de 80 mil espaços levava 15 s).
 */
function blockBreaks(s) {
  const out = [];
  let start = 0;
  for (;;) {
    const j = s.indexOf('\u0002', start);
    if (j < 0) break;
    let e = j;
    while (e > start && (s[e - 1] === ' ' || s[e - 1] === '\t')) e--;
    if (e > start && s[e - 1] === '\n') e--;
    out.push(s.slice(start, e), '\n');
    let k = j + 1;
    for (;;) {
      let m = k;
      while (m < s.length && (s[m] === ' ' || s[m] === '\t')) m++;
      if (m < s.length && s[m] === '\u0002') k = m + 1;
      else break;
    }
    start = k;
  }
  out.push(s.slice(start));
  return out.join('');
}

/**
 * Pedaços da versão em texto → linhas limpas, no máximo uma linha em branco seguida, até 2000. Fronteiras de bloco
 * seguidas (</p><p>, </td></tr>…) viram uma quebra; um <br> no fim do bloco é engolido por ela, como na tela.
 */
function textVersion(parts) {
  const lines = blockBreaks(parts.join(''))
    .split('\n')
    .map((line) => (line.includes('\u0001') ? line.replace(/\u00a0/g, ' ').trimEnd() : line.replace(/[\s\u00a0]+/g, ' ').trim()));
  const joined = lines.join('\n').replace(/\u0001/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return joined.length > LIMITS.text ? joined.slice(0, LIMITS.text).replace(/\s+\S*$/, '') : joined;
}

/**
 * HTML da assinatura → { html, text, refs: [{ n, kind: 'file'|'data'|'https'|'http', src }], links: [host],
 * removed: { scripts, forms, handlers, styles, other, images, limits } }.
 *   mode 'import': cada src aceito vira cid:sig-N (N de 1 a 10, um por src distinto), na ordem em que aparece.
 *   mode 'stored': só cid:sig-N passa (e, com images, só os N da lista).
 * Erros: 'invalid' (não é texto), 'too-large' (entrada acima de 512 KB ou saída acima de 128 KB).
 */
function clean(input, { mode = 'import', images = null } = {}) {
  if (typeof input !== 'string') throw mailError('invalid', 'Assinatura inválida.');
  if (input.length > LIMITS.input || Buffer.byteLength(input) > LIMITS.input) throw mailError('too-large', 'O arquivo HTML passa de 512 KB.');
  const keep = Array.isArray(images) ? images.filter((n) => Number.isInteger(n) && n >= 1 && n <= LIMITS.images) : null;
  const first = pass(input, { mode: mode === 'stored' ? 'stored' : 'import', images: keep });
  let current = first;
  // Até ficar estável (no máximo 6 voltas; na prática 1 ou 2): idempotente por construção
  for (let round = 0; ; round++) {
    const next = pass(current.html, { mode: 'stored', images: null });
    if (next.html === current.html) {
      current = next;
      break;
    }
    if (round >= 5) throw mailError('invalid', 'Não deu para limpar esta assinatura.');
    current = next;
  }
  const html = current.html;
  if (Buffer.byteLength(html) > LIMITS.output) throw mailError('too-large', 'A assinatura passa de 128 KB depois da limpeza.');
  const used = new Set(Array.from(html.matchAll(/src="cid:sig-(\d+)"/g), (m) => Number(m[1])));
  const refs = mode === 'stored' ? [] : first.refs.filter((r) => used.has(r.n));
  return { html, text: current.text, refs, links: first.links, removed: first.removed, elements: current.elements, used: [...used].sort((a, b) => a - b) };
}

/** A assinatura guardada ainda é a mesma depois de limpa de novo? (o envio confere antes de pôr no e-mail) */
function isClean(html) {
  try {
    return clean(html, { mode: 'stored' }).html === html;
  } catch {
    return false;
  }
}

/** Há algo visível? (texto que não é espaço, ou uma imagem) */
const hasContent = (result) => !!result && (/\S/.test(result.text) || result.used.length > 0);

module.exports = { clean, isClean, hasContent, cleanStyle, cleanHref, imageSource, LIMITS };
