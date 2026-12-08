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
  file: svg('<path d="M13 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M13 2v7h7"/>'),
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
// antigas, mas o servidor não disse onde continuar
const freshList = () => ({ messages: [], nextCursor: null, total: null, unseen: null, loading: false, loadingMore: false, error: null, moreError: null, search: null, stale: false, skippedHead: 0, pages: [], emptyPages: 0, uidValidity: null, cursorLost: false });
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
  folder: 'INBOX',
  list: freshList(),
  selectedUid: null,
  openUid: null,
  message: null,
  messageLoading: false,
  messageError: null,
  content: null, // corpo preparado (Safe.prepare) da mensagem aberta
  remoteImages: false,
  compose: null,
  modal: null,
  ready: false, // info() respondeu: eventos passam a valer na hora
  started: false, // primeira carga (pastas e lista) terminou
  pendingOpen: null, // "abrir" de notificação chegado antes disso
};
const rows = new Map(); // uid → linha da lista (refeita só no que mudou)
let listToken = 0;
let openToken = 0;

const isMac = () => (state.info ? state.info.platform === 'darwin' : /Mac/.test(navigator.platform));
// A que não abre pelo nome (unreachable) nunca é a pasta aberta (pode ter o mesmo texto de uma que abre)
const folderByPath = (path) => state.folders.find((f) => f.path === path && !f.unreachable) || null;
const currentFolder = () => folderByPath(state.folder) || { path: state.folder, name: state.folder === 'INBOX' ? 'Entrada' : state.folder, special: state.folder === 'INBOX' ? 'inbox' : null };
const inboxPath = () => (state.folders.find((f) => f.special === 'inbox') || { path: 'INBOX' }).path;
const special = () => currentFolder().special;
const outgoingFolder = () => special() === 'sent' || special() === 'drafts';
const findMessage = (uid) => state.list.messages.find((m) => m.uid === uid) || null;
const ownAddress = () => lower(state.info && state.info.email);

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
  throw err;
}

// ---------- avisos (toasts) ----------

/**
 * Aviso rápido. sticky = fica até o usuário fechar (no X): para o que ele precisa ver mesmo tendo saído de perto
 * (envio com destinatário recusado, cópia em Enviados não gravada, senha do SMTP recusada). Até 3 passageiros e 3
 * fixos: o mais antigo de cada tipo sai primeiro. → função que tira o aviso (o fixo que ficou velho sai sozinho).
 */
function toast(text, { error = false, sticky = false } = {}) {
  const box = $('#toasts');
  const node = el('div', { class: `toast${error ? ' error' : ''}${sticky ? ' sticky' : ''}`, role: error ? 'alert' : 'status' }, [icon(error ? 'alert' : 'check'), el('span', { class: 'toast-text', text })]);
  const dismiss = () => {
    if (node.classList.contains('leaving')) return;
    node.classList.add('leaving');
    setTimeout(() => node.remove(), 250);
  };
  if (sticky) node.append(el('button', { class: 'toast-x', type: 'button', title: 'Fechar', 'aria-label': 'Fechar aviso', onclick: dismiss }, [icon('close')]));
  box.append(node);
  const alive = Array.from(box.children).filter((n) => !n.classList.contains('leaving'));
  const kind = alive.filter((n) => n.classList.contains('sticky') === sticky);
  while (kind.length > 3) kind.shift().remove();
  if (!sticky) setTimeout(dismiss, error ? 7000 : 3500);
  return dismiss;
}
const toastError = (prefix, err) => toast(`${prefix}: ${err && err.message ? err.message : 'erro desconhecido'}`, { error: true });

// ---------- modais próprios ----------

function closeModal(result = false) {
  const modal = state.modal;
  if (!modal) return;
  state.modal = null;
  $('#modal-root').replaceChildren();
  if (modal.resolve) modal.resolve(result);
  if (modal.restoreFocus && modal.restoreFocus.isConnected) modal.restoreFocus.focus();
}

function showModal(kind, card, { resolve = null, initialFocus = null } = {}) {
  closeModal(false);
  const backdrop = el('div', { class: 'modal-backdrop' }, [card]);
  backdrop.addEventListener('mousedown', (event) => {
    if (event.target === backdrop) closeModal(false);
  });
  state.modal = { kind, resolve, restoreFocus: document.activeElement };
  $('#modal-root').replaceChildren(backdrop);
  (initialFocus ? $(initialFocus, card) : card.querySelector('input, textarea, button'))?.focus();
}

/** Confirmação: resolve true (OK) ou false (Cancelar, Esc, clique fora). Destrutiva começa no Cancelar. */
function confirmModal({ title, text, detail = '', okLabel = 'OK', cancelLabel = 'Cancelar', danger = false }) {
  return new Promise((resolve) => {
    const card = el('div', { class: 'modal', role: 'alertdialog', 'aria-modal': 'true', 'aria-labelledby': 'modal-title' }, [
      el('h2', { id: 'modal-title', text: title }),
      text && el('p', { class: 'modal-text', text }),
      detail && el('p', { class: 'modal-detail', text: detail }),
      el('div', { class: 'modal-actions' }, [
        el('button', { id: 'confirm-cancel', class: 'btn ghost', type: 'button', text: cancelLabel, onclick: () => closeModal(false) }),
        el('button', { id: 'confirm-ok', class: danger ? 'btn danger' : 'btn primary', type: 'button', text: okLabel, onclick: () => closeModal(true) }),
      ]),
    ]);
    showModal('confirm', card, { resolve, initialFocus: danger ? '#confirm-cancel' : '#confirm-ok' });
  });
}

