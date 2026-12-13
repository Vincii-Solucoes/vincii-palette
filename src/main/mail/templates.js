'use strict';
// Modelos de e-mail (1.6.0): textos salvos para e-mails que se repetem (assunto, texto e, se a pessoa quiser, os
// destinatários), com campos [entre colchetes] para preencher. Globais: servem a todas as contas de e-mail desta
// máquina (a assinatura continua sendo da conta e nunca entra no modelo). Ficam em userData/mail/templates/templates.json,
// em texto puro (como as sugestões de endereços; nada de senha), fora do palette.json: até ~17 MB no pior caso dos
// limites e não precisam ser regravados a cada vez que a janela muda.
// Formato { v: 1, templates: [{ id, name, subject, body, to, cc, bcc, createdAt, updatedAt, usedAt }] }. Limites: 100
// modelos, nome de 1 a 80 (sem controles, marcas de direção nem invisíveis; único sem diferenciar maiúsculas, acentos
// e formas de compatibilidade), assunto até 998, texto até 64 KB (UTF-8), destinatários até 100 no total, conferidos
// como os do envio. Gravação atômica como a do Store: tmp + writeFileSync(fd) + fsync, relê o tmp antes de trocar, a
// versão anterior fica em templates.json.bak; arquivo ilegível vira templates.json.corrupt-<data> e a leitura cai para
// o .bak (a recuperação é gravada na hora). Arquivo de uma versão mais nova (v maior) é lido no que esta entende e não
// é regravado (mudar os modelos fica para a versão nova). O que fica em memória (cache) é a verdade: a tela pede a
// lista ao main, nunca lê o arquivo. Logs só com contagens e códigos.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const VERSION = 1;
const FILE = 'templates.json';
const MAX_TEMPLATES = 100;
const NAME_MAX = 80;
const SUBJECT_MAX = 998;
const BODY_MAX = 64 * 1024; // bytes em UTF-8
const RECIPIENTS_MAX = 100;
// Acima do pior caso dos limites (100 × (64 KB de texto com aspas escapadas + destinatários + assunto) ≈ 17 MB)
const MAX_FILE = 32 * 1024 * 1024;
const USE_WRITE_DELAY = 2000;
const ID_RE = /^[A-Za-z0-9-]{1,64}$/;
// Controles, marcas de direção e invisíveis no nome; o ZWJ só fica dentro de uma sequência de emoji (👩‍💻)
const NAME_STRIP_RE = /(?!(?<=\p{Extended_Pictographic}[\p{M}\p{Emoji_Modifier}]*)‍(?=\p{Extended_Pictographic}))[\p{Cc}\p{Cf}\p{Zl}\p{Zp}͏ᅟᅠㅤﾠ]/gu;

const MESSAGES = {
  name: 'Dê um nome ao modelo.',
  nameLong: 'Use até 80 caracteres no nome do modelo.',
  exists: 'Já existe um modelo com esse nome.',
  limit: 'Limite de 100 modelos. Exclua algum para criar outro.',
  body: 'O texto do modelo é grande demais.',
  subject: 'O assunto do modelo é grande demais.',
  empty: 'O modelo está vazio: escreva o assunto ou o texto.',
  address: 'Há um endereço de e-mail inválido nos destinatários do modelo.',
  recipients: 'No máximo 100 destinatários por modelo.',
  gone: 'Este modelo não existe mais.',
  newer: 'Os modelos foram gravados por uma versão mais nova do Palette. Atualize o Palette para mudá-los.',
  write: 'Não foi possível gravar os modelos.',
};
const failure = (code, key) => ({ ok: false, error: { code, message: MESSAGES[key] } });

/** Nome do modelo como fica guardado: NFC, sem controles/direção/invisíveis, espaços juntos. */
const cleanName = (value) => String(value).normalize('NFC').replace(NAME_STRIP_RE, '').replace(/\s+/gu, ' ').trim();
/** Chave de nome repetido: sem maiúsculas, acentos e formas de compatibilidade ("ＣＬＩＥＮＴＥ" = "cliente"). */
const nameKey = (value) => cleanName(value).normalize('NFKD').replace(/\p{M}+/gu, '').toLocaleLowerCase('pt-BR').replace(/\s+/gu, ' ').trim();
/** Assunto: uma linha, sem controles. */
const cleanSubject = (value) => String(value).replace(/\r\n?|\n/g, ' ').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+$/, '').replace(/^\s+/, '');
const cleanBody = (value) => String(value).replace(/\r\n?/g, '\n').replace(/\u0000/g, '');
const stamp = (value) => (Number.isFinite(value) && value > 0 && value < 8.64e15 ? Math.floor(value) : null);

/**
 * createTemplates({ dir, addresses, log, now, onChange }) — dir(): pasta (criada sob demanda); addresses(lista) →
 * [{ name, address }] limpos ou null (a mesma conferência do envio); onChange(rev) depois de cada mudança (o serviço
 * avisa as telas de e-mail).
 */
