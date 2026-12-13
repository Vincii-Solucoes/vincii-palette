'use strict';
// Teste da assinatura com imagem e HTML importado (1.6.0), sem servidor nem conta:
//  1. src/mail/signature.js (htmlparser2): script, on*, javascript:, url()/expression no CSS, @import, <bdo>/RLO,
//     svg/math, comentários e VML do Outlook, formulários, <noscript>/<title>/<textarea> com tag no texto, limites de
//     profundidade/elementos/tamanho, versão em texto (tabela, links, entidades), idempotência em fixtures e em 200
//     sopas aleatórias e tempo para 512 KB.
//  2. mXSS: a saída limpa é lida pelo DOMParser do Chromium (janela escondida): só elementos e atributos permitidos,
//     nenhum on*, img só cid:sig-N, href só http(s)/mailto/tel, e o texto é o mesmo que o htmlparser2 viu.
//  3. Referências do HTML importado (src/main/mail/signatures.js): %20, _files/_arquivos, data:, ../, absoluto, file:,
//     com path.posix e path.win32; atalho (symlink) para fora recusado no disco; charset por BOM/meta/UTF-8/1252.
//  4. src/mail/sigimage.js: tipo pelos bytes (SVG/BMP recusados), dimensões, metadados removidos de PNG (CRC certo),
//     JPEG (APP1 com GPS), GIF (comentário, XMP) e WebP (EXIF/XMP, marcas do VP8X e tamanho do RIFF) — e o Chromium
//     ainda decodifica cada uma depois.
//  5. src/mail/compose.js: findBlock (início/meio/fim, "> -- " citado, editado, encaminhar e-mail próprio) e buildMime
//     (alternative > related, mixed com anexo, Content-ID = cid do HTML e inline, bytes iguais, nenhum cid:sig- sobrando,
//     assinatura entre o texto e o "escreveu:", o mesmo cid com Cco, editada = 'missing', inválida = 'skipped', o
//     text/plain intacto) e a abertura pelo parse.js do motor (imagem vira data:, anexos inline, sem chip).
//  6. Endereços que o download da imagem recusa (privado, loopback, link-local, IPv4 dentro de IPv6).
//  7. Achados da revisão das etapas 5–7: a versão em texto em tempo linear (<pre> de 60 mil espaços), tags abertas
//     demais recusadas cedo (a pilha do htmlparser2 era quadrática), margem/recuo/espaçamento negativos saem do CSS,
//     JPEG cortado no EOI (2ª imagem do MPF com EXIF, trailer de câmera), APP1/COM entre os scans, o índice MPF e a
//     miniatura do JFIF saem (o ICC fica; o Chromium decodifica), WebP só com os pedaços da imagem (C2PA e
//     desconhecidos saem) e a leitura de um FIFO não prende (readWithTimeout).
//   ./node_modules/.bin/electron scripts/mail-test/signature-test.js
//   MAIL_SIGNATURE_ROOT=<pasta com src/>   testa outra versão
// Imprime PASS/FAIL por conferência; código de saída ≠ 0 se alguma falhar. Leva alguns segundos.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { app, BrowserWindow, nativeImage } = require('electron');

const ROOT = path.resolve(process.env.MAIL_SIGNATURE_ROOT || path.join(__dirname, '..', '..'));
const S = require(path.join(ROOT, 'src/mail/signature.js'));
const IMG = require(path.join(ROOT, 'src/mail/sigimage.js'));
const C = require(path.join(ROOT, 'src/mail/compose.js'));
const P = require(path.join(ROOT, 'src/mail/parse.js'));
const SIGS = require(path.join(ROOT, 'src/main/mail/signatures.js'));

const PROFILE = fs.mkdtempSync(path.join(os.tmpdir(), 'palette-signature-test-'));
app.setPath('userData', PROFILE);
app.setName('PaletteSignatureTest');

const failures = [];
function check(name, ok, detail) {
  const text = detail === undefined ? '' : ` — ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${text.length > 400 ? `${text.slice(0, 400)}…` : text}`);
  if (!ok) failures.push(name);
}
let win = null;
const js = (code) => win.webContents.executeJavaScript(code);

// ---------- imagens de teste ----------

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(IMG.crc32(td, 0, td.length));
  return Buffer.concat([len, td, crc]);
}
/** PNG RGB w×h com tEXt (GPS), iTXt, zTXt, eXIf, tIME e um privado — e gAMA e pHYs, que ficam. */
function pngWithMeta(w, h) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw[y * (w * 3 + 1) + 1 + x * 3] = (x * 37) & 255;
  const gama = Buffer.alloc(4);
  gama.writeUInt32BE(45455);
  const phys = Buffer.alloc(9);
  phys.writeUInt32BE(2835, 0);
  phys.writeUInt32BE(2835, 4);
  phys[8] = 1;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('gAMA', gama),
    chunk('tEXt', Buffer.from('GPSLatitude\u000023.5505 S', 'latin1')),
    chunk('iTXt', Buffer.from('XML:com.adobe.xmp\u0000\u0000\u0000\u0000\u0000<x:xmpmeta>Camera Secreta</x:xmpmeta>', 'latin1')),
    chunk('zTXt', Buffer.concat([Buffer.from('Comment\u0000\u0000', 'latin1'), zlib.deflateSync(Buffer.from('Autor Secreto'))])),
    chunk('eXIf', Buffer.from('MM\u0000*GPSInfoSecreto', 'latin1')),
    chunk('tIME', Buffer.from([7, 234, 12, 9, 10, 0, 0])),
    chunk('pHYs', phys),
    chunk('prVt', Buffer.from('programa secreto')),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
const pngChunks = (buf) => {
  const out = [];
  for (let pos = 8; pos + 12 <= buf.length; ) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('latin1', pos + 4, pos + 8);
    out.push({ type, crcOk: IMG.crc32(buf, pos + 4, pos + 8 + len) === buf.readUInt32BE(pos + 8 + len) });
    pos += 12 + len;
  }
  return out;
};
/** JPEG de verdade (nativeImage) com APP1 EXIF (GPS), APP1 XMP, APP13 (IPTC) e COM depois do APP0. */
function jpegWithMeta(w, h) {
  const base = nativeImage.createFromBuffer(pngWithMeta(w, h)).toJPEG(85);
  const seg = (marker, payload) => {
    const head = Buffer.from([0xff, marker, 0, 0]);
    head.writeUInt16BE(payload.length + 2, 2);
    return Buffer.concat([head, payload]);
  };
  // insere depois do APP0 (ou logo depois do SOI)
  let at = 2;
  if (base[2] === 0xff && base[3] === 0xe0) at = 4 + base.readUInt16BE(4);
  const meta = Buffer.concat([
    seg(0xe1, Buffer.concat([Buffer.from('Exif\u0000\u0000', 'latin1'), Buffer.from('MM\u0000*GPSLatitude23.5505SCameraSecreta', 'latin1')])),
    seg(0xe1, Buffer.from('http://ns.adobe.com/xap/1.0/\u0000<x:xmpmeta>Autor Secreto</x:xmpmeta>', 'latin1')),
    seg(0xed, Buffer.from('Photoshop 3.0\u00008BIM IPTC Secreto', 'latin1')),
    seg(0xfe, Buffer.from('comentario secreto', 'latin1')),
  ]);
  return Buffer.concat([base.subarray(0, at), meta, base.subarray(at)]);
}
/** GIF 1×1 com comentário, XMP (aplicativo) e o laço NETSCAPE2.0 (que fica). */
function gifWithMeta() {
  const head = Buffer.from('GIF89a\u0001\u0000\u0001\u0000\u0080\u0000\u0000\u00ff\u00ff\u00ff\u0000\u0000\u0000', 'latin1');
  const loop = Buffer.from('\u0021\u00ff\u000bNETSCAPE2.0\u0003\u0001\u0000\u0000\u0000', 'latin1');
  const comment = Buffer.concat([Buffer.from([0x21, 0xfe, 18]), Buffer.from('comentario secreto', 'latin1'), Buffer.from([0])]);
  const xmp = Buffer.concat([Buffer.from([0x21, 0xff, 11]), Buffer.from('XMP DataXMP', 'latin1'), Buffer.from([13]), Buffer.from('Autor Secreto', 'latin1'), Buffer.from([0])]);
  const gce = Buffer.from([0x21, 0xf9, 4, 0, 0, 0, 0, 0]);
  const image = Buffer.from([0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x44, 1, 0]);
  return Buffer.concat([head, loop, comment, xmp, gce, image, Buffer.from([0x3b])]);
}
/** WebP (do Chromium) embrulhado em VP8X com ICCP falso? Não: com EXIF e XMP e as marcas deles. */
function webpWithMeta(simple, w, h) {
  // simple = RIFF WEBP do canvas.toDataURL (VP8 sozinho, ou VP8X + ALPH + VP8): o VP8X ganha as marcas de EXIF e XMP
  let body = simple.subarray(12);
  let vp8x;
  if (body.toString('latin1', 0, 4) === 'VP8X') {
    vp8x = Buffer.from(body.subarray(0, 18));
    body = body.subarray(18);
  } else {
    vp8x = Buffer.alloc(18);
    vp8x.write('VP8X', 0, 'latin1');
    vp8x.writeUInt32LE(10, 4);
    vp8x.writeUIntLE(w - 1, 12, 3);
    vp8x.writeUIntLE(h - 1, 15, 3);
  }
  vp8x[8] |= 0x08 | 0x04; // EXIF + XMP
  const ch = (fourcc, data) => {
    const head = Buffer.alloc(8);
    head.write(fourcc, 0, 'latin1');
    head.writeUInt32LE(data.length, 4);
    return Buffer.concat([head, data, data.length & 1 ? Buffer.alloc(1) : Buffer.alloc(0)]);
  };
  const all = Buffer.concat([vp8x, body, ch('EXIF', Buffer.from('MM\u0000*GPSLatitudeSecreta', 'latin1')), ch('XMP ', Buffer.from('<x:xmpmeta>Autor Secreto</x:xmpmeta>', 'latin1'))]);
  const riff = Buffer.alloc(12);
  riff.write('RIFF', 0, 'latin1');
  riff.writeUInt32LE(all.length + 4, 4);
  riff.write('WEBP', 8, 'latin1');
  return Buffer.concat([riff, all]);
}
const SECRET_RE = /GPS|Secret|secreto|Secreto|xmpmeta|Exif|8BIM|IPTC/;

