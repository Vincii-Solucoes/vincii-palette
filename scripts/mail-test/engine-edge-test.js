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
// Servidor IMAP falso: MOVE/UID MOVE, COPY/UID COPY, STORE/UID STORE, EXPUNGE/UID EXPUNGE, CREATE/RENAME/DELETE,
// SUBSCRIBE; opções para recusas, atrasos e ganchos (onMove, onCopy, folderReplies, maxLine, hangSubscribe, searchNo).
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

function createImapServer({ key, cert, poisonUid = null, dropFetchOnce = null, maxConnections = 0, limitReply = GMAIL_LIMIT, loginReplies = {}, appendPlan = [], loginDelays = {}, extraFolders = [], statusDelay = 0, byeOnFetchUid = null, poisonUids = null, poisonMode = 'stream', refuseUidOnly = false, seqSearch = false, fetchReply = null, fetchReplyAll = false, byeOnSearch = false, caps = CAPS, listReturnBad = false, searchBad = null, permanentFlags = '(\\Seen \\Answered \\Flagged \\Deleted \\Draft \\*)', delimiter = '/', namespace = null, baseFolders = null, folderReplies = {}, onMove = null, dropMoveOnce = false, onCopy = null, maxLine = 0, hangSubscribe = false, searchNo = null, storeReply = null, dropKeywords = false, threadSearch = false, bodyPartNo = false, searchDelay = null, addrSearch = false, dropSearchOnce = null } = {}) {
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
  const srv = { folders, log: [], conns: new Set(), appends: 0, appendsDone: 0, fetchRefused: 0, refusedLogins: 0, byes: 0, moves: 0, copies: 0, subs: new Set(), server: null, port: 0, onCopy, maxLine, hangSubscribe };
  let dropMoveArmed = dropMoveOnce;
  let dropSearchArmed = dropSearchOnce; // regex: o 1º SEARCH que casa derruba a conexão (48)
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
    const log = (cmd, line) => srv.log.push({ at: Date.now(), conn: c.id, cmd, line });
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
    log(cmd, cmd === 'LOGIN' ? 'LOGIN ***' : line.slice(tag.length + 1, 200));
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
          c.write(`* STATUS ${quote(x.name)} (MESSAGES ${x.msgs.length} UNSEEN ${unseen} UIDNEXT ${x.uidNext} UIDVALIDITY 7)`);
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
        if (permanentFlags) c.write(`* OK [PERMANENTFLAGS ${permanentFlags}] ok`);
        c.write(`* ${x.msgs.length} EXISTS`);
        c.write('* 0 RECENT');
        c.write('* OK [UIDVALIDITY 7] uv');
        c.write(`* OK [UIDNEXT ${x.uidNext}] next`);
        c.write(`${tag} OK [${cmd === 'SELECT' ? 'READ-WRITE' : 'READ-ONLY'}] ok`);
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
        const max = f.msgs.length ? f.msgs[f.msgs.length - 1].uid : 0;
        // dropKeywords: responde OK e não guarda palavra-chave nenhuma (servidor que ignora o que não conhece)
        const flags = sm[4].split(/\s+/).filter(Boolean).filter((fl) => !(dropKeywords && sm[2] !== '-' && !fl.startsWith('\\')));
        for (const x of f.msgs.filter((y) => inSet(y.uid, sm[1], max))) {
          if (sm[2] === '-') flags.forEach((fl) => x.flags.delete(fl));
          else if (sm[2] === '+') flags.forEach((fl) => x.flags.add(fl));
          else x.flags = new Set(flags);
          if (!sm[3]) c.write(`* ${f.msgs.indexOf(x) + 1} FETCH (UID ${x.uid} FLAGS ${flagList(x)})`);
        }
        c.write(`${tag} OK`);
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
        if (moving.length) c.write(`* OK [COPYUID 7 ${moving.map((y) => y.uid).join(',')} ${newUids.join(',')}] movidas`);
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
        c.write(`${tag} OK ${copying.length ? `[COPYUID 7 ${copying.map((y) => y.uid).join(',')} ${newUids.join(',')}] ` : ''}copiadas`);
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
        const only = byUid ? new Set(pick(f, rest.trim(), true)) : null;
        const going = f.msgs.filter((x) => x.flags.has('\\Deleted') && (!only || only.has(x)));
        const seqs = going.map((x) => f.msgs.indexOf(x) + 1);
        f.msgs = f.msgs.filter((x) => !going.includes(x));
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
const newEngine = () =>
  createEngine({
    send: (msg) => {
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'result' && pending.has(msg.id)) {
        const resolve = pending.get(msg.id);
        pending.delete(msg.id);
        resolve({ ...msg, at: Date.now() });
      } else if (msg.type === 'event') events.push({ ...msg, at: Date.now() });
    },
    env: {},
  });
