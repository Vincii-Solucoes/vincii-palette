'use strict';
// Cliente de e-mail próprio (desde a 1.5.0), lado do processo principal. O motor IMAP/SMTP (imapflow, nodemailer,
// mailparser) roda num utilityProcess só para o app todo (src/mail/worker.js): parse de mensagem grande ou servidor
// lento nunca travam a barra nem as outras contas. Aqui ficam:
//   - o ciclo de vida do motor (sobe com a 1ª conta de e-mail, recria se cair: 2 s, no máximo 5 vezes em 5 min) e o RPC
//     com prazo por método;
//   - as senhas (secrets.js: safeStorage assíncrono; o motor só as recebe na memória);
//   - os eventos do motor: estado da conexão (o "!" da barra quando a senha é recusada), não lidas da Entrada (badge),
//     e-mail novo (notificação agrupada, respeitando silenciar e a conta na tela) e configuração descoberta (pasta de
//     arquivo, Enviados gravado pelo servidor);
//   - os canais mail:* da tela de e-mail (src/preload/mail.js), sempre com o remetente conferido (view principal de uma
//     conta de e-mail, na página local da tela: handleMail/onMail, num lugar só) e os parâmetros validados — a conta
//     nunca vem da tela. Os métodos do mail:call estão numa tabela só (SCREEN: o que vai ao motor, com prazo, e o que o
//     main resolve);
//   - os dados por recurso em userData/mail/<recurso>/ (removeAccountData ao remover a conta, faxina na partida);
//   - os canais shell:mail-discover/shell:mail-test do formulário da barra.
// Diagnóstico em calls.log como `e-mail conta="X" …`: estado, host, código de erro — nunca senha, endereço de terceiros,
// assunto ou corpo.
const crypto = require('node:crypto');
const dns = require('node:dns');
const fs = require('node:fs');
const path = require('node:path');
const { fileURLToPath } = require('node:url');
const { X509Certificate } = require('node:crypto');
const { dialog, ipcMain, net, powerSaveBlocker, session, shell, utilityProcess, safeStorage: systemSafeStorage } = require('electron');
const { createSecrets, createFakeSafeStorage } = require('./secrets');
const { createContacts } = require('./contacts');
const { createSignatures, REV_RE: SIG_REV_RE } = require('./signatures');
const { createTemplates } = require('./templates');
const { createScheduler } = require('./scheduler');
const { cleanPaneWidths, paneWidthsPatch } = require('./panes');
const { ACCOUNT_COLORS } = require('../constants');
const autoconfig = require('./autoconfig');
const presets = require('./presets');
const { MAIL_HOME } = require('../accounts');

const WORKER_PATH = path.join(__dirname, '..', '..', 'mail', 'worker.js');

/**
 * Caminho de arquivo normalizado de uma URL file: (sem # nem ?), para comparar páginas locais: no Windows a letra do
 * drive e o resto podem vir com outra caixa ou outro escape (OneDrive, acentos), então a URL exata não serve.
 */
function fileKey(url) {
  try {
    const u = new URL(String(url || ''));
    if (u.protocol !== 'file:') return null;
    u.hash = '';
    u.search = '';
    const file = path.resolve(fileURLToPath(u));
    return process.platform === 'win32' ? file.toLowerCase() : file;
  } catch {
    return null;
  }
}
const MAIL_HOME_KEY = fileKey(MAIL_HOME);

// ---------- validação da configuração (palette.json) ----------

const HOST_RE = /^[a-z0-9.-]{1,253}$/;
const IPV4_RE = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
const FINGERPRINT_RE = /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/;
const PEM_RE = /^-----BEGIN CERTIFICATE-----\r?\n[A-Za-z0-9+/=\r\n]+-----END CERTIFICATE-----\s*$/;
const CONTROL_RE = /[\u0000-\u001f\u007f]/;
const SECURITIES = ['tls', 'starttls'];
/** Modos de apagar pasta (o mesmo DELETE_MODES do src/mail/validate.js; o main não carrega o motor). */
const DELETE_MODES = ['labels', 'trash', 'forever'];

/** Servidor: nome DNS (com ou sem ponto, ex.: "mail" na rede do contêiner de teste) ou IPv4; sem esquema nem espaço. */
function sanitizeHost(value) {
  const host = String(value == null ? '' : value).trim().toLowerCase().replace(/\.$/, '');
  if (!HOST_RE.test(host)) return null;
  if (host.split('.').some((label) => !label || label.length > 63 || label.startsWith('-') || label.endsWith('-'))) return null;
  if (/^[\d.]+$/.test(host) && !IPV4_RE.test(host)) return null; // só números: tem de ser um IPv4 de verdade
  return host;
}

function sanitizePort(value) {
  const port = typeof value === 'string' && /^\d{1,5}$/.test(value.trim()) ? Number(value.trim()) : value;
  return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : null;
}

function sanitizeUser(value, email, allowEmpty) {
  const user = String(value == null ? '' : value).trim();
  if (user.length > 320 || CONTROL_RE.test(user)) return null;
  return user || (allowEmpty ? '' : email);
}

function sanitizeServer(input, email, allowEmptyUser) {
  if (!input || typeof input !== 'object') return null;
  const host = sanitizeHost(input.host);
  const port = sanitizePort(input.port);
  const security = SECURITIES.includes(input.security) ? input.security : null;
  const user = sanitizeUser(input.user, email, allowEmptyUser);
  if (!host || !port || !security || user == null) return null;
  return { host, port, security, user };
}

/** Certificado confiado pelo usuário: impressão SHA-256 e PEM que batem entre si; qualquer outra coisa = sem fixação. */
function sanitizePin(input) {
  if (!input || typeof input !== 'object') return null;
  const fingerprint256 = String(input.fingerprint256 || '').trim().toUpperCase();
  const pem = String(input.pem || '').trim();
  if (!FINGERPRINT_RE.test(fingerprint256) || pem.length > 20000 || !PEM_RE.test(pem)) return null;
  try {
    if (new X509Certificate(pem).fingerprint256 !== fingerprint256) return null;
  } catch {
    return null;
  }
  return { fingerprint256, pem: `${pem}\n` };
}

const cleanLine = (value, max) => String(value == null ? '' : value).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);
const cleanSignature = (value) => String(value == null ? '' : value).replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').slice(0, 2000);
const sameServer = (a, b) => !!a && !!b && a.host === b.host && a.port === b.port;
/** sig do modal "Nome e assinatura" → { kind, alt, width, link, imageToken?, importToken? } | null (tipos e tamanhos). */
function sigSpec(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (!['text', 'image', 'html'].includes(raw.kind)) return null;
  if (raw.alt != null && (typeof raw.alt !== 'string' || raw.alt.length > 1000)) return null;
  if (raw.width != null && !(Number.isInteger(raw.width) && raw.width >= 1 && raw.width <= 4000)) return null;
  if (raw.link != null && (typeof raw.link !== 'string' || raw.link.length > 2000)) return null;
  const token = (t) => t == null || (typeof t === 'string' && /^[0-9a-f-]{36}$/.test(t));
  if (!token(raw.imageToken) || !token(raw.importToken)) return null;
  const out = { kind: raw.kind, alt: cleanLine(raw.alt, 300), width: raw.width == null ? null : raw.width, link: raw.link == null ? '' : raw.link.trim() };
  if (raw.imageToken != null) out.imageToken = raw.imageToken;
  if (raw.importToken != null) out.importToken = raw.importToken;
  return out;
}

/**
 * Configuração de e-mail vinda da barra (shell:add, shell:update, shell:mail-test) → objeto limpo para account.mail, ou
 * null se algo essencial não vale. Segurança só 'tls' ou 'starttls'; portas 1..65535; hosts DNS/IPv4; usuário vazio vira o
 * endereço (com allowEmptyUser fica vazio: o teste tenta endereço completo e parte local). Com `previous` (editar): o
 * endereço não muda; a fixação de certificado de um servidor que mudou de host/porta cai; a pasta de arquivo volta a ser
 * descoberta se o IMAP mudou, e "Enviados pelo servidor" se o IMAP ou o host do SMTP mudou. O Gmail/Workspace já começa
 * com "grava sozinho" (ele mesmo põe a cópia em Enviados), mas só com os dois servidores dele (imap.gmail.com +
 * smtp.gmail.com): com outro SMTP fica null e o motor descobre no 1º envio. `smtpSeparate` (há senha de SMTP separada
 * guardada; só o booleano) vem da conta anterior: quem grava a senha o define (conta nova, editar, pedido de senha da tela).
 */
function sanitizeMailConfig(input, { previous = null, allowEmptyUser = false } = {}) {
  if (!input || typeof input !== 'object') return null;
  const who = autoconfig.parseEmail(previous ? previous.email : input.email);
  if (!who) return null;
  const imap = sanitizeServer(input.imap, who.email, allowEmptyUser);
  const smtp = sanitizeServer(input.smtp, who.email, allowEmptyUser);
  if (!imap || !smtp) return null;
  const inputPins = input.pins && typeof input.pins === 'object' ? input.pins : {};
  const prevPins = (previous && previous.pins) || {};
  const pinFor = (key, server) => sanitizePin(inputPins[key]) || (previous && sameServer(server, previous[key]) ? sanitizePin(prevPins[key]) : null);
  const imapSame = !!previous && sameServer(imap, previous.imap) && imap.user === (previous.imap && previous.imap.user);
  // "O servidor grava em Enviados" é do par IMAP + SMTP: trocar o host do SMTP pode mudar isso (Gmail com outro SMTP não
  // guarda nada), então o que foi descoberto antes só vale com o mesmo IMAP e o mesmo host de SMTP
  const smtpSameHost = !!previous && !!previous.smtp && smtp.host === previous.smtp.host;
  const serverSaves = typeof presets.serverSavesSent === 'function' && presets.serverSavesSent(imap.host, smtp.host) === true;
  return {
    email: who.email,
    displayName: input.displayName !== undefined ? cleanLine(input.displayName, 100) : previous ? cleanLine(previous.displayName, 100) : '',
    signature: input.signature !== undefined ? cleanSignature(input.signature) : previous ? cleanSignature(previous.signature) : '',
    imap,
    smtp,
    pins: { imap: pinFor('imap', imap), smtp: pinFor('smtp', smtp) },
    provider: presets.PROVIDER_IDS.includes(input.provider) ? input.provider : previous && presets.PROVIDER_IDS.includes(previous.provider) ? previous.provider : null,
    sentSaved: imapSame && smtpSameHost && typeof previous.sentSaved === 'boolean' ? previous.sentSaved : serverSaves ? true : null,
    archive: imapSame && typeof previous.archive === 'string' ? previous.archive : null,
    smtpSeparate: previous ? !!previous.smtpSeparate : false,
  };
}

/** Message-ID estável do editor (reenvio idempotente): igual em compose.js — copiado, não importado. */
const MESSAGE_ID_RE = /^<[\x21-\x3b\x3d\x3f\x41-\x7e]{1,190}@[\x21-\x3b\x3d\x3f\x41-\x7e]{1,190}>$/; // ASCII visível, sem espaço/<>/@ dentro
const validMessageId = (value) => typeof value === 'string' && value.length <= 200 && MESSAGE_ID_RE.test(value);

/** O que exige reconectar quando muda (servidores, portas, segurança, usuários, certificados), como texto comparável. */
const connectionKey = (m) => JSON.stringify([m.imap, m.smtp, m.pins && m.pins.imap && m.pins.imap.fingerprint256, m.pins && m.pins.smtp && m.pins.smtp.fingerprint256]);

/** Mudou algo que exige reconectar (servidores, usuários, certificados)? */
function connectionChanged(a, b) {
  return !a || !b || connectionKey(a) !== connectionKey(b);
}

// ---------- erros e estados do motor ----------

const ERROR_CODES = ['auth', 'tls-untrusted', 'tls-expired', 'tls-pin', 'connect', 'protocol', 'not-found', 'too-large', 'invalid', 'offline', 'canceled', 'unsupported', 'stale', 'unknown'];
const ERROR_TEXT = {
  auth: 'Usuário ou senha recusados.',
  'tls-untrusted': 'O certificado do servidor não é confiável.',
  'tls-expired': 'O certificado do servidor venceu.',
  'tls-pin': 'O certificado do servidor mudou.',
  connect: 'Não foi possível conectar ao servidor.',
  protocol: 'O servidor respondeu algo inesperado.',
  'not-found': 'A pasta ou a mensagem não existe mais.',
  'too-large': 'Grande demais para o servidor de e-mail.',
  invalid: 'Pedido inválido.',
  offline: 'Sem conexão com o servidor de e-mail no momento.',
  canceled: 'A operação foi cancelada.',
  unsupported: 'O servidor de e-mail não aceita isso.',
  stale: 'Não dá mais para desfazer: a pasta mudou no servidor.',
  unknown: 'Erro inesperado no e-mail.',
};
const STATES = ['connecting', 'online', 'offline', 'auth', 'tls', 'error'];
const fail = (code, message) => ({ ok: false, error: { code, message: message || ERROR_TEXT[code] } });

const shortText = (value, max) => (typeof value === 'string' ? value.slice(0, max) : value == null ? undefined : String(value).slice(0, max));
/** Certificado do servidor (cartão "Confiar neste certificado"): só campos simples, com tamanho limitado. */
function cleanCert(cert) {
  if (!cert || typeof cert !== 'object') return undefined;
  const out = {};
  for (const key of ['host', 'fingerprint256', 'subject', 'issuer', 'validFrom', 'validTo', 'reason']) if (cert[key] != null) out[key] = shortText(cert[key], 1000);
  if (typeof cert.pem === 'string' && cert.pem.length <= 20000) out.pem = cert.pem;
  if (Number.isInteger(cert.port)) out.port = cert.port;
  if (typeof cert.selfSigned === 'boolean') out.selfSigned = cert.selfSigned;
  if (Array.isArray(cert.altNames)) out.altNames = cert.altNames.slice(0, 50).map((n) => shortText(n, 300));
  return out;
}

/** Pastas renomeadas/apagadas ([{ from, to|null }], até 500): só textos curtos, sem controles. */
function cleanMoved(list) {
  if (!Array.isArray(list)) return [];
  const ok = (v) => typeof v === 'string' && v.length > 0 && v.length <= 1000 && !CONTROL_RE.test(v);
  return list.slice(0, 500).filter((m) => m && typeof m === 'object' && ok(m.from) && (m.to === null || ok(m.to))).map((m) => ({ from: m.from, to: m.to }));
}

function cleanError(error) {
  const e = error && typeof error === 'object' ? error : {};
  const code = ERROR_CODES.includes(e.code) ? e.code : 'unknown';
  const out = { code, message: typeof e.message === 'string' && e.message ? e.message.slice(0, 500) : ERROR_TEXT[code] };
  if (code.startsWith('tls') && e.detail) out.detail = cleanCert(e.detail);
  // Recusa do servidor de envio (1.6.0): limite de envios, passageira ou definitiva — o agendador decide quando tentar de novo
  if (code === 'protocol' && e.detail && typeof e.detail === 'object' && ['limit', 'later', 'refused'].includes(e.detail.smtp)) out.smtp = e.detail.smtp;
  else if (code === 'protocol' && ['limit', 'later', 'refused'].includes(e.smtp)) out.smtp = e.smtp;
  // Apagar pasta que parou no meio: as que já saíram do servidor vão junto do erro (a tela e o main esquecem delas)
  if (!code.startsWith('tls') && e.detail && typeof e.detail === 'object' && Array.isArray(e.detail.moved)) {
    const moved = cleanMoved(e.detail.moved);
    if (moved.length) out.moved = moved;
  }
  // Esvaziar (1.7): a fatia que parou no meio diz quantas já tinha tirado — só esse inteiro chega à tela
  if (!code.startsWith('tls') && e.detail && typeof e.detail === 'object' && Number.isInteger(e.detail.deleted) && e.detail.deleted > 0 && e.detail.deleted <= 10000000) out.deleted = e.detail.deleted;
  return out;
}

function cleanState(data) {
  if (!data || typeof data !== 'object' || !STATES.includes(data.state)) return null;
  const out = { state: data.state };
  if (typeof data.message === 'string' && data.message) out.message = data.message.slice(0, 300);
  if (data.error) out.error = cleanError(data.error);
  if (Number.isFinite(data.retryIn) && data.retryIn >= 0) out.retryIn = Math.min(Math.round(data.retryIn), 60 * 60 * 1000);
  return out;
}

// ---------- validação dos pedidos da tela ----------

const text = (value, max, min = 0) => (typeof value === 'string' && value.length >= min && value.length <= max && !CONTROL_RE.test(value) ? value : null);
const isUid = (value) => Number.isInteger(value) && value > 0 && value <= 0xffffffff;
// 1.7: a UIDVALIDITY (texto de dígitos) e a caixa (boxKey do motor: 16 hex) que a tela recebeu com a lista, o plano ou
// o mover e devolve com o que age nessas UIDs; a comparação é do motor, aqui só o formato
const isValidityText = (value) => typeof value === 'string' && /^\d{1,20}$/.test(value);
const isBox = (value) => typeof value === 'string' && /^[0-9a-f]{16}$/.test(value);

/**
 * { uidValidity?, box? } do pedido (mover e apagar de vez): os dois opcionais, a uidValidity só com a caixa; ausente =
 * sem a chave. → o par limpo, ou null (formato errado: invalid sem RPC).
 */
function uidGuard(p) {
  const hasValidity = p.uidValidity !== undefined;
  const hasBox = p.box !== undefined;
  if ((hasValidity && !isValidityText(p.uidValidity)) || (hasBox && !isBox(p.box)) || (hasValidity && !hasBox)) return null;
  return { ...(hasValidity ? { uidValidity: p.uidValidity } : {}), ...(hasBox ? { box: p.box } : {}) };
}
const FLAGS = ['\\Seen', '\\Flagged', '\\Answered'];
const MAX_BODY = 2 * 1024 * 1024;
const MAX_ATTACHMENTS = 50;
const MAX_ATTACH_BYTES = 25 * 1024 * 1024;
// Arquivo escolhido ou arrastado: quanto o token vale (o editor pode ficar aberto com o anexo por horas)
const ATTACH_TTL = 24 * 60 * 60 * 1000;
const DROP_STAT_MS = 10000; // disco de rede que não responde: o arquivo solto fica de fora
const DROP_COPY_BYTES = 4 * MAX_ATTACH_BYTES; // o que um arrasto copia da pasta temporária do sistema (cada um até 25 MB)
const DROP_RAISE_MS = 2000; // demorou mais que isso para ler: a pessoa já pode estar em outra coisa, e a janela fica

