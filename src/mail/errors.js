'use strict';
// Erros do motor de e-mail: um código estável para a tela/barra decidir o que mostrar (contrato §2) e uma frase
// curta em pt-BR. Nunca levam senha nem conteúdo de e-mail; o host/porta é do próprio usuário e pode aparecer.

// unsupported (1.6.0): o servidor recusou um critério ou operação que ele não tem (busca por etiqueta, por anexo…); a
// conexão continua boa. stale (1.7): o "Desfazer" de um mover ou o apagar de vez chegou tarde — a pasta mudou de
// UIDVALIDITY ou a conta mudou de caixa (servidor, porta ou usuário) desde a lista: a mesma UID pode ser outra mensagem
const CODES = ['auth', 'tls-untrusted', 'tls-expired', 'tls-pin', 'connect', 'protocol', 'not-found', 'too-large', 'invalid', 'offline', 'canceled', 'unsupported', 'stale', 'unknown'];

const DEFAULT_MESSAGES = {
  auth: 'O servidor recusou o usuário ou a senha.',
  'tls-untrusted': 'O certificado do servidor não é confiável.',
  'tls-expired': 'O certificado do servidor está vencido.',
  'tls-pin': 'O certificado do servidor mudou desde que você confiou nele.',
  connect: 'Não foi possível conectar ao servidor.',
  protocol: 'O servidor respondeu de um jeito inesperado.',
  'not-found': 'A pasta ou a mensagem não existe mais.',
  'too-large': 'A mensagem passa do limite de tamanho.',
  invalid: 'Dados inválidos.',
  offline: 'A conta de e-mail está sem conexão no momento.',
  canceled: 'A operação foi cancelada.',
  unsupported: 'O servidor não aceita isso.',
  stale: 'Não dá mais para desfazer: a pasta mudou no servidor.',
  unknown: 'Erro inesperado no e-mail.',
};

class MailError extends Error {
  constructor(code, message, detail) {
    super(message || DEFAULT_MESSAGES[code] || DEFAULT_MESSAGES.unknown);
    this.name = 'MailError';
    this.code = CODES.includes(code) ? code : 'unknown';
    if (detail !== undefined) this.detail = detail;
  }
  /** Forma que atravessa o IPC: { code, message, detail? }. */
  toJSON() {
    const out = { code: this.code, message: this.message };
    if (this.detail !== undefined && this.detail !== null) out.detail = this.detail;
    return out;
  }
}

const mailError = (code, message, detail) => new MailError(code, message, detail);

// Erros de certificado do Node/BoringSSL (códigos do `tls`). A fixação não tem código próprio: com pin, qualquer um
// destes vira 'tls-pin' (ctx.pinned em mapError).
const CERT_CODES = new Set([
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'UNABLE_TO_DECRYPT_CERT_SIGNATURE',
  'CERT_SIGNATURE_FAILURE',
  'CERT_UNTRUSTED',
  'CERT_REJECTED',
  'CERT_REVOKED',
  'CERT_CHAIN_TOO_LONG',
  'INVALID_CA',
  'INVALID_PURPOSE',
  'PATH_LENGTH_EXCEEDED',
  'HOSTNAME_MISMATCH',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'CERT_HAS_EXPIRED',
  'CERT_NOT_YET_VALID',
  'ERROR_IN_CERT_NOT_BEFORE_FIELD',
  'ERROR_IN_CERT_NOT_AFTER_FIELD',
]);
const EXPIRED_CODES = new Set(['CERT_HAS_EXPIRED', 'CERT_NOT_YET_VALID', 'ERROR_IN_CERT_NOT_BEFORE_FIELD', 'ERROR_IN_CERT_NOT_AFTER_FIELD']);

