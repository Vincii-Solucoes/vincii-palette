'use strict';
// Certificados: opções de TLS (padrão do Node ou fixação por impressão digital) e a sonda que lê o certificado do
// servidor para o cartão "Confiar neste certificado". A sonda abre um socket próprio, conversa o mínimo de IMAP/SMTP
// quando é STARTTLS (STARTTLS / EHLO + STARTTLS) e NUNCA envia usuário nem senha.
const net = require('node:net');
const tls = require('node:tls');
const { X509Certificate } = require('node:crypto');

const PROBE_TIMEOUT = 10000;
const MAX_LINE_BUFFER = 64 * 1024;
const EHLO_NAME = '[127.0.0.1]';

const normFingerprint = (fp) => String(fp || '').toUpperCase().replace(/[^0-9A-F]/g, '');
const FINGERPRINT_RE = /^(?:[0-9A-F]{2}:){31}[0-9A-F]{2}$/;

/** Confere um pin { fingerprint256, pem } e devolve a forma normalizada (ou null se inválido). */
function normalizePin(pin) {
  if (!pin || typeof pin !== 'object') return null;
  const pem = typeof pin.pem === 'string' ? pin.pem.trim() : '';
  if (!pem.startsWith('-----BEGIN CERTIFICATE-----') || pem.length > 16384) return null;
  let x509;
  try {
    x509 = new X509Certificate(pem);
  } catch {
    return null;
  }
  const fp = String(pin.fingerprint256 || '').toUpperCase();
  if (!FINGERPRINT_RE.test(fp) || normFingerprint(x509.fingerprint256) !== normFingerprint(fp)) return null;
  return { fingerprint256: x509.fingerprint256, pem: x509.toString() };
}

// CAs que o Node usa sem `ca` (embutidas + NODE_EXTRA_CA_CERTS + as do sistema, se ligadas): lidas uma vez
let defaultCAs = null;
function defaultCertificates() {
  if (!defaultCAs) defaultCAs = typeof tls.getCACertificates === 'function' ? tls.getCACertificates('default') : [...tls.rootCertificates];
  return defaultCAs;
}

/**
 * Opções de TLS para o imapflow e o nodemailer. Sem pin: validação padrão do Node (CAs embutidas + as do sistema).
 * Com pin, a fixação SOMA confiança, não substitui: valem as CAs padrão mais o certificado confiado (allowPartialTrustChain
 * deixa o próprio certificado do servidor ser a raiz mesmo emitido por uma CA desconhecida), e a identidade passa pela
 * impressão SHA-256 OU pela conferência normal do nome. Assim o servidor que troca o autoassinado por um certificado
 * válido (Let's Encrypt) continua conectando; outro autoassinado continua recusado pela cadeia (erro de certificado
 * comum, que o mapError transforma em tls-pin porque a conta tem pin — ctx.pinned).
 * Validade (vencido / ainda não válido) continua sendo conferida pela cadeia — vencido é recusado mesmo fixado.
 */
function tlsOptions(pin) {
  if (!pin) return { rejectUnauthorized: true };
  const expected = normFingerprint(pin.fingerprint256);
  return {
    rejectUnauthorized: true,
    ca: [...defaultCertificates(), pin.pem],
    allowPartialTrustChain: true,
    checkServerIdentity: (hostname, cert) => {
      if (cert && normFingerprint(cert.fingerprint256) === expected) return undefined;
      return tls.checkServerIdentity(hostname, cert);
    },
  };
}

function derToPem(raw) {
  const b64 = Buffer.from(raw).toString('base64');
  const lines = b64.match(/.{1,64}/g) || [];
  return `-----BEGIN CERTIFICATE-----\n${lines.join('\n')}\n-----END CERTIFICATE-----\n`;
}

/** "C=BR\nO=Org\nCN=host" → "CN=host, O=Org, C=BR" (CN primeiro, que é o que importa ao usuário). */
function formatName(dn) {
  const parts = String(dn || '')
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
  parts.sort((a, b) => (a.startsWith('CN=') ? -1 : b.startsWith('CN=') ? 1 : 0));
  return parts.join(', ').slice(0, 500);
}

function parseAltNames(san) {
  if (!san) return [];
  return String(san)
    .split(/,\s*/)
    .map((entry) => entry.replace(/^(?:DNS|IP Address|IP|email|URI):/i, '').trim())
    .filter(Boolean)
    .slice(0, 50);
}

