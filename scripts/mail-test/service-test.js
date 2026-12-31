'use strict';
// Teste do MAIN do e-mail (src/main/mail/service.js) sem tela, sem servidor e sem Keychain: o serviço de verdade com um
// AccountManager falso (uma conta de e-mail, view falsa que guarda os eventos mandados à tela) e os canais mail:*
// capturados do ipcMain. O motor (utilityProcess) só sobe para os pedidos que passam da validação e responde sem rede
// (a conta nunca é configurada: nada conecta). Perfil temporário em os.tmpdir() (apagado no fim); cofre falso.
//   ./node_modules/.bin/electron scripts/mail-test/service-test.js
// Conferências (base da 1.6.0):
//   1. Remetente: mail:info e mail:call só respondem à view principal da conta, no frame principal, na página da tela.
//   2. Tabela da tela (SCREEN): método desconhecido, parâmetros que não são objeto, busca sem texto nem filtro, filtro
//      com etiqueta que não é da conta, data/contato inválidos e destino do mover ({ folder } com chave a mais) são
//      recusados no main; os válidos chegam ao motor (que responde sem rede).
//   3. prepareSend: as mesmas regras da 1.5.1 (endereço inválido, 0 e 101 destinatários, texto grande, anexo
//      expirado, Message-ID inválido) e a mensagem limpa; o envio que não sai loga só o código.
//   4. viewInfo alimenta o mail:info e o evento 'account' (sem o estado da conexão).
//   5. folderChanged: a pasta de arquivo da conta segue o nome novo (apagada = null) e a tela recebe 'folder-changed';
//      pedido inválido não emite nada.
//   6. Dados por recurso: removeAccountData apaga <recurso>/<id> e <id>.<ext> (não o de outra conta com prefixo
//      igual); falha deixa a conta em mail/removed.json e a faxina da partida termina; recurso com nome inválido não
//      passa.
//   7. Logs só com códigos e contagens (nenhum endereço, assunto ou nome de pasta).
//   8. Pastas (1.6.0): criar/renomear/apagar/marcar como lida com nome, pai, plano (dryRun ou expect + modo) ou
//      contagem inválidos são recusados no main; os válidos chegam ao motor. (Roda antes da 7, que confere os logs dela.)
//   9. O que chega ao motor e o que volta à tela, com um motor falso (utilityProcess.fork trocado; sem processo): a
//      busca leva texto, cursor e filtros; 'unsupported' do motor chega à tela como veio; apagar pasta leva o modo e
//      sem ele nada sai do main; o erro do apagar que parou no meio traz só as pastas que saíram (moved, limpo) e o
//      main avisa 'folder-changed' de cada uma; detail de outros erros não passa.
//  10. Etiquetas (1.6.0): palavra-chave do nome (ASCII; sem letra latina = palette_t + hash do nome; colisão = hash do
//      nome inteiro; determinística), sanitizeTags (limites, nomes, cores, ids; renomear mantém a palavra-chave),
//      cleanStoredTags, mail:update-tags (grava a cor, devolve tone, evento account; 13 ou de fora da tela não passam),
//      setTags com palavra-chave alheia/vazio/as duas listas = invalid, viewInfo, editar a conta (sanitizeMailConfig +
//      o updateMail de verdade) mantém as etiquetas, a partida não regrava a lista guardada (versão mais nova).
//  12. Conversas (1.6.0): thread com pasta, uids (1..100) ou escopo inválidos é recusado no main; o válido chega ao
//      motor só com os campos dele; mail:info traz conversations; mail:set-conversations grava pelo setSetting do main,
//      avisa as telas (evento prefs) e recusa o que não é booleano ou vem de fora da tela.
//  11. Sugestões de endereços: createContacts (limpeza, 0600 atômico, 2000 com poda, arquivo grande/ilegível, o pior
//      caso dos limites cabe, chave nova recomeça, semeadura uma vez só e sem os esquecidos, esquecer/apagar, nome com
//      ＠/﹫, ZWJ de emoji, ordem: exato e enviados primeiro, remove cancela a gravação, log sem endereço) e o serviço
//      com motor falso (setTags chega ao motor; enviado e aberto viram sugestão, Spam/Lixeira/no-reply/o próprio/
//      duplicate não; reabrir conta uma vez; mail:contacts com limites; semeadura uma vez ao ficar online, de novo
//      depois de trocar o servidor, descartada se a conta mudou ou as sugestões foram apagadas no meio;
//      contactsCount; apagar avisa a tela; sair grava o pendente; removeAccountData apaga o arquivo).
//  13. Assinatura com imagem e HTML importado (1.6.0), com o motor de verdade no lugar do utilityProcess (sem rede; o
//      envio é respondido pelo falso): escolher imagem pelo seletor injetado (GPS sai, token preso à conta, SVG/grande
//      recusados, cancelar), prévia, salvar (pasta signatures/<id>/<rev>/ com footer + meta.json, sem .tmp, 0600),
//      token usado não volta, mail:info com sig e sigBlock, envio leva message.signature (sigRev ausente = a atual,
//      null = sem parte rica, versão que sumiu = 'skipped'), só o nome não cria versão, versões antigas apagadas (a
//      anterior e as fixadas ficam), importar .htm em windows-1252 (script/onclick/form/style fora, pasta _files, data:,
//      ../ e http:// fora, imagem na internet só com "Baixar imagens", endereço local recusado), salvar o HTML, "Só
//      texto" apaga a pasta, removeAccountData apaga tudo, a faxina não apaga conta que não existe; download com um
//      buscador falso (baixa a pública, recusa a privada) e logs sem nome de arquivo, host ou texto da assinatura.
//  14. Modelos (1.6.0): templates/templateSave/templateDelete/templateUse pela tabela da tela (nome limpo, assunto numa
//      linha, texto sem NUL, a conta e chaves a mais da tela não entram; arquivo mail/templates/templates.json 0600 em
//      pasta 0700, sem .tmp; evento 'templates' só com a revisão para cada tela de e-mail; limites: nome 80, assunto
//      998, texto 64 KB em UTF-8, 100 destinatários, vazio, endereço inválido; nome repetido sem maiúsculas, acentos,
//      largura e invisíveis; editar mantém o id; usar devolve o atual, põe primeiro e grava no flush; de fora da tela
//      = null; excluir; o 101º recusado e editar no limite continua; removeAccountData não apaga) e o createTemplates
//      direto (ilegível → .corrupt + .bak gravado de volta, versão mais nova lida e nunca regravada, entradas ruins de
//      fora, falha de gravação volta a lista, logs só com contagens).
//  15. Enviar mais tarde (1.6.0), com o agendador de verdade e um motor falso: schedule/scheduled/scheduledAction pela
//      tabela da tela (horário cedo/longe/em texto, "now" fora do editor, endereço inválido pelo prepareSend, agendado
//      ou ação que não é desta conta; de fora da tela = null); pasta 0700, job.json e cópia do anexo 0600, sem caminho
//      no job.json; token do anexo vale uma vez; evento 'scheduled' e mail:info { scheduled, scheduleMinMs };
//      scheduledCount/scheduledDue/scheduledRemoveNote (o texto do "Remover conta"); mail-folder-changed atualiza o
//      replyTo; encaminhar pede o stageForward para a pasta .tmp; online → o motor recebe o Message-ID e os anexos da
//      pasta do agendado, a pasta sai, aviso e sugestão; App Nap segurado e solto; canceled → findSent (achou = pronto;
//      não achou = incerto, aviso, "Conferir em Enviados"); editar/regravar/cancelar/restaurar/reagendar/excluir;
//      removeAccountData; partida (faxina de .corrupt com 30 dias, sobras de montagem, ilegível marcado, conta que não
//      existe e versão mais nova intocadas).
//  16. Achados da revisão das etapas 5–7: o guarda do "Baixar imagens" com o Chromium de verdade e sem rede
//      (--host-resolver-rules leva os nomes de teste a 127.0.0.1; https local com certificado do openssl): nome que
//      resolve para endereço privado recusado sem conectar, IP em que conectou privado (o DNS mudou depois da
//      conferência) descarta os bytes, redirecionamento para 127.0.0.1 ou para http:// recusado, dois downloads ao
//      mesmo tempo não apagam a marca um do outro; salvar a assinatura de uma conta removida durante a conferência não
//      grava nada; conta sem senha guardada (só na memória) = 'password' para o agendador ("Digite a senha para enviar
//      1 agendado", nada vai ao motor); o "usado agora" de um modelo é gravado pelo beforeQuit. (Roda antes da 7.)
//  17. Revisão final (dados entre versões): assinatura de imagem cujo texto mudou na 1.5.x ganha uma versão com o texto
//      atual na faxina (o bloco do envio e o do instantâneo do agendado batem com o do editor; uma vez só; log sem o
//      texto); sig de uma versão mais nova não apaga a pasta; sugestões v2 (versão mais nova) nem mostradas nem
//      gravadas; esquecido antes da 1ª semeadura fica no arquivo e não volta na partida seguinte; "Apagar sugestões"
//      grava já; recebidos esperam mais para gravar (um envio antecipa); palette.json com writtenBy a cada gravação e
//      otherWriter quando outra versão gravou depois (sem atualizar o campo).
//  18. Véspera da publicação: a 1.5.x aberta e encerrada sem gravar o palette.json (forçada, Windows desligando) deixa a
//      linha "e-mail senhas:" no calls.log (ou no calls.log.1) depois do writtenBy.at = otherWriter; a linha da 1.6.0
//      ("e-mail cofre:", do secrets.js de verdade) e as de antes não; o otherWriter do Store chega ao agendador do
//      serviço (o atrasado vira held 'version'; sem ele, continua agendado); salvar "Nome e assinatura" com um sig de
//      uma versão mais nova (a tela mostra "Só texto") grava o nome e o texto e não apaga o sig nem a pasta dele.
//      (Roda antes da 7.)
//  19. Painel de pastas recolhível (1.7): setFoldersCollapsed pela tabela da tela — o que não é booleano (texto, número,
//      null, sem "on", corpo cru) = invalid sem gravar nem avisar; o válido grava só mailFoldersCollapsed pelo
//      setSetting do main, o prefs { conversations, foldersCollapsed } chega às duas telas de e-mail (não à do
//      WhatsApp), o mail:info traz foldersCollapsed (false sem a chave), de fora da tela não grava, o log diz "painel de
//      pastas: recolhido|ao lado" e o mail:set-conversations continua igual. (Roda antes da 7.)
//  20. Esvaziar a Lixeira e o Spam (1.7): SCREEN.emptyFolder com motor falso — o plano vai só com a pasta e dryRun; a
//      fatia exige expect inteiro (0 a 10 milhões), maxUid UID e uidValidity só de dígitos (senão invalid sem RPC); a
//      conta e o prazo (60 s − 2 s) são do main, nunca da tela; o resultado volta como veio e o canceled sem detail; de
//      fora da tela de e-mail nada vai ao motor. (Roda antes da 7.)
//  21. Mover com o mapa (1.7): SCREEN.move com uidValidity — texto de dígitos (até 20) vai ao motor; número, null,
//      texto com letra, vazio e 21 dígitos = invalid sem RPC; sem ela, o pedido é o da 1.6.0 (sem a chave); 501 UIDs =
//      invalid; o resultado { to, uidValidity, map } volta inteiro; 'stale' do motor chega à tela com o código e a frase
//      (sem detail). (Roda antes da 7.)
//  22. Pedaço dos lotes da seleção (1.7): mail:info traz batchChunk só no smoke e com PALETTE_MAIL_BATCH_CHUNK inteiro
//      de 1 a 500 ('2', '500'); '0', '501', '2.5', 'abc', '', ' 2', '0002' e sem a variável não trazem a chave; fora do
//      smoke ('2') também não. (Roda antes da 7.)
//  23. A caixa e a contagem (1.7, revisão W2: motor-1/seg-1, seg-2, tela-2), com motor falso: mover e apagar de vez
//      levam uidValidity (dígitos) e box (16 hex) ao motor; uidValidity sem box, box malformado (maiúsculas, 15 ou 17,
//      número, null) e uidValidity número = invalid sem RPC; sem os dois, o pedido da 1.6.0; 'stale' do apagar de vez
//      chega com a frase e sem detail; o erro da fatia do esvaziar leva só detail.deleted inteiro (1 a 10 milhões) à
//      tela como error.deleted (texto, fração, 0, negativo, acima do limite e o resto do detail ficam de fora); o
//      mail:info traz box = sha256(host|porta|usuário) da conta, e editar o servidor manda o evento 'account' com a
//      caixa nova (só o nome do remetente: a mesma caixa); o clique numa notificação de antes da troca de caixa abre só
//      a Entrada (1.7.1). (Roda antes da 7.)
//  24. O apagar pasta preso à caixa (1.7, revisão W3: delta-motor-1), com motor falso: o plano vai só com
//      { folder, dryRun } (expect, modo, subpastas e caixa da tela ficam de fora) e volta com a caixa; a execução leva
//      expect, modo, subpastas e caixa; sem caixa, caixa malformada (maiúsculas, 15, 17, número, null), sem subpastas ou
//      subpastas fora do formato (texto, fração, negativa, acima de 10 milhões) = invalid sem RPC; 'canceled' do motor
//      chega com a frase. (Roda antes da 7.)
//  25. Arquivos arrastados (1.9): mail:drop-files — arquivo do disco vira token (o caminho não volta à tela e vai certo
//      ao motor no envio), pasta, sumido e sem permissão ficam de fora com o nome; caminho relativo, com NUL, número ou
//      longo é ignorado; bytes vão para uma pasta 0700 só deles em mail-tmp (arquivo 0600, nome limpo) que sai depois do
//      envio, com a conta removida e ao encerrar; acima de 25 MB somados e de 50 arquivos ficam de fora; a janela só vem
//      para a frente com algo anexado e sem editor; de fora da tela = null; log só com contagens. (Roda antes da 7.)
// Imprime PASS/FAIL por conferência; código de saída ≠ 0 se alguma falhar. Leva poucos segundos.
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const electron = require('electron');
const { app, ipcMain } = electron;

const ROOT = path.join(__dirname, '..', '..');
// Seção 16: os nomes de teste do "Baixar imagens" vão para 127.0.0.1 sem perguntar ao DNS (nada sai da máquina)
app.commandLine.appendSwitch('host-resolver-rules', 'MAP sig-dns.test 127.0.0.1, MAP sig-pub.test 127.0.0.1');
const PROFILE = fs.mkdtempSync(path.join(os.tmpdir(), 'palette-service-test-'));
app.setPath('userData', PROFILE);
app.setName('PaletteServiceTest');
// Cofre falso e senhas só na memória: o Keychain nunca é tocado
process.env.PALETTE_MAIL_FAKE_SAFESTORAGE = '1';
process.env.PALETTE_MAIL_MEMORY_SECRETS = '1';

const { createMailService, sanitizeTags, cleanStoredTags, tagKeyword, sanitizeMailConfig } = require(path.join(ROOT, 'src', 'main', 'mail', 'service.js'));
const { createContacts } = require(path.join(ROOT, 'src', 'main', 'mail', 'contacts.js'));
const { MAIL_HOME, AccountManager } = require(path.join(ROOT, 'src', 'main', 'accounts.js'));

const failures = [];
function check(name, ok, detail) {
  const text = detail === undefined ? '' : ` — ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${text.length > 400 ? `${text.slice(0, 400)}…` : text}`);
  if (!ok) failures.push(name);
}
const tick = () => new Promise((r) => setImmediate(r));

// ---------- canais capturados ----------
const handlers = new Map();
const listeners = new Map();
ipcMain.handle = (channel, fn) => handlers.set(channel, fn);
ipcMain.on = (channel, fn) => listeners.set(channel, fn);

// ---------- AccountManager falso ----------
const sent = []; // eventos mandados à tela: [nome, dados]
const mainFrame = { processId: 7, routingId: 1, url: MAIL_HOME };
const webContents = { isDestroyed: () => false, send: (_channel, name, data) => sent.push([name, data]), mainFrame };
function makeManager() {
  const m = new EventEmitter();
  m.accounts = [{
    id: 'm1',
    service: 'mail',
    name: 'Conta Teste',
    color: '#00C9B1',
    mail: {
      email: 'eu@exemplo.test',
      displayName: 'Eu Teste',
      signature: 'Assinatura secreta',
      archive: 'Arquivo/Antigo',
      tags: [{ id: 't1', keyword: 'palette_trabalho', name: 'Trabalho', color: '#00C9B1' }],
      imap: { host: '127.0.0.1', port: 9, security: 'tls', user: 'eu' },
      smtp: { host: '127.0.0.1', port: 9, security: 'tls', user: 'eu' },
    },
  }];
  m.activeId = 'm1';
  m.modalOpen = false;
  m.entries = new Map([['m1', { view: { webContents }, loaded: true }]]);
  m.find = (id) => m.accounts.find((a) => a.id === id) || null;
  m.serviceOf = (id) => (m.find(id) ? 'mail' : null);
  m.viewIdOf = (wc) => (wc === webContents ? 'm1' : null);
  m.updateMail = (id, patch) => {
    const a = m.find(id);
    if (a) a.mail = { ...a.mail, ...patch };
  };
  m.state = () => ({});
  for (const name of ['setMailState', 'setLoginState', 'setMailRemoteImages', 'focusActive', 'select', 'setBadge']) m[name] = () => {};
  m.mailBlocked = () => 0;
  return m;
}

const logs = [];
function makeService(manager) {
  return createMailService({
    app,
    store: { get: () => ({}) },
    manager,
    notify: () => {},
    showAccount: () => {},
    logCall: (line) => logs.push(String(line)),
    getWin: () => null,
    isSmoke: true,
  });
}

const good = () => ({ sender: webContents, senderFrame: mainFrame });
const invoke = (channel, event, ...args) => handlers.get(channel)(event, ...args);
const callOf = (method, params, event = good()) => invoke('mail:call', event, method, params);

