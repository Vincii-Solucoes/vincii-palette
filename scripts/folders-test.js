'use strict';
// Testes das pastas da barra (1.10), sem abrir o app: node scripts/folders-test.js (< 1 s; FOLDERS_ROOT=<pasta com src/>
// testa outra versão). Voltar a uma pasta mostra a última conta que estava aberta nela, também depois de reabrir o app.
// Roda as funções de verdade do main.js (tiradas do arquivo e avaliadas num vm) com o AccountManager de verdade, sem views.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const Module = require('node:module');
const { EventEmitter } = require('node:events');

const root = process.env.FOLDERS_ROOT ? path.resolve(process.env.FOLDERS_ROOT) : path.join(__dirname, '..');
let passed = 0;
let failed = 0;
const check = (name, cond, detail) => {
  if (cond) passed++;
  else {
    failed++;
    console.log(`FALHOU ${name}${detail !== undefined ? ` — ${JSON.stringify(detail).slice(0, 400)}` : ''}`);
  }
};

const realLoad = Module._load;
Module._load = function load(request, ...rest) {
  if (request === 'electron') return { app: { getPath: () => '/tmp' }, session: { fromPartition: () => ({ clearStorageData: async () => {}, clearCache: async () => {} }) } };
  return realLoad.call(this, request, ...rest);
};
const accountsModule = require(path.join(root, 'src', 'main', 'accounts.js'));
Module._load = realLoad;
const AccountManager = accountsModule.AccountManager || accountsModule;

const mainJs = fs.readFileSync(path.join(root, 'src', 'main', 'main.js'), 'utf8');
/** O trecho de uma declaração do topo do main.js; '' se ela não existe nessa versão. */
const pick = (re) => (mainJs.match(re) || [''])[0];
const fn = (name) => pick(new RegExp(`^function ${name}\\([\\s\\S]*?\\n\\}\\n`, 'm'));
const code = [
  pick(/^const MAX_FOLDERS = .*\n/m),
  pick(/^const folderList = .*\n/m),
  pick(/^const isFolder = .*\n/m),
  pick(/^let lastActiveKey = .*\n/m),
  ...['sanitizeFolders', 'setFolders', 'lastInFolder', 'rememberInFolder', 'setActiveFolder', 'followActiveFolder', 'scheduledNote'].map(fn),
  pick(/^async function confirmRemove\([\s\S]*?\n\}\n/m),
  'const onAccountsChanged = followActiveFolder;', // o resto dele é badge, menu e o envio para a barra
  'function start() {',
  pick(/^ {2}const restored = manager\.find[\s\S]*?\n {2}manager\.on\('change', onAccountsChanged\);.*\n/m),
  '}',
  '({ start, setFolders, setActiveFolder, confirmRemove })',
].join('\n');

const FOLDERS = [
  { id: 'pessoal', name: 'Pessoal', icon: 'home' },
  { id: 'trabalho', name: 'Trabalho', icon: 'briefcase' },
  { id: 'vazia', name: 'Vazia', icon: 'users' },
];
const ACCOUNTS = [
  { id: 'wa1', name: 'WhatsApp 1', service: 'whatsapp', folder: 'pessoal' },
  { id: 'wa2', name: 'WhatsApp 2', service: 'whatsapp', folder: 'pessoal' },
  { id: 'tg1', name: 'Telegram 1', service: 'telegram', folder: 'pessoal' },
  { id: 'wa3', name: 'WhatsApp 3', service: 'whatsapp', folder: 'trabalho' },
  { id: 'tg2', name: 'Telegram 2', service: 'telegram', folder: 'trabalho' },
  { id: 'solta', name: 'Sem pasta', service: 'whatsapp', folder: null },
];

