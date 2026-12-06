'use strict';
// Configuração automática da conta de e-mail a partir do endereço (shell:mail-discover). Ordem (como o Thunderbird,
// com a tabela própria na frente):
//   1. Conta da Microsoft (domínio ou MX do Microsoft 365) → { ok: false, microsoft: true }: a Microsoft desligou a
//      senha em IMAP/SMTP; o formulário manda usar o serviço Outlook.
//   2. Tabela própria (presets.js) pelo domínio e pelo servidor de MX (hospedagens brasileiras, domínio próprio no
//      Google/Zoho/Titan…) — servidores conferidos, não pedem confirmação.
//   3. https://autoconfig.<domínio>/mail/config-v1.1.xml e https://<domínio>/.well-known/autoconfig/mail/config-v1.1.xml
//      (o cPanel cria por padrão), sem mandar o endereço.
//   4. ISPDB da Mozilla (https://autoconfig.thunderbird.net/v1.1/<domínio>) — só o domínio sai, e só se o passo 3 falhou.
//   5. SRV (_imaps/_imap e _submissions/_submission, RFC 6186/8314).
//   6. Domínio-base do MX na tabela e no ISPDB.
//   7. Palpites imap./mail./smtp.<domínio> em 993/465/587 (só conexão TCP; nada é enviado).
// DNS e HTTP podem ser forjados: servidor fora do domínio do e-mail e fora da tabela → confirmHost (a barra pede
// confirmação). Tudo com prazo por passo e no máximo 12 s no total. Sem dependência do Electron (testável em Node):
// o main injeta fetch (rede do Chromium, sessão sem cookies), resolveMx e resolveSrv.
const dns = require('node:dns');
const net = require('node:net');
const { domainToASCII } = require('node:url');
const presets = require('./presets');

const TOTAL_MS = 12000;
const HTTP_MS = 4500;
const DNS_MS = 3500;
const PROBE_MS = 2500;
// Os config-v1.1.xml de verdade (ISPDB, cPanel) têm 2 a 6 KB; o limite vale para o content-length e para o que é lido
const MAX_XML = 32 * 1024;
const MAX_SERVERS = 16; // blocos <incomingServer>/<outgoingServer> lidos de cada tipo (os reais têm de 1 a 6)
const MAX_OPEN_TAG = 512; // marca de abertura maior que isso não é de config-v1.1.xml (é lixo ou ataque)
const HOST_RE = /^[a-z0-9.-]{1,253}$/;

// ---------- endereço ----------

/** 'Ana@Exemplo.COM.br' → { email: 'Ana@exemplo.com.br', local: 'Ana', domain: 'exemplo.com.br' } (IDN em punycode). */
function parseEmail(raw) {
  const value = String(raw == null ? '' : raw).trim();
  if (!value || value.length > 254 || /[\s\u0000-\u001f\u007f]/.test(value)) return null;
  const at = value.lastIndexOf('@');
  if (at < 1 || at === value.length - 1) return null;
  const local = value.slice(0, at);
  if (local.length > 64 || /[@"<>()[\]\\,;:]/.test(local)) return null;
  const domain = domainToASCII(value.slice(at + 1).toLowerCase());
  if (!domain || domain.length > 253 || !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(domain) || /(^|\.)-|-(\.|$)/.test(domain)) return null;
  return { email: `${local}@${domain}`, local, domain };
}

// ---------- config-v1.1.xml (Thunderbird) sem DOM ----------
// Tudo por indexOf, em tempo linear: o XML vem de qualquer servidor (domínio digitado errado, subdomínio autoconfig
// sequestrado) e é lido no processo principal. As regex antigas (`<!--[\s\S]*?-->`, blocos `[\s\S]*?` até o
// fechamento) varriam o documento até o fim a partir de cada abertura sem fechamento: '<!--' repetido congelava a
// janela inteira (WhatsApp, ligações, bandeja) por ~9 s por documento. Cada trecho do texto agora é lido uma vez.

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decodeXml = (text) =>
  String(text).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, code) => {
    if (code[0] === '#') {
      const n = code[1] === 'x' || code[1] === 'X' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
    }
    return Object.hasOwn(ENTITIES, code.toLowerCase()) ? ENTITIES[code.toLowerCase()] : whole;
  });

