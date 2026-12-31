# Servidor de e-mail de teste do Palette

Contêiner descartável com **Dovecot** (IMAP) e um **SMTP em Python** (aiosmtpd) para testar o cliente de e-mail do
Palette (1.5.0) sem conta real: o smoke da interface (`src/main/smoke-mail.js`), o teste do motor (`engine-test.js`)
e uma conferência por fora (`check-server.py`).

| Porta | Serviço | Segurança |
|---|---|---|
| 993 | IMAP | TLS direto |
| 143 | IMAP | STARTTLS obrigatório (`LOGINDISABLED` antes) |
| 465 | SMTP | TLS direto, AUTH obrigatório |
| 587 | SMTP | STARTTLS obrigatório, AUTH só depois do TLS |

- Usuários `ana@palette.test` e `bruno@palette.test`. As senhas ficam em `test-users.json`: são **credenciais de
  teste** do contêiner, não segredo — só existem dentro dele. Nunca use em conta real.
- Certificado **autoassinado** `CN=mail.palette.test` gerado no build da imagem (a impressão SHA-256 aparece no log do
  contêiner). O app vê "Certificado não confiável" e testa o "Confiar neste certificado" (fixação por impressão).
- Maildir com separador `/`, pastas especiais com SPECIAL-USE (`Sent`, `Drafts`, `Trash`, `Junk`, `Archive`,
  criadas e assinadas sozinhas) e pastas comuns semeadas pelo `seed.py` (lista em `fixtures/manifest.json`,
  `folders.seeded`): `Clientes/2026` (3 mensagens, 1 não lida), `Orçamentos`, `P&D`, `Recibos & Notas/2026` (o pai
  `Recibos & Notas` não é criado: aparece só como pai) e `[Projetos]`, com nomes que exigem mUTF-7 e aspas no IMAP. O
  `engine-test.js` lista cada pasta que abre e confere o total com o STATUS; o smoke abre `Clientes/2026` e confere
  `Recibos & Notas` como título (não botão) no painel.
- O SMTP entrega a destinatário `@palette.test` direto no `Maildir/new` dele (dono `vmail`: o IDLE do Dovecot vê na
  hora) e guarda uma cópia de tudo em `/srv/outbox` (`.eml` + `.json` com o envelope). Outros domínios são aceitos,
  mas **nunca retransmitidos**: ficam só no `/srv/outbox`.
- Na partida (e a cada `palette-mail-reset`) a Entrada da ana recebe 120 mensagens de enchimento (paginação; 1 em
  cada 4 não lida) e as fixtures de `fixtures/` — 124 mensagens, 33 não lidas:
  - `01-rastreio.eml`: HTML com vetores de rastreio apontando para `http://127.0.0.1:18080/t/<vetor>` (img, srcset,
    picture, background, CSS `url()`/`@import`/`@font-face`, link stylesheet/prefetch/preload, script, svg, video
    poster, audio, iframe, object, embed, form, input image, meta refresh, onerror, ping);
  - `02-latin1.eml`: texto ISO-8859-1 **sem charset** ("Ação, não, coração");
  - `03-anexos.eml`: PDF + PNG anexos e imagem inline por `cid:`;
  - `04-link.eml`: link enganoso (texto `https://banco.exemplo.com.br`, destino `https://golpe.exemplo.net/x`) como
    **primeiro elemento** do corpo, num bloco de 140 px, e um link honesto logo abaixo.
  `make-fixtures.py` gera os `.eml` e o `manifest.json` (assuntos, tamanhos, contagens); se mudar algo, confira as
  constantes `FIXTURES` de `src/main/smoke-mail.js`.

## Subir

```bash
colima start                                           # Docker nesta máquina
docker build -t palette-mail-test scripts/mail-test
docker run -d --name palette-mail -p 127.0.0.1:1993:993 -p 127.0.0.1:1143:143 \
  -p 127.0.0.1:1465:465 -p 127.0.0.1:1587:587 palette-mail-test
docker logs -f palette-mail                            # espere READY
docker exec palette-mail palette-mail-reset            # volta as caixas ao estado semeado (feche o app antes)
docker rm -f palette-mail                              # derruba
```

## Testes

```bash
python3 scripts/mail-test/check-server.py              # por fora: login, LIST, STARTTLS, AUTH, envio e IDLE
ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron scripts/mail-test/engine-test.js   # motor sem interface
ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron scripts/mail-test/engine-edge-test.js   # casos de borda do motor, sem contêiner
node scripts/mail-test/criteria-test.js                # critérios de busca e campos do resumo, sem servidor (< 1 s)
node scripts/mail-test/threads-test.js                 # agrupamento das conversas da lista (threads.js), sem DOM (< 1 s)
node scripts/mail-test/pointer-test.js                 # quando o ponteiro saiu da tela de e-mail (pointer-watch.js), sem Electron (~4 s)
node scripts/mail-test/scheduler-test.js               # o agendador do "Enviar mais tarde" (relógio e motor falsos), < 20 s
./node_modules/.bin/electron scripts/mail-test/sanitize-test.js                         # o sanitize.js de verdade (links enganosos, citação recolhida)
./node_modules/.bin/electron scripts/mail-test/service-test.js                          # o main do e-mail (canais, tabela da tela, modelos, agendados), sem servidor
./node_modules/.bin/electron scripts/mail-test/signature-test.js                        # assinatura: limpeza do HTML, imagens, referências, MIME
./node_modules/.bin/electron scripts/mail-test/screen-test.js                           # a tela de e-mail, sem motor nem contêiner
TZ=America/New_York MAIL_SCREEN_ONLY=42,45 ./node_modules/.bin/electron scripts/mail-test/screen-test.js   # o horário de verão do agendar
scripts/mail-test/run-mac.sh                           # smoke da interface (app em dev), com resumo
scripts/mail-test/run-mac.sh --engine --keep           # motor + smoke, e o contêiner fica rodando
PALETTE_SMOKE_MAIL=127.0.0.1:1993:1143:1465:1587 PALETTE_MAIL_FAKE_SAFESTORAGE=1 npm run smoke   # smoke completo + e-mail, com o resumo dos dois
```

- `check-server.py` e `engine-test.js` fazem `palette-mail-reset` no começo e no fim (`MAIL_NO_RESET=1` pula no
  motor). Com `MAIL_NO_RESET=1` o motor só lê a caixa da ana e escreve só na do bruno (mensagens marcadas por
  rodada e apagadas no fim); as contagens do estado semeado viram avisos. O teste de certificado fixado + certificado
  de autoridade usa o `openssl` (sem ele, avisa e pula). Portas e contêiner: `PALETTE_SMOKE_MAIL=host:993:143:465:587` e `MAIL_CONTAINER=<nome>`.
