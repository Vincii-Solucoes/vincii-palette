'use strict';
// Barra lateral do Palette: lista de contas (trocar, reordenar arrastando, menu de contexto),
// boas-vindas sem conta, diálogo de nova conta/edição e configurações. O WhatsApp, o Telegram, o Outlook ou a tela de
// e-mail de cada conta é uma view nativa desenhada por cima da área de conteúdo — enquanto um diálogo está aberto, o
// processo principal esconde as views (api.setModal).
const api = window.palette;

const $ = (selector, root = document) => root.querySelector(selector);
const el = (tag, attrs = {}, children = []) => {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value == null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key === 'html') node.innerHTML = value;
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (key === 'checked' || key === 'disabled' || key === 'draggable') node[key] = value;
    else node.setAttribute(key, value === true ? '' : value);
  }
  for (const child of [].concat(children)) if (child != null) node.append(child);
  return node;
};

const ICONS = {
  phone: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M6.6 10.8a15.1 15.1 0 0 0 6.6 6.6l2.2-2.2a1 1 0 0 1 1-.25c1.1.37 2.3.57 3.6.57a1 1 0 0 1 1 1V20a1 1 0 0 1-1 1A17 17 0 0 1 3 4a1 1 0 0 1 1-1h3.5a1 1 0 0 1 1 1c0 1.25.2 2.45.57 3.57a1 1 0 0 1-.25 1L6.6 10.8z"/></svg>',
  folder: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>',
  file: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M13 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M13 2v7h7"/></svg>',
  telegram: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M22 2 11 13"/><path d="M22 2 15 22l-4-9-9-4z"/></svg>',
  whatsapp: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 20.5 4.9 16A8.6 8.6 0 1 1 8.1 19.1z"/><path d="M9.2 8.4c.2 1.9 2.2 4.2 4.3 4.9l.9-1 1.6.7-.2 1.4c-2.9.4-6.6-2.9-7-5.9l1.3-.4z" fill="currentColor" stroke-width="1"/></svg>',
  mail: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="m3.5 7 8.5 6 8.5-6"/></svg>',
  grid: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="4" width="6.5" height="6.5" rx="1.6"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.6"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.6"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.6"/></svg>',
  mute: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M13.7 21a2 2 0 0 1-3.4 0"/><path d="M18.6 13A17.9 17.9 0 0 1 18 8"/><path d="M6.3 6.3A6 6 0 0 0 6 8c0 7-3 9-3 9h14"/><path d="M18 8a6 6 0 0 0-9.3-5"/><path d="M1 1l22 22"/></svg>',
};
const SVG = (inner) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${inner}</svg>`;
/** Ícones de avatar (chaves validadas no main: ACCOUNT_ICON_KEYS). */
const ACCOUNT_ICONS = {
  briefcase: ['Trabalho', SVG('<rect x="2" y="7" width="20" height="14" rx="2"/><path d="M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16"/>')],
  home: ['Casa', SVG('<path d="M3 9.5 12 3l9 6.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>')],
  headset: ['Suporte', SVG('<path d="M3 18v-6a9 9 0 0 1 18 0v6"/><path d="M21 19a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3zM3 19a2 2 0 0 0 2 2h1a2 2 0 0 0 2-2v-3a2 2 0 0 0-2-2H3z"/>')],
  cart: ['Vendas', SVG('<circle cx="9" cy="21" r="1"/><circle cx="20" cy="21" r="1"/><path d="M1 1h4l2.7 13.4a2 2 0 0 0 2 1.6h9.7a2 2 0 0 0 2-1.6L23 6H6"/>')],
  star: ['Favorito', SVG('<path d="m12 2 3.1 6.3 6.9 1-5 4.9 1.2 6.8L12 17.8 5.8 21l1.2-6.8-5-4.9 6.9-1z"/>')],
  heart: ['Pessoal', SVG('<path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1-1.1a5.5 5.5 0 0 0-7.8 7.8l1 1L12 21.2l7.8-7.8 1-1a5.5 5.5 0 0 0 0-7.8z"/>')],
  phone: ['Telefone', SVG('<path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.9.4 1.8.7 2.7a2 2 0 0 1-.5 2.1L8 9.8a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.7.7a2 2 0 0 1 1.7 2z"/>')],
  building: ['Empresa', SVG('<rect x="4" y="2" width="16" height="20" rx="1"/><path d="M9 22v-4h6v4M8 6h2M8 10h2M8 14h2M14 6h2M14 10h2M14 14h2"/>')],
  bell: ['Avisos', SVG('<path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.7 21a2 2 0 0 1-3.4 0"/>')],
  users: ['Equipe', SVG('<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8"/>')],
  globe: ['Global', SVG('<circle cx="12" cy="12" r="10"/><path d="M2 12h20M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/>')],
  bolt: ['Urgente', SVG('<path d="M13 2 3 14h9l-1 8 10-12h-9l1-8z"/>')],
  coffee: ['Café', SVG('<path d="M18 8h1a4 4 0 0 1 0 8h-1M2 8h16v9a4 4 0 0 1-4 4H6a4 4 0 0 1-4-4V8zM6 1v3M10 1v3M14 1v3"/>')],
  wrench: ['Técnico', SVG('<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.8-3.8a6 6 0 0 1-7.9 7.9l-7 7a2.1 2.1 0 0 1-3-3l7-7a6 6 0 0 1 7.9-7.9l-3.8 3.8z"/>')],
  truck: ['Entregas', SVG('<rect x="1" y="3" width="15" height="13"/><path d="M16 8h4l3 3v5h-7V8z"/><circle cx="5.5" cy="18.5" r="2.5"/><circle cx="18.5" cy="18.5" r="2.5"/>')],
  shield: ['Segurança', SVG('<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>')],
};
const AVATAR_KINDS = [['initials', 'Iniciais'], ['icon', 'Ícone'], ['image', 'Imagem'], ['photo', 'Foto do perfil']];
/** Serviço da conta (escolhido só ao criar: a sessão vive na partition dele) e o símbolo dele na barra. */
const SERVICE_LABELS = { whatsapp: 'WhatsApp', telegram: 'Telegram', outlook: 'Outlook', mail: 'E-mail' };
const SERVICE_ICONS = { whatsapp: 'whatsapp', telegram: 'telegram', gmail: 'mail', outlook: 'mail', imap: 'mail', mail: 'mail' };
const serviceLabel = (account) => SERVICE_LABELS[account && account.service] || 'WhatsApp';
/** Estado da conexão de uma conta de e-mail ('online', 'auth', 'tls'…), vindo do main em `mailState`. */
const mailStateOf = (account) => {
  const value = account && account.mailState;
  return typeof value === 'string' ? value : (value && value.state) || null;
};

/** Preenche um .avatar conforme o tipo escolhido (sem refazer o DOM quando nada mudou). */
function paintAvatar(node, account) {
  const kind = account.avatar || 'initials';
  const src = kind === 'image' ? account.image : kind === 'photo' ? account.photo : null;
  const sig = kind === 'icon' && ACCOUNT_ICONS[account.icon] ? `icon:${account.icon}` : src ? `${kind}:${src.length}:${src.slice(-24)}` : `initials:${initials(account.name)}`;
  if (node.dataset.sig === sig) return;
  node.dataset.sig = sig;
  node.classList.toggle('has-image', !!src && kind !== 'icon');
  if (sig.startsWith('icon:')) node.innerHTML = ACCOUNT_ICONS[account.icon][1];
  else if (src && kind !== 'icon') {
    // Troca de imagem só depois de decodificada: a anterior fica na tela até lá (sem instante em branco)
    const img = el('img', { src, alt: '', draggable: false });
    img.decoding = 'sync';
    const swap = () => {
      if (node.dataset.sig === sig) node.replaceChildren(img);
    };
    if (node.querySelector('img') && typeof img.decode === 'function') img.decode().then(swap, swap);
    else swap();
  }
  else node.textContent = initials(account.name);
}

const MEDIA_LABELS = {
  granted: ['Permitido', 'ok'],
  denied: ['Negado — libere nos ajustes de privacidade', 'bad'],
  restricted: ['Restrito pelo sistema', 'bad'],
  'not-determined': ['Será pedido na primeira chamada', ''],
  unknown: ['Desconhecido', ''],
};

// Nomes dos idiomas do corretor (Configurações; os códigos vêm do main)
const SPELL_LANGUAGE_NAMES = { 'pt-BR': 'Português (Brasil)', 'pt-PT': 'Português (Portugal)', 'en-US': 'Inglês (EUA)', 'en-GB': 'Inglês (Reino Unido)', es: 'Espanhol', fr: 'Francês', de: 'Alemão', it: 'Italiano' };
let state = { accounts: [], activeId: null, settings: {}, platform: api.platform, colors: [], spellOptions: [], media: null, version: '', versions: {} };
let modal = null; // { type: 'account', id? } | { type: 'settings' }
let contentKey = '';
let settingsKey = '';
let dragId = null;
let lastOverlay = -1;
let fileDialogTest = null; // resultado do último "Testar seletor" (Linux)
let notificationTest = null; // resultado do último "Enviar notificação de teste"
let picker = null; // seletor de arquivos do Palette: { spec, dir, parent, entries, selected, error, els }
const deferredCommands = []; // pedidos de fora que chegaram com o seletor aberto (ver onCommand)
// Botão do mouse apertado (ver renderContent): a reconstrução das Configurações espera o clique terminar
let pointerDown = false;
let renderAfterPointer = false;
const releasePointer = () => {
  pointerDown = false;
  if (renderAfterPointer) {
    renderAfterPointer = false;
    setTimeout(render, 0); // depois do click, que sai na mesma tarefa do mouseup
  }
};
document.addEventListener('pointerdown', () => (pointerDown = true), true);
document.addEventListener('pointerup', releasePointer, true);
document.addEventListener('pointercancel', releasePointer, true);
window.addEventListener('blur', releasePointer);
/** Roda os pedidos adiados depois que o seletor fechou (o diálogo restaurado ou fechado já está na tela). */
function flushDeferredCommands() {
  if (!deferredCommands.length) return;
  setTimeout(() => {
    if (picker) return; // outro pedido de arquivo já entrou: espera ele
    for (const [command, arg] of deferredCommands.splice(0)) onCommand(command, arg);
  }, 0);
}

const initials = (name) => {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  const text = parts.length === 1 ? parts[0].slice(0, 2) : parts[0][0] + parts[parts.length - 1][0];
  return text.toUpperCase();
};
const shortcut = (n) => (state.platform === 'darwin' ? `⌘${n}` : `Ctrl+${n}`);
/** Não lidas de uma conta; o ponto do Outlook (e-mail novo, sem número) conta 1, como no total do Dock. */
const unreadOf = (a) => (a.muted ? 0 : a.unread || (a.dot ? 1 : 0));
const unreadTotal = () => state.accounts.reduce((sum, a) => sum + unreadOf(a), 0);

// ---------- diálogos ----------

// Diagnóstico (lido pelo smoke): quem abriu/fechou cada diálogo
const modalLog = [];
const logModal = (action, next) => {
  modalLog.push({ t: Date.now(), action, type: next ? next.type : null, stack: String(new Error().stack).split('\n').slice(3, 6).map((l) => l.trim()).join(' | ') });
  if (modalLog.length > 30) modalLog.shift();
};

function openModal(next) {
  logModal('open', next);
  const canceledPicker = modal && modal.type === 'picker' && picker && next.type !== 'picker';
  if (canceledPicker) {
    picker = null;
    api.pickerResult(null);
  }
  modal = next;
  api.setModal(true);
  render();
  if (canceledPicker) flushDeferredCommands();
}

function closeModal() {
  if (!modal) return;
  logModal('close', modal);
  const canceledPicker = modal.type === 'picker' && picker;
  if (canceledPicker) {
    picker = null;
    api.pickerResult(null);
  }
  modal = null;
  api.setModal(false);
  render();
  if (canceledPicker) flushDeferredCommands();
}

/** Fecha o diálogo atual ou volta ao que o abriu (ex.: Editar conta aberto pelas configurações). */
function dismiss() {
  if (modal && modal.type === 'picker' && picker) finishPicker(null); // Esc/clique fora no seletor: cancela e volta ao diálogo de origem
  else if (modal && modal.back) openModal({ type: modal.back });
  else closeModal();
}

// ---------- render ----------

function render() {
  document.body.dataset.platform = state.platform;
  renderRail();
  renderContent();
  renderOverlay();
}

/** Cria o botão de uma conta uma única vez; os handlers leem o id do próprio botão (nunca um estado antigo). */
function createAccountButton() {
  const button = el('button', { type: 'button', class: 'acc', draggable: true });
  button.append(
    el('span', { class: 'ring' }), // anel da chamada (atrás do avatar)
    el('span', { class: 'avatar' }),
    el('span', { class: 'badge', hidden: true }),
    el('span', { class: 'warn', text: '!', hidden: true, title: 'Precisa vincular de novo (QR code)' }),
    el('span', { class: 'mute', html: ICONS.mute, hidden: true }),
    el('span', { class: 'call', html: ICONS.phone, hidden: true }),
    el('span', { class: 'svc', hidden: true }),
    el('span', { class: 'audible', hidden: true }),
  );
  button.addEventListener('click', () => {
    if (modal) closeModal();
    api.select(button.dataset.id);
  });
  button.addEventListener('dblclick', () => openModal({ type: 'account', id: button.dataset.id }));
  button.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    api.contextMenu(button.dataset.id);
  });
  button.addEventListener('dragstart', (event) => {
    dragId = button.dataset.id;
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', dragId);
    button.classList.add('dragging');
  });
  button.addEventListener('dragend', () => {
    dragId = null;
    button.classList.remove('dragging');
    if (!modal) api.focusActive(); // o teclado volta para o WhatsApp (Ctrl/Cmd+V, digitação)
  });
  button.addEventListener('dragover', (event) => {
    if (!dragId || dragId === button.dataset.id) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
  });
  button.addEventListener('drop', (event) => {
    event.preventDefault();
    const target = button.dataset.id;
    if (!dragId || dragId === target) return;
    const ids = state.accounts.map((a) => a.id);
    const from = ids.indexOf(dragId);
    const to = ids.indexOf(target);
    if (from < 0 || to < 0) return;
    ids.splice(from, 1);
    ids.splice(to, 0, dragId);
    api.reorder(ids);
  });
  return button;
}

function updateAccountButton(button, account, index) {
  const active = account.id === state.activeId;
  button.dataset.id = account.id;
  button.classList.toggle('active', active);
  button.classList.toggle('muted', !!account.muted);
  button.classList.toggle('loading', !account.loaded);
  button.classList.toggle('ringing', !!account.ringing);
  // E-mail: "!" com a senha recusada (needsLink) e também com o certificado do servidor trocado (a conexão para nos dois)
  const kind = account.service || 'whatsapp';
  const mailTls = kind === 'mail' && mailStateOf(account) === 'tls';
  const warnOn = !!account.needsLink || mailTls;
  button.classList.toggle('warn-state', warnOn);
  button.style.setProperty('--c', account.color);
  const parts = [];
  if (account.ringing) parts.push('Ligação recebida');
  const warnText =
    kind === 'whatsapp'
      ? 'Precisa vincular de novo (QR code)'
      : kind === 'mail'
        ? account.needsLink
          ? 'O servidor recusou a senha — abra a conta e digite a senha de novo'
          : 'O certificado do servidor mudou — confira em Editar conta'
        : 'Precisa entrar de novo';
  if (warnOn) parts.push(warnText);
  parts.push(`${account.name}${(account.service || 'whatsapp') !== 'whatsapp' ? ` · ${serviceLabel(account)}` : ''}${index < 9 ? ` (${shortcut(index + 1)})` : ''}`);
  button.title = `${parts.join(' · ')} · duplo clique ou botão direito: nome, cor, silenciar`;
  paintAvatar(button.querySelector('.avatar'), account);
  const badge = button.querySelector('.badge');
  badge.hidden = !account.unread && !account.dot;
  badge.classList.toggle('dot', !account.unread && !!account.dot); // Outlook: há e-mail novo, sem número
  badge.textContent = account.unread ? (account.unread > 99 ? '99+' : String(account.unread)) : '';
  const warn = button.querySelector('.warn');
  warn.hidden = !warnOn || !!account.unread;
  warn.title = warnText;
  button.querySelector('.mute').hidden = !account.muted;
  button.querySelector('.call').hidden = !account.ringing;
  // Símbolo do serviço no canto superior esquerdo (o telefone da ligação ocupa o mesmo canto e o esconde)
  const svc = button.querySelector('.svc');
  const service = SERVICE_LABELS[account.service] ? account.service : 'whatsapp';
  if (svc.dataset.service !== service) {
    svc.dataset.service = service;
    svc.className = `svc svc-${service}`;
    svc.innerHTML = ICONS[SERVICE_ICONS[service] || 'mail'];
    svc.title = serviceLabel(account);
  }
  svc.hidden = !!account.ringing;
  button.querySelector('.audible').hidden = !!account.ringing || !account.audible || active;
}

/** Atualiza a barra no lugar (sem recriar botões): um clique ou arrasto em andamento não se perde quando chega mensagem. */
/** Contas da pasta escolhida (ou todas). O atalho ⌘/Ctrl+N segue a ordem geral, então o índice é o da lista inteira. */
const inActiveFolder = (account) => !state.activeFolder || account.folder === state.activeFolder;
const folderUnread = (folderId) => state.accounts.reduce((sum, a) => sum + (folderId == null || a.folder === folderId ? unreadOf(a) : 0), 0);
const folderMail = (folderId) => state.accounts.filter((a) => !a.muted && !a.unread && a.dot && (folderId == null || a.folder === folderId)).length;

/** Botões de pasta no topo da barra (Todas + as pastas), atualizados no lugar como os das contas. */
function renderFolders() {
  const box = $('#folders');
  const folders = state.folders || [];
  box.hidden = !folders.length;
  if (!folders.length) return box.replaceChildren();
  const items = [{ id: '', name: 'Todas as contas', icon: null }, ...folders];
  const existing = new Map(Array.from(box.children, (node) => [node.dataset.folder, node]));
  const ordered = items.map((folder) => {
    let button = existing.get(folder.id);
    existing.delete(folder.id);
    if (!button) {
      button = el('button', { type: 'button', class: 'fold' }, [el('span', { class: 'fold-icon' }), el('span', { class: 'fold-dot', hidden: true })]);
      button.dataset.folder = folder.id;
      button.addEventListener('click', () => {
        if (modal) closeModal();
        api.setActiveFolder(button.dataset.folder || null);
      });
    }
    const iconKey = folder.icon && ACCOUNT_ICONS[folder.icon] ? folder.icon : null;
    const icon = button.querySelector('.fold-icon');
    const sig = iconKey || 'grid';
    if (icon.dataset.sig !== sig) {
      icon.dataset.sig = sig;
      icon.innerHTML = iconKey ? ACCOUNT_ICONS[iconKey][1] : ICONS.grid;
    }
    const unread = folderUnread(folder.id || null);
    button.classList.toggle('on', (state.activeFolder || '') === folder.id);
    button.querySelector('.fold-dot').hidden = !unread || (state.activeFolder || '') === folder.id;
    const mails = folderMail(folder.id || null);
    const counted = unread - mails;
    const what = [counted > 0 ? `${counted} não lida${counted === 1 ? '' : 's'}` : '', mails ? (mails > 1 ? `e-mail novo em ${mails} contas` : 'e-mail novo') : ''].filter(Boolean).join(', ');
    button.title = `${folder.name}${what ? ` · ${what}` : ''}`;
    return button;
  });
  for (const node of existing.values()) node.remove();
  ordered.forEach((node, i) => {
    if (box.children[i] !== node) box.insertBefore(node, box.children[i] || null);
  });
  // Com as pastas rolando (muitas numa janela baixa), a aberta fica à vista
  const on = box.querySelector('.fold.on');
  if (on && box.scrollHeight > box.clientHeight && on.dataset.folder !== box.dataset.shown) on.scrollIntoView({ block: 'nearest' });
  box.dataset.shown = on ? on.dataset.folder : '';
}

function renderRail() {
  renderFolders();
  const list = $('#accounts');
  const existing = new Map(Array.from(list.children, (node) => [node.dataset.id, node]));
  const ordered = state.accounts.filter(inActiveFolder).map((account) => {
    const index = state.accounts.indexOf(account);
    const button = existing.get(account.id) || createAccountButton();
    existing.delete(account.id);
    updateAccountButton(button, account, index);
    return button;
  });
  for (const node of existing.values()) node.remove();
  ordered.forEach((node, i) => {
    if (list.children[i] !== node) list.insertBefore(node, list.children[i] || null);
  });
  list.classList.toggle('empty', !ordered.length && !!state.accounts.length);
}

function renderContent() {
  const key = modal ? `${modal.type}:${modal.id || ''}` : state.accounts.length ? 'blank' : 'welcome';
  // Não reconstrói o formulário a cada atualização (perderia o que está sendo digitado); as configurações
  // só são reconstruídas quando algo que elas mostram muda (não a cada som ou mensagem), mantendo a rolagem.
  const isSettings = key === 'settings:';
  const nextSettingsKey = isSettings ? JSON.stringify([(state.folders || []).map((f) => [f.id, f.icon, f.name]), state.accounts.map((a) => a.folder), state.settings, { ...state.update, percent: 0, since: 0 }, state.media, state.spellOptions, state.accounts.map((a) => [a.id, a.name, a.color, a.avatar, a.icon, (a.image || '').length, (a.photo || '').length, a.needsLink, a.mail ? a.mail.email : '']), state.mailStorage || null, fileDialogTest, notificationTest]) : '';
  if (key === contentKey && (!isSettings || nextSettingsKey === settingsKey)) {
    // Progresso do download muda só o texto: reconstruir o painel a cada evento perdia cliques e foco nas configurações
    const label = isSettings && state.update && state.update.status === 'downloading' ? $('.update-label') : null;
    if (label) label.textContent = `Baixando a versão ${state.update.version}… ${state.update.percent || 0}%`;
    return;
  }
  // Botão do mouse apertado: reconstruir agora tiraria do lugar o nó do mousedown e o clique se perderia (ex.: clicar em
  // "Nova pasta" logo depois de renomear — o nome gravado no blur devolve um estado novo antes do mouseup)
  if (isSettings && key === contentKey && pointerDown) {
    renderAfterPointer = true;
    return;
  }
  // Nome de pasta sendo digitado: reconstruir agora tiraria o campo do lugar (verificação de atualização, foto chegando…).
  // Reconstrói quando ele perder o foco — o change grava o nome antes.
  const editing = isSettings && key === contentKey ? document.activeElement : null;
  if (editing && editing.matches('#content .folder-row input')) {
    if (!editing.dataset.deferred) {
      editing.dataset.deferred = '1';
      editing.addEventListener(
        'blur',
        () => {
          delete editing.dataset.deferred; // janela perdendo o foco também dá blur: o próximo render decide de novo
          setTimeout(render, 0);
        },
        { once: true },
      );
    }
    return;
  }
  contentKey = key;
  settingsKey = nextSettingsKey;
  const main = $('#content');
  const scrollTop = isSettings ? main.scrollTop : 0;
  main.className = key;
  main.replaceChildren();
  if (key === 'blank') {
    main.append(el('div', { class: 'frame' })); // moldura em volta da conta ativa (a view nativa fica por cima)
    return;
  }
  if (state.platform === 'darwin') main.append(el('div', { class: 'drag-strip' }));
  if (modal && modal.type === 'account') {
    main.append(accountForm(modal.id));
    // O nome (primeiro campo) recebe o foco; a edição de uma conta de e-mail com a senha recusada vai direto para a senha
    const input = $('[data-autofocus]', main) || $('.input', main);
    if (input) {
      input.focus();
      input.select();
    }
  } else if (modal && modal.type === 'settings') {
    main.append(settingsPanel());
    main.scrollTop = scrollTop;
  } else if (modal && modal.type === 'picker' && picker) {
    main.append(pickerPanel());
    renderPickerList();
  } else main.append(welcome());
}

// ---------- seletor de arquivos do Palette ----------

const joinPath = (dir, name) => (state.platform === 'win32' ? (dir.endsWith('\\') ? dir + name : `${dir}\\${name}`) : dir.endsWith('/') ? dir + name : `${dir}/${name}`);
const formatSize = (bytes) => (bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : bytes >= 1024 ? `${Math.round(bytes / 1024)} KB` : `${bytes} B`);

function openPicker(spec) {
  // Pedido feito de dentro de um diálogo (ex.: "Escolher imagem…" na conta, "Testar seletor" nas configurações): o
  // seletor entra no lugar dele e, ao terminar, o diálogo volta como estava (com o que já foi digitado)
  const main = $('#content');
  const saved = modal && modal.type !== 'picker' ? { modal, contentKey, settingsKey, className: main.className, nodes: [...main.childNodes], scrollTop: main.scrollTop } : picker ? picker.saved : null;
  picker = { spec, dir: spec.start, parent: null, entries: [], selected: new Set(), error: '', showAll: false, els: null, saved };
  contentKey = ''; // sempre desenha o painel do pedido novo
  openModal({ type: 'picker' });
  loadDir(spec.start);
}

function restoreModal(saved) {
  logModal('restore', saved.modal);
  const main = $('#content');
  modal = saved.modal;
  main.className = saved.className;
  main.replaceChildren(...saved.nodes);
  main.scrollTop = saved.scrollTop;
  contentKey = saved.contentKey;
  settingsKey = saved.settingsKey;
  api.setModal(true);
  render();
}

async function loadDir(dir) {
  const current = picker;
  if (!current) return;
  const result = await api.pickerList(dir, current.showAll);
  if (!result || picker !== current) return;
  current.dir = result.dir;
  current.parent = result.parent;
  current.entries = result.entries || [];
  current.error = result.error || '';
  current.selected.clear();
  renderPickerList();
}

function finishPicker(result) {
  if (!picker) return;
  const { saved, showAccount } = picker;
  picker = null;
  api.pickerResult(result);
  if (saved && !showAccount) restoreModal(saved);
  else closeModal();
  flushDeferredCommands();
}

function submitPicker() {
  const p = picker;
  if (!p) return;
  if (p.spec.kind === 'save') {
    const name = (p.els.nameInput.value || '').trim();
    if (!name) return p.els.nameInput.focus();
    finishPicker(joinPath(p.dir, name));
  } else {
    const paths = [...p.selected].map((n) => joinPath(p.dir, n));
    if (paths.length) finishPicker(paths);
  }
}

function pickerPanel() {
  const p = picker;
  const spec = p.spec;
  const pathBar = el('div', { class: 'picker-path' });
  const list = el('div', { class: 'picker-list' });
  const status = el('p', { class: 'hint small picker-status' });
  const nameInput = spec.kind === 'save' ? el('input', { class: 'input', type: 'text', value: spec.suggestedName || '', spellcheck: 'false' }) : null;
  const okBtn = el('button', { type: 'submit', class: 'btn primary', text: spec.kind === 'save' ? 'Salvar aqui' : spec.multiple ? 'Anexar selecionados' : 'Escolher' });
  const allBtn = spec.exts
    ? el('button', { type: 'button', class: 'chip picker-all', text: 'Mostrar todos os arquivos', onclick: () => { p.showAll = !p.showAll; allBtn.classList.toggle('on', p.showAll); loadDir(p.dir); } })
    : null;
  p.els = { pathBar, list, status, nameInput, okBtn };
  return el('form', { class: 'panel picker', onsubmit: (event) => { event.preventDefault(); submitPicker(); } }, [
    el('h2', { text: spec.title }),
    el('div', { class: 'chips' }, (spec.places || []).map((place) => el('button', { type: 'button', class: 'chip', text: place.label, onclick: () => loadDir(place.path) }))),
    el('div', { class: 'picker-bar' }, [el('button', { type: 'button', class: 'btn ghost small', text: '↑ Pasta acima', onclick: () => p.parent && loadDir(p.parent) }), pathBar, allBtn]),
    list,
    status,
    nameInput ? el('label', { class: 'field' }, [el('span', { text: 'Nome do arquivo' }), nameInput]) : null,
    el('p', { class: 'hint small', text: spec.kind === 'save' ? 'Escolha a pasta, confira o nome e clique em Salvar aqui.' : spec.multiple ? 'Clique para marcar vários arquivos; duplo clique abre pastas ou escolhe um arquivo.' : 'Duplo clique escolhe o arquivo; clique simples marca e Escolher confirma.' }),
    el('div', { class: 'actions' }, [el('button', { type: 'button', class: 'btn ghost', text: 'Cancelar', onclick: () => finishPicker(null) }), okBtn]),
  ]);
}

function renderPickerList() {
  const p = picker;
  if (!p || !p.els) return;
  const { list, pathBar, status, okBtn } = p.els;
  pathBar.textContent = p.dir || '';
  list.replaceChildren(
    ...p.entries.map((entry) => {
      const row = el('div', { class: `picker-row${p.selected.has(entry.name) ? ' selected' : ''}`, html: entry.dir ? ICONS.folder : ICONS.file, title: entry.name });
      row.append(el('span', { class: 'picker-name', text: entry.name }), el('span', { class: 'picker-size', text: entry.dir ? '' : formatSize(entry.size) }));
      row.addEventListener('click', () => {
        if (entry.dir) return;
        if (p.spec.multiple) {
          if (p.selected.has(entry.name)) p.selected.delete(entry.name);
          else p.selected.add(entry.name);
        } else {
          p.selected.clear();
          p.selected.add(entry.name);
        }
        if (p.els.nameInput) p.els.nameInput.value = entry.name;
        renderPickerList();
      });
      row.addEventListener('dblclick', () => {
        if (entry.dir) loadDir(joinPath(p.dir, entry.name));
        else if (p.spec.kind === 'open') finishPicker([joinPath(p.dir, entry.name)]);
      });
      return row;
    }),
  );
  status.textContent = p.error || (p.entries.length === 1 ? '1 item' : p.entries.length ? `${p.entries.length} itens` : p.spec.exts && !p.showAll ? 'Nenhum arquivo deste tipo nesta pasta — "Mostrar todos os arquivos" tira o filtro.' : 'Pasta vazia.');
  okBtn.disabled = p.spec.kind === 'open' && !p.selected.size;
}

function welcome() {
  return el('div', { class: 'panel welcome' }, [
    el('img', { class: 'welcome-logo', src: '../../assets/brand/vincii-v.png', alt: 'Vincii', draggable: false }),
    el('h1', { text: 'Palette' }),
    el('p', { class: 'lead', text: 'Várias contas do WhatsApp, do Telegram, do Outlook e de e-mail num só lugar — mensagens, e-mails, notificações e chamadas de voz e vídeo.' }),
    el('ol', { class: 'steps' }, [
      el('li', { html: '<b>Adicione uma conta</b> de WhatsApp, Telegram, Outlook ou <span class="nowrap">e-mail</span> (Gmail, Yahoo, UOL, Locaweb, KingHost…) e dê um nome e uma cor a ela (Suporte, Vendas, Pessoal…); dá para mudar depois.' }),
      el('li', { html: 'No celular desse número: <b>WhatsApp › Dispositivos conectados › Conectar dispositivo</b>, ou <b>Telegram › Configurações › Dispositivos › Conectar dispositivo</b>, e escaneie o QR code. No e-mail, basta o endereço e a senha (Gmail, Yahoo e iCloud pedem uma <b>senha de app</b>).' }),
      el('li', { html: 'Repita para cada número ou endereço. Cada conta fica <b>isolada</b>, como se estivesse em outro computador.' }),
    ]),
    el('button', { type: 'button', class: 'btn primary', text: 'Adicionar conta', onclick: () => openModal({ type: 'account' }) }),
  ]);
}

// ---------- conta de e-mail (IMAP/SMTP) no formulário de conta ----------

const MAIL_PORTS = { imap: { tls: 993, starttls: 143 }, smtp: { tls: 465, starttls: 587 } };
const MAIL_SECURITY = { tls: 'SSL/TLS', starttls: 'STARTTLS' };
const MAIL_KINDS = { imap: 'recebimento (IMAP)', smtp: 'envio (SMTP)' };
/** De onde veio a configuração encontrada pelo main (shell:mail-discover). */
const MAIL_SOURCES = {
  preset: 'configuração conhecida do Palette',
  autoconfig: 'configuração publicada pelo provedor',
  ispdb: 'banco de provedores da Mozilla',
  srv: 'registros DNS do domínio',
  mx: 'servidor de e-mail do domínio (MX)',
  guess: 'palpite pelo nome do domínio — o teste confirma',
};
/** Endereço com o domínio em minúsculas (a parte local fica como foi digitada). */
const normalizeEmail = (value) => {
  const text = String(value || '').trim();
  const at = text.lastIndexOf('@');
  return at > 0 ? `${text.slice(0, at)}@${text.slice(at + 1).toLowerCase()}` : text;
};
const domainOf = (email) => {
  const at = email.lastIndexOf('@');
  return at > 0 ? email.slice(at + 1) : '';
};
const localOf = (email) => {
  const at = email.lastIndexOf('@');
  return at > 0 ? email.slice(0, at) : '';
};
/**
 * Endereço com o domínio em punycode, como o main guarda (account.mail.email) e como a busca devolve o usuário:
 * 'ana@exémplo.com.br' → 'ana@xn--exmplo-cva.com.br'. Domínio que a URL leria de outro jeito (/, ?, #, :…) fica como está.
 */
const asciiEmail = (email) => {
  const domain = domainOf(email);
  if (!domain || /[\s/?#\\:@%[\]]/.test(domain)) return email;
  try {
    return `${localOf(email)}@${new URL(`http://${domain}`).hostname}`;
  } catch {
    return email;
  }
};
/** Conta de e-mail que já tem este endereço (sem diferenciar maiúsculas, como o main confere). */
const mailAccountWith = (email) => {
  const wanted = [asciiEmail(email).toLowerCase(), email.toLowerCase()];
  return state.accounts.find((a) => a.service === 'mail' && a.mail && typeof a.mail.email === 'string' && wanted.includes(a.mail.email.toLowerCase())) || null;
};
/**
 * Como a busca derivou o usuário do endereço pedido: 'email' (o endereço completo) ou 'local' (a parte antes do @).
 * Outro valor (fixo no XML do provedor, por exemplo) não acompanha o endereço: null.
 */
const userFormat = (user, asked) => {
  if (!user || !asked) return null;
  if (user === asciiEmail(asked) || user === asked) return 'email';
  if (user === localOf(asked)) return 'local';
  return null;
};
const userFromFormat = (format, email) => (format === 'email' ? asciiEmail(email) : format === 'local' ? localOf(email) || null : null);
const validEmail = (email) => email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
const validHost = (host) => /^[a-z0-9.-]{1,253}$/.test(host);
const validPort = (port) => Number.isInteger(port) && port >= 1 && port <= 65535;
const securityOf = (value) => (value === 'starttls' ? 'starttls' : 'tls');
const serverText = (cfg) => `${cfg.host}:${cfg.port} (${MAIL_SECURITY[securityOf(cfg.security)]})`;
const sameServer = (a, b) => !!b && a.host === String(b.host || '').toLowerCase() && a.port === Number(b.port) && a.security === securityOf(b.security) && a.user === String(b.user || '');
const httpsUrl = (url) => (typeof url === 'string' && /^https:\/\/\S+$/i.test(url) ? url : null);
const clip = (text, max = 300) => (text.length > max ? `${text.slice(0, max)}…` : text);
const spinner = () => el('span', { class: 'spinner', 'aria-hidden': 'true' });

/** Campos do certificado: subject/issuer vêm como texto ou como objeto { CN, O… }; datas em ISO ou no formato do OpenSSL. */
const certName = (value) => {
  if (!value) return '';
  if (typeof value === 'object') return String(value.CN || value.O || Object.values(value).filter((v) => typeof v === 'string').join(', '));
  return String(value);
};
const certDate = (value) => {
  if (!value) return '?';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleDateString('pt-BR');
};
/** Impressão "AB:CD:…" em linhas de 8 bytes (quebra só entre bytes, fácil de conferir com o provedor). */
const fingerprintLines = (value) => (String(value).match(/[0-9A-Fa-f]{2}(?::|$)/g) || [String(value)]).reduce((lines, byte, i) => (i % 8 ? lines.slice(0, -1).concat(lines[lines.length - 1] + byte) : lines.concat(byte)), []).join('\n');
const certAltNames = (value) => (Array.isArray(value) ? value.join(', ') : String(value || '')).replace(/\b(DNS|IP Address):/g, '').trim();
function certReason(cert) {
  const reason = String(cert.reason || '');
  if (cert.selfSigned || /SELF_SIGNED|self.?signed|autoassinado/i.test(reason)) return 'O certificado é autoassinado: não foi emitido por uma autoridade que o sistema conhece.';
  if (/ALTNAME|hostname|host name|nome/i.test(reason)) return 'O certificado foi emitido para outro nome, não para este servidor.';
  if (/ISSUER|LEAF|CHAIN|unknown|desconhecid/i.test(reason)) return 'O certificado foi emitido por uma autoridade que o sistema não conhece.';
  return 'O sistema não reconhece o certificado deste servidor.';
}

/**
 * Seções de e-mail do formulário de conta: conta nova (chip E-mail) ou edição de uma conta de e-mail. Os nós vivem enquanto
 * o formulário existe — trocar de chip e voltar mantém o que foi digitado. Nada aqui fecha o formulário antes de o teste
 * de conexão dar certo (hooks.finish é chamado só depois dele, ou sem teste quando a edição não mexe em servidor nem senha).
 * A senha só existe nos campos e no pedido de teste/criação: nunca vai para log, estado ou `modal`.
 */
function createMailForm(existing, hooks) {
  const editing = !!existing;
  const prev = (existing && existing.mail) || null;
  const accountState = editing ? (existing.needsLink ? 'auth' : mailStateOf(existing)) : null;
  // Há senha de SMTP separada guardada (só o booleano, vindo do main): a caixa "Senha do SMTP diferente" já vem marcada
  const hadSeparate = editing && !!(prev && prev.smtpSeparate);
  // domain: domínio da última busca; asked: endereço para o qual ela foi feita; autoSnap: servidores como a busca os
  // deixou (diferente = o usuário mexeu, a busca não sobrescreve); autoUser: usuário que a busca pôs em cada servidor e
  // como ele sai do endereço ({ value, format }), para acompanhar o endereço corrigido depois; retryDiscovery: a busca
  // não achou (pode ter sido a rede) e roda de novo para o mesmo domínio; duplicate: endereço do aviso de conta repetida na tela
  const st = {
    discovery: null,
    domain: '',
    asked: '',
    discovering: null,
    retryDiscovery: false,
    seq: 0,
    autoSnap: '',
    autoUser: { imap: null, smtp: null },
    lastEmail: '',
    trusted: { imap: null, smtp: null },
    busy: false,
    duplicate: '',
  };

  const emailInput = el('input', { id: 'mail-email', class: 'input', type: 'email', maxlength: 254, placeholder: 'voce@exemplo.com.br', autocomplete: 'off', spellcheck: 'false', value: prev ? prev.email || '' : '', readonly: editing, title: editing ? 'O endereço não muda; para outro endereço, crie outra conta.' : null });
  const passwordInput = el('input', {
    id: 'mail-password',
    class: 'input',
    type: 'password',
    maxlength: 1024,
    autocomplete: 'new-password',
    spellcheck: 'false',
    placeholder: editing ? (accountState === 'auth' ? 'Digite a senha de novo' : 'Em branco: mantém a senha atual') : 'Senha da conta ou senha de app',
    'data-autofocus': editing && (accountState === 'auth' || accountState === 'tls') ? '1' : null,
  });
  const smtpPasswordInput = el('input', { id: 'mail-smtp-password', class: 'input', type: 'password', maxlength: 1024, autocomplete: 'new-password', spellcheck: 'false', placeholder: 'Senha do servidor de envio' });
  const reveal = el('button', { type: 'button', class: 'reveal', text: 'Mostrar', title: 'Mostrar ou ocultar a senha' });
  reveal.addEventListener('click', () => {
    const show = passwordInput.type === 'password';
    passwordInput.type = smtpPasswordInput.type = show ? 'text' : 'password';
    reveal.textContent = show ? 'Ocultar' : 'Mostrar';
  });
  const displayInput = el('input', { id: 'mail-display', class: 'input', type: 'text', maxlength: 100, placeholder: 'Ex.: Ana Souza', spellcheck: 'false', autocomplete: 'off', value: prev ? prev.displayName || '' : '' });
  const initialDisplay = displayInput.value.trim();

  // ---- servidores (configuração manual) ----
  const makeServer = (kind) => {
    const cfg = (prev && prev[kind]) || {};
    const security = securityOf(cfg.security);
    const host = el('input', { id: `mail-${kind}-host`, class: 'input', type: 'text', maxlength: 253, placeholder: `${kind}.exemplo.com.br`, spellcheck: 'false', autocomplete: 'off', value: cfg.host || '' });
    const port = el('input', { id: `mail-${kind}-port`, class: 'input', type: 'text', inputmode: 'numeric', maxlength: 5, spellcheck: 'false', autocomplete: 'off', value: String(cfg.port || MAIL_PORTS[kind][security]) });
    const sec = el('select', { id: `mail-${kind}-security`, class: 'input' }, Object.entries(MAIL_SECURITY).map(([value, label]) => el('option', { value, text: label })));
    sec.value = security;
    sec.addEventListener('change', () => {
      // A porta padrão da outra segurança vira a desta (993 ↔ 143, 465 ↔ 587); uma porta própria fica
      const other = sec.value === 'tls' ? 'starttls' : 'tls';
      if (!port.value.trim() || Number(port.value) === MAIL_PORTS[kind][other]) port.value = String(MAIL_PORTS[kind][securityOf(sec.value)]);
    });
    const user = el('input', { id: `mail-${kind}-user`, class: 'input', type: 'text', maxlength: 254, placeholder: 'Automático (o endereço de e-mail)', spellcheck: 'false', autocomplete: 'off', value: cfg.user || '' });
    return { host, port, sec, user };
  };
  const servers = { imap: makeServer('imap'), smtp: makeServer('smtp') };
  const readServer = (kind) => {
    const s = servers[kind];
    const port = s.port.value.trim();
    return { host: s.host.value.trim().toLowerCase(), port: /^\d{1,5}$/.test(port) ? Number(port) : NaN, security: securityOf(s.sec.value), user: s.user.value.trim() };
  };
  const snapshot = () => JSON.stringify([readServer('imap'), readServer('smtp')]);
  const fillServer = (kind, cfg = {}) => {
    const s = servers[kind];
    s.sec.value = securityOf(cfg.security);
    s.host.value = String(cfg.host || '');
    s.port.value = String(cfg.port || MAIL_PORTS[kind][s.sec.value]);
    s.user.value = String(cfg.user || '');
  };
  st.autoSnap = snapshot();

  const serverGroup = (kind, title) => {
    const s = servers[kind];
    return el('div', { class: 'server-group' }, [
      el('h4', { text: title }),
      el('div', { class: 'server-row' }, [
        el('label', { class: 'field' }, [el('span', { text: 'Servidor' }), s.host]),
        el('label', { class: 'field' }, [el('span', { text: 'Porta' }), s.port]),
        el('label', { class: 'field' }, [el('span', { text: 'Segurança' }), s.sec]),
      ]),
      el('label', { class: 'field' }, [el('span', { text: 'Usuário' }), s.user]),
    ]);
  };
  // Editando: a caixa começa como a conta está (desmarcar e salvar com a senha faz o SMTP usar a senha da conta)
  const smtpDifferent = el('input', { type: 'checkbox', id: 'mail-smtp-different', checked: hadSeparate });
  const smtpPasswordField = el('label', { class: 'field', hidden: !hadSeparate }, [el('span', { text: hadSeparate ? 'Senha do SMTP (em branco: mantém a atual)' : 'Senha do SMTP' }), smtpPasswordInput]);
  smtpDifferent.addEventListener('change', () => {
    smtpPasswordField.hidden = !smtpDifferent.checked;
    if (smtpDifferent.checked) smtpPasswordInput.focus();
  });
  const manualBox = el('div', { class: 'mail-manual', hidden: true }, [
    serverGroup('imap', 'Recebimento (IMAP)'),
    serverGroup('smtp', 'Envio (SMTP)'),
    el('label', { class: 'check' }, [smtpDifferent, el('span', { text: 'Senha do SMTP diferente da senha da conta' })]),
    smtpPasswordField,
    el('p', { class: 'hint small', text: 'Só conexões cifradas: SSL/TLS (portas 993 e 465) ou STARTTLS (143 e 587). Usuário em branco: o Palette tenta o endereço completo e depois a parte antes do @.' }),
  ]);
  // Só abre (o smoke e quem clica duas vezes não fecham sem querer o que já foi preenchido)
  const manualBtn = el('button', { id: 'mail-manual', type: 'button', class: 'link-btn', text: editing ? 'Alterar servidores (IMAP e SMTP)…' : 'Configuração manual…' });
  const openManual = (focus) => {
    manualBox.hidden = false;
    manualBtn.hidden = true;
    if (focus) servers.imap.host.focus();
  };
  manualBtn.addEventListener('click', () => openManual(true));
  // Editando conta com senha de SMTP própria: a caixa já vem marcada e o campo da senha do SMTP fica dentro da
  // configuração manual — ela já abre, para o campo estar à vista sem procurar. Conta nova não muda (hadSeparate é falso)
  if (hadSeparate) openManual(false);

  // ---- configuração encontrada (ou estado da conta, na edição) ----
  const confirmInput = el('input', { type: 'checkbox', id: 'mail-confirm-host' });
  const confirmRow = el('label', { class: 'check' }, [confirmInput, el('span', { text: 'Confirmo: são os servidores do meu provedor' })]);
  const info = el('div', { class: 'mail-discovery', hidden: true });
  const found = () => !!(st.discovery && st.discovery.ok && st.discovery.imap && st.discovery.smtp);
  const providerOf = () => (found() && st.discovery.provider && typeof st.discovery.provider === 'object' ? st.discovery.provider : null);
  /** Os servidores em uso são os que a busca sugeriu (para o aviso de host de fora e o provedor guardado na conta). */
  const usingDiscovered = () =>
    found() && st.domain === domainOf(normalizeEmail(emailInput.value)) && (readServer('imap').host === String(st.discovery.imap.host).toLowerCase() || readServer('smtp').host === String(st.discovery.smtp.host).toLowerCase());
  const outsideHosts = () => {
    const hosts = [...new Set([st.discovery.imap.host, st.discovery.smtp.host].map((h) => String(h || '').toLowerCase()))];
    const outside = hosts.filter((h) => h !== st.domain && !h.endsWith(`.${st.domain}`));
    return outside.length ? outside : hosts;
  };
  const linkButton = (text, url) => el('button', { type: 'button', class: 'link-btn', text, onclick: () => api.openExternal(url) });
  const useOutlookButton = (id = null) => el('button', { type: 'button', id, class: 'btn primary small', text: 'Usar Outlook', onclick: () => hooks.useOutlook() });

  const renderInfo = () => {
    const parts = [];
    let tone = '';
    if (editing) {
      if (accountState === 'auth') {
        tone = 'caution';
        parts.push(el('b', { text: 'O servidor recusou a senha' }), el('span', { text: 'Digite a senha de novo e salve: o Palette testa a conexão antes de guardar.' }));
      } else if (accountState === 'tls') {
        tone = 'caution';
        parts.push(el('b', { text: 'O certificado do servidor mudou' }), el('span', { text: 'Digite a senha e salve: o Palette mostra o certificado novo para você conferir antes de confiar nele.' }));
      }
      if (prev && prev.imap && prev.smtp && prev.imap.host && prev.smtp.host) {
        const pinned = prev.pinned && (prev.pinned.imap || prev.pinned.smtp) ? ' · certificado próprio confiado' : '';
        parts.push(el('span', { class: 'mail-servers', text: `Entrada ${serverText(prev.imap)} · Envio ${serverText(prev.smtp)}${pinned}` }));
      }
    } else if (st.domain && st.discovering) {
      parts.push(el('span', { class: 'mail-pending' }, [spinner(), el('span', { text: `Procurando a configuração de ${st.domain}…` })]));
    } else if (st.discovery && st.discovery.microsoft) {
      tone = 'caution';
      parts.push(
        el('b', { text: 'Conta da Microsoft' }),
        el('span', { text: 'Contas da Microsoft não aceitam senha em apps de e-mail. Use o serviço Outlook.' }),
        el('div', { class: 'actions start' }, [useOutlookButton('mail-use-outlook')]),
      );
    } else if (found()) {
      const d = st.discovery;
      const provider = providerOf();
      const source = MAIL_SOURCES[d.source] || '';
      const appUrl = provider && httpsUrl(provider.appPasswordUrl);
      parts.push(el('div', { class: 'mail-found' }, [el('b', { text: (provider && provider.name) || 'Servidores encontrados' }), source ? el('span', { class: 'mail-source', text: ` · ${source}` }) : null]));
      if (provider && provider.hint) parts.push(el('span', { text: String(provider.hint) }));
      else if (appUrl) parts.push(el('span', { text: 'Use uma senha de app: a senha normal da conta não funciona em apps de e-mail.' }));
      if (appUrl) parts.push(linkButton('Criar senha de app ↗', appUrl));
      if (d.confirmHost) {
        tone = 'caution';
        parts.push(el('span', { text: `Os servidores sugeridos ficam fora do seu domínio: ${outsideHosts().join(', ')}. Confirme se são do seu provedor.` }));
        confirmRow.hidden = false;
        parts.push(confirmRow);
      }
      parts.push(el('span', { class: 'mail-servers', text: `Entrada ${serverText(d.imap)} · Envio ${serverText(d.smtp)}` }));
      // O usuário já tinha posto outros servidores à mão: a busca não sobrescreve, mas oferece
      const same = ['imap', 'smtp'].every((kind) => {
        const cur = readServer(kind);
        return cur.host === String(d[kind].host || '').toLowerCase() && cur.port === Number(d[kind].port) && cur.security === securityOf(d[kind].security);
      });
      if (!same) {
        parts.push(
          el('button', {
            type: 'button',
            class: 'link-btn',
            text: 'Usar estes servidores',
            onclick: () => {
              fillDiscovered(d);
              st.autoSnap = snapshot();
              renderInfo();
            },
          }),
        );
      }
    } else if (st.discovery) {
      // Sem resposta a tempo (ou sem rede) não quer dizer que o domínio não tem configuração: dá para procurar de novo
      const offline = !!(st.discovery.timeout || st.discovery.offline) || navigator.onLine === false;
      parts.push(
        el('span', {
          text: offline
            ? `Sem conexão para procurar a configuração de ${st.domain} — tente de novo, ou preencha os servidores abaixo (o seu provedor informa).`
            : `Não achamos a configuração de ${st.domain}. Preencha os servidores abaixo (o seu provedor informa).`,
        }),
      );
      if (st.retryDiscovery) {
        parts.push(
          el('button', {
            id: 'mail-discover-again',
            type: 'button',
            class: 'link-btn',
            text: 'Procurar de novo',
            onclick: () => {
              const email = normalizeEmail(emailInput.value);
              if (st.busy || !validEmail(email) || domainOf(email) !== st.domain) return;
              clearFeedback();
              discover(email, true);
            },
          }),
        );
      }
    }
    info.className = `mail-discovery${tone ? ` ${tone}` : ''}`;
    info.hidden = !parts.length;
    // "Confirmo" fica sempre no DOM (escondido quando não é preciso): quem procura #mail-confirm-host sempre o acha
    if (!parts.includes(confirmRow)) {
      confirmRow.hidden = true;
      parts.push(confirmRow);
    }
    info.replaceChildren(...parts);
  };

  /**
   * Usuário que a busca pôs no servidor acompanha o endereço atual: o endereço completo ou a parte antes do @ do endereço
   * digitado agora, não do que estava no campo quando a busca começou (UOL, BOL e iCloud entram com a parte local —
   * "ana" no lugar de "anas" tentaria a caixa de outra pessoa). Usuário que a pessoa trocou à mão fica.
   */
  const followEmail = (email) => {
    for (const kind of ['imap', 'smtp']) {
      const auto = st.autoUser[kind];
      const user = servers[kind].user;
      if (!auto || user.value.trim() !== auto.value) continue;
      const next = userFromFormat(auto.format, email);
      if (!next) continue;
      user.value = next;
      st.autoUser[kind] = { value: next, format: auto.format };
    }
  };
  /** Servidores da busca nos campos; cada usuário guarda como saiu do endereço pedido e já segue o endereço atual. */
  const fillDiscovered = (d) => {
    for (const kind of ['imap', 'smtp']) {
      fillServer(kind, d[kind]);
      const value = servers[kind].user.value.trim();
      const format = userFormat(value, st.asked);
      st.autoUser[kind] = format ? { value, format } : null;
    }
    const now = normalizeEmail(emailInput.value);
    if (validEmail(now)) followEmail(now);
  };

  /**
   * Procura os servidores do domínio (uma vez por domínio; a mesma promessa para quem chegar enquanto procura). Busca que
   * não achou (sem rede, demorou) roda de novo para o mesmo domínio — ao sair do campo e no Adicionar só com os servidores
   * ainda como a busca deixou; `force` ("Procurar de novo") mesmo com servidores digitados, que ela não sobrescreve.
   */
  const discover = (email, force = false) => {
    const domain = domainOf(email);
    if (!domain) return Promise.resolve();
    if (domain === st.domain && !(st.retryDiscovery && (force || snapshot() === st.autoSnap))) return st.discovering || Promise.resolve();
    const mine = ++st.seq;
    st.domain = domain;
    st.discovery = null;
    st.retryDiscovery = false;
    confirmInput.checked = false;
    // Sempre assíncrono (mesmo se a ponte faltar e lançar na hora): st.discovering é posto antes de a busca terminar
    const run = Promise.resolve()
      .then(() => api.mailDiscover(email))
      .catch(() => null)
      .then((result) => {
        if (mine !== st.seq) return; // outro domínio digitado enquanto procurava: vale a busca nova
        st.discovering = null;
        st.discovery = result && typeof result === 'object' ? result : { ok: false };
        st.asked = email;
        // Não achou (fora a Microsoft e o endereço que o main recusa): pode ter sido a rede, então não fica guardado
        st.retryDiscovery = !found() && !st.discovery.microsoft && !st.discovery.invalid;
        const untouched = snapshot() === st.autoSnap;
        if (found()) {
          if (untouched) {
            fillDiscovered(st.discovery); // endereço corrigido enquanto procurava: os usuários já seguem o atual
            st.autoSnap = snapshot();
          }
        } else {
          // Microsoft ou não achou: servidores de um domínio anterior não ficam nos campos
          if (untouched) {
            fillServer('imap');
            fillServer('smtp');
            st.autoUser = { imap: null, smtp: null };
            st.autoSnap = snapshot();
          }
          if (!st.discovery.microsoft) openManual(false);
        }
        renderInfo();
      });
    st.discovering = run;
    renderInfo();
    return run;
  };
  const forgetDiscovery = () => {
    st.seq++;
    st.domain = '';
    st.discovery = null;
    st.discovering = null;
    st.retryDiscovery = false;
    renderInfo();
  };
  /**
   * Endereço mudou: usuários postos pela busca seguem o formato dela (endereço completo ou parte local); um usuário igual
   * ao endereço anterior inteiro (digitado assim) acompanha como antes. Comparação também em punycode (domínio IDN).
   */
  const syncUsers = (email) => {
    const untouched = snapshot() === st.autoSnap;
    followEmail(email);
    if (st.lastEmail && st.lastEmail !== email) {
      const before = asciiEmail(st.lastEmail);
      for (const kind of ['imap', 'smtp']) {
        const user = servers[kind].user;
        const current = user.value.trim();
        const auto = st.autoUser[kind];
        if (!current || (auto && current === auto.value)) continue;
        if (current === st.lastEmail) user.value = email;
        else if (current === before) user.value = asciiEmail(email);
      }
    }
    st.lastEmail = email;
    if (untouched) st.autoSnap = snapshot();
  };
  if (!editing) {
    emailInput.addEventListener('input', () => {
      hooks.onEmail();
      // Outro domínio: o que foi encontrado (e o erro ou certificado mostrado) era do anterior; a busca nova roda ao sair
      // do campo ou ao enviar
      if (st.domain && domainOf(normalizeEmail(emailInput.value)) !== st.domain) {
        forgetDiscovery();
        clearFeedback();
      } else if (st.duplicate && normalizeEmail(emailInput.value) !== st.duplicate) clearFeedback(); // o aviso de endereço repetido era do endereço anterior
    });
    emailInput.addEventListener('blur', () => {
      const email = normalizeEmail(emailInput.value);
      if (st.busy || !validEmail(email)) return;
      if (emailInput.value !== email) emailInput.value = email; // domínio em minúsculas, como será guardado
      syncUsers(email);
      // Endereço que já está no Palette: avisa já (sem tirar o foco de onde a pessoa foi) e nem procura os servidores.
      // O aviso já na tela para este endereço não é refeito: o clique em "Abrir a conta" tira o foco daqui, e refazer o
      // botão entre o mousedown e o mouseup perderia o clique
      const existingAccount = mailAccountWith(email);
      if (existingAccount) return st.duplicate === email && !errorBox.hidden ? undefined : showDuplicate(existingAccount.id, true, email);
      discover(email);
    });
  }

  const fields = el('fieldset', { class: 'mail-fields' }, [
    el('label', { class: 'field' }, [el('span', { text: 'Endereço de e-mail' }), emailInput]),
    el('label', { class: 'field' }, [el('span', { text: editing ? 'Senha (em branco: mantém a atual)' : 'Senha' }), el('div', { class: 'input-wrap' }, [passwordInput, reveal])]),
    info,
    el('label', { class: 'field' }, [el('span', { text: 'Nome do remetente (opcional)' }), displayInput]),
    manualBtn,
    manualBox,
  ]);
  renderInfo();

  // ---- teste, erros e cartão do certificado (perto dos botões) ----
  const status = el('p', { class: 'mail-status', hidden: true, 'aria-live': 'polite' });
  const errorBox = el('div', { class: 'mail-error', hidden: true, role: 'alert' });
  const certCard = el('div', { class: 'mail-cert', hidden: true });
  const feedback = el('div', { class: 'mail-feedback' }, [certCard, errorBox, status]);
  // Mostra o nó rolando o mínimo; para o resultado do teste, os botões logo abaixo também ficam à vista
  const bringIntoView = (node) => requestAnimationFrame(() => node && node.isConnected && node.scrollIntoView({ block: 'nearest' }));
  const showFeedback = () => bringIntoView(feedback.nextElementSibling || feedback);
  const clearFeedback = () => {
    errorBox.hidden = certCard.hidden = true;
    errorBox.replaceChildren();
    certCard.replaceChildren();
    st.duplicate = '';
  };
  /**
   * Um só .mail-error: logo abaixo do campo com problema (que recebe o foco) ou, sem campo, acima dos botões. `quiet`:
   * o erro fica junto do campo, mas o foco não volta para ele (aviso ao sair do campo).
   */
  const showError = (title, detail = null, actions = [], focus = null, quiet = false) => {
    certCard.hidden = true;
    certCard.replaceChildren();
    st.duplicate = '';
    errorBox.replaceChildren(...[el('b', { text: title }), detail ? el('small', { text: detail }) : null, actions.length ? el('div', { class: 'actions start' }, actions) : null].filter(Boolean));
    // Servidor/porta ficam numa grade de 3 colunas: o erro vai abaixo da linha inteira, não dentro dela
    const anchor = !focus ? null : focus === confirmInput ? info : focus.closest('.server-row') || focus.closest('label.field, label.check');
    if (anchor) anchor.after(errorBox);
    else certCard.after(errorBox);
    errorBox.hidden = false;
    if (focus && !quiet) focus.focus();
    if (anchor) bringIntoView(errorBox);
    else showFeedback();
  };
  /**
   * O endereço já é de uma conta do Palette: duas contas iguais notificariam cada e-mail duas vezes e contariam as não
   * lidas em dobro. Nada é testado nem criado; "Abrir a conta" fecha o formulário e mostra a que já existe.
   */
  const showDuplicate = (existingId, quiet = false, email = normalizeEmail(emailInput.value)) => {
    const open = typeof existingId === 'string' && existingId ? [el('button', { id: 'mail-open-existing', type: 'button', class: 'btn primary small', text: 'Abrir a conta', onclick: () => hooks.openAccount(existingId) })] : [];
    showError('Este e-mail já está no Palette.', 'Para mudar a senha ou os servidores, edite a conta que já existe (botão direito no ícone dela).', open, emailInput, quiet);
    st.duplicate = email; // o endereço do aviso na tela
  };
  const setBusy = (text) => {
    st.busy = !!text;
    fields.disabled = st.busy;
    hooks.setLocked(st.busy);
    status.replaceChildren(...(text ? [spinner(), el('span', { text })] : []));
    status.hidden = !text;
    if (text) showFeedback();
  };
  const pinFor = (kind, cfg) => {
    const trusted = st.trusted[kind];
    return trusted && trusted.host === cfg.host && trusted.port === cfg.port ? trusted.pin : null;
  };

  const showCert = (items, cfgs) => {
    errorBox.hidden = true;
    errorBox.replaceChildren();
    // O mesmo certificado nos dois servidores (o comum na hospedagem): um bloco só
    const groups = [];
    for (const { kind, error } of items) {
      const cert = error.detail;
      const same = groups.find((g) => g.cert.fingerprint256 === cert.fingerprint256);
      if (same) same.kinds.push(kind);
      else groups.push({ cert, kinds: [kind] });
    }
    const changed = items.some(({ error }) => error.code === 'tls-pin');
    const hadPin = editing && prev && prev.pinned && items.some(({ kind }) => prev.pinned[kind] && prev[kind] && String(prev[kind].host || '').toLowerCase() === cfgs[kind].host);
    const trust = el('button', { id: 'mail-trust', type: 'button', class: 'btn primary small', text: groups.length > 1 ? 'Confiar nestes certificados' : 'Confiar neste certificado' });
    trust.addEventListener('click', () => {
      if (st.busy) return;
      for (const { kind, error } of items) st.trusted[kind] = { host: cfgs[kind].host, port: cfgs[kind].port, pin: { fingerprint256: error.detail.fingerprint256, pem: error.detail.pem } };
      submit(); // testa de novo, agora com o certificado fixado
    });
    const row = (label, value, cls) => [el('dt', { text: label }), el('dd', { class: cls || null, text: value })];
    const nodes = [
      el('div', { class: 'cert-head' }, [el('span', { class: 'cert-icon', html: ACCOUNT_ICONS.shield[1] }), el('b', { text: changed ? 'O certificado do servidor mudou' : 'Certificado não confiável' })]),
      el('p', {
        text: changed
          ? 'Ele é diferente do que você confiou antes. Só confie no novo se o seu provedor confirmou a troca.'
          : `${certReason(groups[0].cert)} Só confie se você sabe que este é o servidor do seu provedor — na dúvida, confira a impressão SHA-256 com ele.`,
      }),
      hadPin ? el('p', { class: 'small', text: 'Você já tinha confiado num certificado deste servidor: confira se a impressão é a mesma.' }) : null,
      ...groups.map(({ cert, kinds }) => {
        const subject = certName(cert.subject);
        const alt = certAltNames(cert.altNames);
        const issuer = certName(cert.issuer);
        return el('dl', {}, [
          ...row(kinds.length > 1 ? 'Servidores' : 'Servidor', kinds.map((k) => `${cfgs[k].host}:${cfgs[k].port} (${k.toUpperCase()})`).join(' e ')),
          ...row('Emitido para', clip(alt && alt !== subject ? `${subject || '?'} (${alt})` : subject || alt || '?')),
          ...row('Emissor', clip(`${issuer || '?'}${cert.selfSigned ? ' (o próprio servidor)' : ''}`)),
          ...row('Validade', `${certDate(cert.validFrom)} a ${certDate(cert.validTo)}`),
          ...row('SHA-256', fingerprintLines(cert.fingerprint256), 'fp'),
        ]);
      }),
      el('div', { class: 'actions start' }, [trust]),
    ];
    certCard.replaceChildren(...nodes.filter(Boolean)); // replaceChildren escreveria "null" no lugar de um item ausente
    certCard.hidden = false;
    showFeedback();
  };

  /** Mensagem por código de erro do teste (§2 do contrato); o texto do motor entra como detalhe quando ajuda. */
  const showFailure = (result, cfgs) => {
    const failures = [];
    if (!result || !result.imap || !result.smtp) failures.push({ kind: null, error: (result && result.error) || { code: 'unknown' } });
    else for (const kind of ['imap', 'smtp']) if (!result[kind].ok) failures.push({ kind, error: result[kind].error || { code: 'unknown' } });
    const untrusted = failures.filter(
      ({ kind, error }) => kind && (error.code === 'tls-untrusted' || error.code === 'tls-pin') && error.detail && typeof error.detail.fingerprint256 === 'string' && typeof error.detail.pem === 'string',
    );
    if (untrusted.length) return showCert(untrusted, cfgs);
    const { kind, error } = failures[0];
    const cfg = cfgs[kind || 'imap'];
    const message = typeof error.message === 'string' ? clip(error.message.trim(), 200) : '';
    switch (error.code) {
      case 'auth': {
        if (kind === 'smtp') {
          openManual(false);
          // Caixa já marcada (inclusive a senha de SMTP guardada, testada com a caixa marcada e o campo em branco): a
          // senha do SMTP é que foi recusada — ou ela virou a mesma da conta
          if (smtpDifferent.checked) {
            return showError(
              'O servidor de envio (SMTP) recusou o usuário ou a senha.',
              'O recebimento funcionou. Confira a senha do SMTP — ou desmarque “Senha do SMTP diferente” se o envio agora usa a mesma senha da conta.',
              [],
              smtpPasswordInput,
            );
          }
          return showError('O servidor de envio (SMTP) recusou o usuário ou a senha.', 'O recebimento funcionou. Se a senha do SMTP for outra, marque “Senha do SMTP diferente” na configuração manual.', [], smtpDifferent);
        }
        // O provedor que pede senha de app já está explicado (com o link) na caixa logo abaixo da senha
        const provider = !editing && usingDiscovered() ? providerOf() : null;
        const appUrl = provider && httpsUrl(provider.appPasswordUrl);
        return showError(
          'Usuário ou senha recusados.',
          appUrl
            ? `${provider.name || 'Este provedor'} pede uma senha de app, não a senha normal da conta — o link para criar está logo abaixo.`
            : 'Confira a senha. Se a conta tem verificação em duas etapas, crie uma senha de app no site do provedor.',
          [],
          passwordInput,
        );
      }
      case 'connect':
        openManual(false);
        return showError(`Não foi possível conectar a ${cfg.host}:${cfg.port}.`, [message, 'Confira o servidor, a porta e a segurança.'].filter(Boolean).join(' '), [], servers[kind || 'imap'].host);
      case 'tls-expired': {
        const cert = error.detail || {};
        return showError(`O certificado de ${cfg.host} venceu${cert.validTo ? ` em ${certDate(cert.validTo)}` : ''}.`, 'O Palette não se conecta a servidor com certificado vencido. Avise o seu provedor.');
      }
      case 'tls-untrusted':
      case 'tls-pin':
        return showError(`O certificado de ${cfg.host} não é confiável.`, message || null);
      case 'protocol':
        return showError(`O servidor de ${kind ? MAIL_KINDS[kind] : 'e-mail'} respondeu algo inesperado.`, message || 'Confira a porta e a segurança.');
      case 'canceled':
        return showError('O teste demorou demais.', 'Confira a conexão com a internet e os servidores, e tente de novo.');
      case 'offline':
        return showError('Sem conexão com a internet.', 'Conecte-se e tente de novo.');
      default:
        return showError(message || 'Não foi possível testar a conta.', kind ? `Falha no ${MAIL_KINDS[kind]}.` : null);
    }
  };

  async function submit() {
    if (st.busy) return;
    clearFeedback();
    const email = editing ? (prev && prev.email) || normalizeEmail(emailInput.value) : normalizeEmail(emailInput.value);
    if (!editing) emailInput.value = email;
    if (!validEmail(email)) return showError('Digite um endereço de e-mail válido.', 'Exemplo: voce@exemplo.com.br', [], emailInput);
    if (!editing) {
      // Endereço que já está no Palette: nem testa (o main também recusa, caso a lista aqui esteja atrasada)
      const existingAccount = mailAccountWith(email);
      if (existingAccount) return showDuplicate(existingAccount.id);
    }
    const password = passwordInput.value; // sem trim: espaço pode fazer parte da senha
    const smtpPassword = smtpDifferent.checked ? smtpPasswordInput.value : '';
    // Editando, caixa desmarcada: o SMTP usa a senha da conta (a separada guardada cai). Vai junto da senha, no teste e
    // no salvar, para o main testar e guardar a mesma coisa; caixa marcada e campo em branco = mantém a guardada
    const smtpSame = editing && !smtpDifferent.checked;
    const dropSeparate = hadSeparate && smtpSame; // a conta tinha senha de SMTP própria e a caixa foi desmarcada
    if (!editing && !password) return showError('Digite a senha da conta.', null, [], passwordInput);
    // Caixa marcada sem senha de SMTP guardada para manter: precisa da senha
    if (smtpDifferent.checked && !smtpPassword && !hadSeparate) {
      openManual(false);
      return showError('Digite a senha do SMTP.', 'Ou desmarque “Senha do SMTP diferente”.', [], smtpPasswordInput);
    }

    if (!editing) {
      syncUsers(email);
      // Servidores não escolhidos à mão: usa a busca (inclusive quando se envia sem sair do campo do endereço; e de
      // novo quando a anterior não achou nada — pode ter sido a rede)
      if (snapshot() === st.autoSnap && (st.domain !== domainOf(email) || st.discovering || st.retryDiscovery)) {
        setBusy('Procurando a configuração do servidor…');
        await discover(email);
        setBusy(null);
        if (!hooks.alive()) return;
      }
      if (st.discovery && st.discovery.microsoft && st.domain === domainOf(email) && snapshot() === st.autoSnap) {
        return showError('Contas da Microsoft não aceitam senha em apps de e-mail.', 'Use o serviço Outlook: ele entra com a sua conta Microsoft, pessoal ou do trabalho.', [useOutlookButton()]);
      }
    }

    const imap = readServer('imap');
    const smtp = readServer('smtp');
    for (const [kind, cfg] of [['imap', imap], ['smtp', smtp]]) {
      const s = servers[kind];
      const what = MAIL_KINDS[kind];
      if (!cfg.host) {
        openManual(false);
        const notFound = !editing && st.discovery && !found() && !st.discovery.microsoft;
        const offline = notFound && (!!(st.discovery.timeout || st.discovery.offline) || navigator.onLine === false);
        return showError(
          `Preencha o servidor de ${what}.`,
          offline
            ? 'Sem conexão para procurar a configuração automática: confira a internet e clique em Adicionar de novo, ou preencha os servidores (o seu provedor informa).'
            : notFound
              ? 'Não achamos a configuração automática deste domínio; o seu provedor informa os servidores.'
              : null,
          [],
          s.host,
        );
      }
      if (!validHost(cfg.host)) {
        openManual(false);
        return showError(`Servidor de ${what} inválido.`, 'Use só o nome do servidor, sem “https://” nem espaços (ex.: imap.exemplo.com.br).', [], s.host);
      }
      if (!validPort(cfg.port)) {
        openManual(false);
        return showError(`Porta de ${what} inválida.`, 'Um número de 1 a 65535 (normalmente 993 ou 143 no IMAP, 465 ou 587 no SMTP).', [], s.port);
      }
    }
    if (!editing && st.discovery && st.discovery.confirmHost && usingDiscovered() && !confirmInput.checked) {
      return showError('Confirme os servidores sugeridos.', `Eles ficam fora do domínio do seu e-mail (${outsideHosts().join(', ')}). Marque “Confirmo” se são mesmo do seu provedor.`, [], confirmInput);
    }

    const displayName = displayInput.value.trim();
    const displayChanged = displayName !== initialDisplay;
    if (editing) {
      const serversChanged = !sameServer(imap, prev && prev.imap) || !sameServer(smtp, prev && prev.smtp);
      // Só nome, cor, pasta ou remetente mudaram: salva sem testar (senha e servidores ficam como estão)
      if (!serversChanged && !password && !smtpPassword && !dropSeparate) return hooks.finish(displayChanged ? { mail: { displayName } } : {});
      if (!password) {
        const title = serversChanged
          ? 'Digite a senha para testar os servidores novos.'
          : dropSeparate
            ? 'Digite a senha da conta para usá-la também no envio.'
            : 'Digite também a senha da conta.';
        return showError(title, 'O Palette testa a conexão antes de guardar a mudança.', [], passwordInput);
      }
    }

    const pins = { imap: pinFor('imap', imap), smtp: pinFor('smtp', smtp) };
    const provider = editing ? (prev && prev.provider) || null : usingDiscovered() && providerOf() && typeof providerOf().id === 'string' ? providerOf().id : null;
    const config = { email, displayName, signature: editing ? (prev && prev.signature) || '' : '', imap: { ...imap }, smtp: { ...smtp }, provider };
    // O mesmo pedido de senha vai ao teste e ao salvar: o que o main testa é o que ele guarda
    const secret = { password, ...(smtpPassword ? { smtpPassword } : {}), ...(smtpSame ? { smtpSame: true } : {}) };
    setBusy('Testando conexão…');
    let result = null;
    try {
      // Editando: o id deixa o main reaproveitar o certificado já confiado da conta (mesmo servidor) e a senha de SMTP
      // separada guardada (caixa marcada, campo em branco) no teste
      result = await api.mailTest({ mail: { ...config, pins }, ...secret, pins, ...(editing ? { id: existing.id } : {}) });
    } catch {
      result = null;
    }
    setBusy(null);
    if (!hooks.alive()) return; // formulário fechado durante o teste: nada é criado nem salvo
    // O main achou o endereço numa conta que esta lista ainda não tinha (barra atrasada): o mesmo aviso
    if (!editing && result && result.duplicate === true) return showDuplicate(typeof result.existingId === 'string' ? result.existingId : null);
    if (!(result && result.imap && result.imap.ok && result.smtp && result.smtp.ok)) return showFailure(result, { imap, smtp });
    // Usuário que funcionou (com o campo vazio o main tenta o endereço completo e depois a parte local)
    for (const [kind, cfg] of [['imap', imap], ['smtp', smtp]]) {
      const worked = result.user && typeof result.user[kind] === 'string' ? result.user[kind].trim() : '';
      cfg.user = worked || cfg.user || email;
      servers[kind].user.value = cfg.user;
    }
    const mail = editing ? { imap, smtp, pins, ...(displayChanged ? { displayName } : {}) } : { email, displayName, signature: '', imap, smtp, pins, provider };
    return hooks.finish({ mail, ...secret });
  }

  return {
    fields,
    feedback,
    submit,
    busy: () => st.busy,
    /** Endereço digitado (ou o da conta, na edição): nome da conta quando o campo Nome fica vazio. */
    email: () => (editing ? (prev && prev.email) || '' : normalizeEmail(emailInput.value)),
    focus: () => {
      if (!editing && !emailInput.value) emailInput.focus();
    },
  };
}

function accountForm(id) {
  const existing = id ? state.accounts.find((a) => a.id === id) : null;
  const used = new Set(state.accounts.map((a) => a.color));
  let color = existing ? existing.color : state.colors.find((c) => !used.has(c)) || state.colors[state.accounts.length % state.colors.length] || '#00C9B1';
  let avatar = (existing && existing.avatar) || 'initials';
  let icon = (existing && existing.icon) || 'briefcase';
  let image = (existing && existing.image) || null;
  const photo = existing ? existing.photo : null;
  let service = existing ? existing.service || 'whatsapp' : (modal && SERVICE_LABELS[modal.service] ? modal.service : 'whatsapp');
  let folder = existing ? existing.folder || null : state.activeFolder || null; // conta nova entra na pasta aberta
  const linkToken = !existing && modal ? modal.linkToken || null : null;
  if (avatar === 'photo' && !photo) avatar = 'initials';
  if (avatar === 'image' && !image) avatar = 'initials';
  // Seções de e-mail: criadas na primeira vez que o serviço é E-mail; trocar de chip e voltar mantém o que foi digitado
  let mail = null;
  const isMail = () => (existing ? existing.service === 'mail' : service === 'mail');

  const nameInput = el('input', { class: 'input', type: 'text', maxlength: 32, placeholder: 'Ex.: Suporte, Vendas, Pessoal', value: existing ? existing.name : '', spellcheck: 'false' });
  const swatches = el('div', { class: 'swatches' });
  const preview = el('span', { class: 'avatar preview' });
  const kinds = el('div', { class: 'chips' });
  const detail = el('div', { class: 'avatar-detail' });
  const services = el('div', { class: 'chips' });
  const folderChips = el('div', { class: 'chips' });
  const hint = el('p', { class: 'hint' });
  const mailHint = () =>
    state.mailStorage && state.mailStorage.memoryOnly
      ? 'Qualquer provedor por IMAP e SMTP. Sem chaveiro do sistema: a senha fica só nesta sessão (o Palette pede de novo ao abrir).'
      : 'Qualquer provedor por IMAP e SMTP (Gmail, Yahoo, iCloud, UOL, Locaweb, KingHost, Hostinger…). O Palette testa a conexão antes de criar a conta; a senha fica cifrada neste computador.';
  const hintFor = () =>
    existing
      ? existing.service === 'mail'
        ? 'Conta de e-mail. Nome, cor e avatar aparecem só na barra lateral; o endereço não muda (para outro endereço, crie outra conta).'
        : `Conta de ${serviceLabel(existing)}. Nome, cor e avatar aparecem só na barra lateral.`
      : service === 'telegram'
        ? 'Depois de criar, entre pelo QR code (Telegram no celular › Configurações › Dispositivos › Conectar dispositivo) ou pelo número de telefone.'
        : service === 'outlook'
          ? 'Depois de criar, entre com sua conta Microsoft (pessoal ou do trabalho). O Palette avisa quando chega e-mail novo.'
          : service === 'mail'
            ? mailHint()
            : 'Cada conta é um aparelho vinculado separado: depois de criar, escaneie o QR code com o celular desse número.';

  const current = () => ({ name: nameInput.value || (existing ? existing.name : (isMail() && mail && mail.email()) || 'Conta'), color, avatar, icon, image, photo });
  const nameRow = el('div', { class: 'avatar-row' }, [preview, el('label', { class: 'field grow' }, [el('span', { text: 'Nome' }), nameInput])]);
  const submitBtn = el('button', { type: 'submit', class: 'btn primary', text: existing ? 'Salvar' : 'Adicionar' });
  const actions = el('div', { class: 'actions' }, [el('button', { type: 'button', class: 'btn ghost', text: 'Cancelar', onclick: dismiss }), submitBtn]);
  /** Onde o formulário está: na tela, guardado sob o seletor de arquivos (volta quando ele fechar) ou fechado. */
  const formState = () => {
    if (form.isConnected) return modal && modal.type === 'account' ? 'shown' : null;
    if (picker && picker.saved && picker.saved.nodes.includes(form)) return 'saved';
    return null;
  };
  const mailHooks = {
    onEmail: () => paintAvatar(preview, current()),
    useOutlook: () => {
      service = 'outlook';
      refresh();
    },
    setLocked: (on) => {
      submitBtn.disabled = on;
      services.classList.toggle('locked', on);
    },
    alive: () => !!formState(),
    /** "Abrir a conta" do aviso de endereço repetido: fecha o formulário (nada foi criado) e mostra a conta que já existe. */
    openAccount: (id) => {
      if (formState() === 'shown') closeModal();
      api.select(id);
    },
    finish: (extra) => {
      const where = formState();
      if (!where) return;
      const name = nameInput.value.trim() || mail.email() || (existing ? existing.name : '');
      const data = existing ? { name, color, avatar, icon, image, folder, ...extra } : { name, color, avatar, icon, image, service: 'mail', folder, ...extra };
      if (where === 'shown') dismiss();
      else picker.saved = null; // o seletor entrou por cima durante o teste: ao terminar, fecha em vez de devolver o formulário
      if (existing) api.update(existing.id, data);
      else api.add(data);
    },
  };
  /** Põe (ou tira) as seções de e-mail: os campos logo abaixo do nome, o resultado do teste logo acima dos botões. */
  const syncMail = () => {
    const on = isMail();
    if (on && !mail) mail = createMailForm(existing, mailHooks);
    if (mail && on && mail.fields.parentNode !== form) {
      nameRow.after(mail.fields);
      actions.before(mail.feedback);
    } else if (mail && !on && mail.fields.parentNode) {
      mail.fields.remove();
      mail.feedback.remove();
    }
    nameInput.placeholder = on ? 'Opcional — usa o endereço de e-mail' : 'Ex.: Suporte, Vendas, Pessoal';
  };
  const refresh = () => {
    hint.textContent = hintFor();
    folderChips.replaceChildren(
      ...[{ id: null, name: 'Nenhuma' }, ...(state.folders || [])].map((f) => el('button', { type: 'button', class: `chip${folder === f.id ? ' on' : ''}`, text: f.name, onclick: () => { folder = f.id; refresh(); } })),
    );
    services.replaceChildren(
      ...Object.entries(SERVICE_LABELS).map(([key, label]) =>
        el('button', {
          type: 'button',
          class: `chip${service === key ? ' on' : ''}`,
          'data-service': key,
          text: label,
          onclick: () => {
            if (mail && mail.busy()) return; // testando a conexão: o serviço fica
            service = key;
            refresh();
            if (key === 'mail') mail.focus();
          },
        }),
      ),
    );
    preview.style.setProperty('--c', color);
    paintAvatar(preview, current());
    swatches.replaceChildren(
      ...state.colors.map((c) => {
        const swatch = el('button', { type: 'button', class: `swatch${c === color ? ' selected' : ''}`, title: c, 'aria-label': `Cor ${c}`, onclick: () => { color = c; refresh(); } });
        swatch.style.setProperty('--c', c);
        return swatch;
      }),
    );
    kinds.replaceChildren(
      ...AVATAR_KINDS.filter(([kind]) => kind !== 'photo' || photo).map(([kind, label]) =>
        el('button', { type: 'button', class: `chip${avatar === kind ? ' on' : ''}`, text: label, onclick: () => { avatar = kind; if (kind === 'image' && !image) pickImage(); refresh(); } }),
      ),
    );
    detail.replaceChildren();
    if (avatar === 'icon') {
      detail.append(
        el('div', { class: 'icon-grid' }, Object.entries(ACCOUNT_ICONS).map(([key, [label, svg]]) => {
          const button = el('button', { type: 'button', class: `icon-btn${icon === key ? ' selected' : ''}`, title: label, 'aria-label': label, html: svg, onclick: () => { icon = key; refresh(); } });
          button.style.setProperty('--c', color);
          return button;
        })),
      );
    } else if (avatar === 'image') {
      detail.append(
        el('div', { class: 'actions start' }, [
          el('button', { type: 'button', class: 'btn ghost small', text: image ? 'Trocar imagem…' : 'Escolher imagem…', onclick: pickImage }),
          image ? el('button', { type: 'button', class: 'btn ghost small', text: 'Remover imagem', onclick: () => { image = null; avatar = 'initials'; refresh(); } }) : null,
        ]),
        el('p', { class: 'hint small', text: 'PNG ou JPG; o centro da imagem vira um círculo de 128 px.' }),
      );
    } else if (avatar === 'photo') {
      detail.append(el('p', { class: 'hint small', text: 'A foto do perfil é lida da própria conta e atualizada de tempos em tempos.' }));
    }
    syncMail();
  };
  const pickImage = async () => {
    const data = await api.pickImage();
    if (data) {
      image = data;
      avatar = 'image';
    } else if (!image) avatar = 'initials';
    refresh();
  };
  nameInput.addEventListener('input', () => paintAvatar(preview, current()));

  const form = el('form', {
    class: 'panel',
    novalidate: true, // o e-mail valida e explica os próprios campos (o balão nativo do Chromium não diria o que fazer)
    onsubmit: async (event) => {
      event.preventDefault();
      if (isMail()) return mail.submit(); // testa antes: o formulário só fecha quando a conexão dá certo
      const name = nameInput.value.trim();
      if (!name) return nameInput.focus();
      const data = existing ? { name, color, avatar, icon, image, folder } : { name, color, avatar, icon, image, service, folder, linkToken: service === 'telegram' ? linkToken : null };
      // Fecha antes de esperar a resposta: um seletor que chegue nesse intervalo (download terminando) não pode
      // ser cancelado nem devolver o formulário de uma conta já criada
      dismiss();
      if (existing) await api.update(existing.id, data);
      else await api.add(data);
    },
  }, [
    el('h2', { text: existing ? 'Editar conta' : 'Nova conta' }),
    hint,
    existing ? null : el('div', { class: 'field' }, [el('span', { text: 'Serviço' }), services]),
    nameRow,
    (state.folders || []).length ? el('div', { class: 'field' }, [el('span', { text: 'Pasta' }), folderChips]) : null,
    el('div', { class: 'field' }, [el('span', { text: 'Cor' }), swatches]),
    el('div', { class: 'field' }, [el('span', { text: 'Avatar' }), kinds, detail]),
    actions,
  ]);
  refresh();
  return form;
}

function toggle({ label, hint, checked, disabled, onchange }) {
  return el('label', { class: `toggle${disabled ? ' disabled' : ''}` }, [
    el('input', { type: 'checkbox', checked: !!checked, disabled: !!disabled, onchange: (event) => onchange(event.target.checked) }),
    el('span', { class: 'track' }),
    el('span', { class: 'toggle-text' }, [el('b', { text: label }), hint ? el('small', { text: hint }) : null]),
  ]);
}

function settingsPanel() {
  const settings = state.settings || {};
  const mac = state.platform === 'darwin';
  const devHint = state.isPackaged ? '' : ' (só no app instalado)';
  const items = [el('h2', { text: 'Configurações' })];

  if (state.accounts.length) {
    items.push(el('h3', { text: 'Contas' }));
    items.push(el('p', { class: 'hint small', text: 'Nome, cor e avatar (iniciais, ícone, imagem ou a foto do perfil) podem ser mudados a qualquer momento — também com duplo clique ou botão direito na barra lateral.' }));
    for (const account of state.accounts) {
      const avatar = el('span', { class: 'avatar mini' });
      avatar.style.setProperty('--c', account.color);
      paintAvatar(avatar, account);
      items.push(
        el('div', { class: 'account-row' }, [
          avatar,
          el('b', { text: account.name, title: `${account.name} · ${serviceLabel(account)}${account.mail && account.mail.email ? ` · ${account.mail.email}` : ''}` }),
          el('span', { class: 'hint small' }, [
            serviceLabel(account),
            (() => {
              const folder = (state.folders || []).find((f) => f.id === account.folder);
              return folder ? el('span', { class: 'folder-name', 'data-folder': folder.id, text: ` · ${folder.name}` }) : null;
            })(),
          ]),
          el('button', { type: 'button', class: 'btn ghost small', text: 'Editar', onclick: () => openModal({ type: 'account', id: account.id, back: 'settings' }) }),
          el('button', { type: 'button', class: 'btn ghost small danger', text: 'Remover', onclick: () => api.remove(account.id) }),
        ]),
      );
    }
  }

  // Pastas: separam as contas (trabalho, pessoal…) na barra; cada conta vai para uma pasta em Editar ou no botão direito
  items.push(el('h3', { text: 'Pastas' }));
  items.push(el('p', { class: 'hint small', text: 'No topo da barra, escolha uma pasta para ver só as contas dela. Para pôr uma conta numa pasta: Editar, ou botão direito no avatar › Pasta.' }));
  const folders = (state.folders || []).map((f) => ({ ...f }));
  const saveFolders = () => api.setFolders(folders);
  const FOLDER_ICONS = ['briefcase', 'home', 'users', 'heart', 'star', 'building', 'cart', 'headset', 'globe', 'bolt', 'phone', 'coffee'];
  folders.forEach((folder, i) => {
    const iconBtn = el('button', { type: 'button', class: 'icon-btn small', title: 'Trocar ícone', html: (ACCOUNT_ICONS[folder.icon] || ACCOUNT_ICONS.users)[1], onclick: () => { folder.icon = FOLDER_ICONS[(FOLDER_ICONS.indexOf(folder.icon) + 1) % FOLDER_ICONS.length]; saveFolders(); } });
    const nameInput = el('input', { class: 'input', type: 'text', maxlength: 24, value: folder.name, spellcheck: 'false' });
    nameInput.addEventListener('change', () => {
      folder.name = nameInput.value.trim() || folder.name;
      nameInput.value = folder.name;
      saveFolders();
      for (const span of document.querySelectorAll('.folder-name')) if (span.dataset.folder === folder.id) span.textContent = ` · ${folder.name}`;
    });
    const count = state.accounts.filter((a) => a.folder === folder.id).length;
    items.push(
      el('div', { class: 'account-row folder-row' }, [
        iconBtn,
        nameInput,
        el('span', { class: 'hint small', text: count === 1 ? '1 conta' : `${count} contas` }),
        el('button', { type: 'button', class: 'btn ghost small danger', text: 'Apagar', title: 'As contas da pasta continuam, só ficam sem pasta', onclick: (e) => {
          // Duplo clique apagava também a pasta seguinte (a lista só se reconstrói com a resposta do main)
          if (e.detail > 1) return;
          const idx = folders.indexOf(folder);
          if (idx < 0) return;
          folders.splice(idx, 1);
          saveFolders();
        } }),
      ]),
    );
  });
  if (folders.length < 12) {
    items.push(
      el('div', { class: 'actions start' }, [
        el('button', { type: 'button', class: 'btn ghost small', text: 'Nova pasta', onclick: () => { folders.push({ name: `Pasta ${folders.length + 1}`, icon: FOLDER_ICONS[folders.length % FOLDER_ICONS.length] }); saveFolders(); } }),
      ]),
    );
  }

  items.push(el('h3', { text: 'Geral' }));

  items.push(
    toggle({
      label: 'Abrir ao iniciar o sistema',
      hint: (state.platform === 'linux' ? 'Cria uma entrada em ~/.config/autostart.' : 'Abre escondido, direto no Dock ou na bandeja.') + devHint,
      checked: settings.startAtLogin,
      disabled: !state.isPackaged,
      onchange: (value) => api.setSetting('startAtLogin', value),
    }),
  );
  items.push(
    toggle({
      label: 'Perguntar onde salvar os arquivos',
      hint: 'Desligado: fotos e documentos vão direto para a pasta Downloads.',
      checked: settings.askWhereToSave !== false,
      onchange: (value) => api.setSetting('askWhereToSave', value),
    }),
  );
  items.push(
    toggle({
      label: 'Trocar para a conta que recebe a chamada',
      hint: 'Ao tocar, a conta vem para a frente; o avatar pisca com um telefone de qualquer jeito.',
      checked: settings.switchOnCall !== false,
      onchange: (value) => api.setSetting('switchOnCall', value),
    }),
  );
  items.push(
    toggle({
      label: 'Manter a janela sempre no topo',
      hint: 'Útil para acompanhar conversas enquanto usa outros programas (também no menu Visualizar).',
      checked: !!settings.alwaysOnTop,
      onchange: (value) => api.setSetting('alwaysOnTop', value),
    }),
  );
  items.push(
    toggle({
      label: `Atalho global ${mac ? '⌃⇧W' : 'Ctrl+Shift+W'} para mostrar ou esconder`,
      hint: 'Funciona de qualquer programa, mesmo com o Palette escondido.',
      checked: !!settings.globalShortcut,
      onchange: (value) => api.setSetting('globalShortcut', value),
    }),
  );
  if (!mac) {
    items.push(
      toggle({
        label: 'Fechar a janela mantém o Palette na bandeja',
        hint: 'Mensagens e chamadas continuam chegando com a janela fechada.',
        checked: settings.closeToTray !== false,
        onchange: (value) => api.setSetting('closeToTray', value),
      }),
    );
  }
  items.push(
    toggle({
      label: 'Abrir links whatsapp:// no Palette',
      hint: 'Links "clique para conversar" abrem na conta de WhatsApp ativa (ou na primeira conta de WhatsApp).' + devHint,
      checked: settings.protocolDefault,
      disabled: !state.isPackaged,
      onchange: (value) => api.setSetting('protocolDefault', value),
    }),
    toggle({
      label: 'Abrir links do Telegram (tg://) no Palette',
      hint:
        'Links de grupos, canais e contatos do Telegram (inclusive os t.me que o navegador repassa) abrem na conta de Telegram ativa.' +
        (settings.protocolDefaultTg ? '' : ' Se o Telegram Desktop estiver instalado, ele retoma esses links quando atualiza: ligue de novo aqui.') +
        (state.platform === 'linux' ? ' No Linux, desligar não devolve os links a outro app: escolha o app padrão nas configurações do sistema.' : '') +
        devHint,
      checked: settings.protocolDefaultTg,
      disabled: !state.isPackaged,
      onchange: (value) => api.setSetting('protocolDefaultTg', value),
    }),
  );

  items.push(el('h3', { text: 'Aparência' }));
  items.push(el('p', { class: 'hint small', text: 'O WhatsApp, o Telegram e o e-mail seguem este tema (no Telegram, enquanto o tema dele estiver em "Sistema"); "Sistema" acompanha o modo claro/escuro do computador.' }));
  items.push(
    el('div', { class: 'chips' }, [['dark', 'Escuro'], ['light', 'Claro'], ['system', 'Sistema']].map(([value, label]) =>
      el('button', { type: 'button', class: `chip${(settings.theme || 'dark') === value ? ' on' : ''}`, text: label, onclick: () => api.setSetting('theme', value) }),
    )),
  );

  if (state.platform === 'linux') {
    const mode = settings.fileDialog || 'palette';
    items.push(el('h3', { text: 'Seletor de arquivos (Linux)' }));
    items.push(el('p', { class: 'hint small', text: `"Seletor do Palette" é o diálogo do próprio app (abre em Imagens, Vídeos, Música ou Downloads conforme o pedido e aceita duplo clique) e não depende do sistema. Os outros usam o seletor nativo: GTK (nele, selecione e clique em Abrir — Enter e duplo clique ainda não funcionam no Chromium) ou o portal xdg-desktop-portal. A troca vale na próxima abertura do app.${state.linux ? ` Ambiente: ${state.linux.desktop || '?'} em ${state.linux.session || '?'}; em uso agora: ${{ palette: 'Seletor do Palette', gtk: 'GTK', portal: 'portal', auto: 'automático' }[state.linux.fileDialogActive] || state.linux.fileDialogActive}.` : ''}` }));
    items.push(
      el('div', { class: 'chips' }, [['palette', 'Seletor do Palette'], ['gtk', 'Nativo (GTK)'], ['portal', 'Portal do sistema'], ['auto', 'Automático']].map(([value, label]) =>
        el('button', { type: 'button', class: `chip${mode === value ? ' on' : ''}`, text: label, onclick: () => api.setSetting('fileDialog', value) }),
      )),
    );
    items.push(
      el('div', { class: 'actions start' }, [
        el('button', {
          type: 'button',
          class: 'btn ghost small',
          text: 'Testar seletor agora',
          disabled: !!(fileDialogTest && fileDialogTest.pending),
          onclick: async () => {
            fileDialogTest = { pending: true };
            render();
            fileDialogTest = await api.testFileDialog();
            render();
          },
        }),
      ]),
    );
    if (fileDialogTest) {
      const text = fileDialogTest.pending
        ? 'Abrindo o seletor…'
        : fileDialogTest.ok
          ? `O seletor abriu (${fileDialogTest.canceled ? 'fechado sem escolher' : 'arquivo escolhido'}, ${fileDialogTest.ms} ms, modo ${fileDialogTest.mode}).`
          : 'O seletor não apareceu em 15 segundos. Troque o modo acima e abra o Palette de novo.';
      items.push(el('p', { class: `hint small${fileDialogTest.ok === false ? ' bad' : ''}`, text }));
    }
  }

  if (!mac && state.spellOptions.length) {
    const selected = new Set(settings.spellLanguages || []);
    items.push(el('h3', { text: 'Corretor ortográfico' }));
    items.push(el('p', { class: 'hint small', text: 'Marque só os idiomas em que você escreve: com mais de um, as sugestões se misturam. Sem nenhum marcado, o corretor fica desligado.' }));
    items.push(
      el('div', { class: 'chips' }, state.spellOptions.map((lang) =>
        el('button', {
          type: 'button',
          class: `chip${selected.has(lang) ? ' on' : ''}`,
          text: SPELL_LANGUAGE_NAMES[lang] || lang,
          title: lang,
          'aria-pressed': selected.has(lang) ? 'true' : 'false',
          onclick: () => {
            if (selected.has(lang)) selected.delete(lang);
            else selected.add(lang);
            api.setSetting('spellLanguages', [...selected]);
          },
        }),
      )),
    );
  } else if (mac) {
    // No macOS o corretor é o do sistema (setSpellCheckerLanguages não faz nada lá): só dá para explicar onde muda
    items.push(el('h3', { text: 'Corretor ortográfico' }));
    items.push(el('p', { class: 'hint small', text: 'No Mac, o Palette usa o corretor do sistema: as sugestões saem no primeiro idioma da lista em Ajustes do Sistema › Geral › Idioma e Região. A ortografia fica em Ajustes do Sistema › Teclado › Fontes de Entrada (Editar…) › Ortografia.' }));
  }

  // Notificações: teste real + atalho para os ajustes do sistema (no macOS a permissão é pedida na 1ª notificação)
  items.push(el('h3', { text: 'Notificações' }));
  items.push(el('p', { class: 'hint small', text: state.platform === 'darwin'
    ? 'O macOS pergunta uma vez se o Palette pode notificar — escolha Permitir. Se nada aparece, confira em Ajustes do Sistema › Notificações › Palette (permitir, estilo Banners ou Alertas) e se não há um Foco ativo.'
    : state.platform === 'linux'
      ? 'Clicar na notificação traz a conta e abre a conversa. Se nada aparece, confira o serviço de notificações do seu ambiente gráfico.'
      : 'Se nada aparece, confira em Configurações › Sistema › Notificações do Windows se o Palette está permitido.' }));
  items.push(el('div', { class: 'actions start' }, [
    el('button', { type: 'button', class: 'btn ghost small', text: 'Enviar notificação de teste', onclick: async () => { notificationTest = (await api.testNotification()) ? 'sent' : 'unsupported'; render(); } }),
    state.platform !== 'linux' ? el('button', { type: 'button', class: 'btn ghost small', text: 'Abrir ajustes de notificações', onclick: () => api.openNotificationSettings() }) : null,
  ]));
  if (notificationTest) items.push(el('p', { class: `hint small${notificationTest === 'unsupported' ? ' bad' : ''}`, text: notificationTest === 'sent' ? 'Notificação enviada. Se ela não apareceu, o sistema está bloqueando: use "Abrir ajustes de notificações" e permita o Palette.' : 'Este sistema não oferece notificações para o Palette.' }));

  // E-mail (IMAP/SMTP): privacidade das notificações, onde ficam as senhas e a consulta à Mozilla na configuração
  items.push(el('h3', { text: 'E-mail' }));
  items.push(
    toggle({
      label: 'Mostrar o assunto nas notificações de e-mail',
      hint: 'Desligado: a notificação diz só quem mandou e a conta — útil ao compartilhar a tela.',
      checked: settings.mailShowSubject !== false,
      onchange: (value) => api.setSetting('mailShowSubject', value),
    }),
    toggle({
      label: 'Agrupar conversas na lista',
      hint: 'Respostas ficam juntas num bloco só.',
      checked: settings.mailConversations !== false,
      onchange: (value) => api.setSetting('mailConversations', value),
    }),
    toggle({
      label: 'Avisar ao sair com e-mails agendados',
      hint: 'Com o Palette fechado, os agendados não saem: eles saem quando você abrir de novo.',
      checked: settings.mailScheduleQuitWarn !== false,
      onchange: (value) => api.setSetting('mailScheduleQuitWarn', value),
    }),
  );
  const storage = state.mailStorage;
  // O chaveiro só é consultado quando existe conta de e-mail (antes disso o estado é 'unknown', não "sem cifra")
  const storageChecked = !!storage && (storage.secure || storage.memoryOnly || storage.backend !== 'unknown') && state.accounts.some((a) => a.service === 'mail');
  if (storage && storage.memoryOnly) {
    items.push(el('p', { class: 'notice caution', text: 'Sem chaveiro do sistema: as senhas de e-mail ficam só nesta sessão (o Palette pede de novo ao abrir).' }));
  } else if (storageChecked) {
    const LINUX_KEYRINGS = { gnome_libsecret: 'chaveiro do GNOME', kwallet: 'KWallet', kwallet5: 'KWallet', kwallet6: 'KWallet' };
    const keyring = mac ? 'Keychain do macOS' : state.platform === 'win32' ? 'Windows (DPAPI)' : LINUX_KEYRINGS[storage.backend] || 'chaveiro do sistema';
    items.push(el('div', { class: `status ${storage.secure ? 'ok' : 'bad'}` }, [el('b', { text: 'Senhas de e-mail' }), el('span', { text: storage.secure ? `Cifradas pelo ${keyring}` : 'Sem cifra do sistema' })]));
  }
  items.push(el('p', { class: 'hint small', text: 'Para configurar a conta, o Palette pode consultar o banco de provedores da Mozilla (só o domínio do e-mail). Depois, a conexão é direta com o servidor de e-mail.' }));

  items.push(el('h3', { text: 'Chamadas de voz e vídeo' }));
  if (state.media) {
    for (const [kind, label] of [['microphone', 'Microfone'], ['camera', 'Câmera']]) {
      const [text, cls] = MEDIA_LABELS[state.media[kind]] || MEDIA_LABELS.unknown;
      items.push(el('div', { class: `status ${cls}` }, [el('b', { text: label }), el('span', { text })]));
    }
    items.push(el('div', { class: 'actions' }, [el('button', { type: 'button', class: 'btn ghost small', text: 'Abrir ajustes de privacidade', onclick: () => api.openPrivacy() })]));
  } else {
    items.push(el('p', { class: 'hint', text: 'O microfone e a câmera são pedidos pelo WhatsApp ou pelo Telegram na primeira chamada; o sistema controla o acesso.' }));
  }

  const update = state.update || { status: 'unsupported' };
  const checked = update.checkedAt ? ` (verificado às ${new Date(update.checkedAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })})` : '';
  const UPDATE_LABELS = {
    unsupported: state.isPackaged ? 'Este build não verifica atualizações; instale pelo .dmg, .exe, .AppImage ou .deb do Release.' : 'Só no app instalado.',
    idle: 'Verificação automática ligada: ao abrir, a cada hora e ao voltar à janela.',
    checking: 'Verificando…',
    'up-to-date': `Você está na versão mais recente${checked}.`,
    available: `Versão ${update.version} disponível${checked}.`,
    downloading: `Baixando a versão ${update.version}… ${update.percent || 0}%`,
    downloaded: `Versão ${update.version} baixada e pronta para instalar.`,
    error: `Falha na atualização: ${update.message}${checked}`,
  };
  const updateActions = [];
  if (update.status === 'downloaded') updateActions.push(el('button', { type: 'button', class: 'btn primary small', text: 'Reiniciar e atualizar', onclick: () => api.installUpdate() }));
  else if (update.status === 'available') updateActions.push(el('button', { type: 'button', class: 'btn primary small', text: `Baixar ${update.version}`, onclick: () => api.openExternal(state.releasesUrl) }));
  if (update.status === 'error') updateActions.push(el('button', { type: 'button', class: 'btn primary small', text: 'Baixar manualmente', onclick: () => api.openExternal(state.releasesUrl) }));
  if (['idle', 'up-to-date', 'available', 'error', 'checking', 'downloading'].includes(update.status)) updateActions.push(el('button', { type: 'button', class: 'btn ghost small', text: 'Verificar agora', onclick: () => api.checkUpdate() }));

  items.push(
    el('h3', { text: 'Sobre' }),
    el('p', { class: 'hint small', text: `Palette ${state.version} · Vincii · Electron ${state.versions.electron || ''} · Chrome ${state.versions.chrome || ''}` }),
    el('div', { class: `status ${update.status === 'error' ? 'bad' : update.status === 'downloaded' || update.status === 'available' ? 'ok' : ''}` }, [el('b', { text: 'Atualizações' }), el('span', { class: 'update-label', text: UPDATE_LABELS[update.status] || '' })]),
    updateActions.length ? el('div', { class: 'actions' }, updateActions) : null,
    el('p', { class: 'hint small', text: 'Cada conta usa o WhatsApp Web, o Telegram Web ou o Outlook oficial numa sessão isolada; o Palette só organiza as janelas, notificações e permissões. As contas de e-mail conectam direto ao servidor (IMAP e SMTP), sem passar pela Vincii.' }),
    el('div', { class: 'actions' }, [el('button', { type: 'button', class: 'btn primary', text: 'Fechar', onclick: closeModal })]),
  );
  return el('div', { class: 'panel' }, items);
}

/** Windows: contador de não lidas sobre o ícone da barra de tarefas (desenhado aqui, enviado ao main). */
function renderOverlay() {
  if (state.platform !== 'win32') return;
  const total = unreadTotal();
  if (total === lastOverlay) return;
  lastOverlay = total;
  if (!total) return api.setOverlay(null, 0);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 32;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#FF3B30';
  ctx.beginPath();
  ctx.arc(16, 16, 16, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#fff';
  ctx.font = `700 ${total > 99 ? 13 : 18}px Inter, "Segoe UI", sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(total > 99 ? '99+' : String(total), 16, 17);
  api.setOverlay(canvas.toDataURL('image/png'), total);
}

