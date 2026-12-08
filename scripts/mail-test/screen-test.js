'use strict';
// Teste da TELA de e-mail (src/renderer/mail + src/preload/mail.js de verdade) sem motor, sem rede e sem servidor:
// numa janela escondida, o mail:info e o mail:call são respondidos por um modelo de pastas em memória que pagina como
// o motor da 1.5.1 (cursor "<uidValidity>.<uid>" = as UIDs abaixo dela; skipped = as que o servidor não entregou).
// Perfil temporário em os.tmpdir() (apagado no fim); nada de conta, senha ou Keychain.
//   ./node_modules/.bin/electron scripts/mail-test/screen-test.js
//   MAIL_SCREEN_ROOT=<pasta com src/>   testa outra versão da tela (ex.: a 1.5.0 exportada com git archive)
// Conferências (regressões da revisão da 1.5.1):
//   1. Recarga ('changed') depois de "carregar mais": o rodapé conta cada mensagem não entregue uma vez só.
//   2. Páginas seguidas sem nada (todas recusadas): a rolagem automática para em 3; 'changed' refaz só a 1ª página
//      (não as vazias de novo) e o rodapé continua com a conta e o "Carregar mais".
//   3. Pastas que não vieram: a Entrada fica (com a contagem do evento 'unread'), o aviso é o mesmo nó (role=alert)
//      depois de eventos, o foco no "Tentar de novo" não se perde e o botão mostra "Tentando…" enquanto tenta.
//   4. Pasta que o servidor lista mas diz não existir ao abrir: aviso, volta para a Entrada e a pasta fica marcada sem
//      abrir (clicar de novo não repete o vaivém).
//   5. Painel: "[Gmail]" (\Noselect) é título (role=heading), não botão; "P&D" fora do mUTF-7 é botão focável com
//      aria-disabled e o motivo; "R&D" cru e "R&D" de verdade são dois itens (só o de verdade abre).
//   6. Erro no "carregar mais": rolar não repete sozinho, nem depois de um 'changed'; o "Tentar de novo" repete.
//   7. 1ª página toda recusada: a tela continua até as mais antigas, e o 'changed' refaz só a 1ª página.
//   8. Troca rápida de pasta com resposta lenta: o not-found da pasta antiga não leva de volta para a Entrada.
//   9. Busca que achou, mas o servidor não entregou: a tela diz quantas (não "Nada encontrado").
//  10. A pasta mudou de UIDVALIDITY: a recarga troca a lista inteira (nada da numeração antiga fica).
//  11. Sem o cursor do fim da página (cursorLost): o rodapé não diz "Fim da lista".
// Imprime PASS/FAIL por conferência; código de saída ≠ 0 se alguma falhar. Leva cerca de 30 s.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow, ipcMain } = require('electron');

const ROOT = path.resolve(process.env.MAIL_SCREEN_ROOT || path.join(__dirname, '..', '..'));
const PROFILE = fs.mkdtempSync(path.join(os.tmpdir(), 'palette-screen-test-'));
app.setPath('userData', PROFILE);
app.setName('PaletteScreenTest');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
const failures = [];
function check(name, ok, detail) {
  const text = detail === undefined ? '' : ` — ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${text.length > 400 ? `${text.slice(0, 400)}…` : text}`);
  if (!ok) failures.push(name);
}

// ---------- modelo em memória ----------
let model = null;
const calls = [];
let pending = 0;
let lastCallAt = 0;

const summary = (uid) => ({ uid, subject: `Mensagem ${uid}`, from: { name: 'Fulano', address: 'fulano@exemplo.test' }, to: [{ name: 'Eu', address: 'eu@exemplo.test' }], date: new Date(Date.UTC(2026, 0, 1) + uid * 60000).toISOString(), seen: true, flagged: false, answered: false, hasAttachments: false });

