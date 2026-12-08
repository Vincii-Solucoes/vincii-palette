'use strict';
// Resumo do smoke do e-mail: lê o smoke.json (chave "mail", gravada por src/main/smoke-mail.js) e mostra o que falhou.
//   ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron scripts/mail-test/summary.js smoke.nosync/mail/smoke.json
// Código de saída: 0 tudo certo, 1 alguma conferência falhou ou ausente, ou etapa com erro, 2 sem resultado do e-mail.
const fs = require('node:fs');

const file = process.argv[2];
let info;
try {
  info = JSON.parse(fs.readFileSync(file, 'utf8'));
} catch (e) {
  console.log(`sem smoke.json legível (${file}): ${e.message}`);
  process.exit(2);
}
const mail = info && info.mail;
if (!mail || !mail.checks) {
  console.log('smoke.json sem a parte do e-mail (o runSmoke chamou o smokeMail? PALETTE_SMOKE_MAIL estava definido?)');
  if (mail && mail.errors) console.log('erros:', JSON.stringify(mail.errors));
  if (mail && mail.erro) console.log(`o smokeMail lançou: ${String(mail.erro).split('\n')[0]}`);
  process.exit(2);
}
// Conferências das rodadas de correções (1.5.0). 2ª: campo da senha do SMTP à vista na edição, campo "Senha do SMTP"
// da tela sem a senha da conta, resgate de mail-tmp na partida e saída com dois ⌘Q. 3ª: o aviso fixo "Recebimento ok;
// o envio falhou" sai sozinho quando a senha do envio é salva (smtpToastCleared) e a cópia do "Salvar como" ao lado de
// um anexo aberto vai para a Downloads do smoke com a marca de download, sem as travas do editor (rescueSaveAs).
// Ausente = a etapa parou antes de gravar (veja o erro dela), o smoke parou antes (conta de teste não criada) ou o
// smoke.json é de uma versão anterior. rescueKeepsEdited só existe quando a etapa "anexos" abriu um anexo: aparece no
// resumo, mas não é obrigatória. 1.5.1: abrir uma pasta comum com mensagens (Clientes/2026) lista as linhas, sem o
// "Não foi possível carregar" (customFolderRows); a mãe implícita "Recibos & Notas" é título no painel, não botão
// (foldersImplicitParentHeading).
const REQUIRED = ['editFormSmtpVisible', 'smtpRowNoSecret', 'smtpOnlyPassword', 'smtpToastCleared', 'rescueSkipsUnopened', 'rescueSaveAs', 'quitTwiceSamePromise', 'customFolderRows', 'foldersImplicitParentHeading'];
const NEW_CHECKS = ['editFormSmtpVisible', 'smtpRowNoSecret', 'smtpOnlyPassword', 'smtpToastCleared', 'rescueSkipsUnopened', 'rescueKeepsEdited', 'rescueSaveAs', 'quitTwiceSamePromise', 'customFolderRows', 'foldersImplicitParentHeading'];
const entries = Object.entries(mail.checks);
const failed = entries.filter(([, value]) => !value);
const missing = REQUIRED.filter((key) => !(key in mail.checks));
const errors = Object.entries(mail.errors || {});
const short = (value) => {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return text && text.length > 160 ? `${text.slice(0, 160)}…` : text;
};
console.log(
  `E-mail: ${entries.length - failed.length} de ${entries.length} conferências ok${missing.length ? `, ${missing.length} ausente(s)` : ''}${errors.length ? `, ${errors.length} etapa(s) com erro` : ''}`,
);
const fresh = NEW_CHECKS.filter((key) => key in mail.checks).map((key) => `${key} ${mail.checks[key] ? 'ok' : 'FALHOU'}`);
if (fresh.length) console.log(`  novas: ${fresh.join(', ')}`);
for (const [key] of failed) console.log(`  FALHOU ${key}${mail.details && key in mail.details ? ` — ${short(mail.details[key])}` : ''}`);
for (const key of missing) console.log(`  AUSENTE ${key} (a etapa não gravou a conferência)`);
for (const [stepName, message] of errors) console.log(`  ERRO na etapa "${stepName}": ${message}`);
// erro fora das etapas (gravado pelo runMailSmoke do main quando o smokeMail lança)
if (mail.erro) console.log(`  ERRO no smokeMail: ${String(mail.erro).split('\n')[0]}`);
if (mail.timings) console.log(`  tempo: ${Math.round(Object.values(mail.timings).reduce((a, b) => a + b, 0) / 1000)} s`);
if (Array.isArray(info.shotErrors) && info.shotErrors.length) console.log(`  capturas com erro: ${info.shotErrors.join('; ')}`);
process.exit(failed.length || missing.length || errors.length || mail.erro ? 1 : 0);
