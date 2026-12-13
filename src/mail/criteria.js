'use strict';
// Critérios de busca do IMAP (1.6.0) num lugar só e sem E/S: a busca da tela (texto, filtros e contato num SEARCH só,
// com o OR aninhado do imapflow — um operando com várias chaves vai entre parênteses) e a das conversas (thread).
// Devolve o objeto de consulta do client.search() do imapflow; os filtros chegam por normalizeFilters (o motor confere
// de novo o que o main já conferiu). scripts/mail-test/criteria-test.js testa tudo, compilando pelo searchCompiler do
// próprio imapflow.

// Etiqueta do Palette = palavra-chave IMAP (um átomo válido em qualquer servidor)
const KEYWORD_RE = /^palette_[a-z0-9_]{1,40}$/;
// Message-ID aceito como critério de conversa e guardado no resumo (References/In-Reply-To): ASCII visível sem <> dentro
const REF_ID_RE = /^<[\x21-\x3b\x3d\x3f-\x7e]{1,250}>$/;
// THREADID (RFC 8474) ou X-GM-THRID do Gmail
const THREAD_ID_RE = /^[0-9A-Za-z_-]{1,64}$/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const FILTER_KEYS = ['unseen', 'flagged', 'attachments', 'keyword', 'contact', 'since', 'before'];
const MIN_YEAR = 1990;
const DAY = 24 * 60 * 60 * 1000;
const CONTACT_MAX = 254;
// Conversa sem THREADID: a raiz e as mais novas, no máximo isto de ids (cada id vira 3 critérios de cabeçalho)
const THREAD_IDS_MAX = 12;
const QUERY_MAX = 200;
// "Com anexo" fora do Gmail: candidatos pelo Content-Type do topo (a BODYSTRUCTURE decide depois)
const ATTACH_TYPES = ['multipart/', 'application/'];

const isPlainObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v) && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);

/** 'AAAA-MM-DD' → milissegundos UTC do começo do dia, ou null (data que não existe, antes de 1990, depois de amanhã). */
function dayValue(value, now = Date.now()) {
  const m = typeof value === 'string' ? DATE_RE.exec(value) : null;
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (y < MIN_YEAR) return null;
  const t = Date.UTC(y, mo - 1, d);
  const back = new Date(t);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) return null;
  // "Amanhã" em qualquer fuso: até 2 dias à frente do agora em UTC
  if (t > now + 2 * DAY) return null;
  return t;
}

/** Texto da busca: sem controles, aparado; '' quando vazio. Acima de 200 caracteres = null. */
function cleanQuery(value) {
  if (value == null) return '';
  if (typeof value !== 'string') return null;
  const q = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
  return q.length > QUERY_MAX ? null : q;
}

/**
 * Filtros da busca → { filters } normalizados ou { error } (frase em pt-BR). Chaves: unseen, flagged, attachments (só
 * true), keyword (KEYWORD_RE), contact (endereço válido por isAddress, até 254), since/before ('AAAA-MM-DD' de 1990 a
 * amanhã, since antes de before). Chave desconhecida = erro. null/undefined = sem filtros.
 */
function normalizeFilters(value, { isAddress, now = Date.now() } = {}) {
  if (value == null) return { filters: {} };
  if (!isPlainObject(value)) return { error: 'Filtros inválidos.' };
  const keys = Object.keys(value);
  if (keys.length > FILTER_KEYS.length) return { error: 'Filtros inválidos.' };
  const out = {};
  for (const key of keys) {
    const v = value[key];
    switch (key) {
      case 'unseen':
      case 'flagged':
      case 'attachments':
        if (v !== true) return { error: 'Filtro inválido.' };
        out[key] = true;
        break;
      case 'keyword':
        if (typeof v !== 'string' || !KEYWORD_RE.test(v)) return { error: 'Etiqueta inválida.' };
        out.keyword = v;
        break;
      case 'contact': {
        const a = typeof v === 'string' ? v.trim() : '';
        if (!a || a.length > CONTACT_MAX || typeof isAddress !== 'function' || !isAddress(a)) return { error: 'Endereço de contato inválido.' };
        out.contact = a;
        break;
      }
      case 'since':
      case 'before':
        if (dayValue(v, now) == null) return { error: 'Data inválida.' };
        out[key] = v;
        break;
      default:
        return { error: 'Filtro desconhecido.' };
    }
  }
  if (out.since && out.before && dayValue(out.since, now) >= dayValue(out.before, now)) return { error: 'A data inicial tem de vir antes da final.' };
  return { filters: out };
}

