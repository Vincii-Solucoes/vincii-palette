'use strict';
// Tabela própria de provedores de e-mail (configuração automática, 1º passo). Por domínio do endereço (provedores de
// caixa postal: Gmail, Yahoo, iCloud, Zoho, UOL, BOL, Terra) e pelo servidor de MX do domínio (hospedagens: Locaweb,
// KingHost, Hostinger, Titan, UOL Host, Zoho/Google/iCloud com domínio próprio). O ISPDB da Mozilla não tem as
// hospedagens brasileiras. Só entra aqui o que uma fonte confirma (ISPDB, página de ajuda ou autoconfig do próprio
// provedor); o resto fica para o autoconfig/ISPDB/SRV/MX da descoberta. Servidores conferidos ao vivo em 05/12/2026
// (TLS com certificado válido para o nome; sem login): o SMTP smtp.uhserver.com:587 da UOL Host NÃO oferece STARTTLS
// (AUTH em texto puro) — o certo é smtps.uhserver.com (465 TLS ou 587 STARTTLS). Hospedagens não entram por domínio:
// o domínio da própria empresa (locaweb.com.br, kinghost.com.br, hostinger.com.br) usa o Google.
//
// user: 'email' = endereço completo, 'local' = parte antes do @, 'auto' = desconhecido (o teste tenta os dois).
// sentSaved: true = o próprio servidor guarda em Enviados o que sai pelo SMTP DELE (Gmail e Google Workspace, só com
// imap.gmail.com + smtp.gmail.com): a conta nasce com sentSaved true e o motor nem procura a cópia nem grava outra
// (seria duplicada). Com outro SMTP (relay da empresa, SendGrid…) e os demais provedores, o motor descobre no 1º envio.

/** Contas da Microsoft: senha em IMAP/SMTP desligada pela própria Microsoft — o formulário manda usar o serviço Outlook. */
const MICROSOFT_DOMAINS = new Set(['outlook.com', 'outlook.com.br', 'hotmail.com', 'hotmail.com.br', 'live.com', 'live.com.br', 'msn.com', 'passport.com', 'windowslive.com']);
const MICROSOFT_DOMAIN_RE = /^(outlook|hotmail|live|windowslive)\.(com?\.)?[a-z]{2}$/;
/** MX do Microsoft 365 / Outlook.com (*.mail.protection.outlook.com, *.olc.protection.outlook.com, *.mail.eo.outlook.com). */
const MICROSOFT_MX_SUFFIXES = ['outlook.com'];
/** Servidores IMAP/SMTP da Microsoft vindos de autoconfig/ISPDB. */
const MICROSOFT_HOST_SUFFIXES = ['office365.com', 'outlook.com', 'outlook.office.com', 'office.com', 'hotmail.com', 'live.com'];

