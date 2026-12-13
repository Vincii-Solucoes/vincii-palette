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

// Raiz das pastas do sistema do Gmail
const GMAIL_ROOT = /^\[(gmail|google mail)\]$/i;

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
 * entries: [{ path, name, delimiter, parent, parentPath, flags:Set, specialUse, subscribed, status, unreachable }]
 * namespace: client.namespace ({ prefix, delimiter }) ou null.
 * unreachable (posto pelo motor): o nome listado não volta igual no comando (mUTF-7 fora do padrão) — a pasta aparece,
 * mas não abre (noselect) e nunca vira especial.
 * Pasta \Noselect (mãe implícita, "[Gmail]") só aparece se tiver subpasta comum visível; a tela a mostra como título.
 * gmail (o servidor anuncia X-GM-EXT-1): o que mora em [Gmail]/[Google Mail] é do sistema. Fora do Gmail (pastas
 * "[Gmail]/…" trazidas por imapsync ou pelo Thunderbird para outro servidor) são pastas comuns.
 */
function buildFolderList(entries, namespace, { gmail = false } = {}) {
  const list = (entries || []).filter((e) => e && typeof e.path === 'string' && !flagSet(e).has('\\nonexistent'));
  // O caminho decodificado de uma unreachable é lixo ("P&D" → "P") e pode coincidir com o de uma pasta de verdade
  const byPath = new Map(list.filter((e) => !e.unreachable || isInbox(e.path)).map((e) => [e.path, e]));

  // 1. Especiais: SPECIAL-USE / detecção do imapflow, depois a nossa tabela de nomes (só na raiz ou dentro da INBOX).
  const special = new Map(); // path → tipo
  const taken = new Set();
  for (const e of list) {
    if (e.unreachable && !isInbox(e.path)) continue;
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
    if (special.has(e.path) || flagSet(e).has('\\noselect') || e.unreachable) continue;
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
    const unreachable = !!e.unreachable && !isInbox(e.path);
    const noselect = flags.has('\\noselect') || unreachable;
    // \NoInferiors (RFC 3501): não aceita subpasta; servidor sem delimitador também não
    const noinferiors = flags.has('\\noinferiors') || !e.delimiter;
    const status = e.status && typeof e.status === 'object' && !e.status.error ? e.status : null;
    // Nome que não volta igual: o decodificado é lixo ("P&D" → "P") — a tela mostra e identifica a pasta pelo listado
    const raw = unreachable && typeof e.pathAsListed === 'string' && e.pathAsListed ? e.pathAsListed : null;
    const rawParts = raw ? (e.delimiter ? raw.split(e.delimiter).filter((p) => p !== '') : [raw]) : null;
    // Do sistema sem ser especial: "Importante" (\Important, special-use da RFC 8457) e, no Gmail, o que mais morar em
    // [Gmail]/[Google Mail] — o Gmail recusa renomear, apagar e criar dentro (o prefixo é reservado)
    const top = e.delimiter ? String(e.path).split(e.delimiter)[0] : String(e.path);
    const system = !type && !isInbox(e.path) && (flags.has('\\important') || (gmail && top !== e.path && GMAIL_ROOT.test(top)));
    return {
      entry: e,
      // chave da árvore: a unreachable pelo nome listado, separada das outras (pode ter o mesmo texto de uma que abre)
      key: raw ? `\u0000cru\u0000${raw}` : e.path,
      raw,
      path: raw || e.path,
      name: type ? SPECIAL_NAMES[type] : rawParts ? String(rawParts[rawParts.length - 1] || raw) : String(e.name || parts[parts.length - 1] || e.path),
      parent: e.parentPath && byPath.has(e.parentPath) ? e.parentPath : null,
      delimiter: e.delimiter || null,
      special: type,
      unseen: !noselect && status ? count(status.unseen) : null,
      total: !noselect && status ? count(status.messages) : null,
      noselect,
      noinferiors,
      unreachable,
      system,
      // o imapflow só põe true (LSUB/SUBSCRIBED); ausente = não assinada
      subscribed: e.subscribed === true,
      parts,
      children: [],
    };
  });
  const nodeByPath = new Map(nodes.map((n) => [n.key, n]));
  // Pela forma listada (o pai de uma unreachable sai do nome cru: o decodificado perdeu até o delimitador)
  const nodeByListed = new Map();
  for (const n of nodes) if (typeof n.entry.pathAsListed === 'string' && !nodeByListed.has(n.entry.pathAsListed)) nodeByListed.set(n.entry.pathAsListed, n);
  const rawParent = (n) => {
    const cut = n.delimiter ? n.raw.lastIndexOf(n.delimiter) : -1;
    return cut > 0 ? nodeByListed.get(n.raw.slice(0, cut)) || null : null;
  };
  // Pai de exibição: a INBOX com prefixo de namespace ("INBOX.") não é pai — os filhos dela são raízes.
  const prefix = namespace && namespace.prefix ? String(namespace.prefix) : '';
  const roots = [];
  for (const n of nodes) {
    let parent = n.raw ? rawParent(n) : n.parent ? nodeByPath.get(n.parent) : null;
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

  // Pastas \Noselect sem nenhuma subpasta visível (ex.: "[Gmail]" quando todas as filhas são especiais) somem; a que
  // não abre por causa do nome (unreachable) fica, para o usuário saber que existe.
  const visible = out.filter(({ n }) => !n.noselect || n.unreachable || hasVisibleDescendant(n));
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
    noinferiors: n.noinferiors,
    unreachable: n.unreachable,
    subscribed: n.subscribed,
    ...(n.system ? { system: true } : {}),
  }));
}

