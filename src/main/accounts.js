'use strict';
// Gerencia as contas: cada uma é um WebContentsView com partition própria (persist:wa-<id> no WhatsApp,
// persist:tg-<id> no Telegram) carregando o cliente web oficial — sessões isoladas, como se cada conta estivesse em
// outro computador. Conta de e-mail (persist:ml-<id>, desde a 1.5.0) carrega a tela local src/renderer/mail/ (mountMail).
// Todas as views ficam montadas (mensagens, notificações e chamadas seguem em segundo plano);
// só a ativa fica visível, à direita da barra lateral.
const { EventEmitter } = require('node:events');
const crypto = require('node:crypto');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { BrowserWindow, Menu, WebContentsView, clipboard, dialog, screen, session, shell } = require('electron');
const { RAIL_WIDTH, FRAME_MARGIN, FRAME_RADIUS, SERVICES, isService, ACCOUNT_COLORS, BG, MAX_NAME_LENGTH, AVATAR_KINDS, ACCOUNT_ICON_KEYS, MAX_IMAGE_DATA_URL } = require('./constants');

// Título da aba durante uma chamada recebida (pt-BR usa "Ligação"; "chamada" por garantia)
const CALL_TITLE_RE = /(liga[çc][ãa]o|chamada) de (voz|v[ií]deo) recebida|incoming (voice|video) call|llamada .*entrante/i;
const { configureSession, applySpellLanguages, USER_AGENT } = require('./wa-session');
const { keepAwakeReason, hideTiming, trimBlockReason, trimRetryIn } = require('./hiding');
const { forwardBodyKeys } = require('./mail/body-keys');
const { watchPointer } = require('./mail/pointer-watch');
const MEM_REPLY_MS = 3000; // linha "memória" (1.7): quanto o main espera a resposta de cada view

const PRELOAD = path.join(__dirname, '..', 'preload', 'account.js');
const MAIL_PRELOAD = path.join(__dirname, '..', 'preload', 'mail.js');
const MAIL_HOME = pathToFileURL(path.join(__dirname, '..', 'renderer', 'mail', 'index.html')).href;
// Valor ausente ou inválido no palette.json vira WhatsApp: as contas antigas continuam em persist:wa-<id>
const serviceOf = (account) => (account && isService(account.service) ? account.service : 'whatsapp');
const partitionOf = (account) => `persist:${SERVICES[serviceOf(account)].partition}-${account.id}`;
/** Página inicial da conta: o cliente web do serviço; no e-mail, a tela local do Palette. */
const homeUrlOf = (service) => (service === 'mail' ? MAIL_HOME : SERVICES[isService(service) ? service : 'whatsapp'].url);
/** Sessões de e-mail já configuradas (permissões, bloqueio de rede): uma vez por partition. */
const mailSessions = new WeakSet();
// Página do serviço de verdade: prefixo deixaria passar https://web.whatsapp.com@outro.site e
// https://web.whatsapp.com.outro.site; só `origin` deixaria passar blob:https://web.whatsapp.com/… (o que trocaria a página)
const isServiceUrl = (url, service) => {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && SERVICES[service].origins.includes(parsed.origin);
  } catch {
    return false;
  }
};
/** Servidor de login do serviço (Outlook: login da Microsoft), onde a view pode navegar para entrar. */
const isAuthUrl = (url, service) => {
  const hosts = SERVICES[service].authHosts;
  if (!hosts) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && hosts.includes(parsed.hostname);
  } catch {
    return false;
  }
};
const isExternalUrl = (url) => /^(https?|mailto):/i.test(url);
/** Só host e caminho para o calls.log (sem query nem hash: podem ter número de telefone ou conversa). */
const describeUrl = (url) => {
  if (/^data:/i.test(url || '')) return 'página-offline';
  try {
    const parsed = new URL(url);
    return `${parsed.host}${parsed.pathname}`;
  } catch {
    return String(url || '?').slice(0, 30);
  }
};

