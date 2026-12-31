'use strict';
// Processo principal do Palette — várias contas do WhatsApp, do Telegram, do Outlook e de e-mail num só app (macOS,
// Windows e Linux). Uma janela: barra lateral de contas (renderer local em src/renderer) + um WebContentsView por
// conta (src/main/accounts.js) carregando o WhatsApp Web, o Telegram Web ou o Outlook numa partition isolada, ou a
// tela de e-mail do Palette (cliente IMAP/SMTP próprio: src/main/mail/service.js + motor em src/mail/worker.js).
//   Dev:    npm start        (electron .)
//   Smoke:  npm run smoke    (PALETTE_SMOKE=<pasta> PALETTE_USER_DATA=<perfil> electron . — cria uma
//           conta de teste, tira screenshots, grava smoke.json e sai)
const { app, BrowserWindow, ClipboardItem, Menu, Notification, clipboard, dialog, globalShortcut, ipcMain, nativeImage, nativeTheme, net, powerMonitor, screen, session, shell, systemPreferences, webContents: allWebContents } = require('electron');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { Store } = require('./store');
const { AccountManager, sanitizeAccount } = require('./accounts');
const { buildAppMenu } = require('./menu');
const { createTray } = require('./tray');
const { createPicker } = require('./picker');
const { createCallPopup } = require('./callpopup');
const { createMailService, sanitizeMailConfig, connectionChanged, hasSeparateSmtp } = require('./mail/service');
const { quitWarnCount } = require('./mail/scheduler');
const { cleanPaneWidths } = require('./mail/panes');
const { formatMemoryLine, checkMemoryLines, MEMORY_LINE_RE } = require('./memory');
const { privateMemory } = require('./procmem');
const { migrateSpellSettings } = require('./spell');
const { APP_NAME, APP_ID, BG, ACCOUNT_COLORS, ACCOUNT_ICON_KEYS, DEFAULT_SPELL_LANGUAGES, SPELL_LANGUAGE_OPTIONS, SERVICES, MAX_NAME_LENGTH } = require('./constants');

const isMac = process.platform === 'darwin';
const isWin = process.platform === 'win32';
const isLinux = process.platform === 'linux';
const isDev = !app.isPackaged;
const ROOT = path.join(__dirname, '..', '..');
// Empacotado (electron-builder extraResources / package-mac.sh): ícone e bandeja ficam em Resources, fora
// do asar — no Linux o ícone da janela precisa ser um arquivo real para aparecer na barra de tarefas.
const RESOURCES = app.isPackaged ? process.resourcesPath : ROOT;
const ICON_PNG = path.join(RESOURCES, 'build', 'icon.png');
const TRAY_PNG = path.join(RESOURCES, 'assets', 'tray', 'tray.png');
const TRAY_UNREAD_PNG = path.join(RESOURCES, 'assets', 'tray', 'tray-unread.png');
const TOGGLE_SHORTCUT = 'CommandOrControl+Shift+W';
const SHELL_PRELOAD = path.join(__dirname, '..', 'preload', 'shell.js');
const RENDERER_HTML = path.join(__dirname, '..', 'renderer', 'index.html');
const SMOKE_DIR = process.env.PALETTE_SMOKE ? path.resolve(process.env.PALETTE_SMOKE) : null;
const PROTOCOL = 'whatsapp';
const TG_PROTOCOL = 'tg'; // links do Telegram (tg://resolve?domain=…, tg://join?invite=…); desde a 1.4.0
const RELEASES_URL = 'https://github.com/Vincii-Solucoes/vincii-palette/releases/latest';

const DEFAULTS = {
  accounts: [],
  activeId: null,
  bounds: null,
  settings: { startAtLogin: false, closeToTray: true, spellLanguages: DEFAULT_SPELL_LANGUAGES, theme: 'dark', switchOnCall: true, askWhereToSave: true, alwaysOnTop: false, globalShortcut: false, fileDialog: 'palette', mailShowSubject: true, mailConversations: true, mailScheduleQuitWarn: true, mailFoldersCollapsed: false, mailPaneWidths: { folders: null, list: null }, hiddenThrottle: true },
  // Pastas para separar as contas (trabalho, pessoal…): { id, name, icon }; activeFolder null = todas
  folders: [],
  activeFolder: null,
  // Última conta aberta de cada pasta (1.10): { <id da pasta>: <id da conta> }
  folderAccounts: {},
};

if (process.env.PALETTE_USER_DATA) app.setPath('userData', path.resolve(process.env.PALETTE_USER_DATA));
if (isWin) app.setAppUserModelId(APP_ID); // notificações do Windows exigem o mesmo id do atalho (electron-builder usa o appId)
if (isLinux) app.commandLine.appendSwitch('enable-features', 'WebRTCPipeWireCapturer'); // compartilhar tela no Wayland
// Conta escondida de verdade (1.7, settings.hiddenThrottle; src/main/hiding.js): a conta web fora da tela há 60 s fica
// escondida para o Chromium (para de desenhar, prioridade de aba em segundo plano, memória liberada). Sem esta chave a
// página escondida teria os timers alinhados a 1 s e, depois de 5 min, os encadeados 1 vez por minuto — o poll de 1 s
// da ligação, o login e o vigia de carga parariam. Com ela os timers seguem no ritmo normal (como até a 1.6.0).
app.commandLine.appendSwitch('disable-background-timer-throttling');

// A loja é aberta antes do "ready" porque o seletor de arquivos do Linux é escolhido por linha de comando.
// writtenBy (1.6.0): o agendador sabe se outra versão (a 1.5.x) usou o perfil depois — os agendados atrasados esperam a pessoa.
// Ela nem sempre grava o palette.json (encerrada à força, Windows desligando): a linha que ela deixa no calls.log ao abrir
// também conta (lida antes do 1º logCall desta sessão)
const store = new Store(path.join(app.getPath('userData'), 'palette.json'), DEFAULTS, {
  stamp: { version: app.getVersion() },
  otherLogs: ['calls.log', 'calls.log.1'].map((name) => path.join(app.getPath('userData'), name)),
});

// Seletor de arquivos no Linux (anexar/salvar): o Chromium usa o portal XDG quando a versão instalada é
// >= --xdg-portal-required-version (padrão 3); quando o serviço do portal não responde, o diálogo nunca
// aparece. "gtk" (padrão) exige uma versão impossível e força o diálogo nativo GTK/KDE; "portal" aceita
// qualquer versão; "auto" deixa o padrão do Electron. Vale a partir da próxima abertura do app.
const FILE_DIALOG_MODES = ['palette', 'gtk', 'portal', 'auto'];
// 1.2.0 trouxe o seletor do Palette: no Linux, quem vinha das 1.1.x (GTK/portal gravados nas configurações) passa
// para ele uma vez; a escolha feita depois disso em Configurações continua valendo.
// 1.4.0: pastas Trabalho e Pessoal criadas uma vez (o usuário renomeia, apaga ou cria outras em Configurações)
if (!store.get('foldersIntroduced')) {
  if (!(store.get('folders') || []).length) store.set('folders', [{ id: 'trabalho', name: 'Trabalho', icon: 'briefcase' }, { id: 'pessoal', name: 'Pessoal', icon: 'home' }]);
  store.set('foldersIntroduced', true);
}
if (isLinux && !(store.get('settings') || {}).pickerIntroduced) store.set('settings', { ...store.get('settings'), fileDialog: 'palette', pickerIntroduced: true });
// 1.7.0: o corretor vinha com português e inglês juntos (Windows/Linux) e as sugestões saíam misturadas, a primeira
// muitas vezes em inglês. Quem ainda tem exatamente esse padrão antigo passa a só português, uma vez; a escolha feita
// depois em Configurações continua valendo (regra em src/main/spell.js, testada por scripts/spell-test.js).
{
  const migrated = migrateSpellSettings(store.get('settings') || {});
  if (migrated) store.set('settings', migrated);
}
const fileDialogMode = FILE_DIALOG_MODES.includes((store.get('settings') || {}).fileDialog) ? store.get('settings').fileDialog : 'palette';
// "palette" (padrão no Linux): o Palette desenha o próprio seletor e entrega o arquivo ao WhatsApp pelo protocolo do
// Chromium (src/main/picker.js), sem depender de GTK/portal; no macOS/Windows o seletor nativo é sempre usado.
const useOwnPicker = isLinux && fileDialogMode === 'palette';
if (isLinux && fileDialogMode === 'gtk') app.commandLine.appendSwitch('xdg-portal-required-version', '99');
if (isLinux && fileDialogMode === 'portal') app.commandLine.appendSwitch('xdg-portal-required-version', '1');

// Avisos e erros do Chromium (GPU, rede, páginas) em userData/chromium.log, para diagnosticar tela cinza/preta depois do
// sono. Nível 1 = avisos e erros (o nível 0 poria o console do WhatsApp, com URLs). O arquivo só cresce: gira em 5 MB.
if (!process.env.PALETTE_NO_CHROMIUM_LOG) {
  try {
    const chromiumLog = path.join(app.getPath('userData'), 'chromium.log');
    if (fs.existsSync(chromiumLog) && fs.statSync(chromiumLog).size > 5 * 1024 * 1024) fs.renameSync(chromiumLog, `${chromiumLog}.1`);
    app.commandLine.appendSwitch('enable-logging', 'file');
    app.commandLine.appendSwitch('log-file', chromiumLog);
    app.commandLine.appendSwitch('log-level', '1');
  } catch {}
}

let win = null;
let manager = null;
let tray = null;
let picker = null;
let callPopup = null; // janelinha de chamada no canto da tela
let mail = null; // cliente de e-mail (src/main/mail/service.js): motor, senhas, notificações e canais mail:*
let quitting = false;
let systemShutdown = false; // o sistema está desligando/reiniciando/saindo da sessão: a saída do app não adia nada
let mailQuitChained = false; // o app.quit() depois da saída do e-mail já está encadeado (um só, por mais will-quit que venham)
// Aviso ao sair com e-mails agendados (1.6.0): nunca no smoke, na instalação de atualização nem com o sistema desligando
let installingUpdate = false;
let sessionEndingAt = 0; // Windows: a sessão vai terminar (query-session-end)
let sigterm = false; // SIGTERM (Linux: sair da sessão, kill): sai sem o aviso dos agendados, mas com o LOGOUT do e-mail
let quitWarnOpen = false;
let quitWarnPassed = false;
let pendingProtocolUrl = null;
let lastUnreadTotal = 0;
let menuKey = '';

// ---------- janela ----------

function showWindow() {
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show();
  if (isLinux) {
    // GNOME/KDE ignoram focus() de quem não tem a ativação do usuário (ex.: clique numa notificação):
    // passar um instante como "sempre no topo" traz a janela à frente de qualquer jeito.
    win.setAlwaysOnTop(true);
    win.focus();
    win.setAlwaysOnTop(!!(store && store.get('settings').alwaysOnTop));
  }
  win.focus();
  app.focus({ steal: true });
}

/** Atalho global para mostrar/esconder (opcional): Ctrl+Shift+W (⌃⇧W no macOS). */
function applyGlobalShortcut(enabled) {
  try {
    globalShortcut.unregister(TOGGLE_SHORTCUT);
    if (enabled && !globalShortcut.register(TOGGLE_SHORTCUT, toggleWindow)) console.warn('[atalho] não foi possível registrar', TOGGLE_SHORTCUT);
  } catch (e) {
    console.warn('[atalho]', e.message);
  }
}

function toggleWindow() {
  if (!win || win.isDestroyed()) return;
  if (win.isVisible() && win.isFocused()) win.hide();
  else showWindow();
}

/** Usa os limites salvos só se ainda caem num monitor ligado. */
function validBounds(saved) {
  const fallback = { width: 1200, height: 800 };
  if (!saved || !saved.width || !saved.height) return fallback;
  const rect = { x: saved.x, y: saved.y, width: saved.width, height: saved.height };
  if (!Number.isFinite(rect.x) || !Number.isFinite(rect.y)) return { width: rect.width, height: rect.height };
  const visible = screen.getAllDisplays().some(({ workArea: a }) => {
    const w = Math.min(rect.x + rect.width, a.x + a.width) - Math.max(rect.x, a.x);
    const h = Math.min(rect.y + rect.height, a.y + a.height) - Math.max(rect.y, a.y);
    return w >= 120 && h >= 80;
  });
  return visible ? rect : { width: rect.width, height: rect.height };
}

let boundsTimer = null;
function saveBounds() {
  if (!win || win.isDestroyed() || SMOKE_DIR) return;
  clearTimeout(boundsTimer);
  boundsTimer = setTimeout(() => {
    if (!win || win.isDestroyed()) return;
    store.set('bounds', { ...win.getNormalBounds(), maximized: win.isMaximized() });
  }, 400);
}

function createWindow() {
  const saved = store.get('bounds');
  win = new BrowserWindow({
    ...validBounds(saved),
    minWidth: 760,
    minHeight: 520,
    show: false,
    title: APP_NAME,
    backgroundColor: BG,
    autoHideMenuBar: !isMac, // Alt mostra o menu; os atalhos funcionam sempre
    titleBarStyle: isMac ? 'hiddenInset' : 'default',
    trafficLightPosition: { x: 14, y: 14 },
    icon: isMac ? undefined : nativeImage.createFromPath(ICON_PNG),
    webPreferences: {
      preload: SHELL_PRELOAD,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
      spellcheck: false,
    },
  });
  win.loadFile(RENDERER_HTML);
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  manager = new AccountManager({
    win,
    store,
    isDev,
    pickFiles: (spec) => picker.open(spec),
    pickSave: useOwnPicker || SMOKE_DIR ? (spec) => picker.save(spec) : null,
    interceptChooser: useOwnPicker || !!SMOKE_DIR, // no smoke, testa a entrega do arquivo mesmo no macOS
    // Testes: PALETTE_HIDE_AFTER_MS encurta o "60 s fora da tela" e a 1ª liberação de memória (só no smoke e no
    // diagnóstico do clique na notificação)
    hideAfterMs: SMOKE_DIR || process.env.PALETTE_TEST_NOTIFY_CLICK ? Number(process.env.PALETTE_HIDE_AFTER_MS) || 0 : 0,
  });
  // E-mail: o motor sobe com a primeira conta de e-mail; anexar e salvar usam o seletor do Palette onde ele vale
  mail = createMailService({
    app,
    store,
    manager,
    notify,
    showAccount,
    logCall,
    pickFiles: useOwnPicker || SMOKE_DIR ? (spec) => picker.open(spec) : null,
    pickSave: useOwnPicker || SMOKE_DIR ? (spec) => picker.save(spec) : null,
    getWin: () => win,
    raiseWindow: showWindow, // arquivo arrastado que abriu o editor (1.9)
    isSmoke: !!SMOKE_DIR,
    setSetting: (key, value) => applySetting(key, value), // "Agrupar conversas" na própria tela de e-mail
    isSuspended: () => systemSuspended, // dormindo (DarkWake): agendados não saem
  });
  mail.registerIpc(shellHandle);
  mail.start();
  // Janela ganha/perde foco: a conta na tela passa a se ver focada/desfocada (o foco real pode estar na barra)
  win.on('focus', () => manager.pushAllBackground());
  win.on('blur', () => manager.pushAllBackground());
  manager.on('call-title', (id, text) => {
    if (manager.callActedRecently(id)) return; // o título ainda alterna depois de Atender/Recusar: não é outra chamada
    const entry = manager.entries.get(id);
    if (entry && entry.ringing) manager.touchRinging(id);
    else onIncomingCall(id, text, null);
  });
  manager.on('popup', (id, url) => logCall(`pop-out aberto conta=${id} url=${url || '?'}`));
  manager.on('diag', (text) => logCall(text));
  // Outlook: e-mail novo só chega ao navegador por Web Push, que o Electron não tem; o setAppBadge() de cada e-mail novo
  // vira a notificação do Palette (uma por conta a cada 5 s, respeitando o silenciar e sem avisar o que está na tela)
  const mailNotifiedAt = new Map();
  manager.on('badge-dot', (id) => {
    const account = manager.find(id);
    if (!account || account.muted || manager.serviceOf(id) !== 'outlook') return;
    const viewing = manager.activeId === id && !manager.modalOpen && !!win && !win.isDestroyed() && win.isVisible() && win.isFocused();
    if (viewing || Date.now() - (mailNotifiedAt.get(id) || 0) < 5000) return;
    mailNotifiedAt.set(id, Date.now());
    logCall(`e-mail novo conta="${account.name}"`);
    notify(`Novo e-mail · ${account.name}`, 'Chegou e-mail novo no Outlook. Clique para abrir.', () => {
      manager.select(id);
      showAccount();
    });
  });
  manager.on('stuck', (account) => {
    if (!account) return;
    notify(`${account.name} não carregou`, 'O Palette recarregou a conta duas vezes e ela continua presa carregando. Confira a internet ou use Conta › Recarregar.', () => {
      manager.select(account.id);
      showAccount();
    });
  });
  // Vigia de carga presa: só conta tempo com o sistema acordado, a tela desbloqueada e alguém usando o computador — com a
  // tela apagada ou bloqueada nenhuma página recebe quadro e o Telegram nem termina de montar —, e com a rede de pé. Os
  // DarkWakes não geram evento, mas o relógio salta: o tique depois de um salto não vale. Nos testes, PALETTE_STUCK_MS
  // encurta os limites e ignora a ociosidade (no contêiner ninguém mexe no mouse).
  const stuckMs = Number(process.env.PALETTE_STUCK_MS) || 0;
  const pagesCanProgress = () => {
    if (systemSuspended) return false;
    if (stuckMs) return true;
    const idle = powerMonitor.getSystemIdleState(180);
    return idle === 'active' || idle === 'unknown'; // 'unknown': sem como saber (ex.: Wayland), não trava o vigia
  };
  let lastStuckTick = Date.now();
  let wasOnline = net.isOnline();
  setInterval(() => {
    const now = Date.now();
    const jumped = now - lastStuckTick > 60000; // o processo ficou parado (sono): este tique não vale
    lastStuckTick = now;
    const online = net.isOnline();
    // A rede voltou: o e-mail reconecta já (a conexão velha só morreria no socketTimeout, minutos depois)
    if (online && !wasOnline && mail) mail.reconnectAll('rede voltou');
    wasOnline = online;
    manager.checkStuck({ awake: !jumped && pagesCanProgress(), online, ...(stuckMs ? { quickMs: stuckMs, slowMs: stuckMs } : {}) });
  }, stuckMs ? 3000 : 15000);
  // Vigia de quadros: com a janela em foco, a conta na tela precisa estar desenhando (o envio de um print colado
  // depende disso). O preload só responde se a página parou de entregar quadros.
  // Tela bloqueada ou apagada não entrega quadro a nenhuma janela: só vale com o usuário em atividade.
  setInterval(() => {
    if (!win || win.isDestroyed() || !win.isFocused() || win.isMinimized() || manager.modalOpen || !userActive()) return;
    const wc = manager.activeWebContents();
    if (wc && !wc.isLoading()) wc.send('wa:frame-probe', 'vigia');
  }, 20000);
  manager.on('call-cleared', (id) => callPopup.hide(id)); // vigia/título/remoção: a janelinha some junto com o toque
  const restored = manager.find(manager.activeId);
  lastActiveKey = restored ? `${restored.id}|${restored.folder || ''}` : '';
  rememberInFolder(restored); // perfil de antes da 1.10: a conta da tela já conta como a última da pasta dela
  manager.on('change', onAccountsChanged);
  // Conta vinculada caiu para a página de QR code: avisa para o usuário vincular de novo
  manager.on('logged-out', (account) => {
    if (!account) return;
    const how = {
      telegram: 'O Telegram pediu para entrar de novo. Abra a conta e entre pelo QR code ou pelo telefone.',
      outlook: 'O Outlook pediu para entrar de novo. Abra a conta e entre com sua conta Microsoft.',
      mail: 'O servidor recusou a senha. Abra a conta e digite a senha de novo.',
    }[manager.serviceOf(account.id)] || 'O WhatsApp pediu para vincular o aparelho de novo. Abra a conta e escaneie o QR code.';
    notify(`${account.name} foi desconectada`, how, () => {
      manager.select(account.id);
      showAccount();
    });
  });

  for (const event of ['resize', 'maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen']) win.on(event, () => manager.layout());
  win.on('resize', saveBounds);
  win.on('move', saveBounds);
  win.on('hide', () => {
    hiddenAt = Date.now();
  });
  win.on('show', () => {
    // Janela escondida por muito tempo (a noite toda): empurrão na conta da tela e exame de saúde
    if (hiddenAt && Date.now() - hiddenAt > 10 * 60 * 1000) setTimeout(() => manager && manager.nudgeView(), 500);
    hiddenAt = 0;
    scheduleHealthReport('janela mostrada');
  });
  win.on('restore', () => scheduleHealthReport('janela restaurada'));
  win.on('focus', () => {
    win.flashFrame(false);
    manager.focusActive();
    maybeCheckForUpdates();
  });
  // Fechar não encerra: no macOS a janela só some (Cmd+Q sai); no Windows/Linux fica na bandeja,
  // se a opção estiver ligada. Mensagens e chamadas continuam chegando.
  win.on('close', (event) => {
    if (quitting || SMOKE_DIR) return;
    const stayAlive = isMac || (tray && store.get('settings').closeToTray !== false);
    if (!stayAlive) {
      // Fechar a janela encerra o app (sem bandeja): o mesmo aviso dos agendados de Sair
      const n = quitWarnPassed || quitWarnOpen ? 0 : scheduledQuitCount();
      if (n) {
        event.preventDefault();
        askQuitScheduled(n);
      }
      return;
    }
    event.preventDefault();
    win.hide();
  });
  // Windows: a sessão vai terminar (desligar, sair): nada de perguntar nem segurar
  win.on('query-session-end', () => {
    sessionEndingAt = Date.now();
  });
  win.on('session-end', () => {
    sessionEndingAt = Date.now();
    systemShutdown = true;
    // O Windows pode encerrar o processo sem will-quit: grava já o que está esperando (palette.json, sugestões, modelos)
    flushPending();
  });
  win.on('closed', () => {
    win = null;
    // Windows/Linux sem bandeja: fechar encerra (a janelinha de chamada e pop-outs não podem segurar o processo vivo)
    if (!isMac && !SMOKE_DIR) app.quit();
  });
  // maximize() também mostra a janela: só quando ela aparecer (no início escondido com o sistema, fica escondida)
  if (saved && saved.maximized) win.once('show', () => !win.isDestroyed() && !win.isMaximized() && win.maximize());
  rebuildMenu(true);
  updateBadges(manager.state());
}

// ---------- estado compartilhado com a barra lateral ----------

function mediaStatus() {
  if (!isMac && !isWin) return null;
  try {
    return { microphone: systemPreferences.getMediaAccessStatus('microphone'), camera: systemPreferences.getMediaAccessStatus('camera') };
  } catch {
    return null;
  }
}

// isDefaultProtocolClient consulta o sistema (no Linux roda xdg-settings): cache de 5 min, renovado ao mexer na opção
const protocolDefaultCache = {};
function isProtocolDefault(force = false, scheme = PROTOCOL) {
  if (!app.isPackaged) return false;
  const cached = protocolDefaultCache[scheme];
  if (!force && cached && Date.now() - cached.at < 5 * 60 * 1000) return cached.value;
  let value = false;
  try {
    value = app.isDefaultProtocolClient(scheme);
  } catch {}
  protocolDefaultCache[scheme] = { value, at: Date.now() };
  return value;
}

function spellOptions() {
  if (isMac) return [];
  const available = new Set(session.defaultSession.availableSpellCheckerLanguages);
  return SPELL_LANGUAGE_OPTIONS.filter((l) => available.has(l));
}

// ---------- pastas ----------

