// Verificação rápida sem interação: abre o app num perfil temporário (smoke.nosync/profile), cria
// uma conta de teste, espera o WhatsApp Web carregar, tira screenshots da barra lateral e da conta
// e grava smoke.nosync/smoke.json (UA, título, permissões de mídia, patch de notificações).
// E-mail (1.5.0): com PALETTE_SMOKE_MAIL=host:imaps:imap:smtps:submission o smoke também testa o cliente de e-mail
// contra o servidor de teste (scripts/mail-test); PALETTE_SMOKE_ONLY=mail roda só essa parte, em smoke.nosync/mail
// com perfil novo a cada rodada. O ambiente passa inteiro ao app (PALETTE_SMOKE_*, PALETTE_MAIL_*).
// O jeito completo (sobe o contêiner, roda e resume) é scripts/mail-test/run-mac.sh.
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const electron = require('electron');

const root = path.join(__dirname, '..');
const onlyMail = process.env.PALETTE_SMOKE_ONLY === 'mail';
const out = onlyMail ? path.join(root, 'smoke.nosync', 'mail') : path.join(root, 'smoke.nosync');
if (onlyMail) fs.rmSync(out, { recursive: true, force: true }); // a conta de e-mail nasce pelo formulário: perfil sempre novo
// Perfil sempre novo também no smoke completo: ele conta com a primeira abertura (boas-vindas, pastas Trabalho e
// Pessoal criadas uma vez — e apagadas pela própria rodada anterior)
else fs.rmSync(path.join(out, 'profile'), { recursive: true, force: true });
const result = spawnSync(electron, ['.'], {
  cwd: root,
  stdio: 'inherit',
  env: { ...process.env, PALETTE_SMOKE: out, PALETTE_USER_DATA: path.join(out, 'profile'), PALETTE_STUCK_MS: '45000' },
});
process.exit(result.status ?? 1);