// Rede: DNS, recusa, rota, tempo esgotado, conexão que caiu (imapflow e nodemailer).
const NETWORK_CODES = new Set([
  'ENOTFOUND',
  'EAI_AGAIN',
  'EAI_FAIL',
  'EAI_NONAME',
  'EAI_NODATA',
  'ENODATA',
  'ESERVFAIL',
  'ECONNREFUSED',
  'ECONNRESET',
  'ECONNABORTED',
  'EPIPE',
  'ETIMEDOUT',
  'ETIMEOUT',
  'EHOSTUNREACH',
  'EHOSTDOWN',
  'ENETUNREACH',
  'ENETDOWN',
  'ENETRESET',
  'EADDRNOTAVAIL',
  'CONNECT_TIMEOUT',
  'GREETING_TIMEOUT',
  'UPGRADE_TIMEOUT',
  'NoConnection',
  'EConnectionClosed',
  'ClosedAfterConnectText',
  'ClosedAfterConnectTLS',
  'StateLogout',
  'ECONNECTION',
  'EDNS',
  'ESOCKET',
]);
const DNS_CODES = new Set(['ENOTFOUND', 'EAI_FAIL', 'EAI_NONAME', 'EAI_NODATA', 'ENODATA', 'ESERVFAIL']);
const TIMEOUT_CODES = new Set(['ETIMEDOUT', 'ETIMEOUT', 'CONNECT_TIMEOUT', 'UPGRADE_TIMEOUT']);

// Respostas do IMAP que recusam o login por um motivo passageiro (RFC 5530): não são "senha errada" e não podem
// parar a conta — o Dovecot responde [UNAVAILABLE] quando passa do limite de conexões por usuário/IP, por exemplo.
const TRANSIENT_IMAP_CODES = new Set(['UNAVAILABLE', 'SERVERBUG', 'LIMIT', 'INUSE', 'OVERQUOTA', 'THROTTLED']);
const PROTOCOL_IMAP_CODES = new Set(['PRIVACYREQUIRED', 'CONTACTADMIN', 'CANNOT', 'NOPERM']);
// O servidor disse com o código que o problema é a credencial: senha errada continua 'auth' mesmo com um texto
// educado ("tente de novo mais tarde")
const CREDENTIAL_IMAP_CODES = new Set(['AUTHENTICATIONFAILED', 'AUTHORIZATIONFAILED', 'EXPIRED']);
// Login recusado por limite de conexões ou indisponibilidade passageira (Gmail "Too many simultaneous connections",
// Dovecot "[UNAVAILABLE] Temporary authentication failure"…): vira 'connect' (tenta de novo com recuo), nunca 'auth'
// — 'auth' para a conta até o usuário digitar a senha de novo.
const TRANSIENT_LOGIN_RE = /too many|simultaneous|connection limit|try again later|temporar|\[UNAVAILABLE\]|\[INUSE\]|\[LIMIT\]/i;
const TRANSIENT_LOGIN_MESSAGE = 'O servidor recusou a conexão por enquanto (limite de conexões ou manutenção) — tente de novo em alguns minutos.';
// Recusa por limite de conexões abertas ao mesmo tempo (no LOGIN ou num BYE logo depois): Gmail "Too many simultaneous
// connections", Dovecot "Maximum number of connections from user+IP exceeded", Cyrus "Too many open connections",
// "connection limit", códigos [LIMIT]/[INUSE]. Mais estreito que TRANSIENT_LOGIN_RE de propósito: [UNAVAILABLE] sozinho
// não é limite (o Dovecot usa para "Temporary authentication failure" e "Temporary System Error"), nem "too many" sem
// "connections" ("[AUTHENTICATIONFAILED] Too many login failures") — só vale com um destes textos. Um falso positivo
// corta a cópia em Enviados no meio e manda as cópias pela fila da tela por 30 min.
const CONNECTION_LIMIT_CODES = new Set(['LIMIT', 'INUSE']);
const LIMIT_KINDS = '(?:(?:simultaneous|concurrent|open|active|parallel|imap)\\s+)*';
const CONNECTION_LIMIT_RE = new RegExp(
  [
    `too\\s+many\\s+${LIMIT_KINDS}connections`,
    `max(?:imum)?\\.?\\s+(?:number\\s+of\\s+)?${LIMIT_KINDS}connections`,
    'connections?\\s+limit',
    '(?:simultaneous|concurrent)\\s+connections',
    '\\[(?:LIMIT|INUSE)\\]',
  ].join('|'),
  'i',
);

/** Textos que o servidor mandou junto da recusa (imapflow: responseText/response; nodemailer: response/message). */
function serverText(err) {
  if (!err || typeof err !== 'object') return '';
  return [err.responseText, err.response, err.message]
    .filter((s) => typeof s === 'string')
    .map((s) => s.slice(0, 500))
    .join(' ');
}

/**
 * O servidor recusou mais uma conexão por limite de conexões (não é senha nem rede): quem abre uma conexão extra (a
 * cópia em Enviados) usa a que já existe. Olha o código do LOGIN, o texto da recusa e o motivo do BYE (imapflow: reason).
 * Código de credencial ([AUTHENTICATIONFAILED]…) nunca é limite: mapError faz dele 'auth' e a conta para.
 */