const MAX_FOLDERS = 12;
const folderList = () => (Array.isArray(store.get('folders')) ? store.get('folders') : []);
const isFolder = (id) => typeof id === 'string' && folderList().some((f) => f.id === id);

/** Lista vinda da barra: nome curto, ícone do conjunto, ids únicos (novos ganham id aleatório). */
function sanitizeFolders(list) {
  const seen = new Set();
  const out = [];
  for (const item of Array.isArray(list) ? list.slice(0, MAX_FOLDERS) : []) {
    const name = String((item && item.name) || '').trim().slice(0, 24);
    if (!name) continue;
    let id = typeof (item && item.id) === 'string' && /^[\w-]{1,40}$/.test(item.id) ? item.id : crypto.randomUUID();
    if (seen.has(id)) id = crypto.randomUUID();
    seen.add(id);
    out.push({ id, name, icon: ACCOUNT_ICON_KEYS.includes(item.icon) ? item.icon : 'users' });
  }
  return out;
}

function setFolders(list) {
  const folders = sanitizeFolders(list);
  store.set('folders', folders);
  const ids = new Set(folders.map((f) => f.id));
  manager.dropFolders(ids);
  if (store.get('activeFolder') && !ids.has(store.get('activeFolder'))) store.set('activeFolder', null);
  sendState();
  return folders;
}

/** A última conta aberta da pasta (null se ela foi removida ou mudou de pasta). */
function lastInFolder(folder) {
  const id = (store.get('folderAccounts') || {})[folder];
  return manager.accounts.find((a) => a.id === id && a.folder === folder) || null;
}

/** A conta da tela passa a ser a última da pasta dela; o que não vale mais (pasta apagada, conta removida) sai junto. */
function rememberInFolder(account) {
  if (!account || !isFolder(account.folder)) return;
  const last = folderList().map(({ id }) => [id, id === account.folder ? account : lastInFolder(id)]);
  store.set('folderAccounts', Object.fromEntries(last.filter(([, a]) => a).map(([id, a]) => [id, a.id])));
}

/** Mostra só as contas da pasta; se a conta na tela não é dela, abre a última que estava aberta (senão, a primeira). */
function setActiveFolder(id) {
  const folder = isFolder(id) ? id : null;
  store.set('activeFolder', folder);
  if (folder) {
    const active = manager.find(manager.activeId);
    if (!active || active.folder !== folder) {
      const account = lastInFolder(folder) || manager.accounts.find((a) => a.folder === folder);
      if (account) manager.select(account.id);
    }
  }
  // A pasta foi escolhida pelo usuário: a conta da tela de agora não a troca (uma pasta vazia continua aberta)
  const active = manager.find(manager.activeId);
  lastActiveKey = active ? `${active.id}|${active.folder || ''}` : '';
  store.set('activeFolder', folder);
  sendState();
  manager.focusActive(); // o clique na pasta deixou o teclado na barra
}

function fullState() {
  return {
    ...manager.state(),
    folders: folderList(),
    activeFolder: isFolder(store.get('activeFolder')) ? store.get('activeFolder') : null,
    settings: { ...store.get('settings'), theme: currentTheme(), protocolDefault: isProtocolDefault(), protocolDefaultTg: isProtocolDefault(false, TG_PROTOCOL) },
    platform: process.platform,
    isPackaged: app.isPackaged,
    version: app.getVersion(),
    versions: { electron: process.versions.electron, chrome: process.versions.chrome },
    colors: ACCOUNT_COLORS,
    spellOptions: spellOptions(),
    media: mediaStatus(),
    update: { ...updateState },
    releasesUrl: RELEASES_URL,
    linux: isLinux ? { desktop: process.env.XDG_CURRENT_DESKTOP || '', session: process.env.XDG_SESSION_TYPE || '', fileDialogActive: fileDialogMode } : null,
    // Senhas de e-mail: no chaveiro do sistema ou só nesta sessão (Linux sem chaveiro)
    mailStorage: mail ? mail.secureStorage() : { secure: false, backend: 'unknown', memoryOnly: false },
  };
}

function sendState() {
  if (win && !win.isDestroyed()) win.webContents.send('shell:state', fullState());
}

function sendCommand(command, arg) {
  if (!win || win.isDestroyed()) return;
  showWindow();
  const send = () => win && !win.isDestroyed() && win.webContents.send('shell:command', command, arg);
  if (win.webContents.isLoading()) win.webContents.once('did-finish-load', () => setTimeout(send, 300));
  else send();
}

function rebuildMenu(force = false) {
  const alwaysOnTop = !!store.get('settings').alwaysOnTop;
  const key = `${manager.accounts.map((a) => `${a.id}:${a.name}`).join('|')}|top:${alwaysOnTop}`;
  if (!force && key === menuKey) return;
  menuKey = key;
  Menu.setApplicationMenu(
    buildAppMenu({
      accounts: manager.accounts,
      isDev,
      alwaysOnTop,
      actions: {
        toggleAlwaysOnTop: (checked) => applySetting('alwaysOnTop', checked),
        select: (id) => manager.select(id),
        next: () => manager.cycle(1, store.get('activeFolder')), // Ctrl+Tab percorre só a pasta aberta
        prev: () => manager.cycle(-1, store.get('activeFolder')),
        reload: () => manager.reload(),
        zoom: (delta) => manager.zoom(delta),
        newAccount: () => sendCommand('new-account'),
        settings: () => sendCommand('settings'),
        devTools: (which) => (which === 'shell' ? win.webContents.toggleDevTools() : manager.devTools()),
        openPrivacy: openPrivacySettings,
        about: () => app.showAboutPanel(),
        quit: () => {
          quitting = true;
          app.quit();
        },
      },
    }),
  );
}

function updateBadges(state) {
  const total = manager.totalUnread(); // número de não lidas + 1 por conta com ponto (Outlook)
  if (isMac || isLinux) app.setBadgeCount(total);
  if (tray) tray.update(state, total);
  if (!isMac && win && !win.isDestroyed() && total > lastUnreadTotal && !win.isFocused()) win.flashFrame(true);
  lastUnreadTotal = total;
}

// Mudanças em rajada (título piscando, som) viram um único envio para a barra
let stateTimer = null;
// A conta na tela mudou (notificação, ligação, Ctrl+Tab, ⌘/Ctrl+N, link, bandeja…) para uma conta de outra pasta: a
// barra passa a mostrar a pasta dela (ou Todas), para a conta da tela ter sempre o botão visível
let lastActiveKey = '';
function followActiveFolder(state) {
  const active = state.accounts.find((a) => a.id === state.activeId);
  const key = active ? `${active.id}|${active.folder || ''}` : '';
  if (key === lastActiveKey) return;
  lastActiveKey = key;
  rememberInFolder(active);
  const open = store.get('activeFolder');
  if (!active || !open || active.folder === open) return;
  store.set('activeFolder', isFolder(active.folder) ? active.folder : null);
}

function onAccountsChanged(state) {
  followActiveFolder(state);
  updateBadges(state);
  rebuildMenu();
  clearTimeout(stateTimer);
  stateTimer = setTimeout(sendState, 50);
}

// ---------- configurações ----------

const THEMES = ['dark', 'light', 'system'];

function currentTheme() {
  const theme = (store.get('settings') || {}).theme;
  return THEMES.includes(theme) ? theme : 'dark';
}

/** O WhatsApp Web segue o prefers-color-scheme: escuro por padrão combina com a barra e a moldura. */
function applyTheme() {
  nativeTheme.themeSource = currentTheme();
}

function setLinuxAutostart(enabled) {
  const dir = path.join(app.getPath('home'), '.config', 'autostart');
  const file = path.join(dir, 'palette.desktop');
  if (!enabled) {
    try {
      fs.unlinkSync(file);
    } catch {}
    return;
  }
  const exec = process.env.APPIMAGE || process.execPath;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, `[Desktop Entry]\nType=Application\nName=${APP_NAME}\nComment=Várias contas do WhatsApp, do Telegram, do Outlook e de e-mail num só app\nExec="${exec}" --hidden\nIcon=palette\nTerminal=false\nX-GNOME-Autostart-enabled=true\n`);
}

function setAutostart(enabled) {
  if (isLinux) return setLinuxAutostart(enabled);
  if (!app.isPackaged) return; // em dev registraria o binário do Electron
  app.setLoginItemSettings({ openAtLogin: enabled, openAsHidden: true, args: ['--hidden'] });
}

function applySetting(key, value) {
  const settings = { ...store.get('settings') };
  switch (key) {
    case 'startAtLogin':
      settings.startAtLogin = !!value;
      setAutostart(settings.startAtLogin);
      break;
    case 'closeToTray':
      settings.closeToTray = !!value;
      break;
    case 'spellLanguages':
      settings.spellLanguages = (Array.isArray(value) ? value : []).filter((l) => SPELL_LANGUAGE_OPTIONS.includes(l));
      manager.applySpellLanguages(settings.spellLanguages);
      break;
    case 'theme':
      settings.theme = THEMES.includes(value) ? value : 'dark';
      break;
    case 'switchOnCall':
      settings.switchOnCall = !!value;
      break;
    case 'askWhereToSave':
      settings.askWhereToSave = !!value;
      break;
    case 'mailShowSubject':
      settings.mailShowSubject = !!value;
      break;
    case 'mailConversations':
      settings.mailConversations = !!value;
      break;
    case 'mailScheduleQuitWarn':
      settings.mailScheduleQuitWarn = !!value;
      break;
    case 'mailFoldersCollapsed':
      settings.mailFoldersCollapsed = !!value; // painel de pastas recolhido (1.7), pela própria tela de e-mail
      break;
    case 'mailPaneWidths':
      settings.mailPaneWidths = cleanPaneWidths(value); // larguras das pastas e da lista (1.8), idem
      break;
    case 'alwaysOnTop':
      settings.alwaysOnTop = !!value;
      if (win && !win.isDestroyed()) win.setAlwaysOnTop(settings.alwaysOnTop);
      break;
    case 'globalShortcut':
      settings.globalShortcut = !!value;
      applyGlobalShortcut(settings.globalShortcut);
      break;
    case 'fileDialog':
      settings.fileDialog = FILE_DIALOG_MODES.includes(value) ? value : 'palette';
      if (settings.fileDialog !== fileDialogMode && win && !win.isDestroyed()) {
        dialog.showMessageBox(win, { type: 'info', title: 'Seletor de arquivos', message: 'Seletor de arquivos alterado', detail: 'A mudança vale a partir da próxima vez que o Palette abrir. Feche e abra o app para aplicar.' });
      }
      break;
    case 'protocolDefault':
    case 'protocolDefaultTg': {
      const scheme = key === 'protocolDefaultTg' ? TG_PROTOCOL : PROTOCOL;
      if (app.isPackaged) {
        // No Linux o Electron não sabe desfazer (removeAsDefaultProtocolClient não faz nada): fica a cargo do sistema
        if (value) app.setAsDefaultProtocolClient(scheme);
        else app.removeAsDefaultProtocolClient(scheme);
        isProtocolDefault(true, scheme);
      }
      sendState();
      return fullState();
    }
    default:
      return fullState();
  }
  store.set('settings', settings);
  if (key === 'theme') applyTheme();
  if (key === 'alwaysOnTop') rebuildMenu();
  // as telas de e-mail abertas reagrupam a lista / recolhem o painel de pastas / mudam as larguras
  if (['mailConversations', 'mailFoldersCollapsed', 'mailPaneWidths'].includes(key) && mail) mail.prefsChanged(key);
  sendState();
  return fullState();
}

function openPrivacySettings() {
  if (isMac) return shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone');
  if (isWin) return shell.openExternal('ms-settings:privacy-microphone');
  return dialog.showMessageBox(win, {
    type: 'info',
    title: 'Permissões de mídia',
    message: 'Microfone e câmera no Linux',
    detail: 'O acesso é controlado pelo próprio sistema (PipeWire/PulseAudio); nenhuma autorização extra é necessária. Se a chamada ficar muda, confira o dispositivo padrão nas configurações de som.',
  });
}

// ---------- links whatsapp:// ----------

function protocolUrlFromArgv(argv) {
  return (argv || []).find((arg) => typeof arg === 'string' && (arg.startsWith(`${PROTOCOL}:`) || arg.startsWith(`${TG_PROTOCOL}:`))) || null;
}

// Link tg:// que chegou sem conta de Telegram: abre na conta de Telegram criada pelo formulário aberto para ele, em até
// 10 min (fechar o formulário sem criar, ou criar outra coisa, não o reaproveita depois)
let pendingTelegramLink = null; // { link, token, at }

/**
 * tg://resolve?domain=fulano, tg://join?invite=… → a conta de Telegram ativa (ou a primeira) abre pelo próprio Web K.
 * addstickers/addemoji só existem na forma t.me no K. Sem conta de Telegram, abre o formulário já em Telegram.
 */
function handleTelegramLink(raw) {
  if (raw.length > 2048 || /[\u0000-\u001f]/.test(raw)) return;
  let link = raw;
  const url = new URL(raw);
  const host = url.hostname || url.pathname.replace(/^\/+/, '').split(/[/?]/)[0];
  const set = url.searchParams.get('set');
  if ((host === 'addstickers' || host === 'addemoji') && set) link = `https://t.me/${host}/${encodeURIComponent(set)}`;
  logCall(`link tg ${String(host).slice(0, 20)}`); // só o tipo: o link pode ter convite ou usuário
  if (manager.openTelegramLink(link, store.get('activeFolder'))) {
    showAccount();
    return;
  }
  pendingTelegramLink = { link, token: crypto.randomUUID(), at: Date.now() };
  showWindow();
  sendCommand('new-account', { service: 'telegram', linkToken: pendingTelegramLink.token });
}

/**
 * Traz a janela com a conta da tela à vista: link ou notificação vindos de fora fecham o diálogo aberto (Configurações,
 * Editar…), senão a conversa abriria escondida atrás dele. O seletor de arquivos fica (fechar cancelaria um anexo).
 */
function showAccount() {
  sendCommand('show-account');
  showWindow();
}

/** whatsapp://send?phone=5511999999999&text=Oi → abre a conversa na conta ativa. */
function handleProtocolUrl(raw) {
  if (!manager) {
    pendingProtocolUrl = raw;
    return;
  }
  let url;
  try {
    url = new URL(raw);
  } catch {
    return;
  }
  if (url.protocol === `${TG_PROTOCOL}:`) return handleTelegramLink(raw);
  if (url.protocol !== `${PROTOCOL}:`) return;
  const target = new URL('https://web.whatsapp.com/send/');
  for (const [key, value] of url.searchParams) target.searchParams.set(key, value);
  if (target.searchParams.has('phone')) {
    target.searchParams.set('type', 'phone_number');
    target.searchParams.set('app_absent', '0');
  }
  const opened = manager.openWhatsAppLink(target.toString(), store.get('activeFolder'));
  if (opened) return showAccount();
  showWindow();
  sendCommand('new-account', { external: true }); // nenhuma conta de WhatsApp: oferece criar uma (o formulário já vem em WhatsApp)
}

// ---------- contas (IPC da barra lateral) ----------

/** E-mails agendados da conta que somem com ela (texto do "Remover conta"; o service-test confere o texto). */
function scheduledNote(id) {
  const note = mail && manager.serviceOf(id) === 'mail' ? mail.scheduledRemoveNote(id) : '';
  return note ? ` ${note}` : '';
}

async function confirmRemove(id) {
  const account = manager.find(id);
  if (!account) return false;
  const { response } = await dialog.showMessageBox(win, {
    type: 'warning',
    buttons: ['Remover', 'Cancelar'],
    defaultId: 1,
    cancelId: 1,
    title: 'Remover conta',
    message: `Remover a conta "${account.name}"?`,
    detail:
      {
        telegram: 'Os dados do Telegram deste computador são apagados. A sessão continua em Configurações › Dispositivos no celular até você encerrá-la lá. Para usar de novo, entre outra vez.',
        outlook: 'Os dados do Outlook deste computador são apagados (os e-mails continuam na sua conta Microsoft). Para usar de novo, entre outra vez.',
        mail: `A senha e os dados deste computador são apagados (os e-mails continuam no servidor).${scheduledNote(id)}`,
      }[manager.serviceOf(id)] || 'A sessão do WhatsApp deste computador é apagada (o celular continua normal). Para usar de novo, vincule outra vez pelo QR code.',
  });
  if (response !== 0) return false;
  await manager.remove(id, isFolder(store.get('activeFolder')) ? store.get('activeFolder') : null, lastInFolder);
  return true;
}

function showAccountMenu(id) {
  const account = manager.find(id);
  if (!account) return;
  Menu.buildFromTemplate([
    { label: 'Renomear ou mudar a cor…', click: () => sendCommand('edit-account', id) },
    { label: 'Recarregar', click: () => manager.reload(id) },
    { label: 'Silenciar notificações', type: 'checkbox', checked: !!account.muted, click: (item) => manager.update(id, { muted: item.checked }) },
    {
      label: 'Pasta',
      submenu: [
        { label: 'Nenhuma', type: 'radio', checked: !account.folder, click: () => manager.update(id, { folder: null }) },
        ...folderList().map((f) => ({ label: f.name, type: 'radio', checked: account.folder === f.id, click: () => manager.update(id, { folder: f.id }) })),
      ],
    },
    { type: 'separator' },
    { label: 'Remover conta…', click: () => confirmRemove(id) },
    ...(isDev ? [{ type: 'separator' }, { label: 'Inspecionar conta', click: () => manager.devTools(id) }] : []),
  ]).popup({ window: win, callback: () => setTimeout(() => manager.focusActive(), 0) });
}

// Canais shell:* só valem vindos da barra lateral (a janela principal); as views das contas não têm
// ipcRenderer exposto, mas a checagem do remetente fecha a porta de vez. No nível do módulo porque o serviço de
// e-mail (criado com a janela) registra os canais shell:mail-* com a mesma checagem.
const fromShell = (event) => !!win && !win.isDestroyed() && event.sender === win.webContents;
const shellHandle = (channel, handler) => ipcMain.handle(channel, (event, ...args) => (fromShell(event) ? handler(event, ...args) : null));
const shellOn = (channel, handler) => ipcMain.on(channel, (event, ...args) => {
  if (fromShell(event)) handler(event, ...args);
});

// ---------- contas de e-mail (formulário da barra) ----------

/** Senhas do formulário: string de até 1000 caracteres (vazia = não mudou); qualquer outra coisa invalida o pedido. */
function mailSecretInput(data) {
  const pick = (value) => (value == null || value === '' ? '' : typeof value === 'string' && value.length <= 1000 ? value : null);
  const password = pick(data.password);
  const smtpPassword = pick(data.smtpPassword);
  return password == null || smtpPassword == null ? null : { password, smtpPassword };
}

/**
 * shell:add de uma conta de e-mail: config validada e senha obrigatória (a senha vai para o chaveiro, nunca ao
 * palette.json). Endereço que já está no Palette (sem diferenciar maiúsculas) não é criado: duas contas iguais
 * notificariam tudo em dobro e contariam as não lidas duas vezes (o formulário já avisa; isto segura uma barra
 * desatualizada).
 */
function addMailAccount(data) {
  const config = sanitizeMailConfig(data.mail);
  const input = mailSecretInput(data);
  if (!config || !input || !input.password) return null;
  const address = config.email.toLowerCase();
  if (manager.accounts.some((a) => manager.serviceOf(a.id) === 'mail' && a.mail && String(a.mail.email || '').toLowerCase() === address)) {
    logCall('e-mail: conta repetida não criada');
    return null;
  }
  config.smtpSeparate = hasSeparateSmtp(input); // só o booleano: o formulário de edição marca "Senha do SMTP diferente"
  const base = sanitizeAccount(data);
  let account;
  try {
    account = manager.add({
      ...base,
      name: base.name || config.email.slice(0, MAX_NAME_LENGTH), // nome vazio = o endereço
      service: 'mail',
      folder: isFolder(data.folder) ? data.folder : null,
      mail: config,
    });
  } catch (e) {
    logCall(`e-mail: conta não criada (${e.message})`);
    return null;
  }
  mail.onAccountAdded(account, { password: input.password, ...(input.smtpPassword ? { smtpPassword: input.smtpPassword } : {}) }).catch((e) => logCall(`e-mail: erro ao ligar a conta (${e.message})`));
  return account.id;
}

/**
 * shell:update de uma conta de e-mail: nome/cor/avatar/pasta como as outras, mais `mail` (servidores, usuários,
 * certificados, nome do remetente, assinatura; o endereço não muda) e `password`/`smtpPassword` (vazio = mantém).
 * `smtpSame: true` com senha: o SMTP passa a usar a senha da conta (a separada é descartada) — é o que o shell:mail-test
 * testou com o mesmo pedido. Mudou servidor ou senha → o motor reconfigura e reconecta.
 */
async function updateMailAccount(id, data) {
  const account = manager.find(id);
  if (!account || !data || typeof data !== 'object') return false;
  // O formulário manda só o que mudou (ex.: { displayName } quando só o nome do remetente mudou): o resto vem da conta
  const partial = data.mail && typeof data.mail === 'object' ? data.mail : null;
  const next = data.mail !== undefined ? (partial ? sanitizeMailConfig({ ...account.mail, ...partial }, { previous: account.mail }) : null) : null;
  if (data.mail !== undefined && !next) return false;
  const input = mailSecretInput(data);
  if (!input) return false;
  const before = { name: account.name, color: account.color };
  const base = sanitizeAccount(data, account);
  const folder = data.folder !== undefined ? { folder: isFolder(data.folder) ? data.folder : null } : {};
  if (!manager.update(id, { ...base, name: base.name || (account.mail && account.mail.email.slice(0, MAX_NAME_LENGTH)) || '', ...folder })) return false;
  let serversChanged = false;
  let identity = false;
  if (next) {
    const previous = account.mail || {};
    serversChanged = connectionChanged(previous, next);
    manager.updateMail(id, next);
    // Assinatura rica (account.mail.sig, 1.6.0) também é identidade; o formulário da barra não a manda (o merge do
    // updateMail a preserva), então só muda pela tela de e-mail — a conferência fica para quem um dia mandar
    identity = next.displayName !== previous.displayName || next.signature !== previous.signature || (account.mail || {}).sig !== previous.sig;
  }
  let secret = null;
  if (input.password || input.smtpPassword) {
    const current = await mail.secrets.load(id).catch(() => null);
    const password = input.password || (current && current.password) || '';
    const smtpPassword = data.smtpSame === true ? '' : input.smtpPassword || (current && current.smtpPassword) || '';
    if (password) secret = { password, ...(smtpPassword ? { smtpPassword } : {}) };
  }
  if (secret) manager.updateMail(id, { smtpSeparate: hasSeparateSmtp(secret) });
  const look = account.name !== before.name || account.color !== before.color;
  mail.onAccountUpdated(id, { mail: serversChanged, secret, identity, account: look }).catch((e) => logCall(`e-mail: erro ao reconfigurar a conta (${e.message})`));
  return true;
}

