'use strict';
// Preload das views das contas — WhatsApp Web e Telegram Web K (mundo isolado; a página não enxerga nada daqui). O
// serviço vem de --palette-service (additionalArguments da view). Faz isto:
// 1. Envolve window.Notification no mundo da página para (a) avisar o processo principal quando a
//    notificação é clicada — a janela vem para frente já na conta certa — e (b) silenciar a conta:
//    as notificações viram objetos inertes, sem o WhatsApp perceber (ele continua achando que tem
//    permissão, então não mostra o aviso "ative as notificações").
// 2. Detecta ligação recebida por um poll de 1 s (callSnapshot): botão [data-testid=voip-accept-call-button] do
//    mini player, título da aba "Ligação de voz/vídeo recebida de X" (CALL_RE) — a Notification da página só dá o
//    nome. Avisa o main (wa:incoming-call / wa:call-ended após 3 s sem sinal), que marca a conta, mostra a
//    janelinha e, opcionalmente, troca para ela; atender/recusar (wa:call-action) clica o botão do WhatsApp.
// 3. A comunicação página → preload sai por eventos DOM e atributos; não há ponte exposta no window.
// 4. Diagnóstico do colar e dos quadros: o WhatsApp só conclui o envio de um print colado depois de um quadro
//    (requestAnimationFrame → ui_idle); sem quadros ele fica em "Rascunho". Cada colar com arquivo e cada Enter
//    conferem se a página está desenhando (wa:frames) — o main registra em calls.log e recupera a view.
// 5. Telegram (fatos lidos no código do Web K/A em 09/11/2026, ver AGENTS.md): não lidas pelo navigator.setAppBadge
//    interceptado (o nativo do Electron mexe no badge do app inteiro), PushManager apagado (o Electron não tem serviço
//    de push nem mostra notificação de service worker; sem ele o cliente usa new Notification da página), ligação pelo
//    popup .popup-call do Web K, login por #auth-pages/#page-chats e foto pelo avatarUri do localStorage.
const { ipcRenderer, webFrame } = require('electron');

const argService = (process.argv || []).map((a) => /^--palette-service=(\w+)$/.exec(a)).find(Boolean);
const OUTLOOK_HOSTS = /(^|\.)(outlook\.office\.com|outlook\.cloud\.microsoft|outlook\.live\.com|outlook\.office365\.com)$/;
const SERVICE = argService ? argService[1] : location.hostname === 'web.telegram.org' ? 'telegram' : OUTLOOK_HOSTS.test(location.hostname) ? 'outlook' : 'whatsapp';
const IS_TELEGRAM = SERVICE === 'telegram';
const IS_OUTLOOK = SERVICE === 'outlook';
const IS_WHATSAPP = SERVICE === 'whatsapp';
// Serviços que informam as não lidas pelo navigator.setAppBadge (o WhatsApp põe no título)
const BADGE_FROM_PAGE = IS_TELEGRAM || IS_OUTLOOK;

// pt-BR do WhatsApp Web: "Ligação de voz recebida (de X)" (título da aba, Notification e mini player); "chamada" fica por garantia
const CALL_RE = /(liga[çc][ãa]o|chamada|llamada|videollamada)[^.]{0,40}?(recebida|entrante)|incoming[^.]{0,30}?call|is calling|est[áa] (te )?(ligando|chamando)/i;
// Corpo da Notification de chamada do WhatsApp ("📞 Ligação de voz recebida", "Ligação de vídeo recebida de X" em grupo)
const CALL_BODY_RE = /^\W*((liga[çc][ãa]o|chamada) de (voz|v[ií]deo) recebida|incoming (voice|video) call|(video)?llamada( de (voz|video))? entrante)\b/i;

