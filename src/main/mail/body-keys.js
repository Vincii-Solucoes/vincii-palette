'use strict';
// Teclas com o foco no corpo do e-mail (1.8). O corpo é um iframe isolado e sem scripts: depois de um clique no texto, a
// tela não recebe mais nenhuma tecla, e na leitura ampliada o texto ocupa quase tudo. O main vê a tecla antes da página
// (before-input-event): só estas quatro, sem modificador e com o foco num quadro filho, vão à tela como o evento
// 'body-key'; a tela ainda confere se é o corpo. Com o foco na própria página não vai nada: ela já recebe a tecla, e
// agiria duas vezes (o Esc que fecha um modal devolve o foco ao corpo antes de o aviso chegar). Nada é bloqueado:
// selecionar e copiar seguem iguais.
const KEYS = new Set(['escape', 't', 'j', 'k']);

function forwardBodyKeys(wc) {
  wc.on('before-input-event', (_event, input) => {
    if (!input || input.type !== 'keyDown' || input.shift || input.control || input.alt || input.meta || input.isComposing) return;
    const key = String(input.key || '').toLowerCase();
    if (!KEYS.has(key)) return;
    if (input.isAutoRepeat && (key === 't' || key === 'escape')) return; // segurar não fica trocando
    if (wc.isDestroyed() || !wc.focusedFrame || wc.focusedFrame === wc.mainFrame) return;
    wc.send('mail:event', 'body-key', { key });
  });
}

module.exports = { forwardBodyKeys };