const isXmlSpace = (c) => c === 32 || c === 9 || c === 10 || c === 13;
/** Só A-Z → a-z: mesmo comprimento (o toLowerCase muda o tamanho de alguns caracteres Unicode e desalinharia os índices). */
const asciiLower = (text) => text.replace(/[A-Z]+/g, (s) => s.toLowerCase());

/** Tira os comentários e troca CDATA pelo texto escapado; abertura sem fechamento descarta o resto do documento. */
function stripMarkup(xml) {
  let out = '';
  let i = 0;
  for (;;) {
    const at = xml.indexOf('<!', i);
    if (at < 0) return out + xml.slice(i);
    out += xml.slice(i, at);
    if (xml.startsWith('<!--', at)) {
      const end = xml.indexOf('-->', at + 4);
      if (end < 0) return out;
      i = end + 3;
    } else if (xml.startsWith('<![CDATA[', at)) {
      const end = xml.indexOf(']]>', at + 9);
      if (end < 0) return out;
      out += xml.slice(at + 9, end).replace(/[<&]/g, (c) => (c === '<' ? '&lt;' : '&amp;'));
      i = end + 3;
    } else {
      out += '<!'; // <!DOCTYPE …: fica como está
      i = at + 2;
    }
  }
}

/** Fim de `</tag` (com espaços opcionais) a partir de `at` em lower: índice depois do '>', ou -1. */
function closeEnd(lower, at, name) {
  if (!lower.startsWith(`</${name}`, at)) return -1;
  let j = at + name.length + 2;
  while (j < lower.length && isXmlSpace(lower.charCodeAt(j))) j++;
  return lower[j] === '>' ? j + 1 : -1;
}

/**
 * Elementos <tag …>conteúdo</tag> de `text` (lower = asciiLower(text)), em ordem, até `max`; o conteúdo vai até o 1º
 * fechamento (a mesma marca não se aninha neste formato). Sem fechamento, o resto do texto não tem elemento completo.
 * → [{ open, inner, innerLower }]
 */
function elements(text, lower, tag, max) {
  const name = tag.toLowerCase();
  const found = [];
  let i = 0;
  while (found.length < max) {
    const at = lower.indexOf(`<${name}`, i);
    if (at < 0) break;
    const c = lower.charCodeAt(at + name.length + 1);
    if (!(isXmlSpace(c) || c === 62 || c === 47)) {
      i = at + 1; // outra marca com o mesmo começo (<incomingServerX)
      continue;
    }
    const gt = text.indexOf('>', at);
    if (gt < 0) break;
    if (gt - at > MAX_OPEN_TAG || text[gt - 1] === '/') {
      i = gt + 1; // abertura enorme ou <tag/> vazia
      continue;
    }
    let close = -1;
    let end = -1;
    for (let from = gt + 1; end < 0; ) {
      close = lower.indexOf(`</${name}`, from);
      if (close < 0) break;
      end = closeEnd(lower, close, name);
      from = close + 1;
    }
    if (end < 0) break;
    found.push({ open: text.slice(at, gt + 1), inner: text.slice(gt + 1, close), innerLower: lower.slice(gt + 1, close) });
    i = end;
  }
  return found;
}

/**
 * Textos dos elementos-folha <tag>texto</tag> (sem marca dentro), em ordem, até `max` — como a antiga
 * `<tag(\s[^>]*)?>([^<]*)</tag\s*>`, mas <tag /> conta como vazia (não pega o texto solto depois dela).
 */