const STRIP_FSA = process.platform === 'linux';
const PATCH = `(() => {
  if (window.__palettePatched) return;
  window.__palettePatched = true;
  if (${STRIP_FSA}) for (const k of ['showOpenFilePicker', 'showSaveFilePicker', 'showDirectoryPicker']) { try { delete window[k]; if (k in window) Object.defineProperty(window, k, { value: undefined, configurable: true, writable: true }); } catch {} }
  // O navigator.setAppBadge nativo do Electron troca o número do Dock/barra do app inteiro: cada conta passaria por
  // cima do total do Palette. Vira um aviso para o preload (o número da conta); o nativo nunca é chamado.
  // Sem número (o Outlook chama setAppBadge() a cada e-mail novo) vira "dot": há novidade, sem contagem
  const setBadge = function setAppBadge(count) {
    document.documentElement.dataset.paletteBadge = count === undefined ? 'dot' : String(Math.max(0, Math.floor(Number(count) || 0)));
    document.dispatchEvent(new CustomEvent('palette:badge'));
    return Promise.resolve();
  };
  const clearBadge = function clearAppBadge() { return setBadge(0); };
  for (const [name, value] of [['setAppBadge', setBadge], ['clearAppBadge', clearBadge]]) {
    if (name in Navigator.prototype) try { Object.defineProperty(Navigator.prototype, name, { configurable: true, writable: true, value }); } catch {}
  }
  // Telegram testa 'PushManager' in window para escolher o caminho da notificação: sem ele usa new Notification na
  // página (o caminho do service worker não aparece no Electron) e não tenta assinar push (falha sem servidor de push)
  // Outlook: o e-mail novo só vira notificação por Web Push, que o Electron não tem; sem PushManager ele não insiste em
  // assinar (o aviso de e-mail novo vem do Palette, pelo setAppBadge)
  if (${IS_TELEGRAM || IS_OUTLOOK}) try { delete window.PushManager; } catch {}
  const Native = window.Notification;
  // Conta em segundo plano (não selecionada ou com diálogo aberto): a página se vê como aba em segundo plano — sem
  // foco e oculta — para o WhatsApp notificar e não marcar como lidas mensagens que ninguém viu. Conta na tela com a
  // janela do Palette em foco: a página se vê focada mesmo com o foco real na barra lateral (sem notificar o que o
  // usuário está olhando). Fora disso, vale o foco real.
  let background = false;
  let foreground = false;
  const nativeHasFocus = Document.prototype.hasFocus;
  const hiddenGet = Object.getOwnPropertyDescriptor(Document.prototype, 'hidden').get;
  const visibilityGet = Object.getOwnPropertyDescriptor(Document.prototype, 'visibilityState').get;
  Object.defineProperty(Document.prototype, 'hasFocus', { configurable: true, writable: true, value: function hasFocus() { return background ? false : foreground ? true : nativeHasFocus.call(this); } });
  Object.defineProperty(Document.prototype, 'hidden', { configurable: true, get() { return background ? true : hiddenGet.call(this); } });
  Object.defineProperty(Document.prototype, 'visibilityState', { configurable: true, get() { return background ? 'hidden' : visibilityGet.call(this); } });
  window.__paletteSetBackground = (value, focused) => {
    value = !!value;
    focused = !value && !!focused;
    const wasBackground = background;
    const wasForeground = foreground;
    background = value;
    foreground = focused;
    if (value !== wasBackground) document.dispatchEvent(new Event('visibilitychange'));
    if (value && !wasBackground) window.dispatchEvent(new Event('blur'));
    else if (focused && !wasForeground) window.dispatchEvent(new Event('focus'));
    else if (!focused && wasForeground && !value) window.dispatchEvent(new Event('blur'));
  };
  if (typeof Native !== 'function') return;
  const CALL_BODY_RE = ${CALL_BODY_RE.toString()};
  const inert = (title) => ({
    title, close() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent() { return false; },
    onclick: null, onclose: null, onerror: null, onshow: null,
  });
  const signalCall = (text) => {
    document.documentElement.dataset.paletteCall = String(text || '').slice(0, 120);
    document.dispatchEvent(new CustomEvent('palette:incoming-call'));
  };
  function PaletteNotification(title, options) {
    const body = String((options && options.body) || '');
    if (${IS_WHATSAPP} && CALL_BODY_RE.test(body)) signalCall(title); // só o corpo no formato do WhatsApp conta; o título é o nome do contato
    if (window.__paletteMuted) return inert(title);
    const account = window.__paletteAccountName;
    const shownTitle = account && !String(title).endsWith(' · ' + account) ? String(title) + ' · ' + account : title;
    document.documentElement.dataset.paletteNotified = JSON.stringify({ background, foreground });
    document.dispatchEvent(new CustomEvent('palette:notified'));
    const notification = new Native(shownTitle, options);
    notification.addEventListener('click', () => document.dispatchEvent(new CustomEvent('palette:notification-click')));
    return notification;
  }
  PaletteNotification.prototype = Native.prototype;
  Object.defineProperty(PaletteNotification, 'permission', { get: () => Native.permission });
  Object.defineProperty(PaletteNotification, 'maxActions', { get: () => Native.maxActions });
  PaletteNotification.requestPermission = (...args) => Native.requestPermission(...args);
  window.Notification = PaletteNotification;
})();`;