function registerIpc() {
  picker = createPicker({ sendCommand, fromShell });
  callPopup = createCallPopup({
    onAction: (id, action) => {
      logCall(`janelinha: ${action} conta=${id}`);
      if (action === 'open') {
        manager.select(id);
        showAccount();
        return;
      }
      if (!manager.callAction(id, action)) callPopup.hide(id);
    },
  });
  // Resposta do preload ao atender/recusar: atendeu → traz a conta para a tela (a chamada abre em janela própria);
  // botão não encontrado → traz a conta mesmo assim, para o usuário atender no próprio WhatsApp
  ipcMain.on('wa:call-action-result', (event, action, found) => {
    const id = manager.idOf(event.sender);
    if (!id) return;
    logCall(`ação ${action} conta=${id} botão ${found ? 'encontrado' : 'NÃO encontrado'}`);
    if (found) manager.markCallActed(id);
    callPopup.hide(id);
    if (action === 'accept' || !found) {
      manager.select(id);
      showAccount();
    }
  });
  shellHandle('shell:ready', () => fullState());
  shellOn('shell:select', (_event, id) => manager.select(String(id)));
  shellOn('shell:focus-active', () => manager.focusActive());
  shellHandle('shell:set-folders', (_event, list) => setFolders(list));
  shellOn('shell:set-active-folder', (_event, id) => setActiveFolder(id == null ? null : String(id)));
  shellHandle('shell:add', (_event, data) => {
    if (data && data.service === 'mail') return addMailAccount(data);
    const account = manager.add({ ...sanitizeAccount(data || {}), service: data && data.service, folder: isFolder(data && data.folder) ? data.folder : null });
    const pending = pendingTelegramLink;
    if (pending && data && data.linkToken === pending.token) {
      pendingTelegramLink = null;
      if (account.service === 'telegram' && Date.now() - pending.at < 10 * 60 * 1000) manager.openTelegramLink(pending.link); // abre depois do QR
    }
    return account.id;
  });
  shellHandle('shell:update', (_event, id, data) => {
    if (manager.serviceOf(String(id)) === 'mail') return updateMailAccount(String(id), data);
    const folder = data && data.folder !== undefined ? { folder: isFolder(data.folder) ? data.folder : null } : {};
    const ok = !!manager.update(String(id), { ...sanitizeAccount(data || {}, manager.find(String(id)) || {}), ...folder });
    if (ok) manager.pushBackground(String(id)); // nome novo vai para o título das notificações
    return ok;
  });
  // Imagem para o avatar: diálogo do sistema → quadrado central redimensionado para 128px (PNG em data URL)
  shellHandle('shell:pick-image', async () => {
    let file = null;
    if (useOwnPicker) {
      const paths = await picker.open({ accept: 'image/png,image/jpeg', title: 'Escolher imagem' });
      file = paths && paths[0];
    } else {
      const { canceled, filePaths } = await dialog.showOpenDialog(win, { title: 'Escolher imagem', properties: ['openFile'], filters: [{ name: 'Imagens', extensions: ['png', 'jpg', 'jpeg'] }] });
      file = !canceled && filePaths[0];
    }
    if (!file) return null;
    const image = nativeImage.createFromPath(file);
    if (image.isEmpty()) return null;
    const { width, height } = image.getSize();
    const side = Math.min(width, height);
    return image
      .crop({ x: Math.floor((width - side) / 2), y: Math.floor((height - side) / 2), width: side, height: side })
      .resize({ width: 128, height: 128, quality: 'best' })
      .toDataURL();
  });
  shellHandle('shell:remove', (_event, id) => confirmRemove(String(id)));
  shellOn('shell:reorder', (_event, ids) => manager.reorder(Array.isArray(ids) ? ids.map(String) : []));
  shellOn('shell:reload', (_event, id) => manager.reload(String(id)));
  shellOn('shell:context-menu', (_event, id) => showAccountMenu(String(id)));
  shellOn('shell:modal', (_event, open) => {
    manager.setModalOpen(!!open);
    if (open && win && !win.isDestroyed()) {
      win.webContents.focus();
      sendState();
    }
  });
  shellHandle('shell:set-setting', (_event, key, value) => applySetting(String(key), value));
  shellOn('shell:open-privacy', () => openPrivacySettings());
  // Configurações › Notificações: dispara uma notificação de verdade (no macOS, a primeira faz o sistema pedir
  // permissão) e abre o painel de notificações do sistema para o usuário conferir/permitir
  shellHandle('shell:test-notification', () => !!notify('Teste do Palette', 'Se você está vendo isto, as notificações funcionam.', () => showWindow()));
  shellOn('shell:open-notification-settings', () => {
    if (isMac) shell.openExternal(`x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=${APP_ID}`);
    else if (isWin) shell.openExternal('ms-settings:notifications');
  });
  shellHandle('shell:check-update', () => checkForUpdates(true));
  // Diagnóstico do seletor de arquivos: abre o diálogo pelo processo principal (mesmo mecanismo do WhatsApp) e mede
  shellHandle('shell:test-file-dialog', async () => {
    const started = Date.now();
    if (useOwnPicker) {
      const paths = await picker.open({ accept: '', title: 'Teste do seletor do Palette' });
      return { ok: true, canceled: !paths, ms: Date.now() - started, mode: 'palette' };
    }
    const result = await Promise.race([
      dialog.showOpenDialog(win, { title: 'Teste do seletor de arquivos', buttonLabel: 'Fechar teste', properties: ['openFile'] }).then((r) => ({ ok: true, canceled: r.canceled })),
      new Promise((resolve) => setTimeout(() => resolve({ ok: false, timeout: true }), 15000)),
    ]);
    return { ...result, ms: Date.now() - started, mode: fileDialogMode };
  });
  shellOn('shell:install-update', () => installUpdate());
  shellOn('shell:open-external', (_event, url) => {
    if (/^https?:\/\//i.test(String(url))) shell.openExternal(String(url));
  });
  shellOn('shell:overlay', (_event, dataUrl, count) => {
    if (!isWin || !win || win.isDestroyed()) return;
    const total = Number(count) || 0;
    win.setOverlayIcon(dataUrl && total ? nativeImage.createFromDataURL(String(dataUrl)) : null, total ? `${total} não lidas` : '');
  });
  // Chamada recebida numa conta: marca o avatar, troca para ela (opção), traz a janela e avisa pelo sistema
  ipcMain.on('wa:incoming-call', (event, text) => {
    const id = manager.idOf(event.sender);
    if (id) onIncomingCall(id, text, event.sender);
  });
  ipcMain.on('wa:notified', (event, info) => {
    const id = manager.idOf(event.sender);
    const account = id && manager.find(id);
    if (id) manager.noteMessage(id); // mensagem nova: a liberação de memória da conta escondida espera
    logCall(`notificação da página conta="${account ? account.name : '?'}" estado=${String(info || '').slice(0, 80)} ativa=${manager.activeId === id} janelaFocada=${!!win && !win.isDestroyed() && win.isFocused()}`);
  });
  ipcMain.on('wa:call-ended', (event) => {
    const id = manager.idOf(event.sender);
    if (!id) return;
    logCall(`toque fim conta=${id}`);
    manager.clearRinging(id);
    callPopup.hide(id);
  });
  // Ligação em curso na página (1.7): atendida e sem janela própria, a conta fica acordada (só da view principal)
  ipcMain.on('wa:in-call', (event, on) => {
    const id = manager.viewIdOf(event.sender);
    if (id) manager.setInCall(id, on === true);
  });
  ipcMain.on('wa:login-state', (event, loggedIn) => {
    const id = manager.viewIdOf(event.sender);
    if (id) manager.setLoginState(id, loggedIn === true ? true : loggedIn === false ? false : null);
  });
  // Não lidas informadas pela página (Telegram: navigator.setAppBadge interceptado no preload)
  ipcMain.on('wa:open-tg-result', (event, ok) => {
    const id = manager.viewIdOf(event.sender);
    if (id) manager.telegramLinkResult(id, !!ok);
  });
  ipcMain.on('wa:badge', (event, count) => {
    const id = manager.viewIdOf(event.sender);
    if (!id || !['telegram', 'outlook'].includes(manager.serviceOf(id))) return;
    manager.setBadge(id, count === 'dot' ? 'dot' : Number(count) || 0);
  });
  ipcMain.on('wa:profile-photo', (event, dataUrl) => {
    const id = manager.viewIdOf(event.sender);
    if (id) manager.setPhoto(id, dataUrl);
  });
  // Colar e quadros (diagnóstico do print que fica em "Rascunho"): registra o que chegou ao colar e, se a página
  // parou de desenhar, recupera a view
  ipcMain.on('wa:paste', (event, info) => {
    const id = manager.idOf(event.sender);
    const account = id && manager.find(id);
    const data = info && typeof info === 'object' ? info : {};
    const items = Array.isArray(data.items) ? data.items.map((i) => String(i).slice(0, 40)).join(',') : '';
    logCall(`colar conta="${account ? account.name : '?'}" itens=[${items}] arquivos=${Number(data.files) || 0} editável=${!!data.editable} ativa=${manager.activeId === id} janelaFocada=${!!win && !win.isDestroyed() && win.isFocused()}`);
  });
  ipcMain.on('wa:frames', (event, reason, ok, visibility) => {
    const id = manager.viewIdOf(event.sender);
    const account = id && manager.find(id);
    logCall(`quadros ${ok ? 'ok' : 'PARADOS'} (${String(reason).slice(0, 20)}) conta="${account ? account.name : '?'}" visibilidade=${String(visibility).slice(0, 10)} ativa=${manager.activeId === id} janelaVisível=${windowVisible()}`);
    if (!ok && id && windowVisible() && userActive()) manager.recoverFrames(id);
  });
  // Inicialização da página (vigia de carga presa) e motivo das recargas que o próprio WhatsApp fez
  ipcMain.on('wa:boot', (event, state, sig) => {
    const id = manager.viewIdOf(event.sender);
    if (id) manager.setBootState(id, String(state).slice(0, 20), String(sig).slice(0, 120));
  });
  const reloadReasonsLogged = new Set();
  ipcMain.on('wa:reload-reason', (event, key, reason, ts) => {
    const id = manager.viewIdOf(event.sender);
    const account = id && manager.find(id);
    const stamp = `${id}|${key}|${ts}`;
    if (!account || reloadReasonsLogged.has(stamp)) return;
    reloadReasonsLogged.add(stamp);
    const when = Number(ts) > 0 ? new Date(Number(ts)).toISOString() : '?';
    logCall(`o WhatsApp recarregou sozinho conta="${account.name}" motivo=${String(reason).slice(0, 40)} (${String(key).slice(0, 30)}) às ${when}`);
  });
  // Linha "memória" do calls.log (1.7): a resposta de cada view ao pedido do main (só números)
  ipcMain.on('wa:mem', (event, token, data) => manager.memoryReply(event.sender, token, data));
  // Conta escondida de verdade (1.7): o preload liberou a memória (webFrame.clearCache) — só números
  ipcMain.on('wa:trim-done', (event, token, data) => manager.trimDone(event.sender, token, data));
  // Clique numa notificação do WhatsApp: traz a janela e mostra a conta de origem
  ipcMain.on('wa:notification-click', (event) => {
    const id = manager.idOf(event.sender);
    if (id) manager.select(id);
    showAccount();
  });
}

// ---------- modo verificação (npm run smoke) ----------

async function runSmoke(dir) {
  const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const shotErrors = [];
  const shot = async (name, wc) => {
    try {
      // Com outra janela por cima não há quadro novo e o capturePage não volta (uma rodada parou 18 min aqui)
      const image = await withTimeout(wc.capturePage(), 10000);
      if (image === 'TIMEOUT') throw new Error('TIMEOUT (sem quadro)');
      fs.writeFileSync(path.join(dir, name), image.toPNG());
    } catch (e) {
      shotErrors.push(`${name}: ${e.message}`);
    }
  };
  const shellJs = (code) => win.webContents.executeJavaScript(code, true);
  const probe = (code) => manager.activeWebContents().executeJavaScript(code, true).catch((e) => `erro: ${e.message}`);
  const closeModal = () => shellJs(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`);
  fs.mkdirSync(dir, { recursive: true });
  // A lista do que o resumo exige vai antes de tudo: uma etapa que nem rodou aparece como ausente
  const info = { required: smokeRequired(), steps: [] };
  // Todos os nomes de conta que passaram pela rodada: a linha "memória" não pode trazer nenhum
  const seenNames = new Set();
  manager.on('change', () => manager.accounts.forEach((a) => seenNames.add(a.name)));
  const mark = (name) => console.log('[smoke]', name);
  const step = async (name) => info.steps.push({ step: name, modalOpen: manager.modalOpen, ...(await shellJs(`({ modal: JSON.stringify(modal), contentKey, className: document.getElementById('content').className })`).catch((e) => ({ erro: e.message }))) });

  // 1. Barra lateral: boas-vindas (perfil novo), diálogo de nova conta e configurações
  if (win.webContents.isLoading()) await new Promise((resolve) => win.webContents.once('did-finish-load', resolve));
  await delay(800);
  // Só o e-mail (PALETTE_SMOKE_ONLY=mail, com o servidor de teste de scripts/mail-test): pula WhatsApp/Telegram/Outlook
  if (process.env.PALETTE_SMOKE_ONLY === 'mail') {
    const result = {};
    await runMailSmoke({ result, dir, win, shellJs, delay, shot });
    fs.writeFileSync(path.join(dir, 'smoke.json'), JSON.stringify({ mail: result, shotErrors }, null, 2));
    console.log('[smoke]', JSON.stringify({ mail: result, shotErrors }, null, 2));
    return;
  }
  await step('inicio');
  if (!manager.accounts.length) await shot('welcome.png', win.webContents);
  await shellJs(`document.getElementById('add').click()`);
  await delay(400);
  await shot('new-account.png', win.webContents);
  info.modalHidesViews = manager.modalOpen;
  await step('nova conta aberta');
  await closeModal();
  await delay(200);
  await step('nova conta fechada');
  await shellJs(`document.getElementById('settings').click()`);
  await delay(400);
  await shot('settings.png', win.webContents);
  await step('configuracoes abertas');
  await closeModal();
  await delay(200);
  info.modalClosed = !manager.modalOpen;
  await step('configuracoes fechadas');

  // 2. Conta de teste: o WhatsApp Web aceita o app como navegador?
  if (!manager.accounts.length) manager.add({ name: 'Conta teste', color: ACCOUNT_COLORS[1] });
  const entry = manager.entries.get(manager.activeId);
  const wc = entry.view.webContents;
  await new Promise((resolve) => {
    if (entry.loaded) return resolve();
    wc.once('did-finish-load', resolve);
    setTimeout(resolve, 25000);
  });
  await step('conta adicionada');
  await delay(8000); // o WhatsApp Web renderiza o QR code depois de carregar
  await step('whatsapp carregado');
  mark('whatsapp carregado');
  // Corretor (1.7.0, só Windows/Linux): perfil novo = só português, ligado
  info.spell = smokeSpell(wc);

  // 3. Gerenciador de contas: silenciar, renomear, segunda conta, alternar, reordenar, remover
  const first = manager.activeId;
  manager.update(first, { muted: true });
  await delay(300);
  info.manager = { mutedFlagInPage: await probe('window.__paletteMuted') };
  manager.update(first, { muted: false, name: 'Suporte Vincii' });
  await delay(300);
  info.manager.unmutedFlagInPage = await probe('window.__paletteMuted');
  info.manager.renamedAvatar = await shellJs(`document.querySelector('.acc.active .avatar').textContent`);
  // Barra incremental: o botão da conta sobrevive a atualizações de estado (clique em andamento não se perde)
  await shellJs(`document.querySelector('.acc.active').dataset.marker = 'mantido'`);
  manager.update(first, { muted: true });
  await delay(150);
  manager.update(first, { muted: false });
  await delay(300);
  info.manager.buttonPreserved = await shellJs(`document.querySelector('.acc.active').dataset.marker === 'mantido'`);
  info.manager.muteBadgeHidden = await shellJs(`getComputedStyle(document.querySelector('.acc.active .mute')).display === 'none' && getComputedStyle(document.querySelector('.acc.active .call')).display === 'none'`);
  // Avatares: ícone, imagem e volta às iniciais
  manager.update(first, { avatar: 'icon', icon: 'headset' });
  await delay(300);
  info.manager.iconAvatar = await shellJs(`!!document.querySelector('.acc.active .avatar svg')`);
  manager.update(first, { avatar: 'image', image: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==' });
  await delay(300);
  info.manager.imageAvatar = await shellJs(`!!document.querySelector('.acc.active .avatar img')`);
  manager.update(first, { avatar: 'initials', image: null });
  await delay(300);
  info.manager.backToInitials = await shellJs(`document.querySelector('.acc.active .avatar').textContent`);
  // Página de QR code: a conta é marcada como "precisa vincular"
  info.manager.loginState = manager.entries.get(first).loggedIn;
  info.manager.railWarn = await shellJs(`!!document.querySelector('.acc.active.warn-state')`);
  info.manager.loginPageProbe = await probe(`({ headings: Array.from(document.querySelectorAll('h1,h2,h3,[role="heading"]')).slice(0, 6).map((h) => h.tagName + ':' + h.textContent.trim().slice(0, 40)), dataRef: !!document.querySelector('div[data-ref]'), paneSide: !!document.querySelector('#pane-side, #side') })`);
  // Configurações › Contas: botão Editar abre o formulário e Esc volta às configurações
  await shellJs(`document.getElementById('settings').click()`);
  await delay(400);
  await shot('settings-accounts.png', win.webContents);
  info.manager.accountRows = await shellJs(`document.querySelectorAll('.account-row').length`);
  await shellJs(`document.querySelector('.account-row .btn').click()`);
  await delay(300);
  info.manager.editFromSettings = await shellJs('JSON.stringify(modal)');
  await closeModal();
  await delay(200);
  info.manager.backToSettings = await shellJs('JSON.stringify(modal)');
  await closeModal();
  await delay(200);
  info.manager.closedAgain = await shellJs('JSON.stringify(modal)');
  const second = manager.add({ name: 'Vendas', color: ACCOUNT_COLORS[3] });
  await delay(300);
  info.manager.secondActive = manager.activeId === second.id;
  manager.cycle(1);
  info.manager.cycledBackToFirst = manager.activeId === first;
  // Som numa conta inativa (mensagem chegando): só o pontinho pisca no canto do avatar; o botão não sai do lugar
  // (a classe do botão colidia com a do selo e ele caía para o rodapé da janela, e a conta de baixo subia)
  const railBox = (id) => shellJs(`(() => { const b = document.querySelector('.acc[data-id="${id}"]'); const r = b.getBoundingClientRect(); const dot = b.querySelector('.audible'); const d = dot.getBoundingClientRect(); const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), position: getComputedStyle(b).position, hit: !!hit && b.contains(hit), dotHidden: dot.hidden, dotInside: d.width > 0 && d.left >= r.left - 2 && d.bottom <= r.bottom + 2 }; })()`);
  const audibleBefore = await railBox(second.id);
  manager.entries.get(second.id).audible = true;
  manager.emit('change', manager.state());
  await delay(400);
  const audibleDuring = await railBox(second.id);
  manager.entries.get(second.id).audible = false;
  manager.emit('change', manager.state());
  await delay(300);
  info.manager.audibleRail = { before: audibleBefore, during: audibleDuring, ok: audibleDuring.position === 'relative' && audibleDuring.x === audibleBefore.x && audibleDuring.y === audibleBefore.y && audibleDuring.w === audibleBefore.w && audibleDuring.hit && !audibleDuring.dotHidden && audibleDuring.dotInside };
  // Chamada recebida simulada na conta inativa: aviso com texto + botões, como o WhatsApp Web desenha
  const secondEntry = manager.entries.get(second.id);
  await new Promise((resolve) => {
    if (secondEntry.loaded) return resolve();
    secondEntry.view.webContents.once('did-finish-load', resolve);
    setTimeout(resolve, 25000);
  });
  await delay(1500);
  const secondJs = (code) => secondEntry.view.webContents.executeJavaScript(code, true).catch((e) => `erro: ${e.message}`);
  // Segundo plano: a conta fora da tela se vê oculta e sem foco; a ativa, visível
  info.background = {
    second: await secondJs(`({ hidden: document.hidden, visibility: document.visibilityState, hasFocus: document.hasFocus() })`),
    first: await probe(`({ hidden: document.hidden, visibility: document.visibilityState })`),
  };
  // Título da aba como o WhatsApp faz ao tocar ("Ligação de voz recebida de X" alternando com o normal): começa o
  // toque pelo main, não mexe nas não lidas, e termina sozinho quando o título volta ao normal
  await probe(`document.title = '(2) WhatsApp'; true`);
  await delay(600);
  info.call = { unreadBefore: manager.entries.get(first).unread };
  mark('título de chamada');
  await probe(`document.title = 'Ligação de voz recebida de Beltrano'; true`);
  await delay(700);
  info.call.titleRinging = manager.entries.get(first).ringing;
  info.call.unreadDuringTitle = manager.entries.get(first).unread;
  await delay(1500); // título visível por ≥ 2,2 s: o poll de 1 s do preload sempre o vê (como no WhatsApp real)
  info.call.titleConfirmedByPreload = !!manager.entries.get(first).callSource;
  await probe(`document.title = '(2) WhatsApp'; true`);
  await delay(9000);
  info.call.titleCleared = !manager.entries.get(first).ringing;
  info.call.titlePopupHidden = !callPopup.isVisible();
  await probe(`document.title = 'WhatsApp'; true`);
  mark('mini player falso');
  // Mini player como o WhatsApp monta (data-testid reais) na conta inativa. Como no real, depois do clique o botão
  // continua na tela (desabilitado depois de 150 ms) e o título alterna até a chamada conectar
  const fakeCall = () => secondJs(`(() => { const d = document.createElement('div'); d.id = 'palette-fake-call'; d.innerHTML = '<div data-testid="voip-call-header"><span data-testid="voip-call-header-name">Fulano</span><span data-testid="voip-call-participant-info-call-state-text">Ligação de voz recebida</span></div><button data-testid="voip-accept-call-button" aria-label="Aceitar">Aceitar</button><button data-testid="voip-reject-call-button" aria-label="Recusar">Recusar</button>'; const act = (selector, flag) => { const button = d.querySelector(selector); button.addEventListener('click', () => { window[flag] = (window[flag] || 0) + 1; document.title = 'Ligação de voz recebida de Fulano'; setTimeout(() => { button.disabled = true; }, 150); setTimeout(() => { d.remove(); document.title = 'WhatsApp'; }, 2500); }); }; act('[data-testid="voip-accept-call-button"]', '__fakeAccepted'); act('[data-testid="voip-reject-call-button"]', '__fakeDeclined'); document.body.appendChild(d); return true; })()`);
  await fakeCall();
  await delay(1800);
  await shot('ringing.png', win.webContents);
  Object.assign(info.call, {
    ringing: secondEntry.ringing,
    switchedToSecond: manager.activeId === second.id,
    railRinging: await shellJs(`!!document.querySelector('.acc.ringing')`),
    ringVisible: await shellJs(`(() => { const r = document.querySelector('.acc.ringing .ring'); if (!r) return false; const s = getComputedStyle(r); return s.display !== 'none' && s.animationName !== 'none'; })()`),
    audibleHidden: await shellJs(`(document.querySelector('.acc.ringing .audible') || { hidden: null }).hidden`),
  });
  // Janelinha de chamada: aparece com quem liga e a conta
  info.call.popupVisible = callPopup.isVisible();
  const popupWc = callPopup.webContents();
  info.call.popupText = popupWc ? await popupWc.executeJavaScript(`[document.getElementById('title').textContent, document.getElementById('who').textContent, document.getElementById('account').textContent].join(' | ')`).catch((e) => `erro: ${e.message}`) : null;
  if (popupWc) await shot('call-popup.png', popupWc);
  // Clique por evento de mouse, não .click(): avatar e texto não podem ser região de arrasto (no macOS ela engole o
  // clique) e o cartão abre a conta; os botões atendem ou recusam
  const popupClick = async (selector) => {
    const p = await popupWc.executeJavaScript(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; })()`);
    for (const type of ['mouseDown', 'mouseUp']) popupWc.sendInputEvent({ type, x: p.x, y: p.y, button: 'left', clickCount: 1 });
  };
  if (popupWc) {
    info.call.popupRegions = await popupWc.executeJavaScript(`Object.fromEntries(['.card', '.avatar', '.info', '.actions'].map((s) => [s, getComputedStyle(document.querySelector(s)).webkitAppRegion]))`).catch((e) => `erro: ${e.message}`);
    manager.select(first);
    await delay(200);
    await popupClick('#who');
    await delay(500);
    info.call.cardOpensAccount = manager.activeId === second.id;
    info.call.dockVisible = isMac ? app.dock.isVisible() : null;
  }
  // Quem ligou desistiu (ou atendeu em outro aparelho): o mini player some sem ação no Palette; toque, anel e janelinha
  // acabam sozinhos
  mark('mini player some sozinho');
  manager.select(first);
  await delay(200);
  info.call.popupVisibleBeforeRemove = callPopup.isVisible();
  await secondJs(`document.getElementById('palette-fake-call').remove(); true`);
  await delay(4500);
  info.call.clearedAfterRemove = !secondEntry.ringing;
  info.call.popupHiddenAfterRemove = !callPopup.isVisible();
  await delay(400);
  info.call.railCleared = await shellJs(`!document.querySelector('.acc.ringing')`);
  // Atender pela janelinha com o botão ainda na tela: traz a conta e o toque NÃO recomeça (só conta "toque de novo" se o
  // preload ou o título o religarem; a janelinha sozinha não prova nada com a conta na tela e a janela em foco)
  let incomingAfterAction = 0;
  const countIncoming = () => {
    incomingAfterAction++;
  };
  ipcMain.on('wa:incoming-call', countIncoming);
  const sampleNoRing = async (ms) => {
    let rang = false;
    for (let t = 0; t < ms; t += 500) {
      await delay(500);
      if (secondEntry.ringing) rang = true;
    }
    return rang;
  };
  mark('janelinha: atender');
  manager.select(first);
  await delay(200);
  await fakeCall();
  await delay(1800);
  info.call.popupVisibleForAccept = callPopup.isVisible();
  incomingAfterAction = 0;
  if (popupWc) await popupClick('#accept').catch(() => {});
  const rangAfterAccept = await sampleNoRing(3500);
  Object.assign(info.call, {
    acceptedInPage: (await secondJs('window.__fakeAccepted')) === 1,
    switchedAfterAccept: manager.activeId === second.id,
    popupHiddenAfterAccept: !callPopup.isVisible(),
    rangAgainAfterAccept: rangAfterAccept,
    incomingAfterAccept: incomingAfterAction,
  });
  mark('popup do WhatsApp');
  // Popup do próprio WhatsApp (tela da chamada): vira janela de verdade, com a mesma sessão
  const windowsBefore = BrowserWindow.getAllWindows().length;
  await secondJs(`!!window.open('https://web.whatsapp.com/', '_blank', 'width=420,height=600')`);
  await delay(1500);
  const popups = BrowserWindow.getAllWindows().filter((w) => w !== win && w.webContents !== callPopup.webContents());
  info.call.waPopup = { opened: BrowserWindow.getAllWindows().length > windowsBefore, url: popups[0] ? popups[0].webContents.getURL() : null, title: popups[0] ? popups[0].getTitle() : null };
  for (const w of popups) w.close();
  // Chamada nova depois da trava tem de tocar; Recusar pela janelinha clica o botão certo e também não religa o toque
  mark('janelinha: recusar');
  await delay(4000);
  manager.select(first);
  await delay(200);
  await fakeCall();
  await delay(1800);
  info.call.newCallRingsAfterLock = !!secondEntry.ringing;
  info.call.popupVisibleForDecline = callPopup.isVisible();
  incomingAfterAction = 0;
  if (popupWc) await popupClick('#decline').catch(() => {});
  const rangAfterDecline = await sampleNoRing(3500);
  Object.assign(info.call, {
    declinedInPage: (await secondJs('window.__fakeDeclined')) === 1,
    popupHiddenAfterDecline: !callPopup.isVisible(),
    rangAgainAfterDecline: rangAfterDecline,
    incomingAfterDecline: incomingAfterAction,
  });
  ipcMain.removeListener('wa:incoming-call', countIncoming);
  mark('fim da chamada falsa');
  manager.select(first);
  manager.reorder([second.id, first]);
  await delay(300);
  info.manager.order = manager.accounts.map((a) => a.name).join(',');
  info.manager.railOrder = await shellJs(`[...document.querySelectorAll('.acc .avatar')].map((e) => e.textContent).join(',')`);
  // Pastas: Trabalho e Pessoal criadas na primeira abertura; abrir uma pasta mostra só as contas dela e traz a conta
  // da pasta para a tela; o pontinho de não lidas aparece em "Todas"; apagar a pasta deixa as contas sem pasta
  const railIds = () => shellJs(`[...document.querySelectorAll('#accounts .acc')].map((b) => b.dataset.id)`);
  info.folders = { initial: folderList().map((f) => f.name).join(',') };
  manager.update(second.id, { folder: 'trabalho' });
  setActiveFolder('trabalho');
  await delay(400);
  info.folders.railInWork = (await railIds()).join(',') === second.id;
  info.folders.switchedToWork = manager.activeId === second.id;
  manager.entries.get(first).unread = 3;
  manager.emit('change', manager.state());
  await delay(400);
  info.folders.dotOnAll = await shellJs(`!document.querySelector('.fold[data-folder=""] .fold-dot').hidden`);
  info.folders.noDotOnWork = await shellJs(`document.querySelector('.fold[data-folder="trabalho"] .fold-dot').hidden`);
  manager.entries.get(first).unread = 0;
  // Ctrl+Tab só percorre a pasta aberta (uma conta só: fica nela)
  manager.cycle(1, store.get('activeFolder'));
  await delay(200);
  info.folders.cycleStays = manager.activeId === second.id;
  // Pasta sem contas: a barra mostra "Pasta vazia" e a conta da tela continua
  setActiveFolder('pessoal');
  await delay(400);
  info.folders.emptyHint = await shellJs(`document.getElementById('accounts').classList.contains('empty')`);
  // Conta posta na pasta aberta pelo Editar (a da tela continua de fora): Ctrl+Tab entra na pasta
  manager.select(first);
  setActiveFolder('pessoal'); // vazia: a conta da tela (sem pasta) continua
  await delay(300);
  manager.update(second.id, { folder: 'pessoal' });
  await delay(300);
  info.folders.cycleBefore = { active: manager.activeId === first, open: store.get('activeFolder') };
  manager.cycle(1, store.get('activeFolder'));
  await delay(300);
  info.folders.cycleEnters = manager.activeId === second.id && store.get('activeFolder') === 'pessoal';
  manager.update(second.id, { folder: 'trabalho' });
  setActiveFolder('pessoal');
  await delay(300);
  // Ir para uma conta de fora da pasta aberta (⌘/Ctrl+N, notificação…) faz a barra mostrar a pasta dela
  manager.select(first);
  await delay(400);
  info.folders.followed = store.get('activeFolder') === null && (await railIds()).length === 2;
  setActiveFolder(null);
  await delay(400);
  info.folders.railAll = (await railIds()).length === 2;
  info.folders.serviceMark = await shellJs(`[...document.querySelectorAll('#accounts .acc > .svc')].every((s) => !s.hidden && s.classList.contains('svc-whatsapp'))`);
  setFolders([{ id: 'pessoal', name: 'Casa', icon: 'home' }]);
  await delay(300);
  info.folders.afterDelete = { folders: folderList().map((f) => f.name).join(','), secondFolder: manager.find(second.id).folder, buttons: await shellJs(`document.querySelectorAll('.fold').length`) };
  manager.select(first);
  await delay(200);
  info.manager.visibleViews = [...manager.entries.values()].filter(({ view }) => view.getVisible()).length;
  info.manager.childrenBeforeRemove = win.contentView.children.length;
  // Memória (1.7): a linha com as duas contas do WhatsApp e quem é cada processo (os ~47 MB sem --palette-service)
  mark('memória');
  info.memory = await smokeMemory().catch((e) => ({ erro: e.message, checks: {} }));
  // Conta escondida de verdade (1.7): a 2ª conta, fora da tela, para de desenhar e libera memória — e continua tocando,
  // notificando e voltando à tela na hora
  mark('conta escondida de verdade');
  info.trueHide = await smokeTrueHide({ first, secondId: second.id, delay, shellJs, closeModal, fakeCall, popupClick: popupWc ? popupClick : null }).catch((e) => ({ erro: e.message, checks: {} }));
  manager.select(first);
  await delay(200);
  mark('remover segunda conta');
  await manager.remove(second.id);
  await delay(300);
  info.manager.afterRemove = { accounts: manager.accounts.length, entries: manager.entries.size, children: win.contentView.children.length, active: (manager.find(manager.activeId) || {}).name };
  await step('gerenciador testado');
  mark('seletor');

  // 4. Seletor do Palette: <input type=file> da página abre o diálogo da barra; a escolha chega ao input via protocolo
  info.picker = await smokePicker({ dir, wc, shellJs, probe, shot, delay }).catch((e) => ({ erro: e.message }));
  await step('seletor testado');
  mark('colar e foco');

  // 5. Diálogos, foco do teclado e colar
  info.extras = {};
  await smokeExtras({ result: info.extras, dir, wc, shellJs, probe, delay }).catch((e) => {
    info.extras.erro = e.message;
  });
  await step('colar testado');
  mark('telegram');

  // 6. Conta do Telegram (Web K): sessão própria, patch, não lidas pelo setAppBadge, login, ligação, remoção
  info.telegram = {};
  await smokeTelegram({ result: info.telegram, first: manager.viewIdOf(wc), shellJs, delay, shot }).catch((e) => {
    info.telegram.erro = e.message;
  });
  // Ligação em curso no Telegram (o cenário do achado main-1): conta junto com as da conta escondida
  if (info.trueHide && info.trueHide.checks) {
    info.trueHide.checks.trueHideInCallTg = !!(info.telegram.inCall && info.telegram.inCall.ok);
    info.trueHide.checks.trueHideBootTg = !!(info.telegram.bootHidden && info.telegram.bootHidden.ok);
  }
  await step('telegram testado');
  mark('outlook');
  info.outlook = {};
  await smokeOutlook({ result: info.outlook, first: manager.viewIdOf(wc), shellJs, delay, shot }).catch((e) => {
    info.outlook.erro = e.message;
  });
  await step('outlook testado');
  mark('carga presa');

  // 7. Conta presa na tela de carregamento (arquivos do WhatsApp falhando, como na rede voltando do sono): o vigia
  // recarrega sozinho quando a rede volta; saúde e empurrão na view
  info.stuck = {};
  await smokeStuck({ result: info.stuck, first: manager.viewIdOf(wc), delay }).catch((e) => {
    info.stuck.erro = e.message;
  });
  await step('carga presa testada');
  mark('última conta da pasta');

  // 8. Voltar a uma pasta (clique no botão dela) mostra a conta que estava aberta nela
  info.folderBack = { checks: {} };
  await smokeFolderBack({ result: info.folderBack, first: manager.viewIdOf(wc), shellJs, delay }).catch((e) => {
    info.folderBack.erro = e.message;
  });
  await step('última conta da pasta testada');
  // E-mail com o servidor de teste (PALETTE_SMOKE_MAIL=host:imap:imapStarttls:smtp:smtpStarttls)
  if (process.env.PALETTE_SMOKE_MAIL) {
    info.mail = {};
    await runMailSmoke({ result: info.mail, dir, win, shellJs, delay, shot });
    await step('e-mail testado');
  }
  mark('fim');
  info.url = wc.getURL();
  info.page = await probe(`(() => ({
    title: document.title,
    ua: navigator.userAgent,
    patched: !!window.__palettePatched,
    notificationIsPatched: typeof Notification === 'function' && Notification.name === 'PaletteNotification',
    notificationPermission: typeof Notification === 'undefined' ? 'n/a' : Notification.permission,
    prefersDark: window.matchMedia('(prefers-color-scheme: dark)').matches,
    bodyBackground: getComputedStyle(document.body).backgroundColor,
    hasCanvas: !!document.querySelector('canvas'),
    text: document.body.innerText.replace(/\\s+/g, ' ').trim().slice(0, 500),
  }))()`);
  info.devices = await probe(`navigator.mediaDevices.enumerateDevices().then((d) => d.map((x) => x.kind))`);
  info.permissions = {};
  for (const name of ['microphone', 'camera', 'notifications']) info.permissions[name] = await probe(`navigator.permissions.query({ name: '${name}' }).then((p) => p.state)`);
  info.shell = await shellJs(`(() => ({ accounts: document.querySelectorAll('.acc').length, active: (document.querySelector('.acc.active') || {}).title || null, content: document.getElementById('content').className, modal: JSON.stringify(modal), modalLog }))()`).catch((e) => `erro: ${e.message}`);
  await shot('account.png', wc);
  await shot('shell.png', win.webContents);
  // Linhas "memória" da rodada inteira (as do relógio, encurtado por PALETTE_MEM_LOG_MS, e a do passo acima)
  await logMemory('smoke');
  await delay(500);
  if (!info.memory) info.memory = { checks: {} };
  const callsLog = ['calls.log.1', 'calls.log'].map((name) => {
    try {
      return fs.readFileSync(path.join(app.getPath('userData'), name), 'utf8');
    } catch {
      return '';
    }
  }).join('\n');
  info.memory.lines = checkMemoryLines(callsLog, [...seenNames]);
  info.memory.timerLines = (callsLog.match(/ memória: motivo=(inicio|intervalo) /g) || []).length;
  info.memory.checks = { ...(info.memory.checks || {}), memLine: info.memory.lines.ok && info.memory.timerLines > 0 };
  info.shotErrors = shotErrors;
  fs.writeFileSync(path.join(dir, 'smoke.json'), JSON.stringify(info, null, 2));
  console.log('[smoke]', JSON.stringify(info, null, 2));
}

