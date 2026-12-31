# Teste do Palette num Linux limpo (container)

Reproduz comportamento do app no Linux sem precisar de uma máquina Linux: Ubuntu 24.04 com o `.deb` instalado,
tela virtual (Xvfb) e o modo de diagnóstico do seletor de arquivos. Serve de base para outros diagnósticos.

```bash
colima start                                         # Docker nesta máquina (arm64 → .deb arm64)
npx electron-builder --linux deb --publish never     # gera release.nosync/Palette-<versão>-linux-arm64.deb
cp release.nosync/Palette-*-linux-arm64.deb scripts/linux-test/palette.deb
cd scripts/linux-test && mkdir -p out
docker build -t palette-linux-test .
docker run --rm -v "$PWD/out:/out" palette-linux-test /run-test.sh gtk     # ou: portal | auto
docker run --rm -v "$PWD/out:/out" palette-linux-test /run-smoke.sh        # smoke completo (seletor do Palette)
docker run --rm -v "$PWD/out:/out" palette-linux-test /run-notify.sh       # clique na notificação (fake-notifyd.py)
colima stop
```

### Com o cliente de e-mail (1.5.0)

O smoke testa também o e-mail quando recebe `MAIL_HOST`: o servidor de teste de `scripts/mail-test` (Dovecot + SMTP)
numa rede docker comum, com o nome `mail` e as portas padrão (993/143/465/587). `MAIL_ONLY=1` roda só o e-mail
(perfil vazio). A senha é a de teste da ana (`scripts/mail-test/test-users.json`). Sem chaveiro no contêiner, o
cofre real fica "só na memória" (o smoke confere que nada vai para o disco); `MAIL_FAKE_SAFESTORAGE=1` usa o cofre
falso em arquivo, como no Mac.

```bash
docker build -t palette-mail-test ../mail-test
docker network create palette-net 2>/dev/null
docker run -d --name palette-mail --network palette-net --network-alias mail palette-mail-test   # ou, se o do Mac já
#   está rodando: docker network connect --alias mail palette-net palette-mail && docker exec palette-mail palette-mail-reset
#   (o run-mac.sh recria o palette-mail quando a imagem muda de ID, e o recriado sai da palette-net: confira com
#   docker inspect -f '{{json .NetworkSettings.Networks}}' palette-mail e reconecte com a linha acima)
until docker logs palette-mail 2>&1 | grep -q '^READY'; do sleep 1; done
PASS=$(python3 -c 'import json; print(json.load(open("../mail-test/test-users.json"))["users"][0]["password"])')
docker run --rm --network palette-net -e MAIL_HOST=mail -e MAIL_PASSWORD="$PASS" -e MAIL_ONLY=1 \
  -v "$PWD/out:/out" -v "$PWD/../mail-test/summary.js:/summary.js:ro" \
  palette-linux-test /run-smoke.sh                                         # sem MAIL_ONLY: smoke completo + e-mail
```

O resumo do e-mail sai no fim (`=== e-mail ===`); o detalhe fica em `out/smoke/smoke.json` (chave `mail`) e as
capturas `out/smoke/mail-*.png`. Rode `docker exec palette-mail palette-mail-reset` antes de cada rodada (as caixas
voltam ao estado semeado). A lista do que é obrigatório no e-mail é a `REQUIRED` do `scripts/mail-test/summary.js`,
lida em Python pelo script (o contêiner não tem Node): **monte o arquivo em `/summary.js`** (a linha `-v` acima);
sem ele, o resumo do e-mail reprova e diz como montar. Com `MAIL_HOST` o script também põe
`PALETTE_SCHEDULE_MIN_MS=10000` (o agendar em 10 s), `PALETTE_MAIL_BATCH_CHUNK=2` (os lotes da seleção em pedaços de
2: a etapa "seleção" confere 3 `move` para 5 mensagens) e `PALETTE_SMOKE_SELKEYS=1` (a mesma etapa pede Ctrl+A e
Ctrl+Z reais, que o script manda pelo `xdotool` quando aparecem as marcas `sel-keys-a`/`sel-keys-z`: `selKeysReal`; e a
etapa "larguras", T e Esc com o foco no texto do e-mail, marcas `body-key-t`/`body-key-esc`: `paneBodyKeys`;
e a etapa "arrastar": arquivos arrastados com o mouse de uma janelinha GTK, `drag-source.py`, pelos gestos que o smoke
escreve em `drop-N`, um por linha: `dropReal`; o que o script fez fica em `xdotool-drop.log`).