function isConnectionLimit(err) {
  if (!err || typeof err !== 'object') return false;
  const rc = String(err.serverResponseCode || '').toUpperCase();
  if (CREDENTIAL_IMAP_CODES.has(rc)) return false;
  if (CONNECTION_LIMIT_CODES.has(rc)) return true;
  const reason = typeof err.reason === 'string' ? err.reason.slice(0, 500) : '';
  return CONNECTION_LIMIT_RE.test(`${serverText(err)} ${reason}`);
}

/** Todos os códigos do erro e das causas embrulhadas (nodemailer guarda o original em originalCode). */
function errorCodes(err) {
  const out = [];
  const seen = new Set();
  let cur = err;
  for (let i = 0; cur && typeof cur === 'object' && i < 5 && !seen.has(cur); i++) {
    seen.add(cur);
    for (const key of ['code', 'originalCode']) {
      if (typeof cur[key] === 'string' && cur[key]) out.push(cur[key]);
    }
    cur = cur.cause || cur._err || null;
  }
  return out;
}

function errorText(err) {
  return String((err && err.message) || '').slice(0, 300);
}

/** Código de certificado do erro (ou null). */
function certCode(err) {
  const codes = errorCodes(err);
  const hit = codes.find((c) => CERT_CODES.has(c));
  if (hit) return hit;
  const text = errorText(err);
  if (/self[- ]signed certificate/i.test(text)) return 'DEPTH_ZERO_SELF_SIGNED_CERT';
  if (/certificate has expired/i.test(text)) return 'CERT_HAS_EXPIRED';
  if (/unable to (?:verify|get) .*certificate|issuer certificate/i.test(text)) return 'UNABLE_TO_VERIFY_LEAF_SIGNATURE';
  if (/Hostname\/IP does not match certificate/i.test(text)) return 'ERR_TLS_CERT_ALTNAME_INVALID';
  return null;
}

const isExpiredCertCode = (code) => EXPIRED_CODES.has(code);

/** Erro do TLS que não é de certificado (versão, handshake, porta errada). */
function isTlsHandshakeError(err) {
  const codes = errorCodes(err);
  if (codes.some((c) => /^ERR_SSL_|^ERR_TLS_|^EPROTO$|^ETLS$|^STARTTLS_INJECTION$/.test(c))) return true;
  if (err && err.tlsFailed) return true;
  return /SSL routines|wrong version number|tls handshake|packet length too long|unknown protocol|handshake failure/i.test(errorText(err));
}

// Códigos do nodemailer que só embrulham o erro do sistema (o original fica em originalCode).
const WRAPPER_CODES = new Set(['ESOCKET', 'ECONNECTION', 'EDNS']);

/** Código de rede "de verdade" (ECONNREFUSED…), sem os embrulhos do nodemailer. */
function innerNetworkCode(err) {
  return errorCodes(err).find((c) => NETWORK_CODES.has(c) && !WRAPPER_CODES.has(c)) || null;
}

function networkCode(err) {
  const codes = errorCodes(err);
  return innerNetworkCode(err) || codes.find((c) => WRAPPER_CODES.has(c)) || null;
}

// host:porta do próprio usuário (pode aparecer na mensagem); sem host, a frase fica genérica e no gênero certo
const hostPort = (ctx) => (ctx && ctx.host ? `${ctx.host}:${ctx.port}` : '');
const theServer = (ctx) => (hostPort(ctx) ? `O servidor ${hostPort(ctx)}` : 'O servidor');
const ofServer = (ctx) => (hostPort(ctx) ? `de ${hostPort(ctx)}` : 'do servidor');
const toServer = (prep, ctx) => (hostPort(ctx) ? `${prep} ${hostPort(ctx)}` : `${prep === 'a' ? 'ao' : `${prep} o`} servidor`);