// let: o caso 47 troca o motor por outro (como o main recria o utilityProcess que caiu)
let engine = newEngine();
function call(method, params = {}, timeout = 120000) {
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
const MAIN_TIMEOUTS = { open: 60000, list: 60000, search: 60000, folders: 60000, renameFolder: 60000, markFolderRead: 60000, deleteFolder: 180000, contactsSeed: 60000, thread: 60000 };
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
  const few = await screen('deleteFolder', { account: A, folder: 'Clientes Antigos', expect: 2, mode: 'trash' });
  check('expect menor que o servidor tem: canceled, nada apagado', !few.ok && few.error.code === 'canceled' && imap.folders.has('Clientes Antigos/2026') && imap.cmds('DELETE').length === 0, describe(few));
  const noExpect = await screen('deleteFolder', { account: A, folder: 'Clientes Antigos', mode: 'trash' });
  const noMode = await screen('deleteFolder', { account: A, folder: 'Clientes Antigos', expect: 3 });
  const badMode = await screen('deleteFolder', { account: A, folder: 'Clientes Antigos', expect: 3, mode: 'lixo' });
  check('sem expect, sem modo ou modo desconhecido (e sem dryRun): invalid, nada apagado', [noExpect, noMode, badMode].every((r) => !r.ok && r.error.code === 'invalid') && imap.cmds('DELETE').length === 0 && imap.moves === 0, [noExpect, noMode, badMode].map(describe));
  mark = events.length;
  logMark = imap.log.length;
  const trashBefore = imap.folders.get('Trash').msgs.length;
  res = await screen('deleteFolder', { account: A, folder: 'Clientes Antigos', expect: 3, mode: 'trash' });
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
  const emptyDel = await screen('deleteFolder', { account: A, folder: 'Vazia', expect: 0, mode: 'trash' });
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
  const res = await screen('deleteFolder', { account: A, folder: 'Rotulo', expect: 2, mode: 'labels' });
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
  let res = await screen('deleteFolder', { account: A, folder: 'Uma', expect: 1, mode: 'trash' });
  check('chegou uma no meio: move de novo e apaga (2 na Lixeira)', res.ok && imap.moves === 2 && !imap.folders.has('Uma') && imap.folders.get('Trash').msgs.length === 2, { res: describe(res), moves: imap.moves });
  const deletes = imap.cmds('DELETE').length;
  res = await screen('deleteFolder', { account: A, folder: 'Sempre', expect: 1, mode: 'trash' });
  check('continua chegando: para sem DELETE (canceled) e a pasta fica', !res.ok && res.error.code === 'canceled' && imap.cmds('DELETE').length === deletes && imap.folders.has('Sempre'), describe(res));
  await call('forget', { account: A });
  imap.close();

  const drop = createImapServer({ ...cert, baseFolders: [['INBOX', null], ['Sent', '\\Sent'], ['Trash', '\\Trash']], extraFolders: ['Queda'], dropMoveOnce: true });
  await drop.listen();
  drop.add('Queda', { subject: 'Velha', seen: true });
  const B = 'borda-pastas-queda';
  check('vigia online (queda no MOVE)', await startAccount(B, accountConfig(cert, drop, null)), statesOf(B));
  res = await screen('deleteFolder', { account: B, folder: 'Queda', expect: 1, mode: 'trash' });
  check('queda no MOVE: erro de conexão e a pasta fica', !res.ok && res.error.code === 'offline' && drop.folders.has('Queda') && drop.cmds('DELETE').length === 0, describe(res));
  res = await screen('deleteFolder', { account: B, folder: 'Queda', expect: 1, mode: 'trash' });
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
  let res = await screen('deleteFolder', { account: A, folder: 'Velha', expect: 2, mode: plan.ok ? plan.value.mode : 'trash' });
  check('a Lixeira sumiu depois do plano (trash): canceled com o motivo, nenhum DELETE, as 2 mensagens ficam', plan.ok && plan.value.mode === 'trash' && !res.ok && res.error.code === 'canceled' && /Lixeira não está mais disponível/.test(res.error.message) && a.cmds('DELETE').length === 0 && total(a, 'Um') + total(a, 'Dois') === 2 && logsOf(A).some((l) => /o modo mudou desde a confirmação \(trash → forever\)/.test(l)), describe(res));
  plan = await screen('deleteFolder', { account: A, folder: 'Velha', dryRun: true });
  a.folders.set('Trash', trashBox);
  res = await screen('deleteFolder', { account: A, folder: 'Velha', expect: 2, mode: plan.ok ? plan.value.mode : 'forever' });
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
  res = await screen('deleteFolder', { account: B, folder: 'P', expect: 1, mode: 'trash' });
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
  res = await screen('deleteFolder', { account: C, folder: 'X', expect: 2, mode: 'trash' });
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
  res = await screen('deleteFolder', { account: F, folder: 'Q', expect: 0, mode: 'trash' });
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
  res = await screen('deleteFolder', { account: G, folder: 'Sem', expect: plan.ok ? plan.value.messages : 2, mode: 'forever' });
  check('para sempre: chegou depois do plano → canceled, nenhum DELETE, nada some', plan.ok && plan.value.mode === 'forever' && plan.value.messages === 2 && !res.ok && res.error.code === 'canceled' && g.cmds('DELETE').length === 0 && g.folders.get('Sem').msgs.length === 3, { plan: plan.ok ? plan.value : describe(plan), res: describe(res) });
  plan = await screen('deleteFolder', { account: G, folder: 'Sem', dryRun: true });
  res = await screen('deleteFolder', { account: G, folder: 'Sem', expect: plan.ok ? plan.value.messages : 3, mode: 'forever' });
  const movedG = !res.ok && res.error.detail ? res.error.detail.moved : null;
  check('para sempre: chegou entre a contagem e o DELETE → reconfere, canceled; a filha (vazia) saiu e vai em detail.moved', !res.ok && res.error.code === 'canceled' && g.folders.has('Sem') && !g.folders.has('Sem/Filha') && g.folders.get('Sem').msgs.length === 4 && JSON.stringify(movedG) === JSON.stringify([{ from: 'Sem/Filha', to: null }]), { res: describe(res), movedG });
  res = await call('deleteFolder', { account: G, folder: 'Lenta', expect: 1, mode: 'forever', deadline: Date.now() + 9000 }, 20000);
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
  const cases = [poisonCase, ownConnectionCase, connectionLimitCase, appendDropCase, answeredOrderCase, tempFailCase, copyLoginTempFailCase, copyAfterReconfigureCase, queuedCopyAfterReconfigureCase, reconfigureDuringSmtpCase, (c) => sameServerReconfigureCase(c, 'senha'), (c) => sameServerReconfigureCase(c, 'smtp'), byeCase, noListStatusCase, isolationCase, cursorFallbackCase, commandRefusalCase, rawNameCase, byeSearchCase, listStatusRefusedCase, searchPagingCase, unsupportedCase, attachmentsSearchCase, folderCrudCase, folderCourierCase, folderGmailCase, folderRaceCase, folderReviewCase, tagsStoreCase, tagsRefusedCase, contactsSeedCase, filterPagingCase, threadHeadersCase, threadRefusedCase, threadGmailCase, threadSlowSentCase, contactExactCase, attachmentShapesCase, threadCapCase, threadEmptySubjectCase, relatedNullCase, seedWindowCase, lowPriorityCase, tagKeywordsCase, signatureMimeCase, signatureTooBigCase, signatureRestartCase, findSentCase, stageForwardCase, smtpHintCase, gmailSystemCase, gmailRootElsewhereCase];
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
  const leaks = logs.filter((l) => /senha-de-teste|Envenenada|Cópia lenta|Cópia passageira|Cópia trocada|Cópia mesmo|Original|Texto do teste|Linha comprida|bruno@|fulano@|Temporary|Maximum number|Internal error|danificada|Orçamento|Relatórios|Etiqueta-|P&D|Pagina|Cursor \d|Tudo recusado|Busca \d|paginada|Sem etiqueta|Anexo gmail|Anexo \d|palette_|seis@|raiz@|Clientes|Projetos|Notas|Fantasma|Proibida|Rotulo|Lenta|Marcada|Chegou agora|Folha|Contas|Velha|Chegou na mae|Na filha|Chegou durante|Boletins|Arquivo 2026|Chegou no meio|Depois do plano|Grupo|Rot\b|Enviada-|Filtro-|Carla|Diego|erica@|carla@|diego@|Reuniao|Golpe|Outro assunto|Assunto mudou|quinta|conv\.test|1790000000000000001|mariana|joana|Para a Ana|Cco Ana|De Ana|Nome Ana|evil\.test|Golpista|Cadeia|Chamado|Alerta \d|ruido\.test|dest\d+@|Pessoa \d|Livre-44|Rodape-|Ana Souza|Financeiro|vincii\.test|Agendada-|Encaminhar-49|relatorio|notas de teste|notas\.txt|logo49|quota exceeded|Greylisted|User unknown|rate limit|@palette\.test>|Fornecedores|Prioridade/i.test(l));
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