function uidList(value, max = 500) {
  if (!Array.isArray(value) || !value.length || value.length > max || !value.every(isUid)) return null;
  return [...new Set(value)];
}

// Conversa (1.6.0): escopos e quantas UIDs a tela manda (as que ela conhece na pasta)
const THREAD_SCOPES = ['folder', 'related'];
const THREAD_UIDS_MAX = 100;

function addressList(value) {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > 100) return null;
  const out = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') return null;
    const who = autoconfig.parseEmail(item.address);
    if (!who) return null;
    out.push({ name: cleanLine(item.name, 200), address: who.email });
  }
  return out;
}

const msgRef = (value) => (value == null ? null : value && typeof value === 'object' && text(value.folder, 1000, 1) && isUid(value.uid) ? { folder: value.folder, uid: value.uid } : undefined);
const pageLimit = (value) => (value == null ? 50 : Number.isInteger(value) && value >= 1 && value <= 100 ? value : null);
const plainObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);

// Filtros da busca (1.6.0). As regras finas (data que existe, de 1990 a amanhã, since antes de before) são do motor
// (src/mail/criteria.js); aqui: chaves conhecidas, tipos e tamanhos, e a etiqueta tem de ser uma da conta.
// KEYWORD_RE copiada de criteria.js (processos diferentes: o main não carrega o motor)
const FILTER_KEYS = ['unseen', 'flagged', 'attachments', 'keyword', 'contact', 'since', 'before'];
const KEYWORD_RE = /^palette_[a-z0-9_]{1,40}$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Filtros da tela → objeto limpo ({} = sem filtros) ou null (inválido). tags = etiquetas da conta (account.mail.tags). */
function screenFilters(raw, tags) {
  if (raw == null) return {};
  if (!plainObject(raw)) return null;
  const keys = Object.keys(raw);
  if (keys.length > FILTER_KEYS.length || !keys.every((k) => FILTER_KEYS.includes(k))) return null;
  const out = {};
  for (const key of ['unseen', 'flagged', 'attachments']) {
    if (!Object.hasOwn(raw, key)) continue;
    if (raw[key] !== true) return null;
    out[key] = true;
  }
  if (Object.hasOwn(raw, 'keyword')) {
    const keyword = raw.keyword;
    if (typeof keyword !== 'string' || !KEYWORD_RE.test(keyword) || !Array.isArray(tags) || !tags.some((t) => t && t.keyword === keyword)) return null;
    out.keyword = keyword;
  }
  if (Object.hasOwn(raw, 'contact')) {
    const who = typeof raw.contact === 'string' && raw.contact.length <= 254 ? autoconfig.parseEmail(raw.contact) : null;
    if (!who) return null;
    out.contact = who.email;
  }
  for (const key of ['since', 'before']) {
    if (!Object.hasOwn(raw, key)) continue;
    if (typeof raw[key] !== 'string' || !DAY_RE.test(raw[key])) return null;
    out[key] = raw[key];
  }
  return out;
}

// Etiquetas por conta (1.6.0): account.mail.tags = [{ id, keyword, name, color }], até 12, nomes sem repetir (sem
// diferenciar maiúsculas), cor da paleta das contas (ACCOUNT_COLORS = --c1..--c8 da tela). A palavra-chave (keyword) é
// do main: nasce do nome quando a etiqueta é criada e nunca muda (renomear mantém as marcas no servidor); a tela nunca
// manda palavra-chave. Apagar a etiqueta não mexe nas mensagens (a tela só deixa de mostrar a marca); criar de novo
// com o mesmo nome traz as marcas de volta. Nunca se cria etiqueta a partir de uma palavra-chave que está no servidor.
const TAGS_MAX = 12;
const TAG_NAME_MAX = 32;
const TAG_ID_RE = /^[a-z0-9]{1,16}$/;
// Controles, marcas de direção e invisíveis; o ZWJ (U+200D) só sai fora de uma sequência de emoji (👩‍💻 fica inteiro)
const TAG_NAME_STRIP_RE = /(?!(?<=\p{Extended_Pictographic}[\p{M}\p{Emoji_Modifier}]*)\u200d(?=\p{Extended_Pictographic}))[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\u034f\u115f\u1160\u3164\uffa0]/gu;
const tagKey = (name) => name.toLocaleLowerCase('pt-BR');

/** Nome de etiqueta: sem controles, marcas de direção nem invisíveis, espaços juntos, de 1 a 32 caracteres; senão null. */
function tagName(value) {
  if (typeof value !== 'string' || value.length > 400) return null;
  const name = value.replace(TAG_NAME_STRIP_RE, '').replace(/\s+/g, ' ').trim();
  const len = [...name].length;
  return len >= 1 && len <= TAG_NAME_MAX ? name : null;
}

/** Hash curto do nome (NFKC, minúsculas): o mesmo nome dá sempre o mesmo, em qualquer máquina. */
const nameHash = (name, size) => crypto.createHash('sha256').update(name.normalize('NFKC').toLocaleLowerCase('pt-BR')).digest('hex').slice(0, size);

/**
 * palette_ + o nome em ASCII (NFKD sem acentos, minúsculas, letras e dígitos ligados por _). Determinística: criar de
 * novo com o mesmo nome (aqui ou em outra máquina) traz as marcas de volta. Nome sem letra latina (Работа, 日本, 🔥) =
 * palette_t + hash do nome. Colisão com outra etiqueta (nomes que só diferem em pontuação) = sufixo do hash do nome
 * inteiro, nunca _2/_3: um nome diferente não herda as marcas de uma etiqueta apagada.
 */
function tagKeyword(name, used) {
  const slug = name
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .join('_')
    .slice(0, 30)
    .replace(/_+$/, '');
  const base = slug ? `palette_${slug}` : `palette_t${nameHash(name, 12)}`;
  if (!used.has(base)) return base;
  const hashed = `${base.slice(0, 31)}_${nameHash(name, 8)}`;
  if (!used.has(hashed)) return hashed;
  return `palette_t${crypto.randomBytes(6).toString('hex')}`;
}

/** Etiquetas guardadas (palette.json de qualquer versão) → lista limpa: o que não passa sai, nunca é consertado por cima. */
function cleanStoredTags(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const keywords = new Set();
  const names = new Set();
  const ids = new Set();
  for (const t of raw.slice(0, 50)) {
    if (!plainObject(t)) continue;
    const name = tagName(t.name);
    if (!name || typeof t.keyword !== 'string' || !KEYWORD_RE.test(t.keyword) || typeof t.id !== 'string' || !TAG_ID_RE.test(t.id)) continue;
    if (keywords.has(t.keyword) || names.has(tagKey(name)) || ids.has(t.id)) continue;
    keywords.add(t.keyword);
    names.add(tagKey(name));
    ids.add(t.id);
    out.push({ id: t.id, keyword: t.keyword, name, color: ACCOUNT_COLORS.includes(t.color) ? t.color : ACCOUNT_COLORS[ACCOUNT_COLORS.length - 1] });
    if (out.length >= TAGS_MAX) break;
  }
  return out;
}

/**
 * Lista nova de etiquetas vinda da tela ([{ id?, name, tone }], tone = 1..8 da paleta) contra as atuais → { tags } ou
 * { error }. id conhecido = a mesma etiqueta (mantém a palavra-chave); sem id = nova (palavra-chave criada aqui). Id
 * desconhecido, repetido, nome fora da regra ou repetido, cor fora da paleta e mais de 12 são recusados.
 */
function sanitizeTags(input, previous) {
  const bad = (message) => ({ error: { code: 'invalid', message } });
  if (!Array.isArray(input)) return bad('Etiquetas inválidas.');
  if (input.length > TAGS_MAX) return bad('Até 12 etiquetas por conta.');
  const prevById = new Map(previous.map((t) => [t.id, t]));
  const items = [];
  const names = new Set();
  const ids = new Set();
  for (const item of input) {
    if (!plainObject(item)) return bad('Etiquetas inválidas.');
    const name = tagName(item.name);
    if (!name) return bad('O nome da etiqueta tem de ter de 1 a 32 caracteres.');
    if (names.has(tagKey(name))) return bad('Já existe uma etiqueta com esse nome.');
    names.add(tagKey(name));
    if (!Number.isInteger(item.tone) || item.tone < 1 || item.tone > ACCOUNT_COLORS.length) return bad('Cor inválida.');
    let prev = null;
    if (item.id != null) {
      prev = typeof item.id === 'string' ? prevById.get(item.id) : null;
      if (!prev || ids.has(prev.id)) return bad('Etiqueta inválida.');
      ids.add(prev.id);
    }
    items.push({ prev, name, color: ACCOUNT_COLORS[item.tone - 1] });
  }
  const used = new Set(items.filter((x) => x.prev).map((x) => x.prev.keyword));
  const tags = items.map((x) => {
    if (x.prev) return { id: x.prev.id, keyword: x.prev.keyword, name: x.name, color: x.color };
    const keyword = tagKeyword(x.name, used);
    used.add(keyword);
    let id;
    do id = crypto.randomBytes(5).toString('hex');
    while (prevById.has(id) || ids.has(id));
    ids.add(id);
    return { id, keyword, name: x.name, color: x.color };
  });
  return { tags, created: items.filter((x) => !x.prev).length, removed: previous.filter((t) => !ids.has(t.id)).length };
}

/** Etiqueta como a tela vê: tone = posição da cor na paleta (--c1..--c8). */
const tagView = (t) => ({ id: t.id, keyword: t.keyword, name: t.name, tone: Math.max(1, ACCOUNT_COLORS.indexOf(t.color) + 1) });

/** Destino do mover: 'trash'|'archive'|'junk'|'inbox' ou caminho (texto), ou { folder: caminho } (sempre a pasta). */
function moveTarget(value) {
  if (typeof value === 'string') return text(value, 1000, 1);
  if (plainObject(value) && Object.keys(value).length === 1 && text(value.folder, 1000, 1)) return { folder: value.folder };
  return null;
}

/** Nome de arquivo sem separadores, controles, marcas de direção (escondem a extensão) nem só pontos. */
function safeFilename(name) {
  let out = String(name == null ? '' : name)
    .replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '_')
    .trim()
    .replace(/^\.+$/, '');
  if (out.length > 180) {
    const ext = path.extname(out).slice(0, 20);
    out = out.slice(0, 180 - ext.length) + ext;
  }
  return out || 'anexo';
}