// Como o listPage do motor: a página vai de upper (a seq da última abaixo do cursor) até lower; o cursor seguinte é a
// UID em lower; as recusadas não vêm e contam em skipped
function listPage(f, folder, cursor, limit) {
  const v = f.v || '1';
  const total = f.uids.length;
  let upper = total;
  if (cursor) {
    const [cv, cu] = String(cursor).split('.');
    if (cv !== v) return { folder, total, unseen: 0, messages: [], nextCursor: null, skipped: 0, uidValidity: v };
    upper = f.uids.filter((x) => x < Number(cu)).length;
  }
  const messages = [];
  let nextCursor = null;
  let skipped = 0;
  if (upper > 0) {
    const lower = Math.max(1, upper - limit + 1);
    for (let s = lower; s <= upper; s++) {
      const uid = f.uids[s - 1];
      if (f.refused && f.refused.has(uid)) skipped++;
      else messages.push(summary(uid));
    }
    messages.sort((a, b) => b.uid - a.uid);
    if (lower > 1) nextCursor = `${v}.${f.uids[lower - 1]}`;
  }
  const page = { folder, total, unseen: 0, messages, nextCursor, skipped, uidValidity: v };
  if (f.cursorLost && nextCursor) {
    page.nextCursor = null;
    page.cursorLost = true;
  }
  return page;
}

ipcMain.handle('mail:info', () => ({ platform: process.platform, email: 'eu@exemplo.test', name: 'Teste', color: '#00C9B1', displayName: 'Eu', signature: '', state: { state: 'online' } }));
ipcMain.handle('mail:call', async (_e, method, params) => {
  calls.push({ method, params: JSON.parse(JSON.stringify(params || {})) });
  pending++;
  lastCallAt = Date.now();
  try {
    const delay = typeof model.delay === 'function' ? model.delay(method, params) : model.delay;
    if (delay) await sleep(delay);
    if (method === 'folders') {
      if (model.foldersFail) return { ok: false, error: { code: 'canceled', message: 'O servidor de e-mail demorou demais para responder.' } };
      return { ok: true, value: model.folders };
    }
    if (method === 'list') {
      const f = model.data[params.folder];
      if (!f) return { ok: false, error: { code: 'not-found', message: 'A pasta não existe mais no servidor.' } };
      if (model.failMore && params.cursor) return { ok: false, error: model.failMore };
      return { ok: true, value: listPage(f, params.folder, params.cursor, params.limit) };
    }
    if (method === 'search') {
      const skipped = model.searchSkipped || 0;
      return { ok: true, value: { folder: params.folder, total: skipped, unseen: 0, messages: [], nextCursor: null, skipped } };
    }
    if (method === 'open') return { ok: false, error: { code: 'unknown', message: 'Indisponível neste teste.' } };
    return { ok: true, value: null };
  } finally {
    pending--;
    lastCallAt = Date.now();
  }
});
ipcMain.on('mail:remote-images', () => {});

const FOLDERS = [
  { path: 'INBOX', name: 'Entrada', special: 'inbox', level: 0, unseen: 0, total: 10, noselect: false },
  { path: '[Gmail]', name: '[Gmail]', special: null, level: 0, unseen: null, total: null, noselect: true, unreachable: false },
  { path: '[Gmail]/Importante', name: 'Importante', special: null, level: 1, unseen: 0, total: 1, noselect: false },
  { path: 'Big', name: 'Big', special: null, level: 0, unseen: 0, total: 120, noselect: false },
  { path: 'Gone', name: 'Gone', special: null, level: 0, unseen: 0, total: 1, noselect: false },
  { path: 'Lost', name: 'Lost', special: null, level: 0, unseen: 0, total: 80, noselect: false },
  { path: 'P&D', name: 'P&D', special: null, level: 0, unseen: null, total: null, noselect: true, unreachable: true },
];
const INBOX = () => ({ uids: range(1, 10) });

// ---------- janela ----------
let win;
const js = (code) => win.webContents.executeJavaScript(code);
const send = (name, data) => win.webContents.send('mail:event', name, data);
/** Espera a tela parar de pedir: nada pendente e nenhum pedido novo por `quiet` ms (o debounce da recarga é 400 ms). */
async function settle(quiet = 700, max = 8000) {
  const end = Date.now() + max;
  while (Date.now() < end) {
    if (!pending && Date.now() - lastCallAt >= quiet) return;
    await sleep(50);
  }
}
async function fresh(m) {
  model = m;
  calls.length = 0;
  lastCallAt = Date.now();
  await win.loadFile(path.join(ROOT, 'src/renderer/mail/index.html'));
  // A tela pede as pastas e a Entrada logo que abre: espera os dois pedidos e o silêncio depois deles
  const end = Date.now() + 5000;
  while (Date.now() < end && !(calls.some((c) => c.method === 'folders') && calls.some((c) => c.method === 'list'))) await sleep(50);
  await settle();
}
const listCalls = (folder) => calls.filter((c) => c.method === 'list' && c.params.folder === folder);
const cursorsOf = (folder, from = 0) => listCalls(folder).slice(from).map((c) => c.params.cursor);
const foot = () => js(`(document.querySelector('#list .list-foot') || {}).textContent || ''`);
const rowCount = () => js(`document.querySelectorAll('#list .msg:not(.skeleton)').length`);
const listStateText = () => js(`(document.querySelector('#list .list-state') || {}).textContent || ''`);
const smoke = () => js('window.__mailSmoke.state()');
const click = (selector) => js(`(() => { const n = document.querySelector(${JSON.stringify(selector)}); if (!n) return false; n.click(); return true; })()`);
const scrollEnd = () => js(`(() => { const l = document.getElementById('list'); l.scrollTop = l.scrollHeight; l.dispatchEvent(new Event('scroll')); })()`);

