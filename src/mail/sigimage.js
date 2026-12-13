'use strict';
// Imagem da assinatura de e-mail (1.6.0), sem dependências: o tipo vem dos bytes (nunca da extensão nem do Content-Type
// que veio junto), as dimensões do cabeçalho do formato e os metadados saem antes de a imagem ir para o disco ou para
// um e-mail — localização, câmera, data, programa, comentários (PNG tEXt/iTXt/zTXt/eXIf/tIME e os ancilares que não
// são de cor/transparência; JPEG APP1/APP3–APP13/APP15/COM; GIF comentários e extensões de aplicativo que não são de
// animação; WebP EXIF/XMP e as marcas do VP8X). SVG, BMP, HEIC e o resto não passam. Usado pelo main (escolher e
// importar) e pelo motor (conferir de novo no envio): só leitura de bytes, com limites em cada passo.

const TYPES = {
  png: { contentType: 'image/png', ext: 'png' },
  jpeg: { contentType: 'image/jpeg', ext: 'jpg' },
  gif: { contentType: 'image/gif', ext: 'gif' },
  webp: { contentType: 'image/webp', ext: 'webp' },
};
const MAX_SIDE = 4000;

// ---------- CRC-32 (PNG) ----------
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();
function crc32(buf, start, end) {
  let c = 0xffffffff;
  for (let i = start; i < end; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const asBuffer = (data) => (Buffer.isBuffer(data) ? data : data instanceof Uint8Array ? Buffer.from(data.buffer, data.byteOffset, data.byteLength) : null);

// ---------- PNG ----------
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
// Ancilares que ficam: cor, transparência, densidade e animação (APNG). O resto (texto, data, EXIF e os privados de
// cada programa) sai.
const PNG_KEEP = new Set(['tRNS', 'gAMA', 'cHRM', 'sRGB', 'iCCP', 'sBIT', 'bKGD', 'pHYs', 'acTL', 'fcTL', 'fdAT']);
const PNG_CRITICAL = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND']);

function png(buf, strip) {
  if (buf.length < 33 || !buf.subarray(0, 8).equals(PNG_SIG)) return null;
  const parts = strip ? [PNG_SIG] : null;
  let width = 0;
  let height = 0;
  let pos = 8;
  let first = true;
  let ended = false;
  let idat = false;
  while (pos + 12 <= buf.length) {
    const length = buf.readUInt32BE(pos);
    if (length > 0x7fffffff || pos + 12 + length > buf.length) return null;
    const type = buf.toString('latin1', pos + 4, pos + 8);
    if (!/^[A-Za-z]{4}$/.test(type)) return null;
    const end = pos + 12 + length;
    const critical = type.charCodeAt(0) < 0x61; // maiúscula = crítico
    const crcOk = crc32(buf, pos + 4, pos + 8 + length) === buf.readUInt32BE(pos + 8 + length);
    if (first) {
      if (type !== 'IHDR' || length !== 13 || !crcOk) return null;
      width = buf.readUInt32BE(pos + 8);
      height = buf.readUInt32BE(pos + 12);
      first = false;
    }
    if (critical) {
      if (!PNG_CRITICAL.has(type) || !crcOk) return null; // crítico desconhecido ou danificado: o decodificador recusaria
      if (type === 'IDAT') idat = true;
      if (parts) parts.push(buf.subarray(pos, end));
    } else if (parts && PNG_KEEP.has(type) && crcOk) parts.push(buf.subarray(pos, end));
    pos = end;
    if (type === 'IEND') {
      ended = true;
      break;
    }
  }
  if (!ended || !idat || !width || !height) return null;
  return { type: 'png', width, height, bytes: parts ? Buffer.concat(parts) : null };
}

// ---------- JPEG ----------
// SOFn com as dimensões (não C4 = DHT, C8 = JPG, CC = DAC)
const isSof = (m) => m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc;
// APPn e COM que saem: APP1 (EXIF, XMP), APP3–APP13 (IPTC/Photoshop no APP13, Ducky no APP12…), APP15 e COM. Ficam
// APP0 só o JFIF (sem a miniatura), APP2 só o perfil de cor ICC (o índice MPF da 2ª imagem sai) e APP14 (Adobe: decide
// a conversão de cor).
const jpegDrop = (m) => m === 0xe1 || (m >= 0xe3 && m <= 0xed) || m === 0xef || m === 0xfe;
const startsWith = (buf, at, end, text) => end - at >= text.length && buf.toString('latin1', at, at + text.length) === text;

/** O segmento [m-1, end) como fica: igual, null (sai) ou o JFIF reescrito sem miniatura. */
function jpegSegment(buf, m, end) {
  const marker = buf[m];
  const data = m + 3;
  if (jpegDrop(marker)) return null;
  if (marker === 0xe0) {
    if (!startsWith(buf, data, end, 'JFIF\0') || end - data < 14) return null; // JFXX (miniatura), AVI1 e outros
    if (end - data === 14) return buf.subarray(m - 1, end);
    const out = Buffer.alloc(18);
    out[0] = 0xff;
    out[1] = 0xe0;
    out.writeUInt16BE(16, 2);
    buf.copy(out, 4, data, data + 12); // JFIF\0, versão, unidade, densidades; a miniatura (0 × 0) fica de fora
    return out;
  }
  if (marker === 0xe2) return startsWith(buf, data, end, 'ICC_PROFILE\0') ? buf.subarray(m - 1, end) : null;
  return buf.subarray(m - 1, end);
}

/**
 * Dados codificados de um scan a partir de p: até o próximo marcador (FF 00 e FF D0–D7 são parte deles; FF FF é
 * enchimento). → posição do FF do marcador, ou buf.length se o arquivo acaba antes.
 */
function jpegScanEnd(buf, p) {
  for (;;) {
    const i = buf.indexOf(0xff, p);
    if (i < 0 || i + 1 >= buf.length) return buf.length;
    const next = buf[i + 1];
    if (next === 0x00 || (next >= 0xd0 && next <= 0xd7)) p = i + 2;
    else if (next === 0xff) p = i + 1;
    else return i;
  }
}

function jpeg(buf, strip) {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  const parts = strip ? [buf.subarray(0, 2)] : null;
  let width = 0;
  let height = 0;
  let scans = 0;
  let pos = 2;
  const done = () => ({ type: 'jpeg', width, height, bytes: parts ? Buffer.concat(parts) : null });
  for (let segments = 0; segments < 10000; segments++) {
    if (pos >= buf.length || buf[pos] !== 0xff) return null;
    // bytes FF de enchimento antes do marcador
    let m = pos + 1;
    while (m < buf.length && buf[m] === 0xff) m++;
    if (m >= buf.length) return null;
    const marker = buf[m];
    if (marker === 0xd9) {
      // EOI: sem scan antes, não há imagem; depois dele (2ª imagem do MPF com o EXIF dela, trailer de câmera, vídeo
      // de "motion photo") nada fica
      if (!scans) return null;
      if (parts) parts.push(Buffer.from([0xff, 0xd9]));
      return done();
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x00) return null;
    if (m + 3 > buf.length) return null;
    const length = buf.readUInt16BE(m + 1);
    if (length < 2 || m + 1 + length > buf.length) return null;
    const end = m + 1 + length;
    if (isSof(marker)) {
      if (length < 8) return null;
      height = buf.readUInt16BE(m + 4);
      width = buf.readUInt16BE(m + 6);
    }
    if (marker === 0xda) {
      if (!width || !height) return null;
      // só as dimensões: o primeiro scan basta
      if (!parts) return done();
      // SOS e os dados do scan; os segmentos entre os scans (JPEG progressivo) seguem as mesmas regras
      parts.push(buf.subarray(m - 1, end));
      const stop = jpegScanEnd(buf, end);
      parts.push(buf.subarray(end, stop));
      scans++;
      if (stop >= buf.length) {
        // arquivo cortado antes do EOI: fica o que veio, com o EOI no fim
        parts.push(Buffer.from([0xff, 0xd9]));
        return done();
      }
      pos = stop;
      continue;
    }
    if (parts) {
      const kept = jpegSegment(buf, m, end);
      if (kept) parts.push(kept);
    }
    pos = end;
  }
  return null;
}

// ---------- GIF ----------
function gif(buf, strip) {
  if (buf.length < 14) return null;
  const head = buf.toString('latin1', 0, 6);
  if (head !== 'GIF87a' && head !== 'GIF89a') return null;
  const width = buf.readUInt16LE(6);
  const height = buf.readUInt16LE(8);
  const packed = buf[10];
  let pos = 13 + (packed & 0x80 ? 3 * (1 << ((packed & 7) + 1)) : 0);
  if (pos > buf.length) return null;
  const parts = strip ? [buf.subarray(0, pos)] : null;
  /** Fim dos sub-blocos que começam em p (depois do terminador 0), ou -1. */
  const subBlocks = (p) => {
    while (p < buf.length) {
      const size = buf[p];
      p += 1 + size;
      if (size === 0) return p;
    }
    return -1;
  };
  let images = 0;
  for (let blocks = 0; blocks < 100000; blocks++) {
    if (pos >= buf.length) return null;
    const kind = buf[pos];
    if (kind === 0x3b) {
      if (parts) parts.push(buf.subarray(pos, pos + 1));
      break;
    }
    if (kind === 0x21) {
      if (pos + 2 > buf.length) return null;
      const label = buf[pos + 1];
      const end = subBlocks(pos + 2);
      if (end < 0) return null;
      let keep = label === 0xf9 || label === 0x01; // controle gráfico e texto simples
      if (label === 0xff) {
        // aplicativo: só o laço da animação (NETSCAPE2.0/ANIMEXTS1.0); XMP e os outros saem
        const id = buf[pos + 2] === 11 && pos + 14 <= buf.length ? buf.toString('latin1', pos + 3, pos + 14) : '';
        keep = id === 'NETSCAPE2.0' || id === 'ANIMEXTS1.0';
      }
      if (parts && keep) parts.push(buf.subarray(pos, end));
      pos = end;
    } else if (kind === 0x2c) {
      if (pos + 10 > buf.length) return null;
      const local = buf[pos + 9];
      let p = pos + 10 + (local & 0x80 ? 3 * (1 << ((local & 7) + 1)) : 0);
      if (p + 1 > buf.length) return null;
      const end = subBlocks(p + 1); // depois do tamanho mínimo do LZW
      if (end < 0) return null;
      if (parts) parts.push(buf.subarray(pos, end));
      images++;
      pos = end;
    } else return null;
  }
  if (!images || !width || !height) return null;
  return { type: 'gif', width, height, bytes: parts ? Buffer.concat(parts) : null };
}

// ---------- WebP ----------
const WEBP_KEEP = new Set(['VP8 ', 'VP8L', 'VP8X', 'ALPH', 'ANIM', 'ANMF', 'ICCP']);

function webp(buf, strip) {
  if (buf.length < 20 || buf.toString('latin1', 0, 4) !== 'RIFF' || buf.toString('latin1', 8, 12) !== 'WEBP') return null;
  const riffEnd = Math.min(buf.length, 8 + buf.readUInt32LE(4));
  const parts = strip ? [] : null;
  let width = 0;
  let height = 0;
  let vp8x = null; // índice do VP8X em parts (as marcas são corrigidas no fim)
  let image = false;
  let pos = 12;
  while (pos + 8 <= riffEnd) {
    const fourcc = buf.toString('latin1', pos, pos + 4);
    const size = buf.readUInt32LE(pos + 4);
    const data = pos + 8;
    const end = data + size + (size & 1);
    if (data + size > riffEnd) return null;
    if (fourcc === 'VP8X') {
      // só como o primeiro pedaço, e uma vez (o decodificador recusa o resto)
      if (size < 10 || pos !== 12) return null;
      width = 1 + buf.readUIntLE(data + 4, 3);
      height = 1 + buf.readUIntLE(data + 7, 3);
    } else if (fourcc === 'VP8 ') {
      if (size < 10 || buf[data + 3] !== 0x9d || buf[data + 4] !== 0x01 || buf[data + 5] !== 0x2a) return null;
      if (!width) {
        width = buf.readUInt16LE(data + 6) & 0x3fff;
        height = buf.readUInt16LE(data + 8) & 0x3fff;
      }
      image = true;
    } else if (fourcc === 'VP8L') {
      if (size < 5 || buf[data] !== 0x2f) return null;
      if (!width) {
        const bits = buf.readUInt32LE(data + 1);
        width = (bits & 0x3fff) + 1;
        height = ((bits >>> 14) & 0x3fff) + 1;
      }
      image = true;
    } else if (fourcc === 'ANMF') image = true;
    // Só os pedaços da imagem ficam (lista do que fica): EXIF, XMP, C2PA e os desconhecidos saem
    if (parts && WEBP_KEEP.has(fourcc)) {
      if (fourcc === 'VP8X') vp8x = parts.length;
      parts.push(Buffer.from(buf.subarray(pos, Math.min(end, riffEnd))));
    }
    pos = end;
  }
  if (!image || !width || !height) return null;
  let bytes = null;
  if (parts) {
    if (vp8x != null) parts[vp8x][8] &= ~(0x08 | 0x04); // sem as marcas de EXIF e XMP
    const body = Buffer.concat(parts);
    const head = Buffer.alloc(12);
    head.write('RIFF', 0, 'latin1');
    head.writeUInt32LE(body.length + 4, 4);
    head.write('WEBP', 8, 'latin1');
    bytes = Buffer.concat([head, body]);
  }
  return { type: 'webp', width, height, bytes };
}

const READERS = [png, jpeg, gif, webp];

/** Bytes → { type, contentType, ext, width, height } ou null (formato não aceito ou danificado). */
function imageInfo(data) {
  const buf = asBuffer(data);
  if (!buf) return null;
  for (const read of READERS) {
    const r = read(buf, false);
    if (r) return { type: r.type, ...TYPES[r.type], width: r.width, height: r.height };
  }
  return null;
}

/** Bytes → os mesmos sem metadados (Buffer) ou null se não é PNG/JPEG/GIF/WebP legível. */
function stripMetadata(data) {
  const buf = asBuffer(data);
  if (!buf) return null;
  for (const read of READERS) {
    const r = read(buf, true);
    if (r) return r.bytes;
  }
  return null;
}

/**
 * Prepara uma imagem para a assinatura: { ok: true, bytes (sem metadados), info } ou { ok: false, code } com code =
 * 'type' (não é PNG/JPEG/GIF/WebP), 'size' (passa de maxBytes) ou 'dims' (lado maior que MAX_SIDE).
 */
function prepareImage(data, { maxBytes = 1024 * 1024, maxSide = MAX_SIDE } = {}) {
  const buf = asBuffer(data);
  if (!buf || !buf.length) return { ok: false, code: 'type' };
  if (buf.length > maxBytes) return { ok: false, code: 'size' };
  const info = imageInfo(buf);
  if (!info) return { ok: false, code: 'type' };
  if (info.width > maxSide || info.height > maxSide) return { ok: false, code: 'dims' };
  const bytes = stripMetadata(buf);
  const again = bytes && imageInfo(bytes);
  if (!again || again.type !== info.type || again.width !== info.width || again.height !== info.height) return { ok: false, code: 'type' };
  return { ok: true, bytes, info };
}

module.exports = { imageInfo, stripMetadata, prepareImage, crc32, TYPES, MAX_SIDE };