function leafTexts(text, lower, tag, max) {
  const name = tag.toLowerCase();
  const out = [];
  let i = 0;
  while (out.length < max) {
    const at = lower.indexOf(`<${name}`, i);
    if (at < 0) break;
    const c = lower.charCodeAt(at + name.length + 1);
    if (!(isXmlSpace(c) || c === 62)) {
      i = at + 1;
      continue;
    }
    const gt = text.indexOf('>', at);
    if (gt < 0) break;
    const lt = text.indexOf('<', gt + 1);
    if (lt < 0) break;
    i = lt; // o próximo começa no '<' seguinte (pode ser outra abertura da mesma marca)
    if (gt - at > MAX_OPEN_TAG || text[gt - 1] === '/') continue; // abertura enorme ou <tag /> vazia
    const end = closeEnd(lower, lt, name);
    if (end < 0) continue;
    out.push(decodeXml(text.slice(gt + 1, lt)).trim());
    i = end;
  }
  return out;
}

/** Texto do 1º elemento-folha <tag> do bloco ('' se não houver). */
const childText = (el, tag) => leafTexts(el.inner, el.innerLower, tag, 1)[0] || '';
const childTexts = (el, tag) => leafTexts(el.inner, el.innerLower, tag, MAX_SERVERS);
/** Atributo da marca de abertura (≤ MAX_OPEN_TAG caracteres, então a regex não pesa). */
const attr = (openTag, name) => {
  const m = new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, 'i').exec(openTag);
  return m ? decodeXml(m[2] ?? m[3] ?? '').trim() : '';
};

const SOCKET_TYPES = { SSL: 'tls', TLS: 'tls', STARTTLS: 'starttls' };
// Autenticação por senha (o Palette não faz OAuth): sem a lista, vale; só OAuth2/GSSAPI/NTLM etc., não serve
const PASSWORD_AUTH = new Set(['password-cleartext', 'plain', 'password-encrypted', 'secure']);

/** Troca os marcadores do Thunderbird; marcador desconhecido no usuário = '' (o teste tenta endereço e parte local). */
function fillPlaceholders(value, who, { isUser = false } = {}) {
  let out = String(value)
    .replace(/%EMAILADDRESS%/g, who.email)
    .replace(/%EMAILLOCALPART%/g, who.local)
    .replace(/%EMAILDOMAIN%/g, who.domain);
  if (/%[A-Z]+%/.test(out)) out = isUser ? '' : null;
  return out;
}

/** Um bloco <incomingServer>/<outgoingServer> (elemento de elements()) → servidor utilizável ou null. */
function readServer(el, who) {
  const security = SOCKET_TYPES[childText(el, 'socketType').toUpperCase()];
  if (!security) return null; // "plain": nunca senha sem TLS
  const auth = childTexts(el, 'authentication').map((a) => a.toLowerCase());
  if (auth.length && !auth.some((a) => PASSWORD_AUTH.has(a))) return null;
  const host = fillPlaceholders(childText(el, 'hostname'), who);
  if (!host || !HOST_RE.test(host.toLowerCase())) return null;
  const port = Number(childText(el, 'port'));
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  const user = fillPlaceholders(childText(el, 'username'), who, { isUser: true }) || '';
  return { host: host.toLowerCase().replace(/\.$/, ''), port, security, user: user.slice(0, 320), _type: attr(el.open, 'type').toLowerCase() };
}

/**
 * Lê um config-v1.1.xml: { name, imap, smtp } com o melhor servidor de cada (TLS direto antes de STARTTLS; texto puro
 * e só-OAuth descartados) ou null se faltar IMAP ou SMTP utilizável.
 */
function parseConfigXml(xml, who) {
  if (typeof xml !== 'string' || !xml || xml.length > MAX_XML) return null;
  const text = stripMarkup(xml);
  const [provider] = elements(text, asciiLower(text), 'emailProvider', 1);
  if (!provider) return null;
  const pick = (tag, type) => {
    const servers = [];
    for (const el of elements(provider.inner, provider.innerLower, tag, MAX_SERVERS)) {
      const server = readServer(el, who);
      if (server && server._type === type) servers.push(server);
    }
    const best = servers.find((s) => s.security === 'tls') || servers.find((s) => s.security === 'starttls') || null;
    if (best) delete best._type;
    return best;
  };
  const imap = pick('incomingServer', 'imap');
  const smtp = pick('outgoingServer', 'smtp');
  if (!imap || !smtp) return null;
  return { name: childText(provider, 'displayName').slice(0, 80) || null, imap, smtp };
}