- `engine-edge-test.js` não usa o contêiner nem conta real: sobe servidores IMAP e SMTP falsos em 127.0.0.1 (portas
  aleatórias, certificado autoassinado gerado na hora pelo `openssl` e fixado na conta). Confere:
  - FETCH recusado de uma mensagem ("envenenada"): a seguinte ainda vira `new` e a reconexão fica online; uma queda
    no meio do FETCH não perde a mensagem;
  - o que é e o que não é limite de conexões (textos do Gmail/Dovecot/Cyrus e `[LIMIT]`/`[INUSE]` sim;
    `[UNAVAILABLE]` sozinho e "too many" sem "connections" não) e a classificação senha × conexão do LOGIN;
  - cópia em Enviados numa conexão própria: um APPEND lento não segura marcar/mover; prazo do main já vencido é
    recusado sem tocar no servidor e prazo que não é número é pedido inválido;
  - servidor com limite de conexões: a cópia vai pela fila da tela; o que não cabe no prazo do main é recusado antes
    de o main desistir e não acontece depois, o que cabe espera e responde ok; quando é a tela que fica sem vaga, a
    cópia cede a dela;
  - queda no APPEND: confere o Message-ID antes de gravar de novo, sem cópia duplicada;
  - `\Answered` chega antes de um "arquivar" feito logo depois de responder;
  - recusa passageira no LOGIN (`[UNAVAILABLE] Temporary authentication failure`) não é limite: a cópia não é
    cortada e as seguintes continuam na conexão própria;
  - lista e busca com a mensagem recusada (caso 1): ok sem ela, `skipped: 1`, poucos comandos para isolar, paginação
    com `limit` 2 e 1 atravessa a recusada até o fim;
  - BYE do servidor no meio da lista (caso 13): uma repetição só e erro `protocol` com texto próprio, conta online;
  - servidor sem LIST-STATUS com 150 pastas e STATUS lento (caso 14): `folders` responde em menos de 15 s com a
    contagem da Entrada e das especiais; "P&D" cru aparece mas não abre; `Or&AOc-amentos` abre e lista;
  - isolar as recusadas (caso 15) nos três jeitos de servidor — entrega as boas e responde NO no fim (Gmail), para
    na 1ª recusada, NO sem linha nenhuma — com 1, 10 e 40 recusadas e a página inteira recusada: a 1ª página só com
    boas e das mais novas, dentro do limite de comandos; a paginação (`limit` 50 e 7) mostra cada boa uma vez e conta
    cada recusada uma vez; a busca também; sem a enxurrada de avisos do imapflow no log;
  - o servidor recusa até o FETCH só de UID da mensagem danificada (caso 16, com e sem SEARCH por número): o cursor
    segue com `limit` 1, 2 e 4;
  - recusa do comando inteiro (caso 17: `[NONEXISTENT]`, limite de banda do Gmail, `[THROTTLED]`, NO sem código até
    no FETCH só de UID): erro em poucos FETCH, nunca "mensagens que o servidor não entregou";
  - nomes fora do mUTF-7 (caso 18): "P&D" cru não abre (nem abre a "P"), "Relatórios" em 8 bits crus é tentado;
  - BYE na busca (caso 19) e LIST-STATUS anunciado com o RETURN recusado (caso 20: a conta lembra e a conexão
    seguinte não manda RETURN);
  - (1.6.0) busca paginada com o cursor da lista (caso 21: a seguinte só abaixo dele, total e não lidas só na 1ª,
    UIDVALIDITY nova), filtros num SEARCH só (não lidas, estrela, etiqueta, texto + contato), pedidos inválidos, os
    campos novos do resumo (References, Message-ID, assunto-chave, etiquetas), `canTag`, e mover para `{ folder:
    "archive" }` (pasta comum) × `"archive"` (a especial);
  - critério que o servidor não tem (caso 22): busca por etiqueta recusada com BAD vira `unsupported` e a conexão
    segue; `canTag` false (PERMANENTFLAGS sem `\*`) e null (sem PERMANENTFLAGS);
  - "Com anexo" (caso 23): `X-GM-RAW has:attachment` no Gmail (e o `X-GM-THRID` no resumo); nos outros, Content-Type
    `multipart/` OU `application/` conferido pela BODYSTRUCTURE, em páginas com o cursor na última examinada, também
    quando a página enche no meio do bloco examinado (anexo em 9, 7, 6 e 3 com `limit` 2: nenhuma perdida);
  - (1.6.0, pastas) servidor com "/" (caso 24): criar no topo e dentro de outra (com SUBSCRIBE); nomes recusados no
    motor sem mandar CREATE (separador, vazio, `*`/`%`/`\`, invisíveis, 101 caracteres, "..", INBOX/[Gmail] no topo,
    "Lixeira" contra a Trash, repetida sem diferenciar maiúsculas, pai especial ou inexistente, 9º nível);
    `[ALREADYEXISTS]`/`[NOPERM]`/`[CANNOT]`/`[LIMIT]` em português; renomear com filhas (a Entrada selecionada antes,
    sem CLOSE; a pasta de arquivo segue; as assinaturas vão para o caminho novo) e as recusas sem RENAME; mover para
    dentro de outra e de volta; apagar com o plano (`dryRun`; sem `expect` ou sem `mode` = `invalid`; `expect` menor =
    `canceled`), a mais funda primeiro, mensagens na Lixeira antes do DELETE, UNSUBSCRIBE e arquivo `null`; marcar tudo
    como lida (um `UID STORE 1:<maior> +FLAGS.SILENT`); invisíveis (U+2060, hífen suave, U+2028) e forma larga
    ("ｃｌｉｅｎｔｅｓ" = "Clientes") recusados;
  - cPanel/Courier, NAMESPACE "INBOX." com "." (caso 25): pasta no topo vira `INBOX.X`, "a.b" recusado,
    `\NoInferiors` sem CREATE, renomear fica dentro da Entrada; prazo vencido não manda CREATE;
  - Gmail (caso 26): apagar marcador = DELETE sem MOVE; `[Gmail]` não recebe subpasta, não renomeia nem apaga;
  - corridas do apagar (caso 27): mensagem que chega durante o MOVE (move de novo; se continua chegando, para sem
    DELETE), queda no MOVE deixa a pasta e a 2ª tentativa conclui, CREATE que o servidor fez sem responder não vira
    "já existe" depois;
  - revisão das pastas (caso 28): o modo confirmado mudou (a Lixeira sumiu depois do plano, ou voltou) = `canceled`
    sem DELETE; a pasta contada vazia também é esvaziada antes do DELETE (chegou mensagem nela); servidor sem MOVE
    (COPY + STORE `\Deleted` + EXPUNGE só por UID num intervalo fechado: a que chega durante o COPY vai para a
    Lixeira, não some); 12 000 não lidas espalhadas com o limite de linha de 64 KiB do Dovecot; SUBSCRIBE pendurado
    depois do RENAME = ok antes do prazo, a pasta de arquivo segue e a conexão é refeita; erro no meio do apagar traz
    `detail.moved`; "para sempre" sem Lixeira (chegou depois do plano, entre a contagem e o DELETE, prazo acabando
    entre uma pasta e outra = `offline`); subpasta com nome cru embaixo de "Orçamentos" bloqueia o apagar;
    `X-GM-EXT-1` sem `\All` não é `labels`; `\Noselect` não renomeia nem apaga; `[BADCHARSET]` vira `unsupported`
    do texto (não "por etiqueta"); com `WITHIN`, "desde" conta da meia-noite local;
  - (1.6.0, etiquetas) `setTags` (caso 29): um `UID STORE +FLAGS (palette_…)` e a conferência por `FETCH FLAGS`,
    `-FLAGS` para tirar, pôr e tirar no mesmo pedido, `changed` da pasta, `keywords`/`canTag` na lista, pedidos
    inválidos sem STORE, UID que não existe = `not-found`, prazo vencido sem STORE, a etiqueta vai junto ao mover (MOVE
    e, sem MOVE, COPY + `\Deleted` + EXPUNGE); PERMANENTFLAGS (caso 30): sem `\*` nem a palavra = `unsupported` antes
    do STORE (o imapflow descartaria a palavra calado e diria "ok"), tirar continua, a palavra listada = ok, STORE
    recusado (BAD) = `unsupported` com a conexão seguindo, STORE aceito sem guardar = `unsupported` pela conferência;
  - `contactsSeed` (caso 31): Para/Cc/Cco das mensagens de Enviados contados, em minúsculas, sem o próprio endereço
    nem inválidos (a Entrada não entra), log só com contagens; sem pasta Enviados = `[]`; prazo que não é número =
    "Pedido inválido." sem FETCH;
  - filtros paginados (caso 32): só etiqueta com 20 por página (as 43 uma vez cada, a seguinte só abaixo do cursor),
    estrela + etiqueta, texto + não lidas + etiqueta; etiqueta recusada com NO sem código e "Com anexo" recusado com
    BAD = `unsupported` (nunca uma lista errada);
  - conversas (casos 33–36, método `thread`): pelos cabeçalhos (OU de Message-ID/In-Reply-To/References com References
    dobrado; rascunho e References forjado com outro assunto ficam fora; trechos por `BODY.PEEK[1]<0.2048>` sem marcar
    lida nem trazer a citação; o par da Entrada é Enviados sem a cópia do que já está na pasta, e o de Enviados é a
    Entrada; `not-found`; inválidos e prazo vencido sem SEARCH; log só com contagens); busca grande recusada → a
    reduzida, toda recusada → `partial: 'search-refused'`, trecho recusado → sem trechos; `X-GM-THRID` no Gmail
    (assunto mudado entra, sem cabeçalhos); Enviados lento só atrasa o par, e a operação que esperou na fila além do
    prazo é recusada sem rodar;
  - achados da revisão das etapas 3 e 4 (casos 37–44): Contato confere o endereço exato no motor (o SEARCH do servidor
    é "contém": `mariana@`, `ana@…br` e o nome "ana@…" saem; De/Para/Cco entram; paginação); "Com anexo" acha o anexo
    do Apple Mail (alternative com mixed dentro) e o PDF sozinho; conversa de 110 = as 100 mais novas, `capped`, total
    110, e a raiz dada pela tela volta; o ruído que cita a raiz com outro assunto não ocupa lugar nem conta no total;
    sem assunto só a resposta direta de quem participa; Lixeira e Spam sem pasta par (nenhum SEARCH em Enviados);
    `contactsSeed` só nas últimas 300 e com uma recusada (as boas ficam); a conversa (prioridade baixa) cede a vez a
    abrir a próxima; `canTag` false com `tagKeywords` (tirar e pôr a listada passam, outra = `unsupported`);
  - assinatura com imagem (casos 45–47; o SMTP falso guarda o DATA): com anexo, `multipart/mixed` > `alternative` >
    `related` (HTML + imagem) com o Content-ID igual ao `cid:` do HTML e a parte inline; a cópia em Enviados (APPEND)
    é o DATA (a menos do CRLF que o transporte SMTP põe); abrir de Enviados mostra a imagem em `data:` e só o PDF como
    chip; bloco "-- " editado = `missing` sem `related`; imagem acima de 1 MB, SVG fingindo PNG e HTML que não sai
    igual da limpeza = `skipped` e o e-mail sai com o texto; sem assinatura = `none`; um motor novo (o main recria o
    que caiu) envia com a assinatura que vem no pedido; log com `assinatura=colocada|editada|ignorada` e nada dela;
  - enviar mais tarde (casos 48–50): `findSent` (está em Enviados = true; não está = false com uma busca só; SEARCH
    recusado = null; conexão que cai na busca repete uma vez numa nova; envio em andamento = null + `inFlight`, e
    depois que o SMTP aceitou = true sem ir ao servidor; com `sentSaved` a cópia que aparece em 3 s é achada pelas
    novas tentativas, a que não aparece = false e prazo curto = null; log sem Message-ID), `stageForward` (os anexos
    do original gravados como `a<first>…` 0600 sem os inline, limite = `too-large` sem nada gravado, nunca sobrescreve,
    UID que sumiu = `not-found`, pedidos inválidos, log só com contagens) e as recusas do SMTP com a dica para o
    agendador (DATA 550 de limite = `limit`, 451 = `later`, 554 = `refused`; RCPT 452 de limite; texto em português
    sem a resposta do servidor; recusado e mandado de novo com o mesmo Message-ID sai, o terceiro igual = `duplicate`).
  - revisão final (caso 51): no Gmail, `[Gmail]/Importante` (`\Important`) vem `system: true` e não renomeia, não
    apaga, não recebe subpasta nem pasta movida para dentro (`invalid`, nenhum CREATE/RENAME/DELETE); pasta comum
    continua recebendo subpasta.
  - véspera da publicação (caso 52): no Gmail (`X-GM-EXT-1`), `[Gmail]/Chats` sem atributo também é do sistema e não
    renomeia (nenhum RENAME); num servidor que não é o Gmail (Dovecot com pastas "[Gmail]/…" trazidas por imapsync,
    "[Gmail]" selecionável) elas são comuns: renomeiam, recebem subpasta e o apagar mostra o plano.
  - (1.7) cache de anexos (caso 53): abrir e salvar duas vezes baixa a mensagem inteira uma vez só; duas de 18 MB
    passam do teto de 30 MB (a mais antiga sai e salvar baixa de novo); sem rede, dentro do prazo, salvar continua
    pelo cache; num motor com `PALETTE_MAIL_CACHE_TTL_MS=300`, passado o prazo sem uso salvar baixa de novo e o
    cache solta a memória sozinho;
  - (1.7) esvaziar a Lixeira e o Spam (casos 54–57): o plano (contagem, maior UID, UIDVALIDITY em texto, subpastas);
    Entrada, comum, Arquivo e subpasta da Lixeira = `invalid` sem SELECT; UIDVALIDITY trocada e `expect` menor =
    `canceled` sem STORE; a execução manda exatamente `UID STORE 1:5 +FLAGS.SILENT (\Deleted)` e `UID EXPUNGE 1:5` e
    deixa as que chegaram depois; sem UIDPLUS, o EXPUNGE comum (que leva também a `\Deleted` de fora do escopo);
    30 000 mensagens em fatias com toda linha de STORE/EXPUNGE abaixo de 100 bytes e o bloco adaptativo
    (`nextEmptyChunk`, entre 250 e 20 000); `[READ-ONLY]` e PERMANENTFLAGS sem `\Deleted` recusados sem STORE,
    `[NOPERM]` no STORE, `[THROTTLED]` (o bloco pela metade uma vez), queda no `UID EXPUNGE` (`offline`; o Continuar
    termina), EXPUNGE que não apaga, `[Gmail]/All Mail` recusado e a fila (um `open` pedido no meio volta antes do
    fim da fatia seguinte);
  - (1.7) mover com o mapa (casos 58–61): com UIDPLUS o `move` devolve `{ to, uidValidity, map }` só com os pares
    das UIDs pedidas (um par forjado fica de fora) e o "Desfazer" volta pelo mapa com UIDs novas; UID que já saiu
    não entra (nenhuma = `map: []`); sem UIDPLUS, `map` e `uidValidity` null; `uidValidity` diferente da pasta
    (recriada) = `stale` sem MOVE/COPY/STORE/EXPUNGE no fio e formatos ruins = `invalid`; 500 UIDs = um `UID MOVE`
    com os 500 pares, 501 = `invalid`; no Gmail, saindo de `[Gmail]/All Mail` (`\All`) vai `UID COPY` (Lixeira,
    marcador e o "Desfazer" do arquivar), e `\All` sem `X-GM-EXT-1` (Dovecot) é `UID MOVE`;
  - (1.7, revisão W2) a caixa (`box`) e a contagem (casos 62–66): a caixa vem no plano, na lista, na busca, na
    mensagem aberta e no mover; o plano feito na caixa A e executado com a conta já em B (mesma UIDVALIDITY) =
    `canceled` sem SELECT nem STORE em B; o "Desfazer" com o mapa de A na caixa B = `stale` sem MOVE nem COPY; o
    apagar de vez com a UIDVALIDITY da lista na Lixeira recriada (UIDs reusadas) = `stale` sem STORE (as novas
    ficam); caixa ausente ou malformada e `uidValidity` sem caixa = `invalid`; o "Desfazer" pedido no meio de uma
    fatia não conta a mais no motor (64); a fatia que cai no 2º bloco dá `offline` com `detail.deleted` e o
    Continuar tira o resto (66);
  - (1.7, revisão W3) o apagar pasta preso à caixa (caso 67): o plano traz a caixa e as subpastas; o plano de A
    executado com a conta já em B (o mesmo caminho "Projetos", com o mesmo tanto de mensagens e uma subpasta) =
    `canceled` "A conta mudou desde a confirmação." sem LIST das pastas, SELECT, STATUS, MOVE, STORE, EXPUNGE, DELETE
    nem UNSUBSCRIBE em B (só o `LIST "" ""` do imapflow ao conectar; "Projetos" e a subpasta de B ficam); execução
    sem caixa, com caixa malformada ou sem `subfolders` (ou fora do formato) = `invalid` sem comando; uma subpasta
    criada depois do plano = `canceled` sem MOVE nem DELETE; com o plano de agora, apaga; o log só com
    `apagar pasta: canceled (caixa)` e `(subpastas)`. Os casos 24–28 levam `subfolders` e a caixa de agora (`boxNow`);
  - (1.7.1) os pedidos que esperavam a vez na fila quando a conta troca de servidor ou de usuário (caso 68, com uma busca
    lenta na frente; o usuário trocado no mesmo servidor também): abrir, marcar, etiquetar, mover, desfazer, apagar de
    vez, marcar a pasta como lida, criar e renomear pasta e os anexos do original no encaminhar (Enviar e agendar) =
    `stale` sem comando nenhum na caixa nova, o "Desfazer" com o texto dele; a marca de respondida
    não vai, o encaminhar não sai pelo SMTP e nada é copiado; se só a senha muda, tudo roda na mesma caixa.

  O servidor IMAP falso entende MOVE/COPY/STORE/EXPUNGE por UID e por número, e tem ganchos (`onMove`, `onCopy`,
  `folderReplies` com atraso, `maxLine`, `hangSubscribe`, `searchNo`, `storeReply`, `dropKeywords`; `threadSearch`
  avalia OR/NOT/HEADER/X-GM-THRID/THREADID/UID/KEYWORD no SEARCH e guarda as linhas em `searchLines`; `bodyPartNo`
  recusa o trecho; `searchDelay` atrasa o SEARCH de uma pasta; `addrSearch` avalia FROM/TO/CC/BCC como o Dovecot
  (contém); `add()` aceita `from`/`to`/`cc`/`bcc` no ENVELOPE, `inReplyTo`, `attach: 'alternative' | 'pdf'` e um
  `body` ASCII servido em `BODY[n]<início>`; esvaziar: `selectReadOnly`, `dropExpungeOnce`, `expungeNoop`,
  `throttleStoreOnce`, `onStore`, `storeDelayPerUid`; mover: COPYUID só com UIDPLUS e com a UIDVALIDITY do servidor,
  `copyUidForge`). Os casos que precisam de outro motor o criam com o `env` do `createEngine`:
  `PALETTE_MAIL_CACHE_TTL_MS` (só encurta o prazo de 5 min do cache de anexos), `PALETTE_MAIL_EMPTY_CHUNK` (bloco fixo
  do esvaziar, de 1 a 20 000) e `PALETTE_MAIL_EMPTY_SLICE_MS` (só encurta a fatia de 8 s). Cada caso roda num `try`: uma exceção conta
  como falha daquele caso e os outros continuam. As operações da tela vão como o main manda (prazo = agora + o que o
  main espera − 2 s). Leva cerca de 3 min.
  `MAIL_EDGE_ONLY=1,3` roda só alguns casos. `MAIL_ENGINE=<engine.js>` (com `NODE_PATH=node_modules`) roda contra
  outra cópia do motor, por exemplo uma antiga, para ver as conferências falharem; o caso 0 (sem servidor) usa o
  `errors.js` da mesma pasta do `MAIL_ENGINE`.
- `criteria-test.js` (Node ou `ELECTRON_RUN_AS_NODE=1`): monta os critérios de `src/mail/criteria.js` para cada
  combinação de filtros, compila com o `searchCompiler` do próprio imapflow (o que vai no fio) e avalia num SEARCH de
  mentira sobre mensagens inventadas — texto + contato têm de dar o E dos dois, nunca o OU —; também os filtros
  recusados, os critérios de conversa e os campos novos do resumo (`parse.js`). Com `WITHIN` (YOUNGER/OLDER em
  segundos) o período conta da meia-noite local; "até amanhã" sai da consulta e "desde amanhã" fica SINCE do dia
  certo — rode também com `TZ=America/Sao_Paulo` e `TZ=Asia/Tokyo`. A seção 5 confere as combinações que a barra de
  filtros monta (filtro sem texto, os sete com o texto, contato + não lidas, "até" incluído pelo before do dia
  seguinte, "Últimos N dias" só com SINCE). A seção 6 confere a conferência do resultado no motor
  (`criteria.resultCheck`: contato pelo endereço exato também em Cco, marcas que mudaram) e a 4 o trecho de mensagem
  só HTML (o `<head>` grande não vira trecho). `MAIL_CRITERIA_ROOT=<pasta com src/>` testa outra versão.
- `service-test.js` (Electron, sem `ELECTRON_RUN_AS_NODE`): o `service.js` de verdade com um AccountManager falso
  (uma conta, view que guarda os eventos da tela) e os canais `mail:*` capturados do `ipcMain`; cofre falso e senhas
  só na memória, perfil temporário. Confere o remetente (frame filho, outra página e outra view recebem null), a
  tabela da tela (métodos e parâmetros ruins recusados no main; busca com filtros e mover para `{ folder }` chegam ao
  motor, que responde sem rede porque a conta nunca é configurada), as recusas do `prepareSend` iguais às da 1.5.1, o
  evento `account` (= `viewInfo` sem o estado), `folderChanged` (pasta de arquivo e evento da tela), os dados por
  recurso (`removeAccountData`, `mail/removed.json` e a faxina da partida), as operações de pasta da 1.6.0 (nome,
  pai, plano `dryRun`/`expect` + `mode` e contagem ruins recusados no main; os válidos chegam ao motor) e logs sem
  endereço, assunto ou pasta. Com um motor falso (`utilityProcess.fork` trocado, sem processo), confere também o que
  chega ao motor (a busca com texto, cursor e filtros; o apagar com `expect` e `mode`, o plano sem eles) e o que volta
  à tela (`unsupported` como veio; erro do apagar que parou no meio com `moved` limpo e `folder-changed` de cada pasta
  que saiu; `detail` de outros erros não passa). Etiquetas (seção 10): palavra-chave do nome (ASCII; sem letra latina
  = `palette_t` + hash do nome; colisão = hash do nome inteiro; determinística), `sanitizeTags` (12, nomes de 1 a 32 sem invisíveis, repetidos, cor da paleta, ids;
  renomear mantém a palavra-chave), `cleanStoredTags`, `mail:update-tags` (grava a cor, devolve `tone`, evento
  `account`), `setTags` com palavra-chave que não é da conta = `invalid`, editar a conta pelo `sanitizeMailConfig` +
  o `updateMail` de verdade mantém as etiquetas, e a partida não regrava a lista guardada. Sugestões (seção 11): o
  arquivo (`createContacts`: limpeza de nome e endereço, 0600 atômico sem `.tmp` sobrando, 2000 com poda, arquivo
  grande ou ilegível, o pior caso dos limites cabe em 2 MB, chave nova recomeça, semeadura uma vez só e sem os
  esquecidos, esquecer/apagar, nome com ＠/﹫, ZWJ de emoji, ordem com o exato e os enviados primeiro, `remove`
  cancela a gravação, log sem endereço) e o serviço com o motor falso (enviado e aberto viram sugestão; Spam,
  Lixeira, no-reply, o próprio endereço e envio repetido não; reabrir a mesma mensagem conta uma vez; `mail:contacts`
  com limites; semeadura uma vez ao ficar online, de novo depois de trocar o servidor, descartada se a conta mudou ou
  as sugestões foram apagadas no meio; `contactsCount`; "Apagar sugestões" avisa a tela; `removeAccountData` apaga o
  arquivo). Uma exceção no meio conta como falha (nunca "OK: 0 falha(s)"). Conversas (seção 12): `thread` com parâmetros ruins recusado no main (pasta,
  escopo, UIDs fora do limite) e os válidos chegam ao motor só com `account`/`deadline`/`folder`/`scope`/`uids`;
  `mail:info.conversations`; `mail:set-conversations` só aceita booleano, grava pelo `setSetting` e manda o evento
  `prefs` às telas (estranho recebe null). Assinatura (seção 13, com o motor de verdade no mesmo processo no lugar do
  `utilityProcess` e o envio respondido pelo falso): escolher imagem pelo seletor injetado (GPS sai, token da conta,
  SVG com nome .png e acima de 1 MB recusados, cancelar), prévia, salvar (`signatures/<id>/<rev>/` com `footer.*` e
  `meta.json`, 0600, sem `.tmp`), token usado não volta, `mail:info` com `sig`/`sigBlock`, o envio com
  `message.signature` posto pelo main (`sigRev` ausente = a atual, `null` = sem parte rica, versão que sumiu =
  `skipped`, a da tela some), só o nome não cria versão, versões antigas apagadas (a anterior e as fixadas ficam),
  `copyRev`/`loadSnapshot`, importar `.htm` em windows-1252 (notas, `_files`, `data:`, `../` e `http://` fora,
  endereços privados recusados no "Baixar imagens" antes de conectar), salvar o HTML, "Só texto" apaga a pasta, a
  faxina não apaga conta que não existe, `removeAccountData`; e o download com um buscador falso (a pública entra, a
  privada e a grande não). Modelos (seção 14, com um serviço só dela): `templates`/`templateSave`/`templateDelete`/
  `templateUse` pela tabela da tela (nome limpo, assunto numa linha, texto sem NUL, `account` e chaves a mais da tela
  não entram; `mail/templates/templates.json` 0600 em pasta 0700, sem `.tmp`; evento `templates` só com a `rev` para
  as telas das duas contas; recusas com o texto certo: nome de 81 ou vazio, assunto de 999, texto de 70 KB e de 66 KB
  em UTF-8, vazio, endereço inválido, 101 destinatários, nome repetido por maiúsculas/acentos/largura/invisível, id
  que sumiu; no limite passa; editar mantém o id; usar devolve o atual, põe primeiro e só grava no `flush`; de fora
  da tela = null; o 101º recusado e editar no limite continua; `removeAccountData` não apaga) e o `createTemplates`
  direto (ilegível → `.corrupt-<data>` + `.bak` gravado de volta, versão mais nova lida e nunca regravada, entradas
  ruins de fora, falha de gravação volta a lista, logs só com contagens). Enviar mais tarde (seção 15, com o motor
  falso e `PALETTE_SCHEDULE_MIN_MS`): `mail:info` com `scheduled`/`scheduleMinMs`; `schedule`/`scheduledAction` pela
  tabela da tela recusam cedo demais, longe demais, data em texto, `'now'` fora do editor, endereço ruim, agendado de
  outra conta, id que não é texto e ação desconhecida (de fora da tela = null); o agendado em `mail/scheduled/<uuid>/`
  (pasta 0700, `job.json` e a cópia do anexo 0600, a conta do main, nenhum caminho no `job.json`, token usado uma vez),
  evento `scheduled`, a lista sem caminho nem Message-ID, `scheduledCount`/`scheduledDue`/`scheduledRemoveNote`,
  `folderChanged` levando o `replyTo`; encaminhar = `stageForward` na pasta em montagem; nada sai com a conta fora do
  ar e o evento `online` manda os dois (Message-ID do agendado, caminho do anexo, sem encaminhar), apaga as pastas,
  avisa, vira sugestão e solta o bloqueio de suspensão; envio incerto + `findSent` true = pronto sem segundo envio,
  false = não confirmado com aviso, e "Conferir em Enviados"; editar/regravar com o mesmo id, cancelar/devolver,
  reagendar, excluir; `removeAccountData` com o aviso no plural; e a faxina da partida (`.corrupt` velho sai, recente
  fica; `.tmp` e pasta sem `job.json` saem; ilegível marcado com aviso; de outra conta ou de versão mais nova
  intocados). Achados da revisão das etapas 5–7 (seção 16): o guarda do "Baixar imagens" com o Chromium de verdade e
  sem rede (`--host-resolver-rules` leva `sig-dns.test`/`sig-pub.test` a 127.0.0.1; https local com certificado do
  `openssl`): nome que resolve para endereço privado = `private` sem conectar, a conferência dizendo "público" e a
  conexão em 127.0.0.1 = os bytes não voltam, redirecionamento para `https://127.0.0.1` e para `http://` recusados sem
  pedir o destino, e dois downloads juntos (sessão falsa: um de cada vez, a marca do 1º não some); salvar a
  assinatura de uma conta removida durante a conferência não grava nada; conta sem senha guardada = "Digite a senha
  para enviar 1 agendado" (nada vai ao motor); o "usado agora" de um modelo gravado pelo `beforeQuit`. Revisão final
  (seção 17, dados entre versões): assinatura de imagem cujo texto mudou na 1.5.x ganha na faxina uma versão com o
  texto atual (o bloco do envio e o do instantâneo do agendado = o do editor; uma vez só; log sem o texto), `sig` de
  uma versão mais nova não apaga a pasta, sugestões `v: 2` nem mostradas nem regravadas, esquecido antes da 1ª
  semeadura não volta na partida seguinte, "Apagar sugestões" grava na hora, recebidos gravam com espera longa (um
  envio antecipa) e o `palette.json` leva `writtenBy` (outra versão que gravou depois = `otherWriter`). Véspera da
  publicação (seção 18): a 1.6.0 escreve `e-mail cofre…` no calls.log (nunca `senhas`); a linha `e-mail senhas…` da
  1.5.x com carimbo depois do `writtenBy.at` (no `calls.log` ou no `calls.log.1`, também a "senhas só na memória") =
  `otherWriter` mesmo com o `palette.json` intocado, e antes do `at`/no meio da linha/sem arquivo não; a ligação
  `store.otherWriter` → agendador com o `service.js` de verdade (agendado vencido 61 min: com outra versão espera
  você motivo `version`, sem ela segue o atraso comum); e "Nome e assinatura" salvo em "Só texto" com um `sig` de
  versão mais nova grava nome e texto e não apaga nem o `sig` nem a pasta. Na 1.7: o painel de pastas recolhível
  (seção 19: `setFoldersCollapsed` só com `{ on: booleano }`, o resto = `invalid` sem gravar nem avisar; grava só
  `mailFoldersCollapsed`, o `prefs` chega às duas telas de e-mail e não à do WhatsApp, `mail:info.foldersCollapsed`,
  log "painel de pastas: recolhido|ao lado"), o esvaziar (seção 20: o plano só com a pasta e `dryRun`; a fatia exige
  `expect`, `maxUid`, `uidValidity` e `box` nos formatos certos, senão `invalid` sem RPC; a conta e o prazo são do
  main), o mover com o mapa (seção 21: `uidValidity` só em texto de dígitos, até 20; 501 UIDs = `invalid`; o resultado
  volta inteiro; `stale` com a frase e sem `detail`), o pedaço dos lotes da seleção (seção 22: `batchChunk` no
  `mail:info` só no smoke e com `PALETTE_MAIL_BATCH_CHUNK` inteiro de 1 a 500), a caixa (seção 23: `uidValidity` e
  `box` no mover e no apagar de vez, `uidValidity` sem `box` e caixa malformada = `invalid` sem RPC, o `stale` do
  apagar de vez sem `detail`, só o `detail.deleted` inteiro chega à tela como `error.deleted`, `mail:info.box` = a
  fórmula do `boxKey` do motor, editar o servidor manda o evento `account` com a caixa nova e, na 1.7.1, o clique numa
  notificação de antes da troca abre só a Entrada) e o apagar pasta preso à
  caixa (seção 24, revisão W3: o plano vai só com `{ folder, dryRun }` e volta com a caixa; a execução leva exatamente
  `expect`, `mode`, `subfolders` e `box`; sem caixa, caixa malformada — maiúsculas, 15 ou 17, número, null —, sem
  `subfolders` ou com ela fora do formato — texto, fração, negativa, acima de 10 milhões, null — = `invalid` sem RPC;
  o `canceled` do motor chega com a frase e sem o `detail`). Leva menos de 15 s.