/** Abre o "app" com um palette.json; reopen() fecha e abre de novo só com o que foi gravado. */
function open(saved) {
  const data = JSON.parse(JSON.stringify({ folders: FOLDERS, accounts: ACCOUNTS, activeId: 'wa1', activeFolder: null, ...saved }));
  const store = { get: (key) => data[key], set: (key, value) => { data[key] = value; } };
  const manager = Object.create(AccountManager.prototype);
  EventEmitter.call(manager);
  Object.assign(manager, { store, entries: new Map(), accounts: data.accounts, activeId: data.activeId, applyVisibility() {}, focusActive() {}, layout() {}, mount() {}, cancelPendingLoad() {}, pushMuted() {} });
  const main = vm.runInNewContext(code, { store, manager, crypto, ACCOUNT_ICON_KEYS: ['home', 'briefcase', 'users'], sendState() {}, win: null, mail: null, dialog: { showMessageBox: async () => ({ response: 0 }) } }); // 0 = Remover
  main.start();
  return {
    data,
    manager,
    ...main,
    /** Clica na pasta e devolve a conta que ficou na tela. */
    go: (folder) => (main.setActiveFolder(folder), manager.activeId),
    reopen: () => open(data),
  };
}

(async () => {
  {
    const a = open({ activeId: 'wa1', activeFolder: 'pessoal' });
    a.manager.select('tg1');
    check('1 pasta ainda não visitada: a primeira conta dela', a.go('trabalho') === 'wa3', a.manager.activeId);
    a.manager.select('tg2');
    check('2 volta a Pessoal no Telegram que estava aberto', a.go('pessoal') === 'tg1', a.manager.activeId);
    check('3 volta a Trabalho no Telegram que estava aberto', a.go('trabalho') === 'tg2', a.manager.activeId);
    a.manager.select('wa3');
    a.go('pessoal');
    a.manager.select('wa2');
    check('4 vale sempre a última escolha', a.go('trabalho') === 'wa3' && a.go('pessoal') === 'wa2', a.manager.activeId);
    a.go('trabalho');
    const b = a.reopen();
    check('5 reabrir o app não esquece', b.manager.activeId === 'wa3' && b.go('pessoal') === 'wa2', b.manager.activeId);
  }
  {
    const a = open({ activeId: 'wa2', activeFolder: 'pessoal' });
    a.go('trabalho');
    check('6 perfil de antes da 1.10: a conta da tela na abertura já conta', a.go('pessoal') === 'wa2', a.manager.activeId);
  }
  {
    const a = open({ activeId: 'wa2', activeFolder: 'pessoal' });
    check('7 "Todas" continua na conta da tela', a.go(null) === 'wa2' && a.data.activeFolder === null);
    a.manager.select('tg1');
    a.go('trabalho');
    check('8 a conta escolhida em "Todas" conta para a pasta dela', a.go('pessoal') === 'tg1', a.manager.activeId);
    a.manager.select('solta');
    check('9 conta sem pasta na tela: a barra vai para "Todas" e a pasta não esquece', a.data.activeFolder === null && a.go('pessoal') === 'tg1', a.manager.activeId);
  }
  {
    const a = open({ activeId: 'tg2', activeFolder: 'trabalho' });
    a.manager.select('wa2'); // notificação, ligação, ⌘N ou link de outra pasta
    check('10 notificação de outra pasta abre a pasta dela', a.data.activeFolder === 'pessoal');
    check('11 e a volta é para a conta de antes', a.go('trabalho') === 'tg2', a.manager.activeId);
    a.manager.cycle(1, 'trabalho'); // Ctrl+Tab
    a.go('pessoal');
    check('12 Ctrl+Tab também conta', a.go('trabalho') === 'wa3', a.manager.activeId);
    check('13 pasta vazia abre e a conta da tela fica', a.go('vazia') === 'wa3' && a.data.activeFolder === 'vazia');
  }
  {
    const a = open({ activeId: 'tg1', activeFolder: 'pessoal' });
    a.go('trabalho');
    await a.confirmRemove('tg1');
    check('14 a última foi removida: a primeira da pasta', a.go('pessoal') === 'wa1', a.manager.activeId);
    a.manager.select('wa2');
    a.go('trabalho');
    a.manager.update('wa2', { folder: 'trabalho' });
    check('15 a última mudou de pasta: a primeira das que ficaram', a.go('pessoal') === 'wa1', a.manager.activeId);
    a.manager.update('wa1', { folder: 'vazia' }); // a da tela muda de pasta pelo menu
    a.go('trabalho');
    check('16 a da tela levada para outra pasta conta lá', a.go('vazia') === 'wa1', a.manager.activeId);
  }
  {
    // Remover a conta da tela, a única da pasta aberta: a barra vai para a pasta da vizinha, na conta que estava aberta lá
    const a = open({ activeId: 'tg2', activeFolder: 'trabalho', accounts: ACCOUNTS.filter((x) => x.folder === 'trabalho' || x.id === 'tg1') });
    a.go('pessoal');
    await a.confirmRemove('tg1');
    check('17 removida a única da pasta: a vizinha é a que estava aberta na pasta dela', a.manager.activeId === 'tg2' && a.data.activeFolder === 'trabalho' && JSON.stringify(a.data.folderAccounts) === '{"trabalho":"tg2"}', [a.manager.activeId, a.data.folderAccounts]);
    a.setActiveFolder('vazia');
    a.manager.update('wa3', { folder: 'vazia' });
    a.go('vazia');
    await a.confirmRemove('wa3');
    await a.confirmRemove('tg2');
    check('17b sem nenhuma conta não quebra', a.manager.activeId === null && a.go('trabalho') === null, a.manager.activeId);
  }
  {
    const a = open({ activeId: 'wa2', activeFolder: 'pessoal' });
    await a.confirmRemove('wa2');
    a.go('trabalho');
    check('17c removida a da tela com outras na pasta: a vizinha dentro dela, que passa a ser a última', a.data.folderAccounts && a.data.folderAccounts.pessoal === 'tg1' && a.go('pessoal') === 'tg1', a.data.folderAccounts);
    a.manager.select('solta');
    a.go('vazia'); // vazia: a da tela (sem pasta) continua
    await a.confirmRemove('solta');
    check('17d a vizinha geral sem pasta aberta para lembrar não quebra', !!a.manager.find(a.manager.activeId), a.manager.activeId);
  }
  {
    const a = open({ activeId: 'tg1', activeFolder: 'pessoal' });
    a.go('trabalho');
    a.setFolders(FOLDERS.filter((f) => f.id !== 'pessoal'));
    a.manager.select('tg2');
    check('18 pasta apagada sai do que é guardado', a.data.folderAccounts && JSON.stringify(a.data.folderAccounts) === '{"trabalho":"tg2"}', a.data.folderAccounts);
    a.setFolders([{ id: 'trabalho', name: 'Escritório', icon: 'home' }]);
    a.manager.select('solta');
    check('19 renomear a pasta não esquece', a.go('trabalho') === 'tg2', a.manager.activeId);
    a.manager.reorder([...a.manager.accounts].reverse().map((x) => x.id));
    a.manager.select('solta');
    check('20 reordenar as contas não esquece', a.go('trabalho') === 'tg2', a.manager.activeId);
  }
  for (const [name, bad] of Object.entries({ nulo: null, texto: 'x', lista: ['wa2'], 'conta de outra pasta': { trabalho: 'wa1' }, 'conta que não existe': { trabalho: 'nada' }, 'valor estranho': { trabalho: { id: 'tg2' } } })) {
    let got;
    try {
      got = open({ activeId: 'wa1', activeFolder: 'pessoal', folderAccounts: bad }).go('trabalho');
    } catch (e) {
      got = `erro: ${e.message}`;
    }
    check(`21 guardado inválido (${name}): a primeira da pasta`, got === 'wa3', got);
  }
  {
    // ids que são nomes de Object.prototype passam no sanitizeFolders
    const odd = ['__proto__', 'constructor'].map((id) => ({ id, name: id, icon: 'home' }));
    const a = open({ folders: odd, activeId: 'c', accounts: ['a', 'b', 'c'].map((id, i) => ({ id, name: id, service: 'whatsapp', folder: odd[i < 2 ? 0 : 1].id })) });
    const first = a.go('__proto__');
    a.manager.select('b');
    check('22 ids de pasta estranhos', first === 'a' && a.go('constructor') === 'c' && a.reopen().go('__proto__') === 'b', a.data.folderAccounts);
  }
  console.log(`folders-test: ${passed} PASS, ${failed} FAIL`);
  process.exit(failed ? 1 : 0);
})();
