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
// (foldersImplicitParentHeading). 1.6.0, etapa "pastas": criar pelo "+" (nome com o separador fica no modal), menu da
// pasta, subpasta, mover com V e arrastando, marcar tudo como lida, renomear com a filha aberta (a tela segue), "…" à
// vista na janela estreita, apagar (Lixeira, volta para a Entrada), Lixeira sem Renomear/Apagar e o vigia de pé.
// 1.6.0, etapa "assinatura": JPEG com GPS escolhido pelo seletor do Palette (o guardado sem EXIF, 0600), prévia com
// sandbox e CSP, faixa do editor (colocada, editada/Recolocar, Tirar), envio para si (imagem embutida, sem chip), HTML
// em windows-1252 (texto, notas, "Baixar imagens" recusando o endereço local), o HTML guardado lido pelo DOMParser,
// "desatualizada" + Usar a nova e "Só texto" apagando a pasta.
// 1.6.0, etapa "modelos": salvar a mensagem como modelo pela tela (popover sem modelos; arquivo 0600 sem a conta, sem a
// assinatura), inserir pelo menu (assunto, texto + a assinatura uma vez, 1º campo selecionado e a dica), Tab para o
// próximo campo, enviar com campo sobrando pergunta ("Voltar e preencher" seleciona), renomear (mesmo id) e excluir no
// Gerenciar, e pela API da tela: 70 KB recusado, a conta vinda da tela ignorada, o 101º recusado; os do smoke saem.
// 1.6.0, etapas "agendar" e "agendados" (com PALETTE_SCHEDULE_MIN_MS): agendar pela tela com anexo e assinatura de
// imagem (modal, horário cedo demais, ↑ na hora, aviso com Desfazer), o agendado no disco (0700/0600, a cópia do anexo,
// o instantâneo da assinatura), Agendados com a linha e o leitor, a saída na hora (uma cópia na Entrada e uma em
// Enviados, a imagem embutida, o aviso) e a pasta sumindo; Desfazer, Editar e Reagendar no editor, fechar devolvendo,
// Reagendar… e Enviar agora no leitor, Cancelar envio, Excluir; a resposta saindo com o instantâneo depois de a conta
// voltar a "Só texto"; escritos à mão: "sending" já em Enviados (sem segunda cópia), "sending" fora (incerto, Conferir e
// Enviar mesmo assim), 2 h de atraso (sai, "Enviado com atraso") e 30 h (espera, "!" no painel, o clique no aviso abre
// nele); o calls.log sem assunto nem destinatário e o agendado que ficou saindo com a conta. Etapa "agendado sem conexão"
// (revisão final): uma 2ª conta com o SMTP num proxy local; a porta fechada dá "Sem conexão — tenta de novo às …" e o
// recuo de 1 min, sem nada enviado; a porta de volta, sai uma vez só, com a mesma configuração da conta; o log só com
// o código.
// 1.7, etapa "painel": o ≡ ao lado recolhe (o leitor alarga; palette.json com mailFoldersCollapsed true), a conta
// recarregada (⌘R) abre recolhida pelo mail:info, a gaveta abre por cima com o foco na pasta aberta, Esc devolve ao ≡,
// escolher uma pasta fecha, "Fixar ao lado" volta e grava false, e ⌘B/Ctrl+B pelo sendInputEvent troca e grava.
// 1.8, etapa "larguras": arrastar as duas divisórias de verdade (sendInputEvent) muda a tela ao vivo e grava no
// palette.json (mailPaneWidths), a conta recarregada abre com elas, "Ampliar leitura" esconde a lista e as pastas sem
// recarregar o corpo e o Esc traz de volta, e dois cliques em cada divisória voltam ao padrão. paneBodyKeys (T e Esc
// reais pelo xdotool, com o foco no texto do e-mail) só existe no contêiner Linux: não é obrigatória aqui.
// 1.9, etapa "arrastar": um arquivo solto em cima do texto do e-mail abre o editor com ele, outros soltos com o editor
// aberto anexam, a pasta tem aviso, o e-mail chega com os três e o temporário do que não veio do disco sai. dropReal (um
// arrasto do X11 de verdade, com o mouse do xdotool) só existe no contêiner Linux: não é obrigatória aqui.
// 1.7, etapa "esvaziar": "Esvaziar" no cabeçalho da Lixeira, a confirmação com a contagem do plano começando no
// Cancelar (Cancelar não apaga), o fim (o toast com a contagem, nada no servidor, o botão sai), o Spam pelo menu da
// pasta e o vigia de pé.
// 1.7, etapa "seleção" (com PALETTE_MAIL_BATCH_CHUNK=2): Shift-clique e ⌘/Ctrl-clique de verdade marcam sem abrir, E
// nas 5 vai em 3 pedaços (o main conta os move) e o Desfazer as devolve marcadas, Delete leva à Lixeira, lá 2 marcadas
// + Delete perguntam "2 mensagens" e somem do servidor, U e L valem para as 7 (no servidor), arrastar uma marcada leva
// as duas, com "Agrupar" a conversa inteira vai junto, trocar de pasta limpa e o calls.log da etapa não tem assunto nem
// endereço. selKeysReal (Ctrl+A e Ctrl+Z reais pelo xdotool) só existe no contêiner Linux: não é obrigatória aqui.
// As listas abaixo são lidas também pelo resumo do e-mail do scripts/linux-test/run-smoke.sh (Python, sem Node no
// contêiner): uma declaração `const NOME = [...];` por lista, só strings entre aspas e `...OUTRA` (smoke-tools-test, D).
const SIG_CHECKS = ['sigFixtureHasGps', 'sigImagePicked', 'sigPreviewSandboxed', 'sigFooterNoExif', 'sigFilesPrivate', 'sigBandPlaced', 'sigBandEditReinsertRemove', 'sigSent', 'sigArrivesInline', 'sigReaderNoChip', 'sigImportCharset', 'sigImportNotes', 'sigFetchRefusesPrivate', 'sigHtmlFiles', 'sigStoredDomSafe', 'sigBandStaleAfterSave', 'sigTextOnlyDeletesFolder'];
const FOLDER_CHECKS = ['folderNameRefusedLocally', 'folderCreated', 'folderMenu', 'folderSubCreated', 'folderMoveKey', 'folderDrop', 'folderMarkRead', 'folderRenameFollows', 'folderMoreNarrow', 'folderDeleted', 'folderSpecialMenu', 'folderWatcherOnline'];
const TEMPLATE_CHECKS = ['tplPopoverWhenEmpty', 'tplSavedFromScreen', 'tplInserted', 'tplTabNextField', 'tplLeftoverConfirm', 'tplRenamed', 'tplDeleted', 'tplBodyTooLarge', 'tplIgnoresScreenAccount', 'tplLimit101', 'tplCleanup'];
const SCHEDULE_CHECKS = ['schedImageSignature', 'schedModalOpens', 'schedModalEarlyAndArrow', 'schedScheduled', 'schedJobOnDisk', 'schedFolderShows', 'schedSentOnce', 'schedArrivesWithSnapshot', 'schedNotified', 'schedFolderHides', 'schedReplyScheduled', 'schedSnapshotSurvivesTextOnly', 'schedUndo', 'schedEditInEditor', 'schedEditCloseRestores', 'schedRescheduleAndSendNow', 'schedCancelSend', 'schedDelete', 'schedReplySnapshotSig', 'schedSendingAlreadySent', 'schedSendingUncertain', 'schedLate2hSent', 'schedLate30hHeld', 'schedFailureClickOpens', 'schedUncertainCheckAndSend', 'schedKeepLoaded', 'schedCallsLog', 'schedRemovedWithAccount', 'schedSmtpDownRetry', 'schedSmtpBackSentOnce', 'schedSmtpDownLog'];
const PANE_CHECKS = ['paneCollapse', 'paneDrawer', 'panePin', 'panePref', 'paneDrag', 'paneWidthPref', 'paneReaderWide', 'paneReset'];
const DROP_CHECKS = ['dropOpensEditor', 'dropAttaches', 'dropFolderNotice', 'dropSent', 'dropTempCleared', 'dropDiskKept', 'dropLogClean'];
const EMPTY_CHECKS = ['emptyButton', 'emptyCancelKeeps', 'emptyDone', 'emptyToast', 'emptySpam', 'emptyWatcherOnline'];
const SEL_CHECKS = ['selShiftRange', 'selToggleMod', 'selArchiveChunked', 'selUndoMove', 'selDeleteToTrash', 'selForeverConfirm', 'selMarkRead', 'selTagBatch', 'selDragBatch', 'selConvBatch', 'selClearedOnFolder', 'selLogClean'];
const REQUIRED = ['editFormSmtpVisible', 'smtpRowNoSecret', 'smtpOnlyPassword', 'smtpToastCleared', 'rescueSkipsUnopened', 'rescueSaveAs', 'quitTwiceSamePromise', 'customFolderRows', 'foldersImplicitParentHeading', ...FOLDER_CHECKS, ...SIG_CHECKS, ...TEMPLATE_CHECKS, ...SCHEDULE_CHECKS, ...PANE_CHECKS, ...DROP_CHECKS, ...EMPTY_CHECKS, ...SEL_CHECKS];
const NEW_CHECKS = ['editFormSmtpVisible', 'smtpRowNoSecret', 'smtpOnlyPassword', 'smtpToastCleared', 'rescueSkipsUnopened', 'rescueKeepsEdited', 'rescueSaveAs', 'quitTwiceSamePromise', 'customFolderRows', 'foldersImplicitParentHeading', ...FOLDER_CHECKS, ...SIG_CHECKS, ...TEMPLATE_CHECKS, ...SCHEDULE_CHECKS, ...PANE_CHECKS, 'paneShortcut', 'paneBodyKeys', ...DROP_CHECKS, 'dropReal', ...EMPTY_CHECKS, ...SEL_CHECKS, 'selKeysReal'];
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
