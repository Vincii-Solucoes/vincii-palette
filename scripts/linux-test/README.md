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
until docker logs palette-mail 2>&1 | grep -q '^READY'; do sleep 1; done
PASS=$(python3 -c 'import json; print(json.load(open("../mail-test/test-users.json"))["users"][0]["password"])')
docker run --rm --network palette-net -e MAIL_HOST=mail -e MAIL_PASSWORD="$PASS" -e MAIL_ONLY=1 \
  -v "$PWD/out:/out" palette-linux-test /run-smoke.sh                     # sem MAIL_ONLY: smoke completo + e-mail
```

O resumo do e-mail sai no fim (`=== e-mail ===`); o detalhe fica em `out/smoke/smoke.json` (chave `mail`) e as
capturas `out/smoke/mail-*.png`. Rode `docker exec palette-mail palette-mail-reset` antes de cada rodada (as caixas
voltam ao estado semeado).

Saída em `out/`: `app-<modo>.log` (linhas `[dialog-test]`), capturas `shot-<modo>-<t>s.png` e as janelas X
(`windows-<modo>-<t>s.txt`). Se aparecer uma janela "Teste (main)", o diálogo do processo principal abriu.
Em 24/10/2026, no modo `gtk`, o diálogo abriu normalmente (GTK, "Recent/Home/Desktop… Cancel/Open").
