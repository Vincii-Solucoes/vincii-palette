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
./node_modules/.bin/electron scripts/mail-test/screen-test.js                           # a tela de e-mail, sem motor nem contêiner
scripts/mail-test/run-mac.sh                           # smoke da interface (app em dev), com resumo
scripts/mail-test/run-mac.sh --engine --keep           # motor + smoke, e o contêiner fica rodando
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
    seguinte não manda RETURN).

  As operações da tela vão como o main manda (prazo = agora + o que o main espera − 2 s). Leva cerca de 2 min (120 s no Mac de desenvolvimento).
  `MAIL_EDGE_ONLY=1,3` roda só alguns casos. `MAIL_ENGINE=<engine.js>` (com `NODE_PATH=node_modules`) roda contra
  outra cópia do motor, por exemplo uma antiga, para ver as conferências falharem; o caso 0 (sem servidor) usa o
  `errors.js` da mesma pasta do `MAIL_ENGINE`.
- `screen-test.js` (Electron, sem `ELECTRON_RUN_AS_NODE`) carrega a tela de e-mail de verdade (`src/renderer/mail` +
  `src/preload/mail.js`) numa janela escondida e responde o `mail:info`/`mail:call` com um modelo de pastas em
  memória que pagina como o motor (sem motor, rede, contêiner nem Keychain; perfil temporário em `os.tmpdir()`).
  Confere o rodapé com as não entregues depois de uma recarga, páginas vazias sem laço, o aviso das pastas (mesmo nó,
  foco, "Tentando…"), a pasta listada que o servidor diz não existir, título `[Gmail]`, nome cru com `aria-disabled`,
  erro do "carregar mais" sem repetir sozinho, UIDVALIDITY nova e `cursorLost`. Leva cerca de 30 s.
  `MAIL_SCREEN_ROOT=<pasta com src/>` testa outra versão da tela (ex.: `git archive HEAD src | tar -x -C <pasta>`).
- `run-mac.sh` reconstrói a imagem se algo mudou (cache do Docker), sobe ou reaproveita o contêiner, zera as caixas e
  roda `PALETTE_SMOKE_ONLY=mail PALETTE_SMOKE_MAIL=127.0.0.1:1993:1143:1465:1587 PALETTE_MAIL_FAKE_SAFESTORAGE=1
  electron .` com perfil novo em `smoke.nosync/mail/profile`. Saída em `smoke.nosync/mail/`: `smoke.json` (chave
  `mail`: `checks`, `details`, `errors`, `timings`), `app.log` e as capturas `mail-form.png`, `mail-cert.png`,
  `mail-list.png`, `mail-message.png`, `mail-images.png`, `mail-compose.png` (mais `mail-duplicate.png`,
  `mail-smtp-row.png`, `mail-sent-copy.png`, `mail-large.png` e `mail-tls.png` quando a etapa chega a mostrar a tela). Equivale a
  `PALETTE_SMOKE_ONLY=mail PALETTE_SMOKE_MAIL=… PALETTE_MAIL_FAKE_SAFESTORAGE=1 npm run smoke` com o contêiner no ar.
- O smoke precisa da janela do Palette **na frente e da tela ligada** (capturas e cliques via CDP no corpo do
  e-mail). Ele abre um rastreador em `127.0.0.1:18080` e troca `shell.openExternal`/`shell.openPath` por um
  registro enquanto roda: nenhum link ou anexo abre fora do app. O cofre de senhas é o falso
  (`PALETTE_MAIL_FAKE_SAFESTORAGE=1`): o Keychain do usuário não é tocado.
- Senha da ana para o smoke: `PALETTE_SMOKE_MAIL_PASSWORD`, ou `test-users.json` quando roda da árvore do projeto.

## Linux (contêiner do app)

O mesmo servidor serve o smoke do `.deb` em `scripts/linux-test`: os dois contêineres numa rede comum, o servidor
com o nome `mail` e as portas padrão. Ver `scripts/linux-test/README.md`.