function createTemplates({ dir, addresses, log = () => {}, now = () => Date.now(), onChange = () => {}, writeDelay = USE_WRITE_DELAY }) {
  let cache = null; // [{ ...modelo }] na ordem do arquivo
  let readOnly = false; // gravado por uma versão mais nova
  let rev = 1;
  let useTimer = null;
  const fileOf = () => path.join(dir(), FILE);

  /** Destinatários conferidos (null = algum inválido); nomes sem controles de direção nem invisíveis. */
  function recipients(value) {
    const list = addresses(value == null ? [] : value);
    if (!list) return null;
    return list.map((a) => ({ name: String(a.name || '').replace(NAME_STRIP_RE, '').replace(/\s+/gu, ' ').trim().slice(0, 200), address: a.address }));
  }

  /** Um modelo vindo da tela ou do arquivo → { value } ou { error: chave da mensagem }. */
  function check(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return { error: 'empty' };
    if (typeof input.name !== 'string' || input.name.length > 1000) return { error: typeof input.name === 'string' ? 'nameLong' : 'name' };
    const name = cleanName(input.name);
    if (!name) return { error: 'name' };
    if ([...name].length > NAME_MAX) return { error: 'nameLong' };
    if (input.subject != null && (typeof input.subject !== 'string' || input.subject.length > 4000)) return { error: 'subject' };
    const subject = cleanSubject(input.subject == null ? '' : input.subject);
    if (subject.length > SUBJECT_MAX) return { error: 'subject' };
    if (input.body != null && (typeof input.body !== 'string' || input.body.length > BODY_MAX * 2)) return { error: 'body' };
    const body = cleanBody(input.body == null ? '' : input.body);
    if (Buffer.byteLength(body, 'utf8') > BODY_MAX) return { error: 'body' };
    const lists = {};
    for (const key of ['to', 'cc', 'bcc']) {
      if (input[key] != null && (!Array.isArray(input[key]) || input[key].length > RECIPIENTS_MAX)) return { error: Array.isArray(input[key]) ? 'recipients' : 'address' };
      lists[key] = recipients(input[key]);
      if (!lists[key]) return { error: 'address' };
    }
    if (lists.to.length + lists.cc.length + lists.bcc.length > RECIPIENTS_MAX) return { error: 'recipients' };
    if (!subject.trim() && !body.trim() && !lists.to.length && !lists.cc.length && !lists.bcc.length) return { error: 'empty' };
    return { value: { name, subject, body, ...lists } };
  }

  function parse(file) {
    const st = fs.statSync(file);
    if (!st.isFile() || st.size > MAX_FILE) throw Object.assign(new Error('arquivo'), { code: st.isFile() ? 'EFBIG' : 'ENOTFILE' });
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !Number.isInteger(raw.v) || raw.v < 1 || !Array.isArray(raw.templates)) throw Object.assign(new Error('formato'), { code: 'EFORMAT' });
    return raw;
  }

  /** Lê o arquivo (uma vez); ilegível = .corrupt-<data> e o .bak; nada legível = sem modelos. */
  function load() {
    if (cache) return cache;
    const file = fileOf();
    let raw = null;
    let recovered = false;
    try {
      raw = parse(file);
    } catch (e) {
      if (e.code !== 'ENOENT') {
        log(`modelos: arquivo ilegível (${e.code || 'json'})`);
        try {
          fs.renameSync(file, `${file}.corrupt-${new Date(now()).toISOString().replace(/[:.]/g, '-')}`);
        } catch {}
        try {
          raw = parse(`${file}.bak`);
          recovered = true;
        } catch {
          raw = null;
        }
      }
    }
    readOnly = !!raw && raw.v > VERSION;
    const list = [];
    const keys = new Set();
    const ids = new Set();
    let dropped = 0;
    for (const item of raw ? raw.templates.slice(0, MAX_TEMPLATES * 2) : []) {
      const r = check(item);
      const key = r.value ? nameKey(r.value.name) : null;
      if (!r.value || keys.has(key) || list.length >= MAX_TEMPLATES) {
        dropped++;
        continue;
      }
      let id = typeof item.id === 'string' && ID_RE.test(item.id) && !ids.has(item.id) ? item.id : crypto.randomUUID();
      ids.add(id);
      keys.add(key);
      list.push({ id, ...r.value, createdAt: stamp(item.createdAt) || now(), updatedAt: stamp(item.updatedAt) || stamp(item.createdAt) || now(), usedAt: stamp(item.usedAt) });
    }
    if (dropped) log(`modelos: ${dropped} ignorado(s) na leitura`);
    cache = list;
    if (recovered) {
      log('modelos: recuperados do .bak');
      if (!readOnly) write();
    }
    return cache;
  }

  /** Grava a lista (atômica, 0600). false = não gravou (o arquivo bom continua no lugar). */
  function write() {
    clearTimeout(useTimer);
    useTimer = null;
    if (!cache || readOnly) return !readOnly;
    const body = JSON.stringify({ v: VERSION, templates: cache });
    const file = fileOf();
    const tmp = `${file}.tmp`;
    let fd = null;
    try {
      fs.mkdirSync(dir(), { recursive: true, mode: 0o700 });
      fs.rmSync(tmp, { force: true });
      fd = fs.openSync(tmp, 'wx', 0o600);
      fs.writeFileSync(fd, body);
      fs.fsyncSync(fd);
      fs.closeSync(fd);
      fd = null;
      parse(tmp); // gravação incompleta (disco cheio) para aqui: o arquivo bom continua no lugar
      try {
        parse(file); // só vira .bak o que ainda está bom
        const tmpBackup = `${file}.bak.tmp`;
        fs.copyFileSync(file, tmpBackup);
        fs.chmodSync(tmpBackup, 0o600);
        fs.renameSync(tmpBackup, `${file}.bak`);
      } catch {}
      fs.renameSync(tmp, file);
      return true;
    } catch (e) {
      if (fd != null) {
        try {
          fs.closeSync(fd);
        } catch {}
      }
      try {
        fs.rmSync(tmp, { force: true });
      } catch {}
      log(`modelos: não gravados (${e.code || 'erro'})`);
      return false;
    }
  }

  const copy = (t) => ({ ...t, to: t.to.map((a) => ({ ...a })), cc: t.cc.map((a) => ({ ...a })), bcc: t.bcc.map((a) => ({ ...a })) });
  const changed = () => {
    rev++;
    try {
      onChange(rev);
    } catch {}
  };

  /** Os modelos: os usados mais recentemente primeiro, depois pelo nome. */
  function list() {
    const collator = new Intl.Collator('pt-BR', { sensitivity: 'base', numeric: true });
    return load()
      .slice()
      .sort((a, b) => (b.usedAt || 0) - (a.usedAt || 0) || collator.compare(a.name, b.name) || a.createdAt - b.createdAt)
      .map(copy);
  }

  /** Novo (sem id) ou edição (id de um que existe). → { ok, value: modelo } ou { ok: false, error }. */
  function save(input) {
    const items = load();
    if (readOnly) return failure('invalid', 'newer');
    const id = input && input.id != null ? input.id : null;
    if (id != null && (typeof id !== 'string' || !ID_RE.test(id))) return failure('invalid', 'gone');
    const current = id ? items.find((t) => t.id === id) : null;
    if (id && !current) return failure('not-found', 'gone');
    const r = check(input);
    if (r.error) return failure('invalid', r.error);
    const key = nameKey(r.value.name);
    if (items.some((t) => t !== current && nameKey(t.name) === key)) return failure('invalid', 'exists');
    if (!current && items.length >= MAX_TEMPLATES) return failure('invalid', 'limit');
    const at = now();
    const next = current ? { ...current, ...r.value, updatedAt: at } : { id: crypto.randomUUID(), ...r.value, createdAt: at, updatedAt: at, usedAt: null };
    const before = cache.slice();
    cache = current ? items.map((t) => (t === current ? next : t)) : [...items, next];
    if (!write()) {
      cache = before;
      return failure('unknown', 'write');
    }
    log(`modelos: ${current ? 'editado' : 'criado'} (total=${cache.length}, campos=${countFields(next)}, destinatários=${next.to.length + next.cc.length + next.bcc.length})`);
    changed();
    return { ok: true, value: copy(next) };
  }

  function remove(id) {
    const items = load();
    if (readOnly) return failure('invalid', 'newer');
    const current = typeof id === 'string' && ID_RE.test(id) ? items.find((t) => t.id === id) : null;
    if (!current) return failure('not-found', 'gone');
    const before = cache.slice();
    cache = items.filter((t) => t !== current);
    if (!write()) {
      cache = before;
      return failure('unknown', 'write');
    }
    log(`modelos: excluído (total=${cache.length})`);
    changed();
    return { ok: true, value: true };
  }

  /** Inserir no editor: o modelo inteiro (o atual, não o que a tela guardou) e "usado agora" (gravado com espera). */
  function use(id) {
    const items = load();
    const current = typeof id === 'string' && ID_RE.test(id) ? items.find((t) => t.id === id) : null;
    if (!current) return failure('not-found', 'gone');
    if (!readOnly) {
      current.usedAt = Math.max(now(), (current.usedAt || 0) + 1);
      if (!useTimer) {
        useTimer = setTimeout(write, writeDelay);
        if (useTimer.unref) useTimer.unref();
      }
      changed();
    }
    return { ok: true, value: copy(current) };
  }

  /** Grava já o "usado agora" pendente (ao sair). */
  function flush() {
    if (useTimer) write();
  }

  return { list, save, remove, use, flush, rev: () => rev, count: () => load().length, nameKey, check };
}

const FIELD_RE = /\[[^[\]\n]{1,60}\]/g;
/** Quantos campos [entre colchetes] diferentes o modelo tem (só para o log). */
function countFields(t) {
  return new Set(`${t.subject}\n${t.body}`.match(FIELD_RE) || []).size;
}

module.exports = { createTemplates, nameKey, MAX_TEMPLATES, NAME_MAX, SUBJECT_MAX, BODY_MAX, RECIPIENTS_MAX, FIELD_RE };