webFrame.executeJavaScript(PATCH).catch(() => {});

document.addEventListener('palette:notification-click', () => ipcRenderer.send('wa:notification-click'));

ipcRenderer.on('wa:muted', (_event, muted) => {
  webFrame.executeJavaScript(`window.__paletteMuted = ${muted ? 'true' : 'false'};`).catch(() => {});
});
ipcRenderer.on('wa:background', (_event, background, focused, name) => {
  webFrame.executeJavaScript(`window.__paletteAccountName = ${JSON.stringify(String(name || ''))}; window.__paletteSetBackground && window.__paletteSetBackground(${background ? 'true' : 'false'}, ${focused ? 'true' : 'false'});`).catch(() => {});
});
document.addEventListener('palette:notified', () => ipcRenderer.send('wa:notified', document.documentElement.dataset.paletteNotified || ''));


// ---------- chamada recebida ----------
// Fonte da verdade é a UI do próprio WhatsApp Web (lida nos bundles em 25/10/2026): o mini player da chamada recebida
// nasce DENTRO da página com data-testid estáveis (voip-accept-call-button, voip-reject-call-button,
// voip-call-header-name, voip-call-participant-info-call-state-text), o título da aba alterna a cada 2 s com
// "Ligação de voz recebida de X" enquanto toca, e sai uma Notification "X — Ligação de voz recebida" (quando passa
// por window.Notification). Um poll leve de 1 s decide começo e fim do toque; nada de heurística de MutationObserver.
const ACCEPT_SELECTOR = '[data-testid="voip-accept-call-button"]';
const REJECT_SELECTOR = '[data-testid="voip-reject-call-button"]';
const CALL_NAME_SELECTOR = '[data-testid="voip-call-header-name"]';
const CALL_STATE_SELECTOR = '[data-testid="voip-call-participant-info-call-state-text"]';
// Telegram Web K: ligação recebida é um popup na página com classes globais (call/index.tsx, call/button.tsx); enquanto
// toca o container tem two-button-rows; Aceitar é .call-button-green (fica disabled e escondido depois), Recusar é
// .call-button-red; os dois respondem a .click(). O toque é <audio name="incoming" loop> em #audio-asset-player.
const TG_INCOMING = '.popup-call .popup-container.call.two-button-rows';
const TG_ACCEPT = '.call-button-green:not([disabled])';
const TG_DECLINE = '.call-button-red';
const TG_RING = '#audio-asset-player audio[name="incoming"]';
const ACCEPT_RE = /aceitar|atender|accept|answer|aceptar|contestar/i;
const DECLINE_RE = /recusar|decline|reject|rechazar/i;
let ringing = null; // { since, text }
let callMisses = 0;
let callNotificationAt = 0;
let callNotificationText = '';
let callTitleAt = 0;
let callTitleCaller = '';
let callTitleKind = '';
// Depois de Atender/Recusar o botão continua na tela (desabilitado) enquanto o WhatsApp pede o microfone e conecta, e o
// título ainda alterna: isso não é outra chamada. Sem a trava, o toque e a janelinha voltavam e um novo Atender não
// fazia nada. Solta quando botão e título somem por 4,5 s ou em 20 s (Atender que falhou volta a tocar).
let actedUntil = 0;
let actedSeen = 0;
let actedAccept = false; // a última ação foi Atender (Recusar não abre ligação)

const callKind = (text) => (/v[ií]deo/i.test(text || '') ? 'Ligação de vídeo recebida' : 'Ligação de voz recebida');

function telegramCallSnapshot() {
  const box = document.querySelector(TG_INCOMING);
  const acceptEl = box && box.querySelector(TG_ACCEPT);
  const accept = acceptEl && acceptEl.getClientRects().length ? acceptEl : null;
  const ring = document.querySelector(TG_RING);
  const now = Date.now();
  if (ringing && ringing.sawButton && !accept) return null; // o popup deixou de tocar: atendida, recusada ou perdida
  if (now < actedUntil) {
    if (accept) actedSeen = now;
    if (now - actedSeen < 4500) return null;
    actedUntil = 0;
  }
  if (!accept && !(box && ring && !ring.paused)) return null;
  const caller = ((box && box.querySelector('.call-title')) || {}).textContent || '';
  return { text: caller.trim() ? `Ligação recebida · ${caller.trim()}` : 'Ligação recebida', button: !!accept };
}