/** Aviso de mudança na pasta, como o motor manda: a tela recarrega depois do debounce (400 ms). */
async function changed(folder) {
  send('changed', { folder });
  await sleep(550);
  await settle();
}

async function openFolder(p) {
  await click(`button.folder[data-path="${p}"]`);
  await settle();
}

// 1. Rodapé depois de 'changed'
async function scenario1() {
  console.log('== 1. rodapé: uma mensagem não entregue conta uma vez depois da recarga');
  await fresh({ folders: FOLDERS, data: { INBOX: INBOX(), Big: { uids: range(1, 120), refused: new Set([60]) } } });
  await openFolder('Big');
  await scrollEnd();
  await settle();
  const f1 = await foot();
  check('1ª página + "carregar mais": 99 linhas e "1 mensagem que o servidor não entregou"', (await rowCount()) === 99 && /\b1 mensagem que o servidor não entregou/.test(f1), { rows: await rowCount(), foot: f1 });
  const before1 = listCalls('Big').length;
  await changed('Big');
  const f1b = await foot();
  const new1 = listCalls('Big').slice(before1);
  check('depois do \'changed\': 1 recarga (limit 99), as mesmas 99 linhas e ainda "1 mensagem"', new1.length === 1 && !new1[0].params.cursor && new1[0].params.limit === 99 && (await rowCount()) === 99 && /\b1 mensagem que o servidor não entregou/.test(f1b) && !/2 mensagens/.test(f1b), { calls: new1.map((c) => [c.params.cursor, c.params.limit]), rows: await rowCount(), foot: f1b });
}

// 2. Páginas vazias seguidas e 'changed'
async function scenario2() {
  console.log('== 2. páginas sem nada: a rolagem automática para; \'changed\' não refaz as vazias');
  await fresh({ folders: FOLDERS, data: { INBOX: INBOX(), Big: { uids: range(1, 300), refused: new Set(range(101, 295)) } } });
  await openFolder('Big');
  const c2 = cursorsOf('Big');
  const f2 = await foot();
  check('abre: 1ª página + 3 vazias e para; rodapé com 195 e "Carregar mais"', c2.join(',') === ',1.251,1.201,1.151' && /195 mensagens que o servidor não entregou/.test(f2) && /Carregar mais/.test(f2), { cursors: c2, foot: f2 });
  const before2 = listCalls('Big').length;
  await changed('Big');
  await changed('Big');
  const new2 = cursorsOf('Big', before2);
  const f2b = await foot();
  check('dois \'changed\': só a 1ª página de novo (2 pedidos, sem cursor), rodapé igual', new2.length === 2 && new2.every((c) => !c) && /195 mensagens que o servidor não entregou/.test(f2b) && /Carregar mais/.test(f2b), { cursors: new2, foot: f2b });
  const before2c = listCalls('Big').length;
  await js(`Array.from(document.querySelectorAll('#list .list-foot button')).find((b) => /Carregar mais/.test(b.textContent)).click()`);
  await settle();
  check('"Carregar mais" continua de onde parou (1.101) e traz as mais antigas', cursorsOf('Big', before2c)[0] === '1.101' && (await rowCount()) >= 55, { cursors: cursorsOf('Big', before2c), rows: await rowCount() });
}

