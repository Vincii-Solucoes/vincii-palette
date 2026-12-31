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
// 1.7:
//  63. Guardião do corpo: 10 mensagens abertas em sequência (open de 300 ms, como o servidor) ficam no mesmo processo
//      (osProcessId dos frames pelo framesInSubtree) e os renderers não passam de base + 2; o guardião é um iframe
//      escondido no body (fora do #reader) com o sandbox do corpo e CSP default-src 'none', o mesmo nó do começo ao
//      fim; o closeReader o tira e o processo do corpo some.
//  64. Painel de pastas recolhível: o ≡ à vista em 1180 px ("Recolher pastas (⌘B)", aria-controls); o clique recolhe
//      (animado; o painel sai do Tab, o leitor alarga) e grava só { on } pelo setFoldersCollapsed; o 'prefs' de outra
//      tela desfaz sem animação; ⌘B (darwin) e Ctrl+B (linux, também na busca e com teclado não latino) trocam; ⌘B no
//      painel leva o foco à lista; não agem ⌃B no Mac, ⌘⇧B, ⌘⌥B, tecla segurada, ⌘X do Dvorak, ⌘B com modal ou menu;
//      no editor ⌘⇧M, ⌘⇧Enter e ⌘Enter continuam; recolhido no mail:info abre recolhido sem a classe de animação.
//  65. Gaveta do painel recolhido: o ≡ abre com o foco na pasta aberta; escolher fecha e leva o foco à lista; Esc
//      devolve ao ≡; o foco saindo para a lista ou o topo fecha; o "…" e o modal de pasta não; j fecha e anda;
//      etiqueta filtra e fecha; o pontinho (teal com a Entrada não lida, âmbar com agendado; nada ao lado); "Fixar ao
//      lado" e ⌘B com a gaveta aberta fixam na hora.
//  66. Segurar o arrasto sobre o ≡ 600 ms abre a gaveta (só o arrasto desta tela; o foco fica), soltar numa pasta move e
//      fecha, o dragend fecha; 860 px (gaveta, foco, arrasto), 640 px (dragstart cancelado); 860 → 1180 px com a gaveta
//      aberta e o painel ao lado tira a gaveta e o fundo escuro (recolhido, ela fica).
//  67. Esvaziar a Lixeira e o Spam: o botão "Esvaziar" (1º do cabeçalho, rótulo "… apaga tudo para sempre") só na
//      Lixeira e no Spam com mensagens (nem na Entrada, nem nos "Resultados", nem vazio) e o item do menu da pasta; o
//      plano antes, a confirmação com a contagem dele (Cancelar primeiro; a nota das subpastas); Cancelar não manda
//      nada; durante: lista "Esvaziando a Lixeira… X de Y apagadas" (role=status), leitor fechado, sem página nem linhas
//      de volta no changed, o Esvaziar ocupado e com o foco; as fatias com o escopo do plano; o fim com "… · 1 que
//      chegou depois ficou" e a lista recarregada; Spam com os textos dele.
//  68. Esvaziar: plano 0 ("já está vazio"), canDelete false, erro no meio (aviso fixo com o progresso e "Continuar", que
//      segue o mesmo escopo sem perguntar), canceled sem Continuar, editor encaminhando da Lixeira, modal aberto quando o
//      plano chega (fica), trocar de pasta durante (continua; o outro Esvaziar espera; a Lixeira abre com o progresso).
//  69. "Desfazer" em todo mover (o modelo devolve o mapa por padrão; moveMap: false = sem UIDPLUS): arquivar uma
//      mensagem mostra "Arquivada" com "Desfazer" (8 s); o clique e o ⌘Z/Ctrl+Z mandam o move de volta (as UIDs do
//      mapa, to { folder: origem }, a uidValidity do destino) e "Mensagem de volta a “Entrada”", com a lista da origem
//      recarregada; conversa ("Conversa arquivada" → "Conversa de volta a “Entrada”"); mover para uma pasta (V); sem
//      mapa, sem botão e o ⌘Z não faz nada; o ⌘Z depois de o aviso sair (tempo) não faz nada; quatro arquivar seguidos:
//      o 1º perde o "Desfazer", o ⌘Z desfaz o 4º e depois o 3º; stale mostra o texto do motor, mapa vazio "Nada para
//      desfazer…" e outro erro "Não foi possível desfazer: …"; o ⌘Z não age num campo de texto, com Shift, com menu
//      aberto, com ⌃Z no Mac, nem com ⌘Z no Linux (lá é Ctrl+Z).
// Seleção múltipla (1.7; model.info.platform escolhe Mac ou Win/Linux; o move/open contam no calls[]):
//  70. Gestos de verdade (sendInputEvent com Shift e ⌘ ou Ctrl) e sintéticos: Shift-clique faz a faixa a partir da
//      escolhida e estende sem desfazer (base ∪ faixa da âncora); ⌘/Ctrl-clique alterna; a caixa só no modo, por cima do
//      avatar (fora dele o avatar abre); x e Espaço alternam o cursor; j só anda; Shift+↑/↓ e Shift+J estendem (e
//      cancelam a abertura que vinha); ⌘A/Ctrl+A = as carregadas; Esc limpa e o cursor fica; nenhum 'open' em nenhum
//      gesto; aria-multiselectable, aria-selected, aria-activedescendant e o #sel-status.
//  71. Mac × Win/Linux: no Mac o click com Ctrl não marca nem abre e o Ctrl-clique de verdade (o Blink faz dele o botão
//      direito) abre o menu da linha; ⌃A no Mac e Super+A no Linux não agem; Ctrl-clique no Linux marca sem menu e o
//      clique com Super abre; ⌘A fica com o campo de busca, o editor e o menu aberto; os textos de teclas de cada um.
//  72. Painel: "2 conversas selecionadas", "4 mensagens · 2 não lidas · 1 com estrela", as notas (conversas inteiras;
//      "Só as carregadas" com mais páginas), a barra (na E8a só "Limpar seleção"; desde a E8b com as ações em lote),
//      atualizado no lugar; o cabeçalho com
//      "em Entrada · 4 mensagens", a caixa (mista, marca todas, limpa) e o ×; o foco volta à lista; Esc; Enter abre o
//      cursor; a recarga tira a que sumiu ("1 saiu da seleção") e a UIDVALIDITY nova limpa; coluna única sem
//      body.reading; Agendados com aria-multiselectable="false", sem caixa e sem gestos. 72b (o resto, roda com o 72):
//      os botões Arquivar (E), Mover (V), Spam, Apagar, Lidas, Não lidas, Estrela, Etiquetas (L), lidas/não lidas
//      desligadas pela regra, a estrela apertada, Arquivar desligado no Arquivo ("Já está no arquivo"), "Não é spam" no
//      Spam (move para a Entrada), "Apagar de vez" na Lixeira e Etiquetas desligadas com canTag false.
// Os lotes (73–78, 81) usam o batchModel: um servidor de mentira que move de verdade (UIDs novas no destino), guarda
// lidas/estrela/etiquetas, responde thread pelo threadId, conta pedidos em voo e recusa o n-ésimo pedido.
//  73. Teclas no modo: Delete/Backspace/E/V/U/S/L com as UIDs das marcadas (regras do U e do S), r/a/f/[/] só avisam
//      (um aviso), foco nas pastas não age e j leva à lista, Shift+U limpa a seleção.
//  74. Conversas: thread só das linhas de 2+, um de cada vez, "Preparando 2 conversas… N de 2", a estrela na mais
//      nova sem thread, thread que falha = as carregadas + um aviso, capped (as 100 mais novas), a que chega no meio do
//      lote vai junto e o Desfazer a traz (marcada).
//  75. 450 marcadas: 3 move de 200/200/50 em sequência, progresso "Arquivando 450 mensagens… N de 450", nenhum list
//      da pasta durante o lote (nem com "changed") e um depois, "450 mensagens arquivadas" com Desfazer.
//  76. 2º pedaço falha: "Arquivadas 200 de 450 mensagens. As outras ficaram na pasta: …" com Desfazer das 200, o 3º não
//      vai, as 250 voltam marcadas; com um clique durante o lote voltam sem marcar; marcar com falha no meio volta só o
//      que não foi.
//  77. Desfazer do lote em pedaços (batchChunk do mail:info), as que voltam ficam marcadas, ⌘Z, stale; lidas e estrela
//      só nas que mudaram (também a que só o thread conhecia); batchChunk que não é inteiro de 1 a 500 é ignorado.
//  78. "changed" durante um lote só recarrega no fim; a conversa marcada que ganha uma (u:15 → u:17) continua marcada;
//      UIDVALIDITY nova limpa; carregar mais não marca e ⌘A de novo marca.
//  81. Apagar de vez em lote na Lixeira: a pergunta com a contagem real (as conversas resolvidas antes), começa no
//      Cancelar, Cancelar não manda nada, pedaços sem Desfazer, Esvaziar recusado durante o lote, falha no meio.
//  79. Arrastar a seleção: o dataTransfer só com { token, kind: 'selection' }, a pílula "3 mensagens"/"2 conversas"
//      (sai no tique seguinte), o drop move as do instantâneo em lote; a linha fora da seleção vai sozinha (1.6.0);
//      marca velha, token de outro arrasto, kind forjado e UIDs no dataTransfer não contam; coluna única sem arrastar.
//  80. Menus: "Selecionar" no fim do menu da linha (o 1º item igual; título ⌘/Ctrl+clique; entra com a escolhida),
//      botão direito fora da seleção age só na linha (.menu-target; cursor e seleção ficam), "Ações das selecionadas"
//      com as etiquetas mistas (traço; escolher põe em todas, o menu fica), "Tirar da seleção", Shift+F10 na marcada e
//      na de fora, Arquivar do menu; coluna única: Arquivar/Apagar/Mover/"Mais ações" no cabeçalho.
//  82. Agendados sem seleção (guarda: passa antes da E8c): a seleção da pasta some, sem caixa, Shift/⌘/Ctrl-clique
//      abrem, x/Espaço/⌘A/Shift+↓ não marcam, sem menu da linha nem arrastar, Delete pergunta como na 1.6.0.
//  83. Desempenho: 5000 carregadas → alternar, faixa de 5000, markSelection, ⌘A e Esc abaixo de 50 ms (o evento mais o
//      estilo e o layout forçados), com as de cima desenhadas e as de baixo puladas (content-visibility).
// A caixa e a contagem (1.7, revisão W2: seg-2, motor-1, tela-2):
//  90. Apagar de vez: o lote (⌘A + Delete na Lixeira) e uma mensagem levam a uidValidity e a caixa da lista; UIDVALIDITY
//      nova (Lixeira recriada) e a caixa de outra conta = stale "Nada foi apagado. …", nada sai e a lista recarrega.
//  91. Evento 'account' com outra caixa: o aviso com "Desfazer" sai (o ⌘Z não manda nada; a mesma caixa não mexe), o
//      aviso fixo do esvaziar perde o "Continuar", o esvaziar em curso para depois da fatia (sem "Continuar") e o plano
//      pedido antes e confirmado depois não roda.
//  92. Contagem do esvaziar: a fatia que caiu com deleted 1000 = "3.000 de 5.000" e o Continuar fecha em 5.000; sem o
//      deleted, o Continuar acerta pelo escopo (expect − remaining); o "Desfazer" (Lixeira → Entrada) no meio não conta.
// A tela (1.7, revisão W2: tela-1, sel-1, sel-2, sel-3, tela-3, tela-4, testes-1):
//  93. O "Continuar" do esvaziar confere o que o Esvaziar confere: lote da seleção na pasta ("Espere a ação nas
//      selecionadas terminar."), outro esvaziamento ("Espere terminar de esvaziar o Spam.") e o editor encaminhando da
//      Lixeira; barrado, nenhuma fatia e o aviso fixo volta com o mesmo "Continuar" (depois termina, sem contar as que o
//      lote tirou). O aviso do lote de mover conta pelo mapa: vazio = "Nada foi movido…", parcial = as que saíram; sem
//      UIDPLUS, como antes.
//  94. Desfazer de lote de mais de 100 (150 de 200 carregadas; ⌘A nas 200; a falha no 2º pedaço de 450): as que voltam
//      aparecem todas na lista, marcadas, e rolando a lista = o servidor; 250 novas com 50 carregadas: a recarga pede a
//      página seguinte e, sem encostar, recomeça sem buraco.
//  95. Seleção ligada antes de rolar (o mapa UID → resumo acompanha o "carregar mais"): painel "2 mensagens · 1 não lida",
//      Lidas e "Marcar como lidas" ligados, U marca como lidas, "Com estrela" e S tira das duas.
//  96. Apagar de vez em lote com o thread lento: o 2º Delete avisa e não pergunta de novo (um deleteForever, nenhum aviso
//      falso); Esc ou um gesto novo durante o "Preparando…" = sem pergunta; o Delete seguinte pergunta pela seleção nova.
//  97. Desfazer de um mover feito nos Resultados da busca: a busca é refeita e a mensagem (UID nova) volta à lista.
//  98. Largura CSS entre 900 e 901 px (setZoomLevel 0.5, como o ⌘=): o painel recolhido continua gaveta e o ≡ a mostra.
//  99. Seleção × esvaziar (decisions §1.1 itens 11 e 12): a seleção sai ao começar; a lista só com o progresso (nada a
//      clicar); Shift+↓, x e ⌘A avisam e não marcam; com linhas marcadas à mão, E e Delete avisam e não mandam move nem
//      deleteForever.
// 1.7, revisão W3 (w4-caixa: delta-motor-1 e delta-tela-3):
// 100. Apagar pasta preso à caixa: a execução leva { folder, expect, mode, subfolders, box } do plano; com o modal de
//      apagar aberto, a troca de caixa o fecha (aviso "Nada foi feito na pasta.") e nenhuma execução sai; plano pedido
//      antes da troca e chegado depois = "A conta mudou desde a confirmação." sem modal; os modais de renomear e a
//      pergunta do "Marcar todas como lidas" fecham sem renameFolder nem markFolderRead; plano sem caixa = nada.
// 101. A troca de caixa invalida a tela (sondas R3a/R3b do refutador): com a 7 aberta, o leitor fecha e o E não manda
//      move; com a 3 da Lixeira aberta e a recarga do online, o Delete não apaga de vez a 3 na caixa nova; a seleção
//      sai sem anunciar; a página da caixa de antes (o pedido saiu antes de o motor trocar) não entra e a volta ao
//      online traz a da caixa nova; o lote no meio (pedaços de 4) para depois do pedaço em curso.
// 102. UIDVALIDITY nova com o leitor aberto: a recarga fecha o leitor; o apagar de vez pelo leitor leva a UIDVALIDITY e
//      a caixa de quando a mensagem abriu (as do motor na resposta, senão as da lista de então), não as da lista de agora.
// 1.7, revisão W3 (w4-tela: delta-tela-1, 2, 4, 5 e 6): 92c/92d (o que outro aparelho tira da Lixeira entre as fatias
//      não conta como apagado; a fatia que caiu sem deleted conta só o que sumiu desde a última que respondeu), 93i (o
//      Continuar durante o "Verificando…" do Esvaziar da mesma pasta), 93j (o Esvaziar novo da mesma pasta, confirmado
//      ou com o plano 0, tira o "Continuar" do aviso velho), 94e (o changed na frente do Desfazer das 150: wantRows), e
// 103. "Carregar mais" durante a recarga com keep: ele espera a recarga e então pede a página seguinte — o cursor é o
//      dela (1.251), a página 1.301 é pedida uma vez e o rodapé conta a não entregue uma vez; com a recarga que recomeça
//      (300 novas) e o "carregar mais" lento, nenhum buraco (antes as 500…301 sumiam).
// 1.7, revisão do delta da W4 (w5-tela: delta-email-1 a 4; sondas RF1–RF4 do refutador):
// 104. Lidas/estrela em lote × troca de caixa: com a troca no 1º pedaço (pedaços de 4) e com um pedaço só no motor, o
//      aviso sai sem "Desfazer" (undo null) e nem o clique nem o ⌘Z mandam setFlags; o "Desfazer" que já estava na
//      tela, acionado depois da troca (corrida), diz "Não dá mais para desfazer…" e não manda nada; sem troca, funciona.
// 105. Editor de encaminhar/responder × troca de caixa: o chip "+ N anexos do original" sai, o aviso fixo aparece e o
//      Enviar e o Enviar mais tarde não levam forward nem replyTo (os anexos postos à mão vão); o editor de um agendado
//      (Editar) perde só o replyTo e manda os anexos dele; sem troca, forward e replyTo vão.
// 106. Renomear/criar pasta com o pedido no motor × troca de caixa: o modal fica até a resposta, nunca "Nada foi feito
//      na pasta." junto do resultado; o sucesso diz que a conta mudou no meio (sem piscar a pasta) e o erro vai no
//      aviso; sem pedido em voo, fecha com o aviso de sempre; sem troca, "Pasta “X” renomeada".
// 107. "Apagar de vez?" do lote × troca de caixa: a pergunta fecha com o aviso e nada é apagado; a caixa que muda
//      entre o fechar e o confirmar (corrida) = "A conta mudou desde a confirmação."; a troca enquanto resolve as
//      conversas = aviso, sem pergunta; nenhum deleteForever.
// 1.7, revisão do delta da W5 (w5-rev-1 e w5-rev-3; sondas RX1 e RX3 do refutador):
// 108. Encaminhar/Responder/Responder a todos com o "Descartar o rascunho atual?" aberto durante a troca de caixa: o
//      editor novo já nasce sem o original (sem o chip, com o aviso fixo) e o envio não leva forward nem replyTo; sem
//      troca, leva; Cancelar mantém o rascunho.
// 109. "Mover para…" → "Nova pasta…" × troca de caixa durante a recarga das pastas (a pasta já criada): nenhum move sai e
//      o aviso diz que a conta mudou; sem troca, cria e move.
// 1.7.1 (w6-tela-1):
// 110. Ação numa conversa inteira (E, U, V, Delete, L, menu da linha, arrastar, Apagar de vez na Lixeira) × troca de
//      caixa enquanto o motor procura a conversa (respondendo ou recusando): nenhum move, setFlags, setTags nem
//      deleteForever, sem pergunta e com um aviso só; o menu aberto na hora da troca fecha; sem troca, vão as três.
//      Também a seleção de várias conversas (para na que estava pedindo) e o arrasto em curso (o soltar não vale).
// 111. A única conversa da lista apagada, arquivada ou marcada como spam logo depois de abrir (antes dos 300 ms) vai
//      inteira, também com as mensagens que a lista não mostra.
// 1.8 (larguras e leitura ampliada):
// 112. Divisórias com o mouse de verdade (sendInputEvent): a lista e as pastas mudam ao vivo e gravam só ao soltar, só a
//      que mudou; um clique não fixa a largura; mínimos (160/220), máximos (320 e o leitor com 360); janela menor não
//      muda a guardada; dois cliques = padrão; Esc desiste; teclado (←/→, Shift, Home/End, Enter); prefs de outra tela
//      (também no meio do arrasto); valores estranhos no mail:info; recolhido, estreita e coluna única.
// 113. "Ampliar leitura": botão, T, Esc, ≡ e ⌘B; o corpo não recarrega; j anda e carrega mais com a lista escondida;
//      apagar abre a seguinte ampliada; buscar, filtrar, trocar de pasta, selecionar e apagar a última trazem a lista;
//      ⌘A não marca; erro ao abrir tem o botão; conversa.
// 114. A mesma com as pastas recolhidas (gaveta por cima, "Fixar ao lado", ⌘B), na janela estreita, na coluna única e em
//      Agendados.
// 115. A barra do leitor com 360 px e em todas as larguras até 1500 (mensagem, Lixeira, Spam, conversa, seleção,
//      agendado, incerto): nenhum botão cortado, os nomes só onde cabem.
// 116. Leitura ampliada com o foco no texto do e-mail (clique e tecla pelo CDP, no iframe): T, Esc, J e K chegam pelo
//      main (body-keys.js), uma vez só, e E/Delete não; Esc desiste do arrasto; o aviso "N e-mails novos" e o filtro de contato
//      repetido mostram a lista; estreitar, uma mensagem que não abre e alargar deixam o botão à vista.
// 117. Lista de 220 a 300 px: cabeçalho (Entrada, Lixeira, busca) e chips inteiros e clicáveis; pastas em 160 com
//      contadores grandes; gesto que não muda nada na tela não troca a guardada; recolher não faz a lista pular.
// 1.9 (arrastar arquivos do computador; Input.dispatchDragEvent do CDP com arquivos de verdade):
// 118. Editor aberto: a área em cima dele, soltar em qualquer lugar anexa (também minimizado, que volta, e num agendado
//      aberto); enviando = não aceita e diz para esperar; com um diálogo = nada; fechada ou trocada durante a leitura = não
//      anexa; mais de 50 = as que cabem e o aviso; o menu aberto fecha.
// 119. Sem editor: a mensagem nova com os arquivos e o foco no Para; soltar em cima do texto do e-mail aberto; pasta, sem
//      leitura e grande demais = aviso (sem abrir o editor se nada serve); sair ou desistir esconde a área; texto,
//      mensagem da lista e imagem do próprio e-mail não contam; imagem do navegador (sem caminho) vai em bytes.
// 120. O evento 'pointer' do main (as regras dele: pointer-test.js): com o ponteiro fora o corpo do e-mail não recebe o
//      mouse, o primeiro sinal do mouse devolve, a rolagem ou um "voltou" no meio do arrasto não, e na tela de toque só
//      vale com o Palette atrás.
// 121. O que muda enquanto os arquivos são lidos: outra mensagem aberta, um diálogo, dois arrastos seguidos.
// Imprime PASS/FAIL por conferência; código de saída ≠ 0 se alguma falhar. Leva cerca de 14 min.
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

// A caixa (1.7, revisão W2: boxKey do motor, 16 hex): vem no mail:info, nas páginas, no plano do esvaziar e no mover
const TEST_BOX = '5a1e0c2b9d8f7a6e';
const summary = (uid) => ({ uid, subject: `Mensagem ${uid}`, from: { name: 'Fulano', address: 'fulano@exemplo.test' }, to: [{ name: 'Eu', address: 'eu@exemplo.test' }], date: new Date(Date.UTC(2026, 0, 1) + uid * 60000).toISOString(), seen: true, flagged: false, answered: false, hasAttachments: false });

// Como o listPage do motor: a página vai de upper (a seq da última abaixo do cursor) até lower; o cursor seguinte é a
// UID em lower; as recusadas não vêm e contam em skipped
function listPage(f, folder, cursor, limit) {
  const v = f.v || '1';
  const total = f.uids.length;
  let upper = total;
  if (cursor) {
    const [cv, cu] = String(cursor).split('.');
    if (cv !== v) return { folder, total, unseen: 0, messages: [], nextCursor: null, skipped: 0, uidValidity: v, box: f.box || TEST_BOX };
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
  const page = { folder, total, unseen: 0, messages, nextCursor, skipped, uidValidity: v, box: f.box || TEST_BOX };
  if (f.cursorLost && nextCursor) {
    page.nextCursor = null;
    page.cursorLost = true;
  }
  return page;
}

// 1.7: foldersCollapsed (painel recolhido) e model.info (ex.: { platform: 'darwin' }) por cima; model.infoDelay atrasa a resposta
ipcMain.handle('mail:info', async () => {
  if (model && model.infoDelay) await sleep(model.infoDelay);
  return { platform: process.platform, email: 'eu@exemplo.test', name: 'Teste', color: '#00C9B1', displayName: 'Eu', signature: '', state: { state: 'online' }, tags: (model && model.tags) || [], contactsCount: (model && model.contactsCount) || 0, conversations: !(model && model.conversations === false), foldersCollapsed: !!(model && model.foldersCollapsed), box: TEST_BOX, ...((model && model.identity) || {}), ...((model && model.info) || {}) };
});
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
    if (method === 'move') {
      // 1.7: como o motor com UIDPLUS — o caminho do destino, a UIDVALIDITY dele e o mapa (UIDs novas lá, a partir de
      // 1000); model.moveMap = false imita o servidor sem UIDPLUS (sem mapa: o aviso fica sem "Desfazer")
      const to = typeof params.to === 'string' ? { archive: 'Archive', trash: 'Trash', junk: 'Junk', inbox: 'INBOX' }[params.to] || params.to : params.to && params.to.folder;
      if (model.moveMap === false) return { ok: true, value: { to, uidValidity: null, map: null, box: TEST_BOX } };
      model.nextMoveUid = model.nextMoveUid || 1000;
      return { ok: true, value: { to, uidValidity: '5', map: (params.uids || []).slice().sort((a, b) => a - b).map((u) => [u, model.nextMoveUid++]), box: TEST_BOX } };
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
// Arquivos arrastados (1.9): como o main, mas com o caminho no lugar do token (o teste confere quem chegou)
ipcMain.handle('mail:drop-files', async (_e, list, opts) => {
  ipc.push({ channel: 'drop-files', value: { list: list.map((i) => (i.bytes ? { name: i.name, bytes: i.bytes.byteLength } : i)), opts } });
  if (model.dropDelay) await sleep(model.dropDelay);
  if (model.drop) return model.drop(list, opts);
  const out = { files: [], folders: [], large: [], failed: [], extra: opts.extra || 0 };
  for (const item of list) {
    const name = item.path ? path.basename(item.path) : item.name;
    if (item.large) out.large.push(name);
    else if (item.bytes) out.files.push({ token: `b:${name}`, name, size: item.bytes.byteLength });
    else if (!item.path || !fs.existsSync(item.path)) out.failed.push(name);
    else if (fs.statSync(item.path).isDirectory()) out.folders.push(name);
    else out.files.push({ token: `p:${item.path}`, name, size: fs.statSync(item.path).size });
  }
  return out;
});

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
      // 1.7 (w4-caixa): o plano traz a caixa (a do motor); a execução com outra caixa = canceled, como o motor
      if (p.dryRun) return { ok: true, value: { box: m.box || TEST_BOX, ...(m.plan || { mode: 'trash', messages: 80, subfolders: 1 }) } };
      if (p.box !== (m.box || TEST_BOX)) return { ok: false, error: { code: 'canceled', message: 'A conta mudou desde a confirmação.' } };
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
  // o mail:update-tags não conta no settle: com a máquina cheia, ele voltava antes da resposta
  await waitUntil(async () => !((await smoke()).filters || {}).tag);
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
  await sleep(250); // o pedido sai alguns instantes depois do gesto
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
    // 1.7 (E8c): a etiqueta em só parte da conversa vem mista (aria-checked="mixed"; antes, desmarcada) e escolher põe
    check('menu da linha da conversa: "Marcar como lida" e a etiqueta pegam 9, 11, 13 e 15; Trabalho (só na 15) vem mista e põe', !!seenCall && sortedUids(seenCall.params.uids) === '9,11,13,15' && (items.find((i) => i.label === 'Trabalho') || {}).checked === 'mixed' && !!tagCall && sortedUids(tagCall.params.uids) === '9,11,13,15' && JSON.stringify(tagCall.params.add) === '["palette_trabalho"]' && tagCall.params.remove.length === 0, { seen: seenCall && seenCall.params.uids, items, tags: tagCall && tagCall.params });
  }
  // Conversa misturada pelo leitor (L): Trabalho só na 15 = mista (1.7; antes, desmarcado); clicar põe nas 4; depois,
  // todas têm = marcado e tira
  {
    const m = convModel();
    await fresh(m);
    await openConvRow();
    await click('#reader-actions [data-action="tags"]');
    await sleep(150);
    const first = await menuItems();
    let mark = calls.length;
    await menuPick('Trabalho');
    await sleep(250); // o pedido sai alguns instantes depois do gesto
    await settle();
    const put = callsOf('setTags', mark).pop();
    const second = await menuItems();
    mark = calls.length;
    await menuPick('Trabalho');
    await sleep(250); // o pedido sai alguns instantes depois do gesto
    await settle();
    const take = callsOf('setTags', mark).pop();
    await key('Escape');
    check('etiquetas da conversa pelo leitor: aria-checked segue "todas têm" (só algumas = mista); põe nas 4 e depois tira das 4', (first.find((i) => i.label === 'Trabalho') || {}).checked === 'mixed' && !!put && JSON.stringify(put.params.add) === '["palette_trabalho"]' && sortedUids(put.params.uids) === '9,11,13,15' && (second.find((i) => i.label === 'Trabalho') || {}).checked === 'true' && !!take && JSON.stringify(take.params.remove) === '["palette_trabalho"]' && sortedUids(take.params.uids) === '9,11,13,15', { first, put: put && put.params, second, take: take && take.params });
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
          return { ok: true, value: store.checkAnswer || { found: false } };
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
  // A conta que mudou de servidor depois do envio (1.7.1): não diz que não está
  store.checkAnswer = { found: null, moved: true };
  await click('#reader [data-saction="check"]');
  await settle(300);
  check('Conferir em Enviados com a conta já em outro servidor: diz que não dá para conferir por aqui (1.7.1)', (await smoke()).toasts.includes('A conta mudou de servidor ou de usuário depois do envio: não dá para conferir por aqui.'), (await smoke()).toasts);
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

// Renderers (processos de página) vivos: a tela + os do corpo da mensagem (iframe sandbox isolado em processo próprio)
const tabProcesses = () => app.getAppMetrics().filter((m) => m.type === 'Tab').length;
/** Subframes da tela com o processo de cada um, depois que todos saíram do processo da tela (o srcdoc já assentou). */
async function subframePids(max = 3000) {
  const end = Date.now() + max;
  for (;;) {
    const main = win.webContents.mainFrame;
    const subs = main.framesInSubtree.filter((f) => f !== main);
    const pids = subs.map((f) => f.osProcessId);
    if ((subs.length && pids.every((p) => p > 0 && p !== main.osProcessId)) || Date.now() > end) return pids;
    await sleep(25);
  }
}

async function scenario63() {
  console.log('== 63. guardião do corpo: mensagens abertas em sequência no mesmo processo; sai no closeReader');
  // Os processos de corpo dos cenários anteriores morrem uns 10 s depois de o frame sair: a base é a tela sozinha
  await fresh({ folders: FOLDERS, data: { INBOX: { uids: range(1, 20) } }, openable: true, delay: (method) => (method === 'open' ? 300 : 0) });
  for (const end = Date.now() + 20000; Date.now() < end && tabProcesses() > 1; ) await sleep(250);
  const base = tabProcesses();
  let maxTabs = base;
  const sampler = setInterval(() => {
    maxTabs = Math.max(maxTabs, tabProcesses());
  }, 50);
  const pids = [];
  const iframes = [];
  let keeperNode = false;
  const uids = [20, 19, 18, 17, 16, 15, 14, 13, 12, 11];
  try {
    for (const uid of uids) {
      await click(`#list .msg[data-uid="${uid}"]`);
      for (const end = Date.now() + 3000; Date.now() < end; await sleep(25)) if (await js(`(() => { const f = document.getElementById('body-frame'); return !!f && state.openUid === ${uid} && !state.messageLoading; })()`)) break;
      pids.push(...(await subframePids()));
      iframes.push(await js(`document.querySelectorAll('#reader iframe').length`));
      if (uid === uids[0]) await js(`window.__keeper63 = document.querySelector('iframe.body-keeper'); true`);
      await sleep(300);
    }
    maxTabs = Math.max(maxTabs, tabProcesses());
    keeperNode = await js(`!!window.__keeper63 && document.querySelector('iframe.body-keeper') === window.__keeper63`);
  } finally {
    clearInterval(sampler);
  }
  const distinct = Array.from(new Set(pids));
  check('10 mensagens em sequência: o corpo fica sempre no mesmo processo (um pid nos frames)', pids.length >= 10 && distinct.length === 1, { distinct: distinct.length, frames: pids.length });
  check('... e os renderers não passam de base + 2 durante a sequência', maxTabs <= base + 2, { base, max: maxTabs });
  check('... um iframe só no leitor em cada mensagem', iframes.length === 10 && iframes.every((n) => n === 1), iframes);
  const k = await js(`(() => { const k = document.querySelector('iframe.body-keeper'); return k ? { parent: k.parentElement === document.body, inReader: !!k.closest('#reader'), sandbox: k.getAttribute('sandbox'), want: Safe.SANDBOX, csp: k.getAttribute('csp'), ref: k.getAttribute('referrerpolicy'), hidden: k.hidden, aria: k.getAttribute('aria-hidden'), tab: k.getAttribute('tabindex'), srcdoc: k.getAttribute('srcdoc'), display: getComputedStyle(k).display, count: document.querySelectorAll('iframe.body-keeper').length } : null; })()`);
  check('guardião: iframe escondido no body, fora do #reader, com o sandbox do corpo, CSP default-src \'none\', sem Referer e sem conteúdo', !!k && k.parent && !k.inReader && k.sandbox === k.want && k.csp === "default-src 'none'" && k.ref === 'no-referrer' && k.hidden && k.aria === 'true' && k.tab === '-1' && k.srcdoc === '' && k.display === 'none' && k.count === 1, k);
  check('... é o mesmo nó do começo ao fim da sequência', keeperNode === true, keeperNode);
  let s = await smoke();
  check('__mailSmoke: keeper presente, sandbox e CSP, fora do leitor', !!s.keeper && s.keeper.present === true && s.keeper.inReader === false && s.keeper.csp === "default-src 'none'" && s.keeper.sandbox === (k && k.want), s.keeper);
  await js(`closeReader(); true`);
  await sleep(100);
  s = await smoke();
  const gone = await js(`document.querySelectorAll('iframe').length`);
  check('closeReader tira o guardião (nenhum iframe na tela)', !!s.keeper && s.keeper.present === false && gone === 0, { keeper: s.keeper, iframes: gone });
  for (const end = Date.now() + 20000; Date.now() < end && tabProcesses() > base; ) await sleep(250);
  check('... e o processo do corpo some (volta à base em até 20 s)', tabProcesses() <= base, { base, now: tabProcesses() });
}

// ---------- 64-66. (1.7) painel de pastas recolhível ----------
/** O painel e o ≡ como a pessoa vê: modo, gaveta, visibilidade, fundo escuro, topo da gaveta, foco e a largura do leitor. */
const pane = () => js(`(() => {
  const s = (window.__mailSmoke.state() || {}).pane || {};
  const p = document.getElementById('folders-pane');
  const cs = getComputedStyle(p);
  const b = document.getElementById('menu-btn');
  const r = b.getBoundingClientRect();
  const bd = document.getElementById('drawer-backdrop');
  const head = document.querySelector('.pane-head');
  const a = document.activeElement;
  return Object.assign({}, s, {
    visible: cs.visibility === 'visible' && p.getBoundingClientRect().right > 0,
    position: cs.position,
    menuShown: getComputedStyle(b).display !== 'none' && r.width > 0,
    title: b.title,
    label: b.getAttribute('aria-label'),
    expanded: b.getAttribute('aria-expanded'),
    controls: b.getAttribute('aria-controls'),
    backdrop: !bd.hidden && getComputedStyle(bd).display !== 'none',
    backdropAttr: !bd.hidden,
    head: !!head && getComputedStyle(head).display !== 'none',
    active: !a || a === document.body ? 'body' : a.id || (a.dataset && a.dataset.path) || a.className,
    focusInPane: p.contains(a),
    readerW: Math.round(document.getElementById('reader').getBoundingClientRect().width),
    drawerClass: document.body.classList.contains('drawer-open'),
    width: innerWidth,
  });
})()`);
async function waitPane(pred, max = 2500) {
  let p = await pane();
  for (const end = Date.now() + max; Date.now() < end && !pred(p); ) {
    await sleep(50);
    p = await pane();
  }
  return p;
}
/** Como o fresh, mas com um MutationObserver nas classes do body desde o dom-ready (o mail:info atrasa: model.infoDelay). */
async function freshObserved(m) {
  model = m;
  calls.length = 0;
  ipc.length = 0;
  lastCallAt = Date.now();
  const hook = new Promise((resolve) => {
    win.webContents.once('dom-ready', () => {
      js(`window.__bodyClasses = [document.body.className]; new MutationObserver(() => window.__bodyClasses.push(document.body.className)).observe(document.body, { attributes: true, attributeFilter: ['class'] }); true`).then(resolve, resolve);
    });
  });
  await win.loadFile(path.join(ROOT, 'src/renderer/mail/index.html'));
  await hook;
  const end = Date.now() + 5000;
  while (Date.now() < end && !(calls.some((c) => c.method === 'folders') && calls.some((c) => c.method === 'list'))) await sleep(50);
  await settle();
}
/** Modelo das pastas com o setFoldersCollapsed do main (responde o valor gravado) e os pedidos dele em m.paneCalls. */
function paneModel(extra = {}) {
  const m = folderModel(extra);
  m.paneCalls = [];
  m.handlers.setFoldersCollapsed = (p) => {
    m.paneCalls.push(p);
    return { ok: true, value: p.on };
  };
  return m;
}

async function scenario64() {
  console.log('== 64. painel de pastas recolhível: o ≡ em qualquer largura, clique, prefs, ⌘B/Ctrl+B e o que não age');
  const [w0, h0] = win.getSize();
  win.setSize(1180, 760);
  try {
    const m = paneModel({ info: { platform: 'darwin' } });
    await fresh(m);
    let p = await pane();
    check('1180 px: o ≡ está à vista, "Recolher pastas (⌘B)", aria-expanded=true, aria-controls=folders-pane; painel ao lado', p.menuShown && p.title === 'Recolher pastas (⌘B)' && p.label === 'Recolher pastas' && p.expanded === 'true' && p.controls === 'folders-pane' && p.mode === 'side' && p.visible && p.position !== 'absolute' && !p.head && !p.backdrop, p);
    const w1 = p.readerW;
    await click('#menu-btn');
    const animated = (await pane()).animating;
    p = await waitPane((x) => x.mode === 'collapsed' && !x.animating && !x.visible);
    check('clique no ≡ recolhe (com animação): o painel sai, vira gaveta fechada, e o leitor ganha a largura dele', animated === true && p.mode === 'collapsed' && !p.visible && p.position === 'absolute' && p.readerW >= w1 + 200 && !p.drawer && !p.backdrop, { animated, p, w1 });
    const focusable = await js(`(() => { const b = document.querySelector('#folders button.folder[data-path="Big"]'); b.focus(); return document.activeElement === b; })()`);
    check('... as pastas escondidas não pegam o foco (fora do Tab)', focusable === false, focusable);
    check('... grava pelo main só o booleano: setFoldersCollapsed { on: true }', m.paneCalls.length === 1 && JSON.stringify(m.paneCalls[0]) === '{"on":true}' && callsOf('setFoldersCollapsed').length === 1, m.paneCalls);
    check('... o ≡ diz "Mostrar pastas (⌘B)", aria-expanded=false', p.title === 'Mostrar pastas (⌘B)' && p.label === 'Mostrar pastas' && p.expanded === 'false', { title: p.title, label: p.label, expanded: p.expanded });
    // Outra tela (ou as Configurações) devolveu o painel ao lado: o 'prefs' vale aqui, sem animação e sem gravar de novo
    send('prefs', { conversations: true, foldersCollapsed: false });
    await sleep(80);
    p = await pane();
    check('evento prefs com foldersCollapsed false: o painel volta ao lado, sem animação e sem pedido ao main', p.mode === 'side' && !p.animating && p.visible && p.position !== 'absolute' && p.title === 'Recolher pastas (⌘B)' && m.paneCalls.length === 1, p);
    // ⌘B (macOS) recolhe e mostra
    await js('document.activeElement && document.activeElement.blur(); true');
    await key('b', { metaKey: true, code: 'KeyB' }, 'body');
    p = await waitPane((x) => !x.animating);
    const afterB = p.mode;
    await key('b', { metaKey: true, code: 'KeyB' }, 'body');
    const animatedBack = (await pane()).animating;
    p = await waitPane((x) => !x.animating);
    check('⌘B (macOS) recolhe e mostra de novo (a volta também anima); cada troca grava pelo main', afterB === 'collapsed' && p.mode === 'side' && p.visible && animatedBack === true && JSON.stringify(m.paneCalls.slice(1).map((c) => c.on)) === '[true,false]', { afterB, mode: p.mode, animatedBack, calls: m.paneCalls });
    // ⌘B com o foco numa pasta do painel: recolhe e o teclado vai para a lista
    await js(`document.querySelector('#folders button.folder[data-path="Big"]').focus(); true`);
    await key('b', { metaKey: true, code: 'KeyB' });
    p = await waitPane((x) => !x.animating);
    check('⌘B com o foco no painel: recolhe e o foco vai para a lista', p.mode === 'collapsed' && p.active === 'list', { mode: p.mode, active: p.active });
    await key('b', { metaKey: true, code: 'KeyB' }, 'body');
    p = await waitPane((x) => !x.animating);
    // Não agem
    const n0 = m.paneCalls.length;
    await js(`document.getElementById('search').focus(); true`);
    await key('b', { ctrlKey: true, code: 'KeyB' }, '#search'); // ⌃B no Mac: o cursor anda
    await key('B', { metaKey: true, shiftKey: true, code: 'KeyB' }, 'body');
    await key('b', { metaKey: true, altKey: true, code: 'KeyB' }, 'body');
    await key('b', { metaKey: true, code: 'KeyB', repeat: true }, 'body');
    await key('x', { metaKey: true, code: 'KeyB' }, 'body'); // Dvorak: a tecla física B é o X (⌘X)
    await sleep(120);
    const quiet = await pane();
    await click('#folders .folder-add');
    await sleep(150);
    const modalKind = (await smoke()).modal;
    await key('b', { metaKey: true, code: 'KeyB' });
    await sleep(120);
    const withModal = { modal: (await smoke()).modal, mode: (await pane()).mode };
    await key('Escape');
    await sleep(120);
    await rowMore('Big');
    await sleep(150);
    const menuOpen = !!(await smoke()).menu;
    await key('b', { metaKey: true, code: 'KeyB' }, 'body');
    await sleep(120);
    const withMenu = { menu: !!(await smoke()).menu, mode: (await pane()).mode };
    await js(`closeMenu({ restore: false }); true`);
    check('não agem: ⌃B na busca (macOS), ⌘⇧B, ⌘⌥B, tecla segurada, ⌘X no Dvorak, ⌘B com modal ou com menu aberto', quiet.mode === 'side' && modalKind === 'folder-create' && withModal.modal === 'folder-create' && withModal.mode === 'side' && menuOpen && withMenu.menu && withMenu.mode === 'side' && m.paneCalls.length === n0, { quiet: quiet.mode, modalKind, withModal, menuOpen, withMenu, calls: m.paneCalls.length - n0 });
    // No editor: ⌘B recolhe (o texto e o foco ficam); ⌘⇧M, ⌘⇧Enter e ⌘Enter continuam com o editor
    await js(`openCompose({ mode: 'new', to: 'ana@exemplo.test', subject: 'Oi', text: 'Olá' }); true`);
    await js(`document.querySelector('#compose [name=body]').focus(); true`);
    const textBefore = await js(`document.querySelector('#compose [name=body]').value`);
    const c0 = calls.length;
    await key('b', { metaKey: true, code: 'KeyB' });
    p = await waitPane((x) => !x.animating);
    const inEditor = await js(`({ same: document.querySelector('#compose [name=body]').value === ${JSON.stringify(textBefore)}, focus: document.activeElement === document.querySelector('#compose [name=body]'), open: !composeEl().hidden })`);
    await key('M', { metaKey: true, shiftKey: true, code: 'KeyM' });
    await settle(300);
    const templatesAsked = callsOf('templates', c0).length;
    await js(`closeMenu({ restore: false }); if (state.modal) closeModal(false); document.querySelector('#compose [name=body]').focus(); true`);
    await key('Enter', { metaKey: true, shiftKey: true });
    await settle(300);
    const later = (await smoke()).modal;
    await key('Escape');
    await js(`document.querySelector('#compose [name=body]').focus(); true`);
    await key('Enter', { metaKey: true });
    await settle(300);
    const sent = callsOf('send', c0).length;
    check('no editor: ⌘B recolhe e o texto e o foco ficam; ⌘⇧M (modelos), ⌘⇧Enter (agendar) e ⌘Enter (enviar) continuam iguais', p.mode === 'collapsed' && inEditor.same && inEditor.focus && inEditor.open && templatesAsked >= 1 && later === 'schedule' && sent === 1, { mode: p.mode, inEditor, templatesAsked, later, sent });
    await js(`state.compose = null; composeEl().hidden = true; true`);

    // Ctrl+B fora do macOS (o título diz Ctrl+B; Super+B não age; vale com o foco na busca; teclado não latino)
    const m2 = paneModel({ info: { platform: 'linux' } });
    await fresh(m2);
    const linuxTitle = (await pane()).title;
    await js('document.activeElement && document.activeElement.blur(); true');
    await key('b', { metaKey: true, code: 'KeyB' }, 'body');
    await sleep(120);
    const superB = (await pane()).mode;
    await key('b', { ctrlKey: true, code: 'KeyB' }, 'body');
    p = await waitPane((x) => !x.animating);
    const ctrlB = { mode: p.mode, title: p.title };
    await js(`document.getElementById('search').focus(); true`);
    await key('и', { ctrlKey: true, code: 'KeyB' }, '#search'); // teclado russo: a tecla B
    p = await waitPane((x) => !x.animating);
    check('Ctrl+B (Windows/Linux) recolhe e mostra (também na busca e com teclado não latino); o título diz Ctrl+B; Super+B não age', linuxTitle === 'Recolher pastas (Ctrl+B)' && superB === 'side' && ctrlB.mode === 'collapsed' && ctrlB.title === 'Mostrar pastas (Ctrl+B)' && p.mode === 'side' && JSON.stringify(m2.paneCalls.map((c) => c.on)) === '[true,false]', { linuxTitle, superB, ctrlB, mode: p.mode, calls: m2.paneCalls });

    // Já recolhido no mail:info: abre recolhido, sem a classe de animação em nenhum momento
    const m3 = paneModel({ info: { platform: 'darwin' }, foldersCollapsed: true, infoDelay: 400 });
    await freshObserved(m3);
    p = await pane();
    const seen = await js('window.__bodyClasses || null');
    check('foldersCollapsed: true no mail:info abre já recolhido, sem a classe de animação e sem pedido ao main', p.mode === 'collapsed' && !p.visible && !p.animating && Array.isArray(seen) && seen.some((c) => /\bfolders-collapsed\b/.test(c)) && !seen.some((c) => /folders-(anim|collapsing)/.test(c)) && m3.paneCalls.length === 0 && p.title === 'Mostrar pastas (⌘B)', { mode: p.mode, seen, calls: m3.paneCalls });
  } finally {
    win.setSize(w0, h0);
    await sleep(300);
  }
}

async function scenario65() {
  console.log('== 65. gaveta do painel recolhido: foco, Esc, Tab, "…" e modal, j, etiqueta, "Fixar ao lado" e o pontinho do ≡');
  const [w0, h0] = win.getSize();
  win.setSize(1180, 760);
  try {
    const m = paneModel({ info: { platform: 'darwin' }, foldersCollapsed: true, tags: TAGS5.slice() });
    await fresh(m);
    await click('#menu-btn');
    let p = await waitPane((x) => x.drawer && x.visible);
    check('o ≡ abre a gaveta por cima: fundo escuro, topo com "Fixar ao lado", foco na pasta aberta (Entrada), aria-expanded=true', p.drawer && p.visible && p.position === 'absolute' && p.backdrop && p.head && p.active === 'INBOX' && p.expanded === 'true' && p.mode === 'collapsed' && !!(await js(`(document.getElementById('pane-pin') || {}).textContent === 'Fixar ao lado' && document.getElementById('pane-pin').title === 'Fixar ao lado (⌘B)'`)), p);
    await click('#folders button.folder[data-path="Big"]');
    await settle();
    p = await pane();
    check('escolher uma pasta na gaveta: a pasta abre, a gaveta e o fundo somem e o foco vai para a lista', (await smoke()).folder === 'Big' && !p.drawer && !p.visible && !p.backdrop && p.active === 'list', p);
    await click('#menu-btn');
    p = await waitPane((x) => x.drawer);
    const focusBig = p.active;
    await key('Escape');
    p = await pane();
    check('reabrir foca a pasta aberta (Big); Esc fecha e devolve o foco ao ≡', focusBig === 'Big' && !p.drawer && p.active === 'menu-btn' && p.expanded === 'false', { focusBig, active: p.active, drawer: p.drawer });
    // Tab de verdade saindo da gaveta (a janela escondida só dispara focusout com o webContents em foco): para a frente
    // (a lista) e para trás (o topo); o foco que vai para a lista ou para o topo por clique fecha do mesmo jeito
    win.webContents.focus();
    await sleep(100);
    const tab = async (shift) => {
      win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Tab', modifiers: shift ? ['shift'] : [] });
      win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Tab', modifiers: shift ? ['shift'] : [] });
      await sleep(150);
    };
    await click('#menu-btn');
    await waitPane((x) => x.drawer && x.visible);
    await js(`(() => { const all = Array.from(document.querySelectorAll('#folders-pane button, #folders-pane [tabindex="0"]')).filter((n) => n.getClientRects().length && !n.disabled); all[all.length - 1].focus(); return true; })()`);
    await tab(false);
    p = await pane();
    const tabOut = { drawer: p.drawer, active: p.active, inPane: p.focusInPane, hasFocus: await js('document.hasFocus()') };
    await click('#menu-btn');
    await waitPane((x) => x.drawer && x.visible);
    await js(`document.getElementById('pane-pin').focus(); true`);
    await tab(true);
    p = await pane();
    const shiftTab = { drawer: p.drawer, active: p.active, inPane: p.focusInPane };
    await click('#menu-btn');
    await waitPane((x) => x.drawer && x.visible);
    await js(`document.getElementById('list').focus(); true`);
    const toList = (await pane()).drawer;
    await click('#menu-btn');
    await waitPane((x) => x.drawer && x.visible);
    await js(`document.getElementById('search').focus(); true`);
    const toTop = (await pane()).drawer;
    check('Tab saindo da gaveta (para a frente e para trás) e o foco indo para a lista ou para o topo fecham a gaveta', tabOut.hasFocus === true && !tabOut.drawer && !tabOut.inPane && tabOut.active !== 'body' && !shiftTab.drawer && !shiftTab.inPane && shiftTab.active !== 'body' && toList === false && toTop === false, { tabOut, shiftTab, toList, toTop });
    // O "…" (popMenu) e um modal de pasta abertos a partir da gaveta não a fecham; o foco volta para ela
    await click('#menu-btn');
    await waitPane((x) => x.drawer);
    await rowMore('Lost');
    await sleep(150);
    const withMenu = { drawer: (await pane()).drawer, menu: !!(await smoke()).menu, inMenu: await js(`!!document.activeElement.closest('.popmenu')`) };
    await key('Escape');
    await sleep(120);
    const afterMenu = await pane();
    await click('#folders .folder-add');
    await sleep(150);
    const withModal = { drawer: (await pane()).drawer, modal: (await smoke()).modal };
    await key('Escape');
    await sleep(150);
    const afterModal = await pane();
    check('o "…" e o modal de pasta abertos a partir da gaveta não a fecham, e o foco volta para ela', withMenu.drawer && withMenu.menu && withMenu.inMenu && afterMenu.drawer && afterMenu.focusInPane && withModal.drawer && withModal.modal === 'folder-create' && afterModal.drawer && afterModal.focusInPane, { withMenu, afterMenu: { drawer: afterMenu.drawer, focus: afterMenu.active }, withModal, afterModal: { drawer: afterModal.drawer, focus: afterModal.active } });
    // j na gaveta: fecha e anda na lista
    await js(`document.querySelector('#folders button.folder[data-path="Big"]').focus(); true`);
    const sel0 = await js('state.selectedUid');
    await key('j');
    await sleep(300);
    p = await pane();
    const sel1 = await js('state.selectedUid');
    check('j na gaveta: fecha, o foco vai para a lista e a seleção anda', !p.drawer && p.active === 'list' && sel1 != null && sel1 !== sel0, { drawer: p.drawer, active: p.active, sel0, sel1 });
    // Etiqueta na gaveta: filtra e fecha
    await click('#menu-btn');
    await waitPane((x) => x.drawer);
    await click('#tags-section .tag-link');
    await settle();
    p = await pane();
    const filters = (await smoke()).filters;
    check('etiqueta na gaveta: filtra a pasta, fecha a gaveta e o foco vai para a lista', !p.drawer && !!filters && filters.tag === 'palette_trabalho' && p.active === 'list', { drawer: p.drawer, filters, active: p.active });
    await js('clearFilters(); true');
    await settle();
    // Pontinho do ≡: teal (Entrada não lida, outra pasta aberta), âmbar (agendado precisando de você), nada na Entrada
    send('unread', { inbox: 5 });
    await sleep(100);
    p = await pane();
    const teal = { dot: p.dot, label: p.label };
    send('scheduled', { count: 1, failed: 1 });
    await sleep(100);
    p = await pane();
    const amber = { dot: p.dot, label: p.label };
    send('scheduled', { count: 0, failed: 0 });
    await openFolder('INBOX');
    send('unread', { inbox: 5 });
    await sleep(100);
    const inInbox = (await pane()).dot;
    check('pontinho do ≡: teal com a Entrada não lida e outra pasta aberta ("· Entrada com 5 não lidas" no rótulo), âmbar com agendado precisando de você, nada com a Entrada aberta', teal.dot === 'teal' && teal.label === 'Mostrar pastas · Entrada com 5 não lidas' && amber.dot === 'amber' && amber.label === 'Mostrar pastas · 1 agendado precisa de você' && inInbox === null, { teal, amber, inInbox });
    // "Fixar ao lado": o painel volta ao lugar na hora, grava false, o foco vai para a pasta aberta
    await click('#menu-btn');
    await waitPane((x) => x.drawer);
    await js(`document.getElementById('pane-pin').focus(); true`);
    const n0 = m.paneCalls.length;
    await click('#pane-pin');
    const instant = await pane();
    p = await waitPane((x) => !x.animating && x.visible); // a gaveta ainda podia estar entrando (180 ms)
    check('"Fixar ao lado": o painel volta ao lado na hora (sem animação), sem gaveta nem fundo; grava false; o foco vai para a pasta aberta', instant.mode === 'side' && !instant.animating && !p.drawer && !p.backdrop && p.visible && p.position !== 'absolute' && !p.head && JSON.stringify(m.paneCalls.slice(n0)) === '[{"on":false}]' && p.active === 'INBOX', { instant: { mode: instant.mode, animating: instant.animating }, p });
    await openFolder('Big');
    send('unread', { inbox: 7 });
    await sleep(100);
    p = await pane();
    check('... e ao lado não há pontinho (as contagens estão à vista)', p.dot === null && p.label === 'Recolher pastas', { dot: p.dot, label: p.label });
    // ⌘B com a gaveta aberta (recolhido): fixa ao lado na hora
    await key('b', { metaKey: true, code: 'KeyB' }, 'body');
    await waitPane((x) => !x.animating && x.mode === 'collapsed');
    await click('#menu-btn');
    await waitPane((x) => x.drawer);
    await key('b', { metaKey: true, code: 'KeyB' });
    const pinned = await pane();
    check('⌘B com a gaveta aberta: fixa ao lado na hora, e o foco fica na pasta (agora ao lado)', pinned.mode === 'side' && !pinned.animating && !pinned.drawer && !pinned.backdrop && pinned.visible && pinned.active === 'Big', pinned);
  } finally {
    win.setSize(w0, h0);
    await sleep(300);
  }
}

async function scenario66() {
  console.log('== 66. arrastar sobre o ≡ abre a gaveta (600 ms); 860 px e 640 px; alargar a janela com a gaveta aberta');
  const [w0, h0] = win.getSize();
  win.setSize(1180, 760);
  try {
    const m = paneModel({ info: { platform: 'darwin' }, foldersCollapsed: true });
    await fresh(m);
    /** Arrasta a linha uid (dragstart desta tela, ou um arrasto de fora) e segura sobre o ≡ por hold ms; solta em path. */
    const dragHold = (uid, { hold = 800, type = 'own', start = true, path = null, leave = false } = {}) => js(`(async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const row = document.querySelector('#list .msg[data-uid="${uid}"]');
      let dt = new DataTransfer();
      let started = null;
      if (${JSON.stringify(start)}) {
        const ev = new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt });
        row.dispatchEvent(ev);
        started = !ev.defaultPrevented;
      }
      if (${JSON.stringify(type)} === 'plain') { dt = new DataTransfer(); dt.setData('text/plain', 'x'); }
      if (${JSON.stringify(type)} === 'alien') { dt = new DataTransfer(); dt.setData('application/x-palette-mail', JSON.stringify({ folder: 'INBOX', uids: [${uid}], token: 'x' })); }
      const menu = document.getElementById('menu-btn');
      const focusBefore = document.activeElement;
      menu.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: dt }));
      for (const t0 = Date.now(); Date.now() - t0 < ${hold}; ) {
        menu.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
        await wait(100);
      }
      if (${JSON.stringify(leave)}) {
        menu.dispatchEvent(new DragEvent('dragleave', { bubbles: true, dataTransfer: dt }));
        await wait(700);
      }
      const opened = document.body.classList.contains('drawer-open');
      const byDrag = window.__mailSmoke.state().pane ? window.__mailSmoke.state().pane.byDrag : null;
      const focusKept = document.activeElement === focusBefore;
      let accepted = null;
      if (${JSON.stringify(path)} && opened) {
        const target = document.querySelector('#folders .folder[data-path=' + JSON.stringify(${JSON.stringify(path)}) + ']');
        const over = new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt });
        target.dispatchEvent(over);
        accepted = over.defaultPrevented;
        target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
      }
      const afterDrop = document.body.classList.contains('drawer-open');
      if (row) row.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt }));
      return { started, opened, byDrag, focusKept, accepted, afterDrop, afterEnd: document.body.classList.contains('drawer-open') };
    })()`);
    const moves = () => callsOf('move').map((c) => ({ uids: c.params.uids, to: c.params.to }));
    await js(`document.getElementById('list').focus(); true`);
    let d = await dragHold(10, { path: 'Lost' });
    await settle();
    check('arrastar uma mensagem e segurar sobre o ≡ (600 ms) abre a gaveta sem mexer no foco; soltar numa pasta move e a gaveta fecha', d.started && d.opened && d.byDrag === true && d.focusKept && d.accepted && !d.afterDrop && !d.afterEnd && JSON.stringify(moves()) === '[{"uids":[10],"to":{"folder":"Lost"}}]', { d, moves: moves() });
    d = await dragHold(9, { hold: 300, leave: true });
    check('passar pelo ≡ sem segurar (300 ms e sair) não abre', d.started && !d.opened, d);
    d = await dragHold(9, { type: 'plain', start: false });
    const plain = d.opened;
    d = await dragHold(9, { type: 'alien', start: false });
    check('arrasto que não é desta tela (só texto, ou o tipo próprio sem o dragstart daqui) não abre a gaveta', plain === false && d.opened === false, { plain, alien: d.opened });
    d = await dragHold(9);
    check('soltar fora (dragend sem drop) fecha a gaveta que o arrasto abriu', d.opened && d.byDrag === true && !d.afterEnd && moves().length === 1, d);
    // 860 px: gaveta (a preferência não importa); o ≡ abre com o foco na pasta; o arrasto também abre (antes não havia onde soltar)
    win.setSize(860, 760);
    let p = await waitPane((x) => x.width <= 900 && x.mode === 'narrow' && x.title === 'Pastas (⌘B)'); // o change do matchMedia vem no quadro seguinte
    const narrowTitle = p.title;
    await click('#menu-btn');
    p = await waitPane((x) => x.drawer);
    const narrowFocus = p.active;
    await key('Escape');
    p = await pane();
    const narrowEsc = { drawer: p.drawer, active: p.active };
    await js(`document.getElementById('list').focus(); true`);
    d = await dragHold(9, { path: 'Big' });
    await settle();
    check('860 px: "Pastas (⌘B)"; o ≡ abre a gaveta com o foco na pasta aberta e o Esc devolve ao ≡; segurar o arrasto sobre o ≡ abre e soltar numa pasta move', narrowTitle === 'Pastas (⌘B)' && narrowFocus === 'INBOX' && !narrowEsc.drawer && narrowEsc.active === 'menu-btn' && d.started && d.opened && !d.afterEnd && JSON.stringify(moves().pop()) === '{"uids":[9],"to":{"folder":"Big"}}', { narrowTitle, narrowFocus, narrowEsc, d, last: moves().pop() });
    // 640 px (coluna única): o arrasto continua cancelado no dragstart
    win.setSize(640, 760);
    await waitPane((x) => x.width <= 720);
    await sleep(200);
    d = await dragHold(8, { hold: 700 });
    check('640 px: o dragstart continua cancelado (e nada abre)', d.started === false && d.opened === false, d);
    // Alargar com a gaveta aberta e o painel ao lado: a gaveta e o fundo escuro somem (o fundo cobria lista e leitor)
    send('prefs', { conversations: true, foldersCollapsed: false });
    win.setSize(860, 760);
    await waitPane((x) => x.width > 720 && x.width <= 900);
    await click('#menu-btn');
    p = await waitPane((x) => x.drawer && x.backdrop);
    const before = { drawer: p.drawer, backdrop: p.backdrop };
    win.setSize(1180, 760);
    p = await waitPane((x) => x.width > 900 && !x.drawerClass);
    check('860 → 1180 px com a gaveta aberta e o painel ao lado: a gaveta e o fundo escuro somem, o painel fica no lugar', before.drawer && before.backdrop && p.width > 900 && !p.drawerClass && !p.backdropAttr && !p.backdrop && p.mode === 'side' && p.visible && p.position !== 'absolute' && p.expanded === 'true', { before, p });
    // Recolhido: alargar com a gaveta aberta deixa a gaveta aberta (ela continua sendo gaveta)
    send('prefs', { conversations: true, foldersCollapsed: true });
    win.setSize(860, 760);
    await waitPane((x) => x.width <= 900);
    await click('#menu-btn');
    await waitPane((x) => x.drawer);
    win.setSize(1180, 760);
    p = await waitPane((x) => x.width > 900);
    await sleep(200);
    p = await pane();
    check('... recolhido, alargar com a gaveta aberta mantém a gaveta (por cima, com o fundo)', p.width > 900 && p.drawer && p.backdrop && p.visible && p.position === 'absolute' && p.mode === 'collapsed', p);
  } finally {
    win.setSize(w0, h0);
    await sleep(300);
  }
}

// ---------- esvaziar a Lixeira e o Spam (1.7) ----------

const EMPTY_FOLDERS = [
  { path: 'INBOX', name: 'Entrada', special: 'inbox', level: 0, unseen: 0, total: 10, noselect: false, delimiter: '/', parent: null },
  { path: 'Trash', name: 'Lixeira', special: 'trash', level: 0, unseen: 3, total: 5000, noselect: false, delimiter: '/', parent: null },
  { path: 'Trash/Velhas', name: 'Velhas', special: null, level: 1, unseen: 0, total: 0, noselect: false, delimiter: '/', parent: 'Trash' },
  { path: 'Junk', name: 'Spam', special: 'junk', level: 0, unseen: 0, total: 3, noselect: false, delimiter: '/', parent: null },
  { path: 'Big', name: 'Big', special: null, level: 0, unseen: 0, total: 20, noselect: false, delimiter: '/', parent: null },
];
/**
 * Modelo com a Lixeira (5000) e o Spam (3): o emptyFolder responde como o motor — o plano conta o que há; cada fatia
 * apaga até emptySlice das que estão no escopo (UID ≤ maxUid) depois de emptyDelay ms; arrive = quantas chegam na 1ª
 * fatia (UIDs acima do maxUid); emptyFail(n) = o erro da n-ésima fatia; plan = o plano por cima.
 */
function emptyModel(extra = {}) {
  const m = { folders: EMPTY_FOLDERS.map((f) => ({ ...f })), data: { INBOX: INBOX(), Trash: { uids: range(1, 5000) }, 'Trash/Velhas': { uids: [] }, Junk: { uids: [1, 2, 3] }, Big: { uids: range(1, 20) } }, openable: true, emptySlice: 2000, emptyDelay: 0, arrive: 0, slices: 0, ...extra };
  m.handlers = {
    async emptyFolder(p) {
      const f = m.data[p.folder];
      const kind = p.folder === 'Junk' ? 'junk' : 'trash';
      if (p.dryRun) {
        await sleep(m.planDelay || 0);
        const uids = f ? f.uids : [];
        return { ok: true, value: { kind, messages: uids.length, maxUid: uids.length ? Math.max(...uids) : 0, uidValidity: '1', uidplus: true, canDelete: true, subfolders: kind === 'trash' ? 1 : 0, box: TEST_BOX, ...((m.plan && m.plan[p.folder]) || {}) } };
      }
      m.slices++;
      await sleep(m.emptyDelay);
      const fail = m.emptyFail && m.emptyFail(m.slices, p);
      if (fail) return { ok: false, error: fail };
      if (m.slices === 1 && m.arrive) for (let i = 1; i <= m.arrive; i++) f.uids.push(p.maxUid + i);
      const scope = f.uids.filter((u) => u <= p.maxUid);
      const gone = new Set(scope.slice(0, m.emptySlice));
      f.uids = f.uids.filter((u) => !gone.has(u));
      const remaining = f.uids.filter((u) => u <= p.maxUid).length;
      const folder = m.folders.find((x) => x.path === p.folder);
      if (folder) folder.total = f.uids.length;
      return { ok: true, value: { kind, deleted: gone.size, remaining, newer: f.uids.length - remaining, done: remaining === 0 } };
    },
  };
  return m;
}
const emptyCalls = (from = 0) => callsOf('emptyFolder', from).map((c) => c.params);
const EMPTY_LABEL = 'Esvaziar Lixeira — apaga tudo para sempre';
const SPAM_LABEL = 'Esvaziar Spam — apaga tudo para sempre';
const confirmState = () => js(`(() => ({ kind: window.__mailSmoke.state().modal, title: (document.getElementById('modal-title') || {}).textContent || null, text: (document.querySelector('#modal-root .modal-text') || {}).textContent || null, detail: (document.querySelector('#modal-root .modal-detail') || {}).textContent || null, ok: (document.getElementById('confirm-ok') || {}).textContent || null, okDanger: !!document.querySelector('#confirm-ok.danger'), focus: document.activeElement && document.activeElement.id }))()`);
const emptyBtn = () => js(`(() => { const b = document.querySelector('#list-head .empty-folder'); return b ? { label: b.getAttribute('aria-label'), text: b.textContent.trim(), disabled: b.getAttribute('aria-disabled') === 'true', first: b === b.parentNode.firstElementChild, focused: document.activeElement === b } : null; })()`);
const folderCount = (p) => js(`(document.querySelector('#folders .folder[data-path="${p}"] .count') || {}).textContent || ''`);
async function waitSmoke(pred, max = 8000) {
  let s = await smoke();
  for (const end = Date.now() + max; Date.now() < end && !pred(s); ) {
    await sleep(50);
    s = await smoke();
  }
  return s;
}

// 67. Esvaziar: o botão e o item do menu, plano, confirmação, fatias com o progresso, o fim
async function scenario67() {
  console.log('== 67. esvaziar a Lixeira e o Spam: botão no cabeçalho, item no menu, plano, confirmação, progresso, fim');
  const m = emptyModel({ emptyDelay: 450, arrive: 1 });
  await fresh(m);
  let s = await smoke();
  check('Entrada: sem o botão Esvaziar no cabeçalho', !s.listTools.some((l) => /^Esvaziar/.test(l)), s.listTools);
  await rowMore('INBOX');
  const inboxMenu = (await smoke()).menu;
  await key('Escape', {}, '.popmenu');
  await rowMore('Trash');
  const trashMenu = (await smoke()).menu;
  await key('Escape', {}, '.popmenu');
  await rowMore('Junk');
  const junkMenu = (await smoke()).menu;
  await key('Escape', {}, '.popmenu');
  check('menu da pasta: "Esvaziar Lixeira…" na Lixeira e "Esvaziar Spam…" no Spam, depois do Marcar todas como lidas; a Entrada não tem', JSON.stringify(inboxMenu && inboxMenu.items) === '["Marcar todas como lidas"]' && JSON.stringify(trashMenu && trashMenu.items) === '["Marcar todas como lidas","Esvaziar Lixeira…"]' && JSON.stringify(junkMenu && junkMenu.items) === '["Marcar todas como lidas","Esvaziar Spam…"]', { inboxMenu, trashMenu, junkMenu });
  await openFolder('Trash');
  let b = await emptyBtn();
  check('Lixeira: "Esvaziar" é o 1º botão do cabeçalho, com o rótulo que diz "para sempre"', !!b && b.label === EMPTY_LABEL && b.text === 'Esvaziar' && !b.disabled && b.first, b);
  await click('#list .msg[data-uid="5000"]');
  await settle();
  const readerOpen = (await smoke()).openUid === 5000;
  // Busca na Lixeira: sem o botão (o escopo é a pasta inteira, não o resultado)
  await enterSearch('fulano');
  await settle();
  s = await smoke();
  const inSearch = s.listTools.some((l) => /^Esvaziar/.test(l));
  await key('Escape', {}, '#search');
  await settle();
  check('com a busca na Lixeira ("Resultados") o botão some; sem ela, volta', readerOpen && !inSearch && !!(await emptyBtn()), { readerOpen, inSearch });
  // Plano e confirmação; Cancelar não manda nada
  let mark = calls.length;
  await js(`document.querySelector('#list-head .empty-folder').focus(); true`);
  await click('#list-head .empty-folder');
  await settle();
  const plan = emptyCalls(mark);
  let cs = await confirmState();
  check('Esvaziar: primeiro o plano (só a pasta e dryRun); confirmação com a contagem do plano, a nota das subpastas, botão vermelho e o foco no Cancelar', JSON.stringify(plan) === '[{"folder":"Trash","dryRun":true}]' && cs.kind === 'confirm' && cs.title === 'Esvaziar a Lixeira?' && cs.text === 'As 5.000 mensagens da Lixeira serão apagadas do servidor para sempre. Não dá para desfazer.' && cs.detail === 'As subpastas da Lixeira ficam como estão.' && cs.ok === 'Esvaziar Lixeira' && cs.okDanger && cs.focus === 'confirm-cancel', { plan, cs });
  await click('#confirm-cancel');
  await settle();
  b = await emptyBtn();
  check('Cancelar: nenhuma fatia; a Lixeira continua com as mensagens e o foco volta ao Esvaziar', emptyCalls(mark).length === 1 && (await rowCount()) > 0 && !!b && b.focused, { calls: emptyCalls(mark).length, b });
  // Confirmar: fatias de 2000 a cada 450 ms
  mark = calls.length;
  await click('#list-head .empty-folder');
  await settle();
  await click('#confirm-ok');
  await sleep(150);
  s = await smoke();
  b = await emptyBtn();
  const busy = { emptying: s.emptying, busy: s.busyFolders.includes('Trash'), count: await folderCount('Trash'), state: await listStateText(), head: await head(), rows: await rowCount(), open: s.openUid, b };
  check('esvaziando: a lista vira "Esvaziando a Lixeira… 0 de 5.000 apagadas" (sem linhas), o leitor fecha, a pasta diz "Esvaziando…" e o Esvaziar fica ocupado com o foco', !!busy.emptying && busy.emptying.path === 'Trash' && busy.emptying.done === 0 && busy.emptying.expect === 5000 && busy.busy && busy.count === 'Esvaziando…' && /Esvaziando a Lixeira…/.test(busy.state) && /0 de 5\.000 apagadas/.test(busy.state) && busy.head.sub === 'Esvaziando… 0 de 5.000' && busy.rows === 0 && busy.open == null && !!b && b.disabled && b.focused, busy);
  const role = await js(`(() => { const n = document.querySelector('#list .list-state'); return n ? [n.getAttribute('role'), n.getAttribute('aria-live')] : null; })()`);
  const listBefore = listCalls('Trash').length;
  await scrollEnd();
  send('changed', { folder: 'Trash' });
  await sleep(600);
  check('durante: o progresso é role=status/aria-live; rolar e o changed da Lixeira não pedem página nem trazem linhas de volta', JSON.stringify(role) === '["status","polite"]' && listCalls('Trash').length === listBefore && (await rowCount()) === 0, { role, lists: listCalls('Trash').length - listBefore });
  s = await waitSmoke((x) => x.emptying && x.emptying.done >= 2000);
  const mid = await listStateText();
  check('entre as fatias o progresso anda (2.000 de 5.000)', /2\.000 de 5\.000 apagadas/.test(mid) || /4\.000 de 5\.000 apagadas/.test(mid), mid);
  s = await waitSmoke((x) => !x.emptying, 10000);
  await settle();
  s = await smoke();
  const runs = emptyCalls(mark).filter((p) => !p.dryRun);
  b = await emptyBtn();
  check('as fatias vão com o escopo do plano (expect, maxUid, uidValidity) até não sobrar nada: 3 de 2000', runs.length === 3 && runs.every((p) => JSON.stringify(p) === `{"folder":"Trash","expect":5000,"maxUid":5000,"uidValidity":"1","box":"${TEST_BOX}"}`), runs);
  check('fim: "Lixeira esvaziada · 5.000 mensagens apagadas para sempre · 1 que chegou depois ficou"; a lista recarrega com a que chegou; o foco continua no Esvaziar', s.toasts.includes('Lixeira esvaziada · 5.000 mensagens apagadas para sempre · 1 que chegou depois ficou') && listCalls('Trash').length > listBefore && JSON.stringify(s.messages.map((x) => x.uid)) === '[5001]' && !s.busyFolders.length && (await folderCount('Trash')) !== 'Esvaziando…' && !!b && !b.disabled && b.focused, { toasts: s.toasts, uids: s.messages.map((x) => x.uid), b });
  // Spam: os textos dele; sem subpastas, sem a nota; vazio no fim, o botão some
  await openFolder('Junk');
  b = await emptyBtn();
  mark = calls.length;
  m.slices = 0;
  m.arrive = 0;
  m.emptyDelay = 0;
  await js(`document.querySelector('#list-head .empty-folder').focus(); true`);
  await click('#list-head .empty-folder');
  await settle();
  cs = await confirmState();
  check('Spam: "Esvaziar Spam"; confirmação "Esvaziar o Spam?" com "As 3 mensagens do Spam…" e sem a nota das subpastas', !!b && b.label === SPAM_LABEL && cs.title === 'Esvaziar o Spam?' && cs.text === 'As 3 mensagens do Spam serão apagadas do servidor para sempre. Não dá para desfazer.' && cs.detail === null && cs.ok === 'Esvaziar Spam', { b, cs });
  await click('#confirm-ok');
  await waitSmoke((x) => !x.emptying);
  await settle();
  s = await smoke();
  const focusEnd = await js(`document.activeElement && document.activeElement.id`);
  check('Spam esvaziado: "Spam esvaziado · 3 mensagens apagadas para sempre"; a lista vazia e sem o botão (o foco que estava nele vai para a lista)', s.toasts.includes('Spam esvaziado · 3 mensagens apagadas para sempre') && (await rowCount()) === 0 && !s.listTools.some((l) => /^Esvaziar/.test(l)) && focusEnd === 'list', { toasts: s.toasts, tools: s.listTools, focusEnd });
  await rowMore('Junk');
  const junkAfter = (await smoke()).menu;
  await key('Escape', {}, '.popmenu');
  check('... e o menu do Spam vazio não oferece esvaziar', JSON.stringify(junkAfter && junkAfter.items) === '["Marcar todas como lidas"]', junkAfter);
}

// 68. Esvaziar: plano vazio, servidor que não apaga, erro no meio + Continuar, canceled, editor que encaminha, modal
// aberto quando o plano chega, trocar de pasta durante
async function scenario68() {
  console.log('== 68. esvaziar: já vazia, sem permissão, erro no meio com Continuar, canceled, encaminhar, modal aberto, trocar de pasta');
  const m = emptyModel();
  // O Spam com a contagem desconhecida: o menu oferece; o plano diz 0
  m.folders.find((f) => f.path === 'Junk').total = null;
  m.data.Junk.uids = [];
  await fresh(m);
  let mark = calls.length;
  await rowMore('Junk');
  const offered = ((await smoke()).menu || { items: [] }).items.includes('Esvaziar Spam…');
  await menuPick('Esvaziar Spam…');
  await settle();
  let s = await smoke();
  check('plano com 0: "O Spam já está vazio.", sem confirmação nem fatia', s.toasts.includes('O Spam já está vazio.') && s.modal === null && emptyCalls(mark).length === 1 && emptyCalls(mark)[0].dryRun === true, { offered, toasts: s.toasts, modal: s.modal, calls: emptyCalls(mark) });
  // Servidor que não deixa apagar (READ-ONLY ou sem \Deleted)
  m.plan = { Trash: { canDelete: false } };
  await openFolder('Trash');
  mark = calls.length;
  await click('#list-head .empty-folder');
  await settle();
  s = await smoke();
  check('canDelete false: aviso "Este servidor não deixa apagar mensagens nesta pasta.", sem confirmação nem fatia', s.toasts.includes('Este servidor não deixa apagar mensagens nesta pasta.') && s.modal === null && emptyCalls(mark).length === 1, { toasts: s.toasts, modal: s.modal });
  m.plan = null;
  // Erro na 2ª fatia (a conexão caiu): aviso fixo com o progresso e "Continuar", que segue sem perguntar
  m.slices = 0;
  m.emptyFail = (n) => (n === 2 ? { code: 'offline', message: 'A conexão com o servidor caiu. Tente de novo.' } : null);
  mark = calls.length;
  await click('#list-head .empty-folder');
  await settle();
  await click('#confirm-ok');
  s = await waitSmoke((x) => !x.emptying && x.toasts.some((t) => /^Não foi possível/.test(t)));
  await settle();
  s = await smoke();
  const failText = 'Não foi possível terminar de esvaziar a Lixeira: A conexão com o servidor caiu. Tente de novo. · 2.000 de 5.000 já saíram';
  const action = await js(`(() => { const t = Array.from(document.querySelectorAll('#toasts .toast')).find((n) => /terminar de esvaziar/.test(n.textContent)); return t ? { action: (t.querySelector('.toast-action') || {}).textContent || null, sticky: t.classList.contains('sticky') } : null; })()`);
  check('erro no meio: aviso fixo "… · 2.000 de 5.000 já saíram" com "Continuar"; a lista recarrega (as que ficaram)', s.toasts.includes(failText) && !!action && action.action === 'Continuar' && action.sticky && !s.emptying && !s.busyFolders.length && s.messages.length > 0, { toasts: s.toasts, action, n: s.messages.length });
  m.emptyFail = null;
  mark = calls.length;
  await js(`Array.from(document.querySelectorAll('#toasts .toast')).find((n) => /terminar de esvaziar/.test(n.textContent)).querySelector('.toast-action').click(); true`);
  await sleep(100);
  const resumedModal = (await smoke()).modal;
  s = await waitSmoke((x) => !x.emptying);
  await settle();
  s = await smoke();
  const resumed = emptyCalls(mark);
  check('Continuar: sem confirmar de novo, o mesmo escopo (sem plano novo) e o progresso continua do que já saiu (5.000 no fim)', resumedModal === null && resumed.length >= 1 && resumed.every((p) => JSON.stringify(p) === `{"folder":"Trash","expect":5000,"maxUid":5000,"uidValidity":"1","box":"${TEST_BOX}"}`) && s.toasts.includes('Lixeira esvaziada · 5.000 mensagens apagadas para sempre') && s.messages.length === 0, { resumedModal, resumed, toasts: s.toasts });
  // canceled (a pasta mudou desde a confirmação): só o aviso, sem Continuar
  m.data.Trash.uids = range(1, 10);
  m.folders.find((f) => f.path === 'Trash').total = 10;
  await changed('Trash');
  m.slices = 0;
  m.emptyFail = () => ({ code: 'canceled', message: 'A Lixeira mudou no servidor desde a confirmação. Confira e tente de novo.' });
  await click('#list-head .empty-folder');
  await settle();
  await click('#confirm-ok');
  s = await waitSmoke((x) => !x.emptying && x.toasts.includes('A Lixeira mudou no servidor desde a confirmação. Confira e tente de novo.'));
  const canceledAction = await js(`(() => { const t = Array.from(document.querySelectorAll('#toasts .toast')).find((n) => /A Lixeira mudou/.test(n.textContent)); return t ? !!t.querySelector('.toast-action') : null; })()`);
  check('canceled: o aviso do motor como veio e sem "Continuar"', s.toasts.includes('A Lixeira mudou no servidor desde a confirmação. Confira e tente de novo.') && canceledAction === false, { toasts: s.toasts, canceledAction });
  m.emptyFail = null;
  await settle();
  // Editor que encaminha uma mensagem da Lixeira (os anexos do original são lidos no envio): aviso e nenhum pedido
  await js(`openCompose({ mode: 'forward', subject: 'Enc: x', text: '', forward: { folder: 'Trash', uid: 5, count: 1 } }); true`);
  mark = calls.length;
  await click('#list-head .empty-folder');
  await settle();
  s = await smoke();
  check('editor encaminhando da Lixeira: "Envie ou descarte o e-mail que encaminha uma mensagem da Lixeira antes de esvaziá-la." e nenhum pedido', s.toasts.includes('Envie ou descarte o e-mail que encaminha uma mensagem da Lixeira antes de esvaziá-la.') && emptyCalls(mark).length === 0 && s.modal === null, { toasts: s.toasts, calls: emptyCalls(mark) });
  await js(`state.compose = null; composeEl().hidden = true; true`);
  // Um modal aberto enquanto o plano vinha: fica aberto, o esvaziar avisa
  m.planDelay = 600;
  mark = calls.length;
  await click('#list-head .empty-folder');
  await sleep(100);
  await click('#folders .folder-add');
  await settle();
  s = await smoke();
  check('modal aberto quando o plano chega: o modal fica e o aviso diz para fechar', s.modal === 'folder-create' && s.toasts.includes('Para esvaziar a Lixeira, feche a janela aberta e tente de novo.') && emptyCalls(mark).filter((p) => !p.dryRun).length === 0, { modal: s.modal, toasts: s.toasts });
  await key('Escape');
  m.planDelay = 0;
  // Trocar de pasta durante: o esvaziamento continua; a pasta diz "Esvaziando…"; outro esvaziar espera (as fatias ficam
  // pendentes o tempo todo: aqui o settle não serve, espera pelo estado da tela)
  m.slices = 0;
  m.emptySlice = 1;
  m.emptyDelay = 500;
  m.data.Junk.uids = [1, 2, 3];
  await click('#list-head .empty-folder');
  await settle();
  await click('#confirm-ok');
  await sleep(100);
  await click('button.folder[data-path="INBOX"]');
  s = await waitSmoke((x) => x.folder === 'INBOX' && !x.loading && x.messages.length > 0);
  const away = { folder: s.folder, emptying: s.emptying, rows: await rowCount(), count: await folderCount('Trash'), tools: s.listTools };
  await click('button.folder[data-path="Junk"]');
  s = await waitSmoke((x) => x.folder === 'Junk' && !x.loading && x.messages.length > 0);
  await sleep(100);
  await click('#list-head .empty-folder');
  await sleep(150);
  s = await smoke();
  const waitToast = s.toasts.includes('Espere terminar de esvaziar a Lixeira.');
  const junkBtn = await emptyBtn();
  check('trocar de pasta durante: a Entrada abre com as linhas, a Lixeira segue "Esvaziando…"; no Spam o Esvaziar está ocupado e avisa "Espere terminar de esvaziar a Lixeira."', away.folder === 'INBOX' && !!away.emptying && away.rows > 0 && away.count === 'Esvaziando…' && !away.tools.some((l) => /^Esvaziar/.test(l)) && waitToast && !!junkBtn && junkBtn.disabled && s.modal === null, { away, waitToast, junkBtn, modal: s.modal });
  await click('button.folder[data-path="Trash"]');
  await sleep(300);
  const back = { state: await listStateText(), folder: (await smoke()).folder, emptying: !!(await smoke()).emptying };
  s = await waitSmoke((x) => !x.emptying, 10000);
  await settle();
  s = await smoke();
  check('a Lixeira que está esvaziando abre (mostra o progresso) e o fim chega nela: toast e lista vazia', back.folder === 'Trash' && back.emptying && /Esvaziando a Lixeira…/.test(back.state) && s.toasts.includes('Lixeira esvaziada · 10 mensagens apagadas para sempre') && (await rowCount()) === 0, { back, toasts: s.toasts });
  // A contagem do painel velha (0: o servidor ainda não contou as 3 que chegaram ao Spam): a página aberta corrige a
  // contagem e o menu da pasta volta a oferecer
  m.folders.find((f) => f.path === 'Junk').total = 0;
  await click('#list-head .refresh');
  await sleep(1500); // a recarga das pastas tem 1,2 s de espera
  await settle();
  const stale = await js(`state.folders.find((f) => f.path === 'Junk').total`);
  await click('button.folder[data-path="Junk"]');
  await waitSmoke((x) => x.folder === 'Junk' && !x.loading && x.messages.length === 3);
  await rowMore('Junk');
  const junkMenu = (await smoke()).menu;
  await key('Escape', {}, '.popmenu');
  check('contagem do painel velha (0) e o Spam com 3 na página: o menu oferece "Esvaziar Spam…"', stale === 0 && !!junkMenu && junkMenu.items.includes('Esvaziar Spam…'), { stale, junkMenu });
}

// 69. "Desfazer" em todo mover (1.7)
const undoState = () => js(`(() => ({ undo: window.__mailSmoke.state().undo, toasts: Array.from(document.querySelectorAll('#toasts .toast:not(.leaving)'), (t) => ({ text: t.querySelector('.toast-text').textContent, undo: !!t.querySelector('.toast-action'), error: t.classList.contains('error') })) }))()`);
const clickUndo = (text) => js(`(() => { const t = Array.from(document.querySelectorAll('#toasts .toast:not(.leaving)')).reverse().find((n) => n.querySelector('.toast-text').textContent === ${JSON.stringify(text)} && n.querySelector('.toast-action')); if (!t) return false; t.querySelector('.toast-action').click(); return true; })()`);
async function archiveRow(uid) {
  await click(`#list .msg[data-uid="${uid}"]`);
  await settle(300);
  await key('e', {}, 'body');
  await settle(300);
}
async function scenario69() {
  console.log('== 69. "Desfazer" em todo mover: o aviso com o botão, o move de volta pelo mapa, ⌘Z/Ctrl+Z e o aviso que sai');
  const MAC = process.platform === 'darwin';
  const UNDO = MAC ? { metaKey: true } : { ctrlKey: true };
  const m = { folders: FOLDERS, data: { INBOX: INBOX(), Big: { uids: range(1, 120) } }, openable: true };
  await fresh(m);
  let mark = calls.length;
  await archiveRow(10);
  let mv = callsOf('move', mark).pop();
  let u = await undoState();
  check('E numa mensagem: move { INBOX, [10], archive } e o aviso "Arquivada" (o texto da 1.6.0) com "Desfazer"; o ⌘Z aciona esse', !!mv && mv.params.folder === 'INBOX' && JSON.stringify(mv.params.uids) === '[10]' && mv.params.to === 'archive' && !('uidValidity' in mv.params) && u.toasts.some((t) => t.text === 'Arquivada' && t.undo) && u.undo === 'Arquivada', { mv: mv && mv.params, u });
  mark = calls.length;
  const inboxLists = listCalls('INBOX').length;
  await key('z', UNDO, 'body');
  await settle();
  mv = callsOf('move', mark);
  u = await undoState();
  check(`${MAC ? '⌘Z' : 'Ctrl+Z'}: um move de volta — { folder: Archive, uids: [1000] (as do mapa), to: { folder: INBOX }, uidValidity: "5", box (a do mover) }`, mv.length === 1 && JSON.stringify(mv[0].params) === JSON.stringify({ folder: 'Archive', uids: [1000], to: { folder: 'INBOX' }, uidValidity: '5', box: TEST_BOX }), mv.map((c) => c.params));
  check('... "Mensagem de volta a “Entrada”", o "Arquivada" sai, nada mais para o ⌘Z e a Entrada recarrega', u.toasts.some((t) => t.text === 'Mensagem de volta a “Entrada”' && !t.undo && !t.error) && !u.toasts.some((t) => t.text === 'Arquivada') && u.undo === null && listCalls('INBOX').length > inboxLists, { u, lists: listCalls('INBOX').length - inboxLists });
  mark = calls.length;
  await key('z', UNDO, 'body');
  await settle(300);
  check('⌘Z de novo, sem "Desfazer" à vista: nada vai ao motor', callsOf('move', mark).length === 0, callsOf('move', mark).map((c) => c.params));

  // O botão (clique) e o ⌘Z depois de o aviso sair sozinho (8 s)
  await archiveRow(9);
  const dest9 = m.nextMoveUid - 1; // a UID que o modelo deu à 9 no Arquivo (cada move do modelo, a volta também, gasta uma)
  mark = calls.length;
  const clicked = await clickUndo('Arquivada');
  await settle();
  mv = callsOf('move', mark);
  check(`clique no "Desfazer": o mesmo move de volta (uids [${dest9}], as do mapa da 9)`, clicked && mv.length === 1 && mv[0].params.folder === 'Archive' && JSON.stringify(mv[0].params.uids) === JSON.stringify([dest9]) && JSON.stringify(mv[0].params.to) === '{"folder":"INBOX"}', mv.map((c) => c.params));
  await archiveRow(8);
  u = await undoState();
  const before8 = u.undo;
  await sleep(8400);
  u = await undoState();
  mark = calls.length;
  await key('z', UNDO, 'body');
  await settle(300);
  check('o aviso sai sozinho em 8 s (não em 3,5 s) e o ⌘Z depois disso não faz nada', before8 === 'Arquivada' && u.undo === null && !u.toasts.some((t) => t.text === 'Arquivada') && callsOf('move', mark).length === 0, { before8, u, moves: callsOf('move', mark).map((c) => c.params) });

  // Quatro arquivar seguidos: o 4º aviso empurra o 1º (até 3 à vista); o ⌘Z desfaz o 4º e depois o 3º
  mark = calls.length;
  const dests = [];
  for (const uid of [7, 6, 5, 4]) {
    await archiveRow(uid);
    dests.push(m.nextMoveUid - 1);
  }
  const moved4 = callsOf('move', mark).map((c) => c.params.uids[0]);
  u = await undoState();
  const withUndo = u.toasts.filter((t) => t.text === 'Arquivada' && t.undo).length;
  mark = calls.length;
  await key('z', UNDO, 'body');
  await settle(300);
  const first = callsOf('move', mark).map((c) => c.params);
  const after1 = await undoState();
  mark = calls.length;
  await key('z', UNDO, 'body');
  await settle(300);
  const second = callsOf('move', mark).map((c) => c.params);
  check('quatro arquivar: só 3 avisos "Arquivada" com "Desfazer" (o 1º saiu); o ⌘Z desfaz o 4º, o seguinte vale para o 3º', moved4.join() === '7,6,5,4' && withUndo === 3 && first.length === 1 && JSON.stringify(first[0].uids) === JSON.stringify([dests[3]]) && after1.undo === 'Arquivada' && second.length === 1 && JSON.stringify(second[0].uids) === JSON.stringify([dests[2]]), { moved4, dests, withUndo, first, after1: after1.undo, second });

  // Teclas que não são o ⌘Z: num campo de texto, com Shift (refazer), com o menu aberto, ⌃Z no Mac
  await archiveRow(3);
  mark = calls.length;
  await js(`document.getElementById('search').focus()`);
  await key('z', UNDO);
  await js(`document.getElementById('search').blur()`);
  await key('z', { ...UNDO, shiftKey: true }, 'body');
  await key('z', { ...UNDO, altKey: true }, 'body');
  if (MAC) await key('z', { ctrlKey: true }, 'body');
  await key('z', { ...UNDO, repeat: true }, 'body');
  await click('#list .msg[data-uid="2"]');
  await settle(300);
  await js(`document.querySelector('#list .msg[data-uid="2"]').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 60, clientY: 60 }))`);
  await sleep(150);
  const menuOpen = !!(await smoke()).menu;
  await key('z', UNDO, 'body');
  await key('Escape', {}, '.popmenu');
  await settle(300);
  u = await undoState();
  check(`${MAC ? '⌘Z' : 'Ctrl+Z'} na busca, com Shift, com Alt, ${MAC ? '⌃Z, ' : ''}segurado ou com o menu aberto: nada vai ao motor e o "Desfazer" continua`, callsOf('move', mark).length === 0 && menuOpen && u.undo === 'Arquivada', { moves: callsOf('move', mark).map((c) => c.params), menuOpen, undo: u.undo });

  // Mover para uma pasta (V) também tem "Desfazer"; o texto da volta diz a pasta de origem
  await openFolder('Big');
  mark = calls.length;
  await click('#list .msg[data-uid="120"]');
  await settle(300);
  await js(`document.body.focus()`);
  await key('v', {}, '#list');
  await sleep(200);
  const picked = await js(`(() => { const i = Array.from(document.querySelectorAll('#folder-pick-list .fpick-opt')).find((n) => n.dataset.path === 'INBOX'); if (i) i.click(); return !!i; })()`);
  await settle();
  mv = callsOf('move', mark).pop();
  u = await undoState();
  const movedText = u.toasts.find((t) => /^Movida para/.test(t.text));
  mark = calls.length;
  const bigLists = listCalls('Big').length;
  await clickUndo(movedText ? movedText.text : '');
  await settle();
  const back = callsOf('move', mark).pop();
  u = await undoState();
  check('V para a Entrada: "Movida para “Entrada”" com "Desfazer"; o clique volta para Big ("Mensagem de volta a “Big”") e a lista de Big recarrega', picked && !!mv && JSON.stringify(mv.params.to) === '{"folder":"INBOX"}' && !!movedText && movedText.undo && !!back && back.params.folder === 'INBOX' && JSON.stringify(back.params.to) === '{"folder":"Big"}' && u.toasts.some((t) => t.text === 'Mensagem de volta a “Big”') && listCalls('Big').length > bigLists, { mv: mv && mv.params, movedText, back: back && back.params, toasts: u.toasts });

  // Conversa: "Conversa arquivada" com "Desfazer"; a volta leva as 4 e diz "Conversa de volta a “Entrada”"
  await fresh(convModel());
  await openConvRow();
  mark = calls.length;
  await key('e', {}, 'body');
  await settle();
  mv = callsOf('move', mark).pop();
  u = await undoState();
  mark = calls.length;
  await key('z', UNDO, 'body');
  await settle();
  const convBack = callsOf('move', mark).pop();
  const u2 = await undoState();
  check('conversa: "Conversa arquivada" com "Desfazer"; o ⌘Z manda as 4 do mapa de volta e "Conversa de volta a “Entrada”"', !!mv && mv.params.uids.length === 4 && u.toasts.some((t) => t.text === 'Conversa arquivada' && t.undo) && !!convBack && convBack.params.folder === 'Archive' && JSON.stringify(convBack.params.uids) === '[1000,1001,1002,1003]' && convBack.params.uidValidity === '5' && u2.toasts.some((t) => t.text === 'Conversa de volta a “Entrada”'), { mv: mv && mv.params, back: convBack && convBack.params, u: u.toasts, u2: u2.toasts });

  // Sem mapa (servidor sem UIDPLUS): o aviso sem botão e o ⌘Z não faz nada
  await fresh({ ...m, moveMap: false });
  await archiveRow(10);
  u = await undoState();
  mark = calls.length;
  await key('z', UNDO, 'body');
  await settle(300);
  check('sem mapa: "Arquivada" sem "Desfazer", undo null e o ⌘Z não manda nada', u.toasts.some((t) => t.text === 'Arquivada' && !t.undo) && u.undo === null && callsOf('move', mark).length === 0, { u, moves: callsOf('move', mark).map((c) => c.params) });

  // Erros da volta: stale (o texto do motor), mapa vazio, outro erro
  const answers = [];
  await fresh({
    ...m,
    handlers: {
      move: async (p) => {
        if (!p.uidValidity) return { ok: true, value: { to: 'Archive', uidValidity: '5', map: p.uids.map((x) => [x, x + 500]), box: TEST_BOX } };
        return answers.shift();
      },
    },
  });
  const tries = [
    [{ ok: false, error: { code: 'stale', message: 'Não dá mais para desfazer: a pasta mudou no servidor.' } }, 'Não dá mais para desfazer: a pasta mudou no servidor.'],
    [{ ok: true, value: { to: 'INBOX', uidValidity: null, map: [] } }, 'Nada para desfazer: as mensagens já não estão lá.'],
    [{ ok: false, error: { code: 'offline', message: 'Sem conexão com o servidor de e-mail no momento.' } }, 'Não foi possível desfazer: Sem conexão com o servidor de e-mail no momento.'],
  ];
  const seen = [];
  for (const [uid, [answer, text]] of [10, 9, 8].map((x, i) => [x, tries[i]])) {
    await archiveRow(uid);
    answers.push(answer);
    await key('z', UNDO, 'body');
    await settle(300);
    u = await undoState();
    seen.push({ want: text, ok: u.toasts.some((t) => t.text === text && t.error) });
  }
  check('volta recusada: stale com o texto do motor, mapa vazio "Nada para desfazer: as mensagens já não estão lá." e outro erro "Não foi possível desfazer: …" (avisos de erro)', seen.every((x) => x.ok), seen);

  // Linux/Windows: Ctrl+Z (o ⌘ não conta)
  await fresh({ ...m, info: { platform: 'linux' } });
  await archiveRow(10);
  mark = calls.length;
  await key('z', { metaKey: true }, 'body');
  await settle(300);
  const metaMoves = callsOf('move', mark).length;
  await key('z', { ctrlKey: true }, 'body');
  await settle(300);
  mv = callsOf('move', mark);
  check('linux: ⌘(Super)+Z não age; Ctrl+Z desfaz', metaMoves === 0 && mv.length === 1 && mv[0].params.folder === 'Archive' && mv[0].params.uidValidity === '5', { metaMoves, mv: mv.map((c) => c.params) });
}

// ---------- seleção múltipla (1.7) ----------
const SEL_MODEL = (extra = {}) => ({ folders: FOLDERS, data: { INBOX: INBOX(), Big: { uids: range(1, 120) } }, openable: true, conversations: false, ...extra });
const rowPoint = (uid, part = '.msg-main') => js(`(() => { const r = document.querySelector('#list .msg[data-uid="${uid}"]'); if (!r) return null; const n = r.querySelector(${JSON.stringify(part)}) || r; const q = n.getBoundingClientRect(); return { x: Math.round(q.left + q.width / 2), y: Math.round(q.top + q.height / 2) }; })()`);
/** Clique de verdade (sendInputEvent, com os modificadores) no meio de uma parte da linha. */
async function realClick(uid, modifiers = [], part = '.msg-main') {
  const p = await rowPoint(uid, part);
  if (!p) return false;
  win.webContents.sendInputEvent({ type: 'mouseDown', x: p.x, y: p.y, button: 'left', clickCount: 1, modifiers });
  win.webContents.sendInputEvent({ type: 'mouseUp', x: p.x, y: p.y, button: 'left', clickCount: 1, modifiers });
  await sleep(200);
  return true;
}
/** O click que o JavaScript (e os leitores de tela) mandam, com os modificadores pedidos. */
const synthClick = (uid, opts = {}, part = '.msg-main') => js(`(() => { const r = document.querySelector('#list .msg[data-uid="${uid}"]'); if (!r) return false; const n = r.querySelector(${JSON.stringify(part)}) || r; n.dispatchEvent(new MouseEvent('click', Object.assign({ bubbles: true, cancelable: true, view: window }, ${JSON.stringify(opts)}))); return true; })()`);
/**
 * ⌘-clique (Mac) / Ctrl-clique (Win/Linux) de verdade. No Mac o Blink faz do Ctrl+botão esquerdo um botão direito
 * (mousedown, contextmenu, mouseup, sem click — medido com sendInputEvent): o Ctrl-clique do Win/Linux só sai de verdade
 * fora do Mac; no Mac ele vai sintético.
 */
async function modClick(uid, mac, part = '.msg-main') {
  if (mac) return realClick(uid, ['meta'], part);
  if (process.platform !== 'darwin') return realClick(uid, ['control'], part);
  await synthClick(uid, { ctrlKey: true }, part);
  await sleep(100);
  return true;
}
/** keydown sintético → se a tela fez preventDefault (o menu Editar não age). */
const keyPrevented = (k, opts = {}, selector = null) => js(`(() => { const t = ${selector ? `document.querySelector(${JSON.stringify(selector)})` : 'document.activeElement || document.body'}; const e = new KeyboardEvent('keydown', Object.assign({ key: ${JSON.stringify(k)}, bubbles: true, cancelable: true }, ${JSON.stringify(opts)})); t.dispatchEvent(e); return e.defaultPrevented; })()`);
const opensSince = (mark) => callsOf('open', mark).map((c) => c.params.uid);
const selView = () => js(`(() => {
  const s = window.__mailSmoke.state();
  const list = document.getElementById('list');
  const rows = Array.from(list.querySelectorAll('.msg[data-uid]'));
  const st = document.getElementById('sel-status');
  const box = document.querySelector('#list-head .sel-all');
  return {
    sel: s.selection || { mode: false, count: 0, uids: [], cursor: null, anchor: null },
    panel: s.selPanel || null,
    open: s.openUid,
    reading: document.body.classList.contains('reading'),
    selecting: list.classList.contains('selecting'),
    multi: list.getAttribute('aria-multiselectable'),
    active: list.getAttribute('aria-activedescendant'),
    ariaSel: rows.filter((r) => r.getAttribute('aria-selected') === 'true').map((r) => Number(r.dataset.uid)).sort((a, b) => a - b),
    cursorRows: rows.filter((r) => r.classList.contains('cursor')).map((r) => Number(r.dataset.uid)),
    head: { title: (document.querySelector('#list-head h2') || {}).textContent || '', sub: (document.querySelector('#list-head .list-sub') || {}).textContent || '' },
    tools: s.listTools,
    allBox: box ? box.getAttribute('aria-checked') : null,
    toolbar: (document.querySelector('#reader #reader-actions') || { getAttribute: () => null }).getAttribute('aria-label'),
    empty: (document.querySelector('#reader .reader-empty') || {}).textContent || '',
    status: st ? { text: st.textContent, role: st.getAttribute('role'), live: st.getAttribute('aria-live') } : null,
  };
})()`);
/** A caixa da linha à vista e clicável (no modo) ou escondida e sem clique (fora dele). */
const checkShown = (uid) => js(`(() => { const c = document.querySelector('#list .msg[data-uid="${uid}"] .msg-check'); if (!c) return null; const s = getComputedStyle(c); return s.opacity === '1' && s.pointerEvents !== 'none' ? 'on' : s.opacity === '0' && s.pointerEvents === 'none' ? 'off' : 'other'; })()`);
const arr = (a) => JSON.stringify(a);

async function scenario70() {
  console.log('== 70. seleção: Shift/⌘/Ctrl-clique de verdade e sintéticos, caixa, x, Espaço, Shift+setas, ⌘A/Ctrl+A e Esc — nada abre; aria e #sel-status');
  for (const platform of ['darwin', 'linux']) {
    const mac = platform === 'darwin';
    const tag = mac ? 'Mac' : 'Win/Linux';
    const MODKEY = mac ? { metaKey: true } : { ctrlKey: true };
    await fresh(SEL_MODEL({ info: { platform } }));
    // Clique simples abre (1.6.0): a 9
    await realClick(9);
    await settle(300);
    let v = await selView();
    const opened = v.open === 9 && v.reading;
    const mark = calls.length;
    await realClick(7, ['shift']);
    await settle(300);
    v = await selView();
    check(`${tag}: Shift-clique de verdade na 7 com a 9 aberta marca 9, 8 e 7 sem abrir; a 9 fecha (o leitor vira o painel) e o modo liga`, opened && v.sel.mode && arr(v.sel.uids) === '[7,8,9]' && v.open === null && !v.reading && v.selecting && !opensSince(mark).length && v.sel.anchor === 9 && v.sel.cursor === 7, v);
    check(`${tag}: aria — a lista é multiselectable, aria-selected = as marcadas, aria-activedescendant = o cursor (msg-u-7, a única com .cursor)`, v.multi === 'true' && arr(v.ariaSel) === '[7,8,9]' && v.active === 'msg-u-7' && arr(v.cursorRows) === '[7]', { multi: v.multi, ariaSel: v.ariaSel, active: v.active, cursorRows: v.cursorRows });
    check(`${tag}: cabeçalho "3 mensagens selecionadas" / "em Entrada" e o painel com o mesmo título`, v.head.title === '3 mensagens selecionadas' && v.head.sub === 'em Entrada' && !!v.panel && v.panel.title === '3 mensagens selecionadas', { head: v.head, panel: v.panel });
    await sleep(450);
    v = await selView();
    check(`${tag}: #sel-status (role=status, aria-live=polite) diz "3 selecionadas" depois de 300 ms; nenhum aviso visual`, !!v.status && v.status.text === '3 selecionadas' && v.status.role === 'status' && v.status.live === 'polite' && !(await smoke()).toasts.length, v.status);
    // ⌘/Ctrl-clique alterna
    await modClick(10, mac);
    await modClick(8, mac);
    await settle(300);
    v = await selView();
    check(`${tag}: ${mac ? '⌘' : 'Ctrl'}-clique marca a 10 e desmarca a 8, sem abrir (cursor e âncora na 8)`, arr(v.sel.uids) === '[7,9,10]' && v.sel.cursor === 8 && v.sel.anchor === 8 && v.open === null && !opensSince(mark).length, v.sel);
    // Shift-clique estende da âncora sem desfazer o que já estava marcado
    await realClick(6, ['shift']);
    await settle(300);
    v = await selView();
    check(`${tag}: Shift-clique na 6 estende da âncora (8) sem desfazer a 10: 6 a 10`, arr(v.sel.uids) === '[6,7,8,9,10]' && v.sel.cursor === 6 && v.sel.anchor === 8 && !opensSince(mark).length, v.sel);
    // A caixa (no modo, por cima do avatar) alterna
    const boxOn = await checkShown(6);
    await realClick(6, [], '.msg-check');
    await settle(300);
    v = await selView();
    check(`${tag}: no modo a caixa aparece sobre o avatar e o clique de verdade nela desmarca a 6 (sem abrir)`, boxOn === 'on' && arr(v.sel.uids) === '[7,8,9,10]' && v.open === null && !opensSince(mark).length, { boxOn, sel: v.sel });
    // Teclado: x e Espaço alternam o cursor; j só anda
    await js(`document.getElementById('list').focus(); true`);
    const xPrev = await keyPrevented('x');
    const afterX = (await selView()).sel.uids;
    const spPrev = await keyPrevented(' ');
    const afterSp = (await selView()).sel.uids;
    check(`${tag}: x e Espaço alternam a linha do cursor (6) no modo; o Espaço não rola a lista (preventDefault)`, arr(afterX) === '[6,7,8,9,10]' && arr(afterSp) === '[7,8,9,10]' && xPrev && spPrev, { afterX, afterSp, xPrev, spPrev });
    await key('j');
    await sleep(400);
    await settle(300);
    v = await selView();
    check(`${tag}: j no modo só anda o cursor (6 → 5): não abre nem muda a seleção`, v.sel.cursor === 5 && arr(v.sel.uids) === '[7,8,9,10]' && arr(v.cursorRows) === '[5]' && v.active === 'msg-u-5' && !opensSince(mark).length, v.sel);
    await key('ArrowUp', { shiftKey: true });
    v = await selView();
    check(`${tag}: Shift+↑ estende até a vizinha (a 6) sem desfazer`, arr(v.sel.uids) === '[6,7,8,9,10]' && v.sel.cursor === 6 && !opensSince(mark).length, v.sel);
    // ⌘A/Ctrl+A: as carregadas
    const aPrev = await keyPrevented('a', MODKEY);
    await sleep(450);
    v = await selView();
    check(`${tag}: ${mac ? '⌘A' : 'Ctrl+A'} marca as 10 carregadas (preventDefault: o menu Editar não age), a caixa do cabeçalho fica marcada e o leitor de tela ouve "Todas as 10 carregadas selecionadas"`, aPrev && v.sel.count === 10 && v.allBox === 'true' && !!v.status && v.status.text === 'Todas as 10 carregadas selecionadas' && !opensSince(mark).length, { aPrev, count: v.sel.count, allBox: v.allBox, status: v.status });
    // Esc limpa: o cursor fica escolhido, nada abre
    const escPrev = await keyPrevented('Escape');
    await sleep(450);
    v = await selView();
    check(`${tag}: Esc limpa a seleção (o cursor 6 fica escolhido), nada abre, o leitor diz "Nenhuma mensagem aberta" e o leitor de tela "Seleção limpa"`, escPrev && !v.sel.mode && !v.selecting && v.sel.uids.length === 0 && v.sel.cursor === 6 && arr(v.ariaSel) === '[6]' && /Nenhuma mensagem aberta/.test(v.empty) && v.status.text === 'Seleção limpa' && v.open === null && !opensSince(mark).length && v.multi === 'true', v);
    // Fora do modo: Espaço não marca (nem segura a rolagem); x entra com a escolhida; Shift+↓ entra com a vizinha
    const sp0 = await keyPrevented(' ');
    const off = (await selView()).sel;
    await key('x');
    const withX = (await selView()).sel;
    await key('Escape');
    await key('ArrowDown', { shiftKey: true });
    const withShift = (await selView()).sel;
    await key('Escape');
    check(`${tag}: fora do modo o Espaço não marca nem segura a rolagem; x entra com a escolhida (6); Shift+↓ entra com a 6 e a 5`, !sp0 && !off.mode && withX.mode && arr(withX.uids) === '[6]' && withShift.mode && arr(withShift.uids) === '[5,6]' && withShift.cursor === 5 && !opensSince(mark).length, { sp0, off, withX, withShift });
    // j e logo Shift+J (antes dos 160 ms em que a linha abriria): entrar no modo cancela a abertura
    await key('j');
    await key('J', { shiftKey: true });
    await sleep(500);
    await settle(300);
    v = await selView();
    check(`${tag}: j e logo Shift+J: a 4 não abre (a abertura que vinha é cancelada) e 4 e 3 ficam marcadas`, arr(v.sel.uids) === '[3,4]' && v.open === null && !opensSince(mark).length, { sel: v.sel, opens: opensSince(mark) });
    await key('Escape');
    // Sintéticos: os mesmos gestos
    await synthClick(9, { shiftKey: true });
    const s1 = (await selView()).sel.uids;
    await synthClick(10, MODKEY);
    const s2 = (await selView()).sel.uids;
    await key('Escape', {}, '#list');
    check(`${tag}: cliques sintéticos com Shift (faixa da escolhida, a 3, até a 9) e ${mac ? '⌘' : 'Ctrl'} (alterna a 10) fazem o mesmo, sem abrir`, arr(s1) === '[3,4,5,6,7,8,9]' && arr(s2) === '[3,4,5,6,7,8,9,10]' && !opensSince(mark).length, { s1, s2 });
    // U1: fora do modo a caixa não aparece e o clique no avatar abre, como na 1.6.0
    const boxOff = await checkShown(8);
    const before = calls.length;
    await realClick(8, [], '.msg-av');
    await settle(300);
    v = await selView();
    check(`${tag}: fora do modo a caixa fica escondida (sem clique) e o clique de verdade no avatar abre a mensagem`, boxOff === 'off' && v.open === 8 && !v.sel.mode && opensSince(before).join() === '8', { boxOff, open: v.open, opens: opensSince(before) });
  }
}

async function scenario71() {
  console.log('== 71. seleção: Mac × Win/Linux — Ctrl-clique no Mac é o menu da linha (não marca, não abre); no Win/Linux marca sem menu; ⌃A/Super+A não agem; ⌘A fica com campo, editor e menu');
  // Mac
  await fresh(SEL_MODEL({ info: { platform: 'darwin' } }));
  let mark = calls.length;
  await synthClick(9, { ctrlKey: true });
  await settle(300);
  let s = await smoke();
  const synth = { mode: s.selection && s.selection.mode, open: s.openUid };
  await realClick(8, ['control']);
  await sleep(200);
  s = await smoke();
  check('Mac: o click sintético com Ctrl não marca nem abre; o Ctrl-clique de verdade (o Blink faz dele o botão direito) abre o menu da linha, sem marcar nem abrir', !synth.mode && synth.open === null && !!s.menu && s.menu.label === 'Ações da mensagem' && !(s.selection && s.selection.mode) && s.openUid === null && !opensSince(mark).length, { synth, menu: s.menu && s.menu.label, sel: s.selection, open: s.openUid });
  // ⌘A com o menu aberto fica com o menu
  const inMenu = await keyPrevented('a', { metaKey: true }, 'body');
  await js(`if (state.menu) state.menu.close(); true`);
  await sleep(100);
  // ⌘-clique marca; ⌃A não é o "selecionar tudo"; ⌘A é
  await realClick(9, ['meta']);
  const ctrlA = await keyPrevented('a', { ctrlKey: true }, '#list');
  const c1 = (await selView()).sel.count;
  const cmdA = await keyPrevented('a', { metaKey: true }, '#list');
  let v = await selView();
  check('Mac: ⌘-clique na 9 entra com a escolhida pelo menu (8) e a 9; ⌃A não age (fica para o cursor); ⌘A marca as 10; ⌘A com o menu da linha aberto ficou com o menu', c1 === 2 && !ctrlA && cmdA && v.sel.count === 10 && !inMenu, { c1, ctrlA, cmdA, count: v.sel.count, inMenu });
  check('Mac: a linha de teclas do painel é "Shift+clique estende · ⌘+clique marca · Esc limpa"', !!v.panel && v.panel.keys === 'Shift+clique estende · ⌘+clique marca · Esc limpa', v.panel);
  await key('Escape', {}, '#list');
  v = await selView();
  check('Mac: o leitor vazio ensina "Shift ou ⌘+clique selecionam várias"', /Shift ou ⌘\+clique selecionam várias/.test(v.empty), v.empty);
  // ⌘A no campo de busca e no editor é deles
  const inSearch = await keyPrevented('a', { metaKey: true }, '#search');
  await js(`openCompose({ mode: 'new' }); true`);
  await sleep(200);
  const inCompose = await keyPrevented('a', { metaKey: true }, '#c-body');
  await js(`state.compose = null; composeEl().hidden = true; true`);
  v = await selView();
  check('Mac: ⌘A no campo de busca e no texto do editor fica com eles (sem preventDefault, nada marcado)', !inSearch && !inCompose && !v.sel.mode, { inSearch, inCompose, sel: v.sel });

  // Win/Linux
  await fresh(SEL_MODEL({ info: { platform: 'linux' } }));
  mark = calls.length;
  await modClick(9, false);
  await synthClick(7, { ctrlKey: true });
  await settle(300);
  s = await smoke();
  check('Win/Linux: Ctrl-clique marca a 9 e a 7, sem abrir e sem o menu da linha', !!s.selection && arr(s.selection.uids) === '[7,9]' && s.openUid === null && !s.menu && !opensSince(mark).length, { sel: s.selection, menu: s.menu, open: s.openUid });
  const metaA = await keyPrevented('a', { metaKey: true }, '#list');
  const n1 = (await selView()).sel.count;
  const ctrlA2 = await keyPrevented('a', { ctrlKey: true }, '#list');
  v = await selView();
  check('Win/Linux: Super+A (metaKey) não age; Ctrl+A marca as 10', !metaA && n1 === 2 && ctrlA2 && v.sel.count === 10, { metaA, n1, ctrlA2, count: v.sel.count });
  check('Win/Linux: a linha de teclas do painel é "Shift+clique estende · Ctrl+clique marca · Esc limpa"', !!v.panel && v.panel.keys === 'Shift+clique estende · Ctrl+clique marca · Esc limpa', v.panel);
  await key('Escape', {}, '#list');
  v = await selView();
  check('Win/Linux: o leitor vazio ensina "Shift ou Ctrl+clique selecionam várias"', /Shift ou Ctrl\+clique selecionam várias/.test(v.empty), v.empty);
  // clique com Super (metaKey) não é gesto no Win/Linux: abre, como na 1.6.0
  const before = calls.length;
  await synthClick(6, { metaKey: true });
  await settle(300);
  s = await smoke();
  check('Win/Linux: clique com Super (metaKey) abre a linha, como na 1.6.0', s.openUid === 6 && !s.selection.mode && opensSince(before).join() === '6', { open: s.openUid, opens: opensSince(before) });
}

async function scenario72() {
  console.log('== 72. painel da seleção: título, resumo, notas e "Limpar seleção"; caixa do cabeçalho; Esc; Enter abre o cursor; recarga; coluna única; Agendados sem seleção');
  await fresh(convModel({ info: { platform: 'darwin' } }));
  // Linhas: 17, 16, 15 (conversa 15/13/11), 14, 12
  await realClick(14);
  await settle(300);
  await sleep(400);
  await settle();
  let mark = calls.length;
  await realClick(15, ['meta']);
  await settle(300);
  let v = await selView();
  check('⌘-clique na conversa com a 14 aberta: as duas linhas (a conversa com as carregadas 15, 13 e 11) marcadas, a 14 fecha e nada abre', arr(v.sel.uids) === '[11,13,14,15]' && v.sel.count === 2 && arr(v.sel.rows) === '["u:15","u:14"]' && v.open === null && !v.reading && !opensSince(mark).length, v.sel);
  // 1.7 E8b: a barra ganhou as ações em lote (na E8a era só "Limpar seleção")
  check('painel: "2 conversas selecionadas", "4 mensagens · 2 não lidas · 1 com estrela", a nota das conversas inteiras, a linha de teclas e a barra "Ações das selecionadas" (Limpar seleção, Arquivar, Mover, Spam, Apagar, Lidas, Não lidas, Estrela, Etiquetas)', !!v.panel && v.panel.title === '2 conversas selecionadas' && v.panel.sub === '4 mensagens · 2 não lidas · 1 com estrela' && arr(v.panel.notes) === arr(['As ações valem para as conversas inteiras nesta pasta.']) && v.panel.keys === 'Shift+clique estende · ⌘+clique marca · Esc limpa' && arr(v.panel.actions) === arr(['sel-clear', 'sel-archive', 'sel-move', 'sel-junk', 'sel-delete', 'sel-read', 'sel-unread', 'sel-flag', 'sel-tags']) && v.toolbar === 'Ações das selecionadas', { panel: v.panel, toolbar: v.toolbar });
  check('cabeçalho: "2 conversas selecionadas", "em Entrada · 4 mensagens", a caixa "Selecionar todas as carregadas" (mista) e "Limpar seleção"', v.head.title === '2 conversas selecionadas' && v.head.sub === 'em Entrada · 4 mensagens' && v.allBox === 'mixed' && arr(v.tools) === arr(['Selecionar todas as carregadas', 'Limpar seleção']), { head: v.head, allBox: v.allBox, tools: v.tools });
  // O painel é atualizado no lugar
  await js(`(() => { const p = document.querySelector('#reader .sel-panel'); if (p) p.dataset.probe = '1'; return true; })()`);
  await realClick(17, ['meta']);
  v = await selView();
  const same = await js(`(() => { const p = document.querySelector('#reader .sel-panel'); return !!p && p.dataset.probe === '1'; })()`);
  check('mais uma linha: "3 conversas selecionadas" no mesmo painel (atualizado no lugar, não refeito)', same && !!v.panel && v.panel.title === '3 conversas selecionadas', { same, panel: v.panel });
  // A caixa do cabeçalho: marca todas; de novo, limpa
  await click('#list-head .sel-all');
  v = await selView();
  const all = { count: v.sel.count, box: v.allBox, title: v.panel && v.panel.title, notes: v.panel && v.panel.notes };
  await click('#list-head .sel-all');
  v = await selView();
  check('a caixa do cabeçalho marca as 5 carregadas ("5 conversas selecionadas", marcada; sem "Só as carregadas": não há mais páginas) e, de novo, limpa', all.count === 5 && all.box === 'true' && all.title === '5 conversas selecionadas' && !!all.notes && !all.notes.some((n) => n.startsWith('Só as carregadas')) && !v.sel.mode && /Nenhuma mensagem aberta/.test(v.empty), { all, after: v.sel });
  // "Limpar seleção" do painel: o foco volta à lista
  await realClick(16, ['meta']);
  await click('#reader [data-action="sel-clear"]');
  await sleep(100);
  v = await selView();
  const focus = await js('document.activeElement && document.activeElement.id');
  check('"Limpar seleção" no painel: o modo desliga, o leitor diz "Nenhuma mensagem aberta" (e "Shift ou ⌘+clique selecionam várias") e o foco vai para a lista', !v.sel.mode && /Nenhuma mensagem aberta/.test(v.empty) && /Shift ou ⌘\+clique selecionam várias/.test(v.empty) && focus === 'list' && !opensSince(mark).length, { sel: v.sel, empty: v.empty, focus });
  // Esc no modo: nada abre
  await key('x', {}, '#list');
  const inMode = (await selView()).sel.mode;
  await key('Escape', {}, '#list');
  await sleep(300);
  await settle(300);
  v = await selView();
  check('x e Esc: o modo liga e desliga; nada abre e o leitor fica em "Nenhuma mensagem aberta"', inMode && !v.sel.mode && v.open === null && /Nenhuma mensagem aberta/.test(v.empty) && !opensSince(mark).length, { inMode, sel: v.sel, open: v.open });
  // Enter no modo abre o cursor (e sai do modo)
  await realClick(17, ['meta']);
  await key('j', {}, '#list');
  await sleep(300);
  const quiet = !opensSince(mark).length;
  const before = calls.length;
  await key('Enter', {}, '#list');
  await settle(300);
  v = await selView();
  check('no modo, j só anda e Enter abre a linha do cursor (16) e sai do modo', quiet && opensSince(before).join() === '16' && v.open === 16 && !v.sel.mode && !v.selecting, { quiet, opens: opensSince(before), open: v.open, sel: v.sel });

  // "Só as carregadas": todas as carregadas com mais páginas no servidor
  await fresh(SEL_MODEL({ info: { platform: 'darwin' } }));
  await openFolder('Big');
  await key('a', { metaKey: true }, '#list');
  v = await selView();
  const loaded = (await smoke()).messages.length;
  check(`Big (${loaded} de 120 carregadas): ⌘A = "${loaded} mensagens selecionadas", "em Big" e a nota "Só as carregadas. Role a lista para carregar mais."`, loaded < 120 && v.sel.count === loaded && !!v.panel && v.panel.title === `${loaded} mensagens selecionadas` && v.panel.notes.includes('Só as carregadas. Role a lista para carregar mais.') && v.head.sub === 'em Big', { loaded, count: v.sel.count, panel: v.panel, head: v.head });
  // Recarga: a que sumiu do servidor sai da seleção (e o leitor de tela ouve); UIDVALIDITY nova limpa
  await openFolder('INBOX');
  await key('a', { metaKey: true }, '#list');
  model.data.INBOX.uids = range(1, 9);
  await changed('INBOX');
  await sleep(400);
  v = await selView();
  const gone = { count: v.sel.count, uids: v.sel.uids, status: v.status && v.status.text, title: v.panel && v.panel.title };
  model.data.INBOX.v = '2';
  await changed('INBOX');
  await sleep(400);
  v = await selView();
  check('recarga: a 10 sumiu do servidor e sai da seleção ("1 saiu da seleção", 9 marcadas); com a UIDVALIDITY nova a seleção some ("Seleção limpa") e nada abre', gone.count === 9 && arr(gone.uids) === '[1,2,3,4,5,6,7,8,9]' && gone.status === '1 saiu da seleção' && gone.title === '9 mensagens selecionadas' && !v.sel.mode && v.status.text === 'Seleção limpa' && v.open === null, { gone, after: v.sel, status: v.status });

  // Coluna única (≤ 720 px): entrar no modo tira o leitor (body.reading) e a lista fica à vista
  const [w, h] = win.getSize();
  win.setSize(640, 700);
  await sleep(400);
  await js(`openMessage(8); true`);
  await settle(300);
  const wasReading = await js(`document.body.classList.contains('reading') && document.body.classList.contains('single')`);
  await key('ArrowDown', { shiftKey: true }, 'body');
  v = await selView();
  const listShown = await js(`getComputedStyle(document.getElementById('list-pane')).display !== 'none'`);
  win.setSize(w, h);
  await sleep(400);
  check('coluna única: com a 8 aberta, Shift+↓ entra no modo (8 e 7), tira body.reading (a lista volta à vista) e o cabeçalho mostra a seleção', wasReading && !v.reading && listShown && arr(v.sel.uids) === '[7,8]' && v.head.title === '2 mensagens selecionadas', { wasReading, reading: v.reading, listShown, sel: v.sel, head: v.head });

  // Agendados: sem seleção múltipla
  const store = schedFake([{ id: 'a' }, { id: 'b', sendAt: Date.now() + 7200 * 1000 }]);
  await fresh(schedModel(store, { info: { platform: 'darwin' } }));
  await click('#folders .sched-row .folder');
  await settle();
  await js(`(() => { const n = document.querySelector('#list .msg[data-job="b"] .msg-main'); if (n) n.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, shiftKey: true, metaKey: true })); return true; })()`);
  await settle(300);
  const aPrev = await keyPrevented('a', { metaKey: true }, '#list');
  const xPrev = await keyPrevented('x', {}, '#list');
  const s = await smoke();
  const sch = await js(`({ multi: document.getElementById('list').getAttribute('aria-multiselectable'), checks: Array.from(document.querySelectorAll('#list .msg[data-job] .msg-check')).filter((c) => getComputedStyle(c).display !== 'none').length, rows: document.querySelectorAll('#list .msg[data-job]').length, selecting: document.getElementById('list').classList.contains('selecting') })`);
  check('Agendados: aria-multiselectable="false", sem caixa, Shift/⌘-clique abre o agendado (como antes); ⌘A e x não fazem nada', sch.multi === 'false' && sch.rows === 2 && sch.checks === 0 && !sch.selecting && !!s.schedOpen && s.schedOpen.id === 'b' && !aPrev && !xPrev && !(s.selection && s.selection.mode), { sch, open: s.schedOpen && s.schedOpen.id, aPrev, xPrev });
}

// ---------- 72 (resto) – 83. seleção: ações em lote (1.7) ----------
// Servidor de mentira dos lotes: pastas com UIDs (listPage), flags e campos por pasta:UID (threadId agrupa), e um move
// que move de verdade (UIDs novas no destino a partir do UIDNEXT dele, a UIDVALIDITY dele; stale com outra), para o
// Desfazer e a recarga mostrarem o que voltou. wait[método] atrasa (conta em voo), fail[método](p, n) recusa o n-ésimo.
const BATCH_FOLDERS = [
  { path: 'INBOX', name: 'Entrada', special: 'inbox', level: 0, unseen: 0, total: 0, noselect: false },
  { path: 'Archive', name: 'Arquivo', special: 'archive', level: 0, unseen: 0, total: 0, noselect: false },
  { path: 'Trash', name: 'Lixeira', special: 'trash', level: 0, unseen: 0, total: 0, noselect: false },
  { path: 'Spam', name: 'Spam', special: 'junk', level: 0, unseen: 0, total: 0, noselect: false },
  { path: 'Big', name: 'Big', special: null, level: 0, unseen: 0, total: 0, noselect: false },
];
const SPECIAL_PATH = { archive: 'Archive', trash: 'Trash', junk: 'Spam', inbox: 'INBOX' };
const BATCH_OFFLINE = { code: 'offline', message: 'O servidor de e-mail demorou demais para responder. Tente de novo.' };
function batchModel(extra = {}) {
  const m = {
    folders: BATCH_FOLDERS,
    data: { INBOX: { uids: range(1, 10) }, Archive: { uids: [] }, Trash: { uids: [] }, Spam: { uids: [] }, Big: { uids: [] } },
    openable: true,
    conversations: false,
    flags: {},
    fields: {},
    info: { platform: 'darwin' },
    wait: {},
    fail: {},
    count: {},
    inflight: {},
    maxInflight: {},
    canTagHere: true,
    ...extra,
  };
  for (const f of Object.values(m.data)) f.next = f.next || (f.uids.length ? f.uids[f.uids.length - 1] : 0) + 1;
  const k = (folder, uid) => `${folder}:${uid}`;
  const view = (folder, uid) => ({ ...summary(uid), keywords: [], references: [], inReplyTo: null, reply: false, draft: false, ...(m.fields[k(folder, uid)] || {}), ...(m.flags[k(folder, uid)] || {}) });
  const relocate = (from, u, to, nu) => {
    for (const bag of [m.flags, m.fields]) {
      if (!bag[k(from, u)]) continue;
      bag[k(to, nu)] = bag[k(from, u)];
      delete bag[k(from, u)];
    }
  };
  const run = (method, fn) => async (p) => {
    m.count[method] = (m.count[method] || 0) + 1;
    const n = m.count[method];
    m.inflight[method] = (m.inflight[method] || 0) + 1;
    m.maxInflight[method] = Math.max(m.maxInflight[method] || 0, m.inflight[method]);
    try {
      const w = typeof m.wait[method] === 'function' ? m.wait[method](p, n) : m.wait[method];
      if (w) await sleep(w);
      const f = m.fail[method] && m.fail[method](p, n);
      if (f) return { ok: false, error: f === true ? BATCH_OFFLINE : f };
      return await fn(p, n);
    } finally {
      m.inflight[method]--;
    }
  };
  m.handlers = {
    list: run('list', async (p) => {
      const f = m.data[p.folder];
      if (!f) return { ok: false, error: { code: 'not-found', message: 'A pasta não existe mais no servidor.' } };
      const page = listPage(f, p.folder, p.cursor, m.pageSize || p.limit);
      page.messages = page.messages.map((x) => view(p.folder, x.uid));
      page.unseen = f.uids.filter((u) => (m.flags[k(p.folder, u)] || {}).seen === false).length;
      page.canTag = m.canTagHere;
      return { ok: true, value: page };
    }),
    move: run('move', async (p) => {
      const src = m.data[p.folder];
      const destPath = typeof p.to === 'string' ? SPECIAL_PATH[p.to] : p.to && p.to.folder;
      const dst = m.data[destPath];
      if (!src || !dst) return { ok: false, error: { code: 'not-found', message: 'A pasta não existe mais no servidor.' } };
      if (p.box && p.box !== (m.box || TEST_BOX)) return { ok: false, error: { code: 'stale', message: 'Não dá mais para desfazer: a conta mudou de servidor ou de usuário.' } };
      if (p.uidValidity && p.uidValidity !== (src.v || '1')) return { ok: false, error: { code: 'stale', message: 'Não dá mais para desfazer: a pasta mudou no servidor.' } };
      const map = [];
      for (const u of p.uids.slice().sort((a, b) => a - b)) {
        const i = src.uids.indexOf(u);
        if (i < 0) continue;
        src.uids.splice(i, 1);
        const nu = dst.next++;
        dst.uids.push(nu);
        relocate(p.folder, u, destPath, nu);
        map.push([u, nu]);
      }
      return { ok: true, value: { to: destPath, uidValidity: dst.v || '1', map, box: m.box || TEST_BOX } };
    }),
    setFlags: run('setFlags', async (p) => {
      for (const u of p.uids) {
        const f = (m.flags[k(p.folder, u)] = m.flags[k(p.folder, u)] || {});
        for (const fl of p.add || []) {
          if (fl === '\\Seen') f.seen = true;
          if (fl === '\\Flagged') f.flagged = true;
        }
        for (const fl of p.remove || []) {
          if (fl === '\\Seen') f.seen = false;
          if (fl === '\\Flagged') f.flagged = false;
        }
      }
      return { ok: true, value: null };
    }),
    setTags: run('setTags', async (p) => {
      for (const u of p.uids) {
        const f = (m.fields[k(p.folder, u)] = m.fields[k(p.folder, u)] || {});
        const s = new Set(f.keywords || []);
        for (const kw of p.add || []) s.add(kw);
        for (const kw of p.remove || []) s.delete(kw);
        f.keywords = [...s];
      }
      return { ok: true, value: null };
    }),
    deleteForever: run('deleteForever', async (p) => {
      const src = m.data[p.folder];
      // Como o motor (1.7, seg-2): a caixa ou a UIDVALIDITY da lista que não são as de agora = stale, nada apagado
      if (p.box && p.box !== (m.box || TEST_BOX)) return { ok: false, error: { code: 'stale', message: 'A conta mudou de servidor ou de usuário desde que a lista foi carregada.' } };
      if (p.uidValidity && p.uidValidity !== (src.v || '1')) return { ok: false, error: { code: 'stale', message: 'A pasta mudou no servidor desde que a lista foi carregada.' } };
      for (const u of p.uids) {
        const i = src.uids.indexOf(u);
        if (i >= 0) src.uids.splice(i, 1);
      }
      return { ok: true, value: null };
    }),
    thread: run('thread', async (p) => {
      const f = m.data[p.folder];
      const tid = (u) => (m.fields[k(p.folder, u)] || {}).threadId;
      const ids = new Set(p.uids.map(tid).filter(Boolean));
      const uids = f.uids.filter((u) => p.uids.includes(u) || ids.has(tid(u)));
      const capped = !!m.threadCap && uids.length > m.threadCap;
      const list = (capped ? uids.slice(-m.threadCap) : uids).map((u) => ({ ...view(p.folder, u), folder: p.folder, snippet: '' })).sort((a, b) => b.uid - a.uid);
      return { ok: true, value: { folder: p.folder, messages: list, total: uids.length, capped, method: 'threadid', partial: null } };
    }),
    emptyFolder: run('emptyFolder', async (p) => ({ ok: true, value: { messages: m.data[p.folder].uids.length, maxUid: 9999, uidValidity: '1', canDelete: true, subfolders: 0, box: m.box || TEST_BOX } })),
  };
  m.k = k;
  return m;
}
/** Conversa pelo id do servidor (threadId) nestas UIDs da pasta. */
const threadOn = (m, folder, uids, id) => {
  for (const u of uids) m.fields[`${folder}:${u}`] = { ...(m.fields[`${folder}:${u}`] || {}), threadId: id, subjectKey: `assunto ${id}`, subject: `Assunto ${id}` };
};
const sortNum = (a) => (Array.isArray(a) ? a.slice().sort((x, y) => x - y) : a);
const tools = async () => {
  const s = await smoke();
  return Object.fromEntries(((s.selPanel && s.selPanel.tools) || []).map((t) => [t.action, t]));
};
/** Espera a condição (assíncrona) valer, até max ms. */
async function waitUntil(fn, max = 8000) {
  const end = Date.now() + max;
  while (Date.now() < end) {
    if (await fn()) return true;
    await sleep(40);
  }
  return false;
}
/** Rola a lista até carregar n mensagens (páginas de 50). */
async function loadAll(n) {
  for (let i = 0; i < 40; i++) {
    if ((await smoke()).messages.length >= n) return true;
    await scrollEnd();
    await settle(300);
  }
  return (await smoke()).messages.length >= n;
}
/**
 * Depois de uma ação: o pedido sai da tela numa promessa e chega ao main uns 50 ms depois (o settle sozinho voltaria
 * antes dele); espera um pouco e então o silêncio.
 */
async function after() {
  await sleep(250);
  await settle();
}
const selAll = () => key('a', { metaKey: true }, '#list');
const toastsOf = async () => (await undoState()).toasts;

// 72 (resto). Os botões do painel: títulos, desligados, estrela e as variantes da pasta
async function scenario72rest() {
  console.log('== 72b. painel da seleção: os botões (Arquivar (E), Mover (V), Spam, Apagar, Lidas, Não lidas, Estrela, Etiquetas (L)), desligados e as variantes do Arquivo, do Spam e da Lixeira');
  const m = batchModel({ data: { INBOX: { uids: range(1, 6) }, Archive: { uids: range(1, 3) }, Trash: { uids: range(1, 3) }, Spam: { uids: range(1, 3) }, Big: { uids: [] } }, flags: { 'INBOX:6': { flagged: true }, 'INBOX:5': { seen: false } }, tags: CONV_TAGS });
  await fresh(m);
  await realClick(6, ['meta']);
  let t = await tools();
  check('6 (lida, com estrela) sozinha: "Arquivar (E)", "Mover (V)", "Spam", "Apagar", "Marcar como lidas" desligado, "Marcar como não lidas", "Tirar a estrela" apertado ("Com estrela"), "Etiquetas (L)"',
    !!t['sel-archive'] && t['sel-archive'].title === 'Arquivar (E)' && t['sel-archive'].label === 'Arquivar' && !t['sel-archive'].off
    && t['sel-move'].title === 'Mover (V)' && t['sel-junk'].label === 'Spam' && t['sel-junk'].title === 'Spam' && t['sel-delete'].label === 'Apagar' && t['sel-delete'].title === 'Apagar'
    && t['sel-read'].title === 'Marcar como lidas' && t['sel-read'].off && t['sel-unread'].title === 'Marcar como não lidas' && !t['sel-unread'].off
    && t['sel-flag'].pressed === 'true' && t['sel-flag'].title === 'Tirar a estrela' && t['sel-flag'].label === 'Com estrela' && t['sel-tags'].title === 'Etiquetas (L)' && !t['sel-tags'].off, t);
  await js(`(() => { const p = document.querySelector('#reader .sel-panel'); if (p) p.dataset.probe = '1'; return true; })()`);
  await realClick(5, ['meta']);
  t = await tools();
  const same = await js(`(() => { const p = document.querySelector('#reader .sel-panel'); return !!p && p.dataset.probe === '1'; })()`);
  check('+ 5 (não lida, sem estrela): as duas de lida ligadas, a estrela solta ("Marcar com estrela"), no mesmo painel', same && !t['sel-read'].off && !t['sel-unread'].off && t['sel-flag'].pressed === 'false' && t['sel-flag'].title === 'Marcar com estrela' && t['sel-flag'].label === 'Estrela', { same, read: t['sel-read'], unread: t['sel-unread'], flag: t['sel-flag'] });
  await key('Escape', {}, '#list');
  // ⌘-clique fora do modo leva junto a linha do cursor (a 5): outro ⌘-clique nela a tira
  await realClick(4, ['meta']);
  await realClick(5, ['meta']);
  t = await tools();
  check('só a 4 (lida, sem estrela): "Marcar como não lidas" ligado e "Marcar como lidas" desligado', t['sel-read'].off && !t['sel-unread'].off, { read: t['sel-read'], unread: t['sel-unread'], sel: (await smoke()).selection });

  // Arquivo: Arquivar desligado ("Já está no arquivo"); E e o botão não mandam nada
  await openFolder('Archive');
  await selAll();
  t = await tools();
  let mark = calls.length;
  await key('e', {}, '#list');
  await click('#reader [data-action="sel-archive"]');
  await after();
  check('Arquivo: "Arquivar" desligado com "Já está no arquivo"; E e o botão não mandam move', t['sel-archive'].off && t['sel-archive'].title === 'Já está no arquivo' && callsOf('move', mark).length === 0 && (await smoke()).selection.count === 3, { archive: t['sel-archive'], moves: callsOf('move', mark).length });
  // Spam: "Não é spam" leva à Entrada
  await openFolder('Spam');
  await selAll();
  t = await tools();
  mark = calls.length;
  await click('#reader [data-action="sel-junk"]');
  await after();
  let mv = callsOf('move', mark);
  check('Spam: "Não é spam" → um move { Spam, [1,2,3], inbox } e "3 mensagens movidas para a Entrada"', t['sel-junk'].label === 'Não é spam' && mv.length === 1 && mv[0].params.folder === 'Spam' && mv[0].params.to === 'inbox' && arr(sortNum(mv[0].params.uids)) === '[1,2,3]' && (await toastsOf()).some((x) => x.text === '3 mensagens movidas para a Entrada' && x.undo), { junk: t['sel-junk'], mv: mv.map((c) => c.params) });
  // Lixeira: "Apagar de vez" (perigo)
  await openFolder('Trash');
  await selAll();
  t = await tools();
  const danger = await js(`!!document.querySelector('#reader .tool.danger[data-action="sel-delete"]')`);
  check('Lixeira: "Apagar de vez", com o estilo de perigo', t['sel-delete'].label === 'Apagar de vez' && t['sel-delete'].title === 'Apagar de vez' && danger, { del: t['sel-delete'], danger });

  // Etiquetas desligadas: a pasta não guarda palavras (canTag false) e nada para tirar; L avisa
  const m2 = batchModel({ tags: CONV_TAGS, canTagHere: false });
  await fresh(m2);
  await selAll();
  t = await tools();
  mark = calls.length;
  await key('l', {}, '#list');
  await sleep(100);
  const s = await smoke();
  check('canTag false sem etiqueta nas marcadas: "Etiquetas" desligado com "Este servidor não guarda etiquetas nesta pasta." e L só avisa', t['sel-tags'].off && t['sel-tags'].title === 'Este servidor não guarda etiquetas nesta pasta.' && !s.menu && s.toasts.includes('Este servidor não guarda etiquetas nesta pasta.') && callsOf('setTags', mark).length === 0, { tags: t['sel-tags'], menu: s.menu, toasts: s.toasts });
}

// 73. Teclas no modo
async function scenario73() {
  console.log('== 73. teclas no modo: Delete/E/V/U/S/L agem nas marcadas; r/a/f/[/] só avisam; foco nas pastas: nada (j leva à lista); Shift+U limpa');
  const m = batchModel({ data: { INBOX: { uids: range(1, 12) }, Archive: { uids: [] }, Trash: { uids: [] }, Spam: { uids: [] }, Big: { uids: [] } }, tags: CONV_TAGS });
  await fresh(m);
  let mark = calls.length;
  await realClick(12, ['meta']);
  await realClick(11, ['meta']);
  const delPrev = await keyPrevented('Delete', {}, '#list');
  await after();
  let mv = callsOf('move', mark);
  let s = await smoke();
  const empty = await js(`(document.querySelector('#reader .reader-empty') || {}).textContent || ''`);
  check('Delete: um move { INBOX, [11,12], trash }, "2 mensagens movidas para a Lixeira" com Desfazer; a seleção acaba, o cursor vai para a 10 e nada abre', delPrev && mv.length === 1 && mv[0].params.folder === 'INBOX' && arr(sortNum(mv[0].params.uids)) === '[11,12]' && mv[0].params.to === 'trash' && (await toastsOf()).some((x) => x.text === '2 mensagens movidas para a Lixeira' && x.undo) && !s.selection.mode && s.selection.cursor === 10 && s.openUid === null && /Nenhuma mensagem aberta/.test(empty) && !opensSince(mark).length, { mv: mv.map((c) => c.params), sel: s.selection, open: s.openUid, empty });
  mark = calls.length;
  await realClick(10, ['meta']);
  await realClick(9, ['meta']);
  await key('Backspace', {}, '#list');
  await after();
  mv = callsOf('move', mark);
  const back = mv.length === 1 && mv[0].params.to === 'trash';
  mark = calls.length;
  await realClick(8, ['meta']);
  await realClick(7, ['meta']);
  await key('e', {}, '#list');
  await after();
  mv = callsOf('move', mark);
  check('Backspace também; E: move { INBOX, [7,8], archive } e "2 mensagens arquivadas"', back && mv.length === 1 && mv[0].params.to === 'archive' && arr(sortNum(mv[0].params.uids)) === '[7,8]' && (await toastsOf()).some((x) => x.text === '2 mensagens arquivadas'), { back, mv: mv.map((c) => c.params) });
  // V: o seletor "Mover 2 mensagens para…" e o move para a pasta
  mark = calls.length;
  await realClick(6, ['meta']);
  await realClick(5, ['meta']);
  await key('v', {}, '#list');
  await sleep(200);
  s = await smoke();
  const title = await js(`(document.getElementById('modal-title') || {}).textContent || ''`);
  await js(`(() => { const i = Array.from(document.querySelectorAll('#folder-pick-list .fpick-opt')).find((n) => n.dataset.path === 'Big'); if (i) i.click(); return !!i; })()`);
  await after();
  mv = callsOf('move', mark);
  check('V: "Mover 2 mensagens para…" sem a Entrada; Big → move { to: { folder: "Big" } } e "2 mensagens movidas para “Big”"', s.modal === 'folder-picker' && title === 'Mover 2 mensagens para…' && mv.length === 1 && JSON.stringify(mv[0].params.to) === '{"folder":"Big"}' && arr(sortNum(mv[0].params.uids)) === '[5,6]' && (await toastsOf()).some((x) => x.text === '2 mensagens movidas para “Big”'), { modal: s.modal, title, mv: mv.map((c) => c.params) });
  // U: alguma não lida → todas lidas; senão, todas não lidas (a seleção fica)
  mark = calls.length;
  await realClick(4, ['meta']);
  await realClick(3, ['meta']);
  await key('u', {}, '#list');
  await after();
  let sf = callsOf('setFlags', mark);
  s = await smoke();
  const unread = s.messages.filter((x) => !x.seen).map((x) => x.uid);
  check('U com as duas lidas: setFlags { INBOX, [3,4], remove \\Seen }, "2 mensagens marcadas como não lidas" com Desfazer e a seleção fica', sf.length === 1 && arr(sortNum(sf[0].params.uids)) === '[3,4]' && arr(sf[0].params.remove) === '["\\\\Seen"]' && arr(sf[0].params.add) === '[]' && (await toastsOf()).some((x) => x.text === '2 mensagens marcadas como não lidas' && x.undo) && s.selection.mode && s.selection.count === 2 && arr(sortNum(unread)) === '[3,4]', { sf: sf.map((c) => c.params), sel: s.selection, unread });
  mark = calls.length;
  await key('u', {}, '#list');
  await after();
  sf = callsOf('setFlags', mark);
  check('U de novo (há não lidas): add \\Seen e "2 mensagens marcadas como lidas"', sf.length === 1 && arr(sf[0].params.add) === '["\\\\Seen"]' && (await toastsOf()).some((x) => x.text === '2 mensagens marcadas como lidas'), sf.map((c) => c.params));
  mark = calls.length;
  await key('s', {}, '#list');
  await after();
  sf = callsOf('setFlags', mark);
  const t1 = await tools();
  check('S sem estrela: add \\Flagged nas duas, "Estrela em 2 mensagens" e o botão apertado', sf.length === 1 && arr(sf[0].params.add) === '["\\\\Flagged"]' && arr(sortNum(sf[0].params.uids)) === '[3,4]' && (await toastsOf()).some((x) => x.text === 'Estrela em 2 mensagens' && x.undo) && t1['sel-flag'].pressed === 'true', { sf: sf.map((c) => c.params), flag: t1['sel-flag'] });
  mark = calls.length;
  await key('s', {}, '#list');
  await after();
  sf = callsOf('setFlags', mark);
  check('S com todas com estrela: remove \\Flagged e "Estrela tirada de 2 mensagens"', sf.length === 1 && arr(sf[0].params.remove) === '["\\\\Flagged"]' && (await toastsOf()).some((x) => x.text === 'Estrela tirada de 2 mensagens'), sf.map((c) => c.params));
  // L: o menu de etiquetas das marcadas, preso ao botão do painel; escolher põe nas duas e o menu fica
  mark = calls.length;
  await key('l', {}, '#list');
  await sleep(150);
  const menu = (await smoke()).menu;
  const anchored = await js(`(() => { const b = document.querySelector('#reader [data-action="sel-tags"]'); const p = document.querySelector('.popmenu'); if (!b || !p) return false; const r = b.getBoundingClientRect(); const q = p.getBoundingClientRect(); return Math.abs(q.top - r.bottom) < 24 || Math.abs(q.bottom - r.top) < 24; })()`);
  await menuPick('Trabalho');
  await after();
  const st = callsOf('setTags', mark);
  s = await smoke();
  check('L: menu "Etiquetas" preso ao botão do painel; "Trabalho" → setTags { [3,4], add palette_trabalho } e o menu continua aberto', !!menu && menu.label === 'Etiquetas' && anchored && st.length === 1 && arr(sortNum(st[0].params.uids)) === '[3,4]' && arr(st[0].params.add) === '["palette_trabalho"]' && !!s.menu && s.messages.filter((x) => x.keywords.includes('palette_trabalho')).length === 2, { menu, anchored, st: st.map((c) => c.params), open: !!s.menu });
  await key('Escape', {}, '.popmenu');
  await sleep(150);
  // r/a/f/[/]: nada além de um aviso (um só, mesmo repetindo)
  mark = calls.length;
  for (const k of ['r', 'a', 'f', '[', ']', 'r']) await key(k, {}, '#list');
  await sleep(100);
  s = await smoke();
  const hints = s.toasts.filter((x) => x === 'Para responder, abra uma mensagem (Esc limpa a seleção).').length;
  check('r/a/f/[/] no modo: nenhum editor, um aviso "Para responder, abra uma mensagem (Esc limpa a seleção)." e a seleção fica', hints === 1 && !s.composeOpen && s.selection.mode && s.selection.count === 2 && calls.length === mark, { hints, compose: s.composeOpen, sel: s.selection });
  // R7: com o foco nas pastas, Delete/E/V/U/S não agem; j leva o foco à lista e só anda o cursor
  await js(`document.querySelector('button.folder[data-path="Big"]').focus()`);
  mark = calls.length;
  for (const k of ['Delete', 'e', 'v', 'u', 's']) await key(k, {}, 'button.folder[data-path="Big"]');
  await sleep(200);
  s = await smoke();
  const quiet = calls.length === mark && !s.modal && s.selection.count === 2;
  const cursor0 = s.selection.cursor;
  await key('j', {}, 'button.folder[data-path="Big"]');
  await sleep(200);
  s = await smoke();
  const focus = await js('document.activeElement && document.activeElement.id');
  check('foco no painel de pastas: Delete/E/V/U/S não fazem nada; j leva o foco à lista e só anda o cursor (sem abrir, a seleção fica)', quiet && focus === 'list' && s.selection.cursor !== cursor0 && s.selection.count === 2 && !opensSince(mark).length, { quiet, focus, cursor0, cursor: s.selection.cursor, sel: s.selection });
  // Shift+U: o filtro (lista nova) limpa a seleção
  await key('U', { shiftKey: true }, '#list');
  await after();
  s = await smoke();
  check('Shift+U no modo: liga o filtro Não lidas e a seleção some ("Seleção limpa")', !s.selection.mode && (s.selection.status || '') === 'Seleção limpa', s.selection);
}

// 74. Conversas: resolvidas uma de cada vez
async function scenario74() {
  console.log('== 74. lote com conversas: thread só das linhas de 2+, no máximo 1 em voo, progresso "Preparando…", capped, falha = as carregadas + aviso; a que chega no meio vai junto e o Desfazer a traz');
  const conv = () => {
    const m = batchModel({ conversations: true, data: { INBOX: { uids: range(1, 60) }, Archive: { uids: [] }, Trash: { uids: [] }, Spam: { uids: [] }, Big: { uids: [] } } });
    threadOn(m, 'INBOX', [60, 58, 5], 'ta');
    threadOn(m, 'INBOX', [59, 57, 3], 'tb');
    return m;
  };
  let m = conv();
  m.wait.thread = 400;
  await fresh(m);
  await realClick(60, ['meta']);
  await realClick(59, ['meta']);
  await realClick(56, ['meta']);
  let s = await smoke();
  const head = { title: s.selPanel && s.selPanel.title, sub: s.selPanel && s.selPanel.sub };
  let mark = calls.length;
  await key('e', {}, '#list');
  await sleep(50);
  s = await smoke();
  const gone = [60, 58, 59, 57, 56].every((u) => !s.messages.some((x) => x.uid === u));
  let progress = null;
  await waitUntil(async () => {
    const p = (await smoke()).progress;
    if (p && /^Preparando 2 conversas… [01] de 2$/.test(p)) progress = p;
    return !!progress;
  }, 3000);
  await after();
  const th = callsOf('thread', mark);
  let mv = callsOf('move', mark);
  check('3 conversas (2 de 2+ e uma sozinha): as linhas saem já; thread só das duas de 2+ (escopo folder), nunca duas em voo', head.title === '3 conversas selecionadas' && head.sub === '5 mensagens' && gone && th.length === 2 && th.every((c) => c.params.scope === 'folder' && c.params.folder === 'INBOX') && arr(sortNum(th[0].params.uids)) === '[58,60]' && arr(sortNum(th[1].params.uids)) === '[57,59]' && m.maxInflight.thread === 1, { head, gone, th: th.map((c) => c.params), max: m.maxInflight.thread });
  check('progresso "Preparando 2 conversas… N de 2" depois de 600 ms; um move com as resolvidas (5 e 3 que a lista não tinha) e "3 conversas arquivadas" com Desfazer', !!progress && mv.length === 1 && arr(sortNum(mv[0].params.uids)) === '[3,5,56,57,58,59,60]' && (await toastsOf()).some((x) => x.text === '3 conversas arquivadas' && x.undo) && !(await smoke()).progress, { progress, mv: mv.map((c) => c.params) });
  // S com conversas: estrela só na mais nova de cada linha sem estrela
  m = conv();
  m.flags['INBOX:56'] = { flagged: true };
  await fresh(m);
  await realClick(60, ['meta']);
  await realClick(56, ['meta']);
  mark = calls.length;
  await key('s', {}, '#list');
  await after();
  const sf = callsOf('setFlags', mark);
  check('S: a linha 56 já tem estrela; a conversa (60, 58) sem estrela ganha só na mais nova (60), sem thread', sf.length === 1 && arr(sf[0].params.uids) === '[60]' && arr(sf[0].params.add) === '["\\\\Flagged"]' && callsOf('thread', mark).length === 0, sf.map((c) => c.params));
  // Falha do thread numa conversa: aquela vale com as carregadas; um aviso só
  m = conv();
  m.fail.thread = (p) => p.uids.includes(59);
  await fresh(m);
  await realClick(60, ['meta']);
  await realClick(59, ['meta']);
  mark = calls.length;
  await key('e', {}, '#list');
  await after();
  mv = callsOf('move', mark);
  let ts = await toastsOf();
  check('thread que falha: a conversa vale com as carregadas (59, 57), a outra inteira; o aviso "Não foi possível carregar algumas conversas inteiras…" uma vez', mv.length === 1 && arr(sortNum(mv[0].params.uids)) === '[5,57,58,59,60]' && ts.filter((x) => x.text === 'Não foi possível carregar algumas conversas inteiras: a ação vale para as mensagens que aparecem.' && x.error).length === 1 && ts.some((x) => x.text === '2 conversas arquivadas'), { mv: mv.map((c) => c.params), ts });
  // capped: uma conversa de 150 carregadas → thread com as 100 mais novas; o que voltou + as carregadas
  m = batchModel({ conversations: true, pageSize: 1000, threadCap: 100, data: { INBOX: { uids: range(1, 150) }, Archive: { uids: [] }, Trash: { uids: [] }, Spam: { uids: [] }, Big: { uids: [] } } });
  threadOn(m, 'INBOX', range(1, 150), 'tc');
  await fresh(m);
  await realClick(150, ['meta']);
  mark = calls.length;
  await key('e', {}, '#list');
  await after();
  const th2 = callsOf('thread', mark);
  mv = callsOf('move', mark);
  check('conversa de 150 (capped): o thread leva as 100 mais novas (51–150); o move leva as 150 carregadas; "Conversa arquivada"', th2.length === 1 && th2[0].params.uids.length === 100 && Math.min(...th2[0].params.uids) === 51 && mv.length === 1 && mv[0].params.uids.length === 150 && (await toastsOf()).some((x) => x.text === 'Conversa arquivada' && x.undo), { th: th2.map((c) => c.params.uids.length), mv: mv.map((c) => c.params.uids.length) });
  // A que chega no meio do lote (a conversa ganha a 61 antes de o thread responder) vai junto; o Desfazer a traz
  m = conv();
  m.wait.thread = 700;
  await fresh(m);
  await realClick(60, ['meta']);
  mark = calls.length;
  await key('e', {}, '#list');
  await sleep(100);
  m.data.INBOX.uids.push(61);
  m.data.INBOX.next = 62;
  threadOn(m, 'INBOX', [61], 'ta');
  send('changed', { folder: 'INBOX' });
  await sleep(450);
  const listsDuring = callsOf('list', mark).filter((c) => c.params.folder === 'INBOX').length;
  await after();
  mv = callsOf('move', mark);
  const moved = mv.length === 1 ? sortNum(mv[0].params.uids) : null;
  const archived = m.data.Archive.uids.slice();
  mark = calls.length;
  await clickUndo('Conversa arquivada');
  await after();
  const undo = callsOf('move', mark);
  s = await smoke();
  ts = await toastsOf();
  const restored = s.messages.filter((x) => x.uid > 61).map((x) => x.uid);
  check('a 61 chega na conversa durante o lote: vai no move (60, 58, 5, 61) e a recarga espera o fim (nenhum list durante)', arr(moved) === '[5,58,60,61]' && listsDuring === 0, { moved, listsDuring });
  check('Desfazer: move de volta das 4 (o mapa) e "Conversa de volta a “Entrada”"; elas voltam à lista com UIDs novas e marcadas', undo.length === 1 && undo[0].params.folder === 'Archive' && arr(sortNum(undo[0].params.uids)) === arr(archived) && JSON.stringify(undo[0].params.to) === '{"folder":"INBOX"}' && ts.some((x) => x.text === 'Conversa de volta a “Entrada”') && restored.length === 4 && s.selection.mode && arr(sortNum(s.selection.uids)) === arr(sortNum(restored)), { undo: undo.map((c) => c.params), restored, sel: s.selection, ts });
}

// 75. Pedaços de 200
async function scenario75() {
  console.log('== 75. lote grande: 450 → 3 move de ≤ 200 em sequência, progresso, "450 mensagens arquivadas"; nenhum list da pasta durante o lote e um depois');
  const m = batchModel({ data: { INBOX: { uids: range(1, 450) }, Archive: { uids: [] }, Trash: { uids: [] }, Spam: { uids: [] }, Big: { uids: [] } } });
  m.wait.move = 500;
  await fresh(m);
  const all = await loadAll(450);
  await selAll();
  let s = await smoke();
  const title = s.selPanel && s.selPanel.title;
  const mark = calls.length;
  await key('e', {}, '#list');
  const seen = new Set();
  let changedSent = false;
  await waitUntil(async () => {
    const st = await smoke();
    if (st.progress) seen.add(st.progress);
    if (!changedSent && callsOf('move', mark).length >= 2) {
      send('changed', { folder: 'INBOX' });
      changedSent = true;
    }
    return callsOf('move', mark).length === 3 && !st.batching.length;
  }, 10000);
  await after();
  const seq = calls.slice(mark).filter((c) => c.method === 'move' || (c.method === 'list' && c.params.folder === 'INBOX')).map((c) => (c.method === 'move' ? `m${c.params.uids.length}` : 'l'));
  s = await smoke();
  check(`450 carregadas (${all}), ⌘A = "${title}"; E → 3 move de 200, 200 e 50, um de cada vez`, all && title === '450 mensagens selecionadas' && arr(seq.filter((x) => x !== 'l')) === '["m200","m200","m50"]' && m.maxInflight.move === 1, { seq, max: m.maxInflight.move });
  check('progresso "Arquivando 450 mensagens… N de 450" à vista durante e fora no fim', [...seen].some((p) => /^Arquivando 450 mensagens… (0|200|400) de 450$/.test(p)) && !s.progress, { seen: [...seen], progress: s.progress });
  check('nenhum list da Entrada durante o lote (mesmo com o "changed" no meio) e um só depois', changedSent && arr(seq) === '["m200","m200","m50","l"]', seq);
  check('"450 mensagens arquivadas" com Desfazer; a lista vazia, sem seleção', (await toastsOf()).some((x) => x.text === '450 mensagens arquivadas' && x.undo) && s.messages.length === 0 && !s.selection.mode && m.data.Archive.uids.length === 450, { rows: s.messages.length, sel: s.selection });
}

// 76. Falha no meio
async function scenario76() {
  console.log('== 76. falha no 2º pedaço: "Arquivadas 200 de 450…" com Desfazer das 200, o 3º não vai, as 250 voltam marcadas (sem gesto novo); marcar com falha: só o que não foi volta');
  const model450 = () => batchModel({ data: { INBOX: { uids: range(1, 450) }, Archive: { uids: [] }, Trash: { uids: [] }, Spam: { uids: [] }, Big: { uids: [] } } });
  let m = model450();
  m.fail.move = (p, n) => n === 2;
  await fresh(m);
  await loadAll(450);
  await selAll();
  let mark = calls.length;
  await key('e', {}, '#list');
  await after();
  let s = await smoke();
  let ts = await toastsOf();
  const fail = ts.find((x) => /^Arquivadas 200 de 450 mensagens\. As outras ficaram na pasta: /.test(x.text));
  check('2º pedaço falha: 2 move (o 3º não vai); "Arquivadas 200 de 450 mensagens. As outras ficaram na pasta: O servidor…" (erro, com Desfazer)', callsOf('move', mark).length === 2 && !!fail && fail.error && fail.undo && /O servidor de e-mail demorou demais/.test(fail.text), { moves: callsOf('move', mark).length, ts });
  check('as 250 que ficaram voltam à lista e marcadas: "250 mensagens selecionadas"', s.messages.length === 250 && s.selection.mode && s.selection.count === 250 && !!s.selPanel && s.selPanel.title === '250 mensagens selecionadas', { rows: s.messages.length, sel: s.selection.count, panel: s.selPanel && s.selPanel.title });
  mark = calls.length;
  await clickUndo(fail ? fail.text : '');
  await after();
  const undo = callsOf('move', mark);
  check('o Desfazer do erro devolve as 200 (move do Arquivo para a Entrada com o mapa)', undo.length === 1 && undo[0].params.folder === 'Archive' && undo[0].params.uids.length === 200 && JSON.stringify(undo[0].params.to) === '{"folder":"INBOX"}' && m.data.INBOX.uids.length === 450, { undo: undo.map((c) => [c.params.folder, c.params.uids.length]) });
  // Com um clique noutra linha durante o lote, as que ficaram voltam sem marcar
  m = model450();
  m.fail.move = (p, n) => n === 2;
  m.wait.move = 400;
  await fresh(m);
  await loadAll(450);
  await selAll();
  await js(`(() => { const l = document.getElementById('list'); l.scrollTop = 0; l.dispatchEvent(new Event('scroll')); return true; })()`);
  await sleep(100);
  await realClick(450, ['meta']);
  await key('e', {}, '#list');
  await sleep(150);
  const left = (await smoke()).messages.map((x) => x.uid);
  await realClick(450);
  await after();
  s = await smoke();
  check('449 marcadas (a 450 de fora) e E; durante o lote um clique abre a 450: as 249 que ficaram voltam à lista sem marcar', arr(left) === '[450]' && s.messages.length === 250 && !s.selection.mode && s.openUid === 450, { left, rows: s.messages.length, sel: s.selection.count, open: s.openUid });
  // Marcar com falha no 2º pedaço: os 200 feitos ficam, os outros 250 voltam como estavam; a seleção fica
  m = model450();
  for (const u of range(1, 450)) m.flags[`INBOX:${u}`] = { seen: false };
  m.fail.setFlags = (p, n) => n === 2;
  await fresh(m);
  await loadAll(450);
  await selAll();
  mark = calls.length;
  await key('u', {}, '#list');
  await after();
  s = await smoke();
  ts = await toastsOf();
  const seenNow = s.messages.filter((x) => x.seen).map((x) => x.uid);
  const markFail = ts.find((x) => /^Marcadas como lidas 200 de 450 mensagens\. As outras ficaram como estavam: /.test(x.text));
  check('U com falha no 2º pedaço: 2 setFlags; as 200 do 1º (as mais novas) ficam lidas e as 250 voltam a não lidas; aviso de erro com Desfazer; a seleção fica', callsOf('setFlags', mark).length === 2 && seenNow.length === 200 && Math.min(...seenNow) === 251 && !!markFail && markFail.error && markFail.undo && s.selection.count === 450, { calls: callsOf('setFlags', mark).length, seen: seenNow.length, min: Math.min(...seenNow), ts, sel: s.selection.count });
}

// 77. Desfazer do lote
async function scenario77() {
  console.log('== 77. Desfazer do lote: em pedaços, as que voltam ficam marcadas, ⌘Z, stale; lidas e estrela só nas que mudaram (também as que o thread achou)');
  let m = batchModel({ info: { platform: 'darwin', batchChunk: 10 }, data: { INBOX: { uids: range(1, 30) }, Archive: { uids: [] }, Trash: { uids: [] }, Spam: { uids: [] }, Big: { uids: [] } } });
  await fresh(m);
  await selAll();
  let mark = calls.length;
  await key('e', {}, '#list');
  await after();
  let mv = callsOf('move', mark);
  const archived = m.data.Archive.uids.slice();
  mark = calls.length;
  await clickUndo('30 mensagens arquivadas');
  await after();
  const undo = callsOf('move', mark);
  let s = await smoke();
  let ts = await toastsOf();
  check('pedaço de 10 (batchChunk do mail:info): 3 move de 10 e "30 mensagens arquivadas"', arr(mv.map((c) => c.params.uids.length)) === '[10,10,10]', mv.map((c) => c.params.uids.length));
  check('Desfazer: 3 move do Arquivo para { folder: INBOX } com as UIDs do mapa e a uidValidity; "30 mensagens de volta a “Entrada”"; as 30 voltam marcadas (UIDs novas 31–60)', arr(undo.map((c) => c.params.uids.length)) === '[10,10,10]' && undo.every((c) => c.params.folder === 'Archive' && c.params.uidValidity === '1' && JSON.stringify(c.params.to) === '{"folder":"INBOX"}') && arr(sortNum(undo.flatMap((c) => c.params.uids))) === arr(archived) && ts.some((x) => x.text === '30 mensagens de volta a “Entrada”') && s.messages.length === 30 && s.selection.count === 30 && Math.min(...s.selection.uids) === 31, { undo: undo.map((c) => c.params.uids.length), sel: s.selection.count, min: Math.min(...s.selection.uids), ts });
  // ⌘Z desfaz o lote; stale
  await key('e', {}, '#list');
  await after();
  mark = calls.length;
  await key('z', { metaKey: true }, 'body');
  await after();
  check('⌘Z desfaz o lote (3 move de volta)', callsOf('move', mark).length === 3 && m.data.INBOX.uids.length === 30, callsOf('move', mark).length);
  await selAll();
  await key('e', {}, '#list');
  await after();
  m.data.Archive.v = '2';
  mark = calls.length;
  await clickUndo('30 mensagens arquivadas');
  await after();
  ts = await toastsOf();
  s = await smoke();
  check('stale: "Não dá mais para desfazer: a pasta mudou no servidor." e nada volta marcado', callsOf('move', mark).length === 1 && ts.some((x) => x.text === 'Não dá mais para desfazer: a pasta mudou no servidor.' && x.error) && !s.selection.mode, { ts, sel: s.selection });
  // Lidas: o Desfazer só nas que mudaram
  m = batchModel({ flags: { 'INBOX:3': { seen: false }, 'INBOX:5': { seen: false }, 'INBOX:7': { seen: false } } });
  await fresh(m);
  await selAll();
  mark = calls.length;
  await key('u', {}, '#list');
  await after();
  let sf = callsOf('setFlags', mark);
  mark = calls.length;
  await clickUndo('10 mensagens marcadas como lidas');
  await after();
  let back = callsOf('setFlags', mark);
  s = await smoke();
  check('U: setFlags add \\Seen nas 10; Desfazer: remove \\Seen só nas 3, 5 e 7 (as que mudaram), não lidas de novo', sf.length === 1 && sf[0].params.uids.length === 10 && back.length === 1 && arr(sortNum(back[0].params.uids)) === '[3,5,7]' && arr(back[0].params.remove) === '["\\\\Seen"]' && arr(sortNum(s.messages.filter((x) => !x.seen).map((x) => x.uid))) === '[3,5,7]', { sf: sf.map((c) => c.params.uids.length), back: back.map((c) => c.params) });
  // Estrela: o Desfazer tira de quem ganhou
  m.flags['INBOX:9'] = { flagged: true };
  await fresh(m);
  await selAll();
  mark = calls.length;
  await key('s', {}, '#list');
  await after();
  sf = callsOf('setFlags', mark);
  mark = calls.length;
  await clickUndo('Estrela em 10 mensagens');
  await after();
  back = callsOf('setFlags', mark);
  check('S com a 9 já com estrela: estrela nas outras 9; Desfazer tira só delas', sf.length === 1 && sf[0].params.uids.length === 9 && !sf[0].params.uids.includes(9) && back.length === 1 && back[0].params.uids.length === 9 && !back[0].params.uids.includes(9) && arr(back[0].params.remove) === '["\\\\Flagged"]', { sf: sf.map((c) => c.params), back: back.map((c) => c.params) });
  // Conversa: o estado de antes das que o thread achou (a 5, não carregada e não lida) entra no Desfazer
  m = batchModel({ conversations: true, data: { INBOX: { uids: range(1, 60) }, Archive: { uids: [] }, Trash: { uids: [] }, Spam: { uids: [] }, Big: { uids: [] } }, flags: { 'INBOX:58': { seen: false }, 'INBOX:5': { seen: false } } });
  threadOn(m, 'INBOX', [60, 58, 5], 'ta');
  await fresh(m);
  await realClick(60, ['meta']);
  mark = calls.length;
  await key('u', {}, '#list');
  await after();
  sf = callsOf('setFlags', mark);
  mark = calls.length;
  await clickUndo('1 conversa marcada como lida');
  await after();
  back = callsOf('setFlags', mark);
  check('conversa (60, 58 e a 5 que a lista não tem): U marca as 3 como lidas; Desfazer volta só a 58 e a 5 (a 5 pelo resumo do thread)', sf.length === 1 && arr(sortNum(sf[0].params.uids)) === '[5,58,60]' && back.length === 1 && arr(sortNum(back[0].params.uids)) === '[5,58]', { sf: sf.map((c) => c.params), back: back.map((c) => c.params) });
  // O pedaço do mail:info só vale inteiro de 1 a 500 (o main só o manda no smoke); fora disso, 200
  const odd = [];
  for (const bad of ['10', 0, 501, 2.5]) {
    const mb = batchModel({ info: { platform: 'darwin', batchChunk: bad }, data: { INBOX: { uids: range(1, 30) }, Archive: { uids: [] }, Trash: { uids: [] }, Spam: { uids: [] }, Big: { uids: [] } } });
    await fresh(mb);
    await selAll();
    const k0 = calls.length;
    await key('e', {}, '#list');
    await after();
    odd.push(callsOf('move', k0).map((c) => c.params.uids.length));
  }
  check("batchChunk '10', 0, 501 e 2,5 no mail:info são ignorados: um move de 30", arr(odd) === '[[30],[30],[30],[30]]', odd);
}

// 78. Recarga com a seleção e um lote
async function scenario78() {
  console.log('== 78. recarga: a seleção fica pelas UIDs (u:15 → u:17 continua marcada), a recarga espera o lote, UIDVALIDITY nova limpa, carregar mais não marca');
  const m = batchModel({ conversations: true, data: { INBOX: { uids: range(1, 15) }, Archive: { uids: [] }, Trash: { uids: [] }, Spam: { uids: [] }, Big: { uids: range(1, 120) } } });
  threadOn(m, 'INBOX', [11, 13, 15], 'ta');
  m.wait.setFlags = 900;
  await fresh(m);
  await realClick(15, ['meta']);
  await realClick(14, ['meta']);
  let mark = calls.length;
  await key('u', {}, '#list');
  await sleep(200);
  // Chega a 17, da conversa, no meio do lote
  m.data.INBOX.uids.push(17);
  m.data.INBOX.next = 18;
  threadOn(m, 'INBOX', [17], 'ta');
  send('changed', { folder: 'INBOX' });
  await sleep(450);
  const inboxLists = () => callsOf('list', mark).filter((c) => c.params.folder === 'INBOX').length;
  const during = inboxLists();
  const busy = (await smoke()).batching.slice();
  await after();
  let s = await smoke();
  const later = inboxLists();
  check('"changed" durante o lote (setFlags lento): nenhum list da Entrada enquanto ele roda; um depois', during === 0 && arr(busy) === '["INBOX"]' && later === 1 && !s.batching.length, { during, busy, later });
  check('a conversa marcada ganhou a 17: a linha vira u:17 e continua marcada (com a 17 junto), a 14 também', s.selection.mode && arr(s.selection.rows) === '["u:17","u:14"]' && s.selection.uids.includes(17) && s.selection.count === 2, s.selection);
  // UIDVALIDITY nova limpa
  m.data.INBOX.v = '2';
  await changed('INBOX');
  s = await smoke();
  check('UIDVALIDITY nova: a seleção some', !s.selection.mode, s.selection);
  // Carregar mais não marca as novas; ⌘A de novo marca
  await openFolder('Big');
  await selAll();
  const first = (await smoke()).selection.count;
  await scrollEnd();
  await after();
  s = await smoke();
  const more = { rows: s.messages.length, count: s.selection.count };
  await selAll();
  s = await smoke();
  check('Big: ⌘A marca 50; carregar mais traz 50 sem marcar; ⌘A de novo marca 100', first === 50 && more.rows === 100 && more.count === 50 && s.selection.count === 100, { first, more, again: s.selection.count });
}

// 81. Apagar de vez em lote (Lixeira)
async function scenario81() {
  console.log('== 81. apagar de vez em lote: resolve antes, confirma com a contagem real (Cancelar não manda nada), pedaços sem Desfazer, Esvaziar recusa durante, falha no meio');
  let m = batchModel({ info: { platform: 'darwin', batchChunk: 4 }, data: { INBOX: { uids: [] }, Archive: { uids: [] }, Trash: { uids: range(1, 10) }, Spam: { uids: [] }, Big: { uids: [] } } });
  m.wait.deleteForever = 400;
  await fresh(m);
  await openFolder('Trash');
  await selAll();
  let mark = calls.length;
  await key('Delete', {}, '#list');
  await sleep(200);
  let s = await smoke();
  const ask = { modal: s.modal, title: await js(`(document.getElementById('modal-title') || {}).textContent || ''`), text: await js(`(document.querySelector('.modal .modal-text') || {}).textContent || ''`), focus: await js('document.activeElement && document.activeElement.id'), ok: await js(`(document.getElementById('confirm-ok') || {}).textContent || ''`) };
  await click('#confirm-cancel');
  await after();
  s = await smoke();
  check('Lixeira, ⌘A + Delete: "Apagar de vez?" com "As 10 mensagens serão apagadas do servidor para sempre. Não dá para desfazer.", começando no Cancelar; Cancelar não manda nada e a seleção fica', ask.modal === 'confirm' && ask.title === 'Apagar de vez?' && ask.text === 'As 10 mensagens serão apagadas do servidor para sempre. Não dá para desfazer.' && ask.focus === 'confirm-cancel' && ask.ok === 'Apagar de vez' && callsOf('deleteForever', mark).length === 0 && s.selection.count === 10, { ask, sel: s.selection.count });
  mark = calls.length;
  await key('Delete', {}, '#list');
  await sleep(200);
  await click('#confirm-ok');
  await sleep(250);
  const wait = await js(`emptyFolderFlow('Trash'); true`);
  await sleep(100);
  const during = (await smoke()).toasts.slice();
  await after();
  const del = callsOf('deleteForever', mark);
  const ts = await toastsOf();
  s = await smoke();
  check('OK: 3 deleteForever (4, 4 e 2) e "10 mensagens apagadas de vez", sem Desfazer; a lista esvazia', arr(del.map((c) => c.params.uids.length)) === '[4,4,2]' && del.every((c) => c.params.folder === 'Trash') && ts.some((x) => x.text === '10 mensagens apagadas de vez' && !x.undo) && !(s.undo) && s.messages.length === 0, { del: del.map((c) => c.params.uids.length), ts, undo: s.undo });
  check('Esvaziar a Lixeira durante o lote: "Espere a ação nas selecionadas terminar." e nenhum emptyFolder', wait && during.includes('Espere a ação nas selecionadas terminar.') && callsOf('emptyFolder', mark).length === 0, { during });
  // Com conversas: resolve antes de perguntar, e a frase com as conversas e as mensagens
  m = batchModel({ conversations: true, data: { INBOX: { uids: [] }, Archive: { uids: [] }, Trash: { uids: range(1, 60) }, Spam: { uids: [] }, Big: { uids: [] } } });
  threadOn(m, 'Trash', [60, 58, 5], 'ta');
  threadOn(m, 'Trash', [59, 57, 3], 'tb');
  await fresh(m);
  await openFolder('Trash');
  await realClick(60, ['meta']);
  await realClick(59, ['meta']);
  await realClick(56, ['meta']);
  mark = calls.length;
  await key('Delete', {}, '#list');
  await waitUntil(async () => (await smoke()).modal === 'confirm', 4000);
  const threads = callsOf('thread', mark).length;
  const text = await js(`(document.querySelector('.modal .modal-text') || {}).textContent || ''`);
  await click('#confirm-ok');
  await after();
  const del2 = callsOf('deleteForever', mark);
  check('3 conversas: os 2 thread antes da pergunta; "Das 3 conversas selecionadas, as 7 mensagens nesta pasta serão apagadas do servidor para sempre. Não dá para desfazer."; o deleteForever leva as 7', threads === 2 && text === 'Das 3 conversas selecionadas, as 7 mensagens nesta pasta serão apagadas do servidor para sempre. Não dá para desfazer.' && del2.length === 1 && arr(sortNum(del2[0].params.uids)) === '[3,5,56,57,58,59,60]', { threads, text, del: del2.map((c) => c.params) });
  // Falha no 2º pedaço: as 6 voltam marcadas
  m = batchModel({ info: { platform: 'darwin', batchChunk: 4 }, data: { INBOX: { uids: [] }, Archive: { uids: [] }, Trash: { uids: range(1, 10) }, Spam: { uids: [] }, Big: { uids: [] } } });
  m.fail.deleteForever = (p, n) => n === 2;
  await fresh(m);
  await openFolder('Trash');
  await selAll();
  await key('Delete', {}, '#list');
  await sleep(200);
  await click('#confirm-ok');
  await after();
  s = await smoke();
  const t2 = await toastsOf();
  check('falha no 2º pedaço: "Apagadas de vez 4 de 10 mensagens. As outras ficaram na pasta: …" (sem Desfazer) e as 6 voltam marcadas', t2.some((x) => /^Apagadas de vez 4 de 10 mensagens\. As outras ficaram na pasta: O servidor/.test(x.text) && x.error && !x.undo) && s.messages.length === 6 && s.selection.count === 6, { t2, rows: s.messages.length, sel: s.selection.count });
}


// 83. Desempenho da seleção com 5000 carregadas
async function scenario83() {
  console.log('== 83. desempenho: 5000 carregadas → alternar, faixa de 5000, ⌘A, Esc e markSelection abaixo de 50 ms (estilo e layout contados)');
  const m = batchModel({ pageSize: 5000, data: { INBOX: { uids: range(1, 5000) }, Archive: { uids: [] }, Trash: { uids: [] }, Spam: { uids: [] }, Big: { uids: [] } } });
  await fresh(m);
  const rows = await rowCount();
  await js(`(() => { const l = document.getElementById('list'); l.scrollTop = 0; document.querySelector('#list .msg[data-uid="5000"] .msg-main').click(); return true; })()`);
  await after();
  // As de cima desenhadas e as de baixo puladas (content-visibility): sem isso a medida não diria nada
  const drawn = await js(`(() => { const a = document.querySelector('#list .msg[data-uid="4999"] .msg-main'); const z = document.querySelector('#list .msg[data-uid="1"] .msg-main'); return { top: !!a && a.checkVisibility({ contentVisibilityAuto: true }), bottom: !!z && z.checkVisibility({ contentVisibilityAuto: true }) }; })()`);
  // O tempo do gesto: o evento e o estilo/layout forçado logo depois (a régua do perf da 1.6.0)
  const timed = (code) => js(`(() => { void document.body.offsetHeight; const t0 = performance.now(); ${code}; void document.body.offsetHeight; return performance.now() - t0; })()`);
  const clickRow = (uid, opts) => timed(`document.querySelector('#list .msg[data-uid="${uid}"] .msg-main').dispatchEvent(new MouseEvent('click', Object.assign({ bubbles: true, cancelable: true, view: window }, ${JSON.stringify(opts)})))`);
  const keyOn = (k, opts = {}) => timed(`document.getElementById('list').dispatchEvent(new KeyboardEvent('keydown', Object.assign({ key: ${JSON.stringify(k)}, bubbles: true, cancelable: true }, ${JSON.stringify(opts)})))`);
  const med = (a) => a.slice().sort((x, y) => x - y)[Math.floor(a.length / 2)];
  const toggles = [];
  for (let u = 4999; u > 4987; u--) {
    toggles.push(await clickRow(u, { metaKey: true }));
    await sleep(40);
  }
  const ranges = [];
  for (let i = 0; i < 4; i++) {
    ranges.push(await clickRow(i % 2 ? 4990 : 1, { shiftKey: true }));
    await sleep(60);
  }
  await clickRow(1, { shiftKey: true });
  const full = (await smoke()).selection.uids.length;
  // markSelection sozinho, com o conjunto trocado por fora entre as 5000 e as 10 mais novas (o modo continua)
  const marks = [];
  for (let i = 0; i < 4; i++) {
    await js(`(() => { const s = state.list.sel; const all = state.list.messages.map((x) => x.uid); s.uids.clear(); for (const u of ${i % 2 ? 'all' : 'all.slice(0, 10)'}) s.uids.add(u); return s.uids.size; })()`);
    marks.push(await timed('markSelection()'));
    await sleep(40);
  }
  const alls = [];
  const escs = [];
  for (let i = 0; i < 3; i++) {
    escs.push(await keyOn('Escape'));
    await sleep(60);
    alls.push(await keyOn('a', { metaKey: true }));
    await sleep(60);
  }
  const fmt = (a) => `mediana ${med(a).toFixed(1)} máx ${Math.max(...a).toFixed(1)}`;
  console.log(`   alternar ${fmt(toggles)} · faixa ${fmt(ranges)} · markSelection ${fmt(marks)} · ⌘A ${fmt(alls)} · Esc ${fmt(escs)}`);
  check('5000 linhas; as de cima desenhadas e a última pulada (content-visibility); a faixa até a última marca as 5000', rows === 5000 && drawn.top && !drawn.bottom && full === 5000, { rows, drawn, full });
  check('alternar (⌘-clique, o 1º entra no modo) abaixo de 50 ms', med(toggles) < 50 && Math.max(...toggles) < 50, toggles.map((x) => Math.round(x)));
  check('faixa de 5000 (Shift-clique até a última e de volta) abaixo de 50 ms', med(ranges) < 50 && Math.max(...ranges) < 50, ranges.map((x) => Math.round(x)));
  check('markSelection (5000 ↔ 10 marcadas) abaixo de 50 ms', Math.max(...marks) < 50, marks.map((x) => Math.round(x)));
  check('⌘A e Esc com 5000 abaixo de 50 ms', med(alls) < 50 && med(escs) < 50, { alls: alls.map((x) => Math.round(x)), escs: escs.map((x) => Math.round(x)) });
}

// ---------- 79, 80, 82. seleção: arrastar, menus, coluna única e Agendados (1.7, E8c) ----------
const DRAG_T = 'application/x-palette-mail';
/** dragstart sintético na linha (DataTransfer novo, guardado em window.__dt): tipos, o que vai nele e a pílula. */
const dragFrom = (uid) => js(`(() => {
  const row = document.querySelector('#list .msg[data-uid="${uid}"]');
  if (!row) return null;
  const dt = new DataTransfer();
  window.__dt = dt;
  const start = new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt });
  row.dispatchEvent(start);
  let payload = null;
  try { payload = JSON.parse(dt.getData(${JSON.stringify(DRAG_T)})); } catch { payload = null; }
  const pill = document.querySelector('.drag-pill');
  return { prevented: start.defaultPrevented, types: Array.from(dt.types), payload, pill: pill ? { text: pill.textContent, hidden: pill.getAttribute('aria-hidden') } : null };
})()`);
/** dragover + drop numa pasta do painel com o DataTransfer do dragstart (ou um forjado: payload), e o dragend. */
const dropOn = (path, { payload = null, end = true } = {}) => js(`(() => {
  let dt = window.__dt;
  if (${JSON.stringify(payload)} !== null) { dt = new DataTransfer(); dt.setData(${JSON.stringify(DRAG_T)}, JSON.stringify(${JSON.stringify(payload)})); }
  const target = document.querySelector('#folders .folder[data-path="${path}"]');
  const over = new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt });
  target.dispatchEvent(over);
  const lit = target.classList.contains('drop-target');
  target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
  if (${end}) document.getElementById('list').dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt }));
  return { lit, effect: dt.dropEffect };
})()`);
const dragEnd = () => js(`(() => { document.getElementById('list').dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: window.__dt })); return true; })()`);
const pillsLeft = () => js(`document.querySelectorAll('.drag-pill').length`);

async function scenario79() {
  console.log('== 79. arrastar a seleção: o dataTransfer leva só { token, kind }, a pílula "3 mensagens"/"2 conversas" sai sozinha, o drop move todas em lote; linha fora da seleção vai sozinha; marca velha, kind forjado e coluna única não movem');
  const m = batchModel();
  await fresh(m);
  await realClick(10, ['meta']);
  await realClick(9, ['meta']);
  await realClick(8, ['meta']);
  let mark = calls.length;
  const d1 = await dragFrom(9);
  await sleep(80);
  const left = await pillsLeft();
  const keys = d1 && d1.payload ? Object.keys(d1.payload).sort().join(',') : null;
  check('linha marcada: o dataTransfer leva só o tipo próprio com { kind: "selection", token } (sem pasta nem UIDs) e a pílula "3 mensagens" (aria-hidden) sai no tique seguinte', !!d1 && !d1.prevented && JSON.stringify(d1.types) === `["${DRAG_T}"]` && keys === 'kind,token' && d1.payload.kind === 'selection' && /^[0-9a-f]{32}$/.test(d1.payload.token) && !!d1.pill && d1.pill.text === '3 mensagens' && d1.pill.hidden === 'true' && left === 0, { d1, left });
  const token = d1 && d1.payload && d1.payload.token;
  const drop1 = await dropOn('Big');
  await after();
  let mv = callsOf('move', mark);
  let s = await smoke();
  check('solta na pasta Big: um move { INBOX, [8,9,10], { folder: Big } } (o lote), "3 mensagens movidas para “Big”" com Desfazer; a seleção acaba e nada abre', drop1.lit && mv.length === 1 && mv[0].params.folder === 'INBOX' && JSON.stringify(mv[0].params.to) === '{"folder":"Big"}' && arr(sortNum(mv[0].params.uids)) === '[8,9,10]' && (await toastsOf()).some((x) => x.text === '3 mensagens movidas para “Big”' && x.undo) && !s.selection.mode && !opensSince(mark).length, { drop1, mv: mv.map((c) => c.params), toasts: await toastsOf(), sel: s.selection });
  // A marca do arrasto que acabou não vale mais (mesmo com o kind certo)
  mark = calls.length;
  await realClick(7, ['meta']);
  await realClick(6, ['meta']);
  await dropOn('Big', { payload: { token, kind: 'selection' } });
  await after();
  check('a marca de um arrasto que já acabou não move nada (a seleção 6 e 7 fica)', callsOf('move', mark).length === 0 && arr((await smoke()).selection.uids) === '[6,7]', { moves: callsOf('move', mark).map((c) => c.params), sel: (await smoke()).selection });
  // Linha fora da seleção, no modo: vai só ela (o caminho da 1.6.0) e a seleção fica
  mark = calls.length;
  const d2 = await dragFrom(3);
  const plain = d2 && d2.payload;
  await dropOn('Big');
  await after();
  mv = callsOf('move', mark);
  s = await smoke();
  check('no modo, a linha 3 (fora da seleção) vai sozinha com o dataTransfer da 1.6.0 ({ folder, uids, token }), sem pílula; a seleção 6 e 7 fica', !!plain && plain.folder === 'INBOX' && JSON.stringify(plain.uids) === '[3]' && !plain.kind && !d2.pill && mv.length === 1 && JSON.stringify(mv[0].params.uids) === '[3]' && JSON.stringify(mv[0].params.to) === '{"folder":"Big"}' && arr(s.selection.uids) === '[6,7]', { plain, mv: mv.map((c) => c.params), sel: s.selection });
  // kind forjado: arrasto de uma linha fora da seleção (sem instantâneo) com o kind trocado
  mark = calls.length;
  const d3 = await dragFrom(2);
  await dropOn('Big', { payload: { token: d3.payload.token, kind: 'selection' } });
  await after();
  check('kind "selection" forjado num arrasto de linha fora da seleção (sem instantâneo): nada se move', callsOf('move', mark).length === 0 && arr((await smoke()).selection.uids) === '[6,7]', callsOf('move', mark).map((c) => c.params));
  // Token de outro arrasto: começa da marcada, solta com outra marca
  mark = calls.length;
  await dragFrom(7);
  await dropOn('Big', { payload: { token: 'f'.repeat(32), kind: 'selection' } });
  await after();
  check('token que não é o do arrasto em curso: nada se move (e o arrasto em curso perde a marca)', callsOf('move', mark).length === 0, callsOf('move', mark).map((c) => c.params));
  // UIDs no dataTransfer não contam: o lote é o instantâneo do dragstart
  mark = calls.length;
  const d4 = await dragFrom(6);
  await dropOn('Big', { payload: { token: d4.payload.token, kind: 'selection', folder: 'INBOX', uids: [1, 2, 3, 4, 5] } });
  await after();
  mv = callsOf('move', mark);
  check('UIDs postas no dataTransfer são ignoradas: o move leva só as do instantâneo (6 e 7)', mv.length === 1 && arr(sortNum(mv[0].params.uids)) === '[6,7]', mv.map((c) => c.params));
  // Coluna única: sem arrastar (as pastas são uma gaveta)
  await realClick(5, ['meta']);
  const [w, h] = win.getSize();
  win.setSize(640, 700);
  await sleep(400);
  const single = await dragFrom(5);
  win.setSize(w, h);
  await sleep(400);
  await dragEnd();
  check('coluna única: o dragstart da linha marcada é cancelado e nada vai no dataTransfer', !!single && single.prevented && single.types.length === 0, single);
  await key('Escape', {}, '#list');

  // Conversas: a pílula conta linhas ("2 conversas") e o drop resolve as conversas e move tudo
  const mc = batchModel({ conversations: true });
  threadOn(mc, 'INBOX', [10, 8, 2], 'ta');
  await fresh(mc);
  await realClick(10, ['meta']);
  await realClick(9, ['meta']);
  mark = calls.length;
  const dc = await dragFrom(9);
  await dropOn('Big');
  await after();
  mv = callsOf('move', mark);
  const th = callsOf('thread', mark);
  check('com Agrupar: conversa (10, 8, 2) + a 9 → pílula "2 conversas", um thread só da conversa e um move de [2,8,9,10] para Big', !!dc && !!dc.pill && dc.pill.text === '2 conversas' && th.length === 1 && mv.length === 1 && arr(sortNum(mv[0].params.uids)) === '[2,8,9,10]' && JSON.stringify(mv[0].params.to) === '{"folder":"Big"}', { pill: dc && dc.pill, th: th.map((c) => c.params), mv: mv.map((c) => c.params) });
}

/** O menu aberto: rótulo e itens com título (o menuItems não traz o título). */
const menuNow = () => js(`(() => { const s = window.__mailSmoke.state(); return { label: s.menu && s.menu.label, items: Array.from(document.querySelectorAll('.popmenu-item'), (n) => ({ label: n.querySelector('.lbl').textContent, role: n.getAttribute('role'), checked: n.getAttribute('aria-checked'), disabled: n.getAttribute('aria-disabled') === 'true', title: n.getAttribute('title') })) }; })()`);
/** Botão direito sintético no meio da linha. */
const rowMenuAt = (uid) => js(`(() => { const r = document.querySelector('#list .msg[data-uid="${uid}"]'); if (!r) return false; const q = r.getBoundingClientRect(); r.querySelector('.msg-main').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: q.left + 40, clientY: q.top + 10 })); return true; })()`);
const menuTargets = () => js(`Array.from(document.querySelectorAll('#list .msg.menu-target'), (r) => Number(r.dataset.uid))`);
const MENU_TAGS = [{ id: 't1', keyword: 'palette_trabalho', name: 'Trabalho', tone: 1 }, { id: 't2', keyword: 'palette_casa', name: 'Casa', tone: 3 }];

async function scenario80() {
  console.log('== 80. menus da seleção: "Selecionar" no fim do menu da linha (com a escolhida), botão direito fora da seleção age só na linha (.menu-target, o cursor fica), "Ações das selecionadas" com etiqueta mista, Shift+F10, coluna única com as ações no cabeçalho e "Mais ações"');
  const m = batchModel({ tags: MENU_TAGS, flags: { 'INBOX:6': { seen: false } }, fields: { 'INBOX:8': { keywords: ['palette_trabalho'] }, 'INBOX:6': { keywords: ['palette_trabalho', 'palette_casa'] }, 'INBOX:2': { keywords: ['palette_casa'] } } });
  await fresh(m);
  // Fora do modo: o menu da 1.6.0 igual no começo e "Selecionar" por último (título ⌘+clique)
  await rowMenuAt(9);
  await sleep(150);
  let mn = await menuNow();
  const last = mn.items[mn.items.length - 1] || {};
  check('fora do modo: "Ações da mensagem", 1º item "Marcar como não lida" (como na 1.6.0) e "Selecionar" por último, com o título "⌘+clique"', mn.label === 'Ações da mensagem' && mn.items[0].label === 'Marcar como não lida' && last.label === 'Selecionar' && last.title === '⌘+clique' && mn.items.filter((i) => i.label === 'Selecionar').length === 1, mn);
  await key('Escape', {}, '.popmenu');
  // "Selecionar" pelo menu com a 8 aberta: entra com a 8 e a 4, sem abrir a 4
  await realClick(8);
  await settle(300);
  let mark = calls.length;
  await rowMenuAt(4);
  await sleep(150);
  await menuPick('Selecionar');
  await sleep(150);
  let s = await smoke();
  check('"Selecionar" pelo menu (com a 8 aberta) entra no modo com a 8 e a 4, sem abrir a 4; a 8 fecha', s.selection.mode && arr(s.selection.uids) === '[4,8]' && s.openUid === null && !opensSince(mark).length, { sel: s.selection, open: s.openUid });
  // No modo, botão direito numa linha de fora: age só nela, o cursor e a seleção ficam, o contorno some ao fechar
  const cursor = s.selection.cursor;
  await rowMenuAt(3);
  await sleep(150);
  mn = await menuNow();
  const lit = await menuTargets();
  s = await smoke();
  const during = { cursor: s.selection.cursor, uids: s.selection.uids };
  await key('Escape', {}, '.popmenu');
  const litAfter = await menuTargets();
  check('no modo, botão direito na 3 (fora da seleção): "Ações da mensagem" com "Selecionar", a 3 com o contorno .menu-target, o cursor (4) e a seleção não mudam; Esc tira o contorno', mn.label === 'Ações da mensagem' && (mn.items[mn.items.length - 1] || {}).label === 'Selecionar' && arr(lit) === '[3]' && during.cursor === cursor && arr(during.uids) === '[4,8]' && litAfter.length === 0, { mn, lit, during, cursor, litAfter });
  mark = calls.length;
  await rowMenuAt(3);
  await sleep(150);
  await menuPick('Marcar com estrela');
  await after();
  let fl = callsOf('setFlags', mark);
  s = await smoke();
  check('"Marcar com estrela" desse menu vale só para a 3 (setFlags [3]); a seleção 4 e 8 e o cursor ficam; o contorno sai', fl.length === 1 && JSON.stringify(fl[0].params.uids) === '[3]' && arr(s.selection.uids) === '[4,8]' && s.selection.cursor === cursor && (await menuTargets()).length === 0, { fl: fl.map((c) => c.params), sel: s.selection });
  // "Selecionar" no modo, numa linha de fora: soma
  await rowMenuAt(6);
  await sleep(150);
  await menuPick('Selecionar');
  await sleep(150);
  s = await smoke();
  check('"Selecionar" no modo, na 6: soma às marcadas (4, 6, 8), sem abrir', arr(s.selection.uids) === '[4,6,8]' && s.openUid === null, s.selection);
  // Botão direito numa marcada: o menu das selecionadas, com a etiqueta mista
  await rowMenuAt(8);
  await sleep(150);
  mn = await menuNow();
  const labels = mn.items.map((i) => i.label);
  const work = mn.items.find((i) => i.label === 'Trabalho') || {};
  const home = mn.items.find((i) => i.label === 'Casa') || {};
  check('botão direito na 8 (marcada): "Ações das selecionadas" — lidas, não lidas, estrela, as etiquetas, Gerenciar, Arquivar, Mover, Spam, Apagar, Tirar da seleção, Limpar seleção', mn.label === 'Ações das selecionadas' && labels.join('|') === 'Marcar como lidas|Marcar como não lidas|Marcar com estrela|Trabalho|Casa|Gerenciar etiquetas…|Arquivar|Mover para…|Spam|Apagar|Tirar da seleção|Limpar seleção', labels);
  check('etiquetas das selecionadas: Trabalho (na 8 e na 6) e Casa (só na 6) vêm mistas (aria-checked="mixed", menuitemcheckbox)', work.checked === 'mixed' && home.checked === 'mixed' && work.role === 'menuitemcheckbox', { work, home });
  const dash = await js(`(() => { const b = Array.from(document.querySelectorAll('.popmenu-item')).find((n) => n.querySelector('.lbl').textContent === 'Trabalho'); const c = b && b.querySelector('.popmenu-check'); if (!c) return null; const svg = c.querySelector('svg'); return { visible: getComputedStyle(c).visibility, svg: svg ? getComputedStyle(svg).display : null, dash: getComputedStyle(c, '::after').content }; })()`);
  check('a mista mostra um traço no lugar do ✓', !!dash && dash.visible === 'visible' && dash.svg === 'none' && dash.dash !== 'none', dash);
  mark = calls.length;
  await menuPick('Trabalho');
  await after();
  const put = callsOf('setTags', mark);
  mn = await menuNow();
  const workNow = (mn.items.find((i) => i.label === 'Trabalho') || {}).checked;
  mark = calls.length;
  await menuPick('Trabalho');
  await after();
  const take = callsOf('setTags', mark);
  const open = !!(await smoke()).menu;
  check('escolher a mista põe em todas (setTags add [palette_trabalho] em 4, 6 e 8), o menu fica aberto e marcada; de novo tira de todas', put.length === 1 && arr(sortNum(put[0].params.uids)) === '[4,6,8]' && JSON.stringify(put[0].params.add) === '["palette_trabalho"]' && put[0].params.remove.length === 0 && workNow === 'true' && take.length === 1 && JSON.stringify(take[0].params.remove) === '["palette_trabalho"]' && arr(sortNum(take[0].params.uids)) === '[4,6,8]' && open, { put: put.map((c) => c.params), workNow, take: take.map((c) => c.params), open });
  await key('Escape', {}, '.popmenu');
  // "Tirar da seleção" no menu aberto na 6
  await rowMenuAt(6);
  await sleep(150);
  await menuPick('Tirar da seleção');
  await sleep(150);
  s = await smoke();
  check('"Tirar da seleção" (menu aberto na 6) deixa 4 e 8', arr(s.selection.uids) === '[4,8]', s.selection);
  // Shift+F10: cursor na marcada = o das selecionadas; na de fora = o da linha
  await js(`document.getElementById('list').focus(); true`);
  await js(`(() => { state.selectedUid = 8; markSelection(); return true; })()`);
  await key('F10', { shiftKey: true }, '#list');
  await sleep(150);
  const kb1 = (await menuNow()).label;
  await key('Escape', {}, '.popmenu');
  await key('j', {}, '#list');
  await sleep(100);
  const cur = (await smoke()).selection.cursor;
  await key('F10', { shiftKey: true }, '#list');
  await sleep(150);
  const kb2 = await menuNow();
  const lit2 = await menuTargets();
  await key('Escape', {}, '.popmenu');
  check('Shift+F10 com o cursor na 8 (marcada) abre "Ações das selecionadas"; j (só anda: 7) e Shift+F10 abre "Ações da mensagem" da 7, com o contorno', kb1 === 'Ações das selecionadas' && cur === 7 && kb2.label === 'Ações da mensagem' && arr(lit2) === '[7]', { kb1, cur, kb2: kb2.label, lit2 });
  // Arquivar pelo menu das selecionadas: o lote, o foco volta à lista
  mark = calls.length;
  await rowMenuAt(4);
  await sleep(150);
  await menuPick('Arquivar');
  await after();
  const mv = callsOf('move', mark);
  const focus = await js(`document.activeElement && document.activeElement.id`);
  check('"Arquivar" do menu das selecionadas: um move de [4,8] para archive, "2 mensagens arquivadas" com Desfazer e o foco na lista', mv.length === 1 && arr(sortNum(mv[0].params.uids)) === '[4,8]' && mv[0].params.to === 'archive' && (await toastsOf()).some((x) => x.text === '2 mensagens arquivadas' && x.undo) && focus === 'list', { mv: mv.map((c) => c.params), focus, toasts: await toastsOf() });
  // Win/Linux: o título é Ctrl+clique
  await fresh(batchModel({ info: { platform: 'linux' } }));
  await rowMenuAt(9);
  await sleep(150);
  mn = await menuNow();
  await key('Escape', {}, '.popmenu');
  check('Win/Linux: "Selecionar" com o título "Ctrl+clique"', (mn.items[mn.items.length - 1] || {}).label === 'Selecionar' && (mn.items[mn.items.length - 1] || {}).title === 'Ctrl+clique', mn.items.slice(-1));

  // Coluna única (≤ 720 px): as ações no cabeçalho da lista, com "Mais ações"
  const mc = batchModel({ tags: MENU_TAGS, data: { INBOX: { uids: range(1, 10) }, Archive: { uids: range(1, 3) }, Trash: { uids: range(1, 3) }, Spam: { uids: [] }, Big: { uids: [] } } });
  await fresh(mc);
  const [w, h] = win.getSize();
  win.setSize(640, 700);
  await sleep(400);
  await realClick(9, ['meta']);
  await realClick(8, ['meta']);
  s = await smoke();
  const headTools = s.listTools;
  const reading = await js(`document.body.classList.contains('reading')`);
  mark = calls.length;
  await click('#list-head [data-action="sel-more"]');
  await sleep(150);
  mn = await menuNow();
  await menuPick('Marcar com estrela');
  await after();
  fl = callsOf('setFlags', mark);
  check('coluna única: o cabeçalho tem a caixa, Arquivar, Apagar, Mover para…, Mais ações e o ×; sem body.reading', headTools.join('|') === 'Selecionar todas as carregadas|Arquivar|Apagar|Mover para…|Mais ações|Limpar seleção' && !reading, { headTools, reading });
  check('"Mais ações": lidas, não lidas, estrela, Etiquetas…, Spam; "Marcar com estrela" põe a estrela nas duas', mn.label === 'Mais ações' && mn.items.map((i) => i.label).join('|') === 'Marcar como lidas|Marcar como não lidas|Marcar com estrela|Etiquetas…|Spam' && fl.length === 1 && arr(sortNum(fl[0].params.uids)) === '[8,9]' && JSON.stringify(fl[0].params.add) === '["\\\\Flagged"]', { mn, fl: fl.map((c) => c.params) });
  await click('#list-head [data-action="sel-more"]');
  await sleep(150);
  await menuPick('Etiquetas…');
  await sleep(150);
  const tagMenu = await menuNow();
  await key('Escape', {}, '.popmenu');
  check('"Etiquetas…" de "Mais ações" abre o menu de etiquetas das marcadas', tagMenu.items.some((i) => i.label === 'Trabalho' && i.role === 'menuitemcheckbox') && tagMenu.items.some((i) => i.label === 'Casa'), tagMenu);
  mark = calls.length;
  await js(`(() => { const b = document.querySelector('#list-head [data-action="sel-archive"]'); b.focus(); b.click(); return true; })()`);
  await after();
  const mvs = callsOf('move', mark);
  const focusS = await js(`document.activeElement && document.activeElement.id`);
  s = await smoke();
  check('coluna única: Arquivar do cabeçalho arquiva as duas (um move), a seleção acaba, o cabeçalho volta ao normal e o foco fica na lista', mvs.length === 1 && arr(sortNum(mvs[0].params.uids)) === '[8,9]' && mvs[0].params.to === 'archive' && !s.selection.mode && !s.listTools.includes('Arquivar') && focusS === 'list', { mvs: mvs.map((c) => c.params), focusS, tools: s.listTools });
  await openFolder('Archive');
  await selAll();
  const archTool = await js(`(() => { const b = document.querySelector('#list-head [data-action="sel-archive"]'); return b ? { disabled: b.disabled, title: b.title } : null; })()`);
  await openFolder('Trash');
  await selAll();
  const trashTools = (await smoke()).listTools;
  // Voltar à largura: as ações saem do cabeçalho (ficam no painel)
  win.setSize(w, h);
  await sleep(500);
  const wide = (await smoke()).listTools;
  check('coluna única: no Arquivo, Arquivar desligado ("Já está no arquivo"); na Lixeira, "Apagar de vez"; de volta à largura, o cabeçalho fica só com a caixa e o ×', !!archTool && archTool.disabled && archTool.title === 'Já está no arquivo' && trashTools.includes('Apagar de vez') && wide.join('|') === 'Selecionar todas as carregadas|Limpar seleção', { archTool, trashTools, wide });
}

async function scenario82() {
  console.log('== 82. Agendados sem seleção: a seleção da pasta some ao abrir Agendados; sem caixa, aria-multiselectable="false"; Shift/⌘/Ctrl-clique abrem o agendado; x, Espaço, ⌘A e Shift+↓ não marcam; sem menu da linha nem arrastar; Delete com o agendado aberto pergunta como na 1.6.0');
  for (const platform of ['darwin', 'linux']) {
    const mac = platform === 'darwin';
    const tag = mac ? 'Mac' : 'Win/Linux';
    const store = schedFake([{ id: 'a' }, { id: 'b', sendAt: Date.now() + 7200 * 1000 }, { id: 'c', sendAt: Date.now() + 9000 * 1000 }]);
    await fresh(schedModel(store, { info: { platform } }));
    await modClick(9, mac);
    await modClick(8, mac);
    const before = (await smoke()).selection;
    await click('#folders .sched-row .folder');
    await settle();
    let s = await smoke();
    const sch = await js(`({ multi: document.getElementById('list').getAttribute('aria-multiselectable'), checks: Array.from(document.querySelectorAll('#list .msg[data-job] .msg-check')).filter((c) => getComputedStyle(c).display !== 'none').length, rows: document.querySelectorAll('#list .msg[data-job]').length, selecting: document.getElementById('list').classList.contains('selecting'), tools: window.__mailSmoke.state().listTools })`);
    check(`${tag}: a seleção da Entrada (2) some ao abrir Agendados; a lista sem caixa, aria-multiselectable="false" e o cabeçalho sem as ferramentas da seleção`, before.mode && before.count === 2 && !(s.selection && s.selection.mode) && sch.multi === 'false' && sch.rows === 3 && sch.checks === 0 && !sch.selecting && !sch.tools.includes('Selecionar todas as carregadas'), { before, sch, sel: s.selection });
    // Cliques com modificadores abrem o agendado
    const opens = [];
    for (const [id, opts] of [['b', { shiftKey: true }], ['c', mac ? { metaKey: true } : { ctrlKey: true }], ['a', { shiftKey: true, metaKey: true, ctrlKey: true }]]) {
      await js(`(() => { const n = document.querySelector('#list .msg[data-job="${id}"] .msg-main'); if (n) n.dispatchEvent(new MouseEvent('click', Object.assign({ bubbles: true, cancelable: true }, ${JSON.stringify(opts)}))); return true; })()`);
      await settle(300);
      s = await smoke();
      opens.push(s.schedOpen && s.schedOpen.id);
    }
    check(`${tag}: Shift-clique, ${mac ? '⌘' : 'Ctrl'}-clique e o clique com todos abrem o agendado (b, c, a), sem modo de seleção`, opens.join(',') === 'b,c,a' && !(s.selection && s.selection.mode), { opens, sel: s.selection });
    // Teclas da seleção não agem
    await js(`document.getElementById('list').focus(); true`);
    const xPrev = await keyPrevented('x', {}, '#list');
    const spPrev = await keyPrevented(' ', {}, '#list');
    const aPrev = await keyPrevented('a', mac ? { metaKey: true } : { ctrlKey: true }, '#list');
    await key('ArrowDown', { shiftKey: true }, '#list');
    await settle(200);
    s = await smoke();
    const multi = await js(`document.getElementById('list').getAttribute('aria-multiselectable')`);
    check(`${tag}: x, Espaço e ${mac ? '⌘A' : 'Ctrl+A'} não marcam (sem preventDefault) e Shift+↓ anda como ↓, sem modo`, !xPrev && !spPrev && !aPrev && !(s.selection && s.selection.mode) && multi === 'false', { xPrev, spPrev, aPrev, sel: s.selection, open: s.schedOpen && s.schedOpen.id });
    // Botão direito e arrastar: nada
    const ctx = await js(`(() => { const n = document.querySelector('#list .msg[data-job="a"] .msg-main'); const e = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 40 }); n.dispatchEvent(e); const dt = new DataTransfer(); const d = new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }); n.dispatchEvent(d); return { menu: !!window.__mailSmoke.state().menu, drag: d.defaultPrevented, types: Array.from(dt.types) }; })()`);
    check(`${tag}: botão direito num agendado não abre menu da linha (nem "Selecionar") e o arrasto dele é cancelado`, !ctx.menu && ctx.drag && ctx.types.length === 0, ctx);
    // Delete com o agendado aberto: a pergunta da 1.6.0 (sem move)
    const mark = calls.length;
    s = await smoke();
    const openId = s.schedOpen && s.schedOpen.id;
    await key('Delete', {}, '#list');
    await sleep(200);
    s = await smoke();
    const modal = s.modal;
    const ask = await js(`(document.querySelector('#modal-root h2') || {}).textContent || ''`);
    await key('Escape', {}, '#modal-root .modal');
    await settle(200);
    check(`${tag}: Delete com o agendado aberto (${openId}) pergunta "Excluir esta mensagem agendada?" como na 1.6.0, sem move nem setFlags`, !!openId && modal === 'confirm' && ask === 'Excluir esta mensagem agendada?' && callsOf('move', mark).length === 0 && callsOf('setFlags', mark).length === 0 && store.jobs.length === 3, { openId, modal, ask, jobs: store.jobs.length });
  }
}

// ---------- 90–92. A caixa (box), o apagar de vez com UIDVALIDITY e a contagem do esvaziar (1.7, revisão W2) ----------
const OTHER_BOX = 'ffffffffffffffff';
const toastNodes = () => js(`Array.from(document.querySelectorAll('#toasts .toast:not(.leaving)'), (t) => ({ text: t.querySelector('.toast-text').textContent, action: (t.querySelector('.toast-action') || {}).textContent || null, error: t.classList.contains('error'), sticky: t.classList.contains('sticky') }))`);
const clickToastAction = (re) => js(`(() => { const t = Array.from(document.querySelectorAll('#toasts .toast:not(.leaving)')).reverse().find((n) => ${re}.test(n.querySelector('.toast-text').textContent) && n.querySelector('.toast-action')); if (!t) return false; t.querySelector('.toast-action').click(); return true; })()`);

// 90. seg-2: o apagar de vez (lote e uma mensagem) leva a UIDVALIDITY e a caixa da lista; stale = nada apagado + recarga
async function scenario90() {
  console.log('== 90. apagar de vez com a UIDVALIDITY e a caixa da lista: o lote e uma mensagem levam as duas; stale = "Nada foi apagado." e a lista recarrega');
  let m = batchModel({ info: { platform: 'darwin', batchChunk: 4 }, data: { INBOX: { uids: [] }, Archive: { uids: [] }, Trash: { uids: range(1, 10) }, Spam: { uids: [] }, Big: { uids: [] } } });
  await fresh(m);
  await openFolder('Trash');
  let s = await smoke();
  check('a lista da Lixeira guarda a caixa da página (a do motor)', s.box && s.box.list === TEST_BOX && s.box.info === TEST_BOX && s.box.epoch === 0, s.box);
  await selAll();
  let mark = calls.length;
  await key('Delete', {}, '#list');
  await sleep(200);
  await click('#confirm-ok');
  await after();
  let del = callsOf('deleteForever', mark);
  check('lote (⌘A + Delete na Lixeira): os 3 pedaços levam uidValidity "1" e a caixa da lista', del.length === 3 && del.every((c) => c.params.folder === 'Trash' && c.params.uidValidity === '1' && c.params.box === TEST_BOX), del.map((c) => c.params));
  // Uma mensagem (Delete com ela aberta) na Lixeira
  m = batchModel({ data: { INBOX: { uids: [] }, Archive: { uids: [] }, Trash: { uids: range(1, 5) }, Spam: { uids: [] }, Big: { uids: [] } } });
  await fresh(m);
  await openFolder('Trash');
  await click('#list .msg[data-uid="5"]');
  await settle(300);
  mark = calls.length;
  await key('Delete', {}, 'body');
  await sleep(250);
  await click('#confirm-ok');
  await after();
  del = callsOf('deleteForever', mark);
  check('uma mensagem: deleteForever { folder: Trash, uids: [5], uidValidity: "1", box } e ela sai', del.length === 1 && JSON.stringify(del[0].params) === JSON.stringify({ folder: 'Trash', uids: [5], uidValidity: '1', box: TEST_BOX }) && JSON.stringify(m.data.Trash.uids) === '[1,2,3,4]', del.map((c) => c.params));
  // A Lixeira foi recriada por outro programa (UIDVALIDITY 2): a tela ainda mostra a lista de antes
  m.data.Trash.v = '2';
  await click('#list .msg[data-uid="4"]');
  await settle(300);
  mark = calls.length;
  const lists = listCalls('Trash').length;
  await key('Delete', {}, 'body');
  await sleep(250);
  await click('#confirm-ok');
  await after();
  let ts = await toastNodes();
  s = await smoke();
  del = callsOf('deleteForever', mark);
  check('UIDVALIDITY nova: o pedido leva a da lista ("1"), o motor diz stale e a tela avisa "Nada foi apagado. A pasta mudou no servidor…" (erro)', del.length === 1 && del[0].params.uidValidity === '1' && ts.some((t) => t.text === 'Nada foi apagado. A pasta mudou no servidor desde que a lista foi carregada.' && t.error), { del: del.map((c) => c.params), ts });
  check('... nada foi apagado e a lista recarrega (a 4 volta, com a UIDVALIDITY nova)', JSON.stringify(m.data.Trash.uids) === '[1,2,3,4]' && listCalls('Trash').length > lists && s.messages.some((x) => x.uid === 4), { uids: m.data.Trash.uids, lists: listCalls('Trash').length - lists, shown: s.messages.map((x) => x.uid) });
  // Lote com a conta em outra caixa (o motor responde stale no 1º pedaço): nada apagado, os outros pedaços não vão
  m = batchModel({ info: { platform: 'darwin', batchChunk: 4 }, data: { INBOX: { uids: [] }, Archive: { uids: [] }, Trash: { uids: range(1, 10) }, Spam: { uids: [] }, Big: { uids: [] } } });
  await fresh(m);
  await openFolder('Trash');
  m.box = OTHER_BOX;
  await selAll();
  mark = calls.length;
  await key('Delete', {}, '#list');
  await sleep(200);
  await click('#confirm-ok');
  await after();
  ts = await toastNodes();
  s = await smoke();
  del = callsOf('deleteForever', mark);
  check('lote com a caixa trocada: 1 pedido só, "Nada foi apagado. A conta mudou de servidor ou de usuário…", as 10 ficam e voltam à lista', del.length === 1 && del[0].params.box === TEST_BOX && ts.some((t) => t.text === 'Nada foi apagado. A conta mudou de servidor ou de usuário desde que a lista foi carregada.' && t.error) && m.data.Trash.uids.length === 10 && s.messages.length === 10, { del: del.map((c) => c.params), ts, n: s.messages.length });
}

// 91. motor-1: o evento 'account' com outra caixa tira o "Continuar" do esvaziar, para o que está em curso e tira os
// "Desfazer" à vista (o ⌘Z fica sem nada); a mesma caixa não mexe em nada
async function scenario91() {
  console.log('== 91. a conta mudou de caixa (evento account): sem "Continuar" no esvaziar, o esvaziar em curso para, os "Desfazer" à vista saem');
  const UNDO = process.platform === 'darwin' ? { metaKey: true } : { ctrlKey: true };
  // O "Desfazer" à vista: a mesma caixa não mexe; outra caixa tira o aviso e o ⌘Z não manda nada
  await fresh({ folders: FOLDERS, data: { INBOX: INBOX(), Big: { uids: range(1, 120) } }, openable: true });
  await archiveRow(10);
  send('account', { name: 'Teste', box: TEST_BOX });
  await sleep(200);
  let u = await undoState();
  let s = await smoke();
  check('evento account com a mesma caixa: o "Arquivada" com Desfazer fica e o ⌘Z ainda o acionaria', u.undo === 'Arquivada' && (s.box || {}).epoch === 0, { u, box: s.box });
  send('account', { name: 'Teste', box: OTHER_BOX });
  await sleep(400);
  u = await undoState();
  s = await smoke();
  let mark = calls.length;
  await key('z', UNDO, 'body');
  await settle(300);
  check('evento account com outra caixa: o aviso com Desfazer sai, nada para o ⌘Z e nenhum move vai ao motor', !u.toasts.some((t) => t.text === 'Arquivada') && u.undo === null && (s.box || {}).info === OTHER_BOX && (s.box || {}).epoch === 1 && callsOf('move', mark).length === 0, { u, box: s.box, moves: callsOf('move', mark).map((c) => c.params) });
  // O esvaziar que parou: o aviso fixo perde o "Continuar"
  let m = emptyModel();
  m.emptyFail = (n) => {
    if (n !== 2) return null;
    m.data.Trash.uids = m.data.Trash.uids.slice(1000);
    return { code: 'offline', message: 'A conexão com o servidor caiu. Tente de novo.', deleted: 1000 };
  };
  await fresh(m);
  await openFolder('Trash');
  await click('#list-head .empty-folder');
  await settle();
  await click('#confirm-ok');
  s = await waitSmoke((x) => !x.emptying && x.toasts.some((t) => /^Não foi possível/.test(t)));
  let ts = await toastNodes();
  const failText = 'Não foi possível terminar de esvaziar a Lixeira: A conexão com o servidor caiu. Tente de novo. · 3.000 de 5.000 já saíram';
  const before = ts.find((t) => t.text === failText);
  send('account', { name: 'Teste', box: OTHER_BOX });
  await sleep(300);
  ts = await toastNodes();
  const afterBox = ts.find((t) => t.text === failText);
  mark = calls.length;
  check('erro no meio com "Continuar"; a caixa muda: o aviso fica (o texto e o progresso) e o "Continuar" sai', !!before && before.action === 'Continuar' && before.sticky && !!afterBox && afterBox.action === null && afterBox.sticky, { before, afterBox, ts });
  // O esvaziar em curso quando a caixa muda: para depois da fatia, sem "Continuar"
  m = emptyModel({ emptyDelay: 450 });
  await fresh(m);
  await openFolder('Trash');
  mark = calls.length;
  await click('#list-head .empty-folder');
  await settle();
  await click('#confirm-ok');
  await waitSmoke((x) => !!x.emptying, 3000);
  send('account', { name: 'Teste', box: OTHER_BOX });
  s = await waitSmoke((x) => !x.emptying, 8000);
  await settle();
  ts = await toastNodes();
  const runs = emptyCalls(mark).filter((p) => !p.dryRun);
  const stopText = 'Não foi possível terminar de esvaziar a Lixeira: A conta mudou desde a confirmação. · 2.000 de 5.000 já saíram';
  check('em curso: a fatia que estava no servidor termina, nenhuma outra vai; o aviso "… A conta mudou desde a confirmação. · 2.000 de 5.000 já saíram" sem "Continuar"', runs.length === 1 && runs[0].box === TEST_BOX && ts.some((t) => t.text === stopText && t.action === null && t.error) && m.data.Trash.uids.length === 3000, { runs: runs.length, ts, left: m.data.Trash.uids.length });
  // Um plano pedido antes da troca e confirmado depois: nada roda
  m = emptyModel({ planDelay: 600 });
  await fresh(m);
  await openFolder('Trash');
  mark = calls.length;
  await click('#list-head .empty-folder');
  await sleep(150);
  send('account', { name: 'Teste', box: OTHER_BOX });
  await settle();
  await click('#confirm-ok');
  await after();
  ts = await toastNodes();
  check('plano de antes da troca, confirmado depois: "A conta mudou desde a confirmação." e nenhuma fatia', emptyCalls(mark).filter((p) => !p.dryRun).length === 0 && ts.some((t) => t.text === 'A conta mudou desde a confirmação.' && t.error) && m.data.Trash.uids.length === 5000, { ts, calls: emptyCalls(mark) });
}

// 92. tela-2: a contagem do esvaziar — o detail.deleted da fatia que caiu entra; o que o escopo perdeu de verdade
// (expect − remaining) também; o "Desfazer" (Lixeira → Entrada) no meio não conta como apagada
async function scenario92() {
  console.log('== 92. contagem do esvaziar: a fatia que caiu diz quantas tirou; o escopo de verdade; o Desfazer no meio não conta');
  // A 2ª fatia cai depois de tirar 1000 (o motor diz deleted 1000): "3.000 de 5.000"; o Continuar termina em 5.000
  let m = emptyModel();
  m.emptyFail = (n) => {
    if (n !== 2) return null;
    m.data.Trash.uids = m.data.Trash.uids.slice(1000);
    return { code: 'offline', message: 'A conexão com o servidor caiu. Tente de novo.', deleted: 1000 };
  };
  await fresh(m);
  await openFolder('Trash');
  await click('#list-head .empty-folder');
  await settle();
  await click('#confirm-ok');
  await waitSmoke((x) => !x.emptying && x.toasts.some((t) => /^Não foi possível/.test(t)));
  let ts = await toastNodes();
  check('a fatia que caiu com deleted 1000: "… · 3.000 de 5.000 já saíram" (2.000 da 1ª + 1.000 dela)', ts.some((t) => t.text === 'Não foi possível terminar de esvaziar a Lixeira: A conexão com o servidor caiu. Tente de novo. · 3.000 de 5.000 já saíram' && t.action === 'Continuar'), ts);
  m.emptyFail = null;
  await clickToastAction('/terminar de esvaziar/');
  await waitSmoke((x) => !x.emptying);
  await settle();
  let s = await smoke();
  check('Continuar: "Lixeira esvaziada · 5.000 mensagens apagadas para sempre" (não 4.000)', s.toasts.includes('Lixeira esvaziada · 5.000 mensagens apagadas para sempre'), s.toasts);
  // A fatia caiu sem dizer quantas (queda depois do EXPUNGE): o aviso mostra o que sabe; a fatia seguinte acerta pelo escopo
  m = emptyModel();
  m.emptyFail = (n) => {
    if (n !== 2) return null;
    m.data.Trash.uids = m.data.Trash.uids.slice(1000);
    return { code: 'offline', message: 'A conexão com o servidor caiu. Tente de novo.' };
  };
  await fresh(m);
  await openFolder('Trash');
  await click('#list-head .empty-folder');
  await settle();
  await click('#confirm-ok');
  await waitSmoke((x) => !x.emptying && x.toasts.some((t) => /^Não foi possível/.test(t)));
  ts = await toastNodes();
  const known = ts.some((t) => /· 2\.000 de 5\.000 já saíram$/.test(t.text));
  m.emptyFail = null;
  await clickToastAction('/terminar de esvaziar/');
  await waitSmoke((x) => !x.emptying);
  await settle();
  s = await smoke();
  check('sem deleted no erro: "2.000 de 5.000" e o Continuar fecha em 5.000 pelo que sobrou no escopo (expect − remaining)', known && s.toasts.includes('Lixeira esvaziada · 5.000 mensagens apagadas para sempre'), { ts, toasts: s.toasts });
  // O "Desfazer" de um mover para a Lixeira pedido no meio do esvaziar: a que voltou não conta como apagada
  m = emptyModel({ emptyDelay: 450 });
  m.handlers.move = async (p) => {
    const src = m.data[p.folder];
    const destPath = typeof p.to === 'string' ? { trash: 'Trash', archive: 'Archive', inbox: 'INBOX' }[p.to] : p.to && p.to.folder;
    const dst = m.data[destPath];
    if (!src || !dst) return { ok: false, error: { code: 'not-found', message: 'A pasta não existe mais no servidor.' } };
    const map = [];
    for (const u of p.uids.slice().sort((a, b) => a - b)) {
      const i = src.uids.indexOf(u);
      if (i < 0) continue;
      src.uids.splice(i, 1);
      const nu = (dst.uids.length ? Math.max(...dst.uids) : 0) + 1;
      dst.uids.push(nu);
      map.push([u, nu]);
    }
    return { ok: true, value: { to: destPath, uidValidity: '1', map, box: TEST_BOX } };
  };
  await fresh(m);
  await click('#list .msg[data-uid="10"]');
  await settle(300);
  await key('Delete', {}, 'body');
  await after();
  const moved = m.data.Trash.uids.includes(5001);
  await openFolder('Trash');
  const mark = calls.length;
  await click('#list-head .empty-folder');
  await settle();
  await click('#confirm-ok');
  await waitSmoke((x) => !!x.emptying, 3000);
  const undone = await clickToastAction('/Lixeira/');
  await waitSmoke((x) => !x.emptying, 10000);
  await settle();
  s = await smoke();
  const plan = emptyCalls(mark).find((p) => p.dryRun) ? null : emptyCalls(mark)[0];
  check('o Desfazer no meio (a 5001 volta à Entrada): "Lixeira esvaziada · 5.000 mensagens apagadas para sempre" (o plano tinha 5.001)', moved && undone && m.data.INBOX.uids.length === 10 && emptyCalls(mark).some((p) => p.expect === 5001) && s.toasts.includes('Lixeira esvaziada · 5.000 mensagens apagadas para sempre'), { moved, undone, inbox: m.data.INBOX.uids.length, plan, toasts: s.toasts });
  // (92c, delta-tela-1) Sem falha nenhuma, outro aparelho devolve 500 da Lixeira à Entrada entre a 1ª e a 2ª fatia: elas
  // estão a salvo — o fim conta só o que as fatias tiraram (4.500), não o que o escopo perdeu (5.000)
  const rescue = (model, n) => {
    const out = model.data.Trash.uids.splice(0, n);
    for (const u of out) model.data.INBOX.uids.push(10000 + u);
  };
  m = emptyModel();
  m.emptyFail = (n) => {
    if (n === 2) rescue(m, 500);
    return null;
  };
  await fresh(m);
  await openFolder('Trash');
  await click('#list-head .empty-folder');
  await settle();
  await click('#confirm-ok');
  await waitSmoke((x) => !x.emptying && x.toasts.some((t) => /^Lixeira esvaziada/.test(t)), 10000);
  await settle();
  s = await smoke();
  const endC = s.toasts.filter((t) => /^Lixeira esvaziada|já saíram/.test(t));
  check('92c: 500 devolvidas à Entrada por outro aparelho entre as fatias: "Lixeira esvaziada · 4.500 mensagens apagadas para sempre" (as 500 estão na Entrada)', s.toasts.includes('Lixeira esvaziada · 4.500 mensagens apagadas para sempre') && !s.toasts.some((t) => /5\.000 mensagens apagadas/.test(t)) && m.data.Trash.uids.length === 0 && m.data.INBOX.uids.length === 510 && m.slices === 3, { toasts: endC, trash: m.data.Trash.uids.length, inbox: m.data.INBOX.uids.length, slices: m.slices });
  // (92d) As mesmas 500 salvas entre duas fatias que responderam e, depois, uma fatia que cai sem dizer quantas tirou (não
  // tirou nenhuma): o aviso diz 4.000 (não 4.500) e o Continuar fecha em 4.500 — a conta da fatia desconhecida é só o que
  // sumiu do escopo desde a última fatia que respondeu
  m = emptyModel();
  m.emptyFail = (n) => {
    if (n === 2) rescue(m, 500);
    return n === 3 ? { code: 'offline', message: 'A conexão com o servidor caiu. Tente de novo.' } : null;
  };
  await fresh(m);
  await openFolder('Trash');
  await click('#list-head .empty-folder');
  await settle();
  await click('#confirm-ok');
  await waitSmoke((x) => !x.emptying && x.toasts.some((t) => /já saíram/.test(t)), 10000);
  ts = await toastNodes();
  const midD = ts.find((t) => /já saíram/.test(t.text));
  m.emptyFail = null;
  await clickToastAction('/já saíram/');
  await waitSmoke((x) => !x.emptying && x.toasts.some((t) => /^Lixeira esvaziada/.test(t)), 10000);
  await settle();
  s = await smoke();
  check('92d: 500 salvas entre fatias e depois uma queda sem deleted: "… · 4.000 de 5.000 já saíram" e o Continuar fecha em "4.500 mensagens apagadas para sempre"', !!midD && /· 4\.000 de 5\.000 já saíram$/.test(midD.text) && s.toasts.includes('Lixeira esvaziada · 4.500 mensagens apagadas para sempre') && m.data.Trash.uids.length === 0 && m.data.INBOX.uids.length === 510, { mid: midD && midD.text, toasts: s.toasts.filter((t) => /^Lixeira esvaziada/.test(t)), trash: m.data.Trash.uids.length });
}

// ---------- revisão W2 da tela (1.7): tela-1, sel-1, sel-2, sel-3, tela-3, tela-4, testes-1 ----------

const clearToasts = () => js(`document.querySelectorAll('#toasts .toast').forEach((n) => n.remove()); true`);

// 93. tela-1: o "Continuar" do esvaziar confere o lote da seleção na pasta, outro esvaziamento e o editor encaminhando;
// o aviso do lote de mover conta pelo mapa
async function scenario93() {
  console.log('== 93. Continuar do esvaziar × lote em curso, outro esvaziar e editor encaminhando; o aviso do lote pelo mapa');
  // (a) Lixeira com 10, conversas ligadas: a 1ª fatia tira 2, a 2ª cai. A conversa 10+4 e a 9 marcadas e E (o thread
  // leva 900 ms); o Continuar clicado no meio do lote
  let m = batchModel({ conversations: true, data: { INBOX: { uids: [] }, Archive: { uids: [] }, Trash: { uids: range(1, 10) }, Spam: { uids: [] }, Big: { uids: [] } } });
  threadOn(m, 'Trash', [10, 4], 'ta');
  m.wait.thread = 900;
  let execs = 0;
  m.handlers.emptyFolder = async (p) => {
    const f = m.data[p.folder];
    if (p.dryRun) return { ok: true, value: { kind: 'trash', messages: f.uids.length, maxUid: Math.max(...f.uids), uidValidity: '1', uidplus: true, canDelete: true, subfolders: 0, box: TEST_BOX } };
    execs++;
    calls.push({ method: 'emptyExec', params: { n: execs, batching: (m.inflight.thread || 0) + (m.inflight.move || 0) } });
    if (execs === 1) {
      f.uids = f.uids.filter((u) => u > 2);
      return { ok: true, value: { kind: 'trash', deleted: 2, remaining: f.uids.length, newer: 0, done: false } };
    }
    if (execs === 2) return { ok: false, error: { code: 'offline', message: 'A conexão com o servidor caiu. Tente de novo.' } };
    const before = f.uids.filter((u) => u <= p.maxUid).length;
    f.uids = f.uids.filter((u) => u > p.maxUid);
    return { ok: true, value: { kind: 'trash', deleted: before, remaining: 0, newer: f.uids.length, done: true } };
  };
  await fresh(m);
  await openFolder('Trash');
  await click('#list-head .empty-folder');
  await settle();
  await click('#confirm-ok');
  await waitUntil(async () => (await smoke()).toasts.some((t) => /já saíram/.test(t)), 8000);
  await after();
  await realClick(10, ['meta']);
  await realClick(9, ['meta']);
  let s = await smoke();
  const picked = s.selection.count;
  let mark = calls.length;
  await key('e', {}, '#list');
  await sleep(250);
  const clicked = await clickToastAction('/já saíram/');
  await sleep(150);
  const mid = (await smoke()).toasts.slice();
  await waitUntil(async () => !(await smoke()).emptying && !(m.inflight.move || 0) && !(m.inflight.thread || 0) && !(await smoke()).batching.length, 10000);
  await after();
  s = await smoke();
  const during = callsOf('emptyExec', mark).map((c) => c.params);
  const again = s.toastActions.find((t) => /já saíram/.test(t.text));
  check('93a: Continuar durante o lote na Lixeira: "Espere a ação nas selecionadas terminar.", nenhuma fatia, o lote tira as 3 (10, 4 e 9) e o aviso fixo volta com o mesmo "Continuar"', picked === 2 && clicked && mid.includes('Espere a ação nas selecionadas terminar.') && during.length === 0 && m.data.Archive.uids.length === 3 && arr(m.data.Trash.uids) === '[3,5,6,7,8]' && !!again && again.action === 'Continuar' && /· 2 de 10 já saíram$/.test(again.text) && s.toasts.includes('2 conversas arquivadas'), { picked, clicked, mid, during, archive: m.data.Archive.uids, trash: m.data.Trash.uids, again, toasts: s.toasts });
  mark = calls.length;
  const clicked2 = await clickToastAction('/já saíram/');
  await waitSmoke((x) => !x.emptying && x.toasts.some((t) => /^Lixeira esvaziada/.test(t)), 8000);
  await settle();
  s = await smoke();
  check('93b: depois do lote, o mesmo "Continuar" termina o escopo: "Lixeira esvaziada · 7 mensagens apagadas para sempre" (as 3 que o lote tirou não contam) e o Arquivo fica com as 3', clicked2 && callsOf('emptyExec', mark).length === 1 && s.toasts.includes('Lixeira esvaziada · 7 mensagens apagadas para sempre') && m.data.Trash.uids.length === 0 && m.data.Archive.uids.length === 3, { clicked2, execs: callsOf('emptyExec', mark).length, toasts: s.toasts, trash: m.data.Trash.uids, archive: m.data.Archive.uids });

  // (b) Outro esvaziamento em curso (o Spam) e o editor encaminhando da Lixeira: o Continuar avisa e o aviso volta
  m = emptyModel({ info: { platform: 'darwin' } });
  m.emptyFail = (n) => (n === 2 ? { code: 'offline', message: 'A conexão com o servidor caiu. Tente de novo.' } : null);
  await fresh(m);
  await openFolder('Trash');
  await click('#list-head .empty-folder');
  await settle();
  await click('#confirm-ok');
  await waitSmoke((x) => !x.emptying && x.toasts.some((t) => /já saíram/.test(t)));
  await settle();
  m.emptyDelay = 1500;
  await openFolder('Junk');
  await click('#list-head .empty-folder');
  await settle();
  await click('#confirm-ok');
  await waitSmoke((x) => !!x.emptying, 3000);
  mark = calls.length;
  const clickedJ = await clickToastAction('/já saíram/');
  await sleep(200);
  s = await smoke();
  const busy = { emptying: s.emptying && s.emptying.path, toasts: s.toasts.slice(), again: s.toastActions.find((t) => /já saíram/.test(t.text)), calls: emptyCalls(mark).length };
  await waitSmoke((x) => !x.emptying, 8000);
  await settle();
  m.emptyDelay = 0;
  check('93c: Continuar da Lixeira com o Spam esvaziando: "Espere terminar de esvaziar o Spam.", nenhuma fatia da Lixeira e o aviso volta com "Continuar"', clickedJ && busy.emptying === 'Junk' && busy.toasts.includes('Espere terminar de esvaziar o Spam.') && busy.calls === 0 && !!busy.again && busy.again.action === 'Continuar' && m.data.Trash.uids.length === 3000, busy);
  await js(`openCompose({ mode: 'forward', subject: 'Enc: x', text: '', forward: { folder: 'Trash', uid: 4999, count: 1 } }); true`);
  mark = calls.length;
  const clickedF = await clickToastAction('/já saíram/');
  await sleep(300);
  await settle();
  s = await smoke();
  const fwdText = 'Envie ou descarte o e-mail que encaminha uma mensagem da Lixeira antes de esvaziá-la.';
  const againF = s.toastActions.find((t) => /já saíram/.test(t.text));
  check('93d: Continuar com o editor encaminhando da Lixeira: o aviso do encaminhar, nenhuma fatia, e o aviso fixo volta com "Continuar"', clickedF && s.toasts.includes(fwdText) && emptyCalls(mark).length === 0 && !s.emptying && !!againF && againF.action === 'Continuar' && m.data.Trash.uids.length === 3000, { clickedF, toasts: s.toasts, calls: emptyCalls(mark), againF, trash: m.data.Trash.uids.length });
  await js(`state.compose = null; composeEl().hidden = true; true`);
  mark = calls.length;
  await clickToastAction('/já saíram/');
  await waitSmoke((x) => !x.emptying && x.toasts.some((t) => /^Lixeira esvaziada/.test(t)), 10000);
  await settle();
  s = await smoke();
  check('93e: com o editor fechado, o mesmo "Continuar" termina: "Lixeira esvaziada · 5.000 mensagens apagadas para sempre"', emptyCalls(mark).length >= 1 && s.toasts.includes('Lixeira esvaziada · 5.000 mensagens apagadas para sempre') && m.data.Trash.uids.length === 0, { calls: emptyCalls(mark).length, toasts: s.toasts });

  // (c) O aviso do lote de mover pelo mapa do motor
  m = batchModel();
  await fresh(m);
  await realClick(10, ['meta']);
  await realClick(9, ['meta']);
  await realClick(8, ['meta']);
  // Outro aparelho tirou as três da Entrada antes do lote: o servidor não move nada (mapa vazio)
  m.data.INBOX.uids = m.data.INBOX.uids.filter((u) => u < 8);
  mark = calls.length;
  await key('e', {}, '#list');
  await after();
  let ts = await toastsOf();
  check('93f: lote de 3 que o servidor não moveu (mapa vazio): "Nada foi movido: as mensagens já não estavam na pasta.", sem "3 mensagens arquivadas" nem Desfazer', callsOf('move', mark).length === 1 && ts.some((t) => t.text === 'Nada foi movido: as mensagens já não estavam na pasta.' && !t.undo) && !ts.some((t) => /arquivadas$/.test(t.text)), ts);
  await clearToasts();
  await realClick(7, ['meta']);
  await realClick(6, ['meta']);
  await realClick(5, ['meta']);
  m.data.INBOX.uids = m.data.INBOX.uids.filter((u) => u !== 5);
  mark = calls.length;
  await key('e', {}, '#list');
  await after();
  ts = await toastsOf();
  check('93g: 3 marcadas, 1 já não estava: "2 mensagens arquivadas" com Desfazer (o mapa), não "3 mensagens arquivadas"', ts.some((t) => t.text === '2 mensagens arquivadas' && t.undo) && !ts.some((t) => t.text === '3 mensagens arquivadas') && m.data.Archive.uids.length === 2, { ts, archive: m.data.Archive.uids });
  await clearToasts();
  // Sem UIDPLUS (map null): conta as pedidas, sem Desfazer, como antes
  m.handlers.move = async (p) => {
    for (const u of p.uids) m.data.INBOX.uids = m.data.INBOX.uids.filter((x) => x !== u);
    return { ok: true, value: { to: 'Archive', uidValidity: null, map: null, box: TEST_BOX } };
  };
  await realClick(4, ['meta']);
  await realClick(3, ['meta']);
  await realClick(2, ['meta']);
  await key('e', {}, '#list');
  await after();
  ts = await toastsOf();
  check('93h: sem UIDPLUS (sem mapa): "3 mensagens arquivadas" sem Desfazer, como antes', ts.some((t) => t.text === '3 mensagens arquivadas' && !t.undo), ts);

  // (d) Um esvaziar parado (2.000 de 5.000, "Continuar" à vista) e o Esvaziar da mesma pasta de novo
  const offline = { code: 'offline', message: 'A conexão com o servidor caiu. Tente de novo.' };
  const stopped = async (model) => {
    model.emptyFail = (n) => (n === 2 ? offline : null);
    await fresh(model);
    await openFolder('Trash');
    await click('#list-head .empty-folder');
    await settle();
    await click('#confirm-ok');
    await waitSmoke((x) => !x.emptying && x.toasts.some((t) => /já saíram/.test(t)));
    await settle();
    model.emptyFail = null;
  };
  const askText = 'As 3.000 mensagens da Lixeira serão apagadas do servidor para sempre. Não dá para desfazer.';
  // (93i, delta-tela-5) O plano novo demora (1,5 s, "Verificando…") e o Continuar velho é clicado nesse meio: nenhuma
  // fatia (o Esvaziar decide: a pergunta vem com a contagem nova) e, cancelada a pergunta, o aviso volta com "Continuar"
  m = emptyModel();
  await stopped(m);
  m.planDelay = 1500;
  mark = calls.length;
  await click('#list-head .empty-folder');
  await sleep(300);
  const busyI = (await smoke()).busyFolders.includes('Trash');
  const clickedI = await clickToastAction('/já saíram/');
  await sleep(300);
  const midI = await smoke();
  const askedI = await waitUntil(async () => (await smoke()).modal === 'confirm', 4000);
  const csI = await confirmState();
  const slicesI = emptyCalls(mark).filter((p) => !p.dryRun).length;
  await click('#confirm-cancel');
  await waitSmoke((x) => !x.emptying, 10000);
  await settle();
  const againI = (await toastNodes()).find((t) => /já saíram/.test(t.text)) || null;
  check('93i: Continuar durante o "Verificando…" do Esvaziar da mesma pasta: nenhuma fatia, a pergunta do plano novo (3.000) aparece e, cancelada, o aviso fixo volta com "Continuar"', busyI && clickedI && !midI.emptying && askedI && csI.text === askText && slicesI === 0 && emptyCalls(mark).filter((p) => !p.dryRun).length === 0 && !!againI && againI.action === 'Continuar' && /· 2\.000 de 5\.000 já saíram$/.test(againI.text) && m.data.Trash.uids.length === 3000, { busyI, clickedI, midEmptying: midI.emptying, askedI, text: csI.text, slicesI, again: againI, trash: m.data.Trash.uids.length });
  // (93j, delta-tela-2) O Esvaziar novo confirmado (as 3.000 que sobraram): o aviso velho perde o "Continuar" — o escopo
  // dele foi junto, e o clique diria "Lixeira esvaziada · 5.000 mensagens apagadas" sem apagar nada
  m = emptyModel();
  await stopped(m);
  await click('#list-head .empty-folder');
  await settle();
  const csJ = await confirmState();
  await click('#confirm-ok');
  await waitSmoke((x) => !x.emptying && x.toasts.some((t) => /^Lixeira esvaziada/.test(t)), 10000);
  await settle();
  ts = await toastNodes();
  const staleJ = ts.find((t) => /já saíram/.test(t.text)) || null;
  mark = calls.length;
  const clickedJ2 = await clickToastAction('/já saíram/');
  await sleep(400);
  await settle();
  s = await smoke();
  check('93j: Esvaziar novo da mesma pasta confirmado: "Lixeira esvaziada · 3.000 mensagens apagadas para sempre"; o aviso velho fica (com o texto) sem "Continuar", nenhuma fatia e nenhum "5.000 apagadas"', csJ.text === askText && s.toasts.includes('Lixeira esvaziada · 3.000 mensagens apagadas para sempre') && !!staleJ && staleJ.action === null && staleJ.sticky && !clickedJ2 && emptyCalls(mark).length === 0 && !s.toasts.some((t) => /5\.000 mensagens apagadas/.test(t)), { text: csJ.text, stale: staleJ, clickedJ2, calls: emptyCalls(mark), toasts: s.toasts });
  // O plano novo diz que a pasta já está vazia (outro aparelho a esvaziou): o Continuar velho também sai
  m = emptyModel();
  await stopped(m);
  m.data.Trash.uids = [];
  await click('#list-head .empty-folder');
  await settle();
  ts = await toastNodes();
  const staleK = ts.find((t) => /já saíram/.test(t.text)) || null;
  mark = calls.length;
  const clickedK = await clickToastAction('/já saíram/');
  await sleep(400);
  await settle();
  s = await smoke();
  check('93j: o plano novo diz 0 ("A Lixeira já está vazia."): o aviso velho fica sem "Continuar" e nada é pedido ao motor', s.toasts.includes('A Lixeira já está vazia.') && !!staleK && staleK.action === null && !clickedK && emptyCalls(mark).length === 0 && !s.toasts.some((t) => /^Lixeira esvaziada/.test(t)), { stale: staleK, clickedK, calls: emptyCalls(mark), toasts: s.toasts });
}

// 94. sel-1: o Desfazer de um lote de mais de 100 traz todas de volta à lista (marcadas); a recarga com muitas novas
// encosta no que a lista tinha ou recomeça sem buraco
async function scenario94() {
  console.log('== 94. Desfazer de lote de mais de 100: as que voltam aparecem todas (e marcadas); 250 novas de uma vez sem buraco');
  const big = (n) => batchModel({ data: { INBOX: { uids: range(1, n) }, Archive: { uids: [] }, Trash: { uids: [] }, Spam: { uids: [] }, Big: { uids: [] } } });
  const look = async (m, top) => {
    const s = await smoke();
    const back = m.data.INBOX.uids.filter((u) => u > top);
    const have = new Set(s.messages.map((x) => x.uid));
    const sel = new Set(s.selection.uids);
    return { back: back.length, rows: s.messages.length, missing: back.filter((u) => !have.has(u)).length, unmarked: back.filter((u) => !sel.has(u)).length };
  };
  const toEnd = async (m) => {
    await loadAll(m.data.INBOX.uids.length);
    const s = await smoke();
    const uids = s.messages.map((x) => x.uid);
    const server = m.data.INBOX.uids.length;
    return { rows: uids.length, dup: uids.length - new Set(uids).size, server, absent: m.data.INBOX.uids.filter((u) => !uids.includes(u)).length, hasMore: s.hasMore };
  };
  // (a) Entrada com 400, 200 carregadas, a faixa 400..251 (150), E e Desfazer
  let m = big(400);
  await fresh(m);
  await loadAll(200);
  await js(`(() => { state.selectedUid = 400; extendTo(251, { checked: true }); return true; })()`);
  await key('e', {}, '#list');
  await after();
  let mark = calls.length;
  const undoneA = await clickUndo('150 mensagens arquivadas');
  await after();
  const a = { undone: undoneA, ...(await look(m, 400)), lists: callsOf('list', mark).map((c) => `${c.params.cursor}:${c.params.limit}`) };
  a.end = await toEnd(m);
  check('94a: Entrada com 400 (200 carregadas), 150 arquivadas e Desfazer: as 150 voltam todas à lista e marcadas; rolando até o fim, 400 linhas = 400 no servidor, sem repetir', a.undone && a.back === 150 && a.missing === 0 && a.unmarked === 0 && a.end.rows === 400 && a.end.dup === 0 && a.end.absent === 0 && !a.end.hasMore, a);
  // (b) ⌘A nas 200 carregadas (de 400), E e Desfazer: a lista fica vazia com o cursor antigo
  m = big(400);
  await fresh(m);
  await loadAll(200);
  await selAll();
  await settle(200);
  await key('e', {}, '#list');
  await after();
  const undoneB = await clickUndo('200 mensagens arquivadas');
  await after();
  const b = { undone: undoneB, ...(await look(m, 400)) };
  b.end = await toEnd(m);
  check('94b: ⌘A nas 200 carregadas (de 400), E e Desfazer: as 200 voltam todas e marcadas; no fim, 400 = 400', b.undone && b.back === 200 && b.missing === 0 && b.unmarked === 0 && b.end.rows === 400 && b.end.dup === 0 && b.end.absent === 0, b);
  // (c) Cenário 76 + Desfazer: 450 carregadas, ⌘A, o 2º pedaço cai (200 saem, 250 voltam marcadas), Desfazer das 200
  m = big(450);
  m.fail.move = (p, n) => n === 2;
  await fresh(m);
  await loadAll(450);
  await selAll();
  await key('e', {}, '#list');
  await after();
  const fail = (await toastsOf()).find((x) => /^Arquivadas 200 de 450/.test(x.text));
  m.fail.move = null;
  const undoneC = await clickUndo(fail ? fail.text : '');
  await after();
  const c = { fail: !!fail, undone: undoneC, ...(await look(m, 450)), server: m.data.INBOX.uids.length, sel: (await smoke()).selection.uids.length };
  check('94c: falha no 2º pedaço (200 de 450) e Desfazer das 200: 450 linhas = 450 no servidor, as 200 de volta marcadas (com as 250 que ficaram)', c.fail && c.undone && c.back === 200 && c.missing === 0 && c.unmarked === 0 && c.rows === 450 && c.server === 450 && c.sel === 450, c);
  // (d) 250 chegam de uma vez com só a 1ª página carregada (300 na pasta): a recarga não encosta (limite de páginas)
  // e recomeça sem keep — nada fica num buraco
  m = big(300);
  await fresh(m);
  const first = (await smoke()).messages.length;
  for (let u = 301; u <= 550; u++) m.data.INBOX.uids.push(u);
  m.data.INBOX.next = 551;
  mark = calls.length;
  await changed('INBOX');
  const d = { first, lists: callsOf('list', mark).map((c) => `${c.params.cursor}:${c.params.limit}`), rows: (await smoke()).messages.length };
  d.end = await toEnd(m);
  check('94d: 250 novas com 50 carregadas: a recarga pede a seguinte (100) e, sem encostar, recomeça do que veio; rolando, 550 = 550, sem repetir', d.first === 50 && d.lists.length === 2 && d.lists[1] === '1.501:100' && d.end.rows === 550 && d.end.dup === 0 && d.end.absent === 0 && !d.end.hasMore, d);
  // (e, delta-tela-4) O 'changed' da Entrada chega 150 ms depois do Desfazer das 150 e, com as listas lentas (700 ms), a
  // recarga dele passa na frente da do Desfazer (listToken): o pedido pendente (wantRows → refreshAtLeast) vale para ela
  // também — as 150 voltam marcadas e as 50 de baixo continuam (200 linhas; sem ele, a recarga não encosta e recomeça)
  m = big(400);
  await fresh(m);
  await loadAll(200);
  await js(`(() => { state.selectedUid = 400; extendTo(251, { checked: true }); return true; })()`);
  await key('e', {}, '#list');
  await after();
  m.wait.list = 700;
  mark = calls.length;
  const undoneE = await clickUndo('150 mensagens arquivadas');
  await sleep(150);
  send('changed', { folder: 'INBOX' });
  await sleep(600);
  await settle(900, 15000);
  const sE = await smoke();
  const e = { undone: undoneE, ...(await look(m, 400)), tailKept: sE.messages.filter((x) => x.uid > 200 && x.uid <= 250).length, lists: callsOf('list', mark).map((c) => `${c.params.cursor}:${c.params.limit}`) };
  m.wait.list = 0;
  check('94e: Desfazer das 150 com o changed na frente (listas de 700 ms): as 150 voltam todas e marcadas e as 50 de baixo continuam (200 linhas)', e.undone && e.back === 150 && e.missing === 0 && e.unmarked === 0 && e.tailKept === 50 && e.rows === 200, e);
}

// 103. delta-tela-6: o "carregar mais" (rolar até o fim) durante a recarga com keep, que pede páginas a mais quando
// chegam muitas de uma vez — o "carregar mais" espera a recarga terminar e então pede a página seguinte
async function scenario103() {
  console.log('== 103. carregar mais durante a recarga com keep: o cursor, nenhum pedido repetido, nenhum buraco e o rodapé');
  const st = () => js(`({ next: state.list.nextCursor, rows: state.list.messages.length, min: state.list.messages.length ? Math.min(...state.list.messages.map((x) => x.uid)) : null, pages: state.list.pages.map((p) => [p.from, p.skipped]), skipped: skippedTotal(), dup: state.list.messages.length - new Set(state.list.messages.map((x) => x.uid)).size, foot: (document.querySelector('#list .list-foot') || {}).textContent || '' })`);
  const inbox = (n, refused) => batchModel({ data: { INBOX: { uids: range(1, n), refused: new Set(refused) }, Archive: { uids: [] }, Trash: { uids: [] }, Spam: { uids: [] }, Big: { uids: [] } } });
  const toBottom = async () => {
    for (let i = 0; i < 40 && (await smoke()).hasMore; i++) {
      await scrollEnd();
      await settle(300);
    }
  };
  // (a) Entrada com 400 (100 carregadas, cursor 1.301; a 280 o servidor não entrega). Chegam 150, a recarga (listas de
  // 400 ms) pede a 1ª página e mais uma; 120 ms depois, rolar até o fim
  let m = inbox(400, [280]);
  await fresh(m);
  await loadAll(100);
  await settle();
  const s0 = await st();
  for (let u = 401; u <= 550; u++) m.data.INBOX.uids.push(u);
  m.wait.list = 400;
  let mark = calls.length;
  await js('loadList({ keep: true }); true');
  await sleep(120);
  await scrollEnd();
  await sleep(1600);
  await settle(700, 8000);
  const s1 = await st();
  m.wait.list = 0;
  await scrollEnd();
  await settle(700, 8000);
  const s2 = await st();
  const cursors = callsOf('list', mark).map((c) => `${c.params.cursor}:${c.params.limit}`);
  const a = { s0, s1, s2, cursors };
  check('103a: rolar no meio da recarga: depois dela, o cursor é o da página que o "carregar mais" trouxe (1.251), a página 1.301 é pedida uma vez só e o rodapé conta a não entregue uma vez', s0.next === '1.301' && s1.next === '1.251' && s1.min === 251 && s1.rows === 299 && s1.dup === 0 && s1.skipped === 1 && s2.next === '1.201' && s2.rows === 349 && s2.skipped === 1 && /^1 mensagem que o servidor não entregou/.test(s2.foot) && cursors.filter((c) => c.startsWith('1.301:')).length === 1 && new Set(cursors).size === cursors.length, a);
  // (b) Chegam 300 (mais do que a recarga encosta: ela recomeça do que veio, cursor 1.501) e o "carregar mais" que
  // começou durante ela demora mais do que ela: antes ele voltava depois e emendava as de baixo do cursor velho (1.301)
  // no cursor novo — as 500…301 ficavam num buraco para sempre
  m = inbox(400, [280]);
  await fresh(m);
  await loadAll(100);
  await settle();
  for (let u = 401; u <= 700; u++) m.data.INBOX.uids.push(u);
  m.wait.list = (p) => (p.cursor === '1.301' ? 1200 : 300);
  mark = calls.length;
  await js('loadList({ keep: true }); true');
  await sleep(120);
  await scrollEnd();
  await sleep(1600);
  await settle(700, 8000);
  const t1 = await st();
  m.wait.list = 0;
  await toBottom();
  const sB = await smoke();
  const uids = sB.messages.map((x) => x.uid);
  const absent = m.data.INBOX.uids.filter((u) => u !== 280 && !uids.includes(u));
  const b = { t1, rows: uids.length, dup: uids.length - new Set(uids).size, absent: absent.length, firstAbsent: absent.slice(0, 3), hasMore: sB.hasMore, cursors: callsOf('list', mark).map((c) => `${c.params.cursor}:${c.params.limit}`).slice(0, 6) };
  check('103b: 300 novas (a recarga recomeça do que veio) e o "carregar mais" lento que começou durante ela: rolando até o fim, 699 linhas = as 700 do servidor menos a não entregue, sem buraco nem repetida', b.rows === 699 && b.dup === 0 && b.absent === 0 && !b.hasMore, b);
}

// 95. sel-2: o mapa UID → resumo acompanha o "carregar mais" (painel, U, S e o menu da seleção)
async function scenario95() {
  console.log('== 95. seleção ligada antes de rolar: painel, U, S e o menu da seleção com as das páginas seguintes');
  const model = (flags) => batchModel({ data: { INBOX: { uids: range(1, 100) }, Archive: { uids: [] }, Trash: { uids: [] }, Spam: { uids: [] }, Big: { uids: [] } }, flags });
  const unseen = () => Object.fromEntries(range(1, 50).map((u) => [`INBOX:${u}`, { seen: false }]));
  // (a) 1–50 não lidas; ⌘-clique na 100 (o mapa é montado com as 50 da 1ª página), rolar, ⌘-clique na 40
  let m = model(unseen());
  await fresh(m);
  await synthClick(100, { metaKey: true });
  await settle(200);
  const all = await loadAll(100);
  await synthClick(40, { metaKey: true });
  await settle(300);
  let s = await smoke();
  let t = await tools();
  await rowMenuAt(40);
  await settle(200);
  const menu = await menuNow();
  await key('Escape', {}, '.popmenu');
  await settle(200);
  let mark = calls.length;
  await key('u', {}, '#list');
  await after();
  let fl = callsOf('setFlags', mark).map((c) => c.params);
  const readItem = (menu.items || []).find((i) => i.label === 'Marcar como lidas');
  check('95a: a 40 (não lida, da 2ª página): painel "2 mensagens · 1 não lida", Lidas ligado, "Marcar como lidas" ligado no menu e U marca as duas como lidas (add \\Seen)', all && !!s.selPanel && s.selPanel.sub === '2 mensagens · 1 não lida' && !!t['sel-read'] && !t['sel-read'].off && !!readItem && !readItem.disabled && fl.length === 1 && arr(fl[0].add) === '["\\\\Seen"]' && arr(sortNum(fl[0].uids)) === '[40,100]', { sub: s.selPanel && s.selPanel.sub, read: t['sel-read'], readItem, fl });
  // (b) A 100 e a 40 com estrela: o botão "Com estrela" e S tira das duas
  m = model({ 'INBOX:100': { flagged: true }, 'INBOX:40': { flagged: true } });
  await fresh(m);
  await synthClick(100, { metaKey: true });
  await settle(200);
  await loadAll(100);
  await synthClick(40, { metaKey: true });
  await settle(300);
  t = await tools();
  mark = calls.length;
  await key('s', {}, '#list');
  await after();
  fl = callsOf('setFlags', mark).map((c) => c.params);
  const ts = (await toastsOf()).map((x) => x.text);
  check('95b: as duas com estrela (a 40 da 2ª página): o botão "Com estrela" (aria-pressed) e S tira das duas (remove \\Flagged)', !!t['sel-flag'] && t['sel-flag'].pressed === 'true' && fl.length === 1 && arr(fl[0].remove) === '["\\\\Flagged"]' && arr(sortNum(fl[0].uids)) === '[40,100]', { flag: t['sel-flag'], fl, ts });
  // (c) A seleção usada uma vez (⌘-clique, Esc) antes de rolar e de novo depois
  m = model(unseen());
  await fresh(m);
  await synthClick(100, { metaKey: true });
  await settle(200);
  await key('Escape', {}, '#list');
  await settle(200);
  await loadAll(100);
  await synthClick(100, { metaKey: true });
  await settle(200);
  await synthClick(40, { metaKey: true });
  await settle(300);
  s = await smoke();
  t = await tools();
  check('95c: seleção usada antes de rolar e de novo depois: "2 mensagens · 1 não lida" e Lidas ligado', !!s.selPanel && s.selPanel.sub === '2 mensagens · 1 não lida' && !!t['sel-read'] && !t['sel-read'].off, { sub: s.selPanel && s.selPanel.sub, read: t['sel-read'] });
}

// 96. sel-3: apagar de vez em lote — o 2º Delete durante o "Preparando…" não pergunta de novo; Esc ou gesto novo
// durante = sem pergunta
async function scenario96() {
  console.log('== 96. apagar de vez em lote: 2º Delete durante o "Preparando…", Esc e gesto novo durante');
  const mk = () => {
    const m = batchModel({ conversations: true, data: { INBOX: { uids: [] }, Archive: { uids: [] }, Trash: { uids: range(1, 60) }, Spam: { uids: [] }, Big: { uids: [] } } });
    threadOn(m, 'Trash', [60, 58, 5], 'ta');
    threadOn(m, 'Trash', [59, 57, 3], 'tb');
    m.wait.thread = 800;
    return m;
  };
  const askText = () => js(`(document.querySelector('.modal .modal-text') || {}).textContent || ''`);
  // (a) Delete e Delete de novo antes da pergunta
  let m = mk();
  await fresh(m);
  await openFolder('Trash');
  await realClick(60, ['meta']);
  await realClick(59, ['meta']);
  let mark = calls.length;
  await key('Delete', {}, '#list');
  await sleep(300);
  await key('Delete', {}, '#list');
  await sleep(100);
  const wait = (await smoke()).toasts.includes('Espere a ação nas selecionadas terminar.');
  await waitUntil(async () => (await smoke()).modal === 'confirm', 6000);
  const text1 = await askText();
  await click('#confirm-ok');
  const doneToast = await waitUntil(async () => (await toastsOf()).some((x) => x.text === '6 mensagens apagadas de vez'), 3000);
  const second = await waitUntil(async () => (await smoke()).modal === 'confirm', 2500);
  const text2 = second ? await askText() : null;
  if (second) await click('#confirm-cancel');
  await after();
  let del = callsOf('deleteForever', mark).map((c) => arr(sortNum(c.params.uids)));
  check('96a: 2º Delete durante o "Preparando…": "Espere a ação nas selecionadas terminar.", uma pergunta só e um deleteForever das 6 ("6 mensagens apagadas de vez")', wait && doneToast && !second && /^Das 2 conversas selecionadas, as 6 mensagens/.test(text1) && del.length === 1 && del[0] === '[3,5,57,58,59,60]' && m.data.Trash.uids.length === 54, { wait, text1, doneToast, second, text2, del });
  // (b) Delete e, durante o "Preparando…", Esc: sem pergunta, nada apagado
  m = mk();
  await fresh(m);
  await openFolder('Trash');
  await realClick(60, ['meta']);
  await realClick(59, ['meta']);
  mark = calls.length;
  await key('Delete', {}, '#list');
  await sleep(250);
  await key('Escape', {}, '#list');
  let asked = await waitUntil(async () => (await smoke()).modal === 'confirm', 2500);
  if (asked) await click('#confirm-cancel');
  await after();
  let s = await smoke();
  check('96b: Esc durante o "Preparando…": a seleção sai e a pergunta não aparece; nada apagado', !asked && !s.selection.mode && callsOf('deleteForever', mark).length === 0 && m.data.Trash.uids.length === 60, { asked, sel: s.selection, del: callsOf('deleteForever', mark).length });
  // (c) Delete e um gesto novo durante (⌘-clique na 56): sem pergunta; o Delete seguinte pergunta pela seleção de agora
  // (lista nova: o ⌘-clique que entra no modo leva junto o cursor que o Esc deixou)
  m = mk();
  await fresh(m);
  await openFolder('Trash');
  await realClick(60, ['meta']);
  await realClick(59, ['meta']);
  mark = calls.length;
  await key('Delete', {}, '#list');
  await sleep(250);
  await realClick(56, ['meta']);
  asked = await waitUntil(async () => (await smoke()).modal === 'confirm', 2500);
  if (asked) await click('#confirm-cancel');
  await after();
  s = await smoke();
  const afterGesture = { asked, sel: s.selection.count };
  await key('Delete', {}, '#list');
  const asked2 = await waitUntil(async () => (await smoke()).modal === 'confirm', 4000);
  const text3 = asked2 ? await askText() : null;
  if (asked2) await click('#confirm-cancel');
  await after();
  del = callsOf('deleteForever', mark);
  check('96c: gesto novo durante o "Preparando…": sem pergunta; o Delete seguinte pergunta pelas 3 de agora (Cancelar não apaga)', !afterGesture.asked && afterGesture.sel === 3 && asked2 && /^Das 3 conversas selecionadas, as 7 mensagens/.test(text3 || '') && del.length === 0 && m.data.Trash.uids.length === 60, { afterGesture, asked2, text3, del: del.length });
}

// 97. tela-3: o Desfazer de um mover feito nos Resultados da busca refaz a busca e a mensagem volta à lista à vista
async function scenario97() {
  console.log('== 97. Desfazer de um mover nos Resultados da busca: a busca é refeita e a mensagem volta à lista');
  const m = batchModel();
  m.handlers.search = async (p) => ({ ok: true, value: listPage(m.data[p.folder], p.folder, p.cursor, p.limit) });
  await fresh(m);
  await enterSearch('fulano');
  await settle();
  await click('#list .msg[data-uid="10"]');
  await settle(300);
  await key('e', {}, 'body');
  await after();
  const gone = !(await smoke()).messages.some((x) => x.uid === 10) && m.data.Archive.uids.length === 1;
  const mark = calls.length;
  const clicked = await clickUndo('Arquivada');
  await sleep(700);
  await settle();
  const s = await smoke();
  const back = callsOf('move', mark).map((c) => c.params);
  const nu = m.data.INBOX.uids.find((u) => u > 10);
  check('97: E num resultado e Desfazer: o move de volta, a busca refeita (com a mesma consulta) e a mensagem (UID nova) de novo nos Resultados', gone && clicked && back.length === 1 && callsOf('search', mark).length >= 1 && callsOf('search', mark).every((c) => c.params.query === 'fulano') && s.search === 'fulano' && !!nu && s.messages.some((x) => x.uid === nu) && s.toasts.includes('Mensagem de volta a “Entrada”'), { gone, clicked, back, searches: callsOf('search', mark).length, nu, rows: s.messages.map((x) => x.uid), toasts: s.toasts });
}

// 98. tela-4: largura CSS fracionária entre 900 e 901 px (zoom da conta, ⌘=): o CSS é o complemento exato do matchMedia
async function scenario98() {
  console.log('== 98. largura CSS entre 900 e 901 px (zoom da conta): o painel recolhido continua gaveta, o ≡ a mostra');
  const out = [];
  for (const w of [985, 986, 987]) {
    const m = { folders: FOLDERS, data: { INBOX: INBOX(), Big: { uids: range(1, 20) } }, openable: true, conversations: false, foldersCollapsed: true };
    win.setContentSize(w, 700);
    await fresh(m);
    win.webContents.setZoomLevel(0.5);
    await sleep(500);
    const st = await js(`(() => ({ w: document.documentElement.getBoundingClientRect().width, narrow: matchMedia('(max-width: 900px)').matches, mode: window.__mailSmoke.state().pane.mode, pos: getComputedStyle(document.getElementById('folders-pane')).position }))()`);
    await click('#menu-btn');
    await sleep(350);
    const open = await js(`(() => { const p = getComputedStyle(document.getElementById('folders-pane')); return { drawer: document.body.classList.contains('drawer-open'), backdrop: getComputedStyle(document.getElementById('drawer-backdrop')).display, pos: p.position, vis: p.visibility }; })()`);
    out.push({ contentW: w, st, open });
    win.webContents.setZoomLevel(0);
  }
  win.setContentSize(1100, 700);
  await sleep(300);
  const gap = out.find((o) => o.st.w > 900 && o.st.w < 901);
  check('98: nas três larguras (uma delas entre 900 e 901 px CSS) o painel é gaveta (position absolute) e o ≡ a abre por cima com o fundo escuro', !!gap && out.every((o) => o.st.pos === 'absolute' && o.open.drawer && o.open.pos === 'absolute' && o.open.vis === 'visible' && o.open.backdrop !== 'none'), out);
}

// 99. testes-1: a seleção com o esvaziamento da Lixeira em curso (decisions.md §1.1 itens 11 e 12). O plano diz maxUid
// 4990: as linhas 4991–5000 (fora do escopo) continuam na lista durante o esvaziamento.
async function scenario99() {
  console.log('== 99. seleção × esvaziar: a seleção sai ao começar; Shift+↓, x e ⌘A avisam e não marcam; E e Delete não vão ao motor');
  const m = emptyModel({ emptyDelay: 2000, info: { platform: 'darwin' } });
  m.plan = { Trash: { maxUid: 4990, messages: 4990 } };
  await fresh(m);
  await openFolder('Trash');
  await realClick(5000, ['meta']);
  await realClick(4999, ['meta']);
  await realClick(4998, ['meta']);
  await settle(300);
  let s = await smoke();
  const before = s.selection.uids.length;
  await rowMore('Trash');
  await settle(200);
  const picked = await js(`(() => { const i = Array.from(document.querySelectorAll('.popmenu-item')).find((n) => /Esvaziar Lixeira/.test(n.textContent)); if (!i) return false; i.click(); return true; })()`);
  await settle(300);
  const modal = (await smoke()).modal;
  await click('#confirm-ok');
  await sleep(200);
  s = await smoke();
  const atStart = { emptying: !!s.emptying, uids: s.selection.uids, mode: s.selection.mode, title: (await head()).title };
  check('99a: com 3 marcadas na Lixeira, o esvaziamento começa e a seleção sai (nenhuma UID marcada, modo desligado)', before === 3 && picked && modal === 'confirm' && atStart.emptying && atStart.uids.length === 0 && atStart.mode === false, { before, picked, modal, atStart });
  // Durante: Shift+↓ e x no cursor e ⌘A — cada um avisa e não marca (limpa entre um e outro, para cada gesto valer
  // sozinho)
  const WAIT = 'Espere terminar de esvaziar a Lixeira.';
  const reset = async () => {
    await js(`clearSelection({ announce: false }); true`);
    await clearToasts();
  };
  await clearToasts();
  let mark = calls.length;
  const gest = {};
  // A lista mostra só o progresso (as linhas fora do escopo não estão à vista: não há o que clicar); o cursor continua
  // numa delas (4996), e as teclas da seleção agem sobre ele
  gest.rows = await rowCount();
  await js(`(() => { state.selectedUid = 4996; document.getElementById('list').focus(); return true; })()`);
  await key('ArrowDown', { shiftKey: true }, '#list');
  await sleep(100);
  s = await smoke();
  gest.shiftDown = { uids: s.selection.uids, toast: s.toasts.includes(WAIT) };
  await reset();
  await js(`(() => { state.selectedUid = 4996; document.getElementById('list').focus(); return true; })()`);
  await key('x', {}, '#list');
  await sleep(100);
  s = await smoke();
  gest.x = { uids: s.selection.uids, toast: s.toasts.includes(WAIT) };
  await reset();
  await key('a', { metaKey: true }, '#list');
  await sleep(100);
  s = await smoke();
  gest.all = { uids: s.selection.uids, toast: s.toasts.includes(WAIT) };
  await reset();
  gest.emptying = !!(await smoke()).emptying;
  gest.opens = callsOf('open', mark).length;
  check('99b: durante o esvaziamento (a lista só com o progresso), Shift+↓, x e ⌘A avisam "Espere terminar de esvaziar a Lixeira." e não marcam nada (nem abrem)', gest.emptying && gest.rows === 0 && gest.shiftDown.uids.length === 0 && gest.shiftDown.toast && gest.x.uids.length === 0 && gest.x.toast && gest.all.uids.length === 0 && gest.all.toast && gest.opens === 0, gest);
  // Linhas marcadas mesmo assim (o estado posto à mão, como faria uma regressão do clearSelection ou do canSelect): o
  // lote não vai ao motor no meio das fatias
  const inject = (uids) => js(`(() => { const s = state.list.sel; s.uids = new Set(${JSON.stringify(uids)}); s.base = new Set(s.uids); s.anchor = ${uids[0]}; state.selectedUid = ${uids[0]}; showSelection(false); document.getElementById('list').focus(); return selecting(); })()`);
  mark = calls.length;
  const onE = await inject([4995, 4994]);
  await key('e', {}, '#list');
  await sleep(300);
  s = await smoke();
  const lotE = { on: onE, moves: callsOf('move', mark).length, toast: s.toasts.includes(WAIT), emptying: !!s.emptying };
  await reset();
  const onD = await inject([4993, 4992]);
  await key('Delete', {}, '#list');
  await sleep(400);
  s = await smoke();
  const lotD = { on: onD, del: callsOf('deleteForever', mark).length, moves: callsOf('move', mark).length, modal: s.modal, toast: s.toasts.includes(WAIT), emptying: !!s.emptying };
  if (s.modal) await key('Escape', {}, '#modal-root .modal');
  await reset();
  check('99c: com linhas marcadas durante o esvaziamento, E e Delete avisam e não mandam move nem deleteForever (nem perguntam)', lotE.on && lotD.on && lotE.emptying && lotD.emptying && lotE.moves === 0 && lotE.toast && lotD.del === 0 && lotD.moves === 0 && !lotD.modal && lotD.toast, { lotE, lotD });
  await waitSmoke((x) => !x.emptying, 20000);
  await settle();
}

// ---------- 100–102. A troca de caixa invalida a tela (1.7, revisão W3: delta-motor-1 e delta-tela-3) ----------
const NEWBOX = 'b0b0b0b0b0b0b0b0';
const BOX_CLOSED = 'A conta mudou de servidor ou de usuário. Nada foi feito na pasta.';
const BOX_GONE = 'A conta mudou desde a confirmação.';
/** O modelo passa a responder da caixa nova (como o motor depois do configure): plano, páginas e mover. */
function boxTo(m, box) {
  m.box = box;
  for (const f of Object.values(m.data)) f.box = box;
}
const executions = (from = 0) => callsOf('deleteFolder', from).filter((c) => !c.params.dryRun).map((c) => c.params);

// 100. delta-motor-1: o apagar pasta (e os outros modais de pasta) presos à caixa
async function scenario100() {
  console.log('== 100. apagar pasta preso à caixa: a execução leva o plano inteiro; a troca de caixa fecha os modais de pasta sem mandar nada');
  let m = folderModel();
  await fresh(m);
  await rowMore('Lost');
  await menuPick('Apagar pasta…');
  await settle();
  await click('#confirm-ok');
  await settle();
  let runs = executions();
  check('100a: a execução leva { folder, expect, mode, subfolders, box } do plano (nada mais)', runs.length === 1 && JSON.stringify(runs[0]) === JSON.stringify({ folder: 'Lost', expect: 80, mode: 'trash', subfolders: 1, box: TEST_BOX }), runs);
  // O modal de apagar aberto quando a conta muda de caixa (o motor já em B, com uma pasta no mesmo caminho)
  m = folderModel();
  await fresh(m);
  await rowMore('Big');
  await menuPick('Apagar pasta…');
  await settle();
  const opened = (await smoke()).modal;
  boxTo(m, OTHER_BOX);
  send('account', { name: 'Teste', box: OTHER_BOX });
  await sleep(300);
  let s = await smoke();
  if (await js(`!!document.getElementById('confirm-ok')`)) await click('#confirm-ok');
  await settle();
  runs = executions();
  check('100b: modal de apagar aberto e a caixa muda: o modal fecha com o aviso e nenhuma execução sai (Big fica)', opened === 'folder-delete' && s.modal === null && s.toasts.includes(BOX_CLOSED) && runs.length === 0 && m.folders.some((f) => f.path === 'Big'), { opened, modal: s.modal, toasts: s.toasts, runs });
  // Plano pedido antes da troca e chegado depois: nem o modal
  m = folderModel({ delay: dryDelay(800) });
  await fresh(m);
  await rowMore('Big');
  await menuPick('Apagar pasta…');
  await sleep(150);
  boxTo(m, OTHER_BOX);
  send('account', { name: 'Teste', box: OTHER_BOX });
  await sleep(1000);
  await settle();
  s = await smoke();
  const modalAfter = s.modal;
  if (modalAfter === 'folder-delete') await click('#confirm-ok');
  await settle();
  runs = executions();
  check(`100c: plano pedido antes da troca de caixa: "${BOX_GONE}", sem modal e sem execução`, modalAfter === null && s.toasts.includes(BOX_GONE) && runs.length === 0, { modal: modalAfter, toasts: s.toasts, runs });
  // Renomear ou mover, com um nome digitado
  m = folderModel();
  await fresh(m);
  await rowMore('Big');
  await menuPick('Renomear ou mover…');
  await setValue('#folder-name', 'Grande');
  const renaming = (await smoke()).modal;
  boxTo(m, OTHER_BOX);
  send('account', { name: 'Teste', box: OTHER_BOX });
  await sleep(300);
  s = await smoke();
  if (await js(`!!document.getElementById('folder-ok')`)) await click('#folder-ok');
  await settle();
  check('100d: "Renomear ou mover" aberto (com nome digitado) e a caixa muda: fecha sem renameFolder', renaming === 'folder-rename' && s.modal === null && callsOf('renameFolder').length === 0 && s.toasts.includes(BOX_CLOSED), { renaming, modal: s.modal, renames: callsOf('renameFolder').map((c) => c.params) });
  // A pergunta do "Marcar todas como lidas" (150 não lidas)
  m = folderModel();
  m.folders.find((f) => f.path === 'Big').unseen = 150;
  await fresh(m);
  await rowMore('Big');
  await menuPick('Marcar todas como lidas');
  await settle();
  const asking = (await smoke()).modal;
  boxTo(m, OTHER_BOX);
  send('account', { name: 'Teste', box: OTHER_BOX });
  await sleep(300);
  s = await smoke();
  if (await js(`!!document.getElementById('confirm-ok')`)) await click('#confirm-ok');
  await settle();
  check('100e: a pergunta do "Marcar todas como lidas" e a caixa muda: fecha sem markFolderRead', asking === 'confirm' && s.modal === null && callsOf('markFolderRead').length === 0, { asking, modal: s.modal, marks: callsOf('markFolderRead').map((c) => c.params) });
  // Plano sem a caixa (um motor de outra versão): não pergunta nem apaga
  m = folderModel();
  m.plan = { mode: 'trash', messages: 3, subfolders: 0, box: null };
  await fresh(m);
  await rowMore('Big');
  await menuPick('Apagar pasta…');
  await settle();
  s = await smoke();
  const modalNoBox = s.modal;
  if (modalNoBox === 'folder-delete') await click('#confirm-ok');
  await settle();
  check('100f: plano sem a caixa: nenhum modal e nenhuma execução', modalNoBox === null && executions().length === 0, { modal: modalNoBox, runs: executions() });
}

// 101. delta-tela-3: a troca de caixa fecha o leitor, limpa a seleção e recomeça a lista (sondas R3a/R3b do refutador)
async function scenario101() {
  console.log('== 101. a troca de caixa invalida a tela: leitor, seleção, lista e o lote em curso');
  const base = () => batchModel({ data: { INBOX: { uids: range(1, 10) }, Archive: { uids: [] }, Trash: { uids: range(1, 5) }, Spam: { uids: [] }, Big: { uids: [] } } });
  // R3a: E logo depois da troca, antes da recarga do online
  let m = base();
  await fresh(m);
  await click('#list .msg[data-uid="7"]');
  await settle();
  const before = await smoke();
  boxTo(m, NEWBOX);
  let mark = calls.length;
  send('account', { name: 'Teste', box: NEWBOX });
  await sleep(150);
  let s = await smoke();
  await key('e', {}, 'body');
  await after();
  const mv = callsOf('move', mark).map((c) => c.params);
  const listed = await smoke();
  check('101a (R3a): com a 7 aberta, a caixa muda: o leitor fecha e o E não manda move', before.openUid === 7 && s.openUid === null && mv.length === 0, { before: before.openUid, after: s.openUid, mv });
  check('101a: a lista recomeça da caixa nova (a página dela, com a caixa nova)', callsOf('list', mark).length >= 1 && listed.box.list === NEWBOX && listed.messages.length === 10, { lists: callsOf('list', mark).length, box: listed.box, n: listed.messages.length });
  // R3b: a 3 da Lixeira aberta, a troca, a recarga do online e o Delete
  m = base();
  await fresh(m);
  await openFolder('Trash');
  await click('#list .msg[data-uid="3"]');
  await settle();
  boxTo(m, NEWBOX);
  send('account', { name: 'Teste', box: NEWBOX });
  send('state', { state: 'connecting' });
  await sleep(200);
  send('state', { state: 'online' });
  await sleep(300);
  await settle();
  mark = calls.length;
  await js('document.activeElement && document.activeElement.blur(); true');
  await key('Delete', {}, 'body');
  await sleep(300);
  const modal = (await smoke()).modal;
  if (modal) await click('#confirm-ok');
  await after();
  const del = callsOf('deleteForever', mark).map((c) => c.params);
  check('101b (R3b): com a 3 da Lixeira aberta, a caixa muda e a lista recarrega no online: nenhum apagar de vez da 3 (as 5 ficam)', !del.some((p) => p.uids.includes(3)) && JSON.stringify(m.data.Trash.uids) === '[1,2,3,4,5]', { modal, del, left: m.data.Trash.uids });
  // A seleção sai sem anunciar
  m = base();
  await fresh(m);
  await selAll();
  await sleep(400);
  const sel = (await smoke()).selection;
  boxTo(m, NEWBOX);
  send('account', { name: 'Teste', box: NEWBOX });
  await sleep(500);
  s = await smoke();
  check('101c: 10 marcadas e a caixa muda: a seleção sai sem anunciar "Seleção limpa"', sel.count === 10 && s.selection.count === 0 && !s.selection.mode && !/Seleção limpa/.test(s.selection.status || ''), { before: sel.count, after: s.selection, });
  // A página que chega da caixa de antes (o pedido saiu antes de o motor trocar): não entra; o online traz a nova
  m = base();
  await fresh(m);
  mark = calls.length;
  send('account', { name: 'Teste', box: NEWBOX });
  await sleep(300);
  await settle();
  s = await smoke();
  check('101d: a página da caixa de antes, depois da troca, não entra (lista vazia, carregando, sem caixa)', callsOf('list', mark).length >= 1 && s.messages.length === 0 && s.loading === true && s.box.list === null, { lists: callsOf('list', mark).length, n: s.messages.length, loading: s.loading, box: s.box });
  boxTo(m, NEWBOX);
  mark = calls.length;
  send('state', { state: 'connecting' });
  await sleep(200);
  send('state', { state: 'online' });
  await sleep(300);
  await settle();
  s = await smoke();
  check('101d: a volta ao online pede de novo e a lista vem da caixa nova', s.messages.length === 10 && s.box.list === NEWBOX && !s.loading, { n: s.messages.length, box: s.box, loading: s.loading, lists: callsOf('list', mark).map((c) => c.params), retired: await js('state.retiredBoxes ? [...state.retiredBoxes] : null') });
  // O lote em curso (pedaços de 4) quando a caixa muda: os pedaços que faltam não vão
  m = batchModel({ info: { platform: 'darwin', batchChunk: 4 }, wait: { move: 400 }, data: { INBOX: { uids: range(1, 10) }, Archive: { uids: [] }, Trash: { uids: [] }, Spam: { uids: [] }, Big: { uids: [] } } });
  await fresh(m);
  await selAll();
  await sleep(150);
  mark = calls.length;
  await key('e', {}, '#list');
  await sleep(150);
  boxTo(m, NEWBOX);
  send('account', { name: 'Teste', box: NEWBOX });
  await sleep(900);
  await settle();
  const moves = callsOf('move', mark).map((c) => c.params);
  const ts = await toastNodes();
  check(`101e: lote de 10 (pedaços de 4) e a caixa muda no 1º pedaço: o 2º e o 3º não vão; "Arquivadas 4 de 10 mensagens. As outras ficaram na pasta: ${BOX_GONE}"`, moves.length === 1 && JSON.stringify(m.data.Archive.uids.length) === '4' && ts.some((t) => t.text === `Arquivadas 4 de 10 mensagens. As outras ficaram na pasta: ${BOX_GONE}` && t.error), { moves: moves.length, archived: m.data.Archive.uids.length, ts });
}

// 102. UIDVALIDITY nova com o leitor aberto; o guarda do apagar de vez pelo leitor
async function scenario102() {
  console.log('== 102. UIDVALIDITY nova fecha o leitor; o apagar de vez pelo leitor leva a caixa e a UIDVALIDITY de quando a mensagem abriu');
  let m = batchModel({ data: { INBOX: { uids: range(1, 10) }, Archive: { uids: [] }, Trash: { uids: range(1, 5) }, Spam: { uids: [] }, Big: { uids: [] } } });
  await fresh(m);
  await click('#list .msg[data-uid="7"]');
  await settle();
  const before = await smoke();
  m.data.INBOX.v = '2';
  await js('loadList({ keep: true }); true');
  await settle();
  let s = await smoke();
  check('102a: UIDVALIDITY nova com a 7 aberta: a recarga fecha o leitor e a lista é a nova', before.openUid === 7 && s.openUid === null && s.messages.length === 10, { before: before.openUid, after: s.openUid, n: s.messages.length });
  // O motor manda a UIDVALIDITY e a caixa com a mensagem aberta; a lista à vista passa a dizer outras sem fechar o
  // leitor (o que uma corrida faria): o apagar de vez leva as da mensagem
  const openWith = (extra) => async (p) => ({ ok: true, value: { ...summary(p.uid), folder: p.folder, text: 'Olá', html: null, attachments: [], messageId: `<m${p.uid}@exemplo.test>`, references: [], keywords: [], ...extra } });
  for (const [tag, extra] of [['com as da resposta do motor', { uidValidity: '1', box: TEST_BOX }], ['sem elas na resposta (as da lista de quando abriu)', {}]]) {
    m = batchModel({ data: { INBOX: { uids: [] }, Archive: { uids: [] }, Trash: { uids: range(1, 5) }, Spam: { uids: [] }, Big: { uids: [] } } });
    m.handlers.open = openWith(extra);
    await fresh(m);
    await openFolder('Trash');
    await click('#list .msg[data-uid="4"]');
    await settle();
    await js(`state.list.uidValidity = '9'; state.list.box = '${NEWBOX}'; true`);
    const mark = calls.length;
    await key('Delete', {}, 'body');
    await sleep(250);
    await click('#confirm-ok');
    await after();
    const del = callsOf('deleteForever', mark).map((c) => c.params);
    check(`102b: apagar de vez pelo leitor ${tag}: uidValidity "1" e a caixa de quando a 4 abriu, não as da lista de agora`, del.length === 1 && JSON.stringify(del[0]) === JSON.stringify({ folder: 'Trash', uids: [4], uidValidity: '1', box: TEST_BOX }), del);
  }
}

// ---------- 104–107. A troca de caixa no lote de lidas/estrela, no editor, no renomear em voo e no apagar de vez do
// lote (1.7, revisão do delta da W4: delta-email-1 a 4; sondas RF1–RF4 do refutador) ----------
const UNDO_GONE = 'Não dá mais para desfazer: a conta mudou de servidor ou de usuário.';
/** A conta muda de caixa: o modelo passa a responder da nova (como o motor depois do configure) e a tela recebe o 'account'. */
function swapBox(m, box = NEWBOX) {
  boxTo(m, box);
  send('account', { name: 'Teste', box });
}
/** ⌘Z fora de campos (a página é 'darwin' no batchModel). */
async function cmdZ() {
  await js('document.activeElement && document.activeElement.blur(); true');
  await key('z', { metaKey: true }, 'body');
  await after();
}

// 104. delta-email-1: o "Desfazer" do lote de lidas/estrela é da caixa do gesto
async function scenario104() {
  console.log('== 104. lidas/estrela em lote × troca de caixa: o aviso que nasce depois dela fica sem "Desfazer" (nem ⌘Z)');
  const unseen = () => Object.fromEntries(range(1, 10).map((u) => [`INBOX:${u}`, { seen: false }]));
  // (a) U e (s) S em pedaços de 4, a troca durante o 1º
  for (const [tag, k, flags, what] of [['a', 'u', unseen(), 'Marcadas como lidas'], ['s', 's', {}, 'Estrela em']]) {
    const m = batchModel({ info: { platform: 'darwin', batchChunk: 4 }, wait: { setFlags: 400 }, flags });
    await fresh(m);
    await selAll();
    await sleep(200);
    const mark = calls.length;
    await key(k, {}, '#list');
    await sleep(150);
    swapBox(m);
    await sleep(1500);
    await settle();
    const u = await undoState();
    const text = `${what} 4 de 10 mensagens. As outras ficaram como estavam: ${BOX_GONE}`;
    const t = u.toasts.find((x) => x.text === text);
    const sent = callsOf('setFlags', mark).length;
    const back = calls.length;
    if (t && t.undo) await clickUndo(t.text);
    await cmdZ();
    const again = callsOf('setFlags', back).map((c) => c.params);
    check(`104${tag}: ${k === 'u' ? 'lidas' : 'estrela'} em pedaços de 4 e a troca no 1º: só o 1º vai, "${text}" sem "Desfazer" (undo null), e nem o clique nem o ⌘Z mandam setFlags`, sent === 1 && !!t && !t.undo && t.error && u.undo === null && again.length === 0, { sent, toast: t || u.toasts, undo: u.undo, again });
  }
  // (b) um pedaço só, no motor durante a troca: o aviso de sucesso nasce depois dela
  let m = batchModel({ wait: { setFlags: 600 }, flags: unseen() });
  await fresh(m);
  await selAll();
  await sleep(200);
  let mark = calls.length;
  await key('u', {}, '#list');
  await sleep(150);
  swapBox(m);
  await sleep(1200);
  await settle();
  let u = await undoState();
  const tb = u.toasts.find((x) => x.text === '10 mensagens marcadas como lidas');
  let back = calls.length;
  await cmdZ();
  check('104b: um pedaço só no motor durante a troca: "10 mensagens marcadas como lidas" sem "Desfazer" (undo null) e o ⌘Z não manda setFlags', callsOf('setFlags', mark).length === 1 && !!tb && !tb.undo && u.undo === null && callsOf('setFlags', back).length === 0, { toast: tb || u.toasts, undo: u.undo, again: callsOf('setFlags', back).map((c) => c.params) });
  // (c) o "Desfazer" que já estava na tela, acionado depois da troca (corrida: o botão já tinha saído da fila)
  m = batchModel({ flags: unseen() });
  await fresh(m);
  await selAll();
  await sleep(200);
  await key('u', {}, '#list');
  await after();
  const ready = (await undoState()).toasts.some((x) => x.text === '10 mensagens marcadas como lidas' && x.undo);
  await js(`(() => { window.__w5undo = Array.from(document.querySelectorAll('#toasts .toast-action')).pop() || null; return true; })()`);
  swapBox(m);
  await sleep(300);
  mark = calls.length;
  const fired = await js(`(() => { const b = window.__w5undo; if (!b) return false; b.disabled = false; b.click(); return true; })()`);
  await after();
  let ts = await toastNodes();
  check(`104c: o "Desfazer" de antes da troca, acionado depois dela: "${UNDO_GONE}" e nenhum setFlags`, ready && fired && callsOf('setFlags', mark).length === 0 && ts.some((t) => t.text === UNDO_GONE && t.error), { ready, fired, again: callsOf('setFlags', mark).map((c) => c.params), ts });
  // (d) controle: sem troca, o "Desfazer" (⌘Z) tira o \Seen das 10
  m = batchModel({ flags: unseen() });
  await fresh(m);
  await selAll();
  await sleep(200);
  await key('u', {}, '#list');
  await after();
  u = await undoState();
  const td = u.toasts.find((x) => x.text === '10 mensagens marcadas como lidas');
  back = calls.length;
  await cmdZ();
  const undone = callsOf('setFlags', back).map((c) => c.params);
  check('104d (controle): sem troca, o aviso tem "Desfazer" e o ⌘Z manda o setFlags que tira o \\Seen das 10', !!td && td.undo && u.undo === '10 mensagens marcadas como lidas' && undone.length === 1 && arr(sortNum(undone[0].uids)) === arr(range(1, 10)) && arr(undone[0].remove) === arr(['\\Seen']), { toast: td, undo: u.undo, undone });
  // (e) controle: estrela em pedaços de 4 sem troca, o clique no "Desfazer" vai
  m = batchModel({ info: { platform: 'darwin', batchChunk: 4 } });
  await fresh(m);
  await selAll();
  await sleep(200);
  await key('s', {}, '#list');
  await after();
  ts = await toastNodes();
  const te = ts.find((t) => t.text === 'Estrela em 10 mensagens');
  back = calls.length;
  if (te) await clickUndo(te.text);
  await after();
  const unstar = callsOf('setFlags', back).map((c) => c.params);
  check('104e (controle): estrela em pedaços de 4 sem troca: "Estrela em 10 mensagens" com "Desfazer", e o clique tira o \\Flagged das 10', !!te && te.action === 'Desfazer' && unstar.length === 3 && arr(sortNum(unstar.flatMap((p) => p.uids))) === arr(range(1, 10)) && unstar.every((p) => arr(p.remove) === arr(['\\Flagged'])), { te: te || ts, unstar });
}

// 105. delta-email-2: o editor de responder/encaminhar perde o original quando a conta muda de caixa
async function scenario105() {
  console.log('== 105. editor de encaminhar/responder × troca de caixa: o original não vai (Enviar e Enviar mais tarde); o agendado mantém os anexos');
  const mk = () => {
    const m = batchModel();
    const files = [{ id: 'a1', filename: 'a.pdf', contentType: 'application/pdf', size: 10, inline: false }, { id: 'a2', filename: 'b.pdf', contentType: 'application/pdf', size: 10, inline: false }];
    m.handlers.open = async (p) => ({ ok: true, value: { ...summary(p.uid), folder: p.folder, text: 'Olá', html: null, attachments: p.uid === 7 ? files : [], messageId: `<m${p.uid}@exemplo.test>`, references: [], keywords: [], uidValidity: '1', box: m.box || TEST_BOX } });
    m.handlers.send = async () => ({ ok: true, value: { messageId: '<x@exemplo.test>', savedToSent: null, sentSaved: false, signature: 'none' } });
    m.handlers.schedule = async (p) => ({ ok: true, value: p.sendAt === 'now' ? { id: 'j1', sent: true, signature: 'none' } : { id: 'j1', sendAt: p.sendAt } });
    return m;
  };
  const editor = () => js(`(() => { const c = state.compose; const n = document.getElementById('compose-box-note'); return { open: !!c, forward: c ? c.forward : null, replyTo: c ? c.replyTo : null, inReplyTo: c ? c.inReplyTo : null, files: c ? c.attachments.map((f) => f.token) : [], chips: Array.from(document.querySelectorAll('#compose .file-chip'), (x) => x.textContent), note: n && !n.hidden ? n.textContent : null }; })()`);
  const handFile = () => js(`(() => { state.compose.attachments.push({ token: 'mao1', name: 'mao.pdf', size: 10 }); renderComposeFiles(); return true; })()`);
  const msgOf = (method, mark) => callsOf(method, mark).map((c) => c.params && c.params.message).filter(Boolean);
  /** Abre a 7 (2 anexos), f ou r, põe um anexo à mão e, com change, troca a caixa. */
  const start = async (k, change) => {
    const m = mk();
    await fresh(m);
    await click('#list .msg[data-uid="7"]');
    await settle();
    await key(k, {}, 'body');
    await sleep(300);
    await handFile();
    const before = await editor();
    if (change) {
      swapBox(m);
      await sleep(400);
    }
    if (k === 'f') await setValue('#c-to', 'bruno@exemplo.test');
    return before;
  };
  const later = async () => {
    await click('#compose-later');
    await sleep(250);
    await click('#sched-ok');
    await after();
  };
  const NOTE_F = 'A conta mudou de servidor ou de usuário: os anexos do original não vão mais.';
  const NOTE_R = 'A conta mudou de servidor ou de usuário: a mensagem respondida não vai ficar marcada como respondida.';
  const HAND = arr([{ token: 'mao1' }]);
  // (a) encaminhar + troca + Enviar
  let before = await start('f', true);
  let e = await editor();
  let mark = calls.length;
  await click('#compose-send');
  await after();
  let sent = msgOf('send', mark);
  check('105a: encaminhar aberto e a troca: o chip "+ 2 anexos do original" sai, o aviso fica no editor e o Enviar leva só o anexo posto à mão (forward null)', !!before.forward && before.chips.includes('+ 2 anexos do original') && e.open && e.forward === null && !e.chips.some((c) => /do original/.test(c)) && e.note === NOTE_F && sent.length === 1 && sent[0].forward === null && sent[0].replyTo === null && arr(sent[0].attachments) === HAND, { before, e, sent });
  // (b) encaminhar + troca + Enviar mais tarde (o stageForward copiaria da caixa nova)
  await start('f', true);
  mark = calls.length;
  await later();
  let sched = msgOf('schedule', mark);
  check('105b: encaminhar e a troca: o Enviar mais tarde também vai sem forward, com o anexo posto à mão', sched.length === 1 && sched[0].forward === null && arr(sched[0].attachments) === HAND, sched);
  // (c) responder + troca + Enviar: In-Reply-To fica, replyTo (o \Answered) não
  await start('r', true);
  e = await editor();
  mark = calls.length;
  await click('#compose-send');
  await after();
  sent = msgOf('send', mark);
  check('105c: resposta aberta e a troca: o aviso diz que a respondida não fica marcada; o Enviar vai sem replyTo, com o In-Reply-To e o anexo à mão', e.replyTo === null && e.inReplyTo === '<m7@exemplo.test>' && e.note === NOTE_R && sent.length === 1 && sent[0].replyTo === null && sent[0].inReplyTo === '<m7@exemplo.test>' && arr(sent[0].attachments) === HAND, { e, sent });
  // (d) responder + troca + Enviar mais tarde
  await start('r', true);
  mark = calls.length;
  await later();
  sched = msgOf('schedule', mark);
  check('105d: resposta e a troca: o Enviar mais tarde vai sem replyTo', sched.length === 1 && sched[0].replyTo === null && sched[0].inReplyTo === '<m7@exemplo.test>', sched);
  // (e) controle: sem troca, forward e replyTo vão (Enviar e Enviar mais tarde), sem aviso
  before = await start('f', false);
  mark = calls.length;
  await click('#compose-send');
  await after();
  sent = msgOf('send', mark);
  await start('r', false);
  e = await editor();
  const markR = calls.length;
  await later();
  sched = msgOf('schedule', markR);
  check('105e (controle): sem troca, o Enviar leva forward { INBOX, 7 } e o agendar da resposta leva replyTo { INBOX, 7 }, sem aviso', before.note === null && e.note === null && sent.length === 1 && arr(sent[0].forward) === arr({ folder: 'INBOX', uid: 7 }) && sched.length === 1 && arr(sched[0].replyTo) === arr({ folder: 'INBOX', uid: 7 }), { sent, sched, note: [before.note, e.note] });
  // (f) o editor de um agendado (Editar): os anexos copiados ao agendar ficam; só o replyTo sai
  const job = `openCompose({ mode: 'job', job: { id: 'j1', sendAt: Date.now() + 3600000, canceled: false }, to: 'ana@exemplo.test', subject: 'Re: Mensagem 7', text: 'Oi', inReplyTo: '<m7@exemplo.test>', references: ['<m7@exemplo.test>'], replyTo: { folder: 'INBOX', uid: 7 }, attachments: [{ token: 'ja1', name: 'a.pdf', size: 10 }, { token: 'ja2', name: 'b.pdf', size: 10 }], messageId: '<j1@exemplo.test>', jobKind: 'reply', focus: 'body' }).then(() => true)`;
  for (const change of [true, false]) {
    const m = mk();
    await fresh(m);
    await js(job);
    await sleep(200);
    if (change) {
      swapBox(m);
      await sleep(400);
    }
    e = await editor();
    mark = calls.length;
    await click('#compose-send');
    await after();
    const now = callsOf('schedule', mark).map((c) => c.params);
    const msg = now.length ? now[0].message : null;
    const files = arr([{ token: 'ja1' }, { token: 'ja2' }]);
    if (change) check('105f: editor de um agendado e a troca: os anexos copiados ao agendar ficam (ja1, ja2), o aviso da resposta aparece e o Enviar vai sem replyTo', arr(e.files) === arr(['ja1', 'ja2']) && e.replyTo === null && e.note === NOTE_R && now.length === 1 && now[0].sendAt === 'now' && now[0].jobId === 'j1' && arr(msg.attachments) === files && msg.replyTo === null && msg.forward === null, { e, now });
    else check('105f (controle): editor de um agendado sem troca: os anexos e o replyTo { INBOX, 7 } vão', e.note === null && now.length === 1 && arr(msg.attachments) === files && arr(msg.replyTo) === arr({ folder: 'INBOX', uid: 7 }), { e, now });
  }
}

// 106. delta-email-3: renomear/criar pasta com o pedido no motor durante a troca de caixa
async function scenario106() {
  console.log('== 106. renomear/criar pasta com o pedido no motor × troca de caixa: o resultado fala, sem "Nada foi feito na pasta."');
  const flash = () => js(`!!document.querySelector('#folders .folder.flash')`);
  const texts = async () => (await undoState()).toasts.map((t) => t.text);
  /** Salva o modal aberto com o nome, troca a caixa com o pedido no motor e espera o resultado. */
  const inFlight = async (m, name, match) => {
    await setValue('#folder-name', name);
    await click('#folder-ok');
    await sleep(150);
    const busy = await js(`(document.getElementById('folder-ok') || {}).textContent || null`);
    swapBox(m);
    await sleep(200);
    const mid = { modal: (await smoke()).modal, toasts: await texts() };
    await waitUntil(async () => (await texts()).some((t) => match.test(t)), 5000);
    await sleep(300);
    const lit = await flash();
    await settle();
    return { busy, mid, lit, modal: (await smoke()).modal, toasts: await texts() };
  };
  // (a) renomear
  let m = folderModel();
  m.delay = (method) => (method === 'renameFolder' ? 800 : 0);
  await fresh(m);
  await rowMore('Big');
  await menuPick('Renomear ou mover…');
  await settle();
  let r = await inFlight(m, 'Big2', /Big2/);
  const RENAMED = 'O servidor renomeou a pasta “Big2”, mas a conta mudou de servidor ou de usuário enquanto isso. Confira as pastas.';
  check(`106a: renomear com o pedido no motor e a troca: o modal fica até a resposta, nunca "${BOX_CLOSED}" nem "Pasta “Big2” renomeada"; "${RENAMED}" e a pasta não pisca`, r.busy === 'Salvando…' && r.mid.modal === 'folder-rename' && !r.mid.toasts.includes(BOX_CLOSED) && r.modal === null && !r.toasts.includes(BOX_CLOSED) && !r.toasts.includes('Pasta “Big2” renomeada') && r.toasts.includes(RENAMED) && !r.lit && callsOf('renameFolder').length === 1, r);
  // (b) nova pasta
  m = folderModel();
  m.delay = (method) => (method === 'createFolder' ? 800 : 0);
  await fresh(m);
  await js(`folderModal({ mode: 'create' }); true`);
  await sleep(200);
  r = await inFlight(m, 'Nova', /Nova/);
  const CREATED = 'O servidor criou a pasta “Nova”, mas a conta mudou de servidor ou de usuário enquanto isso. Confira as pastas.';
  check(`106b: nova pasta com o pedido no motor e a troca: "${CREATED}", sem "${BOX_CLOSED}" nem "Pasta “Nova” criada", e a pasta não pisca`, r.busy === 'Criando…' && r.mid.modal === 'folder-create' && r.modal === null && !r.toasts.includes(BOX_CLOSED) && !r.toasts.includes('Pasta “Nova” criada') && r.toasts.includes(CREATED) && !r.lit && callsOf('createFolder').length === 1, r);
  // (c) o pedido em voo que falha depois da troca: o modal fecha e o erro vai no aviso (sem o "Nada foi feito")
  m = folderModel();
  m.delay = (method) => (method === 'renameFolder' ? 800 : 0);
  m.handlers.renameFolder = () => ({ ok: false, error: { code: 'unknown', message: 'O servidor recusou.' } });
  await fresh(m);
  await rowMore('Big');
  await menuPick('Renomear ou mover…');
  await settle();
  r = await inFlight(m, 'Big2', /recusou/);
  check('106c: o pedido em voo falha depois da troca: o modal fecha com "Não foi possível renomear a pasta: O servidor recusou.", sem o "Nada foi feito na pasta."', r.modal === null && r.toasts.includes('Não foi possível renomear a pasta: O servidor recusou.') && !r.toasts.includes(BOX_CLOSED), r);
  // (d) controle: o modal aberto sem pedido fecha com o aviso de sempre
  m = folderModel();
  await fresh(m);
  await rowMore('Big');
  await menuPick('Renomear ou mover…');
  await settle();
  swapBox(m);
  await sleep(600);
  let s = await smoke();
  check(`106d (controle): sem pedido em voo, a troca fecha o modal com "${BOX_CLOSED}"`, s.modal === null && s.toasts.includes(BOX_CLOSED) && callsOf('renameFolder').length === 0, { modal: s.modal, toasts: s.toasts });
  // (e) controle: sem troca, "Pasta “Big2” renomeada" e a pasta pisca
  m = folderModel();
  m.delay = (method) => (method === 'renameFolder' ? 400 : 0);
  await fresh(m);
  await rowMore('Big');
  await menuPick('Renomear ou mover…');
  await settle();
  await setValue('#folder-name', 'Big2');
  await click('#folder-ok');
  await waitUntil(async () => (await texts()).includes('Pasta “Big2” renomeada'), 5000);
  await sleep(300);
  const lit = await flash();
  await settle();
  s = await smoke();
  check('106e (controle): sem troca, "Pasta “Big2” renomeada" e a pasta pisca', s.modal === null && s.toasts.includes('Pasta “Big2” renomeada') && lit, { modal: s.modal, toasts: s.toasts, lit });
}

// 107. delta-email-4: o "Apagar de vez?" do lote preso à caixa da seleção
async function scenario107() {
  console.log('== 107. "Apagar de vez?" do lote × troca de caixa: a pergunta fecha com o aviso; a corrida avisa; nenhum deleteForever');
  const trash = () => batchModel({ data: { INBOX: { uids: [] }, Archive: { uids: [] }, Trash: { uids: range(1, 10) }, Spam: { uids: [] }, Big: { uids: [] } } });
  const ask = async (m) => {
    await fresh(m);
    await openFolder('Trash');
    await selAll();
    await sleep(200);
    const mark = calls.length;
    await key('Delete', {}, '#list');
    await sleep(400);
    return { mark, asked: (await smoke()).modal };
  };
  // (a) a pergunta aberta e a troca
  let m = trash();
  let { mark, asked } = await ask(m);
  swapBox(m);
  await sleep(500);
  await settle();
  let s = await smoke();
  const had = await js(`!!document.getElementById('confirm-ok')`);
  if (had) await click('#confirm-ok');
  await after();
  let del = callsOf('deleteForever', mark).map((c) => c.params);
  check(`107a: "Apagar de vez?" do lote aberto e a troca: a pergunta fecha com "${BOX_CLOSED}" e nada é apagado`, asked === 'confirm' && s.modal === null && s.toasts.includes(BOX_CLOSED) && del.length === 0 && m.data.Trash.uids.length === 10, { asked, modal: s.modal, had, toasts: s.toasts, del, left: m.data.Trash.uids.length });
  // (b) corrida: a caixa muda entre o fechar da pergunta e o confirmar (o epoch muda sem o onBoxChanged passar por ela)
  m = trash();
  ({ mark, asked } = await ask(m));
  await js('state.boxEpoch++; true');
  await click('#confirm-ok');
  await after();
  s = await smoke();
  del = callsOf('deleteForever', mark).map((c) => c.params);
  check(`107b: confirmado com a caixa já outra (corrida): "${BOX_GONE}" e nenhum deleteForever`, asked === 'confirm' && s.toasts.includes(BOX_GONE) && del.length === 0 && m.data.Trash.uids.length === 10, { asked, toasts: s.toasts, del, left: m.data.Trash.uids.length });
  // (c) a troca enquanto resolve as conversas (thread lento): sem pergunta, com o aviso
  m = batchModel({ conversations: true, data: { INBOX: { uids: [] }, Archive: { uids: [] }, Trash: { uids: range(1, 60) }, Spam: { uids: [] }, Big: { uids: [] } } });
  threadOn(m, 'Trash', [60, 58, 5], 'ta');
  threadOn(m, 'Trash', [59, 57, 3], 'tb');
  m.wait.thread = 800;
  await fresh(m);
  await openFolder('Trash');
  await realClick(60, ['meta']);
  await realClick(59, ['meta']);
  mark = calls.length;
  await key('Delete', {}, '#list');
  await sleep(250);
  swapBox(m);
  await sleep(1500);
  await settle();
  s = await smoke();
  del = callsOf('deleteForever', mark).map((c) => c.params);
  check(`107c: a troca enquanto resolve as conversas: sem pergunta, "${BOX_CLOSED}" e nenhum deleteForever`, callsOf('thread', mark).length >= 1 && s.modal === null && s.toasts.includes(BOX_CLOSED) && del.length === 0 && m.data.Trash.uids.length === 60, { threads: callsOf('thread', mark).length, modal: s.modal, toasts: s.toasts, del });
  // (d) controle: sem troca, a pergunta confirmada apaga as 10
  m = trash();
  ({ mark, asked } = await ask(m));
  await click('#confirm-ok');
  await after();
  del = callsOf('deleteForever', mark).map((c) => c.params);
  check('107d (controle): sem troca, a pergunta confirmada apaga as 10', asked === 'confirm' && del.length === 1 && arr(sortNum(del[0].uids)) === arr(range(1, 10)) && m.data.Trash.uids.length === 0, { asked, del });
}

// 108. w5-rev-1: a troca de caixa com o "Descartar o rascunho atual?" aberto — o preset é da caixa de antes
async function scenario108() {
  console.log('== 108. encaminhar/responder com o "Descartar o rascunho atual?" aberto × troca de caixa: o original não vai');
  const files = [{ id: 'a1', filename: 'a.pdf', contentType: 'application/pdf', size: 10, inline: false }, { id: 'a2', filename: 'b.pdf', contentType: 'application/pdf', size: 10, inline: false }];
  const editor = () => js(`(() => { const c = state.compose; const n = document.getElementById('compose-box-note'); return { forward: c ? c.forward : null, replyTo: c ? c.replyTo : null, chips: Array.from(document.querySelectorAll('#compose .file-chip'), (x) => x.textContent), note: n && !n.hidden ? n.textContent : null, body: field('body').value.slice(0, 40) }; })()`);
  /** Rascunho com texto, a 7 (2 anexos) aberta, o botão do leitor, a troca com a pergunta aberta, a resposta e o Enviar. */
  const run = async (action, { swap = true, answer = 'ok' } = {}) => {
    const m = batchModel();
    m.handlers.open = async (p) => ({ ok: true, value: { ...summary(p.uid), folder: p.folder, text: 'Olá', html: null, attachments: p.uid === 7 ? files : [], messageId: `<m${p.uid}@exemplo.test>`, references: [], keywords: [], uidValidity: '1', box: m.box || TEST_BOX } });
    m.handlers.send = async () => ({ ok: true, value: { messageId: '<x@exemplo.test>', savedToSent: null, sentSaved: false, signature: 'none' } });
    await fresh(m);
    await js(`openCompose({ mode: 'new' }).then(() => true)`);
    await sleep(150);
    await setValue('#c-subject', 'Rascunho'); // sem assunto o Enviar perguntaria
    await setValue('#c-body', 'rascunho que a pessoa escrevia');
    await click('#list .msg[data-uid="7"]');
    await settle();
    await click(`#reader-actions [data-action="${action}"]`);
    await sleep(300);
    const asked = (await smoke()).modal;
    if (swap) {
      swapBox(m);
      await sleep(500);
      await settle();
    }
    const still = (await smoke()).modal;
    await click(answer === 'ok' ? '#confirm-ok' : '#confirm-cancel');
    await sleep(300);
    const e = await editor();
    await setValue('#c-to', 'bruno@exemplo.test');
    const mark = calls.length;
    await click('#compose-send');
    await after();
    const sent = callsOf('send', mark).map((c) => c.params && c.params.message).filter(Boolean);
    return { asked, still, e, sent: sent.map((s) => ({ forward: s.forward, replyTo: s.replyTo, inReplyTo: s.inReplyTo })) };
  };
  const waited = (r) => r.asked === 'confirm' && r.still === 'confirm' && r.sent.length === 1;
  let r = await run('forward');
  check('108a: encaminhar esperando a pergunta durante a troca: o editor nasce sem o chip e com o aviso, e o envio vai sem forward', waited(r) && r.e.forward === null && !r.e.chips.some((c) => /do original/.test(c)) && r.e.note === 'A conta mudou de servidor ou de usuário: os anexos do original não vão mais.' && r.sent[0].forward === null && r.sent[0].replyTo === null, r);
  for (const [n, action] of [['b', 'reply'], ['c', 'replyAll']]) {
    r = await run(action);
    check(`108${n}: ${action === 'reply' ? 'responder' : 'responder a todos'} esperando a pergunta durante a troca: o aviso aparece e o envio vai sem replyTo, com o In-Reply-To`, waited(r) && r.e.replyTo === null && r.e.note === 'A conta mudou de servidor ou de usuário: a mensagem respondida não vai ficar marcada como respondida.' && r.sent[0].replyTo === null && r.sent[0].inReplyTo === '<m7@exemplo.test>', r);
  }
  r = await run('forward', { swap: false });
  check('108d (controle): sem troca, a pergunta confirmada leva forward { INBOX, 7 }, sem aviso', waited(r) && r.e.note === null && r.e.chips.includes('+ 2 anexos do original') && r.sent[0].forward && r.sent[0].forward.folder === 'INBOX' && r.sent[0].forward.uid === 7, r);
  r = await run('forward', { answer: 'cancel' });
  check('108e (controle): a troca e Cancelar: fica o rascunho de antes, sem aviso, que sai sem forward', waited(r) && r.e.note === null && /^rascunho/.test(r.e.body) && r.sent[0].forward === null, r);
}

// 109. w5-rev-3: a troca de caixa durante a recarga das pastas do "Nova pasta…" do "Mover para…"
async function scenario109() {
  console.log('== 109. "Mover para…" → "Nova pasta…" × troca de caixa na recarga das pastas: nenhum move sai');
  const CHANGED = 'A conta mudou de servidor ou de usuário enquanto isso. Confira as pastas.';
  const run = async (how, swap) => {
    const m = folderModel();
    const moves = [];
    m.handlers.move = (p) => {
      moves.push(p);
      return { ok: true, value: { to: p.to.folder || p.to, uidValidity: null, map: null, box: m.box || TEST_BOX } };
    };
    await fresh(m);
    await click('#list .msg[data-uid="3"]');
    await settle();
    if (how === 'key') await key('v', {}, 'body');
    else await click('#reader-actions [data-action="moveTo"]');
    await sleep(300);
    await click('#fpick-new');
    await sleep(300);
    await setValue('#folder-name', 'Nova');
    m.delay = (method) => (method === 'folders' ? 1200 : 0);
    const mark = calls.length;
    await click('#folder-ok');
    await waitUntil(async () => callsOf('folders', mark).length > 0, 3000);
    await sleep(150);
    if (swap) swapBox(m);
    await sleep(1800);
    m.delay = null;
    await settle();
    return { created: callsOf('createFolder', mark).length, moves, toasts: (await undoState()).toasts.map((t) => t.text) };
  };
  for (const [n, how] of [['a', 'button'], ['b', 'key']]) {
    const r = await run(how, true);
    check(`109${n}: ${how === 'key' ? 'tecla V' : 'botão Mover'} → Nova pasta…, a troca na recarga das pastas: criada uma vez, nenhum move e "${CHANGED}"`, r.created === 1 && r.moves.length === 0 && r.toasts.includes(CHANGED), r);
  }
  const r = await run('button', false);
  check('109c (controle): sem troca, cria e move a 3 para a pasta nova', r.created === 1 && r.moves.length === 1 && arr(r.moves[0].uids) === arr([3]) && r.moves[0].to.folder === 'Nova' && !r.toasts.includes(CHANGED), r);
}

// 110. w6-tela-1 (1.7.1): as ações de uma conversa inteira × troca de caixa enquanto o motor procura a conversa
async function scenario110() {
  console.log('== 110. ação na conversa inteira × troca de caixa durante o thread: nada sai na conta nova, com um aviso só; sem troca, leva as três');
  const CONV_GONE = 'A conta mudou de servidor ou de usuário. Nada foi feito na conversa.';
  const UIDS = [10, 8, 3];
  const ACTING = ['move', 'setFlags', 'setTags', 'deleteForever'];
  const thread = { conversations: true, tags: MENU_TAGS };
  /** folder com a conversa 10/8/3 numa linha só (fechada); o thread leva `slow` ms. */
  const start = async ({ folder = 'INBOX', slow = 700, reject = false } = {}) => {
    const data = { INBOX: { uids: [] }, Archive: { uids: [] }, Trash: { uids: [] }, Spam: { uids: [] }, Big: { uids: [] } };
    data[folder] = { uids: range(1, 10) };
    const m = batchModel({ ...thread, data });
    threadOn(m, folder, UIDS, 'ta');
    m.wait.thread = slow;
    if (reject) m.fail.thread = () => true;
    await fresh(m);
    if (folder !== 'INBOX') await openFolder(folder);
    return m;
  };
  const openConv = async () => {
    await click('#list .msg[data-uid="10"]');
    await sleep(60); // antes dos 300 ms parados: a ação é que pede a conversa
  };
  const fromMenu = (label) => async () => {
    await rowMenuAt(10);
    await sleep(120);
    await menuPick(label);
  };
  const pickBig = () => js(`(() => { const i = Array.from(document.querySelectorAll('#folder-pick-list .fpick-opt')).find((n) => n.dataset.path === 'Big'); if (i) i.click(); return !!i; })()`);
  const withOpen = (k) => async () => {
    await openConv();
    await key(k, {}, '#list');
  };
  const ACTIONS = [
    ['e', 'E com a conversa aberta', 'move', withOpen('e')],
    ['u', 'U com a conversa aberta', 'setFlags', withOpen('u')],
    ['v', 'V com a conversa aberta', 'move', async () => {
      await withOpen('v')();
      await sleep(250);
      await pickBig();
    }],
    ['del', 'Delete com a conversa aberta', 'move', withOpen('Delete')],
    ['l', 'L com a conversa aberta', 'setTags', async () => {
      await withOpen('l')();
      await sleep(120);
      await menuPick('Trabalho');
    }],
    ['read', 'menu da linha, Marcar como não lida', 'setFlags', fromMenu('Marcar como não lida')],
    ['star', 'menu da linha, Marcar com estrela', 'setFlags', fromMenu('Marcar com estrela')],
    ['tag', 'menu da linha, etiqueta', 'setTags', fromMenu('Trabalho')],
    ['move', 'menu da linha, Mover para…', 'move', async () => {
      await fromMenu('Mover para…')();
      await sleep(250);
      await pickBig();
    }],
    ['trash', 'menu da linha, Apagar', 'move', fromMenu('Apagar')],
    ['drag', 'arrastar a linha para Big', 'move', async () => {
      await dragFrom(10);
      await dropOn('Big');
    }],
    ['forever', 'na Lixeira, menu da linha, Apagar de vez', 'deleteForever', fromMenu('Apagar de vez'), 'Trash'],
  ];
  const run = async (act, { swap = true, reject = false, folder = 'INBOX' } = {}) => {
    const m = await start({ folder, reject });
    const mark = calls.length;
    await act();
    const pending = await waitUntil(async () => (m.inflight.thread || 0) > 0, 2000);
    if (swap) {
      await sleep(60);
      swapBox(m);
    }
    await waitUntil(async () => !(m.inflight.thread || 0), 3000);
    await after();
    const modal = (await smoke()).modal;
    if (modal === 'confirm') {
      await click('#confirm-ok');
      await after();
    }
    const acted = calls.slice(mark).filter((c) => ACTING.includes(c.method));
    return { pending, modal, acted: acted.map((c) => [c.method, sortNum(c.params.uids)]), toasts: (await toastsOf()).map((t) => t.text) };
  };
  for (const [tag, what, method, act, folder] of ACTIONS) {
    let r = await run(act, { folder });
    check(`110 ${tag}: ${what} e a troca: nenhum pedido que muda algo, sem pergunta, um aviso só ("${CONV_GONE}")`, r.pending && r.acted.length === 0 && r.modal === null && arr(r.toasts) === arr([CONV_GONE]), r);
    r = await run(act, { folder, swap: false });
    check(`110 ${tag} (controle): sem troca, um ${method} com a conversa inteira (3, 8 e 10)`, r.pending && r.acted.length === 1 && r.acted[0][0] === method && arr(r.acted[0][1]) === arr([3, 8, 10]) && !r.toasts.includes(CONV_GONE), r);
  }
  // O thread que falha (a conexão caiu com a troca): antes a ação ia com as UIDs da tela
  for (const tag of ['e', 'trash', 'forever']) {
    const [, what, , act, folder] = ACTIONS.find((a) => a[0] === tag);
    const r = await run(act, { folder, reject: true });
    check(`110 ${tag}, com o thread recusado: ${what} e a troca: nada sai e só o aviso da conta`, r.pending && r.acted.length === 0 && r.modal === null && arr(r.toasts) === arr([CONV_GONE]), r);
  }
  const partial = await run(ACTIONS[0][3], { swap: false, reject: true });
  check('110 e (controle), com o thread recusado e sem troca: avisa e arquiva as que aparecem', partial.acted.length === 1 && partial.acted[0][0] === 'move' && partial.toasts.some((t) => /^Não foi possível carregar a conversa inteira/.test(t)), partial);
  // O menu aberto na hora da troca fecha (o da linha e o de etiquetas, que fica aberto depois de cada escolha)
  for (const [what, open] of [['da linha', () => rowMenuAt(10)], ['de etiquetas', withOpen('l')]]) {
    const m = await start({ slow: 50 });
    await open();
    await sleep(200);
    const before = !!(await smoke()).menu;
    const mark = calls.length;
    swapBox(m);
    await after();
    const left = await menuPick('Trabalho');
    await after();
    check(`110 menu ${what} aberto na troca: fecha e nada é marcado`, before && (await smoke()).menu === null && left === false && callsOf('setTags', mark).length === 0, { before, left });
  }
  // A seleção de várias conversas (o lote resolve uma de cada vez): a troca no meio para ali, com um aviso só
  for (const [k, reject] of [['e', false], ['e', true], ['u', true]]) {
    const m = batchModel({ ...thread });
    threadOn(m, 'INBOX', [10, 8, 3], 'ta');
    threadOn(m, 'INBOX', [9, 7], 'tb');
    m.wait.thread = 700;
    if (reject) m.fail.thread = () => true;
    await fresh(m);
    await realClick(10, ['meta']);
    await realClick(9, ['meta']);
    const mark = calls.length;
    await key(k, {}, '#list');
    await waitUntil(async () => (m.inflight.thread || 0) > 0, 2000);
    swapBox(m);
    await waitUntil(async () => !(m.inflight.thread || 0), 3000);
    await after();
    const acted = calls.slice(mark).filter((c) => ACTING.includes(c.method)).length;
    const toasts = (await toastsOf()).map((t) => t.text);
    check(`110 lote (${k.toUpperCase()}, o thread ${reject ? 'recusado' : 'respondendo'}): uma conversa pedida, nada muda na conta nova e um aviso só, o da conta`, acted === 0 && callsOf('thread', mark).length === 1 && toasts.length === 1 && /A conta mudou/.test(toasts[0]), { acted, threads: callsOf('thread', mark).length, toasts });
  }
  // A troca no meio do arrasto: o soltar não vale mais (a mesma UID na lista nova é outra mensagem)
  for (const [uid, what] of [[9, 'uma mensagem'], [10, 'uma conversa']]) {
    for (const swap of [true, false]) {
      const m = await start({ slow: 50 });
      await dragFrom(uid);
      const mark = calls.length;
      if (swap) swapBox(m);
      await after();
      await dropOn('Big');
      await after();
      const moves = callsOf('move', mark).length;
      check(`110 arrastar ${what}${swap ? ', a troca antes de soltar: nada se move' : ' (controle), sem troca: move'}`, moves === (swap ? 0 : 1), { moves });
    }
  }
}

// 111. A última linha da lista é uma conversa e a ação vem logo depois de abrir (1.7.1)
async function scenario111() {
  console.log('== 111. apagar, arquivar ou marcar como spam a única conversa da lista logo depois de abrir: vai inteira, também as que a lista não mostra');
  for (const [k, what] of [['Delete', 'Delete'], ['e', 'E'], ['junk', 'o botão Spam']]) {
    const m = batchModel({ conversations: true, data: { INBOX: { uids: [3, 8, 10] }, Archive: { uids: [] }, Trash: { uids: [] }, Spam: { uids: [] }, Big: { uids: [] } } });
    threadOn(m, 'INBOX', [10, 8, 3], 'ta');
    // A lista (como a de um filtro) não traz a 3; o motor a conhece
    const list = m.handlers.list;
    m.handlers.list = async (p) => {
      const r = await list(p);
      if (r.ok && p.folder === 'INBOX') r.value.messages = r.value.messages.filter((x) => x.uid !== 3);
      return r;
    };
    await fresh(m);
    const mark = calls.length;
    await click('#list .msg[data-uid="10"]');
    if (k !== 'Delete') await waitUntil(async () => js('!!state.message'), 250);
    const early = callsOf('thread', mark).length === 0;
    if (k === 'junk') await click('#reader-actions [data-action="junk"]');
    else await key(k, {}, '#list');
    await after();
    const moves = callsOf('move', mark).map((c) => sortNum(c.params.uids));
    check(`111 ${what} antes dos 300 ms: a conversa vai inteira (3, 8 e 10), pedida ao motor`, early && arr(moves) === arr([[3, 8, 10]]) && callsOf('thread', mark).length >= 1, { early, moves });
  }
}

// ---------- 112–115. (1.8) larguras das pastas e da lista e a leitura ampliada ----------
/** O que a pessoa vê: larguras, limites, o que está à vista, o botão da leitura ampliada e o foco. */
const layout = () => js(`(() => {
  const s = window.__mailSmoke.state();
  const vis = (n) => { if (!n || !n.getClientRects().length) return false; const cs = getComputedStyle(n); const r = n.getBoundingClientRect(); return cs.visibility === 'visible' && r.width > 0 && r.right > 0; };
  const w = (q) => Math.round(document.querySelector(q).getBoundingClientRect().width);
  const sp = (id) => { const n = document.getElementById(id); return { shown: getComputedStyle(n).display !== 'none', now: n.getAttribute('aria-valuenow'), min: n.getAttribute('aria-valuemin'), max: n.getAttribute('aria-valuemax') }; };
  const b = document.querySelector('#reader-actions .tool.wide');
  const bar = document.getElementById('reader-actions');
  const a = document.activeElement;
  return {
    folders: w('#folders-pane'), list: w('#list-pane'), reader: w('#reader'), panes: w('#panes'),
    foldersShown: vis(document.getElementById('folders-pane')), listShown: vis(document.getElementById('list-pane')),
    splitFolders: sp('split-folders'), splitList: sp('split-list'),
    wide: s.layout.wide, widths: s.layout.widths, dragging: s.layout.dragging, splitting: document.body.classList.contains('splitting'),
    button: b ? { shown: vis(b), pressed: b.getAttribute('aria-pressed'), label: b.getAttribute('aria-label'), title: b.title, icon: b.dataset.icon } : null,
    barFits: bar ? bar.scrollWidth <= bar.clientWidth : null,
    menu: { title: document.getElementById('menu-btn').title, expanded: document.getElementById('menu-btn').getAttribute('aria-expanded') },
    mode: s.pane.mode, drawer: s.pane.drawer, open: s.openUid, selected: state.selectedUid,
    active: !a || a === document.body ? 'body' : a.id || (a.dataset && (a.dataset.action || a.dataset.path)) || a.className,
    scroll: Math.round(document.getElementById('list').scrollTop),
  };
})()`);
/** Arrasta uma divisória com o mouse de verdade (sendInputEvent), em passos; up: false deixa o botão apertado. */
async function dragSplit(id, dx, { up = true, steps = 6, zoom = 1 } = {}) {
  const p = await js(`(() => { const r = document.getElementById(${JSON.stringify(id)}).getBoundingClientRect(); return { x: Math.round(r.left) + 2, y: Math.round(r.top + r.height / 2) }; })()`);
  // com zoom, a página mede em px de CSS e o sendInputEvent quer os da janela
  const at = (type, x, extra = {}) => win.webContents.sendInputEvent({ type, x: Math.round(x * zoom), y: Math.round(p.y * zoom), button: 'left', ...extra });
  at('mouseMove', p.x);
  at('mouseDown', p.x, { clickCount: 1 });
  await sleep(40);
  for (let i = 1; i <= steps; i++) {
    at('mouseMove', p.x + Math.round((dx * i) / steps), { modifiers: ['leftButtonDown'] });
    await sleep(25);
  }
  const x = p.x + dx;
  if (up) at('mouseUp', x, { clickCount: 1 });
  await sleep(120);
  return { release: async () => { at('mouseUp', x, { clickCount: 1 }); await sleep(120); } };
}
async function dblSplit(id) {
  const p = await js(`(() => { const r = document.getElementById(${JSON.stringify(id)}).getBoundingClientRect(); return { x: Math.round(r.left) + 2, y: Math.round(r.top + r.height / 2) }; })()`);
  for (const n of [1, 2]) {
    win.webContents.sendInputEvent({ type: 'mouseDown', x: p.x, y: p.y, button: 'left', clickCount: n });
    win.webContents.sendInputEvent({ type: 'mouseUp', x: p.x, y: p.y, button: 'left', clickCount: n });
  }
  await sleep(150);
}
/** Modelo com o setPaneWidths (e o setFoldersCollapsed) do main: guarda, devolve as duas e anota os pedidos. */
function widthModel(extra = {}) {
  const m = batchModel(extra);
  m.widths = { folders: null, list: null, ...(extra.paneWidths || {}) };
  m.info = { platform: 'darwin', ...(extra.info || {}), paneWidths: { ...m.widths } };
  m.widthCalls = [];
  m.paneCalls = [];
  m.handlers.setPaneWidths = async (p) => {
    m.widthCalls.push(p);
    if (m.widthDelay) await sleep(m.widthDelay);
    if (m.widthFail) return { ok: false, error: { code: 'unknown', message: 'x' } };
    Object.assign(m.widths, p);
    return { ok: true, value: { ...m.widths } };
  };
  m.handlers.setFoldersCollapsed = (p) => {
    m.paneCalls.push(p.on);
    return { ok: true, value: p.on };
  };
  return m;
}
const widthsSent = (m) => JSON.stringify(m.widthCalls);

async function scenario112() {
  console.log('== 112. divisórias: arrastar pastas e lista, limites, dois cliques, teclado, Esc, gravação e outra tela');
  const [w0, h0] = win.getSize();
  win.setContentSize(1200, 700);
  try {
    let m = widthModel();
    await fresh(m);
    let v = await layout();
    check('112 sem nada guardado: pastas 212, lista 32% (384), as duas divisórias à vista e nenhuma gravação', v.folders === 212 && v.list === 384 && v.reader === 1200 - 212 - 384 && v.splitFolders.shown && v.splitList.shown && m.widthCalls.length === 0, v);
    await click('#list .msg[data-uid="10"]');
    await settle();
    // Um clique na divisória não fixa a largura nem tira o teclado da lista
    await js(`document.getElementById('list').focus(); true`);
    await dragSplit('split-list', 1);
    v = await layout();
    check('112 clique (ou 1 px) na divisória: a largura não vira fixa, nada é gravado e o foco fica na lista', v.list === 384 && v.widths.list === null && m.widthCalls.length === 0 && v.active === 'list', v);
    // A lista encolhe com o botão ainda apertado (ao vivo) e grava só ao soltar
    const drag = await dragSplit('split-list', -100, { up: false });
    const live = await layout();
    const during = m.widthCalls.length;
    await drag.release();
    v = await layout();
    check('112 arrastar a lista 100 px para a esquerda: muda ao vivo, grava só ao soltar { list: 284 } e o leitor ganha os 100', live.list === 284 && live.dragging === 'list' && live.splitting && during === 0 && v.list === 284 && v.dragging === null && !v.splitting && v.reader === 1200 - 212 - 284 && widthsSent(m) === '[{"list":284}]' && v.open === 10, { live, during, v, sent: widthsSent(m) });
    await dragSplit('split-folders', -40);
    v = await layout();
    check('112 arrastar as pastas 40 px: 172, grava só { folders: 172 } e a lista não muda', v.folders === 172 && v.list === 284 && v.reader === 1200 - 172 - 284 && JSON.stringify(m.widthCalls[1]) === '{"folders":172}' && m.widthCalls.length === 2, { v, sent: widthsSent(m) });
    // Limites
    await dragSplit('split-folders', -160);
    await dragSplit('split-list', -260);
    v = await layout();
    check('112 os mínimos: pastas 160 e lista 220', v.folders === 160 && v.list === 220 && v.splitList.min === '220' && v.splitFolders.min === '160', v);
    const names = await js(`(() => { const f = document.querySelector('#folders .folder[data-path="INBOX"] .name').getBoundingClientRect(); const h = document.querySelector('#list-head h2').getBoundingClientRect(); const over = document.getElementById('list-pane').scrollWidth > document.getElementById('list-pane').clientWidth; const head = document.getElementById('list-head'); return { folder: Math.round(f.width), title: Math.round(h.width), over, head: head.scrollWidth <= head.clientWidth }; })()`);
    check('112 no mínimo ainda se lê: nome da pasta, título da lista, nada passa da largura da lista', names.folder >= 40 && names.title >= 30 && !names.over && names.head, names);
    await dragSplit('split-folders', 500);
    await dragSplit('split-list', 700);
    v = await layout();
    check('112 os máximos: pastas 320; a lista para quando o leitor chega a 360, com todos os botões da barra à vista', v.folders === 320 && v.list === 1200 - 320 - 360 && v.reader === 360 && v.barFits && v.button && v.button.shown && v.splitList.max === String(1200 - 320 - 360), v);
    // A medida guardada não muda por a janela encolher; volta quando ela cresce
    const big = v.list;
    const n = m.widthCalls.length;
    win.setContentSize(1000, 700);
    await sleep(400);
    const small = await layout();
    win.setContentSize(1200, 700);
    await sleep(400);
    v = await layout();
    check('112 janela menor: a lista cede (leitor ≥ 360) e volta à medida guardada quando a janela cresce, sem gravar', small.list === 1000 - 320 - 360 && small.reader === 360 && v.list === big && m.widthCalls.length === n, { small, big, v: v.list });
    // Dois cliques: o padrão
    await dblSplit('split-list');
    await dblSplit('split-folders');
    v = await layout();
    check('112 dois cliques voltam ao padrão (null) nas duas', v.folders === 212 && v.list === 384 && v.widths.list === null && v.widths.folders === null && JSON.stringify(m.widthCalls.slice(n)) === '[{"list":null},{"folders":null}]', { v, sent: widthsSent(m) });
    // Esc no meio do arrasto desiste; a mensagem continua aberta
    const n2 = m.widthCalls.length;
    const esc = await dragSplit('split-list', -80, { up: false });
    const mid = (await layout()).list;
    await key('Delete', {}, 'body');
    await key('Escape', {}, 'body');
    const back = await layout();
    await esc.release();
    v = await layout();
    check('112 Esc no meio do arrasto: a largura volta, nada é gravado, a mensagem segue aberta e outra tecla não age', mid === 304 && back.list === 384 && back.dragging === null && v.list === 384 && m.widthCalls.length === n2 && v.open === 10 && callsOf('move').length === 0, { mid, back: back.list, v });
    // Teclado
    await js(`document.getElementById('split-list').focus(); true`);
    for (const k of ['ArrowLeft', 'ArrowLeft']) await key(k, {}, '#split-list');
    const a1 = await layout();
    const noSave = m.widthCalls.length;
    await sleep(600);
    const a2 = JSON.stringify(m.widthCalls.slice(n2));
    await key('ArrowRight', { shiftKey: true }, '#split-list');
    const a3 = await layout();
    await key('Home', {}, '#split-list');
    const a4 = await layout();
    await key('End', {}, '#split-list');
    const a5 = await layout();
    await key('Enter', {}, '#split-list');
    const a6 = await layout();
    await sleep(600);
    check('112 teclado: ←← tira 32, Shift+→ põe 48, Home/End os limites, Enter o padrão; grava quando as teclas param', a1.list === 352 && noSave === n2 && a2 === '[{"list":352}]' && a3.list === 400 && a4.list === 220 && a5.list === 1200 - 212 - 360 && a6.list === 384 && a6.widths.list === null && m.widthCalls.length === n2 + 2 && a1.splitList.now === '352', { a1: a1.list, a2, a3: a3.list, a4: a4.list, a5: a5.list, a6: a6.list, sent: widthsSent(m) });
    v = await layout();
    check('112 as teclas da divisória não andam na lista nem abrem outra', v.open === 10 && v.selected === 10, { open: v.open, selected: v.selected });
    await js(`closeReader({ keepSelection: true }); document.getElementById('split-list').focus(); true`);
    await key('Enter', {}, '#split-list');
    await sleep(300);
    await settle(200);
    v = await layout();
    check('112 Enter na divisória com uma linha escolhida e nada aberto: não abre a mensagem', v.open === null && v.selected === 10, { open: v.open, selected: v.selected });
    m.widthDelay = 200; // a tecla durante a gravação da anterior não se perde com a resposta dela
    const slow = m.widthCalls.length;
    await key('ArrowLeft', {}, '#split-list');
    await sleep(480);
    await key('ArrowLeft', {}, '#split-list');
    await sleep(900);
    m.widthDelay = 0;
    v = await layout();
    check('112 seta durante a gravação: vale a última', v.list === 352 && JSON.stringify(m.widthCalls.slice(slow)) === '[{"list":368},{"list":352}]', { list: v.list, sent: m.widthCalls.slice(slow) });
    // Outra tela mudou: vale aqui sem gravar; no meio de um arrasto daqui, não
    const n3 = m.widthCalls.length;
    send('prefs', { conversations: false, foldersCollapsed: false, paneWidths: { folders: 180, list: 260 } });
    await sleep(100);
    const other = await layout();
    const hold = await dragSplit('split-list', 50, { up: false });
    send('prefs', { conversations: false, foldersCollapsed: false, paneWidths: { folders: 200, list: 500 } });
    m.widths = { folders: 200, list: 500 };
    await sleep(100);
    const held = await layout();
    await hold.release();
    await settle(200);
    v = await layout();
    check('112 prefs de outra tela: aplica sem gravar; no meio do arrasto espera, e a resposta traz a outra largura (200)', other.folders === 180 && other.list === 260 && held.list === 310 && held.folders === 180 && v.list === 310 && v.folders === 200 && JSON.stringify(m.widthCalls.slice(n3)) === '[{"list":310}]', { other, held, v, sent: m.widthCalls.slice(n3) });
    // Falha ao gravar: a tela fica como a pessoa deixou
    m.widthFail = true;
    await dragSplit('split-list', -30);
    v = await layout();
    check('112 o main recusou: fica a largura da tela, sem aviso', v.list === 280 && (await toastsOf()).length === 0, { list: v.list, toasts: await toastsOf() });
    // Já guardadas no mail:info; valores estranhos = o padrão ou o limite
    m = widthModel({ paneWidths: { folders: 160, list: 250 } });
    await fresh(m);
    v = await layout();
    m = widthModel();
    m.info.paneWidths = { folders: 'x', list: 5000 };
    await fresh(m);
    const odd = await layout();
    check('112 abre com as guardadas (160 e 250); texto = padrão, 5000 = o que cabe', v.folders === 160 && v.list === 250 && odd.folders === 212 && odd.reader === 1200 - 212 - odd.list && odd.list === 1200 - 212 - 360, { v, odd });
    // Recolher com a largura mudada: o painel sai inteiro e a gaveta tem a largura dela
    m = widthModel({ paneWidths: { folders: 300, list: 250 } });
    await fresh(m);
    const slid = await js(`(() => { document.body.classList.add('folders-collapsing'); const r = document.getElementById('folders-pane').getBoundingClientRect().right; document.body.classList.remove('folders-collapsing'); return r; })()`);
    check('112 recolher com 300: o painel desliza inteiro para fora', slid <= 0, slid);
    await click('#menu-btn');
    await waitPane((x) => x.mode === 'collapsed' && !x.animating);
    v = await layout();
    await click('#menu-btn');
    await sleep(300);
    const dr = await layout();
    check('112 recolhido: a divisória das pastas some, a gaveta tem 248 e a lista continua 250', !v.splitFolders.shown && v.splitList.shown && !v.foldersShown && v.list === 250 && v.reader === 950 && dr.drawer && dr.folders === 248 && dr.foldersShown, { v, dr });
    // Janela estreita e coluna única
    await key('Escape', {}, 'body');
    win.setContentSize(800, 700);
    await sleep(400);
    const narrow = await layout();
    win.setContentSize(700, 700);
    await sleep(400);
    const single = await layout();
    check('112 até 900 px só a divisória da lista; até 720 px nenhuma, e a lista ocupa tudo', !narrow.splitFolders.shown && narrow.splitList.shown && narrow.list === 250 && !single.splitFolders.shown && !single.splitList.shown && single.list === 700, { narrow, single });
  } finally {
    win.setSize(w0, h0);
    await sleep(300);
  }
}

async function scenario113() {
  console.log('== 113. leitura ampliada: botão, T, Esc, ≡, ⌘B, j/k, apagar, buscar, trocar de pasta, selecionar');
  const [w0, h0] = win.getSize();
  win.setContentSize(1200, 700);
  const big = () => widthModel({ data: { INBOX: { uids: range(1, 120) }, Archive: { uids: [] }, Trash: { uids: [] }, Spam: { uids: [] }, Big: { uids: range(1, 5) } } });
  try {
    let m = big();
    await fresh(m);
    let v = await layout();
    check('113 sem mensagem aberta não há botão, e T não faz nada', v.button === null && !v.wide, v);
    await key('t', {}, 'body');
    v = await layout();
    const none = v.wide;
    await realClick(120);
    await settle();
    v = await layout();
    const frame = await js(`(() => { const f = document.getElementById('body-frame'); if (!f) return false; f.__mesmo = 1; return true; })()`);
    check('113 com a mensagem aberta: "Ampliar leitura" no fim da barra, solto', !none && v.button && v.button.shown && v.button.label === 'Ampliar leitura' && v.button.pressed === 'false' && /\(T\)/.test(v.button.title) && v.listShown && v.foldersShown, v);
    await click('#reader-actions .tool.wide');
    await sleep(100);
    v = await layout();
    const same = await js(`!!(document.getElementById('body-frame') || {}).__mesmo`);
    check('113 clicar: a lista, as pastas e as divisórias saem, o leitor ocupa tudo e o corpo não recarrega', v.wide && !v.listShown && !v.foldersShown && !v.splitList.shown && !v.splitFolders.shown && v.reader === 1200 && v.button.pressed === 'true' && /T ou Esc/.test(v.button.title) && v.open === 120 && frame && same, { v, frame, same });
    check('113 o ≡ passa a "Mostrar pastas e lista"', v.menu.title === 'Mostrar pastas e lista (⌘B)' && v.menu.expanded === 'false', v.menu);
    const hidden = await js(`(() => { const l = document.getElementById('list'); l.focus(); const a = document.activeElement === l; const f = document.querySelector('#folders .folder[data-path="INBOX"]'); f.focus(); return a || document.activeElement === f; })()`);
    check('113 o que saiu da vista não pega o foco', hidden === false, hidden);
    // Andar com j: abre as seguintes sem a lista, carrega mais páginas e a linha escolhida fica à vista na volta
    for (let i = 0; i < 60; i++) await key('j', {}, 'body');
    await settle();
    v = await layout();
    const moved = await js(`(() => { const r = document.querySelector('#list .msg.selected'); const l = document.getElementById('list').getBoundingClientRect(); const b = r && r.getBoundingClientRect(); return { rows: document.querySelectorAll('#list .msg').length, inView: !!b && b.height > 0 && l.height > 0 && b.top >= l.top - 1 && b.bottom <= l.bottom + 1 }; })()`);
    check('113 j 60 vezes: a 60 aberta, ainda ampliada, mais páginas carregadas e a linha dela à vista na lista', v.open === 60 && v.wide && moved.rows >= 70 && moved.inView, { open: v.open, wide: v.wide, moved });
    // Apagar: abre a seguinte e continua ampliada
    await key('Delete', {}, 'body');
    await settle();
    v = await layout();
    check('113 Delete na ampliada: a seguinte abre e a leitura continua ampliada', callsOf('move').length === 1 && v.wide && v.open !== null && v.open !== 60, v);
    // Esc volta, a mensagem fica, o foco vai para a lista
    const openBefore = v.open;
    await js(`document.getElementById('body-frame').__mesmo = 1; true`);
    await js('document.activeElement && document.activeElement.blur(); true');
    await key('Escape', {}, 'body');
    v = await layout();
    check('113 Esc: a lista e as pastas voltam, a mensagem continua aberta e o teclado vai para a lista', !v.wide && v.listShown && v.foldersShown && v.open === openBefore && v.active === 'list' && v.button.pressed === 'false', v);
    const kept = await js(`!!(document.getElementById('body-frame') || {}).__mesmo`);
    check('113 voltar não recarrega o corpo', kept, kept);
    // T nos dois sentidos; com o foco na lista, ao ampliar ele não fica preso nela
    await key('t', {}, '#list');
    const t1 = await layout();
    await key('T', {}, 'body'); // Caps Lock
    const t2 = await layout();
    check('113 T amplia e volta (também com Caps Lock); o foco sai da lista escondida', t1.wide && t1.active === 'body' && !t2.wide && t2.active === 'list', { t1, t2 });
    // Não agem: T num campo, ⌘T, com modal
    await js(`document.getElementById('search').focus(); true`);
    await key('t', {}, '#search');
    await key('t', { metaKey: true }, 'body');
    await js('document.activeElement.blur(); true');
    await click('#folders .folder-add');
    await sleep(150);
    await key('t');
    const quiet = (await layout()).wide;
    await key('Escape');
    check('113 T não age num campo, com ⌘ nem com modal aberto', quiet === false, quiet);
    // ≡ e ⌘B trazem de volta sem recolher as pastas
    await key('t', {}, 'body');
    await click('#menu-btn');
    await sleep(250);
    const byMenu = await layout();
    await key('t', {}, 'body');
    await key('b', { metaKey: true, code: 'KeyB' }, 'body');
    await sleep(250);
    const byKey = await layout();
    check('113 ≡ e ⌘B na ampliada: pastas e lista voltam, e a preferência do painel não muda', !byMenu.wide && byMenu.foldersShown && byMenu.mode === 'side' && !byKey.wide && byKey.foldersShown && byKey.mode === 'side' && m.paneCalls.length === 0, { byMenu, byKey, calls: m.paneCalls });
    // ⌘A na ampliada não marca o que ninguém vê; x entra na seleção e a lista aparece
    await key('t', {}, 'body');
    await js('document.activeElement && document.activeElement.blur(); document.getSelection().removeAllRanges(); true');
    await key('a', { metaKey: true }, 'body');
    const all = await smoke();
    const stillWide = (await layout()).wide;
    await key('x', {}, 'body');
    await settle(200);
    const picked = await smoke();
    v = await layout();
    check('113 ⌘A não marca com a lista fora da vista; x marca e a lista volta', stillWide && !all.selection.mode && picked.selection.mode && picked.selection.count === 1 && !v.wide && v.listShown, { stillWide, all: all.selection, picked: picked.selection, v });
    await key('Escape', {}, 'body');
    // Buscar, filtrar e trocar de pasta: a lista aparece
    const wideAgain = async () => {
      if (!(await layout()).open) { await js(`document.getElementById('list').scrollTop = 0; true`); await sleep(100); await realClick(await js(`Number(document.querySelector('#list .msg[data-uid]').dataset.uid)`)); await settle(200); }
      await js('document.activeElement && document.activeElement.blur(); true');
      await key('t', {}, 'body');
      return (await layout()).wide;
    };
    const w1 = await wideAgain();
    m.searchData = { uids: range(1, 3) };
    await js(`document.getElementById('search').value = 'nota'; document.getElementById('search').focus(); true`);
    await key('Enter', {}, '#search');
    await settle();
    const s1 = await layout();
    const w2 = await wideAgain();
    await key('U', { shiftKey: true }, 'body');
    await settle();
    const s2 = await layout();
    const w2b = await wideAgain();
    await key('Escape', {}, 'body');
    await sleep(200);
    check('113 Esc na ampliada com filtro: só a lista volta', w2b && !(await layout()).wide && (await js('filtersOn()')) === true);
    check('113 buscar e filtrar (Shift+U) na ampliada: os resultados aparecem na lista', w1 && !s1.wide && s1.listShown && w2 && !s2.wide && s2.listShown, { w1, s1, w2, s2 });
    m = big();
    await fresh(m);
    const w3 = await wideAgain();
    await js(`setFolder('Big'); true`);
    await settle();
    const s3 = await layout();
    // A última da pasta apagada: sem nada aberto, volta sozinha
    m.data.Big.uids = [5];
    await changed('Big');
    const w4 = await wideAgain();
    send('unread', { inbox: 3 });
    await sleep(100);
    const dot = (await smoke()).pane.dot;
    check('113 ampliada em outra pasta: o ≡ mostra o pontinho da Entrada', dot === 'teal', dot);
    await key('Delete', {}, 'body');
    await settle();
    const s4 = await layout();
    check('113 trocar de pasta volta ao normal; apagar a última também (sem nada aberto a lista reaparece)', w3 && !s3.wide && s3.listShown && w4 && !s4.wide && s4.listShown && s4.open === null, { w3, s3, w4, s4 });
    m = big();
    await fresh(m);
    await realClick(120);
    await settle(200);
    await key('t', {}, 'body');
    m.delay = (method) => (method === 'open' ? 1500 : 0);
    await key('j', {}, 'body');
    await sleep(500);
    v = await layout();
    check('113 carregando na ampliada: há o botão para voltar', v.wide && !!v.button && v.button.shown, v.button);
    m.delay = 0;
    await settle();
    // Erro ao abrir com a leitura ampliada: há um botão para voltar
    m = big();
    m.handlers.open = (p) => (p.uid === 119 ? { ok: false, error: { code: 'offline', message: 'Sem conexão com o servidor de e-mail.' } } : { ok: true, value: { ...summary(p.uid), folder: 'INBOX', text: 'Olá', html: null, attachments: [], messageId: `<m${p.uid}@exemplo.test>`, references: [], keywords: [] } });
    await fresh(m);
    await realClick(120);
    await settle(200);
    await key('t', {}, 'body');
    await key('j', {}, 'body');
    await sleep(300); // a abertura espera 160 ms depois da tecla
    await settle(200);
    const err = await layout();
    const errText = await js(`document.getElementById('reader').textContent`);
    await click('#reader-actions .tool.wide');
    await sleep(100);
    const errBack = await layout();
    check('113 mensagem que não abre, ampliada: a barra só com o botão, e ele traz a lista de volta', err.wide && err.button && err.button.shown && /Não foi possível abrir/.test(errText) && !errBack.wide && errBack.listShown && errBack.button === null && /Não foi possível abrir/.test(await js(`document.getElementById('reader').textContent`)), { errText, wide: err.wide, open: err.open, button: err.button, backWide: errBack.wide, backList: errBack.listShown, backButton: errBack.button });
    // Conversa: o botão está na barra dela, expandir outro bloco não sai
    m = widthModel({ conversations: true });
    threadOn(m, 'INBOX', [10, 8, 6], 'ta');
    await fresh(m);
    await realClick(10);
    await settle();
    await click('#reader-actions .tool.wide');
    await key('[', {}, 'body');
    await settle(300);
    const conv = await layout();
    const blocks = (await smoke()).blocks;
    check('113 numa conversa: ampliada, [ abre o bloco anterior e continua ampliada', conv.wide && conv.button.pressed === 'true' && blocks && blocks.length === 3 && conv.reader === 1200, { conv, blocks });
  } finally {
    win.setSize(w0, h0);
    await sleep(300);
  }
}

async function scenario114() {
  console.log('== 114. leitura ampliada com as pastas recolhidas, na janela estreita, na coluna única e em Agendados');
  const [w0, h0] = win.getSize();
  win.setContentSize(1200, 700);
  try {
    // Recolhido: o ≡ abre a gaveta por cima; escolher uma pasta mostra a lista dela
    let m = widthModel({ foldersCollapsed: true, data: { INBOX: { uids: range(1, 10) }, Archive: { uids: [] }, Trash: { uids: [] }, Spam: { uids: [] }, Big: { uids: range(1, 5) } } });
    await fresh(m);
    await realClick(10);
    await settle(200);
    await key('t', {}, 'body');
    let v = await layout();
    await click('#menu-btn');
    await sleep(300);
    const drawer = await layout();
    await key('Escape');
    await sleep(100);
    const esc1 = await layout();
    await click('#menu-btn');
    await sleep(300);
    await click('#folders .folder[data-path="Big"]');
    await settle();
    const chose = await layout();
    check('114 recolhido e ampliado: o ≡ abre a gaveta por cima; Esc fecha só a gaveta; escolher a pasta mostra a lista dela', v.wide && !v.listShown && drawer.drawer && drawer.foldersShown && drawer.wide && !esc1.drawer && esc1.wide && !chose.wide && chose.listShown && !chose.drawer, { v, drawer, esc1, chose });
    // A pasta que já estava aberta, escolhida na gaveta: também mostra a lista
    await realClick(5);
    await settle(200);
    await key('t', {}, 'body');
    await click('#menu-btn');
    await sleep(300);
    await click('#folders .folder[data-path="Big"]');
    await settle();
    const same = await layout();
    check('114 escolher na gaveta a pasta já aberta: a lista volta e a mensagem fica', !same.wide && same.listShown && same.open === 5, same);
    // "Fixar ao lado" e ⌘B com a leitura ampliada: as pastas aparecem ao lado
    await key('t', {}, 'body');
    await click('#menu-btn');
    await sleep(300);
    await click('#pane-pin');
    await sleep(300);
    const pinned = await layout();
    await click('#menu-btn'); // recolhe de novo
    await waitPane((x) => x.mode === 'collapsed' && !x.animating);
    await key('t', {}, 'body');
    await key('b', { metaKey: true, code: 'KeyB' }, 'body');
    const byKey = await waitPane((x) => x.mode === 'side' && !x.animating && x.visible);
    v = await layout();
    check('114 "Fixar ao lado" e ⌘B: as pastas ficam ao lado e a lista volta', !pinned.wide && pinned.foldersShown && pinned.mode === 'side' && pinned.listShown && byKey.mode === 'side' && !v.wide && v.foldersShown && v.listShown && JSON.stringify(m.paneCalls) === '[false,true,false]', { pinned, v, calls: m.paneCalls });
    // Janela estreita: some só a lista; coluna única: o botão não existe e "voltar" mostra a lista
    win.setContentSize(800, 700);
    await sleep(400);
    await js('document.activeElement && document.activeElement.blur(); true');
    await key('t', {}, 'body');
    const narrow = await layout();
    win.setContentSize(680, 700);
    await sleep(400);
    const single = await layout();
    await key('t', {}, 'body');
    const singleT = await layout();
    await click('#reader-actions .tool.back');
    await sleep(150);
    const back = await layout();
    win.setContentSize(1200, 700);
    await sleep(400);
    v = await layout();
    check('114 até 900 px a leitura ocupa os 800; na coluna única o botão some e "voltar" mostra a lista (e ela fica ao alargar)', narrow.wide && narrow.reader === 800 && !single.wide && single.button && !single.button.shown && !singleT.wide && back.listShown && back.open === null && !v.wide && v.listShown, { narrow, single, back, v });
    // Agendados
    const t = Date.now();
    const store = schedFake([
      { id: 'a', sendAt: t + 2 * 3600 * 1000, message: { to: [{ name: 'Ana', address: 'ana@exemplo.test' }], cc: [], bcc: [], subject: 'Proposta', text: 'Linha 1' } },
      { id: 'd', state: 'uncertain', sendAt: t - 30 * MIN, message: { to: [{ name: 'Davi', address: 'davi@exemplo.test' }], cc: [], bcc: [], subject: 'Incerta', text: 'x' } },
    ]);
    await fresh(schedModel(store));
    await click('#folders .sched-row .folder');
    await settle(300);
    await click('#list .msg[data-job="a"]');
    await settle(300);
    await click('#reader-actions .tool.wide');
    await sleep(100);
    const job = await layout();
    await key('k', {}, 'body');
    await sleep(300);
    await settle(200);
    const next = await layout();
    const openJob = (await smoke()).schedOpen;
    await key('Escape', {}, 'body');
    const out = await layout();
    check('114 em Agendados: o botão amplia, ↑/k abre o outro ainda ampliado e Esc volta', job.wide && !job.listShown && job.button.pressed === 'true' && next.wide && !!openJob && openJob.id === 'd' && !out.wide && out.listShown, { job, next, openJob, out });
    await key('t', {}, 'body');
    const byT = await layout();
    store.jobs = [];
    send('scheduled', store.summary());
    await sleep(600);
    await settle(200);
    const gone = await layout();
    check('114 Agendados: T amplia; o aberto que saiu traz a lista de volta', byT.wide && !gone.wide && gone.listShown, { byT: byT.wide, wide: gone.wide, list: gone.listShown });
  } finally {
    win.setSize(w0, h0);
    await sleep(300);
  }
}

async function scenario115() {
  console.log('== 115. a barra do leitor cabe no leitor mínimo (360 px), com todos os botões');
  const [w0, h0] = win.getSize();
  try {
    const out = [];
    for (const [w, conversations] of [[901, false], [1200, false], [1200, true]]) {
      win.setContentSize(w, 700);
      const m = widthModel({ conversations, paneWidths: { folders: 320, list: 640 } });
      if (conversations) threadOn(m, 'INBOX', [10, 8], 'ta');
      await fresh(m);
      await realClick(10);
      await settle();
      const v = await layout();
      const cut = await js(`(() => { const b = document.getElementById('reader-actions'); const r = b.getBoundingClientRect(); return Array.from(b.querySelectorAll('.tool')).filter((n) => { const x = n.getBoundingClientRect(); return x.width > 0 && (x.right > r.right + 0.5 || x.width < 24); }).length; })()`);
      out.push({ w, conversations, folders: v.folders, list: v.list, reader: v.reader, fits: v.barFits, cut });
    }
    check('115 pastas e lista no máximo: o leitor fica com 360 ou mais e nenhum botão é cortado', out.every((o) => o.reader >= 360 && o.fits && o.cut === 0) && out[0].list === 901 - 320 - 360 && out[0].folders === 320, out);
    // Todas as larguras do leitor, de 360 a 1500, em cada barra: os nomes só aparecem onde cabem
    const measure = () => js(`(() => { const b = document.getElementById('reader-actions'); const r = b.getBoundingClientRect(); return { w: Math.round(r.width), over: b.scrollWidth - b.clientWidth, lbl: Array.from(b.querySelectorAll('.lbl')).filter((n) => n.getClientRects().length).length }; })()`);
    const batch = () => widthModel({ data: { INBOX: { uids: range(1, 10) }, Archive: { uids: [] }, Trash: { uids: range(1, 5) }, Spam: { uids: range(1, 5) }, Big: { uids: [] } } });
    const inFolder = (folder) => async () => {
      await fresh(batch());
      await js(`setFolder(${JSON.stringify(folder)}); true`);
      await settle(200);
      await realClick(folder === 'INBOX' ? 10 : 5);
      await settle(200);
    };
    const jobIn = (state) => async () => {
      await fresh(schedModel(schedFake([{ id: 'a', state, sendAt: Date.now() + 3600 * 1000, message: { to: [{ name: 'Ana', address: 'ana@exemplo.test' }], cc: [], bcc: [], subject: 'P', text: 'x' } }])));
      await click('#folders .sched-row .folder');
      await settle(200);
      await click('#list .msg[data-job="a"]');
      await settle(200);
    };
    const bars = {
      mensagem: inFolder('INBOX'),
      lixeira: inFolder('Trash'),
      spam: inFolder('Spam'),
      conversa: async () => { const m = widthModel({ conversations: true }); threadOn(m, 'INBOX', [10, 8], 'ta'); await fresh(m); await realClick(10); await settle(); },
      selecao: async () => { await inFolder('Trash')(); await key('x', {}, 'body'); await settle(200); },
      agendado: jobIn('scheduled'),
      incerto: jobIn('uncertain'),
    };
    const sweep = {};
    for (const [name, open] of Object.entries(bars)) {
      win.setContentSize(1500, 700);
      await open();
      const seen = [];
      // --list-w por cima do limite (só no teste) para passar pelas larguras de 360 a ~1070; as maiores, sem lista
      for (let r = 360; r <= 1068; r += 12) {
        await js(`document.getElementById('list-pane').style.width = '${1500 - 212 - r}px'; true`);
        seen.push(await measure());
      }
      await js(`document.getElementById('list-pane').style.display = 'none'; document.getElementById('folders-pane').style.display = 'none'; true`);
      for (let w = 1500; w >= 1060; w -= 40) {
        win.setContentSize(w, 700);
        await sleep(30);
        seen.push(await measure());
      }
      sweep[name] = { min: Math.min(...seen.map((x) => x.w)), max: Math.max(...seen.map((x) => x.w)), over: seen.filter((x) => x.over > 0), labels: Math.max(...seen.map((x) => x.lbl)) };
    }
    check('115 de 360 a 1500 px, nenhuma barra do leitor passa da largura (mensagem, Lixeira, Spam, conversa, seleção, agendado e incerto), e com espaço os nomes aparecem', Object.values(sweep).every((x) => x.min <= 361 && x.max >= 1490 && x.over.length === 0 && x.labels >= 3), sweep);
  } finally {
    win.setSize(w0, h0);
    await sleep(300);
  }
}

/** Tecla pelo sendInputEvent: passa pelo main (before-input-event) e chega à página. */
async function pressKey(keyCode, modifiers = []) {
  win.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
  win.webContents.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
  await sleep(150);
}
/** Entrada pelo CDP, sem esperar para sempre: trocar o iframe no meio deixa o comando sem resposta. */
const cdpInput = (method, params) => Promise.race([win.webContents.debugger.sendCommand(method, params).catch(() => {}), sleep(400)]);
/** Clique de mouse no texto do e-mail (CDP, com emulação de foco): o foco vai para o iframe. */
async function focusBody() {
  // Logo depois de o corpo aparecer (o iframe ainda muda de processo) o clique marca o iframe como ativo na página, mas
  // as teclas continuam indo para ela: clica de novo até o quadro com o foco ser mesmo o do corpo
  for (let i = 0; i < 20; i++) {
    const p = await js(`(() => { const f = document.getElementById('body-frame'); if (!f) return null; const r = f.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + Math.min(r.height, 200) / 2) }; })()`);
    if (p) for (const type of ['mousePressed', 'mouseReleased']) await cdpInput('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', clickCount: 1 });
    await sleep(100);
    if (inBodyFrame() && (await js(`(document.activeElement || {}).id === 'body-frame'`))) return true;
  }
  return false;
}
const inBodyFrame = () => !!win.webContents.focusedFrame && win.webContents.focusedFrame !== win.webContents.mainFrame;
/**
 * Tecla com o foco no texto, como a do teclado: vai para o iframe (CDP; a página não a vê) e o main a vê antes. O CDP não
 * passa pelo before-input-event e o sendInputEvent entrega também à página: por isso o aviso ao main é emitido aqui (a
 * ligação de verdade é conferida no smoke do contêiner, com o xdotool: paneBodyKeys).
 */
async function pressInBody(key, input = {}) {
  await cdpInput('Input.dispatchKeyEvent', { type: 'keyDown', key, code: key.length === 1 ? `Key${key.toUpperCase()}` : key, windowsVirtualKeyCode: { Escape: 27, Delete: 46 }[key] || key.toUpperCase().charCodeAt(0) });
  win.webContents.emit('before-input-event', { preventDefault() {} }, { type: 'keyDown', key, shift: false, control: false, alt: false, meta: false, isAutoRepeat: false, isComposing: false, ...input });
  await sleep(150);
}

async function scenario116() {
  console.log('== 116. leitura ampliada: teclado depois de clicar no texto, aviso agrupado, filtro repetido e janela que estreita com erro');
  const [w0, h0] = win.getSize();
  win.setContentSize(1200, 700);
  try {
    let m = widthModel({ data: { INBOX: { uids: range(1, 40) }, Archive: { uids: [] }, Trash: { uids: [] }, Spam: { uids: [] }, Big: { uids: [] } } });
    // Um link enganoso no corpo (o "Link suspeito" abaixo)
    m.handlers.open = (p) => ({ ok: true, value: { ...summary(p.uid), folder: 'INBOX', text: null, html: '<p>Texto do e-mail.</p><p>Outra linha.</p><p><a href="https://golpe.example.net/x">https://www.banco.example.com</a></p>', attachments: [], messageId: `<m${p.uid}@exemplo.test>`, references: [], keywords: [] } });
    await fresh(m);
    win.webContents.debugger.attach('1.3'); // só com a página carregada: sem ela, os comandos ficam sem resposta
    await cdpInput('Emulation.setFocusEmulationEnabled', { enabled: true });
    await realClick(40);
    await settle(200);
    // Com o foco no corpo a página não recebe a tecla: ela vem do main
    const inBody = await focusBody();
    await js(`window.__keys = 0; document.addEventListener('keydown', (e) => { if (e.isTrusted) window.__keys++; }, true); true`);
    await pressInBody('t');
    const on = await layout();
    await focusBody();
    const kept = {};
    for (const mod of ['shift', 'meta', 'control', 'alt', 'isAutoRepeat', 'isComposing']) {
      await pressInBody('t', { [mod]: true });
      kept[mod] = (await layout()).wide;
    }
    await pressInBody('j');
    await sleep(300);
    await settle(200);
    const next = await layout();
    await focusBody();
    await pressInBody('K'); // Caps Lock
    await sleep(300);
    await settle(200);
    const prev = await layout();
    await focusBody();
    await pressInBody('e');
    await pressInBody('Delete');
    const still = await layout();
    await pressInBody('Escape');
    const off = await layout();
    const trusted = await js('window.__keys');
    check('116 foco no texto do e-mail: T amplia, J e K passam para a seguinte e a anterior, Esc volta (a página não vê essas teclas)', inBody && trusted === 0 && on.wide && Object.values(kept).every(Boolean) && next.wide && next.open === 39 && prev.open === 40 && !off.wide && off.listShown && off.open === 40, { inBody, trusted, on: on.wide, kept, next: next.open, prev: prev.open, off: off.wide });
    check('116 ... e só essas: E e Delete no texto não mexem na mensagem', still.open === 40 && callsOf('move').length === 0, { open: still.open, moves: callsOf('move').length });
    // Com o foco na página a tecla age uma vez só (o aviso do main é ignorado)
    await js('document.activeElement && document.activeElement.blur(); true');
    await pressKey('T');
    const once = await layout();
    const seen = await js('window.__keys');
    await pressKey('Escape');
    const onceOff = await layout();
    check('116 foco na página: a tecla vale uma vez só', seen >= 1 && once.wide && !onceOff.wide, { seen, once: once.wide, off: onceOff.wide });
    // Num campo ou com um modal, a tecla do main não faz nada
    await js(`document.getElementById('search').focus(); true`);
    send('body-key', { key: 't' });
    await sleep(100);
    const field = await layout();
    await focusBody();
    for (const bad of [null, {}, { key: 'e' }, { key: 'Delete' }, { key: 7 }]) send('body-key', bad);
    await sleep(100);
    check('116 body-key com o foco num campo, ou de outra tecla: nada', !field.wide && !(await layout()).wide && callsOf('move').length === 0);
    // Esc no meio do arrasto com o foco no texto: desiste (a tecla vai para onde o foco está), e o foco volta ao texto
    const again = await focusBody();
    const d = await dragSplit('split-list', 60, { up: false });
    const mid = await layout();
    await pressInBody('Escape');
    const undone = await layout();
    await d.release();
    const focusAfter = await js(`(document.activeElement || {}).id === 'body-frame'`);
    await dragSplit('split-list', 0);
    const focusClick = await js(`(document.activeElement || {}).id === 'body-frame'`);
    check('116 arrastar com o foco no texto e Esc: a largura volta, nada é gravado e o foco volta ao texto (também num clique na divisória)', again && focusAfter && focusClick && mid.list === 444 && undone.list === 384 && undone.dragging === null && m.widthCalls.length === 0, { again, focusAfter, focusClick, mid: mid.list, undone: undone.list, sent: widthsSent(m) });
    // Um Esc só fecha o modal aberto a partir do texto, mesmo com a página ocupada (o foco volta ao corpo ao fechar)
    const twice = {};
    for (const block of [0, 60]) {
      await focusBody();
      if (!(await layout()).wide) await pressInBody('t');
      await focusBody();
      send('link', { url: 'https://golpe.example.net/x' });
      await sleep(150);
      const modal = await js('!!state.modal');
      if (block) js(`setTimeout(() => { const end = performance.now() + ${block}; while (performance.now() < end); }, 0); true`).catch(() => {});
      await pressKey('Escape');
      await sleep(200);
      const after = await layout();
      twice[block] = { modal, closed: await js('!state.modal'), wide: after.wide, open: after.open };
    }
    check('116 Esc num modal aberto a partir do texto: fecha só o modal (também com a página ocupada)', Object.values(twice).every((x) => x.modal && x.closed && x.wide && x.open === 40), twice);
    await focusBody();
    await pressInBody('Escape');
    // "N e-mails novos" (aviso agrupado, sem uid) com a Entrada já aberta: a lista aparece, com as novas
    await js('document.activeElement && document.activeElement.blur(); true');
    await key('t', {}, 'body');
    const before = (await layout()).wide;
    m.data.INBOX.uids.push(41, 42, 43, 44);
    const asked = calls.length;
    send('open', { folder: 'INBOX', uid: null });
    await waitUntil(() => callsOf('list', asked).length >= 1);
    await settle();
    let v = await layout();
    const first = await js(`Number(document.querySelector('#list .msg[data-uid]').dataset.uid)`);
    check('116 clicar no aviso "N e-mails novos" na ampliada: a lista aparece com as novas', before && !v.wide && v.listShown && first === 44, { before, wide: v.wide, first });
    // "Ver mensagens com Fulano" com esse filtro já ligado: nada muda na busca, mas a lista aparece
    m.searchData = { uids: range(1, 6) };
    await click('#reader .meta-filter');
    await settle();
    await key('t', {}, 'body');
    const w = (await layout()).wide;
    const mark = calls.length;
    await click('#reader .meta-filter');
    await sleep(200);
    v = await layout();
    check('116 o mesmo filtro de contato de novo na ampliada: a lista aparece, sem outra busca', w && !v.wide && v.listShown && callsOf('search', mark).length === 0, { w, v: v.wide });
    // Estreita para a coluna única, uma mensagem que não abre, alarga: o botão está lá
    for (const collapsed of [false, true]) {
      m = widthModel({ foldersCollapsed: collapsed });
      m.handlers.open = (p) => (p.uid === 9 ? { ok: false, error: { code: 'offline', message: 'Sem conexão com o servidor de e-mail.' } } : { ok: true, value: { ...summary(p.uid), folder: 'INBOX', text: 'Olá', html: null, attachments: [], messageId: `<m${p.uid}@exemplo.test>`, references: [], keywords: [] } });
      await fresh(m);
      await realClick(10);
      await settle(200);
      await key('t', {}, 'body');
      win.setContentSize(700, 700);
      await sleep(400);
      await key('j', {}, 'body');
      await sleep(300);
      await settle(200);
      win.setContentSize(1200, 700);
      await sleep(400);
      const wideErr = await layout();
      const has = !!wideErr.button && wideErr.button.shown;
      if (has) await click('#reader-actions .tool.wide');
      await sleep(100);
      const list = await layout();
      check(`116 janela estreita, mensagem que não abre, janela larga de novo (${collapsed ? 'recolhido' : 'ao lado'}): o botão para voltar está lá`, wideErr.wide && has && !list.wide && list.listShown, { wide: wideErr.wide, button: wideErr.button, back: list.wide });
    }
  } finally {
    if (win.webContents.debugger.isAttached()) win.webContents.debugger.detach();
    win.setSize(w0, h0);
    await sleep(300);
  }
}

async function scenario117() {
  console.log('== 117. nas larguras mínimas: cabeçalhos, chips e nomes das pastas; a guardada maior que a tela; recolher sem pulo');
  const [w0, h0] = win.getSize();
  win.setContentSize(1200, 700);
  /** Botões do cabeçalho e dos filtros que não dá para clicar no meio, ou que passam da lista. */
  const reach = () => js(`(() => {
    const pane = document.getElementById('list-pane').getBoundingClientRect();
    const bad = [];
    for (const n of document.querySelectorAll('#list-head button, #filter-bar button')) {
      if (n.hidden || !n.getClientRects().length) continue;
      const r = n.getBoundingClientRect();
      const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      if (r.right > pane.right + 0.5 || !(at && n.contains(at))) bad.push((n.getAttribute('aria-label') || n.textContent).slice(0, 40) + ' ' + Math.round(r.right - pane.right));
    }
    const bar = document.getElementById('filter-bar');
    if (bar.scrollWidth > bar.clientWidth) bad.push('a barra de filtros rola ' + (bar.scrollWidth - bar.clientWidth));
    const h = document.querySelector('#list-head h2').getBoundingClientRect();
    return { bad, title: Math.round(h.width), list: Math.round(pane.width) };
  })()`);
  try {
    const long = { address: 'maria.aparecida.dos.santos@exemplo-comercial.test', name: 'Maria Aparecida dos Santos' };
    const out = {};
    for (const list of [220, 230, 256, 300]) {
      const m = widthModel({ paneWidths: { folders: null, list }, data: { INBOX: { uids: range(1, 10) }, Archive: { uids: [] }, Trash: { uids: range(1, 5) }, Spam: { uids: [] }, Big: { uids: [] } } });
      m.searchData = { uids: range(1, 6) };
      await fresh(m);
      out[`${list} entrada`] = await reach();
      await js(`setFolder('Trash'); true`);
      await settle(200);
      out[`${list} lixeira`] = await reach();
      await js(`setFolder('INBOX'); runSearch('proposta'); true`);
      await settle(200);
      out[`${list} busca`] = await reach();
      await js(`setFilters({ contact: ${JSON.stringify(long)}, unseen: true }); true`);
      await settle(200);
      out[`${list} filtros`] = await reach();
    }
    check('117 lista de 220 a 300: todo botão do cabeçalho e dos filtros cabe e dá para clicar, e o título aparece (Entrada, Lixeira, busca, contato comprido)', Object.values(out).every((o) => o.bad.length === 0 && o.title >= 30), out);
    // Pastas no mínimo com contadores grandes e subpastas
    const folders = [
      ...BATCH_FOLDERS.map((f) => (f.special === 'inbox' ? { ...f, unseen: 1234 } : { ...f })),
      { path: 'Clientes', name: 'Clientes', special: null, level: 0, unseen: 5, total: 9, noselect: false, delimiter: '/', parent: null },
      { path: 'Clientes/Janeiro', name: 'Janeiro', special: null, level: 1, unseen: 22, total: 30, noselect: false, delimiter: '/', parent: 'Clientes' },
      { path: 'Clientes/Janeiro/Pagos', name: 'Pagos', special: null, level: 2, unseen: 14, total: 30, noselect: false, delimiter: '/', parent: 'Clientes/Janeiro' },
    ];
    const f = widthModel({ folders, paneWidths: { folders: 160, list: null } });
    await fresh(f);
    const names = await js(`(() => { const o = {}; for (const b of document.querySelectorAll('#folders .folder[data-path]')) o[b.dataset.path] = Math.round(b.querySelector('.name').getBoundingClientRect().width); const p = document.getElementById('folders-pane'); return { o, over: p.scrollWidth - p.clientWidth }; })()`);
    check('117 pastas em 160 com 1.234 não lidas e subpastas: nenhum nome some e nada passa do painel', names.o.INBOX >= 38 && names.o.Clientes >= 38 && names.o['Clientes/Janeiro'] >= 25 && names.o['Clientes/Janeiro/Pagos'] >= 14 && names.over <= 0, names);
    const busy = await js(`(() => {
      setFolderBusy('Trash', 'Esvaziando…');
      setFolderBusy('Clientes/Janeiro', 'Apagando…');
      const out = {};
      for (const path of ['Trash', 'Clientes/Janeiro']) {
        const b = document.querySelector('#folders .folder[data-path="' + path + '"]');
        out[path] = { name: Math.round(b.querySelector('.name').getBoundingClientRect().width), over: Math.round(b.querySelector('.count').getBoundingClientRect().right - b.getBoundingClientRect().right) };
      }
      return out;
    })()`);
    check('117 pastas em 160 com "Esvaziando…" e "Apagando…": o nome continua à vista e nada passa do botão', Object.values(busy).every((b) => b.name >= 30 && b.over <= 0), busy);
    // A guardada maior do que cabe não é trocada por um gesto que não muda nada na tela
    const kept = {};
    for (const [name, widths] of [['guardada', { folders: null, list: 640 }], ['padrao', { folders: 320, list: null }]]) {
      win.setContentSize(name === 'guardada' ? 1000 : 910, 700);
      await sleep(300);
      const m = widthModel({ paneWidths: widths });
      await fresh(m);
      const small = (await layout()).list;
      await js(`document.getElementById('split-list').focus(); true`);
      await key('ArrowRight', {}, '#split-list');
      await key('End', {}, '#split-list');
      await dragSplit('split-list', 12);
      await sleep(600);
      win.setContentSize(1400, 700);
      await sleep(400);
      kept[name] = { small, sent: m.widthCalls, big: (await layout()).list };
    }
    check('117 no limite da janela, → e arrastar para a direita não trocam a medida guardada (nem o padrão)', kept.guardada.small === 428 && kept.guardada.sent.length === 0 && kept.guardada.big === 640 && kept.padrao.small === 230 && kept.padrao.sent.length === 0 && kept.padrao.big === 400, kept);
    // Com zoom (ou tela a 125%) a largura é quebrada: → e arrastar no limite também não trocam a guardada; ← ainda muda
    const zoomed = {};
    try {
      for (const [level, width] of [[0.5, 1000], [1, 1064], [1, 1089]]) {
        win.setContentSize(width, 700);
        const m = widthModel({ paneWidths: { folders: null, list: 640 } });
        await fresh(m);
        win.webContents.setZoomLevel(level);
        await sleep(400);
        const real = await js(`document.getElementById('list-pane').getBoundingClientRect().width`);
        await js(`document.getElementById('split-list').focus(); true`);
        await key('ArrowRight', {}, '#split-list');
        await key('End', {}, '#split-list');
        const d = await dragSplit('split-list', 12, { up: false, zoom: 1.2 ** level });
        const held = (await layout()).dragging; // o arrasto pegou mesmo a divisória
        await d.release();
        await sleep(500);
        const none = m.widthCalls.length;
        const aria = await js(`(() => { syncSplits(); const n = document.getElementById('split-list'); return Number(n.getAttribute('aria-valuenow')) <= Number(n.getAttribute('aria-valuemax')); })()`);
        await key('ArrowLeft', {}, '#split-list');
        await sleep(600);
        zoomed[`${level} em ${width}`] = { real, held, none, aria, left: m.widthCalls.length, limited: real < 640 };
      }
    } finally {
      win.webContents.setZoomLevel(0);
      await sleep(200);
    }
    check('117 no limite com zoom: →, End e arrastar não trocam a medida guardada, ← muda', Object.values(zoomed).every((z) => z.limited && z.held === 'list' && z.none === 0 && z.aria && z.left === 1) && Object.values(zoomed).some((z) => z.real % 1 >= 0.5), zoomed);
    // Recolher e mostrar as pastas com a lista limitada pela janela: o leitor nunca fica menor do que era nem a lista pula
    win.setContentSize(1000, 700);
    await sleep(300);
    const m = widthModel({ paneWidths: { folders: null, list: 640 } });
    await fresh(m);
    const frames = (on) => js(`(() => {
      const w = () => ({ list: Math.round(document.getElementById('list-pane').getBoundingClientRect().right), reader: Math.round(document.getElementById('reader').getBoundingClientRect().width) });
      const at = [w()];
      setPaneClass(${on}, { animate: true });
      const runs = document.getAnimations().filter((a) => a.effect && a.effect.target && ['folders-pane', 'list-pane'].includes(a.effect.target.id));
      for (const a of runs) a.pause();
      for (const t of [0, 35, 70, 105, 139]) { for (const a of runs) a.currentTime = t; at.push(w()); }
      for (const a of runs) a.play();
      return { n: runs.length, at };
    })()`);
    const closing = await frames(true);
    await sleep(500);
    await js('state.foldersCollapsed = true; true');
    const opening = await frames(false);
    await sleep(500);
    check('117 recolher e mostrar as pastas com a lista no limite: o leitor fica sempre com 360 ou mais e a borda da lista não pula', closing.n >= 2 && opening.n >= 2 && [...closing.at, ...opening.at].every((x) => x.reader >= 358) && [...closing.at, ...opening.at].every((x) => Math.abs(x.list - 640) <= 3), { closing, opening });
  } finally {
    win.setSize(w0, h0);
    await sleep(300);
  }
}

// ---------- 118–120. (1.9) arrastar arquivos do computador para a tela ----------
const DROP_DIR = path.join(PROFILE, 'arrastar');
const dropFile = (name, bytes = 10) => {
  fs.mkdirSync(DROP_DIR, { recursive: true });
  const file = path.join(DROP_DIR, name);
  if (!fs.existsSync(file)) fs.writeFileSync(file, Buffer.alloc(bytes, 1));
  return file;
};
const dropFolder = (name) => {
  const dir = path.join(DROP_DIR, name);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
};
/** Um passo do arrasto do sistema (CDP). Sobre o iframe do corpo o comando fica sem resposta: não espera para sempre. */
const drag = (type, x, y, { files = [], items = [], mask = 1 } = {}) =>
  Promise.race([win.webContents.debugger.sendCommand('Input.dispatchDragEvent', { type, x, y, data: { items, files, dragOperationsMask: mask } }).catch((e) => String(e)), sleep(700)]);
async function dragTo(x, y, data) {
  await drag('dragEnter', x, y, data);
  await drag('dragOver', x + 1, y + 1, data); // a área acabou de aparecer: este ainda é o "entrou" nela
  await drag('dragOver', x + 2, y + 1, data);
  await sleep(60);
}
/**
 * O arrasto saiu da tela (ou a pessoa desistiu). O dragCancel do CDP só encerra o arrasto na origem; o sistema de
 * verdade manda também o DragTargetDragLeave, que no Blink vira um dragleave sem relatedTarget no alvo atual (a saída de
 * verdade é conferida no contêiner, com um arrasto do X11: dropLeave).
 */
async function dragOut(x, y, data) {
  await drag('dragCancel', x, y, data);
  await js(`(document.elementFromPoint(${x}, ${y}) || document.body).dispatchEvent(new DragEvent('dragleave', { bubbles: true, relatedTarget: null })); true`);
  await sleep(60);
}
async function dropAt(x, y, data) {
  await dragTo(x, y, data);
  const before = await dropState();
  await drag('drop', x + 1, y + 1, data);
  await sleep(150);
  return before;
}
/** O que a pessoa vê: a área de soltar (texto, modo, moldura), o editor e os anexos dele, os avisos e o foco. */
const dropState = () => js(`(() => {
  const z = document.getElementById('drop-zone');
  const r = (n) => { const b = n.getBoundingClientRect(); return [Math.round(b.left), Math.round(b.top), Math.round(b.right), Math.round(b.bottom)]; };
  const c = document.getElementById('compose');
  const note = z.querySelector('.drop-note');
  return {
    zone: z.hidden ? null : { mode: z.dataset.mode, title: z.querySelector('b').textContent, note: note.hidden ? '' : note.textContent, frame: r(z.querySelector('.drop-frame')), full: r(z), hits: document.elementFromPoint(innerWidth / 2, innerHeight / 2) === z },
    away: document.body.classList.contains('pointer-away'),
    open: !c.hidden, min: c.classList.contains('min'), compose: r(c), mode: state.compose ? state.compose.mode || null : null,
    files: state.compose ? state.compose.attachments.map((a) => a.name) : null,
    chips: Array.from(document.querySelectorAll('#compose-files .file, #compose-files [data-token], #compose-files > *')).map((n) => n.textContent).join('|'),
    toasts: Array.from(document.querySelectorAll('#toasts .toast:not(.leaving)')).map((n) => n.textContent),
    menu: !!state.menu, modal: !!state.modal, active: (document.activeElement || {}).id || (document.activeElement || {}).name || 'body',
  };
})()`);
const dropsOf = () => ipc.filter((x) => x.channel === 'drop-files').map((x) => x.value);
const noToasts = () => js(`document.getElementById('toasts').replaceChildren(); true`);
/** Mensagem com HTML aberta: o corpo num iframe, em outro processo. */
async function withBody(m) {
  m.handlers.open = (p) => ({ ok: true, value: { ...summary(p.uid), folder: 'INBOX', text: null, html: `<p>Texto do e-mail.</p>${'<p>Outra linha.</p>'.repeat(60)}`, attachments: [], messageId: `<m${p.uid}@exemplo.test>`, references: [], keywords: [] } });
  await fresh(m);
  win.webContents.debugger.attach('1.3'); // só com a página carregada: sem ela, os comandos ficam sem resposta
  await realClick(10);
  await settle(200);
  await waitUntil(() => js(`!!document.getElementById('body-frame')`));
  return js(`(() => { const r = document.getElementById('body-frame').getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + Math.min(r.height, 300) / 2) }; })()`);
}
const newDraft = async (subject = 'Rascunho') => {
  await js(`openCompose({ mode: 'new' }).then(() => true)`);
  await sleep(150);
  await setValue('#c-subject', subject);
};
async function withDrag(fn) {
  const [w0, h0] = win.getSize();
  win.setContentSize(1200, 700);
  try {
    await fn();
  } finally {
    if (win.webContents.debugger.isAttached()) win.webContents.debugger.detach();
    win.setSize(w0, h0);
    await sleep(300);
  }
}

async function scenario118() {
  console.log('== 118. arrastar arquivos com o editor aberto: anexa onde quer que se solte; minimizado, enviando, com diálogo e agendado');
  await withDrag(async () => {
    const m = widthModel();
    const body = await withBody(m);
    const pdf = { files: [dropFile('relatório.pdf')] };
    const three = { files: [dropFile('a.txt'), dropFile('b.txt'), dropFile('c.txt')] };
    await newDraft();
    // Em cima do editor
    const over = await js(`(() => { const r = document.getElementById('compose').getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`);
    await dragTo(over.x, over.y, pdf);
    const shown = await dropState();
    check('118 a área aparece em cima do editor: "Solte para anexar"', !!shown.zone && shown.zone.mode === 'attach' && shown.zone.title === 'Solte para anexar' && shown.zone.note === '' && shown.zone.frame.join() === shown.compose.join() && shown.zone.full.join() === '0,0,1200,700' && shown.zone.hits, shown.zone);
    await drag('drop', over.x, over.y, pdf);
    await waitUntil(async () => (await dropState()).files.length === 1);
    let s = await dropState();
    check('118 soltar: o anexo entra, a área some, o rascunho fica', s.files.join() === 'relatório.pdf' && /relatório\.pdf/.test(s.chips) && !s.zone && s.open && (await js(`document.querySelector('#c-subject').value`)) === 'Rascunho' && s.toasts.length === 0, s);
    const first = dropsOf()[0];
    check('118 o main recebe o caminho e não precisa trazer a janela (o editor já estava aberto)', first.list.length === 1 && first.list[0].path === pdf.files[0] && first.opts.focus === false && first.opts.extra === 0, first);
    // Em cima da lista e do texto do e-mail: também anexa
    const onList = await dropAt(400, 300, three);
    await waitUntil(async () => (await dropState()).files.length === 4);
    const onBody = await dropAt(body.x, body.y, { files: [dropFile('foto.png')] });
    await waitUntil(async () => (await dropState()).files.length === 5);
    s = await dropState();
    check('118 soltar em cima da lista ou do texto do e-mail aberto também anexa', s.files.join() === 'relatório.pdf,a.txt,b.txt,c.txt,foto.png' && onList.zone.note === '3 arquivos nesta mensagem' && !!onBody.zone, { files: s.files, note: onList.zone && onList.zone.note });
    await dropAt(400, 300, pdf);
    await sleep(200);
    s = await dropState();
    check('118 o mesmo arquivo de novo (mesmo token) não repete', s.files.length === 5, s.files);
    // Minimizado: volta com o anexo; a moldura ocupa a tela toda
    await click('#compose-min');
    await sleep(150);
    const min = await dropAt(400, 300, { files: [dropFile('d.txt')] });
    await waitUntil(async () => (await dropState()).files.length === 6);
    s = await dropState();
    check('118 minimizado: diz que vai na mensagem que você está escrevendo e o editor volta com o anexo', min.min && min.zone.note === 'Vai na mensagem que você está escrevendo.' && min.zone.frame.join() === '10,10,1190,690' && !s.min && s.files.length === 6, { zone: min.zone, min: s.min });
    // Menu aberto: fecha ao arrastar
    await click('#compose-templates');
    await waitUntil(async () => (await dropState()).menu, 3000);
    const menuBefore = (await dropState()).menu;
    await dragTo(400, 300, pdf);
    const menuAfter = await dropState();
    await dragOut(400, 300, pdf);
    check('118 menu aberto fecha quando o arrasto chega', menuBefore && !menuAfter.menu && !!menuAfter.zone, { menuBefore, after: menuAfter.menu });
    // Com um diálogo: nada
    await js(`confirmModal({ title: 'Teste', text: 'x', okLabel: 'Ok' }); true`);
    await sleep(150);
    const calls0 = dropsOf().length;
    const modal = await dropAt(400, 300, pdf);
    s = await dropState();
    check('118 com um diálogo aberto não aceita (nem área, nem anexo)', modal.modal && !modal.zone && dropsOf().length === calls0 && s.files.length === 6, { modal: modal.modal, zone: modal.zone });
    await key('Escape');
    await sleep(150);
    // Muitos: só até 50, com aviso
    await noToasts();
    const many = { files: range(1, 46).map((n) => dropFile(`m${n}.txt`)) };
    await dropAt(400, 300, many);
    await waitUntil(async () => (await dropState()).files.length >= 50);
    s = await dropState();
    const end = await js(`(() => { const b = document.getElementById('compose-files'); return { bottom: b.scrollHeight - b.scrollTop - b.clientHeight <= 1, scrolls: b.scrollHeight > b.clientHeight }; })()`);
    check('118 mais de 50: entram os que cabem, com o aviso, e a lista mostra os últimos', s.files.length === 50 && s.toasts.join() === 'No máximo 50 anexos por mensagem: 2 ficaram de fora.' && end.bottom && end.scrolls, { n: s.files.length, toasts: s.toasts, end });
    // Fechada (ou trocada) enquanto o arquivo é lido: não entra em lugar nenhum
    await js(`(() => { state.compose = null; document.getElementById('compose').hidden = true; return true; })()`);
    await newDraft('Primeira');
    await noToasts();
    m.dropDelay = 600;
    await dragTo(400, 300, pdf);
    await drag('drop', 400, 300, pdf);
    await js(`(() => { state.compose = null; document.getElementById('compose').hidden = true; return true; })()`);
    await newDraft('Segunda');
    await sleep(900);
    m.dropDelay = 0;
    s = await dropState();
    check('118 mensagem trocada durante a leitura: o arquivo não entra na outra e há aviso', s.files.length === 0 && s.toasts.join() === 'O arquivo não foi anexado: a mensagem foi enviada ou fechada antes.', { files: s.files, toasts: s.toasts });
    // Fechada sem abrir outra: idem, e o editor não reabre sozinho
    await noToasts();
    m.dropDelay = 600;
    await dragTo(400, 300, pdf);
    await drag('drop', 400, 300, pdf);
    await js(`(() => { state.compose = null; document.getElementById('compose').hidden = true; return true; })()`);
    await sleep(900);
    s = await dropState();
    check('118 mensagem fechada durante a leitura: nada abre, e há aviso', !s.open && s.toasts.join() === 'O arquivo não foi anexado: a mensagem foi enviada ou fechada antes.', { open: s.open, toasts: s.toasts });
    // Enviar durante a leitura: o arquivo não entra na que já está saindo
    let release = null;
    m.handlers.send = () => new Promise((resolve) => { release = () => resolve({ ok: true, value: { messageId: '<x@exemplo.test>', savedToSent: null, sentSaved: false, signature: 'none' } }); });
    await newDraft('Terceira');
    await noToasts();
    await setValue('#c-to', 'ana@exemplo.test');
    await setValue('#c-body', 'Olá');
    await dragTo(400, 300, pdf);
    await drag('drop', 400, 300, pdf);
    await click('#compose-send');
    await waitUntil(() => js('!!(state.compose && state.compose.sending)'), 3000);
    await sleep(900);
    m.dropDelay = 0;
    s = await dropState();
    check('118 enviada durante a leitura: o arquivo não entra na que já está saindo, e há aviso', s.open && s.files.length === 0 && s.toasts.join() === 'O arquivo não foi anexado: a mensagem foi enviada ou fechada antes.', { open: s.open, files: s.files, toasts: s.toasts });
    if (release) release();
    await waitUntil(async () => !(await dropState()).open, 4000);
    // Enviando: não aceita
    await newDraft('Quarta');
    await noToasts();
    release = null;
    await setValue('#c-to', 'ana@exemplo.test');
    await setValue('#c-body', 'Olá');
    await click('#compose-send');
    await waitUntil(() => js('!!(state.compose && state.compose.sending)'), 3000);
    await js(`window.__fx118 = null; window.addEventListener('dragover', (e) => { window.__fx118 = e.dataTransfer.dropEffect; }); true`);
    const n0 = dropsOf().length;
    const sending = await dropAt(400, 300, pdf);
    s = await dropState();
    check('118 enviando: a área diz para esperar e nada é anexado', !!sending.zone && sending.zone.mode === 'sending' && sending.zone.title === 'Aguarde o envio terminar' && dropsOf().length === n0 && s.files.length === 0 && !s.zone, sending.zone);
    const fxSending = await js('window.__fx118');
    if (release) release();
    await waitUntil(async () => !(await dropState()).open, 4000);
    await js(`window.__fx118 = null; confirmModal({ title: 'Pergunta', text: 'x', okLabel: 'Sim' }); true`);
    await dropAt(400, 300, pdf);
    const fxModal = await js('window.__fx118');
    await js('closeModal(false); window.__fx118 = null; true');
    await dropAt(400, 300, pdf);
    const fxFree = await js('window.__fx118');
    await waitUntil(async () => (await dropState()).open, 3000);
    await js(`(() => { state.compose = null; document.getElementById('compose').hidden = true; return true; })()`);
    check('118 o sistema recebe "não aceita" enviando ou com um diálogo aberto, e "copiar" sem eles', fxSending === 'none' && fxModal === 'none' && fxFree === 'copy', { fxSending, fxModal, fxFree });
  });
}

async function scenario119() {
  console.log('== 119. arrastar arquivos sem editor: abre a mensagem nova com eles; pastas, sem leitura, grandes, desistir e o que não conta');
  await withDrag(async () => {
    const m = widthModel();
    const body = await withBody(m);
    const pdf = { files: [dropFile('relatório.pdf', 2048)] };
    const reset = async () => {
      await js(`(() => { state.compose = null; document.getElementById('compose').hidden = true; document.getElementById('compose').classList.remove('min'); document.activeElement && document.activeElement.blur(); return true; })()`);
      await noToasts();
      ipc.length = 0;
    };
    // Direto no texto do e-mail (o ponteiro ainda não esteve na tela depois da carga)
    await js(`setPointerAway(true); true`);
    const before = await dropAt(body.x, body.y, pdf);
    await waitUntil(async () => (await dropState()).open);
    await sleep(150);
    let s = await dropState();
    check('119 em cima do texto do e-mail aberto: a área ocupa a tela', !!before.zone && before.zone.mode === 'new' && before.zone.title === 'Solte para escrever um e-mail' && before.zone.note === 'Com este arquivo anexado' && before.zone.frame.join() === '10,10,1190,690', before.zone);
    check('119 soltar abre a mensagem nova com o arquivo e o foco no Para; a janela é chamada para a frente', s.open && s.files.join() === 'relatório.pdf' && /relatório\.pdf/.test(s.chips) && s.active === 'c-to' && !s.zone && s.toasts.length === 0 && dropsOf().length === 1 && dropsOf()[0].opts.focus === true, { files: s.files, active: s.active, drops: dropsOf().length });
    check('119 a mensagem aberta continua a mesma', (await js('window.__mailSmoke.state().openUid')) === 10);
    await reset();
    // Vários, com uma pasta no meio: os arquivos entram e a pasta tem aviso
    const mix = await dropAt(400, 300, { files: [dropFile('a.txt'), dropFolder('Fotos'), dropFile('b.txt')] });
    await waitUntil(async () => (await dropState()).open);
    s = await dropState();
    check('119 arquivos e uma pasta: entram os arquivos, a pasta tem aviso com o nome', mix.zone.note === 'Com os 3 arquivos anexados' && s.files.join() === 'a.txt,b.txt' && s.toasts.join() === '“Fotos” é uma pasta: compacte em .zip para anexar.', { note: mix.zone.note, files: s.files, toasts: s.toasts });
    await reset();
    // Só o que não serve: o editor não abre
    await dropAt(400, 300, { files: [dropFolder('Fotos'), dropFolder('Outra')] });
    await waitUntil(async () => (await dropState()).toasts.length > 0);
    const onlyFolders = await dropState();
    await reset();
    m.drop = () => ({ files: [], folders: [], large: ['video.mp4'], failed: ['x.pdf'], extra: 0 });
    await dropAt(400, 300, pdf);
    await waitUntil(async () => (await dropState()).toasts.length > 0);
    const refused = await dropState();
    m.drop = () => null;
    await reset();
    await dropAt(400, 300, pdf);
    await waitUntil(async () => (await dropState()).toasts.length > 0);
    const broken = await dropState();
    m.drop = null;
    check('119 só pastas, grande demais ou sem leitura: um aviso e o editor não abre', !onlyFolders.open && onlyFolders.toasts.join() === '2 pastas ficaram de fora: compacte em .zip para anexar.' && !refused.open && refused.toasts.join() === '“video.mp4” passa do limite de 25 MB. “x.pdf” não pôde ser lido.' && !broken.open && broken.toasts.join() === 'Não foi possível anexar o que você arrastou.', { a: onlyFolders.toasts, b: refused.toasts, c: broken.toasts });
    await reset();
    // Sair da tela ou desistir (Esc no arrasto): a área some e nada acontece
    await dragTo(400, 300, pdf);
    const inside = (await dropState()).zone;
    await dragOut(400, 300, pdf);
    await sleep(80);
    s = await dropState();
    check('119 sair ou desistir: a área some, nada é anexado, a tela segue como estava', !!inside && !s.zone && !s.open && dropsOf().length === 0, { inside: !!inside, zone: s.zone });
    // Se o aviso de saída não chega, o mouse de volta esconde
    await dragTo(400, 300, pdf);
    win.webContents.sendInputEvent({ type: 'mouseMove', x: 500, y: 300 });
    await sleep(100);
    check('119 mouse normal com a área na tela (o aviso de saída não veio): some', !(await dropState()).zone);
    // O que não conta: texto, link e uma mensagem da lista
    await js(`setPointerAway(true); true`);
    const textDrag = await dropAt(400, 300, { items: [{ mimeType: 'text/plain', data: 'olá' }] });
    const mailDrag = await dropAt(400, 300, { items: [{ mimeType: 'application/x-palette-mail', data: '{}' }] });
    s = await dropState();
    check('119 texto ou mensagem da lista: nem área nem editor', !textDrag.zone && !mailDrag.zone && !s.open && dropsOf().length === 0, { text: textDrag.zone, mail: mailDrag.zone });
    // Imagem do próprio e-mail (Files + text/html, com o ponteiro aqui dentro): não conta; de outra janela: conta
    const image = { files: [dropFile('image.png')], items: [{ mimeType: 'text/html', data: '<img src="x">' }] };
    await js(`setPointerAway(false); true`);
    const own = await dropAt(400, 300, image);
    const ownDrops = dropsOf().length;
    await js(`setPointerAway(true); true`);
    const foreign = await dropAt(400, 300, image);
    await waitUntil(async () => (await dropState()).open);
    s = await dropState();
    check('119 imagem arrastada do próprio e-mail não conta; a de outra janela conta', !own.zone && ownDrops === 0 && !!foreign.zone && s.files.join() === 'image.png', { own: own.zone, foreign: !!foreign.zone, files: s.files });
    await reset();
    // Sem arquivo por trás (imagem do navegador): vão os bytes, e a página não inventa caminho
    const mem = await js(`(async () => {
      await dropFiles([new File([new Uint8Array(300)], 'colada.png', { type: 'image/png' }), new File([new Uint8Array(26 * 1024 * 1024)], 'enorme.bin')]);
      const forged = await api.dropFiles([{ path: '/etc/hosts', name: 'hosts' }, '/etc/hosts'], { focus: false });
      return { forged };
    })()`);
    await sleep(200);
    s = await dropState();
    const lists = dropsOf().map((d) => d.list);
    check('119 arquivo sem caminho vai em bytes, o de mais de 25 MB não vai; o que não é arquivo do sistema nunca vira caminho', lists[0].length === 2 && lists[0][0].name === 'colada.png' && lists[0][0].bytes === 300 && lists[0][1].large === true && !('bytes' in lists[0][1]) && lists[1].length === 0 && mem.forged.files.length === 0 && s.files.join() === 'colada.png' && s.toasts.join() === '“enorme.bin” passa do limite de 25 MB.', { lists, toasts: s.toasts });
    await reset();
    // Programa que só oferece mover ou atalho: nunca "mover" (o arquivo sairia de lá)
    const effects = {};
    await js(`window.__fx = []; document.addEventListener('dragover', (e) => window.__fx.push(e.dataTransfer.dropEffect)); true`);
    for (const [k, mask] of [['copiar', 1], ['atalho', 2], ['mover', 16], ['todos', 19]]) {
      await dragTo(400, 300, { ...pdf, mask });
      effects[k] = await js('window.__fx.pop()');
      await dragOut(400, 300, { ...pdf, mask });
    }
    check('119 o sistema recebe "copiar" (ou atalho), nunca "mover"', effects.copiar === 'copy' && effects.todos === 'copy' && effects.atalho === 'link' && effects.mover === 'none', effects);
    // Na busca, nos Agendados… também abre
    await click('#compose-btn');
    await sleep(150);
    s = await dropState();
    check('119 depois disso o Escrever comum abre vazio', s.open && s.files.length === 0);
  });
}

async function scenario120() {
  console.log('== 120. o evento pointer do main: com o ponteiro fora o corpo do e-mail não recebe o mouse; o mouse de volta devolve; no meio de um arrasto, não');
  await withDrag(async () => {
    const m = widthModel();
    const body = await withBody(m);
    const away = () => js(`({ away: document.body.classList.contains('pointer-away'), pe: getComputedStyle(document.getElementById('body-frame')).pointerEvents })`);
    const tell = async (d) => {
      send('pointer', d);
      await sleep(60);
      return away();
    };
    const pdf = { files: [dropFile('relatório.pdf')] };
    const start = await away();
    const out = await tell({ away: true, focused: false });
    const back = await tell({ away: false, focused: true });
    const odd = [];
    for (const d of [null, {}, { away: 'sim' }, { away: 1 }]) odd.push((await tell(d)).away);
    check('120 sem aviso o corpo recebe o mouse; away tira, o contrário devolve; aviso torto não muda nada', !start.away && start.pe !== 'none' && out.away && out.pe === 'none' && !back.away && back.pe !== 'none' && odd.every((x) => x === false), { start, out, back, odd });
    const signs = {};
    for (const type of ['mousemove', 'mousedown', 'wheel', 'touchstart']) {
      await tell({ away: true, focused: false });
      await js(`document.getElementById('list').dispatchEvent(new Event('${type}', { bubbles: true })); true`);
      signs[type] = !(await away()).away;
    }
    check('120 movimento, clique, rolagem ou toque aqui dentro devolve na hora', Object.values(signs).every(Boolean), signs);
    // Rolagem no meio do arrasto: a área fica, e soltar em cima do texto funciona
    await tell({ away: true, focused: false });
    await dragTo(body.x, body.y, pdf);
    await js(`document.getElementById('drop-zone').dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 20 })); true`);
    const wheel = (await dropState()).zone;
    const insideMid = await tell({ away: false, focused: true }); // a janela veio para a frente no meio (arrastou até o Dock)
    await drag('dragOver', body.x + 5, body.y, pdf);
    await drag('drop', body.x + 5, body.y, pdf);
    await waitUntil(async () => (await dropState()).open);
    const s = await dropState();
    check('120 rolagem ou "voltou" no meio do arrasto: a área fica e o arquivo entra', !!wheel && insideMid.away && s.open && s.files.join() === 'relatório.pdf', { wheel: !!wheel, insideMid, files: s.files });
    // Arrastando da lista para cima do texto, sem o aviso do main: a área continua
    await js(`(() => { state.compose = null; document.getElementById('compose').hidden = true; lastFileDrag = -Infinity; return true; })()`);
    await tell({ away: false, focused: true });
    await dragTo(400, 300, pdf);
    await drag('dragOver', body.x, body.y, pdf);
    await sleep(80);
    const over = await dropState();
    await dragOut(body.x, body.y, pdf);
    check('120 arrastando da lista para cima do texto: a área continua', over.away && !!over.zone && over.zone.mode === 'new', { zone: over.zone });
    // Tela de toque: com o Palette na frente o texto continua recebendo o toque
    await win.webContents.debugger.sendCommand('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    await js(`setPointerAway(false); lastFileDrag = -Infinity; true`);
    const touch = { points: await js('navigator.maxTouchPoints'), front: (await tell({ away: true, focused: true })).away, behind: (await tell({ away: true, focused: false })).away, kept: (await tell({ away: true, focused: true })).away };
    await js(`document.getElementById('list').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch' })); true`);
    await tell({ away: true, focused: false });
    touch.finger = (await tell({ away: true, focused: true })).away; // voltou ao Palette tocando na barra do sistema
    await js(`document.getElementById('list').dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse' })); true`);
    await win.webContents.debugger.sendCommand('Emulation.setTouchEmulationEnabled', { enabled: false });
    check('120 tela de toque: com o Palette na frente o primeiro toque no texto não se perde; atrás, vale (e continua valendo quando ele vem para a frente no meio de um arrasto)', touch.points === 5 && !touch.front && touch.behind && touch.kept && !touch.finger, touch);
  });
}

async function scenario121() {
  console.log('== 121. arrastar × o que muda enquanto os arquivos são lidos: outra mensagem, um diálogo, dois arrastos seguidos, avisos juntos');
  await withDrag(async () => {
    const m = widthModel();
    await withBody(m);
    const pdf = { files: [dropFile('relatório.pdf')] };
    const two = { files: [dropFile('a.txt'), dropFile('b.txt'), dropFolder('Fotos')] };
    const reset = async () => {
      await js(`(() => { closeModal(false); state.compose = null; document.getElementById('compose').hidden = true; return true; })()`);
      await clearToasts();
    };
    const slowDrop = async (data, during) => {
      m.dropDelay = 700;
      await dragTo(400, 300, data);
      await drag('drop', 401, 301, data);
      await sleep(100);
      await during();
      await sleep(1000);
      m.dropDelay = 0;
      return dropState();
    };
    // Sem editor ao soltar; no meio, a pessoa responde alguém: o arquivo não entra na resposta
    let s = await slowDrop(two, () => key('r', {}, 'body'));
    check('121 abriu uma resposta enquanto lia: nada entra nela; um aviso só, no plural, com o da pasta', s.open && s.mode === 'reply' && s.files.length === 0 && s.toasts.join('|') === 'Os 2 arquivos não foram anexados: você abriu outra mensagem antes. Arraste de novo para anexar nela. “Fotos” é uma pasta: compacte em .zip para anexar.', { mode: s.mode, files: s.files, toasts: s.toasts });
    await reset();
    // Dois arrastos seguidos: os dois na mesma mensagem
    s = await slowDrop(pdf, async () => {
      await dragTo(400, 300, { files: [dropFile('c.txt')] });
      await drag('drop', 401, 301, { files: [dropFile('c.txt')] });
    });
    await waitUntil(async () => ((await dropState()).files || []).length === 2, 3000);
    s = await dropState();
    check('121 dois arrastos seguidos: os dois entram na mesma mensagem nova', s.open && s.files.slice().sort().join() === 'c.txt,relatório.pdf' && s.toasts.length === 0, { files: s.files, toasts: s.toasts });
    await reset();
    // Uma pergunta aberta no meio: fecha (sem responder que sim) e o editor vem para a frente
    s = await slowDrop(pdf, () => js(`(() => { window.__answer = null; confirmModal({ title: 'Apagar de vez?', text: 'x', okLabel: 'Apagar', danger: true }).then((v) => (window.__answer = v)); return true; })()`));
    const answer = await js('window.__answer');
    check('121 pergunta aberta enquanto lia: fecha como Cancelar e o editor abre com o foco nele', !s.modal && answer === false && s.open && s.files.join() === 'relatório.pdf' && s.active === 'c-to', { modal: s.modal, answer, files: s.files, active: s.active });
    await reset();
    // Um diálogo com algo escrito fica
    s = await slowDrop(pdf, () => js(`(() => { identityModal(); return true; })()`).then(() => sleep(150)).then(() => js(`(() => { const i = document.querySelector('#modal-root input'); i.value = 'Outro nome'; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`)));
    check('121 diálogo com mudanças enquanto lia: fica aberto, e o aviso diz para arrastar de novo', s.modal && !s.open && s.toasts.join() === 'O arquivo não foi anexado: feche esta janela e arraste de novo.', { modal: s.modal, open: s.open, toasts: s.toasts });
    await reset();
  });
}

async function main() {
  win = new BrowserWindow({ show: false, width: 1100, height: 700, webPreferences: { preload: path.join(ROOT, 'src/preload/mail.js'), contextIsolation: true, sandbox: true } });
  // As teclas do corpo do e-mail (1.8) vêm do main: o mesmo módulo que o accounts.js liga na view da conta
  try {
    require(path.join(ROOT, 'src/main/mail/body-keys.js')).forwardBodyKeys(win.webContents);
  } catch {
    // versão anterior à 1.8
  }
  console.log(`== tela de: ${ROOT}`);
  // MAIL_SCREEN_ONLY=22,24 roda só esses cenários (depuração)
  const only = (process.env.MAIL_SCREEN_ONLY || '').split(',').filter(Boolean);
  for (const scenario of [scenario1, scenario2, scenario3, scenario4, scenario5, scenario6, scenario7, scenario8, scenario9, scenario10, scenario11, scenario12, scenario13, scenario14, scenario15, scenario16, scenario17, scenario18, scenario19, scenario20, scenario21, scenario22, scenario23, scenario24, scenario25, scenario26, scenario27, scenario28, scenario29, scenario30, scenario31, scenario32, scenario33, scenario34, scenario35, scenario36, scenario37, scenario38, scenario39, scenario40, scenario41, scenario42, scenario43, scenario44, scenario45, scenario46, scenario47, scenario48, scenario49, scenario50, scenario51, scenario52, scenario53, scenario54, scenario55, scenario56, scenario57, scenario58, scenario59, scenario60, scenario61, scenario62, scenario63, scenario64, scenario65, scenario66, scenario67, scenario68, scenario69, scenario70, scenario71, scenario72, scenario72rest, scenario73, scenario74, scenario75, scenario76, scenario77, scenario78, scenario79, scenario80, scenario81, scenario82, scenario83, scenario90, scenario91, scenario92, scenario93, scenario94, scenario95, scenario96, scenario97, scenario98, scenario99, scenario100, scenario101, scenario102, scenario103, scenario104, scenario105, scenario106, scenario107, scenario108, scenario109, scenario110, scenario111, scenario112, scenario113, scenario114, scenario115, scenario116, scenario117, scenario118, scenario119, scenario120, scenario121]) {
    // o 72 tem duas partes (scenario72 e scenario72rest): MAIL_SCREEN_ONLY=72 roda as duas
    if (only.length && !only.includes(scenario.name.replace('scenario', '').replace(/rest$/, ''))) continue;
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