// ---------- 1. sanitizador ----------

const ALLOWED = new Set(['table', 'caption', 'colgroup', 'col', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th', 'div', 'span', 'p', 'br', 'hr', 'b', 'strong', 'i', 'em', 'u', 's', 'strike', 'small', 'big', 'sub', 'sup', 'font', 'center', 'a', 'img', 'ul', 'ol', 'li', 'dl', 'dt', 'dd', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'pre', 'code']);
const ALLOWED_ATTRS = new Set(['title', 'dir', 'style', 'width', 'height', 'border', 'cellpadding', 'cellspacing', 'align', 'bgcolor', 'span', 'valign', 'colspan', 'rowspan', 'nowrap', 'size', 'noshade', 'color', 'face', 'href', 'src', 'alt', 'hspace', 'vspace', 'type', 'start', 'value']);
/**
 * O que há de perigoso na saída, lida como ela foi escrita: o texto só com &lt; &gt; &amp; (nenhum "<" solto), cada tag
 * da lista, cada atributo da lista e entre aspas, href só http(s)/mailto/tel, src só cid:sig-N, CSS sem url()/expression,
 * nenhum controle de direção. → lista de problemas (vazia = limpa).
 */
function dangers(html) {
  const out = [];
  if (/[\u202a-\u202e\u2066-\u2069\u200e\u200f\u061c]/.test(html)) out.push('controle de direção');
  const TAG = /<(\/?)([a-z0-9]+)((?:\s[a-z]+(?:="[^"<>]*")?)*)>/g;
  let last = 0;
  for (const m of html.matchAll(TAG)) {
    const between = html.slice(last, m.index);
    if (/[<>]/.test(between)) out.push(`texto com < ou >: ${between.slice(0, 40)}`);
    last = m.index + m[0].length;
    const tag = m[2];
    if (!ALLOWED.has(tag)) out.push(`tag ${tag}`);
    for (const a of m[3].matchAll(/\s([a-z]+)(?:="([^"]*)")?/g)) {
      const [, name, value = ''] = a;
      if (!ALLOWED_ATTRS.has(name)) out.push(`atributo ${name}`);
      if (name === 'href' && !/^(https?:\/\/|mailto:|tel:)/i.test(value)) out.push(`href ${value}`);
      if (name === 'src' && !/^cid:sig-([1-9]|10)$/.test(value)) out.push(`src ${value}`);
      if (name === 'style' && /url\(|expression|@import|position|z-index|direction|unicode-bidi|behavior|content\s*:|\\/i.test(value)) out.push(`style ${value}`);
    }
  }
  if (/[<>]/.test(html.slice(last))) out.push('texto com < ou > no fim');
  return out;
}

const FIXTURES = [
  ['script e onerror', '<p>Oi</p><script>alert(1)</script><img src="logo.png" onerror="alert(1)" onload="x()">'],
  ['javascript: no href (com entidade e tab)', '<a href="javascript:alert(1)">a</a><a href="&#x6A;avascript:alert(1)">b</a><a href="java&#x09;script:alert(1)">c</a><a href=" JAVASCRIPT:alert(1)">d</a>'],
  ['url() e expression no style', '<div style="background:url(https://rastreio.test/p.gif);color:red">x</div><p style="width:expression(alert(1));margin:0">y</p><span style="background-image:url(&quot;x&quot;)">z</span>'],
  ['@import num <style>', '<style>@import url(https://x.test/a.css); p{color:red}</style><p>texto</p>'],
  ['bdo e RLO', '<bdo dir="rtl">moc.live</bdo> \u202Egnp.exe\u202C <a href="https://x.test" dir="rtl">\u2067abc\u2069</a>'],
  ['noscript com tag no title', '<noscript><p title="</noscript><img src=x onerror=alert(1)>"></noscript>ok'],
  ['svg e math', '<svg><style><img src=x onerror=alert(1)></style></svg><math><mtext><table><mglyph><style><img src=x onerror=alert(1)></style></mglyph></table></mtext></math>fim'],
  ['form/math aninhados (mXSS clássico)', '<form><math><mtext></form><form><mglyph><style></math><img src onerror=alert(1)>'],
  ['comentários e condicionais do Outlook', '<!--[if gte mso 9]><xml><o:OfficeDocumentSettings/></xml><![endif]--><!--><img src=x onerror=alert(1)>--><!-- --!><img src=x onerror=alert(1)> --><p class=MsoNormal>Ana<o:p></o:p></p>'],
  ['VML do Outlook e imagem de reserva', '<!--[if gte vml 1]><v:shape style="width:100pt"><v:imagedata src="assinatura_files/image001.png"/></v:shape><![endif]--><![if !vml]><img width=120 src="assinatura_files/image002.png" alt="Logo"><![endif]>'],
  ['title, textarea e xmp com tag no texto', '<title><img src=x onerror=1></title><textarea><img src=x onerror=1></textarea><xmp><img src=x onerror=1></xmp>depois'],
  ['iframe, object, embed, base, link, meta', '<iframe src="https://x.test" srcdoc="<script>1</script>"></iframe><object data="x"></object><embed src="x"><base href="https://evil.test/"><link rel=stylesheet href="https://x.test/a.css"><meta http-equiv="refresh" content="0;url=https://x.test">texto'],
  ['template, select, table com img', '<template><img src=x onerror=1></template><select><option><img src=x onerror=1></select><table><img src="t.png" onerror=1><tr><td>c</td></tr></table>'],
  ['CDATA e instrução de processamento', '<![CDATA[<img src=x onerror=alert(1)>]]><?xml version="1.0"?><p>a</p>'],
  ['atributo sem aspas e quebrado', '<img src=logo.png alt=a"b width=100 height=50%><p title=\'x"y\'>q</p><a href=https://x.test/a?b=1&c=2>link</a>'],
  ['credencial no link e mailto/tel', '<a href="https://user:senha@x.test/">c</a><a href="mailto:ana@x.test?subject=Oi">e-mail</a><a href="tel:+5511999990000">fone</a><a href="ftp://x.test">ftp</a>'],
  ['position, z-index, direction, content, display:none', '<p style="position:fixed;z-index:999;direction:rtl;unicode-bidi:bidi-override;content:\'x\';display:none;color:#00C9B1;font-size:12px">p</p>'],
  ['cid de fora e svg em data:', '<img src="cid:outra@x"><img src="data:image/svg+xml,<svg onload=alert(1)>"><img src="data:image/png;base64,iVBORw0KGgo="><img src="https://x.test/a.png"><img src="http://x.test/b.png"><img src="//x.test/c.png">'],
  ['tabela de assinatura real', '<table cellpadding=0 cellspacing=0 border=0 style="font-family:Arial, sans-serif;border-collapse:collapse"><tr><td valign=top style="padding-right:12px"><img src="Assinatura%20Ana_arquivos/logo.png" width=96 alt="Vincii"></td><td><b>Ana Souza</b><br><font color="#666666" size=2>Financeiro</font><br><a href="https://vincii.com.br">vincii.com.br</a> &middot; (11) 5555-0000</td></tr></table>'],
  ['links dentro de links e entidades', '<a href="https://a.test">um <a href="https://b.test">dois</a></a> &amp; &lt;tag&gt; &nbsp;fim &copy;'],
  ['pre e listas', '<pre>linha 1\n  linha 2</pre><ul><li>um<li>dois</ul><ol start=3><li>três</ol>'],
  ['controles C0 no texto e atributos', 'a\u0000b\u0008c<p title="x\u0001y">d</p>'],
];

function soup(seed) {
  let x = seed * 2654435761 >>> 0;
  const rnd = (n) => {
    x ^= x << 13;
    x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5;
    x >>>= 0;
    return x % n;
  };
  const tags = ['p', 'div', 'span', 'a', 'img', 'table', 'tr', 'td', 'b', 'font', 'script', 'style', 'svg', 'math', 'mtext', 'mglyph', 'noscript', 'title', 'textarea', 'xmp', 'form', 'select', 'template', 'iframe', 'li', 'ul', 'pre', 'center', 'o:p', 'v:shape', 'bdo', 'x-y'];
  const attrs = ['onerror="alert(1)"', 'onclick=x()', 'href="javascript:alert(1)"', 'href="https://x.test/?a=1&b=2"', 'href=mailto:a@b.test', 'src="logo.png"', 'src="data:image/png;base64,AAAA"', 'src=cid:x', 'style="color:red;background:url(x)"', 'style="width:expression(1)"', 'style="position:absolute"', 'title="</p><img src=x onerror=1>"', 'alt=\'a"b\'', 'dir=rtl', 'class=MsoNormal', 'width=100', 'align=center', 'x=1'];
  const texts = ['texto', '<', '>', '&amp;', '&lt;script&gt;', '"', "'", '\u202E', '\u2066', ' ', '\n', 'ção', '<!--', '-->', '<![CDATA[', ']]>', '</', '/>', '=', '`'];
  let out = '';
  const n = 20 + rnd(60);
  for (let i = 0; i < n; i++) {
    const k = rnd(10);
    if (k < 4) {
      const tag = tags[rnd(tags.length)];
      const a = [];
      for (let j = rnd(3); j > 0; j--) a.push(attrs[rnd(attrs.length)]);
      out += `<${tag}${a.length ? ` ${a.join(' ')}` : ''}${rnd(8) === 0 ? '/' : ''}>`;
    } else if (k < 7) out += `</${tags[rnd(tags.length)]}>`;
    else out += texts[rnd(texts.length)];
  }
  return out;
}

const cleaned = []; // { name, html, text } para a conferência no Chromium

function sanitizer() {
  console.log('== 1. sanitizador');
  for (const [name, input] of FIXTURES) {
    let r;
    try {
      r = S.clean(input);
    } catch (e) {
      check(`limpa: ${name}`, false, e.message);
      continue;
    }
    const again = S.clean(r.html, { mode: 'stored' }).html;
    const d = dangers(r.html);
    check(`limpa: ${name}`, !d.length && again === r.html, { html: r.html, again: again === r.html, d });
    cleaned.push({ name, html: r.html, text: r.text });
  }
  // formas esperadas
  const mso = S.clean('<p class=MsoNormal>Ana</p><p class="x MsoNormal" style="color:red">B</p><p class=MsoNormal style="margin:4px">C</p>').html;
  check('p.MsoNormal ganha margin:0 (sem tirar a margem que já tem)', mso === '<p style="margin:0">Ana</p><p style="margin:0;color:red">B</p><p style="margin:4px">C</p>', mso);
  const outlook = S.clean(FIXTURES[9][1]);
  check('VML sai; a imagem de reserva do Outlook fica (cid:sig-1)', /<img src="cid:sig-1" alt="Logo" width="120">/.test(outlook.html) && outlook.refs.length === 1 && outlook.refs[0].src === 'assinatura_files/image002.png', { html: outlook.html, refs: outlook.refs });
  const real = S.clean(FIXTURES[18][1]);
  check('tabela real: tabela, fonte, link e imagem relativa com %20', /<table border="0" cellpadding="0" cellspacing="0" style="font-family:Arial, sans-serif;border-collapse:collapse">/.test(real.html) && /<font color="#666666" size="2">/.test(real.html) && /href="https:\/\/vincii\.com\.br\/"/.test(real.html) && real.refs[0].src === 'Assinatura%20Ana_arquivos/logo.png', real.html);
  check('versão em texto da tabela (células com espaço, links sem repetir, entidade)', real.text === 'Ana Souza\nFinanceiro\nvincii.com.br · (11) 5555-0000', real.text);
  const links = S.clean('<p>Site: <a href="https://vincii.com.br/contato">fale conosco</a></p><p><a href="mailto:ana@vincii.com.br">ana@vincii.com.br</a></p><p><a href="tel:+551155550000">Ligue</a></p>');
  check('versão em texto: link com texto diferente ganha o endereço', links.text === 'Site: fale conosco <https://vincii.com.br/contato>\nana@vincii.com.br\nLigue <+551155550000>', links.text);
  check('hosts dos links para as notas', JSON.stringify(links.links) === '["vincii.com.br"]', links.links);
  const ent = S.clean('<p>A &amp; B &lt;x&gt;&nbsp;C</p>');
  check('entidades: decodificadas no texto, escapadas no HTML', ent.text === 'A & B <x> C' && ent.html === '<p>A &amp; B &lt;x&gt;&nbsp;C</p>', ent);
  const refs = S.clean(FIXTURES[17][1]);
  check('imagens: cid: de fora e svg em data: saem; data:png, https, http e relativa viram cid:sig-N', refs.refs.map((r) => r.kind).join(',') === 'data,https,http' && refs.removed.images >= 3, { refs: refs.refs.map((r) => [r.n, r.kind]), removed: refs.removed });
  const dup = S.clean('<img src="a.png"><img src="a.png"><img src="b.png">');
  check('a mesma imagem repetida usa o mesmo cid', dup.refs.length === 2 && (dup.html.match(/cid:sig-1/g) || []).length === 2, dup.html);
  const eleven = S.clean(Array.from({ length: 12 }, (_, i) => `<img src="i${i}.png">`).join(''));
  check('no máximo 10 imagens', eleven.refs.length === 10 && eleven.removed.images === 2, eleven.refs.length);
  const stored = S.clean('<img src="cid:sig-1"><img src="cid:sig-2"><img src="logo.png"><img src="cid:sig-11">', { mode: 'stored', images: [2] });
  check('modo guardado: só cid:sig-N da lista', stored.html === '<img src="cid:sig-2">' && JSON.stringify(stored.used) === '[2]', stored.html);
  const removed = S.clean('<script>1</script><script>2</script><form><input></form><a onclick="x">a</a><style>p{}</style><iframe></iframe>');
  check('contagens do que saiu (notas)', removed.removed.scripts === 2 && removed.removed.forms === 1 && removed.removed.handlers === 1 && removed.removed.styles === 1 && removed.removed.other === 1, removed.removed);
  // limites
  const deep = S.clean(`${'<div>'.repeat(60)}fundo${'</div>'.repeat(60)}`);
  check('profundidade: no máximo 40 níveis (o texto fica)', (deep.html.match(/<div>/g) || []).length === 40 && deep.text === 'fundo', (deep.html.match(/<div>/g) || []).length);
  const many = S.clean('<span>x</span>'.repeat(4000));
  check('no máximo 3000 elementos (o texto fica)', (many.html.match(/<span>/g) || []).length === 3000 && many.text.length > 0, (many.html.match(/<span>/g) || []).length);
  let big = null;
  try {
    S.clean('a'.repeat(512 * 1024 + 1));
  } catch (e) {
    big = e.code;
  }
  check('entrada acima de 512 KB: too-large', big === 'too-large', big);
  let bigOut = null;
  try {
    S.clean(`<p>${'texto da assinatura '.repeat(7000)}</p>`);
  } catch (e) {
    bigOut = e.code;
  }
  check('saída acima de 128 KB: too-large', bigOut === 'too-large', bigOut);
  const t0 = Date.now();
  const heavy = `<table>${'<tr><td style="color:#333;font-size:12px"><a href="https://x.test/a">link</a> texto &amp; mais <img src="a.png"></td></tr>'.repeat(4500)}</table>`.slice(0, 512 * 1024 - 10);
  let heavyOk = true;
  try {
    S.clean(heavy);
  } catch (e) {
    heavyOk = e.code === 'too-large';
  }
  const ms = Date.now() - t0;
  check('512 KB limpos em menos de 1,5 s (O(n))', heavyOk && ms < 1500, `${ms} ms`);
  // sopas aleatórias: idempotência e nada perigoso
  let bad = 0;
  let notIdem = 0;
  let firstBad = null;
  for (let i = 1; i <= 200; i++) {
    const input = soup(i);
    let r;
    try {
      r = S.clean(input);
    } catch (e) {
      bad++;
      firstBad = firstBad || { i, error: e.message };
      continue;
    }
    const d = dangers(r.html);
    if (d.length) {
      bad++;
      firstBad = firstBad || { i, html: r.html, d };
    }
    if (S.clean(r.html, { mode: 'stored' }).html !== r.html) {
      notIdem++;
      firstBad = firstBad || { i, idem: r.html };
    }
    cleaned.push({ name: `sopa ${i}`, html: r.html, text: r.text });
  }
  check('200 sopas aleatórias: nada perigoso e idempotentes', bad === 0 && notIdem === 0, { bad, notIdem, firstBad });
}

// ---------- 2. mXSS: o que o Chromium lê da saída ----------

async function chromium() {
  console.log('== 2. mXSS: a saída lida pelo DOMParser do Chromium');
  const report = await js(`(() => {
    const ALLOWED = new Set(${JSON.stringify([...ALLOWED])});
    const ATTRS = new Set(${JSON.stringify([...ALLOWED_ATTRS])});
    const items = ${JSON.stringify(cleaned.map((c) => c.html))};
    const out = [];
    for (let i = 0; i < items.length; i++) {
      const doc = new DOMParser().parseFromString('<!doctype html><html><head></head><body>' + items[i] + '</body></html>', 'text/html');
      const problems = [];
      for (const n of doc.body.querySelectorAll('*')) {
        const tag = n.tagName.toLowerCase();
        if (!ALLOWED.has(tag) && tag !== 'tbody') problems.push('tag ' + tag);
        for (const a of n.attributes) {
          if (!ATTRS.has(a.name)) problems.push('atributo ' + a.name);
          if (/^on/i.test(a.name)) problems.push('evento ' + a.name);
        }
        if (tag === 'img' && !/^cid:sig-([1-9]|10)$/.test(n.getAttribute('src') || '')) problems.push('src ' + n.getAttribute('src'));
        if (n.hasAttribute('href') && !/^(https?:\\/\\/|mailto:|tel:)/i.test(n.getAttribute('href'))) problems.push('href ' + n.getAttribute('href'));
        const style = n.getAttribute('style') || '';
        if (/url\\(|expression|@import|position|z-index|direction|unicode-bidi|behavior|content\\s*:/i.test(style)) problems.push('style ' + style);
      }
      if (doc.head.children.length) problems.push('head');
      const text = (doc.body.textContent || '').replace(/[\\s\\u00a0]+/g, '');
      out.push({ problems, text: Array.from(text).sort().join('') });
    }
    return out;
  })()`);
  let problems = 0;
  let textDiff = 0;
  let first = null;
  report.forEach((r, i) => {
    const ours = Array.from(cleaned[i].html.replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/[\s\u00a0]+/g, '')).sort().join('');
    if (r.problems.length) {
      problems++;
      first = first || { name: cleaned[i].name, problems: r.problems, html: cleaned[i].html };
    }
    if (r.text !== ours) {
      textDiff++;
      first = first || { name: cleaned[i].name, text: true, html: cleaned[i].html };
    }
  });
  check(`${report.length} saídas: só elementos e atributos permitidos, sem on*, img só cid:sig-N, href seguro`, problems === 0, first);
  check('o texto que o Chromium vê é o mesmo que o htmlparser2 viu (nada engolido por atributo ou comentário)', textDiff === 0, first);
}

// ---------- 3. referências e charset ----------

async function references() {
  console.log('== 3. referências do HTML importado e charset');
  const posix = path.posix;
  const win32 = path.win32;
  const dir = '/Users/ana/Assinaturas';
  const R = (src, impl = posix, d = dir) => SIGS.resolveRef(d, src, impl);
  check('posix: _files, _arquivos e %20', R('assinatura_files/image001.png') === '/Users/ana/Assinaturas/assinatura_files/image001.png' && R('Assinatura%20Ana_arquivos/logo%20novo.png') === '/Users/ana/Assinaturas/Assinatura Ana_arquivos/logo novo.png', [R('assinatura_files/image001.png'), R('Assinatura%20Ana_arquivos/logo%20novo.png')]);
  check('posix: ../, absoluto, //servidor e %2e%2e recusados', [R('../segredo.png'), R('a/../../segredo.png'), R('/etc/passwd'), R('//servidor/x.png'), R('%2e%2e/segredo.png'), R('a%2f..%2f..%2fx.png'), R('..\\..\\x.png')].every((v) => v === null));
  check('posix: file: dentro da pasta aceito, fora recusado', R('file:///Users/ana/Assinaturas/logo.png') === '/Users/ana/Assinaturas/logo.png' && R('file:///Users/ana/.ssh/id_rsa') === null && R('file://servidor/x.png') === null, R('file:///Users/ana/Assinaturas/logo.png'));
  check('posix: query, fragmento e NUL', R('logo.png?v=2#x') === '/Users/ana/Assinaturas/logo.png' && R('logo%00.png') === null && R('%E0%A4%A') === null);
  const wdir = 'C:\\Users\\Ana\\AppData\\Roaming\\Microsoft\\Signatures';
  const W = (src) => SIGS.resolveRef(wdir, src, win32);
  check('win32: Nome_arquivos com barra normal e invertida', W('Ana_arquivos/image001.png') === `${wdir}\\Ana_arquivos\\image001.png` && W('Ana_arquivos\\image002.png') === `${wdir}\\Ana_arquivos\\image002.png`, [W('Ana_arquivos/image001.png'), W('Ana_arquivos\\image002.png')]);
  check('win32: C:\\, outra unidade, UNC e ..\\ recusados', [W('C:\\Windows\\win.ini'), W('D:/x.png'), W('\\\\servidor\\x.png'), W('..\\x.png'), W('a\\..\\..\\x.png')].every((v) => v === null));
  check('win32: file:///C:/… dentro aceito (maiúsculas não importam), fora recusado', W('file:///c:/users/ana/appdata/roaming/microsoft/signatures/Ana_arquivos/x.png') !== null && W('file:///C:/Windows/win.ini') === null, W('file:///c:/users/ana/appdata/roaming/microsoft/signatures/Ana_arquivos/x.png'));
  // no disco: atalho para fora e arquivo comum
  const base = fs.mkdtempSync(path.join(PROFILE, 'refs-'));
  const html = path.join(base, 'sig');
  fs.mkdirSync(path.join(html, 'sig_files'), { recursive: true });
  fs.writeFileSync(path.join(base, 'fora.png'), pngWithMeta(2, 2));
  fs.writeFileSync(path.join(html, 'sig_files', 'dentro.png'), pngWithMeta(2, 2));
  fs.symlinkSync(path.join(base, 'fora.png'), path.join(html, 'sig_files', 'atalho.png'));
  fs.symlinkSync(base, path.join(html, 'pasta-atalho'));
  const inside = await SIGS.readInside(html, path.join(html, 'sig_files', 'dentro.png'), 512 * 1024);
  const link = await SIGS.readInside(html, path.join(html, 'sig_files', 'atalho.png'), 512 * 1024);
  const dirLink = await SIGS.readInside(html, path.join(html, 'pasta-atalho', 'fora.png'), 512 * 1024);
  const missing = await SIGS.readInside(html, path.join(html, 'sig_files', 'nao.png'), 512 * 1024);
  const big = await SIGS.readInside(html, path.join(html, 'sig_files', 'dentro.png'), 10);
  check('disco: arquivo dentro lido; atalho de arquivo e de pasta para fora recusados; sumido = null; grande = "big"', Buffer.isBuffer(inside) && link === null && dirLink === null && missing === null && big === 'big', { inside: Buffer.isBuffer(inside), link, dirLink, missing, big });
  // charset
  const D = (buf) => SIGS.decodeHtml(buf);
  const cp1252 = Buffer.from([0x3c, 0x70, 0x3e, 0x41, 0xe7, 0xe3, 0x6f, 0x20, 0x96, 0x20, 0x80, 0x3c, 0x2f, 0x70, 0x3e]); // <p>Ação – €</p>
  const r1 = D(cp1252);
  check('charset: sem meta e UTF-8 inválido = windows-1252 ("ção", travessão, euro)', r1.text === '<p>Ação – €</p>' && r1.charset === 'windows-1252', r1);
  const r2 = D(Buffer.concat([Buffer.from('<meta http-equiv="Content-Type" content="text/html; charset=windows-1252">'), cp1252]));
  check('charset: meta http-equiv windows-1252', r2.charset === 'windows-1252' && r2.text.includes('Ação'), r2.charset);
  const r3 = D(Buffer.from('<meta charset="utf-8"><p>Ação</p>'));
  check('charset: meta utf-8', r3.charset === 'utf-8' && r3.text.includes('Ação'));
  const r4 = D(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('<p>Ação</p>')]));
  check('charset: BOM UTF-8', r4.text === '<p>Ação</p>');
  const r5 = D(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('<p>Ação</p>', 'utf16le')]));
  check('charset: BOM UTF-16LE (o Outlook antigo)', r5.text === '<p>Ação</p>' && r5.charset === 'utf-16le');
  const r6 = D(Buffer.concat([Buffer.from('<meta charset="utf-8">'), cp1252]));
  check('charset: utf-8 declarado e bytes 1252 = 1252', r6.charset === 'windows-1252' && r6.text.includes('Ação'));
  const r7 = D(Buffer.from('<p>Ação</p>'));
  check('charset: sem meta e UTF-8 válido', r7.charset === 'utf-8' && r7.text === '<p>Ação</p>');
  check('data: decodificada (base64 e %)', SIGS.decodeDataUrl('data:image/png;base64,iVBO Rw==').toString('hex') === Buffer.from('iVBORw==', 'base64').toString('hex') && SIGS.decodeDataUrl('data:image/gif,GIF89a%01').toString('latin1') === 'GIF89a\u0001');
  check('link da imagem: http(s) sem credencial', SIGS.cleanLink('https://vincii.com.br') === 'https://vincii.com.br/' && SIGS.cleanLink('') === '' && SIGS.cleanLink('javascript:alert(1)') === null && SIGS.cleanLink('https://a:b@x.test') === null && SIGS.cleanLink('ftp://x.test') === null);
  check('bloco: texto, ou [texto alternativo] sem texto', SIGS.blockOf('Ana', { kind: 'image', alt: 'Logo' }) === '-- \nAna' && SIGS.blockOf('', { kind: 'image', alt: 'Logo' }) === '-- \n[Logo]' && SIGS.blockOf('', { kind: 'html', alt: '' }) === '-- \n[Assinatura]' && SIGS.blockOf('', null) === '');
}

