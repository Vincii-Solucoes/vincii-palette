'use strict';
// Tela de e-mail do Palette: uma por conta de e-mail, na WebContentsView da conta. Pastas, lista paginada (rolagem
// infinita), leitor com o corpo num iframe isolado (sanitize.js), editor sobreposto que sobrevive à troca de pasta,
// avisos de conexão (senha, certificado, sem rede) e modais próprios (não há alert/confirm no Palette). Fala com o
// main só pela API estreita do preload (window.mail); todo dado do e-mail entra na tela por textContent — HTML do
// e-mail só no srcdoc limpo do iframe.
const api = window.mail;
const Safe = MailSanitize;

// ---------- utilidades ----------

const $ = (selector, root = document) => root.querySelector(selector);
const el = (tag, attrs = {}, children = []) => {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value == null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (key === 'disabled' || key === 'hidden') node[key] = !!value;
    else node.setAttribute(key, value === true ? '' : value);
  }
  for (const child of [].concat(children)) if (child != null && child !== false) node.append(child);
  return node;
};

const svg = (inner, extra = '') => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"${extra}>${inner}</svg>`;
const STAR = '<path d="m12 2 3.1 6.3 6.9 1-5 4.9 1.2 6.8L12 17.8 5.8 21l1.2-6.8-5-4.9 6.9-1z"/>';
/** Ícones (texto fixo daqui, nunca dado do e-mail). */
const ICONS = {
  menu: svg('<path d="M4 6h16M4 12h16M4 18h16"/>'),
  search: svg('<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>'),
  close: svg('<path d="M18 6 6 18M6 6l12 12"/>'),
  gear: svg('<circle cx="12" cy="12" r="3.2"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>', ' stroke-width="1.8"'),
  pen: svg('<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>'),
  inbox: svg('<path d="M22 12h-6l-2 3h-4l-2-3H2"/><path d="M5.5 5.1 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.5-6.9A2 2 0 0 0 16.8 4H7.2a2 2 0 0 0-1.7 1.1z"/>'),
  send: svg('<path d="m22 2-7 20-4-9-9-4z"/><path d="M22 2 11 13"/>'),
  drafts: svg('<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/><path d="M9 13h6M9 17h4"/>'),
  trash: svg('<path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><path d="M10 11v6M14 11v6"/>'),
  junk: svg('<path d="M7.9 2h8.2L22 7.9v8.2L16.1 22H7.9L2 16.1V7.9z"/><path d="M12 8v4M12 16h.01"/>'),
  archive: svg('<rect x="2" y="3" width="20" height="5" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8"/><path d="M10 12h4"/>'),
  all: svg('<path d="m12 2 10 5-10 5L2 7z"/><path d="m2 17 10 5 10-5"/><path d="m2 12 10 5 10-5"/>'),
  star: svg(STAR),
  starFill: svg(STAR, ' fill="currentColor"'),
  folder: svg('<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>'),
  reply: svg('<path d="M9 17 4 12l5-5"/><path d="M20 18v-2a4 4 0 0 0-4-4H4"/>'),
  replyAll: svg('<path d="m7 17-5-5 5-5"/><path d="m12 17-5-5 5-5"/><path d="M22 18v-2a4 4 0 0 0-4-4H7"/>'),
  forward: svg('<path d="m15 17 5-5-5-5"/><path d="M4 18v-2a4 4 0 0 1 4-4h12"/>'),
  mail: svg('<rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="m3.5 7 8.5 6 8.5-6"/>'),
  mailOpen: svg('<path d="M21.2 8.4c.5.38.8.97.8 1.6v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V10a2 2 0 0 1 .8-1.6l8-6a2 2 0 0 1 2.4 0l8 6z"/><path d="m22 10-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 10"/>'),
  clip: svg('<path d="m21.4 11.1-9.2 9.2a6 6 0 0 1-8.5-8.5l9.2-9.2a4 4 0 0 1 5.7 5.7l-9.2 9.2a2 2 0 0 1-2.8-2.8l8.5-8.5"/>'),
  download: svg('<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/><path d="M12 15V3"/>'),
  external: svg('<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>'),
  back: svg('<path d="M19 12H5"/><path d="m12 19-7-7 7-7"/>'),
  refresh: svg('<path d="M21 12a9 9 0 1 1-2.6-6.4L21 8"/><path d="M21 3v5h-5"/>'),
  minimize: svg('<path d="M5 12h14"/>'),
  maximize: svg('<path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/>'),
  restore: svg('<path d="M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7"/>'),
  lock: svg('<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>'),
  wifiOff: svg('<path d="M2 2l20 20"/><path d="M8.5 16.5a5 5 0 0 1 7 0"/><path d="M2 8.8a15 15 0 0 1 4.2-2.7"/><path d="M10.7 5.1A15 15 0 0 1 22 8.8"/><path d="M5 12.9a10 10 0 0 1 5.2-2.7"/><path d="M16.8 10.7a10 10 0 0 1 2.2 2.2"/><path d="M12 20h.01"/>'),
  alert: svg('<circle cx="12" cy="12" r="10"/><path d="M12 8v4M12 16h.01"/>'),
  check: svg('<path d="M20 6 9 17l-5-5"/>'),
  image: svg('<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21"/>'),
  shield: svg('<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="M12 8v4M12 16h.01"/>'),
  more: svg('<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>'),
  // "Fixar ao lado" (1.7): alfinete
  pin: svg('<path d="M12 17v5"/><path d="M9 4h6l-1 6 3 3v4H7v-4l3-3z"/>'),
  plus: svg('<path d="M12 5v14M5 12h14"/>'),
  move: svg('<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/><path d="m13 10 3 3-3 3"/><path d="M8 13h8"/>'),
  file: svg('<path d="M13 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M13 2v7h7"/>'),
  tag: svg('<path d="M20.6 13.4 13.4 20.6a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8z"/><circle cx="7.5" cy="7.5" r="1.5"/>'),
  user: svg('<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>'),
  threads: svg('<path d="M14 9a2 2 0 0 1-2 2H6l-4 4V4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2z"/><path d="M18 9h2a2 2 0 0 1 2 2v11l-4-4h-6a2 2 0 0 1-2-2v-1"/>'),
  template: svg('<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 8h8M8 12h8M8 16h4"/>'),
  clock: svg('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'),
  chevLeft: svg('<path d="m15 18-6-6 6-6"/>'),
  chevRight: svg('<path d="m9 18 6-6-6-6"/>'),
};
const FOLDER_ICONS = { inbox: 'inbox', sent: 'send', drafts: 'drafts', trash: 'trash', junk: 'junk', archive: 'archive', all: 'all', flagged: 'star' };

const icon = (name, cls = '') => {
  const span = document.createElement('span');
  span.className = cls ? `ico ${cls}` : 'ico';
  span.setAttribute('aria-hidden', 'true');
  span.innerHTML = ICONS[name] || ''; // constante deste arquivo
  return span;
};
const setIcon = (node, name) => {
  if (node && node.dataset.icon !== name) {
    node.dataset.icon = name;
    node.replaceChildren(icon(name));
  }
};

const debounce = (fn, ms) => {
  let timer = null;
  const run = (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
  run.cancel = () => clearTimeout(timer);
  return run;
};

/**
 * Põe os nós na ordem pedida mexendo só no que mudou: recriar ou reinserir a linha sob o mouse entre o mousedown e o
 * mouseup perde o clique (lição da barra lateral, ver AGENTS.md).
 */
function reconcile(box, nodes) {
  let cursor = box.firstChild;
  for (const node of nodes) {
    if (node === cursor) {
      cursor = cursor.nextSibling;
      continue;
    }
    box.insertBefore(node, cursor);
  }
  while (cursor) {
    const next = cursor.nextSibling;
    cursor.remove();
    cursor = next;
  }
}

const plural = (n, one, many) => `${n.toLocaleString('pt-BR')} ${n === 1 ? one : many}`;
const formatSize = (bytes) => {
  const n = Number(bytes) || 0;
  if (n >= 1048576) return `${(n / 1048576).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} MB`;
  if (n >= 1024) return `${Math.round(n / 1024).toLocaleString('pt-BR')} KB`;
  return `${n} B`;
};

// Datas em pt-BR: lista (hoje = hora; este ano = "5 de dez."; antes = dd/mm/aaaa), leitor (completa) e citação
const DATE_TIME = new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit' });
const DATE_DAY = new Intl.DateTimeFormat('pt-BR', { day: 'numeric', month: 'short' });
const DATE_SHORT = new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric' });
const DATE_FULL = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'full', timeStyle: 'short' });
const DATE_QUOTE = new Intl.DateTimeFormat('pt-BR', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const toDate = (iso) => {
  if (!iso) return null;
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : date;
};
function listDate(iso) {
  const date = toDate(iso);
  if (!date) return '';
  const now = new Date();
  if (date.toDateString() === now.toDateString()) return DATE_TIME.format(date);
  if (date.getFullYear() === now.getFullYear()) return DATE_DAY.format(date);
  return DATE_SHORT.format(date);
}
const fullDate = (iso) => {
  const date = toDate(iso);
  return date ? DATE_FULL.format(date) : '';
};
const quoteDate = (iso) => {
  const date = toDate(iso);
  return date ? DATE_QUOTE.format(date) : 'data desconhecida';
};

const initials = (text) => {
  // só letras e números: "Ana · Trabalho" vira AT, não "A·"; palavras que começam com letra primeiro ("Remetente 120"
  // vira RE, não R1)
  const parts = String(text || '').split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  if (!parts.length) return '?';
  const words = parts.filter((p) => /^\p{L}/u.test(p));
  const use = words.length ? words : parts;
  const value = use.length === 1 ? Array.from(use[0]).slice(0, 2).join('') : Array.from(use[0])[0] + Array.from(use[1])[0];
  return value.toUpperCase();
};
/** Iniciais da conta como a barra lateral mostra (src/renderer/app.js): o mesmo avatar nos dois lugares. */
const accountInitials = (name) => {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  return (parts.length === 1 ? Array.from(parts[0]).slice(0, 2).join('') : Array.from(parts[0])[0] + Array.from(parts[parts.length - 1])[0]).toUpperCase();
};
/** Cor estável por remetente, da paleta de acentos (variáveis --c1…--c8 do mail.css). */
const colorVar = (key) => {
  let hash = 0;
  for (const ch of String(key || '').toLowerCase()) hash = (hash * 31 + ch.codePointAt(0)) >>> 0;
  return `var(--c${(hash % 8) + 1})`;
};

// ---------- endereços ----------

const lower = (text) => String(text || '').toLowerCase();
const addrLabel = (a) => (a ? a.name || a.address || '' : '');
const addrFull = (a) => (a ? (a.name && a.address ? `${a.name} <${a.address}>` : a.name || a.address || '') : '');
/** Endereço como se digita no campo: nome com caracteres especiais vai entre aspas. */
function addrInput(a) {
  if (!a || !a.address) return '';
  if (!a.name || lower(a.name) === lower(a.address)) return a.address;
  const name = /[",;<>@()[\]:\\]/.test(a.name) ? `"${a.name.replace(/["\\]/g, '')}"` : a.name;
  return `${name} <${a.address}>`;
}
const addrListInput = (list) => (list || []).map(addrInput).filter(Boolean).join(', ');

const EMAIL_RE = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[^\s@<>()[\]\\,;:".]{2,}$/;
const validEmail = (address) => address.length <= 254 && EMAIL_RE.test(address) && !/\.\.|@\.|\.@|^\./.test(address);

/** Separa por vírgula, ponto e vírgula ou quebra de linha, respeitando "aspas" e <colchetes>. */
function splitAddresses(text) {
  const parts = [];
  let current = '';
  let quoted = false;
  let angle = false;
  for (const ch of String(text || '')) {
    if (ch === '"') quoted = !quoted;
    else if (!quoted && ch === '<') angle = true;
    else if (!quoted && ch === '>') angle = false;
    if (!quoted && !angle && (ch === ',' || ch === ';' || ch === '\n')) {
      parts.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  parts.push(current);
  return parts.map((part) => part.trim()).filter(Boolean);
}

/** "Ana <ana@x.com>, bruno@y.com" → { list: [{ name, address }], invalid: ['…'] } (sem repetidos). */
function parseAddresses(text) {
  const list = [];
  const invalid = [];
  const seen = new Set();
  for (const token of splitAddresses(text)) {
    const match = /^(.*?)<\s*([^<>\s]+)\s*>$/.exec(token);
    let name = '';
    let address = token;
    if (match) {
      name = match[1].trim().replace(/^"(.*)"$/, '$1').trim();
      address = match[2];
    }
    address = address.replace(/^mailto:/i, '').trim();
    if (!validEmail(address)) {
      invalid.push(token);
      continue;
    }
    if (seen.has(lower(address))) continue;
    seen.add(lower(address));
    list.push({ name: name.slice(0, 200), address });
  }
  return { list, invalid };
}

// ---------- estado ----------

// stale: chegou 'changed' desta pasta durante a carga — a resposta em voo pode ser de antes; recarrega ao terminar.
// skippedHead: mensagens que o servidor se recusou a entregar na 1ª página (o motor pula); pages: as páginas seguintes
// ({ from = UID do cursor que a pediu, skipped }), para a recarga somar só as que ficam inteiras abaixo da página nova;
// emptyPages: páginas seguidas que não trouxeram nada (a rolagem automática para depois de AUTO_EMPTY_PAGES);
// uidValidity: da pasta, quando o motor diz (cursor de outra validade não continua a lista); cursorLost: havia mais
// antigas, mas o servidor não disse onde continuar; box (1.7): a caixa (servidor, porta e usuário) em que a lista foi
// lida — vai com a uidValidity no apagar de vez (o motor recusa com 'stale' se a pasta ou a caixa mudou)
// sel: a seleção múltipla (1.7) mora na lista — pasta, busca, filtro e Agendados trazem uma lista nova, e ela some junto
const freshSel = () => ({ uids: new Set(), base: new Set(), anchor: null, reselect: null, reloadAfterBatch: false });
const freshList = () => ({ messages: [], nextCursor: null, total: null, unseen: null, loading: false, loadingMore: false, refreshing: 0, moreWanted: false, error: null, moreError: null, search: null, stale: false, skippedHead: 0, pages: [], emptyPages: 0, uidValidity: null, box: null, cursorLost: false, canTag: null, tagKeywords: null, sel: freshSel() });
// Chave da caixa que o motor devolve (16 hex) e a UIDVALIDITY em texto
const BOX_RE = /^[0-9a-f]{16}$/;
const boxText = (v) => (typeof v === 'string' && BOX_RE.test(v) ? v : null);
/** { uidValidity, box } da lista à vista para o apagar de vez (os dois ou nenhum: o motor exige a caixa junto). */
const listGuard = (list) => (list && typeof list.uidValidity === 'string' && /^\d{1,20}$/.test(list.uidValidity) && boxText(list.box) ? { uidValidity: list.uidValidity, box: list.box } : {});
/** O par da mensagem aberta (o motor manda os dois com ela, 1.7); sem eles, o de quando ela foi aberta (fallback). */
const openGuardOf = (message, fallback) => {
  const own = listGuard(message);
  return own.box ? own : fallback;
};
const AUTO_EMPTY_PAGES = 3;
const skippedOf = (page) => (page && Number.isInteger(page.skipped) && page.skipped > 0 ? page.skipped : 0);
/** Cursor "<uidValidity>.<uid>" do motor → { v, uid } (ou null). */
const parseCursor = (c) => {
  const m = typeof c === 'string' ? /^(\d+)\.(\d+)$/.exec(c) : null;
  return m ? { v: m[1], uid: Number(m[2]) } : null;
};

const state = {
  info: null,
  conn: { state: 'connecting' },
  retryAt: 0,
  connectingVisible: false,
  folders: [],
  foldersLoaded: false,
  foldersError: null,
  foldersLoading: false,
  // Pastas que o servidor lista, mas diz que não existem ao abrir (nesta sessão da tela não abrem mais)
  refusedFolders: new Set(),
  // Não lidas da Entrada (evento 'unread'), para a Entrada provisória quando as pastas não vieram
  inboxUnseen: null,
  // O que a lista mostra: { kind: 'folder', path } (pasta do servidor). Visões que não são pasta (os agendados, na 1.6.0)
  // terão outro kind; só o currentFolder() lê isto — fora de uma pasta ele devolve null.
  view: { kind: 'folder', path: 'INBOX' },
  list: freshList(),
  // A linha escolhida; com a seleção múltipla ligada (1.7), só o cursor (onde o teclado está: nada abre)
  selectedUid: null,
  // Sobe a cada gesto de seleção e a cada mensagem aberta (os lotes da 1.7 não remarcam sozinhos depois de outro gesto)
  selEpoch: 0,
  openUid: null,
  // Pasta da mensagem aberta: a da lista, ou Enviados/Entrada num bloco da conversa que veio da pasta par (1.6.0)
  openFolder: null,
  // Conversa aberta no leitor (1.6.0; null com "Agrupar conversas" desligado ou fora de uma pasta que agrupa)
  conv: null,
  message: null,
  // { uidValidity, box } da mensagem aberta da pasta da lista (1.7; a conversa aberta é dessa pasta): os do motor quando
  // ela abriu (senão os da lista de quando foi aberta; {} sem os dois) — o apagar de vez pelo leitor leva estes, não os
  // da lista de agora
  openGuard: {},
  messageLoading: false,
  messageError: null,
  content: null, // corpo preparado (Safe.prepare) da mensagem aberta
  remoteImages: false,
  compose: null,
  modal: null,
  ready: false, // info() respondeu: eventos passam a valer na hora
  started: false, // primeira carga (pastas e lista) terminou
  pendingOpen: null, // "abrir" de notificação chegado antes disso
  menu: null, // popMenu aberto: { node, anchor, label, close, items }
  // Painel de pastas recolhido (1.7; settings.mailFoldersCollapsed do main): acima de 900 px vira a gaveta
  foldersCollapsed: false,
  // Larguras escolhidas nas divisórias (1.8; settings.mailPaneWidths do main), em px, ou null = a padrão
  paneWidths: { folders: null, list: null },
  // Leitura ampliada (1.8): lista e pastas fora da vista enquanto há uma mensagem aberta (não é gravado)
  readerWide: false,
  busyFolders: new Map(), // caminho → texto ("Apagando…") enquanto uma operação da pasta corre
  // Esvaziar a Lixeira ou o Spam (1.7): { path, kind, expect, maxUid, uidValidity, box, epoch, done, away } enquanto
  // corre (um por conta); away = as do escopo que esta tela tirou da pasta durante o esvaziamento (o "Desfazer")
  emptying: null,
  // Sobe quando a conta muda de caixa (servidor, porta ou usuário: o evento 'account' traz outra box) — o esvaziar
  // pendente, o "Continuar" e os "Desfazer" de antes não valem mais
  boxEpoch: 0,
  // As caixas que a conta deixou nesta tela (onBoxChanged): página que chega de uma delas (o pedido saiu antes de o
  // motor trocar de servidor) não entra na lista
  retiredBoxes: new Set(),
  // Agendados (1.6.0): contagem (do main: evento 'scheduled' e mail:info), a lista da visão { kind: 'scheduled' }, o
  // agendado escolhido e o aberto no leitor (com o texto)
  sched: { count: 0, failed: 0, list: [], loaded: false, loading: false, error: null, selected: null, open: null, openLoading: false, openError: null, busy: false },
};
const rows = new Map(); // chave do RowModel (texto) → linha da lista (refeita só no que mudou)
let listToken = 0;
let openToken = 0;

const isMac = () => (state.info ? state.info.platform === 'darwin' : /Mac/.test(navigator.platform));
// A que não abre pelo nome (unreachable) nunca é a pasta aberta (pode ter o mesmo texto de uma que abre)
const folderByPath = (path) => state.folders.find((f) => f.path === path && !f.unreachable) || null;
/** A pasta aberta ({ path, name, special… }), ou null quando a lista não mostra uma pasta do servidor. */
function currentFolder() {
  const view = state.view;
  if (!view || view.kind !== 'folder' || typeof view.path !== 'string') return null;
  const path = view.path;
  return folderByPath(path) || { path, name: path === 'INBOX' ? 'Entrada' : path, special: path === 'INBOX' ? 'inbox' : null };
}
const openPath = () => (currentFolder() || { path: null }).path;
const openName = () => {
  const f = currentFolder();
  return (f && (f.name || f.path)) || '';
};
const inboxPath = () => (state.folders.find((f) => f.special === 'inbox') || { path: 'INBOX' }).path;
const special = () => (currentFolder() || { special: null }).special || null;
const outgoingFolder = () => special() === 'sent' || special() === 'drafts';
const findMessage = (uid) => state.list.messages.find((m) => m.uid === uid) || null;
const ownAddress = () => lower(state.info && state.info.email);
// Conversas (1.6.0): "Agrupar conversas" (configuração do app, padrão ligado); Rascunhos e Spam nunca agrupam
const conversationsOn = () => !(state.info && state.info.conversations === false);
const groupable = () => !['drafts', 'junk'].includes(special()) && !!currentFolder();
const groupingHere = () => conversationsOn() && groupable();

/** Chamada ao motor pelo main: devolve o valor ou lança um erro com code/message em pt-BR. */
async function call(method, params = {}) {
  let result;
  try {
    result = await api.call(method, params);
  } catch {
    result = null;
  }
  if (result && result.ok) return result.value;
  const error = (result && result.error) || {};
  const err = new Error(typeof error.message === 'string' && error.message ? error.message : 'Algo deu errado. Tente de novo.');
  err.code = typeof error.code === 'string' ? error.code : 'unknown';
  err.detail = error.detail || null;
  // Esvaziar (1.7): a fatia que parou no meio diz quantas já tinha tirado
  if (Number.isInteger(error.deleted) && error.deleted > 0) err.deleted = error.deleted;
  throw err;
}

// ---------- avisos (toasts) ----------

/**
 * Aviso rápido. sticky = fica até o usuário fechar (no X): para o que ele precisa ver mesmo tendo saído de perto
 * (envio com destinatário recusado, cópia em Enviados não gravada, senha do SMTP recusada). Até 3 passageiros e 3
 * fixos: o mais antigo de cada tipo sai primeiro. → função que tira o aviso (o fixo que ficou velho sai sozinho).
 * text: texto, ou lista de textos e nós (nome de pasta ou de pessoa vai num <bdi>, isolado da frase).
 * action: { label, run } = botão no aviso ("Desfazer"); o aviso sai ao clicar e fica mais tempo na tela.
 * undo (1.7): o botão é o "Desfazer" de um mover — o ⌘Z/Ctrl+Z (lastUndo) aciona o último ainda à vista.
 */
function toast(text, { error = false, sticky = false, action = null, undo = false } = {}) {
  const box = $('#toasts');
  const parts = Array.isArray(text) ? text.filter((p) => p != null && p !== false) : [String(text == null ? '' : text)];
  const node = el('div', { class: `toast${error ? ' error' : ''}${sticky ? ' sticky' : ''}`, role: error ? 'alert' : 'status' }, [icon(error ? 'alert' : 'check'), el('span', { class: 'toast-text' }, parts)]);
  const dismiss = () => {
    if (node.classList.contains('leaving')) return;
    node.classList.add('leaving');
    setTimeout(() => node.remove(), 250);
  };
  if (action && typeof action.run === 'function') {
    let done = false;
    const button = el('button', {
      class: 'toast-action',
      type: 'button',
      text: String(action.label || 'Desfazer'),
      onclick: () => {
        if (done) return;
        done = true;
        dismiss();
        action.run();
      },
    });
    node.append(button);
    if (undo) undoToasts.push({ node, button });
  }
  if (sticky) node.append(el('button', { class: 'toast-x', type: 'button', title: 'Fechar', 'aria-label': 'Fechar aviso', onclick: dismiss }, [icon('close')]));
  box.append(node);
  // O progresso de um lote (1.7) não conta: ele sai sozinho no fim do lote
  const alive = Array.from(box.children).filter((n) => !n.classList.contains('leaving') && !n.classList.contains('progress'));
  const kind = alive.filter((n) => n.classList.contains('sticky') === sticky);
  while (kind.length > 3) kind.shift().remove();
  if (!sticky) setTimeout(dismiss, action ? 8000 : error ? 7000 : 3500);
  dismiss.node = node; // o "Continuar" do esvaziar sai do aviso quando a conta muda de caixa (onBoxChanged)
  return dismiss;
}
const toastError = (prefix, err) => toast(`${prefix}: ${err && err.message ? err.message : 'erro desconhecido'}`, { error: true });

/**
 * Progresso de um lote da seleção (1.7): aparece só depois de `delay` ms e só se alguém pôs um texto (lote rápido, ou de
 * um pedaço só, não pisca) e fica até o fim (sem tempo nem X). set(texto, feitas, total) atualiza no lugar: "Arquivando
 * 640 mensagens… 200 de 640"; o número vai num span aria-hidden (o leitor de tela ouve o começo, e o fim pelo aviso
 * final). close() tira. Não conta no limite de 3 avisos.
 */
function progressToast(delay = 600) {
  let node = null;
  let closed = false;
  let due = false;
  let last = null;
  const paint = () => {
    const [label, done, total] = last;
    const text = $('.toast-text', node);
    const count = total ? `${done.toLocaleString('pt-BR')} de ${total.toLocaleString('pt-BR')}` : '';
    if (text.dataset.label !== label) {
      text.dataset.label = label;
      text.replaceChildren(document.createTextNode(`${label} `), el('span', { class: 'toast-count', 'aria-hidden': 'true', text: count }));
    } else $('.toast-count', text).textContent = count;
  };
  const show = () => {
    if (closed || !due || !last) return;
    if (!node) {
      node = el('div', { class: 'toast progress', role: 'status' }, [el('span', { class: 'spinner small', 'aria-hidden': 'true' }), el('span', { class: 'toast-text' })]);
      $('#toasts').append(node);
    }
    paint();
  };
  const timer = setTimeout(() => {
    due = true;
    show();
  }, delay);
  return {
    set(label, done = 0, total = 0) {
      last = [String(label), done, total];
      show();
    },
    close() {
      closed = true;
      clearTimeout(timer);
      if (node) node.remove();
      node = null;
    },
  };
}

// "Desfazer" de mover à vista (1.7), do mais antigo ao mais novo. O ⌘Z/Ctrl+Z segue o aviso: aciona o último que ainda
// está na tela; quando ele sai (tempo, clique, empurrado pelo 4º aviso), vale o anterior, e sem nenhum, nada
const undoToasts = [];
function lastUndo() {
  for (let i = undoToasts.length - 1; i >= 0; i--) {
    const { node } = undoToasts[i];
    if (!node.isConnected || node.classList.contains('leaving')) undoToasts.splice(i, 1);
  }
  return undoToasts.length ? undoToasts[undoToasts.length - 1] : null;
}

// ---------- menu flutuante (popMenu) ----------

let menuClosed = { anchor: null, at: 0 }; // o mousedown no próprio botão fecha; o clique logo depois não reabre

/**
 * Menu da própria página (role=menu), aberto por um botão "…", pelo botão direito ou por Shift+F10 — não é o menu
 * nativo: nenhum texto vai ao main e o smoke consegue dirigi-lo. Setas, Home/End e a inicial andam; Enter/espaço
 * escolhem; Esc e Tab fecham e devolvem o foco a quem abriu; clicar fora, rolar, redimensionar ou a janela perder o
 * foco fecham. items: [{ label, detail?, danger?, disabled?, run }] ou '-' (separador); detail (nome de pasta, de
 * pessoa…) vai num <bdi>. at: { x, y } para abrir no ponto do clique (botão direito); sem ele, embaixo do anchor.
 * Etiquetas (1.6.0): checked (true/false) = role=menuitemcheckbox com aria-checked (radio: menuitemradio, uma escolha
 * só); 'mixed' (1.7: só algumas das mensagens têm) = aria-checked="mixed" com um traço, e escolher marca (run(true));
 * tone (1..8) = bolinha da cor;
 * keepOpen = escolher não fecha (marca/desmarca no lugar); title = dica do item. onClose roda ao fechar.
 * → função que fecha (ou null se não abriu).
 */
/**
 * Devolve o foco a quem abriu o menu. A barra do leitor pode ter sido refeita com o menu aberto (uma recarga mudou a
 * conversa): o botão novo com a mesma ação (ou o mesmo id) recebe o foco no lugar do que saiu da página.
 */
function focusAnchor(anchor) {
  if (!anchor) return;
  if (anchor.isConnected) {
    anchor.focus();
    return;
  }
  let twin = null;
  if (anchor.id) twin = document.getElementById(anchor.id);
  else if (anchor.dataset && anchor.dataset.action) {
    const bar = anchor.closest('[id]');
    twin = document.querySelector(`#${bar && bar.id ? bar.id : 'reader-actions'} [data-action="${anchor.dataset.action}"]`);
  }
  if (twin) twin.focus();
}

function popMenu(anchor, items, { label = 'Ações', at = null, onClose = null } = {}) {
  if (anchor && menuClosed.anchor === anchor && Date.now() - menuClosed.at < 300) return null;
  closeMenu();
  const entries = (Array.isArray(items) ? items : []).filter((item) => item === '-' || (item && typeof item.label === 'string' && typeof item.run === 'function'));
  if (!entries.some((item) => item !== '-')) return null;
  const node = el('div', { class: 'popmenu', role: 'menu', 'aria-label': label });
  const buttons = [];
  let active = -1;
  const enabled = (i) => buttons[i] && buttons[i].getAttribute('aria-disabled') !== 'true';
  const focusAt = (i) => {
    if (!buttons[i]) return;
    active = i;
    buttons[i].focus();
  };
  const step = (from, delta) => {
    for (let n = 1; n <= buttons.length; n++) {
      const i = (((from + delta * n) % buttons.length) + buttons.length) % buttons.length;
      if (enabled(i)) return i;
    }
    return -1;
  };
  const close = ({ restore = true } = {}) => {
    if (!state.menu || state.menu.node !== node) return;
    state.menu = null;
    document.removeEventListener('mousedown', onOutside, true);
    document.removeEventListener('scroll', onScroll, true);
    window.removeEventListener('resize', onDismiss);
    window.removeEventListener('blur', onDismiss);
    node.remove();
    if (restore) focusAnchor(anchor);
    if (typeof onClose === 'function') onClose();
  };
  const choose = (item, button) => {
    if (!item || button.getAttribute('aria-disabled') === 'true') return;
    if (item.keepOpen && (typeof item.checked === 'boolean' || item.checked === 'mixed')) {
      item.checked = item.checked !== true; // a mista vira marcada (põe em todas)
      button.setAttribute('aria-checked', item.checked ? 'true' : 'false');
      item.run(item.checked);
      return;
    }
    close(); // o foco volta ao anchor antes: um modal aberto pelo item devolve o foco para ele ao fechar
    item.run();
  };
  for (const item of entries) {
    if (item === '-') {
      node.append(el('div', { class: 'popmenu-sep', role: 'separator' }));
      continue;
    }
    const checkable = typeof item.checked === 'boolean' || item.checked === 'mixed';
    const dot = Number.isInteger(item.tone) ? el('span', { class: 'popmenu-dot', 'aria-hidden': 'true' }) : null;
    if (dot) dot.style.setProperty('--c', toneVar(item.tone));
    const button = el('button', {
      class: `popmenu-item${item.danger ? ' danger' : ''}${checkable ? ' check' : ''}`,
      type: 'button',
      role: checkable ? (item.radio ? 'menuitemradio' : 'menuitemcheckbox') : 'menuitem',
      tabindex: '-1',
      title: item.title || null,
      'aria-checked': checkable ? (item.checked === 'mixed' ? 'mixed' : item.checked ? 'true' : 'false') : null,
      'aria-disabled': item.disabled ? 'true' : null,
    }, [checkable ? icon('check', 'popmenu-check') : null, dot, el(item.bdi ? 'bdi' : 'span', { class: 'lbl', text: item.label }), item.detail ? el('bdi', { class: 'detail', text: String(item.detail) }) : null]);
    button.addEventListener('click', (event) => {
      event.preventDefault();
      choose(item, button);
    });
    button.addEventListener('mousemove', () => {
      const i = buttons.indexOf(button);
      if (i !== active && enabled(i)) focusAt(i);
    });
    buttons.push(button);
    node.append(button);
  }
  node.addEventListener('keydown', (event) => {
    // As teclas do menu não chegam ao atalho da lista (Delete, letras…)
    event.stopPropagation();
    const key = event.key;
    if (key === 'Escape') {
      event.preventDefault();
      close();
    } else if (key === 'Tab') {
      event.preventDefault();
      close();
    } else if (key === 'ArrowDown' || key === 'ArrowUp') {
      event.preventDefault();
      const i = step(active < 0 ? (key === 'ArrowDown' ? -1 : 0) : active, key === 'ArrowDown' ? 1 : -1);
      if (i >= 0) focusAt(i);
    } else if (key === 'Home' || key === 'End') {
      event.preventDefault();
      const i = step(key === 'Home' ? -1 : 0, key === 'Home' ? 1 : -1);
      if (i >= 0) focusAt(i);
    } else if (key === 'Enter' || key === ' ') {
      event.preventDefault();
      const button = buttons[active];
      if (button) choose(entries.filter((x) => x !== '-')[active], button);
    } else if (key.length === 1 && /\p{L}|\p{N}/u.test(key) && !event.metaKey && !event.ctrlKey && !event.altKey) {
      const ch = key.toLocaleLowerCase('pt-BR');
      const order = buttons.map((_, n) => (active + 1 + n) % buttons.length);
      const i = order.find((n) => enabled(n) && buttons[n].textContent.trim().toLocaleLowerCase('pt-BR').startsWith(ch));
      if (i != null) focusAt(i);
    }
  });
  const onOutside = (event) => {
    if (node.contains(event.target)) return;
    if (anchor && anchor.contains(event.target)) menuClosed = { anchor, at: Date.now() };
    close({ restore: false });
  };
  const onScroll = (event) => {
    if (!node.contains(event.target)) close({ restore: false });
  };
  const onDismiss = () => close({ restore: false });
  document.body.append(node);
  // Posição: no ponto do clique ou embaixo do anchor; vira para cima/para a esquerda se não couber
  const box = node.getBoundingClientRect();
  const rect = at && Number.isFinite(at.x) && Number.isFinite(at.y) ? { left: at.x, right: at.x, top: at.y, bottom: at.y } : anchor ? anchor.getBoundingClientRect() : { left: 8, right: 8, top: 8, bottom: 8 };
  const maxX = Math.max(8, window.innerWidth - box.width - 8);
  const maxY = Math.max(8, window.innerHeight - box.height - 8);
  let left = at ? rect.left : rect.right - box.width;
  if (left < 8) left = rect.left;
  let top = rect.bottom + 4;
  if (top > maxY) top = rect.top - box.height - 4;
  node.style.left = `${Math.round(Math.min(maxX, Math.max(8, left)))}px`;
  node.style.top = `${Math.round(Math.min(maxY, Math.max(8, top)))}px`;
  state.menu = { node, anchor, label, close, items: entries.filter((x) => x !== '-').map((x) => x.label) };
  document.addEventListener('mousedown', onOutside, true);
  document.addEventListener('scroll', onScroll, true);
  window.addEventListener('resize', onDismiss);
  window.addEventListener('blur', onDismiss);
  const first = step(-1, 1);
  if (first >= 0) focusAt(first);
  else node.focus();
  return close;
}

function closeMenu(options) {
  if (state.menu) state.menu.close(options);
}

// ---------- seletor de pasta ----------

const foldText = (text) => String(text || '').normalize('NFD').replace(/\p{M}+/gu, '').toLocaleLowerCase('pt-BR');

/**
 * Escolher uma pasta ("Mover para…", "Dentro de…"): modal com "Filtrar pastas" e a árvore numa role=listbox. Ficam de
 * fora as que não abrem (\Noselect, nome fora do padrão, recusadas nesta sessão) e as de exclude (por padrão, a pasta
 * aberta); um grupo ou uma pasta de fora que tem filhas escolhíveis aparece como título, para a árvore fazer sentido.
 * Setas andam, Enter escolhe, Esc cancela. Nomes por textContent, isolados (bidi). → Promise com o caminho ou null;
 * com create, o botão "Nova pasta…" devolve { create: true, name } (o "Mover para…" cria e já move).
 */
function pickFolder({ title = 'Mover para…', text = '', exclude = [openPath()], okHint = '', create = false } = {}) {
  return new Promise((resolve) => {
    const skip = new Set((Array.isArray(exclude) ? exclude : [exclude]).filter((p) => typeof p === 'string'));
    const folders = state.folders.filter((f) => f && typeof f.path === 'string' && !f.unreachable);
    const usable = (f) => !f.noselect && !state.refusedFolders.has(f.path) && !skip.has(f.path);
    const levelOf = (f) => Math.max(0, Math.min(8, Number(f.level) || 0));
    // Título (sem escolher) para quem não pode ser escolhido mas tem alguma filha que pode, logo abaixo na árvore
    const withChild = new Set();
    folders.forEach((f, i) => {
      for (let j = i + 1; j < folders.length && levelOf(folders[j]) > levelOf(f); j++) {
        if (usable(folders[j])) {
          withChild.add(f);
          break;
        }
      }
    });
    const filter = el('input', {
      id: 'folder-filter',
      class: 'input',
      type: 'search',
      placeholder: 'Filtrar pastas',
      'aria-label': 'Filtrar pastas',
      autocomplete: 'off',
      spellcheck: 'false',
      maxlength: '100',
      role: 'combobox',
      'aria-expanded': 'true',
      'aria-controls': 'folder-pick-list',
      'aria-autocomplete': 'list',
    });
    const listbox = el('div', { id: 'folder-pick-list', class: 'fpick-list', role: 'listbox', 'aria-label': 'Pastas' });
    let options = [];
    let active = -1;
    const setActive = (i, { scroll = true } = {}) => {
      if (options[active]) {
        options[active].classList.remove('active');
        options[active].setAttribute('aria-selected', 'false');
      }
      active = options[i] ? i : -1;
      if (active < 0) {
        filter.removeAttribute('aria-activedescendant');
        return;
      }
      options[active].classList.add('active');
      options[active].setAttribute('aria-selected', 'true');
      filter.setAttribute('aria-activedescendant', options[active].id);
      if (scroll) options[active].scrollIntoView({ block: 'nearest' });
    };
    const optionNode = (f, flat) => {
      const node = el('div', { class: 'fpick-opt', role: 'option', id: `fpick-${options.length}`, 'data-path': f.path, 'aria-selected': 'false', title: f.path }, [
        icon(FOLDER_ICONS[f.special] || 'folder'),
        el('span', { class: 'name', text: f.name || f.path }),
        flat && levelOf(f) > 0 ? el('bdi', { class: 'detail', text: f.path }) : null,
      ]);
      node.style.setProperty('--level', String(flat ? 0 : levelOf(f)));
      const index = options.length;
      node.addEventListener('mousemove', () => {
        if (active !== index) setActive(index, { scroll: false });
      });
      node.addEventListener('click', () => closeModal(f.path));
      options.push(node);
      return node;
    };
    const render = () => {
      const query = filter.value.trim();
      const q = foldText(query);
      options = [];
      active = -1;
      const nodes = [];
      if (!q) {
        for (const f of folders) {
          if (usable(f)) nodes.push(optionNode(f, false));
          else if (withChild.has(f)) {
            const head = el('div', { class: 'fpick-head', 'aria-hidden': 'true' }, [icon(FOLDER_ICONS[f.special] || 'folder'), el('span', { class: 'name', text: f.name || f.path })]);
            head.style.setProperty('--level', String(levelOf(f)));
            nodes.push(head);
          }
        }
      } else {
        for (const f of folders) if (usable(f) && (foldText(f.name).includes(q) || foldText(f.path).includes(q))) nodes.push(optionNode(f, true));
      }
      if (!options.length) {
        nodes.length = 0;
        if (q) nodes.push(el('p', { class: 'fpick-empty' }, ['Nenhuma pasta com “', el('bdi', { text: query }), '”.']));
        else nodes.push(el('p', { class: 'fpick-empty', text: state.foldersLoaded ? 'Nenhuma outra pasta.' : 'As pastas ainda não carregaram.' }));
      }
      listbox.replaceChildren(...nodes);
      if (options.length) setActive(0);
      else setActive(-1);
    };
    filter.addEventListener('input', render);
    filter.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        if (options.length) setActive(active < 0 ? 0 : Math.max(0, Math.min(options.length - 1, active + (event.key === 'ArrowDown' ? 1 : -1))));
      } else if (event.key === 'PageDown' || event.key === 'PageUp') {
        event.preventDefault();
        if (options.length) setActive(Math.max(0, Math.min(options.length - 1, (active < 0 ? 0 : active) + (event.key === 'PageDown' ? 8 : -8))));
      } else if (event.key === 'Enter') {
        event.preventDefault();
        if (options[active]) closeModal(options[active].dataset.path);
      }
    });
    const card = el('div', { class: 'modal fpick', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'modal-title' }, [
      el('h2', { id: 'modal-title', text: title }),
      text && el('p', { class: 'modal-text', text }),
      filter,
      listbox,
      okHint && el('p', { class: 'modal-hint', text: okHint }),
      el('div', { class: 'modal-actions' }, [
        // "Nova pasta…": fecha o seletor e devolve { create, name } (o filtro digitado vira o nome sugerido)
        create && el('button', { id: 'fpick-new', class: 'btn ghost fpick-new', type: 'button', text: 'Nova pasta…', onclick: () => closeModal({ create: true, name: filter.value.trim() }) }),
        el('button', { id: 'fpick-cancel', class: 'btn ghost', type: 'button', text: 'Cancelar', onclick: () => closeModal(null) }),
      ]),
    ]);
    render();
    const done = (value) => {
      if (typeof value === 'string') return resolve(value);
      if (create && value && typeof value === 'object' && value.create === true) return resolve({ create: true, name: typeof value.name === 'string' ? value.name : '' });
      return resolve(null);
    };
    showModal('folder-picker', card, { resolve: done, initialFocus: '#folder-filter' });
    // As pastas (e as mensagens que vão para elas) são da caixa de agora: a troca de caixa fecha o seletor (onBoxChanged)
    folderModals.set(state.modal, null);
  });
}

// ---------- modais próprios ----------

function closeModal(result = false) {
  const modal = state.modal;
  if (!modal) return;
  state.modal = null;
  $('#modal-root').replaceChildren();
  if (modal.resolve) modal.resolve(result);
  const back = typeof modal.restoreFocus === 'function' ? modal.restoreFocus() : modal.restoreFocus;
  if (back && back.isConnected) back.focus();
}

// Modais com conteúdo que a pessoa escreveu ou escolheu (modelo, assinatura com imagem/HTML, pasta, etiquetas): o clique
// num aviso ou o "Desfazer" de um toast não os fecham calados
const GUARDED_MODALS = new Set(['identity', 'templates', 'template-save', 'folder-create', 'folder-rename', 'folder-delete', 'tags']);

function markModalDirty() {
  if (state.modal) state.modal.dirty = true;
}

/** Fecha o modal aberto se nada foi mexido nele (ou se ele não guarda conteúdo) → true; o que tem conteúdo fica → false. */
function closeModalIfClean() {
  const modal = state.modal;
  if (!modal) return true;
  if (modal.dirty && GUARDED_MODALS.has(modal.kind)) return false;
  closeModal(false);
  return true;
}

/** restoreFocus: quem recebe o foco ao fechar (elemento ou função que o devolve); sem ele, quem tinha o foco antes. */
function showModal(kind, card, { resolve = null, initialFocus = null, restoreFocus = null } = {}) {
  closeMenu({ restore: false });
  closeModal(false);
  const backdrop = el('div', { class: 'modal-backdrop' }, [card]);
  backdrop.addEventListener('mousedown', (event) => {
    if (event.target === backdrop) closeModal(false);
  });
  // Qualquer digitação ou escolha no modal o marca como mexido (os de conteúdo não fecham sozinhos: closeModalIfClean)
  backdrop.addEventListener('input', markModalDirty);
  backdrop.addEventListener('change', markModalDirty);
  state.modal = { kind, resolve, restoreFocus: restoreFocus || document.activeElement, dirty: false };
  $('#modal-root').replaceChildren(backdrop);
  (initialFocus ? $(initialFocus, card) : card.querySelector('input, textarea, button'))?.focus();
}

/**
 * Confirmação: resolve true (OK) ou false (Cancelar, Esc, clique fora). Destrutiva começa no Cancelar (cancelFirst: a
 * que não é destrutiva também, quando o OK por reflexo faria mal — "Enviar mesmo assim" com campos do modelo vazios).
 * title e text: texto, ou lista de textos e nós (nome de pasta num <bdi>).
 */
function confirmModal({ title, text, detail = '', okLabel = 'OK', cancelLabel = 'Cancelar', danger = false, cancelFirst = false }) {
  return new Promise((resolve) => {
    const card = el('div', { class: 'modal', role: 'alertdialog', 'aria-modal': 'true', 'aria-labelledby': 'modal-title' }, [
      el('h2', { id: 'modal-title' }, [].concat(title)),
      text && el('p', { class: 'modal-text' }, [].concat(text)),
      detail && el('p', { class: 'modal-detail', text: detail }),
      el('div', { class: 'modal-actions' }, [
        el('button', { id: 'confirm-cancel', class: 'btn ghost', type: 'button', text: cancelLabel, onclick: () => closeModal(false) }),
        el('button', { id: 'confirm-ok', class: danger ? 'btn danger' : 'btn primary', type: 'button', text: okLabel, onclick: () => closeModal(true) }),
      ]),
    ]);
    showModal('confirm', card, { resolve, initialFocus: danger || cancelFirst ? '#confirm-cancel' : '#confirm-ok' });
  });
}

const SIG_KINDS = [
  { kind: 'text', label: 'Só texto' },
  { kind: 'image', label: 'Texto e imagem' },
  { kind: 'html', label: 'HTML importado' },
];
const SIG_LABELS = { text: 'Assinatura', image: 'Texto (acima da imagem)', html: 'Versão em texto (para quem não vê HTML)' };

/**
 * "Nome e assinatura": nome do remetente e a assinatura — só texto, texto e imagem de rodapé, ou HTML importado (1.6.0).
 * Os arquivos são escolhidos pelo main (a tela recebe só um token e o que mostrar); a prévia vem do motor, com o mesmo
 * código do envio, e é mostrada pela mesma limpeza e o mesmo iframe do corpo do e-mail. Nada é gravado antes do Salvar.
 */
function identityModal() {
  const info = state.info;
  if (!info) return;
  const current = richSig();
  const ms = {
    kind: current ? current.kind : 'text',
    image: current && current.kind === 'image' ? { name: current.source || 'imagem', width: current.imageWidth, height: current.imageHeight, bytes: current.bytes, thumb: null } : null,
    imageToken: null,
    imported: current && current.kind === 'html' ? { source: current.source || 'assinatura.htm', images: current.images, bytes: current.htmlBytes, notes: [] } : null,
    importToken: null,
    busy: false,
    saving: false,
    seq: 0,
    timer: null,
  };
  const name = el('input', { id: 'identity-name', class: 'input', type: 'text', maxlength: '100', autocomplete: 'off', spellcheck: 'false', placeholder: 'Ex.: Ana Souza' });
  name.value = info.displayName || '';
  const signature = el('textarea', { id: 'identity-signature', class: 'input', rows: '4', maxlength: '2000', spellcheck: 'true', placeholder: 'Ex.: Ana Souza · Financeiro · (11) 5555-0000' });
  signature.value = info.signature || '';
  const sigLabel = el('span', { text: SIG_LABELS[ms.kind] });
  const width = el('input', { id: 'identity-sig-width', class: 'input', type: 'number', min: '40', max: '800', step: '1', inputmode: 'numeric' });
  width.value = current && current.kind === 'image' && current.width ? String(current.width) : '';
  const alt = el('input', { id: 'identity-sig-alt', class: 'input', type: 'text', maxlength: '300', autocomplete: 'off', spellcheck: 'true' });
  alt.value = current && current.kind === 'image' ? current.alt || '' : '';
  const link = el('input', { id: 'identity-sig-link', class: 'input', type: 'url', maxlength: '2000', autocomplete: 'off', spellcheck: 'false', placeholder: 'https://' });
  link.value = current && current.kind === 'image' ? current.link || '' : '';
  const error = el('p', { class: 'modal-error', role: 'alert', hidden: true });
  const setError = (text) => {
    error.textContent = text || '';
    error.hidden = !text;
  };

  // Tipo: botões segmentados (role=radio; setas trocam)
  const seg = el('div', { id: 'identity-kind', class: 'seg', role: 'radiogroup', 'aria-label': 'Tipo de assinatura' });
  for (const k of SIG_KINDS) {
    seg.append(el('button', { id: `identity-kind-${k.kind}`, class: 'seg-opt', type: 'button', role: 'radio', 'data-kind': k.kind, text: k.label, onclick: () => setKind(k.kind) }));
  }
  seg.addEventListener('keydown', (event) => {
    if (ms.busy) return;
    const order = SIG_KINDS.map((k) => k.kind);
    const at = order.indexOf(ms.kind);
    const next = { ArrowRight: at + 1, ArrowDown: at + 1, ArrowLeft: at - 1, ArrowUp: at - 1, Home: 0, End: order.length - 1 }[event.key];
    if (next == null) return;
    event.preventDefault();
    setKind(order[(next + order.length) % order.length]);
    $(`#identity-kind-${ms.kind}`, card).focus();
  });

  const imageBox = el('div', { id: 'identity-image', class: 'sig-pick' });
  const htmlBox = el('div', { id: 'identity-html', class: 'sig-pick' });
  const notes = el('div', { id: 'identity-notes', class: 'sig-notes', role: 'status' });
  const imagePanel = el('div', { id: 'identity-panel-image', class: 'sig-panel' }, [
    imageBox,
    el('div', { class: 'sig-row' }, [
      el('label', { class: 'field sig-width' }, [el('span', { text: 'Largura na mensagem (px)' }), width]),
      el('label', { class: 'field' }, [el('span', { text: 'Texto alternativo' }), alt]),
    ]),
    el('label', { class: 'field' }, [el('span', { text: 'Link ao clicar (opcional)' }), link]),
    el('p', { class: 'modal-hint', text: 'PNG, JPEG, GIF ou WebP de até 1 MB. Ela vai em cada e-mail: prefira até 200 KB. Localização e dados da câmera são removidos.' }),
  ]);
  const htmlPanel = el('div', { id: 'identity-panel-html', class: 'sig-panel' }, [htmlBox, notes]);
  const previewWrap = el('div', { id: 'identity-preview', class: 'sig-preview' });
  const previewField = el('div', { class: 'field sig-preview-field' }, [
    el('span', { text: 'Prévia' }),
    previewWrap,
    el('p', { class: 'modal-hint', text: 'A assinatura entra em mensagens novas, respostas e encaminhamentos, acima da mensagem citada.' }),
  ]);
  const textHint = el('p', { class: 'modal-hint', text: 'A assinatura entra no fim de cada mensagem nova, depois de "-- ". Servidores e senha: edite a conta pela barra lateral (botão direito no ícone da conta).' });

  function renderImageBox() {
    if (!ms.image) {
      imageBox.replaceChildren(
        el('span', { class: 'sig-empty', text: 'Nenhuma imagem escolhida' }),
        el('button', { id: 'identity-pick-image', class: 'btn ghost small', type: 'button', text: 'Escolher imagem…', onclick: pickImage }),
      );
      return;
    }
    const img = ms.image;
    const thumb = el('span', { class: 'sig-thumb', 'aria-hidden': 'true' });
    if (img.thumb) {
      const pic = document.createElement('img');
      pic.alt = '';
      pic.src = img.thumb;
      thumb.append(pic);
    } else thumb.append(icon('file'));
    const dims = Number.isInteger(img.width) && Number.isInteger(img.height) ? ` · ${img.width} × ${img.height}` : '';
    imageBox.replaceChildren(
      thumb,
      el('span', { id: 'identity-image-name', class: 'sig-file', text: `${img.name}${dims}${img.bytes ? ` · ${formatSize(img.bytes)}` : ''}` }),
      el('button', { id: 'identity-pick-image', class: 'btn ghost small', type: 'button', text: 'Trocar…', onclick: pickImage }),
      el('button', { id: 'identity-remove-image', class: 'btn ghost small', type: 'button', text: 'Remover', onclick: () => {
        markModalDirty();
        ms.image = null;
        ms.imageToken = null;
        renderImageBox();
        schedulePreview();
        $('#identity-pick-image', card).focus();
      } }),
    );
  }

  function renderHtmlBox() {
    if (!ms.imported) {
      htmlBox.replaceChildren(
        el('div', { class: 'sig-empty-wrap' }, [
          el('button', { id: 'identity-import', class: 'btn ghost small', type: 'button', text: 'Importar arquivo HTML…', onclick: importHtml }),
          el('p', { class: 'modal-hint', text: 'Use o .html/.htm da assinatura da empresa. As imagens na mesma pasta do arquivo vêm junto.' }),
        ]),
      );
      notes.replaceChildren();
      return;
    }
    const imp = ms.imported;
    htmlBox.replaceChildren(
      el('span', { class: 'sig-thumb', 'aria-hidden': 'true' }, [icon('file')]),
      el('span', { id: 'identity-html-name', class: 'sig-file', text: `${imp.source} · ${plural(imp.images || 0, 'imagem', 'imagens')}${imp.bytes ? ` · ${formatSize(imp.bytes)}` : ''}` }),
      el('button', { id: 'identity-import', class: 'btn ghost small', type: 'button', text: 'Importar outro…', onclick: importHtml }),
      el('button', { id: 'identity-remove-html', class: 'btn ghost small', type: 'button', text: 'Remover', onclick: () => {
        markModalDirty();
        ms.imported = null;
        ms.importToken = null;
        renderHtmlBox();
        schedulePreview();
        $('#identity-import', card).focus();
      } }),
    );
    notes.replaceChildren(
      ...(imp.notes || []).map((n) => el('p', { class: `sig-note${n.kind === 'removed' || n.kind === 'missing' || n.kind === 'insecure' ? ' warn' : ''}`, 'data-kind': n.kind }, [
        el('span', { text: n.text }),
        n.fetch && ms.importToken ? el('button', { id: 'identity-fetch', class: 'link-btn', type: 'button', text: 'Baixar imagens', onclick: fetchImages }) : null,
      ])),
    );
  }

  function setKind(kind) {
    if (kind !== ms.kind) markModalDirty();
    ms.kind = kind;
    for (const b of seg.querySelectorAll('.seg-opt')) {
      const on = b.dataset.kind === kind;
      b.setAttribute('aria-checked', on ? 'true' : 'false');
      b.tabIndex = on ? 0 : -1;
      b.classList.toggle('on', on);
    }
    sigLabel.textContent = SIG_LABELS[kind];
    signature.placeholder = kind === 'html' ? 'Preenchida ao importar o arquivo' : 'Ex.: Ana Souza · Financeiro · (11) 5555-0000';
    imagePanel.hidden = kind !== 'image';
    htmlPanel.hidden = kind !== 'html';
    previewField.hidden = kind === 'text';
    textHint.hidden = kind !== 'text';
    alt.placeholder = name.value.trim() || 'Ex.: Logo da empresa';
    setError('');
    schedulePreview();
  }

  const widthValue = () => {
    const n = Number(width.value);
    return width.value.trim() && Number.isInteger(n) ? Math.min(800, Math.max(40, n)) : null;
  };
  function specOf() {
    const spec = { kind: ms.kind, alt: '', link: '' };
    if (ms.kind === 'image') {
      spec.alt = alt.value.trim() || name.value.trim();
      spec.link = link.value.trim();
      const w = widthValue();
      if (w != null) spec.width = w;
      if (ms.imageToken) spec.imageToken = ms.imageToken;
    }
    if (ms.kind === 'html' && ms.importToken) spec.importToken = ms.importToken;
    return spec;
  }

  function schedulePreview() {
    clearTimeout(ms.timer);
    ms.timer = setTimeout(refreshPreview, 250);
  }
  async function refreshPreview() {
    clearTimeout(ms.timer);
    const seq = ++ms.seq;
    if (ms.kind === 'text') {
      previewWrap.replaceChildren();
      return;
    }
    if ((ms.kind === 'image' && !ms.image) || (ms.kind === 'html' && !ms.imported)) {
      previewWrap.replaceChildren(el('p', { class: 'sig-preview-empty', text: ms.kind === 'image' ? 'Escolha uma imagem para ver a prévia.' : 'Importe um arquivo HTML para ver a prévia.' }));
      return;
    }
    let r = null;
    try {
      r = await api.signaturePreview({ sig: specOf(), text: signature.value.replace(/\r\n?/g, '\n').slice(0, 2000) });
    } catch {
      r = null;
    }
    if (seq !== ms.seq || state.modal == null || !card.isConnected) return;
    if (!r || !r.ok || typeof r.html !== 'string') {
      previewWrap.replaceChildren(el('p', { class: 'sig-preview-empty', text: (r && r.error && r.error.message) || 'Não foi possível mostrar a prévia.' }));
      return;
    }
    previewWrap.replaceChildren(sigFrame(r.html, 'Prévia da assinatura'));
  }

  /**
   * Escolhendo um arquivo ou baixando as imagens: Salvar, Remover, Importar/Escolher e a troca de tipo ficam desligados
   * (salvar no meio do download gravava só as imagens que já tinham chegado; remover voltava quando ele terminava).
   */
  function setBusy(on) {
    ms.busy = on;
    for (const node of card.querySelectorAll('#identity-import, #identity-remove-html, #identity-pick-image, #identity-remove-image, .seg-opt')) node.disabled = on;
    save.disabled = on || ms.saving;
  }

  async function pickImage() {
    if (ms.busy) return;
    setBusy(true);
    setError('');
    let r = null;
    try {
      r = await api.signaturePickImage();
    } catch {
      r = null;
    }
    setBusy(false);
    if (!card.isConnected) return;
    if (r && r.canceled) return;
    if (!r || !r.ok) {
      setError((r && r.error && r.error.message) || 'Não foi possível abrir esta imagem.');
      return;
    }
    ms.image = { name: String(r.name || 'imagem'), width: r.width, height: r.height, bytes: r.bytes, thumb: typeof r.thumb === 'string' && /^data:image\/(png|jpeg|gif|webp);base64,/.test(r.thumb) ? r.thumb : null };
    ms.imageToken = r.token;
    markModalDirty();
    width.value = String(Math.max(40, Math.min(Number(r.width) || 600, 600)));
    renderImageBox();
    schedulePreview();
    $('#identity-pick-image', card).focus();
  }

  function applyImport(r) {
    ms.imported = { source: String(r.source || 'assinatura.htm'), images: Number(r.images) || 0, bytes: Number(r.bytes) || 0, notes: Array.isArray(r.notes) ? r.notes.filter((n) => n && typeof n.text === 'string').slice(0, 10) : [] };
    ms.importToken = r.token;
    markModalDirty();
  }

  async function importHtml() {
    if (ms.busy) return;
    setBusy(true);
    setError('');
    let r = null;
    try {
      r = await api.signatureImport();
    } catch {
      r = null;
    }
    setBusy(false);
    if (!card.isConnected) return;
    if (r && r.canceled) return;
    if (!r || !r.ok) {
      setError((r && r.error && r.error.message) || 'Não foi possível importar este arquivo.');
      return;
    }
    applyImport(r);
    if (typeof r.text === 'string' && r.text.trim()) signature.value = r.text.slice(0, 2000);
    renderHtmlBox();
    schedulePreview();
    $('#identity-import', card).focus();
  }

  async function fetchImages() {
    if (ms.busy || !ms.importToken) return;
    const token = ms.importToken;
    setBusy(true);
    const button = $('#identity-fetch', card);
    if (button) {
      button.disabled = true;
      button.textContent = 'Baixando…';
    }
    let r = null;
    try {
      r = await api.signatureFetch(token);
    } catch {
      r = null;
    }
    setBusy(false);
    if (!card.isConnected || ms.importToken !== token) return; // outra importação (ou nenhuma) no lugar desta
    if (!r || !r.ok) {
      setError((r && r.error && r.error.message) || 'Não foi possível baixar as imagens.');
      if (button && button.isConnected) {
        button.disabled = false;
        button.textContent = 'Baixar imagens';
      }
      return;
    }
    applyImport(r);
    renderHtmlBox();
    schedulePreview();
  }

  const save = el('button', { id: 'identity-save', class: 'btn primary', type: 'button', text: 'Salvar' });
  save.addEventListener('click', async () => {
    if (save.disabled || ms.busy) return;
    setError('');
    const kind = ms.kind;
    if (kind === 'image' && !ms.image) return setError('Escolha uma imagem.');
    if (kind === 'html' && !ms.imported) return setError('Importe um arquivo HTML.');
    if (kind === 'image' && link.value.trim() && !/^https?:\/\/\S/i.test(link.value.trim())) return setError('O link precisa começar com https:// ou http://.');
    const displayName = name.value.trim().slice(0, 100);
    const text = signature.value.replace(/\r\n?/g, '\n').slice(0, 2000);
    ms.saving = true;
    save.disabled = true;
    let res = null;
    try {
      res = await api.updateIdentity({ displayName, signature: text, sig: specOf() });
    } catch {
      res = null;
    }
    ms.saving = false;
    if (!(res === true || (res && res.ok === true))) {
      save.disabled = ms.busy;
      setError((res && res.error && res.error.message) || 'Não foi possível salvar. Tente de novo.');
      return;
    }
    info.displayName = displayName;
    info.signature = text;
    // o resumo da assinatura e o bloco vêm do main (o evento 'account' já chegou; confere pelo info)
    try {
      const fresh = await api.info();
      if (fresh && state.info) {
        state.info.sig = cleanSigSummary(fresh.sig);
        if (typeof fresh.sigBlock === 'string') state.info.sigBlock = fresh.sigBlock;
        if (typeof fresh.signature === 'string') state.info.signature = fresh.signature;
      }
    } catch {
      // fica o que o evento trouxe
    }
    renderAccount();
    renderComposeSig();
    closeModal(true);
    toast('Identidade salva');
  });
  const card = el('div', { class: 'modal xwide identity', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'modal-title' }, [
    el('h2', { id: 'modal-title', text: 'Nome e assinatura' }),
    el('p', { class: 'modal-text', text: `Como suas mensagens saem de ${info.email || 'esta conta'}.` }),
    el('label', { class: 'field' }, [el('span', { text: 'Nome do remetente' }), name]),
    el('div', { class: 'field' }, [el('span', { id: 'identity-kind-label', text: 'Assinatura' }), seg]),
    imagePanel,
    htmlPanel,
    el('label', { class: 'field' }, [sigLabel, signature]),
    textHint,
    previewField,
    error,
    el('div', { class: 'modal-actions' }, [el('button', { id: 'identity-cancel', class: 'btn ghost', type: 'button', text: 'Cancelar', onclick: () => closeModal(false) }), save]),
    contactsFooter(),
  ]);
  seg.setAttribute('aria-labelledby', 'identity-kind-label');
  card.addEventListener('keydown', (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      save.click();
    }
  });
  for (const input of [signature, alt, width, link]) input.addEventListener('input', schedulePreview);
  name.addEventListener('input', () => {
    alt.placeholder = name.value.trim() || 'Ex.: Logo da empresa';
    if (ms.kind === 'image' && !alt.value.trim()) schedulePreview();
  });
  renderImageBox();
  renderHtmlBox();
  setKind(ms.kind);
  showModal('identity', card, { initialFocus: '#identity-name' });
}

/**
 * Rodapé do modal de identidade: quantas sugestões de endereços (Para/Cc/Cco, filtro de contato) a conta guarda e
 * "Apagar sugestões" (pergunta na própria linha; não volta a semear de Enviados).
 */
function contactsFooter() {
  const count = Number.isInteger(state.info && state.info.contactsCount) ? state.info.contactsCount : 0;
  const text = el('span', { id: 'contacts-count', text: `Sugestões de endereços: ${count ? plural(count, 'guardada', 'guardadas') : 'nenhuma guardada'}` });
  const clear = el('button', { id: 'contacts-clear', class: 'link-btn', type: 'button', text: 'Apagar sugestões', hidden: !count });
  const box = el('div', { class: 'contacts-foot' }, [text, el('span', { class: 'dot-sep', text: '·', hidden: !count }), clear]);
  clear.addEventListener('click', () => {
    const ask = el('div', { class: 'contacts-confirm' }, [
      el('span', { text: 'Apagar as sugestões desta conta? Os e-mails não mudam.' }),
      el('button', { id: 'contacts-clear-cancel', class: 'btn ghost small', type: 'button', text: 'Cancelar', onclick: () => {
        ask.replaceWith(box);
        clear.focus();
      } }),
      el('button', { id: 'contacts-clear-ok', class: 'btn danger small', type: 'button', text: 'Apagar', onclick: async () => {
        let ok = false;
        try {
          ok = await api.clearContacts();
        } catch {
          ok = false;
        }
        if (ok && state.info) state.info.contactsCount = 0;
        text.textContent = ok ? 'Sugestões de endereços: nenhuma guardada' : text.textContent;
        clear.hidden = !!ok;
        box.querySelector('.dot-sep').hidden = !!ok;
        ask.replaceWith(box);
        toast(ok ? 'Sugestões apagadas' : 'Não foi possível apagar as sugestões.', { error: !ok });
      } }),
    ]);
    box.replaceWith(ask);
    $('#contacts-clear-cancel').focus();
  });
  return box;
}

// ---------- cabeçalho, conta e aviso de conexão ----------

function renderAccount() {
  const info = state.info || {};
  const avatar = $('#acc-avatar');
  avatar.textContent = accountInitials(info.name || info.email);
  avatar.style.setProperty('--c', /^#[0-9a-f]{3,8}$/i.test(info.color || '') ? info.color : 'var(--teal)');
  $('#acc-name').textContent = info.name || info.email || 'E-mail';
  $('#acc-email').textContent = info.name && info.email && info.name !== info.email ? info.email : '';
  $('#account').title = info.email || '';
}

const RETRY_STATES = new Set(['offline', 'error']);
let bannerKey = '';
let bannerTimer = null;
let connectingTimer = null;
// { open: true } enquanto o campo "Senha do SMTP" está aberto. Nenhuma senha fica guardada aqui: quando o setPassword
// devolve o aviso do envio, o main já gravou a senha da conta, e o campo manda só { smtpPassword } (o main testa com
// a senha da conta que ele tem). Some ao fechar o campo, ou quando a conta para por senha ou certificado.
let smtpFix = null;
// Tira o aviso fixo "Recebimento ok; o envio falhou" (null se não há): sai sozinho quando o envio volta a valer
let smtpToastDismiss = null;

function setConn(next) {
  const prev = state.conn.state;
  const conn = next && typeof next.state === 'string' ? next : { state: 'connecting' };
  state.conn = conn;
  state.retryAt = typeof conn.retryIn === 'number' && conn.retryIn > 0 ? Date.now() + conn.retryIn : 0;
  // "Conectando…" só aparece se demorar (na abertura é instantâneo) ou se vem de uma queda;
  // um segundo "conectando" (o do main depois do clique em Tentar agora/Entrar) não esconde o aviso
  if (conn.state !== 'connecting') {
    clearTimeout(connectingTimer);
    connectingTimer = null;
    state.connectingVisible = false;
  } else if (prev !== 'connecting') {
    clearTimeout(connectingTimer);
    connectingTimer = null;
    state.connectingVisible = RETRY_STATES.has(prev);
    if (!state.connectingVisible) {
      connectingTimer = setTimeout(() => {
        connectingTimer = null;
        state.connectingVisible = true;
        renderBanner();
      }, 1500);
    }
  }
  renderBanner();
  // O campo do SMTP testa com a senha da conta guardada no main: senha da conta recusada ou certificado parado tomam o
  // lugar dele (o aviso de cima pede o que falta; depois, o mesmo caminho reabre o campo se o envio ainda falhar).
  // Queda de rede não fecha: salvar sem conexão só mostra o erro no próprio campo
  if (smtpFix && (conn.state === 'auth' || conn.state === 'tls')) closeSmtpRow();
  if (conn.state === 'online' && prev !== 'online' && state.ready) {
    // voltou: o que falhou ou ficou velho enquanto estava fora
    loadFolders();
    if (state.list.error || !state.list.messages.length) loadList();
    else loadList({ keep: true });
    // 'canceled' = o motor demorou demais (ou travou e foi reiniciado) abrindo esta mensagem: não reabre sozinho,
    // para não travar de novo na mesma mensagem; o "Tentar de novo" do leitor fica com o usuário
    if (state.openUid && state.messageError && state.messageError.code !== 'canceled') reopenShown();
  }
}

function retryText() {
  if (!state.retryAt) return 'tentando de novo em instantes';
  const secs = Math.ceil((state.retryAt - Date.now()) / 1000);
  return secs > 0 ? `tentando de novo em ${secs.toLocaleString('pt-BR')} s` : 'tentando de novo agora…';
}

/**
 * Texto do aviso de certificado. Nada de "confiar" com um clique nesta tela: confiar num certificado novo é na edição
 * da conta pela barra lateral, que mostra o certificado inteiro. conn.pinned (posto pelo main) diz se a conta tinha
 * um certificado confirmado pelo usuário; sem isso, 'tls-untrusted' numa conta que validava pelas autoridades
 * públicas é troca de certificado — pode ser interceptação.
 */
function certText(conn) {
  const error = conn.error || {};
  const cert = error.detail || {};
  const fp = typeof cert.fingerprint256 === 'string' ? cert.fingerprint256 : '';
  const host = typeof cert.host === 'string' && cert.host ? cert.host : 'o servidor';
  if (error.code === 'tls-expired') {
    const from = toDate(cert.validFrom);
    if (from && from.getTime() > Date.now()) {
      return { title: 'Certificado do servidor ainda não vale', text: `O certificado de ${host} só vale a partir de ${DATE_SHORT.format(from)}. Confira a data e a hora do computador.`, fp };
    }
    const until = toDate(cert.validTo);
    return { title: 'Certificado do servidor vencido', text: `O certificado de ${host}${until ? ` venceu em ${DATE_SHORT.format(until)}` : ' venceu'}. Fale com o seu provedor de e-mail.`, fp };
  }
  if (error.code === 'tls-untrusted' && conn.pinned !== true) {
    return { title: 'Certificado do servidor mudou', text: 'O servidor apresentou um certificado diferente, que não é confiável. Pode ser uma interceptação: não confie nele sem confirmar com o seu provedor. Para confiar num certificado novo, edite a conta pela barra lateral (botão direito no ícone da conta).', fp };
  }
  return { title: 'Certificado do servidor mudou', text: 'O servidor apresentou um certificado diferente do que você confirmou. Se não esperava essa troca, pode ser uma interceptação. Para conferir e confiar no novo, edite a conta pela barra lateral (botão direito no ícone da conta).', fp };
}

function bannerState() {
  const s = state.conn.state;
  if (s === 'online' || !s) return null;
  if (s === 'connecting' && !state.connectingVisible) return null;
  return s;
}

function renderBanner() {
  const banner = $('#banner');
  const s = bannerState();
  clearInterval(bannerTimer);
  bannerTimer = null;
  if (!s) {
    banner.hidden = true;
    banner.className = 'banner';
    bannerKey = '';
    return;
  }
  const conn = state.conn;
  const detail = conn.error && conn.error.detail;
  const key = `${s}|${conn.message || ''}|${conn.error ? conn.error.code : ''}|${conn.pinned === true}|${(detail && detail.fingerprint256) || ''}`;
  banner.hidden = false;
  if (key !== bannerKey) {
    bannerKey = key;
    banner.className = `banner ${s}`;
    banner.replaceChildren(...bannerContent(s, conn));
  }
  if (RETRY_STATES.has(s)) {
    const countdown = $('.retry-text', banner);
    const tick = () => {
      if (countdown) countdown.textContent = retryText();
    };
    tick();
    bannerTimer = setInterval(tick, 1000);
  }
}

function bannerContent(s, conn) {
  if (s === 'connecting') return [el('span', { class: 'spinner small' }), el('span', { class: 'banner-text' }, [el('b', { text: 'Conectando…' })])];
  if (s === 'auth') {
    const input = el('input', { id: 'password-input', class: 'input slim', type: 'password', placeholder: 'Senha da conta', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Senha da conta' });
    const save = el('button', { id: 'password-save', class: 'btn primary small', type: 'button', text: 'Entrar' });
    const error = el('span', { class: 'banner-error', role: 'alert', hidden: true });
    const submit = async () => {
      const password = input.value;
      if (!password) {
        input.focus();
        return;
      }
      input.disabled = true;
      save.disabled = true;
      save.textContent = 'Testando…';
      error.hidden = true;
      let result = null;
      try {
        result = await api.setPassword({ password });
      } catch {
        result = null;
      }
      if (result && result.ok) {
        input.value = '';
        bannerKey = ''; // o main manda o estado novo (conectando → online)
        setConn({ state: 'connecting' });
        state.connectingVisible = true;
        renderBanner();
        smtpWarning(result);
        return;
      }
      input.disabled = false;
      save.disabled = false;
      save.textContent = 'Entrar';
      error.textContent = (result && result.error && result.error.message) || 'Não foi possível entrar. Confira a senha.';
      error.hidden = false;
      input.select();
    };
    save.addEventListener('click', submit);
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        submit();
      }
    });
    const detail = conn.message || (conn.error && conn.error.message) || 'O servidor recusou a senha.';
    return [
      icon('lock', 'banner-ico'),
      el('span', { class: 'banner-text' }, [el('b', { text: 'Senha recusada' }), el('span', { text: ` ${detail} ` })]),
      el('div', { class: 'banner-form' }, [input, save]),
      error,
    ];
  }
  if (s === 'tls') {
    const cert = certText(conn);
    return [
      icon('shield', 'banner-ico'),
      el('span', { class: 'banner-text' }, [
        el('b', { text: cert.title }),
        el('span', { text: ` ${cert.text} O Palette tenta de novo sozinho a cada 30 min.` }),
        cert.fp && el('span', { class: 'fingerprint', text: `SHA-256 ${cert.fp}` }),
      ]),
      // O provedor arrumou o certificado (ou a hora do computador foi corrigida): reconecta e confere de novo
      el('button', { id: 'tls-retry', class: 'btn ghost small', type: 'button', text: 'Tentar de novo', onclick: (event) => reconnectNow(event.currentTarget) }),
    ];
  }
  const offline = s === 'offline';
  const reason = offline ? '' : conn.message || (conn.error && conn.error.message) || '';
  return [
    icon(offline ? 'wifiOff' : 'alert', 'banner-ico'),
    el('span', { class: 'banner-text' }, [
      el('b', { text: offline ? 'Sem conexão' : 'Erro na conexão' }),
      reason && el('span', { text: ` ${reason}` }),
      el('span', { text: ' — ' }),
      el('span', { class: 'retry-text', text: retryText() }),
    ]),
    el('button', { id: 'retry-now', class: 'btn ghost small', type: 'button', text: 'Tentar agora', onclick: (event) => reconnectNow(event.currentTarget) }),
  ];
}

/**
 * "Tentar agora"/"Tentar de novo": mostra "Conectando…" na hora e acerta com o estado que o main devolve (o
 * 'connecting' do motor já chegou antes da resposta). Se nada reconecta (motor parado esperando recriar, conta que não
 * subiu), a resposta traz o estado de verdade e o aviso volta com o botão — nunca fica preso em "Conectando…".
 */
async function reconnectNow(button) {
  if (button) button.disabled = true;
  const prev = state.conn;
  const prevRetryAt = state.retryAt;
  setConn({ state: 'connecting' });
  state.connectingVisible = true;
  renderBanner();
  try {
    const next = await call('reconnect', {});
    // main antigo devolvia só true: aí vale o evento de estado
    if (next && typeof next === 'object' && typeof next.state === 'string') setConn(next);
  } catch (err) {
    setConn(prev);
    if (prevRetryAt) state.retryAt = prevRetryAt;
    renderBanner();
    toastError('Não foi possível reconectar', err);
  }
}

// ---------- senha do SMTP (recebimento ok, envio recusado) ----------

const smtpWarningOf = (result) => (result && result.smtpWarning && typeof result.smtpWarning === 'object' ? result.smtpWarning : null);
const warningText = (warning) => (typeof warning.message === 'string' && warning.message ? warning.message : 'erro desconhecido');

function dismissSmtpToast() {
  const dismiss = smtpToastDismiss;
  smtpToastDismiss = null;
  if (dismiss) dismiss();
}

/**
 * Depois de um setPassword({ password }) aceito (o aviso "Senha recusada"): o recebimento (IMAP) valeu, mas o teste de
 * envio falhou → aviso fixo (no lugar do anterior, se havia); se foi a senha do SMTP, abre o campo opcional "Senha do
 * SMTP" (servidores que usam outra senha para enviar). Envio ok → o aviso fixo de antes ficou velho e sai. A senha da
 * conta não passa por aqui: o main já a gravou.
 */
function smtpWarning(result) {
  const warning = smtpWarningOf(result);
  dismissSmtpToast();
  if (!warning) {
    closeSmtpRow();
    return null;
  }
  smtpToastDismiss = toast(`Recebimento ok; o envio falhou: ${warningText(warning)}`, { error: true, sticky: true });
  if (warning.code === 'auth') openSmtpRow();
  else closeSmtpRow();
  return warning;
}

/** Abre o campo "Senha do SMTP"; já aberto, fica como está (o que foi digitado e o erro mostrado não se perdem). */
function openSmtpRow() {
  if (smtpFix && !$('#smtp-banner').hidden) return;
  smtpFix = { open: true };
  renderSmtpRow();
}

function closeSmtpRow() {
  smtpFix = null;
  renderSmtpRow();
}

function renderSmtpRow() {
  const row = $('#smtp-banner');
  if (!smtpFix) {
    row.hidden = true;
    row.replaceChildren();
    return;
  }
  const fix = smtpFix;
  const input = el('input', { id: 'smtp-password-input', class: 'input slim', type: 'password', placeholder: 'Senha do SMTP', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Senha do SMTP' });
  const save = el('button', { id: 'smtp-password-save', class: 'btn primary small', type: 'button', text: 'Salvar' });
  const error = el('span', { class: 'banner-error', role: 'alert', hidden: true });
  const submit = async () => {
    const smtpPassword = input.value;
    if (!smtpPassword) {
      input.focus();
      return;
    }
    input.disabled = true;
    save.disabled = true;
    save.textContent = 'Testando…';
    error.hidden = true;
    let result = null;
    try {
      // Só a senha do envio: o main testa com a senha da conta que ele já guardou
      result = await api.setPassword({ smtpPassword });
    } catch {
      result = null;
    }
    if (smtpFix !== fix) return; // fechado (ou a conta parou por senha ou certificado) enquanto testava
    const fail = (text) => {
      input.disabled = false;
      save.disabled = false;
      save.textContent = 'Salvar';
      error.textContent = text;
      error.hidden = false;
      input.select();
    };
    if (!(result && result.ok)) {
      fail((result && result.error && result.error.message) || 'Não foi possível salvar. Tente de novo.');
      return;
    }
    const warning = smtpWarningOf(result);
    if (!warning) {
      // Envio aceito e gravado: o campo fecha e o aviso fixo "o envio falhou" sai junto
      smtpWarning(result);
      toast('Senha do envio salva');
      return;
    }
    // Pelo campo, qualquer erro do envio = nada gravado (o main só grava a senha do SMTP que o servidor aceitou): o
    // erro fica ali mesmo, com o aviso fixo de antes ainda na tela
    fail(warning.code === 'auth' ? 'O servidor de envio recusou esta senha também.' : `Não deu para testar o envio: ${warningText(warning)} A senha não foi salva; tente de novo.`);
  };
  save.addEventListener('click', submit);
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      submit();
    }
  });
  row.replaceChildren(
    icon('lock', 'banner-ico'),
    el('span', { class: 'banner-text' }, [
      el('b', { text: 'Envio com erro' }),
      el('span', { text: ' O servidor de envio (SMTP) recusou a senha. Se ele usa uma senha diferente da do recebimento, digite-a aqui.' }),
    ]),
    el('div', { class: 'banner-form' }, [
      input,
      save,
      el('button', { id: 'smtp-password-close', class: 'icon-btn small', type: 'button', title: 'Fechar', 'aria-label': 'Fechar', onclick: () => closeSmtpRow() }, [icon('close')]),
    ]),
    error,
  );
  row.hidden = false;
}

// ---------- pastas ----------

async function loadFolders() {
  state.foldersLoading = true;
  if (!state.foldersLoaded && state.foldersError) renderFolders();
  try {
    const folders = await call('folders', {});
    if (Array.isArray(folders)) {
      state.folders = folders.filter((f) => f && typeof f.path === 'string');
      state.foldersLoaded = true;
      state.foldersError = null;
    }
  } catch (err) {
    if (!state.foldersLoaded) state.foldersError = err;
  } finally {
    state.foldersLoading = false;
  }
  renderFolders();
  renderListHead();
  // O nome da pasta aberta pode ter mudado (a mãe dela foi renomeada): "Buscar em …" com o nome, não o caminho
  updateSearchPlaceholder();
}
const scheduleFolders = debounce(loadFolders, 1200);

function adjustUnseen(path, delta) {
  const folder = folderByPath(path);
  if (folder && typeof folder.unseen === 'number') folder.unseen = Math.max(0, folder.unseen + delta);
  if (path === openPath() && typeof state.list.unseen === 'number' && !state.list.search) state.list.unseen = Math.max(0, state.list.unseen + delta);
  renderFolders();
  renderListHead();
}

const showCount = (f) => typeof f.unseen === 'number' && f.unseen > 0 && !['sent', 'drafts', 'trash'].includes(f.special);

const folderNodes = new Map(); // chave → botão da pasta, ou título da pasta que só agrupa (atualizado no lugar)
let folderLabel = null;
let foldersErrorNode = null; // aviso do painel quando as pastas não vieram (criado uma vez: foco e leitor de tela)
const UNREACHABLE_TITLE = 'O servidor usa um nome que o Palette não consegue abrir';
const REFUSED_TITLE = 'O servidor não abre esta pasta (diz que ela não existe)';
// Entrada enquanto a lista de pastas não veio (falhou): a lista dela não depende das outras pastas
const fallbackInbox = () => ({ path: 'INBOX', name: 'Entrada', special: 'inbox', level: 0, unseen: state.inboxUnseen, noselect: false });
const isGroup = (folder) => !!folder.noselect && !folder.unreachable;
// A que não abre pelo nome tem chave própria: o caminho dela (o nome cru) pode ser o texto de uma pasta que abre
const folderKey = (folder) => (isGroup(folder) ? `\u0000grupo\u0000${folder.path}` : folder.unreachable ? `\u0000cru\u0000${folder.path}` : folder.path);

/**
 * Pasta \Noselect que agrupa subpastas (mãe implícita, "[Gmail]"): título sem botão. A que existe mas não abre por
 * causa do nome (unreachable): botão desabilitado com o motivo no title.
 */
function folderGroupNode(folder) {
  const key = folderKey(folder);
  let node = folderNodes.get(key);
  if (!node) {
    node = el('div', { class: 'folder-group', role: 'heading', 'aria-level': '3' }, [el('span', { class: 'ico-slot' }), el('span', { class: 'name' })]);
    folderNodes.set(key, node);
  }
  node.style.setProperty('--level', String(Math.max(0, Math.min(8, Number(folder.level) || 0))));
  node.title = folder.path;
  setIcon($('.ico-slot', node), 'folder');
  const name = folder.name || folder.path;
  if ($('.name', node).textContent !== name) $('.name', node).textContent = name;
  return node;
}

/**
 * Linha da pasta (div.folder-row): o botão que abre (button.folder[data-path]) e o "…" das ações (.folder-more), que
 * some quando a pasta não tem ação (nome fora do padrão, recusada) ou enquanto uma operação dela corre.
 */
function folderNode(folder) {
  if (isGroup(folder)) return folderGroupNode(folder);
  const key = folderKey(folder);
  let row = folderNodes.get(key);
  if (!row) {
    const button = el('button', { class: 'folder', type: 'button', 'data-path': folder.path }, [el('span', { class: 'ico-slot' }), el('span', { class: 'name' }), el('span', { class: 'count' })]);
    const more = el('button', { class: 'folder-more', type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': 'false' }, [icon('more')]);
    row = el('div', { class: 'folder-row' }, [button, more]);
    folderNodes.set(key, row);
  }
  const node = row.firstChild;
  const more = row.lastChild;
  // Não abre (nome fora do padrão, ou o servidor disse que não existe): continua focável (aria-disabled, não disabled)
  // para o teclado e o leitor de tela chegarem ao motivo, no title
  const refused = !folder.unreachable && state.refusedFolders.has(folder.path);
  const blocked = !!folder.unreachable || refused;
  const count = !blocked && showCount(folder);
  const on = folder.path === openPath() && !blocked;
  node.className = `folder${on ? ' on' : ''}${count ? ' has-unseen' : ''}${blocked ? ' noselect' : ''}`;
  node.disabled = false;
  if (blocked) node.setAttribute('aria-disabled', 'true');
  else node.removeAttribute('aria-disabled');
  node.title = folder.unreachable ? `${UNREACHABLE_TITLE} (${folder.path})` : refused ? `${REFUSED_TITLE} (${folder.path})` : folder.path;
  if (on) node.setAttribute('aria-current', 'true');
  else node.removeAttribute('aria-current');
  node.style.setProperty('--level', String(Math.max(0, Math.min(8, Number(folder.level) || 0))));
  setIcon($('.ico-slot', node), FOLDER_ICONS[folder.special] || 'folder');
  const name = folder.name || folder.path;
  if ($('.name', node).textContent !== name) $('.name', node).textContent = name;
  const busy = state.busyFolders.get(folder.path) || '';
  const countText = busy || (count ? (folder.unseen > 9999 ? '9999+' : folder.unseen.toLocaleString('pt-BR')) : '');
  if ($('.count', node).textContent !== countText) $('.count', node).textContent = countText;
  $('.count', node).hidden = !count && !busy;
  row.classList.toggle('busy', !!busy);
  if (busy) node.setAttribute('aria-busy', 'true');
  else node.removeAttribute('aria-busy');
  more.hidden = !!busy || !folderActions(folder).length;
  const label = `Ações da pasta ${name}`;
  if (more.getAttribute('aria-label') !== label) {
    more.setAttribute('aria-label', label);
    more.title = 'Ações da pasta';
  }
  return row;
}

/** Aviso do painel de pastas sem a lista (a Entrada fica em cima dele): um nó só, com o texto e o botão atualizados. */
function foldersErrorBox() {
  if (!foldersErrorNode) {
    foldersErrorNode = el('div', { class: 'folders-error', role: 'alert' }, [
      el('p', { text: 'Não foi possível carregar as outras pastas.' }),
      el('p', { class: 'folders-error-detail' }),
      el('button', { class: 'btn ghost small', type: 'button', text: 'Tentar de novo', onclick: () => loadFolders() }),
    ]);
  }
  const detail = $('.folders-error-detail', foldersErrorNode);
  const message = (state.foldersError && state.foldersError.message) || '';
  if (detail.textContent !== message) detail.textContent = message;
  detail.hidden = !message;
  const button = $('button', foldersErrorNode);
  const text = state.foldersLoading ? 'Tentando…' : 'Tentar de novo';
  if (button.textContent !== text) button.textContent = text;
  button.disabled = state.foldersLoading;
  return foldersErrorNode;
}

/** "Pastas" com o + (Nova pasta): sempre, depois das especiais. */
function foldersLabelNode() {
  if (!folderLabel) {
    folderLabel = el('div', { class: 'folders-label' }, [
      el('span', { text: 'Pastas' }),
      el('button', { class: 'folder-add', type: 'button', title: 'Nova pasta', 'aria-label': 'Nova pasta' }, [icon('plus')]),
    ]);
  }
  return folderLabel;
}
let ownEmptyNode = null;
/** Sem nenhuma pasta comum: o convite para criar a primeira. */
function ownEmpty() {
  if (!ownEmptyNode) {
    ownEmptyNode = el('div', { class: 'folders-own-empty' }, [
      el('p', { text: 'Nenhuma pasta sua ainda.' }),
      el('button', { class: 'btn ghost small folder-create', type: 'button', text: 'Criar pasta' }),
    ]);
  }
  return ownEmptyNode;
}

function renderFolders() {
  const box = $('#folders');
  if (!state.foldersLoaded) {
    if (state.foldersError) {
      // A Entrada continua na tela (e clicável); o erro fica embaixo dela, com "Tentar de novo"
      const keep = folderNode(fallbackInbox());
      for (const key of folderNodes.keys()) if (folderNodes.get(key) !== keep) folderNodes.delete(key);
      reconcile(box, [keep, ...(schedVisible() ? [scheduledFolderNode()] : []), foldersErrorBox()]);
    } else if (!box.querySelector('.skeleton')) {
      folderNodes.clear();
      box.replaceChildren(...Array.from({ length: 6 }, () => el('div', { class: 'folder skeleton' }, [el('span', { class: 'sk sk-ico' }), el('span', { class: 'sk sk-line' })])));
    }
    renderMenuButton();
    return;
  }
  foldersErrorNode = null;
  const nodes = [];
  const keys = new Set();
  let labeled = false;
  // "Agendados" (1.6.0) logo depois de Enviados (e das subpastas dela); sem Enviados, depois das especiais
  let sched = schedVisible();
  let sentLevel = null;
  for (const folder of state.folders) {
    const key = folderKey(folder);
    if (keys.has(key)) continue;
    keys.add(key);
    const level = Number(folder.level) > 0 ? Number(folder.level) : 0;
    if (sched && sentLevel != null && level <= sentLevel) {
      nodes.push(scheduledFolderNode());
      sched = false;
    }
    // "Pastas" (com o +) antes da primeira pasta comum da raiz (as subpastas da Entrada ou de uma especial ficam junto
    // dela); sem nenhuma, no fim
    if (!folder.special && !labeled && !(Number(folder.level) > 0)) {
      if (sched) {
        nodes.push(scheduledFolderNode());
        sched = false;
      }
      nodes.push(foldersLabelNode());
      labeled = true;
    }
    nodes.push(folderNode(folder));
    if (folder.special === 'sent' && sentLevel == null) sentLevel = level;
  }
  for (const key of folderNodes.keys()) if (!keys.has(key)) folderNodes.delete(key);
  if (sched) nodes.push(scheduledFolderNode());
  if (!labeled) nodes.push(foldersLabelNode());
  if (!state.folders.some((f) => !f.special && !isGroup(f))) nodes.push(ownEmpty());
  if (state.info) nodes.push(tagsSectionNode());
  reconcile(box, nodes);
  renderMenuButton(); // o pontinho do ≡ (painel recolhido) segue a Entrada e os agendados
  renderFilterBar(); // a contagem do "Não lidas · 12" segue a da pasta
  // O menu de uma pasta que saiu do painel (apagada, renomeada) fecha: os itens dele são da pasta que não existe mais
  if (state.menu && state.menu.anchor && box.contains(state.menu.anchor) === false && state.menu.folderMenu) closeMenu({ restore: false });
}

function setFolder(path, { force = false } = {}) {
  if (!path) return;
  setReaderWide(false); // a lista escolhida precisa aparecer (1.8)
  // Escolhida na gaveta: a gaveta fecha e o teclado vai para a lista (o painel escondido perderia o foco)
  const fromDrawer = closeDrawer({ focus: 'none' });
  if (path === openPath() && !state.list.search && !force) {
    loadList({ keep: true });
    if (fromDrawer) focusList();
    return;
  }
  state.view = { kind: 'folder', path };
  $('#search').value = '';
  replaceList(freshList());
  rows.clear();
  syncSearchClear();
  closeReader();
  updateSearchPlaceholder();
  renderFolders();
  renderFilterBar();
  loadList();
  if (fromDrawer) focusList();
}

function updateSearchPlaceholder() {
  // Agendados (1.6.0) não tem busca: o campo fica desligado
  const off = inScheduled();
  const text = off ? 'Busca indisponível em Agendados' : `Buscar em ${openName() || 'pasta'}`;
  $('#search').disabled = off;
  $('#search').placeholder = text;
  $('#search').setAttribute('aria-label', text);
}

// ---------- painel de pastas: ao lado, recolhido (gaveta) ou janela estreita (gaveta) — 1.7 ----------

// Até 900 px as pastas são sempre gaveta (só CSS, como antes); acima, a preferência do app (settings.mailFoldersCollapsed,
// gravada pelo main e avisada a todas as telas de e-mail) decide entre o painel ao lado e a mesma gaveta
const narrowPane = matchMedia('(max-width: 900px)');
const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const drawerOpen = () => document.body.classList.contains('drawer-open');
/** 'side' (painel ao lado), 'collapsed' (recolhido: gaveta por cima) ou 'narrow' (janela estreita: gaveta). */
const paneMode = () => (narrowPane.matches ? 'narrow' : state.foldersCollapsed ? 'collapsed' : 'side');
const PANE_SLIDE_MS = 140;
let paneAnimTimer = null;
let drawerByDrag = false; // a gaveta foi aberta segurando uma mensagem arrastada sobre o ≡ (o fim do arrasto a fecha)
let drawerOpener = null; // quem tinha o foco ao abrir a gaveta (⌘B fecha e devolve o foco a ele)
let paneSaves = 0; // gravações da preferência em curso (o 'prefs' que chega no meio é o eco delas)

/** O teclado na lista (ou, se ela não está à vista, no botão da leitura ampliada — 1.8 — ou no ≡). */
function focusList() {
  const list = $('#list');
  if (wideNow()) {
    const tool = $('#reader-actions .tool.wide');
    if (tool) tool.focus({ preventScroll: true });
    return;
  }
  if (list && !list.hidden && list.getClientRects().length) list.focus({ preventScroll: true });
  else $('#menu-btn').focus({ preventScroll: true });
}

/** A pasta aberta (ou Agendados) no painel: foco nela, rolando só o painel (nunca a página). */
function focusOpenFolder() {
  const pane = $('#folders-pane');
  const button = (inScheduled() ? $('#folders .sched-folder') : folderButton(openPath())) || $('#folders button.folder:not(.skeleton)');
  if (!button) return;
  button.focus({ preventScroll: true });
  const top = button.offsetTop - pane.offsetTop;
  if (top < pane.scrollTop) pane.scrollTop = Math.max(0, top - 8);
  else if (top + button.offsetHeight > pane.scrollTop + pane.clientHeight) pane.scrollTop = top + button.offsetHeight - pane.clientHeight + 8;
}

function openDrawer({ byDrag = false } = {}) {
  if (paneMode() === 'side' || drawerOpen()) return;
  const active = document.activeElement;
  drawerOpener = active && active !== document.body && !$('#folders-pane').contains(active) ? active : null;
  drawerByDrag = byDrag;
  document.body.classList.add('drawer-open');
  $('#drawer-backdrop').hidden = false;
  renderMenuButton();
  // Pelo ≡ ou ⌘B o teclado entra na gaveta, na pasta aberta; segurando um arrasto, o foco fica onde estava
  if (!byDrag) focusOpenFolder();
}
/**
 * Fecha a gaveta. focus: 'auto' (o foco que estava nela vai para a lista), 'menu' (para o ≡), 'opener' (de volta a
 * quem tinha o foco ao abrir) ou 'none' (quem chamou decide). → true se o foco estava dentro da gaveta.
 */
function closeDrawer({ focus = 'auto' } = {}) {
  if (!drawerOpen()) return false;
  const pane = $('#folders-pane');
  const active = document.activeElement;
  const inside = !!active && pane.contains(active);
  const opener = drawerOpener;
  drawerOpener = null;
  drawerByDrag = false;
  document.body.classList.remove('drawer-open');
  $('#drawer-backdrop').hidden = true;
  renderMenuButton();
  if (inside || !active || active === document.body) {
    if (focus === 'menu') $('#menu-btn').focus({ preventScroll: true });
    else if (focus === 'opener') (opener && opener.isConnected && opener.getClientRects().length ? opener : $('#menu-btn')).focus({ preventScroll: true });
    else if (focus === 'auto' && inside) focusList();
  }
  return inside;
}

let paneAnimEnd = null; // transitionend da margem do painel (sai no fim de cada animação)
function clearPaneAnim() {
  clearTimeout(paneAnimTimer);
  paneAnimTimer = null;
  if (paneAnimEnd) $('#folders-pane').removeEventListener('transitionend', paneAnimEnd);
  paneAnimEnd = null;
  document.body.classList.remove('folders-anim', 'folders-collapsing');
}
/** Pula a animação do recolher em curso para o fim (a classe fica como a preferência diz). */
function finishPaneAnim() {
  const body = document.body;
  const running = !!paneAnimTimer || body.classList.contains('folders-anim') || body.classList.contains('folders-collapsing');
  clearPaneAnim();
  if (running) body.classList.toggle('folders-collapsed', state.foldersCollapsed === true);
}

/**
 * Classe do painel recolhido (o CSS só a usa acima de 900 px). animate: o painel sai (ou entra) pela esquerda em 140 ms
 * — a margem empurra lista e leitor junto; sem animação com prefers-reduced-motion ou fora do modo largo.
 */
function setPaneClass(on, { animate = false } = {}) {
  const body = document.body;
  clearPaneAnim();
  if (body.classList.contains('folders-collapsed') === on) return;
  if (!animate || narrowPane.matches || reducedMotion()) {
    body.classList.toggle('folders-collapsed', on);
    return;
  }
  const pane = $('#folders-pane');
  if (on) {
    // ao lado → recolhido: a margem leva o painel para fora; no fim (ou em 200 ms, sem quadros) ele vira a gaveta
    body.classList.add('folders-anim');
    void pane.offsetWidth;
    body.classList.add('folders-collapsing');
    const done = () => {
      clearPaneAnim();
      body.classList.add('folders-collapsed');
    };
    paneAnimEnd = (event) => event.target === pane && event.propertyName === 'margin-left' && done();
    pane.addEventListener('transitionend', paneAnimEnd);
    paneAnimTimer = setTimeout(done, PANE_SLIDE_MS + 60);
  } else {
    // recolhido → ao lado: entra no fluxo já fora (margem negativa) e a margem volta a 0
    body.classList.add('folders-collapsing');
    body.classList.remove('folders-collapsed');
    void pane.offsetWidth;
    body.classList.add('folders-anim');
    body.classList.remove('folders-collapsing');
    paneAnimTimer = setTimeout(clearPaneAnim, PANE_SLIDE_MS + 60);
  }
}

/**
 * Aplica a preferência nesta tela (do mail:info, do 'prefs' de outra tela ou do clique daqui). Recolher com o foco no
 * painel leva o teclado para a lista; voltar ao lado com a gaveta aberta é instantâneo (o painel já está à vista).
 */
function applyFoldersCollapsed(on, { animate = false } = {}) {
  const body = document.body;
  state.foldersCollapsed = on;
  if (body.classList.contains('folders-collapsed') === on && !body.classList.contains('folders-collapsing')) {
    renderMenuButton();
    return;
  }
  const wide = !narrowPane.matches;
  const pane = $('#folders-pane');
  const active = document.activeElement;
  const inPane = !!active && pane.contains(active);
  if (!on && wide && drawerOpen()) {
    // "Fixar ao lado" (ou ⌘B) com a gaveta aberta: a gaveta vira o painel no lugar
    drawerOpener = null;
    drawerByDrag = false;
    body.classList.remove('drawer-open');
    $('#drawer-backdrop').hidden = true;
    setPaneClass(false);
    if (inPane && (active.closest('.pane-head') || !active.getClientRects().length)) focusOpenFolder();
  } else {
    setPaneClass(on, { animate: animate && wide });
    if (on && wide && inPane) focusList();
  }
  renderMenuButton();
}

/** Recolher ou fixar pelo ≡, ⌘B ou "Fixar ao lado": vale já nesta tela; o main grava e avisa as outras. */
async function setFoldersCollapsed(on) {
  if (!on) setReaderWide(false); // mostrar as pastas ao lado sai da leitura ampliada (1.8)
  applyFoldersCollapsed(on, { animate: true });
  paneSaves++;
  let saved = null;
  try {
    saved = await call('setFoldersCollapsed', { on });
  } catch {
    saved = null; // é só aparência: o que está nesta tela fica
  } finally {
    paneSaves--;
  }
  if (!paneSaves && typeof saved === 'boolean' && saved !== state.foldersCollapsed) applyFoldersCollapsed(saved);
}

/** ≡ do topo: ao lado recolhe (com a leitura ampliada, traz pastas e lista de volta); recolhido ou na janela estreita,
 * abre/fecha a gaveta. */
function onMenuButton() {
  if (paneMode() === 'side') {
    if (wideNow()) {
      setReaderWide(false);
      return;
    }
    setFoldersCollapsed(true);
    return;
  }
  if (drawerOpen()) closeDrawer({ focus: 'none' });
  else openDrawer();
}

/** ⌘B (macOS) / Ctrl+B: acima de 900 px troca ao lado ↔ recolhido (na leitura ampliada, mostra as pastas ao lado); até
 * 900 px abre ou fecha a gaveta. */
function togglePane() {
  const mode = paneMode();
  if (mode === 'narrow') {
    if (drawerOpen()) closeDrawer({ focus: 'opener' });
    else openDrawer();
    return;
  }
  if (wideNow() && mode === 'side') setReaderWide(false);
  else setFoldersCollapsed(mode === 'side');
}

/** Pontinho do ≡ (recolhido e janela estreita): âmbar = agendado precisando de você ou pastas que não vieram; teal =
 * Entrada com não lidas e outra pasta aberta. → { tone, text } (o texto vai no rótulo acessível) ou null. */
function menuDot() {
  if (paneMode() === 'side' && !wideNow()) return null;
  const failed = state.sched.failed;
  if (failed > 0) return { tone: 'amber', text: `${plural(failed, 'agendado precisa', 'agendados precisam')} de você` };
  if (!state.foldersLoaded && state.foldersError) return { tone: 'amber', text: 'as pastas não carregaram' };
  const inbox = folderByPath(inboxPath());
  const n = inbox && typeof inbox.unseen === 'number' ? inbox.unseen : state.inboxUnseen;
  if (typeof n === 'number' && n > 0 && openPath() !== inboxPath()) return { tone: 'teal', text: `Entrada com ${plural(n, 'não lida', 'não lidas')}` };
  return null;
}

/** Título, rótulo, aria-expanded e pontinho do ≡ (e o título do "Fixar ao lado") pelo modo atual. */
function renderMenuButton() {
  const button = $('#menu-btn');
  if (!button) return;
  const mode = paneMode();
  const shortcut = isMac() ? '⌘B' : 'Ctrl+B';
  const away = mode === 'side' && wideNow(); // ao lado, mas fora da vista pela leitura ampliada (1.8)
  const base = away ? 'Mostrar pastas e lista' : mode === 'side' ? 'Recolher pastas' : mode === 'collapsed' ? 'Mostrar pastas' : 'Pastas';
  const dot = menuDot();
  const attrs = {
    title: `${base} (${shortcut})`,
    'aria-label': dot ? `${base} · ${dot.text}` : base,
    'aria-expanded': (mode === 'side' && !away) || drawerOpen() ? 'true' : 'false',
    'aria-keyshortcuts': isMac() ? 'Meta+B' : 'Control+B',
  };
  for (const [name, value] of Object.entries(attrs)) if (button.getAttribute(name) !== value) button.setAttribute(name, value);
  let mark = $('.menu-dot', button);
  if (!mark) {
    mark = el('span', { class: 'menu-dot', 'aria-hidden': 'true' });
    button.append(mark);
  }
  mark.hidden = !dot;
  if (dot) mark.dataset.tone = dot.tone;
  else delete mark.dataset.tone;
  const pin = $('#pane-pin');
  if (pin && pin.title !== `Fixar ao lado (${shortcut})`) pin.title = `Fixar ao lado (${shortcut})`;
}

/** A janela passou de 900 px (ou voltou): acima, sem estar recolhido, a gaveta não existe — ela e o fundo escuro saem. */
function onPaneWidth() {
  finishPaneAnim();
  if (!narrowPane.matches && !state.foldersCollapsed) closeDrawer({ focus: 'none' });
  // Ficou estreita com o foco no painel ao lado (agora gaveta fechada, escondida): o teclado vai para a lista
  if (narrowPane.matches && !drawerOpen() && $('#folders-pane').contains(document.activeElement)) focusList();
  renderMenuButton();
}

// Segurar uma mensagem arrastada sobre o ≡ por 600 ms abre a gaveta (só o arrasto desta tela, pelo tipo próprio):
// conta pelo dragover (que o Chromium repete parado) e por um timer, o que vier primeiro
const DRAWER_HOLD_MS = 600;
let menuHold = null; // { at, timer }
function cancelMenuHold() {
  if (!menuHold) return;
  clearTimeout(menuHold.timer);
  menuHold = null;
}
function onMenuDragOver(event) {
  if (!isMailDrag(event) || paneMode() === 'side' || drawerOpen() || !dragToken) {
    cancelMenuHold();
    return;
  }
  if (!menuHold) {
    menuHold = { at: Date.now(), timer: setTimeout(() => {
      if (menuHold && dragToken) openDrawer({ byDrag: true });
      cancelMenuHold();
    }, DRAWER_HOLD_MS) };
  } else if (Date.now() - menuHold.at >= DRAWER_HOLD_MS) {
    cancelMenuHold();
    openDrawer({ byDrag: true });
  }
}

// ---------- divisórias: larguras das pastas e da lista (1.8) ----------
// Arrastar a linha entre as pastas e a lista (#split-folders) ou entre a lista e o leitor (#split-list) muda a largura já
// na tela; soltar grava pelo main (settings.mailPaneWidths, do app todo, avisada às outras telas pelo 'prefs'). Quem
// limita ao que cabe na janela é o CSS: a medida guardada não muda por a janela ter encolhido.

// Os mesmos limites do mail.css (#list-pane). 320 + 220 + 360 = 900: com o painel ao lado sempre cabe
const PANES = {
  folders: { pane: '#folders-pane', split: '#split-folders', prop: '--folders-w', min: 160, max: 320 },
  list: { pane: '#list-pane', split: '#split-list', prop: '--list-w', min: 220, max: 640 },
};
const READER_MIN = 360;
const SPLIT_SLOP = 3; // px até valer como arrasto: um clique na divisória não fixa a largura
let split = null; // arrasto em curso: { which, id (do ponteiro), startX, startW, width (null até passar do SLOP) }
let widthTimer = null; // gravação pelo teclado (espera parar de repetir)
let widthSaves = 0; // gravações em curso (o 'prefs' que chega no meio é o eco delas)
const widthDirty = new Set(); // as que mudaram e ainda não foram gravadas
const widthsBusy = () => !!split || widthSaves > 0 || widthDirty.size > 0;

const paneWidth = (which) => Math.round($(PANES[which].pane).getBoundingClientRect().width);
/** O máximo que cabe agora (a lista cede ao leitor o mínimo dele; ao alargar as pastas, quem cede é a lista). */
function paneMax(which) {
  const p = PANES[which];
  if (which !== 'list') return p.max;
  const side = paneMode() === 'side' ? $('#folders-pane').getBoundingClientRect().width : 0;
  return Math.max(p.min, Math.min(p.max, Math.floor($('#panes').getBoundingClientRect().width - side) - READER_MIN));
}
const clampPane = (which, px) => Math.min(paneMax(which), Math.max(PANES[which].min, Math.round(px)));

function showPaneWidth(which, px) {
  const panes = $('#panes');
  if (px === null) panes.style.removeProperty(PANES[which].prop);
  else panes.style.setProperty(PANES[which].prop, `${px}px`);
}
/** Os valores que o leitor de tela diz nas divisórias. */
function syncSplits() {
  for (const which of Object.keys(PANES)) {
    const node = $(PANES[which].split);
    if (!node.getClientRects().length) continue;
    node.setAttribute('aria-valuemin', String(PANES[which].min));
    node.setAttribute('aria-valuemax', String(paneMax(which)));
    node.setAttribute('aria-valuenow', String(Math.min(paneWidth(which), paneMax(which))));
  }
}
/** As duas larguras guardadas (mail:info, 'prefs' de outra tela ou a resposta do main); fora dos limites, o limite. */
function applyPaneWidths(value) {
  const from = value && typeof value === 'object' ? value : {};
  const next = {};
  for (const [which, p] of Object.entries(PANES)) {
    next[which] = Number.isInteger(from[which]) ? Math.min(p.max, Math.max(p.min, from[which])) : null;
    showPaneWidth(which, next[which]);
  }
  state.paneWidths = next;
  syncSplits();
}
/** A escolha desta tela: vale já; soon = grava só quando as teclas param. px null = a largura padrão. */
function choosePaneWidth(which, px, { soon = false } = {}) {
  showPaneWidth(which, px);
  if (px !== state.paneWidths[which]) {
    state.paneWidths = { ...state.paneWidths, [which]: px };
    widthDirty.add(which);
  }
  syncSplits();
  clearTimeout(widthTimer);
  widthTimer = null;
  if (soon) widthTimer = setTimeout(savePaneWidths, 400);
  else savePaneWidths();
}
async function savePaneWidths() {
  clearTimeout(widthTimer);
  widthTimer = null;
  if (!widthDirty.size) return;
  const patch = {};
  for (const which of widthDirty) patch[which] = state.paneWidths[which];
  widthDirty.clear();
  widthSaves++;
  let saved = null;
  try {
    saved = await call('setPaneWidths', patch);
  } catch {
    saved = null; // é só aparência: o que está nesta tela fica
  } finally {
    widthSaves--;
  }
  // A que outra tela mudou enquanto esta arrastava vem na resposta
  if (saved && !widthsBusy() && Object.keys(PANES).some((which) => saved[which] !== state.paneWidths[which])) applyPaneWidths(saved);
}

function splitDown(which, event) {
  if (split || event.button !== 0 || !event.isPrimary) return;
  const node = $(PANES[which].split);
  // Com o foco no corpo do e-mail (iframe), o Esc que desiste do arrasto não chegaria aqui: o foco volta a ele no fim
  const back = document.activeElement && document.activeElement.tagName === 'IFRAME' ? document.activeElement : null;
  if (back) back.blur();
  split = { which, id: event.pointerId, startX: event.clientX, startW: $(PANES[which].pane).getBoundingClientRect().width, width: null, back };
  try {
    node.setPointerCapture(event.pointerId); // o arrasto segue fora da faixa, em cima do e-mail e fora da janela
  } catch {
    // o ponteiro já soltou: o próximo movimento (sem botão) termina
  }
  node.classList.add('dragging');
  document.body.classList.add('splitting');
}
function splitMove(event) {
  if (!split || event.pointerId !== split.id) return;
  if (!(event.buttons & 1)) {
    endSplit(); // o soltar se perdeu (fora da janela, conta trocada no meio)
    return;
  }
  const dx = event.clientX - split.startX;
  if (split.width === null && Math.abs(dx) < SPLIT_SLOP) return;
  split.width = clampPane(split.which, split.startW + dx);
  showPaneWidth(split.which, split.width);
}
/** Fim do arrasto: fica (e grava) a largura de agora; cancel (Esc) volta à de antes. Se nada mudou na tela, a guardada fica
 * como estava: ela pode ser maior do que cabe agora. */
function endSplit({ cancel = false } = {}) {
  if (!split) return;
  const { which, id, width, startW, back } = split;
  split = null;
  const node = $(PANES[which].split);
  node.classList.remove('dragging');
  document.body.classList.remove('splitting');
  if (node.hasPointerCapture(id)) node.releasePointerCapture(id);
  if (back && back.isConnected && document.activeElement === document.body) back.focus({ preventScroll: true });
  // Menos de 1 px não é mudança: com zoom ou tela a 125% a largura é quebrada e o limite, arredondado para baixo
  if (cancel || width === null || Math.abs(width - startW) < 1) showPaneWidth(which, state.paneWidths[which]);
  else choosePaneWidth(which, width);
}
/** Na divisória com o foco: ←/→ 16 px (48 com Shift), Home/End os limites, Enter a largura padrão. */
function splitKey(which, event) {
  if (event.metaKey || event.ctrlKey || event.altKey || split) return;
  const step = event.shiftKey ? 48 : 16;
  const to = { ArrowLeft: () => paneWidth(which) - step, ArrowRight: () => paneWidth(which) + step, Home: () => 0, End: () => PANES[which].max }[event.key];
  if (!to && event.key !== 'Enter') return;
  event.preventDefault();
  event.stopPropagation(); // Enter e as setas não abrem nem andam na lista
  const px = to ? clampPane(which, to()) : null;
  if (px !== null && Math.abs(px - $(PANES[which].pane).getBoundingClientRect().width) < 1) return; // já está no limite: a guardada (que pode ser maior) fica
  choosePaneWidth(which, px, { soon: true });
}
function wireSplits() {
  for (const which of Object.keys(PANES)) {
    const node = $(PANES[which].split);
    node.addEventListener('mousedown', (event) => event.preventDefault()); // o teclado fica onde estava (e nada é selecionado)
    node.addEventListener('pointerdown', (event) => splitDown(which, event));
    node.addEventListener('pointermove', splitMove);
    node.addEventListener('pointerup', (event) => split && event.pointerId === split.id && endSplit());
    node.addEventListener('pointercancel', (event) => split && event.pointerId === split.id && endSplit());
    node.addEventListener('lostpointercapture', (event) => split && event.pointerId === split.id && endSplit());
    node.addEventListener('dblclick', () => choosePaneWidth(which, null));
    node.addEventListener('keydown', (event) => splitKey(which, event));
    node.addEventListener('focus', syncSplits);
    node.addEventListener('blur', () => savePaneWidths());
  }
  window.addEventListener('blur', () => endSplit());
  window.addEventListener('resize', debounce(syncSplits, 150));
}

// ---------- leitura ampliada (1.8) ----------
// O botão no fim da barra do leitor (e T) tira da vista a lista e as pastas ao lado; vale enquanto há algo aberto: j/k e a
// seguinte depois de arquivar ou apagar continuam ampliadas; fechar o leitor, trocar de pasta, buscar, filtrar, abrir
// Agendados e entrar na seleção trazem a lista de volta (closeReader, setFolder, applySearch…). Na coluna única (até
// 720 px) não existe: a mensagem já ocupa tudo.

const inSingle = () => document.body.classList.contains('single');
/** Ampliada e valendo nesta largura. */
const wideNow = () => state.readerWide && !inSingle();

function paintWideTool(button) {
  const on = state.readerWide;
  button.setAttribute('aria-pressed', on ? 'true' : 'false');
  button.title = on ? 'Mostrar a lista de novo (T ou Esc)' : 'Ampliar leitura: esconde a lista e as pastas (T)';
  setIcon(button, on ? 'restore' : 'maximize');
}
/** O botão da barra do leitor (mensagem, conversa e agendado); o clique vem pelo runAction. */
function wideTool() {
  const button = el('button', { class: 'tool wide', type: 'button', 'data-action': 'wide', 'aria-label': 'Ampliar leitura' });
  paintWideTool(button);
  return button;
}
/** Carregando ou com erro o leitor não tem barra: ampliado, uma só com o botão (para voltar pelo mouse). */
const wideBar = () => (wideNow() ? [el('div', { id: 'reader-actions', class: 'toolbar bare', role: 'toolbar', 'aria-label': 'Leitura' }, [wideTool()])] : []);

/** render: false = quem chama refaz o leitor em seguida. */
function setReaderWide(on, { render = true } = {}) {
  if (state.readerWide === on) return;
  if (on && (inSingle() || !document.body.classList.contains('reading'))) return;
  state.readerWide = on;
  // O que tinha o teclado na lista ou nas pastas vai sair da vista
  const active = document.activeElement;
  if (on && active && active !== document.body && (active.closest('#list-pane') || (active.closest('#folders-pane') && paneMode() === 'side') || active.closest('.split'))) active.blur();
  document.body.classList.toggle('reader-wide', on);
  const tool = $('#reader-actions .tool.wide');
  if (tool) paintWideTool(tool);
  // A barra só do botão entra ou sai; com a mensagem na tela o leitor não é refeito (o corpo não recarrega)
  if (render && (on ? !tool : !!$('#reader-actions.bare'))) renderReader();
  renderMenuButton();
  syncSplits();
  if (!on && (!document.activeElement || document.activeElement === document.body)) focusList();
}
const toggleReaderWide = () => setReaderWide(!state.readerWide);

// ---------- gerenciar pastas (criar, renomear/mover, apagar, marcar como lida) ----------

// As mesmas regras do motor (src/mail/validate.js e engine.js), para o erro aparecer no modal sem ir ao servidor
const FOLDER_NAME_MAX = 100;
const FOLDER_MAX_LEVEL = 7;
const FOLDER_INVISIBLE = '\\p{Cf}\\u034f\\u115f\\u1160\\u3164\\uffa0\\u2028\\u2029';
const FOLDER_NAME_BAD = new RegExp(`[\\p{Cc}${FOLDER_INVISIBLE}*%\\\\]`, 'u');
const FOLDER_INVISIBLE_RE = new RegExp(`[${FOLDER_INVISIBLE}]`, 'gu');
/** Chave de comparação de nomes (validate.folderNameKey): formas de compatibilidade, sem invisíveis nem acento, minúscula. */
const folderNameKey = (value) => String(value == null ? '' : value).normalize('NFKC').replace(FOLDER_INVISIBLE_RE, '').replace(/\s+/gu, ' ').normalize('NFD').replace(/\p{M}+/gu, '').toLowerCase().trim();
/** O nome digitado na confirmação de apagar: igual ao da pasta, com acento (NFC/NFD), espaço (NBSP) e invisíveis à parte. */
const typedName = (value) => String(value == null ? '' : value).normalize('NFKC').replace(FOLDER_INVISIBLE_RE, '').replace(/\s+/gu, ' ').trim();
const FOLDER_RESERVED = ['inbox', 'entrada', '[gmail]', '[google mail]'];
/** Conta do Gmail: pelo endereço ou pela pasta [Gmail]/[Google Mail] do servidor (domínio próprio no Google Workspace). */
function isGmailAccount() {
  const email = lower((state.info && state.info.email) || '');
  if (/@(gmail|googlemail)\.com$/.test(email)) return true;
  return (state.folders || []).some((f) => f && /^\[(gmail|google mail)\]$/i.test(String(f.path || '').split(f.delimiter || '/')[0]));
}
const BIDI_MARKS = /[‎‏‪-‮⁦-⁩]/g;
/** Nome isolado num texto que não aceita <bdi> (opção de <select>): sem marcas de direção, entre FSI e PDI. */
const isolated = (text) => `⁨${String(text == null ? '' : text).replace(BIDI_MARKS, '')}⁩`;
const isInboxPath = (path) => String(path || '').toUpperCase() === 'INBOX';
const inSubtree = (root, delim, path) => typeof path === 'string' && (path === root || (!!delim && path.startsWith(root + delim)));
/** Guarda alguma pasta do sistema dentro dela ("[Gmail]"): não renomeia, não apaga, não recebe subpasta. */
let specialCache = { list: null, paths: [] };
const specialPaths = () => {
  if (specialCache.list !== state.folders) specialCache = { list: state.folders, paths: state.folders.filter((x) => x.special || x.system).map((x) => x.path) };
  return specialCache.paths;
};
const holdsSpecial = (f) => !!f.delimiter && specialPaths().some((p) => p !== f.path && p.startsWith(f.path + f.delimiter));
// system: do sistema sem ser especial ("Importante" do Gmail, o resto de [Gmail]): só marcar como lidas
const ownFolder = (f) => !!f && !f.special && !f.system && !isInboxPath(f.path) && !f.unreachable && !holdsSpecial(f);
/** Pode receber subpasta (como o motor confere em checkParent). */
const holdsChildren = (f) => ownFolder(f) && !f.noinferiors && !!f.delimiter;
const folderDepth = (f) => Math.max(0, Number(f && f.level) || 0);
/** Delimitador do servidor para uma pasta no topo: o de qualquer pasta listada (o motor usa o do namespace). */
const topDelimiter = () => {
  const f = state.folders.find((x) => typeof x.delimiter === 'string' && x.delimiter && !isInboxPath(x.path)) || state.folders.find((x) => x.delimiter);
  return f ? f.delimiter : '';
};

/** Itens do menu da pasta (vazio = sem "…"). */
function folderActions(folder) {
  if (!folder || isGroup(folder) || folder.unreachable || state.refusedFolders.has(folder.path)) return [];
  const path = folder.path;
  const current = () => folderByPath(path) || folder;
  const items = [];
  if (holdsChildren(folder)) items.push({ label: 'Nova subpasta…', run: () => folderModal({ mode: 'create', parent: path }) });
  if (ownFolder(folder)) items.push({ label: 'Renomear ou mover…', run: () => folderModal({ mode: 'rename', folder: current() }) });
  if (!folder.noselect) items.push({ label: 'Marcar todas como lidas', run: () => markAllRead(path) });
  // Lixeira e Spam (1.7): só com mensagens (ou sem a contagem) e sem outro esvaziamento em curso
  if (emptiable(folder) && folder.total !== 0 && !state.emptying) items.push('-', { label: emptyNames(folder.special).menu, danger: true, run: () => emptyFolderFlow(path) });
  if (ownFolder(folder)) items.push('-', { label: 'Apagar pasta…', danger: true, run: () => deleteFolderFlow(path) });
  return items;
}

/** Abre o menu da linha (pelo "…", pelo botão direito no ponto do clique, ou por Shift+F10). */
function openFolderMenu(row, at = null) {
  const button = row && row.querySelector('.folder[data-path]');
  if (!button) return;
  const folder = folderByPath(button.dataset.path) || (isInboxPath(button.dataset.path) ? fallbackInbox() : null);
  const items = folder && !state.busyFolders.has(folder.path) ? folderActions(folder) : [];
  if (!items.length) return;
  const more = row.querySelector('.folder-more');
  const anchor = more && !more.hidden ? more : button;
  if (more) more.classList.add('open');
  const close = popMenu(anchor, items, { label: `Ações da pasta ${folder.name || folder.path}`, at });
  if (!close && more) more.classList.remove('open');
  // O "…" fica à vista (e aria-expanded) enquanto o menu está aberto
  if (close && more) {
    state.menu.folderMenu = true;
    more.setAttribute('aria-expanded', 'true');
    const watch = setInterval(() => {
      if (state.menu && state.menu.anchor === anchor) return;
      clearInterval(watch);
      more.classList.remove('open');
      more.setAttribute('aria-expanded', 'false');
    }, 200);
  }
}

/** Botão da pasta (ou null): o foco volta para ele quando o "…" some (ocupada) ou a linha é recriada (renomeada). */
const folderButton = (path) => {
  const row = typeof path === 'string' ? folderNodes.get(path) : null;
  const button = row && row.classList && row.classList.contains('folder-row') ? row.querySelector('.folder') : null;
  return button && button.isConnected ? button : null;
};
/** Foco perdido (no body, ou num nó que saiu da tela) vai para a pasta; quem está com o foco em outro lugar fica. */
function focusFolder(path) {
  const active = document.activeElement;
  if (state.modal || (active && active !== document.body && active.isConnected)) return;
  const button = folderButton(path) || folderButton(openPath());
  if (button) button.focus();
}

function setFolderBusy(path, text) {
  if (text) state.busyFolders.set(path, text);
  else state.busyFolders.delete(path);
  renderFolders();
}

/** A pasta pisca no painel (criada, renomeada) e fica à vista. */
function flashFolder(path) {
  const row = folderNodes.get(path);
  const button = row && row.querySelector('.folder');
  if (!button) return;
  button.classList.remove('flash');
  void button.offsetWidth; // recomeça a animação
  button.classList.add('flash');
  button.scrollIntoView({ block: 'nearest' });
  setTimeout(() => button.classList.remove('flash'), 1600);
}

/**
 * Recarga das pastas depois de uma mudança: vários 'folder-changed' seguidos (uma subárvore) viram a recarga em curso
 * e mais uma depois dela, não uma por pasta. Sem timer (a janela escondida atrasa os timers).
 */
let foldersReload = null;
function reloadFoldersSoon() {
  if (foldersReload) {
    foldersReload.again = true;
    return foldersReload.promise;
  }
  const entry = { again: false, promise: null };
  foldersReload = entry;
  entry.promise = (async () => {
    try {
      do {
        entry.again = false;
        await loadFolders();
      } while (entry.again);
    } finally {
      foldersReload = null;
    }
  })();
  return entry.promise;
}

/**
 * Confere o nome como o motor (validate.folderName + checkName + nameTaken): → { name } ou { error }. parent = o pai
 * de exibição (null = no topo); self = a pasta sendo renomeada (fica de fora da comparação e leva as filhas junto).
 */
function checkFolderName(raw, { parent = null, self = null } = {}) {
  const name = String(raw == null ? '' : raw).normalize('NFC').trim();
  if (!name) return { error: 'Dê um nome à pasta.' };
  if ([...name].length > FOLDER_NAME_MAX) return { error: `O nome da pasta pode ter até ${FOLDER_NAME_MAX} caracteres.` };
  if (FOLDER_NAME_BAD.test(name)) return { error: 'O nome não pode ter * % \\ nem caracteres invisíveis.' };
  if (name === '.' || name === '..') return { error: 'Esse nome não serve para pasta.' };
  const up = parent ? folderByPath(parent) : null;
  const delim = (up && up.delimiter) || (self && self.delimiter) || topDelimiter();
  if (delim && name.includes(delim)) return { error: `O nome não pode ter “${delim}”: é o separador de pastas deste servidor.` };
  if (!parent && FOLDER_RESERVED.includes(folderNameKey(name))) return { error: 'Esse nome é reservado pelo servidor.' };
  const below = self ? state.folders.filter((f) => inSubtree(self.path, self.delimiter, f.path)).reduce((m, f) => Math.max(m, folderDepth(f) - folderDepth(self)), 0) : 0;
  const level = up ? folderDepth(up) + 1 : self && parent === (self.parent || null) ? folderDepth(self) : 0;
  if (level + below > FOLDER_MAX_LEVEL) return { error: `As pastas podem ter até ${FOLDER_MAX_LEVEL + 1} níveis.` };
  const key = folderNameKey(name);
  const taken = state.folders.some((f) => {
    if (self && f.path === self.path) return false;
    const sibling = parent ? f.parent === parent : f.parent == null && folderDepth(f) === 0;
    if (!sibling || f.unreachable) return false;
    const last = f.delimiter ? String(f.path).split(f.delimiter).filter((x) => x !== '').pop() || f.path : f.path;
    return folderNameKey(f.name) === key || folderNameKey(last) === key;
  });
  if (taken) return { error: 'Já existe uma pasta com esse nome.' };
  return { name };
}

/**
 * "Nova pasta" (mode 'create': parent = pai sugerido, name = nome sugerido) ou "Renomear ou mover pasta" (mode
 * 'rename', folder). Nome e "Dentro de" (as pastas comuns que aceitam subpasta, sem a própria e as filhas dela); o erro
 * fica no modal, que continua aberto. → Promise com o caminho novo (depois de recarregar as pastas) ou null.
 */
function folderModal({ mode = 'create', parent = null, folder = null, name = '' } = {}) {
  return new Promise((resolve) => {
    // A caixa em que o modal abriu (1.7): a troca de caixa fecha o modal (onBoxChanged); se ainda assim o pedido sair
    // depois dela, nada vai ao motor. Com o pedido já no motor ("Salvando…"), a troca não fecha o modal: o resultado
    // dele é que fala (W5: antes saíam "Nada foi feito na pasta." e, logo depois, "Pasta “X” renomeada")
    const epoch = state.boxEpoch;
    const self = mode === 'rename' ? folder : null;
    if (mode === 'rename' && !ownFolder(self)) return resolve(null);
    const create = mode === 'create';
    const nameInput = el('input', { id: 'folder-name', class: 'input', type: 'text', maxlength: String(FOLDER_NAME_MAX), autocomplete: 'off', spellcheck: 'false', placeholder: 'Ex.: Projetos' });
    nameInput.value = self ? self.name || '' : String(name || '').slice(0, FOLDER_NAME_MAX);
    const select = el('select', { id: 'folder-parent', class: 'input' });
    const initial = self ? self.parent || '' : parent && folderByPath(parent) ? parent : '';
    const options = [el('option', { value: '', text: 'Nenhuma (no topo)' })];
    for (const f of state.folders) {
      if (!holdsChildren(f) || (self && inSubtree(self.path, self.delimiter, f.path))) continue;
      const option = el('option', { value: f.path });
      option.textContent = `${'   '.repeat(Math.min(8, folderDepth(f)))}${isolated(f.name || f.path)}`;
      options.push(option);
    }
    // Pai atual que não recebe pastas novas (a Entrada, no Dovecot sem prefixo): aparece para "ficar onde está"
    if (initial && !options.some((o) => o.value === initial)) {
      const f = folderByPath(initial);
      const option = el('option', { value: initial });
      option.textContent = isolated((f && f.name) || initial);
      options.splice(1, 0, option);
    }
    select.replaceChildren(...options);
    select.value = initial;
    const error = el('p', { id: 'folder-error', class: 'modal-error field-error', role: 'alert', hidden: true });
    const okLabel = create ? 'Criar' : 'Salvar';
    const ok = el('button', { id: 'folder-ok', class: 'btn primary', type: 'button', text: okLabel });
    let busy = false;
    let finished = false;
    const showError = (text) => {
      error.textContent = text;
      error.hidden = false;
      nameInput.setAttribute('aria-invalid', 'true');
      nameInput.focus();
    };
    const clearError = () => {
      error.hidden = true;
      nameInput.removeAttribute('aria-invalid');
    };
    nameInput.addEventListener('input', clearError);
    select.addEventListener('change', clearError);
    const submit = async () => {
      if (busy) return;
      const target = select.value || null;
      // Renomear sem mexer no "Dentro de": fica onde está (o motor recebe sem parent e troca só o último pedaço)
      const keep = !!self && select.value === initial;
      const checked = checkFolderName(nameInput.value, { parent: keep ? self.parent || null : target, self });
      if (checked.error) {
        showError(checked.error);
        return;
      }
      if (keep && checked.name === self.name) {
        finished = true;
        closeModal(null);
        resolve(null);
        return;
      }
      if (state.boxEpoch !== epoch) {
        finished = true;
        if (card.isConnected) closeModal(null);
        toast(EMPTY_BOX_GONE, { error: true });
        resolve(null);
        return;
      }
      busy = true;
      ok.disabled = true;
      ok.textContent = create ? 'Criando…' : 'Salvando…';
      clearError();
      let value;
      try {
        value = create
          ? await call('createFolder', { name: checked.name, parent: target })
          : await call('renameFolder', keep ? { folder: self.path, name: checked.name } : { folder: self.path, name: checked.name, parent: target });
      } catch (err) {
        busy = false;
        ok.disabled = false;
        ok.textContent = okLabel;
        // A conta mudou de caixa com o pedido no motor: o modal (da caixa de antes) fecha e o erro vai no aviso
        if (state.boxEpoch !== epoch) {
          finished = true;
          if (card.isConnected) closeModal(null);
          toastError(create ? 'Não foi possível criar a pasta' : 'Não foi possível renomear a pasta', err);
          resolve(null);
          return;
        }
        if (card.isConnected) showError(err.message);
        else toastError(create ? 'Não foi possível criar a pasta' : 'Não foi possível renomear a pasta', err);
        if (err.code === 'not-found') reloadFoldersSoon();
        return;
      }
      const path = value && typeof value.path === 'string' && value.path ? value.path : null;
      finished = true;
      if (card.isConnected) closeModal(null);
      const moved = !create && checked.name === self.name;
      // O motor respondeu depois de a conta mudar de servidor ou de usuário: não dá para saber em qual caixa a pasta
      // mudou — o aviso diz isso, e a pasta não pisca nem ganha o foco como se fosse da caixa nova (as pastas
      // recarregam quando a conta volta a conectar)
      if (state.boxEpoch !== epoch) {
        toast(['O servidor ', create ? 'criou' : moved ? 'moveu' : 'renomeou', ' a pasta “', el('bdi', { text: checked.name }), '”, mas a conta mudou de servidor ou de usuário enquanto isso. Confira as pastas.'], { error: true });
        resolve(null);
        return;
      }
      toast(['Pasta “', el('bdi', { text: checked.name }), create ? '” criada' : moved ? '” movida' : '” renomeada']);
      await loadFolders();
      // A conta mudou de caixa enquanto as pastas recarregavam: o "Nova pasta…" do "Mover para…" não move as UIDs da
      // caixa de antes na nova (null), e a pasta não pisca como se fosse dela
      if (state.boxEpoch !== epoch) {
        toast(BOX_CHANGED_MEANWHILE, { error: true });
        resolve(null);
        return;
      }
      if (path) {
        flashFolder(path);
        focusFolder(path);
      }
      resolve(path);
    };
    nameInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        submit();
      }
    });
    ok.addEventListener('click', submit);
    const card = el('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'modal-title' }, [
      el('h2', { id: 'modal-title', text: create ? 'Nova pasta' : 'Renomear ou mover pasta' }),
      el('label', { class: 'field' }, [el('span', { text: 'Nome' }), nameInput]),
      el('label', { class: 'field' }, [el('span', { text: 'Dentro de' }), select]),
      error,
      el('div', { class: 'modal-actions' }, [el('button', { id: 'folder-cancel', class: 'btn ghost', type: 'button', text: 'Cancelar', onclick: () => closeModal(null) }), ok]),
    ]);
    // Fechar (Esc, Cancelar, clique fora) antes de terminar = null; o pedido em voo ainda avisa no toast
    showModal(create ? 'folder-create' : 'folder-rename', card, { resolve: () => !finished && resolve(null), initialFocus: '#folder-name' });
    // Ocupado (o pedido já saiu): a troca de caixa deixa o modal para o resultado (onBoxChanged)
    folderModals.set(state.modal, () => busy);
    nameInput.select();
  });
}

/**
 * Apagar pasta: primeiro o plano do motor (dryRun), depois a confirmação — que começa no Cancelar. O pedido leva o que
 * a confirmação mostrou (expect + mode): o motor recusa se a pasta ou o modo mudaram. O editor que usa uma mensagem da
 * pasta é conferido antes do plano e de novo depois da confirmação (ele pode ter sido aberto no meio).
 */
async function deleteFolderFlow(path) {
  const folder = folderByPath(path);
  if (!ownFolder(folder) || state.busyFolders.has(path)) return;
  const inUse = () => {
    const c = state.compose;
    const uses = (ref) => !!ref && inSubtree(path, folder.delimiter, ref.folder);
    if (!c || !(uses(c.replyTo) || uses(c.forward))) return false;
    toast('Envie ou descarte o e-mail que usa uma mensagem desta pasta antes de apagá-la.', { error: true });
    return true;
  };
  if (inUse()) return;
  // O "…" some enquanto a pasta está ocupada: o foco que estava nele passa para a pasta
  const row = folderNodes.get(path);
  if (row && row.contains(document.activeElement)) folderButton(path)?.focus();
  setFolderBusy(path, 'Verificando…');
  // A caixa do plano (1.7): a conta trocou de servidor, porta ou usuário até a confirmação = nada vai ao motor (e ele
  // recusa a caixa de outro plano)
  const epoch = state.boxEpoch;
  let plan;
  try {
    plan = await call('deleteFolder', { folder: path, dryRun: true });
  } catch (err) {
    setFolderBusy(path, null);
    toastError('Não foi possível apagar a pasta', err);
    if (err.code === 'not-found') reloadFoldersSoon();
    focusFolder(path);
    return;
  }
  setFolderBusy(path, null);
  if (!plan || !['trash', 'forever', 'labels'].includes(plan.mode) || !Number.isInteger(plan.messages) || !Number.isInteger(plan.subfolders) || plan.subfolders < 0 || !boxText(plan.box)) return;
  if (state.boxEpoch !== epoch) {
    toast(EMPTY_BOX_GONE, { error: true });
    focusFolder(path);
    return;
  }
  // Outra janela foi aberta enquanto o plano vinha (assinatura, "Mover para…", outra confirmação): não fecha a dela
  if (state.modal) {
    toast(['Para apagar “', el('bdi', { text: folder.name || path }), '”, feche a janela aberta e tente de novo.'], { error: true });
    return;
  }
  const confirmed = await deleteFolderModal(folderByPath(path) || folder, plan);
  if (!confirmed || inUse()) {
    focusFolder(path);
    return;
  }
  if (state.boxEpoch !== epoch) {
    toast(EMPTY_BOX_GONE, { error: true });
    focusFolder(path);
    return;
  }
  setFolderBusy(path, 'Apagando…');
  try {
    const done = await call('deleteFolder', { folder: path, expect: plan.messages, mode: plan.mode, subfolders: plan.subfolders, box: plan.box });
    const n = done && Number.isInteger(done.messages) ? done.messages : 0;
    const mode = done && done.mode;
    if (mode === 'labels') toast('Marcador apagado');
    else if (mode === 'trash' && n > 0) toast(`Pasta apagada · ${plural(n, 'mensagem', 'mensagens')} na Lixeira`);
    else if (mode === 'forever' && n > 0) toast(`Pasta apagada · ${plural(n, 'mensagem apagada', 'mensagens apagadas')} para sempre`);
    else toast('Pasta apagada');
  } catch (err) {
    toastError('Não foi possível apagar a pasta', err);
  } finally {
    setFolderBusy(path, null);
    await reloadFoldersSoon();
    focusFolder(path);
  }
}

/** Confirmação de apagar, com o texto do plano; sem Lixeira, só habilita com o nome da pasta digitado. */
function deleteFolderModal(folder, plan) {
  return new Promise((resolve) => {
    const name = folder.name || folder.path;
    const n = plan.messages;
    const subs = Number.isInteger(plan.subfolders) ? plan.subfolders : 0;
    const bdi = () => el('bdi', { text: name });
    const count = n.toLocaleString('pt-BR');
    let text;
    if (plan.mode === 'labels') text = ['O marcador sai do Gmail. As mensagens continuam em Todos os e-mails.'];
    else if (n === 0) text = ['A pasta “', bdi(), '” está vazia e sai do servidor.'];
    else if (plan.mode === 'trash') text = [n === 1 ? 'A mensagem vai para a Lixeira — dá para recuperar de lá.' : `As ${count} mensagens vão para a Lixeira — dá para recuperar de lá.`];
    else text = [n === 1 ? 'A mensagem será apagada para sempre. Não dá para desfazer.' : `As ${count} mensagens serão apagadas para sempre. Não dá para desfazer.`];
    const forever = plan.mode === 'forever' && n > 0;
    const ok = el('button', { id: 'confirm-ok', class: 'btn danger', type: 'button', text: forever ? 'Apagar para sempre' : 'Apagar pasta', onclick: () => closeModal(true) });
    let typed = null;
    if (forever) {
      typed = el('input', { id: 'folder-confirm-name', class: 'input', type: 'text', autocomplete: 'off', spellcheck: 'false', maxlength: '200' });
      ok.disabled = true;
      typed.addEventListener('input', () => {
        ok.disabled = typedName(typed.value) !== typedName(name);
      });
      typed.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' && !ok.disabled) {
          event.preventDefault();
          closeModal(true);
        }
      });
    }
    const card = el('div', { class: 'modal', role: 'alertdialog', 'aria-modal': 'true', 'aria-labelledby': 'modal-title' }, [
      el('h2', { id: 'modal-title' }, ['Apagar a pasta “', bdi(), '”?']),
      el('p', { class: 'modal-text' }, text),
      subs ? el('p', { class: 'modal-text', text: subs === 1 ? 'Ela tem 1 subpasta, que também sai.' : `Ela tem ${subs.toLocaleString('pt-BR')} subpastas, que também saem.` }) : null,
      forever ? el('label', { class: 'field' }, [el('span', { text: 'Digite o nome da pasta para confirmar' }), typed]) : null,
      el('div', { class: 'modal-actions' }, [el('button', { id: 'confirm-cancel', class: 'btn ghost', type: 'button', text: 'Cancelar', onclick: () => closeModal(false) }), ok]),
    ]);
    showModal('folder-delete', card, { resolve: (value) => resolve(value === true), initialFocus: '#confirm-cancel', restoreFocus: () => folderButton(folder.path) });
    folderModals.set(state.modal, null);
  });
}

/**
 * Marcar tudo como lida: confirma a partir de 100 não lidas, e também sem a contagem (servidor sem LIST-STATUS, pasta
 * fora do orçamento de STATUS: podem ser milhares); otimista (volta atrás se o servidor recusar).
 */
async function markAllRead(path) {
  const folder = folderByPath(path) || (isInboxPath(path) ? fallbackInbox() : null);
  if (!folder || folder.noselect) return;
  const name = folder.name || path;
  const unseen = typeof folder.unseen === 'number' ? folder.unseen : null;
  if (unseen === null || unseen >= 100) {
    const text = unseen === null
      ? ['Todas as mensagens não lidas de “', el('bdi', { text: name }), '” ficam como lidas.']
      : [`As ${unseen.toLocaleString('pt-BR')} mensagens não lidas de “`, el('bdi', { text: name }), '” ficam como lidas.'];
    // A pergunta é da caixa de agora (1.7): a troca de caixa a fecha (onBoxChanged) e, confirmada depois dela, nada vai
    const epoch = state.boxEpoch;
    const asked = confirmModal({ title: 'Marcar todas como lidas?', text, okLabel: 'Marcar como lidas' });
    folderModals.set(state.modal, null);
    const ok = await asked;
    if (!ok) return;
    if (state.boxEpoch !== epoch) {
      toast(EMPTY_BOX_GONE, { error: true });
      return;
    }
  }
  const inbox = path === inboxPath();
  const listed = path === openPath() ? state.list.messages.filter((m) => !m.seen) : [];
  const open = state.message && path === openPath() && state.openFolder === path && !state.message.seen ? state.message : null;
  const before = { unseen: folder.unseen, list: state.list.unseen, inbox: state.inboxUnseen };
  const apply = (restore) => {
    const f = folderByPath(path);
    if (f && typeof before.unseen === 'number') f.unseen = restore ? before.unseen : 0;
    if (path === openPath() && typeof before.list === 'number' && !state.list.search) state.list.unseen = restore ? before.list : 0;
    if (inbox && typeof before.inbox === 'number') state.inboxUnseen = restore ? before.inbox : 0;
    for (const m of listed) m.seen = !restore;
    if (open) open.seen = !restore;
    renderFolders();
    renderListHead();
    renderList();
    refreshReaderActions();
  };
  apply(false);
  try {
    await call('markFolderRead', { folder: path });
    // Uma recarga das pastas no meio do pedido traz a contagem de antes do STORE: o servidor confirmou, vale o zero
    apply(false);
    toast(['Pasta “', el('bdi', { text: name }), '” marcada como lida']);
  } catch (err) {
    apply(true);
    toastError('Não foi possível marcar como lida', err);
  }
  scheduleFolders();
}

// ---------- esvaziar a Lixeira e o Spam (1.7) ----------

const EMPTY_KINDS = new Set(['trash', 'junk']);
/** A Lixeira ou o Spam da conta, que abre (o motor confere de novo e recusa o resto). */
const emptiable = (f) => !!f && EMPTY_KINDS.has(f.special) && !f.noselect && !f.unreachable;
const EMPTY_TEXTS = {
  trash: { the: 'a Lixeira', of: 'da Lixeira', it: 'esvaziá-la', title: 'Esvaziar a Lixeira?', ok: 'Esvaziar Lixeira', label: 'Esvaziar Lixeira — apaga tudo para sempre', menu: 'Esvaziar Lixeira…', done: 'Lixeira esvaziada', empty: 'A Lixeira já está vazia.' },
  junk: { the: 'o Spam', of: 'do Spam', it: 'esvaziá-lo', title: 'Esvaziar o Spam?', ok: 'Esvaziar Spam', label: 'Esvaziar Spam — apaga tudo para sempre', menu: 'Esvaziar Spam…', done: 'Spam esvaziado', empty: 'O Spam já está vazio.' },
};
const emptyNames = (kind) => EMPTY_TEXTS[kind === 'junk' ? 'junk' : 'trash'];
/** O esvaziamento em curso é o da pasta aberta: a lista mostra o progresso e não pede páginas. */
const emptyingOpen = () => !!state.emptying && state.emptying.path === openPath();
const emptyWait = () => `Espere terminar de esvaziar ${emptyNames(state.emptying && state.emptying.kind).the}.`;
const emptyProgress = (job) => `${job.done.toLocaleString('pt-BR')} de ${job.expect.toLocaleString('pt-BR')}`;
/**
 * O editor encaminha uma mensagem desta pasta (os anexos do original são lidos no envio): o Esvaziar e o "Continuar"
 * avisam e não apagam. → true se barrou.
 */
function forwardingFrom(path, kind) {
  const c = state.compose;
  if (!c || !c.forward || c.forward.folder !== path) return false;
  const names = emptyNames(kind);
  toast(`Envie ou descarte o e-mail que encaminha uma mensagem ${names.of} antes de ${names.it}.`, { error: true });
  return true;
}

/**
 * Esvaziar a Lixeira ou o Spam: o plano do motor (quantas há agora, a maior UID e a UIDVALIDITY), a confirmação com esse
 * número (começa no Cancelar) e as fatias (runEmpty). O editor que encaminha uma mensagem desta pasta barra (os anexos
 * do original são lidos no envio).
 */
async function emptyFolderFlow(path) {
  const folder = folderByPath(path);
  if (!emptiable(folder) || state.busyFolders.has(path)) return;
  if (state.emptying) {
    toast(emptyWait(), { error: true });
    return;
  }
  // Um lote da seleção (1.7) mexendo nesta pasta: o plano contaria o que ainda está saindo
  if (batchRunning(path)) {
    toast(BATCH_WAIT, { error: true });
    return;
  }
  const names = emptyNames(folder.special);
  const forwarding = () => forwardingFrom(path, folder.special);
  if (forwarding()) return;
  // O "…" some enquanto a pasta está ocupada: o foco que estava nele passa para a pasta
  const row = folderNodes.get(path);
  if (row && row.contains(document.activeElement)) folderButton(path)?.focus();
  setFolderBusy(path, 'Verificando…');
  // A caixa do plano (1.7): a conta trocou de servidor, porta ou usuário até a confirmação = nada roda
  const epoch = state.boxEpoch;
  let plan;
  try {
    plan = await call('emptyFolder', { folder: path, dryRun: true });
  } catch (err) {
    setFolderBusy(path, null);
    toastError(`Não foi possível esvaziar ${names.the}`, err);
    if (err.code === 'not-found') reloadFoldersSoon();
    return;
  }
  setFolderBusy(path, null);
  if (!plan || !Number.isInteger(plan.messages) || plan.messages < 0) return;
  if (plan.messages === 0) {
    // Vazia agora: o escopo de um esvaziar que parou também (o "Continuar" dele só diria "N apagadas" sem apagar nada)
    if (state.boxEpoch === epoch) retireEmptyRetries(path);
    toast(names.empty);
    const f = folderByPath(path);
    if (f) {
      f.total = 0;
      f.unseen = 0;
    }
    renderFolders();
    if (path === openPath()) loadList({ keep: true });
    scheduleFolders();
    return;
  }
  if (plan.canDelete === false) {
    toast('Este servidor não deixa apagar mensagens nesta pasta.', { error: true });
    return;
  }
  if (!Number.isInteger(plan.maxUid) || plan.maxUid < 1 || typeof plan.uidValidity !== 'string' || !boxText(plan.box)) return;
  // Outra janela foi aberta enquanto o plano vinha: não fecha a dela
  if (state.modal) {
    toast(`Para esvaziar ${names.the}, feche a janela aberta e tente de novo.`, { error: true });
    return;
  }
  const n = plan.messages;
  const ok = await confirmModal({
    title: names.title,
    text: n === 1 ? `A mensagem ${names.of} será apagada do servidor para sempre. Não dá para desfazer.` : `As ${n.toLocaleString('pt-BR')} mensagens ${names.of} serão apagadas do servidor para sempre. Não dá para desfazer.`,
    detail: Number.isInteger(plan.subfolders) && plan.subfolders > 0 ? `As subpastas ${names.of} ficam como estão.` : '',
    okLabel: names.ok,
    danger: true,
  });
  if (!ok || forwarding() || state.emptying || !emptiable(folderByPath(path))) return;
  if (batchRunning(path)) {
    toast(BATCH_WAIT, { error: true });
    return;
  }
  if (state.boxEpoch !== epoch) {
    toast(EMPTY_BOX_GONE, { error: true });
    return;
  }
  // O escopo novo cobre o de um esvaziar desta pasta que parou: o "Continuar" dele sai (delta-tela-2, revisão W3). Aqui e
  // não no runEmpty, que é também o caminho do próprio "Continuar"
  retireEmptyRetries(path);
  runEmpty({ path, kind: folder.special, expect: n, maxUid: plan.maxUid, uidValidity: plan.uidValidity, box: plan.box, epoch, done: 0, away: 0, left: n, awayAt: 0, unknown: false });
}

const EMPTY_BOX_GONE = 'A conta mudou desde a confirmação.';
// Avisos de esvaziar com "Continuar" (1.7): a troca de caixa tira o botão deles (onBoxChanged); um Esvaziar novo da
// mesma pasta, o dos avisos dela (retireEmptyRetries)
const emptyRetries = [];

/**
 * Um Esvaziar novo desta pasta foi confirmado (ou o plano dele diz que ela já está vazia): o escopo dos avisos de
 * esvaziar dela que pararam foi junto. O "Continuar" deles sai (o texto, com o que já tinha saído, fica), como na troca
 * de caixa: clicado, ele diria "Lixeira esvaziada · N apagadas" de um escopo que outro esvaziamento já contou.
 */
function retireEmptyRetries(path) {
  for (let i = emptyRetries.length - 1; i >= 0; i--) {
    const entry = emptyRetries[i];
    if (!entry.job || entry.job.path !== path) continue;
    emptyRetries.splice(i, 1);
    const button = entry.node.isConnected ? entry.node.querySelector('.toast-action') : null;
    if (button) button.remove();
  }
}

/**
 * Esvaziando a pasta de onde estas UIDs acabaram de sair (o "Desfazer" de um mover para a Lixeira, um lote da seleção,
 * entre duas fatias ou com o "Continuar" à vista): as do escopo não foram apagadas — não entram no "N apagadas para
 * sempre" (job.away desconta do que sumiu do escopo depois de uma fatia que caiu sem dizer quantas tirou).
 */
function noteAway(folder, part, result) {
  const jobs = new Set([state.emptying, ...emptyRetries.filter((e) => e.node.isConnected).map((e) => e.job)]);
  const from = result && Array.isArray(result.map) ? result.map.map((pair) => (Array.isArray(pair) ? pair[0] : null)) : part;
  for (const job of jobs) {
    if (!job || job.path !== folder) continue;
    job.away = (job.away || 0) + from.filter((u) => Number.isInteger(u) && u <= job.maxUid).length;
  }
}

/**
 * As fatias do esvaziamento (o motor trabalha ~8 s em cada uma e devolve o que sobrou), até não sobrar nada no escopo do
 * plano. Trocar de pasta no meio não para: a linha do painel continua "Esvaziando…". O "Continuar" do erro chama de
 * novo com o mesmo escopo, sem perguntar. O escopo é da caixa do plano (job.box, que o motor confere; job.epoch, que a
 * tela confere): a conta que muda de servidor, porta ou usuário encerra o esvaziamento sem "Continuar". A contagem
 * (job.done) soma o que cada fatia tirou — também a que parou no meio (err.deleted). A fatia que caiu sem dizer quantas
 * tirou (job.unknown; a queda depois do EXPUNGE) é contada na fatia seguinte que responde: o que o escopo perdeu desde
 * a última conta (job.left, menos as que esta tela tirou da pasta nesse meio: job.away − job.awayAt) e que ela não achou
 * mais (deleted + remaining = o escopo no começo dela). Só então: o que outro aparelho tira da Lixeira entre duas fatias
 * que responderam não é "apagado para sempre" (delta-tela-1, revisão W3). Limite: o que ele tira enquanto o aviso de uma
 * fatia desconhecida espera o "Continuar" entra na conta dela (a tela não tem como separar).
 */
async function runEmpty(job) {
  if (state.emptying) return;
  const path = job.path;
  const names = emptyNames(job.kind);
  if (job.epoch !== state.boxEpoch) {
    toast(EMPTY_BOX_GONE, { error: true });
    return;
  }
  if (!Number.isInteger(job.left)) job.left = job.expect;
  if (!Number.isInteger(job.awayAt)) job.awayAt = job.away || 0;
  state.emptying = job;
  // A mensagem aberta da pasta fecha (e a seleção da lista sai, a múltipla também); a lista some com tudo do escopo — as
  // mais antigas também estão nele, então não há página seguinte para buscar
  if (openPath() === path) clearSelection({ reader: false });
  if (openPath() === path || state.openFolder === path || (state.conv && state.conv.folder === path)) closeReader();
  if (openPath() === path) {
    const list = state.list;
    list.messages = list.messages.filter((m) => m.uid > job.maxUid);
    list.nextCursor = null;
    list.loadingMore = false;
    if (!list.search) list.total = list.messages.length;
  }
  setFolderBusy(path, 'Esvaziando…');
  renderList();
  let failure = null;
  let newer = 0;
  try {
    for (let round = 0; ; round++) {
      const r = await call('emptyFolder', { folder: path, expect: job.expect, maxUid: job.maxUid, uidValidity: job.uidValidity, box: job.box });
      const deleted = r && Number.isInteger(r.deleted) && r.deleted > 0 ? r.deleted : 0;
      const remaining = r && Number.isInteger(r.remaining) && r.remaining > 0 ? r.remaining : 0;
      newer = r && Number.isInteger(r.newer) && r.newer > 0 ? r.newer : 0;
      // Uma fatia anterior caiu sem dizer quantas tirou: as que sumiram do escopo desde a última conta e que esta fatia
      // não achou no começo dela foram aquela (menos as que esta tela tirou da pasta no meio)
      if (job.unknown) job.done += Math.max(0, job.left - ((job.away || 0) - job.awayAt) - (deleted + remaining));
      job.done = Math.min(job.expect, job.done + deleted);
      job.left = remaining;
      job.awayAt = job.away || 0;
      job.unknown = false;
      if (emptyingOpen()) renderList();
      if (!remaining) break;
      if (job.epoch !== state.boxEpoch) {
        failure = { code: 'canceled', message: EMPTY_BOX_GONE };
        break;
      }
      if (!deleted || round >= 399) {
        failure = { code: 'protocol', message: `O servidor não apagou as mensagens ${names.of}. Tente de novo mais tarde.` };
        break;
      }
    }
  } catch (err) {
    failure = err || { message: 'erro desconhecido' };
    // A fatia que parou no meio já tinha tirado estas (o motor diz quantas); sem o número, a fatia seguinte que responder
    // conta o que ela tirou
    if (err && Number.isInteger(err.deleted) && err.deleted > 0) {
      job.done = Math.min(job.expect, job.done + err.deleted);
      job.left = Math.max(0, job.left - err.deleted);
    } else job.unknown = true;
  } finally {
    state.emptying = null;
    for (const key of bodyCache.keys()) if (key.startsWith(`${path}\n`)) bodyCache.delete(key);
    const f = folderByPath(path);
    if (f && !failure) {
      f.total = newer;
      f.unseen = 0;
    }
    setFolderBusy(path, null);
    if (path === openPath()) loadList();
    else renderListHead();
    scheduleFolders();
  }
  if (!failure) {
    const stayed = newer === 1 ? ' · 1 que chegou depois ficou' : newer > 1 ? ` · ${newer.toLocaleString('pt-BR')} que chegaram depois ficaram` : '';
    toast(`${names.done} · ${plural(job.done, 'mensagem apagada', 'mensagens apagadas')} para sempre${stayed}`);
    return;
  }
  // A conta mudou de caixa no meio (o evento 'account' com outra box): o escopo é de outra caixa — sem "Continuar"
  const boxGone = job.epoch !== state.boxEpoch;
  const message = boxGone ? EMPTY_BOX_GONE : failure.message || 'erro desconhecido';
  if (boxGone && job.done > 0) {
    toast(`Não foi possível terminar de esvaziar ${names.the}: ${message} · ${emptyProgress(job)} já saíram`, { error: true, sticky: true });
    return;
  }
  // O escopo não vale mais (a pasta mudou, chegaram mais do que o plano mostrou, a pasta sumiu): só o aviso
  if (boxGone || ['canceled', 'invalid', 'not-found', 'unsupported'].includes(failure.code)) {
    toast(message, { error: true });
    if (failure.code === 'not-found') reloadFoldersSoon();
    return;
  }
  offerEmptyRetry(job, message);
}

/**
 * O aviso do esvaziar que parou, com "Continuar" (o mesmo escopo, sem perguntar). O Continuar leva o job de agora (com o
 * away de um "Desfazer" feito com o aviso à vista) e confere de novo o que o Esvaziar confere (tela-1, revisão W2): um
 * lote da seleção mexendo na pasta (apagaria para sempre as que ele está tirando dela), o editor que encaminha uma
 * mensagem dela, outro esvaziamento em curso e o plano desta pasta sendo pedido de novo. Barrado, avisa (o plano não:
 * a pergunta dele vem logo) e o mesmo aviso volta com o mesmo "Continuar".
 */
function offerEmptyRetry(job, message) {
  const names = emptyNames(job.kind);
  const again = {
    label: 'Continuar',
    run: () => {
      if (job.epoch !== state.boxEpoch) {
        toast(EMPTY_BOX_GONE, { error: true });
        return;
      }
      let blocked = true;
      if (state.emptying) toast(emptyWait(), { error: true });
      else if (batchRunning(job.path)) toast(BATCH_WAIT, { error: true });
      // O Esvaziar desta pasta pedindo o plano de novo ("Verificando…"): ele decide (a pergunta vem com a contagem nova)
      else if (state.busyFolders.has(job.path)) blocked = true;
      else if (!forwardingFrom(job.path, job.kind)) blocked = false;
      if (blocked) offerEmptyRetry(job, message);
      else runEmpty({ ...job });
    },
  };
  const shown = job.done > 0
    ? toast(`Não foi possível terminar de esvaziar ${names.the}: ${message} · ${emptyProgress(job)} já saíram`, { error: true, sticky: true, action: again })
    : toast(`Não foi possível esvaziar ${names.the}: ${message}`, { error: true, action: again });
  for (let i = emptyRetries.length - 1; i >= 0; i--) if (!emptyRetries[i].node.isConnected || emptyRetries[i].node.classList.contains('leaving')) emptyRetries.splice(i, 1);
  if (shown && shown.node) emptyRetries.push({ node: shown.node, epoch: job.epoch, job });
}

/** "Esvaziar" no cabeçalho da Lixeira e do Spam: '-' (não aparece), 'on' ou 'busy' (um esvaziamento em curso). */
function emptyKey() {
  const f = currentFolder();
  const list = state.list;
  if (!emptiable(f) || list.search) return '-';
  if (state.emptying && state.emptying.path === f.path) return 'busy';
  // Sem linhas: carregando vale a contagem do painel (o fim do esvaziamento a deixa certa; sem ela, só depois da página)
  if (!list.messages.length && (list.loading ? f.total === 0 || (f.total == null && list.total == null) : list.total === 0)) return '-';
  return state.emptying ? 'busy' : 'on';
}
function emptyTool() {
  const key = emptyKey();
  if (key === '-') return null;
  const f = currentFolder();
  const names = emptyNames(f.special);
  const busy = key === 'busy';
  return el('button', {
    class: 'btn ghost small empty-folder',
    type: 'button',
    title: names.label,
    'aria-label': names.label,
    'aria-disabled': busy ? 'true' : null,
    onclick: () => {
      if (state.emptying) toast(emptyWait(), { error: true });
      else emptyFolderFlow(f.path);
    },
  }, [icon('trash'), el('span', { text: 'Esvaziar' })]);
}

/** "Mover para…" (botão Mover e tecla V): seletor sem a pasta aberta; "Nova pasta…" cria e já move. */
async function moveTo(uids, { from = openPath() } = {}) {
  const list = uidList(uids);
  const shown = openPath();
  if (!list.length || !from) return;
  let dest = await pickFolder({ title: list.length === 1 ? 'Mover para…' : `Mover ${list.length.toLocaleString('pt-BR')} mensagens para…`, exclude: [from], create: true });
  if (dest && typeof dest === 'object') dest = await folderModal({ mode: 'create', name: dest.name });
  if (typeof dest !== 'string' || !dest || dest === from || openPath() !== shown) return;
  moveMessages(list, { folder: dest }, { folder: from });
}

// Arrastar uma mensagem da lista para uma pasta do painel: a linha leva só este tipo (nada de text/plain para fora)
const DRAG_TYPE = 'application/x-palette-mail';
const isMailDrag = (event) => !!event.dataTransfer && Array.from(event.dataTransfer.types || []).includes(DRAG_TYPE);
// Marca do arrasto em curso desta tela: o drop só aceita o que saiu do dragstart daqui (o Chromium leva tipos próprios
// entre apps, e uma página no navegador poderia montar um arrasto com este tipo)
let dragToken = null;
const newDragToken = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
// Arrasto da seleção (1.7): o dataTransfer leva só { token, kind: 'selection' }; as linhas ficam aqui, no instantâneo
// (selectionSnapshot) tirado no dragstart, e o drop só vale com a mesma marca
let dragSnap = null;
/** A pílula do arrasto ("3 conversas", "12 mensagens"): fora da tela, vira a imagem do arrasto e sai logo depois. */
function dragPill(event, text) {
  const pill = el('div', { class: 'drag-pill', 'aria-hidden': 'true', text });
  document.body.append(pill);
  try {
    event.dataTransfer.setDragImage(pill, 14, 14);
  } catch {
    /* sem imagem própria: a do navegador */
  }
  // setTimeout, não requestAnimationFrame: a janela escondida (testes) não pinta quadros e a pílula ficaria
  setTimeout(() => pill.remove(), 0);
}
let dropTarget = null;
function setDropTarget(node) {
  if (dropTarget === node) return;
  if (dropTarget) dropTarget.classList.remove('drop-target');
  dropTarget = node;
  if (node) node.classList.add('drop-target');
}
/** Pasta sob o ponteiro que pode receber (abre, não é a aberta, não está ocupada) ou null. */
function dropTargetOf(event) {
  const button = event.target && event.target.closest ? event.target.closest('.folder[data-path]') : null;
  if (!button || button.getAttribute('aria-disabled') === 'true') return null;
  const path = button.dataset.path;
  const f = folderByPath(path);
  if (!f || f.noselect || state.refusedFolders.has(path) || state.busyFolders.has(path) || path === openPath()) return null;
  return button;
}

// ---------- lista ----------

/**
 * O servidor disse que a pasta aberta não existe (apagada ou renomeada em outro aparelho): avisa, volta para a Entrada
 * e recarrega as pastas. Se a lista nova ainda traz a pasta (o servidor lista, mas não abre), ela fica marcada e sem
 * abrir nesta sessão — clicar de novo repetiria o vaivém. false = era a própria Entrada (fica o erro na lista).
 */
function folderGone(path) {
  const inbox = inboxPath();
  if (path === inbox || String(path).toUpperCase() === 'INBOX') return false;
  const f = folderByPath(path);
  const name = (f && f.name) || path;
  toast(`A pasta “${name}” não abriu: o servidor diz que ela não existe. Voltando para a Entrada.`, { error: true });
  state.folders = state.folders.filter((x) => x.path !== path || x.unreachable);
  setFolder(inbox, { force: true });
  loadFolders().then(() => {
    if (!state.folders.some((x) => x.path === path && !x.unreachable)) return;
    state.refusedFolders.add(path);
    renderFolders();
  });
  return true;
}

/**
 * Pedido de uma página da lista ou da busca: as duas paginam igual (cursor "<uidValidity>.<uid>" = as mensagens abaixo
 * dessa UID; skipped = as que o servidor não entregou), então a recarga e o "carregar mais" servem às duas.
 */
function pageRequest(folder, search, cursor, limit) {
  if (!search) return call('list', { folder, cursor, limit });
  const params = { folder, query: search.query, body: !!search.body && !!search.query, cursor, limit };
  if (search.filters && filtersOn(search.filters)) params.filters = engineFilters(search.filters);
  return call('search', params);
}

/**
 * Carrega a 1ª página (ou a busca). keep = recarga em segundo plano: mantém o que já está na tela e a seleção. atLeast =
 * quantas mensagens novas a recarga deve trazer além das que a lista tem (o Desfazer de um lote); a lista também guarda
 * um pedido pendente (list.refreshAtLeast, wantRows) que vale até uma recarga com keep terminar.
 */
async function loadList({ keep = false, atLeast = 0 } = {}) {
  const folder = openPath();
  if (!folder) return;
  // Esvaziando esta pasta (1.7): nada de página (traria de volta as que estão saindo); o fim do esvaziamento recarrega
  if (emptyingOpen()) {
    state.list.stale = true;
    renderList();
    return;
  }
  const token = ++listToken;
  const list = state.list;
  const search = list.search;
  const need = keep ? Math.max(atLeast, list.refreshAtLeast || 0) : 0;
  const limit = keep ? Math.min(100, Math.max(50, list.messages.length + need)) : 50;
  // A recarga com keep e linhas na tela (delta-tela-6, revisão W3): o "carregar mais" espera ela terminar (list.refreshing)
  // e então pede a página seguinte (list.moreWanted) — o resultado dele, que chegasse no meio ou depois, se misturaria
  // com o dela (o cursor voltava para o de antes e a página vinha de novo; com a recarga que recomeça, as de baixo do
  // cursor velho emendavam no novo e as do meio ficavam num buraco). O "carregar mais" em curso agora é descartado
  // (listToken): continua depois dela
  if (keep && list.messages.length) {
    if (list.loadingMore && !list.moreWanted) list.moreWanted = true;
    list.refreshing = token;
  } else {
    list.refreshing = 0;
    list.moreWanted = false;
  }
  list.loadingMore = false;
  if (!keep) list.moreError = null;
  if (!keep || !list.messages.length) {
    list.loading = true;
    list.error = null;
    if (!keep) {
      list.messages = [];
      list.nextCursor = null;
    }
    renderList();
  }
  // Até onde a lista já tinha ido (páginas seguintes): a recarga refaz só a 1ª página
  const prevCursor = list.nextCursor;
  const prevEnded = !prevCursor && !list.cursorLost && list.messages.length > 0;
  // Até onde a lista já cobria por cima: a maior UID que ela mostrava, o começo de cada página seguinte e o cursor (UIDs
  // que existiam; com as do topo recusadas pelo servidor, a maior mostrada fica abaixo delas). A recarga com keep tem de
  // encostar nisso
  const oldTop = Math.max(
    list.messages.reduce((top, m) => Math.max(top, m.uid), 0),
    list.pages.reduce((top, p) => Math.max(top, p.from || 0), 0),
    (parseCursor(prevCursor) || { uid: 0 }).uid,
  );
  let dropped = false;
  try {
    const page = await pageRequest(folder, search, null, limit);
    if (token !== listToken) return;
    const fresh = Array.isArray(page && page.messages) ? page.messages.filter((m) => m && Number.isInteger(m.uid)) : [];
    let next = parseCursor(page.nextCursor);
    const prev = parseCursor(prevCursor);
    const validity = typeof page.uidValidity === 'string' ? page.uidValidity : next ? next.v : null;
    // Outra caixa (1.7: a conta trocou de servidor, porta ou usuário) é outra pasta, mesmo com a mesma UIDVALIDITY
    const box = boxText(page.box);
    // Página de uma caixa que a conta deixou (o pedido saiu antes de o motor trocar de servidor): não entra. A lista fica
    // em esqueleto; a volta ao 'online' da caixa nova (setConn) pede de novo
    if (box && state.retiredBoxes.has(box) && box !== boxText(state.info && state.info.box)) {
      dropped = true;
      return;
    }
    const sameBox = !box || !list.box || list.box === box;
    const sameFolder = sameBox && (!validity || ((!list.uidValidity || list.uidValidity === validity) && (!prev || prev.v === validity)));
    // sel-1 (revisão W2): mais mensagens novas do que cabem numa página acima da maior UID de antes (o Desfazer de um
    // lote de 150, muitas chegando de uma vez): a 1ª página não encosta no que a lista tinha, e as do meio ficariam fora
    // dela para sempre (o cursor continua o antigo). Pede as seguintes, 100 por vez e no máximo ceil(need/100)+1, até
    // encostar; não encostou (limite, erro, a pasta mudou no meio) = como a recarga sem keep, que continua do que veio.
    let last = page;
    let extraSkipped = 0;
    let gap = false;
    if (keep && next && sameFolder && (list.messages.length || prev) && oldTop > 0 && next.uid > oldTop) {
      const have = new Set(fresh.map((m) => m.uid));
      for (let left = Math.ceil(need / 100) + 1; next && next.uid > oldTop && left > 0; left--) {
        let more;
        try {
          more = await pageRequest(folder, search, last.nextCursor, 100);
        } catch {
          break;
        }
        if (token !== listToken) return;
        if (!more || (validity && typeof more.uidValidity === 'string' && more.uidValidity !== validity) || (box && boxText(more.box) && boxText(more.box) !== box)) break;
        for (const m of Array.isArray(more.messages) ? more.messages : []) {
          if (!m || !Number.isInteger(m.uid) || have.has(m.uid)) continue;
          have.add(m.uid);
          fresh.push(m);
        }
        extraSkipped += skippedOf(more);
        last = more;
        next = parseCursor(more.nextCursor);
      }
      gap = !!next && next.uid > oldTop;
    }
    if (keep && next && sameFolder && !gap && (list.messages.length || prev)) {
      // A página nova cobre as UIDs a partir de next.uid; as já carregadas abaixo disso (páginas seguintes) continuam
      // valendo embaixo dela, e a lista continua de onde já tinha chegado (sem refazer páginas, nem as vazias)
      const have = new Set(fresh.map((m) => m.uid));
      const tail = list.messages.filter((m) => m.uid < next.uid && !have.has(m.uid));
      list.messages = fresh.concat(tail);
      // Mesmo cursor de antes (prev.uid === next.uid) também continua: o erro da página seguinte e as vazias valem
      const further = prev ? prev.uid <= next.uid : prevEnded;
      if (further) {
        list.nextCursor = prevCursor;
        // Só as páginas inteiras abaixo da nova: as recusadas das outras já entram no skipped da página nova
        list.pages = list.pages.filter((p) => p.from <= next.uid);
      } else {
        list.nextCursor = last.nextCursor;
        list.pages = [];
        list.moreError = null;
        list.cursorLost = false;
        list.emptyPages = !list.messages.length ? 1 : 0;
      }
    } else {
      // UIDVALIDITY nova ou outra caixa (1.7): a mesma UID pode ser outra mensagem — a seleção não vale mais, e a
      // mensagem aberta desta pasta (ou a conversa dela; de outra caixa, qualquer uma) fecha: o leitor agiria nela
      if (!sameFolder && list === state.list) {
        clearSelection();
        if (!sameBox || state.openFolder === folder || (state.conv && state.conv.folder === folder)) closeReader();
        for (const key of [...bodyCache.keys()]) if (!sameBox || key.startsWith(`${folder}\n`)) bodyCache.delete(key);
      }
      list.messages = fresh;
      list.nextCursor = last.nextCursor || null;
      list.pages = [];
      list.moreError = null;
      list.cursorLost = !!last.cursorLost;
      list.emptyPages = !list.messages.length && list.nextCursor ? 1 : 0;
    }
    if (keep) list.refreshAtLeast = 0;
    if (validity || !sameBox) list.uidValidity = validity;
    if (box) list.box = box;
    list.skippedHead = skippedOf(page) + extraSkipped;
    list.total = typeof page.total === 'number' ? page.total : null;
    list.unseen = typeof page.unseen === 'number' ? page.unseen : null;
    list.canTag = typeof page.canTag === 'boolean' ? page.canTag : null;
    list.tagKeywords = Array.isArray(page.tagKeywords) ? page.tagKeywords.filter((k) => typeof k === 'string').slice(0, 50) : null;
    list.error = null;
    // A contagem do painel acompanha a página (1.7: o "Esvaziar…" do menu da pasta decide por ela)
    if (!search && typeof page.total === 'number') {
      const f = folderByPath(folder);
      if (f) f.total = page.total;
    }
    if (!search && typeof page.unseen === 'number') {
      const f = folderByPath(folder);
      if (f) f.unseen = page.unseen;
      if (folder === inboxPath()) state.inboxUnseen = page.unseen;
      renderFolders();
    }
  } catch (err) {
    if (token !== listToken) return;
    if (err.code === 'not-found' && folderGone(folder)) return;
    if (!keep || !list.messages.length) list.error = err;
  } finally {
    if (token === listToken && list.refreshing === token) list.refreshing = 0;
    if (token === listToken && !dropped) {
      list.loading = false;
      // O "carregar mais" pedido durante a recarga (rolar até o fim, o botão): agora, do cursor que ela deixou
      const wanted = list.moreWanted;
      list.moreWanted = false;
      renderList();
      if (wanted) loadMore({ force: wanted === 'force' });
      fillViewport();
      if (list.stale) {
        list.stale = false;
        scheduleListRefresh();
      }
    }
  }
}
/** A próxima recarga com keep desta lista tem de trazer pelo menos n mensagens novas (as que o Desfazer devolveu). */
function wantRows(n) {
  const list = state.list;
  if (Number.isInteger(n) && n > 0) list.refreshAtLeast = Math.max(list.refreshAtLeast || 0, n);
}
// Com um lote da seleção (1.7) em curso nesta pasta, a recarga espera o fim dele (o motor avisa a cada pedaço e a lista
// piscaria as que ainda não saíram): o lote recarrega uma vez no fim
const scheduleListRefresh = debounce(() => {
  if (batchRunning(openPath())) {
    state.list.sel.reloadAfterBatch = true;
    return;
  }
  loadList({ keep: true });
}, 400);

/**
 * Próxima página (rolagem infinita). Página que não trouxe nada (o servidor recusou entregar todas) conta em
 * emptyPages: depois de AUTO_EMPTY_PAGES seguidas, só o botão "Carregar mais" (force) continua — rolar ou a lista curta
 * não pedem página atrás de página sozinhos. Depois de um erro, também só o botão ("Tentar de novo"): rolar não repete
 * (no BYE do servidor, cada tentativa abre duas conexões).
 */
async function loadMore({ force = false } = {}) {
  const list = state.list;
  const folder = openPath();
  if (!folder || !list.nextCursor || list.loadingMore || list.loading || emptyingOpen()) return;
  if (!force && (list.moreError || list.emptyPages >= AUTO_EMPTY_PAGES)) return;
  // A recarga com keep em curso (delta-tela-6): fica pedido para o fim dela (o rodapé já diz "Carregando mais…")
  if (list.refreshing) {
    const was = list.moreWanted;
    list.moreWanted = force ? 'force' : was || true;
    if (!was) renderListFoot();
    return;
  }
  if (force) list.emptyPages = 0;
  const token = listToken;
  const cursor = list.nextCursor;
  list.loadingMore = true;
  list.moreError = null;
  if (list.messages.length) renderListFoot();
  else renderList();
  try {
    const page = await pageRequest(folder, list.search, cursor, 50);
    if (token !== listToken) return;
    const have = new Set(list.messages.map((m) => m.uid));
    const more = (Array.isArray(page && page.messages) ? page.messages : []).filter((m) => m && Number.isInteger(m.uid) && !have.has(m.uid));
    list.messages.push(...more);
    list.nextCursor = page.nextCursor || null;
    list.cursorLost = !!page.cursorLost;
    const from = parseCursor(cursor);
    list.pages.push({ from: from ? from.uid : 0, skipped: skippedOf(page) });
    list.emptyPages = more.length ? 0 : list.emptyPages + 1;
    if (typeof page.total === 'number') list.total = page.total;
  } catch (err) {
    if (token !== listToken) return;
    if (err.code === 'not-found' && folderGone(folder)) return;
    list.moreError = err;
  } finally {
    if (token === listToken) {
      list.loadingMore = false;
      renderList();
      if (!list.moreError) fillViewport();
    }
  }
}

/** Lista mais curta que a área visível: busca a próxima página sem esperar rolagem (nunca em páginas vazias sem fim). */
function fillViewport() {
  const box = $('#list');
  const list = state.list;
  if (!list.nextCursor || list.loadingMore || list.loading || list.refreshing || list.moreError || list.emptyPages >= AUTO_EMPTY_PAGES || emptyingOpen()) return;
  if (box.scrollHeight <= box.clientHeight + 120) loadMore();
}

/**
 * Cabeçalho da lista em três partes — título, subtítulo e ferramentas —, que cada visão (pasta, busca e, na 1.6.0,
 * filtros e agendados) preenche: { title, sub (texto ou lista de textos e nós), toolsKey, tools() → nós, update(nó) }.
 * As ferramentas só são refeitas quando toolsKey muda (o foco num botão delas não se perde a cada recarga).
 */
function listHeadParts() {
  if (inScheduled()) return scheduledHeadParts();
  if (selecting()) return selectionHeadParts();
  const list = state.list;
  const name = openName();
  if (list.search) {
    let found;
    if (list.loading) found = 'Buscando…';
    else if (typeof list.total === 'number') found = plural(list.total, 'encontrada', 'encontradas');
    else if (list.nextCursor) found = `${list.messages.length.toLocaleString('pt-BR')}+ encontradas`;
    else found = plural(list.messages.length, 'encontrada', 'encontradas');
    const search = list.search;
    const body = !!search.body;
    const query = search.query || '';
    const filters = search.filters || emptyFilters();
    // “texto” · Não lidas · Com estrela · em Entrada · 34 encontradas
    const sub = [];
    if (query) sub.push('“', el('bdi', { text: query }), '” · ');
    for (const label of filterLabels(filters)) sub.push(...label, ' · ');
    sub.push('em ', el('bdi', { text: name }), ` · ${found}`);
    return {
      title: 'Resultados',
      sub,
      toolsKey: `search|${body}|${!!query}|${filtersOn(filters)}|${groupKey()}`,
      tools: () => [
        query
          ? el('button', {
            class: `chip${body ? ' on' : ''}`,
            type: 'button',
            title: 'Buscar também no texto das mensagens (pode demorar em caixas grandes)',
            text: 'No corpo também',
            'aria-pressed': body ? 'true' : 'false',
            onclick: () => state.list.search && runSearch(state.list.search.query, !state.list.search.body),
          })
          : null,
        el('button', { class: 'icon-btn small refresh', type: 'button', title: 'Atualizar', 'aria-label': 'Atualizar', onclick: () => loadList({ keep: true }) }, [icon('refresh')]),
        query
          ? el('button', { class: 'icon-btn small search-x', type: 'button', title: 'Limpar busca (Esc)', 'aria-label': 'Limpar busca', onclick: () => clearSearch() }, [icon('close')])
          : el('button', { class: 'icon-btn small search-x', type: 'button', title: 'Limpar filtros', 'aria-label': 'Limpar filtros', onclick: () => clearFilters() }, [icon('close')]),
        groupTool(),
      ].filter(Boolean),
      update: (tools) => {
        const button = $('.refresh', tools);
        if (button) button.classList.toggle('spinning', !!list.loading);
      },
    };
  }
  const sub = [];
  if (emptyingOpen()) sub.push(`Esvaziando… ${emptyProgress(state.emptying)}`);
  else {
    if (typeof list.total === 'number') sub.push(plural(list.total, 'mensagem', 'mensagens'));
    if (typeof list.unseen === 'number' && list.unseen > 0) sub.push(plural(list.unseen, 'não lida', 'não lidas'));
  }
  return {
    title: name,
    sub: sub.join(' · '),
    toolsKey: `folder|${groupKey()}|${emptyKey()}`,
    tools: () => [
      emptyTool(),
      groupTool(),
      el('button', {
        class: 'icon-btn small refresh',
        type: 'button',
        title: 'Atualizar',
        'aria-label': 'Atualizar',
        onclick: () => {
          loadList({ keep: true });
          scheduleFolders();
        },
      }, [icon('refresh')]),
    ].filter(Boolean),
    update: (tools) => {
      const button = $('.refresh', tools);
      if (button) button.classList.toggle('spinning', !!list.loading);
    },
  };
}

// "Agrupar conversas" no cabeçalho da lista (fora de Rascunhos e Spam): liga e desliga para o app inteiro
const groupKey = () => (groupable() ? (conversationsOn() ? 'on' : 'off') : '-');
function groupTool() {
  if (!groupable()) return null;
  const on = conversationsOn();
  return el('button', {
    class: `icon-btn small group-toggle${on ? ' on' : ''}`,
    type: 'button',
    title: 'Agrupar conversas',
    'aria-label': 'Agrupar conversas',
    'aria-pressed': on ? 'true' : 'false',
    onclick: () => setConversations(!conversationsOn(), { announce: true }),
  }, [icon('threads')]);
}

let listHead = null; // { title, sub, tools, toolsKey, sig }: os nós fixos do cabeçalho
function renderListHead() {
  const head = $('#list-head');
  if (!listHead || !head.contains(listHead.title)) {
    listHead = { title: el('h2'), sub: el('span', { class: 'list-sub' }), tools: el('div', { class: 'list-tools' }), toolsKey: null, sig: null };
    head.replaceChildren(el('div', { class: 'list-title' }, [listHead.title, listHead.sub]), listHead.tools);
  }
  const parts = listHeadParts();
  const sub = Array.isArray(parts.sub) ? parts.sub : [parts.sub || ''];
  const sig = JSON.stringify([parts.title, sub.map((p) => (typeof p === 'string' ? p : p.textContent))]);
  if (sig !== listHead.sig) {
    listHead.sig = sig;
    listHead.title.textContent = parts.title || '';
    listHead.sub.replaceChildren(...sub);
  }
  if (parts.toolsKey !== listHead.toolsKey) {
    listHead.toolsKey = parts.toolsKey;
    // O botão com o foco (o Esvaziar que passa a ocupado, o agrupar…) volta a ter o foco no novo com o mesmo rótulo
    const active = document.activeElement;
    const label = active && listHead.tools.contains(active) ? active.getAttribute('aria-label') : null;
    const wasEmpty = !!(label && (active.classList.contains('empty-folder') || active.classList.contains('sel-all') || active.classList.contains('sel-clear') || active.classList.contains('sel-tool')));
    listHead.tools.replaceChildren(...(parts.tools ? parts.tools() : []));
    const same = label ? Array.from(listHead.tools.querySelectorAll('button')).find((b) => b.getAttribute('aria-label') === label) : null;
    if (same) same.focus();
    else if (wasEmpty) $('#list').focus(); // a pasta ficou vazia e o Esvaziar saiu: o foco vai para a lista
  }
  if (parts.update) parts.update(listHead.tools);
}

// ---------- linhas da lista (RowModel) ----------
// Cada linha da lista vem de um RowModel: { key (texto único na lista), uids (as mensagens da linha, a mais nova
// primeiro; vazio no agendado), who, whoTitle, avatar { text, key }, subject, date, unread, flagged, answered, attach,
// tags [{ label, color }], count, status, label (aria) }. Adaptadores: mensagem, conversa (várias mensagens da pasta,
// chave da mais nova: uma conversa de uma mensagem é a mesma linha) e agendado (1.6.0). A linha guarda data-uid (a mais
// nova) e, com mais de uma, data-uids.

const subjectText = (s) => (s && String(s).trim() ? String(s) : '(sem assunto)');
function recipientsWho(to) {
  const list = Array.isArray(to) ? to : [];
  return list.length ? `Para: ${addrLabel(list[0])}${list.length > 1 ? ` +${list.length - 1}` : ''}` : 'Sem destinatário';
}

function messageRow(m, outgoing) {
  const to = Array.isArray(m.to) ? m.to : [];
  const who = outgoing ? recipientsWho(to) : addrLabel(m.from) || 'Sem remetente';
  const subject = subjectText(m.subject);
  return {
    key: `u:${m.uid}`,
    uids: [m.uid],
    who,
    whoTitle: outgoing ? to.map(addrFull).join(', ') : addrFull(m.from),
    avatar: outgoing ? { text: initials(addrLabel(to[0])), key: to.length ? to[0].address || to[0].name : '' } : { text: initials(addrLabel(m.from)), key: m.from ? m.from.address || m.from.name : '' },
    subject,
    date: m.date || null,
    unread: !m.seen,
    flagged: !!m.flagged,
    answered: !!m.answered,
    attach: !!m.hasAttachments,
    tags: rowTags(m.keywords),
    count: 1,
    status: null,
    label: `${m.seen ? '' : 'Não lida. '}${who}. ${subject}.${tagsLabel(m.keywords)} ${listDate(m.date)}`,
  };
}

/** Conversa: mensagens da pasta (qualquer ordem). Uma só = a linha da mensagem. */
function conversationRow(members, outgoing) {
  const list = (Array.isArray(members) ? members : []).filter((m) => m && Number.isInteger(m.uid)).sort((a, b) => a.uid - b.uid);
  if (list.length <= 1) return list.length ? messageRow(list[0], outgoing) : null;
  const newest = list[list.length - 1];
  const me = ownAddress();
  let who;
  if (outgoing) who = recipientsWho(newest.to);
  else {
    // Quem escreveu, do mais antigo ao mais novo, sem repetir; com dois ou mais, só o primeiro nome; eu = "você"
    const names = [];
    const seen = new Set();
    for (const m of list) {
      const a = m.from || {};
      const id = lower(a.address || a.name);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      names.push(me && lower(a.address) === me ? 'você' : addrLabel(a));
    }
    who = names.length > 1 ? names.map((n) => (n === 'você' ? n : n.split(/\s+/)[0])).join(', ') : names[0] || 'Sem remetente';
  }
  const unread = list.filter((m) => !m.seen).length;
  const subject = subjectText(list[0].subject);
  const base = messageRow(newest, outgoing);
  // Etiquetas de qualquer mensagem da conversa (cada uma uma vez)
  const keywords = [...new Set(list.flatMap((m) => (Array.isArray(m.keywords) ? m.keywords : [])))];
  return {
    ...base,
    tags: rowTags(keywords),
    key: `u:${newest.uid}`,
    uids: list.map((m) => m.uid).reverse(),
    who,
    whoTitle: who,
    subject,
    unread: unread > 0,
    flagged: list.some((m) => m.flagged),
    answered: list.some((m) => m.answered),
    attach: list.some((m) => m.hasAttachments),
    count: list.length,
    label: `Conversa com ${list.length} mensagens${unread ? `, ${plural(unread, 'não lida', 'não lidas')}` : ''}. ${who}. ${subject}.${tagsLabel(keywords)} ${listDate(newest.date)}`,
  };
}

/** Agendado (1.6.0): { id, to, subject, sendAt }, com o texto do estado já pronto (status). */
function scheduledRow(job, status = 'Agendado') {
  const to = Array.isArray(job && job.to) ? job.to : [];
  const who = recipientsWho(to);
  const subject = subjectText(job && job.subject);
  return {
    key: `j:${String((job && job.id) || '')}`,
    uids: [],
    who,
    whoTitle: to.map(addrFull).join(', '),
    avatar: { text: initials(addrLabel(to[0])), key: to.length ? to[0].address || to[0].name : '' },
    subject,
    date: (job && job.sendAt) || null,
    unread: false,
    flagged: false,
    answered: false,
    attach: false,
    tags: [],
    count: 1,
    status: String(status || ''),
    label: `${who}. ${subject}. ${status}`,
  };
}

/**
 * Conversas da lista (MailThreads.group sobre as mensagens carregadas), refeitas só quando a lista muda (outra lista ou
 * outro tamanho) ou o agrupamento liga/desliga. Sem agrupar: uma por mensagem. A paginação continua por mensagem: a
 * conversa que atravessa páginas junta as partes quando a seguinte chega (a chave, a UID mais nova, não muda).
 */
function listConversations() {
  const list = state.list;
  const on = groupingHere();
  const sig = `${on ? 1 : 0}|${list.messages.length}|${ownAddress()}`;
  if (list.convs && list.convsOf === list.messages && list.convsSig === sig) return list.convs;
  const me = ownAddress();
  list.convs = on ? MailThreads.group(list.messages, { self: me ? [me] : [] }) : list.messages.map((m) => ({ key: m.uid, members: [m] }));
  list.convsOf = list.messages;
  list.convsSig = sig;
  return list.convs;
}

/** As linhas da lista na ordem da tela: uma por conversa (ou por mensagem, sem agrupar). */
const listRowModels = () => {
  const outgoing = outgoingFolder();
  return listConversations().map((c) => (c.members.length > 1 ? conversationRow(c.members, outgoing) : messageRow(c.members[0], outgoing)));
};

/** A mensagem que abre ao escolher uma linha: a não lida mais antiga dela, senão a mais nova (uids: a mais nova primeiro). */
function initialUid(uids) {
  const list = uidList(uids);
  if (list.length < 2) return list[0] || null;
  const unread = list.map(findMessage).filter((m) => m && !m.seen);
  return unread.length ? Math.min(...unread.map((m) => m.uid)) : list[0];
}
const rowUids = new WeakMap(); // linha → uids do RowModel dela (seleção e "mostrar a linha")

/** Id da linha para o aria-activedescendant (a chave não muda numa linha: a conversa que ganha resposta é outra linha). */
const rowDomId = (key) => (/^u:\d+$/.test(key) ? `msg-u-${key.slice(2)}` : null);

function createRow(model) {
  // A caixa da seleção (1.7) fica por cima do avatar, fora dele (o avatar troca de texto), e só aparece no modo
  return el('div', { class: 'msg', role: 'option', id: rowDomId(model.key), 'data-key': model.key, 'aria-selected': 'false', draggable: 'true' }, [
    el('span', { class: 'msg-av', 'aria-hidden': 'true' }),
    el('span', { class: 'msg-check', 'aria-hidden': 'true' }, [icon('check')]),
    el('div', { class: 'msg-main' }, [
      el('div', { class: 'msg-top' }, [el('span', { class: 'msg-from' }), el('span', { class: 'msg-count', hidden: true }), el('span', { class: 'msg-date' })]),
      el('div', { class: 'msg-bottom' }, [el('span', { class: 'msg-subject' }), el('span', { class: 'msg-tags', hidden: true }), el('span', { class: 'msg-status', hidden: true }), el('span', { class: 'msg-flags' })]),
    ]),
  ]);
}

function updateRow(row, model) {
  const sig = JSON.stringify([model.who, model.whoTitle, model.avatar, model.subject, model.date, model.unread, model.flagged, model.answered, model.attach, model.tags, model.count, model.status, model.uids, model.label]);
  if (row.dataset.sig !== sig) {
    row.dataset.sig = sig;
    rowUids.set(row, model.uids);
    if (model.uids.length) row.dataset.uid = String(model.uids[0]);
    else delete row.dataset.uid;
    // No DOM, até 100 (as ações usam a lista inteira, guardada em rowUids)
    if (model.uids.length > 1) row.dataset.uids = model.uids.slice(0, 100).join(' ');
    else delete row.dataset.uids;
    row.classList.toggle('unread', !!model.unread);
    row.classList.toggle('flagged', !!model.flagged);
    const av = $('.msg-av', row);
    av.textContent = model.avatar.text;
    av.style.setProperty('--c', colorVar(model.avatar.key));
    $('.msg-from', row).textContent = model.who;
    $('.msg-from', row).title = model.whoTitle || '';
    const count = $('.msg-count', row);
    count.textContent = model.count > 1 ? model.count.toLocaleString('pt-BR') : '';
    count.hidden = !(model.count > 1);
    $('.msg-date', row).textContent = listDate(model.date);
    $('.msg-date', row).title = fullDate(model.date);
    $('.msg-subject', row).textContent = model.subject;
    const tags = $('.msg-tags', row);
    tags.replaceChildren(...(model.tags || []).map((t) => {
      const tag = el('span', { class: t.more ? 'tag more' : 'tag', text: t.label, title: t.title || null });
      if (/^var\(--c[1-8]\)$/.test(t.color || '')) tag.style.setProperty('--c', t.color);
      return tag;
    }));
    tags.hidden = !(model.tags && model.tags.length);
    const status = $('.msg-status', row);
    status.textContent = model.status || '';
    status.hidden = !model.status;
    const flags = $('.msg-flags', row);
    flags.replaceChildren();
    if (model.answered) flags.append(icon('reply', 'answered'));
    if (model.attach) flags.append(icon('clip', 'attach'));
    if (model.flagged) flags.append(icon('starFill', 'star'));
    row.setAttribute('aria-label', model.label);
  }
  // Escolhida (fora do modo) ou marcada (no modo de seleção, onde a escolhida é só o cursor)
  const on = selecting();
  const selected = on ? isPicked(model.uids) : model.uids.includes(state.selectedUid);
  row.classList.toggle('selected', selected);
  row.classList.toggle('cursor', on && model.uids.includes(state.selectedUid));
  row.setAttribute('aria-selected', selected ? 'true' : 'false');
}

/** Estado da lista vazia. text: texto, ou lista de textos e nós (o termo buscado vai num <bdi>). */
function listState(kind, title, text, action) {
  const parts = Array.isArray(text) ? text : text ? [text] : [];
  return el('div', { class: `list-state ${kind}` }, [
    icon(kind === 'error' ? 'alert' : kind === 'search' ? 'search' : FOLDER_ICONS[special()] || 'inbox', 'state-ico'),
    el('b', { text: title }),
    parts.length ? el('p', {}, parts) : null,
    action,
  ]);
}

const OFFLINE_CODES = new Set(['offline', 'connect', 'auth', 'tls-pin', 'tls-untrusted', 'tls-expired']);
/** Título do erro da lista: sem conexão, o servidor não aceita (busca por etiqueta/anexo…) ou falha da carga. */
function listErrorTitle(err, search) {
  if (OFFLINE_CODES.has(err.code)) return 'Conta sem conexão';
  if (err.code === 'unsupported') return search ? 'O servidor não aceita esta busca' : 'O servidor não aceita isso';
  return 'Não foi possível carregar';
}

/** "com “texto”" ou "com esses filtros" (frases da busca que achou e o servidor não entregou). */
const searchWhat = (search) => (search.query ? ['com “', el('bdi', { text: search.query }), '”'] : ['com esses filtros']);

function renderList() {
  // Seleção múltipla (1.7) só nas pastas: Agendados é uma lista de escolha única
  $('#list').setAttribute('aria-multiselectable', inScheduled() ? 'false' : 'true');
  renderListHead();
  if (inScheduled()) {
    $('#list').classList.remove('selecting');
    renderScheduledList();
    syncActiveDescendant();
    return;
  }
  const box = $('#list');
  const list = state.list;
  const scroll = box.scrollTop;
  // Esvaziando esta pasta (1.7): só o progresso (as linhas que sobram no escopo estão saindo do servidor)
  if (emptyingOpen()) {
    const job = state.emptying;
    rows.clear();
    box.scrollTop = 0;
    box.setAttribute('aria-busy', 'true');
    const card = listState('busy', `Esvaziando ${emptyNames(job.kind).the}…`, `${emptyProgress(job)} apagadas`, el('span', { class: 'spinner small', 'aria-hidden': 'true' }));
    card.setAttribute('role', 'status');
    card.setAttribute('aria-live', 'polite');
    const old = box.firstElementChild;
    if (old && old.classList.contains('list-state') && old.classList.contains('busy') && box.childElementCount === 1) {
      // o mesmo nó: o leitor de tela anuncia só o número que mudou
      old.replaceChildren(...card.childNodes);
    } else box.replaceChildren(card);
    syncActiveDescendant();
    return;
  }
  box.setAttribute('aria-busy', list.loading ? 'true' : 'false');
  // As que voltaram de um lote (falha no meio, Desfazer) voltam marcadas (1.7); o que saiu da lista sai da seleção (antes
  // das linhas: elas mostram a seleção já acertada)
  if (list.sel.reselect) applyReselect();
  if (list.sel.uids.size) normalizeSelection();
  if (!list.messages.length) {
    box.removeAttribute('aria-activedescendant');
    rows.clear();
    box.scrollTop = 0;
    if (list.loading) box.replaceChildren(...Array.from({ length: 9 }, () => el('div', { class: 'msg skeleton' }, [el('span', { class: 'sk sk-av' }), el('div', { class: 'msg-main' }, [el('span', { class: 'sk sk-line w60' }), el('span', { class: 'sk sk-line w90' })])])));
    else if (list.error) {
      // Recusa do servidor (não aceita esta busca): repetir dá o mesmo — o botão limpa a busca
      // Com filtro, é ele que o servidor recusa (etiqueta, anexo): o botão tira os filtros; só texto, limpa a busca
      const action = list.error.code !== 'unsupported'
        ? el('button', { class: 'btn ghost small', type: 'button', text: 'Tentar de novo', onclick: () => loadList() })
        : list.search && filtersOn(list.search.filters) ? el('button', { class: 'btn ghost small', type: 'button', text: 'Limpar filtros', onclick: () => clearFilters() })
          : list.search ? el('button', { class: 'btn ghost small', type: 'button', text: 'Limpar busca', onclick: () => clearSearch() }) : null;
      box.replaceChildren(listState('error', listErrorTitle(list.error, !!list.search), list.error.message, action));
    } else if ((list.nextCursor || list.loadingMore) && !skippedTotal() && !list.emptyPages && !list.moreError) {
      // Lista esvaziada aqui (arquivou/apagou as que estavam na tela) com mais antigas no servidor: busca a próxima
      box.replaceChildren(...Array.from({ length: 3 }, () => el('div', { class: 'msg skeleton' }, [el('span', { class: 'sk sk-av' }), el('div', { class: 'msg-main' }, [el('span', { class: 'sk sk-line w60' }), el('span', { class: 'sk sk-line w90' })])])));
      if (!list.loadingMore) queueMicrotask(() => loadMore());
    } else if (list.nextCursor || list.loadingMore) {
      // As mais novas vieram todas recusadas pelo servidor (ou a busca ainda não achou nada), mas há mais antigas
      const skipped = skippedTotal();
      const search = list.search;
      const more = list.loadingMore
        ? el('div', { class: 'list-foot' }, [el('span', { class: 'spinner small' }), el('span', { text: search ? 'Buscando…' : 'Carregando mais…' })])
        : list.moreError
          ? el('div', { class: 'list-foot' }, [el('span', { text: list.moreError.message }), el('button', { class: 'link-btn', type: 'button', text: 'Tentar de novo', onclick: () => loadMore({ force: true }) })])
          : el('button', { class: 'btn ghost small', type: 'button', text: search ? 'Continuar buscando' : 'Carregar mais antigas', onclick: () => loadMore({ force: true }) });
      if (search) {
        const text = skipped
          ? [`${plural(skipped, 'mensagem encontrada', 'mensagens encontradas')} `, ...searchWhat(search), `, mas o servidor não ${skipped === 1 ? 'a entregou' : 'as entregou'}. Há mensagens mais antigas para buscar.`]
          : 'Há mensagens mais antigas para buscar.';
        box.replaceChildren(listState('search', skipped ? 'O servidor não entregou o resultado' : 'Nada encontrado por enquanto', text, more));
      } else {
        const title = skipped ? 'O servidor não entregou as mensagens mais recentes' : `Nada em ${openName() || 'esta pasta'} por enquanto`;
        box.replaceChildren(listState('empty', title, skipped ? `${skippedText(skipped)}. Elas podem estar danificadas no servidor.` : '', more));
      }
    } else if (list.search) {
      // A busca achou, mas o servidor não entregou: dizer quantas (senão parece que não achou nada)
      const skipped = skippedTotal();
      const search = list.search;
      const f = search.filters || emptyFilters();
      const where = search.body ? '' : ' no assunto, remetente ou destinatário';
      const onlyUnseen = f.unseen && !search.query && !filtersOn({ ...f, unseen: false });
      if (skipped) box.replaceChildren(listState('search', 'O servidor não entregou o resultado', [`${plural(skipped, 'mensagem encontrada', 'mensagens encontradas')} `, ...searchWhat(search), `, mas o servidor não ${skipped === 1 ? 'a entregou' : 'as entregou'} (${skipped === 1 ? 'pode estar danificada' : 'podem estar danificadas'} no servidor).`]));
      else if (onlyUnseen) box.replaceChildren(listState('empty', 'Tudo lido por aqui', ['Nenhuma mensagem não lida em ', el('bdi', { text: openName() || 'esta pasta' }), '.'], el('button', { class: 'btn ghost small', type: 'button', text: 'Ver todas', onclick: () => clearFilters() })));
      else if (filtersOn(f)) box.replaceChildren(listState('search', 'Nada com esses filtros', filtersSentence(f, search.query), el('button', { class: 'btn ghost small', type: 'button', text: 'Limpar filtros', onclick: () => clearFilters() })));
      else box.replaceChildren(listState('search', 'Nada encontrado', ['Nenhuma mensagem com “', el('bdi', { text: search.query }), `”${where}.`]));
    } else {
      const skipped = skippedTotal();
      box.replaceChildren(listState('empty', `Nada em ${openName() || 'esta pasta'}`, skipped ? `${skippedText(skipped)}.` : special() === 'inbox' ? 'Quando chegar e-mail, ele aparece aqui.' : ''));
    }
    return;
  }
  const keep = new Set();
  const nodes = [];
  for (const model of listRowModels()) {
    if (keep.has(model.key)) continue;
    let row = rows.get(model.key);
    if (!row) {
      row = createRow(model);
      rows.set(model.key, row);
    }
    keep.add(model.key);
    updateRow(row, model);
    nodes.push(row);
  }
  for (const key of rows.keys()) if (!keep.has(key)) rows.delete(key);
  nodes.push(listFoot());
  reconcile(box, nodes);
  box.scrollTop = scroll;
  syncActiveDescendant();
  if (selecting()) refreshSelectionPanel(); // lida, estrela, mais uma página: o resumo acompanha
  if (state.conv) syncConvWithList();
}

const skippedTotal = () => (state.list.skippedHead || 0) + state.list.pages.reduce((n, p) => n + (p.skipped || 0), 0);
const skippedText = (n) => `${plural(n, 'mensagem', 'mensagens')} que o servidor não entregou`;

function listFoot() {
  const list = state.list;
  if (list.loadingMore || list.moreWanted) return el('div', { class: 'list-foot' }, [el('span', { class: 'spinner small' }), el('span', { text: 'Carregando mais…' })]);
  if (list.moreError) return el('div', { class: 'list-foot' }, [el('span', { text: list.moreError.message }), el('button', { class: 'link-btn', type: 'button', text: 'Tentar de novo', onclick: () => loadMore({ force: true }) })]);
  const skipped = skippedTotal();
  // Mensagens que o servidor se recusou a entregar (danificadas lá): não aparecem, mas a lista diz quantas
  const note = skipped ? el('span', { class: 'list-skipped', title: 'O servidor se recusou a entregar estas mensagens (podem estar danificadas no servidor).', text: skippedText(skipped) }) : null;
  if (list.nextCursor) {
    const manual = list.emptyPages >= AUTO_EMPTY_PAGES ? el('button', { class: 'link-btn', type: 'button', text: 'Carregar mais', onclick: () => loadMore({ force: true }) }) : null;
    return el('div', { class: 'list-foot' }, [note, manual]);
  }
  // Havia mais antigas, mas o servidor não disse onde continuar: não é o fim da lista
  const end = list.cursorLost ? el('span', { text: 'O servidor não informou as mensagens mais antigas' }) : list.messages.length > 12 ? el('span', { text: 'Fim da lista' }) : null;
  return el('div', { class: 'list-foot end' }, end && note ? [end, el('span', { text: '·' }), note] : [end, note]);
}
function renderListFoot() {
  const box = $('#list');
  const foot = $('.list-foot', box);
  if (foot) foot.replaceWith(listFoot());
}

function markSelection() {
  const sched = inScheduled();
  const on = selecting();
  for (const row of rows.values()) {
    const uids = rowUids.get(row) || [];
    // Fora do modo, a escolhida; no modo de seleção (1.7), as marcadas (e o cursor à parte)
    const selected = sched ? !!row.dataset.job && row.dataset.job === state.sched.selected : on ? isPicked(uids) : uids.includes(state.selectedUid);
    row.classList.toggle('selected', selected);
    row.classList.toggle('cursor', on && uids.includes(state.selectedUid));
    row.setAttribute('aria-selected', selected ? 'true' : 'false');
  }
  syncActiveDescendant();
}

const rowOf = (uid) => {
  for (const row of rows.values()) if ((rowUids.get(row) || []).includes(uid)) return row;
  return null;
};
function revealRow(uid) {
  const row = rowOf(uid);
  if (row) row.scrollIntoView({ block: 'nearest' });
}

const scheduleOpen = debounce((uid) => {
  if (uid === state.selectedUid && uid !== state.openUid && !selecting()) openMessage(uid);
}, 160);

function moveSelection(delta) {
  if (inScheduled()) {
    schedMove(delta);
    return;
  }
  // Com a seleção múltipla (1.7), só o cursor anda: nada abre
  if (selecting()) {
    moveCursor(delta);
    return;
  }
  const models = listRowModels().filter((r) => r.uids.length);
  if (!models.length) return;
  const index = models.findIndex((r) => r.uids.includes(state.selectedUid));
  const next = index < 0 ? 0 : Math.max(0, Math.min(models.length - 1, index + delta));
  if (next === index) return;
  const uid = initialUid(models[next].uids);
  state.selectedUid = uid;
  markSelection();
  revealRow(uid);
  scheduleOpen(uid);
  if (next >= models.length - 5) loadMore();
}

// ---------- seleção múltipla (1.7) ----------
// state.list.sel = { uids (as UIDs das linhas marcadas), base (o que estava marcado antes da faixa do Shift atual),
// anchor (a UID onde a faixa começa), reselect e reloadAfterBatch (dos lotes) }. O modo existe com ≥ 1 linha marcada;
// fora dele, tudo é a 1.6.0. No modo, state.selectedUid é só o cursor (onde o teclado está) e os gestos nunca abrem
// nada (nem marcam como lida). Uma linha está marcada se tem qualquer UID marcada: a chave da conversa muda quando chega
// uma resposta, as UIDs dela não. O leitor mostra o painel "N selecionadas"; ações em lote ainda não (etapa seguinte).

const selecting = () => state.list.sel.uids.size > 0 && !inScheduled() && !!currentFolder();
const isPicked = (uids) => {
  const set = state.list.sel.uids;
  return set.size > 0 && uids.some((u) => set.has(u));
};
/** O modificador que marca: ⌘ no Mac, Ctrl no Windows/Linux (no Mac o Ctrl-clique é o botão direito). */
const toggleMod = (event) => (isMac() ? event.metaKey : event.ctrlKey);

/** As UIDs de cada linha, na ordem da tela (a mais nova primeiro, como no RowModel); refeitas só com as conversas. */
function rowLists() {
  const list = state.list;
  const convs = listConversations();
  if (list.rowLists && list.rowListsOf === convs) return list.rowLists;
  list.rowLists = convs.map((c) => (c.members.length > 1 ? c.members.map((m) => m.uid).sort((a, b) => b - a) : [c.members[0].uid]));
  list.rowListsOf = convs;
  return list.rowLists;
}
const rowListOf = (uid) => (uid ? rowLists().find((l) => l.includes(uid)) || null : null);
/**
 * UID → resumo da lista (refeito quando a lista troca de mensagens). O "carregar mais" acrescenta no mesmo array
 * (push): o comprimento entra na chave, como no listConversations (sem isso as das páginas seguintes ficavam fora do
 * mapa e o painel, U, S e o menu da seleção decidiam errado — sel-2, revisão W2).
 */
function messageMap() {
  const list = state.list;
  if (list.byUidOf !== list.messages || list.byUidLen !== list.messages.length) {
    list.byUid = new Map(list.messages.map((m) => [m.uid, m]));
    list.byUidOf = list.messages;
    list.byUidLen = list.messages.length;
  }
  return list.byUid;
}

/** Linhas e mensagens marcadas (das carregadas), não lidas, com estrela e se são todas as linhas carregadas. */
function selStats() {
  const set = state.list.sel.uids;
  const byUid = messageMap();
  const st = { rows: 0, multi: 0, messages: 0, unseen: 0, flagged: 0, total: 0, all: false };
  for (const uids of rowLists()) {
    st.total++;
    if (!uids.some((u) => set.has(u))) continue;
    st.rows++;
    if (uids.length > 1) st.multi++;
    for (const u of uids) {
      const m = byUid.get(u);
      st.messages++;
      if (m && !m.seen) st.unseen++;
      if (m && m.flagged) st.flagged++;
    }
  }
  st.all = st.rows > 0 && st.rows === st.total;
  return st;
}
/** "3 conversas selecionadas" (agrupando) ou "12 mensagens selecionadas". */
const selTitle = (st) => `${groupingHere() ? plural(st.rows, 'conversa', 'conversas') : plural(st.rows, 'mensagem', 'mensagens')} ${st.rows === 1 ? 'selecionada' : 'selecionadas'}`;
const selCount = (n) => `${n.toLocaleString('pt-BR')} ${n === 1 ? 'selecionada' : 'selecionadas'}`;

// O leitor de tela ouve a seleção (#sel-status, role=status) 300 ms depois do último gesto; nada vai para os avisos
const announceSel = debounce((text) => {
  const box = $('#sel-status');
  if (!box) return;
  box.textContent = '';
  box.textContent = text;
}, 300);

/**
 * Mostra a seleção: linhas, cabeçalho e leitor. Entrar no modo fecha a mensagem aberta (o leitor vira o painel e o que
 * estava para abrir não abre); sair deixa o leitor em "Nenhuma mensagem aberta" (reader: false = quem chama refaz).
 */
function showSelection(prevOn, { announce = null, reader = true } = {}) {
  const on = selecting();
  $('#list').classList.toggle('selecting', on);
  if (on && !prevOn) closeReader({ keepSelection: true });
  else {
    markSelection();
    if (on) refreshSelectionPanel();
    else if (prevOn && reader) renderReader();
  }
  renderListHead();
  if (announce) announceSel(announce);
}

/** Os gestos valem aqui? Numa pasta, fora de Agendados; com esta pasta esvaziando, não (e avisa). */
function canSelect() {
  if (inScheduled() || !currentFolder()) return false;
  if (emptyingOpen()) {
    toast(emptyWait(), { error: true });
    return false;
  }
  return true;
}

/** As UIDs das linhas da de `from` até a de `to`, inclusive, na ordem da tela (sem a de `from`, só a de `to`). */
function rangeUids(lists, from, to) {
  const b = lists.findIndex((l) => l.includes(to));
  if (b < 0) return [];
  let a = lists.findIndex((l) => l.includes(from));
  if (a < 0) a = b;
  const out = [];
  for (let i = Math.min(a, b); i <= Math.max(a, b); i++) out.push(...lists[i]);
  return out;
}

/**
 * ⌘/Ctrl-clique, a caixa da linha no modo, x e Espaço: marca ou desmarca a linha (uids = as dela). Fora do modo,
 * withChosen entra com a linha escolhida junto (⌘-clique). A âncora e o cursor vão para ela; a base é o que ficou.
 */
function toggleRow(uids, { withChosen = false, checked = false } = {}) {
  if (!uids || !uids.length || (!checked && !canSelect())) return;
  const s = state.list.sel;
  const prevOn = selecting();
  const next = new Set(s.uids);
  if (prevOn && isPicked(uids)) for (const u of uids) next.delete(u);
  else {
    const chosen = !prevOn && withChosen ? rowListOf(state.selectedUid) : null;
    if (chosen) for (const u of chosen) next.add(u);
    for (const u of uids) next.add(u);
  }
  s.uids = next;
  s.base = new Set(next);
  s.anchor = next.size ? uids[0] : null;
  state.selectedUid = initialUid(uids);
  state.selEpoch++;
  showSelection(prevOn, { announce: next.size ? selCount(selStats().rows) : 'Seleção limpa' });
}

/**
 * Shift-clique (e Shift+↑/↓): estende até a linha de `target` sem desfazer o que já estava marcado (base ∪ faixa a partir
 * da âncora). Fora do modo, a faixa começa na linha escolhida (sem ela, só a de `target`). O cursor vai para lá.
 */
function extendTo(target, { checked = false } = {}) {
  const lists = rowLists();
  const to = lists.find((l) => l.includes(target));
  if (!to || (!checked && !canSelect())) return;
  const s = state.list.sel;
  const prevOn = selecting();
  let next;
  if (prevOn) {
    if (s.anchor == null || !lists.some((l) => l.includes(s.anchor))) s.anchor = rowListOf(state.selectedUid) ? state.selectedUid : target;
    next = new Set([...s.base, ...rangeUids(lists, s.anchor, target)]);
  } else {
    s.anchor = rowListOf(state.selectedUid) ? state.selectedUid : target;
    s.base = new Set();
    next = new Set(rangeUids(lists, s.anchor, target));
  }
  s.uids = next;
  state.selectedUid = initialUid(to);
  state.selEpoch++;
  showSelection(prevOn, { announce: selCount(selStats().rows) });
}

/** Shift+↑/↓, Shift+J/K: estende para a linha vizinha do cursor (sem linha escolhida, a 1ª). */
function extendBy(delta) {
  if (!canSelect()) return;
  const lists = rowLists();
  if (!lists.length) return;
  const at = lists.findIndex((l) => l.includes(state.selectedUid));
  const next = at < 0 ? 0 : Math.max(0, Math.min(lists.length - 1, at + delta));
  extendTo(lists[next][0], { checked: true });
  revealRow(state.selectedUid);
  if (next >= lists.length - 5) loadMore();
}

/** ↑/↓/j/k no modo: só o cursor anda (sem abrir); perto do fim, a próxima página, como na lista. */
function moveCursor(delta) {
  const lists = rowLists();
  if (!lists.length) return;
  const at = lists.findIndex((l) => l.includes(state.selectedUid));
  const next = at < 0 ? 0 : Math.max(0, Math.min(lists.length - 1, at + delta));
  if (next === at) return;
  state.selectedUid = initialUid(lists[next]);
  markSelection();
  revealRow(state.selectedUid);
  if (next >= lists.length - 5) loadMore();
}

/** x e Espaço: a linha do cursor (fora do modo, x entra com ela; sem linha escolhida, nada). */
function toggleCursor() {
  if (!canSelect()) return;
  const uids = rowListOf(state.selectedUid);
  if (uids) toggleRow(uids, { checked: true });
}

/** ⌘A / Ctrl+A e a caixa do cabeçalho: todas as linhas carregadas (as de mais páginas, só depois de carregadas). */
function selectAllLoaded() {
  if (!canSelect()) return;
  const lists = rowLists();
  if (!lists.length) return;
  const s = state.list.sel;
  const prevOn = selecting();
  const all = lists.flat();
  if (prevOn && all.every((u) => s.uids.has(u))) return; // já estavam todas: nada muda
  s.uids = new Set(all);
  s.base = new Set(all);
  if (!rowListOf(state.selectedUid)) state.selectedUid = initialUid(lists[0]);
  if (s.anchor == null || !s.uids.has(s.anchor)) s.anchor = state.selectedUid;
  state.selEpoch++;
  showSelection(prevOn, { announce: lists.length === 1 ? selCount(1) : `Todas as ${lists.length.toLocaleString('pt-BR')} carregadas selecionadas` });
}

/** Esc, "Limpar seleção", abrir uma mensagem, agrupar, UIDVALIDITY nova, esvaziar: sai do modo (o cursor fica). */
function clearSelection({ announce = true, reader = true } = {}) {
  const s = state.list.sel;
  if (!s.uids.size) return false;
  const prevOn = selecting();
  s.uids = new Set();
  s.base = new Set();
  s.anchor = null;
  s.reselect = null;
  state.selEpoch++;
  showSelection(prevOn, { announce: announce ? 'Seleção limpa' : null, reader });
  return true;
}

/** A lista nova (pasta, busca, filtro, Agendados) leva a seleção da antiga: o leitor e o leitor de tela sabem. */
function replaceList(next) {
  const had = state.list.sel.uids.size > 0;
  state.list = next;
  if (!had) return;
  $('#list').classList.remove('selecting');
  renderReader();
  announceSel('Seleção limpa');
}

/**
 * Depois de a lista mudar (recarga, carregar mais, mover): sai da seleção o que não está mais carregado (movida em outro
 * aparelho, apagada), a linha marcada fica com todas as UIDs dela (a resposta que entrou na conversa marcada vai junto,
 * como na 1.6.0) e a âncora que sumiu vira o cursor. Vazia, sai do modo sem abrir nada.
 */
function normalizeSelection() {
  const s = state.list.sel;
  if (!s.uids.size || inScheduled()) return;
  const lists = rowLists();
  const loaded = new Set();
  const next = new Set();
  const base = new Set();
  for (const l of lists) {
    for (const u of l) loaded.add(u);
    if (l.some((u) => s.uids.has(u))) for (const u of l) next.add(u);
    if (l.some((u) => s.base.has(u))) for (const u of l) base.add(u);
  }
  let lost = 0;
  for (const u of s.uids) if (!loaded.has(u)) lost++;
  if (!lost && next.size === s.uids.size) return;
  const prevOn = selecting();
  s.uids = next;
  s.base = base;
  if (s.anchor != null && !loaded.has(s.anchor)) s.anchor = loaded.has(state.selectedUid) ? state.selectedUid : null;
  if (!next.size) s.anchor = null;
  const text = !next.size ? 'Seleção limpa' : lost ? `${lost.toLocaleString('pt-BR')} ${lost === 1 ? 'saiu' : 'saíram'} da seleção` : null;
  showSelection(prevOn, { announce: text });
}

/** O cursor para o leitor de tela (aria-activedescendant da lista): a linha dele, nos dois modos; some com ela. */
function syncActiveDescendant() {
  const list = $('#list');
  const row = inScheduled() ? null : rowOf(state.selectedUid);
  if (row && row.id && list.contains(row)) list.setAttribute('aria-activedescendant', row.id);
  else list.removeAttribute('aria-activedescendant');
}

/** Clique com Shift, ⌘/Ctrl ou na caixa (no modo) numa linha: o gesto da seleção. → true se era um gesto (nada abre). */
function selectionClick(row, event) {
  const box = selecting() && !!(event.target.closest && event.target.closest('.msg-check, .msg-av'));
  if (!event.shiftKey && !toggleMod(event) && !box) return false;
  const uids = rowUids.get(row) || [];
  if (!uids.length) return true;
  if (event.shiftKey) extendTo(uids[0]);
  else toggleRow(uids, { withChosen: true });
  return true;
}

// ---------- painel da seleção (leitor) ----------

let selPanel = null; // { node, key, title, summary, notes, keys, tools }: montado uma vez por pasta/agrupar e atualizado no lugar

/**
 * A barra do painel (1.7): Limpar seleção · Arquivar, Mover, Spam/Não é spam, Apagar/Apagar de vez · Lidas, Não lidas,
 * Estrela, Etiquetas. As variantes da pasta (Spam, Lixeira, Arquivo) entram na montagem (a chave do painel tem a pasta);
 * o que muda com a seleção (desligado, estrela) fica no refreshSelectionPanel.
 */
function selToolbar() {
  const sp = special();
  const inJunk = sp === 'junk';
  const inTrash = sp === 'trash';
  const archived = sp === 'archive' || sp === 'all';
  const archive = toolButton('sel-archive', 'archive', 'Arquivar', { key: 'E' });
  archive.disabled = archived;
  if (archived) archive.title = 'Já está no arquivo';
  const flag = toolButton('sel-flag', 'star', 'Estrela', { title: 'Marcar com estrela' });
  flag.setAttribute('aria-pressed', 'false');
  const tags = toolButton('sel-tags', 'tag', 'Etiquetas', { key: 'L' });
  tags.setAttribute('aria-haspopup', 'menu');
  return el('div', { id: 'reader-actions', class: 'toolbar', role: 'toolbar', 'aria-label': 'Ações das selecionadas' }, [
    el('button', { class: 'tool', type: 'button', 'data-action': 'sel-clear', title: 'Limpar seleção (Esc)', 'aria-label': 'Limpar seleção' }, [icon('close'), el('span', { class: 'lbl', text: 'Limpar seleção' })]),
    el('div', { class: 'tool-group' }, [
      archive,
      toolButton('sel-move', 'move', 'Mover', { key: 'V' }),
      toolButton('sel-junk', inJunk ? 'inbox' : 'junk', inJunk ? 'Não é spam' : 'Spam'),
      inTrash ? toolButton('sel-delete', 'trash', 'Apagar de vez', { danger: true }) : toolButton('sel-delete', 'trash', 'Apagar'),
    ]),
    el('div', { class: 'tool-group' }, [
      toolButton('sel-read', 'mailOpen', 'Lidas', { title: 'Marcar como lidas' }),
      toolButton('sel-unread', 'mail', 'Não lidas', { title: 'Marcar como não lidas' }),
      flag,
      tags,
    ]),
  ]);
}

function renderSelectionReader(box) {
  const key = `${openPath()}|${groupKey()}|${state.list.canTag}`;
  if (!selPanel || selPanel.key !== key || !box.contains(selPanel.node)) {
    const title = el('h2', { id: 'sel-title' });
    const summary = el('p', { class: 'sel-line' });
    const notes = el('div', { class: 'sel-notes' });
    const keys = el('p', { class: 'keys' });
    const tools = selToolbar();
    const node = el('div', { class: 'sel-panel' }, [
      tools,
      el('div', { class: 'sel-summary', role: 'group', 'aria-labelledby': 'sel-title' }, [icon('all', 'state-ico'), title, summary, notes, keys]),
    ]);
    selPanel = { key, node, title, summary, notes, keys, tools, notesSig: null };
    box.replaceChildren(node);
  }
  refreshSelectionPanel();
}

/** As linhas marcadas: todas com estrela (alguma mensagem da linha tem)? E as palavras-chave das marcadas carregadas. */
function selRowState() {
  const set = state.list.sel.uids;
  const byUid = messageMap();
  let rowsAll = 0;
  let starred = 0;
  const keywords = new Set();
  for (const uids of rowLists()) {
    if (!uids.some((u) => set.has(u))) continue;
    rowsAll++;
    let star = false;
    for (const u of uids) {
      const m = byUid.get(u);
      if (!m) continue;
      if (m.flagged) star = true;
      if (Array.isArray(m.keywords)) for (const k of m.keywords) keywords.add(k);
    }
    if (star) starred++;
  }
  return { allStarred: rowsAll > 0 && starred === rowsAll, keywords: [...keywords] };
}

/** Liga ou desliga um botão do painel e troca o título só quando muda (no lugar: o foco e o clique em curso ficam). */
function setTool(button, { disabled, title, pressed, iconName, label } = {}) {
  if (!button) return;
  if (disabled !== undefined && button.disabled !== disabled) button.disabled = disabled;
  if (title !== undefined && button.title !== title) button.title = title;
  if (pressed !== undefined && button.getAttribute('aria-pressed') !== String(pressed)) {
    button.setAttribute('aria-pressed', String(pressed));
    button.classList.toggle('on', pressed);
  }
  if (iconName && button.dataset.icon !== iconName) {
    button.dataset.icon = iconName;
    const old = $('.ico', button);
    if (old) old.replaceWith(icon(iconName));
  }
  if (label !== undefined) {
    const lbl = $('.lbl', button);
    if (lbl && lbl.textContent !== label) lbl.textContent = label;
  }
}

/** Título, resumo, notas e botões do painel, no lugar (refazer a barra entre o mousedown e o mouseup perderia o clique). */
function refreshSelectionPanel() {
  if (!selecting()) return;
  if (!selPanel || !$('#reader').contains(selPanel.node)) {
    renderReader();
    return;
  }
  const st = selStats();
  const title = selTitle(st);
  if (selPanel.title.textContent !== title) selPanel.title.textContent = title;
  const line = [plural(st.messages, 'mensagem', 'mensagens'), st.unseen ? plural(st.unseen, 'não lida', 'não lidas') : null, st.flagged ? `${st.flagged.toLocaleString('pt-BR')} com estrela` : null].filter(Boolean).join(' · ');
  if (selPanel.summary.textContent !== line) selPanel.summary.textContent = line;
  const notes = [];
  if (st.multi && groupingHere()) notes.push('As ações valem para as conversas inteiras nesta pasta.');
  if (st.all && state.list.nextCursor) notes.push('Só as carregadas. Role a lista para carregar mais.');
  const sig = notes.join('\n');
  if (selPanel.notesSig !== sig) {
    selPanel.notesSig = sig;
    selPanel.notes.replaceChildren(...notes.map((text) => el('p', { class: 'sel-note', text })));
  }
  const keys = `Shift+clique estende · ${isMac() ? '⌘' : 'Ctrl'}+clique marca · Esc limpa`;
  if (selPanel.keys.textContent !== keys) selPanel.keys.textContent = keys;
  // Os botões: lidas/não lidas só desligam quando não há o que mudar entre as conhecidas (a conversa de 2+ pode ter
  // membros que a lista não tem); a estrela mostra se todas as linhas têm; etiquetas como na 1.6.0
  const tools = selPanel.tools;
  const rs = selRowState();
  setTool($('[data-action="sel-read"]', tools), { disabled: st.unseen === 0 && st.multi === 0 });
  setTool($('[data-action="sel-unread"]', tools), { disabled: st.unseen === st.messages && st.multi === 0 });
  setTool($('[data-action="sel-flag"]', tools), { pressed: rs.allStarred, title: rs.allStarred ? 'Tirar a estrela' : 'Marcar com estrela', iconName: rs.allStarred ? 'starFill' : 'star', label: rs.allStarred ? 'Com estrela' : 'Estrela' });
  const blocked = tagsBlocked(null, rs.keywords);
  setTool($('[data-action="sel-tags"]', tools), { disabled: blocked, title: blocked ? NO_TAGS_TITLE : 'Etiquetas (L)' });
}

const REPLY_IN_SELECTION = 'Para responder, abra uma mensagem (Esc limpa a seleção).';
/** Aviso curto sem repetir: segurar a tecla (ou apertar de novo) com o mesmo aviso à vista não empilha outro. */
function toastOnce(text, opts = {}) {
  const alive = Array.from(document.querySelectorAll('#toasts .toast:not(.leaving) .toast-text'), (t) => t.textContent);
  if (alive.includes(text)) return;
  toast(text, opts);
}

/**
 * As ações do painel (data-action "sel-…") e as teclas do modo. O foco: no botão do painel que continua, fica; quando o
 * painel some (o lote tirou as linhas e a seleção acabou), vai para a lista.
 */
function runSelAction(action) {
  if (action === 'sel-clear') {
    clearSelection();
    focusList();
    return undefined;
  }
  if (!selecting()) return undefined;
  const inPanel = !!(selPanel && selPanel.node.contains(document.activeElement));
  const button = selPanel ? $(`[data-action="${action}"]`, selPanel.tools) : null;
  if (button && button.disabled && action !== 'sel-tags') return undefined;
  const sp = special();
  let job = null;
  switch (action) {
    case 'sel-archive':
      if (sp === 'archive' || sp === 'all') return undefined;
      job = batch('move', { to: 'archive' });
      break;
    case 'sel-junk':
      job = batch('move', { to: sp === 'junk' ? 'inbox' : 'junk' });
      break;
    case 'sel-delete':
      job = batch('delete');
      break;
    case 'sel-move':
      return selMoveTo();
    case 'sel-read':
      return batch('seen', { on: true });
    case 'sel-unread':
      return batch('seen', { on: false });
    case 'sel-flag':
      return batch('flag');
    case 'sel-tags':
      return selTags(button);
    default:
      return undefined;
  }
  // O lote que tira as linhas acaba com a seleção já no começo: o botão sai da página
  if (inPanel && !selecting()) focusList();
  return job;
}

/** U no modo: alguma conhecida não lida → todas como lidas; senão, todas como não lidas. */
const selSeenKey = () => batch('seen', { on: selStats().unseen > 0 });

/** V no modo: o seletor de pasta e o lote de mover (a pasta aberta fica de fora; "Nova pasta…" cria e move). */
async function selMoveTo() {
  const from = openPath();
  const list = state.list;
  const st = selStats();
  if (!from || !st.rows) return;
  const what = st.rows === 1 ? (st.multi ? 'conversa ' : '') : `${groupingHere() ? plural(st.rows, 'conversa', 'conversas') : plural(st.rows, 'mensagem', 'mensagens')} `;
  let dest = await pickFolder({ title: `Mover ${what}para…`, exclude: [from], create: true });
  if (dest && typeof dest === 'object') dest = await folderModal({ mode: 'create', name: dest.name });
  // Trocou de pasta, a lista é outra ou a seleção sumiu enquanto escolhia: nada
  if (typeof dest !== 'string' || !dest || dest === from || openPath() !== from || state.list !== list || !selecting()) return;
  const inPanel = !!(selPanel && selPanel.node.contains(document.activeElement));
  const job = batch('move', { to: { folder: dest } });
  if (inPanel || document.activeElement === document.body) focusList();
  await job;
}

/** L no modo: o menu de etiquetas das marcadas, preso ao botão do painel (sem ele, à linha do cursor). */
function selTags(anchor = null) {
  if (!selecting()) return;
  const box = anchor || (selPanel && $('[data-action="sel-tags"]', selPanel.tools));
  if (box && box.disabled) {
    toast(NO_TAGS_TITLE, { error: true });
    return;
  }
  const snap = selectionSnapshot();
  const at = box && box.isConnected && box.getClientRects().length ? box : rowOf(state.selectedUid);
  openTagMenu(at, snap.uids, { folder: snap.folder, apply: (add, remove) => batch('tags', { add, remove }, snap) });
}

// ---------- lotes da seleção (1.7) ----------
// batch(tipo, opções, instantâneo): o começo é já (as linhas que saem saem, as marcas mudam na tela) e o resto entra na
// fila da tela (batchChain, um lote de cada vez). O instantâneo guarda a lista, a pasta e as linhas marcadas: o lote
// continua na pasta dele mesmo que a pessoa abra outra. Enquanto há lote numa pasta, a recarga dela espera (o motor avisa
// a cada pedaço) e o Esvaziar dela recusa; no fim, uma recarga. Conversas de 2+ (com Agrupar) são resolvidas pelo
// thread, uma de cada vez; os pedidos vão em pedaços de 200 (batchChunk), um depois do outro.

const BATCH_CHUNK = 200;
const BATCH_WAIT = 'Espere a ação nas selecionadas terminar.';
const BATCH_NOTHING_MOVED = 'Nada foi movido: as mensagens já não estavam na pasta.';
const BATCH_THREAD_FAIL = 'Não foi possível carregar algumas conversas inteiras: a ação vale para as mensagens que aparecem.';
/** O tamanho do pedaço: 200, ou o do smoke (PALETTE_MAIL_BATCH_CHUNK, só com PALETTE_SMOKE: o main só manda aí). */
function batchChunk() {
  const n = state.info && state.info.batchChunk;
  return Number.isInteger(n) && n >= 1 && n <= 500 ? n : BATCH_CHUNK;
}
function chunksOf(uids, size = batchChunk()) {
  const out = [];
  for (let i = 0; i < uids.length; i += size) out.push(uids.slice(i, i + size));
  return out;
}

let batchChain = Promise.resolve();
const batchFolders = new Map(); // pasta → lotes na fila ou em curso nela
const batchRunning = (folder) => !!folder && batchFolders.has(folder);
const foreverAsking = new Map(); // pasta → instantâneo do apagar de vez em lote na fila, resolvendo ou perguntando

/**
 * O que o lote leva: a lista e a pasta de agora, as linhas marcadas (UIDs de cada uma, a mais nova primeiro). guard =
 * a UIDVALIDITY e a caixa da lista de agora (1.7): o apagar de vez as leva, e o motor recusa se mudaram. epoch = o
 * state.selEpoch de agora (o apagar de vez não pergunta se houve Esc ou gesto novo enquanto resolvia).
 */
function selectionSnapshot() {
  const set = state.list.sel.uids;
  const rows = rowLists().filter((l) => l.some((u) => set.has(u)));
  const uids = rows.flat();
  return { list: state.list, folder: openPath(), rows, uids, uidSet: new Set(uids), grouping: groupingHere(), special: special(), resolved: null, resolving: null, reload: false, counts: true, taken: null, epoch: state.selEpoch, endEpoch: null, guard: listGuard(state.list), boxEpoch: state.boxEpoch };
}

/** "3 conversas" (agrupando) ou "12 mensagens": as linhas do lote. */
const batchUnit = (snap) => (snap.grouping ? plural(snap.rows.length, 'conversa', 'conversas') : plural(snap.rows.length, 'mensagem', 'mensagens'));
/** "marcada"/"marcadas" e afins: o particípio concorda com a linha (conversa e mensagem são femininas). */
const agree = (snap, one, many) => (snap.rows.length === 1 ? one : many);

/**
 * Resolve as conversas de 2+ linhas (com Agrupar), uma de cada vez, nunca em paralelo: o prazo de cada pedido conta da
 * entrada na fila do motor. → { uids (as das linhas + as que o motor achou nesta pasta), known (uid → resumo do motor:
 * o estado de antes, para o Desfazer) }. Falhou uma: aquela vale com as carregadas, e um aviso no fim.
 */
function resolveRows(snap, progress = null) {
  if (snap.resolved) return Promise.resolve(snap.resolved);
  if (snap.resolving) return snap.resolving;
  snap.resolving = (async () => {
    const multi = snap.grouping ? snap.rows.filter((r) => r.length > 1) : [];
    const out = new Set(snap.uids);
    const known = new Map();
    let failed = false;
    const label = `Preparando ${plural(multi.length, 'conversa', 'conversas')}…`;
    // A conta que trocou de caixa no meio (1.7.1): quem chamou para e avisa; nem as outras conversas nem o aviso daqui
    for (let i = 0; i < multi.length && state.boxEpoch === snap.boxEpoch; i++) {
      if (progress) progress.set(label, i, multi.length);
      try {
        const r = await call('thread', { folder: snap.folder, uids: multi[i].slice(0, 100), scope: 'folder' });
        for (const m of Array.isArray(r && r.messages) ? r.messages : []) {
          if (!m || m.folder !== snap.folder || !Number.isInteger(m.uid) || m.uid < 1) continue;
          out.add(m.uid);
          known.set(m.uid, m);
        }
      } catch {
        failed = true;
      }
    }
    if (multi.length && progress) progress.set(label, multi.length, multi.length);
    if (failed && state.boxEpoch === snap.boxEpoch) toast(BATCH_THREAD_FAIL, { error: true });
    snap.resolved = { uids: Array.from(out), known, multi: multi.length };
    return snap.resolved;
  })();
  return snap.resolving;
}

/**
 * Depois de um lote que tira as linhas (D12): a seleção acaba e a linha seguinte fica escolhida sem abrir (abrir marcaria
 * como lida uma que ninguém escolheu). index = a posição da primeira que saiu (takeFromList).
 */
function cursorAfterRemoval(index) {
  const messages = state.list.messages;
  const next = index >= 0 ? messages[index] || messages[index - 1] || null : null;
  state.selectedUid = next ? initialUid(rowListOf(next.uid) || [next.uid]) : null;
  markSelection();
  if (next) revealRow(state.selectedUid);
}

/** Tira da tela as linhas do lote (mover, apagar): a seleção acaba, a lista desconta e o cursor vai para a seguinte. */
function takeBatchRows(snap, { counts = true } = {}) {
  snap.reload = true;
  snap.counts = counts;
  if (state.list !== snap.list) return;
  clearSelection({ announce: false });
  snap.taken = state.list.messages.filter((m) => snap.uidSet.has(m.uid));
  const index = takeFromList(snap.uids, { counts });
  cursorAfterRemoval(index);
  snap.endEpoch = state.selEpoch;
}
/** As que o motor achou e a lista tinha noutra linha também saem (e voltam com as outras se o lote parar). */
function takeExtraRows(snap, uids) {
  if (state.list !== snap.list) return;
  const extra = new Set(uids.filter((u) => !snap.uidSet.has(u) && findMessage(u)));
  if (!extra.size) return;
  snap.taken = (snap.taken || []).concat(state.list.messages.filter((m) => extra.has(m.uid)));
  takeFromList(Array.from(extra), { counts: snap.counts });
}

/**
 * O lote parou no meio (ou nem começou): as que não saíram voltam à lista já (a recarga do fim só refaz a 1ª página) e,
 * sem gesto novo desde o começo do lote (selEpoch), voltam marcadas — o painel fica pronto para tentar de novo.
 */
function putBackRows(snap, uids) {
  if (state.list !== snap.list || !snap.taken) return;
  const want = new Set(uids);
  const back = snap.taken.filter((m) => want.has(m.uid) && !findMessage(m.uid));
  if (!back.length) return;
  const list = state.list;
  list.messages = list.messages.concat(back).sort((a, b) => b.uid - a.uid);
  if (snap.counts) {
    const unseen = back.filter((m) => !m.seen).length;
    if (unseen) adjustUnseen(openPath(), unseen);
    if (typeof list.total === 'number') list.total += back.length;
  }
  const s = list.sel;
  if (state.selEpoch === snap.endEpoch && !s.uids.size) {
    const uidsBack = back.map((m) => m.uid);
    s.uids = new Set(uidsBack);
    s.base = new Set(uidsBack);
    s.anchor = uidsBack[0];
    state.selectedUid = initialUid(rowListOf(uidsBack[0]) || [uidsBack[0]]);
  }
  renderList();
  if (s.uids.size) showSelection(false, { announce: selCount(selStats().rows) });
}

/**
 * As UIDs que voltaram (recarga depois da falha, Desfazer) voltam marcadas — só na mesma lista e sem gesto novo desde o
 * lote (selEpoch). Roda no renderList, antes da normalização: as linhas já saem marcadas.
 */
function applyReselect() {
  const s = state.list.sel;
  const r = s.reselect;
  if (!r || inScheduled() || !currentFolder()) return;
  if (r.epoch !== state.selEpoch) {
    s.reselect = null;
    return;
  }
  const byUid = messageMap();
  const hit = Array.from(r.uids).filter((u) => byUid.has(u));
  if (!hit.length) return;
  const prevOn = selecting();
  const next = new Set(s.uids);
  const base = new Set(s.base);
  for (const u of hit) {
    next.add(u);
    base.add(u);
    r.uids.delete(u);
  }
  if (!r.uids.size) s.reselect = null;
  s.uids = next;
  s.base = base;
  if (s.anchor == null || !next.has(s.anchor)) s.anchor = hit[0];
  if (!prevOn) state.selectedUid = initialUid(rowListOf(hit[0]) || [hit[0]]);
  showSelection(prevOn, { announce: selCount(selStats().rows) });
}

/** A recarga do fim do lote (uma só): a da pasta do lote, se ainda está à vista; com outro lote nela na fila, fica para ele. */
async function batchReload(snap) {
  const list = state.list;
  if (openPath() !== snap.folder) return;
  const want = (list === snap.list && snap.reload) || list.sel.reloadAfterBatch;
  if (!want) return;
  if (batchRunning(snap.folder)) {
    list.sel.reloadAfterBatch = true;
    return;
  }
  list.sel.reloadAfterBatch = false;
  scheduleListRefresh.cancel();
  await loadList({ keep: true });
}

/**
 * Um lote da seleção. kind: 'move' ({ to: especial | { folder } }), 'delete' (Lixeira; na Lixeira, apagar de vez com
 * confirmação), 'seen' ({ on }), 'flag' (a regra do S) e 'tags' ({ add, remove }). → promessa do fim do lote.
 */
function batch(kind, opts = {}, snap = null) {
  const s = snap || selectionSnapshot();
  if (!s.folder || !s.uids.length) return Promise.resolve();
  if (state.emptying && state.emptying.path === s.folder) {
    toast(emptyWait(), { error: true });
    return Promise.resolve();
  }
  let run;
  if (kind === 'delete' && s.special === 'trash') {
    // Um apagar de vez desta pasta ainda resolvendo as conversas ou perguntando: o 2º Delete não faz outra pergunta
    // (sobre as mesmas linhas, que só saem depois do OK)
    if (foreverAsking.has(s.folder)) {
      toastOnce(BATCH_WAIT, { error: true });
      return Promise.resolve();
    }
    foreverAsking.set(s.folder, s);
    run = batchForever;
  } else if (kind === 'move' || kind === 'delete') {
    const to = kind === 'delete' ? 'trash' : opts.to;
    if (!(typeof to === 'string' || (to && typeof to.folder === 'string' && to.folder))) return Promise.resolve();
    takeBatchRows(s);
    run = (x) => batchMove(x, typeof to === 'string' ? to : { folder: to.folder });
  } else if (kind === 'seen') {
    const on = !!opts.on;
    const edit = state.list === s.list ? editFlags(s.uids, '\\Seen', on, s.folder) : null;
    run = (x) => batchFlags(x, { flag: '\\Seen', on, edit, uids: null });
  } else if (kind === 'flag') {
    // S: alguma linha sem estrela → estrela na mais nova de cada linha sem estrela; senão, tira de todas (resolvidas)
    const byUid = messageMap();
    const bare = s.rows.filter((r) => !r.some((u) => byUid.get(u) && byUid.get(u).flagged));
    const on = bare.length > 0;
    const targets = on ? bare.map((r) => r[0]) : null;
    const edit = state.list === s.list ? editFlags(on ? targets : s.uids, '\\Flagged', on, s.folder) : null;
    run = (x) => batchFlags(x, { flag: '\\Flagged', on, edit, uids: targets });
  } else if (kind === 'tags') {
    const add = Array.isArray(opts.add) ? opts.add : [];
    const remove = Array.isArray(opts.remove) ? opts.remove : [];
    if (!add.length && !remove.length) return Promise.resolve();
    const edit = state.list === s.list ? editTags(s.uids, add, remove, s.folder) : null;
    run = (x) => batchTags(x, { add, remove, edit });
  } else return Promise.resolve();
  batchFolders.set(s.folder, (batchFolders.get(s.folder) || 0) + 1);
  const job = batchChain.then(async () => {
    try {
      await run(s);
    } catch (err) {
      toastError('Não foi possível concluir a ação', err);
    } finally {
      if (foreverAsking.get(s.folder) === s) foreverAsking.delete(s.folder);
      const n = (batchFolders.get(s.folder) || 1) - 1;
      if (n > 0) batchFolders.set(s.folder, n);
      else batchFolders.delete(s.folder);
      scheduleFolders();
      await batchReload(s);
    }
  });
  batchChain = job.catch(() => {});
  return job;
}

const BATCH_VERB = { archive: 'Arquivando', trash: 'Movendo para a Lixeira', junk: 'Movendo para o Spam', inbox: 'Movendo para a Entrada' };
const BATCH_PAST = { archive: 'Arquivadas', trash: 'Movidas para a Lixeira', junk: 'Movidas para o Spam', inbox: 'Movidas para a Entrada' };

/** O aviso do fim de um mover: uma mensagem ou uma conversa = os textos da 1.6.0; mais linhas = "3 conversas arquivadas". */
function batchMoveText(to, snap, count) {
  const rows = snap.rows.length;
  const conv = snap.grouping && rows === 1 && (snap.rows[0].length > 1 || count > 1);
  if (rows === 1) return moveDoneText(to, conv ? count : 1, conv);
  if (!snap.grouping) return moveDoneText(to, rows);
  const n = rows.toLocaleString('pt-BR');
  if (typeof to === 'string') return MOVE_DONE_MANY[to] ? `${n} conversas ${MOVE_DONE_MANY[to]}` : `${n} conversas movidas`;
  const f = folderByPath(to.folder);
  return [`${n} conversas movidas para “`, el('bdi', { text: (f && f.name) || to.folder }), '”'];
}

/** "Arquivadas 200 de 640 mensagens. As outras ficaram na pasta: ‹erro›" (o nome da pasta comum num <bdi>). */
function batchMoveFailText(to, done, total, err) {
  const tail = ` ${done.toLocaleString('pt-BR')} de ${total.toLocaleString('pt-BR')} mensagens. As outras ficaram na pasta: ${err && err.message ? err.message : 'erro desconhecido'}`;
  if (typeof to === 'string') return `${BATCH_PAST[to] || 'Movidas'}${tail}`;
  const f = folderByPath(to.folder);
  return ['Movidas para “', el('bdi', { text: (f && f.name) || to.folder }), `”${tail}`];
}

/** Mover em lote (arquivar, Lixeira, Spam, pasta): as linhas já saíram; resolve as conversas e manda os pedaços. */
async function batchMove(snap, to) {
  const progress = progressToast();
  try {
    const r = await resolveRows(snap, progress);
    const uids = r.uids;
    takeExtraRows(snap, uids);
    const label = `${BATCH_VERB[typeof to === 'string' ? to : ''] || 'Movendo'} ${plural(uids.length, 'mensagem', 'mensagens')}…`;
    const steps = r.multi > 0 || uids.length > batchChunk();
    if (steps) progress.set(label, 0, uids.length);
    const conversation = snap.grouping && snap.rows.length === 1 && uids.length > 1;
    const undoFor = (result) => {
      // A conta mudou de caixa no meio do lote (1.7): o Desfazer agiria na caixa nova — sem botão
      if (state.boxEpoch !== snap.boxEpoch) return null;
      const undo = undoOf(result, snap.folder, conversation);
      if (!undo) return null;
      undo.convs = snap.grouping ? snap.rows.length : 0;
      undo.restore = { list: snap.list, epoch: snap.endEpoch };
      return undo;
    };
    try {
      const result = await runMove(uids, to, { folder: snap.folder, onChunk: steps ? (n) => progress.set(label, n, uids.length) : null, epoch: snap.boxEpoch });
      progress.close();
      // Com o mapa do motor (UIDPLUS), o aviso conta o que saiu de verdade: as que já não estavam na pasta (outro
      // aparelho, o esvaziar) não "foram arquivadas". Sem o mapa (map null), conta as pedidas, como antes.
      const moved = result && Array.isArray(result.map) ? result.map.length : null;
      if (moved === 0) {
        toast(BATCH_NOTHING_MOVED, { error: true });
        return;
      }
      const undo = undoFor(result);
      const text = moved != null && moved < uids.length ? moveDoneText(to, moved) : batchMoveText(to, snap, uids.length);
      toast(text, undo ? { action: { label: 'Desfazer', run: () => undoMove(undo) }, undo: true } : {});
    } catch (err) {
      progress.close();
      const done = Array.isArray(err.done) ? err.done : [];
      const doneSet = new Set(done);
      putBackRows(snap, uids.filter((u) => !doneSet.has(u)));
      const undo = done.length ? undoFor(err.result) : null;
      if (undo) undo.convs = 0;
      if (done.length) toast(batchMoveFailText(to, done.length, uids.length, err), undo ? { error: true, action: { label: 'Desfazer', run: () => undoMove(undo) }, undo: true } : { error: true });
      else toastError('Não foi possível mover', err);
    }
  } finally {
    progress.close();
  }
}

/**
 * Apagar de vez em lote (Lixeira): resolve antes, pergunta com a contagem real (começa no Cancelar) e só então apaga.
 * Enquanto resolve e pergunta, a pasta fica em foreverAsking (o 2º Delete não pergunta de novo); a pergunta não vem se a
 * pessoa desistiu enquanto resolvia (Esc, gesto novo: o selEpoch mudou) ou se nenhuma delas continua marcada.
 */
async function batchForever(snap) {
  const asked = await askForever(snap);
  if (foreverAsking.get(snap.folder) === snap) foreverAsking.delete(snap.folder);
  if (!asked) return;
  const { uids, n, rows } = asked;
  takeBatchRows(snap, { counts: false });
  takeExtraRows(snap, uids);
  const chunks = progressToast();
  const label = `Apagando ${plural(n, 'mensagem', 'mensagens')}…`;
  const steps = n > batchChunk();
  if (steps) chunks.set(label, 0, n);
  // A UIDVALIDITY e a caixa da lista em que a seleção foi feita vão em todo pedaço: mudou = 'stale', nada apagado
  const guard = snap.guard || {};
  try {
    await sendChunks('deleteForever', uids, (part) => ({ folder: snap.folder, uids: part, ...guard }), steps ? (k) => chunks.set(label, k, n) : null, snap.boxEpoch);
    chunks.close();
    const conv = rows === 1 && snap.grouping && n > 1;
    toast(conv ? 'Conversa apagada de vez' : n === 1 ? 'Apagada de vez' : `${plural(n, 'mensagem apagada', 'mensagens apagadas')} de vez`);
  } catch (err) {
    chunks.close();
    const done = Array.isArray(err.done) ? err.done : [];
    const doneSet = new Set(done);
    putBackRows(snap, uids.filter((u) => !doneSet.has(u)));
    // stale: a pasta (ou a caixa) mudou desde a lista — a recarga do fim do lote traz a lista de agora
    if (done.length) toast(`Apagadas de vez ${done.length.toLocaleString('pt-BR')} de ${n.toLocaleString('pt-BR')} mensagens. As outras ficaram na pasta: ${err.message}`, { error: true });
    else if (err && err.code === 'stale') toast(`Nada foi apagado. ${err.message}`, { error: true });
    else toastError('Não foi possível apagar', err);
  } finally {
    chunks.close();
  }
}

/** A parte do apagar de vez em lote que resolve e pergunta. → { uids, n, rows } (OK) ou null (nada a apagar). */
async function askForever(snap) {
  const progress = progressToast();
  let r;
  try {
    r = await resolveRows(snap, progress);
  } finally {
    progress.close();
  }
  // A conta mudou de caixa enquanto resolvia (W5): a seleção já saiu; diz por que nada foi perguntado
  if (state.boxEpoch !== snap.boxEpoch) {
    toast(BOX_CLOSED_MODAL, { error: true });
    return null;
  }
  if (state.list !== snap.list || openPath() !== snap.folder) return null;
  // Esc ou um gesto novo enquanto resolvia, ou as linhas que já não estão marcadas: a pessoa desistiu (sem pergunta)
  const sel = state.list.sel.uids;
  if (state.selEpoch !== snap.epoch || !snap.uids.some((u) => sel.has(u))) return null;
  const uids = r.uids;
  const n = uids.length;
  const rows = snap.rows.length;
  let text;
  if (rows === 1 && n === 1) {
    const m = findMessage(uids[0]);
    text = `${m && m.subject ? `“${m.subject}”` : 'Esta mensagem'} será apagada do servidor para sempre. Não dá para desfazer.`;
  } else if (rows === 1 && snap.grouping) text = `As ${n.toLocaleString('pt-BR')} mensagens desta conversa nesta pasta serão apagadas do servidor para sempre. Não dá para desfazer.`;
  else if (snap.grouping) text = `Das ${rows.toLocaleString('pt-BR')} conversas selecionadas, as ${n.toLocaleString('pt-BR')} mensagens nesta pasta serão apagadas do servidor para sempre. Não dá para desfazer.`;
  else text = `As ${n.toLocaleString('pt-BR')} mensagens serão apagadas do servidor para sempre. Não dá para desfazer.`;
  // Outra janela aberta enquanto resolvia: não fecha a dela
  if (state.modal) {
    toast('Para apagar as selecionadas de vez, feche a janela aberta e tente de novo.', { error: true });
    return null;
  }
  // A pergunta é da caixa da seleção (W5): a troca de caixa a fecha com o aviso (folderModals) e, confirmada depois
  // dela (corrida), nada vai — com aviso, como no apagar de vez de uma mensagem (antes fechava calada)
  const asked = confirmModal({ title: 'Apagar de vez?', text, okLabel: 'Apagar de vez', danger: true });
  folderModals.set(state.modal, null);
  const ok = await asked;
  if (!ok) return null;
  if (state.boxEpoch !== snap.boxEpoch) {
    toast(EMPTY_BOX_GONE, { error: true });
    return null;
  }
  if (state.list !== snap.list || openPath() !== snap.folder) return null;
  return { uids, n, rows };
}

/**
 * Lidas/não lidas e estrela em lote (a seleção fica: D12). A tela já mudou no começo (edit); aqui resolve as conversas
 * (a estrela posta vai só na mais nova de cada linha: sem resolver) e manda os pedaços. O Desfazer volta só as que
 * mudaram (o estado de antes vem da lista e dos resumos do thread). Falha no meio: só os pedaços que não foram voltam.
 */
async function batchFlags(snap, { flag, on, edit, uids: given }) {
  const seen = flag === '\\Seen';
  const progress = progressToast();
  try {
    const r = given ? { uids: given, known: new Map(), multi: 0 } : await resolveRows(snap, progress);
    const uids = r.uids;
    const key = seen ? 'seen' : 'flagged';
    const prior = (u) => {
      if (edit && edit.before.has(u)) return !!edit.before.get(u);
      const m = r.known.get(u);
      return m ? !!m[key] : null;
    };
    const changed = uids.filter((u) => {
      const was = prior(u);
      return was !== null && was !== on;
    });
    const label = seen ? `Marcando ${plural(uids.length, 'mensagem', 'mensagens')} como ${on ? 'lidas' : 'não lidas'}…` : `${on ? 'Pondo a estrela em' : 'Tirando a estrela de'} ${plural(uids.length, 'mensagem', 'mensagens')}…`;
    const steps = r.multi > 0 || uids.length > batchChunk();
    if (steps) progress.set(label, 0, uids.length);
    // O Desfazer é da caixa do gesto (W5, como o undoFor do batchMove): a conta que mudou de servidor, porta ou usuário
    // no meio do lote = aviso sem "Desfazer" (nem ⌘Z); e o que já está na tela confere de novo ao rodar
    const undoRun = (list) => () => {
      if (state.boxEpoch !== snap.boxEpoch) {
        toast(UNDO_BOX_GONE, { error: true });
        return;
      }
      setFlags(list, flag, !on, { folder: snap.folder, epoch: snap.boxEpoch });
    };
    const undoable = (list) => list.length > 0 && state.boxEpoch === snap.boxEpoch;
    try {
      await sendChunks('setFlags', uids, (part) => ({ folder: snap.folder, uids: part, add: on ? [flag] : [], remove: on ? [] : [flag] }), steps ? (n) => progress.set(label, n, uids.length) : null, snap.boxEpoch);
      progress.close();
      const text = seen ? `${batchUnit(snap)} ${agree(snap, 'marcada', 'marcadas')} como ${on ? agree(snap, 'lida', 'lidas') : agree(snap, 'não lida', 'não lidas')}` : `${on ? 'Estrela em' : 'Estrela tirada de'} ${batchUnit(snap)}`;
      toast(text, undoable(changed) ? { action: { label: 'Desfazer', run: undoRun(changed) }, undo: true } : {});
    } catch (err) {
      progress.close();
      const done = Array.isArray(err.done) ? err.done : [];
      if (edit) edit.revert(done);
      if (!done.length) {
        toastError('Não foi possível marcar', err);
        return;
      }
      const doneSet = new Set(done);
      const back = changed.filter((u) => doneSet.has(u));
      const what = seen ? `Marcadas como ${on ? 'lidas' : 'não lidas'}` : on ? 'Estrela em' : 'Estrela tirada de';
      toast(`${what} ${done.length.toLocaleString('pt-BR')} de ${uids.length.toLocaleString('pt-BR')} mensagens. As outras ficaram como estavam: ${err.message}`, undoable(back) ? { error: true, action: { label: 'Desfazer', run: undoRun(back) }, undo: true } : { error: true });
    }
  } finally {
    progress.close();
  }
}

/** Etiquetas em lote (menu da seleção): sem aviso no fim (a pílula muda na linha) nem Desfazer, como na 1.6.0. */
async function batchTags(snap, { add, remove, edit }) {
  const progress = progressToast();
  try {
    const r = await resolveRows(snap, progress);
    const uids = r.uids;
    const label = `Mudando a etiqueta de ${plural(uids.length, 'mensagem', 'mensagens')}…`;
    const steps = r.multi > 0 || uids.length > batchChunk();
    if (steps) progress.set(label, 0, uids.length);
    try {
      await sendChunks('setTags', uids, (part) => ({ folder: snap.folder, uids: part, add, remove }), steps ? (n) => progress.set(label, n, uids.length) : null, snap.boxEpoch);
    } catch (err) {
      progress.close();
      const done = Array.isArray(err.done) ? err.done : [];
      if (edit) edit.revert(done);
      tagsRefused(err, snap.folder, add, edit && edit.open);
      if (done.length) toast(`Etiqueta mudada em ${done.length.toLocaleString('pt-BR')} de ${uids.length.toLocaleString('pt-BR')} mensagens. As outras ficaram como estavam: ${err.message}`, { error: true });
      else toastError('Não foi possível mudar a etiqueta', err);
    }
  } finally {
    progress.close();
  }
}

/**
 * O cabeçalho da lista no modo: "3 conversas selecionadas", "em ‹pasta› · 7 mensagens", a caixa e o ×. Na coluna única
 * (≤ 720 px; o painel da seleção não aparece lá), também as ações: Arquivar, Apagar, Mover e "Mais ações" (lidas, não
 * lidas, estrela, etiquetas, Spam).
 */
function selectionHeadParts() {
  const st = selStats();
  const single = document.body.classList.contains('single');
  const sp = special();
  const archived = sp === 'archive' || sp === 'all';
  const action = (name, iconName, label, key, extra = {}) => el('button', {
    class: `icon-btn small sel-tool${extra.danger ? ' danger' : ''}`,
    type: 'button',
    'data-action': name,
    title: key ? `${label} (${key})` : label,
    'aria-label': label,
    'aria-haspopup': extra.menu ? 'menu' : null,
    onclick: (event) => (name === 'sel-more' ? selMoreMenu(event.currentTarget) : runSelAction(name)),
  }, [icon(iconName)]);
  return {
    title: selTitle(st),
    sub: ['em ', el('bdi', { text: openName() }), groupingHere() ? ` · ${plural(st.messages, 'mensagem', 'mensagens')}` : ''],
    toolsKey: `sel|${single ? 'single' : 'side'}|${sp || '-'}|${groupKey()}`,
    tools: () => [
      el('button', {
        class: 'icon-btn small sel-all',
        type: 'button',
        role: 'checkbox',
        title: 'Selecionar todas as carregadas',
        'aria-label': 'Selecionar todas as carregadas',
        'aria-checked': 'false',
        onclick: () => (selStats().all ? clearSelection() : selectAllLoaded()),
      }, [el('span', { class: 'sel-box', 'aria-hidden': 'true' }, [icon('check')])]),
      ...(single
        ? [
            action('sel-archive', 'archive', 'Arquivar', 'E'),
            action('sel-delete', 'trash', sp === 'trash' ? 'Apagar de vez' : 'Apagar', 'Delete', { danger: sp === 'trash' }),
            action('sel-move', 'move', 'Mover para…', 'V'),
            action('sel-more', 'more', 'Mais ações', '', { menu: true }),
          ]
        : []),
      el('button', { class: 'icon-btn small sel-clear', type: 'button', title: 'Limpar seleção (Esc)', 'aria-label': 'Limpar seleção', onclick: () => clearSelection() }, [icon('close')]),
    ],
    update: (tools) => {
      const box = $('.sel-all', tools);
      if (box) box.setAttribute('aria-checked', st.all ? 'true' : st.rows ? 'mixed' : 'false');
      const arch = $('[data-action="sel-archive"]', tools);
      if (arch) setTool(arch, { disabled: archived, title: archived ? 'Já está no arquivo' : 'Arquivar (E)' });
    },
  };
}

/** "Mais ações" do cabeçalho da seleção (coluna única): lidas, não lidas, estrela, etiquetas e Spam/Não é spam. */
function selMoreMenu(anchor) {
  if (!selecting()) return null;
  const st = selStats();
  const rs = selRowState();
  const blocked = tagsBlocked(null, rs.keywords);
  const act = (name) => () => {
    const job = runSelAction(name);
    if (!selecting() || document.activeElement === document.body) focusList();
    return job;
  };
  return popMenu(anchor, [
    { label: 'Marcar como lidas', disabled: st.unseen === 0 && st.multi === 0, run: act('sel-read') },
    { label: 'Marcar como não lidas', disabled: st.unseen === st.messages && st.multi === 0, run: act('sel-unread') },
    { label: rs.allStarred ? 'Tirar a estrela' : 'Marcar com estrela', run: act('sel-flag') },
    { label: 'Etiquetas…', disabled: blocked, title: blocked ? NO_TAGS_TITLE : null, run: () => selTags(anchor) },
    '-',
    { label: special() === 'junk' ? 'Não é spam' : 'Spam', run: act('sel-junk') },
  ], { label: 'Mais ações' });
}

// ---------- busca e filtros (1.6.0) ----------
// state.list.search = { query, body, filters } quando há texto ou filtro (null = a pasta). Os filtros da tela:
// { unseen, flagged, attachments, tag (palavra-chave de uma etiqueta da conta), contact { address, name } | null,
// period (7 | 30 | 365 | 'custom' | null), since/until ('AAAA-MM-DD', o "Até" incluído) }. Viram os do motor em
// engineFilters (contato = só o endereço; "até" = before do dia seguinte). Trocar de pasta limpa texto e filtros; Esc
// na busca e o X limpam só o texto; "Limpar filtros" só os filtros.

const emptyFilters = () => ({ unseen: false, flagged: false, attachments: false, tag: null, contact: null, period: null, since: null, until: null });
const currentFilters = () => (state.list.search && state.list.search.filters) || emptyFilters();
const currentQuery = () => (state.list.search ? state.list.search.query : '');
const filtersOn = (f = currentFilters()) => !!(f && (f.unseen || f.flagged || f.attachments || f.tag || f.contact || f.since || f.until));
const PERIODS = [
  [7, 'Últimos 7 dias'],
  [30, 'Últimos 30 dias'],
  [365, 'Últimos 12 meses'],
];
/** Data local 'AAAA-MM-DD' (o dia de quem escolheu; o motor manda o dia ao servidor). */
const dayString = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
const dayOf = (text) => {
  const m = typeof text === 'string' ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(text) : null;
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return d.getFullYear() === Number(m[1]) && d.getMonth() === Number(m[2]) - 1 && d.getDate() === Number(m[3]) ? d : null;
};
const addDays = (date, n) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + n);
const shortDay = (text) => {
  const d = dayOf(text);
  return d ? DATE_SHORT.format(d) : '';
};
function periodLabel(f) {
  if (!f.since && !f.until) return '';
  const known = PERIODS.find(([n]) => n === f.period);
  if (known) return known[1];
  if (f.since && f.until) return `${shortDay(f.since)} – ${shortDay(f.until)}`;
  return f.since ? `Desde ${shortDay(f.since)}` : `Até ${shortDay(f.until)}`;
}

/** Filtros da tela → os do motor (só o que está ligado). */
function engineFilters(f) {
  const out = {};
  if (f.unseen) out.unseen = true;
  if (f.flagged) out.flagged = true;
  if (f.attachments) out.attachments = true;
  if (f.tag) out.keyword = f.tag;
  if (f.contact && f.contact.address) out.contact = f.contact.address;
  if (f.since) out.since = f.since;
  if (f.until) {
    const d = dayOf(f.until);
    if (d) out.before = dayString(addDays(d, 1));
  }
  return out;
}

/** Contato como aparece no chip e nas frases: o nome (se houver) e sempre o endereço no title. */
const contactLabel = (c) => (c ? c.name || c.address : '');

/** Rótulos dos filtros ligados, na ordem da barra (texto ou nós; nome de etiqueta/contato num <bdi>). */
function filterLabels(f) {
  const out = [];
  if (f.unseen) out.push(['Não lidas']);
  if (f.flagged) out.push(['Com estrela']);
  if (f.attachments) out.push(['Com anexo']);
  const tag = f.tag ? tagByKeyword(f.tag) : null;
  if (tag) out.push(['Etiqueta ', el('bdi', { text: tag.name })]);
  if (f.contact) out.push(['Com: ', el('bdi', { text: contactLabel(f.contact) })]);
  const period = periodLabel(f);
  if (period) out.push([period]);
  return out;
}

/** Frase do "nada com esses filtros": "Nenhuma mensagem não lida, com estrela, com a etiqueta “X” em Entrada." */
function filtersSentence(f, query) {
  const bits = []; // { parts, paren } — o período vai entre parênteses, sem vírgula antes
  if (f.unseen) bits.push({ parts: [' não lida'] });
  if (f.flagged) bits.push({ parts: [' com estrela'] });
  if (f.attachments) bits.push({ parts: [' com anexo'] });
  const tag = f.tag ? tagByKeyword(f.tag) : null;
  if (tag) bits.push({ parts: [' com a etiqueta “', el('bdi', { text: tag.name }), '”'] });
  if (f.contact) bits.push({ parts: [' de ou para ', el('bdi', { text: contactLabel(f.contact) })] });
  if (query) bits.push({ parts: [' com “', el('bdi', { text: query }), '”'] });
  const period = periodLabel(f);
  if (period) bits.push({ parts: [` (${period.charAt(0).toLowerCase()}${period.slice(1)})`], paren: true });
  const parts = ['Nenhuma mensagem'];
  bits.forEach((b, i) => {
    if (i > 0 && !b.paren) parts.push(',');
    parts.push(...b.parts);
  });
  parts.push(' em ', el('bdi', { text: openName() || 'esta pasta' }), '.');
  return parts;
}

/** Quantas não lidas a pasta aberta tem (para o chip "Não lidas · 12"). */
function folderUnseen() {
  const f = folderByPath(openPath());
  if (f && typeof f.unseen === 'number') return f.unseen;
  return openPath() === inboxPath() && typeof state.inboxUnseen === 'number' ? state.inboxUnseen : null;
}

function syncSearchClear() {
  $('#search-clear').hidden = !$('#search').value && !currentQuery();
}

/**
 * Texto e filtros juntos num SEARCH só (o motor pagina igual à lista). Sem texto nem filtro = a pasta. O leitor fica
 * aberto (a mensagem não some da tela ao filtrar).
 */
/** Assinatura da busca (texto, corpo, filtros; o contato pelo endereço) para saber se mudou. */
const searchSig = (s) => (s ? JSON.stringify([s.query, !!s.body, Object.keys(emptyFilters()).map((k) => (k === 'contact' ? (s.filters.contact ? s.filters.contact.address : null) : s.filters[k] == null ? null : s.filters[k]))]) : '');

function applySearch({ query = currentQuery(), body = state.list.search ? !!state.list.search.body : false, filters = currentFilters(), force = false } = {}) {
  // Agendados não tem busca nem filtros: uma etiqueta clicada no painel ali filtra a Entrada
  if (inScheduled()) {
    if (!filtersOn({ ...emptyFilters(), ...filters })) return;
    setFolder(inboxPath());
  }
  const text = String(query || '').trim().slice(0, 200);
  const f = { ...emptyFilters(), ...filters };
  const search = text || filtersOn(f) ? { query: text, body: !!body && !!text, filters: f } : null;
  const had = !!state.list.search;
  $('#search').value = text;
  // Nada mudou (Esc na busca vazia com filtros, a mesma escolha de novo): a lista fica como está (páginas, rolagem,
  // seleção). Enter na busca refaz (force).
  if ((!search && !had) || (!force && search && had && searchSig(search) === searchSig(state.list.search))) {
    syncSearchClear();
    renderFilterBar();
    return;
  }
  setReaderWide(false); // o resultado aparece na lista (1.8)
  replaceList({ ...freshList(), search });
  rows.clear();
  syncSearchClear();
  renderFilterBar();
  renderFolders(); // a etiqueta escolhida no painel fica marcada
  loadList();
}

function runSearch(query, body = false, { force = false } = {}) {
  applySearch({ query, body, force });
}
/** Limpa só o texto (Esc na busca, X): os filtros ficam. */
function clearSearch() {
  applySearch({ query: '', body: false });
}
/** Limpa só os filtros: o texto fica. */
function clearFilters() {
  applySearch({ filters: emptyFilters() });
}
function setFilters(patch) {
  applySearch({ filters: { ...currentFilters(), ...patch } });
}
function toggleFilter(key) {
  setFilters({ [key]: !currentFilters()[key] });
}

// ---------- barra de filtros ----------

let filterBar = null; // nós fixos da barra (atualizados no lugar: o foco num chip não se perde)
let filterRoving = 0;

function filterChip(id, label, onclick, { menu = false } = {}) {
  return el('button', {
    id,
    class: 'chip',
    type: 'button',
    tabindex: '-1',
    'aria-pressed': menu ? null : 'false',
    'aria-haspopup': menu ? 'true' : null,
    'aria-expanded': menu ? 'false' : null,
    onclick,
  }, [el('span', { class: 'chip-text', text: label })]);
}
/** × de um chip: tira o filtro e deixa o foco no próprio chip (o × some com o foco nele). */
function chipX(id, label, onclick, chip = null) {
  return el('button', {
    id,
    class: 'chip-x',
    type: 'button',
    tabindex: '-1',
    title: label,
    'aria-label': label,
    onclick: (event) => {
      if (chip && event.currentTarget === document.activeElement) chip.focus();
      onclick();
    },
  }, [icon('close')]);
}

function buildFilterBar() {
  const bar = $('#filter-bar');
  const unseen = filterChip('f-unseen', 'Não lidas', () => toggleFilter('unseen'));
  unseen.title = 'Só as não lidas (Shift+U)';
  const flagged = filterChip('f-flagged', 'Com estrela', () => toggleFilter('flagged'));
  flagged.title = 'Só as com estrela (Shift+S)';
  const attach = filterChip('f-attach', 'Com anexo', () => toggleFilter('attachments'));
  const tag = filterChip('f-tag', 'Etiqueta', (event) => openTagFilter(event.currentTarget), { menu: true });
  const tagX = chipX('f-tag-x', 'Tirar o filtro de etiqueta', () => setFilters({ tag: null }), tag);
  const contact = filterChip('f-contact', 'Contato', (event) => openContactFilter(event.currentTarget), { menu: true });
  const contactX = chipX('f-contact-x', 'Tirar o filtro de contato', () => setFilters({ contact: null }), contact);
  const period = filterChip('f-period', 'Período', (event) => openPeriodFilter(event.currentTarget), { menu: true });
  const periodX = chipX('f-period-x', 'Tirar o filtro de período', () => setFilters({ period: null, since: null, until: null }), period);
  // "Limpar filtros" some com o foco nele: o foco vai para o 1º chip
  const clear = el('button', {
    id: 'f-clear',
    class: 'link-btn filter-clear',
    type: 'button',
    tabindex: '-1',
    text: 'Limpar filtros',
    onclick: (event) => {
      if (event.currentTarget === document.activeElement) unseen.focus();
      clearFilters();
    },
  });
  const group = (a, b) => el('span', { class: 'chip-group' }, [a, b]);
  bar.replaceChildren(unseen, flagged, attach, group(tag, tagX), group(contact, contactX), group(period, periodX), clear);
  // Uma parada de Tab na barra; ←/→ (e Home/End) andam entre os chips; ↓ abre o menu do chip
  bar.addEventListener('keydown', (event) => {
    const items = filterItems();
    const i = items.indexOf(document.activeElement);
    if (i < 0) return;
    let next = -1;
    if (event.key === 'ArrowRight') next = (i + 1) % items.length;
    else if (event.key === 'ArrowLeft') next = (i - 1 + items.length) % items.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = items.length - 1;
    else if (event.key === 'ArrowDown' && items[i].getAttribute('aria-haspopup')) {
      event.preventDefault();
      event.stopPropagation();
      items[i].click();
      return;
    }
    if (next < 0) return;
    event.preventDefault();
    event.stopPropagation();
    syncRoving(items, next);
    items[next].focus();
  });
  bar.addEventListener('focusin', (event) => {
    const items = filterItems();
    const i = items.indexOf(event.target);
    if (i >= 0 && i !== filterRoving) syncRoving(items, i);
  });
  // Barra mais larga que a lista: a roda vertical rola para o lado e as bordas com chips escondidos esmaecem
  bar.addEventListener('wheel', (event) => {
    if (bar.scrollWidth <= bar.clientWidth || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
    event.preventDefault();
    bar.scrollLeft += event.deltaY;
  }, { passive: false });
  bar.addEventListener('scroll', () => syncFilterFade(), { passive: true });
  if (typeof ResizeObserver === 'function') new ResizeObserver(() => syncFilterFade()).observe(bar);
  filterBar = { bar, unseen, flagged, attach, tag, tagX, contact, contactX, period, periodX, clear };
}
function syncFilterFade() {
  if (!filterBar) return;
  const { bar } = filterBar;
  const max = bar.scrollWidth - bar.clientWidth;
  bar.classList.toggle('more-left', max > 1 && bar.scrollLeft > 1);
  bar.classList.toggle('more-right', max > 1 && bar.scrollLeft < max - 1);
}
const filterItems = () => (filterBar ? Array.from(filterBar.bar.querySelectorAll('button')).filter((b) => !b.hidden && !b.closest('[hidden]')) : []);
function syncRoving(items = filterItems(), index = null) {
  // O item pedido (setas) ou, sem ele, o foco num item da barra manda (um × que sumiu levou o foco para o chip dele)
  const focused = index != null ? index : items.indexOf(document.activeElement);
  if (focused >= 0) filterRoving = focused;
  if (filterRoving >= items.length) filterRoving = 0;
  items.forEach((b, i) => b.setAttribute('tabindex', i === filterRoving ? '0' : '-1'));
}

function setChip(chip, parts, on, title = '') {
  const sig = JSON.stringify([parts.map((p) => (typeof p === 'string' ? p : p.textContent)), on, title]);
  if (chip.dataset.sig === sig) return;
  chip.dataset.sig = sig;
  $('.chip-text', chip).replaceChildren(...parts);
  chip.classList.toggle('on', !!on);
  if (chip.hasAttribute('aria-pressed')) chip.setAttribute('aria-pressed', on ? 'true' : 'false');
  chip.title = title;
}

function renderFilterBar() {
  const bar = $('#filter-bar');
  if (!bar) return;
  // Agendados (1.6.0): sem filtros
  bar.hidden = inScheduled();
  if (bar.hidden) return;
  if (!filterBar) buildFilterBar();
  const f = currentFilters();
  const unseen = folderUnseen();
  setChip(filterBar.unseen, [f.unseen || !unseen ? 'Não lidas' : `Não lidas · ${unseen > 9999 ? '9999+' : unseen.toLocaleString('pt-BR')}`], f.unseen, 'Só as não lidas (Shift+U)');
  setChip(filterBar.flagged, ['Com estrela'], f.flagged, 'Só as com estrela (Shift+S)');
  setChip(filterBar.attach, ['Com anexo'], f.attachments, 'Só as com anexo');
  const tag = f.tag ? tagByKeyword(f.tag) : null;
  if (tag) {
    const dot = el('span', { class: 'chip-dot', 'aria-hidden': 'true' });
    dot.style.setProperty('--c', toneVar(tag.tone));
    setChip(filterBar.tag, [dot, el('bdi', { text: tag.name })], true, `Etiqueta: ${tag.name}`);
  } else setChip(filterBar.tag, ['Etiqueta', el('span', { class: 'caret', 'aria-hidden': 'true', text: '▾' })], false, 'Filtrar por etiqueta');
  filterBar.tagX.hidden = !tag;
  if (f.contact) setChip(filterBar.contact, ['Com: ', el('bdi', { text: contactLabel(f.contact) })], true, `Mensagens de ou para ${f.contact.address}`);
  else setChip(filterBar.contact, ['Contato', el('span', { class: 'caret', 'aria-hidden': 'true', text: '▾' })], false, 'Filtrar por contato');
  filterBar.contactX.hidden = !f.contact;
  const period = periodLabel(f);
  if (period) setChip(filterBar.period, [period], true, `Período: ${period}`);
  else setChip(filterBar.period, ['Período', el('span', { class: 'caret', 'aria-hidden': 'true', text: '▾' })], false, 'Filtrar por data');
  filterBar.periodX.hidden = !period;
  filterBar.clear.hidden = !filtersOn(f);
  syncRoving();
  syncFilterFade();
}

/** Popover da barra (contato, datas): fecha ao clicar fora, rolar a página ou a janela perder o foco; Esc devolve o foco. */
function openPopover(anchor, content, { label, onClose = null, initialFocus = null } = {}) {
  closeMenu({ restore: false });
  const node = el('div', { class: 'popover', role: 'dialog', 'aria-label': label }, [content]);
  const close = ({ restore = true } = {}) => {
    if (!state.menu || state.menu.node !== node) return;
    state.menu = null;
    document.removeEventListener('mousedown', onOutside, true);
    window.removeEventListener('resize', onDismiss);
    window.removeEventListener('blur', onDismiss);
    node.remove();
    if (anchor) anchor.setAttribute('aria-expanded', 'false');
    if (restore) focusAnchor(anchor);
    if (typeof onClose === 'function') onClose();
  };
  const onOutside = (event) => {
    if (node.contains(event.target)) return;
    if (anchor && anchor.contains(event.target)) menuClosed = { anchor, at: Date.now() };
    close({ restore: false });
  };
  const onDismiss = () => close({ restore: false });
  node.addEventListener('keydown', (event) => {
    event.stopPropagation(); // as teclas do popover não chegam aos atalhos da lista
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
    }
  });
  document.body.append(node);
  const box = node.getBoundingClientRect();
  const rect = anchor ? anchor.getBoundingClientRect() : { left: 8, bottom: 8, top: 8 };
  const left = Math.min(Math.max(8, rect.left), Math.max(8, window.innerWidth - box.width - 12));
  let top = rect.bottom + 4;
  if (top + box.height > window.innerHeight - 8) top = Math.max(8, rect.top - box.height - 4);
  node.style.left = `${Math.round(left)}px`;
  node.style.top = `${Math.round(top)}px`;
  state.menu = { node, anchor, label, close, items: [] };
  if (anchor) anchor.setAttribute('aria-expanded', 'true');
  document.addEventListener('mousedown', onOutside, true);
  window.addEventListener('resize', onDismiss);
  window.addEventListener('blur', onDismiss);
  (initialFocus ? $(initialFocus, node) : node.querySelector('input, button'))?.focus();
  return close;
}

function openTagFilter(anchor) {
  if (anchor && menuClosed.anchor === anchor && Date.now() - menuClosed.at < 300) return;
  const f = currentFilters();
  const tags = tagsList();
  const items = tags.map((t) => ({ label: t.name, bdi: true, tone: t.tone, radio: true, checked: f.tag === t.keyword, run: () => setFilters({ tag: f.tag === t.keyword ? null : t.keyword }) }));
  if (items.length) items.push('-');
  items.push({ label: tags.length ? 'Gerenciar etiquetas…' : 'Criar etiqueta…', run: () => tagsModal() });
  if (popMenu(anchor, items, { label: 'Filtrar por etiqueta', onClose: () => anchor.setAttribute('aria-expanded', 'false') })) anchor.setAttribute('aria-expanded', 'true');
}

function openPeriodFilter(anchor) {
  if (anchor && menuClosed.anchor === anchor && Date.now() - menuClosed.at < 300) return;
  const f = currentFilters();
  const today = new Date();
  const items = [
    { label: 'Qualquer data', radio: true, checked: !f.since && !f.until, run: () => setFilters({ period: null, since: null, until: null }) },
    ...PERIODS.map(([n, label]) => ({ label, radio: true, checked: f.period === n, run: () => setFilters({ period: n, since: dayString(addDays(today, -n)), until: null }) })),
    '-',
    { label: 'Escolher datas…', radio: true, checked: !!(f.since || f.until) && !PERIODS.some(([n]) => n === f.period), run: () => periodModal() },
  ];
  if (popMenu(anchor, items, { label: 'Filtrar por data', onClose: () => anchor.setAttribute('aria-expanded', 'false') })) anchor.setAttribute('aria-expanded', 'true');
}

/** "Escolher datas…": De e Até (os dois dias entram); um dos dois basta. */
function periodModal() {
  const f = currentFilters();
  const today = dayString(new Date());
  const from = el('input', { id: 'period-from', class: 'input', type: 'date', min: '1990-01-01', max: today });
  const to = el('input', { id: 'period-to', class: 'input', type: 'date', min: '1990-01-01', max: today });
  from.value = f.since || '';
  to.value = f.until || '';
  const error = el('p', { class: 'modal-error', role: 'alert', hidden: true });
  const apply = () => {
    const a = from.value ? dayOf(from.value) : null;
    const b = to.value ? dayOf(to.value) : null;
    const fail = (text) => {
      error.textContent = text;
      error.hidden = false;
    };
    if ((from.value && !a) || (to.value && !b)) return fail('Data inválida.');
    if (!a && !b) return fail('Escolha pelo menos uma das datas.');
    if ((a && a.getFullYear() < 1990) || (b && b.getFullYear() < 1990)) return fail('Escolha uma data a partir de 1990.');
    if (a && b && a > b) return fail('A data inicial tem de vir antes da final.');
    if (a && a > new Date()) return fail('A data inicial não pode ser no futuro.');
    if (b && b > new Date()) return fail('A data final não pode ser no futuro.');
    closeModal(true);
    setFilters({ period: 'custom', since: a ? dayString(a) : null, until: b ? dayString(b) : null });
  };
  const card = el('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'modal-title' }, [
    el('h2', { id: 'modal-title', text: 'Escolher datas' }),
    el('div', { class: 'period-fields' }, [el('label', { class: 'field' }, [el('span', { text: 'De' }), from]), el('label', { class: 'field' }, [el('span', { text: 'Até' }), to])]),
    el('p', { class: 'modal-hint', text: 'Os dois dias entram. Deixe um vazio para não ter limite desse lado.' }),
    error,
    el('div', { class: 'modal-actions' }, [
      el('button', { id: 'period-cancel', class: 'btn ghost', type: 'button', text: 'Cancelar', onclick: () => closeModal(false) }),
      el('button', { id: 'period-ok', class: 'btn primary', type: 'button', text: 'Aplicar', onclick: apply }),
    ]),
  ]);
  for (const input of [from, to]) {
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        apply();
      }
    });
  }
  showModal('period', card, { initialFocus: '#period-from', restoreFocus: () => (filterBar ? filterBar.period : null) });
}

function openContactFilter(anchor) {
  if (anchor && menuClosed.anchor === anchor && Date.now() - menuClosed.at < 300) return;
  const input = el('input', {
    id: 'contact-filter-input',
    class: 'input',
    type: 'text',
    placeholder: 'Nome ou e-mail',
    'aria-label': 'Contato: nome ou e-mail',
    autocomplete: 'off',
    spellcheck: 'false',
    maxlength: '254',
  });
  const listbox = el('div', { id: 'contact-filter-list', class: 'suggest-list', role: 'listbox', 'aria-label': 'Sugestões de endereços', hidden: true });
  const error = el('p', { class: 'popover-error', role: 'alert', hidden: true });
  const current = currentFilters().contact;
  if (current) input.value = current.address;
  let close = null;
  const pick = (who) => {
    if (close) close();
    setFilters({ contact: { address: lower(who.address), name: who.name || '' } });
  };
  const suggest = attachSuggest(input, listbox, {
    token: () => ({ text: input.value.trim(), start: 0, end: input.value.length }),
    onPick: (who) => pick(who),
  });
  input.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.defaultPrevented) return;
    event.preventDefault();
    const typed = input.value.trim().replace(/^mailto:/i, '');
    const parsed = parseAddresses(typed);
    if (parsed.list.length === 1 && !parsed.invalid.length) pick(parsed.list[0]);
    else {
      error.textContent = typed ? 'Digite um e-mail válido ou escolha uma sugestão.' : 'Digite um nome ou e-mail.';
      error.hidden = false;
    }
  });
  input.addEventListener('input', () => {
    error.hidden = true;
  });
  const content = el('div', { class: 'contact-filter' }, [input, listbox, error, el('p', { class: 'popover-hint', text: 'Mensagens de ou para este endereço, nesta pasta.' })]);
  close = openPopover(anchor, content, { label: 'Filtrar por contato', initialFocus: '#contact-filter-input', onClose: () => suggest.close() });
  if (input.value) input.select();
}

// ---------- sugestões de endereços (filtro de contato e Para/Cc/Cco) ----------

/**
 * Lista de sugestões ligada a um campo (combobox): o trecho digitado (token) vai ao main depois de 120 ms (2 letras ou
 * mais); ↑/↓ andam (aria-activedescendant), Enter/Tab escolhem a ativa, Esc fecha sem sair do campo (nem minimiza o
 * editor), Shift+Delete esquece o endereço. A 1ª vem ativa só enquanto o trecho não é um endereço completo: com o
 * endereço inteiro digitado, Tab/Enter ficam com ele (a não ser que a sugestão seja ele mesmo, com o nome) — senão um
 * parecido (ana@empresa.com.br no lugar de ana@empresa.com, o endereço de um golpista) tomaria o lugar. Cada tecla
 * deixa a lista velha sem ativa até a resposta nova (Tab logo depois de digitar outro endereço não escolhe a antiga).
 * Nome e endereço por textContent; o endereço sempre à vista.
 */
function attachSuggest(input, listbox, { token, onPick }) {
  let items = [];
  let active = -1;
  let seq = 0;
  let shownFor = null; // o trecho para o qual a lista à vista foi montada
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-controls', listbox.id);
  input.setAttribute('aria-expanded', 'false');
  const setActive = (i) => {
    const options = Array.from(listbox.children);
    options.forEach((o, n) => {
      o.classList.toggle('active', n === i);
      o.setAttribute('aria-selected', n === i ? 'true' : 'false');
    });
    active = options[i] ? i : -1;
    if (active >= 0) {
      input.setAttribute('aria-activedescendant', options[active].id);
      options[active].scrollIntoView({ block: 'nearest' });
    } else input.removeAttribute('aria-activedescendant');
  };
  const close = () => {
    seq++;
    items = [];
    active = -1;
    shownFor = null;
    listbox.replaceChildren();
    listbox.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
  };
  const render = () => {
    if (!items.length) {
      close();
      return;
    }
    listbox.replaceChildren(...items.map((who, i) => {
      const option = el('div', { id: `${listbox.id}-${i}`, class: 'suggest-opt', role: 'option', 'aria-selected': 'false', title: `${who.address} · Shift+Delete esquece este endereço` }, [
        who.name ? el('bdi', { class: 's-name', text: who.name }) : null,
        who.name ? el('span', { class: 's-sep', 'aria-hidden': 'true', text: ' — ' }) : null,
        el('span', { class: 's-addr', text: who.address }),
      ]);
      // mousedown sem tirar o foco do campo (o blur fecharia a lista antes do clique)
      option.addEventListener('mousedown', (event) => {
        event.preventDefault();
        choose(i);
      });
      return option;
    }));
    listbox.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    // Endereço completo digitado: nenhuma vem escolhida, a não ser a que é ele mesmo
    const typed = lower(String(shownFor || '').replace(/^mailto:/i, '').trim());
    setActive(validEmail(typed) ? items.findIndex((x) => lower(x.address) === typed) : 0);
  };
  const choose = (i) => {
    const who = items[i];
    if (!who) return;
    const t = token();
    close();
    onPick(who, t);
  };
  const lookup = debounce(async () => {
    const t = token();
    const text = t ? t.text : '';
    if (!text || [...text].length < 2 || text.includes('<')) {
      close();
      return;
    }
    const mine = ++seq;
    let found = [];
    try {
      found = await api.contacts(text, 8);
    } catch {
      found = [];
    }
    const now = token();
    if (mine !== seq || document.activeElement !== input || !now || now.text !== text) return;
    items = (Array.isArray(found) ? found : []).filter((x) => x && typeof x.address === 'string' && validEmail(x.address)).slice(0, 8).map((x) => ({ address: x.address, name: typeof x.name === 'string' ? x.name.replace(BIDI_MARKS, '') : '' }));
    suggestions = items.map((x) => (x.name ? `${x.name} — ${x.address}` : x.address));
    shownFor = text;
    render();
  }, 120);
  input.addEventListener('input', () => {
    // A lista à vista é do trecho de antes: fica sem ativa (Tab/Enter não a escolhem) até a resposta nova
    seq++;
    if (items.length) setActive(-1);
    lookup();
  });
  input.addEventListener('blur', () => {
    lookup.cancel();
    close();
  });
  input.addEventListener('keydown', async (event) => {
    if (listbox.hidden || !items.length) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      event.stopPropagation();
      const n = items.length;
      setActive(active < 0 ? (event.key === 'ArrowDown' ? 0 : n - 1) : (active + (event.key === 'ArrowDown' ? 1 : -1) + n) % n);
    } else if ((event.key === 'Enter' || event.key === 'Tab') && active >= 0) {
      event.preventDefault();
      event.stopPropagation();
      choose(active);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if (event.key === 'Delete' && event.shiftKey && active >= 0) {
      event.preventDefault();
      event.stopPropagation();
      const who = items[active];
      items.splice(active, 1);
      const keep = Math.min(active, items.length - 1);
      render();
      if (items.length) setActive(keep);
      let ok = false;
      try {
        ok = await api.forgetContact(who.address);
      } catch {
        ok = false;
      }
      toast(ok ? ['Endereço esquecido: ', el('bdi', { text: who.address })] : 'Não foi possível esquecer o endereço.', { error: !ok });
    }
  });
  return { close, isOpen: () => !listbox.hidden };
}
let suggestions = []; // smoke: as últimas sugestões mostradas

/** Trecho em edição num campo de endereços: depois da última vírgula ou ponto e vírgula fora de aspas e <…>. */
function addressToken(input) {
  const value = input.value;
  const caret = typeof input.selectionStart === 'number' ? input.selectionStart : value.length;
  let start = 0;
  let quoted = false;
  let angle = false;
  for (let i = 0; i < caret; i++) {
    const ch = value[i];
    if (ch === '"') quoted = !quoted;
    else if (!quoted && ch === '<') angle = true;
    else if (!quoted && ch === '>') angle = false;
    else if (!quoted && !angle && (ch === ',' || ch === ';' || ch === '\n')) start = i + 1;
  }
  let end = caret;
  while (end < value.length && !/[,;\n]/.test(value[end])) end++;
  return { text: value.slice(start, caret).trim(), start, end };
}

/** A sugestão escolhida entra como "Nome <endereço>, " no lugar do trecho digitado (span = addressToken). */
function pickAddress(input, who, span = addressToken(input)) {
  const value = input.value;
  const before = value.slice(0, span.start);
  const after = value.slice(span.end).replace(/^[\s,;]+/, '');
  const lead = before && !/[\s]$/.test(before) ? ' ' : '';
  const insert = `${lead}${addrInput(who)}, `;
  input.value = `${before}${insert}${after}`;
  const caret = before.length + insert.length;
  input.setSelectionRange(caret, caret);
}

/** Para/Cc/Cco: a sugestão escolhida entra como "Nome <endereço>, " no lugar do trecho digitado. */
function wireAddressSuggest() {
  const listbox = $('#addr-suggest');
  for (const name of ['to', 'cc', 'bcc']) {
    const input = field(name);
    const suggest = attachSuggest(input, listbox, {
      token: () => addressToken(input),
      onPick: (who, t) => {
        pickAddress(input, who, t || addressToken(input));
        if (input.classList.contains('invalid')) checkAddresses();
      },
    });
    // A lista fica embaixo do campo com o foco (uma só para os três)
    input.addEventListener('focus', () => {
      const row = input.closest('.cfield');
      const body = input.closest('.compose-body');
      if (!row || !body) return;
      listbox.style.top = `${row.offsetTop + row.offsetHeight}px`;
      listbox.style.left = `${input.offsetLeft}px`;
      listbox.style.width = `${Math.max(220, input.offsetWidth)}px`;
    });
    input.addEventListener('focus', () => suggest.close());
  }
}

// ---------- etiquetas (1.6.0) ----------
// As etiquetas da conta vêm do main (mail:info e o evento 'account'): [{ id, keyword, name, tone }] — tone = 1..8 da
// paleta (--c1..--c8). A tela nunca inventa palavra-chave: cria/renomeia/apaga pelo mail:update-tags e aplica com o
// setTags do motor. Palavras-chave da mensagem que não são de nenhuma etiqueta (apagada, de outro programa) não
// aparecem. canTag (da lista e da mensagem aberta): false = a pasta não guarda etiquetas.

const TAGS_MAX = 12;
const TAG_NAME_MAX = 32;
const TAG_TONES = 8;
const toneVar = (tone) => (Number.isInteger(tone) && tone >= 1 && tone <= TAG_TONES ? `var(--c${tone})` : 'var(--c8)');
/** Etiquetas da conta, conferidas (o que não tem cara de etiqueta fica de fora). */
function cleanTags(list) {
  const out = [];
  for (const t of Array.isArray(list) ? list.slice(0, TAGS_MAX) : []) {
    if (!t || typeof t.id !== 'string' || typeof t.keyword !== 'string' || !/^palette_[a-z0-9_]{1,40}$/.test(t.keyword) || typeof t.name !== 'string' || !t.name) continue;
    out.push({ id: t.id, keyword: t.keyword, name: t.name.replace(BIDI_MARKS, '').slice(0, 64), tone: Number.isInteger(t.tone) && t.tone >= 1 && t.tone <= TAG_TONES ? t.tone : TAG_TONES });
  }
  return out;
}
const tagsList = () => (state.info && Array.isArray(state.info.tags) ? state.info.tags : []);
const tagByKeyword = (keyword) => tagsList().find((t) => t.keyword === keyword) || null;
/** As etiquetas (da conta) de uma lista de palavras-chave, na ordem das etiquetas da conta. */
const messageTags = (keywords) => {
  const have = new Set(Array.isArray(keywords) ? keywords : []);
  return tagsList().filter((t) => have.has(t.keyword));
};
/** Etiquetas no nome acessível da linha. */
const tagsLabel = (keywords) => {
  const known = messageTags(keywords);
  return known.length ? ` ${known.length === 1 ? 'Etiqueta' : 'Etiquetas'}: ${known.map((t) => t.name).join(', ')}.` : '';
};
/** Pílulas da linha: até 3 e "+N". */
function rowTags(keywords) {
  const known = messageTags(keywords);
  const shown = known.slice(0, 3).map((t) => ({ label: t.name, color: toneVar(t.tone) }));
  if (known.length > 3) shown.push({ label: `+${known.length - 3}`, more: true, title: known.slice(3).map((t) => t.name).join(', ') });
  return shown;
}
function tagPill(t) {
  const pill = el('span', { class: 'tag', text: t.name });
  pill.style.setProperty('--c', toneVar(t.tone));
  return pill;
}
/** A pasta aberta guarda etiquetas? false só quando o servidor disse que não (null = não se sabe: tenta e confere). */
function canTagHere(message = state.message) {
  if (message && typeof message.canTag === 'boolean') return message.canTag;
  return state.list.canTag === false ? false : state.list.canTag === true ? true : null;
}
const NO_TAGS_TITLE = 'Este servidor não guarda etiquetas nesta pasta.';

/**
 * O que dá para fazer com etiquetas aqui: tirar sempre; pôr = todas (canTag true ou não se sabe) ou só as palavras que a
 * pasta ainda guarda (canTag false com tagKeywords: o Dovecot cheio de palavras perde o \* mas aceita as já listadas).
 * → { add(keyword), any (alguma etiqueta da conta dá para pôr) }.
 */
function tagAbility(message = null) {
  const can = canTagHere(message);
  if (can !== false) return { add: () => true, any: true };
  const source = message && typeof message.canTag === 'boolean' ? message.tagKeywords : state.list.tagKeywords;
  const keep = new Set(Array.isArray(source) ? source.filter((k) => typeof k === 'string').map(lower) : []);
  return { add: (k) => keep.has(k), any: tagsList().some((t) => keep.has(t.keyword)) };
}
/** O botão Etiquetas fica desligado só quando não há o que pôr nem o que tirar. */
function tagsBlocked(message, keywords) {
  const ability = tagAbility(message);
  if (ability.any) return false;
  const kw = new Set(Array.isArray(keywords) ? keywords : []);
  return !tagsList().some((t) => kw.has(t.keyword));
}

/**
 * Menu de etiquetas de uma ou várias mensagens (botão Etiquetas do leitor, tecla L, menu da linha): uma caixa de
 * marcar por etiqueta (marcada = todas as mensagens têm; mista = só algumas, e escolher põe em todas), que aplica na
 * hora e deixa o menu aberto; no fim, "Gerenciar etiquetas…".
 */
function openTagMenu(anchor, uids, { at = null, folder = openPath(), resolve = null, apply = null } = {}) {
  const list = uidList(uids);
  if (!list.length) return;
  // A aberta só conta se for da pasta destas UIDs (um bloco de Enviados na conversa tem outra numeração)
  const here = state.message && state.openFolder === folder ? state.message : null;
  const messages = list.map((u) => (here && here.uid === u ? here : (folder === openPath() && findMessage(u)) || convMember(folder, u))).filter(Boolean);
  const has = (k) => messages.length > 0 && messages.every((m) => Array.isArray(m.keywords) && m.keywords.includes(k));
  const any = (k) => messages.some((m) => Array.isArray(m.keywords) && m.keywords.includes(k));
  const allowed = tagAbility(here && list.includes(here.uid) ? here : null);
  if (!allowed.any && !tagsList().some((t) => any(t.keyword))) {
    toast(NO_TAGS_TITLE, { error: true });
    return;
  }
  // Conversa da linha: as UIDs que só o motor conhece entram na 1ª vez (uma busca por menu aberto)
  let target = null;
  const all = () => (target ||= resolve ? resolve() : Promise.resolve(list));
  const items = tagsList().map((t) => {
    // Só algumas das mensagens têm (1.7): mista; escolher põe em todas
    const checked = has(t.keyword) ? true : any(t.keyword) ? 'mixed' : false;
    // Pasta que não guarda palavras novas: tirar sempre; pôr só as que ela já guarda (a mista também é pôr)
    const off = checked !== true && !allowed.add(t.keyword);
    return {
      label: t.name,
      bdi: true,
      tone: t.tone,
      checked,
      keepOpen: true,
      disabled: off,
      title: off ? NO_TAGS_TITLE : null,
      // A seleção (1.7) manda pelo lote dela (conversas resolvidas uma vez, pedaços, progresso)
      run: async (on) => (apply ? apply(on ? [t.keyword] : [], on ? [] : [t.keyword]) : setTags(await all(), on ? [t.keyword] : [], on ? [] : [t.keyword], { folder })),
    };
  });
  if (items.length) items.push('-');
  items.push({ label: items.length ? 'Gerenciar etiquetas…' : 'Criar etiqueta…', run: () => tagsModal() });
  popMenu(anchor, items, { label: 'Etiquetas', at });
}

/**
 * A parte da tela de pôr (add) e tirar (remove) etiquetas: as da lista aberta (se é a pasta delas), a aberta e os blocos
 * da conversa nesta pasta mudam já. → { open, revert(feitas) } (revert volta atrás tudo, menos as UIDs em `feitas`).
 */
function editTags(list, add, remove, folder) {
  const set = new Set(list);
  const hit = folder === openPath() ? state.list.messages.filter((m) => set.has(m.uid)) : [];
  const open = state.message && state.openFolder === folder && set.has(state.message.uid) ? state.message : null;
  // Os blocos da conversa aberta nesta pasta acompanham (a conversa mostra as etiquetas de todas)
  const blocks = state.conv && state.conv.folder === folder ? state.conv.members.filter((m) => set.has(m.uid)) : [];
  const before = new Map(hit.map((m) => [m.uid, Array.isArray(m.keywords) ? m.keywords.slice() : []]));
  const blocksBefore = blocks.map((m) => (Array.isArray(m.keywords) ? m.keywords.slice() : []));
  const openBefore = open ? (Array.isArray(open.keywords) ? open.keywords.slice() : []) : null;
  const next = (kws) => {
    const s = new Set(Array.isArray(kws) ? kws : []);
    for (const k of add) s.add(k);
    for (const k of remove) s.delete(k);
    return Array.from(s).slice(0, 12);
  };
  const paint = () => {
    renderList();
    refreshReaderTags();
  };
  for (const m of hit) m.keywords = next(m.keywords);
  for (const m of blocks) m.keywords = next(m.keywords);
  if (open) open.keywords = next(open.keywords);
  paint();
  return {
    open,
    revert(done = []) {
      const keep = new Set(done);
      for (const m of hit) if (!keep.has(m.uid)) m.keywords = before.get(m.uid);
      blocks.forEach((m, i) => {
        if (!keep.has(m.uid)) m.keywords = blocksBefore[i];
      });
      if (open && !keep.has(open.uid)) open.keywords = openBefore;
      paint();
    },
  };
}

/** 'unsupported' do setTags: a pasta não guarda estas palavras — o botão desliga e o menu fecha (como na 1.6.0). */
function tagsRefused(err, folder, add, open) {
  if (!err || err.code !== 'unsupported') return;
  if (folder === openPath()) {
    state.list.canTag = false;
    state.list.tagKeywords = (state.list.tagKeywords || []).filter((k) => !add.includes(k));
  }
  if (open) {
    open.canTag = false;
    open.tagKeywords = (open.tagKeywords || []).filter((k) => !add.includes(k));
  }
  refreshReaderActions();
  if (selecting()) refreshSelectionPanel();
  closeMenu({ restore: false });
}

/**
 * Põe (add) e tira (remove) etiquetas, otimista: volta atrás se o servidor recusar ('unsupported' = a pasta não guarda),
 * em pedaços de 200 (só os que não foram).
 */
async function setTags(uids, add, remove, { folder = openPath() } = {}) {
  const list = uidList(uids);
  if (!list.length || !folder || (!add.length && !remove.length)) return;
  const edit = editTags(list, add, remove, folder);
  try {
    await sendChunks('setTags', list, (part) => ({ folder, uids: part, add, remove }));
  } catch (err) {
    edit.revert(err.done);
    tagsRefused(err, folder, add, edit.open);
    toastError('Não foi possível mudar a etiqueta', err);
  }
}

/** Etiquetas da mensagem aberta (embaixo do assunto) e o botão do leitor, sem refazer o corpo. */
function refreshReaderTags() {
  const box = $('#reader-tags');
  if (!box || !state.message) return;
  // Na conversa: as etiquetas de qualquer mensagem dela nesta pasta (as que o botão Etiquetas muda)
  const keywords = convView()
    ? [...new Set(state.conv.members.flatMap((m) => (Array.isArray(m.keywords) ? m.keywords : [])))]
    : state.message.keywords;
  const tags = messageTags(keywords);
  box.replaceChildren(...tags.map(tagPill));
  box.hidden = !tags.length;
}

/** Etiqueta (L): a mensagem aberta, ou a escolhida na lista. */
function tagShown() {
  if (convView()) {
    runAction('tags');
    return;
  }
  const uid = state.openUid || state.selectedUid;
  if (!uid) return;
  const anchor = $('#reader-actions [data-action="tags"]') || rowOf(uid);
  if (anchor && anchor.matches && anchor.matches('[data-action="tags"]') && anchor.disabled) {
    toast(NO_TAGS_TITLE, { error: true });
    return;
  }
  // A aberta pode ser de outra pasta (bloco de Enviados que sobrou sozinho): a pasta dela
  openTagMenu(anchor, [uid], { folder: uid === state.openUid && state.openFolder ? state.openFolder : openPath() });
}

/**
 * Menu da linha (botão direito ou Shift+F10 na lista): lida, estrela, etiquetas, mover e apagar; por último (1.7),
 * "Selecionar". Com a seleção ligada, a linha marcada abre o menu das selecionadas; a de fora age só nela, sem levar o
 * cursor para lá (o contorno .menu-target mostra em qual linha o menu age, até ele fechar).
 */
function openRowMenu(row, at = null) {
  const uids = uidList(rowUids.get(row) || [Number(row.dataset.uid)]).filter((u) => findMessage(u));
  if (!uids.length) return;
  const inMode = selecting();
  if (inMode && isPicked(uids)) {
    openSelectionMenu(row, { at, row: uids });
    return;
  }
  const messages = uids.map(findMessage);
  const seen = messages.every((m) => m.seen);
  const flagged = messages.every((m) => m.flagged);
  const has = (k) => messages.every((m) => Array.isArray(m.keywords) && m.keywords.includes(k));
  const any = (k) => messages.some((m) => Array.isArray(m.keywords) && m.keywords.includes(k));
  const ability = tagAbility(null);
  // Linha de conversa: tudo pega a conversa inteira desta pasta (as que a lista não tem vêm do motor, uma vez por menu)
  const conv = uids.length > 1 && groupingHere();
  // A pasta da linha, presa agora: a conversa inteira vem do motor depois (prioridade baixa) e a pessoa pode ter aberto
  // outra pasta enquanto isso — as UIDs são desta
  const folder = openPath();
  let target = null;
  const all = () => (target ||= conv ? convTarget(uids).resolve() : Promise.resolve(uids));
  const items = [
    { label: seen ? 'Marcar como não lida' : 'Marcar como lida', run: async () => setFlags(await all(), '\\Seen', !seen, { folder }) },
    { label: flagged ? 'Tirar a estrela' : 'Marcar com estrela', run: async () => setFlags(await all(), '\\Flagged', !flagged, { folder }) },
  ];
  const tags = tagsList();
  if (tags.length) {
    items.push('-');
    for (const t of tags) {
      // Conversa com a etiqueta só em algumas (1.7): mista; escolher põe em todas
      const checked = has(t.keyword) ? true : any(t.keyword) ? 'mixed' : false;
      const off = checked !== true && !ability.add(t.keyword);
      items.push({ label: t.name, bdi: true, tone: t.tone, checked, keepOpen: true, disabled: off, title: off ? NO_TAGS_TITLE : null, run: async (on) => setTags(await all(), on ? [t.keyword] : [], on ? [] : [t.keyword], { folder }) });
    }
  }
  items.push('-', { label: tags.length ? 'Gerenciar etiquetas…' : 'Criar etiqueta…', run: () => tagsModal() }, '-', { label: 'Mover para…', run: () => (conv ? convMoveTo(convTarget(uids)) : moveTo(uids)) }, { label: special() === 'trash' ? 'Apagar de vez' : 'Apagar', danger: true, run: () => (conv ? convDelete(convTarget(uids)) : deleteMessages(uids)) });
  // Seleção (1.7): a entrada pelo menu (toque, Ctrl-clique do Mac); fora do modo entra com a escolhida antes do menu,
  // como o ⌘/Ctrl-clique; no modo, soma esta linha às marcadas
  const chosen = state.selectedUid;
  if (!inScheduled() && currentFolder()) items.push('-', { label: 'Selecionar', title: `${isMac() ? '⌘' : 'Ctrl'}+clique`, run: () => selectFromMenu(uids, inMode ? null : chosen) });
  const label = uids.length > 1 ? 'Ações da conversa' : 'Ações da mensagem';
  if (inMode) {
    // O contorno só com o menu aberto (popMenu pode recusar: o mesmo botão logo depois de fechar)
    if (popMenu(row, items, { label, at, onClose: () => row.classList.remove('menu-target') })) row.classList.add('menu-target');
    return;
  }
  state.selectedUid = uids[0];
  markSelection();
  popMenu(row, items, { label, at });
}

/** "Selecionar" do menu da linha: marca a linha (fora do modo, com a escolhida antes do menu, como o ⌘/Ctrl-clique). */
function selectFromMenu(uids, chosen = null) {
  const list = uidList(uids).filter((u) => findMessage(u));
  if (!list.length || !canSelect()) return;
  if (!selecting() && chosen != null && rowListOf(chosen)) state.selectedUid = chosen;
  toggleRow(list, { withChosen: true });
  focusList();
}

/**
 * Menu das selecionadas (1.7; botão direito ou Shift+F10 numa linha marcada): o mesmo que o painel — lidas, não lidas,
 * estrela, as etiquetas (marcada = todas as carregadas têm, mista = algumas; escolher a mista põe em todas, o menu
 * fica aberto e as conversas são resolvidas uma vez por menu), mover, Spam, apagar e Limpar seleção (aberto numa
 * linha, também "Tirar da seleção"). Lidas/não lidas e Arquivar desligam pelas regras do painel.
 */
function openSelectionMenu(anchor, { at = null, row = null, label = 'Ações das selecionadas' } = {}) {
  if (!selecting()) return null;
  const snap = selectionSnapshot();
  const st = selStats();
  const rs = selRowState();
  const sp = special();
  const archived = sp === 'archive' || sp === 'all';
  const byUid = messageMap();
  const loaded = snap.uids.map((u) => byUid.get(u)).filter(Boolean);
  const has = (k) => loaded.length > 0 && loaded.every((m) => Array.isArray(m.keywords) && m.keywords.includes(k));
  const any = (k) => loaded.some((m) => Array.isArray(m.keywords) && m.keywords.includes(k));
  const ability = tagAbility(null);
  // A ação da lista: o foco volta à lista (a linha onde o menu abriu pode ter saído)
  const act = (action) => () => {
    const job = runSelAction(action);
    if (document.activeElement === document.body || !anchor.isConnected) focusList();
    return job;
  };
  const items = [
    { label: 'Marcar como lidas', disabled: st.unseen === 0 && st.multi === 0, run: act('sel-read') },
    { label: 'Marcar como não lidas', disabled: st.unseen === st.messages && st.multi === 0, run: act('sel-unread') },
    { label: rs.allStarred ? 'Tirar a estrela' : 'Marcar com estrela', run: act('sel-flag') },
  ];
  const tags = tagsList();
  if (tags.length) {
    items.push('-');
    for (const t of tags) {
      const checked = has(t.keyword) ? true : any(t.keyword) ? 'mixed' : false;
      const off = checked !== true && !ability.add(t.keyword);
      items.push({ label: t.name, bdi: true, tone: t.tone, checked, keepOpen: true, disabled: off, title: off ? NO_TAGS_TITLE : null, run: (on) => batch('tags', on ? { add: [t.keyword] } : { remove: [t.keyword] }, snap) });
    }
  }
  items.push(
    '-',
    { label: tags.length ? 'Gerenciar etiquetas…' : 'Criar etiqueta…', run: () => tagsModal() },
    '-',
    { label: 'Arquivar', disabled: archived, title: archived ? 'Já está no arquivo' : null, run: act('sel-archive') },
    { label: 'Mover para…', run: act('sel-move') },
    { label: sp === 'junk' ? 'Não é spam' : 'Spam', run: act('sel-junk') },
    { label: sp === 'trash' ? 'Apagar de vez' : 'Apagar', danger: true, run: act('sel-delete') },
    '-',
  );
  if (row && st.rows > 1) items.push({ label: 'Tirar da seleção', run: () => (isPicked(row) ? toggleRow(row, { checked: true }) : undefined) });
  items.push({ label: 'Limpar seleção', run: act('sel-clear') });
  return popMenu(anchor, items, { label, at });
}

/** Salva a lista de etiquetas no main → as etiquetas novas (com a palavra-chave que o main deu) ou lança o erro. */
async function saveTags(list) {
  let result = null;
  try {
    result = await api.updateTags(list.map((t) => ({ ...(t.id ? { id: t.id } : {}), name: t.name, tone: t.tone })));
  } catch {
    result = null;
  }
  if (!result || !result.ok) {
    const err = new Error((result && result.error && result.error.message) || 'Não foi possível salvar as etiquetas.');
    err.code = (result && result.error && result.error.code) || 'unknown';
    throw err;
  }
  onTagsChanged(cleanTags(result.tags));
  return tagsList();
}

/** Etiquetas mudaram (aqui ou pelo evento 'account'): linhas, leitor, barra, painel; filtro de etiqueta apagada sai. */
function onTagsChanged(tags) {
  if (!state.info) return;
  state.info.tags = tags;
  const f = currentFilters();
  if (f.tag && !tagByKeyword(f.tag)) setFilters({ tag: null }); // recarrega a lista e refaz barra e painel
  else {
    renderFilterBar();
    renderFolders();
  }
  renderList();
  refreshReaderTags();
  refreshReaderActions();
  if (state.modal && state.modal.kind === 'tags' && state.modal.refresh) state.modal.refresh();
}

/**
 * "Gerenciar etiquetas": uma linha por etiqueta (8 cores, nome até 32, Apagar com confirmação na própria linha) e
 * "Nova etiqueta". Cada mudança vale na hora (o main grava e devolve a lista). Até 12 por conta.
 */
function tagsModal() {
  if (!state.info) return;
  const rowsBox = el('div', { class: 'tags-rows', role: 'list', 'aria-label': 'Etiquetas' });
  const error = el('p', { class: 'modal-error', role: 'alert', hidden: true });
  const limit = el('p', { class: 'modal-hint', text: 'Até 12 etiquetas por conta. As mensagens ficam com a marca no servidor; apagar a etiqueta só tira a marca da tela.' });
  // Gmail: as etiquetas do Palette são palavras-chave do IMAP, que o site e o app do Gmail não mostram; os marcadores
  // do Gmail (o que lá se chama etiqueta) são as pastas
  const gmailNote = isGmailAccount() ? el('p', { id: 'tags-gmail-note', class: 'modal-hint', text: 'As etiquetas do Palette não aparecem no site nem no app do Gmail. Os marcadores do Gmail estão em Pastas.' }) : null;
  const newName = el('input', { id: 'tag-new-name', class: 'input', type: 'text', maxlength: String(TAG_NAME_MAX), placeholder: 'Nome da nova etiqueta', 'aria-label': 'Nome da nova etiqueta', autocomplete: 'off', spellcheck: 'false' });
  const create = el('button', { id: 'tag-create', class: 'btn ghost', type: 'button' }, [icon('plus'), el('span', { text: 'Nova etiqueta' })]);
  const nodes = new Map(); // id → linha
  let busy = false;
  const showError = (text) => {
    error.textContent = text || '';
    error.hidden = !text;
  };
  const tagName = (value) => String(value || '').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '').replace(/\s+/g, ' ').trim();
  const nameProblem = (name, self = null) => {
    if (!name) return 'Dê um nome à etiqueta.';
    if ([...name].length > TAG_NAME_MAX) return 'Use até 32 caracteres no nome.';
    const key = name.toLocaleLowerCase('pt-BR');
    if (tagsList().some((t) => t.id !== self && t.name.toLocaleLowerCase('pt-BR') === key)) return 'Já existe uma etiqueta com esse nome.';
    return null;
  };
  // Gravado na hora (cor, nome, apagar, nova): o modal só fica "mexido" com um nome digitado que ainda não foi gravado
  const settleDirty = () => {
    if (!state.modal || state.modal.kind !== 'tags' || !card.isConnected) return;
    const typed = !!tagName(newName.value);
    const renaming = [...nodes].some(([id, row]) => {
      const t = tagsList().find((x) => x.id === id);
      return !!t && tagName($('.tag-name', row).value) !== t.name;
    });
    state.modal.dirty = typed || renaming;
  };
  const save = async (list, okText = '') => {
    if (busy) return false;
    busy = true;
    showError('');
    let ok = false;
    try {
      await saveTags(list);
      if (okText) toast(okText);
      ok = true;
      return true;
    } catch (err) {
      showError(err.message);
      return false;
    } finally {
      busy = false;
      refresh();
      if (ok) settleDirty();
    }
  };
  const swatches = (tag) => {
    const group = el('div', { class: 'tag-swatches', role: 'radiogroup', 'aria-label': `Cor da etiqueta ${tag.name}` });
    for (let tone = 1; tone <= TAG_TONES; tone++) {
      const b = el('button', { class: 'swatch', type: 'button', role: 'radio', 'aria-label': `Cor ${tone}`, 'aria-checked': tone === tag.tone ? 'true' : 'false', tabindex: tone === tag.tone ? '0' : '-1', 'data-tone': String(tone) });
      b.style.setProperty('--c', toneVar(tone));
      b.addEventListener('click', () => {
        if (tone === tag.tone) return;
        save(tagsList().map((t) => (t.id === tag.id ? { ...t, tone } : t)));
      });
      group.append(b);
    }
    group.addEventListener('keydown', (event) => {
      if (!['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp'].includes(event.key)) return;
      event.preventDefault();
      const all = Array.from(group.children);
      const i = all.indexOf(document.activeElement);
      const n = (i + (event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length;
      all[n].focus();
      all[n].click();
    });
    return group;
  };
  const rowOfTag = (tag) => {
    let row = nodes.get(tag.id);
    if (!row) {
      const name = el('input', { class: 'input tag-name', type: 'text', maxlength: String(TAG_NAME_MAX), autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Nome da etiqueta' });
      name.value = tag.name;
      const commit = () => {
        const current = tagsList().find((t) => t.id === tag.id);
        if (!current) return;
        const value = tagName(name.value);
        if (value === current.name) return;
        const problem = nameProblem(value, tag.id);
        if (problem) {
          showError(problem);
          name.value = current.name;
          return;
        }
        save(tagsList().map((t) => (t.id === tag.id ? { ...t, name: value } : t)));
      };
      name.addEventListener('change', commit);
      name.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          commit();
        }
      });
      const remove = el('button', { class: 'btn ghost small tag-delete', type: 'button', text: 'Apagar' });
      const confirmBox = el('div', { class: 'tag-confirm', hidden: true });
      remove.addEventListener('click', () => {
        const current = tagsList().find((t) => t.id === tag.id) || tag;
        confirmBox.replaceChildren(
          el('p', { class: 'modal-text' }, ['Apagar a etiqueta “', el('bdi', { text: current.name }), '”? As mensagens não mudam; o Palette só deixa de mostrar a marca.']),
          el('div', { class: 'modal-actions' }, [
            el('button', { class: 'btn ghost small tag-confirm-cancel', type: 'button', text: 'Cancelar', onclick: () => {
              confirmBox.hidden = true;
              remove.focus();
            } }),
            el('button', { class: 'btn danger small tag-confirm-ok', type: 'button', text: 'Apagar', onclick: async () => {
              if (await save(tagsList().filter((t) => t.id !== tag.id), 'Etiqueta apagada')) newName.focus();
            } }),
          ]),
        );
        confirmBox.hidden = false;
        $('.tag-confirm-cancel', confirmBox).focus();
      });
      row = el('div', { class: 'tag-row', role: 'listitem', 'data-id': tag.id }, [el('div', { class: 'tag-line' }, [el('span', { class: 'tag-swatch-slot' }), name, remove]), confirmBox]);
      nodes.set(tag.id, row);
    }
    const name = $('.tag-name', row);
    if (document.activeElement !== name && name.value !== tag.name) name.value = tag.name;
    name.setAttribute('aria-label', `Nome da etiqueta ${tag.name}`);
    $('.tag-delete', row).setAttribute('aria-label', `Apagar a etiqueta ${tag.name}`);
    const slot = $('.tag-swatch-slot', row);
    const had = slot.firstChild;
    const focused = had && had.contains(document.activeElement) ? Number(document.activeElement.dataset.tone) : null;
    slot.replaceChildren(swatches(tag));
    if (focused) $(`[data-tone="${focused}"]`, slot)?.focus();
    return row;
  };
  function refresh() {
    const tags = tagsList();
    for (const id of nodes.keys()) if (!tags.some((t) => t.id === id)) nodes.delete(id);
    const list = tags.map(rowOfTag);
    reconcile(rowsBox, list.length ? list : [el('p', { class: 'tags-empty', text: 'Nenhuma etiqueta ainda. Crie a primeira abaixo.' })]);
    const full = tags.length >= TAGS_MAX;
    create.disabled = full || busy;
    newName.disabled = full;
    newName.placeholder = full ? 'Até 12 etiquetas por conta.' : 'Nome da nova etiqueta';
  }
  const add = async () => {
    const name = tagName(newName.value);
    const problem = tagsList().length >= TAGS_MAX ? 'Até 12 etiquetas por conta.' : nameProblem(name);
    if (problem) {
      showError(problem);
      newName.focus();
      return;
    }
    const used = new Set(tagsList().map((t) => t.tone));
    let tone = 1;
    while (tone < TAG_TONES && used.has(tone)) tone++;
    if (await save([...tagsList(), { name, tone }], 'Etiqueta criada')) {
      newName.value = '';
      newName.focus();
      settleDirty();
    }
  };
  create.addEventListener('click', add);
  newName.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      add();
    }
  });
  const card = el('div', { class: 'modal wide tags-modal', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'modal-title' }, [
    el('h2', { id: 'modal-title', text: 'Etiquetas' }),
    el('p', { class: 'modal-text', text: `Marque mensagens de ${state.info.email || 'esta conta'} e filtre por elas em qualquer pasta.` }),
    rowsBox,
    el('div', { class: 'tag-new' }, [newName, create]),
    limit,
    gmailNote,
    error,
    el('div', { class: 'modal-actions' }, [el('button', { id: 'tags-close', class: 'btn primary', type: 'button', text: 'Pronto', onclick: () => closeModal(true) })]),
  ]);
  refresh();
  showModal('tags', card, { initialFocus: tagsList().length ? '.tag-name' : '#tag-new-name' });
  if (state.modal) state.modal.refresh = refresh;
}

// ---------- etiquetas no painel de pastas ----------

let tagsSection = null;
/** "Etiquetas" embaixo das pastas: clicar filtra a pasta aberta (e fecha a gaveta); o + abre "Gerenciar etiquetas". */
function tagsSectionNode() {
  if (!tagsSection) {
    const list = el('div', { class: 'tags-links' });
    const node = el('div', { id: 'tags-section', class: 'tags-section' }, [
      el('div', { class: 'folders-label' }, [
        el('span', { text: 'Etiquetas' }),
        el('button', { class: 'tags-manage', type: 'button', title: 'Gerenciar etiquetas', 'aria-label': 'Gerenciar etiquetas', onclick: () => tagsModal() }, [icon('plus')]),
      ]),
      list,
    ]);
    tagsSection = { node, list, links: new Map() };
  }
  const f = currentFilters();
  const tags = tagsList();
  const nodes = tags.map((t) => {
    let b = tagsSection.links.get(t.id);
    if (!b) {
      b = el('button', { class: 'tag-link', type: 'button', 'aria-pressed': 'false' }, [el('span', { class: 'chip-dot', 'aria-hidden': 'true' }), el('span', { class: 'name' })]);
      b.addEventListener('click', () => {
        const keyword = b.dataset.keyword;
        const fromDrawer = closeDrawer({ focus: 'none' });
        setFilters({ tag: currentFilters().tag === keyword ? null : keyword });
        if (fromDrawer) focusList();
      });
      tagsSection.links.set(t.id, b);
    }
    b.dataset.keyword = t.keyword;
    $('.chip-dot', b).style.setProperty('--c', toneVar(t.tone));
    if ($('.name', b).textContent !== t.name) $('.name', b).textContent = t.name;
    const on = f.tag === t.keyword;
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
    b.title = on ? `Tirar o filtro “${t.name}”` : `Mensagens com a etiqueta “${t.name}” em ${openName() || 'esta pasta'}`;
    return b;
  });
  for (const id of tagsSection.links.keys()) if (!tags.some((t) => t.id === id)) tagsSection.links.delete(id);
  reconcile(tagsSection.list, nodes.length ? nodes : [el('p', { class: 'tags-none', text: 'Nenhuma etiqueta.' })]);
  return tagsSection.node;
}

// ---------- leitor ----------

function closeReader({ keepSelection = false } = {}) {
  openToken++;
  scheduleOpen.cancel();
  scheduleConvRefresh.cancel();
  // A marca fica (1.7.1): a ação que já levava esta conversa (arquivar a última linha logo depois de abrir) ainda pede
  // as outras mensagens dela ao motor (ensureThread)
  if (state.conv && state.conv.pending) clearTimeout(state.conv.pending);
  revokeImages();
  state.openUid = null;
  state.openFolder = null;
  state.conv = null;
  if (!keepSelection) state.selectedUid = null;
  state.message = null;
  state.openGuard = {};
  state.content = null;
  state.messageError = null;
  state.messageLoading = false;
  document.body.classList.remove('reading');
  setReaderWide(false, { render: false }); // sem nada aberto, a lista volta (1.8)
  markSelection();
  renderReader();
  dropBodyKeeper(); // sem mensagem aberta, o processo do corpo pode morrer
}

function revokeImages() {
  if (!state.remoteImages) return;
  state.remoteImages = false;
  api.setRemoteImages(false);
}

// ---------- conversa no leitor (1.6.0) ----------
// Sanfona com um iframe só: a mensagem aberta (expandida) tem o corpo no iframe de sempre; as outras da conversa são
// blocos de uma linha (quem, trecho, data) na tela, por textContent. state.conv = { folder, members (resumos desta
// pasta), folderUids, related (resumos da pasta par: Enviados, ou a Entrada vista de Enviados), relatedFolder,
// openKey, loading, error, relatedLoading, relatedError, capped, total, fresh (chegaram depois: "Nova"), expandAll,
// loaded (a 1ª resposta de cada escopo já veio) }. As ações da conversa pegam folderUids (todas desta pasta).

const blockKey = (folder, uid) => `${folder}\n${uid}`;
// Corpos preparados das últimas mensagens abertas (folder\nuid → { message, content }): reabrir um bloco é imediato e o
// clique num link confere o aviso de link enganoso em todos eles (o clique pode vir do iframe que acabou de ser trocado)
const BODY_CACHE_MAX = 5;
const bodyCache = new Map();
function cacheBody(folder, uid, entry) {
  const key = blockKey(folder, uid);
  bodyCache.delete(key);
  bodyCache.set(key, entry);
  while (bodyCache.size > BODY_CACHE_MAX) bodyCache.delete(bodyCache.keys().next().value);
}

function newConversation(folder, uid) {
  const conv = listConversations().find((c) => c.members.some((m) => m.uid === uid));
  const members = (conv ? conv.members : [findMessage(uid) || { uid }]).map((m) => ({ ...m, folder }));
  return {
    folder,
    members,
    folderUids: members.map((m) => m.uid),
    related: [],
    relatedFolder: null,
    openKey: blockKey(folder, uid),
    loading: false,
    error: null,
    relatedLoading: false,
    relatedError: null,
    capped: false,
    total: members.length,
    fresh: new Set(),
    expandAll: false,
    loaded: { folder: false, related: false },
    token: 0,
    folderPromise: null,
    pending: null,
  };
}

/** Blocos da conversa na ordem do tempo: os desta pasta e os da pasta par (sem a cópia do que já está aqui). */
function convBlocks(c) {
  if (!c) return [];
  const ids = new Set(c.members.map((m) => m.messageId).filter(Boolean));
  const all = c.members.map((m) => ({ m, folder: c.folder, related: false }))
    .concat(c.related.filter((m) => !m.messageId || !ids.has(m.messageId)).map((m) => ({ m, folder: c.relatedFolder, related: true })));
  const time = (b) => {
    const t = Date.parse(b.m.date);
    return Number.isFinite(t) ? t : 0;
  };
  all.sort((a, b) => time(a) - time(b) || (a.related === b.related ? a.m.uid - b.m.uid : a.related ? 1 : -1));
  return all.map((b) => ({ ...b, uid: b.m.uid, key: blockKey(b.folder, b.m.uid) }));
}
/** O leitor mostra a conversa (sanfona) quando ela tem 2 ou mais mensagens. */
const convView = (c = state.conv) => !!c && convBlocks(c).length > 1;
const convHas = (c, folder, uid) => !!c && convBlocks(c).some((b) => b.folder === folder && b.uid === uid);
const convMember = (folder, uid) => {
  const b = convBlocks(state.conv).find((x) => x.folder === folder && x.uid === uid);
  return b ? b.m : null;
};

/**
 * Abre a mensagem desta pasta. Com as conversas ligadas, abre a conversa dela com ela expandida (na conversa já aberta,
 * só expande o bloco). A conversa inteira vem do motor (thread) depois do corpo.
 */
async function openMessage(uid, { markSeen = true } = {}) {
  const folder = openPath();
  if (!Number.isInteger(uid) || uid <= 0 || !folder) return;
  // Abrir (clique simples, Enter, notificação) sai da seleção (1.7); o leitor é refeito pela abertura
  state.selEpoch++;
  if (state.list.sel.uids.size) clearSelection({ reader: false });
  const c = state.conv;
  if (groupingHere() && c && c.folder === folder && convHas(c, folder, uid) && !state.messageError) {
    expandBlock(folder, uid, { markSeen });
    return;
  }
  const old = state.conv;
  if (old && old.pending) clearTimeout(old.pending);
  state.conv = groupingHere() ? newConversation(folder, uid) : null;
  scheduleConvRefresh.cancel();
  const opened = loadBody(folder, uid, { markSeen, fresh: true });
  if (state.conv) scheduleThread(state.conv);
  await opened;
}

// A conversa vai ao motor só depois de um tempo na mensagem: andar com j/k não enfileira buscas de cabeçalho (pesadas
// sem índice) na frente da próxima abertura. Uma ação na conversa antes disso pede na hora (ensureThread).
const THREAD_DWELL = 300;
function scheduleThread(c) {
  if (c.pending) clearTimeout(c.pending);
  c.loading = true;
  c.error = null;
  c.pending = setTimeout(() => {
    c.pending = null;
    if (state.conv === c) loadThread(c);
  }, THREAD_DWELL);
}
function ensureThread(c) {
  if (!c || !c.pending) return;
  clearTimeout(c.pending);
  c.pending = null;
  loadThread(c);
}

/** Expande outro bloco da conversa aberta (o corpo dele vai para o iframe; os outros ficam recolhidos). */
function expandBlock(folder, uid, { markSeen = true } = {}) {
  const c = state.conv;
  if (!c || !convHas(c, folder, uid)) return;
  c.openKey = blockKey(folder, uid);
  c.fresh.delete(c.openKey);
  loadBody(folder, uid, { markSeen });
}

/** Mostra de novo a mensagem aberta (reconexão, "Tentar de novo"): na pasta da lista ou num bloco da pasta par. */
function reopenShown() {
  const uid = state.openUid;
  const folder = state.openFolder;
  if (!uid) return;
  if (state.conv && folder && folder !== openPath()) loadBody(folder, uid);
  else openMessage(uid);
}

/** Carrega o corpo de uma mensagem no leitor (open; ou do cache, dentro da conversa). */
async function loadBody(folder, uid, { markSeen = true, fresh = false } = {}) {
  const token = ++openToken;
  scheduleOpen.cancel();
  revokeImages();
  state.openUid = uid;
  state.openFolder = folder;
  if (folder === openPath() && (findMessage(uid) || !state.conv)) state.selectedUid = uid;
  state.message = null;
  // A caixa e a UIDVALIDITY de quando foi aberta (1.7), só das mensagens da pasta da lista (a conversa dela; um bloco da
  // pasta par não mexe): as que o motor mandou com ela; até chegarem (e sem elas), as da lista de agora
  const own = folder === openPath();
  const listed = own ? listGuard(state.list) : null;
  if (own) state.openGuard = listed;
  state.content = null;
  state.messageError = null;
  state.messageLoading = true;
  document.body.classList.add('reading');
  markSelection();
  const cached = !fresh && state.conv ? bodyCache.get(blockKey(folder, uid)) : null;
  if (cached && (cached.message.seen || !markSeen)) {
    state.message = cached.message;
    if (own) state.openGuard = openGuardOf(cached.message, listed);
    state.content = cached.content;
    state.messageLoading = false;
    renderReader();
    return;
  }
  renderReader();
  try {
    const message = await call('open', { folder, uid, markSeen });
    if (token !== openToken) return;
    state.message = message;
    if (own) state.openGuard = openGuardOf(message, listed);
    try {
      state.content = Safe.prepare(message);
    } catch {
      state.content = Safe.prepare({ html: null, text: message.text || '' });
    }
    cacheBody(folder, uid, { message, content: state.content });
    const row = folder === openPath() ? findMessage(uid) : null;
    if (row && !row.seen && message.seen) {
      row.seen = true;
      adjustUnseen(folder, -1);
    }
    const member = convMember(folder, uid);
    if (member) {
      member.seen = !!message.seen;
      member.flagged = !!message.flagged;
    }
  } catch (err) {
    if (token !== openToken) return;
    if (err.code === 'not-found' && state.conv && convView()) {
      // Um bloco que sumiu do servidor: sai da conversa e abre o vizinho
      blockGone(folder, uid);
      return;
    }
    state.messageError = err;
    if (err.code === 'not-found' && folder === openPath()) {
      // apagada em outro lugar: some da lista
      state.list.messages = state.list.messages.filter((m) => m.uid !== uid);
    }
  } finally {
    if (token === openToken) {
      state.messageLoading = false;
      renderReader();
      renderList();
    }
  }
}

/** O bloco aberto não existe mais: sai da conversa (e da lista), avisa e expande o vizinho. */
function blockGone(folder, uid) {
  const c = state.conv;
  const blocks = convBlocks(c);
  const at = blocks.findIndex((b) => b.folder === folder && b.uid === uid);
  if (folder === c.folder) {
    c.members = c.members.filter((m) => m.uid !== uid);
    c.folderUids = c.folderUids.filter((u) => u !== uid);
    state.list.messages = state.list.messages.filter((m) => m.uid !== uid);
    scheduleListRefresh();
  } else c.related = c.related.filter((m) => m.uid !== uid);
  toast('Esta mensagem não existe mais.', { error: true });
  const rest = convBlocks(c);
  const next = rest[Math.min(Math.max(0, at), rest.length - 1)];
  state.messageLoading = false;
  if (next) {
    c.openKey = next.key;
    loadBody(next.folder, next.uid);
  } else closeReader({ keepSelection: true });
}

/** Pasta par onde ficam as respostas desta pasta: Enviados (a Entrada, vista de Enviados); nenhuma em Lixeira e Todas. */
function relatedPath(folder) {
  const f = folderByPath(folder) || (folder === 'INBOX' ? { special: 'inbox' } : null);
  const sp = f ? f.special : null;
  if (['trash', 'all', 'junk', 'drafts'].includes(sp)) return null;
  if (sp === 'sent') return inboxPath();
  const sent = state.folders.find((x) => x.special === 'sent' && !x.unreachable);
  return sent && sent.path !== folder ? sent.path : null;
}

/**
 * Pede ao motor a conversa inteira: as desta pasta (thread 'folder') e depois as da pasta par ('related'). quiet = a
 * recarga depois de um 'changed' (sem esqueleto nem erro novo; o que chegar fica marcado "Nova").
 */
function loadThread(c, { quiet = false } = {}) {
  const token = ++c.token;
  const live = () => state.conv === c && c.token === token;
  if (c.pending) {
    clearTimeout(c.pending);
    c.pending = null;
  }
  if (!quiet) {
    c.loading = true;
    c.error = null;
  }
  const seeds = uidList([...c.folderUids, ...c.members.map((m) => m.uid)]).sort((a, b) => b - a).slice(0, 100);
  // Mensagem sozinha que não responde a nada, conhecida da lista inteira (sem busca nem filtro): as respostas a ela
  // nesta pasta são mais novas e a lista já as juntaria — a busca na pasta não traria nada (só a pasta par)
  const only = seeds.length === 1 ? findMessage(seeds[0]) : null;
  const lone = !!only && !state.list.search && !only.inReplyTo && !(Array.isArray(only.references) && only.references.length);
  // folderPromise → { ok, uids }: as UIDs que o motor devolveu, também quando a tela já mudou de conversa (a ação que
  // esperava por ela — arquivar logo depois de abrir — leva a conversa inteira)
  c.folderPromise = lone
    ? Promise.resolve({ ok: true, uids: seeds }).finally(() => {
      if (!live()) return;
      c.loading = false;
      c.loaded.folder = true;
      refreshConversation();
    })
    : (async () => {
      try {
        const r = (await call('thread', { folder: c.folder, uids: seeds, scope: 'folder' })) || {};
        const messages = (Array.isArray(r.messages) ? r.messages : []).filter((m) => m && Number.isInteger(m.uid) && m.folder === c.folder);
        const uids = messages.map((m) => m.uid);
        if (!live()) return { ok: true, uids };
        mergeMembers(c, messages, 'folder');
        c.capped = !!r.capped;
        c.total = Number.isInteger(r.total) ? r.total : c.members.length;
        c.error = null;
        return { ok: true, uids };
      } catch (err) {
        if (live() && !quiet) c.error = err;
        return { ok: false, uids: [] };
      } finally {
        if (live()) {
          c.loading = false;
          refreshConversation();
        }
      }
    })();
  c.folderPromise.then(() => {
    if (!live()) return;
    const related = relatedPath(c.folder);
    if (!related) return;
    loadRelated(c, { quiet, token });
  });
  return c.folderPromise;
}

async function loadRelated(c, { quiet = false, token = c.token } = {}) {
  const live = () => state.conv === c && c.token === token;
  const uids = uidList(c.folderUids).sort((a, b) => b - a).slice(0, 100);
  if (!uids.length) return;
  c.relatedLoading = true;
  if (!quiet) c.relatedError = null;
  try {
    const r = await call('thread', { folder: c.folder, uids, scope: 'related' });
    if (!live()) return;
    if (r && typeof r.folder === 'string' && r.folder) {
      c.relatedFolder = r.folder;
      mergeMembers(c, (Array.isArray(r.messages) ? r.messages : []).filter((m) => m && Number.isInteger(m.uid) && m.folder === r.folder), 'related');
    }
    c.relatedError = null;
  } catch (err) {
    if (!live()) return;
    if (!quiet) c.relatedError = err;
  } finally {
    if (live()) {
      c.relatedLoading = false;
      refreshConversation();
    }
  }
}

/** Junta o que o motor devolveu: o que já estava ganha os campos novos (trecho); o que chegou depois da 1ª carga é "Nova". */
function mergeMembers(c, messages, scope) {
  const target = scope === 'folder' ? c.members : c.related;
  const folder = scope === 'folder' ? c.folder : c.relatedFolder;
  const byUid = new Map(target.map((m) => [m.uid, m]));
  const next = [];
  for (const m of messages) {
    const old = byUid.get(m.uid);
    const merged = old ? { ...old, ...m, snippet: m.snippet || old.snippet || '' } : { ...m };
    if (!old && c.loaded[scope]) c.fresh.add(blockKey(folder, m.uid));
    next.push(merged);
  }
  // Desta pasta, as que a lista conhece continuam mesmo se a busca do motor não as trouxe (servidor recusou a busca)
  if (scope === 'folder') for (const m of target) if (!next.some((x) => x.uid === m.uid) && findMessage(m.uid)) next.push(m);
  if (scope === 'folder') {
    c.members = next;
    c.folderUids = next.map((m) => m.uid);
  } else c.related = next;
  c.loaded[scope] = true;
}

/**
 * As desta pasta que as ações da conversa pegam: as da resposta do motor (pedindo já, se ainda esperava o tempo na
 * mensagem, e esperando por ela, se ainda não veio — mesmo que a tela já tenha aberto a próxima).
 */
async function convUids(c) {
  const epoch = state.boxEpoch;
  ensureThread(c);
  const got = c.loading && c.folderPromise ? await c.folderPromise : null;
  if (state.boxEpoch === epoch && (got ? !got.ok : c.error)) toast('Não foi possível carregar a conversa inteira: a ação vale para as mensagens que aparecem.', { error: true });
  return uidList([...c.folderUids, ...(got ? got.uids : [])]);
}

/** Linha de várias mensagens sem a conversa aberta: pede ao motor as da conversa nesta pasta (falhou = as da lista). */
async function threadUids(folder, uids) {
  const epoch = state.boxEpoch;
  try {
    const r = await call('thread', { folder, uids: uidList(uids).slice(0, 100), scope: 'folder' });
    const got = (Array.isArray(r && r.messages) ? r.messages : []).filter((m) => m && m.folder === folder).map((m) => m.uid);
    return uidList([...uids, ...got]);
  } catch {
    if (state.boxEpoch === epoch) toast('Não foi possível carregar a conversa inteira: a ação vale para as mensagens que aparecem.', { error: true });
    return uidList(uids);
  }
}

const CONV_BOX_GONE = 'A conta mudou de servidor ou de usuário. Nada foi feito na conversa.';
/**
 * O resolve() de uma conversa preso à caixa do gesto (1.7.1): a conta que mudou de servidor ou de usuário enquanto o
 * motor procurava a conversa deixou estas UIDs na caixa de antes — na nova são outras mensagens, e o motor pode até ter
 * refeito a busca nela. → as UIDs, ou [] com o aviso (nenhuma ação sai com a lista vazia).
 */
function inSameBox(find) {
  const epoch = state.boxEpoch;
  return async () => {
    const uids = state.boxEpoch === epoch ? await find() : [];
    if (state.boxEpoch === epoch) return uids;
    toast(CONV_BOX_GONE, { error: true });
    return [];
  };
}

/**
 * Alvo de uma ação de conversa nesta pasta: a conversa aberta no leitor, ou a linha (uids = as da linha; sem elas, a
 * escolhida). → { folder, uids (as conhecidas já), conv, open, resolve() → todas desta pasta, ou [] se a conta mudou de
 * caixa desde o gesto }.
 */
function convTarget(hint = null) {
  const folder = openPath();
  const c = state.conv;
  const given = hint ? uidList(hint) : [];
  if (c && c.folder === folder && convView(c) && (!given.length || given.some((u) => c.folderUids.includes(u)))) {
    return { folder, uids: uidList(c.folderUids), conv: true, open: true, resolve: inSameBox(() => convUids(c)) };
  }
  let uids = given;
  if (!uids.length) {
    const uid = state.selectedUid || (state.openFolder === folder ? state.openUid : null);
    const row = uid ? rowOf(uid) : null;
    uids = row ? uidList(rowUids.get(row) || [uid]) : uid ? [uid] : [];
  }
  if (uids.length < 2 || !groupingHere()) return { folder, uids, conv: false, open: false, resolve: async () => uids };
  return { folder, uids, conv: true, open: false, resolve: inSameBox(() => threadUids(folder, uids)) };
}

/** Move a conversa (a linha sai na hora; as que a lista não tem vêm do motor antes do MOVE). */
async function convMove(to, t = convTarget()) {
  if (!t.uids.length) return;
  if (!t.conv) {
    moveMessages(t.uids, to);
    return;
  }
  const index = takeFromList(t.uids);
  if (t.open || showsAny(t.uids, t.folder)) selectAfterRemoval(Math.max(0, index));
  const uids = await t.resolve();
  moveMessages(uids, to, { folder: t.folder, conversation: true });
}

/** Apagar a conversa: fora da Lixeira, vai para ela; na Lixeira, pergunta com a contagem de todas desta pasta. */
async function convDelete(t = convTarget()) {
  if (!t.uids.length) return;
  if (!t.conv) {
    deleteMessages(t.uids);
    return;
  }
  if (special() !== 'trash') {
    convMove('trash', t);
    return;
  }
  const uids = await t.resolve();
  deleteMessages(uids, { folder: t.folder, conversation: true });
}

/** U na conversa: todas desta pasta como não lidas (já estavam todas: como lidas). */
async function convSeen(t = convTarget()) {
  if (!t.uids.length) return;
  const uids = t.conv ? await t.resolve() : t.uids;
  const known = uids.map((u) => findMessage(u) || convMember(t.folder, u)).filter(Boolean);
  const allUnread = known.length > 0 && known.every((m) => !m.seen);
  setFlags(uids, '\\Seen', allUnread, { folder: t.folder });
}

/** "Mover conversa para…" (V): o seletor de pasta e o mesmo mover. */
async function convMoveTo(t = convTarget()) {
  if (!t.conv) {
    moveTo(t.uids);
    return;
  }
  const from = t.folder;
  let dest = await pickFolder({ title: 'Mover conversa para…', exclude: [from], create: true });
  if (dest && typeof dest === 'object') dest = await folderModal({ mode: 'create', name: dest.name });
  if (typeof dest !== 'string' || !dest || dest === from || openPath() !== from) return;
  convMove({ folder: dest }, t);
}

/** [ e ]: o bloco anterior ou o seguinte da conversa aberta. */
function stepBlock(delta) {
  const c = state.conv;
  if (!convView(c)) return;
  const blocks = convBlocks(c);
  const at = blocks.findIndex((b) => b.key === c.openKey);
  const next = blocks[at + delta];
  if (next) expandBlock(next.folder, next.uid);
}

/** Clique (ou Enter) na conversa: expande o bloco, mostra os recolhidos ("Mais N mensagens") ou tenta de novo. */
function convClick(target) {
  const c = state.conv;
  if (!c || !target || !target.closest) return;
  const action = target.closest('[data-action^="conv-"]');
  if (action) {
    if (action.dataset.action === 'conv-more') {
      c.expandAll = true;
      refreshConversation();
      const first = $('#conv-before .conv-row');
      if (first) first.focus();
    } else if (action.dataset.action === 'conv-retry') {
      loadThread(c);
      refreshConversation();
    } else if (action.dataset.action === 'conv-related-retry') {
      c.relatedError = null;
      loadRelated(c);
      refreshConversation();
    }
    return;
  }
  const row = target.closest('.conv-row[data-uid]');
  if (!row) return;
  const uid = Number(row.dataset.uid);
  const folder = row.dataset.folder;
  if (Number.isInteger(uid) && convHas(c, folder, uid)) expandBlock(folder, uid);
}

/** Liga ou desliga "Agrupar conversas" (para o app inteiro: o main grava e avisa as outras telas). */
async function setConversations(on, { announce = false } = {}) {
  applyConversations(on);
  let saved = on;
  try {
    const result = await api.setConversations(on);
    if (typeof result === 'boolean') saved = result;
  } catch {
    saved = !on;
    toast('Não foi possível mudar o agrupamento.', { error: true });
  }
  if (saved !== on) applyConversations(saved);
  else if (announce) toast(saved ? 'Conversas agrupadas' : 'Mensagens separadas');
}

/** O agrupamento mudou (aqui, nas Configurações ou noutra tela): a lista reagrupa e o leitor ganha ou perde a conversa. */
function applyConversations(on) {
  if (!state.info) return;
  if (conversationsOn() !== on) {
    // As linhas mudam de forma (conversa ↔ mensagens): a seleção sai (1.7)
    clearSelection();
    state.info.conversations = on;
    renderList();
    const folder = state.openFolder;
    const uid = state.openUid;
    if (uid && !on) {
      state.conv = null;
      scheduleConvRefresh.cancel();
      if (folder !== openPath()) closeReader({ keepSelection: true });
      else renderReader();
    } else if (uid && on && groupingHere() && folder === openPath() && state.message) {
      state.conv = newConversation(folder, uid);
      loadThread(state.conv);
      renderReader();
    }
  }
  renderListHead();
}

/**
 * A lista mudou (recarga depois de 'changed', marcar, etiquetar): os blocos desta pasta acompanham lida, estrela e
 * etiquetas; e se a lista juntou à conversa uma mensagem que ela não tinha (resposta nova), a conversa é refeita.
 */
function syncConvWithList() {
  const c = state.conv;
  if (!c || c.folder !== openPath()) return;
  let touched = false;
  for (const m of c.members) {
    const row = findMessage(m.uid);
    if (!row) continue;
    for (const k of ['seen', 'flagged', 'answered']) {
      if (!!row[k] !== !!m[k]) {
        m[k] = !!row[k];
        touched = true;
      }
    }
    const kw = Array.isArray(row.keywords) ? row.keywords : [];
    if (kw.join(' ') !== (Array.isArray(m.keywords) ? m.keywords : []).join(' ')) {
      m.keywords = kw.slice();
      touched = true;
    }
  }
  // As novas entram já nas da conversa (vão como sementes ao motor, que sempre as devolve): sem isso, uma que só a lista
  // junta (regra do assunto) pediria a conversa de novo a cada recarga da lista
  const group = listConversations().find((g) => g.members.some((m) => c.folderUids.includes(m.uid)));
  const extra = group ? group.members.map((m) => m.uid).filter((u) => !c.folderUids.includes(u)) : [];
  if (extra.length && !c.loading) {
    c.folderUids = uidList([...c.folderUids, ...extra]);
    scheduleConvRefresh();
  }
  if (touched && convView(c) && !state.messageLoading) refreshConversation();
}

// 'changed' da pasta da conversa ou da pasta par: refaz a conversa sem esqueleto (o que chegar fica "Nova")
const scheduleConvRefresh = debounce(() => {
  if (state.conv && !state.conv.loading) loadThread(state.conv, { quiet: true });
}, 700);

const SAFE_OPEN = new Set(['pdf', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'heic', 'txt', 'csv', 'ics', 'vcf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'odt', 'ods', 'odp', 'rtf', 'mp3', 'm4a', 'wav', 'mp4', 'mov']);
const extensionOf = (name) => {
  const match = /\.([a-z0-9]{1,8})$/i.exec(String(name || '').trim());
  return match ? match[1].toLowerCase() : '';
};

/** Anexos para a lista do leitor: os inline de imagem já aparecem no corpo HTML. */
function visibleAttachments(message) {
  const all = Array.isArray(message.attachments) ? message.attachments.filter((a) => a && typeof a.id === 'string') : [];
  if (!message.html || message.truncated) return all;
  return all.filter((a) => !a.inline || !/^image\//i.test(a.contentType || ''));
}

function toolButton(action, iconName, label, { title = label, key = '', danger = false, on = false } = {}) {
  return el('button', {
    class: `tool${danger ? ' danger' : ''}${on ? ' on' : ''}`,
    type: 'button',
    'data-action': action,
    title: key ? `${title} (${key})` : title,
    'aria-label': title,
    'aria-pressed': action === 'flag' ? (on ? 'true' : 'false') : null,
  }, [icon(iconName), el('span', { class: 'lbl', text: label })]);
}

function readerActions(message) {
  const sp = special();
  const inTrash = sp === 'trash';
  const inJunk = sp === 'junk';
  const archived = sp === 'archive' || sp === 'all';
  const archive = toolButton('archive', 'archive', 'Arquivar', { key: 'E' });
  archive.disabled = archived;
  if (archived) archive.title = 'Já está no arquivo';
  return el('div', { id: 'reader-actions', class: 'toolbar', role: 'toolbar', 'aria-label': 'Ações da mensagem' }, [
    el('button', { class: 'tool back', type: 'button', 'data-action': 'back', title: 'Voltar à lista', 'aria-label': 'Voltar à lista' }, [icon('back')]),
    el('div', { class: 'tool-group' }, [
      toolButton('reply', 'reply', 'Responder', { key: 'R' }),
      toolButton('replyAll', 'replyAll', 'Responder a todos', { key: 'A' }),
      toolButton('forward', 'forward', 'Encaminhar', { key: 'F' }),
    ]),
    el('div', { class: 'tool-group' }, [
      archive,
      toolButton('moveTo', 'move', 'Mover', { title: 'Mover para outra pasta', key: 'V' }),
      toolButton('junk', inJunk ? 'inbox' : 'junk', inJunk ? 'Não é spam' : 'Spam', { title: inJunk ? 'Não é spam (mover para a Entrada)' : 'Mover para o Spam' }),
      inTrash
        ? toolButton('deleteForever', 'trash', 'Apagar de vez', { danger: true, key: isMac() ? '⌫' : 'Del' })
        : toolButton('delete', 'trash', 'Apagar', { title: 'Mover para a Lixeira', key: isMac() ? '⌫' : 'Del' }),
    ]),
    el('div', { class: 'tool-group' }, [
      toolButton('unread', message.seen ? 'mail' : 'mailOpen', message.seen ? 'Não lida' : 'Lida', { title: message.seen ? 'Marcar como não lida' : 'Marcar como lida', key: 'U' }),
      toolButton('flag', message.flagged ? 'starFill' : 'star', message.flagged ? 'Com estrela' : 'Estrela', { title: message.flagged ? 'Tirar a estrela' : 'Marcar com estrela', key: 'S', on: !!message.flagged }),
      tagsTool(message),
    ]),
    wideTool(),
  ]);
}

/** Barra do leitor numa conversa: a conversa inteira (desta pasta) e a mensagem expandida (responder, estrela). */
function convActions(message, c) {
  const sp = special();
  const inTrash = sp === 'trash';
  const archived = sp === 'archive' || sp === 'all';
  const archive = toolButton('archive', 'archive', 'Arquivar', { title: 'Arquivar conversa', key: 'E' });
  archive.disabled = archived;
  if (archived) archive.title = 'Já está no arquivo';
  const known = c.members.length ? c.members : [message];
  const allUnread = known.every((m) => !m.seen);
  const tags = toolButton('tags', 'tag', 'Etiquetas', { title: 'Etiquetas da conversa', key: 'L' });
  tags.setAttribute('aria-haspopup', 'menu');
  if (tagsBlocked(null, c.members.flatMap((m) => (Array.isArray(m.keywords) ? m.keywords : [])))) {
    tags.disabled = true;
    tags.title = NO_TAGS_TITLE;
  }
  return el('div', { id: 'reader-actions', class: 'toolbar', role: 'toolbar', 'aria-label': 'Ações da conversa' }, [
    el('button', { class: 'tool back', type: 'button', 'data-action': 'back', title: 'Voltar à lista', 'aria-label': 'Voltar à lista' }, [icon('back')]),
    el('div', { class: 'tool-group' }, [
      toolButton('reply', 'reply', 'Responder', { key: 'R' }),
      toolButton('replyAll', 'replyAll', 'Responder a todos', { key: 'A' }),
      toolButton('forward', 'forward', 'Encaminhar', { key: 'F' }),
      toolButton('flag', message.flagged ? 'starFill' : 'star', message.flagged ? 'Com estrela' : 'Estrela', { title: message.flagged ? 'Tirar a estrela desta mensagem' : 'Marcar esta mensagem com estrela', key: 'S', on: !!message.flagged }),
    ]),
    el('div', { class: 'tool-group' }, [
      archive,
      toolButton('moveTo', 'move', 'Mover', { title: 'Mover conversa para outra pasta', key: 'V' }),
      toolButton('junk', sp === 'junk' ? 'inbox' : 'junk', sp === 'junk' ? 'Não é spam' : 'Spam', { title: sp === 'junk' ? 'Não é spam (mover a conversa para a Entrada)' : 'Mover conversa para o Spam' }),
      inTrash
        ? toolButton('deleteForever', 'trash', 'Apagar de vez', { title: 'Apagar a conversa de vez', danger: true, key: isMac() ? '⌫' : 'Del' })
        : toolButton('delete', 'trash', 'Apagar', { title: 'Mover conversa para a Lixeira', key: isMac() ? '⌫' : 'Del' }),
    ]),
    el('div', { class: 'tool-group' }, [
      toolButton('unread', allUnread ? 'mailOpen' : 'mail', allUnread ? 'Lida' : 'Não lida', { title: allUnread ? 'Marcar conversa como lida' : 'Marcar conversa como não lida', key: 'U' }),
      tags,
    ]),
    wideTool(),
  ]);
}

const convName = (m, related) => {
  const me = ownAddress();
  const from = m && m.from;
  if (from && me && lower(from.address) === me) return 'Você';
  if (!from && related) return 'Você';
  return addrLabel(from) || 'Sem remetente';
};

/** Bloco recolhido de uma mensagem da conversa (tudo por textContent; nome e trecho isolados na direção). */
function convRow(b, c) {
  const m = b.m;
  const name = convName(m, b.related);
  const unread = !m.seen;
  const fresh = c.fresh.has(b.key);
  const snippet = typeof m.snippet === 'string' ? m.snippet : '';
  const loadingSnip = !snippet && (c.loading || c.relatedLoading) && !c.loaded[b.related ? 'related' : 'folder'];
  const row = el('div', {
    class: `conv-row${unread ? ' unread' : ''}`,
    role: 'button',
    tabindex: '0',
    'data-folder': b.folder,
    'data-uid': String(b.uid),
    'aria-label': `${unread ? 'Não lida. ' : ''}${name}${b.related ? ' (Enviados)' : ''}. ${snippet || ''} ${listDate(m.date)}`.trim(),
  }, [
    el('span', { class: 'conv-av', 'aria-hidden': 'true', text: initials(name === 'Você' ? addrLabel(m.from) || name : name) }),
    el('div', { class: 'conv-main' }, [
      el('div', { class: 'conv-top' }, [
        el('span', { class: 'conv-name', dir: 'auto', text: name, title: m.from && m.from.address ? m.from.address : null }),
        b.related ? el('span', { class: 'conv-tag', text: 'Enviados' }) : null,
        fresh ? el('span', { class: 'conv-tag new', text: 'Nova' }) : null,
        el('span', { class: 'conv-flags' }, [m.hasAttachments ? icon('clip', 'attach') : null, m.flagged ? icon('starFill', 'star') : null]),
        el('time', { class: 'conv-date', text: listDate(m.date), title: fullDate(m.date) }),
      ]),
      loadingSnip ? el('span', { class: 'sk sk-line w60 conv-sk' }) : el('div', { class: 'conv-snip', dir: 'auto', text: snippet }),
    ]),
  ]);
  $('.conv-av', row).style.setProperty('--c', colorVar(m.from ? m.from.address || m.from.name : ''));
  return row;
}

/** Os blocos antes e depois do aberto (com mais de 4 antes: o 1º, "Mais N mensagens" e os 2 últimos). */
function convSides(c) {
  const blocks = convBlocks(c);
  const found = blocks.findIndex((b) => b.key === c.openKey);
  // O aberto saiu da conversa (movido em outro aparelho): todos os outros ficam à vista, acima dele
  const at = found < 0 ? blocks.length : found;
  const before = blocks.slice(0, at);
  const after = found < 0 ? [] : blocks.slice(at + 1);
  let shownBefore = before.map((b) => convRow(b, c));
  if (before.length > 4 && !c.expandAll) {
    const hidden = before.length - 3;
    shownBefore = [convRow(before[0], c), el('button', { class: 'conv-more', type: 'button', 'data-action': 'conv-more', text: `Mais ${plural(hidden, 'mensagem', 'mensagens')}` }), ...before.slice(-2).map((b) => convRow(b, c))];
  }
  return { before: shownBefore, after: after.map((b) => convRow(b, c)), count: blocks.length };
}

/** Avisos da conversa: não veio inteira, as respostas de Enviados não vieram. */
function convNotes(c) {
  const notes = [];
  if (c.error) {
    notes.push(el('div', { class: 'notice conv-note' }, [icon('alert'), el('span', { text: 'Não foi possível carregar a conversa inteira.' }), el('button', { class: 'link-btn', type: 'button', 'data-action': 'conv-retry', text: 'Tentar de novo' })]));
  }
  if (c.relatedError) {
    notes.push(el('div', { class: 'notice conv-note' }, [icon('alert'), el('span', { text: 'Suas respostas em Enviados não apareceram.' }), el('button', { class: 'link-btn', type: 'button', 'data-action': 'conv-related-retry', text: 'Tentar de novo' })]));
  }
  return notes;
}

function convChip(c, count) {
  const text = plural(count, 'mensagem', 'mensagens');
  return el('div', { class: 'conv-head' }, [
    el('span', { class: 'conv-count', text }),
    c.capped ? el('span', { class: 'conv-capped', text: 'Mostrando as 100 mais recentes' }) : null,
    el('span', { class: 'conv-hint', text: '[ ] navegam na conversa' }),
  ]);
}

/** Atualiza os blocos, o contador e os avisos da conversa sem refazer o corpo (o iframe fica). */
function refreshConversation() {
  const c = state.conv;
  if (!c || !state.message || state.messageLoading) {
    if (c && !state.message && !state.messageLoading && !state.messageError) renderReader();
    return;
  }
  const before = $('#conv-before');
  // Passou a ser conversa (o motor trouxe as outras) ou deixou de ser: o leitor muda de forma
  if (!!before !== convView(c)) {
    renderReader();
    return;
  }
  if (!before) return;
  // Os blocos que chegam (o motor traz as outras ~300 ms depois) entram ACIMA da aberta: o cabeçalho dela (quem, data,
  // anexos) fica onde estava na tela, senão descia para fora da área e o corpo ficava logo abaixo do bloco de outra pessoa
  const scroll = before.closest('.reader-scroll');
  const opened = scroll && $('.conv-open', scroll);
  const anchor = opened ? opened.getBoundingClientRect().top : null;
  const sides = convSides(c);
  before.replaceChildren(...sides.before);
  $('#conv-after').replaceChildren(...sides.after);
  $('#conv-after').hidden = !sides.after.length;
  $('#conv-notes').replaceChildren(...convNotes(c));
  const head = $('.conv-head');
  if (head) head.replaceWith(convChip(c, sides.count));
  if (anchor !== null && opened.isConnected) {
    const delta = opened.getBoundingClientRect().top - anchor;
    if (delta) scroll.scrollTop += delta;
  }
  refreshReaderActions();
  refreshReaderTags();
}

/** Botão Etiquetas (L): abre a lista de marcar; desligado (com o motivo) quando a pasta não guarda etiquetas. */
function tagsTool(message) {
  const button = toolButton('tags', 'tag', 'Etiquetas', { title: 'Etiquetas da mensagem', key: 'L' });
  button.setAttribute('aria-haspopup', 'menu');
  if (tagsBlocked(message, message.keywords)) {
    button.disabled = true;
    button.title = NO_TAGS_TITLE;
  }
  return button;
}

function recipientsLine(label, list, cls) {
  const people = Array.isArray(list) ? list.filter((a) => a && (a.address || a.name)) : [];
  if (!people.length) return null;
  const line = el('div', { class: `meta-line ${cls}` }, [el('span', { class: 'meta-label', text: `${label}:` })]);
  const LIMIT = 4;
  const render = (all) => {
    line.replaceChildren(el('span', { class: 'meta-label', text: `${label}:` }));
    const shown = all ? people : people.slice(0, LIMIT);
    shown.forEach((a, i) => {
      // nome com vírgula ("Souza, Ana") vai entre aspas para não parecer duas pessoas
      const label = addrLabel(a);
      const text = label.includes(',') ? `“${label}”` : label;
      line.append(el('span', { class: 'person', title: a.address || '', text: `${text}${i < shown.length - 1 ? ',' : ''}` }));
    });
    if (!all && people.length > LIMIT) line.append(el('button', { class: 'link-btn', type: 'button', text: `e mais ${people.length - LIMIT}`, onclick: () => render(true) }));
  };
  render(false);
  return line;
}

function renderReader() {
  const box = $('#reader');
  if (inScheduled()) {
    renderScheduledReader(box);
    return;
  }
  // Seleção múltipla (1.7): o painel "N selecionadas" no lugar da mensagem
  if (selecting()) {
    renderSelectionReader(box);
    return;
  }
  if (!state.openUid) {
    box.replaceChildren(el('div', { class: 'reader-empty' }, [
      icon('mailOpen', 'state-ico'),
      el('b', { text: 'Nenhuma mensagem aberta' }),
      el('p', { text: 'Escolha uma mensagem na lista.' }),
      el('p', { class: 'keys', text: `↑ ↓ navegam · Enter abre · ${isMac() ? '⌫' : 'Del'} apaga · R responde · C escreve` }),
      el('p', { class: 'keys', text: `Shift ou ${isMac() ? '⌘' : 'Ctrl'}+clique selecionam várias` }),
    ]));
    return;
  }
  // Conversa de 2 ou mais: a sanfona (os blocos ficam na tela enquanto o corpo do expandido carrega)
  if (convView()) {
    renderConversation(box);
    return;
  }
  if (state.messageLoading || (!state.message && !state.messageError)) {
    box.replaceChildren(...wideBar(), el('div', { class: 'reader-loading' }, [
      el('span', { class: 'sk sk-line w70 tall' }),
      el('div', { class: 'sk-meta' }, [el('span', { class: 'sk sk-av big' }), el('div', {}, [el('span', { class: 'sk sk-line w40' }), el('span', { class: 'sk sk-line w60' })])]),
      el('span', { class: 'sk sk-block' }),
    ]));
    return;
  }
  if (state.messageError) {
    const err = state.messageError;
    box.replaceChildren(...wideBar(), el('div', { class: 'reader-empty' }, [
      icon('alert', 'state-ico'),
      el('b', { text: err.code === 'not-found' ? 'Esta mensagem não existe mais' : 'Não foi possível abrir a mensagem' }),
      el('p', { text: err.code === 'not-found' ? 'Ela foi movida ou apagada em outro aparelho.' : err.message }),
      err.code !== 'not-found' && el('button', { class: 'btn ghost small', type: 'button', text: 'Tentar de novo', onclick: () => reopenShown() }),
    ]));
    return;
  }
  const m = state.message;
  const content = state.content || (state.content = Safe.prepare({ html: null, text: m.text || '' }));
  const subject = m.subject && String(m.subject).trim() ? String(m.subject) : '(sem assunto)';
  const scroll = el('div', { class: 'reader-scroll' }, [
    el('div', { class: 'reader-head' }, [el('h1', { class: 'subject selectable', text: subject }), el('div', { id: 'reader-tags', class: 'reader-tags', 'aria-label': 'Etiquetas', hidden: true }), messageMeta(m)]),
    ...messageNotices(m, content),
  ]);
  const wrap = el('div', { id: 'body-wrap', class: `body-wrap ${content.kind}` });
  box.replaceChildren(readerActions(m), scroll, wrap);
  refreshReaderTags();
  mountBody();
}

/** Cabeçalho da mensagem aberta: remetente, destinatários, data (o mesmo na mensagem sozinha e na conversa). */
function messageMeta(m) {
  const from = m.from || null;
  const replyTo = Array.isArray(m.replyTo) ? m.replyTo.filter((a) => a && a.address) : [];
  const replyDiffers = replyTo.length > 0 && !(from && replyTo.length === 1 && lower(replyTo[0].address) === lower(from.address));
  const meta = el('div', { class: 'meta' }, [
    el('span', { class: 'meta-av', 'aria-hidden': 'true', text: initials(addrLabel(from)) }),
    el('div', { class: 'meta-lines' }, [
      el('div', { class: 'meta-from' }, [
        el('b', { class: 'selectable', text: from ? from.name || from.address : 'Sem remetente' }),
        from && from.name && from.address && el('span', { class: 'addr selectable', text: `<${from.address}>` }),
        from && from.address && validEmail(lower(from.address)) && el('button', {
          class: 'icon-btn small meta-filter',
          type: 'button',
          'data-action': 'contact',
          title: `Ver mensagens com ${from.name || from.address} (${from.address}) em ${openName() || 'esta pasta'}`,
          'aria-label': `Ver mensagens com ${from.name || from.address}`,
        }, [icon('user')]),
      ]),
      recipientsLine('Para', m.to, 'to'),
      recipientsLine('Cc', m.cc, 'cc'),
      recipientsLine('Cco', m.bcc, 'bcc'),
      replyDiffers && recipientsLine('Responder para', replyTo, 'reply-to'),
    ]),
    el('time', { class: 'meta-date', text: fullDate(m.date), datetime: toDate(m.date) ? toDate(m.date).toISOString() : null }),
  ]);
  $('.meta-av', meta).style.setProperty('--c', colorVar(from ? from.address || from.name : ''));
  return meta;
}

/** Avisos da mensagem aberta (grande, versão em texto, texto enorme, imagens bloqueadas) e os anexos. */
function messageNotices(m, content) {
  const attachments = visibleAttachments(m);
  return [
    m.truncated && el('div', { class: 'notice' }, [icon('alert'), el('span', { text: 'Mensagem muito grande: aparecem só o texto e a lista de anexos (que podem ser salvos).' })]),
    content.fallback && el('div', { class: 'notice' }, [icon('shield'), el('span', { text: 'O conteúdo formatado desta mensagem não pôde ser mostrado com segurança; abaixo, a versão em texto.' })]),
    // Texto enorme (acima de Safe.LARGE_TEXT): vai escapado, sem procurar links — procurar travaria a tela
    content.large && el('div', { id: 'large-note', class: 'notice' }, [icon('alert'), el('span', { text: 'Mensagem grande: links não destacados.' })]),
    el('div', { id: 'images-bar', class: 'images-bar', hidden: !(content.remote > 0 && !state.remoteImages) }, [
      icon('image'),
      el('span', { text: 'Imagens bloqueadas para proteger sua privacidade' }),
      el('span', { class: 'dot-sep', text: '·' }),
      el('button', { id: 'show-images', class: 'link-btn', type: 'button', text: 'Mostrar imagens', onclick: () => showImages() }),
    ]),
    attachments.length > 0 && el('div', { class: 'attachments' }, attachments.map(attachmentChip)),
  ].filter(Boolean);
}

/** Leitor da conversa: barra, assunto e contador, blocos antes, a mensagem expandida (corpo no iframe), blocos depois. */
function renderConversation(box) {
  const c = state.conv;
  const m = state.message;
  const sides = convSides(c);
  const blocks = convBlocks(c);
  const open = blocks.find((b) => b.key === c.openKey) || null;
  const head = el('div', { class: 'reader-head conv' }, [
    el('h1', { class: 'subject selectable', text: subjectText(blocks.length ? blocks[0].m.subject : m && m.subject) }),
    convChip(c, sides.count),
    el('div', { id: 'reader-tags', class: 'reader-tags', 'aria-label': 'Etiquetas', hidden: true }),
  ]);
  const parts = [head, el('div', { id: 'conv-notes' }, convNotes(c)), el('div', { id: 'conv-before', class: 'conv-list' }, sides.before)];
  const tag = open && open.related ? el('span', { class: 'conv-tag', text: 'Enviados' }) : null;
  let wrap;
  const ready = m && !state.messageLoading && !state.messageError;
  if (state.messageError) {
    const err = state.messageError;
    parts.push(el('div', { class: 'conv-open', tabindex: '-1' }, [el('div', { class: 'notice conv-note' }, [icon('alert'), el('span', { text: err.message }), el('button', { class: 'link-btn', type: 'button', text: 'Tentar de novo', onclick: () => reopenShown() })])]));
    wrap = el('div', { id: 'body-wrap', class: 'body-wrap text' });
  } else if (!ready) {
    parts.push(el('div', { class: 'conv-open loading', tabindex: '-1', 'aria-busy': 'true', 'aria-label': 'Abrindo a mensagem' }, [el('div', { class: 'sk-meta' }, [el('span', { class: 'sk sk-av big' }), el('div', {}, [el('span', { class: 'sk sk-line w40' }), el('span', { class: 'sk sk-line w60' })])])]));
    wrap = el('div', { id: 'body-wrap', class: 'body-wrap loading' }, [el('span', { class: 'sk sk-block' })]);
  } else {
    const content = state.content || (state.content = Safe.prepare({ html: null, text: m.text || '' }));
    parts.push(el('div', { class: 'conv-open', tabindex: '-1', role: 'group', 'aria-label': `Mensagem aberta: ${convName(m, open && open.related)}`, 'data-folder': state.openFolder || '', 'data-uid': String(state.openUid) }, [tag, messageMeta(m)]), ...messageNotices(m, content));
    wrap = el('div', { id: 'body-wrap', class: `body-wrap ${content.kind}` });
  }
  const scroll = el('div', { class: 'reader-scroll conv' }, parts);
  const after = el('div', { id: 'conv-after', class: 'conv-list after', hidden: !sides.after.length }, sides.after);
  // Foco no leitor (Enter num bloco, um botão da barra): volta ao mesmo botão ou ao bloco aberto, não ao começo da página
  const had = box.contains(document.activeElement) ? document.activeElement : null;
  const hadAction = had && had.dataset ? had.dataset.action : null;
  box.replaceChildren(convActions(ready ? m : (open && open.m) || m || {}, c), scroll, wrap, after);
  const opened = $('.conv-open', scroll);
  if (opened) scroll.scrollTop = Math.max(0, opened.offsetTop - 24 - (sides.before.length ? 8 : 0));
  if (had) {
    const again = (hadAction && box.querySelector(`#reader-actions [data-action="${hadAction}"]`)) || opened;
    if (again) again.focus({ preventScroll: true });
  }
  if (ready) {
    refreshReaderTags();
    mountBody();
  }
}

function attachmentChip(a) {
  const name = String(a.filename || '').trim() || 'anexo';
  const canOpen = SAFE_OPEN.has(extensionOf(name));
  return el('div', { class: 'attachment', 'data-id': a.id, title: `${name} · ${formatSize(a.size)}` }, [
    icon('file', 'att-ico'),
    el('div', { class: 'att-text' }, [el('span', { class: 'att-name', text: name }), el('span', { class: 'att-size', text: formatSize(a.size) })]),
    el('button', { class: 'att-btn', type: 'button', 'data-action': 'save', title: 'Salvar…', 'aria-label': `Salvar ${name}` }, [icon('download')]),
    canOpen && el('button', { class: 'att-btn', type: 'button', 'data-action': 'open', title: 'Abrir', 'aria-label': `Abrir ${name}` }, [icon('external')]),
  ]);
}

/** Cores do texto puro no iframe (das variáveis da tela; o HTML do e-mail fica no fundo branco dele). */
function frameTheme() {
  const css = getComputedStyle(document.documentElement);
  const value = (name, fallback) => {
    const v = css.getPropertyValue(name).trim();
    return /^#[0-9a-f]{3,8}$/i.test(v) ? v : fallback;
  };
  const light = matchMedia('(prefers-color-scheme: light)').matches;
  return {
    scheme: light ? 'light' : 'dark',
    bg: value('--reader-bg', light ? '#ffffff' : '#0a0a0a'),
    text: value('--text', light ? '#1e2326' : '#e0e0e0'),
    link: value('--link', light ? '#00796b' : '#00c9b1'),
    quote: value('--muted', light ? '#5e666d' : '#9c9c9c'),
  };
}

// Guardião do corpo (1.7): o iframe do corpo (sandbox) roda num processo à parte, e o leitor tira o iframe antigo
// (esqueleto de carregando) ~300 ms antes de o corpo novo chegar. Sem nenhum frame do grupo nesse meio-tempo, o Chromium
// criava um processo novo por mensagem (~20 MB cada) e o antigo levava ~10 s para morrer: até 19 processos lendo em
// sequência. Um iframe vazio e escondido, com o mesmo sandbox e fora do #reader, segura o processo enquanto há
// mensagem aberta; sai no closeReader. Nunca tem conteúdo e o sandbox continua sem allow-scripts.
function ensureBodyKeeper() {
  if (document.querySelector('iframe.body-keeper')) return;
  const keeper = document.createElement('iframe');
  keeper.className = 'body-keeper';
  // os atributos antes da inserção, como no #body-frame: a primeira navegação já nasce presa
  keeper.hidden = true;
  keeper.setAttribute('aria-hidden', 'true');
  keeper.setAttribute('tabindex', '-1');
  keeper.setAttribute('sandbox', Safe.SANDBOX);
  keeper.setAttribute('csp', "default-src 'none'");
  keeper.setAttribute('referrerpolicy', 'no-referrer');
  keeper.srcdoc = '';
  document.body.appendChild(keeper);
}

function dropBodyKeeper() {
  for (const keeper of document.querySelectorAll('iframe.body-keeper')) keeper.remove();
}

function mountBody() {
  const wrap = $('#body-wrap');
  if (!wrap || !state.content) return;
  ensureBodyKeeper();
  const { html, csp } = Safe.srcdoc(state.content, state.remoteImages, frameTheme());
  const frame = document.createElement('iframe');
  frame.id = 'body-frame';
  // sandbox e csp antes do srcdoc e da inserção: a primeira navegação do iframe já nasce presa
  frame.setAttribute('sandbox', Safe.SANDBOX);
  frame.setAttribute('csp', csp);
  frame.setAttribute('referrerpolicy', 'no-referrer');
  frame.setAttribute('title', 'Conteúdo da mensagem');
  frame.srcdoc = html;
  wrap.replaceChildren(frame);
}

async function showImages() {
  if (!state.content || state.remoteImages) return;
  const uid = state.openUid;
  const folder = state.openFolder;
  state.remoteImages = true;
  api.setRemoteImages(true);
  // Barreira: as mensagens deste renderer chegam ao main em ordem; quando info() volta, a liberação já valeu
  try {
    await api.info();
  } catch {
    // segue: no pior caso a primeira imagem é recusada pela sessão
  }
  if (state.openUid !== uid || state.openFolder !== folder || !state.remoteImages) return;
  const bar = $('#images-bar');
  if (bar) bar.hidden = true;
  mountBody();
}

// ---------- ações sobre a mensagem ----------
// Todas recebem listas de UIDs da pasta aberta (uma mensagem, uma conversa, uma seleção): o leitor e as teclas mandam
// uma; as conversas e a seleção (1.6.0) mandam várias pelo mesmo caminho.

/** UIDs válidas, sem repetir. */
const uidList = (uids) => Array.from(new Set([].concat(uids == null ? [] : uids).filter((u) => Number.isInteger(u) && u > 0)));

function selectAfterRemoval(index) {
  const messages = state.list.messages;
  const next = messages[index] || messages[index - 1] || null;
  // Na seleção múltipla (1.7): o cursor vai para a seguinte sem abrir (abrir marcaria como lida uma que ninguém escolheu)
  if (selecting()) {
    state.selectedUid = next ? initialUid(rowListOf(next.uid) || [next.uid]) : null;
    markSelection();
    return;
  }
  if (!next) {
    closeReader();
    return;
  }
  // A linha dela (conversa): abre como a lista abriria (a não lida mais antiga, senão a mais nova)
  const row = rowOf(next.uid);
  openMessage(initialUid((row && rowUids.get(row)) || [next.uid]));
}

/**
 * Tira da lista (otimista) as mensagens destas UIDs. counts = desconta as não lidas e o total da pasta. → posição da
 * primeira que saiu (-1 se nenhuma estava na lista).
 */
function takeFromList(uids, { counts = true } = {}) {
  const set = new Set(uids);
  const list = state.list;
  const index = list.messages.findIndex((m) => set.has(m.uid));
  if (index < 0) return -1;
  const removed = list.messages.filter((m) => set.has(m.uid));
  list.messages = list.messages.filter((m) => !set.has(m.uid));
  if (counts) {
    const unseen = removed.filter((m) => !m.seen).length;
    if (unseen) adjustUnseen(openPath(), -unseen);
    if (typeof list.total === 'number') list.total = Math.max(0, list.total - removed.length);
  }
  renderList();
  return index;
}
// A mensagem aberta (nesta pasta: um bloco da pasta par tem outra numeração) ou a escolhida está entre estas?
const showsAny = (uids, folder = openPath()) => (state.openFolder === folder && uids.includes(state.openUid)) || (folder === openPath() && uids.includes(state.selectedUid));

const MOVE_DONE = { trash: 'Movida para a Lixeira', archive: 'Arquivada', junk: 'Movida para o Spam', inbox: 'Movida para a Entrada' };
const MOVE_DONE_MANY = { trash: 'movidas para a Lixeira', archive: 'arquivadas', junk: 'movidas para o Spam', inbox: 'movidas para a Entrada' };

const CONV_MOVE_DONE = { trash: 'Conversa movida para a Lixeira', archive: 'Conversa arquivada', junk: 'Conversa movida para o Spam', inbox: 'Conversa movida para a Entrada' };

/** Texto do aviso depois de mover (partes para o toast: nome de pasta isolado num <bdi>). */
function moveDoneText(to, count, conversation = false) {
  if (conversation) {
    if (typeof to === 'string') return CONV_MOVE_DONE[to] || 'Conversa movida';
    const f = folderByPath(to.folder);
    return ['Conversa movida para “', el('bdi', { text: (f && f.name) || to.folder }), '”'];
  }
  if (typeof to === 'string') {
    if (count === 1) return MOVE_DONE[to] || 'Mensagem movida';
    return MOVE_DONE_MANY[to] ? `${count.toLocaleString('pt-BR')} mensagens ${MOVE_DONE_MANY[to]}` : `${count.toLocaleString('pt-BR')} mensagens movidas`;
  }
  const f = folderByPath(to.folder);
  const name = el('bdi', { text: (f && f.name) || to.folder });
  return count === 1 ? ['Movida para “', name, '”'] : [`${count.toLocaleString('pt-BR')} mensagens movidas para “`, name, '”'];
}

/**
 * O "Desfazer" de um mover (1.7): o motor devolveu o mapa (UIDPLUS), a UIDVALIDITY da pasta de destino e a caixa em
 * que moveu (box). → { from, dest, uidValidity, box, epoch, uids (as de lá), conversation } ou null (sem mapa ou sem
 * caixa, sem botão). epoch = state.boxEpoch de agora: a conta que muda de caixa depois tira o "Desfazer".
 */
function undoOf(result, from, conversation) {
  if (!result || typeof result.to !== 'string' || !result.to || typeof result.uidValidity !== 'string' || !/^\d{1,20}$/.test(result.uidValidity) || !Array.isArray(result.map) || !boxText(result.box)) return null;
  const uids = uidList(result.map.map((pair) => (Array.isArray(pair) ? pair[1] : null)));
  return uids.length ? { from, dest: result.to, uidValidity: result.uidValidity, box: result.box, epoch: state.boxEpoch, uids, conversation } : null;
}

/**
 * O 'move' ao motor em pedaços de até 200 (batchChunk; até 200, um pedido só, como na 1.6.0), um depois do outro.
 * → { to, uidValidity, map, box } com os mapas dos pedaços somados (map null: sem UIDPLUS, ou a pasta de destino mudou
 * de UIDVALIDITY ou a conta de caixa entre dois pedaços — sem "Desfazer"). uidValidity + box (o "Desfazer") vão em todo
 * pedaço: o motor recusa ('stale') se a pasta ou a caixa mudou. Falha num pedaço: os seguintes não vão e o erro leva
 * done (as UIDs que já foram) e result (o que já voltou), para o aviso dizer quanto saiu e o "Desfazer" levar essas.
 */
async function runMove(uids, to, { folder, uidValidity = null, box = null, onChunk = null, epoch = state.boxEpoch } = {}) {
  const out = { to: null, uidValidity: null, map: [], box: null };
  const done = [];
  for (const part of chunksOf(uids)) {
    let r;
    try {
      // A conta mudou de caixa desde o gesto (1.7): os pedaços que faltam iriam para as mesmas UIDs na caixa nova
      if (state.boxEpoch !== epoch) throw boxGoneError();
      r = await call('move', uidValidity ? { folder, uids: part, to, uidValidity, box } : { folder, uids: part, to });
    } catch (err) {
      err.done = done.slice();
      err.result = done.length ? out : null;
      throw err;
    }
    if (r && typeof r.to === 'string' && !out.to) out.to = r.to;
    noteAway(folder, part, r);
    const pairs = r && Array.isArray(r.map) ? r.map : null;
    const rBox = r ? boxText(r.box) : null;
    if (!pairs) out.map = null;
    else if (out.map && pairs.length) {
      const v = r && typeof r.uidValidity === 'string' ? r.uidValidity : null;
      if (!v || !rBox || (out.uidValidity && out.uidValidity !== v) || (out.box && out.box !== rBox)) out.map = null;
      else {
        out.uidValidity = v;
        out.box = rBox;
        out.map.push(...pairs);
      }
    }
    done.push(...part);
    if (onChunk) onChunk(done.length);
  }
  if (!out.map) {
    out.uidValidity = null;
    out.box = null;
  }
  return out;
}

/**
 * Move as mensagens. to = 'trash' | 'archive' | 'junk' | 'inbox' (especiais) ou { folder: caminho } (pasta comum).
 * folder = a pasta delas (a conversa guarda a dela: a tela pode ter mudado de pasta enquanto o motor respondia);
 * conversation = o aviso fala da conversa. Com o mapa do motor, o aviso ganha "Desfazer" (8 s; ⌘Z/Ctrl+Z também).
 */
async function moveMessages(uids, to, { folder = openPath(), conversation = false } = {}) {
  const list = uidList(uids);
  const target = typeof to === 'string' ? to : to && typeof to.folder === 'string' && to.folder ? { folder: to.folder } : null;
  if (!list.length || !folder || !target) return;
  if (folder === openPath()) {
    const index = takeFromList(list);
    if (showsAny(list, folder)) selectAfterRemoval(Math.max(0, index));
  } else if (state.openFolder === folder && list.includes(state.openUid)) closeReader({ keepSelection: true });
  // A caixa do gesto (1.7): mudou enquanto o motor movia = sem "Desfazer" (agiria na caixa nova)
  const epoch = state.boxEpoch;
  try {
    const result = await runMove(list, target, { folder, epoch });
    const undo = state.boxEpoch === epoch ? undoOf(result, folder, conversation) : null;
    toast(moveDoneText(target, list.length, conversation), undo ? { action: { label: 'Desfazer', run: () => undoMove(undo) }, undo: true } : {});
  } catch (err) {
    toastError('Não foi possível mover', err);
    if (folder === openPath()) loadList({ keep: true });
  }
  scheduleFolders();
}

/**
 * Texto do aviso depois do "Desfazer" (o nome da pasta como a tela o mostra: a Entrada é "Entrada"). convs = o lote da
 * seleção (1.7) era de várias conversas: "3 conversas de volta a “Entrada”".
 */
function undoneText(folder, count, conversation, convs = 0) {
  const f = folderByPath(folder);
  const name = el('bdi', { text: (f && f.name) || (isInboxPath(folder) ? 'Entrada' : folder) });
  if (convs > 1) return [`${convs.toLocaleString('pt-BR')} conversas de volta a “`, name, '”'];
  if (conversation) return ['Conversa de volta a “', name, '”'];
  return count === 1 ? ['Mensagem de volta a “', name, '”'] : [`${count.toLocaleString('pt-BR')} mensagens de volta a “`, name, '”'];
}

/**
 * Desfaz um mover (1.7): as UIDs do mapa, da pasta de destino de volta à de origem, com a UIDVALIDITY do destino — se a
 * pasta mudou no servidor desde então (a mesma UID pode ser outra mensagem), o motor recusa ('stale'). Em pedaços, como
 * o mover. As listas à vista (origem ou destino) recarregam. Lote da seleção (restore): com a mesma lista à vista, as que
 * voltaram entram nela já com as UIDs novas (a recarga só refaz a 1ª página) e, sem gesto novo desde o lote, voltam
 * marcadas. A caixa do mover vai junto (box): a conta que mudou de servidor, porta ou usuário desde então não desfaz
 * (a tela confere o epoch; o motor, a caixa — 'stale' sem comando).
 */
async function undoMove({ from, dest, uidValidity, box, epoch, uids, conversation, convs = 0, restore = null }) {
  if (epoch !== state.boxEpoch || !boxText(box)) {
    toast(UNDO_BOX_GONE, { error: true });
    return;
  }
  const progress = restore && uids.length > batchChunk() ? progressToast() : null;
  const label = `Devolvendo ${plural(uids.length, 'mensagem', 'mensagens')}…`;
  if (progress) progress.set(label, 0, uids.length);
  let back = [];
  try {
    const result = await runMove(uids, { folder: from }, { folder: dest, uidValidity, box, onChunk: progress ? (n) => progress.set(label, n, uids.length) : null });
    back = result && Array.isArray(result.map) ? result.map : [];
    const count = result && Array.isArray(result.map) ? result.map.length : uids.length;
    if (progress) progress.close();
    if (!count) toast('Nada para desfazer: as mensagens já não estão lá.', { error: true });
    else toast(undoneText(from, count, conversation, convs));
  } catch (err) {
    if (progress) progress.close();
    if (err && Array.isArray(err.result && err.result.map)) back = err.result.map;
    if (err && err.code === 'stale') toast(err.message, { error: true });
    else toastError('Não foi possível desfazer', err);
  }
  // Lote da seleção: as que voltaram ficam marcadas (mesma lista, sem gesto novo) quando a recarga as traz
  const restored = restore && state.list === restore.list && openPath() === from && restore.epoch === state.selEpoch ? uidList(back.map((pair) => (Array.isArray(pair) ? pair[1] : null))) : [];
  if (restored.length) {
    const mine = { uids: new Set(restored), epoch: restore.epoch };
    const list = state.list;
    list.sel.reselect = mine;
    // A recarga pega também as que voltaram (as UIDs novas são as mais novas da pasta: vêm nas primeiras páginas, que a
    // recarga com keep pede até encostar no que a lista tinha — sel-1); a do fim do lote também, pelo wantRows
    wantRows(restored.length);
    if (batchRunning(from)) list.sel.reloadAfterBatch = true;
    else {
      scheduleListRefresh.cancel();
      await loadList({ keep: true, atLeast: restored.length });
    }
  } else if (openPath() === from || openPath() === dest) {
    // A lista à vista recarrega, também nos Resultados da busca (a busca roda na pasta: tela-3, revisão W2)
    if (openPath() === from && back.length) wantRows(back.length);
    scheduleListRefresh();
  }
  scheduleFolders();
}

const UNDO_BOX_GONE = 'Não dá mais para desfazer: a conta mudou de servidor ou de usuário.';
/** O erro de um pedido em pedaços que parou porque a conta mudou de caixa no meio (o aviso do lote diz o que já foi). */
function boxGoneError() {
  const err = new Error(EMPTY_BOX_GONE);
  err.code = 'canceled';
  return err;
}

// Os modais de pasta abertos (apagar, renomear ou mover, nova pasta, a pergunta do "Marcar todas como lidas", o seletor
// de pasta do "Mover para…", o "Apagar de vez?" do lote): a troca de caixa os fecha sem mandar nada (o que eles mostram
// é da caixa de antes). modal → null, ou uma função que diz se o pedido dele já está no motor (renomear e nova pasta,
// "Salvando…"/"Criando…"): esse não fecha — o resultado do pedido é que fala, sem o "Nada foi feito na pasta." (W5)
const folderModals = new WeakMap();
const BOX_CLOSED_MODAL = 'A conta mudou de servidor ou de usuário. Nada foi feito na pasta.';
const BOX_CHANGED_MEANWHILE = 'A conta mudou de servidor ou de usuário enquanto isso. Confira as pastas.';

/**
 * A conta mudou de caixa (1.7: o evento 'account' trouxe outra box — servidor, porta ou usuário editados): o que foi
 * mostrado ou mapeado na caixa de antes não vale mais — a mesma UID (e o mesmo caminho de pasta) agora é outra coisa. O
 * esvaziamento em curso para depois da fatia (sem "Continuar"), o "Continuar" dos avisos sai, os avisos com "Desfazer" à
 * vista saem (o ⌘Z fica sem nada), os modais de pasta fecham sem mandar nada (menos o que já mandou: renomear e nova
 * pasta com o pedido no motor), o editor perde o original da resposta e do encaminhar (composeBoxGone), e o leitor, a
 * seleção (sem anunciar) e a lista saem: a lista recomeça em esqueleto até chegar a 1ª página da caixa nova (a que
 * chegar da caixa de antes — o pedido saiu antes de o motor trocar — não entra: retiredBoxes). O motor recusa o que
 * leva a caixa (canceled/stale); isto tira da tela o que agiria na caixa nova com o que a pessoa viu na de antes.
 */
function onBoxChanged(before = null) {
  state.boxEpoch++;
  if (before) state.retiredBoxes.add(before);
  for (const { node } of emptyRetries.splice(0)) {
    const button = node.isConnected ? node.querySelector('.toast-action') : null;
    if (button) button.remove();
  }
  for (const { node, button } of undoToasts.splice(0)) {
    button.disabled = true;
    if (!node.isConnected || node.classList.contains('leaving')) continue;
    node.classList.add('leaving');
    setTimeout(() => node.remove(), 250);
  }
  if (state.modal && folderModals.has(state.modal)) {
    const inFlight = folderModals.get(state.modal);
    if (!(typeof inFlight === 'function' && inFlight())) {
      closeModal(null);
      toast(BOX_CLOSED_MODAL, { error: true });
    }
  }
  // O editor de responder/encaminhar guarda pasta + UID da caixa de antes: perdem o valor (W5)
  composeBoxGone();
  bodyCache.clear();
  scheduleListRefresh.cancel();
  // Um menu aberto (linha, etiquetas, pasta) age no que a pessoa via na caixa de antes
  closeMenu({ restore: false });
  // Um arrasto em curso também: o soltar não vale mais
  dragToken = null;
  dragSnap = null;
  // Agendados não é da caixa (o agendador do main confere o servidor do agendado): fica como está
  if (!currentFolder()) return;
  clearSelection({ announce: false });
  closeReader();
  replaceList({ ...freshList(), search: state.list.search });
  rows.clear();
  loadList();
}

/** As UIDs (da pasta `folder`) são da mensagem aberta ou da conversa aberta no leitor (a pasta da lista). */
function touchesOpen(uids, folder) {
  if (state.openUid && state.openFolder === folder && uids.includes(state.openUid)) return true;
  const c = state.conv;
  return !!c && c.folder === folder && uids.some((u) => c.folderUids.includes(u));
}

/** Apagar: fora da Lixeira, move para ela; na Lixeira, apaga de vez (com confirmação que começa no Cancelar). */
async function deleteMessages(uids, { folder: from = openPath(), conversation = false } = {}) {
  const list = uidList(uids);
  if (!list.length || from !== openPath()) return;
  if (special() !== 'trash') {
    moveMessages(list, 'trash', { conversation });
    return;
  }
  const epoch = state.boxEpoch;
  // A UIDVALIDITY e a caixa (1.7): mudou no servidor até o apagar = nada é apagado. O apagar da mensagem (ou da
  // conversa) aberta leva as de quando ela foi aberta — o leitor pode mostrar uma de antes da lista de agora; o resto, as
  // da lista que a pessoa está vendo
  const guard = touchesOpen(list, from) ? state.openGuard : listGuard(state.list);
  let text;
  if (conversation) {
    text = list.length === 1
      ? 'A mensagem desta conversa nesta pasta será apagada do servidor para sempre. Não dá para desfazer.'
      : `As ${list.length.toLocaleString('pt-BR')} mensagens desta conversa nesta pasta serão apagadas do servidor para sempre. Não dá para desfazer.`;
  } else if (list.length === 1) {
    const uid = list[0];
    const message = findMessage(uid) || (state.message && state.message.uid === uid && state.openFolder === from ? state.message : null);
    const subject = message && message.subject ? `“${message.subject}”` : 'Esta mensagem';
    text = `${subject} será apagada do servidor para sempre. Não dá para desfazer.`;
  } else {
    text = `As ${list.length.toLocaleString('pt-BR')} mensagens serão apagadas do servidor para sempre. Não dá para desfazer.`;
  }
  const ok = await confirmModal({ title: 'Apagar de vez?', text, okLabel: 'Apagar de vez', danger: true });
  if (!ok) return;
  // A conta mudou de caixa durante a pergunta: a mensagem confirmada era da caixa de antes
  if (state.boxEpoch !== epoch) {
    toast(EMPTY_BOX_GONE, { error: true });
    return;
  }
  const folder = openPath();
  if (!folder || folder !== from) return;
  const index = takeFromList(list, { counts: false });
  const convOpen = conversation && state.conv && state.conv.folder === folder && list.some((u) => state.conv.folderUids.includes(u));
  if (showsAny(list, folder) || convOpen) selectAfterRemoval(Math.max(0, index));
  try {
    await call('deleteForever', { folder, uids: list, ...guard });
    toast(conversation ? 'Conversa apagada de vez' : list.length === 1 ? 'Apagada de vez' : `${plural(list.length, 'mensagem apagada', 'mensagens apagadas')} de vez`);
  } catch (err) {
    if (err && err.code === 'stale') toast(`Nada foi apagado. ${err.message}`, { error: true });
    else toastError('Não foi possível apagar', err);
    if (folder === openPath()) loadList({ keep: true });
  }
  scheduleFolders();
}

/**
 * A parte da tela de marcar (on) ou desmarcar uma flag (\Seen ou \Flagged): as da lista aberta (se é a pasta delas), a
 * aberta e os blocos da conversa mudam já. → { before (uid → valor de antes, das da lista), revert(feitas) }: revert
 * volta atrás tudo, menos as UIDs em `feitas` (os pedaços que o servidor já aceitou).
 */
function editFlags(list, flag, on, folder) {
  const key = flag === '\\Seen' ? 'seen' : 'flagged';
  const set = new Set(list);
  const hit = folder === openPath() ? state.list.messages.filter((m) => set.has(m.uid)) : [];
  const open = state.message && state.openFolder === folder && set.has(state.message.uid) ? state.message : null;
  const blocks = state.conv ? convBlocks(state.conv).filter((b) => b.folder === folder && set.has(b.uid)).map((b) => b.m) : [];
  const before = new Map(hit.map((m) => [m.uid, m[key]]));
  const blocksBefore = blocks.map((m) => m[key]);
  const openBefore = open ? open[key] : null;
  // Não lidas que mudam de verdade (marcar como lida uma já lida não desconta)
  const flips = key === 'seen' ? hit.filter((m) => !!m.seen !== on).map((m) => m.uid) : [];
  const sign = on ? -1 : 1;
  const paint = () => {
    renderList();
    if (blocks.length) refreshConversation();
    else refreshReaderActions();
  };
  for (const m of hit) m[key] = on;
  for (const m of blocks) m[key] = on;
  if (open) open[key] = on;
  if (flips.length) adjustUnseen(folder, sign * flips.length);
  paint();
  return {
    before,
    revert(done = []) {
      const keep = new Set(done);
      for (const m of hit) if (!keep.has(m.uid)) m[key] = before.get(m.uid);
      blocks.forEach((m, i) => {
        if (!keep.has(m.uid)) m[key] = blocksBefore[i];
      });
      if (open && !keep.has(open.uid)) open[key] = openBefore;
      const back = flips.filter((u) => !keep.has(u)).length;
      if (back) adjustUnseen(folder, -sign * back);
      paint();
    },
  };
}

/**
 * Manda um método de lista de UIDs ao motor em pedaços (batchChunk; até 200, um pedido só), um depois do outro.
 * params(pedaço) → os parâmetros. Falha num pedaço: os seguintes não vão e o erro leva done (as UIDs já aceitas).
 */
async function sendChunks(method, uids, params, onChunk = null, epoch = state.boxEpoch) {
  const done = [];
  for (const part of chunksOf(uids)) {
    try {
      // A conta mudou de caixa desde o gesto (1.7): os pedaços que faltam iriam para as mesmas UIDs na caixa nova
      if (state.boxEpoch !== epoch) throw boxGoneError();
      await call(method, params(part));
    } catch (err) {
      err.done = done.slice();
      throw err;
    }
    done.push(...part);
    if (onChunk) onChunk(done.length);
  }
  return done;
}

/**
 * Marca (on) ou desmarca uma flag (\Seen ou \Flagged), otimista: volta atrás se o servidor recusar (em pedaços de 200,
 * só os que não foram). folder = a pasta delas (um bloco da conversa pode ser de Enviados); os blocos da conversa aberta
 * acompanham. epoch = a caixa das UIDs (o Desfazer do lote passa a do gesto): a conta que mudou de caixa = nada vai.
 */
async function setFlags(uids, flag, on, { folder = openPath(), epoch = state.boxEpoch } = {}) {
  const list = uidList(uids);
  if (!list.length || !folder) return;
  const edit = editFlags(list, flag, on, folder);
  try {
    await sendChunks('setFlags', list, (part) => ({ folder, uids: part, add: on ? [flag] : [], remove: on ? [] : [flag] }), null, epoch);
  } catch (err) {
    edit.revert(err.done);
    toastError('Não foi possível marcar', err);
  }
}

function refreshReaderActions() {
  const bar = $('#reader-actions');
  if (!bar || !state.message) return;
  const focused = bar.contains(document.activeElement) ? document.activeElement.dataset.action : null;
  const next = convView() ? convActions(state.message, state.conv) : readerActions(state.message);
  bar.replaceWith(next);
  // O foco num botão da barra não cai no começo da página quando ela é refeita
  const again = focused ? next.querySelector(`[data-action="${focused}"]`) : null;
  if (again) again.focus();
}

function runAction(action) {
  const m = state.message;
  const uid = state.openUid;
  if (typeof action === 'string' && action.startsWith('sel-')) return runSelAction(action);
  if (action === 'back') return closeReader({ keepSelection: true });
  if (action === 'wide') return toggleReaderWide();
  if (!m || !uid) return;
  // Conversa: a barra age na conversa inteira desta pasta; responder, encaminhar e a estrela, na mensagem expandida
  if (convView()) {
    const related = state.openFolder !== openPath();
    switch (action) {
      case 'reply':
      case 'replyAll':
      case 'forward':
        return openReply(action, m, { related });
      case 'archive':
        if (special() === 'archive' || special() === 'all') return undefined;
        return convMove('archive');
      case 'junk':
        return convMove(special() === 'junk' ? 'inbox' : 'junk');
      case 'moveTo':
        return convMoveTo();
      case 'delete':
      case 'deleteForever':
        return convDelete();
      case 'unread':
        return convSeen();
      case 'flag':
        return setFlags([uid], '\\Flagged', !m.flagged, { folder: state.openFolder });
      case 'tags': {
        const anchor = $('#reader-actions [data-action="tags"]');
        if (anchor && anchor.disabled) return toast(NO_TAGS_TITLE, { error: true });
        const t = convTarget();
        return openTagMenu(anchor, t.uids, { resolve: t.conv ? t.resolve : null });
      }
      default:
    }
  }
  // Mensagem sozinha. Pode ser de outra pasta: o bloco de Enviados que sobrou de uma conversa cuja mensagem desta pasta
  // sumiu — as ações valem na pasta DELA (a mesma UID na pasta da lista é outra mensagem)
  const folder = state.openFolder || openPath();
  if (folder !== openPath()) {
    switch (action) {
      case 'reply':
      case 'replyAll':
      case 'forward':
        return openReply(action, m, { related: true });
      case 'archive':
        return moveMessages([uid], 'archive', { folder });
      case 'junk':
        return moveMessages([uid], 'junk', { folder });
      case 'moveTo':
        return moveTo([uid], { from: folder });
      case 'delete':
      case 'deleteForever':
        return moveMessages([uid], 'trash', { folder });
      case 'unread':
        return setFlags([uid], '\\Seen', !m.seen, { folder });
      case 'flag':
        return setFlags([uid], '\\Flagged', !m.flagged, { folder });
      case 'tags':
        return openTagMenu($('#reader-actions [data-action="tags"]'), [uid], { folder });
      default:
    }
  }
  switch (action) {
    case 'reply':
    case 'replyAll':
    case 'forward':
      return openReply(action, m);
    case 'archive':
      if (special() === 'archive' || special() === 'all') return;
      return moveMessages([uid], 'archive');
    case 'junk':
      return moveMessages([uid], special() === 'junk' ? 'inbox' : 'junk');
    case 'moveTo':
      return moveTo([uid]);
    case 'delete':
    case 'deleteForever':
      return deleteMessages([uid]);
    case 'unread':
      return setFlags([uid], '\\Seen', !m.seen);
    case 'flag':
      return setFlags([uid], '\\Flagged', !m.flagged);
    case 'tags':
      return openTagMenu($('#reader-actions [data-action="tags"]'), [uid]);
    case 'contact':
      // "Ver mensagens com Fulano": o filtro de contato na pasta aberta (o leitor continua com a mensagem)
      setReaderWide(false); // com o filtro já ligado nada muda na busca, e a lista tem de aparecer (1.8)
      if (m.from && m.from.address && validEmail(lower(m.from.address))) setFilters({ contact: { address: lower(m.from.address), name: m.from.name || '' } });
      return undefined;
    default:
  }
}

async function attachmentAction(button) {
  const chip = button.closest('.attachment');
  const m = state.message;
  if (!chip || !m) return;
  const a = (m.attachments || []).find((x) => x.id === chip.dataset.id);
  if (!a) return;
  const params = { folder: m.folder || openPath(), uid: m.uid, id: a.id, filename: String(a.filename || 'anexo') };
  const action = button.dataset.action;
  button.disabled = true;
  button.classList.add('busy');
  try {
    if (action === 'save') {
      const result = await api.saveAttachment(params);
      if (result && result.ok) toast(`Salvo em ${result.path}`);
      else if (!(result && result.canceled)) toastError('Não foi possível salvar', result && result.error);
    } else if (action === 'open') {
      const result = await api.openAttachment(params);
      if (!(result && result.ok)) toastError('Não foi possível abrir', result && result.error);
    }
  } catch (err) {
    toastError(action === 'save' ? 'Não foi possível salvar' : 'Não foi possível abrir', err);
  } finally {
    button.disabled = false;
    button.classList.remove('busy');
  }
}

// ---------- links clicados no corpo ----------

async function onLink(data) {
  const url = data && typeof data.url === 'string' ? data.url.trim() : '';
  if (!url || url.length > 8000) return;
  if (/^mailto:/i.test(url)) {
    openMailto(url);
    return;
  }
  if (!/^https?:\/\//i.test(url) || url.length > 4000) return;
  // O clique pode vir do iframe do bloco que acabou de ser trocado: confere a mensagem aberta e as da conversa que já
  // foram abertas (um aviso a mais nunca é menos seguro)
  let fake = Safe.findDeceptive(state.content, url);
  if (!fake && state.conv) {
    const keys = new Set(convBlocks(state.conv).map((b) => b.key));
    for (const [key, entry] of bodyCache) {
      if (!keys.has(key)) continue;
      fake = Safe.findDeceptive(entry.content, url);
      if (fake) break;
    }
  }
  if (fake) {
    const ok = await confirmModal({
      title: 'Link suspeito',
      text: `Este link diz ${fake.shown} mas leva para ${fake.host}. Golpes usam isso para parecer um site conhecido.`,
      detail: url,
      okLabel: 'Abrir mesmo assim',
      danger: true,
    });
    if (!ok) return;
  }
  api.openLink(url);
}

function openMailto(raw) {
  const decode = (value) => {
    try {
      return decodeURIComponent(value);
    } catch {
      return value;
    }
  };
  const text = String(raw).replace(/^mailto:/i, '');
  const [path, query = ''] = text.split(/\?(.*)/s);
  const fields = { to: [decode(path)], cc: [], bcc: [], subject: [], body: [] };
  for (const pair of query.split('&')) {
    if (!pair) continue;
    const [key, value = ''] = pair.split(/=(.*)/s);
    const name = decode(key).toLowerCase();
    if (Object.hasOwn(fields, name)) fields[name].push(decode(value));
  }
  const join = (list) => list.filter(Boolean).join(', ').slice(0, 5000);
  openCompose({
    mode: 'new',
    to: join(fields.to),
    cc: join(fields.cc),
    bcc: join(fields.bcc),
    subject: (fields.subject[0] || '').replace(/[\r\n]+/g, ' ').slice(0, 1000),
    text: (fields.body[0] || '').replace(/\r\n?/g, '\n').slice(0, 20000),
  });
}

// ---------- editor ----------

// Bloco da assinatura na caixa de edição: o main o monta (sigBlock: "-- " + texto, ou "-- " + [texto alternativo] numa
// assinatura só com imagem); tela de antes da 1.6.0 no main = o texto da conta
const SIG = () => {
  const info = state.info;
  if (!info) return '';
  if (typeof info.sigBlock === 'string') return info.sigBlock;
  return info.signature ? `-- \n${info.signature}` : '';
};
/** Resumo da assinatura com imagem ou HTML (do main), ou null (só texto). */
const richSig = () => {
  const sig = state.info && state.info.sig;
  return sig && (sig.kind === 'image' || sig.kind === 'html') && typeof sig.rev === 'string' ? sig : null;
};
const cleanSigSummary = (sig) => (sig && typeof sig === 'object' && (sig.kind === 'image' || sig.kind === 'html') && typeof sig.rev === 'string' && sig.rev.length <= 40 ? sig : null);
const QUOTE_HEAD_RE = /^Em .{1,400} escreveu:$/;
const FORWARD_HEAD = '---------- Mensagem encaminhada ----------';

/** Primeira ocorrência de block que começa no início de uma linha e termina no fim de uma linha (ou do texto). */
function findBlock(text, block) {
  if (!block) return -1;
  for (let i = text.indexOf(block); i >= 0; i = text.indexOf(block, i + 1)) {
    const end = i + block.length;
    if ((i === 0 || text[i - 1] === '\n') && (end === text.length || text[end] === '\n' || block.endsWith('\n'))) return i;
  }
  return -1;
}

/**
 * O texto do editor em três partes: { body, sigBlock, quote, sigAt, quoteAt, sigExact } (para modelos, assinatura e
 * envio agendado mexerem só no que é deles). quote começa no cabeçalho que o Palette põe ("Em …, Fulano escreveu:"
 * seguido de linha "> ", ou "---------- Mensagem encaminhada ----------") ou, sem ele, no bloco de linhas "> " que vai até
 * o fim. A assinatura é a da conta (SIG()) quando está inteira antes da citação; senão, a primeira linha "-- " antes da
 * citação (linha citada "> -- " não conta). sigBlock vai da assinatura até a citação; body é o que vem antes. As três
 * partes saem sem as linhas em branco das pontas; sigAt/quoteAt = posição no texto (-1 se não há); sigExact = a
 * assinatura está como a conta a define.
 */
function composeParts(text) {
  const src = String(text == null ? '' : text).replace(/\r\n?/g, '\n');
  const lines = [];
  let pos = 0;
  for (const line of src.split('\n')) {
    lines.push({ line, at: pos });
    pos += line.length + 1;
  }
  let quoteAt = -1;
  for (let i = 0; i < lines.length && quoteAt < 0; i++) {
    const { line, at } = lines[i];
    if (line === FORWARD_HEAD || (QUOTE_HEAD_RE.test(line) && i + 1 < lines.length && lines[i + 1].line.startsWith('>'))) quoteAt = at;
  }
  if (quoteAt < 0) {
    let start = -1;
    for (let i = lines.length - 1; i >= 0; i--) {
      if (lines[i].line.startsWith('>')) start = i;
      else if (lines[i].line.trim()) break;
    }
    if (start >= 0) quoteAt = lines[start].at;
  }
  const limit = quoteAt < 0 ? src.length : quoteAt;
  const head = src.slice(0, limit);
  const sig = SIG();
  let sigAt = sig ? findBlock(head, sig) : -1;
  const sigExact = sigAt >= 0;
  if (sigAt < 0) {
    const line = lines.find((l) => l.at < limit && l.line === '-- ');
    sigAt = line ? line.at : -1;
  }
  const trim = (t) => t.replace(/^\s*\n/, '').replace(/\s+$/, '');
  return {
    body: trim(src.slice(0, sigAt >= 0 ? sigAt : limit)),
    sigBlock: sigAt >= 0 ? trim(src.slice(sigAt, limit)) : '',
    quote: quoteAt >= 0 ? trim(src.slice(quoteAt)) : '',
    sigAt,
    quoteAt,
    sigExact,
  };
}
/**
 * Texto com a assinatura da conta: antes da citação (ou no fim). Se já há uma linha "-- " fora da citação (rascunho,
 * modelo, envio agendado, mailto com assinatura), nada entra — a assinatura nunca duplica.
 */
function withSignature(text, block = SIG()) {
  const src = String(text == null ? '' : text).replace(/\r\n?/g, '\n');
  if (!block) return src;
  const parts = composeParts(src);
  if (parts.sigAt >= 0) return src;
  if (parts.quoteAt >= 0) {
    const before = src.slice(0, parts.quoteAt).replace(/\s+$/, '');
    return `${before}\n\n${block}\n\n${src.slice(parts.quoteAt)}`;
  }
  return `${src.replace(/\s+$/, '')}\n\n${block}`;
}

// ---------- faixa da assinatura no editor (1.6.0) ----------
// A caixa de edição continua sendo o texto puro; no envio, o motor troca o bloco "-- …" pela parte rica (imagem ou HTML)
// no mesmo lugar. A faixa diz o que vai acontecer: colocada (o bloco está lá), editada (o bloco mudou: vai só o texto),
// tirada, ou desatualizada (a assinatura da conta mudou enquanto o editor estava aberto).

const sigPreviews = new Map(); // rev → html da prévia (do main)
let sigBandTimer = null;

/** Onde está o bloco da assinatura deste editor no texto (antes da citação), ou -1. */
function sigBlockAt(text, block) {
  if (!block) return -1;
  const parts = composeParts(text);
  const limit = parts.quoteAt >= 0 ? parts.quoteAt : text.length;
  const at = findBlock(text.slice(0, limit), block);
  return at >= 0 && at + block.length <= limit ? at : -1;
}

function composeSigState() {
  const c = state.compose;
  if (!c) return null;
  const sig = richSig();
  if (!sig && !c.sigRev) return null;
  if (!sig) {
    // A conta voltou a "Só texto". Editor comum: o bloco vai como texto, sem faixa (forSend). Editor de um agendado: ele
    // vai com o instantâneo da assinatura de quando foi agendado (o agendador recopia o dele) — a faixa diz e deixa tirar
    if (c.job && sigBlockAt(field('body').value.replace(/\r\n?/g, '\n'), c.sigBlock) >= 0) return 'snapshot';
    return null;
  }
  if (sig.rev !== c.sigRev) return 'stale';
  const text = field('body').value.replace(/\r\n?/g, '\n');
  if (sigBlockAt(text, c.sigBlock) >= 0) return 'placed';
  return c.sigRemoved && !composeParts(text).sigBlock ? 'removed' : 'edited';
}

function scheduleSigBand() {
  clearTimeout(sigBandTimer);
  sigBandTimer = setTimeout(renderComposeSig, 300);
}

/** Prévia (html da assinatura guardada) num iframe com a mesma limpeza, sandbox e CSP do corpo do e-mail. */
function sigFrame(html, title) {
  const content = Safe.prepare({ html: `<!doctype html><html><head></head><body>${html}</body></html>`, text: '' });
  const { html: doc, csp } = Safe.srcdoc(content, false, frameTheme());
  const frame = document.createElement('iframe');
  frame.className = 'sig-frame';
  frame.setAttribute('sandbox', Safe.SANDBOX);
  frame.setAttribute('csp', csp);
  frame.setAttribute('referrerpolicy', 'no-referrer');
  frame.setAttribute('title', title);
  frame.setAttribute('tabindex', '-1');
  frame.srcdoc = doc;
  return frame;
}

async function loadSigPreview(rev) {
  if (sigPreviews.has(rev)) return sigPreviews.get(rev);
  let r = null;
  try {
    r = await api.signaturePreview(null);
  } catch {
    r = null;
  }
  if (!r || !r.ok || typeof r.html !== 'string' || r.rev !== rev) return null;
  sigPreviews.set(rev, r.html);
  if (sigPreviews.size > 4) sigPreviews.delete(sigPreviews.keys().next().value);
  return r.html;
}

function renderComposeSig() {
  clearTimeout(sigBandTimer);
  const band = $('#compose-sig');
  if (!band) return;
  const c = state.compose;
  const kind = composeSigState();
  band.dataset.state = kind || '';
  if (!kind || (c && c.sending)) {
    band.hidden = true;
    band.replaceChildren();
    band.dataset.key = '';
    return;
  }
  const sig = richSig() || { rev: c.sigRev, kind: '' }; // 'snapshot': a conta não tem mais assinatura rica
  // Nada mudou (o mesmo estado, a mesma versão, aberta ou não): fica como está — refazer a cada pausa na digitação
  // recarregava a prévia (piscava, perdia a rolagem) e tirava o foco de um botão da faixa
  const key = `${kind}|${sig.rev}|${sig.kind}|${band.classList.contains('open') ? 1 : 0}|${matchMedia('(max-width: 720px)').matches ? 1 : 0}`;
  if (!band.hidden && band.dataset.key === key && band.childElementCount) return;
  band.dataset.key = key;
  const what = sig.kind === 'html' ? 'Assinatura em HTML' : 'Assinatura com imagem';
  const button = (id, text, onclick, cls = 'btn ghost small') => el('button', { id, class: cls, type: 'button', text, onclick });
  let children;
  if (kind === 'placed') {
    const open = band.classList.contains('open');
    const slot = el('div', { class: 'sig-slot' });
    children = [
      slot,
      el('div', { class: 'sig-line' }, [
        el('span', { class: 'sig-text', text: `${what}: entra no lugar do texto depois de “-- ”.` }),
        el('span', { class: 'spacer' }),
        button('compose-sig-view', open ? 'Recolher' : matchMedia('(max-width: 720px)').matches ? 'Ver' : 'Ver inteira', () => {
          band.classList.toggle('open');
          renderComposeSig();
        }, 'link-btn'),
        button('compose-sig-remove', 'Tirar desta mensagem', () => removeComposeSig()),
      ]),
    ];
    const rev = sig.rev;
    const cached = sigPreviews.get(rev);
    if (cached != null) slot.append(sigFrame(cached, 'Prévia da assinatura'));
    else {
      loadSigPreview(rev).then((html) => {
        if (html != null && slot.isConnected && richSig() && richSig().rev === rev) slot.replaceChildren(sigFrame(html, 'Prévia da assinatura'));
        else if (html == null && slot.isConnected) band.dataset.key = ''; // sem prévia: a próxima vez tenta de novo
      });
    }
  } else if (kind === 'snapshot') {
    children = [el('div', { class: 'sig-line' }, [
      el('span', { class: 'sig-text', text: 'Vai com a assinatura de quando foi agendada (com a imagem ou o HTML de então).' }),
      el('span', { class: 'spacer' }),
      button('compose-sig-text', 'Usar só o texto', () => useSigTextOnly()),
    ])];
  } else if (kind === 'edited') {
    children = [el('div', { class: 'sig-line' }, [
      el('span', { class: 'sig-text', text: 'Assinatura editada no texto: esta mensagem vai só com o que está escrito.' }),
      el('span', { class: 'spacer' }),
      button('compose-sig-reinsert', 'Recolocar assinatura', () => reinsertComposeSig()),
    ])];
  } else if (kind === 'removed') {
    children = [el('div', { class: 'sig-line' }, [
      el('span', { class: 'sig-text', text: 'Esta mensagem vai sem assinatura.' }),
      el('span', { class: 'spacer' }),
      button('compose-sig-reinsert', 'Recolocar assinatura', () => reinsertComposeSig()),
    ])];
  } else {
    children = [el('div', { class: 'sig-line' }, [
      el('span', { class: 'sig-text', text: 'A assinatura mudou enquanto você escrevia.' }),
      el('span', { class: 'spacer' }),
      button('compose-sig-update', 'Usar a nova', () => reinsertComposeSig()),
    ])];
  }
  band.replaceChildren(...children);
  band.hidden = false;
}

/** Troca o trecho [start, end) da caixa de edição por um texto novo, pelo execCommand (⌘Z desfaz). */
function editBody(start, end, replacement) {
  const body = field('body');
  body.focus();
  body.setSelectionRange(start, end);
  let ok = false;
  try {
    ok = replacement ? document.execCommand('insertText', false, replacement) : document.execCommand('delete');
  } catch {
    ok = false;
  }
  if (!ok) {
    body.setRangeText(replacement, start, end, 'end');
    body.dispatchEvent(new Event('input', { bubbles: true }));
  }
}

function removeComposeSig() {
  const c = state.compose;
  if (!c || c.sending) return;
  const text = field('body').value.replace(/\r\n?/g, '\n');
  const at = sigBlockAt(text, c.sigBlock);
  if (at < 0) return;
  let start = at;
  let end = at + c.sigBlock.length;
  if (text.slice(Math.max(0, start - 2), start) === '\n\n') start -= 2;
  else if (text.slice(end, end + 2) === '\n\n') end += 2;
  c.sigRemoved = true;
  editBody(start, end, '');
  renderComposeSig();
}

/**
 * "Usar só o texto" (editor de um agendado, conta já em "Só texto"): o agendado deixa de ir com a imagem ou o HTML de
 * quando foi agendado; o texto da assinatura que está no corpo fica como está (nunca o troca pelo texto atual da conta).
 */
function useSigTextOnly() {
  const c = state.compose;
  if (!c || c.sending) return;
  c.sigRev = null;
  renderComposeSig();
}

/** Recolocar (texto editado ou tirado) e Usar a nova (assinatura mudou): o bloco atual da conta no lugar dele. */
function reinsertComposeSig() {
  const c = state.compose;
  if (!c || c.sending) return;
  const block = SIG();
  const sig = richSig();
  const text = field('body').value.replace(/\r\n?/g, '\n');
  const parts = composeParts(text);
  // o bloco antigo deste editor, ou a primeira linha "-- " antes da citação (assinatura editada), até a citação
  let start = sigBlockAt(text, c.sigBlock);
  let end = start >= 0 ? start + c.sigBlock.length : -1;
  if (start < 0) {
    const line = text.split('\n');
    let pos = 0;
    const limit = parts.quoteAt >= 0 ? parts.quoteAt : text.length;
    for (const l of line) {
      if (pos >= limit) break;
      if (l === '-- ') {
        start = pos;
        break;
      }
      pos += l.length + 1;
    }
    if (start >= 0) end = start + text.slice(start, limit).replace(/\s+$/, '').length;
  }
  c.sigRev = sig ? sig.rev : null;
  c.sigBlock = block;
  c.sigRemoved = false;
  if (start >= 0) editBody(start, end, block);
  else if (parts.quoteAt >= 0) {
    const before = text.slice(0, parts.quoteAt);
    editBody(parts.quoteAt, parts.quoteAt, `${/\n\n$/.test(before) || !before ? '' : before.endsWith('\n') ? '\n' : '\n\n'}${block}\n\n`);
  } else {
    const sep = !text ? '\n\n' : /\n\n$/.test(text) ? '' : text.endsWith('\n') ? '\n' : '\n\n';
    editBody(text.length, text.length, `${sep}${block}`);
  }
  renderComposeSig();
}

const MAX_ATTACH = 25 * 1024 * 1024;
const composeEl = () => $('#compose');
const field = (name) => $(`#compose [name=${name}]`);

const RE_PREFIX = /^\s*(re|res|resp|aw|sv|antw)\s*(\[\d+\])?\s*:/i;
const FWD_PREFIX = /^\s*(enc|fwd?|tr|wg|rv)\s*(\[\d+\])?\s*:/i;

function quoteText(text) {
  let body = String(text || '').replace(/\r\n?/g, '\n').replace(/\s+$/, '');
  if (body.length > 200000) body = `${body.slice(0, 200000)}\n[…]`;
  return body.split('\n').map((line) => (line.startsWith('>') ? `>${line}` : `> ${line}`)).join('\n');
}

/** Responder, responder a todos e encaminhar, com os campos montados a partir da mensagem aberta. */
function openReply(mode, m, { related = false } = {}) {
  const me = ownAddress();
  const from = m.from && m.from.address ? m.from : null;
  const fromMe = from && lower(from.address) === me;
  const replyTo = Array.isArray(m.replyTo) ? m.replyTo.filter((a) => a && a.address) : [];
  const subject = String(m.subject || '');
  const sig = SIG();
  const signature = sig ? `${sig}\n\n` : '';
  if (mode === 'forward') {
    const header = [
      '---------- Mensagem encaminhada ----------',
      `De: ${addrFull(from) || 'desconhecido'}`,
      `Data: ${fullDate(m.date) || 'desconhecida'}`,
      `Assunto: ${subject}`,
      `Para: ${(m.to || []).map(addrFull).join(', ')}`,
      ...(Array.isArray(m.cc) && m.cc.length ? [`Cc: ${m.cc.map(addrFull).join(', ')}`] : []),
    ].join('\n');
    const count = (m.attachments || []).filter((a) => a && !a.inline).length;
    openCompose({
      mode,
      subject: FWD_PREFIX.test(subject) ? subject : `Enc: ${subject}`,
      text: `\n\n${signature}${header}\n\n${String(m.text || '').replace(/\r\n?/g, '\n')}`,
      forward: count ? { folder: m.folder || openPath(), uid: m.uid, count } : null,
      focus: 'to',
    });
    return;
  }
  // Para: quem pediu resposta (Reply-To) ou o remetente; numa mensagem enviada por mim, os destinatários dela.
  // Responder a todos soma os outros destinatários e o Cc, sem o meu endereço e sem repetir ninguém.
  let to = fromMe ? (m.to || []).slice() : replyTo.length ? replyTo.slice() : from ? [from] : [];
  let cc = [];
  if (mode === 'replyAll') {
    to = to.concat(fromMe ? [] : m.to || []);
    cc = (m.cc || []).slice();
  }
  const seen = new Set(me ? [me] : []);
  const unique = (list) => list.filter((a) => {
    const key = lower(a && a.address);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  to = unique(to);
  cc = unique(cc);
  if (!to.length && !cc.length && from) to = [from]; // mensagem minha para mim mesma
  const who = addrFull(from) || 'alguém';
  const refs = (Array.isArray(m.references) ? m.references : []).filter((r) => typeof r === 'string' && r);
  if (m.messageId && !refs.includes(m.messageId)) refs.push(m.messageId);
  openCompose({
    mode,
    to: addrListInput(to),
    cc: addrListInput(cc),
    subject: RE_PREFIX.test(subject) ? subject : `Re: ${subject}`,
    text: `\n\n${signature}Em ${quoteDate(m.date)}, ${who} escreveu:\n${quoteText(m.text)}`,
    inReplyTo: m.messageId || null,
    references: refs.slice(-30),
    // Resposta a um bloco da pasta par (a cópia em Enviados): sem marcar respondida
    replyTo: related ? null : { folder: m.folder || openPath(), uid: m.uid },
    focus: 'body',
  });
}

const COMPOSE_TITLES = { new: 'Nova mensagem', reply: 'Responder', replyAll: 'Responder a todos', forward: 'Encaminhar' };
/** O que o editor escreve (new, reply, replyAll, forward): o de um agendado reaberto vem do main (o que ele era). */
const composeKind = (c) => (!c ? 'new' : c.mode === 'job' ? c.jobKind || 'new' : c.mode);

function composeSnapshot() {
  return ['to', 'cc', 'bcc', 'subject', 'body'].map((name) => field(name).value).join('\u0001');
}
function composeDirty() {
  const c = state.compose;
  if (!c) return false;
  // os anexos de um agendado reaberto já estavam nele (só conta tirar ou pôr)
  const files = c.jobTokens ? c.attachments.length !== c.jobTokens.size || c.attachments.some((f) => !c.jobTokens.has(f.token)) : c.attachments.length > 0;
  return composeSnapshot() !== c.initial || files;
}

/**
 * Message-ID deste editor, gerado uma vez ao abrir e repetido em todo envio dele: se a confirmação do envio se perdeu
 * (tempo esgotado, motor reiniciado) e o usuário manda de novo, o motor reconhece o mesmo id e não envia duas vezes.
 */
function newMessageId() {
  let uuid = '';
  try {
    if (typeof crypto.randomUUID === 'function') uuid = crypto.randomUUID();
  } catch {
    uuid = '';
  }
  if (!/^[0-9a-f-]{32,36}$/i.test(uuid)) uuid = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
  const email = String((state.info && state.info.email) || '');
  const at = email.lastIndexOf('@');
  let domain = at >= 0 ? email.slice(at + 1).toLowerCase() : '';
  // o endereço guardado já tem o domínio em ASCII (punycode); o main aceita até 200 caracteres no total
  if (!/^[a-z0-9.-]{1,190}$/.test(domain) || uuid.length + domain.length + 3 > 200) domain = 'palette.invalid';
  return `<${uuid}@${domain}>`;
}

/** Abre o editor. Já há um rascunho com texto? Pergunta antes de trocar. */
async function openCompose(preset = {}) {
  // A caixa de quando o preset foi montado (replyTo e forward são pasta + UID dela): a conta pode mudar de servidor ou de
  // usuário com o "Descartar o rascunho atual?" aberto
  const epoch = state.boxEpoch;
  // Enviando: nada de trocar o editor (Escrever, atalhos, Responder, mailto) — a mensagem ainda não saiu
  if (state.compose && state.compose.sending) {
    restoreCompose();
    toast('Aguarde o envio terminar.');
    return false;
  }
  if (state.compose) {
    if (composeDirty()) {
      restoreCompose();
      const ok = await confirmModal({
        title: 'Descartar o rascunho atual?',
        text: 'Você já está escrevendo uma mensagem. Para começar outra, a atual é descartada.',
        okLabel: 'Descartar e continuar',
        danger: true,
      });
      if (!ok) return false;
      if (state.compose && state.compose.sending) return false;
    }
    if (state.compose) releaseJob(state.compose); // um agendado aberto neste editor volta a esperar (ou sai, se foi cancelado)
    resetCompose();
  }
  const sig = SIG();
  let text = preset.text;
  if (text == null) text = sig ? `\n\n${sig}` : '';
  else if (preset.mode === 'new' && sig) text = withSignature(text, sig);
  const rich = richSig();
  // Agendado reaberto (Editar, Cancelar envio, Desfazer): a assinatura, o Message-ID e os anexos são os dele
  const job = preset.job || null;
  state.compose = {
    // a versão da assinatura que este editor mostrou (o envio usa a mesma, mesmo que a conta tenha salvado outra)
    sigRev: job ? preset.sigRev || null : rich ? rich.rev : null,
    sigBlock: job && typeof preset.sigBlock === 'string' ? preset.sigBlock : sig,
    sigRemoved: false,
    // { id, sendAt, canceled }: este editor é de um agendado (canceled = "Cancelar envio"/Desfazer: um editor comum,
    // que ao ser descartado exclui o agendado; sem ele, fechar devolve o agendado como estava)
    job,
    mode: preset.mode || 'new',
    inReplyTo: preset.inReplyTo || null,
    references: preset.references || [],
    replyTo: preset.replyTo || null,
    forward: preset.forward || null,
    // A caixa (W5): replyTo e forward são pasta + UID desta caixa — a conta que muda de servidor, porta ou usuário com o
    // editor aberto os tira (composeBoxGone), e o envio confere de novo (composeMessage)
    boxEpoch: epoch,
    attachments: Array.isArray(preset.attachments) ? preset.attachments.filter((f) => f && typeof f.token === 'string').map((f) => ({ token: f.token, name: String(f.name || 'arquivo'), size: Number(f.size) || 0 })) : [],
    sending: false,
    minimized: false,
    initial: '',
    messageId: typeof preset.messageId === 'string' && preset.messageId ? preset.messageId : newMessageId(),
    jobTokens: job ? new Set((preset.attachments || []).map((f) => f && f.token).filter(Boolean)) : null,
    // reply/forward/new: o que o agendado reaberto era (título e regras dos modelos)
    jobKind: job && ['new', 'reply', 'forward'].includes(preset.jobKind) ? preset.jobKind : null,
    // um envio deste editor deu 'canceled' (ou é o agendado de um "Envio não confirmado"): pode ter saído — o próximo
    // Enviar ou Agendar pergunta antes (e o main só regrava o agendado com a resposta: anyway)
    uncertain: !!(job && preset.uncertain === true),
    failed: false, // o último envio falhou (título "Não enviada" no editor, mesmo minimizado)
    // Modelo inserido (1.6.0): os campos [entre colchetes] dele (Set) e como o editor ficou logo depois de inserir
    // (inserir outro sem ter mexido não pergunta "Substituir…")
    fields: null,
    inserted: null,
  };
  field('to').value = preset.to || '';
  field('cc').value = preset.cc || '';
  field('bcc').value = preset.bcc || '';
  field('subject').value = preset.subject || '';
  field('body').value = text;
  $('#cc-row').hidden = !field('cc').value;
  $('#bcc-row').hidden = !field('bcc').value;
  $('#show-cc').hidden = !$('#cc-row').hidden;
  $('#show-bcc').hidden = !$('#bcc-row').hidden;
  // O editor de um envio cancelado (Desfazer, Cancelar envio) começa "sujo": descartar pergunta (a mensagem some)
  state.compose.initial = job && job.canceled ? '' : composeSnapshot();
  setAddrError('');
  setComposeError('');
  setComposeBoxNote('');
  renderComposeFiles();
  composeBoxGone(); // a conta mudou com o "Descartar…" aberto: o editor já nasce sem o original, com o aviso
  renderComposeState();
  $('#compose-sig').classList.remove('open');
  renderComposeSig();
  renderFieldsHint();
  const box = composeEl();
  box.classList.remove('min');
  box.hidden = false;
  document.body.classList.add('composing');
  const body = field('body');
  body.setSelectionRange(0, 0);
  body.scrollTop = 0;
  const focus = preset.focus || (field('to').value ? 'body' : 'to');
  (focus === 'body' ? body : field(focus === 'subject' ? 'subject' : 'to')).focus();
  return true;
}

function resetCompose() {
  state.compose = null;
  for (const name of ['to', 'cc', 'bcc', 'subject', 'body']) field(name).value = '';
  const box = composeEl();
  box.hidden = true;
  box.classList.remove('min', 'max');
  document.body.classList.remove('composing');
  setAddrError('');
  setComposeError('');
  setComposeBoxNote('');
  renderComposeFiles();
  renderComposeState(); // devolve o "Escrever" e os campos editáveis
  renderComposeSig();
  renderFieldsHint();
}

function restoreCompose() {
  const box = composeEl();
  if (state.compose) state.compose.minimized = false;
  box.classList.remove('min');
}

async function discardCompose() {
  const c = state.compose;
  if (!c || c.sending) return;
  // Editor de um agendado (Editar): Descartar = "Excluir agendamento" (a mensagem não sai)
  if (c.job && !c.job.canceled) {
    const ok = await confirmModal({ title: 'Excluir este agendamento?', text: 'A mensagem não será enviada e sai de Agendados.', okLabel: 'Excluir agendamento', danger: true });
    if (!ok || state.compose !== c || c.sending) return;
    resetCompose();
    jobAction(c.job.id, 'delete').then((r) => r && toast('Mensagem agendada excluída'));
    return;
  }
  if (composeDirty()) {
    const ok = await confirmModal({ title: 'Descartar mensagem?', text: 'O que você escreveu e os anexos escolhidos serão perdidos.', okLabel: 'Descartar', danger: true });
    if (!ok || state.compose !== c || c.sending) return;
  }
  releaseJob(c);
  resetCompose();
}

/** Fechar (×) o editor: num agendado aberto com Editar, devolve o agendado como estava; nos outros, o mesmo que Descartar. */
async function closeCompose() {
  const c = state.compose;
  if (!c || c.sending) return;
  if (!(c.job && !c.job.canceled)) {
    discardCompose();
    return;
  }
  if (composeDirty()) {
    const ok = await confirmModal({ title: 'Descartar as alterações?', text: 'O agendamento continua como estava.', okLabel: 'Descartar alterações', danger: true });
    if (!ok || state.compose !== c || c.sending) return;
  }
  releaseJob(c);
  resetCompose();
}

function setAddrError(text) {
  const box = $('#addr-error');
  box.textContent = text;
  box.hidden = !text;
}
function setComposeError(text) {
  const box = $('#compose-error');
  box.textContent = text;
  box.hidden = !text;
}

/**
 * Aviso fixo do editor (W5) de que a conta mudou de caixa: fica até o editor fechar (o Enviar não o apaga, como apaga o
 * erro). Criado na primeira vez, antes dos anexos, com o visual do erro do editor.
 */
function setComposeBoxNote(text) {
  let box = document.getElementById('compose-box-note');
  if (!box) {
    if (!text) return;
    box = el('div', { id: 'compose-box-note', class: 'compose-error', role: 'alert' });
    $('#compose-files').before(box);
  }
  box.textContent = text;
  box.hidden = !text;
}

/**
 * A conta mudou de servidor, porta ou usuário (onBoxChanged; e o envio confere de novo): a resposta e o encaminhar do
 * editor apontam para pasta + UID da caixa de antes — na nova, a mesma UID é outra mensagem (os anexos de outra
 * mensagem iriam no e-mail; \Answered, em outra). Saem os dois (o chip "+ N anexos do original" some), com o aviso
 * fixo; In-Reply-To/References e o texto ficam como estão, e os anexos postos à mão também. O editor de um agendado
 * não tem forward (os anexos do original foram copiados ao agendar e estão nos anexos dele): perde só o replyTo.
 */
function composeBoxGone(c = state.compose) {
  if (!c || c.boxEpoch === state.boxEpoch) return;
  c.boxEpoch = state.boxEpoch;
  const forward = !!c.forward;
  const reply = !!c.replyTo;
  if (!forward && !reply) return;
  c.forward = null;
  c.replyTo = null;
  const lost = [forward ? 'os anexos do original não vão mais' : null, reply ? 'a mensagem respondida não vai ficar marcada como respondida' : null].filter(Boolean).join(' e ');
  if (state.compose === c) {
    renderComposeFiles();
    setComposeBoxNote(`A conta mudou de servidor ou de usuário: ${lost}.`);
  }
}

/** Marca os campos de endereço com algo inválido (no blur e ao enviar). */
function checkAddressField(name) {
  const input = field(name);
  const { invalid } = parseAddresses(input.value);
  input.classList.toggle('invalid', invalid.length > 0);
  input.setAttribute('aria-invalid', invalid.length ? 'true' : 'false');
  return invalid;
}
function checkAddresses() {
  const invalid = [...checkAddressField('to'), ...checkAddressField('cc'), ...checkAddressField('bcc')];
  setAddrError(invalid.length ? `Endereço inválido: ${invalid.slice(0, 3).join(', ')}${invalid.length > 3 ? '…' : ''}` : '');
  return invalid;
}

function renderComposeFiles() {
  const box = $('#compose-files');
  const c = state.compose;
  const chips = [];
  if (c && c.forward) {
    chips.push(el('span', { class: 'file-chip forward' }, [
      icon('clip'),
      el('span', { class: 'file-name', text: `+ ${plural(c.forward.count, 'anexo', 'anexos')} do original` }),
      el('button', { class: 'chip-x', type: 'button', title: 'Não encaminhar os anexos', 'aria-label': 'Não encaminhar os anexos', onclick: () => { c.forward = null; renderComposeFiles(); } }, [icon('close')]),
    ]));
  }
  if (c) {
    for (const file of c.attachments) {
      chips.push(el('span', { class: 'file-chip', 'data-token': file.token, title: file.name }, [
        icon('file'),
        el('span', { class: 'file-name', text: file.name }),
        el('span', { class: 'file-size', text: formatSize(file.size) }),
        el('button', {
          class: 'chip-x',
          type: 'button',
          title: 'Remover',
          'aria-label': `Remover ${file.name}`,
          onclick: () => {
            c.attachments = c.attachments.filter((f) => f.token !== file.token);
            renderComposeFiles();
          },
        }, [icon('close')]),
      ]));
    }
    const total = c.attachments.reduce((sum, f) => sum + (Number(f.size) || 0), 0);
    if (c.attachments.length > 1 || total > MAX_ATTACH) {
      chips.push(el('span', { class: `files-total${total > MAX_ATTACH ? ' over' : ''}`, text: `${formatSize(total)}${total > MAX_ATTACH ? ' — passa do limite de 25 MB' : ''}` }));
    }
  }
  box.replaceChildren(...chips);
  box.hidden = !chips.length;
}

function renderComposeState() {
  const c = state.compose;
  const sending = !!(c && c.sending);
  const failed = !!(c && !sending && (c.failed || c.uncertain));
  const send = $('#compose-send');
  send.disabled = sending;
  $('.lbl', send).textContent = sending ? 'Enviando…' : 'Enviar';
  setIcon($('.ico-slot', send), 'send');
  send.classList.toggle('busy', sending);
  for (const name of ['to', 'cc', 'bcc', 'subject', 'body']) field(name).readOnly = sending;
  $('#compose-attach').disabled = sending;
  $('#compose-templates').disabled = sending;
  $('#compose-discard').disabled = sending;
  $('#compose-close').disabled = sending;
  $('#compose-btn').disabled = sending;
  // Enviar mais tarde (1.6.0): o relógio; no editor de um agendado (Editar) vira Reagendar e Descartar vira Excluir
  const editingJob = !!(c && c.job && !c.job.canceled);
  const later = $('#compose-later');
  if (later) {
    later.disabled = sending;
    const keys = isMac() ? '⌘⇧Enter' : 'Ctrl+Shift+Enter';
    later.title = editingJob ? `Reagendar (${keys})` : `Enviar mais tarde (${keys})`;
    later.setAttribute('aria-label', editingJob ? 'Reagendar' : 'Enviar mais tarde');
  }
  const discard = $('#compose-discard');
  discard.title = editingJob ? 'Excluir agendamento' : 'Descartar';
  discard.setAttribute('aria-label', discard.title);
  // O título diz o que houve mesmo com o editor minimizado (só o cabeçalho aparece)
  const title = sending ? (c.scheduling ? 'Agendando…' : 'Enviando…') : c && c.uncertain ? 'Envio não confirmado' : c && c.failed ? 'Não enviada' : editingJob ? `Mensagem agendada · ${whenText(c.job.sendAt)}` : COMPOSE_TITLES[composeKind(c)] || COMPOSE_TITLES.new;
  $('#compose-title').textContent = title;
  const box = composeEl();
  box.classList.toggle('sending', sending);
  box.classList.toggle('failed', failed);
  for (const b of document.querySelectorAll('#compose-sig button')) b.disabled = sending;
}

async function attachFiles() {
  const c = state.compose;
  if (!c || c.sending) return;
  let files = [];
  try {
    files = await api.pickFiles();
  } catch {
    files = [];
  }
  if (state.compose !== c || !Array.isArray(files)) return;
  const extra = addAttachments(c, files);
  if (extra) toast(extraFilesText(extra), { error: true });
}

const MAX_FILES = 50; // o mesmo limite do main (service.js, MAX_ATTACHMENTS)
const extraFilesText = (n) => `No máximo ${MAX_FILES} anexos por mensagem: ${n === 1 ? '1 ficou' : `${n.toLocaleString('pt-BR')} ficaram`} de fora.`;
/** Põe os arquivos ({ token, name, size } do main) no editor, os últimos à vista. → quantos não couberam no limite. */
function addAttachments(c, files) {
  const have = new Set(c.attachments.map((f) => f.token));
  const fresh = files.filter((f) => f && typeof f.token === 'string' && !have.has(f.token));
  const room = Math.max(0, MAX_FILES - c.attachments.length);
  for (const file of fresh.slice(0, room)) c.attachments.push({ token: file.token, name: String(file.name || 'arquivo'), size: Number(file.size) || 0 });
  renderComposeFiles();
  setComposeError('');
  const box = $('#compose-files');
  box.scrollTop = box.scrollHeight;
  return Math.max(0, fresh.length - room);
}

// ---------- arquivos arrastados do computador (1.9) ----------
// Arrastar um arquivo do Finder, do Explorer… para a tela de e-mail: com o editor aberto (também minimizado) ele entra
// como anexo, solto em qualquer lugar; sem editor, abre uma mensagem nova já com ele. A tela não vê caminho nenhum: o
// preload acha o do arquivo solto (webUtils) e o main devolve o token, como no clipe.

// Com o ponteiro fora da tela os iframes não recebem o mouse (body.pointer-away): o arrasto que entrasse direto no corpo
// do e-mail (outro processo, sem scripts) nunca chegaria aqui. Quem sabe da saída é o main (pointer-watch.js, evento
// 'pointer'); o primeiro sinal do mouse aqui dentro devolve.
let pointerAway = false;
let lastFileDrag = -Infinity;
let touchLast = false; // a última entrada vista aqui foi o dedo
function setPointerAway(on) {
  if (pointerAway === on) return;
  pointerAway = on;
  document.body.classList.toggle('pointer-away', on);
}
function onPointerInside(event) {
  // Durante um arrasto de arquivo a página não recebe movimento nem clique: um deles diz que o arrasto acabou, mesmo sem
  // o aviso. A rolagem pode vir no meio
  if (dropZone && (event.type === 'wheel' || event.type === 'touchstart')) return;
  hideDropZone();
  setPointerAway(false);
}
function onPointerEvent(d) {
  if (!d || typeof d.away !== 'boolean') return;
  if (!d.away && (dropZone || performance.now() - lastFileDrag < 1000)) return; // um arrasto está passando agora
  // Tela de toque com o Palette na frente: o dedo chega sem aviso, e o primeiro toque no texto não pode se perder. Para
  // quem está com o mouse fica como estava (a janela pode ter vindo para a frente no meio de um arrasto)
  if (d.away && d.focused === true && navigator.maxTouchPoints > 0) {
    if (touchLast) setPointerAway(false);
    return;
  }
  setPointerAway(d.away);
}

/** O arrasto traz arquivos de fora? Uma imagem arrastada do próprio e-mail também diz "Files", mas leva o HTML junto e o ponteiro nunca saiu daqui. */
function isFileDrag(event) {
  const types = event.dataTransfer ? Array.from(event.dataTransfer.types || []) : [];
  if (!types.includes('Files') || types.includes(DRAG_TYPE)) return false;
  return !types.includes('text/html') || pointerAway;
}
/** O que soltar aqui faz agora: new (abre o editor), attach (anexa no que está aberto), sending ou blocked (não aceita). */
function dropMode() {
  if (state.modal) return 'blocked';
  if (!state.compose) return 'new';
  return state.compose.sending ? 'sending' : 'attach';
}

let dropZone = null; // o que a área mostra agora (modo e quantos arquivos), ou null
function hideDropZone() {
  if (!dropZone) return;
  dropZone = null;
  $('#drop-zone').hidden = true;
}
function showDropZone(mode, count) {
  if (mode === 'blocked') {
    hideDropZone();
    return;
  }
  const key = `${mode}:${count}`;
  if (dropZone === key) return;
  closeMenu({ restore: false });
  dropZone = key;
  const zone = $('#drop-zone');
  const minimized = composeEl().classList.contains('min');
  const [title, note] =
    mode === 'sending'
      ? ['Aguarde o envio terminar', 'Depois, arraste de novo.']
      : mode === 'attach'
        ? ['Solte para anexar', minimized ? 'Vai na mensagem que você está escrevendo.' : count > 1 ? `${count.toLocaleString('pt-BR')} arquivos nesta mensagem` : '']
        : ['Solte para escrever um e-mail', count > 1 ? `Com os ${count.toLocaleString('pt-BR')} arquivos anexados` : 'Com este arquivo anexado'];
  zone.dataset.mode = mode;
  setIcon($('.ico-slot', zone), mode === 'sending' ? 'clock' : 'clip');
  $('b', zone).textContent = title;
  $('.drop-note', zone).textContent = note;
  $('.drop-note', zone).hidden = !note;
  // Com o editor à vista a moldura fica em cima dele; senão, na tela toda. Soltar vale em qualquer lugar
  const frame = $('.drop-frame', zone);
  const over = mode !== 'new' && !minimized ? composeEl().getBoundingClientRect() : null;
  frame.style.inset = over ? `${over.top}px ${window.innerWidth - over.right}px ${window.innerHeight - over.bottom}px ${over.left}px` : '';
  zone.hidden = false;
}

/** dragenter e dragover com arquivos: mostra a área e diz ao sistema se pode soltar. → false: não é um arrasto de arquivos. */
function onFileDrag(event) {
  if (!isFileDrag(event)) return false;
  event.preventDefault();
  lastFileDrag = performance.now();
  setPointerAway(true); // até o arrasto acabar, o corpo do e-mail não fica com ele
  const mode = dropMode();
  const allowed = String(event.dataTransfer.effectAllowed || '');
  // Só cópia (ou atalho, para quem só oferece isso): com "mover", o programa de origem apagaria o arquivo
  const effect = /copy|all|uninitialized/i.test(allowed) ? 'copy' : /link/i.test(allowed) ? 'link' : 'none';
  event.dataTransfer.dropEffect = mode === 'new' || mode === 'attach' ? effect : 'none';
  showDropZone(mode, Array.from(event.dataTransfer.items || []).filter((item) => item.kind === 'file').length);
  return true;
}
function onFileDrop(event) {
  if (!isFileDrag(event)) return;
  event.preventDefault();
  const mode = dropMode();
  hideDropZone();
  const files = Array.from(event.dataTransfer.files || []); // só existem durante o evento
  if (files.length && (mode === 'new' || mode === 'attach')) dropFiles(files);
}

/** Por que alguns dos arquivos soltos não entraram (nomes entre aspas; mais de um = a contagem). */
function droppedProblems(r) {
  const names = (list) => (Array.isArray(list) ? list.filter((n) => typeof n === 'string') : []);
  const out = [];
  const say = (list, one, many) => {
    if (list.length === 1) out.push(['“', el('bdi', { text: list[0] }), `” ${one}`]);
    else if (list.length) out.push([`${list.length.toLocaleString('pt-BR')} ${many}`]);
  };
  say(names(r.folders), 'é uma pasta: compacte em .zip para anexar.', 'pastas ficaram de fora: compacte em .zip para anexar.');
  say(names(r.large), 'passa do limite de 25 MB.', 'arquivos passam do limite de 25 MB.');
  say(names(r.failed), 'não pôde ser lido.', 'arquivos não puderam ser lidos.');
  return out;
}

async function dropFiles(files) {
  const c = state.compose;
  let r = null;
  try {
    // Sem editor, a janela vem para a frente: falta escrever para quem vai. Com ele, quem arrasta segue no outro programa
    r = await api.dropFiles(files, { focus: !c });
  } catch {
    r = null;
  }
  if (!r || !Array.isArray(r.files)) {
    toast('Não foi possível anexar o que você arrastou.', { error: true });
    return;
  }
  const problems = droppedProblems(r);
  if (r.files.length) {
    const now = state.compose;
    const left = r.files.length === 1 ? 'O arquivo não foi anexado' : `Os ${r.files.length.toLocaleString('pt-BR')} arquivos não foram anexados`;
    let extra = Number.isInteger(r.extra) && r.extra > 0 ? r.extra : 0;
    // O que mudou enquanto os arquivos eram lidos (um disco de rede pode demorar): nada entra numa mensagem que já saiu,
    // nem em outra que a pessoa abriu nesse meio (a que um arrasto anterior abriu, sim)
    if ((c && now !== c) || (now && now.sending)) problems.unshift([`${left}: a mensagem foi enviada ou fechada antes.`]);
    else if (!c && now && !now.fromDrop) problems.unshift([`${left}: você abriu outra mensagem antes. Arraste de novo para anexar nela.`]);
    else if (now) {
      restoreCompose();
      extra += addAttachments(now, r.files);
      if (extra) problems.push([extraFilesText(extra)]);
    } else if (!closeModalIfClean()) problems.unshift([`${left}: feche esta janela e arraste de novo.`]);
    else {
      if (!(await openCompose({ mode: 'new', attachments: r.files }))) return;
      if (state.compose) state.compose.fromDrop = true;
      if (extra) problems.push([extraFilesText(extra)]);
    }
  }
  if (problems.length) toast(problems.flatMap((text, i) => (i ? [' ', ...text] : text)), { error: true });
}

function wireFileDrop() {
  for (const type of ['pointerdown', 'pointermove']) window.addEventListener(type, (event) => { touchLast = event.pointerType === 'touch'; }, { capture: true, passive: true });
  for (const type of ['mousemove', 'mousedown', 'wheel', 'touchstart']) document.addEventListener(type, onPointerInside, { capture: true, passive: true });
  document.addEventListener('dragenter', onFileDrag);
  document.addEventListener('dragover', (event) => {
    if (onFileDrag(event)) event.paletteDrop = true;
  }, true);
  document.addEventListener('dragleave', (event) => {
    if (!event.relatedTarget) hideDropZone(); // saiu da tela, ou desistiu (Esc)
  });
  document.addEventListener('drop', onFileDrop, true);
}

/** Endereços, quantidade e anexos do editor, conferidos (Enviar e Enviar mais tarde) → { to, cc, bcc } | null. */
function composeRecipients(c) {
  const invalid = checkAddresses();
  if (invalid.length) {
    const bad = ['to', 'cc', 'bcc'].find((name) => field(name).classList.contains('invalid'));
    if (bad) field(bad).focus();
    return null;
  }
  const to = parseAddresses(field('to').value).list;
  const cc = parseAddresses(field('cc').value).list;
  const bcc = parseAddresses(field('bcc').value).list;
  const count = to.length + cc.length + bcc.length;
  if (!count) {
    setAddrError('Coloque pelo menos um destinatário.');
    field('to').focus();
    return null;
  }
  if (count > 100) {
    setAddrError('No máximo 100 destinatários por mensagem.');
    return null;
  }
  const total = c.attachments.reduce((sum, f) => sum + (Number(f.size) || 0), 0);
  if (total > MAX_ATTACH) {
    setComposeError('Os anexos passam do limite de 25 MB. Remova algum ou envie por um link de compartilhamento.');
    return null;
  }
  return { to, cc, bcc };
}

/** A mensagem do editor como vai ao main (Enviar e Enviar mais tarde). */
function composeMessage(c, { to, cc, bcc, subject }) {
  // A caixa mudou desde que o editor abriu e o onBoxChanged não passou por ele: o original não vai (W5)
  composeBoxGone(c);
  return {
    to,
    cc,
    bcc,
    subject,
    text: field('body').value.replace(/\r\n?/g, '\n'),
    inReplyTo: c.inReplyTo,
    references: c.references,
    attachments: c.attachments.map((f) => ({ token: f.token })),
    forward: c.forward ? { folder: c.forward.folder, uid: c.forward.uid } : null,
    replyTo: c.replyTo,
    messageId: c.messageId,
  };
}

/**
 * O aviso de um envio que saiu (Enviar, o Enviar do editor de um agendado, "Enviar agora"): repetido, os destinatários
 * que o servidor recusou na entrega (não vem devolução depois) e a assinatura que não foi — os dois juntos, se for o caso.
 */
function sentNotice(result) {
  const rejected = result && Array.isArray(result.rejected) ? result.rejected.filter((a) => typeof a === 'string' && a) : [];
  const skipped = !!(result && result.signature === 'skipped');
  if (result && result.duplicate) {
    toast('Esta mensagem já tinha sido enviada — não foi enviada de novo.');
    return;
  }
  const parts = [];
  if (rejected.length) {
    const shown = rejected.slice(0, 5).join(', ');
    const more = rejected.length > 5 ? ` e mais ${rejected.length - 5}` : '';
    parts.push(`Enviada, mas o servidor recusou: ${shown}${more}. Confira os endereços.`);
  }
  if (skipped) parts.push(rejected.length ? 'A imagem da assinatura também não foi: abra Nome e assinatura e salve de novo.' : 'Enviada sem a imagem da assinatura. Abra Nome e assinatura e salve de novo.');
  if (parts.length) toast(parts.join(' '), { error: true, sticky: true });
  else toast('Mensagem enviada');
}

async function sendCompose() {
  const c = state.compose;
  if (!c || c.sending) return;
  restoreCompose();
  setComposeError('');
  const rcpt = composeRecipients(c);
  if (!rcpt) return;
  const { to, cc, bcc } = rcpt;
  // Campos do modelo ainda [entre colchetes]: pergunta antes (o "Voltar e preencher" seleciona o primeiro)
  if (!(await confirmFields(c))) return;
  const subject = field('subject').value.replace(/[\r\n]+/g, ' ').trim();
  if (c.uncertain) {
    // O envio anterior deste editor não foi confirmado. Vai com o mesmo Message-ID: se ele chegou a sair, o motor
    // reconhece e não manda de novo; se o motor reiniciou no meio, não tem como saber — por isso a pergunta.
    const ok = await confirmModal({ title: 'Enviar de novo?', text: 'O envio anterior pode ter chegado ao destinatário.', okLabel: 'Enviar de novo' });
    if (!ok || state.compose !== c || c.sending) return;
  } else if (!subject) {
    const ok = await confirmModal({ title: 'Enviar sem assunto?', text: 'A mensagem não tem assunto. Muitas pessoas ignoram e-mails assim.', okLabel: 'Enviar mesmo assim' });
    if (!ok || state.compose !== c || c.sending) {
      if (state.compose === c && !c.sending) field('subject').focus();
      return;
    }
  }
  c.sending = true;
  c.failed = false;
  renderComposeState();
  const message = composeMessage(c, { to, cc, bcc, subject });
  // Editor de um agendado: o Enviar manda já pelo agendador (os anexos estão na pasta do agendado, que sai junto)
  if (c.job) {
    sendJobNow(c, message);
    return;
  }
  let result = null;
  try {
    result = await call('send', { message, sigRev: c.sigRev });
  } catch (err) {
    c.sending = false;
    const uncertain = err.code === 'canceled';
    // 'canceled' = não deu para saber se saiu (tempo esgotado, motor reiniciado, o mesmo envio ainda em curso)
    const text = uncertain ? 'Não deu para confirmar o envio — a mensagem pode ter saído. Confira em Enviados antes de enviar de novo.' : err.message || 'Não foi possível enviar.';
    if (uncertain) c.uncertain = true;
    else c.failed = true;
    if (state.compose !== c) {
      // outro editor na tela (não deveria acontecer: abrir outro é barrado durante o envio) — avisa mesmo assim
      toast(uncertain ? text : `A mensagem "${subject || '(sem assunto)'}" não foi enviada: ${text}`, { error: true });
      return;
    }
    const wasMin = composeEl().classList.contains('min') || c.minimized;
    renderComposeState();
    restoreCompose(); // o erro fica dentro do editor: minimizado, ninguém veria
    setComposeError(text);
    if (wasMin) {
      if (uncertain) toast(text, { error: true });
      else toastError('Mensagem não enviada', err);
    }
    return;
  }
  c.sending = false;
  const answered = c.replyTo;
  if (state.compose === c) resetCompose();
  sentNotice(result);
  if (answered && answered.folder === openPath()) {
    const row = findMessage(answered.uid);
    if (row) row.answered = true;
    if (state.message && state.message.uid === answered.uid && state.openFolder === answered.folder) state.message.answered = true;
    renderList();
  }
  if (special() === 'sent') scheduleListRefresh();
  scheduleFolders();
}

// ---------- enviar mais tarde (1.6.0) ----------
// O relógio do editor (⌘⇧Enter) agenda: a mensagem vai ao main (schedule, com os mesmos limites do Enviar), que guarda
// uma cópia (anexos e a assinatura que o editor mostrou) e a envia na hora, com o Palette aberto. "Agendados" é uma
// visão da lista ({ kind: 'scheduled' }), nunca um caminho do servidor (uma pasta pode se chamar "Agendados"): fica no
// painel depois de Enviados enquanto houver algum, não é destino de mover nem de arrastar, sem busca nem filtros.
// Editar, Cancelar envio e Desfazer reabrem o agendado no editor (o main dá tokens novos para os anexos dele e o
// Message-ID dele); fechar o editor de um Editar devolve o agendado como estava. Textos da mensagem só por textContent.

const SCHED_MIN = 2 * 60 * 1000;
const SCHED_MAX = 365 * 24 * 60 * 60 * 1000;
const schedMin = () => (state.info && Number.isFinite(state.info.scheduleMinMs) && state.info.scheduleMinMs >= 0 ? state.info.scheduleMinMs : SCHED_MIN);
const WHEN_FMT = new Intl.DateTimeFormat('pt-BR', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const WHEN_FMT_YEAR = new Intl.DateTimeFormat('pt-BR', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const MONTH_FMT = new Intl.DateTimeFormat('pt-BR', { month: 'long', year: 'numeric' });
const DAY_LABEL = new Intl.DateTimeFormat('pt-BR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
/** "ter., 9 de dez., 08:00" (com o ano quando não é o atual). */
function whenText(ms) {
  if (!Number.isFinite(ms)) return '';
  const d = new Date(ms);
  return (d.getFullYear() === new Date().getFullYear() ? WHEN_FMT : WHEN_FMT_YEAR).format(d);
}
/** "10:15" hoje; "10 de dez., 10:15" noutro dia. */
const atText = (ms) => {
  const d = new Date(ms);
  return d.toDateString() === new Date().toDateString() ? DATE_TIME.format(d) : `${DATE_DAY.format(d)}, ${DATE_TIME.format(d)}`;
};
const pad2 = (n) => String(n).padStart(2, '0');
const dateFieldText = (d) => `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}/${d.getFullYear()}`;
const timeFieldText = (d) => `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
function timeZoneName() {
  try {
    const part = new Intl.DateTimeFormat('pt-BR', { timeZoneName: 'long' }).formatToParts(new Date()).find((p) => p.type === 'timeZoneName');
    return part ? part.value : '';
  } catch {
    return '';
  }
}

/** Sugestões: amanhã 08:00 e 13:00; segunda 08:00 (some quando amanhã é segunda; na segunda, "Próxima segunda"). */
function schedulePresets(now = new Date()) {
  const at = (days, hour) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, hour, 0);
  const list = [
    { id: 'morning', label: 'Amanhã de manhã', date: at(1, 8) },
    { id: 'afternoon', label: 'Amanhã à tarde', date: at(1, 13) },
  ];
  const dow = now.getDay();
  if ((dow + 1) % 7 !== 1) list.push({ id: 'monday', label: dow === 1 ? 'Próxima segunda' : 'Segunda de manhã', date: at((1 - dow + 7) % 7 || 7, 8) });
  return list;
}

/**
 * Data e hora digitadas (dd/mm/aaaa e hh:mm) → { ms, date, corrected } na hora local (new Date(a, m, d, h, min)), ou
 * { error, field }. corrected = o horário não existe nesse dia (começo do horário de verão) e o relógio o empurrou.
 */
function parseScheduleFields(dateText, timeText) {
  const dm = /^\s*(\d{1,2})\/(\d{1,2})\/(\d{4})\s*$/.exec(String(dateText || ''));
  const bad = { error: 'Data inválida. Use dd/mm/aaaa.', field: 'date' };
  if (!dm) return bad;
  const [d, m, y] = [Number(dm[1]), Number(dm[2]), Number(dm[3])];
  const probe = new Date(y, m - 1, d, 12, 0);
  if (m < 1 || m > 12 || d < 1 || probe.getFullYear() !== y || probe.getMonth() !== m - 1 || probe.getDate() !== d) return bad;
  const tm = /^\s*(\d{1,2})[:h](\d{2})\s*$/i.exec(String(timeText || ''));
  if (!tm || Number(tm[1]) > 23 || Number(tm[2]) > 59) return { error: 'Hora inválida. Use hh:mm.', field: 'time' };
  const [h, min] = [Number(tm[1]), Number(tm[2])];
  const date = new Date(y, m - 1, d, h, min);
  return { ms: date.getTime(), date, corrected: date.getHours() !== h || date.getMinutes() !== min || date.getDate() !== d };
}
/** O horário escolhido serve? → texto do erro ou null. */
function scheduleTimeError(ms) {
  const now = Date.now();
  if (!Number.isFinite(ms) || ms < now + schedMin()) return 'Escolha um horário daqui a pelo menos 2 minutos.';
  if (ms > now + SCHED_MAX) return 'No máximo 1 ano à frente.';
  return null;
}

/**
 * "Enviar mais tarde" / "Reagendar envio": sugestões e "Escolher data e hora" (calendário próprio 7×6, campos dd/mm/aaaa
 * e hh:mm — ↑/↓ mudam 5 minutos na hora e 1 dia na data —, a hora local e o fuso por extenso). → Promise do horário
 * (ms) ou null (Cancelar, Esc, clique fora).
 */
function pickScheduleTime({ title = 'Enviar mais tarde', okLabel = 'Agendar envio', initial = null } = {}) {
  return new Promise((resolve) => {
    const presets = schedulePresets();
    const custom0 = Number.isFinite(initial) ? new Date(initial) : null;
    const start = custom0 && initial > Date.now() + schedMin() ? custom0 : presets[0].date;
    const ps = { choice: custom0 ? 'custom' : presets[0].id, month: new Date(start.getFullYear(), start.getMonth(), 1), focusDay: null };
    const input = (id, placeholder, max, label) => el('input', { id, class: 'input slim', type: 'text', inputmode: 'numeric', autocomplete: 'off', spellcheck: 'false', maxlength: max, placeholder, 'aria-label': label });
    const dateInput = input('sched-date', 'dd/mm/aaaa', '10', 'Data (dd/mm/aaaa)');
    const timeInput = input('sched-time', 'hh:mm', '5', 'Hora (hh:mm)');
    timeInput.title = '↑ ↓ mudam 5 minutos';
    dateInput.title = '↑ ↓ mudam 1 dia';
    dateInput.value = dateFieldText(start);
    timeInput.value = timeFieldText(start);
    const error = el('p', { id: 'sched-error', class: 'modal-error', role: 'alert', hidden: true });
    const whenLine = el('p', { id: 'sched-when', class: 'modal-hint sched-when', 'aria-live': 'polite' });
    const grid = el('div', { class: 'sched-days', role: 'grid', 'aria-label': 'Calendário' });
    const monthLabel = el('b', { class: 'sched-month', 'aria-live': 'polite' });
    const tz = timeZoneName();
    const custom = el('div', { id: 'sched-custom', class: 'sched-custom', hidden: ps.choice !== 'custom' }, [
      el('div', { class: 'sched-cal' }, [
        el('div', { class: 'sched-cal-head' }, [
          el('button', { id: 'sched-prev', class: 'icon-btn small', type: 'button', title: 'Mês anterior', 'aria-label': 'Mês anterior', onclick: () => shiftMonth(-1) }, [icon('chevLeft')]),
          monthLabel,
          el('button', { id: 'sched-next', class: 'icon-btn small', type: 'button', title: 'Próximo mês', 'aria-label': 'Próximo mês', onclick: () => shiftMonth(1) }, [icon('chevRight')]),
        ]),
        el('div', { class: 'sched-dow', 'aria-hidden': 'true' }, ['D', 'S', 'T', 'Q', 'Q', 'S', 'S'].map((t) => el('span', { text: t }))),
        grid,
      ]),
      el('div', { class: 'sched-fields' }, [
        el('label', { class: 'field' }, [el('span', { text: 'Data' }), dateInput]),
        el('label', { class: 'field' }, [el('span', { text: 'Hora' }), timeInput]),
        whenLine,
        tz ? el('p', { id: 'sched-tz', class: 'modal-hint', text: `Fuso: ${tz}` }) : null,
      ]),
    ]);
    const presetButtons = presets.map((p) => el('button', { class: 'sched-preset', type: 'button', 'data-preset': p.id, onclick: () => choose(p.id) }, [
      el('span', { class: 'lbl', text: p.label }),
      el('span', { class: 'when', text: whenText(p.date.getTime()) }),
    ]));
    const customButton = el('button', { id: 'sched-custom-btn', class: 'sched-preset', type: 'button', 'data-preset': 'custom', 'aria-controls': 'sched-custom', onclick: () => choose('custom', { focus: true }) }, [
      el('span', { class: 'lbl', text: 'Escolher data e hora' }),
      icon('clock'),
    ]);
    const card = el('div', { class: 'modal wide sched-modal', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'modal-title' }, [
      el('h2', { id: 'modal-title', text: title }),
      el('div', { class: 'sched-presets', role: 'group', 'aria-label': 'Quando enviar' }, [...presetButtons, customButton]),
      custom,
      el('p', { class: 'notice sched-notice' }, [icon('clock'), el('span', { text: 'O Palette precisa estar aberto nesse horário (pode estar minimizado ou na bandeja). Se estiver fechado ou o computador dormindo, a mensagem sai assim que o Palette abrir.' })]),
      error,
      el('div', { class: 'modal-actions' }, [
        el('button', { id: 'sched-cancel', class: 'btn ghost', type: 'button', text: 'Cancelar', onclick: () => closeModal(null) }),
        el('button', { id: 'sched-ok', class: 'btn primary', type: 'button', text: okLabel, onclick: () => commit() }),
      ]),
    ]);

    const showError = (text, focus) => {
      error.textContent = text;
      error.hidden = !text;
      if (focus) focus.focus();
    };
    const fieldDate = () => {
      const r = parseScheduleFields(dateInput.value, '12:00');
      return r.error ? null : new Date(r.date.getFullYear(), r.date.getMonth(), r.date.getDate());
    };
    function updateWhen() {
      if (ps.choice !== 'custom') {
        whenLine.textContent = '';
        return;
      }
      const r = parseScheduleFields(dateInput.value, timeInput.value);
      if (r.error) whenLine.textContent = '';
      else whenLine.textContent = r.corrected ? `Esse horário não existe nesse dia (mudança de horário): sai ${whenText(r.ms)}.` : `Sai ${whenText(r.ms)}.`;
    }
    /** Os dias que dá para escolher: de hoje até 1 ano à frente. */
    function dayBounds() {
      const today = new Date();
      const maxAt = new Date(Date.now() + SCHED_MAX);
      return { today, min: new Date(today.getFullYear(), today.getMonth(), today.getDate()), max: new Date(maxAt.getFullYear(), maxAt.getMonth(), maxAt.getDate()) };
    }
    function renderCal() {
      const first = ps.month;
      // "Dezembro de 2026": maiúscula só no mês (o capitalize do CSS punha "De")
      monthLabel.textContent = MONTH_FMT.format(first).replace(/^\p{Ll}/u, (ch) => ch.toUpperCase());
      const { today, min, max } = dayBounds();
      const selected = fieldDate();
      const startDay = new Date(first.getFullYear(), first.getMonth(), 1 - first.getDay());
      const focusDay = ps.focusDay && ps.focusDay.getMonth() === first.getMonth() ? ps.focusDay : selected && selected.getMonth() === first.getMonth() && selected.getFullYear() === first.getFullYear() ? selected : sameDay(new Date(first.getFullYear(), first.getMonth(), today.getDate()), today) ? min : first;
      const weeks = [];
      for (let w = 0; w < 6; w++) {
        const cells = [];
        for (let i = 0; i < 7; i++) {
          const day = new Date(startDay.getFullYear(), startDay.getMonth(), startDay.getDate() + w * 7 + i);
          const off = day < min || day > max;
          const button = el('button', {
            class: `sched-day${day.getMonth() !== first.getMonth() ? ' out' : ''}${sameDay(day, today) ? ' today' : ''}`,
            type: 'button',
            role: 'gridcell',
            'data-day': `${day.getFullYear()}-${day.getMonth() + 1}-${day.getDate()}`,
            'aria-label': DAY_LABEL.format(day),
            'aria-selected': selected && sameDay(day, selected) ? 'true' : 'false',
            tabindex: sameDay(day, focusDay) ? '0' : '-1',
            disabled: off,
            text: String(day.getDate()),
          });
          button.addEventListener('click', () => pickDay(day));
          button.addEventListener('keydown', (event) => dayKey(event, day));
          cells.push(button);
        }
        weeks.push(el('div', { class: 'sched-week', role: 'row' }, cells));
      }
      grid.replaceChildren(...weeks);
    }
    function shiftMonth(delta) {
      ps.month = new Date(ps.month.getFullYear(), ps.month.getMonth() + delta, 1);
      ps.focusDay = null;
      renderCal();
    }
    function pickDay(day) {
      dateInput.value = dateFieldText(day);
      ps.focusDay = day;
      choose('custom');
      const button = grid.querySelector(`[data-day="${day.getFullYear()}-${day.getMonth() + 1}-${day.getDate()}"]`);
      if (button) button.focus();
    }
    function dayKey(event, day) {
      const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[event.key];
      let next = null;
      if (step) next = new Date(day.getFullYear(), day.getMonth(), day.getDate() + step);
      else if (event.key === 'PageUp' || event.key === 'PageDown') {
        // o mesmo dia no mês anterior/seguinte, preso ao último dia dele (31/03 → 28/02, nunca 03/03)
        const month = new Date(day.getFullYear(), day.getMonth() + (event.key === 'PageUp' ? -1 : 1), 1);
        const last = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
        next = new Date(month.getFullYear(), month.getMonth(), Math.min(day.getDate(), last));
      }
      if (!next) return;
      event.preventDefault();
      event.stopPropagation();
      // Dia desligado (antes de hoje, depois de 1 ano): o foco fica no permitido mais perto (um botão desligado perdia o
      // foco para o documento, e o Tab saía do modal)
      const { min, max } = dayBounds();
      if (next < min) next = min;
      else if (next > max) next = max;
      if (sameDay(next, day)) return;
      ps.focusDay = next;
      if (next.getMonth() !== ps.month.getMonth() || next.getFullYear() !== ps.month.getFullYear()) ps.month = new Date(next.getFullYear(), next.getMonth(), 1);
      renderCal();
      const button = grid.querySelector(`[data-day="${next.getFullYear()}-${next.getMonth() + 1}-${next.getDate()}"]`);
      if (button) {
        button.tabIndex = 0;
        button.focus();
      }
    }
    function choose(id, { focus = false } = {}) {
      const preset = presets.find((p) => p.id === id);
      ps.choice = id;
      if (preset) {
        dateInput.value = dateFieldText(preset.date);
        timeInput.value = timeFieldText(preset.date);
        ps.month = new Date(preset.date.getFullYear(), preset.date.getMonth(), 1);
      }
      for (const b of presetButtons) b.setAttribute('aria-pressed', b.dataset.preset === id ? 'true' : 'false');
      customButton.setAttribute('aria-expanded', id === 'custom' ? 'true' : 'false');
      customButton.setAttribute('aria-pressed', id === 'custom' ? 'true' : 'false');
      custom.hidden = id !== 'custom';
      showError('');
      if (id === 'custom') renderCal();
      updateWhen();
      if (focus && id === 'custom') dateInput.focus();
    }
    /** ↑/↓: 5 minutos na hora (arredonda para o múltiplo de 5) e 1 dia na data; a data acompanha a virada do dia. */
    function stepField(which, up) {
      const r = parseScheduleFields(dateInput.value, timeInput.value);
      const base = r.error ? parseScheduleFields(dateInput.value, '08:00') : r;
      const now = new Date();
      const d = base.error ? new Date(now.getFullYear(), now.getMonth(), now.getDate(), now.getHours(), now.getMinutes()) : base.date;
      let next;
      if (which === 'time') {
        const total = d.getHours() * 60 + d.getMinutes();
        const minutes = up ? Math.floor(total / 5) * 5 + 5 : Math.ceil(total / 5) * 5 - 5;
        next = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, minutes);
        // Pela hora local, um horário que não existe (o salto do horário de verão) anda para a frente: ↓ ficava preso na
        // hora seguinte. Nesse caso o passo é de 5 minutos de verdade (03:00 → 01:55)
        if (up ? next.getTime() <= d.getTime() : next.getTime() >= d.getTime()) {
          const m = d.getMinutes() % 5;
          next = new Date(d.getTime() + (up ? (5 - m) * 60000 : -(m || 5) * 60000));
        }
      } else next = new Date(d.getFullYear(), d.getMonth(), d.getDate() + (up ? 1 : -1), d.getHours(), d.getMinutes());
      dateInput.value = dateFieldText(next);
      timeInput.value = timeFieldText(next);
      ps.month = new Date(next.getFullYear(), next.getMonth(), 1);
      choose('custom');
    }
    for (const [node, which] of [[dateInput, 'date'], [timeInput, 'time']]) {
      node.addEventListener('input', () => {
        if (ps.choice !== 'custom') {
          ps.choice = 'custom';
          for (const b of presetButtons) b.setAttribute('aria-pressed', 'false');
          customButton.setAttribute('aria-pressed', 'true');
        }
        showError('');
        const day = fieldDate();
        if (day && which === 'date') ps.month = new Date(day.getFullYear(), day.getMonth(), 1);
        renderCal();
        updateWhen();
      });
      node.addEventListener('keydown', (event) => {
        if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
          event.preventDefault();
          stepField(which, event.key === 'ArrowUp');
        } else if (event.key === 'Enter') {
          event.preventDefault();
          commit();
        }
      });
    }
    function commit() {
      let at;
      if (ps.choice !== 'custom') at = presets.find((p) => p.id === ps.choice).date.getTime();
      else {
        const r = parseScheduleFields(dateInput.value, timeInput.value);
        if (r.error) {
          showError(r.error, r.field === 'date' ? dateInput : timeInput);
          return;
        }
        at = r.ms;
      }
      const problem = scheduleTimeError(at);
      if (problem) {
        if (ps.choice !== 'custom') choose('custom');
        showError(problem, timeInput);
        return;
      }
      closeModal(at);
    }
    choose(ps.choice);
    showModal('schedule', card, { resolve: (value) => resolve(Number.isFinite(value) ? value : null), initialFocus: ps.choice === 'custom' ? '#sched-date' : `[data-preset="${ps.choice}"]` });
  });
}

/** Ação num agendado (main) → o valor, ou null com o erro num aviso. */
async function jobAction(id, action, extra = {}) {
  try {
    return await call('scheduledAction', { id, action, ...extra });
  } catch (err) {
    toast(err.code === 'not-found' ? 'Esta mensagem agendada não existe mais (talvez já tenha saído).' : err.message || 'Não foi possível concluir.', { error: true });
    return null;
  }
}

/** O editor de um agendado fechou sem agendar nem enviar: Editar = o agendado volta como estava; Cancelar envio = sai. */
function releaseJob(c) {
  if (!c || !c.job || c.jobReleased) return;
  c.jobReleased = true;
  jobAction(c.job.id, c.job.canceled ? 'delete' : 'restore').then(() => refreshScheduledSoon());
}

/** Agendar o que está no editor (relógio, ⌘⇧Enter; no editor de um agendado, Reagendar). */
async function scheduleCompose() {
  const c = state.compose;
  if (!c || c.sending) return;
  restoreCompose();
  setComposeError('');
  const rcpt = composeRecipients(c);
  if (!rcpt) return;
  if (!(await confirmFields(c, 'Agendar mesmo assim'))) return;
  const subject = field('subject').value.replace(/[\r\n]+/g, ' ').trim();
  if (c.uncertain) {
    const ok = await confirmModal({ title: 'Agendar mesmo assim?', text: 'O envio anterior desta mensagem pode ter chegado ao destinatário.', okLabel: 'Agendar mesmo assim' });
    if (!ok || state.compose !== c || c.sending) return;
  } else if (!subject) {
    const ok = await confirmModal({ title: 'Agendar sem assunto?', text: 'A mensagem não tem assunto. Muitas pessoas ignoram e-mails assim.', okLabel: 'Agendar mesmo assim' });
    if (!ok || state.compose !== c || c.sending) {
      if (state.compose === c && !c.sending) field('subject').focus();
      return;
    }
  }
  const editing = !!(c.job && !c.job.canceled);
  const at = await pickScheduleTime({ title: editing ? 'Reagendar envio' : 'Enviar mais tarde', okLabel: editing ? 'Reagendar' : 'Agendar envio', initial: c.job ? c.job.sendAt : null });
  if (at == null || state.compose !== c || c.sending) return;
  c.sending = true;
  c.scheduling = true;
  renderComposeState();
  const message = composeMessage(c, { ...rcpt, subject });
  let result = null;
  try {
    result = await call('schedule', { message, sendAt: at, jobId: c.job ? c.job.id : null, sigRev: c.sigRev, anyway: !!c.uncertain });
  } catch (err) {
    c.sending = false;
    c.scheduling = false;
    const text = err.message || 'Não foi possível agendar.';
    if (state.compose !== c) {
      toast(`Não foi possível agendar: ${text}`, { error: true });
      return;
    }
    renderComposeState();
    restoreCompose();
    setComposeError(text);
    return;
  }
  c.sending = false;
  c.scheduling = false;
  if (state.compose === c) resetCompose();
  const id = result && typeof result.id === 'string' ? result.id : null;
  toast(`Agendado para ${whenText(result && result.sendAt)}`, { action: id ? { label: 'Desfazer', run: () => openJob(id, 'cancel') } : null });
  if (state.sched.count < 1) state.sched.count = 1;
  renderFolders();
  refreshScheduledSoon();
}

/** Enviar no editor de um agendado: o main regrava o agendado com o que está no editor e o manda já. */
async function sendJobNow(c, message) {
  let result = null;
  try {
    result = await call('schedule', { message, sendAt: 'now', jobId: c.job.id, sigRev: c.sigRev, anyway: !!c.uncertain });
  } catch (err) {
    c.sending = false;
    const text = err.message || 'Não foi possível enviar.';
    if (state.compose !== c) {
      toast(`A mensagem não saiu: ${text}`, { error: true });
      return;
    }
    renderComposeState();
    restoreCompose();
    setComposeError(text);
    return;
  }
  c.sending = false;
  if (state.compose === c) resetCompose();
  if (result && result.sent) sentNotice(result);
  else if (result && result.queued) toast('Sem conexão agora: a mensagem sai assim que der. Ela está em Agendados.');
  else toast(`A mensagem não saiu: ${(result && result.error && result.error.message) || 'erro desconhecido.'} Ela continua em Agendados.`, { error: true, sticky: true });
  refreshScheduledSoon();
  scheduleFolders();
}

/** Abre um agendado no editor: Editar (edit), ou Cancelar envio/Desfazer (cancel: vira um editor comum). */
async function openJob(id, action) {
  // "Desfazer" do toast com um modal aberto (o toast fica por cima dele): o modal sem mudanças fecha; o que tem conteúdo
  // fica e o agendado também (o editor abriria atrás do modal, fora dele)
  if (!closeModalIfClean()) {
    // O "Desfazer" do toast já foi gasto: volta neste aviso (o agendado continua no horário se a pessoa não desfizer)
    toast('Feche esta janela antes. O e-mail continua em Agendados.', action === 'cancel' ? { action: { label: 'Desfazer', run: () => openJob(id, 'cancel') } } : {});
    return;
  }
  const c = state.compose;
  if (c && c.sending) {
    restoreCompose();
    toast('Aguarde o envio terminar.');
    return;
  }
  if (c && composeDirty()) {
    restoreCompose();
    const ok = await confirmModal({ title: 'Descartar o rascunho atual?', text: 'Você já está escrevendo uma mensagem. Para abrir a agendada, a atual é descartada.', okLabel: 'Descartar e continuar', danger: true });
    if (!ok || state.compose !== c || (c && c.sending)) return;
  }
  const preset = await jobAction(id, action);
  if (!preset || !preset.message) {
    refreshScheduledSoon();
    return;
  }
  if (state.compose) {
    if (state.compose.sending) {
      jobAction(id, 'restore');
      return;
    }
    // O editor já era deste mesmo agendado (Editar e depois "Desfazer" do toast): o main já o moveu (cancelado); devolvê-lo
    // ("restore") o poria de volta no horário
    if (state.compose.job && state.compose.job.id === id) state.compose.jobReleased = true;
    releaseJob(state.compose);
    resetCompose();
  }
  const m = preset.message;
  const opened = await openCompose({
    mode: 'job',
    job: { id: preset.jobId, sendAt: preset.sendAt, canceled: !!preset.canceled },
    to: addrListInput(m.to),
    cc: addrListInput(m.cc),
    bcc: addrListInput(m.bcc),
    subject: m.subject || '',
    text: m.text || '',
    inReplyTo: m.inReplyTo || null,
    references: Array.isArray(m.references) ? m.references : [],
    replyTo: m.replyTo || null,
    attachments: preset.attachments,
    messageId: m.messageId,
    sigRev: preset.sigRev,
    sigBlock: preset.sigBlock,
    uncertain: preset.uncertain === true,
    jobKind: preset.kind,
    focus: 'body',
  });
  if (!opened) jobAction(id, 'restore');
  refreshScheduledSoon();
}

// ---------- visão "Agendados" ----------

let schedToken = 0;
let schedOpenToken = 0;
let schedFolder = null;
const inScheduled = () => !!state.view && state.view.kind === 'scheduled';
const schedVisible = () => state.sched.count > 0 || inScheduled();
const validJob = (j) => !!j && typeof j.id === 'string' && typeof j.state === 'string';

/** O estado do agendado em palavras (o chip da linha e do leitor) e o tom (warn, bad, busy). */
function schedStatus(j) {
  const err = j.lastError || {};
  const code = String(err.code || '');
  if (j.corrupt) return { text: 'Não enviado: não foi possível ler', tone: 'bad' };
  if (j.running) return { text: 'Enviando…', tone: 'busy' };
  // parou no meio do envio e ainda não deu para conferir em Enviados (a conta sem conexão ou sem senha)
  if (j.state === 'sending') return { text: 'Envio interrompido — falta conferir', tone: 'warn' };
  if (j.state === 'editing') return { text: 'Em edição', tone: '' };
  if (j.state === 'uncertain') return { text: 'Envio não confirmado', tone: 'warn' };
  if (j.state === 'held') return { text: j.heldReason === 'late' || j.heldReason === 'version' ? 'Atrasado — aguardando você' : j.heldReason === 'server' ? 'A conta mudou — aguardando você' : 'Aguardando você', tone: 'warn' };
  if (j.state === 'failed') {
    const why = code === 'auth' ? 'senha recusada' : code.startsWith('tls') ? 'certificado do servidor' : ['offline', 'connect'].includes(code) ? 'sem conexão' : code === 'too-large' ? 'grande demais' : code === 'not-found' ? 'anexo ou original sumiu' : 'recusado';
    return { text: `Não enviado: ${why}`, tone: 'bad' };
  }
  if (j.state === 'retry') {
    if (code === 'auth' || j.wait === 'auth') return { text: 'Não enviado: senha recusada', tone: 'bad' };
    if (code.startsWith('tls') || j.wait === 'tls') return { text: 'Não enviado: certificado do servidor', tone: 'bad' };
    if (j.wait === 'password') return { text: 'Esperando a senha da conta', tone: 'warn' };
    if (j.nextTry) return { text: `${err.smtp === 'limit' ? 'Limite de envios do servidor' : 'Sem conexão'} — tenta de novo às ${atText(j.nextTry)}`, tone: 'warn' };
    return { text: 'Sem conexão — sai quando a conexão voltar', tone: 'warn' };
  }
  if (j.wait === 'auth') return { text: 'Não enviado: senha recusada', tone: 'bad' };
  if (j.wait === 'tls') return { text: 'Não enviado: certificado do servidor', tone: 'bad' };
  if (j.wait === 'password') return { text: 'Esperando a senha da conta', tone: 'warn' };
  if (j.wait === 'offline') return { text: 'Sem conexão — sai quando a conexão voltar', tone: 'warn' };
  return { text: 'Agendado', tone: '' };
}

/** "Agendados" no painel (depois de Enviados): contagem e um "!" âmbar quando algum precisa da pessoa. */
function scheduledFolderNode() {
  if (!schedFolder) {
    const button = el('button', { class: 'folder sched-folder', type: 'button', 'data-view': 'scheduled' }, [
      el('span', { class: 'ico-slot' }),
      el('span', { class: 'name', text: 'Agendados' }),
      el('span', { class: 'sched-alert', 'aria-hidden': 'true', text: '!' }),
      el('span', { class: 'count' }),
    ]);
    setIcon($('.ico-slot', button), 'clock');
    schedFolder = el('div', { class: 'folder-row sched-row' }, [button]);
  }
  const s = state.sched;
  const button = schedFolder.firstChild;
  const on = inScheduled();
  button.classList.toggle('on', on);
  if (on) button.setAttribute('aria-current', 'true');
  else button.removeAttribute('aria-current');
  const count = s.count > 0 ? String(s.count) : '';
  if ($('.count', button).textContent !== count) $('.count', button).textContent = count;
  $('.count', button).hidden = !count;
  $('.sched-alert', button).hidden = !(s.failed > 0);
  button.title = s.failed > 0 ? `${plural(s.failed, 'mensagem agendada precisa', 'mensagens agendadas precisam')} de você` : 'Mensagens agendadas';
  button.setAttribute('aria-label', `Agendados: ${plural(s.count, 'mensagem', 'mensagens')}${s.failed > 0 ? `, ${s.failed} precisando de você` : ''}`);
  return schedFolder;
}

/** Contagem do main ({ count, failed }) → painel. */
function applyScheduledSummary(data) {
  if (!data || typeof data !== 'object') return;
  const s = state.sched;
  if (Number.isInteger(data.count) && data.count >= 0) s.count = data.count;
  if (Number.isInteger(data.failed) && data.failed >= 0) s.failed = data.failed;
  renderFolders();
}

/** Abre a visão "Agendados" (id: já com esse agendado aberto no leitor). */
function openScheduled({ id = null } = {}) {
  setReaderWide(false);
  const fromDrawer = closeDrawer({ focus: 'none' });
  if (!inScheduled()) {
    // a lista (ou a busca) da pasta que estava carregando não vale mais: a resposta atrasada (um not-found que manda
    // para a Entrada, por exemplo) não tira a pessoa de Agendados
    listToken++;
    state.view = { kind: 'scheduled' };
    $('#search').value = '';
    replaceList(freshList());
    rows.clear();
    syncSearchClear();
    state.sched.selected = null;
    state.sched.open = null;
    closeReader();
  }
  updateSearchPlaceholder();
  renderFolders();
  renderFilterBar();
  renderList();
  if (fromDrawer) focusList();
  loadScheduled().then(() => {
    if (id && inScheduled() && state.sched.list.some((j) => j.id === id)) openJobView(id);
  });
}

const refreshScheduledSoon = debounce(() => {
  if (inScheduled()) loadScheduled();
}, 250);

/** Lista dos agendados (main); o aberto no leitor acompanha (some = o leitor fecha; mudou = refeito). */
async function loadScheduled() {
  const s = state.sched;
  const token = ++schedToken;
  s.loading = true;
  if (!s.loaded) renderList();
  else renderListHead();
  try {
    const r = await call('scheduled', {});
    if (token !== schedToken) return;
    s.list = Array.isArray(r && r.list) ? r.list.filter(validJob) : [];
    if (Number.isInteger(r && r.count)) s.count = r.count;
    if (Number.isInteger(r && r.failed)) s.failed = r.failed;
    s.error = null;
    s.loaded = true;
  } catch (err) {
    if (token !== schedToken) return;
    s.error = err;
  }
  s.loading = false;
  renderFolders();
  if (!inScheduled()) return;
  renderList();
  if (s.selected) {
    const item = s.list.find((j) => j.id === s.selected);
    if (!item) closeJobView();
    else if (s.open && !s.openLoading && JSON.stringify(schedStatus(item)) + item.state !== JSON.stringify(schedStatus(s.open)) + s.open.state) openJobView(item.id, { quiet: true });
  }
}

/** Abre um agendado no leitor (o texto vem do main só agora). quiet: refaz sem o esqueleto. */
async function openJobView(id, { quiet = false } = {}) {
  const s = state.sched;
  if (!inScheduled() || typeof id !== 'string') return;
  s.selected = id;
  if (!quiet) {
    s.open = null;
    s.openLoading = true;
  }
  s.openError = null;
  document.body.classList.add('reading');
  renderList();
  renderReader();
  const token = ++schedOpenToken;
  let value = null;
  try {
    value = await call('scheduledAction', { id, action: 'open' });
  } catch (err) {
    if (token !== schedOpenToken) return;
    s.openError = err;
  }
  if (token !== schedOpenToken || s.selected !== id) return;
  if (value) s.open = value;
  s.openLoading = false;
  renderReader();
  const row = rows.get(`j:${id}`);
  if (row && !quiet) row.scrollIntoView({ block: 'nearest' });
}

function closeJobView() {
  const s = state.sched;
  schedOpenToken++;
  s.selected = null;
  s.open = null;
  s.openLoading = false;
  s.openError = null;
  document.body.classList.remove('reading');
  setReaderWide(false, { render: false });
  if (inScheduled()) {
    renderList();
    renderReader();
  }
}

function schedMove(delta) {
  const list = state.sched.list;
  if (!list.length) return;
  const index = list.findIndex((j) => j.id === state.sched.selected);
  const next = index < 0 ? 0 : Math.max(0, Math.min(list.length - 1, index + delta));
  if (next === index) return;
  openJobView(list[next].id);
}

function renderScheduledList() {
  const box = $('#list');
  const s = state.sched;
  box.setAttribute('aria-busy', s.loading ? 'true' : 'false');
  if (!s.list.length) {
    rows.clear();
    box.scrollTop = 0;
    if (s.loading && !s.loaded) box.replaceChildren(...Array.from({ length: 3 }, () => el('div', { class: 'msg skeleton' }, [el('span', { class: 'sk sk-av' }), el('div', { class: 'msg-main' }, [el('span', { class: 'sk sk-line w60' }), el('span', { class: 'sk sk-line w90' })])])));
    else if (s.error) box.replaceChildren(listState('error', 'Não foi possível carregar', s.error.message, el('button', { class: 'btn ghost small', type: 'button', text: 'Tentar de novo', onclick: () => loadScheduled() })));
    else {
      box.replaceChildren(el('div', { class: 'list-state empty' }, [
        icon('clock', 'state-ico'),
        el('b', { text: 'Nada agendado' }),
        el('p', { text: 'No editor, use o relógio ao lado de Enviar.' }),
      ]));
    }
    return;
  }
  const scroll = box.scrollTop;
  const keep = new Set();
  const nodes = [];
  for (const job of s.list) {
    const status = schedStatus(job);
    const model = scheduledRow(job, status.text);
    if (keep.has(model.key)) continue;
    let row = rows.get(model.key);
    if (!row) {
      row = createRow(model);
      row.draggable = false;
      rows.set(model.key, row);
    }
    keep.add(model.key);
    updateRow(row, model);
    // a data da linha é a do envio, com a hora (amanhã 08:00 ≠ amanhã 13:00)
    const date = $('.msg-date', row);
    const at = Number.isFinite(job.sendAt) ? atText(job.sendAt) : '';
    if (date && date.textContent !== at) {
      date.textContent = at;
      date.title = whenText(job.sendAt);
    }
    row.dataset.job = job.id;
    row.dataset.tone = status.tone || '';
    const selected = job.id === s.selected;
    row.classList.toggle('selected', selected);
    row.setAttribute('aria-selected', selected ? 'true' : 'false');
    nodes.push(row);
  }
  for (const key of rows.keys()) if (!keep.has(key)) rows.delete(key);
  reconcile(box, nodes);
  box.scrollTop = scroll;
}

function scheduledHeadParts() {
  const s = state.sched;
  const n = s.loaded ? s.list.length : s.count;
  return {
    title: 'Agendados',
    sub: n ? `${plural(n, 'mensagem', 'mensagens')} · saem com o Palette aberto` : 'saem com o Palette aberto',
    toolsKey: 'scheduled',
    tools: () => [el('button', { class: 'icon-btn small refresh', type: 'button', title: 'Atualizar', 'aria-label': 'Atualizar', onclick: () => loadScheduled() }, [icon('refresh')])],
    update: (tools) => {
      const button = $('.refresh', tools);
      if (button) button.classList.toggle('spinning', !!s.loading);
    },
  };
}

const HELD_TEXT = {
  late: 'Passou mais de um dia do horário agendado (o Palette estava fechado ou sem conexão). Confira e envie ou reagende.',
  server: 'O servidor ou o usuário da conta mudou depois do agendamento. Confira e envie ou reagende.',
  edit: 'A edição desta mensagem foi interrompida. Confira e envie ou reagende.',
  opened: 'O horário passou enquanto esta mensagem estava aberta no editor. Confira e envie ou reagende.',
  version: 'O horário passou enquanto outra versão do Palette estava instalada (ela não envia agendados). Confira se você já não a mandou e envie ou reagende.',
};

function renderScheduledReader(box) {
  const s = state.sched;
  if (!s.selected) {
    box.replaceChildren(el('div', { class: 'reader-empty' }, [
      icon('clock', 'state-ico'),
      el('b', { text: 'Nenhuma mensagem agendada aberta' }),
      el('p', { text: 'Escolha uma na lista.' }),
    ]));
    return;
  }
  if (s.openLoading || (!s.open && !s.openError)) {
    box.replaceChildren(...wideBar(), el('div', { class: 'reader-loading' }, [el('span', { class: 'sk sk-line w70 tall' }), el('span', { class: 'sk sk-block' })]));
    return;
  }
  if (s.openError || !s.open) {
    const err = s.openError || {};
    box.replaceChildren(...wideBar(), el('div', { class: 'reader-empty' }, [
      icon('alert', 'state-ico'),
      el('b', { text: err.code === 'not-found' ? 'Esta mensagem agendada não existe mais' : 'Não foi possível abrir' }),
      el('p', { text: err.code === 'not-found' ? 'Ela já saiu ou foi excluída.' : err.message || '' }),
    ]));
    return;
  }
  const j = s.open;
  const status = schedStatus(j);
  const busy = !!(s.busy || j.running);
  // Interrompido no meio do envio, esperando conferir: só editar (volta como "Envio não confirmado"), cancelar e excluir
  const interrupted = j.state === 'sending' && !j.running;
  // Aberto no editor desta tela: o editor é que decide (Enviar, Reagendar, Excluir agendamento). Em edição sem editor
  // (a devolução falhou): Editar, Cancelar envio e Excluir o retomam
  const editing = j.state === 'editing';
  const inEditor = editing && !!state.compose && !!state.compose.job && state.compose.job.id === j.id;
  const button = (action, iconName, label, opts = {}) => {
    const b = toolButton(action, iconName, label, opts);
    b.removeAttribute('data-action');
    b.dataset.saction = action;
    b.disabled = busy || inEditor || ((editing || interrupted) && !['edit', 'cancel', 'delete'].includes(action)) || (j.corrupt && action !== 'delete');
    b.addEventListener('click', () => runJobAction(action));
    return b;
  };
  const back = el('button', { class: 'tool back', type: 'button', 'data-saction': 'back', title: 'Voltar à lista', 'aria-label': 'Voltar à lista', onclick: () => closeJobView() }, [icon('back')]);
  const send = j.state === 'uncertain'
    ? [button('check', 'search', 'Conferir em Enviados'), button('sendAnyway', 'send', 'Enviar mesmo assim')]
    : [button('sendNow', 'send', 'Enviar agora')];
  const bar = el('div', { id: 'reader-actions', class: 'toolbar job', role: 'toolbar', 'aria-label': 'Ações da mensagem agendada' }, [
    back,
    el('div', { class: j.state === 'uncertain' ? 'tool-group keep-lbl' : 'tool-group' }, send),
    el('div', { class: 'tool-group' }, [
      button('edit', 'pen', 'Editar'),
      button('reschedule', 'clock', 'Reagendar…', { title: 'Escolher outro horário' }),
      button('cancel', 'close', 'Cancelar envio', { title: 'Não enviar: a mensagem volta para o editor' }),
      button('delete', 'trash', 'Excluir', { danger: true }),
    ]),
    wideTool(),
  ]);
  const m = j.message || { to: [], cc: [], bcc: [], subject: '', text: '' };
  const subject = subjectText(m.subject);
  const when = j.state === 'held' && (j.heldReason === 'late' || j.heldReason === 'version') ? `Estava agendado para ${whenText(j.sendAt)}` : j.sendAt ? `${j.state === 'scheduled' ? 'Sai' : 'Agendado para'} ${whenText(j.sendAt)}` : '';
  const chip = el('span', { class: 'sched-status', 'data-tone': status.tone || '', text: status.text });
  const notes = [];
  if (inEditor) notes.push(el('p', { class: 'notice' }, [icon('pen'), el('span', { text: 'Aberta no editor: envie, reagende ou feche o editor para ela voltar a esperar o horário.' })]));
  else if (editing) notes.push(el('p', { class: 'notice warn' }, [icon('alert'), el('span', { text: 'A edição desta mensagem foi interrompida. Abra no editor para continuar.' })]));
  if (j.state === 'held') notes.push(el('p', { class: 'notice warn' }, [icon('alert'), el('span', { text: HELD_TEXT[j.heldReason] || HELD_TEXT.late })]));
  else if (j.state === 'uncertain') notes.push(el('p', { class: 'notice warn' }, [icon('alert'), el('span', { text: 'Não deu para confirmar se esta mensagem saiu. Confira em Enviados antes de enviar de novo: se ela chegou, a pessoa recebe duas vezes.' })]));
  else if (interrupted) notes.push(el('p', { class: 'notice warn' }, [icon('alert'), el('span', { text: 'O envio parou no meio. O Palette confere em Enviados quando a conta conectar; até lá, dá para editar ou excluir.' })]));
  else if ((j.state === 'failed' || j.state === 'retry') && j.lastError && j.lastError.message) notes.push(el('p', { class: `notice${j.state === 'failed' ? ' bad' : ' warn'}` }, [icon('alert'), el('span', { text: j.lastError.message })]));
  if (j.lateBy && j.state !== 'held') notes.push(el('p', { class: 'notice' }, [icon('clock'), el('span', { text: 'O envio atrasou: o Palette estava fechado ou o computador dormindo no horário.' })]));
  const files = Array.isArray(j.files) && j.files.length
    ? el('div', { class: 'sched-files', 'aria-label': 'Anexos' }, j.files.map((f) => el('span', { class: 'file-chip', title: f.filename }, [icon('file'), el('span', { class: 'file-name', text: f.filename }), el('span', { class: 'file-size', text: formatSize(f.size) })])))
    : null;
  const scroll = el('div', { class: 'sched-scroll' }, [
    el('div', { class: 'reader-head' }, [
      el('h1', { class: 'subject selectable', text: subject }),
      el('div', { class: 'sched-when-line' }, [chip, when ? el('span', { class: 'sched-at', text: when }) : null]),
      el('div', { class: 'meta-lines sched-people' }, [recipientsLine('Para', m.to, 'to'), recipientsLine('Cc', m.cc, 'cc'), recipientsLine('Cco', m.bcc, 'bcc')]),
    ]),
    ...notes,
    files,
    j.sig === 'snapshot' ? el('p', { class: 'modal-hint sched-sig', text: 'Vai com a assinatura que estava na conta quando você agendou.' }) : null,
    el('pre', { class: 'sched-text selectable', text: m.text || '' }),
  ]);
  box.replaceChildren(bar, scroll);
}

/** Botões do leitor de um agendado. */
async function runJobAction(action) {
  const s = state.sched;
  const j = s.open;
  if (!j || s.busy) return;
  const id = j.id;
  // Aberta no editor desta tela: o editor é que decide (o leitor desliga as ações; as teclas — Delete — também não agem)
  if (state.compose && state.compose.job && state.compose.job.id === id) {
    restoreCompose();
    toast('Esta mensagem está aberta no editor. Feche o editor ou use Excluir agendamento nele.');
    return;
  }
  const after = () => {
    s.busy = false;
    renderReader();
    loadScheduled();
  };
  switch (action) {
    case 'edit':
    case 'cancel':
      await openJob(id, action);
      return;
    case 'delete': {
      const ok = await confirmModal({ title: 'Excluir esta mensagem agendada?', text: 'Ela não será enviada e sai de Agendados.', okLabel: 'Excluir', danger: true });
      if (!ok) return;
      const r = await jobAction(id, 'delete');
      if (r) {
        toast('Mensagem agendada excluída');
        if (s.selected === id) closeJobView();
      }
      after();
      return;
    }
    case 'reschedule': {
      // Reagendar um "Envio não confirmado" é mandar de novo: a mesma pergunta do "Enviar mesmo assim"
      const anyway = j.state === 'uncertain';
      if (anyway) {
        const ok = await confirmModal({ title: 'Agendar de novo?', text: 'Se o envio anterior chegou, a pessoa recebe esta mensagem duas vezes.', okLabel: 'Agendar mesmo assim', cancelFirst: true });
        if (!ok) return;
      }
      const at = await pickScheduleTime({ title: 'Reagendar envio', okLabel: 'Reagendar', initial: j.sendAt });
      if (at == null) return;
      const r = await jobAction(id, 'reschedule', { sendAt: at, ...(anyway ? { anyway: true } : {}) });
      if (r) toast(`Agendado para ${whenText(at)}`);
      after();
      return;
    }
    case 'sendNow':
    case 'sendAnyway': {
      if (action === 'sendAnyway') {
        const ok = await confirmModal({ title: 'Enviar mesmo assim?', text: 'Se o envio anterior chegou, a pessoa recebe esta mensagem duas vezes.', okLabel: 'Enviar mesmo assim', cancelFirst: true });
        if (!ok) return;
      }
      s.busy = true;
      renderReader();
      const r = await jobAction(id, action);
      if (r && r.sent) sentNotice(r);
      else if (r && r.queued) toast('Sem conexão agora: a mensagem sai assim que der.');
      after();
      return;
    }
    case 'check': {
      s.busy = true;
      renderReader();
      const r = await jobAction(id, 'check');
      if (r) toast(r.found === true ? 'Está em Enviados: a mensagem saiu.' : r.found === false ? 'Não está em Enviados.' : r.moved === true ? 'A conta mudou de servidor ou de usuário depois do envio: não dá para conferir por aqui.' : 'Não deu para conferir agora. Tente de novo mais tarde.', { error: r.found !== true });
      after();
      return;
    }
    default:
  }
}

// ---------- modelos (1.6.0) ----------
// Textos salvos para e-mails que se repetem. Globais (todas as contas de e-mail deste computador), guardados pelo main
// (mail:call templates/templateSave/templateDelete/templateUse); a tela pede a lista quando vai mostrá-la e o evento
// 'templates' avisa que mudaram (em qualquer tela de e-mail). O modelo entra no editor só como texto: assunto (numa
// mensagem nova, ou com o assunto vazio) e texto; a assinatura, a citação e os anexos do editor ficam (composeParts:
// o bloco "-- " nunca duplica); destinatários só nos campos vazios. Campos [entre colchetes] do próprio modelo: Tab e
// Shift+Tab selecionam o próximo e o anterior (sem nenhum à frente, o Tab é o normal); enviar e agendar (o mesmo
// confirmFields) com algum sobrando perguntam antes. Nomes e textos dos modelos só por textContent e
// value, isolados (bdi).

const TEMPLATES_MAX = 100;
const TEMPLATE_NAME_MAX = 80;
const TEMPLATES_POPMENU_MAX = 6; // até 6: menu simples; mais: popover com "Buscar modelo"
const TEMPLATE_FIELD_RE = /\[[^[\]\n]{1,60}\]/g;
let templatesCache = null; // { rev, list } da última lista pedida ao main
let templatesRev = null; // a última revisão avisada pelo main (evento 'templates')
let templatesOpening = false;

/** Modelo vindo do main, conferido (o que não tem cara de modelo fica de fora). */
function cleanTemplate(t) {
  if (!t || typeof t !== 'object' || typeof t.id !== 'string' || !/^[A-Za-z0-9-]{1,64}$/.test(t.id) || typeof t.name !== 'string' || !t.name) return null;
  const people = (list) => (Array.isArray(list) ? list : []).filter((a) => a && typeof a.address === 'string' && validEmail(a.address)).slice(0, 100).map((a) => ({ name: typeof a.name === 'string' ? a.name.replace(BIDI_MARKS, '').slice(0, 200) : '', address: a.address }));
  return {
    id: t.id,
    name: t.name.replace(BIDI_MARKS, '').slice(0, 200),
    subject: typeof t.subject === 'string' ? t.subject.replace(/[\r\n]+/g, ' ').slice(0, 1000) : '',
    body: typeof t.body === 'string' ? t.body.replace(/\r\n?/g, '\n') : '',
    to: people(t.to),
    cc: people(t.cc),
    bcc: people(t.bcc),
  };
}

async function loadTemplates() {
  const v = await call('templates');
  const list = (v && Array.isArray(v.list) ? v.list : []).slice(0, TEMPLATES_MAX).map(cleanTemplate).filter(Boolean);
  templatesCache = { rev: v && Number.isInteger(v.rev) ? v.rev : null, list };
  if (templatesCache.rev != null) templatesRev = templatesCache.rev;
  return list;
}

/** Chave de nome repetido, a mesma do main: sem maiúsculas, acentos, invisíveis e formas de compatibilidade. */
const templateKey = (value) =>
  String(value == null ? '' : value)
    .normalize('NFC')
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}͏ᅟᅠㅤﾠ]/gu, '')
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLocaleLowerCase('pt-BR')
    .replace(/\s+/gu, ' ')
    .trim();
const templateName = (value) => String(value == null ? '' : value).normalize('NFC').replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, '').replace(BIDI_MARKS, '').replace(/\s+/gu, ' ').trim();

/** Problema no nome digitado (o mesmo texto do main), ou null. self = id do modelo que está sendo editado. */
function templateNameProblem(name, self = null) {
  if (!name) return 'Dê um nome ao modelo.';
  if ([...name].length > TEMPLATE_NAME_MAX) return 'Use até 80 caracteres no nome do modelo.';
  const key = templateKey(name);
  if (templatesCache && templatesCache.list.some((t) => t.id !== self && templateKey(t.name) === key)) return 'Já existe um modelo com esse nome.';
  return null;
}

/** Campos [entre colchetes] de um texto do modelo, sem repetir. */
const fieldsOf = (text) => String(text || '').match(TEMPLATE_FIELD_RE) || [];

/**
 * Campos do modelo inserido que ainda estão no assunto e no texto (antes da assinatura e da citação), na ordem da tela:
 * [{ name: 'subject'|'body', start, end, text }]. Só os textos [..] que vieram do modelo contam.
 */
function fieldMatches() {
  const c = state.compose;
  if (!c || !c.fields || !c.fields.size) return [];
  const out = [];
  const scan = (name, text, limit) => {
    const re = new RegExp(TEMPLATE_FIELD_RE.source, 'g');
    for (let m = re.exec(text); m && m.index + m[0].length <= limit; m = re.exec(text)) {
      if (c.fields.has(m[0])) out.push({ name, start: m.index, end: m.index + m[0].length, text: m[0] });
    }
  };
  scan('subject', field('subject').value, Infinity);
  const body = field('body').value;
  const parts = composeParts(body);
  scan('body', body, parts.sigAt >= 0 ? parts.sigAt : parts.quoteAt >= 0 ? parts.quoteAt : body.length);
  return out;
}

function selectField(m) {
  if (!m) return;
  fillTwins();
  const input = field(m.name);
  input.focus();
  input.setSelectionRange(m.start, m.end);
  // Lembrado para o fillTwins: o que vem antes e depois do campo selecionado
  const c = state.compose;
  if (c) c.activeField = { name: m.name, token: m.text, before: input.value.slice(0, m.start), after: input.value.slice(m.end) };
}

/**
 * O campo que a pessoa acabou de preencher ([mês] no assunto) preenche os outros iguais ([mês] no texto): chamado no
 * Tab, ao escolher outro campo e antes de enviar/agendar. Só quando o resto do campo de texto ficou igual (a pessoa só
 * trocou o campo) e o valor é texto de uma linha que não é outro campo.
 */
function fillTwins() {
  const c = state.compose;
  const a = c && c.activeField;
  if (!a) return;
  c.activeField = null;
  const input = field(a.name);
  if (!input) return;
  const v = input.value;
  if (v.length < a.before.length + a.after.length || !v.startsWith(a.before) || !v.endsWith(a.after)) return;
  const value = v.slice(a.before.length, v.length - a.after.length);
  if (!value.trim() || value === a.token || value.length > 200 || /[\r\n]/.test(value) || /[[\]]/.test(value)) return;
  const twins = fieldMatches().filter((m) => m.text === a.token);
  if (!twins.length) return;
  // Do fim para o começo (os índices das de antes não mudam); 'preserve' mantém a seleção de quem tem o foco
  for (const m of twins.sort((x, y) => (x.name === y.name ? y.start - x.start : x.name === 'body' ? -1 : 1))) {
    field(m.name).setRangeText(value, m.start, m.end, 'preserve');
  }
  scheduleFieldsHint();
}

/**
 * Tab/Shift+Tab no assunto e no texto: o próximo/anterior campo do modelo (o que acabou de ser preenchido preenche os
 * iguais antes). Depois do último, com o Para vazio, o Tab vai para ele; sem nada naquela direção, o Tab normal.
 */
function onFieldTab(event) {
  if (event.key !== 'Tab' || event.metaKey || event.ctrlKey || event.altKey || event.isComposing) return;
  const c = state.compose;
  if (!c || c.sending || !c.fields || !c.fields.size) return;
  fillTwins();
  const all = fieldMatches();
  const toEmpty = !field('to').value.trim();
  if (!all.length && !(c.fieldsTo && toEmpty && !event.shiftKey)) return;
  const input = event.currentTarget;
  const here = input === field('subject') ? 0 : 1;
  const order = (m) => (m.name === 'subject' ? 0 : 1);
  const { selectionStart: from, selectionEnd: to } = input;
  const pick = event.shiftKey ? all.filter((m) => order(m) < here || (order(m) === here && m.end <= from)).pop() : all.find((m) => order(m) > here || (order(m) === here && m.start >= to));
  if (!pick) {
    // Depois do último campo, o destinatário: "só colo as informações e o destinatário" (uma vez por modelo inserido)
    if (event.shiftKey || !toEmpty || !c.fieldsTo) return;
    c.fieldsTo = false;
    event.preventDefault();
    event.stopPropagation();
    // O Shift+Tab logo em seguida volta para cá (no DOM, antes do Para vem o "Fechar" do editor): onFieldsBack
    c.fieldsBack = { name: input === field('subject') ? 'subject' : 'body', start: from, end: to };
    field('to').focus();
    return;
  }
  event.preventDefault();
  event.stopPropagation();
  selectField(pick);
}

/**
 * Shift+Tab no Para logo depois do pulo do último campo: volta para onde a pessoa estava (o campo preenchido ou o fim do
 * texto), não para o "Fechar" do editor. Só o primeiro, antes de digitar ou sair do Para.
 */
function onFieldsBack(event) {
  const c = state.compose;
  const back = c && c.fieldsBack;
  if (!back) return;
  if (event.type !== 'keydown') {
    c.fieldsBack = null; // digitou no Para ou saiu dele
    return;
  }
  if (event.key !== 'Tab' || !event.shiftKey || event.metaKey || event.ctrlKey || event.altKey || event.isComposing || event.defaultPrevented) return;
  c.fieldsBack = null;
  const input = field(back.name);
  if (!input || c.sending) return;
  event.preventDefault();
  event.stopPropagation();
  input.focus();
  const max = input.value.length;
  input.setSelectionRange(Math.min(back.start, max), Math.min(back.end, max));
}

/** "Tab: próximo campo · N para preencher" no rodapé do editor (no lugar da dica do ⌘Enter). */
function renderFieldsHint() {
  const box = $('#compose-fields');
  if (!box) return;
  // Campos com o mesmo nome contam uma vez (preencher um preenche os outros)
  const n = state.compose && !state.compose.sending ? new Set(fieldMatches().map((m) => m.text)).size : 0;
  box.hidden = !n;
  box.textContent = n ? `Tab: próximo campo · ${n} para preencher` : '';
  $('#compose-hint').hidden = !!n;
}
const scheduleFieldsHint = debounce(renderFieldsHint, 150);

/**
 * Antes de enviar (e de agendar): campos do modelo sobrando → "Campos sem preencher" com Enviar mesmo assim / Voltar
 * e preencher (este começa com o foco). → true para seguir.
 */
async function confirmFields(c, okLabel = 'Enviar mesmo assim') {
  fillTwins();
  const left = fieldMatches();
  if (!left.length) return true;
  const names = [...new Set(left.map((m) => m.text))];
  const shown = names.slice(0, 5);
  const text = ['Ainda há: '];
  shown.forEach((n, i) => text.push(...(i ? [', '] : []), el('bdi', { text: n })));
  text.push(names.length > shown.length ? ` e mais ${names.length - shown.length}.` : '.');
  const ok = await confirmModal({ title: 'Campos sem preencher', text, okLabel, cancelLabel: 'Voltar e preencher', cancelFirst: true });
  if (state.compose !== c || c.sending) return false;
  if (ok) return true;
  selectField(fieldMatches()[0]);
  return false;
}

/**
 * Põe o modelo no editor: assunto (mensagem nova ou assunto vazio) e texto no lugar do que vem antes da assinatura e
 * da citação (que ficam); destinatários só nos campos vazios. Já havia texto escrito (fora o que o último modelo
 * inserido pôs) = pergunta "Substituir o que você escreveu?". Foco: 1º campo [..] → Para (vazio) → texto.
 */
async function insertTemplate(t) {
  const c = state.compose;
  if (!c || c.sending || !t) return;
  restoreCompose();
  const subjectEl = field('subject');
  const bodyEl = field('body');
  const headOf = (text) => {
    const parts = composeParts(text);
    return { parts, at: parts.sigAt >= 0 ? parts.sigAt : parts.quoteAt >= 0 ? parts.quoteAt : text.length };
  };
  const setSubject = !!t.subject.trim() && (composeKind(c) === 'new' || !subjectEl.value.trim());
  let text = bodyEl.value;
  let { parts, at } = headOf(text);
  const typed = !!text.slice(0, at).trim() || (setSubject && !!subjectEl.value.trim() && subjectEl.value !== t.subject);
  const untouched = !!c.inserted && c.inserted.body === text && c.inserted.subject === subjectEl.value;
  if (typed && !untouched) {
    const name = el('bdi', { text: t.name });
    const ok = await confirmModal({
      title: 'Substituir o que você escreveu?',
      text: setSubject ? ['O assunto e o texto dão lugar ao modelo “', name, '”. A assinatura e os anexos ficam.'] : ['O texto dá lugar ao modelo “', name, `”. O assunto, a assinatura${parts.quoteAt >= 0 ? ', a citação' : ''} e os anexos ficam.`],
      okLabel: 'Substituir',
      danger: true,
    });
    if (!ok || state.compose !== c || c.sending) return;
    text = bodyEl.value;
    ({ parts, at } = headOf(text));
  }
  let tb = t.body.replace(/\s+$/, '');
  // Um "-- " no próprio modelo some quando o editor já tem a assinatura (ela nunca duplica)
  if (parts.sigAt >= 0) {
    const cut = tb.search(/(^|\n)-- (\n|$)/);
    if (cut >= 0) tb = tb.slice(0, cut).replace(/\s+$/, '');
  }
  const tail = at < text.length;
  const replacement = tb ? `${tb}${tail ? '\n\n' : ''}` : tail ? '\n\n' : '';
  if (text.slice(0, at) !== replacement) editBody(0, at, replacement);
  if (setSubject) subjectEl.value = t.subject;
  for (const name of ['to', 'cc', 'bcc']) {
    if (!t[name].length || field(name).value.trim()) continue;
    field(name).value = addrListInput(t[name]);
    if (name !== 'to') {
      $(`#${name}-row`).hidden = false;
      $(`#show-${name}`).hidden = true;
    }
  }
  c.fields = new Set([...(setSubject ? fieldsOf(t.subject) : []), ...fieldsOf(tb)]);
  c.activeField = null; // o campo lembrado era do texto anterior
  c.fieldsTo = true; // depois do último campo, o Tab vai ao Para vazio (uma vez)
  c.inserted = { body: bodyEl.value, subject: subjectEl.value };
  renderComposeSig();
  renderFieldsHint();
  const first = fieldMatches()[0];
  if (first) selectField(first);
  else if (!field('to').value.trim()) field('to').focus();
  else {
    bodyEl.focus();
    bodyEl.setSelectionRange(tb.length, tb.length);
  }
}

/** Escolheu um modelo: o main devolve o atual (e marca como usado agora); some = aviso. */
async function useTemplate(id) {
  const c = state.compose;
  if (!c || c.sending) return;
  let t = null;
  try {
    t = cleanTemplate(await call('templateUse', { id }));
  } catch (err) {
    toast(err.code === 'not-found' ? 'Este modelo não existe mais.' : `Não foi possível usar o modelo: ${err.message}`, { error: true });
    return;
  }
  if (t && state.compose === c) await insertTemplate(t);
}

/**
 * Lista de modelos para escolher (popover com mais de 6 ou sem nenhum; modal na janela estreita): "Buscar modelo" com
 * mais de 6 (combobox), a lista (role=listbox; ↑/↓, Home/End, Enter), "Salvar esta mensagem como modelo…" e
 * "Gerenciar modelos…". done(acao) fecha o recipiente e depois roda a ação. → { node, focus }
 */
function templateChooser(list, done) {
  const searchable = list.length > TEMPLATES_POPMENU_MAX;
  const search = searchable
    ? el('input', { id: 'template-search', class: 'input', type: 'search', placeholder: 'Buscar modelo', 'aria-label': 'Buscar modelo', autocomplete: 'off', spellcheck: 'false', maxlength: '80', role: 'combobox', 'aria-expanded': 'true', 'aria-controls': 'template-list', 'aria-autocomplete': 'list' })
    : null;
  const listbox = el('div', { id: 'template-list', class: 'tpl-list', role: 'listbox', 'aria-label': 'Modelos', tabindex: searchable ? null : '0', hidden: !list.length });
  const empty = el('p', { class: 'tpl-empty', text: 'Nenhum modelo ainda. Escreva a mensagem que você repete e use “Salvar esta mensagem como modelo”.', hidden: !!list.length });
  const owner = search || listbox;
  let options = [];
  let shown = [];
  let active = -1;
  const setActive = (i) => {
    if (options[active]) {
      options[active].classList.remove('active');
      options[active].setAttribute('aria-selected', 'false');
    }
    active = options[i] ? i : -1;
    if (active < 0) {
      owner.removeAttribute('aria-activedescendant');
      return;
    }
    options[active].classList.add('active');
    options[active].setAttribute('aria-selected', 'true');
    owner.setAttribute('aria-activedescendant', options[active].id);
    options[active].scrollIntoView({ block: 'nearest' });
  };
  const render = () => {
    const q = search ? foldText(search.value.trim()) : '';
    shown = q ? list.filter((t) => foldText(t.name).includes(q) || foldText(t.subject).includes(q)) : list;
    options = shown.map((t, i) => {
      const node = el('div', { id: `tpl-opt-${i}`, class: 'tpl-opt', role: 'option', 'aria-selected': 'false', 'data-id': t.id }, [
        el('bdi', { class: 'tpl-name', text: t.name }),
        t.subject ? el('span', { class: 'tpl-sep', 'aria-hidden': 'true', text: ' — ' }) : null,
        t.subject ? el('bdi', { class: 'tpl-subject', text: t.subject }) : null,
      ]);
      node.addEventListener('mousemove', () => {
        if (active !== i) setActive(i);
      });
      node.addEventListener('click', () => done(() => useTemplate(t.id)));
      return node;
    });
    if (list.length && !options.length) listbox.replaceChildren(el('p', { class: 'tpl-empty' }, ['Nenhum modelo com “', el('bdi', { text: search.value.trim() }), '”.']));
    else listbox.replaceChildren(...options);
    active = -1;
    setActive(options.length ? 0 : -1);
  };
  owner.addEventListener('keydown', (event) => {
    const n = options.length;
    if (['ArrowDown', 'ArrowUp', 'Home', 'End', 'PageDown', 'PageUp'].includes(event.key) && !(search && (event.key === 'Home' || event.key === 'End'))) {
      event.preventDefault();
      event.stopPropagation(); // as teclas da lista não vazam para a lista de mensagens (como no popMenu)
      if (!n) return;
      const step = { ArrowDown: 1, ArrowUp: -1, PageDown: 8, PageUp: -8 }[event.key];
      if (event.key === 'Home') setActive(0);
      else if (event.key === 'End') setActive(n - 1);
      else if (Math.abs(step) === 1) setActive(active < 0 ? (step > 0 ? 0 : n - 1) : (active + step + n) % n);
      else setActive(Math.max(0, Math.min(n - 1, (active < 0 ? 0 : active) + step)));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      // o modal (janela estreita) fecha no done: sem isso o mesmo Enter chegava ao documento e abria uma mensagem
      event.stopPropagation();
      const t = shown[active];
      if (t) done(() => useTemplate(t.id));
    }
  });
  if (search) search.addEventListener('input', render);
  render();
  const node = el('div', { class: 'tpl-chooser' }, [
    search,
    listbox,
    empty,
    el('div', { class: 'tpl-actions' }, [
      el('button', { id: 'template-save-current', class: 'link-btn', type: 'button', text: 'Salvar esta mensagem como modelo…', onclick: () => done(() => saveTemplateModal()) }),
      el('button', { id: 'template-manage', class: 'link-btn', type: 'button', text: 'Gerenciar modelos…', onclick: () => done(() => templatesModal()) }),
    ]),
  ]);
  return { node, focus: search ? '#template-search' : list.length ? '#template-list' : '#template-save-current' };
}

/** "Modelos" (botão do editor e ⌘⇧M): menu com até 6; popover com mais (e sem nenhum); modal na janela estreita. */
async function openTemplates(anchor = $('#compose-templates')) {
  const c = state.compose;
  if (!c || c.sending || templatesOpening || state.modal) return;
  if (anchor && menuClosed.anchor === anchor && Date.now() - menuClosed.at < 300) return;
  templatesOpening = true;
  let list;
  try {
    list = await loadTemplates();
  } catch (err) {
    toastError('Não foi possível abrir os modelos', err);
    return;
  } finally {
    templatesOpening = false;
  }
  if (state.compose !== c || c.sending || state.modal) return;
  restoreCompose();
  const expanded = (on) => anchor && anchor.setAttribute('aria-expanded', on ? 'true' : 'false');
  if (matchMedia('(max-width: 720px)').matches) {
    const chooser = templateChooser(list, (action) => {
      closeModal(false);
      action();
    });
    const card = el('div', { class: 'modal tpl-modal', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'modal-title' }, [
      el('h2', { id: 'modal-title', text: 'Modelos' }),
      chooser.node,
      el('div', { class: 'modal-actions' }, [el('button', { id: 'template-close', class: 'btn ghost', type: 'button', text: 'Fechar', onclick: () => closeModal(false) })]),
    ]);
    showModal('template-picker', card, { initialFocus: chooser.focus, restoreFocus: () => $('#compose-templates') });
    return;
  }
  if (list.length && list.length <= TEMPLATES_POPMENU_MAX) {
    const items = list.map((t) => ({ label: t.name, bdi: true, detail: t.subject || null, title: t.subject ? `${t.name} — ${t.subject}` : t.name, run: () => useTemplate(t.id) }));
    items.push('-', { label: 'Salvar esta mensagem como modelo…', run: () => saveTemplateModal() }, { label: 'Gerenciar modelos…', run: () => templatesModal() });
    if (popMenu(anchor, items, { label: 'Modelos', onClose: () => expanded(false) })) expanded(true);
    return;
  }
  let close = null;
  const chooser = templateChooser(list, (action) => {
    if (close) close();
    action();
  });
  close = openPopover(anchor, chooser.node, { label: 'Modelos', initialFocus: chooser.focus });
  if (state.menu) state.menu.items = list.map((t) => t.name);
}

/** Endereços digitados num campo de destinatários do modelo → { list } ou { error }. */
function templatePeople(text) {
  const { list, invalid } = parseAddresses(text);
  if (invalid.length) return { error: `Endereço inválido: ${invalid.slice(0, 3).join(', ')}${invalid.length > 3 ? '…' : ''}` };
  return { list };
}

/** Grava pelo main → o modelo salvo, ou lança (com a mensagem do main). */
async function saveTemplate(data) {
  const value = cleanTemplate(await call('templateSave', data));
  if (!value) throw new Error('Não foi possível salvar o modelo.');
  if (templatesCache) {
    const list = templatesCache.list.filter((t) => t.id !== value.id);
    templatesCache = { ...templatesCache, list: [value, ...list] };
  }
  return value;
}

/**
 * "Salvar esta mensagem como modelo…": nome (do assunto, sem Re:/Enc:), assunto e o texto antes da assinatura e da
 * citação (composeParts: ficam de fora); destinatários só com "Guardar também os destinatários".
 */
async function saveTemplateModal() {
  const c = state.compose;
  if (!c) return;
  try {
    await loadTemplates(); // a lista atual, para o nome repetido aparecer já no modal
  } catch {}
  if (state.compose !== c) return;
  const strip = (s) => {
    let out = s;
    for (let i = 0; i < 5 && (RE_PREFIX.test(out) || FWD_PREFIX.test(out)); i++) out = out.replace(RE_PREFIX, '').replace(FWD_PREFIX, '').trim();
    return out;
  };
  const rawSubject = field('subject').value.replace(/[\r\n]+/g, ' ').trim();
  const subject = composeKind(c) === 'new' ? rawSubject : strip(rawSubject);
  const body = composeParts(field('body').value).body;
  const name = el('input', { id: 'template-name', class: 'input', type: 'text', maxlength: String(TEMPLATE_NAME_MAX), autocomplete: 'off', spellcheck: 'true' });
  name.value = [...templateName(strip(rawSubject))].slice(0, TEMPLATE_NAME_MAX).join('');
  const people = el('input', { id: 'template-recipients', type: 'checkbox' });
  const error = el('p', { class: 'modal-error', role: 'alert', hidden: true });
  const fail = (text) => {
    error.textContent = text;
    error.hidden = false;
  };
  let busy = false;
  const save = async () => {
    if (busy) return;
    const value = templateName(name.value);
    const problem = templateNameProblem(value);
    if (problem) {
      fail(problem);
      name.focus();
      return;
    }
    const data = { name: value, subject, body };
    if (people.checked) {
      for (const key of ['to', 'cc', 'bcc']) {
        const r = templatePeople(field(key).value);
        if (r.error) return fail(r.error);
        data[key] = r.list;
      }
    }
    if (!subject && !body.trim() && !(data.to && data.to.length + data.cc.length + data.bcc.length)) return fail('O modelo está vazio: escreva o assunto ou o texto.');
    busy = true;
    error.hidden = true;
    try {
      const saved = await saveTemplate(data);
      if (state.modal && state.modal.kind === 'template-save') closeModal(true);
      toast(['Modelo “', el('bdi', { text: saved.name }), '” salvo.']);
    } catch (err) {
      fail(err.message);
    } finally {
      busy = false;
    }
  };
  name.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      save();
    }
  });
  const card = el('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'modal-title' }, [
    el('h2', { id: 'modal-title', text: 'Salvar como modelo' }),
    el('p', { class: 'modal-text', text: 'O assunto e o texto ficam guardados para as próximas mensagens, em qualquer conta de e-mail. A assinatura e a citação ficam de fora.' }),
    el('label', { class: 'field' }, [el('span', { text: 'Nome do modelo' }), name]),
    el('label', { class: 'check-line' }, [people, el('span', { text: 'Guardar também os destinatários' })]),
    el('p', { class: 'modal-hint', text: 'Use [colchetes] para campos a preencher, ex.: [nome do cliente]. No editor, Tab vai de um campo ao outro.' }),
    error,
    el('div', { class: 'modal-actions' }, [
      el('button', { id: 'template-save-cancel', class: 'btn ghost', type: 'button', text: 'Cancelar', onclick: () => closeModal(false) }),
      el('button', { id: 'template-save-ok', class: 'btn primary', type: 'button', text: 'Salvar modelo', onclick: save }),
    ]),
  ]);
  showModal('template-save', card, { initialFocus: '#template-name', restoreFocus: () => $('#compose-templates') });
  name.select();
}

/**
 * "Gerenciar modelos": a lista (Editar, Excluir com confirmação na linha) e Novo modelo; editar e criar trocam o
 * conteúdo do modal por um formulário (nome, assunto, texto, Para/Cc/Cco com sugestões) com Voltar e Salvar. Mudanças
 * em outra tela de e-mail (evento 'templates') refazem a lista.
 */
async function templatesModal() {
  try {
    await loadTemplates();
  } catch (err) {
    toastError('Não foi possível abrir os modelos', err);
    return;
  }
  const body = el('div', { class: 'tpl-manage' });
  const heading = el('h2', { id: 'modal-title', text: 'Modelos' });
  const card = el('div', { class: 'modal wide tpl-modal', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'modal-title' }, [heading, body]);
  let view = 'list';
  let busy = false;
  const list = () => (templatesCache ? templatesCache.list : []);

  function showList(focusId = null) {
    view = 'list';
    // Na lista não há nada por salvar (o formulário foi salvo, ou a pessoa voltou sem salvar): o aviso de e-mail novo e o
    // "Desfazer" de um toast podem fechar o modal
    if (isOpen()) state.modal.dirty = false;
    heading.textContent = 'Modelos';
    const error = el('p', { class: 'modal-error', role: 'alert', hidden: true });
    const rowsBox = el('div', { class: 'tpl-rows', role: 'list', 'aria-label': 'Modelos' });
    const rowOf = (t) => {
      const confirmBox = el('div', { class: 'tag-confirm', hidden: true });
      const edit = el('button', { class: 'btn ghost small tpl-edit', type: 'button', text: 'Editar', 'aria-label': `Editar o modelo ${t.name}`, onclick: () => showForm(t) });
      const remove = el('button', { class: 'btn ghost small tpl-delete', type: 'button', text: 'Excluir', 'aria-label': `Excluir o modelo ${t.name}` });
      remove.addEventListener('click', () => {
        confirmBox.replaceChildren(
          el('p', { class: 'modal-text' }, ['Excluir o modelo “', el('bdi', { text: t.name }), '”? Isso não pode ser desfeito.']),
          el('div', { class: 'modal-actions' }, [
            el('button', { class: 'btn ghost small tpl-confirm-cancel', type: 'button', text: 'Cancelar', onclick: () => {
              confirmBox.hidden = true;
              remove.focus();
            } }),
            el('button', { class: 'btn danger small tpl-confirm-ok', type: 'button', text: 'Excluir', onclick: async () => {
              if (busy) return;
              busy = true;
              let gone = false;
              try {
                await call('templateDelete', { id: t.id });
                gone = true;
                toast(['Modelo “', el('bdi', { text: t.name }), '” excluído.']);
              } catch (err) {
                // já excluído em outra tela: some da lista do mesmo jeito
                gone = err.code === 'not-found';
                if (!gone) {
                  error.textContent = err.message;
                  error.hidden = false;
                }
              } finally {
                busy = false;
              }
              if (!gone) return;
              const items = list();
              const at = items.findIndex((x) => x.id === t.id);
              const next = items[at + 1] || items[at - 1] || null;
              if (templatesCache) templatesCache = { ...templatesCache, list: items.filter((x) => x.id !== t.id) };
              if (view === 'list' && isOpen()) showList(next ? next.id : null);
            } }),
          ]),
        );
        confirmBox.hidden = false;
        $('.tpl-confirm-cancel', confirmBox).focus();
      });
      return el('div', { class: 'tpl-row', role: 'listitem', 'data-id': t.id }, [
        el('div', { class: 'tpl-line' }, [
          el('div', { class: 'tpl-info' }, [el('bdi', { class: 'tpl-name', text: t.name }), el('bdi', { class: 'tpl-subject', text: t.subject || '(sem assunto)' })]),
          edit,
          remove,
        ]),
        confirmBox,
      ]);
    };
    const items = list();
    rowsBox.replaceChildren(...(items.length ? items.map(rowOf) : [el('p', { class: 'tags-empty', text: 'Nenhum modelo ainda. Crie o primeiro abaixo ou, no editor, salve a mensagem que você repete.' })]));
    const create = el('button', { id: 'template-new', class: 'btn ghost', type: 'button', disabled: items.length >= TEMPLATES_MAX, onclick: () => showForm(null) }, [icon('plus'), el('span', { text: 'Novo modelo' })]);
    body.replaceChildren(
      el('p', { class: 'modal-text', text: 'Valem para todas as contas de e-mail deste computador. A assinatura de cada conta entra sozinha.' }),
      rowsBox,
      el('div', { class: 'tpl-new' }, [create, items.length >= TEMPLATES_MAX ? el('span', { class: 'modal-hint', text: 'Limite de 100 modelos.' }) : null]),
      error,
      el('div', { class: 'modal-actions' }, [el('button', { id: 'templates-close', class: 'btn primary', type: 'button', text: 'Pronto', onclick: () => closeModal(true) })]),
    );
    const again = focusId && rowsBox.querySelector(`.tpl-row[data-id="${CSS.escape(focusId)}"] .tpl-edit`);
    (again || (items.length ? rowsBox.querySelector('.tpl-edit') : create)).focus();
  }

  function showForm(t) {
    view = 'form';
    heading.textContent = t ? 'Editar modelo' : 'Novo modelo';
    const input = (id, label, value, attrs = {}) => {
      const node = el('input', { id, class: 'input', type: 'text', autocomplete: 'off', ...attrs });
      node.value = value || '';
      return { node, wrap: el('label', { class: 'field' }, [el('span', { text: label }), node]) };
    };
    const name = input('tpl-edit-name', 'Nome', t ? t.name : '', { maxlength: String(TEMPLATE_NAME_MAX), spellcheck: 'true' });
    const subject = input('tpl-edit-subject', 'Assunto', t ? t.subject : '', { maxlength: '998', spellcheck: 'true' });
    const text = el('textarea', { id: 'tpl-edit-body', class: 'input tpl-body', rows: '8', spellcheck: 'true', 'aria-label': 'Texto do modelo' });
    text.value = t ? t.body : '';
    const people = {};
    const rows = [];
    for (const [key, label] of [['to', 'Para'], ['cc', 'Cc'], ['bcc', 'Cco']]) {
      const f = input(`tpl-edit-${key}`, label, t ? addrListInput(t[key]) : '', { spellcheck: 'false', maxlength: '10000' });
      const listbox = el('div', { id: `tpl-edit-${key}-suggest`, class: 'suggest-list', role: 'listbox', 'aria-label': 'Sugestões de endereços', hidden: true });
      attachSuggest(f.node, listbox, { token: () => addressToken(f.node), onPick: (who, span) => pickAddress(f.node, who, span || addressToken(f.node)) });
      people[key] = f.node;
      rows.push(el('div', { class: 'tpl-person' }, [f.wrap, listbox]));
    }
    const error = el('p', { class: 'modal-error', role: 'alert', hidden: true });
    const fail = (msg, focus = null) => {
      error.textContent = msg;
      error.hidden = false;
      if (focus) focus.focus();
    };
    const back = () => showList(t ? t.id : null);
    const save = async () => {
      if (busy) return;
      const value = templateName(name.node.value);
      const problem = templateNameProblem(value, t ? t.id : null);
      if (problem) return fail(problem, name.node);
      const data = { ...(t ? { id: t.id } : {}), name: value, subject: subject.node.value.replace(/[\r\n]+/g, ' ').trim(), body: text.value.replace(/\r\n?/g, '\n') };
      for (const key of ['to', 'cc', 'bcc']) {
        const r = templatePeople(people[key].value);
        if (r.error) return fail(r.error, people[key]);
        data[key] = r.list;
      }
      if (!data.subject && !data.body.trim() && !(data.to.length + data.cc.length + data.bcc.length)) return fail('O modelo está vazio: escreva o assunto ou o texto.', subject.node);
      busy = true;
      error.hidden = true;
      try {
        const saved = await saveTemplate(data);
        toast(['Modelo “', el('bdi', { text: saved.name }), '” salvo.']);
        busy = false;
        await refresh(saved.id);
      } catch (err) {
        busy = false;
        fail(err.message);
      }
    };
    body.replaceChildren(
      name.wrap,
      subject.wrap,
      el('label', { class: 'field' }, [el('span', { text: 'Texto' }), text]),
      el('p', { class: 'modal-hint', text: 'Use [colchetes] para campos a preencher, ex.: [nome do cliente]. A assinatura da conta entra sozinha no editor.' }),
      el('div', { class: 'tpl-people' }, rows),
      el('p', { class: 'modal-hint', text: 'Destinatários são opcionais: entram só nos campos vazios do editor.' }),
      error,
      el('div', { class: 'modal-actions' }, [
        el('button', { id: 'tpl-edit-back', class: 'btn ghost', type: 'button', text: 'Voltar', onclick: back }),
        el('button', { id: 'tpl-edit-save', class: 'btn primary', type: 'button', text: 'Salvar', onclick: save }),
      ]),
    );
    name.node.focus();
  }

  const isOpen = () => !!state.modal && state.modal.kind === 'templates' && state.modal.card === card;
  const listSig = () => JSON.stringify(list().map((t) => [t.id, t.name, t.subject]));
  const focusedRow = () => {
    const row = document.activeElement && document.activeElement.closest ? document.activeElement.closest('.tpl-row') : null;
    return row && card.contains(row) ? row.dataset.id : null;
  };
  /** Pede a lista de novo; refaz a da tela se mudou (ou para pôr o foco num modelo, depois de salvar). */
  async function refresh(focusId = null) {
    const before = listSig();
    try {
      await loadTemplates();
    } catch {}
    if (!isOpen()) return;
    if (focusId) showList(focusId);
    else if (view === 'list' && listSig() !== before) showList(focusedRow());
  }

  // Esc no formulário volta para a lista (o que foi digitado ali se perde); na lista, fecha
  card.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && view === 'form' && !event.defaultPrevented) {
      event.preventDefault();
      event.stopPropagation();
      showList();
    } else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && view === 'form') {
      event.preventDefault();
      event.stopPropagation();
      $('#tpl-edit-save', card).click();
    }
  });
  showModal('templates', card, { restoreFocus: () => $('#compose-templates') });
  if (state.modal) {
    state.modal.card = card;
    // Outra tela mudou os modelos: a lista se refaz (o formulário aberto fica como está)
    state.modal.refresh = () => {
      if (view === 'list') refresh();
    };
  }
  showList();
}

/** Evento 'templates' do main: os modelos mudaram (nesta ou noutra tela de e-mail). */
function onTemplatesChanged(rev) {
  templatesRev = rev;
  if (state.modal && state.modal.kind === 'templates' && typeof state.modal.refresh === 'function') state.modal.refresh();
}

// ---------- eventos do main ----------

const early = [];
function onEvent(name, data) {
  if (!state.ready) {
    early.push([name, data]);
    return;
  }
  handleEvent(name, data);
}

function handleEvent(name, data) {
  switch (name) {
    case 'state':
      setConn(data);
      break;
    case 'unread': {
      const n = data && Number.isInteger(data.inbox) ? Math.max(0, data.inbox) : null;
      if (n == null) break;
      const inbox = folderByPath(inboxPath());
      if (inbox) inbox.unseen = n;
      state.inboxUnseen = n;
      if (openPath() === inboxPath() && !state.list.search) state.list.unseen = n;
      renderFolders();
      renderListHead();
      renderFilterBar();
      break;
    }
    case 'changed':
      if (!data || typeof data.folder !== 'string') break;
      scheduleFolders();
      // Lista com erro de recusa do servidor (BYE numa mensagem danificada…): só o "Tentar de novo" repete — cada aviso
      // da pasta (frequente na Entrada) bateria no mesmo erro, com conexões novas
      if (data.folder === openPath() && !state.list.search && !(state.list.error && state.list.error.code === 'protocol')) {
        // com a lista carregando, a resposta em voo pode ser de antes da mudança: recarrega quando ela chegar
        if (state.list.loading) state.list.stale = true;
        else scheduleListRefresh();
      }
      // A conversa aberta pode ter ganhado uma mensagem: na pasta par (a minha resposta em Enviados) refaz já; na própria
      // pasta, a recarga da lista diz se chegou uma da conversa (syncConvWithList) — numa busca a lista não recarrega
      if (state.conv && (data.folder === (state.conv.relatedFolder || relatedPath(state.conv.folder)) || (data.folder === state.conv.folder && state.list.search))) scheduleConvRefresh();
      break;
    case 'prefs':
      if (data && typeof data.conversations === 'boolean') applyConversations(data.conversations);
      // Painel recolhido mudou noutra tela (ou é o eco da gravação daqui, que já está aplicada): sem animação
      if (data && typeof data.foldersCollapsed === 'boolean' && !paneSaves) applyFoldersCollapsed(data.foldersCollapsed);
      // Larguras (1.8): idem; no meio de um arrasto daqui, a resposta da gravação traz as duas
      if (data && data.paneWidths && !widthsBusy()) applyPaneWidths(data.paneWidths);
      break;
    case 'pointer':
      onPointerEvent(data);
      break;
    case 'body-key':
      if (data) onBodyKey(data.key);
      break;
    case 'templates':
      // Modelos (1.6.0) mudaram nesta ou noutra tela de e-mail: só a revisão vem; a lista é pedida quando aparece
      if (data && Number.isInteger(data.rev)) onTemplatesChanged(data.rev);
      break;
    case 'sent-copy':
      // Envio já aceito pelo servidor; a cópia em Enviados (gravada depois, em segundo plano) falhou
      if (data && data.ok === false) {
        toast(data.code === 'not-found' ? 'A mensagem foi enviada, mas a pasta Enviados não foi encontrada no servidor.' : 'A mensagem foi enviada, mas a cópia não foi gravada em Enviados.', { error: true, sticky: true });
      }
      break;
    case 'config':
      if (data && data.archive) scheduleFolders();
      break;
    case 'open':
      openFromNotification(data);
      break;
    case 'scheduled':
      // Agendados (1.6.0) mudaram (agendado, saiu, falhou…): a contagem do painel; a visão aberta recarrega
      applyScheduledSummary(data);
      refreshScheduledSoon();
      break;
    case 'folder-changed':
      onFolderChanged(data);
      break;
    case 'link':
      onLink(data);
      break;
    case 'account':
      if (state.info && data) {
        if (typeof data.name === 'string') state.info.name = data.name;
        if (typeof data.color === 'string') state.info.color = data.color;
        // Nome do remetente e assinatura editados pela barra (ou por esta tela): o próximo e-mail já sai com eles
        if (typeof data.displayName === 'string') state.info.displayName = data.displayName;
        if (typeof data.signature === 'string') state.info.signature = data.signature;
        if ('sig' in data) state.info.sig = cleanSigSummary(data.sig);
        if (typeof data.sigBlock === 'string') state.info.sigBlock = data.sigBlock;
        if (Number.isInteger(data.contactsCount)) state.info.contactsCount = data.contactsCount;
        // Servidor, porta ou usuário editados (1.7): outra caixa — o esvaziar pendente e os "Desfazer" de antes saem
        const box = boxText(data.box);
        if (box) {
          const before = boxText(state.info.box);
          state.info.box = box;
          if (before && before !== box) onBoxChanged(before);
        }
        renderAccount();
        renderComposeSig();
        if (Array.isArray(data.tags)) onTagsChanged(cleanTags(data.tags));
      }
      break;
    default:
  }
}

/**
 * Pasta renomeada (to) ou apagada (to null) por esta conta (evento do main): o editor que responde ou encaminha uma
 * mensagem dela passa ao caminho novo (apagada: a resposta perde a marca de respondida e o encaminhar, os anexos do
 * original); a pasta aberta segue o nome novo (apagada: volta para a Entrada); as pastas recarregam. As subpastas
 * seguem a mãe quando o separador dela é conhecido.
 */
function onFolderChanged(data) {
  const from = data && typeof data.from === 'string' && data.from ? data.from : null;
  const to = data && typeof data.to === 'string' && data.to ? data.to : null;
  if (!from || from === to) return;
  const known = state.folders.find((f) => f.path === from);
  const delim = known && typeof known.delimiter === 'string' && known.delimiter ? known.delimiter : '';
  // undefined = não é desta pasta; null = apagada; texto = caminho novo
  const moved = (path) => {
    if (typeof path !== 'string') return undefined;
    if (path === from) return to;
    if (delim && path.startsWith(from + delim)) return to ? to + path.slice(from.length) : null;
    return undefined;
  };
  const c = state.compose;
  if (c && c.replyTo) {
    const next = moved(c.replyTo.folder);
    if (next !== undefined) c.replyTo = next ? { ...c.replyTo, folder: next } : null;
  }
  if (c && c.forward) {
    const next = moved(c.forward.folder);
    if (next !== undefined) {
      c.forward = next ? { ...c.forward, folder: next } : null;
      renderComposeFiles();
    }
  }
  for (const path of Array.from(state.refusedFolders)) if (moved(path) !== undefined) state.refusedFolders.delete(path);
  // O menu aberto de uma pasta afetada fecha já (os itens dele são da pasta que mudou)
  const menuRow = state.menu && state.menu.folderMenu && state.menu.anchor && state.menu.anchor.closest ? state.menu.anchor.closest('.folder-row') : null;
  const menuPath = menuRow && menuRow.querySelector('.folder[data-path]') ? menuRow.querySelector('.folder[data-path]').dataset.path : null;
  if (menuPath && moved(menuPath) !== undefined) {
    closeMenu({ restore: false });
    focusFolder(openPath());
  }
  // A conversa aberta (a pasta dela ou a par renomeada/apagada) não vale mais: o leitor fica com a mensagem, sozinha
  const conv = state.conv;
  if (conv && (moved(conv.folder) !== undefined || (conv.relatedFolder && moved(conv.relatedFolder) !== undefined))) {
    state.conv = null;
    scheduleConvRefresh.cancel();
    if (state.openFolder && state.openFolder !== openPath()) closeReader({ keepSelection: true });
    else renderReader();
  }
  const open = moved(openPath());
  if (open !== undefined) setFolder(open || inboxPath(), { force: true });
  // Uma subárvore renomeada ou apagada chega como um evento por pasta: uma recarga só
  reloadFoldersSoon();
}

/** Clique numa notificação de e-mail novo: Entrada e, se for uma só, a mensagem aberta. */
async function openFromNotification(data) {
  // E-mail agendado (enviado, falhou, esperando a senha): abre Agendados, com ele no leitor se ainda estiver lá
  if (data && data.view === 'scheduled') {
    const id = typeof data.id === 'string' ? data.id : null;
    if (!state.started) {
      state.pendingOpen = { view: 'scheduled', id };
      return;
    }
    // Um modal com o que a pessoa escreveu (modelo, assinatura, pasta) fica: Agendados abre atrás dele
    closeModalIfClean();
    openScheduled({ id });
    return;
  }
  const path = data && typeof data.folder === 'string' && data.folder ? (data.folder === 'INBOX' ? inboxPath() : data.folder) : inboxPath();
  const uid = data && Number.isInteger(data.uid) && data.uid > 0 ? data.uid : null;
  if (!state.started) {
    state.pendingOpen = { folder: path, uid };
    return;
  }
  // Um modal com o que a pessoa escreveu (modelo, assinatura, pasta) fica: a mensagem abre atrás dele
  closeModalIfClean();
  if (path !== openPath() || state.list.search) setFolder(path, { force: true });
  else if (!uid) {
    setReaderWide(false); // "N e-mails novos": o que a pessoa quer ver é a lista (1.8)
    loadList({ keep: true });
  }
  if (uid) {
    state.selectedUid = uid;
    openMessage(uid);
    const reveal = () => revealRow(uid);
    setTimeout(reveal, 400);
  }
}

// ---------- teclado e cliques ----------

const isTyping = (target) => !!target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));

/**
 * Nome da tecla para o mapa: letra em minúscula, com "shift+" só quando o Shift está apertado — o Caps Lock não muda
 * nada (S maiúsculo sem Shift é "s") e Shift+U/Shift+S ficam para os filtros. As outras teclas vão como vêm
 * (em minúscula: "arrowdown", "delete", "/"); o Shift delas não conta (o "/" de alguns teclados precisa dele).
 */
function keyId(event) {
  const key = typeof event.key === 'string' ? event.key : '';
  if (/^[a-z]$/i.test(key)) return `${event.shiftKey ? 'shift+' : ''}${key.toLowerCase()}`;
  return key.length === 1 ? key : key.toLowerCase();
}

const openSelected = () => {
  if (state.selectedUid && state.selectedUid !== state.openUid) openMessage(state.selectedUid);
  else if (!state.selectedUid) moveSelection(1);
};
/**
 * Delete e V pela tecla: a linha selecionada quando ela não é da conversa aberta (j/↓ seguido da tecla antes de a
 * seleção abrir, nos 160 ms do scheduleOpen ou enquanto ela carrega — a 1.5.1 apagava a selecionada); senão, a
 * conversa ou mensagem aberta (convTarget). undefined = o padrão.
 */
function keyTarget() {
  const c = state.conv;
  const sel = state.selectedUid;
  if (!sel || !convView(c) || c.folder !== openPath()) return undefined;
  const row = rowOf(sel);
  const uids = row ? uidList(rowUids.get(row) || [sel]) : [];
  return uids.length && !uids.some((u) => c.folderUids.includes(u)) ? convTarget(uids) : undefined;
}
const deleteShown = () => convDelete(keyTarget());
const composeNew = () => openCompose({ mode: 'new' });
/** Atalhos da lista e do leitor (fora de campos de texto e do editor). */
const KEYMAP = new Map([
  ['arrowdown', () => moveSelection(1)],
  ['j', () => moveSelection(1)],
  ['arrowup', () => moveSelection(-1)],
  ['k', () => moveSelection(-1)],
  ['enter', openSelected],
  ['delete', deleteShown],
  ['backspace', deleteShown],
  ['/', () => $('#search').focus()],
  ['c', composeNew],
  ['n', composeNew],
  ['r', () => runAction('reply')],
  ['a', () => runAction('replyAll')],
  ['f', () => runAction('forward')],
  ['e', () => runAction('archive')],
  ['s', () => runAction('flag')],
  ['u', () => runAction('unread')],
  ['v', () => convMoveTo(keyTarget())],
  // Conversa (1.6.0): o bloco anterior e o seguinte
  ['[', () => stepBlock(-1)],
  [']', () => stepBlock(1)],
  // Filtros e etiquetas (1.6.0): Shift+U não lidas, Shift+S com estrela (o S sozinho, mesmo com Caps Lock, é a estrela)
  ['shift+u', () => toggleFilter('unseen')],
  ['shift+s', () => toggleFilter('flagged')],
  ['l', tagShown],
  // Leitura ampliada (1.8): esconde e mostra a lista e as pastas
  ['t', toggleReaderWide],
  // Seleção múltipla (1.7): x marca a escolhida; Shift+↑/↓ e Shift+J/K entram no modo com a vizinha
  ['x', toggleCursor],
  ['shift+arrowdown', () => extendBy(1)],
  ['shift+j', () => extendBy(1)],
  ['shift+arrowup', () => extendBy(-1)],
  ['shift+k', () => extendBy(-1)],
]);

// No modo de seleção (1.7): andar move só o cursor, x/Espaço marcam, Shift estende, Enter abre o cursor (sai do modo);
// buscar, escrever e os filtros como sempre. As teclas de ação valem para as marcadas (lotes); responder e os blocos da
// conversa (r/a/f/[/]) não fazem nada além de um aviso
const replyHint = () => toastOnce(REPLY_IN_SELECTION);
const SEL_KEYMAP = new Map([
  ['delete', () => runSelAction('sel-delete')],
  ['backspace', () => runSelAction('sel-delete')],
  ['e', () => runSelAction('sel-archive')],
  ['v', () => runSelAction('sel-move')],
  ['u', () => selSeenKey()],
  ['s', () => runSelAction('sel-flag')],
  ['l', () => runSelAction('sel-tags')],
  ['r', replyHint],
  ['a', replyHint],
  ['f', replyHint],
  ['[', replyHint],
  [']', replyHint],
  ['arrowdown', () => moveCursor(1)],
  ['j', () => moveCursor(1)],
  ['arrowup', () => moveCursor(-1)],
  ['k', () => moveCursor(-1)],
  ['shift+arrowdown', () => extendBy(1)],
  ['shift+j', () => extendBy(1)],
  ['shift+arrowup', () => extendBy(-1)],
  ['shift+k', () => extendBy(-1)],
  ['x', toggleCursor],
  [' ', toggleCursor],
  ['enter', openSelected],
  ['/', () => $('#search').focus()],
  ['c', composeNew],
  ['n', composeNew],
  ['shift+u', () => toggleFilter('unseen')],
  ['shift+s', () => toggleFilter('flagged')],
]);

// Agendados (1.6.0): só andar na lista, excluir e escrever (as teclas da mensagem não valem para um agendado)
const SCHED_KEYMAP = new Map([
  ['arrowdown', () => schedMove(1)],
  ['j', () => schedMove(1)],
  ['arrowup', () => schedMove(-1)],
  ['k', () => schedMove(-1)],
  ['delete', () => state.sched.open && runJobAction('delete')],
  ['backspace', () => state.sched.open && runJobAction('delete')],
  ['c', composeNew],
  ['n', composeNew],
  ['t', toggleReaderWide],
]);

const FOLDER_PANE_KEYS = new Set(['/', 'c', 'n']);
const FOLDER_NAV_KEYS = new Set(['arrowdown', 'arrowup', 'j', 'k']);

/** Tecla com o foco no corpo do e-mail (1.8; iframe isolado, que não a repassa: vem do main, body-keys.js): vale como se o
 * foco estivesse na página. */
function onBodyKey(key) {
  const active = document.activeElement;
  if (!active || active.id !== 'body-frame' || state.modal || state.menu || !['escape', 't', 'j', 'k'].includes(key)) return;
  document.body.dispatchEvent(new KeyboardEvent('keydown', { key: key === 'escape' ? 'Escape' : key, bubbles: true, cancelable: true }));
}

function onKeydown(event) {
  const mod = event.metaKey || event.ctrlKey;
  if (state.modal) {
    if (event.key === 'Escape') {
      event.preventDefault();
      closeModal(false);
    } else if (event.key === 'Tab') trapFocus(event);
    return;
  }
  // Arrastando uma divisória (1.8): Esc desiste (a largura volta) e nenhuma outra tecla age
  if (split) {
    event.preventDefault();
    if (event.key === 'Escape') endSplit({ cancel: true });
    return;
  }
  const box = composeEl();
  const inCompose = !box.hidden && box.contains(event.target);
  // ⌘/Ctrl+Enter envia só o editor que está à vista (aberto, não minimizado) e com o foco nele ou em lugar nenhum:
  // com o rascunho minimizado e o foco na lista, o atalho mandava uma mensagem pela metade sem perguntar. Com o Shift
  // (⌘⇧Enter) não envia: fica para o "Enviar mais tarde"
  const composeVisible = !box.hidden && !box.classList.contains('min');
  if (mod && event.key === 'Enter' && !event.shiftKey && state.compose && composeVisible && (inCompose || event.target === document.body)) {
    event.preventDefault();
    sendCompose();
    return;
  }
  // ⌘⇧Enter (Ctrl+Shift+Enter): enviar mais tarde (1.6.0); no editor de um agendado, reagendar
  if (mod && event.key === 'Enter' && event.shiftKey && !event.altKey && state.compose && composeVisible && (inCompose || event.target === document.body)) {
    event.preventDefault();
    scheduleCompose();
    return;
  }
  // ⌘⇧M (Ctrl+Shift+M): modelos do editor à vista (1.6.0)
  if (mod && event.shiftKey && !event.altKey && (event.code === 'KeyM' || lower(event.key) === 'm') && state.compose && composeVisible && (inCompose || event.target === document.body)) {
    event.preventDefault();
    openTemplates();
    return;
  }
  // ⌘B (macOS; o ⌃B fica para o cursor) / Ctrl+B: recolher ou mostrar as pastas (1.7). Vale também na busca e no editor
  // (o Chromium não usa ⌘B em campos de texto puro); com menu ou popover aberto, não (o modal já saiu acima). A tecla
  // física B só conta num teclado em que ela não é uma letra latina (no Dvorak ela é o X do ⌘X)
  if ((isMac() ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) && !event.shiftKey && !event.altKey && (lower(event.key) === 'b' || (event.code === 'KeyB' && !/^[a-z]$/i.test(event.key)))) {
    event.preventDefault();
    if (!state.menu && !event.repeat) togglePane();
    return;
  }
  if (event.key === 'Escape') {
    if (drawerOpen()) {
      closeDrawer({ focus: 'menu' });
      return;
    }
    if (event.target === $('#search')) {
      event.preventDefault();
      clearSearch();
      $('#search').blur();
      return;
    }
    if (inCompose) {
      composeEl().classList.add('min');
      state.compose.minimized = true;
      document.activeElement.blur();
      return;
    }
    // A seleção múltipla (1.7): limpa; o cursor fica escolhido e nada abre
    if (selecting() && !isTyping(event.target) && !state.menu) {
      event.preventDefault();
      clearSelection();
      return;
    }
    if (state.openUid && document.body.classList.contains('single')) {
      closeReader({ keepSelection: true });
      return;
    }
    if (inScheduled() && state.sched.selected && document.body.classList.contains('single')) {
      closeJobView();
      return;
    }
    // Leitura ampliada (1.8): a lista volta; a mensagem continua aberta
    if (wideNow() && !isTyping(event.target)) {
      event.preventDefault();
      setReaderWide(false);
      return;
    }
    // Por último, os filtros (o texto da busca fica)
    if (filtersOn() && !isTyping(event.target)) {
      event.preventDefault();
      clearFilters();
    }
    return;
  }
  if (isTyping(event.target) || inCompose) return;
  // ⌘Z (macOS) / Ctrl+Z: o último "Desfazer" de mover que está à vista (1.7), fora de campos e do editor; com menu
  // aberto, não. Sem nenhum, o atalho segue para o menu Editar (lá não faz nada fora de um campo)
  if ((isMac() ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) && !event.shiftKey && !event.altKey && (lower(event.key) === 'z' || (event.code === 'KeyZ' && !/^[a-z]$/i.test(event.key)))) {
    const undo = state.menu ? null : lastUndo();
    if (!undo) return;
    event.preventDefault();
    if (!event.repeat) undo.button.click();
    return;
  }
  // ⌘A (macOS) / Ctrl+A: marca todas as linhas carregadas (1.7). Só com o foco na lista (ou no cabeçalho e nos filtros
  // dela), no painel da seleção ou em lugar nenhum — nunca num campo, no editor (saíram acima), num menu, em Agendados,
  // fora de uma pasta, nem com texto do leitor selecionado: aí segue para o menu Editar, como antes. A página recebe a
  // tecla antes do menu nas três plataformas (keys-probe.md da 1.7), e o preventDefault o segura
  if ((isMac() ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) && !event.shiftKey && !event.altKey && (lower(event.key) === 'a' || (event.code === 'KeyA' && !/^[a-z]$/i.test(event.key)))) {
    if (state.menu || inScheduled() || !currentFolder() || !selectAllTarget(event.target)) return;
    event.preventDefault();
    if (!event.repeat) selectAllLoaded();
    return;
  }
  if (event.altKey || (mod && !['ArrowUp', 'ArrowDown'].includes(event.key))) return;
  // Com o foco no painel de pastas, as teclas da mensagem (Delete, E, V…) não agem na mensagem selecionada na lista: só
  // buscar e escrever. As de andar (j/k/↑/↓, como na 1.5.1 depois de clicar numa pasta) levam o foco para a lista e andam
  if (event.target && event.target.closest && event.target.closest('#folders-pane') && !FOLDER_PANE_KEYS.has(keyId(event))) {
    // Shift+J/K (1.7, estender a seleção) andam como j/k: levam o foco à lista
    if (!FOLDER_NAV_KEYS.has(keyId(event).replace(/^shift\+/, ''))) return;
    closeDrawer({ focus: 'none' }); // na gaveta: ela fecha e a lista atrás dela anda
    const list = $('#list');
    if (list && !list.hidden) list.focus({ preventScroll: true });
  }
  // Enter/espaço num botão ou link focado é do próprio botão
  if ((event.key === 'Enter' || event.key === ' ') && event.target.closest && event.target.closest('button, a, [role=button]')) return;
  const map = inScheduled() ? SCHED_KEYMAP : selecting() ? SEL_KEYMAP : KEYMAP;
  // Shift+↑/↓ estendem a seleção (1.7; keyId não conta o Shift das setas); em Agendados continuam sendo ↑/↓
  const id = keyId(event);
  const run = (event.shiftKey && (id === 'arrowup' || id === 'arrowdown') && map.get(`shift+${id}`)) || map.get(id);
  if (!run) return;
  run();
  event.preventDefault();
}

/** ⌘A marca as linhas com o foco na lista, no painel da seleção ou em lugar nenhum (sem texto do leitor selecionado). */
function selectAllTarget(target) {
  if (!target || !target.closest) return false;
  if (target.closest('#list-pane')) return true;
  if (selecting() && target.closest('#reader')) return true;
  if (wideNow()) return false; // a lista está fora da vista (1.8): o ⌘A não marca o que ninguém vê
  if (target !== document.body && target !== document.documentElement) return false;
  // Clicou no assunto ou no remetente do leitor (texto que se seleciona): o ⌘A é o "Selecionar tudo" de sempre
  const sel = document.getSelection();
  return selecting() || !(sel && sel.rangeCount && sel.anchorNode && $('#reader').contains(sel.anchorNode));
}

function trapFocus(event) {
  const root = $('#modal-root .modal');
  if (!root) return;
  // só os que estão à vista (um botão escondido no fim, como o "Apagar sugestões" sem sugestões, deixava o Tab sair)
  const items = Array.from(root.querySelectorAll('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled])')).filter((n) => (typeof n.checkVisibility === 'function' ? n.checkVisibility() : n.offsetParent !== null) && n.tabIndex >= 0);
  if (!items.length) return;
  const first = items[0];
  const last = items[items.length - 1];
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

function wire() {
  $('#menu-btn').append(icon('menu'));
  $('.search-icon').append(icon('search'));
  $('#search-clear').append(icon('close'));
  $('#identity-btn').append(icon('gear'));
  setIcon($('#compose-btn .ico-slot'), 'pen');
  $('#compose-min').append(icon('minimize'));
  setIcon($('#compose-max'), 'maximize');
  $('#compose-close').append(icon('close'));
  $('#compose-attach').append(icon('clip'));
  $('#compose-templates').append(icon('template'));
  $('#compose-discard').append(icon('trash'));
  $('#compose-later').append(icon('clock'));
  $('#compose-hint').textContent = `${isMac() ? '⌘' : 'Ctrl'}+Enter envia`;

  setIcon($('#pane-pin .ico-slot'), 'pin');
  wireSplits();
  const menuButton = $('#menu-btn');
  menuButton.addEventListener('click', onMenuButton);
  menuButton.addEventListener('dragover', onMenuDragOver);
  menuButton.addEventListener('dragleave', (event) => {
    if (!event.relatedTarget || !menuButton.contains(event.relatedTarget)) cancelMenuHold();
  });
  $('#drawer-backdrop').addEventListener('click', () => closeDrawer({ focus: 'none' }));
  $('#pane-pin').addEventListener('click', () => setFoldersCollapsed(false));
  // Tab (ou clique) saindo da gaveta para a lista, o leitor, o topo ou o editor fecha a gaveta; o "…" (popMenu), os
  // popovers e os modais abertos a partir dela ficam fora do #app e não fecham
  $('#folders-pane').addEventListener('focusout', (event) => {
    const to = event.relatedTarget;
    if (!drawerOpen() || !to || !to.closest || to.closest('#menu-btn')) return;
    if ($('#app').contains(to) && !$('#folders-pane').contains(to)) closeDrawer({ focus: 'none' });
  });
  $('#compose-btn').addEventListener('click', () => openCompose({ mode: 'new' }));
  $('#identity-btn').addEventListener('click', identityModal);

  const search = $('#search');
  search.addEventListener('input', syncSearchClear);
  search.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      runSearch(search.value, state.list.search ? state.list.search.body : false, { force: true });
    }
  });
  $('#search-clear').addEventListener('click', () => {
    clearSearch();
    search.focus();
  });

  const folders = $('#folders');
  folders.addEventListener('click', (event) => {
    if (event.target.closest('.folder-add, .folder-create')) {
      folderModal({ mode: 'create' });
      return;
    }
    const more = event.target.closest('.folder-more');
    if (more) {
      openFolderMenu(more.closest('.folder-row'));
      return;
    }
    if (event.target.closest('.folder[data-view="scheduled"]')) {
      openScheduled();
      return;
    }
    const button = event.target.closest('.folder[data-path]');
    if (button && !button.disabled && button.getAttribute('aria-disabled') !== 'true' && (!state.busyFolders.has(button.dataset.path) || (state.emptying && state.emptying.path === button.dataset.path))) setFolder(button.dataset.path);
  });
  // Botão direito numa pasta: o menu dela no ponto do clique (e não o menu de contexto da página). Agendados não tem
  folders.addEventListener('contextmenu', (event) => {
    const row = event.target.closest('.folder-row');
    if (!row || row.classList.contains('sched-row')) return;
    event.preventDefault();
    openFolderMenu(row, { x: event.clientX, y: event.clientY });
  });
  folders.addEventListener('keydown', (event) => {
    if (!((event.key === 'F10' && event.shiftKey) || event.key === 'ContextMenu')) return;
    const row = event.target.closest('.folder-row');
    if (!row || row.classList.contains('sched-row')) return;
    event.preventDefault();
    event.stopPropagation();
    openFolderMenu(row);
  });
  folders.addEventListener('dragover', (event) => {
    if (!isMailDrag(event)) return;
    event.preventDefault();
    event.paletteDrop = true;
    const target = dropTargetOf(event);
    event.dataTransfer.dropEffect = target ? 'move' : 'none';
    setDropTarget(target);
  });
  folders.addEventListener('dragleave', (event) => {
    if (!event.relatedTarget || !folders.contains(event.relatedTarget)) setDropTarget(null);
  });
  folders.addEventListener('drop', (event) => {
    event.preventDefault();
    event.paletteDrop = true;
    const target = isMailDrag(event) ? dropTargetOf(event) : null;
    setDropTarget(null);
    if (!target) return;
    let data = null;
    try {
      data = JSON.parse(event.dataTransfer.getData(DRAG_TYPE));
    } catch {
      data = null;
    }
    // Só o que saiu desta lista, neste arrasto: a marca do dragstart, a pasta aberta e mensagens que estão nela
    const token = dragToken;
    dragToken = null;
    const snap = dragSnap;
    dragSnap = null;
    if (!data || typeof data !== 'object' || !token || data.token !== token) return;
    // A seleção (1.7): as linhas do instantâneo do dragstart, em lote, se a lista e a pasta ainda são as dele
    if (data.kind === 'selection') {
      if (!snap || snap.token !== token || snap.folder !== openPath() || snap.list !== state.list || !selecting()) return;
      batch('move', { to: { folder: target.dataset.path } }, snap);
      if (drawerByDrag) closeDrawer({ focus: 'none' });
      return;
    }
    if (data.folder !== openPath() || !Array.isArray(data.uids) || data.uids.length > 500) return;
    const uids = uidList(data.uids);
    if (!uids.length || uids.length !== data.uids.length || !uids.every((u) => findMessage(u))) return;
    // Linha de conversa: vai a conversa inteira desta pasta
    if (uids.length > 1 && groupingHere()) convMove({ folder: target.dataset.path }, convTarget(uids));
    else moveMessages(uids, { folder: target.dataset.path });
    if (drawerByDrag) closeDrawer({ focus: 'none' });
  });

  const list = $('#list');
  list.addEventListener('click', (event) => {
    const job = event.target.closest('.msg[data-job]');
    if (job) {
      if (inScheduled() && job.dataset.job !== state.sched.selected) openJobView(job.dataset.job);
      return;
    }
    const row = event.target.closest('.msg[data-uid]');
    if (!row || row.classList.contains('skeleton')) return;
    // Seleção múltipla (1.7): no Mac o Ctrl-clique é o botão direito (o menu da linha; o click nem vem, mas por garantia
    // não abre); Shift, ⌘/Ctrl e a caixa da linha (no modo) marcam sem abrir
    if (isMac() && event.ctrlKey && !event.metaKey) return;
    if (selectionClick(row, event)) return;
    const uids = rowUids.get(row) || [Number(row.dataset.uid)];
    const folder = openPath();
    // A linha da conversa (ou mensagem) que já está aberta: nada muda. Outra linha que o motor juntou à conversa aberta
    // só expande o bloco dela (openMessage)
    const c = state.conv;
    const inConv = !!c && c.folder === folder && uids.some((u) => c.folderUids.includes(u));
    const shown = uids.includes(state.selectedUid) && (inConv || (state.openFolder === folder && uids.includes(state.openUid)));
    if (shown && !state.messageError) return;
    openMessage(initialUid(uids));
  });
  list.addEventListener('scroll', () => {
    if (list.scrollTop + list.clientHeight >= list.scrollHeight - 320) loadMore();
  }, { passive: true });
  // Botão direito numa linha (ou Shift+F10/tecla de menu na lista): o menu da mensagem, com as etiquetas
  list.addEventListener('contextmenu', (event) => {
    const row = event.target.closest('.msg[data-uid]');
    if (!row || row.classList.contains('skeleton')) return;
    event.preventDefault();
    openRowMenu(row, { x: event.clientX, y: event.clientY });
  });
  list.addEventListener('keydown', (event) => {
    if (!((event.key === 'F10' && event.shiftKey) || event.key === 'ContextMenu')) return;
    if (inScheduled()) return;
    const row = rowOf(state.selectedUid);
    if (!row) return;
    event.preventDefault();
    event.stopPropagation();
    openRowMenu(row);
  });
  // Arrastar a linha para uma pasta (fora da coluna única: lá as pastas são uma gaveta)
  list.addEventListener('dragstart', (event) => {
    const row = event.target.closest && event.target.closest('.msg[data-uid]');
    const folder = openPath();
    const uids = row ? uidList(rowUids.get(row) || [Number(row.dataset.uid)]).filter((u) => findMessage(u)) : [];
    if (!row || row.classList.contains('skeleton') || document.body.classList.contains('single') || !folder || !uids.length || !event.dataTransfer) {
      event.preventDefault();
      return;
    }
    event.dataTransfer.clearData();
    dragToken = newDragToken();
    dragSnap = null;
    event.dataTransfer.effectAllowed = 'move';
    // Linha marcada, no modo: vai a seleção inteira (a de fora vai sozinha, como na 1.6.0)
    if (selecting() && isPicked(uids)) {
      dragSnap = { ...selectionSnapshot(), token: dragToken };
      event.dataTransfer.setData(DRAG_TYPE, JSON.stringify({ token: dragToken, kind: 'selection' }));
      dragPill(event, batchUnit(dragSnap));
      return;
    }
    event.dataTransfer.setData(DRAG_TYPE, JSON.stringify({ folder, uids, token: dragToken }));
  });
  list.addEventListener('dragend', () => {
    setDropTarget(null);
    dragToken = null; // o drop (se houve) vem antes do dragend: depois do fim do arrasto a marca não vale mais
    dragSnap = null;
    cancelMenuHold();
    if (drawerByDrag) closeDrawer({ focus: 'none' }); // a gaveta que o arrasto abriu (solto fora ou numa pasta)
  });

  $('#reader').addEventListener('click', (event) => {
    const att = event.target.closest('.attachment [data-action]');
    if (att) {
      attachmentAction(att);
      return;
    }
    const tool = event.target.closest('#reader-actions [data-action], .meta-filter[data-action]');
    if (tool && !tool.disabled) {
      runAction(tool.dataset.action);
      return;
    }
    convClick(event.target);
  });
  // Bloco da conversa pelo teclado: Enter ou espaço expande
  $('#reader').addEventListener('keydown', (event) => {
    if ((event.key === 'Enter' || event.key === ' ') && event.target.closest && event.target.matches('.conv-row')) {
      event.preventDefault();
      event.stopPropagation();
      convClick(event.target);
    }
  });

  $('#compose-send').addEventListener('click', sendCompose);
  $('#compose-attach').addEventListener('click', attachFiles);
  $('#compose-templates').addEventListener('click', () => openTemplates());
  field('body').addEventListener('input', scheduleSigBand);
  // Campos [..] do modelo: Tab/Shift+Tab andam entre eles; a contagem do rodapé acompanha o que é digitado
  for (const name of ['subject', 'body']) {
    field(name).addEventListener('keydown', onFieldTab);
    field(name).addEventListener('input', scheduleFieldsHint);
  }
  for (const type of ['keydown', 'input', 'blur']) field('to').addEventListener(type, onFieldsBack);
  $('#compose-later').addEventListener('click', scheduleCompose);
  $('#compose-discard').addEventListener('click', discardCompose);
  $('#compose-close').addEventListener('click', closeCompose);
  $('#compose-min').addEventListener('click', () => {
    const box = composeEl();
    const min = !box.classList.contains('min');
    box.classList.toggle('min', min);
    if (state.compose) state.compose.minimized = min;
  });
  $('#compose-max').addEventListener('click', () => {
    const box = composeEl();
    const max = !box.classList.contains('max');
    box.classList.toggle('max', max);
    box.classList.remove('min');
    if (state.compose) state.compose.minimized = false;
    setIcon($('#compose-max'), max ? 'restore' : 'maximize');
    $('#compose-max').title = max ? 'Reduzir' : 'Ampliar';
  });
  $('.compose-head').addEventListener('click', (event) => {
    if (composeEl().classList.contains('min') && !event.target.closest('button')) restoreCompose();
  });
  $('#show-cc').addEventListener('click', () => {
    $('#cc-row').hidden = false;
    $('#show-cc').hidden = true;
    field('cc').focus();
  });
  $('#show-bcc').addEventListener('click', () => {
    $('#bcc-row').hidden = false;
    $('#show-bcc').hidden = true;
    field('bcc').focus();
  });
  wireAddressSuggest();
  for (const name of ['to', 'cc', 'bcc']) {
    field(name).addEventListener('blur', () => {
      if (state.compose) checkAddresses();
    });
    field(name).addEventListener('input', () => {
      if (field(name).classList.contains('invalid')) checkAddresses();
    });
  }

  document.addEventListener('keydown', onKeydown);
  wireFileDrop();
  // Fora os arquivos do computador (1.9), só as pastas recebem algo (uma mensagem arrastada da lista); nada que se solte
  // aqui navega a view (o main também barra)
  document.addEventListener('dragover', (event) => {
    event.preventDefault();
    if (event.paletteDrop) return;
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'none';
    setDropTarget(null);
  });
  document.addEventListener('drop', (event) => event.preventDefault());
  // Recarga (⌘R) com mensagem sendo escrita: o main mostra o mesmo diálogo de "sair da página?"
  window.addEventListener('beforeunload', (event) => {
    if (composeDirty()) {
      event.preventDefault();
      event.returnValue = '';
    }
  });
  matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => {
    if (state.content && state.content.kind === 'text') mountBody();
  });
  const single = matchMedia('(max-width: 720px)');
  const applySingle = () => document.body.classList.toggle('single', single.matches);
  // Na coluna única as ações da seleção vão para o cabeçalho da lista (o painel do leitor não aparece lá)
  single.addEventListener('change', () => {
    applySingle();
    if (selecting()) renderListHead();
    if (state.readerWide) {
      renderMenuButton();
      // Alargou de novo com uma que não abriu (ou carregando): a barra com o botão não existia na coluna única (1.8)
      if (!inSingle() && !$('#reader-actions .tool.wide')) renderReader();
    }
  });
  applySingle();
  narrowPane.addEventListener('change', onPaneWidth);
  renderMenuButton();
}

// ---------- estado para o smoke (só leitura do que a tela já mostra) ----------

Object.defineProperty(window, '__mailSmoke', {
  value: Object.freeze({
    state() {
      const frame = $('#body-frame');
      return {
        folder: openPath(),
        view: { ...state.view },
        folders: state.folders.map((f) => ({ path: f.path, name: f.name, special: f.special || null, unseen: typeof f.unseen === 'number' ? f.unseen : null, level: Number(f.level) || 0, parent: f.parent || null, noselect: !!f.noselect, noinferiors: !!f.noinferiors, delimiter: f.delimiter || null })),
        messages: state.list.messages.map((m) => ({ uid: m.uid, subject: m.subject || '', seen: !!m.seen, flagged: !!m.flagged, keywords: Array.isArray(m.keywords) ? m.keywords.slice() : [] })),
        // 1.6.0: filtros (como a tela guarda e como vão ao motor), etiquetas, canTag e as últimas sugestões mostradas
        filters: state.list.search ? { ...state.list.search.filters, contact: state.list.search.filters.contact ? state.list.search.filters.contact.address : null } : null,
        engineFilters: state.list.search && filtersOn(state.list.search.filters) ? engineFilters(state.list.search.filters) : null,
        tags: tagsList().map((t) => ({ id: t.id, keyword: t.keyword, name: t.name, tone: t.tone })),
        canTag: canTagHere(),
        messageKeywords: state.message && Array.isArray(state.message.keywords) ? state.message.keywords.slice() : null,
        suggestions: suggestions.slice(),
        suggestOpen: Array.from(document.querySelectorAll('.suggest-list:not([hidden])'), (l) => l.id),
        openUid: state.openUid,
        // Conversas (1.6.0): as linhas de várias mensagens (UIDs), os blocos do leitor, a pasta da aberta, a citação
        // recolhida do corpo e o agrupamento ligado
        convs: listConversations().filter((c) => c.members.length > 1).map((c) => c.members.map((m) => m.uid)),
        blocks: convView() ? convBlocks(state.conv).map((b) => ({ folder: b.folder, uid: b.uid, related: b.related, open: b.key === state.conv.openKey, fresh: state.conv.fresh.has(b.key), snippet: typeof b.m.snippet === 'string' ? b.m.snippet : null, seen: !!b.m.seen })) : [],
        convLoading: !!(state.conv && (state.conv.loading || state.conv.relatedLoading)),
        convError: state.conv && state.conv.error ? state.conv.error.code : null,
        openFolder: state.openFolder,
        quoteCollapsed: !!(state.content && state.content.collapsed),
        conversations: conversationsOn(),
        iframes: document.querySelectorAll('#reader iframe').length,
        iframe: frame ? { sandbox: frame.getAttribute('sandbox'), csp: frame.getAttribute('csp') } : null,
        // Guardião do corpo (1.7): iframe vazio fora do leitor enquanto há mensagem aberta
        keeper: (() => {
          const k = document.querySelector('iframe.body-keeper');
          return { present: !!k, sandbox: k ? k.getAttribute('sandbox') : null, csp: k ? k.getAttribute('csp') : null, inReader: !!(k && k.closest('#reader')) };
        })(),
        composeOpen: !!state.compose && !composeEl().hidden,
        banner: bannerState(),
        bannerText: $('#banner').hidden ? '' : $('#banner').textContent.trim(),
        search: state.list.search ? state.list.search.query : null,
        loading: state.list.loading,
        hasMore: !!state.list.nextCursor,
        remoteContent: state.content ? state.content.remote : 0,
        largeBody: !!(state.content && state.content.large),
        toasts: Array.from(document.querySelectorAll('#toasts .toast:not(.leaving) .toast-text'), (t) => t.textContent),
        // 1.7: o "Desfazer" que o ⌘Z/Ctrl+Z acionaria agora (o texto do aviso dele), ou null
        undo: (() => {
          const u = lastUndo();
          const t = u && u.node.querySelector('.toast-text');
          return t ? t.textContent : null;
        })(),
        remoteImages: state.remoteImages,
        modal: state.modal ? state.modal.kind : null,
        menu: state.menu ? { label: state.menu.label, items: state.menu.items.slice() } : null,
        modalError: (() => {
          const e = document.querySelector('#modal-root .modal-error:not([hidden])');
          return e ? e.textContent : null;
        })(),
        busyFolders: Array.from(state.busyFolders.keys()),
        // Esvaziar (1.7): o esvaziamento em curso e os rótulos dos botões do cabeçalho da lista
        emptying: state.emptying ? { path: state.emptying.path, done: state.emptying.done, expect: state.emptying.expect } : null,
        // A caixa (1.7): a da lista (vai no apagar de vez), a do main e quantas vezes a conta mudou de caixa nesta tela
        box: { list: state.list.box, info: state.info ? state.info.box || null : null, epoch: state.boxEpoch, open: { ...state.openGuard } },
        // Os botões dos avisos à vista ("Desfazer", "Continuar"), com o texto do aviso
        toastActions: Array.from(document.querySelectorAll('#toasts .toast:not(.leaving)'), (t) => ({ text: (t.querySelector('.toast-text') || {}).textContent || '', action: (t.querySelector('.toast-action') || {}).textContent || null })),
        listTools: Array.from(document.querySelectorAll('#list-head .list-tools button'), (b) => b.getAttribute('aria-label') || b.textContent.trim()),
        // Seleção múltipla (1.7): o modo, as linhas marcadas (chaves) e as UIDs, o cursor e a âncora; o painel do leitor
        selection: (() => {
          const sel = state.list.sel;
          const on = selecting();
          const picked = on ? rowLists().filter((l) => l.some((u) => sel.uids.has(u))) : [];
          return { mode: on, count: picked.length, rows: picked.map((l) => `u:${l[0]}`), uids: [...sel.uids].sort((a, b) => a - b), cursor: state.selectedUid, anchor: sel.anchor, status: ($('#sel-status') || {}).textContent || '' };
        })(),
        selPanel: (() => {
          const p = selecting() && selPanel && $('#reader').contains(selPanel.node) ? selPanel : null;
          return p ? { title: p.title.textContent, sub: p.summary.textContent, notes: Array.from(p.notes.children, (n) => n.textContent), keys: p.keys.textContent, actions: Array.from(p.node.querySelectorAll('#reader-actions [data-action]'), (b) => (b.disabled ? `${b.dataset.action}:off` : b.dataset.action)),
            tools: Array.from(p.node.querySelectorAll('#reader-actions [data-action]'), (b) => ({ action: b.dataset.action, label: ($('.lbl', b) || {}).textContent || '', title: b.title, aria: b.getAttribute('aria-label'), pressed: b.getAttribute('aria-pressed'), off: b.disabled })) } : null;
        })(),
        // Lotes da seleção (1.7): as pastas com lote na fila ou em curso e o aviso de progresso à vista
        batching: Array.from(batchFolders.keys()),
        progress: ($('#toasts .toast.progress .toast-text') || {}).textContent || null,
        dropTarget: dropTarget ? dropTarget.dataset.path || null : null,
        // Painel de pastas (1.7): o modo, a gaveta (e se o arrasto a abriu), o ≡ e o pontinho
        pane: (() => {
          const b = $('#menu-btn');
          const dot = $('.menu-dot', b);
          return { mode: paneMode(), collapsed: state.foldersCollapsed, drawer: drawerOpen(), byDrag: drawerByDrag, title: b.title, label: b.getAttribute('aria-label'), expanded: b.getAttribute('aria-expanded'), dot: dot && !dot.hidden ? dot.dataset.tone || null : null, animating: document.body.classList.contains('folders-anim') || document.body.classList.contains('folders-collapsing') };
        })(),
        // Larguras e leitura ampliada (1.8): o que está guardado, o que está na tela e o arrasto em curso
        layout: {
          widths: { ...state.paneWidths },
          folders: paneWidth('folders'),
          list: paneWidth('list'),
          reader: Math.round($('#reader').getBoundingClientRect().width),
          wide: wideNow(),
          dragging: split ? split.which : null,
          listShown: getComputedStyle($('#list-pane')).visibility === 'visible' && $('#list-pane').getClientRects().length > 0,
        },
        // Assinatura (1.6.0): o resumo, a faixa do editor e as prévias (iframes com sandbox e CSP)
        sig: richSig() ? { kind: richSig().kind, rev: richSig().rev, images: richSig().images } : null,
        sigBlock: SIG(),
        composeSig: (() => {
          const band = $('#compose-sig');
          return band && !band.hidden ? band.dataset.state || null : null;
        })(),
        composeSigRev: state.compose ? state.compose.sigRev : null,
        // Modelos (1.6.0): a última lista pedida, os campos [..] que sobram no editor e a dica do rodapé
        templates: templatesCache ? templatesCache.list.map((t) => ({ id: t.id, name: t.name, subject: t.subject })) : null,
        templatesRev,
        composeFields: state.compose ? fieldMatches().map((m) => m.text) : [],
        // Agendados (1.6.0): a contagem do painel, a lista da visão, o aberto, o editor de um agendado e o título dele
        scheduled: { count: state.sched.count, failed: state.sched.failed, shown: !!document.querySelector('#folders .sched-row'), alert: !!document.querySelector('#folders .sched-row .sched-alert:not([hidden])') },
        sched: inScheduled() ? state.sched.list.map((j) => ({ id: j.id, state: j.state, sendAt: j.sendAt, subject: j.subject || '', status: schedStatus(j).text, wait: j.wait || null, heldReason: j.heldReason || null, attachments: j.attachments || 0 })) : null,
        schedOpen: inScheduled() && state.sched.open ? { id: state.sched.open.id, state: state.sched.open.state, actions: Array.from(document.querySelectorAll('#reader-actions [data-saction]:not([data-saction="back"])'), (b) => (b.disabled ? `${b.dataset.saction}:off` : b.dataset.saction)), text: state.sched.open.message ? state.sched.open.message.text : '' } : null,
        schedHead: inScheduled() ? $('#list-head').textContent.trim() : null,
        composeJob: state.compose && state.compose.job ? { ...state.compose.job } : null,
        composeTitle: $('#compose-title') ? $('#compose-title').textContent : null,
        composeAttachments: state.compose ? state.compose.attachments.map((f) => ({ name: f.name, size: f.size })) : [],
        searchDisabled: $('#search').disabled,
        filterBarHidden: $('#filter-bar').hidden,
        composeFieldsHint: $('#compose-fields') && !$('#compose-fields').hidden ? $('#compose-fields').textContent : '',
        sigFrames: Array.from(document.querySelectorAll('.sig-frame'), (f) => ({ sandbox: f.getAttribute('sandbox'), csp: f.getAttribute('csp'), where: f.closest('#compose-sig') ? 'compose' : f.closest('#modal-root') ? 'modal' : 'other' })),
        ready: state.ready,
      };
    },
  }),
});

// ---------- início ----------

async function init() {
  wire();
  renderAccount();
  renderFolders();
  renderList();
  renderReader();
  // Assina antes de pedir o info(): eventos e resposta chegam na ordem em que o main mandou, então o que vier até a
  // resposta é mais velho que ela (estado/conta) e o que vier depois vale.
  api.onEvent(onEvent);
  api.setRemoteImages(false); // recarga da tela com imagens liberadas na mensagem anterior
  let info = null;
  try {
    info = await api.info();
  } catch {
    info = null;
  }
  const before = early.splice(0);
  if (!info) {
    $('#reader').replaceChildren(el('div', { class: 'reader-empty' }, [icon('alert', 'state-ico'), el('b', { text: 'Não foi possível abrir esta conta' }), el('p', { text: 'Recarregue a conta (⌘R / Ctrl+R) ou reabra o Palette.' })]));
    return;
  }
  state.info = info;
  state.info.tags = cleanTags(info.tags);
  // Painel recolhido (1.7) antes de as pastas chegarem, sem animação
  applyFoldersCollapsed(info.foldersCollapsed === true);
  applyPaneWidths(info.paneWidths);
  renderAccount();
  renderFilterBar();
  $('#compose-hint').textContent = `${isMac() ? '⌘' : 'Ctrl'}+Enter envia`;
  $('#compose-templates').title = `Modelos (${isMac() ? '⌘⇧M' : 'Ctrl+Shift+M'})`;
  $('#compose-later').title = `Enviar mais tarde (${isMac() ? '⌘⇧Enter' : 'Ctrl+Shift+Enter'})`;
  applyScheduledSummary(info.scheduled);
  setConn(info.state);
  state.ready = true;
  for (const [name, data] of before) {
    if (name === 'state' || name === 'account') continue; // o info() já trouxe o atual
    handleEvent(name, data);
  }
  for (const [name, data] of early.splice(0)) handleEvent(name, data);
  updateSearchPlaceholder();
  const listing = loadList();
  await loadFolders();
  updateSearchPlaceholder();
  if (openPath() === 'INBOX' && inboxPath() !== 'INBOX') setFolder(inboxPath(), { force: true });
  await listing;
  state.started = true;
  const pending = state.pendingOpen;
  state.pendingOpen = null;
  if (pending) openFromNotification(pending);
}

init();