/** Grava já o que está esperando (o palette.json do debounce, as sugestões e o "usado agora" dos modelos). */
function flushPending() {
  try {
    if (store) store.flush();
  } catch {}
  try {
    if (mail) {
      mail.contacts.flush();
      mail.templates.flush();
    }
  } catch {}
}

/**
 * Quantos e-mails agendados saem nas próximas 24 h (ou já deviam ter saído), para o aviso ao sair — 0 quando o aviso não
 * vale: smoke, instalação de atualização, sistema desligando, sem janela, "Não perguntar de novo".
 */
function scheduledQuitCount() {
  return quitWarnCount({
    smoke: !!SMOKE_DIR,
    installing: installingUpdate,
    shutdown: systemShutdown || sigterm,
    sessionEndingAt,
    setting: (store.get('settings') || {}).mailScheduleQuitWarn,
    hasWindow: !!(mail && win && !win.isDestroyed()),
    due: () => mail.scheduledDue(24 * 60 * 60 * 1000),
  });
}

async function askQuitScheduled(n) {
  if (quitWarnOpen || !win || win.isDestroyed()) return;
  quitWarnOpen = true;
  quitting = false; // Cancelar: o app continua como estava (fechar a janela volta a esconder)
  // A pergunta é presa à janela (no macOS, uma folha): ela precisa estar à vista, mesmo saindo pela bandeja ou pelo Dock
  showWindow();
  let answer = { response: 1, checkboxChecked: false };
  try {
    answer = await dialog.showMessageBox(win, {
      type: 'warning',
      buttons: ['Sair mesmo assim', 'Cancelar'],
      defaultId: 1,
      cancelId: 1,
      title: 'E-mails agendados',
      message: n === 1 ? '1 e-mail agendado ainda não saiu' : `${n} e-mails agendados ainda não saíram`,
      detail: 'Com o Palette fechado eles não saem; saem quando você abrir de novo.',
      checkboxLabel: 'Não perguntar de novo',
      checkboxChecked: false,
    });
  } catch {
    answer = { response: 1, checkboxChecked: false };
  } finally {
    quitWarnOpen = false;
  }
  logCall(`e-mail agendados ao sair n=${n} resposta=${answer.response === 0 ? 'sair' : 'cancelar'}${answer.checkboxChecked ? ' (não perguntar de novo)' : ''}`);
  if (answer.checkboxChecked) applySetting('mailScheduleQuitWarn', false);
  if (quitWarnPassed) return; // um segundo pedido de saída já passou enquanto a pergunta estava na tela
  if (answer.response === 0) {
    quitWarnPassed = true;
    quitting = true;
    app.quit();
  } else quitting = false;
}

/** Smoke do e-mail (src/main/smoke-mail.js): erros viram result.erro; no fim o motor fecha as conexões. */
async function runMailSmoke({ result, dir, win, shellJs, delay, shot }) {
  try {
    await require('./smoke-mail').smokeMail({ result, dir, manager, mail, win, shellJs, delay, shot, picker });
  } catch (e) {
    result.erro = e && e.stack ? String(e.stack).slice(0, 2000) : String(e);
  }
  await (mail.beforeQuit() || Promise.resolve()).catch(() => {});
  // Terminada a saída, beforeQuit devolve null (o will-quit do app.quit() encadeado passa direto; senão o app nunca
  // fecharia). Durante ela devolve a mesma Promise — conferido pelo smoke-mail.
  if (!result.checks || typeof result.checks !== 'object') result.checks = {};
  result.checks.beforeQuitIdempotent = mail.beforeQuit() === null;
}

async function smokePicker({ dir, wc, shellJs, probe, shot, delay }) {
  const result = {};
  const waitFor = async (code, timeout = 6000) => {
    const until = Date.now() + timeout;
    while (Date.now() < until) {
      if (await shellJs(code)) return true;
      await delay(100);
    }
    return false;
  };
  // build/icon.png fica fora do asar: na árvore do projeto (dev) ou em resources/build (extraResources, app empacotado)
  const source = [path.join(__dirname, '..', '..', 'build', 'icon.png'), path.join(process.resourcesPath || '', 'build', 'icon.png')].find((p) => fs.existsSync(p));
  const file = path.join(dir, 'smoke-icon.png');
  if (source) fs.copyFileSync(source, file);
  result.attached = wc.debugger.isAttached();
  // No Linux o preload já apagou a File System Access API; nos outros sistemas confere que o delete funciona neste Chromium
  result.fsaAbsentAfterDelete = await probe(`(() => { try { delete window.showOpenFilePicker; } catch (e) { return 'erro: ' + e.message; } return !('showOpenFilePicker' in window); })()`);
  if (!fs.existsSync(file) || !result.attached) return result;
  // Abrir: o clique no input (com gesto de usuário) deve abrir o diálogo da barra, e não o do sistema
  await probe(`(() => { const i = document.createElement('input'); i.type = 'file'; i.id = 'palette-smoke-file'; i.accept = 'image/*,video/mp4'; document.body.appendChild(i); i.click(); return true; })()`);
  result.dialogOpened = await waitFor(`!!document.querySelector('.panel.picker')`);
  if (!result.dialogOpened) return result;
  result.title = await shellJs(`document.querySelector('.panel.picker h2').textContent`);
  result.modalHidesViews = manager.modalOpen;
  await shot('picker.png', win.webContents);
  // Navega como o usuário: lugar "Início" e duplo clique pasta a pasta até a pasta do arquivo
  const home = app.getPath('home');
  const rel = path.relative(home, path.dirname(file));
  const segments = rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel.split(path.sep) : null;
  if (segments) {
    await shellJs(`[...document.querySelectorAll('.panel.picker .chip')].find((c) => c.textContent === 'Início').click()`);
    await waitFor(`document.querySelector('.picker-path').textContent === ${JSON.stringify(home)}`);
    let current = home;
    for (const segment of segments) {
      current = path.join(current, segment);
      const found = await waitFor(`!!document.querySelector('.picker-row[title=' + JSON.stringify(${JSON.stringify(segment)}) + ']')`, 3000);
      if (!found) break;
      await shellJs(`document.querySelector('.picker-row[title=' + JSON.stringify(${JSON.stringify(segment)}) + ']').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
      await waitFor(`document.querySelector('.picker-path').textContent === ${JSON.stringify(current)}`);
    }
    result.navigatedTo = await shellJs(`document.querySelector('.picker-path').textContent`);
    result.listed = await shellJs(`document.querySelectorAll('.picker-row').length`);
    result.onlyImagesAndVideos = await shellJs(`[...document.querySelectorAll('.picker-row')].every((r) => r.querySelector('svg path[d^="M22"]') || /\\.(png|jpe?g|gif|webp|bmp|heic|heif|avif|svg|mp4)$/i.test(r.title))`);
    await shellJs(`document.querySelector('.picker-all').click()`);
    await waitFor(`document.querySelectorAll('.picker-row').length > ${result.listed}`, 3000);
    result.listedAll = await shellJs(`document.querySelectorAll('.picker-row').length`);
    await shellJs(`document.querySelector('.picker-all').click()`);
    await waitFor(`document.querySelectorAll('.picker-row').length === ${result.listed}`, 3000);
    await shellJs(`document.querySelector('.picker-row[title="smoke-icon.png"]').click()`);
    result.chooseEnabled = await shellJs(`!document.querySelector('.panel.picker .btn.primary').disabled`);
    await shellJs(`document.querySelector('.panel.picker .btn.primary').click()`);
  } else {
    await shellJs(`window.palette.pickerResult(${JSON.stringify([file])})`);
    await shellJs(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`);
  }
  result.dialogClosed = await waitFor(`!document.querySelector('.panel.picker')`);
  await delay(600);
  result.delivered = await probe(`(() => { const i = document.getElementById('palette-smoke-file'); return { count: i.files.length, name: i.files[0] && i.files[0].name, size: i.files[0] && i.files[0].size }; })()`);
  result.modalClosed = !manager.modalOpen;
  // Cancelar: Esc fecha sem entregar nada
  await probe(`document.getElementById('palette-smoke-file').click()`);
  await waitFor(`!!document.querySelector('.panel.picker')`);
  await shellJs(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`);
  result.cancelClosed = await waitFor(`!document.querySelector('.panel.picker')`);
  await delay(300);
  result.keptAfterCancel = await probe(`document.getElementById('palette-smoke-file').files.length`);
  // Salvar: nome sugerido editável, "Salvar aqui" devolve o caminho na pasta mostrada
  const savePromise = picker.save({ suggestedName: 'palette-teste.txt' });
  await waitFor(`!!document.querySelector('.panel.picker input.input')`);
  await shot('picker-save.png', win.webContents);
  await shellJs(`(() => { const i = document.querySelector('.panel.picker input.input'); i.value = 'palette-smoke.txt'; return true; })()`);
  const shownDir = await shellJs(`document.querySelector('.picker-path').textContent`);
  await shellJs(`document.querySelector('.panel.picker .btn.primary').click()`);
  const saved = await Promise.race([savePromise, delay(5000).then(() => 'timeout')]);
  result.save = { shownDir, saved, ok: saved === path.join(shownDir, 'palette-smoke.txt') };
  await probe(`document.getElementById('palette-smoke-file').remove()`);
  // Download pela página (como "baixar" no WhatsApp): vai para o temporário e o diálogo pergunta o destino
  const downloaded = path.join(dir, 'download-smoke.txt');
  fs.rmSync(downloaded, { force: true });
  await probe(`(() => { const a = document.createElement('a'); a.href = 'data:text/plain,palette%20smoke'; a.download = 'download-smoke.txt'; document.body.appendChild(a); a.click(); a.remove(); return true; })()`);
  result.download = { dialog: await waitFor(`!!document.querySelector('.panel.picker input.input')`, 8000) };
  if (result.download.dialog) {
    result.download.suggested = await shellJs(`document.querySelector('.panel.picker input.input').value`);
    const relOut = path.relative(home, dir);
    if (relOut && !relOut.startsWith('..')) {
      await shellJs(`[...document.querySelectorAll('.panel.picker .chip')].find((c) => c.textContent === 'Início').click()`);
      await waitFor(`document.querySelector('.picker-path').textContent === ${JSON.stringify(home)}`);
      let current = home;
      for (const segment of relOut.split(path.sep)) {
        current = path.join(current, segment);
        if (!(await waitFor(`!!document.querySelector('.picker-row[title=' + JSON.stringify(${JSON.stringify(segment)}) + ']')`, 3000))) break;
        await shellJs(`document.querySelector('.picker-row[title=' + JSON.stringify(${JSON.stringify(segment)}) + ']').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
        await waitFor(`document.querySelector('.picker-path').textContent === ${JSON.stringify(current)}`);
      }
    }
    result.download.dirShown = await shellJs(`document.querySelector('.picker-path').textContent`);
    await shellJs(`document.querySelector('.panel.picker .btn.primary').click()`);
    await waitFor(`!document.querySelector('.panel.picker')`);
    const until = Date.now() + 5000;
    while (Date.now() < until && !fs.existsSync(downloaded)) await delay(100);
    result.download.saved = fs.existsSync(downloaded) && fs.readFileSync(downloaded, 'utf8') === 'palette smoke';
    result.download.tempCleared = !fs.existsSync(path.join(app.getPath('temp'), 'palette-downloads', 'download-smoke.txt'));
  }
  return result;
}