function callSnapshot() {
  if (IS_TELEGRAM) return telegramCallSnapshot();
  if (!IS_WHATSAPP) return null; // Outlook: sem ligação
  const acceptEl = document.querySelector(ACCEPT_SELECTOR);
  const accept = acceptEl && acceptEl.getClientRects().length ? acceptEl : null; // só conta se estiver na tela
  const title = document.title || '';
  const now = Date.now();
  if (ringing && ringing.sawButton && !accept) return null; // o mini player apareceu e sumiu: atendida, recusada ou ignorada
  if (now < actedUntil) {
    if (accept || CALL_RE.test(title)) actedSeen = now;
    if (now - actedSeen < 4500) return null;
    actedUntil = 0;
  }
  if (CALL_RE.test(title)) {
    // o WhatsApp alterna o título (2 s normal, 2 s chamada): vale como sinal por 4,5 s depois da última vez visto
    callTitleAt = now;
    callTitleCaller = title.replace(/^.*?(recebida|entrante|call)\s*(de|from|von)?\s*/i, '').trim();
    callTitleKind = title;
  }
  const recentTitle = now - callTitleAt < 4500;
  // A Notification da página só dá o nome do contato: quem começa e mantém o toque é o que só o WhatsApp controla
  // (botão do mini player ou título da aba) — uma mensagem cujo texto fale de ligação não vira chamada falsa
  if (!accept && !recentTitle) return null;
  const name = ((document.querySelector(CALL_NAME_SELECTOR) || {}).textContent || '').trim();
  const state = ((document.querySelector(CALL_STATE_SELECTOR) || {}).textContent || '').trim();
  const caller = name || (recentTitle ? callTitleCaller : '') || callNotificationText;
  const kind = callKind(`${state} ${recentTitle ? callTitleKind : ''} ${callNotificationText}`);
  return { text: caller ? `${kind} · ${caller}` : kind, button: !!accept };
}

// Ligação em curso (1.7): a conta que está numa ligação atendida e sem janela própria não pode ser escondida de verdade
// nem passar pela liberação de memória (o som não basta: some uns 2 s depois de a outra ponta ficar calada). Telegram
// (Web K, lido no código do tweb): a classe is-calling no body, que a faixa do topo põe enquanto existe ligação 1:1 ou
// em grupo e tira só quando ela termina (topbarCall.tsx) — fechar o popup no X não desliga a ligação —, ou o popup de
// ligação aberto: o 1:1 (.popup-call) em qualquer estado, tocando, conectando, em curso, e o da ligação em grupo ou
// chat de voz (.popup-group-call). WhatsApp: a interface de ligação da página (algum [data-testid^="voip-"] com tamanho
// na tela; os contêineres vazios de portal não contam). Depois de Atender, a trava acima (actedUntil) conta como
// ligação até a interface sumir. Vai ao main só na mudança (e uma vez na carga, para a página nova desfazer um "sim"
// que tenha chegado da anterior).
let inCall = null;
function callUiShown() {
  if (IS_TELEGRAM) return !!(document.body && document.body.classList.contains('is-calling')) || !!document.querySelector('.popup-call, .popup-group-call');
  if (!IS_WHATSAPP) return false;
  for (const el of document.querySelectorAll('[data-testid^="voip-"]')) {
    if (/portal/i.test(el.getAttribute('data-testid') || '')) continue;
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) return true;
  }
  return false;
}
function pollInCall() {
  const now = callUiShown() || (actedAccept && Date.now() < actedUntil);
  if (now === inCall) return;
  inCall = now;
  ipcRenderer.send('wa:in-call', now);
}

function stopRinging() {
  if (!ringing) return;
  ringing = null;
  callMisses = 0;
  callNotificationAt = 0;
  callNotificationText = '';
  callTitleAt = 0;
  ipcRenderer.send('wa:call-ended');
}

function pollCall() {
  const snap = callSnapshot();
  if (snap) {
    callMisses = 0;
    if (!ringing) {
      ringing = { since: Date.now(), text: snap.text, sawButton: snap.button };
      ipcRenderer.send('wa:incoming-call', snap.text);
    } else if (snap.button) ringing.sawButton = true;
    if (ringing && snap.text !== ringing.text && snap.text.length > ringing.text.length) {
      ringing.text = snap.text; // o nome do contato chegou depois do primeiro sinal
      ipcRenderer.send('wa:incoming-call', snap.text);
    }
    return;
  }
  if (ringing && ++callMisses >= 3) stopRinging(); // 3 s sem botão, título ou notificação: atendida, recusada ou perdida
}