- `scheduler-test.js` (Node): o agendador (`src/main/mail/scheduler.js`) com relógio de parede e de timers falsos,
  motor e avisos falsos e uma pasta temporária de verdade: agendar (0700/0600, limites, instantâneo da assinatura,
  `stageForward`), `sending` gravado antes do envio, relógio ±2 h, sono, recuos (1/2/5/10/15/30 min, falha em 48 h),
  limite do servidor (1 h), senha recusada, Linux sem chaveiro ("Digite a senha…" uma vez), incerto × `findSent`
  true/false/null × `sentSaved`, atraso de 2 h × 30 h na partida, servidor da conta trocado, `job.json` ilegível,
  caminho adulterado, atalhos, 101º agendado, "Enviar agora" × relógio (nunca dois envios), um por conta com 2 s entre
  eles e no máximo 2 contas, editar/devolver/regravar, pasta do original renomeada, conta removida, bloqueio de
  suspensão, `job.json` de versão mais nova intocado e o `rescan` do smoke. Achados da revisão das etapas 5–7 (grupo
  13): o relógio não vira laço com um agendado na hora que não pode sair (sem conexão, sem rede, senha recusada ou só
  na memória: ≤ 3 tiques por minuto; a vez da conta: ≤ 1 em 2 s), "Envio não confirmado" só sai de novo com `anyway`
  (Reagendar, Enviar agora e o editor), servidor trocado antes de conferir = incerto sem conferir nem reenviar
  (partida e ao vivo), "Conferir em Enviados" não solta a vez da conta, `sending` interrompido dá para excluir e editar
  (volta incerto), o aviso de falha volta depois de reagendar e sai com a conta silenciada, conta removida durante o
  encaminhar e texto grande demais (CJK) = nada no disco, 100 anexos contando os do original, "Enviar agora" com
  `rejected`/`signature`, o aviso com recusas e a causa do atraso, restore devolvendo incerto/falhou/retry/held,
  regravar com a versão da assinatura apagada, "Enviar agora" sem conexão, `dueWithin`, retry de 25 h e a tabela do
  `quitWarnCount`. Revisão final (grupo 14): outra versão (a 1.5.x) gravou o perfil depois desta = o que já passou da
  hora (e o que estava em recuo) espera a pessoa (`held` motivo `version`, com o aviso), o que ainda não chegou na
  hora sai normalmente. Véspera da publicação (grupo 15): `sending` na partida com outra versão no meio é conferido
  em Enviados — achou = enviado; não achou, mesmo com `sentSaved`, = incerto sem reenviar (`resent` gravado, vale
  na partida seguinte); sem outra versão reenvia uma vez com o mesmo Message-ID. Na 1.7 (grupo 16): a resposta
  agendada de uma conta que trocou de servidor ou de usuário sai sem o `replyTo` da caixa de antes (Enviar agora,
  também na fila sem conexão, Reagendar, Editar e o × do editor), com o In-Reply-To; sem troca, vai com ele. Na 1.7.1
  (grupo 17): a conta que troca durante as cópias do agendar deixa a resposta com o servidor de antes (espera a pessoa
  e sai sem o `replyTo`, também regravada pelo editor, para depois ou já) e recusa o encaminhar, sem nada no disco; e o "Conferir em
  Enviados" depois da troca não diz "não está". Leva menos de 20 s.
  `MAIL_SCHEDULER_ROOT=<pasta com src/>` testa outra versão.