// ---------- utilitários ----------

/** Promessa com prazo: estourou ou deu erro → null (cada passo falha calado e o próximo tenta). */
function within(promise, ms) {
  let timer;
  return Promise.race([
    Promise.resolve(promise).catch(() => null),
    new Promise((resolve) => {
      timer = setTimeout(() => resolve(null), Math.max(0, ms));
    }),
  ]).finally(() => clearTimeout(timer));
}

/**
 * Corpo da resposta como texto UTF-8, lendo no máximo MAX_XML bytes: passou disso (corpo sem content-length ou com um
 * falso), aborta e devolve null — nada de guardar na memória do processo principal o que o servidor mandar.
 */
async function readLimited(res, controller) {
  const body = res.body;
  if (!body || typeof body.getReader !== 'function') {
    const text = await res.text();
    return text.length > MAX_XML ? null : text;
  }
  const reader = body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    const chunk = ArrayBuffer.isView(value) ? Buffer.from(value.buffer, value.byteOffset, value.byteLength) : Buffer.from(String(value));
    size += chunk.length;
    if (size > MAX_XML) {
      controller.abort();
      reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(chunk);
  }
  return new TextDecoder('utf-8').decode(Buffer.concat(chunks, size)); // como res.text(): BOM fora, inválido vira U+FFFD
}

/**
 * Busca um XML por https. No Electron, a sessão da descoberta (service.js) cancela todo pedido que não seja https,
 * inclusive o redirecionamento https→http (o net.fetch do Electron não informa res.url, então a conferência abaixo
 * não vê nada lá); ela vale para o fetch do Node (testes), em que res.url é o endereço final.
 */