// Ritmo do poll (1.7): a conta escondida de verdade tem de continuar no 1 s (ligação, login, vigia de carga). Guarda os
// intervalos dos últimos 4 min (smoke) e o maior desde a última linha "memória" do calls.log, sem os buracos de sono
// (> 5 min). Só números; vai junto da resposta wa:mem.
const POLL_RING = 240;
const pollRing = []; // [fim, intervalo] em ms
let pollLast = 0;
let pollMaxLine = 0;
function notePoll() {
  const now = Date.now();
  if (pollLast) {
    const gap = now - pollLast;
    pollRing.push([now, gap]);
    if (pollRing.length > POLL_RING) pollRing.shift();
    if (gap <= 300000 && gap > pollMaxLine) pollMaxLine = gap;
  }
  pollLast = now;
}
setInterval(() => {
  notePoll();
  pollCall();
  pollInCall();
}, 1000);

// Conta escondida de verdade (1.7): o main pede (wa:trim) para liberar o que a página refaz sozinha — o cache de
// recursos do Blink (imagens decodificadas, folhas de estilo, scripts) e um aviso de pouca memória ao V8 e ao Blink
// (webFrame.clearCache). Só com a conta escondida e quieta (sem toque, som, janela, carga nem mensagem há 30 s).
ipcRenderer.on('wa:trim', (_event, token) => {
  const blink = () => {
    try {
      return process.getBlinkMemoryInfo().allocated;
    } catch {
      return null;
    }
  };
  const before = blink();
  try {
    webFrame.clearCache();
  } catch {}
  ipcRenderer.send('wa:trim-done', String(token), { before, after: blink() });
});

// Linha "memória" do calls.log (1.7): o main pede (wa:mem) e o preload responde só números do próprio processo — o
// privado (≈ a coluna "Memória" do Monitor de Atividade), o heap do V8 (a página inteira: o isolate é um só) e o Blink.
ipcRenderer.on('wa:mem', (_event, token, opts) => {
  const o = opts && typeof opts === 'object' ? opts : {};
  const since = Number(o.since) || 0;
  let recentMax = 0;
  let recentN = 0;
  for (const [end, gap] of pollRing) {
    if (end - gap < since) continue;
    recentN++;
    if (gap > recentMax) recentMax = gap;
  }
  const reply = (data) => ipcRenderer.send('wa:mem', String(token), data);
  Promise.resolve()
    .then(() => process.getProcessMemoryInfo())
    .then(
      (info) => {
        const heap = process.getHeapStatistics();
        const blink = process.getBlinkMemoryInfo();
        reply({ private: info.private, heapUsed: heap.usedHeapSize, heapTotal: heap.totalHeapSize, blink: blink.allocated, pollMax: pollMaxLine, pollRecentMax: recentMax, pollRecentN: recentN });
        if (o.line) pollMaxLine = 0;
      },
      () => reply(null),
    );
});

// Notification da página com texto de chamada (o proxy avisa por evento DOM): entra como sinal por 12 s
document.addEventListener('palette:incoming-call', () => {
  callNotificationAt = Date.now();
  callNotificationText = (document.documentElement.dataset.paletteCall || '').trim();
  pollCall();
});

// Atender/recusar pela janelinha do Palette: clica no botão do próprio WhatsApp (seletor exato; senão, rótulo dentro
// da UI de chamada). Nunca procura no documento inteiro, para não clicar em outra coisa.
const clickable = (el) => (el && !el.matches('button, [role="button"]') ? el.querySelector('button, [role="button"]') || el.closest('button, [role="button"]') || el : el);
ipcRenderer.on('wa:call-action', (_event, action) => {
  const re = action === 'accept' ? ACCEPT_RE : DECLINE_RE;
  const label = (el) => `${el.getAttribute('aria-label') || ''} ${el.getAttribute('title') || ''} ${el.textContent || ''}`;
  let target;
  if (IS_TELEGRAM) {
    const box = document.querySelector(TG_INCOMING);
    target = box && box.querySelector(action === 'accept' ? TG_ACCEPT : TG_DECLINE);
  } else {
    const exact = clickable(document.querySelector(action === 'accept' ? ACCEPT_SELECTOR : REJECT_SELECTOR));
    const fallback = () => Array.from(document.querySelectorAll('[data-testid^="voip-"] button, [data-testid^="voip-"][role="button"], button[data-testid^="voip-"]')).find((el) => re.test(label(el)));
    target = exact || fallback();
  }
  if (target) {
    target.click();
    actedUntil = Date.now() + 20000;
    actedSeen = Date.now();
    actedAccept = action === 'accept';
    stopRinging(); // o usuário agiu: encerra o toque na hora
  }
  ipcRenderer.send('wa:call-action-result', action, !!target);
});

