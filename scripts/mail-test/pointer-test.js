'use strict';
// As regras do src/main/mail/pointer-watch.js (1.9): quando o main diz à tela de e-mail que o ponteiro saiu dela, com
// janela, view e tela falsas. Sem Electron. As sequências vêm do que foi medido no Ubuntu (xdotool) e dos fontes do Chromium
// para o macOS (RenderWidgetHostViewCocoa, _mouseEventWasIgnored).   node scripts/mail-test/pointer-test.js   (~2 s)
// POINTER_ROOT=<pasta com src/> testa outra versão. Código de saída ≠ 0 se alguma falhar.
const path = require('node:path');
const { EventEmitter } = require('node:events');

const ROOT = process.env.POINTER_ROOT || path.join(__dirname, '..', '..');
const { watchPointer } = require(path.join(ROOT, 'src', 'main', 'mail', 'pointer-watch.js'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (name, ok, detail) => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`);
  if (!ok) failed++;
};

// Janela em (40, 40), a tela de e-mail em (84, 12) dentro dela: na tela, de (124, 52) a (1124, 722)
const IN = { x: 600, y: 300 };
const IN2 = { x: 640, y: 320 };
const RAIL = { x: 70, y: 300 };
const OUT = { x: 1300, y: 300 };

function setup({ platform = 'win32', wayland = false, focused = true, cursor = IN, shown = true } = {}) {
  const wc = new EventEmitter();
  const sent = [];
  let gone = false;
  wc.isDestroyed = () => gone;
  wc.send = (channel, name, data) => sent.push([channel, name, data.away, data.focused].join());
  const win = new EventEmitter();
  const s = { focused, cursor, shown };
  win.isDestroyed = () => false;
  win.isFocused = () => s.focused;
  win.getContentBounds = () => ({ x: 40, y: 40, width: 1100, height: 700 });
  const view = { getBounds: () => ({ x: 84, y: 12, width: 1000, height: 670 }) };
  const watch = watchPointer(wc, { win, view, screen: { getCursorScreenPoint: () => s.cursor }, isShown: () => s.shown, platform, wayland, settleMs: 15, pollMs: 25, focusMs: 30 });
  const mouse = (type, p, modifiers = [], button = 'left') => {
    s.cursor = p;
    wc.emit('before-mouse-event', {}, { type, button, x: p.x - 124, y: p.y - 52, globalX: p.x, globalY: p.y, modifiers });
  };
  const focus = (on) => {
    s.focused = on;
    win.emit(on ? 'focus' : 'blur');
  };
  /** O que foi mandado à tela desde a última vez (depois de assentar). */
  const told = async (ms = 45) => {
    await sleep(ms);
    return sent.splice(0).map((x) => x.replace('mail:event,pointer,', '')).join(' ');
  };
  return { wc, win, s, watch, mouse, focus, told, destroy: () => { gone = true; wc.emit('destroyed'); } };
}

(async () => {
  for (const platform of ['win32', 'linux', 'darwin']) {
    const t = setup({ platform });
    t.mouse('mouseMove', IN);
    const quiet = await t.told();
    t.mouse('mouseLeave', IN); // outra janela por cima do texto: só o quadro do corpo recebe a saída
    const covered = await t.told();
    t.mouse('mouseMove', IN);
    t.mouse('mouseLeave', IN); // do corpo para a lista: a saída de um quadro…
    t.mouse('mouseMove', { x: 200, y: 300 }); // …e o movimento no outro, juntos
    const crossing = await t.told();
    t.mouse('mouseLeave', OUT);
    const left = await t.told();
    check(`${platform}, Palette na frente: sair conta (também por baixo de outra janela); passar do texto para a lista não`, quiet === '' && covered === 'true,true' && crossing === '' && left === 'true,true', { quiet, covered, crossing, left });
    t.destroy();

    // Com o botão apertado (selecionando texto, arrastando algo daqui) a saída não conta; soltar lá fora conta
    const own = setup({ platform });
    own.mouse('mouseMove', IN);
    own.mouse('mouseDown', IN);
    own.mouse('mouseMove', IN2, ['leftbuttondown']);
    own.mouse('mouseLeave', OUT, ['leftbuttondown']);
    const dragging = await own.told();
    own.mouse('mouseUp', OUT);
    const after = await own.told();
    own.mouse('mouseMove', IN);
    own.mouse('mouseDown', IN);
    own.mouse('mouseUp', IN2);
    const click = await own.told();
    check(`${platform}: com o botão apertado a saída não conta; soltar fora da tela conta; um clique aqui, não`, dragging === '' && after === 'true,true' && click === '', { dragging, after, click });
    own.destroy();

    // Uma imagem do e-mail arrastada para a janela de outro programa, por cima do texto: o "soltou" fica com o sistema
    const dropped = setup({ platform });
    dropped.mouse('mouseMove', IN);
    dropped.mouse('mouseDown', IN);
    dropped.mouse('mouseMove', IN2, ['leftbuttondown']);
    dropped.s.cursor = { x: 700, y: 400 };
    await dropped.told(80);
    dropped.focus(false);
    const other = await dropped.told(80);
    dropped.focus(true);
    dropped.mouse('mouseMove', IN);
    await dropped.told(60);
    dropped.focus(false);
    const normal = await dropped.told(80);
    check(`${platform}: algo daqui foi solto em outro programa: quando ele vem para a frente, conta como saída; na vez seguinte, sem arrasto, não`, other === 'true,false' && normal === '', { other, normal });
    dropped.destroy();

    // Palette atrás de outro programa e a saída sem aviso nenhum: a posição do cursor diz
    const silent = setup({ platform, focused: false });
    silent.mouse('mouseMove', IN);
    const inside = await silent.told(80);
    silent.s.cursor = RAIL;
    const rail = await silent.told(80);
    const once = await silent.told(80);
    check(`${platform}, Palette atrás: sem aviso de saída, vale a posição do cursor (uma vez só)`, inside === '' && rail === 'true,false' && once === '', { inside, rail, once });
    silent.destroy();

    // A tela aparece, carrega ou a janela vem para a frente com o ponteiro parado em cima do texto
    const still = setup({ platform, cursor: OUT });
    still.watch.refresh();
    const outside = await still.told();
    still.s.cursor = IN;
    still.watch.refresh();
    const shown = await still.told();
    still.focus(false);
    still.s.cursor = OUT;
    const behind = await still.told(80);
    still.s.cursor = IN;
    still.watch.refresh(); // atrás, com o cursor neste ponto: pode ser a outra janela, por cima
    const kept = await still.told();
    still.focus(true);
    const early = await still.told(5);
    const front = await still.told(60);
    check(`${platform}: tela que aparece ou janela que vem para a frente com o ponteiro parado dentro devolve o texto (a rolagem não se perde); atrás, fica o que se sabia`, outside === 'true,true' && shown === 'false,true' && behind === 'true,false' && kept === 'true,false' && early === '' && front === 'false,true', { outside, shown, behind, kept, early, front });
    // Escondida (outra conta na tela, diálogo da barra): nada
    still.s.shown = false;
    still.watch.refresh();
    still.focus(false);
    still.s.cursor = OUT;
    check(`${platform}: com a tela de e-mail escondida, nada é mandado`, (await still.told(80)) === '');
    still.destroy();
  }

  // macOS com o Palette atrás
  const mac = setup({ platform: 'darwin', focused: false });
  mac.mouse('mouseMove', IN); // entrou (mouseEntered)
  await sleep(10);
  mac.mouse('mouseLeave', IN2); // o 1º movimento ignorado vira uma "saída" com o ponteiro ainda aqui
  const fake = await mac.told(80);
  mac.mouse('mouseWheel', IN2);
  const wheel = await mac.told(80);
  mac.mouse('mouseMove', IN2);
  mac.mouse('mouseLeave', IN2); // a de verdade, para uma janela por cima: movimento e saída do mesmo evento
  const real = await mac.told();
  check('macOS, Palette atrás: a "saída" com o ponteiro ainda dentro não conta (a rolagem do texto não se perde); a de verdade conta', fake === '' && wheel === '' && real === 'true,false', { fake, wheel, real });
  mac.mouse('mouseMove', IN);
  await sleep(10);
  mac.mouse('mouseLeave', IN2);
  mac.s.cursor = OUT; // saiu pela borda: o macOS engole o aviso
  check('macOS, Palette atrás: a saída pela borda, engolida, vem pela posição do cursor', (await mac.told(80)) === 'true,false');
  mac.destroy();

  // ⌘Tab com o ponteiro parado no texto: a janela do outro programa cobre este ponto
  const tab = setup({ platform: 'darwin' });
  tab.mouse('mouseMove', IN);
  tab.focus(false);
  const waiting = await tab.told(80);
  tab.mouse('mouseLeave', IN);
  const hidden = await tab.told();
  check('macOS, ⌘Tab com o ponteiro no texto: enquanto nada o cobre, o texto rola; coberto, conta como saída', waiting === '' && hidden === 'true,false', { waiting, hidden });
  tab.focus(true);
  tab.mouse('mouseMove', IN);
  tab.focus(false);
  await tab.told(60);
  tab.mouse('mouseLeave', IN2); // o ponteiro se mexeu em cima do e-mail à vista: ainda está aqui
  const moved = await tab.told(80);
  tab.mouse('mouseMove', { x: 700, y: 350 });
  tab.mouse('mouseLeave', { x: 700, y: 350 });
  const gone = await tab.told();
  check('macOS, ⌘Tab e o ponteiro se mexe em cima do e-mail à vista: não conta (a primeira rolagem não se perde); a saída depois conta', moved === '' && gone === 'true,false', { moved, gone });
  tab.destroy();

  // Arrastou uma mensagem para uma pasta: o macOS guarda a saída seguinte até o próximo clique. O cursor diz
  const row = setup({ platform: 'darwin' });
  const dragRow = () => {
    row.mouse('mouseMove', IN);
    row.mouse('mouseDown', IN);
    row.mouse('mouseMove', IN2, ['leftbuttondown']);
    row.mouse('mouseMove', IN);
  };
  dragRow();
  const resting = await row.told(100);
  row.s.cursor = OUT;
  const beside = await row.told(80);
  dragRow();
  await row.told(30);
  row.s.cursor = { x: 700, y: 400 }; // em cima do texto, mas nenhum movimento chegou: há outra janela ali
  const over = await row.told(100);
  row.mouse('mouseMove', IN);
  row.mouse('mouseDown', IN);
  row.mouse('mouseUp', IN);
  row.s.cursor = OUT;
  const clicked = await row.told(100);
  check('macOS, depois de arrastar uma mensagem para uma pasta: a saída (também para uma janela por cima) vem pela posição do cursor, até o próximo clique', resting === '' && beside === 'true,true' && over === 'true,true' && clicked === '', { resting, beside, over, clicked });
  row.destroy();

  // Wayland: sem posição de cursor nem de janela
  const wl = setup({ platform: 'linux', wayland: true, focused: false, cursor: { x: 0, y: 0 } });
  wl.mouse('mouseMove', IN);
  wl.s.cursor = { x: 0, y: 0 };
  const poll = await wl.told(80);
  wl.mouse('mouseLeave', { x: 0, y: 0 });
  const leave = await wl.told();
  wl.focus(true); // Alt+Tab com o ponteiro na outra janela: nada diz que ele voltou
  const front = await wl.told(60);
  wl.watch.refresh(); // a tela apareceu: sem saber, o texto fica com o mouse
  const shown = await wl.told();
  check('Wayland: a posição do cursor não vale nada (nunca tira o texto do mouse); a saída avisada vale, também depois de um Alt+Tab', poll === '' && leave === 'true,false' && front === '' && shown === 'false,true', { poll, leave, front, shown });
  wl.destroy();

  // Perdeu o foco já fora: repete, para a tela de toque passar a valer. Destruída: nada
  const blur = setup({});
  blur.mouse('mouseMove', IN);
  blur.mouse('mouseLeave', OUT);
  const first = await blur.told();
  blur.focus(false);
  const again = await blur.told(80);
  blur.mouse('mouseMove', IN);
  blur.mouse('mouseLeave', OUT);
  blur.destroy();
  blur.focus(true);
  check('perdeu o foco com o ponteiro fora: repete com focused=false; tela destruída: nada mais é mandado', first === 'true,true' && again === 'true,false' && (await blur.told(80)) === '' && blur.win.listenerCount('focus') === 0 && blur.win.listenerCount('blur') === 0, { first, again });

  console.log(failed ? `\nFALHOU: ${failed} falha(s)` : '\nOK: 0 falha(s)');
  process.exit(failed ? 1 : 0);
})();