function isoDate(text) {
  const d = new Date(text);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** Motivo curto (para a tela) a partir do authorizationError do Node. */
function reasonOf(authorizationError, x509) {
  const code = String(authorizationError || '');
  const now = Date.now();
  if (x509) {
    const to = new Date(x509.validTo).getTime();
    const from = new Date(x509.validFrom).getTime();
    if (Number.isFinite(to) && to < now) return 'expired';
    if (Number.isFinite(from) && from > now) return 'not-yet-valid';
  }
  if (code === 'CERT_HAS_EXPIRED') return 'expired';
  if (code === 'CERT_NOT_YET_VALID') return 'not-yet-valid';
  if (code === 'DEPTH_ZERO_SELF_SIGNED_CERT' || code === 'SELF_SIGNED_CERT_IN_CHAIN') return 'self-signed';
  if (/^UNABLE_TO_|^CERT_UNTRUSTED$|^INVALID_CA$/.test(code)) return 'unknown-ca';
  if (code === 'ERR_TLS_CERT_ALTNAME_INVALID' || code === 'HOSTNAME_MISMATCH') return 'hostname';
  if (!code) return 'trusted';
  return 'other';
}

/** Detalhes do certificado no formato do contrato (§2: cert). */
function describeCertificate(peer, { host, port, authorizationError }) {
  if (!peer || !peer.raw) return null;
  let x509 = null;
  try {
    x509 = new X509Certificate(peer.raw);
  } catch {
    return null;
  }
  let selfSigned = false;
  try {
    selfSigned = x509.checkIssued(x509) && x509.verify(x509.publicKey);
  } catch {
    selfSigned = false;
  }
  return {
    host,
    port,
    fingerprint256: x509.fingerprint256,
    pem: derToPem(peer.raw),
    subject: formatName(x509.subject),
    issuer: formatName(x509.issuer),
    validFrom: isoDate(x509.validFrom),
    validTo: isoDate(x509.validTo),
    altNames: parseAltNames(x509.subjectAltName),
    selfSigned,
    reason: reasonOf(authorizationError, x509),
  };
}

const probeError = (message, code) => Object.assign(new Error(message), { code });

/**
 * Lê o certificado de host:port. security 'tls' = TLS direto; 'starttls' = conversa IMAP/SMTP em texto até o
 * STARTTLS e sobe o TLS no mesmo socket. Resolve com o cert do contrato (+ authorized) ou rejeita.
 */
function probeCertificate({ host, port, security, protocol, timeout = PROBE_TIMEOUT }) {
  return new Promise((resolve, reject) => {
    const servername = net.isIP(host) ? undefined : host;
    let finished = false;
    let plain = null;
    let secure = null;
    const timer = setTimeout(() => done(probeError('Tempo esgotado ao ler o certificado.', 'ETIMEDOUT')), timeout);
    const cleanup = () => {
      clearTimeout(timer);
      for (const s of [secure, plain]) {
        if (s) {
          s.removeAllListeners('data');
          s.on('error', () => {});
          s.destroy();
        }
      }
    };
    function done(err, value) {
      if (finished) return;
      finished = true;
      cleanup();
      if (err) reject(err);
      else resolve(value);
    }
    const upgrade = (socket) => {
      const opts = { host, port, rejectUnauthorized: false };
      if (servername) opts.servername = servername;
      if (socket) opts.socket = socket;
      secure = tls.connect(opts, () => {
        const peer = secure.getPeerCertificate(true);
        const cert = describeCertificate(peer, { host, port, authorizationError: secure.authorized ? null : secure.authorizationError });
        if (!cert) return done(probeError('O servidor não apresentou certificado.', 'ENOCERT'));
        done(null, Object.assign(cert, { authorized: !!secure.authorized }));
      });
      secure.on('error', (err) => done(err));
    };
    if (security === 'tls') return upgrade(null);

    // STARTTLS: diálogo mínimo em texto. Nada de credenciais.
    plain = net.connect({ host, port });
    plain.on('error', (err) => done(err));
    plain.on('close', () => done(probeError('O servidor fechou a conexão antes do TLS.', 'ECONNRESET')));
    let buffer = '';
    let step = 'greeting';
    const send = (line) => plain.write(`${line}\r\n`);
    const onLine = (line) => {
      if (protocol === 'smtp') {
        const m = /^(\d{3})([ -])/.exec(line);
        if (!m) return;
        if (m[2] === '-') return; // continuação de resposta multilinha
        const code = Number(m[1]);
        if (step === 'greeting') {
          if (code !== 220) return done(probeError('Saudação SMTP inesperada.', 'EPROTOCOL'));
          step = 'ehlo';
          send(`EHLO ${EHLO_NAME}`);
        } else if (step === 'ehlo') {
          if (code !== 250) return done(probeError('O servidor recusou o EHLO.', 'EPROTOCOL'));
          step = 'starttls';
          send('STARTTLS');
        } else if (step === 'starttls') {
          if (code !== 220) return done(probeError('O servidor não oferece STARTTLS.', 'ETLS'));
          step = 'tls';
          plain.removeAllListeners('data');
          plain.removeAllListeners('close');
          upgrade(plain);
        }
        return;
      }
      // IMAP
      if (step === 'greeting') {
        if (/^\* OK\b/i.test(line)) {
          step = 'starttls';
          send('p1 STARTTLS');
        } else if (/^\* (?:PREAUTH|BYE)\b/i.test(line)) {
          done(probeError('O servidor não permite STARTTLS.', 'ETLS'));
        }
      } else if (step === 'starttls') {
        if (/^p1 OK\b/i.test(line)) {
          step = 'tls';
          plain.removeAllListeners('data');
          plain.removeAllListeners('close');
          upgrade(plain);
        } else if (/^p1 (?:NO|BAD)\b/i.test(line)) {
          done(probeError('O servidor não oferece STARTTLS.', 'ETLS'));
        }
      }
    };
    plain.on('data', (chunk) => {
      buffer += chunk.toString('latin1');
      if (buffer.length > MAX_LINE_BUFFER) return done(probeError('Resposta grande demais do servidor.', 'EPROTOCOL'));
      let idx;
      while (step !== 'tls' && (idx = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, idx).replace(/\r$/, '');
        buffer = buffer.slice(idx + 1);
        onLine(line);
        if (finished) return;
      }
    });
  });
}

module.exports = { tlsOptions, normalizePin, probeCertificate, describeCertificate, normFingerprint, derToPem, EHLO_NAME };
