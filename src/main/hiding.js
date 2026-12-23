'use strict';
// Conta escondida de verdade (1.7), sem Electron (testado por scripts/hide-test.js).
// As views nascem com backgroundThrottling: false (toques, mensagens e áudio seguem em segundo plano) e, para o
// Chromium, uma view mostrada uma vez segue "visível" para sempre: continua desenhando, com prioridade de aba na frente
// e sem as faxinas de memória de aba escondida. Uma conta web (WhatsApp, Telegram, Outlook) fora da tela há 60 s passa a
// escondida de verdade (webContents.setBackgroundThrottling(true)); os timers da página continuam no ritmo normal pelo
// --disable-background-timer-throttling (o poll de 1 s da ligação, o login e o vigia de carga). Nunca a conta na tela,
// a que está tocando, a que está numa ligação (atendida, sem janela própria: no Telegram, a ligação 1:1 ou em grupo,
// body.is-calling ou o popup da ligação aberto; no WhatsApp, a interface de ligação na página — o som some com a outra
// ponta calada), a que tem som, a que tem janela aberta (pop-out da ligação, janela do Outlook), a em tela cheia, a que
// ainda carrega (não chegou às conversas nem à tela de entrada: o vigia de carga presa olha a tela dela, e uma recarga
// do próprio serviço acorda a conta até ela assentar), nem o e-mail (tela local, sem página remota).
// Escondida, libera memória (wa:trim → webFrame.clearCache()) 5 min depois e a cada 60 min, e 60 s depois de acordar —
// nunca tocando, numa ligação, com som, com janela, carregando ou até 30 s depois de chegar mensagem.

const WEB_SERVICES = new Set(['whatsapp', 'telegram', 'outlook']);

/** Por que a conta tem de ficar acordada agora (código ASCII) ou null = pode esconder. */
function keepAwakeReason({ service, active, ringing, inCall, audible, popup, fullscreen, booting, enabled } = {}) {
  if (enabled === false) return 'desligado';
  if (!WEB_SERVICES.has(service)) return 'email';
  if (active) return 'tela';
  if (ringing) return 'toque';
  if (inCall) return 'ligacao';
  if (audible) return 'som';
  if (popup) return 'janela';
  if (fullscreen) return 'tela-cheia';
  if (booting) return 'carregando';
  return null;
}

const shouldHide = (state) => keepAwakeReason(state) === null;

/**
 * Tempos. testMs (PALETTE_HIDE_AFTER_MS, só nos testes) encurta o esconder e a 1ª liberação para testMs, a espera
 * depois de mensagem para no máximo testMs e o "depois de acordar" para testMs.
 */
function hideTiming(testMs = 0) {
  const n = Number.isFinite(Number(testMs)) && Number(testMs) > 0 ? Math.round(Number(testMs)) : 0;
  if (!n) return { hideAfter: 60000, trimFirst: 300000, trimEvery: 3600000, quiet: 30000, retry: 60000, wake: 60000 };
  return { hideAfter: n, trimFirst: n, trimEvery: Math.max(10 * n, 60000), quiet: Math.min(n, 30000), retry: Math.max(1000, Math.round(n / 2)), wake: n };
}

/** Por que não liberar memória agora (código) ou null. */
function trimBlockReason({ hidden, ringing, inCall, audible, popup, loading, lastMessageAt = 0, now = Date.now(), quiet = 30000 } = {}) {
  if (!hidden) return 'visivel';
  if (ringing) return 'toque';
  if (inCall) return 'ligacao';
  if (audible) return 'som';
  if (popup) return 'janela';
  if (loading) return 'carregando';
  if (lastMessageAt && now - lastMessageAt < quiet) return 'mensagem';
  return null;
}

/** Quanto esperar para tentar de novo uma liberação barrada (a de mensagem espera o fim da janela de silêncio). */
function trimRetryIn(reason, { lastMessageAt = 0, now = Date.now(), quiet = 30000, retry = 60000 } = {}) {
  if (reason === 'mensagem') return Math.max(250, quiet - (now - lastMessageAt) + 250);
  return retry;
}

module.exports = { keepAwakeReason, shouldHide, hideTiming, trimBlockReason, trimRetryIn, WEB_SERVICES };