// ---------- eventos ----------

$('#add').addEventListener('click', () => openModal({ type: 'account' }));
$('#settings').addEventListener('click', () => (modal && modal.type === 'settings' ? closeModal() : openModal({ type: 'settings' })));
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && modal) dismiss();
});
// Clique fora do painel (no fundo escuro) fecha o diálogo — só se começou e terminou no fundo: arrastar uma seleção de
// texto de dentro do painel para fora (ou de fora para dentro) não pode fechar o formulário
const isBackdrop = (event) => event.target === event.currentTarget || event.target.classList.contains('drag-strip');
let downOnBackdrop = false;
let upOnBackdrop = true;
$('#content').addEventListener('mousedown', (event) => {
  downOnBackdrop = isBackdrop(event);
  upOnBackdrop = true;
});
$('#content').addEventListener('mouseup', (event) => {
  upOnBackdrop = isBackdrop(event);
});
$('#content').addEventListener('click', (event) => {
  if (modal && downOnBackdrop && upOnBackdrop && isBackdrop(event)) dismiss();
  downOnBackdrop = false;
});
// Links dentro da área de conteúdo abrem no navegador
document.addEventListener('click', (event) => {
  const link = event.target.closest('a[href]');
  if (!link) return;
  event.preventDefault();
  api.openExternal(link.href);
});