// Abrir anexo direto: só documentos, imagens e mídia comuns. Nada de executável, script, atalho, HTML/SVG ou compactado.
const SAFE_OPEN_EXTENSIONS = new Set(['pdf', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'heic', 'txt', 'csv', 'ics', 'vcf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'odt', 'ods', 'odp', 'rtf', 'mp3', 'm4a', 'wav', 'mp4', 'mov']);
const canOpen = (filename) => SAFE_OPEN_EXTENSIONS.has(path.extname(filename).slice(1).toLowerCase());

function uniquePath(dir, name) {
  const ext = path.extname(name);
  const base = name.slice(0, name.length - ext.length);
  let candidate = path.join(dir, name);
  for (let i = 2; fs.existsSync(candidate); i++) candidate = path.join(dir, `${base} (${i})${ext}`);
  return candidate;
}

const ZONE_IDENTIFIER = '[ZoneTransfer]\r\nZoneId=3\r\n';
const quarantineValue = () => `0081;${Math.floor(Date.now() / 1000).toString(16)};Palette;`;

/**
 * Marca o arquivo como vindo da internet (Mark of the Web / quarentena): o Office abre anexos em Modo Protegido.
 * → Promise que sempre resolve (no macOS espera o xattr, até 2 s): quem vai deixar o arquivo só leitura espera antes,
 * porque a marca num arquivo só leitura falha ("Permission denied").
 */
function markDownloaded(file) {
  try {
    if (process.platform === 'win32') fs.writeFileSync(`${file}:Zone.Identifier`, ZONE_IDENTIFIER);
    else if (process.platform === 'darwin') {
      return new Promise((resolve) => {
        try {
          require('node:child_process').execFile('/usr/bin/xattr', ['-w', 'com.apple.quarantine', quarantineValue(), file], { timeout: 2000 }, () => resolve());
        } catch {
          resolve();
        }
      });
    }
  } catch {}
  return Promise.resolve();
}

/**
 * markDownloaded síncrono (resgate de anexo editado: roda também no will-quit do desligamento, que não espera nada).
 * → true se marcou (ou se o sistema não tem marca: Linux); false se falhou — num arquivo só leitura tanto o xattr
 * quanto o Zone.Identifier falham ("Permission denied").
 */
function markDownloadedSync(file) {
  try {
    if (process.platform === 'win32') fs.writeFileSync(`${file}:Zone.Identifier`, ZONE_IDENTIFIER);
    else if (process.platform === 'darwin') require('node:child_process').execFileSync('/usr/bin/xattr', ['-w', 'com.apple.quarantine', quarantineValue(), file], { timeout: 2000, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

/** Marca "este anexo chegou a abrir" gravada ao lado dele em mail-tmp/<pasta>/ (ver rescueEdited). */
const OPENED_MARK = '.opened';
/** Nome que nunca é anexo aberto: a própria marca, temporários do motor (.<nome>.<hex>.part) e ocultos em geral. */
const isTempName = (name) => name.startsWith('.') || /\.part$/i.test(name);
/**
 * Nome que nunca vai para Downloads ao lado de um anexo aberto: os de isTempName (inclusive .~lock.<nome># do
 * LibreOffice e ._* do macOS) e os rascunhos e travas dos editores (~$<nome> do Office, *.tmp, *.swp).
 */
const isScratchName = (name) => isTempName(name) || name.startsWith('~$') || /\.(tmp|swp)$/i.test(name);

/** Lê a marca de uma pasta de mail-tmp: { name, mtimeMs } (o anexo aberto e o mtime dele já só leitura) ou null. */
function readOpenedMark(dir) {
  try {
    const raw = fs.readFileSync(path.join(dir, OPENED_MARK), 'utf8');
    if (raw.length > 4096) return null;
    const mark = JSON.parse(raw);
    if (!mark || typeof mark !== 'object' || typeof mark.name !== 'string' || !Number.isFinite(mark.mtimeMs)) return null;
    if (!mark.name || mark.name !== path.basename(mark.name) || isTempName(mark.name)) return null;
    return { name: mark.name, mtimeMs: mark.mtimeMs };
  } catch {
    return null;
  }
}

/** Move (rename; entre volumes, copia e apaga). */
function moveFile(from, to) {
  try {
    fs.renameSync(from, to);
  } catch (e) {
    if (e.code !== 'EXDEV') throw e;
    fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
    fs.rmSync(from, { force: true });
  }
}

// ---------- serviço ----------

// Prazos do main para o que só o main pede ao motor; os da tela estão na tabela SCREEN (dentro do serviço). send: acima
// do prazo do motor (até ~60 s antes do SMTP + 150 s de SMTP), que recebe `deadline` = agora + 235 s e recusa começar o
// SMTP se não daria tempo — o main nunca desiste de um envio que ainda pode sair
const SEND_TIMEOUT = 240000;
const SEND_DEADLINE_MARGIN = 5000;
const SCREEN_TIMEOUT = 60000; // lista, busca, abrir, pastas
const QUICK_TIMEOUT = 30000; // marcar, mover, apagar (e o padrão de qualquer método sem prazo próprio)
const FOLDER_DELETE_TIMEOUT = 180000; // apagar pasta: mover as mensagens para a Lixeira e apagar subpasta por subpasta
const TIMEOUTS = { saveAttachment: 180000, test: 30000, shutdown: 2500, ping: 15000, contactsSeed: 60000, signatureClean: 15000, signaturePreview: 15000, findSent: 45000, stageForward: 180000, memory: 3000 };
const NO_PROBE = ['shutdown', 'test', 'ping', 'memory'];
const SCHEDULE_ACTIONS = ['open', 'sendNow', 'sendAnyway', 'check', 'edit', 'cancel', 'restore', 'delete', 'reschedule']; // prazo estourado nesses não dispara o vigia de travamento
// Pedidos da tela (menos send e reconnect) e saveAttachment levam `deadline` = agora + prazo do método no main − esta
// folga: o motor recusa o que não começou até 1 s antes dele, e nada acontece no servidor (nem arquivo aparece no disco)
// depois que a tela já mostrou o erro
const SCREEN_DEADLINE_MARGIN = 2000;
const SEND_TIMEOUT_TEXT = 'Não deu para confirmar o envio: o e-mail demorou demais para responder. Confira em Enviados antes de enviar de novo.';
const SEND_RESTART_TEXT = 'O e-mail reiniciou durante o envio: a mensagem pode ter saído. Confira em Enviados antes de enviar de novo.';
const DUPLICATE_TEXT = 'Este e-mail já está no Palette.';
// Recursos com dados por conta em userData/mail/<recurso>/ (nome de pasta seguro) e a lista de contas removidas cuja
// limpeza ainda não terminou (refeita na partida)
const FEATURE_RE = /^[a-z][a-z0-9-]{0,30}$/;
const REMOVED_FILE = 'removed.json';

/** Há senha de SMTP separada de verdade? Igual à da conta não conta: o cofre descarta (`cleanSecret`). */
const hasSeparateSmtp = (s) => !!(s && typeof s.smtpPassword === 'string' && s.smtpPassword && s.smtpPassword !== s.password);
// A sessão da descoberta automática só fala https (inclusive nos redirecionamentos): uma vez por processo
const guardedDiscoverSessions = new WeakSet();

function createMailService({ app, store, manager, notify, showAccount, logCall, pickFiles = null, pickSave = null, getWin, raiseWindow = null, isSmoke = false, setSetting = null, isSuspended = () => false, isOnline = () => net.isOnline(), blocker = null }) {
  const userData = app.getPath('userData');
  const tmpRoot = path.join(userData, 'mail-tmp');
  const log = (message) => logCall(`e-mail ${message}`);
  const nameOf = (id) => ((manager.find(id) || {}).name || '?').replace(/"/g, "'");
  const isMailAccount = (id) => typeof id === 'string' && !!manager.find(id) && manager.serviceOf(id) === 'mail';
  const mailAccounts = () => manager.accounts.filter((a) => manager.serviceOf(a.id) === 'mail' && a.mail);
  const settings = () => store.get('settings') || {};

  // Smoke: safeStorage falso (sem Keychain) só quando pedido; senhas só na memória por variável de ambiente
  const useFakeStorage = !!isSmoke && process.env.PALETTE_MAIL_FAKE_SAFESTORAGE === '1';
  const secrets = createSecrets({
    dir: path.join(userData, 'mail'),
    safeStorage: useFakeStorage ? createFakeSafeStorage() : systemSafeStorage,
    memoryOnly: process.env.PALETTE_MAIL_MEMORY_SECRETS === '1',
    onChange: () => manager.emit('change', manager.state()), // a barra recebe o novo mailStorage
    onLog: log,
  });

  // Geração de cada conta: muda a cada senha gravada (por qualquer caminho, inclusive o smoke) e a cada troca de
  // servidor/usuário (onAccountUpdated). O pedido de senha da tela confere antes de gravar o que testou (saveAccepted):
  // se a conta foi editada enquanto testava, gravar regravaria a senha velha por cima da nova e mandaria a senha de
  // um servidor ao outro
  const generations = new Map(); // id → contador
  const generationOf = (id) => generations.get(id) || 0;
  const bumpGeneration = (id) => generations.set(id, generationOf(id) + 1);
  const saveSecret = secrets.save;
  secrets.save = (id, secret) => {
    bumpGeneration(id);
    return saveSecret(id, secret);
  };

  const opened = new Map(); // anexo aberto nesta sessão (caminho em mail-tmp) → mtimeMs depois de ficar só leitura

  /**
   * Anexos abertos são cópias só leitura (como no Thunderbird: o editor pede "Duplicar"/"Salvar como"). Rede de
   * segurança antes de apagar mail-tmp, só nas pastas de um anexo que chegou a abrir:
   *   - o anexo aberto que mudou desde então (mtime diferente do registrado) ou voltou a ser gravável vai para Downloads;
   *   - qualquer outro arquivo comum da pasta também: o "Salvar como" do Word/LibreOffice sugere a pasta do original, e
   *     o motor só grava ali o próprio anexo — o resto veio do usuário ou do editor depois de abrir. Ficam de fora os
   *     rascunhos e travas do editor e os temporários (isScratchName), pastas e atalhos (symlink nunca é seguido).
   * Tudo com nome único e a marca de "veio da internet" de novo. Pasta de anexo aberto = `known` (ao sair: o registro
   * desta sessão, anexo → mtime) ou a marca .opened dela (partida depois de uma queda; ao sair, pasta de outra sessão
   * que ficou para trás no Windows). Pasta sem nenhum dos dois é de um anexo que nunca chegou a abrir (queda entre
   * gravar e deixar só leitura, ou .part do motor) e só é apagada — nada que o usuário não abriu vai parar em Downloads.
   * Nunca loga o nome.
   */
  function rescueEdited(known) {
    let dirs;
    try {
      dirs = fs.readdirSync(tmpRoot, { withFileTypes: true });
    } catch {
      return;
    }
    // Registro desta sessão agrupado por pasta: pasta → (nome do anexo → mtime depois de ficar só leitura)
    const knownDirs = new Map();
    for (const [full, mtimeMs] of known || []) {
      const dirPath = path.dirname(full);
      if (!knownDirs.has(dirPath)) knownDirs.set(dirPath, new Map());
      knownDirs.get(dirPath).set(path.basename(full), mtimeMs);
    }
    for (const dir of dirs) {
      if (!dir.isDirectory()) continue; // Dirent é do próprio item: pasta-atalho (symlink) não entra
      const dirPath = path.join(tmpRoot, dir.name);
      let attachments = knownDirs.get(dirPath) || null;
      if (!attachments) {
        // A marca vale mesmo sem o anexo na pasta: no Windows a limpeza da saída pode ter apagado o anexo e ficado com a
        // cópia do "Salvar como" presa (aberta no editor). A marca só existe numa pasta criada pelo mail:open-attachment
        const mark = readOpenedMark(dirPath);
        if (mark) attachments = new Map([[mark.name, mark.mtimeMs]]);
      }
      if (!attachments) continue; // nunca chegou a abrir: só é apagada
      let files;
      try {
        files = fs.readdirSync(dirPath, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const file of files) {
        if (!file.isFile()) continue; // pastas e atalhos ficam (e são apagados com mail-tmp)
        const before = attachments.get(file.name);
        const attachment = before !== undefined;
        if (!attachment && isScratchName(file.name)) continue;
        const full = path.join(dirPath, file.name);
        let st;
        try {
          st = fs.lstatSync(full); // sem seguir atalho: se virou symlink depois do readdir, fica
        } catch {
          continue;
        }
        if (!st.isFile()) continue;
        if (attachment && (st.mode & 0o222) === 0 && st.mtimeMs === before) continue; // anexo intacto: só é apagado
        const what = attachment ? 'anexo editado' : 'arquivo salvo ao lado do anexo';
        try {
          const target = uniquePath(app.getPath('downloads'), file.name);
          moveFile(full, target);
          // Marca de "veio da internet" antes de voltar a ser editável; num arquivo ainda só leitura ela falha (xattr e
          // Zone.Identifier pedem escrita) e é posta logo depois do chmod — o arquivo nunca fica em Downloads sem ela
          const marked = markDownloadedSync(target);
          try {
            fs.chmodSync(target, (st.mode & 0o7777) | 0o200); // em Downloads volta a ser editável
          } catch {}
          if (!marked && !markDownloadedSync(target)) log(`${what} sem marca de download`);
          log(`${what} movido para Downloads`);
        } catch (e) {
          log(`${what} não foi movido (${e.code || 'erro'})`);
        }
      }
    }
  }

  /**
   * Apaga mail-tmp. No Windows um arquivo só leitura pode não sair: tira o atributo antes e, se mesmo assim não sair
   * (aberto em outro app), devolve o "só leitura" e deixa a pasta com a marca .opened — a próxima partida compara o mtime
   * com o da marca (editado vai para Downloads; intacto é apagado).
   */
  function removeTmp() {
    if (process.platform === 'win32') {
      let dirs = [];
      try {
        dirs = fs.readdirSync(tmpRoot, { withFileTypes: true });
      } catch {}
      let kept = false;
      for (const dir of dirs) {
        if (!dir.isDirectory()) continue;
        const dirPath = path.join(tmpRoot, dir.name);
        let names = [];
        try {
          names = fs.readdirSync(dirPath);
        } catch {}
        let stuck = false;
        for (const name of names) {
          if (name === OPENED_MARK) continue; // a marca só sai junto com o anexo
          const full = path.join(dirPath, name);
          try {
            fs.chmodSync(full, 0o666);
            fs.unlinkSync(full);
          } catch {
            stuck = true;
            try {
              fs.chmodSync(full, 0o444);
            } catch {}
          }
        }
        if (stuck) kept = true;
        else {
          try {
            fs.rmSync(dirPath, { recursive: true, force: true });
          } catch {
            kept = true;
          }
        }
      }
      if (kept) return; // o rmSync de tudo levaria a marca de uma pasta que ficou
    }
    try {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    } catch {}
  }

  // Restos de uma sessão que caiu: os anexos que chegaram a abrir (com a marca .opened) e foram editados vão antes para
  // Downloads; o resto (inclusive o que nunca abriu e os .part do motor) só é apagado
  setImmediate(() => {
    rescueEdited(null);
    removeTmp();
  });

  const states = new Map(); // id → { state, message?, error?, retryIn? }
  const pendingOpen = new Map(); // id → dados do 'open' esperando a tela carregar
  // token → { account, path, name, size, expires, job?, temp? } (arquivos para anexar; job = cópia de um agendado; temp =
  // pasta em mail-tmp só dele, de um arquivo arrastado que não veio do disco: sai junto com o token)
  const tokens = new Map();
  function forgetToken(token) {
    const item = tokens.get(token);
    tokens.delete(token);
    if (item && item.temp) fs.rm(item.temp, { recursive: true, force: true }, () => {});
  }
  const bursts = new Map(); // id → rajada de e-mails novos (agrupamento das notificações)
  const chains = new Map(); // id → fila de configure/start/forget da conta
  const notified = []; // smoke: notificações mostradas (ou suprimidas, com o motivo) e o clique de cada uma

  // ---------- dados por recurso (userData/mail/<recurso>/) ----------

  // Cada recurso com dados no disco (contatos, assinaturas, agendados, modelos: etapas seguintes da 1.6.0) se registra
  // com registerMailData e mora em userData/mail/<recurso>/ — nunca na raiz, onde ficam as senhas (<id>.secret, do
  // secrets.js). Remover a conta chama removeAccount(id) de cada um (padrão: apaga <recurso>/<id> e <recurso>/<id>.*);
  // a conta removida entra antes em mail/removed.json e só sai quando todos terminaram: a partida refaz a limpeza que
  // uma queda interrompeu. A faxina nunca apaga "o que não é de nenhuma conta" (palette.json ilegível = sem contas):
  // só o que está nessa lista, mais o sweep(contasValidas) que o recurso definir para o lixo dele mesmo.
  const mailRoot = path.join(userData, 'mail');
  const mailData = new Map(); // recurso → { removeAccount(id), sweep(validIds) | null }
  const isAccountId = (id) => typeof id === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(id);

  /** Pasta de dados do recurso (criada com 0700 quando create). */
  function dataDir(feature, { create = false } = {}) {
    if (!FEATURE_RE.test(feature)) throw new Error('recurso inválido');
    const dir = path.join(mailRoot, feature);
    if (create) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    return dir;
  }

  /** Apaga <recurso>/<id> e <recurso>/<id>.<ext> (sem seguir atalhos). */
  function removeAccountEntries(feature, id) {
    const dir = dataDir(feature);
    let names;
    try {
      names = fs.readdirSync(dir);
    } catch (e) {
      if (e.code === 'ENOENT') return;
      throw e;
    }
    for (const name of names) if (name === id || (name.startsWith(`${id}.`) && /^\.[a-z0-9]{1,10}$/.test(name.slice(id.length)))) fs.rmSync(path.join(dir, name), { recursive: true, force: true });
  }

  function registerMailData(feature, { removeAccount = null, sweep = null } = {}) {
    dataDir(feature);
    mailData.set(feature, { removeAccount: removeAccount || ((id) => removeAccountEntries(feature, id)), sweep });
  }

  const removedFile = () => path.join(mailRoot, REMOVED_FILE);
  function readRemoved() {
    try {
      const list = JSON.parse(fs.readFileSync(removedFile(), 'utf8'));
      return Array.isArray(list) ? list.filter(isAccountId).slice(0, 1000) : [];
    } catch {
      return [];
    }
  }
  function writeRemoved(list) {
    try {
      if (!list.length) {
        fs.rmSync(removedFile(), { force: true });
        return;
      }
      fs.mkdirSync(mailRoot, { recursive: true, mode: 0o700 });
      const tmp = `${removedFile()}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(list), { mode: 0o600 });
      fs.renameSync(tmp, removedFile());
    } catch (e) {
      log(`dados por recurso: lista de contas removidas não gravada (${e.code || 'erro'})`);
    }
  }

  /** Apaga os dados da conta em todos os recursos. true = tudo apagado (a conta sai da lista de pendentes). */
  function removeAccountData(id) {
    if (!isAccountId(id)) return false;
    if (!mailData.size) return true; // nenhum recurso com dados ainda: nada a apagar nem a lembrar
    const pending = readRemoved();
    if (!pending.includes(id)) writeRemoved([...pending, id]);
    let ok = true;
    for (const [feature, entry] of mailData) {
      try {
        entry.removeAccount(id);
      } catch (e) {
        ok = false;
        log(`dados por recurso: ${feature} da conta removida não apagado (${e.code || 'erro'})`);
      }
    }
    if (ok) writeRemoved(readRemoved().filter((x) => x !== id));
    return ok;
  }

  /** Faxina da partida: termina remoções interrompidas e chama o sweep de cada recurso com as contas de e-mail atuais. */
  function sweepMailData() {
    const valid = new Set(mailAccounts().map((a) => a.id));
    const pending = readRemoved();
    for (const id of pending) if (!valid.has(id) && !manager.find(id)) removeAccountData(id);
    if (pending.length) writeRemoved(readRemoved().filter((id) => !valid.has(id) && !manager.find(id)));
    for (const [feature, entry] of mailData) {
      if (!entry.sweep) continue;
      try {
        entry.sweep(valid);
      } catch (e) {
        log(`dados por recurso: faxina de ${feature} falhou (${e.code || 'erro'})`);
      }
    }
  }
  setImmediate(sweepMailData);

  // ---------- etiquetas e sugestões de endereços (1.6.0) ----------

  /** Etiquetas da conta, sempre pela limpeza (o palette.json pode vir de qualquer versão ou ter sido editado à mão). */
  const tagsOf = (id) => cleanStoredTags(((manager.find(id) || {}).mail || {}).tags);
  const ownAddress = (id) => String(((manager.find(id) || {}).mail || {}).email || '').toLowerCase();
  // Chave do servidor e usuário da conta: as sugestões de outra caixa não valem (trocou de servidor = recomeçam)
  const contactsKey = (id) => {
    const m = (manager.find(id) || {}).mail;
    if (!m || !isMailAccount(id)) return null;
    const imap = m.imap || {};
    return crypto.createHash('sha256').update(JSON.stringify([String(m.email || '').toLowerCase(), imap.host || '', imap.user || ''])).digest('hex').slice(0, 24);
  };
  const contacts = createContacts({ dir: () => dataDir('contacts', { create: true }), keyOf: contactsKey, log, writeDelay: isSmoke && Number(process.env.PALETTE_MAIL_CONTACTS_WRITE_MS) > 0 ? Number(process.env.PALETTE_MAIL_CONTACTS_WRITE_MS) : undefined });
  registerMailData('contacts', {
    removeAccount: (id) => {
      contacts.remove(id);
      removeAccountEntries('contacts', id);
    },
  });
  // Etiquetas gravadas fora da regra (versão futura, edição à mão): limpas em cada leitura (tagsOf) e só regravadas
  // quando a tela muda a lista — a partida não apaga o que uma versão mais nova gravou (mais de 12, cores novas)

  // Assinatura com imagem e HTML importado (1.6.0): arquivos em mail/signatures/<id>/<rev>/; a limpeza do HTML e a
  // prévia rodam no motor (só o main chama: fora da tabela SCREEN)
  const sigs = createSignatures({
    root: () => dataDir('signatures', { create: true }),
    manager,
    rpc: (method, params) => rpc(method, { ...params, deadline: Date.now() + TIMEOUTS[method] - SCREEN_DEADLINE_MARGIN }, TIMEOUTS[method]),
    pickOne: (spec) => pickOne(spec),
    flush: () => store.flush(),
    electronSession: session,
    log,
  });
  registerMailData('signatures', { removeAccount: (id) => sigs.removeAccount(id), sweep: (valid) => sigs.sweep(valid) });

  // Modelos (1.6.0): globais (todas as contas de e-mail) em mail/templates/templates.json, lidos uma vez e guardados em
  // memória; cada mudança avisa as telas de e-mail abertas (evento 'templates', só a revisão: a tela pede a lista)
  const templates = createTemplates({
    dir: () => dataDir('templates', { create: true }),
    addresses: addressList,
    log,
    onChange: (rev) => {
      for (const a of mailAccounts()) sendToView(a.id, 'templates', { rev });
    },
  });
  // Nada por conta: remover uma conta não mexe nos modelos (a remoção padrão apagaria templates/<id>*)
  registerMailData('templates', { removeAccount: () => {} });

  // Enviar mais tarde (1.6.0): agendados em mail/scheduled/<uuid>/ (scheduler.js). Saem pelo mesmo caminho do Enviar
  // (prepareSend ao agendar; afterSendOk e as sugestões depois). A tela fala só pela tabela SCREEN (schedule, scheduled,
  // scheduledAction); findSent e stageForward do motor só o main chama.
  // Servidor e usuário da conta: mudou desde o agendamento = o agendado espera a pessoa (a porta não conta: corrigir a
  // porta do SMTP não deve segurar nada)
  const serverKey = (id) => {
    const m = (manager.find(id) || {}).mail;
    if (!m || !isMailAccount(id)) return null;
    const imap = m.imap || {};
    const smtp = m.smtp || {};
    return crypto.createHash('sha256').update(JSON.stringify([String(m.email || '').toLowerCase(), String(imap.host || '').toLowerCase(), imap.user || '', String(smtp.host || '').toLowerCase(), smtp.user || ''])).digest('hex').slice(0, 24);
  };
  // A caixa IMAP da conta (1.7): a mesma conta do boxKey do motor (engine.js) — "host em minúsculas|porta|usuário IMAP
  // (ou o e-mail)", 16 hex —, copiada, não importada (processos diferentes). Vai no mail:info e no evento 'account': a
  // tela que vê outra caixa encerra o esvaziar pendente e os "Desfazer" à vista (o motor também recusa: canceled/stale)
  const boxOf = (id) => {
    const m = (manager.find(id) || {}).mail;
    const imap = m && m.imap;
    if (!imap || !isMailAccount(id)) return null;
    const host = String(imap.host || '').trim().toLowerCase();
    const user = String(imap.user == null ? '' : imap.user).trim();
    return crypto.createHash('sha256').update(`${host}|${Number(imap.port)}|${user || String(m.email || '').trim()}`).digest('hex').slice(0, 16);
  };
  const scheduleMin = isSmoke && process.env.PALETTE_SCHEDULE_MIN_MS !== undefined && Number(process.env.PALETTE_SCHEDULE_MIN_MS) >= 0 ? Number(process.env.PALETTE_SCHEDULE_MIN_MS) : undefined;
  // Pedaço dos lotes da seleção (1.7): só o smoke corta menor que 200 (PALETTE_MAIL_BATCH_CHUNK, inteiro de 1 a 500)
  const batchChunkEnv = String(process.env.PALETTE_MAIL_BATCH_CHUNK || '');
  const batchChunk = isSmoke && /^\d{1,3}$/.test(batchChunkEnv) && Number(batchChunkEnv) >= 1 && Number(batchChunkEnv) <= 500 ? Number(batchChunkEnv) : undefined;
  const scheduler = createScheduler({
    root: () => dataDir('scheduled', { create: true }),
    isMailAccount,
    accountOf: (id) => {
      const a = manager.find(id);
      return a ? { name: a.name, muted: !!a.muted } : null;
    },
    serverKey,
    prepare: (id, message, opts) => prepareSend(id, message, opts),
    checkStored: (message) => checkStored(message),
    tokens: {
      add: (account, file, name, size, job, ttl) => {
        const token = crypto.randomUUID();
        tokens.set(token, { account, path: file, name, size, job, expires: Date.now() + ttl });
        return token;
      },
      dropJob: (job) => {
        for (const [token, item] of tokens) if (item.job === job) forgetToken(token);
      },
      drop: (list) => {
        for (const token of list) forgetToken(token);
      },
    },
    sigs,
    rpc: (method, params, ms) => rpc(method, params, ms),
    afterSendOk: (id, params, value) => afterSendOk(id, params, value),
    harvestSent: (id, message) => harvestSent(id, message),
    // sem senha guardada (Linux sem chaveiro): 'password' — o agendador avisa "Digite a senha para enviar N agendados"
    accountState: (id) => {
      const s = states.get(id);
      if (!s) return 'connecting';
      if (s.state === 'auth' && !s.error && secrets.status().memoryOnly) return 'password';
      return s.state;
    },
    memoryOnly: () => !!secrets.status().memoryOnly,
    isOnline: () => isOnline(),
    isSuspended: () => !!isSuspended(),
    canRun: () => quitState === 'none',
    notify: (title, body, onClick) => notify(title, body, onClick),
    record: (entry) => record(entry),
    openView: (id, job) => openFromNotification(id, { view: 'scheduled', id: job || null }),
    changed: (id) => sendToView(id, 'scheduled', scheduler.summary(id)),
    showSubject: () => settings().mailShowSubject !== false,
    log,
    blocker: blocker || { start: () => powerSaveBlocker.start('prevent-app-suspension'), stop: (b) => powerSaveBlocker.stop(b) },
    freeBytes: (dir) => {
      try {
        const st = fs.statfsSync(dir);
        return st.bavail * st.bsize;
      } catch {
        return null;
      }
    },
    minLeadMs: scheduleMin,
    // Outra versão (a 1.5.x, que não envia agendados) usou o perfil depois desta: os atrasados esperam a pessoa
    otherVersion: () => !!(store && store.otherWriter),
    sendTimeout: SEND_TIMEOUT,
    sendMargin: SEND_DEADLINE_MARGIN,
    findTimeout: TIMEOUTS.findSent,
    stageTimeout: TIMEOUTS.stageForward,
  });
  registerMailData('scheduled', { removeAccount: (id) => scheduler.removeAccount(id), sweep: () => scheduler.sweep() });
  setImmediate(() => scheduler.load());

  // Semeadura das sugestões: na 1ª vez que a conta fica online nesta sessão, 30 s depois, se ainda não semeou; falhou =
  // tenta na próxima partida. Trocar de servidor ou usuário libera de novo (a chave muda e as sugestões recomeçam).
  const SEED_DELAY = isSmoke && Number(process.env.PALETTE_MAIL_SEED_MS) >= 0 && process.env.PALETTE_MAIL_SEED_MS !== undefined ? Number(process.env.PALETTE_MAIL_SEED_MS) : 30000;
  const seedTried = new Set();
  const seedTimers = new Map();
  function scheduleSeed(id) {
    if (seedTried.has(id) || seedTimers.has(id)) return;
    seedTried.add(id);
    seedTimers.set(
      id,
      setTimeout(async () => {
        seedTimers.delete(id);
        if (!isMailAccount(id) || quitState !== 'none' || !contacts.needsSeed(id)) return;
        const key = contactsKey(id);
        const result = await rpc('contactsSeed', { account: id, deadline: Date.now() + TIMEOUTS.contactsSeed - SCREEN_DEADLINE_MARGIN }, TIMEOUTS.contactsSeed);
        if (!isMailAccount(id) || contactsKey(id) !== key) return; // a conta mudou (ou saiu) durante a semeadura
        // "Apagar sugestões" durante a semeadura: a pessoa pediu para esquecer
        if (!contacts.needsSeed(id)) return;
        if (!result.ok) {
          log(`conta="${nameOf(id)}" sugestões não semeadas código=${result.error && result.error.code}`);
          return;
        }
        const added = contacts.seed(id, Array.isArray(result.value) ? result.value : [], ownAddress(id));
        log(`conta="${nameOf(id)}" sugestões semeadas (${added})`);
      }, SEED_DELAY),
    );
  }
  function cancelSeed(id) {
    clearTimeout(seedTimers.get(id));
    seedTimers.delete(id);
    seedTried.delete(id);
  }

  /** Endereços que a pessoa usou: enviados (Para/Cc/Cco do envio que saiu) e o remetente do que ela abriu. */
  function harvestSent(id, message) {
    const m = message || {};
    contacts.add(id, [...(m.to || []), ...(m.cc || []), ...(m.bcc || [])], 'sent', ownAddress(id));
  }
  // Remetente aberto conta uma vez por mensagem (reabrir não soma: um golpista não sobe nas sugestões pedindo para a
  // pessoa reabrir o e-mail dele); as últimas 500 mensagens abertas por conta, só na memória
  const openedSeen = new Map(); // id → Set(pasta\nuid)
  function harvestOpened(id, value, params) {
    const v = value && typeof value === 'object' ? value : null;
    if (!v || v.special === 'junk' || v.special === 'trash' || !v.from || typeof v.from !== 'object') return;
    const key = `${(params && params.folder) || ''}\n${(params && params.uid) || ''}\n${v.uidValidity || ''}`;
    let seen = openedSeen.get(id);
    if (!seen) openedSeen.set(id, (seen = new Set()));
    if (seen.has(key)) return;
    seen.add(key);
    if (seen.size > 500) seen.delete(seen.values().next().value);
    contacts.add(id, [{ address: v.from.address, name: v.from.name }], 'received', ownAddress(id));
  }

  // ---------- motor (utilityProcess) ----------

  let worker = null; // { proc, spawned, expected, exited, probing }
  let nextCallId = 1;
  const pending = new Map(); // id da chamada → { resolve, timer, worker, method }
  let crashTimes = [];
  let crashCount = 0; // saídas inesperadas do motor desde que o serviço começou (smoke: workerInfo)
  let killCount = 0; // motores mortos pelo vigia de travamento
  let restartTimer = null;
  let idleTimer = null;
  let quitState = 'none'; // 'none' | 'running' | 'done'
  let quitPromise = null;
  let cleanups = 0; // limpezas de mail-tmp ao sair (smoke: tem de ser 1 mesmo com dois pedidos de saída)
  let lastReconnect = 0;

  const forwardOutput = !!isSmoke || !app.isPackaged;
  function drain(stream) {
    if (!stream) return;
    let buffer = '';
    stream.on('data', (chunk) => {
      if (!forwardOutput) return; // produção: descarta (o motor não escreve conteúdo, mas nada vai para disco por aqui)
      buffer += chunk.toString();
      let i;
      while ((i = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, i).trim();
        buffer = buffer.slice(i + 1);
        if (line) console.error('[e-mail]', line.slice(0, 300));
      }
      if (buffer.length > 8000) buffer = buffer.slice(-2000);
    });
  }

  function ensureWorker() {
    clearTimeout(idleTimer);
    if (worker) return worker;
    if (quitState !== 'none') return null;
    const env = { ...process.env };
    if (!isSmoke) delete env.PALETTE_SMOKE; // debugDrop só existe no smoke
    let proc;
    try {
      proc = utilityProcess.fork(WORKER_PATH, [], { serviceName: 'Palette Mail', stdio: 'pipe', env });
    } catch (e) {
      log(`motor não iniciou: ${e.message}`);
      return null;
    }
    const w = { proc, expected: false, exited: false };
    w.spawned = new Promise((resolve, reject) => {
      proc.once('spawn', resolve);
      proc.once('exit', () => reject(new Error('o motor saiu antes de começar')));
    });
    w.spawned.catch(() => {});
    proc.on('message', (message) => onMessage(w, message));
    proc.once('exit', (code) => onExit(w, code));
    drain(proc.stdout);
    drain(proc.stderr);
    worker = w;
    log('motor iniciado');
    return w;
  }

  /**
   * Chama o motor: { ok: true, value } | { ok: false, error }. Prazo estourado = 'canceled' (no envio, resultado
   * incerto: a mensagem pode ter saído) e o vigia confere se o motor ainda responde.
   */
  /** Prazo do main para o método: o da tabela da tela, o dos métodos internos ou 30 s. */
  const timeoutOf = (method) => (Object.hasOwn(SCREEN, method) && SCREEN[method].timeout) || TIMEOUTS[method] || QUICK_TIMEOUT;

  function rpc(method, params = {}, timeoutMs = 0) {
    return new Promise((resolve) => {
      const w = ensureWorker();
      if (!w) return resolve(fail('unknown', 'O motor de e-mail não está disponível.'));
      const id = nextCallId++;
      const ms = timeoutMs || timeoutOf(method);
      const timer = setTimeout(() => {
        pending.delete(id);
        resolve(fail('canceled', method === 'send' ? SEND_TIMEOUT_TEXT : 'O servidor de e-mail demorou demais para responder.'));
        if (!NO_PROBE.includes(method)) probe(w);
      }, ms);
      pending.set(id, { resolve, timer, worker: w, method });
      w.spawned.then(
        () => {
          if (!pending.has(id) || w.exited) return;
          try {
            w.proc.postMessage({ type: 'call', id, method, params });
          } catch (e) {
            clearTimeout(timer);
            pending.delete(id);
            resolve(fail('unknown', 'O motor de e-mail não respondeu.'));
          }
        },
        () => {},
      );
    }).finally(scheduleIdleStop);
  }

  function onMessage(w, message) {
    if (!message || typeof message !== 'object' || w !== worker) return;
    if (message.type === 'result') {
      const call = pending.get(message.id);
      if (!call || call.worker !== w) return;
      clearTimeout(call.timer);
      pending.delete(message.id);
      call.resolve(message.ok ? { ok: true, value: message.value } : { ok: false, error: cleanError(message.error) });
    } else if (message.type === 'event') {
      try {
        handleEvent(message.account == null ? null : message.account, String(message.name || ''), message.data);
      } catch (e) {
        log(`evento ${String(message.name).slice(0, 20)} falhou: ${e.message}`);
      }
    }
  }

  /**
   * Vigia de travamento: um pedido estourou o prazo. Se o motor nem responde a um `ping` em 15 s, o laço de eventos dele
   * está preso (código síncrono sem fim: regex patológica, parse gigante) e nenhuma conta funciona — mata o processo; o
   * onExit conta a queda, falha os pedidos pendentes e recria o motor com todas as contas. Qualquer resposta (até
   * 'invalid' de um motor sem `ping`) prova que ele está vivo: o prazo era do servidor, não do motor.
   */
  async function probe(w) {
    if (!w || w.probing || w.exited || worker !== w || w.expected || quitState !== 'none') return;
    w.probing = true;
    try {
      const r = await rpc('ping', {}, TIMEOUTS.ping);
      if (!r.ok && r.error && r.error.code === 'canceled' && worker === w && !w.exited && !w.expected && quitState === 'none') {
        log('motor travado: reiniciando');
        killCount++;
        const pid = w.proc.pid;
        w.proc.kill();
        // SIGTERM não deveria falhar (o motor não trata sinais), mas um processo que não sai segura tudo: força
        setTimeout(() => {
          if (!w.exited && Number.isInteger(pid)) {
            try {
              process.kill(pid, 'SIGKILL');
            } catch {}
          }
        }, 5000);
      }
    } finally {
      w.probing = false;
    }
  }

  function onExit(w, code) {
    w.exited = true;
    if (worker === w) worker = null;
    for (const [id, call] of pending) {
      if (call.worker !== w) continue;
      clearTimeout(call.timer);
      pending.delete(id);
      // Envio em andamento: o SMTP pode já ter aceitado — "tente de novo" duplicaria a mensagem
      call.resolve(call.method === 'send' ? fail('canceled', SEND_RESTART_TEXT) : fail('canceled', 'O motor de e-mail reiniciou. Tente de novo.'));
    }
    if (w.expected || quitState !== 'none') return;
    crashCount++;
    log(`motor saiu código=${code}`);
    if (!mailAccounts().length) return;
    // Recria em 2 s; no máximo 5 vezes em 5 min (depois espera a janela abrir de novo)
    const now = Date.now();
    crashTimes = crashTimes.filter((t) => now - t < 5 * 60 * 1000);
    crashTimes.push(now);
    let wait = 2000;
    const tooMany = crashTimes.length > 5;
    if (tooMany) {
      wait = Math.max(2000, crashTimes[crashTimes.length - 5] + 5 * 60 * 1000 - now);
      log(`motor caiu ${crashTimes.length}x em 5 min: nova tentativa em ${Math.round(wait / 1000)}s`);
    }
    // Conta esperando a senha continua assim (o "!" da barra e o pedido de senha não somem com a queda do motor)
    for (const account of mailAccounts()) {
      const current = states.get(account.id);
      if (current && current.state === 'auth') continue;
      if (tooMany) setState(account.id, { state: 'error', message: 'O e-mail parou de funcionar; o Palette tenta de novo em alguns minutos.', retryIn: wait });
      else setState(account.id, { state: 'connecting', message: 'Reiniciando o e-mail…' });
    }
    clearTimeout(restartTimer);
    restartTimer = setTimeout(() => {
      restartTimer = null;
      if (quitState === 'none') startAll();
    }, wait);
  }

  /** Sem conta de e-mail e nada pendente: o motor desliga depois de um tempo (ex.: só testou um formulário). */
  function scheduleIdleStop() {
    clearTimeout(idleTimer);
    if (!worker || mailAccounts().length || pending.size) return;
    idleTimer = setTimeout(() => {
      if (worker && !mailAccounts().length && !pending.size) stopWorker();
    }, 5 * 60 * 1000);
  }

  async function stopWorker() {
    const w = worker;
    if (!w) return;
    w.expected = true;
    await rpc('shutdown', {}, TIMEOUTS.shutdown);
    if (!w.exited) {
      const exited = new Promise((resolve) => w.proc.once('exit', resolve));
      w.proc.kill();
      await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 1500))]);
    }
    if (worker === w) worker = null;
  }

  // ---------- contas ----------

  /** Fila por conta: configure/start/forget de uma conta nunca se cruzam. */
  function enqueue(id, fn) {
    const prev = chains.get(id) || Promise.resolve();
    const next = prev
      .catch(() => {})
      .then(fn)
      .catch((e) => log(`conta="${nameOf(id)}" erro interno: ${e.message}`));
    chains.set(id, next);
    next.finally(() => chains.get(id) === next && chains.delete(id));
    return next;
  }

  /** O objeto mail da conta como o motor espera (com o PEM dos certificados confiados; sem senha). */
  const workerConfig = (account) => JSON.parse(JSON.stringify(account.mail));

  async function startAccount(id, { fresh = false } = {}) {
    const account = manager.find(id);
    if (!account || !account.mail) return;
    let secret = null;
    try {
      secret = await secrets.load(id, { fresh });
    } catch {}
    if (!isMailAccount(id)) return; // removida enquanto lia a senha
    if (!secret) {
      setState(id, { state: 'auth', message: 'Digite a senha de novo' });
      return;
    }
    // O formulário de edição marca "Senha do SMTP diferente" por este booleano: acerta perfis em que ele não bate
    const current = manager.find(id);
    if (current && current.mail && hasSeparateSmtp(secret) !== !!current.mail.smtpSeparate) manager.updateMail(id, { smtpSeparate: hasSeparateSmtp(secret) });
    const configured = await rpc('configure', { account: id, config: workerConfig(manager.find(id)), secret });
    if (!configured.ok) {
      setState(id, { state: 'error', message: configured.error.message, error: configured.error });
      return;
    }
    const started = await rpc('start', { account: id });
    if (!started.ok) setState(id, { state: 'error', message: started.error.message, error: started.error });
  }

  function startAll({ fresh = false } = {}) {
    const list = mailAccounts();
    if (!list.length || !ensureWorker()) return Promise.resolve();
    return Promise.all(list.map((a) => enqueue(a.id, () => startAccount(a.id, { fresh }))));
  }

  function setState(id, data) {
    const clean = cleanState(data);
    if (!clean || !isMailAccount(id)) return;
    if (clean.state === 'tls') {
      // A tela só fala em "certificado mudou" como antes se havia certificado confiado; sem ele (o servidor passava pelas
      // CAs públicas), um certificado não confiável agora pode ser interceptação. Toda parada vem de conexão IMAP.
      const account = manager.find(id);
      clean.pinned = !!(account && account.mail && account.mail.pins && account.mail.pins.imap);
    }
    const prev = states.get(id);
    states.set(id, clean);
    manager.setMailState(id, clean);
    sendToView(id, 'state', clean);
    if (clean.state === 'auth') manager.setLoginState(id, false); // "!" na barra; caiu de logada → aviso "foi desconectada"
    else if (clean.state === 'online') {
      manager.setLoginState(id, true);
      scheduleSeed(id);
    }
    if (!prev || prev.state !== clean.state) {
      // de volta online (senha digitada, reconectou): o que esperava pela senha tenta já
      if (clean.state === 'online') scheduler.wake(id, 'conta online');
      else scheduler.tick('conta mudou de estado');
    }
    if (!prev || prev.state !== clean.state || (clean.error && (!prev.error || prev.error.code !== clean.error.code))) {
      log(`conta="${nameOf(id)}" estado=${clean.state}${clean.error ? ` código=${clean.error.code}` : ''}${clean.retryIn ? ` nova tentativa em ${Math.round(clean.retryIn / 1000)}s` : ''}`);
    }
  }

  // ---------- eventos do motor ----------

  function handleEvent(account, name, data) {
    if (name === 'log') {
      const message = cleanLine(data && data.message, 300);
      if (message) logCall(account && isMailAccount(account) ? `e-mail conta="${nameOf(account)}" ${message}` : `e-mail ${message}`);
      return;
    }
    if (!isMailAccount(account)) return; // conta removida: o motor ainda pode ter falado dela
    switch (name) {
      case 'state':
        setState(account, data);
        break;
      case 'unread': {
        const count = Math.max(0, Math.min(99999, Math.floor(Number(data && data.inbox) || 0)));
        manager.setBadge(account, count);
        sendToView(account, 'unread', { inbox: count });
        break;
      }
      case 'new':
        onNewMail(account, data);
        break;
      case 'changed': {
        const folder = text(data && data.folder, 1000, 1);
        if (folder) sendToView(account, 'changed', { folder });
        break;
      }
      case 'config': {
        const patch = {};
        // archive: caminho novo (pasta renomeada ou criada pelo Arquivar) ou null (pasta apagada)
        if (data && Object.hasOwn(data, 'archive') && (data.archive === null || text(data.archive, 1000, 1))) patch.archive = data.archive;
        if (data && (typeof data.sentSaved === 'boolean' || data.sentSaved === null) && 'sentSaved' in data) patch.sentSaved = data.sentSaved;
        if (Object.keys(patch).length) {
          manager.updateMail(account, patch);
          sendToView(account, 'config', patch);
        }
        break;
      }
      case 'sent-copy': {
        // O envio já tinha dado certo (a tela já fechou o editor); a cópia em Enviados, gravada depois, falhou
        const ok = !!(data && data.ok === true);
        const code = data && ERROR_CODES.includes(data.code) ? data.code : 'unknown';
        sendToView(account, 'sent-copy', ok ? { ok: true } : { ok: false, code });
        if (!ok) log(`conta="${nameOf(account)}" cópia em Enviados não gravada código=${code}`);
        break;
      }
      default:
        break;
    }
  }

  /** Mandar à tela: 'open' com a tela ainda carregando espera o did-finish-load (o preload guarda até a tela assinar). */
  function sendToView(id, name, data) {
    const entry = manager.entries.get(id);
    if (!entry || !entry.view || entry.view.webContents.isDestroyed()) return;
    if (name === 'open' && !entry.loaded) {
      pendingOpen.set(id, data);
      return;
    }
    entry.view.webContents.send('mail:event', name, data);
  }

  manager.on('mail-view-loaded', (id) => {
    scheduler.viewLoaded(id); // um editor de agendado que estava aberto sumiu com a recarga: o agendado espera a pessoa
    if (!pendingOpen.has(id)) return;
    const data = pendingOpen.get(id);
    pendingOpen.delete(id);
    sendToView(id, 'open', data);
  });
  manager.on('removed', (account) => {
    if (account && account.service === 'mail') onAccountRemoved(account.id);
  });

  const viewing = (id) => {
    const win = getWin();
    return manager.activeId === id && !manager.modalOpen && !!win && !win.isDestroyed() && win.isVisible() && win.isFocused();
  };

  /**
   * Clique numa notificação: traz a conta para a tela e abre a mensagem (ou a Entrada, se agrupada). A conta que trocou
   * de caixa depois do aviso (1.7.1) abre só a Entrada: a mesma UID na caixa nova é outra mensagem, e abrir a marca como lida.
   */
  const openFromNotification = (id, data) => {
    const box = boxOf(id);
    return () => {
      if (!isMailAccount(id)) return;
      manager.select(id);
      showAccount();
      sendToView(id, 'open', data.uid && boxOf(id) !== box ? { folder: data.folder } : data);
    };
  };

  // Smoke (1.7): o que a tela pediu ao motor, só o método e a contagem de UIDs (nada do conteúdo)
  const screenTrace = [];

  function record(entry) {
    if (!isSmoke) return;
    notified.push({ at: Date.now(), ...entry });
    if (notified.length > 200) notified.shift();
  }

  /**
   * E-mail novo (só não lidos que chegaram depois da 1ª sincronização): uma notificação por mensagem; mais de 3 em 10 s
   * (ou reconexão trazendo mais de 3) viram uma só, "N e-mails novos · conta", que substitui as daquela rajada.
   */
  function onNewMail(id, data) {
    const account = manager.find(id);
    const list = (data && Array.isArray(data.messages) ? data.messages : []).filter((m) => m && isUid(m.uid)).slice(0, 500);
    if (!account || !list.length) return;
    const catchUp = !!(data && data.catchUp);
    log(`conta="${nameOf(id)}" e-mail novo n=${list.length}${catchUp ? ' (chegaram enquanto estava desconectada)' : ''}`);
    if (account.muted || viewing(id)) {
      record({ account: id, suppressed: account.muted ? 'muted' : 'viewing', count: list.length, uids: list.map((m) => m.uid) });
      return;
    }
    const now = Date.now();
    let burst = bursts.get(id);
    if (!burst || now > burst.until) {
      burst = { until: now + 10000, uids: [], notes: [], group: null };
      bursts.set(id, burst);
    }
    burst.uids.push(...list.map((m) => m.uid));
    const showSubject = settings().mailShowSubject !== false;
    if ((catchUp && list.length > 3) || burst.uids.length > 3) {
      for (const note of burst.notes.splice(0)) note.close();
      if (burst.group) burst.group.close();
      const count = burst.uids.length;
      const title = `${count} e-mails novos · ${account.name}`;
      const body = 'Clique para abrir a Caixa de Entrada.';
      const onClick = openFromNotification(id, { folder: 'INBOX' });
      burst.group = notify(title, body, onClick) || null;
      record({ account: id, title, body, group: true, count, shown: !!burst.group, onClick });
      return;
    }
    for (const message of list) {
      const from = message.from && typeof message.from === 'object' ? message.from : {};
      const sender = cleanLine(from.name, 80) || cleanLine(from.address, 120) || 'E-mail novo';
      const subject = cleanLine(message.subject, 200);
      const title = `${sender} · ${account.name}`;
      const body = showSubject && subject ? subject : 'Novo e-mail';
      const onClick = openFromNotification(id, { folder: 'INBOX', uid: message.uid });
      const note = notify(title, body, onClick);
      if (note) burst.notes.push(note);
      record({ account: id, title, body, uid: message.uid, shown: !!note, onClick }); // smoke: o clique é testado
    }
  }

  // ---------- ciclo de vida das contas ----------

  function start() {
    if (!mailAccounts().length) return; // sem conta de e-mail: nem chaveiro nem motor (a 1ª conta liga em onAccountAdded)
    secrets.ready.finally(() => {
      if (mailAccounts().length) startAll();
    });
  }

  /** Conta nova (shell:add): grava a senha e liga. */
  async function onAccountAdded(account, secret) {
    if (!account || !isMailAccount(account.id)) return;
    try {
      await secrets.save(account.id, secret);
    } catch (e) {
      log(`conta="${nameOf(account.id)}" senha não gravada: ${e.message}`); // fica na memória desta sessão
    }
    if (!ensureWorker()) return;
    await enqueue(account.id, () => startAccount(account.id));
  }

  /**
   * Conta editada: { secret } nova senha, { mail: true } servidores/certificados mudaram (reconecta), { identity: true }
   * nome do remetente/assinatura, { account: true } nome/cor (a tela atualiza o cabeçalho).
   */
  async function onAccountUpdated(id, { mail = false, secret = null, identity = false, account = false } = {}) {
    if (!isMailAccount(id)) return;
    if (mail) {
      bumpGeneration(id); // servidor/usuário/certificado mudou: um teste de senha em andamento ficou velho
      // Sugestões: com outra chave (servidor ou usuário novo) recomeçam vazias e a semeadura volta no próximo online
      if (contacts.needsSeed(id)) cancelSeed(id);
    }
    if (account || identity || mail) {
      // A tela mostra o nome/cor da conta e usa o nome do remetente e a assinatura (modal de identidade, editor): o mesmo
      // que o mail:info, menos o estado da conexão (que tem evento próprio). Servidor editado (mail): vai também, com a
      // caixa (box) nova — a tela que tinha outra encerra o esvaziar pendente e os "Desfazer" à vista
      const { state: _state, ...info } = viewInfo(id) || {};
      sendToView(id, 'account', info);
    }
    if (secret) {
      try {
        await secrets.save(id, secret);
      } catch (e) {
        log(`conta="${nameOf(id)}" senha não gravada: ${e.message}`);
      }
    }
    if (mail || secret) scheduler.wake(id, 'conta editada'); // servidor, usuário ou senha novos: tenta já
    if (mail || secret) {
      if (!ensureWorker()) return;
      await enqueue(id, () => startAccount(id));
    } else if (identity && worker) {
      // Nome do remetente e assinatura: o motor precisa da config nova para o From (sem senha nova)
      await enqueue(id, async () => {
        const current = await secrets.load(id).catch(() => null);
        if (current && isMailAccount(id)) await rpc('configure', { account: id, config: workerConfig(manager.find(id)), secret: current });
      });
    }
  }

  function onAccountRemoved(id) {
    cancelSeed(id);
    states.delete(id);
    pendingOpen.delete(id);
    bursts.delete(id);
    for (const [token, item] of tokens) if (item.account === id) forgetToken(token);
    removeAccountData(id);
    enqueue(id, async () => {
      if (worker) await rpc('forget', { account: id });
      await secrets.remove(id).catch(() => {});
      log('conta removida: senha apagada');
      scheduleIdleStop();
    });
  }

  /** Voltou do sono, desbloqueou ou a rede voltou: reconecta já (a conexão velha morreria só no socketTimeout). */
  function reconnectAll(reason) {
    scheduler.tick(cleanLine(reason, 40)); // acordou, desbloqueou, a rede voltou: o que passou da hora sai já
    if (!worker || !mailAccounts().length || quitState !== 'none') return;
    if (Date.now() - lastReconnect < 5000) return;
    lastReconnect = Date.now();
    log(`reconectar todas (${cleanLine(reason, 40)})`);
    rpc('reconnect', {});
  }

  /**
   * "Tentar agora"/"Tentar de novo" da tela → sempre { ok: true, value: estado atual }, para a tela nunca ficar presa em
   * "Conectando…" esperando um evento que não vem. Motor parado esperando recriar (quedas demais): não sobe motor vazio
   * nem fura o limite de quedas. Conta que nem chegou a ligar (configure/start falhou: 'error' sem nova tentativa
   * marcada): liga de novo. Senão o motor reconecta (o 'connecting' dele chega antes da resposta).
   */
  async function reconnectFromScreen(id) {
    if (worker && !restartTimer && quitState === 'none') {
      const current = states.get(id);
      if (current && current.state === 'error' && current.retryIn == null) await enqueue(id, () => startAccount(id));
      else await rpc('reconnect', { account: id });
    }
    return { ok: true, value: states.get(id) || { state: 'connecting' } };
  }

  /** Ao sair: os anexos abertos e editados vão para Downloads e mail-tmp é apagada — uma vez só, venham quantos pedidos vierem. */
  function cleanTmp() {
    if (cleanups) return;
    cleanups++;
    rescueEdited(opened);
    opened.clear();
    removeTmp();
  }

  /** Sair sem esperar o motor: mata o processo, limpa mail-tmp (síncrono) e encerra. */
  function quitNow() {
    if (worker) {
      worker.expected = true;
      try {
        worker.proc.kill();
      } catch {}
      worker = null;
    }
    cleanTmp();
    quitState = 'done';
  }

  /**
   * Antes de sair: logout no motor (até ~2,5 s), mata o processo e apaga os anexos abertos (os editados vão antes para
   * Downloads). Devolve a Promise enquanto a saída está em andamento — o 1º pedido e qualquer outro que chegue durante o
   * LOGOUT (⌘Q duas vezes, Sair da bandeja ou do Dock): o main adia o will-quit de todos e chama app.quit() uma vez,
   * quando ela termina — e null depois que terminou (o finally marca 'done' antes do app.quit() do main), para o
   * will-quit seguinte passar direto. `now` (o sistema está desligando), mesmo no meio do LOGOUT: não espera nada; mata o
   * motor, limpa já e devolve null.
   */
  function beforeQuit(options) {
    const now = !!(options && options.now);
    if (quitState === 'done') return null;
    if (quitState === 'running') {
      if (!now) return quitPromise;
      quitNow(); // a limpeza já feita aqui não se repete no finally da Promise pendente
      return null;
    }
    quitState = 'running';
    scheduler.stop();
    clearTimeout(restartTimer);
    clearTimeout(idleTimer);
    for (const id of [...seedTimers.keys()]) cancelSeed(id);
    contacts.flush(); // sugestões pendentes (2 s de espera) não se perdem ao sair
    templates.flush(); // o "usado agora" dos modelos (2 s de espera)
    if (!worker || now) {
      quitNow();
      return null;
    }
    const w = worker;
    w.expected = true;
    quitPromise = (async () => {
      // rpc() não abre motor novo com quitState 'running': chama direto
      const result = new Promise((resolve) => {
        const id = nextCallId++;
        const timer = setTimeout(() => {
          pending.delete(id);
          resolve();
        }, TIMEOUTS.shutdown);
        pending.set(id, { resolve, timer, worker: w, method: 'shutdown' });
        try {
          w.proc.postMessage({ type: 'call', id, method: 'shutdown', params: {} });
        } catch {
          clearTimeout(timer);
          pending.delete(id);
          resolve();
        }
      });
      await result;
      if (!w.exited) w.proc.kill();
    })()
      .catch(() => {})
      .finally(() => {
        // Sempre termina, e marca 'done' antes do app.quit() que o main encadeia nesta Promise: o will-quit seguinte
        // recebe null e passa direto (se esperasse de novo, o app nunca fecharia)
        worker = null;
        cleanTmp();
        quitState = 'done';
      });
    return quitPromise;
  }

  // ---------- smoke ----------

  async function restartWorker() {
    clearTimeout(restartTimer);
    if (worker) await stopWorker();
    if (!secrets.status().memoryOnly) secrets.forgetCache(); // só na memória não há arquivo para reler
    await startAll({ fresh: true }); // a senha volta do arquivo
  }

  const call = (id, method, params = {}) => rpc(String(method), { ...(params || {}), account: id });

  /**
   * Smoke: o motor está de pé, qual processo, quantas quedas inesperadas, quantas mortes pelo vigia de travamento, o
   * estado da saída ('none' | 'running' | 'done') e quantas limpezas de mail-tmp a saída fez (no máximo 1).
   */
  const workerInfo = () => ({
    running: !!worker && !worker.exited,
    pid: worker && worker.proc && Number.isInteger(worker.proc.pid) ? worker.proc.pid : null,
    crashes: crashCount,
    kills: killCount,
    quit: quitState,
    cleanups,
  });

  /**
   * Linha "memória" do calls.log (1.7): o processo do motor e o RSS que ele mesmo informa (o worker responde sem passar
   * pelo motor). Sem motor de pé, null — nunca sobe um só para medir.
   */
  const memory = async () => {
    const w = worker;
    if (!w || w.exited || !w.proc || !Number.isInteger(w.proc.pid)) return null;
    const res = await rpc('memory', {}, TIMEOUTS.memory);
    const rss = res && res.ok && res.value && Number.isFinite(res.value.rss) ? res.value.rss : null;
    return { pid: w.proc.pid, rss };
  };

  // ---------- IPC ----------

  /**
   * Remetente válido: a view principal de uma conta de e-mail, no frame principal, na página da tela (comparada pelo
   * caminho do arquivo normalizado: no Windows a mesma página pode chegar com outra caixa ou outro escape na URL).
   */
  function fromMail(event) {
    const id = manager.viewIdOf(event.sender);
    if (!id || manager.serviceOf(id) !== 'mail') return null;
    const frame = event.senderFrame;
    const main = event.sender.mainFrame;
    if (!frame || !main || frame.processId !== main.processId || frame.routingId !== main.routingId) return null;
    const key = fileKey(frame.url);
    if (!key || key !== MAIL_HOME_KEY) return null;
    return id;
  }

  function sweepTokens() {
    const now = Date.now();
    for (const [token, item] of tokens) if (item.expires < now) forgetToken(token);
  }

  const invalid = (message) => ({ error: { code: 'invalid', message: message || ERROR_TEXT.invalid } });

  /**
   * Mensagem a enviar (da tela; depois também do agendador) → { params: { message }, used } com os anexos já trocados
   * pelos caminhos dos tokens (used = os tokens, que o envio que deu certo descarta), ou { error }. opts fica para o que
   * as próximas etapas acrescentam ao que sai (a revisão da assinatura).
   */
  /** Os campos de uma mensagem a enviar (sem anexos nem assinatura), conferidos → { fields } | { error }. */
  function outgoingFields(m) {
    if (!plainObject(m)) return invalid();
    const to = addressList(m.to);
    const cc = addressList(m.cc);
    const bcc = addressList(m.bcc);
    if (!to || !cc || !bcc) return invalid('Há um endereço de e-mail inválido.');
    const total = to.length + cc.length + bcc.length;
    if (!total || total > 100) return invalid(total ? 'No máximo 100 destinatários por e-mail.' : 'Falta o destinatário.');
    const body = typeof m.text === 'string' && m.text.length <= MAX_BODY ? m.text.replace(/\u0000/g, '') : m.text == null ? '' : null;
    if (body == null) return invalid('O texto do e-mail é grande demais.');
    const inReplyTo = m.inReplyTo == null || m.inReplyTo === '' ? null : text(m.inReplyTo, 1000, 1);
    if (inReplyTo === undefined || (m.inReplyTo && !inReplyTo)) return invalid();
    const references = m.references == null ? [] : Array.isArray(m.references) && m.references.length <= 100 && m.references.every((r) => text(r, 1000, 1)) ? m.references : null;
    if (!references) return invalid();
    const forward = msgRef(m.forward);
    const replyTo = msgRef(m.replyTo);
    if (forward === undefined || replyTo === undefined) return invalid();
    // Message-ID estável do editor: o motor recusa reenviar o que já saiu (nunca logado)
    const messageId = m.messageId == null || m.messageId === '' ? null : validMessageId(m.messageId) ? m.messageId : undefined;
    if (messageId === undefined) return invalid();
    return { fields: { to, cc, bcc, subject: cleanLine(m.subject, 1000), text: body, inReplyTo, references, forward, replyTo, messageId } };
  }

  /** Mensagem guardada de um agendado (job.json): os mesmos campos, com Message-ID e sem anexos nem encaminhamento → limpa | null. */
  function checkStored(m) {
    const r = outgoingFields(m);
    if (r.error || r.fields.forward || !r.fields.messageId || (m.attachments != null && !(Array.isArray(m.attachments) && !m.attachments.length))) return null;
    const { to, cc, bcc, subject, text: body, inReplyTo, references, replyTo, messageId } = r.fields;
    return { to, cc, bcc, subject, text: body, inReplyTo, references, replyTo, messageId };
  }

  /**
   * Mensagem a enviar (da tela e do agendador) → { params: { message }, used, sigSkipped } com os anexos já trocados pelos
   * caminhos dos tokens (used = os tokens, que o envio que deu certo descarta), ou { error }. opts.sigRev = a versão da
   * assinatura que o editor mostrou.
   */
  function prepareSend(id, m, opts = {}) {
    const checked = outgoingFields(m);
    if (checked.error) return checked;
    const { to, cc, bcc, subject, text: body, inReplyTo, references, forward, replyTo, messageId } = checked.fields;
    const list = m.attachments == null ? [] : Array.isArray(m.attachments) && m.attachments.length <= MAX_ATTACHMENTS ? m.attachments : null;
    if (!list) return invalid('Anexos demais.');
    sweepTokens();
    const attachments = [];
    let bytes = 0;
    for (const item of list) {
      const entry = item && typeof item.token === 'string' ? tokens.get(item.token) : null;
      if (!entry || entry.account !== id) return invalid('Um dos anexos expirou. Remova e anexe de novo.');
      attachments.push({ path: entry.path, filename: entry.name });
      bytes += entry.size;
    }
    if (bytes > MAX_ATTACH_BYTES) return { error: { code: 'too-large', message: 'Os anexos passam de 25 MB.' } };
    // Assinatura rica: posta aqui, depois de conferido o que veio da tela (a tela só diz a versão que viu: sigRev).
    // sigRev ausente = a atual; null = o editor começou só com texto (a parte rica não entra); arquivo sumido = 'skipped'
    const sig = sigs.forSend(id, opts.sigRev);
    return {
      params: { message: { to, cc, bcc, subject, text: body, inReplyTo, references, attachments, forward, replyTo, ...(messageId ? { messageId } : {}), ...(sig.signature ? { signature: sig.signature } : {}) } },
      used: list.map((item) => item.token),
      sigSkipped: !!sig.skipped,
    };
  }

  /** Envio que deu certo (ou repetido: já tinha saído): aprende se o servidor grava em Enviados e registra no log. */
  function afterSendOk(id, params, value) {
    const v = value && typeof value === 'object' ? value : {};
    const sentSaved = v.sentSaved;
    const account = manager.find(id);
    if (account && account.mail && (sentSaved === true || sentSaved === false) && account.mail.sentSaved !== sentSaved) manager.updateMail(id, { sentSaved });
    const rejected = Array.isArray(v.rejected) ? v.rejected.length : 0;
    const message = (params && params.message) || {};
    const sig = { placed: ', assinatura=colocada', missing: ', assinatura=editada', skipped: ', assinatura=ignorada' }[v.signature] || '';
    if (v.duplicate) log(`conta="${nameOf(id)}" envio repetido ignorado`);
    else log(`conta="${nameOf(id)}" enviado (anexos=${(message.attachments || []).length}${message.forward ? ', encaminhado' : ''}${rejected ? `, recusados=${rejected}` : ''}${sig})`);
  }

  /**
   * Métodos que a tela pode chamar pelo mail:call, numa tabela só. kind 'engine': params(id, pedido) → { params, used? }
   * | { error } (tipos e tamanhos; a conta e o prazo são postos aqui, nunca vêm da tela), timeout = quanto o main espera
   * (o motor recebe deadline = agora + timeout − margin e recusa começar depois disso), after = o que o main faz com o
   * resultado. kind 'local': run(id, pedido), resolvido no main. O que não está aqui não passa.
   */
  const SCREEN = Object.freeze(
    Object.assign(Object.create(null), {
      folders: { kind: 'engine', timeout: SCREEN_TIMEOUT, params: () => ({ params: {} }) },
      list: {
        kind: 'engine',
        timeout: SCREEN_TIMEOUT,
        params: (id, p) => {
          const folder = text(p.folder, 1000, 1);
          const cursor = p.cursor == null ? null : text(p.cursor, 1000, 1);
          const limit = pageLimit(p.limit);
          if (!folder || (p.cursor != null && !cursor) || !limit) return invalid();
          return { params: { folder, cursor, limit } };
        },
      },
      search: {
        kind: 'engine',
        timeout: SCREEN_TIMEOUT,
        params: (id, p) => {
          const folder = text(p.folder, 1000, 1);
          const query = p.query == null || p.query === '' ? '' : text(p.query, 200, 1);
          const cursor = p.cursor == null ? null : text(p.cursor, 1000, 1);
          const limit = pageLimit(p.limit);
          const filters = screenFilters(p.filters, tagsOf(id));
          if (!folder || query === null || (p.cursor != null && !cursor) || !limit || !filters) return invalid();
          if (!query.trim() && !Object.keys(filters).length) return invalid('Escolha um filtro ou digite algo para buscar.');
          return { params: { folder, query, cursor, limit, body: p.body === true, ...(Object.keys(filters).length ? { filters } : {}) } };
        },
      },
      open: {
        kind: 'engine',
        timeout: SCREEN_TIMEOUT,
        params: (id, p) => {
          const folder = text(p.folder, 1000, 1);
          if (!folder || !isUid(p.uid)) return invalid();
          return { params: { folder, uid: p.uid, markSeen: p.markSeen !== false } };
        },
        // Sugestões: o remetente do que a pessoa abriu (fora de Spam e Lixeira)
        after: (id, params, result) => {
          if (result && result.ok) harvestOpened(id, result.value, params);
        },
      },
      // Conversa (1.6.0): pasta, as UIDs que a tela conhece (até 100) e o escopo; ids e texto nunca vêm da tela
      thread: {
        kind: 'engine',
        timeout: SCREEN_TIMEOUT,
        params: (id, p) => {
          const folder = text(p.folder, 1000, 1);
          const uids = uidList(p.uids, THREAD_UIDS_MAX);
          if (!folder || !uids || !THREAD_SCOPES.includes(p.scope)) return invalid();
          return { params: { folder, uids, scope: p.scope } };
        },
      },
      setFlags: {
        kind: 'engine',
        timeout: QUICK_TIMEOUT,
        params: (id, p) => {
          const folder = text(p.folder, 1000, 1);
          const uids = uidList(p.uids);
          const add = Array.isArray(p.add) ? p.add : [];
          const remove = Array.isArray(p.remove) ? p.remove : [];
          if (!folder || !uids || ![...add, ...remove].every((f) => FLAGS.includes(f)) || (!add.length && !remove.length)) return invalid();
          return { params: { folder, uids, add: [...new Set(add)], remove: [...new Set(remove)] } };
        },
      },
      // Etiquetas (1.6.0): só palavras-chave das etiquetas da conta (a tela nunca inventa uma); o motor confere de novo
      // (regra e PERMANENTFLAGS) e, depois do STORE, se ficou
      setTags: {
        kind: 'engine',
        timeout: QUICK_TIMEOUT,
        params: (id, p) => {
          const folder = text(p.folder, 1000, 1);
          const uids = uidList(p.uids);
          const own = new Set(tagsOf(id).map((t) => t.keyword));
          const list = (v) => (v == null ? [] : Array.isArray(v) && v.length <= TAGS_MAX && v.every((k) => typeof k === 'string' && own.has(k)) ? [...new Set(v)] : null);
          const add = list(p.add);
          const remove = list(p.remove);
          if (!folder || !uids || !add || !remove || (!add.length && !remove.length) || add.some((k) => remove.includes(k))) return invalid();
          return { params: { folder, uids, add, remove } };
        },
        after: (id, params, result) => {
          if (!result.ok) log(`conta="${nameOf(id)}" etiquetas não aplicadas código=${result.error && result.error.code} (mensagens=${params.uids.length})`);
        },
      },
      // 1.7: uidValidity opcional (o "Desfazer": a do destino, como o motor a devolveu) só como texto de dígitos e
      // sempre com a caixa (box, 16 hex: o motor recusa com 'stale' se a conta mudou de caixa); o resultado
      // { to, uidValidity, map, box } volta inteiro
      move: {
        kind: 'engine',
        timeout: QUICK_TIMEOUT,
        params: (id, p) => {
          const folder = text(p.folder, 1000, 1);
          const uids = uidList(p.uids);
          const to = moveTarget(p.to);
          const guard = uidGuard(p);
          if (!folder || !uids || !to || !guard) return invalid();
          return { params: { folder, uids, to, ...guard } };
        },
      },
      // 1.7: a UIDVALIDITY e a caixa da lista que a tela mostrou, como no mover: o motor recusa ('stale', nada apagado)
      // se a pasta ou a caixa mudou desde então
      deleteForever: {
        kind: 'engine',
        timeout: QUICK_TIMEOUT,
        params: (id, p) => {
          const folder = text(p.folder, 1000, 1);
          const uids = uidList(p.uids);
          const guard = uidGuard(p);
          return folder && uids && guard ? { params: { folder, uids, ...guard } } : invalid();
        },
      },
      // Gerenciar pastas (1.6.0). O motor confere o nome contra o servidor (delimitador, repetido, reservado, níveis);
      // aqui só tipos e tamanhos. Renomear/apagar avisam quem guarda caminhos (folderChanged, um por pasta afetada).
      createFolder: {
        kind: 'engine',
        timeout: QUICK_TIMEOUT,
        params: (id, p) => {
          const name = text(p.name, 200, 1);
          const parent = p.parent == null ? null : text(p.parent, 1000, 1);
          if (!name || (p.parent != null && !parent)) return invalid();
          return { params: { name, parent } };
        },
      },
      renameFolder: {
        kind: 'engine',
        timeout: SCREEN_TIMEOUT,
        params: (id, p) => {
          const folder = text(p.folder, 1000, 1);
          const name = text(p.name, 200, 1);
          const hasParent = Object.hasOwn(p, 'parent');
          const parent = !hasParent || p.parent === null ? null : text(p.parent, 1000, 1);
          if (!folder || !name || (hasParent && p.parent !== null && !parent)) return invalid();
          return { params: { folder, name, ...(hasParent ? { parent } : {}) } };
        },
        after: (id, params, result) => folderMoves(id, result),
      },
      deleteFolder: {
        kind: 'engine',
        timeout: FOLDER_DELETE_TIMEOUT,
        params: (id, p) => {
          const folder = text(p.folder, 1000, 1);
          if (!folder) return invalid();
          // O plano só com a pasta
          if (p.dryRun === true) return { params: { folder, dryRun: true } };
          // A execução leva o que a confirmação mostrou: quantas mensagens e subpastas, o modo (labels|trash|forever) e a
          // caixa do plano (1.7): o motor recusa se o plano mudou ou se a conta trocou de servidor, porta ou usuário
          const count = (v) => Number.isInteger(v) && v >= 0 && v <= 10000000;
          const mode = DELETE_MODES.includes(p.mode) ? p.mode : null;
          if (!count(p.expect) || !mode || !count(p.subfolders) || !isBox(p.box)) return invalid();
          return { params: { folder, expect: p.expect, mode, subfolders: p.subfolders, box: p.box } };
        },
        after: (id, params, result) => folderMoves(id, result),
      },
      markFolderRead: {
        kind: 'engine',
        timeout: SCREEN_TIMEOUT,
        params: (id, p) => {
          const folder = text(p.folder, 1000, 1);
          return folder ? { params: { folder } } : invalid();
        },
      },
      // Esvaziar a Lixeira ou o Spam (1.7): o plano só com a pasta; cada fatia (~8 s no motor) com o escopo do plano
      // (quantas, a maior UID, a UIDVALIDITY e a caixa), repetida pela tela enquanto sobrar. A fatia que parou no meio
      // devolve no erro quantas já tirou (deleted, pelo cleanError)
      emptyFolder: {
        kind: 'engine',
        timeout: SCREEN_TIMEOUT,
        params: (id, p) => {
          const folder = text(p.folder, 1000, 1);
          if (!folder) return invalid();
          if (p.dryRun === true) return { params: { folder, dryRun: true } };
          const ok = Number.isInteger(p.expect) && p.expect >= 0 && p.expect <= 10000000 && isUid(p.maxUid) && isValidityText(p.uidValidity) && isBox(p.box);
          return ok ? { params: { folder, expect: p.expect, maxUid: p.maxUid, uidValidity: p.uidValidity, box: p.box } } : invalid();
        },
      },
      send: {
        kind: 'engine',
        timeout: SEND_TIMEOUT,
        margin: SEND_DEADLINE_MARGIN,
        params: (id, p) => prepareSend(id, p.message, { sigRev: p.sigRev === null ? null : typeof p.sigRev === 'string' && SIG_REV_RE.test(p.sigRev) ? p.sigRev : undefined }),
        after: (id, params, result, checked) => {
          if (!result.ok) {
            log(`conta="${nameOf(id)}" envio não concluído código=${result.error && result.error.code}`);
            return;
          }
          // A versão da assinatura sumiu do disco: o e-mail saiu sem a parte rica e a tela avisa
          if (checked.sigSkipped && result.value && typeof result.value === 'object' && !result.value.duplicate && (!result.value.signature || result.value.signature === 'none')) result.value.signature = 'skipped';
          // Enviado (ou repetido) — os anexos escolhidos não servem mais; com erro, ficam para reenviar
          for (const token of checked.used || []) forgetToken(token);
          afterSendOk(id, params, result.value);
          if (!(result.value && result.value.duplicate)) harvestSent(id, params.message);
        },
      },
      reconnect: { kind: 'local', run: (id) => reconnectFromScreen(id) },
      // Modelos (1.6.0): globais — a conta da tela não entra (nem uma que viesse no pedido); só os campos do modelo
      // passam, e o templates.js confere tipos, tamanhos, nome repetido, limite e destinatários
      templates: { kind: 'local', run: () => ({ ok: true, value: { rev: templates.rev(), list: templates.list() } }) },
      templateSave: { kind: 'local', run: (id, p) => templates.save({ id: p.id, name: p.name, subject: p.subject, body: p.body, to: p.to, cc: p.cc, bcc: p.bcc }) },
      templateDelete: { kind: 'local', run: (id, p) => templates.remove(p.id) },
      templateUse: { kind: 'local', run: (id, p) => templates.use(p.id) },
      // Enviar mais tarde (1.6.0): o scheduler confere tudo (sendAt, o agendado ser desta conta e o estado dele); a
      // mensagem passa pelo prepareSend (os mesmos limites do Enviar); caminhos nunca vêm da tela (só tokens)
      schedule: {
        kind: 'local',
        run: (id, p) => scheduler.schedule(id, { message: p.message, sendAt: p.sendAt, jobId: typeof p.jobId === 'string' ? p.jobId : p.jobId == null ? null : '', sigRev: p.sigRev === null ? null : typeof p.sigRev === 'string' && SIG_REV_RE.test(p.sigRev) ? p.sigRev : undefined, anyway: p.anyway === true }),
      },
      scheduled: { kind: 'local', run: (id) => scheduler.list(id) },
      // Painel de pastas recolhido (1.7): preferência do app inteiro, só booleano, gravada pelo main (applySetting, que
      // avisa todas as telas pelo 'prefs'); a tela não manda mais nada
      setFoldersCollapsed: {
        kind: 'local',
        run: (id, p) => {
          if (typeof p.on !== 'boolean') return fail('invalid', 'Pedido inválido.');
          if (typeof setSetting !== 'function') return fail('unknown', 'Não foi possível guardar esta preferência.');
          setSetting('mailFoldersCollapsed', p.on);
          return { ok: true, value: settings().mailFoldersCollapsed === true };
        },
      },
      // Larguras das pastas e da lista (1.8): também do app inteiro; só px inteiros ou null (o padrão), a que não veio fica
      setPaneWidths: {
        kind: 'local',
        run: (id, p) => {
          const patch = paneWidthsPatch(p);
          if (!patch) return fail('invalid', 'Pedido inválido.');
          if (typeof setSetting !== 'function') return fail('unknown', 'Não foi possível guardar esta preferência.');
          setSetting('mailPaneWidths', { ...cleanPaneWidths(settings().mailPaneWidths), ...patch });
          return { ok: true, value: cleanPaneWidths(settings().mailPaneWidths) };
        },
      },
      scheduledAction: {
        kind: 'local',
        run: (id, p) => (typeof p.id === 'string' && SCHEDULE_ACTIONS.includes(p.action) ? scheduler.action(id, { id: p.id, action: p.action, sendAt: p.sendAt, anyway: p.anyway === true }) : fail('invalid', 'Pedido inválido.')),
      },
    }),
  );

  /** Pastas renomeadas/apagadas pelo motor (value.moved: [{ from, to|null }], até 500) → folderChanged de cada uma. */
  function folderMoves(id, result) {
    const moved = !result ? [] : result.ok ? cleanMoved(result.value && result.value.moved) : (result.error && result.error.moved) || [];
    for (const m of moved) folderChanged(id, m.from, m.to);
  }

  /** mail:call: método da tabela, parâmetros limpos, a conta e o prazo do main, e o que o main faz depois. */
  async function screenCall(id, method, raw) {
    const entry = typeof method === 'string' && Object.hasOwn(SCREEN, method) ? SCREEN[method] : null;
    if (!entry) return fail('invalid', 'Operação inválida.');
    const p = plainObject(raw) ? raw : {};
    if (entry.kind === 'local') return entry.run(id, p);
    const checked = entry.params(id, p);
    if (checked.error) return { ok: false, error: checked.error };
    // Smoke (1.7): o método e quantas UIDs cada pedido da tela levou ao motor (os pedaços do lote da seleção)
    if (isSmoke && screenTrace.length < 5000) screenTrace.push({ method, uids: Array.isArray(checked.params.uids) ? checked.params.uids.length : null, at: Date.now() });
    // Prazo é sempre do main (params nunca copia o da tela). Envio: o motor não começa o SMTP se o main desistiria antes.
    // O resto: 2 s antes de o main desistir — o motor recusa começar depois disso (ex.: preso atrás da cópia em Enviados
    // na mesma conexão), para nada acontecer no servidor depois que a tela já mostrou o erro
    const params = { ...checked.params, account: id, deadline: Date.now() + entry.timeout - (entry.margin || SCREEN_DEADLINE_MARGIN) };
    const result = await rpc(method, params, entry.timeout);
    if (entry.after) entry.after(id, params, result, checked);
    return result;
  }

  /**
   * Configurações das telas de e-mail mudaram (Agrupar conversas, painel de pastas recolhido, larguras dos painéis):
   * evento 'prefs' com as três para cada conta de e-mail; o log diz qual mudou (key do applySetting; sem key, as conversas).
   */
  function prefsChanged(key) {
    const prefs = { conversations: settings().mailConversations !== false, foldersCollapsed: settings().mailFoldersCollapsed === true, paneWidths: cleanPaneWidths(settings().mailPaneWidths) };
    for (const a of mailAccounts()) sendToView(a.id, 'prefs', prefs);
    if (key === 'mailFoldersCollapsed') log(`painel de pastas: ${prefs.foldersCollapsed ? 'recolhido' : 'ao lado'}`);
    else if (key === 'mailPaneWidths') log(`larguras dos painéis: pastas=${prefs.paneWidths.folders || 'padrão'} lista=${prefs.paneWidths.list || 'padrão'}`);
    else log(`agrupar conversas: ${prefs.conversations ? 'ligado' : 'desligado'}`);
  }

  /** O que a tela sabe da conta (mail:info e, sem o estado, o evento 'account'). */
  function viewInfo(id) {
    const account = manager.find(id);
    if (!account) return null;
    const m = account.mail || {};
    return {
      id,
      name: account.name,
      color: account.color,
      email: m.email || '',
      displayName: m.displayName || '',
      signature: m.signature || '',
      state: states.get(id) || { state: 'connecting' },
      platform: process.platform,
      showSubject: settings().mailShowSubject !== false,
      conversations: settings().mailConversations !== false,
      foldersCollapsed: settings().mailFoldersCollapsed === true,
      paneWidths: cleanPaneWidths(settings().mailPaneWidths),
      tags: tagsOf(id).map(tagView),
      contactsCount: contacts.count(id),
      sig: sigs.summary(id),
      sigBlock: sigs.block(id),
      scheduled: scheduler.summary(id),
      scheduleMinMs: scheduler.minLeadMs,
      box: boxOf(id),
      ...(batchChunk ? { batchChunk } : {}),
    };
  }

  /** Etiquetas novas da tela (Gerenciar etiquetas): grava a lista limpa e avisa a tela (evento 'account'). */
  async function updateTags(id, input) {
    const previous = tagsOf(id);
    const r = sanitizeTags(input, previous);
    if (r.error) return { ok: false, error: r.error };
    manager.updateMail(id, { tags: r.tags });
    log(`conta="${nameOf(id)}" etiquetas: ${r.tags.length} (criadas=${r.created}, apagadas=${r.removed})`);
    await onAccountUpdated(id, { account: true });
    return { ok: true, tags: r.tags.map(tagView) };
  }

  /**
   * Pasta renomeada (to) ou apagada (to null) no servidor por esta conta: evento interno 'mail-folder-changed' para quem
   * guarda caminhos de pasta (pasta de arquivo da conta, a tela — editor, pasta aberta —, e os agendados).
   */
  function folderChanged(id, from, to = null) {
    const a = text(from, 1000, 1);
    const b = to == null ? null : text(to, 1000, 1);
    if (!isMailAccount(id) || !a || (to != null && !b) || a === b) return false;
    manager.emit('mail-folder-changed', id, { from: a, to: b });
    return true;
  }
  manager.on('mail-folder-changed', (id, change) => {
    if (!isMailAccount(id) || !change) return;
    const account = manager.find(id);
    if (account.mail && account.mail.archive === change.from) manager.updateMail(id, { archive: change.to || null });
    scheduler.folderChanged(id, change.from, change.to); // o original de uma resposta agendada
    sendToView(id, 'folder-changed', { from: change.from, to: change.to });
  });

  async function pickPaths() {
    const win = getWin();
    let paths = null;
    if (pickFiles) paths = await pickFiles({ multiple: true, accept: '', title: 'Anexar arquivos' });
    else {
      const result = await dialog.showOpenDialog(win && !win.isDestroyed() ? win : undefined, { title: 'Anexar arquivos', properties: ['openFile', 'multiSelections'] });
      paths = result.canceled ? null : result.filePaths;
    }
    manager.focusActive();
    return Array.isArray(paths) ? paths : [];
  }

  /** Arquivo do computador para anexar → o que a tela recebe dele: { token, name, size }. */
  function attachToken(account, file, size, { name = safeFilename(path.basename(file)), ...extra } = {}) {
    const token = crypto.randomUUID();
    tokens.set(token, { account, path: file, name, size, expires: Date.now() + ATTACH_TTL, ...extra });
    return { token, name, size };
  }

  /** O arquivo solto dá para anexar? 'file' (com o tamanho), 'folder' ou null (sumiu, sem permissão, disco que não responde). */
  async function statDropped(file) {
    let timer = null;
    const late = new Promise((resolve) => (timer = setTimeout(() => resolve(null), DROP_STAT_MS)));
    const look = (async () => {
      const st = await fs.promises.stat(file);
      if (st.isDirectory()) return { kind: 'folder' };
      if (!st.isFile()) return null;
      await fs.promises.access(file, fs.constants.R_OK);
      return { kind: 'file', size: st.size };
    })().catch(() => null);
    const result = await Promise.race([look, late]);
    clearTimeout(timer);
    return result;
  }

  /** O arquivo está na pasta temporária do sistema? Some sem avisar: a miniatura da captura de tela, o que sai de um .zip aberto. */
  async function inSystemTemp(file) {
    try {
      const [root, real] = await Promise.all([fs.promises.realpath(app.getPath('temp')), fs.promises.realpath(file)]);
      const rel = path.relative(root, real); // no Windows não diferencia maiúsculas
      return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
    } catch {
      return false;
    }
  }

  /**
   * Pasta só de um arquivo arrastado, em mail-tmp. `write(caminho)` grava o arquivo. → o anexo, ou null. O token não vence:
   * esta cópia costuma ser a única, e o editor pode ficar aberto por dias. Sai depois do envio, com a conta ou ao sair do app.
   */
  async function dropCopy(account, name, size, write) {
    const temp = path.join(tmpRoot, crypto.randomBytes(12).toString('hex'));
    // Nome oculto ganha um "_": a limpeza de mail-tmp lê a marca .opened das pastas (rescueEdited)
    const target = path.join(temp, name.startsWith('.') ? `_${name}` : name);
    try {
      await fs.promises.mkdir(temp, { recursive: true, mode: 0o700 });
      await write(target);
      return attachToken(account, target, size, { name, temp, expires: Infinity });
    } catch {
      fs.rm(temp, { recursive: true, force: true }, () => {});
      return null;
    }
  }

  /**
   * Arquivos soltos na tela de e-mail → { files: [{ token, name, size }], folders, large, failed (nomes), extra (além de 50) }.
   * Cada item é { path, name } (arquivo do disco, lido na hora de enviar, como no clipe) ou { name, bytes } (sem arquivo:
   * uma imagem arrastada do navegador), que vai para uma pasta só dele em mail-tmp e sai com o token. O que está na pasta
   * temporária do sistema é copiado já para lá: some antes do envio.
   */
  async function droppedFiles(id, list, opts) {
    const out = { files: [], folders: [], large: [], failed: [], extra: plainObject(opts) && Number.isInteger(opts.extra) && opts.extra > 0 ? opts.extra : 0 };
    if (!Array.isArray(list)) return out;
    const at = Date.now();
    sweepTokens();
    const fileOf = (item) => (typeof item.path === 'string' && item.path.length <= 4096 && !item.path.includes('\0') && path.isAbsolute(item.path) ? item.path : null);
    const items = list.slice(0, 200).filter((item) => plainObject(item) && (item.path == null || fileOf(item)));
    const stats = await Promise.all(items.map((item) => (fileOf(item) ? statDropped(fileOf(item)) : null)));
    let bytes = 0;
    let copied = 0;
    for (const [i, item] of items.entries()) {
      const file = fileOf(item);
      const name = safeFilename((typeof item.name === 'string' && item.name) || (file ? path.basename(file) : ''));
      if (out.files.length >= MAX_ATTACHMENTS) {
        out.extra++;
        continue;
      }
      if (file) {
        const st = stats[i];
        if (!st) out.failed.push(name);
        else if (st.kind === 'folder') out.folders.push(name);
        else if (st.size <= MAX_ATTACH_BYTES && copied + st.size <= DROP_COPY_BYTES && (await inSystemTemp(file))) {
          copied += st.size;
          const copy = await dropCopy(id, name, st.size, async (target) => {
            await fs.promises.copyFile(file, target, fs.constants.COPYFILE_EXCL);
            await fs.promises.chmod(target, 0o600);
          });
          if (copy) out.files.push(copy);
          else out.failed.push(name);
        } else out.files.push(attachToken(id, file, st.size, { name }));
        continue;
      }
      if (item.large === true || (item.bytes instanceof Uint8Array && bytes + item.bytes.byteLength > MAX_ATTACH_BYTES)) {
        out.large.push(name);
        continue;
      }
      if (!(item.bytes instanceof Uint8Array)) {
        out.failed.push(name);
        continue;
      }
      bytes += item.bytes.byteLength;
      const copy = await dropCopy(id, name, item.bytes.byteLength, (target) => fs.promises.writeFile(target, item.bytes, { mode: 0o600, flag: 'wx' }));
      if (copy) out.files.push(copy);
      else out.failed.push(name);
    }
    if (!isMailAccount(id)) {
      for (const f of out.files) forgetToken(f.token); // a conta foi removida enquanto os arquivos eram lidos
      return { ...out, files: [] };
    }
    log(`conta="${nameOf(id)}" arrastados: anexos=${out.files.length} pastas=${out.folders.length} grandes=${out.large.length} sem leitura=${out.failed.length} a mais=${out.extra}`);
    // Solto sem editor aberto: a mensagem nova espera o destinatário, então a janela vem para a frente (se a conta ainda é
    // a da tela e a leitura foi rápida)
    if (out.files.length && plainObject(opts) && opts.focus === true && typeof raiseWindow === 'function' && manager.activeId === id && Date.now() - at < DROP_RAISE_MS) {
      raiseWindow();
      manager.focusActive();
    }
    return out;
  }

  /** Um arquivo da assinatura (imagem ou HTML), pelo seletor do Palette (Linux, smoke) ou o do sistema. */
  async function pickOne({ kind }) {
    const image = kind === 'image';
    const title = image ? 'Escolher imagem da assinatura' : 'Importar assinatura em HTML';
    const extensions = image ? ['png', 'jpg', 'jpeg', 'gif', 'webp'] : ['html', 'htm'];
    let paths = null;
    if (pickFiles) paths = await pickFiles({ multiple: false, accept: extensions.map((e) => `.${e}`).join(','), title });
    else {
      const win = getWin();
      const result = await dialog.showOpenDialog(win && !win.isDestroyed() ? win : undefined, { title, properties: ['openFile'], filters: [{ name: image ? 'Imagens' : 'Páginas HTML', extensions }] });
      paths = result.canceled ? null : result.filePaths;
    }
    manager.focusActive();
    const file = Array.isArray(paths) ? paths[0] : null;
    return typeof file === 'string' && path.isAbsolute(file) ? file : null;
  }

  async function pickSavePath(filename) {
    const name = safeFilename(filename);
    if (pickSave) {
      const chosen = await pickSave({ suggestedName: name, title: 'Salvar anexo' });
      manager.focusActive();
      if (!chosen || !path.isAbsolute(chosen)) return null;
      return fs.existsSync(chosen) ? uniquePath(path.dirname(chosen), path.basename(chosen)) : chosen; // o seletor do Palette não pergunta se substitui
    }
    const win = getWin();
    const result = await dialog.showSaveDialog(win && !win.isDestroyed() ? win : undefined, { title: 'Salvar anexo', defaultPath: path.join(app.getPath('downloads'), name) });
    manager.focusActive();
    return result.canceled || !result.filePath ? null : result.filePath;
  }

  const attachmentParams = (p) => {
    const o = p && typeof p === 'object' ? p : {};
    const folder = text(o.folder, 1000, 1);
    const id = text(o.id, 300, 1);
    if (!folder || !isUid(o.uid) || !id) return null;
    return { folder, uid: o.uid, id, filename: safeFilename(typeof o.filename === 'string' ? o.filename : 'anexo') };
  };

  const accountGone = () => fail('not-found', 'A conta foi removida.');

  /** Testa os servidores guardados da conta com este segredo → { imap, smtp } (cada um { ok, error? }) | { error }. */
  async function testAccountSecret(id, secret) {
    if (!isMailAccount(id)) return { error: accountGone().error };
    const tested = await rpc('test', { config: workerConfig(manager.find(id)), secret });
    if (!tested.ok) return { error: tested.error };
    const r = tested.value && typeof tested.value === 'object' ? tested.value : {};
    const side = (s) => (s && s.ok ? { ok: true } : { ok: false, error: cleanError((s && s.error) || { code: 'unknown' }) });
    return { imap: side(r.imap), smtp: side(r.smtp) };
  }

  /**
   * Retrato da conta antes de um teste de senha: a geração (senha gravada, servidor trocado) e os servidores, usuários e
   * certificados da configuração. O main.js troca account.mail antes de chamar onAccountUpdated (lê o cofre no meio):
   * a comparação dos servidores pega essa janela.
   */
  const snapshot = (id) => {
    const account = manager.find(id);
    return { generation: generationOf(id), connection: account && account.mail ? connectionKey(account.mail) : null };
  };
  const unchangedSince = (id, before) => {
    const now = snapshot(id);
    return !!before && now.generation === before.generation && now.connection !== null && now.connection === before.connection;
  };
  const CHANGED_TEXT = 'A conta mudou enquanto testava. Tente de novo.';

  /**
   * Grava o segredo aceito, acerta o booleano smtpSeparate e religa a conta → null, ou um `fail` sem gravar nada:
   * conta removida, ou editada (senha gravada por outro caminho, servidor trocado) desde `before` — o teste valeu para
   * a conta como ela era.
   */
  async function saveAccepted(id, saved, before) {
    if (!isMailAccount(id)) return accountGone();
    if (!unchangedSince(id, before)) {
      log(`conta="${nameOf(id)}" senha testada não gravada: a conta mudou durante o teste`);
      return fail('canceled', CHANGED_TEXT);
    }
    try {
      await secrets.save(id, saved);
    } catch (e) {
      log(`conta="${nameOf(id)}" senha não gravada: ${e.message}`);
    }
    manager.updateMail(id, { smtpSeparate: hasSeparateSmtp(saved) });
    await enqueue(id, () => startAccount(id));
    manager.setLoginState(id, true);
    return null;
  }

  /**
   * Senha nova pela tela (mail:set-password) → { ok: true, smtpWarning?: { code, message } } | { ok: false, error }.
   *
   * `{ password, smtpPassword? }` (senha recusada / memória limpa): testa antes de gravar e decide só pelo IMAP — com a
   * porta de envio bloqueada ou o SMTP fora do ar a conta ainda tem de voltar a receber. SMTP testado com `smtpPassword`
   * (se veio) ou a senha de SMTP guardada; recusada a guardada, tenta o SMTP só com a senha da conta (senhas unificadas
   * no provedor). Envio ainda com erro → grava assim mesmo (nunca a senha de SMTP digitada que foi recusada) e devolve
   * `smtpWarning` para a tela avisar.
   *
   * `{ smtpPassword }` sem `password` (a linha "Senha do SMTP" da tela, que não guarda a senha da conta): ver
   * setSmtpPassword.
   *
   * Nos dois: conta editada enquanto testava (senha gravada por outro caminho, servidor trocado) → 'canceled' sem gravar
   * nem religar (saveAccepted).
   */
  async function setPassword(id, p) {
    const o = p && typeof p === 'object' ? p : {};
    const password = typeof o.password === 'string' && o.password.length >= 1 && o.password.length <= 1000 ? o.password : null;
    const smtpGiven = typeof o.smtpPassword === 'string' && o.smtpPassword.length >= 1 && o.smtpPassword.length <= 1000 ? o.smtpPassword : null;
    if (!password && !smtpGiven) return fail('invalid', 'Digite a senha.');
    const gone = accountGone;
    if (!isMailAccount(id) || !manager.find(id).mail) return gone();
    if (!password) return setSmtpPassword(id, smtpGiven);
    const before = snapshot(id); // antes de ler o cofre: o que for gravado depois disso vence o que esta tela testou
    const old = await secrets.load(id).catch(() => null);
    const candidate = smtpGiven || (old && old.smtpPassword) || null;
    const test = (secret) => testAccountSecret(id, secret);
    const first = await test({ password, ...(candidate ? { smtpPassword: candidate } : {}) });
    if (first.error) return { ok: false, error: first.error };
    if (!first.imap.ok) return { ok: false, error: first.imap.error };
    let saved = { password, ...(candidate ? { smtpPassword: candidate } : {}) };
    let warning = null;
    if (!first.smtp.ok) {
      if (first.smtp.error.code === 'auth' && candidate) {
        const again = await test({ password });
        if (!again.error && again.smtp.ok) saved = { password }; // a separada estava velha: o SMTP usa a senha da conta
        else {
          saved = { password, ...(old && old.smtpPassword ? { smtpPassword: old.smtpPassword } : {}) };
          warning = first.smtp.error;
        }
      } else warning = first.smtp.error;
    }
    const refused = await saveAccepted(id, saved, before);
    if (refused) return refused;
    log(`conta="${nameOf(id)}" senha nova aceita${warning ? ` envio com erro código=${warning.code}` : ''}`);
    return { ok: true, ...(warning ? { smtpWarning: { code: warning.code, message: warning.message } } : {}) };
  }

  /**
   * Só a senha do SMTP: a tela não guarda a senha da conta (a tela renderiza e-mail de fora; ela fica só no cofre), então
   * o teste usa a senha da conta já gravada — sem ela, pede a senha da conta de novo ('invalid'). O IMAP ainda tem de
   * aceitar (senão devolve o erro dele, sem gravar nada). Grava só o que o SMTP aceitou de fato: SMTP ok → grava
   * { password, smtpPassword } ({ password } se for a mesma) e religa → { ok: true }. Qualquer erro do SMTP (senha
   * recusada, fora do ar, porta bloqueada, certificado) → não grava nada, a senha de SMTP guardada (que pode estar
   * funcionando) fica, e devolve { ok: true, smtpWarning } — a tela, que pode pedir isto sem saber senha nenhuma, nunca
   * troca uma senha que funciona por outra não testada.
   */
  async function setSmtpPassword(id, smtpPassword) {
    const before = snapshot(id);
    const old = await secrets.load(id).catch(() => null);
    if (!isMailAccount(id)) return accountGone();
    if (!old || typeof old.password !== 'string' || !old.password) return fail('invalid', 'Digite a senha da conta de novo.');
    const tested = await testAccountSecret(id, { password: old.password, smtpPassword });
    if (tested.error) return { ok: false, error: tested.error };
    if (!tested.imap.ok) return { ok: false, error: tested.imap.error };
    if (!tested.smtp.ok) {
      const warning = tested.smtp.error;
      log(warning.code === 'auth' ? `conta="${nameOf(id)}" senha do SMTP recusada` : `conta="${nameOf(id)}" senha do SMTP não gravada: envio não testado código=${warning.code}`);
      return { ok: true, smtpWarning: { code: warning.code, message: warning.message } };
    }
    const refused = await saveAccepted(id, smtpPassword === old.password ? { password: old.password } : { password: old.password, smtpPassword }, before);
    if (refused) return refused;
    log(`conta="${nameOf(id)}" senha do SMTP nova aceita`);
    return { ok: true };
  }

  /** Conta de e-mail com este endereço (sem diferenciar maiúsculas), ou null. */
  const accountWithAddress = (email) => {
    const wanted = String(email || '').toLowerCase();
    return (wanted && mailAccounts().find((a) => String(a.mail.email || '').toLowerCase() === wanted)) || null;
  };

  /**
   * Teste do formulário (shell:mail-test): com usuário vazio, endereço completo e, se a senha for recusada, a parte local.
   * `id` (opcional, editar conta) reaproveita os certificados confiados da conta para os mesmos servidores e, sem
   * `smtpSame: true` nem senha de SMTP digitada, testa o SMTP com a senha de SMTP separada já guardada — o que é
   * testado é o que o shell:update grava. Conta nova com endereço já no Palette: recusa sem falar com servidor.
   */
  async function testFromShell(data) {
    const d = data && typeof data === 'object' ? data : {};
    // Editar conta (id de uma conta de e-mail): o certificado já confiado vale para o mesmo servidor, sem pedir de novo
    const owner = typeof d.id === 'string' && isMailAccount(d.id) ? manager.find(d.id) : null;
    const config = sanitizeMailConfig({ ...(d.mail || {}), pins: d.pins || (d.mail && d.mail.pins) }, { allowEmptyUser: true, previous: owner ? owner.mail : null });
    const password = typeof d.password === 'string' && d.password.length >= 1 && d.password.length <= 1000 ? d.password : null;
    const smtpPassword = typeof d.smtpPassword === 'string' && d.smtpPassword.length >= 1 && d.smtpPassword.length <= 1000 ? d.smtpPassword : null;
    const invalid = (message) => ({ imap: { ok: false, error: { code: 'invalid', message } }, smtp: { ok: false, error: { code: 'invalid', message } }, user: { imap: '', smtp: '' } });
    if (!config) return invalid('Confira o endereço e os servidores (porta 1–65535, segurança TLS ou STARTTLS).');
    if (!owner) {
      const existing = accountWithAddress(config.email);
      if (existing) {
        log('teste de conta: endereço já está no Palette');
        return { ...invalid(DUPLICATE_TEXT), duplicate: true, existingId: existing.id };
      }
    }
    if (!password) return invalid('Digite a senha.');
    let smtpSecret = smtpPassword;
    if (!smtpSecret && owner && d.smtpSame !== true) {
      const old = await secrets.load(owner.id).catch(() => null);
      if (old && old.smtpPassword) smtpSecret = old.smtpPassword;
    }
    const secret = { password, ...(smtpSecret ? { smtpPassword: smtpSecret } : {}) };
    const email = config.email;
    const local = presets.localPart(email);
    const autoImap = !config.imap.user;
    const autoSmtp = !config.smtp.user;
    const run = async (imapUser, smtpUser) => {
      const cfg = { ...config, imap: { ...config.imap, user: imapUser }, smtp: { ...config.smtp, user: smtpUser } };
      const res = await rpc('test', { config: cfg, secret });
      if (!res.ok) return { imap: { ok: false, error: res.error }, smtp: { ok: false, error: res.error } };
      const v = res.value && typeof res.value === 'object' ? res.value : {};
      const side = (s) => (s && s.ok ? { ok: true } : { ok: false, error: cleanError(s && s.error) });
      return { imap: side(v.imap), smtp: side(v.smtp), folders: Number.isInteger(v.folders) ? v.folders : undefined, capabilities: Array.isArray(v.capabilities) ? v.capabilities.slice(0, 80).map((c) => String(c).slice(0, 60)) : undefined };
    };
    const started = Date.now();
    let user = { imap: autoImap ? email : config.imap.user, smtp: autoSmtp ? email : config.smtp.user };
    let result = await run(user.imap, user.smtp);
    const retryImap = autoImap && !result.imap.ok && result.imap.error.code === 'auth' && local !== email;
    const retrySmtp = autoSmtp && !result.smtp.ok && result.smtp.error.code === 'auth' && local !== email;
    if (retryImap || retrySmtp) {
      const second = { imap: retryImap ? local : user.imap, smtp: retrySmtp ? local : user.smtp };
      const again = await run(second.imap, second.smtp);
      // Fica com o que funcionou em cada lado (o lado que já tinha dado certo não é refeito com outro usuário)
      if (retryImap) {
        result.imap = again.imap;
        user.imap = second.imap;
      }
      if (retrySmtp) {
        result.smtp = again.smtp;
        user.smtp = second.smtp;
      }
      if (again.folders !== undefined) result.folders = again.folders;
      if (again.capabilities) result.capabilities = again.capabilities;
    }
    log(`teste de conta imap=${result.imap.ok ? 'ok' : result.imap.error.code} smtp=${result.smtp.ok ? 'ok' : result.smtp.error.code} (${config.imap.host}:${config.imap.port} ${config.imap.security}, ${config.smtp.host}:${config.smtp.port} ${config.smtp.security}) em ${Math.round((Date.now() - started) / 100) / 10}s`);
    if (!result.imap.ok || !result.smtp.ok) user = { imap: result.imap.ok ? user.imap : '', smtp: result.smtp.ok ? user.smtp : '' };
    return { ...result, user };
  }

  // Configuração automática: HTTP pela rede do Chromium (proxy do sistema) numa sessão em memória, sem cookies
  const discoverDeps = () => {
    const ses = session.fromPartition('palette-mail-discover', { cache: false });
    if (!guardedDiscoverSessions.has(ses)) {
      guardedDiscoverSessions.add(ses);
      // Só https, inclusive em cada salto de redirecionamento: a Response do session.fetch não traz a URL final, então a
      // checagem de res.url do autoconfig nunca roda aqui e um https→http entregaria um XML que qualquer um no caminho
      // pode trocar. Sem filtro de URL: pega todo pedido da sessão. (redirect 'manual'/'error' cortaria https→https.)
      ses.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !/^https:/i.test(details.url) }));
    }
    return {
      fetch: (url, init) => ses.fetch(url, { ...init, credentials: 'omit', bypassCustomProtocolHandlers: true }),
      resolveMx: (domain) => dns.promises.resolveMx(domain),
      resolveSrv: (name) => dns.promises.resolveSrv(name),
    };
  };

  /** Canal mail:* que responde: só da tela de e-mail (fromMail); fn recebe a conta, nunca vinda da tela. */
  const handleMail = (channel, fn) =>
    ipcMain.handle(channel, (event, ...args) => {
      const id = fromMail(event);
      return id ? fn(id, ...args) : null;
    });
  /** Canal mail:* só de ida, com a mesma conferência. */
  const onMail = (channel, fn) =>
    ipcMain.on(channel, (event, ...args) => {
      const id = fromMail(event);
      if (id) fn(id, ...args);
    });

  function registerIpc(shellHandle) {
    handleMail('mail:info', (id) => viewInfo(id));

    handleMail('mail:call', (id, method, params) => screenCall(id, method, params));

    handleMail('mail:pick-files', async (id) => {
      sweepTokens();
      const out = [];
      for (const file of (await pickPaths()).slice(0, MAX_ATTACHMENTS)) {
        let st;
        try {
          st = fs.statSync(file);
        } catch {
          continue;
        }
        if (!st.isFile()) continue;
        out.push(attachToken(id, file, st.size));
      }
      return out;
    });

    // Arquivos arrastados para a tela (1.9): o caminho vem do preload (webUtils), nunca da página; sem caminho, os bytes
    handleMail('mail:drop-files', (id, list, opts) => droppedFiles(id, list, opts));

    handleMail('mail:save-attachment', async (id, p) => {
      const a = attachmentParams(p);
      if (!a) return fail('invalid');
      const target = await pickSavePath(a.filename);
      if (!target) return { ok: false, canceled: true };
      const saved = await rpc('saveAttachment', { account: id, folder: a.folder, uid: a.uid, id: a.id, path: target, deadline: Date.now() + TIMEOUTS.saveAttachment - SCREEN_DEADLINE_MARGIN });
      if (!saved.ok) return { ok: false, error: saved.error };
      markDownloaded(target);
      if (process.platform === 'darwin') app.dock.downloadFinished(target);
      return { ok: true, path: target };
    });

    handleMail('mail:open-attachment', async (id, p) => {
      const a = attachmentParams(p);
      if (!a) return fail('invalid');
      if (!canOpen(a.filename)) return fail('invalid', 'Este tipo de arquivo não abre direto pelo Palette. Use Salvar.');
      const dir = path.join(tmpRoot, crypto.randomBytes(12).toString('hex'));
      try {
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      } catch {
        return fail('unknown', 'Não foi possível preparar o arquivo.');
      }
      // Nome oculto (".x.pdf") ganha um "_" na frente: a limpeza depois de uma queda ignora nomes com ponto no começo
      const target = path.join(dir, a.filename.startsWith('.') ? `_${a.filename}` : a.filename);
      const saved = await rpc('saveAttachment', { account: id, folder: a.folder, uid: a.uid, id: a.id, path: target, deadline: Date.now() + TIMEOUTS.saveAttachment - SCREEN_DEADLINE_MARGIN });
      if (!saved.ok) return { ok: false, error: saved.error };
      // Quarentena primeiro (num arquivo só leitura ela falharia), depois só leitura: o editor pede "Duplicar"/"Salvar
      // como" em vez de gravar numa cópia que some ao sair. O mtime registrado acusa edição mesmo assim (ver rescueEdited).
      await markDownloaded(target);
      try {
        fs.chmodSync(target, 0o444);
      } catch {}
      try {
        const mtimeMs = fs.statSync(target).mtimeMs;
        opened.set(target, mtimeMs);
        // Marca "chegou a abrir" ao lado (antes do openPath): depois de uma queda, a partida só resgata o que tem marca
        fs.writeFileSync(path.join(dir, OPENED_MARK), JSON.stringify({ name: path.basename(target), mtimeMs }), { mode: 0o600, flag: 'wx' });
      } catch {}
      const problem = await shell.openPath(target);
      return problem ? fail('unknown', 'Nenhum aplicativo abriu este arquivo.') : { ok: true };
    });

    onMail('mail:open-link', (_id, url) => {
      const target = String(url || '');
      if (target.length <= 4000 && /^https?:\/\//i.test(target)) shell.openExternal(target);
    });

    onMail('mail:remote-images', (id, allow) => manager.setMailRemoteImages(id, allow === true));

    handleMail('mail:set-password', (id, p) => setPassword(id, p));

    // Etiquetas e sugestões de endereços (1.6.0)
    handleMail('mail:update-tags', (id, list) => updateTags(id, list));
    // "Agrupar conversas" (1.6.0): configuração do app inteiro, gravada pelo main (setSetting) e avisada a todas as telas
    handleMail('mail:set-conversations', (_id, on) => {
      if (typeof on !== 'boolean' || typeof setSetting !== 'function') return false;
      setSetting('mailConversations', on);
      return settings().mailConversations !== false;
    });
    handleMail('mail:contacts', (id, p) => {
      const o = plainObject(p) ? p : {};
      const query = typeof o.query === 'string' && o.query.length <= 100 ? o.query : null;
      const limit = o.limit == null ? 8 : Number.isInteger(o.limit) && o.limit >= 1 && o.limit <= 8 ? o.limit : null;
      if (query == null || limit == null) return [];
      return contacts.suggest(id, query, limit);
    });
    handleMail('mail:contact-forget', (id, address) => (typeof address === 'string' && address.length <= 254 ? contacts.forget(id, address) : false));
    handleMail('mail:contacts-clear', async (id) => {
      const ok = contacts.clear(id);
      if (ok) {
        log(`conta="${nameOf(id)}" sugestões apagadas`);
        await onAccountUpdated(id, { account: true });
      }
      return ok;
    });

    // Assinatura com imagem ou HTML (1.6.0): escolher, importar e baixar guardam o arquivo num token desta conta (10
    // min) até o Salvar; a prévia sai do motor com o mesmo código do envio
    handleMail('mail:signature-pick-image', (id) => sigs.pickImage(id));
    handleMail('mail:signature-import', (id) => sigs.importHtml(id));
    handleMail('mail:signature-fetch', (id, token) => (typeof token === 'string' && token.length <= 64 ? sigs.fetchRemote(id, token) : fail('invalid')));
    handleMail('mail:signature-preview', (id, p) => {
      if (p == null) return sigs.preview(id, null);
      const o = plainObject(p) ? p : null;
      const spec = o && sigSpec(o.sig);
      if (!spec || (o.text != null && typeof o.text !== 'string')) return fail('invalid', 'Assinatura inválida.');
      if (spec.kind === 'text') return { ok: true, rev: null, html: '' };
      return sigs.preview(id, spec, cleanSignature(o.text));
    });

    handleMail('mail:update-identity', async (id, p) => {
      const o = plainObject(p) ? p : {};
      const patch = {};
      if (o.displayName !== undefined) patch.displayName = cleanLine(o.displayName, 100);
      if (o.signature !== undefined) patch.signature = cleanSignature(o.signature);
      const account = manager.find(id);
      const current = account && account.mail && account.mail.sig && typeof account.mail.sig === 'object' ? account.mail.sig : null;
      // sig gravado por uma versão mais nova (tipo que esta não conhece): a tela o mostra como "Só texto" e manda isso de
      // volta ao salvar o nome — não é um pedido para apagá-lo (a pasta dele fica para quando a versão nova voltar)
      const known = !!current && (current.kind === 'image' || current.kind === 'html') && SIG_REV_RE.test(String(current.rev));
      const currentText = cleanSignature(account && account.mail ? account.mail.signature : '');
      const text = patch.signature !== undefined ? patch.signature : currentText;
      let spec = null;
      if (o.sig !== undefined) {
        spec = sigSpec(o.sig);
        if (!spec) return fail('invalid', 'Assinatura inválida.');
        if (current && !known && spec.kind === 'text') spec = null;
      } else if (known && patch.signature !== undefined && patch.signature !== currentText) {
        // texto novo por um caminho sem o sig (tela antiga): a parte rica segue, numa versão com o texto novo
        spec = { kind: current.kind, alt: current.alt || '', width: current.width || null, link: current.link || '' };
      }
      // Nada mudou na parte rica (só o nome do remetente, por exemplo): a versão fica — o editor aberto não fica "Desatualizado"
      if (spec && current && spec.kind === current.kind && spec.imageToken == null && spec.importToken == null && text === currentText) {
        const same = spec.kind === 'html' || (cleanLine(spec.alt, 300) === (current.alt || '') && (spec.width == null || spec.width === current.width) && (spec.link || '') === (current.link || ''));
        if (same) spec = null;
      }
      if (spec && spec.kind === 'text' && !current) spec = null;
      if (!Object.keys(patch).length && !spec) return true;
      if (spec) {
        const saved = await sigs.save(id, spec, text);
        if (!saved.ok) return saved;
        if (!manager.find(id)) return fail('not-found', 'A conta foi removida.');
        patch.sig = saved.sig;
      }
      manager.updateMail(id, patch);
      if (spec) sigs.committed(id);
      await onAccountUpdated(id, { identity: true });
      return true;
    });

    // Formulário da barra
    shellHandle('shell:mail-discover', async (_event, email) => {
      const started = Date.now();
      const result = await autoconfig.discover(String(email == null ? '' : email).slice(0, 320), discoverDeps());
      log(`descoberta ${result.ok ? `fonte=${result.source}${result.provider ? ` provedor=${result.provider.id}` : ''}${result.confirmHost ? ' (confirmar servidor)' : ''}` : result.microsoft ? 'conta Microsoft' : 'não achou'} em ${Math.round((Date.now() - started) / 100) / 10}s`);
      return result;
    });
    shellHandle('shell:mail-test', (_event, data) => testFromShell(data));
  }

  return {
    start,
    shutdown: () => beforeQuit() || quitPromise || Promise.resolve(),
    beforeQuit,
    workerInfo,
    memory,
    onAccountAdded,
    onAccountUpdated,
    onAccountRemoved,
    reconnectAll,
    state: (id) => states.get(id) || null,
    restartWorker,
    call,
    secureStorage: () => secrets.status(),
    // Smoke: o estado depois da 1ª checagem do cofre (no Linux sem chaveiro ela pode levar segundos)
    secureStorageReady: () => secrets.ready.then(() => secrets.status()),
    registerIpc,
    notified,
    screenTrace,
    blockedCount: (id) => manager.mailBlocked(id),
    secrets,
    // 1.6.0 (base das próximas etapas): envio compartilhado com o agendador, dados por recurso e pasta renomeada/apagada
    prepareSend,
    afterSendOk,
    viewInfo,
    registerMailData,
    dataDir,
    removeAccountData,
    folderChanged,
    // 1.6.0, etapa 3: sugestões de endereços (o agendador e os modelos usam as mesmas) e etiquetas
    contacts,
    tagsOf,
    updateTags,
    // 1.6.0, etapa 4: "Agrupar conversas" mudou (Configurações ou a própria tela)
    prefsChanged,
    // 1.6.0, etapa 5: assinatura (o agendador usa forSend(id, rev), copyRev, loadSnapshot e setPinnedSource)
    signatures: sigs,
    // 1.6.0, etapa 6: modelos (globais)
    templates,
    // 1.6.0, etapa 7: enviar mais tarde (confirmRemove conta os da conta; o aviso ao sair, os que saem em 24 h)
    scheduler,
    scheduledCount: (id) => scheduler.count(id),
    scheduledDue: (ms) => scheduler.dueWithin(ms),
    // Texto do "Remover conta" (confirmRemove do main): os agendados da conta saem com ela
    scheduledRemoveNote: (id) => {
      const n = isMailAccount(id) ? scheduler.count(id) : 0;
      return n ? (n === 1 ? '1 e-mail agendado será descartado.' : `${n} e-mails agendados serão descartados.`) : '';
    },
  };
}

module.exports = { createMailService, sanitizeMailConfig, connectionChanged, safeFilename, canOpen, sanitizeHost, hasSeparateSmtp, sanitizeTags, cleanStoredTags, tagKeyword, sigSpec };
