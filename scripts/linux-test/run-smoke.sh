#!/bin/bash
# Roda o smoke completo (PALETTE_SMOKE) do Palette instalado pelo .deb sob Xvfb: cobre o seletor de arquivos
# do Palette no Linux (interceptação do <input type=file>, diálogo na barra, entrega, cancelar, salvar e
# download) e a migração do perfil das 1.1.x (fileDialog gtk → palette).
#   docker run --rm -v "$PWD/out:/out" palette-linux-test /run-smoke.sh
# E-mail (1.5.0): com MAIL_HOST (nome do contêiner do servidor de teste numa rede docker comum, ver README) o smoke
# também testa o cliente de e-mail; MAIL_ONLY=1 roda só essa parte, num perfil vazio.
#   MAIL_HOST=mail             servidor de scripts/mail-test (portas padrão; MAIL_PORTS=993:143:465:587 muda)
#   MAIL_PASSWORD=<senha>      senha de teste da ana@palette.test (scripts/mail-test/test-users.json)
#   MAIL_FAKE_SAFESTORAGE=1    cofre falso em arquivo (sem ele vale o caminho real: Linux sem chaveiro = só memória)
export DISPLAY=:99
Xvfb :99 -screen 0 1280x800x24 >/dev/null 2>&1 &
XV=$!
sleep 1
export XDG_SESSION_TYPE=x11 XDG_CURRENT_DESKTOP=GNOME
rm -rf /root/profile-smoke /root/smoke-out && mkdir -p /root/smoke-out /out/smoke
MAIL_ENV=()
LIMIT=600
if [ -n "${MAIL_HOST:-}" ]; then
  [ -n "${MAIL_PASSWORD:-}" ] || { echo "MAIL_HOST sem MAIL_PASSWORD (senha de teste da ana@palette.test)" >&2; kill $XV; exit 64; }
  MAIL_ENV=(PALETTE_SMOKE_MAIL="$MAIL_HOST:${MAIL_PORTS:-993:143:465:587}" PALETTE_SMOKE_MAIL_PASSWORD="$MAIL_PASSWORD" PALETTE_SCHEDULE_MIN_MS=10000)
  [ -n "${MAIL_FAKE_SAFESTORAGE:-}" ] && MAIL_ENV+=(PALETTE_MAIL_FAKE_SAFESTORAGE=1)
  [ -n "${MAIL_ONLY:-}" ] && MAIL_ENV+=(PALETTE_SMOKE_ONLY=mail)
  LIMIT=900
fi
if [ -n "${MAIL_ONLY:-}" ] && [ -n "${MAIL_HOST:-}" ]; then
  mkdir -p /root/profile-smoke # perfil vazio: a conta de e-mail nasce pelo formulário e nada carrega o WhatsApp Web
  CLIPBOARD=()
else
  cp -r /root/profile /root/profile-smoke
  CLIPBOARD=(PALETTE_SMOKE_CLIPBOARD=1)
  # Colar de verdade: quando o smoke avisa (paste-ready), o Ctrl+V sai de fora do app, pelo X (xdotool), na janela do Palette
  (
    for _ in $(seq 1 1100); do [ -f /root/smoke-out/paste-ready ] && break; sleep 0.5; done
    [ -f /root/smoke-out/paste-ready ] || exit 0
    sleep 0.5
    WID=$(xdotool search --onlyvisible --name '^Palette$' | head -1)
    echo "janela para o Ctrl+V: $WID" > /root/smoke-out/xdotool.log
    [ -n "$WID" ] && xdotool windowfocus --sync "$WID" >> /root/smoke-out/xdotool.log 2>&1
    sleep 0.3
    xdotool key --clearmodifiers ctrl+v >> /root/smoke-out/xdotool.log 2>&1
  ) &
fi
timeout "$LIMIT" dbus-run-session -- env PALETTE_SMOKE=/root/smoke-out "${CLIPBOARD[@]}" "${MAIL_ENV[@]}" PALETTE_STUCK_MS=45000 PALETTE_USER_DATA=/root/profile-smoke /opt/Palette/palette --no-sandbox --disable-gpu --disable-dev-shm-usage > /root/smoke-out/app.log 2>&1
echo "exit=$?"
cp -r /root/smoke-out/. /out/smoke/
cp /root/profile-smoke/palette.json /out/smoke/profile-after.json 2>/dev/null
kill $XV 2>/dev/null
echo "=== seletor ==="; grep -E "seletor|picker" /root/smoke-out/app.log | head -20
if [ -n "${MAIL_HOST:-}" ]; then
  echo "=== e-mail ==="
  python3 - /root/smoke-out/smoke.json <<'EOF'
import json, sys
try:
    mail = json.load(open(sys.argv[1], encoding='utf-8')).get('mail') or {}
except Exception as e:
    sys.exit(f'sem smoke.json: {e}')
checks = mail.get('checks') or {}
failed = [k for k, v in checks.items() if not v]
print(f"{len(checks) - len(failed)} de {len(checks)} conferências ok")
for key in failed:
    detail = json.dumps((mail.get('details') or {}).get(key), ensure_ascii=False)
    print(f"  FALHOU {key}" + (f" — {detail[:160]}" if detail != 'null' else ''))
for step, message in (mail.get('errors') or {}).items():
    print(f'  ERRO na etapa "{step}": {message}')
if mail.get('erro'):
    print('  ERRO no smokeMail: ' + str(mail['erro']).splitlines()[0])
EOF
fi