function onCommand(command, arg) {
  // Seletor de arquivos aberto (anexo, ou "Salvar" com o download esperando): o formulário pedido por um link de fora espera
  // ele terminar — abrir outro diálogo agora cancelaria o seletor (e o download seria apagado)
  if (picker && modal && modal.type === 'picker' && command === 'new-account' && arg && (arg.external || arg.linkToken)) {
    deferredCommands.push([command, arg]);
    return;
  }
  if (command === 'new-account') {
    // link tg:// sem conta: já em Telegram, com o token que liga o link guardado no main à conta criada
    if (modal && modal.type === 'account' && !modal.id) {
      // formulário de nova conta já aberto: só um link tg:// novo o refaz (em Telegram, com o token dele); ⌘⇧N ou um
      // whatsapp:// deixam o que foi digitado e o token como estão
      if (!(arg && arg.linkToken) || arg.linkToken === modal.linkToken) return;
      contentKey = '';
    }
    openModal({ type: 'account', service: arg && arg.service, linkToken: arg && arg.linkToken });
  } else if (command === 'show-account') {
    // link ou notificação de fora: a conversa aparece. O seletor fica (fechar cancelaria um anexo); quando ele terminar, a
    // conta aparece no lugar do diálogo de onde ele foi aberto
    if (modal && modal.type === 'picker' && picker) picker.showAccount = true;
    else if (modal) closeModal();
  } else if (command === 'edit-account') openModal({ type: 'account', id: arg });
  else if (command === 'settings') (modal && modal.type === 'settings' ? closeModal() : openModal({ type: 'settings' }));
  else if (command === 'picker' && arg) openPicker(arg);
}
api.onCommand(onCommand);
api.onState((next) => {
  state = next;
  render();
});
api.ready().then((next) => {
  state = next;
  render();
});
