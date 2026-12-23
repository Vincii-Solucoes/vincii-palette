'use strict';
// Validação dos parâmetros que chegam do main (contrato §1 e §2). O main já confere tipos e tamanhos, mas o motor não
// confia: tudo que não bate vira MailError 'invalid' com uma frase curta em pt-BR.
const net = require('node:net');
const path = require('node:path');
const { mailError } = require('./errors');
const { normalizePin } = require('./tlsprobe');
const { isValidAddress } = require('./compose');
const criteria = require('./criteria');

const CONTROL_RE = /[\u0000-\u001f\u007f]/;
const HOST_RE = /^[a-z0-9.-]{1,253}$/;
const ACCOUNT_RE = /^[A-Za-z0-9_-]{1,100}$/;
const CURSOR_RE = /^(\d{1,20})\.(\d{1,10})$/;
const ATTACHMENT_RE = /^(?:a\d{1,4}|s\d{1,5}(?:\.\d{1,5}){0,20})$/;
const FLAGS = ['\\Seen', '\\Flagged', '\\Answered'];
const DESTINATIONS = ['trash', 'archive', 'junk', 'inbox'];
const MAX_UID = 0xffffffff;
// Message-ID estável do editor (contrato §8): '<algo@domínio>', ASCII imprimível sem espaço nem <>@ dentro das partes.
// A mesma expressão está no main (service.js) e em compose.js: copiada, não importada (processos diferentes).
const MESSAGE_ID_RE = /^<[\x21-\x3b\x3d\x3f\x41-\x7e]{1,190}@[\x21-\x3b\x3d\x3f\x41-\x7e]{1,190}>$/;

const invalid = (message) => mailError('invalid', message);

function accountId(value) {
  if (typeof value !== 'string' || !ACCOUNT_RE.test(value)) throw invalid('Conta de e-mail inválida.');
  return value;
}

/** Texto de uma linha: sem controles, aparado e cortado em max (null/undefined = ''). */
function line(value, max) {
  if (value == null) return '';
  if (typeof value !== 'string') throw invalid('Texto inválido.');
  return value
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
    .slice(0, max);
}

function port(value, label) {
  const n = typeof value === 'string' && /^\d{1,5}$/.test(value) ? Number(value) : value;
  if (!Number.isInteger(n) || n < 1 || n > 65535) throw invalid(`Porta ${label} inválida (use um número de 1 a 65535).`);
  return n;
}

/** { host, port, security, user } de um servidor (IMAP ou SMTP). */
function server(value, label) {
  if (!value || typeof value !== 'object') throw invalid(`Servidor ${label} inválido.`);
  const host = typeof value.host === 'string' ? value.host.trim().toLowerCase() : '';
  if (!HOST_RE.test(host) && !net.isIPv4(host)) throw invalid(`Servidor ${label} inválido.`);
  if (value.security !== 'tls' && value.security !== 'starttls') throw invalid(`Segurança do ${label} inválida (use TLS ou STARTTLS).`);
  const user = value.user == null ? '' : value.user;
  if (typeof user !== 'string' || user.length > 320 || CONTROL_RE.test(user)) throw invalid(`Usuário do ${label} inválido.`);
  return { host, port: port(value.port, label), security: value.security, user: user.trim() };
}

function pin(value, label) {
  if (value == null) return null;
  const normalized = normalizePin(value);
  if (!normalized) throw invalid(`O certificado confiado do ${label} é inválido.`);
  return normalized;
}

/** O objeto `mail` da conta (§1), normalizado. signature e provider não interessam ao motor. */
function config(value) {
  if (!value || typeof value !== 'object') throw invalid('Configuração de e-mail inválida.');
  const email = typeof value.email === 'string' ? value.email.trim() : '';
  if (!isValidAddress(email)) throw invalid('Endereço de e-mail inválido.');
  const pins = value.pins && typeof value.pins === 'object' ? value.pins : {};
  const archive = typeof value.archive === 'string' && value.archive.length >= 1 && value.archive.length <= 1000 && !CONTROL_RE.test(value.archive) ? value.archive : null;
  return {
    email,
    displayName: typeof value.displayName === 'string' ? line(value.displayName, 100) : '',
    imap: server(value.imap, 'IMAP'),
    smtp: server(value.smtp, 'SMTP'),
    pins: { imap: pin(pins.imap, 'IMAP'), smtp: pin(pins.smtp, 'SMTP') },
    sentSaved: value.sentSaved === true || value.sentSaved === false ? value.sentSaved : null,
    archive,
  };
}