Saída em `out/`: `app-<modo>.log` (linhas `[dialog-test]`), capturas `shot-<modo>-<t>s.png` e as janelas X
(`windows-<modo>-<t>s.txt`). Se aparecer uma janela "Teste (main)", o diálogo do processo principal abriu.
Em 24/10/2026, no modo `gtk`, o diálogo abriu normalmente (GTK, "Recent/Home/Desktop… Cancel/Open").

### Smoke da 1.7: tempo, variáveis e resumo

- Limite do app: 900 s (antes 600; a etapa da conta escondida de verdade soma uns 4 min) e 1200 s com `MAIL_HOST`
  (antes 900). O `run-smoke.sh` põe `PALETTE_STUCK_MS=45000`, `PALETTE_MEM_LOG_MS=30000` (a linha `memória:` do
  `calls.log` a cada 30 s) e `PALETTE_HIDE_AFTER_MS=8000` (a conta fora da tela fica escondida de verdade em 8 s, em
  vez de 60 s; também encurta a 1ª liberação de memória e as seguintes), como o `npm run smoke` no Mac.
- O perfil do smoke perde o `settings.spellLanguages` que a imagem semeia: o corretor vem do padrão da Store (só
  pt-BR), como num perfil novo, e o smoke confere `spellDefault`.
- No fim, o resumo do app em Python lê a lista `info.required` do `smoke.json` (`memory`, `trueHide`, `spell` — a
  mesma que o `scripts/summary-app.js` lê no Mac) e imprime `=== <parte>: X de Y conferências ok` (com `FALHOU`/
  `AUSENTE` e o nome da conferência) ou `=== FALTOU <parte>` para a parte que não veio; ele dá só o veredito, sem a
  linha de detalhe que o `summary-app.js` imprime para cada conferência que falhou (para vê-la, rode no Mac, de
  `scripts/linux-test`, `node ../summary-app.js out/smoke/smoke.json`); com `MAIL_ONLY` não há parte do app. O script
  sai com 1 se o app não saiu bem ou se algum resumo reprovou, e a última linha é `resumo: ok|FALHOU`.
  `node scripts/smoke-tools-test.js` (no Mac, com python3) confere que esse Python dá o mesmo veredito do
  `summary-app.js` e lê a mesma `REQUIRED` do `summary.js`; e também que o `npm run smoke` do Mac apaga o `smoke.json`
  da rodada anterior antes de abrir o app (A11–A13; no contêiner o `/root/smoke-out` já nasce vazio a cada rodada), a
  regra do `trueHideBack` (`trueHideBackOk` do `main.js`: a view visível logo depois do select, dois
  `requestAnimationFrame` em até 150 ms medidos dentro da página e a ida e a volta em até 400 ms; E5–E6), a 2ª fase do
  `trueHideInCallTg` (E7) e o detalhe do `trueHideInCallTg` no resumo do Mac, com as fases `during` e `closedPopup` do
  `info.telegram.inCall` (B10–B15; o Python, só o veredito: C10).
- `node scripts/incall-test.js` (no Mac, < 1 s; `INCALL_ROOT=<pasta com src/>` testa outra versão) roda o preload das
  contas (`src/preload/account.js`) inteiro num vm com DOM e relógio falsos e confere o que vai ao main por
  `wa:in-call`: no Telegram, o popup 1:1 tocando ou em curso, o popup fechado no X com a ligação seguindo (só
  `body.is-calling`) e a ligação em grupo (`.popup-group-call`); no WhatsApp, a interface `voip-` com tamanho, o
  portal vazio e a trava do Atender. Na página de verdade, o smoke confere o mesmo pelo `trueHideInCall` e pelo
  `trueHideInCallTg` (com a 2ª fase: o popup falso sai, fica só o `body.is-calling` e a conta segue acordada).
- O sono do Mac congela a VM do colima (e o contêiner) no meio da rodada, e o `caffeinate -i` não segura o sono
  imposto pelo sistema: em 22/12/2026 uma rodada levou 5819 s, 84 min dormindo, e passou assim mesmo (o limite de
  900/1200 s é contado dentro do contêiner, que não anda enquanto o Mac dorme).
- `out/smoke/` traz também o `calls.log` do perfil de teste (só contas e servidor de teste), para diagnóstico.
- `run-notify.sh` (clique na notificação): desde a 1.7 a notificação sai de uma conta escondida de verdade
  (`PALETTE_HIDE_AFTER_MS=5000`; limite de 180 s). O `fake-notifyd.py` registra o `Notify` e invoca a ação
  `default`; o log em `out/notify/` diz se o clique chegou, se o `onclick` da página disparou e se a conta trocou.
