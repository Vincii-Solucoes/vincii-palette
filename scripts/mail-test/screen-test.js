'use strict';
// Teste da TELA de e-mail (src/renderer/mail + src/preload/mail.js de verdade) sem motor, sem rede e sem servidor:
// numa janela escondida, o mail:info e o mail:call são respondidos por um modelo de pastas em memória que pagina como
// o motor da 1.5.1 (cursor "<uidValidity>.<uid>" = as UIDs abaixo dela; skipped = as que o servidor não entregou).
// Perfil temporário em os.tmpdir() (apagado no fim); nada de conta, senha ou Keychain.
//   ./node_modules/.bin/electron scripts/mail-test/screen-test.js
//   MAIL_SCREEN_ROOT=<pasta com src/>   testa outra versão da tela (ex.: a 1.5.0 exportada com git archive)
//   MAIL_SCREEN_ONLY=22,24   roda só os cenários com esses números
// Conferências (regressões da revisão da 1.5.1):
//   1. Recarga ('changed') depois de "carregar mais": o rodapé conta cada mensagem não entregue uma vez só.
//   2. Páginas seguidas sem nada (todas recusadas): a rolagem automática para em 3; 'changed' refaz só a 1ª página
//      (não as vazias de novo) e o rodapé continua com a conta e o "Carregar mais".
//   3. Pastas que não vieram: a Entrada fica (com a contagem do evento 'unread'), o aviso é o mesmo nó (role=alert)
//      depois de eventos, o foco no "Tentar de novo" não se perde e o botão mostra "Tentando…" enquanto tenta.
//   4. Pasta que o servidor lista mas diz não existir ao abrir: aviso, volta para a Entrada e a pasta fica marcada sem
//      abrir (clicar de novo não repete o vaivém).
//   5. Painel: "[Gmail]" (\Noselect) é título (role=heading), não botão; "P&D" fora do mUTF-7 é botão focável com
//      aria-disabled e o motivo; "R&D" cru e "R&D" de verdade são dois itens (só o de verdade abre).
//   6. Erro no "carregar mais": rolar não repete sozinho, nem depois de um 'changed'; o "Tentar de novo" repete.
//   7. 1ª página toda recusada: a tela continua até as mais antigas, e o 'changed' refaz só a 1ª página.
//   8. Troca rápida de pasta com resposta lenta: o not-found da pasta antiga não leva de volta para a Entrada.
//   9. Busca que achou, mas o servidor não entregou: a tela diz quantas (não "Nada encontrado").
//  10. A pasta mudou de UIDVALIDITY: a recarga troca a lista inteira (nada da numeração antiga fica).
//  11. Sem o cursor do fim da página (cursorLost): o rodapé não diz "Fim da lista".
// Peças da base da 1.6.0:
//  12. Busca paginada: 50 por vez com o cursor, o total da 1ª página no cabeçalho ("N+" quando o servidor não conta)
//      e a rolagem continua a busca até o fim.
//  13. Erro 'unsupported' na busca: "O servidor não aceita esta busca" e "Limpar busca" (não "Tentar de novo").
//  14. popMenu: role=menu, setas pulam o desabilitado, inicial, Enter escolhe, Esc fecha, o foco volta a quem abriu e
//      as teclas do menu não chegam aos atalhos da lista; clicar fora fecha.
//  15. Teclas: ⌘⇧Enter não envia (⌘Enter envia); S sem Shift (Caps Lock) marca a estrela, Shift+S não (é o filtro).
//  16. Seletor de pasta: sem a pasta aberta, as \Noselect e as que não abrem; "[Gmail]" como título; filtro sem
//      acento; "Nenhuma pasta com “x”."; setas + Enter escolhem; Esc devolve null.
//  17. toast com ação ("Desfazer"), RowModel (mensagem, conversa, agendado) e composeParts.
//  18. 'folder-changed': a pasta aberta e o editor seguem o nome novo; apagada, volta para a Entrada.
// Gerenciar pastas (1.6.0; o modelo ganha createFolder/renameFolder/deleteFolder/markFolderRead/move):
//  19. Painel: "Pastas" com o +, "…" só nas pastas com ação; itens do menu por tipo; botão direito e Shift+F10.
//  20. Criar: "Dentro de" com as que aceitam subpasta; nomes inválidos ficam no modal sem pedido; erro do motor no
//      modal; "Nova subpasta…" já com o pai.
//  21. Renomear/mover pelo menu e pelo teclado: sem mexer no "Dentro de" vai sem parent; a pasta aberta segue.
//  22. Apagar: plano (dryRun), confirmação no Cancelar com Lixeira e subpasta, "Apagando…", volta para a Entrada; sem
//      Lixeira só com o nome digitado; editor usando a pasta = aviso sem pedido.
//  23. Mover (V, botão Mover, "Nova pasta…" com o filtro como nome), arrastar (só o tipo próprio, só desta lista, não
//      na coluna única: o dragstart é cancelado) e marcar tudo como lida (zera já, durante o pedido; volta no erro;
//      confirma com 100+).
//  24. Achados da revisão das pastas: o plano do apagar que chega com outro modal aberto não o fecha; "Apagar para
//      sempre" aceita o nome com acento decomposto (NFD) e espaço não separável; o placeholder da busca segue o nome
//      depois de renomear a mãe; editor aberto durante o plano barra o apagar depois da confirmação; drop sem o
//      dragstart desta tela não move; marcar como lida sem contagem pergunta; Delete com o foco no painel de pastas
//      não apaga a mensagem; o foco volta à pasta (Cancelar, renomear) e o "…" tem aria-expanded; a contagem continua
//      no nome acessível com o foco na pasta; o menu da pasta que sumiu fecha; nome com invisível recusado no modal.
// Filtros, etiquetas e sugestões de endereços (1.6.0; o mail:info traz tags/contactsCount do modelo e os canais
// mail:update-tags, mail:contacts, mail:contact-forget e mail:contacts-clear respondem em memória):
//  25. Barra de filtros: role=toolbar, "Não lidas · N", setas entre os chips; filtro sozinho = SEARCH com texto
//      vazio; texto + filtro num SEARCH só; Esc na busca limpa só o texto, Esc fora limpa os filtros; Enter vazio
//      mantém; Shift+U/Shift+S; cabeçalho com os rótulos; vazios "Tudo lido por aqui" e "Nada com esses filtros";
//      "Limpar filtros"; trocar de pasta limpa; 'unsupported' com filtro oferece "Limpar filtros".
//  26. Período (menuitemradio, "Últimos 7 dias", datas com o "Até" incluído e erro no modal), contato (popover com
//      combobox + listbox, ↓/Enter, e-mail digitado, aviso sem buscar, Esc devolve o foco) e "Ver mensagens com" no
//      leitor.
//  27. Etiquetas: pílulas da conta na linha (até 3 e "+N", cor por token, nome acessível), painel filtra, chip com
//      escolha única, L com caixas de marcar que ficam abertas (setTags add/remove), recusa 'unsupported' volta atrás e
//      desliga o botão, menu da linha (botão direito e Shift+F10), canTag false da lista.
//  28. Gerenciar etiquetas: modal com cores (radio), repetido sem pedido, criar sem invisíveis, renomear e cor com o
//      id, apagar com confirmação na linha (o filtro dela sai), limite de 12, erro do main, evento 'account'.
//  29. Sugestões no editor: 2 letras, combobox com aria-activedescendant, ↑/↓ com volta, Enter/Tab trocam só o trecho
//      (nome com vírgula entre aspas, no meio do campo), Esc fecha a lista sem minimizar, Shift+Delete esquece,
//      blur fecha; identidade com "Sugestões de endereços: N guardadas" e "Apagar sugestões".
// Conversas (1.6.0; o mail:info traz conversations, mail:set-conversations responde em memória e o modelo ganha o
// thread, que junta como o motor):
//  30. Linha da conversa: uma só (chave a mais nova), contagem, quem escreveu, não lidas, estrela e etiqueta agregadas;
//      a 2ª página junta a resposta antiga na linha da mais nova (nada duplicado) e o rodapé ainda conta a não entregue.
//  31. Leitor em sanfona: abre a não lida mais antiga, thread da pasta e depois de Enviados; um iframe só; blocos com
//      "Você"/"Enviados" e trecho; [ e ] (do cache, sem pedir de novo), clique e Enter expandem; a citação recolhida;
//      link enganoso de outro bloco da conversa ainda avisa.
//  32. Operações: U e Etiquetas em todas desta pasta (a que só o motor conhecia também), S só na aberta, E arquiva a
//      conversa ("Conversa arquivada"), o menu da linha é "Ações da conversa" e Apagar resolve a conversa antes do MOVE.
//  33. Agrupar desligado: uma linha por mensagem, sem thread nem blocos; o botão do cabeçalho liga (grava pelo main,
//      reagrupa, "Conversas agrupadas"); o evento prefs desliga; Spam sem o botão.
//  34. Erros: Enviados que não veio ("Tentar de novo" pede só a par), bloco que sumiu (sai com aviso e o vizinho abre),
//      thread da pasta com erro (aviso, a mensagem abre).
// Achados da revisão das etapas 3 e 4:
//  35. E/Delete logo depois de abrir (thread lento, também antes do tempo na mensagem) levam a conversa inteira; bloco
//      de Enviados que sobrou sozinho age em Enviados; bloco aberto que sai da conversa não esconde o mais antigo;
//      menu da linha (lida, etiqueta) e L pegam a conversa toda, com aria-checked = "todas têm" (põe e depois tira);
//      arrastar a conversa; Lixeira apaga de vez as 4; responder a Enviados sem replyTo; Enviados renomeada;
//      filtro "Não lidas" com conversas; "Mostrando as 100 mais recentes".
//  36. Mensagem sozinha sem References não busca na pasta e j/k rápido não pede conversa; foco no leitor (Enter num
//      bloco, Esc no menu depois de recarga); alturas da sanfona numa janela baixa; canTag false: tirar sempre, pôr só
//      as palavras que a pasta já guarda.
//  37. Sugestões: endereço completo digitado + Tab/Enter fica com ele (Para, Cc, filtro de contato), a sugestão igual
//      ao digitado vem escolhida, lista velha não escolhe; foco ao tirar filtro; Esc/mesma escolha não recarregam;
//      "Até" no futuro recusado no modal; × dos anexos do editor; barra de filtros larga demais esmaece e rola.
// Assinatura com imagem e HTML importado (1.6.0; o mail:info traz identity do modelo e os canais mail:signature-* e
// mail:update-identity respondem em memória):
//  38. Modal "Nome e assinatura": três tipos (radiogroup, setas/Home/End), sem imagem não salva, escolher imagem (nome,
//      dimensões, tamanho, miniatura), prévia num iframe com Safe.SANDBOX e a CSP do e-mail (o HTML da prévia passa pela
//      limpeza: script e onerror saem), link javascript: recusado no modal, salvar manda só o pedido (token, alt, link,
//      largura), reabrir mostra a guardada; HTML importado: o texto preenche a versão em texto, notas como texto (nada
//      vira elemento), "Baixar imagens" só no clique, salvar com o token; erro do main fica no modal; voltar a "Só texto".
//  39. Faixa da assinatura no editor: colocada (prévia no iframe com sandbox, Ver inteira/Recolher), editada + Recolocar,
//      Tirar desta mensagem + Recolocar (o bloco nunca duplica), desatualizada (evento account) + Usar a nova, o envio
//      leva o sigRev da versão mostrada e 'skipped' vira o aviso que fica; resposta com a assinatura acima da citação (o
//      "-- " citado não conta); mailto/rascunho que já tem "-- " não ganha outra; conta em "Só texto" = sem faixa.
// Modelos (1.6.0; o mail:call responde templates/templateSave/templateDelete/templateUse em memória, como o main):
//  40. Menu com até 6 (role=menu, ↑/↓/Enter), inserir: assunto, texto + a assinatura uma vez, Para vazio recebe o do
//      modelo; 1º campo [..] selecionado e a dica "Tab: próximo campo · N para preencher"; Tab/Shift+Tab entre os
//      campos (atravessa assunto e texto; do último, o Tab normal); enviar com campo sobrando pergunta (Voltar e
//      preencher começa com o foco e seleciona o campo; ⌘Enter também; Enviar mesmo assim envia uma vez); em resposta
//      o assunto fica, o texto entra acima da assinatura e da citação e só o Cc vazio recebe; outro modelo sem mexer
//      não pergunta; texto escrito pergunta "Substituir o que você escreveu?" (Cancelar mantém); modelo com "-- "
//      próprio não duplica a assinatura; ⌘⇧M abre, Esc devolve o foco; ⌘⇧Enter continua sem enviar; sem modelo, Tab
//      normal.
//  41. Sem modelos (popover com o texto e as ações), "Salvar como modelo" (nome do assunto, só o texto antes da
//      assinatura, destinatários só com a caixa marcada, nome repetido no modal sem pedido, erro do main no modal),
//      mais de 6 (popover com "Buscar modelo", busca sem acento, ↓/Enter), janela estreita (modal), "Gerenciar
//      modelos" (editar com o id, nome repetido, excluir com confirmação na linha, novo, Esc volta à lista, evento
//      'templates' refaz a lista, o foco volta ao botão) e modelo que não existe mais.
// Enviar mais tarde (1.6.0; o mail:call responde schedule/scheduled/scheduledAction em memória, como o agendador do
// main, e o mail:info traz scheduled/scheduleMinMs):
//  42. Modal: sugestões do dia (segunda some quando amanhã é segunda; "Próxima segunda" na segunda), "Escolher data e
//      hora" (calendário 7×6, dd/mm/aaaa e hh:mm, "Fuso: …"), erros sem pedido (data, hora, < 2 min, > 1 ano), ↑/↓ de
//      5 min (a virada do dia leva a data) e de 1 dia, calendário por clique e setas, horário de verão corrigido (só
//      em fuso com horário de verão: TZ=America/New_York), Enter agenda com a hora local e o Message-ID do editor,
//      "Agendado para … · Desfazer" (volta ao editor; descartar exclui), ⌘⇧Enter/Esc, destinatário e erro do main.
//  43. Agendados: depois de Enviados e das subpastas, contagem e "!", não recebe arrasto nem menu; a visão (sem pasta,
//      busca desligada, sem filtros, cabeçalho), estados na lista, teclado (↓ abre; R/E/Shift+U não agem), leitor
//      (texto por textContent, anexos, ações; não confirmado com Conferir/Enviar mesmo assim), Excluir/Delete com
//      confirmação, evento 'scheduled', sair pela Entrada, painel some sem agendados, 'open' da notificação, vazio.
//  44. Editar: título "Mensagem agendada · {data}", Reagendar e "Excluir agendamento"; leitor desligado com o editor
//      aberto; × devolve (restore; mudou = pergunta); Reagendar com jobId, Message-ID e o token do anexo; Enviar =
//      schedule 'now'; Reagendar… e Cancelar envio pelo leitor; agendar de novo reusa o agendado; Escrever devolve.
// Achados da revisão das etapas 5–7:
//  45. Calendário: ← em hoje (ontem desligado) deixa o foco num dia permitido; PageUp/PageDown do dia 31 vão ao último
//      dia do mês; ↓ a partir de 03:00 no salto do horário de verão anda para trás (só com TZ=America/New_York).
//  46. Janela estreita, até 6 modelos: Enter na lista do modal insere sem abrir (nem marcar como lida) uma mensagem.
//  47. Agendados: a resposta atrasada de outra pasta não tira a pessoa dali; Delete com o agendado no editor não
//      exclui; envio interrompido (status, ações, aviso); incerto: Reagendar e o editor perguntam e mandam anyway;
//      "Enviar agora" com recusados e sem a imagem da assinatura; "Cancelar envio" de uma resposta = "Responder".
//  48. "Nome e assinatura": Tab no último botão à vista fica no modal; "Baixar imagens" desliga Salvar, Remover,
//      Importar e o tipo até terminar.
//  49. Envio com recusados e a assinatura ignorada = os dois avisos; digitar não refaz a prévia da assinatura.
// Revisão final da 1.6.0:
//  50. Menu da linha da conversa (lida, estrela, etiqueta) e trocar de pasta antes de a conversa chegar: vale na pasta
//      da linha, nunca na nova.
//  51. "Desfazer" do agendado com o mesmo agendado aberto em Editar (só cancel, sem restore) e com um modal aberto
//      (sem mudanças fecha; com mudanças fica, nada cancelado); notificação clicada com o modelo digitado não o perde.
//  52. Modelos: o campo repetido ([mês] no assunto e no texto) é preenchido junto; depois do último, Tab vai ao Para
//      vazio; a dica conta os nomes; assunto reescrito por inteiro não copia nada.
//  53. j e Delete em seguida com a conversa aberta apagam a linha selecionada; clicar na pasta e j/↓ andam na lista
//      (Delete com o foco na pasta continua sem agir).
//  54. Conversa: o cabeçalho da aberta fica à vista quando os blocos chegam por cima; barra de filtros sem rolagem
//      lateral (Contato e Período à vista).
//  55. Gmail: "Importante" (do sistema) só marca como lidas e não é "Dentro de"; nota das etiquetas no Gmail; contagem
//      some com o menu da pasta aberto; rótulos do agendar inteiros; "Dezembro de 2026".
//  56. Editor de um agendado com a assinatura rica de então e a conta em "Só texto": faixa "Vai com a assinatura de
//      quando foi agendada" + "Usar só o texto".
// Imprime PASS/FAIL por conferência; código de saída ≠ 0 se alguma falhar. Leva cerca de 5 min.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow, ipcMain } = require('electron');

const ROOT = path.resolve(process.env.MAIL_SCREEN_ROOT || path.join(__dirname, '..', '..'));
const PROFILE = fs.mkdtempSync(path.join(os.tmpdir(), 'palette-screen-test-'));
app.setPath('userData', PROFILE);
app.setName('PaletteScreenTest');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
const failures = [];
function check(name, ok, detail) {
  const text = detail === undefined ? '' : ` — ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${text.length > 400 ? `${text.slice(0, 400)}…` : text}`);
  if (!ok) failures.push(name);
}

// ---------- modelo em memória ----------
let model = null;
const calls = [];
let pending = 0;
let lastCallAt = 0;

const summary = (uid) => ({ uid, subject: `Mensagem ${uid}`, from: { name: 'Fulano', address: 'fulano@exemplo.test' }, to: [{ name: 'Eu', address: 'eu@exemplo.test' }], date: new Date(Date.UTC(2026, 0, 1) + uid * 60000).toISOString(), seen: true, flagged: false, answered: false, hasAttachments: false });

// Como o listPage do motor: a página vai de upper (a seq da última abaixo do cursor) até lower; o cursor seguinte é a
// UID em lower; as recusadas não vêm e contam em skipped
function listPage(f, folder, cursor, limit) {
  const v = f.v || '1';
  const total = f.uids.length;
  let upper = total;
  if (cursor) {
    const [cv, cu] = String(cursor).split('.');
    if (cv !== v) return { folder, total, unseen: 0, messages: [], nextCursor: null, skipped: 0, uidValidity: v };
    upper = f.uids.filter((x) => x < Number(cu)).length;
  }
  const messages = [];
  let nextCursor = null;
  let skipped = 0;
  if (upper > 0) {
    const lower = Math.max(1, upper - limit + 1);
    for (let s = lower; s <= upper; s++) {
      const uid = f.uids[s - 1];
      if (f.refused && f.refused.has(uid)) skipped++;
      else messages.push(summary(uid));
    }
    messages.sort((a, b) => b.uid - a.uid);
    if (lower > 1) nextCursor = `${v}.${f.uids[lower - 1]}`;
  }
  const page = { folder, total, unseen: 0, messages, nextCursor, skipped, uidValidity: v };
  if (f.cursorLost && nextCursor) {
    page.nextCursor = null;
    page.cursorLost = true;
  }
  return page;
}

ipcMain.handle('mail:info', () => ({ platform: process.platform, email: 'eu@exemplo.test', name: 'Teste', color: '#00C9B1', displayName: 'Eu', signature: '', state: { state: 'online' }, tags: (model && model.tags) || [], contactsCount: (model && model.contactsCount) || 0, conversations: !(model && model.conversations === false), ...((model && model.identity) || {}) }));
// "Agrupar conversas" (1.6.0): o main grava e devolve o valor
ipcMain.handle('mail:set-conversations', async (_e, on) => {
  ipc.push({ channel: 'set-conversations', value: on });
  if (model) model.conversations = on;
  return on;
});
// Etiquetas e sugestões de endereços (1.6.0): o que a tela pede fica em ipc[]; o modelo responde
const ipc = [];
ipcMain.handle('mail:update-tags', async (_e, list) => {
  ipc.push({ channel: 'update-tags', value: JSON.parse(JSON.stringify(list)) });
  if (model.updateTags) return model.updateTags(list);
  // Como o main: id e palavra-chave das que já existem ficam; as novas ganham as suas
  const old = model.tags || [];
  const tags = list.map((t, i) => {
    const prev = t.id ? old.find((o) => o.id === t.id) : null;
    return { id: prev ? prev.id : `n${Date.now().toString(36)}${i}`, keyword: prev ? prev.keyword : `palette_${t.name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 't'}`, name: t.name, tone: t.tone };
  });
  model.tags = tags;
  return { ok: true, tags };
});
ipcMain.handle('mail:contacts', async (_e, p) => {
  ipc.push({ channel: 'contacts', value: p });
  const all = (model && model.contacts) || [];
  const q = String(p.query || '').toLowerCase();
  return all.filter((c) => c.address.includes(q) || (c.name || '').toLowerCase().includes(q)).slice(0, p.limit || 8);
});
ipcMain.handle('mail:contact-forget', async (_e, address) => {
  ipc.push({ channel: 'contact-forget', value: address });
  if (model && model.contacts) model.contacts = model.contacts.filter((c) => c.address !== address);
  return true;
});
ipcMain.handle('mail:contacts-clear', async () => {
  ipc.push({ channel: 'contacts-clear' });
  if (model) model.contacts = [];
  return true;
});
/** Etiquetas e canTag do modelo nas mensagens da página (como o resumo do motor). */
const withKeywords = (page) => {
  if (model.keywords) for (const m of page.messages) m.keywords = (model.keywords[m.uid] || []).slice();
  if (typeof model.canTag === 'boolean') page.canTag = model.canTag;
  return page;
};
ipcMain.handle('mail:call', async (_e, method, params) => {
  calls.push({ method, params: JSON.parse(JSON.stringify(params || {})) });
  pending++;
  lastCallAt = Date.now();
  try {
    const delay = typeof model.delay === 'function' ? model.delay(method, params) : model.delay;
    if (delay) await sleep(delay);
    if (model.handlers && typeof model.handlers[method] === 'function') return await model.handlers[method](params);
    if (method === 'folders') {
      if (model.foldersFail) return { ok: false, error: { code: 'canceled', message: 'O servidor de e-mail demorou demais para responder.' } };
      return { ok: true, value: model.folders };
    }
    if (method === 'list') {
      const f = model.data[params.folder];
      if (!f) return { ok: false, error: { code: 'not-found', message: 'A pasta não existe mais no servidor.' } };
      if (model.failMore && params.cursor) return { ok: false, error: model.failMore };
      return { ok: true, value: withKeywords(listPage(f, params.folder, params.cursor, params.limit)) };
    }
    if (method === 'search') {
      if (model.searchError) return { ok: false, error: model.searchError };
      if (model.searchData) {
        // Pagina como a lista; o total só vem na 1ª página (e nem nela quando o servidor não conta: anexos)
        const page = listPage(model.searchData, params.folder, params.cursor, params.limit);
        if (params.cursor || model.searchNoTotal) page.total = null;
        return { ok: true, value: withKeywords(page) };
      }
      const skipped = model.searchSkipped || 0;
      return { ok: true, value: { folder: params.folder, total: skipped, unseen: 0, messages: [], nextCursor: null, skipped } };
    }
    if (method === 'open') {
      if (!model.openable) return { ok: false, error: { code: 'unknown', message: 'Indisponível neste teste.' } };
      const keywords = model.keywords && model.keywords[params.uid] ? model.keywords[params.uid].slice() : [];
      return { ok: true, value: { ...summary(params.uid), folder: params.folder, text: 'Olá', html: null, attachments: [], messageId: `<m${params.uid}@exemplo.test>`, references: [], keywords, ...(typeof model.canTag === 'boolean' ? { canTag: model.canTag } : {}) } };
    }
    return { ok: true, value: null };
  } finally {
    pending--;
    lastCallAt = Date.now();
  }
});
ipcMain.on('mail:remote-images', () => {});

const FOLDERS = [
  { path: 'INBOX', name: 'Entrada', special: 'inbox', level: 0, unseen: 0, total: 10, noselect: false },
  { path: '[Gmail]', name: '[Gmail]', special: null, level: 0, unseen: null, total: null, noselect: true, unreachable: false },
  { path: '[Gmail]/Importante', name: 'Importante', special: null, level: 1, unseen: 0, total: 1, noselect: false },
  { path: 'Big', name: 'Big', special: null, level: 0, unseen: 0, total: 120, noselect: false },
  { path: 'Gone', name: 'Gone', special: null, level: 0, unseen: 0, total: 1, noselect: false },
  { path: 'Lost', name: 'Lost', special: null, level: 0, unseen: 0, total: 80, noselect: false },
  { path: 'P&D', name: 'P&D', special: null, level: 0, unseen: null, total: null, noselect: true, unreachable: true },
];
const INBOX = () => ({ uids: range(1, 10) });

// ---------- janela ----------
let win;
const js = (code) => win.webContents.executeJavaScript(code);
const send = (name, data) => win.webContents.send('mail:event', name, data);
/** Espera a tela parar de pedir: nada pendente e nenhum pedido novo por `quiet` ms (o debounce da recarga é 400 ms). */
async function settle(quiet = 700, max = 8000) {
  const end = Date.now() + max;
  while (Date.now() < end) {
    if (!pending && Date.now() - lastCallAt >= quiet) return;
    await sleep(50);
  }
}
async function fresh(m) {
  model = m;
  calls.length = 0;
  ipc.length = 0;
  lastCallAt = Date.now();
  await win.loadFile(path.join(ROOT, 'src/renderer/mail/index.html'));
  // A tela pede as pastas e a Entrada logo que abre: espera os dois pedidos e o silêncio depois deles
  const end = Date.now() + 5000;
  while (Date.now() < end && !(calls.some((c) => c.method === 'folders') && calls.some((c) => c.method === 'list'))) await sleep(50);
  await settle();
}
const listCalls = (folder) => calls.filter((c) => c.method === 'list' && c.params.folder === folder);
const cursorsOf = (folder, from = 0) => listCalls(folder).slice(from).map((c) => c.params.cursor);
const foot = () => js(`(document.querySelector('#list .list-foot') || {}).textContent || ''`);
const rowCount = () => js(`document.querySelectorAll('#list .msg:not(.skeleton)').length`);
const listStateText = () => js(`(document.querySelector('#list .list-state') || {}).textContent || ''`);
const smoke = () => js('window.__mailSmoke.state()');
const click = (selector) => js(`(() => { const n = document.querySelector(${JSON.stringify(selector)}); if (!n) return false; n.click(); return true; })()`);
const head = () => js(`(() => { const h = document.getElementById('list-head'); return { title: (h.querySelector('h2') || {}).textContent || '', sub: (h.querySelector('.list-sub') || {}).textContent || '' }; })()`);
const callsOf = (method, from = 0) => calls.slice(from).filter((c) => c.method === method);
/** keydown sintético no elemento (seletor) ou no que tem o foco. */
const key = (k, opts = {}, selector = null) => js(`(() => { const t = ${selector ? `document.querySelector(${JSON.stringify(selector)})` : 'document.activeElement || document.body'}; t.dispatchEvent(new KeyboardEvent('keydown', Object.assign({ key: ${JSON.stringify(k)}, bubbles: true, cancelable: true }, ${JSON.stringify(opts)}))); })()`);
const scrollEnd = () => js(`(() => { const l = document.getElementById('list'); l.scrollTop = l.scrollHeight; l.dispatchEvent(new Event('scroll')); })()`);

/** Aviso de mudança na pasta, como o motor manda: a tela recarrega depois do debounce (400 ms). */
async function changed(folder) {
  send('changed', { folder });
  await sleep(550);
  await settle();
}

async function openFolder(p) {
  await click(`button.folder[data-path="${p}"]`);
  await settle();
}

// 1. Rodapé depois de 'changed'
async function scenario1() {
  console.log('== 1. rodapé: uma mensagem não entregue conta uma vez depois da recarga');
  await fresh({ folders: FOLDERS, data: { INBOX: INBOX(), Big: { uids: range(1, 120), refused: new Set([60]) } } });
  await openFolder('Big');
  await scrollEnd();
  await settle();
  const f1 = await foot();
  check('1ª página + "carregar mais": 99 linhas e "1 mensagem que o servidor não entregou"', (await rowCount()) === 99 && /\b1 mensagem que o servidor não entregou/.test(f1), { rows: await rowCount(), foot: f1 });
  const before1 = listCalls('Big').length;
  await changed('Big');
  const f1b = await foot();
  const new1 = listCalls('Big').slice(before1);
  check('depois do \'changed\': 1 recarga (limit 99), as mesmas 99 linhas e ainda "1 mensagem"', new1.length === 1 && !new1[0].params.cursor && new1[0].params.limit === 99 && (await rowCount()) === 99 && /\b1 mensagem que o servidor não entregou/.test(f1b) && !/2 mensagens/.test(f1b), { calls: new1.map((c) => [c.params.cursor, c.params.limit]), rows: await rowCount(), foot: f1b });
}

// 2. Páginas vazias seguidas e 'changed'
async function scenario2() {
  console.log('== 2. páginas sem nada: a rolagem automática para; \'changed\' não refaz as vazias');
  await fresh({ folders: FOLDERS, data: { INBOX: INBOX(), Big: { uids: range(1, 300), refused: new Set(range(101, 295)) } } });
  await openFolder('Big');
  const c2 = cursorsOf('Big');
  const f2 = await foot();
  check('abre: 1ª página + 3 vazias e para; rodapé com 195 e "Carregar mais"', c2.join(',') === ',1.251,1.201,1.151' && /195 mensagens que o servidor não entregou/.test(f2) && /Carregar mais/.test(f2), { cursors: c2, foot: f2 });
  const before2 = listCalls('Big').length;
  await changed('Big');
  await changed('Big');
  const new2 = cursorsOf('Big', before2);
  const f2b = await foot();
  check('dois \'changed\': só a 1ª página de novo (2 pedidos, sem cursor), rodapé igual', new2.length === 2 && new2.every((c) => !c) && /195 mensagens que o servidor não entregou/.test(f2b) && /Carregar mais/.test(f2b), { cursors: new2, foot: f2b });
  const before2c = listCalls('Big').length;
  await js(`Array.from(document.querySelectorAll('#list .list-foot button')).find((b) => /Carregar mais/.test(b.textContent)).click()`);
  await settle();
  check('"Carregar mais" continua de onde parou (1.101) e traz as mais antigas', cursorsOf('Big', before2c)[0] === '1.101' && (await rowCount()) >= 55, { cursors: cursorsOf('Big', before2c), rows: await rowCount() });
}

// 3. Pastas que não vieram
async function scenario3() {
  console.log('== 3. pastas que não vieram: Entrada, aviso estável, foco e "Tentando…"');
  await fresh({ foldersFail: true, folders: FOLDERS, data: { INBOX: INBOX(), Big: { uids: range(1, 20) } } });
  await js(`(() => { const e = document.querySelector('#folders .folders-error'); if (e) e.__marca = 1; })()`);
  send('unread', { inbox: 3 });
  await sleep(150);
  const s3 = await js(`(() => { const e = document.querySelector('#folders .folders-error'); const i = document.querySelector('#folders button.folder[data-path="INBOX"]'); return { aviso: !!e, mesmoNo: !!(e && e.__marca), role: e && e.getAttribute('role'), entrada: !!i, contagem: i && i.querySelector('.count').textContent }; })()`);
  check('Entrada com a contagem do \'unread\' e o mesmo aviso (role=alert) depois do evento', s3.aviso && s3.mesmoNo && s3.role === 'alert' && s3.entrada && s3.contagem === '3', s3);
  await js(`document.querySelector('#folders .folders-error button').focus()`);
  send('unread', { inbox: 4 });
  send('state', { state: 'online' });
  await sleep(150);
  const focus3 = await js(`(() => { const a = document.activeElement; return { texto: a && a.textContent, noAviso: !!(a && a.closest('.folders-error')), contagem: (document.querySelector('#folders button.folder[data-path="INBOX"] .count') || {}).textContent }; })()`);
  check('o foco no "Tentar de novo" continua lá depois de eventos', focus3.noAviso && focus3.texto === 'Tentar de novo' && focus3.contagem === '4', focus3);
  model.delay = (method) => (method === 'folders' ? 700 : 0);
  await click('#folders .folders-error button');
  await sleep(120);
  const trying = await js(`(() => { const b = document.querySelector('#folders .folders-error button'); return { texto: b.textContent, desabilitado: b.disabled, mesmoNo: !!document.querySelector('#folders .folders-error').__marca }; })()`);
  await settle();
  const after3 = await js(`(() => { const b = document.querySelector('#folders .folders-error button'); return b ? { texto: b.textContent, desabilitado: b.disabled } : null; })()`);
  check('"Tentar de novo" mostra "Tentando…" (desabilitado) e volta quando falha de novo', trying.texto === 'Tentando…' && trying.desabilitado && trying.mesmoNo && after3 && after3.texto === 'Tentar de novo' && !after3.desabilitado, { trying, after3 });
  model.foldersFail = false;
  model.delay = 0;
  await click('#folders .folders-error button');
  await settle();
  check('com o servidor de volta, as pastas aparecem e o aviso some', await js(`!document.querySelector('#folders .folders-error') && !!document.querySelector('#folders button.folder[data-path="Big"]')`));
}

// 4. Pasta listada que não abre
async function scenario4() {
  console.log('== 4. pasta listada que o servidor diz não existir');
  await fresh({ folders: FOLDERS, data: { INBOX: INBOX() } });
  await openFolder('Gone');
  const s4 = await smoke();
  const gone = await js(`(() => { const n = document.querySelector('#folders button.folder[data-path="Gone"]'); return n ? { aria: n.getAttribute('aria-disabled'), title: n.title, disabled: n.disabled } : null; })()`);
  check('volta para a Entrada com um aviso; a pasta fica marcada (aria-disabled, motivo no title)', s4.folder === 'INBOX' && s4.toasts.length === 1 && /não existe/.test(s4.toasts[0]) && !!gone && gone.aria === 'true' && !gone.disabled && /^O servidor não abre esta pasta/.test(gone.title), { folder: s4.folder, toasts: s4.toasts, gone });
  const before4 = listCalls('Gone').length;
  await openFolder('Gone');
  const s4b = await smoke();
  check('clicar de novo não repete o vaivém', listCalls('Gone').length === before4 && s4b.folder === 'INBOX' && s4b.toasts.length <= 1, { calls: listCalls('Gone').length - before4, folder: s4b.folder, toasts: s4b.toasts });
}

// 5. Painel de pastas
async function scenario5() {
  console.log('== 5. painel: título de grupo, nome fora do padrão, nomes iguais');
  const withTwin = FOLDERS.concat([
    { path: 'R&D', name: 'R&D', special: null, level: 0, unseen: null, total: null, noselect: true, unreachable: true },
    { path: 'R&D', name: 'R&D', special: null, level: 0, unseen: 2, total: 5, noselect: false },
  ]);
  await fresh({ folders: withTwin, data: { INBOX: INBOX(), 'R&D': { uids: range(1, 5) } } });
  const s5 = await js(`(() => {
    const group = Array.from(document.querySelectorAll('#folders .folder-group')).find((n) => n.textContent.trim() === '[Gmail]');
    const pd = document.querySelector('#folders button.folder[data-path="P&D"]');
    const twins = Array.from(document.querySelectorAll('#folders button.folder[data-path="R&D"]'));
    return {
      grupo: group ? { role: group.getAttribute('role'), level: group.getAttribute('aria-level'), tag: group.tagName } : null,
      botaoGrupo: !!document.querySelector('#folders button.folder[data-path="[Gmail]"]'),
      pd: pd ? { aria: pd.getAttribute('aria-disabled'), disabled: pd.disabled, title: pd.title } : null,
      gemeas: twins.map((n) => n.getAttribute('aria-disabled')),
    };
  })()`);
  check('"[Gmail]" é título (role=heading), não botão', !!s5.grupo && s5.grupo.role === 'heading' && s5.grupo.tag === 'DIV' && !s5.botaoGrupo, s5);
  check('"P&D" cru: botão focável (aria-disabled, não disabled) com o motivo no title', !!s5.pd && s5.pd.aria === 'true' && !s5.pd.disabled && /^O servidor usa um nome que o Palette não consegue abrir/.test(s5.pd.title), s5.pd);
  await click('#folders button.folder[data-path="P&D"]');
  await settle();
  check('clicar em "P&D" não abre nada', listCalls('P&D').length === 0 && (await smoke()).folder === 'INBOX', { calls: listCalls('P&D').length });
  check('"R&D" cru e "R&D" de verdade: dois itens, só um bloqueado', s5.gemeas.length === 2 && s5.gemeas.filter((a) => a === 'true').length === 1, s5.gemeas);
  await js(`Array.from(document.querySelectorAll('#folders button.folder[data-path="R&D"]')).find((n) => n.getAttribute('aria-disabled') !== 'true').click()`);
  await settle();
  check('o "R&D" de verdade abre a lista dele', (await smoke()).folder === 'R&D' && listCalls('R&D').length === 1 && (await rowCount()) === 5, { folder: (await smoke()).folder, calls: listCalls('R&D').length });
}

// 6. Erro no "carregar mais"
async function scenario6() {
  console.log('== 6. erro no "carregar mais": só o botão tenta de novo');
  await fresh({ folders: FOLDERS, failMore: { code: 'protocol', message: 'O servidor encerrou a conexão ao ler as mensagens desta pasta.' }, data: { INBOX: INBOX(), Big: { uids: range(1, 120) } } });
  await openFolder('Big');
  for (let i = 0; i < 4; i++) {
    await scrollEnd();
    await sleep(250);
  }
  await settle();
  const more6 = () => listCalls('Big').filter((c) => c.params.cursor).length;
  const f6 = await foot();
  check('quatro rolagens até o fim: um pedido só, e o erro com "Tentar de novo" no rodapé', more6() === 1 && /encerrou a conexão/.test(f6) && /Tentar de novo/.test(f6), { more: more6(), foot: f6 });
  await changed('Big');
  await scrollEnd();
  await settle();
  const f6b = await foot();
  check('depois de um \'changed\' e outra rolagem: ainda um pedido só, o erro continua', more6() === 1 && /encerrou a conexão/.test(f6b), { more: more6(), foot: f6b });
  await js(`Array.from(document.querySelectorAll('#list .list-foot button')).find((b) => /Tentar de novo/.test(b.textContent)).click()`);
  await settle();
  check('"Tentar de novo" pede de novo', more6() === 2, { more: more6() });
}

// 7. 1ª página toda recusada
async function scenario7() {
  console.log('== 7. 1ª página toda recusada');
  await fresh({ folders: FOLDERS, data: { INBOX: INBOX(), Big: { uids: range(1, 200), refused: new Set(range(101, 200)) } } });
  await openFolder('Big');
  const c7 = cursorsOf('Big');
  const f7 = await foot();
  check('continua sozinha até as mais antigas (2 vazias + 1) e conta as 100 não entregues', c7.join(',') === ',1.151,1.101' && (await rowCount()) === 50 && /100 mensagens que o servidor não entregou/.test(f7), { cursors: c7, rows: await rowCount(), foot: f7 });
  const before7 = listCalls('Big').length;
  await changed('Big');
  const new7 = cursorsOf('Big', before7);
  const f7b = await foot();
  check('\'changed\': só a 1ª página, as 50 linhas ficam e a conta continua 100', new7.length === 1 && !new7[0] && (await rowCount()) === 50 && /100 mensagens que o servidor não entregou/.test(f7b), { cursors: new7, rows: await rowCount(), foot: f7b });
}

// 8. Troca rápida de pasta
async function scenario8() {
  console.log('== 8. troca rápida de pasta com resposta lenta');
  await fresh({ folders: FOLDERS, data: { INBOX: INBOX(), Big: { uids: range(1, 120) } } });
  model.delay = 300;
  await js(`document.querySelector('#folders button.folder[data-path="Gone"]').click(); document.querySelector('#folders button.folder[data-path="Big"]').click();`);
  await settle(800);
  const s8 = await smoke();
  check('o not-found da pasta de antes não tira da pasta nova', s8.folder === 'Big' && s8.toasts.length === 0 && (await rowCount()) >= 50, { folder: s8.folder, toasts: s8.toasts, rows: await rowCount() });
}

// 9. Busca que achou, mas o servidor não entregou
async function scenario9() {
  console.log('== 9. busca com mensagens não entregues');
  await fresh({ folders: FOLDERS, data: { INBOX: INBOX() }, searchSkipped: 1 });
  await js(`(() => { const s = document.getElementById('search'); s.value = 'relatório'; s.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
  await settle();
  const s9 = await listStateText();
  check('a tela diz que achou 1 e o servidor não a entregou', /1 mensagem encontrada com “relatório”, mas o servidor não a entregou/.test(s9) && !/Nada encontrado/.test(s9), s9);
}

// 10. UIDVALIDITY nova
async function scenario10() {
  console.log('== 10. UIDVALIDITY nova: a recarga troca a lista inteira');
  await fresh({ folders: FOLDERS, data: { INBOX: INBOX(), Big: { v: '1', uids: range(1, 120) } } });
  await openFolder('Big');
  await scrollEnd();
  await settle();
  const rows10 = await rowCount();
  model.data.Big = { v: '2', uids: range(1, 30) };
  await changed('Big');
  const s10 = await smoke();
  const uids10 = s10.messages.map((m) => m.uid);
  check('depois da recarga: só as 30 da numeração nova, sem nada da antiga', rows10 === 100 && uids10.length === 30 && Math.max(...uids10) === 30 && !s10.hasMore, { antes: rows10, depois: uids10.length, maior: Math.max(...uids10), hasMore: s10.hasMore });
}

// 11. Sem o cursor do fim da página
async function scenario11() {
  console.log('== 11. cursorLost: o rodapé não diz "Fim da lista"');
  await fresh({ folders: FOLDERS, data: { INBOX: INBOX(), Lost: { uids: range(1, 80), cursorLost: true } } });
  await openFolder('Lost');
  const f11 = await foot();
  check('o rodapé diz que o servidor não informou as mais antigas', /não informou as mensagens mais antigas/.test(f11) && !/Fim da lista/.test(f11), f11);
}

// 12. Busca paginada
async function scenario12() {
  console.log('== 12. busca paginada');
  await fresh({ folders: FOLDERS, data: { INBOX: INBOX() }, searchData: { uids: range(1, 120) } });
  await js(`(() => { const s = document.getElementById('search'); s.value = 'relatório'; s.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
  await settle();
  const first = callsOf('search');
  const h12 = await head();
  check('1ª página: 50 resultados, sem cursor, e o total no cabeçalho', first.length >= 1 && first[0].params.limit === 50 && !first[0].params.cursor && first[0].params.query === 'relatório' && first[0].params.body === false && /120 encontradas/.test(h12.sub) && (await rowCount()) >= 50, { calls: first.map((c) => [c.params.cursor, c.params.limit]), head: h12, rows: await rowCount() });
  for (let i = 0; i < 3; i++) {
    await scrollEnd();
    await settle();
  }
  const cursors = callsOf('search').map((c) => c.params.cursor);
  const f12 = await foot();
  check('a rolagem continua a busca com o cursor até o fim (120 linhas, "Fim da lista")', cursors.join(',') === ',1.71,1.21' && (await rowCount()) === 120 && /Fim da lista/.test(f12) && /120 encontradas/.test((await head()).sub), { cursors, rows: await rowCount(), foot: f12 });
  await fresh({ folders: FOLDERS, data: { INBOX: INBOX() }, searchData: { uids: range(1, 120) }, searchNoTotal: true });
  await js(`(() => { const s = document.getElementById('search'); s.value = 'anexo'; s.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
  await settle();
  const sub = (await head()).sub;
  check('sem total do servidor: "50+ encontradas" enquanto há mais', /50\+ encontradas/.test(sub) || /\d+\+ encontradas/.test(sub), sub);
}

// 13. unsupported
async function scenario13() {
  console.log('== 13. busca que o servidor não aceita');
  await fresh({ folders: FOLDERS, data: { INBOX: INBOX() }, searchError: { code: 'unsupported', message: 'Este servidor não busca por etiqueta.' } });
  await js(`(() => { const s = document.getElementById('search'); s.value = 'x'; s.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
  await settle();
  const st = await listStateText();
  const buttons = await js(`Array.from(document.querySelectorAll('#list .list-state button'), (b) => b.textContent)`);
  check('título "O servidor não aceita esta busca", a mensagem do motor e "Limpar busca"', /O servidor não aceita esta busca/.test(st) && /não busca por etiqueta/.test(st) && buttons.join('|') === 'Limpar busca', { st, buttons });
  const before = listCalls('INBOX').length;
  await js(`document.querySelector('#list .list-state button').click()`);
  await settle();
  const s13 = await smoke();
  check('"Limpar busca" volta para a lista da pasta', s13.search === null && listCalls('INBOX').length === before + 1 && (await rowCount()) === 10, { search: s13.search, calls: listCalls('INBOX').length - before });
}

// 14. popMenu
async function scenario14() {
  console.log('== 14. popMenu');
  await fresh({ folders: FOLDERS, data: { INBOX: INBOX() } });
  await js(`(() => {
    window.__picked = [];
    const b = document.createElement('button'); b.id = 'menu-test'; b.textContent = '…'; b.style.position = 'fixed'; b.style.left = '300px'; b.style.top = '200px';
    document.body.append(b); b.focus();
    window.__openMenu = () => popMenu(b, [
      { label: 'Um', run: () => window.__picked.push('um') },
      '-',
      { label: 'Dois', disabled: true, run: () => window.__picked.push('dois') },
      { label: 'Três', detail: 'Pasta \\u202elixo', run: () => window.__picked.push('tres') },
      { label: 'Apagar', danger: true, run: () => window.__picked.push('apagar') },
    ], { label: 'Ações da pasta' });
    window.__openMenu();
    return true;
  })()`);
  const m1 = await js(`(() => { const m = document.querySelector('.popmenu'); return { role: m && m.getAttribute('role'), label: m && m.getAttribute('aria-label'), focus: document.activeElement.textContent, smoke: window.__mailSmoke.state().menu, bdi: !!(m && m.querySelector('bdi.detail')) }; })()`);
  check('abre com role=menu, o foco no 1º item e o detalhe num <bdi>', m1.role === 'menu' && m1.label === 'Ações da pasta' && m1.focus === 'Um' && m1.bdi && !!m1.smoke && m1.smoke.items.length === 4, m1);
  await key('ArrowDown');
  const f2 = await js('document.activeElement.textContent');
  await key('ArrowUp');
  await key('ArrowUp');
  const f3 = await js('document.activeElement.textContent');
  await key('t');
  const f4 = await js('document.activeElement.textContent');
  check('setas pulam o desabilitado e dão a volta; a inicial vai ao item', f2 === 'TrêsPasta \u202elixo' && f3 === 'Apagar' && f4 === 'TrêsPasta \u202elixo', { f2, f3, f4 });
  const before = calls.length;
  await key('Delete');
  await key('c');
  const leaked = calls.length - before;
  const composeOpen = (await smoke()).composeOpen;
  await key('Enter');
  const after = await js(`({ picked: window.__picked.slice(), open: !!document.querySelector('.popmenu'), focus: document.activeElement.id, smoke: window.__mailSmoke.state().menu })`);
  check('Delete e letras no menu não chegam à lista; Enter escolhe, fecha e devolve o foco', leaked === 0 && !composeOpen && after.picked.join() === 'tres' && !after.open && after.focus === 'menu-test' && after.smoke === null, { leaked, composeOpen, after });
  await js('window.__openMenu(), true');
  await key('Escape');
  const esc = await js(`({ open: !!document.querySelector('.popmenu'), focus: document.activeElement.id, picked: window.__picked.length })`);
  await js('window.__openMenu(), true');
  await js(`document.getElementById('list').dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))`);
  const outside = await js(`!!document.querySelector('.popmenu')`);
  await js('window.__openMenu(), true');
  await js(`document.querySelector('.popmenu [aria-disabled="true"]').click()`);
  const disabled = await js(`({ open: !!document.querySelector('.popmenu'), picked: window.__picked.length })`);
  await key('Escape');
  check('Esc fecha e devolve o foco; clicar fora fecha; o desabilitado não escolhe', !esc.open && esc.focus === 'menu-test' && esc.picked === 1 && !outside && disabled.open && disabled.picked === 1, { esc, outside, disabled });
}

// 15. Teclas com Shift
async function scenario15() {
  console.log('== 15. teclas: ⌘⇧Enter e Shift+S');
  await fresh({ folders: FOLDERS, data: { INBOX: INBOX() }, openable: true });
  await js(`openCompose({ mode: 'new', to: 'ana@exemplo.test', subject: 'Oi', text: 'Olá' }); true`);
  await js(`document.querySelector('#compose [name=body]').focus()`);
  const c0 = calls.length;
  // ⌘⇧Enter (1.6.0) abre o "Enviar mais tarde": não envia; Esc fecha o modal
  await key('Enter', { metaKey: true, shiftKey: true });
  await settle(300);
  const later1 = (await smoke()).modal;
  await key('Escape');
  await key('Enter', { ctrlKey: true, shiftKey: true }, '#compose [name=body]');
  await settle(300);
  const later2 = (await smoke()).modal;
  await key('Escape');
  await js(`document.querySelector('#compose [name=body]').focus()`);
  const shifted = callsOf('send', c0).length;
  await key('Enter', { metaKey: true });
  await settle(300);
  const sent = callsOf('send', c0).length;
  check('⌘⇧Enter e Ctrl+Shift+Enter não enviam (abrem o "Enviar mais tarde"); ⌘Enter envia', shifted === 0 && sent === 1 && later1 === 'schedule' && later2 === 'schedule', { shifted, sent, later1, later2 });
  await click('.msg[data-uid="10"]');
  await settle();
  await js('document.activeElement && document.activeElement.blur()');
  const f0 = calls.length;
  await key('S', { shiftKey: false }, 'body');
  await settle(300);
  const caps = callsOf('setFlags', f0).map((c) => c.params);
  await key('S', { shiftKey: true }, 'body');
  await settle(300);
  const shiftS = callsOf('setFlags', f0).length - caps.length;
  await key('U', { shiftKey: true }, 'body');
  await settle(300);
  const shiftU = callsOf('setFlags', f0).length - caps.length;
  await key('s', {}, 'body');
  await settle(300);
  const all = callsOf('setFlags', f0).map((c) => c.params);
  check('S sem Shift (Caps Lock) põe a estrela; Shift+S e Shift+U não mexem na estrela (são os filtros); s tira a estrela', caps.length === 1 && caps[0].add.join() === '\\Flagged' && caps[0].uids.join() === '10' && shiftS === 0 && shiftU === 0 && all.length === 2 && all[1].remove.join() === '\\Flagged', { caps, shiftS, shiftU, all });
}

// 16. Seletor de pasta
async function scenario16() {
  console.log('== 16. seletor de pasta');
  const folders = FOLDERS.concat([{ path: 'Arquivo/Fiscal', name: 'Fiscal', special: null, level: 1, unseen: 0, total: 1, noselect: false }, { path: 'Orçamentos', name: 'Orçamentos', special: null, level: 0, unseen: 0, total: 1, noselect: false }]);
  await fresh({ folders, data: { INBOX: INBOX() } });
  await js(`window.__fp = undefined; pickFolder().then((p) => { window.__fp = p; }); true`);
  const p1 = await js(`(() => {
    const opts = Array.from(document.querySelectorAll('#folder-pick-list [role=option]'), (o) => o.dataset.path);
    const heads = Array.from(document.querySelectorAll('#folder-pick-list .fpick-head'), (h) => h.textContent);
    return { kind: window.__mailSmoke.state().modal, opts, heads, focus: document.activeElement.id, active: document.getElementById('folder-filter').getAttribute('aria-activedescendant') };
  })()`);
  check('sem a pasta aberta, as \\Noselect e as que não abrem; "[Gmail]" como título', p1.kind === 'folder-picker' && !p1.opts.includes('INBOX') && !p1.opts.includes('[Gmail]') && !p1.opts.includes('P&D') && p1.opts.includes('[Gmail]/Importante') && p1.heads.includes('[Gmail]') && p1.focus === 'folder-filter' && !!p1.active, p1);
  const typeIn = (text) => js(`(() => { const f = document.getElementById('folder-filter'); f.value = ${JSON.stringify(text)}; f.dispatchEvent(new Event('input')); })()`);
  await typeIn('orcam');
  const p2 = await js(`Array.from(document.querySelectorAll('#folder-pick-list [role=option]'), (o) => o.dataset.path)`);
  await typeIn('fisc');
  const p3 = await js(`Array.from(document.querySelectorAll('#folder-pick-list [role=option]'), (o) => o.textContent)`);
  await typeIn('zzz');
  const p4 = await js(`(document.querySelector('#folder-pick-list .fpick-empty') || {}).textContent || ''`);
  check('filtro sem acento; subpasta filtrada mostra o caminho; nada achado diz o termo', p2.join() === 'Orçamentos' && p3.length === 1 && /Fiscal/.test(p3[0]) && /Arquivo\/Fiscal/.test(p3[0]) && p4 === 'Nenhuma pasta com “zzz”.', { p2, p3, p4 });
  await typeIn('');
  await key('ArrowDown', {}, '#folder-filter');
  const chosen = await js(`document.getElementById(document.getElementById('folder-filter').getAttribute('aria-activedescendant')).dataset.path`);
  await key('Enter', {}, '#folder-filter');
  await sleep(50);
  const r1 = await js('window.__fp');
  await js(`window.__fp = undefined; pickFolder({ exclude: [] }).then((p) => { window.__fp = p; }); true`);
  const withInbox = await js(`Array.from(document.querySelectorAll('#folder-pick-list [role=option]'), (o) => o.dataset.path).includes('INBOX')`);
  await key('Escape', {}, '#folder-filter');
  await sleep(50);
  const r2 = await js('window.__fp');
  check('setas + Enter escolhem; exclude vazio mostra a Entrada; Esc devolve null', typeof r1 === 'string' && r1 === chosen && withInbox && r2 === null && (await smoke()).modal === null, { r1, chosen, withInbox, r2 });
}

// 17. toast com ação, RowModel e composeParts
async function scenario17() {
  console.log('== 17. toast com ação, RowModel, composeParts');
  await fresh({ folders: FOLDERS, data: { INBOX: INBOX() } });
  await js(`window.__undo = 0; toast('Agendado', { action: { label: 'Desfazer', run: () => { window.__undo++; } } }); true`);
  await js(`document.querySelector('#toasts .toast-action').click(); document.querySelector('#toasts .toast-action') && document.querySelector('#toasts .toast-action').click();`);
  const t17 = await js(`({ undo: window.__undo, leaving: !!document.querySelector('#toasts .toast.leaving') })`);
  check('o botão do aviso roda a ação uma vez e tira o aviso', t17.undo === 1 && t17.leaving, t17);
  const r17 = await js(`(() => {
    const m = (uid, from, seen = true, extra = {}) => Object.assign({ uid, subject: 'Re: Plano', from, to: [{ name: 'Eu', address: 'eu@exemplo.test' }], date: new Date(Date.UTC(2026, 0, 1) + uid * 60000).toISOString(), seen, flagged: false, answered: false, hasAttachments: false }, extra);
    const ana = { name: 'Ana Souza', address: 'ana@exemplo.test' };
    const eu = { name: 'Eu', address: 'eu@exemplo.test' };
    const one = messageRow(m(7, ana, false), false);
    const conv = conversationRow([m(9, ana), m(3, ana), m(5, eu, false, { hasAttachments: true })], false);
    const single = conversationRow([m(4, ana)], false);
    const job = scheduledRow({ id: 'abc', to: [ana], subject: 'Plano', sendAt: '2026-12-09T11:00:00Z' }, 'Agendado');
    return { one: [one.key, one.uids, one.unread, one.count, one.who], conv: [conv.key, conv.uids, conv.count, conv.who, conv.unread, conv.attach], single: single.key, job: [job.key, job.uids, job.who, job.status], label: conv.label };
  })()`);
  check('RowModel: mensagem, conversa (chave e data-uid da mais nova, "Ana, você") e agendado', JSON.stringify(r17.one) === JSON.stringify(['u:7', [7], true, 1, 'Ana Souza']) && JSON.stringify(r17.conv) === JSON.stringify(['u:9', [9, 5, 3], 3, 'Ana, você', true, true]) && r17.single === 'u:4' && JSON.stringify(r17.job) === JSON.stringify(['j:abc', [], 'Para: Ana Souza', 'Agendado']) && /^Conversa com 3 mensagens, 1 não lida\./.test(r17.label), r17);
  const rowAttrs = await js(`(() => { const r = document.querySelector('#list .msg[data-uid="10"]'); return r ? { key: r.dataset.key, uids: r.dataset.uids || null, count: r.querySelector('.msg-count').hidden } : null; })()`);
  check('a linha da lista leva data-key "u:<uid>" e data-uid (sem data-uids nem contador numa mensagem só)', !!rowAttrs && rowAttrs.key === 'u:10' && rowAttrs.uids === null && rowAttrs.count === true, rowAttrs);
  const parts = await js(`(() => {
    state.info.signature = 'Eu · Financeiro';
    const reply = '\\nObrigado!\\n\\n-- \\nEu · Financeiro\\n\\nEm 1 de jan., Ana escreveu:\\n> oi\\n> -- \\n> Ana';
    const fwd = 'Veja abaixo\\n\\n-- \\nEu · Financeiro\\n\\n---------- Mensagem encaminhada ----------\\nDe: Ana\\n\\ntexto\\n-- \\nAna';
    const edited = 'Oi\\n\\n-- \\nEu (editada)\\n\\n> citado';
    const none = 'Só texto\\n> não é citação final\\nfim';
    const a = composeParts(reply); const b = composeParts(fwd); const c = composeParts(edited); const d = composeParts(none);
    state.info.signature = '';
    return { a: [a.body, a.sigBlock, a.quote.split('\\n')[0], a.sigExact], b: [b.body, b.sigBlock, b.quote.split('\\n')[0], b.sigExact], c: [c.body, c.sigBlock, c.quote, c.sigExact], d: [d.body, d.sigBlock, d.quote, d.sigAt, d.quoteAt] };
  })()`);
  check('composeParts: corpo, assinatura e citação (resposta, encaminhar, assinatura editada, sem nada)',
    JSON.stringify(parts.a) === JSON.stringify(['Obrigado!', '-- \nEu · Financeiro', 'Em 1 de jan., Ana escreveu:', true])
    && JSON.stringify(parts.b) === JSON.stringify(['Veja abaixo', '-- \nEu · Financeiro', '---------- Mensagem encaminhada ----------', true])
    && JSON.stringify(parts.c) === JSON.stringify(['Oi', '-- \nEu (editada)', '> citado', false])
    && JSON.stringify(parts.d) === JSON.stringify(['Só texto\n> não é citação final\nfim', '', '', -1, -1]), parts);
}

// 18. folder-changed
async function scenario18() {
  console.log('== 18. pasta renomeada ou apagada (folder-changed)');
  const folders = FOLDERS.concat([{ path: 'Big/Sub', name: 'Sub', special: null, level: 1, unseen: 0, total: 3, noselect: false, delimiter: '/' }]).map((f) => (f.path === 'Big' ? { ...f, delimiter: '/' } : f));
  await fresh({ folders, data: { INBOX: INBOX(), Big: { uids: range(1, 20) }, 'Big/Sub': { uids: range(1, 3) } } });
  await openFolder('Big/Sub');
  await js(`openCompose({ mode: 'reply', to: 'ana@exemplo.test', subject: 'Re: x', text: 'oi', replyTo: { folder: 'Big', uid: 5 } }); true`);
  model.folders = FOLDERS.map((f) => (f.path === 'Big' ? { ...f, path: 'Grande', name: 'Grande', delimiter: '/' } : f)).concat([{ path: 'Grande/Sub', name: 'Sub', special: null, level: 1, unseen: 0, total: 3, noselect: false, delimiter: '/' }]);
  model.data.Grande = model.data.Big;
  model.data['Grande/Sub'] = model.data['Big/Sub'];
  delete model.data.Big;
  delete model.data['Big/Sub'];
  send('folder-changed', { from: 'Big', to: 'Grande' });
  await settle();
  const s1 = await smoke();
  const reply = await js('state.compose && state.compose.replyTo');
  check('renomeada: a subpasta aberta e o editor seguem o caminho novo', s1.folder === 'Grande/Sub' && listCalls('Grande/Sub').length === 1 && !!reply && reply.folder === 'Grande' && reply.uid === 5 && !!(await js(`!!document.querySelector('#folders button.folder[data-path="Grande"]')`)), { folder: s1.folder, reply });
  send('folder-changed', { from: 'Grande', to: null });
  await settle();
  const s2 = await smoke();
  const reply2 = await js('state.compose && state.compose.replyTo');
  check('apagada: volta para a Entrada e o editor perde a referência', s2.folder === 'INBOX' && reply2 === null, { folder: s2.folder, reply2 });
  send('folder-changed', { from: 123, to: 'x' });
  send('folder-changed', null);
  await settle();
  check('evento malformado não faz nada', (await smoke()).folder === 'INBOX');
}

// ---------- 19-23. (1.6.0) gerenciar pastas ----------
const FOLDERS2 = [
  { path: 'INBOX', name: 'Entrada', special: 'inbox', level: 0, unseen: 5, total: 10, noselect: false, delimiter: '/', parent: null },
  { path: 'Trash', name: 'Lixeira', special: 'trash', level: 0, unseen: 0, total: 0, noselect: false, delimiter: '/', parent: null },
  { path: '[Gmail]', name: '[Gmail]', special: null, level: 0, unseen: null, total: null, noselect: true, delimiter: '/', parent: null },
  { path: '[Gmail]/Importante', name: 'Importante', special: null, level: 1, unseen: 0, total: 1, noselect: false, delimiter: '/', parent: '[Gmail]' },
  { path: 'Big', name: 'Big', special: null, level: 0, unseen: 0, total: 20, noselect: false, delimiter: '/', parent: null },
  { path: 'Lost', name: 'Lost', special: null, level: 0, unseen: 0, total: 80, noselect: false, delimiter: '/', parent: null },
  { path: 'Lost/Sub', name: 'Sub', special: null, level: 1, unseen: 0, total: 0, noselect: false, delimiter: '/', parent: 'Lost' },
  { path: 'P&D', name: 'P&D', special: null, level: 0, unseen: null, total: null, noselect: true, unreachable: true, delimiter: '/', parent: null },
];
/** Modelo com os métodos de pasta: cria/renomeia/apaga na lista em memória e avisa 'folder-changed' como o main. */
function folderModel(extra = {}) {
  const m = { folders: FOLDERS2.map((f) => ({ ...f })), data: { INBOX: INBOX(), Big: { uids: range(1, 20) }, Lost: { uids: range(1, 80) }, 'Lost/Sub': { uids: [] }, Trash: { uids: [] }, '[Gmail]/Importante': { uids: [1] } }, openable: true, ...extra };
  m.handlers = {
    createFolder(p) {
      if (m.createError) return { ok: false, error: m.createError };
      const path = p.parent ? `${p.parent}/${p.name}` : p.name;
      const parent = p.parent ? m.folders.find((f) => f.path === p.parent) : null;
      m.folders.push({ path, name: p.name, special: null, level: parent ? parent.level + 1 : 0, unseen: 0, total: 0, noselect: false, delimiter: '/', parent: p.parent || null });
      m.data[path] = { uids: [] };
      return { ok: true, value: { path } };
    },
    renameFolder(p) {
      const to = p.parent === undefined ? p.folder.replace(/[^/]+$/, p.name) : p.parent ? `${p.parent}/${p.name}` : p.name;
      const moved = [];
      for (const f of m.folders) {
        if (f.path !== p.folder && !f.path.startsWith(`${p.folder}/`)) continue;
        const from = f.path;
        f.path = to + from.slice(p.folder.length);
        if (from === p.folder) f.name = p.name;
        moved.push({ from, to: f.path });
        m.data[f.path] = m.data[from];
      }
      for (const x of moved) send('folder-changed', x);
      return { ok: true, value: { path: to, from: p.folder, moved } };
    },
    async deleteFolder(p) {
      if (p.dryRun) return { ok: true, value: m.plan || { mode: 'trash', messages: 80, subfolders: 1 } };
      await sleep(m.deleteDelay || 0);
      const gone = m.folders.filter((f) => f.path === p.folder || f.path.startsWith(`${p.folder}/`)).map((f) => f.path).reverse();
      m.folders = m.folders.filter((f) => !gone.includes(f.path));
      for (const from of gone) send('folder-changed', { from, to: null });
      return { ok: true, value: { mode: (m.plan || {}).mode || 'trash', messages: p.expect, subfolders: gone.length - 1, moved: gone.map((from) => ({ from, to: null })) } };
    },
    async markFolderRead(p) {
      await sleep(m.markDelay || 0);
      if (m.markError) return { ok: false, error: m.markError };
      // Como o servidor depois do STORE: a recarga das pastas já vem com 0 não lidas
      const f = m.folders.find((x) => x.path === p.folder);
      if (f && typeof f.unseen === 'number') f.unseen = 0;
      return { ok: true, value: { count: 5 } };
    },
    move(p) {
      return { ok: true, value: { to: p.to } };
    },
  };
  return m;
}
const rowMore = (p) => js(`(() => { const b = Array.from(document.querySelectorAll('#folders button.folder')).find((n) => n.dataset.path === ${JSON.stringify(p)}); const m = b && b.closest('.folder-row').querySelector('.folder-more'); if (!m || m.hidden) return false; m.click(); return true; })()`);
const menuPick = (label) => js(`(() => { const i = Array.from(document.querySelectorAll('.popmenu-item')).find((n) => n.querySelector('.lbl').textContent === ${JSON.stringify(label)}); if (!i) return false; i.click(); return true; })()`);
const setValue = (selector, value) => js(`(() => { const n = document.querySelector(${JSON.stringify(selector)}); n.value = ${JSON.stringify(value)}; n.dispatchEvent(new Event(n.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })); return true; })()`);
const lastToast = async () => (await smoke()).toasts.slice(-1)[0] || '';

// 19. Painel e menu
async function scenario19() {
  console.log('== 19. painel: "Pastas" com +, "…" por pasta e o menu (clique, botão direito, Shift+F10)');
  await fresh(folderModel());
  const pane = await js(`(() => ({
    label: (document.querySelector('#folders .folders-label span') || {}).textContent,
    add: !!document.querySelector('#folders .folders-label .folder-add[aria-label="Nova pasta"]'),
    more: Array.from(document.querySelectorAll('#folders .folder-row')).filter((r) => !r.querySelector('.folder-more').hidden).map((r) => r.querySelector('.folder').dataset.path),
    moreLabel: (document.querySelector('#folders .folder[data-path="Big"]').closest('.folder-row').querySelector('.folder-more') || {}).getAttribute('aria-label'),
    groupMore: !!document.querySelector('#folders .folder-group .folder-more'),
  }))()`);
  check('"Pastas" com o +; "…" nas que têm ação (não em "P&D" nem no título "[Gmail]")', pane.label === 'Pastas' && pane.add && !pane.more.includes('P&D') && pane.more.includes('Big') && pane.more.includes('INBOX') && !pane.groupMore && pane.moreLabel === 'Ações da pasta Big', pane);
  await rowMore('INBOX');
  const inbox = (await smoke()).menu;
  await key('Escape', {}, '.popmenu');
  await rowMore('Trash');
  const trash = (await smoke()).menu;
  await key('Escape', {}, '.popmenu');
  await rowMore('Big');
  const big = (await smoke()).menu;
  await key('Escape', {}, '.popmenu');
  check('itens: Entrada e Lixeira só "Marcar tudo como lida"; comum com os quatro', JSON.stringify(inbox && inbox.items) === '["Marcar todas como lidas"]' && JSON.stringify(trash && trash.items) === '["Marcar todas como lidas"]' && JSON.stringify(big && big.items) === '["Nova subpasta…","Renomear ou mover…","Marcar todas como lidas","Apagar pasta…"]', { inbox, trash, big });
  const right = await js(`(() => { const b = document.querySelector('#folders .folder[data-path="Lost"]'); const r = b.getBoundingClientRect(); const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 20, clientY: r.top + 10 }); const notPrevented = b.dispatchEvent(ev); return { prevented: !notPrevented }; })()`);
  const rightMenu = (await smoke()).menu;
  await key('Escape', {}, '.popmenu');
  await js(`document.querySelector('#folders .folder[data-path="Big"]').focus()`);
  await key('F10', { shiftKey: true });
  const kb = await js(`(() => ({ menu: !!document.querySelector('.popmenu'), focus: document.activeElement && document.activeElement.textContent }))()`);
  await key('Escape', {}, '.popmenu');
  const back = await js(`document.activeElement && document.activeElement.classList.contains('folder-more')`);
  check('botão direito abre o menu (e segura o da página); Shift+F10 abre com o foco no 1º item; Esc devolve o foco', right.prevented && !!rightMenu && rightMenu.items.length === 4 && kb.menu && kb.focus === 'Nova subpasta…' && back, { right, rightMenu, kb, back });
}

// 20. Criar
async function scenario20() {
  console.log('== 20. criar pasta: validação no modal, Criar, erro do servidor no modal');
  const m = folderModel();
  await fresh(m);
  await click('#folders .folder-add');
  let s = await smoke();
  const opts = await js(`Array.from(document.querySelectorAll('#folder-parent option')).map((o) => o.value)`);
  // "[Gmail]" aqui é só a mãe implícita de uma pasta comum (não guarda especiais): recebe subpasta, como no motor
  check('"+" abre "Nova pasta" com "Dentro de" = no topo + as comuns que aceitam subpasta (sem especiais nem "P&D")', s.modal === 'folder-create' && JSON.stringify(opts) === JSON.stringify(['', '[Gmail]', '[Gmail]/Importante', 'Big', 'Lost', 'Lost/Sub']), { modal: s.modal, opts });
  const before = callsOf('createFolder').length;
  for (const [name, re] of [['a/b', /separador/], ['  ', /Dê um nome/], ['x*y', /\* %/], ['Lixeira', /Já existe/], ['big', /Já existe/], ['Entrada', /Já existe|reservado/]]) {
    await setValue('#folder-name', name);
    await click('#folder-ok');
    s = await smoke();
    if (!(s.modal === 'folder-create' && re.test(s.modalError || ''))) {
      check(`nome "${name}" recusado no modal`, false, s.modalError);
      break;
    }
  }
  check('nomes inválidos ficam no modal, sem pedido ao motor', callsOf('createFolder').length === before && (await smoke()).modal === 'folder-create');
  await setValue('#folder-name', 'Nova');
  await setValue('#folder-parent', 'Big');
  await click('#folder-ok');
  await settle();
  s = await smoke();
  const req = callsOf('createFolder').pop();
  check('Criar: pedido com nome e pai; toast; modal fecha; pastas recarregam; a pasta aberta não muda', !!req && req.params.name === 'Nova' && req.params.parent === 'Big' && s.modal === null && s.toasts.includes('Pasta “Nova” criada') && s.folders.some((f) => f.path === 'Big/Nova' && f.parent === 'Big' && f.level === 1) && s.folder === 'INBOX', { req, s: { modal: s.modal, toasts: s.toasts, folder: s.folder } });
  m.createError = { code: 'protocol', message: 'Sem permissão para mexer nesta pasta.' };
  await click('#folders .folder-add');
  await setValue('#folder-name', 'Proibida');
  await click('#folder-ok');
  await settle();
  s = await smoke();
  check('erro do motor: fica no modal (modalError) e o botão volta', s.modal === 'folder-create' && s.modalError === 'Sem permissão para mexer nesta pasta.' && (await js(`document.getElementById('folder-ok').disabled === false && document.getElementById('folder-ok').textContent === 'Criar'`)), { modal: s.modal, err: s.modalError });
  await key('Escape');
  m.createError = null;
  await rowMore('Big');
  await menuPick('Nova subpasta…');
  const sub = await js(`({ modal: window.__mailSmoke.state().modal, parent: document.getElementById('folder-parent').value })`);
  check('"Nova subpasta…" abre com o pai escolhido', sub.modal === 'folder-create' && sub.parent === 'Big', sub);
  await key('Escape');
}

// 21. Renomear / mover
async function scenario21() {
  console.log('== 21. renomear ou mover: pelo menu e pelo teclado; a pasta aberta segue o nome novo');
  const m = folderModel();
  await fresh(m);
  await openFolder('Big');
  await rowMore('Big');
  await menuPick('Renomear ou mover…');
  const form = await js(`({ modal: window.__mailSmoke.state().modal, name: document.getElementById('folder-name').value, parent: document.getElementById('folder-parent').value, opts: Array.from(document.querySelectorAll('#folder-parent option')).map((o) => o.value) })`);
  check('modal com o nome atual e "no topo"; sem a própria pasta no "Dentro de"', form.modal === 'folder-rename' && form.name === 'Big' && form.parent === '' && !form.opts.includes('Big'), form);
  await setValue('#folder-name', 'Grande');
  await click('#folder-ok');
  await settle();
  let s = await smoke();
  const req = callsOf('renameFolder').pop();
  check('Salvar: sem mexer no "Dentro de" vai sem parent; toast "renomeada"; a pasta aberta segue o caminho novo', !!req && req.params.folder === 'Big' && req.params.name === 'Grande' && !('parent' in req.params) && s.folder === 'Grande' && s.toasts.includes('Pasta “Grande” renomeada') && s.folders.some((f) => f.path === 'Grande'), { req, folder: s.folder, toasts: s.toasts });
  // Teclado: Shift+F10 na pasta, setas e Enter
  await js(`document.querySelector('#folders .folder[data-path="Lost"]').focus()`);
  await key('F10', { shiftKey: true });
  await key('ArrowDown', {}, '.popmenu');
  await key('Enter', {}, '.popmenu');
  s = await smoke();
  const kb = await js(`({ name: (document.getElementById('folder-name') || {}).value })`);
  await setValue('#folder-parent', 'Grande');
  await click('#folder-ok');
  await settle();
  s = await smoke();
  const req2 = callsOf('renameFolder').pop();
  check('pelo teclado: "Renomear ou mover…" e mover para dentro de outra (parent no pedido; toast "movida")', kb.name === 'Lost' && req2.params.folder === 'Lost' && req2.params.parent === 'Grande' && s.toasts.includes('Pasta “Lost” movida') && s.folders.some((f) => f.path === 'Grande/Lost/Sub'), { kb, req2: req2 && req2.params, toasts: s.toasts });
  await rowMore('Grande');
  await menuPick('Renomear ou mover…');
  await setValue('#folder-parent', 'Grande/Lost');
  const inner = await js(`Array.from(document.querySelectorAll('#folder-parent option')).map((o) => o.value)`);
  check('"Dentro de" não oferece as filhas da própria pasta', !inner.includes('Grande/Lost') && !inner.includes('Grande/Lost/Sub'), inner);
  await key('Escape');
}

// 22. Apagar
async function scenario22() {
  console.log('== 22. apagar pasta: plano, confirmação que começa no Cancelar, "Apagando…", nome digitado sem Lixeira');
  const m = folderModel({ deleteDelay: 600 });
  await fresh(m);
  await openFolder('Lost/Sub');
  await rowMore('Lost');
  await menuPick('Apagar pasta…');
  await settle();
  const dry = callsOf('deleteFolder').pop();
  const modal = await js(`(() => ({ kind: window.__mailSmoke.state().modal, title: document.getElementById('modal-title').textContent, text: Array.from(document.querySelectorAll('#modal-root .modal-text'), (n) => n.textContent), focus: document.activeElement && document.activeElement.id, bdi: !!document.querySelector('#modal-title bdi') }))()`);
  check('plano (dryRun) e confirmação: Lixeira, 1 subpasta, foco no Cancelar, nome num <bdi>', dry && dry.params.dryRun === true && modal.kind === 'folder-delete' && modal.title === 'Apagar a pasta “Lost”?' && /80 mensagens vão para a Lixeira/.test(modal.text[0]) && /1 subpasta/.test(modal.text[1]) && modal.focus === 'confirm-cancel' && modal.bdi, { dry: dry && dry.params, modal });
  await click('#confirm-ok');
  await sleep(150);
  const busy = await smoke();
  const busyText = await js(`(document.querySelector('#folders .folder[data-path="Lost"] .count') || {}).textContent`);
  await settle();
  const s = await smoke();
  const del = callsOf('deleteFolder').pop();
  check('apagando: "Apagando…" na pasta; o pedido leva o modo confirmado; depois o toast e a Entrada (a subpasta aberta saiu)', busy.busyFolders.includes('Lost') && busyText === 'Apagando…' && del.params.expect === 80 && del.params.mode === 'trash' && s.toasts.includes('Pasta apagada · 80 mensagens na Lixeira') && s.folder === 'INBOX' && !s.folders.some((f) => f.path.startsWith('Lost')) && !s.busyFolders.length, { busy: busy.busyFolders, busyText, del: del.params, toasts: s.toasts, folder: s.folder });
  // Sem Lixeira: só com o nome digitado
  m.plan = { mode: 'forever', messages: 20, subfolders: 0 };
  await rowMore('Big');
  await menuPick('Apagar pasta…');
  await settle();
  const f1 = await js(`({ disabled: document.getElementById('confirm-ok').disabled, label: document.getElementById('confirm-ok').textContent, text: document.querySelector('#modal-root .modal-text').textContent })`);
  await setValue('#folder-confirm-name', 'big');
  const f2 = await js(`document.getElementById('confirm-ok').disabled`);
  await setValue('#folder-confirm-name', 'Big');
  const f3 = await js(`document.getElementById('confirm-ok').disabled`);
  await key('Escape');
  check('sem Lixeira: "para sempre" e o botão só habilita com o nome exato', f1.disabled && f1.label === 'Apagar para sempre' && /para sempre/.test(f1.text) && f2 === true && f3 === false, { f1, f2, f3 });
  // Editor que responde uma mensagem da pasta: recusa antes de perguntar
  const n = callsOf('deleteFolder').length;
  await js(`openCompose({ mode: 'reply', to: 'ana@exemplo.test', subject: 'Re: x', text: 'oi', replyTo: { folder: 'Big', uid: 5 } }); true`);
  await rowMore('Big');
  await menuPick('Apagar pasta…');
  await settle();
  check('com o editor usando uma mensagem da pasta: aviso e nenhum pedido', callsOf('deleteFolder').length === n && /Envie ou descarte o e-mail/.test(await lastToast()) && (await smoke()).modal === null, await lastToast());
}

// 23. Mover, arrastar e marcar como lida
async function scenario23() {
  console.log('== 23. mover (V e botão Mover, "Nova pasta…"), arrastar para a pasta e marcar tudo como lida');
  const m = folderModel();
  await fresh(m);
  await click('#list .msg[data-uid="10"]');
  await settle();
  const button = await js(`!!document.querySelector('#reader-actions [data-action="moveTo"][title="Mover para outra pasta (V)"]')`);
  await js(`document.body.focus()`);
  await key('v', {}, '#list');
  let s = await smoke();
  const opts = await js(`Array.from(document.querySelectorAll('#folder-pick-list .fpick-opt')).map((o) => o.dataset.path)`);
  check('V abre "Mover para…" sem a pasta aberta e sem as que não abrem; o leitor tem o botão Mover', button && s.modal === 'folder-picker' && !opts.includes('INBOX') && !opts.includes('P&D') && opts.includes('Big'), { button, modal: s.modal, opts });
  await setValue('#folder-filter', 'bi');
  await key('Enter', {}, '#folder-filter');
  await settle();
  s = await smoke();
  const mv = callsOf('move').pop();
  check('Enter move: { folder: "Big" } e toast com o nome', !!mv && JSON.stringify(mv.params.to) === '{"folder":"Big"}' && JSON.stringify(mv.params.uids) === '[10]' && s.toasts.includes('Movida para “Big”'), { mv: mv && mv.params, toasts: s.toasts });
  // "Nova pasta…": cria com o nome do filtro e move
  await click('#list .msg[data-uid="9"]');
  await settle();
  await click('#reader-actions [data-action="moveTo"]');
  await setValue('#folder-filter', 'Projetos 2027');
  await click('#fpick-new');
  const prefilled = await js(`({ modal: window.__mailSmoke.state().modal, name: (document.getElementById('folder-name') || {}).value })`);
  await click('#folder-ok');
  await settle();
  s = await smoke();
  const mv2 = callsOf('move').pop();
  check('"Nova pasta…" leva o filtro como nome, cria e move para ela', prefilled.modal === 'folder-create' && prefilled.name === 'Projetos 2027' && JSON.stringify(mv2.params.to) === '{"folder":"Projetos 2027"}' && s.toasts.includes('Movida para “Projetos 2027”'), { prefilled, mv2: mv2 && mv2.params, toasts: s.toasts });
  // Arrastar: só o tipo próprio; solto numa pasta move; text/plain ou uid de fora não
  const drag = await js(`(() => {
    const row = document.querySelector('#list .msg[data-uid="8"]');
    const dt = new DataTransfer();
    row.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
    const types = Array.from(dt.types);
    const target = document.querySelector('#folders .folder[data-path="Lost"]');
    const over = new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt });
    target.dispatchEvent(over);
    const highlighted = target.classList.contains('drop-target');
    target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
    return { types, prevented: over.defaultPrevented, effect: dt.dropEffect, highlighted, after: target.classList.contains('drop-target') };
  })()`);
  await settle();
  const mv3 = callsOf('move').pop();
  check('arrastar: a linha leva só application/x-palette-mail; a pasta destaca e recebe', JSON.stringify(drag.types) === '["application/x-palette-mail"]' && drag.prevented && drag.highlighted && !drag.after && JSON.stringify(mv3.params.to) === '{"folder":"Lost"}' && JSON.stringify(mv3.params.uids) === '[8]', { drag, mv3: mv3 && mv3.params });
  const moves = callsOf('move').length;
  const singlePrevented = await js(`(() => {
    const target = document.querySelector('#folders .folder[data-path="Big"]');
    const plain = new DataTransfer();
    plain.setData('text/plain', '{"folder":"INBOX","uids":[7]}');
    target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: plain }));
    const alien = new DataTransfer();
    alien.setData('application/x-palette-mail', JSON.stringify({ folder: 'INBOX', uids: [999] }));
    target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: alien }));
    const other = new DataTransfer();
    other.setData('application/x-palette-mail', JSON.stringify({ folder: 'Big', uids: [7] }));
    target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: other }));
    const self = new DataTransfer();
    self.setData('application/x-palette-mail', JSON.stringify({ folder: 'INBOX', uids: [7] }));
    document.querySelector('#folders .folder[data-path="INBOX"]').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: self }));
    document.body.classList.add('single');
    const dt = new DataTransfer();
    const start = new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt });
    document.querySelector('#list .msg[data-uid="7"]').dispatchEvent(start);
    document.body.classList.remove('single');
    return start.defaultPrevented;
  })()`);
  await settle();
  check('ignorados: só text/plain, uid fora da lista, de outra pasta, na própria pasta; na coluna única o dragstart é cancelado', callsOf('move').length === moves && singlePrevented === true, { singlePrevented });
  // Marcar tudo como lida: otimista, volta se o servidor recusar
  m.markError = { code: 'protocol', message: 'O servidor não aceitou a marcação.' };
  await rowMore('INBOX');
  await menuPick('Marcar todas como lidas');
  await settle();
  s = await smoke();
  const inboxBack = s.folders.find((f) => f.path === 'INBOX').unseen;
  m.markError = null;
  m.markDelay = 900;
  await rowMore('INBOX');
  await menuPick('Marcar todas como lidas');
  await sleep(250);
  const during = await smoke();
  const duringUnseen = during.folders.find((f) => f.path === 'INBOX').unseen;
  const duringPending = callsOf('markFolderRead').length > 0 && pending > 0;
  await settle();
  m.markDelay = 0;
  s = await smoke();
  const req = callsOf('markFolderRead').pop();
  const afterUnseen = s.folders.find((f) => f.path === 'INBOX').unseen;
  await sleep(1500); // a recarga das pastas depois do pedido (debounce de 1,2 s)
  await settle();
  const reloadedUnseen = (await smoke()).folders.find((f) => f.path === 'INBOX').unseen;
  check('marcar tudo como lida: erro volta a contagem; zera já, durante o pedido (otimista), fica zerada (também depois da recarga) e avisa', inboxBack === 5 && duringPending && duringUnseen === 0 && afterUnseen === 0 && reloadedUnseen === 0 && req.params.folder === 'INBOX' && s.toasts.includes('Pasta “Entrada” marcada como lida'), { inboxBack, duringPending, duringUnseen, afterUnseen, reloadedUnseen, req: req && req.params, toasts: s.toasts });
  m.folders.find((f) => f.path === 'Big').unseen = 150;
  send('changed', { folder: 'Big' });
  await sleep(1500);
  await settle();
  const n = callsOf('markFolderRead').length;
  await rowMore('Big');
  await menuPick('Marcar todas como lidas');
  const confirmShown = (await smoke()).modal;
  await click('#confirm-cancel');
  await settle();
  check('com 100 ou mais não lidas, pergunta antes (Cancelar não marca)', confirmShown === 'confirm' && callsOf('markFolderRead').length === n, { confirmShown });
}

// 24. Achados da revisão das pastas (tela)
ipcMain.handle('mail:update-identity', async (_e, p) => {
  ipc.push({ channel: 'update-identity', value: JSON.parse(JSON.stringify(p == null ? null : p)) });
  return model && model.updateIdentity ? model.updateIdentity(p) : true;
});
const dryDelay = (ms) => (method, params) => (method === 'deleteFolder' && params && params.dryRun ? ms : 0);
async function scenario24() {
  console.log('== 24. revisão das pastas: modais, nomes, foco, teclas, arrasto e menu da pasta que sumiu');
  let m;
  let s;
  let n;
  let moves;
  // Cada parte começa numa tela nova; uma que quebra (versão antiga da tela) não impede as outras
  const parts = [
    ['O plano chega com "Nome e assinatura" aberto (texto digitado): o modal do usuário fica; o apagar avisa no toast', async () => {
      m = folderModel({ delay: dryDelay(1200) });
      await fresh(m);
      await rowMore('Big');
      await menuPick('Apagar pasta…');
      await sleep(150);
      await click('#identity-btn');
      await setValue('#identity-signature', 'Ana · Financeiro');
      await sleep(1400);
      await settle();
      s = await smoke();
      const sig = await js(`(document.getElementById('identity-signature') || {}).value || null`);
      check('plano que chega com outro modal aberto: o modal fica (com o texto) e o toast pede para tentar de novo', s.modal === 'identity' && sig === 'Ana · Financeiro' && /feche a janela aberta/.test(await lastToast()) && !callsOf('deleteFolder').some((c) => !c.params.dryRun), { modal: s.modal, sig, toast: await lastToast() });
      await key('Escape');
    }],
    ['"Apagar para sempre": nome do servidor em NFD e com NBSP; o que se digita (NFC, espaço comum) habilita', async () => {
      m = folderModel();
      m.folders.push({ path: 'Orc\u0327amentos', name: 'Orc\u0327amentos', special: null, level: 0, unseen: 0, total: 3, noselect: false, delimiter: '/', parent: null });
      m.folders.push({ path: 'Notas\u00a02026', name: 'Notas\u00a02026', special: null, level: 0, unseen: 0, total: 3, noselect: false, delimiter: '/', parent: null });
      m.data['Orc\u0327amentos'] = { uids: [1, 2, 3] };
      m.data['Notas\u00a02026'] = { uids: [1, 2, 3] };
      m.plan = { mode: 'forever', messages: 3, subfolders: 0 };
      await fresh(m);
      const typed = {};
      for (const [p, value] of [['Orc\u0327amentos', 'Orçamentos'], ['Notas\u00a02026', 'Notas 2026'], ['Notas\u00a02026', 'Notas 2027']]) {
        await rowMore(p);
        await menuPick('Apagar pasta…');
        await settle();
        await setValue('#folder-confirm-name', value);
        typed[value] = await js(`document.getElementById('confirm-ok').disabled`);
        await key('Escape');
      }
      check('"Apagar para sempre" habilita com o nome como aparece (NFD, NBSP) e não com outro', typed['Orçamentos'] === false && typed['Notas 2026'] === false && typed['Notas 2027'] === true, typed);
    }],
    ['Placeholder da busca depois de renomear a mãe da pasta aberta', async () => {
      m = folderModel();
      await fresh(m);
      await openFolder('Lost/Sub');
      await rowMore('Lost');
      await menuPick('Renomear ou mover…');
      await setValue('#folder-name', 'Perdidos');
      await click('#folder-ok');
      await settle();
      await sleep(300);
      s = await smoke();
      const search = await js(`({ placeholder: document.getElementById('search').placeholder, aria: document.getElementById('search').getAttribute('aria-label'), focus: document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.path || null : null })`);
      check('renomear a mãe da pasta aberta: "Buscar em Sub" (nome, não caminho) e o foco na pasta renomeada', s.folder === 'Perdidos/Sub' && search.placeholder === 'Buscar em Sub' && search.aria === 'Buscar em Sub' && search.focus === 'Perdidos', { folder: s.folder, search });
    }],
    ['Editor encaminhando uma mensagem da pasta, aberto durante o plano: a confirmação não apaga', async () => {
      m = folderModel({ delay: dryDelay(1000) });
      m.plan = { mode: 'trash', messages: 80, subfolders: 1 };
      await fresh(m);
      await rowMore('Lost');
      await menuPick('Apagar pasta…');
      await sleep(150);
      await js(`openCompose({ mode: 'forward', to: '', subject: 'Enc: x', text: 'oi', forward: { folder: 'Lost', uid: 80, count: 2 } }); true`);
      await sleep(1200);
      await settle();
      if ((await smoke()).modal === 'folder-delete') await click('#confirm-ok');
      await settle();
      const fwd = await js(`!!(state.compose && state.compose.forward && state.compose.forward.folder === 'Lost')`);
      check('editor aberto durante o plano: depois da confirmação, aviso e nenhum pedido de apagar (o encaminhar fica com os anexos)', !callsOf('deleteFolder').some((c) => !c.params.dryRun) && fwd && /Envie ou descarte o e-mail/.test(await lastToast()), { fwd, toast: await lastToast() });
      await js(`state.compose = null; composeEl().hidden = true; true`);
    }],
    ['Drop com o tipo próprio mas sem o dragstart desta tela; e o de um dragstart que já terminou (dragend)', async () => {
      m = folderModel();
      await fresh(m);
      moves = callsOf('move').length;
      await js(`(() => {
        const target = document.querySelector('#folders .folder[data-path="Trash"]');
        const dt = new DataTransfer();
        dt.setData('application/x-palette-mail', JSON.stringify({ folder: 'INBOX', uids: [7, 6, 5] }));
        target.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
        target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
        const row = document.querySelector('#list .msg[data-uid="8"]');
        const old = new DataTransfer();
        row.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: old }));
        const copy = new DataTransfer();
        copy.setData('application/x-palette-mail', old.getData('application/x-palette-mail'));
        row.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: old }));
        target.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: copy }));
        target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: copy }));
      })()`);
      await settle();
      check('drop sem o dragstart desta tela (ou depois do dragend) não move', callsOf('move').length === moves, callsOf('move').slice(moves).map((c) => c.params));
    }],
    ['Marcar tudo como lida sem a contagem (null): pergunta', async () => {
      m = folderModel();
      m.folders.find((f) => f.path === 'Big').unseen = null;
      await fresh(m);
      n = callsOf('markFolderRead').length;
      await rowMore('Big');
      await menuPick('Marcar todas como lidas');
      await sleep(200);
      s = await smoke();
      const askText = await js(`(document.querySelector('#modal-root .modal-text') || {}).textContent || ''`);
      await click('#confirm-cancel');
      await settle();
      check('marcar como lida sem saber quantas: pergunta ("Todas as mensagens não lidas…") e Cancelar não marca', s.modal === 'confirm' && /Todas as mensagens não lidas/.test(askText) && callsOf('markFolderRead').length === n, { modal: s.modal, askText });
    }],
    ['Delete/E/V com o foco no "…" da pasta (depois do menu) não mexem na mensagem selecionada; "/" ainda busca', async () => {
      m = folderModel();
      await fresh(m);
      await click('#list .msg[data-uid="10"]');
      await settle();
      await rowMore('Big');
      await key('Escape', {}, '.popmenu');
      const focusMore = await js(`document.activeElement && document.activeElement.classList.contains('folder-more')`);
      moves = callsOf('move').length;
      await key('Delete');
      await key('e');
      await key('v');
      await settle();
      s = await smoke();
      const noMove = callsOf('move').length === moves && s.modal === null;
      await key('/');
      const searchFocus = await js(`document.activeElement === document.getElementById('search')`);
      check('com o foco no painel de pastas, Delete/E/V não agem na mensagem; "/" vai para a busca', focusMore && noMove && searchFocus, { focusMore, noMove, modal: s.modal, searchFocus });
    }],
    ['Foco: Shift+F10 → Apagar → Cancelar volta à pasta; o "…" tem aria-expanded', async () => {
      m = folderModel({ delay: dryDelay(300) });
      await fresh(m);
      const moreBtn = '#folders .folder-row:has(> .folder[data-path="Big"]) > .folder-more';
      const exp0 = await js(`document.querySelector(${JSON.stringify(moreBtn)}).getAttribute('aria-expanded')`);
      await rowMore('Big');
      const exp1 = await js(`document.querySelector(${JSON.stringify(moreBtn)}).getAttribute('aria-expanded')`);
      await key('Escape', {}, '.popmenu');
      await sleep(300);
      const exp2 = await js(`document.querySelector(${JSON.stringify(moreBtn)}).getAttribute('aria-expanded')`);
      await js(`document.querySelector('#folders .folder[data-path="Big"]').focus()`);
      await key('F10', { shiftKey: true });
      await key('End', {}, '.popmenu');
      await key('Enter', {}, '.popmenu');
      await sleep(100);
      const during = await js(`document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.path || document.activeElement.tagName : null`);
      await settle();
      await click('#confirm-cancel');
      await sleep(100);
      const after = await js(`document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.path || document.activeElement.tagName : null`);
      check('o "…" diz aria-expanded; durante o plano e depois do Cancelar o foco fica na pasta', exp0 === 'false' && exp1 === 'true' && exp2 === 'false' && during === 'Big' && after === 'Big', { exp0, exp1, exp2, during, after });
    }],
    ['Nome acessível da pasta com o foco: a contagem continua ("Entrada 5")', async () => {
      m = folderModel();
      await fresh(m);
      const dbg = win.webContents.debugger;
      let axFocused = null;
      let axIdle = null;
      try {
        if (!dbg.isAttached()) dbg.attach('1.3');
        await dbg.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
        await dbg.sendCommand('DOM.enable');
        await dbg.sendCommand('Accessibility.enable');
        const axName = async () => {
          const { root } = await dbg.sendCommand('DOM.getDocument', { depth: 0 });
          const { nodeId } = await dbg.sendCommand('DOM.querySelector', { nodeId: root.nodeId, selector: '#folders .folder[data-path="INBOX"]' });
          const { nodes } = await dbg.sendCommand('Accessibility.getPartialAXTree', { nodeId, fetchRelatives: false });
          const node = nodes.find((x) => x.role && x.role.value === 'button') || nodes[0];
          return node && node.name ? node.name.value : null;
        };
        await js(`document.activeElement && document.activeElement.blur && document.activeElement.blur(); true`);
        axIdle = await axName();
        await js(`document.querySelector('#folders .folder[data-path="INBOX"]').focus(); true`);
        await sleep(100);
        axFocused = await axName();
        await dbg.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: false });
      } finally {
        if (dbg.isAttached()) dbg.detach();
      }
      check('com o foco na Entrada, o nome acessível ainda tem as 5 não lidas', /\b5\b/.test(axIdle || '') && /\b5\b/.test(axFocused || ''), { axIdle, axFocused });
    }],
    ['Menu aberto da pasta que some (folder-changed): fecha', async () => {
      m = folderModel();
      await fresh(m);
      await rowMore('Big');
      const menuOpen = !!(await smoke()).menu;
      send('folder-changed', { from: 'Big', to: null });
      m.folders = m.folders.filter((f) => f.path !== 'Big');
      await settle();
      s = await smoke();
      check('o menu da pasta apagada fecha junto', menuOpen && !s.menu, { menuOpen, menu: s.menu });
    }],
    ['Nome com invisível (U+2060) ou separador de linha recusado no modal; emoji passa', async () => {
      m = folderModel();
      await fresh(m);
      const bad = {};
      for (const name of ['Nova\u2060', 'Nova\u2028x', 'Nova\u00adx']) {
        if ((await smoke()).modal !== 'folder-create') await click('#folders .folder-add');
        await setValue('#folder-name', name);
        await click('#folder-ok');
        bad[JSON.stringify(name)] = (await smoke()).modalError || null;
      }
      n = callsOf('createFolder').length;
      if ((await smoke()).modal !== 'folder-create') await click('#folders .folder-add');
      await setValue('#folder-name', '\u{1F4C1} Projetos');
      await click('#folder-ok');
      await settle();
      check('nome com invisível ou separador de linha: erro no modal (sem pedido); com emoji: cria', Object.values(bad).every((e) => /invisíveis/.test(e || '')) && n === 0 && callsOf('createFolder').length === 1, { bad, created: callsOf('createFolder').slice(n).map((c) => c.params.name) });
    }],
  ];
  for (const [title, run] of parts) {
    try {
      await run();
    } catch (err) {
      check(`scenario24 (${title.slice(0, 60)}): a parte parou`, false, String((err && err.message) || err).slice(0, 200));
    }
  }
}

// ---------- filtros, etiquetas e sugestões (1.6.0) ----------
const ipcOf = (channel, from = 0) => ipc.slice(from).filter((x) => x.channel === channel);
const enterSearch = (q) => js(`(() => { const s = document.getElementById('search'); s.focus(); s.value = ${JSON.stringify(q)}; s.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); return true; })()`);
/** Digita no campo: valor inteiro, cursor no fim (ou na posição caret) e o evento input. */
const typeIn = (selector, value, caret = null) => js(`(() => { const n = document.querySelector(${JSON.stringify(selector)}); n.focus(); n.value = ${JSON.stringify(value)}; const c = ${caret === null ? 'n.value.length' : Number(caret)}; n.setSelectionRange(c, c); n.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
const chipText = (id) => js(`(() => { const n = document.getElementById(${JSON.stringify(id)}); return n ? n.textContent.trim() : null; })()`);
const lastSearch = (from = 0) => (callsOf('search', from).slice(-1)[0] || { params: null }).params;
const rowTagsOf = (uid) => js(`Array.from(document.querySelectorAll('#list .msg[data-uid="${uid}"] .tag'), (t) => ({ text: t.textContent, c: t.style.getPropertyValue('--c'), more: t.classList.contains('more') }))`);
const menuItems = () => js(`Array.from(document.querySelectorAll('.popmenu-item'), (n) => ({ label: n.querySelector('.lbl').textContent, role: n.getAttribute('role'), checked: n.getAttribute('aria-checked'), disabled: n.getAttribute('aria-disabled') === 'true' }))`);
const TAGS5 = [
  { id: 't1', keyword: 'palette_trabalho', name: 'Trabalho', tone: 1 },
  { id: 't2', keyword: 'palette_casa', name: 'Casa', tone: 3 },
  { id: 't3', keyword: 'palette_a', name: 'Alfa', tone: 4 },
  { id: 't4', keyword: 'palette_b', name: 'Beta', tone: 5 },
  { id: 't5', keyword: 'palette_c', name: 'Gama', tone: 6 },
];
const CONTACTS = [
  { name: 'Ana Souza', address: 'ana@exemplo.test' },
  { name: 'Silva, Ana', address: 'silva@exemplo.test' },
  { name: '', address: 'anabela@exemplo.test' },
  { name: 'Bruno', address: 'bruno@exemplo.test' },
  { name: '‮ozurB', address: 'bruna@exemplo.test' },
];

// 25. Barra de filtros
async function scenario25() {
  console.log('== 25. filtros: chips, texto junto, Esc, Shift+U/S, estados vazios');
  const folders = FOLDERS.map((f) => (f.path === 'INBOX' ? { ...f, unseen: 3 } : f));
  await fresh({ folders, data: { INBOX: INBOX(), Big: { uids: range(1, 120) } } });
  const bar = await js(`(() => { const b = document.getElementById('filter-bar'); return { role: b.getAttribute('role'), label: b.getAttribute('aria-label'), chips: Array.from(b.querySelectorAll('button'), (n) => (n.hidden || n.closest('[hidden]') ? null : n.textContent.trim())).filter(Boolean), tab: Array.from(b.querySelectorAll('button[tabindex="0"]'), (n) => n.id), pressed: document.getElementById('f-unseen').getAttribute('aria-pressed') }; })()`);
  check('barra: role=toolbar, "Não lidas · 3" (a contagem da pasta), uma parada de Tab, sem "Limpar filtros"', bar.role === 'toolbar' && bar.label === 'Filtros' && bar.chips[0] === 'Não lidas · 3' && bar.chips.includes('Com estrela') && bar.chips.includes('Com anexo') && bar.tab.length === 1 && bar.tab[0] === 'f-unseen' && !bar.chips.includes('Limpar filtros') && bar.pressed === 'false', bar);
  await js(`document.getElementById('f-unseen').focus()`);
  await key('ArrowRight');
  await key('ArrowRight');
  const rov = await js(`({ focus: document.activeElement.id, tab: Array.from(document.querySelectorAll('#filter-bar button[tabindex="0"]'), (n) => n.id) })`);
  await key('End');
  const end = await js('document.activeElement.id');
  await key('Home');
  const home = await js('document.activeElement.id');
  check('←/→/Home/End andam entre os chips e o tabindex acompanha', rov.focus === 'f-attach' && rov.tab.join() === 'f-attach' && end === 'f-period' && home === 'f-unseen', { rov, end, home });
  let c0 = calls.length;
  await click('#f-unseen');
  await settle();
  const s1 = callsOf('search', c0);
  const h1 = await head();
  const st1 = await smoke();
  const after1 = await js(`({ pressed: document.getElementById('f-unseen').getAttribute('aria-pressed'), on: document.getElementById('f-unseen').classList.contains('on'), clear: !document.getElementById('f-clear').hidden, text: document.getElementById('f-unseen').textContent })`);
  check('"Não lidas": SEARCH só com o filtro (texto vazio), chip marcado, "Limpar filtros" e o cabeçalho', s1.length === 1 && s1[0].params.query === '' && JSON.stringify(s1[0].params.filters) === '{"unseen":true}' && s1[0].params.body === false && !s1[0].params.cursor && after1.pressed === 'true' && after1.on && after1.clear && after1.text === 'Não lidas' && h1.title === 'Resultados' && /Não lidas · em Entrada/.test(h1.sub) && st1.search === '' && st1.filters.unseen === true, { calls: s1.map((c) => c.params), h1, after1 });
  const empty1 = await listStateText();
  const btn1 = await js(`Array.from(document.querySelectorAll('#list .list-state button'), (b) => b.textContent)`);
  check('só "Não lidas" e nada: "Tudo lido por aqui" com "Ver todas"', /Tudo lido por aqui/.test(empty1) && /Nenhuma mensagem não lida em Entrada/.test(empty1) && btn1.join() === 'Ver todas', { empty1, btn1 });
  c0 = calls.length;
  await enterSearch('relatório');
  await settle();
  const s2 = lastSearch(c0);
  const empty2 = await listStateText();
  check('texto + filtro num SEARCH só; o vazio diz os dois e oferece "Limpar filtros"', !!s2 && s2.query === 'relatório' && s2.filters.unseen === true && /Nada com esses filtros/.test(empty2) && /Nenhuma mensagem não lida, com “relatório” em Entrada\./.test(empty2) && (await js(`Array.from(document.querySelectorAll('#list .list-state button'), (b) => b.textContent).join()`)) === 'Limpar filtros', { s2, empty2 });
  c0 = calls.length;
  await key('Escape', {}, '#search');
  await settle();
  const s3 = callsOf('search', c0);
  check('Esc na busca limpa só o texto: os filtros ficam', s3.length === 1 && s3[0].params.query === '' && s3[0].params.filters.unseen === true && (await smoke()).filters.unseen === true, s3.map((c) => c.params));
  c0 = calls.length;
  await enterSearch('');
  await settle();
  const s3b = callsOf('search', c0);
  check('Enter com a busca vazia mantém os filtros', s3b.length === 1 && s3b[0].params.filters.unseen === true, s3b.map((c) => c.params));
  await js('document.activeElement && document.activeElement.blur()');
  c0 = calls.length;
  await key('U', { shiftKey: true }, 'body');
  await settle();
  const u1 = { list: callsOf('list', c0).length, search: callsOf('search', c0).length, st: (await smoke()).search };
  await key('S', { shiftKey: true }, 'body');
  await settle();
  const sS = lastSearch(c0);
  const empty3 = await listStateText();
  check('Shift+U desliga "Não lidas" (volta à pasta); Shift+S liga "Com estrela"', u1.list === 1 && u1.search === 0 && u1.st === null && !!sS && JSON.stringify(sS.filters) === '{"flagged":true}' && /Nada com esses filtros/.test(empty3) && /Nenhuma mensagem com estrela em Entrada\./.test(empty3), { u1, sS, empty3 });
  c0 = calls.length;
  await key('Escape', {}, 'body');
  await settle();
  check('Esc fora de campo de texto limpa os filtros', callsOf('list', c0).length === 1 && (await smoke()).filters === null, { list: callsOf('list', c0).length });
  // Combinação: estrela + anexo + texto; o X dos filtros no cabeçalho
  await click('#f-flagged');
  await settle();
  await click('#f-attach');
  await settle();
  c0 = calls.length;
  await enterSearch('nota');
  await settle();
  const s4 = lastSearch(c0);
  const h4 = await head();
  check('estrela + anexo + texto juntos; o cabeçalho lista os três', !!s4 && s4.query === 'nota' && JSON.stringify(s4.filters) === '{"flagged":true,"attachments":true}' && /“nota” · Com estrela · Com anexo · em Entrada/.test(h4.sub), { s4, h4 });
  c0 = calls.length;
  await click('#f-clear');
  await settle();
  const s5 = callsOf('search', c0);
  check('"Limpar filtros" tira os filtros e deixa o texto', s5.length === 1 && s5[0].params.query === 'nota' && !s5[0].params.filters && (await js(`document.getElementById('f-clear').hidden`)), s5.map((c) => c.params));
  await click('#f-flagged');
  await settle();
  c0 = calls.length;
  await click('#folders button.folder[data-path="Big"]');
  await settle();
  const st6 = await smoke();
  check('trocar de pasta limpa texto e filtros', st6.folder === 'Big' && st6.filters === null && st6.search === null && listCalls('Big').length === 1 && (await js(`document.getElementById('f-flagged').getAttribute('aria-pressed')`)) === 'false', { folder: st6.folder, filters: st6.filters });
  // Servidor que recusa o filtro: o botão tira os filtros
  await fresh({ folders, data: { INBOX: INBOX() }, searchError: { code: 'unsupported', message: 'Este servidor não busca por etiqueta.' } });
  await click('#f-attach');
  await settle();
  const st7 = await listStateText();
  const b7 = await js(`Array.from(document.querySelectorAll('#list .list-state button'), (b) => b.textContent)`);
  c0 = calls.length;
  await js(`document.querySelector('#list .list-state button').click()`);
  await settle();
  check('filtro que o servidor recusa: a mensagem do motor e "Limpar filtros" (que volta à pasta)', /não busca por etiqueta/.test(st7) && b7.join() === 'Limpar filtros' && callsOf('list', c0).length === 1 && (await smoke()).filters === null, { st7, b7 });
}

// 26. Período e contato
async function scenario26() {
  console.log('== 26. filtros: período, datas e contato');
  await fresh({ folders: FOLDERS, data: { INBOX: INBOX() }, contacts: CONTACTS.slice(), openable: true });
  await click('#f-period');
  const items = await menuItems();
  const expanded = await js(`document.getElementById('f-period').getAttribute('aria-expanded')`);
  check('Período: menu com escolha única (menuitemradio), "Qualquer data" marcada, aria-expanded', items.length === 5 && items.every((i) => i.role === 'menuitemradio') && items[0].label === 'Qualquer data' && items[0].checked === 'true' && items[4].label === 'Escolher datas…' && expanded === 'true', { items, expanded });
  let c0 = calls.length;
  await menuPick('Últimos 7 dias');
  await settle();
  const want = await js('dayString(addDays(new Date(), -7))');
  const p1 = lastSearch(c0);
  check('"Últimos 7 dias" = since de 7 dias atrás, sem before; o chip mostra o período e o X', !!p1 && JSON.stringify(p1.filters) === JSON.stringify({ since: want }) && (await chipText('f-period')) === 'Últimos 7 dias' && !(await js(`document.getElementById('f-period-x').hidden`)) && (await js(`document.getElementById('f-period').getAttribute('aria-expanded')`)) === 'false', { p1, want });
  c0 = calls.length;
  await click('#f-period-x');
  await settle();
  check('o X do período volta à pasta', callsOf('list', c0).length === 1 && (await smoke()).filters === null);
  await click('#f-period');
  await menuPick('Escolher datas…');
  const modal = (await smoke()).modal;
  await js(`(() => { document.getElementById('period-from').value = '2026-11-20'; document.getElementById('period-to').value = '2026-11-10'; return true; })()`);
  c0 = calls.length;
  await click('#period-ok');
  const err = (await smoke()).modalError;
  await js(`(() => { document.getElementById('period-to').value = '2026-11-30'; return true; })()`);
  await click('#period-ok');
  await settle();
  const p2 = lastSearch(c0);
  check('"Escolher datas…": De depois do Até fica no modal; válido = since e before do dia seguinte ao Até', modal === 'period' && err === 'A data inicial tem de vir antes da final.' && callsOf('search', c0).length === 1 && JSON.stringify(p2.filters) === '{"since":"2026-11-20","before":"2026-12-01"}' && (await chipText('f-period')) === '20/11/2026 – 30/11/2026', { modal, err, p2, chip: await chipText('f-period') });
  await click('#f-period-x');
  await settle();
  // Contato
  await click('#f-contact');
  const pop = await js(`({ dialog: !!document.querySelector('.popover[role=dialog]'), focus: document.activeElement.id, role: document.activeElement.getAttribute('role'), expanded: document.getElementById('f-contact').getAttribute('aria-expanded') })`);
  const i0 = ipc.length;
  await typeIn('#contact-filter-input', 'an');
  await sleep(350);
  const sug = await js(`(() => { const l = document.getElementById('contact-filter-list'); const i = document.getElementById('contact-filter-input'); return { hidden: l.hidden, role: l.getAttribute('role'), options: Array.from(l.children, (o) => o.textContent), active: i.getAttribute('aria-activedescendant'), expanded: i.getAttribute('aria-expanded') }; })()`);
  check('Contato: popover com o campo (combobox) e a lista de sugestões do main', pop.dialog && pop.focus === 'contact-filter-input' && pop.role === 'combobox' && pop.expanded === 'true' && ipcOf('contacts', i0).length === 1 && ipcOf('contacts', i0)[0].value.query === 'an' && !sug.hidden && sug.role === 'listbox' && sug.options.length === 3 && sug.options[0] === 'Ana Souza — ana@exemplo.test' && sug.options[2] === 'anabela@exemplo.test' && sug.active === 'contact-filter-list-0' && sug.expanded === 'true', { pop, sug, ipc: ipcOf('contacts', i0) });
  await key('ArrowDown');
  const act = await js(`document.getElementById('contact-filter-input').getAttribute('aria-activedescendant')`);
  c0 = calls.length;
  await key('Enter');
  await settle();
  const p3 = lastSearch(c0);
  check('↓ e Enter escolhem: filtro pelo endereço; o chip mostra o nome; o popover fecha e o foco volta ao chip', act === 'contact-filter-list-1' && !!p3 && JSON.stringify(p3.filters) === '{"contact":"silva@exemplo.test"}' && (await chipText('f-contact')) === 'Com: Silva, Ana' && !(await js(`!!document.querySelector('.popover')`)) && (await js('document.activeElement.id')) === 'f-contact', { act, p3, chip: await chipText('f-contact') });
  await click('#f-contact');
  await typeIn('#contact-filter-input', 'xx');
  await sleep(300);
  c0 = calls.length;
  await key('Enter');
  const perr = await js(`(() => { const e = document.querySelector('.popover .popover-error'); return e && !e.hidden ? e.textContent : null; })()`);
  await typeIn('#contact-filter-input', 'Carla@Exemplo.TEST');
  await key('Enter');
  await settle();
  const p4 = lastSearch(c0);
  check('texto que não é e-mail: aviso no popover sem buscar; e-mail digitado vale (minúsculas)', perr === 'Digite um e-mail válido ou escolha uma sugestão.' && callsOf('search', c0).length === 1 && p4.filters.contact === 'carla@exemplo.test', { perr, p4 });
  await click('#f-contact');
  await key('Escape');
  const esc = await js(`({ open: !!document.querySelector('.popover'), focus: document.activeElement.id })`);
  check('Esc fecha o popover e devolve o foco ao chip (sem mexer nos filtros)', !esc.open && esc.focus === 'f-contact' && (await smoke()).filters.contact === 'carla@exemplo.test', esc);
  await click('#f-contact-x');
  await settle();
  await click('.msg[data-uid="10"]');
  await settle();
  c0 = calls.length;
  await click('.meta-filter[data-action="contact"]');
  await settle();
  const p5 = lastSearch(c0);
  check('"Ver mensagens com Fulano" no leitor: filtro do remetente, o leitor continua aberto', !!p5 && p5.filters.contact === 'fulano@exemplo.test' && (await smoke()).openUid === 10 && (await chipText('f-contact')) === 'Com: Fulano', { p5 });
}

// 27. Etiquetas na lista, no leitor e nos menus
async function scenario27() {
  console.log('== 27. etiquetas: linha, leitor, L, menu da linha, painel, recusa');
  const keywords = { 10: ['palette_trabalho', '$label1', 'palette_sumiu'], 9: ['palette_trabalho', 'palette_casa', 'palette_a', 'palette_b', 'palette_c'] };
  await fresh({ folders: FOLDERS, data: { INBOX: INBOX() }, tags: TAGS5.slice(), keywords, openable: true, canTag: true });
  const r10 = await rowTagsOf(10);
  const r9 = await rowTagsOf(9);
  const label10 = await js(`document.querySelector('#list .msg[data-uid="10"]').getAttribute('aria-label')`);
  check('linha: só as etiquetas da conta (com a cor), até 3 e "+N"; o nome acessível diz as etiquetas', r10.length === 1 && r10[0].text === 'Trabalho' && r10[0].c === 'var(--c1)' && r9.length === 4 && r9[3].text === '+2' && r9[3].more && r9[1].c === 'var(--c3)' && /Etiqueta: Trabalho\./.test(label10), { r10, r9, label10 });
  const sect = await js(`Array.from(document.querySelectorAll('#tags-section .tag-link'), (b) => b.textContent)`);
  let c0 = calls.length;
  await click('#tags-section .tag-link');
  await settle();
  const p1 = lastSearch(c0);
  const pressed = await js(`document.querySelector('#tags-section .tag-link').getAttribute('aria-pressed')`);
  check('painel: "Etiquetas" com as 5; clicar filtra a pasta aberta pela palavra-chave e marca', sect.join() === 'Trabalho,Casa,Alfa,Beta,Gama' && !!p1 && JSON.stringify(p1.filters) === '{"keyword":"palette_trabalho"}' && pressed === 'true' && (await chipText('f-tag')) === 'Trabalho', { sect, p1, pressed });
  await click('#f-tag');
  const items = await menuItems();
  c0 = calls.length;
  await menuPick('Casa');
  await settle();
  const p2 = lastSearch(c0);
  check('chip Etiqueta: menu de escolha única com as cores e "Gerenciar etiquetas…"; escolher troca o filtro', items.length === 6 && items.slice(0, 5).every((i) => i.role === 'menuitemradio') && items[0].checked === 'true' && items[5].label === 'Gerenciar etiquetas…' && !!p2 && p2.filters.keyword === 'palette_casa', { items, p2 });
  await click('#f-tag-x');
  await settle();
  await click('.msg[data-uid="10"]');
  await settle();
  const reader = await js(`({ tags: Array.from(document.querySelectorAll('#reader-tags .tag'), (t) => t.textContent), button: (() => { const b = document.querySelector('#reader-actions [data-action="tags"]'); return b && { disabled: b.disabled, popup: b.getAttribute('aria-haspopup') }; })() })`);
  check('leitor: as etiquetas embaixo do assunto e o botão Etiquetas (L)', reader.tags.join() === 'Trabalho' && reader.button && !reader.button.disabled && reader.button.popup === 'menu', reader);
  await js('document.activeElement && document.activeElement.blur()');
  await key('l', {}, 'body');
  const m1 = await menuItems();
  c0 = calls.length;
  await menuPick('Casa');
  await settle(300);
  const t1 = callsOf('setTags', c0);
  const m2 = await menuItems();
  const r10b = await rowTagsOf(10);
  const rt = await js(`Array.from(document.querySelectorAll('#reader-tags .tag'), (t) => t.textContent)`);
  check('L: caixas de marcar (Trabalho marcada); marcar Casa manda setTags e o menu fica aberto e marcado', m1.slice(0, 5).every((i) => i.role === 'menuitemcheckbox') && m1[0].checked === 'true' && m1[1].checked === 'false' && t1.length === 1 && JSON.stringify(t1[0].params) === JSON.stringify({ folder: 'INBOX', uids: [10], add: ['palette_casa'], remove: [] }) && m2.length === m1.length && m2[1].checked === 'true' && r10b.map((t) => t.text).join() === 'Trabalho,Casa' && rt.join() === 'Trabalho,Casa', { m1, t1: t1.map((c) => c.params), m2, r10b, rt });
  c0 = calls.length;
  await menuPick('Trabalho');
  await settle(300);
  const t2 = callsOf('setTags', c0);
  await key('Escape');
  check('desmarcar tira (remove); Esc fecha', t2.length === 1 && JSON.stringify(t2[0].params.remove) === '["palette_trabalho"]' && t2[0].params.add.length === 0 && (await rowTagsOf(10)).map((t) => t.text).join() === 'Casa' && !(await js(`!!document.querySelector('.popmenu')`)), t2.map((c) => c.params));
  // Recusa: volta atrás, desliga o botão e não pergunta de novo
  model.handlers = { setTags: async () => ({ ok: false, error: { code: 'unsupported', message: 'Este servidor não guarda etiquetas nesta pasta.' } }) };
  await key('l', {}, 'body');
  c0 = calls.length;
  await menuPick('Alfa');
  await settle(300);
  const after = await js(`({ row: Array.from(document.querySelectorAll('#list .msg[data-uid="10"] .tag'), (t) => t.textContent), menu: !!document.querySelector('.popmenu'), button: (() => { const b = document.querySelector('#reader-actions [data-action="tags"]'); return { disabled: b.disabled, title: b.title }; })() })`);
  const toast1 = await lastToast();
  await key('l', {}, 'body');
  await settle(300);
  const again = await menuItems();
  await key('Escape');
  // Com a recusa a pasta fica sem pôr etiqueta nova; o botão continua para tirar a Casa (que a mensagem tem)
  check('setTags recusado (unsupported): volta atrás, fecha o menu; L de novo só deixa tirar (Alfa desligada com o motivo, Casa ligada), sem pedir', callsOf('setTags', c0).length === 1 && after.row.join() === 'Casa' && !after.menu && !after.button.disabled && /não guarda etiquetas/.test(toast1) && (await smoke()).canTag === false && (again.find((i) => i.label === 'Alfa') || {}).disabled === true && (again.find((i) => i.label === 'Casa') || {}).disabled === false, { after, toast1, again });
  // Menu da linha (botão direito e Shift+F10)
  model.handlers = null;
  await fresh({ folders: FOLDERS, data: { INBOX: INBOX() }, tags: TAGS5.slice(), keywords, openable: true, canTag: true });
  await js(`(() => { const r = document.querySelector('#list .msg[data-uid="9"]'); const b = r.getBoundingClientRect(); r.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: b.left + 20, clientY: b.top + 10 })); return true; })()`);
  const rm = await menuItems();
  const rmLabel = (await smoke()).menu;
  check('botão direito na linha: lida/estrela, as etiquetas (todas marcadas), Gerenciar, Mover e Apagar', !!rmLabel && rmLabel.label === 'Ações da mensagem' && rm[0].label === 'Marcar como não lida' && rm.filter((i) => i.role === 'menuitemcheckbox').length === 5 && rm.filter((i) => i.role === 'menuitemcheckbox').every((i) => i.checked === 'true') && rm.some((i) => i.label === 'Mover para…') && rm.some((i) => i.label === 'Apagar'), rm);
  c0 = calls.length;
  await menuPick('Gama');
  await settle(300);
  const t3 = callsOf('setTags', c0);
  await key('Escape');
  await js(`document.getElementById('list').focus()`);
  await key('F10', { shiftKey: true }, '#list');
  const kb = (await smoke()).menu;
  await key('Escape');
  check('no menu da linha a etiqueta age na linha; Shift+F10 na lista abre o mesmo menu', t3.length === 1 && t3[0].params.uids.join() === '9' && t3[0].params.remove.join() === 'palette_c' && !!kb && kb.label === 'Ações da mensagem', { t3: t3.map((c) => c.params), kb });
  await fresh({ folders: FOLDERS, data: { INBOX: INBOX() }, tags: TAGS5.slice(), keywords, openable: true, canTag: false });
  await click('.msg[data-uid="8"]');
  await settle();
  const off = await js(`(() => { const b = document.querySelector('#reader-actions [data-action="tags"]'); return { disabled: b.disabled, title: b.title }; })()`);
  await click('.msg[data-uid="10"]');
  await settle();
  const on = await js(`(() => { const b = document.querySelector('#reader-actions [data-action="tags"]'); return { disabled: b.disabled, title: b.title }; })()`);
  check('pasta que não guarda etiquetas (canTag false): sem etiqueta o botão já vem desligado com o motivo; com Trabalho fica ligado (para tirar)', off.disabled && off.title === 'Este servidor não guarda etiquetas nesta pasta.' && !on.disabled, { off, on });
}

// 28. Gerenciar etiquetas
async function scenario28() {
  console.log('== 28. gerenciar etiquetas');
  await fresh({ folders: FOLDERS, data: { INBOX: INBOX() }, tags: [TAGS5[0]] });
  await click('#tags-section .tags-manage');
  const m0 = await js(`({ modal: window.__mailSmoke.state().modal, rows: document.querySelectorAll('.tag-row').length, name: document.querySelector('.tag-row .tag-name').value, swatches: document.querySelectorAll('.tag-row [role=radio]').length, checked: document.querySelector('.tag-row [role=radio][aria-checked=true]').dataset.tone, focus: document.activeElement.classList.contains('tag-name') })`);
  check('"+" das etiquetas abre o modal: uma linha por etiqueta, 8 cores (radio), o foco no nome', m0.modal === 'tags' && m0.rows === 1 && m0.name === 'Trabalho' && m0.swatches === 8 && m0.checked === '1' && m0.focus, m0);
  let i0 = ipc.length;
  await setValue('#tag-new-name', ' trabalho ');
  await click('#tag-create');
  const e1 = (await smoke()).modalError;
  check('nome repetido (sem diferenciar maiúsculas) fica no modal sem pedido', e1 === 'Já existe uma etiqueta com esse nome.' && ipcOf('update-tags', i0).length === 0, e1);
  await setValue('#tag-new-name', 'Cli‮entes​');
  await click('#tag-create');
  await settle(300);
  // a resposta do mail:update-tags não é um mail:call (o settle não a espera): com a máquina ocupada, espera o modal
  for (const end = Date.now() + 3000; Date.now() < end; await sleep(50)) if ((await js(`document.querySelectorAll('.tag-row .tag-name').length`)) >= 2) break;
  const u1 = ipcOf('update-tags', i0);
  const m1 = await js(`({ rows: Array.from(document.querySelectorAll('.tag-row .tag-name'), (n) => n.value), section: Array.from(document.querySelectorAll('#tags-section .tag-link'), (b) => b.textContent), newValue: document.getElementById('tag-new-name').value })`);
  check('criar: manda a lista (as antigas com id, a nova sem, invisíveis fora, a 1ª cor livre); modal e painel mostram', u1.length === 1 && JSON.stringify(u1[0].value) === JSON.stringify([{ id: 't1', name: 'Trabalho', tone: 1 }, { name: 'Clientes', tone: 2 }]) && m1.rows.join() === 'Trabalho,Clientes' && m1.section.join() === 'Trabalho,Clientes' && m1.newValue === '' && (await lastToast()) === 'Etiqueta criada', { u1, m1 });
  i0 = ipc.length;
  await js(`(() => { const n = document.querySelector('.tag-row .tag-name'); n.value = 'Trabalho 2026'; n.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  await settle(300);
  // Como acima: com a máquina ocupada, a resposta do renomear chega depois do settle e o modal ainda está ocupado (o
  // clique na cor seria ignorado, como o de quem clica antes de a gravação voltar) — espera ela chegar à tela
  for (const end = Date.now() + 3000; Date.now() < end; await sleep(50)) if (ipcOf('update-tags', i0).length >= 1 && (await smoke()).tags[0].name === 'Trabalho 2026') break;
  await settle(150);
  await js(`document.querySelector('.tag-row [data-tone="6"]').click()`);
  await settle(300);
  for (const end = Date.now() + 3000; Date.now() < end; await sleep(50)) if (ipcOf('update-tags', i0).length >= 2 && (await smoke()).tags[0].tone === 6) break;
  const u2 = ipcOf('update-tags', i0);
  const st2 = await smoke();
  check('renomear e trocar a cor: o id vai junto e a palavra-chave não muda', u2.length === 2 && u2[0].value[0].id === 't1' && u2[0].value[0].name === 'Trabalho 2026' && u2[1].value[0].tone === 6 && st2.tags[0].keyword === 'palette_trabalho' && st2.tags[0].name === 'Trabalho 2026' && st2.tags[0].tone === 6, { u2, tags: st2.tags });
  // Apagar com o filtro dela ligado: confirma na linha, o filtro sai
  await click('#tags-close');
  await js(`setFilters({ tag: 'palette_trabalho' }); true`);
  await settle();
  await click('#tags-section .tags-manage');
  await click('.tag-row .tag-delete');
  const conf = await js(`(() => { const c = document.querySelector('.tag-row .tag-confirm'); return { shown: !c.hidden, text: c.textContent, focus: document.activeElement.classList.contains('tag-confirm-cancel') }; })()`);
  i0 = ipc.length;
  const c0 = calls.length;
  await click('.tag-row .tag-confirm-ok');
  await settle();
  const u3 = ipcOf('update-tags', i0);
  const st3 = await smoke();
  check('apagar: pergunta na própria linha (foco no Cancelar); confirma sem ela e o filtro dela sai', conf.shown && /As mensagens não mudam/.test(conf.text) && conf.focus && u3.length === 1 && u3[0].value.length === 1 && u3[0].value[0].name === 'Clientes' && st3.filters === null && callsOf('list', c0).length === 1 && st3.tags.length === 1, { conf, u3, filters: st3.filters });
  await click('#tags-close');
  // Limite e erro do main
  const twelve = Array.from({ length: 12 }, (_, i) => ({ id: `x${i}`, keyword: `palette_e${i}`, name: `Etiqueta ${i + 1}`, tone: (i % 8) + 1 }));
  await fresh({ folders: FOLDERS, data: { INBOX: INBOX() }, tags: twelve });
  await click('#tags-section .tags-manage');
  const full = await js(`({ create: document.getElementById('tag-create').disabled, input: document.getElementById('tag-new-name').disabled })`);
  await click('#tags-close');
  await fresh({ folders: FOLDERS, data: { INBOX: INBOX() }, tags: [TAGS5[0]], updateTags: () => ({ ok: false, error: { code: 'invalid', message: 'Até 12 etiquetas por conta.' } }) });
  await click('#tags-section .tags-manage');
  await setValue('#tag-new-name', 'Nova');
  await click('#tag-create');
  await settle(300);
  for (const end = Date.now() + 3000; Date.now() < end; await sleep(50)) if ((await smoke()).modalError) break;
  const e2 = (await smoke()).modalError;
  check('com 12, "Nova etiqueta" fica desligada; o erro do main aparece no modal', full.create && full.input && e2 === 'Até 12 etiquetas por conta.' && (await smoke()).tags.length === 1, { full, e2 });
  await click('#tags-close');
  // Evento 'account' (outra janela mudou as etiquetas): a apagada sai da linha e do filtro
  await fresh({ folders: FOLDERS, data: { INBOX: INBOX() }, tags: TAGS5.slice(0, 2), keywords: { 10: ['palette_trabalho', 'palette_casa'] } });
  await js(`setFilters({ tag: 'palette_casa' }); true`);
  await settle();
  send('account', { tags: [TAGS5[0]] });
  await settle();
  const st4 = await smoke();
  check("evento 'account' com as etiquetas novas: a apagada sai do painel e do filtro", st4.tags.length === 1 && st4.filters === null && (await js(`document.querySelectorAll('#tags-section .tag-link').length`)) === 1 && (await rowTagsOf(10)).map((t) => t.text).join() === 'Trabalho', { tags: st4.tags, filters: st4.filters });
}

// 29. Sugestões de endereços no editor
async function scenario29() {
  console.log('== 29. sugestões de endereços: Para/Cc/Cco e o modal da identidade');
  await fresh({ folders: FOLDERS, data: { INBOX: INBOX() }, contacts: CONTACTS.slice(), contactsCount: 5 });
  await js(`openCompose({ mode: 'new' }); true`);
  const i0 = ipc.length;
  await typeIn('#c-to', 'a');
  await sleep(300);
  const one = ipcOf('contacts', i0).length;
  await typeIn('#c-to', 'an');
  await sleep(350);
  const s1 = await js(`(() => { const l = document.getElementById('addr-suggest'); const i = document.getElementById('c-to'); return { hidden: l.hidden, options: Array.from(l.querySelectorAll('[role=option]'), (o) => o.textContent), role: i.getAttribute('role'), controls: i.getAttribute('aria-controls'), expanded: i.getAttribute('aria-expanded'), active: i.getAttribute('aria-activedescendant'), selected: l.querySelector('[aria-selected=true]') && l.querySelector('[aria-selected=true]').id }; })()`);
  check('Para: 1 letra não pede; 2 letras mostram a lista (combobox, aria-controls, activedescendant)', one === 0 && !s1.hidden && s1.options.length === 3 && s1.role === 'combobox' && s1.controls === 'addr-suggest' && s1.expanded === 'true' && s1.active === 'addr-suggest-0' && s1.selected === 'addr-suggest-0', s1);
  await key('ArrowDown');
  await key('ArrowDown');
  await key('ArrowDown');
  const wrap = await js(`document.getElementById('c-to').getAttribute('aria-activedescendant')`);
  await key('ArrowUp');
  await key('ArrowUp');
  const c0 = calls.length;
  await key('Enter');
  const v1 = await js(`({ value: document.getElementById('c-to').value, hidden: document.getElementById('addr-suggest').hidden, expanded: document.getElementById('c-to').getAttribute('aria-expanded'), min: document.getElementById('compose').classList.contains('min') })`);
  check('↑/↓ dão a volta; Enter põe o escolhido com aspas no nome com vírgula, fecha a lista e não envia', wrap === 'addr-suggest-0' && v1.value === '"Silva, Ana" <silva@exemplo.test>, ' && v1.hidden && v1.expanded === 'false' && !v1.min && callsOf('send', c0).length === 0, { wrap, v1 });
  await typeIn('#c-to', `${v1.value}bru`);
  await sleep(350);
  const s2 = await js(`Array.from(document.querySelectorAll('#addr-suggest [role=option]'), (o) => ({ text: o.textContent, name: (o.querySelector('.s-name') || {}).textContent || '' }))`);
  await key('Tab');
  const v2 = await js(`document.getElementById('c-to').value`);
  check('Tab escolhe e troca só o trecho digitado; nome com controle de direção aparece sem ele', s2.length === 2 && s2[1].name === 'ozurB' && !s2.some((o) => /[‪-‮]/.test(o.text)) && v2 === '"Silva, Ana" <silva@exemplo.test>, Bruno <bruno@exemplo.test>, ', { s2, v2 });
  // No meio do campo: só o trecho do cursor
  await click('#show-cc');
  await click('#show-bcc');
  await typeIn('#c-cc', 'x@exemplo.test, bru, z@exemplo.test', 'x@exemplo.test, bru'.length);
  await sleep(350);
  await key('Enter');
  const v3 = await js(`document.getElementById('c-cc').value`);
  check('Cc no meio do texto: troca só o endereço em edição', v3 === 'x@exemplo.test, Bruno <bruno@exemplo.test>, z@exemplo.test', v3);
  await typeIn('#c-bcc', 'an');
  await sleep(350);
  await key('Escape');
  const e1 = await js(`({ hidden: document.getElementById('addr-suggest').hidden, min: document.getElementById('compose').classList.contains('min'), focus: document.activeElement.id })`);
  await key('Escape');
  const e2 = await js(`document.getElementById('compose').classList.contains('min')`);
  check('Esc com a lista aberta só fecha a lista (o editor não minimiza); o 2º Esc minimiza', e1.hidden && !e1.min && e1.focus === 'c-bcc' && e2, { e1, e2 });
  await js(`(() => { const c = document.getElementById('compose'); c.classList.remove('min'); return true; })()`);
  const f0 = ipc.length;
  await typeIn('#c-bcc', 'an');
  await sleep(350);
  await key('Delete', { shiftKey: true });
  await settle(300);
  const forgot = ipcOf('contact-forget', f0);
  const left = await js(`Array.from(document.querySelectorAll('#addr-suggest [role=option]'), (o) => o.textContent)`);
  check('Shift+Delete esquece o endereço ativo (no main) e ele sai da lista', forgot.length === 1 && forgot[0].value === 'ana@exemplo.test' && left.length === 2 && !left.some((t) => t.includes('ana@exemplo.test')), { forgot, left });
  // Janela escondida não recebe os eventos de foco do Chromium: o blur vai sintético, como o do sistema
  await js(`(() => { const n = document.getElementById('c-bcc'); n.blur(); n.dispatchEvent(new FocusEvent('blur')); return true; })()`);
  const blurred = await js(`document.getElementById('addr-suggest').hidden`);
  check('sair do campo fecha a lista', blurred);
  // Modal da identidade: quantas sugestões e "Apagar sugestões"
  await click('#identity-btn');
  const foot0 = await js(`({ text: (document.getElementById('contacts-count') || {}).textContent, clear: !!document.getElementById('contacts-clear') && !document.getElementById('contacts-clear').hidden })`);
  const k0 = ipc.length;
  await click('#contacts-clear');
  const ask = await js(`!!document.getElementById('contacts-clear-ok') && document.activeElement.id`);
  await click('#contacts-clear-ok');
  await settle(300);
  const foot1 = await js(`({ text: (document.getElementById('contacts-count') || {}).textContent, clear: !document.getElementById('contacts-clear').hidden })`);
  check('identidade: "Sugestões de endereços: 5 guardadas"; apagar pergunta na linha (foco no Cancelar) e zera', foot0.text === 'Sugestões de endereços: 5 guardadas' && foot0.clear && ask === 'contacts-clear-cancel' && ipcOf('contacts-clear', k0).length === 1 && foot1.text === 'Sugestões de endereços: nenhuma guardada' && !foot1.clear, { foot0, ask, foot1 });
}

// ---------- 30-34. (1.6.0) conversas ----------
// Entrada com uma conversa (11, 13 e 15 pelos cabeçalhos; 13 e 15 não lidas, 15 com estrela e etiqueta), a 9 que o
// motor junta (não está na lista) e a minha resposta em Enviados; o resto sozinho. O thread responde como o motor.
const CONV_FOLDERS = [
  { path: 'INBOX', name: 'Entrada', special: 'inbox', level: 0, unseen: 2, total: 8, noselect: false },
  { path: 'Sent', name: 'Enviados', special: 'sent', level: 0, unseen: 0, total: 1, noselect: false },
  { path: 'Archive', name: 'Arquivo', special: 'archive', level: 0, unseen: 0, total: 0, noselect: false },
  { path: 'Trash', name: 'Lixeira', special: 'trash', level: 0, unseen: 0, total: 0, noselect: false },
  { path: 'Spam', name: 'Spam', special: 'junk', level: 0, unseen: 0, total: 2, noselect: false },
];
const CONV_TAGS = [{ id: 't1', keyword: 'palette_trabalho', name: 'Trabalho', tone: 'c2' }];
function convMessages() {
  const s = (uid, extra) => ({ ...summary(uid), keywords: [], references: [], inReplyTo: null, reply: false, draft: false, ...extra });
  const inbox = {
    9: s(9, { subject: 'Reunião', messageId: '<c9@t.test>', subjectKey: 'reunião' }),
    11: s(11, { subject: 'Reunião', messageId: '<c11@t.test>', subjectKey: 'reunião', from: { name: 'Ana Souza', address: 'ana@exemplo.test' } }),
    12: s(12, { subject: 'Boleto de dezembro', messageId: '<c12@t.test>', subjectKey: 'boleto de dezembro' }),
    13: s(13, { subject: 'Re: Reunião', messageId: '<c13@t.test>', inReplyTo: '<s1@t.test>', references: ['<c11@t.test>', '<s1@t.test>'], subjectKey: 'reunião', reply: true, seen: false, from: { name: 'Ana Souza', address: 'ana@exemplo.test' } }),
    14: s(14, { subject: 'Relatório anual', messageId: '<c14@t.test>', subjectKey: 'relatório anual' }),
    15: s(15, { subject: 'Re: Reunião', messageId: '<c15@t.test>', inReplyTo: '<c13@t.test>', references: ['<c11@t.test>', '<s1@t.test>', '<c13@t.test>'], subjectKey: 'reunião', reply: true, seen: false, flagged: true, keywords: ['palette_trabalho'], from: { name: 'Bruno Lima', address: 'bruno@exemplo.test' } }),
    16: s(16, { subject: 'Aviso de entrega', messageId: '<c16@t.test>', subjectKey: 'aviso de entrega' }),
    17: s(17, { subject: 'Convite', messageId: '<c17@t.test>', subjectKey: 'convite' }),
  };
  const sent = {
    1: { ...s(12, { subject: 'Re: Reunião', messageId: '<s1@t.test>', inReplyTo: '<c11@t.test>', references: ['<c11@t.test>'], subjectKey: 'reunião', reply: true, from: { name: 'Eu', address: 'eu@exemplo.test' }, to: [{ name: 'Ana Souza', address: 'ana@exemplo.test' }] }), uid: 1 },
  };
  return { inbox, sent };
}
const CONV_SNIPPETS = { 9: 'Primeira ideia', 11: 'Vamos marcar?', 13: 'Pode ser quinta', 15: 'Confirmado', 1: 'Quinta fica bom' };
function convModel(extra = {}) {
  const msgs = convMessages();
  const m = {
    folders: CONV_FOLDERS,
    tags: CONV_TAGS,
    openable: true,
    data: {},
    msgs,
    listed: [11, 12, 13, 14, 15, 16, 17],
    gone: new Set(),
    ...extra,
  };
  const store = (folder) => (folder === 'Sent' ? m.msgs.sent : folder === 'INBOX' ? m.msgs.inbox : {});
  m.handlers = {
    list: async (p) => {
      if (p.folder !== 'INBOX') return { ok: true, value: { folder: p.folder, total: 0, unseen: 0, messages: [], nextCursor: null, skipped: 0, uidValidity: '1' } };
      const messages = m.listed.filter((u) => m.msgs.inbox[u]).map((u) => ({ ...m.msgs.inbox[u] })).sort((a, b) => b.uid - a.uid);
      return { ok: true, value: { folder: 'INBOX', total: messages.length, unseen: messages.filter((x) => !x.seen).length, messages, nextCursor: null, skipped: 0, uidValidity: '1', canTag: true } };
    },
    open: async (p) => {
      const x = store(p.folder)[p.uid];
      if (!x || m.gone.has(`${p.folder}:${p.uid}`)) return { ok: false, error: { code: 'not-found', message: 'A mensagem não existe mais (foi apagada ou movida).' } };
      if (p.markSeen) x.seen = true;
      const html = m.bodies && m.bodies[`${p.folder}:${p.uid}`];
      return { ok: true, value: { ...x, folder: p.folder, text: `Texto ${p.uid}`, html: html || null, attachments: [], canTag: true } };
    },
    thread: async (p) => {
      if (m.threadError && p.scope === m.threadError.scope) return { ok: false, error: m.threadError.error };
      if (p.scope === 'related') {
        const target = p.folder === 'Sent' ? 'INBOX' : 'Sent';
        const list = Object.values(store(target)).filter((x) => x.subjectKey === 'reunião' && (target !== 'INBOX' || [9, 11, 13, 15].includes(x.uid)));
        return { ok: true, value: { folder: target, messages: list.map((x) => ({ ...x, folder: target, snippet: CONV_SNIPPETS[x.uid] || '' })).sort((a, b) => b.uid - a.uid), total: list.length, capped: false, method: 'headers', partial: null } };
      }
      const conv = Object.values(m.msgs.inbox).filter((x) => x.subjectKey === 'reunião').map((x) => x.uid).sort((a, b) => b - a);
      const ids = p.folder === 'INBOX' && p.uids.some((u) => conv.includes(u)) ? conv : p.uids;
      const list = ids.map((u) => store(p.folder)[u]).filter(Boolean);
      return { ok: true, value: { folder: p.folder, messages: list.map((x) => ({ ...x, folder: p.folder, snippet: CONV_SNIPPETS[x.uid] || '' })), total: list.length, capped: false, method: 'headers', partial: null } };
    },
  };
  return m;
}
const convState = () => js(`(() => {
  const s = window.__mailSmoke.state();
  return { ...s, rows: Array.from(document.querySelectorAll('#list .msg:not(.skeleton)')).map((r) => ({ uid: Number(r.dataset.uid), uids: r.dataset.uids || null, unread: r.classList.contains('unread'), label: r.getAttribute('aria-label') || '', text: r.textContent })),
    before: Array.from(document.querySelectorAll('#conv-before .conv-row')).map((r) => r.dataset.folder + ':' + r.dataset.uid),
    after: Array.from(document.querySelectorAll('#conv-after .conv-row')).map((r) => r.dataset.folder + ':' + r.dataset.uid),
    count: (document.querySelector('.conv-count') || {}).textContent || '',
    toolbar: Array.from(document.querySelectorAll('#reader-actions [data-action]')).map((b) => b.dataset.action + (b.disabled ? '-off' : '')),
    toolbarLabel: (document.getElementById('reader-actions') || { getAttribute: () => null }).getAttribute('aria-label') };
})()`);
const openConvRow = async () => {
  await click('#list .msg[data-uids]');
  await settle();
};

// 30. Linha da conversa e paginação
async function scenario30() {
  console.log('== 30. linha da conversa: contagem, participantes, não lidas, estrela e etiqueta; uma linha por conversa');
  await fresh(convModel());
  let st = await convState();
  const conv = st.rows.find((r) => r.uids);
  check('a conversa vira uma linha só (chave a mais nova) com as três mensagens; as outras ficam sozinhas', st.rows.length === 5 && !!conv && conv.uid === 15 && conv.uids === '15 13 11' && st.convs.length === 1 && st.convs[0].slice().sort((a, b) => a - b).join(',') === '11,13,15', { rows: st.rows.map((r) => [r.uid, r.uids]), convs: st.convs });
  check('linha da conversa: contagem 3, quem escreveu, não lida, estrela e a etiqueta no nome acessível', !!conv && conv.unread && /^Conversa com 3 mensagens, 2 não lidas\./.test(conv.label) && /Ana, Bruno/.test(conv.label) && /Etiqueta: Trabalho\./.test(conv.label) && /3/.test(conv.text), conv && conv.label);
  const flagged = await js(`(() => { const r = document.querySelector('#list .msg[data-uids]'); return !!r && (r.classList.contains('flagged') || !!r.querySelector('.star, .flag')); })()`);
  check('estrela de qualquer mensagem aparece na linha da conversa', flagged);
  // Paginação: a 2ª página traz uma resposta antiga da mesma conversa → a linha junta, sem duplicar
  const msgs = convMessages();
  const big = {};
  for (let u = 1; u <= 60; u++) big[u] = { ...summary(u), keywords: [], references: [], inReplyTo: null, reply: false, draft: false, subject: `Assunto ${u}`, messageId: `<p${u}@t.test>`, subjectKey: `assunto ${u}` };
  big[58] = { ...big[58], subject: 'Re: Assunto 5', subjectKey: 'assunto 5', inReplyTo: '<p5@t.test>', references: ['<p5@t.test>'], reply: true };
  const model = convModel({ msgs: { inbox: big, sent: msgs.sent } });
  model.handlers.list = async (p) => {
    const page = listPage({ uids: range(1, 60), refused: new Set([3]) }, 'INBOX', p.cursor, p.limit);
    page.messages = page.messages.map((x) => ({ ...big[x.uid] }));
    return { ok: true, value: page };
  };
  await fresh(model);
  st = await convState();
  const first = st.rows.length;
  await scrollEnd();
  await settle();
  st = await convState();
  const joined = st.rows.find((r) => r.uid === 58);
  check('conversa entre páginas: a 2ª página junta a antiga na linha da mais nova (58 linhas, nenhuma da 5 sozinha)', first === 50 && st.rows.length === 58 && !!joined && joined.uids === '58 5' && !st.rows.some((r) => r.uid === 5), { first, rows: st.rows.length, joined: joined && joined.uids });
  check('a não entregue continua contada no rodapé', /\b1 mensagem que o servidor não entregou/.test(await foot()), await foot());
}

// 31. Leitor em sanfona
async function scenario31() {
  console.log('== 31. leitor em sanfona: um iframe só, blocos recolhidos, Enviados junto, [ e ] e clique expandem');
  const model = convModel();
  model.bodies = { 'INBOX:11': '<p>Oi</p><div class="gmail_quote"><div class="gmail_attr">Em qua., Ana escreveu:</div><blockquote class="gmail_quote"><a href="https://golpe.example.net/x">https://banco.example.com.br</a></blockquote></div>' };
  await fresh(model);
  const before = calls.length;
  await openConvRow();
  let st = await convState();
  const opens = callsOf('open', before);
  const threads = callsOf('thread', before);
  check('abre a não lida mais antiga (13) e pede a conversa: pasta e depois Enviados', opens.length === 1 && opens[0].params.uid === 13 && opens[0].params.folder === 'INBOX' && threads.length === 2 && threads[0].params.scope === 'folder' && threads[1].params.scope === 'related' && threads[1].params.uids.slice().sort((a, b) => a - b).join(',') === '9,11,13,15', { opens: opens.map((c) => c.params), threads: threads.map((c) => c.params) });
  check('sanfona: 5 blocos (a 9 que o motor juntou e a resposta de Enviados), a 13 aberta, um iframe só', st.blocks.length === 5 && st.iframes === 1 && st.openUid === 13 && st.openFolder === 'INBOX' && JSON.stringify(st.before) === JSON.stringify(['INBOX:9', 'INBOX:11', 'Sent:1']) && JSON.stringify(st.after) === JSON.stringify(['INBOX:15']) && st.count === '5 mensagens', { blocks: st.blocks, before: st.before, after: st.after, iframes: st.iframes, count: st.count });
  const sentRow = await js(`(() => { const r = document.querySelector('.conv-row[data-folder="Sent"]'); return r ? { name: r.querySelector('.conv-name').textContent, tag: (r.querySelector('.conv-tag') || {}).textContent, snip: r.querySelector('.conv-snip').textContent, dir: r.querySelector('.conv-snip').getAttribute('dir') } : null; })()`);
  check('bloco de Enviados: "Você", "Enviados" e o trecho (dir=auto)', !!sentRow && sentRow.name === 'Você' && sentRow.tag === 'Enviados' && sentRow.snip === 'Quinta fica bom' && sentRow.dir === 'auto', sentRow);
  check('barra da conversa: responder/estrela da mensagem, arquivar/mover/spam/apagar/lida/etiquetas da conversa', st.toolbarLabel === 'Ações da conversa' && ['reply', 'replyAll', 'forward', 'flag', 'archive', 'moveTo', 'junk', 'delete', 'unread', 'tags'].every((a) => st.toolbar.includes(a)), st.toolbar);
  // ] → 15; [ → 13 (do cache: já lida, sem pedido); [ → Enviados 1
  let mark = calls.length;
  await key(']', {}, 'body');
  await settle();
  st = await convState();
  check('] expande a seguinte (15), ainda um iframe', st.openUid === 15 && st.iframes === 1 && callsOf('open', mark).length === 1, { open: st.openUid, iframes: st.iframes });
  mark = calls.length;
  await key('[', {}, 'body');
  await settle();
  st = await convState();
  check('[ volta à 13 pelo cache (sem pedir de novo)', st.openUid === 13 && callsOf('open', mark).length === 0, { open: st.openUid, opens: callsOf('open', mark).length });
  await key('[', {}, 'body');
  await settle();
  st = await convState();
  const sentOpen = callsOf('open', mark).pop();
  check('[ de novo: a resposta de Enviados abre na pasta dela', st.openUid === 1 && st.openFolder === 'Sent' && !!sentOpen && sentOpen.params.folder === 'Sent' && st.iframes === 1, { open: st.openUid, folder: st.openFolder });
  // Clique num bloco e Enter no bloco com o foco
  mark = calls.length;
  await click('.conv-row[data-folder="INBOX"][data-uid="11"]');
  await settle();
  st = await convState();
  check('clique no bloco expande (11)', st.openUid === 11 && st.openFolder === 'INBOX' && callsOf('open', mark).length === 1, { open: st.openUid });
  check('a citação do corpo da 11 vem recolhida', st.quoteCollapsed === true, st.quoteCollapsed);
  await js(`document.querySelector('.conv-row[data-uid="9"]').focus()`);
  await key('Enter');
  await settle();
  st = await convState();
  check('Enter no bloco com o foco expande (9)', st.openUid === 9, st.openUid);
  // Link enganoso da 11 clicado depois de trocar de bloco (o clique pode vir do iframe que acabou de sair): avisa
  send('link', { url: 'https://golpe.example.net/x' });
  await sleep(200);
  const modal = await js(`(document.getElementById('modal-root') || {}).textContent || ''`);
  check('link enganoso de outro bloco da conversa ainda avisa ("Link suspeito")', /Link suspeito/.test(modal) && /banco\.example\.com\.br/.test(modal), modal.slice(0, 120));
  await key('Escape');
  await settle();
  // Chega uma resposta (18): a recarga da lista a junta à linha e a conversa aberta é refeita, com o bloco "Nova"
  model.msgs.inbox[18] = { ...model.msgs.inbox[15], uid: 18, date: summary(18).date, messageId: '<c18@t.test>', inReplyTo: '<c15@t.test>', references: ['<c11@t.test>', '<c13@t.test>', '<c15@t.test>'], seen: false, flagged: false, keywords: [] };
  model.listed.push(18);
  mark = calls.length;
  await changed('INBOX');
  await sleep(900);
  await settle();
  st = await convState();
  const fresh18 = st.blocks.find((b) => b.uid === 18);
  check('resposta nova na pasta: a linha junta a 18 e a conversa ganha o bloco "Nova" (sem trocar a aberta)', st.rows.some((r) => r.uid === 18 && /^18 15 13 11/.test(r.uids || '')) && !!fresh18 && fresh18.fresh === true && st.openUid === 9 && st.iframes === 1 && callsOf('thread', mark).some((c) => c.params.scope === 'folder'), { rows: st.rows.map((r) => r.uids), blocks: st.blocks.map((b) => [b.uid, b.fresh]), open: st.openUid });
}

// 32. Operações na conversa
async function scenario32() {
  console.log('== 32. operações na conversa: lida, estrela, etiqueta, arquivar e apagar pegam as da pasta (as do motor também)');
  await fresh(convModel());
  await openConvRow();
  let mark = calls.length;
  await key('u', {}, 'body');
  await settle();
  const seen = callsOf('setFlags', mark).pop();
  check('U: lida/não lida em todas as desta pasta (a 9 do motor também; Enviados não)', !!seen && seen.params.folder === 'INBOX' && seen.params.uids.slice().sort((a, b) => a - b).join(',') === '9,11,13,15' && JSON.stringify(seen.params.remove) === '["\\\\Seen"]', seen && seen.params);
  mark = calls.length;
  await key('s', {}, 'body');
  await settle();
  const star = callsOf('setFlags', mark).pop();
  check('S: a estrela só na mensagem aberta', !!star && star.params.uids.join(',') === '13' && JSON.stringify(star.params.add) === '["\\\\Flagged"]', star && star.params);
  mark = calls.length;
  await click('#reader-actions [data-action="tags"]');
  await sleep(150);
  await js(`(() => { const i = Array.from(document.querySelectorAll('[role="menuitemcheckbox"]')).find((n) => /Trabalho/.test(n.textContent)); if (i) i.click(); })()`);
  await settle();
  await key('Escape');
  const tag = callsOf('setTags', mark).pop();
  check('Etiquetas: na conversa inteira desta pasta', !!tag && tag.params.uids.slice().sort((a, b) => a - b).join(',') === '9,11,13,15', tag && tag.params);
  mark = calls.length;
  await key('e', {}, 'body');
  await settle();
  const moved = callsOf('move', mark).pop();
  const st = await convState();
  const toastText = await js(`(document.getElementById('toasts') || {}).textContent || ''`);
  check('E: arquiva a conversa (todas desta pasta), a linha sai e o aviso fala da conversa', !!moved && moved.params.to === 'archive' && moved.params.uids.slice().sort((a, b) => a - b).join(',') === '9,11,13,15' && !st.rows.some((r) => r.uids) && st.rows.length === 4 && /Conversa arquivada/.test(toastText), { move: moved && moved.params, rows: st.rows.map((r) => r.uid), toast: toastText });
  // Apagar pela linha (menu) sem abrir: as do motor vêm antes do MOVE
  await fresh(convModel());
  mark = calls.length;
  await js(`(() => { const r = document.querySelector('#list .msg[data-uids]'); r.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 50, clientY: 50 })); })()`);
  await sleep(150);
  const menuLabel = await js(`(document.querySelector('[role="menu"]') || { getAttribute: () => null }).getAttribute('aria-label')`);
  await js(`(() => { const i = Array.from(document.querySelectorAll('[role="menuitem"]')).find((n) => /^Apagar$/.test(n.textContent.trim())); if (i) i.click(); })()`);
  await settle();
  const thr = callsOf('thread', mark).find((c) => c.params.uids.includes(15));
  const del = callsOf('move', mark).pop();
  check('menu da linha da conversa: "Ações da conversa"; Apagar resolve a conversa (thread) e move todas para a Lixeira', menuLabel === 'Ações da conversa' && !!thr && thr.params.scope === 'folder' && !!del && del.params.to === 'trash' && del.params.uids.slice().sort((a, b) => a - b).join(',') === '9,11,13,15', { menuLabel, thread: thr && thr.params, move: del && del.params });
}

// 33. Agrupar desligado, evento prefs e o botão do cabeçalho
async function scenario33() {
  console.log('== 33. agrupar desligado: uma linha por mensagem, leitor sem sanfona e sem thread; prefs e o botão do cabeçalho');
  await fresh(convModel({ conversations: false }));
  let st = await convState();
  check('desligado no mail:info: 7 linhas, nenhuma conversa', st.rows.length === 7 && !st.rows.some((r) => r.uids) && st.conversations === false, { rows: st.rows.length, conversations: st.conversations });
  let mark = calls.length;
  await click('#list .msg[data-uid="15"]');
  await settle();
  st = await convState();
  check('abrir sem agrupar: só o open (nenhum thread), sem blocos', callsOf('thread', mark).length === 0 && st.blocks.length === 0 && st.iframes === 1 && st.openUid === 15, { threads: callsOf('thread', mark).length, blocks: st.blocks.length });
  const btn = await js(`(() => { const b = document.querySelector('#list-head .group-toggle'); return b ? { pressed: b.getAttribute('aria-pressed'), label: b.getAttribute('aria-label') } : null; })()`);
  check('botão "Agrupar conversas" no cabeçalho, desligado', !!btn && btn.pressed === 'false' && btn.label === 'Agrupar conversas', btn);
  // Liga pelo botão: o main grava (mail:set-conversations), a lista reagrupa e o leitor ganha a conversa
  mark = calls.length;
  await click('#list-head .group-toggle');
  await settle();
  st = await convState();
  const set = ipc.filter((x) => x.channel === 'set-conversations').pop();
  const toastText = await js(`(document.getElementById('toasts') || {}).textContent || ''`);
  check('ligar pelo botão: grava pelo main, reagrupa a lista, aviso "Conversas agrupadas" e a aberta vira conversa', !!set && set.value === true && st.rows.length === 5 && st.conversations === true && /Conversas agrupadas/.test(toastText) && callsOf('thread', mark).length >= 1 && st.blocks.length === 5, { set, rows: st.rows.length, toast: toastText, blocks: st.blocks.length });
  // Desliga por outra tela/Configurações (evento prefs): uma linha por mensagem e o leitor sem sanfona
  send('prefs', { conversations: false });
  await settle();
  st = await convState();
  check('evento prefs desligando: 7 linhas, leitor sem blocos, a mesma mensagem aberta', st.rows.length === 7 && st.blocks.length === 0 && st.openUid === 15 && st.iframes === 1, { rows: st.rows.length, blocks: st.blocks.length, open: st.openUid });
  // Spam não agrupa nem mostra o botão
  await openFolder('Spam');
  const spamBtn = await js(`!!document.querySelector('#list-head .group-toggle')`);
  check('Spam: sem o botão de agrupar', spamBtn === false, spamBtn);
}

// 34. Erros da conversa
async function scenario34() {
  console.log('== 34. conversa: erro do thread, Enviados que não veio e bloco que sumiu');
  await fresh(convModel({ threadError: { scope: 'related', error: { code: 'offline', message: 'O servidor de e-mail demorou demais para responder. Tente de novo.' } } }));
  await openConvRow();
  let note = await js(`(document.getElementById('conv-notes') || {}).textContent || ''`);
  let st = await convState();
  check('Enviados que não veio: aviso com "Tentar de novo"; a conversa da pasta continua', /Suas respostas em Enviados não apareceram/.test(note) && /Tentar de novo/.test(note) && st.blocks.length === 4, { note, blocks: st.blocks.length });
  model.threadError = null;
  const mark = calls.length;
  await click('#conv-notes [data-action="conv-related-retry"]');
  await settle();
  st = await convState();
  note = await js(`(document.getElementById('conv-notes') || {}).textContent || ''`);
  check('"Tentar de novo" pede só Enviados e o bloco aparece', callsOf('thread', mark).length === 1 && callsOf('thread', mark)[0].params.scope === 'related' && st.blocks.length === 5 && !note, { calls: callsOf('thread', mark).map((c) => c.params.scope), blocks: st.blocks.length, note });
  // Bloco que sumiu do servidor: sai da conversa com o aviso
  model.gone.add('INBOX:9');
  await click('.conv-row[data-uid="9"]');
  await settle();
  st = await convState();
  const toastText = await js(`(document.getElementById('toasts') || {}).textContent || ''`);
  check('bloco que sumiu: sai da conversa, aviso e o vizinho abre', st.blocks.length === 4 && !st.blocks.some((b) => b.uid === 9) && /Esta mensagem não existe mais/.test(toastText) && st.openUid != null && st.iframes === 1, { blocks: st.blocks.map((b) => b.uid), toast: toastText, open: st.openUid });
  // Erro do thread da pasta: aviso "Não foi possível carregar a conversa inteira." (a mensagem abre do mesmo jeito)
  await fresh(convModel({ threadError: { scope: 'folder', error: { code: 'protocol', message: 'O servidor recusou.' } } }));
  await openConvRow();
  note = await js(`(document.getElementById('conv-notes') || {}).textContent || ''`);
  st = await convState();
  check('thread da pasta com erro: aviso com "Tentar de novo" e a mensagem aberta', /Não foi possível carregar a conversa inteira/.test(note) && st.openUid === 13 && st.iframes === 1, { note, open: st.openUid });
}

// ---------- 35-37. (1.6.0) achados da revisão das etapas 3 e 4 ----------
const sortedUids = (list) => (list || []).slice().sort((a, b) => a - b).join(',');
const threadsOf = (from = 0) => callsOf('thread', from).map((c) => `${c.params.scope}:${c.params.folder}`);

// 35. Conversa: ações que alteram o servidor pegam a conversa inteira e a pasta certa
async function scenario35() {
  console.log('== 35. conversa: ações logo depois de abrir, bloco de Enviados sozinho, menu da linha, arrastar, Lixeira');
  // E e Delete logo depois de abrir (thread lento): o MOVE espera a conversa, mesmo com a próxima já aberta
  for (const [label, k, wait] of [['E aos 350 ms', 'e', 350], ['Delete aos 350 ms', 'Delete', 350], ['E aos 60 ms (antes do tempo na mensagem)', 'e', 60]]) {
    const m = convModel();
    m.delay = (method) => (method === 'thread' ? 1500 : 0);
    await fresh(m);
    const mark = calls.length;
    await click('#list .msg[data-uids]');
    await sleep(wait);
    await key(k, {}, 'body');
    await sleep(3000);
    await settle();
    const moved = callsOf('move', mark).pop();
    check(`conversa: ${label} leva a conversa inteira (a 9, que só o motor conhecia, também)`, !!moved && sortedUids(moved.params.uids) === '9,11,13,15', moved && moved.params);
  }
  // Bloco de Enviados que sobrou sozinho (a da Entrada sumiu em outro aparelho): as ações valem na pasta dele
  {
    const m = convModel({ listed: [12, 14, 16, 17] });
    m.msgs.sent[1] = { ...m.msgs.sent[1], inReplyTo: '<c12@t.test>', references: ['<c12@t.test>'], subjectKey: 'boleto de dezembro', subject: 'Re: Boleto de dezembro' };
    m.handlers.thread = async (p) => {
      if (p.scope === 'related') return { ok: true, value: { folder: 'Sent', messages: [{ ...m.msgs.sent[1], folder: 'Sent', snippet: 'pago' }], total: 1, capped: false, method: 'headers', partial: null } };
      return { ok: true, value: { folder: 'INBOX', messages: [{ ...m.msgs.inbox[12], folder: 'INBOX', snippet: 'segue' }], total: 1, capped: false, method: 'headers', partial: null } };
    };
    await fresh(m);
    await click('#list .msg[data-uid="12"]');
    await settle();
    await key('u', {}, 'body');
    await settle();
    await key(']', {}, 'body');
    await settle();
    m.gone.add('INBOX:12');
    await key('[', {}, 'body');
    await settle();
    const st = await convState();
    let mark = calls.length;
    await key('s', {}, 'body');
    await settle();
    const flagged = callsOf('setFlags', mark).pop();
    mark = calls.length;
    await key('e', {}, 'body');
    await settle();
    const moved = callsOf('move', mark).pop();
    const after = await convState();
    check('bloco de Enviados sozinho: S e E valem em Enviados (nunca a UID 1 da Entrada) e o leitor fecha', st.openFolder === 'Sent' && st.openUid === 1 && !!flagged && flagged.params.folder === 'Sent' && !!moved && moved.params.folder === 'Sent' && sortedUids(moved.params.uids) === '1' && moved.params.to === 'archive' && !after.openUid, { open: [st.openFolder, st.openUid], flag: flagged && flagged.params, move: moved && moved.params, after: after.openUid });
  }
  // O bloco aberto sai da conversa numa recarga: os outros continuam à vista (o mais antigo não some)
  {
    const m = convModel();
    await fresh(m);
    await openConvRow();
    await click('.conv-row[data-folder="INBOX"][data-uid="9"]');
    await settle();
    const old = m.handlers.thread;
    m.handlers.thread = async (p) => {
      const r = await old(p);
      if (r.ok && p.scope === 'folder') r.value.messages = r.value.messages.filter((x) => x.uid !== 9);
      return r;
    };
    send('changed', { folder: 'Sent' });
    await sleep(1200);
    await settle();
    const st = await convState();
    check('bloco aberto que saiu da conversa: os outros blocos continuam todos na tela', st.before.length + st.after.length === st.blocks.length - (st.blocks.some((b) => b.open) ? 1 : 0) && st.before.includes('INBOX:11'), { before: st.before, after: st.after, blocks: st.blocks.map((b) => `${b.folder}:${b.uid}${b.open ? '*' : ''}`) });
  }
  // Menu da linha: lida, estrela e etiqueta pegam a conversa inteira; Etiquetas põe/tira conforme todas têm
  {
    await fresh(convModel());
    const rowMenu = () => js(`(() => { const r = document.querySelector('#list .msg[data-uids]'); r.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 50, clientY: 50 })); return true; })()`);
    let mark = calls.length;
    await rowMenu();
    await sleep(150);
    await menuPick('Marcar como lida');
    await settle();
    const seenCall = callsOf('setFlags', mark).pop();
    mark = calls.length;
    await rowMenu();
    await sleep(150);
    const items = await menuItems();
    await menuPick('Trabalho');
    await settle();
    const tagCall = callsOf('setTags', mark).pop();
    check('menu da linha da conversa: "Marcar como lida" e a etiqueta pegam 9, 11, 13 e 15; Trabalho (só na 15) vem desmarcado e põe', !!seenCall && sortedUids(seenCall.params.uids) === '9,11,13,15' && (items.find((i) => i.label === 'Trabalho') || {}).checked === 'false' && !!tagCall && sortedUids(tagCall.params.uids) === '9,11,13,15' && JSON.stringify(tagCall.params.add) === '["palette_trabalho"]' && tagCall.params.remove.length === 0, { seen: seenCall && seenCall.params.uids, items, tags: tagCall && tagCall.params });
  }
  // Conversa misturada pelo leitor (L): Trabalho só na 15 = desmarcado; clicar põe nas 4; depois, todas têm = marcado e tira
  {
    const m = convModel();
    await fresh(m);
    await openConvRow();
    await click('#reader-actions [data-action="tags"]');
    await sleep(150);
    const first = await menuItems();
    let mark = calls.length;
    await menuPick('Trabalho');
    await settle();
    const put = callsOf('setTags', mark).pop();
    const second = await menuItems();
    mark = calls.length;
    await menuPick('Trabalho');
    await settle();
    const take = callsOf('setTags', mark).pop();
    await key('Escape');
    check('etiquetas da conversa pelo leitor: aria-checked segue "todas têm"; põe nas 4 e depois tira das 4', (first.find((i) => i.label === 'Trabalho') || {}).checked === 'false' && !!put && JSON.stringify(put.params.add) === '["palette_trabalho"]' && sortedUids(put.params.uids) === '9,11,13,15' && (second.find((i) => i.label === 'Trabalho') || {}).checked === 'true' && !!take && JSON.stringify(take.params.remove) === '["palette_trabalho"]' && sortedUids(take.params.uids) === '9,11,13,15', { first, put: put && put.params, second, take: take && take.params });
  }
  // Arrastar a linha da conversa para uma pasta: todas desta pasta
  {
    await fresh(convModel());
    const mark = calls.length;
    await js(`(() => {
      const row = document.querySelector('#list .msg[data-uids]');
      const dt = new DataTransfer();
      row.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
      const target = document.querySelector('#folders .folder[data-path="Archive"]');
      target.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
      target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
      return true;
    })()`);
    await settle();
    const mv = callsOf('move', mark).pop();
    check('arrastar a linha da conversa leva todas desta pasta (a 9 também)', !!mv && JSON.stringify(mv.params.to) === '{"folder":"Archive"}' && sortedUids(mv.params.uids) === '9,11,13,15', mv && mv.params);
  }
  // Lixeira: Delete apaga de vez a conversa desta pasta, com a contagem na confirmação; a pasta par é nula
  {
    const m = convModel();
    const base = m.handlers;
    const asTrash = (r) => (r && r.ok && r.value ? { ...r, value: { ...r.value, folder: 'Trash', ...(Array.isArray(r.value.messages) ? { messages: r.value.messages.map((x) => ({ ...x, folder: 'Trash' })) } : {}) } } : r);
    m.handlers = {
      ...base,
      list: async (p) => (p.folder === 'Trash' ? asTrash(await base.list({ ...p, folder: 'INBOX' })) : base.list(p)),
      open: async (p) => (p.folder === 'Trash' ? asTrash(await base.open({ ...p, folder: 'INBOX' })) : base.open(p)),
      thread: async (p) => {
        if (p.folder !== 'Trash') return base.thread(p);
        if (p.scope === 'related') return { ok: true, value: { folder: null, messages: [], total: 0, capped: false, method: 'none', partial: null } };
        return asTrash(await base.thread({ ...p, folder: 'INBOX' }));
      },
    };
    await fresh(m);
    await openFolder('Trash');
    await openConvRow();
    const mark = calls.length;
    await key('Delete', {}, 'body');
    await sleep(300);
    const modal = await js(`(document.querySelector('[role=alertdialog]') || {}).textContent || ''`);
    await click('#confirm-ok');
    await settle();
    const del = callsOf('deleteForever', mark).pop();
    check('Lixeira: "As 4 mensagens desta conversa…" e deleteForever com as 4', /As 4 mensagens desta conversa nesta pasta serão apagadas do servidor para sempre/.test(modal) && !!del && del.params.folder === 'Trash' && sortedUids(del.params.uids) === '9,11,13,15', { modal: modal.slice(0, 160), del: del && del.params });
  }
  // Responder a um bloco de Enviados não marca a cópia como respondida; Enviados renomeada tira a conversa
  {
    await fresh(convModel());
    await openConvRow();
    await click('.conv-row[data-folder="Sent"][data-uid="1"]');
    await settle();
    const st = await convState();
    await js('document.activeElement && document.activeElement.blur()');
    await key('r', {}, 'body');
    await sleep(200);
    const reply = await js('state.compose ? { replyTo: state.compose.replyTo, mode: state.compose.mode } : null');
    check('responder ao bloco de Enviados: replyTo null (sem \\\\Answered na cópia)', st.openFolder === 'Sent' && !!reply && reply.replyTo === null, { open: [st.openFolder, st.openUid], reply });
    await fresh(convModel());
    await openConvRow();
    const before = await convState();
    send('folder-changed', { from: 'Sent', to: 'Enviadas' });
    await settle();
    const after = await convState();
    check('Enviados renomeada com a conversa aberta: a conversa sai, a 13 continua aberta num iframe só', before.blocks.length === 5 && after.blocks.length === 0 && after.openUid === 13 && after.iframes === 1, { before: before.blocks.length, after: after.blocks.length, open: after.openUid });
  }
  // Filtro "Não lidas" com conversas: as 2 não lidas numa linha; abrir mostra a conversa inteira
  {
    const m = convModel();
    m.handlers.search = async () => {
      const hits = [15, 13].map((u) => ({ ...m.msgs.inbox[u] }));
      return { ok: true, value: { folder: 'INBOX', total: hits.length, unseen: 2, messages: hits, nextCursor: null, skipped: 0, canTag: true } };
    };
    await fresh(m);
    await click('#f-unseen');
    await settle();
    let st = await convState();
    const rows = st.rows.map((r) => [r.uid, r.uids]);
    const mark = calls.length;
    await openConvRow();
    st = await convState();
    check('filtro "Não lidas" com conversas: uma linha com as 2; abrir pede a conversa e mostra os 5 blocos', rows.length === 1 && rows[0][1] === '15 13' && callsOf('thread', mark).length >= 1 && st.blocks.length === 5, { rows, blocks: st.blocks.length });
  }
  // Mais de 100 na conversa: o motor manda capped e o cabeçalho avisa
  {
    const m = convModel();
    const base = m.handlers.thread;
    m.handlers.thread = async (p) => {
      const r = await base(p);
      if (r.ok && p.scope === 'folder') r.value = { ...r.value, capped: true, total: 140 };
      return r;
    };
    await fresh(m);
    await openConvRow();
    const capped = await js(`(document.querySelector('.conv-capped') || {}).textContent || ''`);
    check('conversa com mais de 100: "Mostrando as 100 mais recentes"', capped === 'Mostrando as 100 mais recentes', capped);
  }
}

// 36. Conversa: pedidos ao andar, foco, alturas e etiquetas numa pasta que não guarda palavras novas
async function scenario36() {
  console.log('== 36. conversa: pedidos ao andar (j/k), foco, alturas e etiquetas com canTag false');
  // Mensagem sozinha que não responde a nada: sem busca na pasta (só a pasta par); j j j rápido não pede conversa
  await fresh(convModel());
  let mark = calls.length;
  await click('#list .msg[data-uid="17"]');
  await settle();
  const one = threadsOf(mark);
  mark = calls.length;
  for (let i = 0; i < 3; i++) {
    await key('j', {}, 'body');
    await sleep(120);
  }
  const walking = threadsOf(mark);
  await settle();
  const walked = threadsOf(mark);
  check('mensagem sozinha sem References: sem thread da pasta (só Enviados); andar rápido com j não pede conversa', !one.includes('folder:INBOX') && one.includes('related:INBOX') && walking.length === 0 && walked.length <= 2, { one, walking, walked });
  // Enter num bloco: o foco fica no leitor; Esc no menu de etiquetas depois de uma recarga volta ao botão
  {
    const m = convModel();
    await fresh(m);
    await openConvRow();
    await js(`document.querySelector('.conv-row[data-uid="11"]').focus()`);
    await key('Enter');
    await settle();
    const f = await js(`({ tag: document.activeElement.tagName, inReader: document.getElementById('reader').contains(document.activeElement), open: window.__mailSmoke.state().openUid })`);
    check('Enter num bloco: o foco fica no leitor (não vai para o body)', f.inReader && f.tag !== 'BODY' && f.open === 11, f);
    await click('#reader-actions [data-action="tags"]');
    await sleep(150);
    m.msgs.inbox[11].seen = false;
    await changed('INBOX');
    await js(`(() => { const n = document.querySelector('.popmenu'); if (n) n.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); return true; })()`);
    const g = await js(`({ tag: document.activeElement.tagName, action: document.activeElement.dataset ? document.activeElement.dataset.action : null })`);
    check('Esc no menu de etiquetas depois de uma recarga: o foco volta ao botão Etiquetas', g.action === 'tags', g);
  }
  // Alturas: numa janela baixa os blocos de baixo (os mais novos) ficam dentro do leitor e o corpo com 150px ou mais
  for (const [count, open] of [[6, 3], [14, 7]]) {
    const msgs = { inbox: {}, sent: {} };
    const sm = (uid, extra) => ({ ...summary(uid), keywords: [], references: [], inReplyTo: null, reply: false, draft: false, ...extra });
    for (let u = 1; u <= count; u++) msgs.inbox[u] = sm(u, { subject: u === 1 ? 'Projeto' : 'Re: Projeto', subjectKey: 'projeto', messageId: `<h${u}@t.test>`, inReplyTo: u > 1 ? `<h${u - 1}@t.test>` : null, references: u > 1 ? ['<h1@t.test>', `<h${u - 1}@t.test>`] : [], reply: u > 1, seen: u !== open });
    const m = convModel({ msgs, listed: range(1, count) });
    m.handlers.open = async (p) => ({ ok: true, value: { ...msgs.inbox[p.uid], seen: true, folder: p.folder, text: 'Texto\n'.repeat(60), html: null, attachments: count > 6 ? [{ id: 'a1', filename: 'planilha.xlsx', size: 1000, contentType: 'application/vnd.ms-excel' }] : [], canTag: true } });
    m.handlers.thread = async (p) => (p.scope === 'related' ? { ok: true, value: { folder: 'Sent', messages: [], total: 0, capped: false, method: 'headers', partial: null } } : { ok: true, value: { folder: 'INBOX', messages: range(1, count).reverse().map((u) => ({ ...msgs.inbox[u], folder: 'INBOX', snippet: `trecho ${u}` })), total: count, capped: false, method: 'headers', partial: null } });
    await fresh(m);
    await click('#list .msg[data-uids]');
    await settle();
    for (const h of [700, 560]) {
      win.setContentSize(1100, h);
      await sleep(300);
      const r = await js(`(() => { const R = (s) => { const n = document.querySelector(s); if (!n) return null; const b = n.getBoundingClientRect(); return { top: Math.round(b.top), bottom: Math.round(b.bottom), h: Math.round(b.height) }; }; const a = document.getElementById('conv-after'); return { reader: R('#reader'), body: R('#body-wrap'), after: R('#conv-after'), afterScrolls: !!a && a.scrollHeight > a.clientHeight + 1, open: window.__mailSmoke.state().openUid }; })()`);
      check(`alturas da conversa (${count} mensagens, 1100x${h}): os blocos de baixo dentro do leitor e o corpo com 150px ou mais`, !!r.after && r.after.bottom <= r.reader.bottom + 1 && !!r.body && r.body.h >= 150, r);
    }
    win.setContentSize(1100, 700);
    await sleep(200);
  }
  // canTag false (o Dovecot cheio de palavras perde o \*): tirar sempre; pôr só as que a pasta já guarda (tagKeywords)
  {
    const tags2 = [{ id: 't1', keyword: 'palette_trabalho', name: 'Trabalho', tone: 1 }, { id: 't2', keyword: 'palette_casa', name: 'Casa', tone: 3 }];
    const m = { folders: FOLDERS, data: { INBOX: INBOX() }, tags: tags2, keywords: { 3: ['palette_casa'] }, canTag: false, openable: true };
    await fresh(m);
    await click('#list .msg[data-uid="3"]');
    await settle();
    const btn = await js(`(() => { const b = document.querySelector('#reader-actions [data-action="tags"]'); return b ? { disabled: b.disabled } : null; })()`);
    await click('#reader-actions [data-action="tags"]');
    await sleep(150);
    const items = await menuItems();
    const mark = calls.length;
    await menuPick('Casa');
    await settle();
    const take = callsOf('setTags', mark).pop();
    await key('Escape');
    check('canTag false sem palavras guardadas: Etiquetas ligado para tirar; Casa (marcada) tira, Trabalho fica desligado', !!btn && !btn.disabled && (items.find((i) => i.label === 'Casa') || {}).disabled === false && (items.find((i) => i.label === 'Trabalho') || {}).disabled === true && !!take && JSON.stringify(take.params.remove) === '["palette_casa"]', { btn, items, take: take && take.params });
    await fresh({ ...m, keywords: {} });
    await click('#list .msg[data-uid="4"]');
    await settle();
    await js(`(() => { if (state.message) { state.message.canTag = false; state.message.tagKeywords = ['palette_trabalho']; refreshReaderActions(); } return true; })()`);
    await click('#reader-actions [data-action="tags"]');
    await sleep(150);
    const items2 = await menuItems();
    await key('Escape');
    check('canTag false com a palavra já guardada (tagKeywords): Trabalho dá para pôr, Casa não', (items2.find((i) => i.label === 'Trabalho') || {}).disabled === false && (items2.find((i) => i.label === 'Casa') || {}).disabled === true, items2);
  }
}

// 37. Filtros e sugestões: endereço digitado não é trocado, foco, datas, estilo, barra larga demais, busca igual
async function scenario37() {
  console.log('== 37. sugestões e filtros: endereço digitado, foco ao tirar filtro, "Até" no futuro, ×, barra larga, busca igual');
  const contacts = [{ name: 'Ana Lima', address: 'ana@empresa.com.br' }];
  await fresh({ folders: FOLDERS, data: { INBOX: INBOX() }, contacts, contactsCount: 1 });
  await js(`openCompose({ mode: 'new' }); true`);
  await typeIn('#c-to', 'ana@empresa.com');
  await sleep(350);
  const sug = await js(`Array.from(document.querySelectorAll('#addr-suggest [role=option]'), (o) => ({ text: o.textContent, selected: o.getAttribute('aria-selected') }))`);
  await key('Tab');
  const v1 = await js(`document.getElementById('c-to').value`);
  check('Para: endereço completo digitado + Tab fica com ele (a sugestão parecida não vem escolhida)', v1 === 'ana@empresa.com' && sug.length === 1 && sug[0].selected !== 'true', { sug, v1 });
  await js(`document.getElementById('cc-row').hidden = false; true`);
  await typeIn('#c-cc', 'x@exemplo.test, ana@empresa.com');
  await sleep(350);
  await key('Enter');
  const v2 = await js(`document.getElementById('c-cc').value`);
  check('Cc colado "x@…, ana@empresa.com" + Enter fica como colado', !/empresa\.com\.br/.test(v2), v2);
  // A sugestão que é o próprio endereço digitado vem escolhida (com o nome)
  await typeIn('#c-to', 'ana@empresa.com.br');
  await sleep(350);
  await key('Tab');
  const v3 = await js(`document.getElementById('c-to').value`);
  check('o endereço inteiro digitado igual ao da sugestão: Tab escolhe (com o nome)', /Ana Lima/.test(v3) && /ana@empresa\.com\.br/.test(v3), v3);
  // Lista velha: digitou "an", continuou outro endereço e Tab antes da consulta nova
  await typeIn('#c-to', 'an');
  await sleep(350);
  await js(`(() => { const n = document.getElementById('c-to'); n.value = 'antonio@outro.test'; n.dispatchEvent(new Event('input', { bubbles: true })); n.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })); return true; })()`);
  await sleep(300);
  const v4 = await js(`document.getElementById('c-to').value`);
  check('"antonio@outro.test" + Tab logo depois de digitar: não vira a sugestão velha', v4 === 'antonio@outro.test', v4);
  // Filtro de contato: e-mail completo + Enter filtra por ele
  await js(`document.getElementById('compose').hidden = true; state.compose = null; true`);
  await click('#f-contact');
  await sleep(100);
  await typeIn('#contact-filter-input', 'ana@empresa.com');
  await sleep(350);
  let c0 = calls.length;
  await key('Enter');
  await settle();
  const s1 = lastSearch(c0);
  check('filtro de contato: "ana@empresa.com" + Enter filtra por ana@empresa.com', !!s1 && s1.filters && s1.filters.contact === 'ana@empresa.com', s1);
  // Foco: × do chip e "Limpar filtros" somem com o foco neles
  await fresh({ folders: FOLDERS, data: { INBOX: INBOX() }, tags: TAGS5 });
  await js(`setFilters({ tag: 'palette_trabalho' }); true`);
  await settle();
  await js(`document.getElementById('f-tag-x').focus(); document.getElementById('f-tag-x').click(); true`);
  await settle();
  const a = await js(`({ id: document.activeElement && document.activeElement.id, tab: document.activeElement && document.activeElement.getAttribute('tabindex') })`);
  await js(`setFilters({ unseen: true }); true`);
  await settle();
  await js(`document.getElementById('f-clear').focus(); document.getElementById('f-clear').click(); true`);
  await settle();
  const b = await js(`({ id: document.activeElement && document.activeElement.id, tab: document.activeElement && document.activeElement.getAttribute('tabindex') })`);
  check('foco: × do chip vai para o chip; "Limpar filtros" vai para o 1º chip (parada de Tab certa)', a.id === 'f-tag' && a.tab === '0' && b.id === 'f-unseen' && b.tab === '0', { a, b });
  // Esc na busca vazia com filtros (nada muda): a lista não recarrega
  await js(`setFilters({ flagged: true }); true`);
  await settle();
  c0 = calls.length;
  await js(`(() => { const s = document.getElementById('search'); s.focus(); s.value = ''; s.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); return true; })()`);
  await settle();
  await js(`setFilters({ flagged: true }); true`);
  await settle();
  check('Esc na busca vazia e a mesma escolha de novo: nenhuma busca nova', callsOf('search', c0).length === 0, callsOf('search', c0).map((c) => c.params));
  // "Até" no futuro: o modal recusa
  await fresh({ folders: FOLDERS, data: { INBOX: INBOX() } });
  await js(`periodModal(); true`);
  const future = new Date(Date.now() + 20 * 86400000);
  const day = `${future.getFullYear()}-${String(future.getMonth() + 1).padStart(2, '0')}-${String(future.getDate()).padStart(2, '0')}`;
  c0 = calls.length;
  await js(`(() => { document.getElementById('period-from').value = ''; document.getElementById('period-to').value = ${JSON.stringify(day)}; document.getElementById('period-ok').click(); return true; })()`);
  await settle();
  const st = await smoke();
  const err = await js(`(document.querySelector('.modal-error') || {}).textContent || ''`);
  check('"Até" no futuro: o modal recusa ("A data final não pode ser no futuro.") sem buscar', st.modal === 'period' && err === 'A data final não pode ser no futuro.' && callsOf('search', c0).length === 0, { modal: st.modal, err });
  await key('Escape');
  // O × dos anexos do editor continua o dele (sem fundo, cantos de 6px, sem borda)
  const x = await js(`(() => { const chip = document.createElement('div'); chip.className = 'file-chip'; const b = document.createElement('button'); b.className = 'chip-x'; chip.append(b); document.body.append(chip); const cs = getComputedStyle(b); const r = { bg: cs.backgroundColor, radius: [cs.borderTopLeftRadius, cs.borderTopRightRadius], border: cs.borderTopWidth }; chip.remove(); return r; })()`);
  check('× dos anexos do editor: sem fundo, cantos de 6px, sem borda (o dos chips não vaza)', x.bg === 'rgba(0, 0, 0, 0)' && x.radius[0] === '6px' && x.radius[1] === '6px' && x.border === '0px', x);
  // Barra de filtros mais larga que a lista: a borda esmaece e a roda vertical rola para o lado
  await fresh({ folders: FOLDERS, data: { INBOX: INBOX() }, tags: TAGS5 });
  win.setContentSize(1100, 700);
  await sleep(300);
  const bar0 = await js(`(() => { const b = document.getElementById('filter-bar'); return { over: b.scrollWidth > b.clientWidth, right: b.classList.contains('more-right'), left: b.classList.contains('more-left') }; })()`);
  await js(`(() => { const b = document.getElementById('filter-bar'); b.dispatchEvent(new WheelEvent('wheel', { deltaY: 400, bubbles: true, cancelable: true })); return true; })()`);
  await sleep(200);
  const bar1 = await js(`(() => { const b = document.getElementById('filter-bar'); return { scroll: Math.round(b.scrollLeft), left: b.classList.contains('more-left') }; })()`);
  check('barra de filtros larga demais: esmaece à direita; a roda rola e esmaece à esquerda', bar0.over ? bar0.right && !bar0.left && bar1.scroll > 0 && bar1.left : true, { bar0, bar1 });
}

// ---------- 38–39. assinatura com imagem e HTML importado (1.6.0) ----------
const PNG1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const SANDBOX = 'allow-popups allow-popups-to-escape-sandbox';
ipcMain.handle('mail:signature-pick-image', async () => {
  ipc.push({ channel: 'sig-pick-image' });
  return model && model.sigPick ? model.sigPick() : { ok: false, canceled: true };
});
ipcMain.handle('mail:signature-import', async () => {
  ipc.push({ channel: 'sig-import' });
  return model && model.sigImport ? model.sigImport() : { ok: false, canceled: true };
});
ipcMain.handle('mail:signature-fetch', async (_e, token) => {
  ipc.push({ channel: 'sig-fetch', value: token });
  return model && model.sigFetch ? model.sigFetch(token) : { ok: false, error: { code: 'expired', message: 'A importação expirou. Importe o arquivo de novo.' } };
});
ipcMain.handle('mail:signature-preview', async (_e, p) => {
  ipc.push({ channel: 'sig-preview', value: JSON.parse(JSON.stringify(p == null ? null : p)) });
  if (model && model.sigPreview) return model.sigPreview(p);
  const rev = model && model.identity && model.identity.sig ? model.identity.sig.rev : null;
  return { ok: true, rev: p == null ? rev : null, html: `<div class="palette-signature">Ana<br><img src="${PNG1}" alt="Logo"></div>` };
});
const IMAGE_SIG = (rev, extra = {}) => ({ kind: 'image', rev, alt: 'Logo Vincii', width: 300, height: 100, link: 'https://vincii.exemplo.test/', images: 1, imageWidth: 300, imageHeight: 100, bytes: 12345, htmlBytes: 0, source: 'rodape.png', ...extra });
const sigState = () => js(`(() => {
  const band = document.getElementById('compose-sig');
  const kinds = Array.from(document.querySelectorAll('#identity-kind .seg-opt'), (b) => ({ kind: b.dataset.kind, label: b.textContent, checked: b.getAttribute('aria-checked'), tab: b.tabIndex }));
  const frame = (where) => { const f = document.querySelector(where + ' .sig-frame'); return f ? { sandbox: f.getAttribute('sandbox'), csp: f.getAttribute('csp'), srcdoc: f.srcdoc, title: f.title } : null; };
  return {
    kinds,
    focus: document.activeElement ? document.activeElement.id : null,
    hidden: { image: !!(document.getElementById('identity-panel-image') || {}).hidden, html: !!(document.getElementById('identity-panel-html') || {}).hidden },
    preview: frame('#identity-preview'),
    previewText: ((document.querySelector('#identity-preview .sig-preview-empty') || {}).textContent) || '',
    imageName: ((document.getElementById('identity-image-name') || {}).textContent) || '',
    htmlName: ((document.getElementById('identity-html-name') || {}).textContent) || '',
    thumb: ((document.querySelector('#identity-image .sig-thumb img') || {}).src || '').slice(0, 22),
    width: ((document.getElementById('identity-sig-width') || {}).value) || '',
    alt: ((document.getElementById('identity-sig-alt') || {}).value) || '',
    text: ((document.getElementById('identity-signature') || {}).value) || '',
    notes: Array.from(document.querySelectorAll('#identity-notes .sig-note'), (n) => ({ kind: n.dataset.kind, text: n.firstChild ? n.firstChild.textContent : '', elements: n.querySelectorAll('img, script').length, warn: n.classList.contains('warn') })),
    fetchBtn: !!document.getElementById('identity-fetch'),
    band: band && !band.hidden ? { state: band.dataset.state, open: band.classList.contains('open'), text: ((band.querySelector('.sig-text') || {}).textContent) || '', buttons: Array.from(band.querySelectorAll('button'), (b) => b.id), frame: frame('#compose-sig') } : null,
    body: ((document.getElementById('c-body') || {}).value),
  };
})()`);
const sigModel = (extra = {}) => ({ folders: FOLDERS, data: { INBOX: INBOX() }, openable: true, identity: { displayName: 'Eu', signature: 'Ana Souza', sig: null, sigBlock: '-- \nAna Souza' }, ...extra });

async function scenario38() {
  console.log('== 38. "Nome e assinatura": tipos, imagem, prévia, HTML importado e salvar');
  const m = sigModel();
  await fresh(m);
  await click('#identity-btn');
  await sleep(300);
  let st = await sigState();
  let s = await smoke();
  check('modal: "Nome e assinatura" com Só texto / Texto e imagem / HTML importado (radiogroup), Só texto marcado, painéis escondidos', s.modal === 'identity' && st.kinds.map((k) => k.label).join('|') === 'Só texto|Texto e imagem|HTML importado' && st.kinds[0].checked === 'true' && st.kinds[0].tab === 0 && st.kinds[1].tab === -1 && st.hidden.image && st.hidden.html && !st.preview, st);
  await js(`document.getElementById('identity-kind-text').focus(); true`);
  await key('ArrowRight');
  const k1 = await sigState();
  await key('End');
  const k2 = await sigState();
  await key('Home');
  const k3 = await sigState();
  await key('ArrowLeft');
  const k4 = await sigState();
  const on = (x) => (x.kinds.find((k) => k.checked === 'true') || {}).kind;
  check('setas, Home e End trocam o tipo e o foco (dá a volta)', on(k1) === 'image' && k1.focus === 'identity-kind-image' && !k1.hidden.image && on(k2) === 'html' && on(k3) === 'text' && on(k4) === 'html' && k4.focus === 'identity-kind-html', [on(k1), k1.focus, on(k2), on(k3), on(k4)]);
  await click('#identity-kind-image');
  await sleep(350);
  await click('#identity-save');
  await sleep(100);
  s = await smoke();
  st = await sigState();
  check('Texto e imagem sem imagem: "Escolha uma imagem." no modal, nenhum pedido; prévia diz para escolher', s.modalError === 'Escolha uma imagem.' && !ipcOf('update-identity').length && st.previewText === 'Escolha uma imagem para ver a prévia.', { err: s.modalError, preview: st.previewText });
  m.sigPick = () => ({ ok: true, token: 'tok-img', name: 'rodape.png', type: 'png', width: 300, height: 100, bytes: 12345, thumb: PNG1 });
  m.sigPreview = () => ({ ok: true, rev: null, html: `<div class="palette-signature">Ana<br><img src="${PNG1}" alt="Logo"><img src="x" onerror="parent.__pwn=1"><script>parent.__pwn=2</script></div>` });
  await click('#identity-pick-image');
  await sleep(600);
  st = await sigState();
  const pv = ipcOf('sig-preview').slice(-1)[0];
  check('escolher imagem: nome, dimensões e tamanho; miniatura; largura sugerida 300; prévia pedida com o token e o texto', /^rodape\.png · 300 × 100 · 12 KB$/.test(st.imageName) && st.thumb === 'data:image/png;base64,' && st.width === '300' && !!pv && pv.value.sig.imageToken === 'tok-img' && pv.value.sig.kind === 'image' && pv.value.sig.width === 300 && pv.value.sig.alt === 'Eu' && pv.value.text === 'Ana Souza', { st: { name: st.imageName, thumb: st.thumb, width: st.width }, pv: pv && pv.value });
  const pwn = await js(`window.__pwn || null`);
  check('prévia: iframe com Safe.SANDBOX e a CSP do e-mail; script e onerror do HTML que veio saem; a imagem data: fica', !!st.preview && st.preview.sandbox === SANDBOX && /default-src 'none'/.test(st.preview.csp) && /img-src data:/.test(st.preview.csp) && !/<script|onerror/i.test(st.preview.srcdoc) && /src="data:image\/png;base64,/.test(st.preview.srcdoc) && pwn === null && (await smoke()).sigFrames.some((f) => f.where === 'modal' && f.sandbox === SANDBOX), { preview: st.preview && { sandbox: st.preview.sandbox, csp: st.preview.csp }, pwn });
  await setValue('#identity-sig-link', 'javascript:alert(1)');
  await click('#identity-save');
  await sleep(100);
  s = await smoke();
  check('link javascript: recusado no modal, sem pedido', s.modalError === 'O link precisa começar com https:// ou http://.' && !ipcOf('update-identity').length, s.modalError);
  await setValue('#identity-sig-link', 'https://vincii.exemplo.test');
  await setValue('#identity-sig-alt', 'Logo Vincii');
  m.updateIdentity = (p) => {
    m.identity = { displayName: p.displayName, signature: p.signature, sig: p.sig.kind === 'text' ? null : p.sig.kind === 'image' ? IMAGE_SIG('r1abcd-000001') : { kind: 'html', rev: 'r3abcd-000003', alt: '', width: null, height: null, link: '', images: 3, imageWidth: null, imageHeight: null, bytes: 4096, htmlBytes: 2048, source: 'assinatura.htm' }, sigBlock: `-- \n${p.signature}` };
    return true;
  };
  await click('#identity-save');
  await sleep(400);
  s = await smoke();
  const up = ipcOf('update-identity').slice(-1)[0];
  check('salvar: o pedido leva nome, texto e o sig (tipo, token, alt, link, largura); fecha, "Identidade salva" e o resumo vem do main', !!up && JSON.stringify(up.value) === JSON.stringify({ displayName: 'Eu', signature: 'Ana Souza', sig: { kind: 'image', alt: 'Logo Vincii', link: 'https://vincii.exemplo.test', width: 300, imageToken: 'tok-img' } }) && s.modal === null && s.toasts.includes('Identidade salva') && s.sig && s.sig.kind === 'image' && s.sig.rev === 'r1abcd-000001', { up: up && up.value, modal: s.modal, sig: s.sig });
  delete m.sigPreview;
  await click('#identity-btn');
  await sleep(500);
  st = await sigState();
  const pv2 = ipcOf('sig-preview').slice(-1)[0];
  check('reabrir: Texto e imagem com a guardada (nome, largura, alt) e a prévia sem token', on(st) === 'image' && /^rodape\.png · 300 × 100/.test(st.imageName) && st.width === '300' && st.alt === 'Logo Vincii' && !!pv2 && !('imageToken' in pv2.value.sig) && !!st.preview, { name: st.imageName, width: st.width, alt: st.alt, pv: pv2 && pv2.value });
  // HTML importado
  m.sigImport = () => ({ ok: true, token: 'tok-html', source: 'assinatura.htm', images: 2, bytes: 2048, remote: 1, text: 'João Açúcar\nFinanceiro', notes: [{ kind: 'removed', text: 'Removido do arquivo: 1 script.' }, { kind: 'missing', text: '1 imagem não encontrada: <img src=x onerror=parent.__pwn=3>' }, { kind: 'remote', text: '1 imagem está na internet (cdn.exemplo.test). Sem baixar, ela fica de fora.', fetch: true }] });
  await click('#identity-kind-html');
  await sleep(350);
  st = await sigState();
  check('HTML importado sem arquivo: prévia diz para importar', st.previewText === 'Importe um arquivo HTML para ver a prévia.' && !st.hidden.html && st.hidden.image, st.previewText);
  const fetchesBefore = ipcOf('sig-fetch').length;
  await click('#identity-import');
  await sleep(500);
  st = await sigState();
  check('importar: a versão em texto vem do arquivo; nome, imagens e tamanho; notas como texto (nada vira elemento); "Baixar imagens" sem baixar sozinho', st.text === 'João Açúcar\nFinanceiro' && st.htmlName === 'assinatura.htm · 2 imagens · 2 KB' && st.notes.map((n) => n.kind).join() === 'removed,missing,remote' && st.notes[1].text.includes('<img src=x onerror=parent.__pwn=3>') && st.notes.every((n) => n.elements === 0) && st.notes[0].warn && !st.notes[2].warn && st.fetchBtn && ipcOf('sig-fetch').length === fetchesBefore && (await js('window.__pwn || null')) === null, { text: st.text, name: st.htmlName, notes: st.notes });
  m.sigFetch = (token) => ({ ok: true, token, source: 'assinatura.htm', images: 3, bytes: 2048, remote: 0, text: 'João Açúcar\nFinanceiro', notes: [{ kind: 'removed', text: 'Removido do arquivo: 1 script.' }, { kind: 'fetched', text: '1 imagem baixada.' }], got: 1, total: 1 });
  await click('#identity-fetch');
  await sleep(500);
  st = await sigState();
  check('Baixar imagens: só no clique, com o token; a nota muda e o botão some', ipcOf('sig-fetch').slice(-1)[0].value === 'tok-html' && !st.fetchBtn && st.notes.some((n) => n.kind === 'fetched' && n.text === '1 imagem baixada.') && /3 imagens/.test(st.htmlName), { notes: st.notes, name: st.htmlName });
  m.updateIdentity = () => ({ ok: false, error: { code: 'expired', message: 'A importação expirou. Importe o arquivo de novo.' } });
  await click('#identity-save');
  await sleep(300);
  s = await smoke();
  check('erro do main fica no modal (aberto, com o texto)', s.modal === 'identity' && s.modalError === 'A importação expirou. Importe o arquivo de novo.', s.modalError);
  m.updateIdentity = (p) => {
    m.identity = { displayName: p.displayName, signature: p.signature, sig: { kind: 'html', rev: 'r3abcd-000003', alt: '', width: null, height: null, link: '', images: 3, imageWidth: null, imageHeight: null, bytes: 4096, htmlBytes: 2048, source: 'assinatura.htm' }, sigBlock: '-- \n[Assinatura]' };
    return true;
  };
  await key('Enter', { metaKey: true, ctrlKey: process.platform !== 'darwin' }, '#identity-signature');
  await sleep(400);
  s = await smoke();
  const up2 = ipcOf('update-identity').slice(-1)[0];
  check('⌘/Ctrl+Enter salva o HTML: sig { kind: html, importToken } e o texto do arquivo', JSON.stringify(up2.value.sig) === JSON.stringify({ kind: 'html', alt: '', link: '', importToken: 'tok-html' }) && up2.value.signature === 'João Açúcar\nFinanceiro' && s.modal === null && s.sig.kind === 'html', { up2: up2.value, modal: s.modal });
  await click('#identity-btn');
  await sleep(300);
  await click('#identity-kind-text');
  await sleep(300);
  m.updateIdentity = (p) => {
    m.identity = { displayName: p.displayName, signature: p.signature, sig: null, sigBlock: `-- \n${p.signature}` };
    return true;
  };
  await setValue('#identity-signature', 'Ana Souza');
  await click('#identity-save');
  await sleep(400);
  s = await smoke();
  const up3 = ipcOf('update-identity').slice(-1)[0];
  check('voltar a "Só texto": sig { kind: text } e o resumo some', JSON.stringify(up3.value.sig) === JSON.stringify({ kind: 'text', alt: '', link: '' }) && s.sig === null && s.sigBlock === '-- \nAna Souza', { up3: up3.value, sig: s.sig });
}

async function scenario39() {
  console.log('== 39. faixa da assinatura no editor');
  const m = sigModel({ identity: { displayName: 'Eu', signature: 'Ana Souza\nFinanceiro', sig: IMAGE_SIG('r1abcd-000001'), sigBlock: '-- \nAna Souza\nFinanceiro' } });
  await fresh(m);
  await js(`openCompose({ mode: 'new' }); true`);
  await sleep(600);
  let st = await sigState();
  let s = await smoke();
  const B1 = '-- \nAna Souza\nFinanceiro';
  check('mensagem nova: o bloco no texto, faixa "colocada" com a prévia num iframe com sandbox; a prévia pedida sem nada (a guardada)', st.body === `\n\n${B1}` && !!st.band && st.band.state === 'placed' && /Assinatura com imagem/.test(st.band.text) && !!st.band.frame && st.band.frame.sandbox === SANDBOX && /default-src 'none'/.test(st.band.frame.csp) && s.composeSigRev === 'r1abcd-000001' && ipcOf('sig-preview').some((x) => x.value === null), { body: st.body, band: st.band && { ...st.band, frame: !!st.band.frame } });
  await click('#compose-sig-view');
  await sleep(100);
  const opened = await sigState();
  await click('#compose-sig-view');
  await sleep(100);
  const closed = await sigState();
  check('Ver inteira / Recolher', opened.band.open && opened.band.buttons.includes('compose-sig-view') && !closed.band.open, { opened: opened.band.open, closed: closed.band.open });
  await js(`(() => { const b = document.getElementById('c-body'); b.value = b.value.replace('Financeiro', 'Financeira'); b.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  await sleep(450);
  st = await sigState();
  check('bloco editado: "editada" (vai só o texto) com Recolocar', st.band.state === 'edited' && /vai só com o que está escrito/.test(st.band.text) && st.band.buttons.includes('compose-sig-reinsert'), st.band);
  await click('#compose-sig-reinsert');
  await sleep(150);
  st = await sigState();
  const count = (body) => body.split('\n').filter((l) => l === '-- ').length;
  check('Recolocar: o bloco da conta no lugar do editado, uma vez só', st.band.state === 'placed' && st.body.includes(B1) && !st.body.includes('Financeira') && count(st.body) === 1, st.body);
  await js(`(() => { const b = document.getElementById('c-body'); b.value = 'Olá Bruno,\\n\\nsegue.' + b.value; b.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  await click('#compose-sig-remove');
  await sleep(150);
  st = await sigState();
  check('Tirar desta mensagem: o bloco sai (o texto fica) e a faixa diz "sem assinatura"', st.band.state === 'removed' && !st.body.includes('-- ') && st.body.startsWith('Olá Bruno,\n\nsegue.') && /vai sem assinatura/.test(st.band.text), { body: st.body, band: st.band });
  await click('#compose-sig-reinsert');
  await sleep(150);
  st = await sigState();
  check('Recolocar depois de tirar: volta no fim, uma vez', st.band.state === 'placed' && st.body === `Olá Bruno,\n\nsegue.\n\n${B1}` && count(st.body) === 1, st.body);
  // a assinatura da conta mudou com o editor aberto
  const B2 = '-- \nAna Souza\nDiretora';
  send('account', { signature: 'Ana Souza\nDiretora', sig: IMAGE_SIG('r2abcd-000002'), sigBlock: B2 });
  m.identity = { displayName: 'Eu', signature: 'Ana Souza\nDiretora', sig: IMAGE_SIG('r2abcd-000002'), sigBlock: B2 };
  await sleep(200);
  st = await sigState();
  s = await smoke();
  check('assinatura salva em outro lugar: "desatualizada" com Usar a nova; o editor continua com a versão que mostrou', st.band.state === 'stale' && st.band.buttons.includes('compose-sig-update') && s.composeSigRev === 'r1abcd-000001', { band: st.band, rev: s.composeSigRev });
  await click('#compose-sig-update');
  await sleep(200);
  st = await sigState();
  s = await smoke();
  check('Usar a nova: o bloco novo no lugar do antigo e o sigRev novo', st.band.state === 'placed' && st.body === `Olá Bruno,\n\nsegue.\n\n${B2}` && s.composeSigRev === 'r2abcd-000002', { body: st.body, rev: s.composeSigRev });
  // enviar: leva o sigRev; 'skipped' avisa e o aviso fica
  m.handlers = { send: () => ({ ok: true, value: { messageId: '<x@exemplo.test>', savedToSent: null, sentSaved: false, signature: 'skipped' } }) };
  await setValue('#c-to', 'bruno@exemplo.test');
  await setValue('#c-subject', 'Oi');
  const c0 = calls.length;
  await click('#compose-send');
  await settle();
  await sleep(300);
  s = await smoke();
  const sendCall = callsOf('send', c0)[0];
  check('Enviar: o pedido leva sigRev da versão mostrada e o texto com o bloco; skipped = aviso de erro que fica', !!sendCall && sendCall.params.sigRev === 'r2abcd-000002' && sendCall.params.message.text.endsWith(B2) && !('signature' in sendCall.params.message) && s.toasts.includes('Enviada sem a imagem da assinatura. Abra Nome e assinatura e salve de novo.'), { params: sendCall && { sigRev: sendCall.params.sigRev }, toasts: s.toasts });
  delete m.handlers;
  // resposta: a assinatura acima da citação, e o "-- " citado não conta
  await js(`openReply('reply', { from: { name: 'Bruno', address: 'bruno@exemplo.test' }, to: [{ name: 'Eu', address: 'eu@exemplo.test' }], subject: 'Pedido', date: new Date(Date.UTC(2026, 11, 9, 12)).toISOString(), text: 'Oi Ana\\n-- \\nBruno\\nVendas', messageId: '<p1@exemplo.test>', references: [], folder: 'INBOX', uid: 3 }); true`);
  await sleep(400);
  st = await sigState();
  const iSig = st.body.indexOf(B2);
  const iQuote = st.body.indexOf('escreveu:');
  check('responder: o bloco acima de "Em …, escreveu:" (uma vez fora da citação) e a faixa "colocada"', iSig > 0 && iSig < iQuote && st.body.includes('> -- \n> Bruno') && st.band && st.band.state === 'placed', { iSig, iQuote, band: st.band && st.band.state });
  await js(`(() => { const b = document.getElementById('c-body'); b.value = b.value.replace(${JSON.stringify(B2)}, ''); b.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  await sleep(450);
  st = await sigState();
  check('resposta sem o bloco (só o "-- " citado): faixa "editada", não "colocada"', st.band && st.band.state === 'edited', st.band && st.band.state);
  await js(`state.compose = null; composeEl().hidden = true; true`);
  // texto que já tem "-- " (mailto, rascunho, modelo): não ganha outra
  const same = await js(`[withSignature('Oi\\n\\n-- \\nOutra assinatura'), withSignature('Oi'), withSignature('Oi\\n\\nEm x, y escreveu:\\n> a\\n> -- \\n> b')]`);
  check('withSignature: texto com "-- " fica igual; sem, ganha uma no fim ou acima da citação (o "-- " citado não conta)', same[0] === 'Oi\n\n-- \nOutra assinatura' && same[1] === `Oi\n\n${B2}` && same[2] === `Oi\n\n${B2}\n\nEm x, y escreveu:\n> a\n> -- \n> b`, same);
  await js(`openCompose({ mode: 'new', text: 'Oi\\n\\n-- \\nOutra assinatura' }); true`);
  await sleep(300);
  st = await sigState();
  check('mensagem nova com "-- " próprio: nada entra e a faixa diz "editada"', st.body === 'Oi\n\n-- \nOutra assinatura' && st.band && st.band.state === 'edited', { body: st.body, band: st.band && st.band.state });
  await js(`state.compose = null; composeEl().hidden = true; true`);
  // conta em "Só texto": sem faixa
  send('account', { signature: 'Ana Souza', sig: null, sigBlock: '-- \nAna Souza' });
  await sleep(150);
  await js(`openCompose({ mode: 'new' }); true`);
  await sleep(300);
  st = await sigState();
  s = await smoke();
  check('conta em "Só texto": o bloco de texto entra, sem faixa e sem sigRev', st.body === '\n\n-- \nAna Souza' && st.band === null && s.composeSigRev === null && !s.sigFrames.some((f) => f.where === 'compose'), { body: st.body, band: st.band, rev: s.composeSigRev });
  await js(`state.compose = null; composeEl().hidden = true; true`);
}

// ---------- 40–41. modelos (1.6.0) ----------
/** Modelos em memória, como o main: nome único (sem maiúsculas e acentos), usar devolve o atual e marca a hora. */
function templatesFake(list = []) {
  const store = { rev: 1, list: list.map((t, i) => ({ to: [], cc: [], bcc: [], subject: '', body: '', usedAt: null, ...t, id: t.id || `t${i + 1}` })), fail: null };
  const key = (n) => String(n).normalize('NFKD').replace(/\p{M}+/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();
  let n = 100;
  const bump = () => {
    store.rev++;
    send('templates', { rev: store.rev });
  };
  store.handlers = {
    templates: () => ({ ok: true, value: { rev: store.rev, list: store.list.slice().sort((a, b) => (b.usedAt || 0) - (a.usedAt || 0) || a.name.localeCompare(b.name, 'pt-BR')).map((t) => JSON.parse(JSON.stringify(t))) } }),
    templateSave: (p) => {
      if (store.fail) return store.fail(p);
      if (store.list.some((t) => t.id !== p.id && key(t.name) === key(p.name))) return { ok: false, error: { code: 'invalid', message: 'Já existe um modelo com esse nome.' } };
      const old = p.id ? store.list.find((t) => t.id === p.id) : null;
      if (p.id && !old) return { ok: false, error: { code: 'not-found', message: 'Este modelo não existe mais.' } };
      const t = { ...(old || { id: `n${n++}`, usedAt: null }), name: p.name, subject: p.subject || '', body: p.body || '', to: p.to || [], cc: p.cc || [], bcc: p.bcc || [] };
      store.list = old ? store.list.map((x) => (x === old ? t : x)) : [...store.list, t];
      bump();
      return { ok: true, value: t };
    },
    templateDelete: (p) => {
      if (!store.list.some((t) => t.id === p.id)) return { ok: false, error: { code: 'not-found', message: 'Este modelo não existe mais.' } };
      store.list = store.list.filter((t) => t.id !== p.id);
      bump();
      return { ok: true, value: true };
    },
    templateUse: (p) => {
      const t = store.list.find((x) => x.id === p.id);
      if (!t) return { ok: false, error: { code: 'not-found', message: 'Este modelo não existe mais.' } };
      t.usedAt = Date.now();
      bump();
      return { ok: true, value: JSON.parse(JSON.stringify(t)) };
    },
    send: () => ({ ok: true, value: { messageId: '<x@exemplo.test>', savedToSent: null, sentSaved: false } }),
  };
  return store;
}
const tplState = () => js(`(() => {
  const a = document.activeElement;
  const sel = a && typeof a.selectionStart === 'number' ? a.value.slice(a.selectionStart, a.selectionEnd) : null;
  const menu = document.querySelector('.popmenu');
  const pop = document.querySelector('.popover');
  return {
    active: a ? a.id || a.className : null,
    sel,
    subject: document.getElementById('c-subject').value,
    body: document.getElementById('c-body').value,
    to: document.getElementById('c-to').value,
    cc: document.getElementById('c-cc').value,
    ccShown: !document.getElementById('cc-row').hidden,
    hint: document.getElementById('compose-fields').hidden ? '' : document.getElementById('compose-fields').textContent,
    sendHint: !document.getElementById('compose-hint').hidden,
    menu: menu ? { role: menu.getAttribute('role'), label: menu.getAttribute('aria-label'), items: Array.from(menu.querySelectorAll('[role^=menuitem]'), (b) => b.textContent) } : null,
    pop: pop ? { label: pop.getAttribute('aria-label'), search: !!pop.querySelector('#template-search'), options: Array.from(pop.querySelectorAll('.tpl-opt'), (o) => o.textContent), active: (pop.querySelector('.tpl-opt.active') || {}).textContent || null, empty: ((pop.querySelector('.tpl-empty:not([hidden])') || {}).textContent) || '' } : null,
    expanded: document.getElementById('compose-templates').getAttribute('aria-expanded'),
  };
})()`);
/** Tab/Shift+Tab sintético no campo com o foco: { prevented } (o Tab normal não é impedido). */
const tab = (shift = false) => js(`(() => { const t = document.activeElement || document.body; const ev = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: ${shift}, bubbles: true, cancelable: true }); t.dispatchEvent(ev); return { prevented: ev.defaultPrevented }; })()`);
/** Digita no campo com o foco como o teclado (troca a seleção; dispara input). */
const typeText = (text) => js(`document.execCommand('insertText', false, ${JSON.stringify(text)})`);
const countSig = (body) => body.split('\n').filter((l) => l === '-- ').length;
const TPL_LIST = () => [
  { id: 't1', name: 'Cobrança', subject: 'Fatura de [mês]', body: 'Olá [nome],\n\nsegue a fatura de [mês].\n\nAbraço', to: [{ name: 'Financeiro', address: 'fin@exemplo.test' }] },
  { id: 't2', name: 'Boas-vindas', subject: 'Bem-vindo', body: 'Oi [nome]!', cc: [{ name: '', address: 'copia@exemplo.test' }] },
  { id: 't3', name: 'Com assinatura', subject: '', body: 'Texto do modelo\n\n-- \nOutra assinatura' },
];

async function scenario40() {
  console.log('== 40. modelos: menu, inserir, campos com Tab, sobrando e substituir');
  const store = templatesFake(TPL_LIST());
  const m = sigModel({ handlers: store.handlers });
  await fresh(m);
  await js(`openCompose({ mode: 'new' }); true`);
  await sleep(300);
  const c0 = calls.length;
  await click('#compose-templates');
  await sleep(300);
  let st = await tplState();
  check('Modelos com até 6: menu (role=menu, "Modelos"), um item por modelo e as duas ações; o botão fica aria-expanded; a lista vem do main', !!st.menu && st.menu.role === 'menu' && st.menu.label === 'Modelos' && st.menu.items.length === 5 && st.menu.items.slice(3).join('|') === 'Salvar esta mensagem como modelo…|Gerenciar modelos…' && st.menu.items.some((x) => x.startsWith('Cobrança') && x.includes('Fatura de [mês]')) && st.expanded === 'true' && callsOf('templates', c0).length === 1, st.menu);
  const first = st.menu.items[0];
  await key('ArrowDown');
  await key('ArrowUp');
  const focused = await js(`document.activeElement.textContent`);
  const target = (await tplState()).menu.items.findIndex((x) => x.startsWith('Cobrança'));
  for (let i = 0; i < target; i++) await key('ArrowDown');
  await key('Enter');
  await sleep(400);
  st = await tplState();
  const use = callsOf('templateUse', c0);
  const B = '\n\n-- \nAna Souza';
  check('↑/↓ andam e Enter insere: templateUse com o id; assunto, texto + a assinatura (uma vez), Para vazio recebe o do modelo', focused === first && use.length === 1 && use[0].params.id === 't1' && st.subject === 'Fatura de [mês]' && st.body === `Olá [nome],\n\nsegue a fatura de [mês].\n\nAbraço${B}` && countSig(st.body) === 1 && st.to === 'Financeiro <fin@exemplo.test>' && !st.menu, { use: use.map((x) => x.params), st });
  check('foco no 1º campo (o do assunto, selecionado) e a dica "Tab: próximo campo · 2 para preencher" (o [mês] repetido conta uma vez) no lugar do ⌘Enter', st.active === 'c-subject' && st.sel === '[mês]' && st.hint === 'Tab: próximo campo · 2 para preencher' && !st.sendHint, { active: st.active, sel: st.sel, hint: st.hint });
  let t = await tab();
  st = await tplState();
  check('Tab: o próximo campo, no texto ([nome])', t.prevented && st.active === 'c-body' && st.sel === '[nome]', { t, st: { active: st.active, sel: st.sel } });
  await typeText('Ana');
  await sleep(250);
  st = await tplState();
  check('digitar troca o campo e a dica conta 1', st.body.startsWith('Olá Ana,') && st.hint === 'Tab: próximo campo · 1 para preencher', st.hint);
  t = await tab();
  st = await tplState();
  const afterTab = { active: st.active, sel: st.sel };
  t = await tab(true);
  st = await tplState();
  check('Tab vai ao [mês] do texto; Shift+Tab volta ao do assunto (atravessa os campos)', afterTab.active === 'c-body' && afterTab.sel === '[mês]' && t.prevented && st.active === 'c-subject' && st.sel === '[mês]', { afterTab, back: { active: st.active, sel: st.sel } });
  // sem digitar nada, o Tab só anda (os [mês] continuam lá; o preencher junto é do cenário 52)
  t = await tab();
  st = await tplState();
  const onLast = { active: st.active, sel: st.sel };
  t = await tab();
  check('do último, Tab é o normal (não impedido): o foco pode sair do texto', onLast.active === 'c-body' && onLast.sel === '[mês]' && !t.prevented, { onLast, t });
  // Enviar com campo sobrando: pergunta, "Voltar e preencher" começa com o foco e seleciona o campo
  await setValue('#c-to', 'ana@exemplo.test');
  const c1 = calls.length;
  await click('#compose-send');
  await sleep(300);
  let s = await smoke();
  const modalText = await js(`(document.querySelector('#modal-root .modal-text') || {}).textContent || ''`);
  const modalFocus = await js(`document.activeElement.id`);
  const labels = await js(`[document.getElementById('confirm-ok').textContent, document.getElementById('confirm-cancel').textContent]`);
  check('enviar com campo sobrando: "Campos sem preencher" / "Ainda há: [mês]." com Enviar mesmo assim e Voltar e preencher (o foco começa nele); nada enviado', s.modal === 'confirm' && modalText === 'Ainda há: [mês].' && labels.join('|') === 'Enviar mesmo assim|Voltar e preencher' && modalFocus === 'confirm-cancel' && !callsOf('send', c1).length, { modal: s.modal, modalText, labels, modalFocus });
  await click('#confirm-cancel');
  await sleep(200);
  st = await tplState();
  check('Voltar e preencher: fecha e seleciona o (1º) campo que sobrou', (await smoke()).modal === null && st.active === 'c-subject' && st.sel === '[mês]' && !callsOf('send', c1).length, { active: st.active, sel: st.sel });
  await key('Enter', { metaKey: process.platform === 'darwin', ctrlKey: process.platform !== 'darwin' }, '#c-body');
  await sleep(300);
  s = await smoke();
  const viaKey = s.modal === 'confirm';
  await click('#confirm-ok');
  await sleep(500);
  s = await smoke();
  const sent = callsOf('send', c1);
  check('⌘Enter também pergunta; Enviar mesmo assim envia (uma vez) com o texto como está', viaKey && sent.length === 1 && sent[0].params.message.text.includes('segue a fatura de [mês].') && !s.composeOpen, { viaKey, sent: sent.length, open: s.composeOpen });
  // Resposta com assinatura: o assunto fica, o texto entra acima da assinatura e da citação; Cc vazio recebe o do modelo
  await js(`openReply('reply', { from: { name: 'Bruno', address: 'bruno@exemplo.test' }, to: [{ name: 'Eu', address: 'eu@exemplo.test' }], subject: 'Pedido', date: new Date(Date.UTC(2026, 11, 9, 12)).toISOString(), text: 'Oi Ana\\n-- \\nBruno', messageId: '<p1@exemplo.test>', references: [], folder: 'INBOX', uid: 3 }); true`);
  await sleep(300);
  const quote = (await tplState()).body.slice((await tplState()).body.indexOf('Em '));
  await js(`useTemplate('t2'); true`);
  await sleep(400);
  st = await tplState();
  check('em resposta: assunto "Re: Pedido" fica; texto do modelo acima da assinatura e da citação (a assinatura uma vez fora dela); Para fica; Cc vazio recebe o do modelo', st.subject === 'Re: Pedido' && st.body === `Oi [nome]!${B}\n\n${quote}` && countSig(st.body) === 1 && st.to.includes('bruno@exemplo.test') && st.cc === 'copia@exemplo.test' && st.ccShown && st.active === 'c-body' && st.sel === '[nome]' && (await smoke()).modal === null, { subject: st.subject, body: st.body, to: st.to, cc: st.cc });
  // outro modelo logo em seguida, sem mexer: não pergunta
  await js(`useTemplate('t1'); true`);
  await sleep(400);
  st = await tplState();
  check('outro modelo sem ter mexido: sem pergunta; o texto troca, o assunto da resposta fica, o Para cheio fica', (await smoke()).modal === null && st.body.startsWith('Olá [nome],') && st.body.endsWith(quote) && countSig(st.body) === 1 && st.subject === 'Re: Pedido' && !st.to.includes('fin@exemplo.test'), { body: st.body.slice(0, 60), to: st.to });
  // texto escrito: pergunta antes de substituir
  await js(`(() => { const b = document.getElementById('c-body'); b.value = 'Escrevi isto\\n\\n' + b.value.slice(b.value.indexOf('-- ')); b.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  const typedBody = (await tplState()).body;
  await js(`useTemplate('t2'); true`);
  await sleep(300);
  s = await smoke();
  const ask = await js(`[(document.querySelector('#modal-root h2') || {}).textContent, (document.querySelector('#modal-root .modal-text') || {}).textContent, document.activeElement.id]`);
  check('texto já escrito: "Substituir o que você escreveu?" (o texto dá lugar; assunto, assinatura, citação e anexos ficam), começa no Cancelar', s.modal === 'confirm' && ask[0] === 'Substituir o que você escreveu?' && ask[1] === 'O texto dá lugar ao modelo “Boas-vindas”. O assunto, a assinatura, a citação e os anexos ficam.' && ask[2] === 'confirm-cancel', ask);
  await click('#confirm-cancel');
  await sleep(200);
  st = await tplState();
  const kept = st.body === typedBody;
  await js(`useTemplate('t2'); true`);
  await sleep(300);
  await click('#confirm-ok');
  await sleep(300);
  st = await tplState();
  check('Cancelar mantém o que foi escrito; Substituir troca só o texto (assinatura e citação ficam, uma vez)', kept && st.body === `Oi [nome]!${B}\n\n${quote}` && countSig(st.body) === 1, { kept, body: st.body });
  // modelo com "-- " próprio num editor com assinatura: a do modelo sai
  await js(`useTemplate('t3'); true`);
  await sleep(400);
  st = await tplState();
  check('modelo com "-- " próprio: a assinatura da conta fica e a do modelo sai (nunca duas)', st.body === `Texto do modelo${B}\n\n${quote}` && countSig(st.body) === 1 && !st.body.includes('Outra assinatura'), st.body);
  await js(`state.compose = null; composeEl().hidden = true; true`);
  // mensagem nova com assunto digitado: pergunta (o assunto também dá lugar)
  await js(`openCompose({ mode: 'new' }); true`);
  await sleep(200);
  await setValue('#c-subject', 'Meu assunto');
  await js(`useTemplate('t2'); true`);
  await sleep(300);
  const askNew = await js(`(document.querySelector('#modal-root .modal-text') || {}).textContent`);
  await click('#confirm-ok');
  await sleep(300);
  st = await tplState();
  check('mensagem nova com assunto digitado: "O assunto e o texto dão lugar…"; o assunto vira o do modelo; sem campo no assunto, o foco vai ao [nome] do texto', askNew === 'O assunto e o texto dão lugar ao modelo “Boas-vindas”. A assinatura e os anexos ficam.' && st.subject === 'Bem-vindo' && st.sel === '[nome]', { askNew, subject: st.subject, sel: st.sel });
  // ⌘⇧M abre os modelos; Esc fecha e devolve o foco ao botão; ⌘⇧Enter continua sem enviar
  const c2 = calls.length;
  await key('M', { metaKey: process.platform === 'darwin', ctrlKey: process.platform !== 'darwin', shiftKey: true, code: 'KeyM' }, '#c-body');
  await sleep(300);
  st = await tplState();
  const opened = !!st.menu && st.menu.label === 'Modelos';
  await key('Escape');
  await sleep(100);
  const back = await js(`document.activeElement.id`);
  await key('Enter', { metaKey: process.platform === 'darwin', ctrlKey: process.platform !== 'darwin', shiftKey: true }, '#c-body');
  await sleep(300);
  // ⌘⇧Enter (1.6.0) é o "Enviar mais tarde": com campos [..] sobrando, pergunta antes ("Agendar mesmo assim")
  const laterModal = (await smoke()).modal;
  await key('Escape');
  await sleep(100);
  check('⌘⇧M (Ctrl+Shift+M) abre os modelos; Esc fecha e o foco volta ao botão; ⌘⇧Enter não envia nem agenda (pergunta dos campos)', opened && back === 'compose-templates' && !callsOf('send', c2).length && !callsOf('schedule', c2).length && laterModal === 'confirm', { opened, back, laterModal });
  // sem modelo inserido, Tab no texto é o normal; dica do ⌘Enter de volta
  await js(`state.compose = null; composeEl().hidden = true; true`);
  await js(`openCompose({ mode: 'new' }); true`);
  await sleep(200);
  await js(`document.getElementById('c-body').focus(); true`);
  t = await tab();
  st = await tplState();
  check('editor sem modelo: Tab normal e a dica do ⌘Enter à vista', !t.prevented && st.hint === '' && st.sendHint, { t, hint: st.hint });
  await js(`state.compose = null; composeEl().hidden = true; true`);
}

async function scenario41() {
  console.log('== 41. modelos: vazio, salvar, mais de 6 com busca, janela estreita, gerenciar e evento');
  const store = templatesFake([]);
  const m = sigModel({ handlers: store.handlers });
  await fresh(m);
  await js(`openCompose({ mode: 'new' }); true`);
  await sleep(200);
  await setValue('#c-subject', 'Proposta [cliente]');
  await js(`(() => { const b = document.getElementById('c-body'); b.value = 'Prezado [nome],\\n\\nsegue a proposta.' + b.value; b.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  await click('#compose-templates');
  await sleep(300);
  let st = await tplState();
  const focus0 = await js(`document.activeElement.id`);
  check('sem modelos: popover com o texto de "nenhum modelo" e as ações (foco em Salvar esta mensagem)', !!st.pop && st.pop.empty.startsWith('Nenhum modelo ainda.') && st.pop.options.length === 0 && focus0 === 'template-save-current', { pop: st.pop, focus0 });
  await click('#template-save-current');
  await sleep(300);
  let s = await smoke();
  const nameValue = await js(`document.getElementById('template-name').value`);
  const peopleOff = await js(`document.getElementById('template-recipients').checked === false`);
  check('Salvar como modelo: modal com o nome tirado do assunto e "Guardar também os destinatários" desligado', s.modal === 'template-save' && nameValue === 'Proposta [cliente]' && peopleOff, { modal: s.modal, nameValue });
  const c0 = calls.length;
  await click('#template-save-ok');
  await sleep(300);
  s = await smoke();
  let save = callsOf('templateSave', c0);
  check('salvar: só nome, assunto e o texto antes da assinatura (sem destinatários nem conta); fecha com "Modelo “…” salvo."', save.length === 1 && JSON.stringify(save[0].params) === JSON.stringify({ name: 'Proposta [cliente]', subject: 'Proposta [cliente]', body: 'Prezado [nome],\n\nsegue a proposta.' }) && s.modal === null && s.toasts.includes('Modelo “Proposta [cliente]” salvo.'), { params: save[0] && save[0].params, toasts: s.toasts });
  // nome repetido (maiúsculas e acentos não contam): erro no modal, sem pedido
  await js(`saveTemplateModal(); true`);
  await sleep(300);
  await setValue('#template-name', 'PROPOSTA [CLIENTE]');
  const c1 = calls.length;
  await click('#template-save-ok');
  await sleep(200);
  s = await smoke();
  check('nome repetido (sem diferenciar maiúsculas): "Já existe um modelo com esse nome." no modal, sem pedido', s.modal === 'template-save' && s.modalError === 'Já existe um modelo com esse nome.' && !callsOf('templateSave', c1).length, s.modalError);
  // com destinatários e erro do main
  await setValue('#template-name', 'Proposta com Ana');
  await setValue('#c-to', 'Ana <ana@exemplo.test>');
  await js(`document.getElementById('template-recipients').checked = true; true`);
  store.fail = () => ({ ok: false, error: { code: 'invalid', message: 'O texto do modelo é grande demais.' } });
  await click('#template-save-ok');
  await sleep(300);
  s = await smoke();
  const sent1 = callsOf('templateSave', c1)[0];
  check('com "Guardar também os destinatários": Para/Cc/Cco vão; o erro do main fica no modal', !!sent1 && JSON.stringify(sent1.params.to) === JSON.stringify([{ name: 'Ana', address: 'ana@exemplo.test' }]) && Array.isArray(sent1.params.cc) && s.modal === 'template-save' && s.modalError === 'O texto do modelo é grande demais.', { params: sent1 && sent1.params, err: s.modalError });
  store.fail = null;
  await click('#template-save-ok');
  await sleep(300);
  await js(`state.compose = null; composeEl().hidden = true; true`);
  // mais de 6: popover com "Buscar modelo"
  for (let i = 1; i <= 6; i++) store.list.push({ id: `x${i}`, name: `Aviso ${i}`, subject: i === 4 ? 'Fatura atrasada' : `Assunto ${i}`, body: `Texto ${i}`, to: [], cc: [], bcc: [], usedAt: null });
  await js(`openCompose({ mode: 'new' }); true`);
  await sleep(200);
  await click('#compose-templates');
  await sleep(300);
  st = await tplState();
  const f1 = await js(`[document.activeElement.id, document.activeElement.getAttribute('role'), document.activeElement.getAttribute('aria-activedescendant')]`);
  check('mais de 6: popover com "Buscar modelo" (combobox com aria-activedescendant) e os 8', !!st.pop && st.pop.search && st.pop.options.length === 8 && f1[0] === 'template-search' && f1[1] === 'combobox' && f1[2] === 'tpl-opt-0', { pop: st.pop, f1 });
  await setValue('#template-search', 'fatura');
  st = await tplState();
  const filtered = st.pop.options.slice();
  await setValue('#template-search', 'zzz');
  st = await tplState();
  const none = await js(`(document.querySelector('.popover .tpl-list') || {}).textContent`);
  await setValue('#template-search', 'aviso');
  await key('ArrowDown', {}, '#template-search');
  await key('ArrowDown', {}, '#template-search');
  const act = (await tplState()).pop.active;
  await key('Enter', {}, '#template-search');
  await sleep(400);
  st = await tplState();
  check('busca no nome e no assunto (sem maiúsculas); "Nenhum modelo com “zzz”."; ↓↓ + Enter insere o 3º da busca', filtered.length === 1 && filtered[0].startsWith('Aviso 4') && none === 'Nenhum modelo com “zzz”.' && act && act.startsWith('Aviso 3') && st.subject === 'Assunto 3' && !st.pop, { filtered, none, act, subject: st.subject });
  await js(`state.compose = null; composeEl().hidden = true; true`);
  // janela estreita: modal
  const [w, h] = win.getSize();
  win.setSize(640, 700);
  await sleep(400);
  await js(`openCompose({ mode: 'new' }); true`);
  await sleep(200);
  await click('#compose-templates');
  await sleep(400);
  s = await smoke();
  const narrow = await js(`[!!document.querySelector('#modal-root #template-search'), document.querySelectorAll('#modal-root .tpl-opt').length, document.activeElement.id]`);
  await key('Enter', {}, '#template-search');
  await sleep(400);
  st = await tplState();
  const s2 = await smoke();
  win.setSize(w, h);
  await sleep(400);
  check('janela estreita: os modelos num modal (com a busca e a lista); Enter insere e fecha', s.modal === 'template-picker' && narrow[0] && narrow[1] === 8 && narrow[2] === 'template-search' && s2.modal === null && !!st.subject, { modal: s.modal, narrow, after: s2.modal, subject: st.subject });
  // Gerenciar: editar, nome repetido, salvar, excluir, novo, Esc no formulário, evento de outra tela
  await click('#compose-templates');
  await sleep(300);
  await click('#template-manage');
  await sleep(400);
  s = await smoke();
  const rows = () => js(`Array.from(document.querySelectorAll('.tpl-row'), (r) => ({ id: r.dataset.id, name: r.querySelector('.tpl-name').textContent, subject: r.querySelector('.tpl-subject').textContent }))`);
  let r0 = await rows();
  check('Gerenciar modelos: modal com uma linha por modelo (nome e assunto), Editar e Excluir', s.modal === 'templates' && r0.length === 8 && r0.some((r) => r.name === 'Proposta [cliente]' && r.subject === 'Proposta [cliente]'), { modal: s.modal, rows: r0.length });
  const target = r0.find((r) => r.name === 'Aviso 2');
  await click(`.tpl-row[data-id="${target.id}"] .tpl-edit`);
  await sleep(200);
  const form = await js(`[document.querySelector('#modal-root h2').textContent, document.getElementById('tpl-edit-name').value, document.getElementById('tpl-edit-subject').value, document.getElementById('tpl-edit-body').value, document.activeElement.id]`);
  await setValue('#tpl-edit-name', 'aviso 1');
  const c2 = calls.length;
  await click('#tpl-edit-save');
  await sleep(200);
  s = await smoke();
  const dupErr = s.modalError;
  await setValue('#tpl-edit-name', 'Aviso dois');
  await setValue('#tpl-edit-subject', 'Assunto novo [x]');
  await setValue('#tpl-edit-cc', 'carla@exemplo.test');
  await click('#tpl-edit-save');
  await sleep(400);
  save = callsOf('templateSave', c2);
  r0 = await rows();
  const focusAfter = await js(`(document.activeElement.closest('.tpl-row') || {}).dataset ? document.activeElement.closest('.tpl-row').dataset.id : null`);
  check('Editar: formulário preenchido; nome repetido fica no formulário sem pedido; Salvar leva o id e volta à lista com o foco no modelo', form.join('|') === `Editar modelo|Aviso 2|Assunto 2|Texto 2|tpl-edit-name` && dupErr === 'Já existe um modelo com esse nome.' && save.length === 1 && save[0].params.id === target.id && save[0].params.name === 'Aviso dois' && JSON.stringify(save[0].params.cc) === JSON.stringify([{ name: '', address: 'carla@exemplo.test' }]) && r0.some((r) => r.id === target.id && r.name === 'Aviso dois' && r.subject === 'Assunto novo [x]') && focusAfter === target.id, { form, dupErr, save: save.map((x) => x.params), focusAfter });
  // Excluir com confirmação na linha
  const victim = r0.find((r) => r.name === 'Aviso 5');
  await click(`.tpl-row[data-id="${victim.id}"] .tpl-delete`);
  await sleep(100);
  const confirmText = await js(`document.querySelector('.tpl-row[data-id="${victim.id}"] .tag-confirm .modal-text').textContent`);
  const c3 = calls.length;
  await click(`.tpl-row[data-id="${victim.id}"] .tpl-confirm-ok`);
  await sleep(400);
  r0 = await rows();
  s = await smoke();
  check('Excluir: confirmação na linha; templateDelete com o id; a linha sai e o aviso diz o nome', confirmText === 'Excluir o modelo “Aviso 5”? Isso não pode ser desfeito.' && callsOf('templateDelete', c3).length === 1 && callsOf('templateDelete', c3)[0].params.id === victim.id && !r0.some((r) => r.id === victim.id) && s.toasts.includes('Modelo “Aviso 5” excluído.'), { confirmText, rows: r0.length, toasts: s.toasts });
  // Novo modelo e Esc no formulário volta à lista
  await click('#template-new');
  await sleep(200);
  const newTitle = await js(`document.querySelector('#modal-root h2').textContent`);
  await key('Escape', {}, '#tpl-edit-name');
  await sleep(100);
  s = await smoke();
  const escBack = s.modal === 'templates' && (await js(`!!document.getElementById('template-new')`));
  await click('#template-new');
  await sleep(200);
  await setValue('#tpl-edit-name', 'Lembrete');
  await setValue('#tpl-edit-body', 'Oi [nome], lembrete de [data].');
  await setValue('#tpl-edit-to', 'bruno@exemplo.test');
  const c4 = calls.length;
  await click('#tpl-edit-save');
  await sleep(400);
  const created = callsOf('templateSave', c4)[0];
  r0 = await rows();
  check('Novo modelo: Esc no formulário volta à lista; salvar sem id, com o Para; a linha aparece', newTitle === 'Novo modelo' && escBack && !!created && !('id' in created.params) && created.params.name === 'Lembrete' && JSON.stringify(created.params.to) === JSON.stringify([{ name: '', address: 'bruno@exemplo.test' }]) && r0.some((r) => r.name === 'Lembrete'), { newTitle, escBack, created: created && created.params });
  // outra tela mudou os modelos: a lista se refaz
  store.list.push({ id: 'outra', name: 'De outra conta', subject: 'Oi', body: 'x', to: [], cc: [], bcc: [], usedAt: null });
  store.rev++;
  send('templates', { rev: store.rev });
  await sleep(500);
  r0 = await rows();
  s = await smoke();
  check('evento "templates" (outra tela): a lista do Gerenciar se refaz; templatesRev acompanha', r0.some((r) => r.name === 'De outra conta') && s.templatesRev === store.rev, { rows: r0.map((r) => r.name), rev: s.templatesRev });
  await click('#templates-close');
  await sleep(200);
  const backFocus = await js(`document.activeElement.id`);
  check('Pronto fecha e o foco volta ao botão Modelos', (await smoke()).modal === null && backFocus === 'compose-templates', backFocus);
  // modelo apagado em outra tela: usar avisa
  await js(`useTemplate('nao-existe'); true`);
  await sleep(300);
  s = await smoke();
  check('modelo que não existe mais: aviso "Este modelo não existe mais." e o editor não muda', s.toasts.includes('Este modelo não existe mais.'), s.toasts);
  await js(`state.compose = null; composeEl().hidden = true; true`);
}

// ---------- 42-45. (1.6.0) enviar mais tarde ----------
// O mail:call responde schedule/scheduled/scheduledAction em memória, como o main (agendador): a lista, o resumo
// (evento 'scheduled'), a abertura no editor (tokens novos dos anexos, Message-ID do agendado) e as ações.
const SCHED_FOLDERS = [
  { path: 'INBOX', name: 'Entrada', special: 'inbox', level: 0, unseen: 0, total: 10, noselect: false },
  { path: 'Sent', name: 'Enviados', special: 'sent', level: 0, unseen: 0, total: 0, noselect: false },
  { path: 'Sent/2025', name: '2025', special: null, level: 1, unseen: 0, total: 0, noselect: false, parent: 'Sent' },
  { path: 'Trash', name: 'Lixeira', special: 'trash', level: 0, unseen: 0, total: 0, noselect: false },
  { path: 'Clientes', name: 'Clientes', special: null, level: 0, unseen: 0, total: 0, noselect: false },
];
const MIN = 60 * 1000;
const at = (y, mo, d, h, mi) => new Date(y, mo, d, h, mi).getTime();
/** As sugestões que a tela deve mostrar hoje (mesma regra: amanhã 8h e 13h; segunda 8h, que some quando amanhã é segunda). */
function expectedPresets(now = new Date()) {
  const day = (n, h) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + n, h, 0).getTime();
  const list = [{ label: 'Amanhã de manhã', at: day(1, 8) }, { label: 'Amanhã à tarde', at: day(1, 13) }];
  const dow = now.getDay();
  if ((dow + 1) % 7 !== 1) list.push({ label: dow === 1 ? 'Próxima segunda' : 'Segunda de manhã', at: day((1 - dow + 7) % 7 || 7, 8) });
  return list;
}
function schedFake(initial = []) {
  const store = { jobs: [], seq: 1, tokens: 0, fail: {} };
  const addr = (a) => ({ name: a.name || '', address: a.address });
  const make = (j) => ({ state: 'scheduled', sendAt: Date.now() + 3600 * 1000, createdAt: Date.now(), lastError: null, nextTry: null, lateBy: null, heldReason: null, wait: null, canceled: false, before: null, files: [], messageId: `<job${store.seq}@exemplo.test>`, message: { to: [{ name: 'Ana', address: 'ana@exemplo.test' }], cc: [], bcc: [], subject: 'Agendada', text: 'Olá' }, ...j, id: j.id || `job${store.seq++}` });
  store.jobs = initial.map(make);
  const shown = () => store.jobs.filter((j) => !(j.state === 'editing' && j.canceled));
  const summary = () => ({ count: shown().length, failed: shown().filter((j) => ['failed', 'uncertain', 'held'].includes(j.state)).length });
  const view = (j) => ({ id: j.id, state: j.state, sendAt: j.sendAt, createdAt: j.createdAt, to: [...j.message.to, ...j.message.cc, ...j.message.bcc].slice(0, 3).map(addr), recipients: j.message.to.length + j.message.cc.length + j.message.bcc.length, subject: j.message.subject, attachments: j.files.length, lastError: j.lastError, nextTry: j.nextTry, lateBy: j.lateBy, heldReason: j.heldReason, wait: j.wait, canceled: j.canceled, corrupt: false, running: false });
  const emit = () => send('scheduled', summary());
  const find = (id) => store.jobs.find((j) => j.id === id);
  const drop = (id) => {
    store.jobs = store.jobs.filter((j) => j.id !== id);
  };
  store.summary = summary;
  store.handlers = {
    scheduled: () => ({ ok: true, value: { list: shown().sort((a, b) => a.sendAt - b.sendAt).map(view), ...summary(), minLeadMs: 2 * MIN } }),
    schedule: (p) => {
      if (store.fail.schedule) return store.fail.schedule(p);
      const m = p.message || {};
      if (p.sendAt === 'now') {
        const j = find(p.jobId);
        if (!j || j.state !== 'editing') return { ok: false, error: { code: 'not-found', message: 'Esta mensagem agendada não existe mais.' } };
        drop(j.id);
        emit();
        return { ok: true, value: { id: j.id, sent: true } };
      }
      if (!Number.isInteger(p.sendAt) || p.sendAt < Date.now() + 2 * MIN - 1000) return { ok: false, error: { code: 'invalid', message: 'Escolha um horário daqui a pelo menos 2 minutos.' } };
      const message = { to: m.to || [], cc: m.cc || [], bcc: m.bcc || [], subject: m.subject || '', text: m.text || '' };
      const files = (m.attachments || []).map((a, i) => ({ filename: (store.names && store.names[a.token]) || `anexo${i + 1}.pdf`, size: 1000 }));
      let j;
      if (p.jobId) {
        j = find(p.jobId);
        if (!j || j.state !== 'editing') return { ok: false, error: { code: 'not-found', message: 'Esta mensagem agendada não existe mais.' } };
        Object.assign(j, { message, files, sendAt: p.sendAt, state: 'scheduled', canceled: false, heldReason: null, lastError: null });
      } else {
        j = make({ message, files, sendAt: p.sendAt, messageId: m.messageId });
        store.jobs.push(j);
      }
      emit();
      return { ok: true, value: { id: j.id, sendAt: j.sendAt } };
    },
    scheduledAction: (p) => {
      const j = find(p.id);
      if (!j) return { ok: false, error: { code: 'not-found', message: 'Esta mensagem agendada não existe mais.' } };
      switch (p.action) {
        case 'open':
          return { ok: true, value: { ...view(j), message: { ...j.message }, files: j.files.map((f) => ({ filename: f.filename, size: f.size })), sig: 'none', forwarded: false } };
        case 'edit':
        case 'cancel': {
          if (j.state !== 'editing') j.before = j.state;
          j.state = 'editing';
          j.canceled = p.action === 'cancel';
          store.names = {};
          const attachments = j.files.map((f) => {
            const token = `tk${++store.tokens}`;
            store.names[token] = f.filename;
            return { token, name: f.filename, size: f.size };
          });
          emit();
          return { ok: true, value: { jobId: j.id, sendAt: j.sendAt, canceled: j.canceled, message: { ...j.message, inReplyTo: null, references: [], replyTo: null, messageId: j.messageId }, attachments, sigRev: null, sigBlock: null, forwarded: false } };
        }
        case 'restore':
          if (j.state === 'editing') {
            j.state = j.before || 'scheduled';
            j.canceled = false;
          }
          emit();
          return { ok: true, value: view(j) };
        case 'delete':
          drop(j.id);
          emit();
          return { ok: true, value: { id: j.id, deleted: true } };
        case 'reschedule':
          if (!Number.isInteger(p.sendAt)) return { ok: false, error: { code: 'invalid', message: 'Data inválida.' } };
          Object.assign(j, { sendAt: p.sendAt, state: 'scheduled', heldReason: null, lastError: null, nextTry: null });
          emit();
          return { ok: true, value: view(j) };
        case 'sendNow':
        case 'sendAnyway':
          drop(j.id);
          emit();
          return { ok: true, value: { id: j.id, sent: true } };
        case 'check':
          return { ok: true, value: { found: false } };
        default:
          return { ok: false, error: { code: 'invalid', message: 'Pedido inválido.' } };
      }
    },
  };
  return store;
}
const schedModel = (store, extra = {}) => ({ folders: SCHED_FOLDERS.map((f) => ({ ...f })), data: { INBOX: INBOX(), Sent: { uids: [] }, 'Sent/2025': { uids: [] }, Trash: { uids: [] }, Clientes: { uids: [] } }, openable: true, handlers: store.handlers, identity: { scheduled: store.summary(), scheduleMinMs: 2 * MIN }, ...extra });
const schedState = () => js(`(() => {
  const m = document.querySelector('#modal-root .sched-modal');
  const err = document.getElementById('sched-error');
  return {
    modal: !!m,
    title: m ? m.querySelector('h2').textContent : null,
    presets: m ? Array.from(m.querySelectorAll('.sched-preset'), (b) => ({ id: b.dataset.preset, label: b.querySelector('.lbl').textContent, when: (b.querySelector('.when') || {}).textContent || '', pressed: b.getAttribute('aria-pressed') })) : [],
    custom: m ? !document.getElementById('sched-custom').hidden : false,
    date: m ? document.getElementById('sched-date').value : null,
    time: m ? document.getElementById('sched-time').value : null,
    when: m ? document.getElementById('sched-when').textContent : null,
    tz: m && document.getElementById('sched-tz') ? document.getElementById('sched-tz').textContent : null,
    notice: m ? m.querySelector('.sched-notice').textContent : null,
    error: err && !err.hidden ? err.textContent : null,
    ok: m ? document.getElementById('sched-ok').textContent : null,
    month: m ? m.querySelector('.sched-month').textContent : null,
    days: m ? m.querySelectorAll('.sched-day').length : 0,
    selectedDay: m ? (m.querySelector('.sched-day[aria-selected="true"]') || {}).dataset?.day || null : null,
    active: document.activeElement ? document.activeElement.id || document.activeElement.dataset.day || document.activeElement.className : null,
  };
})()`);
const pad = (n) => String(n).padStart(2, '0');
const dmy = (d) => `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;

async function scenario42() {
  console.log('== 42. enviar mais tarde: o modal (sugestões, data e hora, teclado, erros, fuso) e o agendar');
  const store = schedFake([]);
  await fresh(schedModel(store));
  let s = await smoke();
  check('sem agendados: "Agendados" fora do painel', !s.scheduled.shown && s.scheduled.count === 0, s.scheduled);
  await js(`openCompose({ mode: 'new', to: 'ana@exemplo.test', subject: 'Relatório', text: 'Segue o relatório.' }); true`);
  await sleep(200);
  const later = await js(`(() => { const b = document.getElementById('compose-later'); return { title: b.title, label: b.getAttribute('aria-label'), after: b.previousElementSibling && b.previousElementSibling.id }; })()`);
  check('relógio ao lado de Enviar: "Enviar mais tarde (⌘⇧Enter)"', later.label === 'Enviar mais tarde' && /^Enviar mais tarde \((⌘⇧Enter|Ctrl\+Shift\+Enter)\)$/.test(later.title) && later.after === 'compose-send', later);
  await click('#compose-later');
  await sleep(300);
  let st = await schedState();
  const exp = expectedPresets();
  const presetsOk = st.presets.length === exp.length + 1 && exp.every((e, i) => st.presets[i].label === e.label && st.presets[i].when.length > 5) && st.presets[exp.length].label === 'Escolher data e hora';
  check('modal "Enviar mais tarde": sugestões do dia (com a data), "Escolher data e hora", a 1ª escolhida e com o foco', st.modal && st.title === 'Enviar mais tarde' && presetsOk && st.presets[0].pressed === 'true' && st.active === 'sched-preset' && st.ok === 'Agendar envio' && !st.custom, st);
  check('aviso fixo: o Palette precisa estar aberto', st.notice === 'O Palette precisa estar aberto nesse horário (pode estar minimizado ou na bandeja). Se estiver fechado ou o computador dormindo, a mensagem sai assim que o Palette abrir.', st.notice);
  // segunda-feira: quando amanhã é segunda some; na segunda vira "Próxima segunda"
  const monday = await js(`[schedulePresets(new Date(2026, 11, 6, 10)).map((p) => p.label), schedulePresets(new Date(2026, 11, 7, 10)).map((p) => p.label), schedulePresets(new Date(2026, 11, 9, 10)).map((p) => p.label + ' ' + p.date.getDate() + '/' + p.date.getHours())]`);
  check('segunda: some no domingo (amanhã é segunda), "Próxima segunda" na segunda, "Segunda de manhã" 08:00 nos outros dias', JSON.stringify(monday[0]) === '["Amanhã de manhã","Amanhã à tarde"]' && monday[1][2] === 'Próxima segunda' && monday[2][2] === 'Segunda de manhã 14/8', monday);
  await click('#sched-custom-btn');
  await sleep(150);
  st = await schedState();
  check('"Escolher data e hora": calendário 7×6, campos dd/mm/aaaa e hh:mm, "Fuso: …" por extenso e o foco na data', st.custom && st.days === 42 && /^\d{2}\/\d{2}\/\d{4}$/.test(st.date) && /^\d{2}:\d{2}$/.test(st.time) && /^Fuso: \S.{3,}/.test(st.tz || '') && st.active === 'sched-date' && /^Sai /.test(st.when), st);
  const c0 = calls.length;
  await setValue('#sched-date', '31/02/2027');
  await click('#sched-ok');
  st = await schedState();
  const errDate = st.error;
  const focusDate = st.active;
  await setValue('#sched-date', dmy(new Date(Date.now() + 86400000)));
  await setValue('#sched-time', '25:10');
  await click('#sched-ok');
  st = await schedState();
  const errTime = st.error;
  const soon = new Date(Date.now() + MIN);
  await setValue('#sched-date', dmy(soon));
  await setValue('#sched-time', `${pad(soon.getHours())}:${pad(soon.getMinutes())}`);
  await click('#sched-ok');
  st = await schedState();
  const errSoon = st.error;
  const far = new Date(Date.now() + 400 * 86400000);
  await setValue('#sched-date', dmy(far));
  await setValue('#sched-time', '10:00');
  await click('#sched-ok');
  st = await schedState();
  const errFar = st.error;
  check('erros no modal, sem pedido: data, hora, menos de 2 minutos, mais de 1 ano', errDate === 'Data inválida. Use dd/mm/aaaa.' && focusDate === 'sched-date' && errTime === 'Hora inválida. Use hh:mm.' && errSoon === 'Escolha um horário daqui a pelo menos 2 minutos.' && errFar === 'No máximo 1 ano à frente.' && !callsOf('schedule', c0).length, { errDate, focusDate, errTime, errSoon, errFar });
  // ↑/↓: 5 minutos na hora (arredonda), a virada do dia leva a data; 1 dia na data
  const base = new Date(Date.now() + 3 * 86400000);
  await setValue('#sched-date', dmy(base));
  await setValue('#sched-time', '08:03');
  await key('ArrowUp', {}, '#sched-time');
  const up1 = (await schedState()).time;
  await key('ArrowDown', {}, '#sched-time');
  await key('ArrowDown', {}, '#sched-time');
  const down2 = (await schedState()).time;
  await setValue('#sched-time', '23:55');
  await key('ArrowUp', {}, '#sched-time');
  st = await schedState();
  const next = new Date(base.getFullYear(), base.getMonth(), base.getDate() + 1);
  const wrap = { time: st.time, date: st.date };
  await key('ArrowDown', {}, '#sched-date');
  const dayBack = (await schedState()).date;
  check('↑/↓ na hora mudam 5 minutos (08:03 → 08:05 → 07:55), 23:55 ↑ vira 00:00 do dia seguinte; ↓ na data volta um dia', up1 === '08:05' && down2 === '07:55' && wrap.time === '00:00' && wrap.date === dmy(next) && dayBack === dmy(base), { up1, down2, wrap, dayBack, expected: dmy(next) });
  // calendário: clicar num dia preenche a data; setas andam entre os dias
  const target = new Date(Date.now() + 5 * 86400000);
  const key5 = `${target.getFullYear()}-${target.getMonth() + 1}-${target.getDate()}`;
  // vai ao mês do alvo (pode ser o seguinte)
  for (let i = 0; i < 2 && !(await js(`!!document.querySelector('.sched-day[data-day="${key5}"]:not(.out)')`)); i++) await click('#sched-next');
  await click(`.sched-day[data-day="${key5}"]:not(.out)`);
  st = await schedState();
  const picked = st.date;
  await key('ArrowRight', {}, `.sched-day[data-day="${key5}"]`);
  st = await schedState();
  const plus1 = new Date(target.getFullYear(), target.getMonth(), target.getDate() + 1);
  check('calendário: o dia clicado vai para a data (marcado) e → leva o foco ao dia seguinte', picked === dmy(target) && st.active === `${plus1.getFullYear()}-${plus1.getMonth() + 1}-${plus1.getDate()}`, { picked, active: st.active });
  // DST: só nos fusos com horário de verão (TZ=America/New_York, por ex.): um horário que não existe é corrigido e mostrado
  const gap = await js(`(() => {
    const now = new Date();
    for (let i = 3; i < 360; i++) for (let h = 0; h < 24; h++) {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i, h, 30);
      if (d.getHours() !== h) return { date: String(now.getDate() + i), y: now.getFullYear(), m: now.getMonth(), d: now.getDate() + i, h };
    }
    return null;
  })()`);
  if (gap) {
    const day = new Date(gap.y, gap.m, gap.d, 12);
    await setValue('#sched-date', dmy(day));
    await setValue('#sched-time', `${pad(gap.h)}:30`);
    st = await schedState();
    check('horário de verão: o horário que não existe é corrigido e a tela diz para quando', /^Esse horário não existe nesse dia \(mudança de horário\): sai /.test(st.when), st.when);
  } else console.log('INFO sem horário de verão neste fuso (rode com TZ=America/New_York para conferir a correção)');
  // Enter na hora agenda: sendAt = a hora local digitada; o editor fecha; aviso com Desfazer
  const when = new Date(Date.now() + 2 * 86400000);
  await setValue('#sched-date', dmy(when));
  await setValue('#sched-time', '09:40');
  const c1 = calls.length;
  await key('Enter', {}, '#sched-time');
  await settle(300);
  const sched = callsOf('schedule', c1)[0];
  s = await smoke();
  const expectedAt = at(when.getFullYear(), when.getMonth(), when.getDate(), 9, 40);
  const toastOk = s.toasts.some((t) => t.startsWith('Agendado para ') && t.includes('09:40'));
  const undo = await js(`Array.from(document.querySelectorAll('#toasts .toast-action'), (b) => b.textContent)`);
  check('Agendar: schedule com a hora local, o Message-ID do editor e a mensagem; o editor fecha; "Agendado para …" com Desfazer', !!sched && sched.params.sendAt === expectedAt && /^<.+@.+>$/.test(sched.params.message.messageId) && sched.params.message.subject === 'Relatório' && sched.params.jobId === null && !s.composeOpen && toastOk && undo.includes('Desfazer'), { params: sched && { sendAt: sched.params.sendAt, expectedAt, jobId: sched.params.jobId }, toasts: s.toasts, undo });
  s = await smoke();
  check('"Agendados" aparece no painel depois de Enviados (e das subpastas dela), com a contagem', s.scheduled.shown && s.scheduled.count === 1 && (await js(`(() => { const rows = Array.from(document.querySelectorAll('#folders .folder-row')); const i = rows.findIndex((r) => r.classList.contains('sched-row')); return rows[i - 1] && rows[i - 1].querySelector('.folder').dataset.path; })()`)) === 'Sent/2025', s.scheduled);
  // Desfazer: o agendado volta ao editor (cancelado), com o texto e o Message-ID dele
  const msgId = sched.params.message.messageId;
  const c2 = calls.length;
  await click('#toasts .toast-action');
  await settle(300);
  s = await smoke();
  const cancel = callsOf('scheduledAction', c2).find((c) => c.params.action === 'cancel');
  const body = await js(`document.getElementById('c-body').value`);
  check('Desfazer: scheduledAction cancel e o editor volta com a mensagem (mesmo Message-ID); fora de Agendados', !!cancel && s.composeOpen && s.composeJob && s.composeJob.canceled === true && body.startsWith('Segue o relatório.') && (await js('state.compose.messageId')) === msgId && s.scheduled.count === 0, { cancel: !!cancel, job: s.composeJob, body, count: s.scheduled.count });
  // descartar esse editor pergunta e exclui o agendado
  await click('#compose-discard');
  await sleep(200);
  const ask = (await smoke()).modal;
  const c3 = calls.length;
  await click('#confirm-ok');
  await settle(300);
  check('descartar a mensagem do Desfazer pergunta e exclui o agendado (delete)', ask === 'confirm' && callsOf('scheduledAction', c3).some((c) => c.params.action === 'delete') && store.jobs.length === 0, { ask, jobs: store.jobs.length });
  // ⌘⇧Enter abre o mesmo modal; Esc fecha sem agendar e o editor fica
  await js(`openCompose({ mode: 'new', to: 'ana@exemplo.test', subject: 'Outra', text: 'x' }); true`);
  await sleep(150);
  await key('Enter', { metaKey: process.platform === 'darwin', ctrlKey: process.platform !== 'darwin', shiftKey: true }, '#c-body');
  await sleep(250);
  const viaKey = (await smoke()).modal;
  const c4 = calls.length;
  await key('Escape');
  await sleep(150);
  s = await smoke();
  check('⌘⇧Enter abre o "Enviar mais tarde"; Esc fecha sem agendar e o editor continua', viaKey === 'schedule' && s.modal === null && s.composeOpen && !callsOf('schedule', c4).length, { viaKey, modal: s.modal });
  // sem destinatário: o mesmo erro do Enviar, sem modal
  await setValue('#c-to', '');
  await click('#compose-later');
  await sleep(200);
  s = await smoke();
  check('sem destinatário: o erro do Enviar ("Coloque pelo menos um destinatário."), sem abrir o modal', s.modal === null && (await js(`(document.getElementById('addr-error') || {}).textContent || ''`)).includes('destinatário'), s.modal);
  // erro do main fica no editor
  await setValue('#c-to', 'ana@exemplo.test');
  store.fail.schedule = () => ({ ok: false, error: { code: 'too-large', message: 'Os anexos passam de 25 MB.' } });
  await click('#compose-later');
  await sleep(200);
  await click('#sched-ok');
  await settle(300);
  s = await smoke();
  const cerr = await js(`(document.getElementById('compose-error') || {}).textContent || ''`);
  check('erro do main ao agendar: fica no editor (aberto), sem aviso de agendado', s.composeOpen && cerr.includes('25 MB') && !s.toasts.some((t) => t.startsWith('Agendado para')) && (await js('state.compose && !state.compose.sending')), { cerr, toasts: s.toasts });
  store.fail.schedule = null;
  await js(`state.compose = null; composeEl().hidden = true; true`);
}

async function scenario43() {
  console.log('== 43. Agendados: painel, lista com os estados, leitor com as ações, sem busca nem filtros');
  const t = Date.now();
  const store = schedFake([
    { id: 'a', sendAt: t + 2 * 3600 * 1000, message: { to: [{ name: 'Ana', address: 'ana@exemplo.test' }], cc: [], bcc: [], subject: 'Proposta', text: 'Linha 1\n<b>não é HTML</b>' }, files: [{ filename: 'proposta.pdf', size: 2048 }] },
    { id: 'b', state: 'retry', sendAt: t - 10 * MIN, nextTry: at(2030, 0, 1, 10, 15), lastError: { code: 'offline', message: 'Sem conexão.' }, message: { to: [{ name: '', address: 'bruno@exemplo.test' }], cc: [], bcc: [], subject: 'Sem rede', text: 'x' } },
    { id: 'c', state: 'retry', sendAt: t - 20 * MIN, lastError: { code: 'auth', message: 'A senha foi recusada.' }, wait: 'auth', message: { to: [{ name: 'Carla', address: 'carla@exemplo.test' }], cc: [], bcc: [], subject: 'Senha', text: 'x' } },
    { id: 'd', state: 'uncertain', sendAt: t - 30 * MIN, message: { to: [{ name: 'Davi', address: 'davi@exemplo.test' }], cc: [], bcc: [], subject: 'Incerta', text: 'x' } },
    { id: 'e', state: 'held', heldReason: 'late', sendAt: t - 30 * 3600 * 1000, message: { to: [{ name: 'Eva', address: 'eva@exemplo.test' }], cc: [], bcc: [], subject: 'Atrasada', text: 'x' } },
  ]);
  await fresh(schedModel(store));
  let s = await smoke();
  const order = await js(`Array.from(document.querySelectorAll('#folders .folder-row'), (r) => r.classList.contains('sched-row') ? 'AGENDADOS' : r.querySelector('.folder') && r.querySelector('.folder').dataset.path)`);
  check('painel: "Agendados" depois de Enviados e das subpastas, com 5 e o "!" (2 precisam de você)', s.scheduled.shown && s.scheduled.alert && order.indexOf('AGENDADOS') === order.indexOf('Sent/2025') + 1 && (await js(`document.querySelector('#folders .sched-row .count').textContent`)) === '5', { order, sched: s.scheduled });
  // não é destino de arrastar nem tem menu de pasta
  const noDrop = await js(`dropTargetOf({ target: document.querySelector('#folders .sched-row .folder') }) === null`);
  await js(`document.querySelector('#folders .sched-row .folder').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 })); true`);
  const noMenu = (await smoke()).menu === null;
  check('Agendados: não recebe arrasto nem abre o menu de pasta', noDrop && noMenu, { noDrop, noMenu });
  await click('#folders .sched-row .folder');
  await settle(300);
  s = await smoke();
  const h = await head();
  check('visão Agendados: view { kind: scheduled }, sem pasta, cabeçalho "Agendados · 5 mensagens · saem com o Palette aberto", busca desligada, sem filtros', s.view.kind === 'scheduled' && s.folder === null && h.title === 'Agendados' && h.sub === '5 mensagens · saem com o Palette aberto' && s.searchDisabled && s.filterBarHidden && (await js(`document.querySelector('#folders .sched-row .folder').classList.contains('on')`)), { view: s.view, h });
  const statuses = Object.fromEntries((s.sched || []).map((j) => [j.id, j.status]));
  check('estados na lista: Agendado, Sem conexão — tenta de novo às 10:15, senha recusada, Envio não confirmado, Atrasado — aguardando você', statuses.a === 'Agendado' && /^Sem conexão — tenta de novo às .*10:15$/.test(statuses.b) && statuses.c === 'Não enviado: senha recusada' && statuses.d === 'Envio não confirmado' && statuses.e === 'Atrasado — aguardando você', statuses);
  const rowsInfo = await js(`Array.from(document.querySelectorAll('#list .msg[data-job]'), (r) => ({ id: r.dataset.job, uid: r.dataset.uid || null, drag: r.getAttribute('draggable'), tone: r.dataset.tone, date: r.querySelector('.msg-date').textContent }))`);
  check('linhas: sem data-uid, sem arrastar, tom do estado, a data com a hora do envio', rowsInfo.length === 5 && rowsInfo.every((r) => !r.uid && r.drag === 'false') && rowsInfo.find((r) => r.id === 'c').tone === 'bad' && rowsInfo.find((r) => r.id === 'e').tone === 'warn' && /\d{2}:\d{2}/.test(rowsInfo.find((r) => r.id === 'a').date), rowsInfo);
  // teclado: ↓ abre a primeira (a mais cedo); teclas da mensagem não fazem nada aqui
  await js('document.activeElement && document.activeElement.blur()');
  const c0 = calls.length;
  for (const k of ['ArrowDown']) await key(k, {}, 'body');
  await settle(300);
  s = await smoke();
  const firstId = s.sched[0].id;
  await key('r', {}, 'body');
  await key('e', {}, 'body');
  await key('U', { shiftKey: true }, 'body');
  await settle(200);
  const stray = calls.slice(c0).filter((c) => !['scheduled', 'scheduledAction'].includes(c.method)).map((c) => c.method);
  check('↓ abre o agendado mais cedo no leitor; R, E e Shift+U não agem em Agendados', s.schedOpen && s.schedOpen.id === firstId && !stray.length && !(await smoke()).composeOpen, { open: s.schedOpen && s.schedOpen.id, stray });
  // o agendado "a": texto só como texto, anexos, ações
  await click('#list .msg[data-job="a"]');
  await settle(300);
  s = await smoke();
  const reader = await js(`(() => ({ bold: !!document.querySelector('#reader .sched-text b'), text: document.querySelector('#reader .sched-text').textContent, files: Array.from(document.querySelectorAll('#reader .sched-files .file-name'), (n) => n.textContent), at: (document.querySelector('#reader .sched-at') || {}).textContent || '' }))()`);
  check('leitor: Enviar agora / Editar / Reagendar… / Cancelar envio / Excluir; texto por textContent; anexos; "Sai …"', JSON.stringify(s.schedOpen.actions) === JSON.stringify(['sendNow', 'edit', 'reschedule', 'cancel', 'delete']) && !reader.bold && reader.text === 'Linha 1\n<b>não é HTML</b>' && reader.files[0] === 'proposta.pdf' && reader.at.startsWith('Sai '), { actions: s.schedOpen.actions, reader });
  await click('#list .msg[data-job="d"]');
  await settle(300);
  s = await smoke();
  const warn = await js(`(document.querySelector('#reader .notice.warn') || {}).textContent || ''`);
  check('não confirmado: Conferir em Enviados / Enviar mesmo assim e o aviso de que pode chegar duas vezes', s.schedOpen.actions.includes('check') && s.schedOpen.actions.includes('sendAnyway') && !s.schedOpen.actions.includes('sendNow') && warn.includes('duas vezes'), { actions: s.schedOpen.actions, warn });
  const c1 = calls.length;
  await click('#reader [data-saction="check"]');
  await settle(300);
  check('Conferir em Enviados: scheduledAction check e o resultado num aviso', callsOf('scheduledAction', c1).some((c) => c.params.action === 'check' && c.params.id === 'd') && (await smoke()).toasts.includes('Não está em Enviados.'), (await smoke()).toasts);
  await click('#reader [data-saction="sendAnyway"]');
  await sleep(200);
  const askAnyway = (await smoke()).modal;
  await click('#confirm-ok');
  await settle(400);
  s = await smoke();
  check('Enviar mesmo assim pergunta antes; envia (sendAnyway), sai da lista e o leitor fecha', askAnyway === 'confirm' && !store.jobs.some((j) => j.id === 'd') && !(s.sched || []).some((j) => j.id === 'd') && s.schedOpen === null, { askAnyway, sched: s.sched && s.sched.map((j) => j.id) });
  // Excluir com confirmação; Delete também
  await click('#list .msg[data-job="e"]');
  await settle(300);
  const held = await js(`(document.querySelector('#reader .notice.warn') || {}).textContent || ''`);
  await click('#reader [data-saction="delete"]');
  await sleep(200);
  const askDel = (await smoke()).modal;
  await click('#confirm-cancel');
  await sleep(150);
  const kept = store.jobs.some((j) => j.id === 'e');
  await js('document.activeElement && document.activeElement.blur()');
  await key('Delete', {}, 'body');
  await sleep(200);
  await click('#confirm-ok');
  await settle(400);
  s = await smoke();
  check('atrasado: o aviso de mais de um dia; Excluir pergunta (Cancelar mantém), Delete pergunta e exclui', held.includes('mais de um dia') && askDel === 'confirm' && kept && !store.jobs.some((j) => j.id === 'e') && s.toasts.includes('Mensagem agendada excluída'), { held, askDel, kept, toasts: s.toasts });
  // evento 'scheduled' (o agendador mudou): contagem e lista acompanham
  store.jobs = store.jobs.filter((j) => j.id !== 'b');
  send('scheduled', store.summary());
  await sleep(500);
  await settle();
  s = await smoke();
  check('evento "scheduled": a contagem do painel e a lista se refazem', s.scheduled.count === 2 && s.sched.length === 2 && !s.scheduled.alert, s.scheduled);
  // trocar de pasta sai de Agendados; com tudo saindo, o painel esconde
  await openFolder('INBOX');
  s = await smoke();
  check('abrir a Entrada sai de Agendados: busca e filtros de volta', s.view.kind === 'folder' && !s.searchDisabled && !s.filterBarHidden && s.sched === null, { view: s.view });
  store.jobs = [];
  send('scheduled', store.summary());
  await sleep(300);
  s = await smoke();
  check('nada agendado: "Agendados" sai do painel', !s.scheduled.shown, s.scheduled);
  // notificação de agendado: abre Agendados com ele no leitor
  const fresh2 = schedFake([{ id: 'z', message: { to: [{ name: 'Zé', address: 'ze@exemplo.test' }], cc: [], bcc: [], subject: 'Da notificação', text: 'z' } }]);
  store.handlers.scheduled = fresh2.handlers.scheduled;
  store.handlers.scheduledAction = fresh2.handlers.scheduledAction;
  send('scheduled', fresh2.summary());
  send('open', { view: 'scheduled', id: 'z' });
  await sleep(600);
  await settle();
  s = await smoke();
  check('"open" { view: scheduled, id } (clique na notificação): Agendados com ele aberto', s.view.kind === 'scheduled' && s.schedOpen && s.schedOpen.id === 'z', { view: s.view, open: s.schedOpen });
  // vazio
  const fresh3 = schedFake([]);
  store.handlers.scheduled = fresh3.handlers.scheduled;
  send('scheduled', fresh3.summary());
  await sleep(500);
  await settle();
  const empty = await listStateText();
  s = await smoke();
  check('vazio com a visão aberta: "Nada agendado. No editor, use o relógio ao lado de Enviar." e o painel ainda mostra Agendados', empty === 'Nada agendadoNo editor, use o relógio ao lado de Enviar.' && s.scheduled.shown && s.schedOpen === null, { empty, shown: s.scheduled.shown });
}

async function scenario44() {
  console.log('== 44. editar um agendado: título, Reagendar, Enviar, fechar devolve, Excluir agendamento; Reagendar… e Cancelar envio do leitor');
  const D = new Date();
  const A = new Date(D.getFullYear(), D.getMonth(), D.getDate() + 30, 8, 0);
  const store = schedFake([
    { id: 'a', sendAt: A.getTime(), messageId: '<a@exemplo.test>', message: { to: [{ name: 'Ana', address: 'ana@exemplo.test' }], cc: [], bcc: [], subject: 'Proposta', text: 'Olá Ana' }, files: [{ filename: 'proposta.pdf', size: 2048 }] },
  ]);
  await fresh(schedModel(store));
  await click('#folders .sched-row .folder');
  await settle(300);
  await click('#list .msg[data-job="a"]');
  await settle(300);
  const c0 = calls.length;
  await click('#reader [data-saction="edit"]');
  await settle(300);
  let s = await smoke();
  const ui = await js(`(() => ({ title: document.getElementById('compose-title').textContent, later: document.getElementById('compose-later').getAttribute('aria-label'), laterTitle: document.getElementById('compose-later').title, discard: document.getElementById('compose-discard').title, to: document.getElementById('c-to').value, subject: document.getElementById('c-subject').value, body: document.getElementById('c-body').value }))()`);
  const expTitle = `Mensagem agendada · ${await js(`whenText(${A.getTime()})`)}`;
  check('Editar: scheduledAction edit; editor "Mensagem agendada · {data}", com a mensagem e o anexo; relógio = Reagendar; Descartar = Excluir agendamento', callsOf('scheduledAction', c0).some((c) => c.params.action === 'edit') && ui.title === expTitle && ui.later === 'Reagendar' && ui.laterTitle.startsWith('Reagendar (') && ui.discard === 'Excluir agendamento' && ui.to === 'Ana <ana@exemplo.test>' && ui.subject === 'Proposta' && ui.body === 'Olá Ana' && s.composeAttachments.length === 1 && s.composeAttachments[0].name === 'proposta.pdf', { ui, expTitle, att: s.composeAttachments });
  // com o editor aberto, o leitor não age (o editor decide)
  s = await smoke();
  check('aberto no editor: as ações do leitor ficam desligadas', s.schedOpen && s.schedOpen.actions.every((a) => a.endsWith(':off')), s.schedOpen && s.schedOpen.actions);
  // fechar sem mudar: devolve
  const c1 = calls.length;
  await click('#compose-close');
  await settle(300);
  s = await smoke();
  check('fechar (×) sem mudar: restore, o editor some e o agendado volta a esperar', callsOf('scheduledAction', c1).some((c) => c.params.action === 'restore') && !s.composeOpen && store.jobs[0].state === 'scheduled', { state: store.jobs[0].state });
  // editar, mudar e fechar: pergunta; Reagendar com o Message-ID e os anexos dele
  await click('#reader [data-saction="edit"]');
  await settle(300);
  await setValue('#c-body', 'Olá Ana, versão 2');
  await click('#compose-close');
  await sleep(200);
  const askClose = (await smoke()).modal;
  await click('#confirm-cancel');
  await sleep(150);
  const c2 = calls.length;
  await click('#compose-later');
  await sleep(250);
  let st = await schedState();
  const resTitle = st.title;
  const resOk = st.ok;
  const resCustom = st.custom && st.date === dmy(A) && st.time === '08:00';
  await setValue('#sched-time', '09:15');
  await click('#sched-ok');
  await settle(300);
  const resched = callsOf('schedule', c2)[0];
  s = await smoke();
  check('mudou e fechou: pergunta "Descartar as alterações?"; Reagendar abre com a data dele e agenda com jobId, o Message-ID e o token do anexo', askClose === 'confirm' && resTitle === 'Reagendar envio' && resOk === 'Reagendar' && resCustom && !!resched && resched.params.jobId === 'a' && resched.params.message.messageId === '<a@exemplo.test>' && resched.params.message.attachments.length === 1 && /^tk\d+$/.test(resched.params.message.attachments[0].token) && resched.params.sendAt === at(A.getFullYear(), A.getMonth(), A.getDate(), 9, 15) && resched.params.message.text === 'Olá Ana, versão 2' && !s.composeOpen, { askClose, resTitle, resOk, resCustom, params: resched && resched.params });
  // Enviar no editor de um agendado: schedule 'now'
  await settle(300);
  await click('#list .msg[data-job="a"]');
  await settle(300);
  await click('#reader [data-saction="edit"]');
  await settle(300);
  const c3 = calls.length;
  await click('#compose-send');
  await settle(400);
  s = await smoke();
  const now = callsOf('schedule', c3)[0];
  check('Enviar no editor do agendado: schedule { sendAt: now, jobId }, "Mensagem enviada", sai de Agendados', !!now && now.params.sendAt === 'now' && now.params.jobId === 'a' && !callsOf('send', c3).length && s.toasts.includes('Mensagem enviada') && store.jobs.length === 0 && !s.composeOpen, { params: now && now.params, toasts: s.toasts });
  // Excluir agendamento (Descartar no editor de um agendado)
  store.jobs.push({ ...store.jobs[0], id: 'b', state: 'scheduled', sendAt: A.getTime() + 86400000, canceled: false, files: [], messageId: '<b@exemplo.test>', message: { to: [{ name: '', address: 'bia@exemplo.test' }], cc: [], bcc: [], subject: 'Outra', text: 'Oi' }, lastError: null, nextTry: null, lateBy: null, heldReason: null, wait: null, before: null });
  send('scheduled', store.summary());
  await sleep(500);
  await settle();
  await click('#list .msg[data-job="b"]');
  await settle(300);
  await click('#reader [data-saction="edit"]');
  await settle(300);
  await click('#compose-discard');
  await sleep(200);
  const askDel = await js(`(document.querySelector('#modal-root h2') || {}).textContent || ''`);
  const c4 = calls.length;
  await click('#confirm-ok');
  await settle(400);
  s = await smoke();
  check('Descartar = "Excluir este agendamento?": delete, "Mensagem agendada excluída"', askDel === 'Excluir este agendamento?' && callsOf('scheduledAction', c4).some((c) => c.params.action === 'delete' && c.params.id === 'b') && !store.jobs.length && s.toasts.includes('Mensagem agendada excluída'), { askDel, toasts: s.toasts });
  // Reagendar… e Cancelar envio pelo leitor
  store.jobs.push({ id: 'c', state: 'held', heldReason: 'late', sendAt: Date.now() - 30 * 3600 * 1000, createdAt: Date.now(), canceled: false, files: [], messageId: '<c@exemplo.test>', message: { to: [{ name: 'Caio', address: 'caio@exemplo.test' }], cc: [], bcc: [], subject: 'Atrasada', text: 'Texto do Caio' }, lastError: null, nextTry: null, lateBy: null, wait: null, before: null });
  send('scheduled', store.summary());
  await sleep(500);
  await settle();
  await click('#list .msg[data-job="c"]');
  await settle(300);
  await click('#reader [data-saction="reschedule"]');
  await sleep(250);
  st = await schedState();
  const fromPast = st.title === 'Reagendar envio' && st.presets[0].pressed !== 'true';
  await click('.sched-preset[data-preset="afternoon"]');
  const c5 = calls.length;
  await click('#sched-ok');
  await settle(400);
  const rs = callsOf('scheduledAction', c5).find((c) => c.params.action === 'reschedule');
  s = await smoke();
  check('Reagendar… do leitor: modal "Reagendar envio"; reschedule com o horário escolhido; o agendado volta a "Agendado"', fromPast && !!rs && rs.params.sendAt === expectedPresets()[1].at && s.sched.find((j) => j.id === 'c').status === 'Agendado', { title: st.title, params: rs && rs.params, sched: s.sched });
  const c6 = calls.length;
  await click('#reader [data-saction="cancel"]');
  await settle(300);
  s = await smoke();
  const body = await js(`document.getElementById('c-body').value`);
  check('Cancelar envio: a mensagem vai para o editor (cancelado, fora de Agendados), com o texto dela', callsOf('scheduledAction', c6).some((c) => c.params.action === 'cancel') && s.composeOpen && s.composeJob && s.composeJob.canceled && body === 'Texto do Caio' && s.scheduled.count === 0, { job: s.composeJob, body, count: s.scheduled.count });
  // agendar de novo a partir daí: o mesmo agendado (jobId), não outro
  const c7 = calls.length;
  await click('#compose-later');
  await sleep(250);
  await click('#sched-ok');
  await settle(400);
  const again = callsOf('schedule', c7)[0];
  check('agendar de novo depois do Cancelar envio: o mesmo agendado (jobId) e o Message-ID dele', !!again && again.params.jobId === 'c' && again.params.message.messageId === '<c@exemplo.test>' && store.jobs.length === 1 && store.jobs[0].state === 'scheduled', { params: again && again.params });
  // outro editor no lugar de um agendado aberto: o agendado volta (restore)
  await click('#list .msg[data-job="c"]');
  await settle(300);
  await click('#reader [data-saction="edit"]');
  await settle(300);
  const c8 = calls.length;
  await js(`openCompose({ mode: 'new' }); true`);
  await settle(300);
  check('Escrever com um agendado aberto e sem mudanças: o agendado volta (restore) e o editor novo abre', callsOf('scheduledAction', c8).some((c) => c.params.action === 'restore' && c.params.id === 'c') && store.jobs[0].state === 'scheduled' && !(await smoke()).composeJob, store.jobs[0].state);
  await js(`state.compose = null; composeEl().hidden = true; true`);
}

// ---------- 45–49. achados da revisão das etapas 5–7 ----------

async function scenario45() {
  console.log('== 45. calendário: setas não caem em dia desligado; PageUp/PageDown presos ao fim do mês; ↓ no salto do horário de verão');
  const store = schedFake([]);
  await fresh(schedModel(store));
  await js(`openCompose({ mode: 'new', to: 'ana@exemplo.test', subject: 'x' }); true`);
  await sleep(200);
  await click('#compose-later');
  await sleep(300);
  await click('#sched-custom-btn');
  await sleep(150);
  const today = new Date();
  await typeIn('#sched-date', dmy(today));
  await sleep(150);
  const r = await js(`(() => {
    const cell = document.querySelector('.sched-day[tabindex="0"]');
    cell.focus();
    const ev = new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true });
    cell.dispatchEvent(ev);
    const a = document.activeElement;
    const tab = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true });
    (a || document.body).dispatchEvent(tab);
    return { prevented: ev.defaultPrevented, after: a === document.body ? 'BODY' : (a.dataset.day || a.id || a.tagName), disabled: !!a.disabled, inModal: !!(a && a.closest && a.closest('#modal-root')) };
  })()`);
  check('← no dia de hoje (ontem desligado): o foco fica num dia permitido, dentro do modal', r.prevented && r.inModal && r.after !== 'BODY' && !r.disabled, r);
  const y = today.getMonth() >= 2 ? today.getFullYear() + 1 : today.getFullYear();
  await typeIn('#sched-date', dmy(new Date(y, 2, 31)));
  await sleep(150);
  const page = async (from, k) => js(`(() => {
    const cell = document.querySelector('.sched-day[data-day="${from}"]');
    if (!cell) return { missing: true };
    cell.focus();
    cell.dispatchEvent(new KeyboardEvent('keydown', { key: '${k}', bubbles: true, cancelable: true }));
    const a = document.activeElement;
    return { after: a && a.dataset ? a.dataset.day : null };
  })()`);
  const up = await page(`${y}-3-31`, 'PageUp');
  check('PageUp em 31/03: último dia de fevereiro (nunca 03/03)', !!up.after && up.after.startsWith(`${y}-2-`) && ['28', '29'].includes(up.after.split('-')[2]), up);
  await typeIn('#sched-date', dmy(new Date(y, 0, 31)));
  await sleep(150);
  const down = await page(`${y}-1-31`, 'PageDown');
  check('PageDown em 31/01: último dia de fevereiro', !!down.after && down.after.startsWith(`${y}-2-`), down);
  // ↓ no horário do salto do horário de verão (só num fuso com ele: TZ=America/New_York)
  const probe = new Date(2027, 2, 14, 2, 30);
  if (probe.getHours() === 2) console.log('INFO sem horário de verão neste fuso: o ↓ no salto roda com TZ=America/New_York MAIL_SCREEN_ONLY=42,45');
  else {
    await typeIn('#sched-date', '14/03/2027');
    await typeIn('#sched-time', '03:00');
    const seq = [];
    for (let i = 0; i < 3; i++) {
      await key('ArrowDown', {}, '#sched-time');
      await sleep(60);
      seq.push(await js(`document.getElementById('sched-time').value`));
    }
    check('↓ a partir de 03:00 no dia do salto: 01:55, 01:50, 01:45 (para trás, sem laço)', JSON.stringify(seq) === '["01:55","01:50","01:45"]', seq);
  }
  await js(`closeModal(null); state.compose = null; composeEl().hidden = true; true`);
}

async function scenario46() {
  console.log('== 46. modelos na janela estreita: Enter na lista insere e não abre mensagem');
  const store = templatesFake(TPL_LIST());
  await fresh(sigModel({ handlers: store.handlers }));
  const [w, h] = win.getSize();
  win.setSize(640, 700);
  await sleep(400);
  await js(`openCompose({ mode: 'new' }); true`);
  await sleep(200);
  const sel0 = await js('state.selectedUid');
  await click('#compose-templates');
  await sleep(400);
  const s = await smoke();
  const focus = await js('document.activeElement && document.activeElement.id');
  const c0 = calls.length;
  await key('ArrowDown', {}, '#template-list');
  await key('Enter', {}, '#template-list');
  await sleep(700);
  await settle(300);
  const opens = callsOf('open', c0).length;
  const st = await js(`({ sel: state.selectedUid, open: state.openUid, subject: document.getElementById('c-subject').value })`);
  win.setSize(w, h);
  await sleep(400);
  check('Enter num modelo (modal, lista): insere o modelo, nenhuma mensagem é aberta nem selecionada', s.modal === 'template-picker' && focus === 'template-list' && !!st.subject && opens === 0 && st.sel === sel0 && !st.open, { modal: s.modal, focus, sel0, after: st, opens });
  await js(`state.compose = null; composeEl().hidden = true; true`);
}

async function scenario47() {
  console.log('== 47. Agendados: carga lenta de outra pasta, Delete com o agendado no editor, envio interrompido, incerto, recusados, título');
  // (a) a resposta atrasada (not-found) da pasta de antes não tira a pessoa de Agendados
  {
    const store = schedFake([{ id: 'a' }]);
    const m = schedModel(store);
    m.folders = m.folders.concat([{ path: 'Gone', name: 'Gone', special: null, level: 0, unseen: 0, total: 1, noselect: false }]);
    m.delay = (method, params) => (method === 'list' && params && params.folder === 'Gone' ? 700 : 0);
    await fresh(m);
    await click('button.folder[data-path="Gone"]');
    await sleep(120);
    await click('.folder[data-view="scheduled"]');
    await sleep(1200);
    await settle(400);
    const s = await smoke();
    check('Agendados aberto durante a carga lenta de uma pasta que sumiu: continua em Agendados, sem "Voltando para a Entrada"', s.view.kind === 'scheduled' && !s.toasts.some((t) => /Entrada/.test(t)), { view: s.view, toasts: s.toasts });
  }
  // (b) Delete na lista com o agendado aberto no editor: não exclui (o editor decide)
  {
    const store = schedFake([{ id: 'a', message: { to: [{ name: 'Ana', address: 'ana@exemplo.test' }], cc: [], bcc: [], subject: 'Relatório', text: 'Texto' } }]);
    await fresh(schedModel(store));
    await click('.folder[data-view="scheduled"]');
    await settle(300);
    await click('#list .msg[data-job="a"]');
    await settle(300);
    await click('#reader [data-saction="edit"]');
    await settle(400);
    await js(`document.getElementById('list').focus(); true`);
    const c0 = calls.length;
    await key('Delete', {}, '#list');
    await sleep(300);
    const s = await smoke();
    const deleted = callsOf('scheduledAction', c0).some((c) => c.params.action === 'delete');
    check('Delete com o agendado aberto no editor: sem pergunta nem exclusão; aviso para usar o editor', !deleted && !s.modal && store.jobs.length === 1 && s.composeOpen && s.toasts.some((t) => /aberta no editor/.test(t)), { deleted, modal: s.modal, jobs: store.jobs.length, toasts: s.toasts });
    await js(`state.compose = null; composeEl().hidden = true; true`);
  }
  // (c) envio interrompido ('sending' sem nada em curso): status e ações
  {
    const store = schedFake([{ id: 'i', state: 'sending', sendAt: Date.now() - 10 * MIN }]);
    await fresh(schedModel(store));
    await click('.folder[data-view="scheduled"]');
    await settle(300);
    await click('#list .msg[data-job="i"]');
    await settle(300);
    const s = await smoke();
    const notice = await js(`Array.from(document.querySelectorAll('#reader .notice'), (n) => n.textContent).join(' | ')`);
    const acts = s.schedOpen ? s.schedOpen.actions : [];
    const status = (s.sched || []).find((j) => j.id === 'i');
    check('envio interrompido: "Envio interrompido — falta conferir"; Enviar agora e Reagendar desligados; Editar, Cancelar e Excluir ligados; aviso', !!status && status.status === 'Envio interrompido — falta conferir' && ['sendNow:off', 'reschedule:off', 'edit', 'cancel', 'delete'].every((a) => acts.includes(a)) && /parou no meio/.test(notice), { status: status && status.status, acts, notice });
  }
  // (d) incerto: Reagendar pergunta antes e manda anyway; o editor de um incerto pergunta e manda anyway
  {
    const store = schedFake([{ id: 'u', state: 'uncertain', sendAt: Date.now() - 10 * MIN, lastError: { code: 'canceled', message: 'Não deu para confirmar o envio' } }]);
    const m = schedModel(store);
    const orig = store.handlers.scheduledAction;
    m.handlers = { ...store.handlers, scheduledAction: (p) => {
      const r = orig(p);
      if ((p.action === 'edit' || p.action === 'cancel') && r.ok) r.value = { ...r.value, uncertain: true, kind: 'reply' };
      return r;
    } };
    await fresh(m);
    await click('.folder[data-view="scheduled"]');
    await settle(300);
    await click('#list .msg[data-job="u"]');
    await settle(300);
    await click('#reader [data-saction="reschedule"]');
    await sleep(300);
    let s = await smoke();
    const askTitle = await js(`(document.querySelector('#modal-root h2') || {}).textContent || null`);
    const c0 = calls.length;
    await click('#confirm-ok');
    await sleep(300);
    const picker = (await schedState()).modal;
    await click('.sched-preset');
    await sleep(100);
    await click('#sched-ok');
    await settle(300);
    const re = callsOf('scheduledAction', c0).find((c) => c.params.action === 'reschedule');
    check('Reagendar um "Envio não confirmado": pergunta "Agendar de novo?" antes do horário e manda anyway', s.modal && askTitle === 'Agendar de novo?' && picker && !!re && re.params.anyway === true, { modal: s.modal, askTitle, picker, re: re && re.params });
    // o editor de um incerto (Editar): título "Envio não confirmado"; Enviar pergunta e manda anyway
    store.jobs[0].state = 'uncertain';
    await js('loadScheduled(); true');
    await settle(300);
    await click('#list .msg[data-job="u"]');
    await settle(300);
    await click('#reader [data-saction="edit"]');
    await settle(400);
    const title = await js(`document.getElementById('compose-title').textContent`);
    const c1 = calls.length;
    await click('#compose-send');
    await sleep(300);
    const ask2 = await js(`(document.querySelector('#modal-root h2') || {}).textContent || null`);
    await click('#confirm-ok');
    await settle(400);
    const sc = callsOf('schedule', c1)[0];
    check('Editar um incerto: o editor diz "Envio não confirmado"; Enviar pergunta "Enviar de novo?" e vai com anyway', title === 'Envio não confirmado' && ask2 === 'Enviar de novo?' && !!sc && sc.params.sendAt === 'now' && sc.params.anyway === true, { title, ask2, sc: sc && { sendAt: sc.params.sendAt, anyway: sc.params.anyway } });
    await js(`state.compose = null; composeEl().hidden = true; true`);
  }
  // (e) "Enviar agora" com recusados e a assinatura que não foi: os dois avisos; (f) "Cancelar envio" de uma resposta
  {
    const store = schedFake([{ id: 'a' }, { id: 'r', message: { to: [{ name: 'Ana', address: 'ana@exemplo.test' }], cc: [], bcc: [], subject: 'Re: Proposta', text: 'Ok' } }]);
    const m = schedModel(store);
    const orig = store.handlers.scheduledAction;
    m.handlers = { ...store.handlers, scheduledAction: (p) => {
      if (p.action === 'sendNow') {
        const r = orig(p);
        return r.ok ? { ok: true, value: { ...r.value, rejected: ['naoexiste@exemplo.test'], signature: 'skipped' } } : r;
      }
      const r = orig(p);
      if (p.action === 'cancel' && r.ok) r.value = { ...r.value, kind: 'reply' };
      return r;
    } };
    await fresh(m);
    await click('.folder[data-view="scheduled"]');
    await settle(300);
    await click('#list .msg[data-job="a"]');
    await settle(300);
    await click('#reader [data-saction="sendNow"]');
    await settle(400);
    let s = await smoke();
    check('"Enviar agora" de um agendado com recusados e sem a imagem da assinatura: um aviso com as duas coisas', s.toasts.some((t) => /recusou: naoexiste@exemplo\.test/.test(t) && /imagem da assinatura/.test(t)), s.toasts);
    await click('#list .msg[data-job="r"]');
    await settle(300);
    await click('#reader [data-saction="cancel"]');
    await settle(400);
    const title = await js(`document.getElementById('compose-title').textContent`);
    check('"Cancelar envio" de uma resposta: o editor diz "Responder" (não "Nova mensagem")', title === 'Responder', title);
    await js(`state.compose = null; composeEl().hidden = true; true`);
  }
}

async function scenario48() {
  console.log('== 48. "Nome e assinatura": Baixar imagens segura Remover/Salvar/Importar; Tab não sai do modal com o último botão escondido');
  let fetchDone = 0;
  const m = sigModel({
    contactsCount: 0,
    sigImport: () => ({ ok: true, token: 'imp1', source: 'assinatura.htm', images: 0, bytes: 2000, text: 'Ana Souza', notes: [{ kind: 'remote', text: '2 imagens estão na internet.', fetch: true }] }),
    sigFetch: async (token) => {
      await sleep(700);
      fetchDone = Date.now();
      return { ok: true, token, source: 'assinatura.htm', images: 2, bytes: 9000, text: 'Ana Souza', notes: [] };
    },
  });
  await fresh(m);
  await click('#identity-btn');
  await sleep(300);
  // Tab no último botão visível (o "Apagar sugestões" está escondido: 0 sugestões) volta ao primeiro
  const r = await js(`(() => {
    const root = document.querySelector('#modal-root .modal');
    const save = document.getElementById('identity-save');
    save.focus();
    const ev = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    save.dispatchEvent(ev);
    const a = document.activeElement;
    return { prevented: ev.defaultPrevented, inModal: root.contains(a), clearHidden: document.getElementById('contacts-clear') ? document.getElementById('contacts-clear').offsetParent === null : null };
  })()`);
  check('Tab no "Salvar" (o último à vista; "Apagar sugestões" escondido): fica no modal', r.prevented && r.inModal, r);
  await click('#identity-kind-html');
  await sleep(100);
  await click('#identity-import');
  await sleep(300);
  const i0 = ipc.length;
  await click('#identity-fetch');
  await sleep(100);
  const during = await js(`(() => ({ save: document.getElementById('identity-save').disabled, remove: document.getElementById('identity-remove-html').disabled, importBtn: document.getElementById('identity-import').disabled, kind: document.getElementById('identity-kind-text').disabled }))()`);
  await click('#identity-remove-html');
  await click('#identity-save');
  await key('Enter', { metaKey: true }, '#identity-name');
  await sleep(100);
  const savedDuring = ipcOf('update-identity', i0).length;
  await sleep(1000);
  const after = await sigState();
  const afterBtns = await js(`({ save: document.getElementById('identity-save').disabled, remove: (document.getElementById('identity-remove-html') || {}).disabled })`);
  check('"Baixando…": Salvar, Remover, Importar e o tipo desligados; nada salvo no meio; depois, o resultado entra e tudo volta', during.save && during.remove && during.importBtn && during.kind && savedDuring === 0 && fetchDone > 0 && /2 imagens/.test(after.htmlName || '') && !afterBtns.save && !afterBtns.remove, { during, savedDuring, after: after.htmlName, afterBtns });
  await js(`closeModal(false); true`);
}

async function scenario49() {
  console.log('== 49. envio com recusados e a assinatura ignorada; faixa da assinatura não refeita a cada pausa');
  const m = sigModel({ identity: { displayName: 'Eu', signature: 'Ana Souza', sig: IMAGE_SIG('r1'), sigBlock: '-- \nAna Souza' }, handlers: { send: () => ({ ok: true, value: { messageId: '<x@exemplo.test>', signature: 'skipped', rejected: ['naoexiste@exemplo.test'] } }) } });
  await fresh(m);
  await js(`openCompose({ mode: 'new' }); true`);
  await sleep(700);
  const marked = await js(`(() => { const f = document.querySelector('#compose-sig .sig-frame'); if (!f) return null; f.__marca = 1; const b = document.getElementById('compose-sig-view'); if (b) b.focus(); return true; })()`);
  await js(`(() => { const b = document.getElementById('c-body'); b.focus(); b.setSelectionRange(0, 0); document.execCommand('insertText', false, 'Oi'); return true; })()`);
  await sleep(600);
  const same = await js(`(() => { const f = document.querySelector('#compose-sig .sig-frame'); return f ? !!f.__marca : null; })()`);
  check('digitar no texto não refaz a prévia da assinatura (o mesmo iframe)', marked === true && same === true, { marked, same });
  await js(`document.getElementById('c-to').value = 'ana@exemplo.test, naoexiste@exemplo.test'; document.getElementById('c-subject').value = 'Oi'; true`);
  await click('#compose-send');
  await settle(400);
  const s = await smoke();
  const t = s.toasts.find((x) => /recusou/.test(x)) || '';
  check('enviado com recusados e sem a imagem da assinatura: os dois avisos (recusou … e a imagem da assinatura)', /naoexiste@exemplo\.test/.test(t) && /imagem da assinatura/.test(t), s.toasts);
}

// ---------- revisão final da 1.6.0 ----------
/** Conversa da Entrada (9, 11, 13, 15) e um Arquivo com outras mensagens com as MESMAS UIDs, não lidas; thread lento. */
function convWithArchive() {
  const m = convModel();
  m.delay = (method) => (method === 'thread' ? 1500 : 0);
  const base = m.handlers.list;
  m.archive = [9, 11, 13, 15].map((u) => ({ ...summary(u), subject: `Fatura ${u}`, seen: false, flagged: false, keywords: [], references: [], inReplyTo: null, reply: false, draft: false, messageId: `<a${u}@t.test>`, subjectKey: `fatura ${u}` }));
  m.handlers.list = async (p) => {
    if (p.folder === 'Archive') {
      const messages = m.archive.map((x) => ({ ...x })).sort((a, b) => b.uid - a.uid);
      return { ok: true, value: { folder: 'Archive', total: messages.length, unseen: messages.filter((x) => !x.seen).length, messages, nextCursor: null, skipped: 0, uidValidity: '7', canTag: true } };
    }
    return base(p);
  };
  m.handlers.setFlags = async () => ({ ok: true, value: null });
  m.handlers.setTags = async () => ({ ok: true, value: null });
  return m;
}
const rowMenuConv = () => js(`(() => { const r = document.querySelector('#list .msg[data-uids]'); if (!r) return false; r.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 50, clientY: 50 })); return true; })()`);

async function scenario50() {
  console.log('== 50. menu da linha da conversa: lida/estrela/etiqueta valem na pasta da linha, mesmo trocando de pasta');
  for (const [label, pick, method] of [['Marcar como lida', 'Marcar como lida', 'setFlags'], ['Marcar com estrela', 'Marcar com estrela', 'setFlags'], ['etiqueta Trabalho', 'Trabalho', 'setTags']]) {
    const m = convWithArchive();
    await fresh(m);
    const mark = calls.length;
    const opened = await rowMenuConv();
    await sleep(150);
    const picked = await menuPick(pick);
    await sleep(120);
    // a pessoa segue para o Arquivo antes de o thread (prioridade baixa no motor) responder
    await click('#folders .folder[data-path="Archive"]');
    await sleep(2600);
    await settle();
    const c = callsOf(method, mark).pop();
    const rows = await js(`Array.from(document.querySelectorAll('#list .msg[data-uid]'), (r) => r.classList.contains('unread'))`);
    check(`menu da linha "${label}" e trocar para o Arquivo antes da conversa chegar: ${method} na Entrada, nunca no Arquivo (as do Arquivo continuam como estavam)`, opened && picked && !!c && c.params.folder === 'INBOX' && (method === 'setTags' || label !== 'Marcar como lida' || rows.every(Boolean)), { call: c && c.params, rows });
  }
}

async function scenario51() {
  console.log('== 51. "Desfazer" do agendado: com o mesmo agendado no editor, com um modal aberto; notificação com modal digitado');
  // Desfazer com o MESMO agendado aberto em Editar: fica cancelado (nunca "restore" depois do "cancel")
  let store = schedFake([]);
  await fresh(schedModel(store));
  await js(`openCompose({ mode: 'new', to: 'ana@exemplo.test', subject: 'Proposta', text: 'Segue a proposta.' }); true`);
  await sleep(200);
  await click('#compose-later');
  await sleep(300);
  await click('#sched-ok');
  await settle(300);
  const id = store.jobs[0] && store.jobs[0].id;
  await click('#folders .sched-row .folder');
  await settle(300);
  await click(`#list .msg[data-job="${id}"]`);
  await settle(300);
  await click('#reader [data-saction="edit"]');
  await settle(300);
  let s = await smoke();
  const editing = !!s.composeJob && s.composeJob.id === id && !s.composeJob.canceled;
  const c0 = calls.length;
  const undo = await click('#toasts .toast-action');
  await settle(400);
  s = await smoke();
  const acts = callsOf('scheduledAction', c0).map((c) => c.params.action);
  const job = store.jobs.find((j) => j.id === id);
  check('Editar e depois "Desfazer" do aviso: só "cancel" (sem "restore"); o agendado fica cancelado e o editor é o do envio cancelado', editing && undo && acts.join(',') === 'cancel' && !!job && job.canceled && job.state === 'editing' && !!s.composeJob && s.composeJob.canceled, { editing, acts, job: job && { state: job.state, canceled: job.canceled }, composeJob: s.composeJob });
  await js(`state.compose = null; composeEl().hidden = true; true`);
  // Desfazer com um modal aberto: o modal sem mudanças fecha e o editor abre com o foco; com mudanças, fica (e o agendado também)
  for (const dirty of [false, true]) {
    store = schedFake([]);
    await fresh(schedModel(store));
    await js(`openCompose({ mode: 'new', to: 'ana@exemplo.test', subject: 'Oi', text: 'x' }); true`);
    await sleep(200);
    await click('#compose-later');
    await sleep(300);
    await click('#sched-ok');
    await settle(300);
    await click('#identity-btn');
    await sleep(400);
    if (dirty) await setValue('#identity-name', 'Outro nome');
    const c1 = calls.length;
    await click('#toasts .toast-action');
    await settle(400);
    s = await smoke();
    const focusIn = await js(`document.activeElement ? (document.activeElement.closest('#modal-root') ? 'modal' : document.activeElement.closest('#compose') ? 'compose' : document.activeElement.tagName) : null`);
    const acts1 = callsOf('scheduledAction', c1).map((c) => c.params.action);
    if (!dirty) check('"Desfazer" com "Nome e assinatura" aberto sem mudanças: o modal fecha, o agendado é cancelado e o editor abre com o foco', s.modal === null && s.composeOpen && focusIn === 'compose' && acts1.join(',') === 'cancel', { modal: s.modal, composeOpen: s.composeOpen, focusIn, acts1 });
    else check('... com o nome mudado no modal: o modal fica, nada é cancelado e o aviso diz que o e-mail continua em Agendados', s.modal === 'identity' && !s.composeOpen && !acts1.length && (await lastToast()).startsWith('Feche esta janela antes'), { modal: s.modal, composeOpen: s.composeOpen, acts1, toast: await lastToast() });
    await js(`closeModal(false); state.compose = null; composeEl().hidden = true; true`);
  }
  // Notificação clicada com o formulário de modelo digitado: o modal fica (a mensagem abre atrás); sem nada digitado, fecha
  for (const typed of [true, false]) {
    const tpl = templatesFake([]);
    await fresh(schedModel(schedFake([]), { handlers: { ...tpl.handlers } }));
    await js(`openCompose({ mode: 'new' }); true`);
    await sleep(150);
    await js(`templatesModal(); true`);
    await sleep(400);
    await click('#template-new');
    await sleep(200);
    if (typed) {
      await setValue('#tpl-edit-name', 'Cobrança mensal');
      await setValue('#tpl-edit-body', 'Olá [nome],\n\nSegue a fatura de [mês].');
    }
    send('open', { folder: 'INBOX', uid: 3 });
    await sleep(600);
    await settle();
    s = await smoke();
    const name = await js(`(document.getElementById('tpl-edit-name') || {}).value || ''`);
    if (typed) check('notificação clicada com o modelo digitado: o modal e o texto ficam; a mensagem abre atrás', s.modal === 'templates' && name === 'Cobrança mensal' && s.openUid === 3, { modal: s.modal, name, openUid: s.openUid });
    else check('... sem nada digitado: o modal fecha e a mensagem abre (como na 1.5.1)', s.modal === null && s.openUid === 3, { modal: s.modal, openUid: s.openUid });
    await js(`closeModal(false); state.compose = null; composeEl().hidden = true; true`);
  }
}

async function scenario52() {
  console.log('== 52. modelos: campo repetido preenchido junto; depois do último, o Tab vai ao Para vazio');
  const store = templatesFake([{ id: 't9', name: 'Mensal', subject: 'Fatura de [mês] — [empresa]', body: 'Olá [nome],\n\nsegue a fatura de [mês].\n\nAbraço' }]);
  await fresh(sigModel({ handlers: store.handlers }));
  await js(`openCompose({ mode: 'new' }); true`);
  await sleep(300);
  await js(`useTemplate('t9'); true`);
  await sleep(400);
  let st = await tplState();
  check('inserido: o [mês] do assunto selecionado; a dica conta os nomes (3: [mês], [empresa], [nome])', st.active === 'c-subject' && st.sel === '[mês]' && st.hint === 'Tab: próximo campo · 3 para preencher' && st.to === '', { active: st.active, sel: st.sel, hint: st.hint });
  await typeText('março');
  let t = await tab();
  st = await tplState();
  check('preencher o [mês] e Tab: o [mês] do texto recebe o mesmo; o Tab vai ao [empresa]', t.prevented && st.subject === 'Fatura de março — [empresa]' && st.body.startsWith('Olá [nome],\n\nsegue a fatura de março.') && st.active === 'c-subject' && st.sel === '[empresa]', { subject: st.subject, body: st.body.slice(0, 50), sel: st.sel });
  await typeText('ACME');
  t = await tab();
  st = await tplState();
  const toName = { active: st.active, sel: st.sel };
  await typeText('Ana');
  await sleep(250);
  st = await tplState();
  const hint1 = st.hint;
  t = await tab();
  st = await tplState();
  check('Tab ao [nome] do texto; depois do último, o Tab vai ao Para vazio (impedido); a dica some', toName.active === 'c-body' && toName.sel === '[nome]' && t.prevented && st.active === 'c-to' && hint1 === '' && st.body.startsWith('Olá Ana,\n\nsegue a fatura de março.'), { toName, active: st.active, hint1, prevented: t.prevented });
  t = await tab();
  check('no Para, o Tab é o normal', !t.prevented, t);
  // Valor que não é o campo (a pessoa apagou o resto da linha): nada é copiado para o outro
  await js(`state.compose = null; composeEl().hidden = true; true`);
  await js(`openCompose({ mode: 'new', to: 'ana@exemplo.test' }); true`);
  await sleep(200);
  await js(`useTemplate('t9'); true`);
  await sleep(400);
  await js(`(() => { const s = document.getElementById('c-subject'); s.value = 'Outro assunto'; s.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  t = await tab();
  st = await tplState();
  check('assunto reescrito por inteiro: o [mês] do texto fica como está; com o Para cheio, o fim não vai a ele', st.body.includes('fatura de [mês]') && st.active === 'c-body', { body: st.body.slice(0, 50), active: st.active });
  await js(`state.compose = null; composeEl().hidden = true; true`);
}

async function scenario53() {
  console.log('== 53. teclado: j e Delete em seguida com a conversa aberta; clicar na pasta e andar com j/↓');
  for (const [label, gap] of [['Delete junto com o j', 0], ['Delete 100 ms depois do j', 100], ['Delete 400 ms depois do j', 400]]) {
    const m = convModel();
    await fresh(m);
    await js(`(() => { document.querySelector('#list .msg[data-uids]').click(); return true; })()`);
    await settle();
    await sleep(600);
    await settle();
    const mark = calls.length;
    await js(`document.body.focus(); document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', bubbles: true, cancelable: true })); true`);
    if (gap) await sleep(gap);
    await js(`document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true })); true`);
    await sleep(1500);
    await settle();
    const moved = callsOf('move', mark).map((c) => c.params.uids.slice().sort((a, b) => a - b).join(','));
    check(`${label}: vai para a Lixeira a linha selecionada (14), não a conversa aberta (como na 1.5.1)`, moved.length === 1 && moved[0] === '14', moved);
  }
  for (const k of ['j', 'ArrowDown']) {
    await fresh(convModel());
    const r = await js(`(() => { const b = document.querySelector('#folders button.folder[data-path="INBOX"]'); const q = b.getBoundingClientRect(); return { x: Math.round(q.left + q.width / 2), y: Math.round(q.top + q.height / 2) }; })()`);
    win.webContents.sendInputEvent({ type: 'mouseDown', x: r.x, y: r.y, button: 'left', clickCount: 1 });
    win.webContents.sendInputEvent({ type: 'mouseUp', x: r.x, y: r.y, button: 'left', clickCount: 1 });
    await sleep(300);
    await settle();
    await js(`(() => { const t = document.activeElement || document.body; t.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(k)}, bubbles: true, cancelable: true })); return true; })()`);
    await sleep(600);
    await settle();
    const st = await smoke();
    const mark = calls.length;
    await js(`(() => { const t = document.querySelector('#folders button.folder[data-path="INBOX"]'); t.focus(); t.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true })); return true; })()`);
    await sleep(400);
    check(`clicar na Entrada e ${k}: abre a 1ª da lista (como na 1.5.1); Delete com o foco na pasta continua sem agir`, st.openUid === 17 && !callsOf('move', mark).length, { openUid: st.openUid });
  }
}

async function scenario54() {
  console.log('== 54. conversa: o cabeçalho da aberta fica à vista quando as outras chegam; filtros todos à vista');
  win.setSize(1180, 760);
  try {
    const m = convModel();
    await fresh(m);
    await click('#list .msg[data-uids]');
    await settle();
    await sleep(1200);
    await settle();
    const r = await js(`(() => {
      const sc = document.querySelector('.reader-scroll.conv');
      const op = document.querySelector('.conv-open');
      if (!sc || !op) return null;
      const s = sc.getBoundingClientRect();
      const meta = (op.querySelector('.meta') || op).getBoundingClientRect();
      return { before: document.querySelectorAll('#conv-before .conv-row, #conv-before [data-uid]').length, scrollTop: sc.scrollTop, metaTop: Math.round(meta.top - s.top), metaBottom: Math.round(meta.bottom - s.top), area: sc.clientHeight };
    })()`);
    check('blocos chegando por cima da aberta: o cabeçalho dela (quem, data) continua dentro da área à vista', !!r && r.before >= 2 && r.metaTop >= -1 && r.metaBottom <= r.area + 1, r);
  } finally {
    win.setSize(1100, 700);
  }
  for (const [w, h] of [[1100, 700], [1920, 1000]]) {
    win.setSize(w, h);
    await fresh(folderModel());
    await sleep(300);
    const r = await js(`(() => {
      const bar = document.getElementById('filter-bar');
      const br = bar.getBoundingClientRect();
      const chips = Array.from(bar.querySelectorAll('button')).filter((b) => !b.hidden && b.offsetParent).map((b) => { const q = b.getBoundingClientRect(); return { text: b.textContent.trim(), fully: q.left >= br.left - 1 && q.right <= br.right + 1 && q.top >= br.top - 1 && q.bottom <= br.bottom + 1 }; });
      return { scroll: bar.scrollWidth, client: bar.clientWidth, chips };
    })()`);
    check(`barra de filtros a ${w} px: todos os chips à vista (Contato e Período também), sem rolagem lateral`, r.scroll <= r.client + 1 && r.chips.length >= 6 && r.chips.every((c) => c.fully) && r.chips.some((c) => c.text.startsWith('Contato')) && r.chips.some((c) => c.text.startsWith('Período')), r);
  }
  win.setSize(1100, 700);
}

async function scenario55() {
  console.log('== 55. Gmail: "Importante" é do sistema; nota das etiquetas; contagem com o menu aberto; textos');
  const m = folderModel();
  m.folders = m.folders.map((f) => (f.path === '[Gmail]/Importante' ? { ...f, system: true, unseen: 2 } : f));
  m.identity = { email: 'eu@gmail.com' };
  await fresh(m);
  await rowMore('[Gmail]/Importante');
  await sleep(200);
  const items = await js(`Array.from(document.querySelectorAll('.popmenu-item .lbl'), (n) => n.textContent)`);
  const countOpacity = await js(`(() => { const b = Array.from(document.querySelectorAll('#folders button.folder')).find((n) => n.dataset.path === '[Gmail]/Importante'); const c = b && b.querySelector('.count'); return c ? getComputedStyle(c).opacity : null; })()`);
  check('"Importante" (do sistema): o menu só tem "Marcar todas como lidas"; com o menu aberto a contagem não fica por baixo do "…"', JSON.stringify(items) === JSON.stringify(['Marcar todas como lidas']) && countOpacity === '0', { items, countOpacity });
  await key('Escape');
  await sleep(150);
  await click('#folders .folder-add');
  await sleep(300);
  const opts = await js(`Array.from(document.querySelectorAll('#modal-root select option'), (o) => o.value)`);
  check('"Nova pasta" → "Dentro de": sem "Importante" nem o "[Gmail]" que a guarda', !opts.includes('[Gmail]/Importante') && !opts.includes('[Gmail]') && opts.includes('Big'), opts);
  await js(`closeModal(false); true`);
  // Etiquetas: na conta do Gmail, a nota; fora dele, não
  await js(`tagsModal(); true`);
  await sleep(300);
  const note = await js(`(document.getElementById('tags-gmail-note') || {}).textContent || ''`);
  await js(`closeModal(false); true`);
  await fresh(convModel());
  await js(`tagsModal(); true`);
  await sleep(300);
  const noNote = await js(`!document.getElementById('tags-gmail-note')`);
  await js(`closeModal(false); true`);
  check('Gerenciar etiquetas numa conta do Gmail diz que elas não aparecem no Gmail e onde estão os marcadores; fora do Gmail, não', note === 'As etiquetas do Palette não aparecem no site nem no app do Gmail. Os marcadores do Gmail estão em Pastas.' && noNote, { note, noNote });
  // Enviar mais tarde: o rótulo das sugestões inteiro; o mês do calendário com "de" minúsculo
  const store = schedFake([]);
  await fresh(schedModel(store));
  await js(`openCompose({ mode: 'new', to: 'ana@exemplo.test', subject: 'Oi', text: 'x' }); true`);
  await sleep(200);
  await click('#compose-later');
  await sleep(300);
  const presets = await js(`Array.from(document.querySelectorAll('.sched-preset .lbl'), (n) => ({ text: n.textContent, cut: n.scrollWidth > n.clientWidth + 1 }))`);
  await click('#sched-custom-btn');
  await sleep(300);
  const month = await js(`(document.querySelector('.sched-month') || {}).textContent || ''`);
  check('sugestões do agendar sem o rótulo cortado; mês do calendário "Dezembro de 2026" (só a 1ª maiúscula)', presets.length >= 2 && presets.every((p) => !p.cut) && /^\p{Lu}\p{Ll}+ de \d{4}$/u.test(month), { presets, month });
  await js(`closeModal(null); state.compose = null; composeEl().hidden = true; true`);
}

async function scenario56() {
  console.log('== 56. editor de um agendado com a assinatura rica de quando foi agendado e a conta já em "Só texto"');
  const store = schedFake([{ id: 'jsig', message: { to: [{ name: 'Ana', address: 'ana@exemplo.test' }], cc: [], bcc: [], subject: 'Com imagem', text: 'Olá\n\n-- \nAna Souza' } }]);
  const edit = store.handlers.scheduledAction;
  store.handlers.scheduledAction = (p) => {
    const r = edit(p);
    if (r.ok && (p.action === 'edit' || p.action === 'cancel')) r.value = { ...r.value, sigRev: 'r-antiga', sigBlock: '-- \nAna Souza' };
    return r;
  };
  await fresh(schedModel(store, { identity: { scheduled: store.summary(), scheduleMinMs: 2 * MIN, displayName: 'Eu', signature: 'Ana Souza', sig: null, sigBlock: '-- \nAna Souza' } }));
  await js(`openJob('jsig', 'edit'); true`);
  await sleep(500);
  let s = await smoke();
  const band = await js(`(() => { const b = document.getElementById('compose-sig'); return { hidden: b.hidden, state: b.dataset.state, text: (b.querySelector('.sig-text') || {}).textContent || '', button: (document.getElementById('compose-sig-text') || {}).textContent || '' }; })()`);
  check('a faixa diz que vai com a assinatura de quando foi agendado e oferece "Usar só o texto"', !band.hidden && band.state === 'snapshot' && band.text.startsWith('Vai com a assinatura de quando foi agendada') && band.button === 'Usar só o texto' && s.composeSigRev === 'r-antiga', { band, rev: s.composeSigRev });
  await click('#compose-sig-text');
  await sleep(300);
  s = await smoke();
  const after = await js(`({ hidden: document.getElementById('compose-sig').hidden, body: document.getElementById('c-body').value })`);
  check('"Usar só o texto": sem a versão rica (o agendado vai só com o texto) e a faixa some; o texto fica com a assinatura uma vez', s.composeSigRev === null && after.hidden && countSig(after.body) === 1 && after.body.endsWith('-- \nAna Souza'), { rev: s.composeSigRev, after });
  await js(`state.compose = null; composeEl().hidden = true; true`);
}

async function scenario57() {
  console.log('== 57. modelos: depois do pulo do último campo para o Para, o Shift+Tab volta para onde a pessoa estava');
  const store = templatesFake([{ id: 't9', name: 'Mensal', subject: 'Fatura de [mês] — [empresa]', body: 'Olá [nome],\n\nsegue a fatura de [mês].\n\nAbraço' }]);
  const shiftTab = async () => {
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Tab', modifiers: ['shift'] });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Tab', modifiers: ['shift'] });
    await sleep(250);
    return js(`(() => { const a = document.activeElement; return { active: a ? a.id || a.className || a.tagName : null, start: a && typeof a.selectionStart === 'number' ? a.selectionStart : null, end: a && typeof a.selectionEnd === 'number' ? a.selectionEnd : null }; })()`);
  };
  const fill = async () => {
    await js(`openCompose({ mode: 'new' }); true`);
    await sleep(300);
    await js(`useTemplate('t9'); true`);
    await sleep(400);
    await typeText('março');
    await tab();
    await typeText('ACME');
    await tab();
    await typeText('Ana');
    await sleep(250);
    return js(`(() => { const b = document.getElementById('c-body'); return { start: b.selectionStart, end: b.selectionEnd }; })()`);
  };
  await fresh(sigModel({ handlers: store.handlers }));
  const at = await fill();
  const t = await tab();
  const onTo = (await tplState()).active;
  const back = await shiftTab();
  check('Shift+Tab (do teclado) logo depois do pulo ao Para: volta ao texto, com o cursor onde estava (não vai ao "Fechar" do editor)', t.prevented && onTo === 'c-to' && back.active === 'c-body' && back.start === at.start && back.end === at.end, { onTo, at, back });
  const again = await tab(true);
  const spent = await js(`!!state.compose && state.compose.fieldsBack == null`);
  check('no texto de novo, o Shift+Tab é o normal (a volta vale uma vez só)', !again.prevented && spent, { again, spent });
  await js(`state.compose = null; composeEl().hidden = true; true`);
  // Digitou no Para depois do pulo: o Shift+Tab é o normal (não volta ao texto)
  await fresh(sigModel({ handlers: store.handlers }));
  await fill();
  await tab();
  await typeText('ana');
  const typed = await tab(true);
  const where = (await tplState()).active;
  check('digitou no Para depois do pulo: o Shift+Tab é o normal (não é impedido, o foco não volta ao texto)', !typed.prevented && where !== 'c-body', { typed, where });
  await js(`state.compose = null; composeEl().hidden = true; true`);
}

async function scenario58() {
  console.log('== 58. "Usar só o texto" no editor de um agendado: o texto da assinatura de quando foi agendado fica');
  for (const [label, signature, sigBlock] of [['conta em "Só texto" sem texto de assinatura', '', ''], ['conta com outro texto de assinatura', 'Ana Souza\nTel. novo', '-- \nAna Souza\nTel. novo']]) {
    const store = schedFake([{ id: 'jsig', message: { to: [{ name: 'Ana', address: 'ana@exemplo.test' }], cc: [], bcc: [], subject: 'Com imagem', text: 'Olá\n\n-- \nAna Souza' } }]);
    const edit = store.handlers.scheduledAction;
    store.handlers.scheduledAction = (p) => {
      const r = edit(p);
      if (r.ok && (p.action === 'edit' || p.action === 'cancel')) r.value = { ...r.value, sigRev: 'r-antiga', sigBlock: '-- \nAna Souza' };
      return r;
    };
    await fresh(schedModel(store, { identity: { scheduled: store.summary(), scheduleMinMs: 2 * MIN, displayName: 'Eu', signature, sig: null, sigBlock } }));
    await js(`openJob('jsig', 'edit'); true`);
    await sleep(500);
    const band = await js(`(() => { const b = document.getElementById('compose-sig'); return { hidden: b.hidden, state: b.dataset.state }; })()`);
    await click('#compose-sig-text');
    await sleep(300);
    const s = await smoke();
    const after = await js(`({ hidden: document.getElementById('compose-sig').hidden, body: document.getElementById('c-body').value })`);
    check(`${label}: "Usar só o texto" tira só a parte rica (sigRev null, a faixa some) e o texto fica "Olá … -- Ana Souza"`, band.state === 'snapshot' && s.composeSigRev === null && after.hidden && after.body === 'Olá\n\n-- \nAna Souza', { band, rev: s.composeSigRev, after });
    await js(`state.compose = null; composeEl().hidden = true; true`);
  }
}

async function scenario59() {
  console.log('== 59. modal gravado não segura o aviso nem o "Desfazer"; o "Desfazer" recusado volta no aviso');
  // Modelo salvo (de volta à lista): nada por salvar — o aviso de e-mail novo fecha o modal (como na 1.5.1)
  let tpl = templatesFake([]);
  await fresh(schedModel(schedFake([]), { handlers: { ...tpl.handlers } }));
  await js(`templatesModal(); true`);
  await sleep(400);
  await click('#template-new');
  await sleep(200);
  await setValue('#tpl-edit-name', 'Aviso');
  await setValue('#tpl-edit-body', 'Texto do aviso');
  await click('#tpl-edit-save');
  await settle(400);
  const listShown = await js(`!!document.getElementById('template-new')`);
  send('open', { folder: 'INBOX', uid: 3 });
  await sleep(600);
  await settle();
  let s = await smoke();
  check('modelo salvo e de volta à lista: o aviso de e-mail novo fecha o modal e abre a mensagem', listShown && s.modal === null && s.openUid === 3, { listShown, modal: s.modal, openUid: s.openUid });
  await js(`closeModal(false); true`);
  // Etiquetas: criada (gravada na hora) = nada por salvar; com um nome digitado e não criado, fica
  for (const typedOnly of [false, true]) {
    await fresh({ folders: FOLDERS, data: { INBOX: INBOX() }, tags: [TAGS5[0]] });
    await click('#tags-section .tags-manage');
    await sleep(300);
    const i0 = ipc.length;
    await setValue('#tag-new-name', typedOnly ? 'Pendente' : 'Clientes');
    if (!typedOnly) {
      await click('#tag-create');
      for (const end = Date.now() + 3000; Date.now() < end; await sleep(50)) if (ipcOf('update-tags', i0).length >= 1 && (await js(`document.querySelectorAll('.tag-row .tag-name').length`)) >= 2 && (await js(`document.getElementById('tag-new-name').value`)) === '') break;
      await settle(200);
    }
    send('open', { folder: 'INBOX', uid: 3 });
    await sleep(600);
    await settle();
    s = await smoke();
    if (!typedOnly) check('etiqueta criada (gravada na hora): o aviso de e-mail novo fecha o modal', s.modal === null && s.openUid === 3, { modal: s.modal, openUid: s.openUid });
    else check('... com um nome digitado e não criado: o modal fica (a mensagem abre atrás)', s.modal === 'tags' && s.openUid === 3 && (await js(`document.getElementById('tag-new-name').value`)) === 'Pendente', { modal: s.modal, openUid: s.openUid });
    await js(`closeModal(false); true`);
  }
  // "Desfazer" recusado (modal com o nome mudado): o aviso traz o "Desfazer" de novo; fechado o modal, ele cancela
  const store = schedFake([]);
  await fresh(schedModel(store));
  await js(`openCompose({ mode: 'new', to: 'ana@exemplo.test', subject: 'Oi', text: 'x' }); true`);
  await sleep(200);
  await click('#compose-later');
  await sleep(300);
  await click('#sched-ok');
  await settle(300);
  await click('#identity-btn');
  await sleep(400);
  await setValue('#identity-name', 'Outro nome');
  const c0 = calls.length;
  await click('#toasts .toast:not(.leaving) .toast-action');
  await settle(300);
  const refused = await js(`(() => { const t = Array.from(document.querySelectorAll('#toasts .toast:not(.leaving)')).pop(); return t ? { text: t.querySelector('.toast-text').textContent, action: (t.querySelector('.toast-action') || {}).textContent || null } : null; })()`);
  await js(`closeModal(false); true`);
  await sleep(150);
  const again = await click('#toasts .toast:not(.leaving) .toast-action');
  await settle(400);
  s = await smoke();
  const acts = callsOf('scheduledAction', c0).map((c) => c.params.action);
  check('"Desfazer" com o modal mexido: o aviso "Feche esta janela antes…" traz o "Desfazer"; fechado o modal, ele cancela e abre o editor', !!refused && refused.text.startsWith('Feche esta janela antes') && refused.action === 'Desfazer' && again && acts.join(',') === 'cancel' && s.composeOpen && s.modal === null, { refused, acts, composeOpen: s.composeOpen });
  await js(`state.compose = null; composeEl().hidden = true; true`);
}

async function scenario60() {
  console.log('== 60. teclado: j e V com a conversa aberta (a linha selecionada); clicar na pasta e j leva o foco à lista');
  await fresh(convModel());
  await js(`(() => { document.querySelector('#list .msg[data-uids]').click(); return true; })()`);
  await settle();
  await sleep(600);
  await settle();
  await js(`document.body.focus(); document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', bubbles: true, cancelable: true })); document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'v', bubbles: true, cancelable: true })); true`);
  await sleep(400);
  const title = await js(`(document.querySelector('#modal-root h2') || {}).textContent || null`);
  check('j e V em seguida: o seletor é o "Mover para…" da linha selecionada (não "Mover conversa para…")', title === 'Mover para…', { title });
  await js(`closeModal(null); true`);
  // Clique real na Entrada, j e Delete no elemento com o foco (como o teclado manda)
  await fresh(convModel());
  const r = await js(`(() => { const b = document.querySelector('#folders button.folder[data-path="INBOX"]'); const q = b.getBoundingClientRect(); return { x: Math.round(q.left + q.width / 2), y: Math.round(q.top + q.height / 2) }; })()`);
  win.webContents.sendInputEvent({ type: 'mouseDown', x: r.x, y: r.y, button: 'left', clickCount: 1 });
  win.webContents.sendInputEvent({ type: 'mouseUp', x: r.x, y: r.y, button: 'left', clickCount: 1 });
  await sleep(300);
  await settle();
  await js(`(() => { const t = document.activeElement || document.body; t.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', bubbles: true, cancelable: true })); return true; })()`);
  await sleep(600);
  await settle();
  const focus = await js(`(() => { const a = document.activeElement; return a ? (a.closest('#folders') ? 'pasta' : a.id || a.className) : null; })()`);
  const mark = calls.length;
  await js(`(() => { const t = document.activeElement || document.body; t.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true })); return true; })()`);
  await sleep(800);
  await settle();
  const moved = callsOf('move', mark).map((c) => c.params.uids.join(','));
  check('clicar na Entrada e j: o foco vai para a lista; o Delete em seguida (no elemento com o foco) apaga a aberta (17), como na 1.5.1', focus === 'list' && moved.length === 1 && moved[0] === '17', { focus, moved });
}

async function scenario61() {
  console.log('== 61. aviso de agendado clicado com um modal aberto: o mexido fica (Agendados abre atrás), o intocado fecha');
  for (const typed of [true, false]) {
    const tpl = templatesFake([]);
    const store = schedFake([{ id: 'n1', state: 'failed', lastError: { code: 'offline', message: 'Sem conexão.' } }]);
    await fresh(schedModel(store, { handlers: { ...store.handlers, ...tpl.handlers } }));
    await js(`templatesModal(); true`);
    await sleep(400);
    await click('#template-new');
    await sleep(200);
    if (typed) await setValue('#tpl-edit-name', 'Cobrança mensal');
    send('open', { view: 'scheduled', id: 'n1' });
    await sleep(700);
    await settle();
    const s = await smoke();
    const name = await js(`(document.getElementById('tpl-edit-name') || {}).value || ''`);
    const inSched = s.view && s.view.kind === 'scheduled';
    if (typed) check('aviso de agendado com o modelo digitado: o modal e o texto ficam; Agendados abre atrás', s.modal === 'templates' && name === 'Cobrança mensal' && inSched, { modal: s.modal, name, view: s.view });
    else check('... sem nada digitado: o modal fecha e Agendados abre', s.modal === null && inSched, { modal: s.modal, view: s.view });
    await js(`closeModal(false); true`);
  }
}

async function scenario62() {
  console.log('== 62. agendado que esperou por outra versão do Palette (held version) no leitor de Agendados');
  const store = schedFake([{ id: 'v1', state: 'held', heldReason: 'version', sendAt: Date.now() - 5 * 3600 * 1000 }]);
  await fresh(schedModel(store));
  await click('#folders .sched-row .folder');
  await settle(300);
  await click('#list .msg[data-job="v1"]');
  await settle(300);
  const r = await js(`(() => ({ chip: (document.querySelector('#reader .sched-status') || {}).textContent || '', at: (document.querySelector('#reader .sched-at') || {}).textContent || '', text: (document.getElementById('reader') || {}).textContent || '', row: (document.querySelector('#list .msg[data-job="v1"]') || {}).textContent || '' }))()`);
  check('held version: chip "Atrasado — aguardando você", "Estava agendado para…" e o motivo (outra versão do Palette)', r.chip === 'Atrasado — aguardando você' && r.at.startsWith('Estava agendado para') && r.text.includes('outra versão do Palette'), { chip: r.chip, at: r.at });
}

async function main() {
  win = new BrowserWindow({ show: false, width: 1100, height: 700, webPreferences: { preload: path.join(ROOT, 'src/preload/mail.js'), contextIsolation: true, sandbox: true } });
  console.log(`== tela de: ${ROOT}`);
  // MAIL_SCREEN_ONLY=22,24 roda só esses cenários (depuração)
  const only = (process.env.MAIL_SCREEN_ONLY || '').split(',').filter(Boolean);
  for (const scenario of [scenario1, scenario2, scenario3, scenario4, scenario5, scenario6, scenario7, scenario8, scenario9, scenario10, scenario11, scenario12, scenario13, scenario14, scenario15, scenario16, scenario17, scenario18, scenario19, scenario20, scenario21, scenario22, scenario23, scenario24, scenario25, scenario26, scenario27, scenario28, scenario29, scenario30, scenario31, scenario32, scenario33, scenario34, scenario35, scenario36, scenario37, scenario38, scenario39, scenario40, scenario41, scenario42, scenario43, scenario44, scenario45, scenario46, scenario47, scenario48, scenario49, scenario50, scenario51, scenario52, scenario53, scenario54, scenario55, scenario56, scenario57, scenario58, scenario59, scenario60, scenario61, scenario62]) {
    if (only.length && !only.includes(scenario.name.replace('scenario', ''))) continue;
    // Uma conferência que quebra (botão que não existe numa versão antiga…) não impede as outras
    try {
      await scenario();
    } catch (err) {
      check(`${scenario.name}: o cenário parou`, false, String((err && err.message) || err).slice(0, 200));
    }
  }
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
  if (failures.length || crashed) console.log(`\nFALHOU: ${failures.length} falha(s) em ${secs} s${failures.length ? `: ${failures.join('; ')}` : ''}`);
  else console.log(`\nOK: 0 falha(s) em ${secs} s`);
  app.exit(failures.length || crashed ? 1 : 0);
});