async function smokeExtras({ result, dir, wc, shellJs, probe, delay }) {
  const wcAccountId = manager.viewIdOf(wc);
  const waitFor = async (code, timeout = 6000, target = shellJs) => {
    const until = Date.now() + timeout;
    while (Date.now() < until) {
      if (await target(code)) return true;
      await delay(100);
    }
    return false;
  };
  const esc = () => shellJs(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`);
  // Seletor pedido com o formulário de conta aberto ("Escolher imagem…" no Linux): cancelar volta ao formulário com o
  // nome digitado
  await shellJs(`document.getElementById('add').click()`);
  await waitFor(`!!document.querySelector('#content .panel .input')`);
  await shellJs(`(() => { const i = document.querySelector('#content .panel .input'); i.value = 'Nome digitado'; i.dispatchEvent(new Event('input')); return true; })()`);
  const pick = picker.open({ accept: 'image/png', title: 'Escolher imagem' });
  result.pickerOverForm = await waitFor(`!!document.querySelector('.panel.picker')`);
  await esc();
  result.pickerCanceled = (await Promise.race([pick, delay(3000).then(() => 'timeout')])) === null;
  result.formBack = await shellJs(`(() => { const i = document.querySelector('#content .panel .input'); return { modal: JSON.stringify(modal), name: i ? i.value : null, viewsHidden: true }; })()`);
  result.formBack.viewsHidden = manager.modalOpen;
  // Clique que começa no campo e termina no fundo (seleção arrastada para fora) não fecha; clique no fundo fecha
  await shellJs(`(() => { const input = document.querySelector('#content .panel .input'); const content = document.getElementById('content'); input.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); content.dispatchEvent(new MouseEvent('click', { bubbles: true })); return true; })()`);
  result.dragOutKeepsForm = await shellJs(`!!(modal && modal.type === 'account')`);
  await shellJs(`(() => { const content = document.getElementById('content'); content.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); content.dispatchEvent(new MouseEvent('click', { bubbles: true })); return true; })()`);
  result.backdropCloses = await shellJs(`modal === null`);
  await delay(200);
  // Dois pedidos de salvar ao mesmo tempo (dois downloads): o segundo espera o primeiro, nenhum é cancelado à força
  const firstSave = picker.save({ suggestedName: 'um.txt' });
  const secondSave = picker.save({ suggestedName: 'dois.txt' });
  result.queue = { firstShown: await waitFor(`(document.querySelector('.panel.picker input.input') || {}).value === 'um.txt'`) };
  await esc();
  result.queue.firstResolved = (await Promise.race([firstSave, delay(3000).then(() => 'timeout')])) === null;
  result.queue.secondShown = await waitFor(`(document.querySelector('.panel.picker input.input') || {}).value === 'dois.txt'`);
  await esc();
  result.queue.secondResolved = (await Promise.race([secondSave, delay(3000).then(() => 'timeout')])) === null;
  await waitFor(`modal === null`);
  await delay(300);
  // Link de fora (whatsapp:// ou tg:// sem conta) com o "Salvar" aberto: o formulário espera o seletor (antes o cancelava e o
  // download esperando era apagado); fechado o seletor, o formulário aparece
  const waitingSave = picker.save({ suggestedName: 'tres.txt' });
  await waitFor(`(document.querySelector('.panel.picker input.input') || {}).value === 'tres.txt'`);
  win.webContents.send('shell:command', 'new-account', { external: true });
  await delay(500);
  result.linkDuringPicker = { pickerKept: await shellJs(`!!(modal && modal.type === 'picker' && picker)`) };
  await esc();
  result.linkDuringPicker.saveResolved = (await Promise.race([waitingSave, delay(3000).then(() => 'timeout')])) === null;
  result.linkDuringPicker.formAfter = await waitFor(`!!(modal && modal.type === 'account')`);
  await esc();
  await waitFor(`modal === null`);
  // Link ou notificação com um diálogo aberto: o diálogo fecha e a conta aparece
  await shellJs(`(openModal({ type: 'settings' }), true)`);
  await delay(300);
  showAccount();
  result.showAccount = { closed: await waitFor(`modal === null`), viewsBack: false };
  await delay(200);
  result.showAccount.viewsBack = !manager.modalOpen;
  // ...e com o seletor aberto de dentro das Configurações: o seletor fica; ao terminar, a conta aparece (não as Configurações)
  await shellJs(`(openModal({ type: 'settings' }), true)`);
  await delay(300);
  const pickFromSettings = picker.save({ suggestedName: 'quatro.txt' });
  await waitFor(`(document.querySelector('.panel.picker input.input') || {}).value === 'quatro.txt'`);
  showAccount();
  await delay(400);
  result.showAccount.pickerKept = await shellJs(`!!(modal && modal.type === 'picker' && picker)`);
  await esc();
  await Promise.race([pickFromSettings, delay(3000)]);
  result.showAccount.accountAfterPicker = await waitFor(`modal === null`);
  await delay(200);
  result.showAccount.viewsBackAfterPicker = !manager.modalOpen;
  // Campo editável de teste na conta (a página de QR code não tem a caixa de mensagem)
  await probe(`(() => { const ed = document.createElement('div'); ed.id = 'palette-paste-test'; ed.contentEditable = 'true'; ed.style.cssText = 'position:fixed;left:20px;top:20px;width:240px;height:80px;z-index:2147483647;background:#fff;color:#000'; window.__pastes = []; ed.addEventListener('paste', (e) => { window.__pastes.push({ files: e.clipboardData.files.length, types: [...e.clipboardData.types], at: Date.now() }); e.preventDefault(); }); document.body.appendChild(ed); ed.focus(); return true; })()`);
  // Clique no avatar da conta que já está na tela: o teclado volta para o WhatsApp (antes ficava na barra)
  win.focus();
  await delay(300);
  win.webContents.focus();
  await delay(200);
  const before = { view: wc.isFocused(), shell: win.webContents.isFocused() };
  const point = await shellJs(`(() => { const r = document.querySelector('.acc.active').getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; })()`);
  for (const type of ['mouseDown', 'mouseUp']) win.webContents.sendInputEvent({ type, x: point.x, y: point.y, button: 'left', clickCount: 1 });
  await delay(500);
  result.focusBack = { windowFocused: win.isFocused(), before, viewFocused: wc.isFocused(), shellFocused: win.webContents.isFocused(), pageEditorFocused: await probe(`document.activeElement && document.activeElement.id === 'palette-paste-test'`) };
  // Colar com arquivo: o preload registra e confere que a página segue desenhando (sem quadros o print vira Rascunho)
  const logFile = path.join(app.getPath('userData'), 'calls.log');
  const logBefore = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8').length : 0;
  await probe(`(() => { const dt = new DataTransfer(); dt.items.add(new File([new Uint8Array([137, 80, 78, 71])], 'print.png', { type: 'image/png' })); document.getElementById('palette-paste-test').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); return true; })()`);
  await delay(2500);
  const logAfter = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8').slice(logBefore) : '';
  result.pasteDiag = { logged: /colar conta=.*arquivos=1/.test(logAfter), framesOk: /quadros ok \(colar\)/.test(logAfter), lines: logAfter.trim().split('\n').slice(-3) };
  // Vigia: página sem quadros é recuperada (simula a resposta "parados" do preload)
  const vis = [];
  const entry = manager.entries.get(manager.activeId);
  const origSet = entry.view.setVisible.bind(entry.view);
  entry.view.setVisible = (v) => {
    vis.push(v);
    origSet(v);
  };
  manager.recoverFrames(manager.activeId);
  await delay(300);
  entry.view.setVisible = origSet;
  result.recoverFrames = { toggled: vis.join(','), visibleAfter: entry.view.getVisible() };
  // Colar de verdade pela área de transferência (só no contêiner de teste: no Mac não mexe na área de transferência
  // do usuário): menu Colar e Ctrl+V do teclado (xdotool, de fora do app) chegam uma vez só, com o arquivo
  if (process.env.PALETTE_SMOKE_CLIPBOARD) {
    const icon = [path.join(__dirname, '..', '..', 'build', 'icon.png'), path.join(process.resourcesPath || '', 'build', 'icon.png')].find((p) => fs.existsSync(p));
    await clipboard.write([new ClipboardItem({ 'image/png': new Blob([nativeImage.createFromPath(icon).toPNG()], { type: 'image/png' }) })]);
    await probe(`window.__pastes = []; document.getElementById('palette-paste-test').focus(); true`);
    wc.focus();
    wc.paste();
    await delay(1200);
    result.menuPaste = await probe('window.__pastes');
    // Foco na barra e clique no avatar da conta ativa antes do Ctrl+V (o caso relatado)
    await probe(`window.__pastes = []; true`);
    win.webContents.focus();
    await delay(150);
    for (const type of ['mouseDown', 'mouseUp']) win.webContents.sendInputEvent({ type, x: point.x, y: point.y, button: 'left', clickCount: 1 });
    await delay(400);
    fs.writeFileSync(path.join(dir, 'paste-ready'), String(Date.now()));
    await waitFor('window.__pastes.length > 0', 25000, probe);
    await delay(1500);
    result.keyboardPaste = await probe('window.__pastes');
  }
  // Formulário de nova conta enviado de verdade: fecha na hora e a conta entra
  const before2 = manager.accounts.length;
  await shellJs(`document.getElementById('add').click()`);
  await waitFor(`!!document.querySelector('#content .panel .input')`);
  await shellJs(`(() => { const i = document.querySelector('#content .panel .input'); i.value = 'Conta do formulário'; i.dispatchEvent(new Event('input')); i.form.requestSubmit(); return true; })()`);
  await delay(600);
  const created = manager.accounts.find((a) => a.name === 'Conta do formulário');
  result.formSubmit = { added: manager.accounts.length === before2 + 1, modalClosed: await shellJs('modal === null'), viewsBack: !manager.modalOpen };
  if (created) await manager.remove(created.id);
  await delay(300);
  manager.select(wcAccountId);
  await delay(300);
  // Recarregar com algo pendente na página (beforeunload com gesto do usuário): pergunta; Cancelar deixa a página e o
  // avatar como estavam, "Recarregar mesmo assim" recarrega
  const reloadEntry = manager.entries.get(wcAccountId);
  const realBox = dialog.showMessageBoxSync;
  let asked = 0;
  await probe(`window.addEventListener('beforeunload', (e) => { e.preventDefault(); e.returnValue = ''; }); true`);
  for (const type of ['mouseDown', 'mouseUp']) wc.sendInputEvent({ type, x: 60, y: 60, button: 'left', clickCount: 1 });
  await delay(300);
  try {
    dialog.showMessageBoxSync = () => {
      asked++;
      return 1;
    };
    manager.reload(wcAccountId);
    await delay(2000);
    result.reloadCancel = { asked, loaded: reloadEntry.loaded, samePage: await probe(`!!document.getElementById('palette-paste-test')`) };
    dialog.showMessageBoxSync = () => {
      asked++;
      return 0;
    };
    const finished = new Promise((resolve) => {
      wc.once('did-finish-load', () => resolve(true));
      setTimeout(() => resolve(false), 30000);
    });
    manager.reload(wcAccountId);
    result.reloadForce = { finished: await finished, asked, loaded: reloadEntry.loaded, samePage: await probe(`!!document.getElementById('palette-paste-test')`) };
  } finally {
    dialog.showMessageBoxSync = realBox;
  }
}

/**
 * O que o resumo do smoke exige do app (1.7): ausente ou false reprova. Vai para o smoke.json (info.required) e é lido de
 * lá pelo scripts/summary-app.js (Mac/dev, também chamado pelo npm run smoke) e pelo fim do scripts/linux-test/run-smoke.sh
 * (contêiner, sem Node). O corretor só conta no Windows/Linux (no macOS ele é o do sistema).
 */
const SMOKE_REQUIRED = {
  memory: ['memMeasured', 'memAccounts', 'memWorkers', 'memLine'],
  trueHide: ['trueHideThrottled', 'trueHideTimers', 'trueHideTimerAlign', 'trueHideCall', 'trueHideNotify', 'trueHideBack', 'trueHideTrim', 'trueHideWake', 'trueHideInCall', 'trueHideInCallTg', 'trueHideBootTg'],
  folderBack: ['folderBackLast', 'folderBackShown', 'folderBackSaved', 'folderBackGone'],
  spell: ['spellDefault'],
};
function smokeRequired() {
  return { memory: [...SMOKE_REQUIRED.memory], trueHide: [...SMOKE_REQUIRED.trueHide], folderBack: [...SMOKE_REQUIRED.folderBack], spell: isMac ? [] : [...SMOKE_REQUIRED.spell] };
}

/**
 * trueHideBack (1.7, achados delta-app-3 e delta-app-4): a conta volta à tela. O tempo que conta é o de dentro da página
 * (dois requestAnimationFrame em até BACK_FRAME_MS, medidos pelo performance.now() dela): é o que separa escondida de
 * desenhando. A ida e a volta do executeJavaScript (select + IPC ao renderer que acabou de sair da prioridade baixa;
 * no Mac a volta do IPC já custou até ~60 ms — entre 5 e 63 ms nas rodadas medidas — e não pode reprovar sozinha) só
 * têm o teto largo BACK_WAIT_MS, que é o prazo da espera. Controle antes do select, com a conta
 * escondida: na mesma janela, a mesma medida não chega (TIMEOUT). E a view já está visível logo depois do select, antes
 * de qualquer espera (pega o setVisible atrasado ou esquecido: com o throttling desligado a página desenha mesmo
 * invisível). Não prova que a janela já compõe a view.
 */
const BACK_FRAME_MS = 150;
const BACK_WAIT_MS = 400;
function trueHideBackOk(back) {
  const b = back || {};
  return b.hiddenBefore === true && b.control === 'TIMEOUT' && b.hiddenAfterControl === true && b.visibleAfterSelect === true && b.throttledAfterSelect === false && typeof b.frame === 'number' && b.frame >= 0 && b.frame <= BACK_FRAME_MS && typeof b.frameMs === 'number' && b.frameMs <= BACK_WAIT_MS;
}

/** Corretor (1.7.0): o que a sessão da conta tem num perfil novo — só pt-BR e ligado (Windows/Linux). */
function smokeSpell(wc) {
  const settings = store.get('settings') || {};
  const result = { platform: process.platform, applies: !isMac, settingsLanguages: settings.spellLanguages, ptOnlyMark: settings.spellPtOnly === true, checks: {} };
  try {
    result.languages = wc.session.getSpellCheckerLanguages();
    result.enabled = wc.session.isSpellCheckerEnabled();
  } catch (e) {
    result.erro = e.message;
  }
  // No macOS o corretor é o do sistema (setSpellCheckerLanguages não faz nada lá): só registra o que o Electron diz
  if (!isMac) {
    const only = (list) => Array.isArray(list) && list.length === 1 && list[0] === 'pt-BR';
    result.checks.spellDefault = only(result.languages) && result.enabled === true && only(result.settingsLanguages) && result.ptOnlyMark;
  }
  return result;
}

/**
 * Memória (1.7): mede agora e diz quem é cada processo (papel, tipo, MB, segundos desde a abertura) — no smoke.json,
 * nunca no calls.log. Os processos de renderer sem página conhecida têm de ser os service workers (sw.*).
 */
async function smokeMemory() {
  const result = { checks: {} };
  // O worker do WhatsApp sobe alguns segundos depois da página: espera ele aparecer (até 20 s) antes de medir
  for (let i = 0; i < 40; i++) {
    const running = manager.accounts.some((a) => {
      const entry = manager.entries.get(a.id);
      return entry && Object.keys(entry.view.webContents.session.serviceWorkers.getAllRunning() || {}).length;
    });
    if (running) break;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  const measured = await logMemory('smoke');
  if (!measured) return { erro: 'sem medida', checks: { memMeasured: false } };
  result.line = measured.line;
  const roles = new Map();
  const browser = measured.metrics.find((m) => m.type === 'Browser');
  if (browser) roles.set(browser.pid, 'main');
  roles.set(measured.shellPid, 'barra');
  if (measured.motor && measured.motor.pid) roles.set(measured.motor.pid, 'motor');
  for (const a of measured.accounts) {
    const tag = `${SERVICES[a.service].partition}#${a.pos}`;
    if (a.pid) roles.set(a.pid, tag);
    for (const pid of a.framePids) if (!roles.has(pid)) roles.set(pid, `iframe.${tag}`);
  }
  for (const w of measured.windowPids) if (!roles.has(w.pid)) roles.set(w.pid, w.owner ? `janela.${w.owner}` : 'janela');
  const unknown = measured.metrics.filter((m) => m.type === 'Tab' && !roles.has(m.pid));
  result.procs = measured.metrics.map((m) => ({
    role: roles.get(m.pid) || (m.type === 'Tab' ? 'renderer sem página' : m.type === 'GPU' ? 'gpu' : String(m.serviceName || m.type).split('.')[0].toLowerCase()),
    type: m.type,
    service: m.serviceName || null,
    mb: Math.round(m.memory.workingSetSize / 1024),
    bornS: Math.round((m.creationTime - startedAt) / 1000),
    sandboxed: m.sandboxed,
  }));
  // Bandeiras da linha de comando dos renderers (só se têm ou não; nada de valores): o worker nasce sem as da conta
  if (process.platform !== 'win32') {
    const { execFileSync } = require('node:child_process');
    result.flags = measured.metrics
      .filter((m) => m.type === 'Tab')
      .map((m) => {
        let cmd = '';
        try {
          cmd = execFileSync('ps', ['-ww', '-o', 'command=', '-p', String(m.pid)], { encoding: 'utf8', timeout: 2000 }); // -ww: no Linux, sem terminal, o ps corta em 80 colunas
        } catch {}
        return { role: roles.get(m.pid) || 'renderer sem página', paletteService: cmd.includes('--palette-service='), enableSandbox: cmd.includes('--enable-sandbox'), seen: !!cmd };
      });
  }
  result.workers = measured.workers; // serviço de cada service worker em processo próprio
  result.unknownRenderers = unknown.length;
  result.checks.memMeasured = true;
  result.checks.memAccounts = measured.accounts.length === manager.accounts.length && measured.accounts.every((a) => a.pid && a.mem && Number.isFinite(a.privateKB) && a.privateKB > 0);
  // Todo renderer sem página é um worker (contagem igual) — a linha os mostra como sw.wa
  result.checks.memWorkers = unknown.length === measured.workers.length && (!unknown.length || / outros=\S*sw[.:]/.test(measured.line));
  return result;
}

/**
 * Conta escondida de verdade (1.7; PALETTE_HIDE_AFTER_MS encurta os 60 s). Conferências (todas no checks):
 *   trueHideThrottled  a 2ª conta, mostrada e escondida, fica com o throttling ligado; a da tela não, nem com as
 *                      Configurações abertas por cima
 *   trueHideTimers     escondida por 90 s, o poll de 1 s do preload nunca passa de 2 s
 *   trueHideTimerAlign e um setTimeout encadeado de 200 ms da página nunca passa de 700 ms (sem a chave
 *                      --disable-background-timer-throttling ele vai a 1 s: o Chromium alinha os timers da página escondida)
 *   trueHideCall       ligação na escondida: wa:incoming-call em até 2 s, acordada enquanto toca, Atender pela janelinha
 *   trueHideNotify     notificação de um timer da página escondida chega no tempo (no Mac pelo caminho que lança antes do
 *                      sistema: nada aparece na tela; no Linux pelo caminho real)
 *   trueHideBack       voltar à tela (trueHideBackOk): a view já visível logo depois do select, throttling desligado e a
 *                      página volta a desenhar — dois requestAnimationFrame em até 150 ms medidos dentro dela, com a ida e
 *                      a volta do executeJavaScript até 400 ms do select; controle antes do select: escondida, a mesma
 *                      medida não chega nos 400 ms. A captura fica só como informação (o capturePage tira foto boa de uma
 *                      view escondida e parada: não prova que a conta voltou a desenhar na tela). Não prova que a janela
 *                      já compõe a view
 *   trueHideTrim       a 1ª liberação de memória (wa:trim → webFrame.clearCache) chega e vai ao calls.log sem nome; a de
 *                      depois de acordar também
 *   trueHideWake       chave desligada, som e janela aberta acordam na hora e não deixam esconder; voltam a esconder depois
 *   trueHideInCall     ligação atendida que continua na página (interface do WhatsApp, sem janela própria) e sem som:
 *                      fora da tela, a conta continua acordada depois do prazo + 2 s (motivo ligacao); terminada, volta a
 *                      esconder. A do Telegram (popup do K aberto e, numa 2ª fase, fechado no X com a ligação seguindo:
 *                      só body.is-calling) é a trueHideInCallTg, no smokeTelegram
 *   trueHideBootTg     (no smokeTelegram) recarregada já escondida, a conta do Telegram chega ao QR sem aparecer na tela
 */