/** Mensagem de rede para o usuário a partir do código do Node. */
function networkMessage(code, ctx) {
  if (DNS_CODES.has(code) || code === 'EDNS') return `Servidor não encontrado: ${ctx && ctx.host ? ctx.host : 'confira o endereço'}.`;
  if (code === 'EAI_AGAIN') return 'Sem conexão com a internet (o nome do servidor não pôde ser consultado).';
  if (code === 'ECONNREFUSED') return `${theServer(ctx)} recusou a conexão — confira a porta.`;
  if (code === 'GREETING_TIMEOUT') return `${theServer(ctx)} não respondeu como esperado — confira a porta e o tipo de segurança.`;
  if (TIMEOUT_CODES.has(code)) return `${theServer(ctx)} não respondeu a tempo.`;
  if (['EHOSTUNREACH', 'ENETUNREACH', 'ENETDOWN', 'EHOSTDOWN', 'EADDRNOTAVAIL'].includes(code)) return `Sem rota ${toServer('até', ctx)} — confira a conexão com a internet.`;
  return `Não foi possível conectar ${toServer('a', ctx)}.`;
}

/**
 * Converte um erro do imapflow/nodemailer/Node num MailError (sem o certificado — quem quiser os detalhes do
 * certificado chama a sonda; ver engine.classify). ctx = { protocol: 'imap'|'smtp', host, port, pinned }.
 */