- `signature-test.js` (Electron, sem `ELECTRON_RUN_AS_NODE`): a assinatura sem servidor nem conta, numa janela
  escondida. O limpador (`src/mail/signature.js`, htmlparser2): fixtures de mXSS e do Outlook (script, `on*`,
  `javascript:` com entidade e tab, `url()`/`expression`, `@import`, `<bdo>`/RLO, svg/math, comentários e VML,
  formulário, `noscript`/`title`/`textarea` com tag no texto, `p.MsoNormal`), versão em texto, limites (40 níveis,
  3000 elementos, 512 KB de entrada, 128 KB de saída), 512 KB em menos de 1,5 s e 200 sopas aleatórias — tudo
  idempotente e lido de volta pelo DOMParser do Chromium (só o permitido, img só `cid:sig-N`, o mesmo texto). As
  referências do HTML importado com `path.posix` e `path.win32` (`%20`, `_files`/`_arquivos`, `../`, absoluto,
  `file:`, UNC), atalho para fora recusado no disco e o charset (BOM, meta, UTF-8 inválido = windows-1252). As
  imagens (`src/mail/sigimage.js`): tipo pelos bytes, metadados removidos de PNG (CRC certo), JPEG (EXIF com GPS),
  GIF e WebP — e o Chromium ainda decodifica cada uma. O bloco (`findBlock`) e o MIME (`buildMime` lido pelo
  `parse.js` do motor: alternative > related, mixed com anexo, Content-ID = cid, inline sem chip, assinatura entre o
  texto e o "escreveu:", o mesmo cid com Cco, `missing`/`skipped`/`none`, HTML com 3 imagens). E os endereços que o
  download recusa (privados, loopback, link-local, CGNAT, ULA, IPv4 dentro de IPv6). Achados da revisão das etapas
  5–7 (seção 7): versão em texto em tempo linear (`<pre>` com 60 mil espaços), 170 mil tags sem fechar recusadas
  na hora, margem/recuo/espaçamento negativos fora do CSS (a imagem da assinatura cobria o texto), JPEG cortado no 1º
  EOI (2ª imagem do MPF com EXIF, trailer), APP1/COM entre os scans, índice MPF, JFXX e a miniatura do JFIF fora (o
  ICC fica), JPEG sem EOI, WebP só com os pedaços da imagem (C2PA fora), o Chromium decodificando os três e
  `readWithTimeout` num FIFO sem escritor. `MAIL_SIGNATURE_ROOT=<pasta com src/>` testa outra versão. Leva poucos
  segundos.
