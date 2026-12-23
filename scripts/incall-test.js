'use strict';
// Testes da ligação em curso do preload das contas (1.7), sem Electron: node scripts/incall-test.js (< 1 s;
// INCALL_ROOT=<pasta com src/> testa outra versão). Roda o src/preload/account.js inteiro num vm, com um DOM falso e o
// electron falso, e anda o poll de 1 s à mão (relógio falso): o que vai ao main por wa:in-call em cada estado da página.
//   Telegram (Web K, lido no código do tweb): ligação 1:1 com o popup aberto (.popup-call, tocando ou em curso), com o
//   popup fechado no X e a ligação seguindo (só a faixa do topo: body.is-calling), ligação em grupo ou chat de voz
//   (.popup-group-call); nada disso = false. WhatsApp: interface de ligação com tamanho, portal vazio, Atender/Recusar.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = process.env.INCALL_ROOT ? path.resolve(process.env.INCALL_ROOT) : path.join(__dirname, '..');
let passed = 0;
let failed = 0;
const check = (name, cond, detail) => {
  if (cond) passed++;
  else {
    failed++;
    console.log(`FALHOU ${name}${detail !== undefined ? ` — ${JSON.stringify(detail).slice(0, 400)}` : ''}`);
  }
};

// ---------- DOM falso: elementos, classes, atributos, tamanho e seletores simples (lista, descendente, composto) ----------
function parseCompound(text) {
  const parts = [];
  let rest = text;
  while (rest.length) {
    let m;
    if ((m = /^[a-zA-Z][\w-]*/.exec(rest))) parts.push({ tag: m[0].toLowerCase() });
    else if ((m = /^#([\w-]+)/.exec(rest))) parts.push({ id: m[1] });
    else if ((m = /^\.([\w-]+)/.exec(rest))) parts.push({ cls: m[1] });
    else if ((m = /^\[([\w-]+)(?:(\^?=)"([^"]*)")?\]/.exec(rest))) parts.push({ attr: m[1], op: m[2] || null, value: m[3] });
    else if ((m = /^:not\(([^()]+)\)/.exec(rest))) parts.push({ not: parseCompound(m[1]) });
    else throw new Error(`seletor não suportado pelo DOM falso: ${text}`);
    rest = rest.slice(m[0].length);
  }
  return parts;
}
const parseSelector = (sel) =>
  String(sel)
    .split(',')
    .map((s) => s.trim().split(/\s+/).map(parseCompound));
function matchesCompound(el, parts) {
  return parts.every((p) => {
    if (p.tag) return el.tag === p.tag;
    if (p.id) return el.id === p.id;
    if (p.cls) return el.classList.contains(p.cls);
    if (p.attr) {
      const v = el.getAttribute(p.attr);
      if (v === null) return false;
      if (!p.op) return true;
      return p.op === '=' ? v === p.value : v.startsWith(p.value);
    }
    if (p.not) return !matchesCompound(el, p.not);
    return false;
  });
}
function matchesComplex(el, chain) {
  if (!matchesCompound(el, chain[chain.length - 1])) return false;
  let i = chain.length - 2;
  let node = el.parentNode;
  while (i >= 0 && node) {
    if (matchesCompound(node, chain[i])) i--;
    node = node.parentNode;
  }
  return i < 0;
}
class El {
  constructor(tag, opts = {}) {
    this.tag = tag;
    this.id = opts.id || '';
    this.classes = new Set(opts.cls || []);
    this.attrs = { ...(opts.attrs || {}) };
    this.size = opts.size || [0, 0];
    this.text = opts.text || '';
    this.children = [];
    this.parentNode = null;
    this.onClick = opts.onClick || null;
    this.paused = opts.paused !== undefined ? opts.paused : true;
    const classes = this.classes;
    this.classList = { contains: (c) => classes.has(c), add: (...c) => c.forEach((x) => classes.add(x)), remove: (...c) => c.forEach((x) => classes.delete(x)) };
  }
  append(...kids) {
    for (const k of kids) {
      k.parentNode = this;
      this.children.push(k);
    }
    return this;
  }
  remove() {
    if (!this.parentNode) return;
    this.parentNode.children = this.parentNode.children.filter((c) => c !== this);
    this.parentNode = null;
  }
  getAttribute(name) {
    if (name === 'id') return this.id || null;
    if (name === 'class') return [...this.classes].join(' ') || null;
    return Object.prototype.hasOwnProperty.call(this.attrs, name) ? String(this.attrs[name]) : null;
  }
  get disabled() {
    return this.getAttribute('disabled') !== null;
  }
  get textContent() {
    return this.text + this.children.map((c) => c.textContent).join('');
  }
  descendants() {
    const out = [];
    const walk = (n) => n.children.forEach((c) => (out.push(c), walk(c)));
    walk(this);
    return out;
  }
  querySelectorAll(sel) {
    const list = parseSelector(sel);
    return this.descendants().filter((el) => list.some((chain) => matchesComplex(el, chain)));
  }
  querySelector(sel) {
    return this.querySelectorAll(sel)[0] || null;
  }
  matches(sel) {
    return parseSelector(sel).some((chain) => matchesComplex(this, chain));
  }
  closest(sel) {
    for (let n = this; n; n = n.parentNode) if (n.matches && n.matches(sel)) return n;
    return null;
  }
  getBoundingClientRect() {
    return { x: 0, y: 0, width: this.size[0], height: this.size[1] };
  }
  getClientRects() {
    return this.size[0] > 0 && this.size[1] > 0 ? [this.getBoundingClientRect()] : [];
  }
  click() {
    if (this.onClick) this.onClick(this);
  }
}
const h = (tag, opts, ...kids) => new El(tag, opts).append(...kids);

// ---------- o preload de verdade num vm ----------
const src = fs.readFileSync(path.join(root, 'src', 'preload', 'account.js'), 'utf8');
function load(service) {
  let clock = 1_000_000;
  const sent = [];
  const handlers = {};
  const intervals = [];
  const html = new El('html');
  const body = new El('body');
  html.append(body);
  const document = {
    body,
    documentElement: { dataset: {} },
    title: service === 'telegram' ? 'Telegram Web' : 'WhatsApp',
    readyState: 'complete',
    querySelector: (sel) => html.querySelector(sel),
    querySelectorAll: (sel) => html.querySelectorAll(sel),
    getElementById: (id) => html.descendants().find((el) => el.id === id) || null,
    addEventListener() {},
    dispatchEvent() {
      return true;
    },
  };
  class FakeDate extends Date {
    static now() {
      return clock;
    }
  }
  const electron = {
    ipcRenderer: { send: (channel, ...args) => sent.push([channel, ...args]), on: (channel, fn) => (handlers[channel] = fn) },
    webFrame: { executeJavaScript: () => Promise.resolve(), clearCache() {} },
  };
  const context = {
    require: (name) => {
      if (name === 'electron') return electron;
      throw new Error(`require inesperado: ${name}`);
    },
    process: { argv: ['electron', `--palette-service=${service}`], platform: 'linux' },
    location: service === 'telegram' ? { hostname: 'web.telegram.org', pathname: '/k/', href: 'https://web.telegram.org/k/' } : { hostname: 'web.whatsapp.com', pathname: '/', href: 'https://web.whatsapp.com/' },
    window: { opener: null, addEventListener() {} },
    document,
    sessionStorage: { getItem: () => null },
    navigator: {},
    console,
    Date: FakeDate,
    setInterval: (fn, ms) => intervals.push({ fn, ms }),
    clearInterval() {},
    setTimeout: () => 0,
    clearTimeout() {},
    requestAnimationFrame: () => 0,
    performance: { now: () => clock },
    Event: class {},
    CustomEvent: class {},
    Promise,
    JSON,
    Math,
  };
  vm.runInNewContext(src, context, { filename: 'account.js' });
  const poll = intervals.find((i) => i.ms === 1000);
  const tick = (n = 1) => {
    for (let k = 0; k < n; k++) {
      clock += 1000;
      if (poll) poll.fn();
    }
  };
  const inCalls = () => sent.filter((s) => s[0] === 'wa:in-call').map((s) => s[1]);
  const last = () => {
    const list = inCalls();
    return list.length ? list[list.length - 1] : undefined;
  };
  return { body, html, document, sent, handlers, tick, inCalls, last, hasPoll: !!poll };
}

// Popup do Web K (call/index.tsx): .popup.popup-call > .popup-container.call; enquanto toca, com two-button-rows e o
// botão verde; atendido, sem two-button-rows e com o verde desabilitado
const tgPopup = ({ ringing = false, onAccept } = {}) =>
  h(
    'div',
    { id: 'tg-call', cls: ['popup', 'popup-call', 'no-overlay', 'active'] },
    h(
      'div',
      { cls: ['popup-container', 'z-depth-1', 'call', 'night', ...(ringing ? ['two-button-rows'] : [])], attrs: { role: 'dialog' } },
      h('div', { cls: ['call-title'], text: 'Beltrano' }),
      h('div', { cls: ['call-button-container'] }, h('button', { cls: ['call-button', 'call-button-red'], size: [48, 48] })),
      h('div', { cls: ['call-button-container'] }, h('button', { cls: ['call-button', 'call-button-green'], size: ringing ? [48, 48] : [0, 0], attrs: ringing ? {} : { disabled: '' }, onClick: onAccept })),
    ),
  );
// Ligação em grupo / chat de voz (groupCall.tsx): .popup.popup-group-call, sem toque
const tgGroupPopup = () => h('div', { id: 'tg-group', cls: ['popup', 'popup-group-call', 'active'] }, h('div', { cls: ['popup-container', 'night'] }));

{
  const probe = load('telegram');
  check('0 o preload roda no vm e tem o poll de 1 s', probe.hasPoll, Object.keys(probe.handlers));
}

// ---------- Telegram: cada estado numa página nova ----------
const tgCase = (name, setup, expected) => {
  const p = load('telegram');
  setup(p);
  p.tick();
  check(name, p.last() === expected, { enviados: p.inCalls() });
};
tgCase('1 Telegram sem ligação: false', () => {}, false);
tgCase('2 Telegram popup 1:1 aberto, em curso: true', (p) => (p.body.append(tgPopup()), p.body.classList.add('is-calling')), true);
tgCase('3 Telegram popup 1:1 tocando: true', (p) => p.body.append(tgPopup({ ringing: true })), true);
tgCase('4 Telegram popup fechado no X, ligação seguindo (body.is-calling): true', (p) => p.body.classList.add('is-calling'), true);
tgCase('5 Telegram ligação em grupo (.popup-group-call), sem is-calling: true', (p) => p.body.append(tgGroupPopup()), true);
tgCase('6 Telegram ligação em grupo com is-calling: true', (p) => (p.body.append(tgGroupPopup()), p.body.classList.add('is-calling')), true);
tgCase('7 Telegram com outra classe no body (is-chat-open): false', (p) => p.body.classList.add('is-chat-open', 'night'), false);

// ---------- Telegram: a ligação inteira numa página só (só a mudança vai ao main) ----------
{
  const p = load('telegram');
  p.tick(2); // nada: um false (a carga) e mais nada
  const popup = tgPopup();
  p.body.append(popup);
  p.body.classList.add('is-calling');
  p.tick(2); // em curso com o popup aberto
  popup.remove(); // a pessoa fecha o popup no X: a faixa do topo continua (is-calling)
  p.tick(3);
  const afterClose = p.last();
  p.body.classList.remove('is-calling'); // a ligação termina
  p.tick(2);
  p.body.append(tgGroupPopup()); // entra num chat de voz
  p.tick(2);
  p.document.getElementById('tg-group').remove();
  p.tick();
  check('8 Telegram: fechar o popup no X com a ligação seguindo continua "sim"', afterClose === true, { enviados: p.inCalls() });
  check('9 Telegram: a sequência vai ao main só na mudança (não, sim, não, sim, não)', JSON.stringify(p.inCalls()) === JSON.stringify([false, true, false, true, false]), { enviados: p.inCalls() });
}

// ---------- Telegram: Atender pela janelinha, o popup fica (em curso) e depois some com a ligação ----------
{
  const p = load('telegram');
  let popup = null;
  popup = tgPopup({
    ringing: true,
    onAccept: (btn) => {
      popup.querySelector('.popup-container').classList.remove('two-button-rows');
      btn.attrs.disabled = '';
      btn.size = [0, 0];
    },
  });
  p.body.append(popup);
  p.tick();
  const ringingSent = p.sent.some((s) => s[0] === 'wa:incoming-call');
  if (p.handlers['wa:call-action']) p.handlers['wa:call-action']({}, 'accept');
  const acted = p.sent.find((s) => s[0] === 'wa:call-action-result');
  p.body.classList.add('is-calling');
  p.tick(6);
  const during = p.last();
  popup.remove();
  p.body.classList.remove('is-calling');
  p.tick(6);
  check('10 Telegram: toca, Atender clica o verde, segue "sim" em curso e "não" quando termina', ringingSent && acted && acted[2] === true && during === true && p.last() === false, { enviados: p.inCalls(), acted, ringingSent });
}

// ---------- WhatsApp ----------
const waCase = (name, setup, expected) => {
  const p = load('whatsapp');
  setup(p);
  p.tick();
  check(name, p.last() === expected, { enviados: p.inCalls() });
};
waCase('11 WhatsApp sem ligação: false', () => {}, false);
waCase('12 WhatsApp interface de ligação com tamanho: true', (p) => p.body.append(h('div', { attrs: { 'data-testid': 'voip-call-header' }, size: [300, 60] })), true);
waCase('13 WhatsApp contêiner de portal com tamanho não conta: false', (p) => p.body.append(h('div', { attrs: { 'data-testid': 'voip-popout-portal-container' }, size: [300, 60] })), false);
waCase('14 WhatsApp voip- sem tamanho não conta: false', (p) => p.body.append(h('div', { attrs: { 'data-testid': 'voip-call-header' } })), false);
waCase('15 WhatsApp: is-calling no body não vale fora do Telegram', (p) => p.body.classList.add('is-calling'), false);
{
  const run = (action) => {
    const p = load('whatsapp');
    const player = h(
      'div',
      { attrs: { 'data-testid': 'voip-call-header' }, size: [300, 60] },
      h('button', { attrs: { 'data-testid': 'voip-accept-call-button', 'aria-label': 'Aceitar' }, size: [40, 40] }),
      h('button', { attrs: { 'data-testid': 'voip-reject-call-button', 'aria-label': 'Recusar' }, size: [40, 40] }),
    );
    p.body.append(player);
    p.tick();
    if (p.handlers['wa:call-action']) p.handlers['wa:call-action']({}, action);
    player.remove(); // a interface some enquanto conecta (ou depois de recusar)
    p.tick();
    const right = p.last();
    p.tick(6); // nada na tela por mais de 4,5 s: a trava solta
    return { right, end: p.last(), enviados: p.inCalls() };
  };
  const accepted = run('accept');
  check('16 WhatsApp: depois de Atender, sem interface, a trava conta como ligação e solta em 4,5 s', accepted.right === true && accepted.end === false, accepted);
  const declined = run('decline');
  check('17 WhatsApp: depois de Recusar, sem interface, não é ligação', declined.right === false && declined.end === false, declined);
}

console.log(`incall-test: ${passed} PASS, ${failed} FAIL`);
process.exit(failed ? 1 : 0);