function mapError(err, ctx = {}) {
  if (err instanceof MailError) return err;
  const codes = errorCodes(err);
  const smtp = ctx.protocol === 'smtp';
  const label = smtp ? 'O servidor de envio (SMTP)' : 'O servidor';

  // Certificado
  const cert = certCode(err);
  if (cert) {
    if (isExpiredCertCode(cert)) {
      const notYet = cert === 'CERT_NOT_YET_VALID' || cert === 'ERROR_IN_CERT_NOT_BEFORE_FIELD';
      return mailError('tls-expired', notYet ? 'O certificado do servidor ainda não é válido — confira a data e a hora do computador.' : `O certificado ${ofServer(ctx)} está vencido.`);
    }
    if (ctx.pinned) return mailError('tls-pin', `O certificado ${ofServer(ctx)} mudou desde que você confiou nele.`);
    return mailError('tls-untrusted', `O certificado ${ofServer(ctx)} não é confiável.`);
  }

  // Autenticação
  if (smtp) {
    if (codes.includes('EAUTH')) {
      const rc = Number(err.responseCode) || 0;
      if ((rc >= 400 && rc < 500) || TRANSIENT_LOGIN_RE.test(serverText(err))) return mailError('connect', `${label} recusou o login por enquanto (limite de conexões ou manutenção) — tente de novo em alguns minutos.`);
      return mailError('auth', `${label} recusou o usuário ou a senha.`);
    }
  } else if (err && (err.authenticationFailed || err.name === 'AuthenticationFailure' || (err.constructor && err.constructor.name === 'AuthenticationFailure'))) {
    const rc = String(err.serverResponseCode || '').toUpperCase();
    if (TRANSIENT_IMAP_CODES.has(rc)) return mailError('connect', TRANSIENT_LOGIN_MESSAGE);
    if (PROTOCOL_IMAP_CODES.has(rc)) return mailError('protocol', 'O servidor não permite o login deste jeito — confira o tipo de segurança.');
    if (/Login is disabled/i.test(errorText(err))) return mailError('protocol', 'O servidor não aceita login nesta porta sem criptografia — confira o tipo de segurança.');
    if (!CREDENTIAL_IMAP_CODES.has(rc) && TRANSIENT_LOGIN_RE.test(serverText(err))) return mailError('connect', TRANSIENT_LOGIN_MESSAGE);
    return mailError('auth', 'O servidor recusou o usuário ou a senha.');
  }

  // STARTTLS ausente / TLS que não negocia (porta de TLS direto com STARTTLS escolhido, ou o contrário)
  if (codes.includes('STARTTLS_INJECTION')) return mailError('protocol', 'A conexão foi adulterada antes do TLS (possível interceptação). Tente outra rede.');
  if (/STARTTLS/i.test(errorText(err)) && (err.tlsFailed || codes.includes('ETLS')) && !innerNetworkCode(err)) {
    return mailError('protocol', `${theServer(ctx)} não oferece STARTTLS — confira a porta e o tipo de segurança.`);
  }
  if (isTlsHandshakeError(err) && !innerNetworkCode(err)) {
    return mailError('protocol', `Falha ao negociar a conexão segura ${toServer('com', ctx)} — confira a porta e o tipo de segurança.`);
  }

  // Rede
  const net = networkCode(err);
  if (net) return mailError('connect', networkMessage(net, ctx));

  // Pasta/mensagem que sumiu
  if (err && (err.mailboxMissing || codes.includes('NotFound'))) return mailError('not-found', 'A pasta não existe mais no servidor.');
  if (err && String(err.serverResponseCode || '').toUpperCase() === 'NONEXISTENT') return mailError('not-found', 'A pasta não existe mais no servidor.');
  if (String(err && err.serverResponseCode || '').toUpperCase() === 'TRYCREATE') return mailError('not-found', 'A pasta de destino não existe no servidor.');

  // Tamanho. O "Message failed" (EMESSAGE) do nodemailer é qualquer recusa do servidor depois do DATA: só é tamanho
  // sem resposta do servidor (o limite do próprio nodemailer), com 552 ou quando a resposta fala de tamanho — limite de
  // envios, recusa passageira e spam seguem para as recusas do SMTP abaixo (1.6.0: o agendador decide por elas)
  const smtpCode = smtp ? Number(err && err.responseCode) || 0 : 0;
  const sizeReply = smtpCode === 552 || SMTP_SIZE_RE.test(serverText(err));
  if ((codes.includes('EMESSAGE') && (!smtpCode || sizeReply)) || codes.includes('LiteralTooLarge') || codes.includes('ResponseTooLarge') || (smtp && smtpCode === 552)) {
    return mailError('too-large', smtp ? 'O servidor de envio recusou a mensagem pelo tamanho.' : 'A mensagem é grande demais.');
  }

  // Envio: destinatários recusados (recusa passageira 4xx ou limite de envios no MAIL FROM/RCPT não são endereço errado)
  if (smtp && (codes.includes('EENVELOPE') || codes.includes('EMAXRECIPIENTS')) && !(smtpCode >= 400 && smtpCode < 500) && !SEND_LIMIT_RE.test(serverText(err))) {
    return mailError('invalid', 'O servidor de envio recusou os destinatários. Confira os endereços.');
  }
  if (smtp && smtpCode >= 400 && smtpCode < 600 && SEND_LIMIT_RE.test(serverText(err))) return mailError('protocol', `${label} chegou ao limite de envios (código ${smtpCode}) — tente de novo mais tarde.`);
  if (smtp && Number(err.responseCode) >= 500) return mailError('protocol', `${label} recusou a mensagem (código ${Number(err.responseCode)}).`);
  if (smtp && Number(err.responseCode) >= 400) return mailError('protocol', `${label} não aceitou a mensagem agora (código ${Number(err.responseCode)}) — tente de novo em alguns minutos.`);

  // Respostas do servidor IMAP (NO/BAD) e falhas de leitura do protocolo
  if (codes.some((c) => /^ParserError|^InvalidResponse$|^UnexpectedTag$|^MissingTag$|^ResponseProcessingFailed$|^TooMany|^LineTooLarge$|^BodyStructureTooLarge$|^MAX_IMAP_NESTING_REACHED$|^ETHROTTLE$|^EPROTOCOL$|^MissingServerExtension$|^InvalidSearchResponse$/.test(c))) {
    if (codes.includes('ETHROTTLE')) return mailError('protocol', 'O servidor pediu para esperar um pouco (muitas operações seguidas).');
    return mailError('protocol');
  }
  if (err && (err.responseStatus === 'NO' || err.responseStatus === 'BAD')) return mailError('protocol', 'O servidor recusou a operação.');
  if (codes.includes('LockTimeout')) return mailError('offline', 'O servidor de e-mail está ocupado — tente de novo.');
  if (codes.includes('NoMailboxSelected')) return mailError('offline');

  return mailError('unknown');
}