const hasFilters = (filters) => !!filters && Object.keys(filters).length > 0;

/**
 * Começo do dia escolhido para o SINCE/BEFORE, como o imapflow vai mandar. Sem WITHIN ele manda a data (SINCE
 * 05-Dec-2026, o dia do calendário do servidor) formatada pelo UTC: a meia-noite UTC dá o dia certo. Com WITHIN (o
 * Dovecot anuncia) ele troca por YOUNGER/OLDER em segundos até o instante dado: a meia-noite UTC cortaria às 21h do dia
 * anterior no Brasil, então vai a meia-noite local (o dia no fuso de quem escolheu). Meia-noite local que ainda não
 * chegou (amanhã): o imapflow manda a data formatada pelo UTC do instante — no "até" (before) o critério não serve para
 * nada (tudo é anterior a um instante futuro) e sai (null); no "desde" vai o mais tarde entre a meia-noite local e a
 * UTC (os dois no futuro, e o UTC dele cai no dia escolhido nos dois lados de Greenwich).
 */
function dayStart(value, { within = false, before = false, now = Date.now() } = {}) {
  const utc = dayValue(value, Infinity);
  if (utc == null) return null;
  if (!within) return new Date(utc);
  const d = new Date(utc);
  const local = new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()).getTime();
  if (local <= now - 1000) return new Date(local);
  return before ? null : new Date(Math.max(local, utc));
}

/**
 * Consulta do imapflow para a busca da tela, num SEARCH só:
 * - filtros de marca, etiqueta e período no nível de cima (E);
 * - texto = OU de assunto, remetente, destinatário (e corpo, com body);
 * - contato = OU de remetente, destinatário, cópia e cópia oculta (o servidor busca por "contém": quem chama confere
 *   o endereço exato em cada resultado com resultCheck);
 * - texto e contato juntos = OU de (campo do texto E OU do contato), um operando entre parênteses por campo;
 * - below = só UIDs abaixo dele (paginação: o cursor é exclusivo);
 * - com anexo: X-GM-RAW "has:attachment" no Gmail (gmail = o servidor tem X-GM-EXT-1); nos outros, os candidatos são
 *   o Content-Type multipart/ (mixed, alternative do Apple Mail, signed, report…) ou application/ (PDF de uma parte só),
 *   e attachmentsCheck = quem chama confere a BODYSTRUCTURE de cada resultado. Com o OU do texto ou do contato já
 *   usado, o OU dos candidatos vai como NOT NOT (…): o imapflow só tem um OU por nível, e NOT NOT é o E de um grupo;
 * - período: o dia do servidor ou, com WITHIN (within = o servidor anuncia), o dia local (dayStart).
 * Sem nada = ALL. Devolve { query, attachmentsCheck, kinds } — kinds diz o que entrou (para o erro 'unsupported').
 */
function buildSearch({ query = '', body = false, filters = {}, below = null, gmail = false, within = false, now = Date.now() } = {}) {
  const f = filters || {};
  const base = {};
  const kinds = [];
  if (f.unseen) base.seen = false;
  if (f.flagged) base.flagged = true;
  if (f.keyword) {
    base.keyword = f.keyword;
    kinds.push('keyword');
  }
  const since = f.since ? dayStart(f.since, { within, now }) : null;
  const before = f.before ? dayStart(f.before, { within, before: true, now }) : null;
  if (since) base.since = since;
  if (before) base.before = before;
   if (Number.isInteger(below) && below > 1) base.uid = `1:${below - 1}`;
  const text = query ? [{ subject: query }, { from: query }, { to: query }] : null;
  if (text && body) text.push({ body: query });
  const contact = f.contact ? [{ from: f.contact }, { to: f.contact }, { cc: f.contact }, { bcc: f.contact }] : null;
  if (text && contact) base.or = text.map((t) => ({ ...t, or: contact }));
  else if (text) base.or = text;
  else if (contact) base.or = contact;
  if (text) kinds.push('text');
  if (contact) kinds.push('contact');
  let attachmentsCheck = false;
  if (f.attachments) {
    kinds.push('attachments');
    if (gmail) base.gmraw = 'has:attachment';
    else {
      const candidates = ATTACH_TYPES.map((t) => ({ header: { 'content-type': t } }));
      if (base.or) base.not = { not: { or: candidates } };
      else base.or = candidates;
      attachmentsCheck = true;
    }
  }
  if (!Object.keys(base).length) base.all = true;
  return { query: base, attachmentsCheck, kinds };
}