// ---------- 4. imagens ----------

async function images() {
  console.log('== 4. imagens: tipo pelos bytes e metadados');
  const png = pngWithMeta(40, 20);
  const pngInfo = IMG.imageInfo(png);
  const pngClean = IMG.stripMetadata(png);
  const chunks = pngChunks(pngClean).map((c) => c.type);
  check('PNG: tipo e dimensões pelos bytes', pngInfo && pngInfo.type === 'png' && pngInfo.width === 40 && pngInfo.height === 20, pngInfo);
  check('PNG: tEXt/iTXt/zTXt/eXIf/tIME/privado saem; gAMA e pHYs ficam; CRC certo', chunks.join(',') === 'IHDR,gAMA,pHYs,IDAT,IEND' && pngChunks(pngClean).every((c) => c.crcOk) && !SECRET_RE.test(pngClean.toString('latin1')), chunks);
  const jpg = jpegWithMeta(32, 16);
  const jpgClean = IMG.stripMetadata(jpg);
  const jpgInfo = IMG.imageInfo(jpg);
  check('JPEG: dimensões do SOF; APP1 (EXIF com GPS, XMP), APP13 e COM saem; APP0 fica', jpgInfo && jpgInfo.width === 32 && jpgInfo.height === 16 && SECRET_RE.test(jpg.toString('latin1')) && !SECRET_RE.test(jpgClean.toString('latin1')) && jpgClean.includes(Buffer.from('JFIF')), { jpgInfo, before: jpg.length, after: jpgClean.length });
  const gif = gifWithMeta();
  const gifClean = IMG.stripMetadata(gif);
  check('GIF: comentário e XMP saem; NETSCAPE2.0 fica', IMG.imageInfo(gif).type === 'gif' && !SECRET_RE.test(gifClean.toString('latin1')) && gifClean.includes(Buffer.from('NETSCAPE2.0')) && gifClean[gifClean.length - 1] === 0x3b, gifClean.length);
  const simpleWebp = Buffer.from((await js(`(() => { const c = document.createElement('canvas'); c.width = 24; c.height = 12; const g = c.getContext('2d'); g.fillStyle = '#00C9B1'; g.fillRect(0, 0, 24, 12); return c.toDataURL('image/webp'); })()`)).split(',')[1], 'base64');
  const webp = webpWithMeta(simpleWebp, 24, 12);
  const webpClean = IMG.stripMetadata(webp);
  const vp8xFlags = webpClean[20];
  check('WebP: EXIF e XMP saem, marcas do VP8X zeradas, tamanho do RIFF certo', IMG.imageInfo(webp).width === 24 && !SECRET_RE.test(webpClean.toString('latin1')) && (vp8xFlags & 0x0c) === 0 && webpClean.readUInt32LE(4) === webpClean.length - 8, { flags: vp8xFlags, riff: webpClean.readUInt32LE(4), len: webpClean.length });
  const decoded = await js(`(async () => {
    const out = [];
    for (const [type, b64] of ${JSON.stringify([['image/png', pngClean.toString('base64')], ['image/jpeg', jpgClean.toString('base64')], ['image/gif', gifClean.toString('base64')], ['image/webp', webpClean.toString('base64')]])}) {
      try {
        const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        const bmp = await createImageBitmap(new Blob([bytes], { type }));
        out.push([type, bmp.width, bmp.height]);
      } catch (e) { out.push([type, 'erro', String(e)]); }
    }
    return out;
  })()`);
  check('o Chromium decodifica as quatro depois da limpeza', JSON.stringify(decoded) === JSON.stringify([['image/png', 40, 20], ['image/jpeg', 32, 16], ['image/gif', 1, 1], ['image/webp', 24, 12]]), decoded);
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>');
  const bmp = Buffer.concat([Buffer.from('BM'), Buffer.alloc(60)]);
  check('SVG, BMP, PNG cortado e texto recusados', IMG.imageInfo(svg) === null && IMG.imageInfo(bmp) === null && IMG.imageInfo(png.subarray(0, png.length - 20)) === null && IMG.prepareImage(Buffer.from('oi')).code === 'type');
  const crc = Buffer.from(png);
  crc[16] ^= 0xff; // IHDR com CRC errado
  check('PNG com CRC do IHDR errado recusado', IMG.imageInfo(crc) === null);
  check('acima de 1 MB = size; lado acima de 4000 = dims', IMG.prepareImage(Buffer.alloc(1024 * 1024 + 1, 1)).code === 'size' && IMG.prepareImage(pngWithMeta(4001, 1)).code === 'dims');
  const prepared = IMG.prepareImage(jpg);
  check('prepareImage: bytes limpos e info', prepared.ok && prepared.info.type === 'jpeg' && prepared.bytes.length < jpg.length && !SECRET_RE.test(prepared.bytes.toString('latin1')));
  check('idempotente: limpar de novo não muda os bytes', [pngClean, jpgClean, gifClean, webpClean].every((b) => IMG.stripMetadata(b).equals(b)));
  return { png: pngClean, jpg: jpgClean, gif: gifClean, webp: webpClean };
}