// ---------- colar e quadros ----------
// O mundo isolado vê os mesmos eventos DOM da página. Só olha kind/type dos itens: ler .files ou getAsFile() faria o
// Chromium buscar a imagem na área de transferência de novo, e isso pesaria justamente no colar de um print
let probing = false;
function probeFrames(reason, reportOk) {
  if (probing) return;
  probing = true;
  let done = false;
  const finish = (ok) => {
    if (done) return;
    done = true;
    probing = false;
    if (!ok || reportOk) ipcRenderer.send('wa:frames', reason, ok, document.visibilityState);
  };
  requestAnimationFrame(() => finish(true));
  // Página ocupada (tarefa longa) atrasa o timer junto com o quadro: nesse caso dá mais uma chance antes de acusar
  const started = performance.now();
  let retried = false;
  const check = () => {
    if (done) return;
    if (!retried && performance.now() - started > 2000) {
      retried = true;
      setTimeout(check, 1000);
      return;
    }
    finish(false);
  };
  setTimeout(check, 1500);
}
document.addEventListener(
  'paste',
  (event) => {
    const data = event.clipboardData;
    const kinds = data ? Array.from(data.items, (item) => [item.kind, item.type]) : [];
    const items = kinds.slice(0, 8).map(([kind, type]) => `${kind}:${type}`);
    const files = kinds.filter(([kind]) => kind === 'file').length;
    ipcRenderer.send('wa:paste', { items, files, editable: !!(event.target && event.target.isContentEditable) });
    if (files) setTimeout(() => probeFrames('colar', true), 300);
  },
  true,
);
document.addEventListener(
  'keydown',
  (event) => {
    if (event.key === 'Enter' && !event.shiftKey) setTimeout(() => probeFrames('enviar', false), 300);
  },
  true,
);
ipcRenderer.on('wa:frame-probe', (_event, reason) => probeFrames(String(reason || 'vigia'), false));

// ---------- link do Telegram com a conta já aberta ----------
// O K deixa o appImManager no window (MOUNT_CLASS_TO = window) e a rota #?tgaddr usa appImManager.openUrl: chama o
// mesmo método no mundo da página. Sem ele (versão nova do K), o main recarrega com o hash.
ipcRenderer.on('wa:open-tg', (_event, link) => {
  if (!IS_TELEGRAM) return;
  webFrame
    .executeJavaScript(`(() => { try { const m = window.appImManager; if (m && typeof m.openUrl === 'function') { m.openUrl(${JSON.stringify(String(link))}); return true; } } catch {} return false; })()`)
    .then(
      (ok) => ipcRenderer.send('wa:open-tg-result', ok === true),
      () => ipcRenderer.send('wa:open-tg-result', false),
    );
});

// ---------- não lidas do Telegram ----------
document.addEventListener('palette:badge', () => {
  if (!BADGE_FROM_PAGE || isPopup) return;
  const value = document.documentElement.dataset.paletteBadge;
  ipcRenderer.send('wa:badge', value === 'dot' ? 'dot' : Number(value) || 0);
});

/**
 * Outlook: o título é "{pasta} - {nome} - Outlook" com a conta aberta, "Outlook" no carregamento e "Microsoft
 * Authentication" enquanto o login volta; nas páginas de login da Microsoft (ou do servidor da empresa) precisa entrar.
 */
function outlookWaitsForUser() {
  for (const node of document.querySelectorAll('select, input:not([type=hidden]), button[type=submit]')) if (node.getClientRects().length) return true;
  return false;
}

let outlookSeenLoggedIn = false;
function outlookLoginState() {
  if (location.protocol !== 'https:') return null; // página offline do Palette, about:blank
  if (!OUTLOOK_HOSTS.test(location.hostname)) return false;
  // pt-BR usa travessão em alguns módulos ("Calendário – Nome – Outlook"); uma vez logado nesta página, títulos
  // intermediários ("Outlook" ao trocar de módulo) não voltam a "carregando".
  if (/ [-–—] .+ [-–—] Outlook$/.test(document.title)) outlookSeenLoggedIn = true;
  return outlookSeenLoggedIn ? true : null;
}