// 3. Pastas que não vieram
async function scenario3() {
  console.log('== 3. pastas que não vieram: Entrada, aviso estável, foco e "Tentando…"');
  await fresh({ foldersFail: true, folders: FOLDERS, data: { INBOX: INBOX(), Big: { uids: range(1, 20) } } });
  await js(`(() => { const e = document.querySelector('#folders .folders-error'); if (e) e.__marca = 1; })()`);
  send('unread', { inbox: 3 });
  await sleep(150);
  const s3 = await js(`(() => { const e = document.querySelector('#folders .folders-error'); const i = document.querySelector('#folders button.folder[data-path="INBOX"]'); return { aviso: !!e, mesmoNo: !!(e && e.__marca), role: e && e.getAttribute('role'), entrada: !!i, contagem: i && i.querySelector('.count').textContent }; })()`);
  check('Entrada com a contagem do \'unread\' e o mesmo aviso (role=alert) depois do evento', s3.aviso && s3.mesmoNo && s3.role === 'alert' && s3.entrada && s3.contagem === '3', s3);
  await js(`document.querySelector('#folders .folders-error button').focus()`);
  send('unread', { inbox: 4 });
  send('state', { state: 'online' });
  await sleep(150);
  const focus3 = await js(`(() => { const a = document.activeElement; return { texto: a && a.textContent, noAviso: !!(a && a.closest('.folders-error')), contagem: (document.querySelector('#folders button.folder[data-path="INBOX"] .count') || {}).textContent }; })()`);
  check('o foco no "Tentar de novo" continua lá depois de eventos', focus3.noAviso && focus3.texto === 'Tentar de novo' && focus3.contagem === '4', focus3);
  model.delay = (method) => (method === 'folders' ? 700 : 0);
  await click('#folders .folders-error button');
  await sleep(120);
  const trying = await js(`(() => { const b = document.querySelector('#folders .folders-error button'); return { texto: b.textContent, desabilitado: b.disabled, mesmoNo: !!document.querySelector('#folders .folders-error').__marca }; })()`);
  await settle();
  const after3 = await js(`(() => { const b = document.querySelector('#folders .folders-error button'); return b ? { texto: b.textContent, desabilitado: b.disabled } : null; })()`);
  check('"Tentar de novo" mostra "Tentando…" (desabilitado) e volta quando falha de novo', trying.texto === 'Tentando…' && trying.desabilitado && trying.mesmoNo && after3 && after3.texto === 'Tentar de novo' && !after3.desabilitado, { trying, after3 });
  model.foldersFail = false;
  model.delay = 0;
  await click('#folders .folders-error button');
  await settle();
  check('com o servidor de volta, as pastas aparecem e o aviso some', await js(`!document.querySelector('#folders .folders-error') && !!document.querySelector('#folders button.folder[data-path="Big"]')`));
}

// 4. Pasta listada que não abre
async function scenario4() {
  console.log('== 4. pasta listada que o servidor diz não existir');
  await fresh({ folders: FOLDERS, data: { INBOX: INBOX() } });
  await openFolder('Gone');
  const s4 = await smoke();
  const gone = await js(`(() => { const n = document.querySelector('#folders button.folder[data-path="Gone"]'); return n ? { aria: n.getAttribute('aria-disabled'), title: n.title, disabled: n.disabled } : null; })()`);
  check('volta para a Entrada com um aviso; a pasta fica marcada (aria-disabled, motivo no title)', s4.folder === 'INBOX' && s4.toasts.length === 1 && /não existe/.test(s4.toasts[0]) && !!gone && gone.aria === 'true' && !gone.disabled && /^O servidor não abre esta pasta/.test(gone.title), { folder: s4.folder, toasts: s4.toasts, gone });
  const before4 = listCalls('Gone').length;
  await openFolder('Gone');
  const s4b = await smoke();
  check('clicar de novo não repete o vaivém', listCalls('Gone').length === before4 && s4b.folder === 'INBOX' && s4b.toasts.length <= 1, { calls: listCalls('Gone').length - before4, folder: s4b.folder, toasts: s4b.toasts });
}

