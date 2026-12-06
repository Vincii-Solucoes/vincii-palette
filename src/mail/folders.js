'use strict';
// Pastas: tipo especial (SPECIAL-USE do servidor, ou nome conhecido), nome em português, nível na árvore e a ordem
// de exibição (Entrada, Rascunhos, Enviados, Arquivo, Spam, Lixeira, Todos os e-mails, Com estrela, depois as outras
// em árvore alfabética). Entrada: o resultado do client.list() do imapflow.

const SPECIAL_ORDER = ['inbox', 'drafts', 'sent', 'archive', 'junk', 'trash', 'all', 'flagged'];
const SPECIAL_NAMES = {
  inbox: 'Entrada',
  drafts: 'Rascunhos',
  sent: 'Enviados',
  archive: 'Arquivo',
  junk: 'Spam',
  trash: 'Lixeira',
  all: 'Todos os e-mails',
  flagged: 'Com estrela',
};
const FLAG_TO_SPECIAL = {
  '\\inbox': 'inbox',
  '\\sent': 'sent',
  '\\drafts': 'drafts',
  '\\trash': 'trash',
  '\\junk': 'junk',
  '\\archive': 'archive',
  '\\all': 'all',
  '\\flagged': 'flagged',
};

// Nomes comuns quando o servidor não tem SPECIAL-USE (comparados sem acento e sem caixa).
const NAME_TABLE = {
  sent: ['sent', 'enviados', 'enviadas', 'itens enviados', 'sent items', 'sent messages', 'sent mail', 'mensagens enviadas', 'elementos enviados'],
  trash: ['trash', 'lixeira', 'lixo', 'deleted items', 'deleted messages', 'deleted', 'itens excluidos', 'itens apagados', 'mensagens apagadas', 'mensagens excluidas'],
  drafts: ['drafts', 'draft', 'rascunhos', 'rascunho'],
  junk: ['junk', 'spam', 'lixo eletronico', 'bulk mail', 'junk e-mail', 'junk email', 'junk mail', 'lixo eletronico (spam)'],
  archive: ['archive', 'archives', 'arquivo', 'arquivos', 'arquivo morto'],
};
const fold = (s) =>
  String(s || '')
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .trim();
const NAME_INDEX = new Map();
for (const [special, names] of Object.entries(NAME_TABLE)) for (const n of names) NAME_INDEX.set(fold(n), special);

const collator = new Intl.Collator('pt-BR', { sensitivity: 'base', numeric: true });

const isInbox = (path) => String(path || '').toUpperCase() === 'INBOX';
const count = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);

function flagSet(entry) {
  const out = new Set();
  for (const f of entry.flags || []) out.add(String(f).toLowerCase());
  return out;
}

/** Partes do caminho relativas à raiz de exibição (sem o prefixo do namespace pessoal, ex.: "INBOX."). */
function displayParts(entry, namespace) {
  const delim = entry.delimiter || '';
  let path = String(entry.path || '');
  const prefix = namespace && namespace.prefix ? String(namespace.prefix) : '';
  if (prefix && !isInbox(path) && path.startsWith(prefix) && path.length > prefix.length) path = path.slice(prefix.length);
  return delim ? path.split(delim).filter((p) => p !== '') : [path];
}

/**
 * Monta a lista do contrato (§2 folders) a partir das entradas do LIST.
 * entries: [{ path, name, delimiter, parent, parentPath, flags:Set, specialUse, subscribed, status }]
 * namespace: client.namespace ({ prefix, delimiter }) ou null.
 */