/** { password, smtpPassword? } → { password, smtpPassword|null }; null/undefined = sem segredo. */
function secret(value) {
  if (value == null) return null;
  if (typeof value !== 'object') throw invalid('Senha inválida.');
  const ok = (s) => typeof s === 'string' && s.length >= 1 && s.length <= 1000;
  if (!ok(value.password)) throw invalid('Senha inválida.');
  const smtp = value.smtpPassword == null || value.smtpPassword === '' ? null : value.smtpPassword;
  if (smtp !== null && !ok(smtp)) throw invalid('Senha do SMTP inválida.');
  return { password: value.password, smtpPassword: smtp };
}

function folder(value) {
  if (typeof value !== 'string' || !value.length || value.length > 1000 || CONTROL_RE.test(value)) throw invalid('Pasta inválida.');
  return value;
}

// Nome de pasta (criar/renomear): sem controles C0/C1, sem marcas de direção nem invisíveis (o nome apareceria
// diferente do que é: toda a formatação Cf — ZWSP, RLO, U+2060–2064, hífen suave, ALM, U+180E… —, o CGJ U+034F, os
// preenchedores Hangul e os separadores de linha/parágrafo) e sem os curingas do LIST (* %) nem a barra invertida
// (escape de string IMAP em muitos servidores). O delimitador do servidor é conferido pelo motor (depende da conta).
const FOLDER_NAME_MAX = 100;
const FOLDER_INVISIBLE = '\\p{Cf}\\u034f\\u115f\\u1160\\u3164\\uffa0\\u2028\\u2029';
const FOLDER_NAME_BAD_RE = new RegExp(`[\\p{Cc}${FOLDER_INVISIBLE}*%\\\\]`, 'u');
const FOLDER_INVISIBLE_RE = new RegExp(`[${FOLDER_INVISIBLE}]`, 'gu');

/**
 * Chave de comparação de nomes de pasta (repetida?): como o nome aparece na tela — NFKC (largura, ligaduras, espaço
 * não separável), sem invisíveis, espaços juntos — e sem caixa nem acento. "Clientes" + U+2060 bate com "Clientes".
 */
function folderNameKey(value) {
  return String(value == null ? '' : value)
    .normalize('NFKC')
    .replace(FOLDER_INVISIBLE_RE, '')
    .replace(/\s+/gu, ' ')
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .trim();
}

/** Nome de uma pasta (o último pedaço do caminho): NFC, aparado, de 1 a 100 caracteres. */
function folderName(value) {
  if (typeof value !== 'string') throw invalid('Nome de pasta inválido.');
  const name = value.normalize('NFC').trim();
  if (!name) throw invalid('Dê um nome à pasta.');
  if ([...name].length > FOLDER_NAME_MAX) throw invalid(`O nome da pasta pode ter até ${FOLDER_NAME_MAX} caracteres.`);
  if (FOLDER_NAME_BAD_RE.test(name)) throw invalid('O nome não pode ter * % \\ nem caracteres invisíveis.');
  if (name === '.' || name === '..') throw invalid('Esse nome não serve para pasta.');
  return name;
}

/** Pasta de cima (criar/renomear): null = no topo; senão um caminho como o de folder(). */
function parentPath(value) {
  if (value == null) return null;
  return folder(value);
}

/** Contagem confirmada pela tela (apagar pasta: quantas mensagens o usuário viu): inteiro de 0 a 10^7. */
function count(value) {
  if (!Number.isInteger(value) || value < 0 || value > 10000000) throw invalid('Contagem inválida.');
  return value;
}

// Apagar pasta: o que o plano mostrou ao usuário (marcador do Gmail, Lixeira, para sempre)
const DELETE_MODES = ['labels', 'trash', 'forever'];

/** Modo do plano confirmado pela tela (apagar pasta): o motor confere com o que vale agora. */
function deleteMode(value) {
  if (!DELETE_MODES.includes(value)) throw invalid('Pedido inválido.');
  return value;
}

function uid(value) {
  if (!Number.isInteger(value) || value < 1 || value > MAX_UID) throw invalid('Mensagem inválida.');
  return value;
}

/** UIDVALIDITY de um plano (esvaziar): texto só de dígitos, como o cursor da lista o escreve. */
function uidValidity(value) {
  if (typeof value !== 'string' || !/^\d{1,20}$/.test(value)) throw invalid('Pedido inválido.');
  return value;
}

/** Chave da caixa (1.7) que o próprio motor devolveu (boxKey em engine.js): 16 hex minúsculos. */
function box(value) {
  if (typeof value !== 'string' || !/^[0-9a-f]{16}$/.test(value)) throw invalid('Pedido inválido.');
  return value;
}

function uids(value, max = 500) {
  if (!Array.isArray(value) || !value.length || value.length > max) throw invalid(`Lista de mensagens inválida (1 a ${max}).`);
  return [...new Set(value.map(uid))].sort((a, b) => a - b);
}