// ---------- estado de login (QR code x app logado) e foto do perfil ----------
/** true = logado, false = precisa entrar (QR/telefone), null = carregando ou não dá para saber. */
function telegramLoginState() {
  // Web K: o esqueleto #page-chats vem no HTML com display:none e só aparece logado, quando o body perde has-auth-pages.
  // #auth-pages é o fluxo de entrada; também abre por cima ao adicionar uma conta interna (aí o body já não tem a classe).
  const body = document.body;
  const chats = document.getElementById('page-chats');
  if (body && chats && chats.style.display !== 'none' && !body.classList.contains('has-auth-pages')) return true;
  if (body && document.getElementById('auth-pages') && body.classList.contains('has-auth-pages')) return false;
  // Web A, se o usuário trocar de versão dentro do Telegram
  if (document.querySelector('#Main .chat-list .ListItem')) return true;
  if (document.querySelector('#auth-qr-form, #auth-phone-number-form, #auth-code-form, #auth-password-form')) return false;
  return null;
}

let lastLogin;
function checkLogin() {
  let state;
  if (IS_TELEGRAM) state = telegramLoginState();
  else if (IS_OUTLOOK) state = outlookLoginState();
  else {
    const loggedIn = !!document.querySelector('#pane-side, #side');
    const heading = document.querySelector('h1, h2');
    const loggedOut = !loggedIn && (!!document.querySelector('div[data-ref]') || /escaneie|scan to log in|escanea para/i.test(heading ? heading.textContent : ''));
    state = loggedIn ? true : loggedOut ? false : null;
  }
  if (state === lastLogin) return;
  lastLogin = state;
  ipcRenderer.send('wa:login-state', state);
  if (state === true && !IS_OUTLOOK && !(IS_TELEGRAM ? lastTelegramPhoto : lastPhotoHash)) setTimeout(sendProfilePhoto, 8000); // depois disso, só a cada 10 min
}

/** Telegram (K e A): a foto pequena do próprio usuário fica em data: URL no localStorage, chave account<slot>. */
let lastTelegramPhoto = null;
function telegramPhoto() {
  try {
    const slot = Number(new URLSearchParams(location.search).get('account')) || 1;
    const raw = localStorage.getItem(`account${slot}`);
    const uri = raw && JSON.parse(raw).avatarUri;
    return typeof uri === 'string' && /^data:image\/(png|jpeg);base64,/.test(uri) ? uri : null;
  } catch {
    return null; // com código de acesso local o Telegram cifra esses dados
  }
}

/** Avatar do próprio usuário na navegação do WhatsApp (botão "Você"/"Perfil", imagem blob da mesma origem). */
function findProfilePhoto() {
  for (const img of document.querySelectorAll('img[src^="blob:"]')) {
    const holder = img.closest('[aria-label], [title]');
    const label = holder ? holder.getAttribute('aria-label') || holder.getAttribute('title') || '' : '';
    if (/^(você|you|tú|usted|perfil|profile|foto do perfil|profile photo)$/i.test(label.trim())) return img;
  }
  return null;
}

// Hash perceptual 8x8 (média de cinza): a mesma foto em outra resolução dá quase o mesmo hash, então o avatar
// só é trocado quando a foto realmente muda (trocar à toa fazia o avatar piscar).
function photoHash(canvas) {
  const small = document.createElement('canvas');
  small.width = small.height = 8;
  const ctx = small.getContext('2d');
  ctx.drawImage(canvas, 0, 0, 8, 8);
  const d = ctx.getImageData(0, 0, 8, 8).data;
  const gray = [];
  let sum = 0;
  for (let i = 0; i < 64; i++) {
    const g = d[i * 4] * 0.299 + d[i * 4 + 1] * 0.587 + d[i * 4 + 2] * 0.114;
    gray.push(g);
    sum += g;
  }
  const avg = sum / 64;
  return gray.map((g) => (g >= avg ? '1' : '0')).join('');
}
const hamming = (a, b) => {
  let n = 0;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) n++;
  return n;
};

