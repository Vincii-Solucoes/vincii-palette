#!/bin/bash
# Smoke do cliente de e-mail no Mac contra o servidor de teste em contêiner (Dovecot + SMTP; ver README.md).
# Garante a imagem palette-mail-test e o contêiner palette-mail (127.0.0.1:1993/1143/1465/1587), volta as caixas ao
# estado semeado, roda o app em desenvolvimento só com o smoke do e-mail (perfil novo em smoke.nosync/mail) e resume o
# smoke.json. A janela do Palette precisa ficar na frente e a tela ligada (capturas e cliques).
#   scripts/mail-test/run-mac.sh            # mantém o contêiner se ele já estava rodando; senão, derruba no fim
#   scripts/mail-test/run-mac.sh --keep     # deixa o contêiner rodando no fim
#   scripts/mail-test/run-mac.sh --stop     # derruba o contêiner no fim
#   scripts/mail-test/run-mac.sh --engine   # roda antes o teste do motor (engine-test.js)
#   scripts/mail-test/run-mac.sh --no-smoke # só o contêiner (e o --engine, se pedido)
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
NAME="${MAIL_CONTAINER:-palette-mail}"
IMAGE=palette-mail-test
ELECTRON="$ROOT/node_modules/.bin/electron"
OUT="$ROOT/smoke.nosync/mail"
KEEP=auto ENGINE=0 SMOKE=1
for arg in "$@"; do
  case "$arg" in
    --keep) KEEP=yes ;;
    --stop) KEEP=no ;;
    --engine) ENGINE=1 ;;
    --no-smoke) SMOKE=0 ;;
    -h | --help) sed -n '2,10p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "opção desconhecida: $arg" >&2; exit 64 ;;
  esac
done

if ! docker info >/dev/null 2>&1; then
  command -v colima >/dev/null 2>&1 || { echo "Docker não está rodando (e não há colima)." >&2; exit 1; }
  echo "== ligando o colima"
  colima start >/dev/null || exit 1
fi

echo "== imagem $IMAGE"
docker build -q -t "$IMAGE" "$HERE" >/dev/null || { echo "build da imagem falhou" >&2; exit 1; }
IMAGE_ID="$(docker image inspect -f '{{.Id}}' "$IMAGE")"
WAS_RUNNING=no
if [ "$(docker inspect -f '{{.State.Running}}' "$NAME" 2>/dev/null)" = "true" ]; then
  WAS_RUNNING=yes
  if [ "$(docker inspect -f '{{.Image}}' "$NAME")" != "$IMAGE_ID" ]; then
    echo "== contêiner $NAME com imagem antiga: recriando"
    docker rm -f "$NAME" >/dev/null
  fi
fi
if [ "$(docker inspect -f '{{.State.Running}}' "$NAME" 2>/dev/null)" = "true" ]; then
  echo "== caixas de volta ao estado semeado"
  docker exec "$NAME" palette-mail-reset | tail -1 || exit 1
else
  docker rm -f "$NAME" >/dev/null 2>&1
  echo "== subindo $NAME"
  docker run -d --name "$NAME" -p 127.0.0.1:1993:993 -p 127.0.0.1:1143:143 -p 127.0.0.1:1465:465 -p 127.0.0.1:1587:587 "$IMAGE" >/dev/null || exit 1
  for _ in $(seq 1 120); do docker logs "$NAME" 2>&1 | grep -q '^READY' && break; sleep 0.5; done
  if ! docker logs "$NAME" 2>&1 | grep -q '^READY'; then
    echo "o servidor de teste não ficou pronto:" >&2
    docker logs "$NAME" 2>&1 | tail -20 >&2
    exit 1
  fi
fi

stop_container() {
  if [ "$KEEP" = no ] || { [ "$KEEP" = auto ] && [ "$WAS_RUNNING" = no ]; }; then
    echo "== derrubando $NAME"
    docker rm -f "$NAME" >/dev/null
  else
    echo "== $NAME continua rodando (docker rm -f $NAME para derrubar)"
  fi
}

STATUS=0
if [ "$ENGINE" = 1 ]; then
  echo "== teste do motor"
  MAIL_CONTAINER="$NAME" ELECTRON_RUN_AS_NODE=1 "$ELECTRON" "$HERE/engine-test.js" || STATUS=1
fi

if [ "$SMOKE" = 1 ]; then
  rm -rf "$OUT" && mkdir -p "$OUT"
  echo "== smoke do e-mail (saída em ${OUT#"$ROOT"/}; log em app.log)"
  # --disable-backgrounding-occluded-windows: a janela coberta por outro programa continua sendo desenhada (sem quadros as
  # capturas e os cliques falham)
  (
    cd "$ROOT" && PALETTE_SMOKE="$OUT" PALETTE_USER_DATA="$OUT/profile" PALETTE_SMOKE_ONLY=mail \
      PALETTE_SMOKE_MAIL=127.0.0.1:1993:1143:1465:1587 PALETTE_MAIL_FAKE_SAFESTORAGE=1 PALETTE_STUCK_MS=45000 PALETTE_SCHEDULE_MIN_MS=10000 PALETTE_MAIL_BATCH_CHUNK=2 \
      exec "$ELECTRON" . --disable-backgrounding-occluded-windows
  ) > "$OUT/app.log" 2>&1 &
  APP=$!
  # vigia de 15 min (sai sozinho logo depois do app)
  (
    for _ in $(seq 1 900); do sleep 1; kill -0 "$APP" 2>/dev/null || exit 0; done
    kill "$APP" 2>/dev/null && echo "smoke passou de 15 min: encerrado" >> "$OUT/app.log"
  ) &
  wait "$APP"
  APP_STATUS=$?
  [ "$APP_STATUS" = 0 ] || echo "o app saiu com $APP_STATUS"
  if ! ELECTRON_RUN_AS_NODE=1 "$ELECTRON" "$HERE/summary.js" "$OUT/smoke.json"; then
    STATUS=1
    echo "--- fim do app.log ---"
    grep -v '^\[smoke\] {' "$OUT/app.log" | tail -15
  fi
  ls "$OUT"/mail-*.png >/dev/null 2>&1 && echo "capturas: $(cd "$OUT" && ls mail-*.png | tr '\n' ' ')"
fi

stop_container
exit "$STATUS"
