'use strict';
// Sugestões de endereços por conta de e-mail (1.6.0): userData/mail/contacts/<id>.json, só desta máquina, nunca no
// palette.json. Alimentadas pelo que a pessoa envia (Para/Cc/Cco), pelo remetente do que ela abre (fora de Spam e
// Lixeira) e, uma vez por conta, pelos destinatários das últimas mensagens de Enviados (contactsSeed do motor).
// Formato { v: 1, k, seededAt, entries: [{ a, n, s, r, t }] }: endereço (minúsculas, até 254), nome limpo (sem controles,
// marcas de direção nem invisíveis, até 100), enviados, recebidos, visto por último. k = chave do servidor e usuário da
// conta (keyOf): mudou = as sugestões eram de outra caixa e recomeçam (e a semeadura volta). Até 2000 por conta: sai o
// de menor s*5+r e, empatado, o mais antigo. Gravação atômica como a do store (tmp + writeFileSync(fd) + fsync +
// rename), 0600, com 2 s de espera; arquivo acima de 2 MB ou ilegível é ignorado (recomeça vazio). Nada daqui vai para
// o log além de contagens e códigos.
const fs = require('node:fs');
const path = require('node:path');

const VERSION = 1;
const MAX_ENTRIES = 2000;
// Acima do pior caso dos limites (2000 × endereço de 254 + nome de 100 caracteres de 4 bytes ≈ 1,4 MB)
const MAX_FILE = 2 * 1024 * 1024;
const NAME_MAX = 100;
const ADDRESS_MAX = 254;
const COUNT_MAX = 1000000;
const WRITE_DELAY = 2000;
// Só contagem de recebidos (cada mensagem aberta): o arquivo inteiro com fsync a cada 2 s não vale (sair grava já)
const RECEIVED_DELAY = 30000;
// Esquecidos antes da 1ª semeadura (ficam no arquivo até ela: a partida seguinte não os traz de volta)
const FORGOT_MAX = 200;
const SUGGEST_MAX = 8;
const QUERY_MAX = 100;
const ADDRESS_RE = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[^\s@<>()[\]\\,;:".]{2,}$/;
// Remetente automático: não vira sugestão
const AUTOMATIC_RE = /^(?:no-?reply|do-?not-?reply|mailer-daemon|postmaster|bounces?)(?:[+._-]|@)/i;
// Controles, marcas de direção e invisíveis (os nomes vêm de cabeçalhos de terceiros); o ZWJ só fica dentro de uma
// sequência de emoji (👩‍💻)
const NAME_STRIP_RE = /(?!(?<=\p{Extended_Pictographic}[\p{M}\p{Emoji_Modifier}]*)\u200d(?=\p{Extended_Pictographic}))[\p{Cc}\p{Cf}\p{Zl}\p{Zp}͏ᅟᅠㅤﾠ]/gu;

const validAddress = (a) => typeof a === 'string' && a.length <= ADDRESS_MAX && ADDRESS_RE.test(a) && !/\.\.|@\.|\.@|^\./.test(a);

/** Endereço em minúsculas, aparado, ou null. */
function cleanAddress(value) {
  const a = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return validAddress(a) ? a : null;
}

/** Nome mostrado: sem controles, direção e invisíveis; espaços juntos; sem aspas e <>; nome que é endereço some. */
function cleanName(value, address = '') {
  if (typeof value !== 'string') return '';
  let n = value.slice(0, 400).replace(NAME_STRIP_RE, '').replace(/["<>]/g, '').replace(/\s+/g, ' ').trim();
  // "fulano@exemplo.com" como nome de outro endereço engana (também com ＠ e ﹫, que o NFKC faz @); igual ao endereço
  // não acrescenta nada
  if (n.normalize('NFKC').includes('@')) n = '';
  if (n.toLowerCase() === address) n = '';
  return [...n].slice(0, NAME_MAX).join('').trim();
}

const count = (v) => (Number.isInteger(v) && v >= 0 ? Math.min(v, COUNT_MAX) : 0);
const score = (e) => e.s * 5 + e.r;

/** Sobram os MAX_ENTRIES de maior s*5+r; empate = o mais recente. */
function prune(entries) {
  if (entries.size <= MAX_ENTRIES) return;
  const sorted = [...entries.values()].sort((a, b) => score(b) - score(a) || b.t - a.t);
  entries.clear();
  for (const e of sorted.slice(0, MAX_ENTRIES)) entries.set(e.a, e);
}

/**
 * createContacts({ dir, keyOf, log, now }) — dir(): pasta (criada sob demanda); keyOf(id): chave do servidor e usuário
 * atuais da conta (null = conta sumiu); log(texto) só com contagens.
 */
function createContacts({ dir, keyOf, log = () => {}, now = () => Date.now(), writeDelay = WRITE_DELAY, receivedDelay = writeDelay === WRITE_DELAY ? RECEIVED_DELAY : writeDelay }) {
  // id → { k, seededAt, entries: Map(endereço → entrada), readOnly? }. readOnly: arquivo de uma versão mais nova
  // (v > 1) — esta não mostra nem grava nada nele (como o templates.json), para não apagá-lo na volta
  const cache = new Map();
  const timers = new Map(); // id → { timer, at } da gravação pendente
  // id → Set(endereço) esquecidos (a semeadura não os traz de volta); antes da 1ª semeadura também vão no arquivo (f)
  const forgotten = new Map();
  const isId = (id) => typeof id === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(id);
  const fileOf = (id) => path.join(dir(), `${id}.json`);
  const tmpOf = (id) => path.join(dir(), `${id}.tmp`); // <id>.tmp: a remoção padrão por recurso também o apaga

  function read(id) {
    let raw;
    try {
      const file = fileOf(id);
      const st = fs.statSync(file);
      if (!st.isFile() || st.size > MAX_FILE) {
        log(`sugestões: arquivo ignorado (${st.isFile() ? 'grande demais' : 'não é arquivo'})`);
        return null;
      }
      raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (e) {
      if (e.code !== 'ENOENT') log(`sugestões: arquivo ilegível (${e.code || 'json'})`);
      return null;
    }
    if (raw && typeof raw === 'object' && Number.isInteger(raw.v) && raw.v > VERSION) {
      log(`sugestões: arquivo de uma versão mais nova (v${raw.v}); fica como está`);
      return { k: null, seededAt: null, entries: new Map(), readOnly: true };
    }
    if (!raw || typeof raw !== 'object' || raw.v !== VERSION || !Array.isArray(raw.entries)) return null;
    // Esquecidos antes da semeadura (gravados enquanto seededAt é null)
    if (!raw.seededAt && Array.isArray(raw.f)) {
      const gone = new Set();
      for (const item of raw.f.slice(0, FORGOT_MAX)) {
        const a = cleanAddress(item);
        if (a) gone.add(a);
      }
      if (gone.size) forgotten.set(id, gone);
    }
    const entries = new Map();
    for (const item of raw.entries.slice(0, MAX_ENTRIES * 2)) {
      const a = item && cleanAddress(item.a);
      if (!a || entries.has(a)) continue;
      entries.set(a, { a, n: cleanName(item.n, a), s: count(item.s), r: count(item.r), t: Number.isFinite(item.t) && item.t > 0 ? item.t : 0 });
    }
    prune(entries);
    return { k: typeof raw.k === 'string' ? raw.k.slice(0, 100) : null, seededAt: Number.isFinite(raw.seededAt) && raw.seededAt > 0 ? raw.seededAt : null, entries };
  }

  /** Dados da conta (lidos uma vez); a chave do servidor mudou = recomeça vazio e sem semeadura. */
  function load(id) {
    if (!isId(id)) return null;
    const key = keyOf(id);
    if (!key) return null;
    let data = cache.get(id);
    if (!data) {
      data = read(id) || { k: key, seededAt: null, entries: new Map() };
      cache.set(id, data);
    }
    if (data.readOnly) return data;
    if (data.k !== key) {
      const had = data.entries.size;
      data.k = key;
      data.seededAt = null;
      data.entries.clear();
      forgotten.delete(id);
      if (had) log(`sugestões: a conta trocou de servidor ou usuário (${had} apagada(s))`);
      schedule(id);
    }
    return data;
  }

  function write(id) {
    timers.delete(id);
    const data = cache.get(id);
    if (!data || data.readOnly) return;
    const gone = !data.seededAt && forgotten.has(id) ? [...forgotten.get(id)].slice(-FORGOT_MAX) : null;
    const body = JSON.stringify({ v: VERSION, k: data.k, seededAt: data.seededAt, entries: [...data.entries.values()], ...(gone && gone.length ? { f: gone } : {}) });
    const file = fileOf(id);
    const tmp = tmpOf(id);
    let fd = null;
    try {
      fs.mkdirSync(dir(), { recursive: true, mode: 0o700 });
      fs.rmSync(tmp, { force: true });
      fd = fs.openSync(tmp, 'wx', 0o600);
      fs.writeFileSync(fd, body);
      fs.fsyncSync(fd);
      fs.closeSync(fd);
      fd = null;
      // Disco cheio pode gravar só parte sem lançar: confere antes de trocar o arquivo bom
      if (fs.statSync(tmp).size !== Buffer.byteLength(body)) throw Object.assign(new Error('gravação incompleta'), { code: 'ESHORT' });
      fs.renameSync(tmp, file);
    } catch (e) {
      if (fd != null) {
        try {
          fs.closeSync(fd);
        } catch {}
      }
      try {
        fs.rmSync(tmp, { force: true });
      } catch {}
      log(`sugestões: não gravadas (${e.code || 'erro'})`);
    }
  }

  /** Grava daqui a delay ms; uma gravação já marcada para antes fica, uma marcada para depois é antecipada. */
  function schedule(id, delay = writeDelay) {
    const at = Date.now() + delay;
    const pending = timers.get(id);
    if (pending && pending.at <= at) return;
    if (pending) clearTimeout(pending.timer);
    timers.set(id, { timer: setTimeout(() => write(id), delay), at });
  }

  /**
   * Endereços que a pessoa usou: kind 'sent' (enviou para) ou 'received' (abriu de). list = [{ address, name }].
   * own = o próprio endereço da conta (fica de fora), como remetentes automáticos (no-reply, mailer-daemon…).
   */
  function add(id, list, kind, own = '') {
    const data = load(id);
    if (!data || data.readOnly || !Array.isArray(list)) return 0;
    const me = typeof own === 'string' ? own.toLowerCase() : '';
    let added = 0;
    for (const item of list.slice(0, 200)) {
      const a = item && cleanAddress(item.address);
      if (!a || a === me || AUTOMATIC_RE.test(a)) continue;
      const n = cleanName(item.name, a);
      const e = data.entries.get(a) || { a, n: '', s: 0, r: 0, t: 0 };
      if (n) e.n = n;
      if (kind === 'sent') e.s = Math.min(e.s + 1, COUNT_MAX);
      else e.r = Math.min(e.r + 1, COUNT_MAX);
      e.t = now();
      data.entries.set(a, e);
      added++;
    }
    if (added) {
      prune(data.entries);
      schedule(id, kind === 'sent' ? writeDelay : receivedDelay);
    }
    return added;
  }

  /**
   * Semeadura (contactsSeed do motor): [{ address, name, count }] contam como enviados; marca seededAt. Uma vez só: já
   * semeada (ou "Apagar sugestões" no meio) não faz nada, e o que a pessoa esqueceu nesta sessão não volta.
   */
  function seed(id, list, own = '') {
    const data = load(id);
    if (!data || data.readOnly || data.seededAt) return 0;
    const me = typeof own === 'string' ? own.toLowerCase() : '';
    const gone = forgotten.get(id);
    let added = 0;
    for (const item of Array.isArray(list) ? list.slice(0, 1000) : []) {
      const a = item && cleanAddress(item.address);
      if (!a || a === me || AUTOMATIC_RE.test(a) || (gone && gone.has(a))) continue;
      const e = data.entries.get(a) || { a, n: '', s: 0, r: 0, t: 0 };
      const n = cleanName(item.name, a);
      if (n && !e.n) e.n = n;
      e.s = Math.min(e.s + Math.max(1, Math.min(count(item.count), 1000)), COUNT_MAX);
      if (!e.t) e.t = now() - 1; // mais antigo que o que a pessoa usou nesta sessão
      data.entries.set(a, e);
      added++;
    }
    prune(data.entries);
    data.seededAt = now();
    schedule(id);
    return added;
  }

  const needsSeed = (id) => {
    const data = load(id);
    return !!data && !data.readOnly && !data.seededAt;
  };

  /**
   * Sugestões para o que foi digitado: o endereço exato primeiro; depois o começo de uma palavra do nome ou do endereço
   * (antes e depois do @, e as partes separadas por . _ - +); depois o que só contém. Em cada grupo, quem já recebeu
   * mensagem da pessoa (enviados) vem antes de quem só mandou (um golpista que manda e-mail não passa na frente de um
   * contato de verdade), depois a maior pontuação e o mais recente.
   */
  function suggest(id, query, limit = SUGGEST_MAX) {
    const data = load(id);
    if (!data) return [];
    const q = typeof query === 'string' ? query.replace(NAME_STRIP_RE, '').trim().toLowerCase().slice(0, QUERY_MAX) : '';
    const max = Number.isInteger(limit) && limit >= 1 ? Math.min(limit, SUGGEST_MAX) : SUGGEST_MAX;
    if (!q) return [];
    const ranked = [];
    for (const e of data.entries.values()) {
      const name = e.n.toLowerCase();
      const words = [...name.split(/\s+/), ...e.a.split(/[@._+-]/), e.a];
      let rank = -1;
      if (e.a === q) rank = 0;
      else if (words.some((w) => w && w.startsWith(q)) || name.startsWith(q)) rank = 1;
      else if (name.includes(q) || e.a.includes(q)) rank = 2;
      if (rank >= 0) ranked.push({ e, rank });
    }
    const sent = (e) => (e.s > 0 ? 0 : 1);
    ranked.sort((x, y) => x.rank - y.rank || sent(x.e) - sent(y.e) || score(y.e) - score(x.e) || y.e.t - x.e.t);
    return ranked.slice(0, max).map(({ e }) => ({ name: e.n, address: e.a }));
  }

  function forget(id, address) {
    const data = load(id);
    const a = cleanAddress(address);
    if (!data || data.readOnly || !a) return false;
    if (!forgotten.has(id)) forgotten.set(id, new Set());
    const gone = forgotten.get(id);
    gone.delete(a);
    gone.add(a);
    if (gone.size > FORGOT_MAX) gone.delete(gone.values().next().value);
    const had = data.entries.delete(a);
    // Antes da 1ª semeadura o esquecido vai para o arquivo mesmo sem estar nas sugestões (a semeadura da partida
    // seguinte o traria de volta)
    if (had || !data.seededAt) schedule(id);
    return had;
  }

  /** Apagar sugestões (modal de identidade): vazio, sem semear de novo (a pessoa pediu para esquecer). */
  function clear(id) {
    const data = load(id);
    if (!data || data.readOnly) return false;
    data.entries.clear();
    if (!data.seededAt) data.seededAt = now();
    // Já: uma queda nos 2 s de espera traria de volta o que a pessoa pediu para esquecer
    const pending = timers.get(id);
    if (pending) clearTimeout(pending.timer);
    write(id);
    return true;
  }

  const size = (id) => {
    const data = load(id);
    return data ? data.entries.size : 0;
  };

  /** Conta removida: cancela a gravação pendente, esquece da memória e apaga o arquivo (e um .tmp que tenha sobrado). */
  function remove(id) {
    if (!isId(id)) return;
    const pending = timers.get(id);
    if (pending) clearTimeout(pending.timer);
    timers.delete(id);
    cache.delete(id);
    forgotten.delete(id);
    for (const file of [fileOf(id), tmpOf(id)]) fs.rmSync(file, { force: true });
  }

  /** Grava já o que está pendente (ao sair). */
  function flush() {
    for (const [id, pending] of [...timers]) {
      clearTimeout(pending.timer);
      write(id);
    }
  }

  return { add, seed, needsSeed, suggest, forget, clear, count: size, remove, flush, cleanName, cleanAddress };
}

module.exports = { createContacts, cleanName, cleanAddress, MAX_ENTRIES, SUGGEST_MAX };