function buildFolderList(entries, namespace) {
  const list = (entries || []).filter((e) => e && typeof e.path === 'string' && !flagSet(e).has('\\nonexistent'));
  const byPath = new Map(list.map((e) => [e.path, e]));

  // 1. Especiais: SPECIAL-USE / detecção do imapflow, depois a nossa tabela de nomes (só na raiz ou dentro da INBOX).
  const special = new Map(); // path → tipo
  const taken = new Set();
  for (const e of list) {
    let type = null;
    if (isInbox(e.path)) type = 'inbox';
    else if (e.specialUse) type = FLAG_TO_SPECIAL[String(e.specialUse).toLowerCase()] || null;
    else {
      const flags = flagSet(e);
      for (const [flag, t] of Object.entries(FLAG_TO_SPECIAL)) if (flags.has(flag)) type = t;
    }
    if (type && !taken.has(type)) {
      special.set(e.path, type);
      taken.add(type);
    }
  }
  const candidates = [];
  for (const e of list) {
    if (special.has(e.path) || flagSet(e).has('\\noselect')) continue;
    const parts = displayParts(e, namespace);
    const parentIsInbox = e.parentPath && isInbox(e.parentPath);
    if (parts.length > 1 && !parentIsInbox) continue;
    const type = NAME_INDEX.get(fold(e.name || parts[parts.length - 1]));
    if (type && !taken.has(type)) candidates.push({ e, type, depth: parts.length });
  }
  candidates.sort((a, b) => a.depth - b.depth || collator.compare(a.e.path, b.e.path));
  for (const { e, type } of candidates) {
    if (taken.has(type) || special.has(e.path)) continue;
    special.set(e.path, type);
    taken.add(type);
  }

  // 2. Árvore das pastas comuns (nível e pai relativos à raiz de exibição).
  const nodes = list.map((e) => {
    const parts = displayParts(e, namespace);
    const type = special.get(e.path) || null;
    const flags = flagSet(e);
    const noselect = flags.has('\\noselect');
    const status = e.status && typeof e.status === 'object' && !e.status.error ? e.status : null;
    return {
      entry: e,
      path: e.path,
      name: type ? SPECIAL_NAMES[type] : String(e.name || parts[parts.length - 1] || e.path),
      parent: e.parentPath && byPath.has(e.parentPath) ? e.parentPath : null,
      delimiter: e.delimiter || null,
      special: type,
      unseen: !noselect && status ? count(status.unseen) : null,
      total: !noselect && status ? count(status.messages) : null,
      noselect,
      subscribed: e.subscribed !== false,
      parts,
      children: [],
    };
  });
  const nodeByPath = new Map(nodes.map((n) => [n.path, n]));
  // Pai de exibição: a INBOX com prefixo de namespace ("INBOX.") não é pai — os filhos dela são raízes.
  const prefix = namespace && namespace.prefix ? String(namespace.prefix) : '';
  const roots = [];
  for (const n of nodes) {
    let parent = n.parent ? nodeByPath.get(n.parent) : null;
    if (parent && prefix && isInbox(parent.path) && n.path.startsWith(prefix)) parent = null;
    if (parent && parent !== n) parent.children.push(n);
    else roots.push(n);
    n.displayParent = parent && parent !== n ? parent : null;
  }

  const sortTree = (arr) => arr.sort((a, b) => collator.compare(a.name, b.name) || collator.compare(a.path, b.path));
  const out = [];
  const emit = (n, level) => {
    out.push({ n, level });
    // Especiais aninhadas (ex.: [Gmail]/Enviados) já foram listadas no topo.
    for (const c of sortTree(n.children.filter((c) => !c.special))) emit(c, level + 1);
  };
  // Especiais primeiro (nível 0), cada uma seguida das suas subpastas comuns.
  const specials = nodes.filter((n) => n.special).sort((a, b) => SPECIAL_ORDER.indexOf(a.special) - SPECIAL_ORDER.indexOf(b.special));
  for (const s of specials) emit(s, 0);
  // Depois as raízes comuns em ordem alfabética, com as subpastas logo abaixo.
  for (const r of sortTree(roots.filter((r) => !r.special))) emit(r, 0);

  // Pastas \Noselect sem nenhuma subpasta visível (ex.: "[Gmail]" quando todas as filhas são especiais) somem.
  const visible = out.filter(({ n }) => !n.noselect || hasSelectableDescendant(n));
  return visible.map(({ n, level }) => ({
    path: n.path,
    name: n.name,
    parent: n.special ? null : n.displayParent ? n.displayParent.path : null,
    delimiter: n.delimiter,
    level,
    special: n.special,
    unseen: n.unseen,
    total: n.total,
    noselect: n.noselect,
    subscribed: n.subscribed,
  }));
}

function hasSelectableDescendant(n) {
  return n.children.some((c) => (!c.noselect && !c.special) || hasSelectableDescendant(c));
}

/** Caminho da pasta especial (ou null) numa lista já montada por buildFolderList. */
function findSpecial(folders, type) {
  const hit = (folders || []).find((f) => f.special === type && !f.noselect);
  return hit ? hit.path : null;
}

/**
 * Caminho completo para criar uma pasta no namespace pessoal: prefixo + nome, com o delimitador do servidor.
 * cPanel/Courier (e muitas hospedagens brasileiras) só aceitam pastas dentro da Entrada: NAMESPACE (("INBOX." "."))
 * → 'INBOX.Arquivo'. Sem prefixo informado (servidor sem NAMESPACE), olha a lista: se todas as pastas além da Entrada
 * moram dentro dela ('INBOX.Sent', 'INBOX.Trash'…), o servidor é desse tipo. Dovecot padrão (prefixo '') → 'Arquivo'.
 * namespace: client.namespace ({ prefix, delimiter }) ou null; folders: saída de buildFolderList.
 */
function personalPath(namespace, folders, name) {
  const ns = namespace && typeof namespace === 'object' ? namespace : {};
  const others = (folders || []).filter((f) => f && typeof f.path === 'string' && !isInbox(f.path));
  const listed = others.find((f) => typeof f.delimiter === 'string' && f.delimiter);
  const delim = typeof ns.delimiter === 'string' && ns.delimiter ? ns.delimiter : listed ? listed.delimiter : '';
  let prefix = typeof ns.prefix === 'string' ? ns.prefix : '';
  if (!prefix && delim && others.length) {
    const inboxPrefix = `INBOX${delim}`.toUpperCase();
    if (others.every((f) => f.path.toUpperCase().startsWith(inboxPrefix))) prefix = others[0].path.slice(0, inboxPrefix.length);
  }
  if (prefix && delim && !prefix.endsWith(delim)) prefix += delim;
  return prefix + name;
}

module.exports = { buildFolderList, findSpecial, personalPath, SPECIAL_NAMES, SPECIAL_ORDER, isInbox };