let lastPhotoHash = null;
function sendProfilePhoto() {
  if (IS_OUTLOOK) return; // sem foto do perfil por enquanto
  if (IS_TELEGRAM) {
    const uri = telegramPhoto();
    if (uri && uri !== lastTelegramPhoto) {
      lastTelegramPhoto = uri;
      ipcRenderer.send('wa:profile-photo', uri);
    }
    return;
  }
  const img = findProfilePhoto();
  if (!img || !img.complete || !img.naturalWidth) return;
  try {
    const size = 96;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    const side = Math.min(img.naturalWidth, img.naturalHeight);
    canvas.getContext('2d').drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, size, size);
    const hash = photoHash(canvas);
    if (lastPhotoHash && hamming(hash, lastPhotoHash) <= 6) return;
    lastPhotoHash = hash;
    ipcRenderer.send('wa:profile-photo', canvas.toDataURL('image/jpeg', 0.85));
  } catch {}
}

// Pop-out da ligação e outras janelas abertas pela conta não têm lista de conversas: não falam pelo login da conta
const isPopup = !!window.opener || location.pathname.startsWith('/call');
// ---------- inicialização da página (vigia de carga presa) ----------
// O WhatsApp Web recarrega sozinho (ex.: ≥ 1000 mensagens acumuladas na noite → refreshWindow("open_tab_limit")); se a
// recarga pega a rede voltando do sono e um arquivo dele falha, ele fica para sempre na tela de carregamento — não tem
// recuperação própria (Bootloader sem nova tentativa). O main recarrega a conta se o estado não andar (wa:boot).
// Sinais do DOM lidos no código do WhatsApp Web em 04/12/2026 (ver AGENTS.md).
function bootState() {
  if (IS_TELEGRAM || IS_OUTLOOK) {
    const s = IS_TELEGRAM ? telegramLoginState() : outlookLoginState();
    // Outlook: tela do próprio Outlook esperando uma escolha (idioma e fuso na primeira entrada, verificação da conta) não
    // está presa — a tela de carregamento dele não tem campos. Só para o vigia: a barra não ganha o "!".
    if (s === null && IS_OUTLOOK && document.readyState === 'complete' && outlookWaitsForUser()) return { state: 'entrar', sig: '' };
    return s === null ? { state: 'carregando', sig: `${document.readyState}|${document.title}` } : { state: s ? 'pronto' : 'entrar', sig: '' };
  }
  if (document.querySelector('#pane-side')) return { state: 'pronto', sig: '' };
  if (document.querySelector('div[data-ref]')) return { state: 'entrar', sig: '' };
  const popup = document.querySelector('[data-testid="confirm-popup"]');
  if (popup) return { state: 'erro', sig: (popup.textContent || '').replace(/\s+/g, ' ').slice(0, 60) };
  const loading = document.querySelector('[data-testid="wa-web-loading-screen"]');
  if (loading) {
    const progress = loading.querySelector('progress');
    return { state: 'carregando', sig: `${progress ? progress.value : ''}|${(loading.textContent || '').replace(/\s+/g, ' ').slice(0, 60)}` };
  }
  if (document.getElementById('wa_web_initial_startup') && !document.getElementById('app')) return { state: 'nunca montou', sig: '' };
  return { state: 'carregando', sig: document.readyState };
}
let lastBoot = '';
function checkBoot() {
  const { state, sig } = bootState();
  const key = `${state}|${sig}`;
  if (key === lastBoot) return;
  lastBoot = key;
  ipcRenderer.send('wa:boot', state, sig); // sig só serve para o main saber se a tela andou; não vai para o log
}

// O WhatsApp guarda no sessionStorage o motivo das recargas que ele mesmo faz; lido antes dos scripts dele (que
// apagam o wa_crash_reload_reason). Só o motivo e a hora vão para o calls.log.
if (IS_WHATSAPP && !isPopup) {
  for (const key of ['wa_web_last_reload', 'wa_crash_reload_reason']) {
    try {
      const raw = sessionStorage.getItem(key);
      if (!raw) continue;
      const data = JSON.parse(raw);
      const reason = String((data && (data.reason || data.r)) || '?').slice(0, 40);
      const ts = Number(data && (data.ts || data.t)) || 0;
      ipcRenderer.send('wa:reload-reason', key, reason, ts);
    } catch {}
  }
}

window.addEventListener('DOMContentLoaded', () => {
  if (isPopup) return;
  setTimeout(checkLogin, 2500);
  setInterval(checkLogin, 5000);
  checkBoot();
  setInterval(checkBoot, 5000);
  setInterval(sendProfilePhoto, 10 * 60 * 1000);
});