const PROVIDERS = [
  {
    id: 'gmail',
    name: 'Gmail',
    mxName: 'Google Workspace',
    domains: ['gmail.com', 'googlemail.com'],
    mx: ['google.com', 'googlemail.com'],
    imap: { host: 'imap.gmail.com', port: 993, security: 'tls', user: 'email' },
    smtp: { host: 'smtp.gmail.com', port: 465, security: 'tls', user: 'email' },
    sentSaved: true, // o Gmail põe em Enviados tudo o que sai pelo smtp.gmail.com (e só isso: ver serverSavesSent)
    hint: 'O Google não aceita a senha normal em apps de e-mail: ative a verificação em duas etapas e use uma senha de app.',
    appPasswordUrl: 'https://myaccount.google.com/apppasswords',
  },
  {
    id: 'yahoo',
    name: 'Yahoo',
    domains: ['yahoo.com', 'yahoo.com.br', 'ymail.com', 'rocketmail.com', 'yahoo.com.ar', 'yahoo.com.mx', 'yahoo.co.uk', 'yahoo.es', 'yahoo.fr', 'yahoo.de', 'yahoo.it'],
    // Sem MX: *.yahoodns.net também recebe o AOL (aol.com → mx-aol.mail.gm0.yahoodns.net, servidores imap/smtp.aol.com
    // no ISPDB) e o e-mail comercial do Yahoo/Turbify (mx-biz…, cujo SMTP nenhuma fonte oficial confirma). Domínio
    // próprio no Yahoo cai no ISPDB pelo domínio-base do MX (yahoodns.net → imap/smtp.mail.yahoo.com), como no Thunderbird.
    mx: [],
    imap: { host: 'imap.mail.yahoo.com', port: 993, security: 'tls', user: 'email' },
    smtp: { host: 'smtp.mail.yahoo.com', port: 465, security: 'tls', user: 'email' },
    hint: 'O Yahoo pede uma senha de app (Segurança da conta › Gerar senha de app).',
    appPasswordUrl: 'https://login.yahoo.com/account/security',
  },
  {
    id: 'icloud',
    name: 'iCloud',
    domains: ['icloud.com', 'me.com', 'mac.com'],
    mx: ['mail.icloud.com'],
    // IMAP: a Apple pede só o nome antes do @; SMTP: o endereço completo
    imap: { host: 'imap.mail.me.com', port: 993, security: 'tls', user: 'local' },
    smtp: { host: 'smtp.mail.me.com', port: 587, security: 'starttls', user: 'email' },
    hint: 'O iCloud pede uma senha de app (Conta Apple › Iniciar sessão e segurança › Senhas de app). Em domínio próprio, o usuário é o nome do seu endereço @icloud.com.',
    appPasswordUrl: 'https://account.apple.com/account/manage',
  },
  // Zoho: endereço @zoho.com usa imap/smtp.zoho.com; domínio próprio (pelo MX) usa imappro/smtppro. Região pelo domínio.
  {
    id: 'zoho',
    name: 'Zoho Mail',
    domains: ['zoho.com', 'zohomail.com'],
    mx: [],
    imap: { host: 'imap.zoho.com', port: 993, security: 'tls', user: 'email' },
    smtp: { host: 'smtp.zoho.com', port: 465, security: 'tls', user: 'email' },
    hint: 'Ative o acesso IMAP nas configurações do Zoho Mail. Com verificação em duas etapas, use uma senha de app.',
    appPasswordUrl: 'https://accounts.zoho.com/home#security/app_password',
  },
  {
    id: 'zoho',
    name: 'Zoho Mail (Europa)',
    domains: ['zoho.eu', 'zohomail.eu'],
    mx: [],
    imap: { host: 'imap.zoho.eu', port: 993, security: 'tls', user: 'email' },
    smtp: { host: 'smtp.zoho.eu', port: 465, security: 'tls', user: 'email' },
    hint: 'Ative o acesso IMAP nas configurações do Zoho Mail. Com verificação em duas etapas, use uma senha de app.',
    appPasswordUrl: 'https://accounts.zoho.eu/home#security/app_password',
  },
  {
    id: 'zoho',
    name: 'Zoho Mail',
    domains: [],
    mx: ['zoho.com'],
    imap: { host: 'imappro.zoho.com', port: 993, security: 'tls', user: 'email' },
    smtp: { host: 'smtppro.zoho.com', port: 465, security: 'tls', user: 'email' },
    hint: 'Ative o acesso IMAP nas configurações do Zoho Mail. Com verificação em duas etapas, use uma senha de app.',
    appPasswordUrl: 'https://accounts.zoho.com/home#security/app_password',
  },
  {
    id: 'zoho',
    name: 'Zoho Mail (Europa)',
    domains: [],
    mx: ['zoho.eu'],
    imap: { host: 'imappro.zoho.eu', port: 993, security: 'tls', user: 'email' },
    smtp: { host: 'smtppro.zoho.eu', port: 465, security: 'tls', user: 'email' },
    hint: 'Ative o acesso IMAP nas configurações do Zoho Mail. Com verificação em duas etapas, use uma senha de app.',
    appPasswordUrl: 'https://accounts.zoho.eu/home#security/app_password',
  },
  // Endereço pessoal da Índia e da Austrália (@zoho.in, @zohomail.in, @zoho.com.au, @zohomail.com.au): imap/smtp da
  // região, como o @zoho.com (ISPDB, conferido em 05/12/2026); domínio próprio (pelo MX) usa imappro/smtppro
  {
    id: 'zoho',
    name: 'Zoho Mail (Índia)',
    domains: ['zoho.in', 'zohomail.in'],
    mx: [],
    imap: { host: 'imap.zoho.in', port: 993, security: 'tls', user: 'email' },
    smtp: { host: 'smtp.zoho.in', port: 465, security: 'tls', user: 'email' },
    hint: 'Ative o acesso IMAP nas configurações do Zoho Mail. Com verificação em duas etapas, use uma senha de app.',
    appPasswordUrl: 'https://accounts.zoho.in/home#security/app_password',
  },
  {
    id: 'zoho',
    name: 'Zoho Mail (Índia)',
    domains: [],
    mx: ['zoho.in'],
    imap: { host: 'imappro.zoho.in', port: 993, security: 'tls', user: 'email' },
    smtp: { host: 'smtppro.zoho.in', port: 465, security: 'tls', user: 'email' },
    hint: 'Ative o acesso IMAP nas configurações do Zoho Mail. Com verificação em duas etapas, use uma senha de app.',
    appPasswordUrl: 'https://accounts.zoho.in/home#security/app_password',
  },
  {
    id: 'zoho',
    name: 'Zoho Mail (Austrália)',
    domains: ['zoho.com.au', 'zohomail.com.au'],
    mx: [],
    imap: { host: 'imap.zoho.com.au', port: 993, security: 'tls', user: 'email' },
    smtp: { host: 'smtp.zoho.com.au', port: 465, security: 'tls', user: 'email' },
    hint: 'Ative o acesso IMAP nas configurações do Zoho Mail. Com verificação em duas etapas, use uma senha de app.',
    appPasswordUrl: 'https://accounts.zoho.com.au/home#security/app_password',
  },
  {
    id: 'zoho',
    name: 'Zoho Mail (Austrália)',
    domains: [],
    mx: ['zoho.com.au'],
    imap: { host: 'imappro.zoho.com.au', port: 993, security: 'tls', user: 'email' },
    smtp: { host: 'smtppro.zoho.com.au', port: 465, security: 'tls', user: 'email' },
    hint: 'Ative o acesso IMAP nas configurações do Zoho Mail. Com verificação em duas etapas, use uma senha de app.',
    appPasswordUrl: 'https://accounts.zoho.com.au/home#security/app_password',
  },
  {
    id: 'locaweb',
    name: 'Locaweb',
    domains: [],
    mx: ['locaweb.com.br'],
    imap: { host: 'email-ssl.com.br', port: 993, security: 'tls', user: 'email' },
    smtp: { host: 'email-ssl.com.br', port: 465, security: 'tls', user: 'email' },
  },
  {
    id: 'kinghost',
    name: 'KingHost',
    domains: [],
    mx: ['kinghost.net'],
    imap: { host: 'imap.kinghost.net', port: 993, security: 'tls', user: 'email' },
    smtp: { host: 'smtp.kinghost.net', port: 465, security: 'tls', user: 'email' },
  },
  {
    id: 'kinghost',
    name: 'KingHost (revenda)',
    domains: [],
    mx: ['uni5.net'],
    imap: { host: 'imap.uni5.net', port: 993, security: 'tls', user: 'email' },
    smtp: { host: 'smtp.uni5.net', port: 465, security: 'tls', user: 'email' },
  },
  {
    id: 'hostinger',
    name: 'Hostinger',
    domains: [],
    mx: ['hostinger.com', 'hostinger.com.br'],
    imap: { host: 'imap.hostinger.com', port: 993, security: 'tls', user: 'email' },
    smtp: { host: 'smtp.hostinger.com', port: 465, security: 'tls', user: 'email' },
  },
  // Titan (vendido por HostGator e Hostinger): contas na Europa têm MX mx0101 (prioridade 10) e mx0102 (20) e servidores
  // imap0101/smtp0101 (ajuda do Titan para os parceiros europeus — Blacknight, Domain Central, Fluccs —, conferida em
  // 05/12/2026). Os dois MX aqui: um domínio que liste o mx0102 primeiro cairia no titan.email genérico, sem a conta
  {
    id: 'titan',
    name: 'Titan (Europa)',
    domains: [],
    mx: ['mx0101.titan.email', 'mx0102.titan.email'],
    imap: { host: 'imap0101.titan.email', port: 993, security: 'tls', user: 'email' },
    smtp: { host: 'smtp0101.titan.email', port: 465, security: 'tls', user: 'email' },
  },
  {
    id: 'titan',
    name: 'Titan',
    domains: [],
    mx: ['titan.email'],
    imap: { host: 'imap.titan.email', port: 993, security: 'tls', user: 'email' },
    smtp: { host: 'smtp.titan.email', port: 465, security: 'tls', user: 'email' },
  },
  // UOL Host: domínios de clientes com MX mx.uhserver.com; a própria uolhost.com.br usa mx-p1/mx-p2.uol.com.br
  {
    id: 'uolhost',
    name: 'UOL Host',
    domains: [],
    mx: ['uhserver.com', 'mx-p1.uol.com.br', 'mx-p2.uol.com.br'],
    imap: { host: 'imap.uhserver.com', port: 993, security: 'tls', user: 'email' },
    smtp: { host: 'smtps.uhserver.com', port: 465, security: 'tls', user: 'email' },
  },
  {
    id: 'uol',
    name: 'UOL',
    domains: ['uol.com.br'],
    mx: [],
    imap: { host: 'imap.uol.com.br', port: 993, security: 'tls', user: 'local' },
    smtp: { host: 'smtps.uol.com.br', port: 587, security: 'starttls', user: 'local' },
    hint: 'No UOL, ative o IMAP no webmail (Configurações › Ativar IMAP) antes de adicionar a conta.',
  },
  {
    id: 'bol',
    name: 'BOL',
    domains: ['bol.com.br'],
    mx: [],
    imap: { host: 'imap.bol.com.br', port: 993, security: 'tls', user: 'local' },
    smtp: { host: 'smtps.bol.com.br', port: 465, security: 'tls', user: 'local' },
  },
  {
    id: 'terra',
    name: 'Terra',
    domains: ['terra.com.br'],
    mx: [],
    // autoconfig.terra.com.br do próprio Terra (conferido em 05/12/2026): 993 SSL, 465 SSL (ou 587 STARTTLS), endereço
    // completo como usuário
    imap: { host: 'imap.terra.com.br', port: 993, security: 'tls', user: 'email' },
    smtp: { host: 'smtp.terra.com.br', port: 465, security: 'tls', user: 'email' },
  },
];