async function fetchXml(fetchFn, url, ms) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1, ms));
  try {
    const res = await fetchFn(url, { signal: controller.signal, redirect: 'follow', credentials: 'omit', cache: 'no-store', headers: { Accept: 'application/xml, text/xml;q=0.9, */*;q=0.1' } });
    if (!res || !res.ok) return null;
    if (res.url && !/^https:\/\//i.test(res.url)) return null;
    const length = Number(res.headers && typeof res.headers.get === 'function' ? res.headers.get('content-length') : 0);
    if (length > MAX_XML) return null;
    return await readLimited(res, controller);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Domínio-base de um servidor (mx1.mail.provedor.com.br → provedor.com.br), com os sufixos de 2 níveis comuns. */
const TWO_LEVEL = /\.(com|net|org|gov|edu|co|ind|art|adv|eng|blog|app|dev|tec|srv|nom|ltd|plc|or|ne|ac|gob)\.[a-z]{2}$/;
function baseDomain(host) {
  const labels = presets.normalizeHost(host).split('.').filter(Boolean);
  if (labels.length < 2) return null;
  const take = TWO_LEVEL.test(`.${labels.slice(-3).join('.')}`) && labels.length >= 3 ? 3 : 2;
  return labels.slice(-take).join('.');
}

const srvPick = (records) => {
  const usable = (records || []).filter((r) => r && r.name && r.name !== '.' && HOST_RE.test(String(r.name).toLowerCase()) && Number.isInteger(r.port) && r.port > 0 && r.port < 65536);
  usable.sort((a, b) => a.priority - b.priority || b.weight - a.weight);
  return usable[0] || null;
};

/** Há algo ouvindo nesta porta? Só abre e fecha a conexão TCP (nenhum byte enviado, nenhuma credencial). */
function tcpProbe(host, port, ms = PROBE_MS) {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    const done = (ok) => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(ms, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

const defaultDeps = () => ({
  fetch: typeof globalThis.fetch === 'function' ? (url, init) => globalThis.fetch(url, init) : null,
  resolveMx: (domain) => dns.promises.resolveMx(domain),
  resolveSrv: (name) => dns.promises.resolveSrv(name),
  probe: tcpProbe,
});

// ---------- descoberta ----------

/** Servidor fora do domínio do e-mail e fora da tabela própria: a barra pede confirmação antes de mandar a senha. */
function needsConfirm(domain, config) {
  return [config.imap.host, config.smtp.host].some((host) => !presets.matchesSuffix(presets.normalizeHost(host), domain) && !presets.isKnownHost(host));
}

const isMicrosoftConfig = (config) => presets.isMicrosoftHost(config.imap.host) || presets.isMicrosoftHost(config.smtp.host);

/**
 * discover(email, deps?) → { ok: true, source, provider, imap, smtp, confirmHost } | { ok: false, microsoft: true } |
 * { ok: false } (não achou: configuração manual) | { ok: false, invalid: true } (endereço inválido).
 */
async function discover(email, deps = {}) {
  const who = parseEmail(email);
  if (!who) return { ok: false, invalid: true };
  const d = { ...defaultDeps(), ...deps };
  const started = Date.now();
  const totalMs = Number(deps.totalMs) > 0 ? Number(deps.totalMs) : TOTAL_MS;
  const left = (ms) => Math.max(0, Math.min(ms, totalMs - (Date.now() - started)));
  const { domain } = who;

  if (presets.isMicrosoftDomain(domain)) return { ok: false, microsoft: true };
  const byDomain = presets.byDomain(domain);
  if (byDomain) return { ok: true, source: 'preset', provider: presets.providerInfo(byDomain), ...presets.toConfig(byDomain, who.email), confirmHost: false };

  const done = (source, config, provider = null) => {
    if (isMicrosoftConfig(config)) return { ok: false, microsoft: true };
    const result = { ok: true, source, provider, imap: { ...config.imap }, smtp: { ...config.smtp }, confirmHost: false };
    result.confirmHost = needsConfirm(domain, result);
    return result;
  };

  // DNS (MX e SRV) e o autoconfig do próprio domínio correm juntos; a decisão segue a ordem acima
  const mxPromise = within(
    d.resolveMx ? Promise.resolve(d.resolveMx(domain)).then((list) => (Array.isArray(list) ? list.filter((r) => r && r.exchange).sort((a, b) => a.priority - b.priority).map((r) => presets.normalizeHost(r.exchange)) : [])) : [],
    left(DNS_MS),
  );
  const srvPromise = within(
    d.resolveSrv
      ? Promise.all(['_imaps._tcp', '_imap._tcp', '_submissions._tcp', '_submission._tcp'].map((p) => within(Promise.resolve(d.resolveSrv(`${p}.${domain}`)), left(DNS_MS))))
      : [],
    left(DNS_MS + 200),
  );
  const autoconfigPromise = d.fetch
    ? within(
        Promise.all([`https://autoconfig.${domain}/mail/config-v1.1.xml`, `https://${domain}/.well-known/autoconfig/mail/config-v1.1.xml`].map((url) => fetchXml(d.fetch, url, left(HTTP_MS)))).then((texts) => {
          for (const text of texts) {
            const parsed = text && parseConfigXml(text, who);
            if (parsed) return parsed;
          }
          return null;
        }),
        left(HTTP_MS + 200),
      )
    : Promise.resolve(null);

  // 1/2. MX: Microsoft 365 ou um provedor da tabela (domínio próprio no Google, Zoho, Titan, Locaweb…)
  const mxHosts = (await mxPromise) || [];
  if (mxHosts.some((h) => presets.isMicrosoftMx(h))) return { ok: false, microsoft: true };
  const byMx = presets.byMx(mxHosts);
  if (byMx) return { ok: true, source: 'mx', provider: presets.providerInfo(byMx, { viaMx: true }), ...presets.toConfig(byMx, who.email), confirmHost: false };

  // 3. autoconfig do domínio
  const own = await autoconfigPromise;
  if (own) return done('autoconfig', own);

  // 4. ISPDB (só o domínio vai para a Mozilla)
  if (d.fetch && left(HTTP_MS) > 300) {
    const text = await fetchXml(d.fetch, `https://autoconfig.thunderbird.net/v1.1/${encodeURIComponent(domain)}`, left(HTTP_MS));
    const parsed = text && parseConfigXml(text, who);
    if (parsed) return done('ispdb', parsed);
  }

  // 5. SRV: IMAP e envio, os dois
  const [imaps, imap, submissions, submission] = (await srvPromise) || [];
  const srvImap = srvPick(imaps) ? { rec: srvPick(imaps), security: 'tls' } : srvPick(imap) ? { rec: srvPick(imap), security: 'starttls' } : null;
  const srvSmtp = srvPick(submissions) ? { rec: srvPick(submissions), security: 'tls' } : srvPick(submission) ? { rec: srvPick(submission), security: 'starttls' } : null;
  if (srvImap && srvSmtp) {
    const server = ({ rec, security }) => ({ host: presets.normalizeHost(rec.name), port: rec.port, security, user: '' });
    return done('srv', { imap: server(srvImap), smtp: server(srvSmtp) });
  }

  // 6. Domínio-base do MX: tabela e ISPDB (vai para a Mozilla o domínio do provedor, não o do usuário)
  for (const base of [...new Set(mxHosts.map(baseDomain).filter((b) => b && b !== domain))].slice(0, 2)) {
    const preset = presets.byDomain(base);
    if (preset) return done('mx', presets.toConfig(preset, who.email), presets.providerInfo(preset, { viaMx: true }));
    if (!d.fetch || left(HTTP_MS) < 300) break;
    const text = await fetchXml(d.fetch, `https://autoconfig.thunderbird.net/v1.1/${encodeURIComponent(base)}`, left(HTTP_MS));
    const parsed = text && parseConfigXml(text, who);
    if (parsed) return done('mx', parsed);
  }

  // 7. Palpites no próprio domínio: o que estiver ouvindo, na ordem de preferência
  if (d.probe && left(PROBE_MS) > 300) {
    const imapCandidates = [
      { host: `imap.${domain}`, port: 993, security: 'tls' },
      { host: `mail.${domain}`, port: 993, security: 'tls' },
      { host: `imap.${domain}`, port: 143, security: 'starttls' },
      { host: `mail.${domain}`, port: 143, security: 'starttls' },
    ];
    const smtpCandidates = [
      { host: `smtp.${domain}`, port: 465, security: 'tls' },
      { host: `mail.${domain}`, port: 465, security: 'tls' },
      { host: `smtp.${domain}`, port: 587, security: 'starttls' },
      { host: `mail.${domain}`, port: 587, security: 'starttls' },
    ];
    const ms = left(PROBE_MS);
    const probeAll = (list) => Promise.all(list.map((c) => within(Promise.resolve(d.probe(c.host, c.port, ms)), ms + 100)));
    const [imapOk, smtpOk] = await Promise.all([probeAll(imapCandidates), probeAll(smtpCandidates)]);
    const imapHit = imapCandidates.find((_c, i) => imapOk[i] === true);
    const smtpHit = smtpCandidates.find((_c, i) => smtpOk[i] === true);
    if (imapHit) {
      const smtpGuess = smtpHit || { host: imapHit.host, port: 465, security: 'tls' };
      return done('guess', { imap: { ...imapHit, user: '' }, smtp: { ...smtpGuess, user: '' } });
    }
  }
  return { ok: false };
}

/** Com prazo total: nunca passa de 12 s (um passo pendurado não segura a barra). */
function discoverWithDeadline(email, deps = {}) {
  const totalMs = Number(deps.totalMs) > 0 ? Number(deps.totalMs) : TOTAL_MS;
  let timer;
  return Promise.race([
    discover(email, deps).catch(() => ({ ok: false })),
    new Promise((resolve) => {
      timer = setTimeout(() => resolve({ ok: false, timeout: true }), totalMs + 300);
    }),
  ]).finally(() => clearTimeout(timer));
}

module.exports = { discover: discoverWithDeadline, parseEmail, parseConfigXml, needsConfirm, baseDomain, tcpProbe };
