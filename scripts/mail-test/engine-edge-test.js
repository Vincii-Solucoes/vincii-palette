'use strict';
// Casos de borda do motor de e-mail (src/mail/engine.js) contra servidores IMAP e SMTP FALSOS locais: 127.0.0.1,
// portas aleatórias, certificado autoassinado gerado na hora pelo openssl e fixado na conta. Não usa o contêiner nem
// conta real; credenciais e mensagens são inventadas.
//   ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron scripts/mail-test/engine-edge-test.js
//   MAIL_EDGE_ONLY=2,5   roda só os casos com esses números
//   MAIL_ENGINE=<engine.js>   outro motor (ex.: uma cópia antiga, para ver as conferências falharem; NODE_PATH=node_modules);
//                             o caso 0 usa o errors.js da mesma pasta
// Conferências (regressões da revisão da 1.5.0 e da 1.5.1):
//   1. Mensagem "envenenada": o servidor recusa o FETCH de um UID (tagged NO, como o "Some messages could not be
//      FETCHed" do Gmail) → a seguinte ainda vira 'new', a marca passa dela e a reconexão chega a 'online'. A queda da
//      conexão no meio do FETCH continua sem perder a mensagem (vem na reconexão, catchUp). A lista e a busca da pasta
//      respondem ok sem ela (skipped), a paginação (limit 2 e 1) passa por ela e o log leva só códigos.
//   2. Cópia em Enviados numa conexão própria: com o APPEND demorando, marcar como lida responde na hora. Prazo do
//      main já vencido = recusa sem tocar no servidor; prazo que não é número = pedido inválido.
//   3. Servidor com limite de conexões: (a) a conexão própria da cópia é recusada → a cópia vai pela fila da tela;
//      atrás dela, o que não cabe no prazo do main (marcar: 30 s) é recusado ANTES de o main desistir e nunca chega
//      ao servidor depois, e o que cabe (lista: 60 s) espera e responde ok; (b) é a tela que fica sem vaga → a cópia
//      cede a dela e grava depois.
//   4. Conexão caiu no APPEND: confere pelo Message-ID numa conexão nova antes de gravar de novo (nunca duplica).
//   5. \Answered entra na fila antes de um "arquivar" pedido logo depois do envio.
//   6. LOGIN da tela recusado uma vez com [UNAVAILABLE] "Temporary authentication failure" (Dovecot com o backend de
//      senhas fora) num servidor SEM limite: não é limite de conexões — a cópia em Enviados não é cortada (um APPEND
//      só) e as próximas cópias continuam na conexão própria.
//   7. LOGIN da conexão própria da cópia recusado uma vez com a mesma recusa passageira: a cópia não se perde — vai pela
//      conexão de trabalho, só ela (sem 30 min de cópias pela fila da tela); a seguinte volta à conexão própria.
//   8. A conta troca de servidor e usuário enquanto o LOGIN da cópia está pendurado: a cópia nunca vai para a caixa nova.
//   9. Dois envios seguidos e a troca de servidor durante a 1ª cópia: a 2ª, que esperava a vez, também não vai para a
//      caixa nova, e as duas avisam 'offline' (nunca "sem pasta Enviados").
//  10. A conta troca de servidor e usuário enquanto o SMTP do envio não respondeu: a cópia do que a conta antiga
//      enviou não vai para a caixa nova (avisa 'offline').
//  11/12. Dois envios e a configuração muda no MESMO servidor (só a senha; só o SMTP) durante a 1ª cópia: as duas vão
//      para Enviados da mesma caixa, sem aviso.
//  13. O servidor manda BYE no FETCH da lista (Dovecot 2.3 com o arquivo da mensagem corrompido): uma repetição só e
//      'protocol' com o motivo (não "sem conexão"), log distinto, a conta segue online e outra pasta abre.
//  14. Servidor sem LIST-STATUS, 150 pastas e STATUS de 400 ms: folders responde em < 15 s com a contagem da Entrada e
//      null nas que não couberam; nome listado fora do mUTF-7 ("P&D" cru) aparece sem abrir, "Orçamentos" abre.
//  15. Isolar as recusadas nos três jeitos de servidor (entrega as boas e NO no fim, como o Gmail; para na 1ª
//      recusada; NO sem linha nenhuma), com 1, 10 e 40 recusadas e a página inteira recusada: a 1ª página só com boas
//      e das mais novas, dentro do limite de comandos; a paginação (limit 50 e 7) mostra cada boa uma vez e conta
//      cada recusada uma vez (as não tentadas ficam para a próxima página, nunca somem); a busca também; log sem a
//      enxurrada de avisos do imapflow.
//  16. O servidor recusa até o FETCH só de UID da mensagem danificada (com e sem SEARCH por número de sequência):
//      o cursor da página segue (limit 1, 2 e 4), sem parar no meio nem perder mensagem.
//  17. Recusa do comando inteiro ([NONEXISTENT], limite de banda do Gmail, [THROTTLED], NO sem código até no FETCH
//      só de UID): erro (not-found/protocol) em poucos FETCH, nunca "mensagens que o servidor não entregou".
//  18. Nomes listados fora do mUTF-7: "P&D" cru aparece e não abre (nem abre a "P" no lugar), "Relatórios" em 8 bits
//      crus aparece e é tentado (o servidor que não aceita dá not-found), as comuns têm contagem.
//  19. BYE na busca (SEARCH): uma repetição só e 'protocol' com o motivo; a lista da pasta continua abrindo.
//  20. LIST-STATUS anunciado e o RETURN recusado (BAD): a listagem cai no LIST simples, a conta lembra e a conexão
//      seguinte não manda RETURN de novo (contagens pelo STATUS com limite de tempo).
//  21. (1.6.0) Busca paginada com o cursor da lista (a seguinte só abaixo dele, total e não lidas só na 1ª), filtros
//      (não lidas, etiqueta, estrela, texto + contato num SEARCH só), pedidos inválidos, UIDVALIDITY nova; resumo com
//      References/Message-ID/subjectKey/etiquetas e canTag; abrir com etiquetas/special; mover para { folder: "archive" }
//      vai para a pasta comum, "archive" para a especial.
//  22. Busca por etiqueta recusada com BAD = 'unsupported' e a conexão segue; canTag false (sem \*) e null (sem
//      PERMANENTFLAGS).
//  23. "Com anexo": X-GM-RAW no Gmail (e X-GM-THRID no resumo); nos outros, Content-Type multipart/ OU application/
//      conferido pela BODYSTRUCTURE, em páginas com o cursor na última examinada — também quando a página enche no
//      meio do bloco.
//  24. (1.6.0) Pastas, servidor com "/": criar no topo e dentro de outra (com SUBSCRIBE); nomes recusados no motor sem
//      CREATE (separador, vazio, * % \, invisíveis, 101 caracteres, "..", INBOX/[Gmail] no topo, "Lixeira" contra a
//      Trash, repetida sem diferenciar maiúsculas, pai especial/inexistente, 9º nível); ALREADYEXISTS/NOPERM/CANNOT/LIMIT
//      na frase da tabela; renomear com filhas (a Entrada selecionada antes, sem CLOSE; a pasta de arquivo segue);
//      recusas de renomear sem RENAME; as assinaturas seguem o caminho novo; mover para dentro de outra e de volta;
//      apagar com plano (dryRun), sem expect/modo = invalid, expect menor = canceled, a mais funda primeiro, mensagens
//      na Lixeira, UNSUBSCRIBE e archive null; marcar tudo como lida (UID STORE de intervalo, SILENT).
//  25. cPanel/Courier (NAMESPACE "INBOX." e "."): pasta no topo vira INBOX.X, "a.b" recusado, \NoInferiors sem CREATE,
//      renomear fica dentro da Entrada; prazo vencido não manda CREATE.
//  26. Gmail: apagar marcador = DELETE sem MOVE; "[Gmail]" não recebe subpasta, não renomeia nem apaga.
//  27. Apagar: mensagem que chega durante o MOVE (move de novo; se continua chegando, para sem DELETE); queda no MOVE
//      deixa a pasta e a 2ª tentativa conclui; CREATE que o servidor fez sem responder não vira "já existe" depois.
//  28. Revisão das pastas: o modo confirmado mudou (a Lixeira sumiu ou voltou) = canceled sem DELETE; pasta contada
//      vazia também é esvaziada (chegou mensagem nela); servidor sem MOVE (COPY + STORE + EXPUNGE só por UID num
//      intervalo fechado: a que chega no COPY não se perde); 12 000 não lidas espalhadas com limite de linha de 64 KiB;
//      SUBSCRIBE pendurado depois do RENAME = ok no prazo, arquivo segue, conexão refeita; erro no meio do apagar traz
//      detail.moved; "para sempre" sem Lixeira (chegou depois do plano, entre a contagem e o DELETE, prazo entre uma
//      pasta e outra); subpasta com nome cru embaixo de "Orçamentos" não deixa apagar; X-GM-EXT-1 sem \All não é
//      'labels'; \Noselect não renomeia nem apaga; [BADCHARSET] = unsupported do texto; com WITHIN, "desde" conta da
//      meia-noite local.
//  29. (1.6.0) Etiquetas: setTags põe (um UID STORE +FLAGS e a conferência por FETCH FLAGS) e tira (-FLAGS); pôr e
//      tirar no mesmo pedido; 'changed' da pasta; a lista traz keywords e canTag; pedidos inválidos sem STORE; UID que
//      não existe = not-found; prazo vencido sem STORE; log sem a palavra-chave; a etiqueta vai junto ao mover (MOVE
//      e, sem MOVE, COPY + \\Deleted + EXPUNGE).
//  30. PERMANENTFLAGS sem \* nem a palavra = unsupported ANTES do STORE (o imapflow descartaria a palavra e
//      responderia "ok"); tirar continua; PERMANENTFLAGS que lista a palavra = ok (e outra palavra não); STORE
//      recusado (BAD) = unsupported e a conexão segue; STORE aceito sem guardar = unsupported pela conferência.
//  31. contactsSeed: Para/Cc/Cco das mensagens de Enviados contados (minúsculas, sem o próprio nem inválidos, a Entrada
//      fora), log só com contagens; sem pasta Enviados = []; prazo que não é número = "Pedido inválido." sem FETCH.
//  32. Filtros paginados com o cursor (etiqueta 20 por página, estrela + etiqueta, texto + não lidas + etiqueta): cada
//      uma uma vez, a seguinte só abaixo do cursor; etiqueta recusada com NO sem código e "Com anexo" recusado com BAD
//      = unsupported (nunca uma lista errada).
//  33–36. (1.6.0) Conversas (thread): pelos cabeçalhos (OU de Message-ID/In-Reply-To/References, References dobrado;
//      rascunho e References forjado com outro assunto ficam fora; trechos por BODY.PEEK[1]<0.2048> sem a citação; a par
//      da Entrada é Enviados sem a cópia do que já está na pasta, e a de Enviados é a Entrada; not-found; inválidos e
//      prazo vencido sem SEARCH; log só com contagens); busca grande recusada → a reduzida; toda recusada → partial
//      search-refused; trecho recusado → sem trechos; X-GM-THRID sem cabeçalhos (assunto mudado entra); Enviados lento
//      só atrasa a par e a que esperou na fila além do prazo é recusada sem rodar.
//  37–44. (1.6.0) Achados da revisão das etapas 3 e 4: Contato confere o endereço exato (o SEARCH do servidor é
//      "contém": mariana@, ana@…br e o nome "ana@…" saem; De/Para/Cco entram; paginação); "Com anexo" acha o anexo do
//      Apple Mail (alternative > mixed) e o PDF sozinho; conversa de 110 = as 100 mais novas, capped, total 110, e a raiz
//      dada volta; o ruído que cita a raiz (outro assunto) não ocupa lugar nem conta no total; sem assunto só a resposta
//      direta de quem participa; Lixeira/Spam sem pasta par; contactsSeed só nas últimas 300 e com uma recusada (as
//      boas ficam); a conversa (prioridade baixa) cede a vez a abrir a próxima; canTag false com tagKeywords (tirar e pôr
//      a listada passam, outra = unsupported).
//  45–47. (1.6.0) Assinatura com imagem: o SMTP falso guarda o DATA — mixed > alternative > related(html + imagem) com
//      anexo, Content-ID = cid do HTML, a cópia em Enviados (APPEND) igual ao DATA, o resultado placed e, ao abrir, a
//      imagem inline (data:) sem chip; bloco editado = missing sem related; assinatura grande demais = skipped e o
//      e-mail sai com o texto; o motor reiniciado (outra instância) envia com a assinatura que chega no pedido.
//  48–50. (1.6.0) Enviar mais tarde: findSent (está/não está em Enviados com uma busca só; SEARCH recusado = null;
//      conexão caída na busca = uma repetição; envio em andamento = inFlight; depois de aceito, sem ir ao servidor; no
//      servidor que grava sozinho, a cópia que aparece em 3 s é achada e o prazo curto dá null); stageForward (os anexos
//      do original copiados como a<n> 0600, sem o inline; grande demais, arquivo já existente, UID que sumiu e pedidos
//      inválidos sem deixar nada); recusas do SMTP no DATA e no RCPT com a dica (limite, passageira, definitiva; 552 =
//      too-large; endereço recusado = invalid) e o mesmo Message-ID mandado de novo depois de uma recusa sai.
//  51. (revisão final da 1.6.0) Gmail: [Gmail]/Importante (\Important) vem system: true e não renomeia, não apaga, não
//      recebe subpasta nem pasta movida para dentro (invalid, sem CREATE/RENAME/DELETE); a pasta comum ainda recebe.
//  52. (véspera da publicação) No Gmail (X-GM-EXT-1), o que mora em [Gmail] sem papel especial ([Gmail]/Chats) também é
//      do sistema e não renomeia (sem comando). Fora do Gmail (pastas "[Gmail]/…" trazidas por imapsync para um
//      Dovecot, sem X-GM-EXT-1 e com "[Gmail]" selecionável) são pastas comuns: renomeiam, apagam e recebem subpasta.
//  53. (1.7) Cache de anexos: abrir e salvar duas vezes = a mensagem inteira baixada uma vez; duas de 18 MB passam do
//      teto de 30 MB (a mais antiga sai e salvar baixa de novo; com 80 MB as duas ficavam); sem rede, dentro do prazo,
//      salvar continua pelo cache; num motor com PALETTE_MAIL_CACHE_TTL_MS=300, passado o prazo sem uso salvar baixa
//      de novo e o cache solta a memória sozinho (a memória externa volta depois do GC).
//  54. (1.7) Esvaziar com UIDPLUS: plano da Lixeira (5, maior UID 5, UIDVALIDITY em texto, 1 subpasta) e do Spam;
//      Entrada, comum, Arquivo e subpasta da Lixeira = invalid sem SELECT nem STORE; pedidos incompletos = invalid;
//      UIDVALIDITY trocada e expect menor = canceled sem STORE; prazo vencido = nenhum comando; a execução manda
//      exatamente UID STORE 1:5 +FLAGS.SILENT (\Deleted) e UID EXPUNGE 1:5 e deixa as que chegaram depois (a 7 já
//      marcada também); escopo acima das existentes: o bloco é a faixa da lista e a que chega no STORE fica; log só com
//      contagens.
//  55. (1.7) Esvaziar sem UIDPLUS: EXPUNGE comum, que leva também a \Deleted de fora do escopo; log uidplus=não.
//  56. (1.7) Esvaziar 30 000 (bloco fixo de 5000, fatia curta, linha máxima de 64 KiB): a 1ª fatia volta done:false
//      com o progresso, 6 fatias, toda linha de STORE/EXPUNGE < 100 bytes e dentro de 1:30000; bloco adaptativo
//      (nextEmptyChunk) entre 250 e 20 000.
//  57. (1.7) Esvaziar: [READ-ONLY] e PERMANENTFLAGS sem \Deleted (canDelete false, execução recusada sem STORE),
//      STORE com [NOPERM] (sem EXPUNGE), [THROTTLED] (o bloco pela metade uma vez), queda no UID EXPUNGE (offline; o
//      Continuar termina e a que chegou fica), EXPUNGE que não apaga (remaining > 0), Gmail ([Gmail]/All Mail recusado)
//      e a fila: um open pedido no meio de um esvaziamento de 30 000 em fatias volta antes do fim da fatia seguinte, com
//      os blocos crescendo 2000 → 4000 → 8000.
//  58. (1.7) Mover com UIDPLUS devolve { to, uidValidity (a do destino), map } com os pares do COPYUID só das UIDs
//      pedidas (um par forjado fica de fora); o "Desfazer" volta pelo mapa com UIDs novas; UID que já saiu não entra
//      (nenhuma = map []); sem UIDPLUS, map e uidValidity null.
//  59. (1.7) Mover com uidValidity: diferente da pasta (recriada) = stale sem MOVE/COPY/STORE/EXPUNGE no fio; número,
//      com letra, 21 dígitos ou vazia = invalid; a de agora (ou null) move.
//  60. (1.7) Mover 500 UIDs = um UID MOVE e o mapa com os 500 pares; 501 = invalid sem comando.
//  61. (1.7) Gmail (X-GM-EXT-1): saindo de [Gmail]/All Mail (\All) vai UID COPY (Lixeira, marcador e o "Desfazer" do
//      arquivar), sem MOVE, STORE nem EXPUNGE; Entrada → arquivar e marcador → Lixeira continuam UID MOVE; \All sem
//      X-GM-EXT-1 (Dovecot) = UID MOVE.
//  62. (1.7, revisão W2: motor-1/seg-1) A caixa (box = boxKey: sha256 de host|porta|usuário, 16 hex) vem no plano, na
//      lista, na busca, na mensagem aberta e no mover; o plano da caixa A com a conta já na caixa B (outro servidor,
//      mesma UIDVALIDITY 7) = canceled "A conta mudou desde a confirmação." sem SELECT da Lixeira nem UID STORE em B;
//      fatia sem box ou com box malformado = invalid; de volta à caixa A, com o motor recriado, o mesmo plano vale.
//  63. (1.7, motor-1) O "Desfazer" com o mapa da caixa A depois de a conta ir para B = stale sem SELECT do Arquivo, MOVE
//      nem COPY em B (a mensagem de B fica); uidValidity sem box = invalid; de volta a A, o Desfazer volta.
//  64. (1.7, verificação motor-2) Desfazer (Lixeira → Entrada) pedido no meio de uma fatia do esvaziar: a soma dos
//      deleted = N − 1 e a mensagem volta à Entrada.
//  65. (1.7, seg-2) Apagar de vez com a UIDVALIDITY e a caixa da lista: Lixeira recriada (UIDVALIDITY 7 → 8, UIDs de
//      novo a partir de 1) = stale sem UID STORE nem EXPUNGE, as 2 novas ficam; caixa de outra conta = stale; uidValidity
//      sem box ou box malformado = invalid; com as de agora, apaga; sem os dois, como na 1.6.0.
//  66. (1.7, tela-2) Fatia do esvaziar que cai no 2º bloco: offline com detail.deleted = o que o 1º bloco tirou (2); o
//      Continuar tira as outras 4 (soma = 6); log só com contagens.
//  67. (1.7, revisão W3: delta-motor-1) O apagar pasta preso à caixa: o plano traz a caixa e as subpastas; o plano da
//      caixa A executado com a conta já em B (mesmo caminho "Projetos" lá, com o mesmo tanto de mensagens e uma
//      subpasta) = canceled "A conta mudou desde a confirmação." sem LIST das pastas, SELECT, MOVE, STORE nem DELETE em
//      B ("Projetos" de B intacta); execução sem caixa, com caixa
//      malformada ou sem o número de subpastas = invalid sem comando; mais subpastas agora do que o plano mostrou =
//      canceled sem DELETE; com a caixa de agora, apaga; log só com o código.
//  68. (1.7.1) Pedidos que esperavam a vez na fila (uma busca lenta na frente) quando a conta troca de servidor ou de
//      usuário (no mesmo servidor): abrir, marcar, etiquetar, mover, desfazer, apagar de vez, marcar a pasta como lida, criar e renomear pasta,
//      encaminhar (no Enviar e no agendar) = 'stale' sem comando nenhum em B; a marca de respondida também não vai; o
//      encaminhar não sai pelo SMTP; se só a senha muda, tudo roda na mesma caixa.
// Servidor IMAP falso: MOVE/UID MOVE, COPY/UID COPY, STORE/UID STORE, EXPUNGE/UID EXPUNGE, CREATE/RENAME/DELETE,
// SUBSCRIBE; opções para recusas, atrasos e ganchos (onMove, onCopy, folderReplies, maxLine, hangSubscribe, searchNo;
// esvaziar: selectReadOnly, dropExpungeOnce, expungeNoop, throttleStoreOnce, onStore, storeDelayPerUid; mover: COPYUID
// só com UIDPLUS e com a UIDVALIDITY do servidor, copyUidForge).
// addrSearch = FROM/TO/CC/BCC avaliados como no Dovecot (contém); add() aceita from e attach 'alternative'|'pdf'.
// Cada caso roda num try: uma exceção (versão antiga do motor) conta como falha do caso e os outros continuam.
// As operações da tela vão como o main manda (screen(): prazo = agora + o que o main espera − 2 s; o main desiste no
// tempo dele). Imprime PASS/FAIL por conferência; código de saída ≠ 0 se alguma falhar. Leva cerca de 3 min.
const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tls = require('node:tls');

const ROOT = path.join(__dirname, '..', '..');
const SCRATCH = fs.mkdtempSync(path.join(os.tmpdir(), 'palette-engine-edge-'));
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const T0 = Date.now();
const secs = (ms) => `${(ms / 1000).toFixed(1)} s`;

// ---------- saída ----------
const failures = [];
function check(name, ok, detail) {
  const text = detail === undefined ? '' : ` — ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`.slice(0, 400);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${text}`);
  if (!ok) failures.push(name);
  return !!ok;
}

// ---------- certificado (autoassinado, só para esta rodada) ----------
function makeCert() {
  execFileSync(
    'openssl',
    ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'key.pem', '-out', 'cert.pem', '-days', '2', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1'],
    { cwd: SCRATCH, stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000 },
  );
  const cert = fs.readFileSync(path.join(SCRATCH, 'cert.pem'), 'utf8');
  return { key: fs.readFileSync(path.join(SCRATCH, 'key.pem')), cert, pin: { fingerprint256: new crypto.X509Certificate(cert).fingerprint256, pem: cert } };
}

// ---------- servidor IMAP falso ----------
// Pastas INBOX, Sent (\Sent) e Archive (\Archive). Entende o que o imapflow manda nestes casos: CAPABILITY, LOGIN,
// LIST/LSUB, STATUS, SELECT/EXAMINE, IDLE/DONE, NOOP, SEARCH/UID SEARCH (UNSEEN, UID a:b, HEADER Message-ID),
// FETCH/UID FETCH (UID FLAGS ENVELOPE), UID STORE, UID MOVE, APPEND (literal síncrono) e LOGOUT.
// Opções: poisonUid (FETCH desse UID → NO), dropFetchOnce (1º FETCH com esse UID derruba a conexão), maxConnections
// (LOGIN além disso → limitReply, por padrão o do Gmail: NO [UNAVAILABLE] Too many simultaneous connections),
// loginReplies[n] = resposta (NO …) para o n-ésimo LOGIN (contando todos, a partir de 1), uma vez só,
// appendPlan[i] = { delay, mode } para o i-ésimo APPEND: 'ok' (grava e responde OK depois de delay), 'commit-drop'
// (grava e derruba sem OK), 'drop' (derruba sem gravar).
// Sem LIST-STATUS (o imapflow faria um STATUS por pasta): extraFolders = mais pastas comuns, com o nome como vai na
// linha do LIST (ex.: "P&D" sem o escape do mUTF-7), statusDelay = ms antes de cada resposta de STATUS. byeOnFetchUid =
// FETCH (com ENVELOPE) que inclui esse UID manda BYE e fecha a conexão (Dovecot 2.3 com o arquivo da mensagem corrompido).
// Recusas (1.5.1): poisonUids = vários UIDs recusados; poisonMode = 'stream' (entrega as boas e responde NO no fim, como
// o Gmail), 'abort' (para na 1ª recusada) ou 'silent' (NO sem nenhuma linha); refuseUidOnly = recusa até o FETCH só de
// UID; seqSearch = entende SEARCH por número de sequência (sem ele, o conjunto é ignorado e vêm todas); fetchReply =
// resposta (NO …) a todo FETCH com ENVELOPE (recusa do comando inteiro), e a todo FETCH com fetchReplyAll; byeOnSearch =
// SEARCH por assunto manda BYE; caps = capacidades; listReturnBad = LIST com RETURN (o LIST-STATUS) → BAD. O LIST com um
// nome exato (o imapflow confere assim se a pasta existe) só devolve essa.
// Pastas (1.6.0): CREATE/RENAME/DELETE/SUBSCRIBE/UNSUBSCRIBE/NAMESPACE/MOVE por sequência; delimiter e namespace (o
// cPanel/Courier: "." e (("INBOX." "."))), baseFolders = [[nome, especial, flags]] no lugar das três de sempre,
// extraFolders aceita { name, special, flags } (\NoInferiors, \Noselect), folderReplies[CREATE|RENAME|DELETE] =
// (nome) => resposta forçada ('SEM-RESPOSTA' = cria e não responde), onMove(srv, pasta, n) depois de cada MOVE e
// dropMoveOnce = o 1º MOVE derruba a conexão.
// 1.6.0: o SEARCH entende também FLAGGED, KEYWORD, HEADER Content-Type multipart/mixed e X-GM-RAW "has:attachment"
// (o texto e os OU continuam ignorados: acham tudo); searchBad = regex da linha do SEARCH que recebe BAD (critério que o
// servidor não tem); permanentFlags = a linha PERMANENTFLAGS do SELECT (null = sem ela). Mensagem com flags (palavras-
// chave), references (cabeçalho), thrid (X-GM-THRID, com X-GM-EXT-1 nas caps), mixed (multipart/mixed no cabeçalho) e
// attach (BODYSTRUCTURE com um PDF anexo); o FETCH devolve BODY[HEADER.FIELDS (REFERENCES)], BODYSTRUCTURE e
// X-GM-THRID quando pedidos.
// Etiquetas: storeReply = { re, reply } responde ao UID STORE cuja linha casa (recusa); dropKeywords = o UID STORE
// responde OK e não guarda palavra-chave nenhuma. add() aceita to/cc/bcc ([[nome|null, caixa, domínio], …]) no ENVELOPE.
const CAPS = 'IMAP4rev1 IDLE MOVE UIDPLUS';

function quote(s) {
  return `"${String(s).replace(/["\\]/g, (c) => `\\${c}`)}"`;
}
function unquote(s) {
  const t = String(s || '').trim();
  return t.startsWith('"') ? t.slice(1, -1).replace(/\\(.)/g, '$1') : t;
}
/** Item de conjunto IMAP ("1:4,6,9:*") contém n? max = valor do "*". */
function inSet(n, set, max) {
  return String(set)
    .split(',')
    .some((part) => {
      const [a, b] = part.split(':').map((x) => (x === '*' ? max : Number(x)));
      if (b === undefined) return n === a;
      return n >= Math.min(a, b) && n <= Math.max(a, b);
    });
}

const GMAIL_LIMIT = 'NO [UNAVAILABLE] Too many simultaneous connections. (Failure)';
const DOVECOT_LIMIT = 'NO [UNAVAILABLE] Maximum number of connections from user+IP exceeded (mail_max_userip_connections=2)';
const DOVECOT_TEMPFAIL = 'NO [UNAVAILABLE] Temporary authentication failure. [mail.palette.test:2026-12-05 10:00:00]';

function createImapServer({ key, cert, poisonUid = null, dropFetchOnce = null, maxConnections = 0, limitReply = GMAIL_LIMIT, loginReplies = {}, appendPlan = [], loginDelays = {}, extraFolders = [], statusDelay = 0, byeOnFetchUid = null, poisonUids = null, poisonMode = 'stream', refuseUidOnly = false, seqSearch = false, fetchReply = null, fetchReplyAll = false, byeOnSearch = false, caps = CAPS, listReturnBad = false, searchBad = null, permanentFlags = '(\\Seen \\Answered \\Flagged \\Deleted \\Draft \\*)', delimiter = '/', namespace = null, baseFolders = null, folderReplies = {}, onMove = null, dropMoveOnce = false, onCopy = null, maxLine = 0, hangSubscribe = false, searchNo = null, storeReply = null, dropKeywords = false, threadSearch = false, bodyPartNo = false, searchDelay = null, addrSearch = false, dropSearchOnce = null, selectReadOnly = false, dropExpungeOnce = false, expungeNoop = false, throttleStoreOnce = false, onStore = null, storeDelayPerUid = 0, copyUidForge = false } = {}) {
  const CAPS = namespace ? `${caps} NAMESPACE` : caps;
  const poisonSet = new Set(poisonUids || (poisonUid ? [poisonUid] : []));
  const folders = new Map();
  for (const [name, special, flags = []] of baseFolders || [['INBOX', null], ['Sent', '\\Sent'], ['Archive', '\\Archive']]) folders.set(name, { name, special, flags, uidNext: 1, msgs: [] });
  for (const item of extraFolders) {
    const x = typeof item === 'string' ? { name: item } : item;
    folders.set(x.name, { name: x.name, special: x.special || null, flags: x.flags || [], uidNext: 1, msgs: [] });
  }
  // onMove(srv, pasta, n): depois de cada MOVE/UID MOVE (mensagem que chega durante o apagar); onCopy(srv, pasta): no
  // COPY/UID COPY, antes do OK (servidor sem MOVE); maxLine: linha maior = BAD (o limite de 64 KiB do Dovecot);
  // hangSubscribe: SUBSCRIBE fica sem resposta (as propriedades de srv com o mesmo nome valem também, mudadas no meio)
  // Esvaziar (1.7): uidValidity, selectReadOnly ([READ-ONLY] no SELECT), permanentFlags e expungeNoop (EXPUNGE responde
  // OK sem apagar) mudam no meio; dropExpungeOnce derruba a conexão no 1º EXPUNGE (o STORE antes dele valeu);
  // throttleStoreOnce = o 1º STORE de \Deleted volta NO [THROTTLED]; onStore(srv, pasta) roda antes do OK do UID STORE;
  // storeDelayPerUid = o OK do UID STORE demora tantos ms por mensagem da faixa (bloco lento)
  const srv = { folders, log: [], conns: new Set(), appends: 0, appendsDone: 0, fetchRefused: 0, refusedLogins: 0, byes: 0, moves: 0, copies: 0, subs: new Set(), server: null, port: 0, onCopy, maxLine, hangSubscribe, uidValidity: 7, selectReadOnly, permanentFlags, expungeNoop, onStore };
  let dropExpungeArmed = dropExpungeOnce;
  let throttleArmed = throttleStoreOnce;
  let dropMoveArmed = dropMoveOnce;
  let dropSearchArmed = dropSearchOnce; // regex: o 1º SEARCH que casa derruba a conexão (48)
  // COPYUID (1.7): só com UIDPLUS nas capacidades, com a UIDVALIDITY do servidor (a mesma de todas as pastas aqui);
  // copyUidForge = o servidor junta um par de uma UID que ninguém pediu (999 → 1000)
  const copyUid = /\bUIDPLUS\b/.test(caps);
  const copyUidOf = (msgs, newUids) => `${srv.uidValidity} ${msgs.map((y) => y.uid).join(',')}${copyUidForge ? ',999' : ''} ${newUids.join(',')}${copyUidForge ? ',1000' : ''}`;
  const atomName = (name) => (/[\s"\\()%*{]/.test(name) || name === '' ? quote(name) : name);
  const childrenOf = (name) => [...folders.keys()].filter((n) => n.startsWith(name + delimiter));
  // Resposta forçada de CREATE/RENAME/DELETE: folderReplies[cmd] = (nome) => 'NO …' | null | { delay: ms } (DELETE:
  // responde normalmente depois de ms; a função também serve de gancho, ex.: chega mensagem durante o apagar)
  const forced = (cmd, name) => (typeof folderReplies[cmd] === 'function' ? folderReplies[cmd](name) : null);
  /** FETCH e UID FETCH recebidos até agora. */
  srv.fetches = () => srv.log.filter((e) => e.cmd === 'FETCH' || e.cmd === 'UID FETCH').length;
  let nextConn = 0;
  let logins = 0;
  let dropArmed = dropFetchOnce;
  const authed = () => [...srv.conns].filter((c) => c.authed && !c.closed).length;
  // to/cc/bcc da mensagem: [[nome|null, caixa, domínio], …] (sem to = "Ana" <ana@palette.test>)
  const addrList = (list) => (list && list.length ? `(${list.map(([n, u, h]) => `(${n == null ? 'NIL' : quote(n)} NIL ${quote(u)} ${quote(h)})`).join('')})` : 'NIL');
  const envelope = (m) =>
    `(${quote('Mon, 1 Dec 2026 10:00:00 +0000')} ${quote(m.subject)} ${addrList(m.from || DEFAULT_FROM)} NIL NIL ${m.to ? addrList(m.to) : `((${quote('Ana')} NIL "ana" "palette.test"))`} ${addrList(m.cc)} ${addrList(m.bcc)} ${m.inReplyTo ? quote(m.inReplyTo) : 'NIL'} ${quote(m.messageId)})`;
  const DEFAULT_FROM = [['Fulano', 'fulano', 'exemplo.com']];
  const flagList = (m) => `(${[...m.flags].join(' ')})`;
  // Texto só, multipart/mixed só com texto, ou multipart/mixed com um PDF anexo
  const TEXT_PART = '("TEXT" "PLAIN" ("CHARSET" "utf-8") NIL NIL "7BIT" 10 1 NIL NIL NIL NIL)';
  const PDF_PART = '("APPLICATION" "PDF" ("NAME" "a.pdf") NIL NIL "BASE64" 100 NIL ("ATTACHMENT" ("FILENAME" "a.pdf")) NIL NIL)';
  const HTML_PART = '("TEXT" "HTML" ("CHARSET" "utf-8") NIL NIL "7BIT" 20 1 NIL NIL NIL NIL)';
  // attach 'alternative' = o Apple Mail (texto rico com anexo): multipart/alternative com o HTML num multipart/mixed com
  // o PDF; attach 'pdf' = a mensagem inteira é o PDF (scanner)
  const structure = (m) =>
    m.attach === 'pdf'
      ? PDF_PART
      : m.attach === 'alternative'
        ? `(${TEXT_PART}(${HTML_PART}${PDF_PART} "MIXED" ("BOUNDARY" "y") NIL NIL NIL) "ALTERNATIVE" ("BOUNDARY" "x") NIL NIL NIL)`
        : m.attach
          ? `(${TEXT_PART}${PDF_PART} "MIXED" ("BOUNDARY" "x") NIL NIL NIL)`
          : m.mixed
            ? `(${TEXT_PART} "MIXED" ("BOUNDARY" "x") NIL NIL NIL)`
            : TEXT_PART;
  const contentType = (m) => (m.attach === 'pdf' ? 'application/pdf' : m.attach === 'alternative' ? 'multipart/alternative; boundary="x"' : m.mixed ? 'multipart/mixed; boundary="x"' : 'text/plain; charset=utf-8');

  srv.add = (folderName, { subject, messageId = `<${crypto.randomUUID()}@exemplo.com>`, seen = false, raw = null, flags = [], references = null, thrid = null, mixed = false, attach = false, to = null, cc = null, bcc = null, inReplyTo = null, body = null, from = null }) => {
    const f = folders.get(folderName);
    const m = { uid: f.uidNext++, subject, messageId, flags: new Set([...(seen ? ['\\Seen'] : []), ...flags]), raw, references, thrid, mixed: mixed || attach === true, attach, to, cc, bcc, inReplyTo, body, from };
    f.msgs.push(m);
    for (const c of srv.conns) {
      if (!c.closed && c.selected === folderName) {
        c.exists = f.msgs.length;
        c.write(`* ${c.exists} EXISTS`);
      }
    }
    return m;
  };

  const server = tls.createServer({ key, cert }, (sock) => {
    const c = { id: ++nextConn, sock, authed: false, closed: false, selected: null, exists: 0, idleTag: null, literal: null };
    srv.conns.add(c);
    c.write = (l) => {
      if (!c.closed) sock.write(`${l}\r\n`);
    };
    sock.on('error', () => {});
    sock.on('close', () => {
      c.closed = true;
      if (c.pendingTimer) clearTimeout(c.pendingTimer); // APPEND que não respondeu: não grava (a conexão já era)
    });
    const log = (cmd, line, len) => srv.log.push({ at: Date.now(), conn: c.id, cmd, line, len });
    c.write(`* OK [CAPABILITY ${CAPS}] pronto`);
    let buf = Buffer.alloc(0);
    sock.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      for (;;) {
        if (c.literal) {
          // Literal do APPEND (+ o CRLF que fecha a linha do comando)
          if (buf.length < c.literal.size + 2) return;
          const raw = buf.subarray(0, c.literal.size);
          buf = buf.subarray(c.literal.size + 2);
          const { tag, folder } = c.literal;
          c.literal = null;
          appendReceived(c, tag, folder, Buffer.from(raw));
          continue;
        }
        const i = buf.indexOf('\n');
        if (i < 0) return;
        const line = buf.subarray(0, i).toString('latin1').replace(/\r$/, '');
        buf = buf.subarray(i + 1);
        handle(c, line, log);
      }
    });
  });

  function appendReceived(c, tag, folderName, raw) {
    const n = srv.appends++;
    const plan = appendPlan[n] || { delay: 0, mode: 'ok' };
    const text = raw.toString('latin1');
    const mid = (/^message-id:\s*(<[^>\r\n]+>)/im.exec(text) || [])[1] || '';
    const subject = (/^subject:\s*([^\r\n]*)/im.exec(text) || [])[1] || '';
    const commit = () => {
      srv.add(folderName, { subject, messageId: mid, seen: true, raw });
      srv.appendsDone++;
    };
    srv.log.push({ at: Date.now(), conn: c.id, cmd: 'APPEND-RECEBIDO', line: `${raw.length} bytes, plano ${plan.mode}` });
    if (plan.mode === 'drop') {
      c.sock.destroy();
      return;
    }
    if (plan.mode === 'commit-drop') {
      commit();
      c.sock.destroy();
      return;
    }
    c.pendingTimer = setTimeout(() => {
      c.pendingTimer = null;
      if (c.closed) return;
      commit();
      srv.log.push({ at: Date.now(), conn: c.id, cmd: 'APPEND-OK', line: '' });
      const f = folders.get(folderName);
      c.write(`${tag} OK [APPENDUID 7 ${f.uidNext - 1}] gravado`);
    }, plan.delay || 0);
  }

  // Conversas (1.6.0, threadSearch): o SEARCH inteiro avaliado de verdade — OR/NOT/parênteses, HEADER Message-ID/
  // In-Reply-To/References (contém, sem diferenciar maiúsculas), X-GM-THRID/THREADID, UID, UNSEEN/SEEN/FLAGGED,
  // KEYWORD; o resto (texto, datas) acha tudo. srv.searchLines guarda as linhas inteiras.
  srv.searchLines = [];
  function threadPredicate(crit) {
    const tokens = [];
    const re = /\s*(?:(\()|(\))|"((?:[^"\\]|\\.)*)"|([^\s()"]+))/gy;
    for (let mt = re.exec(crit); mt && mt[0]; mt = re.exec(crit)) tokens.push(mt[1] || mt[2] || (mt[3] !== undefined ? { q: mt[3].replace(/\\(.)/g, '$1') } : mt[4]));
    let i = 0;
    const val = () => {
      const t = tokens[i++];
      return t && typeof t === 'object' ? t.q : String(t || '');
    };
    const header = (m, field) => {
      const name = field.toLowerCase();
      if (name === 'message-id') return m.messageId || '';
      if (name === 'in-reply-to') return m.inReplyTo || '';
      if (name === 'references') return m.references || '';
      if (name === 'subject') return m.subject || '';
      if (name === 'content-type') return contentType(m);
      return '';
    };
    // addrSearch: FROM/TO/CC/BCC como o Dovecot (contém, no nome e no endereço; sem to = a Ana)
    const addrs = (m, field) => (field === 'from' ? m.from || DEFAULT_FROM : field === 'to' ? m.to || [['Ana', 'ana', 'palette.test']] : m[field] || []);
    const seq = () => {
      const out = [];
      while (i < tokens.length && tokens[i] !== ')') out.push(key());
      return (m, ctx) => out.every((p) => p(m, ctx));
    };
    function key() {
      const t = tokens[i++];
      if (t === '(') {
        const inner = seq();
        i++; // ')'
        return inner;
      }
      const k = typeof t === 'string' ? t.toUpperCase() : '';
      if (k === 'OR') {
        const a = key();
        const b = key();
        return (m, ctx) => a(m, ctx) || b(m, ctx);
      }
      if (k === 'NOT') {
        const a = key();
        return (m, ctx) => !a(m, ctx);
      }
      if (k === 'HEADER') {
        const field = val();
        const value = val().toLowerCase();
        return (m) => header(m, field).toLowerCase().includes(value);
      }
      if (k === 'X-GM-THRID' || k === 'THREADID') {
        const id = val();
        return (m) => !!m.thrid && String(m.thrid) === id;
      }
      if (k === 'UID') {
        const set = val();
        return (m, ctx) => inSet(m.uid, set, ctx.max);
      }
      if (k === 'KEYWORD') {
        const kw = val();
        return (m) => m.flags.has(kw);
      }
      if (addrSearch && ['FROM', 'TO', 'CC', 'BCC'].includes(k)) {
        const v = val().toLowerCase();
        const field = k.toLowerCase();
        return (m) => addrs(m, field).some(([n, u, h]) => `${n || ''} ${u}@${h}`.toLowerCase().includes(v));
      }
      if (k === 'UNSEEN') return (m) => !m.flags.has('\\Seen');
      if (k === 'SEEN') return (m) => m.flags.has('\\Seen');
      if (k === 'FLAGGED') return (m) => m.flags.has('\\Flagged');
      if (k === 'DRAFT') return (m) => m.flags.has('\\Draft');
      if (['SUBJECT', 'BODY', 'TEXT', 'FROM', 'TO', 'CC', 'BCC', 'SINCE', 'BEFORE', 'ON', 'SENTSINCE', 'SENTBEFORE', 'X-GM-RAW', 'LARGER', 'SMALLER', 'CHARSET'].includes(k)) {
        val();
        return () => true;
      }
      return () => true;
    }
    const all = seq();
    return all;
  }

  function search(c, crit, byUid) {
    const f = folders.get(c.selected);
    const max = f.msgs.length ? f.msgs[f.msgs.length - 1].uid : 0;
    if (threadSearch) {
      srv.searchLines.push({ folder: c.selected, line: crit });
      const pred = threadPredicate(crit);
      return f.msgs.filter((m) => pred(m, { max })).map((m) => (byUid ? m.uid : f.msgs.indexOf(m) + 1));
    }
    let list = f.msgs.slice();
    const bareSeq = /^\s*([\d:*,]+)\s*$/.exec(crit);
    if (seqSearch && bareSeq) list = list.filter((m) => inSet(f.msgs.indexOf(m) + 1, bareSeq[1], f.msgs.length));
    const uidRange = /\bUID\s+([\d:*,]+)/i.exec(crit);
    if (uidRange) list = list.filter((m) => inSet(m.uid, uidRange[1], max));
    if (/\bUNSEEN\b/i.test(crit)) list = list.filter((m) => !m.flags.has('\\Seen'));
    const header = /\bHEADER\s+"?message-id"?\s+("(?:[^"\\]|\\.)*"|\S+)/i.exec(crit);
    if (header) list = list.filter((m) => m.messageId === unquote(header[1]));
    if (/\bFLAGGED\b/i.test(crit)) list = list.filter((m) => m.flags.has('\\Flagged'));
    const kw = /\bKEYWORD\s+(\S+)/i.exec(crit);
    if (kw) list = list.filter((m) => m.flags.has(kw[1]));
    if (/\bHEADER\s+"?content-type"?\s+"?multipart\/mixed"?/i.test(crit)) list = list.filter((m) => m.mixed);
    if (/\bX-GM-RAW\s+"?has:attachment"?/i.test(crit)) list = list.filter((m) => m.attach);
    return list.map((m) => (byUid ? m.uid : f.msgs.indexOf(m) + 1));
  }

  /** As mensagens do conjunto (UIDs ou números de sequência) na pasta selecionada. */
  const pick = (f, set, byUid) => {
    const max = byUid ? (f.msgs.length ? f.msgs[f.msgs.length - 1].uid : 0) : f.msgs.length;
    return f.msgs.filter((y, i) => inSet(byUid ? y.uid : i + 1, set, max));
  };

  function handle(c, line, log) {
    if (srv.maxLine && line.length > srv.maxLine) {
      srv.log.push({ at: Date.now(), conn: c.id, cmd: 'LINHA-LONGA', line: String(line.length) });
      c.write(`${line.split(' ')[0]} BAD Error in IMAP command: Too long argument.`);
      return;
    }
    if (c.idleTag && /^DONE$/i.test(line)) {
      c.write(`${c.idleTag} OK idle feito`);
      c.idleTag = null;
      return;
    }
    const m = /^(\S+)\s+(UID\s+)?(\S+)\s*(.*)$/i.exec(line);
    if (!m) return;
    const tag = m[1];
    const byUid = !!m[2];
    const cmd = `${byUid ? 'UID ' : ''}${m[3].toUpperCase()}`;
    const rest = m[4] || '';
    log(cmd, cmd === 'LOGIN' ? 'LOGIN ***' : line.slice(tag.length + 1, 200), line.length);
    const f = c.selected ? folders.get(c.selected) : null;
    switch (cmd) {
      case 'CAPABILITY':
        c.write(`* CAPABILITY ${CAPS}`);
        c.write(`${tag} OK`);
        return;
      case 'LOGIN':
        logins++;
        if (loginDelays[logins]) {
          // Responde só depois de um tempo (o que loginReplies disser, ou OK)
          const n = logins;
          srv.log.push({ at: Date.now(), conn: c.id, cmd: 'LOGIN-ATRASADO', line: String(n) });
          setTimeout(() => {
            if (c.closed) return;
            if (loginReplies[n]) {
              srv.refusedLogins++;
              c.write(`${tag} ${loginReplies[n]}`);
              return;
            }
            c.authed = true;
            c.write(`${tag} OK [CAPABILITY ${CAPS}] logado`);
          }, loginDelays[n]);
          return;
        }
        if (loginReplies[logins]) {
          srv.refusedLogins++;
          c.write(`${tag} ${loginReplies[logins]}`);
          return;
        }
        if (maxConnections && authed() >= maxConnections) {
          srv.refusedLogins++;
          c.write(`${tag} ${limitReply}`);
          return;
        }
        c.authed = true;
        c.write(`${tag} OK [CAPABILITY ${CAPS}] logado`);
        return;
      case 'LIST':
      case 'LSUB':
        if (listReturnBad && /\bRETURN\b/i.test(rest)) {
          c.write(`${tag} BAD opções de LIST desconhecidas`);
          return;
        }
        if (/""\s+""\s*$/.test(rest)) {
          // LIST "" "": só o delimitador e a raiz (o imapflow sem NAMESPACE deduz o prefixo daqui)
          c.write(`* ${cmd} (\\Noselect) ${quote(delimiter)} ""`);
          c.write(`${tag} OK`);
          return;
        }
        {
          // Nome exato (sem curinga): só essa pasta, se existir com esse nome como vai na linha
          const pattern = unquote((/^("(?:[^"\\]|\\.)*"|\S+)\s+("(?:[^"\\]|\\.)*"|\S+)/.exec(rest) || [])[2]);
          const exact = pattern && !/[*%]/.test(pattern);
          for (const x of folders.values()) {
            if (exact && x.name !== pattern) continue;
            const attrs = [...x.flags, childrenOf(x.name).length ? '\\HasChildren' : '\\HasNoChildren', ...(x.special ? [x.special] : [])];
            c.write(`* ${cmd} (${attrs.join(' ')}) ${quote(delimiter)} ${atomName(x.name)}`);
          }
        }
        c.write(`${tag} OK`);
        return;
      case 'STATUS': {
        const name = unquote((/^("(?:[^"\\]|\\.)*"|\S+)/.exec(rest) || [])[1]);
        const x = folders.get(name);
        const reply = () => {
          if (!x) {
            c.write(`${tag} NO [NONEXISTENT] não existe`);
            return;
          }
          const unseen = x.msgs.filter((y) => !y.flags.has('\\Seen')).length;
          c.write(`* STATUS ${quote(x.name)} (MESSAGES ${x.msgs.length} UNSEEN ${unseen} UIDNEXT ${x.uidNext} UIDVALIDITY ${srv.uidValidity})`);
          c.write(`${tag} OK`);
        };
        if (statusDelay) setTimeout(reply, statusDelay);
        else reply();
        return;
      }
      case 'SELECT':
      case 'EXAMINE': {
        const name = unquote(rest);
        const x = folders.get(name);
        if (!x) {
          c.write(`${tag} NO [NONEXISTENT] não existe`);
          return;
        }
        c.selected = name;
        c.exists = x.msgs.length;
        c.write('* FLAGS (\\Seen \\Answered \\Flagged \\Deleted \\Draft)');
        if (srv.permanentFlags) c.write(`* OK [PERMANENTFLAGS ${srv.permanentFlags}] ok`);
        c.write(`* ${x.msgs.length} EXISTS`);
        c.write('* 0 RECENT');
        c.write(`* OK [UIDVALIDITY ${srv.uidValidity}] uv`);
        c.write(`* OK [UIDNEXT ${x.uidNext}] next`);
        c.write(`${tag} OK [${cmd === 'SELECT' && !srv.selectReadOnly ? 'READ-WRITE' : 'READ-ONLY'}] ok`);
        return;
      }
      case 'IDLE':
        c.idleTag = tag;
        c.write('+ idling');
        return;
      case 'SEARCH':
      case 'UID SEARCH':
        if (!f) {
          c.write(`${tag} BAD sem pasta`);
          return;
        }
        if (dropSearchArmed && dropSearchArmed.test(rest)) {
          dropSearchArmed = null;
          srv.log.push({ at: Date.now(), conn: c.id, cmd: 'SEARCH-DERRUBADO', line: '' });
          c.sock.destroy();
          return;
        }
        if (searchNo && searchNo.re.test(rest)) {
          // Recusa com código (ex.: [BADCHARSET]): antes do literal, se houver (sem o "+", como um servidor de verdade)
          srv.log.push({ at: Date.now(), conn: c.id, cmd: 'SEARCH-NO', line: '' });
          c.write(`${tag} ${searchNo.reply}`);
          return;
        }
        if (searchBad && searchBad.test(rest)) {
          srv.log.push({ at: Date.now(), conn: c.id, cmd: 'SEARCH-BAD', line: '' });
          c.write(`${tag} BAD critério de busca desconhecido`);
          return;
        }
        if (byeOnSearch && /SUBJECT/i.test(rest)) {
          srv.byes++;
          srv.log.push({ at: Date.now(), conn: c.id, cmd: 'SEARCH-BYE', line: '' });
          c.write('* BYE Internal error occurred. Refer to server log for more information.');
          c.sock.end();
          return;
        }
        if (searchDelay && c.selected === searchDelay.folder) {
          // Busca lenta nesta pasta (Courier sem índice): responde depois de ms
          const found = search(c, rest, byUid);
          setTimeout(() => {
            c.write(`* SEARCH${found.map((n) => ` ${n}`).join('')}`);
            c.write(`${tag} OK`);
          }, searchDelay.ms);
          return;
        }
        c.write(`* SEARCH${search(c, rest, byUid).map((n) => ` ${n}`).join('')}`);
        c.write(`${tag} OK`);
        return;
      case 'FETCH':
      case 'UID FETCH': {
        if (!f) {
          c.write(`${tag} BAD sem pasta`);
          return;
        }
        const set = rest.split(' ')[0];
        const max = byUid ? (f.msgs.length ? f.msgs[f.msgs.length - 1].uid : 0) : f.msgs.length;
        const rows = f.msgs.filter((x, i) => inSet(byUid ? x.uid : i + 1, set, max));
        const wantsEnvelope = /ENVELOPE/i.test(rest);
        if (byeOnFetchUid && wantsEnvelope && rows.some((x) => x.uid === byeOnFetchUid)) {
          // As linhas antes da mensagem danificada saem; nela o servidor desiste da sessão
          for (const x of rows) {
            if (x.uid === byeOnFetchUid) break;
            c.write(`* ${f.msgs.indexOf(x) + 1} FETCH (UID ${x.uid} FLAGS ${flagList(x)} ENVELOPE ${envelope(x)})`);
          }
          srv.byes++;
          srv.log.push({ at: Date.now(), conn: c.id, cmd: 'FETCH-BYE', line: '' });
          c.write('* BYE Internal error occurred. Refer to server log for more information.');
          c.sock.end();
          return;
        }
        if (dropArmed && wantsEnvelope && rows.some((x) => x.uid === dropArmed)) {
          dropArmed = null;
          srv.log.push({ at: Date.now(), conn: c.id, cmd: 'FETCH-DERRUBADO', line: '' });
          c.sock.destroy();
          return;
        }
        if (fetchReply && (wantsEnvelope || fetchReplyAll)) {
          srv.fetchRefused++;
          c.write(`${tag} ${fetchReply}`);
          return;
        }
        // Parte do corpo (o trecho da conversa: BODY.PEEK[1]<0.2048>); bodyPartNo = o servidor recusa
        const partReq = /BODY(?:\.PEEK)?\[(\d+(?:\.\d+)*)\](?:<(\d+)\.(\d+)>)?/i.exec(rest);
        if (partReq && bodyPartNo) {
          srv.log.push({ at: Date.now(), conn: c.id, cmd: 'FETCH-PARTE-NO', line: '' });
          c.write(`${tag} NO [SERVERBUG] Error fetching body part`);
          return;
        }
        const refusedHere = (x) => poisonSet.has(x.uid) && (wantsEnvelope || refuseUidOnly);
        if (poisonMode === 'silent' && rows.some(refusedHere)) {
          srv.fetchRefused++;
          c.write(`${tag} NO Some messages could not be FETCHed (Failure)`);
          return;
        }
        let poisoned = false;
        for (const x of rows) {
          if (refusedHere(x)) {
            poisoned = true;
            if (poisonMode === 'abort') break;
            continue;
          }
          const parts = [`UID ${x.uid}`];
          if (/FLAGS/i.test(rest)) parts.push(`FLAGS ${flagList(x)}`);
          if (wantsEnvelope) parts.push(`ENVELOPE ${envelope(x)}`);
          if (/X-GM-THRID/i.test(rest) && x.thrid) parts.push(`X-GM-THRID ${x.thrid}`);
          if (/BODYSTRUCTURE/i.test(rest)) parts.push(`BODYSTRUCTURE ${structure(x)}`);
          if (/BODY(?:\.PEEK)?\[\]/i.test(rest)) {
            // Mensagem inteira (abrir): a gravada pelo APPEND, ou uma mínima com o assunto (ASCII nos testes)
            const raw = x.raw ? x.raw.toString('latin1') : `Message-ID: ${x.messageId}\r\nSubject: ${x.subject}\r\nFrom: Fulano <fulano@exemplo.com>\r\nTo: ana@palette.test\r\nDate: Mon, 1 Dec 2026 10:00:00 +0000\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nTexto.\r\n`;
            parts.push(`BODY[] {${Buffer.byteLength(raw)}}\r\n${raw}`);
          }
          if (/HEADER\.FIELDS \(REFERENCES\)/i.test(rest)) {
            const h = x.references ? `References: ${x.references}\r\n\r\n` : '\r\n';
            parts.push(`BODY[HEADER.FIELDS (REFERENCES)] {${Buffer.byteLength(h)}}\r\n${h}`);
          }
          if (partReq) {
            const start = partReq[2] ? Number(partReq[2]) : 0;
            const text = Buffer.from(x.body || `Texto ${x.uid}.`, 'utf8');
            const chunk = partReq[3] ? text.subarray(start, start + Number(partReq[3])) : text;
            parts.push(`BODY[${partReq[1]}]${partReq[2] ? `<${start}>` : ''} {${chunk.length}}\r\n${chunk.toString('latin1')}`);
          }
          c.write(`* ${f.msgs.indexOf(x) + 1} FETCH (${parts.join(' ')})`);
        }
        if (poisoned) {
          srv.fetchRefused++;
          c.write(`${tag} NO Some messages could not be FETCHed (Failure)`);
        } else c.write(`${tag} OK`);
        return;
      }
      case 'UID STORE': {
        const sm = /^(\S+)\s+([+-]?)FLAGS(\.SILENT)?\s+\(([^)]*)\)/i.exec(rest);
        if (!f || !sm) {
          c.write(`${tag} BAD`);
          return;
        }
        if (storeReply && storeReply.re.test(rest)) {
          srv.log.push({ at: Date.now(), conn: c.id, cmd: 'STORE-RECUSADO', line: '' });
          c.write(`${tag} ${storeReply.reply}`);
          return;
        }
        if (throttleArmed && /\\Deleted/i.test(rest)) {
          throttleArmed = false;
          srv.log.push({ at: Date.now(), conn: c.id, cmd: 'STORE-THROTTLED', line: rest.split(' ')[0] });
          c.write(`${tag} NO [THROTTLED] Too many commands, slow down`);
          return;
        }
        const max = f.msgs.length ? f.msgs[f.msgs.length - 1].uid : 0;
        // dropKeywords: responde OK e não guarda palavra-chave nenhuma (servidor que ignora o que não conhece)
        const flags = sm[4].split(/\s+/).filter(Boolean).filter((fl) => !(dropKeywords && sm[2] !== '-' && !fl.startsWith('\\')));
        const hit = f.msgs.filter((y) => inSet(y.uid, sm[1], max));
        for (const x of hit) {
          if (sm[2] === '-') flags.forEach((fl) => x.flags.delete(fl));
          else if (sm[2] === '+') flags.forEach((fl) => x.flags.add(fl));
          else x.flags = new Set(flags);
          if (!sm[3]) c.write(`* ${f.msgs.indexOf(x) + 1} FETCH (UID ${x.uid} FLAGS ${flagList(x)})`);
        }
        if (srv.onStore) srv.onStore(srv, c.selected);
        if (storeDelayPerUid > 0) setTimeout(() => c.write(`${tag} OK`), Math.round(hit.length * storeDelayPerUid));
        else c.write(`${tag} OK`);
        return;
      }
      case 'UID MOVE':
      case 'MOVE': {
        // MOVE por UID (mover mensagens; apagar pasta: '1:<maior UID>' para a Lixeira) ou por número de sequência
        const mm = /^(\S+)\s+(.+)$/.exec(rest);
        const dest = mm && folders.get(unquote(mm[2]));
        if (dropMoveArmed && f && dest) {
          dropMoveArmed = false;
          srv.log.push({ at: Date.now(), conn: c.id, cmd: 'MOVE-DERRUBADO', line: '' });
          c.sock.destroy();
          return;
        }
        if (!f || !dest) {
          c.write(`${tag} NO [TRYCREATE] não existe`);
          return;
        }
        const moving = pick(f, mm[1], byUid);
        const seqs = moving.map((y) => f.msgs.indexOf(y) + 1);
        const newUids = moving.map((y) => {
          const copy = { ...y, uid: dest.uidNext++, flags: new Set(y.flags) };
          dest.msgs.push(copy);
          return copy.uid;
        });
        if (moving.length && copyUid) c.write(`* OK [COPYUID ${copyUidOf(moving, newUids)}] movidas`);
        f.msgs = f.msgs.filter((y) => !moving.includes(y));
        for (const sq of seqs.sort((a, b) => b - a)) c.write(`* ${sq} EXPUNGE`);
        c.exists = f.msgs.length;
        srv.moves++;
        c.write(`${tag} OK movidas`);
        if (onMove) onMove(srv, c.selected, srv.moves);
        return;
      }
      case 'UID COPY':
      case 'COPY': {
        // Servidor sem MOVE: o imapflow copia, marca \Deleted e apaga (EXPUNGE). srv.onCopy roda antes do OK (o EXISTS
        // de quem chega no meio sai antes da resposta, como num servidor de verdade)
        const mm = /^(\S+)\s+(.+)$/.exec(rest);
        const dest = mm && folders.get(unquote(mm[2]));
        if (!f || !dest) {
          c.write(`${tag} NO [TRYCREATE] não existe`);
          return;
        }
        const copying = pick(f, mm[1], byUid);
        const newUids = copying.map((y) => {
          const copy = { ...y, uid: dest.uidNext++, flags: new Set(y.flags) };
          dest.msgs.push(copy);
          return copy.uid;
        });
        srv.copies++;
        if (srv.onCopy) srv.onCopy(srv, c.selected);
        c.write(`${tag} OK ${copying.length && copyUid ? `[COPYUID ${copyUidOf(copying, newUids)}] ` : ''}copiadas`);
        return;
      }
      case 'STORE': {
        const sm = /^(\S+)\s+([+-]?)FLAGS(\.SILENT)?\s+\(([^)]*)\)/i.exec(rest);
        if (!f || !sm) {
          c.write(`${tag} BAD`);
          return;
        }
        const flags = sm[4].split(/\s+/).filter(Boolean);
        for (const x of pick(f, sm[1], false)) {
          if (sm[2] === '-') flags.forEach((fl) => x.flags.delete(fl));
          else if (sm[2] === '+') flags.forEach((fl) => x.flags.add(fl));
          else x.flags = new Set(flags);
          if (!sm[3]) c.write(`* ${f.msgs.indexOf(x) + 1} FETCH (FLAGS ${flagList(x)})`);
        }
        c.write(`${tag} OK`);
        return;
      }
      case 'UID EXPUNGE':
      case 'EXPUNGE': {
        // Sem UID: todas as \Deleted da pasta; com UID (UIDPLUS): só as do conjunto
        if (!f) {
          c.write(`${tag} BAD`);
          return;
        }
        if (dropExpungeArmed) {
          dropExpungeArmed = false;
          srv.log.push({ at: Date.now(), conn: c.id, cmd: 'EXPUNGE-DERRUBADO', line: '' });
          c.sock.destroy();
          return;
        }
        if (srv.expungeNoop) {
          c.write(`${tag} OK`);
          return;
        }
        const only = byUid ? new Set(pick(f, rest.trim(), true)) : null;
        const going = new Set(f.msgs.filter((x) => x.flags.has('\\Deleted') && (!only || only.has(x))));
        const seqs = [];
        f.msgs.forEach((x, i) => going.has(x) && seqs.push(i + 1));
        f.msgs = f.msgs.filter((x) => !going.has(x));
        for (const sq of seqs.sort((a, b) => b - a)) c.write(`* ${sq} EXPUNGE`);
        c.exists = f.msgs.length;
        c.write(`${tag} OK`);
        return;
      }
      case 'NAMESPACE':
        c.write(`* NAMESPACE ${namespace || 'NIL'} NIL NIL`);
        c.write(`${tag} OK`);
        return;
      case 'CREATE': {
        const name = unquote(rest);
        const reply = forced('CREATE', name);
        const cut = name.lastIndexOf(delimiter);
        const parent = cut > 0 ? folders.get(name.slice(0, cut)) : null;
        if (reply === 'SEM-RESPOSTA') {
          // O servidor cria e a resposta nunca chega (prazo estourado do lado do app)
          folders.set(name, { name, special: null, flags: [], uidNext: 1, msgs: [] });
          return;
        }
        if (reply) c.write(`${tag} ${reply}`);
        else if (folders.has(name)) c.write(`${tag} NO [ALREADYEXISTS] Mailbox already exists`);
        else if (parent && parent.flags.includes('\\NoInferiors')) c.write(`${tag} NO [CANNOT] Mailbox has no inferiors`);
        else {
          folders.set(name, { name, special: null, flags: [], uidNext: 1, msgs: [] });
          c.write(`${tag} OK criada`);
        }
        return;
      }
      case 'RENAME': {
        const rm = /^("(?:[^"\\]|\\.)*"|\S+)\s+("(?:[^"\\]|\\.)*"|\S+)$/.exec(rest);
        const from = rm ? unquote(rm[1]) : '';
        const to = rm ? unquote(rm[2]) : '';
        const reply = forced('RENAME', from);
        if (reply) c.write(`${tag} ${reply}`);
        else if (!folders.has(from)) c.write(`${tag} NO [NONEXISTENT] Mailbox doesn't exist`);
        else if (folders.has(to)) c.write(`${tag} NO [ALREADYEXISTS] Target mailbox already exists`);
        else if (to.startsWith(from + delimiter)) c.write(`${tag} NO [CANNOT] Can't rename mailbox under its own child`);
        else {
          for (const name of [from, ...childrenOf(from)]) {
            const x = folders.get(name);
            folders.delete(name);
            x.name = to + name.slice(from.length);
            folders.set(x.name, x);
            for (const k of srv.conns) if (k.selected === name) k.selected = x.name;
          }
          c.write(`${tag} OK renomeada`);
        }
        return;
      }
      case 'DELETE': {
        const name = unquote(rest);
        const reply = forced('DELETE', name);
        const run = () => {
          if (c.closed) return;
          if (!folders.has(name)) c.write(`${tag} NO [NONEXISTENT] Mailbox doesn't exist`);
          else if (childrenOf(name).length) c.write(`${tag} NO Mailbox has children, delete them first`);
          else {
            srv.log.push({ at: Date.now(), conn: c.id, cmd: 'DELETE-SELECIONADA', line: c.selected === name ? 'sim' : 'não' });
            folders.delete(name);
            for (const k of srv.conns) if (k.selected === name) k.selected = null;
            c.write(`${tag} OK apagada`);
          }
        };
        if (reply && typeof reply === 'object' && reply.delay) setTimeout(run, reply.delay);
        else if (reply) c.write(`${tag} ${reply}`);
        else run();
        return;
      }
      case 'SUBSCRIBE':
      case 'UNSUBSCRIBE':
        if (srv.hangSubscribe && cmd === 'SUBSCRIBE') {
          srv.log.push({ at: Date.now(), conn: c.id, cmd: 'SUBSCRIBE-PENDURADO', line: '' });
          return;
        }
        if (cmd === 'SUBSCRIBE') srv.subs.add(unquote(rest));
        else srv.subs.delete(unquote(rest));
        c.write(`${tag} OK`);
        return;
      case 'APPEND': {
        const am = /^("(?:[^"\\]|\\.)*"|\S+).*\{(\d+)\+?\}$/.exec(rest);
        const x = am && folders.get(unquote(am[1]));
        if (!x) {
          c.write(`${tag} NO [TRYCREATE] não existe`);
          return;
        }
        c.literal = { tag, folder: x.name, size: Number(am[2]) };
        c.write('+ pronto');
        return;
      }
      case 'LOGOUT':
        c.write('* BYE até logo');
        c.write(`${tag} OK`);
        c.sock.end();
        return;
      default:
        c.write(`${tag} OK`);
    }
  }

  srv.server = server;
  srv.listen = () => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve((srv.port = server.address().port))));
  srv.close = () => {
    for (const c of srv.conns) c.sock.destroy();
    server.close();
  };
  /** Conexões abertas e autenticadas agora. */
  srv.authedNow = authed;
  /** Linhas do log com o comando dado (ex.: 'UID STORE'). */
  srv.cmds = (cmd) => srv.log.filter((e) => e.cmd === cmd);
  return srv;
}

// ---------- servidor SMTP falso (aceita tudo, guarda só a contagem) ----------
function createSmtpServer({ key, cert, dataDelay = 0 }) {
  // messages: o DATA de cada envio (1.6.0); dataReplies/rcptReplies: respostas forçadas, uma por vez (50)
  const srv = { accepted: 0, dataEnded: 0, server: null, port: 0, messages: [], dataReplies: [], rcptReplies: [] };
  srv.server = tls.createServer({ key, cert }, (sock) => {
    sock.on('error', () => {});
    const w = (l) => sock.write(`${l}\r\n`);
    let buf = '';
    let data = false;
    let lines = [];
    w('220 teste ESMTP');
    sock.on('data', (d) => {
      buf += d.toString('latin1');
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).replace(/\r$/, '');
        buf = buf.slice(i + 1);
        if (data) {
          if (line !== '.') lines.push(line.startsWith('..') ? line.slice(1) : line);
          if (line === '.') {
            data = false;
            srv.messages.push(Buffer.from(`${lines.join('\r\n')}\r\n`, 'latin1'));
            lines = [];
            srv.dataEnded++;
            const forcedReply = srv.dataReplies.shift();
            setTimeout(() => {
              if (forcedReply) {
                w(forcedReply);
                return;
              }
              srv.accepted++;
              w('250 aceito');
            }, dataDelay);
          }
          continue;
        }
        const c = line.split(' ')[0].toUpperCase();
        if (c === 'EHLO') {
          w('250-teste');
          w('250 AUTH PLAIN LOGIN');
        } else if (c === 'AUTH') w('235 ok');
        else if (c === 'RCPT' && srv.rcptReplies.length) w(srv.rcptReplies.shift());
        else if (c === 'DATA') {
          data = true;
          w('354 manda');
        } else if (c === 'QUIT') {
          w('221 tchau');
          sock.end();
        } else w('250 ok');
      }
    });
  });
  srv.listen = () => new Promise((resolve) => srv.server.listen(0, '127.0.0.1', () => resolve((srv.port = srv.server.address().port))));
  srv.close = () => srv.server.close();
  return srv;
}

// ---------- motor ----------
const ENGINE_PATH = process.env.MAIL_ENGINE ? path.resolve(process.env.MAIL_ENGINE) : path.join(ROOT, 'src', 'mail', 'engine.js');
const { createEngine } = require(ENGINE_PATH);
const pending = new Map();
const events = [];
let seq = 0;
// env: o do worker.js (process.env); o caso 53 cria um com PALETTE_MAIL_CACHE_TTL_MS
const newEngine = (env = {}) =>
  createEngine({
    send: (msg) => {
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'result' && pending.has(msg.id)) {
        const resolve = pending.get(msg.id);
        pending.delete(msg.id);
        resolve({ ...msg, at: Date.now() });
      } else if (msg.type === 'event') events.push({ ...msg, at: Date.now() });
    },
    env,
  });
// let: o caso 47 troca o motor por outro (como o main recria o utilityProcess que caiu)
let engine = newEngine();
// A configuração de cada conta (a do último configure): a caixa que o plano do apagar pasta mostraria (1.7, w4-caixa)
const CONFIGS = new Map();
const boxNow = (id) => (CONFIGS.has(id) ? boxFor(CONFIGS.get(id)) : null);
function call(method, params = {}, timeout = 120000) {
  if (method === 'configure' && params.config) CONFIGS.set(params.account, params.config);
  const id = ++seq;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      resolve({ ok: false, error: { code: 'timeout', message: `${method} sem resposta em ${timeout / 1000} s` } });
    }, timeout);
    pending.set(id, (msg) => {
      clearTimeout(timer);
      resolve(msg);
    });
    engine.handle({ type: 'call', id, method, params });
  });
}
// Operação da tela como o main manda (service.js, mail:call): prazo do motor = agora + o que o main espera − 2 s, e o
// main desiste no tempo dele (aqui: { code: 'timeout' }). O teste vê o que a tela veria.
const MAIN_TIMEOUTS = { open: 60000, list: 60000, search: 60000, folders: 60000, renameFolder: 60000, markFolderRead: 60000, deleteFolder: 180000, contactsSeed: 60000, thread: 60000, emptyFolder: 60000 };
function screen(method, params) {
  const wait = MAIN_TIMEOUTS[method] || 30000;
  return call(method, { ...params, deadline: Date.now() + wait - 2000 }, wait);
}
const describe = (res) => (res.ok ? 'ok' : `${res.error.code}: ${res.error.message}`);
async function waitFor(pred, ms, step = 100) {
  const until = Date.now() + ms;
  for (;;) {
    const v = pred();
    if (v) return v;
    if (Date.now() >= until) return null;
    await delay(step);
  }
}
const eventsOf = (account, name, from = 0) => events.slice(from).filter((e) => e.account === account && e.name === name);
const statesOf = (account, from = 0) => eventsOf(account, 'state', from).map((e) => e.data.state + (e.data.retryIn ? `(${e.data.retryIn})` : '')).join('>');
const logsOf = (account, from = 0) => eventsOf(account, 'log', from).map((e) => String(e.data.message));

function accountConfig(cert, imap, smtp, sentSaved = false) {
  return {
    email: 'ana@palette.test',
    displayName: 'Ana Teste',
    imap: { host: 'localhost', port: imap.port, security: 'tls', user: 'ana' },
    smtp: { host: 'localhost', port: smtp ? smtp.port : 1, security: 'tls', user: 'ana' },
    pins: { imap: cert.pin, smtp: cert.pin },
    sentSaved,
  };
}
async function startAccount(id, cfg) {
  const mark = events.length;
  const r1 = await call('configure', { account: id, config: cfg, secret: { password: 'senha-de-teste' } });
  const r2 = await call('start', { account: id });
  const online = await waitFor(() => eventsOf(id, 'state', mark).find((e) => e.data.state === 'online'), 15000);
  return r1.ok && r2.ok && !!online;
}
const message = (subject, extra = {}) => ({
  to: [{ name: 'Bruno', address: 'bruno@palette.test' }],
  cc: [],
  bcc: [],
  subject,
  text: 'Texto do teste.\n',
  inReplyTo: null,
  references: [],
  attachments: [],
  forward: null,
  replyTo: null,
  ...extra,
});

// ---------- 0. erros (sem servidor) ----------
function unitChecks() {
  console.log('== 0. erros (sem servidor)');
  const E = require(path.join(path.dirname(ENGINE_PATH), 'errors.js'));
  const login = (code, text) => Object.assign(new Error('Command failed'), { authenticationFailed: true, responseStatus: 'NO', serverResponseCode: code || undefined, responseText: text });
  const bye = Object.assign(new Error('Connection not available'), { code: 'NoConnection', reason: 'Maximum number of connections from user+IP exceeded (mail_max_userip_connections=10)' });
  check(
    'limite de conexões: NO [UNAVAILABLE], Gmail [ALERT] Too many…, BYE do Dovecot',
    E.isConnectionLimit(login('UNAVAILABLE', 'Too many connections')) && E.isConnectionLimit(login('ALERT', 'Too many simultaneous connections. (Failure)')) && E.isConnectionLimit(bye),
  );
  const limitTexts = [
    login('UNAVAILABLE', 'Maximum number of connections from user+IP exceeded (mail_max_userip_connections=10)'),
    login(null, 'Too many open connections'),
    login(null, 'Too many concurrent connections'),
    login(null, 'Connection limit exceeded'),
    login('LIMIT', 'Mailbox busy'),
    login('INUSE', 'In use'),
    Object.assign(new Error('Connection not available'), { code: 'NoConnection', reason: '[LIMIT] Too busy' }),
  ];
  check('limite de conexões: textos do Dovecot/Cyrus, "connection limit", códigos [LIMIT]/[INUSE]', limitTexts.every((e) => E.isConnectionLimit(e)), limitTexts.filter((e) => !E.isConnectionLimit(e)).map((e) => e.responseText || e.reason));
  check('não é limite: senha errada, porta fechada', !E.isConnectionLimit(login('AUTHENTICATIONFAILED', 'Authentication failed.')) && !E.isConnectionLimit(Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })));
  // [UNAVAILABLE] sozinho é "subsistema fora" (RFC 5530), e "too many" sem "connections" é outra coisa
  const notLimit = [
    login('UNAVAILABLE', 'Temporary authentication failure. [mail.palette.test:2026-12-05 10:00:00]'),
    login('UNAVAILABLE', 'Temporary System Error'),
    login('UNAVAILABLE', ''),
    login('AUTHENTICATIONFAILED', 'Too many login failures'),
    login(null, 'Too many login failures'),
    login(null, 'Too many invalid IMAP commands'),
    Object.assign(new Error('Connection not available'), { code: 'NoConnection', reason: '[UNAVAILABLE] Server shutting down' }),
  ];
  check(
    'não é limite: [UNAVAILABLE] Temporary authentication failure / Temporary System Error, Too many login failures',
    notLimit.every((e) => !E.isConnectionLimit(e)),
    notLimit.filter((e) => E.isConnectionLimit(e)).map((e) => `${e.serverResponseCode || '-'} ${e.responseText || e.reason || ''}`),
  );
  // A classificação do login (D12) não muda: recusa passageira ou por limite = 'connect' (tenta de novo), nunca 'auth'
  const classes = [
    [login('UNAVAILABLE', 'Temporary authentication failure.'), 'connect'],
    [login('UNAVAILABLE', 'Temporary System Error'), 'connect'],
    [login('ALERT', 'Too many simultaneous connections. (Failure)'), 'connect'],
    [login(null, 'Too many login failures'), 'connect'],
    [login('LIMIT', 'x'), 'connect'],
    [login('INUSE', 'x'), 'connect'],
    [login('AUTHENTICATIONFAILED', 'Too many login failures'), 'auth'],
    [login('AUTHENTICATIONFAILED', 'Authentication failed.'), 'auth'],
  ];
  const wrong = classes.filter(([e, want]) => E.mapError(e, {}).code !== want).map(([e, want]) => `${e.serverResponseCode || '-'} ${e.responseText}: ${E.mapError(e, {}).code} ≠ ${want}`);
  check('classificação do login sem mudança (passageira = connect, credencial = auth)', !wrong.length, wrong);
  const cert = (code) => Object.assign(new Error('certificado'), { code });
  check(
    'certificado: sem pin → tls-untrusted, com pin → tls-pin (ctx.pinned; não há código próprio de fixação)',
    E.mapError(cert('DEPTH_ZERO_SELF_SIGNED_CERT'), { pinned: false }).code === 'tls-untrusted' &&
      E.mapError(cert('DEPTH_ZERO_SELF_SIGNED_CERT'), { pinned: true }).code === 'tls-pin' &&
      E.mapError(cert('ERR_PALETTE_PIN'), {}).code !== 'tls-pin',
  );
  const refused = Object.assign(new Error('Command failed'), { responseStatus: 'NO', responseText: 'Some messages could not be FETCHed (Failure)' });
  check('log de um NO do servidor: só o código, sem o texto', E.logCodes(refused) === 'NO', E.logCodes(refused));
}

// ---------- 1. mensagem envenenada ----------
async function poisonCase(cert) {
  console.log('== 1. FETCH recusado de uma mensagem (envenenada)');
  const imap = createImapServer({ ...cert, poisonUid: 5, dropFetchOnce: 8 });
  await imap.listen();
  for (let i = 1; i <= 4; i++) imap.add('INBOX', { subject: `Antiga ${i}`, seen: true });
  const A = 'borda-envenenada';
  check('vigia online', await startAccount(A, accountConfig(cert, imap, null)), statesOf(A));
  let mark = events.length;
  imap.add('INBOX', { subject: 'Envenenada' }); // UID 5: o FETCH dela sempre volta NO
  await waitFor(() => imap.fetchRefused >= 2, 6000); // a busca em lote e a busca dela sozinha
  imap.add('INBOX', { subject: 'Depois da envenenada' }); // UID 6
  const fresh = await waitFor(() => eventsOf(A, 'new', mark).find((e) => e.data.messages.some((m) => m.uid === 6)), 8000);
  check('mensagem seguinte vira new', !!fresh, eventsOf(A, 'new', mark).map((e) => e.data.messages.map((m) => m.uid)));
  check('a envenenada nunca vira new (pulada)', !eventsOf(A, 'new', mark).some((e) => e.data.messages.some((m) => m.uid === 5)));
  const skipLog = logsOf(A, mark).find((l) => /recusado\(s\) pelo servidor e pulado\(s\)/.test(l));
  check('log da mensagem pulada só com códigos', !!skipLog && !/Envenenada|FETCHed|fulano/i.test(skipLog), skipLog);
  // Reconexão (sono, rede): a sincronização não tropeça de novo na envenenada
  const refusedBefore = imap.fetchRefused;
  mark = events.length;
  const r = await call('reconnect', { account: A });
  const online = await waitFor(() => eventsOf(A, 'state', mark).find((e) => e.data.state === 'online'), 10000);
  await delay(500);
  check('reconexão chega a online (sem error)', r.ok && !!online && !/error|offline/.test(statesOf(A, mark)), statesOf(A, mark));
  check('a marca passou da envenenada (a reconexão não busca a 5 de novo)', imap.fetchRefused === refusedBefore, { antes: refusedBefore, depois: imap.fetchRefused });
  mark = events.length;
  imap.add('INBOX', { subject: 'Depois da reconexão' }); // UID 7
  check('depois da reconexão, a próxima vira new', !!(await waitFor(() => eventsOf(A, 'new', mark).find((e) => e.data.messages.some((m) => m.uid === 7)), 8000)));
  // Queda no meio do FETCH (passageira): a marca não anda e a mensagem vem na reconexão
  mark = events.length;
  imap.add('INBOX', { subject: 'Chegou na queda' }); // UID 8: o 1º FETCH dela derruba a conexão
  const caught = await waitFor(() => eventsOf(A, 'new', mark).find((e) => e.data.messages.some((m) => m.uid === 8)), 15000);
  check('queda no FETCH: a mensagem vem na reconexão (catchUp)', !!caught && caught.data.catchUp === true && imap.cmds('FETCH-DERRUBADO').length === 1, { new: caught && caught.data, estados: statesOf(A, mark) });
  check('e a conta volta a online', !!(await waitFor(() => eventsOf(A, 'state', mark).find((e) => e.data.state === 'online'), 10000)), statesOf(A, mark));
  // A mesma mensagem recusada não derruba a lista nem a busca da pasta (1.5.1: "Não foi possível carregar" ao abrir a
  // pasta): a página vem sem ela, com skipped, e a paginação passa por ela
  mark = events.length;
  const fetchesBefore = imap.cmds('FETCH').length + imap.cmds('UID FETCH').length;
  const all = await screen('list', { account: A, folder: 'INBOX', limit: 50 });
  const uidsOf = (res) => (res && res.ok ? res.value.messages.map((m) => m.uid) : null);
  const fetches = imap.cmds('FETCH').length + imap.cmds('UID FETCH').length - fetchesBefore;
  check(
    'lista da pasta com a recusada: ok, sem ela, skipped 1, fim sem cursor',
    all.ok && uidsOf(all).join(',') === '8,7,6,4,3,2,1' && all.value.skipped === 1 && all.value.nextCursor == null && all.value.total === 8,
    all.ok ? { uids: uidsOf(all), skipped: all.value.skipped, cursor: all.value.nextCursor } : describe(all),
  );
  check('isolar a recusada custa poucos comandos (o que chegou antes do NO fica)', all.ok && fetches <= 3, { ok: all.ok, fetches });
  const walk = async (limit) => {
    const seen = [];
    let cursor = null;
    let skipped = 0;
    let pages = 0;
    for (; pages < 12; pages++) {
      const res = await screen('list', { account: A, folder: 'INBOX', limit, cursor });
      if (!res.ok) return { erro: describe(res), seen, pages };
      seen.push(...uidsOf(res));
      skipped += res.value.skipped || 0;
      cursor = res.value.nextCursor;
      if (!cursor) break;
    }
    return { seen, skipped, pages: pages + 1, fim: !cursor };
  };
  for (const limit of [2, 1]) {
    const w = await walk(limit);
    check(`paginação com limit ${limit} atravessa a recusada (${limit === 1 ? 'página inteira pulada mantém o cursor' : 'página pela metade'})`, !w.erro && w.fim && (w.seen || []).join(',') === '8,7,6,4,3,2,1' && w.skipped === 1, w);
  }
  const found = await screen('search', { account: A, folder: 'INBOX', query: 'a', limit: 50 });
  check('busca que acha a recusada: ok sem ela (skipped 1)', found.ok && uidsOf(found).join(',') === '8,7,6,4,3,2,1' && found.value.skipped === 1, found.ok ? { uids: uidsOf(found), skipped: found.value.skipped } : describe(found));
  const listLogs = logsOf(A, mark).filter((l) => /^(lista|busca):/.test(l));
  const skipLines = listLogs.filter((l) => /recusada\(s\) pelo servidor e pulada\(s\)/.test(l));
  check(
    'log da lista/busca: pulada(s) só com códigos e o tipo da pasta',
    skipLines.length >= 2 && skipLines.every((l) => /\(NO; pasta especial; \d+ comandos\)/.test(l)) && !listLogs.some((l) => /Envenenada|FETCHed|fulano|Failure/i.test(l)),
    listLogs.slice(0, 4),
  );
  await call('forget', { account: A });
  imap.close();
}

// ---------- 13. BYE no meio da lista (Dovecot 2.3 com o arquivo da mensagem corrompido) ----------
async function byeCase(cert) {
  console.log('== 13. o servidor encerra a conexão (BYE) ao buscar uma mensagem da lista');
  const imap = createImapServer({ ...cert, byeOnFetchUid: 3 });
  await imap.listen();
  for (let i = 1; i <= 5; i++) imap.add('INBOX', { subject: `Pasta com mensagem danificada ${i}`, seen: true });
  imap.add('Archive', { subject: 'Arquivada', seen: true });
  const A = 'borda-bye';
  check('vigia online', await startAccount(A, accountConfig(cert, imap, null)), statesOf(A));
  const mark = events.length;
  const t = Date.now();
  const res = await screen('list', { account: A, folder: 'INBOX', limit: 50 });
  check(
    'lista: erro com o motivo (protocol), não "sem conexão"',
    !res.ok && res.error.code === 'protocol' && /encerrou a conexão/.test(res.error.message),
    `${describe(res)} em ${secs(Date.now() - t)}`,
  );
  await delay(1500);
  check('uma repetição só, sem laço de reconexões (2 BYE)', imap.byes === 2, { byes: imap.byes });
  const byeLogs = logsOf(A, mark).filter((l) => /BYE|repetição/.test(l));
  check('log distinto do BYE (sem o texto do servidor)', byeLogs.some((l) => /\(BYE\)/.test(l)) && byeLogs.some((l) => /de novo na repetição; sem nova tentativa/.test(l)) && !byeLogs.some((l) => /Internal error|danificada/i.test(l)), byeLogs);
  check('a conta continua online (o vigia não caiu)', !/offline|error/.test(statesOf(A, mark)), statesOf(A, mark));
  const other = await screen('list', { account: A, folder: 'Archive', limit: 50 });
  check('outra pasta abre normalmente depois', other.ok && other.value.messages.length === 1, describe(other));
  await call('forget', { account: A });
  imap.close();
}

// ---------- 14. Servidor sem LIST-STATUS, com muitas pastas e STATUS lento ----------
async function noListStatusCase(cert) {
  console.log('== 14. pastas sem LIST-STATUS: 150 pastas, STATUS lento');
  const extra = Array.from({ length: 150 }, (_, i) => `Etiqueta-${String(i).padStart(3, '0')}`);
  // "P&D" listada crua (sem o escape do mUTF-7: o imapflow pediria "P"); "Orçamentos" em mUTF-7 certo
  const imap = createImapServer({ ...cert, extraFolders: ['P&D', 'Or&AOc-amentos', ...extra], statusDelay: 400 });
  await imap.listen();
  for (let i = 1; i <= 3; i++) imap.add('INBOX', { subject: `Entrada ${i}`, seen: i > 1 });
  imap.add('Or&AOc-amentos', { subject: 'Orçamento 1', seen: true });
  const A = 'borda-sem-list-status';
  check('vigia online', await startAccount(A, accountConfig(cert, imap, null)), statesOf(A));
  const t = Date.now();
  const res = await screen('folders', { account: A });
  const ms = Date.now() - t;
  const list = res.ok ? res.value : [];
  const inbox = list.find((f) => f.special === 'inbox');
  const etiquetas = list.filter((f) => /^Etiqueta-/.test(f.path));
  const nulls = etiquetas.filter((f) => f.total === null).length;
  check('folders responde em menos de 15 s', res.ok && ms < 15000, `${describe(res)} em ${secs(ms)}`);
  check('contagem da Entrada (STATUS dela primeiro)', !!inbox && inbox.total === 3 && inbox.unseen === 1, inbox);
  const specials = list.filter((f) => f.special === 'sent' || f.special === 'archive');
  check('especiais com contagem; a maioria das outras sem número (null)', specials.length === 2 && specials.every((f) => f.total === 0) && etiquetas.length === 150 && nulls >= 100, { especiais: specials.map((f) => [f.path, f.total]), nulls, etiquetas: etiquetas.length });
  const pd = list.find((f) => f.name === 'P&D');
  check('nome fora do padrão ("P&D" sem escape): aparece, mas não abre', !!pd && pd.noselect === true && pd.unreachable === true && pd.path === 'P&D' && !list.some((f) => f.path === 'P' && !f.noselect), pd || list.slice(0, 8).map((f) => f.path));
  const orc = list.find((f) => f.path === 'Orçamentos');
  const opened = orc ? await screen('list', { account: A, folder: orc.path, limit: 50 }) : null;
  check('nome em mUTF-7 certo ("Orçamentos") abre e lista', !!orc && !orc.noselect && !!opened && opened.ok && opened.value.messages.length === 1, opened ? describe(opened) : list.slice(0, 8).map((f) => f.path));
  await call('forget', { account: A });
  imap.close();
}

// ---------- 15. isolar as recusadas: servidores que param na 1ª, que não mandam nada, muitas recusadas ----------
const uidsOfPage = (res) => (res && res.ok ? res.value.messages.map((m) => m.uid) : null);
// Percorre a lista (ou a busca, com method 'search' e o texto em extra) página a página até o fim
async function walkList(A, folder, limit, maxPages = 80, method = 'list', extra = {}) {
  const seen = [];
  let cursor = null;
  let skipped = 0;
  let pages = 0;
  let lost = false;
  for (; pages < maxPages; pages++) {
    const res = await screen(method, { account: A, folder, limit, cursor, ...extra });
    if (!res.ok) return { erro: describe(res), seen, pages, skipped };
    seen.push(...uidsOfPage(res));
    skipped += res.value.skipped || 0;
    lost = lost || !!res.value.cursorLost;
    cursor = res.value.nextCursor;
    if (!cursor) break;
  }
  return { seen, skipped, pages: pages + 1, fim: !cursor, lost };
}
const descending = (n, refused) => Array.from({ length: n }, (_, i) => n - i).filter((u) => !refused.has(u));

async function isolationScenario(cert, { label, mode, total, refused, limits = [50], firstMaxFetches = null }) {
  const imap = createImapServer({ ...cert, poisonUids: [...refused], poisonMode: mode });
  await imap.listen();
  for (let i = 1; i <= total; i++) imap.add('INBOX', { subject: `Pagina ${i}`, seen: true });
  const A = `borda-isolar-${mode}-${refused.size}`;
  check(`${label}: vigia online`, await startAccount(A, accountConfig(cert, imap, null)), statesOf(A));
  const mark = events.length;
  const want = descending(total, refused);
  const f0 = imap.fetches();
  const first = await screen('list', { account: A, folder: 'INBOX', limit: 50 });
  const fetches = imap.fetches() - f0;
  const top = Array.from({ length: Math.min(50, total) }, (_, i) => total - i);
  if (firstMaxFetches) {
    check(
      `${label}: 1ª página ok sem as recusadas, em até ${firstMaxFetches} FETCH`,
      first.ok && uidsOfPage(first).join(',') === top.filter((u) => !refused.has(u)).join(',') && first.value.skipped === top.filter((u) => refused.has(u)).length && fetches <= firstMaxFetches,
      first.ok ? { n: uidsOfPage(first).length, skipped: first.value.skipped, fetches } : describe(first),
    );
  } else {
    // Muitas recusadas: o limite de comandos chega; a página para acima das não tentadas (nenhuma boa some). Com a
    // página inteira recusada, a 1ª vem vazia, com as puladas contadas e o cursor para seguir
    const shown = first.ok ? uidsOfPage(first) : [];
    const progress = first.ok && (shown.length > 0 || (first.value.skipped > 0 && !!first.value.nextCursor));
    check(`${label}: 1ª página ok, só mensagens boas e das mais novas (ou só puladas e o cursor), em até 41 FETCH`, progress && shown.every((u) => !refused.has(u)) && shown.join(',') === want.slice(0, shown.length).join(',') && fetches <= 41, first.ok ? { n: shown.length, skipped: first.value.skipped, cursor: !!first.value.nextCursor, fetches } : describe(first));
  }
  for (const limit of limits) {
    const w = await walkList(A, 'INBOX', limit);
    check(
      `${label}: paginação (limit ${limit}) até o fim mostra todas as boas, uma vez, e conta cada recusada uma vez`,
      !w.erro && w.fim && !w.lost && w.seen.join(',') === want.join(',') && w.skipped === refused.size,
      { ...w, seen: w.seen.length, want: want.length, falta: want.filter((u) => !w.seen.includes(u)).slice(0, 8) },
    );
  }
  const found = await screen('search', { account: A, folder: 'INBOX', query: 'Pagina', limit: 50 });
  const searched = found.ok ? uidsOfPage(found) : [];
  // 1.6.0: a busca pagina como a lista — com o limite de comandos, a página para acima das não tentadas e o cursor
  // recomeça nelas (antes elas contavam como puladas)
  const stoppedAbove = found.ok && !!found.value.nextCursor && searched.length + found.value.skipped < Math.min(50, total);
  check(`${label}: busca ok, só boas (o que não veio conta em skipped ou fica para a próxima página)`, found.ok && searched.every((u) => !refused.has(u)) && (searched.length + found.value.skipped === Math.min(50, total) || stoppedAbove), found.ok ? { n: searched.length, skipped: found.value.skipped, cursor: !!found.value.nextCursor } : describe(found));
  const ws = await walkList(A, 'INBOX', 50, 80, 'search', { query: 'Pagina' });
  check(`${label}: busca paginada até o fim mostra todas as boas, uma vez, e conta cada recusada uma vez`, !ws.erro && ws.fim && ws.seen.join(',') === want.join(',') && ws.skipped === refused.size, { ...ws, seen: ws.seen.length, want: want.length, falta: want.filter((u) => !ws.seen.includes(u)).slice(0, 8) });
  const lines = logsOf(A, mark);
  check(`${label}: log sem a enxurrada de avisos do imapflow (um por FETCH recusado)`, lines.filter((l) => /^imap aviso: comando recusado/.test(l)).length === 0 && lines.some((l) => /recusada\(s\) pelo servidor e pulada\(s\) \(NO; pasta especial; \d+ comandos\)/.test(l)), lines.slice(0, 5));
  await call('forget', { account: A });
  imap.close();
}

async function isolationCase(cert) {
  console.log('== 15. isolar as recusadas (para na 1ª, NO sem linhas, muitas recusadas)');
  await isolationScenario(cert, { label: 'entrega as boas e NO no fim, 10 em 50', mode: 'stream', total: 60, refused: new Set([13, 18, 23, 28, 33, 38, 43, 48, 53, 58]), limits: [50, 7], firstMaxFetches: 1 });
  await isolationScenario(cert, { label: 'NO sem linhas, 1 recusada', mode: 'silent', total: 60, refused: new Set([37]), limits: [50, 7], firstMaxFetches: 15 });
  await isolationScenario(cert, { label: 'para na 1ª recusada, 1 recusada', mode: 'abort', total: 60, refused: new Set([37]), limits: [50, 7], firstMaxFetches: 5 });
  await isolationScenario(cert, { label: 'para na 1ª recusada, 10 em 50', mode: 'abort', total: 50, refused: new Set([3, 8, 13, 18, 23, 28, 33, 38, 43, 48]), firstMaxFetches: 36 });
  await isolationScenario(cert, { label: 'NO sem linhas, 40 de 50 recusadas', mode: 'silent', total: 60, refused: new Set(Array.from({ length: 50 }, (_, i) => i + 11).filter((u) => u % 5 !== 0)) });
  await isolationScenario(cert, { label: 'NO sem linhas, página inteira recusada', mode: 'silent', total: 60, refused: new Set(Array.from({ length: 50 }, (_, i) => i + 11)) });
}

// ---------- 16. cursor quando o servidor recusa até a UID da mensagem ----------
async function cursorFallbackCase(cert) {
  console.log('== 16. cursor: o servidor recusa até o FETCH só de UID da mensagem danificada');
  for (const seqSearch of [true, false]) {
    const imap = createImapServer({ ...cert, poisonUids: [5], refuseUidOnly: true, seqSearch });
    await imap.listen();
    for (let i = 1; i <= 8; i++) imap.add('INBOX', { subject: `Cursor ${i}`, seen: true });
    const A = `borda-cursor-${seqSearch ? 'com' : 'sem'}-seq`;
    check(`vigia online (${seqSearch ? 'com' : 'sem'} SEARCH por número)`, await startAccount(A, accountConfig(cert, imap, null)), statesOf(A));
    for (const limit of [2, 1, 4]) {
      const w = await walkList(A, 'INBOX', limit);
      check(
        `${seqSearch ? 'com' : 'sem'} SEARCH por número, limit ${limit}: todas as boas, a recusada contada uma vez, sem parar no meio`,
        !w.erro && w.fim && !w.lost && w.seen.join(',') === '8,7,6,4,3,2,1' && w.skipped === 1,
        w,
      );
    }
    await call('forget', { account: A });
    imap.close();
  }
}

// ---------- 17. recusa do comando inteiro: não isola ----------
async function commandRefusalCase(cert) {
  console.log('== 17. recusa do comando inteiro (pasta que sumiu, limite, comando quebrado): erro, sem isolar');
  const scenarios = [
    { label: 'NO [NONEXISTENT] em todo FETCH', fetchReply: 'NO [NONEXISTENT] Mailbox gone', code: 'not-found', max: 1 },
    { label: 'Gmail "Account exceeded command or bandwidth limits"', fetchReply: 'NO [ALERT] Account exceeded command or bandwidth limits. (Failure)', code: 'protocol', max: 1 },
    { label: 'NO [THROTTLED]', fetchReply: 'NO [THROTTLED] Slow down', code: 'protocol', max: 1 },
    { label: 'NO sem código em todo FETCH, até no só de UID', fetchReply: 'NO Server error', fetchReplyAll: true, code: 'protocol', max: 4 },
  ];
  for (const sc of scenarios) {
    const imap = createImapServer({ ...cert, fetchReply: sc.fetchReply, fetchReplyAll: !!sc.fetchReplyAll });
    await imap.listen();
    for (let i = 1; i <= 12; i++) imap.add('INBOX', { subject: `Tudo recusado ${i}`, seen: true });
    const A = `borda-comando-${sc.code}-${sc.max}-${scenarios.indexOf(sc)}`;
    check(`${sc.label}: vigia online`, await startAccount(A, accountConfig(cert, imap, null)), statesOf(A));
    const f0 = imap.fetches();
    const res = await screen('list', { account: A, folder: 'INBOX', limit: 50 });
    const fetches = imap.fetches() - f0;
    // withWork repete uma vez só na queda de conexão; recusa não repete
    check(`${sc.label}: erro ${sc.code} (não "mensagens que o servidor não entregou"), em até ${sc.max} FETCH`, !res.ok && res.error.code === sc.code && fetches <= sc.max, { res: describe(res), fetches });
    await call('forget', { account: A });
    imap.close();
  }
}

// ---------- 18. nomes fora do mUTF-7 com STATUS rápido (sem o orçamento de tempo no meio) ----------
async function rawNameCase(cert) {
  console.log('== 18. nomes listados fora do mUTF-7 ("P&D" cru, "Relatórios" em 8 bits), STATUS rápido');
  const imap = createImapServer({ ...cert, extraFolders: ['P&D', 'Or&AOc-amentos', 'Normal', 'Relatórios'] });
  await imap.listen();
  imap.add('Or&AOc-amentos', { subject: 'Orçamento 1', seen: true });
  const A = 'borda-nomes-crus';
  check('vigia online', await startAccount(A, accountConfig(cert, imap, null)), statesOf(A));
  const res = await screen('folders', { account: A });
  const list = res.ok ? res.value : [];
  const pd = list.find((f) => f.path === 'P&D');
  check('"P&D" cru: aparece, não abre, e nada abre a pasta "P" no lugar dela', res.ok && !!pd && pd.noselect && pd.unreachable && !list.some((f) => f.path === 'P'), list.map((f) => [f.path, f.noselect, f.unreachable]));
  const normal = list.find((f) => f.path === 'Normal');
  check('as comuns têm contagem quando o STATUS cabe no tempo', !!normal && normal.total === 0, normal);
  const orc = list.find((f) => f.path === 'Orçamentos');
  const opened = orc ? await screen('list', { account: A, folder: 'Orçamentos', limit: 50 }) : null;
  check('"Orçamentos" em mUTF-7 certo abre', !!orc && !orc.noselect && !!opened && opened.ok && opened.value.messages.length === 1, opened ? describe(opened) : null);
  // 8 bits crus sem "&": vai como o mUTF-7 do mesmo nome (como na 1.5.0); este servidor não aceita → not-found
  // (a tela marca a pasta), nunca 'protocol' nem outra pasta
  const raw = list.find((f) => f.path === 'Relatórios');
  const tried = raw ? await screen('list', { account: A, folder: 'Relatórios', limit: 50 }) : null;
  check('"Relatórios" em 8 bits crus: aparece para abrir; o servidor que não aceita mUTF-7 dá not-found', !!raw && !raw.noselect && !raw.unreachable && !!tried && !tried.ok && tried.error.code === 'not-found', { raw, tried: tried && describe(tried) });
  await call('forget', { account: A });
  imap.close();
}

// ---------- 19. BYE na busca ----------
async function byeSearchCase(cert) {
  console.log('== 19. o servidor encerra a conexão (BYE) na busca');
  const imap = createImapServer({ ...cert, byeOnSearch: true });
  await imap.listen();
  for (let i = 1; i <= 5; i++) imap.add('INBOX', { subject: `Busca ${i}`, seen: true });
  const A = 'borda-bye-busca';
  check('vigia online', await startAccount(A, accountConfig(cert, imap, null)), statesOf(A));
  const mark = events.length;
  const res = await screen('search', { account: A, folder: 'INBOX', query: 'Busca', limit: 50 });
  check('busca: protocol com o motivo, depois de uma repetição só', !res.ok && res.error.code === 'protocol' && imap.byes === 2, { res: describe(res), byes: imap.byes });
  check('log: BYE da busca e "de novo na repetição"', logsOf(A, mark).some((l) => /^busca: o servidor encerrou a conexão \(BYE\)$/.test(l)) && logsOf(A, mark).some((l) => /^busca: .*de novo na repetição; sem nova tentativa/.test(l)), logsOf(A, mark).filter((l) => /^busca/.test(l)));
  const list = await screen('list', { account: A, folder: 'INBOX', limit: 50 });
  check('a lista da mesma pasta continua abrindo', list.ok && list.value.messages.length === 5, describe(list));
  await call('forget', { account: A });
  imap.close();
}

// ---------- 20. LIST-STATUS anunciado, RETURN (STATUS) recusado ----------
async function listStatusRefusedCase(cert) {
  console.log('== 20. LIST-STATUS anunciado e recusado: a conta lembra (as próximas conexões vão pelo orçamento)');
  const extra = Array.from({ length: 30 }, (_, i) => `Etiqueta-${String(i).padStart(3, '0')}`);
  const imap = createImapServer({ ...cert, caps: `${CAPS} LIST-STATUS`, listReturnBad: true, extraFolders: extra, statusDelay: 50 });
  await imap.listen();
  imap.add('INBOX', { subject: 'Uma', seen: false });
  const A = 'borda-list-status-recusado';
  check('vigia online', await startAccount(A, accountConfig(cert, imap, null)), statesOf(A));
  const mark = events.length;
  const first = await screen('folders', { account: A });
  const inbox1 = first.ok ? first.value.find((f) => f.special === 'inbox') : null;
  check('1ª listagem ok (o imapflow cai no LIST simples) com a contagem da Entrada', first.ok && !!inbox1 && inbox1.total === 1, describe(first));
  check('a conta registra que o LIST-STATUS foi recusado', logsOf(A, mark).some((l) => /recusou o LIST-STATUS anunciado/.test(l)), logsOf(A, mark).filter((l) => /^pastas/.test(l)));
  const returns = () => imap.log.filter((e) => e.cmd === 'LIST' && /\bRETURN\b/i.test(e.line)).length;
  const before = returns();
  await call('reconnect', { account: A });
  await waitFor(() => eventsOf(A, 'state', mark).some((e) => e.data.state === 'online'), 10000);
  const second = await screen('folders', { account: A });
  const inbox2 = second.ok ? second.value.find((f) => f.special === 'inbox') : null;
  check('conexão nova: nenhum LIST com RETURN de novo, contagens pelo orçamento', second.ok && !!inbox2 && inbox2.total === 1 && returns() === before, { res: describe(second), returns: returns() - before });
  await call('forget', { account: A });
  imap.close();
}

// ---------- 2. cópia em Enviados numa conexão própria ----------
async function ownConnectionCase(cert) {
  console.log('== 2. cópia em Enviados com APPEND lento (conexão própria)');
  const APPEND_MS = 12000;
  const imap = createImapServer({ ...cert, appendPlan: [{ delay: APPEND_MS, mode: 'ok' }] });
  const smtp = createSmtpServer(cert);
  await imap.listen();
  await smtp.listen();
  imap.add('INBOX', { subject: 'Para marcar' });
  const A = 'borda-enviados';
  check('vigia online', await startAccount(A, accountConfig(cert, imap, smtp)), statesOf(A));
  const mark = events.length;
  const t = Date.now();
  const big = ('Linha comprida de texto do teste de envio, sem links. '.repeat(16) + '\n').repeat(200); // ~180 KB
  const sent = await call('send', { account: A, message: message('Cópia lenta', { text: big }), deadline: Date.now() + 235000 });
  check('send responde antes da cópia', sent.ok && sent.value.savedToSent === null && Date.now() - t < 5000, `${describe(sent)} em ${secs(Date.now() - t)}`);
  check('APPEND começou', !!(await waitFor(() => imap.appends >= 1, 8000)));
  const t2 = Date.now();
  const flagged = await screen('setFlags', { account: A, folder: 'INBOX', uids: [1], add: ['\\Seen'], remove: [] });
  const took = Date.now() - t2;
  check('marcar como lida durante o APPEND responde na hora', flagged.ok && took < 3000 && imap.appendsDone === 0, `${describe(flagged)} em ${secs(took)}; APPEND ${imap.appendsDone ? 'já terminou' : 'ainda pendente'}`);
  const appendConn = imap.cmds('APPEND')[0];
  const storeConn = imap.cmds('UID STORE')[0];
  check('APPEND e STORE em conexões diferentes', !!appendConn && !!storeConn && appendConn.conn !== storeConn.conn, { append: appendConn && appendConn.conn, store: storeConn && storeConn.conn });
  const done = await waitFor(() => imap.appendsDone >= 1, APPEND_MS + 10000);
  const loggedOut = await waitFor(() => appendConn && imap.log.some((e) => e.conn === appendConn.conn && e.cmd === 'LOGOUT'), 5000);
  check('cópia gravada e a conexão dela sai (LOGOUT)', !!done && !!loggedOut && imap.folders.get('Sent').msgs.length === 1, { gravadas: imap.appendsDone, logout: !!loggedOut });
  check('nenhum sent-copy de falha', !eventsOf(A, 'sent-copy', mark).length, eventsOf(A, 'sent-copy', mark).map((e) => e.data));
  // Prazo do main: já vencido = recusa sem tocar no servidor; não numérico = pedido inválido (nunca "sem prazo")
  const stores = imap.cmds('UID STORE').length;
  const late = await call('setFlags', { account: A, folder: 'INBOX', uids: [1], add: ['\\Flagged'], remove: [], deadline: Date.now() - 1 });
  check('prazo do main já vencido: offline, sem STORE no servidor', !late.ok && late.error.code === 'offline' && imap.cmds('UID STORE').length === stores, { res: describe(late), stores: imap.cmds('UID STORE').length - stores });
  const bad = await call('setFlags', { account: A, folder: 'INBOX', uids: [1], add: ['\\Flagged'], remove: [], deadline: 'amanhã' });
  check('prazo que não é número: invalid', !bad.ok && bad.error.code === 'invalid' && imap.cmds('UID STORE').length === stores, describe(bad));
  await call('forget', { account: A });
  imap.close();
  smtp.close();
}

// ---------- 3. limite de conexões ----------
async function connectionLimitCase(cert) {
  console.log('== 3a. limite de 2 conexões (texto do Dovecot): a cópia vai pela fila da tela; o prazo do main vale');
  // O APPEND (31 s) passa do prazo de 28 s de uma operação da tela, mas cabe no dele (28 s + 1 s a cada 64 KB: ~450 KB
  // = 36 s). Atrás dele, na fila: marcar (o main espera 30 s) não cabe — o motor recusa antes de o main desistir e o
  // STORE nunca chega ao servidor, nem depois; a lista (o main espera 60 s) cabe, espera a cópia e responde ok.
  const APPEND_MS = 31000;
  const text = ('Linha comprida de texto do teste de envio, sem links. '.repeat(16) + '\n').repeat(500);
  let imap = createImapServer({ ...cert, maxConnections: 2, limitReply: DOVECOT_LIMIT, appendPlan: [{ delay: APPEND_MS, mode: 'ok' }] });
  let smtp = createSmtpServer(cert);
  await imap.listen();
  await smtp.listen();
  imap.add('INBOX', { subject: 'Para marcar' });
  let A = 'borda-limite';
  check('vigia online', await startAccount(A, accountConfig(cert, imap, smtp)), statesOf(A));
  let res = await screen('setFlags', { account: A, folder: 'INBOX', uids: [1], add: ['\\Flagged'], remove: [] }); // abre a conexão de trabalho
  check('conexão de trabalho aberta (2 de 2)', res.ok && imap.authedNow() === 2, { res: describe(res), abertas: imap.authedNow() });
  let mark = events.length;
  res = await call('send', { account: A, message: message('Cópia pela fila', { text }), deadline: Date.now() + 235000 });
  check('send', res.ok, describe(res));
  check('conexão própria recusada → APPEND pela conexão de trabalho', !!(await waitFor(() => imap.appends >= 1, 8000)) && imap.refusedLogins >= 1, { recusados: imap.refusedLogins, appends: imap.appends });
  const t = Date.now();
  const timed = (p) => p.then((r) => ({ r, took: Date.now() - t }));
  const [flag, listed] = await Promise.all([
    timed(screen('setFlags', { account: A, folder: 'INBOX', uids: [1], add: ['\\Seen'], remove: [] })),
    timed(screen('list', { account: A, folder: 'INBOX', limit: 10 })),
  ]);
  check(
    'marcar atrás da cópia (o main espera 30 s): o motor recusa antes de o main desistir',
    !flag.r.ok && flag.r.error.code === 'offline' && flag.took < 30000,
    `${describe(flag.r)} em ${secs(flag.took)}`,
  );
  check('lista atrás da cópia (o main espera 60 s): cabe no prazo, espera e responde ok', listed.r.ok && listed.took > 20000 && listed.took < 58000, `${describe(listed.r)} em ${secs(listed.took)}`);
  await waitFor(() => imap.appendsDone >= 1, 15000);
  await delay(1500);
  const lateStore = imap.cmds('UID STORE').filter((e) => /\\Seen/i.test(e.line));
  check(
    'o marcar recusado nunca chega ao servidor (nem depois da cópia)',
    !lateStore.length && !imap.folders.get('INBOX').msgs[0].flags.has('\\Seen'),
    { stores: lateStore.map((e) => secs(e.at - t)), flags: [...imap.folders.get('INBOX').msgs[0].flags] },
  );
  check('log da recusa na fila só com o rótulo', logsOf(A, mark).includes('marcar: prazo esgotado esperando na fila'), logsOf(A, mark).filter((l) => /prazo/.test(l)));
  res = await screen('setFlags', { account: A, folder: 'INBOX', uids: [1], add: ['\\Seen'], remove: [] });
  check('com a fila livre, marcar responde ok', res.ok && imap.folders.get('INBOX').msgs[0].flags.has('\\Seen'), describe(res));
  check('cópia gravada, sem sent-copy de falha', imap.folders.get('Sent').msgs.length === 1 && !eventsOf(A, 'sent-copy', mark).length, { enviados: imap.folders.get('Sent').msgs.length, eventos: eventsOf(A, 'sent-copy', mark).map((e) => e.data) });
  check(
    'log da recusa só com códigos',
    logsOf(A, mark).some((l) => /^Enviados: conexão própria recusada por limite de conexões \(/.test(l) && !/Too many|Maximum|mail_max|Failure/i.test(l)),
    logsOf(A, mark).filter((l) => /Enviados/.test(l)),
  );
  await call('forget', { account: A });
  imap.close();
  smtp.close();

  console.log('== 3b. limite de 2 conexões: a tela sem vaga, a cópia cede a dela');
  imap = createImapServer({ ...cert, maxConnections: 2, appendPlan: [{ delay: 20000, mode: 'ok' }, { delay: 0, mode: 'ok' }] });
  smtp = createSmtpServer(cert);
  await imap.listen();
  await smtp.listen();
  imap.add('INBOX', { subject: 'Para marcar' });
  A = 'borda-cede';
  check('vigia online', await startAccount(A, accountConfig(cert, imap, smtp)), statesOf(A));
  mark = events.length;
  res = await call('send', { account: A, message: message('Cópia que cede a vaga'), deadline: Date.now() + 235000 });
  check('send', res.ok, describe(res));
  check('APPEND na conexão própria (2 de 2)', !!(await waitFor(() => imap.appends >= 1, 8000)) && imap.authedNow() === 2, { appends: imap.appends, abertas: imap.authedNow() });
  const t3 = Date.now();
  res = await screen('setFlags', { account: A, folder: 'INBOX', uids: [1], add: ['\\Seen'], remove: [] });
  const took3 = Date.now() - t3;
  check('a tela recusada por limite ganha a vaga da cópia e responde logo', res.ok && took3 < 5000, `${describe(res)} em ${secs(took3)}`);
  const copied = await waitFor(() => imap.folders.get('Sent').msgs.length >= 1, 15000);
  await delay(1000);
  check('a cópia grava depois, uma vez só, sem sent-copy de falha', !!copied && imap.folders.get('Sent').msgs.length === 1 && !eventsOf(A, 'sent-copy', mark).length, { enviados: imap.folders.get('Sent').msgs.length, appends: imap.appends, eventos: eventsOf(A, 'sent-copy', mark).map((e) => e.data) });
  await call('forget', { account: A });
  imap.close();
  smtp.close();
}

// ---------- 4. queda no APPEND ----------
async function appendDropCase(cert) {
  for (const [mode, label, expectAppends] of [
    ['commit-drop', 'servidor gravou e a conexão caiu antes do OK', 1],
    ['drop', 'conexão caiu antes de o servidor gravar', 2],
  ]) {
    console.log(`== 4. ${label}`);
    const imap = createImapServer({ ...cert, appendPlan: [{ delay: 0, mode }, { delay: 0, mode: 'ok' }] });
    const smtp = createSmtpServer(cert);
    await imap.listen();
    await smtp.listen();
    const A = `borda-queda-${mode}`;
    check('vigia online', await startAccount(A, accountConfig(cert, imap, smtp)), statesOf(A));
    const mark = events.length;
    const messageId = `<${crypto.randomUUID()}@palette.test>`;
    const res = await call('send', { account: A, message: message(`Queda ${mode}`, { messageId }), deadline: Date.now() + 235000 });
    check('send', res.ok, describe(res));
    await waitFor(() => imap.appends >= expectAppends && imap.folders.get('Sent').msgs.length >= 1, 15000);
    await delay(1500);
    const copies = imap.folders.get('Sent').msgs.filter((m) => m.messageId === messageId).length;
    const searched = imap.cmds('UID SEARCH').some((e) => /HEADER/i.test(e.line) && e.at > (imap.cmds('APPEND-RECEBIDO')[0] || { at: Infinity }).at);
    check(`exatamente uma cópia em Enviados (APPENDs: ${expectAppends})`, copies === 1 && imap.appends === expectAppends, { copias: copies, appends: imap.appends });
    check('conferiu pelo Message-ID antes de gravar de novo', searched);
    check('nenhum sent-copy de falha', !eventsOf(A, 'sent-copy', mark).length, eventsOf(A, 'sent-copy', mark).map((e) => e.data));
    await call('forget', { account: A });
    imap.close();
    smtp.close();
  }
}

// ---------- 5. \Answered antes do arquivar ----------
async function answeredOrderCase(cert) {
  console.log('== 5. responder e arquivar o original logo em seguida');
  const imap = createImapServer({ ...cert, appendPlan: [{ delay: 5000, mode: 'ok' }] });
  const smtp = createSmtpServer(cert);
  await imap.listen();
  await smtp.listen();
  imap.add('INBOX', { subject: 'Outra', seen: true });
  const original = imap.add('INBOX', { subject: 'Original', seen: true });
  const A = 'borda-respondida';
  check('vigia online', await startAccount(A, accountConfig(cert, imap, smtp)), statesOf(A));
  const res = await call('send', {
    account: A,
    message: message('Re: Original', { inReplyTo: original.messageId, references: [original.messageId], replyTo: { folder: 'INBOX', uid: original.uid } }),
    deadline: Date.now() + 235000,
  });
  const moved = await screen('move', { account: A, folder: 'INBOX', uids: [original.uid], to: 'archive' });
  check('send e move', res.ok && moved.ok && moved.value.to === 'Archive', `${describe(res)} / ${describe(moved)}`);
  const store = imap.cmds('UID STORE').find((e) => /Answered/i.test(e.line));
  const move = imap.cmds('UID MOVE')[0];
  check('STORE +\\Answered chega ao servidor antes do MOVE', !!store && !!move && imap.log.indexOf(store) < imap.log.indexOf(move), { store: store && store.line, move: move && move.line });
  const archived = imap.folders.get('Archive').msgs.find((m) => m.messageId === original.messageId);
  check('o original arquivado está marcado como respondido', !!archived && archived.flags.has('\\Answered'), archived && [...archived.flags]);
  await waitFor(() => imap.appendsDone >= 1, 10000);
  await call('forget', { account: A });
  imap.close();
  smtp.close();
}

// ---------- 6. recusa passageira no LOGIN (não é limite) ----------
async function tempFailCase(cert) {
  console.log('== 6. LOGIN da tela recusado uma vez com [UNAVAILABLE] Temporary authentication failure (sem limite)');
  // Sem limite de conexões. LOGIN 1 = vigia, 2 = cópia em Enviados (conexão própria, APPEND de 8 s), 3 = tela, que
  // recebe a recusa passageira do Dovecot. Não é limite: a cópia não cede a vaga (não há vaga a ceder) — um APPEND só —
  // e a próxima cópia continua na conexão própria (sem 30 min de cópias pela fila da tela).
  const imap = createImapServer({ ...cert, loginReplies: { 3: DOVECOT_TEMPFAIL }, appendPlan: [{ delay: 8000, mode: 'ok' }, { delay: 0, mode: 'ok' }] });
  const smtp = createSmtpServer(cert);
  await imap.listen();
  await smtp.listen();
  imap.add('INBOX', { subject: 'Para marcar' });
  const A = 'borda-passageira';
  check('vigia online', await startAccount(A, accountConfig(cert, imap, smtp)), statesOf(A));
  const mark = events.length;
  let res = await call('send', { account: A, message: message('Cópia passageira 1'), deadline: Date.now() + 235000 });
  check('send 1', res.ok, describe(res));
  check('APPEND começou na conexão própria', !!(await waitFor(() => imap.appends >= 1, 8000)));
  res = await screen('setFlags', { account: A, folder: 'INBOX', uids: [1], add: ['\\Seen'], remove: [] });
  check(
    'a tela recebe o erro passageiro (offline) e a conta não para',
    !res.ok && res.error.code === 'offline' && imap.refusedLogins === 1 && !/error/.test(statesOf(A, mark)),
    { res: describe(res), recusados: imap.refusedLogins, estados: statesOf(A, mark) },
  );
  await waitFor(() => imap.appendsDone >= 1, 15000);
  await delay(500);
  check('a cópia não foi cortada: um APPEND só, uma cópia em Enviados', imap.appends === 1 && imap.folders.get('Sent').msgs.length === 1, { appends: imap.appends, enviados: imap.folders.get('Sent').msgs.length });
  check(
    'nada de ceder a vaga nem de modo compartilhado',
    !logsOf(A, mark).some((l) => /limite de conexões|cede a vaga|vai pela conexão de trabalho/.test(l)),
    logsOf(A, mark).filter((l) => /Enviados|trabalho/.test(l)),
  );
  res = await screen('setFlags', { account: A, folder: 'INBOX', uids: [1], add: ['\\Seen'], remove: [] });
  check('marcar de novo responde ok', res.ok, describe(res));
  const workConn = (imap.cmds('UID STORE').find((e) => /\\Seen/i.test(e.line)) || {}).conn;
  res = await call('send', { account: A, message: message('Cópia passageira 2'), deadline: Date.now() + 235000 });
  await waitFor(() => imap.appendsDone >= 2, 10000);
  const second = imap.cmds('APPEND')[1];
  check('a 2ª cópia continua numa conexão própria (não na de trabalho)', res.ok && !!second && !!workConn && second.conn !== workConn, { append: second && second.conn, trabalho: workConn });
  check('nenhum sent-copy de falha', !eventsOf(A, 'sent-copy', mark).length, eventsOf(A, 'sent-copy', mark).map((e) => e.data));
  await call('forget', { account: A });
  imap.close();
  smtp.close();
}

// ---------- 7. recusa passageira no LOGIN da conexão da cópia ----------
async function copyLoginTempFailCase(cert) {
  console.log('== 7. LOGIN da conexão da cópia recusado uma vez com [UNAVAILABLE] Temporary authentication failure (sem limite)');
  // LOGIN 1 = vigia, 2 = trabalho (aberta por um marcar), 3 = cópia em Enviados (conexão própria), que recebe a recusa
  // passageira. A cópia não se perde: vai pela conexão de trabalho, só ela (sem 30 min de cópias pela fila da tela).
  const imap = createImapServer({ ...cert, loginReplies: { 3: DOVECOT_TEMPFAIL } });
  const smtp = createSmtpServer(cert);
  await imap.listen();
  await smtp.listen();
  imap.add('INBOX', { subject: 'Para marcar' });
  const A = 'borda-copia-passageira';
  check('vigia online', await startAccount(A, accountConfig(cert, imap, smtp)), statesOf(A));
  const mark = events.length;
  let res = await screen('setFlags', { account: A, folder: 'INBOX', uids: [1], add: ['\\Seen'], remove: [] });
  check('marcar abre a conexão de trabalho', res.ok, describe(res));
  const workConn = (imap.cmds('UID STORE').find((e) => /\\Seen/i.test(e.line)) || {}).conn;
  res = await call('send', { account: A, message: message('Cópia passageira 3'), deadline: Date.now() + 235000 });
  check('send 1', res.ok, describe(res));
  await waitFor(() => imap.appendsDone >= 1, 15000);
  await delay(500);
  const first = imap.cmds('APPEND')[0];
  check(
    'a recusa passageira não perde a cópia: uma em Enviados, pela conexão de trabalho',
    imap.refusedLogins === 1 && imap.folders.get('Sent').msgs.length === 1 && !!first && first.conn === workConn,
    { recusados: imap.refusedLogins, enviados: imap.folders.get('Sent').msgs.length, append: first && first.conn, trabalho: workConn },
  );
  check('nenhum sent-copy de falha e a conta não para', !eventsOf(A, 'sent-copy', mark).length && !/error/.test(statesOf(A, mark)), { copias: eventsOf(A, 'sent-copy', mark).map((e) => e.data), estados: statesOf(A, mark) });
  check(
    'só esta cópia pela conexão de trabalho (sem modo de 30 min)',
    logsOf(A, mark).some((l) => /esta cópia vai pela conexão de trabalho/.test(l)) && !logsOf(A, mark).some((l) => /não aceita mais uma conexão|limite de conexões/.test(l)),
    logsOf(A, mark).filter((l) => /Enviados|trabalho/.test(l)),
  );
  res = await call('send', { account: A, message: message('Cópia passageira 4'), deadline: Date.now() + 235000 });
  await waitFor(() => imap.appendsDone >= 2, 10000);
  const second = imap.cmds('APPEND')[1];
  check('a 2ª cópia volta para uma conexão própria', res.ok && !!second && second.conn !== workConn && imap.folders.get('Sent').msgs.length === 2, { append: second && second.conn, trabalho: workConn });
  await call('forget', { account: A });
  imap.close();
  smtp.close();
}

// ---------- 8. conta trocada de servidor enquanto a cópia esperava ----------
async function copyAfterReconfigureCase(cert) {
  console.log('== 8. configuração nova (outro servidor e usuário) durante o LOGIN pendurado da conexão da cópia');
  // LOGIN 3 (conexão própria da cópia, servidor A) pendura 3 s e recebe a recusa passageira; no meio, a conta passa
  // para o servidor B com outro usuário. A cópia do e-mail enviado pela conta A nunca vai para a caixa B.
  const imapA = createImapServer({ ...cert, loginDelays: { 3: 3000 }, loginReplies: { 3: DOVECOT_TEMPFAIL } });
  const imapB = createImapServer(cert);
  const smtp = createSmtpServer(cert);
  await imapA.listen();
  await imapB.listen();
  await smtp.listen();
  imapA.add('INBOX', { subject: 'Para marcar' });
  const A = 'borda-troca-servidor';
  check('vigia online', await startAccount(A, accountConfig(cert, imapA, smtp)), statesOf(A));
  let res = await screen('setFlags', { account: A, folder: 'INBOX', uids: [1], add: ['\\Seen'], remove: [] });
  check('marcar abre a conexão de trabalho', res.ok, describe(res));
  const mark = events.length;
  res = await call('send', { account: A, message: message('Cópia trocada'), deadline: Date.now() + 235000 });
  check('send', res.ok, describe(res));
  check('LOGIN da cópia pendurado no servidor A', !!(await waitFor(() => imapA.cmds('LOGIN-ATRASADO').length >= 1, 5000)));
  await delay(500);
  const cfgB = accountConfig(cert, imapB, smtp);
  cfgB.imap.user = 'outra';
  cfgB.email = 'outra@palette.test';
  res = await call('configure', { account: A, config: cfgB, secret: { password: 'senha-de-teste' } });
  check('configure para o servidor B', res.ok, describe(res));
  await delay(8000);
  check(
    'a cópia não vai para a caixa B (nem fica pela metade em A)',
    imapB.appends === 0 && imapB.folders.get('Sent').msgs.length === 0,
    { Bappends: imapB.appends, Aappends: imapA.appends, logs: logsOf(A, mark).filter((l) => /Enviados|trabalho/.test(l)) },
  );
  await call('forget', { account: A });
  imapA.close();
  imapB.close();
  smtp.close();
}

// ---------- 9. segunda cópia na fila quando a conta troca de servidor ----------
async function queuedCopyAfterReconfigureCase(cert) {
  console.log('== 9. dois envios seguidos; a conta troca de servidor durante a 1ª cópia (a 2ª esperava a vez)');
  // LOGIN 3 (conexão própria da 1ª cópia, servidor A) pendura 3 s e entra. A 2ª cópia espera na fila da conta. No meio,
  // a conta passa para o servidor B com outro usuário: nenhuma das duas cópias do que a conta A enviou vai para B.
  const imapA = createImapServer({ ...cert, loginDelays: { 3: 3000 } });
  const imapB = createImapServer(cert);
  const smtp = createSmtpServer(cert);
  await imapA.listen();
  await imapB.listen();
  await smtp.listen();
  imapA.add('INBOX', { subject: 'Para marcar' });
  const A = 'borda-troca-fila';
  check('vigia online', await startAccount(A, accountConfig(cert, imapA, smtp)), statesOf(A));
  let res = await screen('setFlags', { account: A, folder: 'INBOX', uids: [1], add: ['\\Seen'], remove: [] });
  check('marcar abre a conexão de trabalho', res.ok, describe(res));
  const mark = events.length;
  const r1 = await call('send', { account: A, message: message('Cópia trocada 1'), deadline: Date.now() + 235000 });
  const r2 = await call('send', { account: A, message: message('Cópia trocada 2'), deadline: Date.now() + 235000 });
  check('dois envios', r1.ok && r2.ok, [describe(r1), describe(r2)]);
  check('LOGIN da 1ª cópia pendurado no servidor A', !!(await waitFor(() => imapA.cmds('LOGIN-ATRASADO').length >= 1, 5000)));
  await delay(500);
  const cfgB = accountConfig(cert, imapB, smtp);
  cfgB.imap.user = 'outra';
  cfgB.email = 'outra@palette.test';
  res = await call('configure', { account: A, config: cfgB, secret: { password: 'senha-de-teste' } });
  check('configure para o servidor B', res.ok, describe(res));
  await waitFor(() => eventsOf(A, 'sent-copy', mark).length >= 2, 10000);
  await delay(1500);
  check(
    'nenhuma das duas cópias vai para a caixa B',
    imapB.appends === 0 && imapB.folders.get('Sent').msgs.length === 0,
    { Bappends: imapB.appends, Aappends: imapA.appends, logs: logsOf(A, mark).filter((l) => /Enviados|trabalho/.test(l)) },
  );
  const copies = eventsOf(A, 'sent-copy', mark).map((e) => e.data);
  check('as duas avisam offline (não "sem pasta Enviados")', copies.length === 2 && copies.every((c) => c && c.ok === false && c.code === 'offline'), copies);
  await call('forget', { account: A });
  imapA.close();
  imapB.close();
  smtp.close();
}

// ---------- 10. conta trocada de servidor durante o SMTP ----------
async function reconfigureDuringSmtpCase(cert) {
  console.log('== 10. configure para outro servidor/usuário enquanto o SMTP do envio (conta A) ainda não respondeu');
  const imapA = createImapServer(cert);
  const imapB = createImapServer(cert);
  const smtp = createSmtpServer({ ...cert, dataDelay: 3000 });
  await imapA.listen();
  await imapB.listen();
  await smtp.listen();
  imapA.add('INBOX', { subject: 'Para marcar' });
  const A = 'borda-troca-smtp';
  check('vigia online', await startAccount(A, accountConfig(cert, imapA, smtp)), statesOf(A));
  const mark = events.length;
  const sending = call('send', { account: A, message: message('Cópia trocada smtp'), deadline: Date.now() + 235000 });
  check('SMTP recebeu o DATA (resposta atrasada)', !!(await waitFor(() => smtp.dataEnded >= 1, 10000)));
  const cfgB = accountConfig(cert, imapB, smtp);
  cfgB.imap.user = 'outra';
  cfgB.email = 'outra@palette.test';
  let res = await call('configure', { account: A, config: cfgB, secret: { password: 'senha-de-teste' } });
  check('configure para o servidor B durante o SMTP', res.ok, describe(res));
  res = await sending;
  check('send ok (enviado pela conta A)', res.ok, describe(res));
  await delay(8000);
  check(
    'a cópia do que a conta A enviou não vai para a caixa B',
    imapB.appends === 0 && imapB.folders.get('Sent').msgs.length === 0,
    { Bappends: imapB.appends, BSent: imapB.folders.get('Sent').msgs.length, Aappends: imapA.appends, logs: logsOf(A, mark).filter((l) => /Enviados|trabalho|envio/.test(l)), copies: eventsOf(A, 'sent-copy', mark).map((e) => e.data) },
  );
  const copies = eventsOf(A, 'sent-copy', mark).map((e) => e.data);
  check('a cópia avisa offline (não "sem pasta Enviados")', copies.length === 1 && copies[0].ok === false && copies[0].code === 'offline', copies);
  await call('forget', { account: A });
  imapA.close();
  imapB.close();
  smtp.close();
}

// ---------- 11/12. só a senha (ou só o SMTP) muda com duas cópias na fila ----------
async function sameServerReconfigureCase(cert, variant) {
  console.log(`== ${variant === 'senha' ? 11 : 12}. dois envios; configure no MESMO servidor (${variant}) durante a 1ª cópia`);
  const imapA = createImapServer({ ...cert, loginDelays: { 3: 3000 } });
  const smtp = createSmtpServer(cert);
  const smtp2 = createSmtpServer(cert);
  await imapA.listen();
  await smtp.listen();
  await smtp2.listen();
  imapA.add('INBOX', { subject: 'Para marcar' });
  const A = 'borda-mesmo-servidor-' + variant;
  check('vigia online', await startAccount(A, accountConfig(cert, imapA, smtp)), statesOf(A));
  let res = await screen('setFlags', { account: A, folder: 'INBOX', uids: [1], add: ['\\Seen'], remove: [] });
  const mark = events.length;
  const r1 = await call('send', { account: A, message: message('Cópia mesmo 1'), deadline: Date.now() + 235000 });
  const r2 = await call('send', { account: A, message: message('Cópia mesmo 2'), deadline: Date.now() + 235000 });
  check('dois envios', r1.ok && r2.ok, [describe(r1), describe(r2)]);
  check('LOGIN da 1ª cópia pendurado', !!(await waitFor(() => imapA.cmds('LOGIN-ATRASADO').length >= 1, 5000)));
  await delay(500);
  const cfg2 = accountConfig(cert, imapA, variant === 'smtp' ? smtp2 : smtp);
  res = await call('configure', { account: A, config: cfg2, secret: { password: variant === 'senha' ? 'senha-de-teste-2' : 'senha-de-teste' } });
  check('configure no mesmo servidor', res.ok, describe(res));
  await waitFor(() => imapA.folders.get('Sent').msgs.length >= 2, 15000);
  await delay(1500);
  check('as duas cópias vão para Enviados da mesma caixa, sem aviso', imapA.folders.get('Sent').msgs.length === 2 && eventsOf(A, 'sent-copy', mark).length === 0,
    { sent: imapA.folders.get('Sent').msgs.length, copies: eventsOf(A, 'sent-copy', mark).map((e) => e.data), logs: logsOf(A, mark).filter((l) => /Enviados|trabalho/.test(l)) });
  await call('forget', { account: A });
  imapA.close();
  smtp.close();
  smtp2.close();
}

// ---------- 21. busca paginada e com filtros, campos novos do resumo, canTag e destino { folder } ----------
async function searchPagingCase(cert) {
  console.log('== 21. busca paginada (cursor da lista), filtros num SEARCH só, campos do resumo, canTag e mover para { folder }');
  // SPECIAL-USE: a especial é a "Archive" (\Archive); a "archive" é uma pasta comum com o mesmo nome
  const imap = createImapServer({ ...cert, extraFolders: ['archive'], caps: `${CAPS} SPECIAL-USE` });
  await imap.listen();
  // 12 mensagens: não lidas 1, 4, 7, 10; etiqueta em 2, 5 e 9 (a 5 também com a mesma em maiúsculas e outras flags);
  // estrela em 3 e 9; a 6 responde a uma conversa (References)
  for (let i = 1; i <= 12; i++) {
    const flags = [];
    if ([2, 5, 9].includes(i)) flags.push('palette_trabalho');
    if (i === 5) flags.push('PALETTE_TRABALHO', '$Forwarded', 'Palette-Outra');
    if ([3, 9].includes(i)) flags.push('\\Flagged');
    imap.add('INBOX', { subject: `Re: Busca paginada ${i}`, seen: i % 3 !== 1, flags, references: i === 6 ? '<raiz@exemplo.com>\r\n <meio@exemplo.com> <com espaco@x>' : null, messageId: i === 6 ? '<seis@exemplo.com>' : undefined });
  }
  const A = 'borda-busca-paginada';
  check('vigia online', await startAccount(A, accountConfig(cert, imap, null)), statesOf(A));
  const mark = events.length;
  const searches = () => imap.cmds('UID SEARCH').length;

  // Páginas de 5: 12..8, 7..3, 2..1 — o cursor é o da lista e a página seguinte só pede abaixo dele
  const pages = [];
  let cursor = null;
  for (let n = 0; n < 6; n++) {
    const s0 = imap.log.length;
    const res = await screen('search', { account: A, folder: 'INBOX', query: 'Busca', limit: 5, cursor });
    if (!res.ok) {
      pages.push({ erro: describe(res) });
      break;
    }
    const line = (imap.log.slice(s0).find((e) => e.cmd === 'UID SEARCH') || {}).line || '';
    pages.push({ uids: uidsOfPage(res), total: res.value.total, unseen: res.value.unseen, next: res.value.nextCursor, uv: res.value.uidValidity, uidRange: (/\bUID (\d+:\d+)/.exec(line) || [])[1] || null });
    cursor = res.value.nextCursor;
    if (!cursor) break;
  }
  check(
    'busca paginada: 12..8, 7..3, 2..1 sem repetir; cursor "uidValidity.uid"; total e não lidas só na 1ª; a seguinte só abaixo do cursor',
    pages.length === 3 &&
      pages.map((p) => (p.uids || []).join(',')).join('|') === '12,11,10,9,8|7,6,5,4,3|2,1' &&
      pages[0].total === 12 && pages[0].unseen === 4 && pages[0].next === '7.8' && pages[0].uv === '7' && pages[0].uidRange === null &&
      pages[1].total === null && pages[1].unseen === null && pages[1].uidRange === '1:7' &&
      pages[2].next === null && pages[2].uidRange === '1:2',
    pages,
  );
  let res = await screen('search', { account: A, folder: 'INBOX', filters: { unseen: true } });
  check('só o filtro "não lidas" (sem texto): UNSEEN, sem OU', res.ok && uidsOfPage(res).join(',') === '10,7,4,1' && res.value.total === 4 && /UNSEEN/.test(imap.cmds('UID SEARCH').pop().line) && !/\bOR\b/.test(imap.cmds('UID SEARCH').pop().line), res.ok ? { uids: uidsOfPage(res), line: imap.cmds('UID SEARCH').pop().line } : describe(res));
  res = await screen('search', { account: A, folder: 'INBOX', filters: { keyword: 'palette_trabalho' } });
  const five = res.ok ? res.value.messages.find((m) => m.uid === 5) : null;
  check('etiqueta: KEYWORD; o resumo traz a etiqueta uma vez, em minúsculas, sem as flags de fora', res.ok && uidsOfPage(res).join(',') === '9,5,2' && !!five && JSON.stringify(five.keywords) === '["palette_trabalho"]', res.ok ? { uids: uidsOfPage(res), kw: five && five.keywords } : describe(res));
  res = await screen('search', { account: A, folder: 'INBOX', filters: { flagged: true, keyword: 'palette_trabalho' } });
  check('estrela + etiqueta: as duas (E)', res.ok && uidsOfPage(res).join(',') === '9', res.ok ? uidsOfPage(res) : describe(res));
  const s0 = searches();
  res = await screen('search', { account: A, folder: 'INBOX', query: 'Busca', filters: { contact: 'fulano@exemplo.com' } });
  const line = imap.cmds('UID SEARCH').pop().line;
  check('texto + contato num SEARCH só, com o OU entre parênteses', res.ok && searches() - s0 === 1 && /\(SUBJECT /.test(line) && /\bCC fulano@exemplo\.com/.test(line), { ok: res.ok, n: searches() - s0, line: line.replace(/fulano@exemplo\.com/g, '<c>') });
  const bad = [
    ['sem texto nem filtro', { query: '' }, /Escolha um filtro/],
    ['filtro desconhecido', { filters: { zzz: true } }, /Filtro desconhecido/],
    ['etiqueta fora da regra', { filters: { keyword: 'palette_x)' } }, /Etiqueta/],
    ['texto de 201 caracteres', { query: 'x'.repeat(201) }, /200/],
    ['data que não existe', { filters: { since: '2026-02-30' } }, /Data/],
    ['cursor inválido', { query: 'x', cursor: 'abc' }, /Cursor/],
  ];
  const wrong = [];
  for (const [name, params, re] of bad) {
    const r = await screen('search', { account: A, folder: 'INBOX', ...params });
    if (r.ok || r.error.code !== 'invalid' || !re.test(r.error.message)) wrong.push([name, describe(r)]);
  }
  check(`${bad.length} pedidos de busca inválidos: 'invalid' com a frase certa`, !wrong.length, wrong);
  const c0 = events.length;
  res = await screen('search', { account: A, folder: 'INBOX', query: 'Busca', cursor: '99.5' });
  check('cursor de outra UIDVALIDITY: página vazia e "changed" (a tela recomeça)', res.ok && res.value.messages.length === 0 && res.value.nextCursor === null && !!(await waitFor(() => eventsOf(A, 'changed', c0).find((e) => e.data.folder === 'INBOX'), 3000)), res.ok ? res.value : describe(res));

  // Lista: campos de conversa e etiquetas, canTag
  const list = await screen('list', { account: A, folder: 'INBOX', limit: 50 });
  const six = list.ok ? list.value.messages.find((m) => m.uid === 6) : null;
  check(
    'lista: References (só ids válidos), Message-ID, subjectKey/reply, threadId null sem a capacidade, canTag (PERMANENTFLAGS com \\*)',
    list.ok && list.value.canTag === true && !!six && six.messageId === '<seis@exemplo.com>' && JSON.stringify(six.references) === '["<raiz@exemplo.com>","<meio@exemplo.com>"]' && six.subjectKey === 'busca paginada 6' && six.reply === true && six.threadId === null && six.draft === false,
    six || describe(list),
  );
  const opened = await screen('open', { account: A, folder: 'INBOX', uid: 5 });
  check('abrir: etiquetas, special e canTag', opened.ok && JSON.stringify(opened.value.keywords) === '["palette_trabalho"]' && opened.value.special === 'inbox' && opened.value.canTag === true, opened.ok ? { keywords: opened.value.keywords, special: opened.value.special, canTag: opened.value.canTag } : describe(opened));

  // Mover: { folder: 'archive' } é a pasta comum chamada "archive"; 'archive' é a especial (\Archive)
  const inArchive = () => [imap.folders.get('archive').msgs.length, imap.folders.get('Archive').msgs.length];
  let mv = await screen('move', { account: A, folder: 'INBOX', uids: [12], to: { folder: 'archive' } });
  check('mover para { folder: "archive" }: vai para a pasta comum, não para a especial', mv.ok && mv.value.to === 'archive' && inArchive().join() === '1,0', mv.ok ? { to: mv.value.to, contagem: inArchive() } : describe(mv));
  mv = await screen('move', { account: A, folder: 'INBOX', uids: [11], to: 'archive' });
  check('mover para "archive" (texto): a especial', mv.ok && mv.value.to === 'Archive' && inArchive().join() === '1,1', mv.ok ? { to: mv.value.to, contagem: inArchive() } : describe(mv));
  mv = await screen('move', { account: A, folder: 'INBOX', uids: [10], to: { folder: 'Nao existe' } });
  const mvBad = await screen('move', { account: A, folder: 'INBOX', uids: [10], to: { folder: 'x', special: 'trash' } });
  check('{ folder } que não existe = not-found; objeto com outra chave = invalid', !mv.ok && mv.error.code === 'not-found' && !mvBad.ok && mvBad.error.code === 'invalid', [describe(mv), describe(mvBad)]);
  const lines = logsOf(A, mark);
  check('log da busca sem texto, etiqueta, endereço ou nome de pasta', !lines.some((l) => /paginada|palette_|fulano|seis@|raiz@|archive/i.test(l)), lines.slice(0, 6));
  await call('forget', { account: A });
  imap.close();
}

// ---------- 22. critério que o servidor não tem (unsupported), canTag sem \* ou sem PERMANENTFLAGS ----------
async function unsupportedCase(cert) {
  console.log('== 22. busca por etiqueta recusada (BAD) = unsupported, e a conexão segue; canTag false/null');
  const imap = createImapServer({ ...cert, searchBad: /KEYWORD/i, permanentFlags: '(\\Seen \\Answered \\Flagged \\Deleted \\Draft)' });
  await imap.listen();
  for (let i = 1; i <= 4; i++) imap.add('INBOX', { subject: `Sem etiqueta ${i}`, seen: true });
  const A = 'borda-sem-etiqueta';
  check('vigia online', await startAccount(A, accountConfig(cert, imap, null)), statesOf(A));
  const mark = events.length;
  const res = await screen('search', { account: A, folder: 'INBOX', filters: { keyword: 'palette_trabalho' } });
  check("etiqueta recusada (BAD): 'unsupported' com a frase da etiqueta", !res.ok && res.error.code === 'unsupported' && res.error.message === 'Este servidor não busca por etiqueta.' && imap.cmds('SEARCH-BAD').length === 1, describe(res));
  const list = await screen('list', { account: A, folder: 'INBOX', limit: 50 });
  check('a lista continua (mesma conexão) e canTag = false (PERMANENTFLAGS sem \\*)', list.ok && list.value.messages.length === 4 && list.value.canTag === false && imap.cmds('LOGIN').length === 2, list.ok ? { n: list.value.messages.length, canTag: list.value.canTag, logins: imap.cmds('LOGIN').length } : describe(list));
  const text = await screen('search', { account: A, folder: 'INBOX', query: 'etiqueta' });
  check('busca só por texto no mesmo servidor: ok', text.ok && text.value.messages.length === 4, describe(text));
  check('log: a recusa com o código e o tipo de critério, sem a etiqueta', logsOf(A, mark).some((l) => /^busca: o servidor recusou a busca \(BAD; critérios keyword\)$/.test(l)) && !logsOf(A, mark).some((l) => /palette_/.test(l)), logsOf(A, mark).filter((l) => /^busca/.test(l)));
  await call('forget', { account: A });
  imap.close();

  const bare = createImapServer({ ...cert, permanentFlags: null });
  await bare.listen();
  bare.add('INBOX', { subject: 'Sem permanentflags', seen: true });
  const B = 'borda-sem-permanentflags';
  check('vigia online (sem PERMANENTFLAGS)', await startAccount(B, accountConfig(cert, bare, null)), statesOf(B));
  const l2 = await screen('list', { account: B, folder: 'INBOX', limit: 50 });
  check('sem PERMANENTFLAGS: canTag = null (tenta e confere depois)', l2.ok && l2.value.canTag === null, l2.ok ? l2.value.canTag : describe(l2));
  await call('forget', { account: B });
  bare.close();
}

// ---------- 23. "Com anexo": X-GM-RAW no Gmail, cabeçalho + BODYSTRUCTURE nos outros ----------
async function attachmentsSearchCase(cert) {
  console.log('== 23. "Com anexo": X-GM-RAW no Gmail (e o X-GM-THRID no resumo); fora dele, Content-Type multipart/ ou application/ conferido pela BODYSTRUCTURE');
  const gm = createImapServer({ ...cert, caps: `${CAPS} X-GM-EXT-1` });
  await gm.listen();
  for (let i = 1; i <= 6; i++) gm.add('INBOX', { subject: `Anexo gmail ${i}`, seen: true, attach: i % 3 === 0, thrid: `17890000000000000${i % 2}` });
  const G = 'borda-anexo-gmail';
  check('vigia online (Gmail falso)', await startAccount(G, accountConfig(cert, gm, null)), statesOf(G));
  let res = await screen('search', { account: G, folder: 'INBOX', filters: { attachments: true } });
  const gline = gm.cmds('UID SEARCH').pop().line;
  check('Gmail: X-GM-RAW "has:attachment", total conhecido e o X-GM-THRID no resumo', res.ok && /X-GM-RAW "?has:attachment"?/.test(gline) && uidsOfPage(res).join(',') === '6,3' && res.value.total === 2 && res.value.messages[0].threadId === '178900000000000000', res.ok ? { uids: uidsOfPage(res), total: res.value.total, thr: res.value.messages.map((m) => m.threadId), line: gline } : describe(res));
  await call('forget', { account: G });
  gm.close();

  const imap = createImapServer({ ...cert });
  await imap.listen();
  // Anexo de verdade em 9, 6 e 3; multipart/mixed só com texto em 8 e 5 (o cabeçalho engana)
  for (let i = 1; i <= 10; i++) imap.add('INBOX', { subject: `Anexo ${i}`, seen: true, attach: [3, 6, 9].includes(i), mixed: [5, 8].includes(i) });
  const A = 'borda-anexo';
  check('vigia online', await startAccount(A, accountConfig(cert, imap, null)), statesOf(A));
  const pages = [];
  let cursor = null;
  for (let n = 0; n < 5; n++) {
    res = await screen('search', { account: A, folder: 'INBOX', filters: { attachments: true }, limit: 2, cursor });
    if (!res.ok) {
      pages.push({ erro: describe(res) });
      break;
    }
    pages.push({ uids: uidsOfPage(res), total: res.value.total, next: res.value.nextCursor, attach: res.value.messages.every((m) => m.hasAttachments) });
    cursor = res.value.nextCursor;
    if (!cursor) break;
  }
  check(
    'fora do Gmail: HEADER Content-Type (multipart/ ou application/) e só as com anexo de verdade; páginas de 2 (9,6 | 3), total desconhecido, cursor na última examinada',
    /HEADER "?CONTENT-TYPE"? "?multipart\/"?/i.test(imap.cmds('UID SEARCH')[0].line) && /HEADER "?CONTENT-TYPE"? "?application\/"?/i.test(imap.cmds('UID SEARCH')[0].line) && pages.map((p) => (p.uids || []).join(',')).join('|') === '9,6|3' && pages[0].total === null && pages[0].next === '7.5' && pages.every((p) => p.attach) && pages[pages.length - 1].next === null,
    pages,
  );
  await call('forget', { account: A });
  imap.close();

  // A página enche no meio de um bloco examinado (anexo em 9, 7, 6 e 3; 8 só multipart/mixed): o cursor fica na última
  // que entrou (7), não no fim do bloco — senão a 6 se perde
  const cut = createImapServer({ ...cert });
  await cut.listen();
  for (let i = 1; i <= 10; i++) cut.add('INBOX', { subject: `Anexo ${i}`, seen: true, attach: [3, 6, 7, 9].includes(i), mixed: i === 8 });
  const B = 'borda-anexo-corte';
  check('vigia online (corte no meio do bloco)', await startAccount(B, accountConfig(cert, cut, null)), statesOf(B));
  const walked = await walkList(B, 'INBOX', 2, 10, 'search', { filters: { attachments: true } });
  check('corte no meio do bloco: 9,7 | 6,3 — nenhuma com anexo perdida nem repetida', !walked.erro && walked.fim && walked.seen.join(',') === '9,7,6,3', walked);
  await call('forget', { account: B });
  cut.close();
}

// ---------- 24-27. (1.6.0) gerenciar pastas ----------
const folderPaths = (res) => (res.ok ? res.value.map((f) => f.path) : []);
const cmdCount = (srv, ...names) => names.reduce((n, name) => n + srv.cmds(name).length, 0);

async function folderCrudCase(cert) {
  console.log('== 24. pastas (Dovecot, "/"): criar, recusas sem comando, respostas do servidor, renomear, mover, apagar e marcar como lida');
  const imap = createImapServer({
    ...cert,
    baseFolders: [['INBOX', null], ['Sent', '\\Sent'], ['Trash', '\\Trash'], ['Archive', '\\Archive']],
    extraFolders: ['Clientes', 'Clientes/2026', 'D1', 'D1/D2', 'D1/D2/D3', 'D1/D2/D3/D4', 'D1/D2/D3/D4/D5', 'D1/D2/D3/D4/D5/D6', 'D1/D2/D3/D4/D5/D6/D7', 'D1/D2/D3/D4/D5/D6/D7/D8'],
    folderReplies: {
      CREATE: (name) => ({ Fantasma: 'NO [ALREADYEXISTS] Mailbox already exists', Proibida: 'NO [NOPERM] Permission denied', Ruim: 'NO [CANNOT] Invalid mailbox name', Cheia: 'NO [LIMIT] Too many mailboxes' })[name] || null,
    },
  });
  await imap.listen();
  imap.add('Clientes/2026', { subject: 'Pasta 1', seen: true });
  imap.add('Clientes/2026', { subject: 'Pasta 2', seen: true });
  for (let i = 1; i <= 5; i++) imap.add('INBOX', { subject: `Não lida ${i}`, seen: false });
  const A = 'borda-pastas';
  check('vigia online', await startAccount(A, { ...accountConfig(cert, imap, null), archive: 'Clientes/2026' }), statesOf(A));

  let res = await screen('createFolder', { account: A, name: 'Projetos', parent: null });
  check('criar no topo: "Projetos", com SUBSCRIBE', res.ok && res.value.path === 'Projetos' && imap.folders.has('Projetos') && imap.subs.has('Projetos'), describe(res));
  res = await screen('createFolder', { account: A, name: '  Notas  ', parent: 'Clientes' });
  check('criar dentro de outra: "Clientes/Notas" (nome aparado)', res.ok && res.value.path === 'Clientes/Notas' && imap.folders.has('Clientes/Notas'), describe(res));
  const fl = await screen('folders', { account: A });
  const notas = fl.ok ? fl.value.find((f) => f.path === 'Clientes/Notas') : null;
  check('a lista nova traz a pasta, com pai, nível e noinferiors', !!notas && notas.parent === 'Clientes' && notas.level === 1 && notas.noinferiors === false && notas.subscribed === true, notas);

  const creates = imap.cmds('CREATE').length;
  const refusals = [
    ['a/b', null, 'invalid', /separador/],
    ['', null, 'invalid', /Dê um nome/],
    ['x*y', null, 'invalid', /\* % \\/],
    ['x‮y', null, 'invalid', /invisíveis/],
    ['Nova\u2060', null, 'invalid', /invisíveis/],
    ['No\u00adva', null, 'invalid', /invisíveis/],
    ['Nova\u2028x', null, 'invalid', /invisíveis/],
    ['\uff43\uff4c\uff49\uff45\uff4e\uff54\uff45\uff53', null, 'invalid', /Já existe/],
    ['Clien\u200btes', null, 'invalid', /invisíveis/],
    ['a'.repeat(101), null, 'invalid', /até 100/],
    ['..', null, 'invalid', /não serve/],
    ['INBOX', null, 'invalid', /reservado/],
    ['[Gmail]', null, 'invalid', /reservado/],
    ['Lixeira', null, 'invalid', /Já existe/],
    ['clientes', null, 'invalid', /Já existe/],
    ['Novo', 'Sent', 'invalid', /sistema/],
    ['Novo', 'Nao Existe', 'not-found', /não existe/],
    ['Fundo', 'D1/D2/D3/D4/D5/D6/D7/D8', 'invalid', /8 níveis/],
  ];
  const got = [];
  for (const [name, parent, code, re] of refusals) {
    const r = await screen('createFolder', { account: A, name, parent });
    got.push({ name: name.slice(0, 12), parent, ok: !r.ok && r.error.code === code && re.test(r.error.message), got: describe(r) });
  }
  check('nomes recusados no motor, sem CREATE no servidor', got.every((g) => g.ok) && imap.cmds('CREATE').length === creates, got.filter((g) => !g.ok));
  const answers = [];
  for (const [name, code, re] of [['Fantasma', 'invalid', /^Já existe uma pasta com esse nome\.$/], ['Proibida', 'protocol', /^Sem permissão/], ['Ruim', 'protocol', /^O servidor não aceita esse nome/], ['Cheia', 'protocol', /limite de pastas/]]) {
    const r = await screen('createFolder', { account: A, name, parent: null });
    answers.push({ name, ok: !r.ok && r.error.code === code && re.test(r.error.message), got: describe(r) });
  }
  check('respostas do servidor (ALREADYEXISTS, NOPERM, CANNOT, LIMIT) na frase da tabela', answers.every((a) => a.ok), answers);
  const bad = await screen('createFolder', { account: A, name: 5, parent: null });
  check('nome que não é texto: invalid ("Nome de pasta inválido")', !bad.ok && bad.error.code === 'invalid' && /^Nome de pasta inválido/.test(bad.error.message), describe(bad));

  // Renomear: a Entrada selecionada antes (nunca CLOSE), filhas juntas, a pasta de arquivo segue
  await screen('list', { account: A, folder: 'Clientes/2026', limit: 10 });
  let mark = events.length;
  let logMark = imap.log.length;
  res = await screen('renameFolder', { account: A, folder: 'Clientes', name: 'Clientes Antigos' });
  const renameAt = imap.log.findIndex((e, i) => i >= logMark && e.cmd === 'RENAME');
  const lastSelect = imap.log.slice(logMark, renameAt).filter((e) => e.cmd === 'SELECT' || e.cmd === 'EXAMINE').pop();
  const moved = res.ok ? res.value.moved.map((m) => `${m.from}>${m.to}`).sort() : [];
  check(
    'renomear com filhas: caminho novo, moved com as 3, a Entrada selecionada antes, sem CLOSE',
    res.ok && res.value.path === 'Clientes Antigos' && res.value.from === 'Clientes' && JSON.stringify(moved) === JSON.stringify(['Clientes/2026>Clientes Antigos/2026', 'Clientes/Notas>Clientes Antigos/Notas', 'Clientes>Clientes Antigos']) && imap.folders.has('Clientes Antigos/2026') && !!lastSelect && /INBOX/.test(lastSelect.line) && imap.cmds('CLOSE').length === 0,
    { res: describe(res), moved, lastSelect: lastSelect && lastSelect.line },
  );
  const cfg = await waitFor(() => eventsOf(A, 'config', mark).find((e) => e.data.archive === 'Clientes Antigos/2026'), 3000);
  check('a pasta de arquivo segue o caminho novo (evento config)', !!cfg, eventsOf(A, 'config', mark).map((e) => e.data));
  // Assinaturas (o servidor falso lista todas no LSUB): SUBSCRIBE nos caminhos novos e UNSUBSCRIBE nos velhos
  const subsNow = [...imap.subs].sort();
  check('renomear leva as assinaturas: as 3 no caminho novo, nenhuma no velho', ['Clientes Antigos', 'Clientes Antigos/2026', 'Clientes Antigos/Notas'].every((x) => imap.subs.has(x)) && !subsNow.some((x) => x === 'Clientes' || x.startsWith('Clientes/')), subsNow);
  const list2 = await screen('list', { account: A, folder: 'Clientes Antigos/2026', limit: 10 });
  check('a subpasta abre pelo caminho novo', list2.ok && list2.value.messages.length === 2, describe(list2));
  const renames = imap.cmds('RENAME').length;
  const rr = [];
  for (const [p, code, re] of [
    [{ folder: 'Clientes Antigos', name: 'X', parent: 'Clientes Antigos/2026' }, 'invalid', /dentro dela mesma/],
    [{ folder: 'Sent', name: 'Enviadas' }, 'invalid', /sistema/],
    [{ folder: 'INBOX', name: 'Caixa' }, 'invalid', /sistema/],
    [{ folder: 'Sumiu', name: 'Outra' }, 'not-found', /não existe/],
    [{ folder: 'Projetos', name: 'clientes antigos' }, 'invalid', /Já existe/],
    [{ folder: 'Projetos', name: 'a/b' }, 'invalid', /separador/],
  ]) {
    const r = await screen('renameFolder', { account: A, ...p });
    rr.push({ p: p.folder, ok: !r.ok && r.error.code === code && re.test(r.error.message), got: describe(r) });
  }
  check('renomear recusado sem RENAME (para dentro de si, especial, Entrada, sumiu, repetida, separador)', rr.every((x) => x.ok) && imap.cmds('RENAME').length === renames, rr.filter((x) => !x.ok));
  res = await screen('renameFolder', { account: A, folder: 'Projetos', name: 'Projetos', parent: 'Clientes Antigos' });
  check('mover para dentro de outra (mesmo nome)', res.ok && res.value.path === 'Clientes Antigos/Projetos' && imap.folders.has('Clientes Antigos/Projetos'), describe(res));
  res = await screen('renameFolder', { account: A, folder: 'Clientes Antigos/Projetos', name: 'Projetos', parent: null });
  check('e de volta para o topo', res.ok && res.value.path === 'Projetos' && imap.folders.has('Projetos'), describe(res));

  // Apagar: plano, expect, a mais funda primeiro, Lixeira, UNSUBSCRIBE, arquivo = null
  imap.add('Clientes Antigos/Notas', { subject: 'Pasta 3', seen: true });
  logMark = imap.log.length;
  const plan = await screen('deleteFolder', { account: A, folder: 'Clientes Antigos', dryRun: true });
  check('plano (dryRun): trash, 3 mensagens, 2 subpastas, nada mexido', plan.ok && plan.value.mode === 'trash' && plan.value.messages === 3 && plan.value.subfolders === 2 && imap.log.slice(logMark).every((e) => !/^(MOVE|DELETE|UID MOVE)$/.test(e.cmd)), plan.ok ? plan.value : describe(plan));
  const few = await screen('deleteFolder', { account: A, folder: 'Clientes Antigos', subfolders: 2, box: boxNow(A), expect: 2, mode: 'trash' });
  check('expect menor que o servidor tem: canceled, nada apagado', !few.ok && few.error.code === 'canceled' && imap.folders.has('Clientes Antigos/2026') && imap.cmds('DELETE').length === 0, describe(few));
  const noExpect = await screen('deleteFolder', { account: A, folder: 'Clientes Antigos', subfolders: 2, box: boxNow(A), mode: 'trash' });
  const noMode = await screen('deleteFolder', { account: A, folder: 'Clientes Antigos', subfolders: 2, box: boxNow(A), expect: 3 });
  const badMode = await screen('deleteFolder', { account: A, folder: 'Clientes Antigos', subfolders: 2, box: boxNow(A), expect: 3, mode: 'lixo' });
  check('sem expect, sem modo ou modo desconhecido (e sem dryRun): invalid, nada apagado', [noExpect, noMode, badMode].every((r) => !r.ok && r.error.code === 'invalid') && imap.cmds('DELETE').length === 0 && imap.moves === 0, [noExpect, noMode, badMode].map(describe));
  mark = events.length;
  logMark = imap.log.length;
  const trashBefore = imap.folders.get('Trash').msgs.length;
  res = await screen('deleteFolder', { account: A, folder: 'Clientes Antigos', subfolders: 2, box: boxNow(A), expect: 3, mode: 'trash' });
  const deletes = imap.log.slice(logMark).filter((e) => e.cmd === 'DELETE').map((e) => unquote(e.line.replace(/^DELETE\s+/i, '')));
  const unsubs = imap.log.slice(logMark).filter((e) => e.cmd === 'UNSUBSCRIBE').length;
  check(
    'apagar: as 3 mensagens na Lixeira, a mais funda primeiro, a pasta pai por último, UNSUBSCRIBE, nenhuma selecionada no DELETE',
    res.ok && res.value.mode === 'trash' && res.value.messages === 3 && res.value.subfolders === 2 && imap.folders.get('Trash').msgs.length === trashBefore + 3 && deletes[deletes.length - 1] === 'Clientes Antigos' && deletes.length === 3 && !imap.folders.has('Clientes Antigos') && unsubs === 3 && imap.cmds('DELETE-SELECIONADA').every((e) => e.line === 'não'),
    { res: describe(res), deletes, unsubs },
  );
  check('moved traz as 3 com to null', res.ok && res.value.moved.length === 3 && res.value.moved.every((m) => m.to === null), res.ok ? res.value.moved : null);
  const cfg2 = await waitFor(() => eventsOf(A, 'config', mark).find((e) => e.data.archive === null), 3000);
  check('a pasta de arquivo apagada: evento config com archive null', !!cfg2, eventsOf(A, 'config', mark).map((e) => e.data));
  const gone = await screen('deleteFolder', { account: A, folder: 'Clientes Antigos', dryRun: true });
  check('apagar pasta que sumiu: not-found', !gone.ok && gone.error.code === 'not-found', describe(gone));
  const sys = await screen('deleteFolder', { account: A, folder: 'Trash', dryRun: true });
  check('apagar especial: invalid', !sys.ok && sys.error.code === 'invalid', describe(sys));
  res = await screen('createFolder', { account: A, name: 'Vazia', parent: null });
  const movesBefore = imap.moves;
  const emptyPlan = await screen('deleteFolder', { account: A, folder: 'Vazia', dryRun: true });
  const emptyDel = await screen('deleteFolder', { account: A, folder: 'Vazia', subfolders: 0, box: boxNow(A), expect: 0, mode: 'trash' });
  check('pasta vazia: plano com 0 e apaga sem MOVE', emptyPlan.ok && emptyPlan.value.messages === 0 && emptyDel.ok && !imap.folders.has('Vazia') && imap.moves === movesBefore, { plan: emptyPlan.ok ? emptyPlan.value : describe(emptyPlan), del: describe(emptyDel), moves: imap.moves });

  // Marcar tudo como lida
  mark = events.length;
  res = await screen('markFolderRead', { account: A, folder: 'INBOX' });
  const storeLine = (imap.cmds('UID STORE').pop() || {}).line || '';
  check('marcar tudo como lida: count 5, todas \\Seen, um UID STORE de intervalo, SILENT', res.ok && res.value.count === 5 && imap.folders.get('INBOX').msgs.every((m) => m.flags.has('\\Seen')) && /^UID STORE 1:\d+ \+FLAGS\.SILENT/i.test(storeLine), { res: res.ok ? res.value : describe(res), storeLine });
  const unread = await waitFor(() => eventsOf(A, 'unread', mark).find((e) => e.data.inbox === 0), 5000);
  check("evento 'unread' da Entrada com 0", !!unread, eventsOf(A, 'unread', mark).map((e) => e.data));
  res = await screen('markFolderRead', { account: A, folder: 'INBOX' });
  check('de novo, sem não lidas: count 0', res.ok && res.value.count === 0, describe(res));
  res = await screen('markFolderRead', { account: A, folder: 'Sumiu' });
  check('marcar pasta que sumiu: not-found', !res.ok && res.error.code === 'not-found', describe(res));
  check('log de pastas só com códigos e contagens', logsOf(A).filter((l) => /pasta/.test(l)).every((l) => !/Clientes|Projetos|Notas|Fantasma|Proibida|Vazia|Lixeira/.test(l)) && logsOf(A).some((l) => /^pasta apagada subpastas=2 mensagens=3 modo=trash$/.test(l)), logsOf(A).filter((l) => /pasta/.test(l)).slice(-6));
  await call('forget', { account: A });
  imap.close();
}

async function folderCourierCase(cert) {
  console.log('== 25. pastas no cPanel/Courier (NAMESPACE "INBOX." e "."), \\NoInferiors e prazo vencido');
  const imap = createImapServer({
    ...cert,
    delimiter: '.',
    namespace: '(("INBOX." "."))',
    baseFolders: [['INBOX', null], ['INBOX.Sent', '\\Sent'], ['INBOX.Trash', '\\Trash']],
    extraFolders: [{ name: 'INBOX.Folha', flags: ['\\NoInferiors'] }],
  });
  await imap.listen();
  const A = 'borda-pastas-courier';
  check('vigia online', await startAccount(A, accountConfig(cert, imap, null)), statesOf(A));
  let res = await screen('createFolder', { account: A, name: 'Clientes', parent: null });
  check('criar no topo vira "INBOX.Clientes"', res.ok && res.value.path === 'INBOX.Clientes' && imap.folders.has('INBOX.Clientes'), describe(res));
  res = await screen('createFolder', { account: A, name: '2027', parent: 'INBOX.Clientes' });
  check('subpasta com o delimitador "."', res.ok && res.value.path === 'INBOX.Clientes.2027', describe(res));
  const fl = await screen('folders', { account: A });
  const folha = fl.ok ? fl.value.find((f) => f.path === 'INBOX.Folha') : null;
  const cli = fl.ok ? fl.value.find((f) => f.path === 'INBOX.Clientes') : null;
  check('lista: as de dentro da Entrada são raízes; \\NoInferiors marcada', !!folha && folha.noinferiors === true && !!cli && cli.parent === null && cli.level === 0, { folha, cli });
  const creates = imap.cmds('CREATE').length;
  const a = await screen('createFolder', { account: A, name: 'a.b', parent: null });
  const b = await screen('createFolder', { account: A, name: 'Sub', parent: 'INBOX.Folha' });
  check('"a.b" (o separador) e subpasta de \\NoInferiors: invalid, sem CREATE', !a.ok && a.error.code === 'invalid' && /“\.”/.test(a.error.message) && !b.ok && b.error.code === 'invalid' && imap.cmds('CREATE').length === creates, { a: describe(a), b: describe(b) });
  res = await screen('renameFolder', { account: A, folder: 'INBOX.Clientes', name: 'Contas' });
  check('renomear fica dentro da Entrada ("INBOX.Contas", filha junto)', res.ok && res.value.path === 'INBOX.Contas' && imap.folders.has('INBOX.Contas.2027'), describe(res));
  const late = await call('createFolder', { account: A, name: 'Tarde', parent: null, deadline: Date.now() - 10 });
  check('prazo do main já vencido: recusa (offline, "demorou demais") sem CREATE', !late.ok && late.error.code === 'offline' && imap.cmds('CREATE').length === creates && !imap.folders.has('INBOX.Tarde'), describe(late));
  await call('forget', { account: A });
  imap.close();
}

async function folderGmailCase(cert) {
  console.log('== 26. pastas no Gmail (X-GM-EXT-1): apagar marcador sem mover nada; "[Gmail]" intocável');
  const imap = createImapServer({
    ...cert,
    caps: `${CAPS} X-GM-EXT-1`,
    baseFolders: [['INBOX', null], ['[Gmail]', null, ['\\Noselect']], ['[Gmail]/Sent Mail', '\\Sent'], ['[Gmail]/Trash', '\\Trash'], ['[Gmail]/All Mail', '\\All']],
    extraFolders: ['Rotulo'],
  });
  await imap.listen();
  imap.add('Rotulo', { subject: 'Marcada 1', seen: true });
  imap.add('Rotulo', { subject: 'Marcada 2', seen: true });
  const A = 'borda-pastas-gmail';
  check('vigia online', await startAccount(A, accountConfig(cert, imap, null)), statesOf(A));
  const plan = await screen('deleteFolder', { account: A, folder: 'Rotulo', dryRun: true });
  check('plano: labels, 2 mensagens', plan.ok && plan.value.mode === 'labels' && plan.value.messages === 2, plan.ok ? plan.value : describe(plan));
  const res = await screen('deleteFolder', { account: A, folder: 'Rotulo', subfolders: 0, box: boxNow(A), expect: 2, mode: 'labels' });
  check('apagar marcador: DELETE sem nenhum MOVE antes', res.ok && res.value.mode === 'labels' && imap.moves === 0 && imap.cmds('UID MOVE').length === 0 && !imap.folders.has('Rotulo') && imap.folders.get('[Gmail]/Trash').msgs.length === 0, describe(res));
  const creates = imap.cmds('CREATE').length;
  const a = await screen('createFolder', { account: A, name: 'X', parent: '[Gmail]' });
  const b = await screen('createFolder', { account: A, name: '[Gmail]', parent: null });
  const c = await screen('renameFolder', { account: A, folder: '[Gmail]', name: 'Google' });
  const d = await screen('deleteFolder', { account: A, folder: '[Gmail]', dryRun: true });
  check('"[Gmail]": não recebe subpasta, nome reservado, não renomeia nem apaga (sem comando)', !a.ok && !b.ok && !c.ok && !d.ok && imap.cmds('CREATE').length === creates && imap.cmds('RENAME').length === 0 && imap.cmds('DELETE').length === 1, { a: describe(a), b: describe(b), c: describe(c), d: describe(d) });
  await call('forget', { account: A });
  imap.close();
}

async function folderRaceCase(cert) {
  console.log('== 27. apagar pasta: mensagem que chega durante o mover, queda no MOVE e CREATE repetido depois de um prazo');
  let arrive = 0;
  const imap = createImapServer({
    ...cert,
    baseFolders: [['INBOX', null], ['Sent', '\\Sent'], ['Trash', '\\Trash']],
    extraFolders: ['Uma', 'Sempre', 'Queda'],
    onMove: (srv, from) => {
      // "Uma": chega uma mensagem depois do 1º MOVE; "Sempre": chega depois de cada MOVE
      if ((from === 'Uma' && arrive++ === 0) || from === 'Sempre') srv.add(from, { subject: 'Chegou agora', seen: false });
    },
    dropMoveOnce: false,
  });
  await imap.listen();
  imap.add('Uma', { subject: 'Velha', seen: true });
  imap.add('Sempre', { subject: 'Velha', seen: true });
  const A = 'borda-pastas-corrida';
  check('vigia online', await startAccount(A, accountConfig(cert, imap, null)), statesOf(A));
  let res = await screen('deleteFolder', { account: A, folder: 'Uma', subfolders: 0, box: boxNow(A), expect: 1, mode: 'trash' });
  check('chegou uma no meio: move de novo e apaga (2 na Lixeira)', res.ok && imap.moves === 2 && !imap.folders.has('Uma') && imap.folders.get('Trash').msgs.length === 2, { res: describe(res), moves: imap.moves });
  const deletes = imap.cmds('DELETE').length;
  res = await screen('deleteFolder', { account: A, folder: 'Sempre', subfolders: 0, box: boxNow(A), expect: 1, mode: 'trash' });
  check('continua chegando: para sem DELETE (canceled) e a pasta fica', !res.ok && res.error.code === 'canceled' && imap.cmds('DELETE').length === deletes && imap.folders.has('Sempre'), describe(res));
  await call('forget', { account: A });
  imap.close();

  const drop = createImapServer({ ...cert, baseFolders: [['INBOX', null], ['Sent', '\\Sent'], ['Trash', '\\Trash']], extraFolders: ['Queda'], dropMoveOnce: true });
  await drop.listen();
  drop.add('Queda', { subject: 'Velha', seen: true });
  const B = 'borda-pastas-queda';
  check('vigia online (queda no MOVE)', await startAccount(B, accountConfig(cert, drop, null)), statesOf(B));
  res = await screen('deleteFolder', { account: B, folder: 'Queda', subfolders: 0, box: boxNow(B), expect: 1, mode: 'trash' });
  check('queda no MOVE: erro de conexão e a pasta fica', !res.ok && res.error.code === 'offline' && drop.folders.has('Queda') && drop.cmds('DELETE').length === 0, describe(res));
  res = await screen('deleteFolder', { account: B, folder: 'Queda', subfolders: 0, box: boxNow(B), expect: 1, mode: 'trash' });
  check('tentar de novo conclui', res.ok && !drop.folders.has('Queda') && drop.folders.get('Trash').msgs.length === 1, describe(res));
  await call('forget', { account: B });
  drop.close();

  // CREATE que o servidor fez, mas a resposta não chegou (prazo): o 2º pedido não diz "já existe"
  let silent = true;
  const slow = createImapServer({ ...cert, folderReplies: { CREATE: (name) => (name === 'Lenta' && silent ? ((silent = false), 'SEM-RESPOSTA') : null) } });
  await slow.listen();
  const C = 'borda-pastas-create';
  check('vigia online (CREATE sem resposta)', await startAccount(C, accountConfig(cert, slow, null)), statesOf(C));
  res = await call('createFolder', { account: C, name: 'Lenta', parent: null, deadline: Date.now() + 4000 }, 8000);
  const first = describe(res);
  res = await screen('createFolder', { account: C, name: 'Lenta', parent: null });
  check('CREATE repetido depois do prazo: a pasta que o pedido anterior criou conta como criada', res.ok && res.value.path === 'Lenta', { first, second: describe(res) });
  await call('forget', { account: C });
  slow.close();
}

async function folderReviewCase(cert) {
  console.log('== 28. revisão das pastas: modo confirmado, pasta contada vazia, servidor sem MOVE, linha longa, assinaturas penduradas, erro no meio, "para sempre", nomes, Gmail sem \\All, BADCHARSET, \\Noselect');
  const BASE = [['INBOX', null], ['Sent', '\\Sent'], ['Trash', '\\Trash']];
  const total = (srv, subject) => [...srv.folders.values()].reduce((n, f) => n + f.msgs.filter((m) => m.subject === subject).length, 0);

  // (a) O modo muda entre o plano e o apagar: a Lixeira some → canceled, nada apagado; e o contrário (era "para sempre")
  const a = createImapServer({ ...cert, baseFolders: BASE, extraFolders: ['Velha'] });
  await a.listen();
  a.add('Velha', { subject: 'Um', seen: true });
  a.add('Velha', { subject: 'Dois', seen: true });
  const A = 'borda-revisao-modo';
  check('vigia online (modo)', await startAccount(A, accountConfig(cert, a, null)), statesOf(A));
  let plan = await screen('deleteFolder', { account: A, folder: 'Velha', dryRun: true });
  const trashBox = a.folders.get('Trash');
  a.folders.delete('Trash');
  let res = await screen('deleteFolder', { account: A, folder: 'Velha', subfolders: 0, box: boxNow(A), expect: 2, mode: plan.ok ? plan.value.mode : 'trash' });
  check('a Lixeira sumiu depois do plano (trash): canceled com o motivo, nenhum DELETE, as 2 mensagens ficam', plan.ok && plan.value.mode === 'trash' && !res.ok && res.error.code === 'canceled' && /Lixeira não está mais disponível/.test(res.error.message) && a.cmds('DELETE').length === 0 && total(a, 'Um') + total(a, 'Dois') === 2 && logsOf(A).some((l) => /o modo mudou desde a confirmação \(trash → forever\)/.test(l)), describe(res));
  plan = await screen('deleteFolder', { account: A, folder: 'Velha', dryRun: true });
  a.folders.set('Trash', trashBox);
  res = await screen('deleteFolder', { account: A, folder: 'Velha', subfolders: 0, box: boxNow(A), expect: 2, mode: plan.ok ? plan.value.mode : 'forever' });
  check('confirmado "para sempre" e a Lixeira voltou: canceled ("O servidor mudou"), nada apagado', plan.ok && plan.value.mode === 'forever' && !res.ok && res.error.code === 'canceled' && /mudou desde a confirmação/.test(res.error.message) && a.folders.has('Velha') && a.cmds('DELETE').length === 0, describe(res));
  await call('forget', { account: A });
  a.close();

  // (b) Modo trash: a pasta contada vazia também é esvaziada e conferida (chegou mensagem nela durante o apagar)
  const b = createImapServer({ ...cert, baseFolders: BASE, extraFolders: ['P', 'P/C'], onMove: (srv, from) => from === 'P/C' && srv.add('P', { subject: 'Chegou na mae', seen: false }) });
  await b.listen();
  b.add('P/C', { subject: 'Na filha', seen: true });
  const B = 'borda-revisao-vazia';
  check('vigia online (contada vazia)', await startAccount(B, accountConfig(cert, b, null)), statesOf(B));
  plan = await screen('deleteFolder', { account: B, folder: 'P', dryRun: true });
  res = await screen('deleteFolder', { account: B, folder: 'P', subfolders: 1, box: boxNow(B), expect: 1, mode: 'trash' });
  const trashB = b.folders.get('Trash').msgs.map((m) => m.subject);
  check('a que chegou na mãe (contada vazia) vai para a Lixeira antes do DELETE', plan.ok && plan.value.messages === 1 && res.ok && !b.folders.has('P') && trashB.includes('Chegou na mae') && trashB.includes('Na filha'), { res: describe(res), trashB });
  await call('forget', { account: B });
  b.close();

  // (c) Servidor sem MOVE (COPY + STORE \Deleted + EXPUNGE): a que chega durante o COPY não é marcada nem apagada
  let armed = true;
  const c = createImapServer({
    ...cert,
    caps: 'IMAP4rev1 IDLE UIDPLUS',
    baseFolders: BASE,
    extraFolders: ['X'],
    onCopy: (srv, from) => {
      if (from === 'X' && armed) {
        armed = false;
        srv.add('X', { subject: 'Chegou durante o COPY', seen: false });
      }
    },
  });
  await c.listen();
  c.add('X', { subject: 'Velha 1', seen: true });
  c.add('X', { subject: 'Velha 2', seen: true });
  const C = 'borda-revisao-semmove';
  check('vigia online (sem MOVE)', await startAccount(C, accountConfig(cert, c, null)), statesOf(C));
  res = await screen('deleteFolder', { account: C, folder: 'X', subfolders: 0, box: boxNow(C), expect: 2, mode: 'trash' });
  const trashC = c.folders.get('Trash').msgs.map((m) => m.subject);
  const storesC = c.cmds('UID STORE').map((e) => e.line);
  check('sem MOVE: tudo na Lixeira (a do meio do COPY também), STORE e EXPUNGE só por UID num intervalo fechado', res.ok && !c.folders.has('X') && trashC.includes('Chegou durante o COPY') && trashC.length === 3 && c.cmds('STORE').length === 0 && c.cmds('EXPUNGE').length === 0 && storesC.every((l) => /^UID STORE 1:\d+ /.test(l)), { res: describe(res), trashC, storesC });
  await call('forget', { account: C });
  c.close();

  // (d) Marcar tudo como lida com 12 000 não lidas espalhadas e o limite de linha de 64 KiB do Dovecot
  const d = createImapServer({ ...cert, baseFolders: BASE, extraFolders: ['Boletins'], maxLine: 64 * 1024 });
  await d.listen();
  const bol = d.folders.get('Boletins');
  for (let i = 0; i < 24000; i++) bol.msgs.push({ uid: bol.uidNext++, subject: `B${i}`, messageId: `<b${i}@x>`, flags: new Set(i % 2 ? ['\\Seen'] : []), mixed: false, attach: false });
  const D = 'borda-revisao-linha';
  check('vigia online (linha longa)', await startAccount(D, accountConfig(cert, d, null)), statesOf(D));
  res = await screen('markFolderRead', { account: D, folder: 'Boletins' });
  check('12 000 não lidas espalhadas: count 12000, nenhuma linha longa, todas lidas', res.ok && res.value.count === 12000 && d.cmds('LINHA-LONGA').length === 0 && bol.msgs.every((m) => m.flags.has('\\Seen')), { res: res.ok ? res.value : describe(res), longas: d.cmds('LINHA-LONGA').map((e) => e.line) });
  await call('forget', { account: D });
  d.close();

  // (e) RENAME feito e o SUBSCRIBE pendurado: o renomear responde ok no prazo, a pasta de arquivo segue e a conta continua
  const e = createImapServer({ ...cert, baseFolders: BASE, extraFolders: ['Arq'], hangSubscribe: true });
  await e.listen();
  const E = 'borda-revisao-assinatura';
  check('vigia online (SUBSCRIBE pendurado)', await startAccount(E, { ...accountConfig(cert, e, null), archive: 'Arq' }), statesOf(E));
  let mark = events.length;
  const t0 = Date.now();
  res = await call('renameFolder', { account: E, folder: 'Arq', name: 'Arquivo 2026', deadline: Date.now() + 10000 }, 20000);
  const took = Date.now() - t0;
  const cfgE = await waitFor(() => eventsOf(E, 'config', mark).find((x) => x.data.archive === 'Arquivo 2026'), 3000);
  check('assinatura pendurada: ok antes do prazo, moved e a pasta de arquivo no caminho novo, log com o motivo', res.ok && res.value.path === 'Arquivo 2026' && res.value.moved.length === 1 && took < 9500 && !!cfgE && e.folders.has('Arquivo 2026') && logsOf(E).some((l) => /assinaturas não acompanharam \(tempo esgotado; 0 de 1\)/.test(l)), { res: describe(res), took, cfg: eventsOf(E, 'config', mark).map((x) => x.data) });
  e.hangSubscribe = false;
  res = await screen('folders', { account: E });
  check('depois dela, a conta continua (a conexão de trabalho foi refeita)', res.ok && folderPaths(res).includes('Arquivo 2026'), describe(res));
  await call('forget', { account: E });
  e.close();

  // (f) Erro no meio do apagar: as que já saíram vão no erro (detail.moved) e saem da configuração
  const f = createImapServer({ ...cert, baseFolders: BASE, extraFolders: ['Q', 'Q/A', 'Q/B'], folderReplies: { DELETE: (n) => (n === 'Q/B' ? 'NO [NOPERM] Permission denied' : null) } });
  await f.listen();
  const F = 'borda-revisao-meio';
  check('vigia online (erro no meio)', await startAccount(F, { ...accountConfig(cert, f, null), archive: 'Q/A' }), statesOf(F));
  mark = events.length;
  res = await screen('deleteFolder', { account: F, folder: 'Q', subfolders: 2, box: boxNow(F), expect: 0, mode: 'trash' });
  const goneF = ['Q', 'Q/A', 'Q/B'].filter((x) => !f.folders.has(x));
  const movedF = !res.ok && res.error.detail && Array.isArray(res.error.detail.moved) ? res.error.detail.moved : null;
  const cfgF = await waitFor(() => eventsOf(F, 'config', mark).find((x) => x.data.archive === null), 3000);
  check('erro no meio: protocol, detail.moved = as que saíram (to null), a pasta de arquivo que saiu vira null', !res.ok && res.error.code === 'protocol' && goneF.length >= 1 && !!movedF && JSON.stringify(movedF.map((m) => m.from).sort()) === JSON.stringify(goneF.sort()) && movedF.every((m) => m.to === null) && f.folders.has('Q') && (goneF.includes('Q/A') ? !!cfgF : true), { res: describe(res), goneF, movedF });
  await call('forget', { account: F });
  f.close();

  // (g) "Para sempre" (sem Lixeira): chegou depois do plano = canceled sem DELETE; chegou entre a contagem e o DELETE
  // (reconferência) = canceled com a filha já apagada em detail.moved; prazo entre uma pasta e outra = offline
  let g;
  g = createImapServer({
    ...cert,
    baseFolders: [['INBOX', null], ['Sent', '\\Sent']],
    extraFolders: ['Sem', 'Sem/Filha', 'Lenta', 'Lenta/F'],
    folderReplies: {
      DELETE: (n) => {
        if (n === 'Sem/Filha') g.add('Sem', { subject: 'Chegou no meio', seen: false });
        if (n === 'Lenta/F') return { delay: 5500 };
        return null;
      },
    },
  });
  await g.listen();
  g.add('Sem', { subject: 'S1', seen: true });
  g.add('Sem', { subject: 'S2', seen: true });
  g.add('Lenta', { subject: 'L1', seen: true });
  const G = 'borda-revisao-sempre';
  check('vigia online (para sempre)', await startAccount(G, accountConfig(cert, g, null)), statesOf(G));
  plan = await screen('deleteFolder', { account: G, folder: 'Sem', dryRun: true });
  g.add('Sem', { subject: 'Depois do plano', seen: false });
  res = await screen('deleteFolder', { account: G, folder: 'Sem', subfolders: 1, box: boxNow(G), expect: plan.ok ? plan.value.messages : 2, mode: 'forever' });
  check('para sempre: chegou depois do plano → canceled, nenhum DELETE, nada some', plan.ok && plan.value.mode === 'forever' && plan.value.messages === 2 && !res.ok && res.error.code === 'canceled' && g.cmds('DELETE').length === 0 && g.folders.get('Sem').msgs.length === 3, { plan: plan.ok ? plan.value : describe(plan), res: describe(res) });
  plan = await screen('deleteFolder', { account: G, folder: 'Sem', dryRun: true });
  res = await screen('deleteFolder', { account: G, folder: 'Sem', subfolders: 1, box: boxNow(G), expect: plan.ok ? plan.value.messages : 3, mode: 'forever' });
  const movedG = !res.ok && res.error.detail ? res.error.detail.moved : null;
  check('para sempre: chegou entre a contagem e o DELETE → reconfere, canceled; a filha (vazia) saiu e vai em detail.moved', !res.ok && res.error.code === 'canceled' && g.folders.has('Sem') && !g.folders.has('Sem/Filha') && g.folders.get('Sem').msgs.length === 4 && JSON.stringify(movedG) === JSON.stringify([{ from: 'Sem/Filha', to: null }]), { res: describe(res), movedG });
  res = await call('deleteFolder', { account: G, folder: 'Lenta', subfolders: 1, box: boxNow(G), expect: 1, mode: 'forever', deadline: Date.now() + 9000 }, 20000);
  check('prazo perto do fim entre uma pasta e outra: offline ("parte da pasta"), a mãe fica, a filha em detail.moved', !res.ok && res.error.code === 'offline' && /parte da pasta/.test(res.error.message) && g.folders.has('Lenta') && !g.folders.has('Lenta/F') && g.folders.get('Lenta').msgs.length === 1 && res.error.detail && JSON.stringify(res.error.detail.moved) === JSON.stringify([{ from: 'Lenta/F', to: null }]), describe(res));
  await call('forget', { account: G });
  g.close();

  // (h) Nomes e árvores: subpasta com nome cru embaixo de "Orçamentos" (mUTF-7) não deixa apagar; Gmail sem
  // "Todos os e-mails" não é 'labels'; \Noselect sem especiais não renomeia nem apaga; BADCHARSET na busca
  const h = createImapServer({
    ...cert,
    caps: `${CAPS} X-GM-EXT-1 WITHIN`,
    baseFolders: [...BASE, ['Grupo', null, ['\\Noselect']]],
    extraFolders: ['Or&AOc-amentos', 'Or&AOc-amentos/P&D', 'Grupo/Filha', 'Rot'],
    searchNo: { re: /CHARSET/i, reply: 'NO [BADCHARSET] (US-ASCII) Unsupported charset' },
  });
  await h.listen();
  h.add('Rot', { subject: 'R1', seen: true });
  const H = 'borda-revisao-nomes';
  check('vigia online (nomes)', await startAccount(H, accountConfig(cert, h, null)), statesOf(H));
  const fl = await screen('folders', { account: H });
  const orc = fl.ok ? fl.value.find((x) => x.name === 'Orçamentos') : null;
  const raw = fl.ok ? fl.value.find((x) => x.unreachable && x.path === 'Or&AOc-amentos/P&D') : null;
  const r1 = orc ? await screen('deleteFolder', { account: H, folder: orc.path, dryRun: true }) : { ok: false, error: { code: '?', message: 'sem Orçamentos' } };
  check('subpasta com nome cru embaixo de "Orçamentos": apagar recusado (invalid) sem DELETE', !!orc && !!raw && raw.parent === orc.path && !r1.ok && r1.error.code === 'invalid' && /subpasta desta pasta/.test(r1.error.message) && h.cmds('DELETE').length === 0, { orc: orc && orc.path, raw, r1: describe(r1) });
  const r2 = await screen('deleteFolder', { account: H, folder: 'Rot', dryRun: true });
  check('X-GM-EXT-1 sem "Todos os e-mails": o plano não é "labels" (é "trash")', r2.ok && r2.value.mode === 'trash', r2.ok ? r2.value : describe(r2));
  const r3 = await screen('renameFolder', { account: H, folder: 'Grupo', name: 'Outro' });
  const r4 = await screen('deleteFolder', { account: H, folder: 'Grupo', dryRun: true });
  check('\\Noselect sem especiais: renomear e apagar recusados (invalid, "só agrupa"), sem RENAME nem DELETE', !r3.ok && r3.error.code === 'invalid' && /só agrupa/.test(r3.error.message) && !r4.ok && r4.error.code === 'invalid' && /só agrupa/.test(r4.error.message) && h.cmds('RENAME').length === 0 && h.cmds('DELETE').length === 0, { r3: describe(r3), r4: describe(r4) });
  const r5 = await screen('search', { account: H, folder: 'INBOX', query: 'ação', filters: { keyword: 'palette_trabalho' } });
  check('[BADCHARSET] na busca com etiqueta: unsupported do texto (não "por etiqueta"), a conexão segue', !r5.ok && r5.error.code === 'unsupported' && /acento/.test(r5.error.message) && h.cmds('SEARCH-NO').length === 1, describe(r5));
  const r6 = await screen('search', { account: H, folder: 'INBOX', filters: { since: '2026-12-01' } });
  const within = (h.cmds('UID SEARCH').pop() || {}).line || '';
  const younger = Number((/YOUNGER (\d+)/.exec(within) || [])[1]);
  const expected = (Date.now() - new Date(2026, 11, 1).getTime()) / 1000;
  check('WITHIN: "desde 01/12" vira YOUNGER contado da meia-noite local (não da UTC)', r6.ok && Number.isFinite(younger) && Math.abs(younger - expected) < 120, { res: describe(r6), within, expected: Math.round(expected) });
  await call('forget', { account: H });
  h.close();
}

// ---------- 29. etiquetas: setTags põe e tira a palavra-chave e confere no servidor ----------
async function tagsStoreCase(cert) {
  console.log('== 29. etiquetas: setTags (UID STORE da palavra-chave), conferência, pedidos inválidos, not-found');
  const imap = createImapServer({ ...cert });
  await imap.listen();
  for (let i = 1; i <= 5; i++) imap.add('INBOX', { subject: `Etiqueta-${i}`, seen: true, flags: i === 5 ? ['palette_casa'] : [] });
  const A = 'borda-etiquetas';
  check('vigia online', await startAccount(A, accountConfig(cert, imap, null)), statesOf(A));
  const mark = events.length;
  const flagsOf = (uid) => [...imap.folders.get('INBOX').msgs.find((m) => m.uid === uid).flags];
  let res = await screen('setTags', { account: A, folder: 'INBOX', uids: [1, 2, 3], add: ['palette_trabalho'], remove: [] });
  const stores = imap.cmds('UID STORE');
  const verify = imap.cmds('UID FETCH').filter((e) => /FLAGS/i.test(e.line) && !/ENVELOPE/i.test(e.line));
  check('pôr em 3 mensagens: um UID STORE +FLAGS com a palavra-chave e a conferência (FETCH FLAGS)', res.ok && res.value === true && [1, 2, 3].every((u) => flagsOf(u).includes('palette_trabalho')) && !flagsOf(4).includes('palette_trabalho') && stores.length === 1 && /^UID STORE (1,2,3|1:3) \+FLAGS(\.SILENT)? \(palette_trabalho\)$/i.test(stores[0].line) && verify.length >= 1, { res: describe(res), stores: stores.map((e) => e.line), verify: verify.length });
  await waitFor(() => eventsOf(A, 'changed', mark).some((e) => e.data.folder === 'INBOX'), 3000);
  check("'changed' da pasta depois de etiquetar (a tela recarrega)", eventsOf(A, 'changed', mark).some((e) => e.data.folder === 'INBOX'));
  res = await screen('setTags', { account: A, folder: 'INBOX', uids: [2, 5], add: [], remove: ['palette_trabalho', 'palette_casa'] });
  check('tirar: -FLAGS; a etiqueta das outras fica', res.ok && !flagsOf(2).includes('palette_trabalho') && !flagsOf(5).includes('palette_casa') && flagsOf(1).includes('palette_trabalho') && /^UID STORE (2,5) -FLAGS/i.test(imap.cmds('UID STORE').pop().line), { res: describe(res), last: imap.cmds('UID STORE').pop().line });
  res = await screen('setTags', { account: A, folder: 'INBOX', uids: [3], add: ['palette_novo'], remove: ['palette_trabalho', 'palette_novo'] });
  check('pôr e tirar no mesmo pedido (a que está nas duas listas só é posta)', res.ok && flagsOf(3).includes('palette_novo') && !flagsOf(3).includes('palette_trabalho'), { res: describe(res), flags: flagsOf(3) });
  const list = await screen('list', { account: A, folder: 'INBOX', limit: 50 });
  const one = list.ok ? list.value.messages.find((m) => m.uid === 1) : null;
  check('a lista traz a etiqueta (keywords) e canTag true (PERMANENTFLAGS com \\*)', list.ok && list.value.canTag === true && !!one && JSON.stringify(one.keywords) === '["palette_trabalho"]', list.ok ? { canTag: list.value.canTag, kw: one && one.keywords } : describe(list));
  const before = imap.cmds('UID STORE').length;
  const bad = {
    nada: await screen('setTags', { account: A, folder: 'INBOX', uids: [1], add: [], remove: [] }),
    maiuscula: await screen('setTags', { account: A, folder: 'INBOX', uids: [1], add: ['Palette_X'], remove: [] }),
    sistema: await screen('setTags', { account: A, folder: 'INBOX', uids: [1], add: ['\\Deleted'], remove: [] }),
    espaco: await screen('setTags', { account: A, folder: 'INBOX', uids: [1], add: ['palette_a b'], remove: [] }),
    treze: await screen('setTags', { account: A, folder: 'INBOX', uids: [1], add: Array.from({ length: 13 }, (_, i) => `palette_k${i}`), remove: [] }),
    semUid: await screen('setTags', { account: A, folder: 'INBOX', uids: [], add: ['palette_trabalho'], remove: [] }),
  };
  check('pedidos inválidos no motor: invalid e nenhum STORE', Object.values(bad).every((r) => !r.ok && r.error.code === 'invalid') && imap.cmds('UID STORE').length === before, Object.fromEntries(Object.entries(bad).map(([k, v]) => [k, describe(v)])));
  res = await screen('setTags', { account: A, folder: 'INBOX', uids: [99], add: ['palette_trabalho'], remove: [] });
  check('UID que não existe (STORE sem efeito): not-found pela conferência', !res.ok && res.error.code === 'not-found', describe(res));
  const late = await call('setTags', { account: A, folder: 'INBOX', uids: [4], add: ['palette_trabalho'], remove: [], deadline: Date.now() - 1 });
  check('prazo do main já vencido: sem STORE', !late.ok && !flagsOf(4).includes('palette_trabalho'), describe(late));
  // A etiqueta vai junto ao mover (MOVE) e no servidor sem MOVE (COPY + \\Deleted + EXPUNGE)
  res = await screen('move', { account: A, folder: 'INBOX', uids: [1], to: 'archive' });
  const moved = imap.folders.get('Archive').msgs.find((m) => m.subject === 'Etiqueta-1');
  check('mover (MOVE) leva a etiqueta junto', res.ok && !!moved && moved.flags.has('palette_trabalho'), { res: describe(res), flags: moved && [...moved.flags] });
  check('log sem palavra-chave nem assunto', !logsOf(A, mark).some((l) => /palette_|Etiqueta-/i.test(l)), logsOf(A, mark).slice(0, 5));
  await call('forget', { account: A });
  imap.close();

  const noMove = createImapServer({ ...cert, caps: 'IMAP4rev1 IDLE UIDPLUS' });
  await noMove.listen();
  noMove.add('INBOX', { subject: 'Etiqueta-copia', seen: true });
  const B = 'borda-etiquetas-sem-move';
  check('vigia online (sem MOVE)', await startAccount(B, accountConfig(cert, noMove, null)), statesOf(B));
  res = await screen('setTags', { account: B, folder: 'INBOX', uids: [1], add: ['palette_trabalho'], remove: [] });
  const mv = await screen('move', { account: B, folder: 'INBOX', uids: [1], to: 'archive' });
  const copied = noMove.folders.get('Archive').msgs.find((m) => m.subject === 'Etiqueta-copia');
  check('sem MOVE (COPY + \\Deleted + EXPUNGE): a cópia leva a etiqueta e não leva o \\Deleted', res.ok && mv.ok && noMove.copies === 1 && !!copied && copied.flags.has('palette_trabalho') && !copied.flags.has('\\Deleted') && noMove.folders.get('INBOX').msgs.length === 0, { res: describe(res), mv: describe(mv), flags: copied && [...copied.flags] });
  await call('forget', { account: B });
  noMove.close();
}

// ---------- 30. etiquetas e PERMANENTFLAGS; STORE recusado ou ignorado ----------
async function tagsRefusedCase(cert) {
  console.log('== 30. etiquetas: PERMANENTFLAGS sem \\* = unsupported sem STORE; a palavra listada = ok; STORE recusado ou ignorado = unsupported');
  const noStar = createImapServer({ ...cert, permanentFlags: '(\\Seen \\Answered \\Flagged \\Deleted \\Draft)' });
  await noStar.listen();
  for (let i = 1; i <= 2; i++) noStar.add('INBOX', { subject: `Etiqueta-${i}`, seen: true, flags: ['palette_trabalho'] });
  const A = 'borda-etiquetas-sem-estrela';
  check('vigia online (sem \\*)', await startAccount(A, accountConfig(cert, noStar, null)), statesOf(A));
  let mark = events.length;
  let res = await screen('setTags', { account: A, folder: 'INBOX', uids: [1], add: ['palette_trabalho'], remove: [] });
  check('PERMANENTFLAGS sem \\* e sem a palavra: unsupported ANTES do STORE (o imapflow descartaria calado)', !res.ok && res.error.code === 'unsupported' && res.error.message === 'Este servidor não guarda etiquetas nesta pasta.' && noStar.cmds('UID STORE').length === 0 && logsOf(A, mark).some((l) => /^etiquetas: a pasta não guarda palavras-chave/.test(l)), { res: describe(res), stores: noStar.cmds('UID STORE').length });
  res = await screen('setTags', { account: A, folder: 'INBOX', uids: [2], add: [], remove: ['palette_trabalho'] });
  check('tirar continua valendo (remover não depende de PERMANENTFLAGS)', res.ok && !noStar.folders.get('INBOX').msgs[1].flags.has('palette_trabalho'), describe(res));
  const list = await screen('list', { account: A, folder: 'INBOX', limit: 50 });
  check('a conexão segue (a lista abre)', list.ok && list.value.messages.length === 2, describe(list));
  await call('forget', { account: A });
  noStar.close();

  const listed = createImapServer({ ...cert, permanentFlags: '(\\Seen \\Flagged palette_trabalho)' });
  await listed.listen();
  listed.add('INBOX', { subject: 'Etiqueta-listada', seen: true });
  const B = 'borda-etiqueta-listada';
  check('vigia online (palavra listada)', await startAccount(B, accountConfig(cert, listed, null)), statesOf(B));
  res = await screen('setTags', { account: B, folder: 'INBOX', uids: [1], add: ['palette_trabalho'], remove: [] });
  const other = await screen('setTags', { account: B, folder: 'INBOX', uids: [1], add: ['palette_outra'], remove: [] });
  check('PERMANENTFLAGS que lista a palavra: ok; outra palavra no mesmo servidor: unsupported', res.ok && listed.folders.get('INBOX').msgs[0].flags.has('palette_trabalho') && !other.ok && other.error.code === 'unsupported', [describe(res), describe(other)]);
  await call('forget', { account: B });
  listed.close();

  const refuses = createImapServer({ ...cert, storeReply: { re: /palette_/, reply: 'BAD Invalid flag' } });
  await refuses.listen();
  refuses.add('INBOX', { subject: 'Etiqueta-recusada', seen: true });
  const C = 'borda-etiqueta-recusada';
  check('vigia online (STORE recusado)', await startAccount(C, accountConfig(cert, refuses, null)), statesOf(C));
  mark = events.length;
  res = await screen('setTags', { account: C, folder: 'INBOX', uids: [1], add: ['palette_trabalho'], remove: [] });
  const flagged = await screen('setFlags', { account: C, folder: 'INBOX', uids: [1], add: ['\\Flagged'], remove: [] });
  check('STORE da palavra-chave recusado (BAD): unsupported com o código no log; a conexão segue (estrela ok)', !res.ok && res.error.code === 'unsupported' && refuses.cmds('STORE-RECUSADO').length === 1 && flagged.ok && logsOf(C, mark).some((l) => /^etiquetas: o servidor recusou o STORE \(BAD/.test(l)), { res: describe(res), flagged: describe(flagged), logs: logsOf(C, mark).filter((l) => /etiquetas/.test(l)) });
  await call('forget', { account: C });
  refuses.close();

  const drops = createImapServer({ ...cert, dropKeywords: true });
  await drops.listen();
  drops.add('INBOX', { subject: 'Etiqueta-ignorada', seen: true });
  const D = 'borda-etiqueta-ignorada';
  check('vigia online (STORE ignorado)', await startAccount(D, accountConfig(cert, drops, null)), statesOf(D));
  mark = events.length;
  res = await screen('setTags', { account: D, folder: 'INBOX', uids: [1], add: ['palette_trabalho'], remove: [] });
  check('STORE aceito e a palavra não guardada: a conferência dá unsupported (nunca "ok" sem a marca)', !res.ok && res.error.code === 'unsupported' && res.error.message === 'O servidor não guardou a etiqueta.' && logsOf(D, mark).some((l) => /não guardou a palavra \(1 de 1\)/.test(l)), describe(res));
  await call('forget', { account: D });
  drops.close();
}

// ---------- 31. sugestões: destinatários de Enviados (contactsSeed) ----------
async function contactsSeedCase(cert) {
  console.log('== 31. contactsSeed: destinatários de Enviados contados, sem o próprio; sem Enviados = []');
  const imap = createImapServer({ ...cert });
  await imap.listen();
  imap.add('Sent', { subject: 'Enviada-1', seen: true, to: [['Bruno', 'bruno', 'palette.test']], cc: [['Carla', 'carla', 'exemplo.com']] });
  imap.add('Sent', { subject: 'Enviada-2', seen: true, to: [['Ana', 'ana', 'palette.test'], [null, 'bruno', 'palette.test']], bcc: [['Diego', 'diego', 'exemplo.com']] });
  imap.add('Sent', { subject: 'Enviada-3', seen: true, to: [['Bruno B.', 'BRUNO', 'Palette.test'], [null, 'sem dominio', 'x']] });
  imap.add('INBOX', { subject: 'Enviada-fora', seen: true, to: [['Erica', 'erica', 'exemplo.com']] });
  const A = 'borda-sugestoes';
  check('vigia online', await startAccount(A, accountConfig(cert, imap, null)), statesOf(A));
  const mark = events.length;
  const res = await call('contactsSeed', { account: A, deadline: Date.now() + 58000 }, 60000);
  const v = res.ok ? res.value : [];
  check('Para/Cc/Cco das mensagens de Enviados, o mais frequente primeiro, minúsculas, sem o próprio (ana@) nem inválidos', res.ok && v.length === 3 && v[0].address === 'bruno@palette.test' && v[0].count === 3 && v[0].name === 'Bruno' && v.some((x) => x.address === 'carla@exemplo.com' && x.count === 1) && v.some((x) => x.address === 'diego@exemplo.com') && !v.some((x) => /ana@|erica@/.test(x.address)), res.ok ? v : describe(res));
  check('log só com contagens', logsOf(A, mark).some((l) => /^sugestões: 3 endereço\(s\) de 3 mensagem\(ns\) de Enviados$/.test(l)) && !logsOf(A, mark).some((l) => /@|Bruno|Carla|Enviada-/.test(l)), logsOf(A, mark));
  const fetchesBefore = imap.log.filter((e) => /FETCH/.test(e.cmd)).length;
  const bad = await call('contactsSeed', { account: A, deadline: 'amanhã' });
  check('prazo que não é número: invalid ("Pedido inválido.", não "Método desconhecido.") e nenhum FETCH', !bad.ok && bad.error.code === 'invalid' && bad.error.message === 'Pedido inválido.' && imap.log.filter((e) => /FETCH/.test(e.cmd)).length === fetchesBefore, describe(bad));
  await call('forget', { account: A });
  imap.close();

  const bare = createImapServer({ ...cert, baseFolders: [['INBOX', null]] });
  await bare.listen();
  bare.add('INBOX', { subject: 'Enviada-sem', seen: true });
  const B = 'borda-sugestoes-sem-enviados';
  check('vigia online (sem Enviados)', await startAccount(B, accountConfig(cert, bare, null)), statesOf(B));
  const none = await call('contactsSeed', { account: B, deadline: Date.now() + 58000 }, 60000);
  check('sem pasta Enviados: [] (sem erro)', none.ok && Array.isArray(none.value) && none.value.length === 0, none.ok ? none.value : describe(none));
  await call('forget', { account: B });
  bare.close();
}

// ---------- 32. filtros paginados (etiqueta, estrela + etiqueta, texto + etiqueta) e critério recusado ----------
async function filterPagingCase(cert) {
  console.log('== 32. filtros paginados com o cursor; critério recusado = unsupported (nunca resultado errado)');
  const imap = createImapServer({ ...cert });
  await imap.listen();
  for (let i = 1; i <= 130; i++) imap.add('INBOX', { subject: `Filtro-${i}`, seen: i % 5 !== 0, flags: [...(i % 3 === 0 ? ['palette_trabalho'] : []), ...(i % 2 === 0 ? ['\\Flagged'] : [])] });
  const A = 'borda-filtros-paginados';
  check('vigia online', await startAccount(A, accountConfig(cert, imap, null)), statesOf(A));
  const walk = async (params, limit) => {
    const pages = [];
    let cursor = null;
    for (let n = 0; n < 20; n++) {
      const res = await screen('search', { account: A, folder: 'INBOX', ...params, cursor, limit });
      if (!res.ok) return { error: describe(res), pages };
      pages.push({ uids: uidsOfPage(res), total: res.value.total, next: res.value.nextCursor });
      cursor = res.value.nextCursor;
      if (!cursor) break;
    }
    return { pages };
  };
  const expect = (pred) => Array.from({ length: 130 }, (_, i) => 130 - i).filter(pred);
  const s0 = imap.cmds('UID SEARCH').length;
  const k = await walk({ filters: { keyword: 'palette_trabalho' } }, 20);
  const kAll = k.pages.flatMap((p) => p.uids);
  const kLines = imap.cmds('UID SEARCH').slice(s0).map((e) => e.line);
  check('só etiqueta, 20 por página: as 43 uma vez cada, do mais novo ao mais antigo, total na 1ª, a seguinte só abaixo do cursor', !k.error && k.pages.length === 3 && kAll.join(',') === expect((u) => u % 3 === 0).join(',') && k.pages[0].total === 43 && k.pages[1].total === null && kLines.length === 3 && kLines.every((l) => /KEYWORD palette_trabalho/i.test(l)) && /\bUID 1:\d+/.test(kLines[1]) && !/\bUID 1:/.test(kLines[0]), { pages: k.pages.map((p) => [p.uids.length, p.total, p.next]), lines: kLines, error: k.error });
  const fk = await walk({ filters: { flagged: true, keyword: 'palette_trabalho' } }, 10);
  check('estrela + etiqueta, 10 por página: as 21 (múltiplos de 6) sem repetir', !fk.error && fk.pages.flatMap((p) => p.uids).join(',') === expect((u) => u % 6 === 0).join(',') && fk.pages.length === 3, { pages: fk.pages.map((p) => p.uids.length), error: fk.error });
  const uk = await walk({ query: 'Filtro', filters: { unseen: true, keyword: 'palette_trabalho' } }, 3);
  check('texto + não lidas + etiqueta, 3 por página: as 8 (múltiplos de 15)', !uk.error && uk.pages.flatMap((p) => p.uids).join(',') === expect((u) => u % 15 === 0).join(','), { pages: uk.pages.map((p) => p.uids), error: uk.error });
  await call('forget', { account: A });
  imap.close();

  const no = createImapServer({ ...cert, searchNo: { re: /KEYWORD/i, reply: 'NO Unknown search key' } });
  await no.listen();
  for (let i = 1; i <= 3; i++) no.add('INBOX', { subject: `Filtro-no-${i}`, seen: true });
  const B = 'borda-filtro-recusado';
  check('vigia online (SEARCH KEYWORD com NO)', await startAccount(B, accountConfig(cert, no, null)), statesOf(B));
  const r1 = await screen('search', { account: B, folder: 'INBOX', filters: { keyword: 'palette_trabalho' } });
  const r2 = await screen('search', { account: B, folder: 'INBOX', filters: { flagged: true } });
  check('etiqueta recusada com NO sem código: unsupported da etiqueta; outro filtro no mesmo servidor continua', !r1.ok && r1.error.code === 'unsupported' && r1.error.message === 'Este servidor não busca por etiqueta.' && r2.ok && r2.value.messages.length === 0, [describe(r1), describe(r2)]);
  await call('forget', { account: B });
  no.close();

  const noMixed = createImapServer({ ...cert, searchBad: /CONTENT-TYPE/i });
  await noMixed.listen();
  noMixed.add('INBOX', { subject: 'Filtro-anexo', seen: true, attach: true });
  const C = 'borda-anexo-recusado';
  check('vigia online (HEADER Content-Type com BAD)', await startAccount(C, accountConfig(cert, noMixed, null)), statesOf(C));
  const r3 = await screen('search', { account: C, folder: 'INBOX', filters: { attachments: true } });
  check('"Com anexo" recusado (BAD): unsupported do anexo, sem lista errada', !r3.ok && r3.error.code === 'unsupported' && r3.error.message === 'Este servidor não busca por anexo.', describe(r3));
  await call('forget', { account: C });
  noMixed.close();
}

// ---------- 33–36. conversas (1.6.0): o método thread ----------
const threadUids = (res) => (res.ok ? res.value.messages.map((m) => m.uid) : []);
// Conversa "Reuniao de pauta": a raiz e as respostas na Entrada (uma com References dobrado em três linhas), a minha
// resposta e a cópia de uma que mandei para mim mesma em Enviados, um rascunho, um "Golpe" com References forjado para
// a raiz e uma mensagem de outro assunto. Textos ASCII (o servidor falso escreve os literais em latin1).
function seedConversation(imap) {
  imap.add('INBOX', { subject: 'Reuniao de pauta', messageId: '<r1@conv.test>', seen: true, body: 'Vamos marcar a reuniao na quinta?' });
  imap.add('INBOX', { subject: 'Outro assunto', messageId: '<o1@conv.test>' });
  imap.add('INBOX', { subject: 'Re: Reuniao de pauta', messageId: '<r3@conv.test>', inReplyTo: '<r2@conv.test>', references: '<r1@conv.test> <r2@conv.test>', body: 'Pode ser na quinta.\r\n\r\nEm qua., Ana escreveu:\r\n> Vamos marcar\r\n' });
  imap.add('INBOX', { subject: 'Re: Reuniao de pauta', messageId: '<r4@conv.test>', inReplyTo: '<r3@conv.test>', references: '<r1@conv.test> <r2@conv.test> <r3@conv.test>', flags: ['\\Draft'], seen: true });
  imap.add('INBOX', { subject: 'Golpe urgente', messageId: '<g1@conv.test>', references: '<r1@conv.test>' });
  imap.add('INBOX', { subject: 'RE: Reuniao de pauta', messageId: '<r6@conv.test>', inReplyTo: '<r3@conv.test>', references: '<r1@conv.test>\r\n <r2@conv.test>\r\n <r3@conv.test>' });
  imap.add('Sent', { subject: 'Re: Reuniao de pauta', messageId: '<r2@conv.test>', inReplyTo: '<r1@conv.test>', references: '<r1@conv.test>', seen: true, body: 'Quinta fica bom.' });
  imap.add('Sent', { subject: 'Re: Reuniao de pauta', messageId: '<r3@conv.test>', seen: true });
}

async function threadHeadersCase(cert) {
  console.log('== 33. conversa pelos cabeçalhos (sem id de conversa no servidor): pasta, Enviados, de Enviados para a Entrada');
  const imap = createImapServer({ ...cert, threadSearch: true });
  await imap.listen();
  seedConversation(imap);
  const A = 'borda-conversa';
  check('vigia online', await startAccount(A, accountConfig(cert, imap, null)), statesOf(A));
  const mark = events.length;
  // A tela conhece só a mais nova (References dobrado em três linhas): a raiz e a resposta vêm pela busca
  let res = await screen('thread', { account: A, folder: 'INBOX', uids: [6], scope: 'folder' });
  const line = (imap.searchLines.pop() || {}).line || '';
  check('pasta: a raiz e a resposta pelo OU de cabeçalhos; rascunho e o "Golpe" (References forjado, outro assunto) ficam fora', res.ok && threadUids(res).join(',') === '6,3,1' && res.value.folder === 'INBOX' && res.value.method === 'headers' && res.value.partial === null && res.value.messages.every((m) => m.folder === 'INBOX') && /HEADER/i.test(line) && /\bOR\b/.test(line) && !/X-GM-THRID|THREADID/i.test(line), res.ok ? { uids: threadUids(res), method: res.value.method, total: res.value.total, line: line.slice(0, 120) } : describe(res));
  const snip = res.ok ? Object.fromEntries(res.value.messages.map((m) => [m.uid, m.snippet])) : {};
  const parts = imap.cmds('UID FETCH').filter((e) => /BODY\.PEEK\[1\]<0\.2048>/i.test(e.line));
  check('trechos: BODY.PEEK[1]<0.2048> (não marca lida), sem a citação nem a atribuição', snip[3] === 'Pode ser na quinta.' && snip[1] === 'Vamos marcar a reuniao na quinta?' && parts.length >= 1 && !imap.folders.get('INBOX').msgs[2].flags.has('\\Seen'), { snip, parts: parts.length });
  check('resumo da conversa: Message-ID, In-Reply-To, References (dobrado) e subjectKey', res.ok && (() => {
    const m6 = res.value.messages[0];
    return m6.messageId === '<r6@conv.test>' && m6.inReplyTo === '<r3@conv.test>' && m6.references.join(' ') === '<r1@conv.test> <r2@conv.test> <r3@conv.test>' && m6.subjectKey === res.value.messages[2].subjectKey;
  })(), res.ok ? res.value.messages[0] : describe(res));
  // Pasta par: Enviados, sem a cópia do que já está na Entrada (mesmo Message-ID)
  res = await screen('thread', { account: A, folder: 'INBOX', uids: [6, 3, 1], scope: 'related' });
  check('par da Entrada = Enviados: a minha resposta, sem a cópia do que já está na pasta', res.ok && res.value.folder === 'Sent' && threadUids(res).join(',') === '1' && res.value.messages[0].folder === 'Sent' && res.value.messages[0].snippet === 'Quinta fica bom.', res.ok ? { folder: res.value.folder, uids: threadUids(res) } : describe(res));
  // De Enviados, a par é a Entrada
  res = await screen('thread', { account: A, folder: 'Sent', uids: [1], scope: 'related' });
  check('par de Enviados = Entrada', res.ok && res.value.folder === 'INBOX' && threadUids(res).join(',') === '6,3,1', res.ok ? { folder: res.value.folder, uids: threadUids(res) } : describe(res));
  // Sozinha: só ela; a que não existe mais: not-found
  res = await screen('thread', { account: A, folder: 'INBOX', uids: [2], scope: 'folder' });
  check('mensagem sem conversa: só ela', res.ok && threadUids(res).join(',') === '2', res.ok ? threadUids(res) : describe(res));
  res = await screen('thread', { account: A, folder: 'INBOX', uids: [99], scope: 'folder' });
  check('UID que não existe = not-found', !res.ok && res.error.code === 'not-found', describe(res));
  // Pedidos inválidos e prazo vencido: nada chega ao servidor
  const searches = imap.searchLines.length;
  const bad = [
    await call('thread', { account: A, folder: 'INBOX', uids: Array.from({ length: 101 }, (_, i) => i + 1), scope: 'folder', deadline: Date.now() + 30000 }),
    await call('thread', { account: A, folder: 'INBOX', uids: [6], scope: 'tudo', deadline: Date.now() + 30000 }),
    await call('thread', { account: A, folder: 'INBOX', uids: [], scope: 'folder', deadline: Date.now() + 30000 }),
    await call('thread', { account: A, folder: 'INBOX', uids: [6], scope: 'folder', deadline: 'amanhã' }),
  ];
  const late = await call('thread', { account: A, folder: 'INBOX', uids: [6], scope: 'folder', deadline: Date.now() - 1 });
  check('101 UIDs, escopo desconhecido, sem UID e prazo que não é número = invalid; prazo vencido = offline; nenhum SEARCH', bad.every((r) => !r.ok && r.error.code === 'invalid') && !late.ok && late.error.code === 'offline' && imap.searchLines.length === searches, { bad: bad.map(describe), late: describe(late) });
  const lines = logsOf(A, mark).filter((l) => /^conversa:/.test(l));
  check('log da conversa só com o método e as contagens', lines.some((l) => /^conversa: pasta headers, 3 de \d+ em \d+ ms$/.test(l)) && lines.some((l) => /^conversa: par headers, 1 de \d+ em \d+ ms$/.test(l)), lines.slice(0, 4));
  await call('forget', { account: A });
  imap.close();
}

async function threadRefusedCase(cert) {
  console.log('== 34. conversa: busca grande recusada (cai na reduzida), toda busca recusada (partial) e trecho recusado');
  // OU com 8 ou mais termos recusado (BAD): a busca reduzida (raiz + a mais nova, 5 OU) passa
  const imap = createImapServer({ ...cert, threadSearch: true, searchBad: /(?:\bOR\b[\s\S]*){8}/, bodyPartNo: true });
  await imap.listen();
  seedConversation(imap);
  const A = 'borda-conversa-recusa';
  check('vigia online', await startAccount(A, accountConfig(cert, imap, null)), statesOf(A));
  let mark = events.length;
  let res = await screen('thread', { account: A, folder: 'INBOX', uids: [6], scope: 'folder' });
  check('busca grande recusada: a reduzida acha a conversa (sem partial)', res.ok && threadUids(res).join(',') === '6,3,1' && res.value.partial === null && imap.cmds('SEARCH-BAD').length === 1 && logsOf(A, mark).some((l) => /^conversa: busca por cabeçalhos recusada/.test(l)), res.ok ? { uids: threadUids(res), bad: imap.cmds('SEARCH-BAD').length } : describe(res));
  check('trecho recusado (NO no BODY.PEEK): a conversa vem sem trechos e a conexão segue', res.ok && res.value.messages.every((m) => m.snippet === '') && imap.cmds('FETCH-PARTE-NO').length >= 1 && logsOf(A, mark).some((l) => /^conversa: trecho recusado pelo servidor em 1 parte\(s\)$/.test(l)), res.ok ? res.value.messages.map((m) => m.snippet) : describe(res));
  const again = await screen('list', { account: A, folder: 'INBOX', limit: 10 });
  check('depois da recusa a lista abre', again.ok, describe(again));
  await call('forget', { account: A });
  imap.close();

  const all = createImapServer({ ...cert, threadSearch: true, searchBad: /HEADER/i });
  await all.listen();
  seedConversation(all);
  const B = 'borda-conversa-recusa-toda';
  check('vigia online', await startAccount(B, accountConfig(cert, all, null)), statesOf(B));
  mark = events.length;
  res = await screen('thread', { account: B, folder: 'INBOX', uids: [6, 3], scope: 'folder' });
  check('toda busca recusada: só as UIDs dadas, partial search-refused', res.ok && threadUids(res).join(',') === '6,3' && res.value.partial === 'search-refused' && all.cmds('SEARCH-BAD').length === 2 && logsOf(B, mark).some((l) => /parcial=search-refused/.test(l)), res.ok ? { uids: threadUids(res), partial: res.value.partial } : describe(res));
  await call('forget', { account: B });
  all.close();
}

async function threadGmailCase(cert) {
  console.log('== 35. conversa pelo X-GM-THRID (Gmail): sem cabeçalhos, assunto mudado no meio entra, Enviados pelo mesmo id');
  const imap = createImapServer({ ...cert, caps: `${CAPS} X-GM-EXT-1`, threadSearch: true });
  await imap.listen();
  const T = '1790000000000000001';
  imap.add('INBOX', { subject: 'Reuniao de pauta', messageId: '<g-r1@conv.test>', thrid: T, seen: true });
  imap.add('INBOX', { subject: 'Assunto mudou no meio', messageId: '<g-r2@conv.test>', inReplyTo: '<g-r1@conv.test>', thrid: T });
  imap.add('INBOX', { subject: 'Golpe urgente', messageId: '<g-g1@conv.test>', references: '<g-r1@conv.test>', thrid: '1790000000000000002' });
  imap.add('INBOX', { subject: 'Re: Reuniao de pauta', messageId: '<g-r4@conv.test>', inReplyTo: '<g-r2@conv.test>', references: '<g-r1@conv.test> <g-r2@conv.test>', thrid: T });
  imap.add('Sent', { subject: 'Re: Reuniao de pauta', messageId: '<g-r3@conv.test>', thrid: T, seen: true });
  const A = 'borda-conversa-gmail';
  check('vigia online (Gmail falso)', await startAccount(A, accountConfig(cert, imap, null)), statesOf(A));
  let res = await screen('thread', { account: A, folder: 'INBOX', uids: [4], scope: 'folder' });
  const line = (imap.searchLines.pop() || {}).line || '';
  check('X-GM-THRID: uma busca sem cabeçalhos; o assunto mudado entra, o "Golpe" (outro id) não', res.ok && res.value.method === 'thread-id' && threadUids(res).join(',') === '4,2,1' && /X-GM-THRID\s+"?1790000000000000001"?/.test(line) && !/HEADER/i.test(line) && res.value.messages[0].threadId === T, res.ok ? { uids: threadUids(res), method: res.value.method, line } : describe(res));
  res = await screen('thread', { account: A, folder: 'INBOX', uids: [4, 2, 1], scope: 'related' });
  check('Enviados pelo mesmo id', res.ok && res.value.folder === 'Sent' && res.value.method === 'thread-id' && threadUids(res).join(',') === '1', res.ok ? { folder: res.value.folder, uids: threadUids(res) } : describe(res));
  await call('forget', { account: A });
  imap.close();
}

async function threadSlowSentCase(cert) {
  console.log('== 36. conversa: Enviados lento só atrasa a pasta par; a que esperou além do prazo é recusada sem rodar');
  const imap = createImapServer({ ...cert, threadSearch: true, searchDelay: { folder: 'Sent', ms: 5000 } });
  await imap.listen();
  seedConversation(imap);
  const A = 'borda-conversa-lenta';
  check('vigia online', await startAccount(A, accountConfig(cert, imap, null)), statesOf(A));
  let t0 = Date.now();
  const own = await screen('thread', { account: A, folder: 'INBOX', uids: [6], scope: 'folder' });
  const ownMs = Date.now() - t0;
  t0 = Date.now();
  const related = screen('thread', { account: A, folder: 'INBOX', uids: [6, 3, 1], scope: 'related' });
  await delay(300);
  const inboxSearches = imap.searchLines.filter((l) => l.folder === 'INBOX').length;
  // Atrás da par lenta, na fila da tela, com prazo curto: recusada antes de começar
  const queued = await call('thread', { account: A, folder: 'INBOX', uids: [6], scope: 'folder', deadline: Date.now() + 2500 });
  const rel = await related;
  const relMs = Date.now() - t0;
  check('a própria pasta responde logo; a par espera o SEARCH lento de Enviados e responde', own.ok && ownMs < 4000 && rel.ok && rel.value.folder === 'Sent' && threadUids(rel).join(',') === '1' && relMs >= 4500, { ownMs, relMs, rel: describe(rel) });
  check('a que esperou na fila além do prazo: offline, sem SEARCH depois', !queued.ok && queued.error.code === 'offline' && imap.searchLines.filter((l) => l.folder === 'INBOX').length === inboxSearches, { queued: describe(queued) });
  await call('forget', { account: A });
  imap.close();
}

// ---------- 37–44. (1.6.0) achados da revisão das etapas 3 e 4 ----------
async function contactExactCase(cert) {
  console.log('== 37. filtro Contato: o SEARCH do servidor é "contém"; o motor confere o endereço exato (De/Para/Cc/Cco)');
  const imap = createImapServer({ ...cert, threadSearch: true, addrSearch: true });
  await imap.listen();
  const bruno = [['Bruno', 'bruno', 'palette.test']];
  imap.add('INBOX', { subject: 'Para a Ana', seen: true, to: [['Ana', 'ana', 'palette.test']] });
  imap.add('INBOX', { subject: 'Para a Mariana', seen: true, to: [['Mariana', 'mariana', 'palette.test']] });
  imap.add('INBOX', { subject: 'Para a Ana do br', seen: true, to: [[null, 'ana', 'palette.test.br']] });
  imap.add('INBOX', { subject: 'Cc Joana', seen: true, to: bruno, cc: [['Joana', 'joana', 'palette.test']] });
  imap.add('INBOX', { subject: 'Cco Ana', seen: true, to: bruno, bcc: [[null, 'ANA', 'Palette.Test']] });
  imap.add('INBOX', { subject: 'De Ana', seen: true, to: bruno, from: [['Ana', 'ana', 'palette.test']] });
  imap.add('INBOX', { subject: 'Nome Ana', seen: true, to: [['ana@palette.test', 'outra', 'exemplo.com']] });
  const A = 'borda-contato-exato';
  check('vigia online', await startAccount(A, accountConfig(cert, imap, null)), statesOf(A));
  const mark = events.length;
  let res = await screen('search', { account: A, folder: 'INBOX', filters: { contact: 'ana@palette.test' } });
  const line = (imap.searchLines.find((l) => /\bBCC\b|\bFROM\b/i.test(l.line)) || {}).line || '';
  const subjects = res.ok ? res.value.messages.map((m) => m.subject) : describe(res);
  check('só as da ana@palette.test (De, Para e Cco, sem diferenciar maiúsculas): sem mariana@, ana@…br, Joana nem o nome "ana@…"', res.ok && subjects.join('|') === 'De Ana|Cco Ana|Para a Ana', subjects);
  check('o SEARCH pede De, Para, Cc e Cco', /\bFROM\b/.test(line) && /\bTO\b/.test(line) && /\bCC\b/.test(line) && /\bBCC\b/.test(line), line.slice(0, 160));
  // Paginação com o cursor: cada uma uma vez
  const seen = [];
  let cursor = null;
  for (let i = 0; i < 6; i++) {
    res = await screen('search', { account: A, folder: 'INBOX', filters: { contact: 'ana@palette.test' }, limit: 1, cursor });
    if (!res.ok) break;
    seen.push(...res.value.messages.map((m) => m.uid));
    cursor = res.value.nextCursor;
    if (!cursor) break;
  }
  check('paginação (limit 1): 6, 5 e 1, sem repetir', seen.join(',') === '6,5,1', seen);
  check('log da conferência só com contagens e códigos', logsOf(A, mark).some((l) => /^busca: \d+ candidata\(s\) fora na conferência \(critérios contact\)$/.test(l)) && !logsOf(A, mark).some((l) => /ana|mariana|joana|palette\.test/i.test(l)), logsOf(A, mark).filter((l) => /busca/.test(l)).slice(0, 3));
  await call('forget', { account: A });
  imap.close();
}

async function attachmentShapesCase(cert) {
  console.log('== 38. "Com anexo" fora do Gmail: o anexo do Apple Mail (alternative > mixed) e o PDF sozinho também');
  const imap = createImapServer({ ...cert, threadSearch: true });
  await imap.listen();
  imap.add('INBOX', { subject: 'Anexo 1', seen: true, attach: 'alternative' });
  imap.add('INBOX', { subject: 'Anexo 2', seen: true });
  imap.add('INBOX', { subject: 'Anexo 3', seen: true, attach: 'pdf' });
  imap.add('INBOX', { subject: 'Anexo 4', seen: true, mixed: true });
  imap.add('INBOX', { subject: 'Anexo 5', seen: true, attach: true });
  const A = 'borda-anexo-formas';
  check('vigia online', await startAccount(A, accountConfig(cert, imap, null)), statesOf(A));
  const res = await screen('search', { account: A, folder: 'INBOX', filters: { attachments: true } });
  const line = (imap.searchLines.find((l) => /content-type/i.test(l.line)) || {}).line || '';
  check('acha 5, 3 e 1 (mixed, PDF sozinho, alternative com mixed dentro); o mixed só com texto e o texto ficam fora', res.ok && uidsOfPage(res).join(',') === '5,3,1' && res.value.messages.every((m) => m.hasAttachments), res.ok ? uidsOfPage(res) : describe(res));
  check('o pré-filtro do SEARCH é Content-Type multipart/ OU application/', /multipart\//i.test(line) && /application\//i.test(line) && /\bOR\b/.test(line), line.slice(0, 160));
  await call('forget', { account: A });
  imap.close();
}

async function threadCapCase(cert) {
  console.log('== 39. conversa grande: as 100 mais novas (capped, total certo); o ruído que cita a raiz não ocupa lugar');
  const imap = createImapServer({ ...cert, threadSearch: true });
  await imap.listen();
  imap.add('INBOX', { subject: 'Cadeia longa de teste', messageId: '<L1@conv.test>', seen: true });
  for (let i = 2; i <= 110; i++) imap.add('INBOX', { subject: 'Re: Cadeia longa de teste', messageId: `<L${i}@conv.test>`, inReplyTo: `<L${i - 1}@conv.test>`, references: `<L1@conv.test> <L${i - 1}@conv.test>`, seen: true });
  const A = 'borda-conversa-limite';
  check('vigia online', await startAccount(A, accountConfig(cert, imap, null)), statesOf(A));
  let res = await screen('thread', { account: A, folder: 'INBOX', uids: [110], scope: 'folder' });
  let uids = threadUids(res);
  check('110 na conversa: as 100 mais novas (110…11), capped, total 110', res.ok && uids.length === 100 && uids[0] === 110 && uids[99] === 11 && res.value.capped === true && res.value.total === 110, res.ok ? { n: uids.length, first: uids[0], last: uids[uids.length - 1], capped: res.value.capped, total: res.value.total } : describe(res));
  res = await screen('thread', { account: A, folder: 'INBOX', uids: [110, 1], scope: 'folder' });
  uids = threadUids(res);
  check('a raiz dada pela tela (mais antiga que as 100) volta: 100 com a 1', res.ok && uids.length === 100 && uids.includes(1) && uids[0] === 110, res.ok ? { n: uids.length, raiz: uids.includes(1) } : describe(res));
  await call('forget', { account: A });
  imap.close();

  const noisy = createImapServer({ ...cert, threadSearch: true });
  await noisy.listen();
  noisy.add('INBOX', { subject: 'Chamado 42', messageId: '<root@ruido.test>', seen: true });
  for (let i = 0; i < 120; i++) noisy.add('INBOX', { subject: i % 2 ? 'Re: Chamado 42' : `Alerta ${i}`, messageId: `<m${i}@ruido.test>`, references: '<root@ruido.test>', inReplyTo: '<root@ruido.test>', seen: true });
  const B = 'borda-conversa-ruido';
  check('vigia online (ruído)', await startAccount(B, accountConfig(cert, noisy, null)), statesOf(B));
  res = await screen('thread', { account: B, folder: 'INBOX', uids: [1], scope: 'folder' });
  uids = threadUids(res);
  const subjects = res.ok ? [...new Set(res.value.messages.map((m) => m.subject))].sort() : [];
  check('raiz + 120 que a citam (metade "Alerta"): a raiz volta, 61 sem os alertas, total 61, sem capped', res.ok && uids.length === 61 && uids.includes(1) && res.value.total === 61 && res.value.capped === false && subjects.join('|') === 'Chamado 42|Re: Chamado 42', res.ok ? { n: uids.length, raiz: uids.includes(1), total: res.value.total, capped: res.value.capped, subjects } : describe(res));
  await call('forget', { account: B });
  noisy.close();
}

async function threadEmptySubjectCase(cert) {
  console.log('== 40. conversa: sem assunto ("" ou "Re:") só entra a resposta direta de quem participa');
  const imap = createImapServer({ ...cert, threadSearch: true });
  await imap.listen();
  seedConversation(imap);
  const evil = [['Golpista', 'golpe', 'evil.test']];
  imap.add('INBOX', { subject: 'Re:', messageId: '<forjada1@evil.test>', references: '<r1@conv.test>', from: evil }); // 7
  imap.add('INBOX', { subject: '', messageId: '<forjada2@evil.test>', inReplyTo: '<r3@conv.test>', from: evil }); // 8
  imap.add('INBOX', { subject: '', messageId: '<semassunto@conv.test>', inReplyTo: '<r3@conv.test>', references: '<r1@conv.test> <r3@conv.test>' }); // 9: Fulano, que participa
  imap.add('INBOX', { subject: 'Re:', messageId: '<citou@conv.test>', references: '<r1@conv.test> <r3@conv.test>' }); // 10: sem In-Reply-To
  const A = 'borda-conversa-sem-assunto';
  check('vigia online', await startAccount(A, accountConfig(cert, imap, null)), statesOf(A));
  const res = await screen('thread', { account: A, folder: 'INBOX', uids: [6], scope: 'folder' });
  check('entra só a 9 (In-Reply-To da conversa, de quem participa); as forjadas de fora e a que só cita ficam fora', res.ok && threadUids(res).join(',') === '9,6,3,1', res.ok ? threadUids(res) : describe(res));
  await call('forget', { account: A });
  imap.close();
}

async function relatedNullCase(cert) {
  console.log('== 41. conversa aberta na Lixeira ou no Spam: sem pasta par (nunca busca em Enviados)');
  const imap = createImapServer({ ...cert, threadSearch: true, baseFolders: [['INBOX', null], ['Sent', '\\Sent'], ['Trash', '\\Trash'], ['Junk', '\\Junk'], ['Archive', '\\Archive']] });
  await imap.listen();
  imap.add('Sent', { subject: 'Re: Reuniao de pauta', messageId: '<t2@conv.test>', inReplyTo: '<t1@conv.test>', references: '<t1@conv.test>', seen: true });
  imap.add('Trash', { subject: 'Re: Reuniao de pauta', messageId: '<t3@conv.test>', inReplyTo: '<t2@conv.test>', references: '<t1@conv.test> <t2@conv.test>', seen: true });
  imap.add('Junk', { subject: 'Re: Reuniao de pauta', messageId: '<t4@conv.test>', inReplyTo: '<t2@conv.test>', references: '<t1@conv.test> <t2@conv.test>', seen: true });
  const A = 'borda-par-lixeira';
  check('vigia online', await startAccount(A, accountConfig(cert, imap, null)), statesOf(A));
  const before = imap.searchLines.filter((l) => l.folder === 'Sent').length;
  const t = await screen('thread', { account: A, folder: 'Trash', uids: [1], scope: 'related' });
  const j = await screen('thread', { account: A, folder: 'Junk', uids: [1], scope: 'related' });
  const sentSearches = imap.searchLines.filter((l) => l.folder === 'Sent').length - before;
  check('Lixeira e Spam: related = folder null, nada, e nenhum SEARCH em Enviados', t.ok && t.value.folder === null && t.value.messages.length === 0 && j.ok && j.value.folder === null && j.value.messages.length === 0 && sentSearches === 0, { t: t.ok ? { folder: t.value.folder, uids: threadUids(t) } : describe(t), j: j.ok ? { folder: j.value.folder, uids: threadUids(j) } : describe(j), sentSearches });
  await call('forget', { account: A });
  imap.close();
}

async function seedWindowCase(cert) {
  console.log('== 42. contactsSeed: só as últimas 300 de Enviados; uma mensagem recusada não derruba a semeadura');
  const imap = createImapServer({ ...cert });
  await imap.listen();
  for (let i = 1; i <= 320; i++) imap.add('Sent', { subject: `Enviada-${i}`, seen: true, to: [[null, `dest${i}`, 'exemplo.com']] });
  const A = 'borda-semeadura-janela';
  check('vigia online', await startAccount(A, accountConfig(cert, imap, null)), statesOf(A));
  let res = await call('contactsSeed', { account: A, deadline: Date.now() + 58000 }, 60000);
  const v = res.ok ? res.value.map((x) => x.address) : [];
  check('320 em Enviados: 300 endereços, sem os das 20 mais antigas', res.ok && v.length === 300 && !v.includes('dest1@exemplo.com') && !v.includes('dest20@exemplo.com') && v.includes('dest21@exemplo.com') && v.includes('dest320@exemplo.com'), res.ok ? { n: v.length, tem1: v.includes('dest1@exemplo.com'), tem21: v.includes('dest21@exemplo.com') } : describe(res));
  await call('forget', { account: A });
  imap.close();

  for (const mode of ['stream', 'none']) {
    const bad = createImapServer({ ...cert, poisonUids: [3], poisonMode: mode });
    await bad.listen();
    for (let i = 1; i <= 6; i++) bad.add('Sent', { subject: `Enviada-${i}`, seen: true, to: [[`Pessoa ${i}`, `p${i}`, 'palette.test']] });
    const B = `borda-semeadura-recusada-${mode}`;
    check(`vigia online (recusa ${mode})`, await startAccount(B, accountConfig(cert, bad, null)), statesOf(B));
    res = await call('contactsSeed', { account: B, deadline: Date.now() + 58000 }, 60000);
    const got = res.ok ? res.value.map((x) => x.address).sort() : [];
    check(`Enviados com a 3 recusada (${mode === 'stream' ? 'entrega as boas e NO no fim' : 'NO sem linha nenhuma'}): as 5 boas, sem erro`, res.ok && got.length === 5 && !got.includes('p3@palette.test'), res.ok ? got.length : describe(res));
    await call('forget', { account: B });
    bad.close();
  }
}

async function lowPriorityCase(cert) {
  console.log('== 43. fila da conta: a conversa (prioridade baixa) cede a vez a abrir a próxima mensagem');
  const imap = createImapServer({ ...cert, threadSearch: true, searchDelay: { folder: 'INBOX', ms: 3000 } });
  await imap.listen();
  seedConversation(imap);
  const A = 'borda-fila-conversa';
  check('vigia online', await startAccount(A, accountConfig(cert, imap, null)), statesOf(A));
  await screen('list', { account: A, folder: 'INBOX', limit: 10 }); // conexão de trabalho pronta e a Entrada selecionada
  const t0 = Date.now();
  const timed = (p) => p.then((r) => ({ ...r, ms: Date.now() - t0 }));
  // Abrir A, a conversa de A e abrir B na mesma volta (a tela com j logo depois de abrir A)
  const openA = timed(screen('open', { account: A, folder: 'INBOX', uid: 6, markSeen: false }));
  const thrA = timed(screen('thread', { account: A, folder: 'INBOX', uids: [6], scope: 'folder' }));
  const openB = timed(screen('open', { account: A, folder: 'INBOX', uid: 2, markSeen: false }));
  const [ra, rt, rb] = await Promise.all([openA, thrA, openB]);
  check('abrir B não espera a busca da conversa de A (3 s): B em menos de 1,5 s, antes da conversa', ra.ok && rb.ok && rt.ok && rb.ms < 1500 && rb.ms < rt.ms && threadUids(rt).join(',') === '6,3,1', { openA: ra.ms, openB: rb.ms, thread: rt.ms, uids: threadUids(rt) });
  await call('forget', { account: A });
  imap.close();
}

async function tagKeywordsCase(cert) {
  console.log('== 44. pasta sem \\* que guarda palavras do Palette: canTag false com tagKeywords; tirar e pôr a listada passam');
  const imap = createImapServer({ ...cert, permanentFlags: '(\\Seen \\Answered \\Flagged \\Deleted \\Draft palette_trabalho)' });
  await imap.listen();
  imap.add('INBOX', { subject: 'Marcada', seen: true, flags: ['palette_trabalho'] });
  const A = 'borda-etiqueta-listada';
  check('vigia online', await startAccount(A, accountConfig(cert, imap, null)), statesOf(A));
  const list = await screen('list', { account: A, folder: 'INBOX' });
  check('lista: canTag false e tagKeywords ["palette_trabalho"]', list.ok && list.value.canTag === false && JSON.stringify(list.value.tagKeywords) === '["palette_trabalho"]', list.ok ? { canTag: list.value.canTag, tagKeywords: list.value.tagKeywords } : describe(list));
  const open = await screen('open', { account: A, folder: 'INBOX', uid: 1, markSeen: false });
  check('abrir: canTag false e a mesma tagKeywords', open.ok && open.value.canTag === false && JSON.stringify(open.value.tagKeywords) === '["palette_trabalho"]', open.ok ? { canTag: open.value.canTag, tagKeywords: open.value.tagKeywords } : describe(open));
  const rm = await screen('setTags', { account: A, folder: 'INBOX', uids: [1], add: [], remove: ['palette_trabalho'] });
  const add = await screen('setTags', { account: A, folder: 'INBOX', uids: [1], add: ['palette_trabalho'], remove: [] });
  const other = await screen('setTags', { account: A, folder: 'INBOX', uids: [1], add: ['palette_casa'], remove: [] });
  check('tirar e pôr a listada = ok; pôr uma que a pasta não guarda = unsupported', rm.ok && add.ok && !other.ok && other.error.code === 'unsupported', { tirar: describe(rm), por: describe(add), outra: describe(other) });
  await call('forget', { account: A });
  imap.close();

  const full = createImapServer({ ...cert });
  await full.listen();
  full.add('INBOX', { subject: 'Livre-44', seen: true });
  const B = 'borda-etiqueta-livre';
  check('vigia online (com \\*)', await startAccount(B, accountConfig(cert, full, null)), statesOf(B));
  const l2 = await screen('list', { account: B, folder: 'INBOX' });
  check('com \\*: canTag true e tagKeywords null', l2.ok && l2.value.canTag === true && l2.value.tagKeywords === null, l2.ok ? { canTag: l2.value.canTag, tagKeywords: l2.value.tagKeywords } : describe(l2));
  await call('forget', { account: B });
  full.close();
}

// ---------- 45–47. assinatura com imagem (1.6.0) ----------

/** PNG RGB w×h válido (o motor confere o tipo pelos bytes). */
function testPng(w, h, extra = 0) {
  const zlib = require('node:zlib');
  const { crc32 } = require(path.join(path.dirname(ENGINE_PATH), 'sigimage.js'));
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td, 0, td.length));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const raw = crypto.randomBytes((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) raw[y * (w * 3 + 1)] = 0;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 0 })), ...(extra ? [chunk('pHYs', Buffer.alloc(9))] : []), chunk('IEND', Buffer.alloc(0))]);
}
const SIG_BLOCK = '-- \nAna Souza\nFinanceiro';
const imageSignature = (png) => ({ kind: 'image', block: SIG_BLOCK, text: 'Ana Souza\nFinanceiro', alt: 'Logo', width: 120, height: 60, link: 'https://vincii.test/', html: null, images: [{ n: 1, contentType: 'image/png', data: new Uint8Array(png) }] });
const mimeTypes = (raw) => raw.toString('latin1').split(/\r?\n/).filter((l) => /^Content-Type:/i.test(l)).map((l) => l.replace(/^Content-Type:\s*/i, '').split(';')[0].toLowerCase());

async function signatureMimeCase(cert) {
  console.log('== 45. assinatura com imagem: DATA (mixed > alternative > related), Enviados = DATA, abrir sem chip');
  const imap = createImapServer({ ...cert });
  const smtp = createSmtpServer(cert);
  await imap.listen();
  await smtp.listen();
  const A = 'borda-assinatura';
  check('vigia online', await startAccount(A, accountConfig(cert, imap, smtp)), statesOf(A));
  const mark = events.length;
  const png = testPng(48, 24);
  const pdf = path.join(SCRATCH, 'nota-45.pdf');
  fs.writeFileSync(pdf, '%PDF-1.4 teste de anexo\n');
  const text = `Rodape-45 segue.\n\n${SIG_BLOCK}\n\nEm 9 de dez. de 2026, Bruno <bruno@palette.test> escreveu:\n> Oi\n> -- \n> Bruno`;
  const res = await call('send', { account: A, message: message('Rodape-45', { text, attachments: [{ path: pdf, filename: 'nota.pdf', contentType: 'application/pdf' }], signature: imageSignature(png) }), deadline: Date.now() + 235000 });
  check('send: placed', res.ok && res.value.signature === 'placed', res.ok ? res.value : describe(res));
  const data = smtp.messages[smtp.messages.length - 1];
  const types = data ? mimeTypes(data) : [];
  check('DATA: mixed > alternative > text/plain + related(text/html + image/png) + o PDF', types.join(',') === 'multipart/mixed,multipart/alternative,text/plain,multipart/related,text/html,image/png,application/pdf', types);
  const str = data ? data.toString('latin1') : '';
  const cid = (/Content-ID: <([^>]+)>/i.exec(str) || [])[1] || '';
  const htmlPart = str.slice(str.indexOf('Content-Type: text/html'), str.indexOf('Content-Type: image/png'));
  const htmlDecoded = htmlPart.replace(/=\r\n/g, '').replace(/=([0-9A-F]{2})/g, (_m, h) => String.fromCharCode(parseInt(h, 16)));
  check('Content-ID no HTML (cid:) e a parte inline; nenhum cid:sig- sobrando', /^sig1\.[0-9a-f]{12}@palette\.invalid$/.test(cid) && htmlDecoded.includes(`cid:${cid}`) && !/cid:sig-/.test(htmlDecoded) && /Content-Disposition: inline; filename=assinatura-1\.png/i.test(str), { cid });
  const copied = await waitFor(() => imap.appendsDone >= 1 && imap.folders.get('Sent').msgs.length === 1, 10000);
  const sentRaw = copied ? imap.folders.get('Sent').msgs[0].raw : null;
  if (process.env.MAIL_EDGE_DUMP) {
    fs.writeFileSync(path.join(process.env.MAIL_EDGE_DUMP, 'data.eml'), str);
    if (sentRaw) fs.writeFileSync(path.join(process.env.MAIL_EDGE_DUMP, 'append.eml'), sentRaw);
  }
  // O transporte SMTP do nodemailer troca LF por CRLF no DATA; o APPEND leva o raw como saiu do buildMime (LF solto no
  // texto, como na 1.5.x). Fora isso, byte a byte.
  const crlf = (t) => t.replace(/\r?\n/g, '\r\n').replace(/(\r\n)+$/, '');
  check('cópia em Enviados (APPEND) = DATA (a menos do CRLF do SMTP)', !!sentRaw && crlf(sentRaw.toString('latin1')) === crlf(str), { append: sentRaw && sentRaw.length, data: data && data.length });
  const opened = await screen('open', { account: A, folder: 'Sent', uid: 1, markSeen: false });
  const m = opened.ok ? opened.value : null;
  const inline = m ? m.attachments.filter((a) => a.inline) : [];
  const chips = m ? m.attachments.filter((a) => !a.inline) : [];
  check('abrir de Enviados: imagem inline (data:) e só o PDF como chip; o bloco no texto', !!m && /data:image\/png;base64,/.test(m.html || '') && inline.length === 1 && chips.length === 1 && chips[0].filename === 'nota.pdf' && (m.text || '').includes(SIG_BLOCK), m ? { inline: inline.length, chips: chips.map((a) => a.filename) } : describe(opened));
  const iSig = (m && m.html ? m.html : '').indexOf('palette-signature');
  const iQuote = (m && m.html ? m.html : '').indexOf('escreveu:');
  check('a assinatura fica antes do "escreveu:"', iSig > 0 && iSig < iQuote, { iSig, iQuote });
  // bloco editado: missing, sem related
  const before = smtp.messages.length;
  const edited = await call('send', { account: A, message: message('Rodape-45 editada', { text: 'Oi\n\n-- \nAna Souza\nFinanceira', signature: imageSignature(png) }), deadline: Date.now() + 235000 });
  const data2 = smtp.messages[before];
  check('bloco editado: missing, sem related nem imagem no DATA', edited.ok && edited.value.signature === 'missing' && !!data2 && !mimeTypes(data2).includes('multipart/related') && !mimeTypes(data2).includes('image/png'), edited.ok ? { sig: edited.value.signature, types: data2 && mimeTypes(data2) } : describe(edited));
  const logs = logsOf(A, mark);
  check('log do envio diz assinatura=colocada / editada (sem nada da assinatura)', logs.some((l) => /assinatura=colocada/.test(l)) && logs.some((l) => /assinatura=editada/.test(l)) && !logs.some((l) => /Ana Souza|Financeiro|vincii|Logo/.test(l)), logs.filter((l) => /envio/.test(l)));
  await call('forget', { account: A });
  imap.close();
  smtp.close();
}

async function signatureTooBigCase(cert) {
  console.log('== 46. assinatura grande demais / inválida: skipped e o e-mail sai');
  const imap = createImapServer({ ...cert });
  const smtp = createSmtpServer(cert);
  await imap.listen();
  await smtp.listen();
  const A = 'borda-assinatura-grande';
  check('vigia online', await startAccount(A, accountConfig(cert, imap, smtp)), statesOf(A));
  const big = testPng(620, 620); // ~1,1 MB sem compressão
  const text = `Rodape-46 texto.\n\n${SIG_BLOCK}`;
  const res = await call('send', { account: A, message: message('Rodape-46', { text, signature: imageSignature(big) }), deadline: Date.now() + 235000 });
  const data = smtp.messages[smtp.messages.length - 1];
  check('imagem acima de 1 MB: skipped, enviado, sem related e com o texto e o bloco', big.length > 1024 * 1024 && res.ok && res.value.signature === 'skipped' && !!data && !mimeTypes(data).includes('multipart/related') && data.toString('latin1').includes('Rodape-46 texto') && data.toString('latin1').includes('Ana Souza'), res.ok ? { sig: res.value.signature, bytes: big.length } : describe(res));
  const fake = { ...imageSignature(testPng(8, 8)), images: [{ n: 1, contentType: 'image/png', data: new Uint8Array(Buffer.from('<svg onload="alert(1)"/>')) }] };
  const res2 = await call('send', { account: A, message: message('Rodape-46 svg', { text, signature: fake }), deadline: Date.now() + 235000 });
  check('SVG fingindo PNG: skipped e enviado', res2.ok && res2.value.signature === 'skipped', res2.ok ? res2.value.signature : describe(res2));
  const html = { kind: 'html', block: SIG_BLOCK, text: 'Ana Souza\nFinanceiro', alt: '', html: '<p>Ana</p><script>alert(1)</script>', images: [] };
  const res3 = await call('send', { account: A, message: message('Rodape-46 html', { text, signature: html }), deadline: Date.now() + 235000 });
  const data3 = smtp.messages[smtp.messages.length - 1];
  check('HTML que não sai igual da limpeza (script): skipped, enviado e sem o script', res3.ok && res3.value.signature === 'skipped' && !!data3 && !/<script/i.test(data3.toString('latin1')), res3.ok ? res3.value.signature : describe(res3));
  const none = await call('send', { account: A, message: message('Rodape-46 sem', { text: 'Só texto.' }), deadline: Date.now() + 235000 });
  check('sem assinatura: none', none.ok && none.value.signature === 'none', none.ok ? none.value.signature : describe(none));
  await call('forget', { account: A });
  imap.close();
  smtp.close();
}

async function signatureRestartCase(cert) {
  console.log('== 47. motor reiniciado: o envio leva a assinatura inteira no pedido');
  const imap = createImapServer({ ...cert });
  const smtp = createSmtpServer(cert);
  await imap.listen();
  await smtp.listen();
  const down = await call('shutdown', {}, 5000);
  engine = newEngine();
  const A = 'borda-assinatura-reinicio';
  check('motor novo: vigia online', down.ok && (await startAccount(A, accountConfig(cert, imap, smtp))), statesOf(A));
  const res = await call('send', { account: A, message: message('Rodape-47', { text: `Rodape-47 depois do reinício.\n\n${SIG_BLOCK}`, signature: imageSignature(testPng(30, 10)) }), deadline: Date.now() + 235000 });
  const data = smtp.messages[smtp.messages.length - 1];
  check('placed e o DATA com related', res.ok && res.value.signature === 'placed' && !!data && mimeTypes(data).includes('multipart/related'), res.ok ? res.value.signature : describe(res));
  await call('forget', { account: A });
  imap.close();
  smtp.close();
}

// ---------- 48–50. enviar mais tarde (1.6.0) ----------

const newMid = (tag) => `<${tag}-${crypto.randomUUID()}@palette.test>`;
const searchesOf = (imap) => imap.log.filter((e) => e.cmd === 'SEARCH' || e.cmd === 'UID SEARCH').length;

async function findSentCase(cert) {
  console.log('== 48. enviar mais tarde: findSent (conferir em Enviados)');
  const imap = createImapServer({ ...cert, searchNo: { re: /recusada-48/i, reply: 'NO [SERVERBUG] Internal error' }, dropSearchOnce: /derruba-48/i });
  const smtp = createSmtpServer({ ...cert, dataDelay: 2500 });
  await imap.listen();
  await smtp.listen();
  const A = 'borda-conferir-envio';
  const B = 'borda-conferir-gmail';
  check('vigia online (as duas contas)', (await startAccount(A, accountConfig(cert, imap, smtp))) && (await startAccount(B, { ...accountConfig(cert, imap, smtp, true), email: 'ana2@palette.test' })), statesOf(A) + ' | ' + statesOf(B));
  const markA = events.length;
  const find = (account, messageId, wait = 30000) => call('findSent', { account, messageId, deadline: Date.now() + wait - 2000 }, wait);
  const there = newMid('esta-48');
  imap.add('Sent', { subject: 'Agendada-48', messageId: there, seen: true });
  const yes = await find(A, there);
  const before = searchesOf(imap);
  const absent = await find(A, newMid('falta-48'));
  const oneSearch = searchesOf(imap) - before;
  check('está em Enviados = found true; não está (servidor que não grava sozinho) = found false com uma busca só', yes.ok && yes.value.found === true && absent.ok && absent.value.found === false && absent.value.sentSaved === false && oneSearch === 1, { yes: yes.ok ? yes.value : describe(yes), absent: absent.ok ? absent.value : describe(absent), oneSearch });
  const refused = await find(A, newMid('recusada-48'));
  check('SEARCH recusado (NO) = found null (não sabe), sem erro', refused.ok && refused.value.found === null, refused.ok ? refused.value : describe(refused));
  const dropped = newMid('derruba-48');
  imap.add('Sent', { subject: 'Agendada-48 b', messageId: dropped, seen: true });
  const d = await find(A, dropped);
  check('conexão caiu na busca: repete uma vez numa conexão nova e acha', d.ok && d.value.found === true && imap.log.filter((e) => e.cmd === 'SEARCH-DERRUBADO').length === 1, d.ok ? d.value : describe(d));
  const bad = await call('findSent', { account: A, messageId: 'sem-colchetes', deadline: Date.now() + 10000 });
  check('Message-ID inválido = invalid', !bad.ok && bad.error.code === 'invalid', describe(bad));
  // Em andamento: o SMTP demora 2,5 s para aceitar
  const flying = newMid('voando-48');
  const ended = smtp.dataEnded;
  const sending = call('send', { account: A, message: message('Agendada-48 c', { messageId: flying }), deadline: Date.now() + 235000 }, 240000);
  await waitFor(() => smtp.dataEnded > ended, 10000);
  const during = await find(A, flying);
  const sent = await sending;
  const s0 = searchesOf(imap);
  const after = await find(A, flying);
  check('envio em andamento = found null + inFlight; depois que o SMTP aceitou = found true sem ir ao servidor', during.ok && during.value.found === null && during.value.inFlight === true && sent.ok && after.ok && after.value.found === true && searchesOf(imap) === s0, { during: during.ok ? during.value : describe(during), sent: describe(sent), after: after.ok ? after.value : describe(after) });
  // Servidor que grava a cópia sozinho (sentSaved: true, como o Gmail): a cópia aparece 3 s depois
  const late = newMid('tarde-48');
  setTimeout(() => imap.add('Sent', { subject: 'Agendada-48 d', messageId: late, seen: true }), 3000);
  const t0 = Date.now();
  const l = await find(B, late);
  const took = Date.now() - t0;
  check('sentSaved: a cópia que aparece em 3 s é achada (tenta de novo em 2 s, 1,5 s…)', l.ok && l.value.found === true && l.value.sentSaved === true && took >= 3000 && took < 9000, { value: l.ok ? l.value : describe(l), took });
  const never = await find(B, newMid('nunca-48'));
  check('sentSaved: a que não aparece = found false depois das tentativas', never.ok && never.value.found === false, never.ok ? never.value : describe(never));
  const short = await call('findSent', { account: B, messageId: newMid('curto-48'), deadline: Date.now() + 4000 }, 6000);
  check('sentSaved com prazo curto = found null (não diz que não saiu)', short.ok && short.value.found === null, short.ok ? short.value : describe(short));
  const logs = [...logsOf(A, markA), ...logsOf(B, markA)];
  check('log só com o resultado (sem Message-ID nem assunto)', logs.some((l2) => /conferir envio: está em Enviados/.test(l2)) && !logs.some((l2) => /@palette\.test|Agendada/.test(l2)), logs.filter((l2) => /conferir/.test(l2)).slice(0, 6));
  await call('forget', { account: A });
  await call('forget', { account: B });
  imap.close();
  smtp.close();
}

/** Original com anexos para o encaminhamento agendado: PDF e texto anexos + uma imagem do corpo (cid). */
function forwardRaw() {
  const b64 = (buf) => buf.toString('base64').replace(/.{76}/g, '$&\r\n');
  return Buffer.from(
    [
      'Message-ID: <original-49@exemplo.com>',
      'Subject: Encaminhar-49',
      'From: Fulano <fulano@exemplo.com>',
      'To: ana@palette.test',
      'Date: Mon, 1 Dec 2026 10:00:00 +0000',
      'MIME-Version: 1.0',
      'Content-Type: multipart/mixed; boundary="m49"',
      '',
      '--m49',
      'Content-Type: multipart/related; boundary="r49"',
      '',
      '--r49',
      'Content-Type: text/html; charset=utf-8',
      '',
      '<p>Corpo <img src="cid:logo49@exemplo.com"></p>',
      '--r49',
      'Content-Type: image/png',
      'Content-ID: <logo49@exemplo.com>',
      'Content-Disposition: inline; filename="logo.png"',
      'Content-Transfer-Encoding: base64',
      '',
      b64(testPng(4, 4)),
      '--r49--',
      '--m49',
      'Content-Type: application/pdf; name="relatorio.pdf"',
      'Content-Disposition: attachment; filename="relatorio.pdf"',
      'Content-Transfer-Encoding: base64',
      '',
      b64(Buffer.from('%PDF-1.4\n% relatorio de teste\n')),
      '--m49',
      'Content-Type: text/plain; name="notas.txt"',
      'Content-Disposition: attachment; filename="notas.txt"',
      'Content-Transfer-Encoding: base64',
      '',
      b64(Buffer.from('notas de teste\n')),
      '--m49--',
      '',
    ].join('\r\n'),
    'latin1',
  );
}

async function stageForwardCase(cert) {
  console.log('== 49. enviar mais tarde: stageForward (anexos do original copiados para o agendado)');
  const imap = createImapServer({ ...cert });
  await imap.listen();
  const A = 'borda-encaminhar-depois';
  check('vigia online', await startAccount(A, accountConfig(cert, imap, null)), statesOf(A));
  const mark = events.length;
  const orig = imap.add('INBOX', { subject: 'Encaminhar-49', raw: forwardRaw() });
  const dirOf = (name) => {
    const dir = path.join(SCRATCH, name);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    return dir;
  };
  const stage = (params) => call('stageForward', { account: A, folder: 'INBOX', uid: orig.uid, first: 1, maxBytes: 25 * 1024 * 1024, deadline: Date.now() + 58000, ...params }, 60000);
  const dir = dirOf('agendado-49');
  const res = await stage({ dir, first: 3 });
  const files = res.ok ? res.value.files.slice().sort((a, b) => a.file.localeCompare(b.file)) : [];
  const names = fs.readdirSync(dir).sort();
  const modes = names.map((n) => (fs.statSync(path.join(dir, n)).mode & 0o777).toString(8));
  const byName = Object.fromEntries(files.map((f) => [f.filename, f]));
  check(
    'dois anexos copiados como a3 e a4 (0600), a imagem do corpo fora, com nome, tipo e tamanho',
    res.ok && files.length === 2 && JSON.stringify(names) === '["a3","a4"]' && modes.every((m) => m === '600') && byName['relatorio.pdf'] && byName['relatorio.pdf'].contentType === 'application/pdf' && byName['notas.txt'] && fs.readFileSync(path.join(dir, byName['notas.txt'].file), 'utf8') === 'notas de teste\n' && files.every((f) => f.size === fs.statSync(path.join(dir, f.file)).size),
    res.ok ? { files, names, modes } : describe(res),
  );
  const small = dirOf('agendado-49b');
  const big = await stage({ dir: small, maxBytes: 10 });
  check('passou do limite pedido = too-large, nada gravado', !big.ok && big.error.code === 'too-large' && fs.readdirSync(small).length === 0, describe(big));
  const taken = dirOf('agendado-49c');
  fs.writeFileSync(path.join(taken, 'a2'), 'x');
  const clash = await stage({ dir: taken, first: 1 });
  const left = fs.readdirSync(taken).sort();
  check('arquivo que já existe: erro, nunca sobrescreve, e o que gravou antes sai', !clash.ok && JSON.stringify(left) === '["a2"]' && fs.readFileSync(path.join(taken, 'a2'), 'utf8') === 'x', { res: describe(clash), left });
  const gone = await stage({ dir: dirOf('agendado-49d'), uid: 999 });
  check('UID que sumiu = not-found', !gone.ok && gone.error.code === 'not-found', describe(gone));
  const inv = await Promise.all([stage({ dir: dirOf('agendado-49e'), first: 0 }), stage({ dir: 'relativo/49' }), stage({ dir: dirOf('agendado-49f'), first: 999 })]);
  check('pedidos inválidos (first 0, caminho relativo, a999 + mais um) = invalid', inv.every((r) => !r.ok && r.error.code === 'invalid'), inv.map(describe));
  const logs = logsOf(A, mark);
  check('log só com contagens (sem nomes de arquivo)', logs.some((l) => /encaminhar depois: 2 anexo\(s\) copiado\(s\)/.test(l)) && !logs.some((l) => /relatorio|notas|logo|agendado-49/.test(l)), logs.filter((l) => /encaminhar/.test(l)));
  await call('forget', { account: A });
  imap.close();
}

async function smtpHintCase(cert) {
  console.log('== 50. enviar mais tarde: recusas do SMTP com a dica (limite, passageira, definitiva)');
  const imap = createImapServer({ ...cert });
  const smtp = createSmtpServer(cert);
  await imap.listen();
  await smtp.listen();
  const A = 'borda-smtp-dica';
  check('vigia online', await startAccount(A, accountConfig(cert, imap, smtp)), statesOf(A));
  const mark = events.length;
  const send = (subject, messageId) => call('send', { account: A, message: message(subject, { messageId }), deadline: Date.now() + 235000 }, 240000);
  const tries = [
    ['data', '550 5.4.5 Daily user sending quota exceeded', 'protocol', 'limit'],
    ['data', '451 4.3.0 Temporary local problem, try later', 'protocol', 'later'],
    ['data', '554 5.7.1 Message rejected', 'protocol', 'refused'],
    ['data', '552 5.3.4 Message size exceeds fixed limit', 'too-large', null],
    ['rcpt', '450 4.2.0 Greylisted, try again', 'protocol', 'later'],
    ['rcpt', '452 4.5.3 Too many messages, rate limit exceeded', 'protocol', 'limit'],
    ['rcpt', '550 5.1.1 User unknown', 'invalid', null],
  ];
  const got = [];
  for (const [where, reply, code, hint] of tries) {
    (where === 'data' ? smtp.dataReplies : smtp.rcptReplies).push(reply);
    const r = await send(`Agendada-50 ${where}`, newMid('dica-50'));
    const h = !r.ok && r.error.detail && r.error.detail.smtp ? r.error.detail.smtp : null;
    got.push({ reply: reply.slice(0, 3), where, ok: !r.ok && r.error.code === code && h === hint, code: r.ok ? 'ok' : r.error.code, hint: h });
  }
  check('DATA 550 limite = protocol/limit, 451 = later, 554 = refused, 552 = too-large; RCPT 450 = later, 452 limite = limit, 550 = invalid', got.every((g) => g.ok), got);
  const limitMsg = await (async () => {
    smtp.dataReplies.push('550 5.4.5 Daily user sending quota exceeded');
    return send('Agendada-50 texto', newMid('texto-50'));
  })();
  check('limite de envios: texto em português e sem a resposta do servidor', !limitMsg.ok && /limite de envios/.test(limitMsg.error.message) && !/quota/i.test(limitMsg.error.message), describe(limitMsg));
  const again = newMid('de-novo-50');
  smtp.dataReplies.push('451 4.3.0 Try later');
  const first = await send('Agendada-50 de novo', again);
  const accepted = smtp.accepted;
  const second = await send('Agendada-50 de novo', again);
  const third = await send('Agendada-50 de novo', again);
  check('recusado e mandado de novo com o mesmo Message-ID: sai (não volta duplicate); o terceiro igual volta duplicate sem ir ao SMTP', !first.ok && second.ok && !second.value.duplicate && third.ok && third.value.duplicate === true && smtp.accepted === accepted + 1, { first: describe(first), second: second.ok ? !!second.value.duplicate : describe(second), third: third.ok ? !!third.value.duplicate : describe(third) });
  const logs = logsOf(A, mark);
  check('log do envio só com códigos (sem a resposta do servidor)', logs.some((l) => /envio falhou/.test(l)) && !logs.some((l) => /quota|Greylisted|User unknown|Temporary local|rate limit/i.test(l)), logs.filter((l) => /envio/.test(l)).slice(0, 6));
  await call('forget', { account: A });
  imap.close();
  smtp.close();
}

async function queuedBoxCase(cert) {
  console.log('== 68. pedidos que esperavam a vez na fila quando a conta muda de caixa (1.7.1): nada roda em B; só a senha muda = roda em A');
  const rawOf = (tag) => ['Subject: Fila-68', 'From: Ana <ana@palette.test>', 'MIME-Version: 1.0', 'Content-Type: multipart/mixed; boundary="b68"', '', '--b68', 'Content-Type: text/plain', '', 'oi', '--b68', `Content-Type: application/pdf; name="${tag}.pdf"`, `Content-Disposition: attachment; filename="${tag}.pdf"`, 'Content-Transfer-Encoding: base64', '', 'JVBERi0=', '--b68--', ''].join('\r\n');
  const CHANGING = /^(?:UID )?(?:STORE|MOVE|COPY|EXPUNGE)$|^(?:CREATE|RENAME|DELETE|SUBSCRIBE)$/; // o APPEND da cópia em Enviados à parte
  const changes = (imap) => imap.log.filter((e) => CHANGING.test(String(e.cmd))).map((e) => e.line || e.cmd);
  /** Uma busca lenta segura a fila; os pedidos entram atrás dela e a conta muda antes da vez deles. */
  const run = async (id, reconfigure) => {
    const a = createImapServer({ ...cert, searchDelay: { folder: 'INBOX', ms: 2500 }, extraFolders: ['Notas-68', 'Destino-68'] });
    const b = createImapServer({ ...cert, extraFolders: ['Notas-68', 'Destino-68'] });
    const smtp = createSmtpServer(cert);
    await a.listen();
    await b.listen();
    await smtp.listen();
    for (let i = 0; i < 4; i++) {
      a.add('INBOX', { subject: 'Fila-68 A', raw: rawOf('daCaixaA') });
      b.add('INBOX', { subject: 'Fila-68 B', raw: rawOf('daCaixaB') });
    }
    check(`68 ${id}: online em A`, await startAccount(id, accountConfig(cert, a, smtp)), statesOf(id));
    // O "Desfazer" leva a UIDVALIDITY e a caixa de A, como as que o mover devolve
    const listed = await screen('list', { account: id, folder: 'INBOX', limit: 50 });
    const { uidValidity: validity, box } = listed.value;
    const mark = events.length;
    const busy = screen('search', { account: id, folder: 'INBOX', query: 'abc', limit: 50 });
    check(`68 ${id}: a busca segura a fila`, !!(await waitFor(() => searchesOf(a) >= 1, 5000, 20)));
    const dir = path.join(SCRATCH, `fila-68-${id}`);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const P = { account: id, folder: 'INBOX', uids: [1] };
    const until = () => Date.now() + 235000;
    // A resposta sai já pelo SMTP; a marca de respondida é que espera a vez
    const reply = await call('send', { account: id, message: message('Re: Fila-68', { replyTo: { folder: 'INBOX', uid: 2 } }), deadline: until() });
    const asked = {
      open: screen('open', { account: id, folder: 'INBOX', uid: 1 }),
      setFlags: screen('setFlags', { ...P, add: ['\\Flagged'], remove: [] }),
      setTags: screen('setTags', { ...P, add: ['palette_fila'], remove: [] }),
      markFolderRead: screen('markFolderRead', { account: id, folder: 'INBOX' }),
      createFolder: screen('createFolder', { account: id, name: 'Fila-68 nova', parent: null }),
      renameFolder: screen('renameFolder', { account: id, folder: 'Notas-68', name: 'Notas-68 b' }),
      forward: call('send', { account: id, message: message('Enc: Fila-68', { forward: { folder: 'INBOX', uid: 3 } }), deadline: until() }),
      stageForward: call('stageForward', { account: id, folder: 'INBOX', uid: 3, first: 1, dir, maxBytes: 25 * 1024 * 1024, deadline: Date.now() + 58000 }, 60000),
      move: screen('move', { ...P, to: { folder: 'Destino-68' } }),
      deleteForever: screen('deleteForever', { ...P, uids: [2] }),
      undo: screen('move', { ...P, uids: [4], to: { folder: 'Destino-68' }, uidValidity: validity, box }),
    };
    await delay(150);
    const before = changes(a).length;
    const conf = await reconfigure({ a, b, smtp });
    const res = {};
    for (const [k, p] of Object.entries(asked)) res[k] = await p;
    await busy;
    await delay(600); // a marca de respondida não tem resposta
    return { a, b, smtp, mark, dir, reply, before, conf, res, sent: smtp.messages.map(String).join(''), logs: logsOf(id, mark), done: async () => {
      await call('forget', { account: id });
      a.close();
      b.close();
      smtp.close();
    } };
  };
  const codes = (res) => Object.fromEntries(Object.entries(res).map(([k, r]) => [k, r.ok ? 'ok' : r.error.code]));
  // (a) outro servidor; (b) só o usuário muda, no mesmo servidor (A): a caixa também é outra
  for (const [what, id] of [['outro servidor', 'fila-servidor'], ['outro usuário no mesmo servidor', 'fila-usuario']]) {
    const r = await run(id, ({ a, b, smtp }) => {
      const cfg = accountConfig(cert, id === 'fila-usuario' ? a : b, smtp);
      if (id === 'fila-usuario') cfg.imap.user = 'outra';
      return call('configure', { account: id, config: cfg, secret: { password: 'senha-de-teste' } });
    });
    const c = codes(r.res);
    check(`68 ${what}: os pedidos da fila são recusados com 'stale'`, r.conf.ok && r.reply.ok && r.before === 0 && Object.values(c).every((x) => x === 'stale'), { conf: describe(r.conf), reply: describe(r.reply), codes: c });
    check(`68 ${what}: nada muda em nenhum dos dois servidores (nem a marca de respondida)`, changes(r.b).length === 0 && r.b.appends === 0 && changes(r.a).length === 0 && [r.a, r.b].every((x) => x.folders.get('INBOX').msgs.length === 4 && x.folders.get('INBOX').msgs.every((m) => m.flags.size === 0)) && r.b.folders.has('Notas-68'), { b: changes(r.b), a: changes(r.a) });
    check(`68 ${what}: o encaminhar não sai (só a resposta foi ao SMTP) e diz que a mensagem não foi enviada; nenhum anexo de B é copiado`, r.smtp.accepted === 1 && !/daCaixa/.test(r.sent) && /A mensagem não foi enviada\.$/.test(r.res.forward.ok ? '' : r.res.forward.error.message) && fs.readdirSync(r.dir).length === 0, { accepted: r.smtp.accepted, forward: describe(r.res.forward), dir: fs.readdirSync(r.dir) });
    check(`68 ${what}: o "Desfazer" que esperava a vez diz que não dá mais para desfazer`, !r.res.undo.ok && r.res.undo.error.message === 'Não dá mais para desfazer: a conta mudou de servidor ou de usuário.', describe(r.res.undo));
    check(`68 ${what}: log só com o rótulo e o código`, r.logs.includes('mover: stale (caixa)') && r.logs.includes('marcar como respondida falhou (stale)') && !r.logs.some((l) => /Fila-68|Notas-68|daCaixa/.test(l)), r.logs.filter((l) => /stale/.test(l)));
    await r.done();
  }
  // Controle: só a senha muda (a mesma caixa): os pedidos da fila rodam em A
  const r = await run('fila-senha', ({ a, smtp }) => call('configure', { account: 'fila-senha', config: accountConfig(cert, a, smtp), secret: { password: 'outra-senha-de-teste' } }));
  const c = codes(r.res);
  const inbox = r.a.folders.get('INBOX').msgs;
  check('68 (controle) só a senha muda: nenhum pedido vira stale; a estrela, o mover, a pasta nova, o renomear, a resposta e o encaminhar valem em A', r.conf.ok && !Object.values(c).includes('stale') && c.setFlags === 'ok' && c.move === 'ok' && c.createFolder === 'ok' && c.renameFolder === 'ok' && c.forward === 'ok' && c.stageForward === 'ok' && c.deleteForever === 'ok' && c.undo === 'ok' && inbox.map((m) => m.uid).join() === '3' && r.a.folders.get('Destino-68').msgs.length === 2 && /daCaixaA\.pdf/.test(r.sent) && r.smtp.accepted === 2 && !r.logs.some((l) => /stale/.test(l)), { conf: describe(r.conf), codes: c, uids: inbox.map((m) => m.uid), logs: r.logs.filter((l) => /respondida|stale/.test(l)) });
  await r.done();
}

async function main() {
  let cert;
  try {
    cert = makeCert();
  } catch (e) {
    check('gerar certificado de teste (openssl)', false, String(e.message).split('\n')[0]);
    return;
  }
  unitChecks();
  // MAIL_EDGE_ONLY=2,5 roda só esses casos (depuração)
  const only = (process.env.MAIL_EDGE_ONLY || '').split(',').filter(Boolean);
  const cases = [poisonCase, ownConnectionCase, connectionLimitCase, appendDropCase, answeredOrderCase, tempFailCase, copyLoginTempFailCase, copyAfterReconfigureCase, queuedCopyAfterReconfigureCase, reconfigureDuringSmtpCase, (c) => sameServerReconfigureCase(c, 'senha'), (c) => sameServerReconfigureCase(c, 'smtp'), byeCase, noListStatusCase, isolationCase, cursorFallbackCase, commandRefusalCase, rawNameCase, byeSearchCase, listStatusRefusedCase, searchPagingCase, unsupportedCase, attachmentsSearchCase, folderCrudCase, folderCourierCase, folderGmailCase, folderRaceCase, folderReviewCase, tagsStoreCase, tagsRefusedCase, contactsSeedCase, filterPagingCase, threadHeadersCase, threadRefusedCase, threadGmailCase, threadSlowSentCase, contactExactCase, attachmentShapesCase, threadCapCase, threadEmptySubjectCase, relatedNullCase, seedWindowCase, lowPriorityCase, tagKeywordsCase, signatureMimeCase, signatureTooBigCase, signatureRestartCase, findSentCase, stageForwardCase, smtpHintCase, gmailSystemCase, gmailRootElsewhereCase, attachmentCacheCase, emptyUidplusCase, emptyNoUidplusCase, emptyBigCase, emptyRefusalsCase, moveMapCase, moveStaleCase, moveManyCase, moveGmailAllCase, emptyBoxCase, undoBoxCase, undoDuringEmptyCase, deleteForeverStaleCase, emptyMidFailCase, deleteFolderBoxCase, queuedBoxCase];
  for (const [i, fn] of cases.entries()) {
    if (only.length && !only.includes(String(i + 1))) continue;
    // Um caso que quebra (versão antiga sem um comando, servidor falso que não responde…) não impede os outros
    try {
      await fn(cert);
    } catch (e) {
      check(`caso ${i + 1}: parou com exceção`, false, String((e && e.stack) || e).split('\n').slice(0, 3).join(' | '));
    }
  }
  // Privacidade: nada de senha, assunto ou texto nos logs do motor
  const logs = events.filter((e) => e.name === 'log').map((e) => String(e.data && e.data.message));
  const leaks = logs.filter((l) => /senha-de-teste|Envenenada|Cópia lenta|Cópia passageira|Cópia trocada|Cópia mesmo|Original|Texto do teste|Linha comprida|bruno@|fulano@|Temporary|Maximum number|Internal error|danificada|Orçamento|Relatórios|Etiqueta-|P&D|Pagina|Cursor \d|Tudo recusado|Busca \d|paginada|Sem etiqueta|Anexo gmail|Anexo \d|palette_|seis@|raiz@|Clientes|Projetos|Notas|Fantasma|Proibida|Rotulo|Lenta|Marcada|Chegou agora|Folha|Contas|Velha|Chegou na mae|Na filha|Chegou durante|Boletins|Arquivo 2026|Chegou no meio|Depois do plano|Grupo|Rot\b|Enviada-|Filtro-|Carla|Diego|erica@|carla@|diego@|Reuniao|Golpe|Outro assunto|Assunto mudou|quinta|conv\.test|1790000000000000001|mariana|joana|Para a Ana|Cco Ana|De Ana|Nome Ana|evil\.test|Golpista|Cadeia|Chamado|Alerta \d|ruido\.test|dest\d+@|Pessoa \d|Livre-44|Rodape-|Ana Souza|Financeiro|vincii\.test|Agendada-|Encaminhar-49|relatorio|notas de teste|notas\.txt|logo49|quota exceeded|Greylisted|User unknown|rate limit|@palette\.test>|Fornecedores|Prioridade|Cache-53|cache53|cache-53|Lixo|Velhas|Chegou depois|Ja apagada|Chegou no STORE|Entrada 5\d|Golpe 54|Golpe n|Nao existe|Mover-\d|Gmail-61|Caixa-62|Desfazer-63|Nova-65|Caixa-67|Projetos-67|Fila-68|Notas-68|Destino-68|daCaixa/i.test(l));
  check('logs do motor sem senha nem conteúdo', leaks.length === 0, leaks.slice(0, 3));
  const r = await call('shutdown', {}, 5000);
  check('shutdown', r.ok, describe(r));
}

async function gmailSystemCase(cert) {
  console.log('== 51. Gmail: "Importante" (\\Important) e o resto de [Gmail] são do sistema — não renomeiam, não apagam nem recebem subpasta');
  const imap = createImapServer({
    ...cert,
    caps: `${CAPS} X-GM-EXT-1`,
    baseFolders: [['INBOX', null], ['[Gmail]', null, ['\\Noselect']], ['[Gmail]/Importante', null, ['\\Important']], ['[Gmail]/Sent Mail', '\\Sent'], ['[Gmail]/Trash', '\\Trash'], ['[Gmail]/All Mail', '\\All']],
    extraFolders: ['Clientes'],
  });
  await imap.listen();
  const A = 'borda-gmail-sistema';
  check('vigia online', await startAccount(A, accountConfig(cert, imap, null)), statesOf(A));
  const res = await screen('folders', { account: A });
  const list = res.ok ? res.value.folders || res.value : [];
  const imp = Array.isArray(list) ? list.find((f) => f.path === '[Gmail]/Importante') : null;
  const own = Array.isArray(list) ? list.find((f) => f.path === 'Clientes') : null;
  check('Importante vem como do sistema (system), Clientes não', !!imp && imp.system === true && !imp.special && !!own && !own.system, { imp, own });
  const counts = () => ({ create: imap.cmds('CREATE').length, rename: imap.cmds('RENAME').length, del: imap.cmds('DELETE').length });
  const before = counts();
  const a = await screen('renameFolder', { account: A, folder: '[Gmail]/Importante', name: 'Prioridade' });
  const b = await screen('deleteFolder', { account: A, folder: '[Gmail]/Importante', dryRun: true });
  const c = await screen('createFolder', { account: A, name: 'Dentro', parent: '[Gmail]/Importante' });
  const d = await screen('renameFolder', { account: A, folder: 'Clientes', name: 'Clientes', parent: '[Gmail]/Importante' });
  const after = counts();
  check('renomear, apagar, criar dentro e mover para dentro: recusados sem comando', !a.ok && a.error.code === 'invalid' && !b.ok && b.error.code === 'invalid' && !c.ok && c.error.code === 'invalid' && !d.ok && d.error.code === 'invalid' && JSON.stringify(after) === JSON.stringify(before), { a: describe(a), b: describe(b), c: describe(c), d: describe(d), before, after });
  const e = await screen('createFolder', { account: A, name: 'Fornecedores', parent: 'Clientes' });
  check('pasta comum continua recebendo subpasta', e.ok, describe(e));
  await call('forget', { account: A });
  imap.close();
}

async function gmailRootElsewhereCase(cert) {
  console.log('== 52. "[Gmail]/…" sem papel especial: do sistema no Gmail; pasta comum num servidor que não é o Gmail');
  // Gmail: [Gmail]/Chats sem atributo nenhum
  const gm = createImapServer({
    ...cert,
    caps: `${CAPS} X-GM-EXT-1`,
    baseFolders: [['INBOX', null], ['[Gmail]', null, ['\\Noselect']], ['[Gmail]/Chats', null], ['[Gmail]/Sent Mail', '\\Sent'], ['[Gmail]/Trash', '\\Trash'], ['[Gmail]/All Mail', '\\All']],
  });
  await gm.listen();
  const G = 'borda-gmail-chats';
  check('vigia online (Gmail)', await startAccount(G, accountConfig(cert, gm, null)), statesOf(G));
  const r1 = await screen('folders', { account: G });
  const l1 = r1.ok ? r1.value.folders || r1.value : [];
  const chats = Array.isArray(l1) ? l1.find((f) => f.path === '[Gmail]/Chats') : null;
  const a = await screen('renameFolder', { account: G, folder: '[Gmail]/Chats', name: 'Conversas' });
  check('Gmail: [Gmail]/Chats sem atributo vem do sistema e não renomeia (invalid, sem RENAME)', !!chats && chats.system === true && !a.ok && a.error.code === 'invalid' && gm.cmds('RENAME').length === 0, { chats, a: describe(a) });
  await call('forget', { account: G });
  gm.close();
  // Dovecot com as pastas trazidas do Google Workspace (sem X-GM-EXT-1; "[Gmail]" selecionável, sem atributos)
  const dv = createImapServer({
    ...cert,
    baseFolders: [['INBOX', null], ['Sent', '\\Sent'], ['Trash', '\\Trash'], ['[Gmail]', null], ['[Gmail]/Sent Mail', null], ['[Gmail]/Starred', null]],
  });
  await dv.listen();
  dv.add('[Gmail]/Sent Mail', { subject: 'Velha migrada', seen: true });
  const D = 'borda-gmail-migrado';
  check('vigia online (Dovecot)', await startAccount(D, accountConfig(cert, dv, null)), statesOf(D));
  const r2 = await screen('folders', { account: D });
  const l2 = r2.ok ? r2.value.folders || r2.value : [];
  const pick = (p) => (Array.isArray(l2) ? l2.find((f) => f.path === p) : null);
  const shown = ['[Gmail]', '[Gmail]/Sent Mail', '[Gmail]/Starred'].map((p) => ({ p, f: pick(p) }));
  check('fora do Gmail: "[Gmail]" e as filhas são pastas comuns (nem system nem special)', shown.every(({ f }) => !!f && !f.system && !f.special), shown.map(({ p, f }) => [p, f && { system: f.system, special: f.special }]));
  const b = await screen('renameFolder', { account: D, folder: '[Gmail]/Starred', name: 'Favoritas' });
  const c = await screen('createFolder', { account: D, name: 'Antigas', parent: '[Gmail]' });
  const d = await screen('deleteFolder', { account: D, folder: '[Gmail]/Sent Mail', dryRun: true });
  check('fora do Gmail: renomeia, cria dentro de "[Gmail]" e o apagar mostra o plano (RENAME e CREATE mandados)', b.ok && c.ok && d.ok && d.value.messages === 1 && dv.cmds('RENAME').length === 1 && dv.folders.has('[Gmail]/Favoritas') && dv.folders.has('[Gmail]/Antigas'), { b: describe(b), c: describe(c), d: d.ok ? d.value : describe(d) });
  await call('forget', { account: D });
  dv.close();
}

// ---------- 53. cache de anexos do motor (1.7) ----------

/** Mensagem com um anexo de `bytes` (base64 em linhas de 76, como os clientes mandam) e o conteúdo dele. */
function attachmentRaw(tag, bytes) {
  const content = crypto.randomBytes(bytes);
  const lines = [];
  for (let i = 0; i < content.length; i += 57) lines.push(content.subarray(i, i + 57).toString('base64'));
  const head = [
    `Message-ID: <cache-${tag}@exemplo.com>`,
    `Subject: Cache-${tag}`,
    'From: Fulano <fulano@exemplo.com>',
    'To: ana@palette.test',
    'Date: Mon, 1 Dec 2026 10:00:00 +0000',
    'MIME-Version: 1.0',
    'Content-Type: multipart/mixed; boundary="c53"',
    '',
    '--c53',
    'Content-Type: text/plain; charset=utf-8',
    '',
    'Texto.',
    '--c53',
    `Content-Type: application/octet-stream; name="cache-${tag}.bin"`,
    `Content-Disposition: attachment; filename="cache-${tag}.bin"`,
    'Content-Transfer-Encoding: base64',
    '',
  ].join('\r\n');
  return { content, raw: Buffer.from(`${head}\r\n${lines.join('\r\n')}\r\n--c53--\r\n`, 'latin1') };
}

async function attachmentCacheCase(cert) {
  console.log('== 53. cache de anexos (1.7): no máximo 30 MB juntos e sai depois do prazo sem uso; dentro dele salva sem rede');
  const MB = 1024 * 1024;
  const v8 = require('node:v8');
  v8.setFlagsFromString('--expose-gc');
  const gc = require('node:vm').runInNewContext('gc');
  const settleGc = async () => {
    for (let i = 0; i < 3; i++) {
      gc();
      await delay(50);
    }
    return process.memoryUsage().external; // no Node do Electron os buffers contam em external (arrayBuffers fica 0)
  };
  const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
  const sourcesOf = (srv) => srv.log.filter((e) => (e.cmd === 'FETCH' || e.cmd === 'UID FETCH') && /BODY(?:\.PEEK)?\[\]/i.test(e.line)).length;
  const attOf = (res) => (res.ok && Array.isArray(res.value.attachments) ? res.value.attachments.find((a) => !a.inline) || null : null);
  let n = 0;
  const save = async (account, uid, att) => {
    const target = path.join(SCRATCH, `cache53-${++n}.bin`);
    const r = await call('saveAttachment', { account, folder: 'INBOX', uid, id: att ? att.id : 'x', path: target, deadline: Date.now() + 178000 }, 180000);
    return { r, target };
  };
  const savedAs = ({ r, target }, want) => r.ok && fs.existsSync(target) && sha(fs.readFileSync(target)) === sha(want.content);
  const open = (account, uid) => screen('open', { account, folder: 'INBOX', uid, markSeen: false });

  const imap = createImapServer({ ...cert });
  await imap.listen();
  const A = 'borda-cache-anexos';
  check('vigia online', await startAccount(A, accountConfig(cert, imap, null)), statesOf(A));
  const small = attachmentRaw('53a', 256 * 1024);
  const big1 = attachmentRaw('53b', 18 * MB);
  const big2 = attachmentRaw('53c', 18 * MB);
  const mSmall = imap.add('INBOX', { subject: 'Cache-53a', raw: small.raw });
  const mBig1 = imap.add('INBOX', { subject: 'Cache-53b', raw: big1.raw });
  const mBig2 = imap.add('INBOX', { subject: 'Cache-53c', raw: big2.raw });
  // Dentro do prazo: abrir e salvar duas vezes = a mensagem inteira vem uma vez
  let mark = sourcesOf(imap);
  const aSmall = attOf(await open(A, mSmall.uid));
  const s1 = await save(A, mSmall.uid, aSmall);
  const s2 = await save(A, mSmall.uid, aSmall);
  check('abrir e salvar duas vezes dentro do prazo: a mensagem inteira vem do servidor uma vez só', !!aSmall && savedAs(s1, small) && savedAs(s2, small) && sourcesOf(imap) - mark === 1, { fetches: sourcesOf(imap) - mark, s1: describe(s1.r), s2: describe(s2.r) });
  // Teto de 30 MB juntos: duas de 18 MB → a mais antiga sai (com o teto de 80 MB as duas ficavam)
  const aBig1 = attOf(await open(A, mBig1.uid));
  const aBig2 = attOf(await open(A, mBig2.uid));
  mark = sourcesOf(imap);
  const s3 = await save(A, mBig2.uid, aBig2);
  check('a mais recente de 18 MB continua no cache: salvar não baixa de novo', !!aBig2 && savedAs(s3, big2) && sourcesOf(imap) - mark === 0, { fetches: sourcesOf(imap) - mark, s3: describe(s3.r) });
  mark = sourcesOf(imap);
  const s4 = await save(A, mBig1.uid, aBig1);
  check('duas de 18 MB passam de 30 MB: a mais antiga saiu do cache e salvar baixa de novo', !!aBig1 && savedAs(s4, big1) && sourcesOf(imap) - mark === 1, { fetches: sourcesOf(imap) - mark, s4: describe(s4.r) });
  // Sem rede dentro do prazo: o que a tela mostrava ainda salva (o cache vale com a conexão fora do ar)
  await open(A, mSmall.uid);
  const markState = events.length;
  imap.close();
  const s5 = await save(A, mSmall.uid, aSmall);
  check('sem rede (servidor derrubado), dentro do prazo: salvar continua funcionando pelo cache', savedAs(s5, small), { s5: describe(s5.r), states: statesOf(A, markState) });
  await call('forget', { account: A });

  // Prazo curto num motor novo (como o main recria o utilityProcess): passado o prazo sem uso, salvar baixa de novo e
  // a memória dos anexos volta sozinha (a varredura tira a entrada; o GC devolve os buffers)
  const prev = engine;
  const down = await call('shutdown', {}, 5000);
  engine = newEngine({ PALETTE_MAIL_CACHE_TTL_MS: '300' });
  try {
    const imap2 = createImapServer({ ...cert });
    await imap2.listen();
    const B = 'borda-cache-prazo';
    check('motor com PALETTE_MAIL_CACHE_TTL_MS=300: vigia online', down.ok && prev !== engine && (await startAccount(B, accountConfig(cert, imap2, null))), statesOf(B));
    const mid = attachmentRaw('53d', 12 * MB);
    const mMid = imap2.add('INBOX', { subject: 'Cache-53d', raw: mid.raw });
    const before = await settleGc();
    const aMid = attOf(await open(B, mMid.uid));
    const loaded = await settleGc();
    await delay(1200);
    const after = await settleGc();
    mark = sourcesOf(imap2);
    const s6 = await save(B, mMid.uid, aMid);
    check('passado o prazo sem uso: salvar baixa a mensagem de novo', !!aMid && savedAs(s6, mid) && sourcesOf(imap2) - mark === 1, { fetches: sourcesOf(imap2) - mark, s6: describe(s6.r) });
    const mb = (x) => Math.round(x / MB);
    check('... e o cache soltou a memória sozinho (os 12 MB voltam sem ninguém pedir)', loaded - before >= 10 * MB && after - before < 4 * MB, { antes: mb(before), aberta: mb(loaded), depois: mb(after) });
    await call('forget', { account: B });
    imap2.close();
  } finally {
    await call('shutdown', {}, 5000);
    engine = newEngine();
  }
}

// ---------- 54–57. Esvaziar a Lixeira e o Spam (1.7) ----------
const EMPTY_BASE = [['INBOX', null], ['Sent', '\\Sent'], ['Trash', '\\Trash'], ['Junk', '\\Junk'], ['Archive', '\\Archive']];
// box (1.7, revisão W2): a caixa do plano vai em toda fatia
const emptyScope = (plan) => ({ expect: plan.messages, maxUid: plan.maxUid, uidValidity: plan.uidValidity, box: plan.box });
const lines = (srv, cmd, from = 0) => srv.log.slice(from).filter((e) => e.cmd === cmd).map((e) => e.line);

async function emptyUidplusCase(cert) {
  console.log('== 54. esvaziar (1.7) com UIDPLUS: plano, só a Lixeira e o Spam, faixa fechada até o maior UID do plano, recusas');
  const imap = createImapServer({ ...cert, baseFolders: EMPTY_BASE, extraFolders: ['Clientes', 'Trash/Velhas'] });
  await imap.listen();
  for (let i = 1; i <= 5; i++) imap.add('Trash', { subject: `Lixo ${i}`, seen: i % 2 === 0 });
  imap.add('Junk', { subject: 'Golpe 54' });
  imap.add('INBOX', { subject: 'Entrada 54' });
  const A = 'borda-esvaziar';
  check('vigia online', await startAccount(A, accountConfig(cert, imap, null)), statesOf(A));
  const mark = events.length;
  const plan = await screen('emptyFolder', { account: A, folder: 'Trash', dryRun: true });
  const pv = plan.ok ? plan.value : null;
  check('plano da Lixeira: trash, 5 mensagens, maior UID 5, UIDVALIDITY em texto, UIDPLUS, pode apagar, 1 subpasta', !!pv && pv.kind === 'trash' && pv.messages === 5 && pv.maxUid === 5 && pv.uidValidity === '7' && pv.uidplus === true && pv.canDelete === true && pv.subfolders === 1, pv || describe(plan));
  const junkPlan = await screen('emptyFolder', { account: A, folder: 'Junk', dryRun: true });
  check('plano do Spam: junk, 1 mensagem, maior UID 1', junkPlan.ok && junkPlan.value.kind === 'junk' && junkPlan.value.messages === 1 && junkPlan.value.maxUid === 1 && junkPlan.value.subfolders === 0, junkPlan.ok ? junkPlan.value : describe(junkPlan));
  // Fora da Lixeira e do Spam: invalid, sem SELECT nem STORE (nem no plano, nem na execução); pasta que não existe: not-found
  const selects = imap.cmds('SELECT').length;
  const stores = imap.cmds('UID STORE').length;
  const others = [];
  for (const folder of ['INBOX', 'Clientes', 'Archive', 'Trash/Velhas']) {
    const a = await screen('emptyFolder', { account: A, folder, dryRun: true });
    const b = await screen('emptyFolder', { account: A, folder, expect: 1, maxUid: 1, uidValidity: '7', box: pv && pv.box });
    others.push({ folder, plan: a.ok ? 'ok' : a.error.code, run: b.ok ? 'ok' : b.error.code, text: a.ok ? '' : a.error.message });
  }
  const missing = await screen('emptyFolder', { account: A, folder: 'Nao existe', dryRun: true });
  check('Entrada, pasta comum, Arquivo e subpasta da Lixeira: invalid ("Só a Lixeira e o Spam…"), sem SELECT nem STORE; a que não existe: not-found', others.every((o) => o.plan === 'invalid' && o.run === 'invalid' && o.text === 'Só a Lixeira e o Spam podem ser esvaziados.') && !missing.ok && missing.error.code === 'not-found' && imap.cmds('SELECT').length === selects && imap.cmds('UID STORE').length === stores, { others, missing: describe(missing) });
  // Pedidos incompletos: invalid antes de tudo
  const bad = [
    await screen('emptyFolder', { account: A, folder: 'Trash', expect: 5, maxUid: 5, box: pv && pv.box }),
    await screen('emptyFolder', { account: A, folder: 'Trash', expect: 5, maxUid: 5, uidValidity: 7, box: pv && pv.box }),
    await screen('emptyFolder', { account: A, folder: 'Trash', expect: -1, maxUid: 5, uidValidity: '7', box: pv && pv.box }),
    await screen('emptyFolder', { account: A, folder: 'Trash', expect: 5, maxUid: 0, uidValidity: '7', box: pv && pv.box }),
    await screen('emptyFolder', { account: A, folder: 'Trash', expect: 5, maxUid: 5, uidValidity: '7x', box: pv && pv.box }),
  ];
  check('sem uidValidity, uidValidity número, expect negativo, maxUid 0 ou uidValidity com letra: invalid, sem STORE', bad.every((r) => !r.ok && r.error.code === 'invalid') && imap.cmds('UID STORE').length === stores, bad.map(describe));
  // Chegam duas depois do plano: a 6 e a 7 já marcada \Deleted por "outro programa"
  imap.add('Trash', { subject: 'Chegou depois' });
  imap.add('Trash', { subject: 'Ja apagada', flags: ['\\Deleted'] });
  // UIDVALIDITY trocada (a Lixeira foi recriada): canceled, sem STORE. A Entrada é aberta antes, para a Lixeira ser
  // selecionada de novo (o SELECT é que traz a UIDVALIDITY nova)
  imap.uidValidity = 8;
  await screen('list', { account: A, folder: 'INBOX', limit: 5 });
  const changed = await screen('emptyFolder', { account: A, folder: 'Trash', ...emptyScope(pv) });
  check('UIDVALIDITY trocada desde o plano: canceled ("A Lixeira mudou…"), nenhum STORE', !changed.ok && changed.error.code === 'canceled' && /^A Lixeira mudou no servidor desde a confirmação/.test(changed.error.message) && imap.cmds('UID STORE').length === stores, describe(changed));
  imap.uidValidity = 7;
  await screen('list', { account: A, folder: 'INBOX', limit: 5 });
  const fewer = await screen('emptyFolder', { account: A, folder: 'Trash', expect: 4, maxUid: 5, uidValidity: '7', box: pv && pv.box });
  check('expect 4 com 5 no escopo: canceled ("Chegaram mensagens novas…"), nenhum STORE', !fewer.ok && fewer.error.code === 'canceled' && /^Chegaram mensagens novas/.test(fewer.error.message) && imap.cmds('UID STORE').length === stores, describe(fewer));
  const logMark = imap.log.length;
  const late = await call('emptyFolder', { account: A, folder: 'Trash', ...emptyScope(pv), deadline: Date.now() - 1000 });
  const lateCmds = imap.log.slice(logMark).filter((e) => e.cmd !== 'IDLE' && e.cmd !== 'NOOP');
  check('prazo vencido: recusa sem nenhum comando no servidor', !late.ok && late.error.code === 'offline' && lateCmds.length === 0, { res: describe(late), cmds: lateCmds.map((e) => e.cmd) });
  // A execução: só 1:5 (as que o plano mostrou); a 6 e a 7 ficam, mesmo a 7 já marcada
  const runMark = imap.log.length;
  const run = await screen('emptyFolder', { account: A, folder: 'Trash', ...emptyScope(pv) });
  const rv = run.ok ? run.value : null;
  const left = imap.folders.get('Trash').msgs.map((m) => m.uid);
  check('execução: deleted 5, remaining 0, newer 2, done; ficam a 6 e a 7', !!rv && rv.kind === 'trash' && rv.deleted === 5 && rv.remaining === 0 && rv.newer === 2 && rv.done === true && left.join(',') === '6,7', { rv, left });
  check('comandos exatos: UID STORE 1:5 +FLAGS.SILENT (\\Deleted) e UID EXPUNGE 1:5, nenhum EXPUNGE sem UID', lines(imap, 'UID STORE', runMark).join('|') === 'UID STORE 1:5 +FLAGS.SILENT (\\Deleted)' && lines(imap, 'UID EXPUNGE', runMark).join('|') === 'UID EXPUNGE 1:5' && lines(imap, 'EXPUNGE', runMark).length === 0, { store: lines(imap, 'UID STORE', runMark), expunge: lines(imap, 'UID EXPUNGE', runMark), plain: lines(imap, 'EXPUNGE', runMark) });
  check('evento changed da Lixeira', !!(await waitFor(() => eventsOf(A, 'changed', mark).some((e) => e.data && e.data.folder === 'Trash'), 3000)));
  // Spam com o escopo acima das existentes (maxUid 9): o bloco é a faixa da lista (só a 1), e a que chega marcada no
  // meio do STORE (UID 2) fica — o EXPUNGE é só da faixa
  const spamMark = imap.log.length;
  imap.onStore = (srv, folder) => {
    if (folder !== 'Junk') return;
    imap.onStore = null;
    srv.add('Junk', { subject: 'Chegou no STORE', flags: ['\\Deleted'] });
  };
  const spam = await screen('emptyFolder', { account: A, folder: 'Junk', expect: 1, maxUid: 9, uidValidity: '7', box: junkPlan.ok ? junkPlan.value.box : null });
  const spamLeft = imap.folders.get('Junk').msgs.map((m) => m.uid);
  check('Spam: a faixa vem da lista (UID STORE 1, UID EXPUNGE 1); a que chegou marcada no meio fica (remaining 1)', spam.ok && spam.value.kind === 'junk' && spam.value.deleted === 1 && spam.value.remaining === 1 && spam.value.done === false && spamLeft.join(',') === '2' && lines(imap, 'UID EXPUNGE', spamMark).join('|') === 'UID EXPUNGE 1', { res: spam.ok ? spam.value : describe(spam), spamLeft, expunge: lines(imap, 'UID EXPUNGE', spamMark) });
  const logs = logsOf(A, mark);
  check('log do esvaziar só com códigos e contagens (plano tipo=trash mensagens=5 uidplus=sim; apagadas=5 restantes=0 novas=2), sem caminho', logs.includes('esvaziar: plano tipo=trash mensagens=5 uidplus=sim') && logs.some((l) => /^esvaziar: tipo=trash apagadas=5 restantes=0 novas=2 blocos=1 em \d+ ms$/.test(l)) && logs.includes('esvaziar: canceled (uidvalidity)') && logs.includes('esvaziar: canceled (expect)') && !logs.some((l) => /esvaziar/.test(l) && /Trash|Junk|Velhas|Clientes|Lixo|Golpe/.test(l)), logs.filter((l) => /esvaziar/.test(l)));
  await call('forget', { account: A });
  imap.close();
}

async function emptyNoUidplusCase(cert) {
  console.log('== 55. esvaziar (1.7) sem UIDPLUS: EXPUNGE comum, que leva também a \\Deleted de fora do escopo (documentado)');
  const imap = createImapServer({ ...cert, caps: 'IMAP4rev1 IDLE MOVE', baseFolders: EMPTY_BASE });
  await imap.listen();
  for (let i = 1; i <= 5; i++) imap.add('Trash', { subject: `Lixo ${i}` });
  const A = 'borda-esvaziar-sem-uidplus';
  check('vigia online', await startAccount(A, accountConfig(cert, imap, null)), statesOf(A));
  const mark = events.length;
  const plan = await screen('emptyFolder', { account: A, folder: 'Trash', dryRun: true });
  check('plano: uidplus false, 5 mensagens, maior UID 5', plan.ok && plan.value.uidplus === false && plan.value.messages === 5 && plan.value.maxUid === 5, plan.ok ? plan.value : describe(plan));
  imap.add('Trash', { subject: 'Chegou depois' });
  imap.add('Trash', { subject: 'Ja apagada', flags: ['\\Deleted'] });
  const runMark = imap.log.length;
  const run = plan.ok ? await screen('emptyFolder', { account: A, folder: 'Trash', ...emptyScope(plan.value) }) : plan;
  const left = imap.folders.get('Trash').msgs.map((m) => m.uid);
  check('EXPUNGE comum (sem UID EXPUNGE): a 7, já \\Deleted, sai junto; a 6 fica (deleted 5, newer 1)', run.ok && run.value.deleted === 5 && run.value.remaining === 0 && run.value.newer === 1 && run.value.done === true && left.join(',') === '6' && lines(imap, 'EXPUNGE', runMark).length === 1 && lines(imap, 'UID EXPUNGE', runMark).length === 0 && lines(imap, 'UID STORE', runMark).join('|') === 'UID STORE 1:5 +FLAGS.SILENT (\\Deleted)', { res: run.ok ? run.value : describe(run), left });
  check('log diz uidplus=não', logsOf(A, mark).includes('esvaziar: plano tipo=trash mensagens=5 uidplus=não'), logsOf(A, mark).filter((l) => /esvaziar/.test(l)));
  await call('forget', { account: A });
  imap.close();
}

async function emptyBigCase(cert) {
  console.log('== 56. esvaziar (1.7) 30 000 mensagens: linhas curtas, fatias que voltam com o progresso, faixas dentro do escopo');
  const { nextEmptyChunk } = require(ENGINE_PATH);
  check('bloco adaptativo: dobra abaixo de 1 s, cai pela metade acima de 4 s, entre 250 e 20 000', typeof nextEmptyChunk === 'function' && nextEmptyChunk(2000, 500) === 4000 && nextEmptyChunk(2000, 2500) === 2000 && nextEmptyChunk(2000, 5000) === 1000 && nextEmptyChunk(16000, 100) === 20000 && nextEmptyChunk(20000, 100) === 20000 && nextEmptyChunk(300, 9000) === 250 && nextEmptyChunk(100, 2000) === 250, typeof nextEmptyChunk === 'function' ? [nextEmptyChunk(2000, 500), nextEmptyChunk(2000, 5000), nextEmptyChunk(16000, 100), nextEmptyChunk(300, 9000)] : 'sem nextEmptyChunk');
  const TOTAL = 30000;
  const prev = engine;
  const down = await call('shutdown', {}, 5000);
  engine = newEngine({ PALETTE_MAIL_EMPTY_CHUNK: '5000', PALETTE_MAIL_EMPTY_SLICE_MS: '1' });
  try {
    const imap = createImapServer({ ...cert, baseFolders: EMPTY_BASE, maxLine: 64 * 1024 });
    await imap.listen();
    for (let i = 1; i <= TOTAL; i++) imap.add('Trash', { subject: `Lixo ${i}`, seen: true });
    const A = 'borda-esvaziar-grande';
    check('motor com bloco de 5000 e fatia curta: vigia online', down.ok && prev !== engine && (await startAccount(A, accountConfig(cert, imap, null))), statesOf(A));
    const plan = await screen('emptyFolder', { account: A, folder: 'Trash', dryRun: true });
    check('plano: 30 000, maior UID 30 000', plan.ok && plan.value.messages === TOTAL && plan.value.maxUid === TOTAL, plan.ok ? plan.value : describe(plan));
    const runMark = imap.log.length;
    const rounds = [];
    for (let i = 0; plan.ok && i < 20; i++) {
      const r = await screen('emptyFolder', { account: A, folder: 'Trash', ...emptyScope(plan.value) });
      rounds.push(r.ok ? { deleted: r.value.deleted, remaining: r.value.remaining, done: r.value.done } : { error: describe(r) });
      if (!r.ok || r.value.done || !r.value.deleted) break;
    }
    const first = rounds[0] || {};
    const last = rounds[rounds.length - 1] || {};
    check('a 1ª fatia volta done:false com o progresso (5000 apagadas, 25 000 restantes); as seguintes terminam', first.done === false && first.deleted === 5000 && first.remaining === TOTAL - 5000 && last.done === true && last.remaining === 0 && rounds.length === 6 && rounds.reduce((n, r) => n + (r.deleted || 0), 0) === TOTAL, rounds);
    const cmdLines = imap.log.slice(runMark).filter((e) => e.cmd === 'UID STORE' || e.cmd === 'UID EXPUNGE');
    const ranges = cmdLines.map((e) => /^UID (?:STORE|EXPUNGE) (\d+)(?::(\d+))?/.exec(e.line)).filter(Boolean).map((m) => [Number(m[1]), Number(m[2] || m[1])]);
    check('toda linha de STORE/EXPUNGE abaixo de 100 bytes (nenhuma linha longa recusada) e toda faixa dentro de 1:30000', cmdLines.length === 12 && cmdLines.every((e) => e.len < 100) && ranges.length === 12 && ranges.every(([a, b]) => a >= 1 && b <= TOTAL && a <= b) && imap.cmds('LINHA-LONGA').length === 0, { linhas: cmdLines.length, maior: Math.max(0, ...cmdLines.map((e) => e.len)), ranges: ranges.slice(0, 4) });
    check('no fim a Lixeira está vazia no servidor', imap.folders.get('Trash').msgs.length === 0, imap.folders.get('Trash').msgs.length);
    await call('forget', { account: A });
    imap.close();
  } finally {
    await call('shutdown', {}, 5000);
    engine = newEngine();
  }
}

async function emptyRefusalsCase(cert) {
  console.log('== 57. esvaziar (1.7): só leitura, sem \\Deleted, NOPERM, [THROTTLED], queda no EXPUNGE, EXPUNGE que não apaga, Gmail e a fila da conta');
  // Só leitura e PERMANENTFLAGS sem \Deleted: o plano diz canDelete false e a execução recusa sem STORE
  const ro = createImapServer({ ...cert, baseFolders: EMPTY_BASE, selectReadOnly: true });
  await ro.listen();
  ro.add('Trash', { subject: 'Lixo ro' });
  ro.add('Trash', { subject: 'Lixo ro 2' });
  const A = 'borda-esvaziar-recusas';
  check('vigia online', await startAccount(A, accountConfig(cert, ro, null)), statesOf(A));
  let plan = await screen('emptyFolder', { account: A, folder: 'Trash', dryRun: true });
  let run = plan.ok ? await screen('emptyFolder', { account: A, folder: 'Trash', ...emptyScope(plan.value) }) : plan;
  check('[READ-ONLY] no SELECT: plano canDelete false; execução protocol ("só para leitura"), sem STORE', plan.ok && plan.value.canDelete === false && !run.ok && run.error.code === 'protocol' && run.error.message === 'O servidor abriu esta pasta só para leitura; não dá para apagar nela.' && ro.cmds('UID STORE').length === 0, { plan: plan.ok ? plan.value : describe(plan), run: describe(run) });
  ro.selectReadOnly = false;
  ro.permanentFlags = '(\\Seen \\Answered \\Flagged \\Draft)';
  await screen('list', { account: A, folder: 'INBOX', limit: 5 });
  plan = await screen('emptyFolder', { account: A, folder: 'Trash', dryRun: true });
  run = plan.ok ? await screen('emptyFolder', { account: A, folder: 'Trash', ...emptyScope(plan.value) }) : plan;
  check('PERMANENTFLAGS sem \\Deleted: plano canDelete false; execução unsupported ("não deixa apagar"), sem STORE', plan.ok && plan.value.canDelete === false && !run.ok && run.error.code === 'unsupported' && run.error.message === 'Este servidor não deixa apagar mensagens nesta pasta.' && ro.cmds('UID STORE').length === 0, { plan: plan.ok ? plan.value : describe(plan), run: describe(run) });
  await call('forget', { account: A });
  ro.close();

  // STORE recusado com [NOPERM]: "Sem permissão…" e nenhum EXPUNGE
  const noperm = createImapServer({ ...cert, baseFolders: EMPTY_BASE, storeReply: { re: /\\Deleted/, reply: 'NO [NOPERM] Permission denied' } });
  await noperm.listen();
  noperm.add('Trash', { subject: 'Lixo np' });
  const B = 'borda-esvaziar-noperm';
  check('vigia online (NOPERM)', await startAccount(B, accountConfig(cert, noperm, null)), statesOf(B));
  plan = await screen('emptyFolder', { account: B, folder: 'Trash', dryRun: true });
  run = plan.ok ? await screen('emptyFolder', { account: B, folder: 'Trash', ...emptyScope(plan.value) }) : plan;
  check('STORE com NO [NOPERM]: "Sem permissão para mexer nesta pasta." e nenhum EXPUNGE', !run.ok && run.error.message === 'Sem permissão para mexer nesta pasta.' && noperm.cmds('UID EXPUNGE').length === 0 && noperm.cmds('EXPUNGE').length === 0 && noperm.folders.get('Trash').msgs.length === 1, describe(run));
  await call('forget', { account: B });
  noperm.close();

  // [THROTTLED] uma vez: o mesmo bloco pela metade; o resto segue
  const thr = createImapServer({ ...cert, baseFolders: EMPTY_BASE, throttleStoreOnce: true });
  await thr.listen();
  for (let i = 1; i <= 6; i++) thr.add('Trash', { subject: `Lixo t${i}` });
  const C = 'borda-esvaziar-throttled';
  check('vigia online (THROTTLED)', await startAccount(C, accountConfig(cert, thr, null)), statesOf(C));
  plan = await screen('emptyFolder', { account: C, folder: 'Trash', dryRun: true });
  run = plan.ok ? await screen('emptyFolder', { account: C, folder: 'Trash', ...emptyScope(plan.value) }) : plan;
  const thrStores = lines(thr, 'UID STORE');
  check('[THROTTLED] no bloco 1:6: repete 1:3 e segue com 4:6 (deleted 6, done)', run.ok && run.value.deleted === 6 && run.value.done === true && thr.cmds('STORE-THROTTLED').map((e) => e.line).join() === '1:6' && thrStores.join('|') === 'UID STORE 1:6 +FLAGS.SILENT (\\Deleted)|UID STORE 1:3 +FLAGS.SILENT (\\Deleted)|UID STORE 4:6 +FLAGS.SILENT (\\Deleted)', { res: run.ok ? run.value : describe(run), thrStores });
  await call('forget', { account: C });
  thr.close();

  // Queda no UID EXPUNGE: offline; a 2ª chamada com o mesmo escopo termina, e a que chegou depois fica
  const drop = createImapServer({ ...cert, baseFolders: EMPTY_BASE, dropExpungeOnce: true });
  await drop.listen();
  for (let i = 1; i <= 3; i++) drop.add('Trash', { subject: `Lixo d${i}` });
  const D = 'borda-esvaziar-queda';
  check('vigia online (queda)', await startAccount(D, accountConfig(cert, drop, null)), statesOf(D));
  plan = await screen('emptyFolder', { account: D, folder: 'Trash', dryRun: true });
  run = plan.ok ? await screen('emptyFolder', { account: D, folder: 'Trash', ...emptyScope(plan.value) }) : plan;
  const marked = drop.folders.get('Trash').msgs.filter((m) => m.flags.has('\\Deleted')).length;
  check('queda no UID EXPUNGE: offline, nada apagado (as 3 ficaram marcadas)', !run.ok && run.error.code === 'offline' && drop.cmds('EXPUNGE-DERRUBADO').length === 1 && drop.folders.get('Trash').msgs.length === 3 && marked === 3, { res: describe(run), marked });
  drop.add('Trash', { subject: 'Chegou depois' });
  const again = plan.ok ? await screen('emptyFolder', { account: D, folder: 'Trash', ...emptyScope(plan.value) }) : plan;
  check('Continuar (mesmo escopo): as 3 saem, a que chegou depois fica (newer 1, done)', again.ok && again.value.deleted === 3 && again.value.remaining === 0 && again.value.newer === 1 && again.value.done === true && drop.folders.get('Trash').msgs.map((m) => m.uid).join() === '4', again.ok ? again.value : describe(again));
  await call('forget', { account: D });
  drop.close();

  // EXPUNGE que responde OK e não apaga: a conferência diz o que sobrou (nunca "esvaziada")
  const noop = createImapServer({ ...cert, baseFolders: EMPTY_BASE, expungeNoop: true });
  await noop.listen();
  noop.add('Junk', { subject: 'Golpe n1' });
  noop.add('Junk', { subject: 'Golpe n2' });
  const E = 'borda-esvaziar-expunge-noop';
  check('vigia online (EXPUNGE que não apaga)', await startAccount(E, accountConfig(cert, noop, null)), statesOf(E));
  plan = await screen('emptyFolder', { account: E, folder: 'Junk', dryRun: true });
  run = plan.ok ? await screen('emptyFolder', { account: E, folder: 'Junk', ...emptyScope(plan.value) }) : plan;
  check('EXPUNGE que não apaga: deleted 0, remaining 2, done false', run.ok && run.value.deleted === 0 && run.value.remaining === 2 && run.value.done === false, run.ok ? run.value : describe(run));
  await call('forget', { account: E });
  noop.close();

  // Gmail: [Gmail]/Trash e [Gmail]/Spam entram; [Gmail]/All Mail (\All) não
  const gm = createImapServer({
    ...cert,
    caps: `${CAPS} X-GM-EXT-1`,
    baseFolders: [['INBOX', null], ['[Gmail]', null, ['\\Noselect']], ['[Gmail]/Sent Mail', '\\Sent'], ['[Gmail]/Trash', '\\Trash'], ['[Gmail]/Spam', '\\Junk'], ['[Gmail]/All Mail', '\\All']],
  });
  await gm.listen();
  gm.add('[Gmail]/Trash', { subject: 'Lixo g1' });
  gm.add('[Gmail]/All Mail', { subject: 'Lixo g1' });
  const G = 'borda-esvaziar-gmail';
  check('vigia online (Gmail)', await startAccount(G, accountConfig(cert, gm, null)), statesOf(G));
  const gt = await screen('emptyFolder', { account: G, folder: '[Gmail]/Trash', dryRun: true });
  const gs = await screen('emptyFolder', { account: G, folder: '[Gmail]/Spam', dryRun: true });
  const ga = await screen('emptyFolder', { account: G, folder: '[Gmail]/All Mail', dryRun: true });
  const gr = gt.ok ? await screen('emptyFolder', { account: G, folder: '[Gmail]/Trash', ...emptyScope(gt.value) }) : gt;
  check('Gmail: [Gmail]/Trash (trash) e [Gmail]/Spam (junk) entram; [Gmail]/All Mail é invalid; a Lixeira esvazia e Todos fica', gt.ok && gt.value.kind === 'trash' && gs.ok && gs.value.kind === 'junk' && gs.value.messages === 0 && gs.value.maxUid === 0 && !ga.ok && ga.error.code === 'invalid' && gr.ok && gr.value.done === true && gm.folders.get('[Gmail]/Trash').msgs.length === 0 && gm.folders.get('[Gmail]/All Mail').msgs.length === 1, { gt: gt.ok ? gt.value : describe(gt), gs: gs.ok ? gs.value : describe(gs), ga: describe(ga), gr: gr.ok ? gr.value : describe(gr) });
  await call('forget', { account: G });
  gm.close();

  // A fila da conta: abrir uma mensagem no meio de um esvaziamento grande volta antes do fim da fatia seguinte (cada
  // fatia é uma operação da fila; o bloco lento do servidor faz o esvaziamento levar várias fatias)
  const prev = engine;
  const down = await call('shutdown', {}, 5000);
  engine = newEngine({ PALETTE_MAIL_EMPTY_SLICE_MS: '1200' });
  try {
    const TOTAL = 30000;
    const slow = createImapServer({ ...cert, baseFolders: EMPTY_BASE, storeDelayPerUid: 0.15 });
    await slow.listen();
    for (let i = 1; i <= TOTAL; i++) slow.add('Trash', { subject: `Lixo ${i}`, seen: true });
    const inbox = slow.add('INBOX', { subject: 'Entrada 57' });
    const Q = 'borda-esvaziar-fila';
    check('motor com fatia de 1,2 s: vigia online', down.ok && prev !== engine && (await startAccount(Q, accountConfig(cert, slow, null))), statesOf(Q));
    const qplan = await screen('emptyFolder', { account: Q, folder: 'Trash', dryRun: true });
    const t0 = Date.now();
    const ends = [];
    let opened = null;
    const loop = (async () => {
      for (let i = 0; qplan.ok && i < 30; i++) {
        const r = await screen('emptyFolder', { account: Q, folder: 'Trash', ...emptyScope(qplan.value) });
        ends.push({ ms: Date.now() - t0, deleted: r.ok ? r.value.deleted : null, error: r.ok ? null : describe(r) });
        if (!r.ok || r.value.done || !r.value.deleted) break;
      }
    })();
    // No meio da 1ª fatia (o 1º STORE já foi): a tela abre uma mensagem da Entrada
    await waitFor(() => slow.cmds('UID STORE').length >= 1, 10000, 20);
    const openStart = Date.now() - t0;
    opened = await screen('open', { account: Q, folder: 'INBOX', uid: inbox.uid, markSeen: false });
    const openMs = Date.now() - t0;
    await loop;
    const sizes = lines(slow, 'UID STORE').map((l) => /^UID STORE (\d+):(\d+)/.exec(l)).filter(Boolean).map((m) => Number(m[2]) - Number(m[1]) + 1);
    check('abrir no meio volta depois da fatia em curso e antes do fim da seguinte', opened.ok && ends.length >= 2 && openMs <= ends[0].ms + 1500 && openMs < ends[1].ms && ends[ends.length - 1].error === null, { openStart, openMs, ends, open: describe(opened) });
    check('os blocos crescem com o servidor rápido (2000 → 4000 → 8000) e param quando passam de 1 s', sizes.slice(0, 3).join() === '2000,4000,8000' && sizes.slice(3).every((n) => n <= 8000) && slow.folders.get('Trash').msgs.length === 0, { sizes, left: slow.folders.get('Trash').msgs.length });
    await call('forget', { account: Q });
    slow.close();
  } finally {
    await call('shutdown', {}, 5000);
    engine = newEngine();
  }
}

// ---------- 58–61. Mover com o mapa de UIDs (1.7): o "Desfazer" ----------
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
const subjectsOf = (srv, folder) => srv.folders.get(folder).msgs.map((m) => m.subject);
const moveLines = (srv, from = 0) => srv.log.slice(from).filter((e) => /^(UID )?(MOVE|COPY|EXPUNGE|STORE)$/.test(e.cmd)).map((e) => e.cmd);

async function moveMapCase(cert) {
  console.log('== 58. mover (1.7): com UIDPLUS devolve o mapa (só das pedidas) e a UIDVALIDITY do destino; o "Desfazer" volta pelo mapa; sem UIDPLUS, map null');
  const imap = createImapServer({ ...cert });
  await imap.listen();
  for (let i = 1; i <= 4; i++) imap.add('INBOX', { subject: `Mover-58 ${i}` });
  imap.add('Archive', { subject: 'Mover-58 antiga' });
  const A = 'borda-mover-mapa';
  check('vigia online', await startAccount(A, accountConfig(cert, imap, null)), statesOf(A));
  const mark = events.length;
  let res = await screen('move', { account: A, folder: 'INBOX', uids: [3, 1, 2], to: 'archive' });
  const v = res.ok ? res.value : null;
  check('3 para o Arquivo: { to, uidValidity: "7", map: [[1,2],[2,3],[3,4]] } (ordem da origem, destino com as UIDs novas)', !!v && v.to === 'Archive' && v.uidValidity === '7' && JSON.stringify(v.map) === '[[1,2],[2,3],[3,4]]' && JSON.stringify(Object.keys(v).sort()) === '["box","map","to","uidValidity"]' && /^[0-9a-f]{16}$/.test(v.box), res.ok ? v : describe(res));
  // O "Desfazer": do destino, com as UIDs do mapa, de volta à pasta de origem, com a UIDVALIDITY que o mover devolveu
  res = v && Array.isArray(v.map) ? await screen('move', { account: A, folder: v.to, uids: v.map.map((pair) => pair[1]), to: { folder: 'INBOX' }, uidValidity: v.uidValidity, box: v.box }) : res;
  const back = res.ok ? res.value : null;
  check('Desfazer: de volta à Entrada com UIDs novas (5, 6, 7) e o mapa da volta', !!back && back.to === 'INBOX' && back.uidValidity === '7' && JSON.stringify(back.map) === '[[2,5],[3,6],[4,7]]' && subjectsOf(imap, 'INBOX').join('|') === 'Mover-58 4|Mover-58 1|Mover-58 2|Mover-58 3' && subjectsOf(imap, 'Archive').join('|') === 'Mover-58 antiga', { back: back || describe(res), inbox: subjectsOf(imap, 'INBOX') });
  // UID que não existe mais: só as que estão lá entram no mapa; nenhuma = [] (UIDPLUS, nada saiu) sem UIDVALIDITY
  res = await screen('move', { account: A, folder: 'INBOX', uids: [5, 99], to: 'archive' });
  check('uma das UIDs não existe mais: o mapa só tem a que saiu', res.ok && JSON.stringify(res.value.map) === '[[5,5]]' && res.value.uidValidity === '7', res.ok ? res.value : describe(res));
  res = await screen('move', { account: A, folder: 'INBOX', uids: [5, 99], to: 'archive' });
  check('nenhuma existe mais: map [] e uidValidity null (o servidor tem UIDPLUS e nada saiu)', res.ok && Array.isArray(res.value.map) && res.value.map.length === 0 && res.value.uidValidity === null, res.ok ? res.value : describe(res));
  check('log sem assunto', !logsOf(A, mark).some((l) => /Mover-58/.test(l)), logsOf(A, mark));
  await call('forget', { account: A });
  imap.close();

  // Servidor que junta ao COPYUID um par que ninguém pediu (999 → 1000): fica de fora do mapa
  const forge = createImapServer({ ...cert, copyUidForge: true });
  await forge.listen();
  forge.add('INBOX', { subject: 'Mover-58 forjada' });
  const F = 'borda-mover-forjado';
  check('vigia online (COPYUID com par a mais)', await startAccount(F, accountConfig(cert, forge, null)), statesOf(F));
  res = await screen('move', { account: F, folder: 'INBOX', uids: [1], to: 'archive' });
  check('COPYUID com uma UID que não foi pedida: o mapa só tem a pedida', res.ok && JSON.stringify(res.value.map) === '[[1,1]]', res.ok ? res.value : describe(res));
  await call('forget', { account: F });
  forge.close();

  // Sem UIDPLUS (nem COPYUID): map null e uidValidity null — a tela não oferece o "Desfazer"
  const plain = createImapServer({ ...cert, caps: 'IMAP4rev1 IDLE MOVE' });
  await plain.listen();
  plain.add('INBOX', { subject: 'Mover-58 sem uidplus' });
  const B = 'borda-mover-sem-uidplus';
  check('vigia online (sem UIDPLUS)', await startAccount(B, accountConfig(cert, plain, null)), statesOf(B));
  res = await screen('move', { account: B, folder: 'INBOX', uids: [1], to: 'archive' });
  check('sem UIDPLUS: { to, uidValidity: null, map: null } e a mensagem foi', res.ok && res.value.to === 'Archive' && res.value.map === null && res.value.uidValidity === null && subjectsOf(plain, 'Archive').length === 1, res.ok ? res.value : describe(res));
  await call('forget', { account: B });
  plain.close();
}

async function moveStaleCase(cert) {
  console.log('== 59. mover (1.7) com uidValidity: a de agora = move; diferente = stale sem UID MOVE no fio; tipos errados = invalid');
  const imap = createImapServer({ ...cert });
  await imap.listen();
  for (let i = 1; i <= 2; i++) imap.add('INBOX', { subject: `Mover-59 ${i}` });
  const A = 'borda-mover-stale';
  check('vigia online', await startAccount(A, accountConfig(cert, imap, null)), statesOf(A));
  let res = await screen('move', { account: A, folder: 'INBOX', uids: [1, 2], to: 'archive' });
  const v = res.ok ? res.value : null;
  check('mover: o mapa e a UIDVALIDITY', !!v && Array.isArray(v.map) && v.map.length === 2 && v.uidValidity === '7', v || describe(res));
  // O Arquivo foi recriado (UIDVALIDITY nova): a Entrada abre antes, para o Arquivo ser selecionado de novo (o SELECT é
  // que traz a UIDVALIDITY)
  imap.uidValidity = 8;
  await screen('list', { account: A, folder: 'INBOX', limit: 10 });
  let from = imap.log.length;
  res = await screen('move', { account: A, folder: 'Archive', uids: [1, 2], to: { folder: 'INBOX' }, uidValidity: '7', box: v && v.box });
  check('UIDVALIDITY diferente: stale ("Não dá mais para desfazer: a pasta mudou no servidor."), nenhum MOVE/COPY/STORE/EXPUNGE no fio, as duas ficam', !res.ok && res.error.code === 'stale' && res.error.message === 'Não dá mais para desfazer: a pasta mudou no servidor.' && moveLines(imap, from).length === 0 && subjectsOf(imap, 'Archive').length === 2, { res: describe(res), cmds: moveLines(imap, from) });
  from = imap.log.length;
  const bad = [
    await screen('move', { account: A, folder: 'Archive', uids: [1], to: { folder: 'INBOX' }, uidValidity: 8, box: v && v.box }),
    await screen('move', { account: A, folder: 'Archive', uids: [1], to: { folder: 'INBOX' }, uidValidity: '8a', box: v && v.box }),
    await screen('move', { account: A, folder: 'Archive', uids: [1], to: { folder: 'INBOX' }, uidValidity: '1'.repeat(21), box: v && v.box }),
    await screen('move', { account: A, folder: 'Archive', uids: [1], to: { folder: 'INBOX' }, uidValidity: '', box: v && v.box }),
  ];
  check('uidValidity número, com letra, com 21 dígitos ou vazia: invalid e nada no fio', bad.every((r) => !r.ok && r.error.code === 'invalid') && moveLines(imap, from).length === 0, bad.map(describe));
  res = await screen('move', { account: A, folder: 'Archive', uids: [1, 2], to: { folder: 'INBOX' }, uidValidity: '8', box: v && v.box });
  check('com a UIDVALIDITY de agora: volta', res.ok && res.value.to === 'INBOX' && Array.isArray(res.value.map) && res.value.map.length === 2 && subjectsOf(imap, 'INBOX').length === 2 && subjectsOf(imap, 'Archive').length === 0, res.ok ? res.value : describe(res));
  res = await screen('move', { account: A, folder: 'INBOX', uids: [3, 4], to: 'archive', uidValidity: null });
  check('uidValidity null = sem conferência (como antes)', res.ok && Array.isArray(res.value.map) && res.value.map.length === 2, res.ok ? res.value : describe(res));
  await call('forget', { account: A });
  imap.close();
}

async function moveManyCase(cert) {
  console.log('== 60. mover (1.7): 500 UIDs num comando só, com o mapa inteiro; 501 recusadas antes do servidor');
  const imap = createImapServer({ ...cert });
  await imap.listen();
  for (let i = 1; i <= 501; i++) imap.add('INBOX', { subject: `Mover-60 ${i}`, seen: true });
  const A = 'borda-mover-500';
  check('vigia online', await startAccount(A, accountConfig(cert, imap, null)), statesOf(A));
  let from = imap.log.length;
  let res = await screen('move', { account: A, folder: 'INBOX', uids: range(1, 501), to: 'archive' });
  check('501 UIDs: invalid sem comando no servidor', !res.ok && res.error.code === 'invalid' && moveLines(imap, from).length === 0, describe(res));
  from = imap.log.length;
  res = await screen('move', { account: A, folder: 'INBOX', uids: range(1, 500), to: 'archive' });
  const pairs = res.ok && Array.isArray(res.value.map) ? res.value.map : [];
  check('500 UIDs: um UID MOVE só e o mapa com os 500 pares (1→1 … 500→500)', res.ok && moveLines(imap, from).join() === 'UID MOVE' && pairs.length === 500 && pairs.every(([a, b], i) => a === i + 1 && b === i + 1) && imap.folders.get('INBOX').msgs.length === 1, { res: res.ok ? { to: res.value.to, n: pairs.length } : describe(res), cmds: moveLines(imap, from) });
  await call('forget', { account: A });
  imap.close();
}

async function moveGmailAllCase(cert) {
  console.log('== 61. mover (1.7) no Gmail (X-GM-EXT-1): saindo de "Todos os e-mails" (\\All) vai por UID COPY, sem MOVE nem EXPUNGE nela; de outra pasta, UID MOVE; sem X-GM-EXT-1, \\All é pasta como as outras');
  const GMAIL = [['INBOX', null], ['[Gmail]', null, ['\\Noselect']], ['[Gmail]/Sent Mail', '\\Sent'], ['[Gmail]/Trash', '\\Trash'], ['[Gmail]/Spam', '\\Junk'], ['[Gmail]/All Mail', '\\All']];
  const gm = createImapServer({ ...cert, caps: `${CAPS} X-GM-EXT-1`, baseFolders: GMAIL, extraFolders: ['Clientes'] });
  await gm.listen();
  for (let i = 1; i <= 3; i++) gm.add('[Gmail]/All Mail', { subject: `Gmail-61 ${i}` });
  gm.add('INBOX', { subject: 'Gmail-61 entrada' });
  const G = 'borda-mover-gmail';
  check('vigia online (Gmail)', await startAccount(G, accountConfig(cert, gm, null)), statesOf(G));
  let from = gm.log.length;
  let res = await screen('move', { account: G, folder: '[Gmail]/All Mail', uids: [1], to: 'trash' });
  check('Todos → Lixeira: UID COPY (no Gmail, copiar para a Lixeira = mandar para ela), nenhum MOVE, STORE nem EXPUNGE; o mapa vem do COPYUID', res.ok && res.value.to === '[Gmail]/Trash' && JSON.stringify(res.value.map) === '[[1,1]]' && moveLines(gm, from).join() === 'UID COPY' && subjectsOf(gm, '[Gmail]/All Mail').length === 3, { res: res.ok ? res.value : describe(res), cmds: moveLines(gm, from) });
  from = gm.log.length;
  res = await screen('move', { account: G, folder: '[Gmail]/All Mail', uids: [2], to: { folder: 'Clientes' } });
  check('Todos → marcador comum: UID COPY (põe o marcador; a mensagem fica em Todos)', res.ok && res.value.to === 'Clientes' && moveLines(gm, from).join() === 'UID COPY' && subjectsOf(gm, 'Clientes').join() === 'Gmail-61 2', { res: res.ok ? res.value : describe(res), cmds: moveLines(gm, from) });
  // Arquivar da Entrada (sem \Archive: vai para Todos) continua UID MOVE; o "Desfazer" (Todos → Entrada) vai por COPY
  from = gm.log.length;
  res = await screen('move', { account: G, folder: 'INBOX', uids: [1], to: 'archive' });
  const arch = res.ok ? res.value : null;
  check('Entrada → arquivar (Todos): UID MOVE, como na 1.6.0', !!arch && arch.to === '[Gmail]/All Mail' && moveLines(gm, from).join() === 'UID MOVE' && Array.isArray(arch.map) && arch.map.length === 1, { res: arch || describe(res), cmds: moveLines(gm, from) });
  from = gm.log.length;
  res = arch ? await screen('move', { account: G, folder: arch.to, uids: [Array.isArray(arch.map) && arch.map[0] ? arch.map[0][1] : 1], to: { folder: 'INBOX' }, ...(arch.uidValidity ? { uidValidity: arch.uidValidity, box: arch.box } : {}) }) : res;
  check('Desfazer do arquivar (Todos → Entrada): UID COPY (devolve o marcador da Entrada), sem EXPUNGE em Todos', res.ok && res.value.to === 'INBOX' && moveLines(gm, from).join() === 'UID COPY' && subjectsOf(gm, 'INBOX').includes('Gmail-61 entrada') && subjectsOf(gm, '[Gmail]/All Mail').includes('Gmail-61 entrada'), { res: res.ok ? res.value : describe(res), cmds: moveLines(gm, from) });
  from = gm.log.length;
  res = await screen('move', { account: G, folder: 'Clientes', uids: [1], to: 'trash' });
  check('de um marcador comum para a Lixeira: UID MOVE', res.ok && moveLines(gm, from).join() === 'UID MOVE', { res: describe(res), cmds: moveLines(gm, from) });
  await call('forget', { account: G });
  gm.close();

  // Dovecot com uma pasta virtual \All e sem X-GM-EXT-1: sair dela é MOVE (a regra é do Gmail)
  const dv = createImapServer({ ...cert, baseFolders: [['INBOX', null], ['Trash', '\\Trash'], ['Todas', '\\All']] });
  await dv.listen();
  dv.add('Todas', { subject: 'Gmail-61 dovecot' });
  const D = 'borda-mover-all-sem-gmail';
  check('vigia online (\\All sem X-GM-EXT-1)', await startAccount(D, accountConfig(cert, dv, null)), statesOf(D));
  from = dv.log.length;
  res = await screen('move', { account: D, folder: 'Todas', uids: [1], to: 'trash' });
  check('sem X-GM-EXT-1: sair da \\All é UID MOVE', res.ok && moveLines(dv, from).join() === 'UID MOVE' && subjectsOf(dv, 'Todas').length === 0, { res: describe(res), cmds: moveLines(dv, from) });
  await call('forget', { account: D });
  dv.close();
}

// ---------- 62–66. A caixa (box), o apagar de vez com UIDVALIDITY e a contagem da fatia que caiu (revisão W2, 1.7) ----------
// A fórmula da caixa, copiada (o main tem a mesma em service.js, boxOf): sha256 de "host em minúsculas|porta|usuário"
const boxFor = (cfg) => crypto.createHash('sha256').update(`${String(cfg.imap.host).trim().toLowerCase()}|${Number(cfg.imap.port)}|${String(cfg.imap.user || cfg.email).trim()}`).digest('hex').slice(0, 16);
async function reconfigure(id, cfg) {
  const mark = events.length;
  const r = await call('configure', { account: id, config: cfg, secret: { password: 'senha-de-teste' } });
  const online = await waitFor(() => eventsOf(id, 'state', mark).find((e) => e.data.state === 'online'), 15000);
  return r.ok && !!online;
}
const sinceCmds = (srv, from, re) => srv.log.slice(from).filter((e) => re.test(e.cmd)).map((e) => `${e.cmd} ${e.line}`);

async function emptyBoxCase(cert) {
  console.log('== 62. esvaziar (1.7, motor-1/seg-1): o plano feito na caixa A não apaga a Lixeira da caixa B (mesma UIDVALIDITY): canceled sem comando; a caixa vem na lista, na busca, na mensagem e no mover');
  const a = createImapServer({ ...cert, baseFolders: EMPTY_BASE });
  const b = createImapServer({ ...cert, baseFolders: EMPTY_BASE });
  await a.listen();
  await b.listen();
  for (let i = 1; i <= 3; i++) a.add('Trash', { subject: `Caixa-62 A ${i}` });
  a.add('INBOX', { subject: 'Caixa-62 entrada' });
  for (let i = 1; i <= 5; i++) b.add('Trash', { subject: `Caixa-62 B ${i}` });
  const X = 'borda-caixa-esvaziar';
  const cfgA = accountConfig(cert, a, null);
  const cfgB = accountConfig(cert, b, null);
  check('vigia online em A', await startAccount(X, cfgA), statesOf(X));
  const mark = events.length;
  const plan = await screen('emptyFolder', { account: X, folder: 'Trash', dryRun: true });
  const pv = plan.ok ? plan.value : null;
  check('plano em A: 3, maior UID 3, UIDVALIDITY 7 e a caixa = sha256(host|porta|usuário) em 16 hex', !!pv && pv.messages === 3 && pv.maxUid === 3 && pv.uidValidity === '7' && pv.box === boxFor(cfgA), { pv: pv || describe(plan), want: boxFor(cfgA) });
  const list = await screen('list', { account: X, folder: 'INBOX', limit: 10 });
  const found = await screen('search', { account: X, folder: 'INBOX', query: 'Caixa-62', limit: 10 });
  const opened = await screen('open', { account: X, folder: 'INBOX', uid: 1, markSeen: false });
  check('a mesma caixa na lista, na busca e na mensagem aberta', !!pv && list.ok && list.value.box === pv.box && found.ok && found.value.box === pv.box && opened.ok && opened.value.box === pv.box, { list: list.ok ? list.value.box : describe(list), found: found.ok ? found.value.box : describe(found), opened: opened.ok ? opened.value.box : describe(opened) });
  // Fatia sem caixa ou com caixa malformada: invalid, sem STORE em A
  const storesA = a.cmds('UID STORE').length;
  const bad = [
    await screen('emptyFolder', { account: X, folder: 'Trash', expect: 3, maxUid: 3, uidValidity: '7' }),
    await screen('emptyFolder', { account: X, folder: 'Trash', expect: 3, maxUid: 3, uidValidity: '7', box: boxFor(cfgA).toUpperCase() }),
    await screen('emptyFolder', { account: X, folder: 'Trash', expect: 3, maxUid: 3, uidValidity: '7', box: boxFor(cfgA).slice(1) }),
    await screen('emptyFolder', { account: X, folder: 'Trash', expect: 3, maxUid: 3, uidValidity: '7', box: 1234567890123456 }),
  ];
  check('fatia sem caixa, com maiúsculas, com 15 caracteres ou número: invalid, nenhum STORE', bad.every((r) => !r.ok && r.error.code === 'invalid') && a.cmds('UID STORE').length === storesA, bad.map(describe));
  // A conta é editada para outro servidor (B): a tela ainda tem o plano de A
  check('reconfigurada para B e online', await reconfigure(X, cfgB), statesOf(X, mark));
  const fromB = b.log.length;
  const run = pv ? await screen('emptyFolder', { account: X, folder: 'Trash', ...emptyScope(pv) }) : plan;
  // O vigia de B (SELECT da Entrada, IDLE, LIST) pode estar no meio: conta só o que mexeria na Lixeira
  const cmdsB = sinceCmds(b, fromB, /^(UID )?(STORE|EXPUNGE|MOVE|COPY)$|^(SELECT|EXAMINE)$/).filter((l) => !/^(SELECT|EXAMINE) /.test(l) || /Trash/.test(l));
  check('a fatia de A com a conta em B: canceled "A conta mudou desde a confirmação.", nenhum SELECT da Lixeira, STORE nem EXPUNGE em B; as 5 de B ficam', !run.ok && run.error.code === 'canceled' && run.error.message === 'A conta mudou desde a confirmação.' && cmdsB.length === 0 && b.folders.get('Trash').msgs.length === 5, { run: describe(run), cmdsB, leftB: b.folders.get('Trash').msgs.length });
  const planB = await screen('emptyFolder', { account: X, folder: 'Trash', dryRun: true });
  check('o plano em B tem outra caixa (a porta é outra)', planB.ok && !!pv && planB.value.box === boxFor(cfgB) && planB.value.box !== pv.box, planB.ok ? planB.value : describe(planB));
  // De volta a A, com o motor recriado (como o main recria o utilityProcess que caiu): a caixa é a mesma e o plano vale
  await call('forget', { account: X });
  const down = await call('shutdown', {}, 5000);
  engine = newEngine();
  check('motor recriado e a conta de volta em A', down.ok && (await startAccount(X, cfgA)), statesOf(X));
  const again = pv ? await screen('emptyFolder', { account: X, folder: 'Trash', ...emptyScope(pv) }) : plan;
  check('com o motor novo, o plano de A vale: deleted 3, done', again.ok && again.value.deleted === 3 && again.value.done === true && a.folders.get('Trash').msgs.length === 0, again.ok ? again.value : describe(again));
  const logs = logsOf(X, mark);
  check('log: "esvaziar: canceled (caixa)", sem assunto nem caixa', logs.includes('esvaziar: canceled (caixa)') && !logs.some((l) => /Caixa-62|Trash/.test(l) || l.includes(boxFor(cfgA))), logs.filter((l) => /esvaziar|caixa/.test(l)));
  await call('forget', { account: X });
  a.close();
  b.close();
}

async function undoBoxCase(cert) {
  console.log('== 63. Desfazer (1.7, motor-1): o mapa da caixa A com a conta já em B = stale sem SELECT do Arquivo nem MOVE em B; de volta a A, desfaz');
  const a = createImapServer({ ...cert });
  const b = createImapServer({ ...cert });
  await a.listen();
  await b.listen();
  a.add('INBOX', { subject: 'Desfazer-63 A' });
  b.add('Archive', { subject: 'Desfazer-63 B' });
  const X = 'borda-caixa-desfazer';
  const cfgA = accountConfig(cert, a, null);
  const cfgB = accountConfig(cert, b, null);
  check('vigia online em A', await startAccount(X, cfgA), statesOf(X));
  const mark = events.length;
  const mv = await screen('move', { account: X, folder: 'INBOX', uids: [1], to: 'archive' });
  const v = mv.ok ? mv.value : null;
  check('mover em A: mapa [[1,1]], UIDVALIDITY 7 e a caixa de A', !!v && JSON.stringify(v.map) === '[[1,1]]' && v.uidValidity === '7' && v.box === boxFor(cfgA), v || describe(mv));
  let from = a.log.length;
  const noBox = await screen('move', { account: X, folder: 'Archive', uids: [1], to: { folder: 'INBOX' }, uidValidity: '7' });
  const badBox = await screen('move', { account: X, folder: 'Archive', uids: [1], to: { folder: 'INBOX' }, uidValidity: '7', box: 'g'.repeat(16) });
  check('uidValidity sem caixa, ou caixa malformada: invalid e nada no fio', !noBox.ok && noBox.error.code === 'invalid' && !badBox.ok && badBox.error.code === 'invalid' && moveLines(a, from).length === 0, { noBox: describe(noBox), badBox: describe(badBox) });
  check('reconfigurada para B e online', await reconfigure(X, cfgB), statesOf(X, mark));
  from = b.log.length;
  const undo = v ? await screen('move', { account: X, folder: v.to, uids: v.map.map((pair) => pair[1]), to: { folder: 'INBOX' }, uidValidity: v.uidValidity, box: v.box }) : mv;
  const cmdsB = sinceCmds(b, from, /^(UID )?(STORE|EXPUNGE|MOVE|COPY)$|^(SELECT|EXAMINE)$/).filter((l) => !/^(SELECT|EXAMINE) /.test(l) || /Archive/.test(l));
  check('o Desfazer de A com a conta em B: stale ("…a conta mudou de servidor ou de usuário."), nenhum SELECT do Arquivo, MOVE nem COPY em B; a de B fica no Arquivo', !undo.ok && undo.error.code === 'stale' && undo.error.message === 'Não dá mais para desfazer: a conta mudou de servidor ou de usuário.' && cmdsB.length === 0 && subjectsOf(b, 'Archive').join() === 'Desfazer-63 B' && subjectsOf(b, 'INBOX').length === 0, { undo: describe(undo), cmdsB });
  check('de volta a A e online', await reconfigure(X, cfgA), statesOf(X, mark));
  const back = v ? await screen('move', { account: X, folder: v.to, uids: v.map.map((pair) => pair[1]), to: { folder: 'INBOX' }, uidValidity: v.uidValidity, box: v.box }) : mv;
  check('com a conta de volta em A, o mesmo Desfazer volta a mensagem à Entrada', back.ok && back.value.to === 'INBOX' && subjectsOf(a, 'INBOX').join() === 'Desfazer-63 A' && subjectsOf(a, 'Archive').length === 0, back.ok ? back.value : describe(back));
  const logs = logsOf(X, mark);
  check('log: "mover: stale (caixa)", sem assunto', logs.includes('mover: stale (caixa)') && !logs.some((l) => /Desfazer-63/.test(l)), logs.filter((l) => /mover/.test(l)));
  await call('forget', { account: X });
  a.close();
  b.close();
}

async function undoDuringEmptyCase(cert) {
  console.log('== 64. Desfazer (Lixeira → Entrada) pedido no meio de uma fatia do esvaziar (bloco 1): a soma dos deleted = N − 1 e a mensagem volta');
  const down = await call('shutdown', {}, 5000);
  engine = newEngine({ PALETTE_MAIL_EMPTY_CHUNK: '1', PALETTE_MAIL_EMPTY_SLICE_MS: '1' });
  try {
    const imap = createImapServer({ ...cert, baseFolders: EMPTY_BASE });
    await imap.listen();
    for (let i = 1; i <= 6; i++) imap.add('Trash', { subject: `Lixo-64 ${i}` });
    const A = 'borda-desfazer-no-esvaziar';
    check('motor com bloco 1 e fatia curta: vigia online', down.ok && (await startAccount(A, accountConfig(cert, imap, null))), statesOf(A));
    const plan = await screen('emptyFolder', { account: A, folder: 'Trash', dryRun: true });
    check('plano: 6, maior UID 6', plan.ok && plan.value.messages === 6 && plan.value.maxUid === 6, plan.ok ? plan.value : describe(plan));
    let undoP = null;
    // No 1º STORE da Lixeira o usuário aperta ⌘Z: a UID 6 (a última do escopo) volta para a Entrada
    imap.onStore = (srv, folder) => {
      if (folder !== 'Trash' || undoP) return;
      undoP = screen('move', { account: A, folder: 'Trash', uids: [6], to: { folder: 'INBOX' }, uidValidity: '7', box: plan.value.box });
    };
    const rounds = [];
    for (let i = 0; plan.ok && i < 20; i++) {
      const r = await screen('emptyFolder', { account: A, folder: 'Trash', ...emptyScope(plan.value) });
      rounds.push(r.ok ? { deleted: r.value.deleted, remaining: r.value.remaining, done: r.value.done } : { error: describe(r) });
      if (!r.ok || r.value.done || !r.value.deleted) break;
    }
    imap.onStore = null;
    const undo = undoP ? await undoP : { ok: false, error: { code: 'none', message: 'não pedido' } };
    const total = rounds.reduce((n, r) => n + (r.deleted || 0), 0);
    check('o Desfazer voltou a UID 6 para a Entrada, a soma dos deleted é 5 (N − 1) e a Lixeira ficou vazia', undo.ok && subjectsOf(imap, 'INBOX').join() === 'Lixo-64 6' && total === 5 && imap.folders.get('Trash').msgs.length === 0 && rounds.every((r) => !r.error), { total, rounds, undo: undo.ok ? undo.value : describe(undo) });
    await call('forget', { account: A });
    imap.close();
  } finally {
    await call('shutdown', {}, 5000);
    engine = newEngine();
  }
}

async function deleteForeverStaleCase(cert) {
  console.log('== 65. apagar de vez (1.7, seg-2) com a UIDVALIDITY e a caixa da lista: Lixeira recriada = stale sem STORE nem EXPUNGE, as novas ficam');
  const imap = createImapServer({ ...cert, baseFolders: EMPTY_BASE });
  await imap.listen();
  for (let i = 1; i <= 4; i++) imap.add('Trash', { subject: `Velha-65 ${i}` });
  const A = 'borda-apagar-de-vez';
  const cfg = accountConfig(cert, imap, null);
  check('vigia online', await startAccount(A, cfg), statesOf(A));
  const mark = events.length;
  const l = await screen('list', { account: A, folder: 'Trash', limit: 50 });
  const lv = l.ok ? l.value : null;
  const uids = lv ? lv.messages.map((m) => m.uid) : [];
  check('lista da Lixeira: 4, UIDVALIDITY 7 e a caixa', !!lv && uids.length === 4 && lv.uidValidity === '7' && lv.box === boxFor(cfg), lv ? { uidValidity: lv.uidValidity, box: lv.box, uids } : describe(l));
  // A Lixeira é recriada por outro programa: UIDVALIDITY 8 e as UIDs recomeçam (1 e 2 são outras mensagens)
  imap.uidValidity = 8;
  const t = imap.folders.get('Trash');
  t.msgs = [];
  t.uidNext = 1;
  for (let i = 1; i <= 2; i++) imap.add('Trash', { subject: `Nova-65 ${i}` });
  await screen('list', { account: A, folder: 'INBOX', limit: 5 });
  let from = imap.log.length;
  const stale = await screen('deleteForever', { account: A, folder: 'Trash', uids, uidValidity: lv ? lv.uidValidity : '7', box: lv ? lv.box : null });
  let wire = sinceCmds(imap, from, /^(UID )?(STORE|EXPUNGE)$/);
  check('UIDVALIDITY da lista (7) ≠ a de agora (8): stale "A pasta mudou no servidor…", nenhum STORE nem EXPUNGE; as 2 novas ficam', !stale.ok && stale.error.code === 'stale' && /^A pasta mudou no servidor/.test(stale.error.message) && wire.length === 0 && subjectsOf(imap, 'Trash').join('|') === 'Nova-65 1|Nova-65 2', { res: describe(stale), wire, left: subjectsOf(imap, 'Trash') });
  from = imap.log.length;
  const otherBox = await screen('deleteForever', { account: A, folder: 'Trash', uids: [1], uidValidity: '8', box: 'f'.repeat(16) });
  const bad = [
    await screen('deleteForever', { account: A, folder: 'Trash', uids: [1], uidValidity: '8' }),
    await screen('deleteForever', { account: A, folder: 'Trash', uids: [1], uidValidity: '8', box: 'F'.repeat(16) }),
    await screen('deleteForever', { account: A, folder: 'Trash', uids: [1], uidValidity: 8, box: lv ? lv.box : null }),
  ];
  wire = sinceCmds(imap, from, /^(UID )?(STORE|EXPUNGE)$|^SELECT$/);
  check('caixa de outra conta: stale; uidValidity sem caixa, caixa malformada ou uidValidity número: invalid; nada no fio', !otherBox.ok && otherBox.error.code === 'stale' && bad.every((r) => !r.ok && r.error.code === 'invalid') && wire.length === 0 && subjectsOf(imap, 'Trash').length === 2, { otherBox: describe(otherBox), bad: bad.map(describe), wire });
  const good = await screen('deleteForever', { account: A, folder: 'Trash', uids: [1], uidValidity: '8', box: lv ? lv.box : null });
  check('com a UIDVALIDITY e a caixa de agora: apaga a 1', good.ok && subjectsOf(imap, 'Trash').join() === 'Nova-65 2', good.ok ? 'ok' : describe(good));
  const plain = await screen('deleteForever', { account: A, folder: 'Trash', uids: [2] });
  check('sem os dois: apaga como na 1.6.0', plain.ok && imap.folders.get('Trash').msgs.length === 0, plain.ok ? 'ok' : describe(plain));
  const logs = logsOf(A, mark);
  check('log: "apagar de vez: stale (uidvalidity)" e "(caixa)", sem assunto', logs.includes('apagar de vez: stale (uidvalidity)') && logs.includes('apagar de vez: stale (caixa)') && !logs.some((l2) => /Velha-65|Nova-65|Trash/.test(l2)), logs.filter((l2) => /apagar/.test(l2)));
  await call('forget', { account: A });
  imap.close();
}

async function emptyMidFailCase(cert) {
  console.log('== 66. esvaziar (1.7, tela-2): a fatia cai no 2º bloco = offline com detail.deleted (o 1º bloco, 2); o Continuar tira as outras 4');
  const down = await call('shutdown', {}, 5000);
  engine = newEngine({ PALETTE_MAIL_EMPTY_CHUNK: '2' });
  try {
    const imap = createImapServer({ ...cert, baseFolders: EMPTY_BASE });
    await imap.listen();
    for (let i = 1; i <= 6; i++) imap.add('Trash', { subject: `Lixo-66 ${i}` });
    const A = 'borda-esvaziar-queda';
    check('motor com bloco 2: vigia online', down.ok && (await startAccount(A, accountConfig(cert, imap, null))), statesOf(A));
    const mark = events.length;
    const plan = await screen('emptyFolder', { account: A, folder: 'Trash', dryRun: true });
    check('plano: 6, maior UID 6', plan.ok && plan.value.messages === 6 && plan.value.maxUid === 6, plan.ok ? plan.value : describe(plan));
    // No 2º STORE da Lixeira (o bloco 3:4) a rede cai: o 1º bloco (1:2) já saiu
    let stores = 0;
    imap.onStore = (srv, folder) => {
      if (folder !== 'Trash' || ++stores !== 2) return;
      srv.onStore = null;
      srv.log.push({ at: Date.now(), conn: 0, cmd: 'STORE-DERRUBADO', line: '' });
      for (const c of srv.conns) c.sock.destroy();
    };
    const run = plan.ok ? await screen('emptyFolder', { account: A, folder: 'Trash', ...emptyScope(plan.value) }) : plan;
    imap.onStore = null;
    check('a fatia que caiu: offline com detail.deleted = 2 (o bloco 1:2), e as 4 do escopo continuam na Lixeira', !run.ok && run.error.code === 'offline' && run.error.detail && run.error.detail.deleted === 2 && imap.cmds('STORE-DERRUBADO').length === 1 && imap.folders.get('Trash').msgs.length === 4, { res: describe(run), detail: run.ok ? null : run.error.detail, left: imap.folders.get('Trash').msgs.length });
    await waitFor(() => eventsOf(A, 'state', mark).some((e) => e.data.state === 'online'), 15000);
    let rest = 0;
    let last = null;
    for (let i = 0; plan.ok && i < 10; i++) {
      last = await screen('emptyFolder', { account: A, folder: 'Trash', ...emptyScope(plan.value) });
      if (!last.ok) break;
      rest += last.value.deleted;
      if (last.value.done) break;
    }
    check('o Continuar (o mesmo escopo) tira as outras 4: soma com o detail.deleted = 6, Lixeira vazia', !!last && last.ok && last.value.done === true && rest === 4 && (run.ok ? 0 : (run.error.detail || {}).deleted || 0) + rest === 6 && imap.folders.get('Trash').msgs.length === 0, { last: last && (last.ok ? last.value : describe(last)), rest });
    const logs = logsOf(A, mark);
    check('log: "esvaziar: parou com offline depois de apagadas=2 blocos=1", sem assunto', logs.includes('esvaziar: parou com offline depois de apagadas=2 blocos=1') && !logs.some((l) => /Lixo-66|Trash/.test(l)), logs.filter((l) => /esvaziar/.test(l)));
    await call('forget', { account: A });
    imap.close();
  } finally {
    await call('shutdown', {}, 5000);
    engine = newEngine();
  }
}

async function deleteFolderBoxCase(cert) {
  console.log('== 67. apagar pasta (1.7, delta-motor-1) preso à caixa: o plano de A executado em B = canceled sem comando; subpastas a mais = canceled');
  const a = createImapServer({ ...cert, baseFolders: EMPTY_BASE, extraFolders: ['Projetos'] });
  const b = createImapServer({ ...cert, baseFolders: EMPTY_BASE, extraFolders: ['Projetos', 'Projetos/Sub'] });
  await a.listen();
  await b.listen();
  a.add('Projetos', { subject: 'Caixa-67 A' });
  // B com o mesmo tanto de mensagens que o plano de A contou: sem a caixa, o plano de A apagaria a "Projetos" de B (e a
  // subpasta, que ninguém viu)
  b.add('Projetos', { subject: 'Caixa-67 B1' });
  const X = 'borda-apagar-pasta-caixa';
  const cfgA = accountConfig(cert, a, null);
  const cfgB = accountConfig(cert, b, null);
  check('online em A', await startAccount(X, cfgA), statesOf(X));
  const mark = events.length;
  const plan = await screen('deleteFolder', { account: X, folder: 'Projetos', dryRun: true });
  check('plano em A: trash, 1 mensagem, 0 subpastas e a caixa de A', plan.ok && plan.value.mode === 'trash' && plan.value.messages === 1 && plan.value.subfolders === 0 && plan.value.box === boxFor(cfgA), plan.ok ? plan.value : describe(plan));
  check('reconfigurada para B', await reconfigure(X, cfgB), statesOf(X));
  let from = b.log.length;
  const run = plan.ok ? await screen('deleteFolder', { account: X, folder: 'Projetos', expect: plan.value.messages, mode: plan.value.mode, subfolders: plan.value.subfolders, box: plan.value.box }) : plan;
  // A conexão de trabalho nova com B faz o LIST "" "" do imapflow (o separador) ao conectar; nenhum outro LIST (o das
  // pastas), SELECT, STATUS, MOVE, STORE nem DELETE
  let wire = sinceCmds(b, from, /^(SELECT|EXAMINE|LIST|STATUS|(UID )?(MOVE|COPY|STORE|EXPUNGE)|DELETE|UNSUBSCRIBE)$/).filter((l) => !/^LIST LIST "" ""$/.test(l));
  check('o plano de A executado com a conta em B: canceled "A conta mudou desde a confirmação.", nenhum comando em B (só o LIST "" "" da conexão), "Projetos" de B intacta', !run.ok && run.error.code === 'canceled' && run.error.message === 'A conta mudou desde a confirmação.' && wire.length === 0 && b.folders.has('Projetos') && b.folders.has('Projetos/Sub') && subjectsOf(b, 'Projetos').length === 1 && subjectsOf(b, 'Trash').length === 0, { res: describe(run), wire, bHasProjetos: b.folders.has('Projetos'), bTrash: subjectsOf(b, 'Trash') });
  // Formato: sem caixa, caixa malformada, sem o número de subpastas (ou fora do formato) = invalid antes de qualquer comando
  from = b.log.length;
  const boxB = boxFor(cfgB);
  const bad = [
    await screen('deleteFolder', { account: X, folder: 'Projetos', expect: 1, mode: 'trash', subfolders: 1 }),
    await screen('deleteFolder', { account: X, folder: 'Projetos', expect: 1, mode: 'trash', subfolders: 1, box: boxB.toUpperCase() }),
    await screen('deleteFolder', { account: X, folder: 'Projetos', expect: 1, mode: 'trash', subfolders: 1, box: `${boxB}0` }),
    await screen('deleteFolder', { account: X, folder: 'Projetos', expect: 1, mode: 'trash', box: boxB }),
    await screen('deleteFolder', { account: X, folder: 'Projetos', expect: 1, mode: 'trash', subfolders: -1, box: boxB }),
    await screen('deleteFolder', { account: X, folder: 'Projetos', expect: 1, mode: 'trash', subfolders: '1', box: boxB }),
  ];
  wire = sinceCmds(b, from, /^(SELECT|EXAMINE|LIST|STATUS|(UID )?(MOVE|COPY|STORE|EXPUNGE)|DELETE)$/).filter((l) => !/^LIST LIST "" ""$/.test(l));
  check('execução sem caixa, caixa malformada, sem subpastas ou subpastas fora do formato: invalid, nenhum comando', bad.every((r) => !r.ok && r.error.code === 'invalid') && wire.length === 0 && b.folders.has('Projetos'), { bad: bad.map(describe), wire });
  // O plano de B mostrou 0 subpastas; chega uma depois: canceled sem DELETE (o modal não mostrou essa)
  b.folders.delete('Projetos/Sub');
  const planB = await screen('deleteFolder', { account: X, folder: 'Projetos', dryRun: true });
  check('plano em B: 1 mensagem, 0 subpastas e a caixa de B', planB.ok && planB.value.messages === 1 && planB.value.subfolders === 0 && planB.value.box === boxB, planB.ok ? planB.value : describe(planB));
  await screen('createFolder', { account: X, name: 'Nova', parent: 'Projetos' });
  from = b.log.length;
  const more = planB.ok ? await screen('deleteFolder', { account: X, folder: 'Projetos', expect: planB.value.messages, mode: planB.value.mode, subfolders: planB.value.subfolders, box: planB.value.box }) : planB;
  wire = sinceCmds(b, from, /^((UID )?(MOVE|COPY|STORE|EXPUNGE)|DELETE)$/);
  check('uma subpasta a mais do que o plano mostrou: canceled sem MOVE nem DELETE, tudo fica', !more.ok && more.error.code === 'canceled' && wire.length === 0 && b.folders.has('Projetos') && b.folders.has('Projetos/Nova') && subjectsOf(b, 'Projetos').length === 1, { res: describe(more), wire });
  // Com o plano de agora (a caixa de B e a subpasta nova), apaga
  const planC = await screen('deleteFolder', { account: X, folder: 'Projetos', dryRun: true });
  const good = planC.ok ? await screen('deleteFolder', { account: X, folder: 'Projetos', expect: planC.value.messages, mode: planC.value.mode, subfolders: planC.value.subfolders, box: planC.value.box }) : planC;
  check('com a caixa de agora e o plano de agora: apaga (a mensagem na Lixeira de B, a pasta e a subpasta saem; a de A fica)', planC.ok && planC.value.subfolders === 1 && good.ok && !b.folders.has('Projetos') && !b.folders.has('Projetos/Nova') && subjectsOf(b, 'Trash').length === 1 && a.folders.has('Projetos'), { plan: planC.ok ? planC.value : describe(planC), res: describe(good) });
  const logs = logsOf(X, mark);
  check('log: "apagar pasta: canceled (caixa)" e "(subpastas)", sem nome nem assunto', logs.includes('apagar pasta: canceled (caixa)') && logs.includes('apagar pasta: canceled (subpastas)') && !logs.some((l) => /Caixa-67|Projetos|Nova/.test(l)), logs.filter((l) => /apagar pasta|pasta apagada/.test(l)));
  await call('forget', { account: X });
  a.close();
  b.close();
}

const watchdog = setTimeout(() => {
  console.log('FAIL tempo total estourado (8 min)');
  process.exit(3);
}, 8 * 60 * 1000);
main()
  .catch((e) => check('exceção no teste', false, e.stack))
  .finally(() => {
    clearTimeout(watchdog);
    fs.rmSync(SCRATCH, { recursive: true, force: true });
    console.log(`\n${failures.length ? 'FALHOU' : 'OK'}: ${failures.length} falha(s) em ${secs(Date.now() - T0)}${failures.length ? `: ${failures.join('; ')}` : ''}`);
    process.exit(failures.length ? 1 : 0);
  });
