// Verificação rápida sem interação: abre o app num perfil temporário (smoke.nosync/profile), cria
// uma conta de teste, espera o WhatsApp Web carregar, tira screenshots da barra lateral e da conta
// e grava smoke.nosync/smoke.json (UA, título, permissões de mídia, patch de notificações).
// E-mail (1.5.0): com PALETTE_SMOKE_MAIL=host:imaps:imap:smtps:submission o smoke também testa o cliente de e-mail
// contra o servidor de teste (scripts/mail-test); PALETTE_SMOKE_ONLY=mail roda só essa parte, em smoke.nosync/mail
// com perfil novo a cada rodada. O ambiente passa inteiro ao app (PALETTE_SMOKE_*, PALETTE_MAIL_*).
// O jeito completo (sobe o contêiner, roda e resume) é scripts/mail-test/run-mac.sh.
// Resumo (1.7): no fim do smoke completo, scripts/summary-app.js confere as conferências obrigatórias do app (memória,
// conta escondida de verdade, corretor; e, com PALETTE_SMOKE_MAIL, as do e-mail pelo scripts/mail-test/summary.js) e o
// código de saída é o dele quando o app saiu bem (PALETTE_SMOKE_NO_SUMMARY=1 pula). Só o e-mail (PALETTE_SMOKE_ONLY=mail)
// não passa por ele: o run-mac.sh resume com o summary.js.
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const electron = require('electron');

const root = path.join(__dirname, '..');
const onlyMail = process.env.PALETTE_SMOKE_ONLY === 'mail';
const out = onlyMail ? path.join(root, 'smoke.nosync', 'mail') : path.join(root, 'smoke.nosync');
if (onlyMail) fs.rmSync(out, { recursive: true, force: true }); // a conta de e-mail nasce pelo formulário: perfil sempre novo
else {
  // Perfil sempre novo também no smoke completo: ele conta com a primeira abertura (boas-vindas, pastas Trabalho e
  // Pessoal criadas uma vez — e apagadas pela própria rodada anterior)
  fs.rmSync(path.join(out, 'profile'), { recursive: true, force: true });
  // O smoke.json da rodada anterior sai antes de abrir o app: o app só grava o dele no fim, e um app que sai com 0 sem
  // terminar (⌘Q, kill: o SIGTERM do Palette chama app.quit()) deixaria o resumo aprovar o resultado de outra rodada.
  // Sem arquivo, o summary-app.js sai com 2
  fs.rmSync(path.join(out, 'smoke.json'), { force: true });
}
const env = {
  ...process.env,
  PALETTE_SMOKE: out,
  PALETTE_USER_DATA: path.join(out, 'profile'),
  PALETTE_STUCK_MS: '45000',
  // PALETTE_MEM_LOG_MS: a linha "memória" do calls.log a cada 30 s (no app, 5 min e depois 30 min); PALETTE_HIDE_AFTER_MS:
  // a conta fora da tela fica escondida de verdade em 8 s (no app, 60 s) e a 1ª liberação de memória 8 s depois (5 min)
  PALETTE_MEM_LOG_MS: process.env.PALETTE_MEM_LOG_MS || '30000',
  PALETTE_HIDE_AFTER_MS: process.env.PALETTE_HIDE_AFTER_MS || '8000',
};
// E-mail: a etapa "seleção" confere os lotes em pedaços de 2 (5 mensagens = 3 move; U e L nas 7 = 4 chamadas), como o
// run-mac.sh e o run-smoke.sh põem. Sem isso o pedaço é o de verdade (200), tudo vai num pedido só e quatro conferências
// reprovam sem bug; o lote no tamanho real fica no screen-test
if (process.env.PALETTE_SMOKE_MAIL) env.PALETTE_MAIL_BATCH_CHUNK = process.env.PALETTE_MAIL_BATCH_CHUNK || '2';
const result = spawnSync(electron, ['.'], { cwd: root, stdio: 'inherit', env });
let status = result.status ?? 1;
if (!onlyMail && !process.env.PALETTE_SMOKE_NO_SUMMARY) {
  const args = [path.join(__dirname, 'summary-app.js'), path.join(out, 'smoke.json'), ...(process.env.PALETTE_SMOKE_MAIL ? ['--mail'] : [])];
  const summary = spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit' });
  if (status === 0) status = summary.status ?? 1;
}
process.exit(status);