- `threads-test.js` (Node ou `ELECTRON_RUN_AS_NODE=1`): o `src/renderer/mail/threads.js` da tela num vm, sem DOM nem
  servidor. Id de conversa do Gmail (X-GM-THRID) e do RFC 8474, References/In-Reply-To (também quebrados e em ciclo),
  irmãs que citam um e-mail que não está na pasta (Outlook), o mesmo assunto em conversas diferentes (nunca junta),
  References forjado, a regra só pelo assunto (genérico, endereço em comum fora o da conta, 30 dias), sem Message-ID,
  sem assunto ("" ou "Re:": só a resposta direta de quem participa), rascunho, ordem e chave (UID mais nova, estável
  quando a página seguinte junta mais antigas) e limites (mil irmãs = uma conversa só). Revisão final: na regra só pelo
  assunto, quem respondeu tem de estar entre De/Para/Cc da outra e vice-versa (um e-mail de fora com o endereço
  verdadeiro em Cc não entra na conversa). Véspera da publicação: o preço registrado dessa regra — sem cabeçalhos,
  quem estava em Cc e responde só para mim, a mesma pessoa por outro endereço e a resposta numa lista NÃO juntam
  (esperado); com In-Reply-To, com o id do Gmail ou respondendo a todos, juntam.
- `sanitize-test.js` (Electron, sem `ELECTRON_RUN_AS_NODE`): o `src/renderer/mail/sanitize.js` de verdade numa janela
  escondida (DOMParser do Chromium). Parte 1: corpus de regressão das rodadas de revisão (link enganoso, direção do
  texto, ilha LTR, `display: contents`, scripts, imagem remota, CSP e sandbox, texto puro, texto grande). Parte 2: a
  citação recolhida (`<details data-p-quote>`): Gmail, Apple Mail/Thunderbird, Outlook (web e área de trabalho),
  "De:/Enviado:/Para:/Assunto:", texto puro; não recolhe encaminhada, citação com texto depois, dentro de `<a>` nem
  linha de tabela; o link enganoso escondido na citação ainda avisa; `data-p-quote` do e-mail sai; renderizado, o CSS
  do e-mail (regras com `!important`, mais específicas, em `@layer` ou que miram `data-p-quote`/`::details-content`)
  não esconde o "•••", não escreve nele nem abre o recolhido; e-mail montado com 300 níveis e 400 mil nós não trava a
  busca da citação (orçamento de trabalho). Com
  `MAIL_SANITIZE_SNAPSHOT=<arquivo>` grava a saída do corpus (sem o arquivo) ou compara com ela — rode primeiro com
  a versão antiga (`MAIL_SANITIZE_ROOT=<pasta>` exportada com `git archive HEAD src`) e depois com a nova: tem de
  ser idêntica. Leva poucos segundos.