/**
 * A pasta e tudo que mora dentro dela, numa lista de buildFolderList — da mais funda para a raiz (a ordem de apagar: o
 * Dovecot recusa apagar pasta com filhas). Pelo caminho e o delimitador de cada uma e, para o que o caminho não liga,
 * pela cadeia de pais de exibição: a filha cujo nome não volta igual pelo mUTF-7 (unreachable) tem o caminho cru
 * ("Or&AOc-amentos/P&D"), que não começa com o da mãe decodificado ("Orçamentos"). Inclui especiais e \Noselect de
 * dentro (quem chama decide o que fazer com elas).
 */
function subtreeOf(folders, path) {
  const root = String(path || '');
  if (!root) return [];
  const list = (folders || []).filter((f) => f && typeof f.path === 'string');
  const byPath = new Map();
  for (const f of list) if (!byPath.has(f.path)) byPath.set(f.path, f);
  const depthOf = (f) => {
    if (f.path === root) return 0;
    if (f.delimiter && f.path.startsWith(root + f.delimiter)) return f.path.slice(root.length + f.delimiter.length).split(f.delimiter).length;
    let parent = typeof f.parent === 'string' ? f.parent : null;
    for (let depth = 1; parent !== null && depth <= 64; depth++) {
      if (parent === root) return depth;
      const up = byPath.get(parent);
      parent = up && typeof up.parent === 'string' && up.parent !== parent ? up.parent : null;
    }
    return -1;
  };
  const out = [];
  for (const f of list) {
    const depth = depthOf(f);
    if (depth >= 0) out.push({ f, depth });
  }
  return out.sort((a, b) => b.depth - a.depth || (a.f.path < b.f.path ? -1 : a.f.path > b.f.path ? 1 : 0)).map((x) => x.f);
}

/**
 * Tem subpasta comum que aparece debaixo dela (selecionável ou que não abre pelo nome), em qualquer nível. As especiais
 * e o que mora nelas vão para o topo da lista, não contam.
 */
function hasVisibleDescendant(n) {
  return n.children.some((c) => !c.special && (!c.noselect || c.unreachable || hasVisibleDescendant(c)));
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

module.exports = { buildFolderList, findSpecial, personalPath, subtreeOf, fold, SPECIAL_NAMES, SPECIAL_ORDER, isInbox };