const offlineHtml = (detail, service) => {
  const { name, url } = SERVICES[service];
  const host = new URL(url).host;
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>${name}</title>
<style>body{margin:0;background:${BG};color:#E0E0E0;font-family:-apple-system,Inter,"Segoe UI",sans-serif;display:flex;align-items:center;justify-content:center;height:100vh}
.box{max-width:420px;padding:32px;text-align:center}h1{color:#fff;font-size:20px;margin:0 0 8px}p{color:#9C9C9C;font-size:14px;line-height:1.5;margin:0 0 20px}
button{background:#00C9B1;color:#03120F;border:0;border-radius:10px;padding:12px 20px;font-weight:700;letter-spacing:1px;cursor:pointer}</style></head>
<body><div class="box"><h1>Sem conexão com o ${name}</h1><p>Não foi possível abrir ${host}${detail ? ` (${detail})` : ''}. Verifique a rede; tentamos de novo em 15 segundos.</p>
<button onclick="location.href='${url}'">TENTAR AGORA</button></div><script>setTimeout(function(){location.href='${url}'},15000)</script></body></html>`;
};

/** O que a barra vê da conta de e-mail (formulário de edição e avisos): sem senha e sem o PEM dos certificados. */
const serverSummary = (s) => (s && typeof s === 'object' ? { host: String(s.host || ''), port: Number(s.port) || 0, security: s.security === 'starttls' ? 'starttls' : 'tls', user: String(s.user || '') } : null);
function mailSummary(mail) {
  const m = mail && typeof mail === 'object' ? mail : {};
  return {
    email: String(m.email || ''),
    displayName: String(m.displayName || ''),
    signature: String(m.signature || ''),
    imap: serverSummary(m.imap),
    smtp: serverSummary(m.smtp),
    provider: typeof m.provider === 'string' ? m.provider : null,
    pinned: { imap: !!(m.pins && m.pins.imap), smtp: !!(m.pins && m.pins.smtp) },
    smtpSeparate: !!m.smtpSeparate, // há senha de SMTP separada guardada (só o booleano; o formulário marca a caixa)
  };
}

const IMAGE_DATA_URL = /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/;
const validImage = (value) => typeof value === 'string' && value.length <= MAX_IMAGE_DATA_URL && IMAGE_DATA_URL.test(value);

/** Normaliza nome, cor e avatar (iniciais/ícone/imagem/foto) vindos do renderer; `image: null` apaga a imagem. */
function sanitizeAccount(data = {}, fallback = {}) {
  const name = String(data.name ?? fallback.name ?? '').trim().slice(0, MAX_NAME_LENGTH);
  const color = ACCOUNT_COLORS.includes(data.color) ? data.color : fallback.color || ACCOUNT_COLORS[0];
  const avatar = AVATAR_KINDS.includes(data.avatar) ? data.avatar : AVATAR_KINDS.includes(fallback.avatar) ? fallback.avatar : 'initials';
  const icon = ACCOUNT_ICON_KEYS.includes(data.icon) ? data.icon : ACCOUNT_ICON_KEYS.includes(fallback.icon) ? fallback.icon : null;
  const image = data.image === null ? null : validImage(data.image) ? data.image : validImage(fallback.image) ? fallback.image : null;
  return { name, color, avatar, icon, image };
}

class AccountManager extends EventEmitter {
  constructor({ win, store, isDev, pickFiles = null, pickSave = null, interceptChooser = false, hideAfterMs = 0 }) {
    super();
    this.hideTiming = hideTiming(hideAfterMs); // conta escondida de verdade (1.7); hideAfterMs só nos testes
    this.win = win;
    this.store = store;
    this.isDev = isDev;
    this.pickFiles = pickFiles;
    this.pickSave = pickSave;
    this.interceptChooser = interceptChooser && typeof pickFiles === 'function';
    this.popups = new Map(); // webContents das janelas abertas pela conta (pop-out da chamada) → id da conta
    this.entries = new Map(); // id → { view, unread, loaded }
    this.memWaits = new Map(); // linha "memória": pedido wa:mem → { id, resolve, timer }
    this.modalOpen = false;
    this.accounts = Array.isArray(store.get('accounts')) ? store.get('accounts') : [];
    this.activeId = store.get('activeId') ?? null;
    if (!this.accounts.some((a) => a.id === this.activeId)) this.activeId = this.accounts[0]?.id ?? null;
    let later = 0;
    for (const account of this.accounts) this.mount(account, { delay: account.id === this.activeId ? 0 : 1200 * ++later });
    this.layout();
    this.applyVisibility();
  }

  get settings() {
    return this.store.get('settings') || {};
  }

  find(id) {
    return this.accounts.find((a) => a.id === id) || null;
  }

  list() {
    return this.accounts.map((a) => {
      const entry = this.entries.get(a.id);
      return {
        id: a.id,
        service: serviceOf(a),
        folder: a.folder || null,
        name: a.name,
        color: a.color,
        muted: !!a.muted,
        avatar: AVATAR_KINDS.includes(a.avatar) ? a.avatar : 'initials',
        icon: a.icon || null,
        image: a.image || null,
        photo: a.photo || null,
        unread: entry?.unread ?? 0,
        dot: !!entry?.dot && !entry?.unread, // Outlook: há e-mail novo, sem número
        loaded: !!entry?.loaded,
        ringing: entry?.ringing || null,
        audible: !!entry?.audible,
        needsLink: entry?.loggedIn === false, // página de QR code: a sessão caiu ou nunca foi vinculada
        ...(serviceOf(a) === 'mail' ? { mail: mailSummary(a.mail), mailState: entry?.mailState || null } : {}),
      };
    });
  }

  state() {
    return { accounts: this.list(), activeId: this.activeId };
  }

  totalUnread() {
    return this.list().reduce((n, a) => n + (a.muted ? 0 : a.unread || (a.dot ? 1 : 0)), 0);
  }

  persist() {
    this.store.set('accounts', this.accounts);
    this.store.set('activeId', this.activeId);
  }

  changed() {
    this.persist();
    this.emit('change', this.state());
  }

  // ---------- views ----------

  mount(account, { delay = 0 } = {}) {
    const service = serviceOf(account);
    if (service === 'mail') return this.mountMail(account, { delay });
    const homeUrl = homeUrlOf(service);
    const isOwnUrl = (url) => isServiceUrl(url, service);
    const { loginFlow, loginCoreHosts = [] } = SERVICES[service];
    const hostOf = (url) => {
      try {
        return new URL(url).hostname;
      } catch {
        return '';
      }
    };
    // Pode navegar o frame principal: o próprio serviço e o login dele. Com loginFlow (Outlook), também o servidor de
    // login da empresa (ADFS/Okta/Duo…): qualquer https, mas só numa cadeia que começou no login da Microsoft
    // (st.idpChain: liga quando uma página de login da Microsoft assenta ou quando um redirecionamento sai dela; desliga
    // quando o Outlook assenta, numa página de sair, nas páginas de conta/marketing da Microsoft e 15 min depois do último
    // passo) ou num redirecionamento cujo salto anterior é o login da Microsoft (reautenticação federada só com 302).
    // Vale igual para a view da conta e para as janelas filhas, cada uma com o próprio estado { idpChain, navHop }.
    const isLogoutUrl = (url) => {
      try {
        return /(logout|logoff|signout)/i.test(new URL(url).pathname);
      } catch {
        return false;
      }
    };
    const chainOn = (st) => !!st.idpChain && Date.now() - (st.idpChainAt || 0) < 15 * 60 * 1000;
    const mayNavigate = (st, url, fromHop) =>
      isOwnUrl(url) || isAuthUrl(url, service) || (!!loginFlow && /^https:/i.test(url) && (chainOn(st) || loginCoreHosts.includes(hostOf(fromHop))));
    const guardNavigation = (target, st, { mayAlso = () => false, onBlocked = () => {} } = {}) => {
      const may = (url, fromHop) => mayAlso(url) || mayNavigate(st, url, fromHop);
      // Clique ou formulário para fora: vai para o navegador do sistema
      target.on('will-navigate', (event, url) => {
        const from = target.getURL();
        if (may(url, from)) {
          st.pageNavAt = Date.now(); // clique/location/formulário da página (nunca loadURL/reload)
          // O login da Microsoft leva ao servidor da empresa por JavaScript (FederationRedirectUrl), não só por 302
          if (loginFlow && !isOwnUrl(url) && !isAuthUrl(url, service) && loginCoreHosts.includes(hostOf(from)) && !isLogoutUrl(from)) {
            st.idpChain = true;
            st.idpChainAt = Date.now();
          }
          return;
        }
        event.preventDefault();
        if (loginFlow) this.emit('diag', `navegação para fora conta="${account.name}" destino=${describeUrl(url)}`);
        if (isExternalUrl(url)) shell.openExternal(url);
        onBlocked(url);
      });
      target.on('did-start-navigation', (details) => {
        if (details.isMainFrame && !details.isSameDocument) st.navHop = details.url;
      });
      // Redirecionamento do servidor: o próximo salto é julgado por este
      target.on('will-redirect', (event, url, _isInPlace, isMainFrame) => {
        if (!isMainFrame) return;
        if (!may(url, st.navHop)) {
          event.preventDefault();
          this.emit('diag', `redirecionamento bloqueado conta="${account.name}" destino=${describeUrl(url)}`);
          // Link de página da Microsoft (fwlink em go./www.microsoft.com) que redireciona para fora: vai ao navegador, como
          // o clique direto; redirect do próprio serviço ou de carga programática (abertura, recarga) só é bloqueado
          if (loginFlow && isExternalUrl(url) && !isOwnUrl(st.navHop) && Date.now() - (st.pageNavAt || 0) < 15000) {
            st.pageNavAt = 0;
            shell.openExternal(url);
            onBlocked(url); // janela ainda em branco fecha
          }
          return;
        }
        // Login federado só com 302 (domain_hint): a página da Microsoft nunca assenta, a cadeia liga no próprio salto
        if (loginFlow && !isOwnUrl(url) && !isLogoutUrl(url) && !isLogoutUrl(st.navHop) && (loginCoreHosts.includes(hostOf(url)) || loginCoreHosts.includes(hostOf(st.navHop)))) {
          st.idpChain = true;
          st.idpChainAt = Date.now();
        }
        st.navHop = url;
      });
      if (loginFlow) {
        // Usuário digitando/clicando na página do servidor da empresa: o prazo da cadeia conta do último gesto
        const renew = () => {
          if (st.idpChain && !isOwnUrl(target.getURL())) st.idpChainAt = Date.now();
        };
        target.on('before-input-event', (_event, input) => input.type === 'keyDown' && renew());
        target.on('before-mouse-event', (_event, mouse) => mouse.type === 'mouseDown' && renew());
        target.on('did-navigate', (_event, url) => {
          if (isOwnUrl(url)) st.idpChain = false;
          else if (loginCoreHosts.includes(hostOf(url))) {
            st.idpChain = !isLogoutUrl(url); // sair não é entrar
            st.idpChainAt = Date.now();
          } else if (isAuthUrl(url, service)) st.idpChain = false; // conta, cadastro, marketing: não levam ao servidor da empresa
          else if (chainOn(st)) st.idpChainAt = Date.now(); // página do servidor da empresa: o prazo conta do último passo
        });
      }
    };
    const partition = partitionOf(account);
    configureSession(session.fromPartition(partition), { service, spellLanguages: this.settings.spellLanguages, getSettings: () => this.settings, pickSave: this.pickSave });
    const view = new WebContentsView({
      webPreferences: {
        partition,
        preload: PRELOAD,
        additionalArguments: [`--palette-service=${service}`],
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false, // mensagens, toques de chamada e áudio continuam com a conta em segundo plano
        spellcheck: true,
      },
    });
    view.setBackgroundColor(BG);
    if (typeof view.setBorderRadius === 'function') view.setBorderRadius(FRAME_RADIUS);
    const entry = { view, unread: 0, loaded: false, ringing: null, inCall: false, audible: false, loggedIn: null, fullscreen: false };
    this.entries.set(account.id, entry);

    const wc = view.webContents;
    wc.setUserAgent(USER_AGENT);
    // Popups do próprio WhatsApp Web viram janelas de verdade com a mesma sessão: é assim que a tela da chamada
    // (voz/vídeo) abre. Negar isso (ou mandar para o navegador do sistema) fazia a chamada não conectar.
    // No Telegram nenhuma ligação usa popup; "abrir em nova aba" (e o clique na ligação de outra conta interna) abre a
    // mesma origem, e uma segunda janela seria outra instância na mesma partition: carrega na própria view.
    // No Telegram, mini apps, jogos e Instant View são iframes de terceiros com allow-popups; no Outlook, anúncios e
    // suplementos também — e o Electron não tem bloqueador de popup: só abre algo com um clique ou tecla de verdade nesta
    // conta (um por gesto), na tela e em foco.
    const gestureGate = service === 'telegram' || service === 'outlook';
    const freshGesture = () => Date.now() - (entry.gestureAt || 0) < 2000 && this.activeId === account.id && !this.modalOpen && this.win.isFocused();
    // O usuário mexendo na página conta como progresso para o vigia de carga (tela do Outlook esperando uma escolha)
    const touched = () => {
      entry.gestureAt = Date.now();
      if (!entry.booted) entry.bootChangedAt = entry.gestureAt;
    };
    if (gestureGate) {
      wc.on('before-mouse-event', (_event, mouse) => {
        if (mouse.type === 'mouseDown') touched();
      });
      wc.on('before-input-event', (_event, input) => {
        if (input.type === 'keyDown') touched();
      });
      // Toque na tela não passa pelo before-mouse-event (o Chromium monta o clique no renderer)
      wc.on('input-event', (_event, input) => {
        if (input && (input.type === 'gestureTap' || input.type === 'touchEnd')) touched();
      });
    }
    wc.setWindowOpenHandler(({ url }) => {
      if (gestureGate) {
        if (!freshGesture()) {
          this.emit('diag', `janela bloqueada (sem clique) conta="${account.name}" destino=${String(url).slice(0, 80)}`);
          return { action: 'deny' };
        }
        entry.gestureAt = 0;
      }
      if (service === 'telegram') {
        if (isOwnUrl(url)) setImmediate(() => this.loadTelegramUrl(account.id, url));
        else if (isExternalUrl(url)) shell.openExternal(url);
        return { action: 'deny' };
      }
      // Outlook: escrever/ler em nova janela abre about:blank (às vezes com ?unfiltered) e depois troca o endereço
      const loginPopup = !!loginFlow && /^https:/i.test(url) && loginCoreHosts.includes(hostOf(url)); // MSAL, consentimento
      if (isOwnUrl(url) || url === 'about:blank' || (service === 'outlook' && /^about:blank\?/.test(url)) || loginPopup) {
        const isCall = service === 'whatsapp';
        return {
          action: 'allow',
          overrideBrowserWindowOptions: {
            width: isCall ? 420 : 960,
            height: isCall ? 640 : 760,
            minWidth: 320,
            minHeight: 400,
            title: isCall ? `Ligação · ${account.name}` : `${SERVICES[service].name} · ${account.name}`,
            backgroundColor: BG,
            autoHideMenuBar: true,
            webPreferences: { partition, preload: PRELOAD, additionalArguments: [`--palette-service=${service}`], contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false },
          },
        };
      }
      if (isExternalUrl(url)) shell.openExternal(url);
      return { action: 'deny' };
    });
    wc.on('did-create-window', (child, details) => {
      const popupWc = child.webContents; // dentro de 'closed' a janela já está destruída: guardar a referência antes
      this.popups.set(popupWc, account.id);
      this.refreshHiding(account.id); // janela aberta (pop-out da ligação, janela do Outlook): a conta fica acordada
      this.emit('popup', account.id, details && details.url);
      // Na janela filha valem as mesmas regras da conta (inclusive o login federado, com estado próprio); destino de fora
      // vai para o navegador (e a janela que só abriu um link externo, ainda em branco, fecha)
      guardNavigation(popupWc, { idpChain: false, navHop: null }, {
        mayAlso: (url) => /^about:blank(\?|$)/.test(url),
        onBlocked: () => {
          if (!popupWc.isDestroyed() && /^about:blank/.test(popupWc.getURL() || 'about:blank') && !child.isDestroyed()) child.close();
        },
      });
      // Janela de escrever do Outlook: corretor e Colar no botão direito; no Linux, o seletor de arquivos do Palette
      popupWc.on('context-menu', (_event, params) => this.showPageContextMenu(popupWc, params));
      if (this.interceptChooser && service !== 'whatsapp') this.installFileChooser(popupWc, account); // a janela da ligação não anexa nada
      if (service === 'whatsapp') child.on('page-title-updated', (event) => event.preventDefault()); // mantém "Ligação · conta"
      popupWc.once('destroyed', () => {
        this.popups.delete(popupWc);
        if (entry.callSource === popupWc) entry.callSource = null;
        this.refreshHiding(account.id);
      });
    });
    // A view só navega dentro do próprio serviço (WhatsApp Web, Telegram Web ou Outlook, com qualquer caminho, query e
    // hash) e do login dele; qualquer outro destino (clique ou redirecionamento do servidor) é bloqueado e, se for
    // http(s), vai para o navegador do sistema.
    guardNavigation(wc, entry);
    // O WhatsApp Web põe as não lidas no título: "(3) WhatsApp"
    // (ao chegar mensagem o título pisca; espera assentar para não redesenhar a barra a cada piscada).
    // O Telegram não: o título dele é fixo ou pisca "N notifications" relativo; as não lidas vêm do
    // navigator.setAppBadge interceptado pelo preload (wa:badge → setBadge).
    wc.on('page-title-updated', (_event, title) => {
      if (service !== 'whatsapp') return;
      // Enquanto toca, o WhatsApp alterna o título com "Ligação de voz recebida de X" a cada 2 s: é sinal de chamada
      // (não mexe nas não lidas); o preload confirma começo e fim pelo poll da UI
      if (CALL_TITLE_RE.test(title)) {
        this.emit('call-title', account.id, title.replace(/^[^\p{L}]+/u, '').replace(/(recebida|entrante|call)\s+(de|from|von)\s+/i, '$1 · ').trim());
        return;
      }
      const match = /^\((\d+)\)/.exec(title);
      const unread = match ? Number(match[1]) : 0;
      clearTimeout(entry.unreadTimer);
      entry.unreadTimer = setTimeout(() => {
        if (unread === entry.unread) return;
        if (unread > entry.unread) entry.lastMessageAt = Date.now(); // mensagem nova: a liberação de memória espera
        entry.unread = unread;
        this.emit('change', this.state());
      }, 350);
    });
    // Vídeo/status em tela cheia: a view ocupa a janela inteira enquanto durar e volta para a moldura depois
    wc.on('enter-html-full-screen', () => {
      entry.fullscreen = true;
      this.refreshHiding(account.id);
      this.layout();
    });
    wc.on('leave-html-full-screen', () => {
      entry.fullscreen = false;
      this.refreshHiding(account.id);
      setTimeout(() => this.layout(), 80);
    });
    wc.on('did-finish-load', () => {
      entry.loaded = true;
      entry.forceUnload = false;
      entry.crashes = 0;
      this.pushMuted(account.id);
      this.emit('change', this.state());
    });
    wc.on('did-fail-load', (_event, code, description, _url, isMainFrame) => {
      if (!isMainFrame || code === -3) return; // -3 = navegação abortada (normal)
      wc.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(offlineHtml(description, service)));
    });
    // Diagnóstico (userData/calls.log): travamentos e quedas da página deixam rastro
    wc.on('unresponsive', () => this.emit('diag', `página travada conta="${account.name}"`));
    wc.on('responsive', () => this.emit('diag', `página voltou a responder conta="${account.name}"`));
    // Recarregar pedido pelo usuário com algo pendente na página (mensagem no relógio, edição, ligação): o WhatsApp
    // bloqueia a saída (beforeunload) e a recarga morria calada, com o avatar esmaecido para sempre. Pergunta antes.
    wc.on('will-prevent-unload', (event) => {
      if (!entry.forceUnload) return;
      entry.forceUnload = false;
      const response = dialog.showMessageBoxSync(this.win, {
        type: 'warning',
        buttons: ['Recarregar mesmo assim', 'Cancelar'],
        defaultId: 1,
        cancelId: 1,
        message: `A conta "${account.name}" ainda tem algo pendente (mensagem enviando ou ligação).`,
        detail: 'Recarregar agora pode perder o que não foi enviado.',
      });
      if (response === 0) event.preventDefault();
    });
    // Renderer caiu: recarrega com recuo crescente e desiste depois de 3 vezes seguidas (evita laço de crash)
    wc.on('render-process-gone', (_event, details) => {
      this.emit('diag', `página caiu conta="${account.name}" motivo=${details.reason} código=${details.exitCode}`);
      this.setInCall(account.id, false); // a ligação da página foi junto
      if (details.reason === 'clean-exit') return;
      entry.crashes = (entry.crashes || 0) + 1;
      if (entry.crashes > 3) return console.error(`[contas] ${account.name}: renderer caiu ${entry.crashes}x (${details.reason}); use Recarregar`);
      setTimeout(() => !wc.isDestroyed() && wc.loadURL(homeUrl), 1500 * entry.crashes);
    });
    // Som tocando na conta (toque de chamada, mensagem, áudio): pontinho no avatar quando ela não é a ativa
    wc.on('audio-state-changed', (event) => {
      if (entry.audible === !!event.audible) return;
      entry.audible = !!event.audible;
      this.refreshHiding(account.id); // com som acorda na hora (e não esconde enquanto tocar)
      this.emit('change', this.state());
    });
    wc.on('context-menu', (_event, params) => this.showPageContextMenu(wc, params));
    if (this.interceptChooser) this.installFileChooser(wc, account);
    wc.on('dom-ready', () => this.pushBackground(account.id)); // página nova nasce sabendo se está em segundo plano
    wc.on('did-start-navigation', (details) => {
      if (!details.isMainFrame || details.isSameDocument) return;
      this.clearRinging(account.id); // recarga no meio do toque
      if (entry.inCall) {
        entry.inCall = false; // a página nova não está numa ligação até dizer que está (wa:in-call)
        this.emit('diag', `ligação em curso ${this.tagOf(account.id)} não`);
      }
      // Diagnóstico (calls.log): cada carga da página, para saber se o serviço recarregou sozinho (ex.: de madrugada)
      entry.navStartedAt = Date.now();
      entry.booted = false; // ainda não mostrou nem as conversas nem a tela de entrada nesta carga
      this.refreshHiding(account.id); // recarga (do serviço ou nossa): acordada até assentar
      entry.bootState = 'carregando';
      entry.bootSig = '';
      entry.bootChangedAt = Date.now();
      this.emit('diag', `carregando conta="${account.name}" destino=${describeUrl(details.url)}`);
    });
    wc.on('did-fail-load', (_event, code, description, url, isMainFrame) => {
      if (isMainFrame && code !== -3) this.emit('diag', `falhou conta="${account.name}" código=${code} (${description}) destino=${describeUrl(url)}`);
    });
    wc.on('did-finish-load', () => {
      const secs = entry.navStartedAt ? ((Date.now() - entry.navStartedAt) / 1000).toFixed(1) : '?';
      this.emit('diag', `carregou conta="${account.name}" em ${secs}s destino=${describeUrl(wc.getURL())}`);
    });
    wc.on('did-finish-load', () => this.pushBackground(account.id));
    this.trackShown(entry);
    wc.on('did-navigate', () => this.giveFrames(entry)); // depois do trackShown, que zera o "mostrada"

    this.win.contentView.addChildView(view);
    // Contas fora da tela carregam escalonadas; qualquer carga explícita antes disso cancela a adiada
    if (delay) {
      entry.loadTimer = setTimeout(() => {
        entry.loadTimer = null;
        if (!wc.isDestroyed()) wc.loadURL(homeUrl);
      }, delay);
    } else wc.loadURL(homeUrl);
    return entry;
  }

  /**
   * Conta de e-mail: a view carrega a tela local src/renderer/mail/ (uma página só) com o preload de e-mail; o motor
   * IMAP/SMTP roda fora, no utilityProcess (src/main/mail/service.js). A sessão nega todas as permissões e downloads, e
   * a rede: tudo http(s)/ws(s) cancelado, exceto imagens quando o usuário pede "Mostrar imagens" na mensagem aberta
   * (setMailRemoteImages) — o HTML do e-mail fica num iframe sandbox com CSP estrita na própria tela. Nenhuma navegação
   * sai da página; links do e-mail (base target=_blank) chegam ao setWindowOpenHandler, que nega e manda o endereço
   * para a tela decidir (link enganoso, mailto: no editor).
   */
  mountMail(account, { delay = 0 } = {}) {
    const homeUrl = homeUrlOf('mail');
    const partition = partitionOf(account);
    const ses = session.fromPartition(partition);
    const entry = { view: null, unread: 0, loaded: false, ringing: null, audible: false, loggedIn: null, fullscreen: false, booted: true, mail: true, mailState: null, remoteImages: false, blocked: 0 };
    // A sessão é configurada uma vez por partition: o bloqueio consulta sempre a entrada atual da conta (montagem nova
    // depois de remontar a view continua valendo)
    this.configureMailSession(ses, () => {
      const current = this.entries.get(account.id);
      return current && current.mail ? current : null;
    });
    const view = new WebContentsView({
      webPreferences: {
        partition,
        preload: MAIL_PRELOAD,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false, // eventos do motor e o smoke (cliques via CDP) com a conta em segundo plano
        spellcheck: true,
        safeDialogs: true,
      },
    });
    entry.view = view;
    view.setBackgroundColor(BG);
    if (typeof view.setBorderRadius === 'function') view.setBorderRadius(FRAME_RADIUS);
    this.entries.set(account.id, entry);

    const wc = view.webContents;
    // Substitui o handler global (que mandaria http(s) direto ao navegador): a tela confere o link antes
    wc.setWindowOpenHandler(({ url }) => {
      const target = String(url || '');
      if (target.length <= 8000 && /^(https?|mailto):/i.test(target) && !wc.isDestroyed()) wc.send('mail:event', 'link', { url: target });
      return { action: 'deny' };
    });
    wc.on('will-navigate', (event) => event.preventDefault());
    wc.on('will-redirect', (event) => event.preventDefault());
    wc.on('will-frame-navigate', (details) => {
      if (details.isMainFrame || !/^about:(srcdoc|blank)$/.test(String(details.url || ''))) details.preventDefault();
    });
    wc.on('will-attach-webview', (event) => event.preventDefault());
    wc.on('context-menu', (_event, params) => this.showPageContextMenu(wc, params, { mail: true }));
    forwardBodyKeys(wc); // T, Esc, J e K depois de um clique no texto do e-mail (1.8)
    // Arquivo arrastado direto para o texto do e-mail (1.9): o ponteiro saiu da tela?
    entry.pointer = watchPointer(wc, { win: this.win, view, screen, isShown: () => !this.modalOpen && this.activeId === account.id });
    wc.on('did-finish-load', () => {
      entry.loaded = true;
      entry.forceUnload = false;
      entry.crashes = 0;
      entry.pointer.refresh();
      this.emit('mail-view-loaded', account.id);
      this.emit('change', this.state());
    });
    wc.on('did-fail-load', (_event, code, description, url, isMainFrame) => {
      if (isMainFrame && code !== -3) this.emit('diag', `falhou conta="${account.name}" código=${code} (${description}) destino=${describeUrl(url)}`);
    });
    wc.on('unresponsive', () => this.emit('diag', `página travada conta="${account.name}"`));
    wc.on('responsive', () => this.emit('diag', `página voltou a responder conta="${account.name}"`));
    // Recarregar com um e-mail sendo escrito (a tela bloqueia a saída): pergunta antes de descartar
    wc.on('will-prevent-unload', (event) => {
      if (!entry.forceUnload) return;
      entry.forceUnload = false;
      const response = dialog.showMessageBoxSync(this.win, {
        type: 'warning',
        buttons: ['Recarregar mesmo assim', 'Cancelar'],
        defaultId: 1,
        cancelId: 1,
        message: `A conta "${account.name}" tem um e-mail sendo escrito.`,
        detail: 'Recarregar agora descarta o que não foi enviado.',
      });
      if (response === 0) event.preventDefault();
    });
    wc.on('render-process-gone', (_event, details) => {
      this.emit('diag', `página caiu conta="${account.name}" motivo=${details.reason} código=${details.exitCode}`);
      entry.remoteImages = false;
      if (details.reason === 'clean-exit') return;
      entry.crashes = (entry.crashes || 0) + 1;
      if (entry.crashes > 3) return console.error(`[contas] ${account.name}: renderer caiu ${entry.crashes}x (${details.reason}); use Recarregar`);
      setTimeout(() => !wc.isDestroyed() && wc.loadURL(homeUrl), 1500 * entry.crashes);
    });
    wc.on('did-start-navigation', (details) => {
      if (details.isMainFrame && !details.isSameDocument) entry.remoteImages = false; // página nova começa bloqueada
    });
    this.trackShown(entry);

    this.win.contentView.addChildView(view);
    if (delay) {
      entry.loadTimer = setTimeout(() => {
        entry.loadTimer = null;
        if (!wc.isDestroyed()) wc.loadURL(homeUrl);
      }, delay);
    } else wc.loadURL(homeUrl);
    return entry;
  }

  /**
   * Sessão da conta de e-mail: nenhuma permissão, nenhum download, user agent de Chrome comum (imagens liberadas não
   * revelam o app), sem cookies nem Referer, e a rede toda bloqueada (só arquivos locais da tela), exceto imagens da
   * mensagem aberta depois de "Mostrar imagens". Bloqueios contados por conta (diagnóstico e smoke).
   */
  configureMailSession(ses, getEntry) {
    if (mailSessions.has(ses)) return;
    mailSessions.add(ses);
    ses.setUserAgent(USER_AGENT);
    ses.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
    ses.setPermissionCheckHandler(() => false);
    if (typeof ses.setDevicePermissionHandler === 'function') ses.setDevicePermissionHandler(() => false);
    ses.on('will-download', (event) => event.preventDefault());
    applySpellLanguages(ses, this.settings.spellLanguages);
    // O padrão pega qualquer porta (http://127.0.0.1:18080, ws://…:8443): conferido no Electron 44 com janela oculta
    // e servidor local — sem o filtro o servidor recebia img/ws, com ele 0 pedidos e todos cancelados aqui
    const filter = { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] };
    ses.webRequest.onBeforeRequest(filter, (details, callback) => {
      const entry = getEntry();
      const allowed = !!entry && entry.remoteImages && details.resourceType === 'image' && !entry.view.webContents.isDestroyed() && details.webContentsId === entry.view.webContents.id;
      if (!allowed && entry) entry.blocked = (entry.blocked || 0) + 1;
      callback({ cancel: !allowed });
    });
    // Imagem liberada não carrega nem devolve cookie (rastreio entre mensagens) e não leva Referer
    ses.webRequest.onBeforeSendHeaders(filter, (details, callback) => {
      const headers = { ...details.requestHeaders };
      for (const key of Object.keys(headers)) if (/^(cookie|referer)$/i.test(key)) delete headers[key];
      callback({ requestHeaders: headers });
    });
    ses.webRequest.onHeadersReceived(filter, (details, callback) => {
      const headers = { ...details.responseHeaders };
      for (const key of Object.keys(headers)) if (/^set-cookie2?$/i.test(key)) delete headers[key];
      callback({ responseHeaders: headers });
    });
  }

  /** "Mostrar imagens" na mensagem aberta (true) ou volta ao bloqueio (false: trocou de mensagem). */
  setMailRemoteImages(id, allow) {
    const entry = this.entries.get(id);
    if (entry && entry.mail) entry.remoteImages = !!allow;
  }

  /** Pedidos de rede bloqueados na view de e-mail desde que ela foi montada. */
  mailBlocked(id) {
    const entry = this.entries.get(id);
    return entry && entry.mail ? entry.blocked || 0 : 0;
  }

  /** Estado da conexão de e-mail (vem do motor): vai no list() para a barra (aviso e formulário de edição). */
  setMailState(id, data) {
    const entry = this.entries.get(id);
    if (!entry || !entry.mail) return;
    const next = data && typeof data === 'object' ? { state: String(data.state || ''), ...(data.message ? { message: String(data.message).slice(0, 300) } : {}), ...(data.error && data.error.code ? { code: String(data.error.code).slice(0, 40) } : {}) } : null;
    if (JSON.stringify(next) === JSON.stringify(entry.mailState)) return;
    entry.mailState = next;
    this.emit('change', this.state());
  }

  /** Atualiza a configuração de e-mail da conta (já validada no main) e grava. */
  updateMail(id, patch) {
    const account = this.find(id);
    if (!account || serviceOf(account) !== 'mail' || !patch || typeof patch !== 'object') return null;
    account.mail = { ...(account.mail || {}), ...patch };
    this.changed();
    return account.mail;
  }

  cancelPendingLoad(entry) {
    if (!entry || !entry.loadTimer) return;
    clearTimeout(entry.loadTimer);
    entry.loadTimer = null;
  }

  /**
   * "Abrir em nova aba" do Telegram (mesma origem): uma segunda janela seria outra instância na mesma partition, então
   * carrega na própria view. Só o hash mudando é navegação no mesmo documento; trocar de documento (outro ?account do
   * próprio Telegram) pode esbarrar no beforeunload de uma ligação ou mídia tocando: aí o diálogo de recarga pergunta.
   */
  loadTelegramUrl(id, url) {
    const entry = this.entries.get(id);
    if (!entry || entry.view.webContents.isDestroyed()) return;
    const wc = entry.view.webContents;
    let sameDocument = false;
    try {
      const next = new URL(url);
      const current = new URL(wc.getURL());
      sameDocument = next.origin === current.origin && next.pathname === current.pathname && next.search === current.search;
    } catch {}
    this.cancelPendingLoad(entry);
    if (!sameDocument) entry.forceUnload = true;
    wc.loadURL(url).catch(() => {
      if (!sameDocument && !wc.isDestroyed() && !wc.isLoading()) entry.forceUnload = false;
    });
  }

  layout() {
    if (!this.win || this.win.isDestroyed()) return;
    const [width, height] = this.win.getContentSize();
    // A view fica dentro da moldura; o renderer desenha borda e sombra 1px por fora dela (.frame)
    const bounds = { x: RAIL_WIDTH + FRAME_MARGIN, y: FRAME_MARGIN, width: Math.max(0, width - RAIL_WIDTH - FRAME_MARGIN * 2), height: Math.max(0, height - FRAME_MARGIN * 2) };
    for (const entry of this.entries.values()) entry.view.setBounds(entry.fullscreen ? { x: 0, y: 0, width, height } : bounds);
  }

  applyVisibility() {
    const showViews = !this.modalOpen;
    for (const [id, entry] of this.entries) {
      const visible = showViews && id === this.activeId;
      if (visible && entry.trueHidden) this.unhide(id, 'tela'); // acorda antes de aparecer (o 1º quadro já sai normal)
      entry.view.setVisible(visible);
      if (visible && entry.pointer) entry.pointer.refresh();
      if (visible) entry.shown = true; // linha "memória": para o Chromium, a view mostrada uma vez segue "visível"
    }
    this.refreshHiding();
    for (const id of this.entries.keys()) this.pushBackground(id);
    if (showViews) this.focusActive();
  }

  /**
   * Conta fora da tela se vê como aba em segundo plano (sem foco e oculta, via preload): o WhatsApp então
   * notifica as mensagens mesmo com o Palette em foco em outra conta e não marca como lidas as que ninguém viu.
   */
  pushBackground(id) {
    const entry = this.entries.get(id);
    const account = this.find(id);
    if (!entry || !account || entry.view.webContents.isDestroyed()) return;
    const background = this.modalOpen || id !== this.activeId;
    entry.view.webContents.send('wa:background', background, !background && this.win.isFocused(), account.name);
  }

  pushAllBackground() {
    for (const id of this.entries.keys()) this.pushBackground(id);
  }

  // ---------- conta escondida de verdade (1.7; regras em src/main/hiding.js) ----------

  /** Posição na barra e serviço (wa#2): o que vai ao calls.log no lugar do nome. */
  tagOf(id) {
    const index = this.accounts.findIndex((a) => a.id === id);
    return index < 0 ? '?' : `${SERVICES[serviceOf(this.accounts[index])].partition}#${index + 1}`;
  }

  keepAwake(id) {
    const entry = this.entries.get(id);
    return keepAwakeReason({ service: this.serviceOf(id), active: id === this.activeId, ringing: !!(entry && entry.ringing), inCall: !!(entry && entry.inCall), audible: !!(entry && entry.audible), popup: this.hasCallWindow(id), fullscreen: !!(entry && entry.fullscreen), booting: !(entry && entry.booted), enabled: this.settings.hiddenThrottle !== false });
  }

  /**
   * Reavalia uma conta (ou todas): saiu da condição = acorda na hora; entrou = esconde depois de 60 s (o prazo recomeça
   * se algo mudar no meio). A conta na tela nunca — nem com um diálogo da barra por cima.
   */
  refreshHiding(id = null) {
    if (id == null) {
      for (const key of this.entries.keys()) this.refreshHiding(key);
      return;
    }
    const entry = this.entries.get(id);
    if (!entry || entry.mail || !entry.view || entry.view.webContents.isDestroyed()) return;
    const reason = this.keepAwake(id);
    if (reason) {
      clearTimeout(entry.hideTimer);
      entry.hideTimer = null;
      if (entry.trueHidden) this.unhide(id, reason);
      return;
    }
    if (entry.trueHidden || entry.hideTimer) return;
    entry.hideTimer = setTimeout(() => {
      entry.hideTimer = null;
      if (this.entries.get(id) !== entry || entry.view.webContents.isDestroyed() || this.keepAwake(id)) return;
      this.trueHide(id);
    }, this.hideTiming.hideAfter);
  }

  trueHide(id) {
    const entry = this.entries.get(id);
    if (!entry || entry.trueHidden) return;
    entry.trueHidden = true;
    entry.hiddenAt = Date.now();
    entry.view.webContents.setBackgroundThrottling(true);
    this.scheduleTrim(id, this.hideTiming.trimFirst);
    this.emit('diag', `conta escondida ${this.tagOf(id)}`);
  }

  unhide(id, reason) {
    const entry = this.entries.get(id);
    if (!entry || !entry.trueHidden) return;
    entry.trueHidden = false;
    clearTimeout(entry.trimTimer);
    entry.trimTimer = null;
    if (!entry.view.webContents.isDestroyed()) entry.view.webContents.setBackgroundThrottling(false);
    this.emit('diag', `conta acordada ${this.tagOf(id)} motivo=${reason}`);
  }

  /**
   * Ligação em curso na página (wa:in-call do preload, só da view principal): atendida e ainda aberta sem janela própria
   * (no Telegram, a ligação 1:1 ou em grupo: body.is-calling ou o popup da ligação aberto; no WhatsApp, a interface de
   * ligação na página). O som não basta — o Chromium o desliga uns 2 s depois de a outra ponta ficar calada. Enquanto
   * durar, a conta não é escondida nem passa pela liberação de memória.
   */
  setInCall(id, on) {
    const entry = this.entries.get(id);
    if (!entry || entry.mail || entry.inCall === !!on) return;
    entry.inCall = !!on;
    this.emit('diag', `ligação em curso ${this.tagOf(id)} ${entry.inCall ? 'sim' : 'não'}`);
    this.refreshHiding(id);
  }

  /** Mensagem nova numa conta (notificação da página): a liberação de memória espera 30 s. */
  noteMessage(id) {
    const entry = this.entries.get(id);
    if (entry) entry.lastMessageAt = Date.now();
  }

  scheduleTrim(id, ms) {
    const entry = this.entries.get(id);
    if (!entry) return;
    clearTimeout(entry.trimTimer);
    entry.trimTimer = setTimeout(() => this.trim(id, 'periodo'), ms);
  }

  /** Libera a memória da página escondida (wa:trim → webFrame.clearCache() no preload), se nada a segura agora. */
  trim(id, why = 'periodo') {
    const entry = this.entries.get(id);
    if (!entry || !entry.trueHidden || entry.view.webContents.isDestroyed()) return false;
    const wc = entry.view.webContents;
    const now = Date.now();
    const { quiet, retry, trimEvery } = this.hideTiming;
    const blocked = trimBlockReason({ hidden: entry.trueHidden, ringing: !!entry.ringing, inCall: !!entry.inCall, audible: !!entry.audible, popup: this.hasCallWindow(id), loading: wc.isLoading() || !entry.loaded, lastMessageAt: entry.lastMessageAt || 0, now, quiet });
    if (blocked) {
      entry.trimBlocked = blocked;
      this.scheduleTrim(id, trimRetryIn(blocked, { lastMessageAt: entry.lastMessageAt || 0, now, quiet, retry }));
      return false;
    }
    entry.trimBlocked = null;
    entry.trimToken = crypto.randomUUID();
    entry.trimWhy = why;
    wc.send('wa:trim', entry.trimToken);
    this.scheduleTrim(id, trimEvery);
    return true;
  }

  /** Resposta do preload: só da view principal da conta e com o token do pedido; antes/depois em KB (Blink). */
  trimDone(sender, token, data) {
    const id = this.viewIdOf(sender);
    const entry = id && this.entries.get(id);
    if (!entry || !entry.trimToken || String(token) !== entry.trimToken) return;
    entry.trimToken = null;
    entry.trims = (entry.trims || 0) + 1;
    const d = data && typeof data === 'object' ? data : {};
    const mb = (v) => (Number.isFinite(v) && v >= 0 && v < 1e10 ? Math.round(v / 1024) : '-');
    this.emit('diag', `memória: liberada ${this.tagOf(id)} motivo=${entry.trimWhy === 'acordou' ? 'acordou' : 'periodo'} blink=${mb(d.before)}/${mb(d.after)}`);
    this.emit('trimmed', id);
  }

  /** 60 s depois de acordar: libera a memória de todas as escondidas (as que nada segura). */
  trimAfterWake() {
    for (const [id, entry] of this.entries) if (entry.trueHidden) this.trim(id, 'acordou');
  }

  /** Smoke: o estado de esconder de uma conta. */
  hideInfo(id) {
    const entry = this.entries.get(id);
    if (!entry || !entry.view || entry.view.webContents.isDestroyed()) return null;
    return { trueHidden: !!entry.trueHidden, throttled: entry.view.webContents.getBackgroundThrottling(), keepAwake: this.keepAwake(id), inCall: !!entry.inCall, pending: !!entry.hideTimer, trims: entry.trims || 0, trimBlocked: entry.trimBlocked || null };
  }

  /**
   * Linha "memória" (1.7): "mostrada" = a view apareceu desde que o documento atual entrou (uma carga nova cria outro
   * widget, que volta a "nunca mostrado" se a view está escondida).
   */
  trackShown(entry) {
    entry.view.webContents.on('did-navigate', () => {
      entry.shown = entry.view.getVisible();
    });
  }

  /**
   * Página nova numa conta fora da tela (1.7.2): até a view aparecer uma vez, o Chromium não entrega nenhum quadro ao
   * documento novo (visibilityState "visible", mas zero requestAnimationFrame), mesmo com backgroundThrottling: false — na
   * abertura do app e em toda recarga. O Telegram Web K espera um quadro para montar: a conta ficava na tela de
   * carregamento, sem avisar mensagens, o vigia a recarregava duas vezes e desistia ("não carregou"), até alguém abri-la.
   * Ligar e desligar o throttling acorda o widget sem mostrar nada na tela; a conta volta a ser escondida de verdade 60 s
   * depois de assentar (refreshHiding).
   */
  giveFrames(entry) {
    const wc = entry.view.webContents;
    if (wc.isDestroyed() || entry.trueHidden) return;
    wc.setBackgroundThrottling(true);
    wc.setBackgroundThrottling(false);
    entry.shown = true; // para o Chromium é o mesmo que ter aparecido
  }

  /**
   * O que cada conta ocupa, na ordem da barra (src/main/memory.js monta a linha): o processo da view, os de quadros de
   * outro site, e o que o preload responde (wa:mem → memoryReply). Nunca o nome da conta.
   */
  async memorySnapshot({ since = 0 } = {}) {
    return Promise.all(
      this.accounts.map(async (account, index) => {
        const entry = this.entries.get(account.id);
        const out = { pos: index + 1, service: serviceOf(account), active: account.id === this.activeId, shown: !!(entry && entry.shown), hidden: !!(entry && entry.trueHidden), pid: 0, framePids: [], mem: null };
        if (!entry || entry.view.webContents.isDestroyed()) return out;
        const wc = entry.view.webContents;
        out.pid = wc.getOSProcessId() || 0;
        try {
          out.framePids = [...new Set(wc.mainFrame.framesInSubtree.map((f) => f.osProcessId))].filter((pid) => pid && pid !== out.pid);
        } catch {}
        if (out.pid) out.mem = await this.requestMemory(account.id, { since });
        return out;
      }),
    );
  }

  /** Pede ao preload da view o V8 e o Blink da página (o privado vem do sistema: procmem.js); null sem resposta em 3 s. */
  requestMemory(id, { since = 0, line = true } = {}) {
    const entry = this.entries.get(id);
    if (!entry || entry.view.webContents.isDestroyed()) return Promise.resolve(null);
    return new Promise((resolve) => {
      const token = crypto.randomUUID();
      const timer = setTimeout(() => {
        this.memWaits.delete(token);
        resolve(null);
      }, MEM_REPLY_MS);
      this.memWaits.set(token, { id, resolve, timer });
      try {
        entry.view.webContents.send('wa:mem', token, { since: Number(since) || 0, line: !!line });
      } catch {
        clearTimeout(timer);
        this.memWaits.delete(token);
        resolve(null);
      }
    });
  }

  /** Resposta do preload (wa:mem): só da view principal da conta que recebeu o pedido; só números. */
  memoryReply(sender, token, data) {
    const wait = this.memWaits.get(String(token));
    if (!wait || this.viewIdOf(sender) !== wait.id) return;
    this.memWaits.delete(String(token));
    clearTimeout(wait.timer);
    const d = data && typeof data === 'object' ? data : null;
    const num = (v, max = 1e10) => (Number.isFinite(v) && v >= 0 && v < max ? Math.round(v) : null);
    wait.resolve(
      d
        ? {
            heapUsed: num(d.heapUsed),
            heapTotal: num(d.heapTotal),
            blink: num(d.blink),
            pollMax: num(d.pollMax, 1e9),
            pollRecentMax: num(d.pollRecentMax, 1e9),
            pollRecentN: num(d.pollRecentN, 1e6),
          }
        : null,
    );
  }

  /**
   * Service workers que rodam num processo só deles (o do WhatsApp Web: a página é isolada por COOP/COEP e o worker
   * não divide o processo com ela). O Electron não dá o pid de um worker — só o id interno do processo —, então a linha
   * "memória" os reconhece por exclusão: processo de renderer sem página nem janela conhecida. Devolve a abreviação do
   * serviço de cada processo de worker cujo id não é de nenhum quadro aberto (knownRph).
   */
  serviceWorkerProcesses(knownRph) {
    const seen = new Map(); // id do processo → serviço
    for (const account of this.accounts) {
      const entry = this.entries.get(account.id);
      if (!entry || entry.view.webContents.isDestroyed()) continue;
      let running = {};
      try {
        running = entry.view.webContents.session.serviceWorkers.getAllRunning() || {};
      } catch {}
      for (const info of Object.values(running)) {
        const rph = info && info.renderProcessId;
        if (!Number.isInteger(rph) || knownRph.has(rph) || seen.has(rph)) continue;
        seen.set(rph, SERVICES[serviceOf(account)].partition);
      }
    }
    return [...seen.values()];
  }

  /** Processos das janelas abertas pelas contas (pop-out da ligação, janelas do Outlook), com a dona. */
  popupProcesses() {
    const out = [];
    for (const [popupWc, owner] of this.popups) {
      if (popupWc.isDestroyed()) continue;
      const pos = this.accounts.findIndex((a) => a.id === owner);
      const account = this.accounts[pos];
      const pid = popupWc.getOSProcessId();
      if (pid && account) out.push({ pid, owner: `${SERVICES[serviceOf(account)].partition}#${pos + 1}` });
    }
    return out;
  }

  /** Atender/recusar pela janelinha de chamada: o preload clica no botão do próprio WhatsApp. */
  callAction(id, action) {
    const entry = this.entries.get(id);
    if (!entry) return false;
    // quem detectou a chamada (view ou pop-out) é quem tem o botão
    const target = entry.callSource && !entry.callSource.isDestroyed() ? entry.callSource : entry.view.webContents;
    if (target.isDestroyed()) return false;
    target.send('wa:call-action', action);
    return true;
  }

  /**
   * Depois de Atender/Recusar o WhatsApp ainda alterna o título por um tempo: não é outra chamada. Solta quando o título
   * some por 4,5 s (ele alterna a cada 2 s) ou em 20 s, para uma chamada nova de verdade voltar a tocar.
   */
  markCallActed(id) {
    const entry = this.entries.get(id);
    if (!entry) return;
    entry.callActedUntil = Date.now() + 20000;
    entry.callActedSeen = Date.now();
  }

  callActedRecently(id) {
    const entry = this.entries.get(id);
    if (!entry || !entry.callActedUntil) return false;
    const now = Date.now();
    if (now < entry.callActedUntil && now - entry.callActedSeen < 4500) {
      entry.callActedSeen = now;
      return true;
    }
    entry.callActedUntil = 0;
    return false;
  }

  focusActive() {
    const back = this.focusReturn;
    if (back) {
      this.focusReturn = null;
      if (Date.now() < back.until && !back.win.isDestroyed()) return back.win.focus();
    }
    if (this.modalOpen) return;
    const wc = this.activeWebContents();
    if (wc && this.win.isFocused()) wc.focus();
  }

  setModalOpen(open) {
    this.modalOpen = !!open;
    this.applyVisibility();
  }

  activeWebContents() {
    const entry = this.activeId ? this.entries.get(this.activeId) : null;
    return entry && !entry.view.webContents.isDestroyed() ? entry.view.webContents : null;
  }

  /** Id da conta só para a view principal (pop-outs da chamada não contam: não têm lista de conversas nem foto). */
  viewIdOf(webContents) {
    for (const [id, { view }] of this.entries) if (view.webContents === webContents) return id;
    return null;
  }

  idOf(webContents) {
    for (const [id, { view }] of this.entries) if (view.webContents === webContents) return id;
    return this.popups.get(webContents) || null;
  }

  // ---------- ações ----------

  select(id) {
    if (!this.find(id)) return;
    if (id === this.activeId) return this.focusActive(); // clique no avatar da conta já ativa: o teclado volta ao WhatsApp
    this.activeId = id;
    this.applyVisibility();
    this.changed();
  }

  selectIndex(index) {
    const account = this.accounts[index];
    if (account) this.select(account.id);
  }

  /** Ctrl+Tab: próxima conta; com uma pasta aberta (e conta nela), só as contas da pasta. */
  cycle(delta, folder = null) {
    const inFolder = folder ? this.accounts.filter((a) => a.folder === folder) : [];
    const list = inFolder.length ? inFolder : this.accounts;
    if (!list.length) return;
    const current = list.findIndex((a) => a.id === this.activeId);
    if (current < 0) return this.select(list[delta > 0 ? 0 : list.length - 1].id); // conta da tela fora da pasta: entra nela
    if (list.length < 2) return;
    this.select(list[(current + delta + list.length) % list.length].id);
  }

  add(data) {
    const used = new Set(this.accounts.map((a) => a.color));
    const freeColor = ACCOUNT_COLORS.find((c) => !used.has(c)) || ACCOUNT_COLORS[this.accounts.length % ACCOUNT_COLORS.length];
    const { name, color, avatar, icon, image } = sanitizeAccount(data, { color: freeColor });
    // O serviço é escolhido só na criação: a sessão vive na partition dele
    const service = isService(data && data.service) ? data.service : 'whatsapp';
    const folder = typeof (data && data.folder) === 'string' ? data.folder : null; // validada no main
    const account = { id: crypto.randomUUID(), service, folder, name: name || `Conta ${this.accounts.length + 1}`, color, avatar, icon, image, muted: false, createdAt: new Date().toISOString() };
    // E-mail: servidores, usuário e certificados confiados (já validados no main por sanitizeMailConfig); nunca a senha
    if (service === 'mail') {
      if (!data.mail || typeof data.mail !== 'object' || !data.mail.email) throw new Error('conta de e-mail sem configuração');
      account.mail = data.mail;
    }
    this.accounts.push(account);
    this.mount(account);
    this.layout();
    this.activeId = account.id;
    this.applyVisibility();
    this.changed();
    return account;
  }

  update(id, patch = {}) {
    const account = this.find(id);
    if (!account) return null;
    if (patch.name != null || patch.color != null || patch.avatar != null || patch.icon != null || patch.image !== undefined) {
      Object.assign(account, sanitizeAccount({ ...patch, name: patch.name ?? account.name, color: patch.color ?? account.color }, account));
    }
    if (!account.name) account.name = 'Conta';
    if (patch.muted != null) {
      account.muted = !!patch.muted;
      this.pushMuted(id);
    }
    if (patch.folder !== undefined) account.folder = patch.folder || null; // validada no main
    this.changed();
    return account;
  }

  /** Pastas apagadas: as contas delas ficam sem pasta. */
  dropFolders(validIds) {
    let touched = false;
    for (const account of this.accounts) {
      if (account.folder && !validIds.has(account.folder)) {
        account.folder = null;
        touched = true;
      }
    }
    if (touched) this.changed();
  }

  /** folder: a pasta aberta na barra; lastOf(pasta): a última conta aberta dela (null se não há). */
  async remove(id, folder = null, lastOf = () => null) {
    const index = this.accounts.findIndex((a) => a.id === id);
    if (index < 0) return;
    const entry = this.entries.get(id);
    const removed = this.accounts[index];
    const partition = partitionOf(removed);
    this.cancelPendingLoad(entry);
    if (entry) {
      clearTimeout(entry.hideTimer);
      clearTimeout(entry.trimTimer);
    }
    this.accounts.splice(index, 1);
    this.entries.delete(id);
    if (entry) {
      this.win.contentView.removeChildView(entry.view);
      try {
        entry.view.webContents.close();
      } catch {}
    }
    if (this.activeId === id) {
      // Com uma pasta aberta, a vizinha dentro dela (a barra não pula de pasta); era a única: a barra vai para a pasta da
      // vizinha geral, na conta que estava aberta lá
      const pool = folder ? this.accounts.filter((a) => a.folder === folder) : [];
      const list = pool.length ? pool : this.accounts;
      const next = list.find((a) => this.accounts.indexOf(a) >= index) || list[list.length - 1];
      const last = next && folder && !pool.length ? lastOf(next.folder) : null;
      this.activeId = last ? last.id : next ? next.id : null;
    }
    this.applyVisibility();
    this.changed();
    this.emit('removed', removed); // e-mail: o main apaga a senha e o motor esquece a conta
    // Apaga a sessão vinculada (o celular desvincula o aparelho sozinho quando ele some)
    const ses = session.fromPartition(partition);
    try {
      await ses.clearStorageData();
      await ses.clearCache();
    } catch (e) {
      console.warn('[contas] falha ao limpar a sessão:', e.message);
    }
  }

  reorder(ids) {
    if (!Array.isArray(ids)) return;
    const byId = new Map(this.accounts.map((a) => [a.id, a]));
    const ordered = ids.map((id) => byId.get(id)).filter(Boolean);
    if (ordered.length !== this.accounts.length) return;
    this.accounts = ordered;
    this.changed();
  }

  reload(id = this.activeId) {
    const entry = id ? this.entries.get(id) : null;
    if (!entry) return;
    const wc = entry.view.webContents;
    const homeUrl = homeUrlOf(serviceOf(this.find(id)));
    this.cancelPendingLoad(entry);
    entry.loaded = false;
    entry.forceUnload = true;
    this.emit('change', this.state());
    // Recarga cancelada (o usuário escolheu Cancelar): a página continua a mesma e já estava carregada. A rejeição
    // chega com a navegação ainda terminando: decide só quando ela parar
    const settle = () => {
      if (wc.isDestroyed() || entry.loaded || wc.isLoading()) return;
      entry.loaded = true;
      entry.forceUnload = false;
      this.emit('change', this.state());
    };
    wc.loadURL(homeUrl).catch(() => {
      if (wc.isDestroyed()) return;
      if (wc.isLoading()) wc.once('did-stop-loading', settle);
      else settle();
    });
  }

  /**
   * Página sem quadros (requestAnimationFrame parado) na conta na tela: o WhatsApp só conclui o envio de mídia colada
   * depois de um quadro (ui_idle), então sem quadros o print fica em "Rascunho". Força o redesenho e, se for a conta
   * visível, esconde e mostra a view de novo para o compositor voltar a entregar quadros.
   */
  recoverFrames(id) {
    const entry = this.entries.get(id);
    if (!entry || entry.view.webContents.isDestroyed()) return;
    if (id !== this.activeId || this.modalOpen) return;
    this.nudgeView(entry); // no macOS invalidate() só pede repintura da janela; bounds novos pedem quadro novo à view
    entry.view.setVisible(false);
    setTimeout(() => {
      if (this.entries.get(id) !== entry || entry.view.webContents.isDestroyed()) return;
      entry.view.setVisible(id === this.activeId && !this.modalOpen);
      this.focusActive();
    }, 50);
  }

  /**
   * Empurrão de 1 px nos bounds e volta: gera uma superfície nova para a view (o reparo de "view sem repintar" do
   * Electron), sem recarregar a página. Usado ao desbloquear/mostrar a janela e quando os quadros param.
   */
  nudgeView(entry = this.entries.get(this.activeId)) {
    if (!entry || entry.view.webContents.isDestroyed() || !entry.view.getVisible()) return;
    const bounds = entry.view.getBounds();
    if (bounds.width < 2) return;
    entry.view.setBounds({ ...bounds, width: bounds.width - 1 });
    setTimeout(() => this.layout(), 30);
  }

  /** Estado da inicialização da página informado pelo preload (wa:boot): pronto, entrar, carregando, erro, nunca montou. */
  setBootState(id, state, sig) {
    const entry = this.entries.get(id);
    if (!entry) return;
    const changed = entry.bootState !== state || entry.bootSig !== sig;
    if (entry.bootState !== state) {
      const account = this.find(id);
      if (state !== 'pronto' && state !== 'entrar') this.emit('diag', `inicialização conta="${account ? account.name : '?'}" ${state}`);
    }
    entry.bootState = state;
    entry.bootSig = sig;
    if (changed) entry.bootChangedAt = Date.now();
    if (state === 'pronto' || state === 'entrar') {
      if (!entry.booted) setImmediate(() => this.refreshHiding(id)); // assentou: o prazo para esconder começa
      entry.booted = true;
      entry.stuckAttempts = 0;
      entry.stuckNotified = false;
    }
  }

  /**
   * Vigia de carga presa (chamado a cada 15 s pelo main): conta cuja página não chegou às conversas nem à tela de entrada
   * e cuja tela de carregamento não anda — 90 s em "nunca montou"/"erro", 3 min em "carregando" — é recarregada
   * sozinha. Só com o sistema acordado e a rede de pé (o tempo dormindo ou offline não conta), nunca com ligação na conta,
   * no máximo 2 vezes seguidas (a 2ª derruba as conexões da sessão antes); depois disso avisa uma vez (evento 'stuck').
   */
  checkStuck({ awake, online, quickMs = 90000, slowMs = 180000 }) {
    const now = Date.now();
    for (const account of this.accounts) {
      const entry = this.entries.get(account.id);
      if (!entry || entry.view.webContents.isDestroyed() || entry.booted || !entry.navStartedAt) continue;
      if (!awake || !online || entry.ringing || (serviceOf(account) === 'whatsapp' && this.hasCallWindow(account.id))) {
        entry.bootChangedAt = now; // tempo dormindo, offline ou em ligação não conta
        continue;
      }
      const limit = entry.bootState === 'carregando' ? slowMs : quickMs;
      const idleFor = now - Math.max(entry.bootChangedAt || 0, entry.navStartedAt);
      if (idleFor < limit) continue;
      if ((entry.stuckAttempts || 0) >= 2) {
        if (!entry.stuckNotified) {
          entry.stuckNotified = true;
          this.emit('diag', `conta presa carregando conta="${account.name}" estado=${entry.bootState}: desisti depois de 2 recargas`);
          this.emit('stuck', account);
        }
        continue;
      }
      entry.stuckAttempts = (entry.stuckAttempts || 0) + 1;
      this.emit('diag', `conta presa carregando conta="${account.name}" estado=${entry.bootState} há ${Math.round(idleFor / 1000)}s → recarregando (tentativa ${entry.stuckAttempts})`);
      const reloadNow = () => this.autoReload(account.id);
      if (entry.stuckAttempts === 2) session.fromPartition(partitionOf(account)).closeAllConnections().then(reloadNow, reloadNow);
      else reloadNow();
    }
  }

  /** Recarga feita pelo vigia: sem o diálogo de "algo pendente" (se a página bloquear a saída, fica como está). */
  autoReload(id) {
    const entry = this.entries.get(id);
    if (!entry || entry.view.webContents.isDestroyed()) return;
    const wc = entry.view.webContents;
    this.cancelPendingLoad(entry);
    entry.forceUnload = false;
    entry.bootChangedAt = Date.now();
    wc.loadURL(homeUrlOf(serviceOf(this.find(id)))).catch(() => {});
  }

  /** A conta tem janela de chamada aberta (pop-out do WhatsApp). */
  hasCallWindow(id) {
    for (const [popupWc, owner] of this.popups) if (owner === id && !popupWc.isDestroyed()) return true;
    return false;
  }

  /** Link whatsapp:// (já convertido em https://web.whatsapp.com/send/…): abre na conta ativa, senão na de WhatsApp da pasta aberta, senão na primeira. */
  openWhatsAppLink(url, folder = null) {
    if (!isServiceUrl(url, 'whatsapp')) return false;
    const active = this.find(this.activeId);
    const whatsapp = this.accounts.filter((a) => serviceOf(a) === 'whatsapp');
    const target = active && serviceOf(active) === 'whatsapp' ? active : (folder && whatsapp.find((a) => a.folder === folder)) || whatsapp[0];
    const entry = target && this.entries.get(target.id);
    if (!entry || entry.view.webContents.isDestroyed()) return false;
    if (target.id !== this.activeId) this.select(target.id);
    this.cancelPendingLoad(entry); // senão a carga adiada da abertura troca a conversa do link pela página inicial
    entry.forceUnload = true;
    entry.view.webContents.loadURL(url).catch(() => {});
    return true;
  }

  /**
   * Link do Telegram (tg://… ou t.me): abre na conta de Telegram ativa, ou na primeira. O Web K abre o endereço
   * '#?tgaddr=<link>' depois de entrar (também guardado na tela de QR). Com ele já aberto e logado, trocar só o hash não
   * abre nada (o K lê o hash antes de ele mudar): o preload chama o openUrl do próprio K; sem resposta em 2 s, hash e
   * recarga da página.
   */
  openTelegramLink(link, folder = null) {
    // Alvo: a conta ativa se for de Telegram; senão uma de Telegram da pasta aberta; senão qualquer uma — logada primeiro
    const active = this.find(this.activeId);
    const telegram = this.accounts.filter((a) => serviceOf(a) === 'telegram');
    const logged = (list) => list.find((a) => this.entries.get(a.id)?.loggedIn === true) || list[0];
    const target = active && serviceOf(active) === 'telegram' ? active : logged(telegram.filter((a) => folder && a.folder === folder)) || logged(telegram);
    const entry = target && this.entries.get(target.id);
    if (!entry || entry.view.webContents.isDestroyed()) return false;
    if (target.id !== this.activeId) this.select(target.id);
    const wc = entry.view.webContents;
    const hashUrl = this.telegramLinkUrl(wc, link);
    if (entry.loggedIn === true && entry.loaded && !wc.isLoading()) {
      clearTimeout(entry.tgLinkTimer);
      entry.tgLinkPending = link;
      entry.tgLinkTimer = setTimeout(() => this.telegramLinkResult(target.id, false), 2000);
      wc.send('wa:open-tg', link);
    } else {
      this.cancelPendingLoad(entry);
      wc.loadURL(hashUrl).catch(() => {});
    }
    return true;
  }

  /** Endereço do Web K com o link em #?tgaddr=, mantendo a conta interna do K (?account=N) se a view estiver nela. */
  telegramLinkUrl(wc, link) {
    let base = SERVICES.telegram.url;
    try {
      const current = new URL(wc.getURL());
      if (current.origin === 'https://web.telegram.org' && current.pathname.startsWith('/k/')) {
        current.hash = '';
        base = current.toString();
      }
    } catch {}
    return `${base}#?tgaddr=${encodeURIComponent(link)}`;
  }

  telegramLinkResult(id, ok) {
    const entry = this.entries.get(id);
    if (!entry || !entry.tgLinkPending) return;
    clearTimeout(entry.tgLinkTimer);
    const link = entry.tgLinkPending;
    entry.tgLinkPending = null;
    if (ok || entry.view.webContents.isDestroyed()) return;
    const wc = entry.view.webContents;
    const hashUrl = this.telegramLinkUrl(wc, link);
    let sameDocument = false;
    try {
      const next = new URL(hashUrl);
      const current = new URL(wc.getURL());
      sameDocument = next.origin === current.origin && next.pathname === current.pathname && next.search === current.search;
    } catch {}
    entry.forceUnload = true; // ligação em andamento: o diálogo de "algo pendente" pergunta antes de recarregar
    const loading = wc.loadURL(hashUrl);
    // Só o hash mudou: o K não relê, precisa recarregar. Documento novo (ex.: a view estava no Web A): ele já lê ao iniciar
    if (sameDocument) loading.then(() => !wc.isDestroyed() && wc.reload(), () => {});
    else loading.catch(() => {});
  }

  /** Não lidas que a própria página informa (Telegram: navigator.setAppBadge, conversas não silenciadas). */
  setBadge(id, count) {
    const entry = this.entries.get(id);
    if (!entry) return;
    // Outlook chama setAppBadge() sem número a cada e-mail novo: vira um ponto (há novidade, sem contagem)
    if (count === 'dot') {
      entry.lastMessageAt = Date.now();
      this.emit('badge-dot', id);
      if (entry.dot && !entry.unread) return;
      entry.dot = true;
      this.emit('change', this.state());
      return;
    }
    const value = Math.max(0, Math.min(99999, Math.floor(Number(count) || 0)));
    if (value > entry.unread) entry.lastMessageAt = Date.now();
    if (entry.unread === value && !entry.dot) return;
    entry.unread = value;
    entry.dot = false;
    this.emit('change', this.state());
  }

  serviceOf(id) {
    return serviceOf(this.find(id));
  }

  zoom(delta) {
    const wc = this.activeWebContents();
    if (!wc) return;
    wc.setZoomLevel(delta === 0 ? 0 : Math.max(-3, Math.min(4, wc.getZoomLevel() + delta)));
  }

  devTools(id = this.activeId) {
    const entry = id ? this.entries.get(id) : null;
    if (entry) entry.view.webContents.toggleDevTools();
  }

  /**
   * Seletor de arquivos do Palette: intercepta o <input type=file> da página (protocolo do Chromium,
   * Page.setInterceptFileChooserDialog), abre o seletor desenhado pela barra lateral e entrega os arquivos
   * escolhidos ao WhatsApp com DOM.setFileInputFiles — nada de diálogo nativo (GTK/portal) no caminho.
   */
  installFileChooser(wc, account) {
    wc.debugger.on('message', (_event, method, params) => {
      if (method === 'Page.fileChooserOpened') this.onFileChooser(wc, params);
    });
    wc.debugger.on('detach', (_event, reason) => {
      if (!wc.isDestroyed() && reason !== 'target closed') console.warn(`[seletor] ${account.name}: protocolo desanexado (${reason}); volta a anexar no próximo carregamento`);
    });
    const enable = async () => {
      if (wc.isDestroyed()) return;
      try {
        if (!wc.debugger.isAttached()) wc.debugger.attach('1.3');
        await wc.debugger.sendCommand('Page.enable');
        await wc.debugger.sendCommand('DOM.enable');
        await wc.debugger.sendCommand('Page.setInterceptFileChooserDialog', { enabled: true });
      } catch (e) {
        console.warn(`[seletor] ${account.name}: interceptação indisponível:`, e.message);
      }
    };
    wc.on('did-finish-load', enable);
    if (this.popups.has(wc)) enable(); // janela do Outlook em about:blank escrita pela página: pode não haver did-finish-load
  }

  async onFileChooser(wc, params) {
    const { mode, backendNodeId } = params || {};
    let accept = '';
    try {
      const { node } = await wc.debugger.sendCommand('DOM.describeNode', { backendNodeId });
      const attrs = (node && node.attributes) || [];
      const i = attrs.indexOf('accept');
      if (i >= 0) accept = attrs[i + 1] || '';
    } catch {}
    this.win.webContents.focus();
    const files = await this.pickFiles({ accept, multiple: mode === 'selectMultiple' });
    if (wc.isDestroyed()) return;
    const owner = this.popups.has(wc) ? BrowserWindow.fromWebContents(wc) : null;
    if (owner && !owner.isDestroyed()) {
      // Pedido de uma janela do Outlook: o foco volta para ela — também quando o fechamento do seletor (shell:modal)
      // chamar focusActive logo em seguida (no X11 a ativação é assíncrona e a janela principal ainda se acha em foco)
      this.focusReturn = { win: owner, until: Date.now() + 1500 };
      owner.focus();
    } else this.focusActive();
    if (!files || !files.length) return; // cancelar = o WhatsApp fica como estava
    try {
      await wc.debugger.sendCommand('DOM.setFileInputFiles', { files, backendNodeId });
    } catch (e) {
      console.warn('[seletor] não foi possível entregar os arquivos:', e.message);
    }
  }

  /** Página de login (QR) vs. app logado; avisa (evento 'logged-out') quando uma conta vinculada cai. */
  setLoginState(id, loggedIn) {
    const entry = this.entries.get(id);
    if (!entry) return;
    if (loggedIn !== null && !entry.booted) setImmediate(() => this.refreshHiding(id)); // assentou: o prazo para esconder começa
    if (loggedIn !== null) entry.booted = true; // a página chegou às conversas ou à tela de entrada
    if (entry.loggedIn === loggedIn) return;
    const wasLoggedIn = entry.loggedIn === true;
    entry.loggedIn = loggedIn;
    const account = this.find(id);
    this.emit('diag', `estado conta="${account ? account.name : '?'}" ${loggedIn === true ? 'logada' : loggedIn === false ? 'precisa entrar' : 'carregando'}`);
    this.emit('change', this.state());
    if (wasLoggedIn && loggedIn === false) this.emit('logged-out', this.find(id));
  }

  /** Foto do perfil lida da própria página do WhatsApp (data URL pequena). */
  setPhoto(id, dataUrl) {
    const account = this.find(id);
    if (!account || !validImage(dataUrl) || account.photo === dataUrl) return;
    account.photo = dataUrl;
    this.changed();
  }

  setRinging(id, text, source = null) {
    const entry = this.entries.get(id);
    if (!entry) return;
    entry.ringing = text || 'Ligação recebida';
    if (source) entry.callSource = source;
    this.refreshHiding(id); // tocando: acorda na hora
    this.touchRinging(id);
    this.emit('change', this.state());
  }

  /** Re-arma o vigia do toque: só título (sem o preload confirmar) morre em 6,5 s sem novo título; com preload, 95 s. */
  touchRinging(id) {
    const entry = this.entries.get(id);
    if (!entry || !entry.ringing) return;
    clearTimeout(entry.ringTimer);
    entry.ringTimer = setTimeout(() => this.clearRinging(id), entry.callSource ? 95000 : 6500);
  }

  clearRinging(id) {
    const entry = this.entries.get(id);
    if (!entry) return;
    clearTimeout(entry.ringTimer);
    entry.callSource = null;
    if (!entry.ringing) return;
    entry.ringing = null;
    this.refreshHiding(id);
    this.emit('call-cleared', id);
    this.emit('change', this.state());
  }

  pushMuted(id) {
    const account = this.find(id);
    const entry = this.entries.get(id);
    if (account && entry && !entry.view.webContents.isDestroyed()) entry.view.webContents.send('wa:muted', !!account.muted);
  }

  applySpellLanguages(languages) {
    for (const account of this.accounts) applySpellLanguages(session.fromPartition(partitionOf(account)), languages);
  }

  /**
   * Menu de contexto dentro do WhatsApp: correções ortográficas, links, imagens e edição. No e-mail, "Abrir link" mostra
   * o servidor de destino (o texto do link pode enganar; o clique normal passa pelo aviso da tela).
   */
  showPageContextMenu(wc, params, { mail = false } = {}) {
    const items = [];
    if (params.misspelledWord) {
      const suggestions = (params.dictionarySuggestions || []).slice(0, 5);
      for (const word of suggestions) items.push({ label: word, click: () => wc.replaceMisspelling(word) });
      if (!suggestions.length) items.push({ label: 'Sem sugestões', enabled: false });
      items.push({ label: 'Adicionar ao dicionário', click: () => wc.session.addWordToSpellCheckerDictionary(params.misspelledWord) }, { type: 'separator' });
    }
    if (params.linkURL && /^https?:\/\//i.test(params.linkURL)) {
      let host = '';
      try {
        host = new URL(params.linkURL).host;
      } catch {}
      items.push(
        { label: mail && host ? `Abrir ${host.slice(0, 60)} no navegador` : 'Abrir link no navegador', click: () => shell.openExternal(params.linkURL) },
        { label: 'Copiar link', click: () => clipboard.writeText(params.linkURL) },
        { type: 'separator' },
      );
    }
    if (params.mediaType === 'image') items.push({ label: 'Copiar imagem', click: () => wc.copyImageAt(params.x, params.y) }, { type: 'separator' });
    if (params.isEditable) {
      items.push(
        { role: 'undo', label: 'Desfazer' },
        { role: 'redo', label: 'Refazer' },
        { type: 'separator' },
        { role: 'cut', label: 'Recortar' },
        { role: 'copy', label: 'Copiar' },
        { role: 'paste', label: 'Colar' },
        { role: 'pasteAndMatchStyle', label: 'Colar sem formatação' },
        { role: 'selectAll', label: 'Selecionar tudo' },
      );
    } else if (params.selectionText) {
      items.push(
        { role: 'copy', label: 'Copiar' },
        { label: 'Pesquisar no Google', click: () => shell.openExternal(`https://www.google.com/search?q=${encodeURIComponent(params.selectionText.trim())}`) },
      );
    }
    if (this.isDev) items.push({ type: 'separator' }, { label: 'Inspecionar', click: () => wc.inspectElement(params.x, params.y) });
    while (items.length && items[items.length - 1].type === 'separator') items.pop();
    if (!items.length) return;
    Menu.buildFromTemplate(items).popup({ window: BrowserWindow.fromWebContents(wc) || this.win });
  }
}

module.exports = { AccountManager, sanitizeAccount, serviceOf, homeUrlOf, MAIL_HOME };
