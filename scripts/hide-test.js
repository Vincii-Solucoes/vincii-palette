'use strict';
// Testes da conta escondida de verdade (1.7), sem Electron: node scripts/hide-test.js (< 1 s; MEMORY_ROOT=<pasta com
// src/> testa outra versão): quando a conta fica escondida e quando a memória dela é liberada (src/main/hiding.js).
const path = require('node:path');

const root = process.env.MEMORY_ROOT ? path.resolve(process.env.MEMORY_ROOT) : path.join(__dirname, '..');
let passed = 0;
let failed = 0;
const check = (name, cond, detail) => {
  if (cond) passed++;
  else {
    failed++;
    console.log(`FALHOU ${name}${detail !== undefined ? ` — ${JSON.stringify(detail).slice(0, 400)}` : ''}`);
  }
};

{
  let H = null;
  try {
    H = require(path.join(root, 'src', 'main', 'hiding.js'));
  } catch (e) {
    check('0 carregar src/main/hiding.js', false, e.message);
  }
  if (H) {
    const base = { service: 'whatsapp', active: false, ringing: false, audible: false, popup: false, fullscreen: false, enabled: true };
    check('1 WhatsApp fora da tela esconde', H.shouldHide(base) && H.keepAwakeReason(base) === null);
    check('2 Telegram e Outlook fora da tela escondem', H.shouldHide({ ...base, service: 'telegram' }) && H.shouldHide({ ...base, service: 'outlook' }));
    check('3 e-mail nunca', H.keepAwakeReason({ ...base, service: 'mail' }) === 'email');
    check('4 serviço desconhecido nunca', H.keepAwakeReason({ ...base, service: 'x' }) === 'email' && H.keepAwakeReason({}) === 'email');
    check('5 a da tela nunca', H.keepAwakeReason({ ...base, active: true }) === 'tela');
    check('6 tocando nunca', H.keepAwakeReason({ ...base, ringing: true }) === 'toque');
    check('7 com som nunca', H.keepAwakeReason({ ...base, audible: true }) === 'som');
    check('8 com janela aberta nunca', H.keepAwakeReason({ ...base, popup: true }) === 'janela');
    check('9 em tela cheia nunca', H.keepAwakeReason({ ...base, fullscreen: true }) === 'tela-cheia');
    check('10 chave desligada (settings.hiddenThrottle false) nunca', H.keepAwakeReason({ ...base, enabled: false }) === 'desligado');
    check('11 sem a chave (undefined) = ligada', H.shouldHide({ ...base, enabled: undefined }));
    // Página ainda carregando (não chegou às conversas nem à tela de entrada): o vigia de carga presa olha a tela dela
    check('11b carregando nunca', H.keepAwakeReason({ ...base, booting: true }) === 'carregando' && H.shouldHide({ ...base, booting: false }));
    const t = H.hideTiming();
    check('12 tempos padrão: 60 s, 5 min, 60 min, 30 s, 60 s depois de acordar', t.hideAfter === 60000 && t.trimFirst === 300000 && t.trimEvery === 3600000 && t.quiet === 30000 && t.wake === 60000, t);
    const q = H.hideTiming(8000);
    check('13 PALETTE_HIDE_AFTER_MS encurta o esconder e a 1ª liberação', q.hideAfter === 8000 && q.trimFirst === 8000 && q.quiet === 8000 && q.wake === 8000 && q.trimEvery >= 60000, q);
    check('14 valor inválido = padrão', H.hideTiming('x').hideAfter === 60000 && H.hideTiming(-5).hideAfter === 60000);
    const now = 1_000_000;
    const hidden = { hidden: true, ringing: false, audible: false, popup: false, loading: false, lastMessageAt: 0, now, quiet: 30000 };
    check('15 libera escondida e quieta', H.trimBlockReason(hidden) === null);
    check('16 não libera visível', H.trimBlockReason({ ...hidden, hidden: false }) === 'visivel');
    check('17 não libera tocando, com som, com janela ou carregando', H.trimBlockReason({ ...hidden, ringing: true }) === 'toque' && H.trimBlockReason({ ...hidden, audible: true }) === 'som' && H.trimBlockReason({ ...hidden, popup: true }) === 'janela' && H.trimBlockReason({ ...hidden, loading: true }) === 'carregando');
    check('18 não libera até 30 s depois de mensagem', H.trimBlockReason({ ...hidden, lastMessageAt: now - 29000 }) === 'mensagem' && H.trimBlockReason({ ...hidden, lastMessageAt: now - 30000 }) === null);
    check('19 mensagem: tenta de novo no fim do silêncio', H.trimRetryIn('mensagem', { lastMessageAt: now - 20000, now, quiet: 30000 }) === 10250 && H.trimRetryIn('carregando', { retry: 60000 }) === 60000);
    // Ligação atendida e ainda aberta, sem janela própria (popup do Telegram, interface do WhatsApp na página) e sem som
    // (a outra ponta calada): fica acordada e não libera memória — nos três serviços web; a da tela e o toque vêm antes
    check('20 numa ligação nunca (sem som nem janela)', H.keepAwakeReason({ ...base, inCall: true }) === 'ligacao' && !H.shouldHide({ ...base, service: 'telegram', inCall: true }) && H.keepAwakeReason({ ...base, service: 'outlook', inCall: true }) === 'ligacao');
    check('21 ligação: a ordem dos motivos (tela, toque, ligação, som)', H.keepAwakeReason({ ...base, inCall: true, active: true }) === 'tela' && H.keepAwakeReason({ ...base, inCall: true, ringing: true }) === 'toque' && H.keepAwakeReason({ ...base, inCall: true, audible: true }) === 'ligacao' && H.keepAwakeReason({ ...base, inCall: true, enabled: false }) === 'desligado' && H.keepAwakeReason({ ...base, service: 'mail', inCall: true }) === 'email');
    check('22 ligação terminada volta a esconder', H.shouldHide({ ...base, inCall: false }) && H.shouldHide({ ...base, inCall: undefined }));
    check('23 não libera memória numa ligação', H.trimBlockReason({ ...hidden, inCall: true }) === 'ligacao' && H.trimBlockReason({ ...hidden, inCall: true, ringing: true }) === 'toque' && H.trimBlockReason({ ...hidden, inCall: false }) === null && H.trimRetryIn('ligacao', { retry: 60000 }) === 60000);
  }
}

console.log(`hide-test: ${passed} PASS, ${failed} FAIL`);
process.exit(failed ? 1 : 0);