const PROVIDER_IDS = [...new Set(PROVIDERS.map((p) => p.id))];
const KNOWN_HOSTS = new Set(PROVIDERS.flatMap((p) => [p.imap.host, p.smtp.host]));

const normalizeHost = (host) => String(host || '').trim().toLowerCase().replace(/\.$/, '');
/** host é o próprio sufixo ou um subdomínio dele (nunca "naogoogle.com" para "google.com"). */
const matchesSuffix = (host, suffix) => host === suffix || host.endsWith(`.${suffix}`);

function isMicrosoftDomain(domain) {
  const d = normalizeHost(domain);
  return MICROSOFT_DOMAINS.has(d) || MICROSOFT_DOMAIN_RE.test(d);
}

const isMicrosoftMx = (host) => MICROSOFT_MX_SUFFIXES.some((s) => matchesSuffix(normalizeHost(host), s));
const isMicrosoftHost = (host) => MICROSOFT_HOST_SUFFIXES.some((s) => matchesSuffix(normalizeHost(host), s));

/** Provedor pelo domínio do endereço. */
function byDomain(domain) {
  const d = normalizeHost(domain);
  return PROVIDERS.find((p) => p.domains.includes(d)) || null;
}

/** Provedor pelos servidores de MX (já em ordem de preferência); o sufixo mais específico da tabela vem antes. */
function byMx(mxHosts) {
  for (const raw of mxHosts || []) {
    const host = normalizeHost(raw);
    const found = PROVIDERS.find((p) => p.mx.some((s) => matchesSuffix(host, s)));
    if (found) return found;
  }
  return null;
}

