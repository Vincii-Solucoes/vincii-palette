'use strict';
// Testes do corretor (1.7.0, a E0 — "o dicionário está em inglês"), sem Electron: node scripts/spell-test.js (< 1 s;
// SPELL_ROOT=<pasta com src/> testa outra versão). O padrão só português, a migração do padrão antigo (pt-BR + en-US →
// pt-BR, uma vez; a escolha feita depois fica), a lista vazia desligando o corretor e a escolha dos idiomas aplicados
// à sessão (src/main/spell.js), e o applySpellLanguages de verdade (src/main/wa-session.js, com o Electron de mentira)
// e a Store de verdade num perfil temporário.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

const root = process.env.SPELL_ROOT ? path.resolve(process.env.SPELL_ROOT) : path.join(__dirname, '..');
const src = (...p) => path.join(root, 'src', 'main', ...p);
let passed = 0;
let failed = 0;
const check = (name, cond, detail) => {
  if (cond) passed++;
  else {
    failed++;
    console.log(`FALHOU ${name}${detail !== undefined ? ` — ${JSON.stringify(detail).slice(0, 400)}` : ''}`);
  }
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ---------- padrão ----------
{
  let C = null;
  try {
    C = require(src('constants.js'));
  } catch (e) {
    check('0 carregar src/main/constants.js', false, e.message);
  }
  if (C) {
    check('1 padrão do corretor = só pt-BR', same(C.DEFAULT_SPELL_LANGUAGES, ['pt-BR']), C.DEFAULT_SPELL_LANGUAGES);
    check('2 pt-BR e en-US continuam entre as opções', Array.isArray(C.SPELL_LANGUAGE_OPTIONS) && C.SPELL_LANGUAGE_OPTIONS.includes('pt-BR') && C.SPELL_LANGUAGE_OPTIONS.includes('en-US'), C.SPELL_LANGUAGE_OPTIONS);
  }
  // O padrão das configurações vem dessa constante e a migração roda na abertura (main.js precisa do Electron: lido como texto)
  let mainText = '';
  try {
    mainText = fs.readFileSync(src('main.js'), 'utf8');
  } catch {}
  check('3 main.js: settings.spellLanguages padrão = DEFAULT_SPELL_LANGUAGES', /settings:\s*\{[^}]*\bspellLanguages:\s*DEFAULT_SPELL_LANGUAGES\b/.test(mainText));
  check('4 main.js: a migração da abertura é a migrateSpellSettings', /migrateSpellSettings\(store\.get\('settings'\)/.test(mainText) && /require\('\.\/spell'\)/.test(mainText));
}

// ---------- migração e escolha (src/main/spell.js) ----------
let S = null;
try {
  S = require(src('spell.js'));
} catch (e) {
  check('5 carregar src/main/spell.js', false, e.message);
}
if (S) {
  const m = S.migrateSpellSettings;
  const old = m({ theme: 'dark', spellLanguages: ['pt-BR', 'en-US'], closeToTray: true });
  check('6 padrão antigo exato (pt-BR,en-US) vira só pt-BR, com a marca, sem mexer no resto', !!old && same(old.spellLanguages, ['pt-BR']) && old.spellPtOnly === true && old.theme === 'dark' && old.closeToTray === true, old);
  const swapped = m({ spellLanguages: ['en-US', 'pt-BR'] });
  check('7 en-US,pt-BR (escolha do usuário, outra ordem) fica', !!swapped && same(swapped.spellLanguages, ['en-US', 'pt-BR']) && swapped.spellPtOnly === true, swapped);
  check('8 outras listas ficam (só inglês, três idiomas, nenhum)', same(m({ spellLanguages: ['en-US'] }).spellLanguages, ['en-US']) && same(m({ spellLanguages: ['pt-BR', 'en-US', 'es'] }).spellLanguages, ['pt-BR', 'en-US', 'es']) && same(m({ spellLanguages: [] }).spellLanguages, []));
  check('9 já migrado: nada muda, nem com o padrão antigo escolhido depois', m({ spellLanguages: ['pt-BR', 'en-US'], spellPtOnly: true }) === null && m(old) === null);
  const nokey = m({ theme: 'dark' });
  check('10 sem a chave: a migração não inventa idiomas (o padrão vem da Store) e grava a marca', !!nokey && !('spellLanguages' in nokey) && nokey.spellPtOnly === true, nokey);
  check('11 configurações inválidas não quebram', !!m(null) && m(null).spellPtOnly === true && !!m(undefined) && !!m('x'));

  check('12 lista vazia = corretor desligado', S.spellEnabled([]) === false);
  check('13 com idioma = ligado; lista inválida = ligado (só pt-BR)', S.spellEnabled(['pt-BR']) === true && S.spellEnabled(['en-US']) === true && S.spellEnabled(undefined) === true && S.spellEnabled('pt-BR') === true);
  const avail = ['en-US', 'pt-BR', 'es', 'fr'];
  check('14 aplica os marcados que existem, na ordem', same(S.spellLanguagesFor(['pt-BR'], avail), ['pt-BR']) && same(S.spellLanguagesFor(['en-US', 'pt-BR'], avail), ['en-US', 'pt-BR']) && same(S.spellLanguagesFor(['de', 'es'], avail), ['es']));
  check('15 nenhum dos marcados disponível = pt-BR (nunca o inglês se houver português)', same(S.spellLanguagesFor(['de'], avail), ['pt-BR']) && same(S.spellLanguagesFor(['de'], ['en-US']), ['en-US']) && same(S.spellLanguagesFor(['de'], undefined), ['en-US']));
  check('16 lista inválida = pt-BR', same(S.spellLanguagesFor(undefined, avail), ['pt-BR']) && same(S.spellLanguagesFor(null, avail), ['pt-BR']));
}

// ---------- applySpellLanguages de verdade (wa-session.js) com o Electron de mentira, como no Linux/Windows ----------
{
  const realLoad = Module._load;
  const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
  let W = null;
  try {
    Module._load = function load(request, ...rest) {
      if (request === 'electron') return { app: { getPath: () => os.tmpdir() }, desktopCapturer: {}, systemPreferences: {} };
      return realLoad.call(this, request, ...rest);
    };
    W = require(src('wa-session.js'));
  } catch (e) {
    check('17 carregar src/main/wa-session.js', false, e.message);
  } finally {
    Module._load = realLoad;
  }
  if (W && typeof W.applySpellLanguages === 'function') {
    const fakeSession = (available = ['en-US', 'pt-BR', 'es']) => {
      const calls = [];
      return {
        calls,
        get availableSpellCheckerLanguages() {
          return available;
        },
        setSpellCheckerEnabled: (on) => calls.push(['enabled', on]),
        setSpellCheckerLanguages: (list) => calls.push(['languages', list]),
      };
    };
    const run = (languages, platform = 'linux', available) => {
      const ses = fakeSession(available);
      Object.defineProperty(process, 'platform', { ...realPlatform, value: platform });
      try {
        W.applySpellLanguages(ses, languages);
      } finally {
        Object.defineProperty(process, 'platform', realPlatform);
      }
      return ses.calls;
    };
    check('18 Linux, padrão: liga e aplica só pt-BR', same(run(['pt-BR']), [['enabled', true], ['languages', ['pt-BR']]]), run(['pt-BR']));
    check('19 Linux, nenhum idioma: desliga e não aplica idioma (antes caía para o inglês)', same(run([]), [['enabled', false]]), run([]));
    check('20 Windows, escolha en-US + pt-BR: os dois', same(run(['en-US', 'pt-BR'], 'win32'), [['enabled', true], ['languages', ['en-US', 'pt-BR']]]));
    check('21 indisponíveis caem para pt-BR', same(run(['de'], 'linux'), [['enabled', true], ['languages', ['pt-BR']]]));
    check('22 macOS: nada (o corretor é o do sistema)', same(run(['pt-BR'], 'darwin'), []) && same(run([], 'darwin'), []));
  } else if (W) check('17 wa-session.js exporta applySpellLanguages', false);
}

// ---------- a Store de verdade num perfil temporário: abertura, migração uma vez, escolha posterior ----------
if (S) {
  let Store = null;
  try {
    ({ Store } = require(src('store.js')));
  } catch (e) {
    check('23 carregar src/main/store.js', false, e.message);
  }
  if (Store) {
    const C = require(src('constants.js'));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'palette-spell-'));
    const file = path.join(dir, 'palette.json');
    const defaults = { accounts: [], settings: { theme: 'dark', spellLanguages: C.DEFAULT_SPELL_LANGUAGES } };
    // O que o main.js faz na abertura
    const open = () => {
      const store = new Store(file, defaults);
      const migrated = S.migrateSpellSettings(store.get('settings') || {});
      if (migrated) store.set('settings', migrated);
      store.flush();
      return store;
    };
    try {
      // perfil novo (sem palette.json)
      let st = open();
      check('24 perfil novo: só pt-BR, marca gravada', same(st.get('settings').spellLanguages, ['pt-BR']) && st.get('settings').spellPtOnly === true, st.get('settings'));
      // perfil da 1.6.0 com o padrão antigo gravado
      fs.rmSync(dir, { recursive: true, force: true });
      fs.mkdirSync(dir);
      fs.writeFileSync(file, JSON.stringify({ accounts: [], settings: { theme: 'light', spellLanguages: ['pt-BR', 'en-US'] } }));
      st = open();
      const after = JSON.parse(fs.readFileSync(file, 'utf8')).settings;
      check('25 perfil da 1.6.0 com pt-BR,en-US: migra e grava', same(after.spellLanguages, ['pt-BR']) && after.spellPtOnly === true && after.theme === 'light', after);
      // a pessoa escolhe de novo os dois em Configurações: a próxima abertura não desfaz
      st.set('settings', { ...st.get('settings'), spellLanguages: ['pt-BR', 'en-US'] });
      st.flush();
      st = open();
      check('26 escolha feita depois da migração fica (a migração roda uma vez só)', same(st.get('settings').spellLanguages, ['pt-BR', 'en-US']), st.get('settings'));
      // perfil sem a chave (versão antiga que nunca gravou idiomas): o padrão da Store, só pt-BR
      fs.writeFileSync(file, JSON.stringify({ accounts: [], settings: { theme: 'dark' } }));
      st = open();
      check('27 perfil sem a chave: padrão só pt-BR', same(st.get('settings').spellLanguages, ['pt-BR']) && st.get('settings').spellPtOnly === true, st.get('settings'));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
}

console.log(`spell-test: ${passed} PASS, ${failed} FAIL`);
process.exit(failed ? 1 : 0);