function identityModal() {
  const info = state.info;
  if (!info) return;
  const name = el('input', { id: 'identity-name', class: 'input', type: 'text', maxlength: '100', autocomplete: 'off', spellcheck: 'false', placeholder: 'Ex.: Ana Souza' });
  name.value = info.displayName || '';
  const signature = el('textarea', { id: 'identity-signature', class: 'input', rows: '5', maxlength: '2000', spellcheck: 'true', placeholder: 'Ex.: Ana Souza · Financeiro · (11) 5555-0000' });
  signature.value = info.signature || '';
  const error = el('p', { class: 'modal-error', role: 'alert', hidden: true });
  const save = el('button', { id: 'identity-save', class: 'btn primary', type: 'button', text: 'Salvar' });
  save.addEventListener('click', async () => {
    save.disabled = true;
    error.hidden = true;
    let ok = false;
    try {
      ok = await api.updateIdentity({ displayName: name.value.trim().slice(0, 100), signature: signature.value.replace(/\r\n?/g, '\n').slice(0, 2000) });
    } catch {
      ok = false;
    }
    if (!ok) {
      save.disabled = false;
      error.textContent = 'Não foi possível salvar. Tente de novo.';
      error.hidden = false;
      return;
    }
    info.displayName = name.value.trim().slice(0, 100);
    info.signature = signature.value.replace(/\r\n?/g, '\n').slice(0, 2000);
    renderAccount();
    closeModal(true);
    toast('Identidade salva');
  });
  const card = el('div', { class: 'modal wide', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'modal-title' }, [
    el('h2', { id: 'modal-title', text: 'Nome e assinatura' }),
    el('p', { class: 'modal-text', text: `Como suas mensagens saem de ${info.email || 'esta conta'}.` }),
    el('label', { class: 'field' }, [el('span', { text: 'Nome do remetente' }), name]),
    el('label', { class: 'field' }, [el('span', { text: 'Assinatura' }), signature]),
    el('p', { class: 'modal-hint', text: 'A assinatura entra no fim de cada mensagem nova, depois de "-- ". Servidores e senha: edite a conta pela barra lateral (botão direito no ícone da conta).' }),
    error,
    el('div', { class: 'modal-actions' }, [el('button', { id: 'identity-cancel', class: 'btn ghost', type: 'button', text: 'Cancelar', onclick: () => closeModal(false) }), save]),
  ]);
  showModal('identity', card, { initialFocus: '#identity-name' });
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
    if (state.openUid && state.messageError && state.messageError.code !== 'canceled') openMessage(state.openUid);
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
}
const scheduleFolders = debounce(loadFolders, 1200);