const localPart = (email) => String(email).slice(0, String(email).lastIndexOf('@'));
const userFor = (format, email) => (format === 'local' ? localPart(email) : format === 'auto' ? '' : String(email));

/** Configuração da conta a partir do provedor: { imap: {host,port,security,user}, smtp: {…} }. */
function toConfig(provider, email) {
  const server = (s) => ({ host: s.host, port: s.port, security: s.security, user: userFor(s.user, email) });
  return { imap: server(provider.imap), smtp: server(provider.smtp) };
}

/** O que a barra mostra sobre o provedor (dica de senha de app e link). */
function providerInfo(provider, { viaMx = false } = {}) {
  if (!provider) return null;
  const info = { id: provider.id, name: (viaMx && provider.mxName) || provider.name };
  if (provider.hint) info.hint = provider.hint;
  if (provider.appPasswordUrl) info.appPasswordUrl = provider.appPasswordUrl;
  return info;
}

const isKnownHost = (host) => KNOWN_HOSTS.has(normalizeHost(host));

/** Par IMAP + SMTP de um provedor que grava sozinho o enviado em Enviados (sentSaved: true na tabela). */
const SENT_SAVED_PAIRS = new Set(PROVIDERS.filter((p) => p.sentSaved === true).map((p) => `${normalizeHost(p.imap.host)} ${normalizeHost(p.smtp.host)}`));
/**
 * Os servidores da conta (hosts da configuração) são os DOIS de um provedor que grava o enviado sozinho
 * (imap.gmail.com + smtp.gmail.com)? O Gmail só guarda em Enviados o que sai pelo SMTP dele: com outro SMTP (relay da
 * empresa, SendGrid, o do provedor de internet) é false e o motor descobre no 1º envio.
 */
const serverSavesSent = (imapHost, smtpHost) => SENT_SAVED_PAIRS.has(`${normalizeHost(imapHost)} ${normalizeHost(smtpHost)}`);

module.exports = {
  PROVIDERS,
  PROVIDER_IDS,
  byDomain,
  byMx,
  toConfig,
  providerInfo,
  isKnownHost,
  serverSavesSent,
  isMicrosoftDomain,
  isMicrosoftMx,
  isMicrosoftHost,
  matchesSuffix,
  normalizeHost,
  localPart,
};