// Recusas do servidor ao criar, renomear, apagar ou marcar uma pasta (1.6.0): o código de resposta (RFC 5530) decide;
// sem código, o texto em inglês que os servidores usam. Rede, certificado e prazo não passam por aqui (mapError).
const FOLDER_CODES = {
  ALREADYEXISTS: ['invalid', 'Já existe uma pasta com esse nome.'],
  CANNOT: ['protocol', 'O servidor não aceita esse nome de pasta.'],
  NOPERM: ['protocol', 'Sem permissão para mexer nesta pasta.'],
  NONEXISTENT: ['not-found', 'A pasta não existe mais no servidor.'],
  TRYCREATE: ['not-found', 'A pasta não existe mais no servidor.'],
  LIMIT: ['protocol', 'O servidor chegou ao limite de pastas.'],
  OVERQUOTA: ['protocol', 'A caixa de e-mail está cheia.'],
  INUSE: ['offline', 'A pasta está em uso no servidor — tente de novo em instantes.'],
};
const FOLDER_TEXTS = [
  [/already exists|exists already|duplicate/i, 'ALREADYEXISTS'],
  [/permission|not allowed|denied|forbidden|read-?only/i, 'NOPERM'],
  [/does ?n[o']t exist|not exist|no such|unknown mailbox|not found/i, 'NONEXISTENT'],
  [/has (?:sub-?folders|children|inferior)|not empty|delete them first/i, 'CHILDREN'],
  [/invalid|bad (?:mailbox )?name|illegal|not valid/i, 'CANNOT'],
];

/**
 * Recusa (NO/BAD) de um comando de pasta → MailError com a frase da tabela; null se não for recusa do servidor (rede,
 * prazo, MailError…: quem chama deixa seguir como veio). fallback: a frase quando nada casa.
 */
function mapFolderError(err, fallback = 'O servidor recusou a operação na pasta.') {
  if (!err || typeof err !== 'object' || err instanceof MailError) return null;
  if (err.responseStatus !== 'NO' && err.responseStatus !== 'BAD' && !err.serverResponseCode) return null;
  const rc = String(err.serverResponseCode || '').toUpperCase();
  let key = FOLDER_CODES[rc] ? rc : null;
  if (!key) {
    const text = serverText(err);
    const hit = FOLDER_TEXTS.find(([re]) => re.test(text));
    if (hit && hit[1] === 'CHILDREN') return mailError('protocol', 'O servidor não apaga pasta que ainda tem subpastas.');
    key = hit ? hit[1] : null;
  }
  if (!key) return mailError('protocol', fallback);
  const [code, message] = FOLDER_CODES[key];
  return mailError(code, message);
}

/** Resumo do erro para o log (sem texto do servidor, sem endereços): só códigos. */
function logCodes(err) {
  const codes = errorCodes(err);
  const extra = [];
  if (err && err.serverResponseCode) extra.push(String(err.serverResponseCode).replace(/[^\w-]/g, '').slice(0, 32));
  if (err && err.responseCode) extra.push(String(Number(err.responseCode) || ''));
  if (err && err.authenticationFailed) extra.push('auth');
  if (err && (err.responseStatus === 'NO' || err.responseStatus === 'BAD')) extra.push(err.responseStatus);
  const all = [...new Set([...codes, ...extra].filter(Boolean))].map((c) => String(c).replace(/[^\w.-]/g, '').slice(0, 40));
  return all.length ? all.join(',') : (err && err.name) || 'erro';
}

// Envio recusado pelo servidor por limite de envios (Gmail 5.4.5 "Daily user sending limit exceeded", Outlook
// SubmissionQuotaExceeded, provedores brasileiros "limite de envio"): o agendado espera 1 h antes de tentar de novo
const SMTP_SIZE_RE = /\b5\.3\.4\b|\bsize\b|too (large|big)|tamanho/i;
const SEND_LIMIT_RE = /\b5\.4\.5\b|sending (limit|quota)|limit (exceeded|reached)|quota ?exceeded|submissionquota|daily (user )?(sending|limit)|hourly (sending )?limit|rate.?limit(ed)?|too many (messages|mails|e-?mails)|limite (de envio|de mensagens|di[aá]rio|por hora)/i;

/**
 * Dica para quem tenta de novo um envio que o SMTP recusou (enviar mais tarde, 1.6.0): 'limit' (limite de envios do
 * servidor: esperar 1 h), 'later' (recusa passageira, 4xx), 'refused' (recusa definitiva, 5xx) ou null (não foi uma
 * resposta do servidor). Só olha o código e o texto da resposta (nunca vai para o log).
 */
function smtpRetryHint(err) {
  if (!err || typeof err !== 'object') return null;
  const rc = Number(err.responseCode) || 0;
  if (rc < 400 || rc > 599) return null;
  if (SEND_LIMIT_RE.test(serverText(err))) return 'limit';
  return rc < 500 ? 'later' : 'refused';
}

module.exports = {
  smtpRetryHint,
  MailError,
  mailError,
  mapError,
  mapFolderError,
  certCode,
  isExpiredCertCode,
  errorCodes,
  logCodes,
  networkCode,
  isConnectionLimit,
  DEFAULT_MESSAGES,
};