// Conversa (1.6.0): 'folder' = na própria pasta; 'related' = as respostas na pasta par (Enviados, ou a Entrada vista de
// Enviados). A tela nunca manda ids nem texto: o motor os tira das mensagens.
const THREAD_SCOPES = ['folder', 'related'];
const THREAD_UIDS_MAX = 100;
function threadScope(value) {
  if (!THREAD_SCOPES.includes(value)) throw invalid('Pedido inválido.');
  return value;
}

function flags(value) {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > FLAGS.length) throw invalid('Marcações inválidas.');
  const out = new Set();
  for (const f of value) {
    const hit = typeof f === 'string' ? FLAGS.find((allowed) => allowed.toLowerCase() === f.toLowerCase()) : null;
    if (!hit) throw invalid('Marcação não permitida.');
    out.add(hit);
  }
  return [...out];
}

/** Limite de página: ausente = padrão; inteiro ≥ 1; acima do máximo vira o máximo. */
function limit(value, fallback, max) {
  if (value == null) return fallback;
  if (!Number.isInteger(value) || value < 1) throw invalid('Limite inválido.');
  return Math.min(value, max);
}

/** Cursor opaco "<uidValidity>.<uid>" que o próprio motor devolveu. */
function cursor(value) {
  if (value == null || value === '') return null;
  const m = typeof value === 'string' ? CURSOR_RE.exec(value) : null;
  if (!m || Number(m[2]) < 1 || Number(m[2]) > MAX_UID) throw invalid('Cursor inválido.');
  return { uidValidity: m[1], uid: Number(m[2]) };
}

function query(value) {
  const q = typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim() : '';
  if (!q || q.length > 200) throw invalid('Digite de 1 a 200 caracteres para buscar.');
  return q;
}

/** Texto da busca opcional (com filtros a busca anda sem texto): '' quando ausente; acima de 200 caracteres = erro. */
function queryOptional(value) {
  const q = criteria.cleanQuery(value);
  if (q == null) throw invalid('Digite até 200 caracteres para buscar.');
  return q;
}

/** Filtros da busca (criteria.normalizeFilters): objeto limpo; chave desconhecida ou valor fora da regra = erro. */
function filters(value) {
  const r = criteria.normalizeFilters(value, { isAddress: isValidAddress });
  if (r.error) throw invalid(r.error);
  return r.filters;
}

/** Etiqueta (palavra-chave do Palette). */
function keyword(value) {
  if (typeof value !== 'string' || !criteria.KEYWORD_RE.test(value)) throw invalid('Etiqueta inválida.');
  return value;
}

/** Lista de etiquetas (até 12, sem repetir); ausente = []. */
function keywords(value) {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > 12) throw invalid('Etiquetas inválidas.');
  return [...new Set(value.map(keyword))];
}

function attachmentId(value) {
  if (typeof value !== 'string' || !ATTACHMENT_RE.test(value)) throw invalid('Anexo inválido.');
  return value;
}

/** Caminho escolhido pelo main (diálogo/seletor): absoluto, sem NUL. O motor nunca escolhe caminho. */
function filePath(value) {
  if (typeof value !== 'string' || !value || value.length > 4096 || value.includes('\0') || !path.isAbsolute(value)) throw invalid('Caminho inválido.');
  return value;
}

/** Message-ID pedido para o envio: ausente/'' = null (o motor gera um, sem proteção contra repetição). */
function messageId(value) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string' || value.length > 200 || !MESSAGE_ID_RE.test(value)) throw invalid('Message-ID inválido.');
  return value;
}

/** Prazo de quem pediu (epoch ms posto pelo main: envio e operações da tela); ausente = fallback. */
function deadline(value, fallback) {
  if (value == null) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value)) throw invalid('Pedido inválido.');
  return value;
}

/**
 * Destino do move → { special } ou { folder }. 'trash'|'archive'|'junk'|'inbox' são as especiais; { folder: caminho } é
 * sempre a pasta com esse nome (uma pasta comum chamada "archive" ou "Lixeira" nunca vira a especial); outro texto é o
 * caminho de uma pasta (como até a 1.5).
 */
function destination(value) {
  if (typeof value === 'string' && DESTINATIONS.includes(value)) return { special: value };
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const keys = Object.keys(value);
    if (keys.length !== 1 || keys[0] !== 'folder') throw invalid('Pasta de destino inválida.');
    return { folder: folder(value.folder) };
  }
  return { folder: folder(value) };
}

module.exports = {
  accountId,
  config,
  secret,
  folder,
  uid,
  uids,
  uidValidity,
  box,
  flags,
  limit,
  cursor,
  query,
  queryOptional,
  filters,
  keyword,
  keywords,
  attachmentId,
  filePath,
  destination,
  folderName,
  folderNameKey,
  parentPath,
  count,
  deleteMode,
  DELETE_MODES,
  threadScope,
  THREAD_SCOPES,
  THREAD_UIDS_MAX,
  messageId,
  deadline,
  FLAGS,
  MESSAGE_ID_RE,
  FOLDER_NAME_MAX,
};