async function smokeTrueHide({ first, secondId, delay, shellJs, closeModal, fakeCall, popupClick }) {
  const result = { checks: {} };
  const N = manager.hideTiming.hideAfter;
  result.hideAfterMs = N;
  const waitFor = async (test, ms) => {
    const until = Date.now() + ms;
    while (Date.now() < until) {
      if (test()) return true;
      await delay(200);
    }
    return !!test();
  };
  const hinfo = (id) => manager.hideInfo(id) || {};
  const entry = manager.entries.get(secondId);
  const swc = entry.view.webContents;
  const sJs = (code) => swc.executeJavaScript(code, true).catch((e) => `erro: ${e.message}`);
  const tag = manager.tagOf(secondId);
  const logFile = path.join(app.getPath('userData'), 'calls.log');
  const logFrom = fs.existsSync(logFile) ? fs.statSync(logFile).size : 0;
  const logSince = () => {
    try {
      return fs.readFileSync(logFile, 'utf8').slice(logFrom);
    } catch {
      return '';
    }
  };
  const hideAgain = () => waitFor(() => hinfo(secondId).trueHidden, N + 15000);
  manager.select(first);
  // 1. Esconde depois do prazo; a da tela nunca, nem com um diálogo da barra aberto
  const t0 = Date.now();
  result.hidden = await hideAgain();
  result.hiddenAfterMs = Date.now() - t0;
  result.second = hinfo(secondId);
  result.first = hinfo(first);
  await shellJs(`document.getElementById('settings').click()`);
  await delay(N + 2500);
  result.withModal = { modalOpen: manager.modalOpen, first: hinfo(first), second: hinfo(secondId) };
  await closeModal();
  await delay(300);
  result.checks.trueHideThrottled = result.hidden && result.second.throttled === true && result.first.throttled === false && !result.first.trueHidden && result.withModal.modalOpen && result.withModal.first.throttled === false && result.withModal.second.throttled === true;

  // 2. Timers da escondida por 90 s: o poll de 1 s (preload) e um setTimeout encadeado de 200 ms (página)
  const since = Date.now();
  await sJs(`(() => { const s = window.__paletteTimerTest = { max: 0, n: 0, last: performance.now(), stop: false }; const tick = () => { const now = performance.now(); const gap = now - s.last; s.last = now; s.n++; if (gap > s.max) s.max = gap; if (!s.stop) setTimeout(tick, 200); }; setTimeout(tick, 200); return true; })()`);
  let stayedHidden = true;
  for (let t = 0; t < 90000; t += 1000) {
    await delay(1000);
    if (!hinfo(secondId).throttled) stayedHidden = false;
  }
  const page = await sJs(`(() => { const s = window.__paletteTimerTest; s.stop = true; return { max: Math.round(s.max), n: s.n }; })()`);
  const poll = await manager.requestMemory(secondId, { since, line: false });
  result.timers = { stayedHidden, pollMaxMs: poll && poll.pollRecentMax, pollTicks: poll && poll.pollRecentN, pageMaxMs: page && page.max, pageTicks: page && page.n };
  result.checks.trueHideTimers = stayedHidden && !!poll && poll.pollRecentN >= 80 && poll.pollRecentMax > 0 && poll.pollRecentMax <= 2000;
  result.checks.trueHideTimerAlign = stayedHidden && !!page && page.n >= 300 && page.max < 700;

  // 3. Ligação na escondida: o preload vê em até 2 s, a conta acorda enquanto toca e o Atender da janelinha funciona
  result.call = { hiddenBefore: hinfo(secondId).trueHidden };
  const acceptedBefore = Number(await sJs('window.__fakeAccepted || 0')) || 0;
  let incomingAt = 0;
  const onIncoming = (event) => {
    if (!incomingAt && manager.viewIdOf(event.sender) === secondId) incomingAt = Date.now();
  };
  ipcMain.on('wa:incoming-call', onIncoming);
  const callAt = Date.now();
  if (fakeCall) await fakeCall();
  await waitFor(() => incomingAt, 6000);
  ipcMain.removeListener('wa:incoming-call', onIncoming);
  result.call.latencyMs = incomingAt ? incomingAt - callAt : null;
  await delay(300);
  result.call.ringing = !!entry.ringing;
  result.call.throttledWhileRinging = hinfo(secondId).throttled;
  result.call.popupVisible = callPopup.isVisible();
  if (popupClick && callPopup.isVisible()) await popupClick('#accept').catch(() => {});
  await delay(1500);
  result.call.accepted = (Number(await sJs('window.__fakeAccepted || 0')) || 0) === acceptedBefore + 1;
  result.call.switched = manager.activeId === secondId;
  result.checks.trueHideCall = result.call.hiddenBefore === true && result.call.latencyMs != null && result.call.latencyMs <= 2000 && result.call.ringing && result.call.throttledWhileRinging === false && result.call.accepted;
  await delay(3000); // o mini player falso some 2,5 s depois do clique
  manager.select(first);

  // 4. Notificação de um timer da página escondida (WhatsApp recebendo mensagem): chega no tempo, como segundo plano
  result.notify = { hiddenBefore: await hideAgain() };
  let notified = null;
  const onNotified = (event, data) => {
    if (!notified && manager.idOf(event.sender) === secondId) notified = { at: Date.now(), data: String(data || '').slice(0, 80), hidden: hinfo(secondId).trueHidden };
  };
  ipcMain.on('wa:notified', onNotified);
  // macOS: o Electron de desenvolvimento não pode mostrar notificação (o pedido de permissão ficaria pendente para o
  // bundle): "actions" faz o construtor nativo lançar depois do aviso do Palette e antes de qualquer coisa ir ao sistema
  const viaSystem = process.platform !== 'darwin';
  const options = viaSystem ? `{ body: 'teste do smoke', silent: true }` : `{ body: 'teste do smoke', actions: [{ action: 'a', title: 'a' }] }`;
  const scheduledAt = Date.now();
  await sJs(`(() => { setTimeout(() => { try { window.__paletteSmokeNote = new Notification('Palette smoke', ${options}); window.__paletteSmokeNoteErr = null; } catch (e) { window.__paletteSmokeNoteErr = e.name; } }, 3000); return true; })()`);
  await waitFor(() => notified, 9000);
  ipcMain.removeListener('wa:notified', onNotified);
  result.notify.viaSystem = viaSystem;
  result.notify.delayMs = notified ? notified.at - scheduledAt : null;
  result.notify.background = notified ? /"background":true/.test(notified.data) : null;
  result.notify.hiddenWhenFired = notified ? notified.hidden : null;
  result.notify.pageError = await sJs('window.__paletteSmokeNoteErr');
  result.checks.trueHideNotify = result.notify.hiddenBefore && !!notified && result.notify.delayMs <= 5000 && result.notify.background === true && result.notify.hiddenWhenFired === true && (viaSystem || result.notify.pageError === 'TypeError');

  // 5. Volta à tela: acorda antes de aparecer, a view já está visível logo depois do select e a página volta a desenhar —
  // dois requestAnimationFrame em até 150 ms medidos dentro dela (frame), com a ida e a volta do executeJavaScript num
  // teto largo de 400 ms (frameMs, do select). Controle antes do select: com a conta escondida, a mesma medida não chega
  // na mesma janela (prova que ela distingue os dois casos). A captura não prova nada (sai boa de uma view escondida e
  // parada): fica como informação. A regra é a trueHideBackOk
  const RAF2 = `new Promise((resolve) => { const t0 = performance.now(); requestAnimationFrame(() => requestAnimationFrame(() => resolve(Math.round(performance.now() - t0)))); })`;
  result.back = { hiddenBefore: hinfo(secondId).trueHidden, budgetMs: BACK_FRAME_MS, waitMs: BACK_WAIT_MS };
  const controlAt = Date.now();
  const control = await withTimeout(swc.executeJavaScript(RAF2, true).catch((e) => ({ erro: e.message })), BACK_WAIT_MS);
  result.back.control = control === 'TIMEOUT' ? 'TIMEOUT' : { frame: control, ms: Date.now() - controlAt };
  result.back.hiddenAfterControl = hinfo(secondId).trueHidden;
  const backAt = Date.now();
  manager.select(secondId);
  // antes de qualquer espera: o setVisible(true) da conta que volta já aconteceu (atrasado ou esquecido = o cinza da moldura)
  result.back.visibleAfterSelect = entry.view.getVisible();
  result.back.throttledAfterSelect = hinfo(secondId).throttled;
  const frame = await withTimeout(swc.executeJavaScript(RAF2, true).catch((e) => ({ erro: e.message })), Math.max(1, BACK_WAIT_MS - (Date.now() - backAt)));
  result.back.frameMs = typeof frame === 'number' ? Date.now() - backAt : null;
  result.back.frame = frame;
  const shot = await withTimeout(swc.capturePage().then((image) => ({ blank: looksBlank(image), empty: image.isEmpty() }), (e) => ({ erro: e.message })), 2500);
  result.back.captureMs = Date.now() - backAt;
  result.back.capture = shot;
  result.checks.trueHideBack = trueHideBackOk(result.back);
  manager.select(first);

  // 6. Liberação de memória: a 1ª depois do prazo (a notificação acima segura a janela de silêncio) e a de acordar
  result.trim = { hiddenBefore: await hideAgain() };
  const trimsBefore = hinfo(secondId).trims;
  result.trim.first = await waitFor(() => hinfo(secondId).trims > trimsBefore, N + manager.hideTiming.quiet + 20000);
  manager.trimAfterWake();
  result.trim.wake = await waitFor(() => hinfo(secondId).trims > trimsBefore + 1, 6000);
  await delay(400);
  const trimLines = logSince().split('\n').filter((l) => l.includes(`memória: liberada ${tag} `));
  result.trim.lines = trimLines.length;
  result.trim.wakeLine = trimLines.some((l) => / motivo=acordou /.test(l));
  result.trim.sample = (trimLines[0] || '').replace(/^\S+ /, '');
  result.checks.trueHideTrim = result.trim.hiddenBefore && result.trim.first && result.trim.wake && trimLines.length >= 2 && result.trim.wakeLine && trimLines.every((l) => MEMORY_LINE_RE.test(l.replace(/^\S+ /, '')));

  // 7. O que acorda a conta na hora e não a deixa esconder: a chave desligada, som tocando, janela aberta
  const wake = {};
  const holds = async (mutate, restore) => {
    const hidden = await hideAgain();
    mutate();
    const now = hinfo(secondId).throttled === false;
    await delay(N + 2000);
    const kept = hinfo(secondId).throttled === false && !hinfo(secondId).trueHidden;
    const reason = hinfo(secondId).keepAwake;
    await restore();
    const again = await hideAgain();
    return { hidden, now, kept, reason, again, ok: hidden && now && kept && again };
  };
  const settings = () => store.get('settings');
  wake.off = await holds(
    () => {
      store.set('settings', { ...settings(), hiddenThrottle: false });
      manager.refreshHiding();
    },
    async () => {
      store.set('settings', { ...settings(), hiddenThrottle: true });
      manager.refreshHiding();
    },
  );
  wake.audible = await holds(
    () => swc.emit('audio-state-changed', { audible: true }),
    async () => swc.emit('audio-state-changed', { audible: false }),
  );
  let child = null;
  wake.popup = await holds(
    () => {
      sJs(`!!window.open('about:blank', '_blank', 'width=320,height=240')`);
    },
    async () => {
      child = BrowserWindow.getAllWindows().find((w) => w !== win && w.webContents !== callPopup.webContents() && manager.idOf(w.webContents) === secondId);
      if (child) child.close();
      await delay(300);
    },
  );
  // o window.open é assíncrono: o "acordou na hora" da janela se mede pelo motivo, não no mesmo tique
  wake.popup.now = wake.popup.reason === 'janela';
  wake.popup.closed = !!child;
  wake.popup.ok = wake.popup.hidden && wake.popup.now && wake.popup.kept && wake.popup.again && wake.popup.closed;
  result.wake = wake;
  result.checks.trueHideWake = wake.off.ok && wake.off.reason === 'desligado' && wake.audible.ok && wake.audible.reason === 'som' && wake.popup.ok;

  // 8. Ligação atendida que continua na página, sem janela própria (o mini player do WhatsApp) e sem som (a outra ponta
  // calada: o Chromium desliga o "audible" ~2 s depois): fora da tela, a conta fica acordada; terminada, volta a esconder
  const inCall = { hiddenBefore: await hideAgain(), atRest: hinfo(secondId).inCall === false };
  // os data-testid "voip-" que a página de verdade tem fora de ligação (só os nomes: informação para conferir a regra)
  inCall.pageVoip = await sJs(`[...document.querySelectorAll('[data-testid^="voip-"]')].slice(0, 12).map((e) => { const r = e.getBoundingClientRect(); return e.getAttribute('data-testid') + (r.width > 0 && r.height > 0 ? '' : ' (sem tamanho)'); })`);
  // Mini player como o falso de cima; Aceitar troca para a ligação em curso (cabeçalho com o estado e Desligar), que fica
  await sJs(`(() => { const d = document.createElement('div'); d.id = 'palette-fake-ongoing'; d.innerHTML = '<div data-testid="voip-call-header"><span data-testid="voip-call-header-name">Fulano</span><span data-testid="voip-call-participant-info-call-state-text">Ligação de voz recebida</span></div><button data-testid="voip-accept-call-button" aria-label="Aceitar">Aceitar</button><button data-testid="voip-reject-call-button" aria-label="Recusar">Recusar</button>'; d.querySelector('[data-testid="voip-accept-call-button"]').addEventListener('click', () => { window.__fakeOngoingAccepted = (window.__fakeOngoingAccepted || 0) + 1; setTimeout(() => { d.querySelectorAll('button').forEach((b) => b.remove()); d.querySelector('[data-testid="voip-call-participant-info-call-state-text"]').textContent = '0:05'; const end = document.createElement('button'); end.setAttribute('data-testid', 'voip-end-call-button'); end.setAttribute('aria-label', 'Desligar'); end.textContent = 'Desligar'; d.appendChild(end); }, 150); }); document.body.appendChild(d); return true; })()`);
  inCall.ringing = await waitFor(() => !!entry.ringing, 6000);
  inCall.popupVisible = callPopup.isVisible();
  if (popupClick && callPopup.isVisible()) await popupClick('#accept').catch(() => {});
  await waitFor(() => !entry.ringing && manager.activeId === secondId, 5000);
  await delay(500);
  inCall.accepted = Number(await sJs('window.__fakeOngoingAccepted || 0')) === 1;
  inCall.switched = manager.activeId === secondId;
  inCall.uiAfterAccept = await sJs(`!!document.querySelector('#palette-fake-ongoing [data-testid="voip-end-call-button"]') && !document.querySelector('#palette-fake-ongoing [data-testid="voip-accept-call-button"]')`);
  // a pessoa vai para outra conta durante a ligação; ninguém fala
  manager.select(first);
  inCall.audible = !!entry.audible;
  const awayAt = Date.now();
  await delay(N + 2000);
  inCall.during = { ...hinfo(secondId), awayMs: Date.now() - awayAt };
  // a ligação termina: a interface some e a conta volta a esconder
  await sJs(`(document.getElementById('palette-fake-ongoing') || { remove() {} }).remove(); true`);
  inCall.again = await hideAgain();
  inCall.after = hinfo(secondId);
  const callLines = logSince().split('\n').filter((l) => l.includes(`ligação em curso ${tag} `));
  inCall.logged = callLines.some((l) => / sim$/.test(l)) && callLines.some((l) => / não$/.test(l));
  inCall.ok = inCall.hiddenBefore && inCall.atRest && inCall.ringing && inCall.accepted && inCall.switched && inCall.uiAfterAccept && !inCall.audible && inCall.during.trueHidden === false && inCall.during.throttled === false && inCall.during.keepAwake === 'ligacao' && inCall.during.inCall === true && inCall.again && inCall.after.inCall === false && inCall.logged;
  result.inCall = inCall;
  result.checks.trueHideInCall = inCall.ok;
  return result;
}

async function smokeStuck({ result, first, delay }) {
  const logFile = path.join(app.getPath('userData'), 'calls.log');
  const logFrom = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8').length : 0;
  const logSince = () => (fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8').slice(logFrom) : '');
  const waitFor = async (test, timeout) => {
    const until = Date.now() + timeout;
    while (Date.now() < until && !test()) await delay(300);
    return test();
  };
  const acc = manager.add({ name: 'Presa', color: ACCOUNT_COLORS[4], service: 'whatsapp' });
  const entry = manager.entries.get(acc.id);
  const ses = entry.view.webContents.session;
  let blocked = true;
  ses.webRequest.onBeforeRequest({ urls: ['*://static.whatsapp.net/*'] }, (details, callback) => callback({ cancel: blocked && details.resourceType === 'script' }));
  try {
    result.stuckDetected = await waitFor(() => entry.bootState === 'nunca montou', 30000);
    result.stateWhileBlocked = entry.bootState;
    blocked = false; // a rede volta
    result.recovered = await waitFor(() => entry.bootState === 'entrar' || entry.bootState === 'pronto', 90000);
    result.stateAfter = entry.bootState;
    const log = logSince();
    result.logged = { neverMounted: /inicialização conta="Presa" nunca montou/.test(log), reloaded: /conta presa carregando conta="Presa".*tentativa 1/.test(log) };
    // Saúde (com timeout no capturePage) e empurrão de 1 px na view da tela
    await healthReport('smoke');
    await delay(400); // o calls.log é gravado com appendFile assíncrono
    const health = logSince().split('\n').find((line) => line.includes('saúde (smoke) conta="Presa"')) || '';
    result.health = { logged: /ativa=true inicialização=(entrar|pronto)/.test(health), blank: (/emBranco=(.*)$/.exec(health) || [])[1] || null };
    const before = entry.view.getBounds();
    manager.nudgeView(entry);
    const during = entry.view.getBounds();
    await delay(200);
    const after = entry.view.getBounds();
    result.nudge = { shrank: during.width === before.width - 1, restored: after.width === before.width && after.height === before.height };
  } finally {
    ses.webRequest.onBeforeRequest(null);
    await manager.remove(acc.id);
    manager.select(first);
  }
}

/** Duas contas em Trabalho e uma em Pessoal: a pasta volta na segunda, não na primeira da ordem (1.10). */
async function smokeFolderBack({ result, first, shellJs, delay }) {
  const { checks } = result;
  const open = async (folder) => {
    await shellJs(`document.querySelector('.fold[data-folder="${folder}"]').click(); true`);
    await delay(500);
    return (manager.find(manager.activeId) || {}).name || null;
  };
  const before = { folders: folderList(), folder: manager.find(first).folder || null };
  const added = [];
  try {
    setFolders([{ id: 'trabalho', name: 'Trabalho', icon: 'briefcase' }, { id: 'pessoal', name: 'Pessoal', icon: 'home' }]);
    manager.update(first, { folder: 'pessoal' });
    for (const name of ['Pasta 1', 'Pasta 2']) added.push(manager.add({ name, color: ACCOUNT_COLORS[3], service: 'whatsapp', folder: 'trabalho' }));
    const [one, two] = added;
    manager.select(two.id);
    await delay(300);
    result.home = await open('pessoal');
    result.work = await open('trabalho');
    checks.folderBackLast = manager.activeId === two.id && result.home === manager.find(first).name;
    result.rail = await shellJs(`(document.querySelector('#accounts .acc.active') || { dataset: {} }).dataset.id || null`);
    checks.folderBackShown = result.rail === two.id && manager.entries.get(two.id).view.getVisible() && !manager.entries.get(one.id).view.getVisible();
    store.flush();
    result.saved = JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'palette.json'), 'utf8')).folderAccounts;
    checks.folderBackSaved = !!result.saved && result.saved.trabalho === two.id && result.saved.pessoal === first;
    // A última foi removida enquanto a outra pasta estava aberta: a pasta abre a primeira, como antes
    await open('pessoal');
    await manager.remove(two.id);
    result.gone = await open('trabalho');
    checks.folderBackGone = manager.activeId === one.id;
  } finally {
    for (const { id } of added) if (manager.find(id)) await manager.remove(id);
    setFolders(before.folders);
    manager.update(first, { folder: before.folder });
    setActiveFolder(null);
    manager.select(first);
    await delay(300);
  }
}