function adjustUnseen(path, delta) {
  const folder = folderByPath(path);
  if (folder && typeof folder.unseen === 'number') folder.unseen = Math.max(0, folder.unseen + delta);
  if (path === state.folder && typeof state.list.unseen === 'number' && !state.list.search) state.list.unseen = Math.max(0, state.list.unseen + delta);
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

function folderNode(folder) {
  if (isGroup(folder)) return folderGroupNode(folder);
  const key = folderKey(folder);
  let node = folderNodes.get(key);
  if (!node) {
    node = el('button', { class: 'folder', type: 'button', 'data-path': folder.path }, [el('span', { class: 'ico-slot' }), el('span', { class: 'name' }), el('span', { class: 'count' })]);
    folderNodes.set(key, node);
  }
  // Não abre (nome fora do padrão, ou o servidor disse que não existe): continua focável (aria-disabled, não disabled)
  // para o teclado e o leitor de tela chegarem ao motivo, no title
  const refused = !folder.unreachable && state.refusedFolders.has(folder.path);
  const blocked = !!folder.unreachable || refused;
  const count = !blocked && showCount(folder);
  const on = folder.path === state.folder && !blocked;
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
  const countText = count ? (folder.unseen > 9999 ? '9999+' : folder.unseen.toLocaleString('pt-BR')) : '';
  if ($('.count', node).textContent !== countText) $('.count', node).textContent = countText;
  $('.count', node).hidden = !count;
  return node;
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

function renderFolders() {
  const box = $('#folders');
  if (!state.foldersLoaded) {
    if (state.foldersError) {
      // A Entrada continua na tela (e clicável); o erro fica embaixo dela, com "Tentar de novo"
      const keep = folderNode(fallbackInbox());
      for (const key of folderNodes.keys()) if (folderNodes.get(key) !== keep) folderNodes.delete(key);
      reconcile(box, [keep, foldersErrorBox()]);
    } else if (!box.querySelector('.skeleton')) {
      folderNodes.clear();
      box.replaceChildren(...Array.from({ length: 6 }, () => el('div', { class: 'folder skeleton' }, [el('span', { class: 'sk sk-ico' }), el('span', { class: 'sk sk-line' })])));
    }
    return;
  }
  foldersErrorNode = null;
  const nodes = [];
  const keys = new Set();
  const hasSpecial = state.folders.some((f) => f.special);
  let labeled = false;
  for (const folder of state.folders) {
    const key = folderKey(folder);
    if (keys.has(key)) continue;
    keys.add(key);
    // "Pastas" antes da primeira pasta comum da raiz (as subpastas da Entrada ou de uma especial ficam junto dela)
    if (!folder.special && hasSpecial && !labeled && !(Number(folder.level) > 0)) {
      folderLabel = folderLabel || el('div', { class: 'folders-label', text: 'Pastas' });
      nodes.push(folderLabel);
      labeled = true;
    }
    nodes.push(folderNode(folder));
  }
  for (const key of folderNodes.keys()) if (!keys.has(key)) folderNodes.delete(key);
  if (!nodes.length) nodes.push(el('p', { class: 'folders-empty', text: 'Nenhuma pasta.' }));
  reconcile(box, nodes);
}

function setFolder(path, { force = false } = {}) {
  if (!path) return;
  closeDrawer();
  if (path === state.folder && !state.list.search && !force) {
    loadList({ keep: true });
    return;
  }
  state.folder = path;
  $('#search').value = '';
  state.list = freshList();
  rows.clear();
  syncSearchClear();
  closeReader();
  updateSearchPlaceholder();
  renderFolders();
  loadList();
}

function updateSearchPlaceholder() {
  const name = currentFolder().name || 'pasta';
  $('#search').placeholder = `Buscar em ${name}`;
  $('#search').setAttribute('aria-label', `Buscar em ${name}`);
}

// ---------- gaveta de pastas (janela estreita) ----------

function openDrawer() {
  document.body.classList.add('drawer-open');
  $('#drawer-backdrop').hidden = false;
  $('#menu-btn').setAttribute('aria-expanded', 'true');
}
function closeDrawer() {
  if (!document.body.classList.contains('drawer-open')) return;
  document.body.classList.remove('drawer-open');
  $('#drawer-backdrop').hidden = true;
  $('#menu-btn').setAttribute('aria-expanded', 'false');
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

/** Carrega a 1ª página (ou a busca). keep = recarga em segundo plano: mantém o que já está na tela e a seleção. */
async function loadList({ keep = false } = {}) {
  const token = ++listToken;
  const list = state.list;
  const folder = state.folder;
  const search = list.search;
  const limit = keep && !search ? Math.min(100, Math.max(50, list.messages.length)) : 50;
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
  try {
    const page = search
      ? await call('search', { folder, query: search.query, body: !!search.body, limit: 100 })
      : await call('list', { folder, cursor: null, limit });
    if (token !== listToken) return;
    const fresh = Array.isArray(page && page.messages) ? page.messages.filter((m) => m && Number.isInteger(m.uid)) : [];
    const next = search ? null : parseCursor(page.nextCursor);
    const prev = parseCursor(prevCursor);
    const validity = typeof page.uidValidity === 'string' ? page.uidValidity : next ? next.v : null;
    const sameFolder = !validity || ((!list.uidValidity || list.uidValidity === validity) && (!prev || prev.v === validity));
    if (keep && !search && next && sameFolder && (list.messages.length || prev)) {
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
        list.nextCursor = page.nextCursor;
        list.pages = [];
        list.moreError = null;
        list.cursorLost = false;
        list.emptyPages = !list.messages.length ? 1 : 0;
      }
    } else {
      list.messages = fresh;
      list.nextCursor = search ? null : page.nextCursor || null;
      list.pages = [];
      list.moreError = null;
      list.cursorLost = !search && !!page.cursorLost;
      list.emptyPages = !list.messages.length && list.nextCursor ? 1 : 0;
    }
    if (validity) list.uidValidity = validity;
    list.skippedHead = skippedOf(page);
    list.total = typeof page.total === 'number' ? page.total : null;
    list.unseen = typeof page.unseen === 'number' ? page.unseen : null;
    list.error = null;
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
    if (token === listToken) {
      list.loading = false;
      renderList();
      fillViewport();
      if (list.stale) {
        list.stale = false;
        scheduleListRefresh();
      }
    }
  }
}
const scheduleListRefresh = debounce(() => loadList({ keep: true }), 400);

/**
 * Próxima página (rolagem infinita). Página que não trouxe nada (o servidor recusou entregar todas) conta em
 * emptyPages: depois de AUTO_EMPTY_PAGES seguidas, só o botão "Carregar mais" (force) continua — rolar ou a lista curta
 * não pedem página atrás de página sozinhos. Depois de um erro, também só o botão ("Tentar de novo"): rolar não repete
 * (no BYE do servidor, cada tentativa abre duas conexões).
 */
async function loadMore({ force = false } = {}) {
  const list = state.list;
  if (!list.nextCursor || list.loadingMore || list.loading || list.search) return;
  if (!force && (list.moreError || list.emptyPages >= AUTO_EMPTY_PAGES)) return;
  if (force) list.emptyPages = 0;
  const token = listToken;
  const folder = state.folder;
  const cursor = list.nextCursor;
  list.loadingMore = true;
  list.moreError = null;
  if (list.messages.length) renderListFoot();
  else renderList();
  try {
    const page = await call('list', { folder, cursor, limit: 50 });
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
  if (!list.nextCursor || list.loadingMore || list.loading || list.moreError || list.emptyPages >= AUTO_EMPTY_PAGES) return;
  if (box.scrollHeight <= box.clientHeight + 120) loadMore();
}

let listHeadSig = '';
function renderListHead() {
  const head = $('#list-head');
  const list = state.list;
  const folder = currentFolder();
  const sig = JSON.stringify([folder.path, folder.name, list.search, list.loading, list.total, list.unseen, list.search ? list.messages.length : 0]);
  if (sig === listHeadSig) return;
  listHeadSig = sig;
  const parts = [];
  if (list.search) {
    const found = list.loading ? 'Buscando…' : plural(list.messages.length, 'encontrada', 'encontradas');
    parts.push(el('div', { class: 'list-title' }, [
      el('h2', { text: 'Resultados' }),
      el('span', { class: 'list-sub', text: `“${list.search.query}” em ${folder.name || folder.path} · ${found}` }),
    ]));
    parts.push(el('div', { class: 'list-tools' }, [
      el('button', {
        class: `chip${list.search.body ? ' on' : ''}`,
        type: 'button',
        title: 'Buscar também no texto das mensagens (pode demorar em caixas grandes)',
        text: 'No corpo também',
        'aria-pressed': list.search.body ? 'true' : 'false',
        onclick: () => runSearch(list.search.query, !list.search.body),
      }),
      el('button', { class: 'icon-btn small', type: 'button', title: 'Limpar busca (Esc)', 'aria-label': 'Limpar busca', onclick: () => clearSearch() }, [icon('close')]),
    ]));
  } else {
    const sub = [];
    if (typeof list.total === 'number') sub.push(plural(list.total, 'mensagem', 'mensagens'));
    if (typeof list.unseen === 'number' && list.unseen > 0) sub.push(plural(list.unseen, 'não lida', 'não lidas'));
    parts.push(el('div', { class: 'list-title' }, [el('h2', { text: folder.name || folder.path }), el('span', { class: 'list-sub', text: sub.join(' · ') })]));
    parts.push(el('div', { class: 'list-tools' }, [
      el('button', {
        class: `icon-btn small${list.loading ? ' spinning' : ''}`,
        type: 'button',
        title: 'Atualizar',
        'aria-label': 'Atualizar',
        onclick: () => {
          loadList({ keep: true });
          scheduleFolders();
        },
      }, [icon('refresh')]),
    ]));
  }
  head.replaceChildren(...parts);
}

function createRow(uid) {
  return el('div', { class: 'msg', role: 'option', 'data-uid': String(uid), 'aria-selected': 'false' }, [
    el('span', { class: 'msg-av', 'aria-hidden': 'true' }),
    el('div', { class: 'msg-main' }, [
      el('div', { class: 'msg-top' }, [el('span', { class: 'msg-from' }), el('span', { class: 'msg-date' })]),
      el('div', { class: 'msg-bottom' }, [el('span', { class: 'msg-subject' }), el('span', { class: 'msg-flags' })]),
    ]),
  ]);
}

function updateRow(row, m, outgoing) {
  let who;
  let avatarKey;
  if (outgoing) {
    const to = Array.isArray(m.to) ? m.to : [];
    who = to.length ? `Para: ${addrLabel(to[0])}${to.length > 1 ? ` +${to.length - 1}` : ''}` : 'Sem destinatário';
    avatarKey = to.length ? to[0].address || to[0].name : '';
  } else {
    who = addrLabel(m.from) || 'Sem remetente';
    avatarKey = m.from ? m.from.address || m.from.name : '';
  }
  const subject = m.subject && String(m.subject).trim() ? String(m.subject) : '(sem assunto)';
  const sig = [who, subject, m.date, !!m.seen, !!m.flagged, !!m.answered, !!m.hasAttachments].join('\u0001');
  if (row.dataset.sig !== sig) {
    row.dataset.sig = sig;
    row.classList.toggle('unread', !m.seen);
    row.classList.toggle('flagged', !!m.flagged);
    const av = $('.msg-av', row);
    av.textContent = initials(outgoing ? addrLabel((m.to || [])[0]) : addrLabel(m.from));
    av.style.setProperty('--c', colorVar(avatarKey));
    $('.msg-from', row).textContent = who;
    $('.msg-from', row).title = outgoing ? (m.to || []).map(addrFull).join(', ') : addrFull(m.from);
    $('.msg-date', row).textContent = listDate(m.date);
    $('.msg-date', row).title = fullDate(m.date);
    $('.msg-subject', row).textContent = subject;
    const flags = $('.msg-flags', row);
    flags.replaceChildren();
    if (m.answered) flags.append(icon('reply', 'answered'));
    if (m.hasAttachments) flags.append(icon('clip', 'attach'));
    if (m.flagged) flags.append(icon('starFill', 'star'));
    row.setAttribute('aria-label', `${m.seen ? '' : 'Não lida. '}${who}. ${subject}. ${listDate(m.date)}`);
  }
  const selected = m.uid === state.selectedUid;
  row.classList.toggle('selected', selected);
  row.setAttribute('aria-selected', selected ? 'true' : 'false');
}

function listState(kind, title, text, action) {
  return el('div', { class: `list-state ${kind}` }, [
    icon(kind === 'error' ? 'alert' : kind === 'search' ? 'search' : FOLDER_ICONS[special()] || 'inbox', 'state-ico'),
    el('b', { text: title }),
    text && el('p', { text }),
    action,
  ]);
}

function renderList() {
  renderListHead();
  const box = $('#list');
  const list = state.list;
  const scroll = box.scrollTop;
  box.setAttribute('aria-busy', list.loading ? 'true' : 'false');
  if (!list.messages.length) {
    rows.clear();
    box.scrollTop = 0;
    if (list.loading) box.replaceChildren(...Array.from({ length: 9 }, () => el('div', { class: 'msg skeleton' }, [el('span', { class: 'sk sk-av' }), el('div', { class: 'msg-main' }, [el('span', { class: 'sk sk-line w60' }), el('span', { class: 'sk sk-line w90' })])])));
    else if (list.error) {
      const offline = ['offline', 'connect', 'auth', 'tls-pin', 'tls-untrusted', 'tls-expired'].includes(list.error.code);
      box.replaceChildren(listState('error', offline ? 'Conta sem conexão' : 'Não foi possível carregar', list.error.message, el('button', { class: 'btn ghost small', type: 'button', text: 'Tentar de novo', onclick: () => loadList() })));
    } else if (!list.search && (list.nextCursor || list.loadingMore) && !skippedTotal() && !list.emptyPages && !list.moreError) {
      // Lista esvaziada aqui (arquivou/apagou as que estavam na tela) com mais antigas no servidor: busca a próxima
      box.replaceChildren(...Array.from({ length: 3 }, () => el('div', { class: 'msg skeleton' }, [el('span', { class: 'sk sk-av' }), el('div', { class: 'msg-main' }, [el('span', { class: 'sk sk-line w60' }), el('span', { class: 'sk sk-line w90' })])])));
      if (!list.loadingMore) queueMicrotask(() => loadMore());
    } else if (!list.search && (list.nextCursor || list.loadingMore)) {
      // As mais novas vieram todas recusadas pelo servidor, mas há mensagens mais antigas
      const skipped = skippedTotal();
      const more = list.loadingMore
        ? el('div', { class: 'list-foot' }, [el('span', { class: 'spinner small' }), el('span', { text: 'Carregando mais…' })])
        : list.moreError
          ? el('div', { class: 'list-foot' }, [el('span', { text: list.moreError.message }), el('button', { class: 'link-btn', type: 'button', text: 'Tentar de novo', onclick: () => loadMore({ force: true }) })])
          : el('button', { class: 'btn ghost small', type: 'button', text: 'Carregar mais antigas', onclick: () => loadMore({ force: true }) });
      const title = skipped ? 'O servidor não entregou as mensagens mais recentes' : `Nada em ${currentFolder().name || 'esta pasta'} por enquanto`;
      box.replaceChildren(listState('empty', title, skipped ? `${skippedText(skipped)}. Elas podem estar danificadas no servidor.` : '', more));
    } else if (list.search) {
      // A busca achou, mas o servidor não entregou: dizer quantas (senão parece que não achou nada)
      const skipped = skippedTotal();
      const where = list.search.body ? '' : ' no assunto, remetente ou destinatário';
      if (skipped) box.replaceChildren(listState('search', 'O servidor não entregou o resultado', `${plural(skipped, 'mensagem encontrada', 'mensagens encontradas')} com “${list.search.query}”, mas o servidor não ${skipped === 1 ? 'a entregou' : 'as entregou'} (${skipped === 1 ? 'pode estar danificada' : 'podem estar danificadas'} no servidor).`));
      else box.replaceChildren(listState('search', 'Nada encontrado', `Nenhuma mensagem com “${list.search.query}”${where}.`));
    } else {
      const skipped = skippedTotal();
      box.replaceChildren(listState('empty', `Nada em ${currentFolder().name || 'esta pasta'}`, skipped ? `${skippedText(skipped)}.` : special() === 'inbox' ? 'Quando chegar e-mail, ele aparece aqui.' : ''));
    }
    return;
  }
  const outgoing = outgoingFolder();
  const keepUids = new Set();
  const nodes = [];
  for (const m of list.messages) {
    let row = rows.get(m.uid);
    if (!row) {
      row = createRow(m.uid);
      rows.set(m.uid, row);
    }
    keepUids.add(m.uid);
    updateRow(row, m, outgoing);
    nodes.push(row);
  }
  for (const uid of rows.keys()) if (!keepUids.has(uid)) rows.delete(uid);
  nodes.push(listFoot());
  reconcile(box, nodes);
  box.scrollTop = scroll;
}

const skippedTotal = () => (state.list.skippedHead || 0) + state.list.pages.reduce((n, p) => n + (p.skipped || 0), 0);
const skippedText = (n) => `${plural(n, 'mensagem', 'mensagens')} que o servidor não entregou`;

function listFoot() {
  const list = state.list;
  if (list.loadingMore) return el('div', { class: 'list-foot' }, [el('span', { class: 'spinner small' }), el('span', { text: 'Carregando mais…' })]);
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
  for (const [uid, row] of rows) {
    const selected = uid === state.selectedUid;
    row.classList.toggle('selected', selected);
    row.setAttribute('aria-selected', selected ? 'true' : 'false');
  }
}

function revealRow(uid) {
  const row = rows.get(uid);
  if (row) row.scrollIntoView({ block: 'nearest' });
}

const scheduleOpen = debounce((uid) => {
  if (uid === state.selectedUid && uid !== state.openUid) openMessage(uid);
}, 160);

function moveSelection(delta) {
  const messages = state.list.messages;
  if (!messages.length) return;
  const index = messages.findIndex((m) => m.uid === state.selectedUid);
  const next = index < 0 ? 0 : Math.max(0, Math.min(messages.length - 1, index + delta));
  const uid = messages[next].uid;
  if (uid === state.selectedUid) return;
  state.selectedUid = uid;
  markSelection();
  revealRow(uid);
  scheduleOpen(uid);
  if (next >= messages.length - 5) loadMore();
}

// ---------- busca ----------

function syncSearchClear() {
  $('#search-clear').hidden = !$('#search').value && !state.list.search;
}

function runSearch(query, body = false) {
  const text = String(query || '').trim().slice(0, 200);
  if (!text) {
    clearSearch();
    return;
  }
  $('#search').value = text;
  state.list = { ...freshList(), search: { query: text, body: !!body } };
  rows.clear();
  syncSearchClear();
  loadList();
}

function clearSearch() {
  const had = !!state.list.search;
  $('#search').value = '';
  if (had) {
    state.list = freshList();
    rows.clear();
  }
  syncSearchClear();
  if (had) loadList();
}

// ---------- leitor ----------

function closeReader({ keepSelection = false } = {}) {
  openToken++;
  scheduleOpen.cancel();
  revokeImages();
  state.openUid = null;
  if (!keepSelection) state.selectedUid = null;
  state.message = null;
  state.content = null;
  state.messageError = null;
  state.messageLoading = false;
  document.body.classList.remove('reading');
  markSelection();
  renderReader();
}

function revokeImages() {
  if (!state.remoteImages) return;
  state.remoteImages = false;
  api.setRemoteImages(false);
}

async function openMessage(uid, { markSeen = true } = {}) {
  if (!Number.isInteger(uid) || uid <= 0) return;
  const token = ++openToken;
  scheduleOpen.cancel();
  revokeImages();
  const folder = state.folder;
  state.openUid = uid;
  state.selectedUid = uid;
  state.message = null;
  state.content = null;
  state.messageError = null;
  state.messageLoading = true;
  document.body.classList.add('reading');
  markSelection();
  renderReader();
  try {
    const message = await call('open', { folder, uid, markSeen });
    if (token !== openToken) return;
    state.message = message;
    try {
      state.content = Safe.prepare(message);
    } catch {
      state.content = Safe.prepare({ html: null, text: message.text || '' });
    }
    const row = findMessage(uid);
    if (row && !row.seen && message.seen) {
      row.seen = true;
      adjustUnseen(folder, -1);
    }
  } catch (err) {
    if (token !== openToken) return;
    state.messageError = err;
    if (err.code === 'not-found') {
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
      toolButton('junk', inJunk ? 'inbox' : 'junk', inJunk ? 'Não é spam' : 'Spam', { title: inJunk ? 'Não é spam (mover para a Entrada)' : 'Mover para o Spam' }),
      inTrash
        ? toolButton('deleteForever', 'trash', 'Apagar de vez', { danger: true, key: isMac() ? '⌫' : 'Del' })
        : toolButton('delete', 'trash', 'Apagar', { title: 'Mover para a Lixeira', key: isMac() ? '⌫' : 'Del' }),
    ]),
    el('div', { class: 'tool-group' }, [
      toolButton('unread', message.seen ? 'mail' : 'mailOpen', message.seen ? 'Não lida' : 'Lida', { title: message.seen ? 'Marcar como não lida' : 'Marcar como lida', key: 'U' }),
      toolButton('flag', message.flagged ? 'starFill' : 'star', message.flagged ? 'Com estrela' : 'Estrela', { title: message.flagged ? 'Tirar a estrela' : 'Marcar com estrela', key: 'S', on: !!message.flagged }),
    ]),
  ]);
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
  if (!state.openUid) {
    box.replaceChildren(el('div', { class: 'reader-empty' }, [
      icon('mailOpen', 'state-ico'),
      el('b', { text: 'Nenhuma mensagem aberta' }),
      el('p', { text: 'Escolha uma mensagem na lista.' }),
      el('p', { class: 'keys', text: `↑ ↓ navegam · Enter abre · ${isMac() ? '⌫' : 'Del'} apaga · R responde · C escreve` }),
    ]));
    return;
  }
  if (state.messageLoading || (!state.message && !state.messageError)) {
    box.replaceChildren(el('div', { class: 'reader-loading' }, [
      el('span', { class: 'sk sk-line w70 tall' }),
      el('div', { class: 'sk-meta' }, [el('span', { class: 'sk sk-av big' }), el('div', {}, [el('span', { class: 'sk sk-line w40' }), el('span', { class: 'sk sk-line w60' })])]),
      el('span', { class: 'sk sk-block' }),
    ]));
    return;
  }
  if (state.messageError) {
    const err = state.messageError;
    box.replaceChildren(el('div', { class: 'reader-empty' }, [
      icon('alert', 'state-ico'),
      el('b', { text: err.code === 'not-found' ? 'Esta mensagem não existe mais' : 'Não foi possível abrir a mensagem' }),
      el('p', { text: err.code === 'not-found' ? 'Ela foi movida ou apagada em outro aparelho.' : err.message }),
      err.code !== 'not-found' && el('button', { class: 'btn ghost small', type: 'button', text: 'Tentar de novo', onclick: () => openMessage(state.openUid) }),
    ]));
    return;
  }
  const m = state.message;
  const content = state.content || (state.content = Safe.prepare({ html: null, text: m.text || '' }));
  const from = m.from || null;
  const replyTo = Array.isArray(m.replyTo) ? m.replyTo.filter((a) => a && a.address) : [];
  const replyDiffers = replyTo.length > 0 && !(from && replyTo.length === 1 && lower(replyTo[0].address) === lower(from.address));
  const subject = m.subject && String(m.subject).trim() ? String(m.subject) : '(sem assunto)';
  const attachments = visibleAttachments(m);
  const meta = el('div', { class: 'meta' }, [
    el('span', { class: 'meta-av', 'aria-hidden': 'true', text: initials(addrLabel(from)) }),
    el('div', { class: 'meta-lines' }, [
      el('div', { class: 'meta-from' }, [
        el('b', { class: 'selectable', text: from ? from.name || from.address : 'Sem remetente' }),
        from && from.name && from.address && el('span', { class: 'addr selectable', text: `<${from.address}>` }),
      ]),
      recipientsLine('Para', m.to, 'to'),
      recipientsLine('Cc', m.cc, 'cc'),
      recipientsLine('Cco', m.bcc, 'bcc'),
      replyDiffers && recipientsLine('Responder para', replyTo, 'reply-to'),
    ]),
    el('time', { class: 'meta-date', text: fullDate(m.date), datetime: toDate(m.date) ? toDate(m.date).toISOString() : null }),
  ]);
  $('.meta-av', meta).style.setProperty('--c', colorVar(from ? from.address || from.name : ''));
  const scroll = el('div', { class: 'reader-scroll' }, [
    el('div', { class: 'reader-head' }, [el('h1', { class: 'subject selectable', text: subject }), meta]),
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
  ]);
  const wrap = el('div', { id: 'body-wrap', class: `body-wrap ${content.kind}` });
  box.replaceChildren(readerActions(m), scroll, wrap);
  mountBody();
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

function mountBody() {
  const wrap = $('#body-wrap');
  if (!wrap || !state.content) return;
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
  state.remoteImages = true;
  api.setRemoteImages(true);
  // Barreira: as mensagens deste renderer chegam ao main em ordem; quando info() volta, a liberação já valeu
  try {
    await api.info();
  } catch {
    // segue: no pior caso a primeira imagem é recusada pela sessão
  }
  if (state.openUid !== uid || !state.remoteImages) return;
  const bar = $('#images-bar');
  if (bar) bar.hidden = true;
  mountBody();
}

// ---------- ações sobre a mensagem ----------

function selectAfterRemoval(index) {
  const messages = state.list.messages;
  const next = messages[index] || messages[index - 1] || null;
  if (next) openMessage(next.uid);
  else closeReader();
}

const MOVE_DONE = { trash: 'Movida para a Lixeira', archive: 'Arquivada', junk: 'Movida para o Spam', inbox: 'Movida para a Entrada' };

async function moveMessage(uid, to) {
  const folder = state.folder;
  const index = state.list.messages.findIndex((m) => m.uid === uid);
  const message = findMessage(uid);
  if (index >= 0) {
    state.list.messages.splice(index, 1);
    if (message && !message.seen) adjustUnseen(folder, -1);
    if (typeof state.list.total === 'number') state.list.total = Math.max(0, state.list.total - 1);
    renderList();
  }
  if (state.openUid === uid || state.selectedUid === uid) selectAfterRemoval(Math.max(0, index));
  try {
    await call('move', { folder, uids: [uid], to });
    toast(MOVE_DONE[to] || 'Mensagem movida');
  } catch (err) {
    toastError('Não foi possível mover', err);
    if (folder === state.folder) loadList({ keep: true });
  }
  scheduleFolders();
}

async function deleteMessage(uid) {
  if (!uid) return;
  if (special() !== 'trash') {
    moveMessage(uid, 'trash');
    return;
  }
  const message = findMessage(uid) || (state.message && state.message.uid === uid ? state.message : null);
  const subject = message && message.subject ? `“${message.subject}”` : 'Esta mensagem';
  const ok = await confirmModal({
    title: 'Apagar de vez?',
    text: `${subject} será apagada do servidor para sempre. Não dá para desfazer.`,
    okLabel: 'Apagar de vez',
    danger: true,
  });
  if (!ok) return;
  const folder = state.folder;
  const index = state.list.messages.findIndex((m) => m.uid === uid);
  if (index >= 0) {
    state.list.messages.splice(index, 1);
    renderList();
  }
  if (state.openUid === uid || state.selectedUid === uid) selectAfterRemoval(Math.max(0, index));
  try {
    await call('deleteForever', { folder, uids: [uid] });
    toast('Apagada de vez');
  } catch (err) {
    toastError('Não foi possível apagar', err);
    if (folder === state.folder) loadList({ keep: true });
  }
  scheduleFolders();
}

async function setFlag(uid, flag, on) {
  const folder = state.folder;
  const row = findMessage(uid);
  const open = state.message && state.message.uid === uid ? state.message : null;
  const key = flag === '\\Seen' ? 'seen' : 'flagged';
  const before = row ? row[key] : open ? open[key] : null;
  const apply = (value) => {
    if (row) row[key] = value;
    if (open) open[key] = value;
  };
  apply(on);
  if (key === 'seen' && before !== on && row) adjustUnseen(folder, on ? -1 : 1);
  renderList();
  refreshReaderActions();
  try {
    await call('setFlags', { folder, uids: [uid], add: on ? [flag] : [], remove: on ? [] : [flag] });
  } catch (err) {
    apply(before);
    if (key === 'seen' && before !== on && row) adjustUnseen(folder, on ? 1 : -1);
    renderList();
    refreshReaderActions();
    toastError('Não foi possível marcar', err);
  }
}

function refreshReaderActions() {
  const bar = $('#reader-actions');
  if (bar && state.message) bar.replaceWith(readerActions(state.message));
}

function runAction(action) {
  const m = state.message;
  const uid = state.openUid;
  if (action === 'back') return closeReader({ keepSelection: true });
  if (!m || !uid) return;
  switch (action) {
    case 'reply':
    case 'replyAll':
    case 'forward':
      return openReply(action, m);
    case 'archive':
      if (special() === 'archive' || special() === 'all') return;
      return moveMessage(uid, 'archive');
    case 'junk':
      return moveMessage(uid, special() === 'junk' ? 'inbox' : 'junk');
    case 'delete':
    case 'deleteForever':
      return deleteMessage(uid);
    case 'unread':
      return setFlag(uid, '\\Seen', !m.seen);
    case 'flag':
      return setFlag(uid, '\\Flagged', !m.flagged);
    default:
  }
}

async function attachmentAction(button) {
  const chip = button.closest('.attachment');
  const m = state.message;
  if (!chip || !m) return;
  const a = (m.attachments || []).find((x) => x.id === chip.dataset.id);
  if (!a) return;
  const params = { folder: m.folder || state.folder, uid: m.uid, id: a.id, filename: String(a.filename || 'anexo') };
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
  const fake = Safe.findDeceptive(state.content, url);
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

const SIG = () => (state.info && state.info.signature ? `-- \n${state.info.signature}` : '');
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
function openReply(mode, m) {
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
      forward: count ? { folder: m.folder || state.folder, uid: m.uid, count } : null,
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
    replyTo: { folder: m.folder || state.folder, uid: m.uid },
    focus: 'body',
  });
}

const COMPOSE_TITLES = { new: 'Nova mensagem', reply: 'Responder', replyAll: 'Responder a todos', forward: 'Encaminhar' };

function composeSnapshot() {
  return ['to', 'cc', 'bcc', 'subject', 'body'].map((name) => field(name).value).join('\u0001');
}
function composeDirty() {
  const c = state.compose;
  if (!c) return false;
  return composeSnapshot() !== c.initial || c.attachments.length > 0;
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
  // Enviando: nada de trocar o editor (Escrever, atalhos, Responder, mailto) — a mensagem ainda não saiu
  if (state.compose && state.compose.sending) {
    restoreCompose();
    toast('Aguarde o envio terminar.');
    return;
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
      if (!ok) return;
    }
    resetCompose();
  }
  const sig = SIG();
  let text = preset.text;
  if (text == null) text = sig ? `\n\n${sig}` : '';
  else if (preset.mode === 'new' && sig) text = `${text}\n\n${sig}`;
  state.compose = {
    mode: preset.mode || 'new',
    inReplyTo: preset.inReplyTo || null,
    references: preset.references || [],
    replyTo: preset.replyTo || null,
    forward: preset.forward || null,
    attachments: [],
    sending: false,
    minimized: false,
    initial: '',
    messageId: newMessageId(),
    uncertain: false, // um envio deste editor deu 'canceled': pode ter saído — o próximo Enviar pergunta antes
    failed: false, // o último envio falhou (título "Não enviada" no editor, mesmo minimizado)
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
  state.compose.initial = composeSnapshot();
  setAddrError('');
  setComposeError('');
  renderComposeFiles();
  renderComposeState();
  const box = composeEl();
  box.classList.remove('min');
  box.hidden = false;
  document.body.classList.add('composing');
  const body = field('body');
  body.setSelectionRange(0, 0);
  body.scrollTop = 0;
  const focus = preset.focus || (field('to').value ? 'body' : 'to');
  (focus === 'body' ? body : field(focus === 'subject' ? 'subject' : 'to')).focus();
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
  renderComposeFiles();
  renderComposeState(); // devolve o "Escrever" e os campos editáveis
}

function restoreCompose() {
  const box = composeEl();
  if (state.compose) state.compose.minimized = false;
  box.classList.remove('min');
}

async function discardCompose() {
  if (!state.compose || state.compose.sending) return;
  if (composeDirty()) {
    const ok = await confirmModal({ title: 'Descartar mensagem?', text: 'O que você escreveu e os anexos escolhidos serão perdidos.', okLabel: 'Descartar', danger: true });
    if (!ok) return;
  }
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
  $('#compose-discard').disabled = sending;
  $('#compose-close').disabled = sending;
  $('#compose-btn').disabled = sending;
  // O título diz o que houve mesmo com o editor minimizado (só o cabeçalho aparece)
  const title = sending ? 'Enviando…' : c && c.uncertain ? 'Envio não confirmado' : c && c.failed ? 'Não enviada' : COMPOSE_TITLES[c ? c.mode : 'new'] || COMPOSE_TITLES.new;
  $('#compose-title').textContent = title;
  const box = composeEl();
  box.classList.toggle('sending', sending);
  box.classList.toggle('failed', failed);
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
  const have = new Set(c.attachments.map((f) => f.token));
  for (const file of files) {
    if (file && typeof file.token === 'string' && !have.has(file.token)) c.attachments.push({ token: file.token, name: String(file.name || 'arquivo'), size: Number(file.size) || 0 });
  }
  renderComposeFiles();
  setComposeError('');
}

async function sendCompose() {
  const c = state.compose;
  if (!c || c.sending) return;
  restoreCompose();
  setComposeError('');
  const invalid = checkAddresses();
  if (invalid.length) {
    const bad = ['to', 'cc', 'bcc'].find((name) => field(name).classList.contains('invalid'));
    if (bad) field(bad).focus();
    return;
  }
  const to = parseAddresses(field('to').value).list;
  const cc = parseAddresses(field('cc').value).list;
  const bcc = parseAddresses(field('bcc').value).list;
  const count = to.length + cc.length + bcc.length;
  if (!count) {
    setAddrError('Coloque pelo menos um destinatário.');
    field('to').focus();
    return;
  }
  if (count > 100) {
    setAddrError('No máximo 100 destinatários por mensagem.');
    return;
  }
  const total = c.attachments.reduce((sum, f) => sum + (Number(f.size) || 0), 0);
  if (total > MAX_ATTACH) {
    setComposeError('Os anexos passam do limite de 25 MB. Remova algum ou envie por um link de compartilhamento.');
    return;
  }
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
  const message = {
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
  let result = null;
  try {
    result = await call('send', { message });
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
  const rejected = result && Array.isArray(result.rejected) ? result.rejected.filter((a) => typeof a === 'string' && a) : [];
  if (result && result.duplicate) {
    toast('Esta mensagem já tinha sido enviada — não foi enviada de novo.');
  } else if (rejected.length) {
    // O servidor aceitou a mensagem mas recusou estes destinatários já na entrega: não vem aviso de devolução depois
    const shown = rejected.slice(0, 5).join(', ');
    const more = rejected.length > 5 ? ` e mais ${rejected.length - 5}` : '';
    toast(`Enviada, mas o servidor recusou: ${shown}${more}. Confira os endereços.`, { error: true, sticky: true });
  } else {
    toast('Mensagem enviada');
  }
  if (answered && answered.folder === state.folder) {
    const row = findMessage(answered.uid);
    if (row) row.answered = true;
    if (state.message && state.message.uid === answered.uid) state.message.answered = true;
    renderList();
  }
  if (special() === 'sent') scheduleListRefresh();
  scheduleFolders();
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
      if (state.folder === inboxPath() && !state.list.search) state.list.unseen = n;
      renderFolders();
      renderListHead();
      break;
    }
    case 'changed':
      if (!data || typeof data.folder !== 'string') break;
      scheduleFolders();
      // Lista com erro de recusa do servidor (BYE numa mensagem danificada…): só o "Tentar de novo" repete — cada aviso
      // da pasta (frequente na Entrada) bateria no mesmo erro, com conexões novas
      if (data.folder === state.folder && !state.list.search && !(state.list.error && state.list.error.code === 'protocol')) {
        // com a lista carregando, a resposta em voo pode ser de antes da mudança: recarrega quando ela chegar
        if (state.list.loading) state.list.stale = true;
        else scheduleListRefresh();
      }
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
        renderAccount();
      }
      break;
    default:
  }
}