/**
 * Conferência de cada resultado da busca no motor (o SEARCH não decide sozinho), na linha do FETCH (envelope, flags):
 * - contato = o endereço exato em De, Para, Cc ou Cco, sem diferenciar maiúsculas — SEARCH FROM/TO/CC é "contém" (RFC
 *   3501 §6.4.4): ana@x.com acharia mariana@x.com, ana@x.com.br e quem pôs "ana@x.com" no nome de exibição;
 * - não lidas, estrela e etiqueta pelas marcas que vieram: servidor que ignora o critério não dá resultado errado.
 * null = nada a conferir.
 */
function resultCheck(filters) {
  const f = filters || {};
  const contact = typeof f.contact === 'string' ? f.contact.trim().toLowerCase() : '';
  const keyword = typeof f.keyword === 'string' ? f.keyword.toLowerCase() : '';
  if (!contact && !f.unseen && !f.flagged && !keyword) return null;
  return (row) => {
    const flags = new Set([...((row && row.flags) || [])].map((x) => String(x).toLowerCase()));
    if (f.unseen && flags.has('\\seen')) return false;
    if (f.flagged && !flags.has('\\flagged')) return false;
    if (keyword && !flags.has(keyword)) return false;
    if (contact) {
      const env = (row && row.envelope) || {};
      const people = [env.from, env.to, env.cc, env.bcc].flatMap((l) => (Array.isArray(l) ? l : []));
      if (!people.some((a) => a && typeof a.address === 'string' && a.address.trim().toLowerCase() === contact)) return false;
    }
    return true;
  };
}

/** Ids válidos, sem repetir, na ordem: a raiz (o 1º) e os mais novos (os últimos), no máximo max. */
function pickThreadIds(ids, max = THREAD_IDS_MAX) {
  const clean = [];
  for (const id of Array.isArray(ids) ? ids : []) if (typeof id === 'string' && REF_ID_RE.test(id) && !clean.includes(id)) clean.push(id);
  if (clean.length <= max) return clean;
  if (max <= 1) return clean.slice(-1);
  return [clean[0], ...clean.slice(clean.length - (max - 1))];
}

/**
 * Consulta da conversa: { threadId } quando o servidor dá um id de conversa válido; senão o OU de Message-ID,
 * In-Reply-To e References para cada id (pickThreadIds; minimal = só a raiz e o mais novo, a 2ª tentativa quando o
 * servidor recusa a busca grande). null = nada para buscar. A tela nunca manda ids: o motor os tira das mensagens.
 */
function threadCriteria({ threadId = null, ids = [], minimal = false } = {}) {
  if (typeof threadId === 'string' && THREAD_ID_RE.test(threadId)) return { threadId };
  const picked = pickThreadIds(ids, minimal ? 2 : THREAD_IDS_MAX);
  if (!picked.length) return null;
  const or = [];
  for (const id of picked) or.push({ header: { 'message-id': id } }, { header: { 'in-reply-to': id } }, { header: { references: id } });
  return { or };
}

module.exports = {
  KEYWORD_RE,
  REF_ID_RE,
  THREAD_ID_RE,
  FILTER_KEYS,
  THREAD_IDS_MAX,
  dayValue,
  dayStart,
  cleanQuery,
  normalizeFilters,
  hasFilters,
  buildSearch,
  resultCheck,
  pickThreadIds,
  threadCriteria,
};