// 5. Painel de pastas
async function scenario5() {
  console.log('== 5. painel: título de grupo, nome fora do padrão, nomes iguais');
  const withTwin = FOLDERS.concat([
    { path: 'R&D', name: 'R&D', special: null, level: 0, unseen: null, total: null, noselect: true, unreachable: true },
    { path: 'R&D', name: 'R&D', special: null, level: 0, unseen: 2, total: 5, noselect: false },
  ]);
  await fresh({ folders: withTwin, data: { INBOX: INBOX(), 'R&D': { uids: range(1, 5) } } });
  const s5 = await js(`(() => {
    const group = Array.from(document.querySelectorAll('#folders .folder-group')).find((n) => n.textContent.trim() === '[Gmail]');
    const pd = document.querySelector('#folders button.folder[data-path="P&D"]');
    const twins = Array.from(document.querySelectorAll('#folders button.folder[data-path="R&D"]'));
    return {
      grupo: group ? { role: group.getAttribute('role'), level: group.getAttribute('aria-level'), tag: group.tagName } : null,
      botaoGrupo: !!document.querySelector('#folders button.folder[data-path="[Gmail]"]'),
      pd: pd ? { aria: pd.getAttribute('aria-disabled'), disabled: pd.disabled, title: pd.title } : null,
      gemeas: twins.map((n) => n.getAttribute('aria-disabled')),
    };
  })()`);
  check('"[Gmail]" é título (role=heading), não botão', !!s5.grupo && s5.grupo.role === 'heading' && s5.grupo.tag === 'DIV' && !s5.botaoGrupo, s5);
  check('"P&D" cru: botão focável (aria-disabled, não disabled) com o motivo no title', !!s5.pd && s5.pd.aria === 'true' && !s5.pd.disabled && /^O servidor usa um nome que o Palette não consegue abrir/.test(s5.pd.title), s5.pd);
  await click('#folders button.folder[data-path="P&D"]');
  await settle();
  check('clicar em "P&D" não abre nada', listCalls('P&D').length === 0 && (await smoke()).folder === 'INBOX', { calls: listCalls('P&D').length });
  check('"R&D" cru e "R&D" de verdade: dois itens, só um bloqueado', s5.gemeas.length === 2 && s5.gemeas.filter((a) => a === 'true').length === 1, s5.gemeas);
  await js(`Array.from(document.querySelectorAll('#folders button.folder[data-path="R&D"]')).find((n) => n.getAttribute('aria-disabled') !== 'true').click()`);
  await settle();
  check('o "R&D" de verdade abre a lista dele', (await smoke()).folder === 'R&D' && listCalls('R&D').length === 1 && (await rowCount()) === 5, { folder: (await smoke()).folder, calls: listCalls('R&D').length });
}

// 6. Erro no "carregar mais"
async function scenario6() {
  console.log('== 6. erro no "carregar mais": só o botão tenta de novo');
  await fresh({ folders: FOLDERS, failMore: { code: 'protocol', message: 'O servidor encerrou a conexão ao ler as mensagens desta pasta.' }, data: { INBOX: INBOX(), Big: { uids: range(1, 120) } } });
  await openFolder('Big');
  for (let i = 0; i < 4; i++) {
    await scrollEnd();
    await sleep(250);
  }
  await settle();
  const more6 = () => listCalls('Big').filter((c) => c.params.cursor).length;
  const f6 = await foot();
  check('quatro rolagens até o fim: um pedido só, e o erro com "Tentar de novo" no rodapé', more6() === 1 && /encerrou a conexão/.test(f6) && /Tentar de novo/.test(f6), { more: more6(), foot: f6 });
  await changed('Big');
  await scrollEnd();
  await settle();
  const f6b = await foot();
  check('depois de um \'changed\' e outra rolagem: ainda um pedido só, o erro continua', more6() === 1 && /encerrou a conexão/.test(f6b), { more: more6(), foot: f6b });
  await js(`Array.from(document.querySelectorAll('#list .list-foot button')).find((b) => /Tentar de novo/.test(b.textContent)).click()`);
  await settle();
  check('"Tentar de novo" pede de novo', more6() === 2, { more: more6() });
}

// 7. 1ª página toda recusada
async function scenario7() {
  console.log('== 7. 1ª página toda recusada');
  await fresh({ folders: FOLDERS, data: { INBOX: INBOX(), Big: { uids: range(1, 200), refused: new Set(range(101, 200)) } } });
  await openFolder('Big');
  const c7 = cursorsOf('Big');
  const f7 = await foot();
  check('continua sozinha até as mais antigas (2 vazias + 1) e conta as 100 não entregues', c7.join(',') === ',1.151,1.101' && (await rowCount()) === 50 && /100 mensagens que o servidor não entregou/.test(f7), { cursors: c7, rows: await rowCount(), foot: f7 });
  const before7 = listCalls('Big').length;
  await changed('Big');
  const new7 = cursorsOf('Big', before7);
  const f7b = await foot();
  check('\'changed\': só a 1ª página, as 50 linhas ficam e a conta continua 100', new7.length === 1 && !new7[0] && (await rowCount()) === 50 && /100 mensagens que o servidor não entregou/.test(f7b), { cursors: new7, rows: await rowCount(), foot: f7b });
}