- `screen-test.js` (Electron, sem `ELECTRON_RUN_AS_NODE`) carrega a tela de e-mail de verdade (`src/renderer/mail` +
  `src/preload/mail.js`) numa janela escondida e responde o `mail:info`/`mail:call` com um modelo de pastas em
  memória que pagina como o motor (sem motor, rede, contêiner nem Keychain; perfil temporário em `os.tmpdir()`).
  Confere o rodapé com as não entregues depois de uma recarga, páginas vazias sem laço, o aviso das pastas (mesmo nó,
  foco, "Tentando…"), a pasta listada que o servidor diz não existir, título `[Gmail]`, nome cru com `aria-disabled`,
  erro do "carregar mais" sem repetir sozinho, UIDVALIDITY nova e `cursorLost`. Peças da base da 1.6.0 (cenários
  12–18): busca paginada (50 por vez, total da 1ª página ou "N+ encontradas"), erro `unsupported` com "Limpar busca",
  `popMenu` (role=menu, setas, inicial, Enter, Esc, foco de volta, teclas que não vazam para a lista), ⌘⇧Enter que não
  envia, S com Caps Lock × Shift+S, seletor de pasta (filtro sem acento, sem a pasta aberta nem as `\Noselect`), aviso
  com "Desfazer", `RowModel` (mensagem, conversa, agendado), `composeParts` e o evento `folder-changed`. Pastas da
  1.6.0 (cenários 19–23): painel com "Pastas" e "+", "Nenhuma pasta sua ainda", "…" e botão direito com as ações
  certas por tipo (especiais e Entrada sem Renomear/Apagar), Shift+F10; criar (nome recusado no modal sem ir ao
  motor, "Dentro de" sem especiais nem `\Noinferiors`, erro do servidor no modal, pasta nova pisca); renomear e mover
  (a pasta aberta segue o caminho novo, filhas juntas, sem pedir o pai quando não mudou); apagar (texto por modo,
  "apagar para sempre" só com o nome digitado, contagem que mudou, "Apagando…" sem abrir a pasta, volta para a
  Entrada); V e o botão Mover com "Nova pasta…", arrastar a linha para a pasta (só o tipo próprio; na coluna única o
  dragstart é cancelado), marcar tudo como lida (zera já, durante o pedido; desfeito no erro; confirmação a partir de
  100). Cenário 24 (revisão das pastas): o plano do apagar que chega com outro modal aberto não o fecha (toast);
  "Apagar para sempre" aceita o nome com acento decomposto e NBSP; "Buscar em …" com o nome depois de renomear a mãe;
  editor aberto durante o plano barra o apagar depois da confirmação; drop sem o dragstart desta tela (ou depois do
  dragend) não move; marcar como lida sem contagem pergunta; Delete/E/V com o foco no painel de pastas não agem na
  mensagem; o foco volta à pasta e o "…" tem `aria-expanded`; a contagem continua no nome acessível com o foco
  (árvore de acessibilidade pelo CDP); o menu da pasta que sumiu fecha; nome com invisível recusado no modal. Cada
  parte do 24 começa numa tela nova. Filtros, etiquetas e sugestões da 1.6.0 (cenários 25–29; o `mail:info` traz
  `tags`/`contactsCount` do modelo e os canais `mail:update-tags`, `mail:contacts`, `mail:contact-forget` e
  `mail:contacts-clear` respondem em memória): barra de filtros (`role=toolbar`, "Não lidas · N", setas entre os
  chips; filtro sem texto = SEARCH com texto vazio; texto + filtro num SEARCH só; Esc na busca limpa só o texto, Esc
  fora limpa os filtros; Enter vazio mantém; Shift+U/Shift+S; "Tudo lido por aqui" e "Nada com esses filtros";
  trocar de pasta limpa; `unsupported` com filtro oferece "Limpar filtros"); período (menuitemradio, "Últimos 7
  dias", datas com o "Até" incluído) e contato (popover com combobox e listbox, e-mail digitado, aviso sem buscar,
  "Ver mensagens com" no leitor); etiquetas na linha (até 3 e "+N", cor por token), no painel, no chip, no L (caixas
  de marcar que ficam abertas, `setTags`), recusa `unsupported` que volta atrás e desliga o botão, menu da linha
  (botão direito e Shift+F10); "Gerenciar etiquetas" (cores, repetido sem pedido, invisíveis fora, renomear e cor com
  o id, apagar com confirmação na linha, 12, erro do main, evento `account`); sugestões no Para/Cc/Cco (2 letras,
  `aria-activedescendant`, ↑/↓, Enter/Tab trocam só o trecho, nome com vírgula entre aspas, Esc fecha a lista sem
  minimizar, Shift+Delete esquece) e "Apagar sugestões" na identidade. A janela escondida não recebe os eventos de
  foco do Chromium: o blur do campo vai sintético. Conversas da 1.6.0 (cenários 30–34; o `mail:info` traz
  `conversations`, `mail:set-conversations` responde em memória e o modelo responde o `thread` como o motor): linha da
  conversa (uma só, contagem, quem escreveu, não lidas, estrela e etiqueta) e a página seguinte que junta a resposta
  antiga sem duplicar; leitor em sanfona (abre a não lida mais antiga, um iframe só, bloco "Você"/"Enviados", `[`/`]`
  pelo cache, clique e Enter, citação recolhida, link enganoso de outro bloco ainda avisa, resposta nova vira bloco
  "Nova"); operações (U e L na conversa da pasta, S só na aberta, E "Conversa arquivada", menu da linha "Ações da
  conversa" com Apagar); agrupar desligado (sem `thread`, botão do cabeçalho grava pelo main e reagrupa, evento
  `prefs`, Spam sem o botão); erros (par que não veio com "Tentar de novo", bloco que sumiu, `thread` da pasta com
  erro). Achados da revisão das etapas 3 e 4 (cenários 35–37): E/Delete logo depois de abrir levam a conversa inteira
  (o MOVE espera o `thread`); bloco de Enviados que sobrou sozinho age em Enviados; bloco aberto que sai da conversa
  não esconde os outros; menu da linha e L pegam a conversa toda, com `aria-checked` = "todas têm" (põe e depois
  tira); arrastar a conversa; Lixeira apaga de vez as 4; responder a Enviados sem `replyTo`; Enviados renomeada;
  "Não lidas" com conversas; "Mostrando as 100 mais recentes"; mensagem sozinha sem References não busca na pasta e
  j/k rápido não pede conversa (300 ms parado); foco no leitor (Enter num bloco, Esc no menu depois de recarga);
  alturas da sanfona numa janela baixa; `canTag` false (tirar sempre, pôr só o que a pasta guarda); endereço completo
  digitado + Tab/Enter fica com ele (Para, Cc, filtro de contato) e lista velha não escolhe; foco ao tirar filtro; Esc
  e a mesma escolha não recarregam; "Até" no futuro recusado; × dos anexos do editor; barra de filtros larga demais
  esmaece e rola com a roda. Assinatura (cenários 38–39; os canais `mail:signature-*` e `mail:update-identity`
  respondem em memória e o `mail:info` traz `identity` do modelo): modal "Nome e assinatura" (três tipos num
  radiogroup com setas/Home/End, sem imagem não salva, imagem escolhida com nome/dimensões/tamanho/miniatura, prévia
  num iframe com `Safe.SANDBOX` e a CSP do e-mail — script e `onerror` do HTML que veio do main saem —, link
  `javascript:` recusado no modal, o pedido só com token/alt/link/largura, reabrir mostra a guardada, HTML importado
  preenche a versão em texto, notas como texto, "Baixar imagens" só no clique, erro do main no modal, ⌘Enter salva,
  "Só texto"); faixa do editor (colocada com a prévia, Ver inteira, editada + Recolocar, Tirar + Recolocar sem
  duplicar, desatualizada + Usar a nova, o envio leva o `sigRev` e `skipped` vira o aviso que fica, resposta com a
  assinatura acima da citação, texto com "-- " próprio não ganha outra, conta em "Só texto" sem faixa). Modelos
  (cenários 40–41; `templates`/`templateSave`/`templateDelete`/`templateUse` respondem em memória como o main e mandam
  o evento `templates`): menu com até 6 (↑/↓/Enter), inserir numa mensagem nova (assunto, texto + a assinatura uma
  vez, Para vazio recebe o do modelo, 1º campo selecionado, dica "Tab: próximo campo · N para preencher"), Tab e
  Shift+Tab entre os campos do assunto e do texto (do último, o Tab normal), enviar com campo sobrando pergunta
  ("Voltar e preencher" começa com o foco e seleciona; ⌘Enter também; "Enviar mesmo assim" envia uma vez), resposta
  (o assunto fica, o texto entra acima da assinatura e da citação, só o Cc vazio recebe), outro modelo sem mexer não
  pergunta, texto escrito pergunta "Substituir o que você escreveu?", "-- " do modelo não duplica a assinatura,
  ⌘⇧M abre e ⌘⇧Enter continua sem enviar; sem modelos (popover), "Salvar como modelo" (nome do assunto, só o texto
  antes da assinatura, destinatários só com a caixa, nome repetido e erro do main no modal), mais de 6 (popover com
  "Buscar modelo"), janela estreita (modal), "Gerenciar modelos" (editar, excluir com confirmação na linha, novo, Esc
  volta à lista, o evento refaz a lista) e modelo que não existe mais. Enviar mais tarde (cenários 42–44; `schedule`/
  `scheduled`/`scheduledAction` respondem em memória como o main): o relógio "Enviar mais tarde (⌘⇧Enter)", o modal
  (sugestões com a data, "Segunda de manhã" pelas regras do dia, calendário 7×6, dd/mm/aaaa e hh:mm, "Fuso: …", erros
  sem pedido, ↑/↓ de 5 minutos e de um dia, o horário de verão corrigido e dito), Agendar (hora local, Message-ID do
  editor, "Agendado para …" com Desfazer, que reabre a mensagem e, descartada, exclui), sem destinatário, erro do main
  no editor; a pasta virtual Agendados (depois de Enviados, contagem e "!", fora do arrastar e do menu de pasta,
  `view { kind: 'scheduled' }`, sem busca nem filtros, os estados nas linhas, teclas de mensagem que não agem, o leitor
  com as ações, não confirmado com Conferir/Enviar mesmo assim, atrasado, evento `scheduled`, o clique na notificação
  e vazia); e editar (título "Mensagem agendada · …", ações do leitor desligadas, fechar devolve, mudou e fechou
  pergunta, Reagendar com o mesmo agendado, Enviar no editor, Descartar = Excluir agendamento, Reagendar… e Cancelar
  envio do leitor, Escrever com um agendado aberto). Achados da revisão das etapas 5–7 (cenários 45–49): calendário
  (seta para um dia desligado fica no permitido, PageUp/PageDown presos ao fim do mês, ↓ no salto do horário de
  verão), Enter na lista de modelos da janela estreita não abre mensagem, Agendados durante a carga lenta de outra
  pasta, Delete com o agendado no editor, envio interrompido, incerto (Reagendar e o editor perguntam e mandam
  `anyway`), "Enviar agora" com recusados e sem a imagem da assinatura, título do "Cancelar envio" de uma resposta,
  "Baixar imagens" segurando Salvar/Remover/Importar, Tab com o último botão escondido e a prévia da assinatura que não
  é refeita a cada pausa. Revisão final (cenários 50–56): menu da linha da conversa e trocar de pasta antes de a
  conversa chegar (vale na pasta da linha), "Desfazer" do agendado com o mesmo agendado em Editar (só `cancel`) e com
  um modal aberto (sem mudanças fecha; com mudanças fica e nada é cancelado), notificação com o modelo digitado (o
  modal fica), campo repetido do modelo preenchido junto e Tab até o Para vazio, j + Delete rápido com a conversa
  aberta (apaga a selecionada), clique na pasta + j/↓, cabeçalho da aberta à vista quando os blocos chegam, barra de
  filtros sem rolagem lateral, "Importante" do Gmail só marca como lidas, nota das etiquetas no Gmail, contagem com o
  menu da pasta aberto, rótulos do agendar inteiros, "Dezembro de 2026" e a faixa "Vai com a assinatura de quando foi
  agendada" no editor de um agendado com a conta em "Só texto". Véspera da publicação (cenários 57–62): Shift+Tab do
  teclado (`sendInputEvent`) logo depois do pulo ao Para volta ao texto com a seleção (uma vez; depois de digitar no
  Para é o normal), "Usar só o texto" mantém o texto da assinatura de quando foi agendado (conta sem texto ou com
  outro), modelo salvo/etiqueta criada não seguram o aviso de e-mail novo (nome digitado e não criado segura),
  "Desfazer" recusado volta no aviso e cancela depois de fechar o modal, j + V com a conversa aberta ("Mover para…"
  da selecionada), clique real na Entrada + j leva o foco à lista (o Delete apaga a aberta), aviso de agendado com
  modal mexido × intocado e o agendado `held` motivo `version` no leitor. Na 1.7 (cenários 63–83 e 90–109): o
  guardião do corpo (63: 10 mensagens em sequência no mesmo processo; o iframe escondido no `body`, com o sandbox do
  corpo e CSP `default-src 'none'`, sai no `closeReader`); o painel de pastas recolhível (64–66: o ≡, ⌘B no Mac e
  Ctrl+B no Linux — também com teclado não latino — e as teclas que não agem; a gaveta com o foco, Esc, j, etiqueta e
  o pontinho; o arrasto segurado sobre o ≡, 860/640 px e a volta para largo); esvaziar a Lixeira e o Spam (67–68: o
  botão e o item do menu, o plano, a confirmação no Cancelar, o progresso, o fim, plano 0, `canDelete` false, erro no
  meio com "Continuar", `canceled`, editor encaminhando, modal aberto, trocar de pasta durante); o "Desfazer" em todo
  mover (69: clique e ⌘Z/Ctrl+Z, conversa, V, sem mapa, quatro seguidos, `stale`, mapa vazio, as teclas que não
  agem); a seleção múltipla (70–72: gestos de verdade pelo `sendInputEvent` e sintéticos, Mac × Win/Linux, o painel
  e o cabeçalho, Agendados sem seleção; o 72b são os botões das ações e roda junto com `MAIL_SCREEN_ONLY=72`); as
  ações em lote com o `batchModel`, um servidor de mentira que move de verdade (73–78, 81 e 83: teclas no modo,
  conversas resolvidas uma a uma, 450 em 3 pedaços, falha no meio, Desfazer em pedaços, `changed` durante o lote,
  apagar de vez em lote, 5000 carregadas abaixo de 50 ms); arrastar a seleção, menus e coluna única (79, 80) e
  Agendados sem seleção (82); a caixa e a contagem do esvaziar (90–92: apagar de vez com `uidValidity` + `box`, o
  evento `account` com outra caixa, a contagem da fatia que caiu e do "Desfazer" no meio); a revisão W2 da tela
  (93–99: o "Continuar" do esvaziar × lote/outro esvaziar/editor e o aviso do lote pelo mapa, Desfazer de lote de
  mais de 100 e 250 novas de uma vez, o mapa UID → resumo depois do "carregar mais", apagar de vez em lote com o 2º
  Delete e a desistência, Desfazer nos Resultados da busca, 900–901 px com `setZoomLevel(0.5)`, seleção × esvaziar);
  e a revisão W3: o que outro aparelho tira da Lixeira entre as fatias não conta como apagado (92c: 500 devolvidas à
  Entrada na 2ª fatia = "4.500 mensagens apagadas para sempre"; 92d: o mesmo com a 3ª fatia caindo sem `deleted` =
  "4.000 de 5.000 já saíram" e o Continuar fecha em 4.500), o "Continuar" velho durante o "Verificando…" do Esvaziar
  da mesma pasta não manda fatia e volta (93i, com o mutante do `busyFolders`), o Esvaziar novo da mesma pasta,
  confirmado ou com o plano 0, tira o "Continuar" do aviso velho (93j), o Desfazer das 150 com o `changed` na frente
  (94e, com o mutante do `wantRows`: as 150 voltam marcadas e as 50 de baixo ficam), o apagar pasta e os modais de
  pasta presos à caixa (100: o plano inteiro na execução; o modal de apagar, o de renomear e a pergunta do "Marcar
  todas como lidas" fecham na troca de caixa sem mandar nada; plano chegado depois da troca ou sem caixa = nada), a
  troca de caixa na tela (101: o leitor fecha e o E/Delete não agem na caixa nova, a seleção sai sem anunciar, a
  página da caixa de antes não entra, o lote para depois do pedaço em curso), o leitor com a guarda de quando a
  mensagem abriu (102: UIDVALIDITY nova fecha o leitor; o apagar de vez pelo leitor leva a UIDVALIDITY e a caixa da
  abertura) e o "carregar mais" durante a recarga com keep (103: espera a recarga e pede a seguinte do cursor dela,
  uma vez só; com a recarga que recomeça, sem buraco) e a revisão W4 da troca de caixa (104–107): o lote de
  lidas/estrela que termina ou para depois da troca fica sem "Desfazer", nem o clique nem o ⌘Z mandam `setFlags`, e o
  "Desfazer" que já estava na tela avisa "Não dá mais para desfazer…" (104); o editor de encaminhar/responder e o de
  um agendado perdem o `forward`/`replyTo` na troca, com o aviso fixo, e o Enviar e o Enviar mais tarde vão sem eles,
  com os anexos postos à mão e os do agendado (105); o renomear/nova pasta com o pedido no motor fica até a resposta,
  que diz que a conta mudou no meio, sem o "Nada foi feito na pasta." e sem piscar a pasta; o pedido que falha depois
  da troca fecha o modal com o erro (106); o "Apagar de vez?" do lote fecha na troca, avisa na corrida e na troca
  enquanto resolve as conversas, e nenhum `deleteForever` sai (107); encaminhar, responder e responder a todos com o
  "Descartar o rascunho atual?" aberto durante a troca abrem o editor já sem o original, com o aviso (108); e o
  "Nova pasta…" do "Mover para…" com a troca na recarga das pastas cria e não move nada (109). Na 1.7.1 (110): a ação
  numa conversa inteira (teclas, menu da linha, arrastar, Apagar de vez) com a troca enquanto o motor procura a conversa
  não manda nada e avisa uma vez, também com a busca recusada e na seleção de várias conversas; o menu aberto na hora
  da troca fecha e o arrasto em curso não vale; e (111) a única conversa da lista apagada, arquivada ou marcada como
  spam logo depois de abrir vai inteira, também com as mensagens que a lista não mostra.
  A correção do horário de verão (42) e o ↓ no salto (45) só rodam num fuso com horário de
  verão: `TZ=America/New_York MAIL_SCREEN_ONLY=42,45` (no fuso padrão aparece um INFO). Leva cerca de 13 min.
  Com a máquina carregada (bateria, outros apps) chegou a ~1 h, e o 63 pode reprovar só por tempo (o processo do corpo
  some em 20 s): repita com `MAIL_SCREEN_ONLY=63`.
  `MAIL_SCREEN_ROOT=<pasta com src/>` testa outra versão da tela (ex.: `git archive HEAD src | tar -x -C <pasta>`);
  `MAIL_SCREEN_ONLY=22,24` roda só esses cenários.
- `engine-test.js` (1.6.0) tem a parte "gerenciar pastas" na caixa do bruno: cria uma pasta com acento e "&" e uma
  subpasta, confere as recusas, renomeia com a filha, leva a filha aberta para o topo e de volta, move uma mensagem
  para ela, marca tudo como lida e apaga com o plano e o modo dele (a mensagem vai para a Lixeira; desde a revisão W3
  o plano traz a caixa e a execução leva também `subfolders` e `box`: com a caixa de outra conta dá `canceled` "A
  conta mudou desde a confirmação.", sem a caixa `invalid` e com menos subpastas do que há `canceled`, e nada sai); a
  limpeza apaga qualquer pasta da rodada que tenha sobrado. A parte "base da 1.6.0" (só leitura na caixa da ana)
  confere no Dovecot os campos novos do resumo, `canTag`, texto E contato num SEARCH só (sem `total`: o contato se
  confere examinando), não lidas + texto, a busca paginada (120 em 3 páginas), "com anexo", KEYWORD e SINCE; e uma
  resposta com 30 References (cabeçalho dobrado) volta no resumo com a raiz e as 9 mais novas. A parte "filtros,
  etiquetas, sugestões e conversas" (caixa do bruno, mensagens da rodada) manda 5 mensagens de uma conversa (uma com
  References forjado e outro assunto) e confere no Dovecot o `thread` da pasta (sem a forjada, trechos sem citação,
  `\Seen` intacto) e da par (Enviados, sem a forjada nem a cópia do que já está na Entrada), o contato pelo endereço
  exato (um pedaço do endereço, que o SEARCH acharia, não traz nada), `setTags` + filtro de etiqueta E não lidas +
  MOVE leva a etiqueta + tirar, e `contactsSeed`. A parte "assinatura com imagem e HTML importado" (caixa do bruno)
  manda com a imagem (abre com ela em `data:` dentro de `.palette-signature`, link e alt, nenhum chip, sem clipe na
  lista), com um HTML de 3 imagens (3 inline, sem script), com o bloco editado (`missing`, sem imagem), uma resposta
  ("Combinado" < assinatura < "escreveu:" < citação) e uma imagem grande demais (`skipped`, chega com o texto), e
  chama `signatureClean`/`signaturePreview`. A parte "enviar mais tarde" confere `findSent` no Dovecot (o que este
  motor enviou; numa conta nova, a bruno-agendador, pela cópia em Enviados; um Message-ID que nunca saiu = false em
  menos de 10 s; com `sentSaved: true` = false depois das novas tentativas), `stageForward` (os 2 anexos da mensagem
  de anexos em `a2`/`a3` 0600 sem o inline, não sobrescreve, limite, UID que não existe = `not-found`, caminho
  relativo = `invalid`) e um envio com os arquivos copiados (chega com nomes, tamanhos, tipos e o Message-ID). Na 1.7,
  a parte "mover e apagar" confere que a lista da Lixeira traz a UIDVALIDITY e a caixa e que o apagar de vez com outra
  UIDVALIDITY ou outra caixa dá `stale` (a mensagem fica); a parte "esvaziar Lixeira e Spam (1.7)" (caixa do bruno,
  mensagens da rodada) faz o plano da Lixeira e do Spam, confere as recusas (`expect` menor, UIDVALIDITY ou caixa
  diferente = `canceled`; fatia sem a caixa e Entrada/Arquivo/pasta comum = `invalid`; nada sai) e esvazia de verdade
  (as do plano saem, a que chegou depois fica); a parte "mover e desfazer pelo mapa (1.7)" move 3 para o Arquivo (o
  mapa com as 3 e a UIDVALIDITY do Arquivo em texto), recusa o "Desfazer" com a caixa de outra conta (`stale`) e sem a
  caixa (`invalid`), desfaz pelo mapa (UIDs novas na Entrada) e, com a UIDVALIDITY errada, dá `stale`.
  Com `PALETTE_MAIL_NO_THREADID=1` o motor ignora o id de
  conversa do servidor (THREADID/X-GM-THRID) e vai pelos cabeçalhos.
- O smoke (`smoke-mail.js`) tem a etapa "pastas": cria pelo "+" (nome com "/" fica no modal), menu pelo botão direito
  e pelo "…", subpasta, V + filtro + Enter move uma mensagem, arrastar a linha para a pasta, marcar tudo como lida
  (confere que a pasta tinha não lida antes), renomear com a filha aberta (a tela segue), "…" à vista na janela
  estreita, apagar (Lixeira e volta para a Entrada) e a Lixeira sem Renomear/Apagar. As conferências `folder*` são obrigatórias no `summary.js`.
  A etapa "assinatura" gera um JPEG com GPS no EXIF, escolhe pelo seletor do Palette (o `footer.jpg` guardado sai sem
  EXIF, 0600), confere a prévia (sandbox, CSP, sem script), a faixa do editor (colocada, editada/Recolocar, Tirar),
  manda para si e abre (imagem em `data:`, nenhum chip), importa um `.htm` em windows-1252 com script/onclick/form/
  style, pasta `assinatura_files`, `data:` e uma imagem em `https://127.0.0.1:18080` (o "Baixar imagens" recusa sem
  o rastreador receber nada), lê o `signature.html` guardado pelo DOMParser, vê a faixa "desatualizada" + Usar a nova
  e volta a "Só texto" (a pasta `signatures/<id>` sai); capturas `mail-signature-modal.png`,
  `mail-signature-compose.png` e `mail-signature-reader.png`. As conferências `sig*` são obrigatórias no `summary.js`.
  A etapa "modelos" salva a mensagem como modelo pela tela (popover sem modelos; o arquivo 0600 sem a conta e sem a
  assinatura), insere pelo menu (assunto, texto + a assinatura uma vez, 1º campo selecionado e a dica; captura
  `mail-templates.png`), Tab para o próximo campo, enviar com campo sobrando pergunta ("Voltar e preencher" seleciona,
  nada sai), renomeia (mesmo id) e exclui no Gerenciar, e pela API da tela confere 70 KB recusado, a conta vinda da
  tela ignorada e o 101º recusado; os modelos do smoke saem no fim. As conferências `tpl*` são obrigatórias no
  `summary.js`.
  As etapas "agendar" e "agendados" (o `run-mac.sh` e o `run-smoke.sh` põem `PALETTE_SCHEDULE_MIN_MS=10000`: o mínimo
  de 2 min cai para 10 s, só com `PALETTE_SMOKE`) agendam pela tela, com anexo e assinatura de imagem, para o próximo
  minuto cheio (o horário cedo demais fica no modal; ↑ anda 5 min), conferem o agendado no disco (0700/0600, a cópia
  do anexo, o instantâneo da assinatura em `sig/`), Agendados (contagem, linha, leitor; capturas
  `mail-schedule-modal.png` e `mail-scheduled.png`), a saída na hora (uma cópia na Entrada e uma em Enviados, a imagem
  embutida, o aviso "E-mail agendado enviado") e a pasta sumindo; depois Desfazer, Editar + Reagendar no editor, fechar
  devolvendo, Reagendar… e Enviar agora no leitor, Cancelar envio, Excluir, e uma resposta agendada com a imagem que
  sai com o instantâneo depois de a conta voltar a "Só texto". Agendados escritos à mão e lidos pelo `rescan`
  (`sending` que já está em Enviados depois de reiniciar o motor = sem segunda cópia; `sending` que não saiu =
  incerto, Conferir em Enviados e Enviar mesmo assim; 2 h atrasado = "Enviado com atraso"; 30 h = espera, "!" no
  painel e o clique no aviso abre nele, `mail-scheduled-held.png`), o `calls.log` só com códigos e um agendado para
  amanhã que sai com a conta na etapa "remover" (com o aviso "1 e-mail agendado será descartado."). A etapa "agendado
  sem conexão" cria uma 2ª conta (endereço próprio, a mesma caixa da ana) com o SMTP num proxy TCP local que repassa ao
  servidor de teste (o certificado é o do servidor: a fixação vale; porta fixa sorteada entre 24000 e 32000, abaixo das
  efêmeras do macOS/Windows/Linux, para nenhuma conexão local pegá-la enquanto está fechada, e o reabrir tenta de novo
  se ela estiver ocupada) e fecha a porta do proxy antes do horário: o
  agendado fica "Sem conexão — tenta de novo às …" (recuo de 1 min, nada enviado); a porta volta e ele sai uma vez só,
  com a mesma configuração da conta (servidor trocado seria "esperando você"); a conta sai no fim. As conferências
  `sched*` são obrigatórias no `summary.js`.
  Etapas da 1.7, com as conferências obrigatórias no `summary.js`: "painel" (`pane*`: o ≡ ao lado recolhe e o leitor
  alarga, `mailFoldersCollapsed` true no `palette.json`, a conta recarregada com ⌘R abre recolhida pelo `mail:info`,
  a gaveta abre por cima com o foco na pasta aberta, Esc devolve ao ≡, escolher uma pasta fecha, "Fixar ao lado"
  volta e grava false; `paneShortcut`, ⌘B/Ctrl+B pelo `sendInputEvent`, aparece no resumo mas não é obrigatória),
  "esvaziar" (`empty*`: o "Esvaziar" no cabeçalho da Lixeira, a confirmação com a contagem do plano começando no
  Cancelar — Cancelar não apaga —, o fim com o aviso e nada no servidor, o botão que sai, o Spam pelo menu da pasta e
  o vigia de pé) e "seleção" (`sel*`, com `PALETTE_MAIL_BATCH_CHUNK=2`: Shift-clique e ⌘/Ctrl-clique de verdade
  marcam sem abrir; E nas 5 vai em 3 pedaços — o main conta os pedidos da tela só no smoke, `screenTrace` com o
  método e quantas UIDs — e o Desfazer as devolve marcadas; Delete leva à Lixeira, e lá 2 marcadas + Delete
  perguntam "2 mensagens" e somem do servidor; U e L valem para as 7; arrastar uma marcada leva as duas; com
  "Agrupar" a conversa inteira vai junto; trocar de pasta limpa; o `calls.log` da etapa sem assunto nem endereço).
  Antes do 1º clique de verdade a etapa espera a lista parada (as duas da conversa que ela mandou e os enchimentos
  carregados, as mesmas UIDs em duas leituras com 1 s: `details.selSteady`), e cada clique que abre uma linha confere
  a aberta e repete uma vez se não for (`clickOpen`; a repetida vai para `details.selClickRetries`): uma recarga entre
  a medida da linha e o clique o levava duas linhas acima e derrubava as `sel*` e as `folder*` em cascata (vista uma
  vez no Linux na W3).
  `selKeysReal` (Ctrl+A e Ctrl+Z reais pelo `xdotool`, com `PALETTE_SMOKE_SELKEYS=1` e as marcas
  `sel-keys-a`/`sel-keys-z`) só existe no contêiner Linux e não é obrigatória. Sem `PALETTE_MAIL_BATCH_CHUNK` o lote
  vai num pedido só e quatro conferências da "seleção" reprovam sem bug: o `run-mac.sh` e o `run-smoke.sh` põem 2, e
  o `npm run smoke` também, quando ela não vem.
  `viewApiNarrow` confere a lista exata do `window.mail` (19 chaves, com as da 1.6.0: `updateTags`, `contacts`,
  `forgetContact`, `clearContacts`, `setConversations`, `signaturePickImage`, `signatureImport`, `signatureFetch`,
  `signaturePreview`).
- A janela do teste pode ficar coberta por outro programa: o `run-mac.sh` abre o app com
  `--disable-backgrounding-occluded-windows` (só no teste) e ela continua sendo desenhada. A tela precisa estar desbloqueada.
- `run-mac.sh` reconstrói a imagem se algo mudou (cache do Docker), sobe ou reaproveita o contêiner, zera as caixas e
  roda `PALETTE_SMOKE_ONLY=mail PALETTE_SMOKE_MAIL=127.0.0.1:1993:1143:1465:1587 PALETTE_MAIL_FAKE_SAFESTORAGE=1
  PALETTE_STUCK_MS=45000 PALETTE_SCHEDULE_MIN_MS=10000 PALETTE_MAIL_BATCH_CHUNK=2 electron .` com perfil novo em `smoke.nosync/mail/profile`. Saída em `smoke.nosync/mail/`: `smoke.json` (chave
  `mail`: `checks`, `details`, `errors`, `timings`), `app.log` e as capturas `mail-form.png`, `mail-cert.png`,
  `mail-list.png`, `mail-message.png`, `mail-images.png`, `mail-compose.png` (mais `mail-duplicate.png`,
  `mail-smtp-row.png`, `mail-sent-copy.png`, `mail-large.png` e `mail-tls.png` quando a etapa chega a mostrar a tela). Equivale a
  `PALETTE_SMOKE_ONLY=mail PALETTE_SMOKE_MAIL=… PALETTE_MAIL_FAKE_SAFESTORAGE=1 npm run smoke` com o contêiner no ar
  (o `smoke.js` põe `PALETTE_MAIL_BATCH_CHUNK=2` quando ela não vem; o `PALETTE_SCHEDULE_MIN_MS` não: sem ele as
  etapas do agendar usam o mínimo de 2 min e demoram mais).
- Smoke completo com e-mail (1.7): `PALETTE_SMOKE_MAIL=… PALETTE_MAIL_FAKE_SAFESTORAGE=1 npm run smoke`, sem
  `PALETTE_SMOKE_ONLY`, roda o app inteiro (com `PALETTE_STUCK_MS=45000`, `PALETTE_MEM_LOG_MS=30000` — a linha
  `memória:` do `calls.log` a cada 30 s — e `PALETTE_HIDE_AFTER_MS=8000` — a conta fora da tela fica escondida de
  verdade em 8 s — postos pelo `smoke.js`) e termina com o `scripts/summary-app.js --mail`: o resumo do app
  (`=== memory|trueHide|spell: X de Y conferências ok`, pela lista `info.required` do `smoke.json`; `spell` não se
  aplica no macOS) e o do e-mail (este `summary.js`). Sai com 1 se alguma obrigatória faltar ou falhar; o `smoke.js`
  apaga o `smoke.json` da rodada anterior antes de abrir o app (sem ele o resumo sai com 2: um app que sai com 0 sem
  terminar, ⌘Q ou kill, não passa com o resultado de outra rodada); `PALETTE_SMOKE_NO_SUMMARY=1` pula o resumo. O
  `PALETTE_SMOKE_ONLY=mail` não passa por ele: o `run-mac.sh` resume
  com o `summary.js`.
- O smoke precisa da janela do Palette **na frente e da tela ligada** (capturas e cliques via CDP no corpo do e-mail).
  Com a tela bloqueada no meio da rodada, o `deceptiveLinkModal` reprova e o
  `deceptiveLinkOpensAfterConfirm`/`honestLinkOpensDirectly` nem são gravados: repita com a tela desbloqueada. O smoke
  abre um rastreador em `127.0.0.1:18080` e troca `shell.openExternal`/`shell.openPath` por um registro enquanto roda:
  nenhum link ou anexo abre fora do app. O cofre de senhas é o falso (`PALETTE_MAIL_FAKE_SAFESTORAGE=1`): o Keychain
  do usuário não é tocado. Essa variável só vale com `PALETTE_SMOKE`; fora do smoke ela é ignorada e o app usa o cofre
  do sistema — para abrir o app num perfil de teste (outra versão, ida e volta com a 1.5.x) use
  `PALETTE_MAIL_MEMORY_SECRETS=1` (o `safeStorage` nunca é consultado).
- Senha da ana para o smoke: `PALETTE_SMOKE_MAIL_PASSWORD`, ou `test-users.json` quando roda da árvore do projeto.

## Linux (contêiner do app)

O mesmo servidor serve o smoke do `.deb` em `scripts/linux-test`: os dois contêineres numa rede comum, o servidor
com o nome `mail` e as portas padrão. Ver `scripts/linux-test/README.md`.