async function smokeTelegram({ result, first, shellJs, delay, shot }) {
  const tg = manager.add({ name: 'Telegram teste', color: ACCOUNT_COLORS[2], service: 'telegram' });
  const entry = manager.entries.get(tg.id);
  const tgWc = entry.view.webContents;
  const tgJs = (code) => tgWc.executeJavaScript(code, true).catch((e) => `erro: ${e.message}`);
  const railJs = (code) => shellJs(`(() => { const b = document.querySelector('.acc[data-id="${tg.id}"]'); return ${code}; })()`);
  await new Promise((resolve) => {
    if (entry.loaded) return resolve();
    tgWc.once('did-finish-load', resolve);
    setTimeout(resolve, 30000);
  });
  // Tela de entrada do Web K (QR); o checkLogin do preload roda aos 2,5 s e a cada 5 s
  const until = Date.now() + 30000;
  while (Date.now() < until && (await tgJs(`!!document.getElementById('auth-pages')`)) !== true) await delay(500);
  await delay(6000);
  // O QR é um canvas desenhado depois de falar com os servidores do Telegram: aparecer prova que dá para entrar
  const qrUntil = Date.now() + 30000;
  while (Date.now() < qrUntil && (await tgJs(`!!document.querySelector('#auth-pages canvas')`)) !== true) await delay(500);
  result.qrShown = (await tgJs(`!!document.querySelector('#auth-pages canvas')`)) === true;
  result.load = {
    url: tgWc.getURL(),
    ownPartition: tgWc.session === session.fromPartition(`persist:tg-${tg.id}`),
    service: manager.serviceOf(tg.id),
    railMark: await railJs(`!!b && !b.querySelector('.svc').hidden`),
  };
  result.page = await tgJs(`({ patched: !!window.__palettePatched, pushManager: 'PushManager' in window, notification: typeof Notification === 'function' ? Notification.name : null, permission: Notification.permission, authPages: !!document.getElementById('auth-pages'), title: document.title, badgeNative: /native code/.test(String(navigator.setAppBadge)) })`);
  result.loginState = entry.loggedIn;
  result.railWarn = await railJs(`!!b && b.classList.contains('warn-state')`);
  await shot('telegram.png', tgWc);
  await shot('telegram-rail.png', win.webContents);
  // Não lidas: vêm do setAppBadge da página; o badge do app continua sendo o total do Palette, e o título não conta
  await tgJs(`navigator.setAppBadge(4).then(() => true)`);
  await delay(600);
  result.badge = { unread: entry.unread, total: manager.totalUnread(), appBadge: isMac ? app.getBadgeCount() : null, rail: await railJs(`(b.querySelector('.badge') || {}).textContent || null`) };
  await tgJs(`document.title = '(9) Telegram'; true`);
  await delay(700);
  result.titleIgnored = entry.unread === 4;
  await tgJs(`navigator.setAppBadge(0).then(() => true)`);
  await delay(400);
  result.badgeCleared = entry.unread === 0;
  // Notificação da página com o nome da conta (no Linux; no Mac o Electron de desenvolvimento pediria permissão)
  if (process.platform === 'linux') {
    const logFile = path.join(app.getPath('userData'), 'calls.log');
    const before = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8').length : 0;
    result.notificationTitle = await tgJs(`(() => { const n = new Notification('Fulano', { body: 'oi', silent: true }); setTimeout(() => n.close(), 500); return n.title; })()`);
    await delay(700);
    result.notificationLogged = (fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8').slice(before) : '').includes('conta="Telegram teste"');
  }
  // window.open sem clique (mini app/jogo de terceiro) é bloqueado; com clique de verdade, "abrir em nova aba" do
  // Telegram (mesma origem) carrega na própria view, sem segunda janela na mesma sessão
  win.focus();
  await delay(300);
  const windowsBefore = BrowserWindow.getAllWindows().length;
  await tgJs(`(window.open('https://web.telegram.org/k/#@durov', '_blank'), true)`);
  await delay(800);
  result.openWithoutGesture = { blocked: !tgWc.getURL().includes('#@durov'), url: tgWc.getURL() };
  for (const type of ['mouseDown', 'mouseUp']) tgWc.sendInputEvent({ type, x: 8, y: 8, button: 'left', clickCount: 1 });
  await delay(100);
  await tgJs(`(window.open('https://web.telegram.org/k/#@telegram', '_blank'), true)`);
  await delay(1500);
  result.sameOriginOpen = { newWindows: BrowserWindow.getAllWindows().length - windowsBefore, url: tgWc.getURL() };
  // Link tg:// do sistema: abre na conta de Telegram pela rota #?tgaddr= do Web K (sem login, o K guarda para depois)
  manager.select(first);
  await delay(200);
  handleTelegramLink('tg://resolve?domain=telegram');
  await delay(1500);
  result.tgLink = { switched: manager.activeId === tg.id, url: tgWc.getURL().includes('#?tgaddr=tg%3A%2F%2Fresolve%3Fdomain%3Dtelegram') };
  handleTelegramLink('tg://addstickers?set=Animals');
  await delay(1200);
  result.tgLink.stickersAsTme = tgWc.getURL().includes(encodeURIComponent('https://t.me/addstickers/Animals'));
  // Ligação recebida com a conta fora da tela, no popup do Web K (classes reais): anel, janelinha com "Telegram",
  // Atender clica o botão verde e traz a conta; o toque não recomeça enquanto o popup some
  manager.select(first);
  await delay(300);
  await tgJs(`(() => { const p = document.createElement('div'); p.id = 'palette-fake-tgcall'; p.className = 'popup popup-call no-overlay active'; p.innerHTML = '<div class="popup-container z-depth-1 call night two-button-rows" role="dialog"><div class="call-title" data-popup-title>Beltrano</div><div class="call-description" role="status">is calling you...</div><div class="call-button-container"><button class="call-button call-button-red">Decline</button></div><div class="call-button-container"><button class="call-button call-button-green">Accept</button></div></div>'; const box = p.firstChild; p.querySelector('.call-button-green').addEventListener('click', (e) => { window.__tgAccepted = (window.__tgAccepted || 0) + 1; const b = e.currentTarget; setTimeout(() => { box.classList.remove('two-button-rows'); b.disabled = true; }, 150); setTimeout(() => p.remove(), 2500); }); document.body.appendChild(p); return true; })()`);
  await delay(1800);
  result.call = { ringing: entry.ringing, popupVisible: callPopup.isVisible(), railRinging: await railJs(`b.classList.contains('ringing')`), markHiddenWhileRinging: await railJs(`b.querySelector('.svc').hidden`) };
  const popupWc = callPopup.webContents();
  result.call.popupText = popupWc ? await popupWc.executeJavaScript(`[document.getElementById('title').textContent, document.getElementById('who').textContent, document.getElementById('account').textContent].join(' | ')`).catch((e) => `erro: ${e.message}`) : null;
  if (popupWc) await popupWc.executeJavaScript(`document.getElementById('accept').click(); true`).catch(() => {});
  let rangAgain = false;
  for (let t = 0; t < 3500; t += 500) {
    await delay(500);
    if (entry.ringing) rangAgain = true;
  }
  Object.assign(result.call, { accepted: (await tgJs('window.__tgAccepted')) === 1, switched: manager.activeId === tg.id, rangAgain, popupHidden: !callPopup.isVisible() });
  // Ligação em curso (1.7, achados main-1 e delta-app-1): atendida, o popup do K continua na página (sem os botões de
  // tocar) e o Telegram nunca abre janela; com a conta fora da tela e sem som (a outra ponta calada), ela continua
  // acordada depois do prazo + 2 s (motivo ligacao), também com o popup fechado no X e a ligação seguindo (só
  // body.is-calling), e volta a esconder quando a ligação termina
  {
    const N = manager.hideTiming.hideAfter;
    const hinfo = () => manager.hideInfo(tg.id) || {};
    const waitFor = async (test, ms) => {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        if (test()) return true;
        await delay(200);
      }
      return !!test();
    };
    const inCall = {};
    // o popup da ligação de cima já saiu e a trava do Atender (4,5 s sem o botão) soltou: senão a ligação nova não toca
    await delay(2500);
    await waitFor(() => !hinfo().inCall, 6000);
    manager.select(first);
    await delay(300);
    inCall.atRest = hinfo().inCall === false;
    await tgJs(`(() => { const p = document.createElement('div'); p.id = 'palette-fake-tgongoing'; p.className = 'popup popup-call no-overlay active'; p.innerHTML = '<div class="popup-container z-depth-1 call night two-button-rows" role="dialog"><div class="call-title" data-popup-title>Beltrano</div><div class="call-description" role="status">is calling you...</div><div class="call-button-container"><button class="call-button call-button-red">Decline</button></div><div class="call-button-container"><button class="call-button call-button-green">Accept</button></div></div>'; const box = p.firstChild; p.querySelector('.call-button-green').addEventListener('click', (e) => { window.__tgOngoingAccepted = (window.__tgOngoingAccepted || 0) + 1; const b = e.currentTarget; setTimeout(() => { box.classList.remove('two-button-rows'); b.disabled = true; p.querySelector('.call-description').textContent = '00:05'; }, 150); }); document.body.appendChild(p); return true; })()`);
    inCall.ringing = await waitFor(() => !!entry.ringing, 6000);
    const pwc = callPopup.webContents();
    if (pwc && callPopup.isVisible()) await pwc.executeJavaScript(`document.getElementById('accept').click(); true`).catch(() => {});
    await waitFor(() => !entry.ringing && manager.activeId === tg.id, 5000);
    await delay(500);
    inCall.accepted = (await tgJs('window.__tgOngoingAccepted || 0')) === 1;
    inCall.popupStays = (await tgJs(`!!document.querySelector('#palette-fake-tgongoing.popup-call') && !document.querySelector('#palette-fake-tgongoing .two-button-rows')`)) === true;
    manager.select(first);
    inCall.audible = !!entry.audible;
    await delay(N + 2000);
    inCall.during = hinfo();
    // 2ª fase (achado delta-app-1): a pessoa fecha o popup no X e a ligação segue — no Web K o fechar não desliga, e a
    // faixa do topo deixa body.is-calling até a ligação terminar. A conta continua acordada depois do prazo + 2 s e
    // volta a esconder quando a classe sai (a ligação terminou). Popup e classe trocam no mesmo passo, como no K
    inCall.closedPopup = { swapped: (await tgJs(`(() => { (document.getElementById('palette-fake-tgongoing') || { remove() {} }).remove(); document.body.classList.add('is-calling'); return !document.querySelector('.popup-call') && document.body.classList.contains('is-calling'); })()`)) === true };
    await delay(N + 2000);
    Object.assign(inCall.closedPopup, hinfo());
    await tgJs(`document.body.classList.remove('is-calling'); true`);
    inCall.again = await waitFor(() => hinfo().trueHidden, N + 15000);
    inCall.after = hinfo();
    const closed = inCall.closedPopup;
    inCall.closedPopup.ok = closed.swapped && closed.trueHidden === false && closed.throttled === false && closed.keepAwake === 'ligacao' && closed.inCall === true;
    inCall.ok = inCall.atRest && inCall.ringing && inCall.accepted && inCall.popupStays && !inCall.audible && inCall.during.trueHidden === false && inCall.during.throttled === false && inCall.during.keepAwake === 'ligacao' && inCall.during.inCall === true && inCall.closedPopup.ok && inCall.again && inCall.after.inCall === false;
    result.inCall = inCall;
  }
  // Carga fora da tela (1.7.2) com o Web K de verdade: sem quadros ele não monta nem a tela de entrada (a conta ficava
  // carregando até ser aberta). Recarregada já escondida de verdade, chega ao QR sem a view aparecer nenhuma vez
  {
    const boot = { ok: false };
    result.bootHidden = boot;
    const until = async (test, ms) => {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        if (await test()) return true;
        await delay(250);
      }
      return !!(await test());
    };
    manager.select(first);
    boot.hiddenBefore = await until(() => (manager.hideInfo(tg.id) || {}).trueHidden === true, manager.hideTiming.hideAfter + 15000);
    boot.everVisible = entry.view.getVisible();
    manager.autoReload(tg.id); // a recarga do vigia
    boot.reloaded = await until(() => !entry.booted, 5000); // sem a recarga, a página velha passaria em tudo
    const t0 = Date.now();
    boot.settled = await until(async () => {
      if (entry.view.getVisible()) boot.everVisible = true;
      // booted vem do checkLogin (2,5 s) e o bootState do checkBoot (a cada 5 s): espera os dois
      return entry.booted && entry.bootState === 'entrar' && (await tgJs(`!!document.querySelector('#auth-pages canvas')`)) === true;
    }, 30000);
    boot.ms = Date.now() - t0;
    boot.state = entry.bootState;
    boot.hiddenAgain = await until(() => (manager.hideInfo(tg.id) || {}).trueHidden === true, manager.hideTiming.hideAfter + 15000);
    boot.ok = boot.hiddenBefore && boot.reloaded && boot.settled && boot.state === 'entrar' && !boot.everVisible && boot.hiddenAgain;
  }
  // Remover apaga a conta e a sessão do Telegram
  await manager.remove(tg.id);
  await delay(300);
  result.removed = !manager.find(tg.id) && !manager.entries.has(tg.id);
  manager.select(first);
  // Sem conta de Telegram: o link abre o formulário de nova conta já em Telegram (e fica guardado para ela)
  // (com o formulário de nova conta já aberto em WhatsApp: ele tem de trocar para Telegram e levar o token do link)
  await shellJs(`openModal({ type: 'account' }); true`);
  await delay(300);
  handleTelegramLink('tg://resolve?domain=telegram');
  await delay(600);
  result.tgLinkNoAccount = await shellJs(`(() => ({ modal: modal && modal.type, telegramChosen: [...document.querySelectorAll('#content .chip.on')].some((c) => c.textContent === 'Telegram'), token: modal && modal.linkToken }))()`);
  result.tgLinkNoAccount.pending = !!pendingTelegramLink;
  result.tgLinkNoAccount.tokenOk = !!pendingTelegramLink && result.tgLinkNoAccount.token === pendingTelegramLink.token;
  delete result.tgLinkNoAccount.token;
  pendingTelegramLink = null;
  await shellJs(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`);
  await delay(300);
}

async function smokeOutlook({ result, first, shellJs, delay, shot }) {
  const ol = manager.add({ name: 'Outlook teste', color: ACCOUNT_COLORS[1], service: 'outlook' });
  const entry = manager.entries.get(ol.id);
  const olWc = entry.view.webContents;
  const olJs = (code) => olWc.executeJavaScript(code, true).catch((e) => `erro: ${e.message}`);
  // Entrada única: outlook.office.com/mail/ → outlook.cloud.microsoft → login unificado da Microsoft (pessoal e trabalho)
  const until = Date.now() + 40000;
  while (Date.now() < until && !/login\.(microsoftonline|live)\.com/.test(olWc.getURL())) await delay(500);
  await delay(5000);
  result.load = { host: (() => { try { return new URL(olWc.getURL()).host; } catch { return olWc.getURL(); } })(), ownPartition: olWc.session === session.fromPartition(`persist:ol-${ol.id}`), service: manager.serviceOf(ol.id) };
  result.page = await olJs(`({ patched: !!window.__palettePatched, pushManager: 'PushManager' in window, emailField: !!document.querySelector('input[type=email], input[name=loginfmt]'), title: document.title })`);
  result.loginState = entry.loggedIn;
  result.bootState = entry.bootState;
  result.railMark = await shellJs(`(() => { const s = document.querySelector('.acc[data-id="${ol.id}"] > .svc'); return !!s && !s.hidden && s.classList.contains('svc-outlook'); })()`);
  await shot('outlook.png', olWc);
  // E-mail novo: setAppBadge() sem número vira o ponto na barra, conta 1 no total e gera o aviso do Palette (só no Linux:
  // no Mac o Electron de desenvolvimento pediria permissão de notificação; lá o aviso fica calado pelo silenciar)
  if (isMac) manager.update(ol.id, { muted: true });
  else manager.select(first);
  const logFile = path.join(app.getPath('userData'), 'calls.log');
  const logFrom = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8').length : 0;
  await olJs(`navigator.setAppBadge().then(() => true)`);
  await delay(800);
  result.dot = {
    entryDot: !!entry.dot,
    total: manager.totalUnread(),
    railDot: await shellJs(`(() => { const b = document.querySelector('.acc[data-id="${ol.id}"] .badge'); return !!b && !b.hidden && b.classList.contains('dot'); })()`),
    notified: isMac ? null : (fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8').slice(logFrom) : '').includes('e-mail novo conta="Outlook teste"'),
  };
  if (isMac) manager.update(ol.id, { muted: false });
  manager.select(ol.id);
  await olJs(`navigator.clearAppBadge().then(() => true)`);
  await delay(400);
  result.dotCleared = !entry.dot && manager.totalUnread() === 0;
  // Janela do próprio Outlook (escrever/ler em nova janela abre about:blank?…): vira janela do Palette na mesma sessão
  // (sem clique real: bloqueada, como anúncio/suplemento; com clique: abre)
  const before = BrowserWindow.getAllWindows().length;
  await olJs(`(window.open('about:blank?unfiltered', '_blank', 'width=600,height=500'), true)`);
  await delay(800);
  result.popupWithoutGesture = { blocked: BrowserWindow.getAllWindows().length === before };
  for (const type of ['mouseDown', 'mouseUp']) olWc.sendInputEvent({ type, x: 8, y: 8, button: 'left', clickCount: 1 });
  await delay(100);
  await olJs(`(window.open('about:blank?unfiltered', '_blank', 'width=600,height=500'), true)`);
  await delay(1200);
  const popups = BrowserWindow.getAllWindows().filter((w) => w !== win && w.webContents !== (callPopup.webContents() || {}));
  result.popup = { opened: BrowserWindow.getAllWindows().length > before, title: popups[0] ? popups[0].getTitle() : null, sameSession: popups[0] ? popups[0].webContents.session === olWc.session : null };
  for (const w of popups) w.close();
  await delay(300);
  await manager.remove(ol.id);
  await delay(300);
  result.removed = !manager.find(ol.id);
  manager.select(first);
}

// ---------- atualização automática (GitHub Releases, como no Vincii Canvas) ----------
// Windows e Linux (AppImage e .deb) baixam e aplicam sozinhos; no macOS sem assinatura Apple o Squirrel
// não consegue trocar o app, então só avisamos e abrimos a página de download. Dormente em dev e nos
// builds do scripts/package-mac.sh (sem app-update.yml — só o electron-builder o gera). Verifica 8 s
// depois de abrir, a cada hora e quando a janela volta ao foco (no máximo a cada 30 min). O estado vai
// para Configurações › Sobre ("Verificar agora" / "Reiniciar e atualizar") e tudo fica em
// userData/updater.log. Diagnóstico fora do app: npm run check-update.

const UPDATE_CHECK_INTERVAL = 60 * 60 * 1000;
const UPDATE_FOCUS_THROTTLE = 30 * 60 * 1000;
const updateState = { status: 'unsupported', version: null, percent: 0, message: '', checkedAt: null, since: 0 };
let autoUpdater = null;
let lastUpdateCheck = 0;
let notifiedVersion = null; // macOS: versão já avisada por notificação nesta sessão
let manualUpdateCheck = false; // botão "Verificar" nas configurações: avisa mesmo se a versão já foi oferecida
let updateWatchdog = null;

function logUpdate(...parts) {
  const line = `${new Date().toISOString()} ${parts.map((p) => (typeof p === 'string' ? p : JSON.stringify(p))).join(' ')}`;
  console.log('[updater]', line);
  try {
    fs.appendFileSync(path.join(app.getPath('userData'), 'updater.log'), `${line}\n`);
  } catch {}
}

function setUpdateState(patch) {
  if (patch.status && patch.status !== updateState.status) updateState.since = Date.now();
  Object.assign(updateState, patch);
  // Vigia: verificação ou download que não andam viram erro (e liberam o botão) em vez de ficar "Verificando…" para sempre
  clearTimeout(updateWatchdog);
  if (updateState.status === 'checking') updateWatchdog = setTimeout(() => setUpdateState({ status: 'error', message: 'a verificação não respondeu em 90 s' }), 90000);
  if (updateState.status === 'downloading') updateWatchdog = setTimeout(() => setUpdateState({ status: 'error', message: 'o download parou' }), 3 * 60 * 1000);
  sendState();
}

const windowVisible = () => !!win && !win.isDestroyed() && win.isVisible();
const userActive = () => powerMonitor.getSystemIdleState(60) === 'active';

// Chamada recebida: sinal do preload (UI/título/Notification da página, vindo da view ou do pop-out) ou do
// título da aba visto pelo main. Não roubamos o foco nem duplicamos a notificação do próprio WhatsApp: a
// janelinha no canto (quando a conta não está na tela em foco), o anel na barra, flash/dock e, se a opção
// estiver ligada, a troca para a conta.
function onIncomingCall(id, text, sender) {
  const account = manager.find(id);
  if (!account) return;
  const detail = String(text || '').slice(0, 120);
  const entry = manager.entries.get(id);
  const already = !!(entry && entry.ringing);
  manager.setRinging(id, detail, sender);
  logCall(`toque ${already ? 'atualizado' : 'início'} conta="${account.name}" texto="${detail}" origem=${sender ? (entry && entry.view.webContents === sender ? 'view' : 'pop-out') : 'título'}`);
  const viewing = manager.activeId === id && !manager.modalOpen && !!win && !win.isDestroyed() && win.isVisible() && win.isFocused();
  if (!viewing) {
    const snap = manager.state().accounts.find((a) => a.id === id) || account;
    callPopup.show({ id, service: SERVICES[manager.serviceOf(id)].name, name: account.name, color: account.color, image: snap.avatar === 'image' ? snap.image : snap.avatar === 'photo' ? snap.photo : null, text: detail });
  }
  if (already) return;
  if (store.get('settings').switchOnCall !== false && manager.activeId !== id) manager.select(id);
  if (win && !win.isDestroyed() && win.isVisible() && !win.isFocused()) win.flashFrame(true);
  if (isMac && (!win || !win.isFocused())) app.dock.bounce('informational');
}

// ---------- saúde das contas (diagnóstico do "cinza ao acordar") ----------

let systemSuspended = false;
let hiddenAt = 0;
let wakeTrimTimer = null;
function onPowerEvent(name) {
  logCall(`sistema: ${{ suspend: 'dormiu', resume: 'acordou', 'lock-screen': 'tela bloqueada', 'unlock-screen': 'tela desbloqueada' }[name] || name}`);
  if (name === 'suspend') systemSuspended = true;
  if (name === 'resume') systemSuspended = false;
  // Acordou ou desbloqueou: as conexões IMAP de antes do sono costumam estar mortas sem o servidor ter avisado
  if ((name === 'resume' || name === 'unlock-screen') && mail) mail.reconnectAll(name === 'resume' ? 'acordou' : 'tela desbloqueada');
  if (name === 'resume' || name === 'unlock-screen') scheduleWakeMemoryLog(name === 'resume' ? 'acordou' : 'desbloqueou');
  // Acordou: 60 s depois, as contas escondidas de verdade liberam a memória (a noite costuma juntar muito na página)
  if (name === 'resume' && manager) {
    clearTimeout(wakeTrimTimer);
    wakeTrimTimer = setTimeout(() => manager && manager.trimAfterWake(), manager.hideTiming.wake);
  }
  if (name === 'unlock-screen') {
    // A tela volta: a conta na tela ganha uma superfície nova (caso tenha ficado sem repintar durante o sono)
    setTimeout(() => manager && manager.nudgeView(), 1500);
    scheduleHealthReport('desbloqueou');
  } else if (name === 'resume') scheduleHealthReport('acordou');
}

let healthTimer = null;
function scheduleHealthReport(reason) {
  clearTimeout(healthTimer);
  healthTimer = setTimeout(() => healthReport(reason).catch((e) => logCall(`saúde (${reason}): erro ${e.message}`)), 4000);
}

/** capturePage não tem timeout no Electron: com a view sem quadro ele fica pendurado — isso também é diagnóstico. */
const withTimeout = (promise, ms) => Promise.race([promise, new Promise((resolve) => setTimeout(() => resolve('TIMEOUT'), ms))]);

/** Imagem praticamente de uma cor só = a view não está desenhando nada (o que o usuário vê é o fundo cinza). */
function looksBlank(image) {
  if (!image || image.isEmpty()) return true;
  const small = image.resize({ width: 48 });
  const bitmap = small.toBitmap();
  if (!bitmap.length) return true;
  let min = 255;
  let max = 0;
  for (let i = 0; i < bitmap.length; i += 4) {
    const v = (bitmap[i] + bitmap[i + 1] + bitmap[i + 2]) / 3;
    if (v < min) min = v;
    if (v > max) max = v;
  }
  return max - min < 6;
}

/** Uma linha por conta no calls.log: carregada, estado, carregando agora e, para a da tela, se ela está em branco. */
async function healthReport(reason) {
  if (!manager || !win || win.isDestroyed()) return;
  const visible = windowVisible();
  const [cw, ch] = win.getContentSize();
  await Promise.all(
    manager.accounts.map(async (account) => {
      const entry = manager.entries.get(account.id);
      if (!entry || entry.view.webContents.isDestroyed()) return;
      const wc = entry.view.webContents;
      const active = account.id === manager.activeId;
      const b = entry.view.getBounds();
      let blank = '-';
      if (active && visible && !manager.modalOpen) {
        const shot = await withTimeout(wc.capturePage().then((image) => (looksBlank(image) ? 'SIM' : 'não'), (e) => `erro ${e.message}`), 2500);
        blank = shot === 'TIMEOUT' ? 'TIMEOUT (sem quadro)' : shot;
      }
      const since = entry.navStartedAt ? Math.round((Date.now() - entry.navStartedAt) / 1000) : '?';
      logCall(`saúde (${reason}) conta="${account.name}" ativa=${active} inicialização=${entry.bootState || '?'} estado=${entry.loggedIn === true ? 'logada' : entry.loggedIn === false ? 'precisa entrar' : 'carregando'} carregada=${!!entry.loaded} carregandoAgora=${wc.isLoading()} desdeCarga=${since}s viewVisível=${entry.view.getVisible()} bounds=${b.width}x${b.height}/${cw}x${ch} modal=${manager.modalOpen} emBranco=${blank}`);
    }),
  );
}

// ---------- memória (1.7): uma linha "memória:" no calls.log ----------
// Só números, a posição da conta na barra (wa#1, tg#3…) e códigos — nunca nome de conta (src/main/memory.js monta e o
// smoke confere). A 1ª 5 min depois de abrir (o WhatsApp já carregou), depois a cada 30 min, e uma 60 s depois de
// acordar ou desbloquear (a de acordar e a de desbloquear juntas viram uma). PALETTE_MEM_LOG_MS (só no smoke) encurta.
const MEM_TEST_MS = SMOKE_DIR ? Number(process.env.PALETTE_MEM_LOG_MS) || 0 : 0;
const MEM_FIRST_MS = MEM_TEST_MS || 5 * 60 * 1000;
const MEM_EVERY_MS = MEM_TEST_MS || 30 * 60 * 1000;
const MEM_WAKE_MS = MEM_TEST_MS || 60 * 1000;
const startedAt = Date.now();
let memLastLineAt = 0;
let memBusy = null;
let memWakeTimer = null;

function startMemoryLog() {
  setTimeout(() => {
    logMemory('inicio');
    setInterval(() => logMemory('intervalo'), MEM_EVERY_MS);
  }, MEM_FIRST_MS);
}

function scheduleWakeMemoryLog(reason) {
  clearTimeout(memWakeTimer);
  memWakeTimer = setTimeout(() => logMemory(reason), MEM_WAKE_MS);
}

/** Mede e grava a linha; devolve também os detalhes (o smoke guarda os processos sem conta no smoke.json). */
function logMemory(reason) {
  if (!manager || !win || win.isDestroyed() || systemSuspended) return Promise.resolve(null);
  if (memBusy) return memBusy;
  memBusy = measureMemory(reason)
    .then((result) => {
      logCall(result.line);
      return result;
    })
    .catch((e) => {
      logCall(`memória: erro motivo=${String(reason).replace(/[^a-z0-9-]/g, '')} ${String(e && e.code ? e.code : 'interno').replace(/[^a-z0-9_-]/gi, '').slice(0, 20).toLowerCase()}`);
      return null;
    })
    .finally(() => {
      memBusy = null;
    });
  return memBusy;
}

async function measureMemory(reason) {
  const since = memLastLineAt;
  memLastLineAt = Date.now();
  const [mainInfo, motor, accounts] = await Promise.all([
    process.getProcessMemoryInfo().catch(() => null),
    mail ? mail.memory().catch(() => null) : null,
    manager.memorySnapshot({ since }),
  ]);
  const privates = await privateMemory(accounts.map((a) => a.pid), { metrics: app.getAppMetrics() });
  for (const a of accounts) a.privateKB = privates.has(a.pid) ? privates.get(a.pid) : null;
  // Daqui em diante sem nenhuma espera: processos, quadros e service workers têm de ser do mesmo instante
  const metrics = app.getAppMetrics();
  // Quadros de todas as páginas (ids internos do Chromium): o que sobra nos workers é processo só de worker
  const knownRph = new Set();
  const windowPids = manager.popupProcesses();
  const accountPids = new Set(accounts.map((a) => a.pid).filter(Boolean));
  const popupPids = new Set(windowPids.map((w) => w.pid));
  const shellPid = win.webContents.getOSProcessId();
  for (const wc of allWebContents.getAllWebContents()) {
    if (wc.isDestroyed()) continue;
    try {
      for (const frame of wc.mainFrame.framesInSubtree) knownRph.add(frame.processId);
    } catch {}
    const pid = wc.getOSProcessId();
    if (pid && pid !== shellPid && !accountPids.has(pid) && !popupPids.has(pid)) windowPids.push({ pid, owner: null }); // janelinha de chamada, outras do app
  }
  const workers = manager.serviceWorkerProcesses(knownRph);
  const line = formatMemoryLine({
    reason,
    uptimeMin: (Date.now() - startedAt) / 60000,
    mainKB: mainInfo ? mainInfo.private : null,
    motor,
    metrics,
    shellPid,
    windowPids,
    accounts,
    workers,
    a11y: app.isAccessibilitySupportEnabled(),
    platform: process.platform,
  });
  return { line, metrics, accounts, workers, windowPids, shellPid, motor };
}

// Diagnóstico de chamadas e notificações: userData/calls.log (só eventos e nomes de conta; sem conteúdo de mensagem)
function logCall(message) {
  try {
    const file = path.join(app.getPath('userData'), 'calls.log');
    try {
      if (fs.statSync(file).size > 512 * 1024) fs.renameSync(file, `${file}.1`);
    } catch {}
    fs.appendFile(file, `${new Date().toISOString()} ${message}\n`, () => {});
  } catch {}
}

const liveNotifications = new Set(); // referência até o fim: uma Notification coletada pelo GC perde o clique
function notify(title, body, onClick) {
  if (!Notification.isSupported()) return false;
  const notification = new Notification({ title, body });
  const done = () => liveNotifications.delete(notification);
  notification.on('click', (...args) => {
    done();
    onClick(...args);
  });
  notification.on('failed', done);
  liveNotifications.add(notification);
  setTimeout(done, 60 * 60 * 1000); // no macOS segue clicável na Central de Notificações depois que o banner some
  notification.show();
  return notification; // o e-mail fecha as individuais quando agrupa uma rajada
}

function setupAutoUpdate() {
  if (!app.isPackaged || !fs.existsSync(path.join(process.resourcesPath, 'app-update.yml'))) return;
  try {
    ({ autoUpdater } = require('electron-updater'));
  } catch (e) {
    logUpdate('electron-updater indisponível:', e.message);
    return;
  }
  autoUpdater.autoDownload = !isMac;
  autoUpdater.autoInstallOnAppQuit = !isMac;
  autoUpdater.logger = { info: (m) => logUpdate('info', m), warn: (m) => logUpdate('warn', m), error: (m) => logUpdate('error', m), debug: () => {} };
  updateState.status = 'idle';
  autoUpdater.on('checking-for-update', () => setUpdateState({ status: 'checking', message: '' }));
  autoUpdater.on('update-not-available', (info) => setUpdateState({ status: 'up-to-date', version: info && info.version, checkedAt: Date.now() }));
  autoUpdater.on('update-available', (info) => {
    setUpdateState({ status: isMac ? 'available' : 'downloading', version: info && info.version, percent: 0, checkedAt: Date.now() });
    const version = (info && info.version) || '';
    if (isMac && (manualUpdateCheck || store.get('updateOffered') !== version)) offerDownload();
  });
  autoUpdater.on('download-progress', (progress) => setUpdateState({ status: 'downloading', percent: Math.round((progress && progress.percent) || 0) }));
  autoUpdater.on('update-downloaded', (info) => {
    setUpdateState({ status: 'downloaded', version: (info && info.version) || updateState.version, percent: 100 });
    promptRestart();
  });
  autoUpdater.on('error', (err) => setUpdateState({ status: 'error', message: (err && err.message) || String(err), checkedAt: Date.now() }));
  setTimeout(() => checkForUpdates(), 8000);
  setInterval(() => checkForUpdates(), UPDATE_CHECK_INTERVAL);
}

/** Dispara a verificação; `manual` (botão) repete o aviso se a atualização já estiver baixada. */
function checkForUpdates(manual = false) {
  if (!autoUpdater) return Promise.resolve({ ...updateState });
  if (updateState.status === 'downloaded') {
    if (manual) promptRestart();
    return Promise.resolve({ ...updateState });
  }
  const stale = Date.now() - (updateState.since || 0) > 60000;
  if ((updateState.status === 'checking' || updateState.status === 'downloading') && !(manual && stale)) return Promise.resolve({ ...updateState });
  lastUpdateCheck = Date.now();
  manualUpdateCheck = manual;
  return autoUpdater
    .checkForUpdates()
    .then(() => ({ ...updateState }))
    .catch((e) => {
      setUpdateState({ status: 'error', message: (e && e.message) || String(e), checkedAt: Date.now() });
      return { ...updateState };
    });
}

function maybeCheckForUpdates() {
  if (autoUpdater && Date.now() - lastUpdateCheck > UPDATE_FOCUS_THROTTLE) checkForUpdates();
}

/** macOS: só avisa e leva à página de download. */
async function offerDownload() {
  const version = updateState.version || '';
  // Só conta como oferecida quando o usuário pode ver: com a janela escondida notifica uma vez e o diálogo ainda aparece
  // na primeira verificação com a janela na tela
  if (!windowVisible()) {
    if (notifiedVersion === version) return;
    notifiedVersion = version;
    notify('Nova versão do Palette', `Palette ${version} está disponível. Clique para baixar.`, () => {
      store.set('updateOffered', version);
      shell.openExternal(RELEASES_URL);
    });
    return;
  }
  store.set('updateOffered', version);
  const { response } = await dialog.showMessageBox(win, {
    type: 'info',
    buttons: ['Baixar', 'Depois'],
    defaultId: 0,
    cancelId: 1,
    title: 'Nova versão do Palette',
    message: `Palette ${version} está disponível.`,
    detail: 'Vamos abrir a página de download. Instale por cima da versão atual; as contas continuam vinculadas.',
  });
  if (response === 0) shell.openExternal(RELEASES_URL);
}

/** Windows/Linux: atualização baixada — pergunta se reinicia agora (janela na bandeja: aviso do sistema). */
async function promptRestart() {
  const version = updateState.version || '';
  if (!windowVisible()) {
    notify('Atualização do Palette pronta', `Versão ${version} baixada. Clique para reiniciar e atualizar; ela também entra quando você fechar o app.`, () => installUpdate());
    return;
  }
  const { response } = await dialog.showMessageBox(win, {
    type: 'info',
    buttons: ['Reiniciar e atualizar', 'Depois'],
    defaultId: 0,
    cancelId: 1,
    title: 'Atualização pronta',
    message: `Palette ${version} foi baixado.`,
    detail: 'Reiniciar agora para aplicar? A atualização também entra quando você fechar o app.',
  });
  if (response === 0) installUpdate();
}

function installUpdate() {
  if (!autoUpdater || updateState.status !== 'downloaded') return;
  quitting = true;
  installingUpdate = true; // sem o aviso dos agendados: eles saem quando o Palette novo abrir
  // Se o app continuar aberto, a instalação não aconteceu (senha cancelada, pkexec ausente, AppImage sem permissão…)
  const guard = setTimeout(() => {
    quitting = false;
    installingUpdate = false;
    logUpdate('instalação não concluiu em 10 s');
    setUpdateState({ status: 'error', message: 'a instalação não foi concluída (senha cancelada ou sistema sem suporte); baixe o instalador' });
  }, 10000);
  try {
    autoUpdater.quitAndInstall();
  } catch (e) {
    clearTimeout(guard);
    logUpdate('quitAndInstall falhou:', e.message);
    quitting = false;
    installingUpdate = false;
    setUpdateState({ status: 'error', message: e.message });
  }
}

// ---------- ciclo de vida ----------

function main() {
  // Endurecimento global: nenhum webContents abre janelas novas (links http(s) vão para o navegador) nem anexa <webview>
  app.on('web-contents-created', (_event, contents) => {
    contents.on('will-attach-webview', (event) => event.preventDefault());
    contents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//i.test(url)) shell.openExternal(url);
      return { action: 'deny' };
    });
  });
  app.on('second-instance', (_event, argv) => {
    const url = protocolUrlFromArgv(argv);
    if (url) handleProtocolUrl(url);
    showWindow();
  });
  app.on('open-url', (event, url) => {
    event.preventDefault();
    handleProtocolUrl(url);
  });
  app.on('before-quit', (event) => {
    // E-mails agendados que saem nas próximas 24 h: pergunta antes (antes da saída do e-mail, que fecha as conexões)
    if (quitWarnOpen) {
      quitWarnPassed = true; // pediu para sair de novo com a pergunta na tela: sai
    } else if (!quitWarnPassed) {
      const n = scheduledQuitCount();
      if (n) {
        event.preventDefault();
        askQuitScheduled(n);
        return;
      }
    }
    quitting = true;
  });
  app.on('will-quit', (event) => {
    // E-mail: pede ao motor para fechar as conexões (LOGOUT) e apaga os anexos abertos; espera no máximo 2,5 s.
    // Enquanto isso, todo will-quit recebe a mesma Promise e espera (um 2º ⌘Q, Sair da bandeja ou do Dock não sai antes
    // da limpeza); o app.quit() é encadeado uma vez só e, quando roda, beforeQuit já devolve null: passa direto. Com o
    // sistema desligando não adia nada, nem no meio do LOGOUT: beforeQuit({ now }) limpa na hora e devolve null (adiar
    // o encerramento pode fazer o sistema cancelar o desligamento/logout "porque o Palette não fechou").
    const pendingMail = mail && mail.beforeQuit(systemShutdown ? { now: true } : undefined);
    if (pendingMail && !systemShutdown) {
      event.preventDefault();
      if (!mailQuitChained) {
        mailQuitChained = true;
        pendingMail.finally(() => app.quit());
      }
      return;
    }
    globalShortcut.unregisterAll();
    if (store) store.flush();
  });
  app.on('activate', () => showWindow());
  // Sono e tela bloqueada: deixa rastro no calls.log para cruzar com "o Palette amanheceu cinza"
  for (const name of ['suspend', 'resume', 'lock-screen', 'unlock-screen']) powerMonitor.on(name, () => onPowerEvent(name));
  // Desligar/reiniciar/sair da sessão (Linux e macOS): só marca; sem preventDefault o sistema segue o próprio ritmo
  powerMonitor.on('shutdown', () => {
    systemShutdown = true;
    logCall('sistema: desligando');
  });
  // GPU ou outro processo auxiliar caiu: deixa rastro (tela da conta congelada/preta costuma vir daí)
  app.on('child-process-gone', (_event, details) => {
    if (details) logCall(`processo ${details.type} ${details.reason === 'clean-exit' ? 'saiu' : 'caiu'} motivo=${details.reason} código=${details.exitCode}`);
  });
  app.on('window-all-closed', () => {
    if (!isMac) app.quit();
  });

  app.whenReady().then(async () => {
    // SIGTERM (Linux: sair da sessão sem desligar, kill; macOS: kill): sai sem o aviso dos agendados, como no
    // desligamento. Registrado depois do ready: antes, o tratador do Electron (que só chama o quit) ficaria por cima
    if (process.platform !== 'win32') {
      process.on('SIGTERM', () => {
        // Só o aviso dos agendados fica de fora (como no desligamento); o LOGOUT do e-mail (até 2,5 s) continua, como na
        // 1.5.1 — quem desliga de verdade manda o 'shutdown' do powerMonitor, que marca systemShutdown
        sigterm = true;
        logCall('sistema: SIGTERM');
        app.quit();
      });
    }
    applyTheme();
    app.setAboutPanelOptions({
      applicationName: APP_NAME,
      applicationVersion: app.getVersion(),
      copyright: '© Vincii',
      credits: 'Várias contas do WhatsApp, do Telegram, do Outlook e de e-mail num só app, com chamadas de voz e vídeo.',
      iconPath: ICON_PNG,
    });
    if (isMac && isDev && fs.existsSync(ICON_PNG)) app.dock.setIcon(ICON_PNG);

    registerIpc();
    createWindow();
    startMemoryLog();

    if (!isMac) {
      try {
        tray = createTray({
          iconPath: TRAY_PNG,
          unreadIconPath: TRAY_UNREAD_PNG,
          onToggle: toggleWindow,
          onShow: showWindow,
          onSelect: (id) => {
            manager.select(id);
            showAccount();
          },
          onQuit: () => {
            quitting = true;
            app.quit();
          },
        });
        tray.update(manager.state(), manager.totalUnread());
      } catch (e) {
        console.warn('[bandeja] indisponível:', e.message);
      }
    }

    if (!SMOKE_DIR) setupAutoUpdate();
    // macOS: a permissão de notificações é pedida na primeira notificação do app. Disparamos uma de boas-vindas na
    // primeira abertura, com o usuário presente, para ele responder "Permitir" na hora — um pedido deixado sem
    // resposta (app fechado antes) deixa o bundle recusado dali em diante (ver AGENTS.md).
    if (isMac && !SMOKE_DIR && !store.get('notifyIntroduced') && !process.env.PALETTE_TEST_NOTIFY && !process.env.PALETTE_TEST_NOTIFY_CLICK) {
      setTimeout(() => {
        store.set('notifyIntroduced', true);
        notify('Notificações do Palette ativadas', 'As mensagens do WhatsApp, do Telegram e os e-mails vão aparecer aqui. Se o macOS perguntar, escolha Permitir.', () => showWindow());
      }, 5000);
    }
    if (store.get('settings').alwaysOnTop) win.setAlwaysOnTop(true);
    if (!SMOKE_DIR) applyGlobalShortcut(!!store.get('settings').globalShortcut);

    let openedAtLogin = false;
    try {
      const login = app.getLoginItemSettings();
      openedAtLogin = !!(login.wasOpenedAsHidden || login.wasOpenedAtLogin);
    } catch {}
    const startHidden = !SMOKE_DIR && (process.argv.includes('--hidden') || (isMac && openedAtLogin));
    win.once('ready-to-show', () => {
      if (startHidden) return;
      const bounds = store.get('bounds');
      if (bounds && bounds.maximized) win.maximize();
      win.show();
    });

    const initialUrl = protocolUrlFromArgv(process.argv) || pendingProtocolUrl;
    if (initialUrl) handleProtocolUrl(initialUrl);

    // Diagnósticos no macOS não encerram sozinhos: se o pedido de permissão de notificações estiver na tela e o app
    // sair antes da resposta, o sistema passa a recusar o bundle. PALETTE_TEST_EXIT=1 força a saída.
    const finishDiag = (code = 0) => {
      if (isMac && !process.env.PALETTE_TEST_EXIT) return console.log('[diag] macOS: o app fica aberto (responda ao pedido de permissão, se houver); PALETTE_TEST_EXIT=1 encerra sozinho.');
      app.exit(code);
    };

    // PALETTE_TEST_NOTIFY=1: diagnóstico de notificações — minimiza a janela, dispara uma notificação pelo
    // processo principal e outra pela página da conta ativa (HTML5, o caminho que o WhatsApp Web usa) e
    // registra o estado da página (foco/visibilidade) e o resultado de cada uma.
    if (process.env.PALETTE_TEST_NOTIFY) {
      const entry = manager.entries.get(manager.activeId);
      const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      const test = async () => {
        const wc = entry.view.webContents;
        await wait(3000);
        console.log('[notify-test] Notification.isSupported:', Notification.isSupported());
        win.minimize();
        await wait(1500);
        const state = await wc.executeJavaScript(`({ hidden: document.hidden, visibility: document.visibilityState, hasFocus: document.hasFocus(), permission: Notification.permission, patched: !!window.__palettePatched })`, true).catch((e) => String(e));
        console.log('[notify-test] página com a janela minimizada:', JSON.stringify(state));
        const main = new Notification({ title: 'Palette (processo principal)', body: 'Teste com a janela minimizada' });
        main.on('show', () => console.log('[notify-test] principal: show'));
        main.on('failed', (_event, error) => console.log('[notify-test] principal: failed', error));
        main.show();
        const page = await wc
          .executeJavaScript(`new Promise((resolve) => { try { const n = new Notification('Palette (página)', { body: 'Teste HTML5 com a janela minimizada' }); n.onshow = () => resolve('show'); n.onerror = () => resolve('error'); n.onclose = () => resolve('close'); setTimeout(() => resolve('sem evento em 4 s'), 4000); } catch (e) { resolve('exceção: ' + e.message); } })`, true)
          .catch((e) => String(e));
        console.log('[notify-test] página:', page);
        await wait(3000);
        // macOS (Electron ≥ 42): o que o Notification Center de fato entregou para este app
        if (typeof Notification.getHistory === 'function') {
          const history = await Notification.getHistory().catch((e) => `erro: ${e.message}`);
          console.log('[notify-test] histórico do Notification Center:', Array.isArray(history) ? JSON.stringify(history.map((n) => n.title)) : history);
        }
        win.restore();
        console.log('[notify-test] fim');
        finishDiag(0);
      };
      if (entry) {
        if (entry.loaded) test();
        else entry.view.webContents.once('did-finish-load', test);
      }
    }

    // PALETTE_TEST_NOTIFY_CLICK=1: diagnóstico do clique na notificação — garante duas contas, deixa a primeira
    // ativa, dispara uma notificação HTML5 pela página da SEGUNDA (o caminho do WhatsApp Web) e espera o clique
    // (wa:notification-click) por até PALETTE_TEST_NOTIFY_CLICK_WAIT ms (60 s), registrando se a conta ativa trocou
    // e se o onclick da página disparou. No Linux em container, scripts/linux-test/run-notify.sh clica via dunstctl.
    if (process.env.PALETTE_TEST_NOTIFY_CLICK) {
      const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      const log = (...args) => console.log('[notify-click]', ...args);
      const test = async () => {
        while (manager.accounts.length < 2) manager.add({ name: manager.accounts.length ? 'Segunda' : 'Primeira', color: ACCOUNT_COLORS[manager.accounts.length] });
        const [first, second] = manager.accounts;
        manager.select(first.id);
        const entry = manager.entries.get(second.id);
        const wc = entry.view.webContents;
        await new Promise((resolve) => {
          if (entry.loaded) return resolve();
          wc.once('did-finish-load', resolve);
          setTimeout(resolve, 25000);
        });
        await wait(2500);
        // 1.7: a notificação sai de uma conta escondida de verdade (fora da tela há 60 s, ou PALETTE_HIDE_AFTER_MS)
        if (store.get('settings').hiddenThrottle !== false) {
          const until = Date.now() + manager.hideTiming.hideAfter + 15000;
          while (Date.now() < until && !(manager.hideInfo(second.id) || {}).trueHidden) await wait(250);
        }
        const hidden = manager.hideInfo(second.id) || {};
        log('conta da notificação escondida de verdade:', hidden.trueHidden ? 'sim' : 'não', '| throttling:', hidden.throttled ? 'ligado' : 'desligado');
        let clicked = null;
        ipcMain.on('wa:notification-click', (event) => {
          clicked = manager.idOf(event.sender);
          log('clique recebido da conta', clicked);
        });
        log('ativa antes:', manager.activeId, '| a notificação sai da conta', second.id, `(${second.name})`, '| janela focada:', win.isFocused());
        const shown = await wc
          .executeJavaScript(`new Promise((resolve) => { try { const n = new Notification('Palette: clique nesta notificação', { body: 'Teste do clique (conta ${second.name})' }); n.onshow = () => resolve('show'); n.onerror = () => resolve('error'); n.onclick = () => { document.title = 'palette-click-ok'; }; setTimeout(() => resolve('sem onshow em 4 s'), 4000); } catch (e) { resolve('exceção: ' + e.message); } })`, true)
          .catch((e) => `erro: ${e.message}`);
        log('notificação criada:', shown);
        const until = Date.now() + (Number(process.env.PALETTE_TEST_NOTIFY_CLICK_WAIT) || 60000);
        while (!clicked && Date.now() < until) await wait(250);
        await wait(1000);
        const pageClick = await wc.executeJavaScript('document.title', true).catch(() => '?');
        log(clicked ? 'RESULTADO: o clique chegou ao app' : 'RESULTADO: nenhum clique chegou no tempo', '| onclick da página:', pageClick === 'palette-click-ok' ? 'disparou' : 'não disparou', '| ativa depois:', manager.activeId, clicked && manager.activeId === second.id ? '(trocou para a conta certa)' : '', '| janela visível:', win.isVisible(), 'focada:', win.isFocused());
        if (typeof Notification.getHistory === 'function') {
          const history = await Notification.getHistory().catch((e) => `erro: ${e.message}`);
          log('histórico do Notification Center:', Array.isArray(history) ? JSON.stringify(history.map((n) => n.title)) : history);
        }
        finishDiag(0);
      };
      test().catch((e) => {
        log('erro:', e.message);
        finishDiag(1);
      });
    }

    // PALETTE_TEST_FILE_DIALOG=1: diagnóstico do seletor de arquivos (Linux) — abre o diálogo pelo processo
    // principal e por um <input type=file> na página da conta ativa (como o WhatsApp faz ao anexar), com
    // tempo limite, e loga ambiente e resultados; quem chama tira screenshots da tela enquanto isso.
    if (process.env.PALETTE_TEST_FILE_DIALOG) {
      const entry = manager.entries.get(manager.activeId);
      const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      const test = async () => {
        const wc = entry.view.webContents;
        await wait(3000);
        console.log('[dialog-test] ambiente:', JSON.stringify({ platform: process.platform, electron: process.versions.electron, fileDialogMode, XDG_CURRENT_DESKTOP: process.env.XDG_CURRENT_DESKTOP, XDG_SESSION_TYPE: process.env.XDG_SESSION_TYPE, ozone: process.env.ELECTRON_OZONE_PLATFORM_HINT, args: process.argv.slice(1) }));
        const main = await Promise.race([
          dialog.showOpenDialog(win, { title: 'Teste (main)', properties: ['openFile'] }).then((r) => ({ shown: true, canceled: r.canceled })),
          wait(8000).then(() => ({ shown: 'sem resposta em 8 s' })),
        ]);
        console.log('[dialog-test] main dialog:', JSON.stringify(main));
        const page = await wc
          .executeJavaScript(`new Promise((resolve) => { const input = document.createElement('input'); input.type = 'file'; input.accept = 'image/*,video/*'; input.style.position = 'fixed'; document.body.appendChild(input); let done = false; input.addEventListener('change', () => { done = true; resolve('change: ' + input.files.length + ' arquivo(s)'); }); input.addEventListener('cancel', () => { done = true; resolve('cancel'); }); input.click(); setTimeout(() => { if (!done) resolve('sem evento em 8 s'); }, 8000); })`, true)
          .catch((e) => 'erro: ' + e.message);
        console.log('[dialog-test] página <input type=file>:', page);
        await wait(1000);
        console.log('[dialog-test] fim');
        app.exit(0);
      };
      if (entry) {
        if (entry.loaded) test();
        else entry.view.webContents.once('did-finish-load', test);
      }
    }

    if (SMOKE_DIR) {
      try {
        await runSmoke(SMOKE_DIR);
        app.exit(0);
      } catch (e) {
        console.error('[smoke] falhou:', e);
        app.exit(1);
      }
    }
  });
}

if (!app.requestSingleInstanceLock()) app.quit();
else main();