async function main() {
  const manager = makeManager();
  const svc = makeService(manager);
  svc.registerIpc(() => {});

  // 1. Remetente
  console.log('== 1. remetente');
  const info = await invoke('mail:info', good());
  const subframe = { sender: webContents, senderFrame: { processId: 7, routingId: 2, url: MAIL_HOME } };
  const otherPage = { sender: webContents, senderFrame: { processId: 7, routingId: 1, url: 'https://exemplo.test/' } };
  const stranger = { sender: { mainFrame }, senderFrame: mainFrame };
  const refused = [await invoke('mail:info', subframe), await invoke('mail:info', otherPage), await invoke('mail:info', stranger), await callOf('folders', {}, subframe)];
  check('mail:info responde à tela; frame filho, outra página e outra view recebem null', !!info && info.id === 'm1' && info.email === 'eu@exemplo.test' && refused.every((r) => r === null), { info: info && Object.keys(info), refused });

  // 2. Tabela da tela
  console.log('== 2. tabela da tela (validação no main)');
  const code = (r) => (r && r.ok === false ? `${r.error.code}:${r.error.message}` : r && r.ok ? 'ok' : String(r));
  const bad = {
    desconhecido: await callOf('apagarTudo', {}),
    protoMetodo: await callOf('__proto__', {}),
    listaArray: await callOf('list', ['INBOX']),
    listaLimite: await callOf('list', { folder: 'INBOX', limit: 101 }),
    buscaVazia: await callOf('search', { folder: 'INBOX', query: '   ' }),
    etiquetaAlheia: await callOf('search', { folder: 'INBOX', query: '', filters: { keyword: 'palette_outra' } }),
    filtroDesconhecido: await callOf('search', { folder: 'INBOX', query: 'x', filters: { seen: true } }),
    filtroFalse: await callOf('search', { folder: 'INBOX', query: 'x', filters: { unseen: false } }),
    contatoRuim: await callOf('search', { folder: 'INBOX', query: '', filters: { contact: 'não é endereço' } }),
    contatoComNome: await callOf('search', { folder: 'INBOX', query: '', filters: { contact: 'Ana <ana@exemplo.test>' } }),
    dataRuim: await callOf('search', { folder: 'INBOX', query: '', filters: { since: '2026-1-1' } }),
    moverChaveAMais: await callOf('move', { folder: 'INBOX', uids: [1], to: { folder: 'X', special: 'trash' } }),
    moverVazio: await callOf('move', { folder: 'INBOX', uids: [1], to: {} }),
    flagsInvalida: await callOf('setFlags', { folder: 'INBOX', uids: [1], add: ['\\Deleted'] }),
  };
  const allInvalid = Object.values(bad).every((r) => r && r.ok === false && r.error.code === 'invalid');
  check('pedidos ruins são recusados no main como invalid', allInvalid && /Operação inválida/.test(bad.desconhecido.error.message) && /Escolha um filtro ou digite algo/.test(bad.buscaVazia.error.message), Object.fromEntries(Object.entries(bad).map(([k, v]) => [k, code(v)])));
  // Os válidos passam da validação e chegam ao motor (a conta nunca foi configurada: ele responde sem rede)
  const okReq = {
    busca: await callOf('search', { folder: 'INBOX', query: 'relatório', cursor: '5.100', limit: 50, filters: { unseen: true, keyword: 'palette_trabalho', contact: 'ana@exemplo.test', since: '2026-01-01' } }),
    soFiltro: await callOf('search', { folder: 'INBOX', filters: { flagged: true } }),
    moverPasta: await callOf('move', { folder: 'INBOX', uids: [1, 2], to: { folder: 'archive' } }),
    moverEspecial: await callOf('move', { folder: 'INBOX', uids: [1], to: 'archive' }),
  };
  const reached = Object.values(okReq).every((r) => r && (r.ok === true || (r.ok === false && r.error.code !== 'invalid')));
  check('pedidos válidos (busca com filtros, só filtro, mover para { folder }) passam para o motor', reached, Object.fromEntries(Object.entries(okReq).map(([k, v]) => [k, code(v)])));

  // 3. prepareSend
  console.log('== 3. prepareSend');
  const base = { to: [{ name: 'Ana', address: 'ana@exemplo.test' }], cc: [], bcc: [], subject: 'Oi\r\nBcc: x', text: 'Olá\u0000!', inReplyTo: null, references: [], attachments: [], forward: null, replyTo: { folder: 'INBOX', uid: 3 }, messageId: '<abc-123@exemplo.test>' };
  const prepared = svc.prepareSend('m1', base);
  const people = (n, from = 0) => Array.from({ length: n }, (_, i) => ({ name: '', address: `p${from + i}@exemplo.test` }));
  const errs = {
    endereco: svc.prepareSend('m1', { ...base, to: [{ name: '', address: 'sem-arroba' }] }),
    nenhum: svc.prepareSend('m1', { ...base, to: [] }),
    demais: svc.prepareSend('m1', { ...base, to: people(60), cc: people(41, 60) }),
    listaLonga: svc.prepareSend('m1', { ...base, to: people(101) }),
    grande: svc.prepareSend('m1', { ...base, text: 'x'.repeat(5 * 1024 * 1024) }),
    anexo: svc.prepareSend('m1', { ...base, attachments: [{ token: 'nao-existe' }] }),
    messageId: svc.prepareSend('m1', { ...base, messageId: 'sem-colchetes' }),
    naoObjeto: svc.prepareSend('m1', ['x']),
  };
  const msgs = Object.fromEntries(Object.entries(errs).map(([k, v]) => [k, v && v.error ? v.error.message : 'passou']));
  check('mensagem limpa: assunto numa linha, sem NUL, replyTo e messageId mantidos, sem anexos', !!prepared.params && prepared.params.message.subject === 'Oi Bcc: x' && prepared.params.message.text === 'Olá!' && prepared.params.message.replyTo.uid === 3 && prepared.params.message.messageId === '<abc-123@exemplo.test>' && Array.isArray(prepared.used) && prepared.used.length === 0, prepared.params && prepared.params.message);
  check('as recusas da 1.5.1 continuam (endereço, 0/101 destinatários, texto grande, anexo expirado, Message-ID)', /endereço de e-mail inválido/.test(msgs.endereco) && /Falta o destinatário/.test(msgs.nenhum) && /No máximo 100/.test(msgs.demais) && /endereço de e-mail inválido/.test(msgs.listaLonga) && /grande demais/.test(msgs.grande) && /expirou/.test(msgs.anexo) && msgs.messageId === 'Pedido inválido.' && msgs.naoObjeto === 'Pedido inválido.', msgs);
  const before = logs.length;
  const sendResult = await callOf('send', { message: base });
  const sendLogs = logs.slice(before).filter((l) => /envio/.test(l));
  check('envio pela tabela chega ao motor; o que não sai loga só o código', !!sendResult && sendResult.ok === false && sendResult.error.code !== 'invalid' && sendLogs.some((l) => /envio não concluído código=/.test(l)), { result: code(sendResult), logs: sendLogs });

  // 4. viewInfo e o evento 'account'
  console.log('== 4. viewInfo e evento account');
  sent.length = 0;
  await svc.onAccountUpdated('m1', { identity: true });
  const acc = sent.find(([n]) => n === 'account');
  const view = svc.viewInfo('m1');
  check('evento account = viewInfo sem o estado', !!acc && acc[1].signature === 'Assinatura secreta' && acc[1].displayName === 'Eu Teste' && acc[1].name === 'Conta Teste' && !('state' in acc[1]) && !!view.state && svc.viewInfo('nao-existe') === null, acc && acc[1]);

  // 5. folderChanged
  console.log('== 5. folderChanged');
  sent.length = 0;
  const r1 = svc.folderChanged('m1', 'Arquivo/Antigo', 'Arquivo/Novo');
  const arch1 = manager.find('m1').mail.archive;
  const r2 = svc.folderChanged('m1', 'Arquivo/Novo', null);
  const arch2 = manager.find('m1').mail.archive;
  const r3 = [svc.folderChanged('m1', '', 'x'), svc.folderChanged('m1', 'a', 'a'), svc.folderChanged('nao-existe', 'a', 'b'), svc.folderChanged('m1', 'a', 42)];
  const events = sent.filter(([n]) => n === 'folder-changed').map(([, d]) => d);
  check('renomeada: arquivo segue; apagada: arquivo null; a tela recebe os dois; inválidos não emitem', r1 && r2 && arch1 === 'Arquivo/Novo' && arch2 === null && r3.every((x) => x === false) && events.length === 2 && events[0].to === 'Arquivo/Novo' && events[1].to === null, { arch1, arch2, r3, events });

  // 6. Dados por recurso
  console.log('== 6. dados por recurso');
  svc.registerMailData('contacts');
  const dir = svc.dataDir('contacts', { create: true });
  for (const name of ['m1.json', 'm1', 'm10.json', 'outra.json']) fs.writeFileSync(path.join(dir, name), '{}');
  const removedOk = svc.removeAccountData('m1');
  const left = fs.readdirSync(dir).sort();
  const removedFile = path.join(PROFILE, 'mail', 'removed.json');
  check('apaga m1 e m1.json; m10.json e outra.json ficam; nada pendente', removedOk === true && left.join() === 'm10.json,outra.json' && !fs.existsSync(removedFile), left);
  let badName = false;
  try {
    svc.dataDir('../fora');
  } catch {
    badName = true;
  }
  check('recurso com nome inválido não passa', badName);
  // Falha no meio: a conta fica pendente e a faxina da partida de um serviço novo termina
  let fail = true;
  svc.registerMailData('signatures', {
    removeAccount: (id) => {
      if (fail) throw Object.assign(new Error('ocupado'), { code: 'EBUSY' });
      fs.rmSync(path.join(PROFILE, 'mail', 'signatures', id), { recursive: true, force: true });
    },
  });
  fs.mkdirSync(path.join(PROFILE, 'mail', 'signatures', 'gone1'), { recursive: true });
  const partial = svc.removeAccountData('gone1');
  const pending = fs.existsSync(removedFile) ? JSON.parse(fs.readFileSync(removedFile, 'utf8')) : null;
  fail = false;
  const svc2 = makeService(makeManager());
  svc2.registerMailData('signatures', { removeAccount: (id) => fs.rmSync(path.join(PROFILE, 'mail', 'signatures', id), { recursive: true, force: true }) });
  await tick();
  await tick();
  check('falha deixa a conta em removed.json; a faxina da partida termina e limpa a lista', partial === false && JSON.stringify(pending) === '["gone1"]' && !fs.existsSync(path.join(PROFILE, 'mail', 'signatures', 'gone1')) && !fs.existsSync(removedFile), { partial, pending, exists: fs.existsSync(path.join(PROFILE, 'mail', 'signatures', 'gone1')) });

  // 8. Pastas (1.6.0): a tabela da tela valida nome, pai, plano e contagem antes do motor
  console.log('== 8. pastas na tabela da tela');
  const folderBad = {
    criarSemNome: await callOf('createFolder', { parent: null }),
    criarNomeNumero: await callOf('createFolder', { name: 42, parent: null }),
    criarNomeLongo: await callOf('createFolder', { name: 'x'.repeat(201), parent: null }),
    criarPaiNumero: await callOf('createFolder', { name: 'Nova', parent: 7 }),
    renomearSemPasta: await callOf('renameFolder', { name: 'Nova' }),
    renomearPaiNumero: await callOf('renameFolder', { folder: 'Clientes', name: 'Nova', parent: 7 }),
    apagarSemPlano: await callOf('deleteFolder', { folder: 'Clientes' }),
    apagarExpectNegativo: await callOf('deleteFolder', { folder: 'Clientes', expect: -1 }),
    apagarExpectFracao: await callOf('deleteFolder', { folder: 'Clientes', expect: 1.5 }),
    apagarDryRunTexto: await callOf('deleteFolder', { folder: 'Clientes', dryRun: 'sim' }),
    marcarSemPasta: await callOf('markFolderRead', {}),
  };
  check('pedidos de pasta ruins são recusados como invalid', Object.values(folderBad).every((r) => r && r.ok === false && r.error.code === 'invalid'), Object.fromEntries(Object.entries(folderBad).map(([k, v]) => [k, code(v)])));
  const folderOk = {
    criar: await callOf('createFolder', { name: 'Projetos 2027', parent: null }),
    criarDentro: await callOf('createFolder', { name: 'Filha', parent: 'Clientes' }),
    renomear: await callOf('renameFolder', { folder: 'Clientes', name: 'Clientes antigos' }),
    mover: await callOf('renameFolder', { folder: 'Clientes', name: 'Clientes', parent: null }),
    plano: await callOf('deleteFolder', { folder: 'Clientes', dryRun: true }),
    apagar: await callOf('deleteFolder', { folder: 'Clientes', expect: 3, mode: 'trash', subfolders: 1, box: '0123456789abcdef' }),
    marcar: await callOf('markFolderRead', { folder: 'Clientes' }),
  };
  const noMode = { semModo: await callOf('deleteFolder', { folder: 'Clientes', expect: 3, subfolders: 1, box: '0123456789abcdef' }), modoRuim: await callOf('deleteFolder', { folder: 'Clientes', expect: 3, mode: 'apagar', subfolders: 1, box: '0123456789abcdef' }) };
  check('apagar sem o modo confirmado (ou com modo desconhecido): invalid no main', Object.values(noMode).every((r) => r && r.ok === false && r.error.code === 'invalid'), Object.fromEntries(Object.entries(noMode).map(([k, v]) => [k, code(v)])));
  check('pedidos de pasta válidos passam para o motor', Object.values(folderOk).every((r) => r && (r.ok === true || (r.ok === false && r.error.code !== 'invalid'))), Object.fromEntries(Object.entries(folderOk).map(([k, v]) => [k, code(v)])));

  // 9. Motor falso: o que chega a ele e o que volta à tela
  console.log('== 9. o que chega ao motor e o que volta (motor falso)');
  await Promise.race([svc.shutdown(), new Promise((r) => setTimeout(r, 4000))]);
  const posted = [];
  const reply = (method, params) => {
    if (method === 'search') return { ok: false, error: { code: 'unsupported', message: 'Este servidor não busca por anexo.' } };
    if (method === 'deleteFolder' && params.dryRun) return { ok: true, value: { mode: 'trash', messages: 3, subfolders: 1, box: '0123456789abcdef' } };
    if (method === 'deleteFolder') return { ok: false, error: { code: 'protocol', message: 'Sem permissão para mexer nesta pasta.', detail: { moved: [{ from: 'Clientes/A', to: null }, { from: 'Ruim\u0000', to: null }, 'x', { from: 'Clientes/B', to: 7 }], host: 'segredo.exemplo.test' } } };
    if (method === 'list') return { ok: false, error: { code: 'protocol', message: 'O servidor recusou.', detail: { host: 'segredo.exemplo.test', moved: 'x' } } };
    return { ok: true, value: null };
  };
  const realFork = electron.utilityProcess.fork;
  electron.utilityProcess.fork = () => {
    const proc = new EventEmitter();
    proc.stdout = null;
    proc.stderr = null;
    proc.postMessage = (msg) => {
      posted.push(JSON.parse(JSON.stringify(msg)));
      if (!msg || msg.type !== 'call') return;
      setImmediate(() => {
        proc.emit('message', { type: 'result', id: msg.id, ...reply(msg.method, msg.params || {}) });
        if (msg.method === 'shutdown') setImmediate(() => proc.emit('exit', 0));
      });
    };
    proc.kill = () => setImmediate(() => proc.emit('exit', 0));
    setImmediate(() => proc.emit('spawn'));
    return proc;
  };
  const svc3 = makeService(makeManager());
  svc3.registerIpc(() => {});
  try {
    const engineCalls = (method) => posted.filter((m) => m.type === 'call' && m.method === method).map((m) => m.params);
    const search = await callOf('search', { folder: 'INBOX', query: 'relatório', cursor: '5.100', limit: 50, filters: { unseen: true, keyword: 'palette_trabalho', contact: 'ana@exemplo.test', since: '2026-01-01' } });
    const sp = engineCalls('search').pop() || {};
    check('a busca chega ao motor com texto, cursor, limite, filtros, a conta do main e o prazo', sp.account === 'm1' && sp.folder === 'INBOX' && sp.query === 'relatório' && sp.cursor === '5.100' && sp.limit === 50 && JSON.stringify(sp.filters) === JSON.stringify({ unseen: true, keyword: 'palette_trabalho', contact: 'ana@exemplo.test', since: '2026-01-01' }) && Number.isFinite(sp.deadline), sp);
    check("'unsupported' do motor chega à tela como veio (código e frase)", !!search && search.ok === false && search.error.code === 'unsupported' && search.error.message === 'Este servidor não busca por anexo.', search);
    const before9 = engineCalls('deleteFolder').length;
    const refusedNoMode = await callOf('deleteFolder', { folder: 'Clientes', expect: 3, subfolders: 1, box: '0123456789abcdef' });
    check('apagar sem o modo: invalid e nada vai ao motor', refusedNoMode && refusedNoMode.ok === false && refusedNoMode.error.code === 'invalid' && engineCalls('deleteFolder').length === before9, code(refusedNoMode));
    await callOf('deleteFolder', { folder: 'Clientes', dryRun: true });
    sent.length = 0;
    const del = await callOf('deleteFolder', { folder: 'Clientes', expect: 3, mode: 'trash', subfolders: 1, box: '0123456789abcdef' });
    const dp = engineCalls('deleteFolder');
    const changed = sent.filter(([n]) => n === 'folder-changed').map(([, d]) => d);
    check('o plano vai sem modo nem contagem; o apagar leva expect, o modo, as subpastas e a caixa confirmados', JSON.stringify(Object.keys(dp[dp.length - 2] || {}).sort()) === JSON.stringify(['account', 'deadline', 'dryRun', 'folder']) && JSON.stringify(Object.keys(dp[dp.length - 1] || {}).sort()) === JSON.stringify(['account', 'box', 'deadline', 'expect', 'folder', 'mode', 'subfolders']) && dp[dp.length - 1].mode === 'trash' && dp[dp.length - 1].expect === 3 && dp[dp.length - 1].subfolders === 1 && dp[dp.length - 1].box === '0123456789abcdef', dp.slice(-2));
    check('apagar que parou no meio: a tela recebe o erro com moved limpo (sem detail) e o main avisa folder-changed da que saiu', !!del && del.ok === false && del.error.code === 'protocol' && JSON.stringify(del.error.moved) === JSON.stringify([{ from: 'Clientes/A', to: null }]) && !('detail' in del.error) && !JSON.stringify(del).includes('segredo') && JSON.stringify(changed) === JSON.stringify([{ from: 'Clientes/A', to: null }]), { del, changed });
    const listed = await callOf('list', { folder: 'INBOX', limit: 50 });
    check('detail de outros erros não chega à tela', !!listed && listed.ok === false && listed.error.code === 'protocol' && !('detail' in listed.error) && !('moved' in listed.error), listed);
  } finally {
    await Promise.race([svc3.shutdown(), new Promise((r) => setTimeout(r, 4000))]);
    electron.utilityProcess.fork = realFork;
  }

  // 10. Etiquetas no main (1.6.0)
  console.log('== 10. etiquetas: regras, palavra-chave, mail:update-tags, setTags, edição da conta, partida');
  const KW = /^palette_[a-z0-9_]{1,40}$/;
  const kws = [tagKeyword('Orçamentos 2026', new Set()), tagKeyword('Orçamentos 2026', new Set(['palette_orcamentos_2026'])), tagKeyword('日本', new Set()), tagKeyword('Ação!!! — Já', new Set()), tagKeyword('x'.repeat(32), new Set())];
  check('palavra-chave: ASCII do nome, hash do nome na colisão, palette_t+hash sem letra latina, sempre na regra', kws[0] === 'palette_orcamentos_2026' && /^palette_orcamentos_2026_[0-9a-f]{8}$/.test(kws[1]) && /^palette_t[0-9a-f]{12}$/.test(kws[2]) && kws[3] === 'palette_acao_ja' && kws[4] === `palette_${'x'.repeat(30)}` && kws.every((k) => KW.test(k)), kws);
  // Determinística: o mesmo nome dá a mesma palavra-chave (as marcas voltam ao recriar, aqui ou noutra máquina); um
  // nome diferente nunca herda as marcas de uma etiqueta apagada (o _2 de "Projeto 2" ia para o próximo "Projeto!")
  const usedP = new Set(['palette_projeto']);
  const det = {
    cjk: [tagKeyword('Работа', new Set()), tagKeyword('Работа', new Set()), tagKeyword('РАБОТА', new Set()), tagKeyword('Отдых', new Set())],
    emoji: [tagKeyword('🔥', new Set()), tagKeyword('🔥', new Set())],
    colisao: [tagKeyword('Projeto 2!', usedP), tagKeyword('Projeto 2!', usedP), tagKeyword('Projeto (2)', usedP), tagKeyword('Projeto!', usedP)],
  };
  check('palavra-chave determinística: mesmo nome = mesma; nomes diferentes = diferentes (também na colisão)', det.cjk[0] === det.cjk[1] && det.cjk[0] === det.cjk[2] && det.cjk[0] !== det.cjk[3] && det.emoji[0] === det.emoji[1] && det.colisao[0] === 'palette_projeto_2' && det.colisao[2] === 'palette_projeto_2' && /^palette_projeto_[0-9a-f]{8}$/.test(det.colisao[3]) && det.colisao[3] !== tagKeyword('Projeto?', usedP) && !Object.values(det).flat().some((k) => /_2$/.test(k) && !/projeto_2$/.test(k)), det);
  const prevTags = [{ id: 't1', keyword: 'palette_trabalho', name: 'Trabalho', color: '#00C9B1' }, { id: 't2', keyword: 'palette_casa', name: 'Casa', color: '#5EB0FF' }];
  const tagErr = (input) => {
    const r = sanitizeTags(input, prevTags);
    return r.error ? r.error.message : 'passou';
  };
  const tagBad = {
    naoLista: tagErr({}),
    treze: tagErr(Array.from({ length: 13 }, (_, i) => ({ name: `E${i}`, tone: 1 }))),
    vazio: tagErr([{ name: '   ', tone: 1 }]),
    invisivel: tagErr([{ name: '​‮', tone: 1 }]),
    longo: tagErr([{ name: 'x'.repeat(33), tone: 1 }]),
    repetido: tagErr([{ name: 'Casa', tone: 1 }, { name: 'CASA', tone: 2 }]),
    cor0: tagErr([{ name: 'A', tone: 0 }]),
    cor9: tagErr([{ name: 'A', tone: 9 }]),
    corTexto: tagErr([{ name: 'A', tone: '1' }]),
    idDesconhecido: tagErr([{ id: 'zzz', name: 'A', tone: 1 }]),
    idRepetido: tagErr([{ id: 't1', name: 'A', tone: 1 }, { id: 't1', name: 'B', tone: 1 }]),
    naoObjeto: tagErr(['A']),
  };
  check('sanitizeTags recusa lista, nome, repetidos, cor e id fora da regra (com a frase certa)', tagBad.naoLista === 'Etiquetas inválidas.' && tagBad.treze === 'Até 12 etiquetas por conta.' && /de 1 a 32/.test(tagBad.vazio) && /de 1 a 32/.test(tagBad.invisivel) && /de 1 a 32/.test(tagBad.longo) && tagBad.repetido === 'Já existe uma etiqueta com esse nome.' && tagBad.cor0 === 'Cor inválida.' && tagBad.cor9 === 'Cor inválida.' && tagBad.corTexto === 'Cor inválida.' && tagBad.idDesconhecido === 'Etiqueta inválida.' && tagBad.idRepetido === 'Etiqueta inválida.' && tagBad.naoObjeto === 'Etiquetas inválidas.', tagBad);
  const renamed = sanitizeTags([{ id: 't1', name: 'Trabalho‮ 2026', tone: 6 }, { name: 'Casa nova', tone: 2 }], prevTags);
  check('renomear mantém id e palavra-chave; a nova ganha id e palavra-chave; apagadas contadas', !renamed.error && renamed.tags[0].id === 't1' && renamed.tags[0].keyword === 'palette_trabalho' && renamed.tags[0].name === 'Trabalho 2026' && renamed.tags[0].color === '#FFC24B' && /^[0-9a-f]{10}$/.test(renamed.tags[1].id) && renamed.tags[1].keyword === 'palette_casa_nova' && renamed.created === 1 && renamed.removed === 1, renamed);
  const recreated = sanitizeTags([{ name: 'Casa', tone: 1 }], []);
  check('criar de novo com o mesmo nome traz a mesma palavra-chave (as marcas voltam)', !recreated.error && recreated.tags[0].keyword === 'palette_casa', recreated);
  const stored = cleanStoredTags([
    { keyword: 'palette_velha', label: 'Formato antigo' },
    { id: 'a1', keyword: 'Palette_Maiuscula', name: 'X', color: '#00C9B1' },
    { id: 'a2', keyword: 'palette_ok', name: 'Ok', color: '#123456' },
    { id: 'a3', keyword: 'palette_ok', name: 'Outra', color: '#00C9B1' },
    { id: 'a4', keyword: 'palette_dup', name: 'ok', color: '#00C9B1' },
    ...Array.from({ length: 20 }, (_, i) => ({ id: `b${i}`, keyword: `palette_b${i}`, name: `B${i}`, color: '#5EB0FF' })),
  ]);
  check('guardadas: só as que passam (sem consertar), cor fora da paleta vira a última, até 12', stored.length === 12 && stored[0].id === 'a2' && stored[0].color === '#C9D1D9' && !stored.some((t) => t.id === 'a1' || t.id === 'a3' || t.id === 'a4') && stored.every((t) => KW.test(t.keyword)) && cleanStoredTags('x').length === 0, stored.slice(0, 2));
  // mail:update-tags pela tela
  const tagMgr = makeManager();
  const tagSvc = makeService(tagMgr);
  tagSvc.registerIpc(() => {});
  sent.length = 0;
  const upd = await invoke('mail:update-tags', good(), [{ id: 't1', name: 'Trabalho', tone: 1 }, { name: 'Clientes VIP', tone: 3 }]);
  const savedTags = tagMgr.find('m1').mail.tags;
  const accEvent = sent.filter(([n]) => n === 'account').pop();
  check('mail:update-tags grava (cor da paleta), devolve à tela com tone e avisa o evento account', !!upd && upd.ok === true && upd.tags.length === 2 && upd.tags[1].tone === 3 && upd.tags[1].keyword === 'palette_clientes_vip' && savedTags[1].color === '#B48CFF' && !('tone' in savedTags[1]) && !!accEvent && accEvent[1].tags.length === 2 && accEvent[1].tags[0].tone === 1 && !('color' in accEvent[1].tags[0]), { upd, savedTags, ev: accEvent && accEvent[1].tags });
  const updBad = await invoke('mail:update-tags', good(), Array.from({ length: 13 }, (_, i) => ({ name: `E${i}`, tone: 1 })));
  const updStranger = await invoke('mail:update-tags', { sender: { mainFrame }, senderFrame: mainFrame }, [{ name: 'X', tone: 1 }]);
  check('mail:update-tags: 13 = invalid sem gravar; de fora da tela = null', !!updBad && updBad.ok === false && updBad.error.code === 'invalid' && tagMgr.find('m1').mail.tags.length === 2 && updStranger === null, { updBad, updStranger });
  const setBad = {
    alheia: await callOf('setTags', { folder: 'INBOX', uids: [1], add: ['palette_outra'], remove: [] }),
    nada: await callOf('setTags', { folder: 'INBOX', uids: [1], add: [], remove: [] }),
    ambos: await callOf('setTags', { folder: 'INBOX', uids: [1], add: ['palette_trabalho'], remove: ['palette_trabalho'] }),
    naoTexto: await callOf('setTags', { folder: 'INBOX', uids: [1], add: [7], remove: [] }),
    semUid: await callOf('setTags', { folder: 'INBOX', uids: [], add: ['palette_trabalho'], remove: [] }),
    semPasta: await callOf('setTags', { uids: [1], add: ['palette_trabalho'], remove: [] }),
    sistema: await callOf('setTags', { folder: 'INBOX', uids: [1], add: ['\\Deleted'], remove: [] }),
  };
  check('setTags: palavra-chave que não é etiqueta da conta, vazio, as duas listas com a mesma, sem uid/pasta = invalid', Object.values(setBad).every((r) => r && r.ok === false && r.error.code === 'invalid'), Object.fromEntries(Object.entries(setBad).map(([k, v]) => [k, code(v)])));
  const vi = tagSvc.viewInfo('m1');
  check('viewInfo: etiquetas como a tela vê (tone, sem cor) e contactsCount', Array.isArray(vi.tags) && vi.tags.length === 2 && vi.tags[1].tone === 3 && !('color' in vi.tags[0]) && Number.isInteger(vi.contactsCount), { tags: vi.tags, contactsCount: vi.contactsCount });
  // Editar a conta pela barra (main.js: sanitizeMailConfig + updateMail de verdade) não perde as etiquetas
  const realMgr = makeManager();
  realMgr.accounts[0].mail.tags = prevTags.slice();
  realMgr.changed = () => {};
  realMgr.updateMail = (id, patch) => AccountManager.prototype.updateMail.call(realMgr, id, patch);
  const edited = sanitizeMailConfig({ ...realMgr.find('m1').mail, displayName: 'Nome novo' }, { previous: realMgr.find('m1').mail });
  realMgr.updateMail('m1', edited);
  check('editar a conta (sanitizeMailConfig + updateMail de verdade) mantém as etiquetas', !!edited && !('tags' in edited) && JSON.stringify(realMgr.find('m1').mail.tags) === JSON.stringify(prevTags) && realMgr.find('m1').mail.displayName === 'Nome novo', realMgr.find('m1').mail.tags);
  // Partida: lista fora da regra (uma versão mais nova pode tê-la gravado: mais de 12, cores novas) NÃO é regravada — a
  // tela vê a lista limpa; perfil sem etiquetas (1.5.x) fica sem a chave
  const migMgr = makeManager();
  const future = [prevTags[0], { keyword: 'palette_velha', label: 'Antiga' }, ...Array.from({ length: 13 }, (_, i) => ({ id: `f${i}`, keyword: `palette_f${i}`, name: `F${i}`, color: '#ABCDEF' }))];
  migMgr.accounts[0].mail.tags = future.map((t) => ({ ...t }));
  const plainMgr = makeManager();
  delete plainMgr.accounts[0].mail.tags;
  const migSvc = makeService(migMgr);
  const plainSvc = makeService(plainMgr);
  await tick();
  await tick();
  await new Promise((r) => setTimeout(r, 50));
  const migView = migSvc.viewInfo('m1').tags;
  check('partida não regrava as etiquetas guardadas (nem as de uma versão mais nova); a tela vê só as que passam (até 12)', JSON.stringify(migMgr.find('m1').mail.tags) === JSON.stringify(future) && migView.length === 12 && migView[0].keyword === 'palette_trabalho' && !('tags' in plainMgr.find('m1').mail), { guardadas: migMgr.find('m1').mail.tags.length, vistas: migView.length });
  for (const s of [tagSvc, migSvc, plainSvc]) await Promise.race([s.shutdown(), new Promise((r) => setTimeout(r, 4000))]);

  // 11. Sugestões de endereços: o arquivo (createContacts) e o serviço
  console.log('== 11. sugestões de endereços');
  const cdir = path.join(PROFILE, 'contacts-unit');
  let clock = 1000;
  const clogs = [];
  let key = 'k1';
  const book = createContacts({ dir: () => cdir, keyOf: (id) => (id === 'sumiu' ? null : key), log: (l) => clogs.push(l), now: () => ++clock, writeDelay: 20 });
  const added = book.add('c1', [
    { address: 'Ana@Exemplo.test', name: '‮Ana "Souza" <x>' },
    { address: 'eu@exemplo.test', name: 'Eu' },
    { address: 'no-reply@loja.test', name: 'Loja' },
    { address: 'mailer-daemon@exemplo.test' },
    { address: 'sem-arroba', name: 'X' },
    { address: 'bruno@exemplo.test', name: 'bruno@outro.test' },
    { address: 'carla.dias@exemplo.test', name: 'Carla Dias' },
  ], 'sent', 'eu@exemplo.test');
  book.add('c1', [{ address: 'anabela@exemplo.test', name: 'Anabela' }], 'received');
  const sAn = book.suggest('c1', 'an');
  const sDias = book.suggest('c1', 'dias');
  const sCarla = book.suggest('c1', 'CARLA');
  check('add: minúsculas, sem o próprio, automáticos e inválidos; nome sem direção/aspas/<>; nome com @ some', added === 3 && sAn.length === 2 && sAn[0].address === 'ana@exemplo.test' && sAn[0].name === 'Ana Souza x' && sAn[1].address === 'anabela@exemplo.test' && book.suggest('c1', 'bruno')[0].name === '' && sDias.length === 1 && sCarla.length === 1 && book.suggest('c1', 'loja').length === 0 && book.suggest('c1', '').length === 0, { sAn, sDias, sCarla });
  await new Promise((r) => setTimeout(r, 120));
  const cfile = path.join(cdir, 'c1.json');
  const cst = fs.statSync(cfile);
  const cjson = JSON.parse(fs.readFileSync(cfile, 'utf8'));
  check('gravação: <id>.json 0600, sem .tmp sobrando, { v: 1, k, entries: [{ a, n, s, r, t }] }', (cst.mode & 0o777) === 0o600 && !fs.existsSync(path.join(cdir, 'c1.tmp')) && cjson.v === 1 && cjson.k === 'k1' && cjson.entries.length === 4 && cjson.entries.every((e) => typeof e.a === 'string' && Number.isInteger(e.s) && Number.isInteger(e.r) && e.t > 0), { mode: (cst.mode & 0o777).toString(8), json: cjson.entries.slice(0, 2) });
  const many = Array.from({ length: 2100 }, (_, i) => ({ address: `p${i}@exemplo.test`, name: '' }));
  book.add('c2', many.slice(0, 100), 'sent');
  for (let i = 100; i < many.length; i += 200) book.add('c2', many.slice(i, i + 200), 'received'); // até 200 por chamada
  const keptSent = book.suggest('c2', 'p5@').length === 1 && book.suggest('c2', 'p99@').length === 1;
  check('até 2000 por conta: sai o de menor pontuação (enviados ficam)', book.count('c2') === 2000 && keptSent && book.suggest('c2', 'p', 50).length === 8, { count: book.count('c2') });
  const book2 = createContacts({ dir: () => cdir, keyOf: () => 'k1', log: (l) => clogs.push(l), writeDelay: 20 });
  check('outra instância lê o arquivo (partida seguinte)', book2.count('c1') === 4 && book2.suggest('c1', 'carla')[0].name === 'Carla Dias');
  fs.writeFileSync(path.join(cdir, 'big.json'), JSON.stringify({ v: 1, k: 'k1', entries: [{ a: 'x@exemplo.test', n: 'x'.repeat(2200000) }] }));
  fs.writeFileSync(path.join(cdir, 'bad.json'), '{ isto não é json');
  check('arquivo acima de 2 MB ou ilegível: recomeça vazio (log só com o motivo)', book2.count('big') === 0 && book2.count('bad') === 0 && clogs.some((l) => /grande demais/.test(l)) && clogs.some((l) => /ilegível/.test(l)));
  // O pior caso dentro dos limites (2000 × endereço de 254 + nome de 100 caracteres de 3 bytes) cabe no arquivo
  const worst = Array.from({ length: 2000 }, (_, i) => ({ address: `${String(i).padStart(4, '0')}${'a'.repeat(60)}@${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(56)}.test`, name: '名'.repeat(100) }));
  for (let i = 0; i < worst.length; i += 200) book.add('cw', worst.slice(i, i + 200), 'sent');
  book.flush();
  const worstSize = fs.statSync(path.join(cdir, 'cw.json')).size;
  const book3 = createContacts({ dir: () => cdir, keyOf: () => 'k1', log: () => {}, writeDelay: 20 });
  check('pior caso dos limites (2000 endereços de 254 e nomes de 100 CJK) volta na partida seguinte', worst[0].address.length === 254 && book.count('cw') === 2000 && book3.count('cw') === 2000, { bytes: worstSize });
  check('needsSeed até semear; seed conta como enviado e marca; o próprio fica de fora', book.needsSeed('c3') === true && book.seed('c3', [{ address: 'x@exemplo.test', name: 'X', count: 4 }, { address: 'eu@exemplo.test', count: 9 }], 'eu@exemplo.test') === 1 && book.needsSeed('c3') === false && book.suggest('c3', 'x')[0].name === 'X');
  check('seed só uma vez: já semeada, a 2ª não soma nada', book.seed('c3', [{ address: 'y@exemplo.test', count: 2 }]) === 0 && book.suggest('c3', 'y@').length === 0);
  // Esquecido (Shift+Delete) durante a semeadura não volta com ela; "Apagar sugestões" no meio: a semeadura não grava
  book.forget('c7', 'golpe@exemplo.test');
  const seededForgot = book.seed('c7', [{ address: 'golpe@exemplo.test', count: 9 }, { address: 'amiga@exemplo.test', count: 1 }]);
  book.clear('c8');
  const seededCleared = book.seed('c8', [{ address: 'velho@exemplo.test', count: 9 }]);
  check('esquecido não volta pela semeadura; depois de "Apagar sugestões" a semeadura não grava', seededForgot === 1 && book.suggest('c7', 'golpe').length === 0 && seededCleared === 0 && book.count('c8') === 0, { seededForgot, seededCleared });
  // Nomes: @ de largura total ou pequeno também é "nome que é endereço"; ZWJ só fica dentro de emoji
  book.add('c9', [{ address: 'f1@exemplo.test', name: 'banco＠itau.com.br' }, { address: 'f2@exemplo.test', name: 'suporte﹫banco.com' }, { address: 'f3@exemplo.test', name: '👩‍💻 Dev' }, { address: 'f4@exemplo.test', name: 'An\u200dna' }], 'sent');
  const names9 = ['f1', 'f2', 'f3', 'f4'].map((a) => book.suggest('c9', `${a}@`)[0].name);
  check('nome com ＠/﹫ some; o ZWJ do emoji fica, o solto sai', names9[0] === '' && names9[1] === '' && names9[2] === '👩‍💻 Dev' && names9[3] === 'Anna', names9);
  // Ordem: o endereço exato primeiro; quem já recebeu e-mail da pessoa antes de quem só mandou (golpista que manda
  // muito não passa na frente)
  book.add('c10', [{ address: 'ana@empresa.com.br', name: 'Ana Golpe' }], 'received');
  for (let i = 0; i < 20; i++) book.add('c10', [{ address: 'ana@empresa.com.br' }], 'received');
  book.add('c10', [{ address: 'ana@empresa.com', name: 'Ana Lima' }], 'sent');
  const order10 = book.suggest('c10', 'ana').map((x) => x.address);
  const exact10 = book.suggest('c10', 'ana@empresa.com.br').map((x) => x.address);
  check('ordem: enviados antes de quem só mandou; o endereço exato digitado vem primeiro', JSON.stringify(order10) === JSON.stringify(['ana@empresa.com', 'ana@empresa.com.br']) && exact10[0] === 'ana@empresa.com.br', { order10, exact10 });
  key = 'k2';
  check('conta trocou de servidor ou usuário (chave nova): sugestões e semeadura recomeçam', book.count('c1') === 0 && book.needsSeed('c3') === true && clogs.some((l) => /trocou de servidor/.test(l)));
  key = 'k1';
  book.add('c4', [{ address: 'ana@exemplo.test' }, { address: 'bia@exemplo.test' }], 'sent');
  const forgot = book.forget('c4', 'ANA@exemplo.test');
  const forgotAgain = book.forget('c4', 'ana@exemplo.test');
  book.clear('c4');
  check('esquecer um endereço; apagar sugestões zera sem pedir semeadura de novo', forgot === true && forgotAgain === false && book.count('c4') === 0 && book.needsSeed('c4') === false && book.suggest('sumiu', 'a').length === 0 && book.add('sumiu', [{ address: 'a@exemplo.test' }], 'sent') === 0);
  book.add('c5', [{ address: 'zed@exemplo.test' }], 'sent');
  book.remove('c5');
  await new Promise((r) => setTimeout(r, 80));
  book.add('c6', [{ address: 'zed@exemplo.test' }], 'sent');
  book.flush();
  check('remove cancela a gravação pendente e apaga; flush grava já', !fs.existsSync(path.join(cdir, 'c5.json')) && fs.existsSync(path.join(cdir, 'c6.json')));
  check('log das sugestões sem endereço nem nome', !clogs.some((l) => /@|Ana|Carla|Souza/.test(l)), clogs);

  // O serviço: colheita do que saiu e do que foi aberto, canais, semeadura e remoção (motor falso)
  process.env.PALETTE_MAIL_SEED_MS = '0';
  process.env.PALETTE_MAIL_CONTACTS_WRITE_MS = '20';
  const posted11 = [];
  let proc11 = null;
  let seedHold11 = null; // segura a resposta do contactsSeed (corridas com "Apagar sugestões" e troca de servidor)
  const reply11 = (method, params) => {
    if (method === 'send') return { ok: true, value: params.message && params.message.messageId === '<dup@exemplo.test>' ? { duplicate: true } : { messageId: params.message && params.message.messageId } };
    if (method === 'open') {
      const special = params.folder === 'Spam' ? 'junk' : params.folder === 'Lixeira' ? 'trash' : params.folder === 'INBOX' ? 'inbox' : null;
      const from = params.folder === 'Spam' ? { name: 'Golpe', address: 'so-no-spam@golpe.test' } : params.folder === 'Lixeira' ? { name: 'Golpe', address: 'so-na-lixeira@golpe.test' } : params.uid === 7 ? { name: 'Remetente Sete', address: 'Sete@Exemplo.test' } : params.uid === 9 ? { name: 'Reaberta', address: 'reaberta@exemplo.test' } : { name: 'Não Responda', address: 'noreply@exemplo.test' };
      return { ok: true, value: { uid: params.uid, folder: params.folder, special, from, to: [], subject: 'x', text: '' } };
    }
    if (method === 'contactsSeed') {
      return (seedHold11 || Promise.resolve()).then(() => ({ ok: true, value: [{ address: 'semente@exemplo.test', name: 'Semente', count: 5 }, { address: 'eu@exemplo.test', name: 'Eu', count: 50 }] }));
    }
    if (method === 'setTags') return { ok: true, value: true };
    return { ok: true, value: null };
  };
  const realFork11 = electron.utilityProcess.fork;
  electron.utilityProcess.fork = () => {
    const proc = new EventEmitter();
    proc11 = proc;
    proc.stdout = null;
    proc.stderr = null;
    proc.postMessage = (msg) => {
      posted11.push(JSON.parse(JSON.stringify(msg)));
      if (!msg || msg.type !== 'call') return;
      setImmediate(async () => {
        proc.emit('message', { type: 'result', id: msg.id, ...(await reply11(msg.method, msg.params || {})) });
        if (msg.method === 'shutdown') setImmediate(() => proc.emit('exit', 0));
      });
    };
    proc.kill = () => setImmediate(() => proc.emit('exit', 0));
    setImmediate(() => proc.emit('spawn'));
    return proc;
  };
  const cMgr = makeManager();
  const cSvc = makeService(cMgr);
  cSvc.registerIpc(() => {});
  try {
    const calls11 = (method) => posted11.filter((m) => m.type === 'call' && m.method === method).map((m) => m.params);
    const st = await callOf('setTags', { folder: 'INBOX', uids: [3, 4], add: ['palette_trabalho'], remove: [] });
    const stp = calls11('setTags').pop() || {};
    check('setTags válido chega ao motor só com pasta, uids, add, remove, a conta do main e o prazo', !!st && st.ok === true && JSON.stringify(Object.keys(stp).sort()) === JSON.stringify(['account', 'add', 'deadline', 'folder', 'remove', 'uids']) && stp.account === 'm1' && JSON.stringify(stp.add) === '["palette_trabalho"]', stp);
    const msg11 = { to: [{ name: 'Ana Souza', address: 'ana@exemplo.test' }], cc: [{ name: '', address: 'eu@exemplo.test' }], bcc: [{ name: 'Oculto', address: 'oculto@exemplo.test' }], subject: 'Oi', text: 'Olá', inReplyTo: null, references: [], attachments: [], forward: null, replyTo: null, messageId: '<c11@exemplo.test>' };
    const sent11 = await callOf('send', { message: msg11 });
    await callOf('open', { folder: 'INBOX', uid: 7 });
    await callOf('open', { folder: 'Spam', uid: 7 });
    await callOf('open', { folder: 'INBOX', uid: 8 });
    const sug = await invoke('mail:contacts', good(), { query: 'an', limit: 8 });
    const sugSete = await invoke('mail:contacts', good(), { query: 'sete' });
    const sugOculto = await invoke('mail:contacts', good(), { query: 'ocul' });
    const sugBad = [await invoke('mail:contacts', good(), { query: 'x'.repeat(101) }), await invoke('mail:contacts', good(), { query: 'an', limit: 9 }), await invoke('mail:contacts', good(), 'an')];
    const sugStranger = await invoke('mail:contacts', { sender: { mainFrame }, senderFrame: mainFrame }, { query: 'an' });
    check('enviado (Para/Cc/Cco, menos o próprio) e o remetente aberto viram sugestão; Spam e no-reply não', !!sent11 && sent11.ok === true && sug.length === 1 && sug[0].address === 'ana@exemplo.test' && sug[0].name === 'Ana Souza' && sugSete.length === 1 && sugSete[0].address === 'sete@exemplo.test' && sugOculto.length === 1 && (await invoke('mail:contacts', good(), { query: 'eu@' })).length === 0 && (await invoke('mail:contacts', good(), { query: 'noreply' })).length === 0, { sug, sugSete, sugOculto });
    // Endereços que só existem no Spam e na Lixeira (o de cima repetia o da Entrada e passava mesmo sem o filtro)
    await callOf('open', { folder: 'Spam', uid: 3 });
    await callOf('open', { folder: 'Lixeira', uid: 4 });
    check('remetente aberto no Spam ou na Lixeira (endereço só de lá) não vira sugestão', (await invoke('mail:contacts', good(), { query: 'so-no-spam' })).length === 0 && (await invoke('mail:contacts', good(), { query: 'so-na-lixeira' })).length === 0);
    // Reabrir a mesma mensagem não sobe o remetente (golpista não ganha pontos pedindo para reabrir)
    await callOf('open', { folder: 'INBOX', uid: 9 });
    await callOf('open', { folder: 'INBOX', uid: 9 });
    await callOf('open', { folder: 'INBOX', uid: 9 });
    await new Promise((r) => setTimeout(r, 80));
    const cjson11 = JSON.parse(fs.readFileSync(path.join(PROFILE, 'mail', 'contacts', 'm1.json'), 'utf8'));
    const reopened = cjson11.entries.find((e) => e.a === 'reaberta@exemplo.test');
    check('reabrir a mesma mensagem conta uma vez só', !!reopened && reopened.r === 1, reopened);
    check('mail:contacts: consulta longa, limite fora de 1..8 e pedido que não é objeto = []; de fora da tela = null', sugBad.every((r) => Array.isArray(r) && r.length === 0) && sugStranger === null, { sugBad, sugStranger });
    // Reenvio igual (o motor responde duplicate): nada é colhido de novo
    const dupSent = await callOf('send', { message: { ...msg11, to: [{ name: 'Repetido', address: 'repetido@exemplo.test' }], messageId: '<dup@exemplo.test>' } });
    check('envio repetido (duplicate) não vira sugestão', !!dupSent && dupSent.ok === true && dupSent.value.duplicate === true && (await invoke('mail:contacts', good(), { query: 'repetido' })).length === 0, dupSent);
    const forgotten = await invoke('mail:contact-forget', good(), 'oculto@exemplo.test');
    const forgotBad = await invoke('mail:contact-forget', good(), 42);
    check('mail:contact-forget esquece (e recusa o que não é texto)', forgotten === true && forgotBad === false && (await invoke('mail:contacts', good(), { query: 'ocul' })).length === 0);
    // Semeadura: online → contactsSeed (uma vez), o próprio fica de fora
    proc11.emit('message', { type: 'event', account: 'm1', name: 'state', data: { state: 'online' } });
    await new Promise((r) => setTimeout(r, 150));
    proc11.emit('message', { type: 'event', account: 'm1', name: 'state', data: { state: 'connecting' } });
    proc11.emit('message', { type: 'event', account: 'm1', name: 'state', data: { state: 'online' } });
    await new Promise((r) => setTimeout(r, 150));
    const seeds = calls11('contactsSeed');
    const semente = await invoke('mail:contacts', good(), { query: 'semente' });
    check('online: a semeadura pede contactsSeed uma vez por sessão e soma os destinatários (menos o próprio)', seeds.length === 1 && seeds[0].account === 'm1' && Number.isFinite(seeds[0].deadline) && semente.length === 1 && semente[0].name === 'Semente', { seeds, semente });
    const vi11 = cSvc.viewInfo('m1');
    sent.length = 0;
    const cleared = await invoke('mail:contacts-clear', good());
    const ev11 = sent.filter(([n]) => n === 'account').pop();
    check('contactsCount no mail:info; "Apagar sugestões" zera e avisa a tela', vi11.contactsCount === 4 && cleared === true && !!ev11 && ev11[1].contactsCount === 0 && (await invoke('mail:contacts', good(), { query: 'an' })).length === 0, { count: vi11.contactsCount, ev: ev11 && ev11[1].contactsCount });
    // Troca de servidor: as sugestões recomeçam e a semeadura volta no próximo online; uma semeadura da caixa antiga que
    // volta depois da troca é descartada; "Apagar sugestões" durante a semeadura vale
    const online11 = () => proc11.emit('message', { type: 'event', account: 'm1', name: 'state', data: { state: 'online' } });
    const offline11 = () => proc11.emit('message', { type: 'event', account: 'm1', name: 'state', data: { state: 'connecting' } });
    const moveServer = async (host) => {
      const a = cMgr.find('m1');
      a.mail = { ...a.mail, imap: { ...a.mail.imap, host } };
      await cSvc.onAccountUpdated('m1', { mail: true });
    };
    const seedCount = () => calls11('contactsSeed').length;
    const s0 = seedCount();
    await moveServer('127.0.0.2');
    offline11();
    online11();
    await new Promise((r) => setTimeout(r, 150));
    const reseeded = seedCount() - s0;
    let release11;
    seedHold11 = new Promise((r) => { release11 = r; });
    await moveServer('127.0.0.3');
    offline11();
    online11();
    await new Promise((r) => setTimeout(r, 100));
    const s1 = seedCount();
    await moveServer('127.0.0.4');
    release11();
    seedHold11 = null;
    await new Promise((r) => setTimeout(r, 100));
    const stale11 = await invoke('mail:contacts', good(), { query: 'semente' });
    check('servidor trocado: semeia de novo no próximo online; semeadura da caixa antiga que volta depois é descartada', reseeded === 1 && s1 === s0 + 2 && stale11.length === 0, { reseeded, s1, s0, stale11 });
    seedHold11 = new Promise((r) => { release11 = r; });
    await moveServer('127.0.0.5');
    offline11();
    online11();
    await new Promise((r) => setTimeout(r, 100));
    await invoke('mail:contacts-clear', good());
    release11();
    seedHold11 = null;
    await new Promise((r) => setTimeout(r, 100));
    check('"Apagar sugestões" durante a semeadura: o resultado não volta', (await invoke('mail:contacts', good(), { query: 'semente' })).length === 0 && cSvc.viewInfo('m1').contactsCount === 0);
    // Sair logo depois de colher: a gravação pendente (2 s no padrão) sai no shutdown
    process.env.PALETTE_MAIL_CONTACTS_WRITE_MS = '5000';
    const qMgr = makeManager();
    const qSvc = makeService(qMgr);
    qSvc.registerIpc(() => {});
    await callOf('send', { message: { ...msg11, to: [{ name: 'Zeca', address: 'zeca@exemplo.test' }], cc: [], bcc: [], messageId: '<quit@exemplo.test>' } });
    await Promise.race([qSvc.shutdown(), new Promise((r) => setTimeout(r, 4000))]);
    const qFile = path.join(PROFILE, 'mail', 'contacts', 'm1.json');
    check('sair grava a sugestão colhida há pouco (flush no shutdown)', fs.existsSync(qFile) && fs.readFileSync(qFile, 'utf8').includes('zeca@exemplo.test'));
    process.env.PALETTE_MAIL_CONTACTS_WRITE_MS = '20';
    await callOf('send', { message: { ...msg11, messageId: '<c11b@exemplo.test>' } });
    await new Promise((r) => setTimeout(r, 120));
    const cfile11 = path.join(PROFILE, 'mail', 'contacts', 'm1.json');
    const existed = fs.existsSync(cfile11);
    const removed11 = cSvc.removeAccountData('m1');
    check('removeAccountData apaga o arquivo de sugestões da conta', existed && removed11 === true && !fs.existsSync(cfile11), { existed, removed11 });
  } finally {
    await Promise.race([cSvc.shutdown(), new Promise((r) => setTimeout(r, 4000))]);
    electron.utilityProcess.fork = realFork11;
  }

  // 12. Conversas (1.6.0): o thread passa pela tabela da tela; "Agrupar conversas" vai e volta pelo main
  console.log('== 12. conversas');
  const posted12 = [];
  const realFork12 = electron.utilityProcess.fork;
  electron.utilityProcess.fork = () => {
    const proc = new EventEmitter();
    proc.stdout = null;
    proc.stderr = null;
    proc.postMessage = (msg) => {
      posted12.push(JSON.parse(JSON.stringify(msg)));
      if (!msg || msg.type !== 'call') return;
      const value = msg.method === 'thread' ? { folder: msg.params.folder, messages: [], total: 0, capped: false, method: 'header', partial: null } : null;
      setImmediate(() => {
        proc.emit('message', { type: 'result', id: msg.id, ok: true, value });
        if (msg.method === 'shutdown') setImmediate(() => proc.emit('exit', 0));
      });
    };
    proc.kill = () => setImmediate(() => proc.emit('exit', 0));
    setImmediate(() => proc.emit('spawn'));
    return proc;
  };
  const prefs12 = { mailConversations: true };
  const setCalls = [];
  let tSvc = null;
  tSvc = createMailService({
    app,
    store: { get: (key) => (key === 'settings' ? prefs12 : {}) },
    manager: makeManager(),
    notify: () => {},
    showAccount: () => {},
    logCall: (line) => logs.push(String(line)),
    getWin: () => null,
    isSmoke: true,
    // como o applySetting do main: grava e avisa as telas
    setSetting: (key, value) => {
      setCalls.push([key, value]);
      prefs12[key] = value;
      tSvc.prefsChanged();
    },
  });
  tSvc.registerIpc(() => {});
  try {
    const calls12 = (method) => posted12.filter((m) => m.type === 'call' && m.method === method).map((m) => m.params);
    const bad12 = {
      semPasta: await callOf('thread', { uids: [1], scope: 'folder' }),
      pastaLonga: await callOf('thread', { folder: 'x'.repeat(1001), uids: [1], scope: 'folder' }),
      semUid: await callOf('thread', { folder: 'INBOX', uids: [], scope: 'folder' }),
      uidsDemais: await callOf('thread', { folder: 'INBOX', uids: Array.from({ length: 101 }, (_, i) => i + 1), scope: 'folder' }),
      uidZero: await callOf('thread', { folder: 'INBOX', uids: [0], scope: 'folder' }),
      uidTexto: await callOf('thread', { folder: 'INBOX', uids: '1,2', scope: 'folder' }),
      escopo: await callOf('thread', { folder: 'INBOX', uids: [1], scope: 'all' }),
      semEscopo: await callOf('thread', { folder: 'INBOX', uids: [1] }),
    };
    check('thread: pasta, uids (1..100) e escopo inválidos são recusados no main', Object.values(bad12).every((r) => r && r.ok === false && r.error.code === 'invalid') && calls12('thread').length === 0, Object.fromEntries(Object.entries(bad12).map(([k, v]) => [k, code(v)])));
    const ok12 = await callOf('thread', { folder: 'INBOX', uids: [5, 3], scope: 'related', account: 'outra', extra: 1 });
    const max12 = await callOf('thread', { folder: 'INBOX', uids: Array.from({ length: 100 }, (_, i) => i + 1), scope: 'folder' });
    const tp = calls12('thread')[0] || {};
    check('thread válido chega ao motor só com pasta, uids, escopo, a conta do main e o prazo (100 uids passam)', !!ok12 && ok12.ok === true && !!max12 && max12.ok === true && JSON.stringify(Object.keys(tp).sort()) === JSON.stringify(['account', 'deadline', 'folder', 'scope', 'uids']) && tp.account === 'm1' && tp.scope === 'related' && [3, 5].every((u) => tp.uids.includes(u)), tp);
    const info12 = await invoke('mail:info', good());
    sent.length = 0;
    const off12 = await invoke('mail:set-conversations', good(), false);
    const prefsEv = sent.filter(([n]) => n === 'prefs');
    const infoOff = await invoke('mail:info', good());
    const badSet = [await invoke('mail:set-conversations', good(), 'sim'), await invoke('mail:set-conversations', good(), 1)];
    const strangerSet = await invoke('mail:set-conversations', { sender: { mainFrame }, senderFrame: mainFrame }, true);
    const on12 = await invoke('mail:set-conversations', good(), true);
    check('mail:info traz conversations; mail:set-conversations grava pelo main, avisa as telas (prefs) e devolve o valor', info12.conversations === true && off12 === false && infoOff.conversations === false && prefsEv.length === 1 && prefsEv[0][1].conversations === false && on12 === true && prefs12.mailConversations === true, { info: info12.conversations, off12, prefsEv, on12 });
    check('mail:set-conversations: o que não é booleano não grava; de fora da tela = null', badSet.every((r) => r === false) && strangerSet === null && JSON.stringify(setCalls) === JSON.stringify([['mailConversations', false], ['mailConversations', true]]), { badSet, strangerSet, setCalls });
  } finally {
    await Promise.race([tSvc.shutdown(), new Promise((r) => setTimeout(r, 4000))]);
    electron.utilityProcess.fork = realFork12;
  }

  console.log('== 13. assinatura com imagem e HTML importado');
  const ENG = require(path.join(ROOT, 'src', 'mail', 'engine.js'));
  const SIGS = require(path.join(ROOT, 'src', 'main', 'mail', 'signatures.js'));
  const IMG = require(path.join(ROOT, 'src', 'mail', 'sigimage.js'));
  const zlib = require('node:zlib');
  const pngChunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(IMG.crc32(td, 0, td.length));
    return Buffer.concat([len, td, crc]);
  };
  const png13 = (w, h, gps = true) => {
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(w, 0);
    ihdr.writeUInt32BE(h, 4);
    ihdr[8] = 8;
    ihdr[9] = 2;
    return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), pngChunk('IHDR', ihdr), ...(gps ? [pngChunk('tEXt', Buffer.from('GPSLatitude\u000023.55 S', 'latin1'))] : []), pngChunk('IDAT', zlib.deflateSync(Buffer.alloc((w * 3 + 1) * h))), pngChunk('IEND', Buffer.alloc(0))]);
  };
  const posted13 = [];
  const realFork13 = electron.utilityProcess.fork;
  electron.utilityProcess.fork = () => {
    const proc = new EventEmitter();
    proc.stdout = null;
    proc.stderr = null;
    // o motor de verdade, no mesmo processo (structuredClone = o que o postMessage faria: Buffer vira Uint8Array)
    const engine13 = ENG.createEngine({ send: (msg) => setImmediate(() => proc.emit('message', structuredClone(msg))), env: {} });
    proc.postMessage = (msg) => {
      const copy = structuredClone(msg);
      posted13.push(copy);
      if (copy && copy.type === 'call' && copy.method === 'send') {
        // sem servidor: responde como o motor responderia a um envio aceito
        setImmediate(() => proc.emit('message', { type: 'result', id: copy.id, ok: true, value: { messageId: copy.params.message.messageId || '<x@exemplo.test>', savedToSent: null, sentSaved: false, signature: copy.params.message.signature ? 'placed' : 'none' } }));
        return;
      }
      engine13.handle(copy);
      if (copy && copy.method === 'shutdown') setTimeout(() => proc.emit('exit', 0), 50);
    };
    proc.kill = () => setImmediate(() => proc.emit('exit', 0));
    setImmediate(() => proc.emit('spawn'));
    return proc;
  };
  const files13 = path.join(PROFILE, 'sig-files');
  fs.mkdirSync(path.join(files13, 'assinatura_files'), { recursive: true });
  const footer = path.join(files13, 'rodape-secreto.png');
  fs.writeFileSync(footer, png13(300, 100));
  fs.writeFileSync(path.join(files13, 'falso.png'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  fs.writeFileSync(path.join(files13, 'grande.png'), Buffer.concat([png13(10, 10, false), Buffer.alloc(1024 * 1024)]));
  fs.writeFileSync(path.join(files13, 'assinatura_files', 'image001.png'), png13(80, 40));
  fs.writeFileSync(path.join(PROFILE, 'fora-secreto.png'), png13(10, 10));
  const gif1 = Buffer.from('R0lGODlhAQABAIAAAP///wAAACwAAAAAAQABAAACAkQBADs=', 'base64');
  const htm = Buffer.concat([
    Buffer.from('<html><head><meta http-equiv="Content-Type" content="text/html; charset=windows-1252"><style>p{color:red}</style><script>alert(1)</script></head><body>', 'latin1'),
    Buffer.from([0x3c, 0x70, 0x3e, 0x4a, 0x6f, 0xe3, 0x6f, 0x20, 0x41, 0xe7, 0xfa, 0x63, 0x61, 0x72, 0x3c, 0x2f, 0x70, 0x3e]), // <p>João Açúcar</p>
    Buffer.from('<p onclick="roubar()">Financeiro</p><form action="https://x.test"><input name="senha"></form>', 'latin1'),
    Buffer.from('<img src="assinatura_files/image001.png" alt="Logo"><img src="data:image/gif;base64,' + gif1.toString('base64') + '" alt="Ponto">', 'latin1'),
    Buffer.from('<img src="https://10.1.2.3/rodape.png" alt="Web"><img src="https://127.0.0.1/x.png" alt="Local"><img src="http://inseguro.exemplo.test/y.png"><img src="../fora-secreto.png"><img src="assinatura_files/sumiu.png">', 'latin1'),
    Buffer.from('<a href="https://vincii.exemplo.test/contato">site</a></body></html>', 'latin1'),
  ]);
  const htmFile = path.join(files13, 'assinatura.htm');
  fs.writeFileSync(htmFile, htm);
  const picks = [];
  const pickCalls = [];
  const mgr13 = makeManager();
  const sSvc = createMailService({
    app,
    store: { get: () => ({}), flush: () => {} },
    manager: mgr13,
    notify: () => {},
    showAccount: () => {},
    logCall: (line) => logs.push(String(line)),
    getWin: () => null,
    isSmoke: true,
    pickFiles: async (opts) => {
      pickCalls.push(opts);
      return picks.length ? picks.shift() : [];
    },
  });
  sSvc.registerIpc(() => {});
  const sigRoot = path.join(PROFILE, 'mail', 'signatures');
  const revs = (id = 'm1') => (fs.existsSync(path.join(sigRoot, id)) ? fs.readdirSync(path.join(sigRoot, id)).sort() : []);
  try {
    // escolher a imagem
    picks.push([footer]);
    const picked = await invoke('mail:signature-pick-image', good());
    check('escolher imagem: token, tipo, dimensões e miniatura; o seletor do Palette pede só imagens', !!picked && picked.ok === true && /^[0-9a-f-]{36}$/.test(picked.token) && picked.type === 'png' && picked.width === 300 && picked.height === 100 && /^data:image\/png;base64,/.test(picked.thumb) && pickCalls[0].multiple === false && pickCalls[0].accept === '.png,.jpg,.jpeg,.gif,.webp', picked && { ...picked, thumb: undefined });
    check('a miniatura já vem sem o GPS', !!picked && !Buffer.from(picked.thumb.split(',')[1], 'base64').toString('latin1').includes('GPS'));
    picks.push([path.join(files13, 'falso.png')], [path.join(files13, 'grande.png')], []);
    const svgPick = await invoke('mail:signature-pick-image', good());
    const bigPick = await invoke('mail:signature-pick-image', good());
    const canceled = await invoke('mail:signature-pick-image', good());
    const stranger13 = await invoke('mail:signature-pick-image', { sender: { mainFrame }, senderFrame: mainFrame });
    check('SVG com nome .png = "não é PNG…"; acima de 1 MB = too-large; cancelar = canceled; de fora da tela = null', svgPick.ok === false && /não é PNG, JPEG, GIF nem WebP/.test(svgPick.error.message) && bigPick.ok === false && bigPick.error.code === 'too-large' && canceled.ok === false && canceled.canceled === true && stranger13 === null, { svg: code(svgPick), big: code(bigPick), canceled, stranger13 });
    check('o token é da conta: outra conta não usa', sSvc.signatures.hasToken('m1', picked.token) && !sSvc.signatures.hasToken('outra', picked.token));
    // prévia
    const spec = { kind: 'image', imageToken: picked.token, alt: 'Logo Vincii', width: 200, link: 'https://vincii.exemplo.test' };
    const prev = await invoke('mail:signature-preview', good(), { sig: spec, text: 'Ana Souza\nFinanceiro' });
    check('prévia: o mesmo fragmento do envio, com data: e o link', !!prev && prev.ok === true && /<div class="palette-signature">Ana Souza<br>\nFinanceiro<br><a href="https:\/\/vincii\.exemplo\.test\/"><img src="data:image\/png;base64,[^"]+" alt="Logo Vincii" width="200" height="67"/.test(prev.html), prev && (prev.html || prev.error).toString().slice(0, 160));
    const badPrev = [await invoke('mail:signature-preview', good(), { sig: { ...spec, link: 'javascript:alert(1)' }, text: 'x' }), await invoke('mail:signature-preview', good(), { sig: { ...spec, kind: 'svg' } }), await invoke('mail:signature-preview', good(), { sig: { ...spec, imageToken: 'x'.repeat(65) } })];
    check('prévia recusa link javascript:, tipo desconhecido e token inválido', badPrev.every((r) => r && r.ok === false), badPrev.map(code));
    // salvar
    sent.length = 0;
    const saved = await invoke('mail:update-identity', good(), { displayName: 'Ana', signature: 'Ana Souza\nFinanceiro', sig: spec });
    const sig1 = mgr13.find('m1').mail.sig;
    const dir1 = sig1 ? path.join(sigRoot, 'm1', sig1.rev) : '';
    const files1 = sig1 ? fs.readdirSync(dir1).sort() : [];
    const footerBytes = sig1 ? fs.readFileSync(path.join(dir1, 'footer.png')) : Buffer.alloc(0);
    const mode1 = sig1 ? fs.statSync(path.join(dir1, 'footer.png')).mode & 0o777 : 0;
    check('salvar: account.mail.sig com a versão; pasta <rev>/ com footer.png e meta.json, sem .tmp, 0600', saved === true && !!sig1 && SIGS.REV_RE.test(sig1.rev) && sig1.kind === 'image' && sig1.width === 200 && sig1.prev === null && files1.join() === 'footer.png,meta.json' && revs().join() === sig1.rev && mode1 === 0o600, { saved, sig1, files1, mode: mode1.toString(8) });
    check('o footer gravado não tem o GPS e continua um PNG 300×100', !footerBytes.toString('latin1').includes('GPS') && JSON.stringify(IMG.imageInfo(footerBytes)) === JSON.stringify({ type: 'png', contentType: 'image/png', ext: 'png', width: 300, height: 100 }), IMG.imageInfo(footerBytes));
    const evAccount = sent.filter(([n]) => n === 'account').pop();
    const info13 = await invoke('mail:info', good());
    check('mail:info e o evento account trazem o resumo e o bloco "-- \\n<texto>"', !!info13.sig && info13.sig.kind === 'image' && info13.sig.rev === sig1.rev && info13.sig.images === 1 && info13.sig.imageWidth === 300 && info13.sigBlock === '-- \nAna Souza\nFinanceiro' && !!evAccount && evAccount[1].sig && evAccount[1].sig.rev === sig1.rev && evAccount[1].sigBlock === info13.sigBlock, { sig: info13.sig, block: info13.sigBlock, ev: !!evAccount });
    const reused = await invoke('mail:update-identity', good(), { signature: 'Ana Souza\nFinanceiro', sig: { ...spec, alt: 'Outro' } });
    check('o token usado não volta (expired)', reused && reused.ok === false && reused.error.code === 'expired' && mgr13.find('m1').mail.sig.rev === sig1.rev, code(reused));
    // envio
    const msg13 = { to: [{ name: 'Bruno', address: 'bruno@exemplo.test' }], cc: [], bcc: [], subject: 'Oi', text: 'Oi\n\n-- \nAna Souza\nFinanceiro', inReplyTo: null, references: [], attachments: [], forward: null, replyTo: null };
    const sendsOf = () => posted13.filter((m) => m.type === 'call' && m.method === 'send').map((m) => m.params.message);
    const r1 = await callOf('send', { message: msg13 });
    const r2 = await callOf('send', { message: msg13, sigRev: sig1.rev });
    const r3 = await callOf('send', { message: msg13, sigRev: null });
    const r4 = await callOf('send', { message: msg13, sigRev: 'zzzzzz-000000' });
    const r5 = await callOf('send', { message: msg13, sigRev: '../../fora' });
    const [s1, s2, s3, s4, s5] = sendsOf();
    const img1 = s1 && s1.signature && s1.signature.images[0];
    check('envio: sigRev ausente ou a atual = a assinatura no message.signature (bloco, alt, link, imagem limpa)', r1.ok && r2.ok && !!s1 && s1.signature.kind === 'image' && s1.signature.block === '-- \nAna Souza\nFinanceiro' && s1.signature.alt === 'Logo Vincii' && s1.signature.link === 'https://vincii.exemplo.test/' && !!img1 && Buffer.from(img1.data).equals(footerBytes) && !!s2 && !!s2.signature, { r1: code(r1), sig: s1 && { ...s1.signature, images: undefined } });
    check('envio: sigRev null = sem parte rica (none); versão que sumiu = skipped; caminho no sigRev = a atual', r3.ok && r3.value.signature === 'none' && !s3.signature && r4.ok && r4.value.signature === 'skipped' && !s4.signature && r5.ok && !!s5.signature, { r3: r3.value, r4: r4.value, r5: r5.value && r5.value.signature });
    check('a tela não põe a assinatura: message.signature vindo dela some', (await callOf('send', { message: { ...msg13, signature: { kind: 'image', images: [] } }, sigRev: null })).ok && !sendsOf()[5].signature);
    // só o nome muda: a versão fica; a outra conta não vê nada
    const rName = await invoke('mail:update-identity', good(), { displayName: 'Ana S.', signature: 'Ana Souza\nFinanceiro', sig: { kind: 'image', alt: 'Logo Vincii', width: 200, link: 'https://vincii.exemplo.test/' } });
    check('mudar só o nome não cria versão', rName === true && mgr13.find('m1').mail.sig.rev === sig1.rev && revs().length === 1, revs());
    // nova versão (alt), depois outra: a anterior fica, a mais antiga sai (a fixada fica)
    const rAlt = await invoke('mail:update-identity', good(), { signature: 'Ana Souza\nFinanceiro', sig: { kind: 'image', alt: 'Logo novo', width: 240, link: '' } });
    const sig2 = mgr13.find('m1').mail.sig;
    check('trocar o texto alternativo e a largura: versão nova com a anterior guardada (prev); a imagem continua a mesma', rAlt === true && sig2.rev !== sig1.rev && sig2.prev === sig1.rev && sig2.width === 240 && revs().join() === [sig1.rev, sig2.rev].sort().join() && fs.readFileSync(path.join(sigRoot, 'm1', sig2.rev, 'footer.png')).equals(footerBytes), { revs: revs(), sig2 });
    sSvc.signatures.setPinnedSource(() => [{ id: 'm1', rev: sig1.rev }]);
    await invoke('mail:update-identity', good(), { signature: 'Ana Souza\nFinanceira', sig: { kind: 'image', alt: 'Logo novo', width: 240, link: '' } });
    const sig3 = mgr13.find('m1').mail.sig;
    check('texto novo: versão nova; a anterior (prev) e a fixada (agendado) ficam', sig3.rev !== sig2.rev && revs().join() === [sig1.rev, sig2.rev, sig3.rev].sort().join(), revs());
    sSvc.signatures.setPinnedSource(() => []);
    await invoke('mail:update-identity', good(), { signature: 'Ana Souza\nFinanceira 2' });
    const sig4 = mgr13.find('m1').mail.sig;
    check('texto novo por um caminho sem o sig (tela antiga): a parte rica segue numa versão nova; a sem fixação sai', sig4.kind === 'image' && sig4.prev === sig3.rev && revs().join() === [sig3.rev, sig4.rev].sort().join(), revs());
    const copyDir = path.join(PROFILE, 'copia-agendado');
    const copied = sSvc.signatures.copyRev('m1', sig4.rev, copyDir);
    const snap = sSvc.signatures.loadSnapshot(copyDir);
    check('copyRev + loadSnapshot (para o agendado): a cópia vale sozinha', copied === true && !!snap && snap.kind === 'image' && snap.block === '-- \nAna Souza\nFinanceira 2' && Buffer.from(snap.images[0].data).equals(footerBytes) && sSvc.signatures.copyRev('m1', '../x', copyDir) === false);
    // importar o HTML
    picks.push([htmFile]);
    const imp = await invoke('mail:signature-import', good());
    const kinds = imp && imp.notes ? imp.notes.map((n) => n.kind) : [];
    const noteText = imp && imp.notes ? imp.notes.map((n) => n.text).join(' | ') : '';
    check('importar .htm (windows-1252): o seletor pede .html/.htm; 2 imagens (pasta _files e data:), 2 na internet, texto com acento', !!imp && imp.ok === true && pickCalls[pickCalls.length - 1].accept === '.html,.htm' && imp.images === 2 && imp.remote === 2 && /João Açúcar/.test(imp.text) && /Financeiro/.test(imp.text), imp && { ...imp, notes: undefined });
    check('notas: script, clique e formulário removidos; estilos; não encontradas (../ e a que falta); na internet (com Baixar); http://; links', kinds.join() === 'removed,styles,missing,remote,insecure,links' && /1 script/.test(noteText) && /1 ação de clique/.test(noteText) && /campo de formulário/.test(noteText) && /2 imagens não encontradas/.test(noteText) && /sumiu\.png/.test(noteText) && /10\.1\.2\.3, 127\.0\.0\.1/.test(noteText) && imp.notes.find((n) => n.kind === 'remote').fetch === true && /1 imagem com endereço http:\/\//.test(noteText) && /vincii\.exemplo\.test/.test(noteText), noteText);
    const fetched = await invoke('mail:signature-fetch', good(), imp.token);
    check('Baixar imagens: endereços privados (10.1.2.3, 127.0.0.1) recusados antes de conectar: "0 de 2"', !!fetched && fetched.ok === true && fetched.got === 0 && fetched.total === 2 && fetched.remote === 0 && fetched.notes.some((n) => n.kind === 'fetched' && /0 de 2 imagens baixadas; 2 ficaram de fora/.test(n.text)), fetched && { got: fetched.got, total: fetched.total, notes: fetched.notes && fetched.notes.map((n) => n.text) });
    const badFetch = [await invoke('mail:signature-fetch', good(), 'x'.repeat(65)), await invoke('mail:signature-fetch', good(), 42), await invoke('mail:signature-fetch', good(), picked.token)];
    check('Baixar com token longo, que não é texto ou de imagem: recusado', badFetch.every((r) => r && r.ok === false), badFetch.map(code));
    const htmlPrev = await invoke('mail:signature-preview', good(), { sig: { kind: 'html', importToken: imp.token }, text: imp.text });
    check('prévia do HTML: limpa, com as 2 imagens em data: e sem script/onclick/form', htmlPrev.ok && (htmlPrev.html.match(/src="data:image\//g) || []).length === 2 && !/<script|onclick|<form|<input|<style/i.test(htmlPrev.html) && /João Açúcar/.test(htmlPrev.html), htmlPrev.ok ? htmlPrev.html.slice(0, 200) : code(htmlPrev));
    const rHtml = await invoke('mail:update-identity', good(), { signature: imp.text, sig: { kind: 'html', importToken: imp.token } });
    const sig5 = mgr13.find('m1').mail.sig;
    const files5 = sig5 ? fs.readdirSync(path.join(sigRoot, 'm1', sig5.rev)).sort() : [];
    const stored5 = sig5 ? fs.readFileSync(path.join(sigRoot, 'm1', sig5.rev, 'signature.html'), 'utf8') : '';
    check('salvar o HTML: signature.html com cid:sig-N só das que vieram, img-1/img-2 e meta.json', rHtml === true && sig5.kind === 'html' && sig5.source === 'assinatura.htm' && files5.join() === 'img-1.png,img-2.gif,meta.json,signature.html' && (stored5.match(/src="cid:sig-[12]"/g) || []).length === 2 && !/https:|http:|\.\.\//.test(stored5.replace(/href="[^"]*"/g, '')), { files5, stored5: stored5.slice(0, 200) });
    const s6 = (await callOf('send', { message: { ...msg13, text: `Oi\n\n-- \n${imp.text}` } })) && sendsOf().pop();
    check('envio com o HTML: message.signature kind html com 2 imagens e o html guardado', !!s6.signature && s6.signature.kind === 'html' && s6.signature.images.length === 2 && s6.signature.html === stored5, s6.signature && { kind: s6.signature.kind, images: s6.signature.images.length });
    // Só texto: a pasta sai
    const rText = await invoke('mail:update-identity', good(), { signature: 'Ana Souza', sig: { kind: 'text' } });
    const info13b = await invoke('mail:info', good());
    check('"Só texto": sig null, a pasta da conta sai e o bloco volta a ser o texto', rText === true && mgr13.find('m1').mail.sig === null && !fs.existsSync(path.join(sigRoot, 'm1')) && info13b.sig === null && info13b.sigBlock === '-- \nAna Souza', { sig: mgr13.find('m1').mail.sig, exists: fs.existsSync(path.join(sigRoot, 'm1')), block: info13b.sigBlock });
    const rText2 = await invoke('mail:update-identity', good(), { sig: { kind: 'text' } });
    check('"Só texto" de novo sem nada rico: nada muda', rText2 === true && !fs.existsSync(path.join(sigRoot, 'm1')));
    // perfil da 1.5.x (sem sig): nada é regravado
    const legacy = makeManager();
    const legacyMail = JSON.stringify(legacy.find('m1').mail);
    check('perfil da 1.5.x sem sig: resumo null, bloco = o texto, nada regravado', SIGS.blockOf(legacy.find('m1').mail.signature, null) === '-- \nAssinatura secreta' && JSON.stringify(legacy.find('m1').mail) === legacyMail);
    // remover a conta e a faxina
    picks.push([footer]);
    const p2 = await invoke('mail:signature-pick-image', good());
    await invoke('mail:update-identity', good(), { sig: { kind: 'image', imageToken: p2.token, alt: '', width: null, link: '' } });
    const hadDir = fs.existsSync(path.join(sigRoot, 'm1'));
    fs.mkdirSync(path.join(sigRoot, 'orfa', 'abcdef12-abcdef'), { recursive: true });
    fs.mkdirSync(path.join(sigRoot, 'm1', 'lixo1234-000000'), { recursive: true });
    fs.mkdirSync(path.join(sigRoot, 'm1', 'meio.tmp'), { recursive: true });
    sSvc.signatures.sweep(new Set(['m1']));
    check('faxina: na conta, versões que não são a atual/anterior e .tmp saem; pasta de conta que não existe fica (só a lista de removidas apaga)', hadDir && revs().join() === mgr13.find('m1').mail.sig.rev && fs.existsSync(path.join(sigRoot, 'orfa')), { revs: revs() });
    const removed13 = sSvc.removeAccountData('m1');
    check('removeAccountData: a pasta de assinaturas da conta sai', removed13 === true && !fs.existsSync(path.join(sigRoot, 'm1')) && fs.existsSync(path.join(sigRoot, 'orfa')));
    fs.rmSync(path.join(sigRoot, 'orfa'), { recursive: true, force: true });
  } finally {
    await Promise.race([sSvc.shutdown(), new Promise((r) => setTimeout(r, 4000))]);
    electron.utilityProcess.fork = realFork13;
  }

  // Download com um buscador falso (o de verdade recusa endereço local antes de conectar; aqui não há rede)
  {
    const SIG = require(path.join(ROOT, 'src', 'mail', 'signature.js'));
    const C = require(path.join(ROOT, 'src', 'mail', 'compose.js'));
    const dl = path.join(PROFILE, 'sig-dl');
    fs.mkdirSync(dl, { recursive: true });
    const file = path.join(dl, 'web.html');
    fs.writeFileSync(file, '<p>Web</p><img src="https://cdn.exemplo.test/a.png"><img src="https://interno.exemplo.test/b.png"><img src="https://cdn.exemplo.test/grande.png">');
    const asked = [];
    const mgr = makeManager();
    const sg = SIGS.createSignatures({
      root: () => path.join(PROFILE, 'sig-root-dl'),
      manager: mgr,
      rpc: async (method, params) => {
        try {
          if (method === 'signatureClean') {
            const out = params.keep ? SIG.clean(params.html, { mode: 'stored', images: params.keep }) : SIG.clean(params.html);
            return { ok: true, value: { ...out, empty: !SIG.hasContent(out) } };
          }
          const html = C.signaturePreviewHtml(params.signature);
          return html == null ? { ok: false, error: { code: 'invalid', message: 'x' } } : { ok: true, value: { html } };
        } catch (e) {
          return { ok: false, error: { code: e.code || 'unknown', message: e.message } };
        }
      },
      pickOne: async () => file,
      flush: () => {},
      fetchImage: async (url, { maxBytes }) => {
        asked.push(url);
        if (/interno/.test(url)) return { error: 'private' };
        if (/grande/.test(url)) return maxBytes < 600 * 1024 ? { error: 'big' } : null;
        return png13(20, 10);
      },
      log: (l) => logs.push(`e-mail ${l}`),
    });
    const imp = await sg.importHtml('m1');
    const got = await sg.fetchRemote('m1', imp.token);
    const again = await sg.fetchRemote('m1', imp.token);
    check('Baixar imagens (buscador falso): baixa a pública, recusa a privada e a grande; o que ficou de fora vira nota', imp.ok && imp.remote === 3 && got.ok && got.got === 1 && got.total === 3 && got.images === 1 && got.notes.some((n) => /1 de 3 imagens baixadas; 2 ficaram de fora/.test(n.text)) && asked.length === 3, { imp: imp.ok && imp.remote, got: got.got, notes: got.notes && got.notes.map((n) => n.text) });
    check('Baixar de novo não busca outra vez', again.ok && asked.length === 3 && again.remote === 0);
    const saved = await sg.save('m1', { kind: 'html', importToken: imp.token }, 'Web');
    check('salvar depois do download: a baixada entra como cid:sig-1; as de fora saem do HTML', saved.ok && saved.sig.images.length === 1 && /src="cid:sig-1"/.test(fs.readFileSync(path.join(PROFILE, 'sig-root-dl', 'm1', saved.sig.rev, 'signature.html'), 'utf8')) && !/sig-2|sig-3/.test(fs.readFileSync(path.join(PROFILE, 'sig-root-dl', 'm1', saved.sig.rev, 'signature.html'), 'utf8')), saved.ok ? saved.sig : saved.error);
  }

  // 14. Modelos (1.6.0)
  console.log('== 14. modelos');
  {
    const { createTemplates } = require(path.join(ROOT, 'src', 'main', 'mail', 'templates.js'));
    // Um serviço só para esta seção (os canais passam a ser dele)
    const tplMgr = makeManager();
    const tplSvc = makeService(tplMgr);
    tplSvc.registerIpc(() => {});
    const tplFile = path.join(PROFILE, 'mail', 'templates', 'templates.json');
    const mode = (p) => (fs.statSync(p).mode & 0o777).toString(8);
    const err = (r) => (r && r.ok === false ? `${r.error.code}:${r.error.message}` : r && r.ok ? 'ok' : String(r));
    const empty = await callOf('templates', {});
    check('templates sem arquivo: lista vazia e a revisão; nada gravado só por ler', empty && empty.ok && Array.isArray(empty.value.list) && empty.value.list.length === 0 && Number.isInteger(empty.value.rev) && !fs.existsSync(tplFile), empty);
    // Uma segunda tela de e-mail (outra conta) também recebe o aviso
    const sentB = [];
    const wcB = { isDestroyed: () => false, send: (_c, name, data) => sentB.push([name, data]), mainFrame: { processId: 8, routingId: 1, url: MAIL_HOME } };
    tplMgr.accounts.push({ id: 'm2', service: 'mail', name: 'Outra', color: '#00C9B1', mail: { email: 'outra@exemplo.test', imap: { host: '127.0.0.1', port: 9, security: 'tls', user: 'o' }, smtp: { host: '127.0.0.1', port: 9, security: 'tls', user: 'o' } } });
    tplMgr.entries.set('m2', { view: { webContents: wcB }, loaded: true });
    const sent0 = sent.length;
    const created = await callOf('templateSave', { name: '  Cobrança   Mensal ', subject: 'Fatura de [mês]\r\n', body: 'Olá [nome],\r\nsegue a fatura.\u0000', to: [{ name: 'Financeiro‮', address: 'fin@exemplo.test' }], account: 'm2', id: undefined, extra: 'x' });
    const stored = fs.existsSync(tplFile) ? JSON.parse(fs.readFileSync(tplFile, 'utf8')) : null;
    const t1 = created.ok ? created.value : null;
    check('templateSave: nome limpo (espaços), assunto numa linha, texto com \\n e sem NUL, nome do destinatário sem marca de direção; a conta e as chaves a mais vindas da tela não entram', !!t1 && t1.name === 'Cobrança Mensal' && t1.subject === 'Fatura de [mês]' && t1.body === 'Olá [nome],\nsegue a fatura.' && JSON.stringify(t1.to) === JSON.stringify([{ name: 'Financeiro', address: 'fin@exemplo.test' }]) && t1.cc.length === 0 && !('account' in t1) && !('extra' in t1) && /^[A-Za-z0-9-]{1,64}$/.test(t1.id), created);
    check('arquivo mail/templates/templates.json (v 1, 0600, pasta 0700), sem .tmp nem a conta', !!stored && stored.v === 1 && stored.templates.length === 1 && mode(tplFile) === '600' && mode(path.dirname(tplFile)) === '700' && !fs.existsSync(`${tplFile}.tmp`) && !JSON.stringify(stored).includes('m2'), stored && { v: stored.v, n: stored.templates.length, mode: mode(tplFile) });
    const ev = sent.slice(sent0).filter(([n]) => n === 'templates');
    const evB = sentB.filter(([n]) => n === 'templates');
    check('evento "templates" só com a revisão, para cada tela de e-mail (as duas contas)', ev.length === 1 && evB.length === 1 && JSON.stringify(ev[0][1]) === JSON.stringify({ rev: tplSvc.templates.rev() }) && JSON.stringify(evB[0][1]) === JSON.stringify(ev[0][1]), { ev, evB });
    tplMgr.accounts.pop();
    tplMgr.entries.delete('m2');
    // Limites e nomes repetidos
    const big = { name: 'Grande', body: 'a'.repeat(70 * 1024) };
    const res = {
      nome81: err(await callOf('templateSave', { name: 'x'.repeat(81), body: 'b' })),
      nomeVazio: err(await callOf('templateSave', { name: ' ​‮ ', body: 'b' })),
      nomeNumero: err(await callOf('templateSave', { name: 123, body: 'b' })),
      assunto999: err(await callOf('templateSave', { name: 'A', subject: 's'.repeat(999) })),
      texto70k: err(await callOf('templateSave', big)),
      textoAcentos: err(await callOf('templateSave', { name: 'B', body: 'ç'.repeat(33000) })),
      vazio: err(await callOf('templateSave', { name: 'C', subject: '  ', body: '\n\n' })),
      endereco: err(await callOf('templateSave', { name: 'D', body: 'b', cc: [{ name: 'x', address: 'sem-arroba' }] })),
      cento1: err(await callOf('templateSave', { name: 'E', body: 'b', to: Array.from({ length: 101 }, (_, i) => ({ address: `p${i}@exemplo.test` })) })),
      somados: err(await callOf('templateSave', { name: 'F', body: 'b', to: Array.from({ length: 60 }, (_, i) => ({ address: `p${i}@exemplo.test` })), bcc: Array.from({ length: 41 }, (_, i) => ({ address: `q${i}@exemplo.test` })) })),
      naoLista: err(await callOf('templateSave', { name: 'G', body: 'b', to: 'fin@exemplo.test' })),
      repetido: err(await callOf('templateSave', { name: 'COBRANCA mensal', body: 'b' })),
      repetidoLargo: err(await callOf('templateSave', { name: 'Ｃｏｂｒａｎｃａ  Ｍｅｎｓａｌ', body: 'b' })),
      repetidoInvisivel: err(await callOf('templateSave', { name: 'Cobran​ça Mensal', body: 'b' })),
      idSumiu: err(await callOf('templateSave', { id: 'nao-existe', name: 'H', body: 'b' })),
      idInvalido: err(await callOf('templateSave', { id: '../x', name: 'H', body: 'b' })),
      idObjeto: err(await callOf('templateSave', { id: { a: 1 }, name: 'H', body: 'b' })),
      naoObjeto: err(await callOf('templateSave', ['x'])),
    };
    const exp = {
      nome81: 'invalid:Use até 80 caracteres no nome do modelo.',
      nomeVazio: 'invalid:Dê um nome ao modelo.',
      nomeNumero: 'invalid:Dê um nome ao modelo.',
      assunto999: 'invalid:O assunto do modelo é grande demais.',
      texto70k: 'invalid:O texto do modelo é grande demais.',
      textoAcentos: 'invalid:O texto do modelo é grande demais.',
      vazio: 'invalid:O modelo está vazio: escreva o assunto ou o texto.',
      endereco: 'invalid:Há um endereço de e-mail inválido nos destinatários do modelo.',
      cento1: 'invalid:No máximo 100 destinatários por modelo.',
      somados: 'invalid:No máximo 100 destinatários por modelo.',
      naoLista: 'invalid:Há um endereço de e-mail inválido nos destinatários do modelo.',
      repetido: 'invalid:Já existe um modelo com esse nome.',
      repetidoLargo: 'invalid:Já existe um modelo com esse nome.',
      repetidoInvisivel: 'invalid:Já existe um modelo com esse nome.',
      idSumiu: 'not-found:Este modelo não existe mais.',
      idInvalido: 'invalid:Este modelo não existe mais.',
      idObjeto: 'invalid:Este modelo não existe mais.',
      naoObjeto: 'invalid:Dê um nome ao modelo.',
    };
    const wrong = Object.keys(exp).filter((k) => res[k] !== exp[k]);
    check('recusados no main com o texto certo: nome (81, vazio, invisível, não texto), assunto 999, texto de 70 KB e de 66 KB em UTF-8, vazio, endereço, 101 destinatários (numa lista ou somados), nome repetido (maiúsculas, acentos, largura, invisível), id que sumiu ou inválido', wrong.length === 0, wrong.map((k) => `${k}=${res[k]}`));
    const okLimits = {
      nome80: err(await callOf('templateSave', { name: 'n'.repeat(80), subject: 's'.repeat(998), body: 'a'.repeat(64 * 1024) })),
      cem: err(await callOf('templateSave', { name: 'Cem', to: Array.from({ length: 100 }, (_, i) => ({ address: `p${i}@exemplo.test` })) })),
      soDestinatario: 'ok',
    };
    check('no limite passa: nome de 80, assunto de 998, texto de 64 KB, 100 destinatários (sem assunto nem texto)', okLimits.nome80 === 'ok' && okLimits.cem === 'ok', okLimits);
    // Editar mantém o id; o próprio nome não conta como repetido
    const edited = await callOf('templateSave', { id: t1.id, name: 'cobrança mensal', subject: 'Fatura [mês]', body: 'Novo [nome]' });
    const afterEdit = (await callOf('templates', {})).value.list;
    check('editar: mesmo id, o próprio nome (outra caixa) não é repetido, destinatários que não vieram saem', edited.ok && edited.value.id === t1.id && edited.value.name === 'cobrança mensal' && edited.value.to.length === 0 && afterEdit.filter((t) => t.id === t1.id).length === 1 && afterEdit.length === 3, { edited: err(edited), n: afterEdit.length });
    // Usar: devolve o atual e marca "usado agora" (a lista põe ele primeiro); a gravação espera e o flush grava
    const before = JSON.parse(fs.readFileSync(tplFile, 'utf8')).templates.find((t) => t.id === t1.id).usedAt;
    const sent1 = sent.length;
    const used = await callOf('templateUse', { id: t1.id });
    const listUsed = (await callOf('templates', {})).value.list;
    const fileBefore = JSON.parse(fs.readFileSync(tplFile, 'utf8')).templates.find((t) => t.id === t1.id).usedAt;
    tplSvc.templates.flush();
    const fileAfter = JSON.parse(fs.readFileSync(tplFile, 'utf8')).templates.find((t) => t.id === t1.id).usedAt;
    check('templateUse: o modelo atual (com o texto editado), primeiro da lista, evento às telas; "usado agora" gravado só no flush (sair)', used.ok && used.value.body === 'Novo [nome]' && listUsed[0].id === t1.id && before === null && fileBefore === null && Number.isInteger(fileAfter) && sent.slice(sent1).some(([n]) => n === 'templates'), { used: err(used), first: listUsed[0] && listUsed[0].name, before, fileBefore, fileAfter });
    const useBad = [err(await callOf('templateUse', { id: 'nao-existe' })), err(await callOf('templateUse', { id: 5 })), err(await callOf('templateUse', {}))];
    check('templateUse de um que não existe (ou id inválido): not-found', useBad.every((r) => r === 'not-found:Este modelo não existe mais.'), useBad);
    // Fora da tela: nada
    const stranger = { sender: { mainFrame }, senderFrame: mainFrame };
    const subframe = { sender: webContents, senderFrame: { processId: 7, routingId: 2, url: MAIL_HOME } };
    const countBefore = tplSvc.templates.count();
    const outside = [await callOf('templateSave', { name: 'Intruso', body: 'x' }, stranger), await callOf('templateSave', { name: 'Intruso', body: 'x' }, subframe), await callOf('templates', {}, stranger), await callOf('templateDelete', { id: t1.id }, subframe)];
    check('de fora da tela (outra view, frame filho): null e nada muda', outside.every((r) => r === null) && tplSvc.templates.count() === countBefore, outside);
    // Excluir
    const del = await callOf('templateDelete', { id: t1.id });
    const delAgain = err(await callOf('templateDelete', { id: t1.id }));
    check('templateDelete: sai do arquivo; de novo = not-found', del.ok && delAgain === 'not-found:Este modelo não existe mais.' && !JSON.parse(fs.readFileSync(tplFile, 'utf8')).templates.some((t) => t.id === t1.id), { del: err(del), delAgain });
    // 100 no máximo: o 101º é recusado; editar um no limite continua
    let made = tplSvc.templates.count();
    while (made < 100) {
      const r = await callOf('templateSave', { name: `Modelo ${made}`, body: `Texto ${made}` });
      if (!r.ok) break;
      made++;
    }
    const over = err(await callOf('templateSave', { name: 'Modelo 101', body: 'x' }));
    const someone = (await callOf('templates', {})).value.list[0];
    const editAtLimit = err(await callOf('templateSave', { id: someone.id, name: someone.name, body: 'editado no limite' }));
    check('100 modelos: o 101º é recusado ("Limite de 100 modelos…"); editar no limite continua', made === 100 && over === 'invalid:Limite de 100 modelos. Exclua algum para criar outro.' && editAtLimit === 'ok' && tplSvc.templates.count() === 100, { made, over, editAtLimit });
    // Remover uma conta não mexe nos modelos
    tplSvc.removeAccountData('m1');
    check('removeAccountData não apaga os modelos (são de todas as contas)', fs.existsSync(tplFile) && JSON.parse(fs.readFileSync(tplFile, 'utf8')).templates.length === 100);
    check('.bak com a versão anterior', fs.existsSync(`${tplFile}.bak`) && JSON.parse(fs.readFileSync(`${tplFile}.bak`, 'utf8')).templates.length >= 99);

    // createTemplates direto: arquivo ilegível, .bak, versão mais nova, entradas ruins e falha de gravação
    const addrs = (v) => {
      if (v == null) return [];
      if (!Array.isArray(v)) return null;
      const out = [];
      for (const a of v) {
        if (!a || typeof a.address !== 'string' || !/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(a.address)) return null;
        out.push({ name: String(a.name || ''), address: a.address });
      }
      return out;
    };
    const tlogs = [];
    const dirA = path.join(PROFILE, 'tpl-a');
    const a1 = createTemplates({ dir: () => dirA, addresses: addrs, log: (l) => tlogs.push(l) });
    a1.save({ name: 'Um', body: 'texto um' });
    a1.save({ name: 'Dois', body: 'texto dois' });
    const fileA = path.join(dirA, 'templates.json');
    fs.writeFileSync(fileA, '{"v":1,"templates":[{"na');
    const a2 = createTemplates({ dir: () => dirA, addresses: addrs, log: (l) => tlogs.push(l) });
    const names2 = a2.list().map((t) => t.name);
    const corrupt = fs.readdirSync(dirA).filter((n) => n.startsWith('templates.json.corrupt-'));
    const rewritten = JSON.parse(fs.readFileSync(fileA, 'utf8'));
    check('arquivo ilegível: vira .corrupt-<data>, a leitura cai para o .bak e a recuperação é gravada na hora', names2.join() === 'Um' && corrupt.length === 1 && rewritten.templates.length === 1 && tlogs.some((l) => /arquivo ilegível \(json\)/.test(l)) && tlogs.some((l) => /recuperados do \.bak/.test(l)), { names2, corrupt: corrupt.length, logs: tlogs.slice(-3) });
    const dirB = path.join(PROFILE, 'tpl-b');
    fs.mkdirSync(dirB, { recursive: true });
    const newer = JSON.stringify({ v: 2, futuro: true, templates: [{ id: 'abc', name: 'Do futuro', body: 'x', extra: 1 }, { id: 'abc', name: 'do FUTURO', body: 'y' }, { id: 'zzz', name: '', body: 'z' }, { id: 'ok-2', name: 'Outro', subject: 'S', to: [{ address: 'ruim' }] }, { id: 'ok-3', name: 'Terceiro', body: 't', to: [{ address: 'a@exemplo.test' }] }] });
    fs.writeFileSync(path.join(dirB, 'templates.json'), newer);
    const b1 = createTemplates({ dir: () => dirB, addresses: addrs, log: (l) => tlogs.push(l) });
    const listB = b1.list();
    const saveB = err(b1.save({ name: 'Novo', body: 'x' }));
    const delB = err(b1.remove('abc'));
    const useB = b1.use('abc');
    b1.flush();
    check('arquivo de versão mais nova: lê o que entende (repetido, sem nome e endereço ruim ficam de fora), não grava nada (salvar/excluir pedem para atualizar), usar funciona sem gravar', listB.map((t) => t.name).join('|') === 'Do futuro|Terceiro' && saveB === 'invalid:Os modelos foram gravados por uma versão mais nova do Palette. Atualize o Palette para mudá-los.' && delB === saveB && useB.ok && fs.readFileSync(path.join(dirB, 'templates.json'), 'utf8') === newer && tlogs.some((l) => /3 ignorado\(s\) na leitura/.test(l)), { listB: listB.map((t) => t.name), saveB, delB });
    const blocker = path.join(PROFILE, 'tpl-arquivo');
    fs.writeFileSync(blocker, 'não é pasta');
    const c1 = createTemplates({ dir: () => path.join(blocker, 'dentro'), addresses: addrs, log: (l) => tlogs.push(l) });
    const failed = c1.save({ name: 'Não grava', body: 'x' });
    check('falha ao gravar: "Não foi possível gravar os modelos." e a lista volta como estava', err(failed) === 'unknown:Não foi possível gravar os modelos.' && c1.count() === 0 && tlogs.some((l) => /não gravados \(ENOTDIR\)/.test(l)), { failed: err(failed), count: c1.count() });
    const leakT = tlogs.filter((l) => /Um|Dois|Futuro|futuro|Terceiro|texto|exemplo/.test(l));
    check('logs do createTemplates só com contagens e códigos', leakT.length === 0, leakT);
  }

  // 15. Enviar mais tarde (1.6.0): o serviço de verdade com o agendador e um motor falso
  console.log('== 15. enviar mais tarde');
  {
    process.env.PALETTE_SCHEDULE_MIN_MS = '300';
    const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
    const posted15 = [];
    let proc15 = null;
    let findSent15 = { found: true, sentSaved: null };
    const reply15 = async (method, params) => {
      if (method === 'send') {
        if (params.message && params.message.subject === 'Incerto Zeta') return { ok: false, error: { code: 'canceled', message: 'O envio demorou demais.' } };
        return { ok: true, value: { messageId: params.message.messageId, savedToSent: null, sentSaved: null } };
      }
      if (method === 'stageForward') {
        fs.writeFileSync(path.join(params.dir, `a${params.first}`), 'original', { mode: 0o600 });
        return { ok: true, value: { files: [{ file: `a${params.first}`, filename: 'original-zeta.pdf', size: 8, contentType: 'application/pdf' }] } };
      }
      if (method === 'findSent') return { ok: true, value: findSent15 };
      return { ok: true, value: null };
    };
    const realFork15 = electron.utilityProcess.fork;
    electron.utilityProcess.fork = () => {
      const proc = new EventEmitter();
      proc15 = proc;
      proc.stdout = null;
      proc.stderr = null;
      proc.postMessage = (msg) => {
        posted15.push(JSON.parse(JSON.stringify(msg)));
        if (!msg || msg.type !== 'call') return;
        setImmediate(async () => {
          proc.emit('message', { type: 'result', id: msg.id, ...(await reply15(msg.method, msg.params || {})) });
          if (msg.method === 'shutdown') setImmediate(() => proc.emit('exit', 0));
        });
      };
      proc.kill = () => setImmediate(() => proc.emit('exit', 0));
      setImmediate(() => proc.emit('spawn'));
      return proc;
    };
    const calls15 = (method) => posted15.filter((m) => m.type === 'call' && m.method === method).map((m) => m.params);
    const wait15 = async (pred, ms = 6000) => {
      for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 25))) if (pred()) return true;
      return !!pred();
    };
    const notes15 = [];
    const blocks15 = [];
    const attach15 = path.join(PROFILE, 'planilha-zeta.csv');
    fs.writeFileSync(attach15, 'a;b\n1;2\n');
    const sMgr = makeManager();
    // Uma segunda conta de e-mail (sem tela): os agendados dela ficam quando a primeira sai
    sMgr.accounts.push({ id: 'm2', service: 'mail', name: 'Outra', color: '#00C9B1', mail: { email: 'outra@exemplo.test', imap: { host: '127.0.0.1', port: 9, security: 'tls', user: 'o' }, smtp: { host: '127.0.0.1', port: 9, security: 'tls', user: 'o' } } });
    const make15 = (manager) =>
      createMailService({
        app,
        store: { get: () => ({}) },
        manager,
        notify: (title, body) => {
          notes15.push({ title, body });
          return {};
        },
        showAccount: () => {},
        logCall: (line) => logs.push(String(line)),
        getWin: () => null,
        isSmoke: true,
        pickFiles: async () => [attach15],
        isOnline: () => true,
        blocker: { start: () => (blocks15.push('start'), blocks15.length), stop: () => blocks15.push('stop') },
      });
    const sSvc = make15(sMgr);
    sSvc.registerIpc(() => {});
    const schedRoot = path.join(PROFILE, 'mail', 'scheduled');
    const mode = (p) => (fs.statSync(p).mode & 0o777).toString(8);
    const err = (r) => (r && r.ok === false ? `${r.error.code}:${r.error.message}` : r && r.ok ? 'ok' : String(r));
    const jobFile = (jid) => JSON.parse(fs.readFileSync(path.join(schedRoot, jid, 'job.json'), 'utf8'));
    const msg15 = (extra = {}) => ({ to: [{ name: 'Ana Souza', address: 'ana@exemplo.test' }], cc: [], bcc: [], subject: 'Proposta Zeta', text: 'Segue a proposta.', inReplyTo: null, references: [], attachments: [], forward: null, replyTo: null, messageId: `<${crypto.randomUUID()}@exemplo.test>`, ...extra });
    try {
      await tick();
      await tick();
      await callOf('folders', {}); // sobe o motor falso (a conta continua sem estado: "conectando")
      const info0 = await invoke('mail:info', good());
      check('mail:info traz scheduled { count, failed } e o mínimo do agendar (PALETTE_SCHEDULE_MIN_MS, só no smoke)', !!info0 && JSON.stringify(info0.scheduled) === '{"count":0,"failed":0}' && info0.scheduleMinMs === 300, info0 && { scheduled: info0.scheduled, min: info0.scheduleMinMs });
      // Recusas no main (a tela não escolhe conta nem caminho; o horário e o agendado são conferidos aqui)
      const stranger15 = { sender: { mainFrame }, senderFrame: mainFrame };
      const bad15 = {
        cedo: await callOf('schedule', { message: msg15(), sendAt: Date.now() + 50 }),
        longe: await callOf('schedule', { message: msg15(), sendAt: Date.now() + 400 * 24 * 3600 * 1000 }),
        texto: await callOf('schedule', { message: msg15(), sendAt: String(Date.now() + 5000) }),
        agoraSemEditor: await callOf('schedule', { message: msg15(), sendAt: 'now' }),
        endereco: await callOf('schedule', { message: msg15({ to: [{ name: '', address: 'sem-arroba' }] }), sendAt: Date.now() + 5000 }),
        agendadoAlheio: await callOf('schedule', { message: msg15(), sendAt: Date.now() + 5000, jobId: crypto.randomUUID() }),
        jobIdNumero: await callOf('schedule', { message: msg15(), sendAt: Date.now() + 5000, jobId: 42 }),
        acaoDesconhecida: await callOf('scheduledAction', { id: crypto.randomUUID(), action: 'explodir' }),
        acaoSemId: await callOf('scheduledAction', { id: 42, action: 'delete' }),
        acaoAlheia: await callOf('scheduledAction', { id: crypto.randomUUID(), action: 'delete' }),
      };
      const outside15 = [await callOf('schedule', { message: msg15(), sendAt: Date.now() + 5000 }, stranger15), await callOf('scheduled', {}, stranger15), await callOf('scheduledAction', { id: crypto.randomUUID(), action: 'open' }, stranger15)];
      check('recusas: cedo demais, mais de 1 ano, data em texto, "now" fora do editor, endereço inválido (o prepareSend do Enviar), agendado que não é desta conta, ação desconhecida', /pelo menos 2 minutos/.test(err(bad15.cedo)) && /1 ano/.test(err(bad15.longe)) && err(bad15.texto) === 'invalid:Data inválida.' && err(bad15.agoraSemEditor) === 'invalid:Pedido inválido.' && /endereço de e-mail inválido/.test(err(bad15.endereco)) && /^not-found:/.test(err(bad15.agendadoAlheio)) && /^not-found:/.test(err(bad15.jobIdNumero)) && err(bad15.acaoDesconhecida) === 'invalid:Pedido inválido.' && err(bad15.acaoSemId) === 'invalid:Pedido inválido.' && /^not-found:/.test(err(bad15.acaoAlheia)), Object.fromEntries(Object.entries(bad15).map(([k, v]) => [k, err(v)])));
      check('de fora da tela: null (nada agendado nem listado)', outside15.every((r) => r === null) && (!fs.existsSync(schedRoot) || fs.readdirSync(schedRoot).length === 0), outside15);

      // Agendar uma resposta com anexo (token do mail:pick-files); a conta e chaves a mais da tela não entram
      const picked = await invoke('mail:pick-files', good());
      const token = picked && picked[0] && picked[0].token;
      sent.length = 0;
      const blocksBefore = blocks15.length;
      const s1 = await callOf('schedule', { message: msg15({ attachments: [{ token }], replyTo: { folder: 'Clientes', uid: 5 }, inReplyTo: '<orig@exemplo.test>', references: ['<orig@exemplo.test>'] }), sendAt: Date.now() + 700, account: 'm2', extra: 'x' });
      const j1 = s1 && s1.ok ? s1.value.id : null;
      const job1 = j1 ? jobFile(j1) : {};
      const dir1 = j1 ? path.join(schedRoot, j1) : '';
      check('agendar: id uuid, pasta 0700 com job.json 0600 e a cópia 0600 do anexo (mesmo conteúdo), da conta do main', !!j1 && UUID.test(j1) && mode(dir1) === '700' && mode(path.join(dir1, 'job.json')) === '600' && mode(path.join(dir1, 'a1')) === '600' && fs.readFileSync(path.join(dir1, 'a1'), 'utf8') === 'a;b\n1;2\n' && job1.account === 'm1' && !('extra' in job1) && job1.state === 'scheduled' && JSON.stringify(job1.files) === JSON.stringify([{ file: 'a1', filename: 'planilha-zeta.csv', size: 8 }]) && job1.message.replyTo.folder === 'Clientes' && job1.sig.mode === 'none' && /^<.+@exemplo\.test>$/.test(job1.message.messageId), { s1: err(s1), files: job1.files, account: job1.account });
      check('agendar: sem caminho de arquivo no job.json (só a1…aN) e sem .tmp sobrando', !JSON.stringify(job1).includes(PROFILE) && fs.readdirSync(schedRoot).filter((n) => n.endsWith('.tmp')).length === 0);
      const again = await callOf('schedule', { message: msg15({ attachments: [{ token }] }), sendAt: Date.now() + 5000 });
      check('o token do anexo vale uma vez (agendar de novo com ele: expirou)', /expirou/.test(err(again)), err(again));
      check('a tela recebe "scheduled" com a contagem; o App Nap fica segurado (sai em menos de 2 min)', sent.some(([n, d]) => n === 'scheduled' && d.count === 1 && d.failed === 0) && blocks15.slice(blocksBefore).includes('start'), { events: sent.filter(([n]) => n === 'scheduled').map(([, d]) => d), blocks: blocks15.slice(blocksBefore) });
      const list1 = await callOf('scheduled', {});
      const item1 = list1 && list1.ok ? list1.value.list[0] : null;
      check('scheduled: a lista da conta (para, assunto, anexos, estado), sem pasta, caminho nem Message-ID', !!item1 && list1.value.count === 1 && item1.id === j1 && item1.subject === 'Proposta Zeta' && item1.to[0].address === 'ana@exemplo.test' && item1.attachments === 1 && item1.state === 'scheduled' && !JSON.stringify(list1).includes(PROFILE) && !JSON.stringify(list1).includes(job1.message.messageId) && list1.value.minLeadMs === 300, item1);
      check('contagens do main: scheduledCount, scheduledDue (aviso ao sair) e o texto do "Remover conta"', sSvc.scheduledCount('m1') === 1 && sSvc.scheduledDue(24 * 3600 * 1000) === 1 && sSvc.scheduledDue(0) === 0 && sSvc.scheduledRemoveNote('m1') === '1 e-mail agendado será descartado.' && sSvc.scheduledRemoveNote('m2') === '' && sSvc.scheduledRemoveNote('nao-existe') === '', { count: sSvc.scheduledCount('m1'), due: sSvc.scheduledDue(24 * 3600 * 1000), note: sSvc.scheduledRemoveNote('m1') });
      // Pasta do original renomeada: a resposta agendada segue o caminho novo
      sSvc.folderChanged('m1', 'Clientes', 'Clientes 2026');
      check('mail-folder-changed: o replyTo guardado segue a pasta renomeada', jobFile(j1).message.replyTo.folder === 'Clientes 2026' && jobFile(j1).message.replyTo.uid === 5, jobFile(j1).message.replyTo);
      // Encaminhar: os anexos do original vêm do motor (stageForward) para a pasta em montagem
      const s2 = await callOf('schedule', { message: msg15({ subject: 'Enc: Proposta Zeta', forward: { folder: 'INBOX', uid: 9 } }), sendAt: Date.now() + 700 });
      const sf = calls15('stageForward').pop() || {};
      const j2 = s2 && s2.ok ? s2.value.id : null;
      const job2 = j2 ? jobFile(j2) : {};
      check('encaminhar: stageForward com a conta do main, pasta e UID do original, a pasta .tmp do agendado e a 1ª posição; o anexo entra com o tipo', !!j2 && sf.account === 'm1' && sf.folder === 'INBOX' && sf.uid === 9 && sf.dir === path.join(fs.realpathSync(schedRoot), `${j2}.tmp`) && sf.first === 1 && Number.isFinite(sf.maxBytes) && Number.isFinite(sf.deadline) && JSON.stringify(job2.files) === JSON.stringify([{ file: 'a1', filename: 'original-zeta.pdf', size: 8, contentType: 'application/pdf' }]) && job2.forwarded === true && job2.message.forward === undefined, { s2: err(s2), sf, files: job2.files });
      // Na hora, mas a conta não está online: nada sai (o chip diz "esperando conexão") e o App Nap é solto
      await new Promise((r) => setTimeout(r, 900));
      check('na hora sem a conta online: nada vai ao motor; App Nap solto', calls15('send').length === 0 && blocks15[blocks15.length - 1] === 'stop', { sends: calls15('send').length, blocks: blocks15 });
      // A conta fica online: os dois saem, um de cada vez (2 s entre eles), pelo mesmo caminho do Enviar
      notes15.length = 0;
      const blocksOnline = blocks15.length;
      proc15.emit('message', { type: 'event', account: 'm1', name: 'state', data: { state: 'online' } });
      await wait15(() => calls15('send').length >= 2 && !fs.existsSync(path.join(schedRoot, j2)), 8000);
      const sends = calls15('send');
      const p1 = sends.find((p) => p.message.subject === 'Proposta Zeta') || { message: {} };
      const p2 = sends.find((p) => p.message.subject === 'Enc: Proposta Zeta') || { message: {} };
      check('online: o motor recebe a conta do main, o Message-ID do agendado, o anexo da pasta dele (sem encaminhar de novo) e o replyTo atualizado', sends.length === 2 && p1.account === 'm1' && p1.message.messageId === job1.message.messageId && p1.message.attachments.length === 1 && p1.message.attachments[0].path === path.join(fs.realpathSync(schedRoot), j1, 'a1') && p1.message.attachments[0].filename === 'planilha-zeta.csv' && p1.message.forward === null && p1.message.replyTo.folder === 'Clientes 2026' && Number.isFinite(p1.deadline), { n: sends.length, p1: { account: p1.account, attachments: p1.message.attachments, replyTo: p1.message.replyTo } });
      check('encaminhado: sai com o anexo copiado e o tipo, sem pedir o original de novo', p2.message.forward === null && (p2.message.attachments || []).length === 1 && p2.message.attachments[0].contentType === 'application/pdf' && calls15('stageForward').length === 1, p2.message.attachments);
      check('enviados: as pastas saem, a lista esvazia, a tela recebe count 0, aviso "E-mail agendado enviado" com o primeiro destinatário e o assunto', !fs.existsSync(dir1) && !fs.existsSync(path.join(schedRoot, j2)) && sSvc.scheduledCount('m1') === 0 && sent.some(([n, d]) => n === 'scheduled' && d.count === 0) && notes15.filter((n) => n.title === 'E-mail agendado enviado · Conta Teste').length === 2 && notes15.some((n) => n.body === 'Para Ana Souza: Proposta Zeta'), notes15);
      const sug15 = await invoke('mail:contacts', good(), { query: 'ana' });
      check('o destinatário do agendado enviado vira sugestão (como o Enviar)', Array.isArray(sug15) && sug15.some((c) => c.address === 'ana@exemplo.test'), sug15);
      // solto no tique logo depois do último envio (a pasta sai antes); segurado também nos 2 s entre um e outro
      await wait15(() => blocks15[blocks15.length - 1] === 'stop', 3000);
      check('App Nap: segurado nos dois envios e nos 2 s entre eles, solto no fim', JSON.stringify(blocks15.slice(blocksOnline)) === '["start","stop"]', blocks15);
      // Envio incerto (o motor responde canceled): o main confere em Enviados pelo findSent; achou = pronto, sem reenviar
      notes15.length = 0;
      findSent15 = { found: true, sentSaved: null };
      const s3 = await callOf('schedule', { message: msg15({ subject: 'Incerto Zeta' }), sendAt: Date.now() + 400 });
      const j3 = s3 && s3.ok ? s3.value.id : null;
      const mid3 = j3 ? jobFile(j3).message.messageId : null;
      await wait15(() => !!j3 && !fs.existsSync(path.join(schedRoot, j3)), 8000);
      const fs3 = calls15('findSent').pop() || {};
      check('canceled → findSent com a conta do main e o Message-ID do agendado; achou = enviado (aviso), sem segundo envio', !!j3 && fs3.account === 'm1' && fs3.messageId === mid3 && calls15('send').filter((p) => p.message.subject === 'Incerto Zeta').length === 1 && notes15.some((n) => n.title === 'E-mail agendado enviado · Conta Teste'), { j3: !!j3, fs3, notes15 });
      // Não achou e o servidor não grava a cópia sozinho: 'uncertain', aviso de falha, nunca reenvia; "Conferir em Enviados"
      notes15.length = 0;
      findSent15 = { found: false, sentSaved: null };
      const s4 = await callOf('schedule', { message: msg15({ subject: 'Incerto Zeta' }), sendAt: Date.now() + 400 });
      const j4 = s4 && s4.ok ? s4.value.id : null;
      await wait15(() => !!j4 && fs.existsSync(path.join(schedRoot, j4)) && jobFile(j4).state === 'uncertain', 8000);
      const info4 = await invoke('mail:info', good());
      check('não está em Enviados (sentSaved null): incerto, aviso "não saiu" e failed 1 no mail:info; uma tentativa só', !!j4 && jobFile(j4).state === 'uncertain' && notes15.some((n) => n.title === 'E-mail agendado não saiu · Conta Teste' && n.body === 'Não deu para confirmar o envio. Ele continua em Agendados.') && info4.scheduled.failed === 1 && calls15('send').filter((p) => p.message.messageId === jobFile(j4).message.messageId).length === 1, { state: j4 && jobFile(j4).state, notes15, scheduled: info4.scheduled });
      const sendsBefore = calls15('send').length;
      findSent15 = { found: true, sentSaved: null };
      const checked = await callOf('scheduledAction', { id: j4, action: 'check' });
      check('"Conferir em Enviados": achou = pronto (a pasta sai), sem envio', err(checked) === 'ok' && checked.value.found === true && !fs.existsSync(path.join(schedRoot, j4)) && calls15('send').length === sendsBefore, checked);

      // Editar: tokens dos anexos presos ao agendado; regravar pelo editor mantém o id; cancelar tira da lista; restore volta
      const picked5 = await invoke('mail:pick-files', good());
      const s5 = await callOf('schedule', { message: msg15({ attachments: [{ token: picked5[0].token }] }), sendAt: Date.now() + 3600 * 1000 });
      const j5 = s5.ok ? s5.value.id : null;
      const ed = await callOf('scheduledAction', { id: j5, action: 'edit' });
      const preset = ed && ed.ok ? ed.value : {};
      check('edit: estado editing no disco; o editor recebe a mensagem, o Message-ID e um token por anexo (nunca o caminho)', !!j5 && jobFile(j5).state === 'editing' && preset.jobId === j5 && preset.message.subject === 'Proposta Zeta' && preset.attachments.length === 1 && typeof preset.attachments[0].token === 'string' && !JSON.stringify(preset).includes(PROFILE) && preset.sigRev === null, preset);
      const rewrite = await callOf('schedule', { message: { ...preset.message, subject: 'Proposta Zeta v2', attachments: preset.attachments.map((a) => ({ token: a.token })), forward: null }, sendAt: Date.now() + 2 * 3600 * 1000, jobId: j5 });
      const job5 = jobFile(j5);
      check('regravar pelo editor: mesmo id, assunto novo, o anexo copiado de novo da pasta do agendado, sem .old nem .tmp', err(rewrite) === 'ok' && rewrite.value.id === j5 && job5.state === 'scheduled' && job5.message.subject === 'Proposta Zeta v2' && job5.message.messageId === preset.message.messageId && fs.readFileSync(path.join(schedRoot, j5, 'a1'), 'utf8') === 'a;b\n1;2\n' && !fs.readdirSync(schedRoot).some((n) => /\.(old|tmp)$/.test(n)), { rewrite: err(rewrite), state: job5.state, subject: job5.message.subject });
      const canceled = await callOf('scheduledAction', { id: j5, action: 'cancel' });
      const listC = await callOf('scheduled', {});
      const restored = await callOf('scheduledAction', { id: j5, action: 'restore' });
      const listR = await callOf('scheduled', {});
      check('Cancelar envio: some da lista (rascunho do editor); fechar o editor (restore) devolve como agendado', err(canceled) === 'ok' && canceled.value.canceled === true && listC.value.count === 0 && err(restored) === 'ok' && restored.value.state === 'scheduled' && listR.value.count === 1, { canceled: err(canceled), countC: listC.value.count, restored: restored.value && restored.value.state });
      const resEarly = await callOf('scheduledAction', { id: j5, action: 'reschedule', sendAt: Date.now() + 50 });
      const resOk = await callOf('scheduledAction', { id: j5, action: 'reschedule', sendAt: Date.now() + 3 * 3600 * 1000 });
      const del = await callOf('scheduledAction', { id: j5, action: 'delete' });
      check('Reagendar confere o horário; Excluir apaga a pasta', /pelo menos 2 minutos/.test(err(resEarly)) && err(resOk) === 'ok' && err(del) === 'ok' && !fs.existsSync(path.join(schedRoot, j5)), { resEarly: err(resEarly), resOk: err(resOk), del: err(del) });

      // Conta removida: os agendados dela saem; os da outra conta ficam
      const s6 = await callOf('schedule', { message: msg15(), sendAt: Date.now() + 3600 * 1000 });
      const s7 = await sSvc.scheduler.schedule('m2', { message: msg15({ subject: 'Outra Zeta' }), sendAt: Date.now() + 3600 * 1000 });
      const s8 = await sSvc.scheduler.schedule('m2', { message: msg15({ subject: 'Outra Zeta' }), sendAt: Date.now() + 7200 * 1000 });
      const note2 = sSvc.scheduledRemoveNote('m2');
      const removed15 = sSvc.removeAccountData('m1');
      check('removeAccountData: os agendados da conta saem (pasta e lista); os da outra ficam; o texto do "Remover conta" no plural', s6.ok && s7.ok && s8.ok && removed15 === true && !fs.existsSync(path.join(schedRoot, s6.value.id)) && sSvc.scheduledCount('m1') === 0 && fs.existsSync(path.join(schedRoot, s7.value.id)) && sSvc.scheduledCount('m2') === 2 && note2 === '2 e-mails agendados serão descartados.', { note2, m1: sSvc.scheduledCount('m1'), m2: sSvc.scheduledCount('m2') });

      // Partida: faxina (.corrupt com mais de 30 dias), sobras de montagem, ilegível, conta que não existe, versão mais nova
      const id = () => crypto.randomUUID();
      const oldCorrupt = path.join(schedRoot, `${id()}.corrupt`);
      const newCorrupt = path.join(schedRoot, `${id()}.corrupt`);
      const halfTmp = path.join(schedRoot, `${id()}.tmp`);
      const halfDir = path.join(schedRoot, id());
      const brokenId = id();
      const foreignId = id();
      const newerId = id();
      for (const d of [oldCorrupt, newCorrupt, halfTmp, halfDir, path.join(schedRoot, brokenId), path.join(schedRoot, foreignId), path.join(schedRoot, newerId)]) fs.mkdirSync(d, { mode: 0o700 });
      const longAgo = new Date(Date.now() - 31 * 24 * 3600 * 1000);
      fs.utimesSync(oldCorrupt, longAgo, longAgo);
      fs.writeFileSync(path.join(schedRoot, brokenId, 'job.json'), '{"v":1,"account":"m2","id":"', { mode: 0o600 });
      const base7 = jobFile(s7.value.id);
      fs.writeFileSync(path.join(schedRoot, foreignId, 'job.json'), JSON.stringify({ ...base7, id: foreignId, account: 'sumiu' }), { mode: 0o600 });
      const newerText = JSON.stringify({ ...base7, v: 2, id: newerId, futuro: true });
      fs.writeFileSync(path.join(schedRoot, newerId, 'job.json'), newerText, { mode: 0o600 });
      await Promise.race([sSvc.shutdown(), new Promise((r) => setTimeout(r, 4000))]);
      notes15.length = 0;
      const mgr2 = makeManager();
      mgr2.accounts.push(sMgr.find('m2'));
      const sSvc2 = make15(mgr2);
      await tick();
      await tick();
      await tick();
      const left15 = fs.readdirSync(schedRoot);
      check('partida: .corrupt com mais de 30 dias sai, o recente fica; montagem pela metade (.tmp, pasta sem job.json) sai', !left15.includes(path.basename(oldCorrupt)) && left15.includes(path.basename(newCorrupt)) && !left15.includes(path.basename(halfTmp)) && !left15.includes(path.basename(halfDir)), left15);
      check('partida: ilegível da conta = marcado (job.json.corrupt, só Excluir, aviso); conta que não existe e versão mais nova ficam no disco sem mudar', fs.existsSync(path.join(schedRoot, brokenId, 'job.json.corrupt')) && jobFile(brokenId).corrupt === true && sSvc2.scheduledCount('m2') === 3 && sSvc2.viewInfo('m2').scheduled.failed === 1 && notes15.some((n) => n.title === 'E-mail agendado não saiu · Outra' && /Não foi possível ler esta mensagem agendada/.test(n.body)) && jobFile(foreignId).account === 'sumiu' && fs.readFileSync(path.join(schedRoot, newerId, 'job.json'), 'utf8') === newerText, { count: sSvc2.scheduledCount('m2'), notes15 });
      await Promise.race([sSvc2.shutdown(), new Promise((r) => setTimeout(r, 4000))]);
    } finally {
      delete process.env.PALETTE_SCHEDULE_MIN_MS;
      electron.utilityProcess.fork = realFork15;
    }
  }

  await reviewFixes();
  await eveFixes();
  await paneFixes();
  await emptyFixes();
  await moveFixes();
  await batchChunkFixes();
  await boxFixes();
  await folderBoxFixes();
  await droppedFilesPart();

  // 7. Logs
  console.log('== 7. logs');
  const leak = logs.filter((l) => /@|relatório|Arquivo|Assinatura|Ana\b|Clientes|Projetos|Filha|Trabalho|VIP|Souza|Semente|Sete|Oculto|Repetido|rodape|secreto|assinatura\.htm|image001|sumiu|exemplo\.test|127\.0\.0\.1|10\.1\.2\.3|Logo|Jo[aã]o|Financeir|vincii|interno|cdn\.|Cobran|Fatura|Modelo \d|Intruso|Grande|editado no|[Zz]eta|planilha|original-/.test(l));
  check('logs sem endereço, assunto, nome de pasta, assinatura, modelo ou anexo (também os do agendador)', leak.length === 0, leak.slice(0, 5));

  await Promise.race([svc2.shutdown(), new Promise((r) => setTimeout(r, 4000))]);
}

// ---------- 19. (1.7) painel de pastas recolhível ----------

async function paneFixes() {
  console.log('== 19. painel de pastas recolhível (setFoldersCollapsed)');
  const code = (r) => (r && r.ok === false ? `${r.error.code}:${r.error.message}` : r && r.ok ? 'ok' : String(r));
  // Duas contas de e-mail (duas telas) e uma de WhatsApp: a preferência vale para todas as telas de e-mail
  const sent19 = { m1: [], m2: [], w1: [] };
  const frame19 = { m2: { processId: 8, routingId: 1, url: MAIL_HOME } };
  const wc19 = {
    m1: { isDestroyed: () => false, send: (_c, name, data) => sent19.m1.push([name, data]), mainFrame },
    m2: { isDestroyed: () => false, send: (_c, name, data) => sent19.m2.push([name, data]), mainFrame: frame19.m2 },
    w1: { isDestroyed: () => false, send: (_c, name, data) => sent19.w1.push([name, data]), mainFrame: { processId: 9, routingId: 1, url: 'https://web.whatsapp.com/' } },
  };
  const manager19 = makeManager();
  manager19.accounts.push({ id: 'm2', service: 'mail', name: 'Outra', color: '#00C9B1', mail: { ...manager19.accounts[0].mail, email: 'outra@exemplo.test' } });
  manager19.accounts.push({ id: 'w1', service: 'whatsapp', name: 'Zap', color: '#00C9B1' });
  manager19.entries = new Map(Object.keys(wc19).map((id) => [id, { view: { webContents: wc19[id] }, loaded: true }]));
  manager19.serviceOf = (id) => (manager19.find(id) ? manager19.find(id).service : null);
  manager19.viewIdOf = (wc) => Object.keys(wc19).find((id) => wc19[id] === wc) || null;
  const prefs19 = { mailConversations: true };
  const setCalls19 = [];
  let pSvc = null;
  const handlersBefore = new Map(handlers);
  pSvc = createMailService({
    app,
    store: { get: (key) => (key === 'settings' ? prefs19 : {}) },
    manager: manager19,
    notify: () => {},
    showAccount: () => {},
    logCall: (line) => logs.push(String(line)),
    getWin: () => null,
    isSmoke: true,
    // como o applySetting do main: grava e avisa as telas de e-mail
    setSetting: (key, value) => {
      setCalls19.push([key, value]);
      prefs19[key] = value;
      if (['mailConversations', 'mailFoldersCollapsed', 'mailPaneWidths'].includes(key)) pSvc.prefsChanged(key);
    },
  });
  pSvc.registerIpc(() => {});
  const g1 = { sender: wc19.m1, senderFrame: mainFrame };
  const g2 = { sender: wc19.m2, senderFrame: frame19.m2 };
  const call19 = (event, params) => invoke('mail:call', event, 'setFoldersCollapsed', params);
  try {
    const info0 = await invoke('mail:info', g1);
    check('mail:info traz foldersCollapsed (false sem a chave no perfil, como numa 1.6.x)', !!info0 && info0.foldersCollapsed === false, info0 && info0.foldersCollapsed);
    const bad = {
      texto: await call19(g1, { on: 'sim' }),
      numero: await call19(g1, { on: 1 }),
      nulo: await call19(g1, { on: null }),
      semOn: await call19(g1, {}),
      cru: await call19(g1, true),
      lista: await call19(g1, [true]),
    };
    check('setFoldersCollapsed: o que não é booleano é recusado (invalid, "Pedido inválido.") sem gravar nem avisar', Object.values(bad).every((r) => r && r.ok === false && r.error.code === 'invalid' && r.error.message === 'Pedido inválido.') && setCalls19.length === 0 && sent19.m1.length + sent19.m2.length === 0, { codes: Object.fromEntries(Object.entries(bad).map(([k, v]) => [k, code(v)])), setCalls19 });
    const logs0 = logs.length;
    const on = await call19(g1, { on: true, account: 'm2', extra: 1 });
    const ev1 = sent19.m1.filter(([n]) => n === 'prefs');
    const ev2 = sent19.m2.filter(([n]) => n === 'prefs');
    check('setFoldersCollapsed { on: true }: grava só a chave do main com o booleano e devolve o valor gravado', !!on && on.ok === true && on.value === true && JSON.stringify(setCalls19) === '[["mailFoldersCollapsed",true]]' && prefs19.mailFoldersCollapsed === true, { on, setCalls19 });
    check('... o evento prefs chega às duas telas de e-mail com os três campos (e nunca à do WhatsApp)', ev1.length === 1 && ev2.length === 1 && JSON.stringify(ev1[0][1]) === '{"conversations":true,"foldersCollapsed":true,"paneWidths":{"folders":null,"list":null}}' && JSON.stringify(ev2[0][1]) === JSON.stringify(ev1[0][1]) && sent19.w1.length === 0, { ev1, ev2, w1: sent19.w1.length });
    const info1 = await invoke('mail:info', g2);
    check('... e o mail:info da outra tela já vem recolhido', !!info1 && info1.foldersCollapsed === true && info1.conversations === true, { foldersCollapsed: info1 && info1.foldersCollapsed });
    const off = await call19(g2, { on: false });
    const ev1b = sent19.m1.filter(([n]) => n === 'prefs');
    check('setFoldersCollapsed { on: false } de outra tela: grava e avisa as duas', !!off && off.ok === true && off.value === false && prefs19.mailFoldersCollapsed === false && ev1b.length === 2 && ev1b[1][1].foldersCollapsed === false && ev1b[1][1].conversations === true, { off, ev1b });
    const paneLogs = logs.slice(logs0);
    check('log: "painel de pastas: recolhido" e "painel de pastas: ao lado" (sem "agrupar conversas")', JSON.stringify(paneLogs) === JSON.stringify(['e-mail painel de pastas: recolhido', 'e-mail painel de pastas: ao lado']), paneLogs);
    // De fora: a view do WhatsApp nunca chega à tabela da tela
    const stranger = await invoke('mail:call', { sender: wc19.w1, senderFrame: wc19.w1.mainFrame }, 'setFoldersCollapsed', { on: true });
    check('de uma tela que não é de e-mail não grava', (stranger === null || (stranger && stranger.ok === false)) && prefs19.mailFoldersCollapsed === false && setCalls19.length === 2, { stranger, setCalls19 });
    // A outra preferência continua igual (e o prefs dela também leva os três campos)
    sent19.m1.length = 0;
    const conv = await invoke('mail:set-conversations', g1, false);
    const ev1c = sent19.m1.filter(([n]) => n === 'prefs');
    check('"Agrupar conversas" continua pelo mail:set-conversations e o prefs dele também leva foldersCollapsed', conv === false && ev1c.length === 1 && JSON.stringify(ev1c[0][1]) === '{"conversations":false,"foldersCollapsed":false,"paneWidths":{"folders":null,"list":null}}' && logs[logs.length - 1] === 'e-mail agrupar conversas: desligado', { conv, ev1c, last: logs[logs.length - 1] });
    // Larguras das pastas e da lista (1.8)
    const width = (event, params) => invoke('mail:call', event, 'setPaneWidths', params);
    const nulls = '{"folders":null,"list":null}';
    check('1.8: mail:info traz paneWidths nulos sem a chave no perfil (como numa 1.7.x)', JSON.stringify((await invoke('mail:info', g1)).paneWidths) === nulls);
    setCalls19.length = 0;
    sent19.m1.length = 0;
    sent19.m2.length = 0;
    const odd = {
      vazio: {}, nulo: null, texto: { list: '300' }, quebrado: { list: 300.5 }, pequeno: { folders: 99 }, grande: { list: 1001 }, negativo: { list: -300 }, nan: { list: NaN }, infinito: { list: Infinity }, bool: { folders: true }, lista: { list: [300] }, indefinido: { list: undefined }, umaRuim: { folders: 200, list: 'x' }, outra: { reader: 300 }, proto: JSON.parse('{"__proto__":{"list":300}}'),
    };
    const refused = {};
    for (const [name, p] of Object.entries(odd)) refused[name] = code(await width(g1, p));
    check('1.8: setPaneWidths: só px inteiros de 100 a 1000 ou null; o resto é recusado inteiro, sem gravar nem avisar', Object.values(refused).every((r) => r === 'invalid:Pedido inválido.') && setCalls19.length === 0 && sent19.m1.length + sent19.m2.length === 0, refused);
    const logs1 = logs.length;
    const w1 = await width(g1, { list: 284, account: 'm2', extra: 'x' });
    const w2 = await width(g2, { folders: 172 });
    const evW = sent19.m1.filter(([n]) => n === 'prefs').map(([, d]) => JSON.stringify(d.paneWidths));
    const evW2 = sent19.m2.filter(([n]) => n === 'prefs').length;
    check('1.8: grava só a que veio (a outra fica), devolve as duas e avisa as duas telas', JSON.stringify(w1) === '{"ok":true,"value":{"folders":null,"list":284}}' && JSON.stringify(w2) === '{"ok":true,"value":{"folders":172,"list":284}}' && JSON.stringify(setCalls19) === '[["mailPaneWidths",{"folders":null,"list":284}],["mailPaneWidths",{"folders":172,"list":284}]]' && JSON.stringify(evW) === '["{\\"folders\\":null,\\"list\\":284}","{\\"folders\\":172,\\"list\\":284}"]' && evW2 === 2 && JSON.stringify((await invoke('mail:info', g2)).paneWidths) === '{"folders":172,"list":284}', { w1, w2, setCalls19, evW });
    const w3 = await width(g1, { folders: null, list: null });
    check('1.8: null volta ao padrão; o log diz só as medidas', JSON.stringify(w3.value) === nulls && JSON.stringify(logs.slice(logs1)) === JSON.stringify(['e-mail larguras dos painéis: pastas=padrão lista=284', 'e-mail larguras dos painéis: pastas=172 lista=284', 'e-mail larguras dos painéis: pastas=padrão lista=padrão']), logs.slice(logs1));
    // palette.json mexido à mão ou de uma versão mais nova: a tela só recebe o que serve
    const strange = [];
    for (const v of ['x', 7, [], [300, 300], { folders: 'a', list: 5e9 }, { folders: 180, list: null, reader: 3 }, null]) {
      prefs19.mailPaneWidths = v;
      strange.push(JSON.stringify((await invoke('mail:info', g1)).paneWidths));
    }
    check('1.8: valores estranhos no perfil viram o padrão no mail:info', JSON.stringify(strange) === JSON.stringify([nulls, nulls, nulls, nulls, nulls, '{"folders":180,"list":null}', nulls]), strange);
    const out = await width({ sender: wc19.w1, senderFrame: wc19.w1.mainFrame }, { list: 300 });
    // O fio no main.js (o applySetting daqui é uma cópia): grava pelo cleanPaneWidths e avisa as telas
    const mainText = fs.readFileSync(path.join(ROOT, 'src/main/main.js'), 'utf8');
    const told = /if \(\[([^\]]*)\]\.includes\(key\) && mail\) mail\.prefsChanged\(key\)/.exec(mainText);
    check('1.8: o applySetting do main.js limpa a largura e avisa as telas de e-mail', /case 'mailPaneWidths':\s*settings\.mailPaneWidths = cleanPaneWidths\(value\)/.test(mainText) && !!told && told[1].includes("'mailPaneWidths'") && told[1].includes("'mailFoldersCollapsed'"), told && told[1]);
    check('1.8: de uma tela que não é de e-mail não grava', (out === null || (out && out.ok === false)) && setCalls19.length === 3, { out, n: setCalls19.length });
  } finally {
    await Promise.race([pSvc.shutdown(), new Promise((r) => setTimeout(r, 4000))]);
    // os canais voltam a ser os do serviço de antes (o section 7 e o resto usam a mesma tabela capturada)
    handlers.clear();
    for (const [k, v] of handlersBefore) handlers.set(k, v);
  }
}

// ---------- 20. (1.7) esvaziar a Lixeira e o Spam ----------

async function emptyFixes() {
  console.log('== 20. esvaziar a Lixeira e o Spam (SCREEN.emptyFolder)');
  const code = (r) => (r && r.ok === false ? `${r.error.code}:${r.error.message}` : r && r.ok ? 'ok' : String(r));
  const posted = [];
  const BOX = '0123456789abcdef'; // a caixa (1.7, revisão W2): 16 hex, conferida pelo motor
  const reply = (method, params) => {
    if (method !== 'emptyFolder') return { ok: true, value: null };
    if (params.dryRun) return { ok: true, value: { kind: 'trash', messages: 1234, maxUid: 5000, uidValidity: '7', uidplus: true, canDelete: true, subfolders: 0 } };
    if (params.uidValidity === '8') return { ok: false, error: { code: 'canceled', message: 'A Lixeira mudou no servidor desde a confirmação. Confira e tente de novo.', detail: { host: 'segredo.exemplo.test' } } };
    return { ok: true, value: { kind: 'trash', deleted: 1000, remaining: 234, newer: 1, done: false } };
  };
  const realFork = electron.utilityProcess.fork;
  electron.utilityProcess.fork = () => {
    const proc = new EventEmitter();
    proc.stdout = null;
    proc.stderr = null;
    proc.postMessage = (msg) => {
      posted.push(JSON.parse(JSON.stringify(msg)));
      if (!msg || msg.type !== 'call') return;
      setImmediate(() => {
        proc.emit('message', { type: 'result', id: msg.id, ...reply(msg.method, msg.params || {}) });
        if (msg.method === 'shutdown') setImmediate(() => proc.emit('exit', 0));
      });
    };
    proc.kill = () => setImmediate(() => proc.emit('exit', 0));
    setImmediate(() => proc.emit('spawn'));
    return proc;
  };
  const handlersBefore = new Map(handlers);
  const eSvc = makeService(makeManager());
  eSvc.registerIpc(() => {});
  const calls = () => posted.filter((m) => m.type === 'call' && m.method === 'emptyFolder').map((m) => m.params);
  try {
    // O plano: só a pasta (o resto que a tela mandar fica de fora); a conta e o prazo são do main
    const t0 = Date.now();
    const plan = await callOf('emptyFolder', { folder: 'Trash', dryRun: true, expect: 5, maxUid: 5, uidValidity: '7', account: 'outra', deadline: 1 });
    const pp = calls().pop() || {};
    check('plano: vai ao motor só com a pasta e dryRun (conta do main, prazo de 60 s − 2 s; account/deadline da tela ignorados)', !!plan && plan.ok === true && plan.value.messages === 1234 && JSON.stringify(Object.keys(pp).sort()) === JSON.stringify(['account', 'deadline', 'dryRun', 'folder']) && pp.account === 'm1' && pp.folder === 'Trash' && pp.dryRun === true && Math.abs(pp.deadline - (t0 + 58000)) < 3000, { plan: code(plan), pp });
    // A fatia: exige expect inteiro (0 a 10 milhões), maxUid UID e uidValidity só de dígitos; senão invalid sem RPC
    const before = calls().length;
    const bad = {
      semPasta: await callOf('emptyFolder', { expect: 5, maxUid: 5, uidValidity: '7', box: BOX }),
      pastaVazia: await callOf('emptyFolder', { folder: '', expect: 5, maxUid: 5, uidValidity: '7', box: BOX }),
      pastaNumero: await callOf('emptyFolder', { folder: 7, dryRun: true }),
      dryRunTexto: await callOf('emptyFolder', { folder: 'Trash', dryRun: 'sim' }),
      semExpect: await callOf('emptyFolder', { folder: 'Trash', maxUid: 5, uidValidity: '7', box: BOX }),
      expectFracao: await callOf('emptyFolder', { folder: 'Trash', expect: 1.5, maxUid: 5, uidValidity: '7', box: BOX }),
      expectNegativo: await callOf('emptyFolder', { folder: 'Trash', expect: -1, maxUid: 5, uidValidity: '7', box: BOX }),
      expectGrande: await callOf('emptyFolder', { folder: 'Trash', expect: 10000001, maxUid: 5, uidValidity: '7', box: BOX }),
      expectTexto: await callOf('emptyFolder', { folder: 'Trash', expect: '5', maxUid: 5, uidValidity: '7', box: BOX }),
      maxUidZero: await callOf('emptyFolder', { folder: 'Trash', expect: 5, maxUid: 0, uidValidity: '7', box: BOX }),
      maxUidGrande: await callOf('emptyFolder', { folder: 'Trash', expect: 5, maxUid: 2 ** 32, uidValidity: '7', box: BOX }),
      maxUidTexto: await callOf('emptyFolder', { folder: 'Trash', expect: 5, maxUid: '5', uidValidity: '7', box: BOX }),
      semValidity: await callOf('emptyFolder', { folder: 'Trash', expect: 5, maxUid: 5, box: BOX }),
      validityNumero: await callOf('emptyFolder', { folder: 'Trash', expect: 5, maxUid: 5, uidValidity: 7, box: BOX }),
      validityLetra: await callOf('emptyFolder', { folder: 'Trash', expect: 5, maxUid: 5, uidValidity: '7a', box: BOX }),
      validityLonga: await callOf('emptyFolder', { folder: 'Trash', expect: 5, maxUid: 5, uidValidity: '1'.repeat(21), box: BOX }),
      semBox: await callOf('emptyFolder', { folder: 'Trash', expect: 5, maxUid: 5, uidValidity: '7' }),
      boxMaiusculo: await callOf('emptyFolder', { folder: 'Trash', expect: 5, maxUid: 5, uidValidity: '7', box: BOX.toUpperCase() }),
      boxCurto: await callOf('emptyFolder', { folder: 'Trash', expect: 5, maxUid: 5, uidValidity: '7', box: BOX.slice(1) }),
      boxLongo: await callOf('emptyFolder', { folder: 'Trash', expect: 5, maxUid: 5, uidValidity: '7', box: `${BOX}0` }),
      boxNumero: await callOf('emptyFolder', { folder: 'Trash', expect: 5, maxUid: 5, uidValidity: '7', box: 1234567890123456 }),
      boxNulo: await callOf('emptyFolder', { folder: 'Trash', expect: 5, maxUid: 5, uidValidity: '7', box: null }),
    };
    check('fatia sem escopo válido (ou pasta ruim, ou sem a caixa de 16 hex): invalid ("Pedido inválido.") e nada vai ao motor', Object.values(bad).every((r) => r && r.ok === false && r.error.code === 'invalid' && r.error.message === 'Pedido inválido.') && calls().length === before, Object.fromEntries(Object.entries(bad).map(([k, v]) => [k, code(v)])));
    const t1 = Date.now();
    const run = await callOf('emptyFolder', { folder: 'Trash', expect: 1234, maxUid: 5000, uidValidity: '7', box: BOX, dryRun: false, account: 'outra', deadline: Date.now() + 999999, extra: 'x' });
    const rp = calls().pop() || {};
    check('fatia válida: vai com folder, expect, maxUid, uidValidity e box (conta do main, prazo de 60 s − 2 s, nada mais da tela)', JSON.stringify(Object.keys(rp).sort()) === JSON.stringify(['account', 'box', 'deadline', 'expect', 'folder', 'maxUid', 'uidValidity']) && rp.account === 'm1' && rp.expect === 1234 && rp.maxUid === 5000 && rp.uidValidity === '7' && rp.box === BOX && Math.abs(rp.deadline - (t1 + 58000)) < 3000, rp);
    check('... e o resultado da fatia volta à tela como veio', !!run && run.ok === true && JSON.stringify(run.value) === JSON.stringify({ kind: 'trash', deleted: 1000, remaining: 234, newer: 1, done: false }), run);
    const zero = await callOf('emptyFolder', { folder: 'Trash', expect: 0, maxUid: 1, uidValidity: '0', box: BOX });
    check('expect 0 e UIDVALIDITY "0" são aceitos (o motor decide)', !!zero && zero.ok === true && calls().length === before + 2, code(zero));
    const canceled = await callOf('emptyFolder', { folder: 'Trash', expect: 1234, maxUid: 5000, uidValidity: '8', box: BOX });
    check("'canceled' do motor chega à tela com a frase e sem o detail", !!canceled && canceled.ok === false && canceled.error.code === 'canceled' && /^A Lixeira mudou/.test(canceled.error.message) && !('detail' in canceled.error) && !JSON.stringify(canceled).includes('segredo'), canceled);
    // De uma view que não é a tela de e-mail: nada vai ao motor
    const stranger = await invoke('mail:call', { sender: { isDestroyed: () => false, send: () => {} }, senderFrame: mainFrame }, 'emptyFolder', { folder: 'Trash', dryRun: true });
    check('de fora da tela de e-mail: recusado sem RPC', (stranger === null || (stranger && stranger.ok === false)) && calls().length === before + 3, { stranger: code(stranger) });
  } finally {
    await Promise.race([eSvc.shutdown(), new Promise((r) => setTimeout(r, 4000))]);
    electron.utilityProcess.fork = realFork;
    handlers.clear();
    for (const [k, v] of handlersBefore) handlers.set(k, v);
  }
}

// ---------- 21. (1.7) mover com o mapa: o "Desfazer" ----------

async function moveFixes() {
  console.log('== 21. mover com o mapa (SCREEN.move com uidValidity)');
  const code = (r) => (r && r.ok === false ? `${r.error.code}:${r.error.message}` : r && r.ok ? 'ok' : String(r));
  const posted = [];
  const MAP = [[1, 2], [3, 4], [5, 6]];
  const BOX = '0123456789abcdef'; // a caixa (1.7, revisão W2): vai junto com a uidValidity
  const reply = (method, params) => {
    if (method !== 'move') return { ok: true, value: null };
    if (params.uidValidity === '8') return { ok: false, error: { code: 'stale', message: 'Não dá mais para desfazer: a pasta mudou no servidor.', detail: { host: 'segredo.exemplo.test' } } };
    return { ok: true, value: { to: 'Archive', uidValidity: '7', map: MAP, box: BOX } };
  };
  const realFork = electron.utilityProcess.fork;
  electron.utilityProcess.fork = () => {
    const proc = new EventEmitter();
    proc.stdout = null;
    proc.stderr = null;
    proc.postMessage = (msg) => {
      posted.push(JSON.parse(JSON.stringify(msg)));
      if (!msg || msg.type !== 'call') return;
      setImmediate(() => {
        proc.emit('message', { type: 'result', id: msg.id, ...reply(msg.method, msg.params || {}) });
        if (msg.method === 'shutdown') setImmediate(() => proc.emit('exit', 0));
      });
    };
    proc.kill = () => setImmediate(() => proc.emit('exit', 0));
    setImmediate(() => proc.emit('spawn'));
    return proc;
  };
  const handlersBefore = new Map(handlers);
  const mSvc = makeService(makeManager());
  mSvc.registerIpc(() => {});
  const calls = () => posted.filter((m) => m.type === 'call' && m.method === 'move').map((m) => m.params);
  try {
    const t0 = Date.now();
    const ok = await callOf('move', { folder: 'Archive', uids: [2, 4, 6], to: { folder: 'INBOX' }, uidValidity: '7', box: BOX, account: 'outra', deadline: 1, extra: 'x' });
    const mp = calls().pop() || {};
    check('uidValidity de dígitos e a caixa: vão ao motor com folder, uids e to (conta do main, prazo de 30 s − 2 s, nada mais da tela)', JSON.stringify(Object.keys(mp).sort()) === JSON.stringify(['account', 'box', 'deadline', 'folder', 'to', 'uidValidity', 'uids']) && mp.box === BOX && mp.account === 'm1' && mp.folder === 'Archive' && JSON.stringify(mp.uids) === '[2,4,6]' && JSON.stringify(mp.to) === '{"folder":"INBOX"}' && mp.uidValidity === '7' && Math.abs(mp.deadline - (t0 + 28000)) < 3000, mp);
    check('... e o resultado { to, uidValidity, map, box } volta inteiro à tela', !!ok && ok.ok === true && JSON.stringify(ok.value) === JSON.stringify({ to: 'Archive', uidValidity: '7', map: MAP, box: BOX }), ok);
    const plain = await callOf('move', { folder: 'INBOX', uids: [1], to: 'archive' });
    const pp = calls().pop() || {};
    check('sem uidValidity: o pedido da 1.6.0 (sem a chave) e o mapa volta', !!plain && plain.ok === true && !('uidValidity' in pp) && JSON.stringify(Object.keys(pp).sort()) === JSON.stringify(['account', 'deadline', 'folder', 'to', 'uids']), { plain: code(plain), pp });
    const before = calls().length;
    const bad = {
      numero: await callOf('move', { folder: 'Archive', uids: [2], to: { folder: 'INBOX' }, uidValidity: 7, box: BOX }),
      nulo: await callOf('move', { folder: 'Archive', uids: [2], to: { folder: 'INBOX' }, uidValidity: null, box: BOX }),
      letra: await callOf('move', { folder: 'Archive', uids: [2], to: { folder: 'INBOX' }, uidValidity: '7a', box: BOX }),
      vazio: await callOf('move', { folder: 'Archive', uids: [2], to: { folder: 'INBOX' }, uidValidity: '', box: BOX }),
      longa: await callOf('move', { folder: 'Archive', uids: [2], to: { folder: 'INBOX' }, uidValidity: '1'.repeat(21), box: BOX }),
      negativo: await callOf('move', { folder: 'Archive', uids: [2], to: { folder: 'INBOX' }, uidValidity: '-7', box: BOX }),
      lista: await callOf('move', { folder: 'Archive', uids: [2], to: { folder: 'INBOX' }, uidValidity: ['7'], box: BOX }),
      uids501: await callOf('move', { folder: 'INBOX', uids: Array.from({ length: 501 }, (_, i) => i + 1), to: 'archive' }),
    };
    check('uidValidity número, null, com letra, vazia, com 21 dígitos, negativa ou lista (e 501 UIDs): invalid e nada vai ao motor', Object.values(bad).every((r) => r && r.ok === false && r.error.code === 'invalid') && calls().length === before, Object.fromEntries(Object.entries(bad).map(([k, v]) => [k, code(v)])));
    const twenty = await callOf('move', { folder: 'Archive', uids: [2], to: { folder: 'INBOX' }, uidValidity: '1'.repeat(20), box: BOX });
    check('20 dígitos passam (o motor confere com a pasta)', !!twenty && twenty.ok === true && calls().length === before + 1 && calls().pop().uidValidity === '1'.repeat(20), code(twenty));
    const stale = await callOf('move', { folder: 'Archive', uids: [2], to: { folder: 'INBOX' }, uidValidity: '8', box: BOX });
    check("'stale' do motor chega à tela com o código e a frase, sem o detail", !!stale && stale.ok === false && stale.error.code === 'stale' && stale.error.message === 'Não dá mais para desfazer: a pasta mudou no servidor.' && !('detail' in stale.error) && !JSON.stringify(stale).includes('segredo'), stale);
  } finally {
    await Promise.race([mSvc.shutdown(), new Promise((r) => setTimeout(r, 4000))]);
    electron.utilityProcess.fork = realFork;
    handlers.clear();
    for (const [k, v] of handlersBefore) handlers.set(k, v);
  }
}

// ---------- 22. (1.7) pedaço dos lotes da seleção ----------

async function batchChunkFixes() {
  console.log('== 22. pedaço dos lotes da seleção (batchChunk no mail:info, só no smoke)');
  const realFork = electron.utilityProcess.fork;
  electron.utilityProcess.fork = () => {
    const proc = new EventEmitter();
    proc.stdout = null;
    proc.stderr = null;
    proc.postMessage = (msg) => {
      if (!msg || msg.type !== 'call') return;
      setImmediate(() => {
        proc.emit('message', { type: 'result', id: msg.id, ok: true, value: null });
        if (msg.method === 'shutdown') setImmediate(() => proc.emit('exit', 0));
      });
    };
    proc.kill = () => setImmediate(() => proc.emit('exit', 0));
    setImmediate(() => proc.emit('spawn'));
    return proc;
  };
  const had = Object.prototype.hasOwnProperty.call(process.env, 'PALETTE_MAIL_BATCH_CHUNK');
  const saved = process.env.PALETTE_MAIL_BATCH_CHUNK;
  const handlersBefore = new Map(handlers);
  // Uma instância por valor: o pedaço é lido quando o serviço nasce
  const infoWith = async (value, isSmoke) => {
    if (value === undefined) delete process.env.PALETTE_MAIL_BATCH_CHUNK;
    else process.env.PALETTE_MAIL_BATCH_CHUNK = value;
    const s = createMailService({ app, store: { get: () => ({}) }, manager: makeManager(), notify: () => {}, showAccount: () => {}, logCall: (line) => logs.push(String(line)), getWin: () => null, isSmoke });
    s.registerIpc(() => {});
    try {
      const info = await invoke('mail:info', good());
      return info ? ('batchChunk' in info ? info.batchChunk : 'sem') : null;
    } finally {
      await Promise.race([s.shutdown(), new Promise((r) => setTimeout(r, 4000))]);
      handlers.clear();
      for (const [k, v] of handlersBefore) handlers.set(k, v);
    }
  };
  try {
    const okSmoke = { dois: await infoWith('2', true), quinhentos: await infoWith('500', true), um: await infoWith('1', true) };
    check("no smoke, PALETTE_MAIL_BATCH_CHUNK '2', '500' e '1' viram batchChunk 2, 500 e 1 no mail:info", okSmoke.dois === 2 && okSmoke.quinhentos === 500 && okSmoke.um === 1, okSmoke);
    const badSmoke = {};
    for (const v of ['0', '501', '2.5', 'abc', '', ' 2', '0002', '-2', undefined]) badSmoke[v === undefined ? 'sem variável' : JSON.stringify(v)] = await infoWith(v, true);
    check("no smoke, '0', '501', '2.5', 'abc', '', ' 2', '0002', '-2' e sem a variável: o mail:info não traz batchChunk", Object.values(badSmoke).every((x) => x === 'sem'), badSmoke);
    const off = await infoWith('2', false);
    check("fora do smoke, PALETTE_MAIL_BATCH_CHUNK='2' é ignorado (o mail:info não traz batchChunk)", off === 'sem', off);
    // E8c: o smoke conta os pedidos da tela ao motor (screenTrace: só o método e quantas UIDs); fora do smoke, nada
    const traceWith = async (isSmoke) => {
      const s = createMailService({ app, store: { get: () => ({}) }, manager: makeManager(), notify: () => {}, showAccount: () => {}, logCall: (line) => logs.push(String(line)), getWin: () => null, isSmoke });
      s.registerIpc(() => {});
      try {
        await invoke('mail:call', good(), 'move', { folder: 'INBOX', uids: [3, 2, 1], to: 'archive' });
        await invoke('mail:call', good(), 'move', { folder: 'INBOX', uids: 'x', to: 'archive' }); // recusado: não conta
        await invoke('mail:call', good(), 'setFoldersCollapsed', { on: true }); // local: não vai ao motor
        return Array.isArray(s.screenTrace) ? s.screenTrace.map((t) => ({ ...t })) : null;
      } finally {
        await Promise.race([s.shutdown(), new Promise((r) => setTimeout(r, 4000))]);
        handlers.clear();
        for (const [k, v] of handlersBefore) handlers.set(k, v);
      }
    };
    const inSmoke = await traceWith(true);
    const outSmoke = await traceWith(false);
    check('screenTrace (smoke): o move válido entra só com método e contagem ({ method: move, uids: 3, at }); recusado e local não entram; fora do smoke fica vazio', !!inSmoke && inSmoke.length === 1 && inSmoke[0].method === 'move' && inSmoke[0].uids === 3 && Object.keys(inSmoke[0]).sort().join() === 'at,method,uids' && Array.isArray(outSmoke) && outSmoke.length === 0, { inSmoke, outSmoke });
  } finally {
    if (had) process.env.PALETTE_MAIL_BATCH_CHUNK = saved;
    else delete process.env.PALETTE_MAIL_BATCH_CHUNK;
    electron.utilityProcess.fork = realFork;
  }
}

// ---------- 23. (1.7, revisão W2) a caixa, o apagar de vez com UIDVALIDITY e a contagem da fatia ----------

async function boxFixes() {
  console.log('== 23. a caixa (box) no mover, no apagar de vez e no esvaziar; detail.deleted limpo; box no mail:info e no evento account');
  const code = (r) => (r && r.ok === false ? `${r.error.code}:${r.error.message}` : r && r.ok ? 'ok' : String(r));
  const BOX = '0123456789abcdef';
  const posted = [];
  const detailOf = { 3000: 3000, texto: '3000', fracao: 2.5, zero: 0, negativo: -3, grande: 10000001 };
  const reply = (method, params) => {
    if (method === 'deleteForever' && params.uidValidity === '8') return { ok: false, error: { code: 'stale', message: 'A pasta mudou no servidor desde que a lista foi carregada.', detail: { host: 'segredo.exemplo.test' } } };
    if (method === 'emptyFolder' && !params.dryRun) {
      const key = Object.keys(detailOf).find((k) => String(params.expect) === String(1000 + Object.keys(detailOf).indexOf(k)));
      if (key) return { ok: false, error: { code: 'offline', message: 'A conexão com o servidor caiu. Tente de novo.', detail: { deleted: detailOf[key], host: 'segredo.exemplo.test', uids: [1, 2, 3] } } };
    }
    return { ok: true, value: method === 'move' ? { to: 'INBOX', uidValidity: '7', map: [[2, 9]], box: BOX } : true };
  };
  const realFork = electron.utilityProcess.fork;
  const procs = [];
  electron.utilityProcess.fork = () => {
    const proc = new EventEmitter();
    procs.push(proc);
    proc.stdout = null;
    proc.stderr = null;
    proc.postMessage = (msg) => {
      posted.push(JSON.parse(JSON.stringify(msg)));
      if (!msg || msg.type !== 'call') return;
      setImmediate(() => {
        proc.emit('message', { type: 'result', id: msg.id, ...reply(msg.method, msg.params || {}) });
        if (msg.method === 'shutdown') setImmediate(() => proc.emit('exit', 0));
      });
    };
    proc.kill = () => setImmediate(() => proc.emit('exit', 0));
    setImmediate(() => proc.emit('spawn'));
    return proc;
  };
  const handlersBefore = new Map(handlers);
  const bManager = makeManager();
  const bSvc = makeService(bManager);
  bSvc.registerIpc(() => {});
  const calls = (method) => posted.filter((m) => m.type === 'call' && m.method === method).map((m) => m.params);
  const keys = (o) => JSON.stringify(Object.keys(o || {}).sort());
  try {
    // Mover: a caixa vai junto da uidValidity; só a caixa também passa; uidValidity sem caixa não
    const mv = await callOf('move', { folder: 'Archive', uids: [9], to: { folder: 'INBOX' }, uidValidity: '7', box: BOX });
    const mp = calls('move').pop() || {};
    check('mover com uidValidity e box: os dois vão ao motor e o box do resultado volta à tela', !!mv && mv.ok === true && mv.value.box === BOX && keys(mp) === keys({ account: 1, box: 1, deadline: 1, folder: 1, to: 1, uidValidity: 1, uids: 1 }) && mp.box === BOX && mp.uidValidity === '7', { mv: code(mv), mp });
    const onlyBox = await callOf('move', { folder: 'Archive', uids: [9], to: { folder: 'INBOX' }, box: BOX });
    const op = calls('move').pop() || {};
    check('mover só com box: vai (o motor confere a caixa) sem uidValidity', !!onlyBox && onlyBox.ok === true && op.box === BOX && !('uidValidity' in op), { onlyBox: code(onlyBox), op });
    let before = posted.length;
    const badMove = {
      semBox: await callOf('move', { folder: 'Archive', uids: [9], to: { folder: 'INBOX' }, uidValidity: '7' }),
      boxMaiusculo: await callOf('move', { folder: 'Archive', uids: [9], to: { folder: 'INBOX' }, uidValidity: '7', box: BOX.toUpperCase() }),
      box15: await callOf('move', { folder: 'Archive', uids: [9], to: { folder: 'INBOX' }, uidValidity: '7', box: BOX.slice(1) }),
      box17: await callOf('move', { folder: 'Archive', uids: [9], to: { folder: 'INBOX' }, uidValidity: '7', box: `${BOX}a` }),
      boxNumero: await callOf('move', { folder: 'Archive', uids: [9], to: { folder: 'INBOX' }, uidValidity: '7', box: 1234567890123456 }),
      boxNulo: await callOf('move', { folder: 'Archive', uids: [9], to: { folder: 'INBOX' }, uidValidity: '7', box: null }),
      boxLetraG: await callOf('move', { folder: 'Archive', uids: [9], to: { folder: 'INBOX' }, box: 'g'.repeat(16) }),
    };
    check('mover: uidValidity sem box e box malformado (maiúsculas, 15, 17, número, null, fora do hex) = invalid sem RPC', Object.values(badMove).every((r) => r && r.ok === false && r.error.code === 'invalid') && posted.length === before, Object.fromEntries(Object.entries(badMove).map(([k, v]) => [k, code(v)])));
    // Apagar de vez (seg-2): o mesmo par; sem os dois, o pedido da 1.6.0
    const del = await callOf('deleteForever', { folder: 'Trash', uids: [1, 2], uidValidity: '7', box: BOX, account: 'outra', extra: 'x' });
    const dp = calls('deleteForever').pop() || {};
    check('apagar de vez com uidValidity e box: vão ao motor com folder e uids (conta do main, nada mais da tela)', !!del && del.ok === true && keys(dp) === keys({ account: 1, box: 1, deadline: 1, folder: 1, uidValidity: 1, uids: 1 }) && dp.account === 'm1' && dp.uidValidity === '7' && dp.box === BOX && JSON.stringify(dp.uids) === '[1,2]', { del: code(del), dp });
    const plainDel = await callOf('deleteForever', { folder: 'Trash', uids: [3] });
    const pd = calls('deleteForever').pop() || {};
    check('apagar de vez sem os dois: o pedido da 1.6.0 (sem as chaves)', !!plainDel && plainDel.ok === true && keys(pd) === keys({ account: 1, deadline: 1, folder: 1, uids: 1 }), { plainDel: code(plainDel), pd });
    before = posted.length;
    const badDel = {
      semBox: await callOf('deleteForever', { folder: 'Trash', uids: [1], uidValidity: '7' }),
      validityNumero: await callOf('deleteForever', { folder: 'Trash', uids: [1], uidValidity: 7, box: BOX }),
      validityLetra: await callOf('deleteForever', { folder: 'Trash', uids: [1], uidValidity: '7a', box: BOX }),
      validityNula: await callOf('deleteForever', { folder: 'Trash', uids: [1], uidValidity: null, box: BOX }),
      validity21: await callOf('deleteForever', { folder: 'Trash', uids: [1], uidValidity: '1'.repeat(21), box: BOX }),
      boxMaiusculo: await callOf('deleteForever', { folder: 'Trash', uids: [1], uidValidity: '7', box: BOX.toUpperCase() }),
      boxCurto: await callOf('deleteForever', { folder: 'Trash', uids: [1], uidValidity: '7', box: BOX.slice(2) }),
    };
    check('apagar de vez: uidValidity sem box, uidValidity número/letra/null/21 dígitos e box malformado = invalid sem RPC', Object.values(badDel).every((r) => r && r.ok === false && r.error.code === 'invalid') && posted.length === before, Object.fromEntries(Object.entries(badDel).map(([k, v]) => [k, code(v)])));
    const stale = await callOf('deleteForever', { folder: 'Trash', uids: [1], uidValidity: '8', box: BOX });
    check("'stale' do apagar de vez chega à tela com o código e a frase, sem o detail", !!stale && stale.ok === false && stale.error.code === 'stale' && stale.error.message === 'A pasta mudou no servidor desde que a lista foi carregada.' && !('detail' in stale.error) && !JSON.stringify(stale).includes('segredo'), stale);
    // tela-2: o erro da fatia leva só detail.deleted (inteiro de 1 a 10 milhões) como error.deleted
    const got = {};
    for (const [i, k] of Object.keys(detailOf).entries()) {
      const r = await callOf('emptyFolder', { folder: 'Trash', expect: 1000 + i, maxUid: 5000, uidValidity: '7', box: BOX });
      got[k] = r && r.ok === false ? { code: r.error.code, deleted: r.error.deleted, keys: Object.keys(r.error).sort().join() } : code(r);
    }
    check('erro da fatia com detail.deleted 3000: a tela recebe error.deleted 3000 e só code/message/deleted (nem host nem uids)', got[3000].code === 'offline' && got[3000].deleted === 3000 && got[3000].keys === 'code,deleted,message', got[3000]);
    check("detail.deleted '3000', 2.5, 0, −3 e 10 000 001: a tela não recebe deleted", ['texto', 'fracao', 'zero', 'negativo', 'grande'].every((k) => got[k] && got[k].code === 'offline' && got[k].deleted === undefined && got[k].keys === 'code,message'), got);
    check('... e nada do resto do detail chega', !JSON.stringify(got).includes('segredo'), got);
    // A caixa no mail:info (a fórmula do motor) e no evento 'account' quando o servidor muda
    const formula = (imap) => crypto.createHash('sha256').update(`${String(imap.host).trim().toLowerCase()}|${Number(imap.port)}|${String(imap.user).trim()}`).digest('hex').slice(0, 16);
    const info = await invoke('mail:info', good());
    const acc = bManager.find('m1');
    check('mail:info traz box = sha256(host|porta|usuário) da conta (16 hex)', !!info && info.box === formula(acc.mail.imap) && /^[0-9a-f]{16}$/.test(info.box), { box: info && info.box, want: formula(acc.mail.imap) });
    const sentMark = sent.length;
    bManager.updateMail('m1', { displayName: 'Outro Nome' });
    await bSvc.onAccountUpdated('m1', { identity: true });
    const sameBox = sent.slice(sentMark).filter(([name]) => name === 'account').pop();
    check("só o nome do remetente: o evento 'account' vem com a mesma caixa", !!sameBox && sameBox[1].box === info.box, sameBox && sameBox[1].box);
    const mark2 = sent.length;
    bManager.updateMail('m1', { imap: { ...acc.mail.imap, port: 10 } });
    await bSvc.onAccountUpdated('m1', { mail: true });
    const changed = sent.slice(mark2).filter(([name]) => name === 'account').pop();
    check("servidor editado (porta): o evento 'account' vai à tela com a caixa nova (sem o estado da conexão)", !!changed && changed[1].box === formula({ ...acc.mail.imap, port: 10 }) && changed[1].box !== info.box && !('state' in changed[1]), changed && { box: changed[1].box, state: 'state' in changed[1] });
    const mark3 = sent.length;
    bManager.updateMail('m1', { imap: { ...acc.mail.imap, port: 10, host: 'IMAP.Exemplo.TEST', user: 'outra' } });
    await bSvc.onAccountUpdated('m1', { mail: true });
    const userChanged = sent.slice(mark3).filter(([name]) => name === 'account').pop();
    // A fórmula é copiada entre os processos (main e motor): as duas têm de dar o mesmo para a mesma config
    const { boxKey } = require(path.join(ROOT, 'src', 'mail', 'engine.js'));
    const sameAsEngine = [];
    for (const imap of [{ host: '127.0.0.1', port: 9, user: 'eu' }, { host: ' IMAP.Exemplo.TEST ', port: 993, user: ' Ana ' }, { host: 'imap.exemplo.test', port: 993, user: '' }, { host: 'imap.exemplo.test', port: 993, user: null }]) {
      bManager.updateMail('m1', { imap: { ...acc.mail.imap, ...imap } });
      const i2 = await invoke('mail:info', good());
      sameAsEngine.push({ main: i2 && i2.box, engine: typeof boxKey === 'function' ? boxKey(JSON.parse(JSON.stringify(bManager.find('m1').mail))) : null });
    }
    check('a caixa do main é a do boxKey do motor (host com espaços e maiúsculas, usuário vazio ou null = o e-mail)', sameAsEngine.every((x) => typeof x.main === 'string' && x.main === x.engine) && new Set(sameAsEngine.map((x) => x.main)).size === 3, sameAsEngine);
    // O clique numa notificação de antes da troca de caixa (1.7.1): só a Entrada; sem troca, a mensagem
    const clicks = [];
    const nManager = makeManager();
    const nSvc = createMailService({ app, store: { get: () => ({}) }, manager: nManager, notify: (title, body, onClick) => { clicks.push(onClick); return { close: () => {} }; }, showAccount: () => {}, logCall: (line) => logs.push(String(line)), getWin: () => null, isSmoke: true });
    const forkMark = procs.length;
    handlers.clear();
    nSvc.registerIpc(() => {});
    await callOf('folders', {}); // sobe o motor falso dela
    const nProc = procs[forkMark];
    const news = (uid) => nProc.emit('message', { type: 'event', account: 'm1', name: 'new', data: { messages: [{ uid, from: { name: 'Ana', address: 'ana@exemplo.test' }, subject: 'Oi' }] } });
    const opened = (fn) => {
      const from = sent.length;
      fn();
      return JSON.stringify(sent.slice(from).filter(([name]) => name === 'open').map(([, data]) => data));
    };
    news(812);
    await new Promise((res) => setTimeout(res, 50));
    const same = clicks.length === 1 ? opened(clicks[0]) : null;
    nManager.updateMail('m1', { displayName: 'Só o nome' });
    const named = clicks.length === 1 ? opened(clicks[0]) : null;
    nManager.updateMail('m1', { imap: { ...nManager.find('m1').mail.imap, user: 'outra' } });
    const other = clicks.length === 1 ? opened(clicks[0]) : null;
    await Promise.race([nSvc.shutdown(), new Promise((res) => setTimeout(res, 4000))]);
    check('clique na notificação de e-mail novo: abre a mensagem; com a conta já em outra caixa, só a Entrada (a mesma UID é outra mensagem)', same === '[{"folder":"INBOX","uid":812}]' && named === same && other === '[{"folder":"INBOX"}]', { n: clicks.length, same, named, other });
    check('host e usuário editados: outra caixa, com o host em minúsculas (a mesma conta do motor)', !!userChanged && userChanged[1].box === formula({ host: 'imap.exemplo.test', port: 10, user: 'outra' }) && !!changed && userChanged[1].box !== changed[1].box, userChanged && userChanged[1].box);
  } finally {
    await Promise.race([bSvc.shutdown(), new Promise((r) => setTimeout(r, 4000))]);
    electron.utilityProcess.fork = realFork;
    handlers.clear();
    for (const [k, v] of handlersBefore) handlers.set(k, v);
  }
}

// ---------- 24. (1.7, revisão W3) o apagar pasta preso à caixa ----------

async function folderBoxFixes() {
  console.log('== 24. apagar pasta: o plano só com a pasta; a execução exige subpastas e a caixa (formato) antes do motor');
  const code = (r) => (r && r.ok === false ? `${r.error.code}:${r.error.message}` : r && r.ok ? 'ok' : String(r));
  const BOX = '0123456789abcdef';
  const posted = [];
  const reply = (method, params) => {
    if (method === 'deleteFolder' && params.dryRun) return { ok: true, value: { mode: 'trash', messages: 3, subfolders: 2, box: BOX } };
    if (method === 'deleteFolder' && params.box !== BOX) return { ok: false, error: { code: 'canceled', message: 'A conta mudou desde a confirmação.', detail: { host: 'segredo.exemplo.test' } } };
    if (method === 'deleteFolder') return { ok: true, value: { mode: 'trash', messages: 3, subfolders: 2, moved: [{ from: 'Clientes', to: null }] } };
    return { ok: true, value: null };
  };
  const realFork = electron.utilityProcess.fork;
  electron.utilityProcess.fork = () => {
    const proc = new EventEmitter();
    proc.stdout = null;
    proc.stderr = null;
    proc.postMessage = (msg) => {
      posted.push(JSON.parse(JSON.stringify(msg)));
      if (!msg || msg.type !== 'call') return;
      setImmediate(() => {
        proc.emit('message', { type: 'result', id: msg.id, ...reply(msg.method, msg.params || {}) });
        if (msg.method === 'shutdown') setImmediate(() => proc.emit('exit', 0));
      });
    };
    proc.kill = () => setImmediate(() => proc.emit('exit', 0));
    setImmediate(() => proc.emit('spawn'));
    return proc;
  };
  const handlersBefore = new Map(handlers);
  const fManager = makeManager();
  const fSvc = makeService(fManager);
  fSvc.registerIpc(() => {});
  const calls = () => posted.filter((m) => m.type === 'call' && m.method === 'deleteFolder').map((m) => m.params);
  const keys = (o) => JSON.stringify(Object.keys(o || {}).sort());
  try {
    // O plano: só { folder, dryRun } vai ao motor, mesmo com o resto do pedido de execução junto
    const plan = await callOf('deleteFolder', { folder: 'Clientes', dryRun: true, expect: 3, mode: 'trash', subfolders: 2, box: BOX, account: 'outra' });
    const pp = calls().pop() || {};
    check('o plano vai só com { folder, dryRun } (expect, modo, subpastas e caixa da tela ficam de fora) e volta com a caixa', !!plan && plan.ok === true && plan.value.box === BOX && plan.value.subfolders === 2 && keys(pp) === keys({ account: 1, deadline: 1, dryRun: 1, folder: 1 }) && pp.account === 'm1', { plan: code(plan), pp });
    // A execução: expect, modo, subpastas e caixa, nada mais
    const run = await callOf('deleteFolder', { folder: 'Clientes', expect: 3, mode: 'trash', subfolders: 2, box: BOX, account: 'outra', extra: 'x' });
    const rp = calls().pop() || {};
    check('a execução leva expect, modo, subpastas e a caixa (conta do main, nada mais da tela)', !!run && run.ok === true && keys(rp) === keys({ account: 1, box: 1, deadline: 1, expect: 1, folder: 1, mode: 1, subfolders: 1 }) && rp.account === 'm1' && rp.subfolders === 2 && rp.box === BOX && rp.expect === 3 && rp.mode === 'trash', { run: code(run), rp });
    const zero = await callOf('deleteFolder', { folder: 'Vazia', expect: 0, mode: 'forever', subfolders: 0, box: BOX });
    check('subpastas 0 e expect 0 passam', !!zero && zero.ok === true && (calls().pop() || {}).subfolders === 0, code(zero));
    const before = posted.length;
    const ex = (extra) => callOf('deleteFolder', { folder: 'Clientes', expect: 3, mode: 'trash', subfolders: 2, box: BOX, ...extra });
    const bad = {
      semBox: await callOf('deleteFolder', { folder: 'Clientes', expect: 3, mode: 'trash', subfolders: 2 }),
      boxMaiusculo: await ex({ box: BOX.toUpperCase() }),
      box15: await ex({ box: BOX.slice(1) }),
      box17: await ex({ box: `${BOX}a` }),
      boxNumero: await ex({ box: 1234567890123456 }),
      boxNulo: await ex({ box: null }),
      semSubpastas: await callOf('deleteFolder', { folder: 'Clientes', expect: 3, mode: 'trash', box: BOX }),
      subpastasTexto: await ex({ subfolders: '2' }),
      subpastasFracao: await ex({ subfolders: 1.5 }),
      subpastasNegativa: await ex({ subfolders: -1 }),
      subpastasGrande: await ex({ subfolders: 10000001 }),
      subpastasNula: await ex({ subfolders: null }),
    };
    check('execução sem caixa, caixa malformada (maiúsculas, 15, 17, número, null), sem subpastas ou fora do formato (texto, fração, negativa, > 10 milhões, null) = invalid sem RPC', Object.values(bad).every((r) => r && r.ok === false && r.error.code === 'invalid') && posted.length === before, Object.fromEntries(Object.entries(bad).map(([k, v]) => [k, code(v)])));
    const other = await ex({ box: 'f'.repeat(16) });
    check("'canceled' do motor (outra caixa) chega à tela com a frase, sem o detail", !!other && other.ok === false && other.error.code === 'canceled' && other.error.message === 'A conta mudou desde a confirmação.' && !('detail' in other.error) && !JSON.stringify(other).includes('segredo'), other);
  } finally {
    await Promise.race([fSvc.shutdown(), new Promise((r) => setTimeout(r, 4000))]);
    electron.utilityProcess.fork = realFork;
    handlers.clear();
    for (const [k, v] of handlersBefore) handlers.set(k, v);
  }
}

// ---------- 25. (1.9) arquivos arrastados para a tela ----------

async function droppedFilesPart() {
  console.log('== 25. arquivos arrastados: tokens, o que fica de fora, os sem caminho em mail-tmp e a janela para a frente');
  const posted = [];
  const realFork = electron.utilityProcess.fork;
  electron.utilityProcess.fork = () => {
    const proc = new EventEmitter();
    proc.stdout = null;
    proc.stderr = null;
    proc.postMessage = (msg) => {
      posted.push(JSON.parse(JSON.stringify(msg)));
      if (!msg || msg.type !== 'call') return;
      const sentOk = { messageId: '<x@exemplo.test>', savedToSent: null, sentSaved: false, accepted: ['ana@exemplo.test'], rejected: [], signature: 'none' };
      setImmediate(() => {
        proc.emit('message', { type: 'result', id: msg.id, ok: true, value: msg.method === 'send' ? sentOk : null });
        if (msg.method === 'shutdown') setImmediate(() => proc.emit('exit', 0));
      });
    };
    proc.kill = () => setImmediate(() => proc.emit('exit', 0));
    setImmediate(() => proc.emit('spawn'));
    return proc;
  };
  const handlersBefore = new Map(handlers);
  const mgr = makeManager();
  mgr.accounts.push({ ...mgr.accounts[0], id: 'm2', name: 'Outra', mail: { ...mgr.accounts[0].mail, email: 'outra@exemplo.test' } });
  const raised = [];
  mgr.focusActive = () => raised.push('foco');
  const dSvc = createMailService({
    app,
    store: { get: () => ({}), flush: () => {} },
    manager: mgr,
    notify: () => {},
    showAccount: () => {},
    logCall: (line) => logs.push(String(line)),
    getWin: () => null,
    raiseWindow: () => raised.push('janela'),
    isSmoke: true,
  });
  dSvc.registerIpc(() => {});
  // O perfil do teste já fica na pasta temporária do sistema: a "temporária" daqui é outra
  const systemTemp = app.getPath('temp');
  const fakeTemp = path.join(PROFILE, 'temporaria');
  fs.mkdirSync(fakeTemp, { recursive: true });
  app.setPath('temp', fakeTemp);
  const tmp = path.join(PROFILE, 'mail-tmp');
  const kept = () => (fs.existsSync(tmp) ? fs.readdirSync(tmp) : []);
  const dir = path.join(PROFILE, 'soltos');
  fs.mkdirSync(path.join(dir, 'Fotos da viagem'), { recursive: true });
  const file = (name, size = 12) => {
    const f = path.join(dir, name);
    fs.writeFileSync(f, Buffer.alloc(size, 7));
    return f;
  };
  const drop = (list, opts = { focus: false, extra: 0 }, event = good()) => invoke('mail:drop-files', event, list, opts);
  const send25 = (tokens) => callOf('send', { message: { to: [{ name: '', address: 'ana@exemplo.test' }], cc: [], bcc: [], subject: 'Oi', text: 'Oi', inReplyTo: null, references: [], attachments: tokens.map((token) => ({ token })), forward: null, replyTo: null } });
  const lastSend = () => posted.filter((m) => m.type === 'call' && m.method === 'send').map((m) => m.params.message).pop();
  const settleTmp = async (n) => {
    for (let i = 0; i < 40 && kept().length !== n; i++) await new Promise((r) => setTimeout(r, 25));
    return kept().length === n;
  };
  try {
    const logAt = logs.length;
    // Do disco: token, nome e tamanho; nada de caminho para a tela; o motor recebe o caminho no envio
    const pdf = file('relatório final.pdf', 2048);
    const r1 = await drop([{ path: pdf }, { path: path.join(dir, 'Fotos da viagem') }, { path: path.join(dir, 'sumiu.txt') }]);
    check('arquivo do disco: token, nome e tamanho, sem o caminho; pasta e arquivo que sumiu ficam de fora com o nome', !!r1 && r1.files.length === 1 && /^[0-9a-f-]{36}$/.test(r1.files[0].token) && r1.files[0].name === 'relatório final.pdf' && r1.files[0].size === 2048 && r1.folders.join() === 'Fotos da viagem' && r1.failed.join() === 'sumiu.txt' && r1.large.length === 0 && r1.extra === 0 && !JSON.stringify(r1).includes(PROFILE), r1);
    check('com o editor aberto (focus false) a janela não vem para a frente', raised.length === 0, raised);
    const s1 = await send25([r1.files[0].token]);
    const m1 = lastSend();
    check('o envio leva o arquivo do disco pelo caminho; o token vale uma vez', !!s1 && s1.ok === true && m1.attachments.length === 1 && m1.attachments[0].path === pdf && m1.attachments[0].filename === 'relatório final.pdf' && (await send25([r1.files[0].token])).ok === false && fs.existsSync(pdf), { ok: s1 && s1.ok, att: m1 && m1.attachments.length });
    if (process.platform !== 'win32' && process.getuid() !== 0) {
      const locked = file('fechado.txt');
      fs.chmodSync(locked, 0o000);
      const r = await drop([{ path: locked }]);
      fs.chmodSync(locked, 0o600);
      check('arquivo sem permissão de leitura: fica de fora já ao soltar (não só no envio)', r.files.length === 0 && r.failed.join() === 'fechado.txt', r);
    }
    // Pedido torto: ignorado
    const odd = await drop([{ path: 'relativo.txt' }, { path: `${pdf}\0.txt` }, { path: 42 }, { path: `/${'a'.repeat(5000)}` }, 'texto', null, [], { path: '' }, { name: 'sem nada.txt' }]);
    check('caminho relativo, com NUL, número, longo demais ou item que não é objeto: ignorado', odd.files.length === 0 && odd.folders.length === 0 && odd.failed.join() === 'sem nada.txt', odd);
    const shapes = [await drop('x'), await drop(null), await drop([], null), await drop([{ path: pdf }], 'x')];
    check('lista ou opções fora do formato: nada quebra', shapes.slice(0, 3).every((r) => r && r.files.length === 0) && shapes[3].files.length === 1 && raised.length === 0);
    // Sem arquivo por trás: bytes numa pasta só dele em mail-tmp
    const before = kept().length;
    const png = new Uint8Array([137, 80, 78, 71, 1, 2, 3]);
    const r2 = await drop([{ name: '../../fora/im:agem\u202egnp.png', bytes: png }, { name: '.oculto', bytes: new Uint8Array(3) }], { focus: true });
    const dirs = kept();
    const all = dirs.flatMap((d) => fs.readdirSync(path.join(tmp, d)).map((n) => path.join(tmp, d, n)));
    const modes = all.map((f) => [(fs.statSync(f).mode & 0o777).toString(8), (fs.statSync(path.dirname(f)).mode & 0o777).toString(8)].join());
    check('sem caminho: os bytes vão para uma pasta 0700 só do arquivo em mail-tmp, 0600, com o nome limpo', r2.files.length === 2 && dirs.length === before + 2 && all.every((f) => path.dirname(path.dirname(f)) === tmp) && (process.platform === 'win32' || modes.every((x) => x === '600,700')) && r2.files[0].name === '.._.._fora_im_agemgnp.png' && r2.files[1].name === '.oculto' && all.some((f) => path.basename(f) === '_.oculto') && all.some((f) => fs.readFileSync(f).equals(Buffer.from(png))), { files: r2.files.map((f) => f.name), modes });
    check('sem editor (focus true) e com algo anexado: a janela vem para a frente e o teclado vai para a conta', raised.join() === 'janela,foco', raised);
    const s2 = await send25(r2.files.map((f) => f.token));
    check('depois do envio os temporários saem', s2.ok === true && lastSend().attachments.length === 2 && (await settleTmp(before)), kept());
    raised.length = 0;
    await drop([{ path: path.join(dir, 'Fotos da viagem') }], { focus: true });
    check('nada anexado: a janela fica onde está', raised.length === 0, raised);
    // Limites: 25 MB somados nos sem caminho, 50 arquivos
    const big = new Uint8Array(15 * 1024 * 1024);
    const r3 = await drop([{ name: 'a.bin', bytes: big }, { name: 'b.bin', bytes: big }, { name: 'c.bin', bytes: new Uint8Array(1) }, { name: 'd.bin', large: true }]);
    check('sem caminho, acima de 25 MB somados: o que passa fica de fora', r3.files.map((f) => f.name).join() === 'a.bin,c.bin' && r3.large.join() === 'b.bin,d.bin', { files: r3.files.map((f) => f.name), large: r3.large });
    const many = Array.from({ length: 60 }, (_, i) => ({ path: file(`n${i}.txt`) }));
    const r4 = await drop(many, { focus: false, extra: 7 });
    check('mais de 50: os 50 primeiros, o resto na contagem (com o que o preload já cortou)', r4.files.length === 50 && r4.files[49].name === 'n49.txt' && r4.extra === 17, { n: r4.files.length, extra: r4.extra });
    // Na pasta temporária do sistema (miniatura da captura de tela, .zip aberto): copiado já, porque o original some
    const shotFile = path.join(fakeTemp, 'Captura 1.png');
    fs.writeFileSync(shotFile, Buffer.from('captura'));
    const tmpAt = kept().length;
    const r6 = await drop([{ path: shotFile, name: 'Captura de Tela.png' }, { path: pdf, name: 'Boleto.pdf' }]);
    fs.rmSync(shotFile);
    const s6 = r6.files.length === 2 ? await send25([r6.files[0].token]) : null;
    const sentShot = (lastSend().attachments || [])[0] || {};
    check('da pasta temporária do sistema: copiado na hora (o original pode sumir), com o nome do File; o resto é lido no lugar', r6.files.map((f) => f.name).join() === 'Captura de Tela.png,Boleto.pdf' && !!s6 && s6.ok === true && path.dirname(path.dirname(sentShot.path || '')) === tmp && sentShot.filename === 'Captura de Tela.png' && (await settleTmp(tmpAt)), { r6, s6: s6 && s6.ok, sentShot: sentShot.filename });
    // Dois de 15 MB da pasta temporária: cada um é copiado (a soma passa de 25 MB, e a pessoa tira um dos dois)
    const huge = ['a.bin', 'b.bin'].map((n) => path.join(fakeTemp, n));
    for (const f of huge) { fs.writeFileSync(f, ''); fs.truncateSync(f, 15 * 1024 * 1024); }
    const hugeAt = kept().length;
    const r7 = await drop([...huge.map((p) => ({ path: p, name: path.basename(p) })), { name: 'da pagina.png', bytes: new Uint8Array(300) }]);
    for (const f of huge) fs.rmSync(f);
    const s7 = r7.files.length === 3 ? await send25([r7.files[1].token]) : null;
    check('dois de 15 MB da pasta temporária e uma imagem da página: os três copiados; o segundo sai com o original já apagado', r7.files.length === 3 && r7.large.length === 0 && (await settleTmp(hugeAt + 2)) && !!s7 && s7.ok === true && path.dirname(path.dirname(((lastSend().attachments || [])[0] || {}).path || '')) === tmp, { r7: { files: r7.files.length, large: r7.large }, kept: kept().length - hugeAt, s7: s7 && s7.ok });
    // O rascunho fica aberto por mais de um dia: o que só existe na cópia não vence; o que está no disco é escolhido de novo
    fs.writeFileSync(shotFile, Buffer.from('captura'));
    const r8 = await drop([{ path: shotFile, name: 'Captura.png' }, { name: 'web.png', bytes: new Uint8Array(40) }, { path: pdf }]);
    fs.rmSync(shotFile);
    const realNow = Date.now;
    Date.now = () => realNow() + 25 * 60 * 60 * 1000;
    let s8 = [];
    try {
      for (const f of r8.files) s8.push(await send25([f.token]));
    } finally {
      Date.now = realNow;
    }
    check('25 h depois: a cópia da captura e a imagem da página ainda saem; o arquivo do disco expirou', s8.length === 3 && s8[0].ok === true && s8[1].ok === true && s8[2].ok === false && /expirou/.test((s8[2].error || {}).message || ''), s8.map((x) => x.ok || (x.error || {}).message));
    // Demorou para ler, ou a pessoa já trocou de conta: a janela não vem
    const realStat = fs.promises.stat;
    fs.promises.stat = async (...a) => { await new Promise((r) => setTimeout(r, 2200)); return realStat(...a); };
    const slow = await drop([{ path: pdf }], { focus: true });
    fs.promises.stat = realStat;
    mgr.activeId = 'm2';
    const elsewhere = await drop([{ path: pdf }], { focus: true });
    mgr.activeId = 'm1';
    check('leitura demorada ou outra conta na tela: anexa sem trazer a janela', slow.files.length === 1 && elsewhere.files.length === 1 && raised.length === 0, raised);
    // Outra conta, fora da tela, conta removida
    const stranger = await drop([{ path: pdf }], { focus: true }, { sender: { mainFrame }, senderFrame: mainFrame });
    const child = await drop([{ path: pdf }], { focus: true }, { sender: webContents, senderFrame: { ...mainFrame, routingId: 99 } });
    check('de fora da tela de e-mail (ou de um quadro dentro dela): null', stranger === null && child === null && raised.length === 0, { stranger, child });
    const now = kept().length;
    const pending = drop([{ name: 'z.bin', bytes: new Uint8Array(8) }], { focus: true });
    const gone = mgr.accounts.shift();
    const r5 = await pending;
    check('conta removida enquanto os arquivos eram lidos: nada anexado, sem temporário, sem trazer a janela', !!r5 && r5.files.length === 0 && (await settleTmp(now)) && raised.length === 0, { r5, tmp: kept().length - now });
    mgr.accounts.unshift(gone);
    dSvc.onAccountRemoved('m1');
    check('remover a conta tira os temporários dela', await settleTmp(0), kept());
    const lines = logs.slice(logAt).filter((l) => l.includes('arrastados'));
    check('o log traz só contagens (nenhum nome de arquivo nem pasta)', lines.length > 0 && lines.every((l) => /arrastados: anexos=\d+ pastas=\d+ grandes=\d+ sem leitura=\d+ a mais=\d+$/.test(l)) && !/relatório|Fotos|sumiu|oculto/.test(lines.join()), lines[0]);
    await drop([{ name: 'fica.bin', bytes: new Uint8Array(8) }]);
    const left = kept().length;
    await Promise.race([dSvc.shutdown(), new Promise((r) => setTimeout(r, 4000))]);
    check('ao encerrar, mail-tmp some', left === 1 && kept().length === 0, { left, after: kept().length });
  } finally {
    app.setPath('temp', systemTemp);
    await Promise.race([dSvc.shutdown(), new Promise((r) => setTimeout(r, 4000))]);
    electron.utilityProcess.fork = realFork;
    handlers.clear();
    for (const [k, v] of handlersBefore) handlers.set(k, v);
  }
}

// ---------- 16. achados da revisão (etapas 5–7) ----------

async function reviewFixes() {
  console.log('== 16. achados da revisão: guarda do download, conta removida, senha só na memória, modelos ao sair');
  const SIGS = require(path.join(ROOT, 'src', 'main', 'mail', 'signatures.js'));
  const https = require('node:https');
  const { execFileSync } = require('node:child_process');
  // Servidor https local (certificado autoassinado gerado agora); conta conexões e pedidos por caminho
  const certDir = fs.mkdtempSync(path.join(PROFILE, 'cert-'));
  let tlsOk = true;
  try {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'key.pem', '-out', 'cert.pem', '-days', '2', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1'], { cwd: certDir, stdio: 'ignore', timeout: 30000 });
  } catch {
    tlsOk = false;
  }
  const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==', 'base64');
  if (!tlsOk) {
    check('guarda do download: sem openssl para gerar o certificado', false);
  } else {
    let connections = 0;
    const hits = [];
    let port = 0;
    const server = https.createServer({ key: fs.readFileSync(path.join(certDir, 'key.pem')), cert: fs.readFileSync(path.join(certDir, 'cert.pem')) }, (req, res) => {
      hits.push(req.url);
      if (req.url === '/para-local.png') {
        res.writeHead(302, { location: `https://127.0.0.1:${port}/destino.png` });
        return res.end();
      }
      if (req.url === '/para-http.png') {
        res.writeHead(302, { location: `http://sig-pub.test:${port}/destino.png` });
        return res.end();
      }
      res.writeHead(200, { 'content-type': 'image/png' });
      if (req.url === '/devagar.png') {
        res.write(PNG.subarray(0, 10));
        return setTimeout(() => res.end(PNG.subarray(10)), 600);
      }
      res.end(PNG);
    });
    server.on('secureConnection', () => connections++);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    port = server.address().port;
    try {
      const { session } = electron;
      const opts = () => ({ signal: AbortSignal.timeout(8000), maxBytes: 512 * 1024 });
      // (a) A sessão do produto: o nome mapeado para 127.0.0.1 é recusado antes de conectar
      const real = SIGS.chromiumFetcher(session);
      const dnsRes = await real(`https://sig-dns.test:${port}/rodape.png`, opts());
      check('nome que resolve para 127.0.0.1 (sem IP no endereço): "private" e nenhuma conexão', !Buffer.isBuffer(dnsRes) && dnsRes.error === 'private' && connections === 0, { res: Buffer.isBuffer(dnsRes) ? 'bytes' : dnsRes, connections });
      // (b) Outra sessão em que a conferência do DNS diz "público" (o DNS mudou entre a conferência e a conexão) e o
      // certificado local é aceito: o que vale é o IP em que conectou, e o redirecionamento
      const base = session.fromPartition('palette-service-test-sigfetch', { cache: false });
      base.setCertificateVerifyProc((_req, cb) => cb(0));
      const fake = {
        webRequest: base.webRequest,
        fetch: (...a) => base.fetch(...a),
        setProxy: (...a) => base.setProxy(...a),
        setPermissionRequestHandler: (...a) => base.setPermissionRequestHandler(...a),
        resolveHost: (host) => (host === 'sig-pub.test' ? Promise.resolve({ endpoints: [{ address: '93.184.216.34', family: 'ipv4' }] }) : base.resolveHost(host)),
      };
      const pub = SIGS.chromiumFetcher({ fromPartition: () => fake });
      const conn0 = connections;
      const ipRes = await pub(`https://sig-pub.test:${port}/rodape.png`, opts());
      check('conferência diz público, conectou em 127.0.0.1: "private", os bytes não voltam', !Buffer.isBuffer(ipRes) && ipRes.error === 'private' && connections > conn0 && hits.includes('/rodape.png'), { res: Buffer.isBuffer(ipRes) ? 'bytes' : ipRes, hits });
      hits.length = 0;
      const redirLocal = await pub(`https://sig-pub.test:${port}/para-local.png`, opts());
      check('redirecionamento para https://127.0.0.1: "private" e o destino nunca é pedido', !Buffer.isBuffer(redirLocal) && redirLocal.error === 'private' && hits.includes('/para-local.png') && !hits.includes('/destino.png'), { res: Buffer.isBuffer(redirLocal) ? 'bytes' : redirLocal, hits });
      hits.length = 0;
      const redirHttp = await pub(`https://sig-pub.test:${port}/para-http.png`, opts());
      check('redirecionamento para http://: recusado e o destino nunca é pedido', !Buffer.isBuffer(redirHttp) && (redirHttp.error === 'http' || redirHttp.error === 'private') && !hits.includes('/destino.png'), { res: Buffer.isBuffer(redirHttp) ? 'bytes' : redirHttp, hits });
      // (c) Dois downloads ao mesmo tempo (dois modais): o segundo não apaga a marca do primeiro. Com uma sessão falsa
      // (os ganchos ficam na mão do teste): o gancho marca o IP privado do 1º antes de o fetch dele voltar, e o 2º
      // começa nesse meio-tempo
      const hooks = {};
      const pendingFetch = [];
      const twoSes = {
        webRequest: { onBeforeRequest: (fn) => (hooks.before = fn), onBeforeRedirect: (fn) => (hooks.redirect = fn), onResponseStarted: (fn) => (hooks.started = fn) },
        setPermissionRequestHandler: () => {},
        resolveHost: async () => ({ endpoints: [{ address: '93.184.216.34', family: 'ipv4' }] }),
        fetch: (url) => new Promise((resolve, reject) => pendingFetch.push({ url, resolve, reject })),
      };
      const two = SIGS.chromiumFetcher({ fromPartition: () => twoSes });
      const first = two('https://a.exemplo.test/x.png', opts());
      for (let i = 0; i < 20 && !pendingFetch.length; i++) await tick();
      hooks.started({ ip: '10.0.0.5' }); // o 1º conectou num IP privado
      const second = two('https://b.exemplo.test/y.png', opts());
      for (let i = 0; i < 5; i++) await tick();
      const startedTogether = pendingFetch.length;
      pendingFetch[0].resolve(new Response(PNG));
      const firstRes = await first;
      for (let i = 0; i < 20 && pendingFetch.length < 2; i++) await tick();
      if (pendingFetch[1]) pendingFetch[1].resolve(new Response(PNG));
      const secondRes = await second;
      check('dois downloads juntos: um de cada vez; o 1º continua "private" e o 2º (público) baixa', startedTogether === 1 && !Buffer.isBuffer(firstRes) && firstRes.error === 'private' && Buffer.isBuffer(secondRes), { startedTogether, first: Buffer.isBuffer(firstRes) ? 'bytes' : firstRes, second: Buffer.isBuffer(secondRes) ? 'bytes' : secondRes });
    } finally {
      server.close();
      server.closeAllConnections();
    }
  }

  // Salvar a assinatura de uma conta removida durante a conferência no motor: nada é gravado
  {
    const SIG = require(path.join(ROOT, 'src', 'mail', 'signature.js'));
    const C = require(path.join(ROOT, 'src', 'mail', 'compose.js'));
    const dir = path.join(PROFILE, 'sig-removed-src');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'rodape-removida.png');
    fs.writeFileSync(file, PNG);
    const mgr = makeManager();
    const root = path.join(PROFILE, 'sig-root-removed');
    const sg = SIGS.createSignatures({
      root: () => root,
      manager: mgr,
      rpc: async (method, params) => {
        if (method === 'signatureClean') {
          const out = SIG.clean(params.html);
          return { ok: true, value: { ...out, empty: !SIG.hasContent(out) } };
        }
        // a conta sai enquanto o motor confere
        mgr.accounts = mgr.accounts.filter((a) => a.id !== 'm1');
        const html = C.signaturePreviewHtml(params.signature);
        return html == null ? { ok: false, error: { code: 'invalid', message: 'x' } } : { ok: true, value: { html } };
      },
      pickOne: async () => file,
      flush: () => {},
      log: () => {},
    });
    const picked = await sg.pickImage('m1');
    const saved = picked && picked.ok ? await sg.save('m1', { kind: 'image', imageToken: picked.token, width: 1 }, 'Texto') : picked;
    const left = fs.existsSync(path.join(root, 'm1')) ? fs.readdirSync(path.join(root, 'm1')) : [];
    check('assinatura: conta removida durante a conferência = not-found e nenhuma versão gravada', !!picked && picked.ok && saved && saved.ok === false && saved.error.code === 'not-found' && left.length === 0, { picked: picked && picked.ok, saved: saved && (saved.ok || saved.error), left });
  }

  // Sem senha guardada (só na memória, Linux sem chaveiro) e um agendado na hora: 'password', não 'auth'
  {
    process.env.PALETTE_SCHEDULE_MIN_MS = '300';
    const posted = [];
    let proc = null;
    const realFork = electron.utilityProcess.fork;
    electron.utilityProcess.fork = () => {
      const p = new EventEmitter();
      proc = p;
      p.stdout = null;
      p.stderr = null;
      p.postMessage = (msg) => {
        posted.push(JSON.parse(JSON.stringify(msg)));
        if (!msg || msg.type !== 'call') return;
        setImmediate(() => {
          p.emit('message', { type: 'result', id: msg.id, ok: true, value: msg.method === 'send' ? { messageId: msg.params.message.messageId } : null });
          if (msg.method === 'shutdown') setImmediate(() => p.emit('exit', 0));
        });
      };
      p.kill = () => setImmediate(() => p.emit('exit', 0));
      setImmediate(() => p.emit('spawn'));
      return p;
    };
    const notes = [];
    const mgr = makeManager();
    const svc16 = createMailService({
      app,
      store: { get: () => ({}) },
      manager: mgr,
      notify: (title, body) => {
        notes.push({ title, body });
        return {};
      },
      showAccount: () => {},
      logCall: (line) => logs.push(String(line)),
      getWin: () => null,
      isSmoke: true,
      isOnline: () => true,
      blocker: { start: () => 1, stop: () => {} },
    });
    svc16.registerIpc(() => {});
    try {
      await tick();
      await callOf('folders', {}); // sobe o motor falso
      for (let i = 0; i < 50 && !proc; i++) await tick();
      proc.emit('message', { type: 'event', account: 'm1', name: 'state', data: { state: 'auth' } }); // sem erro: pede a senha
      const r = await callOf('schedule', { message: { to: [{ name: 'Ana', address: 'ana@exemplo.test' }], cc: [], bcc: [], subject: 'Senha Zeta', text: 'Oi.', inReplyTo: null, references: [], attachments: [], forward: null, replyTo: null, messageId: `<${crypto.randomUUID()}@exemplo.test>` }, sendAt: Date.now() + 400 });
      for (const end = Date.now() + 4000; Date.now() < end && !notes.length; ) await new Promise((res) => setTimeout(res, 50));
      const sends = posted.filter((m) => m.type === 'call' && m.method === 'send').length;
      check('senha só na memória: o agendado na hora espera a senha ("Digite a senha para enviar 1 agendado"), nada vai ao motor', r && r.ok && notes.length === 1 && notes[0].title === 'Digite a senha para enviar 1 agendado' && sends === 0, { r: r && (r.ok || r.error), notes, sends });
      // O "usado agora" de um modelo é gravado ao sair (a gravação espera 2 s)
      const tplFile = path.join(PROFILE, 'mail', 'templates', 'templates.json');
      // (a seção 14 deixou 100 modelos no arquivo: usa o último da lista)
      const list = await callOf('templates', {});
      const target = list && list.ok && list.value.list.length ? list.value.list[list.value.list.length - 1] : null;
      const usedAtOf = () => {
        try {
          return JSON.parse(fs.readFileSync(tplFile, 'utf8')).templates.find((t) => t.id === target.id).usedAt;
        } catch {
          return undefined;
        }
      };
      const firstAt = target ? usedAtOf() : undefined;
      const used = target ? await callOf('templateUse', { id: target.id }) : null;
      const beforeQuitAt = usedAtOf();
      const quitting = svc16.beforeQuit();
      const afterQuitAt = usedAtOf();
      if (quitting) await Promise.race([quitting, new Promise((res) => setTimeout(res, 4000))]);
      check('modelos: o "usado agora" (esperando 2 s) é gravado pelo beforeQuit', !!used && used.ok && beforeQuitAt === firstAt && Number.isInteger(afterQuitAt) && afterQuitAt !== firstAt, { used: used && (used.ok || used.error), firstAt: String(firstAt), beforeQuitAt: String(beforeQuitAt), afterQuitAt: String(afterQuitAt) });
    } finally {
      await Promise.race([svc16.shutdown(), new Promise((res) => setTimeout(res, 4000))]);
      delete process.env.PALETTE_SCHEDULE_MIN_MS;
      electron.utilityProcess.fork = realFork;
    }
  }

  // 17. Revisão final: dados entre versões
  console.log('== 17. revisão final: assinatura, sugestões e palette.json entre versões');
  {
    const SIGS = require(path.join(ROOT, 'src', 'main', 'mail', 'signatures.js'));
    const SIG = require(path.join(ROOT, 'src', 'mail', 'signature.js'));
    const C = require(path.join(ROOT, 'src', 'mail', 'compose.js'));
    const PNG17 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==', 'base64');
    const src = path.join(PROFILE, 'sig17-src');
    fs.mkdirSync(src, { recursive: true });
    const file = path.join(src, 'rodape17.png');
    fs.writeFileSync(file, PNG17);
    const mgr = makeManager();
    const root = path.join(PROFILE, 'sig17-root');
    const logs17 = [];
    let flushed = 0;
    const sg = SIGS.createSignatures({
      root: () => root,
      manager: mgr,
      rpc: async (method, params) => {
        if (method === 'signatureClean') {
          const out = SIG.clean(params.html);
          return { ok: true, value: { ...out, empty: !SIG.hasContent(out) } };
        }
        const html = C.signaturePreviewHtml(params.signature);
        return html == null ? { ok: false, error: { code: 'invalid', message: 'x' } } : { ok: true, value: { html } };
      },
      pickOne: async () => file,
      flush: () => flushed++,
      log: (l) => logs17.push(l),
    });
    const picked = await sg.pickImage('m1');
    const saved = picked && picked.ok ? await sg.save('m1', { kind: 'image', imageToken: picked.token, width: 120 }, 'Texto antigo 17') : picked;
    if (!saved || !saved.ok) check('assinatura 17: salvar a imagem', false, saved);
    else {
      mgr.updateMail('m1', { signature: 'Texto antigo 17', sig: saved.sig });
      sg.committed('m1');
      // A 1.5.x troca só o texto (account.mail.signature) e mantém o sig
      mgr.updateMail('m1', { signature: 'Texto novo 17' });
      const flushes = flushed;
      sg.sweep(new Set(['m1']));
      const sig2 = mgr.find('m1').mail.sig;
      const out = sg.forSend('m1', undefined);
      const block = out && out.signature ? out.signature.block : null;
      check('texto mudou na 1.5.x: a faxina cria uma versão com o texto atual (a anterior fica); o bloco do envio é o do editor', !!sig2 && sig2.rev !== saved.sig.rev && sig2.prev === saved.sig.rev && block === sg.block('m1') && block === '-- \nTexto novo 17' && out.signature.images.length === 1 && flushed > flushes && fs.existsSync(path.join(root, 'm1', saved.sig.rev)), { rev: sig2 && sig2.rev, prev: sig2 && sig2.prev, block, editor: sg.block('m1') });
      const snap = path.join(PROFILE, 'sig17-snap');
      const copied = sg.copyRev('m1', sig2.rev, snap);
      const loaded = copied ? sg.loadSnapshot(snap) : null;
      check('o instantâneo do agendado (copyRev) também vai com o texto atual', !!loaded && loaded.block === '-- \nTexto novo 17' && loaded.images.length === 1, loaded && loaded.block);
      sg.sweep(new Set(['m1']));
      check('faxina de novo: nada muda (uma vez só); log sem o texto', mgr.find('m1').mail.sig.rev === sig2.rev && logs17.filter((l) => /mudou fora desta versão/.test(l)).length === 1 && !logs17.some((l) => /Texto|rodape17/.test(l)), logs17);
      // Uma versão mais nova gravou um sig que esta não reconhece: a pasta da conta fica
      mgr.updateMail('m1', { sig: { kind: 'video', rev: 'futuro-1', v: 2 } });
      fs.mkdirSync(path.join(root, 'm1', 'futuro-1'), { recursive: true });
      sg.sweep(new Set(['m1']));
      const keptNewer = fs.existsSync(path.join(root, 'm1', 'futuro-1')) && fs.existsSync(path.join(root, 'm1', sig2.rev));
      mgr.updateMail('m1', { sig: null });
      sg.sweep(new Set(['m1']));
      check('sig de uma versão mais nova: a faxina não apaga a pasta da conta; sem sig nenhum, apaga (como antes)', keptNewer && !fs.existsSync(path.join(root, 'm1')), { keptNewer });
    }
  }
  {
    const cdir17 = path.join(PROFILE, 'contacts17');
    fs.mkdirSync(cdir17, { recursive: true });
    const read17 = (id) => fs.readFileSync(path.join(cdir17, `${id}.json`), 'utf8');
    // Sugestões gravadas por uma versão mais nova (v2): nada mostrado nem gravado, o arquivo fica igual
    const future = JSON.stringify({ v: 2, k: 'k1', entries: [{ a: 'x@exemplo.test', n: 'X', s: 3 }], novo: true });
    fs.writeFileSync(path.join(cdir17, 'n1.json'), future);
    const logs = [];
    const b = createContacts({ dir: () => cdir17, keyOf: () => 'k1', log: (l) => logs.push(l), writeDelay: 20 });
    const addedV2 = b.add('n1', [{ address: 'y@exemplo.test' }], 'sent');
    const forgotV2 = b.forget('n1', 'x@exemplo.test');
    const clearedV2 = b.clear('n1');
    const seededV2 = b.seed('n1', [{ address: 'z@exemplo.test', count: 1 }]);
    b.flush();
    await new Promise((r) => setTimeout(r, 60));
    check('sugestões de uma versão mais nova (v2): nada mostrado nem gravado, sem semeadura; o arquivo fica igual', addedV2 === 0 && !forgotV2 && !clearedV2 && seededV2 === 0 && b.count('n1') === 0 && b.suggest('n1', 'x').length === 0 && b.needsSeed('n1') === false && read17('n1') === future && logs.some((l) => /versão mais nova/.test(l)), { addedV2, forgotV2, clearedV2, seededV2, same: read17('n1') === future });
    // Esquecido antes da 1ª semeadura (o Palette fechou antes dos 30 s dela): a partida seguinte não o traz de volta
    const b1 = createContacts({ dir: () => cdir17, keyOf: () => 'k1', log: () => {}, writeDelay: 20 });
    b1.add('n2', [{ address: 'ex.socio@exemplo.test', name: 'Ex Sócio' }], 'received');
    const forgot = b1.forget('n2', 'ex.socio@exemplo.test');
    b1.flush();
    const onDisk = JSON.parse(read17('n2'));
    const b2 = createContacts({ dir: () => cdir17, keyOf: () => 'k1', log: () => {}, writeDelay: 20 });
    const seeded = b2.seed('n2', [{ address: 'ex.socio@exemplo.test', name: 'Ex Sócio', count: 3 }, { address: 'amiga@exemplo.test', count: 1 }]);
    b2.flush();
    const afterSeed = JSON.parse(read17('n2'));
    check('esquecido antes da 1ª semeadura: vai no arquivo e a semeadura da partida seguinte não o traz; depois dela a lista sai', forgot && Array.isArray(onDisk.f) && onDisk.f.length === 1 && seeded === 1 && b2.suggest('n2', 'ex.socio').length === 0 && b2.suggest('n2', 'amiga').length === 1 && afterSeed.seededAt > 0 && !afterSeed.f, { forgot, f: onDisk.f && onDisk.f.length, seeded, f2: afterSeed.f });
    // "Apagar sugestões" grava já (sem a espera)
    const b3 = createContacts({ dir: () => cdir17, keyOf: () => 'k1', log: () => {}, writeDelay: 5000 });
    b3.add('n3', [{ address: 'a@exemplo.test' }], 'sent');
    b3.flush();
    b3.add('n3', [{ address: 'b@exemplo.test' }], 'sent');
    b3.clear('n3');
    const cleared = JSON.parse(read17('n3'));
    check('"Apagar sugestões" grava na hora', cleared.entries.length === 0 && cleared.seededAt > 0, cleared);
    b3.flush();
    // Recebidos (abrir mensagens) esperam mais para gravar; um envio antecipa a gravação
    const b4 = createContacts({ dir: () => cdir17, keyOf: () => 'k1', log: () => {}, writeDelay: 30, receivedDelay: 600 });
    b4.add('n4', [{ address: 'r@exemplo.test' }], 'received');
    await new Promise((r) => setTimeout(r, 150));
    const early = fs.existsSync(path.join(cdir17, 'n4.json'));
    b4.add('n4', [{ address: 's@exemplo.test' }], 'sent');
    await new Promise((r) => setTimeout(r, 150));
    const n4 = fs.existsSync(path.join(cdir17, 'n4.json')) ? JSON.parse(read17('n4')) : null;
    check('recebido: gravação com espera longa; o envio seguinte antecipa (as duas juntas)', !early && !!n4 && n4.entries.length === 2, { early, n4: n4 && n4.entries.length });
    b4.flush();
  }
  {
    const { Store } = require(path.join(ROOT, 'src', 'main', 'store.js'));
    const sdir = path.join(PROFILE, 'store17');
    fs.mkdirSync(sdir, { recursive: true });
    const f = path.join(sdir, 'palette.json');
    const stamp = { version: '1.6.0' };
    const s1 = new Store(f, { accounts: [] }, { stamp });
    s1.set('accounts', []);
    s1.flush();
    const by = JSON.parse(fs.readFileSync(f, 'utf8')).writtenBy;
    const own = new Store(f, { accounts: [] }, { stamp }).otherWriter;
    // A 1.5.x grava (sem stamp: o writtenBy vai como estava) 3 min depois
    const old = new Store(f, { accounts: [] });
    old.flush();
    const later = new Date(by.at + 3 * 60 * 1000);
    fs.utimesSync(f, later, later);
    const other = new Store(f, { accounts: [] }, { stamp }).otherWriter;
    const kept = JSON.parse(fs.readFileSync(f, 'utf8')).writtenBy;
    check('palette.json: writtenBy { version, at } a cada gravação; gravado depois por outra versão = otherWriter (a própria não)', !!by && by.version === '1.6.0' && Number.isFinite(by.at) && own === false && other === true && kept.at === by.at, { by, own, other });
  }
}

// ---------- 18. véspera da publicação ----------

async function eveFixes() {
  console.log('== 18. véspera da publicação: a 1.5.x que não gravou o palette.json, a ligação com o agendador, sig de versão mais nova');
  const { Store, olderVersionLogged } = require(path.join(ROOT, 'src', 'main', 'store.js'));
  const { createSecrets, createFakeSafeStorage } = require(path.join(ROOT, 'src', 'main', 'mail', 'secrets.js'));
  const iso = (ms) => new Date(ms).toISOString();
  // Cada parte num try: uma versão sem a peça (olderVersionLogged…) falha a conferência e as outras rodam
  const part = async (name, fn) => {
    try {
      await fn();
    } catch (err) {
      check(`${name}: parou`, false, String((err && err.message) || err).slice(0, 200));
    }
  };
  await part('calls.log da 1.5.x', async () => {
    const sdir = path.join(PROFILE, 'store18');
    fs.mkdirSync(sdir, { recursive: true });
    const f = path.join(sdir, 'palette.json');
    const log = path.join(sdir, 'calls.log');
    const log1 = `${log}.1`;
    const stamp = { version: '1.6.0' };
    const open = (opts = { otherLogs: [log, log1] }) => new Store(f, { accounts: [] }, { stamp, ...opts }).otherWriter;
    const s1 = new Store(f, { accounts: [] }, { stamp, otherLogs: [log, log1] });
    s1.set('accounts', []);
    s1.flush();
    const at = JSON.parse(fs.readFileSync(f, 'utf8')).writtenBy.at;
    // A linha que a 1.6.0 escreve (secrets.js de verdade, formatada como o logCall do main)
    const own = [];
    const sec = createSecrets({ dir: path.join(sdir, 'sec'), safeStorage: createFakeSafeStorage(), onLog: (l) => own.push(`e-mail ${l}`) });
    await sec.ready;
    const line16 = own.find((l) => /^e-mail cofre: /.test(l));
    check('a 1.6.0 escreve "e-mail cofre: …" ao abrir o cofre (nunca a linha "e-mail senhas" da 1.5.x)', !!line16 && !own.some((l) => /^e-mail senhas/.test(l)), own);
    fs.writeFileSync(log, `${iso(at - 60 * 1000)} e-mail senhas: {"secure":true,"backend":"keychain","memoryOnly":false}\n${iso(at + 1000)} ${line16 || 'e-mail cofre: {}'}\n${iso(at + 2000)} e-mail conta="Conta Teste" estado=online\n`);
    const ownOnly = open();
    // A 1.5.x abre 1 s depois e é encerrada à força: o palette.json fica intocado (mtime = writtenBy.at)
    fs.appendFileSync(log, `${iso(at + 1000)} e-mail senhas: {"secure":false,"backend":"memory","memoryOnly":true}\n`);
    const opened = open();
    const mtimeOnly = open({});
    check('1.5.x aberta depois e encerrada sem gravar o palette.json: a linha dela no calls.log liga o otherWriter (só pelo mtime, não ligaria); a da 1.6.0 e as de antes não', ownOnly === false && opened === true && mtimeOnly === false, { ownOnly, opened, mtimeOnly });
    // Girou (calls.log → calls.log.1) depois: ainda vale; "senhas só na memória (…)" (Linux sem chaveiro) também
    fs.renameSync(log, log1);
    fs.writeFileSync(log, `${iso(at + 5000)} ${line16 || 'e-mail cofre: {}'}\n`);
    const rotated = open();
    fs.writeFileSync(log1, `${iso(at + 1000)} e-mail senhas só na memória (sem chaveiro)\n`);
    const memLine = open();
    fs.rmSync(log1);
    const gone = open();
    check('a linha no calls.log.1 (girado) e a variante "senhas só na memória" também contam; sem ela, não', rotated === true && memLine === true && gone === false, { rotated, memLine, gone });
    // Puro: arquivo que falta, at inválido, carimbo igual ao at, linha que só cita o texto no meio
    fs.writeFileSync(log, `${iso(at)} e-mail senhas: {}\n${iso(at + 9000)} e-mail conta="x" nota e-mail senhas: {}\n`);
    check('olderVersionLogged: arquivo que falta, at inválido, carimbo igual ao at e o texto no meio da linha não contam', !olderVersionLogged([path.join(sdir, 'nao-existe.log')], at) && !olderVersionLogged([log], NaN) && !olderVersionLogged([log], at) && olderVersionLogged([log], at - 1));
  });
  // O otherWriter do Store chega ao agendador do serviço (a ligação do service.js)
  await part('ligação com o agendador', async () => {
    const realFork = electron.utilityProcess.fork;
    electron.utilityProcess.fork = () => {
      const proc = new EventEmitter();
      proc.stdout = null;
      proc.stderr = null;
      proc.postMessage = (msg) => {
        if (!msg || msg.type !== 'call') return;
        setImmediate(() => {
          proc.emit('message', { type: 'result', id: msg.id, ok: true, value: null });
          if (msg.method === 'shutdown') setImmediate(() => proc.emit('exit', 0));
        });
      };
      proc.kill = () => setImmediate(() => proc.emit('exit', 0));
      setImmediate(() => proc.emit('spawn'));
      return proc;
    };
    const schedRoot = path.join(PROFILE, 'mail', 'scheduled');
    const jobFile = (jid) => JSON.parse(fs.readFileSync(path.join(schedRoot, jid, 'job.json'), 'utf8'));
    const make = (manager, otherWriter) => createMailService({ app, store: { get: () => ({}), otherWriter }, manager, notify: () => ({}), showAccount: () => {}, logCall: (line) => logs.push(String(line)), getWin: () => null, isSmoke: true, isOnline: () => true });
    const settle = async () => {
      for (let i = 0; i < 6; i++) await tick();
      await new Promise((r) => setTimeout(r, 50));
    };
    const stop = (svc) => Promise.race([svc.shutdown(), new Promise((r) => setTimeout(r, 4000))]);
    try {
      const a = make(makeManager(), false);
      await settle();
      const r = await a.scheduler.schedule('m1', { message: { to: [{ name: 'Pessoa', address: 'p18@exemplo.test' }], cc: [], bcc: [], subject: 'Agendado 18', text: 'Texto 18', inReplyTo: null, references: [], attachments: [], forward: null, replyTo: null, messageId: `<${crypto.randomUUID()}@exemplo.test>` }, sendAt: Date.now() + 3600 * 1000 });
      await stop(a);
      if (!r || !r.ok) check('agendado 18 criado', false, r);
      else {
        const jid = r.value.id;
        // O horário passou com o Palette fechado (61 min)
        const raw = jobFile(jid);
        fs.writeFileSync(path.join(schedRoot, jid, 'job.json'), JSON.stringify({ ...raw, sendAt: Date.now() - 61 * 60 * 1000, createdAt: Date.now() - 2 * 3600 * 1000 }), { mode: 0o600 });
        const c = make(makeManager(), false);
        await settle();
        const control = { disk: jobFile(jid).state, count: c.scheduledCount('m1'), failed: c.viewInfo('m1').scheduled.failed };
        await stop(c);
        const b = make(makeManager(), true);
        await settle();
        const held = jobFile(jid);
        const view = b.viewInfo('m1').scheduled;
        await stop(b);
        check('serviço com store.otherWriter: o atrasado vira "aguardando você" (held version, gravado); controle sem ele: continua agendado', control.disk === 'scheduled' && held.state === 'held' && held.heldReason === 'version' && view.failed > control.failed, { control, held: { state: held.state, heldReason: held.heldReason }, view });
        fs.rmSync(path.join(schedRoot, jid), { recursive: true, force: true });
      }
    } finally {
      electron.utilityProcess.fork = realFork;
    }
  });
  // "Nome e assinatura" salvo com um sig de uma versão mais nova (a tela mostra "Só texto" e manda isso de volta)
  await part('sig de versão mais nova', async () => {
    const mgr = makeManager();
    mgr.find('m1').mail.sig = { kind: 'video', rev: 'futuro-18', v: 2 };
    const dir = path.join(PROFILE, 'mail', 'signatures', 'm1', 'futuro-18');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ v: 2, kind: 'video' }));
    const svc18 = createMailService({ app, store: { get: () => ({}), flush: () => {} }, manager: mgr, notify: () => {}, showAccount: () => {}, logCall: (line) => logs.push(String(line)), getWin: () => null, isSmoke: true });
    svc18.registerIpc(() => {});
    await new Promise((r) => setTimeout(r, 300)); // faxina da partida (setImmediate)
    const info = await invoke('mail:info', good());
    const r = await invoke('mail:update-identity', good(), { displayName: 'Eu (nome novo)', signature: 'Texto 18 novo', sig: { kind: 'text', alt: '', link: '' } });
    const a = mgr.find('m1').mail;
    check('sig de uma versão mais nova: "Só texto" na tela; salvar o nome grava nome e texto e não apaga o sig nem a pasta dele', info && info.sig == null && r === true && a.displayName === 'Eu (nome novo)' && a.signature === 'Texto 18 novo' && !!a.sig && a.sig.rev === 'futuro-18' && fs.existsSync(dir), { infoSig: info && info.sig, r, sig: a.sig, dir: fs.existsSync(dir) });
    // Escolher outra assinatura de verdade continua valendo (aqui: "Só texto" quando a guardada é desta versão)
    mgr.find('m1').mail.sig = null;
    const r2 = await invoke('mail:update-identity', good(), { displayName: 'Eu', signature: 'Texto 18 novo', sig: { kind: 'text', alt: '', link: '' } });
    check('sem sig guardado, "Só texto" continua um Salvar comum', r2 === true && mgr.find('m1').mail.sig == null, r2);
    await Promise.race([svc18.shutdown(), new Promise((res) => setTimeout(res, 4000))]);
    fs.rmSync(path.join(PROFILE, 'mail', 'signatures', 'm1'), { recursive: true, force: true });
  });
}

app.whenReady().then(async () => {
  const started = Date.now();
  let crashed = null;
  try {
    await main();
  } catch (err) {
    crashed = err;
    console.log(`FAIL o teste parou: ${err && err.stack ? err.stack : err}`);
  }
  fs.rmSync(PROFILE, { recursive: true, force: true });
  const secs = ((Date.now() - started) / 1000).toFixed(1);
  if (crashed) failures.push('o teste parou com exceção');
  if (failures.length) console.log(`\nFALHOU: ${failures.length} falha(s) em ${secs} s: ${failures.join('; ')}`);
  else console.log(`\nOK: 0 falha(s) em ${secs} s`);
  app.exit(failures.length || crashed ? 1 : 0);
});
