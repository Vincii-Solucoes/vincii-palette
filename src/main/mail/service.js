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
//     conta de e-mail, na página local da tela) e os parâmetros validados — a conta nunca vem da tela;
//   - os canais shell:mail-discover/shell:mail-test do formulário da barra.
// Diagnóstico em calls.log como `e-mail conta="X" …`: estado, host, código de erro — nunca senha, endereço de terceiros,
// assunto ou corpo.
const crypto = require('node:crypto');
const dns = require('node:dns');
const fs = require('node:fs');
const path = require('node:path');
const { fileURLToPath } = require('node:url');
const { X509Certificate } = require('node:crypto');
const { dialog, ipcMain, session, shell, utilityProcess, safeStorage: systemSafeStorage } = require('electron');
const { createSecrets, createFakeSafeStorage } = require('./secrets');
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

const ERROR_CODES = ['auth', 'tls-untrusted', 'tls-expired', 'tls-pin', 'connect', 'protocol', 'not-found', 'too-large', 'invalid', 'offline', 'canceled', 'unknown'];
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

function cleanError(error) {
  const e = error && typeof error === 'object' ? error : {};
  const code = ERROR_CODES.includes(e.code) ? e.code : 'unknown';
  const out = { code, message: typeof e.message === 'string' && e.message ? e.message.slice(0, 500) : ERROR_TEXT[code] };
  if (code.startsWith('tls') && e.detail) out.detail = cleanCert(e.detail);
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
const FLAGS = ['\\Seen', '\\Flagged', '\\Answered'];
const MAX_BODY = 2 * 1024 * 1024;
const MAX_ATTACHMENTS = 50;
const MAX_ATTACH_BYTES = 25 * 1024 * 1024;

function uidList(value) {
  if (!Array.isArray(value) || !value.length || value.length > 500 || !value.every(isUid)) return null;
  return [...new Set(value)];
}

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

// send: acima do prazo do motor (até ~60 s antes do SMTP + 150 s de SMTP), que recebe `deadline` = agora + 235 s e
// recusa começar o SMTP se não daria tempo — o main nunca desiste de um envio que ainda pode sair
const TIMEOUTS = { open: 60000, list: 60000, search: 60000, folders: 60000, send: 240000, saveAttachment: 180000, test: 30000, shutdown: 2500, ping: 15000 };
const SCREEN_METHODS = ['folders', 'list', 'search', 'open', 'setFlags', 'move', 'deleteForever', 'send', 'reconnect'];
const NO_PROBE = ['shutdown', 'test', 'ping']; // prazo estourado nesses não dispara o vigia de travamento
// Pedidos da tela (menos send e reconnect) e saveAttachment levam `deadline` = agora + prazo do método no main − esta
// folga: o motor recusa o que não começou até 1 s antes dele, e nada acontece no servidor (nem arquivo aparece no disco)
// depois que a tela já mostrou o erro
const SCREEN_DEADLINE_MARGIN = 2000;
const SEND_TIMEOUT_TEXT = 'Não deu para confirmar o envio: o e-mail demorou demais para responder. Confira em Enviados antes de enviar de novo.';
const SEND_RESTART_TEXT = 'O e-mail reiniciou durante o envio: a mensagem pode ter saído. Confira em Enviados antes de enviar de novo.';
const DUPLICATE_TEXT = 'Este e-mail já está no Palette.';

/** Há senha de SMTP separada de verdade? Igual à da conta não conta: o cofre descarta (`cleanSecret`). */
const hasSeparateSmtp = (s) => !!(s && typeof s.smtpPassword === 'string' && s.smtpPassword && s.smtpPassword !== s.password);
// A sessão da descoberta automática só fala https (inclusive nos redirecionamentos): uma vez por processo
const guardedDiscoverSessions = new WeakSet();

function createMailService({ app, store, manager, notify, showAccount, logCall, pickFiles = null, pickSave = null, getWin, isSmoke = false }) {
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
  const tokens = new Map(); // token → { account, path, name, size, expires } (arquivos escolhidos para anexar)
  const bursts = new Map(); // id → rajada de e-mails novos (agrupamento das notificações)
  const chains = new Map(); // id → fila de configure/start/forget da conta
  const notified = []; // smoke: notificações mostradas (ou suprimidas, com o motivo) e o clique de cada uma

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
  function rpc(method, params = {}, timeoutMs = 0) {
    return new Promise((resolve) => {
      const w = ensureWorker();
      if (!w) return resolve(fail('unknown', 'O motor de e-mail não está disponível.'));
      const id = nextCallId++;
      const ms = timeoutMs || TIMEOUTS[method] || 30000;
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
    else if (clean.state === 'online') manager.setLoginState(id, true);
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
        if (data && typeof data.archive === 'string' && text(data.archive, 1000, 1)) patch.archive = data.archive;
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

  /** Clique numa notificação: traz a conta para a tela e abre a mensagem (ou a Entrada, se agrupada). */
  const openFromNotification = (id, data) => () => {
    if (!isMailAccount(id)) return;
    manager.select(id);
    showAccount();
    sendToView(id, 'open', data);
  };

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
    if (mail) bumpGeneration(id); // servidor/usuário/certificado mudou: um teste de senha em andamento ficou velho
    if (account || identity) {
      // A tela mostra o nome/cor da conta e usa o nome do remetente e a assinatura (modal de identidade, editor)
      const a = manager.find(id);
      const m = a.mail || {};
      sendToView(id, 'account', { name: a.name, color: a.color, displayName: m.displayName || '', signature: m.signature || '' });
    }
    if (secret) {
      try {
        await secrets.save(id, secret);
      } catch (e) {
        log(`conta="${nameOf(id)}" senha não gravada: ${e.message}`);
      }
    }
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
    states.delete(id);
    pendingOpen.delete(id);
    bursts.delete(id);
    for (const [token, item] of tokens) if (item.account === id) tokens.delete(token);
    enqueue(id, async () => {
      if (worker) await rpc('forget', { account: id });
      await secrets.remove(id).catch(() => {});
      log('conta removida: senha apagada');
      scheduleIdleStop();
    });
  }

  /** Voltou do sono, desbloqueou ou a rede voltou: reconecta já (a conexão velha morreria só no socketTimeout). */
  function reconnectAll(reason) {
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
    clearTimeout(restartTimer);
    clearTimeout(idleTimer);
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
    for (const [token, item] of tokens) if (item.expires < now) tokens.delete(token);
  }

  /** Pedido da tela → parâmetros limpos para o motor (a conta é posta aqui), ou { error }. */
  function screenParams(id, method, raw) {
    const p = raw && typeof raw === 'object' ? raw : {};
    const invalid = (message) => ({ error: { code: 'invalid', message: message || ERROR_TEXT.invalid } });
    const folder = text(p.folder, 1000, 1);
    switch (method) {
      case 'folders':
        return { params: { account: id } };
      case 'list': {
        const cursor = p.cursor == null ? null : text(p.cursor, 1000, 1);
        if (!folder || (p.cursor != null && !cursor)) return invalid();
        const limit = p.limit == null ? 50 : Number.isInteger(p.limit) && p.limit >= 1 && p.limit <= 100 ? p.limit : null;
        return limit ? { params: { account: id, folder, cursor, limit } } : invalid();
      }
      case 'search': {
        const query = text(p.query, 200, 1);
        const limit = p.limit == null ? 100 : Number.isInteger(p.limit) && p.limit >= 1 && p.limit <= 100 ? p.limit : null;
        if (!folder || !query || !limit) return invalid();
        return { params: { account: id, folder, query, limit, body: p.body === true } };
      }
      case 'open':
        if (!folder || !isUid(p.uid)) return invalid();
        return { params: { account: id, folder, uid: p.uid, markSeen: p.markSeen !== false } };
      case 'setFlags': {
        const uids = uidList(p.uids);
        const add = Array.isArray(p.add) ? p.add : [];
        const remove = Array.isArray(p.remove) ? p.remove : [];
        if (!folder || !uids || ![...add, ...remove].every((f) => FLAGS.includes(f)) || (!add.length && !remove.length)) return invalid();
        return { params: { account: id, folder, uids, add: [...new Set(add)], remove: [...new Set(remove)] } };
      }
      case 'move': {
        const uids = uidList(p.uids);
        const to = text(p.to, 1000, 1);
        return folder && uids && to ? { params: { account: id, folder, uids, to } } : invalid();
      }
      case 'deleteForever': {
        const uids = uidList(p.uids);
        return folder && uids ? { params: { account: id, folder, uids } } : invalid();
      }
      case 'send': {
        const m = p.message && typeof p.message === 'object' ? p.message : null;
        if (!m) return invalid();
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
        return {
          params: { account: id, message: { to, cc, bcc, subject: cleanLine(m.subject, 1000), text: body, inReplyTo, references, attachments, forward, replyTo, ...(messageId ? { messageId } : {}) } },
          used: list.map((item) => item.token),
        };
      }
      default:
        return invalid('Operação inválida.');
    }
  }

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

  function registerIpc(shellHandle) {
    ipcMain.handle('mail:info', (event) => {
      const id = fromMail(event);
      if (!id) return null;
      const account = manager.find(id);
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
      };
    });

    ipcMain.handle('mail:call', async (event, method, params) => {
      const id = fromMail(event);
      if (!id) return null;
      if (!SCREEN_METHODS.includes(method)) return fail('invalid', 'Operação inválida.');
      if (method === 'reconnect') return reconnectFromScreen(id);
      const checked = screenParams(id, method, params);
      if (checked.error) return { ok: false, error: checked.error };
      // Prazo é sempre do main (o screenParams nunca copia o da tela). Envio: o motor não começa o SMTP se o main
      // desistiria antes. O resto: 2 s antes de o main desistir — o motor recusa começar depois disso (ex.: preso atrás
      // da cópia em Enviados na mesma conexão), para nada acontecer no servidor depois que a tela já mostrou o erro
      checked.params.deadline = method === 'send' ? Date.now() + TIMEOUTS.send - 5000 : Date.now() + (TIMEOUTS[method] || 30000) - SCREEN_DEADLINE_MARGIN;
      const result = await rpc(method, checked.params);
      if (method === 'send') {
        if (result.ok) {
          // Enviado (ou repetido: já tinha saído) — os anexos escolhidos não servem mais; com erro, ficam para reenviar
          for (const token of checked.used || []) tokens.delete(token);
          const value = result.value && typeof result.value === 'object' ? result.value : {};
          const sentSaved = value.sentSaved;
          const account = manager.find(id);
          if (account && account.mail && (sentSaved === true || sentSaved === false) && account.mail.sentSaved !== sentSaved) manager.updateMail(id, { sentSaved });
          const rejected = Array.isArray(value.rejected) ? value.rejected.length : 0;
          if (value.duplicate) log(`conta="${nameOf(id)}" envio repetido ignorado`);
          else log(`conta="${nameOf(id)}" enviado (anexos=${checked.params.message.attachments.length}${checked.params.message.forward ? ', encaminhado' : ''}${rejected ? `, recusados=${rejected}` : ''})`);
        } else log(`conta="${nameOf(id)}" envio não concluído código=${result.error && result.error.code}`);
      }
      return result;
    });

    ipcMain.handle('mail:pick-files', async (event) => {
      const id = fromMail(event);
      if (!id) return null;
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
        const token = crypto.randomUUID();
        const name = safeFilename(path.basename(file));
        tokens.set(token, { account: id, path: file, name, size: st.size, expires: Date.now() + 60 * 60 * 1000 });
        out.push({ token, name, size: st.size });
      }
      return out;
    });

    ipcMain.handle('mail:save-attachment', async (event, p) => {
      const id = fromMail(event);
      if (!id) return null;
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

    ipcMain.handle('mail:open-attachment', async (event, p) => {
      const id = fromMail(event);
      if (!id) return null;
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

    ipcMain.on('mail:open-link', (event, url) => {
      if (!fromMail(event)) return;
      const target = String(url || '');
      if (target.length <= 4000 && /^https?:\/\//i.test(target)) shell.openExternal(target);
    });

    ipcMain.on('mail:remote-images', (event, allow) => {
      const id = fromMail(event);
      if (id) manager.setMailRemoteImages(id, allow === true);
    });

    ipcMain.handle('mail:set-password', async (event, p) => {
      const id = fromMail(event);
      if (!id) return null;
      return setPassword(id, p);
    });

    ipcMain.handle('mail:update-identity', async (event, p) => {
      const id = fromMail(event);
      if (!id) return null;
      const o = p && typeof p === 'object' ? p : {};
      const patch = {};
      if (o.displayName !== undefined) patch.displayName = cleanLine(o.displayName, 100);
      if (o.signature !== undefined) patch.signature = cleanSignature(o.signature);
      if (!Object.keys(patch).length) return true;
      manager.updateMail(id, patch);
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
    blockedCount: (id) => manager.mailBlocked(id),
    secrets,
  };
}

module.exports = { createMailService, sanitizeMailConfig, connectionChanged, safeFilename, canOpen, sanitizeHost, hasSeparateSmtp };
