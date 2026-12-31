'use strict';
// O ponteiro está fora da tela de e-mail? (1.9) Um arquivo arrastado que entra direto no corpo do e-mail (iframe em outro
// processo, sem scripts) nunca chega à página. Por isso, com o ponteiro fora, a página tira os iframes do caminho do mouse
// (body.pointer-away), e o primeiro movimento aqui dentro devolve. Só a página não basta para saber da saída: com outra
// janela por cima do texto (o Finder, o Explorer: o caso comum de quem arrasta), o Chromium avisa só o processo do iframe.
// O main vê o mouse de todos os quadros (before-mouse-event) e a posição do cursor, e manda à página o evento 'pointer'
// { away, focused }. Na dúvida, o texto continua recebendo o mouse: perder uma rolagem ou um clique seria pior.
const PAIR_MS = 4; // macOS: movimento e saída do mesmo evento do sistema
const held = (m) => (m.modifiers || []).some((x) => /buttondown$/i.test(x));

function watchPointer(wc, { win, view, screen, isShown, platform = process.platform, wayland = process.env.XDG_SESSION_TYPE === 'wayland', settleMs = 40, pollMs = 300, focusMs = 250 }) {
  let out = false; // a página já foi avisada de que o ponteiro saiu (e nada do mouse chegou depois)
  let last = null; // o último evento do mouse aqui dentro: { type, at, x, y, focused, held } (posição na tela)
  // Botão apertado aqui sem o "soltou": o sistema fica com ele quando algo da própria tela é arrastado (uma mensagem para
  // uma pasta, uma imagem para o Finder). No macOS o Chromium guarda a saída seguinte até o próximo clique
  let down = false;
  let leaving = null;
  let poll = null;
  let checking = null;
  // No Wayland o sistema não diz onde está o cursor nem a janela
  const cursorKnown = !(platform === 'linux' && wayland);
  const alive = () => !wc.isDestroyed() && !win.isDestroyed();

  const inside = (p) => {
    const w = win.getContentBounds();
    const v = view.getBounds();
    const left = w.x + v.x;
    const top = w.y + v.y;
    return p.x > left && p.y > top && p.x < left + v.width - 1 && p.y < top + v.height - 1;
  };
  const tell = (away) => {
    out = away;
    if (alive()) wc.send('mail:event', 'pointer', { away, focused: win.isFocused() });
  };
  const stopPoll = () => {
    clearInterval(poll);
    poll = null;
  };
  // Com o Palette atrás de outro programa nem toda saída tem aviso (o macOS engole a que vem depois de movimentos
  // ignorados), nem no macOS depois de um arrasto daqui: enquanto o ponteiro não saiu, confere onde ele está
  const unsure = () => !win.isFocused() || (platform === 'darwin' && down);
  const startPoll = () => {
    if (poll || out || !cursorKnown || !alive() || !unsure() || !isShown()) return;
    let before = null;
    poll = setInterval(() => {
      if (out || !alive() || !unsure() || !isShown()) {
        stopPoll();
        return;
      }
      if (last && last.held && Date.now() - last.at < 3 * pollMs) return; // selecionando texto até fora da tela
      const c = screen.getCursorScreenPoint();
      // Na frente todo movimento aqui chega: o cursor noutro ponto sem evento nenhum está em cima de outra janela
      const covered = win.isFocused() && !!last && before === last && Math.hypot(c.x - last.x, c.y - last.y) > 2;
      before = last;
      if (inside(c) && !covered) return;
      stopPoll();
      tell(true);
    }, pollMs);
    if (poll.unref) poll.unref();
  };

  const onMouse = (_event, m) => {
    if (!m) return;
    const now = Date.now();
    const at = { type: m.type, at: now, x: m.globalX, y: m.globalY, focused: win.isFocused(), held: held(m) };
    clearTimeout(leaving); // do corpo do e-mail para a lista: a saída de um vem junto com o movimento no outro
    leaving = null;
    if (m.type !== 'mouseLeave') {
      if (m.type === 'mouseDown') down = down || m.button === 'left';
      else if (m.type === 'mouseUp') down = down && m.button !== 'left';
      else if (m.type === 'mouseMove' && platform !== 'darwin' && !held(m)) down = false;
      last = at;
      out = false; // a página vê o mesmo sinal e devolve os iframes sozinha
      // Selecionando texto até fora da tela: a saída veio com o botão apertado, e o "soltou" é o último aviso
      if (m.type === 'mouseUp' && cursorKnown && !inside(at)) leaving = setTimeout(() => tell(true), settleMs);
      else startPoll();
      return;
    }
    if (held(m)) return; // o gesto começou aqui e ainda não acabou
    // macOS com o Palette atrás: o Chromium ignora os movimentos e manda uma "saída" com o ponteiro ainda aqui dentro. A
    // de verdade vem colada num movimento do mesmo evento ou, logo depois de ir a outro programa (⌘Tab), com o ponteiro
    // parado: a janela dele cobriu este ponto
    const still = !!last && last.x === at.x && last.y === at.y;
    const paired = still && last.type === 'mouseMove' && now - last.at <= PAIR_MS;
    const fake = platform === 'darwin' && !at.focused && inside(at) && !!last && !paired && !(still && last.focused);
    if (fake) {
      startPoll();
      return;
    }
    leaving = setTimeout(() => tell(true), settleMs);
  };

  /** A tela apareceu, carregou ou a janela veio para a frente: o ponteiro pode estar parado aqui dentro, sem evento nenhum. */
  const refresh = () => {
    if (!alive() || !isShown()) return;
    // Com o Palette atrás, o cursor pode estar neste ponto e em cima de outra janela: fica o que já se sabia
    tell((out && !win.isFocused()) || (cursorKnown && !inside(screen.getCursorScreenPoint())));
    startPoll();
  };
  const onFocus = () => {
    stopPoll();
    clearTimeout(checking);
    if (out && !cursorKnown) return; // Wayland: se a janela aparece embaixo do ponteiro, o sistema avisa a entrada
    checking = setTimeout(() => win.isDestroyed() || !win.isFocused() || refresh(), focusMs); // quem chega arrastando mostra o arrasto antes
  };
  const onBlur = () => {
    clearTimeout(checking);
    // Outro programa na frente depois de um arrasto daqui: a saída não veio, nem vem. E numa tela de toque o aviso só vale
    // com o Palette atrás (a página decide): repete
    const lost = down;
    down = false;
    if (out || lost) tell(true);
    else startPoll();
  };
  wc.on('before-mouse-event', onMouse);
  win.on('focus', onFocus);
  win.on('blur', onBlur);
  const stop = () => {
    stopPoll();
    clearTimeout(leaving);
    clearTimeout(checking);
    if (!win.isDestroyed()) {
      win.removeListener('focus', onFocus);
      win.removeListener('blur', onBlur);
    }
  };
  wc.once('destroyed', stop);
  return { refresh, stop };
}

module.exports = { watchPointer };