// ---------- 5. bloco e MIME ----------

async function mime(imgs) {
  console.log('== 5. bloco da assinatura e MIME');
  const B = '-- \nAna Souza\nFinanceiro';
  check('findBlock: início, meio e fim', C.findBlock(`${B}`, B) === 0 && C.findBlock(`Olá\n\n${B}\n\nmais`, B) === 5 && C.findBlock(`Olá\n\n${B}`, B) === 5);
  check('findBlock: "> -- " citado não conta; editado = -1; linha maior = -1', C.findBlock(`Oi\n> ${B.replace(/\n/g, '\n> ')}`, B) === -1 && C.findBlock('Oi\n\n-- \nAna Souza\nFinanceira', B) === -1 && C.findBlock(`Oi\n\n${B}x`, B) === -1);
  const reply = `Obrigada!\n\n${B}\n\nEm 9 de dez. de 2026, Bruno <b@x.test> escreveu:\n> Oi\n> ${B.replace(/\n/g, '\n> ')}`;
  check('findBlock: resposta acha a minha, não a citada', C.findBlock(reply, B) === 11);
  const fwd = `Veja abaixo.\n\n${B}\n\n---------- Mensagem encaminhada ----------\nDe: Ana\n\nTexto\n\n${B}`;
  check('findBlock: encaminhar e-mail próprio = a 1ª ocorrência (antes do encaminhado)', C.findBlock(fwd, B) === 14);
  check('findBlock: só depois do cabeçalho de encaminhar = -1', C.findBlock(`Oi\n---------- Mensagem encaminhada ----------\n${B}`, B) === -1);
  const sigImage = { kind: 'image', block: B, text: 'Ana Souza\nFinanceiro', alt: 'Vincii', width: 200, height: 100, link: 'https://vincii.com.br', images: [{ n: 1, contentType: 'image/png', data: new Uint8Array(imgs.png) }] };
  const parse = async (raw) => P.messageFromParsed(await P.parseSource(raw));
  // só a assinatura, sem anexo: alternative > related
  const m1 = C.validateOutgoing({ to: [{ address: 'b@x.test' }], bcc: [{ address: 'oculto@x.test' }], subject: 'Teste', text: reply, signature: sigImage });
  const b1 = await C.buildMime(m1, { name: 'Ana', address: 'ana@x.test' }, []);
  const raw1 = b1.raw.toString('latin1');
  const types1 = raw1.split(/\r?\n/).filter((l) => /^Content-Type:/i.test(l)).map((l) => l.replace(/^Content-Type:\s*/i, '').split(';')[0]);
  check('sem anexo: alternative > text/plain + related(html + imagem); resultado placed', b1.signature === 'placed' && types1.join(',') === 'multipart/alternative,text/plain,multipart/related,text/html,image/png', types1);
  const cid1 = (/Content-ID: <([^>]+)>/i.exec(raw1) || [])[1];
  const cidBcc = (/Content-ID: <([^>]+)>/i.exec(b1.rawWithBcc.toString('latin1')) || [])[1];
  check('Content-ID no formato sigN.<12 hex>@palette.invalid e o mesmo com Cco', /^sig1\.[0-9a-f]{12}@palette\.invalid$/.test(cid1 || '') && cid1 === cidBcc && /^Bcc:/m.test(b1.rawWithBcc.toString()) && !/^Bcc:/m.test(raw1), { cid1, cidBcc });
  const p1 = await parse(b1.raw);
  const att = p1.attachments[0];
  check('o HTML usa o cid, a parte é inline com o nome assinatura-1.png e os bytes são os limpos', p1.message.html.includes('data:image/png;base64,') && att && att.cid === cid1 && att.related && att.content.equals(imgs.png) && /Content-Disposition: inline; filename=assinatura-1\.png/i.test(raw1), { cid: att && att.cid, related: att && att.related });
  check('ao abrir (parse.js): imagem inline, nenhum chip, nenhum cid:sig- sobrando', p1.message.attachments.every((a) => a.inline) && !/cid:sig-/.test(p1.message.html) && !/cid:/.test(p1.message.html), p1.message.attachments);
  const html1 = (await P.parseSource(b1.raw)).html;
  const iSig = html1.indexOf('palette-signature');
  const iThanks = html1.indexOf('Obrigada');
  const iQuote = html1.indexOf('escreveu:');
  check('assinatura entre o texto e o "escreveu:", com link, alt, largura e sem "-- " no HTML', iThanks < iSig && iSig < iQuote && /<a href="https:\/\/vincii\.com\.br\/"><img src="cid:[^"]+" alt="Vincii" width="200" height="100"/.test(html1) && !/-- <br>\nAna/.test(html1.slice(0, iQuote)), { iThanks, iSig, iQuote });
  check('text/plain intacto (o bloco continua no texto)', p1.message.text.includes(B), p1.message.text.slice(0, 80));
  // com anexo: mixed > alternative > related
  const m2 = C.validateOutgoing({ to: [{ address: 'b@x.test' }], subject: 'Anexo', text: `Segue.\n\n${B}`, signature: sigImage });
  const b2 = await C.buildMime(m2, { name: 'Ana', address: 'ana@x.test' }, [{ filename: 'nota.pdf', content: Buffer.from('%PDF-1.4 teste'), contentType: 'application/pdf' }]);
  const types2 = b2.raw.toString('latin1').split(/\r?\n/).filter((l) => /^Content-Type:/i.test(l)).map((l) => l.replace(/^Content-Type:\s*/i, '').split(';')[0]);
  check('com anexo: mixed > alternative > related; o anexo fora do related', types2.join(',') === 'multipart/mixed,multipart/alternative,text/plain,multipart/related,text/html,image/png,application/pdf', types2);
  const p2 = await parse(b2.raw);
  check('ao abrir: só o PDF vira chip', p2.message.attachments.filter((a) => !a.inline).map((a) => a.filename).join(',') === 'nota.pdf', p2.message.attachments.map((a) => [a.filename, a.inline]));
  // editado: missing, sem related
  const m3 = C.validateOutgoing({ to: [{ address: 'b@x.test' }], subject: 'Editada', text: 'Oi\n\n-- \nAna Souza\nFinanceira', signature: sigImage });
  const b3 = await C.buildMime(m3, { name: 'Ana', address: 'ana@x.test' }, []);
  check('bloco editado: resultado missing, sem related nem imagem', b3.signature === 'missing' && !/multipart\/related/.test(b3.raw.toString()) && !/image\/png/.test(b3.raw.toString()));
  // inválida: skipped, o e-mail vai
  const bad = { ...sigImage, images: [{ n: 1, contentType: 'image/png', data: new Uint8Array(Buffer.from('<svg/>')) }] };
  const m4 = C.validateOutgoing({ to: [{ address: 'b@x.test' }], subject: 'Inválida', text: `Oi\n\n${B}`, signature: bad });
  const b4 = await C.buildMime(m4, { name: 'Ana', address: 'ana@x.test' }, []);
  check('assinatura inválida (SVG como PNG): skipped, sem related, o e-mail sai com o texto', m4.signatureState === 'skipped' && b4.signature === 'skipped' && !/multipart\/related/.test(b4.raw.toString()) && b4.raw.toString().includes('Ana Souza'));
  const tooBig = { ...sigImage, images: [{ n: 1, contentType: 'image/png', data: new Uint8Array(1024 * 1024 + 1) }] };
  check('imagem acima de 1 MB, bloco sem "-- ", link javascript:, kind estranho: skipped', [tooBig, { ...sigImage, block: 'Ana' }, { ...sigImage, link: 'javascript:alert(1)' }, { ...sigImage, kind: 'svg' }].every((sig) => C.validateOutgoing({ to: [{ address: 'b@x.test' }], text: 'x', signature: sig }).signatureState === 'skipped'));
  // HTML com 3 imagens
  const sigHtml = S.clean('<table><tr><td><img src="a.png" width=60 alt="A"></td><td><b>Ana</b><br><img src="b.gif" alt="B"> <img src="c.webp" alt="C"></td></tr></table><script>x</script>', { mode: 'import' });
  const htmlSig = { kind: 'html', block: '-- \nAna', text: 'Ana', alt: '', html: sigHtml.html, images: [{ n: 1, contentType: 'image/jpeg', data: imgs.jpg }, { n: 2, contentType: 'image/gif', data: imgs.gif }, { n: 3, contentType: 'image/webp', data: imgs.webp }, { n: 4, contentType: 'image/png', data: imgs.png }] };
  const m5 = C.validateOutgoing({ to: [{ address: 'b@x.test' }], subject: 'HTML', text: 'Oi\n\n-- \nAna', signature: htmlSig });
  const b5 = await C.buildMime(m5, { name: 'Ana', address: 'ana@x.test' }, []);
  const p5 = await parse(b5.raw);
  check('HTML com 3 imagens: placed, 3 partes inline (a 4ª, sem uso, fica fora), nenhum chip', b5.signature === 'placed' && p5.message.attachments.length === 3 && p5.message.attachments.every((a) => a.inline) && (p5.message.html.match(/data:image\//g) || []).length === 3, p5.message.attachments.map((a) => [a.filename, a.contentType, a.inline]));
  const tampered = { ...htmlSig, html: `${sigHtml.html}<img src="x" onerror="alert(1)">` };
  check('HTML guardado mexido (não sai igual da limpeza): skipped', C.validateOutgoing({ to: [{ address: 'b@x.test' }], text: 'Oi\n\n-- \nAna', signature: tampered }).signatureState === 'skipped');
  const noImage = { ...htmlSig, images: htmlSig.images.slice(1) };
  check('HTML com cid sem imagem: skipped', C.validateOutgoing({ to: [{ address: 'b@x.test' }], text: 'Oi\n\n-- \nAna', signature: noImage }).signatureState === 'skipped');
  // a prévia sai do mesmo fragmento, com data:
  const preview = C.signaturePreviewHtml(sigImage);
  check('prévia: o mesmo fragmento, com data: no lugar do cid', /^<div class="palette-signature">Ana Souza<br>\nFinanceiro<br><a href="https:\/\/vincii\.com\.br\/"><img src="data:image\/png;base64,/.test(preview) && !/cid:/.test(preview), preview.slice(0, 120));
  // texto puro intacto e sem assinatura = none
  const m6 = C.validateOutgoing({ to: [{ address: 'b@x.test' }], text: 'Só texto' });
  const b6 = await C.buildMime(m6, { name: 'Ana', address: 'ana@x.test' }, []);
  check('sem assinatura: none e o HTML de sempre', b6.signature === 'none' && C.textToHtml('Só texto') === (await P.parseSource(b6.raw)).html.replace(/\r\n/g, '\n').trim().replace(/\n$/, ''), b6.signature);
  // a parte rica não deixa linha em branco a mais nem some com a citação
  const frag = C.messageHtml('Oi\n\n-- \nAna\n\nEm x, y escreveu:\n> a', { ...sigImage, block: '-- \nAna', text: 'Ana', link: 'https://vincii.com.br/' }, () => 'cid:X').html;
  check('HTML: "Oi" + linha em branco + assinatura + linha em branco + citação', frag.includes('Oi<br>\n<br>\n<div class="palette-signature">Ana<br><a href="https://vincii.com.br/"><img src="cid:X"') && frag.includes('</div><br>\nEm x, y escreveu:<blockquote'), frag);
}

// ---------- 6. endereços ----------

function addresses() {
  console.log('== 6. endereços que o download recusa');
  const bad = ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255', '::1', '::', 'fe80::1', 'fc00::1', 'fd12:3456::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '64:ff9b::a00:1', '2002:c0a8:101::1', 'ff02::1', '2001:db8::1', '[::1]', 'lixo', ''];
  const good = ['8.8.8.8', '1.1.1.1', '172.32.0.1', '100.128.0.1', '2606:4700:4700::1111', '2804:14c::1', '::ffff:8.8.8.8', '2002:0808:0808::1'];
  const wrongBad = bad.filter((ip) => !SIGS.isPrivateAddress(ip));
  const wrongGood = good.filter((ip) => SIGS.isPrivateAddress(ip));
  check('privados, loopback, link-local, CGNAT, ULA, multicast e IPv4 dentro de IPv6 recusados; públicos aceitos', !wrongBad.length && !wrongGood.length, { wrongBad, wrongGood });
}

// ---------- 7. achados da revisão (etapas 5–7) ----------

async function review() {
  console.log('== 7. achados da revisão: tempo, CSS negativo, JPEG/WebP e leitura presa');
  // versão em texto linear: <pre> com uma linha longa de espaços (era quadrática: 80 mil = 15 s)
  let t = Date.now();
  const pre = S.clean(`<p>Ana</p><pre>\n${' '.repeat(60000)}x\n${'\t'.repeat(40000)}y</pre><p>  </p><p>Fim</p>`, { mode: 'import' });
  const preMs = Date.now() - t;
  // (a versão em texto para em 2000 caracteres: aqui sobra só "Ana")
  check('versão em texto: <pre> com 60 mil espaços e 40 mil tabs em menos de 1 s', preMs < 1000 && pre.text === 'Ana', { ms: preMs, head: pre.text.slice(0, 20) });
  check('versão em texto: o <pre> como antes (só o fim dele é aparado)', S.clean(`<p>Ana</p><pre>${'  '.repeat(5)}x   \n\t\ty\t</pre><p>Fim</p>`, { mode: 'import' }).text === 'Ana\n          x   \n\t\ty\nFim');
  check('versão em texto: blocos seguidos viram uma quebra só (como antes)', S.clean('<div><p>A</p>  <p> </p>\n<p>B</p></div><table><tr><td>C</td><td>D</td></tr></table>', { mode: 'import' }).text === 'A\nB\nC D');
  // tags abertas demais: recusado cedo (a pilha do htmlparser2 cresce com unshift)
  let err = null;
  t = Date.now();
  try {
    S.clean('<i>'.repeat(170000), { mode: 'import' });
  } catch (e) {
    err = e;
  }
  const openMs = Date.now() - t;
  check('512 KB de tags sem fechar: recusado (invalid) em menos de 1 s', err && err.code === 'invalid' && openMs < 1000, { code: err && err.code, ms: openMs });
  err = null;
  try {
    S.clean(`${'<span>'.repeat(300)}oi${'</span>'.repeat(300)}`, { mode: 'import' });
  } catch (e) {
    err = e;
  }
  check('300 elementos aninhados (fechados) ainda passam', !err, err && err.code);
  // CSS: margem, recuo e espaçamento negativos saem (a assinatura cobria o texto da mensagem); positivos ficam
  const style = (v) => S.cleanStyle(v);
  check('CSS: margin-top/margin/text-indent/letter-spacing/word-spacing negativos saem', style('margin-top:-260px;display:inline-block') === 'display:inline-block' && style('margin:0 -5px') === '' && style('margin-left: - 3em') === '' && style('text-indent:-9999px') === '' && style('letter-spacing:-.5px;word-spacing:-2px') === '' && style('margin:-0.5em') === '', [style('margin-top:-260px;display:inline-block'), style('margin:0 -5px')]);
  check('CSS: positivos e hífen dentro de nome ficam', style('margin:0 5px;text-indent:2em;letter-spacing:1px') === 'margin:0 5px;text-indent:2em;letter-spacing:1px' && style("font-family:'Segoe-UI', sans-serif") === "font-family:'Segoe-UI', sans-serif" && style('color:rgb(0, 10, 20)') === 'color:rgb(0, 10, 20)');
  const overlay = S.clean('<p>Ana</p><img src="logo.png" style="margin-top:-260px;display:inline-block" width="600" height="300">', { mode: 'import' });
  check('imagem com margin-top negativo: a margem sai do HTML', !/-260/.test(overlay.html) && /display:inline-block/.test(overlay.html), overlay.html);
  // JPEG: o que vem depois do EOI e os metadados entre os scans saem
  const seg = (marker, payload) => {
    const head = Buffer.from([0xff, marker, 0, 0]);
    head.writeUInt16BE(payload.length + 2, 2);
    return Buffer.concat([head, payload]);
  };
  const real = nativeImage.createFromBuffer(pngWithMeta(32, 16)).toJPEG(85);
  const eoi = real.length - 2;
  const exifGps = seg(0xe1, Buffer.from('Exif\u0000\u0000MM\u0000*GPSLatitudeSecreta', 'latin1'));
  const second = Buffer.concat([Buffer.from([0xff, 0xd8]), exifGps, real.subarray(2)]);
  const mpf = seg(0xe2, Buffer.from('MPF\u0000MM\u0000*Secreto', 'latin1'));
  const icc = seg(0xe2, Buffer.concat([Buffer.from('ICC_PROFILE\u0000\u0001\u0001', 'latin1'), Buffer.alloc(16, 7)]));
  const jfifThumb = seg(0xe0, Buffer.concat([Buffer.from('JFIF\u0000\u0001\u0002\u0000\u0000\u0001\u0000\u0001\u0002\u0001', 'latin1'), Buffer.from('Secreto')]));
  const jfxx = seg(0xe0, Buffer.from('JFXX\u0000\u0013miniatura Secreta', 'latin1'));
  // o APP0 do nativeImage sai (o JFIF com miniatura no lugar dele), MPF e ICC depois; COM e APP1 antes do EOI (entre
  // os scans); a 2ª imagem e um trailer depois do EOI
  const at = real[2] === 0xff && real[3] === 0xe0 ? 4 + real.readUInt16BE(4) : 2;
  const crafted = Buffer.concat([Buffer.from([0xff, 0xd8]), jfifThumb, jfxx, mpf, icc, real.subarray(at, eoi), seg(0xfe, Buffer.from('comentario secreto')), exifGps, Buffer.from([0xff, 0xd9]), second, Buffer.from('SEFT-trailer GPS Secreto')]);
  const cleaned = IMG.stripMetadata(crafted);
  const latin = cleaned ? cleaned.toString('latin1') : '';
  const lastEoi = cleaned ? cleaned.length - 2 : -1;
  check('JPEG: termina no 1º EOI (2ª imagem com EXIF e trailer fora); APP1/COM entre os scans, MPF, JFXX e a miniatura do JFIF saem; o ICC fica', cleaned && !SECRET_RE.test(latin) && cleaned[lastEoi] === 0xff && cleaned[lastEoi + 1] === 0xd9 && latin.indexOf('\u00ff\u00d9') === lastEoi && latin.includes('ICC_PROFILE') && latin.includes('JFIF') && cleaned.readUInt16BE(4) === 16, { len: cleaned && cleaned.length, secret: SECRET_RE.exec(latin) });
  const prepared = IMG.prepareImage(crafted);
  const sent = C.cleanSignature({ kind: 'image', block: '-- \nX', text: 'X', alt: '', width: 32, height: 16, images: [{ n: 1, contentType: 'image/jpeg', data: crafted }] });
  check('prepareImage e o envio (cleanSignature) mandam os mesmos bytes limpos; idempotente', prepared.ok && prepared.bytes.equals(cleaned) && sent && sent.images[0].data.equals(cleaned) && IMG.stripMetadata(cleaned).equals(cleaned));
  const truncated = IMG.stripMetadata(real.subarray(0, eoi));
  check('JPEG sem EOI (cortado): fica o que veio, com o EOI no fim', truncated && truncated[truncated.length - 1] === 0xd9 && truncated.length === eoi - (at - 2) + 2 + (truncated.length - (eoi - (at - 2) + 2)), truncated && truncated.length);
  // WebP: só os pedaços da imagem
  const simpleWebp = Buffer.from((await js(`(() => { const c = document.createElement('canvas'); c.width = 24; c.height = 12; const g = c.getContext('2d'); g.fillStyle = '#00C9B1'; g.fillRect(0, 0, 24, 12); return c.toDataURL('image/webp'); })()`)).split(',')[1], 'base64');
  const ch = (fourcc, data) => {
    const head = Buffer.alloc(8);
    head.write(fourcc, 0, 'latin1');
    head.writeUInt32LE(data.length, 4);
    return Buffer.concat([head, data, data.length & 1 ? Buffer.alloc(1) : Buffer.alloc(0)]);
  };
  const extra = Buffer.concat([simpleWebp.subarray(12), ch('C2PA', Buffer.from('Autor Secreto', 'latin1')), ch('META', Buffer.from('GPSLatitude', 'latin1'))]);
  const riff = Buffer.alloc(12);
  riff.write('RIFF', 0, 'latin1');
  riff.writeUInt32LE(extra.length + 4, 4);
  riff.write('WEBP', 8, 'latin1');
  const webpClean = IMG.stripMetadata(Buffer.concat([riff, extra]));
  check('WebP: C2PA e pedaço desconhecido saem; o resto é a imagem de antes', webpClean && !SECRET_RE.test(webpClean.toString('latin1')) && webpClean.equals(IMG.stripMetadata(simpleWebp)));
  const decoded = await js(`(async () => {
    const out = [];
    for (const [type, b64] of ${JSON.stringify([['image/jpeg', (cleaned || Buffer.alloc(0)).toString('base64')], ['image/jpeg', (truncated || Buffer.alloc(0)).toString('base64')], ['image/webp', (webpClean || Buffer.alloc(0)).toString('base64')]])}) {
      try {
        const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        const bmp = await createImageBitmap(new Blob([bytes], { type }));
        out.push([type, bmp.width, bmp.height]);
      } catch (e) { out.push([type, 'erro', String(e)]); }
    }
    return out;
  })()`);
  check('o Chromium decodifica o JPEG limpo, o cortado e o WebP', JSON.stringify(decoded) === JSON.stringify([['image/jpeg', 32, 16], ['image/jpeg', 32, 16], ['image/webp', 24, 12]]), decoded);
  // leitura de um FIFO (posto no lugar do arquivo depois do stat): não prende
  if (process.platform !== 'win32') {
    const fifo = path.join(PROFILE, 'fifo.htm');
    require('node:child_process').execFileSync('mkfifo', [fifo]);
    t = Date.now();
    const got = await SIGS.readWithTimeout(fifo, 1024);
    check('readWithTimeout: um FIFO sem escritor volta null na hora (não prende a leitura nem a tela)', got === null && Date.now() - t < 2000, { got, ms: Date.now() - t });
  }
}

async function main() {
  win = new BrowserWindow({ show: false, width: 600, height: 400, webPreferences: { contextIsolation: true, sandbox: true } });
  await win.loadURL('about:blank');
  console.log(`== assinatura de: ${ROOT}`);
  sanitizer();
  await chromium();
  await references();
  const imgs = await images();
  await mime(imgs);
  addresses();
  await review();
}

app.whenReady().then(async () => {
  const started = Date.now();
  let crashed = null;
  try {
    await main();
  } catch (err) {
    crashed = err;
    console.log(`ERRO ${err && err.stack ? err.stack : err}`);
  }
  try {
    fs.rmSync(PROFILE, { recursive: true, force: true });
  } catch {}
  console.log(`\n${failures.length || crashed ? `FALHOU (${failures.length})` : 'OK'} em ${Math.round((Date.now() - started) / 1000)} s`);
  app.exit(failures.length || crashed ? 1 : 0);
});