// 8. Troca rápida de pasta
async function scenario8() {
  console.log('== 8. troca rápida de pasta com resposta lenta');
  await fresh({ folders: FOLDERS, data: { INBOX: INBOX(), Big: { uids: range(1, 120) } } });
  model.delay = 300;
  await js(`document.querySelector('#folders button.folder[data-path="Gone"]').click(); document.querySelector('#folders button.folder[data-path="Big"]').click();`);
  await settle(800);
  const s8 = await smoke();
  check('o not-found da pasta de antes não tira da pasta nova', s8.folder === 'Big' && s8.toasts.length === 0 && (await rowCount()) >= 50, { folder: s8.folder, toasts: s8.toasts, rows: await rowCount() });
}

// 9. Busca que achou, mas o servidor não entregou
async function scenario9() {
  console.log('== 9. busca com mensagens não entregues');
  await fresh({ folders: FOLDERS, data: { INBOX: INBOX() }, searchSkipped: 1 });
  await js(`(() => { const s = document.getElementById('search'); s.value = 'relatório'; s.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
  await settle();
  const s9 = await listStateText();
  check('a tela diz que achou 1 e o servidor não a entregou', /1 mensagem encontrada com “relatório”, mas o servidor não a entregou/.test(s9) && !/Nada encontrado/.test(s9), s9);
}

// 10. UIDVALIDITY nova
async function scenario10() {
  console.log('== 10. UIDVALIDITY nova: a recarga troca a lista inteira');
  await fresh({ folders: FOLDERS, data: { INBOX: INBOX(), Big: { v: '1', uids: range(1, 120) } } });
  await openFolder('Big');
  await scrollEnd();
  await settle();
  const rows10 = await rowCount();
  model.data.Big = { v: '2', uids: range(1, 30) };
  await changed('Big');
  const s10 = await smoke();
  const uids10 = s10.messages.map((m) => m.uid);
  check('depois da recarga: só as 30 da numeração nova, sem nada da antiga', rows10 === 100 && uids10.length === 30 && Math.max(...uids10) === 30 && !s10.hasMore, { antes: rows10, depois: uids10.length, maior: Math.max(...uids10), hasMore: s10.hasMore });
}

// 11. Sem o cursor do fim da página
async function scenario11() {
  console.log('== 11. cursorLost: o rodapé não diz "Fim da lista"');
  await fresh({ folders: FOLDERS, data: { INBOX: INBOX(), Lost: { uids: range(1, 80), cursorLost: true } } });
  await openFolder('Lost');
  const f11 = await foot();
  check('o rodapé diz que o servidor não informou as mais antigas', /não informou as mensagens mais antigas/.test(f11) && !/Fim da lista/.test(f11), f11);
}

async function main() {
  win = new BrowserWindow({ show: false, width: 1100, height: 700, webPreferences: { preload: path.join(ROOT, 'src/preload/mail.js'), contextIsolation: true, sandbox: true } });
  console.log(`== tela de: ${ROOT}`);
  for (const scenario of [scenario1, scenario2, scenario3, scenario4, scenario5, scenario6, scenario7, scenario8, scenario9, scenario10, scenario11]) {
    // Uma conferência que quebra (botão que não existe numa versão antiga…) não impede as outras
    try {
      await scenario();
    } catch (err) {
      check(`${scenario.name}: o cenário parou`, false, String((err && err.message) || err).slice(0, 200));
    }
  }
}

app.whenReady().then(async () => {
  const started = Date.now();
  let crashed = null;
  try {
    await main();
  } catch (err) {
    crashed = err;
    console.log(`FAIL o teste parou: ${err && err.stack ? err.stack : err}`);
  }
  fs.rmSync(PROFILE, { recursive: true, force: true });
  const secs = ((Date.now() - started) / 1000).toFixed(1);
  if (failures.length || crashed) console.log(`\nFALHOU: ${failures.length} falha(s) em ${secs} s${failures.length ? `: ${failures.join('; ')}` : ''}`);
  else console.log(`\nOK: 0 falha(s) em ${secs} s`);
  app.exit(failures.length || crashed ? 1 : 0);
});