/** Clique numa notificação de e-mail novo: Entrada e, se for uma só, a mensagem aberta. */
async function openFromNotification(data) {
  const path = data && typeof data.folder === 'string' && data.folder ? (data.folder === 'INBOX' ? inboxPath() : data.folder) : inboxPath();
  const uid = data && Number.isInteger(data.uid) && data.uid > 0 ? data.uid : null;
  if (!state.started) {
    state.pendingOpen = { folder: path, uid };
    return;
  }
  closeModal(false);
  if (path !== state.folder || state.list.search) setFolder(path, { force: true });
  else if (!uid) loadList({ keep: true });
  if (uid) {
    state.selectedUid = uid;
    openMessage(uid);
    const reveal = () => revealRow(uid);
    setTimeout(reveal, 400);
  }
}

// ---------- teclado e cliques ----------

const isTyping = (target) => !!target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));

function onKeydown(event) {
  const mod = event.metaKey || event.ctrlKey;
  if (state.modal) {
    if (event.key === 'Escape') {
      event.preventDefault();
      closeModal(false);
    } else if (event.key === 'Tab') trapFocus(event);
    return;
  }
  const box = composeEl();
  const inCompose = !box.hidden && box.contains(event.target);
  // ⌘/Ctrl+Enter envia só o editor que está à vista (aberto, não minimizado) e com o foco nele ou em lugar nenhum:
  // com o rascunho minimizado e o foco na lista, o atalho mandava uma mensagem pela metade sem perguntar
  const composeVisible = !box.hidden && !box.classList.contains('min');
  if (mod && event.key === 'Enter' && state.compose && composeVisible && (inCompose || event.target === document.body)) {
    event.preventDefault();
    sendCompose();
    return;
  }
  if (event.key === 'Escape') {
    if (document.body.classList.contains('drawer-open')) {
      closeDrawer();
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
    if (state.openUid && document.body.classList.contains('single')) closeReader({ keepSelection: true });
    return;
  }
  if (isTyping(event.target) || inCompose) return;
  if (event.altKey || (mod && !['ArrowUp', 'ArrowDown'].includes(event.key))) return;
  // Enter/espaço num botão ou link focado é do próprio botão
  if ((event.key === 'Enter' || event.key === ' ') && event.target.closest && event.target.closest('button, a, [role=button]')) return;
  const key = event.key;
  if (key === 'ArrowDown' || key === 'j') moveSelection(1);
  else if (key === 'ArrowUp' || key === 'k') moveSelection(-1);
  else if (key === 'Enter') {
    if (state.selectedUid && state.selectedUid !== state.openUid) openMessage(state.selectedUid);
    else if (!state.selectedUid) moveSelection(1);
  } else if (key === 'Delete' || key === 'Backspace') deleteMessage(state.selectedUid || state.openUid);
  else if (key === '/') $('#search').focus();
  else if (key === 'c' || key === 'n') openCompose({ mode: 'new' });
  else if (key === 'r') runAction('reply');
  else if (key === 'a') runAction('replyAll');
  else if (key === 'f') runAction('forward');
  else if (key === 'e') runAction('archive');
  else if (key === 's') runAction('flag');
  else if (key === 'u') runAction('unread');
  else return;
  event.preventDefault();
}

function trapFocus(event) {
  const root = $('#modal-root .modal');
  if (!root) return;
  const items = Array.from(root.querySelectorAll('button:not([disabled]), input:not([disabled]), textarea:not([disabled])'));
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
  $('#compose-discard').append(icon('trash'));
  $('#compose-hint').textContent = `${isMac() ? '⌘' : 'Ctrl'}+Enter envia`;

  $('#menu-btn').addEventListener('click', () => (document.body.classList.contains('drawer-open') ? closeDrawer() : openDrawer()));
  $('#drawer-backdrop').addEventListener('click', closeDrawer);
  $('#compose-btn').addEventListener('click', () => openCompose({ mode: 'new' }));
  $('#identity-btn').addEventListener('click', identityModal);

  const search = $('#search');
  search.addEventListener('input', syncSearchClear);
  search.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      runSearch(search.value, state.list.search ? state.list.search.body : false);
    }
  });
  $('#search-clear').addEventListener('click', () => {
    clearSearch();
    search.focus();
  });

  $('#folders').addEventListener('click', (event) => {
    const button = event.target.closest('.folder[data-path]');
    if (button && !button.disabled && button.getAttribute('aria-disabled') !== 'true') setFolder(button.dataset.path);
  });

  const list = $('#list');
  list.addEventListener('click', (event) => {
    const row = event.target.closest('.msg[data-uid]');
    if (!row || row.classList.contains('skeleton')) return;
    const uid = Number(row.dataset.uid);
    if (uid === state.openUid && !state.messageError) return;
    openMessage(uid);
  });
  list.addEventListener('scroll', () => {
    if (list.scrollTop + list.clientHeight >= list.scrollHeight - 320) loadMore();
  }, { passive: true });

  $('#reader').addEventListener('click', (event) => {
    const att = event.target.closest('.attachment [data-action]');
    if (att) {
      attachmentAction(att);
      return;
    }
    const tool = event.target.closest('#reader-actions [data-action]');
    if (tool && !tool.disabled) runAction(tool.dataset.action);
  });

  $('#compose-send').addEventListener('click', sendCompose);
  $('#compose-attach').addEventListener('click', attachFiles);
  $('#compose-discard').addEventListener('click', discardCompose);
  $('#compose-close').addEventListener('click', discardCompose);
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
  for (const name of ['to', 'cc', 'bcc']) {
    field(name).addEventListener('blur', () => {
      if (state.compose) checkAddresses();
    });
    field(name).addEventListener('input', () => {
      if (field(name).classList.contains('invalid')) checkAddresses();
    });
  }

  document.addEventListener('keydown', onKeydown);
  // Arquivo solto na tela não navega a view (o main também barra); e não há para onde soltar
  document.addEventListener('dragover', (event) => {
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'none';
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
  single.addEventListener('change', applySingle);
  applySingle();
}

// ---------- estado para o smoke (só leitura do que a tela já mostra) ----------

Object.defineProperty(window, '__mailSmoke', {
  value: Object.freeze({
    state() {
      const frame = $('#body-frame');
      return {
        folder: state.folder,
        folders: state.folders.map((f) => ({ path: f.path, name: f.name, special: f.special || null, unseen: typeof f.unseen === 'number' ? f.unseen : null })),
        messages: state.list.messages.map((m) => ({ uid: m.uid, subject: m.subject || '', seen: !!m.seen })),
        openUid: state.openUid,
        iframe: frame ? { sandbox: frame.getAttribute('sandbox'), csp: frame.getAttribute('csp') } : null,
        composeOpen: !!state.compose && !composeEl().hidden,
        banner: bannerState(),
        bannerText: $('#banner').hidden ? '' : $('#banner').textContent.trim(),
        search: state.list.search ? state.list.search.query : null,
        loading: state.list.loading,
        hasMore: !!state.list.nextCursor,
        remoteContent: state.content ? state.content.remote : 0,
        largeBody: !!(state.content && state.content.large),
        toasts: Array.from(document.querySelectorAll('#toasts .toast:not(.leaving) .toast-text'), (t) => t.textContent),
        remoteImages: state.remoteImages,
        modal: state.modal ? state.modal.kind : null,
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
  renderAccount();
  $('#compose-hint').textContent = `${isMac() ? '⌘' : 'Ctrl'}+Enter envia`;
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
  if (state.folder === 'INBOX' && inboxPath() !== 'INBOX') setFolder(inboxPath(), { force: true });
  await listing;
  state.started = true;
  const pending = state.pendingOpen;
  state.pendingOpen = null;
  if (pending) openFromNotification(pending);
}

init();
